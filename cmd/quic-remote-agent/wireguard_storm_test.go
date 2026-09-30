package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
	"testing"
	"time"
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
		jobs: map[string]*jobrunner.Job{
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

// 恢复统计端到端：空请求体时 probe_sync 必须默认开启（历史缺陷：默认 false 导致
// 旧 GUI 永远拿不到恢复数）；恢复判定以每实例触发时刻为基线；RTO 字段必须产出。
func TestWireGuardStormRecoveryMetrics(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		if strings.Contains(strings.Join(args, " "), "latest-handshakes") {
			// 握手时间戳不早于触发时刻 → 视为已恢复
			return fmt.Sprintf("peerkey\t%d\n", time.Now().Unix()), nil
		}
		return "", nil // wg set / ping 均成功
	}

	tempDir := t.TempDir()
	outDir := filepath.Join(tempDir, "output")
	_ = os.MkdirAll(outDir, 0o755)
	clients := []WireGuardClientInstance{
		{Index: 1, Namespace: "sdp-storm-1", Interface: "wg0", GatewayTunnelIP: "10.0.0.1", PeerPublicKey: "pk1", Endpoint: "1.2.3.4:51820"},
		{Index: 2, Namespace: "sdp-storm-2", Interface: "wg0", GatewayTunnelIP: "10.0.0.1", PeerPublicKey: "pk2", Endpoint: "1.2.3.4:51820"},
		{Index: 3, Namespace: "sdp-storm-3", Interface: "wg0", GatewayTunnelIP: "10.0.0.1"},
	}
	writeWireGuardClientInstances(outDir, clients)

	server := &Server{
		workDir: tempDir,
		jobs: map[string]*jobrunner.Job{
			"wg-storm-metrics": {ID: "wg-storm-metrics", Kind: "wireguard_clients", OutputDir: outDir},
		},
	}

	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-storm-metrics/storm", nil)
	rec := httptest.NewRecorder()
	server.handleWireGuardClientsStorm(rec, req, server.jobs["wg-storm-metrics"])
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp WireGuardStormResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if resp.TotalClients != 3 || resp.TriggeredClients != 3 || resp.TriggerFailed != 0 {
		t.Fatalf("unexpected trigger stats: %+v", resp)
	}
	if resp.RecoveredClients != 3 {
		t.Fatalf("expected all clients recovered with fresh handshakes, got %d", resp.RecoveredClients)
	}
	if resp.RecoveryRatePercent != 100 {
		t.Fatalf("expected 100%% recovery rate, got %v", resp.RecoveryRatePercent)
	}
	if resp.MaxRecoveryMs < 0 || resp.AvgRecoveryMs < 0 || resp.RecoveryDurationMs < 0 {
		t.Fatalf("recovery timing must be measured: %+v", resp)
	}
	if len(resp.TriggerErrors) != 0 {
		t.Fatalf("no trigger errors expected: %v", resp.TriggerErrors)
	}

	raw, err := os.ReadFile(filepath.Join(outDir, "storm_result.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), "max_recovery_ms") {
		t.Fatalf("storm_result.json must persist RTO metrics: %s", string(raw))
	}
}
