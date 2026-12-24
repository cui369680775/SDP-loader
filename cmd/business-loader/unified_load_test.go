package main

import (
	"errors"
	"testing"
	"time"

	"quic-loader/internal/loadplan"
	"quic-loader/internal/vuscheduler"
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

// A staircase plan that ramps down and up again must hand the retired virtual
// users their previous CSV rows back. Retire used to be a no-op while Next
// only moved forward, so every new ramp-up step consumed fresh rows and an
// oscillating plan ran out of contexts even though it never exceeded its peak.
func TestBusinessAssignmentSourceReusesRetiredContexts(t *testing.T) {
	source := &businessAssignmentSource{contexts: make([]UserContext, 3)}
	first, err := source.Next()
	if err != nil {
		t.Fatal(err)
	}
	second, err := source.Next()
	if err != nil {
		t.Fatal(err)
	}
	if first.CSVRow != 0 || second.CSVRow != 1 {
		t.Fatalf("initial rows=%d,%d want 0,1", first.CSVRow, second.CSVRow)
	}
	source.Retire(first)
	reused, err := source.Next()
	if err != nil {
		t.Fatalf("next after retire must reuse the retired context, got error: %v", err)
	}
	if reused != first {
		t.Fatalf("reused assignment=%+v want %+v", reused, first)
	}
	third, err := source.Next()
	if err != nil {
		t.Fatal(err)
	}
	if third.CSVRow != 2 || third.UserID != second.UserID+1 {
		t.Fatalf("third assignment=%+v want fresh CSVRow 2", third)
	}
	if _, err := source.Next(); !errors.Is(err, vuscheduler.ErrAssignmentExhausted) {
		t.Fatalf("expected exhaustion after all three rows were leased once, got %v", err)
	}
	// Retiring again and restarting still reuses the same row instead of
	// failing as exhausted.
	source.Retire(reused)
	again, err := source.Next()
	if err != nil || again != first {
		t.Fatalf("second reuse assignment=%+v err=%v want %+v", again, err, first)
	}
}
