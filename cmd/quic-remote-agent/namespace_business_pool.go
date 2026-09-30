package main

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"quic-loader/internal/clientruntime"
	businessflow "quic-loader/internal/flow"
	"quic-loader/internal/jobrunner"
)

// namespaceBusinessScenario mirrors the portable business scenario JSON. It is
// deliberately small: uploads/download persistence remain the responsibility of
// the dedicated business-loader, while pool traffic is HTTP/3-only.
type namespaceBusinessScenario struct {
	Interfaces []namespaceBusinessInterface `json:"interfaces"`
	Scenarios  []namespaceBusinessFlow      `json:"scenarios"`
}
type namespaceBusinessInterface struct {
	ID              string                       `json:"id"`
	Name            string                       `json:"name"`
	Kind            string                       `json:"kind"`
	Method          string                       `json:"method"`
	URL             string                       `json:"url"`
	Headers         map[string]string            `json:"headers"`
	Cookies         map[string]string            `json:"cookies"`
	Body            string                       `json:"body"`
	ContentType     string                       `json:"content_type,omitempty"`
	Validation      namespaceBusinessValidation  `json:"validation"`
	Extractors      []namespaceBusinessExtractor `json:"extractors"`
	Audit           bool                         `json:"audit,omitempty"`
	AuditTargetType string                       `json:"audit_target_type,omitempty"`
	AuditExpected   string                       `json:"audit_expected,omitempty"`
}
type namespaceBusinessValidation struct {
	StatusCodes []int             `json:"status_codes"`
	Contains    []string          `json:"contains"`
	JSONEquals  map[string]string `json:"json_equals"`
}
type namespaceBusinessExtractor struct {
	Name string `json:"name"`
	From string `json:"from"`
	Path string `json:"path"`
}
type namespaceBusinessFlow struct {
	ID       string                  `json:"id"`
	Name     string                  `json:"name"`
	Mode     string                  `json:"mode"`
	Weight   int                     `json:"weight"`
	Disabled bool                    `json:"disabled"`
	ThinkMs  int                     `json:"think_ms"`
	Steps    []namespaceBusinessStep `json:"steps"`
	Flow     map[string]any          `json:"flow,omitempty"`
}
type namespaceBusinessStep struct {
	InterfaceID string `json:"interface_id"`
	Weight      int    `json:"weight"`
	ThinkMs     int    `json:"think_ms"`
	Enabled     *bool  `json:"enabled,omitempty"`
}
type namespaceBusinessContext struct {
	User       string                       `json:"user"`
	Username   string                       `json:"username"`
	CSV        map[string]string            `json:"csv"`
	Control    map[string]string            `json:"control"`
	Business   map[string]string            `json:"business"`
	tokenState *namespaceBusinessTokenState `json:"-"`
}

// The keepalive scheduler and the namespace business worker run concurrently.
// Keep the refreshed token outside the decoded maps so a request never reads a
// map while the refresh goroutine is mutating it.
type namespaceBusinessTokenState struct {
	mu    sync.RWMutex
	token string
}

func newNamespaceBusinessTokenState(token string) *namespaceBusinessTokenState {
	return &namespaceBusinessTokenState{token: token}
}

