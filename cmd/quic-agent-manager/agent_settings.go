package main

// Tunable settings for the built-in assistant.
//
// Two kinds of number live here, and both used to be compiled constants:
//
//	step budget      how far the ReAct loop may chain before it stops to
//	                 summarise (8 / 18). A capacity sweep across three
//	                 environments needs more; a quick question needs fewer.
//	retention        when an unreferenced screenshot is garbage (30d / 512MB).
//
// They are the kind of value an operator wants to change WITHOUT a rebuild and
// WITHOUT a restart mid-test, so they are persisted as JSON next to the LLM
// config. Limits are clamped rather than rejected: a typo should not take the
// assistant offline, but it also must not turn the budget into "unlimited".

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Limits are deliberately generous but finite. The point of a budget is that a
// looping model costs one turn, not an afternoon of API credit.
const (
	minStepBudget = 1
	maxStepBudget = 60
	// The shipped defaults used to be 8/18. The settings form saves every
	// field on each visit, so a file holding exactly this pair was written by
	// the form, not chosen by the operator. It is migrated once to the current
	// defaults instead of shadowing them forever.
	legacyConfirmBudget    = 8
	legacyAutonomousBudget = 18
	minRetainDays          = 1
	maxRetainDays          = 365
	minRetainMegabytes     = 32
	maxRetainMegabytes     = 4096
	// maxReplyInstructionRunes bounds the free-form prompt addition. It is
	// long enough for a paragraph of house rules and short enough that it
	// cannot silently eat the context window on every turn.
	maxReplyInstructionRunes = 2000
)

// replyStyles are the accepted values of ReplyStyle.
//
// "" is deliberately NOT accepted: it is what a settings file written before
// this field existed decodes to, and it must normalise to the default rather
// than mean "no style". An unknown value is likewise treated as the default
// rather than rejected, so a downgraded build does not fail every chat because
// a newer build wrote a style it does not know.
var replyStyles = map[string]bool{
	"concise":  true,
	"detailed": true,
	"verbatim": true,
}

// AssistantSettings is the persisted form. Zero values mean "use the default",
// so a file written by an older build keeps working.
type AssistantSettings struct {
	// StepBudgetConfirm caps one turn in "逐步确认" mode.
	StepBudgetConfirm int `json:"step_budget_confirm,omitempty"`
	// StepBudgetAutonomous caps one turn in ReAct mode.
	StepBudgetAutonomous int `json:"step_budget_autonomous,omitempty"`
	// AttachmentMaxAgeDays is when an unreferenced screenshot expires.
	AttachmentMaxAgeDays int `json:"attachment_max_age_days,omitempty"`
	// AttachmentMaxMegabytes caps the attachment directory.
	AttachmentMaxMegabytes int `json:"attachment_max_megabytes,omitempty"`
	// HideThinking hides the per-step narration in the chat bubble.
	// The switch reads "hide", so a zero value keeps the current behaviour.
	HideThinking bool `json:"hide_thinking"`
	// HideToolCalls collapses the tool-call trace card entirely.
	HideToolCalls bool `json:"hide_tool_calls"`
	// ReplyStyle selects how much prose the model is allowed to produce.
	// "" / "concise" keep the platform default (brief, conclusion first);
	// "detailed" asks for reasoning and evidence; "verbatim" removes the
	// brevity rule entirely for operators who want the model's own voice.
	ReplyStyle string `json:"reply_style"`
	// ReplyInstruction is free-form text appended to the system prompt. It is
	// how an operator says "always answer in a table" or "call me 老王"
	// without a rebuild. Capped at maxReplyInstructionRunes.
	ReplyInstruction string    `json:"reply_instruction"`
	UpdatedAt        time.Time `json:"updated_at,omitempty"`
}

func defaultAssistantSettings() AssistantSettings {
	return AssistantSettings{
		StepBudgetConfirm:      chatMaxSteps,
		StepBudgetAutonomous:   chatAutonomousSteps,
		AttachmentMaxAgeDays:   int(maxAttachmentAge.Hours() / 24),
		AttachmentMaxMegabytes: int(maxAttachmentBytes >> 20),
		ReplyStyle:             "concise",
	}
}

