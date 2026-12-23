package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/agentcapacity"
	"quic-loader/internal/assessment"
	"quic-loader/internal/jobrunner"
	"quic-loader/internal/loadplan"
	"quic-loader/internal/vuscheduler"
	"quic-loader/internal/workload"
)

func injectLoadPlanIntoScenarioFile(path string, plan *loadplan.Plan) error {
	if plan == nil {
		return nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var body map[string]any
	if err := json.Unmarshal(b, &body); err != nil {
		return err
	}
	body["loadPlan"] = plan
	updated, err := json.MarshalIndent(body, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, updated, 0o644)
}

func runUnifiedMixed(ctx context.Context, plan loadplan.Plan, assignments vuscheduler.AssignmentSource, factory vuscheduler.Factory, opts vuscheduler.Options) vuscheduler.Result {
	return vuscheduler.Run(ctx, plan, assignments, factory, opts)
}

// Real-business load duration is the online window. Let virtual users finish
// the control/tunnel initialization first instead of consuming that window
// while wait_ready is still in progress.
func unifiedMixedInitializationGrace(req MixedStartRequest) time.Duration {
	readyTimeout := secondsFromAny(mapFromAny(req.WireGuard)["ready_timeout"])
	if readyTimeout <= 0 {
		readyTimeout = 30
	}
	return time.Duration(readyTimeout+5) * time.Second
}

func unifiedMixedSchedulerPlan(plan loadplan.Plan, req MixedStartRequest) loadplan.Plan {
	grace := unifiedMixedInitializationGrace(req)
	if grace <= 0 || len(plan.Stages) == 0 {
		return plan
	}
	plan.Stages = append([]loadplan.Stage(nil), plan.Stages...)
	last := len(plan.Stages) - 1
	plan.Stages[last].Hold += grace
	return plan
}

type mixedCSVAssignmentSource struct {
	request MixedStartRequest
	nextRow int
	maxRows int
}

func newMixedCSVAssignmentSource(req MixedStartRequest, plan loadplan.Plan) *mixedCSVAssignmentSource {
	start := 0
	maxRows := maxInt(0, countCSVRows(req.CSVContent))
	if req.AgentShard != nil {
		start = maxInt(0, req.AgentShard.CSVStartRow)
		if req.AgentShard.CSVEndRow >= start {
			maxRows = minInt(maxRows, req.AgentShard.CSVEndRow-start+1)
		}
	}
	return &mixedCSVAssignmentSource{request: req, nextRow: start, maxRows: start + maxRows}
}

func (s *mixedCSVAssignmentSource) Next() (vuscheduler.Assignment, error) {
	if s.nextRow >= s.maxRows {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	row := s.nextRow
	s.nextRow++
	return vuscheduler.Assignment{
		UserID:     row + 1,
		ScenarioID: firstMixedScenarioID(s.request),
		CSVRow:     row,
	}, nil
}

func (s *mixedCSVAssignmentSource) Retire(vuscheduler.Assignment) {}

type unifiedMixedActionMetric struct {
	ID        string
	Name      string
	Action    string
	Success   int
	Fail      int
	TotalTime time.Duration
}

type unifiedMixedMetrics struct {
	mu               sync.Mutex
	scenarioAttempts int
	scenarioSuccess  int
	scenarioFail     int
	actions          map[string]*unifiedMixedActionMetric
	failures         map[string]int
	business         unifiedMixedBusinessMetric
	groups           map[string]*unifiedMixedGroupMetric
}

type unifiedMixedGroupMetric struct {
	ID               string
	Name             string
	FlowRef          string
	Mode             string
	DesiredUsers     int
	StartedUsers     int
	RetiredUsers     int
	FailedUsers      int
	OnlineCurrent    int
	OnlinePeak       int
	ScenarioAttempts int
	ScenarioSuccess  int
	ScenarioFail     int
	Actions          map[string]*unifiedMixedActionMetric
	Failures         map[string]int
	Business         unifiedMixedBusinessMetric
}

type unifiedMixedBusinessMetric struct {
	TotalRequests  int
	Success        int
	Fail           int
	AvgWeighted    float64
	P95            float64
	P99            float64
	Groups         map[string]map[string]any
	ScenarioGroups map[string]map[string]any
	FailureSamples []map[string]any
	FailureSeen    map[string]struct{}
}

func newUnifiedMixedMetrics() *unifiedMixedMetrics {
	return &unifiedMixedMetrics{
		actions:  map[string]*unifiedMixedActionMetric{},
		failures: map[string]int{},
		business: newUnifiedMixedBusinessMetric(),
		groups:   map[string]*unifiedMixedGroupMetric{},
	}
}

func newUnifiedMixedBusinessMetric() unifiedMixedBusinessMetric {
	return unifiedMixedBusinessMetric{
		Groups:         map[string]map[string]any{},
		ScenarioGroups: map[string]map[string]any{},
		FailureSeen:    map[string]struct{}{},
	}
}

func (m *unifiedMixedMetrics) ensureGroupLocked(id, name string) *unifiedMixedGroupMetric {
	id = firstNonEmptyString(id, unifiedOnlineOnlyGroupID)
	name = firstNonEmptyString(name, "仅保持在线")
	group := m.groups[id]
	if group == nil {
		group = &unifiedMixedGroupMetric{
			ID: id, Name: name, Actions: map[string]*unifiedMixedActionMetric{},
			Failures: map[string]int{}, Business: newUnifiedMixedBusinessMetric(),
		}
		m.groups[id] = group
	}
	return group
}

func (m *unifiedMixedMetrics) configureRuntimePlan(runtimePlan *workload.RuntimePlan) {
	if m == nil || runtimePlan == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, allocation := range runtimePlan.BehaviorAllocations {
		group := m.ensureGroupLocked(allocation.ID, allocation.Name)
		group.FlowRef = allocation.FlowRef
		group.Mode = string(allocation.Mode)
		group.DesiredUsers = allocation.UserCount
	}
	if runtimePlan.OnlineOnlyUsers > 0 {
		group := m.ensureGroupLocked(unifiedOnlineOnlyGroupID, "仅保持在线")
		group.Mode = string(workload.BehaviorContinuous)
		group.DesiredUsers = runtimePlan.OnlineOnlyUsers
	}
}

const unifiedMixedFailureSampleLimit = 100
const maxUnifiedFailureReasons = 200
const unifiedOnlineOnlyGroupID = "__online_only__"

var (
	unifiedFailureEndpointPortRE = regexp.MustCompile(`(?i)(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\]):\d{1,5}`)
	unifiedFailureTimestampRE    = regexp.MustCompile(`\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b`)
	unifiedFailureHexIDRE        = regexp.MustCompile(`\b[0-9a-fA-F]{16,}\b`)
)

func normalizeUnifiedFailureReason(reason string) string {
	text := strings.Join(strings.Fields(strings.TrimSpace(reason)), " ")
	if text == "" {
		return "unknown"
	}
	text = unifiedFailureEndpointPortRE.ReplaceAllString(text, "HOST:PORT")
	text = unifiedFailureTimestampRE.ReplaceAllString(text, "TIME")
	text = unifiedFailureHexIDRE.ReplaceAllString(text, "ID")
	if len(text) > 200 {
		text = text[:200] + "..."
	}
	return text
}

func incrementUnifiedFailure(counter map[string]int, reason string) {
	key := normalizeUnifiedFailureReason(reason)
	if _, exists := counter[key]; !exists && len(counter) >= maxUnifiedFailureReasons-1 {
		key = "other"
	}
	counter[key]++
}

func unifiedMixedFailureSampleMaps(raw any) []map[string]any {
	var values []any
	switch typed := raw.(type) {
	case []any:
		values = typed
	case []map[string]any:
		values = make([]any, 0, len(typed))
		for _, item := range typed {
			values = append(values, item)
		}
	default:
		return nil
	}
	samples := make([]map[string]any, 0, len(values))
	for _, value := range values {
		if sample := mapFromAny(value); len(sample) > 0 {
			samples = append(samples, sample)
		}
	}
	return samples
}

func unifiedMixedFailureSampleKey(sample map[string]any) string {
	parts := make([]string, 0, 12)
	for _, key := range []string{"stage", "user", "namespace", "scenario", "interface", "url", "status_code", "error_type", "error_msg", "request", "response", "missing_vars"} {
		parts = append(parts, stringFromAny(sample[key]))
	}
	return strings.Join(parts, "\x00")
}

func (m *unifiedMixedBusinessMetric) recordFailureSamples(raw any) {
	if m == nil {
		return
	}
	if m.FailureSeen == nil {
		m.FailureSeen = map[string]struct{}{}
	}
	for _, sample := range unifiedMixedFailureSampleMaps(raw) {
		key := unifiedMixedFailureSampleKey(sample)
		if _, exists := m.FailureSeen[key]; exists {
			continue
		}
		// Keep the newest bounded window so a multi-day run still reflects
		// current failures instead of freezing on the first batch.
		for len(m.FailureSamples) >= unifiedMixedFailureSampleLimit {
			oldest := m.FailureSamples[0]
			delete(m.FailureSeen, unifiedMixedFailureSampleKey(oldest))
			m.FailureSamples = m.FailureSamples[1:]
		}
		m.FailureSeen[key] = struct{}{}
		m.FailureSamples = append(m.FailureSamples, cloneAnyMap(sample))
	}
}

func (m *unifiedMixedMetrics) recordAction(step map[string]any, success bool, duration time.Duration, reason string) {
	m.recordActionForGroup("", "", step, success, duration, reason)
}

func (m *unifiedMixedMetrics) recordActionForGroup(groupID, groupName string, step map[string]any, success bool, duration time.Duration, reason string) {
	if m == nil {
		return
	}
	id := firstNonEmptyString(stringFromAny(step["id"]), stringFromAny(step["action"]), "unknown")
	name := firstNonEmptyString(stringFromAny(step["name"]), stringFromAny(step["action"]), id)
	action := firstNonEmptyString(stringFromAny(step["action"]), id)
	m.mu.Lock()
	defer m.mu.Unlock()
	recordActionLocked(m.actions, m.failures, id, name, action, success, duration, reason)
	group := m.ensureGroupLocked(groupID, groupName)
	recordActionLocked(group.Actions, group.Failures, id, name, action, success, duration, reason)
}

func recordActionLocked(actions map[string]*unifiedMixedActionMetric, failures map[string]int, id, name, action string, success bool, duration time.Duration, reason string) {
	metric := actions[id]
	if metric == nil {
		metric = &unifiedMixedActionMetric{ID: id, Name: name, Action: action}
		actions[id] = metric
	}
	if success {
		metric.Success++
	} else {
		metric.Fail++
		incrementUnifiedFailure(failures, firstNonEmptyString(reason, action))
	}
	metric.TotalTime += duration
}

func (m *unifiedMixedMetrics) recordScenario(success bool) {
	m.recordScenarioForGroup("", "", success)
}

func (m *unifiedMixedMetrics) recordScenarioForGroup(groupID, groupName string, success bool) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.scenarioAttempts++
	if success {
		m.scenarioSuccess++
	} else {
		m.scenarioFail++
	}
	group := m.ensureGroupLocked(groupID, groupName)
	group.ScenarioAttempts++
	if success {
		group.ScenarioSuccess++
	} else {
		group.ScenarioFail++
	}
}

func (m *unifiedMixedMetrics) recordBusiness(summary map[string]any) {
	m.recordBusinessForGroup("", "", summary)
}

func (m *unifiedMixedMetrics) recordBusinessForGroup(groupID, groupName string, summary map[string]any) {
	if m == nil || len(summary) == 0 {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	recordUnifiedBusinessLocked(&m.business, summary)
	group := m.ensureGroupLocked(groupID, groupName)
	recordUnifiedBusinessLocked(&group.Business, summary)
}

func recordUnifiedBusinessLocked(business *unifiedMixedBusinessMetric, summary map[string]any) {
	total := intFromAny(summary["total_requests"])
	success := intFromAny(summary["successful_count"])
	fail := intFromAny(summary["failed_count"])
	avg := numberFromAny(mapFromAny(summary["latency_success"])["avg_ms"])
	if avg <= 0 {
		avg = numberFromAny(summary["overall_avg_ms"])
	}
	business.TotalRequests += total
	business.Success += success
	business.Fail += fail
	business.AvgWeighted += avg * float64(success)
	business.P95 = math.Max(business.P95, numberFromAny(mapFromAny(summary["latency_success"])["p95_ms"]))
	business.P99 = math.Max(business.P99, numberFromAny(mapFromAny(summary["latency_success"])["p99_ms"]))
	business.recordFailureSamples(summary["failure_samples"])
	business.recordFailureSamples(mapFromAny(summary["business"])["failure_samples"])
	addGroup := func(groups map[string]map[string]any, name string, raw any) {
		group := mapFromAny(raw)
		current := groups[name]
		if current == nil {
			current = map[string]any{}
		}
		count := intFromAny(group["count"])
		groupSuccess := intFromAny(group["success"])
		current["count"] = intFromAny(current["count"]) + count
		current["success"] = intFromAny(current["success"]) + groupSuccess
		current["fail"] = intFromAny(current["fail"]) + intFromAny(group["fail"])
		current["avg_ms"] = numberFromAny(current["avg_ms"]) + numberFromAny(group["avg_ms"])*float64(count)
		current["p95_ms"] = math.Max(numberFromAny(current["p95_ms"]), numberFromAny(group["p95_ms"]))
		current["p99_ms"] = math.Max(numberFromAny(current["p99_ms"]), numberFromAny(group["p99_ms"]))
		current["_avg_samples"] = intFromAny(current["_avg_samples"]) + count
		groups[name] = current
	}
	for name, raw := range mapFromAny(summary["business_interfaces"]) {
		addGroup(business.Groups, name, raw)
	}
	for name, raw := range mapFromAny(summary["business_scenarios"]) {
		addGroup(business.ScenarioGroups, name, raw)
	}
}

func (m *unifiedMixedMetrics) recordGroupStarted(groupID, groupName string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.ensureGroupLocked(groupID, groupName).StartedUsers++
}

func (m *unifiedMixedMetrics) recordGroupOnline(groupID, groupName string, online bool) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	group := m.ensureGroupLocked(groupID, groupName)
	if online {
		group.OnlineCurrent++
		if group.OnlineCurrent > group.OnlinePeak {
			group.OnlinePeak = group.OnlineCurrent
		}
		return
	}
	if group.OnlineCurrent > 0 {
		group.OnlineCurrent--
	}
}

func (m *unifiedMixedMetrics) recordGroupRetired(groupID, groupName string, failed bool) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	group := m.ensureGroupLocked(groupID, groupName)
	group.RetiredUsers++
	if failed {
		group.FailedUsers++
	}
}

