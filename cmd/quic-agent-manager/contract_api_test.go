package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"quic-loader/internal/contract"
)

func TestContractEndpointServesTheGoContract(t *testing.T) {
	server := newRunAPIServer(t)
	// Load Agents are derived from the live registry; the endpoint must reflect
	// whatever is online, not a compiled-in list.
	server.mu.Lock()
	server.agents = map[string]Agent{
		"a1": {ID: "a1", Host: "10.19.240.28", Status: "online", BusinessLoader: true},
		"a2": {ID: "a2", Host: "10.19.240.29", Status: "online", BusinessLoader: true},
		"a3": {ID: "a3", Host: "10.19.240.30", Status: "online", BusinessLoader: true},
	}
	server.mu.Unlock()
	recorder := httptest.NewRecorder()
	server.handleContract(recorder, httptest.NewRequest(http.MethodGet, "/api/contract", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", recorder.Code, recorder.Body.String())
	}

	var payload contract.ContractJSON
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Ports["iperf"] != contract.IperfPort || payload.Ports["mock"] != contract.MockPort {
		t.Fatalf("unexpected ports: %+v", payload.Ports)
	}
	if len(payload.Environments) != 3 {
		t.Fatalf("want 3 environments, got %d", len(payload.Environments))
	}
	if len(payload.LoadAgents) != 3 {
		t.Fatalf("want 3 load agents, got %d", len(payload.LoadAgents))
	}
	if steps := payload.Ladders[contract.SpecialtyControlLogin]; len(steps) != 6 {
		t.Fatalf("control_login ladder = %v", steps)
	}
	if payload.Redline.CPUPct != 90 {
		t.Fatalf("redline cpu = %v, want 90", payload.Redline.CPUPct)
	}
}
