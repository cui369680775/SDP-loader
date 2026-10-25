package main

import (
	"fmt"
	"hash/fnv"
	"net"
	"os/exec"
	"regexp"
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
func wireGuardUnderlayAddresses(slot int) (hostIP, nsIP string, ok bool) {
	if slot < 1 || slot > wireGuardUnderlayMaxClients {
		return "", "", false
	}
	index := slot - 1
	third := index / wireGuardUnderlaySlotsPerThirdOctet
	if third > 255 {
		return "", "", false
	}
	fourth := (index % wireGuardUnderlaySlotsPerThirdOctet) * 4
	return fmt.Sprintf("10.253.%d.%d", third, fourth+1), fmt.Sprintf("10.253.%d.%d", third, fourth+2), true
}

// wireGuardUnderlaySlotFor is the underlay slot a client occupies.
//
// The slot used to be the per-job client index, which restarts at 1 for every
// pool. Two live pools on one Agent therefore both claimed 10.253.0.1/30, and
// every `ip addr replace` moved the address to the newest veth: the earlier
// namespaces kept a veth with no address and no route, so their WireGuard
// handshakes never left the box (field symptom: gateway peer present, peer RX
// pinned at 0, probe 100% packet loss). Allocate from a host-wide slot table
// instead, so every live namespace owns its own /30.
func wireGuardUnderlaySlotFor(inst WireGuardClientInstance) int {
	if inst.UnderlaySlot > 0 {
		return inst.UnderlaySlot
	}
	return inst.Index
}

// wireGuardUnderlaySlotReservations closes the read-modify-write race between
// concurrent client provisioning: two workers that both call
// wireGuardUnderlayUsedSlots() before either veth exists would otherwise pick
// the same /30 and the second `ip addr add` would fail with EEXIST. Slots are
// reserved for the duration of one pool build and released afterwards.
var wireGuardUnderlaySlotReservations = struct {
	sync.Mutex
	slots map[int]struct{}
}{slots: map[int]struct{}{}}

// reserveWireGuardUnderlaySlot allocates a slot and marks it taken so that
// parallel provisioning of one pool cannot collide.
func reserveWireGuardUnderlaySlot(preferred int) (int, bool) {
	wireGuardUnderlaySlotReservations.Lock()
	defer wireGuardUnderlaySlotReservations.Unlock()
	if wireGuardUnderlaySlotReservations.slots == nil {
		wireGuardUnderlaySlotReservations.slots = map[int]struct{}{}
	}
	slot, ok := allocateWireGuardUnderlaySlotLocked(preferred)
	if !ok {
		return 0, false
	}
	wireGuardUnderlaySlotReservations.slots[slot] = struct{}{}
	return slot, true
}

// reserveWireGuardUnderlaySlotCached is reserveWireGuardUnderlaySlot with a
// build-scoped `ip -o addr show` cache. Scanning every host address for every
// client is quadratic and was a measurable part of pool creation.
func reserveWireGuardUnderlaySlotCached(preferred int, cache *wireGuardBuildCache) (int, bool) {
	if cache == nil {
		return reserveWireGuardUnderlaySlot(preferred)
	}
	used := cache.slotSet()
	wireGuardUnderlaySlotReservations.Lock()
	defer wireGuardUnderlaySlotReservations.Unlock()
	for slot := range wireGuardUnderlaySlotReservations.slots {
		used[slot] = struct{}{}
	}
	if preferred < 1 {
		preferred = 1
	}
	pick := func(from, to int) (int, bool) {
		for slot := from; slot <= to; slot++ {
			if _, taken := used[slot]; !taken {
				return slot, true
			}
		}
		return 0, false
	}
	slot, ok := pick(preferred, wireGuardUnderlayMaxClients)
	if !ok {
		slot, ok = pick(1, preferred-1)
	}
	if !ok {
		return 0, false
	}
	wireGuardUnderlaySlotReservations.slots[slot] = struct{}{}
	cache.markSlotUsed(slot)
	return slot, true
}

// releaseWireGuardUnderlaySlotCached also drops the slot from the build cache so
// a failed client does not burn an underlay /30 for the rest of the build.
func releaseWireGuardUnderlaySlotCached(slot int, cache *wireGuardBuildCache) {
	releaseWireGuardUnderlaySlot(slot)
	if cache == nil || slot <= 0 {
		return
	}
	cache.clearSlot(slot)
}

// reserveWireGuardUnderlaySlotExact claims one specific slot. It is used when
// the caller pre-assigned the slot before the veth existed, so a parallel
// worker cannot take the same /30 in between.
func reserveWireGuardUnderlaySlotExact(slot int) error {
	if slot <= 0 || slot > wireGuardUnderlayMaxClients {
		return fmt.Errorf("slot %d out of range", slot)
	}
	wireGuardUnderlaySlotReservations.Lock()
	defer wireGuardUnderlaySlotReservations.Unlock()
	if wireGuardUnderlaySlotReservations.slots == nil {
		wireGuardUnderlaySlotReservations.slots = map[int]struct{}{}
	}
	// Idempotent: the caller that pre-assigned this slot already holds the
	// reservation, so claiming it again from inside the setup path must succeed
	// rather than look like a conflict with another client.
	wireGuardUnderlaySlotReservations.slots[slot] = struct{}{}
	return nil
}

// releaseWireGuardUnderlaySlot returns a reservation made by
// reserveWireGuardUnderlaySlot. Callers release on success only after the veth
// exists (from then on wireGuardUnderlayUsedSlots sees it) and always on
// failure.
func releaseWireGuardUnderlaySlot(slot int) {
	if slot <= 0 {
		return
	}
	wireGuardUnderlaySlotReservations.Lock()
	delete(wireGuardUnderlaySlotReservations.slots, slot)
	wireGuardUnderlaySlotReservations.Unlock()
}

// wireGuardUnderlayUsedSlots reads the subnets already bound to live wguh*
// veths so a new client never reuses one.
func wireGuardUnderlayUsedSlots() map[int]struct{} {
	used := make(map[int]struct{})
	out, err := jobrunner.CommandOutput("ip", "-o", "addr", "show")
	if err != nil {
		return used
	}
	re := regexp.MustCompile(`(?m)^\d+:\s+(wguh\S+)\s+.*inet\s+10\.253\.(\d+)\.(\d+)/30`)
	for _, m := range re.FindAllStringSubmatch(out, -1) {
		third, err1 := strconv.Atoi(m[2])
		fourth, err2 := strconv.Atoi(m[3])
		if err1 != nil || err2 != nil {
			continue
		}
		used[third*wireGuardUnderlaySlotsPerThirdOctet+fourth/4+1] = struct{}{}
	}
	return used
}

// allocateWireGuardUnderlaySlot returns the first free underlay slot at or
// after the preferred one, so simultaneous pools on one Agent never collide.
func allocateWireGuardUnderlaySlot(preferred int) (int, bool) {
	wireGuardUnderlaySlotReservations.Lock()
	defer wireGuardUnderlaySlotReservations.Unlock()
	return allocateWireGuardUnderlaySlotLocked(preferred)
}

// allocateWireGuardUnderlaySlotLocked requires
// wireGuardUnderlaySlotReservations to be held and also treats reserved slots
// as taken.
func allocateWireGuardUnderlaySlotLocked(preferred int) (int, bool) {
	used := wireGuardUnderlayUsedSlots()
	for slot := range wireGuardUnderlaySlotReservations.slots {
		used[slot] = struct{}{}
	}
	if preferred < 1 {
		preferred = 1
	}
	for slot := preferred; slot <= wireGuardUnderlayMaxClients; slot++ {
		if _, taken := used[slot]; !taken {
			return slot, true
		}
	}
	for slot := 1; slot < preferred; slot++ {
		if _, taken := used[slot]; !taken {
			return slot, true
		}
	}
	return 0, false
}

// deleteOrphanWireGuardUnderlays removes host veths whose namespace is gone.
// Every pool that was deleted or expired used to leave one wguh* veth behind,
// so the host accumulated dangling links that also held on to their /30.
func deleteOrphanWireGuardUnderlays() int {
	out, err := jobrunner.CommandOutput("ip", "-o", "link", "show", "type", "veth")
	if err != nil {
		return 0
	}
	nsOut, err := jobrunner.CommandOutput("ip", "netns", "list")
	if err != nil {
		return 0
	}
	live := make(map[string]struct{})
	for _, line := range strings.Split(nsOut, "\n") {
		if fields := strings.Fields(line); len(fields) > 0 {
			live[fields[0]] = struct{}{}
		}
	}
	owned := make(map[string]struct{}, len(live))
	for ns := range live {
		if peer, _ := wireGuardUnderlayVethNames(ns); peer != "" {
			owned[peer] = struct{}{}
		}
	}
	removed := 0
	re := regexp.MustCompile(`(?m)^\d+:\s+(wguh[^@\s]+)@if`)
	for _, m := range re.FindAllStringSubmatch(out, -1) {
		if _, keep := owned[m[1]]; keep {
			continue
		}
		if err := jobrunner.CommandOK("ip", "link", "delete", m[1]); err == nil {
			removed++
		}
	}
	return removed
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

// runWireGuardIPBatch folds a list of ip(8) commands into one process.
//
// Every step used to be its own fork/exec, and on a loaded Agent a single
// `ip`/`ip netns exec` spawn costs ~200-400ms because the helper has to enter a
// mount+network namespace. The underlay alone is seven such steps, which
// measured ~2s per client and dominated pool creation. `ip -batch` runs the
// same commands in one process against one netlink socket.
//
// The batch is deliberately not run with -force: if any line fails we fall back
// to executing the commands one by one so the caller still gets the exact
// command and error, and any partially applied state is repaired by the
// idempotent (`replace`) commands that follow.
func runWireGuardIPBatch(job *jobrunner.Job, prefix []string, commands [][]string) error {
	if len(commands) == 0 {
		return nil
	}
	var script strings.Builder
	for _, command := range commands {
		// Callers hand over either bare subcommands ("route replace ...") or
		// full argv ("ip route replace ..."); `ip -batch` reads subcommands, so
		// drop a leading "ip".
		line := command
		if len(line) > 0 && line[0] == "ip" {
			line = line[1:]
		}
		script.WriteString(strings.Join(line, " "))
		script.WriteString("\n")
	}
	args := append([]string{}, prefix...)
	// Inside a namespace the batch must run as `ip netns exec NS ip -batch -`:
	// without the inner `ip`, `ip netns exec` would try to execute "-batch".
	if len(args) > 0 {
		args = append(args, "ip")
	}
	args = append(args, "-batch", "-")
	cmd := exec.Command("ip", args...)
	cmd.Stdin = strings.NewReader(script.String())
	jobrunner.AppendJobLog(job, fmt.Sprintf("$ ip %s -batch <(%d commands)", strings.Join(prefix, " "), len(commands)))
	out, err := cmd.CombinedOutput()
	if err == nil {
		return nil
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] ip batch failed (%v): %s; retrying one command at a time", err, strings.TrimSpace(string(out))))
	// `ip -batch` stops at the first failing line and reports it as
	// "Command failed -:N". Every line before N was already applied, and some of
	// them are not idempotent (`ip rule add` answers "File exists" on a second
	// run), so the fallback must resume at the failure instead of replaying the
	// whole batch. Replaying it turned one bad line into a hard failure of the
	// whole client.
	resume := 0
	if match := ipBatchFailureLine.FindStringSubmatch(string(out)); match != nil {
		if line, convErr := strconv.Atoi(match[1]); convErr == nil && line > 0 && line <= len(commands) {
			resume = line - 1
		}
	}
	for _, command := range commands[resume:] {
		full := append(append([]string{}, prefix...), command...)
		if runErr := jobrunner.RunJobCommand(job, "ip", full...); runErr != nil {
			return runErr
		}
	}
	return nil
}

// ipBatchFailureLine matches the line `ip -batch` names when a command fails.
var ipBatchFailureLine = regexp.MustCompile(`Command failed -:(\d+)`)

// partitionUnderlayNamespaceSteps splits the namespace-side underlay steps into
// the ones `ip -batch` can execute and the ones it cannot.
//
// `ip -batch` only accepts ip(8) subcommands. The kernel-mode underlay ends with
// `ip netns exec NS wg set <if> fwmark 51820`, and handing that line to the
// batch makes ip abort with `Object "wg" is unknown`. Because a batch failure
// fails the client, every kernel-mode pool came up empty while the userspace
// path (which has no such step) stayed healthy. Steps whose inner program is not
// `ip` are therefore deferred and run as their own process after the batch.
func partitionUnderlayNamespaceSteps(steps [][]string) (batch, deferred [][]string) {
	batch = make([][]string, 0, len(steps))
	deferred = make([][]string, 0, 1)
	for _, step := range steps {
		inNamespace := len(step) >= 5 && step[0] == "ip" && step[1] == "netns" && step[2] == "exec"
		switch {
		case inNamespace && step[4] == "ip":
			batch = append(batch, step[4:])
		case inNamespace:
			deferred = append(deferred, step)
		default:
			batch = append(batch, step)
		}
	}
	return batch, deferred
}

// setupWireGuardClientUnderlay gives the namespace a way out: veth pair,
// underlay IPs, a table-100 default route inside the namespace, an fwmark
// rule, the WireGuard fwmark itself, host forwarding, and the masquerade rule
// that lets the far end answer packets sourced from the underlay subnet.
// Only WireGuard transport traffic is marked, so tunnel payloads (iperf3 to
// the target service) keep going through wg-sdpN.
func setupWireGuardClientUnderlay(job *jobrunner.Job, inst WireGuardClientInstance, userspace ...bool) error {
	return setupWireGuardClientUnderlayWithCache(job, inst, nil, len(userspace) > 0 && userspace[0])
}

// setupWireGuardClientUnderlayWithCache is setupWireGuardClientUnderlay with a
// build-scoped cache for the host-wide steps (uplink lookup, ip_forward,
// FORWARD/MASQUERADE rules). Passing nil keeps the historical per-client
// behaviour, which the unit tests rely on.
func setupWireGuardClientUnderlayWithCache(job *jobrunner.Job, inst WireGuardClientInstance, cache *wireGuardBuildCache, userspaceMode bool) error {
	hostVeth, nsVeth := wireGuardUnderlayVethNames(inst.Namespace)
	if hostVeth == "" {
		return fmt.Errorf("underlay: namespace is empty")
	}
	// A caller that already reserved a slot (parallel pool provisioning) must
	// keep it: re-allocating here would hand out a different /30 than the one
	// held in inst.UnderlaySlot, so the namespace route and the host veth would
	// describe two different subnets and the client would come up unroutable.
	slot := wireGuardUnderlaySlotFor(inst)
	if slot <= 0 {
		return fmt.Errorf("underlay: client index %d has no slot", inst.Index)
	}
	if err := reserveWireGuardUnderlaySlotExact(slot); err != nil {
		return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
	}
	hostIP, nsIP, ok := wireGuardUnderlayAddresses(slot)
	if !ok {
		return fmt.Errorf("underlay: slot %d exceeds the %d-client plan (%s)", slot, wireGuardUnderlayMaxClients, wireGuardUnderlayNet)
	}
	uplink := cache.uplinkFor(inst.Endpoint)
	if uplink == "" {
		return fmt.Errorf("underlay: cannot determine uplink interface for endpoint %s", inst.Endpoint)
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("underlay %s: slot %d veth %s/%s subnet %s/30-%s/30 uplink %s fwmark %s table %s",
		inst.Namespace, slot, hostVeth, nsVeth, hostIP, nsIP, uplink, wireGuardUnderlayFwMark, wireGuardUnderlayRouteTable))

	// Idempotent: a leftover host side from an earlier run (crash, or a TTL
	// sweep that only removed the namespace) must go before the new pair.
	if cache.vethExists(hostVeth) {
		_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
	}

	steps := [][]string{
		{"ip", "link", "add", hostVeth, "type", "veth", "peer", "name", nsVeth},
		{"ip", "link", "set", hostVeth, "up"},
		{"ip", "addr", "replace", hostIP + "/30", "dev", hostVeth},
		{"ip", "link", "set", nsVeth, "netns", inst.Namespace},
		{"ip", "netns", "exec", inst.Namespace, "ip", "addr", "replace", nsIP + "/30", "dev", nsVeth},
		{"ip", "netns", "exec", inst.Namespace, "ip", "link", "set", nsVeth, "up"},
		{"ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", "default", "via", hostIP, "dev", nsVeth},
	}
	if cache == nil {
		// Legacy per-client path (unit tests assert the exact command list).
		steps = append(steps[:len(steps)-1],
			[]string{"sysctl", "-q", "-w", "net.ipv4.ip_forward=1"},
			steps[len(steps)-1],
		)
	}
	if !userspaceMode {
		steps = append(steps,
			[]string{"ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", "default", "via", hostIP, "dev", nsVeth, "table", wireGuardUnderlayRouteTable},
			[]string{"ip", "netns", "exec", inst.Namespace, "ip", "rule", "add", "fwmark", wireGuardUnderlayFwMark, "lookup", wireGuardUnderlayRouteTable, "priority", wireGuardUnderlayRulePriority},
			[]string{"ip", "netns", "exec", inst.Namespace, "wg", "set", inst.Interface, "fwmark", wireGuardUnderlayFwMark},
		)
	}
	if cache == nil {
		// Legacy path (unit tests assert the exact command list).
		for _, cmd := range steps {
			if err := jobrunner.RunJobCommand(job, cmd[0], cmd[1:]...); err != nil {
				_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
				return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
			}
		}
	} else {
		// Each of these used to be its own fork/exec, and a single
		// `ip netns exec` spawn costs hundreds of milliseconds on a loaded
		// Agent. Run the host side and the namespace side as one `ip` process
		// each.
		hostSteps := steps[:4]
		nsSteps := steps[4:]
		if err := runWireGuardIPBatch(job, nil, hostSteps); err != nil {
			_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
			return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
		}
		nsBatch, deferred := partitionUnderlayNamespaceSteps(nsSteps)
		if len(nsBatch) > 0 {
			if err := runWireGuardIPBatch(job, []string{"netns", "exec", inst.Namespace}, nsBatch); err != nil {
				_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
				return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
			}
		}
		for _, step := range deferred {
			if err := jobrunner.RunJobCommand(job, step[0], step[1:]...); err != nil {
				_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
				return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
			}
		}
	}
	if err := cache.ensureHostPrepared(job, uplink); err != nil {
		_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
		return fmt.Errorf("underlay %s: %w", inst.Namespace, err)
	}
	return nil
}

// ensureWireGuardUnderlayHostRules applies the host-wide underlay plumbing.
// Callers that build many namespaces should run this once per pool through
// wireGuardBuildCache.ensureHostPrepared instead of once per client.
func ensureWireGuardUnderlayHostRules(job *jobrunner.Job, uplink string) error {
	if err := jobrunner.RunJobCommand(job, "sysctl", "-q", "-w", "net.ipv4.ip_forward=1"); err != nil {
		return err
	}
	if err := ensureWireGuardUnderlayForwarding(job, uplink); err != nil {
		return err
	}
	return ensureWireGuardUnderlayMasquerade(job, uplink)
}

func setupWireGuardUserspaceEndpointRoute(job *jobrunner.Job, inst WireGuardClientInstance, cache ...*wireGuardBuildCache) error {
	var buildCache *wireGuardBuildCache
	if len(cache) > 0 {
		buildCache = cache[0]
	}
	endpointHost := wireGuardUnderlayEndpointHost(inst.Endpoint)
	parsed := net.ParseIP(endpointHost)
	if parsed == nil {
		return fmt.Errorf("underlay: endpoint host %s is not an IP address", endpointHost)
	}
	hostIP, nsIP, ok := wireGuardUnderlayAddresses(wireGuardUnderlaySlotFor(inst))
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
	if buildCache == nil {
		for _, command := range commands {
			if err := jobrunner.RunJobCommand(job, command[0], command[1:]...); err != nil {
				return err
			}
		}
		return nil
	}
	// Same reasoning as the underlay: every `ip netns exec` spawn costs
	// hundreds of milliseconds, and this route set is 4+2*len(allowedIPs)
	// commands per client.
	batch := make([][]string, 0, len(commands))
	for _, command := range commands {
		if len(command) >= 5 && command[0] == "ip" && command[1] == "netns" && command[2] == "exec" {
			batch = append(batch, command[4:])
			continue
		}
		batch = append(batch, command)
	}
	return runWireGuardIPBatch(job, []string{"netns", "exec", inst.Namespace}, batch)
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
	_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", hostVeth)
}
