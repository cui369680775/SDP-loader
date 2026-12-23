package main

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"time"

	"quic-loader/internal/contract"
)

func (s *Server) registerEnvTools() {
	s.register(ToolDef{
		Name:        "env.list",
		Description: "List the live terminal inventory and the measurement contract. terminal_agents comes from Manager /api/agent/list at call time; systems_under_test is the acceptance contract and is not an Agent registry.",
		InputSchema: objectSchema(map[string]any{}, nil),
	}, s.envList)

	s.register(ToolDef{
		Name:        "env.validate",
		Description: "Validate an environment id, specialty and (optionally) a user-count ladder against the measurement contract. Returns ok=false with the exact reason when the value would make the result incomparable.",
		InputSchema: objectSchema(map[string]any{
			"environment": map[string]any{"type": "string", "description": "Environment id or host returned by env_list"},
			"specialty":   map[string]any{"type": "string", "description": "e.g. max_online_users, control_online, concurrent_connections"},
			"ladder":      map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "Optional ladder to check"},
			"iperf_port":  map[string]any{"type": "integer"},
			"mock_port":   map[string]any{"type": "integer"},
		}, []string{"environment"}),
	}, s.envValidate)

	s.register(ToolDef{
		Name:        "agent.list",
		Description: "List the complete live Agent inventory from Manager terminal management, including short aliases and load capability. Never infer this list from a fixed contract. Use a returned host, short alias, id, name, label, display_name, or base_url with diag.action.",
		InputSchema: objectSchema(map[string]any{}, nil),
	}, s.agentList)
}

func (s *Server) envList(ctx context.Context, args map[string]any) ToolResult {
	// The contract is deployment data owned by the Manager: fetch it rather
	// than reading a local copy, which would be empty and could drift.
	snapshot, err := s.fetchContract(ctx)
	if err != nil {
		return errorResult("MANAGER_UNREACHABLE", err.Error())
	}
	var payload struct {
		Agents []map[string]any `json:"agents"`
	}
	if err := s.client.Get(ctx, "/api/agent/list", nil, &payload); err != nil {
		return errorResult("MANAGER_UNREACHABLE", err.Error())
	}
	agents := compactAgentInventory(payload.Agents)
	contractNote := "systems_under_test is the deployment's configured list (Manager environments.json); it may be empty"
	if len(snapshot.Environments) == 0 {
		contractNote = "no system under test is configured: ask the operator which host is under test, do not assume or infer an address"
	}
	return textResult(map[string]any{
		"source":          "manager terminal registry + manager environments.json",
		"captured_at":     time.Now().Format(time.RFC3339),
		"terminal_agents": agents,
		"load_capable":    loadCapableHosts(payload.Agents),
		"measurement_contract": map[string]any{
			"version":            snapshot.Version,
			"systems_under_test": snapshot.Environments,
			"ports":              snapshot.Ports,
			"ladders":            snapshot.Ladders,
			"redline":            snapshot.Redline,
		},
		"scope_note":    "terminal_agents comes from the live terminal registry; systems_under_test comes from the configured deployment. Never substitute one for the other.",
		"contract_note": contractNote,
	})
}

func (s *Server) envValidate(ctx context.Context, args map[string]any) ToolResult {
	snapshot, err := s.fetchContract(ctx)
	if err != nil {
		return errorResult("MANAGER_UNREACHABLE", err.Error())
	}
	environment, ok := findContractEnvironment(snapshot, stringArg(args, "environment"))
	if !ok {
		hint := "For an Agent host, short node number, display name, or base_url, use agent_list instead of env_validate."
		if len(snapshot.Environments) == 0 {
			hint = "No system under test is configured. Ask the operator for the target host; do not use a remembered or built-in address."
		}
		return textResult(map[string]any{
			"ok":       false,
			"scope":    "measurement_contract",
			"problems": []string{fmt.Sprintf("unknown measurement environment %q", stringArg(args, "environment"))},
			"hint":     hint,
		})
	}
	problems := []string{}
	specialty := strings.TrimSpace(stringArg(args, "specialty"))
	if specialty != "" && !contract.IsKnownSpecialty(specialty) {
		problems = append(problems, fmt.Sprintf("unknown specialty %q; want one of %v", specialty, contract.Specialties))
	}
	if ladder := intSliceArg(args, "ladder"); len(ladder) > 0 && specialty != "" {
		if err := contract.ValidateLadder(specialty, ladder); err != nil {
			problems = append(problems, err.Error())
		}
	}
	if _, hasIperf := args["iperf_port"]; hasIperf {
		if err := contract.ValidateServicePorts(intArg(args, "iperf_port", contract.IperfPort), intArg(args, "mock_port", contract.MockPort)); err != nil {
			problems = append(problems, err.Error())
		}
	}
	return textResult(map[string]any{"ok": len(problems) == 0, "environment": environment, "problems": problems})
}

// fetchContract reads the deployment contract from the Manager. One source of
// truth: the GUI's test-environment page writes it, the Manager serves it, and
// every MCP tool reads it from there.
func (s *Server) fetchContract(ctx context.Context) (contract.ContractJSON, error) {
	var snapshot contract.ContractJSON
	if err := s.client.Get(ctx, "/api/contract", nil, &snapshot); err != nil {
		return snapshot, err
	}
	return snapshot, nil
}

func findContractEnvironment(snapshot contract.ContractJSON, id string) (contract.Environment, bool) {
	id = strings.TrimSpace(id)
	if id == "" {
		return contract.Environment{}, false
	}
	for _, environment := range snapshot.Environments {
		if environment.ID == id || environment.Host == id {
			return environment, true
		}
	}
	return contract.Environment{}, false
}