func (m *unifiedMixedMetrics) snapshot() (int, int, int, []map[string]any, []map[string]any, map[string]any) {
	if m == nil {
		return 0, 0, 0, nil, nil, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.scenarioAttempts, m.scenarioSuccess, m.scenarioFail,
		snapshotUnifiedActions(m.actions), snapshotUnifiedFailures(m.failures),
		snapshotUnifiedBusiness(&m.business)
}

func snapshotUnifiedActions(values map[string]*unifiedMixedActionMetric) []map[string]any {
	items := make([]*unifiedMixedActionMetric, 0, len(values))
	for _, item := range values {
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].ID < items[j].ID })
	actions := make([]map[string]any, 0, len(items))
	for _, item := range items {
		samples := item.Success + item.Fail
		avg := float64(0)
		if samples > 0 {
			avg = float64(item.TotalTime.Milliseconds()) / float64(samples)
		}
		actions = append(actions, map[string]any{
			"step_id": item.ID, "action_id": item.ID, "name": item.Name, "action": item.Action,
			"samples": samples, "success": item.Success, "fail": item.Fail, "avg_ms": avg,
		})
	}
	return actions
}

func snapshotUnifiedFailures(values map[string]int) []map[string]any {
	failures := make([]map[string]any, 0, len(values))
	for reason, count := range values {
		failures = append(failures, map[string]any{"stage": "journey", "reason": reason, "count": count})
	}
	sort.Slice(failures, func(i, j int) bool {
		return intFromAny(failures[i]["count"]) > intFromAny(failures[j]["count"])
	})
	return failures
}

