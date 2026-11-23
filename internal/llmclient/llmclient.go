// Package llmclient is a minimal OpenAI-compatible chat-completions client.
// It is intentionally protocol-tolerant: any endpoint that speaks
// POST {base}/chat/completions with Bearer auth (OpenAI, DeepSeek, vLLM,
// Ollama, Azure-compatible gateways) works without code changes.
package llmclient

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	BaseURL     string  `json:"base_url"`
	APIKey      string  `json:"api_key"`
	Model       string  `json:"model"`
	TimeoutSec  int     `json:"timeout_sec"`
	MaxTokens   int     `json:"max_tokens"`
	Temperature float64 `json:"temperature"`
	JSONMode    bool    `json:"json_mode"`
	// KeepSensitive sends the analysis context WITHOUT credential/identity
	// redaction. Default false (redacted) — only safe for in-house endpoints.
	KeepSensitive bool `json:"keep_sensitive,omitempty"`
	// HideLogs excludes log lines from the analysis context entirely.
	HideLogs bool `json:"hide_logs,omitempty"`
}

func (c Config) WithDefaults() Config {
	if c.TimeoutSec <= 0 {
		c.TimeoutSec = 180
	}
	if c.TimeoutSec > 900 {
		c.TimeoutSec = 900
	}
	if c.MaxTokens <= 0 {
		c.MaxTokens = 4096
	}
	if c.Temperature < 0 {
		c.Temperature = 0.2
	}
	c.BaseURL = NormalizeBaseURL(c.BaseURL)
	c.APIKey = strings.TrimSpace(c.APIKey)
	c.Model = strings.TrimSpace(c.Model)
	return c
}

// NormalizeBaseURL turns whatever an operator pastes into the prefix that
// /chat/completions and /models hang off.
//
// The old code only trimmed a trailing slash, so three common pastes silently
// 404'd and looked like "baseurl 配置有问题":
//   - the full endpoint  https://api.deepseek.com/v1/chat/completions
//     became .../v1/chat/completions/chat/completions
//   - the models URL    https://api.deepseek.com/v1/models
//   - a URL with query  https://gw.example.com/v1?tenant=a
//
// Dropping the query/fragment is deliberate: it is almost always copied from a
// browser or a gateway console, and it is not part of the API prefix.
func NormalizeBaseURL(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	if idx := strings.IndexAny(value, "?#"); idx >= 0 {
		value = value[:idx]
	}
	value = strings.TrimSpace(value)
	for {
		trimmed := strings.TrimRight(value, "/")
		lower := strings.ToLower(trimmed)
		switch {
		case strings.HasSuffix(lower, "/chat/completions"):
			value = trimmed[:len(trimmed)-len("/chat/completions")]
		case strings.HasSuffix(lower, "/completions"):
			value = trimmed[:len(trimmed)-len("/completions")]
		case strings.HasSuffix(lower, "/models"):
			value = trimmed[:len(trimmed)-len("/models")]
		default:
			return strings.TrimRight(trimmed, "/")
		}
	}
}

// candidateBaseURLs lists the prefixes worth trying, in order. A bare host
// (https://api.deepseek.com) is the single most common paste, and every
// OpenAI-compatible gateway serves it under /v1 — but not all of them do
// (Ollama, some in-house gateways mount the API at the root). Rather than
// guessing at save time and rewriting the operator's value, callers try the
// entered prefix first and only fall back when it answers 404.
func candidateBaseURLs(base string) []string {
	base = NormalizeBaseURL(base)
	if base == "" {
		return nil
	}
	lower := strings.ToLower(base)
	if strings.HasSuffix(lower, "/v1") || strings.Contains(lower, "/v1/") {
		return []string{base}
	}
	// Keep the parsed path, not the raw string: "http://host/api" must become
	// "http://host/api/v1", never "http://host/api/v1/" or a doubled slash.
	return []string{base, base + "/v1"}
}

func (c Config) Usable() bool {
	return c.BaseURL != "" && c.Model != ""
}

