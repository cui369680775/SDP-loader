package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"quic-loader/internal/llmclient"
)

// chatToolArgs must never panic on the malformed JSON models do produce;
// treating it as "no arguments" lets the MCP layer return its own precise
// validation error instead of the chat box dying with a 500.
func TestChatToolArgsToleratesBadJSON(t *testing.T) {
	cases := []string{"", "{", "null", `{"action":"service_status"}`}
	for _, raw := range cases {
		call := llmclient.ToolCall{Function: llmclient.ToolCallFunction{Name: "diag_action", Arguments: raw}}
		args := chatToolArgs(call)
		if args == nil {
			t.Fatalf("args for %q must not be nil", raw)
		}
	}
}

func TestDecodeMCPEnvelopeAcceptsHTTPAndJSONRPCErrors(t *testing.T) {
	_, err := decodeMCPEnvelope([]byte(`{"error":"UNAUTHORIZED","message":"a valid MCP service token is required"}`))
	if err == nil || !strings.Contains(err.Error(), "UNAUTHORIZED") || !strings.Contains(err.Error(), "service token") {
		t.Fatalf("string error must preserve code and message, got %v", err)
	}
	_, err = decodeMCPEnvelope([]byte(`{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"token missing"}}`))
	if err == nil || !strings.Contains(err.Error(), "token missing") {
		t.Fatalf("JSON-RPC object error must preserve message, got %v", err)
	}
	result, err := decodeMCPEnvelope([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}`))
	if err != nil || !strings.Contains(string(result), `"tools"`) {
		t.Fatalf("valid result must decode, result=%s err=%v", result, err)
	}
}

// The approval boundary is the whole safety story of the built-in agent. A
// read action must run without a human, while every write action must not —
// and diag.action is decided per action name, not per tool name.
func TestChatNeedsApproval(t *testing.T) {
	call := func(name, args string) llmclient.ToolCall {
		return llmclient.ToolCall{Function: llmclient.ToolCallFunction{Name: name, Arguments: args}}
	}
	reads := []llmclient.ToolCall{
		call("run_status", `{"environment":"103"}`),
		call("env_list", `{}`),
		call("diag_action", `{"action":"service_status"}`),
		call("diag_action", `{"action":"container_read"}`),
	}
	for _, item := range reads {
		if chatNeedsApproval(item) {
			t.Fatalf("%s must run without approval", chatToolLabel(item))
		}
	}
	writes := []llmclient.ToolCall{
		call("run_apply", `{"environment":"103"}`),
		call("run_stop", `{"run_id":"r1"}`),
		call("diag_action", `{"action":"service_restart","reason":"x"}`),
		call("diag_action", `{"action":"etcd_compact"}`),
	}
	for _, item := range writes {
		if !chatNeedsApproval(item) {
			t.Fatalf("%s must require approval", chatToolLabel(item))
		}
	}
}

// An unknown tool is not implicitly trusted. Anything absent from the read
// list must be treated as a write, otherwise a future tool added to the MCP
// surface would be auto-executed simply because nobody updated this table.
func TestChatNeedsApprovalDefaultsToWrite(t *testing.T) {
	call := llmclient.ToolCall{Function: llmclient.ToolCallFunction{Name: "brand_new_tool", Arguments: "{}"}}
	if !chatNeedsApproval(call) {
		t.Fatal("unknown tool must require approval")
	}
}

func TestChatToolLabelIncludesDiagAction(t *testing.T) {
	call := llmclient.ToolCall{Function: llmclient.ToolCallFunction{
		Name: "diag_action", Arguments: `{"action":"service_restart"}`,
	}}
	if got := chatToolLabel(call); got != "diag_action:service_restart" {
		t.Fatalf("label = %q", got)
	}
}

func TestRuntimeAgentInventoryIsEphemeralAndIdentifiesBaseURL(t *testing.T) {
	server := &Server{agents: map[string]Agent{
		"agt-demo": {
			ID:          "agt-demo",
			Host:        "192.0.2.10",
			BaseURL:     "http://192.0.2.10:18080",
			DisplayName: "demo-agent",
			Status:      "online",
		},
	}}
	messages := []llmclient.Message{
		{Role: "system", Content: "base prompt"},
		{Role: "user", Content: "检查 http://192.0.2.10:18080 上的容器"},
	}
	outbound := server.withRuntimeAgentInventory(messages)
	if len(outbound) != 2 || !strings.Contains(outbound[0].Content, "host=192.0.2.10") {
		t.Fatalf("runtime inventory missing Agent host: %#v", outbound)
	}
	if !strings.Contains(outbound[0].Content, "调用 diag_action") {
		t.Fatalf("runtime inventory must explain how to use the address: %s", outbound[0].Content)
	}
	if !strings.Contains(outbound[0].Content, "container_list") || !strings.Contains(outbound[0].Content, "target 只表示 Docker 容器名") {
		t.Fatalf("runtime inventory must explain the container discovery contract: %s", outbound[0].Content)
	}
	if messages[0].Content != "base prompt" {
		t.Fatal("runtime inventory must not mutate the persisted session transcript")
	}
	unrelated := server.withRuntimeAgentInventory([]llmclient.Message{
		{Role: "system", Content: "base prompt"},
		{Role: "user", Content: "统计 1000 并发下的错误率"},
	})
	if len(unrelated) != 2 || !strings.Contains(unrelated[0].Content, "共 1 个") {
		t.Fatal("every turn must receive the authoritative terminal inventory")
	}
}

func TestRuntimeAgentInventoryMatchesShortNodeNumber(t *testing.T) {
	server := &Server{agents: map[string]Agent{
		"agt-201": {
			ID:          "agt-201",
			Host:        "192.168.91.201",
			DisplayName: "jmeter-slave-201",
			Status:      "online",
			Transport:   "reverse",
		},
	}}
	out := server.runtimeAgentInventory([]llmclient.Message{{
		Role: "user", Content: "看下 201 的容器状态",
	}})
	for _, want := range []string{
		"host=192.168.91.201",
		"aliases=192.168.91.201|agt-201|jmeter-slave-201|201",
		"mentioned=true",
		"readonly_diagnostics=true",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("inventory missing %q:\n%s", want, out)
		}
	}
}

func TestAssistantRejectsNonLoopback(t *testing.T) {
	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	req := httptest.NewRequest(http.MethodPost, "/api/analysis/chat", strings.NewReader(`{"messages":[{"role":"user","content":"hi"}]}`))
	req.RemoteAddr = "203.0.113.7:40000"
	rec := httptest.NewRecorder()
	s.handleAssistantChat(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for a public peer, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestAssistantRequiresLLMConfig(t *testing.T) {
	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	req := analysisRequest(http.MethodPost, "/api/analysis/chat",
		strings.NewReader(`{"messages":[{"role":"user","content":"hi"}]}`))
	rec := httptest.NewRecorder()
	s.handleAssistantChat(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 without an LLM config, got %d %s", rec.Code, rec.Body.String())
	}
	var body map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if !strings.Contains(body["error"], "LLM 未配置") {
		t.Fatalf("error must name the missing config: %s", body["error"])
	}
}

// Running out of steps must not throw away the work already done. A looping
// model used to get a canned "limit reached" line; the operator lost every
// number the tool calls had produced. The wrap-up call now turns the tool log
// into a partial answer and names what is still missing.
func TestChatStepLimitReturnsPartialAnswer(t *testing.T) {
	var toolTurns, wrapTurns int
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Tools []any `json:"tools"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		if len(body.Tools) > 0 {
			toolTurns++
			// Vary the arguments: identical calls now trip the drift guard, and
			// this test is about exhausting the budget, not about drifting.
			_, _ = fmt.Fprintf(w, `{"choices":[{"message":{"content":"","tool_calls":[{"id":"c%d","type":"function","function":{"name":"run_status","arguments":"{\"i\":%d}"}}]}}]}`, toolTurns, toolTurns)
			return
		}
		wrapTurns++
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"已确认：当前环境吞吐 780 Mbps。未取到：CPS。"}}]}`))
	}))
	defer llm.Close()

	cfg := llmclient.Config{BaseURL: llm.URL, Model: "m"}
	server := &Server{}
	session := &chatSession{
		id:         "chat-step-limit",
		autonomous: true,
		tools:      []llmclient.Tool{{Type: "function"}},
		messages:   []llmclient.Message{{Role: "user", Content: "对比三套环境"}},
	}

	result, err := server.runChatLoop(context.Background(), session, cfg)
	if err != nil {
		t.Fatalf("runChatLoop: %v", err)
	}
	if result.Status != "step_limit" {
		t.Fatalf("status = %q, want step_limit", result.Status)
	}
	if result.Limit != chatAutonomousSteps || result.Steps != chatAutonomousSteps {
		t.Fatalf("steps/limit = %d/%d, want %d", result.Steps, result.Limit, chatAutonomousSteps)
	}
	if toolTurns != chatAutonomousSteps {
		t.Fatalf("tool turns = %d, want %d", toolTurns, chatAutonomousSteps)
	}
	if wrapTurns != 1 {
		t.Fatalf("wrap-up calls = %d, want 1", wrapTurns)
	}
	if !strings.Contains(result.Reply, "780 Mbps") {
		t.Fatalf("reply must keep the confirmed number: %q", result.Reply)
	}
	if !strings.Contains(result.Reply, "继续执行") {
		t.Fatalf("reply must tell the operator how to continue: %q", result.Reply)
	}
	found := false
	for _, message := range session.messages {
		if message.Role == "assistant" && strings.Contains(message.Content, "780 Mbps") {
			found = true
		}
	}
	if !found {
		t.Fatal("the partial answer must be persisted into the session")
	}
}

// The synthetic wrap-up instruction must not be stored: the next turn would
// otherwise look like the operator asked for a summary out of nowhere.
func TestChatStepLimitKeepsInstructionOutOfTranscript(t *testing.T) {
	turns := 0
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Tools []any `json:"tools"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if len(body.Tools) > 0 {
			turns++
			_, _ = fmt.Fprintf(w, `{"choices":[{"message":{"content":"","tool_calls":[{"id":"c%d","type":"function","function":{"name":"run_status","arguments":"{\"i\":%d}"}}]}}]}`, turns, turns)
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"partial"}}]}`))
	}))
	defer llm.Close()

	server := &Server{}
	session := &chatSession{
		id: "chat-limit-clean", autonomous: true,
		tools:    []llmclient.Tool{{Type: "function"}},
		messages: []llmclient.Message{{Role: "user", Content: "go"}},
	}
	if _, err := server.runChatLoop(context.Background(), session, llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatal(err)
	}
	for _, message := range session.messages {
		if strings.Contains(message.Content, "本轮工具调用次数已达上限") {
			t.Fatal("wrap-up instruction leaked into the stored transcript")
		}
	}
}

// Drift guard: a model that asks the same question three times is not making
// progress. Stop early and return what it has, instead of spending the whole
// 60-step budget on identical probes.
func TestChatStopsOnRepeatedIdenticalToolCalls(t *testing.T) {
	var toolTurns, wrapTurns int
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Tools []any `json:"tools"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		if len(body.Tools) > 0 {
			toolTurns++
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"","tool_calls":[{"id":"c1","type":"function","function":{"name":"run_status","arguments":"{}"}}]}}]}`))
			return
		}
		wrapTurns++
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"未取到：目标 CPU。已确认：Agent 在线。"}}]}`))
	}))
	defer llm.Close()

	server := &Server{}
	session := &chatSession{
		id: "chat-drift", autonomous: true,
		tools:    []llmclient.Tool{{Type: "function"}},
		messages: []llmclient.Message{{Role: "user", Content: "查 243 的 CPU"}},
	}
	result, err := server.runChatLoop(context.Background(), session, llmclient.Config{BaseURL: llm.URL, Model: "m"})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "drift" {
		t.Fatalf("status = %q, want drift", result.Status)
	}
	if toolTurns != chatRepeatLimit {
		t.Fatalf("tool turns = %d, want %d (must stop at the repeat limit)", toolTurns, chatRepeatLimit)
	}
	if wrapTurns != 1 {
		t.Fatalf("wrap-up calls = %d, want 1", wrapTurns)
	}
	if result.Limit != 0 {
		t.Fatalf("limit = %d, want 0 so the UI does not claim the budget was spent", result.Limit)
	}
	if !strings.Contains(result.Reply, "重复调用同一工具") {
		t.Fatalf("reply must explain the early stop: %q", result.Reply)
	}
	for _, message := range session.messages {
		if strings.Contains(message.Content, "本轮检测到重复调用") {
			t.Fatal("drift instruction leaked into the stored transcript")
		}
	}
}
