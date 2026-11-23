package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// A save must record the value it replaced, otherwise "回滚" has nothing to
// roll back to and the button is a decoration.
func TestSettingsHistoryRecordsReplacedValue(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	// The first save must be a no-op against the shipped defaults, otherwise it
	// records a predecessor of its own. Derive them instead of hard-coding 8/18:
	// the defaults move with chatMaxSteps.
	def := defaultAssistantSettings()

	if _, err := s.saveAssistantSettings(def); err != nil {
		t.Fatal(err)
	}
	if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: 12, StepBudgetAutonomous: 30}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: 20, StepBudgetAutonomous: 40}); err != nil {
		t.Fatal(err)
	}

	stack := s.loadSettingsHistory()
	if len(stack) != 2 {
		t.Fatalf("history = %d entries, want 2 (the first save has no predecessor)", len(stack))
	}
	// Newest first: the 12/30 version was replaced last.
	if stack[0].Settings.StepBudgetConfirm != 12 || stack[0].Settings.StepBudgetAutonomous != 30 {
		t.Fatalf("newest history entry = %+v, want 12/30", stack[0].Settings)
	}
	if stack[1].Settings.StepBudgetConfirm != def.StepBudgetConfirm || stack[1].Settings.StepBudgetAutonomous != def.StepBudgetAutonomous {
		t.Fatalf("oldest history entry = %+v, want the shipped defaults %+v", stack[1].Settings, def)
	}
}

// Pressing 保存 repeatedly without editing anything must not bury a real
// change under identical versions. The FIRST save from the shipped defaults is
// legitimate history (rolling back to defaults has to be possible), so the
// assertion is that the count does not grow after that one entry.
func TestSettingsHistorySkipsNoOpSaves(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	settings := AssistantSettings{StepBudgetConfirm: 10, StepBudgetAutonomous: 20}
	if _, err := s.saveAssistantSettings(settings); err != nil {
		t.Fatal(err)
	}
	// The defaults are now a superseded version: exactly one, and useful.
	if got := len(s.loadSettingsHistory()); got != 1 {
		t.Fatalf("history = %d after the first save, want 1 (the defaults)", got)
	}
	for i := 0; i < 4; i++ {
		if _, err := s.saveAssistantSettings(settings); err != nil {
			t.Fatal(err)
		}
	}
	if got := len(s.loadSettingsHistory()); got != 1 {
		t.Fatalf("history grew to %d on identical saves", got)
	}
}

// The stack is bounded: a week of tuning must not grow the file without limit,
// and the entries dropped must be the oldest.
func TestSettingsHistoryKeepsNewestAndBoundsLength(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	for i := 1; i <= maxSettingsHistory+5; i++ {
		if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: i, StepBudgetAutonomous: i + 10}); err != nil {
			t.Fatal(err)
		}
	}
	stack := s.loadSettingsHistory()
	if len(stack) != maxSettingsHistory {
		t.Fatalf("history = %d, want the cap %d", len(stack), maxSettingsHistory)
	}
	// The newest entry is the version replaced by the very last save.
	if stack[0].Settings.StepBudgetConfirm != maxSettingsHistory+4 {
		t.Fatalf("newest entry = %d, want %d", stack[0].Settings.StepBudgetConfirm, maxSettingsHistory+4)
	}
}

// Rollback is a save, so it clamps and it is itself undoable. An operator who
// rolls back by mistake must not be stuck with the wrong values.
func TestSettingsRollbackRestoresAndIsUndoable(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: 8, StepBudgetAutonomous: 18}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: 20, StepBudgetAutonomous: 40}); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	s.handleAssistantSettingsRollback(rec, analysisRequest(http.MethodPost, "/api/analysis/agent/settings/rollback", strings.NewReader("{}")))
	if rec.Code != http.StatusOK {
		t.Fatalf("rollback = %d %s", rec.Code, rec.Body.String())
	}
	restored := s.loadAssistantSettings()
	if restored.StepBudgetConfirm != 8 || restored.StepBudgetAutonomous != 18 {
		t.Fatalf("restored %+v, want 8/18", restored)
	}
	// The value that was replaced by the rollback is now on top, so a second
	// rollback returns to it.
	if stack := s.loadSettingsHistory(); len(stack) == 0 || stack[0].Settings.StepBudgetConfirm != 20 {
		t.Fatalf("rollback did not push the replaced value: %+v", stack)
	}
}

