package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"os"
	"testing"
	"time"
)

func TestWireGuardClientsStormEndToEndVerification(t *testing.T) {
	oldFn := commandOutputWithTimeoutFn
	defer func() { commandOutputWithTimeoutFn = oldFn }()

	var executedCommands []string
	commandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		cmdStr := name + " " + strings.Join(args, " ")
		executedCommands = append(executedCommands, cmdStr)
		if name == "ip" && len(args) > 2 && args[2] == "exec" {
			// Mock successful wg show dump response
			return "wg-iface-1\tprivatekey\tpublickey\t0\t(none)\npeerkey\t(none)\t1.2.3.4:51820\t0.0.0.0/0\t" + string(rune(time.Now().Unix())) + "\t100\t200\t25\n", nil
		}
		return "", nil
	}

	tempDir := t.TempDir()
	outDir := filepath.Join(tempDir, "wg-clients-e2e")
	clients := []WireGuardClientInstance{
		{Index: 1, Namespace: "sdp-storm-1", Interface: "wg0", GatewayTunnelIP: "10.0.0.1", PeerPublicKey: "peerkey1"},
		{Index: 2, Namespace: "sdp-storm-2", Interface: "wg0", GatewayTunnelIP: "10.0.0.1", PeerPublicKey: "peerkey2"},
		{Index: 3, Namespace: "sdp-storm-3", Interface: "wg0", GatewayTunnelIP: "10.0.0.1", PeerPublicKey: "peerkey3"},
	}
	os.MkdirAll(outDir, 0755)
	writeWireGuardClientSummaryWithHealth(outDir, clients, clients, []WireGuardClientHealth{}, "", "manual")
	writeWireGuardClientInstances(outDir, clients)

	server := &Server{
		workDir: tempDir,
		jobs: map[string]*Job{
			"wg-clients-e2e": {
				ID:        "wg-clients-e2e",
				Kind:      "wireguard_clients",
				OutputDir: outDir,
			},
		},
	}

	body := `{"concurrency": 2, "burst_mode": "handshake", "timeout_sec": 5}`
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-e2e/storm", strings.NewReader(body))
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsStorm(rec, req, server.jobs["wg-clients-e2e"])

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var res map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("failed to unmarshal JSON response: %v", err)
	}

	if res["ok"] != true {
		t.Logf("Full response: %s", rec.Body.String())
		t.Fatalf("expected ok true, got %v", res["ok"])
	}
	if int(res["triggered_clients"].(float64)) != 3 {
		t.Fatalf("expected triggered_clients 3, got %v", res["triggered_clients"])
	}

	if len(executedCommands) == 0 {
		t.Fatalf("expected probe commands to be executed on namespaces, but none was recorded")
	}
}
