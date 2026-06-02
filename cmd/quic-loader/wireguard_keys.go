package main

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"strings"

	"golang.org/x/crypto/curve25519"
)

const defaultWireGuardPeerPublicKey = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg="

type WireGuardKeyStrategy string

const (
	WireGuardKeyStrategyStatic    WireGuardKeyStrategy = "static"
	WireGuardKeyStrategyPerUser   WireGuardKeyStrategy = "per_user"
	WireGuardKeyStrategyPerWorker WireGuardKeyStrategy = "per_worker"
)

type wireGuardKeyPair struct {
	PrivateKey string
	PublicKey  string
}

func normalizeWireGuardKeyStrategy(strategy string) WireGuardKeyStrategy {
	value := strings.TrimSpace(strategy)
	if value == "" {
		return WireGuardKeyStrategyStatic
	}
	return WireGuardKeyStrategy(value)
}

func validateWireGuardKeyStrategy(strategy WireGuardKeyStrategy) error {
	switch strategy {
	case WireGuardKeyStrategyStatic, WireGuardKeyStrategyPerUser, WireGuardKeyStrategyPerWorker:
		return nil
	default:
		return fmt.Errorf("unknown wireguard key strategy: %s", strategy)
	}
}

func generateWireGuardKeyPair() (wireGuardKeyPair, error) {
	var private [32]byte
	if _, err := rand.Read(private[:]); err != nil {
		return wireGuardKeyPair{}, err
	}
	private[0] &= 248
	private[31] &= 127
	private[31] |= 64

	public, err := curve25519.X25519(private[:], curve25519.Basepoint)
	if err != nil {
		return wireGuardKeyPair{}, err
	}
	return wireGuardKeyPair{
		PrivateKey: base64.StdEncoding.EncodeToString(private[:]),
		PublicKey:  base64.StdEncoding.EncodeToString(public),
	}, nil
}