func snapshotUnifiedBusiness(metric *unifiedMixedBusinessMetric) map[string]any {
	business := map[string]any{
		"total_requests":      metric.TotalRequests,
		"successful_count":    metric.Success,
		"failed_count":        metric.Fail,
		"business_rps":        0,
		"avg_ms":              0,
		"p95_ms":              metric.P95,
		"p99_ms":              metric.P99,
		"business_interfaces": map[string]any{},
		"business_scenarios":  map[string]any{},
	}
	failureSamples := make([]any, 0, len(metric.FailureSamples))
	for _, sample := range metric.FailureSamples {
		failureSamples = append(failureSamples, cloneAnyMap(sample))
	}
	business["failure_samples"] = failureSamples
	if metric.Success > 0 {
		business["avg_ms"] = metric.AvgWeighted / float64(metric.Success)
	}
	serializeGroups := func(target map[string]any, groups map[string]map[string]any) {
		for name, raw := range groups {
			group := cloneAnyMap(raw)
			count := intFromAny(group["_avg_samples"])
			if count > 0 {
				group["avg_ms"] = numberFromAny(group["avg_ms"]) / float64(count)
			}
			delete(group, "_avg_samples")
			target[name] = group
		}
	}
	serializeGroups(business["business_interfaces"].(map[string]any), metric.Groups)
	serializeGroups(business["business_scenarios"].(map[string]any), metric.ScenarioGroups)
	return business
}

func (m *unifiedMixedMetrics) snapshotGroups() []map[string]any {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ids := make([]string, 0, len(m.groups))
	for id := range m.groups {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	groups := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		group := m.groups[id]
		groups = append(groups, map[string]any{
			"id": group.ID, "name": group.Name, "flow_ref": group.FlowRef, "mode": group.Mode,
			"desired_users": group.DesiredUsers, "started_users": group.StartedUsers,
			"retired_users": group.RetiredUsers, "failed_users": group.FailedUsers,
			"online_current": group.OnlineCurrent, "online_peak": group.OnlinePeak,
			"scenario_attempts": group.ScenarioAttempts, "scenario_success": group.ScenarioSuccess,
			"scenario_fail":  group.ScenarioFail,
			"action_metrics": snapshotUnifiedActions(group.Actions),
			"failure_top":    snapshotUnifiedFailures(group.Failures),
			"business":       snapshotUnifiedBusiness(&group.Business),
		})
	}
	return groups
}

type unifiedMixedUser struct {
	server                    *Server
	job                       *jobrunner.Job
	request                   MixedStartRequest
	assignment                vuscheduler.Assignment
	state                     *mixedStepChainState
	initSteps                 []map[string]any
	loopSteps                 []map[string]any
	cleanupSteps              []map[string]any
	transactionSteps          []map[string]any
	longLived                 bool
	iteration                 int
	lastTransactionAt         time.Time
	metrics                   *unifiedMixedMetrics
	nextLoopAt                map[string]time.Time
	deadline                  time.Time
	persistentBusiness        *unifiedMixedBusinessExecution
	persistentBusinessStarted bool
	onlineOnly                bool
	behaviorInterval          time.Duration
	groupID                   string
	groupName                 string
	onlineTracked             bool
	cleanupCompleted          bool
}

type unifiedMixedBusinessResult struct {
	summary map[string]any
	done    int
	failed  int
	err     error
}

type unifiedMixedBusinessExecution struct {
	mu            sync.Mutex
	job           *jobrunner.Job
	done          chan unifiedMixedBusinessResult
	step          map[string]any
	index         int
	started       time.Time
	finished      bool
	stopRequested bool
}

func (e *unifiedMixedBusinessExecution) attachJob(job *jobrunner.Job) {
	e.mu.Lock()
	e.job = job
	stop := e.stopRequested
	e.mu.Unlock()
	if stop {
		stopUnifiedMixedBusinessJob(job)
	}
}

