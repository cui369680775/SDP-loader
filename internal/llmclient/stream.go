package llmclient

// Streaming chat completions (SSE).
//
// The non-streaming path returns the whole reply at once, which leaves a chat
// UI showing "thinking" for up to chatStepTimeout with nothing to display. This
// file adds the token-level path.
//
// Design notes that matter for correctness:
//
//   - Tool calls arrive as *fragments*: the first chunk carries the id and the
//     function name, later chunks append raw JSON argument text. They have to be
//     accumulated per index before the model's intent is known.
//   - Providers disagree about finishing. Some send a final chunk with
//     finish_reason="tool_calls" and nothing else, some just close the stream,
//     some send "data: [DONE]". All three end the same way here.
//   - A chunk may carry a "usage" object (only when the caller asks for it) or
//     an "error" object mid-stream. Both are handled where they appear.
//   - onDelta is called synchronously from the read loop, so a slow UI can slow
//     the stream. The caller is expected to do nothing more than append a
//     string and schedule a render.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// streamChunk is one server-sent event payload.
type streamChunk struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
			// Providers disagree on the name of the reasoning channel:
			// DeepSeek/Qwen use reasoning_content, others use reasoning.
			// Both feed the same callback so the UI needs one event.
			ReasoningContent string `json:"reasoning_content"`
			Reasoning        string `json:"reasoning"`
			ToolCalls        []struct {
				Index    int    `json:"index"`
				ID       string `json:"id"`
				Type     string `json:"type"`
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
	Usage *struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
}

// StreamWithTools is CompleteWithTools over SSE.
//
// onDelta receives each text fragment as it arrives; it may be nil. The return
// values mirror CompleteWithTools so callers can share the rest of their logic.
// The accumulated text is returned in full, not just the last fragment.
func (c *Client) StreamWithTools(
	ctx context.Context,
	messages []Message,
	tools []Tool,
	onDelta func(string),
) (string, []ToolCall, Usage, error) {
	return c.StreamWithToolsReasoning(ctx, messages, tools, onDelta, nil)
}

// StreamWithToolsReasoning is StreamWithTools plus the reasoning channel.
//
// onReasoning receives the model's reasoning fragments when the provider
// exposes them; it may be nil, in which case they are discarded. Kept separate
// from onDelta because the UI shows them in a different, collapsible block —
// mixing them into the answer text is what made the old bubbles unreadable.
func (c *Client) StreamWithToolsReasoning(
	ctx context.Context,
	messages []Message,
	tools []Tool,
	onDelta func(string),
	onReasoning func(string),
) (string, []ToolCall, Usage, error) {
	if !c.cfg.Usable() {
		return "", nil, Usage{}, fmt.Errorf("LLM 未配置：请先在 AI 智能评估页设置 base_url 与 model")
	}
	payload, err := json.Marshal(chatRequest{
		Model:       c.cfg.Model,
		Messages:    messages,
		MaxTokens:   c.cfg.MaxTokens,
		Temperature: c.cfg.Temperature,
		Stream:      true,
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
			content, calls, usage, retryable, wrongPath, err := c.streamOnce(ctx, url, payload, onDelta, onReasoning)
			if err == nil {
				return content, calls, usage, nil
			}
			lastErr = err
			if wrongPath {
				break
			}
			if !retryable {
				return "", nil, Usage{}, err
			}
		}
	}
	return "", nil, Usage{}, lastErr
}