func (s *Server) agentList(ctx context.Context, args map[string]any) ToolResult {
	var payload struct {
		Agents       []map[string]any `json:"agents"`
		StartupGrace bool             `json:"startup_grace"`
	}
	if err := s.client.Get(ctx, "/api/agent/list", nil, &payload); err != nil {
		return errorResult("MANAGER_UNREACHABLE", err.Error())
	}
	agents := compactAgentInventory(payload.Agents)
	return textResult(map[string]any{
		"source":        "manager terminal registry",
		"captured_at":   time.Now().Format(time.RFC3339),
		"agents":        agents,
		"load_capable":  loadCapableHosts(payload.Agents),
		"startup_grace": payload.StartupGrace,
		"scope_note":    "This is the complete live terminal inventory. Match short node numbers against aliases as well as the host last octet.",
	})
}

func compactAgentInventory(agents []map[string]any) map[string]any {
	items := make([]map[string]any, 0, len(agents))
	counts := map[string]int{"total": len(agents), "online": 0, "offline": 0, "other": 0}
	for _, agent := range agents {
		items = append(items, compactAgent(agent))
		switch strings.ToLower(strings.TrimSpace(valueOrEmpty(agent["status"]))) {
		case "online":
			counts["online"]++
		case "offline":
			counts["offline"]++
		default:
			counts["other"]++
		}
	}
	return map[string]any{
		"counts": counts,
		"items":  items,
	}
}

func compactAgent(agent map[string]any) map[string]any {
	out := map[string]any{}
	for _, key := range []string{
		"id", "host", "display_name", "name", "label", "base_url", "status",
		"transport", "agent_port", "last_seen", "last_error", "version",
		"allowed_roles", "capabilities",
	} {
		if value, ok := agent[key]; ok && value != nil {
			out[key] = value
		}
	}
	out["aliases"] = agentAliases(agent)
	for _, key := range []string{"capacity", "agent_validity"} {
		if source, ok := agent[key].(map[string]any); ok {
			compact := map[string]any{}
			for _, field := range []string{"status", "capacity_basis", "headroom_users", "suggested_max_online_users", "requested_online_users", "reasons"} {
				if value, present := source[field]; present {
					compact[field] = value
				}
			}
			if len(compact) > 0 {
				out["capacity"] = compact
				break
			}
		}
	}
	return out
}

func agentAliases(agent map[string]any) []string {
	seen := map[string]bool{}
	aliases := make([]string, 0, 8)
	add := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" || seen[value] {
			return
		}
		seen[value] = true
		aliases = append(aliases, value)
	}
	host := strings.TrimSpace(valueOrEmpty(agent["host"]))
	for _, key := range []string{"host", "id", "base_url", "display_name", "name", "label"} {
		add(valueOrEmpty(agent[key]))
	}
	parts := strings.Split(host, ".")
	if len(parts) == 4 {
		add(parts[3])
	}
	for _, key := range []string{"display_name", "name"} {
		value := valueOrEmpty(agent[key])
		fields := strings.FieldsFunc(value, func(r rune) bool {
			return r == '-' || r == '_' || r == '.' || r == ':' || r == '/' || r == ' '
		})
		for _, field := range fields {
			if len(field) < 2 || len(field) > 4 {
				continue
			}
			allDigits := true
			for _, r := range field {
				if r < '0' || r > '9' {
					allDigits = false
					break
				}
			}
			if allDigits {
				add(field)
			}
		}
	}
	return aliases
}

func loadCapableHosts(agents []map[string]any) []string {
	hosts := make([]string, 0, len(agents))
	for _, agent := range agents {
		if agentCanLoad(agent) {
			hosts = append(hosts, valueOrEmpty(agent["host"]))
		}
	}
	return hosts
}

func agentCanLoad(agent map[string]any) bool {
	if status, _ := agent["status"].(string); status != "online" {
		return false
	}
	if capabilities, ok := agent["capabilities"].([]any); ok {
		for _, capability := range capabilities {
			switch fmt.Sprint(capability) {
			case "client_runtime", "wireguard_namespace", "control_load":
				return true
			}
		}
	}
	if runtime, _ := agent["client_runtime"].(string); runtime != "" {
		return true
	}
	if namespace, _ := agent["namespace_mode"].(bool); namespace {
		return true
	}
	return false
}

func objectSchema(properties map[string]any, required []string) map[string]any {
	schema := map[string]any{"type": "object", "properties": properties}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

func stringArg(args map[string]any, key string) string {
	value, _ := args[key]
	return strings.TrimSpace(fmt.Sprint(valueOrEmpty(value)))
}

func valueOrEmpty(value any) string {
	if value == nil {
		return ""
	}
	if text, ok := value.(string); ok {
		return text
	}
	return fmt.Sprint(value)
}

func intArg(args map[string]any, key string, fallback int) int {
	raw, ok := args[key]
	if !ok {
		return fallback
	}
	switch value := raw.(type) {
	case float64:
		return int(value)
	case int:
		return value
	case string:
		parsed := 0
		if _, err := fmt.Sscanf(strings.TrimSpace(value), "%d", &parsed); err == nil {
			return parsed
		}
	}
	return fallback
}

func intSliceArg(args map[string]any, key string) []int {
	raw, ok := args[key]
	if !ok {
		return nil
	}
	items, ok := raw.([]any)
	if !ok {
		return nil
	}
	steps := make([]int, 0, len(items))
	for _, item := range items {
		switch value := item.(type) {
		case float64:
			steps = append(steps, int(value))
		case int:
			steps = append(steps, value)
		}
	}
	return steps
}

func query(values map[string]string) url.Values {
	result := url.Values{}
	for key, value := range values {
		if strings.TrimSpace(value) != "" {
			result.Set(key, value)
		}
	}
	return result
}
