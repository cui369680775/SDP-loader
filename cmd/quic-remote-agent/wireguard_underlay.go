package main

import (
	"fmt"
	"hash/fnv"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/jobrunner"
)

// A WireGuard client namespace is a sealed island: it holds the wg interface
// and nothing else, so the handshake packets WireGuard sends to the endpoint
// have no route off the box -- the only path is the tunnel itself, the kernel
// drops them in a routing loop, and the peer never sees a handshake. The
// underlay below is the missing half of the namespace: a veth pair that gives
// the namespace a real way out, plus a fwmark rule that keeps ONLY WireGuard
// transport packets on it. Everything else -- most importantly the traffic a
// load test generates -- stays on wg-sdpN and crosses the tunnel.
const (
	// wireGuardUnderlayFwMark tags WireGuard transport packets (handshake,
	// keepalive, encrypted data) so the policy rule can route them via the
	// veth while untagged traffic keeps using the main table.
	wireGuardUnderlayFwMark = "51820"
	// wireGuardUnderlayRouteTable holds the namespace default route via the
	// host end of the veth pair; it is consulted for marked packets only.
	wireGuardUnderlayRouteTable = "100"
	// wireGuardUserspaceTunnelRouteTable keeps tunnel payload routes separate
	// from the endpoint route required by wireguard-go.
	wireGuardUserspaceTunnelRouteTable = "200"
	// wireGuardUnderlayRulePriority places the fwmark rule ahead of the main
	// table (priority 32766) for marked packets only.
	wireGuardUnderlayRulePriority        = "100"
	wireGuardUserspaceTunnelRulePriority = "110"
	// wireGuardUnderlayNet is the aggregate underlay network; the masquerade
	// rule covers it wholesale so a new client needs no extra NAT rule.
	wireGuardUnderlayNet = "10.253.0.0/16"
	// wireGuardUnderlaySlotsPerThirdOctet is how many /30s fit in one third
	// octet (256/4 = 64); total capacity is 64*256 = 16384 clients.
	wireGuardUnderlaySlotsPerThirdOctet = 64
	wireGuardUnderlayMaxClients         = 16384
)

// wireGuardUnderlayVethNames derives both ends of the underlay veth pair from
// the namespace name alone. Cleanup (TTL sweep, pool delete) only knows the
// namespace, so the names cannot depend on anything else; a hash keeps them
// inside the 15-character interface-name limit no matter how long the
// configured namespace prefix is.
func wireGuardUnderlayVethNames(namespace string) (hostSide, nsSide string) {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" {
		return "", ""
	}
	sum := fnv.New32a()
	_, _ = sum.Write([]byte(namespace))
	suffix := strconv.FormatUint(uint64(sum.Sum32()), 36)
	for len(suffix) < 7 {
		suffix = "0" + suffix
	}
	return "wguh" + suffix, "wgun" + suffix
}

// wireGuardUnderlayAddresses maps a client index onto its own /30 underlay
// subnet: 10.253.<third>.<fourth*4>/30 with the host at .1 and the namespace
// at .2. One subnet per client keeps namespaces independent and makes the
// topology readable when debugging on the host.
func wireGuardUnderlayAddresses(index int) (hostIP, nsIP string, ok bool) {
	if index < 1 || index > wireGuardUnderlayMaxClients {
		return "", "", false
	}
	slot := index - 1
	third := slot / wireGuardUnderlaySlotsPerThirdOctet
	if third > 255 {
		return "", "", false
	}
	fourth := (slot % wireGuardUnderlaySlotsPerThirdOctet) * 4
	return fmt.Sprintf("10.253.%d.%d", third, fourth+1), fmt.Sprintf("10.253.%d.%d", third, fourth+2), true
}

// wireGuardUnderlayEndpointHost strips the ":port" from the endpoint so the
// host can look up which physical interface reaches the gateway.
func wireGuardUnderlayEndpointHost(endpoint string) string {
	endpoint = strings.TrimSpace(endpoint)
	if endpoint == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(endpoint); err == nil {
		return strings.Trim(host, "[]")
	}
	return strings.Trim(endpoint, "[]")
}

