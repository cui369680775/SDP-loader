# WireGuard Client Key Strategy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add selectable WireGuard client key strategies so `accessPolicy` can upload either the existing static public key, one generated key per CSV user/device, or one generated key per concurrent worker.

**Architecture:** Keep key generation in `cmd/quic-loader` because accessPolicy rendering already happens there. A small `wireguard_keys.go` unit owns X25519 key generation, strategy validation, per-user caching, and context injection; `main.go` only wires strategy state into `runScenario`. Remote Agent and GUI changes only pass the new strategy fields through existing JSON/CLI paths.

**Tech Stack:** Go 1.22, `golang.org/x/crypto/curve25519`, React/TypeScript, existing Tauri/Agent HTTP APIs.

---

## File Structure

- Create `cmd/quic-loader/wireguard_keys.go`  
  Owns constants, strategy enum, key pair generation, key manager, and context injection.
- Create `cmd/quic-loader/wireguard_keys_test.go`  
  Tests key generation, strategy validation, `static`, `per_user`, and `per_worker` behavior.
- Modify `cmd/quic-loader/main.go`  
  Adds config fields and flags, scenario-file fields, summary fields, template vars, `runLoad` worker lifecycle, and `runScenario` context injection.
- Modify `cmd/quic-loader/main_test.go` if it already exists; otherwise keep related tests in `wireguard_keys_test.go`.
- Modify `cmd/quic-remote-agent/main.go`  
  Adds request fields and appends CLI flags when starting `quic-loader`.
- Modify `gui-modern/src/types.ts`  
  Adds frontend run config fields.
- Modify `gui-modern/src/defaults_jmx.ts`  
  Sets default strategy to `static` and peer key to the fixed server public key.
- Modify `gui-modern/src/scenarioBuilder.ts`  
  Writes strategy fields into generated scenario JSON for local/remote control and composite runs.
- Modify `gui-modern/src/AppShellJmxV5.tsx` only if existing run settings UI has a suitable compact spot for a selector; otherwise leave UI exposure for the next pass and rely on scenario JSON/backend support.

## Task 1: Add WireGuard Key Generation Unit

**Files:**
- Create: `cmd/quic-loader/wireguard_keys.go`
- Create: `cmd/quic-loader/wireguard_keys_test.go`

- [ ] **Step 1: Write failing tests for key generation and validation**

Create `cmd/quic-loader/wireguard_keys_test.go`:

```go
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
```

- [ ] **Step 2: Run tests and verify they fail**

Run:

```powershell
rtk go test ./cmd/quic-loader -run "TestGenerateWireGuardKeyPairProducesBase64Keys|TestValidateWireGuardKeyStrategy" -count=1
```

Expected: FAIL because `generateWireGuardKeyPair`, `WireGuardKeyStrategy`, and strategy constants are undefined.

- [ ] **Step 3: Implement the minimal key generation unit**

Create `cmd/quic-loader/wireguard_keys.go`:

```go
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
```

- [ ] **Step 4: Run tests and verify they pass**

Run:

```powershell
rtk go test ./cmd/quic-loader -run "TestGenerateWireGuardKeyPairProducesBase64Keys|TestValidateWireGuardKeyStrategy" -count=1
```

Expected: PASS.

- [ ] **Step 5: Commit**

Run:

```powershell
rtk git add cmd/quic-loader/wireguard_keys.go cmd/quic-loader/wireguard_keys_test.go
rtk git commit -m "feat: add wireguard key generation"
```

Expected: commit succeeds.

## Task 2: Add Strategy-Aware Key Selection and Context Injection

**Files:**
- Modify: `cmd/quic-loader/wireguard_keys.go`
- Modify: `cmd/quic-loader/wireguard_keys_test.go`

- [ ] **Step 1: Add failing tests for static, per-user, and per-worker key selection**

Append to `cmd/quic-loader/wireguard_keys_test.go`:

```go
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

func TestWireGuardKeyManagerPerUserRequiresUserIdentity(t *testing.T) {
	mgr := newWireGuardKeyManager(WireGuardKeyStrategyPerUser, "static-public", defaultWireGuardPeerPublicKey)
	if _, err := mgr.Resolve(User{}, nil); err == nil {
		t.Fatal("per_user accepted empty user identity")
	}
}
```

- [ ] **Step 2: Run tests and verify they fail**

Run:

```powershell
rtk go test ./cmd/quic-loader -run "TestWireGuardKeyManager" -count=1
```

Expected: FAIL because `newWireGuardKeyManager`, `Resolve`, `PeerPublicKey`, and `injectWireGuardContext` are undefined.

- [ ] **Step 3: Implement key manager and context injection**

Append to `cmd/quic-loader/wireguard_keys.go`:

```go
type wireGuardKeyManager struct {
	strategy        WireGuardKeyStrategy
	staticPublicKey string
	peerPublicKey   string
	mu              sync.Mutex
	perUser         map[string]wireGuardKeyPair
}
```

Update imports in `wireguard_keys.go` to include `sync`.

Append the implementation:

```go
func newWireGuardKeyManager(strategy WireGuardKeyStrategy, staticPublicKey, peerPublicKey string) *wireGuardKeyManager {
	peer := strings.TrimSpace(peerPublicKey)
	if peer == "" {
		peer = defaultWireGuardPeerPublicKey
	}
	return &wireGuardKeyManager{
		strategy:        strategy,
		staticPublicKey: strings.TrimSpace(staticPublicKey),
		peerPublicKey:   peer,
		perUser:         map[string]wireGuardKeyPair{},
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
		if workerPair == nil || strings.TrimSpace(workerPair.PublicKey) == "" {
			return wireGuardKeyPair{}, fmt.Errorf("wireguard per_worker strategy requires a worker key")
		}
		return *workerPair, nil
	case WireGuardKeyStrategyPerUser:
		key := wireGuardUserKey(user)
		if key == "" {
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

func wireGuardUserKey(user User) string {
	username := strings.TrimSpace(user.Username)
	devID := strings.TrimSpace(user.DevID)
	if username == "" && devID == "" {
		return ""
	}
	if devID == "" {
		return username
	}
	if username == "" {
		return devID
	}
	return username + "|" + devID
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
```

- [ ] **Step 4: Run tests and verify they pass**

Run:

```powershell
rtk go test ./cmd/quic-loader -run "TestWireGuardKey" -count=1
```

Expected: PASS.

- [ ] **Step 5: Commit**

Run:

```powershell
rtk git add cmd/quic-loader/wireguard_keys.go cmd/quic-loader/wireguard_keys_test.go
rtk git commit -m "feat: add wireguard key strategy manager"
```

Expected: commit succeeds.

## Task 3: Wire Strategy Into `quic-loader` Config and Template Rendering

**Files:**
- Modify: `cmd/quic-loader/main.go`
- Modify: `cmd/quic-loader/wireguard_keys_test.go`

- [ ] **Step 1: Add failing tests for template vars and context extraction**

Append to `cmd/quic-loader/wireguard_keys_test.go`:

```go
func TestBuildTemplateVarsUsesContextPublicKeyOverConfigPublicKey(t *testing.T) {
	vars := buildTemplateVars(
		User{Username: "alice"},
		Config{PublicKey: "static-public", WireGuardPeerPublicKey: defaultWireGuardPeerPublicKey},
		map[string]string{
			"PublicKey":             "dynamic-public",
			"wireguard_private_key": "dynamic-private",
			"wireguard_peer_public_key": defaultWireGuardPeerPublicKey,
		},
	)
	if vars["PublicKey"] != "dynamic-public" {
		t.Fatalf("PublicKey = %v, want dynamic-public", vars["PublicKey"])
	}
	if vars["publicKey"] != "dynamic-public" {
		t.Fatalf("publicKey = %v, want dynamic-public", vars["publicKey"])
	}
	if vars["wireguard_private_key"] != "dynamic-private" {
		t.Fatalf("wireguard_private_key = %v, want dynamic-private", vars["wireguard_private_key"])
	}
}

func TestExtractWireGuardContextIncludesGeneratedKeys(t *testing.T) {
	ctx := map[string]string{
		"wireguard_private_key":     "private",
		"wireguard_public_key":      "public",
		"wireguard_peer_public_key": "peer",
	}
	got := extractWireGuardContext(ctx)
	if got["private_key"] != "private" {
		t.Fatalf("private_key = %q", got["private_key"])
	}
	if got["public_key"] != "public" {
		t.Fatalf("public_key = %q", got["public_key"])
	}
	if got["peer_public_key"] != "peer" {
		t.Fatalf("peer_public_key = %q", got["peer_public_key"])
	}
}
```

- [ ] **Step 2: Run tests and verify they fail**

Run:

```powershell
rtk go test ./cmd/quic-loader -run "TestBuildTemplateVarsUsesContextPublicKeyOverConfigPublicKey|TestExtractWireGuardContextIncludesGeneratedKeys" -count=1
```

Expected: FAIL because `Config` does not yet have `WireGuardPeerPublicKey`, `buildTemplateVars` still lets `cfg.PublicKey` win for `publicKey`, or context extraction may not include generated keys consistently.

- [ ] **Step 3: Add config fields and scenario JSON fields**

Modify `cmd/quic-loader/main.go`:

```go
type Config struct {
	Host      string
	Port      int
	PublicKey string
	Username  string

	WireGuardKeyStrategy   WireGuardKeyStrategy
	WireGuardPeerPublicKey string
```

In `ScenarioFileConfig`, add:

```go
	WireGuardKeyStrategy   string `json:"wireguardKeyStrategy"`
	WireGuardPeerPublicKey string `json:"wireguardPeerPublicKey"`
```

In `ConfigView`, add:

```go
	WireGuardKeyStrategy   string `json:"wireguard_key_strategy"`
	WireGuardPeerPublicKey string `json:"wireguard_peer_public_key"`
```

- [ ] **Step 4: Add CLI flags and scenario-file merge**

In `parseConfig()`, add flags near `publicKey`:

```go
	wireGuardKeyStrategy := flag.String("wireguard-key-strategy", string(WireGuardKeyStrategyStatic), "wireguard key strategy: static, per_user, or per_worker")
	wireGuardPeerPublicKey := flag.String("wireguard-peer-public-key", defaultWireGuardPeerPublicKey, "fixed SDP server WireGuard public key")
```

Set fields in `cfg := Config{...}`:

```go
		WireGuardKeyStrategy:   normalizeWireGuardKeyStrategy(*wireGuardKeyStrategy),
		WireGuardPeerPublicKey: strings.TrimSpace(*wireGuardPeerPublicKey),
```

In `mergeScenarioFile`, add:

```go
	if strings.TrimSpace(sf.WireGuardKeyStrategy) != "" {
		cfg.WireGuardKeyStrategy = normalizeWireGuardKeyStrategy(sf.WireGuardKeyStrategy)
	}
	if strings.TrimSpace(sf.WireGuardPeerPublicKey) != "" {
		cfg.WireGuardPeerPublicKey = strings.TrimSpace(sf.WireGuardPeerPublicKey)
	}
```

- [ ] **Step 5: Validate strategy before running**

In `main()` after config loading and before running precheck/load, add:

```go
	if err := validateWireGuardKeyStrategy(cfg.WireGuardKeyStrategy); err != nil {
		fmt.Fprintf(os.Stderr, "invalid config: %v\n", err)
		os.Exit(2)
	}
	if strings.TrimSpace(cfg.WireGuardPeerPublicKey) == "" {
		cfg.WireGuardPeerPublicKey = defaultWireGuardPeerPublicKey
	}
```