func (s *namespaceBusinessTokenState) load() string {
	if s == nil {
		return ""
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.token
}

func (s *namespaceBusinessTokenState) store(token string) {
	if s == nil || strings.TrimSpace(token) == "" {
		return
	}
	s.mu.Lock()
	s.token = token
	s.mu.Unlock()
}

type namespaceBusinessMetric struct {
	At              time.Time `json:"at"`
	ClientIdx       int       `json:"client_index"`
	Namespace       string    `json:"namespace"`
	User            string    `json:"user"`
	Scenario        string    `json:"scenario"`
	Interface       string    `json:"interface"`
	Target          string    `json:"target"`
	Audit           bool      `json:"audit"`
	AuditTargetType string    `json:"audit_target_type,omitempty"`
	AuditExpected   string    `json:"audit_expected,omitempty"`
	Success         bool      `json:"success"`
	StatusCode      int       `json:"status_code"`
	LatencyMs       int64     `json:"latency_ms"`
	BytesSent       int64     `json:"bytes_sent"`
	BytesRecv       int64     `json:"bytes_recv"`
	ErrorType       string    `json:"error_type,omitempty"`
	ErrorMsg        string    `json:"error_msg,omitempty"`
}
type namespaceBusinessTask struct {
	client   int
	queuedAt time.Time
}

type namespaceBusinessProgress struct {
	Scheduled            int
	Active               int64
	Completed            int64
	PlannedSec           int
	RequestedParallelism int
	WorkerLimit          int
	QueueDepth           int
	QueueDelayMaxMicros  int64
	ConfiguredRPS        float64
	KeepAliveRequested   bool
	RunMode              string
}

type namespaceBusinessRateLimiter struct {
	mu       sync.Mutex
	interval time.Duration
	next     time.Time
}

func newNamespaceBusinessRateLimiter(rps float64) *namespaceBusinessRateLimiter {
	if rps <= 0 {
		return nil
	}
	interval := time.Duration(float64(time.Second) / rps)
	if interval < time.Nanosecond {
		interval = time.Nanosecond
	}
	return &namespaceBusinessRateLimiter{interval: interval}
}

func (l *namespaceBusinessRateLimiter) waitUntil(deadline time.Time, shouldStop func() bool) bool {
	if l == nil {
		return true
	}
	l.mu.Lock()
	now := time.Now()
	if l.next.Before(now) {
		l.next = now
	}
	due := l.next
	l.next = l.next.Add(l.interval)
	l.mu.Unlock()
	if !due.Before(deadline) {
		return false
	}
	for wait := time.Until(due); wait > 0; wait = time.Until(due) {
		if shouldStop != nil && shouldStop() {
			return false
		}
		if wait > 100*time.Millisecond {
			wait = 100 * time.Millisecond
		}
		timer := time.NewTimer(wait)
		<-timer.C
	}
	if shouldStop != nil && shouldStop() {
		return false
	}
	return true
}

var namespaceTemplateRE = regexp.MustCompile(`\$\{([A-Za-z0-9_.-]+)\}`)

func (s *Server) runNamespaceWorkerPoolBusinessJob(job *jobrunner.Job, scenarioPath string, instances []WireGuardClientInstance, rawContexts []json.RawMessage, req WireGuardClientsBusinessStartRequest) {
	started := time.Now()
	duration, err := time.ParseDuration(req.Duration)
	if err != nil {
		s.finishNamespaceBusinessJob(job, started, clientruntime.Snapshot{}, clientruntime.Snapshot{}, nil, 0, 0, 0, 0, nil, err)
		return
	}
	if len(instances) == 0 || len(rawContexts) < len(instances) {
		s.finishNamespaceBusinessJob(job, started, clientruntime.Snapshot{}, clientruntime.Snapshot{}, nil, 0, 0, 0, 0, nil, fmt.Errorf("namespace instances and contexts are required"))
		return
	}
	content, err := os.ReadFile(scenarioPath)
	if err != nil {
		s.finishNamespaceBusinessJob(job, started, clientruntime.Snapshot{}, clientruntime.Snapshot{}, nil, 0, 0, 0, 0, nil, err)
		return
	}
	var scenario namespaceBusinessScenario
	if err := json.Unmarshal(content, &scenario); err != nil {
		s.finishNamespaceBusinessJob(job, started, clientruntime.Snapshot{}, clientruntime.Snapshot{}, nil, 0, 0, 0, 0, nil, fmt.Errorf("parse business scenario: %w", err))
		return
	}
	interfaces := map[string]namespaceBusinessInterface{}
	for _, item := range scenario.Interfaces {
		interfaces[item.ID] = item
	}
	flows := make([]namespaceBusinessFlow, 0, len(scenario.Scenarios))
	for _, item := range scenario.Scenarios {
		if !item.Disabled && (len(item.Steps) > 0 || len(item.Flow) > 0) {
			flows = append(flows, item)
		}
	}
	if len(flows) == 0 || len(interfaces) == 0 {
		s.finishNamespaceBusinessJob(job, started, clientruntime.Snapshot{}, clientruntime.Snapshot{}, nil, 0, 0, 0, 0, nil, fmt.Errorf("business scenario has no enabled requests"))
		return
	}
	contexts := make([]namespaceBusinessContext, len(instances))
	for i := range instances {
		if err := json.Unmarshal(rawContexts[i], &contexts[i]); err != nil {
			s.finishNamespaceBusinessJob(job, started, clientruntime.Snapshot{}, clientruntime.Snapshot{}, nil, 0, 0, 0, 0, nil, fmt.Errorf("parse context %d: %w", i+1, err))
			return
		}
		if contexts[i].User == "" {
			contexts[i].User = firstNonEmptyString(contexts[i].Username, instances[i].Username)
		}
		if contexts[i].Business == nil {
			contexts[i].Business = map[string]string{}
		}
		contexts[i].tokenState = newNamespaceBusinessTokenState(firstNonEmptyString(
			contexts[i].Business["token"], contexts[i].Control["token"], contexts[i].CSV["token"],
			contexts[i].Business["access_token"], contexts[i].Control["access_token"], contexts[i].CSV["access_token"],
			contexts[i].Business["accessToken"], contexts[i].Control["accessToken"], contexts[i].CSV["accessToken"],
		))
	}
	workers := namespaceBusinessWorkerCount(len(instances), req.ClientParallelism)
	requestedParallelism := req.ClientParallelism
	if requestedParallelism <= 0 {
		requestedParallelism = defaultWireGuardBusinessWorkers
	}
	isLoadMode := strings.EqualFold(strings.TrimSpace(req.RunMode), "load") || (strings.TrimSpace(req.RunMode) == "" && req.Iterations <= 0 && duration > 0)
	if isLoadMode {
		// Load mode models active clients, not a finite validation queue. Every
		// selected namespace therefore gets one long-lived worker for the run.
		workers = len(instances)
	}
	iterations := req.Iterations
	if iterations <= 0 && !isLoadMode {
		iterations = 1
	}
	plannedDurationSec := int(duration.Seconds())
	deadline := started.Add(duration)
	if !isLoadMode {
		plannedDurationSec = int((time.Duration((len(instances)+workers-1)/workers) * duration).Seconds())
	}
	interfaceMetrics := clientruntime.NewAggregator(50)
	scenarioMetrics := clientruntime.NewAggregator(0)
	job.Mu.Lock()
	if isLoadMode {
		job.Command = fmt.Sprintf("namespace QUIC business load-test clients=%d workers=%d duration=%s interval=%s", len(instances), workers, duration, time.Duration(req.PullIntervalSec)*time.Second)
	} else {
		job.Command = fmt.Sprintf("namespace QUIC business worker-pool clients=%d workers=%d iterations=%d interval=%s", len(instances), workers, iterations, time.Duration(req.PullIntervalSec)*time.Second)
	}
	job.Mu.Unlock()
	if isLoadMode {
		jobrunner.AppendJobLog(job, fmt.Sprintf("namespace QUIC load test started: clients=%d workers=%d duration=%s", len(instances), workers, duration))
	} else {
		jobrunner.AppendJobLog(job, fmt.Sprintf("namespace QUIC worker pool started: clients=%d workers=%d iterations=%d", len(instances), workers, iterations))
	}
	// stop is closed at line ~297 to signal the token-keepalive goroutines before
	// refreshWG.Wait(), and again via defer to cover the early-return paths above.
	// Closing a channel twice panics, so the release is funnelled through a
	// sync.Once: the explicit call keeps the signal-then-wait ordering, and the
	// defer remains a safety net for any future early return.
	stop := make(chan struct{})
	var stopOnce sync.Once
	releaseStop := func() { stopOnce.Do(func() { close(stop) }) }
	defer releaseStop()
	var refreshWG sync.WaitGroup
	var refresh *wireGuardTokenKeepaliveStats
	if req.TokenRefreshSec > 0 {
		refresh = startWireGuardTokenKeepalive(job, instances, rawContexts, req.TokenRefreshSec, req.InsecureTLS, stop, &refreshWG, func(index int, token string) {
			if index >= 0 && index < len(contexts) {
				contexts[index].tokenState.store(token)
			}
		})
	}
	tasks := make(chan namespaceBusinessTask, len(instances))
	metrics := make(chan namespaceBusinessMetric, workers*4)
	rateLimiter := newNamespaceBusinessRateLimiter(req.RPS)
	var workerWG sync.WaitGroup
	var active int64
	var activePeak int64
	var completedClients int64
	var queueDelayTotalMicros int64
	var queueDelayCount int64
	var queueDelayMaxMicros int64
	runtimeStop := make(chan struct{})
	runtimeDone := make(chan struct{})
	defer func() {
		close(runtimeStop)
		<-runtimeDone
		s.clearRuntimeJob(job.ID)
	}()
	go func() {
		defer close(runtimeDone)
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		for {
			snapshot := agentRuntimeSnapshot{
				WorkerLimit: workers, WorkerUsed: int(atomic.LoadInt64(&active)),
				QueueDepth: len(tasks),
			}
			s.updateRuntimeJob(job.ID, snapshot)
			select {
			case <-runtimeStop:
				return
			case <-ticker.C:
			}
		}
	}()
	for n := 0; n < workers; n++ {
		workerWG.Add(1)
		go func(seed int64) {
			defer workerWG.Done()
			rng := rand.New(rand.NewSource(time.Now().UnixNano() + seed))
			for task := range tasks {
				queueDelayMicros := time.Since(task.queuedAt).Microseconds()
				if queueDelayMicros < 0 {
					queueDelayMicros = 0
				}
				atomic.AddInt64(&queueDelayTotalMicros, queueDelayMicros)
				atomic.AddInt64(&queueDelayCount, 1)
				updateNamespaceBusinessMax(&queueDelayMaxMicros, queueDelayMicros)
				if mixedJobStopping(job) {
					continue
				}
				nowActive := atomic.AddInt64(&active, 1)
				updateNamespaceBusinessMax(&activePeak, nowActive)
				completedAllRounds := true
				for round := 0; (isLoadMode && time.Now().Before(deadline)) || (!isLoadMode && round < iterations); round++ {
					if mixedJobStopping(job) || (isLoadMode && time.Now().After(deadline)) {
						completedAllRounds = !isLoadMode
						break
					}
					roundStarted := time.Now()
					businessFlow := pickNamespaceBusinessScenario(flows, rng)
					if !s.runNamespaceBusinessScenario(job, instances[task.client], &contexts[task.client], businessFlow, interfaces, req, deadline, isLoadMode, rateLimiter, rng, metrics) {
						completedAllRounds = false
					}
					if !completedAllRounds {
						break
					}
					if (isLoadMode && time.Now().Before(deadline)) || (!isLoadMode && round+1 < iterations) {
						interval := maxInt(1, req.PullIntervalSec)
						if isLoadMode && req.PullIntervalSec <= 0 {
							interval = 0
						}
						if interval > 0 {
							wait := time.Until(roundStarted.Add(time.Duration(interval) * time.Second))
							if wait > 0 {
								timer := time.NewTimer(wait)
								select {
								case <-timer.C:
								case <-runtimeStop:
									if !timer.Stop() {
										<-timer.C
									}
									completedAllRounds = false
								}
							}
						}
					}
					if !completedAllRounds {
						break
					}
				}
				atomic.AddInt64(&active, -1)
				if completedAllRounds {
					atomic.AddInt64(&completedClients, 1)
				}
			}
		}(int64(n))
	}
	go func() {
		defer close(tasks)
		if !isLoadMode {
			for i := range instances {
				tasks <- namespaceBusinessTask{client: i, queuedAt: time.Now()}
			}
			return
		}
		// In load mode each client is scheduled exactly once. Its worker owns
		// the client until the common deadline, so later clients cannot be
		// starved by repeated tasks from the first few clients.
		for i := range instances {
			if mixedJobStopping(job) || time.Now().After(deadline) {
				return
			}
			select {
			case tasks <- namespaceBusinessTask{client: i, queuedAt: time.Now()}:
			case <-runtimeStop:
				return
			}
		}
	}()
	writeLiveSummary := func() {
		interfacesSnapshot := interfaceMetrics.Snapshot()
		scenariosSnapshot := scenarioMetrics.Snapshot()
		total := interfacesSnapshot.Total
		summary := map[string]any{
			"kind": "wireguard_clients_namespace_quic_worker_pool", "implementation": "namespace_quic_worker_pool_v3",
			"run_mode":   map[bool]string{true: "load", false: "validation"}[isLoadMode],
			"started_at": started, "updated_at": time.Now(), "elapsed_sec": time.Since(started).Seconds(),
			"planned_duration_sec": plannedDurationSec, "total_requests": total,
			"successful_count": interfacesSnapshot.Success, "failed_count": interfacesSnapshot.Fail,
			"failure_samples": interfacesSnapshot.FailureSamples, "business_interfaces": clientRuntimeGroups(interfacesSnapshot.Groups),
			"business_scenarios": clientRuntimeGroups(scenariosSnapshot.Groups), "scheduled_clients": len(instances),
			"active_clients": atomic.LoadInt64(&active), "completed_clients": atomic.LoadInt64(&completedClients),
			"requested_client_parallelism": requestedParallelism, "worker_limit": workers, "queue_depth": len(tasks),
			"queue_delay_count":  atomic.LoadInt64(&queueDelayCount),
			"queue_delay_avg_ms": queueDelayMillis(atomic.LoadInt64(&queueDelayTotalMicros), atomic.LoadInt64(&queueDelayCount)),
			"queue_delay_max_ms": queueDelayMillis(atomic.LoadInt64(&queueDelayMaxMicros), 1), "iterations": iterations,
			"configured_rps": req.RPS, "rps_enforced": req.RPS > 0,
			"keep_alive_requested": req.KeepAlive, "keep_alive_enforced": false,
		}
		if req.KeepAlive {
			limitations := []string{}
			if req.KeepAlive {
				limitations = append(limitations, "namespace 请求通过独立 curl 子进程执行，keep_alive 尚未实现跨请求连接复用")
			}
			summary["runtime_limitations"] = limitations
		}
		if total > 0 {
			summary["success_rate"] = float64(interfacesSnapshot.Success) / float64(total)
			summary["business_rps"] = float64(total) / maxFloat(1, time.Since(started).Seconds())
		}
		writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
	}
	summaryStop := make(chan struct{})
	var summaryWG sync.WaitGroup
	summaryWG.Add(1)
	go func() {
		defer summaryWG.Done()
		writeLiveSummary()
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-summaryStop:
				writeLiveSummary()
				return
			case <-ticker.C:
				writeLiveSummary()
			}
		}
	}()
	go func() { workerWG.Wait(); close(metrics) }()
	var auditRecords []map[string]any
	timelineWriter, _ := newNamespaceTimelineWriter(job.OutputDir)
	defer timelineWriter.close()

	for metric := range metrics {
		failure := map[string]any(nil)
		if !metric.Success {
			failure = map[string]any{"at": metric.At, "user": metric.User, "scenario": metric.Scenario, "interface": metric.Interface, "status_code": metric.StatusCode, "error_type": metric.ErrorType, "error_msg": metric.ErrorMsg}
		}
		interfaceMetrics.Add(clientruntime.Metric{Group: metric.Interface, Success: metric.Success, LatencyMs: metric.LatencyMs, BytesSent: metric.BytesSent, BytesRecv: metric.BytesRecv, Failure: failure})
		scenarioMetrics.Add(clientruntime.Metric{Group: metric.Scenario, Success: metric.Success, LatencyMs: metric.LatencyMs, BytesSent: metric.BytesSent, BytesRecv: metric.BytesRecv})

		timelineWriter.write(metric)

		auditRecords = append(auditRecords, namespaceBusinessAuditRecord(metric))
	}
	close(summaryStop)
	summaryWG.Wait()
	releaseStop()
	refreshWG.Wait()
	s.finishNamespaceBusinessJob(job, started, interfaceMetrics.Snapshot(), scenarioMetrics.Snapshot(), refresh, atomic.LoadInt64(&queueDelayTotalMicros), atomic.LoadInt64(&queueDelayCount), atomic.LoadInt64(&activePeak), 0, auditRecords, nil, namespaceBusinessProgress{
		Scheduled: len(instances), Active: atomic.LoadInt64(&active), Completed: atomic.LoadInt64(&completedClients), PlannedSec: plannedDurationSec,
		RequestedParallelism: requestedParallelism, WorkerLimit: workers, QueueDepth: len(tasks), QueueDelayMaxMicros: atomic.LoadInt64(&queueDelayMaxMicros),
		ConfiguredRPS: req.RPS, KeepAliveRequested: req.KeepAlive, RunMode: map[bool]string{true: "load", false: "validation"}[isLoadMode],
	})
}

