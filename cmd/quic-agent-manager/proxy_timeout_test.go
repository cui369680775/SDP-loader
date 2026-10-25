package main

import (
	"testing"
	"time"
)

func TestAgentProxyTimeoutScalesWithPoolBuilds(t *testing.T) {
	if got := agentProxyTimeout("/api/run/start", 1024); got != 90*time.Second {
		t.Fatalf("small run start timeout = %s, want 90s", got)
	}
	// A pool build writes its response only after every client is up, and it
	// carries the scenario plus the user CSV; it must not be capped at 90s.
	if got := agentProxyTimeout("/api/wireguard/clients/start", 512*1024); got < 20*time.Minute {
		t.Fatalf("pool build timeout = %s, want >= 20m", got)
	}
	// Even a large pool definition must stay under the hard ceiling.
	if got := agentProxyTimeout("/api/wireguard/clients/start", 200*1024*1024); got > 30*time.Minute {
		t.Fatalf("timeout = %s, want <= 30m", got)
	}
	if got := agentProxyTimeout("/api/run/start", 4*1024*1024); got <= 90*time.Second {
		t.Fatalf("large body timeout = %s, want > 90s", got)
	}
}