func (e *unifiedMixedBusinessExecution) requestStop() {
	e.mu.Lock()
	e.stopRequested = true
	job := e.job
	e.mu.Unlock()
	if job != nil {
		stopUnifiedMixedBusinessJob(job)
	}
}

func stopUnifiedMixedBusinessJob(job *jobrunner.Job) {
	if job == nil {
		return
	}
	job.Mu.Lock()
	if job.Status == "running" {
		job.Status = "stopping"
		job.StopReason = "virtual user retired"
	}
	job.Mu.Unlock()
}

func (u *unifiedMixedUser) Initialize(ctx context.Context) error {
	u.iteration = 0
	u.resetState()
	u.metrics.recordGroupStarted(u.groupID, u.groupName)
	if !u.longLived {
		return nil
	}
	if err := u.runSteps(ctx, u.initSteps); err != nil {
		return err
	}
	u.onlineTracked = true
	u.metrics.recordGroupOnline(u.groupID, u.groupName, true)
	return nil
}

func (u *unifiedMixedUser) Iterate(ctx context.Context) error {
	if !u.longLived {
		// 事务型虚拟用户允许补充执行，但不能在调度 tick 内无间隔空转。
		if !u.lastTransactionAt.IsZero() {
			cadence := time.Second
			if u.behaviorInterval > 0 {
				cadence = u.behaviorInterval
			}
			wait := cadence - time.Since(u.lastTransactionAt)
			if wait > 0 {
				timer := time.NewTimer(wait)
				defer timer.Stop()
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-timer.C:
				}
			}
		}
		u.lastTransactionAt = time.Now()
		u.iteration++
		u.request.RealBusiness["__iteration"] = u.iteration
		u.resetState()
		transactionErr := u.runSteps(ctx, u.transactionSteps)
		cleanupErr := u.runSteps(ctx, u.cleanupSteps)
		if cleanupErr == nil {
			u.cleanupCompleted = true
		}
		u.metrics.recordScenarioForGroup(u.groupID, u.groupName, transactionErr == nil && cleanupErr == nil && !u.state.failedUser)
		ensureMixedStepChainRelease(u.job, u.request, u.state)
		if transactionErr != nil {
			return transactionErr
		}
		if cleanupErr != nil {
			return cleanupErr
		}
		return nil
	}
	if u.behaviorInterval > 0 && !u.lastTransactionAt.IsZero() {
		wait := u.behaviorInterval - time.Since(u.lastTransactionAt)
		if wait > 0 {
			timer := time.NewTimer(wait)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-timer.C:
			}
		}
	}
	u.lastTransactionAt = time.Now()
	if len(u.loopSteps) == 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
			return nil
		}
	}
	return u.runLoopSteps(ctx)
}

func (u *unifiedMixedUser) Cleanup(ctx context.Context) error {
	if u.state == nil {
		return nil
	}
	if u.onlineTracked {
		u.metrics.recordGroupOnline(u.groupID, u.groupName, false)
		u.onlineTracked = false
	}
	businessErr := u.stopPersistentBusiness(ctx)
	var cleanupErr error
	if !u.cleanupCompleted {
		cleanupErr = u.runSteps(ctx, u.cleanupSteps)
	}
	ensureMixedStepChainRelease(u.job, u.request, u.state)
	if u.longLived && !u.onlineOnly {
		u.metrics.recordScenarioForGroup(u.groupID, u.groupName, businessErr == nil && cleanupErr == nil && !u.state.failedUser)
	}
	u.metrics.recordGroupRetired(u.groupID, u.groupName, businessErr != nil || cleanupErr != nil || u.state.failedUser)
	if businessErr != nil {
		return businessErr
	}
	if cleanupErr != nil {
		return cleanupErr
	}
	return nil
}

func (u *unifiedMixedUser) resetState() {
	u.cleanupCompleted = false
	u.state = &mixedStepChainState{
		started:     time.Now(),
		vars:        initialRealBusinessVars(),
		virtualUser: newRealBusinessVirtualUser(u.request),
		contextPath: filepath.Join(u.job.OutputDir, "user_contexts.jsonl"),
	}
	u.state.virtualUser.transition("initializing", "init", "", "", "")
	if u.nextLoopAt == nil {
		u.nextLoopAt = make(map[string]time.Time)
	}
}

func (u *unifiedMixedUser) runSteps(ctx context.Context, steps []map[string]any) error {
	for index, step := range steps {
		if err := u.runOneStep(ctx, step, index); err != nil {
			return err
		}
	}
	return nil
}

func (u *unifiedMixedUser) runLoopSteps(ctx context.Context) error {
	executed := false
	now := time.Now()
	for index, step := range u.loopSteps {
		mode := firstNonEmptyString(stringFromAny(step["run_mode"]), stringFromAny(step["runMode"]), "continuous")
		key := firstNonEmptyString(stringFromAny(step["id"]), fmt.Sprintf("%s-%d", stringFromAny(step["action"]), index))
		if mode == "interval" {
			due := u.nextLoopAt[key]
			if !due.IsZero() && now.Before(due) {
				continue
			}
			interval := buildRealBusinessActionSchedulePlan(step, u.request, 1).IntervalSec
			if interval <= 0 {
				interval = 1
			}
			u.nextLoopAt[key] = now.Add(time.Duration(interval) * time.Second)
		}
		if usesPersistentMixedBusinessExecution(u.longLived, step) {
			if err := u.startPersistentBusiness(ctx, step, index); err != nil {
				return err
			}
			executed = true
			continue
		}
		if err := u.runOneStep(ctx, step, index); err != nil {
			return err
		}
		executed = true
	}
	if !executed {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(20 * time.Millisecond):
		}
	}
	return nil
}

func usesPersistentMixedBusinessExecution(longLived bool, step map[string]any) bool {
	return longLived && stringFromAny(step["action"]) == "business_access" &&
		strings.EqualFold(firstNonEmptyString(stringFromAny(step["run_mode"]), stringFromAny(step["runMode"]), "continuous"), "continuous")
}

