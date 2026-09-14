package main

import (
	"encoding/csv"
	"os"
	"path/filepath"
	"testing"
	"time"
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
	if got := len(snapshot.all.FailureSamples); got != 20 {
		t.Fatalf("failure samples = %d, want bounded limit 20", got)
	}
}

func TestStepTimelineWriterFlushesRowsOnClose(t *testing.T) {
	dir := t.TempDir()
	w, err := newStepTimelineWriter(dir)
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
	if len(rows) != 2 || rows[1][2] != "s" {
		t.Fatalf("unexpected timeline rows: %#v", rows)
	}
}
