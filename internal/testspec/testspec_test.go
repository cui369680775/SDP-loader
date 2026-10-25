package testspec

import (
	"fmt"
	"strings"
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

const strictTunnelSpec = `apiVersion: sdp-perf/v1
kind: TestRun
metadata:
  name: tunnel-strict
spec:
  environmentRef: "103"
  specialty: tunnel_throughput
  execution:
    strictContract: true
  workload:
    template: online_users
    iperfPort: %d
    mockPort: %d
`

func TestStrictContractAcceptsContractPorts(t *testing.T) {
	spec := fmt.Sprintf(strictTunnelSpec, 10021, 10022)
	if _, err := Parse([]byte(spec), true); err != nil {
		t.Fatalf("contract ports rejected: %v", err)
	}
}

func TestStrictContractRejectsSwappedPorts(t *testing.T) {
	spec := fmt.Sprintf(strictTunnelSpec, 10022, 10021)
	if _, err := Parse([]byte(spec), true); err == nil {
		t.Fatal("swapped ports were accepted")
	}
}

func TestStrictContractRejectsHistoricalDirtyPair(t *testing.T) {
	spec := fmt.Sprintf(strictTunnelSpec, 10022, 10027)
	if _, err := Parse([]byte(spec), true); err == nil {
		t.Fatal("10022/10027 was accepted under strict contract")
	}
}

func TestNonStrictContractKeepsExploratoryPorts(t *testing.T) {
	spec := fmt.Sprintf(strictTunnelSpec, 10023, 10024)
	spec = strings.Replace(spec, "strictContract: true", "strictContract: false", 1)
	if _, err := Parse([]byte(spec), true); err != nil {
		t.Fatalf("exploratory ports must stay allowed: %v", err)
	}
}

func TestStrictContractRejectsUnknownEnvironment(t *testing.T) {
	spec := strings.Replace(fmt.Sprintf(strictTunnelSpec, 10021, 10022), `environmentRef: "103"`, `environmentRef: "10.19.174.199"`, 1)
	if _, err := Parse([]byte(spec), true); err == nil {
		t.Fatal("unknown environment was accepted")
	}
}

func TestStrictContractRejectsEditedLadder(t *testing.T) {
	spec := `apiVersion: sdp-perf/v1
kind: TestRun
metadata:
  name: login-strict
spec:
  environmentRef: "104"
  specialty: control_login
  execution:
    strictContract: true
  workload:
    template: online_users
    ladder: [50, 100, 200]
`
	if _, err := Parse([]byte(spec), true); err == nil {
		t.Fatal("hand-edited ladder was accepted")
	}
}

func TestStrictContractAcceptsContractLadder(t *testing.T) {
	spec := `apiVersion: sdp-perf/v1
kind: TestRun
metadata:
  name: login-strict-ok
spec:
  environmentRef: "27"
  specialty: control_login
  execution:
    strictContract: true
  workload:
    template: online_users
    ladder: [50, 100, 200, 300, 400, 500]
`
	if _, err := Parse([]byte(spec), true); err != nil {
		t.Fatalf("contract ladder rejected: %v", err)
	}
}
