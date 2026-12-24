package main

import (
	"encoding/csv"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"quic-loader/internal/clientruntime"
)

func TestLoadMetricAccumulatorKeepsOnlyBoundedFailureEvidence(t *testing.T) {
	started := time.Now()
	metrics := newLoadMetricAccumulator(Config{}, started)
	for i := 0; i < 1000; i++ {
		metrics.add(StepMetric{
			At: started, Phase: "固定负载", Step: "login", Success: false,
			LatencyMs: 10, ErrorType: "timeout", ErrorMsg: "failed",
		})
	}
	snapshot := metrics.snapshot()
	if snapshot.all.Total != 1000 || snapshot.all.Groups["login"].Count != 1000 {
		t.Fatalf("unexpected aggregate counts: %+v", snapshot.all)
	}
	if got := len(snapshot.all.FailureSamples); got != clientruntime.DefaultFailureSampleLimit {
		t.Fatalf("failure samples = %d, want per-step limit %d", got, clientruntime.DefaultFailureSampleLimit)
	}
}

// 回归：一个步骤快速失败不能吃掉其他步骤的采样配额。
// 真实汇总里 accessPolicy 的业务错误在毫秒级落库，占满配额后
// authInfo 的 2160 次超时一条报文都没留下。
func TestLoadMetricAccumulatorKeepsSamplesForEveryStep(t *testing.T) {
	started := time.Now()
	metrics := newLoadMetricAccumulator(Config{FailureSampleLimit: 3}, started)
	for i := 0; i < 500; i++ {
		metrics.add(StepMetric{
			At: started, Step: "accessPolicy", Success: false,
			LatencyMs: 5, ErrorType: "biz_1112b0201", ErrorMsg: "business code",
		})
	}
	for i := 0; i < 500; i++ {
		metrics.add(StepMetric{
			At: started, Step: "authInfo", Success: false,
			LatencyMs: 10000, ErrorType: "timeout", ErrorMsg: "deadline exceeded",
		})
	}
	snapshot := metrics.snapshot()
	perStep := map[string]int{}
	for _, sample := range snapshot.all.FailureSamples {
		perStep[sample["step"].(string)]++
	}
	// limit=3 是总量，轮询后两步都有样本，不再是「一个步骤吃满」
	if perStep["accessPolicy"] == 0 || perStep["authInfo"] == 0 {
		t.Fatalf("per-step sampling starved a step: %+v", perStep)
	}
	if len(snapshot.all.FailureSamples) != 3 {
		t.Fatalf("total failure samples = %d, want 3", len(snapshot.all.FailureSamples))
	}
}

