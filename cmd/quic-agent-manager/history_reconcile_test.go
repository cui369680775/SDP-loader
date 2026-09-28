package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestReconcileHistoryMarksStaleEmptyRunInterrupted(t *testing.T) {
	now := time.Date(2026, 8, 19, 12, 0, 0, 0, time.UTC)
	records := []map[string]any{{
		"id": "run-empty", "status": "running",
		"startedAt": now.Add(-10 * time.Minute).Format(time.RFC3339Nano),
		"updatedAt": now.Add(-10 * time.Minute).Format(time.RFC3339Nano),
		"jobs":      []any{}, "businessJobs": []any{},
	}}

	server := &Server{}
	_, changed := server.reconcileHistoryRecords(records, now)
	if !changed {
		t.Fatal("stale empty history record was not changed")
	}
	if got := records[0]["status"]; got != "interrupted" {
		t.Fatalf("status = %v, want interrupted", got)
	}
	if records[0]["finishedAt"] == nil || records[0]["error"] == nil {
		t.Fatalf("interruption evidence was not persisted: %#v", records[0])
	}
}

func TestReconcileHistoryLeavesRecentEmptyRunRunning(t *testing.T) {
	now := time.Date(2026, 8, 19, 12, 0, 0, 0, time.UTC)
	records := []map[string]any{{
		"id": "run-new", "status": "running",
		"startedAt": now.Add(-30 * time.Second).Format(time.RFC3339Nano),
		"updatedAt": now.Add(-30 * time.Second).Format(time.RFC3339Nano),
		"jobs":      []any{},
	}}

	_, changed := (&Server{}).reconcileHistoryRecords(records, now)
	if changed || records[0]["status"] != "running" {
		t.Fatalf("recent task should remain running: changed=%v record=%#v", changed, records[0])
	}
}

func TestReconcileHistoryUsesAgentStatusAndFinishesJob(t *testing.T) {
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/business/business-1/status" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"done","finished_at":"2026-08-19T11:59:00Z","summary":{"total_requests":3}}`))
	}))
	defer remote.Close()

	now := time.Date(2026, 8, 19, 12, 0, 0, 0, time.UTC)
	records := []map[string]any{{
		"id": "run-business", "status": "running", "domain": "business",
		"startedAt": now.Add(-10 * time.Minute).Format(time.RFC3339Nano),
		"updatedAt": now.Add(-10 * time.Minute).Format(time.RFC3339Nano),
		"businessJobs": []any{map[string]any{
			"kind": "business", "agentId": "agent-1", "baseUrl": remote.URL,
			"label": "agent-1", "jobId": "business-1", "status": "running",
		}},
	}}
	server := &Server{agents: map[string]Agent{
		"agent-1": {ID: "agent-1", BaseURL: remote.URL},
	}}

	_, changed := server.reconcileHistoryRecords(records, now)
	if !changed {
		t.Fatal("terminal Agent status was not persisted")
	}
	job := records[0]["businessJobs"].([]any)[0].(map[string]any)
	if job["status"] != "done" || records[0]["status"] != "done" {
		t.Fatalf("unexpected terminal state: record=%#v job=%#v", records[0], job)
	}
	if job["summary"] == nil || job["finishedAt"] != "2026-08-19T11:59:00Z" {
		t.Fatalf("Agent terminal details were not copied: %#v", job)
	}
}

