package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func runHandlerServer(t *testing.T) *Server {
	t.Helper()
	server := newRunAPIServer(t)
	server.runs = NewRunStore(server.localWorkDir)
	return server
}

func runSpecJSON(t *testing.T, environment string) json.RawMessage {
	t.Helper()
	spec := `{
  "apiVersion": "sdp-perf/v1",
  "kind": "TestRun",
  "metadata": {"name": "handler-run"},
  "spec": {
    "environmentRef": "` + environment + `",
    "specialty": "max_online_users",
    "execution": {"strictContract": true},
    "workload": {"template": "online_users", "targetOnlineUsers": 450, "rampUpSec": 60, "holdSec": 120}
  }
}`
	return json.RawMessage(spec)
}

func TestRunCreatePlansAndIsIdempotent(t *testing.T) {
	server := runHandlerServer(t)
	body := map[string]any{
		"spec":        runSpecJSON(t, "103"),
		"actor":       "alice",
		"environment": "103",
		"agents":      []map[string]any{{"id": "a1", "host": "10.19.240.28", "weight": 1}},
	}
	first := postJSON(t, server.handleRunCreate, body)
	if first.Code != http.StatusOK {
		t.Fatalf("create status = %d body=%s", first.Code, first.Body.String())
	}
	var created struct {
		Run       Run  `json:"run"`
		Duplicate bool `json:"duplicate"`
	}
	if err := json.Unmarshal(first.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Run.State != RunPlanned {
		t.Fatalf("state = %s, want planned", created.Run.State)
	}
	if created.Run.Plan.Target != 450 || created.Run.Environment != "103" {
		t.Fatalf("unexpected plan: %+v", created.Run.Plan)
	}

	// The same spec must resolve to the same run, not start a second load.
	second := postJSON(t, server.handleRunCreate, body)
	if second.Code != http.StatusOK {
		t.Fatalf("replay status = %d body=%s", second.Code, second.Body.String())
	}
	var replayed struct {
		Run       Run  `json:"run"`
		Duplicate bool `json:"duplicate"`
	}
	if err := json.Unmarshal(second.Body.Bytes(), &replayed); err != nil {
		t.Fatal(err)
	}
	if !replayed.Duplicate {
		t.Fatal("replay was not flagged as a duplicate")
	}
	if replayed.Run.ID != created.Run.ID {
		t.Fatalf("replay created a new run: %s vs %s", replayed.Run.ID, created.Run.ID)
	}
}

func TestRunCreateRejectsMissingSpec(t *testing.T) {
	server := runHandlerServer(t)
	recorder := postJSON(t, server.handleRunCreate, map[string]any{"environment": "103"})
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}
}

func TestRunCreateRejectsNoAvailableAgent(t *testing.T) {
	server := runHandlerServer(t)
	recorder := postJSON(t, server.handleRunCreate, map[string]any{
		"spec":        runSpecJSON(t, "103"),
		"environment": "103",
	})
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", recorder.Code)
	}
}

func TestRunStatusListsAndFilters(t *testing.T) {
	server := runHandlerServer(t)
	if _, err := server.runs.Create(Run{ID: "run-a", Environment: "103", Specialty: "max_online_users"}); err != nil {
		t.Fatal(err)
	}
	if _, err := server.runs.Create(Run{ID: "run-b", Environment: "104", Specialty: "max_online_users"}); err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	server.handleRunStatus(recorder, httptest.NewRequest(http.MethodGet, "/api/runs/status?environment=103", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d", recorder.Code)
	}
	var payload struct {
		Runs []Run `json:"runs"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Runs) != 1 || payload.Runs[0].ID != "run-a" {
		t.Fatalf("filtered runs = %+v", payload.Runs)
	}
}

func TestRunStatusReportsDirty(t *testing.T) {
	server := runHandlerServer(t)
	if _, err := server.runs.Create(Run{ID: "run-a", Environment: "103"}); err != nil {
		t.Fatal(err)
	}
	if _, err := server.runs.Update("run-a", func(run *Run) error {
		run.State = RunStopped
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	server.handleRunStatus(recorder, httptest.NewRequest(http.MethodGet, "/api/runs/status?run_id=run-a", nil))
	var payload struct {
		Dirty bool `json:"dirty"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !payload.Dirty {
		t.Fatal("an unfinalized stopped run must be dirty")
	}
}

func TestRunStopRequiresReason(t *testing.T) {
	server := runHandlerServer(t)
	if _, err := server.runs.Create(Run{ID: "run-a", Environment: "103"}); err != nil {
		t.Fatal(err)
	}
	recorder := postJSON(t, server.handleRunStop, map[string]any{"run_id": "run-a"})
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "reason") {
		t.Fatalf("error should explain the missing reason: %s", recorder.Body.String())
	}
}

func TestRunFinalizeRefusesLiveRun(t *testing.T) {
	server := runHandlerServer(t)
	if _, err := server.runs.Create(Run{ID: "run-a", Environment: "103"}); err != nil {
		t.Fatal(err)
	}
	recorder := postJSON(t, server.handleRunFinalize, map[string]any{"run_id": "run-a"})
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "stop it before finalizing") {
		t.Fatalf("unexpected message: %s", recorder.Body.String())
	}
}