// routeDeviceForIP asks the routing table which interface would reach an
// address, so no interface name is hardcoded anywhere (ens32 on one host,
// eth0 on another).
func routeDeviceForIP(ip string) string {
	out, err := jobrunner.CommandOutput("ip", "route", "get", ip)
	if err != nil {
		return ""
	}
	return parseRouteDevice(out)
}

func parseRouteDevice(routeOutput string) string {
	fields := strings.Fields(routeOutput)
	for i, f := range fields {
		if f == "dev" && i+1 < len(fields) {
			return fields[i+1]
		}
	}
	return ""
}

// wireGuardUnderlayUplinkInterface finds the physical interface that reaches
// the WireGuard endpoint: the endpoint route first, the default route as
// fallback.
func wireGuardUnderlayUplinkInterface(endpoint string) string {
	if host := wireGuardUnderlayEndpointHost(endpoint); host != "" && net.ParseIP(host) != nil {
		if dev := routeDeviceForIP(host); dev != "" {
			return dev
		}
	}
	out, err := jobrunner.CommandOutput("ip", "route", "show", "default")
	if err != nil {
		return ""
	}
	return parseRouteDevice(out)
}

// setupWireGuardClientUnderlay gives the namespace a way out: veth pair,
// underlay IPs, a table-100 default route inside the namespace, an fwmark
// rule, the WireGuard fwmark itself, host forwarding, and the masquerade rule
// that lets the far end answer packets sourced from the underlay subnet.
// Only WireGuard transport traffic is marked, so tunnel payloads (iperf3 to
// the target service) keep going through wg-sdpN.
func setupWireGuardClientUnderlay(job *jobrunner.Job, inst WireGuardClientInstance, userspace ...bool) error {
	userspaceMode := len(userspace) > 0 && userspace[0]
	hostVeth, nsVeth := wireGuardUnderlayVethNames(inst.Namespace)
	if hostVeth == "" {
		return fmt.Errorf("underlay: namespace is empty")
	}
	hostIP, nsIP, ok := wireGuardUnderlayAddresses(inst.Index)
	if !ok {
		return fmt.Errorf("underlay: client index %d exceeds the %d-client plan (%s)", inst.Index, wireGuardUnderlayMaxClients, wireGuardUnderlayNet)
	}
	uplink := wireGuardUnderlayUplinkInterface(inst.Endpoint)
	if uplink == "" {
		return fmt.Errorf("underlay: cannot determine uplink interface for endpoint %s", inst.Endpoint)
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("underlay %s: veth %s/%s subnet %s/30-%s/30 uplink %s fwmark %s table %s",
		inst.Namespace, hostVeth, nsVeth, hostIP, nsIP, uplink, wireGuardUnderlayFwMark, wireGuardUnderlayRouteTable))

	// Idempotent: a leftover host side from an earlier run (crash, or a TTL
	// sweep that only removed the namespace) must go before the new pair.
	_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)

	steps := [][]string{
		{"ip", "link", "add", hostVeth, "type", "veth", "peer", "name", nsVeth},
		{"ip", "link", "set", hostVeth, "up"},
		{"ip", "addr", "replace", hostIP + "/30", "dev", hostVeth},
		{"ip", "link", "set", nsVeth, "netns", inst.Namespace},
		{"ip", "netns", "exec", inst.Namespace, "ip", "addr", "replace", nsIP + "/30", "dev", nsVeth},
		{"ip", "netns", "exec", inst.Namespace, "ip", "link", "set", nsVeth, "up"},
		{"ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", "default", "via", hostIP, "dev", nsVeth},
		{"sysctl", "-q", "-w", "net.ipv4.ip_forward=1"},
	}
	if !userspaceMode {
		steps = append(steps,
			[]string{"ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", "default", "via", hostIP, "dev", nsVeth, "table", wireGuardUnderlayRouteTable},
			[]string{"ip", "netns", "exec", inst.Namespace, "ip", "rule", "add", "fwmark", wireGuardUnderlayFwMark, "lookup", wireGuardUnderlayRouteTable, "priority", wireGuardUnderlayRulePriority},
			[]string{"ip", "netns", "exec", inst.Namespace, "wg", "set", inst.Interface, "fwmark", wireGuardUnderlayFwMark},
		)
	}
	for _, cmd := range steps {
		if err := jobrunner.RunJobCommand(job, cmd[0], cmd[1:]...); err != nil {
			_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
			return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
		}
	}
	if err := ensureWireGuardUnderlayForwarding(job, uplink); err != nil {
		_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
		return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
	}
	if err := ensureWireGuardUnderlayMasquerade(job, uplink); err != nil {
		_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
		return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
	}
	return nil
}

