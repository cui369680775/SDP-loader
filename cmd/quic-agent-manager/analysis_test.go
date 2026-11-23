package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"quic-loader/internal/llmclient"
)

// analysisRequest builds a request as the local GUI would: httptest's default
// peer is a public address, which the AI endpoints now reject as non-loopback.
func analysisRequest(method, target string, body io.Reader) *http.Request {
	req := httptest.NewRequest(method, target, body)
	req.RemoteAddr = "127.0.0.1:51234"
	return req
}

// The AI endpoints hold the API key and can repoint base_url at any server, so
// an exposed Manager port must not offer them to remote callers.
func TestAnalysisEndpointsRejectNonLoopback(t *testing.T) {
	remote := func() *http.Request {
		req := httptest.NewRequest(http.MethodGet, "/api/analysis/config", nil)
		req.RemoteAddr = "203.0.113.7:40000"
		return req
	}
	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	for name, call := range map[string]func(*httptest.ResponseRecorder){
		"config": func(rec *httptest.ResponseRecorder) {
			s.handleAnalysisConfig(rec, remote())
		},
		"llm": func(rec *httptest.ResponseRecorder) {
			s.handleAnalysisLLM(rec, remote())
		},
		"test": func(rec *httptest.ResponseRecorder) {
			s.handleAnalysisTest(rec, remote())
		},
		"diag_start": func(rec *httptest.ResponseRecorder) {
			s.handleAnalysisDiagStart(rec, remote())
		},
		"diag_authorize": func(rec *httptest.ResponseRecorder) {
			s.handleAnalysisDiagAuthorize(rec, remote())
		},
	} {
		rec := httptest.NewRecorder()
		call(rec)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s from a public peer: expected 403, got %d %s", name, rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "仅限本机访问") {
			t.Fatalf("%s: rejection reason missing: %s", name, rec.Body.String())
		}
	}

	// The opt-out keeps a deliberately networked deployment working.
	s.analysisRemote = true
	rec := httptest.NewRecorder()
	s.handleAnalysisConfig(rec, remote())
	if rec.Code == http.StatusForbidden {
		t.Fatalf("-analysis-remote must allow remote callers, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestIsLoopbackPeer(t *testing.T) {
	for _, peer := range []string{"127.0.0.1:80", "127.5.5.5:80", "[::1]:80", "[::ffff:127.0.0.1]:80"} {
		if !isLoopbackPeer(peer) {
			t.Fatalf("expected loopback: %q", peer)
		}
	}
	for _, peer := range []string{"192.168.1.7:80", "203.0.113.7:80", "not-an-ip:80", ""} {
		if isLoopbackPeer(peer) {
			t.Fatalf("expected non-loopback: %q", peer)
		}
	}
}

func TestAnalysisConfigRoundtrip(t *testing.T) {
	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}

	post := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		s.handleAnalysisConfig(rec, analysisRequest(http.MethodPost, "/api/analysis/config", strings.NewReader(body)))
		return rec
	}
	if rec := post(`{"base_url":"http://llm.test/v1","api_key":"sk-secret-abcdef","model":"qwen-max"}`); rec.Code != http.StatusOK {
		t.Fatalf("config save failed: %d %s", rec.Code, rec.Body.String())
	}

	rec := httptest.NewRecorder()
	s.handleAnalysisConfig(rec, analysisRequest(http.MethodGet, "/api/analysis/config", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("config read failed: %d", rec.Code)
	}
	var got struct {
		Config struct {
			BaseURL string `json:"base_url"`
			APIKey  string `json:"api_key"`
			Model   string `json:"model"`
		} `json:"config"`
		APIKeySet  bool `json:"api_key_set"`
		Configured bool `json:"configured"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Config.APIKey == "sk-secret-abcdef" || got.Config.APIKey == "" || !strings.Contains(got.Config.APIKey, "****") {
		t.Fatalf("api key must be returned masked, got %q", got.Config.APIKey)
	}
	if !got.APIKeySet || !got.Configured {
		t.Fatalf("unexpected flags: %+v", got)
	}

	// Empty api_key on save must keep the stored secret.
	if rec := post(`{"base_url":"http://llm.test/v2","model":"qwen2"}`); rec.Code != http.StatusOK {
		t.Fatalf("config update failed: %d %s", rec.Code, rec.Body.String())
	}
	cfg := s.loadLLMConfig()
	if cfg.APIKey != "sk-secret-abcdef" {
		t.Fatalf("stored key lost on empty update: %q", cfg.APIKey)
	}
	if cfg.BaseURL != "http://llm.test/v2" || cfg.Model != "qwen2" {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}

func TestAnalysisLLMKnowledgeInjection(t *testing.T) {
	var lastUserPrompt string
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, message := range body.Messages {
			if message.Role == "user" {
				lastUserPrompt = message.Content
			}
		}
		_, _ = w.Write(llmJSONResponse(`{"summary":"ok","confidence":"medium","data_quality":"partial","findings":[{"title":"t","severity":"info","detail":"d","evidence_refs":["data.basic"]}],"limitations":[],"recommendations":[]}`))
	}))
	defer llm.Close()

	dir := t.TempDir()
	historyPath := filepath.Join(dir, "run-history.json")
	if err := os.WriteFile(historyPath, []byte(`[{"id":"run-1","status":"done"}]`), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{historyPath: historyPath, llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatal(err)
	}

	// 默认：注入内嵌知识库
	rec := httptest.NewRecorder()
	s.handleAnalysisLLM(rec, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"run-1"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("analysis failed: %d %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		KnowledgeDocs []string `json:"knowledge_docs"`
		EvidenceKeys  []string `json:"evidence_keys"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.KnowledgeDocs) == 0 {
		t.Fatalf("expected embedded knowledge docs, got none (evidence=%v)", resp.EvidenceKeys)
	}
	if !strings.Contains(lastUserPrompt, "data.knowledge") {
		t.Fatalf("prompt must carry the knowledge chapter: %s", lastUserPrompt[:200])
	}

	// include_knowledge=false：关闭注入
	rec2 := httptest.NewRecorder()
	s.handleAnalysisLLM(rec2, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"run-1","include_knowledge":false}`)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("analysis failed: %d %s", rec2.Code, rec2.Body.String())
	}
	var resp2 struct {
		KnowledgeDocs []string `json:"knowledge_docs"`
		EvidenceKeys  []string `json:"evidence_keys"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &resp2); err != nil {
		t.Fatal(err)
	}
	if len(resp2.KnowledgeDocs) != 0 {
		t.Fatalf("knowledge must be disabled: %v", resp2.KnowledgeDocs)
	}
	if strings.Contains(lastUserPrompt, "data.knowledge") {
		t.Fatal("knowledge chapter leaked into prompt when disabled")
	}
}

