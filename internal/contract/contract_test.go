package contract

import "testing"

func TestValidateServicePortsAcceptsContractPair(t *testing.T) {
	if err := ValidateServicePorts(IperfPort, MockPort); err != nil {
		t.Fatalf("contract pair rejected: %v", err)
	}
}

func TestValidateServicePortsRejectsSwappedPair(t *testing.T) {
	if err := ValidateServicePorts(MockPort, IperfPort); err == nil {
		t.Fatal("swapped ports were accepted")
	}
}

func TestValidateServicePortsRejectsDistinctWrongPair(t *testing.T) {
	// 10022/10027 is the historical dirty pair. It has no conflict, so a
	// conflict-only check passed it, yet both ports are wrong.
	if err := ValidateServicePorts(10022, 10027); err == nil {
		t.Fatal("distinct-but-wrong ports were accepted")
	}
}

func TestValidateLadderAcceptsContractLadder(t *testing.T) {
	if err := ValidateLadder(SpecialtyControlLogin, Ladders[SpecialtyControlLogin]); err != nil {
		t.Fatalf("contract ladder rejected: %v", err)
	}
}

func TestValidateLadderRejectsEditedLadder(t *testing.T) {
	if err := ValidateLadder(SpecialtyControlLogin, []int{50, 100}); err == nil {
		t.Fatal("edited ladder was accepted")
	}
}

func TestValidateLadderRejectsUnknownSpecialty(t *testing.T) {
	if err := ValidateLadder("nope", []int{1}); err == nil {
		t.Fatal("unknown specialty was accepted")
	}
}

func TestFindEnvironmentByIdAndHost(t *testing.T) {
	Configure([]Environment{
		{ID: "103", Host: "10.19.174.103"},
		{ID: "27", Host: "10.19.214.27"},
	}, nil)
	defer Configure(nil, nil)
	if environment, ok := FindEnvironment("103"); !ok || environment.Host != "10.19.174.103" {
		t.Fatalf("lookup by id failed: %+v %v", environment, ok)
	}
	if environment, ok := FindEnvironment("10.19.214.27"); !ok || environment.ID != "27" {
		t.Fatalf("lookup by host failed: %+v %v", environment, ok)
	}
	if _, ok := FindEnvironment("10.19.174.199"); ok {
		t.Fatal("unknown environment was found")
	}
}

// An install that has not configured its deployment must report nothing.
// Returning a built-in host is what made the assistant probe retired servers.
func TestUnconfiguredContractHasNoEnvironments(t *testing.T) {
	Configure(nil, nil)
	if got := Environments(); len(got) != 0 {
		t.Fatalf("unconfigured environments = %+v, want none", got)
	}
	if got := LoadAgents(); len(got) != 0 {
		t.Fatalf("unconfigured load agents = %v, want none", got)
	}
	if _, ok := FindEnvironment("103"); ok {
		t.Fatal("a built-in environment is still visible")
	}
	if snapshot := Snapshot(); len(snapshot.Environments) != 0 || len(snapshot.LoadAgents) != 0 {
		t.Fatalf("snapshot still carries stale hosts: %+v", snapshot)
	}
}
