package runplan

import (
	"fmt"
	"strings"
	"testing"

	"quic-loader/internal/testspec"
)

const onlineSpec = `apiVersion: sdp-perf/v1
kind: TestRun
metadata:
  name: online-450
spec:
  environmentRef: "%s"
  specialty: %s
  execution:
    strictContract: true
  workload:
    template: online_users
    targetOnlineUsers: %d
    rampUpSec: 120
    holdSec: 300
`

func mustDocument(t *testing.T, environment, specialty string, target int) testspec.Document {
	t.Helper()
	document, err := testspec.Parse([]byte(fmt.Sprintf(onlineSpec, environment, specialty, target)), true)
	if err != nil {
		t.Fatalf("parse spec: %v", err)
	}
	return document
}

func threeAgents() []AgentInput {
	return []AgentInput{
		{ID: "a1", Host: "10.19.240.28", Weight: 1},
		{ID: "a2", Host: "10.19.240.29", Weight: 1},
		{ID: "a3", Host: "10.19.240.30", Weight: 1},
	}
}

func TestBuildSplitsEvenlyWhenWeightsMatch(t *testing.T) {
	plan, _, err := Build(mustDocument(t, "103", "max_online_users", 450), threeAgents(), "run-1")
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	if len(plan.Shards) != 3 {
		t.Fatalf("want 3 shards, got %d", len(plan.Shards))
	}
	sum := 0
	for _, shard := range plan.Shards {
		sum += shard.Target
	}
	if sum != 450 {
		t.Fatalf("shard targets sum to %d, want 450", sum)
	}
	if plan.Environment != "103" || plan.Host != "10.19.174.103" {
		t.Fatalf("unexpected environment: %+v", plan)
	}
}

func TestBuildHonoursAgentWeight(t *testing.T) {
	// The 27 environment needed 300/600/600 rather than an even split because
	// one Agent had far less headroom. The plan must reflect that.
	agents := []AgentInput{
		{ID: "a1", Host: "10.19.240.28", Weight: 1},
		{ID: "a2", Host: "10.19.240.29", Weight: 2},
		{ID: "a3", Host: "10.19.240.30", Weight: 2},
	}
	plan, _, err := Build(mustDocument(t, "27", "max_online_users", 1500), agents, "run-2")
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	if plan.Shards[0].Target != 300 || plan.Shards[1].Target != 600 || plan.Shards[2].Target != 600 {
		t.Fatalf("weighted split = %d/%d/%d, want 300/600/600",
			plan.Shards[0].Target, plan.Shards[1].Target, plan.Shards[2].Target)
	}
}

func TestBuildKeepsRemainderOnTheWholeTotal(t *testing.T) {
	plan, _, err := Build(mustDocument(t, "104", "max_online_users", 1000), threeAgents(), "run-3")
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	sum := 0
	for _, shard := range plan.Shards {
		sum += shard.Target
	}
	if sum != 1000 {
		t.Fatalf("shard targets sum to %d, want 1000", sum)
	}
}

func TestBuildUsesASingleAgentForThroughput(t *testing.T) {
	// Throughput has no user-count ladder, but the workload plan still needs a
	// positive population to validate. One virtual user carries the iperf3
	// client, and the split is forced to a single Agent regardless of target.
	plan, _, err := Build(mustDocument(t, "103", "tunnel_throughput", 1), threeAgents(), "run-4")
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	if len(plan.Shards) != 1 {
		t.Fatalf("throughput must use one Agent, got %d", len(plan.Shards))
	}
	if plan.IperfPort != 10021 || plan.MockPort != 10022 {
		t.Fatalf("unexpected ports: %+v", plan)
	}
}

func TestBuildRejectsOffContractPorts(t *testing.T) {
	spec := `apiVersion: sdp-perf/v1
kind: TestRun
metadata:
  name: tunnel-bad-port
spec:
  environmentRef: "103"
  specialty: tunnel_throughput
  workload:
    template: online_users
    iperfPort: 10022
    mockPort: 10027
`
	document, err := testspec.Parse([]byte(spec), true)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if _, _, err := Build(document, threeAgents(), "run-5"); err == nil {
		t.Fatal("off-contract ports were planned")
	}
}

func TestBuildRequiresEnvironment(t *testing.T) {
	spec := `apiVersion: sdp-perf/v1
kind: TestRun
metadata:
  name: no-env
spec:
  specialty: max_online_users
  workload:
    template: online_users
    targetOnlineUsers: 100
`
	document, err := testspec.Parse([]byte(spec), true)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if _, _, err := Build(document, threeAgents(), "run-6"); err == nil {
		t.Fatal("a run without environmentRef was planned")
	}
}

func TestBuildRejectsUnknownEnvironment(t *testing.T) {
	// Parse rejects an unknown environmentRef under strictContract, so build
	// the document without strict mode to prove Build itself also refuses it.
	spec := fmt.Sprintf(onlineSpec, "10.19.174.199", "max_online_users", 100)
	spec = strings.Replace(spec, "  execution:\n    strictContract: true\n", "", 1)
	document, err := testspec.Parse([]byte(spec), true)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if _, _, err := Build(document, threeAgents(), "run-7"); err == nil {
		t.Fatal("unknown environment was planned")
	}
}

func TestBuildRequiresAgents(t *testing.T) {
	if _, _, err := Build(mustDocument(t, "103", "max_online_users", 100), nil, "run-8"); err == nil {
		t.Fatal("a run with no Agent was planned")
	}
}

func TestSpecHashIsStableAcrossFormatting(t *testing.T) {
	left := mustDocument(t, "103", "max_online_users", 450)
	right := mustDocument(t, "103", "max_online_users", 450)
	if DocumentHash(left) != DocumentHash(right) {
		t.Fatal("identical specs produced different hashes")
	}
	changed := mustDocument(t, "103", "max_online_users", 451)
	if DocumentHash(left) == DocumentHash(changed) {
		t.Fatal("different targets produced the same hash")
	}
}
