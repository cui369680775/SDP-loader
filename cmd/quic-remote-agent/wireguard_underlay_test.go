package main

import (
	"os"
	"strings"
	"testing"
	"time"

	"quic-loader/internal/jobrunner"
)

func TestWireGuardUnderlayVethNamesFitInterfaceNameLimit(t *testing.T) {
	// Cleanup knows only the namespace, so the pair names must be a pure
	// function of it -- and inside the 15-char kernel limit even for a long
	// namespace prefix.
	seen := map[string]string{}
	for _, ns := range []string{"sdp-client-001", "sdp-client-002", "a-very-long-pool-prefix-0007"} {
		hostSide, nsSide := wireGuardUnderlayVethNames(ns)
		if hostSide == "" || nsSide == "" {
			t.Fatalf("empty veth name for %s: %q %q", ns, hostSide, nsSide)
		}
		if len(hostSide) > 15 || len(nsSide) > 15 {
			t.Fatalf("veth name exceeds 15 chars for %s: %q %q", ns, hostSide, nsSide)
		}
		hostAgain, _ := wireGuardUnderlayVethNames(ns)
		if hostAgain != hostSide {
			t.Fatalf("veth name not stable for %s: %q vs %q", ns, hostSide, hostAgain)
		}
		seen[ns] = hostSide
	}
	if seen["sdp-client-001"] == seen["sdp-client-002"] {
		t.Fatalf("distinct namespaces collided on %q", seen["sdp-client-001"])
	}
}

func TestWireGuardUnderlayAddressesPlansOneSlash30PerClient(t *testing.T) {
	cases := []struct {
		index  int
		hostIP string
		nsIP   string
		ok     bool
	}{
		{index: 1, hostIP: "10.253.0.1", nsIP: "10.253.0.2", ok: true},
		{index: 64, hostIP: "10.253.0.253", nsIP: "10.253.0.254", ok: true},
		{index: 65, hostIP: "10.253.1.1", nsIP: "10.253.1.2", ok: true},
		{index: 0, ok: false},
		{index: -3, ok: false},
		{index: wireGuardUnderlayMaxClients + 1, ok: false},
	}
	for _, tc := range cases {
		hostIP, nsIP, ok := wireGuardUnderlayAddresses(tc.index)
		if ok != tc.ok || hostIP != tc.hostIP || nsIP != tc.nsIP {
			t.Fatalf("index %d: got (%q,%q,%v) want (%q,%q,%v)", tc.index, hostIP, nsIP, ok, tc.hostIP, tc.nsIP, tc.ok)
		}
	}
	// Distinct clients must not share a subnet, otherwise the host routes
	// between namespaces.
	seen := map[string]int{}
	for i := 1; i <= 256; i++ {
		hostIP, _, _ := wireGuardUnderlayAddresses(i)
		if prev, dup := seen[hostIP]; dup {
			t.Fatalf("subnet %s shared by index %d and %d", hostIP, prev, i)
		}
		seen[hostIP] = i
		if !strings.HasPrefix(hostIP, "10.253.") {
			t.Fatalf("index %d escaped the underlay aggregate: %s", i, hostIP)
		}
	}
	hostIP, nsIP, _ := wireGuardUnderlayAddresses(1)
	if !strings.HasSuffix(hostIP, ".1") || !strings.HasSuffix(nsIP, ".2") {
		t.Fatalf("unexpected host/ns split %s/%s", hostIP, nsIP)
	}
}

func TestWireGuardUnderlayEndpointHost(t *testing.T) {
	cases := map[string]string{
		"192.168.91.243:60002":   "192.168.91.243",
		" 192.168.91.243:60002 ": "192.168.91.243",
		"192.168.91.243":         "192.168.91.243",
		"":                       "",
	}
	for in, want := range cases {
		if got := wireGuardUnderlayEndpointHost(in); got != want {
			t.Fatalf("endpoint %q: got %q want %q", in, got, want)
		}
	}
}

func TestParseRouteDevice(t *testing.T) {
	cases := map[string]string{
		"192.168.91.243 via 192.168.91.1 dev ens32 src 192.168.91.201 uid 0": "ens32",
		"default via 10.0.0.1 dev eth0 proto dhcp metric 100":                "eth0",
		"unreachable dev dummy0": "dummy0",
		"":                       "",
	}
	for in, want := range cases {
		if got := parseRouteDevice(in); got != want {
			t.Fatalf("route %q: got %q want %q", in, got, want)
		}
	}
}

func TestWireGuardUserspaceEndpointRouteSeparatesEndpointAndPayload(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()

	var commands []string
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		commands = append(commands, name+" "+strings.Join(args, " "))
		return "", nil
	}

	inst := WireGuardClientInstance{
		Index:      1,
		Namespace:  "sdp-client-test-001",
		Interface:  "wg-test",
		Address:    "10.11.32.7/32",
		Endpoint:   "10.19.174.103:60002",
		AllowedIPs: "10.19.174.103/32,10.255.255.1/32",
	}
	job := &jobrunner.Job{ID: "test-userspace-route", OutputDir: t.TempDir()}
	if err := setupWireGuardUserspaceEndpointRoute(job, inst); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	hostIP, nsIP, _ := wireGuardUnderlayAddresses(inst.Index)
	_, nsVeth := wireGuardUnderlayVethNames(inst.Namespace)
	wants := []string{
		"ip netns exec " + inst.Namespace + " ip route replace 10.19.174.103/32 via " + hostIP + " dev " + nsVeth,
		"ip netns exec " + inst.Namespace + " ip route replace default via " + hostIP + " dev " + nsVeth + " table " + wireGuardUnderlayRouteTable,
		"ip netns exec " + inst.Namespace + " ip rule add from " + nsIP + "/32 lookup " + wireGuardUnderlayRouteTable + " priority " + wireGuardUnderlayRulePriority,
		"ip netns exec " + inst.Namespace + " ip rule add from 10.11.32.7/32 lookup " + wireGuardUserspaceTunnelRouteTable + " priority " + wireGuardUserspaceTunnelRulePriority,
		"ip netns exec " + inst.Namespace + " ip rule add to 10.19.174.103/32 lookup " + wireGuardUserspaceTunnelRouteTable + " priority " + wireGuardUserspaceTunnelRulePriority,
		"ip netns exec " + inst.Namespace + " ip rule add to 10.255.255.1/32 lookup " + wireGuardUserspaceTunnelRouteTable + " priority " + wireGuardUserspaceTunnelRulePriority,
		"ip netns exec " + inst.Namespace + " ip route replace 10.19.174.103/32 dev " + inst.Interface + " table " + wireGuardUserspaceTunnelRouteTable,
		"ip netns exec " + inst.Namespace + " ip route replace 10.255.255.1/32 dev " + inst.Interface + " table " + wireGuardUserspaceTunnelRouteTable,
	}
	for _, want := range wants {
		found := false
		for _, command := range commands {
			if command == want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("command %q was not executed; commands: %v", want, commands)
		}
	}
}

func TestWireGuardUserspaceEndpointRouteRejectsMissingTunnelAddress(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		return "", os.ErrNotExist
	}
	job := &jobrunner.Job{ID: "test-userspace-route-missing-address", OutputDir: t.TempDir()}
	err := setupWireGuardUserspaceEndpointRoute(job, WireGuardClientInstance{
		Index:     1,
		Namespace: "sdp-client-test-001",
		Endpoint:  "10.19.174.103:60002",
	})
	if err == nil || !strings.Contains(err.Error(), "no tunnel address") {
		t.Fatalf("error = %v, want missing tunnel address", err)
	}
}
