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
	if len(rows) != 2 || rows[1][2] != "p" || rows[1][4] != "1" || rows[1][5] != "1" || rows[1][7] != "5.00" {
		t.Fatalf("unexpected timeline rows: %#v", rows)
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
	if len(rows) != 2 {
		t.Fatalf("expected one aggregated bucket row, got %#v", rows)
	}
	if rows[1][2] != "固定负载" || rows[1][4] != "5" || rows[1][5] != "4" || rows[1][6] != "1" || rows[1][7] != "25.00" {
		t.Fatalf("unexpected aggregated row: %#v", rows[1])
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