func TestStepTimelineWriterFlushesRowsOnClose(t *testing.T) {
	dir := t.TempDir()
	w, err := newStepTimelineWriter(dir, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.write(StepMetric{At: time.Unix(1, 0), Phase: "p", Step: "s", Success: true, LatencyMs: 5}); err != nil {
		t.Fatal(err)
	}
	if err := w.close(); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(filepath.Join(dir, "timeline.csv"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	rows, err := csv.NewReader(file).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 || rows[1][2] != "p" || rows[1][3] != "" || rows[1][4] != "1" || rows[1][5] != "1" || rows[1][7] != "5.00" {
		t.Fatalf("unexpected timeline rows: %#v", rows)
	}
	if rows[2][3] != "s" || rows[2][4] != "1" || rows[2][5] != "1" || rows[2][7] != "5.00" {
		t.Fatalf("unexpected per-step timeline row: %#v", rows[2])
	}
}

func TestStepTimelineWriterAggregatesRequestsIntoBuckets(t *testing.T) {
	dir := t.TempDir()
	w, err := newStepTimelineWriter(dir, 2*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 5; i++ {
		if err := w.write(StepMetric{
			At:        base.Add(time.Duration(i) * 100 * time.Millisecond),
			Phase:     "固定负载",
			Step:      "login",
			Success:   i < 4,
			LatencyMs: int64((i + 1) * 10),
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.close(); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(filepath.Join(dir, "timeline.csv"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	rows, err := csv.NewReader(file).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 {
		t.Fatalf("expected one aggregated bucket row plus one per-step row, got %#v", rows)
	}
	if rows[1][2] != "固定负载" || rows[1][3] != "" || rows[1][4] != "5" || rows[1][5] != "4" || rows[1][6] != "1" || rows[1][7] != "25.00" {
		t.Fatalf("unexpected aggregated row: %#v", rows[1])
	}
	if rows[2][3] != "login" || rows[2][4] != "5" || rows[2][5] != "4" || rows[2][7] != "25.00" {
		t.Fatalf("unexpected per-step row: %#v", rows[2])
	}
}

// 回归：同一时间桶里多个步骤必须拆出各自的行，整体行仍是全部步骤的混合口径，
// 否则趋势图只有混合曲线，平均被快步骤拉低而 P95/P99 被慢步骤顶高，看起来像统计错误。
func TestStepTimelineWriterSplitsStepsWithinBucket(t *testing.T) {
	dir := t.TempDir()
	w, err := newStepTimelineWriter(dir, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 9; i++ {
		if err := w.write(StepMetric{At: base.Add(time.Duration(i) * 100 * time.Millisecond), Step: "deviceList", Success: true, LatencyMs: 40}); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.write(StepMetric{At: base.Add(time.Second), Step: "accessPolicy", Success: true, LatencyMs: 3042}); err != nil {
		t.Fatal(err)
	}
	if err := w.write(StepMetric{At: base.Add(1100 * time.Millisecond), Step: "accessPolicy", Success: true, LatencyMs: 3042}); err != nil {
		t.Fatal(err)
	}
	if err := w.close(); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(filepath.Join(dir, "timeline.csv"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	rows, err := csv.NewReader(file).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 4 {
		t.Fatalf("expected header + overall + two step rows, got %#v", rows)
	}
	// 整体行：11 个样本，均值 (9*40+2*3042)/11 = 585.8，P95 落在慢步骤样本上
	if rows[1][3] != "" || rows[1][4] != "11" || rows[1][5] != "11" || rows[1][7] != "585.82" || rows[1][8] != "3042.00" {
		t.Fatalf("unexpected overall row: %#v", rows[1])
	}
	// 步骤行按名称排序：accessPolicy 在前，deviceList 在后
	if rows[2][3] != "accessPolicy" || rows[2][4] != "2" || rows[2][7] != "3042.00" || rows[2][8] != "3042.00" {
		t.Fatalf("unexpected accessPolicy row: %#v", rows[2])
	}
	if rows[3][3] != "deviceList" || rows[3][4] != "9" || rows[3][7] != "40.00" || rows[3][8] != "40.00" {
		t.Fatalf("unexpected deviceList row: %#v", rows[3])
	}
}

func TestLoadMetricAccumulatorNormalizesAndCapsErrorMessages(t *testing.T) {
	metrics := newLoadMetricAccumulator(Config{}, time.Now())
	now := time.Now()
	for i := 0; i < 500; i++ {
		metrics.add(StepMetric{
			At:        now,
			Step:      "login",
			Success:   false,
			LatencyMs: 5,
			ErrorType: "transport",
			ErrorMsg:  fmt.Sprintf("read tcp 10.0.0.1:%d->10.0.0.2:60001: i/o timeout", 40000+i),
		})
	}
	snap := metrics.snapshot()
	if len(snap.errorMessages) != 1 {
		t.Fatalf("dynamic ports should normalize to one key, got %#v", snap.errorMessages)
	}
	if len(snap.errorMessages) > maxErrorCounterKeys || len(snap.perStepErrorMsgs["login"]) > maxStepErrorKeys {
		t.Fatalf("error maps are not bounded: %d/%d", len(snap.errorMessages), len(snap.perStepErrorMsgs["login"]))
	}
	for i := 0; i < maxErrorCounterKeys+100; i++ {
		metrics.add(StepMetric{At: now, Step: "login", Success: false, ErrorType: fmt.Sprintf("type-%d", i), ErrorMsg: fmt.Sprintf("unique failure %d", i)})
	}
	snap = metrics.snapshot()
	if len(snap.errorMessages) > maxErrorCounterKeys || len(snap.perStepErrorMsgs["login"]) > maxStepErrorKeys {
		t.Fatalf("error maps exceeded caps: %d/%d", len(snap.errorMessages), len(snap.perStepErrorMsgs["login"]))
	}
}
