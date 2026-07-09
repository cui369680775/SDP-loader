package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadUserContextsJSONL(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "user_contexts.jsonl")
	content := `{"user":"sdp001","csv":{"username":"sdp001"},"control":{"token":"t1"}}` + "\n" +
		`{"user":"sdp002","csv":{"username":"sdp002"},"control":{"token":"t2"}}` + "\n"
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadUserContexts(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(contexts) != 2 {
		t.Fatalf("got %d contexts", len(contexts))
	}
	if contexts[1].Control["token"] != "t2" {
		t.Fatalf("second token mismatch: %+v", contexts[1])
	}
}

func TestLoadScenarioRejectsNoEnabledSteps(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "business.json")
	content := `{"interfaces":[{"id":"home","name":"Home","kind":"page","method":"GET","url":"http://127.0.0.1"}],"scenarios":[{"id":"s","name":"S","mode":"sequence","steps":[{"interface_id":"home","enabled":false}]}]}`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := loadScenarioFile(path)
	if err == nil {
		t.Fatal("expected validation error")
	}
	if !strings.Contains(err.Error(), "no enabled steps") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestLoadScenarioTreatsOmittedEnabledAsEnabled(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "business.json")
	content := `{"interfaces":[{"id":"home","name":"Home","kind":"page","method":"GET","url":"http://127.0.0.1"}],"scenarios":[{"id":"s","name":"S","mode":"sequence","steps":[{"interface_id":"home"}]}]}`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	file, err := loadScenarioFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(file.Scenarios[0].Steps) != 1 {
		t.Fatalf("expected one enabled step, got %d", len(file.Scenarios[0].Steps))
	}
}
