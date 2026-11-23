// Package contract holds the single source of truth for cross-environment
// performance measurements.
//
// Historically the same rules lived in three places: tools/perf_contract.js
// (reporting scripts), gui-modern constants, and ad-hoc values inside the Go
// loaders. Changing one left the others stale, which is how the iperf3 port
// drifted to 10022/10027 while RBAC only ever authorised 10021/10022.
//
// Everything that decides "which port", "which ladder", "which unit" or
// "when to stop" must be read from here.
package contract

import (
	"fmt"
	"strings"
	"sync"
)

// Version identifies the measurement contract. It changes whenever a rule that
// affects comparability across environments changes.
const Version = "v5-2026-10-21"

// ContractJSON is the machine-readable form served at /api/contract and read by
// tools/perf_contract.js. Keeping it here means a report script comparing
// numbers cannot silently use a different port or ladder than the loader did.
type ContractJSON struct {
	Version      string           `json:"version"`
	Ports        map[string]int   `json:"ports"`
	Environments []Environment    `json:"environments"`
	LoadAgents   []string         `json:"load_agents"`
	Ladders      map[string][]int `json:"ladders"`
	Specialties  []string         `json:"specialties"`
	Tunnel       TunnelContract   `json:"tunnel"`
	Redline      ResourceRedline  `json:"redline"`
}

type TunnelContract struct {
	Parallelism []int `json:"parallelism"`
	DurationSec int   `json:"duration_sec"`
}

// Snapshot returns the contract in a stable shape for HTTP and for scripts.
func Snapshot() ContractJSON {
	ladders := make(map[string][]int, len(Ladders))
	for specialty, steps := range Ladders {
		ladders[specialty] = append([]int(nil), steps...)
	}
	return ContractJSON{
		Version:      Version,
		Ports:        map[string]int{"iperf": IperfPort, "mock": MockPort},
		Environments: Environments(),
		LoadAgents:   LoadAgents(),
		Ladders:      ladders,
		Specialties:  append([]string(nil), Specialties...),
		Tunnel:       TunnelContract{Parallelism: append([]int(nil), TunnelParallelism...), DurationSec: TunnelDurationSec},
		Redline:      DefaultRedline,
	}
}

// Fixed RBAC-authorised service ports. The gateway drops every other port on
// the return path, which iperf3 surfaces as
// "unable to receive cookie at server: Socket not connected" even though the
// tunnel itself is healthy. These must never be renumbered.
const (
	IperfPort = 10021
	MockPort  = 10022
)

