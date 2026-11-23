package main

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"quic-loader/internal/llmclient"
)

// sseFixture serves a streaming reply and records whether the caller asked for
// streaming, which is how the "streamed vs one-shot" assertions are made.
func sseFixture(t *testing.T, content string) (*httptest.Server, *bool) {
	t.Helper()
	sawStream := new(bool)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Stream bool `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		*sawStream = body.Stream
		w.Header().Set("Content-Type", "text/event-stream")
		reader := bufio.NewReader(strings.NewReader(content))
		for {
			line, err := reader.ReadString('\n')
			if line != "" {
				_, _ = w.Write([]byte(line))
				w.(http.Flusher).Flush()
			}
			if err != nil {
				return
			}
		}
	}))
	t.Cleanup(server.Close)
	return server, sawStream
}

func streamBody(chunks ...string) string {
	var b strings.Builder
	for _, chunk := range chunks {
		b.WriteString("data: " + chunk + "\n\n")
	}
	b.WriteString("data: [DONE]\n\n")
	return b.String()
}

// streamRecorder is a ResponseWriter that can flush, so the SSE path is taken
// in tests instead of falling back to JSON.
type streamRecorder struct {
	*httptest.ResponseRecorder
}

func (s streamRecorder) Flush() {}

func newStreamRecorder() *streamRecorder {
	return &streamRecorder{ResponseRecorder: httptest.NewRecorder()}
}

func TestAnalysisProgressEventsUseSSEAndFlush(t *testing.T) {
	rec := newStreamRecorder()
	if !beginAnalysisStream(rec) {
		t.Fatal("stream recorder should support flushing")
	}
	if !writeAnalysisEvent(rec, "progress", analysisProgress{Stage: "模型生成中", Chars: 17}) {
		t.Fatal("progress event should be written")
	}
	if got := rec.Header().Get("Content-Type"); !strings.Contains(got, "text/event-stream") {
		t.Fatalf("content type = %q", got)
	}
	events := parseSSE(t, rec.Body.String())
	if len(events) != 1 || events[0][0] != "progress" || !strings.Contains(events[0][1], `"chars":17`) {
		t.Fatalf("unexpected progress event: %#v", events)
	}
}

// parseSSE turns the recorded body into ordered (event, data) pairs.
func parseSSE(t *testing.T, body string) [][2]string {
	t.Helper()
	var out [][2]string
	var event, data string
	for _, line := range strings.Split(body, "\n") {
		switch {
		case strings.HasPrefix(line, "event: "):
			event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			data = strings.TrimPrefix(line, "data: ")
		case strings.TrimSpace(line) == "":
			if event != "" {
				out = append(out, [2]string{event, data})
				event, data = "", ""
			}
		}
	}
	return out
}

// The whole point of the change: the browser must receive text while the model
// is still producing it, not one blob at the end.
func TestAssistantStreamEmitsDeltasBeforeFinal(t *testing.T) {
	llm, sawStream := sseFixture(t, streamBody(
		`{"choices":[{"delta":{"content":"吞吐 "}}]}`,
		`{"choices":[{"delta":{"content":"780 Mbps"}}]}`,
		`{"choices":[{"delta":{},"finish_reason":"stop"}]}`,
	))

	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatalf("save config: %v", err)
	}
	req := analysisRequest(http.MethodPost, "/api/analysis/chat",
		strings.NewReader(`{"stream":true,"messages":[{"role":"user","content":"吞吐多少"}]}`))
	rec := newStreamRecorder()
	s.handleAssistantChat(rec, req)

	if !*sawStream {
		t.Fatal("the backend must ask the provider for a stream when the client streams")
	}
	if got := rec.Header().Get("Content-Type"); !strings.Contains(got, "event-stream") {
		t.Fatalf("content-type = %q", got)
	}
	events := parseSSE(t, rec.Body.String())
	var kinds []string
	for _, pair := range events {
		kinds = append(kinds, pair[0])
	}
	// Order is the contract: the UI appends deltas to a bubble and replaces it
	// on final. A final before the deltas would render an empty message.
	joined := strings.Join(kinds, ",")
	if !strings.Contains(joined, "session,step") {
		t.Fatalf("expected session then step, got %s", joined)
	}
	if strings.LastIndex(joined, "delta") > strings.LastIndex(joined, "final") {
		t.Fatalf("final must come after the deltas, got %s", joined)
	}
	var streamed strings.Builder
	for _, pair := range events {
		if pair[0] != "delta" {
			continue
		}
		var payload struct {
			Text string `json:"text"`
		}
		_ = json.Unmarshal([]byte(pair[1]), &payload)
		streamed.WriteString(payload.Text)
	}
	if streamed.String() != "吞吐 780 Mbps" {
		t.Fatalf("streamed text = %q", streamed.String())
	}
	for _, pair := range events {
		if pair[0] != "final" {
			continue
		}
		var payload struct {
			Reply  string `json:"reply"`
			Deltas int    `json:"deltas"`
		}
		_ = json.Unmarshal([]byte(pair[1]), &payload)
		if payload.Reply != "吞吐 780 Mbps" {
			t.Fatalf("final reply = %q", payload.Reply)
		}
		if payload.Deltas != 2 {
			t.Fatalf("final must report how many deltas were sent, got %d", payload.Deltas)
		}
	}
}

// A provider that ignores "stream": true must still produce a usable answer —
// the UI then simply has nothing to append until the final event.
func TestAssistantStreamSurvivesNonStreamingProvider(t *testing.T) {
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"整段回复"}}]}`))
	}))
	defer llm.Close()

	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatalf("save config: %v", err)
	}
	req := analysisRequest(http.MethodPost, "/api/analysis/chat",
		strings.NewReader(`{"stream":true,"messages":[{"role":"user","content":"hi"}]}`))
	rec := newStreamRecorder()
	s.handleAssistantChat(rec, req)

	events := parseSSE(t, rec.Body.String())
	var final map[string]any
	for _, pair := range events {
		if pair[0] == "final" {
			_ = json.Unmarshal([]byte(pair[1]), &final)
		}
	}
	if final == nil {
		t.Fatalf("no final event: %s", rec.Body.String())
	}
	if final["reply"] != "整段回复" {
		t.Fatalf("reply = %v", final["reply"])
	}
}

