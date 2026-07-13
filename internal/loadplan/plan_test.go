package loadplan

import (
	"testing"
	"time"
)

func TestCompileFixedIncludesRampAndHold(t *testing.T) {
	plan, err := Compile(FixedInput{
		TargetConcurrency: 10,
		RampUp:            10 * time.Second,
		Hold:              30 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := plan.PlannedDuration(), 40*time.Second; got != want {
		t.Fatalf("duration=%s want %s", got, want)
	}
	if got, want := plan.TargetAt(5*time.Second), 5; got != want {
		t.Fatalf("ramp target=%d want %d", got, want)
	}
	if got, want := plan.TargetAt(15*time.Second), 10; got != want {
		t.Fatalf("hold target=%d want %d", got, want)
	}
}

func TestCompileStaircaseKeepsExplicitTransitionAndHold(t *testing.T) {
	plan, err := Compile(StaircaseInput{Stages: []StageInput{
		{ID: "s1", TargetConcurrency: 10, Transition: 10 * time.Second, Hold: 20 * time.Second},
		{ID: "s2", TargetConcurrency: 30, Transition: 20 * time.Second, Hold: 40 * time.Second},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := plan.PlannedDuration(), 90*time.Second; got != want {
		t.Fatalf("duration=%s want %s", got, want)
	}
	if got, want := plan.TargetAt(40*time.Second), 20; got != want {
		t.Fatalf("stage-2 target=%d want %d", got, want)
	}
}

func TestValidateRejectsInvalidPlans(t *testing.T) {
	if _, err := Compile(FixedInput{TargetConcurrency: 0, Hold: time.Second}); err == nil {
		t.Fatal("expected zero target to be rejected")
	}
	if _, err := Compile(StaircaseInput{Stages: nil}); err == nil {
		t.Fatal("expected empty staircase to be rejected")
	}
}
