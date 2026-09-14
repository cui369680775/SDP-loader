package testspec

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"

	"gopkg.in/yaml.v3"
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
	return nil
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
