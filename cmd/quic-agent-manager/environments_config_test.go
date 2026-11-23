package main

import (
	"os"
	"path/filepath"
	"testing"

	"quic-loader/internal/contract"
)

func restoreContractFixture() {
	contract.Configure([]contract.Environment{
		{ID: "103", Host: "10.19.174.103", Port: 60001, WGEndpoint: "10.19.174.103:60002", CPU: "16C", Mem: "31.1 GB"},
		{ID: "104", Host: "10.19.174.104", Port: 60001, WGEndpoint: "10.19.174.104:60002", CPU: "8C", Mem: "15.4 GB"},
		{ID: "27", Host: "10.19.214.27", Port: 60001, WGEndpoint: "10.19.214.27:60002", CPU: "32C", Mem: "62.6 GB"},
	}, []string{"10.19.240.28", "10.19.240.29", "10.19.240.30"})
}

func TestEnvironmentConfigRoundTrip(t *testing.T) {
	dir := t.TempDir()
	s := &Server{localWorkDir: dir}
	defer restoreContractFixture()

	cfg := environmentConfig{
		Environments: []contract.Environment{{ID: "243", Host: "192.0.2.243"}},
		LoadAgents:   []string{"192.0.2.201"},
	}
	if err := s.saveEnvironmentConfig(cfg); err != nil {
		t.Fatalf("save: %v", err)
	}
	if environment, ok := contract.FindEnvironment("243"); !ok || environment.Host != "192.0.2.243" {
		t.Fatalf("saved environment not applied: %+v %v", environment, ok)
	}
	// Defaults must be filled in, not left blank for the plan builder.
	if environment, _ := contract.FindEnvironment("243"); environment.Port != 60001 || environment.WGEndpoint != "192.0.2.243:60002" {
		t.Fatalf("defaults not applied: %+v", environment)
	}

	// A restart must read the same file back.
	contract.Configure(nil, nil)
	s.loadEnvironmentConfig()
	if _, ok := contract.FindEnvironment("192.0.2.243"); !ok {
		t.Fatal("config not reloaded from disk")
	}

	// Load Agents come from the live registry, not from the file: the SUT and
	// offline Agents are excluded, and nothing has to be listed by hand.
	s.mu.Lock()
	s.agents = map[string]Agent{
		"a1": {ID: "a1", Host: "192.0.2.201", Status: "online", BusinessLoader: true},
		"a2": {ID: "a2", Host: "192.0.2.243", Status: "online", BusinessLoader: true},
		"a3": {ID: "a3", Host: "192.0.2.202", Status: "offline", BusinessLoader: true},
	}
	s.mu.Unlock()
	s.applyLiveContract(contract.Environments())
	if got := contract.LoadAgents(); len(got) != 1 || got[0] != "192.0.2.201" {
		t.Fatalf("load agents not derived from the registry: %v", got)
	}
}

func TestEnvironmentConfigRejectsIncompleteEntry(t *testing.T) {
	s := &Server{localWorkDir: t.TempDir()}
	defer restoreContractFixture()
	if err := s.saveEnvironmentConfig(environmentConfig{
		Environments: []contract.Environment{{ID: "243"}},
	}); err == nil {
		t.Fatal("an environment without a host was accepted")
	}
}

func TestEnvironmentConfigMissingFileMeansUnconfigured(t *testing.T) {
	s := &Server{localWorkDir: t.TempDir()}
	defer restoreContractFixture()
	contract.Configure(nil, nil)
	s.loadEnvironmentConfig()
	if got := contract.Environments(); len(got) != 0 {
		t.Fatalf("missing file must not invent environments: %+v", got)
	}
	if _, err := os.Stat(filepath.Join(s.localWorkDir, "environments.json")); !os.IsNotExist(err) {
		t.Fatalf("reading a missing config must not create it: %v", err)
	}
}

// The GUI only supplies an address and a port. When the SUT is also a
// registered Agent its hardware line has to come from that Agent's metrics,
// otherwise every report shows a blank CPU/memory row.
func TestEnvironmentHardwareFilledFromAgentMetrics(t *testing.T) {
	s := &Server{localWorkDir: t.TempDir()}
	defer restoreContractFixture()
	s.mu.Lock()
	s.agents = map[string]Agent{
		"a1": {
			ID: "a1", Host: "192.0.2.243", Status: "online", CPUNum: 8,
			HostMetrics: map[string]any{"memory_total_bytes": 14_301_155_328.0},
		},
	}
	s.mu.Unlock()

	s.applyLiveContract([]contract.Environment{{ID: "243", Host: "192.0.2.243"}})
	environment, ok := contract.FindEnvironment("243")
	if !ok {
		t.Fatal("environment missing")
	}
	if environment.CPU != "8C" || environment.Mem != "14.3 GB" {
		t.Fatalf("hardware not filled from the Agent: %+v", environment)
	}

	// An explicit value wins over the measured one.
	s.applyLiveContract([]contract.Environment{{ID: "243", Host: "192.0.2.243", CPU: "16C", Mem: "31.1 GB"}})
	environment, _ = contract.FindEnvironment("243")
	if environment.CPU != "16C" || environment.Mem != "31.1 GB" {
		t.Fatalf("operator value overwritten: %+v", environment)
	}
}
