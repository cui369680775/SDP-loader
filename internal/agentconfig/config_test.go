package agentconfig

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestEnsureIdentityPersistsStableID(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.yaml")
	cfg := Default()
	if err := EnsureIdentity(path, &cfg); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(cfg.AgentID, "agt-") {
		t.Fatalf("unexpected Agent ID %q", cfg.AgentID)
	}
	loaded, found, err := Load(path)
	if err != nil || !found {
		t.Fatalf("load persisted config: found=%v err=%v", found, err)
	}
	if loaded.AgentID != cfg.AgentID {
		t.Fatalf("persisted Agent ID = %q, want %q", loaded.AgentID, cfg.AgentID)
	}
}

func TestSaveIsPrivateAndNormalizesManagerURL(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.yaml")
	cfg := Default()
	cfg.AgentID = "agt-test"
	cfg.Manager.Transport = TransportReverse
	cfg.Manager.URLs = []string{"manager.example.com/", "manager.example.com"}
	if err := Save(path, cfg); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("config permissions are too broad: %o", info.Mode().Perm())
	}
	loaded, _, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded.Manager.URLs) != 1 || loaded.Manager.URLs[0] != "https://manager.example.com" {
		t.Fatalf("unexpected normalized URLs: %#v", loaded.Manager.URLs)
	}
}

func TestReverseTransportRequiresManager(t *testing.T) {
	cfg := Default()
	cfg.Manager.Transport = TransportReverse
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected reverse transport without manager URL to fail")
	}
}
