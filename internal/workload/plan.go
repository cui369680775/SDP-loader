package workload

import (
	"fmt"
	"strings"
)

const SchemaVersionV1 = "sdp-workload/v1"

type Kind string

const (
	KindOnline Kind = "online"
	KindActive Kind = "active"
	KindCustom Kind = "custom"
)

type BehaviorMode string

const (
	BehaviorContinuous BehaviorMode = "continuous"
	BehaviorInterval   BehaviorMode = "interval"
)

type AllocationMode string

const (
	AllocationAuto   AllocationMode = "auto"
	AllocationManual AllocationMode = "manual"
)

type Plan struct {
	SchemaVersion string           `json:"schema_version"`
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Kind          Kind             `json:"kind"`
	Inputs        Inputs           `json:"inputs"`
	Population    PopulationPlan   `json:"population"`
	Behaviors     []BehaviorPlan   `json:"behaviors"`
	AgentPolicy   AgentPolicy      `json:"agent_policy"`
	Acceptance    AcceptancePolicy `json:"acceptance_policy"`
}

type Inputs struct {
	UserDataRef string `json:"user_data_ref"`
}

type PopulationPlan struct {
	TargetOnlineUsers int               `json:"target_online_users"`
	RampUpSec         int               `json:"ramp_up_sec"`
	HoldSec           int               `json:"hold_sec"`
	Stages            []PopulationStage `json:"stages,omitempty"`
}

type PopulationStage struct {
	ID                string `json:"id"`
	Name              string `json:"name"`
	TargetOnlineUsers int    `json:"target_online_users"`
	TransitionSec     int    `json:"transition_sec"`
	HoldSec           int    `json:"hold_sec"`
}

type BehaviorPlan struct {
	ID          string       `json:"id"`
	Name        string       `json:"name"`
	ActiveUsers *int         `json:"active_users,omitempty"`
	ActiveRatio *float64     `json:"active_ratio,omitempty"`
	FlowRef     string       `json:"flow_ref"`
	Mode        BehaviorMode `json:"mode"`
	IntervalSec int          `json:"interval_sec,omitempty"`
}

type AgentPolicy struct {
	Allocation       AllocationMode `json:"allocation"`
	SelectedAgentIDs []string       `json:"selected_agent_ids,omitempty"`
}

type AcceptancePolicy struct {
	MinOnlineRatio float64 `json:"min_online_ratio"`
	MinStableSec   int     `json:"min_stable_sec"`
	MaxErrorRate   float64 `json:"max_error_rate"`
}

