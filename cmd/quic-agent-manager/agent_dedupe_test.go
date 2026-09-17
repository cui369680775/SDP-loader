package main

import "testing"

func TestDedupeAgentsLockedMergesTransportsForSameEndpoint(t *testing.T) {
	server := &Server{agents: map[string]Agent{
		"reverse-agent": {
			ID:        "reverse-agent",
			BaseURL:   "reverse://agent-201",
			Host:      "192.168.91.201",
			Status:    "offline",
			AuthToken: "stale-token",
		},
		"direct-agent": {
			ID:        "direct-agent",
			BaseURL:   "http://192.168.91.201:18080/",
			Host:      "192.168.91.201",
			AgentPort: 18080,
			Status:    "online",
			AuthToken: "current-token",
		},
	}}

	server.dedupeAgentsLocked()

	if len(server.agents) != 1 {
		t.Fatalf("agent count after dedupe = %d, want 1", len(server.agents))
	}
	got, ok := server.agents["direct-agent"]
	if !ok {
		t.Fatalf("online direct Agent was not retained: %#v", server.agents)
	}
	if got.BaseURL != "http://192.168.91.201:18080" || got.AuthToken != "current-token" {
		t.Fatalf("retained Agent = %#v", got)
	}
}

func TestAgentIdentityKeyKeepsDifferentPortsSeparate(t *testing.T) {
	first := agentIdentityKey(Agent{Host: "192.168.91.201", AgentPort: 18080})
	second := agentIdentityKey(Agent{Host: "192.168.91.201", AgentPort: 18081})
	if first == second {
		t.Fatalf("different Agent ports share identity key %q", first)
	}
}
