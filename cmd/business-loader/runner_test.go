package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"quic-loader/internal/loadplan"
)

func TestRunBusinessLoadSequenceExtractsAndUsesBusinessVariables(t *testing.T) {
	var sawToken bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login":
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"token": "biz-token"}})
		case "/business":
			if r.Header.Get("Authorization") == "Bearer biz-token" {
				sawToken = true
			}
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	scenarios := BusinessScenarioFile{
		Interfaces: []BusinessInterface{
			{
				ID:     "login",
				Name:   "Login",
				Kind:   "api",
				Method: "GET",
				URL:    server.URL + "/login",
				Extractors: []Extractor{
					{Name: "token", From: "json", Path: "$.data.token"},
				},
			},
			{
				ID:      "business",
				Name:    "Business",
				Kind:    "api",
				Method:  "GET",
				URL:     server.URL + "/business",
				Headers: map[string]string{"Authorization": "Bearer ${token}"},
			},
		},
		Scenarios: []BusinessScenario{
			{
				ID:   "s1",
				Name: "业务链路",
				Mode: "sequence",
				Steps: []BusinessScenarioStep{
					{InterfaceID: "login"},
					{InterfaceID: "business"},
				},
			},
		},
	}
	// Bound the run by iteration count, not by wall clock: with a 200ms
	// deadline a loaded machine could expire before the first scenario ran,
	// and the test then failed on an empty metrics set rather than on the
	// extractor it is meant to check.
	cfg := BusinessConfig{
		Duration:           time.Minute,
		Iterations:         5,
		Concurrency:        1,
		Timeout:            2 * time.Second,
		KeepAlive:          true,
		FailureSampleLimit: 10,
	}
	result := runBusinessLoad(cfg, scenarios, []UserContext{{User: "sdp001", CSV: map[string]string{}, Control: map[string]string{}, Business: map[string]string{}}})
	metrics := result.metricState.snapshot().scenarioAll
	if metrics.Total == 0 {
		t.Fatal("expected metrics")
	}
	if !sawToken {
		t.Fatal("business request did not receive token extracted from upstream interface")
	}
	if metrics.Fail != 0 {
		t.Fatalf("unexpected failed metrics: %+v", metrics)
	}
}

func TestBuildBusinessSummaryGroupsScenarioAndInterface(t *testing.T) {
	start := time.Now()
	end := start.Add(time.Second)
	result := BusinessRunResult{
		Metrics: []BusinessMetric{
			{At: start, Scenario: "S", Interface: "A", Success: true, LatencyMs: 10, BytesSent: 100, BytesRecv: 200},
			{At: start, Scenario: "S", Interface: "A", Success: false, LatencyMs: 20, ErrorType: "validation"},
		},
		Capacity: BusinessCapacitySummary{MaxVirtualUsers: 1, MaxBusinessUsers: 1, NewBusinessConnections: 1},
	}
	summary := buildBusinessSummary(BusinessConfig{}, result, start, end)
	if summary.TotalRequests != 2 || summary.SuccessfulCount != 1 || summary.FailedCount != 1 {
		t.Fatalf("unexpected summary counts: %+v", summary)
	}
	if summary.Scenarios["S"].Count != 2 || summary.Interfaces["A"].P95Ms != 0 || summary.Interfaces["A"].AvgMs != 10 {
		t.Fatalf("unexpected group summary: %+v %+v", summary.Scenarios["S"], summary.Interfaces["A"])
	}
	if summary.Interfaces["A"].LatencySuccess.Samples != 1 || summary.Interfaces["A"].LatencyAllTimed.Samples != 2 {
		t.Fatalf("unexpected latency bases: %+v", summary.Interfaces["A"])
	}
	if summary.ErrorCounter["validation"] != 1 {
		t.Fatalf("unexpected error counter: %+v", summary.ErrorCounter)
	}
}

func TestBuildBusinessSummaryRoundsPositiveSubMillisecondAverageUp(t *testing.T) {
	start := time.Now()
	summary := buildBusinessSummary(BusinessConfig{}, BusinessRunResult{
		Metrics: []BusinessMetric{
			{At: start, Scenario: "S", Interface: "A", Success: true, LatencyMs: 0},
			{At: start, Scenario: "S", Interface: "A", Success: true, LatencyMs: 1},
			{At: start, Scenario: "S", Interface: "A", Success: true, LatencyMs: 0},
		},
	}, start, start.Add(time.Second))
	if summary.LatencySuccess.AvgMs != 1 || summary.Interfaces["A"].AvgMs != 1 {
		t.Fatalf("positive sub-millisecond average must display as 1ms: %+v", summary)
	}
}

