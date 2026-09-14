package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestWireGuardClientsStormEndpoint(t *testing.T) {
	tempDir := t.TempDir()
	outDir := filepath.Join(tempDir, "output")
	_ = os.MkdirAll(outDir, 0o755)

	clients := []WireGuardClientInstance{
		{Index: 1, Namespace: "sdp-test-1", Interface: "wg0", GatewayTunnelIP: "10.0.0.1"},
		{Index: 2, Namespace: "sdp-test-2", Interface: "wg0", GatewayTunnelIP: "10.0.0.1"},
	}
	data, _ := json.Marshal(map[string]any{"clients": clients})
	_ = os.WriteFile(filepath.Join(outDir, "clients.json"), data, 0o644)

	server := &Server{
		workDir: tempDir,
		jobs: map[string]*Job{
			"wg-clients-test": {
				ID:        "wg-clients-test",
				Kind:      "wireguard_clients",
				OutputDir: outDir,
			},
		},
	}

	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-test/storm", nil)
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp WireGuardStormResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if resp.TotalClients != 2 {
		t.Fatalf("expected total 2 clients, got %d", resp.TotalClients)
	}

	// Verify persistence
	if _, err := os.Stat(filepath.Join(outDir, "storm_result.json")); err != nil {
		t.Fatalf("storm_result.json was not created")
	}
}
