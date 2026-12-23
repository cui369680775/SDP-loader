package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func archiveTestSummary(total, rps float64) map[string]any {
	return map[string]any{
		"total_steps": total, "successful_steps": total - 1, "failed_steps": 1.0,
		"overall_rps": rps, "overall_avg_ms": 100.0, "overall_p95_ms": 200.0, "overall_p99_ms": 300.0,
		"elapsed_sec": 60.0,
		"steps": map[string]any{
			"login": map[string]any{
				"count": total, "success": total - 1, "fail": 1.0, "rps": rps,
				"avg_ms": 100.0, "p95_ms": 200.0, "p99_ms": 300.0,
			},
		},
		"load_stages":     []any{},
		"failure_samples": []any{},
	}
}

func archiveTestTimeline() string {
	return strings.Join([]string{
		"at,bucket_sec,phase,step,samples,success,fail,avg_ms,p95_ms,p99_ms,error_type,error_msg",
		"2026-12-18T06:44:00Z,60,统一调度,,100,99,1,100.00,200.00,300.00,,",
		"2026-12-18T06:45:00Z,60,统一调度,,200,200,0,110.00,210.00,310.00,,",
	}, "\n") + "\n"
}

func archiveTestRecord(id string) map[string]any {
	now := time.Now().UTC()
	return map[string]any{
		"id": id, "name": "完整登录链路（含登出）", "status": "running", "domain": "control",
		"startedAt": now.Add(-2 * time.Hour).Format(time.RFC3339Nano),
		"updatedAt": now.Add(-30 * time.Second).Format(time.RFC3339Nano),
		"mode":      "remote", "scenarioIds": []any{"full"}, "scenarioNames": []any{"完整登录链路（含登出）"},
		"run": map[string]any{"remotePullSec": 5.0},
		"jobs": []any{map[string]any{
			"agentId": LocalAgentID, "baseUrl": "", "jobId": "req-1",
			"status": "running", "concurrency": 7.0,
		}},
		"rows": []any{}, "trend": []any{},
	}
}

func TestHistoryMergeSummariesAndRows(t *testing.T) {
	merged := historyMergeSummaries([]map[string]any{
		archiveTestSummary(100, 10),
		archiveTestSummary(200, 20),
	})
	if historyNum(merged["total_steps"]) != 300 {
		t.Fatalf("total_steps = %v, want 300", merged["total_steps"])
	}
	if historyNum(merged["overall_rps"]) != 30 {
		t.Fatalf("overall_rps = %v, want 30", merged["overall_rps"])
	}
	if historyNum(merged["overall_avg_ms"]) != 100 {
		rows := historyParseSummaryRows(merged)
		t.Fatalf("overall_avg_ms = %v, want 100; steps=%#v rows=%#v", merged["overall_avg_ms"], merged["steps"], rows)
	}
	rows := historyParseSummaryRows(merged)
	if len(rows) != 2 || stringValue(rows[0]["label"]) != "overall" {
		t.Fatalf("unexpected rows: %#v", rows)
	}
	overall := rows[0]
	if historyNum(overall["samples"]) != 300 || historyNum(overall["fail"]) != 2 {
		t.Fatalf("overall row = %#v", overall)
	}
	if historyNum(overall["tps"]) != 30 {
		t.Fatalf("overall tps = %v, want 30", overall["tps"])
	}
}