func (p Plan) Validated() (Plan, error) {
	if p.SchemaVersion != SchemaVersionV1 {
		return Plan{}, fmt.Errorf("unsupported workload schema version %q", p.SchemaVersion)
	}
	if strings.TrimSpace(p.ID) == "" {
		return Plan{}, fmt.Errorf("workload plan id is required")
	}
	if strings.TrimSpace(p.Name) == "" {
		return Plan{}, fmt.Errorf("workload plan name is required")
	}
	if strings.TrimSpace(p.Inputs.UserDataRef) == "" {
		return Plan{}, fmt.Errorf("workload user_data_ref is required")
	}
	if p.Population.TargetOnlineUsers <= 0 {
		return Plan{}, fmt.Errorf("target_online_users must be greater than zero")
	}
	if p.Population.RampUpSec < 0 || p.Population.HoldSec <= 0 {
		return Plan{}, fmt.Errorf("ramp_up_sec cannot be negative and hold_sec must be greater than zero")
	}
	if len(p.Population.Stages) > 0 {
		seenStages := make(map[string]struct{}, len(p.Population.Stages))
		peak, planned := 0, 0
		for index := range p.Population.Stages {
			stage := &p.Population.Stages[index]
			if strings.TrimSpace(stage.ID) == "" || strings.TrimSpace(stage.Name) == "" {
				return Plan{}, fmt.Errorf("population stage %d id and name are required", index+1)
			}
			if _, exists := seenStages[stage.ID]; exists {
				return Plan{}, fmt.Errorf("duplicate population stage id %q", stage.ID)
			}
			seenStages[stage.ID] = struct{}{}
			if stage.TargetOnlineUsers < 0 || stage.TransitionSec < 0 || stage.HoldSec < 0 || stage.TransitionSec+stage.HoldSec <= 0 {
				return Plan{}, fmt.Errorf("population stage %q has invalid target or duration", stage.ID)
			}
			if stage.TargetOnlineUsers > peak {
				peak = stage.TargetOnlineUsers
			}
			planned += stage.TransitionSec + stage.HoldSec
		}
		if peak != p.Population.TargetOnlineUsers || planned <= 0 {
			return Plan{}, fmt.Errorf("population stages peak must equal target_online_users")
		}
	}

	switch p.Kind {
	case KindOnline:
		if len(p.Behaviors) != 0 {
			return Plan{}, fmt.Errorf("online workload must not contain explicit business behaviors")
		}
	case KindActive:
		if len(p.Behaviors) != 1 {
			return Plan{}, fmt.Errorf("active workload must contain exactly one business behavior")
		}
	case KindCustom:
		if len(p.Behaviors) == 0 {
			return Plan{}, fmt.Errorf("custom workload must contain at least one behavior")
		}
	default:
		return Plan{}, fmt.Errorf("unsupported workload kind %q", p.Kind)
	}

	seen := make(map[string]struct{}, len(p.Behaviors))
	allocatedUsers := 0.0
	for index := range p.Behaviors {
		behavior := &p.Behaviors[index]
		if strings.TrimSpace(behavior.ID) == "" {
			return Plan{}, fmt.Errorf("behavior %d id is required", index+1)
		}
		if _, exists := seen[behavior.ID]; exists {
			return Plan{}, fmt.Errorf("duplicate behavior id %q", behavior.ID)
		}
		seen[behavior.ID] = struct{}{}
		if strings.TrimSpace(behavior.Name) == "" || strings.TrimSpace(behavior.FlowRef) == "" {
			return Plan{}, fmt.Errorf("behavior %q name and flow_ref are required", behavior.ID)
		}
		if err := validateBehaviorPopulation(*behavior, p.Population.TargetOnlineUsers); err != nil {
			return Plan{}, fmt.Errorf("behavior %q: %w", behavior.ID, err)
		}
		if behavior.ActiveUsers != nil {
			allocatedUsers += float64(*behavior.ActiveUsers)
		} else {
			allocatedUsers += *behavior.ActiveRatio * float64(p.Population.TargetOnlineUsers)
		}
		switch behavior.Mode {
		case BehaviorContinuous:
			if behavior.IntervalSec != 0 {
				return Plan{}, fmt.Errorf("behavior %q continuous mode must not set interval_sec", behavior.ID)
			}
		case BehaviorInterval:
			if behavior.IntervalSec <= 0 {
				return Plan{}, fmt.Errorf("behavior %q interval mode requires interval_sec greater than zero", behavior.ID)
			}
		default:
			return Plan{}, fmt.Errorf("behavior %q has unsupported mode %q", behavior.ID, behavior.Mode)
		}
	}
	if allocatedUsers > float64(p.Population.TargetOnlineUsers) {
		return Plan{}, fmt.Errorf("behavior populations exceed target_online_users")
	}
	if p.Acceptance.MinOnlineRatio <= 0 || p.Acceptance.MinOnlineRatio > 1 {
		return Plan{}, fmt.Errorf("min_online_ratio must be greater than zero and no more than one")
	}
	if p.Acceptance.MinStableSec <= 0 || p.Acceptance.MinStableSec > p.Population.stableSec() {
		return Plan{}, fmt.Errorf("min_stable_sec must be positive and no more than the longest hold duration")
	}
	if p.Acceptance.MaxErrorRate < 0 || p.Acceptance.MaxErrorRate > 1 {
		return Plan{}, fmt.Errorf("max_error_rate must be between zero and one")
	}

	switch p.AgentPolicy.Allocation {
	case AllocationAuto:
		if len(p.AgentPolicy.SelectedAgentIDs) > 0 {
			return Plan{}, fmt.Errorf("automatic agent allocation must not pin selected_agent_ids")
		}
	case AllocationManual:
		if len(p.AgentPolicy.SelectedAgentIDs) == 0 {
			return Plan{}, fmt.Errorf("manual agent allocation requires selected_agent_ids")
		}
	default:
		return Plan{}, fmt.Errorf("unsupported agent allocation %q", p.AgentPolicy.Allocation)
	}

	return p, nil
}

func (p PopulationPlan) plannedSec() int {
	if len(p.Stages) == 0 {
		return p.RampUpSec + p.HoldSec
	}
	total := 0
	for _, stage := range p.Stages {
		total += stage.TransitionSec + stage.HoldSec
	}
	return total
}

func (p PopulationPlan) stableSec() int {
	if len(p.Stages) == 0 {
		return p.HoldSec
	}
	longest := 0
	for _, stage := range p.Stages {
		if stage.HoldSec > longest {
			longest = stage.HoldSec
		}
	}
	return longest
}

func validateBehaviorPopulation(behavior BehaviorPlan, targetOnlineUsers int) error {
	if (behavior.ActiveUsers == nil) == (behavior.ActiveRatio == nil) {
		return fmt.Errorf("set exactly one of active_users or active_ratio")
	}
	if behavior.ActiveUsers != nil {
		if *behavior.ActiveUsers <= 0 || *behavior.ActiveUsers > targetOnlineUsers {
			return fmt.Errorf("active_users must be between 1 and target_online_users")
		}
	}
	if behavior.ActiveRatio != nil {
		if *behavior.ActiveRatio <= 0 || *behavior.ActiveRatio > 1 {
			return fmt.Errorf("active_ratio must be greater than zero and no more than one")
		}
	}
	return nil
}
