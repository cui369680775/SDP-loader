package apierr

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestErrorJSONKeepsLegacyErrorAndStructuredFields(t *testing.T) {
	err := New(http.StatusUnauthorized, "AUTH_TOKEN_MISSING", "auth", "本地 Agent 需要 Token").
		WithWhere(Where{Service: "quic-remote-agent", Component: "agent.token_guard", Endpoint: "POST /api/seed/start", Target: "127.0.0.1:60442"}).
		WithCause("请求头 X-Agent-Token 缺失").
		WithHint("请求头加入 X-Agent-Token", "检查 60442 端口进程归属").
		Normalize(httptest.NewRequest(http.MethodPost, "/api/seed/start", nil), "quic-remote-agent", "agent.token_guard")

	raw, marshalErr := json.Marshal(err)
	if marshalErr != nil {
		t.Fatal(marshalErr)
	}
	var payload map[string]any
	if unmarshalErr := json.Unmarshal(raw, &payload); unmarshalErr != nil {
		t.Fatal(unmarshalErr)
	}
	if payload["error"] != "本地 Agent 需要 Token" {
		t.Fatalf("legacy error field = %v", payload["error"])
	}
	if payload["code"] != "AUTH_TOKEN_MISSING" {
		t.Fatalf("code = %v", payload["code"])
	}
	if payload["request_id"] == "" {
		t.Fatalf("expected generated request id, got %v", payload["request_id"])
	}
	if hints, ok := payload["hint"].([]any); !ok || len(hints) != 2 {
		t.Fatalf("hint = %#v", payload["hint"])
	}
}

func TestRequestIDMiddlewareReusesInboundAndRejectsUnsafeIDs(t *testing.T) {
	var got string
	handler := RequestIDMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = RequestIDFrom(r)
		w.WriteHeader(http.StatusNoContent)
	}))

	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set(RequestIDHeader, "trace-123")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if got != "trace-123" || rec.Header().Get(RequestIDHeader) != "trace-123" {
		t.Fatalf("got=%q header=%q", got, rec.Header().Get(RequestIDHeader))
	}

	req = httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set(RequestIDHeader, "bad\nvalue")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if got == "" || strings.ContainsAny(got, "\n\r") {
		t.Fatalf("unsafe request id was not replaced: %q", got)
	}
	if !strings.HasPrefix(got, "req-") {
		t.Fatalf("generated request id = %q", got)
	}
}