If `main()` already has a validation block, put the same logic there instead of creating a separate block.

- [ ] **Step 6: Make template vars context-aware for public key aliases**

In `buildTemplateVars`, after the `vars := map[string]any{...}` literal and before the `for k, v := range ctx`, add:

```go
	if v := strings.TrimSpace(ctx["PublicKey"]); v != "" {
		vars["PublicKey"] = v
		vars["publicKey"] = v
	}
	if v := strings.TrimSpace(ctx["wireguard_public_key"]); v != "" {
		vars["wireguard_public_key"] = v
	}
	if v := strings.TrimSpace(ctx["wireguard_private_key"]); v != "" {
		vars["wireguard_private_key"] = v
	}
	if v := strings.TrimSpace(ctx["wireguard_peer_public_key"]); v != "" {
		vars["wireguard_peer_public_key"] = v
	}
```

Keep the existing `for k, v := range ctx` loop after these assignments so all aliases remain available.

- [ ] **Step 7: Include strategy in summary config**

In `buildSummary` where `ConfigView` is created, add:

```go
			WireGuardKeyStrategy:   string(cfg.WireGuardKeyStrategy),
			WireGuardPeerPublicKey: cfg.WireGuardPeerPublicKey,
```

- [ ] **Step 8: Run focused tests**

Run:

```powershell
rtk go test ./cmd/quic-loader -run "TestBuildTemplateVarsUsesContextPublicKeyOverConfigPublicKey|TestExtractWireGuardContextIncludesGeneratedKeys|TestWireGuardKey" -count=1
```

Expected: PASS.

- [ ] **Step 9: Commit**

Run:

```powershell
rtk git add cmd/quic-loader/main.go cmd/quic-loader/wireguard_keys_test.go
rtk git commit -m "feat: configure wireguard key strategy"
```

Expected: commit succeeds.

## Task 4: Apply Dynamic Keys During Load Execution

**Files:**
- Modify: `cmd/quic-loader/main.go`
- Modify: `cmd/quic-loader/wireguard_keys_test.go`

- [ ] **Step 1: Add a focused test for accessPolicy body rendering with injected key**

Append to `cmd/quic-loader/wireguard_keys_test.go`:

```go
func TestAccessPolicyTemplateUsesInjectedWireGuardPublicKey(t *testing.T) {
	step := scenarioStep{
		name:   "accessPolicy",
		method: http.MethodPost,
		path:   "/controller/strategy/accessPolicy",
		body: func(user User, cfg Config, ctx map[string]string) any {
			template := map[string]any{
				"extData": map[string]any{
					"token":  "${token}",
					"pubkey": "${PublicKey}",
				},
			}
			return renderTemplateAny(template, buildTemplateVars(user, cfg, ctx))
		},
	}
	ctx := map[string]string{
		"token":     "token-1",
		"PublicKey": "dynamic-public",
	}
	body := step.body(User{Username: "alice"}, Config{PublicKey: "static-public"}, ctx)
	root := body.(map[string]any)
	ext := root["extData"].(map[string]any)
	if ext["pubkey"] != "dynamic-public" {
		t.Fatalf("pubkey = %v, want dynamic-public", ext["pubkey"])
	}
}
```

Also add `net/http` to the test imports.

- [ ] **Step 2: Run test and verify it passes or identifies current gap**

Run:

```powershell
rtk go test ./cmd/quic-loader -run TestAccessPolicyTemplateUsesInjectedWireGuardPublicKey -count=1
```

Expected after Task 3: PASS. If it fails, adjust `buildTemplateVars` before continuing.

- [ ] **Step 3: Change `runScenario` signature**

Modify `cmd/quic-loader/main.go`:

```go
func runScenario(
	cfg Config,
	user User,
	client *http.Client,
	steps []scenarioStep,
	accessPolicyLimiter <-chan time.Time,
	metricsCh chan<- StepMetric,
	debugOnce bool,
	keyManager *wireGuardKeyManager,
	workerPair *wireGuardKeyPair,
) (bool, map[string]string) {
```

At the start of `runScenario`, after `ctx := map[string]string{...}`, add:

```go
	if keyManager != nil {
		pair, err := keyManager.Resolve(user, workerPair)
		if err != nil {
			if debugOnce {
				fmt.Printf("[debug] wireguard key resolve failed user=%s err=%s\n", user.Username, err.Error())
			}
			return false, ctx
		}
		injectWireGuardContext(ctx, pair, keyManager.PeerPublicKey())
	}
```

- [ ] **Step 4: Update all `runScenario` call sites**

In `runLoad`, create a manager after `contextWriter` is opened:

```go
	keyManager := newWireGuardKeyManager(cfg.WireGuardKeyStrategy, cfg.PublicKey, cfg.WireGuardPeerPublicKey)
```

For fixed iterations, create one worker key before the loop:

```go
	var iterationWorkerPair *wireGuardKeyPair
	if cfg.WireGuardKeyStrategy == WireGuardKeyStrategyPerWorker {
		pair, err := generateWireGuardKeyPair()
		if err != nil {
			fmt.Fprintf(os.Stderr, "generate wireguard worker key failed: %v\n", err)
			return nil
		}
		iterationWorkerPair = &pair
	}
```

Update fixed-iteration call:

```go
	ok, ctx := runScenario(cfg, user, client, steps, nil, metricsCh, true, keyManager, iterationWorkerPair)
```

Inside each phase worker goroutine, create one key before the worker loop:

```go
				var workerPair *wireGuardKeyPair
				if cfg.WireGuardKeyStrategy == WireGuardKeyStrategyPerWorker {
					pair, err := generateWireGuardKeyPair()
					if err != nil {
						fmt.Fprintf(os.Stderr, "generate wireguard worker key failed: %v\n", err)
						return
					}
					workerPair = &pair
				}
```

Update phase call:

```go
					ok, ctx := runScenario(cfg, user, client, phaseSteps, accessPolicyLimiter, metricsCh, false, keyManager, workerPair)
```

If any debug helper calls `runScenario`, pass `keyManager` and `nil` unless it explicitly represents a worker.

- [ ] **Step 5: Run Go tests**

Run:

```powershell
rtk go test ./...
```

Expected: PASS.

- [ ] **Step 6: Commit**

Run:

```powershell
rtk git add cmd/quic-loader/main.go cmd/quic-loader/wireguard_keys_test.go
rtk git commit -m "feat: inject wireguard keys during control runs"
```

Expected: commit succeeds.

## Task 5: Pass Strategy Through Remote Agent

**Files:**
- Modify: `cmd/quic-remote-agent/main.go`

- [ ] **Step 1: Add request fields**

In `StartRequest`, add after `PublicKey`:

```go
	WireGuardKeyStrategy   string `json:"wireguard_key_strategy"`
	WireGuardPeerPublicKey string `json:"wireguard_peer_public_key"`
```

- [ ] **Step 2: Append CLI args when starting `quic-loader`**

In `handleRunStart`, after `"-public-key", req.PublicKey,` add:

```go
		"-wireguard-key-strategy", strings.TrimSpace(req.WireGuardKeyStrategy),
		"-wireguard-peer-public-key", strings.TrimSpace(req.WireGuardPeerPublicKey),
```

Then guard empty values before command creation so CLI receives defaults cleanly:

```go
	if strings.TrimSpace(req.WireGuardKeyStrategy) == "" {
		req.WireGuardKeyStrategy = string(WireGuardKeyStrategyStatic)
	}
	if strings.TrimSpace(req.WireGuardPeerPublicKey) == "" {
		req.WireGuardPeerPublicKey = defaultWireGuardPeerPublicKey
	}
```

