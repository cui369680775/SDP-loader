package loadplan

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"
)

// Model is deliberately small. Scenario selection and Agent allocation are
// separate dimensions and must not add values to this enum.
type Model string

const (
	ModelFixed     Model = "fixed"
	ModelStaircase Model = "staircase"
)

type Stage struct {
	ID                string        `json:"id"`
	Name              string        `json:"name"`
	TargetConcurrency int           `json:"target_concurrency"`
	Transition        time.Duration `json:"-"`
	Hold              time.Duration `json:"-"`
	ScenarioIDs       []string      `json:"scenario_ids,omitempty"`
}

func (s Stage) MarshalJSON() ([]byte, error) {
	type wireStage struct {
		ID                string   `json:"id"`
		Name              string   `json:"name"`
		TargetConcurrency int      `json:"target_concurrency"`
		TransitionSec     int64    `json:"transition_sec"`
		HoldSec           int64    `json:"hold_sec"`
		ScenarioIDs       []string `json:"scenario_ids,omitempty"`
	}
	return json.Marshal(wireStage{
		ID:                s.ID,
		Name:              s.Name,
		TargetConcurrency: s.TargetConcurrency,
		TransitionSec:     int64(s.Transition / time.Second),
		HoldSec:           int64(s.Hold / time.Second),
		ScenarioIDs:       s.ScenarioIDs,
	})
}

func (s *Stage) UnmarshalJSON(data []byte) error {
	type wireStage struct {
		ID                     string   `json:"id"`
		Name                   string   `json:"name"`
		TargetConcurrency      int      `json:"target_concurrency"`
		TargetConcurrencyCamel *int     `json:"targetConcurrency"`
		TransitionSec          int64    `json:"transition_sec"`
		TransitionSecCamel     *int64   `json:"transitionSec"`
		HoldSec                int64    `json:"hold_sec"`
		HoldSecCamel           *int64   `json:"holdSec"`
		ScenarioIDs            []string `json:"scenario_ids"`
		ScenarioIDsCamel       []string `json:"scenarioIds"`
	}
	var raw wireStage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	s.ID = raw.ID
	s.Name = raw.Name
	s.TargetConcurrency = raw.TargetConcurrency
	if raw.TargetConcurrencyCamel != nil {
		s.TargetConcurrency = *raw.TargetConcurrencyCamel
	}
	transitionSec := raw.TransitionSec
	if raw.TransitionSecCamel != nil {
		transitionSec = *raw.TransitionSecCamel
	}
	holdSec := raw.HoldSec
	if raw.HoldSecCamel != nil {
		holdSec = *raw.HoldSecCamel
	}
	s.Transition = time.Duration(transitionSec) * time.Second
	s.Hold = time.Duration(holdSec) * time.Second
	s.ScenarioIDs = raw.ScenarioIDs
	if len(raw.ScenarioIDsCamel) > 0 {
		s.ScenarioIDs = raw.ScenarioIDsCamel
	}
	return nil
}

type Plan struct {
	Model  Model   `json:"model"`
	Stages []Stage `json:"stages"`
}

type FixedInput struct {
	TargetConcurrency int
	RampUp            time.Duration
	Hold              time.Duration
}

type StageInput struct {
	ID                string
	Name              string
	TargetConcurrency int
	Transition        time.Duration
	Hold              time.Duration
}

type StaircaseInput struct {
	Stages []StageInput
}

func Compile(input any) (Plan, error) {
	switch value := input.(type) {
	case FixedInput:
		return Plan{
			Model: ModelFixed,
			Stages: []Stage{{
				ID:                "fixed",
				Name:              "固定并发",
				TargetConcurrency: value.TargetConcurrency,
				Transition:        value.RampUp,
				Hold:              value.Hold,
			}},
		}.Validated()
	case StaircaseInput:
		stages := make([]Stage, 0, len(value.Stages))
		for _, stage := range value.Stages {
			stages = append(stages, Stage{
				ID:                stage.ID,
				Name:              stage.Name,
				TargetConcurrency: stage.TargetConcurrency,
				Transition:        stage.Transition,
				Hold:              stage.Hold,
			})
		}
		return Plan{Model: ModelStaircase, Stages: stages}.Validated()
	default:
		return Plan{}, fmt.Errorf("unsupported load-plan input %T", input)
	}
}