func TestAnalysisLLMStreamsProgressAndValidatedResult(t *testing.T) {
	report := `{"summary":"ok","confidence":"medium","data_quality":"partial","findings":[{"title":"t","severity":"info","detail":"d","evidence_refs":["data.basic"]}],"limitations":[],"recommendations":[]}`
	var upstreamStream bool
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Stream bool `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		upstreamStream = body.Stream
		encoded, _ := json.Marshal(report)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(streamBody(`{"choices":[{"delta":{"content":`+string(encoded)+`}}]}`, `{"choices":[{"delta":{},"finish_reason":"stop"}]}`)))
	}))
	defer llm.Close()

	dir := t.TempDir()
	historyPath := filepath.Join(dir, "run-history.json")
	if err := os.WriteFile(historyPath, []byte(`[{"id":"run-1","status":"done"}]`), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{historyPath: historyPath, llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatal(err)
	}

	req := analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"run-1","include_knowledge":false}`))
	req.Header.Set("Accept", "text/event-stream")
	rec := newStreamRecorder()
	s.handleAnalysisLLM(rec, req)

	if !upstreamStream {
		t.Fatal("streaming client request must enable upstream streaming")
	}
	events := parseSSE(t, rec.Body.String())
	if len(events) < 3 || events[0][0] != "progress" || events[len(events)-1][0] != "result" {
		t.Fatalf("expected progress followed by validated result, got %#v", events)
	}
	for _, event := range events {
		if event[0] == "delta" {
			t.Fatal("unvalidated model JSON must not be sent to the UI")
		}
	}
	var result analysisLLMResponse
	if err := json.Unmarshal([]byte(events[len(events)-1][1]), &result); err != nil {
		t.Fatalf("invalid result event: %v", err)
	}
	if result.Report.Summary != "ok" || len(result.EvidenceKeys) == 0 {
		t.Fatalf("result was not sanitized/complete: %+v", result)
	}
}

