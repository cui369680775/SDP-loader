package workload

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func loadFixture(t *testing.T, name string) Plan {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "testdata", "workload", name))
	if err != nil {
		t.Fatal(err)
	}
	var plan Plan
	if err := json.Unmarshal(data, &plan); err != nil {
		t.Fatal(err)
	}
	return plan
}

func TestWorkloadFixturesValidate(t *testing.T) {
	tests := []struct {
		name         string
		kind         Kind
		behaviors    int
		targetOnline int
	}{
		{name: "online-users-v1.json", kind: KindOnline, behaviors: 0, targetOnline: 1000},
		{name: "active-users-v1.json", kind: KindActive, behaviors: 1, targetOnline: 1000},
		{name: "custom-flow-v1.json", kind: KindCustom, behaviors: 2, targetOnline: 1000},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			plan, err := loadFixture(t, tt.name).Validated()
			if err != nil {
				t.Fatal(err)
			}
			if plan.Kind != tt.kind || len(plan.Behaviors) != tt.behaviors || plan.Population.TargetOnlineUsers != tt.targetOnline {
				t.Fatalf("unexpected fixture contract: %+v", plan)
			}
		})
	}
}

func TestWorkloadPlanRejectsBehaviorOutsideOnlinePopulation(t *testing.T) {
	plan := loadFixture(t, "active-users-v1.json")
	tooMany := plan.Population.TargetOnlineUsers + 1
	plan.Behaviors[0].ActiveUsers = &tooMany
	if _, err := plan.Validated(); err == nil {
		t.Fatal("expected active users above online population to be rejected")
	}
}

func TestWorkloadPlanRejectsAggregateBehaviorPopulationAboveOnlinePopulation(t *testing.T) {
	plan := loadFixture(t, "custom-flow-v1.json")
	fullPopulation := 0.99
	plan.Behaviors[0].ActiveRatio = &fullPopulation
	if _, err := plan.Validated(); err == nil {
		t.Fatal("expected aggregate behavior population above online population to be rejected")
	}
}

func TestWorkloadPlanRejectsOnlineBehavior(t *testing.T) {
	plan := loadFixture(t, "active-users-v1.json")
	plan.Kind = KindOnline
	if _, err := plan.Validated(); err == nil {
		t.Fatal("expected online workload with an explicit behavior to be rejected")
	}
}

func TestCompileActiveFixtureMatchesRuntimeGolden(t *testing.T) {
	runtimePlan, err := Compile(loadFixture(t, "active-users-v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	actualJSON, err := json.Marshal(runtimePlan)
	if err != nil {
		t.Fatal(err)
	}
	expectedJSON, err := os.ReadFile(filepath.Join("..", "..", "testdata", "workload", "runtime-active-v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	var actual, expected any
	if err := json.Unmarshal(actualJSON, &actual); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(expectedJSON, &expected); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(actual, expected) {
		t.Fatalf("compiled runtime plan does not match golden\nactual=%s", actualJSON)
	}
}

func TestMigrateLegacyFixturePreservesPopulationAndCadence(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "testdata", "workload", "legacy-config-v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	var raw map[string]any
	if err := json.Unmarshal(data, &raw); err != nil {
		t.Fatal(err)
	}
	result, err := MigrateLegacy(raw)
	if err != nil {
		t.Fatal(err)
	}
	if result.Plan.Population.TargetOnlineUsers != 1000 || len(result.Plan.Behaviors) != 1 || *result.Plan.Behaviors[0].ActiveUsers != 200 {
		t.Fatalf("legacy population semantics were lost: %+v", result.Plan)
	}
	if result.Plan.Behaviors[0].Mode != BehaviorInterval || result.Plan.Behaviors[0].IntervalSec != 30 || result.Plan.Population.HoldSec != 7200 {
		t.Fatalf("legacy cadence semantics were lost: %+v", result.Plan)
	}
	if len(result.Warnings) == 0 {
		t.Fatal("expected readable migration warnings")
	}
}
