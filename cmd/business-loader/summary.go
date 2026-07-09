package main

import (
	"encoding/csv"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"time"
)

func buildBusinessSummary(cfg BusinessConfig, result BusinessRunResult, start, end time.Time) BusinessSummary {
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
		Scenarios:      map[string]BusinessMetricGroup{},
		Interfaces:     map[string]BusinessMetricGroup{},
		ErrorCounter:   map[string]int{},
		FailureSamples: result.FailureSample,
	}
	scenarioLatencies := map[string][]int64{}
	interfaceLatencies := map[string][]int64{}
	var sent, recv int64
	for _, metric := range result.Metrics {
		summary.TotalRequests++
		sent += metric.BytesSent
		recv += metric.BytesRecv
		if metric.Success {
			summary.SuccessfulCount++
		} else {
			summary.FailedCount++
			summary.ErrorCounter[metric.ErrorType]++
		}
		addMetric(summary.Scenarios, scenarioLatencies, metric.Scenario, metric)
		addMetric(summary.Interfaces, interfaceLatencies, metric.Interface, metric)
	}
	if summary.TotalRequests > 0 {
		summary.SuccessRate = float64(summary.SuccessfulCount) / float64(summary.TotalRequests)
	}
	summary.BusinessRPS = float64(summary.TotalRequests) / elapsed
	summary.BusinessUploadMbps = bytesToMbps(sent, elapsed)
	summary.BusinessDownloadMbps = bytesToMbps(recv, elapsed)
	summary.Capacity.NewBusinessConnectionsPerSec = float64(summary.Capacity.NewBusinessConnections) / elapsed
	if result.WGEnd.RXBytes > 0 || result.WGEnd.TXBytes > 0 {
		summary.WireGuardRXMbps = bytesToMbps(result.WGEnd.RXBytes-result.WGStart.RXBytes, elapsed)
		summary.WireGuardTXMbps = bytesToMbps(result.WGEnd.TXBytes-result.WGStart.TXBytes, elapsed)
	}
	summary.WireGuardStatsError = result.WGStatsError
	finalizeGroups(summary.Scenarios, scenarioLatencies, elapsed)
	finalizeGroups(summary.Interfaces, interfaceLatencies, elapsed)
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
	return writeBusinessTimeline(filepath.Join(dir, "timeline.csv"), result.Metrics)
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

func writeBusinessTimeline(path string, metrics []BusinessMetric) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w := csv.NewWriter(f)
	defer w.Flush()
	if err := w.Write([]string{"at", "user", "scenario", "interface", "kind", "success", "latency_ms", "status_code", "bytes_sent", "bytes_recv", "error_type", "error_msg"}); err != nil {
		return err
	}
	for _, m := range metrics {
		if err := w.Write([]string{
			m.At.Format(time.RFC3339Nano),
			m.User,
			m.Scenario,
			m.Interface,
			m.Kind,
			strconv.FormatBool(m.Success),
			strconv.FormatInt(m.LatencyMs, 10),
			strconv.Itoa(m.StatusCode),
			strconv.FormatInt(m.BytesSent, 10),
			strconv.FormatInt(m.BytesRecv, 10),
			m.ErrorType,
			m.ErrorMsg,
		}); err != nil {
			return err
		}
	}
	return nil
}

func addMetric(groups map[string]BusinessMetricGroup, latencies map[string][]int64, name string, metric BusinessMetric) {
	group := groups[name]
	group.Count++
	if metric.Success {
		group.Success++
	} else {
		group.Fail++
	}
	group.SentBytes += metric.BytesSent
	group.ReceivedBytes += metric.BytesRecv
	latencies[name] = append(latencies[name], metric.LatencyMs)
	groups[name] = group
}

func finalizeGroups(groups map[string]BusinessMetricGroup, latencies map[string][]int64, elapsed float64) {
	for name, group := range groups {
		lats := latencies[name]
		group.RPS = float64(group.Count) / elapsed
		group.P50Ms = percentile(lats, 0.50)
		group.AvgMs = averageInt64(lats)
		group.P95Ms = percentile(lats, 0.95)
		group.P99Ms = percentile(lats, 0.99)
		group.UploadMbps = bytesToMbps(group.SentBytes, elapsed)
		group.DownloadMbps = bytesToMbps(group.ReceivedBytes, elapsed)
		groups[name] = group
	}
}

func averageInt64(values []int64) int64 {
	if len(values) == 0 {
		return 0
	}
	var total int64
	for _, value := range values {
		total += value
	}
	return total / int64(len(values))
}

func percentile(values []int64, p float64) int64 {
	if len(values) == 0 {
		return 0
	}
	sort.Slice(values, func(i, j int) bool { return values[i] < values[j] })
	idx := int(math.Ceil(p*float64(len(values)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(values) {
		idx = len(values) - 1
	}
	return values[idx]
}

func bytesToMbps(bytes int64, elapsed float64) float64 {
	if elapsed <= 0 || bytes <= 0 {
		return 0
	}
	return float64(bytes) * 8 / elapsed / 1000 / 1000
}
