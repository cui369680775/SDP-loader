package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"quic-loader/internal/clientruntime"
)

func buildBusinessSummary(cfg BusinessConfig, result BusinessRunResult, start, end time.Time) BusinessSummary {
	metricState := result.metricState
	if metricState == nil {
		metricState = newBusinessMetricAccumulator()
		for _, metric := range result.Metrics {
			metricState.add(metric)
		}
	}
	metrics := metricState.snapshot()
	elapsed := end.Sub(start).Seconds()
	if elapsed <= 0 {
		elapsed = 1
	}
	summary := BusinessSummary{
		Kind:           "business",
		RunStartedAt:   start,
		RunEndedAt:     end,
		ElapsedSec:     elapsed,
		Capacity:       result.Capacity,
		Scenarios:      buildBusinessGroups(metrics.scenarioAll, metrics.scenarioSuccess, elapsed),
		Interfaces:     buildBusinessGroups(metrics.interfaceAll, metrics.interfaceSuccess, elapsed),
		ErrorCounter:   metrics.errorCounter,
		FailureSamples: result.FailureSample,
	}
	if cfg.LoadPlan != nil {
		if plan, err := cfg.LoadPlan.Validated(); err == nil {
			summary.LoadModel = string(plan.Model)
			summary.PlannedDurationSec = int(plan.PlannedDuration() / time.Second)
		}
	}
	summary.RuntimeTimeline = result.RuntimeTimeline
	overallAll := mergeBusinessGroups(metrics.scenarioAll.Groups)
	overallSuccess := mergeBusinessGroups(metrics.scenarioSuccess.Groups)
	summary.TotalRequests = int(metrics.scenarioAll.Total)
	summary.SuccessfulCount = int(metrics.scenarioAll.Success)
	summary.FailedCount = int(metrics.scenarioAll.Fail)
	if summary.TotalRequests > 0 {
		summary.SuccessRate = float64(summary.SuccessfulCount) / float64(summary.TotalRequests)
	}
	summary.BusinessRPS = float64(summary.TotalRequests) / elapsed
	summary.BusinessUploadMbps = bytesToMbps(overallAll.BytesSent, elapsed)
	summary.BusinessDownloadMbps = bytesToMbps(overallAll.BytesRecv, elapsed)
	summary.Capacity.NewBusinessConnectionsPerSec = float64(summary.Capacity.NewBusinessConnections) / elapsed
	summary.Capacity.NewBusinessConnectionsPerSecPeak = result.Capacity.NewBusinessConnectionsPerSecPeak
	summary.Capacity.ConnectionMode = cfg.ConnectionMode
	if summary.Capacity.NewBusinessConnectionsPerSecPeak > 0 {
		summary.Capacity.ConnectionRateBasis = "successful_dials_one_second_bucket"
	}
	if result.WGEnd.RXBytes > 0 || result.WGEnd.TXBytes > 0 {
		summary.WireGuardRXMbps = bytesToMbps(result.WGEnd.RXBytes-result.WGStart.RXBytes, elapsed)
		summary.WireGuardTXMbps = bytesToMbps(result.WGEnd.TXBytes-result.WGStart.TXBytes, elapsed)
	}
	summary.WireGuardStatsError = result.WGStatsError
	summary.LatencySuccess = hideInsufficientPercentiles(buildLatencyStats(overallSuccess, "successful_samples"))
	summary.LatencyAllTimed = buildLatencyStats(overallAll, "all_timed_samples")
	summary.LatencyHistogramSuccess = buildLatencyHistogram(overallSuccess)
	summary.LatencyHistogramAllTimed = buildLatencyHistogram(overallAll)
	_ = cfg
	return summary
}

func writeBusinessOutputs(dir string, cfg BusinessConfig, scenarioFile BusinessScenarioFile, result BusinessRunResult, start, end time.Time) error {
	summary := buildBusinessSummary(cfg, result, start, end)
	if err := writeBusinessJSON(filepath.Join(dir, "summary.json"), summary); err != nil {
		return err
	}
	if err := writeBusinessJSON(filepath.Join(dir, "live_summary.json"), summary); err != nil {
		return err
	}
	if err := writeBusinessJSON(filepath.Join(dir, "scenario_snapshot.json"), scenarioFile); err != nil {
		return err
	}
	return result.timelineErr
}

func writeBusinessJSON(path string, value any) error {
	tmp := path + ".tmp"
	b, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func buildLatencyStats(group clientruntime.GroupSnapshot, basis string) LatencyStats {
	return LatencyStats{
		Basis: basis, Samples: int(group.Count), AvgMs: clientruntime.AvgMs(group),
		P50Ms: clientruntime.PercentileMs(group, .50), P90Ms: clientruntime.PercentileMs(group, .90),
		P95Ms: clientruntime.PercentileMs(group, .95), P99Ms: clientruntime.PercentileMs(group, .99),
		MaxMs: clientruntime.PercentileMs(group, 1),
	}
}

func hideInsufficientPercentiles(stats LatencyStats) LatencyStats {
	if stats.Samples < 20 {
		stats.P95Ms = 0
		stats.P99Ms = 0
	}
	return stats
}

func buildLatencyHistogram(group clientruntime.GroupSnapshot) LatencyHistogram {
	bounds := clientruntime.LatencyBucketBounds()
	buckets := make([]LatencyBucket, len(bounds))
	for i, bound := range bounds {
		buckets[i] = LatencyBucket{LE: int(bound), Count: int(group.Histogram[strconv.FormatInt(bound, 10)])}
	}
	return LatencyHistogram{Unit: "ms", Buckets: buckets, OverflowCount: int(group.Histogram["+Inf"])}
}

func buildBusinessGroups(all, success clientruntime.Snapshot, elapsed float64) map[string]BusinessMetricGroup {
	groups := make(map[string]BusinessMetricGroup, len(all.Groups))
	for name, allGroup := range all.Groups {
		successGroup := success.Groups[name]
		successLatency := hideInsufficientPercentiles(buildLatencyStats(successGroup, "successful_samples"))
		groups[name] = BusinessMetricGroup{
			Count: int(allGroup.Count), Success: int(allGroup.Success), Fail: int(allGroup.Fail),
			RPS:   float64(allGroup.Count) / elapsed,
			P50Ms: clientruntime.PercentileMs(allGroup, .50), AvgMs: successLatency.AvgMs,
			P95Ms: successLatency.P95Ms, P99Ms: successLatency.P99Ms,
			SentBytes: allGroup.BytesSent, ReceivedBytes: allGroup.BytesRecv,
			UploadMbps: bytesToMbps(allGroup.BytesSent, elapsed), DownloadMbps: bytesToMbps(allGroup.BytesRecv, elapsed),
			LatencySuccess: successLatency, LatencyAllTimed: buildLatencyStats(allGroup, "all_timed_samples"),
			LatencyHistogramSuccess: buildLatencyHistogram(successGroup), LatencyHistogramAllTimed: buildLatencyHistogram(allGroup),
		}
	}
	return groups
}

func mergeBusinessGroups(groups map[string]clientruntime.GroupSnapshot) clientruntime.GroupSnapshot {
	values := make([]clientruntime.GroupSnapshot, 0, len(groups))
	for _, group := range groups {
		values = append(values, group)
	}
	return clientruntime.MergeGroups(values...)
}

func bytesToMbps(bytes int64, elapsed float64) float64 {
	if elapsed <= 0 || bytes <= 0 {
		return 0
	}
	return float64(bytes) * 8 / elapsed / 1000 / 1000
}
