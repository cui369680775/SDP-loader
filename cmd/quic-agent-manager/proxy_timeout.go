package main

import (
	"strings"
	"time"
)

// agentProxyTimeout bounds one proxied call to an Agent.
//
// The tunnel used to cap every proxied request at a flat 90s. Pool creation is
// the one call whose *response* is written only after the whole build finished,
// and its request body carries the scenario JSON plus the user CSV. On a WAN
// hop that routinely exceeded 90s: the Manager answered
// "timed out waiting for reverse Agent ..." while the Agent kept building, so
// the caller saw a failure, the pool was orphaned, and a retry collided with
// the half-built namespaces. Scale the deadline with the payload and give
// long-running pool builds their own floor.
func agentProxyTimeout(requestPath string, bodyBytes int) time.Duration {
	timeout := 90 * time.Second
	// Uploading the pool definition costs time proportional to its size; the
	// tunnel already gzips, so ~1s per 64KB of raw body is a generous bound.
	if extra := time.Duration(bodyBytes/(64*1024)) * time.Second; extra > 0 {
		timeout += extra
	}
	if strings.Contains(requestPath, "/api/wireguard/clients/start") {
		if timeout < 20*time.Minute {
			timeout = 20 * time.Minute
		}
	}
	if timeout > 30*time.Minute {
		timeout = 30 * time.Minute
	}
	return timeout
}
