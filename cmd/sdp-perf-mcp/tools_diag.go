package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"quic-loader/internal/diagaction"
)

// diag.action exposes the Agent's closed, audited remediation allowlist.
//
// Two properties matter more than the tool itself:
//
//  1. The allowlist is validated HERE, before the request leaves the adapter.
//     An unsupported action is a contract problem, not a runtime failure, and
//     it must not depend on which Agent build happens to be installed.
//  2. A write action without a reason is rejected client-side too. The Agent
//     enforces this as well; failing early keeps the audit log free of
//     half-formed attempts and gives the caller a precise fix.
//
// Everything still travels through the Manager reverse channel. The adapter
// never talks to a host directly, so the same RBAC and reachability rules that
// apply to a human operator apply here.
func (s *Server) registerDiagActionTool() {
	actionNames := make([]string, 0, len(diagaction.Order))
	actionNames = append(actionNames, diagaction.Order...)

	s.register(ToolDef{
		Name: "diag.action",
		Description: "Run one whitelisted diagnostic/remediation action on a specific Agent (service_status, service_logs, port_probe, http_probe_in, container_read, etcd_status, service_restart, etcd_compact ...). " +
			"Write actions (service_start/restart/stop, compose_up, etcd_compact/defrag/disarm) REQUIRE reason: it is written to the Agent audit log. " +
			"Call diag.collect first; this tool changes host state and is not idempotent.",
		InputSchema: objectSchema(map[string]any{
			"agent":    map[string]any{"type": "string", "description": "Agent host (10.19.240.28) or agent id"},
			"action":   map[string]any{"type": "string", "enum": actionNames, "description": "Whitelisted action name"},
			"target":   map[string]any{"type": "string", "description": "Container/service name for container_* and service_* actions"},
			"port":     map[string]any{"type": "integer", "description": "Port for port_probe / http_probe / tcp_probe"},
			"host":     map[string]any{"type": "string", "description": "Probe host; http_probe accepts only 127.0.0.1 or localhost"},
			"path":     map[string]any{"type": "string", "description": "HTTP path for http_probe / http_probe_in"},
			"method":   map[string]any{"type": "string", "description": "HTTP method for probes"},
			"command":  map[string]any{"type": "string", "description": "Read-only sub-command for the toolchain/etcd actions that accept one"},
			"payload":  map[string]any{"type": "string", "description": "Optional request body for http_probe"},
			"tail":     map[string]any{"type": "integer", "description": "Log lines for service_logs (default 200, max 2000)"},
			"wait_sec": map[string]any{"type": "integer", "description": "Post-action settle window (default 30, max 180)"},
			"reason":   map[string]any{"type": "string", "description": "Mandatory for write actions; becomes the audit record"},
			"operator": map[string]any{"type": "string", "description": "Who is acting (default agent)"},
			"ticket":   map[string]any{"type": "string", "description": "Optional change ticket reference"},
		}, []string{"agent", "action"}),
	}, s.diagAction)
}

func (s *Server) diagAction(ctx context.Context, args map[string]any) ToolResult {
	action := stringArg(args, "action")
	spec, ok := diagaction.Lookup(action)
	if !ok {
		return errorResultWith("CONFIG_INVALID",
			fmt.Sprintf("unknown diag action %q; allowed: %s", action, strings.Join(diagaction.Order, ", ")),
			[]string{
				"pick action from the list in the message: it is the complete whitelist",
				"read-only actions need no reason; the 7 write actions do",
			})
	}
	reason := stringArg(args, "reason")
	if spec.Write && reason == "" {
		return errorResultWith("CONFIG_INVALID",
			fmt.Sprintf("%s changes host state and requires a reason (it is written to the Agent audit log)", action),
			[]string{
				fmt.Sprintf("re-send with reason=\"<why this write is needed>\" and optional ticket=<change id>"),
				fmt.Sprintf("if %s was not actually intended, use a read-only action instead (service_status, service_logs, container_list)", action),
			})
	}

	agentID, agentHost, err := s.resolveAgentRef(ctx, stringArg(args, "agent"))
	if err != nil {
		return apiErrorResult(err)
	}

	payload := map[string]any{
		"action": action,
		"reason": reason,
	}
	for _, key := range []string{"target", "host", "path", "method", "command", "payload", "operator", "ticket"} {
		if value := stringArg(args, key); value != "" {
			payload[key] = value
		}
	}
	if operator, _ := payload["operator"].(string); operator == "" {
		payload["operator"] = "agent"
	}
	for _, key := range []string{"port", "tail", "wait_sec"} {
		if _, present := args[key]; present {
			payload[key] = intArg(args, key, 0)
		}
	}

	// The Manager routes reverse://<id>/<path> over the Agent's live command
	// session, which is the only reachable path from a machine outside the SUT
	// network segment.
	target := fmt.Sprintf("reverse://%s/api/diag/action", agentID)
	var response map[string]any
	if err := s.client.Post(ctx, "/api/agent/proxy", map[string]any{
		"target_url": target,
		"method":     "POST",
		"headers":    map[string]string{"Content-Type": "application/json"},
		"body":       mustJSON(payload),
	}, &response); err != nil {
		return apiErrorResult(err)
	}

	result := map[string]any{
		"agent":  agentHost,
		"action": action,
		"write":  spec.Write,
		"result": response,
	}
	if auditID := strings.TrimSpace(fmt.Sprint(response["audit_id"])); auditID != "" && auditID != "<nil>" {
		result["audit_id"] = auditID
	}
	return textResult(result)
}

// resolveAgentRef maps a host or id to the Agent identity the reverse channel
// needs. Accepting a host keeps the tool usable with the same strings a human
// reads in the GUI, while the id is what the Manager actually dispatches on.
func (s *Server) resolveAgentRef(ctx context.Context, ref string) (string, string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", "", &APIError{Status: 400, Code: "INVALID_REQUEST", Message: "agent is required"}
	}
	var payload struct {
		Agents []map[string]any `json:"agents"`
	}
	if err := s.client.Get(ctx, "/api/agent/list", nil, &payload); err != nil {
		return "", "", err
	}
	for _, agent := range payload.Agents {
		id := strings.TrimSpace(fmt.Sprint(agent["id"]))
		host := strings.TrimSpace(fmt.Sprint(agent["host"]))
		display := strings.TrimSpace(fmt.Sprint(agent["display_name"]))
		if ref == id || ref == host || ref == display {
			if status := strings.TrimSpace(fmt.Sprint(agent["status"])); status != "online" {
				return "", "", &APIError{Status: 503, Code: "AGENT_UNAVAILABLE", Message: fmt.Sprintf("agent %s is %s", ref, status)}
			}
			return id, host, nil
		}
	}
	return "", "", &APIError{Status: 404, Code: "NOT_FOUND", Message: fmt.Sprintf("agent %q not registered with the Manager", ref)}
}

func mustJSON(value any) string {
	data, err := json.Marshal(value)
	if err != nil {
		return "{}"
	}
	return string(data)
}