func TestHistoryArchiveRunningRecordWithoutBrowser(t *testing.T) {
	var polls int32
	doneSummary := archiveTestSummary(300, 30)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/run/req-1/status":
			if atomic.AddInt32(&polls, 1) == 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"job_id": "req-1", "status": "running",
					"started_at": "2026-12-18T06:44:29Z", "summary": archiveTestSummary(150, 15),
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"job_id": "req-1", "status": "done",
				"started_at": "2026-12-18T06:44:29Z", "finished_at": "2026-12-20T14:44:30.838+08:00",
				"summary": doneSummary,
			})
		case "/api/run/req-1/file":
			_ = json.NewEncoder(w).Encode(map[string]any{"content": archiveTestTimeline()})
		default:
			http.NotFound(w, r)
		}
	}))
	defer agent.Close()

	path := filepath.Join(t.TempDir(), "run-history.json")
	server := &Server{historyPath: path, localAgentURL: agent.URL}
	record := archiveTestRecord("run-archive-1")
	record["jobs"].([]any)[0].(map[string]any)["baseUrl"] = agent.URL
	if err := server.writeHistoryRecords([]map[string]any{record}); err != nil {
		t.Fatal(err)
	}

	// First tick: still running, but the live summary is archived server-side.
	server.archiveHistoryOnce()
	stored := server.readHistoryRecords()[0]
	if stored["status"] != "running" {
		t.Fatalf("status after live tick = %v, want running", stored["status"])
	}
	job := stored["jobs"].([]any)[0].(map[string]any)
	if historyNum(historyMap(job["summary"])["total_steps"]) != 150 {
		t.Fatalf("live summary not archived: %#v", job["summary"])
	}

	// Second tick: the Agent reports done and the Manager builds the report.
	server.archiveHistoryOnce()
	stored = server.readHistoryRecords()[0]
	if stored["status"] != "done" {
		t.Fatalf("status = %v, want done", stored["status"])
	}
	if stored["error"] != nil {
		t.Fatalf("unexpected error: %v", stored["error"])
	}
	if stringValue(stored["finishedAt"]) != "2026-12-20T14:44:30.838+08:00" {
		t.Fatalf("finishedAt = %v", stored["finishedAt"])
	}
	rows := historySlice(stored["rows"])
	if len(rows) != 2 {
		t.Fatalf("rows len = %d, want 2: %#v", len(rows), rows)
	}
	overall := historyMap(rows[0])
	if historyNum(overall["samples"]) != 300 || historyNum(overall["tps"]) != 30 {
		t.Fatalf("overall row = %#v", overall)
	}
	trend := historySlice(stored["trend"])
	if len(trend) != 2 {
		t.Fatalf("trend len = %d, want 2: %#v", len(trend), trend)
	}
	if stringValue(stored["resultStale"]) == "true" {
		t.Fatalf("resultStale should be cleared: %#v", stored)
	}
}

func TestHistoryArchiveStopsMonitoringAndMergesSnapshot(t *testing.T) {
	var stopped int32
	doneSummary := archiveTestSummary(300, 30)
	runID := "monitor-archive-1"
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		snapshotState := "collecting"
		if atomic.LoadInt32(&stopped) == 1 {
			snapshotState = "completed"
		}
		snapshot := map[string]any{
			"monitor_run_id": runID, "test_run_id": "run-archive-2", "state": snapshotState,
			"source": "categraf", "interval_sec": 10.0,
			"started_at": "2026-12-18T06:44:27Z", "last_sample_at": "2026-12-18T06:45:00Z",
			"coverage": map[string]any{"expected": 1.0, "reporting": 1.0},
			"nodes":    []any{map[string]any{"node_id": "n1", "source": "categraf", "display_name": "node-1"}},
			"series": []any{map[string]any{
				"node_id": "n1", "metric": "cpu_usage_pct", "unit": "percent",
				"points": []any{map[string]any{"at": "2026-12-18T06:45:00Z", "value": 42.0}},
			}},
			"gaps": []any{}, "alerts": []any{},
		}
		switch {
		case r.URL.Path == "/api/run/req-1/status":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"job_id": "req-1", "status": "done", "finished_at": "2026-12-20T14:44:30Z", "summary": doneSummary,
			})
		case r.URL.Path == "/api/run/req-1/file":
			_ = json.NewEncoder(w).Encode(map[string]any{"content": archiveTestTimeline()})
		case r.URL.Path == "/api/monitor/runs":
			_ = json.NewEncoder(w).Encode(map[string]any{"runs": []any{snapshot}})
		case r.URL.Path == "/api/monitor/runs/"+runID+"/snapshot":
			_ = json.NewEncoder(w).Encode(snapshot)
		case r.URL.Path == "/api/monitor/runs/"+runID+"/stop":
			atomic.StoreInt32(&stopped, 1)
			_ = json.NewEncoder(w).Encode(snapshot)
		default:
			http.NotFound(w, r)
		}
	}))
	defer agent.Close()

	path := filepath.Join(t.TempDir(), "run-history.json")
	server := &Server{historyPath: path, localAgentURL: agent.URL}
	record := archiveTestRecord("run-archive-2")
	record["jobs"].([]any)[0].(map[string]any)["baseUrl"] = agent.URL
	initialSnapshot := map[string]any{
		"monitor_run_id": runID, "test_run_id": "run-archive-2", "state": "collecting",
		"source": "categraf", "interval_sec": 10.0, "started_at": "2026-12-18T06:44:27Z",
		"last_sample_at": "2026-12-18T06:44:00Z",
		"coverage":       map[string]any{"expected": 1.0, "reporting": 1.0},
		"nodes":          []any{map[string]any{"node_id": "n1", "source": "categraf", "display_name": "node-1"}},
		"series": []any{map[string]any{
			"node_id": "n1", "metric": "cpu_usage_pct", "unit": "percent",
			"points": []any{map[string]any{"at": "2026-12-18T06:44:00Z", "value": 40.0}},
		}},
		"gaps": []any{}, "alerts": []any{},
	}
	record["monitoringSnapshot"] = initialSnapshot
	record["monitoring"] = map[string]any{
		"monitorRunId": runID, "source": "categraf", "state": "collecting",
		"coverage": map[string]any{"expected": 1.0, "reporting": 1.0},
		"lastSampleAt": "2026-12-18T06:44:00Z", "gaps": []any{}, "alerts": []any{},
	}
	if err := server.writeHistoryRecords([]map[string]any{record}); err != nil {
		t.Fatal(err)
	}

	server.archiveHistoryOnce()
	if atomic.LoadInt32(&stopped) != 1 {
		t.Fatal("monitoring run was not stopped after the workload finished")
	}
	stored := server.readHistoryRecords()[0]
	monitoring := historyMap(stored["monitoring"])
	if stringValue(monitoring["state"]) != "completed" {
		t.Fatalf("monitoring state = %v, want completed", monitoring["state"])
	}
	snapshot := historyMap(stored["monitoringSnapshot"])
	if stringValue(snapshot["state"]) != "completed" {
		t.Fatalf("snapshot state = %v, want completed", snapshot["state"])
	}
	series := historySlice(snapshot["series"])
	if len(series) != 1 {
		t.Fatalf("series len = %d, want 1", len(series))
	}
	points := historySlice(historyMap(series[0])["points"])
	if len(points) != 2 {
		t.Fatalf("points len = %d, want old+new merged (2): %#v", len(points), points)
	}
}

