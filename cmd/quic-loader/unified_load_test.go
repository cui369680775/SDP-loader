package main

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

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
	if err := validateUnifiedControlCapacity(plan, nil); err == nil {
		t.Fatal("expected insufficient CSV user error")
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
