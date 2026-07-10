package main

import (
	"testing"
	"time"
)

func TestBuildSummaryUsesSuccessfulLatencyBasisAndHistograms(t *testing.T) {
	start := time.Now()
	metrics := []StepMetric{
		{At: start, Step: "login", Success: true, Duration: 10 * time.Millisecond, LatencyMs: 10},
		{At: start, Step: "login", Success: false, Duration: 200 * time.Millisecond, LatencyMs: 200, ErrorType: "timeout"},
	}
	summary := buildSummary(Config{}, start, start.Add(time.Second), metrics)
	step := summary.Steps["login"]
	if step.P95Ms != 10 || summary.OverallP95Ms != 10 {
		t.Fatalf("expected successful-sample p95, got step=%d overall=%d", step.P95Ms, summary.OverallP95Ms)
	}
	if step.LatencySuccess.P95Ms != 10 || step.LatencyAllTimed.P95Ms != 200 {
		t.Fatalf("unexpected latency bases: %+v %+v", step.LatencySuccess, step.LatencyAllTimed)
	}
	if len(step.SuccessLatencyHistogram.Buckets) == 0 || len(step.AllTimedLatencyHistogram.Buckets) == 0 {
		t.Fatalf("expected step histograms: %+v %+v", step.SuccessLatencyHistogram, step.AllTimedLatencyHistogram)
	}
	if len(summary.SuccessLatencyHistogram.Buckets) == 0 || len(summary.AllTimedLatencyHistogram.Buckets) == 0 {
		t.Fatalf("expected overall histograms: %+v %+v", summary.SuccessLatencyHistogram, summary.AllTimedLatencyHistogram)
	}
}