func (u *unifiedMixedUser) startPersistentBusiness(ctx context.Context, step map[string]any, index int) error {
	if u.persistentBusiness != nil {
		return u.collectPersistentBusiness(false)
	}
	if u.persistentBusinessStarted {
		return nil
	}
	if u.state == nil || !u.state.tunnelReady {
		return u.runOneStep(ctx, step, index)
	}
	remaining := time.Until(u.deadline)
	if remaining < time.Second {
		remaining = time.Second
	}
	req := cloneMixedStartRequest(u.request)
	req.Business["__continuous"] = true
	req.Business["action_duration"] = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
	req.Business["duration"] = req.Business["action_duration"]
	execution := &unifiedMixedBusinessExecution{
		done:    make(chan unifiedMixedBusinessResult, 1),
		step:    step,
		index:   index,
		started: time.Now(),
	}
	u.persistentBusiness = execution
	u.persistentBusinessStarted = true
	if u.state.virtualUser != nil {
		u.state.virtualUser.transition("business_running", "business", stringFromAny(step["action"]), firstNonEmptyString(stringFromAny(step["name"]), "业务访问"), "")
	}
	jobrunner.AppendJobLog(u.job, fmt.Sprintf("persistent business execution start user=%d duration=%s", u.assignment.UserID, remaining.Round(time.Second)))
	go func() {
		summary, done, failed, err := u.server.runMixedBusinessStageWithStartHook(u.job, req, u.state.contextPath, u.state.tunnelOK, func(job *jobrunner.Job) {
			execution.attachJob(job)
		})
		execution.done <- unifiedMixedBusinessResult{summary: summary, done: done, failed: failed, err: err}
	}()
	return nil
}

func (u *unifiedMixedUser) collectPersistentBusiness(wait bool) error {
	execution := u.persistentBusiness
	if execution == nil || execution.finished {
		return nil
	}
	var result unifiedMixedBusinessResult
	if wait {
		result = <-execution.done
	} else {
		select {
		case result = <-execution.done:
		default:
			return nil
		}
	}
	execution.finished = true
	if u.state != nil {
		u.state.businessSummary = result.summary
		u.state.businessOK += result.done
		u.state.businessFailed += result.failed
	}
	u.metrics.recordBusinessForGroup(u.groupID, u.groupName, result.summary)
	success := result.err == nil && result.failed == 0
	u.metrics.recordActionForGroup(u.groupID, u.groupName, execution.step, success, time.Since(execution.started), firstNonEmptyString(errorText(result.err), businessSummaryReason(result.summary)))
	if !success && u.state != nil {
		u.state.failedUser = true
		if u.state.virtualUser != nil {
			u.state.virtualUser.transition("failed", "business", stringFromAny(execution.step["action"]), firstNonEmptyString(stringFromAny(execution.step["name"]), "业务访问"), firstNonEmptyString(errorText(result.err), businessSummaryReason(result.summary)))
		}
		if stringFromAny(execution.step["failure_policy"]) == "stop_user" {
			return fmt.Errorf("user %d persistent business action failed: %w", u.assignment.UserID, firstError(result.err, errors.New(businessSummaryReason(result.summary))))
		}
	}
	return nil
}

func (u *unifiedMixedUser) stopPersistentBusiness(ctx context.Context) error {
	execution := u.persistentBusiness
	if execution == nil || execution.finished {
		return nil
	}
	execution.requestStop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(100 * time.Millisecond):
	}
	return u.collectPersistentBusiness(true)
}

func firstError(primary, fallback error) error {
	if primary != nil {
		return primary
	}
	return fallback
}

func businessSummaryReason(summary map[string]any) string {
	if reason := stringFromAny(summary["error"]); reason != "" {
		return reason
	}
	_, reason := businessSummaryFailure(summary)
	return reason
}

func (u *unifiedMixedUser) runOneStep(ctx context.Context, step map[string]any, index int) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	started := time.Now()
	success := u.server.runMixedJourneyStep(u.job, u.request, u.state, step, index)
	if stringFromAny(step["action"]) == "business_access" && u.state != nil {
		u.metrics.recordBusinessForGroup(u.groupID, u.groupName, u.state.businessSummary)
	}
	u.metrics.recordActionForGroup(u.groupID, u.groupName, step, success, time.Since(started), firstNonEmptyString(stringFromAny(step["reason"]), stringFromAny(step["error"])))
	if !success && stringFromAny(step["failure_policy"]) == "stop_user" {
		name := firstNonEmptyString(stringFromAny(step["name"]), stringFromAny(step["action"]), "unknown")
		return fmt.Errorf("user %d action %s failed", u.assignment.UserID, name)
	}
	return nil
}

func (s *Server) newUnifiedMixedUser(parent *jobrunner.Job, req MixedStartRequest, runtimePlan *workload.RuntimePlan, assignment vuscheduler.Assignment, metrics *unifiedMixedMetrics, deadline time.Time) (*unifiedMixedUser, error) {
	userDir := filepath.Join(parent.OutputDir, "users", fmt.Sprintf("user-%06d", assignment.UserID))
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		return nil, err
	}
	userReq := cloneMixedStartRequest(req)
	userReq.LoadPlan = nil
	userReq.WorkloadPlan = nil
	userReq.Concurrency = 1
	userReq.CSVContent = sliceCSVRows(req.CSVContent, assignment.CSVRow, 1)
	if strings.TrimSpace(userReq.CSVContent) == "" {
		return nil, fmt.Errorf("CSV row %d is unavailable for user %d", assignment.CSVRow, assignment.UserID)
	}
	userReq.RealBusiness = cloneAnyMap(req.RealBusiness)
	userReq.RealBusiness["__single_execution"] = true
	userReq.RealBusiness["__virtual_user_id"] = fmt.Sprintf("vu-%06d", assignment.UserID)
	userReq.RealBusiness["__worker_index"] = assignment.UserID
	userReq.RealBusiness["__iteration"] = 1
	localIndex := assignment.CSVRow
	if req.AgentShard != nil {
		localIndex -= maxInt(0, req.AgentShard.CSVStartRow)
	}
	var behavior *workload.BehaviorAllocation
	if runtimePlan != nil {
		behavior = runtimePlan.BehaviorForUser(localIndex)
	}
	groupID, groupName := "", ""
	if runtimePlan != nil {
		if behavior != nil {
			groupID, groupName = behavior.ID, behavior.Name
		} else {
			groupID, groupName = unifiedOnlineOnlyGroupID, "仅保持在线"
		}
	}
	scenario := firstScenarioFromRealBusiness(userReq.RealBusiness)
	if behavior != nil {
		if selected := realBusinessScenarioByID(userReq.RealBusiness, behavior.FlowRef); len(selected) > 0 {
			scenario = selected
		}
	}
	if len(scenario) > 0 {
		userReq.RealBusiness["scenarios"] = []any{scenario}
	}
	userJob := &jobrunner.Job{
		ID:        fmt.Sprintf("%s-user-%06d", parent.ID, assignment.UserID),
		Status:    "running",
		OutputDir: userDir,
		StartedAt: time.Now(),
		Command:   "unified virtual user",
		LogLines:  make([]string, 0, 32),
		Kind:      "mixed_user",
		LogMode:   parent.LogMode,
	}
	steps := enabledRealBusinessSteps(userReq)
	journeyMode := firstNonEmptyString(stringFromAny(scenario["mode"]), "transactional")
	onlineOnly := runtimePlan != nil && behavior == nil
	longLived := onlineOnly || journeyMode == "long_lived" || journeyMode == "hybrid"
	behaviorInterval := time.Duration(0)
	if behavior != nil && behavior.Mode == workload.BehaviorInterval {
		behaviorInterval = time.Duration(behavior.IntervalSec) * time.Second
	}
	user := &unifiedMixedUser{
		server: s, job: userJob, request: userReq, assignment: assignment,
		longLived: longLived, onlineOnly: onlineOnly, behaviorInterval: behaviorInterval,
		metrics: metrics, deadline: deadline, groupID: groupID, groupName: groupName,
	}
	for _, step := range steps {
		if onlineOnly && strings.EqualFold(stringFromAny(step["action"]), "business_access") {
			continue
		}
		switch unifiedMixedStepScope(step) {
		case "cleanup":
			user.cleanupSteps = append(user.cleanupSteps, step)
		case "loop":
			if longLived {
				user.loopSteps = append(user.loopSteps, step)
			} else {
				user.transactionSteps = append(user.transactionSteps, step)
			}
		default:
			if longLived || onlineOnly {
				user.initSteps = append(user.initSteps, step)
			} else {
				user.transactionSteps = append(user.transactionSteps, step)
			}
		}
	}
	return user, nil
}

