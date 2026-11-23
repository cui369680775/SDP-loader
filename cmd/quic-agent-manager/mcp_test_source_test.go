package main

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"quic-loader/internal/contract"
)

type mcpTestStub struct {
	tools []map[string]any
}

func (s mcpTestStub) RoundTrip(_ context.Context, request []byte, response any) error {
	var message struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
	}
	if err := json.Unmarshal(request, &message); err != nil {
		return err
	}
	var result any
	switch message.Method {
	case "tools/list":
		result = map[string]any{"tools": s.tools}
	case "tools/call":
		result = map[string]any{
			"content": []map[string]any{{"type": "text", "text": `{"ok":true}`}},
			"isError": false,
		}
	default:
		result = map[string]any{}
	}
	payload, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      message.ID,
		"result":  result,
	})
	if err != nil {
		return err
	}
	return json.Unmarshal(payload, response)
}

func TestMain(m *testing.M) {
	// Deployment data is injected at runtime in production (environments.json).
	// Tests declare their own fixture instead of relying on compiled-in hosts.
	contract.Configure([]contract.Environment{
		{ID: "103", Host: "10.19.174.103", Port: 60001, WGEndpoint: "10.19.174.103:60002", CPU: "16C", Mem: "31.1 GB"},
		{ID: "104", Host: "10.19.174.104", Port: 60001, WGEndpoint: "10.19.174.104:60002", CPU: "8C", Mem: "15.4 GB"},
		{ID: "27", Host: "10.19.214.27", Port: 60001, WGEndpoint: "10.19.214.27:60002", CPU: "32C", Mem: "62.6 GB"},
	}, []string{"10.19.240.28", "10.19.240.29", "10.19.240.30"})
	tools := []string{
		"plan_create", "run_apply", "run_status", "run_watch", "run_stop", "run_finalize",
		"evidence_get", "evidence_upsert", "diag_collect", "diag_action", "report_build",
		"matrix_create", "matrix_apply", "matrix_status", "matrix_stop",
		"env_list", "env_validate", "agent_list",
	}
	items := make([]map[string]any, 0, len(tools))
	for _, name := range tools {
		items = append(items, map[string]any{
			"name":        name,
			"description": name,
			"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
		})
	}
	setMCPTestSource(mcpTestStub{tools: items})
	os.Exit(m.Run())
}
