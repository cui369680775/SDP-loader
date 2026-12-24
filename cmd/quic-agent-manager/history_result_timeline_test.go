package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func timelineTestAt(offsetSec int) string {
	start, _ := time.Parse(time.RFC3339Nano, "2026-12-24T06:42:00.000Z")
	return start.Add(time.Duration(offsetSec) * time.Second).UTC().Format("2006-01-02T15:04:05.000Z")
}

func timelineTestCsv(seconds []int) string {
	lines := []string{"at,bucket_sec,phase,step,samples,success,fail,avg_ms,p95_ms,p99_ms,error_type,error_msg"}
	for _, second := range seconds {
		lines = append(lines, fmt.Sprintf("%s,1,压测,,8,8,0,40.00,60.00,80.00,,", timelineTestAt(second)))
	}
	return strings.Join(lines, "\n")
}

func timelineTestSummary(concurrency int, durationSec int) map[string]any {
	timeline := make([]any, 0, durationSec)
	for second := 0; second < durationSec; second++ {
		online := concurrency
		if second == 0 {
			// 首个快照尚未拉起 VU，应回退到 target。
			online = 0
		}
		timeline = append(timeline, map[string]any{
			"at": timelineTestAt(second), "target": float64(concurrency), "online": float64(online),
		})
	}
	return map[string]any{
		"load_stages":      []any{map[string]any{"name": "压测", "duration_sec": float64(durationSec), "concurrency": float64(concurrency)}},
		"runtime_timeline": timeline,
	}
}

func timelineTestHidden(point map[string]any) bool {
	hidden, _ := point["latencyPercentilesHidden"].(bool)
	return hidden
}

func TestHistoryControlTimelineRebucketsSparseAgentsIntoRegularWindows(t *testing.T) {
	local := historyParseControlTimelineCsvWithSummary(timelineTestCsv([]int{1, 2, 6, 7, 13, 21, 34, 47, 58}), 5, timelineTestSummary(4, 60))
	agentB := historyParseControlTimelineCsvWithSummary(timelineTestCsv([]int{0, 3, 8, 12, 19, 39, 52}), 5, timelineTestSummary(3, 60))
	agentC := historyParseControlTimelineCsvWithSummary(timelineTestCsv([]int{4, 9, 11, 17, 24, 44, 55}), 5, timelineTestSummary(3, 60))
	for name, tc := range map[string]struct {
		points []map[string]any
		want   float64
	}{
		"local":  {local, 4},
		"agentB": {agentB, 3},
		"agentC": {agentC, 3},
	} {
		if len(tc.points) != 12 {
			t.Fatalf("%s: expected 12 regular 5s windows, got %d", name, len(tc.points))
		}
		for index, point := range tc.points {
			if got := historyNum(point["concurrency"]); got != tc.want {
				t.Fatalf("%s window %d: concurrency=%v want %v (must not drop to 0 without samples)", name, index, got, tc.want)
			}
			if got, want := stringValue(point["at"]), timelineTestAt(index*5); got != want {
				t.Fatalf("%s window %d: at=%s want %s", name, index, got, want)
			}
		}
	}

	merged := historyMergeControlTrendSeries([][]map[string]any{local, agentB, agentC})
	if len(merged) != 12 {
		t.Fatalf("expected 12 merged windows, got %d", len(merged))
	}
	for index, point := range merged {
		if got := historyNum(point["concurrency"]); got != 10 {
			t.Fatalf("merged window %d: concurrency=%v want 10", index, got)
		}
		if got, want := stringValue(point["at"]), timelineTestAt(index*5); got != want {
			t.Fatalf("merged window %d: at=%s want %s", index, got, want)
		}
	}
	// 首个 5s 窗口：local 2 行 + agentB 2 行 + agentC 1 行，每行 8 样本 = 40，TPS 8。
	if got := historyNum(merged[0]["samples"]); got != 40 {
		t.Fatalf("first window samples=%v want 40", got)
	}
	if got := historyNum(merged[0]["tps"]); got != 8 {
		t.Fatalf("first window tps=%v want 8", got)
	}
	if timelineTestHidden(merged[0]) {
		t.Fatalf("first window with 40 successes must show percentiles")
	}
	// 25s 窗口三个 Agent 都没有样本：仍然保留为空桶，TPS=0、分位隐藏，但并发仍为 10。
	empty := merged[5]
	if got, want := stringValue(empty["at"]), timelineTestAt(25); got != want {
		t.Fatalf("empty window at=%s want %s", got, want)
	}
	if historyNum(empty["samples"]) != 0 || historyNum(empty["tps"]) != 0 {
		t.Fatalf("empty window must carry zero samples and zero tps, got samples=%v tps=%v", empty["samples"], empty["tps"])
	}
	if !timelineTestHidden(empty) {
		t.Fatalf("empty window must hide percentiles")
	}
	if got := historyNum(empty["concurrency"]); got != 10 {
		t.Fatalf("empty window concurrency=%v want 10", got)
	}
}

