package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func localMCPRequest(method, target string, body io.Reader) *http.Request {
	req := httptest.NewRequest(method, target, body)
	req.RemoteAddr = "127.0.0.1:43210"
	return req
}

// The status card has to be honest about a missing binary. Reporting
// "not running" alone would look like the operator forgot to press start.
func TestMCPStatusReportsMissingBinary(t *testing.T) {
	s := &Server{listenAddr: ":18081", mcpBinPath: "./no-such-mcp.exe", mcpControlToken: "control-test-secret"}
	s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), freePort(t))
	s.mcpService.configureSecurity("control-test-secret", "http-test-secret", false)
	s.mcpService.configureHTTPToken("http-test-secret", "saved")

	rec := httptest.NewRecorder()
	s.handleMCPStatus(rec, localMCPRequest(http.MethodGet, "/api/analysis/mcp", nil))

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
	if !status.AuthRequired {
		t.Fatal("MCP status must report that authentication is required")
	}
	if strings.Contains(rec.Body.String(), "http-test-secret") || strings.Contains(rec.Body.String(), s.mcpControlToken) {
		t.Fatal("MCP status must not expose internal or service tokens")
	}
}

// Enable without a binary must fail loudly, not return 200 with a dead service.
func TestMCPEnableWithoutBinaryFails(t *testing.T) {
	s := &Server{listenAddr: ":18081", mcpBinPath: "./no-such-mcp.exe"}
	s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), freePort(t))

	body := strings.NewReader(`{"enabled":true,"expose":false}`)
	rec := httptest.NewRecorder()
	s.handleMCPStatus(rec, localMCPRequest(http.MethodPost, "/api/analysis/mcp", body))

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
		s.handleMCPStatus(rec, localMCPRequest(http.MethodPost, "/api/analysis/mcp", body))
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

func TestMCPHTTPTokenSavesWithoutEchoingPlaintext(t *testing.T) {
	t.Setenv("SDP_MCP_HTTP_TOKEN", "")
	path := filepath.Join(t.TempDir(), "mcp-http-token")
	s := &Server{
		listenAddr:       ":18081",
		mcpBinPath:       "./no-such-mcp.exe",
		mcpHTTPTokenPath: path,
	}
	s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), freePort(t))

	token := strings.Repeat("a", 43)
	body := strings.NewReader(`{"token":"` + token + `"}`)
	rec := httptest.NewRecorder()
	s.handleMCPToken(rec, localMCPRequest(http.MethodPost, "/api/analysis/mcp/token", body))

	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), token) {
		t.Fatal("token save response must not echo the plaintext token")
	}
	var status mcpStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !status.HTTPTokenConfigured || status.HTTPTokenSource != "saved" {
		t.Fatalf("unexpected token status: %+v", status)
	}
	saved, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(saved)) != token {
		t.Fatalf("saved token = %q", strings.TrimSpace(string(saved)))
	}
	resolved, source := s.resolveMCPHTTPToken()
	if resolved != token || source != "saved" {
		t.Fatalf("resolved token source = %q, configured=%v", source, resolved != "")
	}
}

func TestMCPHTTPTokenEnvironmentWins(t *testing.T) {
	envToken := strings.Repeat("b", 43)
	t.Setenv("SDP_MCP_HTTP_TOKEN", envToken)
	s := &Server{
		listenAddr:       ":18081",
		mcpBinPath:       "./no-such-mcp.exe",
		mcpHTTPTokenPath: filepath.Join(t.TempDir(), "mcp-http-token"),
	}
	s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), freePort(t))

	body := strings.NewReader(`{"token":"` + strings.Repeat("c", 43) + `"}`)
	rec := httptest.NewRecorder()
	s.handleMCPToken(rec, localMCPRequest(http.MethodPost, "/api/analysis/mcp/token", body))
	if rec.Code != http.StatusConflict {
		t.Fatalf("environment token must not be overridden: %d %s", rec.Code, rec.Body.String())
	}
	token, source := s.resolveMCPHTTPToken()
	if token != envToken || source != "environment" {
		t.Fatalf("resolved token source = %q", source)
	}
}

func TestMCPHTTPTokenRejectsWeakValue(t *testing.T) {
	t.Setenv("SDP_MCP_HTTP_TOKEN", "")
	s := &Server{
		listenAddr:       ":18081",
		mcpBinPath:       "./no-such-mcp.exe",
		mcpHTTPTokenPath: filepath.Join(t.TempDir(), "mcp-http-token"),
	}
	body := strings.NewReader(`{"token":"too-short"}`)
	rec := httptest.NewRecorder()
	s.handleMCPToken(rec, localMCPRequest(http.MethodPost, "/api/analysis/mcp/token", body))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("weak token must be rejected: %d %s", rec.Code, rec.Body.String())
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