// withDefaults fills blanks and clamps out-of-range values. Clamping is silent
// on purpose: the GUI shows the effective value it got back, so the operator
// sees "45" instead of an error dialog about a number they typed by accident.
func (a AssistantSettings) withDefaults() AssistantSettings {
	def := defaultAssistantSettings()
	if a.StepBudgetConfirm <= 0 {
		a.StepBudgetConfirm = def.StepBudgetConfirm
	}
	if a.StepBudgetAutonomous <= 0 {
		a.StepBudgetAutonomous = def.StepBudgetAutonomous
	}
	if a.AttachmentMaxAgeDays <= 0 {
		a.AttachmentMaxAgeDays = def.AttachmentMaxAgeDays
	}
	if a.AttachmentMaxMegabytes <= 0 {
		a.AttachmentMaxMegabytes = def.AttachmentMaxMegabytes
	}
	a.StepBudgetConfirm = clampInt(a.StepBudgetConfirm, minStepBudget, maxStepBudget)
	a.StepBudgetAutonomous = clampInt(a.StepBudgetAutonomous, minStepBudget, maxStepBudget)
	// Autonomy below the manual budget would make the "autonomous" switch a
	// downgrade, which is never what an operator means.
	if a.StepBudgetAutonomous < a.StepBudgetConfirm {
		a.StepBudgetAutonomous = a.StepBudgetConfirm
	}
	a.AttachmentMaxAgeDays = clampInt(a.AttachmentMaxAgeDays, minRetainDays, maxRetainDays)
	a.AttachmentMaxMegabytes = clampInt(a.AttachmentMaxMegabytes, minRetainMegabytes, maxRetainMegabytes)
	if !replyStyles[a.ReplyStyle] {
		a.ReplyStyle = def.ReplyStyle
	}
	a.ReplyInstruction = truncateRunes(strings.TrimSpace(a.ReplyInstruction), maxReplyInstructionRunes)
	return a
}

// mergeAssistantSettings applies the fields the caller actually sent. A zero
// field means "leave it alone", which is why the endpoint can serve a form that
// only edits one section.
func mergeAssistantSettings(current, incoming AssistantSettings) AssistantSettings {
	merged := current
	if incoming.StepBudgetConfirm > 0 {
		merged.StepBudgetConfirm = incoming.StepBudgetConfirm
	}
	if incoming.StepBudgetAutonomous > 0 {
		merged.StepBudgetAutonomous = incoming.StepBudgetAutonomous
	}
	if incoming.AttachmentMaxAgeDays > 0 {
		merged.AttachmentMaxAgeDays = incoming.AttachmentMaxAgeDays
	}
	if incoming.AttachmentMaxMegabytes > 0 {
		merged.AttachmentMaxMegabytes = incoming.AttachmentMaxMegabytes
	}
	// ReplyStyle and ReplyInstruction are strings, so "absent" and "empty" look
	// the same over JSON. They are handled as explicit tri-state by the HTTP
	// layer (see assistantSettingsPatch); merge keeps whatever it was given.
	if incoming.ReplyStyle != "" {
		merged.ReplyStyle = incoming.ReplyStyle
	}
	if strings.TrimSpace(incoming.ReplyInstruction) != "" {
		merged.ReplyInstruction = incoming.ReplyInstruction
	}
	return merged
}

// replyStyleLabels is served to the GUI so the labels live in one place.
var replyStyleLabels = map[string]string{
	"concise":  "结论优先（默认）",
	"detailed": "详细论证",
	"verbatim": "只给结论，不复述过程",
}

