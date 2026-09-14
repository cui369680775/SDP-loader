package main

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type captureTransport struct {
	body  string
	calls int
}

type failOnceTransport struct {
	calls int
}

func (t *failOnceTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	t.calls++
	if t.calls == 1 {
		return nil, errors.New("context deadline exceeded")
	}
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     make(http.Header),
		Body:       io.NopCloser(strings.NewReader(`{"code":0,"data":{}}`)),
		Request:    req,
	}, nil
}

func (t *captureTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	t.calls++
	if req.Body != nil {
		bs, err := io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
		t.body = string(bs)
	}
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     make(http.Header),
		Body:       io.NopCloser(strings.NewReader(`{"code":0,"data":{}}`)),
		Request:    req,
	}, nil
}

func TestRunScenarioExecutesSelectedFlowLoop(t *testing.T) {
	transport := &captureTransport{}
	metrics := make(chan StepMetric, 3)
	cfg := Config{
		Host: "example.test", Port: 443, WireGuardKeyStrategy: WireGuardKeyStrategyStatic,
		ScenarioRef: "flow-case",
		NamedFlows: map[string]map[string]any{"flow-case": {
			"id": "root", "kind": "loop", "enabled": true,
			"loop":     map[string]any{"count": 3},
			"children": []any{map[string]any{"id": "request", "kind": "action", "enabled": true, "action": map[string]any{"step": "request"}}},
		}},
	}
	step := scenarioStep{name: "request", method: http.MethodPost, path: "/test", body: func(User, Config, map[string]string) any { return map[string]string{} }}
	ok, _ := runScenario(cfg, User{Username: "alice"}, &http.Client{Transport: transport}, []scenarioStep{step}, "test", nil, nil, nil, metrics, false)
	if !ok || transport.calls != 3 || len(metrics) != 3 {
		t.Fatalf("flow loop result ok=%v calls=%d metrics=%d", ok, transport.calls, len(metrics))
	}
}

func TestRunScenarioRetriesTransientFailuresWhenGeneratingUserContexts(t *testing.T) {
	transport := &failOnceTransport{}
	metrics := make(chan StepMetric, 1)
	cfg := Config{Host: "example.test", Port: 443, UserContextOutput: "user_contexts.jsonl"}
	step := scenarioStep{name: "authInfo", method: http.MethodPost, path: "/controller/authn/authInfo", body: func(User, Config, map[string]string) any { return map[string]string{} }}

	ok, _ := runScenario(cfg, User{Username: "alice"}, &http.Client{Transport: transport}, []scenarioStep{step}, "test", nil, nil, nil, metrics, false)

	if !ok {
		t.Fatal("runScenario() returned false after a transient failure")
	}
	if transport.calls != 2 {
		t.Fatalf("request attempts = %d, want 2", transport.calls)
	}
	metric := <-metrics
	if !metric.Success {
		t.Fatalf("final metric = %+v, want success", metric)
	}
}

func TestShouldRetryUserContextRequest(t *testing.T) {
	cfg := Config{UserContextOutput: "user_contexts.jsonl"}
	if !shouldRetryUserContextRequest(cfg, 0, errors.New("context deadline exceeded")) {
		t.Fatal("transport timeout should be retried during context generation")
	}
	if !shouldRetryUserContextRequest(cfg, http.StatusBadGateway, errors.New("http status 502")) {
		t.Fatal("5xx response should be retried during context generation")
	}
	if shouldRetryUserContextRequest(cfg, http.StatusUnauthorized, errors.New("http status 401")) {
		t.Fatal("4xx response must not be retried")
	}
	if shouldRetryUserContextRequest(Config{}, 0, errors.New("context deadline exceeded")) {
		t.Fatal("normal load requests must not inherit context-generation retries")
	}
}

