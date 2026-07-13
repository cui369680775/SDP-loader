package main

import (
	"testing"
	"time"

	"quic-loader/internal/loadplan"
)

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