// assistantSettingsPatch is the wire form of a settings save.
//
// The numeric fields use 0 for "not sent" (unchanged since the first version).
// Strings cannot do that: "" is both "not sent" and "clear it", and an operator
// clearing a custom instruction is a legitimate edit. Pointers make the three
// states (absent / null / value) explicit.
type assistantSettingsPatch struct {
	StepBudgetConfirm      int     `json:"step_budget_confirm"`
	StepBudgetAutonomous   int     `json:"step_budget_autonomous"`
	AttachmentMaxAgeDays   int     `json:"attachment_max_age_days"`
	AttachmentMaxMegabytes int     `json:"attachment_max_megabytes"`
	HideThinking           *bool   `json:"hide_thinking"`
	HideToolCalls          *bool   `json:"hide_tool_calls"`
	ReplyStyle             *string `json:"reply_style"`
	ReplyInstruction       *string `json:"reply_instruction"`
}

// apply folds the patch onto the current settings. Absent fields keep their
// value; a present empty string clears a text field instead of being ignored.
func (p assistantSettingsPatch) apply(current AssistantSettings) AssistantSettings {
	incoming := AssistantSettings{
		StepBudgetConfirm:      p.StepBudgetConfirm,
		StepBudgetAutonomous:   p.StepBudgetAutonomous,
		AttachmentMaxAgeDays:   p.AttachmentMaxAgeDays,
		AttachmentMaxMegabytes: p.AttachmentMaxMegabytes,
	}
	merged := mergeAssistantSettings(current, incoming)
	if p.HideThinking != nil {
		merged.HideThinking = *p.HideThinking
	}
	if p.HideToolCalls != nil {
		merged.HideToolCalls = *p.HideToolCalls
	}
	if p.ReplyStyle != nil {
		merged.ReplyStyle = *p.ReplyStyle
	}
	if p.ReplyInstruction != nil {
		merged.ReplyInstruction = *p.ReplyInstruction
	}
	return merged
}

func clampInt(value, low, high int) int {
	if value < low {
		return low
	}
	if value > high {
		return high
	}
	return value
}

// settingsPath is beside the LLM config so one work-dir holds both.
func (s *Server) assistantSettingsPath() string {
	if strings.TrimSpace(s.llmConfigPath) == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(s.llmConfigPath), "assistant-settings.json")
}

// assistantSettingsMu guards the in-memory copy. Reads happen on every chat
// turn; writes happen when the operator saves, so a plain mutex is enough.
var assistantSettingsMu sync.Mutex

// settingsWriteMu serialises saves. Read-then-write of the history stack is a
// critical section: two concurrent saves would each read the same stack and
// the second would overwrite the first entry, losing one undo step. A separate
// mutex is required because loadAssistantSettings takes assistantSettingsMu
// itself and Go mutexes are not reentrant.
var settingsWriteMu sync.Mutex

func (s *Server) loadAssistantSettings() AssistantSettings {
	assistantSettingsMu.Lock()
	defer assistantSettingsMu.Unlock()
	if s.assistantSettings != nil {
		return *s.assistantSettings
	}
	settings := defaultAssistantSettings()
	path := s.assistantSettingsPath()
	if path != "" {
		if raw, err := os.ReadFile(path); err == nil {
			var stored AssistantSettings
			if json.Unmarshal(raw, &stored) == nil {
				if stored.StepBudgetConfirm == legacyConfirmBudget && stored.StepBudgetAutonomous == legacyAutonomousBudget {
					stored.StepBudgetConfirm = chatMaxSteps
					stored.StepBudgetAutonomous = chatAutonomousSteps
					// Best effort: failing to rewrite only means the migration
					// runs again next start, which is harmless.
					if encoded, err := json.MarshalIndent(stored, "", "  "); err == nil {
						_ = writeFileAtomic(path, encoded, 0o600)
					}
				}
				settings = stored.withDefaults()
			}
		}
	}
	s.assistantSettings = &settings
	return settings
}