func realBusinessScenarioByID(realBusiness map[string]any, id string) map[string]any {
	for _, item := range sliceFromAny(realBusiness["scenarios"]) {
		scenario := mapFromAny(item)
		if stringFromAny(scenario["id"]) == id {
			return scenario
		}
	}
	return nil
}

func unifiedMixedStepScope(step map[string]any) string {
	lifecycle := strings.ToLower(strings.TrimSpace(firstNonEmptyString(stringFromAny(step["lifecycle"]), stringFromAny(step["scope"]))))
	switch lifecycle {
	case "init", "initialization":
		return "init"
	case "loop", "online", "business":
		return "loop"
	case "cleanup", "exit":
		return "cleanup"
	}
	if realBusinessStepIsCleanup(step) {
		return "cleanup"
	}
	if realBusinessStepIsWindowAction(step) {
		return "loop"
	}
	return "init"
}

func firstMixedScenarioID(req MixedStartRequest) string {
	scenario := firstScenarioFromRealBusiness(req.RealBusiness)
	return firstNonEmptyString(stringFromAny(scenario["id"]), "default")
}

func (s *Server) runUnifiedMixedJob(job *jobrunner.Job, req MixedStartRequest) {
	plan, runtimePlan, err := resolveMixedRuntimePlan(req)
	if err != nil {
		s.finishUnifiedMixedJob(job, nil, err)
		return
	}
	if runtimePlan != nil {
		writeJSONFile(filepath.Join(job.OutputDir, "runtime_plan.json"), runtimePlan)
	}
	agentValidity := s.assessAgentCapacity(agentcapacity.Request{
		TargetOnlineUsers: plan.PeakConcurrency(),
		RequireNamespace:  true,
		ActiveBusiness:    mixedWorkloadNeedsActiveBusinessCapacity(runtimePlan),
	})
	writeJSONFile(filepath.Join(job.OutputDir, "agent_validity.json"), agentValidity)
	if agentValidity.Status == agentcapacity.StatusInvalid {
		if runtimePlan != nil {
			if output, assessmentErr := assessment.Evaluate(assessment.Input{
				RunID: job.ID, ExecutionStatus: "failed", Workload: runtimePlan.Workload,
				AgentValidities: []agentcapacity.Assessment{agentValidity}, DataComplete: false,
			}); assessmentErr == nil {
				writeJSONFile(filepath.Join(job.OutputDir, "result_summary.json"), output.ResultSummary)
				writeJSONFile(filepath.Join(job.OutputDir, "assessment.json"), output.Assessment)
			}
		}
		s.finishUnifiedMixedJob(job, nil, fmt.Errorf("Agent preflight invalid: %s", strings.Join(agentValidity.Reasons, "; ")))
		return
	}
	if strings.TrimSpace(req.CSVContent) == "" {
		s.finishUnifiedMixedJob(job, nil, errors.New("csv_content is required for unified mixed execution"))
		return
	}
	if err := validateUnifiedAgentShard(req, plan); err != nil {
		s.finishUnifiedMixedJob(job, nil, err)
		return
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stopWatcher := make(chan struct{})
	defer close(stopWatcher)
	go func() {
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-stopWatcher:
				return
			case <-ticker.C:
				if mixedJobStopping(job) {
					cancel()
					return
				}
			}
		}
	}()

	schedulerPlan := unifiedMixedSchedulerPlan(plan, req)
	source := newMixedCSVAssignmentSource(req, schedulerPlan)
	metrics := newUnifiedMixedMetrics()
	metrics.configureRuntimePlan(runtimePlan)
	deadline := time.Now().Add(schedulerPlan.PlannedDuration())
	// The scheduler ticks every 100ms (10/s), and writeUnifiedMixedSummary does a
	// full JSON marshal + file rewrite of live_summary.json/summary.json (plus
	// result_summary.json/assessment.json when a runtime plan is present) on
	// every tick. That is 20-40 full rewrites per second for the lifetime of the
	// job, which both wastes disk I/O and -- combined with a status poll landing
	// mid-write -- widens the window in which a concurrent reader can observe a
	// partially written file. Throttle to the same cadence the GUI already
	// polls at (LiveSummaryIntervalSec, same field and default/ceiling as the
	// mixed-journey-parts path in main.go), and always write once more after
	// the loop so the final state is never stale. vuscheduler.Run invokes
	// Snapshot from a single goroutine (see internal/vuscheduler/scheduler.go),
	// so lastWrittenAt needs no locking here.
	liveSummaryInterval := time.Duration(maxInt(1, minInt(60, req.LiveSummaryIntervalSec))) * time.Second
	lastWrittenAt := time.Time{}
	result := runUnifiedMixed(ctx, schedulerPlan, source, func(assignment vuscheduler.Assignment, reporter vuscheduler.Reporter) vuscheduler.Worker {
		user, createErr := s.newUnifiedMixedUser(job, req, runtimePlan, assignment, metrics, deadline)
		if createErr != nil {
			return &unifiedMixedErrorWorker{err: createErr}
		}
		return user
	}, vuscheduler.Options{
		Tick:             100 * time.Millisecond,
		SnapshotInterval: vuscheduler.RetentionSnapshotInterval(schedulerPlan.PlannedDuration(), 1800),
		MaxSnapshots:     1800,
		Snapshot: func(snapshot vuscheduler.Snapshot) {
			if !lastWrittenAt.IsZero() && snapshot.At.Sub(lastWrittenAt) < liveSummaryInterval {
				return
			}
			lastWrittenAt = snapshot.At
			s.writeUnifiedMixedSummary(job, req, plan, runtimePlan, agentValidity, vuscheduler.Result{Snapshots: []vuscheduler.Snapshot{snapshot}}, metrics, false)
		},
	})
	s.writeUnifiedMixedSummary(job, req, plan, runtimePlan, agentValidity, result, metrics, true)
	writeUnifiedMixedJourneyDebug(job.OutputDir)
	s.finishUnifiedMixedJob(job, &result, nil)
}

