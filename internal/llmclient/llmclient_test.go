package llmclient

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestCompleteSuccessAndAuthHeader(t *testing.T) {
	var gotAuth, gotPath string
	var gotBody chatRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"summary\":\"ok\"}"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, APIKey: "secret-key", Model: "test-model"})
	content, usage, err := client.Complete(context.Background(), []Message{{Role: "user", Content: "hi"}})
	if err != nil {
		t.Fatalf("Complete failed: %v", err)
	}
	if content != `{"summary":"ok"}` {
		t.Fatalf("unexpected content: %q", content)
	}
	if usage.PromptTokens != 10 || usage.CompletionTokens != 5 {
		t.Fatalf("unexpected usage: %+v", usage)
	}
	if gotAuth != "Bearer secret-key" {
		t.Fatalf("unexpected auth header: %q", gotAuth)
	}
	if gotPath != "/chat/completions" {
		t.Fatalf("unexpected path: %q", gotPath)
	}
	if gotBody.Model != "test-model" || gotBody.Stream {
		t.Fatalf("unexpected request body: %+v", gotBody)
	}
}

func TestCompleteRetriesOn500(t *testing.T) {
	var calls int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) == 1 {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`boom`))
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"recovered"}}]}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, Model: "m"})
	content, _, err := client.Complete(context.Background(), []Message{{Role: "user", Content: "hi"}})
	if err != nil {
		t.Fatalf("Complete failed: %v", err)
	}
	if content != "recovered" {
		t.Fatalf("unexpected content: %q", content)
	}
	if atomic.LoadInt32(&calls) != 2 {
		t.Fatalf("expected 2 attempts, got %d", calls)
	}
}

func TestCompleteDoesNotRetryOn400(t *testing.T) {
	var calls int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"bad request"}}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, Model: "m"})
	_, _, err := client.Complete(context.Background(), []Message{{Role: "user", Content: "hi"}})
	if err == nil {
		t.Fatal("expected error")
	}
	if atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("400 must not be retried, attempts=%d", calls)
	}
	if !strings.Contains(err.Error(), "HTTP 400") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestCompleteRejectsEmptyConfig(t *testing.T) {
	client := New(Config{})
	if _, _, err := client.Complete(context.Background(), nil); err == nil {
		t.Fatal("expected config error")
	}
}

func TestMaskKey(t *testing.T) {
	masked := MaskKey("sk-abcdefghijklmnop")
	if masked == "" || masked == "sk-abcdefghijklmnop" || !strings.Contains(masked, "****") {
		t.Fatalf("mask failed: %q", masked)
	}
	if MaskKey("") != "" {
		t.Fatal("empty key must stay empty")
	}
	if MaskKey("short") != "****" {
		t.Fatalf("short key must be fully masked, got %q", MaskKey("short"))
	}
}

func TestTestConnectionViaModels(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"qwen-max"}]}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, APIKey: "k", Model: "qwen-max"})
	note, err := client.TestConnection(context.Background())
	if err != nil {
		t.Fatalf("TestConnection failed: %v", err)
	}
	if !strings.Contains(note, "qwen-max") {
		t.Fatalf("unexpected note: %q", note)
	}
}

func TestTestConnectionFallsBackToChat(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/models" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"pong"}}]}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, Model: "m"})
	if _, err := client.TestConnection(context.Background()); err != nil {
		t.Fatalf("TestConnection failed: %v", err)
	}
}

func TestCompleteHonorsContextTimeout(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(200 * time.Millisecond)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"late"}}]}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, Model: "m", TimeoutSec: 1})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, _, err := client.Complete(ctx, []Message{{Role: "user", Content: "hi"}}); err == nil {
		t.Fatal("expected context timeout error")
	}
}

func TestListModels(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.Header.Get("Authorization") != "Bearer k" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"deepseek-v3"},{"id":"qwen-max"},{"id":"deepseek-v3"}]}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, APIKey: "k", Model: "deepseek-v3"})
	models, err := client.ListModels(context.Background())
	if err != nil {
		t.Fatalf("ListModels failed: %v", err)
	}
	joined := strings.Join(models, ",")
	if joined != "deepseek-v3,qwen-max" {
		t.Fatalf("expected deduped model ids, got %q", joined)
	}
}

func TestListModelsRejectsEmptyAndUnreachable(t *testing.T) {
	empty := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	defer empty.Close()
	if _, err := New(Config{BaseURL: empty.URL, Model: "m"}).ListModels(context.Background()); err == nil {
		t.Fatal("empty model list must be an error so callers fall back to manual input")
	}

	missing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer missing.Close()
	if _, err := New(Config{BaseURL: missing.URL, Model: "m"}).ListModels(context.Background()); err == nil {
		t.Fatal("endpoints without /models must fall back gracefully")
	}
}

func TestListModelsWithoutModelSelected(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"qwen-max"},{"id":"deepseek-v3"}]}`))
	}))
	defer server.Close()

	// 只配了 base_url + key、还没选模型时也要能列出可用模型。
	models, err := New(Config{BaseURL: server.URL, APIKey: "k"}).ListModels(context.Background())
	if err != nil {
		t.Fatalf("ListModels without a model must work: %v", err)
	}
	if strings.Join(models, ",") != "qwen-max,deepseek-v3" {
		t.Fatalf("unexpected model list %v", models)
	}
}

func TestTestConnectionWithoutModelListsModels(t *testing.T) {
	withModels := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"qwen-max"}]}`))
	}))
	defer withModels.Close()
	note, err := New(Config{BaseURL: withModels.URL}).TestConnection(context.Background())
	if err != nil {
		t.Fatalf("TestConnection without a model must succeed via /models: %v", err)
	}
	if !strings.Contains(note, "qwen-max") {
		t.Fatalf("unexpected note: %q", note)
	}

	// 端点不提供模型列表且尚未选择模型名时不能报错，只能提示手动选择。
	noModels := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer noModels.Close()
	note, err = New(Config{BaseURL: noModels.URL}).TestConnection(context.Background())
	if err != nil {
		t.Fatalf("reachable endpoint without /models must not fail: %v", err)
	}
	if !strings.Contains(note, "未提供模型列表") {
		t.Fatalf("unexpected note: %q", note)
	}
}

