package main

import (
	"encoding/json"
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

func validStartRequest() StartRequest {
	return StartRequest{
		Host:        "127.0.0.1",
		Port:        60001,
		CSVContent:  "username,password\nu,p\n",
		Concurrency: 1,
	}
}