func namespaceBusinessWorkerCount(clients, configured int) int {
	if clients <= 0 {
		return 0
	}
	if configured <= 0 {
		configured = defaultWireGuardBusinessWorkers
	}
	return minInt(clients, minInt(maxWireGuardBusinessWorkers, configured))
}

func queueDelayMillis(totalMicros, count int64) float64 {
	if count <= 0 {
		return 0
	}
	return float64(totalMicros) / float64(count) / 1000
}

func pickNamespaceBusinessScenario(flows []namespaceBusinessFlow, rng *rand.Rand) namespaceBusinessFlow {
	if len(flows) == 0 {
		return namespaceBusinessFlow{}
	}
	if len(flows) == 1 {
		return flows[0]
	}
	total := 0
	for _, item := range flows {
		total += maxInt(1, item.Weight)
	}
	selected := rng.Intn(total)
	for _, item := range flows {
		selected -= maxInt(1, item.Weight)
		if selected < 0 {
			return item
		}
	}
	return flows[0]
}

func pickNamespaceBusinessStep(steps []namespaceBusinessStep, rng *rand.Rand) (namespaceBusinessStep, bool) {
	enabled := make([]namespaceBusinessStep, 0, len(steps))
	for _, step := range steps {
		if step.Enabled != nil && !*step.Enabled {
			continue
		}
		enabled = append(enabled, step)
	}
	if len(enabled) == 0 {
		return namespaceBusinessStep{}, false
	}
	if len(enabled) == 1 {
		return enabled[0], true
	}
	total := 0
	for _, item := range enabled {
		total += maxInt(1, item.Weight)
	}
	selected := rng.Intn(total)
	for _, item := range enabled {
		selected -= maxInt(1, item.Weight)
		if selected < 0 {
			return item, true
		}
	}
	return enabled[0], true
}

