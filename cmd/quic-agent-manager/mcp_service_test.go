package main

import (
	"net"
	"os"
	"path/filepath"
	"testing"
)

// freePort returns a port nothing is listening on. The suite must not assume
// 18089 is idle: on a developer machine a real MCP may be running, and start()
// then reports success for a service this test never launched.
func freePort(t *testing.T) int {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	return listener.Addr().(*net.TCPAddr).Port
}

// The packaged desktop runs Manager from the release root while the adapter
// lives in tools/. Falling back to tools/<name> is what makes the page usable
// out of the box; an existing explicit path must still win.
func TestResolveMCPBinaryFallsBackToTools(t *testing.T) {
	root := t.TempDir()
	previous, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(root); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chdir(previous) }()

	if err := os.MkdirAll(filepath.Join(root, "tools"), 0o755); err != nil {
		t.Fatal(err)
	}
	packaged := filepath.Join(root, "tools", "sdp-perf-mcp.exe")
	if err := os.WriteFile(packaged, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := resolveMCPBinary("./sdp-perf-mcp.exe"); got != packaged {
		t.Fatalf("fallback = %q, want %q", got, packaged)
	}

	explicit := filepath.Join(root, "custom-mcp.exe")
	if err := os.WriteFile(explicit, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := resolveMCPBinary(explicit); got != explicit {
		t.Fatalf("explicit path must win, got %q", got)
	}
}

// Exposure is a bind change and nothing else. If these two ever produced the
// same address, the page toggle would look like it worked while the endpoint
// stayed unreachable (or stayed exposed).
func TestMCPListenAddrReflectsExposure(t *testing.T) {
	svc := newMCPService("x.exe", "http://127.0.0.1:18081", 0)
	svc.expose = false
	if got := svc.listenAddr(); got != "127.0.0.1:18089" {
		t.Fatalf("private bind = %q", got)
	}
	svc.expose = true
	if got := svc.listenAddr(); got != "0.0.0.0:18089" {
		t.Fatalf("exposed bind = %q", got)
	}
}

// The port is part of the contract: the接入指南 and the firewall rules are
// written against 18089, so newMCPService must default to it rather than to 0.
func TestMCPDefaultPortIsFixed(t *testing.T) {
	if got := newMCPService("x.exe", "http://127.0.0.1:18081", 0).port; got != 18089 {
		t.Fatalf("default port = %d, want 18089", got)
	}
}

// The health probe must always use loopback even when the service is exposed;
// probing 0.0.0.0 is not routable on every platform.
func TestMCPHealthURLStaysOnLoopback(t *testing.T) {
	svc := newMCPService("x.exe", "http://127.0.0.1:18081", 18089)
	svc.expose = true
	if got := svc.healthURL(); got != "http://127.0.0.1:18089/healthz" {
		t.Fatalf("health url = %q", got)
	}
}

// A missing binary must produce an actionable message instead of a bare
// exec error, because the file is shipped next to the Manager and its absence
// is a packaging bug the operator has to report.
func TestMCPStartReportsMissingBinary(t *testing.T) {
	svc := newMCPService("./does-not-exist-sdp-perf-mcp.exe", "http://127.0.0.1:18081", freePort(t))
	err := svc.start(false)
	if err == nil {
		t.Fatal("starting without a binary must fail")
	}
	if svc.lastError == "" {
		t.Fatal("failure must be recorded for the status card")
	}
}

// The MCP child must call the Manager on the port the Manager actually
// listens on; a hard-coded default breaks a Manager started with -port.
func TestManagerPortFromListenAddr(t *testing.T) {
	cases := map[string]string{
		":60443":       "60443",
		":19000":       "19000",
		"0.0.0.0:8080": "8080",
		"":             "60443",
	}
	for addr, want := range cases {
		s := &Server{listenAddr: addr}
		if got := s.managerPort(); got != want {
			t.Fatalf("%q -> %q, want %q", addr, got, want)
		}
		if got := s.localManagerURL(); got != "http://127.0.0.1:"+want {
			t.Fatalf("%q -> %q", addr, got)
		}
	}
}

func TestLocalManagerURLUsesHTTPSInWebTLSMode(t *testing.T) {
	s := &Server{listenAddr: "0.0.0.0:60443", webTLS: true}
	if got := s.localManagerURL(); got != "https://127.0.0.1:60443" {
		t.Fatalf("web TLS local manager URL = %q, want https", got)
	}
}
