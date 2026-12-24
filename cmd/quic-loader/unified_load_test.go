package main

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/quic-go/quic-go/http3"

	"quic-loader/internal/loadplan"
)

type failingControlRoundTripper struct{}

func (failingControlRoundTripper) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("simulated control request failure")
}

func TestUnifiedControlPlanDrivesDurationAndPeak(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelStaircase, Stages: []loadplan.Stage{
		{ID: "s1", TargetConcurrency: 10, Transition: 5 * time.Second, Hold: 20 * time.Second},
		{ID: "s2", TargetConcurrency: 30, Transition: 10 * time.Second, Hold: 40 * time.Second},
	}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{LoadPlan: &plan}
	if got, want := effectiveDurationSec(cfg), 75; got != want {
		t.Fatalf("duration=%d want %d", got, want)
	}
	if got, want := effectivePeakConcurrency(cfg), 30; got != want {
		t.Fatalf("peak=%d want %d", got, want)
	}
}

func TestUnifiedControlPlanRejectsEmptyUsersBeforeRun(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{
		ID: "fixed", TargetConcurrency: 2, Hold: time.Second,
	}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	if err := validateUnifiedControlCapacity(plan, nil, 1); err == nil {
		t.Fatal("expected insufficient CSV user error")
	}
}

func TestUnifiedControlCapacityHonoursIdentityCloneLimit(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{
		ID: "fixed", TargetConcurrency: 4, Hold: time.Second,
	}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	users := []User{{Username: "u1", DevID: "d1"}, {Username: "u2", DevID: "d2"}}
	if err := validateUnifiedControlCapacity(plan, users, 1); err == nil {
		t.Fatal("2 accounts with clone limit 1 must not cover peak concurrency 4")
	}
	if err := validateUnifiedControlCapacity(plan, users, 2); err != nil {
		t.Fatalf("2 accounts with clone limit 2 must cover peak concurrency 4: %v", err)
	}
}

func TestUnifiedControlLoadReportsCapacityRejectionAsFailure(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{
		ID: "fixed", TargetConcurrency: 4, Hold: time.Second,
	}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{LoadPlan: &plan, IdentityCloneLimit: 1, OutputDir: t.TempDir()}
	users := []User{{Username: "u1", DevID: "d1"}, {Username: "u2", DevID: "d2"}}
	result := runLoad(cfg, users, time.Now())
	if result.failure == "" {
		t.Fatal("expected capacity rejection to be recorded as a run failure")
	}
}

func TestLegacyPhasesLoadReportsIdentityPoolRejectionAsFailure(t *testing.T) {
	cfg := Config{
		Concurrency:        3,
		Duration:           time.Second,
		IdentityCloneLimit: 1,
		OutputDir:          t.TempDir(),
		Phases:             []LoadPhase{{Name: "p1", Duration: time.Second, Concurrency: 3}},
	}
	users := []User{{Username: "u1", DevID: "d1"}, {Username: "u2", DevID: "d2"}}
	result := runLoad(cfg, users, time.Now())
	if result.failure == "" {
		t.Fatal("expected identity pool rejection to be recorded as a run failure")
	}
	if result.concurrency.reached {
		t.Fatal("a rejected run must not report target concurrency as reached")
	}
}

func TestControlAssignmentSourceReusesRetiredUsers(t *testing.T) {
	pool, err := NewIdentityPool([]User{{Username: "u1"}, {Username: "u2"}}, 2, 1)
	if err != nil {
		t.Fatal(err)
	}
	source := &controlAssignmentSource{identities: pool, byAssignment: map[int]Identity{}}
	first, err := source.Next()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.Next(); err != nil {
		t.Fatal(err)
	}
	source.Retire(first)
	reused, err := source.Next()
	if err != nil {
		t.Fatal(err)
	}
	if reused != first {
		t.Fatalf("reused assignment=%+v want %+v", reused, first)
	}
}

// A retired virtual user that is started again must keep the account it was
// originally leased. Retire used to drop the byAssignment entry before the
// assignment went back on the retired list, so the next start for the same
// UserID built its worker from a zero Identity (empty username) and every
// request from that VU failed.
func TestControlAssignmentSourceReusedRetiredUserKeepsIdentity(t *testing.T) {
	pool, err := NewIdentityPool([]User{{Username: "u1"}, {Username: "u2"}}, 2, 1)
	if err != nil {
		t.Fatal(err)
	}
	source := &controlAssignmentSource{identities: pool, byAssignment: map[int]Identity{}}
	first, err := source.Next()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.Next(); err != nil {
		t.Fatal(err)
	}
	original := source.byAssignment[first.UserID]
	if original.User.Username != "u1" {
		t.Fatalf("first lease identity=%+v want u1", original)
	}
	source.Retire(first)
	reused, err := source.Next()
	if err != nil {
		t.Fatal(err)
	}
	if reused != first {
		t.Fatalf("reused assignment=%+v want %+v", reused, first)
	}
	identity, ok := source.byAssignment[reused.UserID]
	if !ok || identity.ID != original.ID || identity.User.Username != original.User.Username {
		t.Fatalf("reused assignment identity ok=%v identity=%+v want %+v", ok, identity, original)
	}
	// The reused identity is leased again, so the pool reports two leases and
	// still refuses to hand out a third identity beyond its capacity.
	if stats := pool.Stats(2, 1); stats.Leased != 2 {
		t.Fatalf("leased=%d want 2 after retired identity was re-acquired", stats.Leased)
	}
	if extra, ok := pool.Acquire(); ok {
		t.Fatalf("pool handed out identity %+v beyond capacity while a retired identity was re-leased", extra)
	}
	// A second retire/reuse cycle must work as well.
	source.Retire(reused)
	again, err := source.Next()
	if err != nil {
		t.Fatal(err)
	}
	if again != first || source.byAssignment[again.UserID].User.Username != "u1" {
		t.Fatalf("second reuse assignment=%+v identity=%+v", again, source.byAssignment[again.UserID])
	}
	if stats := pool.Stats(2, 1); stats.Leased != 2 {
		t.Fatalf("leased=%d want 2 after second reuse", stats.Leased)
	}
}