func namespaceBusinessConditionValue(ctx namespaceBusinessContext, key string) string {
	key = strings.TrimSpace(key)
	if key == "user" && ctx.User != "" {
		return ctx.User
	}
	for _, values := range []map[string]string{ctx.Business, ctx.Control, ctx.CSV} {
		if value, ok := values[key]; ok {
			return value
		}
	}
	return ""
}

func evaluateNamespaceBusinessCondition(ctx namespaceBusinessContext, expression string) (bool, error) {
	expression = strings.TrimSpace(expression)
	if expression == "" {
		return false, errors.New("condition is empty")
	}
	for _, operator := range []string{"!=", "=="} {
		if parts := strings.SplitN(expression, operator, 2); len(parts) == 2 {
			key := strings.TrimSpace(parts[0])
			if key == "" {
				return false, errors.New("condition variable is empty")
			}
			want := strings.Trim(strings.TrimSpace(parts[1]), "\"'")
			matched := strings.EqualFold(namespaceBusinessConditionValue(ctx, key), want)
			if operator == "!=" {
				matched = !matched
			}
			return matched, nil
		}
	}
	value := namespaceBusinessConditionValue(ctx, expression)
	return value != "" && !strings.EqualFold(value, "false") && value != "0", nil
}

func sleepNamespaceBusinessThink(ctx context.Context, duration time.Duration) error {
	if duration <= 0 {
		return nil
	}
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (s *Server) runNamespaceBusinessScenario(
	job *jobrunner.Job,
	instance WireGuardClientInstance,
	ctx *namespaceBusinessContext,
	flow namespaceBusinessFlow,
	interfaces map[string]namespaceBusinessInterface,
	req WireGuardClientsBusinessStartRequest,
	deadline time.Time,
	isLoadMode bool,
	rateLimiter *namespaceBusinessRateLimiter,
	rng *rand.Rand,
	metrics chan<- namespaceBusinessMetric,
) bool {
	shouldStop := func() bool {
		return mixedJobStopping(job) || (isLoadMode && !time.Now().Before(deadline))
	}
	invoke := func(step namespaceBusinessStep) error {
		if shouldStop() {
			return context.Canceled
		}
		iface, ok := interfaces[step.InterfaceID]
		if !ok {
			return fmt.Errorf("business interface %q not found", step.InterfaceID)
		}
		if isLoadMode && rateLimiter != nil && !rateLimiter.waitUntil(deadline, shouldStop) {
			return context.Canceled
		}
		metrics <- doNamespaceBusinessStep(instance, ctx, flow, iface, req)
		thinkMs := step.ThinkMs
		if thinkMs <= 0 {
			thinkMs = flow.ThinkMs
		}
		if thinkMs > 0 {
			thinkCtx := context.Background()
			var cancel context.CancelFunc
			if isLoadMode {
				thinkCtx, cancel = context.WithDeadline(thinkCtx, deadline)
			}
			err := sleepNamespaceBusinessThink(thinkCtx, time.Duration(thinkMs)*time.Millisecond)
			if cancel != nil {
				cancel()
			}
			if err != nil {
				return err
			}
		}
		return nil
	}

	if len(flow.Flow) > 0 {
		root, hasFlow, flowErr := businessflow.FromScenario(map[string]any{"flow": flow.Flow})
		if hasFlow {
			if flowErr != nil {
				jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] %s business flow validation failed: %v", instance.Namespace, flowErr))
				return false
			}
			flowCtx := context.Background()
			if isLoadMode {
				var cancel context.CancelFunc
				flowCtx, cancel = context.WithDeadline(flowCtx, deadline)
				defer cancel()
			}
			executor := &businessflow.Executor{
				Rand: rng,
				Stop: shouldStop,
				Condition: func(expression string) (bool, error) {
					return evaluateNamespaceBusinessCondition(*ctx, expression)
				},
				Sleep: func(_ context.Context, duration time.Duration) error {
					if isLoadMode {
						remaining := time.Until(deadline)
						if remaining <= 0 {
							return context.Canceled
						}
						if duration > remaining {
							duration = remaining
						}
					}
					return sleepNamespaceBusinessThink(flowCtx, duration)
				},
				Action: func(_ context.Context, node businessflow.Node, _ int) error {
					interfaceID := stringFromAny(node.Action["interface_id"])
					if interfaceID == "" {
						return errors.New("business action requires interface_id")
					}
					return invoke(namespaceBusinessStep{InterfaceID: interfaceID, ThinkMs: intFromAny(node.Action["think_ms"])})
				},
			}
			if err := executor.Execute(flowCtx, root); err != nil {
				if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
					return false
				}
				jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] %s business flow failed: %v", instance.Namespace, err))
				return false
			}
			return true
		}
	}

	steps := flow.Steps
	if strings.EqualFold(strings.TrimSpace(flow.Mode), "weighted_random") {
		step, ok := pickNamespaceBusinessStep(steps, rng)
		if !ok {
			return true
		}
		return invoke(step) == nil
	}
	for _, step := range steps {
		if step.Enabled != nil && !*step.Enabled {
			continue
		}
		if err := invoke(step); err != nil {
			return false
		}
	}
	return true
}

