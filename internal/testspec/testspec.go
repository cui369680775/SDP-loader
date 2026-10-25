package testspec

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
	"quic-loader/internal/contract"
	"quic-loader/internal/workload"
)

const APIVersionV1 = "sdp-perf/v1"

type Document struct {
	APIVersion string   `json:"apiVersion" yaml:"apiVersion"`
	Kind       string   `json:"kind" yaml:"kind"`
	Metadata   Metadata `json:"metadata" yaml:"metadata"`
	Spec       Spec     `json:"spec" yaml:"spec"`
}

type Metadata struct {
	Name string `json:"name" yaml:"name"`
}

type Spec struct {
	EnvironmentRef string                    `json:"environmentRef,omitempty" yaml:"environmentRef,omitempty"`
	Specialty      string                    `json:"specialty,omitempty" yaml:"specialty,omitempty"`
	Workload       map[string]any            `json:"workload,omitempty" yaml:"workload,omitempty"`
	Execution      ExecutionSpec             `json:"execution,omitempty" yaml:"execution,omitempty"`
	Monitoring     map[string]any            `json:"monitoring,omitempty" yaml:"monitoring,omitempty"`
	Acceptance     workload.AcceptancePolicy `json:"acceptance,omitempty" yaml:"acceptance,omitempty"`
	Control        map[string]any            `json:"control,omitempty" yaml:"control,omitempty"`
	Business       map[string]any            `json:"business,omitempty" yaml:"business,omitempty"`
	CSVContent     string                    `json:"csvContent,omitempty" yaml:"csvContent,omitempty"`
	CSVPath        string                    `json:"csvPath,omitempty" yaml:"csvPath,omitempty"`
}

type ExecutionSpec struct {
	AgentIDs      []string          `json:"agentIds,omitempty" yaml:"agentIds,omitempty"`
	AgentLabel    map[string]string `json:"agentLabels,omitempty" yaml:"agentLabels,omitempty"`
	AgentSelector Selector          `json:"agentSelector,omitempty" yaml:"agentSelector,omitempty"`
	FailFast      *bool             `json:"failFast,omitempty" yaml:"failFast,omitempty"`
	// StrictContract rejects any value that would make this run
	// incomparable with the other environments: non-contract ports,
	// hand-edited ladders, or a ladder that does not match the specialty.
	// Acceptance runs, CI and MCP tools set this; interactive GUI edits do
	// not, so exploratory work stays possible.
	StrictContract bool `json:"strictContract,omitempty" yaml:"strictContract,omitempty"`
}

type Selector struct {
	MatchLabels map[string]string `json:"matchLabels,omitempty" yaml:"matchLabels,omitempty"`
}

func LoadFile(path string) (Document, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Document{}, err
	}
	return Parse(data, strings.HasSuffix(strings.ToLower(path), ".yaml") || strings.HasSuffix(strings.ToLower(path), ".yml"))
}

func Parse(data []byte, yamlInput bool) (Document, error) {
	var document Document
	if yamlInput {
		if err := yaml.Unmarshal(data, &document); err != nil {
			return Document{}, err
		}
	} else if err := json.Unmarshal(data, &document); err != nil {
		return Document{}, err
	}
	if document.APIVersion == "" {
		document.APIVersion = APIVersionV1
	}
	if document.Kind == "" {
		document.Kind = "TestRun"
	}
	if err := document.Validate(); err != nil {
		return Document{}, err
	}
	return document, nil
}