// streamOnce performs one attempt. Return values match doOnce so the retry
// logic above can stay identical to the non-streaming path.
func (c *Client) streamOnce(
	ctx context.Context,
	url string,
	body []byte,
	onDelta func(string),
	onReasoning func(string),
) (string, []ToolCall, Usage, bool, bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", nil, Usage{}, false, false, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if c.cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return "", nil, Usage{}, true, false, fmt.Errorf("LLM 请求失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", nil, Usage{}, true, false, fmt.Errorf("LLM 服务暂不可用: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", nil, Usage{}, false, true, fmt.Errorf("LLM 请求被拒绝: HTTP %d %s", resp.StatusCode, snippet(raw))
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", nil, Usage{}, false, false, fmt.Errorf("LLM 请求被拒绝: HTTP %d %s", resp.StatusCode, snippet(raw))
	}

	// A gateway that ignores "stream": true answers with one plain JSON body
	// and no events. Read that instead of reporting "empty stream" — the reply
	// is still usable, it just is not incremental.
	if !strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "event-stream") {
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		if err != nil {
			return "", nil, Usage{}, true, false, fmt.Errorf("LLM 响应读取失败: %w", err)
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
		if msg.Content != "" && onDelta != nil {
			onDelta(msg.Content)
		}
		if msg.ReasoningContent != "" && onReasoning != nil {
			onReasoning(msg.ReasoningContent)
		}
		return msg.Content, msg.ToolCalls, Usage{PromptTokens: parsed.Usage.PromptTokens, CompletionTokens: parsed.Usage.CompletionTokens}, false, false, nil
	}

	var (
		content strings.Builder
		// Calls are accumulated by index: providers interleave them and only
		// the first fragment of each carries an id.
		calls  = map[int]*ToolCall{}
		order  []int
		usage  Usage
		sawAny bool
	)
	reader := bufio.NewReaderSize(resp.Body, 64<<10)
	for {
		line, readErr := reader.ReadString('\n')
		if readErr != nil && readErr != io.EOF {
			return "", nil, Usage{}, true, false, fmt.Errorf("LLM 流读取失败: %w", readErr)
		}
		trimmed := strings.TrimRight(line, "\r\n")
		if strings.HasPrefix(trimmed, "data:") {
			payload := strings.TrimSpace(strings.TrimPrefix(trimmed, "data:"))
			if payload == "[DONE]" {
				break
			}
			if payload != "" {
				sawAny = true
				var chunk streamChunk
				if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
					// A malformed chunk is not worth failing the whole turn:
					// the accumulated text so far is still valid output.
					if readErr == io.EOF {
						break
					}
					continue
				}
				if chunk.Error != nil && chunk.Error.Message != "" {
					return "", nil, Usage{}, false, false, fmt.Errorf("LLM 返回错误: %s", chunk.Error.Message)
				}
				if chunk.Usage != nil {
					usage = Usage{PromptTokens: chunk.Usage.PromptTokens, CompletionTokens: chunk.Usage.CompletionTokens}
				}
				for _, choice := range chunk.Choices {
					if reasoning := choice.Delta.ReasoningContent + choice.Delta.Reasoning; reasoning != "" && onReasoning != nil {
						onReasoning(reasoning)
					}
					if choice.Delta.Content != "" {
						content.WriteString(choice.Delta.Content)
						if onDelta != nil {
							onDelta(choice.Delta.Content)
						}
					}
					for _, fragment := range choice.Delta.ToolCalls {
						call, ok := calls[fragment.Index]
						if !ok {
							call = &ToolCall{Type: "function"}
							calls[fragment.Index] = call
							order = append(order, fragment.Index)
						}
						if fragment.ID != "" {
							call.ID = fragment.ID
						}
						if fragment.Type != "" {
							call.Type = fragment.Type
						}
						if fragment.Function.Name != "" {
							call.Function.Name += fragment.Function.Name
						}
						if fragment.Function.Arguments != "" {
							call.Function.Arguments += fragment.Function.Arguments
						}
					}
				}
			}
		}
		if readErr == io.EOF {
			break
		}
	}
	if !sawAny {
		return "", nil, Usage{}, false, false, fmt.Errorf("LLM 流式响应为空（服务端未按 SSE 返回事件）")
	}

	result := make([]ToolCall, 0, len(order))
	for _, index := range order {
		call := calls[index]
		if call == nil {
			continue
		}
		if call.Type == "" {
			call.Type = "function"
		}
		result = append(result, *call)
	}
	return content.String(), result, usage, false, false, nil
}
