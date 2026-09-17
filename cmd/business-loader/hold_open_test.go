package main

import (
	"net"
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
	if result.Capacity.ConnectionPeakBasis != "overlapping_hold_open_windows" {
		t.Fatalf("connection peak basis = %q", result.Capacity.ConnectionPeakBasis)
	}
	if len(result.Capacity.HoldOpenConnectionWindows) != 1 {
		t.Fatalf("hold-open windows = %#v, want one observation window", result.Capacity.HoldOpenConnectionWindows)
	}
	window := result.Capacity.HoldOpenConnectionWindows[0]
	if window.Connections != 3 || window.StartedAtUnixMS <= 0 || window.EndedAtUnixMS <= window.StartedAtUnixMS {
		t.Fatalf("unexpected hold-open window: %#v", window)
	}
}

func TestRunBusinessHoldOpenMarksZeroPeakWhenAllDialsFail(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	targetURL := "http://" + listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}

	result := runBusinessLoad(BusinessConfig{
		Duration:           10 * time.Millisecond,
		Concurrency:        2,
		Timeout:            100 * time.Millisecond,
		ConnectionMode:     "hold_open",
		FailureSampleLimit: 10,
	}, BusinessScenarioFile{
		Interfaces: []BusinessInterface{{ID: "target", URL: targetURL}},
		Scenarios:  []BusinessScenario{{ID: "scenario", Steps: []BusinessScenarioStep{{InterfaceID: "target"}}}},
	}, nil)

	if result.Capacity.MaxBusinessTCPTLSConnections != 0 {
		t.Fatalf("held connection peak = %d, want 0", result.Capacity.MaxBusinessTCPTLSConnections)
	}
	if result.Capacity.ConnectionPeakBasis != "overlapping_hold_open_windows" {
		t.Fatalf("connection peak basis = %q", result.Capacity.ConnectionPeakBasis)
	}
	if len(result.Capacity.HoldOpenConnectionWindows) != 0 {
		t.Fatalf("hold-open windows = %#v, want none", result.Capacity.HoldOpenConnectionWindows)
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
