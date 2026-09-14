package main

import (
	"testing"
	"time"
)

func TestBuildSummarySeparatesSuccessfulAndAllTimedLatency(t *testing.T) {
	start := time.Unix(0, 0)
	metrics := []StepMetric{
		{Step: "login", Success: true, Duration: 10 * time.Millisecond, At: start},
		{Step: "login", Success: true, Duration: 20 * time.Millisecond, At: start},
		{Step: "login", Success: false, Duration: 30 * time.Second, ErrorType: "timeout", At: start},
	}
	summary := buildSummary(Config{}, start, start.Add(time.Second), metrics)
	if summary.LatencySuccess.Samples != 2 || summary.LatencyAllTimed.Samples != 3 {
		t.Fatalf("unexpected latency samples: success=%d all=%d", summary.LatencySuccess.Samples, summary.LatencyAllTimed.Samples)
	}
	if summary.LatencySuccess.P95Ms != 0 || summary.LatencyAllTimed.P95Ms != 30000 {
		t.Fatalf("unexpected percentiles: success=%d all=%d", summary.LatencySuccess.P95Ms, summary.LatencyAllTimed.P95Ms)
	}
	if summary.OverallP95Ms != 0 || summary.OverallAvgMs != 15 {
		t.Fatalf("overall latency should keep average and hide insufficient percentiles: p95=%d avg=%d", summary.OverallP95Ms, summary.OverallAvgMs)
	}
	if summary.Steps["login"].P95Ms != 0 {
		t.Fatalf("step p95 should be hidden for insufficient successful samples, got %d", summary.Steps["login"].P95Ms)
	}
	if summary.LatencyHistogramAllTimed.OverflowCount != 0 {
		t.Fatalf("30s sample should fit the last bucket")
	}
}
