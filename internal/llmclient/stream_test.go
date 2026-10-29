package llmclient

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// sse writes one event per line, the way OpenAI-compatible gateways do.
func sseServer(t *testing.T, chunks []string, contentType string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if contentType != "" {
			w.Header().Set("Content-Type", contentType)
		}
		w.WriteHeader(http.StatusOK)
		for _, chunk := range chunks {
			fmt.Fprintf(w, "data: %s\n\n", chunk)
		}
		if strings.HasSuffix(contentType, "event-stream") {
			fmt.Fprint(w, "data: [DONE]\n\n")
		}
		_ = r
	}))
}

func streamClient(url string) *Client {
	return New(Config{BaseURL: url, Model: "m", APIKey: "k"})
}

func TestStreamAccumulatesTextAndReportsDeltas(t *testing.T) {
	server := sseServer(t, []string{
		`{"choices":[{"delta":{"content":"你好"}}]}`,
		`{"choices":[{"delta":{"content":"，世界"}}]}`,
		`{"choices":[{"delta":{},"finish_reason":"stop"}]}`,
	}, "text/event-stream")
	defer server.Close()

	var deltas []string
	text, calls, _, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, func(d string) {
		deltas = append(deltas, d)
	})
	if err != nil {
		t.Fatalf("stream failed: %v", err)
	}
	if text != "你好，世界" {
		t.Fatalf("text = %q", text)
	}
	if len(deltas) != 2 {
		t.Fatalf("expected 2 deltas, got %v", deltas)
	}
	if len(calls) != 0 {
		t.Fatalf("expected no tool calls, got %v", calls)
	}
}

func TestStreamAssemblesFragmentedToolCall(t *testing.T) {
	// Name arrives whole in the first fragment, arguments arrive split across
	// three later ones — the shape every OpenAI-compatible provider uses.
	server := sseServer(t, []string{
		`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"env_list","arguments":"{\"a\""}}]}}]}`,
		`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":1}"}}]}}]}`,
	}, "text/event-stream")
	defer server.Close()

	_, calls, _, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, []Tool{{Type: "function"}}, nil)
	if err != nil {
		t.Fatalf("stream failed: %v", err)
	}
	if len(calls) != 1 {
		t.Fatalf("expected 1 call, got %d (%v)", len(calls), calls)
	}
	if calls[0].ID != "call_1" || calls[0].Function.Name != "env_list" {
		t.Fatalf("call identity lost: %+v", calls[0])
	}
	if calls[0].Function.Arguments != `{"a":1}` {
		t.Fatalf("arguments not concatenated: %q", calls[0].Function.Arguments)
	}
	if calls[0].Type != "function" {
		t.Fatalf("type = %q", calls[0].Type)
	}
}

func TestStreamHandlesTwoParallelToolCalls(t *testing.T) {
	server := sseServer(t, []string{
		`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","function":{"name":"t1","arguments":"{}"}}]}}]}`,
		`{"choices":[{"delta":{"tool_calls":[{"index":1,"id":"b","function":{"name":"t2","arguments":"{}"}}]}}]}`,
		`{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`,
	}, "text/event-stream")
	defer server.Close()

	_, calls, _, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, nil)
	if err != nil {
		t.Fatalf("stream failed: %v", err)
	}
	if len(calls) != 2 || calls[0].ID != "a" || calls[1].ID != "b" {
		t.Fatalf("expected two ordered calls, got %+v", calls)
	}
}

func TestStreamStopsAtDoneMarkerWithoutFinishReason(t *testing.T) {
	// Some gateways close with [DONE] and no finish_reason at all.
	server := sseServer(t, []string{
		`{"choices":[{"delta":{"content":"ok"}}]}`,
	}, "text/event-stream")
	defer server.Close()

	text, _, _, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, nil)
	if err != nil || text != "ok" {
		t.Fatalf("text=%q err=%v", text, err)
	}
}

func TestStreamFallsBackToPlainJSONBody(t *testing.T) {
	// A gateway that ignores "stream": true. The reply is still usable.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"choices":[{"message":{"content":"整段回复"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}`)
	}))
	defer server.Close()

	var deltas []string
	text, _, usage, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, func(d string) {
		deltas = append(deltas, d)
	})
	if err != nil {
		t.Fatalf("stream failed: %v", err)
	}
	if text != "整段回复" {
		t.Fatalf("text = %q", text)
	}
	if len(deltas) != 1 || deltas[0] != "整段回复" {
		t.Fatalf("a non-streaming reply must be emitted once, got %v", deltas)
	}
	if usage.PromptTokens != 3 || usage.CompletionTokens != 2 {
		t.Fatalf("usage lost: %+v", usage)
	}
}

func TestStreamReportsMidStreamError(t *testing.T) {
	server := sseServer(t, []string{
		`{"error":{"message":"quota exceeded"}}`,
	}, "text/event-stream")
	defer server.Close()

	_, _, _, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, nil)
	if err == nil || !strings.Contains(err.Error(), "quota exceeded") {
		t.Fatalf("expected the provider error to surface, got %v", err)
	}
}

func TestStreamEmptyBodyIsAnError(t *testing.T) {
	server := sseServer(t, nil, "text/event-stream")
	defer server.Close()

	_, _, _, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, nil)
	if err == nil || !strings.Contains(err.Error(), "流式响应为空") {
		t.Fatalf("expected an empty-stream error, got %v", err)
	}
}

func TestStreamRetriesOnServerError(t *testing.T) {
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts == 1 {
			w.WriteHeader(http.StatusBadGateway)
			fmt.Fprint(w, `{"error":{"message":"upstream"}}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"重试成功\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()

	text, _, _, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, nil)
	if err != nil {
		t.Fatalf("expected the retry to succeed, got %v", err)
	}
	if text != "重试成功" {
		t.Fatalf("text = %q", text)
	}
	if attempts != 2 {
		t.Fatalf("expected 2 attempts, got %d", attempts)
	}
}

func TestStreamUnusableConfigFailsFast(t *testing.T) {
	client := New(Config{})
	_, _, _, err := client.StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, nil)
	if err == nil || !strings.Contains(err.Error(), "LLM 未配置") {
		t.Fatalf("expected a config error, got %v", err)
	}
}
