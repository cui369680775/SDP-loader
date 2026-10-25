package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