func TestResolveRunAgentsHonoursExplicitWeights(t *testing.T) {
	server := runHandlerServer(t)
	agents := server.resolveRunAgents([]runAgentInput{
		{ID: "a1", Host: "h1", Weight: 2},
		{ID: "a2", Host: "h2", Weight: 0},
	})
	if len(agents) != 2 {
		t.Fatalf("want 2 agents, got %d", len(agents))
	}
	if agents[0].Weight != 2 || agents[1].Weight != 1 {
		t.Fatalf("weights = %v/%v, want 2/1", agents[0].Weight, agents[1].Weight)
	}
}

func TestResolveRunAgentsSkipsOfflineAgents(t *testing.T) {
	server := runHandlerServer(t)
	server.agents["a1"] = Agent{ID: "a1", Host: "h1", Status: "offline", NamespaceMode: true}
	server.agents["a2"] = Agent{ID: "a2", Host: "h2", Status: "online", NamespaceMode: true}
	agents := server.resolveRunAgents(nil)
	if len(agents) != 1 || agents[0].ID != "a2" {
		t.Fatalf("agents = %+v", agents)
	}
}

func TestResolveRunAgentsExcludesSystemUnderTest(t *testing.T) {
	server := runHandlerServer(t)
	// The three measured devices are registered with the Manager for metrics,
	// but they must never generate the load that measures them.
	server.agents["dev103"] = Agent{ID: "dev103", Host: "10.19.174.103", Status: "online", NamespaceMode: true}
	server.agents["dev104"] = Agent{ID: "dev104", Host: "10.19.174.104", Status: "online", NamespaceMode: true}
	server.agents["dev27"] = Agent{ID: "dev27", Host: "10.19.214.27", Status: "online", NamespaceMode: true}
	server.agents["load28"] = Agent{ID: "load28", Host: "10.19.240.28", Status: "online", NamespaceMode: true}
	server.agents["load29"] = Agent{ID: "load29", Host: "10.19.240.29", Status: "online", NamespaceMode: true}
	server.agents["load30"] = Agent{ID: "load30", Host: "10.19.240.30", Status: "online", NamespaceMode: true}

	agents := server.resolveRunAgents(nil)
	if len(agents) != 3 {
		t.Fatalf("want only the 3 load agents, got %d: %+v", len(agents), agents)
	}
	for _, agent := range agents {
		if isSystemUnderTest(agent.Host) {
			t.Fatalf("system under test included as load generator: %s", agent.Host)
		}
	}
}

func TestIsSystemUnderTestMatchesContractHosts(t *testing.T) {
	for _, host := range []string{"10.19.174.103", "10.19.174.104", "10.19.214.27"} {
		if !isSystemUnderTest(host) {
			t.Fatalf("%s not recognised as a system under test", host)
		}
	}
	for _, host := range []string{"10.19.240.28", "10.19.240.29", "10.19.240.30", "127.0.0.1"} {
		if isSystemUnderTest(host) {
			t.Fatalf("%s wrongly treated as a system under test", host)
		}
	}
}

func TestRunStatusUnknownRunReturns404(t *testing.T) {
	server := runHandlerServer(t)
	recorder := httptest.NewRecorder()
	server.handleRunStatus(recorder, httptest.NewRequest(http.MethodGet, "/api/runs/status?run_id=missing", nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", recorder.Code)
	}
}
