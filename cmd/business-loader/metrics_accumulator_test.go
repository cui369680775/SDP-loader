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
	w, err := newBusinessTimelineWriter(dir, time.Hour)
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
	if len(rows) != 2 || rows[1][2] != "scenario" || rows[1][3] != "api" || rows[1][4] != "1" || rows[1][7] != "5.00" {
		t.Fatalf("unexpected timeline rows: %#v", rows)
	}
}

func TestBusinessTimelineWriterAggregatesRequestsIntoBuckets(t *testing.T) {
	dir := t.TempDir()
	w, err := newBusinessTimelineWriter(dir, 2*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now()
	for i := 0; i < 4; i++ {
		if err := w.write(BusinessMetric{
			At:        base.Add(time.Duration(i) * 50 * time.Millisecond),
			Scenario:  "scenario",
			Interface: "api",
			Success:   i < 3,
			LatencyMs: int64((i + 1) * 10),
			BytesSent: 2,
			BytesRecv: 3,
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
	row := rows[1]
	if row[2] != "scenario" || row[3] != "api" || row[4] != "4" || row[5] != "3" || row[6] != "1" || row[10] != "8" || row[11] != "12" {
		t.Fatalf("unexpected aggregated business timeline row: %#v", row)
	}
}
