package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRunBusinessDebugExecutesUpstreamUntilTarget(t *testing.T) {
	var sawToken bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login":
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"token": "debug-token"}})
		case "/profile":
			if r.Header.Get("Authorization") == "Bearer debug-token" {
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
				ID:      "profile",
				Name:    "Profile",
				Kind:    "api",
				Method:  "GET",
				URL:     server.URL + "/profile",
				Headers: map[string]string{"Authorization": "Bearer ${token}"},
			},
		},
		Scenarios: []BusinessScenario{
			{
				ID:   "s1",
				Name: "Business Chain",
				Mode: "sequence",
				Steps: []BusinessScenarioStep{
					{InterfaceID: "login"},
					{InterfaceID: "profile"},
				},
			},
		},
	}
	cfg := BusinessConfig{
		Duration:           time.Second,
		Concurrency:        1,
		Timeout:            2 * time.Second,
		KeepAlive:          true,
		FailureSampleLimit: 10,
		DebugInterfaceID:   "profile",
		DebugScenarioID:    "s1",
	}
	summary, err := runBusinessDebug(cfg, scenarios, []UserContext{{User: "sdp001", CSV: map[string]string{}, Control: map[string]string{}, Business: map[string]string{}}})
	if err != nil {
		t.Fatal(err)
	}
	if !summary.Success {
		t.Fatalf("expected debug success: %+v", summary)
	}
	if len(summary.Steps) != 2 {
		t.Fatalf("expected two debug steps, got %d", len(summary.Steps))
	}
	if summary.Steps[0].Extracted["token"] != "debug-token" {
		t.Fatalf("expected extracted token, got %+v", summary.Steps[0].Extracted)
	}
	if !sawToken {
		t.Fatal("target interface did not receive upstream token")
	}
}

func TestRunBusinessDebugAllowsAnonymousSingleInterface(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()

	scenarios := BusinessScenarioFile{
		Interfaces: []BusinessInterface{{
			ID:     "health",
			Name:   "Health",
			Kind:   "api",
			Method: "GET",
			URL:    server.URL,
		}},
		Scenarios: []BusinessScenario{{
			ID:    "business-debug-scenario",
			Name:  "Single interface debug",
			Mode:  "sequence",
			Steps: []BusinessScenarioStep{{InterfaceID: "health"}},
		}},
	}
	cfg := BusinessConfig{
		Duration:           time.Second,
		Concurrency:        1,
		Timeout:            2 * time.Second,
		KeepAlive:          true,
		FailureSampleLimit: 10,
		DebugInterfaceID:   "health",
		DebugScenarioID:    "business-debug-scenario",
	}

	summary, err := runBusinessDebug(cfg, scenarios, anonymousBusinessContexts(1))
	if err != nil {
		t.Fatal(err)
	}
	if !summary.Success || len(summary.Steps) != 1 {
		t.Fatalf("expected anonymous single-interface debug success: %+v", summary)
	}
	if summary.User != "anonymous-1" {
		t.Fatalf("expected anonymous debug user, got %q", summary.User)
	}
}
