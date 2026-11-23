package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Defaults must match the compiled constants, so an install without a settings
// file behaves exactly as it did before the file existed.
func TestAssistantSettingsDefaultsMatchConstants(t *testing.T) {
	settings := defaultAssistantSettings()
	if settings.StepBudgetConfirm != chatMaxSteps {
		t.Fatalf("confirm budget = %d, want %d", settings.StepBudgetConfirm, chatMaxSteps)
	}
	if settings.StepBudgetAutonomous != chatAutonomousSteps {
		t.Fatalf("autonomous budget = %d, want %d", settings.StepBudgetAutonomous, chatAutonomousSteps)
	}
	if settings.AttachmentMaxAgeDays != 30 {
		t.Fatalf("retention = %d days", settings.AttachmentMaxAgeDays)
	}
	if settings.AttachmentMaxMegabytes != 512 {
		t.Fatalf("cap = %d MB", settings.AttachmentMaxMegabytes)
	}
}

// Clamping, not rejection: a pasted "9999" becomes the ceiling and the GUI
// shows the value actually in force. An error dialog would leave the operator
// unsure whether the old budget is still active.
func TestAssistantSettingsClampsOutOfRange(t *testing.T) {
	settings := AssistantSettings{
		StepBudgetConfirm:      9999,
		AttachmentMaxAgeDays:   9999,
		AttachmentMaxMegabytes: 1,
	}.withDefaults()
	if settings.StepBudgetConfirm != maxStepBudget {
		t.Fatalf("confirm = %d", settings.StepBudgetConfirm)
	}
	if settings.AttachmentMaxAgeDays != maxRetainDays {
		t.Fatalf("days = %d", settings.AttachmentMaxAgeDays)
	}
	if settings.AttachmentMaxMegabytes != minRetainMegabytes {
		t.Fatalf("MB = %d", settings.AttachmentMaxMegabytes)
	}

	// A negative budget falls back to the default rather than to the floor: a
	// corrupted file should restore shipped behaviour, not pin the loop at 1.
	fallback := AssistantSettings{StepBudgetConfirm: -3, StepBudgetAutonomous: -3}.withDefaults()
	def := defaultAssistantSettings()
	if fallback.StepBudgetConfirm != def.StepBudgetConfirm || fallback.StepBudgetAutonomous != def.StepBudgetAutonomous {
		t.Fatalf("negative budgets must fall back to defaults, got %+v", fallback)
	}
}

// Autonomy below the manual budget would make the "autonomous" switch a
// downgrade. Raising it to at least the manual value is the only reading that
// matches what the operator meant.
func TestAssistantSettingsAutonomousNotBelowManual(t *testing.T) {
	settings := AssistantSettings{StepBudgetConfirm: 20, StepBudgetAutonomous: 5}.withDefaults()
	if settings.StepBudgetAutonomous != 20 {
		t.Fatalf("autonomous = %d, want at least the manual budget", settings.StepBudgetAutonomous)
	}
}

// Settings must survive a restart, otherwise every run needs re-entering them.
func TestAssistantSettingsPersistAcrossReload(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	saved, err := s.saveAssistantSettings(AssistantSettings{
		StepBudgetConfirm:      12,
		StepBudgetAutonomous:   40,
		AttachmentMaxAgeDays:   7,
		AttachmentMaxMegabytes: 256,
	})
	if err != nil {
		t.Fatal(err)
	}
	if saved.StepBudgetAutonomous != 40 {
		t.Fatalf("autonomous = %d", saved.StepBudgetAutonomous)
	}

	fresh := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	loaded := fresh.loadAssistantSettings()
	if loaded.StepBudgetConfirm != 12 || loaded.StepBudgetAutonomous != 40 {
		t.Fatalf("budgets lost: %+v", loaded)
	}
	if loaded.AttachmentMaxAgeDays != 7 || loaded.AttachmentMaxMegabytes != 256 {
		t.Fatalf("retention lost: %+v", loaded)
	}
}

// The sweeper and the manual button must use the same policy, otherwise "预览"
// and the hourly pass disagree about what is garbage.
func TestAttachmentPolicyFollowsSettings(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if _, err := s.saveAssistantSettings(AssistantSettings{AttachmentMaxAgeDays: 5, AttachmentMaxMegabytes: 64}); err != nil {
		t.Fatal(err)
	}
	policy := s.attachmentPolicyFromSettings()
	if policy.MaxBytes != 64<<20 {
		t.Fatalf("cap = %d", policy.MaxBytes)
	}
	if policy.MaxAge.Hours() != 5*24 {
		t.Fatalf("age = %v", policy.MaxAge)
	}
}

