package main

import (
	"flag"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The Agent splits one global concurrency target across N Agents and passes
// each Agent its own share on the command line. The GUI's scenario file carries
// the *global* number, so letting the file win made every Agent run the global
// concurrency and multiplied the real load by the number of Agents.
func TestMergeScenarioFileKeepsCLIConcurrency(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "scenario.json")
	content := `{"concurrency":1200,"duration":"90s","timeout":"30s","precheck":false,"precheckTarget":500}`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	base := Config{Concurrency: 400, Duration: 90e9, Timeout: 30e9, Precheck: true, PrecheckTarget: 400}
	base.CLIOverrides = map[string]bool{
		"concurrency": true, "duration": true, "timeout": true,
		"precheck": true, "precheck-target": true,
	}

	cfg, err := mergeScenarioFile(base, path)
	if err != nil {
		t.Fatalf("mergeScenarioFile: %v", err)
	}
	if cfg.Concurrency != 400 {
		t.Fatalf("concurrency = %d, want 400 (Agent share must not be replaced by the global value)", cfg.Concurrency)
	}
	if !cfg.Precheck || cfg.PrecheckTarget != 400 {
		t.Fatalf("precheck = %v/%d, want true/400", cfg.Precheck, cfg.PrecheckTarget)
	}
}

// A scenario file may still drive execution when the caller did not pin the
// knob (e.g. someone running the binary by hand with only -scenario-file).
func TestMergeScenarioFileAppliesUnpinnedValues(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "scenario.json")
	content := `{"concurrency":120,"duration":"45s"}`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	cfg, err := mergeScenarioFile(Config{}, path)
	if err != nil {
		t.Fatalf("mergeScenarioFile: %v", err)
	}
	if cfg.Concurrency != 120 {
		t.Fatalf("concurrency = %d, want 120", cfg.Concurrency)
	}
	if cfg.Duration != 45e9 {
		t.Fatalf("duration = %v, want 45s", cfg.Duration)
	}
}

func TestMergeScenarioFileAppliesPerWorkerTransport(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "scenario.json")
	content := `{"perWorkerTransport":true}`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := mergeScenarioFile(Config{}, path)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.PerWorkerTransport {
		t.Fatal("perWorkerTransport was not applied")
	}
}

func TestCLIOverridesDetectsExplicitFlags(t *testing.T) {
	set := flag.NewFlagSet("test", flag.ContinueOnError)
	set.Int("concurrency", 100, "")
	set.String("duration", "5m", "")
	set.Bool("precheck", true, "")
	if err := set.Parse([]string{"-concurrency", "400"}); err != nil {
		t.Fatal(err)
	}

	prev := flag.CommandLine
	flag.CommandLine = set
	defer func() { flag.CommandLine = prev }()

	got := cliOverridesOf(Config{})
	if !got["concurrency"] {
		t.Fatal("concurrency should be reported as pinned")
	}
	if got["duration"] {
		t.Fatal("duration was not passed and must not be reported as pinned")
	}
}

// An authInfo response without a data payload does not prove the account
// exists. Admitting such users makes the load loop retry them forever.
func TestAuthInfoPayloadUsable(t *testing.T) {
	cases := []struct {
		name string
		resp APIResponse
		want bool
	}{
		{"valid", APIResponse{Code: "0", Data: map[string]any{"token": "t"}}, true},
		{"empty envelope", APIResponse{Code: "0"}, false},
		{"empty object", APIResponse{Code: "0", Data: map[string]any{}}, false},
		{"user missing", APIResponse{Code: "0", Msg: "用户不存在", Data: map[string]any{"x": 1}}, false},
	}
	for _, tc := range cases {
		if got := authInfoPayloadUsable(tc.resp); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestBuiltinFullScenarioAcceptsAccessPolicyRPS(t *testing.T) {
	cfg := Config{
		Host: "example.test", Port: 443, Duration: time.Second, Concurrency: 1,
		Timeout: time.Second, Mode: ModeReuseConnection, Scenario: ScenarioFull,
		WireGuardKeyStrategy: WireGuardKeyStrategyStatic, PrecheckConcurrency: 20,
		IdentityCloneLimit: 1, AccessPolicyRPS: 3,
	}
	if err := validateConfig(cfg); err != nil {
		t.Fatalf("validateConfig rejected built-in accessPolicy rate limit: %v", err)
	}
}
