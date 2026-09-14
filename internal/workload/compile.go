package workload

import (
	"fmt"
	"math"
	"strings"
	"time"

	"quic-loader/internal/loadplan"
)

const RuntimeSchemaVersionV1 = "sdp-runtime/v1"

type BehaviorAllocation struct {
	ID          string       `json:"id"`
	Name        string       `json:"name"`
	FlowRef     string       `json:"flow_ref"`
	Mode        BehaviorMode `json:"mode"`
	IntervalSec int          `json:"interval_sec,omitempty"`
	UserStart   int          `json:"user_start"`
	UserCount   int          `json:"user_count"`
}

type RuntimePlan struct {
	SchemaVersion       string               `json:"schema_version"`
	Workload            Plan                 `json:"workload"`
	LoadPlan            loadplan.Plan        `json:"load_plan"`
	BehaviorAllocations []BehaviorAllocation `json:"behavior_allocations"`
	OnlineOnlyUsers     int                  `json:"online_only_users"`
	Summary             string               `json:"summary"`
}

func Compile(plan Plan) (RuntimePlan, error) {
	validated, err := plan.Validated()
	if err != nil {
		return RuntimePlan{}, err
	}
	var load loadplan.Plan
	if len(validated.Population.Stages) == 0 {
		load, err = loadplan.Compile(loadplan.FixedInput{
			TargetConcurrency: validated.Population.TargetOnlineUsers,
			RampUp:            time.Duration(validated.Population.RampUpSec) * time.Second,
			Hold:              time.Duration(validated.Population.HoldSec) * time.Second,
		})
	} else {
		stages := make([]loadplan.StageInput, 0, len(validated.Population.Stages))
		for _, stage := range validated.Population.Stages {
			stages = append(stages, loadplan.StageInput{
				ID: stage.ID, Name: stage.Name, TargetConcurrency: stage.TargetOnlineUsers,
				Transition: time.Duration(stage.TransitionSec) * time.Second,
				Hold:       time.Duration(stage.HoldSec) * time.Second,
			})
		}
		load, err = loadplan.Compile(loadplan.StaircaseInput{Stages: stages})
	}
	if err != nil {
		return RuntimePlan{}, fmt.Errorf("compile population load plan: %w", err)
	}

	allocations := make([]BehaviorAllocation, 0, len(validated.Behaviors))
	userStart := 0
	for _, behavior := range validated.Behaviors {
		count := 0
		if behavior.ActiveUsers != nil {
			count = *behavior.ActiveUsers
		} else if behavior.ActiveRatio != nil {
			count = int(math.Round(*behavior.ActiveRatio * float64(validated.Population.TargetOnlineUsers)))
			if count < 1 {
				count = 1
			}
		}
		if userStart+count > validated.Population.TargetOnlineUsers {
			return RuntimePlan{}, fmt.Errorf("compiled behavior populations exceed target_online_users")
		}
		allocations = append(allocations, BehaviorAllocation{
			ID: behavior.ID, Name: behavior.Name, FlowRef: behavior.FlowRef, Mode: behavior.Mode,
			IntervalSec: behavior.IntervalSec, UserStart: userStart, UserCount: count,
		})
		userStart += count
	}

	runtimePlan := RuntimePlan{
		SchemaVersion:       RuntimeSchemaVersionV1,
		Workload:            validated,
		LoadPlan:            load,
		BehaviorAllocations: allocations,
		OnlineOnlyUsers:     validated.Population.TargetOnlineUsers - userStart,
	}
	runtimePlan.Summary = runtimePlan.summary()
	return runtimePlan, nil
}

func (p RuntimePlan) summary() string {
	population := p.Workload.Population
	populationSummary := fmt.Sprintf("%d 个在线用户，%d 秒达到目标，稳定 %d 秒", population.TargetOnlineUsers, population.RampUpSec, population.HoldSec)
	if len(population.Stages) > 0 {
		populationSummary = fmt.Sprintf("%d 个在线用户峰值，%d 个阶段，共 %d 秒", population.TargetOnlineUsers, len(population.Stages), population.plannedSec())
	}
	parts := []string{populationSummary}
	for _, behavior := range p.BehaviorAllocations {
		cadence := "持续执行"
		if behavior.Mode == BehaviorInterval {
			cadence = fmt.Sprintf("每 %d 秒执行", behavior.IntervalSec)
		}
		parts = append(parts, fmt.Sprintf("%d 个用户%s %s", behavior.UserCount, cadence, behavior.Name))
	}
	if p.OnlineOnlyUsers > 0 {
		parts = append(parts, fmt.Sprintf("%d 个用户仅保持在线", p.OnlineOnlyUsers))
	}
	return strings.Join(parts, "；")
}

func (p RuntimePlan) BehaviorForUser(index int) *BehaviorAllocation {
	if index < 0 {
		return nil
	}
	for i := range p.BehaviorAllocations {
		behavior := &p.BehaviorAllocations[i]
		if index >= behavior.UserStart && index < behavior.UserStart+behavior.UserCount {
			return behavior
		}
	}
	return nil
}
