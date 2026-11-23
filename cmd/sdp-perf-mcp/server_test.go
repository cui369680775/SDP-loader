package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func newTestServer(t *testing.T, handler http.HandlerFunc) (*Server, *httptest.Server) {
	t.Helper()
	upstream := httptest.NewServer(handler)
	t.Cleanup(upstream.Close)
	return NewServer(NewManagerClient(upstream.URL)), upstream
}

func TestToolMetadataContainsNoDeploymentRefs(t *testing.T) {
	server := NewServer(NewManagerClient("http://127.0.0.1:1"))
	ipv4 := regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	alias := regexp.MustCompile(`\b(?:27|28|29|103|104)\b`)
	for _, name := range server.order {
		raw, err := json.Marshal(server.tools[name])
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw)
		if match := ipv4.FindString(text); match != "" {
			t.Fatalf("%s exposes deployment address %s", name, match)
		}
		if match := alias.FindString(text); match != "" {
			t.Fatalf("%s exposes deployment alias %s", name, match)
		}
	}
}

func decodeResponse(t *testing.T, response *rpcResponse) (map[string]any, ToolResult) {
	t.Helper()
	if response == nil {
		t.Fatal("nil response")
	}
	if response.Error != nil {
		t.Fatalf("rpc error: %+v", response.Error)
	}
	encoded, err := json.Marshal(response.Result)
	if err != nil {
		t.Fatal(err)
	}
	var payload map[string]any
	if err := json.Unmarshal(encoded, &payload); err != nil {
		t.Fatal(err)
	}
	result := ToolResult{}
	if content, ok := payload["content"].([]any); ok {
		if len(content) > 0 {
			item, _ := content[0].(map[string]any)
			result.Content = []ToolContent{{Type: "text", Text: fmtString(item["text"])}}
		}
		if isError, ok := payload["isError"].(bool); ok {
			result.IsError = isError
		}
	}
	return payload, result
}

func fmtString(value any) string {
	text, _ := value.(string)
	return text
}

func callTool(t *testing.T, server *Server, name string, args map[string]any) (bool, map[string]any) {
	t.Helper()
	params, _ := json.Marshal(map[string]any{"name": name, "arguments": args})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params":  json.RawMessage(params),
	}))
	_, result := decodeResponse(t, response)
	var decoded map[string]any
	_ = json.Unmarshal([]byte(result.Content[0].Text), &decoded)
	return result.IsError, decoded
}

func TestInitializeReportsToolsCapability(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "initialize",
	}))
	payload, _ := decodeResponse(t, response)
	serverInfo, _ := payload["serverInfo"].(map[string]any)
	if serverInfo["name"] != "sdp-perf-mcp" {
		t.Fatalf("unexpected server info: %v", payload)
	}
}

func TestToolsListIsClosedAndExcludesShell(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/list",
	}))
	payload, _ := decodeResponse(t, response)
	tools, _ := payload["tools"].([]any)
	if len(tools) < 15 {
		t.Fatalf("tool surface too small: %d", len(tools))
	}
	for _, raw := range tools {
		tool, _ := raw.(map[string]any)
		name := fmtString(tool["name"])
		// The adapter must never hand an Agent a shell or a raw Agent proxy:
		// both would bypass the lease and the evidence contract.
		for _, forbidden := range []string{"shell", "exec", "raw", "proxy"} {
			if strings.Contains(name, forbidden) {
				t.Fatalf("forbidden tool exposed: %s", name)
			}
		}
		if tool["inputSchema"] == nil {
			t.Fatalf("%s has no input schema", name)
		}
	}
}

func TestUnknownMethodIsMethodNotFound(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "shell.exec",
	}))
	if response.Error == nil || response.Error.Code != CodeMethodNotFound {
		t.Fatalf("want method not found, got %+v", response)
	}
}

func TestNotificationYieldsNoResponse(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0", "method": "notifications/initialized",
	}))
	if response != nil {
		t.Fatalf("notification must not be answered: %+v", response)
	}
}

func TestUnknownArgumentIsRejected(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": "run.status", "arguments": map[string]any{"enviroment": "103"}},
	}))
	if response.Error == nil || response.Error.Code != CodeInvalidParams {
		t.Fatalf("a typo must not silently fall back to defaults: %+v", response)
	}
}

func TestRunStopRequiresReason(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": "run.stop", "arguments": map[string]any{"run_id": "run-1"}},
	}))
	if response.Error == nil || !strings.Contains(response.Error.Message, "reason") {
		t.Fatalf("stop without a reason must be rejected: %+v", response)
	}
}

