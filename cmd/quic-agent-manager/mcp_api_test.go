package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// The status card has to be honest about a missing binary. Reporting
// "not running" alone would look like the operator forgot to press start.
func TestMCPStatusReportsMissingBinary(t *testing.T) {
	s := &Server{listenAddr: ":18081", mcpBinPath: "./no-such-mcp.exe"}
	s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), freePort(t))

	rec := httptest.NewRecorder()
	s.handleMCPStatus(rec, httptest.NewRequest(http.MethodGet, "/api/analysis/mcp", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	var status mcpStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatalf("decode: %v body=%s", err, rec.Body.String())
	}
	if status.Running {
		t.Fatal("nothing is listening, so running must be false")
	}
	if status.BinaryPresent {
		t.Fatal("missing binary must be reported instead of a silent not-running")
	}
}

// Enable without a binary must fail loudly, not return 200 with a dead service.
func TestMCPEnableWithoutBinaryFails(t *testing.T) {
	s := &Server{listenAddr: ":18081", mcpBinPath: "./no-such-mcp.exe"}
	s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), freePort(t))

	body := strings.NewReader(`{"enabled":true,"expose":false}`)
	rec := httptest.NewRecorder()
	s.handleMCPStatus(rec, httptest.NewRequest(http.MethodPost, "/api/analysis/mcp", body))

	if rec.Code == http.StatusOK {
		t.Fatalf("enabling without a binary must not succeed: %s", rec.Body.String())
	}
}

// Disabling is always safe and must return the post-state.
func TestMCPDisableIsIdempotent(t *testing.T) {
	s := &Server{listenAddr: ":18081", mcpBinPath: "./no-such-mcp.exe"}
	s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), freePort(t))

	for i := 0; i < 2; i++ {
		body := strings.NewReader(`{"enabled":false}`)
		rec := httptest.NewRecorder()
		s.handleMCPStatus(rec, httptest.NewRequest(http.MethodPost, "/api/analysis/mcp", body))
		if rec.Code != http.StatusOK {
			t.Fatalf("disable #%d returned %d: %s", i+1, rec.Code, rec.Body.String())
		}
		var status mcpStatus
		if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
			t.Fatalf("decode: %v", err)
		}
		if status.Running || status.Exposed {
			t.Fatalf("after disable the service must be off: %+v", status)
		}
	}
}

// A foreign listener on the fixed port must not be mistaken for our child.
// Before this guard, a leaked sdp-perf-mcp.exe made the page report
// running:true with pid:0, and toggling "对外暴露" returned success while the
// real listener stayed on loopback.
func TestMCPForeignListenerOnPortIsNotClaimedAsOurs(t *testing.T) {
	port := freePort(t)
	foreign := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/healthz" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"tools":18,"version":"foreign"}`))
	}))
	defer foreign.Close()

	svc := newMCPService("./no-such-mcp.exe", "http://127.0.0.1:18081", port)
	svc.port = portFromURL(t, foreign.URL)
	if err := svc.start(true); err == nil {
		t.Fatal("starting against a foreign listener must fail, not report success")
	}
	if !strings.Contains(svc.lastError, "占用") {
		t.Fatalf("expected a port-conflict message, got %q", svc.lastError)
	}
}

func portFromURL(t *testing.T, raw string) int {
	t.Helper()
	idx := strings.LastIndex(raw, ":")
	if idx < 0 {
		t.Fatalf("no port in %q", raw)
	}
	port, err := strconv.Atoi(raw[idx+1:])
	if err != nil {
		t.Fatalf("bad port in %q: %v", raw, err)
	}
	return port
}
