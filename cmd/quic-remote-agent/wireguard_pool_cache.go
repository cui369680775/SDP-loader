package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/jobrunner"
)

// wireGuardBuildCache memoises the host-level work that is identical for every
// client in one pool build:
//
//   - `ip route get <endpoint>` to discover the uplink interface,
//   - `sysctl -w net.ipv4.ip_forward=1`,
//   - the two aggregate FORWARD accept probes and the POSTROUTING MASQUERADE
//     probe (three iptables invocations, each serialised on the xtables lock),
//   - `ip -o addr show` / `ip netns list` / `ip -o link show type veth`
//     snapshots used to keep slots and cleanup collision free.
//
// Those were re-run per client. On an Agent where each shell step costs tens of
// milliseconds that alone bounded pool creation to roughly one namespace per
// second no matter how many workers ran. The cache is scoped to one pool build,
// so a rule removed between pools is still re-checked on the next build.
type wireGuardBuildCache struct {
	mu       sync.Mutex
	uplinks  map[string]string
	prepared map[string]bool
	prepCh   map[string]chan struct{}
	slots    map[int]struct{}
	slotsSet bool
	pools    []wireGuardExistingPool
	poolsSet bool
	veths    map[string]struct{}
	vethsSet bool
	netns    map[string]struct{}
	netnsSet bool
	// startedAt is the build epoch used to place each client on a timeline.
	startedAt time.Time
}

func newWireGuardBuildCache() *wireGuardBuildCache {
	return &wireGuardBuildCache{
		uplinks:  map[string]string{},
		prepared: map[string]bool{},
		prepCh:   map[string]chan struct{}{},
		slots:    map[int]struct{}{},
		veths:    map[string]struct{}{},
		netns:    map[string]struct{}{},
		startedAt: time.Now(),
	}
}

// uplinkFor resolves (and remembers) the physical interface that reaches the
// endpoint. The endpoint is constant for a pool, so one lookup is enough.
func (c *wireGuardBuildCache) uplinkFor(endpoint string) string {
	if c == nil {
		return wireGuardUnderlayUplinkInterface(endpoint)
	}
	key := wireGuardUnderlayEndpointHost(endpoint)
	c.mu.Lock()
	if key != "" {
		if cached, ok := c.uplinks[key]; ok {
			c.mu.Unlock()
			return cached
		}
	}
	c.mu.Unlock()
	uplink := wireGuardUnderlayUplinkInterface(endpoint)
	if uplink != "" && key != "" {
		c.mu.Lock()
		c.uplinks[key] = uplink
		c.mu.Unlock()
	}
	return uplink
}

// ensureHostPrepared applies the once-per-host underlay plumbing (ip_forward,
// FORWARD accept rules, MASQUERADE) a single time per build. The in-flight
// channel makes it single-flight: without it every worker observed "not
// prepared yet" at the same moment and serialised through the iptables mutex.
func (c *wireGuardBuildCache) ensureHostPrepared(job *jobrunner.Job, uplink string) error {
	if c == nil {
		return ensureWireGuardUnderlayHostRules(job, uplink)
	}
	c.mu.Lock()
	if c.prepared[uplink] {
		c.mu.Unlock()
		return nil
	}
	if ch, inflight := c.prepCh[uplink]; inflight {
		c.mu.Unlock()
		<-ch
		c.mu.Lock()
		done := c.prepared[uplink]
		c.mu.Unlock()
		if done {
			return nil
		}
		return ensureWireGuardUnderlayHostRules(job, uplink)
	}
	ch := make(chan struct{})
	c.prepCh[uplink] = ch
	c.mu.Unlock()

	err := ensureWireGuardUnderlayHostRules(job, uplink)
	c.mu.Lock()
	if err == nil {
		c.prepared[uplink] = true
	}
	delete(c.prepCh, uplink)
	close(ch)
	c.mu.Unlock()
	return err
}

// slotSet returns a copy of the underlay slots already in use. The snapshot is
// read once per build; reservations are merged by the caller.
func (c *wireGuardBuildCache) slotSet() map[int]struct{} {
	c.mu.Lock()
	if !c.slotsSet {
		c.mu.Unlock()
		used := wireGuardUnderlayUsedSlots()
		c.mu.Lock()
		for slot := range used {
			c.slots[slot] = struct{}{}
		}
		c.slotsSet = true
	}
	out := make(map[int]struct{}, len(c.slots))
	for slot := range c.slots {
		out[slot] = struct{}{}
	}
	c.mu.Unlock()
	return out
}

