//go:build linux

package main

import (
	"strings"
	"testing"
	"time"
)

func TestNamespaceCurlArgsRunsInsideNamespaceAndBindsWireGuardDevice(t *testing.T) {
	args := namespaceCurlArgs(
		"sdp-client-7", "wg7", "GET", "https://10.20.30.40/health",
		map[string]string{"Accept": "application/json"}, nil, true, 10*time.Second,
		"/tmp/body", "/tmp/headers", false,
	)
	got := strings.Join(args, " ")
	for _, want := range []string{
		"netns exec sdp-client-7 curl",
		"--interface wg7",
		"--request GET",
		"--insecure",
		"https://10.20.30.40/health",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("namespace curl args missing %q: %s", want, got)
		}
	}
	if strings.Contains(got, "http3") {
		t.Fatalf("namespace business request must not force HTTP/3: %s", got)
	}
}
