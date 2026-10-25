//go:build !linux

package main

import "runtime"

// containerPid and probeHTTPInContainerNetns rely on setns(2), which only
// exists on Linux. The agent itself only ever runs on Linux; this stub keeps
// the package buildable (and testable) on a developer workstation.
func probeHTTPInContainerNetns(container, method, url, payload string) diagHTTPProbeTimes {
	_ = runtime.GOOS
	return diagHTTPProbeTimes{Error: "http_probe_in 仅支持 linux agent"}
}

// probeTCPInContainerNetns is the non-Linux stub; see diag_netns_linux.go.
func probeTCPInContainerNetns(container, host string, port int, payload []byte, readBytes int) diagTCPProbeTimes {
	return diagTCPProbeTimes{Error: "tcp_probe 需要 linux agent"}
}
