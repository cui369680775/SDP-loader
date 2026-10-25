package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"quic-loader/internal/llmclient"
)

func TestRenameSessionPersistsAcrossSave(t *testing.T) {
	dir := t.TempDir()
	m := NewAgentMemory(dir)
	messages := []llmclient.Message{{Role: "user", Content: "103 在线用户多少"}}
	if err := m.SaveSessionWithSkill("chat-1", "acceptance_probe", messages); err != nil {
		t.Fatal(err)
	}
	if err := m.RenameSession("chat-1", "103 在线摸底"); err != nil {
		t.Fatal(err)
	}
	// Saving another turn must not reset the operator's title.
	if err := m.SaveSessionWithSkill("chat-1", "acceptance_probe", append(messages, llmclient.Message{Role: "assistant", Content: "600"})); err != nil {
		t.Fatal(err)
	}
	list := m.ListSessions(10)
	if len(list) != 1 || list[0].Title != "103 在线摸底" || !list[0].Renamed {
		t.Fatalf("title lost after save: %+v", list)
	}
}

func TestRenameSessionRejectsEmptyAndTooLong(t *testing.T) {
	m := NewAgentMemory(t.TempDir())
	if err := m.SaveSession("chat-1", []llmclient.Message{{Role: "user", Content: "q"}}); err != nil {
		t.Fatal(err)
	}
	if err := m.RenameSession("chat-1", "   "); err == nil {
		t.Fatal("empty title accepted")
	}
	if err := m.RenameSession("chat-1", strings.Repeat("长", 200)); err == nil {
		t.Fatal("over-long title accepted")
	}
}

func TestDeleteSessionRemovesFile(t *testing.T) {
	m := NewAgentMemory(t.TempDir())
	if err := m.SaveSession("chat-1", []llmclient.Message{{Role: "user", Content: "q"}}); err != nil {
		t.Fatal(err)
	}
	if err := m.DeleteSession("chat-1"); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := m.LoadSession("chat-1"); ok {
		t.Fatal("session still loadable after delete")
	}
	if err := m.DeleteSession("../etc/passwd"); err == nil {
		t.Fatal("path traversal accepted")
	}
}

func TestSaveSummarySurvivesNextTurn(t *testing.T) {
	m := NewAgentMemory(t.TempDir())
	messages := []llmclient.Message{{Role: "user", Content: "q1"}, {Role: "assistant", Content: "a1"}}
	if err := m.SaveSession("chat-1", messages); err != nil {
		t.Fatal(err)
	}
	if err := m.SaveSummary("chat-1", "103 在线 600", 2); err != nil {
		t.Fatal(err)
	}
	if err := m.SaveSession("chat-1", append(messages, llmclient.Message{Role: "user", Content: "q2"})); err != nil {
		t.Fatal(err)
	}
	summary, upto := m.SessionSummaryNote("chat-1")
	if summary != "103 在线 600" || upto != 2 {
		t.Fatalf("summary lost: %q upto=%d", summary, upto)
	}
}

func TestNeedsCompactionTriggersOnRunes(t *testing.T) {
	if needsCompaction([]llmclient.Message{{Role: "user", Content: "short"}}) {
		t.Fatal("short transcript needs no compaction")
	}
	big := make([]llmclient.Message, 0, 4)
	for i := 0; i < 4; i++ {
		big = append(big, llmclient.Message{Role: "user", Content: strings.Repeat("x", compactAfterRunes/2)})
	}
	if !needsCompaction(big) {
		t.Fatal("oversized transcript was not flagged")
	}
}

func TestDecodeDataURLRejectsNonBase64(t *testing.T) {
	if _, err := decodeDataURL("data:image/png,plain"); err == nil {
		t.Fatal("non-base64 data URL accepted")
	}
	if _, err := decodeDataURL("not-a-url"); err == nil {
		t.Fatal("garbage accepted")
	}
}

func TestParseSkillDraftToleratesFence(t *testing.T) {
	raw := "```json\n{\"name\":\"wg_fail\",\"title\":\"建链失败\",\"system_hint\":\"先看 wg\",\"tools\":[\"agent_list\"],\"output_contract\":\"结论\"}\n```"
	draft, err := parseSkillDraft(raw)
	if err != nil {
		t.Fatal(err)
	}
	if draft.Name != "wg_fail" || draft.Title != "建链失败" {
		t.Fatalf("unexpected draft: %+v", draft)
	}
}

func TestValidateDraftRejectsUnknownTool(t *testing.T) {
	allowed := map[string]bool{"agent_list": true}
	_, err := validateDraft(skillDraft{
		Name: "x", Title: "X", SystemHint: "h", OutputContract: "c",
		Tools: []string{"does_not_exist"},
	}, allowed)
	if err == nil {
		t.Fatal("unknown tool accepted")
	}
}

