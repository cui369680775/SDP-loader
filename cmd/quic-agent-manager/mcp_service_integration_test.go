package main

import (
	"os"
	"path/filepath"
	"testing"
)

// realMCPBinary returns the adapter built next to the test tree, or "" when
// the developer has not built it. Tests skip instead of failing: the adapter
// is a separate binary and `go test ./...` must work from a clean checkout.
func realMCPBinary(t *testing.T) string {
	t.Helper()
	// `go test` runs with cwd set to this package, so resolve the repo root by
	// walking up to go.mod instead of hardcoding a relative depth.
	root := ""
	dir, err := os.Getwd()
	if err != nil {
		return ""
	}
	for {
		if _, statErr := os.Stat(filepath.Join(dir, "go.mod")); statErr == nil {
			root = dir
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	if root == "" {
		return ""
	}
	candidates := []string{
		filepath.Join(root, "tools", "sdp-perf-mcp.exe"),
		filepath.Join(root, "dist", "desktop-windows-amd64", "tools", "sdp-perf-mcp.exe"),
		filepath.Join(root, "sdp-perf-mcp.exe"),
	}
	for _, candidate := range candidates {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return ""
}

// start/stop against the real adapter: the unit tests only cover the paths
// that fail before spawning, so nothing proved a successful start released the
// port again. A leak here is exactly what blocks the next launch.
func TestMCPStartAndStopReleasesPort(t *testing.T) {
	bin := realMCPBinary(t)
	if bin == "" {
		t.Skip("sdp-perf-mcp.exe not built; run go build ./cmd/sdp-perf-mcp first")
	}
	port := freePort(t)
	svc := newMCPService(bin, "http://127.0.0.1:1", port)

	if err := svc.start(false); err != nil {
		t.Fatalf("start: %v (last_error=%s)", err, svc.lastError)
	}
	health, ok := svc.probe()
	if !ok || health.Tools == 0 {
		t.Fatalf("expected a healthy adapter with tools, got ok=%v health=%+v", ok, health)
	}
	if !portInUse(port) {
		t.Fatal("service reported healthy but nothing listens on the port")
	}

	if err := svc.stop(); err != nil {
		t.Fatalf("stop: %v", err)
	}
	if portInUse(port) {
		t.Fatalf("port %d still in use after stop", port)
	}
}
