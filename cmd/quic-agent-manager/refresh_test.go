package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleRefreshCommitsHealthBeforeReturning(t *testing.T) {
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok","version":"0.5.44"}`))
	}))
	defer remote.Close()

	server := &Server{
		agents: map[string]Agent{
			"agent-1": {ID: "agent-1", BaseURL: remote.URL, Status: "offline"},
		},
		bundleDir: t.TempDir(),
	}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/agent/refresh", nil)

	server.handleRefresh(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("refresh status = %d, want 200", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), `"refreshing":false`) {
		t.Fatalf("refresh response = %s, want completed refresh", recorder.Body.String())
	}
	if got := server.agents["agent-1"].Status; got != "online" {
		t.Fatalf("agent status after refresh = %q, want online", got)
	}
}

func TestProbeAgentHealthReadsListenerPortWithoutReplacingSSHTunnelPort(t *testing.T) {
	for _, testCase := range []struct {
		name       string
		transport  string
		reported   string
		storedPort int
		wantPort   int
	}{
		{"default listener", "direct", "18080", 0, 18080},
		{"custom listener", "direct", "18082", 18080, 18082},
		{"legacy health", "direct", "null", 18082, 18082},
		{"invalid listener", "direct", "65536", 18082, 18082},
		{"SSH forwarding", "ssh_tunnel", "18082", 49152, 49152},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = fmt.Fprintf(w, `{"version":"0.5.44","agent_port":%s}`, testCase.reported)
			}))
			defer remote.Close()
			server := &Server{bundleDir: t.TempDir()}
			agent := server.probeAgentHealth(Agent{
				ID: "agent-listener", BaseURL: remote.URL, Transport: testCase.transport, AgentPort: testCase.storedPort,
			})
			if agent.AgentPort != testCase.wantPort || agent.Status != "online" {
				t.Fatalf("listener port = %d, want %d; status = %s", agent.AgentPort, testCase.wantPort, agent.Status)
			}
		})
	}
}

// The local Agent runs on the same machine as the Manager and of every tool the
// operator already has installed; 18080 collided often enough that it must not
// come back as the default.
func TestDefaultLocalAgentPortAvoids18080(t *testing.T) {
	if defaultLocalAgentPort != 60442 {
		t.Fatalf("defaultLocalAgentPort = %d, want 60442", defaultLocalAgentPort)
	}
}