// Masked returns a copy safe to return to the UI or to logs.
func (c Config) Masked() Config {
	c.APIKey = MaskKey(c.APIKey)
	return c
}

func MaskKey(key string) string {
	key = strings.TrimSpace(key)
	if key == "" {
		return ""
	}
	if len(key) <= 8 {
		return "****"
	}
	return key[:4] + "****" + key[len(key)-4:]
}

type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
	// Parts carries images alongside Content. Content stays the concatenated
	// text so persistence, titles and search keep working; Parts only exists
	// to hand images to the provider. See content.go for the wire encoding.
	Parts []ContentPart `json:"-"`
	// ToolCalls is set on an assistant message that asks for functions.
	// ToolCallID is set on the "tool" message that answers one of them.
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
	Name       string     `json:"name,omitempty"`
}

// ToolCall is one model-requested function invocation. Arguments stays a raw
// JSON string: providers emit it as a string, and models do occasionally
// produce invalid JSON. Parsing is the caller's job so it can report the
// failure back to the model instead of silently dropping the turn.
type ToolCall struct {
	ID       string           `json:"id"`
	Type     string           `json:"type"`
	Function ToolCallFunction `json:"function"`
}

type ToolCallFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

// Tool is an OpenAI-compatible function definition.
type Tool struct {
	Type     string   `json:"type"`
	Function ToolSpec `json:"function"`
}

type ToolSpec struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

type Client struct {
	cfg  Config
	http *http.Client
}

func New(cfg Config) *Client {
	cfg = cfg.WithDefaults()
	return &Client{
		cfg:  cfg,
		http: &http.Client{Timeout: time.Duration(cfg.TimeoutSec) * time.Second},
	}
}

func (c *Client) Config() Config { return c.cfg }

type chatRequest struct {
	Model       string          `json:"model"`
	Messages    []Message       `json:"messages"`
	MaxTokens   int             `json:"max_tokens,omitempty"`
	Temperature float64         `json:"temperature"`
	Stream      bool            `json:"stream"`
	JSONFormat  *responseFormat `json:"response_format,omitempty"`
	Tools       []Tool          `json:"tools,omitempty"`
	ToolChoice  string          `json:"tool_choice,omitempty"`
}

type responseFormat struct {
	Type string `json:"type"`
}

