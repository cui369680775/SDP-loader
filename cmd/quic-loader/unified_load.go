package main

import (
	"fmt"
	"time"

	"quic-loader/internal/loadplan"
)

func normalizedControlPlan(cfg Config) (loadplan.Plan, error) {
	if cfg.LoadPlan != nil {
		return cfg.LoadPlan.Validated()
	}
	if len(cfg.Phases) > 0 {
		stages := make([]loadplan.Stage, 0, len(cfg.Phases))
		for index, phase := range cfg.Phases {
			stages = append(stages, loadplan.Stage{
				ID:                fmt.Sprintf("legacy-%d", index+1),
				Name:              phase.Name,
				TargetConcurrency: phase.Concurrency,
				Hold:              phase.Duration,
			})
		}
		return (loadplan.Plan{Model: loadplan.ModelStaircase, Stages: stages}).Validated()
	}
	return loadplan.Compile(loadplan.FixedInput{
		TargetConcurrency: cfg.Concurrency,
		Hold:              cfg.Duration,
	})
}

func validateUnifiedControlCapacity(plan loadplan.Plan, users []User) error {
	if len(users) < plan.PeakConcurrency() {
		return fmt.Errorf("CSV users %d are insufficient for peak concurrency %d", len(users), plan.PeakConcurrency())
	}
	return nil
}

func effectiveDurationSec(cfg Config) int {
	if cfg.LoadPlan != nil {
		if plan, err := cfg.LoadPlan.Validated(); err == nil {
			return int(plan.PlannedDuration() / time.Second)
		}
	}
	phases := resolvePhases(cfg)
	var total time.Duration
	for _, phase := range phases {
		total += phase.Duration
	}
	if total <= 0 {
		return int(cfg.Duration.Seconds())
	}
	return int(total.Seconds())
}

func effectivePeakConcurrency(cfg Config) int {
	if cfg.LoadPlan != nil {
		if plan, err := cfg.LoadPlan.Validated(); err == nil {
			return plan.PeakConcurrency()
		}
	}
	phases := resolvePhases(cfg)
	maxConcurrency := 0
	for _, phase := range phases {
		if phase.Concurrency > maxConcurrency {
			maxConcurrency = phase.Concurrency
		}
	}
	if maxConcurrency <= 0 {
		return cfg.Concurrency
	}
	return maxConcurrency
}
