package main

import (
	"encoding/base64"
	"testing"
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