// contractFixtureHandler serves the deployment contract the env tools read, so
// the tests exercise the real "fetch from Manager" path instead of a local copy.
func contractFixtureHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path != "/api/contract" {
		_, _ = w.Write([]byte(`{}`))
		return
	}
	_, _ = w.Write([]byte(`{"version":"v5-test","environments":[{"id":"103","host":"10.19.174.103","port":60001},{"id":"27","host":"10.19.214.27","port":60001}],"load_agents":[],"ports":{"iperf":10021,"mock":10022},"ladders":{},"specialties":[],"redline":{}}`))
}

func TestEnvValidateRejectsDriftedPorts(t *testing.T) {
	server, _ := newTestServer(t, contractFixtureHandler)
	isErr, payload := callTool(t, server, "env.validate", map[string]any{
		"environment": "103", "specialty": "tunnel_throughput", "iperf_port": 10022, "mock_port": 10027,
	})
	if isErr {
		t.Fatalf("validation result must not be a transport error: %v", payload)
	}
	if payload["ok"] != false {
		t.Fatalf("drifted ports must not validate: %v", payload)
	}
	if len(payload["problems"].([]any)) == 0 {
		t.Fatalf("no problem reported: %v", payload)
	}
}

func TestEnvValidateAcceptsContractPorts(t *testing.T) {
	server, _ := newTestServer(t, contractFixtureHandler)
	_, payload := callTool(t, server, "env.validate", map[string]any{
		"environment": "27", "specialty": "max_online_users",
		"iperf_port": 10021, "mock_port": 10022,
		"ladder": []any{200, 400, 600, 800, 1000, 1200},
	})
	if payload["ok"] != true {
		t.Fatalf("contract values rejected: %v", payload)
	}
}

func TestEnvValidateRejectsEditedLadder(t *testing.T) {
	server, _ := newTestServer(t, contractFixtureHandler)
	_, payload := callTool(t, server, "env.validate", map[string]any{
		"environment": "103", "specialty": "control_online", "ladder": []any{50, 100, 200, 300},
	})
	if payload["ok"] != false {
		t.Fatalf("hand-edited ladder must be rejected: %v", payload)
	}
}

func TestLeaseConflictMapsToRetryableCode(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":"LEASE_HELD","message":"103 is held by run-a"}`))
	})
	isErr, payload := callTool(t, server, "run.apply", map[string]any{"run_id": "run-b"})
	if !isErr {
		t.Fatal("lease conflict must surface as an error result")
	}
	if payload["error"] != "LEASE_HELD" {
		t.Fatalf("wrong code: %v", payload)
	}
	if payload["retryable"] != true {
		t.Fatalf("a held lease is retryable: %v", payload)
	}
}

func TestContractViolationIsNotRetryable(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"","message":"iperf3 port must be 10021"}`))
	})
	isErr, payload := callTool(t, server, "run.apply", map[string]any{"run_id": "run-b"})
	if !isErr {
		t.Fatal("bad request must surface as an error result")
	}
	if payload["retryable"] != false {
		t.Fatalf("a contract violation will never succeed on retry: %v", payload)
	}
}

func TestPlanCreateSendsSpecAndEnvironment(t *testing.T) {
	var received map[string]any
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/runs" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&received)
		_, _ = w.Write([]byte(`{"run":{"id":"run-1","state":"planned"}}`))
	})
	_, payload := callTool(t, server, "plan.create", map[string]any{
		"environment": "103",
		"spec":        map[string]any{"apiVersion": "sdp-perf/v1", "kind": "TestRun"},
	})
	if payload["run"] == nil {
		t.Fatalf("run missing: %v", payload)
	}
	if received["environment"] != "103" {
		t.Fatalf("environment not forwarded: %v", received)
	}
	if received["actor"] != "agent" {
		t.Fatalf("default actor missing: %v", received)
	}
}

func TestPlanCreateRejectsNonObjectSpec(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	isErr, payload := callTool(t, server, "plan.create", map[string]any{"spec": "not-an-object"})
	if !isErr || payload["error"] != "INVALID_SPEC" {
		t.Fatalf("want INVALID_SPEC, got %v", payload)
	}
}

func TestRunFinalizeReportsIncompleteCleanup(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"run":{"id":"run-1"},"finalize":{"pools_failed":2}}`))
	})
	isErr, payload := callTool(t, server, "run.finalize", map[string]any{"run_id": "run-1"})
	if !isErr || payload["error"] != "CLEANUP_INCOMPLETE" {
		t.Fatalf("leaked pools must not read as success: %v", payload)
	}
}

