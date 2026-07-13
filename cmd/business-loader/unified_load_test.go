package main

import (
	"testing"
	"time"

	"quic-loader/internal/loadplan"
)

func TestUnifiedBusinessPlanUsesConfiguredDuration(t *testing.T) {
	plan, err := (loadplan.Plan{loadplan.ModelFixed, []loadplan.Stage{{ID: "fixed", TargetConcurrency: 12, Transition: 4 * time.Second, Hold: 56 * time.Second}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	cfg := BusinessConfig{LoadPlan: &plan}
	if got, want := effectiveBusinessDuration(cfg), 60*time.Second; got != want {
		t.Fatalf("duration=%s want %s", got, want)
	}
	if got, want := effectiveBusinessPeak(cfg), 12; got != want {
		t.Fatalf("peak=%d want %d", got, want)
	}
}
