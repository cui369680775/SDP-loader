package main

import (
	"encoding/json"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestNamespaceBusinessWorkerPoolRunsForFullDurationInLoadMode(t *testing.T) {
	tempDir := t.TempDir()
	outDir := filepath.Join(tempDir, "job-load")
	os.MkdirAll(outDir, 0755)

	server := &Server{
		workDir: tempDir,
		jobs: map[string]*jobrunner.Job{
			"job-load": {
				ID:        "job-load",
				Kind:      "wireguard_clients_business",
				Status:    "running",
				OutputDir: outDir,
			},
		},
	}

	instances := []WireGuardClientInstance{
		{Index: 1, Namespace: "ns1", Interface: "wg0"},
		{Index: 2, Namespace: "ns2", Interface: "wg0"},
	}
	contexts := []json.RawMessage{
		json.RawMessage(`{"username":"user1"}`),
		json.RawMessage(`{"username":"user2"}`),
	}

	scenarioPath := filepath.Join(tempDir, "scenario.json")
	os.WriteFile(scenarioPath, []byte(`{"interfaces":[{"id":"step1","url":"http://mock"}],"scenarios":[{"id":"s1","steps":[{"interface_id":"step1","enabled":true}]}]}`), 0644)

	origDo := namespaceHTTPDoFn
	defer func() { namespaceHTTPDoFn = origDo }()
	var callsMu sync.Mutex
	callsByNamespace := map[string]int{}
	namespaceHTTPDoFn = func(namespace, device, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, http.Header, error) {
		callsMu.Lock()
		callsByNamespace[namespace]++
		callsMu.Unlock()
		return []byte("ok"), 200, http.Header{}, nil
	}

	start := time.Now()
	done := make(chan struct{})
	go func() {
		defer close(done)
		server.runNamespaceWorkerPoolBusinessJob(server.jobs["job-load"], scenarioPath, instances, contexts, WireGuardClientsBusinessStartRequest{
			BusinessStartRequest: BusinessStartRequest{
				Duration:        "1s",
				RunMode:         "load",
				PullIntervalSec: 1,
				Iterations:      0,
			},
			ClientParallelism: 2,
		})
	}()
	time.Sleep(100 * time.Millisecond)
	server.jobs["job-load"].Mu.Lock()
	statusDuringRun := server.jobs["job-load"].Status
	server.jobs["job-load"].Mu.Unlock()
	if statusDuringRun != "running" {
		t.Fatalf("expected job to remain running during configured duration, got %s", statusDuringRun)
	}
	<-done
	elapsed := time.Since(start)

	if elapsed < 900*time.Millisecond {
		t.Fatalf("expected job to run for at least 900ms in load mode, but finished in %v", elapsed)
	}
	if server.jobs["job-load"].Status != "done" {
		t.Fatalf("expected job status done, got %s", server.jobs["job-load"].Status)
	}
	callsMu.Lock()
	defer callsMu.Unlock()
	for _, namespace := range []string{"ns1", "ns2"} {
		if callsByNamespace[namespace] == 0 {
			t.Fatalf("expected load mode to send requests for %s, calls=%v", namespace, callsByNamespace)
		}
	}
}

func TestNamespaceBusinessTokenRefreshUpdatesRequestContext(t *testing.T) {
	state := newNamespaceBusinessTokenState("old-token")
	ctx := namespaceBusinessContext{
		User:       "alice",
		Control:    map[string]string{"token": "old-token"},
		tokenState: state,
	}

	first, missing := renderNamespaceBusiness("Bearer ${token}", ctx)
	if len(missing) != 0 || first != "Bearer old-token" {
		t.Fatalf("initial token render = %q missing=%v", first, missing)
	}
	state.store("new-token")
	second, missing := renderNamespaceBusiness("Bearer ${token}", ctx)
	if len(missing) != 0 || second != "Bearer new-token" {
		t.Fatalf("refreshed token render = %q missing=%v", second, missing)
	}
}

func TestNamespaceBusinessStepRendersCookiesAndContentType(t *testing.T) {
	originalDo := namespaceHTTPDoFn
	defer func() { namespaceHTTPDoFn = originalDo }()
	var receivedHeaders map[string]string
	namespaceHTTPDoFn = func(_, _, _, _ string, headers map[string]string, _ []byte, _ bool, _ time.Duration) ([]byte, int, http.Header, error) {
		receivedHeaders = headers
		return []byte(`{"ok":true}`), http.StatusOK, http.Header{}, nil
	}

	metric := doNamespaceBusinessStep(
		WireGuardClientInstance{Index: 1, Namespace: "ns1", Interface: "wg0"},
		&namespaceBusinessContext{User: "alice", Business: map[string]string{"sid": "session-1"}, tokenState: newNamespaceBusinessTokenState("token-1")},
		namespaceBusinessFlow{ID: "flow", Name: "业务流程"},
		namespaceBusinessInterface{
			ID: "api", Method: "POST", URL: "http://service/api", Body: `{"hello":"world"}`,
			Headers:     map[string]string{"X-User": "${user}"},
			Cookies:     map[string]string{"sid": "${sid}", "token": "${token}"},
			ContentType: "text",
		},
		WireGuardClientsBusinessStartRequest{BusinessStartRequest: BusinessStartRequest{Timeout: "1s"}},
	)

	if !metric.Success {
		t.Fatalf("business request failed: %#v", metric)
	}
	if receivedHeaders["Content-Type"] != "text/plain" {
		t.Fatalf("content type = %q, want text/plain", receivedHeaders["Content-Type"])
	}
	if receivedHeaders["Cookie"] != "sid=session-1; token=token-1" {
		t.Fatalf("cookie header = %q", receivedHeaders["Cookie"])
	}
}

func TestNamespaceBusinessScenarioRejectsMissingInterface(t *testing.T) {
	server := &Server{}
	job := &jobrunner.Job{ID: "missing-interface", Status: "running"}
	metrics := make(chan namespaceBusinessMetric, 1)
	flow := namespaceBusinessFlow{
		ID: "flow", Name: "业务流程",
		Steps: []namespaceBusinessStep{{InterfaceID: "does-not-exist", Enabled: boolPtr(true)}},
	}
	if server.runNamespaceBusinessScenario(job, WireGuardClientInstance{Index: 1, Namespace: "ns1"}, &namespaceBusinessContext{}, flow, map[string]namespaceBusinessInterface{}, WireGuardClientsBusinessStartRequest{BusinessStartRequest: BusinessStartRequest{RunMode: "validation", Timeout: "1s"}}, time.Now().Add(time.Second), false, nil, rand.New(rand.NewSource(1)), metrics) {
		t.Fatal("missing interface must fail the scenario")
	}
}

func boolPtr(value bool) *bool { return &value }

func TestWireGuardTokenKeepalivePublishesRefreshedToken(t *testing.T) {
	originalRefresh := refreshWireGuardTokenInNamespaceFn
	defer func() { refreshWireGuardTokenInNamespaceFn = originalRefresh }()
	refreshWireGuardTokenInNamespaceFn = func(string, wireGuardTokenContext, bool) (string, error) {
		return "refreshed-token", nil
	}

	job := &jobrunner.Job{ID: "token-refresh-test", Status: "running", OutputDir: t.TempDir()}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	var published string
	var publishedMu sync.Mutex
	startWireGuardTokenKeepalive(job, []WireGuardClientInstance{{Namespace: "ns1"}}, []json.RawMessage{
		json.RawMessage(`{"user":"alice","control":{"token":"old-token","ipController":"127.0.0.1:1"}}`),
	}, 1, true, stop, &wg, func(_ int, token string) {
		publishedMu.Lock()
		published = token
		publishedMu.Unlock()
	})

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		publishedMu.Lock()
		got := published
		publishedMu.Unlock()
		if got == "refreshed-token" {
			close(stop)
			wg.Wait()
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	close(stop)
	wg.Wait()
	t.Fatalf("token refresh callback was not invoked, published=%q", published)
}

func TestParseWireGuardRefreshTokenResponse(t *testing.T) {
	tests := []struct {
		name string
		body string
		want string
	}{
		{name: "root token", body: `{"token":"root-token"}`, want: "root-token"},
		{name: "root access token", body: `{"access_token":"root-access-token"}`, want: "root-access-token"},
		{name: "data token", body: `{"code":0,"data":{"token":"data-token"}}`, want: "data-token"},
		{name: "data content token", body: `{"code":"0","data":{"content":{"accessToken":"content-token"}}}`, want: "content-token"},
		{name: "result token", body: `{"result":{"access_token":"result-token"}}`, want: "result-token"},
		{name: "successful session extension without replacement", body: `{"code":"0"}`, want: ""},
		{name: "direct token", body: `"direct-token"`, want: "direct-token"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := parseWireGuardRefreshTokenResponse([]byte(test.body))
			if err != nil {
				t.Fatalf("parse refresh response: %v", err)
			}
			if got != test.want {
				t.Fatalf("token = %q, want %q", got, test.want)
			}
		})
	}
}

func TestParseWireGuardRefreshTokenResponseRejectsBusinessError(t *testing.T) {
	_, err := parseWireGuardRefreshTokenResponse([]byte(`{"code":401,"msg":"expired","data":{"token":"must-not-use"}}`))
	if err == nil || !strings.Contains(err.Error(), "business code=401") {
		t.Fatalf("error = %v, want business error", err)
	}
}

func TestNamespaceBusinessScenarioFlowExecutesNestedInterfaceActions(t *testing.T) {
	originalDo := namespaceHTTPDoFn
	defer func() { namespaceHTTPDoFn = originalDo }()
	var callsMu sync.Mutex
	var targets []string
	namespaceHTTPDoFn = func(_, _, _, target string, _ map[string]string, _ []byte, _ bool, _ time.Duration) ([]byte, int, http.Header, error) {
		callsMu.Lock()
		targets = append(targets, target)
		callsMu.Unlock()
		return []byte("ok"), http.StatusOK, http.Header{}, nil
	}

	server := &Server{}
	job := &jobrunner.Job{ID: "flow-test", Status: "running"}
	metrics := make(chan namespaceBusinessMetric, 2)
	businessFlow := namespaceBusinessFlow{
		ID:   "flow-1",
		Name: "嵌套业务流程",
		Flow: map[string]any{
			"id": "root", "name": "root", "kind": "sequence", "enabled": true,
			"children": []any{
				map[string]any{"id": "one", "kind": "action", "enabled": true, "action": map[string]any{"interface_id": "one"}},
				map[string]any{"id": "loop", "kind": "loop", "enabled": true, "loop": map[string]any{"count": 1}, "children": []any{
					map[string]any{"id": "two", "kind": "action", "enabled": true, "action": map[string]any{"interface_id": "two"}},
				}},
			},
		},
	}
	interfaces := map[string]namespaceBusinessInterface{
		"one": {ID: "one", URL: "http://service/one"},
		"two": {ID: "two", URL: "http://service/two"},
	}
	ctx := namespaceBusinessContext{User: "alice", tokenState: newNamespaceBusinessTokenState("")}
	if !server.runNamespaceBusinessScenario(job, WireGuardClientInstance{Index: 1, Namespace: "ns1"}, &ctx, businessFlow, interfaces, WireGuardClientsBusinessStartRequest{BusinessStartRequest: BusinessStartRequest{RunMode: "validation", Timeout: "1s"}}, time.Now().Add(time.Second), false, nil, rand.New(rand.NewSource(1)), metrics) {
		t.Fatal("nested flow should complete")
	}
	close(metrics)
	count := 0
	for range metrics {
		count++
	}
	if count != 2 {
		t.Fatalf("metrics = %d, want 2", count)
	}
	callsMu.Lock()
	defer callsMu.Unlock()
	if strings.Join(targets, ",") != "http://service/one,http://service/two" {
		t.Fatalf("targets = %v", targets)
	}
}
