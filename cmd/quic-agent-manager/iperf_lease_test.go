package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestIperfLeaseAllocatesAndRejectsConflict(t *testing.T) {
	server := &Server{iperfLeases: map[string]iperfLease{}}
	body, lease, err := server.prepareIperfRequest(Agent{ID: "agt-1"}, "/api/tunnel/iperf3/server/start", []byte(`{"port":0}`))
	if err != nil || lease == nil {
		t.Fatalf("allocate lease: lease=%+v err=%v", lease, err)
	}
	if lease.Port < 5201 || lease.Port > 5299 || string(body) == `{"port":0}` {
		t.Fatalf("unexpected allocated lease/body: %+v %s", lease, body)
	}
	if _, _, err := server.prepareIperfRequest(Agent{ID: "agt-1"}, "/api/tunnel/iperf3/server/start", []byte(`{"port":5201}`)); err == nil && lease.Port == 5201 {
		t.Fatal("expected conflicting fixed port to be rejected")
	}
	server.commitIperfLease(lease, []byte(`{"job_id":"job-1"}`))
	server.releaseIperfJob("agt-1", "job-1")
	server.mu.Lock()
	if len(server.iperfLeases) != 0 {
		t.Fatalf("lease not released: %+v", server.iperfLeases)
	}
	server.mu.Unlock()
}

func TestExpiredIperfLeaseCanBeReused(t *testing.T) {
	server := &Server{iperfLeases: map[string]iperfLease{iperfLeaseKey("agt-1", 5201): {AgentID: "agt-1", Port: 5201, ExpiresAt: time.Now().Add(-time.Minute)}}}
	_, lease, err := server.prepareIperfRequest(Agent{ID: "agt-1"}, "/api/tunnel/iperf3/server/start", []byte(`{"port":5201}`))
	if err != nil || lease == nil || lease.Port != 5201 {
		t.Fatalf("reuse expired lease: %+v %v", lease, err)
	}
	if iperfLeaseStatusCode(lease, dispatchedAgentResponse{StatusCode: http.StatusCreated}) != http.StatusCreated {
		t.Fatal("unexpected lease status")
	}
}

func TestDeadAgentIperfLeaseCanBeReused(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	defer server.Close()
	manager := &Server{iperfLeases: map[string]iperfLease{
		iperfLeaseKey("agt-1", 10022): {
			AgentID:   "agt-1",
			Port:      10022,
			JobID:     "stale-server",
			ExpiresAt: time.Now().Add(time.Hour),
		},
	}}

	body, lease, err := manager.prepareIperfRequest(Agent{ID: "agt-1", BaseURL: server.URL}, "/api/tunnel/iperf3/server/start", []byte(`{"port":10022}`))
	if err != nil || lease == nil || string(body) != `{"port":10022}` {
		t.Fatalf("reuse dead-agent lease: body=%s lease=%+v err=%v", body, lease, err)
	}
}
