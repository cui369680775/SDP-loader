package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newStoreServer(t *testing.T, storePath string) *Server {
	t.Helper()
	return &Server{agents: map[string]Agent{}, storePath: storePath}
}

func TestSaveStoreRoundtripLeavesNoTempFiles(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "agents.json")
	server := newStoreServer(t, store)
	server.agents["agt-1"] = Agent{ID: "agt-1", BaseURL: "reverse://agt-1", Host: "192.168.91.201", AuthToken: "tok-1"}
	server.saveStore()

	// Rename over an existing store must work (second save exercises the
	// replace path that production hits on every registration/heartbeat).
	server.agents["agt-1"] = Agent{ID: "agt-1", BaseURL: "reverse://agt-1", Host: "192.168.91.201", AuthToken: "tok-2"}
	server.agents["agt-2"] = Agent{ID: "agt-2", BaseURL: "reverse://agt-2", Host: "192.168.91.202", AuthToken: "tok-b"}
	server.saveStore()

	data, err := os.ReadFile(store)
	if err != nil {
		t.Fatalf("read store: %v", err)
	}
	var parsed map[string]Agent
	if err := json.Unmarshal(data, &parsed); err != nil {
		t.Fatalf("saved store must be valid JSON: %v", err)
	}
	if parsed["agt-1"].AuthToken != "tok-2" {
		t.Fatalf("agt-1 token = %q, want tok-2", parsed["agt-1"].AuthToken)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	for _, entry := range entries {
		if strings.Contains(entry.Name(), ".tmp-") {
			t.Errorf("temp file left behind: %s", entry.Name())
		}
	}

	loaded := newStoreServer(t, store)
	loaded.loadStore()
	if len(loaded.agents) != 2 || loaded.agents["agt-2"].AuthToken != "tok-b" {
		t.Fatalf("reloaded agents = %#v, want both records", loaded.agents)
	}
}

func TestLoadStoreQuarantinesCorruptFile(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "agents.json")
	// The production failure shape: a complete document followed by a stale
	// tail from an older, longer write that was not truncated.
	corrupt := `{"agt-1":{"id":"agt-1","base_url":"reverse://agt-1"}}` + `on_id": "session-stale"` + "\n"
	if err := os.WriteFile(store, []byte(corrupt), 0o644); err != nil {
		t.Fatalf("write corrupt store: %v", err)
	}

	server := newStoreServer(t, store)
	server.loadStore()

	if len(server.agents) != 0 {
		t.Fatalf("corrupt store must not leave partial agents, got %d", len(server.agents))
	}
	if _, err := os.Stat(store); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("corrupt store should be renamed away, stat err = %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	var quarantined []string
	for _, entry := range entries {
		if strings.Contains(entry.Name(), "agents.json.corrupt-") {
			quarantined = append(quarantined, entry.Name())
		}
	}
	if len(quarantined) != 1 {
		t.Fatalf("want exactly one quarantine file, got %v", quarantined)
	}

	// The quarantined bytes must stay recoverable, and a later save must start
	// from a clean path.
	original, err := os.ReadFile(filepath.Join(dir, quarantined[0]))
	if err != nil || !strings.HasPrefix(string(original), `{"agt-1"`) {
		t.Fatalf("quarantined bytes unreadable or altered: %v", err)
	}
	server.saveStore()
	if data, err := os.ReadFile(store); err != nil {
		t.Fatalf("store missing after save: %v", err)
	} else if err := json.Unmarshal(data, &map[string]Agent{}); err != nil {
		t.Fatalf("post-quarantine save must be valid JSON: %v", err)
	}
}

func TestLoadStoreMissingFileIsColdStart(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "agents.json")

	server := newStoreServer(t, store)
	server.loadStore()

	if len(server.agents) != 0 {
		t.Fatalf("cold start agents = %#v, want none", server.agents)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("cold start must not create files, got %v", entries)
	}
}

func TestReadHistoryRecordsQuarantinesCorruptFile(t *testing.T) {
	dir := t.TempDir()
	historyPath := filepath.Join(dir, "run-history.json")
	if err := os.WriteFile(historyPath, []byte(`[{"id":"run-1"}]`+"\n"+`garbage`), 0o644); err != nil {
		t.Fatalf("write corrupt history: %v", err)
	}

	server := &Server{historyPath: historyPath}
	if got := server.readHistoryRecords(); len(got) != 0 {
		t.Fatalf("corrupt history records = %#v, want none", got)
	}
	if _, err := os.Stat(historyPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("corrupt history should be renamed away, stat err = %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	found := false
	for _, entry := range entries {
		if strings.Contains(entry.Name(), "run-history.json.corrupt-") {
			found = true
		}
	}
	if !found {
		t.Fatalf("quarantine file missing, entries = %v", entries)
	}

	// Recovery path: after quarantine a fresh history save starts clean.
	if err := server.writeHistoryRecords([]map[string]any{{"id": "run-2"}}); err != nil {
		t.Fatalf("write after quarantine: %v", err)
	}
	if data, err := os.ReadFile(historyPath); err != nil || !strings.Contains(string(data), "run-2") {
		t.Fatalf("history not rewritten after quarantine: %v %s", err, data)
	}
}