// An error mid-stream cannot change the HTTP status (already sent), so it has
// to arrive as an event or the UI hangs on "thinking" forever.
func TestAssistantStreamReportsErrorAsEvent(t *testing.T) {
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"bad key"}}`))
	}))
	defer llm.Close()

	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatalf("save config: %v", err)
	}
	req := analysisRequest(http.MethodPost, "/api/analysis/chat",
		strings.NewReader(`{"stream":true,"messages":[{"role":"user","content":"hi"}]}`))
	rec := newStreamRecorder()
	s.handleAssistantChat(rec, req)

	events := parseSSE(t, rec.Body.String())
	for _, pair := range events {
		if pair[0] == "error" {
			if !strings.Contains(pair[1], "bad key") {
				t.Fatalf("error event must carry the provider reason: %s", pair[1])
			}
			return
		}
	}
	t.Fatalf("expected an error event, got %s", rec.Body.String())
}

// Without stream:true the endpoint keeps its original JSON contract, so older
// clients and the existing e2e scripts keep working.
func TestAssistantJSONPathUnchangedWhenNotStreaming(t *testing.T) {
	// This stub answers like a plain chat completion, not like an event stream:
	// the JSON path reads the body once and unmarshals it, so handing it SSE
	// bytes would fail for a reason that has nothing to do with streaming.
	sawStream := new(bool)
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Stream bool `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		*sawStream = body.Stream
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
	}))
	t.Cleanup(llm.Close)

	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatalf("save config: %v", err)
	}
	req := analysisRequest(http.MethodPost, "/api/analysis/chat",
		strings.NewReader(`{"messages":[{"role":"user","content":"hi"}]}`))
	rec := httptest.NewRecorder()
	s.handleAssistantChat(rec, req)

	if *sawStream {
		t.Fatal("the JSON path must not ask for a stream")
	}
	var body assistantChatResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("JSON path must stay JSON: %v (%s)", err, rec.Body.String())
	}
	if body.Reply != "ok" {
		t.Fatalf("reply = %q", body.Reply)
	}
}

// --- reply style / custom instruction ---

func TestComposeSystemPromptFollowsReplyStyle(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json"), assistantSettings: nil}
	if _, err := s.saveAssistantSettings(AssistantSettings{ReplyStyle: "verbatim"}); err != nil {
		t.Fatalf("save: %v", err)
	}
	prompt := s.composeSystemPrompt("")
	if !strings.Contains(prompt, "只给结论") {
		t.Fatalf("verbatim style not applied: %s", prompt)
	}
	if strings.Contains(prompt, "最多 5 行依据") {
		t.Fatal("the concise style must not also be present")
	}
}