type chatResponse struct {
	Choices []struct {
		Message struct {
			Content          string     `json:"content"`
			ReasoningContent string     `json:"reasoning_content"`
			ToolCalls        []ToolCall `json:"tool_calls"`
		} `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
}

type Usage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
}

// Complete performs one chat completion and retries once on transient
// failures (429/5xx/network). The API key is never included in errors.
func (c *Client) Complete(ctx context.Context, messages []Message) (string, Usage, error) {
	reply, _, usage, err := c.CompleteWithTools(ctx, messages, nil)
	return reply, usage, err
}

// CompleteWithTools performs one chat completion that may ask for tools.
// Returned tool calls are NOT executed here: the caller owns the allowlist and
// the approval step, so this package cannot become a way to run anything.
func (c *Client) CompleteWithTools(ctx context.Context, messages []Message, tools []Tool) (string, []ToolCall, Usage, error) {
	if !c.cfg.Usable() {
		return "", nil, Usage{}, fmt.Errorf("LLM 未配置：请先在 AI 智能评估页设置 base_url 与 model")
	}
	body, err := json.Marshal(chatRequest{
		Model:       c.cfg.Model,
		Messages:    messages,
		MaxTokens:   c.cfg.MaxTokens,
		Temperature: c.cfg.Temperature,
		Stream:      false,
		JSONFormat:  jsonFormat(c.cfg.JSONMode),
		Tools:       tools,
	})
	if err != nil {
		return "", nil, Usage{}, err
	}
	var lastErr error
	for _, base := range candidateBaseURLs(c.cfg.BaseURL) {
		url := joinURL(base, "/chat/completions")
		for attempt := 0; attempt < 2; attempt++ {
			if attempt > 0 {
				select {
				case <-ctx.Done():
					return "", nil, Usage{}, ctx.Err()
				case <-time.After(time.Second):
				}
			}
			content, calls, usage, retryable, wrongPath, err := c.doOnce(ctx, url, body)
			if err == nil {
				return content, calls, usage, nil
			}
			lastErr = err
			if wrongPath {
				// The endpoint is reachable but does not serve this prefix
				// (typically "/v1" omitted). Try the next candidate instead of
				// failing with a bare 404 the operator cannot act on.
				break
			}
			if !retryable {
				return "", nil, Usage{}, err
			}
		}
	}
	return "", nil, Usage{}, lastErr
}

func (c *Client) doOnce(ctx context.Context, url string, body []byte) (string, []ToolCall, Usage, bool, bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", nil, Usage{}, false, false, err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return "", nil, Usage{}, true, false, fmt.Errorf("LLM 请求失败: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return "", nil, Usage{}, true, false, fmt.Errorf("LLM 响应读取失败: %w", err)
	}
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
		return "", nil, Usage{}, true, false, fmt.Errorf("LLM 服务暂不可用: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed {
		// Path-level rejection: the host answered but does not serve this
		// route. Reported separately so the caller can retry another prefix
		// instead of surfacing a 404 the operator cannot interpret.
		return "", nil, Usage{}, false, true, fmt.Errorf("LLM 请求被拒绝: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", nil, Usage{}, false, false, fmt.Errorf("LLM 请求被拒绝: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	var parsed chatResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", nil, Usage{}, false, false, fmt.Errorf("LLM 响应不是合法 JSON: %w", err)
	}
	if parsed.Error != nil && parsed.Error.Message != "" {
		return "", nil, Usage{}, false, false, fmt.Errorf("LLM 返回错误: %s", parsed.Error.Message)
	}
	if len(parsed.Choices) == 0 {
		return "", nil, Usage{}, false, false, fmt.Errorf("LLM 返回空结果")
	}
	msg := parsed.Choices[0].Message
	return msg.Content, msg.ToolCalls, Usage{PromptTokens: parsed.Usage.PromptTokens, CompletionTokens: parsed.Usage.CompletionTokens}, false, false, nil
}

// TestConnection verifies credentials/endpoint. GET /models first; endpoints
// that do not implement it fall back to a one-token chat completion. The model
// name is optional: without one there is nothing to chat with yet, so /models
// is the only probe and a reachable endpoint that lists no models reports that
// instead of failing — the operator still has to pick a model.
func (c *Client) TestConnection(ctx context.Context) (string, error) {
	if strings.TrimSpace(c.cfg.BaseURL) == "" {
		return "", fmt.Errorf("LLM 未配置：base_url 为必填")
	}
	// Try every prefix candidate here too: a bare host that serves /v1/models
	// must not be reported as "endpoint does not list models".
	for _, base := range candidateBaseURLs(c.cfg.BaseURL) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, joinURL(base, "/models"), nil)
		if err != nil {
			return "", err
		}
		if c.cfg.APIKey != "" {
			req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
		}
		client := &http.Client{Timeout: 20 * time.Second}
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		switch {
		case resp.StatusCode >= 200 && resp.StatusCode < 300:
			var parsed struct {
				Data []struct {
					ID string `json:"id"`
				} `json:"data"`
			}
			_ = json.Unmarshal(raw, &parsed)
			if len(parsed.Data) > 0 {
				return fmt.Sprintf("连通正常（%d 个模型，含 %s）", len(parsed.Data), parsed.Data[0].ID), nil
			}
			return "连通正常", nil
		case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed:
			continue
		default:
			return "", fmt.Errorf("LLM 连接失败: HTTP %d %s", resp.StatusCode, snippet(raw))
		}
	}
	if c.cfg.Model == "" {
		return "端点可访问，但未提供模型列表（GET /models 不可用）；请先选择模型名称", nil
	}
	short := c.cfg
	short.TimeoutSec = 20
	short.MaxTokens = 1
	probe := New(short)
	content, _, err := probe.Complete(ctx, []Message{{Role: "user", Content: "ping"}})
	if err != nil {
		return "", fmt.Errorf("LLM 连接失败: %w", err)
	}
	_ = content
	return "连通正常（chat/completions 探测）", nil
}

// ListModels returns model ids advertised by GET /models. Endpoints that do
// not implement it return an error; callers treat that as "no list available"
// and fall back to manual model entry. Only base_url is required.
func (c *Client) ListModels(ctx context.Context) ([]string, error) {
	if strings.TrimSpace(c.cfg.BaseURL) == "" {
		return nil, fmt.Errorf("LLM 未配置：base_url 为必填")
	}
	var lastErr error
	for _, base := range candidateBaseURLs(c.cfg.BaseURL) {
		models, wrongPath, err := c.listModelsAt(ctx, base)
		if err == nil {
			return models, nil
		}
		lastErr = err
		if !wrongPath {
			return nil, err
		}
	}
	return nil, lastErr
}

// listModelsAt probes one prefix. wrongPath reports a 404/405 so the caller can
// try the next candidate; every other failure is final.
func (c *Client) listModelsAt(ctx context.Context, base string) ([]string, bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, joinURL(base, "/models"), nil)
	if err != nil {
		return nil, false, err
	}
	if c.cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, false, fmt.Errorf("模型列表获取失败: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, false, fmt.Errorf("模型列表读取失败: %w", err)
	}
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed {
		return nil, true, fmt.Errorf("模型列表获取失败: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, false, fmt.Errorf("模型列表获取失败: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	var parsed struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, false, fmt.Errorf("模型列表解析失败: %w", err)
	}
	seen := map[string]bool{}
	models := make([]string, 0, len(parsed.Data))
	for _, item := range parsed.Data {
		id := strings.TrimSpace(item.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		models = append(models, id)
	}
	if len(models) == 0 {
		return nil, false, fmt.Errorf("模型列表为空")
	}
	return models, false, nil
}

func jsonFormat(enabled bool) *responseFormat {
	if !enabled {
		return nil
	}
	return &responseFormat{Type: "json_object"}
}

func joinURL(base, path string) string {
	return strings.TrimRight(base, "/") + path
}

func snippet(raw []byte) string {
	text := strings.TrimSpace(string(raw))
	if len(text) > 300 {
		text = text[:300] + "…"
	}
	return text
}

// ProbeReachable answers one question: is the endpoint reachable at all?
//
// It exists for the "no model list, no model name yet" case. /models returning
// 404 means the gateway does not implement it, not that the URL is wrong; a 401
// means the URL is right and only the key is missing. Both are actionable
// states the operator must be able to tell apart, so they are reported as
// text rather than as a hard failure.
func (c *Client) ProbeReachable(ctx context.Context) (string, error) {
	if strings.TrimSpace(c.cfg.BaseURL) == "" {
		return "", fmt.Errorf("LLM 未配置：base_url 为必填")
	}
	var lastErr error
	for _, base := range candidateBaseURLs(c.cfg.BaseURL) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, joinURL(base, "/models"), nil)
		if err != nil {
			return "", err
		}
		if c.cfg.APIKey != "" {
			req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
		}
		client := &http.Client{Timeout: 15 * time.Second}
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		switch {
		case resp.StatusCode >= 200 && resp.StatusCode < 300:
			return "端点可访问，但未返回模型列表；请手动填写模型名称", nil
		case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
			return "端点可访问，但鉴权未通过（HTTP " + strconv.Itoa(resp.StatusCode) + "）；请检查 API Key", nil
		case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed:
			continue
		default:
			return "", fmt.Errorf("LLM 连接失败: HTTP %d %s", resp.StatusCode, snippet(raw))
		}
	}
	if lastErr != nil {
		return "", fmt.Errorf("LLM 连接失败: %w", lastErr)
	}
	return "端点可访问，但未提供模型列表（GET /models 不可用）；请手动填写模型名称", nil
}
