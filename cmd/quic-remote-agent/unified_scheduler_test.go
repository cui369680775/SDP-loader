package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"quic-loader/internal/agentcapacity"
	"quic-loader/internal/jobrunner"
	"quic-loader/internal/loadplan"
	"quic-loader/internal/vuscheduler"
	"quic-loader/internal/workload"
)

type unifiedFakeSource struct {
	assignments []vuscheduler.Assignment
	next        int
}

func TestUnifiedMixedInitializationGraceUsesReadyTimeout(t *testing.T) {
	if got := unifiedMixedInitializationGrace(MixedStartRequest{WireGuard: map[string]any{"ready_timeout": "15s"}}); got != 20*time.Second {
		t.Fatalf("initialization grace=%s want 20s", got)
	}
	if got := unifiedMixedInitializationGrace(MixedStartRequest{}); got != 35*time.Second {
		t.Fatalf("default initialization grace=%s want 35s", got)
	}
}

func TestUnifiedMixedSchedulerPlanAddsInitializationGraceToRuntimeOnly(t *testing.T) {
	planned, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{ID: "fixed", TargetConcurrency: 2, Hold: 8 * time.Second}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	runtimePlan := unifiedMixedSchedulerPlan(planned, MixedStartRequest{})
	if runtimePlan.PlannedDuration() != 43*time.Second || planned.PlannedDuration() != 8*time.Second {
		t.Fatalf("runtime plan duration=%s original=%s", runtimePlan.PlannedDuration(), planned.PlannedDuration())
	}
}

func TestWriteUnifiedMixedJourneyDebugAggregatesUserEvidence(t *testing.T) {
	dir := t.TempDir()
	users := filepath.Join(dir, "users", "user-000001")
	if err := os.MkdirAll(users, 0o755); err != nil {
		t.Fatal(err)
	}
	writeJSONFile(filepath.Join(users, "journey_debug.json"), map[string]any{"steps": []any{map[string]any{"action": "business_access"}}})
	writeUnifiedMixedJourneyDebug(dir)
	body, err := os.ReadFile(filepath.Join(dir, "journey_debug.json"))
	if err != nil {
		t.Fatalf("aggregate debug should be written: %v", err)
	}
	var debug map[string]any
	if err := json.Unmarshal(body, &debug); err != nil {
		t.Fatal(err)
	}
	if stringFromAny(debug["kind"]) != "real_business_journey_debug_aggregate" || len(sliceFromAny(debug["journeys"])) != 1 {
		t.Fatalf("unexpected aggregate debug: %+v", debug)
	}
}

func TestResolveMixedRuntimePlanPrefersStandardWorkload(t *testing.T) {
	activeUsers := 2
	req := MixedStartRequest{WorkloadPlan: &workload.Plan{
		SchemaVersion: "sdp-workload/v1", ID: "active", Name: "active", Kind: workload.KindActive,
		Inputs:      workload.Inputs{UserDataRef: "users.csv"},
		Population:  workload.PopulationPlan{TargetOnlineUsers: 10, RampUpSec: 2, HoldSec: 30},
		Behaviors:   []workload.BehaviorPlan{{ID: "flow", Name: "业务", ActiveUsers: &activeUsers, FlowRef: "flow", Mode: workload.BehaviorInterval, IntervalSec: 5}},
		AgentPolicy: workload.AgentPolicy{Allocation: workload.AllocationAuto},
		Acceptance:  workload.AcceptancePolicy{MinOnlineRatio: 0.95, MinStableSec: 10, MaxErrorRate: 0.01},
	}}
	plan, runtimePlan, err := resolveMixedRuntimePlan(req)
	if err != nil {
		t.Fatal(err)
	}
	if plan.PeakConcurrency() != 10 || runtimePlan == nil || runtimePlan.OnlineOnlyUsers != 8 {
		t.Fatalf("unexpected compiled runtime plan: plan=%+v runtime=%+v", plan, runtimePlan)
	}
}

