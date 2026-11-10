package main

import (
	"context"
	"fmt"
	"net/url"
	"strings"

	"quic-loader/internal/contract"
)

func (s *Server) registerEnvTools() {
	s.register(ToolDef{
		Name:        "env.list",
		Description: "List the three systems under test and the load Agents, with the fixed service ports. Always call this before a run: it is the machine-readable contract, not a hint.",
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
		Description: "List Agents registered with the Manager, including which can generate load. Use the returned id, host, name, label, display_name, or base_url when calling diag.action.",
		InputSchema: objectSchema(map[string]any{}, nil),
	}, s.agentList)
}

func (s *Server) envList(ctx context.Context, args map[string]any) ToolResult {
	snapshot := contract.Snapshot()
	var agents map[string]any
	if err := s.client.Get(ctx, "/api/agent/list", nil, &agents); err != nil {
		return errorResult("MANAGER_UNREACHABLE", err.Error())
	}
	return textResult(map[string]any{
		"contract_version": snapshot.Version,
		"environments":     snapshot.Environments,
		"load_agents":      snapshot.LoadAgents,
		"ports":            snapshot.Ports,
		"ladders":          snapshot.Ladders,
		"redline":          snapshot.Redline,
		"agents":           agents["agents"],
	})
}

func (s *Server) envValidate(ctx context.Context, args map[string]any) ToolResult {
	environment, ok := contract.FindEnvironment(stringArg(args, "environment"))
	if !ok {
		return textResult(map[string]any{"ok": false, "problems": []string{fmt.Sprintf("unknown environment %q", stringArg(args, "environment"))}})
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

func (s *Server) agentList(ctx context.Context, args map[string]any) ToolResult {
	var payload struct {
		Agents       []map[string]any `json:"agents"`
		StartupGrace bool             `json:"startup_grace"`
	}
	if err := s.client.Get(ctx, "/api/agent/list", nil, &payload); err != nil {
		return errorResult("MANAGER_UNREACHABLE", err.Error())
	}
	loadCapable := []string{}
	for _, agent := range payload.Agents {
		if agentCanLoad(agent) {
			loadCapable = append(loadCapable, fmt.Sprint(agent["host"]))
		}
	}
	return textResult(map[string]any{
		"agents":          payload.Agents,
		"load_capable":    loadCapable,
		"startup_grace":   payload.StartupGrace,
		"expected_agents": contract.LoadAgents,
		"agents_missing":  missingAgents(payload.Agents),
	})
}

func missingAgents(agents []map[string]any) []string {
	present := map[string]bool{}
	for _, agent := range agents {
		present[fmt.Sprint(agent["host"])] = true
	}
	missing := []string{}
	for _, host := range contract.LoadAgents {
		if !present[host] {
			missing = append(missing, host)
		}
	}
	return missing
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