func TestAssistantSettingsEndpointRoundTrip(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}

	rec := httptest.NewRecorder()
	s.handleAssistantSettings(rec, analysisRequest(http.MethodGet, "/api/analysis/agent/settings", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET = %d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Settings AssistantSettings `json:"settings"`
		Limits   map[string]int    `json:"limits"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Settings.StepBudgetAutonomous != chatAutonomousSteps {
		t.Fatalf("default autonomous = %d", got.Settings.StepBudgetAutonomous)
	}
	if got.Limits["step_budget_max"] != maxStepBudget {
		t.Fatalf("limits not exposed: %v", got.Limits)
	}

	body := `{"step_budget_confirm":10,"step_budget_autonomous":30}`
	rec = httptest.NewRecorder()
	s.handleAssistantSettings(rec, analysisRequest(http.MethodPost, "/api/analysis/agent/settings", strings.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("POST = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"step_budget_autonomous":30`) {
		t.Fatalf("saved value not echoed: %s", rec.Body.String())
	}

	// Retention left out of the POST must keep its previous/default value, not
	// reset to zero (which would then be clamped to the minimum).
	if s.loadAssistantSettings().AttachmentMaxMegabytes != 512 {
		t.Fatalf("retention reset by a budget-only save: %+v", s.loadAssistantSettings())
	}
}

// The display toggles are booleans, so "absent" and "false" must stay
// distinguishable: a budget-only save must not silently turn a hidden trace
// back on. That is what the pointer fields in assistantSettingsPatch are for.
func TestAssistantSettingsDisplayTogglesTriState(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}

	on := true
	base := assistantSettingsPatch{HideThinking: &on, HideToolCalls: &on}.apply(defaultAssistantSettings())
	saved, err := s.saveAssistantSettings(base)
	if err != nil {
		t.Fatal(err)
	}
	if !saved.HideThinking || !saved.HideToolCalls {
		t.Fatalf("hide flags not saved: %+v", saved)
	}
	if got := s.loadAssistantSettings(); !got.HideThinking || !got.HideToolCalls {
		t.Fatalf("hide flags not persisted: %+v", got)
	}

	// Omitted → unchanged.
	if kept := (assistantSettingsPatch{StepBudgetConfirm: 30}).apply(saved); !kept.HideThinking || !kept.HideToolCalls {
		t.Fatalf("omitted booleans reset: %+v", kept)
	}

	// Explicit false → cleared.
	off := false
	if cleared := (assistantSettingsPatch{HideThinking: &off, HideToolCalls: &off}).apply(saved); cleared.HideThinking || cleared.HideToolCalls {
		t.Fatalf("explicit false ignored: %+v", cleared)
	}
}

// The form used to save the compiled defaults (8/18) on every visit, so a
// stored pair of exactly 8/18 is not a deliberate choice. Without this
// migration the new 60-step default would never become visible on an existing
// install.
func TestAssistantSettingsMigratesLegacyBudgetDefaults(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "assistant-settings.json")
	legacy := `{"step_budget_confirm":8,"step_budget_autonomous":18,"attachment_max_age_days":30,"attachment_max_megabytes":512,"reply_style":"concise"}`
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	got := s.loadAssistantSettings()
	if got.StepBudgetConfirm != chatMaxSteps || got.StepBudgetAutonomous != chatAutonomousSteps {
		t.Fatalf("legacy defaults not migrated: %+v", got)
	}
	// The rewrite must land on disk, otherwise the migration repeats forever.
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"step_budget_confirm": 60`) {
		t.Fatalf("settings file not rewritten: %s", raw)
	}
}

// A value the operator actually chose must survive the migration.
func TestAssistantSettingsKeepsCustomBudget(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "assistant-settings.json")
	custom := `{"step_budget_confirm":20,"step_budget_autonomous":40}`
	if err := os.WriteFile(path, []byte(custom), 0o600); err != nil {
		t.Fatal(err)
	}
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	got := s.loadAssistantSettings()
	if got.StepBudgetConfirm != 20 || got.StepBudgetAutonomous != 40 {
		t.Fatalf("custom budget overwritten by migration: %+v", got)
	}
}
