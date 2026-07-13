package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"quic-loader/internal/loadplan"
	"quic-loader/internal/vuscheduler"
)

type unifiedFakeSource struct {
	assignments []vuscheduler.Assignment
	next        int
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
	job := &Job{ID: "finish-test", Status: "running"}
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
	job.mu.Lock()
	status := job.Status
	job.mu.Unlock()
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

func TestUnifiedMixedSummaryReportsUsersPendingStart(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{
		ID: "fixed", TargetConcurrency: 10, Hold: time.Second,
	}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	job := &Job{OutputDir: dir}
	result := vuscheduler.Result{Snapshots: []vuscheduler.Snapshot{{
		At: time.Now(), StageID: "fixed", Target: 10, Started: 6, Initializing: 2, Ready: 4,
	}}}
	(&Server{}).writeUnifiedMixedSummary(job, MixedStartRequest{}, plan, result, newUnifiedMixedMetrics())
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
	job := &Job{Status: "running"}
	execution.attachJob(job)
	job.mu.Lock()
	defer job.mu.Unlock()
	if job.Status != "stopping" || job.StopReason != "virtual user retired" {
		t.Fatalf("late attached business job was not stopped: %+v", job)
	}
}