func TestComposeSystemPromptAppendsCustomInstructionLast(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if _, err := s.saveAssistantSettings(AssistantSettings{
		ReplyStyle:       "concise",
		ReplyInstruction: "所有数值后面必须带单位。",
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	prompt := s.composeSystemPrompt("")
	styleIdx := strings.Index(prompt, "回复风格：结论优先")
	customIdx := strings.Index(prompt, "所有数值后面必须带单位")
	if styleIdx < 0 || customIdx < 0 {
		t.Fatalf("missing sections: %s", prompt)
	}
	// A custom rule has to be able to override a style hint, so it comes later.
	if customIdx < styleIdx {
		t.Fatalf("custom instruction must follow the style block")
	}
	if !strings.Contains(prompt, "优先级高于上面的风格说明") {
		t.Fatal("the custom block must state its precedence")
	}
}

func TestAssistantSettingsRoundTripReplyFields(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	instruction := "回答用表格。"
	saved, err := s.saveAssistantSettings(AssistantSettings{ReplyStyle: "detailed", ReplyInstruction: instruction})
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.ReplyStyle != "detailed" || saved.ReplyInstruction != instruction {
		t.Fatalf("saved = %+v", saved)
	}
	// A second server instance must read them back from disk.
	reloaded := &Server{llmConfigPath: s.llmConfigPath}
	got := reloaded.loadAssistantSettings()
	if got.ReplyStyle != "detailed" || got.ReplyInstruction != instruction {
		t.Fatalf("reloaded = %+v", got)
	}
}

func TestAssistantSettingsUnknownStyleFallsBack(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	saved, err := s.saveAssistantSettings(AssistantSettings{ReplyStyle: "nonexistent"})
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.ReplyStyle != "concise" {
		t.Fatalf("unknown style must fall back to the default, got %q", saved.ReplyStyle)
	}
}

func TestAssistantSettingsTruncatesLongInstruction(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	long := strings.Repeat("规", maxReplyInstructionRunes+500)
	saved, err := s.saveAssistantSettings(AssistantSettings{ReplyInstruction: long})
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if n := len([]rune(saved.ReplyInstruction)); n != maxReplyInstructionRunes {
		t.Fatalf("instruction runes = %d, want %d", n, maxReplyInstructionRunes)
	}
}

// Clearing the instruction must be possible: strings cannot use 0 for "absent".
func TestAssistantSettingsPatchCanClearInstruction(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if _, err := s.saveAssistantSettings(AssistantSettings{ReplyInstruction: "先前的规则"}); err != nil {
		t.Fatalf("seed: %v", err)
	}

	empty := ""
	patch := assistantSettingsPatch{ReplyInstruction: &empty}
	saved, err := s.saveAssistantSettings(patch.apply(s.loadAssistantSettings()))
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.ReplyInstruction != "" {
		t.Fatalf("instruction must be cleared, got %q", saved.ReplyInstruction)
	}

	// An absent field must leave it alone.
	fromPatch := assistantSettingsPatch{StepBudgetConfirm: 9}
	merged := fromPatch.apply(s.loadAssistantSettings())
	if merged.StepBudgetConfirm != 9 {
		t.Fatalf("numeric patch not applied: %+v", merged)
	}
	if merged.ReplyStyle == "" {
		t.Fatal("an absent style must keep the current value")
	}
}

// The settings response is consumed by the drawer, which writes the field
// straight back into a TextArea. With omitempty the key vanished as soon as the
// operator cleared the text, so the UI kept showing the stale instruction and
// could never confirm a clear. The key must always be present.
func TestAssistantSettingsResponseAlwaysCarriesReplyFields(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if _, err := s.saveAssistantSettings(AssistantSettings{ReplyInstruction: "先说明依据"}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	clear := analysisRequest(http.MethodPost, "/api/analysis/agent/settings",
		strings.NewReader("{\"reply_instruction\":\"\"}"))
	rec := httptest.NewRecorder()
	s.handleAssistantSettings(rec, clear)
	if rec.Code != http.StatusOK {
		t.Fatalf("settings = %d %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Settings map[string]any `json:"settings"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	value, present := body.Settings["reply_instruction"]
	if !present {
		t.Fatalf("reply_instruction must be present after clearing, got %v", body.Settings)
	}
	if text, _ := value.(string); text != "" {
		t.Fatalf("reply_instruction = %v, want empty string", value)
	}
	if _, present := body.Settings["reply_style"]; !present {
		t.Fatalf("reply_style must be present, got %v", body.Settings)
	}
}

func TestReplyStyleReachesTheProvider(t *testing.T) {
	var system string
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []llmclient.Message `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, m := range body.Messages {
			if m.Role == "system" {
				system = m.Content
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
	}))
	defer llm.Close()

	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatalf("config: %v", err)
	}
	if _, err := s.saveAssistantSettings(AssistantSettings{ReplyStyle: "verbatim", ReplyInstruction: "带单位"}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	req := analysisRequest(http.MethodPost, "/api/analysis/chat",
		strings.NewReader(`{"messages":[{"role":"user","content":"hi"}]}`))
	rec := httptest.NewRecorder()
	s.handleAssistantChat(rec, req)

	if !strings.Contains(system, "只给结论") {
		t.Fatalf("style did not reach the provider: %s", system)
	}
	if !strings.Contains(system, "带单位") {
		t.Fatalf("custom instruction did not reach the provider: %s", system)
	}
}
