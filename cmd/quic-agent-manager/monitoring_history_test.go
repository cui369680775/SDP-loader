package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestPersistMonitoringTerminalSnapshotUpdatesMatchingHistory(t *testing.T) {
	server := &Server{historyPath: filepath.Join(t.TempDir(), "run-history.json")}
	if err := server.writeHistoryRecords([]map[string]any{{"id": "run-1", "status": "running"}}); err != nil {
		t.Fatal(err)
	}
	points := make([]any, 800)
	for i := range points {
		points[i] = map[string]any{"value": i}
	}
	body, err := json.Marshal(map[string]any{
		"monitor_run_id": "monitor-1", "test_run_id": "run-1", "state": "completed", "source": "prometheus",
		"coverage": map[string]any{"expected": 1, "reporting": 1},
		"series":   []any{map[string]any{"node_id": "node-1", "metric": "cpu", "points": points}},
	})
	if err != nil {
		t.Fatal(err)
	}
	server.persistMonitoringTerminalSnapshot("/api/monitor/runs/monitor-1/stop", body)
	records := server.readHistoryRecords()
	if len(records) != 1 {
		t.Fatalf("unexpected records: %#v", records)
	}
	monitoring, _ := records[0]["monitoring"].(map[string]any)
	if monitoring["monitorRunId"] != "monitor-1" || monitoring["state"] != "completed" {
		t.Fatalf("terminal monitoring summary not persisted: %#v", monitoring)
	}
	snapshot, _ := records[0]["monitoringSnapshot"].(map[string]any)
	series, _ := snapshot["series"].([]any)
	row, _ := series[0].(map[string]any)
	storedPoints, _ := row["points"].([]any)
	if len(storedPoints) != monitoringHistoryPointLimit {
		t.Fatalf("stored points = %d, want %d", len(storedPoints), monitoringHistoryPointLimit)
	}
}

func TestPersistMonitoringSnapshotIgnoresNonTerminalState(t *testing.T) {
	server := &Server{historyPath: filepath.Join(t.TempDir(), "run-history.json")}
	if err := server.writeHistoryRecords([]map[string]any{{"id": "run-1", "status": "running"}}); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]any{"monitor_run_id": "monitor-1", "test_run_id": "run-1", "state": "collecting"})
	server.persistMonitoringTerminalSnapshot("/api/monitor/runs/monitor-1/snapshot", body)
	if _, exists := server.readHistoryRecords()[0]["monitoring"]; exists {
		t.Fatal("non-terminal monitoring state must not overwrite history")
	}
}

func TestHistoryUpsertPreservesTerminalMonitoringSnapshot(t *testing.T) {
	server := &Server{historyPath: filepath.Join(t.TempDir(), "run-history.json")}
	if err := server.writeHistoryRecords([]map[string]any{{
		"id": "run-1", "status": "done",
		"monitoring":         map[string]any{"state": "completed"},
		"monitoringSnapshot": map[string]any{"monitor_run_id": "monitor-1", "state": "completed"},
	}}); err != nil {
		t.Fatal(err)
	}

	record := map[string]any{"id": "run-1", "status": "done", "rows": []any{map[string]any{"label": "overall"}}}
	body, _ := json.Marshal(record)
	req := httptest.NewRequest(http.MethodPost, "/api/history/upsert", strings.NewReader(string(body)))
	res := httptest.NewRecorder()
	server.handleHistoryUpsert(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("upsert status=%d body=%s", res.Code, res.Body.String())
	}
	records := server.readHistoryRecords()
	snapshot, ok := records[0]["monitoringSnapshot"].(map[string]any)
	if !ok || snapshot["monitor_run_id"] != "monitor-1" {
		t.Fatalf("terminal monitoring snapshot was overwritten: %#v", records[0])
	}
}

func TestCategrafStopByRunSelectsOnlyMatchingDeployments(t *testing.T) {
	server := &Server{categrafDeployments: map[string]categrafDeployment{
		"deployment-a": {ID: "deployment-a", MonitorRunID: "monitor-a", TargetID: "target-a", Status: "running"},
		"deployment-b": {ID: "deployment-b", MonitorRunID: "monitor-b", TargetID: "target-b", Status: "running"},
	}}
	req := httptest.NewRequest(http.MethodPost, "/api/monitor/categraf/stop-by-run", strings.NewReader(`{"monitor_run_id":"monitor-a"}`))
	recorder := httptest.NewRecorder()
	server.handleCategrafStopByRun(recorder, req)
	if recorder.Code != http.StatusOK {
		t.Fatalf("stop-by-run status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	var response struct {
		Deployments []categrafDeployment `json:"deployments"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response.Deployments) != 1 || response.Deployments[0].ID != "deployment-a" {
		t.Fatalf("unexpected deployments stopped: %+v", response.Deployments)
	}
}
