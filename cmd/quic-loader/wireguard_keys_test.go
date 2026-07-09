package main

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGenerateWireGuardKeyPairProducesBase64Keys(t *testing.T) {
	pair, err := generateWireGuardKeyPair()
	if err != nil {
		t.Fatalf("generateWireGuardKeyPair() error = %v", err)
	}
	if pair.PrivateKey == "" {
		t.Fatal("private key is empty")
	}
	if pair.PublicKey == "" {
		t.Fatal("public key is empty")
	}
	privateBytes, err := base64.StdEncoding.DecodeString(pair.PrivateKey)
	if err != nil {
		t.Fatalf("private key is not base64: %v", err)
	}
	publicBytes, err := base64.StdEncoding.DecodeString(pair.PublicKey)
	if err != nil {
		t.Fatalf("public key is not base64: %v", err)
	}
	if len(privateBytes) != 32 {
		t.Fatalf("private key length = %d, want 32", len(privateBytes))
	}
	if len(publicBytes) != 32 {
		t.Fatalf("public key length = %d, want 32", len(publicBytes))
	}
	if pair.PrivateKey == pair.PublicKey {
		t.Fatal("private and public keys should differ")
	}
}

func TestValidateWireGuardKeyStrategy(t *testing.T) {
	for _, strategy := range []WireGuardKeyStrategy{
		WireGuardKeyStrategyStatic,
		WireGuardKeyStrategyPerUser,
		WireGuardKeyStrategyPerWorker,
	} {
		if err := validateWireGuardKeyStrategy(strategy); err != nil {
			t.Fatalf("validateWireGuardKeyStrategy(%q) error = %v", strategy, err)
		}
	}
	if err := validateWireGuardKeyStrategy("surprise"); err == nil {
		t.Fatal("validateWireGuardKeyStrategy accepted unknown strategy")
	}
}

func TestWireGuardKeyManagerStaticUsesConfiguredPublicKey(t *testing.T) {
	mgr := newWireGuardKeyManager(WireGuardKeyStrategyStatic, "static-public", defaultWireGuardPeerPublicKey)
	ctx := map[string]string{}
	pair, err := mgr.Resolve(User{Username: "alice", DevID: "dev-a"}, nil)
	if err != nil {
		t.Fatalf("Resolve() error = %v", err)
	}
	injectWireGuardContext(ctx, pair, mgr.PeerPublicKey())
	if ctx["PublicKey"] != "static-public" {
		t.Fatalf("PublicKey = %q, want static-public", ctx["PublicKey"])
	}
	if ctx["wireguard_private_key"] != "" {
		t.Fatalf("wireguard_private_key = %q, want empty", ctx["wireguard_private_key"])
	}
	if ctx["wireguard_peer_public_key"] != defaultWireGuardPeerPublicKey {
		t.Fatalf("peer key = %q", ctx["wireguard_peer_public_key"])
	}
}

func TestWireGuardKeyManagerPerUserReusesUserKey(t *testing.T) {
	mgr := newWireGuardKeyManager(WireGuardKeyStrategyPerUser, "static-public", defaultWireGuardPeerPublicKey)
	first, err := mgr.Resolve(User{Username: "alice", DevID: "dev-a"}, nil)
	if err != nil {
		t.Fatalf("first Resolve() error = %v", err)
	}
	second, err := mgr.Resolve(User{Username: "alice", DevID: "dev-a"}, nil)
	if err != nil {
		t.Fatalf("second Resolve() error = %v", err)
	}
	other, err := mgr.Resolve(User{Username: "alice", DevID: "dev-b"}, nil)
	if err != nil {
		t.Fatalf("other Resolve() error = %v", err)
	}
	if first.PublicKey != second.PublicKey {
		t.Fatal("same user/devId did not reuse public key")
	}
	if first.PublicKey == other.PublicKey {
		t.Fatal("different devId reused public key")
	}
}

func TestWireGuardKeyManagerPerWorkerUsesWorkerKey(t *testing.T) {
	mgr := newWireGuardKeyManager(WireGuardKeyStrategyPerWorker, "static-public", defaultWireGuardPeerPublicKey)
	workerPair, err := generateWireGuardKeyPair()
	if err != nil {
		t.Fatalf("generate worker key: %v", err)
	}
	resolved, err := mgr.Resolve(User{Username: "alice", DevID: "dev-a"}, &workerPair)
	if err != nil {
		t.Fatalf("Resolve() error = %v", err)
	}
	if resolved.PublicKey != workerPair.PublicKey {
		t.Fatalf("resolved public key = %q, want worker key", resolved.PublicKey)
	}
	if _, err := mgr.Resolve(User{Username: "alice", DevID: "dev-a"}, nil); err == nil {
		t.Fatal("per_worker without worker key should fail")
	}
}