func TestListModelsRequiresBaseURL(t *testing.T) {
	if _, err := New(Config{Model: "m"}).ListModels(context.Background()); err == nil {
		t.Fatal("missing base_url must be rejected")
	}
}

func TestWithDefaults(t *testing.T) {
	cfg := Config{BaseURL: "http://x/", Model: " m "}.WithDefaults()
	if cfg.TimeoutSec != 180 || cfg.MaxTokens != 4096 {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if cfg.BaseURL != "http://x" || cfg.Model != "m" {
		t.Fatalf("unexpected normalization: %+v", cfg)
	}
	if cfg.JSONMode {
		t.Fatal("json_mode must default to off for provider compatibility")
	}
}

// Operators paste whatever the provider console shows. Every one of these used
// to produce a doubled path (…/v1/chat/completions/chat/completions) and a 404
// that read like a bad key.
func TestNormalizeBaseURLAcceptsCommonPastes(t *testing.T) {
	cases := map[string]string{
		"https://api.deepseek.com":                     "https://api.deepseek.com",
		"https://api.deepseek.com/":                    "https://api.deepseek.com",
		"https://api.deepseek.com/v1":                  "https://api.deepseek.com/v1",
		"https://api.deepseek.com/v1/":                 "https://api.deepseek.com/v1",
		"  https://api.deepseek.com/v1  ":              "https://api.deepseek.com/v1",
		"https://api.deepseek.com/v1/chat/completions": "https://api.deepseek.com/v1",
		"https://api.deepseek.com/v1/models":           "https://api.deepseek.com/v1",
		"https://gw.example.com/v1?tenant=a":           "https://gw.example.com/v1",
		"https://gw.example.com/v1#top":                "https://gw.example.com/v1",
		"":                                             "",
	}
	for in, want := range cases {
		if got := NormalizeBaseURL(in); got != want {
			t.Errorf("NormalizeBaseURL(%q) = %q, want %q", in, got, want)
		}
	}
}

// A bare host must still work: try it, then fall back to /v1 on a 404.
func TestCompleteFallsBackToV1Prefix(t *testing.T) {
	var hits []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits = append(hits, r.URL.Path)
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, Model: "m"})
	content, _, err := client.Complete(context.Background(), []Message{{Role: "user", Content: "hi"}})
	if err != nil {
		t.Fatalf("Complete should have fallen back to /v1: %v (hits=%v)", err, hits)
	}
	if content != "ok" {
		t.Fatalf("content = %q", content)
	}
	if len(hits) < 2 || hits[1] != "/v1/chat/completions" {
		t.Fatalf("expected a /v1 retry, got %v", hits)
	}
}

// A pasted full endpoint must not be doubled.
func TestCompleteAcceptsFullEndpointPaste(t *testing.T) {
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL + "/v1/chat/completions", Model: "m"})
	if _, _, err := client.Complete(context.Background(), []Message{{Role: "user", Content: "hi"}}); err != nil {
		t.Fatalf("Complete failed: %v", err)
	}
	if len(paths) != 1 || paths[0] != "/v1/chat/completions" {
		t.Fatalf("expected exactly /v1/chat/completions, got %v", paths)
	}
}

// 401 must stay final: retrying /v1 on an auth error only doubles the wait and
// hides the real cause behind the last attempt's message.
func TestCompleteDoesNotFallBackOnAuthError(t *testing.T) {
	var hits int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		http.Error(w, "unauthorized", http.StatusUnauthorized)
	}))
	defer server.Close()

	client := New(Config{BaseURL: server.URL, Model: "m"})
	_, _, err := client.Complete(context.Background(), []Message{{Role: "user", Content: "hi"}})
	if err == nil {
		t.Fatal("expected an auth error")
	}
	if hits != 1 {
		t.Fatalf("auth failure must not be retried across prefixes, hits=%d", hits)
	}
	if !strings.Contains(err.Error(), "401") {
		t.Fatalf("error should name the status: %v", err)
	}
}

func TestListModelsFallsBackToV1Prefix(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"a"},{"id":"b"}]}`))
	}))
	defer server.Close()

	models, err := New(Config{BaseURL: server.URL}).ListModels(context.Background())
	if err != nil {
		t.Fatalf("ListModels should have fallen back: %v", err)
	}
	if len(models) != 2 {
		t.Fatalf("models = %v", models)
	}
}

// "没有模型列表"和"地址不对"是两件事，前者能救（手填模型名），后者不能。
func TestProbeReachableDistinguishesStates(t *testing.T) {
	cases := []struct {
		name   string
		status int
		want   string
	}{
		{"no models route", http.StatusNotFound, "未提供模型列表"},
		{"bad key", http.StatusUnauthorized, "鉴权未通过"},
		{"server error", http.StatusInternalServerError, ""},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Error(w, "nope", test.status)
			}))
			defer server.Close()

			note, err := New(Config{BaseURL: server.URL}).ProbeReachable(context.Background())
			if test.want == "" {
				if err == nil {
					t.Fatalf("expected an error, got note %q", note)
				}
				return
			}
			if err != nil {
				t.Fatalf("expected a note, got error: %v", err)
			}
			if !strings.Contains(note, test.want) {
				t.Fatalf("note = %q, want it to mention %q", note, test.want)
			}
		})
	}
}