func (p Plan) Validated() (Plan, error) {
	if p.Model != ModelFixed && p.Model != ModelStaircase {
		return Plan{}, fmt.Errorf("unsupported load model %q", p.Model)
	}
	if p.Model == ModelFixed && len(p.Stages) != 1 {
		return Plan{}, fmt.Errorf("fixed load plan must contain exactly one stage")
	}
	if len(p.Stages) == 0 {
		return Plan{}, fmt.Errorf("staircase load plan must contain at least one stage")
	}

	seenIDs := make(map[string]struct{}, len(p.Stages))
	for index := range p.Stages {
		stage := &p.Stages[index]
		if strings.TrimSpace(stage.ID) == "" {
			stage.ID = fmt.Sprintf("stage-%d", index+1)
		}
		if strings.TrimSpace(stage.Name) == "" {
			stage.Name = fmt.Sprintf("阶段 %d", index+1)
		}
		if _, exists := seenIDs[stage.ID]; exists {
			return Plan{}, fmt.Errorf("duplicate load stage id %q", stage.ID)
		}
		seenIDs[stage.ID] = struct{}{}
		if stage.TargetConcurrency < 0 || (p.Model == ModelFixed && stage.TargetConcurrency == 0) {
			return Plan{}, fmt.Errorf("stage %q target concurrency must be greater than zero for fixed plans and cannot be negative", stage.ID)
		}
		if stage.Transition < 0 || stage.Hold < 0 {
			return Plan{}, fmt.Errorf("stage %q transition and hold durations cannot be negative", stage.ID)
		}
		if stage.Transition+stage.Hold <= 0 {
			return Plan{}, fmt.Errorf("stage %q must have a positive transition or hold duration", stage.ID)
		}
	}
	if p.PlannedDuration() <= 0 {
		return Plan{}, fmt.Errorf("load plan duration must be greater than zero")
	}
	if p.PeakConcurrency() <= 0 {
		return Plan{}, fmt.Errorf("load plan must contain at least one positive concurrency stage")
	}
	return p, nil
}

func (p Plan) PlannedDuration() time.Duration {
	total := time.Duration(0)
	for _, stage := range p.Stages {
		total += stage.Transition + stage.Hold
	}
	return total
}

func (p Plan) PeakConcurrency() int {
	peak := 0
	for _, stage := range p.Stages {
		if stage.TargetConcurrency > peak {
			peak = stage.TargetConcurrency
		}
	}
	return peak
}

func (p Plan) TargetAt(elapsed time.Duration) int {
	if elapsed <= 0 {
		if len(p.Stages) == 0 {
			return 0
		}
		if p.Stages[0].Transition > 0 {
			return 0
		}
		return p.Stages[0].TargetConcurrency
	}

	previous := 0
	for _, stage := range p.Stages {
		if elapsed < stage.Transition && stage.Transition > 0 {
			ratio := float64(elapsed) / float64(stage.Transition)
			return previous + int(math.Round(float64(stage.TargetConcurrency-previous)*ratio))
		}
		elapsed -= stage.Transition
		if elapsed < stage.Hold {
			return stage.TargetConcurrency
		}
		elapsed -= stage.Hold
		previous = stage.TargetConcurrency
	}
	return previous
}

func (p Plan) StageAt(elapsed time.Duration) (Stage, bool) {
	if elapsed < 0 {
		elapsed = 0
	}
	for _, stage := range p.Stages {
		period := stage.Transition + stage.Hold
		if elapsed < period {
			return stage, true
		}
		elapsed -= period
	}
	if len(p.Stages) == 0 {
		return Stage{}, false
	}
	return p.Stages[len(p.Stages)-1], true
}
