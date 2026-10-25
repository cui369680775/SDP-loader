package main

import (
	"strconv"
	"testing"
	"time"
)

func TestSustainedDialRateUsesSteadyBuckets(t *testing.T) {
	buckets := map[string]int64{
		"10": 100, // ramp-up
		"11": 1000, "12": 1000, "13": 1000, "14": 1000, "15": 1000, "16": 1000,
		"17": 20, // drain
	}
	if got := sustainedDialRate(buckets); got != 1000 {
		t.Fatalf("sustainedDialRate = %v, want 1000", got)
	}
}

func TestSustainedDialRateRejectsSparseEvidence(t *testing.T) {
	buckets := map[string]int64{"1": 1295, "500": 1295}
	if got := sustainedDialRate(buckets); got != 0 {
		t.Fatalf("sparse buckets must not produce a rate, got %v", got)
	}
}

func TestSustainedDialRateRejectsShortWindow(t *testing.T) {
	buckets := map[string]int64{"1": 100, "2": 100, "3": 100, "4": 100}
	if got := sustainedDialRate(buckets); got != 0 {
		t.Fatalf("fewer than 5 steady buckets must be inconclusive, got %v", got)
	}
}

// A fixed-window run whose bucket evidence is too thin must report "no steady
// rate" instead of quietly substituting the cumulative average. 27's run held
// only 4886 connections across 60s yet surfaced 9727.8/s, which is physically
// impossible and was caused by exactly this fallback.
func TestBuildSummaryDoesNotFallBackToCumulativeAverage(t *testing.T) {
	cfg := BusinessConfig{ConnectionMode: "request"}
	result := BusinessRunResult{Capacity: BusinessCapacitySummary{
		NewBusinessConnections:              4886,
		NewBusinessConnectionsPerSecBuckets: map[string]int64{"1": 4886},
	}}
	start := time.Unix(0, 0)
	end := start.Add(60 * time.Second)

	summary := buildBusinessSummary(cfg, result, start, end)
	if summary.Capacity.NewBusinessConnectionsPerSec != 0 {
		t.Fatalf("per-sec = %v, want 0 when bucket evidence is insufficient", summary.Capacity.NewBusinessConnectionsPerSec)
	}
	if summary.Capacity.ConnectionRateSource != "insufficient_one_second_buckets" {
		t.Fatalf("rate source = %q, want insufficient_one_second_buckets", summary.Capacity.ConnectionRateSource)
	}
	if summary.Capacity.NewBusinessConnectionsPerSecAvg <= 0 {
		t.Fatalf("cumulative average must still be exposed separately, got %v", summary.Capacity.NewBusinessConnectionsPerSecAvg)
	}
}

func TestBuildSummaryMarksSteadyRateSource(t *testing.T) {
	cfg := BusinessConfig{ConnectionMode: "request"}
	buckets := map[string]int64{"1": 50}
	for sec := 2; sec <= 11; sec++ {
		buckets[strconv.Itoa(sec)] = 1200
	}
	result := BusinessRunResult{Capacity: BusinessCapacitySummary{
		NewBusinessConnections:              12000,
		NewBusinessConnectionsPerSecBuckets: buckets,
	}}
	start := time.Unix(0, 0)
	end := start.Add(10 * time.Second)

	summary := buildBusinessSummary(cfg, result, start, end)
	if summary.Capacity.NewBusinessConnectionsPerSec != 1200 {
		t.Fatalf("per-sec = %v, want 1200", summary.Capacity.NewBusinessConnectionsPerSec)
	}
	if summary.Capacity.ConnectionRateSource != "steady_one_second_bucket_median" {
		t.Fatalf("rate source = %q, want steady_one_second_bucket_median", summary.Capacity.ConnectionRateSource)
	}
}