func TestRunWatchForwardsCursor(t *testing.T) {
	var seen string
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		seen = r.URL.RawQuery
		_, _ = w.Write([]byte(`{"cursor":7,"state":"running","events":[],"settled":false}`))
	})
	_, payload := callTool(t, server, "run.watch", map[string]any{"run_id": "run-1", "cursor": 6, "timeout_ms": 1000})
	if payload["cursor"] != float64(7) {
		t.Fatalf("cursor not returned: %v", payload)
	}
	if !strings.Contains(seen, "cursor=6") {
		t.Fatalf("cursor not forwarded: %s", seen)
	}
}

func TestAgentListUsesLiveTerminalInventory(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"agents":[{"id":"agt-28","host":"10.19.240.28","status":"online","capabilities":["client_runtime"]},{"id":"agt-201","host":"192.168.91.201","display_name":"jmeter-slave-201","status":"online","capabilities":["client_runtime"]}]}`))
	})
	_, payload := callTool(t, server, "agent.list", map[string]any{})
	compact, _ := payload["agents"].(map[string]any)
	items, _ := compact["items"].([]any)
	if len(items) != 2 {
		t.Fatalf("want every live Agent, got %v", payload["agents"])
	}
	found201 := false
	for _, item := range items {
		agent, _ := item.(map[string]any)
		if agent["host"] == "192.168.91.201" {
			found201 = true
			aliases, _ := agent["aliases"].([]any)
			if len(aliases) == 0 {
				t.Fatalf("live Agent must carry short aliases: %v", agent)
			}
		}
	}
	if !found201 {
		t.Fatalf("201 missing from complete live inventory: %v", items)
	}
	if _, hardcoded := payload["agents_missing"]; hardcoded {
		t.Fatal("Agent inventory must not be compared to a hard-coded host list")
	}
}

func TestStdioServesOneRequestPerLine(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"ping"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
	}, "\n") + "\n"
	var out bytes.Buffer
	if err := server.ServeStdio(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("want 2 responses, got %d: %s", len(lines), out.String())
	}
	for _, line := range lines {
		if !json.Valid([]byte(line)) {
			t.Fatalf("invalid JSON line: %s", line)
		}
	}
}

func TestParseErrorIsReported(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), []byte(`{not json`))
	if response.Error == nil || response.Error.Code != CodeParseError {
		t.Fatalf("want parse error, got %+v", response)
	}
}

func TestReportBuildForwardsRunIDs(t *testing.T) {
	var received map[string]any
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/reports/build" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&received)
		_, _ = w.Write([]byte(`{"ok":true,"path":"reports/x.docx","bytes":1024}`))
	})
	_, payload := callTool(t, server, "report.build", map[string]any{
		"run_ids": []any{"r103", "r104", "r27"}, "title": "对比",
	})
	if payload["path"] != "reports/x.docx" {
		t.Fatalf("report path missing: %v", payload)
	}
	ids, _ := received["run_ids"].([]any)
	if len(ids) != 3 {
		t.Fatalf("run ids not forwarded: %v", received)
	}
}

func TestReportBuildRequiresRunIDs(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": "report.build", "arguments": map[string]any{}},
	}))
	if response.Error == nil || !strings.Contains(response.Error.Message, "run_ids") {
		t.Fatalf("missing run_ids must be rejected: %+v", response)
	}
}

func TestReportBuildSurfacesDirtyRunConflict(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":"RUN_NOT_FINALIZED","message":"run r1 is stopped; finalize it before reporting"}`))
	})
	isErr, payload := callTool(t, server, "report.build", map[string]any{"run_ids": []any{"r1"}})
	if !isErr || payload["error"] != "RUN_NOT_FINALIZED" {
		t.Fatalf("dirty run must not produce a report: %v", payload)
	}
}

func TestMatrixCreateSendsSpecAndCooldown(t *testing.T) {
	var received map[string]any
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/matrices" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&received)
		_, _ = w.Write([]byte(`{"matrix":{"id":"mx-1","state":"created"}}`))
	})
	_, payload := callTool(t, server, "matrix.create", map[string]any{
		"spec":         map[string]any{"apiVersion": "sdp-perf/v1", "kind": "TestRun"},
		"cooldown_sec": 180,
		"title":        "三环境对比",
	})
	if payload["matrix"] == nil {
		t.Fatalf("matrix missing: %v", payload)
	}
	if received["cooldown_sec"] != float64(180) {
		t.Fatalf("cooldown not forwarded: %v", received)
	}
	if received["title"] != "三环境对比" {
		t.Fatalf("title not forwarded: %v", received)
	}
}

func TestMatrixStopRequiresReason(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {})
	response := server.HandleMessage(context.Background(), rawJSON(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": "matrix.stop", "arguments": map[string]any{"matrix_id": "mx-1"}},
	}))
	if response.Error == nil || !strings.Contains(response.Error.Message, "reason") {
		t.Fatalf("stop without reason must be rejected: %+v", response)
	}
}
