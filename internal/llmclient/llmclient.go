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
	c.BaseURL = strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
	c.APIKey = strings.TrimSpace(c.APIKey)
	c.Model = strings.TrimSpace(c.Model)
	return c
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
}

type responseFormat struct {
	Type string `json:"type"`
}

type chatResponse struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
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
	if !c.cfg.Usable() {
		return "", Usage{}, fmt.Errorf("LLM 未配置：请先在 AI 智能评估页设置 base_url 与 model")
	}
	body, err := json.Marshal(chatRequest{
		Model:       c.cfg.Model,
		Messages:    messages,
		MaxTokens:   c.cfg.MaxTokens,
		Temperature: c.cfg.Temperature,
		Stream:      false,
		JSONFormat:  jsonFormat(c.cfg.JSONMode),
	})
	if err != nil {
		return "", Usage{}, err
	}
	url := joinURL(c.cfg.BaseURL, "/chat/completions")

	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return "", Usage{}, ctx.Err()
			case <-time.After(time.Second):
			}
		}
		content, usage, retryable, err := c.doOnce(ctx, url, body)
		if err == nil {
			return content, usage, nil
		}
		lastErr = err
		if !retryable {
			return "", Usage{}, err
		}
	}
	return "", Usage{}, lastErr
}

func (c *Client) doOnce(ctx context.Context, url string, body []byte) (string, Usage, bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", Usage{}, false, err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return "", Usage{}, true, fmt.Errorf("LLM 请求失败: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return "", Usage{}, true, fmt.Errorf("LLM 响应读取失败: %w", err)
	}
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
		return "", Usage{}, true, fmt.Errorf("LLM 服务暂不可用: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", Usage{}, false, fmt.Errorf("LLM 请求被拒绝: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	var parsed chatResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", Usage{}, false, fmt.Errorf("LLM 响应不是合法 JSON: %w", err)
	}
	if parsed.Error != nil && parsed.Error.Message != "" {
		return "", Usage{}, false, fmt.Errorf("LLM 返回错误: %s", parsed.Error.Message)
	}
	if len(parsed.Choices) == 0 {
		return "", Usage{}, false, fmt.Errorf("LLM 返回空结果")
	}
	return parsed.Choices[0].Message.Content, Usage{PromptTokens: parsed.Usage.PromptTokens, CompletionTokens: parsed.Usage.CompletionTokens}, false, nil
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
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, joinURL(c.cfg.BaseURL, "/models"), nil)
	if err != nil {
		return "", err
	}
	if c.cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err == nil {
		defer resp.Body.Close()
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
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
			// fall through to chat probe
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
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, joinURL(c.cfg.BaseURL, "/models"), nil)
	if err != nil {
		return nil, err
	}
	if c.cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("模型列表获取失败: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, fmt.Errorf("模型列表读取失败: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("模型列表获取失败: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	var parsed struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("模型列表解析失败: %w", err)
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
		return nil, fmt.Errorf("模型列表为空")
	}
	return models, nil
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
