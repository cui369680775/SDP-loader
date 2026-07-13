package main

import (
	"context"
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
		ID: "fixed", Name: "固定并发", TargetConcurrency: 1, Hold: 30 * time.Millisecond,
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
