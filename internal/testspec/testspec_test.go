package testspec

import (
	"testing"

	"quic-loader/internal/workload"
)

func TestParseConvenienceOnlinePlan(t *testing.T) {
	document, err := Parse([]byte("apiVersion: sdp-perf/v1\nkind: TestRun\nmetadata:\n  name: online-1000\nspec:\n  workload:\n    template: online_users\n    targetOnlineUsers: 1000\n    rampUpSec: 300\n    holdSec: 1800\n"), true)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := document.WorkloadPlan()
	if err != nil {
		t.Fatal(err)
	}
	if plan.Kind != workload.KindOnline || plan.Population.TargetOnlineUsers != 1000 || plan.Population.HoldSec != 1800 {
		t.Fatalf("unexpected plan: %+v", plan)
	}
}

func TestParseRejectsUnsupportedVersion(t *testing.T) {
	if _, err := Parse([]byte(`{"apiVersion":"sdp-perf/v2","kind":"TestRun","metadata":{"name":"x"},"spec":{"workload":{"template":"online_users"}}}`), false); err == nil {
		t.Fatal("expected unsupported API version to fail")
	}
}