// With an empty stack the endpoint must say so clearly (409), not restore
// zeroes that then get clamped to the minimum.
func TestSettingsRollbackWithoutHistoryIsConflict(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	rec := httptest.NewRecorder()
	s.handleAssistantSettingsRollback(rec, analysisRequest(http.MethodPost, "/api/analysis/agent/settings/rollback", strings.NewReader("{}")))
	if rec.Code != http.StatusConflict {
		t.Fatalf("rollback with no history = %d, want 409", rec.Code)
	}
	if got := s.loadAssistantSettings(); got.StepBudgetConfirm != chatMaxSteps {
		t.Fatalf("a refused rollback must not change settings, got %+v", got)
	}
}

// The history payload is rendered in the GUI, so it must be valid JSON with the
// field names the drawer reads — and it must never carry an API key even if the
// settings struct grows one later.
func TestSettingsHistoryEndpointShape(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: 9, StepBudgetAutonomous: 19}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: 11, StepBudgetAutonomous: 21}); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	s.handleAssistantSettingsHistory(rec, analysisRequest(http.MethodGet, "/api/analysis/agent/settings/history", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("history = %d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Entries []settingsHistoryEntry `json:"entries"`
		Max     int                    `json:"max"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v body=%s", err, rec.Body.String())
	}
	// Two saves from the shipped defaults leave two superseded versions: the
	// defaults (8/18) and then 9/19.
	if len(got.Entries) != 2 || got.Max != maxSettingsHistory {
		t.Fatalf("unexpected payload: %s", rec.Body.String())
	}
	for _, banned := range []string{"api_key", "sk-", "base_url"} {
		if strings.Contains(rec.Body.String(), banned) {
			t.Fatalf("history leaked %q: %s", banned, rec.Body.String())
		}
	}
}

// The settings GET must advertise how many versions are available, so the GUI
// can disable the button rather than firing a request that 409s.
func TestSettingsReportsHistoryCount(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	rec := httptest.NewRecorder()
	s.handleAssistantSettings(rec, analysisRequest(http.MethodGet, "/api/analysis/agent/settings", nil))
	if !strings.Contains(rec.Body.String(), `"history_count":0`) {
		t.Fatalf("empty history not reported: %s", rec.Body.String())
	}
	if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: 7, StepBudgetAutonomous: 17}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.saveAssistantSettings(AssistantSettings{StepBudgetConfirm: 9, StepBudgetAutonomous: 19}); err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	s.handleAssistantSettings(rec, analysisRequest(http.MethodGet, "/api/analysis/agent/settings", nil))
	if !strings.Contains(rec.Body.String(), `"history_count":2`) {
		t.Fatalf("history count not reported: %s", rec.Body.String())
	}
}

// Concurrent saves must not lose undo steps. Before the write mutex, two
// operators (or two browser tabs) saving at once each read the same stack and
// the second overwrote the first entry.
func TestSettingsHistorySurvivesConcurrentSaves(t *testing.T) {
	dir := t.TempDir()
	s := &Server{llmConfigPath: filepath.Join(dir, "llm-config.json")}
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		budget := 10 + i
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = s.saveAssistantSettings(AssistantSettings{
				StepBudgetConfirm:    budget,
				StepBudgetAutonomous: budget + 10,
			})
		}()
	}
	wg.Wait()

	// Whatever order the saves landed in, the history must not have lost
	// entries to a read-modify-write race: with 6 saves from defaults (one of
	// which is the first), the stack should hold at least 5 distinct versions,
	// capped at maxSettingsHistory.
	stack := s.loadSettingsHistory()
	if len(stack) < 5 {
		t.Fatalf("history = %d entries after 6 concurrent saves, want >= 5 (a save lost its undo step)", len(stack))
	}
	seen := map[int]bool{}
	for _, entry := range stack {
		if entry.Settings.StepBudgetConfirm == 0 {
			t.Fatalf("empty history entry: %+v", entry)
		}
		seen[entry.Settings.StepBudgetConfirm] = true
	}
	if len(seen) != len(stack) {
		t.Fatalf("duplicate versions in history: %+v", stack)
	}
}