func setupWireGuardUserspaceEndpointRoute(job *jobrunner.Job, inst WireGuardClientInstance) error {
	endpointHost := wireGuardUnderlayEndpointHost(inst.Endpoint)
	parsed := net.ParseIP(endpointHost)
	if parsed == nil {
		return fmt.Errorf("underlay: endpoint host %s is not an IP address", endpointHost)
	}
	hostIP, nsIP, ok := wireGuardUnderlayAddresses(inst.Index)
	if !ok {
		return fmt.Errorf("underlay: client index %d exceeds the %d-client plan (%s)", inst.Index, wireGuardUnderlayMaxClients, wireGuardUnderlayNet)
	}
	_, nsVeth := wireGuardUnderlayVethNames(inst.Namespace)
	prefix := endpointHost + "/32"
	if parsed.To4() == nil {
		prefix = endpointHost + "/128"
	}
	tunnelAddress := normalizeCIDRAddress(inst.Address)
	if tunnelAddress == "" {
		return fmt.Errorf("underlay: client %d has no tunnel address", inst.Index)
	}
	commands := [][]string{
		{"ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", prefix, "via", hostIP, "dev", nsVeth},
		{"ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", "default", "via", hostIP, "dev", nsVeth, "table", wireGuardUnderlayRouteTable},
		{"ip", "netns", "exec", inst.Namespace, "ip", "rule", "add", "from", nsIP + "/32", "lookup", wireGuardUnderlayRouteTable, "priority", wireGuardUnderlayRulePriority},
		{"ip", "netns", "exec", inst.Namespace, "ip", "rule", "add", "from", tunnelAddress, "lookup", wireGuardUserspaceTunnelRouteTable, "priority", wireGuardUserspaceTunnelRulePriority},
	}
	for _, route := range splitAllowedIPs(inst.AllowedIPs) {
		// The endpoint may also be a business target. A source-only rule is
		// insufficient because iperf3 does not bind the tunnel address; an
		// unbound payload would otherwise follow the main-table endpoint route.
		// Transport packets sourced from the underlay address are caught by the
		// higher-priority table-100 rule above and still leave through the veth.
		commands = append(commands, []string{"ip", "netns", "exec", inst.Namespace, "ip", "rule", "add", "to", route, "lookup", wireGuardUserspaceTunnelRouteTable, "priority", wireGuardUserspaceTunnelRulePriority})
		commands = append(commands, []string{"ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", route, "dev", inst.Interface, "table", wireGuardUserspaceTunnelRouteTable})
	}
	for _, command := range commands {
		if err := jobrunner.RunJobCommand(job, command[0], command[1:]...); err != nil {
			return err
		}
	}
	return nil
}

// createWireGuardClientBatch runs up to 32 workers in parallel and every one of
// them reaches the masquerade setup below. Without a mutex they race on the
// check-then-add of the SAME shared rule: all of them can observe it as absent
// and then all append it, while each iptables call also fights every other
// process on the host for the xtables lock (exit status 4). Serialize the whole
// check-then-add so the rule is added exactly once, and let iptables wait for
// the lock instead of failing instantly.
var wireGuardMasqueradeMu sync.Mutex

// wireGuardIptablesArgs prefixes every iptables invocation with -w so the call
// waits up to wireGuardIptablesWaitSec for the xtables lock to be released
// instead of aborting with "Another app is currently holding the xtables lock".
const (
	wireGuardIptablesWaitSec = "15"
	wireGuardMasqueradeTries = 3
)