func TestUnifiedLoadStageSummaryBucketsMetricsByStageTime(t *testing.T) {
	plan, err := (loadplan.Plan{Model: loadplan.ModelStaircase, Stages: []loadplan.Stage{
		{ID: "stage-1", Name: "Stage 1", TargetConcurrency: 1, Hold: time.Second},
		{ID: "stage-2", Name: "Stage 2", TargetConcurrency: 2, Hold: time.Second},
	}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	rows := buildLoadStageSummaries(Config{LoadPlan: &plan}, []StepMetric{
		{Step: "login", Success: true, At: started.Add(500 * time.Millisecond), Duration: 10 * time.Millisecond},
		{Step: "login", Success: true, At: started.Add(1500 * time.Millisecond), Duration: 10 * time.Millisecond},
	}, started, 2)
	if len(rows) != 2 || rows[0].TotalSteps != 1 || rows[1].TotalSteps != 1 {
		t.Fatalf("unexpected stage buckets: %+v", rows)
	}
}

func TestUnifiedControlWorkerRetainsUserAfterScenarioFailure(t *testing.T) {
	metrics := make(chan StepMetric, 1)
	worker := &controlUnifiedWorker{
		cfg:  Config{Host: "controller.test", Port: 443},
		user: User{Username: "u1"},
		steps: []scenarioStep{{
			name:   "authInfo",
			method: http.MethodPost,
			path:   "/controller/authn/authInfo",
			body:   func(User, Config, map[string]string) any { return map[string]any{} },
		}},
		sharedClient: &http.Client{Transport: failingControlRoundTripper{}},
		metrics:      metrics,
	}
	if err := worker.Iterate(context.Background()); err != nil {
		t.Fatalf("request failure must remain a scenario metric, not retire the virtual user: %v", err)
	}
	metric := <-metrics
	if metric.Success {
		t.Fatal("expected recorded control request failure")
	}
}

func TestUnifiedControlNewConnectionModeBuildsTransportPerIteration(t *testing.T) {
	metrics := make(chan StepMetric, 4)
	created := 0
	worker := &controlUnifiedWorker{
		cfg: Config{Host: "127.0.0.1", Port: 1, Mode: ModeNewConnection, Timeout: 100 * time.Millisecond},
		user: User{Username: "u1"},
		steps: []scenarioStep{{
			name:   "authInfo",
			method: http.MethodPost,
			path:   "/controller/authn/authInfo",
			body:   func(User, Config, map[string]string) any { return map[string]any{} },
		}},
		metrics:          metrics,
		transportFactory: func(Config) *http3.Transport { created++; return &http3.Transport{} },
	}
	if err := worker.Initialize(context.Background()); err != nil {
		t.Fatalf("initialize: %v", err)
	}
	if worker.transport != nil || worker.sharedClient != nil {
		t.Fatal("new_connection must not keep a worker-level transport across iterations")
	}
	for i := 0; i < 2; i++ {
		if err := worker.Iterate(context.Background()); err != nil {
			t.Fatalf("iterate %d: %v", i, err)
		}
	}
	if created != 2 {
		t.Fatalf("transports created=%d want 2 (one per iteration)", created)
	}
	if err := worker.Cleanup(context.Background()); err != nil {
		t.Fatalf("cleanup: %v", err)
	}
}

func TestUnifiedControlReuseModeKeepsWorkerTransport(t *testing.T) {
	worker := &controlUnifiedWorker{cfg: Config{Mode: ModeReuseConnection, PerWorkerTransport: true, Timeout: time.Second}}
	if err := worker.Initialize(context.Background()); err != nil {
		t.Fatalf("initialize: %v", err)
	}
	if worker.transport == nil || worker.sharedClient == nil {
		t.Fatal("reuse_connection with per-worker transport must initialize one transport per worker")
	}
	client, release := worker.iterationClient()
	if client != worker.sharedClient {
		t.Fatal("reuse_connection must keep using the worker client across iterations")
	}
	release()
	if err := worker.Cleanup(context.Background()); err != nil {
		t.Fatalf("cleanup: %v", err)
	}
}