func (s *unifiedFakeSource) Next() (vuscheduler.Assignment, error) {
	if s.next >= len(s.assignments) {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	assignment := s.assignments[s.next]
	s.next++
	return assignment, nil
}

func (s *unifiedFakeSource) Retire(vuscheduler.Assignment) {}

type unifiedFakeWorker struct {
	mu         *sync.Mutex
	initialize *int
	iterations *int
	cleanup    *int
}

func (w *unifiedFakeWorker) Initialize(context.Context) error {
	w.mu.Lock()
	*w.initialize++
	w.mu.Unlock()
	return nil
}

func (w *unifiedFakeWorker) Iterate(ctx context.Context) error {
	w.mu.Lock()
	*w.iterations++
	w.mu.Unlock()
	timer := time.NewTimer(2 * time.Millisecond)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (w *unifiedFakeWorker) Cleanup(context.Context) error {
	w.mu.Lock()
	*w.cleanup++
	w.mu.Unlock()
	return nil
}

func TestUnifiedMixedSchedulerDoesNotRecreateReadyTunnelEachLoop(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{
		ID: "fixed", Name: "固定并发", TargetConcurrency: 1, Hold: 100 * time.Millisecond,
	}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	source := &unifiedFakeSource{assignments: []vuscheduler.Assignment{{UserID: 1, ScenarioID: "journey-a", CSVRow: 0}}}
	var mu sync.Mutex
	initialize, iterations, cleanup := 0, 0, 0
	result := runUnifiedMixed(context.Background(), plan, source, func(vuscheduler.Assignment, vuscheduler.Reporter) vuscheduler.Worker {
		return &unifiedFakeWorker{mu: &mu, initialize: &initialize, iterations: &iterations, cleanup: &cleanup}
	}, vuscheduler.Options{Tick: time.Millisecond})

	mu.Lock()
	defer mu.Unlock()
	if initialize != 1 {
		t.Fatalf("virtual user initialized %d times", initialize)
	}
	if iterations < 2 {
		t.Fatalf("virtual user iterations=%d want at least 2", iterations)
	}
	if cleanup != 1 {
		t.Fatalf("virtual user cleanup=%d want 1", cleanup)
	}
	if result.StartedUsers != 1 || result.PeakTarget != 1 {
		t.Fatalf("unexpected scheduler result: %+v", result)
	}
}

func TestFinishUnifiedMixedJobDoesNotDeadlockOnRunningJob(t *testing.T) {
	job := &jobrunner.Job{ID: "finish-test", Status: "running"}
	done := make(chan struct{})
	go func() {
		(&Server{}).finishUnifiedMixedJob(job, &vuscheduler.Result{}, nil)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(200 * time.Millisecond):
		t.Fatal("finishUnifiedMixedJob deadlocked while checking stop state")
	}
	job.Mu.Lock()
	status := job.Status
	job.Mu.Unlock()
	if status != "done" {
		t.Fatalf("status=%q want done", status)
	}
}

func TestValidateUnifiedAgentShardRejectsInsufficientRows(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{
		ID: "fixed", TargetConcurrency: 4, Hold: time.Second,
	}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	req := MixedStartRequest{
		CSVContent: "username,password\nu1,p1\nu2,p2\nu3,p3\n",
		AgentShard: &AgentShardRequest{CSVStartRow: 0, CSVEndRow: 2},
	}
	if err := validateUnifiedAgentShard(req, plan); err == nil {
		t.Fatal("expected shard capacity error")
	}
}

func TestUnifiedMixedMetricsExposeBusinessResultWithoutPerRequestLogs(t *testing.T) {
	metrics := newUnifiedMixedMetrics()
	metrics.recordBusiness(map[string]any{
		"total_requests":   4,
		"successful_count": 3,
		"failed_count":     1,
		"latency_success":  map[string]any{"avg_ms": 12, "p95_ms": 0, "p99_ms": 0},
		"business_interfaces": map[string]any{
			"app-home": map[string]any{"count": 4, "success": 3, "fail": 1, "avg_ms": 12},
		},
		"business_scenarios": map[string]any{
			"visit-app": map[string]any{"count": 4, "success": 3, "fail": 1, "avg_ms": 12},
		},
	})
	_, _, _, _, _, business := metrics.snapshot()
	if got := intFromAny(business["total_requests"]); got != 4 {
		t.Fatalf("business requests=%d want 4", got)
	}
	if got := intFromAny(mapFromAny(business["business_interfaces"])["app-home"].(map[string]any)["success"]); got != 3 {
		t.Fatalf("business interface success=%d want 3", got)
	}
	if _, ok := mapFromAny(business["business_scenarios"])["visit-app"]; !ok {
		t.Fatal("business scenario group was not retained")
	}
}

func TestUnifiedMixedMetricsRetainBoundedBusinessFailureSamples(t *testing.T) {
	metrics := newUnifiedMixedMetrics()
	samples := make([]any, 0, unifiedMixedFailureSampleLimit+2)
	for i := 0; i < unifiedMixedFailureSampleLimit+2; i++ {
		samples = append(samples, map[string]any{
			"user":        fmt.Sprintf("user-%03d", i),
			"namespace":   fmt.Sprintf("ns-%03d", i),
			"scenario":    "visit-app",
			"interface":   "app-home",
			"url":         "https://example.test/app",
			"status_code": 0,
			"error_type":  "transport",
			"error_msg":   "context deadline exceeded",
			"request":     "GET /app",
			"response":    "",
		})
	}
	samples = append(samples, samples[0])
	metrics.recordBusiness(map[string]any{
		"total_requests":  len(samples),
		"failed_count":    len(samples),
		"failure_samples": samples,
		"business_interfaces": map[string]any{
			"app-home": map[string]any{"count": len(samples), "fail": len(samples)},
		},
	})
	_, _, _, _, _, business := metrics.snapshot()
	got := sliceFromAny(business["failure_samples"])
	if len(got) != unifiedMixedFailureSampleLimit {
		t.Fatalf("failure samples=%d want %d", len(got), unifiedMixedFailureSampleLimit)
	}
	first := mapFromAny(got[0])
	if stringFromAny(first["user"]) != "user-003" || stringFromAny(first["error_msg"]) != "context deadline exceeded" {
		t.Fatalf("latest failure window was not retained: %+v", first)
	}
	last := mapFromAny(got[len(got)-1])
	if stringFromAny(last["user"]) != "user-000" {
		t.Fatalf("newest duplicate failure sample was not retained: %+v", last)
	}
}

func TestUnifiedMixedSummaryReportsUsersPendingStart(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{
		ID: "fixed", TargetConcurrency: 10, Hold: time.Second,
	}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	job := &jobrunner.Job{OutputDir: dir}
	result := vuscheduler.Result{Snapshots: []vuscheduler.Snapshot{{
		At: time.Now(), StageID: "fixed", Target: 10, Started: 6, Initializing: 2, Ready: 4,
	}}}
	(&Server{}).writeUnifiedMixedSummary(job, MixedStartRequest{}, plan, nil, agentcapacity.Assessment{}, result, newUnifiedMixedMetrics(), false)
	data, err := os.ReadFile(filepath.Join(dir, "live_summary.json"))
	if err != nil {
		t.Fatal(err)
	}
	var summary map[string]any
	if err := json.Unmarshal(data, &summary); err != nil {
		t.Fatal(err)
	}
	states := mapFromAny(summary["user_states"])
	if got := intFromAny(states["pending"]); got != 4 {
		t.Fatalf("pending users=%d want 4, states=%+v", got, states)
	}
}

func TestUnifiedMixedLiveSummaryUsesJobStartTime(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{
		ID: "fixed", TargetConcurrency: 1, Hold: 30 * time.Second,
	}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	job := &jobrunner.Job{ID: "live-summary", OutputDir: dir, StartedAt: time.Now().Add(-3 * time.Second)}
	result := vuscheduler.Result{Snapshots: []vuscheduler.Snapshot{{
		At: time.Now(), StageID: "fixed", Target: 1, Started: 1, Ready: 1, Online: 1,
	}}}
	(&Server{}).writeUnifiedMixedSummary(job, MixedStartRequest{}, plan, nil, agentcapacity.Assessment{}, result, newUnifiedMixedMetrics(), false)
	data, err := os.ReadFile(filepath.Join(dir, "live_summary.json"))
	if err != nil {
		t.Fatal(err)
	}
	var summary map[string]any
	if err := json.Unmarshal(data, &summary); err != nil {
		t.Fatal(err)
	}
	if got := intFromAny(summary["elapsed_sec"]); got < 2 {
		t.Fatalf("live elapsed_sec=%d want at least 2 seconds", got)
	}
}

func TestMixedRequestExpectsBusiness(t *testing.T) {
	if !mixedRequestExpectsBusiness(MixedStartRequest{Business: map[string]any{"enabled": true}}) {
		t.Fatal("enabled business request should be required")
	}
	if mixedRequestExpectsBusiness(MixedStartRequest{RealBusiness: map[string]any{
		"scenarios": []any{map[string]any{"steps": []any{map[string]any{"enabled": true, "action": "login"}}}},
	}}) {
		t.Fatal("login-only scenario should not require business requests")
	}
}

func TestLongLivedContinuousBusinessUsesPersistentExecution(t *testing.T) {
	step := map[string]any{"action": "business_access", "run_mode": "continuous"}
	if !usesPersistentMixedBusinessExecution(true, step) {
		t.Fatal("long-lived continuous business action must use one persistent execution")
	}
	if usesPersistentMixedBusinessExecution(false, step) {
		t.Fatal("transactional business action must remain part of its scenario cycle")
	}
	if usesPersistentMixedBusinessExecution(true, map[string]any{"action": "refresh_token", "run_mode": "continuous"}) {
		t.Fatal("only business access owns the persistent namespace business execution")
	}
}

func TestPersistentBusinessStopRequestSurvivesLateJobAttach(t *testing.T) {
	execution := &unifiedMixedBusinessExecution{}
	execution.requestStop()
	job := &jobrunner.Job{Status: "running"}
	execution.attachJob(job)
	job.Mu.Lock()
	defer job.Mu.Unlock()
	if job.Status != "stopping" || job.StopReason != "virtual user retired" {
		t.Fatalf("late attached business job was not stopped: %+v", job)
	}
}

func TestUnifiedMixedMetricsKeepStablePerGroupResults(t *testing.T) {
	metrics := newUnifiedMixedMetrics()
	metrics.configureRuntimePlan(&workload.RuntimePlan{
		BehaviorAllocations: []workload.BehaviorAllocation{
			{ID: "active", Name: "业务访问", FlowRef: "flow-active", Mode: workload.BehaviorContinuous, UserCount: 3},
		},
		OnlineOnlyUsers: 2,
	})
	metrics.recordGroupStarted("active", "业务访问")
	metrics.recordGroupOnline("active", "业务访问", true)
	metrics.recordActionForGroup("active", "业务访问", map[string]any{
		"id": "step-business", "name": "业务访问", "action": "business_access",
	}, true, 120*time.Millisecond, "")
	metrics.recordBusinessForGroup("active", "业务访问", map[string]any{
		"total_requests": 20, "successful_count": 19, "failed_count": 1,
		"latency_success": map[string]any{"avg_ms": 35, "p95_ms": 80, "p99_ms": 95},
		"business_interfaces": map[string]any{
			"orders": map[string]any{"count": 20, "success": 19, "fail": 1, "avg_ms": 35, "p95_ms": 80, "p99_ms": 95},
		},
	})
	metrics.recordGroupRetired("active", "业务访问", false)

	groups := metrics.snapshotGroups()
	if len(groups) != 2 {
		t.Fatalf("group count=%d want 2", len(groups))
	}
	byID := map[string]map[string]any{}
	for _, group := range groups {
		byID[stringFromAny(group["id"])] = group
	}
	active := byID["active"]
	if intFromAny(active["desired_users"]) != 3 || intFromAny(active["online_peak"]) != 1 {
		t.Fatalf("unexpected active group population: %#v", active)
	}
	actions, ok := active["action_metrics"].([]map[string]any)
	if !ok || len(actions) != 1 || intFromAny(actions[0]["success"]) != 1 {
		t.Fatalf("unexpected active group actions: %#v", actions)
	}
	business := mapFromAny(active["business"])
	if intFromAny(business["total_requests"]) != 20 || intFromAny(business["failed_count"]) != 1 {
		t.Fatalf("unexpected active group business: %#v", business)
	}
	onlineOnly := byID[unifiedOnlineOnlyGroupID]
	if intFromAny(onlineOnly["desired_users"]) != 2 {
		t.Fatalf("unexpected online-only group: %#v", onlineOnly)
	}

	// A live summary is rewritten repeatedly. Snapshotting must not consume the
	// weighted-average denominator and turn later reads into zero.
	again := metrics.snapshotGroups()
	var interfaces map[string]any
	for _, group := range again {
		if stringFromAny(group["id"]) == "active" {
			interfaces = mapFromAny(mapFromAny(group["business"])["business_interfaces"])
		}
	}
	if got := numberFromAny(mapFromAny(interfaces["orders"])["avg_ms"]); got != 35 {
		t.Fatalf("second snapshot interface avg=%v want 35", got)
	}
}

func TestMixedWorkloadCapacityBasisFollowsBehaviors(t *testing.T) {
	plan := func(kind workload.Kind, flowRefs ...string) *workload.RuntimePlan {
		behaviors := make([]workload.BehaviorPlan, 0, len(flowRefs))
		for index, ref := range flowRefs {
			users := 1
			behaviors = append(behaviors, workload.BehaviorPlan{
				ID: fmt.Sprintf("behavior-%d", index), Name: ref, ActiveUsers: &users, FlowRef: ref, Mode: workload.BehaviorContinuous,
			})
		}
		return &workload.RuntimePlan{Workload: workload.Plan{Kind: kind, Behaviors: behaviors}}
	}
	cases := []struct {
		name        string
		runtimePlan *workload.RuntimePlan
		want        bool
	}{
		{"legacy load plan without workload plan", nil, true},
		{"explicit online workload", plan(workload.KindOnline), false},
		{"only online-idle behaviors", plan(workload.KindCustom, "real-online-idle"), false},
		{"business access behavior", plan(workload.KindCustom, "real-online-business"), true},
		{"login logout cycle behavior", plan(workload.KindCustom, "real-login-logout-cycle"), true},
		{"combo keeps online plus business", plan(workload.KindCustom, "real-online-idle", "real-online-business"), true},
		{"custom flow reference", plan(workload.KindActive, "flow-default"), true},
	}
	for _, tc := range cases {
		if got := mixedWorkloadNeedsActiveBusinessCapacity(tc.runtimePlan); got != tc.want {
			t.Errorf("%s: mixedWorkloadNeedsActiveBusinessCapacity() = %v, want %v", tc.name, got, tc.want)
		}
	}
}
