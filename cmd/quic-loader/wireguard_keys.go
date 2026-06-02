package main

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"strings"
	"sync"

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

type wireGuardKeyManager struct {
	strategy        WireGuardKeyStrategy
	staticPublicKey string
	peerPublicKey   string
	mu              sync.Mutex
	perUser         map[wireGuardUserIdentity]wireGuardKeyPair
}

type wireGuardUserIdentity struct {
	Username string
	DevID    string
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

func newWireGuardKeyManager(strategy WireGuardKeyStrategy, staticPublicKey, peerPublicKey string) *wireGuardKeyManager {
	peer := strings.TrimSpace(peerPublicKey)
	if peer == "" {
		peer = defaultWireGuardPeerPublicKey
	}
	return &wireGuardKeyManager{
		strategy:        strategy,
		staticPublicKey: strings.TrimSpace(staticPublicKey),
		peerPublicKey:   peer,
		perUser:         map[wireGuardUserIdentity]wireGuardKeyPair{},
	}
}

func (m *wireGuardKeyManager) PeerPublicKey() string {
	if m == nil {
		return defaultWireGuardPeerPublicKey
	}
	return m.peerPublicKey
}

func (m *wireGuardKeyManager) Resolve(user User, workerPair *wireGuardKeyPair) (wireGuardKeyPair, error) {
	if m == nil {
		return wireGuardKeyPair{}, fmt.Errorf("wireguard key manager is not initialized")
	}
	switch m.strategy {
	case WireGuardKeyStrategyStatic:
		return wireGuardKeyPair{PublicKey: m.staticPublicKey}, nil
	case WireGuardKeyStrategyPerWorker:
		if workerPair == nil ||
			strings.TrimSpace(workerPair.PublicKey) == "" ||
			strings.TrimSpace(workerPair.PrivateKey) == "" {
			return wireGuardKeyPair{}, fmt.Errorf("wireguard per_worker strategy requires a worker key")
		}
		return *workerPair, nil
	case WireGuardKeyStrategyPerUser:
		key, ok := wireGuardUserKey(user)
		if !ok {
			return wireGuardKeyPair{}, fmt.Errorf("wireguard per_user strategy requires username or devId")
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		if pair, ok := m.perUser[key]; ok {
			return pair, nil
		}
		pair, err := generateWireGuardKeyPair()
		if err != nil {
			return wireGuardKeyPair{}, err
		}
		m.perUser[key] = pair
		return pair, nil
	default:
		return wireGuardKeyPair{}, fmt.Errorf("unknown wireguard key strategy: %s", m.strategy)
	}
}

func wireGuardUserKey(user User) (wireGuardUserIdentity, bool) {
	username := strings.TrimSpace(user.Username)
	devID := strings.TrimSpace(user.DevID)
	if username == "" && devID == "" {
		return wireGuardUserIdentity{}, false
	}
	return wireGuardUserIdentity{Username: username, DevID: devID}, true
}

func injectWireGuardContext(ctx map[string]string, pair wireGuardKeyPair, peerPublicKey string) {
	if ctx == nil {
		return
	}
	ctx["PublicKey"] = pair.PublicKey
	ctx["publicKey"] = pair.PublicKey
	ctx["wireguard_public_key"] = pair.PublicKey
	ctx["wg_public_key"] = pair.PublicKey
	ctx["public_key"] = pair.PublicKey
	ctx["wireguard_private_key"] = pair.PrivateKey
	ctx["wg_private_key"] = pair.PrivateKey
	ctx["private_key"] = pair.PrivateKey
	ctx["wireguard_peer_public_key"] = peerPublicKey
	ctx["wg_peer_public_key"] = peerPublicKey
	ctx["peer_public_key"] = peerPublicKey
}
