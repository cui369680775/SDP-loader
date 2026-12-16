package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestFailureBufferKeepsLatestSamples(t *testing.T) {
	buffer := newFailureBuffer(3)
	for i := 0; i < 10; i++ {
		buffer.record(BusinessFailureSample{At: time.Unix(int64(i), 0), ErrorMsg: string(rune('a' + i))})
	}
	samples := buffer.snapshot()
	if len(samples) != 3 {
		t.Fatalf("samples=%d want 3", len(samples))
	}
	for i, sample := range samples {
		want := string(rune('a' + i + 7))
		if sample.ErrorMsg != want {
			t.Fatalf("sample %d=%q want %q", i, sample.ErrorMsg, want)
		}
	}
}

func TestLiveBusinessSummaryCarriesFailureSamples(t *testing.T) {
	dir := t.TempDir()
	cfg := BusinessConfig{OutputDir: dir, FailureSampleLimit: 5, CollectIntervalSec: 1}
	stats := newRuntimeStats(cfg.FailureSampleLimit)
	metrics := newBusinessMetricAccumulator()
	start := time.Now()
	metrics.add(BusinessMetric{At: start, User: "u1", Scenario: "s1", Interface: "login", Success: false, ErrorType: "timeout", ErrorMsg: "deadline"})
	stats.recordFailureSample(BusinessFailureSample{At: start, User: "u1", Scenario: "s1", Interface: "login", ErrorType: "timeout", ErrorMsg: "deadline"})
	writeLiveBusinessSummary(cfg, BusinessRunResult{metricState: metrics}, metrics, stats, start, start.Add(time.Second))
	data, err := os.ReadFile(filepath.Join(dir, "live_summary.json"))
	if err != nil {
		t.Fatal(err)
	}
	var summary BusinessSummary
	if err := json.Unmarshal(data, &summary); err != nil {
		t.Fatal(err)
	}
	if len(summary.FailureSamples) != 1 || summary.FailureSamples[0].ErrorMsg != "deadline" {
		t.Fatalf("live failure_samples=%+v", summary.FailureSamples)
	}
}
