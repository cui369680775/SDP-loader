package llmclient

// Multimodal message support.
//
// Providers that accept images (OpenAI-compatible vision models) expect
// `content` to be an ARRAY of parts, not a string. Encoding that in the Message
// type rather than in a separate request type keeps one code path for the
// assistant loop, tool results and session persistence.
//
// The important design choice: Message.Content stays a plain string holding the
// concatenated text. Persistence, session titles, fact search and the approval
// summary all read Content, and none of them should have to understand parts.
// Parts only exist to carry images to the provider.

import (
	"encoding/json"
	"fmt"
	"strings"
)

// ContentPart is one element of a multimodal content array.
type ContentPart struct {
	Type     string    `json:"type"`
	Text     string    `json:"text,omitempty"`
	ImageURL *ImageURL `json:"image_url,omitempty"`
}

// ImageURL is a remote or data: URL. Data URLs are used for clipboard pastes
// and uploads so no file server is needed.
type ImageURL struct {
	URL    string `json:"url"`
	Detail string `json:"detail,omitempty"`
}

// TextPart builds a text part.
func TextPart(text string) ContentPart { return ContentPart{Type: "text", Text: text} }

// ImagePart builds an image part from a URL or data URL.
func ImagePart(url, detail string) ContentPart {
	return ContentPart{Type: "image_url", ImageURL: &ImageURL{URL: url, Detail: detail}}
}

// HasImages reports whether the message carries image parts.
func (m Message) HasImages() bool {
	for _, part := range m.Parts {
		if part.Type == "image_url" && part.ImageURL != nil && part.ImageURL.URL != "" {
			return true
		}
	}
	return false
}

// MarshalJSON emits the content array when parts are present and the plain
// string otherwise. Providers that predate vision keep working because a
// text-only message serializes exactly as before.
func (m Message) MarshalJSON() ([]byte, error) {
	type alias Message
	if len(m.Parts) == 0 {
		return json.Marshal(alias(m))
	}
	parts := make([]ContentPart, 0, len(m.Parts)+1)
	if strings.TrimSpace(m.Content) != "" {
		parts = append(parts, TextPart(m.Content))
	}
	parts = append(parts, m.Parts...)
	payload := struct {
		Role       string        `json:"role"`
		Content    []ContentPart `json:"content"`
		ToolCalls  []ToolCall    `json:"tool_calls,omitempty"`
		ToolCallID string        `json:"tool_call_id,omitempty"`
		Name       string        `json:"name,omitempty"`
	}{m.Role, parts, m.ToolCalls, m.ToolCallID, m.Name}
	return json.Marshal(payload)
}

// UnmarshalJSON accepts both wire shapes. Sessions written before this change
// stored a string, and they must keep loading.
func (m *Message) UnmarshalJSON(data []byte) error {
	var raw struct {
		Role       string          `json:"role"`
		Content    json.RawMessage `json:"content"`
		ToolCalls  []ToolCall      `json:"tool_calls,omitempty"`
		ToolCallID string          `json:"tool_call_id,omitempty"`
		Name       string          `json:"name,omitempty"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	m.Role = raw.Role
	m.ToolCalls = raw.ToolCalls
	m.ToolCallID = raw.ToolCallID
	m.Name = raw.Name
	m.Content = ""
	m.Parts = nil
	trimmed := strings.TrimSpace(string(raw.Content))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	if trimmed[0] == '[' {
		var parts []ContentPart
		if err := json.Unmarshal(raw.Content, &parts); err != nil {
			return fmt.Errorf("content parts: %w", err)
		}
		texts := make([]string, 0, len(parts))
		for _, part := range parts {
			switch part.Type {
			case "text":
				if part.Text != "" {
					texts = append(texts, part.Text)
				}
			case "image_url":
				if part.ImageURL != nil && part.ImageURL.URL != "" {
					m.Parts = append(m.Parts, part)
				}
			}
		}
		m.Content = strings.Join(texts, "\n")
		return nil
	}
	return json.Unmarshal(raw.Content, &m.Content)
}