func TestAnalysisLLMEgressPolicyFromConfig(t *testing.T) {
	var lastUserPrompt string
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, message := range body.Messages {
			if message.Role == "user" {
				lastUserPrompt = message.Content
			}
		}
		_, _ = w.Write(llmJSONResponse(`{"summary":"ok","confidence":"medium","data_quality":"partial","findings":[{"title":"t","severity":"info","detail":"d","evidence_refs":["data.basic"]}],"limitations":[],"recommendations":[]}`))
	}))
	defer llm.Close()

	dir := t.TempDir()
	historyPath := filepath.Join(dir, "run-history.json")
	record := `[{"id":"run-1","status":"done","execLog":["2026-09-28T10:03:12 ERROR dial failed Authorization: TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN"]}]`
	if err := os.WriteFile(historyPath, []byte(record), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{historyPath: historyPath, llmConfigPath: filepath.Join(dir, "llm-config.json")}
	// hide_logs=true + 默认脱敏
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m", HideLogs: true}); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	s.handleAnalysisLLM(rec, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"run-1"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("analysis failed: %d %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		EvidenceKeys []string `json:"evidence_keys"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	for _, key := range resp.EvidenceKeys {
		if key == "data.logs" {
			t.Fatal("hide_logs must remove the logs chapter")
		}
	}
	if strings.Contains(lastUserPrompt, "data.logs") {
		t.Fatal("logs leaked into prompt with hide_logs=true")
	}

	// keep_sensitive=true 关闭脱敏
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m", KeepSensitive: true}); err != nil {
		t.Fatal(err)
	}
	rec2 := httptest.NewRecorder()
	s.handleAnalysisLLM(rec2, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"run-1","include_knowledge":false}`)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("analysis failed: %d %s", rec2.Code, rec2.Body.String())
	}
	if !strings.Contains(lastUserPrompt, "TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN") {
		t.Fatal("keep_sensitive must send the raw token")
	}
	// 默认配置（无 hide_logs）日志仍在
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatal(err)
	}
	rec3 := httptest.NewRecorder()
	s.handleAnalysisLLM(rec3, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"run-1","include_knowledge":false}`)))
	if rec3.Code != http.StatusOK {
		t.Fatalf("analysis failed: %d %s", rec3.Code, rec3.Body.String())
	}
	if !strings.Contains(lastUserPrompt, "data.logs") || strings.Contains(lastUserPrompt, "TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN") {
		t.Fatal("default config must include logs but redact the token")
	}
}

func TestAnalysisTestEndpoint(t *testing.T) {
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"deepseek-v3"}]}`))
	}))
	defer llm.Close()

	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "deepseek-v3"}); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	s.handleAnalysisTest(rec, analysisRequest(http.MethodPost, "/api/analysis/test", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "deepseek-v3") {
		t.Fatalf("expected 200 with model note, got %d %s", rec.Code, rec.Body.String())
	}
	var testResp struct {
		Models []string `json:"models"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &testResp); err != nil {
		t.Fatal(err)
	}
	if len(testResp.Models) == 0 || testResp.Models[0] != "deepseek-v3" {
		t.Fatalf("test endpoint must surface the model list for the GUI dropdown, got %v", testResp.Models)
	}

	// Unconfigured endpoint must fail fast with 400.
	empty := &Server{llmConfigPath: filepath.Join(dir, "absent.json")}
	rec2 := httptest.NewRecorder()
	empty.handleAnalysisTest(rec2, analysisRequest(http.MethodPost, "/api/analysis/test", nil))
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for missing config, got %d", rec2.Code)
	}
}

func TestAnalysisTestWithoutModelListsModels(t *testing.T) {
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"qwen-max"},{"id":"deepseek-v3"}]}`))
	}))
	defer llm.Close()

	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	// 只保存了 base_url（key 可选），模型名留空——测试连接仍应成功并返回模型列表。
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL}); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	s.handleAnalysisTest(rec, analysisRequest(http.MethodPost, "/api/analysis/test", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		OK     bool     `json:"ok"`
		Models []string `json:"models"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.OK || len(resp.Models) != 2 {
		t.Fatalf("expected ok with 2 models, got %s", rec.Body.String())
	}
}

func TestAnalysisTestTransientConfigDoesNotPersist(t *testing.T) {
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"qwen-max"}]}`))
	}))
	defer llm.Close()

	dir := t.TempDir()
	path := filepath.Join(dir, "llm-config.json")
	s := &Server{llmConfigPath: path}

	// 表单里未保存的可用配置：直接测试，应当成功，且测试本身不落盘。
	rec := httptest.NewRecorder()
	s.handleAnalysisTest(rec, analysisRequest(http.MethodPost, "/api/analysis/test",
		strings.NewReader(`{"base_url":"`+llm.URL+`","api_key":"sk-typed","model":""}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("transient config test failed: %d %s", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("测试连接不得写入 llm-config.json")
	}

	// 写错的地址：测试失败，同样不能污染任何已保存配置。
	rec2 := httptest.NewRecorder()
	s.handleAnalysisTest(rec2, analysisRequest(http.MethodPost, "/api/analysis/test",
		strings.NewReader(`{"base_url":"http://127.0.0.1:1/v1"}`)))
	if rec2.Code == http.StatusOK {
		t.Fatal("unreachable endpoint must fail the test")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("失败的测试不得写入 llm-config.json")
	}
}

func TestAnalysisConfigWarnsWhenRemoteBaseURLKeepsKey(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json"), analysisRemote: true}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: "https://old.example/v1", APIKey: "sk-old", Model: "m"}); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	s.handleAnalysisConfig(rec, analysisRequest(http.MethodPost, "/api/analysis/config",
		strings.NewReader(`{"base_url":"https://new.example/v1","model":"m"}`)))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "warning") {
		t.Fatalf("远程模式换base_url 沿用旧密钥必须带warning，得到 %d %s", rec.Code, rec.Body.String())
	}
	if stored := s.loadLLMConfig(); stored.APIKey != "sk-old" || stored.BaseURL != "https://new.example/v1" {
		t.Fatalf("配置应被保存（原密钥保留），实际 %+v", stored)
	}

	// 本机模式不做噪音提示。
	local := &Server{llmConfigPath: filepath.Join(dir, "local.json")}
	if err := local.saveLLMConfig(llmclient.Config{BaseURL: "https://old.example/v1", APIKey: "sk-old", Model: "m"}); err != nil {
		t.Fatal(err)
	}
	rec2 := httptest.NewRecorder()
	local.handleAnalysisConfig(rec2, analysisRequest(http.MethodPost, "/api/analysis/config",
		strings.NewReader(`{"base_url":"https://new.example/v1","model":"m"}`)))
	if strings.Contains(rec2.Body.String(), "warning") {
		t.Fatalf("本机模式不应出现warning：%s", rec2.Body.String())
	}
}

func TestAnalysisLLMMissingConfig(t *testing.T) {
	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "missing.json")}
	rec := httptest.NewRecorder()
	s.handleAnalysisLLM(rec, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"x"}`)))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "未配置") {
		t.Fatalf("expected 400 unconfigured, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestAnalysisLLMUnknownRecord(t *testing.T) {
	dir := t.TempDir()
	historyPath := filepath.Join(dir, "run-history.json")
	if err := os.WriteFile(historyPath, []byte(`[{"id":"run-1"}]`), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{historyPath: historyPath, llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: "http://llm.test/v1", Model: "m"}); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	s.handleAnalysisLLM(rec, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"nope"}`)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d %s", rec.Code, rec.Body.String())
	}
}

// llmJSONResponse wraps a raw report JSON string as an OpenAI chat response,
// avoiding manual quote-escaping in test fixtures.
func llmJSONResponse(content string) []byte {
	payload, err := json.Marshal(map[string]any{
		"choices": []any{
			map[string]any{"message": map[string]any{"content": content}},
		},
	})
	if err != nil {
		panic(err)
	}
	return payload
}

func TestAnalysisLLMEndToEndWithMockLLM(t *testing.T) {
	var calls int32
	var lastAuth string
	var lastUserPrompt string
	reportJSON := `{"summary":"CPU 在 10:03 达到 96.4%，与业务超时日志时间吻合。","confidence":"high","data_quality":"partial","findings":[{"title":"CPU 尖峰","severity":"warning","detail":"cpu_usage_pct 峰值 96.4% 超过 85% 阈值，同期出现 dial timeout。","evidence_refs":["data.logs","data.nonexistent"]}],"limitations":["监控覆盖 1/2"],"recommendations":["排查 svc-a 上与压测重合的业务进程"]}`
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		lastAuth = r.Header.Get("Authorization")
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, message := range body.Messages {
			if message.Role == "user" {
				lastUserPrompt = message.Content
			}
		}
		_, _ = w.Write(llmJSONResponse(reportJSON))
	}))
	defer llm.Close()

	dir := t.TempDir()
	historyPath := filepath.Join(dir, "run-history.json")
	record := `[{"id":"run-1","name":"控制层","status":"done","domain":"control","rows":[{"label":"overall","samples":1000,"success":990,"fail":10,"tps":150}],"execLog":["2026-09-28T10:03:12 ERROR dial tcp timeout"]}]`
	if err := os.WriteFile(historyPath, []byte(record), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{historyPath: historyPath, llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, APIKey: "sk-test-key", Model: "test-model"}); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	s.handleAnalysisLLM(rec, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"run-1"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("analysis failed: %d %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Report struct {
			Summary  string `json:"summary"`
			Findings []struct {
				Title        string   `json:"title"`
				EvidenceRefs []string `json:"evidence_refs"`
			} `json:"findings"`
		} `json:"report"`
		RecordID     string   `json:"record_id"`
		Model        string   `json:"model"`
		EvidenceKeys []string `json:"evidence_keys"`
		Attempts     int      `json:"attempts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Report.Summary == "" || len(resp.Report.Findings) != 1 {
		t.Fatalf("unexpected report: %+v", resp.Report)
	}
	if resp.RecordID != "run-1" || resp.Model != "test-model" || resp.Attempts != 1 {
		t.Fatalf("unexpected response meta: %+v", resp)
	}
	if lastAuth != "Bearer sk-test-key" {
		t.Fatalf("api key not forwarded: %q", lastAuth)
	}
	if !strings.Contains(lastUserPrompt, "run-1") || !strings.Contains(lastUserPrompt, "data.logs") {
		t.Fatalf("prompt must carry record context and evidence keys: %s", lastUserPrompt)
	}
	have := map[string]bool{}
	for _, key := range resp.EvidenceKeys {
		have[key] = true
	}
	for _, want := range []string{"data.basic", "data.result_rows", "data.logs"} {
		if !have[want] {
			t.Errorf("missing evidence key %q in %v", want, resp.EvidenceKeys)
		}
	}
	if atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("expected exactly 1 LLM call, got %d", calls)
	}
}