func TestHistoryArchiveMarksGoneMonitoringPartial(t *testing.T) {
	doneSummary := archiveTestSummary(100, 10)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/run/req-1/status":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"job_id": "req-1", "status": "done", "finished_at": "2026-12-20T14:44:30Z", "summary": doneSummary,
			})
		case "/api/run/req-1/file":
			_ = json.NewEncoder(w).Encode(map[string]any{"content": archiveTestTimeline()})
		case "/api/monitor/runs":
			_ = json.NewEncoder(w).Encode(map[string]any{"runs": []any{}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer agent.Close()

	path := filepath.Join(t.TempDir(), "run-history.json")
	server := &Server{historyPath: path, localAgentURL: agent.URL}
	record := archiveTestRecord("run-archive-3")
	record["jobs"].([]any)[0].(map[string]any)["baseUrl"] = agent.URL
	record["monitoringSnapshot"] = map[string]any{
		"monitor_run_id": "monitor-gone", "state": "collecting",
		"source": "categraf", "started_at": "2026-12-18T06:44:27Z",
		"coverage": map[string]any{"expected": 1.0, "reporting": 0.0},
		"nodes":    []any{}, "series": []any{}, "gaps": []any{}, "alerts": []any{},
	}
	record["monitoring"] = map[string]any{
		"monitorRunId": "monitor-gone", "source": "categraf", "state": "collecting",
		"coverage": map[string]any{"expected": 1.0, "reporting": 0.0}, "gaps": []any{}, "alerts": []any{},
	}
	if err := server.writeHistoryRecords([]map[string]any{record}); err != nil {
		t.Fatal(err)
	}
	server.archiveHistoryOnce()
	stored := server.readHistoryRecords()[0]
	if stringValue(historyMap(stored["monitoring"])["state"]) != "partial" {
		t.Fatalf("monitoring state = %v, want partial", historyMap(stored["monitoring"])["state"])
	}
	if stringValue(stored["status"]) != "done" {
		t.Fatalf("status = %v, want done", stored["status"])
	}
}

func TestPersistArchivedHistorySkipsConcurrentUpdate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "run-history.json")
	server := &Server{historyPath: path}
	record := archiveTestRecord("run-concurrent")
	if err := server.writeHistoryRecords([]map[string]any{record}); err != nil {
		t.Fatal(err)
	}
	oldUpdatedAt := stringValue(record["updatedAt"])
	// Another writer (the browser) updates the record after the archiver read it.
	if err := server.writeHistoryRecords([]map[string]any{map[string]any{
		"id": "run-concurrent", "status": "done", "updatedAt": "2026-12-21T10:00:00Z", "marker": "browser",
	}}); err != nil {
		t.Fatal(err)
	}
	archived := map[string]any{"id": "run-concurrent", "status": "running", "updatedAt": "2026-12-21T09:59:00Z"}
	if server.persistArchivedHistoryRecord("run-concurrent", oldUpdatedAt, archived) {
		t.Fatal("archiver overwrote a record updated concurrently")
	}
	stored := server.readHistoryRecords()[0]
	if stored["marker"] != "browser" || stored["status"] != "done" {
		t.Fatalf("concurrent update was clobbered: %#v", stored)
	}
}