func doNamespaceBusinessStep(instance WireGuardClientInstance, ctx *namespaceBusinessContext, flow namespaceBusinessFlow, iface namespaceBusinessInterface, req WireGuardClientsBusinessStartRequest) namespaceBusinessMetric {
	started := time.Now()
	metric := namespaceBusinessMetric{
		At:              started,
		ClientIdx:       instance.Index,
		Namespace:       instance.Namespace,
		User:            ctx.User,
		Scenario:        firstNonEmptyString(flow.Name, flow.ID),
		Interface:       firstNonEmptyString(iface.Name, iface.ID),
		Audit:           iface.Audit,
		AuditTargetType: iface.AuditTargetType,
		AuditExpected:   iface.AuditExpected,
	}
	method := strings.ToUpper(strings.TrimSpace(iface.Method))
	if method == "" {
		method = "GET"
	}
	target, missing := renderNamespaceBusiness(iface.URL, *ctx)
	metric.Target = target
	headers, missingHeaders := renderNamespaceBusinessMap(iface.Headers, *ctx)
	body, missingBody := renderNamespaceBusiness(iface.Body, *ctx)
	cookieHeader, missingCookies := renderNamespaceBusinessCookies(iface.Cookies, *ctx)
	missing = append(append(append(missing, missingHeaders...), missingBody...), missingCookies...)
	if len(missing) > 0 {
		metric.ErrorType = "missing_variable"
		metric.ErrorMsg = "missing variables: " + strings.Join(uniqueNamespaceBusinessStrings(missing), ",")
		return metric
	}
	if cookieHeader != "" {
		cookieKey := "Cookie"
		for key := range headers {
			if strings.EqualFold(key, "Cookie") {
				cookieKey = key
				break
			}
		}
		if existing := strings.TrimSpace(headers[cookieKey]); existing != "" {
			headers[cookieKey] = existing + "; " + cookieHeader
		} else {
			headers[cookieKey] = cookieHeader
		}
	}
	contentType := strings.ToLower(strings.TrimSpace(iface.ContentType))
	switch contentType {
	case "json":
		headers["Content-Type"] = "application/json"
	case "form-urlencoded":
		headers["Content-Type"] = "application/x-www-form-urlencoded"
	case "text":
		headers["Content-Type"] = "text/plain"
	}
	if body != "" && !namespaceBusinessHeaderPresent(headers, "Content-Type") && contentType != "none" {
		headers["Content-Type"] = "application/json"
	}
	metric.BytesSent = int64(len(body))
	timeout, _ := time.ParseDuration(req.Timeout)
	// Client-pool business endpoints normally expose HTTPS over TCP (HTTP/1.1 or
	// HTTP/2). The inner connection is pinned to this client's WireGuard device;
	// HTTP/3 is reserved for the control-plane refreshToken operation.
	response, status, responseHeaders, err := namespaceHTTPDo(instance.Namespace, instance.Interface, method, target, headers, []byte(body), req.InsecureTLS, timeout)
	metric.LatencyMs = time.Since(started).Milliseconds()
	metric.StatusCode = status
	metric.BytesRecv = int64(len(response))
	if err != nil {
		metric.ErrorType = "transport"
		metric.ErrorMsg = err.Error()
		return metric
	}
	if err := validateNamespaceBusinessResponse(status, response, iface.Validation); err != nil {
		metric.ErrorType = "validation"
		metric.ErrorMsg = err.Error()
		return metric
	}
	applyNamespaceBusinessExtractors(ctx, iface.Extractors, responseHeaders, response)
	metric.Success = true
	return metric
}

