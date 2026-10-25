package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"quic-loader/internal/contract"
	"quic-loader/internal/testspec"
)

// Evidence is the only thing a report is allowed to read.
//
// The field set is deliberately narrow: every number here must be traceable to
// a raw artifact under the run directory, and every qualitative claim must be
// expressible as a verdict. Anything that cannot be answered from this struct
// is "undetermined", not "probably fine".
type Evidence struct {
	RunID       string             `json:"run_id"`
	SpecHash    string             `json:"spec_hash"`
	ContractVer string             `json:"contract_version"`
	Environment EnvRef             `json:"environment"`
	Agents      []AgentRef         `json:"agents"`
	Specialty   string             `json:"specialty"`
	Ports       EvidencePorts      `json:"ports"`
	Window      EvidenceWindow     `json:"window"`
	Metrics     map[string]float64 `json:"metrics"`
	DataQuality DataQuality        `json:"data_quality"`
	Stop        StopRecord         `json:"stop"`
	Verdict     string             `json:"verdict"`
	VerdictWhy  string             `json:"verdict_reason"`
	Attempts    []Attempt          `json:"attempts"`
}

type EnvRef struct {
	ID   string `json:"id"`
	Host string `json:"host"`
	CPU  string `json:"cpu"`
	Mem  string `json:"mem"`
}

type AgentRef struct {
	Host   string   `json:"host"`
	Role   string   `json:"role"`
	JobIDs []string `json:"job_ids"`
}

type EvidencePorts struct {
	Iperf int `json:"iperf"`
	Mock  int `json:"mock"`
}

type EvidenceWindow struct {
	Start       time.Time `json:"start"`
	End         time.Time `json:"end"`
	DurationSec int       `json:"duration_sec"`
}

type DataQuality struct {
	SampleCount     int      `json:"sample_count"`
	ExpectedSamples int      `json:"expected_samples"`
	GapSec          int      `json:"gap_sec"`
	ClockSkewMS     int      `json:"clock_skew_ms"`
	AgentsMissing   []string `json:"agent_missing"`
	Valid           bool     `json:"valid"`
	InvalidReasons  []string `json:"invalid_reasons,omitempty"`
}

type StopRecord struct {
	Reason string `json:"reason"`
	Detail string `json:"detail"`
}

type Attempt struct {
	Target     int     `json:"target"`
	Alive      int     `json:"alive"`
	ErrorPct   float64 `json:"error_pct"`
	CPUMax     float64 `json:"cpu_max"`
	MemMax     float64 `json:"mem_max"`
	Valid      bool    `json:"valid"`
	Superseded bool    `json:"superseded"`
	Notes      string  `json:"notes,omitempty"`
}

// Verdict values are closed: a caller cannot invent a fourth one.
const (
	VerdictPass         = "pass"
	VerdictFail         = "fail"
	VerdictUndetermined = "undetermined"
)

// Validate enforces the evidence rules that make a comparison trustworthy.
// It is intentionally strict: a report built from an invalid bundle is worse
// than no report, because it looks authoritative.
func (e Evidence) Validate() error {
	if strings.TrimSpace(e.RunID) == "" {
		return fmt.Errorf("run_id is required")
	}
	if strings.TrimSpace(e.SpecHash) == "" {
		return fmt.Errorf("spec_hash is required")
	}
	if strings.TrimSpace(e.Environment.Host) == "" {
		return fmt.Errorf("environment.host is required")
	}
	if err := contract.ValidateServicePorts(e.Ports.Iperf, e.Ports.Mock); err != nil {
		return fmt.Errorf("ports: %w", err)
	}
	if e.Window.End.Before(e.Window.Start) {
		return fmt.Errorf("window.end is before window.start")
	}
	switch e.Verdict {
	case VerdictPass, VerdictFail, VerdictUndetermined:
	default:
		return fmt.Errorf("verdict %q must be one of pass/fail/undetermined", e.Verdict)
	}
	// Hard rule: an invalid bundle can never claim a passing result.
	if !e.DataQuality.Valid && e.Verdict == VerdictPass {
		return fmt.Errorf("data_quality.valid=false forbids verdict=pass")
	}
	return nil
}

// EffectiveVerdict downgrades a pass to undetermined when the evidence cannot
// support it. Callers should persist the returned verdict rather than the raw
// one, so an invalid bundle can never surface as a green result.
func (e Evidence) EffectiveVerdict() string {
	if !e.DataQuality.Valid {
		return VerdictUndetermined
	}
	return e.Verdict
}

// EvidenceDir is where one run's bundle lives.
func EvidenceDir(workDir, runID string) string {
	return filepath.Join(workDir, "runs", sanitizeRunID(runID))
}

// sanitizeRunID keeps a caller-supplied id from escaping the runs directory.
func sanitizeRunID(runID string) string {
	cleaned := strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			return r
		case r == '-', r == '_', r == '.':
			return r
		default:
			return '-'
		}
	}, strings.TrimSpace(runID))
	cleaned = strings.Trim(cleaned, ".-")
	if cleaned == "" {
		return "unnamed-run"
	}
	return cleaned
}

// WriteEvidence persists the bundle atomically. A partially written
// evidence.json is worse than a missing one: readers would trust half a result.
func WriteEvidence(workDir string, evidence Evidence) (string, error) {
	if err := evidence.Validate(); err != nil {
		return "", err
	}
	dir := EvidenceDir(workDir, evidence.RunID)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	// Store the effective verdict so the file on disk cannot read as a pass.
	evidence.Verdict = evidence.EffectiveVerdict()
	data, err := json.MarshalIndent(evidence, "", "  ")
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, "evidence.json")
	if err := writeFileAtomic(path, data, 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// ReadEvidence loads a bundle for reporting.
func ReadEvidence(workDir, runID string) (Evidence, error) {
	path := filepath.Join(EvidenceDir(workDir, runID), "evidence.json")
	data, err := os.ReadFile(path)
	if err != nil {
		return Evidence{}, err
	}
	var evidence Evidence
	if err := json.Unmarshal(data, &evidence); err != nil {
		return Evidence{}, fmt.Errorf("parse %s: %w", path, err)
	}
	if err := evidence.Validate(); err != nil {
		return Evidence{}, fmt.Errorf("invalid evidence %s: %w", path, err)
	}
	return evidence, nil
}

// HashSpec gives a stable identity to a TestSpec so a report can prove which
// plan produced a number, and so re-submitting the same plan is idempotent.
//
// It delegates to testspec.Hash so the Manager and the planner cannot disagree
// about what "the same spec" means.
func HashSpec(raw []byte) string {
	document, err := testspec.Parse(raw, false)
	if err != nil {
		// An unparsable spec still needs an identity for diagnostics. Hash a
		// canonicalised JSON form when the bytes are at least valid JSON, so a
		// whitespace-only edit does not invent a new run identity; only fall
		// back to the raw bytes when the payload is not JSON at all.
		if canonical, ok := canonicalJSON(raw); ok {
			sum := sha256.Sum256(canonical)
			return "sha256:" + hex.EncodeToString(sum[:])
		}
		sum := sha256.Sum256(raw)
		return "sha256:" + hex.EncodeToString(sum[:])
	}
	return testspec.Hash(document)
}

// canonicalJSON re-encodes JSON with sorted keys and no insignificant
// whitespace. It reports false when the payload is not JSON.
func canonicalJSON(raw []byte) ([]byte, bool) {
	var decoded any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return nil, false
	}
	canonical, err := json.Marshal(decoded)
	if err != nil {
		return nil, false
	}
	return canonical, true
}
