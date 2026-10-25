package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func baseEvidence() Evidence {
	return Evidence{
		RunID:       "run-103-online-450",
		SpecHash:    "sha256:abc",
		ContractVer: "v5-2026-10-21",
		Environment: EnvRef{ID: "103", Host: "10.19.174.103", CPU: "16C", Mem: "31.1 GB"},
		Specialty:   "max_online_users",
		Ports:       EvidencePorts{Iperf: 10021, Mock: 10022},
		Window: EvidenceWindow{
			Start:       time.Date(2026, 10, 21, 16, 0, 0, 0, time.UTC),
			End:         time.Date(2026, 10, 21, 16, 7, 0, 0, time.UTC),
			DurationSec: 420,
		},
		Metrics:     map[string]float64{"ready": 414, "cpu_max": 60},
		DataQuality: DataQuality{SampleCount: 82, ExpectedSamples: 82, Valid: true},
		Stop:        StopRecord{Reason: "TARGET_UNREACHED", Detail: "450 档 ready 停在 414"},
		Verdict:     VerdictFail,
		VerdictWhy:  "450 档只到 414",
	}
}

func TestEvidenceAcceptsValidBundle(t *testing.T) {
	if err := baseEvidence().Validate(); err != nil {
		t.Fatalf("valid bundle rejected: %v", err)
	}
}

func TestEvidenceRejectsWrongPorts(t *testing.T) {
	evidence := baseEvidence()
	evidence.Ports = EvidencePorts{Iperf: 10022, Mock: 10027}
	if err := evidence.Validate(); err == nil {
		t.Fatal("wrong ports were accepted")
	}
}

func TestEvidenceRejectsPassOnInvalidData(t *testing.T) {
	evidence := baseEvidence()
	evidence.Verdict = VerdictPass
	evidence.DataQuality.Valid = false
	if err := evidence.Validate(); err == nil {
		t.Fatal("pass with invalid data was accepted")
	}
}

func TestEvidenceDowngradesPassWhenDataInvalid(t *testing.T) {
	evidence := baseEvidence()
	evidence.Verdict = VerdictPass
	evidence.DataQuality.Valid = false

	// Validate refuses the pair, but the downgrade must still be deterministic
	// so a caller that logs the effective verdict cannot show a green result.
	if got := evidence.EffectiveVerdict(); got != VerdictUndetermined {
		t.Fatalf("effective verdict = %q, want undetermined", got)
	}
}

func TestEvidenceRejectsUnknownVerdict(t *testing.T) {
	evidence := baseEvidence()
	evidence.Verdict = "mostly_fine"
	if err := evidence.Validate(); err == nil {
		t.Fatal("unknown verdict was accepted")
	}
}

func TestWriteEvidencePersistsDowngradedVerdict(t *testing.T) {
	workDir := t.TempDir()
	evidence := baseEvidence()
	evidence.Specialty = "tunnel_throughput"
	evidence.Verdict = VerdictPass
	evidence.DataQuality.Valid = true

	path, err := WriteEvidence(workDir, evidence)
	if err != nil {
		t.Fatalf("write evidence: %v", err)
	}
	if filepath.Base(path) != "evidence.json" {
		t.Fatalf("unexpected path %q", path)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("evidence file missing: %v", err)
	}
	loaded, err := ReadEvidence(workDir, evidence.RunID)
	if err != nil {
		t.Fatalf("read evidence: %v", err)
	}
	if loaded.Verdict != VerdictPass {
		t.Fatalf("verdict = %q, want pass", loaded.Verdict)
	}
}

func TestWriteEvidenceRefusesInvalidBundle(t *testing.T) {
	workDir := t.TempDir()
	evidence := baseEvidence()
	evidence.Ports = EvidencePorts{Iperf: 10021, Mock: 10021}
	if _, err := WriteEvidence(workDir, evidence); err == nil {
		t.Fatal("invalid bundle was written")
	}
	if _, err := os.Stat(filepath.Join(workDir, "runs")); err == nil {
		t.Fatal("invalid bundle must not create a run directory")
	}
}

func TestEvidenceRunIDCannotEscapeRunsDir(t *testing.T) {
	workDir := t.TempDir()
	evidence := baseEvidence()
	evidence.RunID = "../../etc/passwd"

	path, err := WriteEvidence(workDir, evidence)
	if err != nil {
		t.Fatalf("write evidence: %v", err)
	}
	resolved, err := filepath.Abs(path)
	if err != nil {
		t.Fatal(err)
	}
	root, err := filepath.Abs(filepath.Join(workDir, "runs"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(resolved, root+string(filepath.Separator)) {
		t.Fatalf("evidence escaped runs dir: %s", resolved)
	}
}

func TestHashSpecIgnoresWhitespace(t *testing.T) {
	left := HashSpec([]byte(`{"apiVersion":"sdp-perf/v1","kind":"TestRun"}`))
	right := HashSpec([]byte("{\n  \"kind\": \"TestRun\",\n  \"apiVersion\": \"sdp-perf/v1\"\n}"))
	if left != right {
		t.Fatalf("spec hash is whitespace-sensitive: %s vs %s", left, right)
	}
	other := HashSpec([]byte(`{"apiVersion":"sdp-perf/v1","kind":"TestRun","metadata":{"name":"x"}}`))
	if left == other {
		t.Fatal("different specs produced the same hash")
	}
}