func TestValidateDraftRequiresContractAndTools(t *testing.T) {
	allowed := map[string]bool{"agent_list": true}
	if _, err := validateDraft(skillDraft{Name: "x", Title: "X", SystemHint: "h", Tools: []string{"agent_list"}}, allowed); err == nil {
		t.Fatal("missing contract accepted")
	}
	if _, err := validateDraft(skillDraft{Name: "x", Title: "X", SystemHint: "h", OutputContract: "c"}, allowed); err == nil {
		t.Fatal("empty tool list accepted")
	}
}

func TestSavedSkillRoundTripsThroughFile(t *testing.T) {
	dir := t.TempDir()
	lib := NewSkillLibrary(dir)
	skill := Skill{
		Name: "wg_fail", Title: "建链失败", Description: "wg",
		SystemHint: "先看能力再查命名空间", Tools: []string{"agent_list"}, OutputContract: "结论 → 依据",
	}
	if err := lib.SaveSkill(skill); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range lib.List() {
		if item.Name == "wg_fail" {
			found = true
			if item.Title != "建链失败" || item.SystemHint != "先看能力再查命名空间" {
				t.Fatalf("round trip lost data: %+v", item)
			}
			if item.Source != "file" {
				t.Fatalf("source = %q", item.Source)
			}
		}
	}
	if !found {
		t.Fatal("saved skill not listed")
	}
	if err := lib.DeleteSkill("wg_fail"); err != nil {
		t.Fatal(err)
	}
}

// A generated skill is a file, so the UI must be able to delete it. This is
// the regression that made custom skills undeletable: the save response used to
// claim source "custom" while List() reported "file", and the button was gated
// on the former.
func TestGeneratedSkillIsDeletable(t *testing.T) {
	dir := t.TempDir()
	lib := NewSkillLibrary(dir)
	skill, err := validateDraft(skillDraft{
		Name: "Login_Probe", Title: "登录排查", Description: "login",
		SystemHint: "先看错误码", Tools: []string{"agent_list"}, OutputContract: "现象 → 归因",
	}, map[string]bool{"agent_list": true})
	if err != nil {
		t.Fatal(err)
	}
	if skill.Source != "file" {
		t.Fatalf("generated skill source = %q, want file", skill.Source)
	}
	if err := lib.SaveSkill(skill); err != nil {
		t.Fatal(err)
	}
	listed := false
	for _, item := range lib.List() {
		if item.Name == skill.Name {
			listed = true
			if item.Source == "builtin" {
				t.Fatal("a generated skill must not be reported as builtin")
			}
		}
	}
	if !listed {
		t.Fatal("generated skill not listed")
	}
	if err := lib.DeleteSkill(skill.Name); err != nil {
		t.Fatalf("generated skill must be deletable: %v", err)
	}
}

// Deleting a file that shadows a built-in restores the built-in; it is not the
// same operation as deleting the built-in itself.
func TestDeleteShadowingFileRestoresBuiltin(t *testing.T) {
	dir := t.TempDir()
	lib := NewSkillLibrary(dir)
	if err := os.MkdirAll(filepath.Join(dir, "skills"), 0o755); err != nil {
		t.Fatal(err)
	}
	raw := RenderSkillFile(Skill{
		Name: "acceptance_probe", Title: "自定义覆盖", SystemHint: "覆盖版本",
		Tools: []string{"agent_list"}, OutputContract: "x",
	})
	if err := os.WriteFile(filepath.Join(dir, "skills", "acceptance_probe.md"), []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	var title string
	for _, item := range lib.List() {
		if item.Name == "acceptance_probe" {
			title = item.Title
		}
	}
	if title != "自定义覆盖" {
		t.Fatalf("override not applied, title = %q", title)
	}
	if err := lib.DeleteSkill("acceptance_probe"); err != nil {
		t.Fatalf("shadowing file must be deletable: %v", err)
	}
	for _, item := range lib.List() {
		if item.Name == "acceptance_probe" && item.Title == "自定义覆盖" {
			t.Fatal("override still present after delete")
		}
	}
}

func TestSaveSkillRefusesBuiltin(t *testing.T) {
	lib := NewSkillLibrary(t.TempDir())
	if err := lib.SaveSkill(Skill{Name: "acceptance_probe", Title: "x"}); err == nil {
		t.Fatal("builtin overwritten through API")
	}
	if err := lib.DeleteSkill("acceptance_probe"); err == nil {
		t.Fatal("builtin deleted through API")
	}
}