func namespaceBusinessAuditStatus(metric namespaceBusinessMetric) string {
	if metric.StatusCode > 0 {
		return fmt.Sprintf("HTTP %d", metric.StatusCode)
	}
	if metric.ErrorMsg != "" {
		return "请求失败"
	}
	return "-"
}

func namespaceBusinessAuditRecord(metric namespaceBusinessMetric) map[string]any {
	return map[string]any{
		"at":           metric.At.Format(time.RFC3339Nano),
		"client_index": metric.ClientIdx,
		"namespace":    metric.Namespace,
		"user":         metric.User,
		"scenario":     metric.Scenario,
		"interface":    metric.Interface,
		"success":      metric.Success,
		"audit":        metric.Audit,
		"target_type":  metric.AuditTargetType,
		"url":          metric.Target,
		"expected":     metric.AuditExpected,
		"status":       namespaceBusinessAuditStatus(metric),
		"http_status":  metric.StatusCode,
		"passed":       metric.Success,
		"error":        metric.ErrorMsg,
		"latency_ms":   metric.LatencyMs,
		"status_code":  metric.StatusCode,
		"error_type":   metric.ErrorType,
		"error_msg":    metric.ErrorMsg,
	}
}

func renderNamespaceBusiness(input string, ctx namespaceBusinessContext) (string, []string) {
	missing := map[string]bool{}
	rendered := namespaceTemplateRE.ReplaceAllStringFunc(input, func(token string) string {
		name := namespaceTemplateRE.FindStringSubmatch(token)[1]
		if (name == "token" || name == "access_token" || name == "accessToken") && ctx.tokenState != nil {
			if value := ctx.tokenState.load(); value != "" {
				return value
			}
		}
		for _, values := range []map[string]string{ctx.Business, ctx.Control, ctx.CSV} {
			if value, ok := values[name]; ok {
				return value
			}
		}
		if name == "user" && ctx.User != "" {
			return ctx.User
		}
		missing[name] = true
		return token
	})
	return rendered, sortedNamespaceBusinessKeys(missing)
}
func renderNamespaceBusinessMap(input map[string]string, ctx namespaceBusinessContext) (map[string]string, []string) {
	out := map[string]string{}
	missing := []string{}
	for key, value := range input {
		out[key], missing = renderNamespaceBusiness(value, ctx)
	}
	return out, missing
}