func (s *Server) saveAssistantSettings(incoming AssistantSettings) (AssistantSettings, error) {
	settingsWriteMu.Lock()
	defer settingsWriteMu.Unlock()
	// The value being replaced goes into the history stack BEFORE the new one
	// is written, so a settings edit that breaks a long run can be undone with
	// one click instead of being retyped from memory.
	previous := s.loadAssistantSettings()
	settings := incoming.withDefaults()
	settings.UpdatedAt = time.Now()
	path := s.assistantSettingsPath()
	if path == "" {
		return settings, fmt.Errorf("工作目录未配置，无法保存助手设置")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return settings, err
	}
	encoded, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return settings, err
	}
	if err := writeFileAtomic(path, encoded, 0o600); err != nil {
		return settings, err
	}
	// Record the previous value even though the write above already succeeded:
	// a failed history append must not fail the save, but a save that did not
	// happen must not create a history entry (hence: after the atomic write).
	s.appendSettingsHistory(previous, settings)
	assistantSettingsMu.Lock()
	s.assistantSettings = &settings
	assistantSettingsMu.Unlock()
	return settings, nil
}

// ---- settings history ----

// settingsHistoryEntry is one superseded version. The stack is a file, not
// memory, so rollback survives the restart that a failed experiment usually
// ends with.
type settingsHistoryEntry struct {
	ReplacedAt time.Time         `json:"replaced_at"`
	Settings   AssistantSettings `json:"settings"`
}

// maxSettingsHistory bounds the file. Ten versions is several days of tuning;
// beyond that the oldest entries are dropped rather than the newest.
const maxSettingsHistory = 10

func (s *Server) assistantSettingsHistoryPath() string {
	path := s.assistantSettingsPath()
	if path == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(path), "assistant-settings.history.json")
}

func (s *Server) loadSettingsHistory() []settingsHistoryEntry {
	path := s.assistantSettingsHistoryPath()
	if path == "" {
		return nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var entries []settingsHistoryEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		// A corrupt history must not block saving new versions; losing the
		// undo stack is recoverable, refusing to save is not.
		return nil
	}
	return entries
}

// appendSettingsHistory pushes the value that was just superseded, newest
// first, trimming the tail.
//
// previous and next are passed explicitly: the in-memory copy is only updated
// after this returns, so reading it here would compare the old value with
// itself and drop every entry.
func (s *Server) appendSettingsHistory(previous, next AssistantSettings) {
	path := s.assistantSettingsHistoryPath()
	if path == "" {
		return
	}
	// A save with no edits must not fill the stack with identical versions and
	// bury the change the operator actually wants to undo.
	if sameSettings(previous, next) {
		return
	}
	entries := s.loadSettingsHistory()
	stack := make([]settingsHistoryEntry, 0, len(entries)+1)
	stack = append(stack, settingsHistoryEntry{ReplacedAt: next.UpdatedAt, Settings: previous})
	stack = append(stack, entries...)
	if len(stack) > maxSettingsHistory {
		stack = stack[:maxSettingsHistory]
	}
	encoded, err := json.MarshalIndent(stack, "", "  ")
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	_ = writeFileAtomic(path, encoded, 0o600)
}

// sameSettings compares everything but the timestamp, so "saved twice without
// edits" is recognised despite the second save carrying a new UpdatedAt.
func sameSettings(a, b AssistantSettings) bool {
	return a.StepBudgetConfirm == b.StepBudgetConfirm &&
		a.StepBudgetAutonomous == b.StepBudgetAutonomous &&
		a.AttachmentMaxAgeDays == b.AttachmentMaxAgeDays &&
		a.AttachmentMaxMegabytes == b.AttachmentMaxMegabytes &&
		a.HideThinking == b.HideThinking &&
		a.HideToolCalls == b.HideToolCalls &&
		a.ReplyStyle == b.ReplyStyle &&
		a.ReplyInstruction == b.ReplyInstruction
}

// truncateRunes cuts to n runes. Byte slicing would produce invalid UTF-8 in
// the middle of a Chinese character, which then breaks JSON encoding.
func truncateRunes(value string, n int) string {
	if n <= 0 {
		return ""
	}
	runes := []rune(value)
	if len(runes) <= n {
		return value
	}
	return string(runes[:n])
}

