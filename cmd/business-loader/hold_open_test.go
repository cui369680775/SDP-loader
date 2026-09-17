package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRunBusinessHoldOpenReportsHeldConnectionsAndPeakDialRate(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer server.Close()

	result := runBusinessLoad(BusinessConfig{
		Duration:           80 * time.Millisecond,
		Concurrency:        3,
		Timeout:            time.Second,
		InsecureTLS:        true,
		ConnectionMode:     "hold_open",
		FailureSampleLimit: 10,
	}, BusinessScenarioFile{
		Interfaces: []BusinessInterface{{ID: "target", URL: server.URL}},
		Scenarios:  []BusinessScenario{{ID: "scenario", Steps: []BusinessScenarioStep{{InterfaceID: "target"}}}},
	}, nil)

	if result.Capacity.MaxBusinessTCPTLSConnections != 3 {
		t.Fatalf("held connection peak = %d, want 3", result.Capacity.MaxBusinessTCPTLSConnections)
	}
	if result.Capacity.NewBusinessConnections != 3 {
		t.Fatalf("new connections = %d, want 3", result.Capacity.NewBusinessConnections)
	}
	if result.Capacity.NewBusinessConnectionsPerSecPeak < 3 {
		t.Fatalf("peak connection rate = %v, want at least 3", result.Capacity.NewBusinessConnectionsPerSecPeak)
	}
	if result.Capacity.ConnectionMode != "hold_open" {
		t.Fatalf("connection mode = %q, want hold_open", result.Capacity.ConnectionMode)
	}
}

func TestValidateBusinessConfigRejectsUnknownConnectionMode(t *testing.T) {
	cfg := BusinessConfig{
		ScenarioFile:       "scenario.json",
		OutputDir:          "results",
		Duration:           time.Second,
		Concurrency:        1,
		Timeout:            time.Second,
		ConnectionMode:     "invalid",
		CollectIntervalSec: 1,
	}
	if err := validateBusinessConfig(&cfg); err == nil {
		t.Fatal("expected invalid connection mode error")
	}
}
