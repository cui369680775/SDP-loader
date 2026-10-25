package main

import (
	"testing"
	"time"
)

func TestCanTransitionAllowsTheHappyPath(t *testing.T) {
	path := [][2]string{
		{RunCreated, RunPlanned},
		{RunPlanned, RunQueued},
		{RunQueued, RunRunning},
		{RunRunning, RunComplete},
		{RunComplete, RunFinalized},
	}
	for _, step := range path {
		if err := CanTransition(step[0], step[1]); err != nil {
			t.Fatalf("%s -> %s should be legal: %v", step[0], step[1], err)
		}
	}
}

func TestCanTransitionRejectsSkippingFinalize(t *testing.T) {
	// Jumping from a live state to finalized would look like a clean shutdown
	// without ever releasing pools.
	for _, from := range []string{RunCreated, RunPlanned, RunQueued, RunRunning, RunStopping} {
		if err := CanTransition(from, RunFinalized); err == nil {
			t.Fatalf("%s -> %s must be rejected", from, RunFinalized)
		}
	}
}

func TestCanTransitionRejectsRunningWithoutDispatch(t *testing.T) {
	if err := CanTransition(RunPlanned, RunRunning); err == nil {
		t.Fatal("planned -> running skipped the lease and dispatch step")
	}
}

func TestCanTransitionRejectsAnyExitFromFinalized(t *testing.T) {
	for _, to := range []string{RunCreated, RunPlanned, RunRunning, RunStopped, RunFailed} {
		if err := CanTransition(RunFinalized, to); err == nil {
			t.Fatalf("finalized -> %s must be rejected", to)
		}
	}
}

func TestCanTransitionRejectsUnknownState(t *testing.T) {
	if err := CanTransition("paused", RunRunning); err == nil {
		t.Fatal("unknown state was accepted")
	}
}

func TestApplyTransitionRecordsHistory(t *testing.T) {
	now := time.Date(2026, 10, 22, 10, 0, 0, 0, time.UTC)
	run := Run{State: RunPlanned}
	if err := run.ApplyTransition(RunQueued, "alice", "lease acquired", now); err != nil {
		t.Fatalf("apply: %v", err)
	}
	if run.State != RunQueued {
		t.Fatalf("state = %s", run.State)
	}
	if len(run.History) != 1 || run.History[0].Reason != "lease acquired" {
		t.Fatalf("history = %+v", run.History)
	}
}

func TestApplyTransitionLeavesStateUntouchedOnRefusal(t *testing.T) {
	run := Run{State: RunPlanned}
	if err := run.ApplyTransition(RunFinalized, "alice", "skip", time.Now()); err == nil {
		t.Fatal("illegal transition succeeded")
	}
	if run.State != RunPlanned {
		t.Fatalf("state changed to %s despite refusal", run.State)
	}
	if len(run.History) != 0 {
		t.Fatalf("history recorded a refused transition: %+v", run.History)
	}
}

func TestTerminalStatesRequireFinalize(t *testing.T) {
	for _, state := range []string{RunStopped, RunFailed, RunComplete} {
		run := Run{State: state}
		if !run.RequiresFinalize() || !run.IsDirty() {
			t.Fatalf("%s must be dirty until finalized", state)
		}
	}
	for _, state := range []string{RunCreated, RunPlanned, RunRunning, RunFinalized} {
		run := Run{State: state}
		if run.IsDirty() {
			t.Fatalf("%s must not be dirty", state)
		}
	}
}
