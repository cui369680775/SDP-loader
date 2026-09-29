package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"quic-loader/internal/license"
)

// The embedded public key is what Manager and Agent enforce; every test here
// assumes a build that actually carries one.
func embeddedKeyOrSkip(t *testing.T) {
	t.Helper()
	if _, err := license.EmbeddedPublicKey(); err != nil {
		t.Skipf("no embedded public key in this build: %v", err)
	}
}

func tempDir(t *testing.T) string {
	t.Helper()
	return t.TempDir()
}

func issueArgs(dir, name string, extra ...string) []string {
	args := []string{
		"-private", filepath.Join(dir, "foreign.key"),
		"-customer", "测试客户",
		"-not-before", "2026-01-01",
		"-until", "2026-12-31",
		"-out", filepath.Join(dir, name),
	}
	return append(args, extra...)
}

// A license signed with any key other than the compiled-in one is dead on
// arrival, so issue must fail loudly instead of writing an importable file.
func TestIssueRejectsForeignSigningKey(t *testing.T) {
	embeddedKeyOrSkip(t)
	dir := tempDir(t)
	foreign := filepath.Join(dir, "foreign.key")
	public, private := license.NewKeyPair()
	_ = public
	if err := license.WriteKeyPair(foreign, private); err != nil {
		t.Fatalf("write foreign key: %v", err)
	}

	out := filepath.Join(dir, "license.dat")
	err := runIssue(issueArgs(dir, "license.dat"))
	if err == nil {
		t.Fatal("expected issue to reject a key that does not match the embedded public key")
	}
	if !strings.Contains(err.Error(), "not accepted by this build") {
		t.Fatalf("expected key-mismatch wording, got: %v", err)
	}
	if _, statErr := os.Stat(out); !os.IsNotExist(statErr) {
		t.Fatalf("unverifiable license must not be left on disk: %v", statErr)
	}
}

// -skip-verify is the deliberate escape hatch for licenses aimed at a custom
// build; it must still write the file.
func TestIssueSkipVerifyKeepsForeignKeyLicense(t *testing.T) {
	embeddedKeyOrSkip(t)
	dir := tempDir(t)
	_, private := license.NewKeyPair()
	if err := license.WriteKeyPair(filepath.Join(dir, "foreign.key"), private); err != nil {
		t.Fatalf("write foreign key: %v", err)
	}

	out := filepath.Join(dir, "license.dat")
	if err := runIssue(issueArgs(dir, "license.dat", "-skip-verify")); err != nil {
		t.Fatalf("issue -skip-verify should succeed: %v", err)
	}
	if _, err := os.Stat(out); err != nil {
		t.Fatalf("expected license file: %v", err)
	}
}

// Rotating the compiled-in key without saying so would silently invalidate
// every license already in the field.
func TestKeygenRefusesSilentRotation(t *testing.T) {
	embeddedKeyOrSkip(t)
	dir := tempDir(t)
	private := filepath.Join(dir, "license-private.key")
	public := filepath.Join(dir, "license-public-key.txt")

	err := runKeygen([]string{"-private", private, "-public", public})
	if err == nil {
		t.Fatal("expected keygen to refuse rotating an already-compiled-in key")
	}
	if !strings.Contains(err.Error(), "-force") {
		t.Fatalf("expected the error to mention -force, got: %v", err)
	}
	if _, statErr := os.Stat(private); !os.IsNotExist(statErr) {
		t.Fatalf("refused keygen must not write a private key: %v", statErr)
	}

	if err := runKeygen([]string{"-private", private, "-public", public, "-force"}); err != nil {
		t.Fatalf("keygen -force should rotate: %v", err)
	}
	if _, err := os.Stat(private); err != nil {
		t.Fatalf("expected private key file: %v", err)
	}
}