// Environment describes one system under test.
type Environment struct {
	ID         string `json:"id"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	WGEndpoint string `json:"wg_endpoint"`
	CPU        string `json:"cpu"`
	Mem        string `json:"mem"`
}

// Environments and load agents are deployment data, not contract rules: the
// same build runs against whatever machines the operator is testing today.
// Hard-coding yesterday's hosts is how the assistant ended up probing retired
// servers; an unconfigured install must say "none configured" instead.
var (
	registryMu   sync.RWMutex
	environments []Environment
	loadAgents   []string
)

// Configure installs the live deployment sets. Called by the Manager at
// startup and whenever environments.json is saved. Empty slices are valid.
func Configure(envs []Environment, agents []string) {
	registryMu.Lock()
	defer registryMu.Unlock()
	environments = append([]Environment(nil), envs...)
	loadAgents = append([]string(nil), agents...)
}

// Environments is the ordered set of systems under test. Order matters: the
// matrix runner walks it serially so results stay comparable.
func Environments() []Environment {
	registryMu.RLock()
	defer registryMu.RUnlock()
	return append([]Environment(nil), environments...)
}

// LoadAgents are the machines that generate pressure. All multi-Agent
// measurements must use the full set: a single Agent is bounded by its own
// ephemeral ports and fd limit, so its number describes the load generator,
// not the device under test.
func LoadAgents() []string {
	registryMu.RLock()
	defer registryMu.RUnlock()
	return append([]string(nil), loadAgents...)
}

// ResourceRedline is the shared stop threshold for every specialty.
type ResourceRedline struct {
	CPUPct          float64 `json:"cpu_pct"`
	MemPct          float64 `json:"mem_pct"`
	DiskIOPct       float64 `json:"disk_io_pct"`
	ErrorRatePct    float64 `json:"error_rate_pct"`
	SustainedSample int     `json:"sustained_samples"`
	SampleSec       int     `json:"sample_sec"`
}

// DefaultRedline matches tools/perf_contract.js resourceRedline.
var DefaultRedline = ResourceRedline{
	CPUPct:          90,
	MemPct:          85,
	DiskIOPct:       90,
	ErrorRatePct:    1,
	SustainedSample: 3,
	SampleSec:       5,
}

// Specialty names must match the GUI scenario identifiers so plan, evidence
// and report agree on what was measured.
const (
	SpecialtyTunnel        = "tunnel_throughput"
	SpecialtyConcurrent    = "concurrent_connections"
	SpecialtyCPS           = "new_connections_per_sec"
	SpecialtyControlLogin  = "control_login"
	SpecialtyControlOnline = "control_online"
	SpecialtyMaxOnline     = "max_online_users"
)

// Ladders are the only ladders that produce comparable results. Adding a step
// is a contract change and must be recorded with a new Version.
var Ladders = map[string][]int{
	SpecialtyConcurrent:    {30000, 60000, 90000, 150000, 200000},
	SpecialtyCPS:           {5000, 20000, 50000},
	SpecialtyControlLogin:  {50, 100, 200, 300, 400, 500},
	SpecialtyControlOnline: {50, 100, 200, 300, 400, 500},
	SpecialtyMaxOnline:     {200, 400, 600, 800, 1000, 1200},
}

// Specialties lists every specialty the platform accepts. Throughput has no
// user-count ladder (it is driven by parallelism), which is why it is not in
// Ladders, but it still must be a recognised specialty.
var Specialties = []string{
	SpecialtyTunnel,
	SpecialtyConcurrent,
	SpecialtyCPS,
	SpecialtyControlLogin,
	SpecialtyControlOnline,
	SpecialtyMaxOnline,
}

// IsKnownSpecialty reports whether the specialty is part of the contract.
func IsKnownSpecialty(specialty string) bool {
	for _, known := range Specialties {
		if known == specialty {
			return true
		}
	}
	return false
}

// TunnelParallelism is the client-side parallelism ladder for TCP throughput.
var TunnelParallelism = []int{1, 4, 8, 16}

// TunnelDurationSec is the fixed measurement window for one throughput step.
const TunnelDurationSec = 30

// FindEnvironment returns the environment with the given ID.
func FindEnvironment(id string) (Environment, bool) {
	if strings.TrimSpace(id) == "" {
		return Environment{}, false
	}
	for _, environment := range Environments() {
		if environment.ID == id || environment.Host == id {
			return environment, true
		}
	}
	return Environment{}, false
}

// ValidateServicePorts reports whether the given iperf/mock pair is the
// RBAC-authorised pair. Callers that must not deviate (acceptance runs, CI,
// MCP tools) use this instead of merely checking iperf != mock: two wrong
// ports that differ from each other still look "fine" to a conflict test.
func ValidateServicePorts(iperfPort, mockPort int) error {
	if iperfPort != IperfPort {
		return fmt.Errorf("iperf3 port must be %d (RBAC only authorises %d and %d), got %d", IperfPort, IperfPort, MockPort, iperfPort)
	}
	if mockPort != MockPort {
		return fmt.Errorf("mock port must be %d (RBAC only authorises %d and %d), got %d", MockPort, IperfPort, MockPort, mockPort)
	}
	return nil
}

// ValidateLadder rejects ladders that were edited per-run, because those
// results are not comparable across environments.
func ValidateLadder(specialty string, steps []int) error {
	if !IsKnownSpecialty(specialty) {
		return fmt.Errorf("unknown specialty %q; want one of %v", specialty, Specialties)
	}
	expected, ok := Ladders[specialty]
	if !ok {
		return fmt.Errorf("specialty %q has no user-count ladder; it is driven by client parallelism", specialty)
	}
	if len(steps) != len(expected) {
		return fmt.Errorf("%s ladder must be %v, got %v", specialty, expected, steps)
	}
	for index := range expected {
		if steps[index] != expected[index] {
			return fmt.Errorf("%s ladder must be %v, got %v", specialty, expected, steps)
		}
	}
	return nil
}