func TestHandleHistoryUpsertPreservesUsableResultAgainstDegradedClient(t *testing.T) {
	path := filepath.Join(t.TempDir(), "run-history.json")
	server := &Server{historyPath: path}
	fullSummary := archiveTestSummary(300, 30)
	fullSummary["load_stages"] = []any{map[string]any{"name": "固定负载", "duration_sec": 172800.0, "concurrency": 20.0, "total_steps": 300.0}}
	fullSummary["per_step_errors"] = map[string]any{"login": map[string]any{"timeout": 2.0}}
	fullSummary["failure_samples"] = []any{map[string]any{"step": "login", "error_msg": "timeout"}}
	existing := archiveTestRecord("run-preserve")
	existing["status"] = "done"
	existing["finishedAt"] = "2026-12-20T14:44:30Z"
	existing["rows"] = []any{map[string]any{"key": "overall", "label": "overall", "samples": 300.0}}
	existing["trend"] = []any{
		map[string]any{"at": "2026-12-18T06:44:00.000Z", "samples": 100.0},
		map[string]any{"at": "2026-12-20T06:44:00.000Z", "samples": 100.0},
	}
	existing["summary"] = fullSummary
	existing["jobs"].([]any)[0].(map[string]any)["summary"] = fullSummary
	existing["monitoringSnapshot"] = map[string]any{
		"monitor_run_id": "monitor-1", "state": "completed", "last_sample_at": "2026-12-20T14:44:30+08:00",
		"coverage": map[string]any{"expected": 3.0, "reporting": 3.0}, "nodes": []any{}, "series": []any{}, "gaps": []any{}, "alerts": []any{},
	}
	existing["monitoring"] = map[string]any{
		"monitorRunId": "monitor-1", "state": "completed", "lastSampleAt": "2026-12-20T14:44:30+08:00",
	}
	if err := server.writeHistoryRecords([]map[string]any{existing}); err != nil {
		t.Fatal(err)
	}

	degraded := cloneHistoryRecord(existing)
	degraded["summary"] = map[string]any{"truncated": true, "bytes": 142000.0, "note": "large payload kept in task output directory"}
	degraded["jobs"].([]any)[0].(map[string]any)["summary"] = map[string]any{"truncated": true, "bytes": 420000.0}
	degraded["rows"] = []any{}
	degraded["trend"] = []any{map[string]any{"at": "2026-12-18T06:44:00.000Z", "samples": 100.0}}
	degraded["monitoringSnapshot"] = map[string]any{
		"monitor_run_id": "monitor-1", "state": "collecting", "last_sample_at": "2026-12-18T22:20:02+08:00",
		"coverage": map[string]any{"expected": 3.0, "reporting": 3.0}, "nodes": []any{}, "series": []any{}, "gaps": []any{}, "alerts": []any{},
	}
	degraded["monitoring"] = map[string]any{
		"monitorRunId": "monitor-1", "state": "collecting", "lastSampleAt": "2026-12-18T22:20:02+08:00",
	}
	body, err := json.Marshal(degraded)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/history/upsert", bytes.NewReader(body))
	res := httptest.NewRecorder()
	server.handleHistoryUpsert(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("upsert status=%d body=%s", res.Code, res.Body.String())
	}
	stored := server.readHistoryRecords()[0]
	summary := historyMap(stored["summary"])
	if len(historySlice(summary["load_stages"])) != 1 || len(historyMap(summary["per_step_errors"])) != 1 || len(historySlice(summary["failure_samples"])) != 1 {
		t.Fatalf("usable summary was clobbered by a stub: %#v", stored["summary"])
	}
	jobSummary := historyMap(historyMap(historySlice(stored["jobs"])[0])["summary"])
	if historyNum(jobSummary["total_steps"]) != 300 {
		t.Fatalf("usable job summary was clobbered by a stub: %#v", jobSummary)
	}
	if len(historySlice(stored["rows"])) == 0 {
		t.Fatal("rows were erased by an empty client payload")
	}
	if historyTimeSpanSeconds(stored["trend"]) < 47*3600 {
		t.Fatalf("full trend was replaced by a shorter client trend: %#v", stored["trend"])
	}
	if stringValue(historyMap(stored["monitoringSnapshot"])["state"]) != "completed" {
		t.Fatalf("terminal monitoring snapshot was replaced by collecting data: %#v", stored["monitoringSnapshot"])
	}
}