func TestHistoryMergeControlTrendHidesPercentilesByCombinedSuccess(t *testing.T) {
	point := func(at string, success float64, hidden bool, concurrency float64) map[string]any {
		return map[string]any{
			"at": at, "samples": success, "success": success, "fail": 0.0, "tps": success / 5,
			"avgMs": 20.0, "p95": 3000.0, "p99": 3100.0, "concurrency": concurrency, "latencyPercentilesHidden": hidden,
		}
	}
	agentA := []map[string]any{point(timelineTestAt(0), 6, true, 4), point(timelineTestAt(5), 0, true, 4)}
	agentB := []map[string]any{point(timelineTestAt(0), 6, true, 3), point(timelineTestAt(5), 0, true, 3)}
	merged := historyMergeControlTrendSeries([][]map[string]any{agentA, agentB})
	if len(merged) != 2 {
		t.Fatalf("expected 2 merged windows, got %d", len(merged))
	}
	if got := historyNum(merged[0]["success"]); got != 12 {
		t.Fatalf("combined success=%v want 12", got)
	}
	if timelineTestHidden(merged[0]) {
		t.Fatalf("12 combined successes must show percentiles even though each Agent was below 10")
	}
	if got := historyNum(merged[0]["p95"]); got != 3000 {
		t.Fatalf("p95=%v want 3000", got)
	}
	if got := historyNum(merged[0]["concurrency"]); got != 7 {
		t.Fatalf("concurrency=%v want 7", got)
	}
	if !timelineTestHidden(merged[1]) {
		t.Fatalf("window with zero successes must hide percentiles")
	}
}

func TestHistoryMergeControlTrendForwardFillsSparseAgentConcurrency(t *testing.T) {
	point := func(sec int, samples, concurrency float64) map[string]any {
		return map[string]any{
			"at": timelineTestAt(sec), "samples": samples, "success": samples, "fail": 0.0, "tps": samples / 5,
			"avgMs": 20.0, "p95": 30.0, "p99": 40.0, "concurrency": concurrency,
		}
	}
	// 稀疏 Agent 缺少 10s、15s 两个窗口：旧逻辑会把它的并发贡献记成 0。
	sparse := []map[string]any{point(0, 8, 4), point(5, 8, 4), point(20, 8, 4)}
	dense := []map[string]any{point(0, 9, 6), point(5, 9, 6), point(10, 9, 6), point(15, 9, 6), point(20, 9, 6)}
	merged := historyMergeControlTrendSeries([][]map[string]any{sparse, dense})
	wantSamples := []float64{17, 17, 9, 9, 17}
	if len(merged) != len(wantSamples) {
		t.Fatalf("expected %d merged windows, got %d", len(wantSamples), len(merged))
	}
	for index, point := range merged {
		if got := historyNum(point["concurrency"]); got != 10 {
			t.Fatalf("merged window %d: concurrency=%v want 10", index, got)
		}
		if got := historyNum(point["samples"]); got != wantSamples[index] {
			t.Fatalf("merged window %d: samples=%v want %v", index, got, wantSamples[index])
		}
	}
	if !timelineTestHidden(merged[2]) {
		t.Fatalf("window with only 9 successes must hide percentiles")
	}
}

func TestHistoryControlTimelineKeepsCoarseLoaderBuckets(t *testing.T) {
	csv := strings.Join([]string{
		"at,bucket_sec,phase,step,samples,success,fail,avg_ms,p95_ms,p99_ms,error_type,error_msg",
		fmt.Sprintf("%s,60,压测,,600,600,0,30.00,50.00,70.00,,", timelineTestAt(0)),
		fmt.Sprintf("%s,60,压测,,300,300,0,30.00,50.00,70.00,,", timelineTestAt(60)),
	}, "\n")
	points := historyParseControlTimelineCsv(csv, 5)
	if len(points) != 2 {
		t.Fatalf("60s rows cannot be split into 5s points, expected 2 points, got %d", len(points))
	}
	if got := historyNum(points[0]["tps"]); got != 10 {
		t.Fatalf("tps must be computed with the 60s row width, got %v", got)
	}
	if got, want := stringValue(points[1]["at"]), timelineTestAt(60); got != want {
		t.Fatalf("second point at=%s want %s", got, want)
	}
}
