package main

import (
	"bytes"
	"strings"
	"testing"

	"quic-loader/internal/workload"
)

func TestCLIHelpDescribesJMeterStyleWorkflow(t *testing.T) {
	var output bytes.Buffer
	code, err := execute([]string{"-h"}, &output, &output)
	if code != 0 || err != nil {
		t.Fatalf("help code=%d err=%v", code, err)
	}
	for _, expected := range []string{"-t, --test-plan", "-R, --agents", "-l, --result", "--detach", "Exit codes", "-Jkey=value"} {
		if !strings.Contains(output.String(), expected) {
			t.Fatalf("help missing %q:\n%s", expected, output.String())
		}
	}
}

func TestNormalizeJMeterArgs(t *testing.T) {
	got := normalizeJMeterArgs([]string{"-t", "plan.yaml", "-Jusers=1000", "--set", "duration=60s"})
	want := []string{"-t", "plan.yaml", "--set", "users=1000", "--set", "duration=60s"}
	if strings.Join(got, "\x00") != strings.Join(want, "\x00") {
		t.Fatalf("normalized args = %#v, want %#v", got, want)
	}
}

func TestShardPlanSplitsOnlinePopulationDeterministically(t *testing.T) {
	plan := workload.Plan{SchemaVersion: workload.SchemaVersionV1, ID: "online", Name: "online", Kind: workload.KindOnline, Inputs: workload.Inputs{UserDataRef: "users.csv"}, Population: workload.PopulationPlan{TargetOnlineUsers: 1000, HoldSec: 60, Stages: []workload.PopulationStage{{ID: "peak", Name: "peak", TargetOnlineUsers: 1000, HoldSec: 60}}}, AgentPolicy: workload.AgentPolicy{Allocation: workload.AllocationAuto}, Acceptance: workload.AcceptancePolicy{MinOnlineRatio: 0.95, MinStableSec: 30, MaxErrorRate: 0.05}}
	plan.AgentPolicy.SelectedAgentIDs = []string{"agt-1", "agt-2", "agt-3"}
	first := shardPlan(plan, 0, 3)
	second := shardPlan(plan, 1, 3)
	third := shardPlan(plan, 2, 3)
	if first.Population.TargetOnlineUsers != 334 || second.Population.TargetOnlineUsers != 333 || third.Population.TargetOnlineUsers != 333 {
		t.Fatalf("unexpected shards: %d/%d/%d", first.Population.TargetOnlineUsers, second.Population.TargetOnlineUsers, third.Population.TargetOnlineUsers)
	}
	if first.Population.Stages[0].TargetOnlineUsers != 334 || second.Population.Stages[0].TargetOnlineUsers != 333 || third.Population.Stages[0].TargetOnlineUsers != 333 {
		t.Fatalf("unexpected stage shards: %d/%d/%d", first.Population.Stages[0].TargetOnlineUsers, second.Population.Stages[0].TargetOnlineUsers, third.Population.Stages[0].TargetOnlineUsers)
	}
}

func TestSelectAgentsExcludesCollectorOnlyAgent(t *testing.T) {
	agents := []agentRecord{
		{ID: "load", Status: "online", AllowedRoles: []string{"load_generator"}},
		{ID: "collector", Status: "online", AllowedRoles: []string{"monitor_collector"}},
		{ID: "legacy", Status: "online"},
	}
	selected := selectAgents(agents, "", nil)
	if len(selected) != 2 || selected[0].ID != "load" || selected[1].ID != "legacy" {
		t.Fatalf("selected Agents = %#v", selected)
	}
}

func TestApplyCLIOverridesRejectsUnknownField(t *testing.T) {
	plan := workload.Plan{SchemaVersion: workload.SchemaVersionV1, ID: "online", Name: "online", Kind: workload.KindOnline, Inputs: workload.Inputs{UserDataRef: "users.csv"}, Population: workload.PopulationPlan{TargetOnlineUsers: 100, HoldSec: 60}, AgentPolicy: workload.AgentPolicy{Allocation: workload.AllocationAuto}, Acceptance: workload.AcceptancePolicy{MinOnlineRatio: 0.95, MinStableSec: 30, MaxErrorRate: 0.05}}
	if err := applyCLIOverrides(&plan, multiValue{"unknown=1"}); err == nil {
		t.Fatal("expected unknown override to fail")
	}
	if err := applyCLIOverrides(&plan, multiValue{"targetOnlineUsers=200", "duration=90s"}); err != nil {
		t.Fatal(err)
	}
	if plan.Population.TargetOnlineUsers != 200 || plan.Population.HoldSec != 90 {
		t.Fatalf("overrides not applied: %#v", plan.Population)
	}
}
