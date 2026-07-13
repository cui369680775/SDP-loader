package main

import (
	"fmt"
	"time"

	"quic-loader/internal/loadplan"
)

func normalizedBusinessPlan(cfg BusinessConfig) (loadplan.Plan, error) {
	if cfg.LoadPlan != nil {
		return cfg.LoadPlan.Validated()
	}
	return loadplan.Compile(loadplan.FixedInput{
		TargetConcurrency: cfg.Concurrency,
		Hold:              cfg.Duration,
	})
}

func effectiveBusinessDuration(cfg BusinessConfig) time.Duration {
	if cfg.LoadPlan != nil {
		if plan, err := cfg.LoadPlan.Validated(); err == nil {
			return plan.PlannedDuration()
		}
	}
	return cfg.Duration
}

func effectiveBusinessPeak(cfg BusinessConfig) int {
	if cfg.LoadPlan != nil {
		if plan, err := cfg.LoadPlan.Validated(); err == nil {
			return plan.PeakConcurrency()
		}
	}
	return cfg.Concurrency
}

func validateUnifiedBusinessCapacity(plan loadplan.Plan, contexts []UserContext) error {
	if len(contexts) < plan.PeakConcurrency() {
		return fmt.Errorf("user contexts %d are insufficient for peak concurrency %d", len(contexts), plan.PeakConcurrency())
	}
	return nil
}