// attachmentPolicyFromSettings turns the stored retention numbers into the
// sweeper's policy, so the manual button and the hourly loop agree.
func (s *Server) attachmentPolicyFromSettings() attachmentPolicy {
	settings := s.loadAssistantSettings()
	policy := defaultAttachmentPolicy()
	policy.MaxAge = time.Duration(settings.AttachmentMaxAgeDays) * 24 * time.Hour
	policy.MaxBytes = int64(settings.AttachmentMaxMegabytes) << 20
	return policy
}

// handleAssistantSettings serves the assistant's tunables.
//
//	GET   → effective settings (defaults filled in)
//	POST  → save, returns the clamped values that are actually in force
func (s *Server) handleAssistantSettings(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, map[string]any{
			"settings": s.loadAssistantSettings(),
			"limits": map[string]any{
				"step_budget_min":      minStepBudget,
				"step_budget_max":      maxStepBudget,
				"retain_days_min":      minRetainDays,
				"retain_days_max":      maxRetainDays,
				"retain_megabytes_min": minRetainMegabytes,
				"retain_megabytes_max": maxRetainMegabytes,
			},
			// How many superseded versions are available to roll back to, so the
			// button can be disabled instead of failing when the stack is empty.
			"history_count": len(s.loadSettingsHistory()),
		})
	case http.MethodDelete:
		// Clearing the stack is separate from rolling back: an operator who has
		// settled on values should be able to discard the experimental trail.
		path := s.assistantSettingsHistoryPath()
		if path != "" {
			_ = os.Remove(path)
		}
		writeJSON(w, map[string]any{"ok": true})
	case http.MethodPost:
		var patch assistantSettingsPatch
		if err := decodeJSON(w, r, &patch); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		// Merge, don't replace: a form that sends only the two step budgets must
		// not silently reset retention to its default. Zero means "not sent".
		settings, err := s.saveAssistantSettings(patch.apply(s.loadAssistantSettings()))
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{
			"ok":       true,
			"settings": settings,
			// Echo the effective style so the form can show what is in force
			// even when the caller only changed the instruction text.
			"reply_style_labels": replyStyleLabels,
		})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
		writeJSON(w, map[string]string{"error": "method not allowed"})
	}
}

// handleAssistantSettingsRollback restores the newest superseded version.
//
// A rollback is itself a save, so it goes through the same clamp path and its
// own previous value is pushed onto the stack. That means rolling back twice
// toggles between two versions instead of walking backwards — which is what an
// operator means by "undo that change", and it means a bad rollback is itself
// undoable.
//
//	POST /api/analysis/agent/settings/rollback            -> newest version
//	POST /api/analysis/agent/settings/rollback  {"index":2} -> the third newest
func (s *Server) handleAssistantSettingsRollback(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Index int `json:"index"`
	}
	if r.ContentLength > 0 {
		if err := decodeJSON(w, r, &req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
	}
	entries := s.loadSettingsHistory()
	if len(entries) == 0 {
		w.WriteHeader(http.StatusConflict)
		writeJSON(w, map[string]string{"error": "没有可回滚的历史版本"})
		return
	}
	if req.Index < 0 || req.Index >= len(entries) {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": fmt.Sprintf("index 超出范围（0-%d）", len(entries)-1)})
		return
	}
	target := entries[req.Index]
	restored, err := s.saveAssistantSettings(target.Settings)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, map[string]any{
		"ok":          true,
		"settings":    restored,
		"replaced_at": target.ReplacedAt,
		"remaining":   len(s.loadSettingsHistory()),
	})
}

// handleAssistantSettingsHistory lists superseded versions, newest first.
// The body is deliberately small: four numbers and a timestamp, never the API
// key (this file sits next to the LLM config, and a leak here would be a leak
// of the model credential on a screen someone might screenshot).
func (s *Server) handleAssistantSettingsHistory(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	entries := s.loadSettingsHistory()
	writeJSON(w, map[string]any{
		"entries": entries,
		"max":     maxSettingsHistory,
	})
}
