package main

import (
	"path/filepath"
	"strings"
	"testing"
)

// TestLoadOrGenerateEnrollmentTokenPersistsAcrossRestarts guards the auto
// enrollment-token feature: an operator who never passes
// -agent-enrollment-token should still get a stable token across Manager
// restarts, so Agents that were told the token once don't get locked out
// the next time the Manager process restarts and regenerates a new value.
func TestLoadOrGenerateEnrollmentTokenPersistsAcrossRestarts(t *testing.T) {
	dir := t.TempDir()
	storePath := filepath.Join(dir, "agents.json")

	first, err := loadOrGenerateEnrollmentToken(storePath)
	if err != nil {
		t.Fatalf("first load: %v", err)
	}
	if strings.TrimSpace(first) == "" {
		t.Fatal("expected a non-empty generated token")
	}

	second, err := loadOrGenerateEnrollmentToken(storePath)
	if err != nil {
		t.Fatalf("second load: %v", err)
	}
	if second != first {
		t.Fatalf("expected persisted token to be reused, got %q want %q", second, first)
	}
}

// TestLoadOrGenerateEnrollmentTokenUniquePerStore ensures two independent
// Manager data directories don't collide on the same generated token by
// accident (e.g. copy-pasted deployments).
func TestLoadOrGenerateEnrollmentTokenUniquePerStore(t *testing.T) {
	dirA := t.TempDir()
	dirB := t.TempDir()

	tokenA, err := loadOrGenerateEnrollmentToken(filepath.Join(dirA, "agents.json"))
	if err != nil {
		t.Fatalf("dirA: %v", err)
	}
	tokenB, err := loadOrGenerateEnrollmentToken(filepath.Join(dirB, "agents.json"))
	if err != nil {
		t.Fatalf("dirB: %v", err)
	}
	if tokenA == tokenB {
		t.Fatalf("expected distinct tokens per store, got the same value %q", tokenA)
	}
}
