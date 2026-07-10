package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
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
	cfg := BusinessConfig{
		Duration:           200 * time.Millisecond,
		Concurrency:        1,
		Timeout:            2 * time.Second,
		KeepAlive:          true,
		FailureSampleLimit: 10,
	}
	result := runBusinessLoad(cfg, scenarios, []UserContext{{User: "sdp001", CSV: map[string]string{}, Control: map[string]string{}, Business: map[string]string{}}})
	if len(result.Metrics) == 0 {
		t.Fatal("expected metrics")
	}
	if !sawToken {
		t.Fatal("business request did not receive token extracted from upstream interface")
	}
	for _, metric := range result.Metrics {
		if !metric.Success {
			t.Fatalf("unexpected failed metric: %+v", metric)
		}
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
	group := summary.Interfaces["A"]
	if summary.Scenarios["S"].Count != 2 || group.P95Ms != 10 {
		t.Fatalf("unexpected successful-sample group summary: %+v %+v", summary.Scenarios["S"], group)
	}
	if group.LatencySuccess.P95Ms != 10 || group.LatencyAllTimed.P95Ms != 20 {
		t.Fatalf("unexpected latency bases: %+v %+v", group.LatencySuccess, group.LatencyAllTimed)
	}
	if len(group.SuccessLatencyHistogram.Buckets) == 0 || len(group.AllTimedLatencyHistogram.Buckets) == 0 {
		t.Fatalf("expected latency histograms: %+v %+v", group.SuccessLatencyHistogram, group.AllTimedLatencyHistogram)
	}
	if summary.ErrorCounter["validation"] != 1 {
		t.Fatalf("unexpected error counter: %+v", summary.ErrorCounter)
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
	if got := len(result.Metrics); got != 3 {
		t.Fatalf("metrics = %d, want one scenario per worker", got)
	}
	if hits != 3 {
		t.Fatalf("http hits = %d, want 3", hits)
	}
}