func TestReconcileHistoryMarksMissingOldJobInterrupted(t *testing.T) {
	remote := httptest.NewServer(http.HandlerFunc(http.NotFound))
	defer remote.Close()
	now := time.Date(2026, 8, 19, 12, 0, 0, 0, time.UTC)
	records := []map[string]any{{
		"id": "run-old", "status": "running", "domain": "control",
		"startedAt": now.Add(-30 * time.Minute).Format(time.RFC3339Nano),
		"updatedAt": now.Add(-30 * time.Minute).Format(time.RFC3339Nano),
		"jobs": []any{map[string]any{
			"agentId": "agent-1", "baseUrl": remote.URL, "label": "agent-1",
			"jobId": "run-1", "status": "running",
		}},
	}}
	server := &Server{agents: map[string]Agent{
		"agent-1": {ID: "agent-1", BaseURL: remote.URL},
	}}

	_, changed := server.reconcileHistoryRecords(records, now)
	if !changed || records[0]["status"] != "interrupted" {
		t.Fatalf("missing old job was not interrupted: changed=%v record=%#v", changed, records[0])
	}
	job := records[0]["jobs"].([]any)[0].(map[string]any)
	if job["status"] != "interrupted" {
		t.Fatalf("job status = %v, want interrupted", job["status"])
	}
}

func TestHandleHistoryListPersistsReconciledRecords(t *testing.T) {
	path := filepath.Join(t.TempDir(), "run-history.json")
	now := time.Now().UTC().Add(-10 * time.Minute)
	server := &Server{historyPath: path}
	if err := server.writeHistoryRecords([]map[string]any{{
		"id": "run-list", "status": "running",
		"startedAt": now.Format(time.RFC3339Nano), "updatedAt": now.Format(time.RFC3339Nano),
		"jobs": []any{},
	}}); err != nil {
		t.Fatal(err)
	}
	res := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/history/list", nil)
	server.handleHistoryList(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", res.Code, res.Body.String())
	}
	stored := server.readHistoryRecords()
	if stored[0]["status"] != "interrupted" {
		t.Fatalf("reconciled status was not persisted: %#v", stored[0])
	}
}

// The reconcile pass runs on a shallow slice copy of historyCache, so it must
// copy before writing. Mutating in place races writeHistoryRecords, which
// marshals that same cache under historyMu, and Go kills the process with an
// unrecoverable "concurrent map read and map write".
func TestReconcileHistoryDoesNotMutateSharedCacheInPlace(t *testing.T) {
	now := time.Date(2026, 8, 19, 12, 0, 0, 0, time.UTC)
	server := &Server{historyPath: filepath.Join(t.TempDir(), "run-history.json")}
	if err := server.writeHistoryRecords([]map[string]any{{
		"id": "run-shared", "status": "running",
		"startedAt": now.Format(time.RFC3339Nano), "updatedAt": now.Format(time.RFC3339Nano),
		"jobs": []any{}, "businessJobs": []any{},
	}}); err != nil {
		t.Fatal(err)
	}

	reconciled, changed := server.reconcileHistoryRecords(server.readHistoryRecords(), now.Add(10*time.Minute))
	if !changed {
		t.Fatal("stale record was not reconciled")
	}
	if got := reconciled[0]["status"]; got != "interrupted" {
		t.Fatalf("returned record status = %v, want interrupted", got)
	}
	if got := stringValue(server.historyCache[0]["status"]); got != "running" {
		t.Fatalf("history cache mutated in place: status = %v, want running until persisted", got)
	}
	if err := server.writeHistoryRecords(reconciled); err != nil {
		t.Fatal(err)
	}
	if got := stringValue(server.readHistoryRecords()[0]["status"]); got != "interrupted" {
		t.Fatalf("persisted status = %v, want interrupted", got)
	}
}

func TestCloneHistoryRecordIsDeepCopy(t *testing.T) {
	original := map[string]any{
		"id": "run-clone", "status": "running",
		"jobs": []any{map[string]any{"jobId": "job-1", "status": "running"}},
	}
	cloned := cloneHistoryRecord(original)
	cloned["status"] = "interrupted"
	cloned["jobs"].([]any)[0].(map[string]any)["status"] = "interrupted"

	if original["status"] != "running" {
		t.Fatalf("original status mutated: %v", original["status"])
	}
	if got := stringValue(original["jobs"].([]any)[0].(map[string]any)["status"]); got != "running" {
		t.Fatalf("nested job mutated: %v", got)
	}
}
