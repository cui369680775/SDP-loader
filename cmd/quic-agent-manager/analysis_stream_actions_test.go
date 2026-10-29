package main

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"quic-loader/internal/llmclient"
)

func TestAssistantStreamFinalCarriesApprovalActions(t *testing.T) {
	llm, _ := sseFixture(t, streamBody(
		`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"env_create","arguments":"{\"name\":\"103\"}"}}]}}]}`,
		`{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`,
	))

	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatalf("save config: %v", err)
	}
	req := analysisRequest(http.MethodPost, "/api/analysis/chat",
		strings.NewReader(`{"stream":true,"messages":[{"role":"user","content":"create env"}]}`))
	rec := newStreamRecorder()
	s.handleAssistantChat(rec, req)

	events := parseSSE(t, rec.Body.String())
	for _, pair := range events {
		if pair[0] != "final" {
			continue
		}
		var payload assistantChatResponse
		if err := json.Unmarshal([]byte(pair[1]), &payload); err != nil {
			t.Fatalf("decode final: %v", err)
		}
		if payload.Status != "pending_approval" {
			t.Fatalf("status = %q", payload.Status)
		}
		if len(payload.Actions) != 1 || payload.Actions[0].Tool != "env_create" || !payload.Actions[0].Write {
			t.Fatalf("actions = %+v", payload.Actions)
		}
		return
	}
	t.Fatalf("expected a final event, got %s", rec.Body.String())
}