func renderNamespaceBusinessCookies(input map[string]string, ctx namespaceBusinessContext) (string, []string) {
	if len(input) == 0 {
		return "", nil
	}
	keys := make([]string, 0, len(input))
	for key := range input {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	pairs := make([]string, 0, len(keys))
	missing := []string{}
	for _, key := range keys {
		value, unresolved := renderNamespaceBusiness(input[key], ctx)
		missing = append(missing, unresolved...)
		if strings.TrimSpace(key) == "" {
			continue
		}
		pairs = append(pairs, (&http.Cookie{Name: key, Value: value}).String())
	}
	return strings.Join(pairs, "; "), missing
}

func namespaceBusinessHeaderPresent(headers map[string]string, name string) bool {
	for key, value := range headers {
		if strings.EqualFold(key, name) && strings.TrimSpace(value) != "" {
			return true
		}
	}
	return false
}
func sortedNamespaceBusinessKeys(values map[string]bool) []string {
	out := make([]string, 0, len(values))
	for key := range values {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}
func validateNamespaceBusinessResponse(status int, body []byte, cfg namespaceBusinessValidation) error {
	allowed := cfg.StatusCodes
	if len(allowed) == 0 {
		allowed = []int{200, 201, 202, 204, 206, 301, 302}
	}
	ok := false
	for _, code := range allowed {
		if status == code {
			ok = true
		}
	}
	if !ok {
		return fmt.Errorf("unexpected HTTP status %d", status)
	}
	text := string(body)
	for _, part := range cfg.Contains {
		if part != "" && !strings.Contains(text, part) {
			return fmt.Errorf("response does not contain %q", part)
		}
	}
	if len(cfg.JSONEquals) > 0 {
		var value any
		if err := json.Unmarshal(body, &value); err != nil {
			return fmt.Errorf("json validation parse failed: %w", err)
		}
		for path, want := range cfg.JSONEquals {
			got, found := namespaceJSONPath(value, path)
			if !found || got != want {
				return fmt.Errorf("json %s mismatch", path)
			}
		}
	}
	return nil
}
func namespaceJSONPath(value any, path string) (string, bool) {
	cur := value
	for _, part := range strings.Split(strings.TrimPrefix(strings.TrimSpace(path), "$."), ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return "", false
		}
		var found bool
		cur, found = m[part]
		if !found {
			return "", false
		}
	}
	return fmt.Sprint(cur), true
}
func applyNamespaceBusinessExtractors(ctx *namespaceBusinessContext, extractors []namespaceBusinessExtractor, headers map[string][]string, body []byte) {
	var value any
	_ = json.Unmarshal(body, &value)
	for _, ext := range extractors {
		if ext.Name == "" {
			continue
		}
		switch strings.ToLower(ext.From) {
		case "header":
			if values := headers[ext.Path]; len(values) > 0 {
				ctx.Business[ext.Name] = values[0]
			}
		case "body":
			ctx.Business[ext.Name] = strings.TrimSpace(string(body))
		default:
			if v, ok := namespaceJSONPath(value, ext.Path); ok {
				ctx.Business[ext.Name] = v
			}
		}
	}
}
func (s *Server) finishNamespaceBusinessJob(job *jobrunner.Job, started time.Time, interfacesSnapshot, scenariosSnapshot clientruntime.Snapshot, refresh *wireGuardTokenKeepaliveStats, queueTotal, queueCount, activePeak, missedTasks int64, auditRecords []map[string]any, runErr error, progress ...namespaceBusinessProgress) {
	ended := time.Now()
	clientProgress := namespaceBusinessProgress{}
	if len(progress) > 0 {
		clientProgress = progress[0]
	}
	summary := map[string]any{
		"kind": "wireguard_clients_namespace_quic_worker_pool", "implementation": "namespace_quic_worker_pool_v3",
		"started_at": started, "finished_at": ended, "elapsed_sec": ended.Sub(started).Seconds(),
		"run_mode":       clientProgress.RunMode,
		"total_requests": interfacesSnapshot.Total, "successful_count": interfacesSnapshot.Success, "failed_count": interfacesSnapshot.Fail,
		"failure_samples": interfacesSnapshot.FailureSamples, "business_interfaces": clientRuntimeGroups(interfacesSnapshot.Groups),
		"business_scenarios": clientRuntimeGroups(scenariosSnapshot.Groups), "active_clients_peak": activePeak,
		"missed_tasks": missedTasks, "requested_client_parallelism": clientProgress.RequestedParallelism,
		"worker_limit": clientProgress.WorkerLimit, "queue_depth": clientProgress.QueueDepth,
		"queue_delay_count": queueCount, "queue_delay_avg_ms": queueDelayMillis(queueTotal, queueCount),
		"queue_delay_max_ms": queueDelayMillis(clientProgress.QueueDelayMaxMicros, 1), "streaming_aggregation": true,
		"configured_rps": clientProgress.ConfiguredRPS, "rps_enforced": clientProgress.ConfiguredRPS > 0,
		"keep_alive_requested": clientProgress.KeepAliveRequested, "keep_alive_enforced": false,
		"planned_duration_sec": clientProgress.PlannedSec, "scheduled_clients": clientProgress.Scheduled,
		"active_clients": clientProgress.Active, "completed_clients": clientProgress.Completed,
	}
	if clientProgress.KeepAliveRequested {
		limitations := []string{}
		if clientProgress.KeepAliveRequested {
			limitations = append(limitations, "namespace 请求通过独立 curl 子进程执行，keep_alive 尚未实现跨请求连接复用")
		}
		summary["runtime_limitations"] = limitations
	}
	total := intFromAny(summary["total_requests"])
	if total > 0 {
		summary["success_rate"] = float64(intFromAny(summary["successful_count"])) / float64(total)
		summary["business_rps"] = float64(total) / maxFloat(1, ended.Sub(started).Seconds())
	}
	if refresh != nil {
		summary["token_keepalive"] = refresh.snapshot()
	}
	if len(auditRecords) > 0 {
		summary["client_audit_records"] = auditRecords
	}
	writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
	writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
	job.Mu.Lock()
	defer job.Mu.Unlock()
	job.FinishedAt = ended
	if job.Status == "stopping" || job.StopReason != "" {
		job.Status = "stopped"
		job.ExitCode = 130
	} else if runErr != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = runErr.Error()
	} else if interfacesSnapshot.Total == 0 || interfacesSnapshot.Success == 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("client business validation failed: %d requests, %d successful", interfacesSnapshot.Total, interfacesSnapshot.Success)
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
}