func TestControlFlowResolvesInterfaceReferenceWhenScenarioStepHasAlias(t *testing.T) {
	steps, err := buildNamedScenarios(
		[]ScenarioStepDef{{Name: "getDistributeServer", Method: http.MethodPost, Path: "/controller/admin/getDistributeServer"}},
		[]ScenarioDef{{
			Name: "login_full_chain",
			Steps: []any{map[string]any{
				"interface": "getDistributeServer",
				"alias":     "getDistributeServer_5",
			}},
		}},
	)
	if err != nil {
		t.Fatal(err)
	}

	step, err := controlStepForFlowAction(map[string]any{"interface_id": "getDistributeServer"}, steps["login_full_chain"])
	if err != nil {
		t.Fatalf("control flow interface reference should resolve aliased scenario step: %v", err)
	}
	if step.name != "getDistributeServer_5" || step.interfaceRef != "getDistributeServer" {
		t.Fatalf("unexpected resolved step: name=%q interfaceRef=%q", step.name, step.interfaceRef)
	}
}

func wireGuardRenderStep() scenarioStep {
	return scenarioStep{
		name:   "renderWireGuard",
		method: http.MethodPost,
		path:   "/controller/accessPolicy/test",
		body: func(user User, cfg Config, ctx map[string]string) any {
			return map[string]any{
				"PublicKey":                 renderTemplateString("${PublicKey}", buildTemplateVars(user, cfg, ctx)),
				"publicKey":                 renderTemplateString("${publicKey}", buildTemplateVars(user, cfg, ctx)),
				"wireguard_private_key":     renderTemplateString("${wireguard_private_key}", buildTemplateVars(user, cfg, ctx)),
				"wireguard_peer_public_key": renderTemplateString("${wireguard_peer_public_key}", buildTemplateVars(user, cfg, ctx)),
			}
		},
	}
}

func TestRunScenarioInjectsWireGuardPerUserKeyBeforeRendering(t *testing.T) {
	cfg := Config{
		Host:                   "example.test",
		Port:                   443,
		PublicKey:              "static-public",
		WireGuardKeyStrategy:   WireGuardKeyStrategyPerUser,
		WireGuardPeerPublicKey: "peer-public",
	}
	mgr := newWireGuardKeyManager(cfg.WireGuardKeyStrategy, cfg.PublicKey, cfg.WireGuardPeerPublicKey)
	transport := &captureTransport{}
	metricsCh := make(chan StepMetric, 1)

	ok, ctx := runScenario(cfg, User{Username: "alice", DevID: "dev-a"}, &http.Client{Transport: transport}, []scenarioStep{wireGuardRenderStep()}, "test", mgr, nil, nil, metricsCh, false)

	if !ok {
		t.Fatalf("runScenario() returned false")
	}
	if ctx["PublicKey"] == "" || ctx["PublicKey"] == cfg.PublicKey {
		t.Fatalf("ctx PublicKey = %q, want generated key over cfg.PublicKey", ctx["PublicKey"])
	}
	if ctx["wireguard_private_key"] == "" {
		t.Fatal("ctx wireguard_private_key is empty")
	}
	if ctx["wireguard_peer_public_key"] != "peer-public" {
		t.Fatalf("ctx peer key = %q, want peer-public", ctx["wireguard_peer_public_key"])
	}
	if !strings.Contains(transport.body, ctx["PublicKey"]) {
		t.Fatalf("rendered body %s does not include generated public key %q", transport.body, ctx["PublicKey"])
	}
	if strings.Contains(transport.body, cfg.PublicKey) {
		t.Fatalf("rendered body %s still includes cfg.PublicKey", transport.body)
	}
}

