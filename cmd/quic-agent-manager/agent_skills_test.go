package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestBuiltinSkillsContainNoDeploymentRefsAndExposeDiagAction(t *testing.T) {
	alias := regexp.MustCompile(`\b(?:27|28|29|103|104)\b`)
	skills := append([]Skill{}, builtinSkills()...)
	skills = append(skills, defaultSkill())
	for _, skill := range skills {
		text := strings.Join([]string{
			skill.Title,
			skill.Description,
			skill.SystemHint,
			skill.OutputContract,
		}, "\n")
		if match := skillIPv4Pattern.FindString(text); match != "" {
			t.Fatalf("%s still contains deployment address %s", skill.Name, match)
		}
		if match := alias.FindString(text); match != "" {
			t.Fatalf("%s still contains deployment alias %s", skill.Name, match)
		}
	}
	for _, name := range []string{"general", "acceptance_probe", "anomaly_triage", "env_compare"} {
		skill := defaultSkill()
		if name != "general" {
			skill = NewSkillLibrary(t.TempDir()).Get(name)
		}
		found := false
		for _, tool := range skill.Tools {
			if normalizeToolName(tool) == "diag_action" {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("%s must expose diag_action so container diagnostics are callable", name)
		}
	}
}

func TestStoredSkillsAreSanitizedOnLoadAndDisk(t *testing.T) {
	workDir := t.TempDir()
	library := NewSkillLibrary(workDir)
	if err := os.MkdirAll(library.dir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(library.dir, "legacy.md")
	raw := "---\n" +
		"name: legacy\n" +
		"title: 查看 10.19.174.103\n" +
		"description: 对比 103/104/27 的历史结果\n" +
		"tools: agent_list,diag_action\n" +
		"---\n\n" +
		"只看 Agent 28 上 10.19.240.28 的容器。\n\n" +
		"## 输出\n" +
		"引用运行时地址。\n"
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}

	loaded := library.Get("legacy")
	loadedText := loaded.Title + loaded.Description + loaded.SystemHint + loaded.OutputContract
	if skillIPv4Pattern.MatchString(loadedText) {
		t.Fatalf("loaded skill still contains an IP address: %s", loadedText)
	}
	if regexp.MustCompile(`\b(?:27|28|29|103|104)\b`).MatchString(loadedText) {
		t.Fatalf("loaded skill still contains a deployment alias: %s", loadedText)
	}

	changed, err := library.SanitizeStoredSkills()
	if err != nil {
		t.Fatal(err)
	}
	if changed != 1 {
		t.Fatalf("changed files = %d, want 1", changed)
	}
	persisted, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if skillIPv4Pattern.MatchString(string(persisted)) ||
		regexp.MustCompile(`\b(?:27|28|29|103|104)\b`).MatchString(string(persisted)) {
		t.Fatalf("persisted skill still contains deployment data:\n%s", persisted)
	}
	if strings.Contains(string(persisted), "10.19.") {
		t.Fatalf("persisted skill still contains the original IP: %s", persisted)
	}
}
