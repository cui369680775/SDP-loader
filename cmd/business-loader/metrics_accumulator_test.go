package main

import (
	"encoding/csv"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBusinessMetricAccumulatorAggregatesWithoutRawMetrics(t *testing.T) {
	metrics := newBusinessMetricAccumulator()
	for i := 0; i < 1000; i++ {
		metrics.add(BusinessMetric{Scenario: "scenario", Interface: "api", Success: i%2 == 0, LatencyMs: 10, BytesSent: 2, BytesRecv: 3})
	}
	snapshot := metrics.snapshot()
	if snapshot.scenarioAll.Total != 1000 || snapshot.scenarioSuccess.Total != 500 {
		t.Fatalf("unexpected aggregate counts: all=%d success=%d", snapshot.scenarioAll.Total, snapshot.scenarioSuccess.Total)
	}
	if group := snapshot.interfaceAll.Groups["api"]; group.BytesSent != 2000 || group.BytesRecv != 3000 {
		t.Fatalf("unexpected byte totals: %+v", group)
	}
}

func TestBusinessTimelineWriterFlushesRowsOnClose(t *testing.T) {
	dir := t.TempDir()
	w, err := newBusinessTimelineWriter(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.write(BusinessMetric{At: time.Unix(1, 0), Scenario: "scenario", Interface: "api", Success: true, LatencyMs: 5}); err != nil {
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
	if len(rows) != 2 || rows[1][2] != "scenario" || rows[1][3] != "api" {
		t.Fatalf("unexpected timeline rows: %#v", rows)
	}
}