If `cmd/quic-remote-agent` cannot reference constants from `cmd/quic-loader`, define local string defaults near the top:

```go
const (
	defaultWireGuardKeyStrategy   = "static"
	defaultWireGuardPeerPublicKey = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg="
)
```

Use those local constants in Agent code.

- [ ] **Step 3: Run Go tests**

Run:

```powershell
rtk go test ./...
```

Expected: PASS.

- [ ] **Step 4: Commit**

Run:

```powershell
rtk git add cmd/quic-remote-agent/main.go
rtk git commit -m "feat: pass wireguard key strategy to remote runs"
```

Expected: commit succeeds.

## Task 6: Pass Strategy Through Frontend Scenario JSON

**Files:**
- Modify: `gui-modern/src/types.ts`
- Modify: `gui-modern/src/defaults_jmx.ts`
- Modify: `gui-modern/src/scenarioBuilder.ts`

- [ ] **Step 1: Add TypeScript fields**

In `RunConfig` in `gui-modern/src/types.ts`, add after `publicKey`:

```ts
  wireguardKeyStrategy: "static" | "per_user" | "per_worker";
  wireguardPeerPublicKey: string;
```

- [ ] **Step 2: Add defaults**

In `gui-modern/src/defaults_jmx.ts`, inside `run`, add after `publicKey`:

```ts
    wireguardKeyStrategy: "static",
    wireguardPeerPublicKey: "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=",
```

If `defaults.ts` or `defaults_clean.ts` define `run` objects used by older app shells, add the same fields there too so TypeScript remains consistent.

- [ ] **Step 3: Emit scenario JSON fields**

In `buildScenarioContent`, add to `payload` after `publicKey`:

```ts
    wireguardKeyStrategy: model.run.wireguardKeyStrategy,
    wireguardPeerPublicKey: model.run.wireguardPeerPublicKey,
```

In `buildCompositeScenarioContent`, add the same fields after `publicKey`.

In `buildDebugScenarioContent`, add these top-level fields:

```ts
    publicKey: model.run.publicKey,
    wireguardKeyStrategy: model.run.wireguardKeyStrategy,
    wireguardPeerPublicKey: model.run.wireguardPeerPublicKey,
```

- [ ] **Step 4: Pass remote request fields**

Search in `gui-modern/src/AppShellJmxV5.tsx` for remote run request objects containing `public_key`. Add:

```ts
        wireguard_key_strategy: model.run.wireguardKeyStrategy,
        wireguard_peer_public_key: model.run.wireguardPeerPublicKey,
```

Apply this to local/remote control start and composite control start request payloads that call `/api/run/start` through manager or Agent.

- [ ] **Step 5: Run frontend typecheck**

Run:

```powershell
rtk npm run typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit**

Run:

```powershell
rtk git add gui-modern/src/types.ts gui-modern/src/defaults.ts gui-modern/src/defaults_clean.ts gui-modern/src/defaults_jmx.ts gui-modern/src/scenarioBuilder.ts gui-modern/src/AppShellJmxV5.tsx
rtk git commit -m "feat: expose wireguard key strategy in run config"
```

Expected: commit succeeds. If `defaults.ts`, `defaults_clean.ts`, or `AppShellJmxV5.tsx` did not need changes, omit them from `git add`.

## Task 7: Add Optional Compact UI Control

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [ ] **Step 1: Locate run parameter panel**

Run:

```powershell
rtk rg -n "publicKey|公钥|AccessPolicy|执行参数|运行参数" gui-modern/src/AppShellJmxV5.tsx
```

Expected: identify the existing form area where `model.run.publicKey` and AccessPolicy settings are edited.

- [ ] **Step 2: Add compact selector near public key**

In the same panel, add a `Select` using existing Ant Design imports. If `Select` is not imported, add it to the existing `antd` import list.

```tsx
<Select
  style={{ width: 220 }}
  value={model.run.wireguardKeyStrategy}
  options={[
    { label: "静态公钥", value: "static" },
    { label: "按用户/devId生成", value: "per_user" },
    { label: "按并发worker生成", value: "per_worker" }
  ]}
  onChange={(value) => patchModel({ ...model, run: { ...model.run, wireguardKeyStrategy: value } })}>