func writeUnifiedMixedJourneyDebug(outputDir string) {
	entries, err := os.ReadDir(filepath.Join(outputDir, "users"))
	if err != nil {
		return
	}
	journeys := make([]any, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		path := filepath.Join(outputDir, "users", entry.Name(), "journey_debug.json")
		body, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var debug map[string]any
		if json.Unmarshal(body, &debug) != nil {
			continue
		}
		debug["user_job_id"] = entry.Name()
		journeys = append(journeys, debug)
	}
	if len(journeys) == 0 {
		return
	}
	writeJSONFile(filepath.Join(outputDir, "journey_debug.json"), map[string]any{
		"kind":             "real_business_journey_debug_aggregate",
		"generated_at":     time.Now().Format(time.RFC3339),
		"diagnostic_scope": "all_virtual_users",
		"journeys":         journeys,
	})
}

func resolveMixedRuntimePlan(req MixedStartRequest) (loadplan.Plan, *workload.RuntimePlan, error) {
	if req.WorkloadPlan != nil {
		compiled, err := workload.Compile(*req.WorkloadPlan)
		if err != nil {
			return loadplan.Plan{}, nil, fmt.Errorf("invalid workload plan: %w", err)
		}
		return compiled.LoadPlan, &compiled, nil
	}
	if req.LoadPlan == nil {
		return loadplan.Plan{}, nil, errors.New("workload_plan or load_plan is required")
	}
	plan, err := req.LoadPlan.Validated()
	if err != nil {
		return loadplan.Plan{}, nil, fmt.Errorf("invalid load plan: %w", err)
	}
	return plan, nil, nil
}

// onlineIdleFlowRef 是真实业务里只保持在线（登录建连后仅做令牌刷新）的场景 ID，
// 与 gui-modern/src/workloadPlan.ts 的 ONLINE_IDLE_FLOW_REF 保持一致。
const onlineIdleFlowRef = "real-online-idle"

// mixedWorkloadNeedsActiveBusinessCapacity 判断本次混合/真实业务运行是否要按
// 活跃业务口径估算 Agent 容量。只有全部行为都只是保持在线时才按在线口径：
// workload 显式声明为 online，或所有 behavior 都指向只保活的场景。没有
// workload_plan 的旧 load_plan 路径、以及任何其它行为（业务访问、登出重登、
// 自定义流程）都按更保守的活跃业务口径。
func mixedWorkloadNeedsActiveBusinessCapacity(runtimePlan *workload.RuntimePlan) bool {
	if runtimePlan == nil {
		return true
	}
	if runtimePlan.Workload.Kind == workload.KindOnline {
		return false
	}
	behaviors := runtimePlan.Workload.Behaviors
	if len(behaviors) == 0 {
		return true
	}
	for _, behavior := range behaviors {
		if strings.TrimSpace(behavior.FlowRef) != onlineIdleFlowRef {
			return true
		}
	}
	return false
}

func validateUnifiedAgentShard(req MixedStartRequest, plan loadplan.Plan) error {
	if req.AgentShard == nil {
		return nil
	}
	start := maxInt(0, req.AgentShard.CSVStartRow)
	end := req.AgentShard.CSVEndRow
	if end < start {
		return fmt.Errorf("Agent CSV shard range is invalid: start=%d end=%d", start, end)
	}
	available := end - start + 1
	if available < plan.PeakConcurrency() {
		return fmt.Errorf("Agent CSV shard rows %d are insufficient for peak concurrency %d", available, plan.PeakConcurrency())
	}
	if countCSVRows(req.CSVContent) < end+1 {
		return fmt.Errorf("Agent CSV shard end row %d exceeds available CSV rows %d", end, countCSVRows(req.CSVContent))
	}
	return nil
}

type unifiedMixedErrorWorker struct{ err error }

func (w *unifiedMixedErrorWorker) Initialize(context.Context) error { return w.err }
func (w *unifiedMixedErrorWorker) Iterate(context.Context) error    { return w.err }
func (w *unifiedMixedErrorWorker) Cleanup(context.Context) error    { return nil }