// Hash returns a stable identity for the document. Marshalling through
// interface{} normalises key order, so a cosmetic edit does not change the
// identity of a plan while any behavioural change does.
func Hash(document Document) string {
	canonical, err := json.Marshal(document)
	if err != nil {
		canonical = []byte(fmt.Sprintf("%+v", document))
	}
	var decoded any
	if err := json.Unmarshal(canonical, &decoded); err == nil {
		if compact, err := json.Marshal(decoded); err == nil {
			canonical = compact
		}
	}
	sum := sha256.Sum256(canonical)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func (d Document) Validate() error {
	if d.APIVersion != APIVersionV1 {
		return fmt.Errorf("unsupported apiVersion %q", d.APIVersion)
	}
	if !strings.EqualFold(d.Kind, "TestRun") {
		return fmt.Errorf("unsupported kind %q", d.Kind)
	}
	if strings.TrimSpace(d.Metadata.Name) == "" {
		return errors.New("metadata.name is required")
	}
	if len(d.Spec.Workload) == 0 {
		return errors.New("spec.workload is required")
	}
	if d.Spec.Execution.StrictContract {
		if err := d.validateContract(); err != nil {
			return err
		}
	}
	return nil
}

// validateContract enforces the cross-environment measurement contract. It is
// deliberately a separate, opt-in pass: exploratory GUI runs may still use a
// custom port, but anything that feeds a comparison table must be strict.
func (d Document) validateContract() error {
	if environmentRef := strings.TrimSpace(d.Spec.EnvironmentRef); environmentRef != "" {
		if _, ok := contract.FindEnvironment(environmentRef); !ok {
			return fmt.Errorf("spec.environmentRef %q is not a known environment (want one of 103/104/27 or the host address)", environmentRef)
		}
	}

	if specialty := strings.TrimSpace(d.Spec.Specialty); specialty != "" {
		if !contract.IsKnownSpecialty(specialty) {
			return fmt.Errorf("spec.specialty %q is not a known specialty (want one of %s)", specialty, strings.Join(knownSpecialties(), ", "))
		}
		if raw, ok := d.Spec.Workload["ladder"]; ok {
			steps, err := intSlice(raw)
			if err != nil {
				return fmt.Errorf("spec.workload.ladder: %w", err)
			}
			if err := contract.ValidateLadder(specialty, steps); err != nil {
				return err
			}
		}
	}

	iperfPort, hasIperf := intField(d.Spec.Workload, "iperfPort", "iperf_port")
	mockPort, hasMock := intField(d.Spec.Workload, "mockPort", "mock_port")
	if hasIperf || hasMock {
		return contract.ValidateServicePorts(iperfPort, mockPort)
	}
	return nil
}

func knownSpecialties() []string {
	specialties := append([]string(nil), contract.Specialties...)
	sort.Strings(specialties)
	return specialties
}

func intField(source map[string]any, keys ...string) (int, bool) {
	for _, key := range keys {
		raw, ok := source[key]
		if !ok {
			continue
		}
		switch value := raw.(type) {
		case int:
			return value, true
		case int64:
			return int(value), true
		case float64:
			return int(value), true
		case string:
			parsed, err := strconv.Atoi(strings.TrimSpace(value))
			if err == nil {
				return parsed, true
			}
		}
	}
	return 0, false
}

func intSlice(raw any) ([]int, error) {
	items, ok := raw.([]any)
	if !ok {
		if typed, typedOK := raw.([]int); typedOK {
			return append([]int(nil), typed...), nil
		}
		return nil, fmt.Errorf("must be a list of integers, got %T", raw)
	}
	steps := make([]int, 0, len(items))
	for _, item := range items {
		switch value := item.(type) {
		case int:
			steps = append(steps, value)
		case int64:
			steps = append(steps, int(value))
		case float64:
			steps = append(steps, int(value))
		case string:
			parsed, err := strconv.Atoi(strings.TrimSpace(value))
			if err != nil {
				return nil, fmt.Errorf("must contain integers, got %q", value)
			}
			steps = append(steps, parsed)
		default:
			return nil, fmt.Errorf("must contain integers, got %T", item)
		}
	}
	return steps, nil
}

func (d Document) WorkloadPlan() (workload.Plan, error) {
	if raw, ok := d.Spec.Workload["schema_version"]; ok && raw != nil {
		data, err := json.Marshal(d.Spec.Workload)
		if err != nil {
			return workload.Plan{}, err
		}
		var plan workload.Plan
		if err := json.Unmarshal(data, &plan); err != nil {
			return workload.Plan{}, err
		}
		if len(d.Spec.Execution.AgentIDs) > 0 {
			plan.AgentPolicy = workload.AgentPolicy{Allocation: workload.AllocationManual, SelectedAgentIDs: append([]string(nil), d.Spec.Execution.AgentIDs...)}
		}
		return plan.Validated()
	}
	return convenienceWorkloadPlan(d)
}

func convenienceWorkloadPlan(d Document) (workload.Plan, error) {
	value := func(key string) any { return d.Spec.Workload[key] }
	intValue := func(key string, fallback int) int {
		switch item := value(key).(type) {
		case int:
			return item
		case int64:
			return int(item)
		case float64:
			return int(item)
		case string:
			var parsed int
			_, _ = fmt.Sscanf(item, "%d", &parsed)
			if parsed > 0 {
				return parsed
			}
		}
		return fallback
	}
	template := strings.ToLower(fmt.Sprint(value("template")))
	kind := workload.KindCustom
	switch template {
	case "online_users", "online", "online-users":
		kind = workload.KindOnline
	case "active_users", "active", "active-users":
		kind = workload.KindActive
	}
	target := intValue("targetOnlineUsers", intValue("target_online_users", 1))
	ramp := intValue("rampUpSec", intValue("ramp_up_sec", 0))
	hold := intValue("holdSec", intValue("hold_sec", 60))
	userData := d.Spec.CSVPath
	if userData == "" {
		userData = strings.TrimSpace(fmt.Sprint(value("userDataRef")))
	}
	if userData == "" {
		userData = strings.TrimSpace(fmt.Sprint(value("user_data_ref")))
	}
	if userData == "" {
		userData = "users.csv"
	}
	plan := workload.Plan{
		SchemaVersion: workload.SchemaVersionV1,
		ID:            firstNonEmpty(d.Metadata.Name, "sdp-perf-run"),
		Name:          d.Metadata.Name,
		Kind:          kind,
		Inputs:        workload.Inputs{UserDataRef: userData},
		Population:    workload.PopulationPlan{TargetOnlineUsers: target, RampUpSec: ramp, HoldSec: hold},
		AgentPolicy:   workload.AgentPolicy{Allocation: workload.AllocationAuto},
		Acceptance:    d.Spec.Acceptance,
	}
	if plan.Acceptance.MinOnlineRatio == 0 {
		plan.Acceptance.MinOnlineRatio = 0.95
	}
	if plan.Acceptance.MinStableSec == 0 {
		plan.Acceptance.MinStableSec = maxInt(1, hold)
	}
	if plan.Acceptance.MaxErrorRate == 0 {
		plan.Acceptance.MaxErrorRate = 0.05
	}
	if kind == workload.KindActive || kind == workload.KindCustom {
		active := intValue("activeUsers", intValue("active_users", maxInt(1, target/5)))
		plan.Behaviors = []workload.BehaviorPlan{{ID: "active-users", Name: "active users", ActiveUsers: &active, FlowRef: "default", Mode: workload.BehaviorInterval, IntervalSec: 30}}
	}
	if len(d.Spec.Execution.AgentIDs) > 0 {
		plan.AgentPolicy = workload.AgentPolicy{Allocation: workload.AllocationManual, SelectedAgentIDs: append([]string(nil), d.Spec.Execution.AgentIDs...)}
	}
	return plan.Validated()
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
