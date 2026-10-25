package main

import (
	"context"
	"fmt"
	"strings"

	"quic-loader/internal/llmclient"
)

// ---- context compaction ----

// Compaction thresholds. The assistant's context is not only the conversation:
// every turn carries a system prompt with retrieved knowledge (~8K chars) and a
// tool schema list. Chatting until the provider rejects the request is the
// failure mode these constants prevent.
const (
	// compactAfterMessages triggers on transcript size. Roughly 24 turns.
	compactAfterMessages = 48
	// compactAfterRunes is the token-proxy budget for the transcript alone.
	compactAfterRunes = 60000
	// compactKeepTail is how many recent messages stay verbatim. The model
	// needs the immediate thread intact; summarizing the last exchange would
	// drop exactly what the follow-up question refers to.
	compactKeepTail = 8
	// compactSummaryRune caps the summary fed back as context.
	compactSummaryRune = 3000
)

// needsCompaction reports whether the transcript has outgrown the budget.
func needsCompaction(messages []llmclient.Message) bool {
	if len(messages) <= compactAfterMessages {
		total := 0
		for _, item := range messages {
			total += len([]rune(item.Content))
		}
		return total > compactAfterRunes
	}
	return true
}

// buildCompactionPrompt asks for a summary that is useful as context rather
// than a narrative recap: what was asked, what was measured, what was decided,
// and what is still open. Numbers and run ids must survive — they are the part
// a later question depends on.
func buildCompactionPrompt(head []llmclient.Message) []llmclient.Message {
	var transcript strings.Builder
	for _, item := range head {
		role := item.Role
		switch role {
		case "user":
			role = "操作者"
		case "assistant":
			role = "助手"
		case "tool":
			role = "工具结果"
		}
		text := strings.TrimSpace(item.Content)
		if text == "" {
			continue
		}
		transcript.WriteString(role)
		transcript.WriteString("：")
		transcript.WriteString(text)
		transcript.WriteString("\n\n")
	}
	system := "你在压缩一段性能测试排查对话，供后续继续对话使用。" +
		"只保留后续还会用到的信息：涉及的环境（103/104/27）、指标与数值（带单位）、" +
		"run_id、已经排除的原因、当前结论、尚未完成的验证。" +
		"不要写寒暄、不要写过程叙述、不要编造没有出现过的数字。" +
		"用条目输出，控制在 40 行以内。"
	user := "以下是需要压缩的历史对话：\n\n" + transcript.String()
	return []llmclient.Message{
		{Role: "system", Content: system},
		{Role: "user", Content: user},
	}
}

// compactSession summarizes the head of the transcript and keeps the tail.
// The full transcript stays on disk; only the in-memory context shrinks.
func (s *Server) compactSession(ctx context.Context, session *chatSession, cfg llmclient.Config) (string, error) {
	if len(session.messages) <= compactKeepTail {
		return "", fmt.Errorf("对话太短，无需压缩")
	}
	cut := len(session.messages) - compactKeepTail
	head := session.messages[:cut]
	tail := session.messages[cut:]

	client := llmclient.New(cfg)
	stepCtx, cancel := context.WithTimeout(ctx, chatStepTimeout)
	defer cancel()
	summary, _, _, err := client.CompleteWithTools(stepCtx, buildCompactionPrompt(head), nil)
	if err != nil {
		return "", err
	}
	summary = strings.TrimSpace(summary)
	if summary == "" {
		return "", fmt.Errorf("压缩结果为空")
	}
	summary = clipRunes(summary, compactSummaryRune)

	note := llmclient.Message{
		Role: "assistant",
		Content: "【此前对话摘要】\n" + summary +
			"\n（以上为压缩摘要，完整记录仍保存在会话文件中）",
	}
	session.messages = append([]llmclient.Message{note}, tail...)
	session.summary = summary
	session.summaryUpto = cut
	return summary, nil
}
