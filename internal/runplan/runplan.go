// Package runplan turns a TestSpec into an executable plan: which Agents take
// part, how the target is split across them, and what each Agent is asked to do.
//
// It lives outside cmd/ because three callers must agree on it: the Manager
// (dispatching from a Run), the CLI (sdp-perf) and the MCP tool layer. When
// those disagreed in the past, the same 1,000-user step produced 122, 83 and
// 984 online users depending on which path computed the split.
package runplan

import (
	"fmt"
	"strings"

	"quic-loader/internal/contract"
	"quic-loader/internal/testspec"
	"quic-loader/internal/workload"
)

// AgentInput is the minimum the planner needs to know about one load generator.
// Weight is a relative share; callers derive it from CPU/memory headroom so a
// weak node is not asked for an equal slice it cannot hold.
type AgentInput struct {
	ID     string
	Host   string
	Weight float64
}

// Shard is one Agent's portion of a run.
type Shard struct {
	AgentID   string  `json:"agent_id"`
	Host      string  `json:"host"`
	Target    int     `json:"target"`
	Index     int     `json:"index"`
	Total     int     `json:"total"`
	WeightPct float64 `json:"weight_pct"`
}

// Plan is the frozen result of planning. It is persisted next to the run so a
// result can be reproduced and audited after the fact.
type Plan struct {
	SpecHash      string   `json:"spec_hash"`
	RunID         string   `json:"run_id"`
	Environment   string   `json:"environment"`
	Host          string   `json:"host"`
	Specialty     string   `json:"specialty"`
	IperfPort     int      `json:"iperf_port"`
	MockPort      int      `json:"mock_port"`
	Target        int      `json:"target"`
	RampUpSec     int      `json:"ramp_up_sec"`
	HoldSec       int      `json:"hold_sec"`
	TotalDuration int      `json:"total_duration_sec"`
	WorkloadKind  string   `json:"workload_kind"`
	AgentPolicy   string   `json:"agent_policy"`
	Shards        []Shard  `json:"shards"`
	Warnings      []string `json:"warnings,omitempty"`
}

// Build computes the plan. It refuses anything the contract forbids rather
// than producing a number that cannot be compared with other environments.
func Build(document testspec.Document, agents []AgentInput, runID string) (Plan, workload.Plan, error) {
	base, err := document.WorkloadPlan()
	if err != nil {
		return Plan{}, workload.Plan{}, err
	}

	specialty := strings.TrimSpace(document.Spec.Specialty)
	iperfPort := contract.IperfPort
	mockPort := contract.MockPort
	if value, ok := intField(document.Spec.Workload, "iperfPort", "iperf_port"); ok {
		iperfPort = value
	}
	if value, ok := intField(document.Spec.Workload, "mockPort", "mock_port"); ok {
		mockPort = value
	}
	// Service ports only matter to the runs that actually use them; a control
	// load never talks to iperf3 or the Mock listener.
	if usesServicePorts(specialty) {
		if err := contract.ValidateServicePorts(iperfPort, mockPort); err != nil {
			return Plan{}, workload.Plan{}, err
		}
	}

	environment, err := resolveEnvironment(document.Spec.EnvironmentRef)
	if err != nil {
		return Plan{}, workload.Plan{}, err
	}
	if len(agents) == 0 {
		return Plan{}, workload.Plan{}, fmt.Errorf("no load Agent available for %s", environment.ID)
	}

	// Throughput is measured from a single Agent: aggregating senders across
	// nodes would measure the generator pool, not the device under test.
	if specialty == contract.SpecialtyTunnel && len(agents) > 1 {
		agents = agents[:1]
	}

	target := base.Population.TargetOnlineUsers
	shards, warnings, err := split(target, agents)
	if err != nil {
		return Plan{}, workload.Plan{}, err
	}

	plan := Plan{
		SpecHash:      DocumentHash(document),
		RunID:         runID,
		Environment:   environment.ID,
		Host:          environment.Host,
		Specialty:     specialty,
		IperfPort:     iperfPort,
		MockPort:      mockPort,
		Target:        target,
		RampUpSec:     base.Population.RampUpSec,
		HoldSec:       base.Population.HoldSec,
		TotalDuration: base.Population.RampUpSec + base.Population.HoldSec,
		WorkloadKind:  string(base.Kind),
		AgentPolicy:   string(base.AgentPolicy.Allocation),
		Shards:        shards,
		Warnings:      warnings,
	}
	return plan, base, nil
}

// split divides the target across Agents. Equal splitting is only correct when
// the nodes are interchangeable; weighting keeps a small node from becoming the
// ceiling and silently capping the whole run.
func split(target int, agents []AgentInput) ([]Shard, []string, error) {
	total := len(agents)
	weights := make([]float64, total)
	sum := 0.0
	for index, agent := range agents {
		weight := agent.Weight
		if weight <= 0 {
			weight = 1
		}
		weights[index] = weight
		sum += weight
	}
	if sum <= 0 {
		return nil, nil, fmt.Errorf("agent weights must be positive")
	}

	shards := make([]Shard, 0, total)
	if target <= 0 {
		// Throughput has no user count; each Agent simply runs the iperf3 client.
		for index, agent := range agents {
			shards = append(shards, Shard{AgentID: agent.ID, Host: agent.Host, Index: index, Total: total, WeightPct: round1(weights[index] / sum * 100)})
		}
		return shards, nil, nil
	}

	assigned := 0
	for index, agent := range agents {
		share := int(float64(target) * weights[index] / sum)
		if share < 1 {
			share = 1
		}
		shards = append(shards, Shard{
			AgentID: agent.ID, Host: agent.Host, Target: share,
			Index: index, Total: total, WeightPct: round1(weights[index] / sum * 100),
		})
		assigned += share
	}
	// Put the rounding remainder on the heaviest Agent so the total is exact.
	if assigned != target {
		heaviest := 0
		for index := range shards {
			if weights[index] > weights[heaviest] {
				heaviest = index
			}
		}
		shards[heaviest].Target += target - assigned
		if shards[heaviest].Target < 1 {
			shards[heaviest].Target = 1
		}
	}

	warnings := []string{}
	for _, shard := range shards {
		if shard.Target <= 0 {
			warnings = append(warnings, fmt.Sprintf("agent %s received a zero target", shard.Host))
		}
	}
	return shards, warnings, nil
}

func usesServicePorts(specialty string) bool {
	switch specialty {
	case contract.SpecialtyTunnel, contract.SpecialtyConcurrent, contract.SpecialtyCPS:
		return true
	}
	return false
}

func resolveEnvironment(ref string) (contract.Environment, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return contract.Environment{}, fmt.Errorf("spec.environmentRef is required: a run must name the system under test")
	}
	environment, ok := contract.FindEnvironment(ref)
	if !ok {
		return contract.Environment{}, fmt.Errorf("spec.environmentRef %q is not a known environment", ref)
	}
	return environment, nil
}

// DocumentHash gives the plan a stable identity so a report can prove which
// spec produced a number.
func DocumentHash(document testspec.Document) string {
	return testspec.Hash(document)
}

func round1(value float64) float64 {
	return float64(int(value*10+0.5)) / 10
}

func intField(source map[string]any, keys ...string) (int, bool) {
	for _, key := range keys {
		raw, ok := source[key]
		if !ok {
			continue
		}
		switch value := raw.(type) {
		case int:
			return value, true
		case int64:
			return int(value), true
		case float64:
			return int(value), true
		}
	}
	return 0, false
}