</Select>
```

Add a peer public key input if there is already a compact row for advanced fields:

```tsx
<Input
  addonBefore="服务端WG公钥"
  value={model.run.wireguardPeerPublicKey}
  onChange={(e) => patchModel({ ...model, run: { ...model.run, wireguardPeerPublicKey: e.target.value } })}
/>
```

If the panel is already too crowded, add only the selector and leave the peer key default from `defaults_jmx.ts`.

- [ ] **Step 3: Run frontend typecheck**

Run:

```powershell
rtk npm run typecheck
```

Expected: PASS.

- [ ] **Step 4: Commit**

Run:

```powershell
rtk git add gui-modern/src/AppShellJmxV5.tsx
rtk git commit -m "feat: add wireguard key strategy selector"
```

Expected: commit succeeds. If the UI is intentionally deferred because the layout is crowded, skip this commit and note that backend/scenario JSON support is complete.

## Task 8: End-to-End Verification

**Files:**
- No source edits expected.

- [ ] **Step 1: Run full Go tests**

Run:

```powershell
rtk go test ./...
```

Expected: PASS.

- [ ] **Step 2: Run frontend typecheck**

Run:

```powershell
rtk npm run typecheck
```

Expected: PASS.

- [ ] **Step 3: Build backend binaries if needed for manual smoke**

Run:

```powershell
rtk go build ./cmd/quic-loader
rtk go build ./cmd/quic-remote-agent
```

Expected: both commands exit 0.

- [ ] **Step 4: Manual scenario JSON inspection**

Run:

```powershell
rtk rg -n "wireguardKeyStrategy|wireguardPeerPublicKey|wireguard_key_strategy|wireguard_peer_public_key" cmd gui-modern/src docs/superpowers/specs/2026-06-02-wireguard-client-key-strategy-design.md
```

Expected: matches in `cmd/quic-loader`, `cmd/quic-remote-agent`, `gui-modern/src/types.ts`, `gui-modern/src/defaults*.ts`, and `gui-modern/src/scenarioBuilder.ts`.

- [ ] **Step 5: Commit verification notes if any docs changed**

If implementation changes require updating `docs/MULTI_WIREGUARD_CLIENT_VALIDATION.md`, run:

```powershell
rtk git add docs/MULTI_WIREGUARD_CLIENT_VALIDATION.md
rtk git commit -m "docs: describe wireguard key strategy"
```

Expected: commit succeeds only if docs were changed.

## Self-Review Checklist

- Spec coverage:
  - `static`, `per_user`, and `per_worker` are implemented by Tasks 1-4.
  - Generated keys are injected into `${PublicKey}` and `wireguard_*` aliases by Tasks 2-4.
  - `user_contexts.jsonl` gets generated keys through existing `extractWireGuardContext` by Task 3.
  - Remote Agent and GUI parameter pass-through are covered by Tasks 5-6.
  - No WireGuard interface, namespace, or route creation is included.
- Placeholder scan:
  - This plan contains no unresolved filler text, no open-ended "add tests" step, and each implementation step names concrete code or commands.
- Type consistency:
  - Backend JSON uses `wireguardKeyStrategy` and `wireguardPeerPublicKey`.
  - Remote Agent request JSON uses `wireguard_key_strategy` and `wireguard_peer_public_key`, matching existing snake_case request style.
  - Frontend model uses `wireguardKeyStrategy` and `wireguardPeerPublicKey`.