func TestRunBusinessLoadIterationsRunsFixedScenarioCount(t *testing.T) {
	var hits int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()

	scenarios := BusinessScenarioFile{
		Interfaces: []BusinessInterface{{ID: "one", Name: "One", Kind: "api", Method: "GET", URL: server.URL}},
		Scenarios:  []BusinessScenario{{ID: "s1", Name: "业务链路", Mode: "sequence", Steps: []BusinessScenarioStep{{InterfaceID: "one"}}}},
	}
	cfg := BusinessConfig{
		Duration:           time.Minute,
		Iterations:         1,
		Concurrency:        3,
		Timeout:            2 * time.Second,
		KeepAlive:          true,
		FailureSampleLimit: 10,
	}
	result := runBusinessLoad(cfg, scenarios, []UserContext{{User: "sdp001", CSV: map[string]string{}, Control: map[string]string{}, Business: map[string]string{}}})
	if got := result.metricState.snapshot().scenarioAll.Total; got != 3 {
		t.Fatalf("metrics = %d, want one scenario per worker", got)
	}
	if hits != 3 {
		t.Fatalf("http hits = %d, want 3", hits)
	}
}

func TestRunBusinessLoadUnifiedPlanRepeatsPinnedContext(t *testing.T) {
	hits := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()

	scenarios := BusinessScenarioFile{
		Interfaces: []BusinessInterface{{ID: "one", Name: "One", Kind: "api", Method: "GET", URL: server.URL}},
		Scenarios:  []BusinessScenario{{ID: "s1", Name: "业务链路", Mode: "sequence", Steps: []BusinessScenarioStep{{InterfaceID: "one"}}}},
	}
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{ID: "fixed", TargetConcurrency: 1, Hold: 80 * time.Millisecond}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	cfg := BusinessConfig{LoadPlan: &plan, Timeout: time.Second, KeepAlive: true, FailureSampleLimit: 10}
	result := runBusinessLoad(cfg, scenarios, []UserContext{{User: "sdp001", CSV: map[string]string{}, Control: map[string]string{}, Business: map[string]string{}}})
	metricCount := result.metricState.snapshot().scenarioAll.Total
	if metricCount < 2 || hits < 2 {
		t.Fatalf("unified plan should repeat the pinned user, metrics=%d hits=%d", metricCount, hits)
	}
}

func TestRunBusinessLoadUnifiedPlanWritesLiveSummary(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()

	scenarios := BusinessScenarioFile{
		Interfaces: []BusinessInterface{{ID: "one", Name: "One", Kind: "api", Method: "GET", URL: server.URL}},
		Scenarios:  []BusinessScenario{{ID: "s1", Name: "业务链路", Mode: "sequence", Steps: []BusinessScenarioStep{{InterfaceID: "one"}}}},
	}
	plan, err := (loadplan.Plan{Model: loadplan.ModelFixed, Stages: []loadplan.Stage{{ID: "fixed", TargetConcurrency: 1, Hold: 1100 * time.Millisecond}}}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	outputDir := t.TempDir()
	result := runBusinessLoad(BusinessConfig{
		LoadPlan:           &plan,
		OutputDir:          outputDir,
		CollectIntervalSec: 1,
		Timeout:            time.Second,
		KeepAlive:          true,
		FailureSampleLimit: 10,
	}, scenarios, []UserContext{{User: "sdp001", CSV: map[string]string{}, Control: map[string]string{}, Business: map[string]string{}}})
	if result.metricState.snapshot().scenarioAll.Total == 0 {
		t.Fatal("expected unified plan metrics")
	}
	data, err := os.ReadFile(filepath.Join(outputDir, "live_summary.json"))
	if err != nil {
		t.Fatalf("live summary was not written: %v", err)
	}
	var summary BusinessSummary
	if err := json.Unmarshal(data, &summary); err != nil {
		t.Fatalf("decode live summary: %v", err)
	}
	if summary.PlannedDurationSec != 1 || summary.TotalRequests == 0 || summary.ElapsedSec <= 0 {
		t.Fatalf("unexpected live summary: %+v", summary)
	}
}