func wireGuardIptablesArgs(rest ...string) []string {
	return append([]string{"-w", wireGuardIptablesWaitSec}, rest...)
}

// ensureWireGuardUnderlayForwarding opens the aggregate underlay path used by
// all client namespaces. Hosts with a default FORWARD DROP policy otherwise
// drop the tunnel packets even though INPUT and the WireGuard handshake are healthy.
var wireGuardForwardMu sync.Mutex

func ensureWireGuardUnderlayForwarding(job *jobrunner.Job, uplink string) error {
	wireGuardForwardMu.Lock()
	defer wireGuardForwardMu.Unlock()
	forward := wireGuardIptablesArgs("-C", "FORWARD", "-s", wireGuardUnderlayNet, "-o", uplink, "-j", "ACCEPT")
	if err := jobrunner.CommandOK("iptables", forward...); err != nil {
		add := wireGuardIptablesArgs("-I", "FORWARD", "1", "-s", wireGuardUnderlayNet, "-o", uplink, "-j", "ACCEPT")
		if err := jobrunner.RunJobCommand(job, "iptables", add...); err != nil {
			return fmt.Errorf("forward underlay %s -> %s: %w", wireGuardUnderlayNet, uplink, err)
		}
	}
	returnRule := wireGuardIptablesArgs("-C", "FORWARD", "-i", uplink, "-d", wireGuardUnderlayNet, "-j", "ACCEPT")
	if err := jobrunner.CommandOK("iptables", returnRule...); err != nil {
		add := wireGuardIptablesArgs("-I", "FORWARD", "1", "-i", uplink, "-d", wireGuardUnderlayNet, "-j", "ACCEPT")
		if err := jobrunner.RunJobCommand(job, "iptables", add...); err != nil {
			return fmt.Errorf("forward return %s -> %s: %w", uplink, wireGuardUnderlayNet, err)
		}
	}
	return nil
}

// ensureWireGuardUnderlayMasquerade makes the underlay subnet routable from
// the outside: without SNAT the gateway answers to 10.253.x.2, which it has
// no route for, and the tunnel stays one-way. The rule covers the whole
// underlay aggregate and is added at most once.
func ensureWireGuardUnderlayMasquerade(job *jobrunner.Job, uplink string) error {
	wireGuardMasqueradeMu.Lock()
	defer wireGuardMasqueradeMu.Unlock()
	check := wireGuardIptablesArgs("-t", "nat", "-C", "POSTROUTING", "-s", wireGuardUnderlayNet, "-o", uplink, "-j", "MASQUERADE")
	if err := jobrunner.CommandOK("iptables", check...); err == nil {
		return nil
	}
	add := wireGuardIptablesArgs("-t", "nat", "-A", "POSTROUTING", "-s", wireGuardUnderlayNet, "-o", uplink, "-j", "MASQUERADE")
	var lastErr error
	for attempt := 0; attempt < wireGuardMasqueradeTries; attempt++ {
		if attempt > 0 {
			// Another process may have added the rule while we backed off, so
			// re-check before appending a duplicate.
			if err := jobrunner.CommandOK("iptables", check...); err == nil {
				return nil
			}
			time.Sleep(time.Duration(attempt) * 300 * time.Millisecond)
		}
		if lastErr = jobrunner.RunJobCommand(job, "iptables", add...); lastErr == nil {
			return nil
		}
	}
	return fmt.Errorf("masquerade underlay %s out %s: %w", wireGuardUnderlayNet, uplink, lastErr)
}

// deleteWireGuardUnderlay removes the host side of the namespace underlay
// pair. Deleting the namespace takes the namespace side with it, but the
// host side survives, so TTL cleanup and pool deletion must drop it
// explicitly or the host accumulates one dangling veth per expired client.
func deleteWireGuardUnderlay(job *jobrunner.Job, namespace string) {
	hostVeth, _ := wireGuardUnderlayVethNames(namespace)
	if hostVeth == "" {
		return
	}
	if uplink := wireGuardUnderlayUplinkInterface(""); uplink != "" {
	}
	_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
}