func TestRunScenarioInjectsWireGuardPerWorkerKey(t *testing.T) {
	cfg := Config{
		Host:                 "example.test",
		Port:                 443,
		PublicKey:            "static-public",
		WireGuardKeyStrategy: WireGuardKeyStrategyPerWorker,
	}
	mgr := newWireGuardKeyManager(cfg.WireGuardKeyStrategy, cfg.PublicKey, "")
	workerPair := wireGuardKeyPair{PublicKey: "worker-public", PrivateKey: "worker-private"}
	transport := &captureTransport{}
	metricsCh := make(chan StepMetric, 1)

	ok, ctx := runScenario(cfg, User{Username: "alice", DevID: "dev-a"}, &http.Client{Transport: transport}, []scenarioStep{wireGuardRenderStep()}, "test", mgr, &workerPair, nil, metricsCh, false)

	if !ok {
		t.Fatalf("runScenario() returned false")
	}
	if ctx["PublicKey"] != workerPair.PublicKey {
		t.Fatalf("ctx PublicKey = %q, want worker public key", ctx["PublicKey"])
	}
	if ctx["wireguard_private_key"] != workerPair.PrivateKey {
		t.Fatalf("ctx private key = %q, want worker private key", ctx["wireguard_private_key"])
	}
	if ctx["wireguard_peer_public_key"] != defaultWireGuardPeerPublicKey {
		t.Fatalf("ctx peer key = %q, want default", ctx["wireguard_peer_public_key"])
	}
	if !strings.Contains(transport.body, workerPair.PublicKey) {
		t.Fatalf("rendered body %s does not include worker public key", transport.body)
	}
}

func TestRunScenarioFailsWireGuardPerWorkerWithoutWorkerKey(t *testing.T) {
	cfg := Config{
		Host:                 "example.test",
		Port:                 443,
		PublicKey:            "static-public",
		WireGuardKeyStrategy: WireGuardKeyStrategyPerWorker,
	}
	mgr := newWireGuardKeyManager(cfg.WireGuardKeyStrategy, cfg.PublicKey, "")
	transport := &captureTransport{}
	metricsCh := make(chan StepMetric, 1)

	ok, ctx := runScenario(cfg, User{Username: "alice", DevID: "dev-a"}, &http.Client{Transport: transport}, []scenarioStep{wireGuardRenderStep()}, "test", mgr, nil, nil, metricsCh, false)

	if ok {
		t.Fatalf("runScenario() returned true without worker key")
	}
	if ctx["PublicKey"] != "" {
		t.Fatalf("ctx PublicKey = %q, want empty on setup failure", ctx["PublicKey"])
	}
	if transport.body != "" {
		t.Fatalf("request body = %s, want no request before setup succeeds", transport.body)
	}
}

func TestRunScenarioInjectsWireGuardStaticKey(t *testing.T) {
	cfg := Config{
		Host:                 "example.test",
		Port:                 443,
		PublicKey:            "static-public",
		WireGuardKeyStrategy: WireGuardKeyStrategyStatic,
	}
	mgr := newWireGuardKeyManager(cfg.WireGuardKeyStrategy, cfg.PublicKey, "")
	transport := &captureTransport{}
	metricsCh := make(chan StepMetric, 1)

	ok, ctx := runScenario(cfg, User{Username: "alice", DevID: "dev-a"}, &http.Client{Transport: transport}, []scenarioStep{wireGuardRenderStep()}, "test", mgr, nil, nil, metricsCh, false)

	if !ok {
		t.Fatalf("runScenario() returned false")
	}
	if ctx["PublicKey"] != cfg.PublicKey {
		t.Fatalf("ctx PublicKey = %q, want cfg.PublicKey", ctx["PublicKey"])
	}
	if ctx["wireguard_private_key"] != "" {
		t.Fatalf("ctx private key = %q, want empty for static", ctx["wireguard_private_key"])
	}
	if ctx["wireguard_peer_public_key"] != defaultWireGuardPeerPublicKey {
		t.Fatalf("ctx peer key = %q, want default", ctx["wireguard_peer_public_key"])
	}
	if !strings.Contains(transport.body, cfg.PublicKey) {
		t.Fatalf("rendered body %s does not include static public key", transport.body)
	}
}
