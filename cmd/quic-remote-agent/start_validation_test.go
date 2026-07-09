package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidateStartDefaultsWireGuardKeyStrategy(t *testing.T) {
	req := validStartRequest()
	req.WireGuardEndpoint = " 192.0.2.10:60002 "
	if err := validateStart(&req); err != nil {
		t.Fatal(err)
	}

	if req.WireGuardKeyStrategy != "static" {
		t.Fatalf("WireGuardKeyStrategy = %q", req.WireGuardKeyStrategy)
	}
	if req.WireGuardPeerPublicKey != defaultWireGuardPeerPublicKey {
		t.Fatalf("WireGuardPeerPublicKey = %q", req.WireGuardPeerPublicKey)
	}
	if req.WireGuardEndpoint != "192.0.2.10:60002" {
		t.Fatalf("WireGuardEndpoint = %q", req.WireGuardEndpoint)
	}
}

func TestValidateStartRejectsUnknownWireGuardKeyStrategy(t *testing.T) {
	req := validStartRequest()
	body := []byte(`{"wireguard_key_strategy":"random"}`)
	if err := json.Unmarshal(body, &req); err != nil {
		t.Fatal(err)
	}

	err := validateStart(&req)
	if err == nil {
		t.Fatal("expected unknown wireguard key strategy to be rejected")
	}
	if !strings.Contains(err.Error(), "wireguard_key_strategy") {
		t.Fatalf("error = %v", err)
	}
}

func TestReadCSVPathForJobFindsSampleRelativeToWorkDirParent(t *testing.T) {
	root := t.TempDir()
	samplesDir := filepath.Join(root, "samples")
	workDir := filepath.Join(root, "result", "remote-jobs")
	if err := os.MkdirAll(samplesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		t.Fatal(err)
	}
	csvPath := filepath.Join(samplesDir, "users_base_info.csv")
	if err := os.WriteFile(csvPath, []byte("username\nalice\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	content, resolved, err := readCSVPathForJob(filepath.Join("samples", "users_base_info.csv"), workDir)
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != "username\nalice\n" {
		t.Fatalf("content = %q", content)
	}
	if filepath.Clean(resolved) != filepath.Clean(csvPath) {
		t.Fatalf("resolved = %q, want %q", resolved, csvPath)
	}
}

func TestReadCSVPathForJobFindsWindowsStyleSampleRelativeToWorkDirParent(t *testing.T) {
	root := t.TempDir()
	samplesDir := filepath.Join(root, "samples")
	workDir := filepath.Join(root, "result", "remote-jobs")
	if err := os.MkdirAll(samplesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		t.Fatal(err)
	}
	csvPath := filepath.Join(samplesDir, "users_base_info.csv")
	if err := os.WriteFile(csvPath, []byte("username\nalice\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	content, resolved, err := readCSVPathForJob(`.\samples\users_base_info.csv`, workDir)
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != "username\nalice\n" {
		t.Fatalf("content = %q", content)
	}
	if filepath.Clean(resolved) != filepath.Clean(csvPath) {
		t.Fatalf("resolved = %q, want %q", resolved, csvPath)
	}
}

func TestNormalizeIncomingCSVPathAcceptsWindowsStyleRelativePath(t *testing.T) {
	got := normalizeIncomingCSVPath(`.\samples\users_base_info.csv`)
	want := filepath.Join("samples", "users_base_info.csv")
	if got != want {
		t.Fatalf("normalizeIncomingCSVPath = %q, want %q", got, want)
	}
}

func validStartRequest() StartRequest {
	return StartRequest{
		Host:        "127.0.0.1",
		Port:        60001,
		CSVContent:  "username,password\nu,p\n",
		Concurrency: 1,
	}
}