func TestAnalysisLLMRepairsInvalidOutputOnce(t *testing.T) {
	var calls int32
	firstJSON := `{"summary":"ok","confidence":"high","data_quality":"partial","findings":[]}`
	secondJSON := `{"summary":"ok","confidence":"high","data_quality":"partial","findings":[{"title":"t","severity":"info","detail":"d","evidence_refs":["data.basic"]}]}`
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) == 1 {
			_, _ = w.Write(llmJSONResponse(firstJSON))
			return
		}
		_, _ = w.Write(llmJSONResponse(secondJSON))
	}))
	defer llm.Close()

	dir := t.TempDir()
	historyPath := filepath.Join(dir, "run-history.json")
	if err := os.WriteFile(historyPath, []byte(`[{"id":"run-1","status":"done"}]`), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{historyPath: historyPath, llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	s.handleAnalysisLLM(rec, analysisRequest(http.MethodPost, "/api/analysis/llm", strings.NewReader(`{"record_id":"run-1"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("analysis failed: %d %s", rec.Code, rec.Body.String())
	}
	if atomic.LoadInt32(&calls) != 2 {
		t.Fatalf("expected one repair retry (2 calls), got %d", calls)
	}
	var resp struct {
		Attempts int `json:"attempts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Attempts != 2 {
		t.Fatalf("expected attempts=2, got %d", resp.Attempts)
	}
}

// The packaged desktop passes -work-dir, so a hard-coded ./manager-data
// default splits "where the key is saved" from "where it is read".
func TestResolveLLMConfigPathFollowsWorkDir(t *testing.T) {
	if got := resolveLLMConfigPath("", `C:\data`); got != filepath.Join(`C:\data`, "llm-config.json") {
		t.Fatalf("work dir default = %q", got)
	}
	if got := resolveLLMConfigPath("", ""); got != filepath.Join("./manager-data", "llm-config.json") {
		t.Fatalf("empty default = %q", got)
	}
	explicit := filepath.Join(t.TempDir(), "custom.json")
	if got := resolveLLMConfigPath(explicit, `C:\data`); got != explicit {
		t.Fatalf("explicit path must win, got %q", got)
	}
}
