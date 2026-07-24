package loadplan

import (
	"encoding/json"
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

func TestStaircaseAllowsZeroTargetForScenarioTransitions(t *testing.T) {
	plan, err := Compile(StaircaseInput{Stages: []StageInput{
		{ID: "idle", TargetConcurrency: 0, Hold: time.Second},
		{ID: "active", TargetConcurrency: 10, Hold: time.Second},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := plan.TargetAt(500*time.Millisecond), 0; got != want {
		t.Fatalf("idle target=%d want %d", got, want)
	}
	if got, want := plan.TargetAt(1500*time.Millisecond), 10; got != want {
		t.Fatalf("active target=%d want %d", got, want)
	}
}

func TestPlanUnmarshalAcceptsGuiCamelCaseStages(t *testing.T) {
	var plan Plan
	if err := json.Unmarshal([]byte(`{"model":"staircase","stages":[{"id":"s1","name":"第一阶","targetConcurrency":12,"transitionSec":3,"holdSec":9}]}`), &plan); err != nil {
		t.Fatal(err)
	}
	if got, want := plan.Stages[0].TargetConcurrency, 12; got != want {
		t.Fatalf("target=%d want %d", got, want)
	}
	if got, want := plan.Stages[0].Transition, 3*time.Second; got != want {
		t.Fatalf("transition=%s want %s", got, want)
	}
	if got, want := plan.Stages[0].Hold, 9*time.Second; got != want {
		t.Fatalf("hold=%s want %s", got, want)
	}
}

func TestMigrateLegacyThreeStageUsesOrdinaryStageIDs(t *testing.T) {
	plan, err := MigrateLegacy(map[string]any{
		"loadProfile": "three_stage", "warmupSec": 10, "steadySec": 20, "cooldownSec": 5,
		"concurrency": 30,
	})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Model != ModelStaircase || len(plan.Stages) != 3 {
		t.Fatalf("unexpected migrated plan: %+v", plan)
	}
	for _, stage := range plan.Stages {
		if stage.ID == "warmup" || stage.ID == "steady" || stage.ID == "cooldown" {
			t.Fatalf("legacy stage id leaked: %q", stage.ID)
		}
	}
}

func TestMigrateLegacyUnsupportedModelFails(t *testing.T) {
	if _, err := MigrateLegacy(map[string]any{"loadProfile": "mix"}); err == nil {
		t.Fatal("expected unsupported legacy model error")
	}
}