type namespaceTimelineWriter struct {
	file   *os.File
	writer *csv.Writer
	mu     sync.Mutex
}

func newNamespaceTimelineWriter(outputDir string) (*namespaceTimelineWriter, error) {
	if strings.TrimSpace(outputDir) == "" {
		return &namespaceTimelineWriter{}, nil
	}
	file, err := os.Create(filepath.Join(outputDir, "timeline.csv"))
	if err != nil {
		return &namespaceTimelineWriter{}, err
	}
	w := &namespaceTimelineWriter{file: file, writer: csv.NewWriter(file)}
	_ = w.writer.Write([]string{"timestamp", "scenario", "step", "status", "latency_ms", "bytes_sent", "bytes_recv", "user", "error_type", "error_msg"})
	w.writer.Flush()
	return w, nil
}

func (w *namespaceTimelineWriter) write(metric namespaceBusinessMetric) {
	if w == nil || w.writer == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	status := "success"
	if !metric.Success {
		status = "failed"
	}
	_ = w.writer.Write([]string{
		metric.At.UTC().Format(time.RFC3339Nano),
		metric.Scenario,
		metric.Interface,
		status,
		strconv.FormatInt(metric.LatencyMs, 10),
		strconv.FormatInt(metric.BytesSent, 10),
		strconv.FormatInt(metric.BytesRecv, 10),
		metric.User,
		metric.ErrorType,
		metric.ErrorMsg,
	})
	w.writer.Flush()
}

func (w *namespaceTimelineWriter) close() {
	if w == nil || w.file == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.writer != nil {
		w.writer.Flush()
	}
	_ = w.file.Close()
}

func clientRuntimeGroups(groups map[string]clientruntime.GroupSnapshot) map[string]any {
	result := make(map[string]any, len(groups))
	for key, group := range groups {
		avg := float64(0)
		if group.Count > 0 {
			avg = float64(group.LatencySum) / float64(group.Count)
		}
		result[key] = map[string]any{
			"count": group.Count, "success": group.Success, "fail": group.Fail, "avg_ms": avg,
			"p95_ms": clientruntime.PercentileMs(group, 0.95), "p99_ms": clientruntime.PercentileMs(group, 0.99),
			"latency_histogram": group.Histogram, "bytes_sent": group.BytesSent, "bytes_recv": group.BytesRecv,
		}
	}
	return result
}
func maxFloat(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}

func updateNamespaceBusinessMax(target *int64, value int64) {
	for {
		previous := atomic.LoadInt64(target)
		if value <= previous || atomic.CompareAndSwapInt64(target, previous, value) {
			return
		}
	}
}

func uniqueNamespaceBusinessStrings(values []string) []string {
	seen := map[string]bool{}
	for _, value := range values {
		if value != "" {
			seen[value] = true
		}
	}
	return sortedNamespaceBusinessKeys(seen)
}