func TestWireGuardKeyManagerPerWorkerRequiresCompleteWorkerKey(t *testing.T) {
	mgr := newWireGuardKeyManager(WireGuardKeyStrategyPerWorker, "static-public", defaultWireGuardPeerPublicKey)
	incomplete := wireGuardKeyPair{PublicKey: "public-only"}
	if _, err := mgr.Resolve(User{Username: "alice", DevID: "dev-a"}, &incomplete); err == nil {
		t.Fatal("per_worker accepted a worker key without a private key")
	}
}

func TestWireGuardKeyManagerPerUserRequiresUserIdentity(t *testing.T) {
	mgr := newWireGuardKeyManager(WireGuardKeyStrategyPerUser, "static-public", defaultWireGuardPeerPublicKey)
	if _, err := mgr.Resolve(User{}, nil); err == nil {
		t.Fatal("per_user accepted empty user identity")
	}
}

func TestWireGuardKeyManagerPerUserDoesNotCollideOnDelimiter(t *testing.T) {
	mgr := newWireGuardKeyManager(WireGuardKeyStrategyPerUser, "static-public", defaultWireGuardPeerPublicKey)
	first, err := mgr.Resolve(User{Username: "a|b", DevID: "c"}, nil)
	if err != nil {
		t.Fatalf("first Resolve() error = %v", err)
	}
	second, err := mgr.Resolve(User{Username: "a", DevID: "b|c"}, nil)
	if err != nil {
		t.Fatalf("second Resolve() error = %v", err)
	}
	if first.PublicKey == second.PublicKey {
		t.Fatal("distinct username/devId pairs collided and reused a key")
	}
}

func TestBuildTemplateVarsUsesContextPublicKeyOverConfigPublicKey(t *testing.T) {
	cfg := Config{Host: "host", Port: 60001, PublicKey: "static-public"}
	user := User{Username: "alice"}
	ctx := map[string]string{
		"PublicKey": "generated-public",
		"publicKey": "generated-public",
	}

	vars := buildTemplateVars(user, cfg, ctx)

	if vars["PublicKey"] != "generated-public" {
		t.Fatalf("PublicKey = %q, want generated-public", vars["PublicKey"])
	}
	if vars["publicKey"] != "generated-public" {
		t.Fatalf("publicKey = %q, want generated-public", vars["publicKey"])
	}
}

func TestExtractWireGuardContextIncludesGeneratedKeys(t *testing.T) {
	ctx := map[string]string{
		"wireguard_private_key":     "generated-private",
		"wireguard_public_key":      "generated-public",
		"wireguard_peer_public_key": "peer-public",
	}

	got := extractWireGuardContext(ctx)

	if got["private_key"] != "generated-private" {
		t.Fatalf("private_key = %q, want generated-private", got["private_key"])
	}
	if got["public_key"] != "generated-public" {
		t.Fatalf("public_key = %q, want generated-public", got["public_key"])
	}
	if got["peer_public_key"] != "peer-public" {
		t.Fatalf("peer_public_key = %q, want peer-public", got["peer_public_key"])
	}
}

func TestUserContextWriterPreservesAllWireGuardContexts(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "user_contexts.jsonl")
	writer, err := newUserContextWriter(path)
	if err != nil {
		t.Fatal(err)
	}
	user := User{Username: "test1", DevID: "dev-1"}
	ctx := map[string]string{
		"wireguard_private_key": "private-1",
		"wireguard_public_key":  "public-1",
		"wireguard_endpoint":    "192.168.91.249:60002",
		"wireguard_address":     "10.11.1.1",
		"wireguard_allowed_ips": "10.255.255.1/32",
	}
	if err := writer.Write(user, ctx); err != nil {
		t.Fatal(err)
	}
	if err := writer.Write(user, ctx); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected both contexts to be preserved, got %d: %s", len(lines), string(b))
	}
}

func TestPrecheckUsersKeepsDuplicateUsernamesWhenTheyAreDistinctRows(t *testing.T) {
	cfg := Config{
		Host:                "127.0.0.1",
		Port:                443,
		Timeout:             time.Second,
		PrecheckConcurrency: 1,
		PrecheckTarget:      2,
	}
	users := []User{
		{Username: "test1", DevID: "dev-1"},
		{Username: "test1", DevID: "dev-2"},
	}

	out, err := precheckUsers(cfg, users)
	if err == nil {
		t.Fatalf("expected precheck to fail against unreachable server, got output=%v", out)
	}
	if strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("precheck should not collapse duplicate usernames silently: %v", err)
	}
}

func TestValidateConfigRejectsUnknownWireGuardKeyStrategy(t *testing.T) {
	cfg := Config{
		Host:                   "host",
		Port:                   60001,
		Duration:               time.Second,
		Concurrency:            1,
		Timeout:                time.Second,
		Mode:                   ModeReuseConnection,
		Scenario:               ScenarioFull,
		PrecheckConcurrency:    1,
		WireGuardKeyStrategy:   "surprise",
		WireGuardPeerPublicKey: defaultWireGuardPeerPublicKey,
	}

	if err := validateConfig(cfg); err == nil {
		t.Fatal("validateConfig accepted unknown WireGuard key strategy")
	}
}