func TestPersistMonitoringTerminalSnapshotMergesAgentsInsteadOfReplacing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "run-history.json")
	server := &Server{historyPath: path}
	record := archiveTestRecord("run-monitor-merge")
	record["status"] = "done"
	record["monitoringSnapshot"] = map[string]any{
		"monitor_run_id": "monitor-1", "test_run_id": "run-monitor-merge", "state": "collecting",
		"source": "categraf", "interval_sec": 10.0, "started_at": "2026-12-18T06:44:27Z",
		"last_sample_at": "2026-12-18T07:00:00Z",
		"coverage":       map[string]any{"expected": 2.0, "reporting": 2.0},
		"nodes": []any{
			map[string]any{"node_id": "n1", "source": "categraf"},
			map[string]any{"node_id": "n2", "source": "categraf"},
		},
		"series": []any{
			map[string]any{"node_id": "n1", "metric": "cpu_usage_pct", "unit": "percent", "points": []any{map[string]any{"at": "2026-12-18T07:00:00Z", "value": 10.0}}},
			map[string]any{"node_id": "n2", "metric": "cpu_usage_pct", "unit": "percent", "points": []any{map[string]any{"at": "2026-12-18T07:00:00Z", "value": 20.0}}},
		},
		"gaps": []any{}, "alerts": []any{},
	}
	if err := server.writeHistoryRecords([]map[string]any{record}); err != nil {
		t.Fatal(err)
	}
	agentSnapshot := map[string]any{
		"monitor_run_id": "monitor-1", "test_run_id": "run-monitor-merge", "state": "completed",
		"source": "categraf", "interval_sec": 10.0, "started_at": "2026-12-18T06:44:27Z",
		"finished_at": "2026-12-20T06:44:31Z", "last_sample_at": "2026-12-20T06:44:30Z",
		"coverage": map[string]any{"expected": 1.0, "reporting": 1.0},
		"nodes":    []any{map[string]any{"node_id": "n1", "source": "categraf"}},
		"series": []any{
			map[string]any{"node_id": "n1", "metric": "cpu_usage_pct", "unit": "percent", "points": []any{map[string]any{"at": "2026-12-20T06:44:30Z", "value": 12.0}}},
		},
		"gaps": []any{}, "alerts": []any{},
	}
	body, _ := json.Marshal(agentSnapshot)
	server.persistMonitoringTerminalSnapshot("/api/monitor/runs/monitor-1/stop", body)
	stored := server.readHistoryRecords()[0]
	snapshot := historyMap(stored["monitoringSnapshot"])
	if stringValue(snapshot["state"]) != "completed" {
		t.Fatalf("state = %v, want completed", snapshot["state"])
	}
	if len(historySlice(snapshot["nodes"])) != 2 || len(historySlice(snapshot["series"])) != 2 {
		t.Fatalf("other agent's monitoring data was dropped: nodes=%d series=%d", len(historySlice(snapshot["nodes"])), len(historySlice(snapshot["series"])))
	}
	coverage := historyMap(snapshot["coverage"])
	if historyNum(coverage["expected"]) != 2 || historyNum(coverage["reporting"]) != 2 {
		t.Fatalf("coverage = %#v, want 2/2", coverage)
	}
	for _, raw := range historySlice(snapshot["series"]) {
		item := historyMap(raw)
		if stringValue(item["node_id"]) == "n1" && len(historySlice(item["points"])) != 2 {
			t.Fatalf("n1 points were not merged: %#v", item["points"])
		}
	}
}

func TestPreserveUsableHistoryResultKeepsHigherResolutionTrend(t *testing.T) {
	buildTrend := func(count int) []any {
		items := make([]any, 0, count)
		start := time.Date(2026, 12, 18, 6, 44, 0, 0, time.UTC)
		for i := 0; i < count; i++ {
			at := start.Add(time.Duration(i) * 48 * time.Hour / time.Duration(count-1))
			items = append(items, map[string]any{"at": at.Format(time.RFC3339Nano), "tps": 80.0})
		}
		return items
	}
	existing := map[string]any{"trend": buildTrend(1200)}
	incoming := map[string]any{"trend": buildTrend(300)}
	preserveUsableHistoryResult(existing, incoming)
	if len(historySlice(incoming["trend"])) != 1200 {
		t.Fatalf("trend points = %d, want the 1200-point server trend to win", len(historySlice(incoming["trend"])))
	}
}