func (s *Server) writeUnifiedMixedSummary(job *jobrunner.Job, req MixedStartRequest, plan loadplan.Plan, runtimePlan *workload.RuntimePlan, agentValidity agentcapacity.Assessment, result vuscheduler.Result, metrics *unifiedMixedMetrics, final bool) {
	last := map[string]any{}
	elapsedSec := 0
	if len(result.Snapshots) > 1 {
		elapsedSec = maxInt(0, int(result.Snapshots[len(result.Snapshots)-1].At.Sub(result.Snapshots[0].At).Seconds()))
	}
	if elapsedSec == 0 && job != nil {
		job.Mu.Lock()
		startedAt := job.StartedAt
		job.Mu.Unlock()
		if !startedAt.IsZero() {
			elapsedSec = maxInt(0, int(time.Since(startedAt).Seconds()))
		}
	}
	plannedSec := int(plan.PlannedDuration() / time.Second)
	if len(result.Snapshots) > 0 {
		lastSnapshot := result.Snapshots[len(result.Snapshots)-1]
		last = map[string]any{
			"stage_id":     lastSnapshot.StageID,
			"target":       lastSnapshot.Target,
			"started":      lastSnapshot.Started,
			"initializing": lastSnapshot.Initializing,
			"ready":        lastSnapshot.Ready,
			"online":       lastSnapshot.Online,
			"looping":      lastSnapshot.Looping,
			"cleaning":     lastSnapshot.Cleaning,
			"failed":       lastSnapshot.Failed,
			"target_users": lastSnapshot.Target,
		}
	}
	attempts, scenarioSuccess, scenarioFail, actionMetrics, failureTop, businessSummary := metrics.snapshot()
	groupMetrics := metrics.snapshotGroups()
	// RetiredUsers 是调度器当前轮次已经退出的虚拟用户数，不能用累计场景次数替代。
	doneUsers := maxInt(0, result.RetiredUsers-intFromAny(last["failed"]))
	peakOnline, peakReady := result.PeakOnline, result.PeakReady
	if peakOnline == 0 && peakReady == 0 {
		for _, snapshot := range result.Snapshots {
			peakOnline = maxInt(peakOnline, snapshot.Online)
			peakReady = maxInt(peakReady, snapshot.Ready)
		}
	}
	stageRows := make([]map[string]any, 0, len(plan.Stages))
	for _, stage := range plan.Stages {
		stageRows = append(stageRows, map[string]any{
			"id": stage.ID, "name": stage.Name, "target_concurrency": stage.TargetConcurrency,
			"concurrency": stage.TargetConcurrency, "duration_sec": int((stage.Transition + stage.Hold) / time.Second),
			"transition_sec": int(stage.Transition / time.Second), "hold_sec": int(stage.Hold / time.Second),
		})
	}
	stageMetrics := map[string]any{}
	for _, item := range actionMetrics {
		stage := firstNonEmptyString(realBusinessActionStage(stringFromAny(item["action"])), stringFromAny(item["action"]), "unknown")
		current := mapFromAny(stageMetrics[stage])
		current["success"] = intFromAny(current["success"]) + intFromAny(item["success"])
		current["fail"] = intFromAny(current["fail"]) + intFromAny(item["fail"])
		current["avg_ms"] = numberFromAny(item["avg_ms"])
		stageMetrics[stage] = current
	}
	selected := firstScenarioFromRealBusiness(req.RealBusiness)
	selectedName := firstNonEmptyString(stringFromAny(selected["name"]), firstMixedScenarioID(req))
	scenarioTPS := float64(0)
	if elapsedSec > 0 {
		scenarioTPS = float64(attempts) / float64(elapsedSec)
		businessSummary["business_rps"] = float64(intFromAny(businessSummary["total_requests"])) / float64(elapsedSec)
	}
	businessSummary["elapsed_sec"] = elapsedSec
	if total := intFromAny(businessSummary["total_requests"]); total > 0 {
		businessSummary["success_rate"] = float64(intFromAny(businessSummary["successful_count"])) / float64(total)
	}
	summary := map[string]any{
		"kind":                     "mixed_journey_unified_v1",
		"implementation":           "unified_virtual_user_scheduler_v1",
		"load_model":               plan.Model,
		"configured_concurrency":   plan.PeakConcurrency(),
		"planned_duration_sec":     int(plan.PlannedDuration() / time.Second),
		"started_users":            result.StartedUsers,
		"retired_users":            result.RetiredUsers,
		"assignment_errors":        result.AssignmentErrs,
		"active_workers":           intFromAny(last["started"]),
		"worker_count":             plan.PeakConcurrency(),
		"elapsed_sec":              elapsedSec,
		"remaining_sec":            maxInt(0, plannedSec-elapsedSec),
		"journey_attempts":         attempts,
		"cumulative_journeys":      attempts,
		"completed_users":          scenarioSuccess,
		"failed_users":             scenarioFail,
		"scenario_tps":             scenarioTPS,
		"overall_rps":              scenarioTPS,
		"online_effective_current": intFromAny(last["online"]),
		"online_effective_peak":    peakOnline,
		"peak_online_users":        peakOnline,
		"peak_ready_clients":       peakReady,
		"user_states": map[string]any{
			"pending":      maxInt(0, intFromAny(last["target_users"])-intFromAny(last["started"])),
			"initializing": intFromAny(last["initializing"]), "ready": intFromAny(last["ready"]),
			"online": intFromAny(last["online"]), "business_running": intFromAny(last["looping"]),
			"cleanup": intFromAny(last["cleaning"]), "done": doneUsers, "failed": intFromAny(last["failed"]),
		},
		"runtime":                 last,
		"runtime_timeline":        result.Snapshots,
		"selected_scenario":       firstMixedScenarioID(req),
		"selected_scenario_names": []string{selectedName},
		"load_stages":             stageRows,
		"stages":                  stageMetrics,
		"action_metrics":          actionMetrics,
		"step_results":            actionMetrics,
		"scenario_results": []map[string]any{{
			"scenario_id": firstMixedScenarioID(req), "scenario_name": selectedName,
			"total_users": attempts, "completed_users": scenarioSuccess, "failed_users": scenarioFail,
			"scenario_tps": scenarioTPS,
		}},
		"failure_top":    failureTop,
		"business":       businessSummary,
		"groups":         groupMetrics,
		"agent_validity": agentValidity,
	}
	if runtimePlan != nil {
		summary["workload_plan"] = runtimePlan.Workload
		summary["runtime_plan"] = runtimePlan
	}
	if final && runtimePlan != nil {
		totalRequests := int64(intFromAny(businessSummary["total_requests"]))
		failedRequests := int64(intFromAny(businessSummary["failed_count"]))
		stableSec := maxInt(0, elapsedSec-runtimePlan.Workload.Population.RampUpSec)
		executionStatus := "completed"
		if result.AssignmentErrs > 0 {
			executionStatus = "failed"
		}
		assessmentOutput, assessmentErr := assessment.Evaluate(assessment.Input{
			RunID: job.ID, ExecutionStatus: executionStatus, Workload: runtimePlan.Workload,
			AgentValidities: []agentcapacity.Assessment{agentValidity}, PeakOnlineUsers: peakOnline,
			StableDurationSec: stableSec, TotalRequests: totalRequests, FailedRequests: failedRequests,
			ExpectedRequests: mixedRequestExpectsBusiness(req),
			DataComplete:     true,
		})
		if assessmentErr == nil {
			summary["result_summary"] = assessmentOutput.ResultSummary
			summary["assessment"] = assessmentOutput.Assessment
			writeJSONFile(filepath.Join(job.OutputDir, "result_summary.json"), assessmentOutput.ResultSummary)
			writeJSONFile(filepath.Join(job.OutputDir, "assessment.json"), assessmentOutput.Assessment)
		}
	}
	writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
	if final {
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
	}
}

func mixedRequestExpectsBusiness(req MixedStartRequest) bool {
	if boolFromAny(req.Business["enabled"]) {
		return true
	}
	for _, raw := range sliceFromAny(mapFromAny(req.RealBusiness)["scenarios"]) {
		for _, step := range sliceFromAny(mapFromAny(raw)["steps"]) {
			item := mapFromAny(step)
			if boolFromAny(item["enabled"]) && stringFromAny(item["action"]) == "business_access" {
				return true
			}
		}
	}
	return false
}

func (s *Server) finishUnifiedMixedJob(job *jobrunner.Job, result *vuscheduler.Result, err error) {
	job.Mu.Lock()
	defer job.Mu.Unlock()
	job.FinishedAt = time.Now()
	if err != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		return
	}
	stopping := job.Status == "stopping" || job.StopReason != ""
	if stopping {
		job.Status = "stopped"
		return
	}
	if result != nil && result.AssignmentErrs > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("unified scheduler could not allocate %d users", result.AssignmentErrs)
		return
	}
	job.Status = "done"
	job.ExitCode = 0
}
