package main

// Attachment handling for the built-in assistant.
//
// Two kinds of input are supported and they take different paths:
//
//	images  — carried as multimodal content parts. The bytes live in
//	          <work-dir>/agent-memory/attachments/, never in the session JSON:
//	          a base64 screenshot is ~1 MB, and inlining it would make every
//	          session file heavy enough that listing them gets slow.
//	text    — CSV/JSON/log/markdown are inlined into the message body with a
//	          filename header. A pasted 2 万行 CSV is exactly what this feature
//	          is for; the model reads it as text, no file server needed.
//
// Everything is capped. An assistant that accepts an unbounded upload is a way
// to fill the Manager's disk from the browser.

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"quic-loader/internal/llmclient"
)

const (
	// maxAttachmentImages is per message, not per session.
	maxAttachmentImages = 4
	// maxImageBytes keeps one screenshot reasonable. Larger images are
	// rejected with a message rather than silently downscaled: a blurry
	// screenshot produces a confident wrong reading, which is worse than a
	// clear error.
	maxImageBytes = 3 << 20
	// maxTextAttachmentRunes bounds one inlined text attachment.
	maxTextAttachmentRunes = 60000
	// maxAttachmentTotalRunes bounds all text attachments in one message.
	maxAttachmentTotalRunes = 120000
)

// attachmentInput is one uploaded item as the browser sends it.
type attachmentInput struct {
	Kind string `json:"kind"` // "image" | "text"
	Name string `json:"name"`
	MIME string `json:"mime,omitempty"`
	// DataURL carries images: data:image/png;base64,....
	DataURL string `json:"data_url,omitempty"`
	// Text carries decoded text files.
	Text string `json:"text,omitempty"`
}

func (m *AgentMemory) attachmentDir() string { return filepath.Join(m.dir, "attachments") }

// SaveImage persists one image and returns the reference used in messages.
// Content-addressed by hash so re-sending the same screenshot does not grow
// the directory.
func (m *AgentMemory) SaveImage(name string, data []byte) (string, error) {
	if len(data) == 0 {
		return "", fmt.Errorf("图片内容为空")
	}
	if len(data) > maxImageBytes {
		return "", fmt.Errorf("图片过大（%.1fMB），上限 %dMB", float64(len(data))/(1<<20), maxImageBytes>>20)
	}
	if err := os.MkdirAll(m.attachmentDir(), 0o755); err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	id := hex.EncodeToString(sum[:12])
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(name)))
	if ext == "" || len(ext) > 6 {
		ext = ".png"
	}
	file := id + ext
	path := filepath.Join(m.attachmentDir(), file)
	if _, err := os.Stat(path); err != nil {
		m.mu.Lock()
		err = writeFileAtomic(path, data, 0o644)
		m.mu.Unlock()
		if err != nil {
			return "", err
		}
	}
	return "attach://" + file, nil
}

// readAttachment resolves an attach:// reference back to bytes.
func (m *AgentMemory) readAttachment(ref string) ([]byte, string, error) {
	file := strings.TrimPrefix(strings.TrimSpace(ref), "attach://")
	if file == "" || strings.ContainsAny(file, `\/`) || strings.Contains(file, "..") {
		return nil, "", fmt.Errorf("非法附件引用")
	}
	data, err := os.ReadFile(filepath.Join(m.attachmentDir(), file))
	if err != nil {
		return nil, "", err
	}
	mime := "image/png"
	switch strings.ToLower(filepath.Ext(file)) {
	case ".jpg", ".jpeg":
		mime = "image/jpeg"
	case ".gif":
		mime = "image/gif"
	case ".webp":
		mime = "image/webp"
	}
	return data, mime, nil
}

// expandAttachments turns attach:// references into data URLs right before the
// provider call. The stored form stays small and survives a Manager restart.
func (s *Server) expandAttachments(messages []llmclient.Message) []llmclient.Message {
	if s.memory == nil {
		return messages
	}
	out := make([]llmclient.Message, len(messages))
	copy(out, messages)
	for index := range out {
		if len(out[index].Parts) == 0 {
			continue
		}
		parts := make([]llmclient.ContentPart, 0, len(out[index].Parts))
		for _, part := range out[index].Parts {
			if part.Type != "image_url" || part.ImageURL == nil {
				parts = append(parts, part)
				continue
			}
			url := part.ImageURL.URL
			if !strings.HasPrefix(url, "attach://") {
				parts = append(parts, part)
				continue
			}
			data, mime, err := s.memory.readAttachment(url)
			if err != nil {
				// A missing attachment must not fail the whole turn: the text
				// marker still tells the model a screenshot was sent.
				parts = append(parts, llmclient.TextPart("（图片已失效，无法读取）"))
				continue
			}
			parts = append(parts, llmclient.ImagePart(
				"data:"+mime+";base64,"+base64.StdEncoding.EncodeToString(data),
				part.ImageURL.Detail,
			))
		}
		out[index].Parts = parts
	}
	return out
}

// buildUserMessage converts text + attachments into one provider message.
// The text markers are part of Content on purpose: session titles, fact search
// and the transcript the operator reads all work on Content.
func (s *Server) buildUserMessage(text string, attachments []attachmentInput) (llmclient.Message, error) {
	text = strings.TrimSpace(text)
	var body strings.Builder
	if text != "" {
		body.WriteString(text)
	}
	var parts []llmclient.ContentPart
	images := 0
	textBudget := 0

	for _, item := range attachments {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = "未命名"
		}
		switch strings.TrimSpace(item.Kind) {
		case "image":
			if images >= maxAttachmentImages {
				return llmclient.Message{}, fmt.Errorf("一条消息最多 %d 张图片", maxAttachmentImages)
			}
			data, err := decodeDataURL(item.DataURL)
			if err != nil {
				return llmclient.Message{}, fmt.Errorf("图片 %s：%w", name, err)
			}
			if s.memory == nil {
				return llmclient.Message{}, fmt.Errorf("本地存储未初始化，无法接收图片")
			}
			ref, err := s.memory.SaveImage(name, data)
			if err != nil {
				return llmclient.Message{}, fmt.Errorf("图片 %s：%w", name, err)
			}
			parts = append(parts, llmclient.ImagePart(ref, "auto"))
			images++
			body.WriteString("\n\n[图片] " + name)
		case "text":
			content := item.Text
			if content == "" {
				continue
			}
			runes := []rune(content)
			if len(runes) > maxTextAttachmentRunes {
				content = string(runes[:maxTextAttachmentRunes]) + "\n…（已截断）"
			}
			textBudget += len([]rune(content))
			if textBudget > maxAttachmentTotalRunes {
				return llmclient.Message{}, fmt.Errorf("附件文本总量超限，请分批发送")
			}
			body.WriteString("\n\n[附件] " + name + "\n```\n" + content + "\n```")
		}
	}
	return llmclient.Message{Role: "user", Content: strings.TrimSpace(body.String()), Parts: parts}, nil
}

// decodeDataURL splits data:image/png;base64,XXXX into raw bytes.
func decodeDataURL(raw string) ([]byte, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, fmt.Errorf("内容为空")
	}
	idx := strings.Index(raw, ",")
	if !strings.HasPrefix(raw, "data:") || idx < 0 {
		return nil, fmt.Errorf("不是合法的 data URL")
	}
	meta := raw[len("data:"):idx]
	if !strings.Contains(meta, ";base64") {
		return nil, fmt.Errorf("仅支持 base64 编码的图片")
	}
	data, err := base64.StdEncoding.DecodeString(raw[idx+1:])
	if err != nil {
		return nil, fmt.Errorf("base64 解码失败")
	}
	return data, nil
}