func (c *wireGuardBuildCache) markSlotUsed(slot int) {
	if c == nil || slot <= 0 {
		return
	}
	c.mu.Lock()
	c.slots[slot] = struct{}{}
	c.mu.Unlock()
}

func (c *wireGuardBuildCache) clearSlot(slot int) {
	if c == nil || slot <= 0 {
		return
	}
	c.mu.Lock()
	delete(c.slots, slot)
	c.mu.Unlock()
}

// cachedPools returns the pool index, memoised for the duration of one build.
func (c *wireGuardBuildCache) cachedPools() ([]wireGuardExistingPool, bool) {
	if c == nil {
		return nil, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.poolsSet {
		return nil, false
	}
	return c.pools, true
}

func (c *wireGuardBuildCache) storePools(pools []wireGuardExistingPool) {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.pools = pools
	c.poolsSet = true
	c.mu.Unlock()
}

// vethExists answers whether a leftover host-side veth is present, with one
// `ip -o link show type veth` scan per build instead of one probe per client.
// A nil cache keeps the conservative "assume it exists" behaviour.
func (c *wireGuardBuildCache) vethExists(name string) bool {
	if c == nil {
		return true
	}
	c.mu.Lock()
	if !c.vethsSet {
		c.mu.Unlock()
		out, err := jobrunner.CommandOutput("ip", "-o", "link", "show", "type", "veth")
		c.mu.Lock()
		if err == nil {
			for _, line := range strings.Split(out, "\n") {
				fields := strings.Fields(line)
				if len(fields) < 2 {
					continue
				}
				c.veths[strings.SplitN(fields[1], "@", 2)[0]] = struct{}{}
			}
			c.vethsSet = true
		}
	}
	_, ok := c.veths[name]
	c.mu.Unlock()
	return ok
}

// namespaceExists answers whether a namespace was present when the build
// started. Pool prefixes are job-scoped, so a fresh pool normally has none:
// skipping the per-client purge removes an `ip netns list` exec per client and,
// more importantly, keeps parallel workers out of the destructive purge path
// for namespaces that do not exist.
func (c *wireGuardBuildCache) namespaceExists(name string) bool {
	if c == nil {
		return true
	}
	c.mu.Lock()
	if !c.netnsSet {
		c.mu.Unlock()
		out, err := jobrunner.CommandOutput("ip", "netns", "list")
		c.mu.Lock()
		if err == nil {
			for _, line := range strings.Split(out, "\n") {
				fields := strings.Fields(line)
				if len(fields) > 0 {
					c.netns[fields[0]] = struct{}{}
				}
			}
			c.netnsSet = true
		}
	}
	_, ok := c.netns[name]
	c.mu.Unlock()
	return ok
}

// wireGuardProvisionTiming is the per-client breakdown written to
// output/provision_timings.jsonl. It is the evidence used to decide which step
// of pool creation is worth optimising, and it stays in the job output so a
// later investigation does not have to re-instrument the Agent.
type wireGuardProvisionTiming struct {
	Client        int    `json:"client"`
	TotalMs       int64  `json:"total_ms"`
	// StartMs/EndMs are offsets from the first provisioning start of the build.
	// They show whether workers actually overlap; a serialised build has
	// non-overlapping intervals even though TotalMs looks healthy.
	StartMs       int64  `json:"start_ms,omitempty"`
	EndMs         int64  `json:"end_ms,omitempty"`
	PurgeMs       int64  `json:"purge_ms,omitempty"`
	NamespaceMs   int64  `json:"namespace_ms,omitempty"`
	UnderlayMs    int64  `json:"underlay_ms,omitempty"`
	DaemonMs      int64  `json:"daemon_ms,omitempty"`
	ConfigureMs   int64  `json:"configure_ms,omitempty"`
	RouteMs       int64  `json:"route_ms,omitempty"`
	VerifyMs      int64  `json:"verify_ms,omitempty"`
	WireGuardMode string `json:"wireguard_mode,omitempty"`
	Error         string `json:"error,omitempty"`
}

var wireGuardProvisionTimingMu sync.Mutex

func appendWireGuardProvisionTiming(outputDir string, timing wireGuardProvisionTiming) {
	if outputDir == "" {
		return
	}
	line, err := json.Marshal(timing)
	if err != nil {
		return
	}
	wireGuardProvisionTimingMu.Lock()
	defer wireGuardProvisionTimingMu.Unlock()
	f, err := os.OpenFile(filepath.Join(outputDir, "provision_timings.jsonl"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(line, '\n'))
}

func provisionTimingSince(start time.Time) int64 {
	return time.Since(start).Milliseconds()
}
