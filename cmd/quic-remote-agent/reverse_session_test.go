package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"quic-loader/internal/agentconfig"
	"quic-loader/internal/agentgateway"
)

func TestUploadReverseResultRetriesTransientFailures(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if attempts.Add(1) < 3 {
			http.Error(w, "temporary", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	err := uploadReverseResult(server.Client(), server.URL, agentgateway.CommandResult{CommandID: "command-1"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if got := attempts.Load(); got != 3 {
		t.Fatalf("upload attempts = %d, want 3", got)
	}
}

func TestUploadReverseResultStopsOnPermanentClientError(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		http.Error(w, "unauthorized", http.StatusUnauthorized)
	}))
	defer server.Close()
	if err := uploadReverseResult(server.Client(), server.URL, agentgateway.CommandResult{CommandID: "command-1"}, false); err == nil {
		t.Fatal("expected permanent upload error")
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("upload attempts = %d, want 1", got)
	}
}

func TestUploadReverseResultUsesTextBodyWithoutBase64Copy(t *testing.T) {
	var uploaded []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var err error
		uploaded, err = io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	body := []byte(`{"ok":true,"message":"ready"}`)
	if err := uploadReverseResult(server.Client(), server.URL, agentgateway.CommandResult{CommandID: "command-1", Body: body}, true); err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(uploaded, []byte(`"body_text"`)) || bytes.Contains(uploaded, []byte(`"body":`)) {
		t.Fatalf("text response was not encoded without base64 duplication: %s", uploaded)
	}
}

func TestIssuedAuthTokenPersistenceKeepsLatestValue(t *testing.T) {
	configPath := filepath.Join(t.TempDir(), "agent.yaml")
	cfg := agentconfig.Default()
	cfg.Manager.Transport = agentconfig.TransportReverse
	cfg.Manager.URLs = []string{"http://manager.local"}
	if err := agentconfig.Save(configPath, cfg); err != nil {
		t.Fatal(err)
	}
	server := &Server{configPath: configPath}
	server.requestAuthTokenPersistence("first-token")
	server.requestAuthTokenPersistence("latest-token")
	deadline := time.Now().Add(2 * time.Second)
	var lastErr error
	for time.Now().Before(deadline) {
		stored, found, err := agentconfig.Load(configPath)
		if err != nil {
			// The background persist can be mid-write; on Windows the read then
			// fails with a sharing violation. Keep polling — the loop already
			// waits for eventual consistency — and only surface the error if the
			// token never lands.
			lastErr = err
			time.Sleep(10 * time.Millisecond)
			continue
		}
		if found && stored.Manager.AuthToken == "latest-token" {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	if lastErr != nil {
		t.Fatalf("latest issued token was not persisted: %v", lastErr)
	}
	t.Fatal("latest issued token was not persisted")
}

func TestExecuteReverseCommandUsesAgentMux(t *testing.T) {
	server := &Server{agentID: "agt-test", authToken: "secret"}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/echo", requireAgentToken("secret", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusCreated, map[string]string{"method": r.Method, "query": r.URL.Query().Get("value")})
	}))
	server.handler = mux
	result := server.executeReverseCommand("session-1", agentgateway.Command{
		ID:        "command-1",
		Method:    http.MethodPost,
		Path:      "/api/echo?value=ok",
		ExpiresAt: time.Now().Add(time.Minute),
	})
	if result.StatusCode != http.StatusCreated || result.Error != "" {
		t.Fatalf("unexpected reverse result: %+v", result)
	}
	var payload map[string]string
	if err := json.Unmarshal(result.Body, &payload); err != nil {
		t.Fatal(err)
	}
	if payload["method"] != http.MethodPost || payload["query"] != "ok" {
		t.Fatalf("unexpected response payload: %#v", payload)
	}
}

func TestExecuteReverseCommandAcceptsTextBody(t *testing.T) {
	server := &Server{agentID: "agt-test"}
	server.handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		if string(body) != `{"value":"text"}` {
			t.Fatalf("request body = %q", body)
		}
		w.WriteHeader(http.StatusNoContent)
	})
	result := server.executeReverseCommand("session-1", agentgateway.Command{
		ID: "command-text", Method: http.MethodPost, Path: "/echo",
		BodyText: `{"value":"text"}`, ExpiresAt: time.Now().Add(time.Minute),
	})
	if result.StatusCode != http.StatusNoContent {
		t.Fatalf("status = %d", result.StatusCode)
	}
}

func TestExecuteReverseCommandRejectsExpiredCommand(t *testing.T) {
	server := &Server{agentID: "agt-test", handler: http.NewServeMux()}
	result := server.executeReverseCommand("session-1", agentgateway.Command{ID: "expired", Method: "GET", Path: "/health", ExpiresAt: time.Now().Add(-time.Second)})
	if result.StatusCode != http.StatusGatewayTimeout || !strings.Contains(result.Error, "expired") {
		t.Fatalf("unexpected expired command result: %+v", result)
	}
}

func TestExecuteReverseCommandDeduplicatesIdempotencyKey(t *testing.T) {
	var executions atomic.Int32
	server := &Server{agentID: "agt-test", authToken: "secret"}
	server.handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		executions.Add(1)
		w.WriteHeader(http.StatusAccepted)
	})
	command := agentgateway.Command{
		ID: "command-1", IdemKey: "stable-operation", Method: http.MethodPost,
		Path: "/api/run/start", ExpiresAt: time.Now().Add(time.Minute),
	}
	first := server.executeReverseCommand("session-1", command)
	command.ID = "command-redelivery"
	second := server.executeReverseCommand("session-1", command)
	if first.StatusCode != http.StatusAccepted || second.StatusCode != http.StatusAccepted {
		t.Fatalf("unexpected cached results: first=%+v second=%+v", first, second)
	}
	if second.CommandID != "command-redelivery" {
		t.Fatalf("cached result command id = %q", second.CommandID)
	}
	if got := executions.Load(); got != 1 {
		t.Fatalf("handler executions = %d, want 1", got)
	}
}

func TestRegistrationSnapshotDoesNotBlockOnHealthHandler(t *testing.T) {
	block := make(chan struct{})
	server := &Server{
		agentID:     "agt-test",
		displayName: "sdp-agent-test",
		handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
			<-block
		}),
	}
	started := time.Now()
	snapshot := server.registrationSnapshot()
	// A snapshot that actually called the blocked handler would hang until the
	// whole go-test timeout, so any generous budget still catches the regression;
	// a tight one only measured scheduler jitter on a loaded machine.
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Fatalf("registration snapshot blocked on health handler for %s", elapsed)
	}
	if snapshot["agent_id"] != "agt-test" || snapshot["display_name"] != "sdp-agent-test" {
		t.Fatalf("identity fields missing from lightweight snapshot: %#v", snapshot)
	}
	close(block)
}

func TestRegistrationSnapshotAlwaysIncludesConfiguredPolicy(t *testing.T) {
	server := &Server{
		agentID:      "agt-test",
		displayName:  "sdp-agent-test",
		allowedRoles: []string{"load_generator", "network_client"},
		labels:       map[string]string{"zone": "a"},
		listen:       "127.0.0.1:18082",
		handler:      http.NewServeMux(),
	}
	snapshot := server.registrationSnapshot()
	if snapshot["agent_port"] != 18082 {
		t.Fatalf("actual listener port missing from cold-start snapshot: %#v", snapshot["agent_port"])
	}
	roles, _ := snapshot["allowed_roles"].([]string)
	if len(roles) != 2 || roles[0] != "load_generator" || roles[1] != "network_client" {
		t.Fatalf("allowed_roles missing from cold-start snapshot: %#v", snapshot["allowed_roles"])
	}
	labels, _ := snapshot["labels"].(map[string]string)
	if labels["zone"] != "a" {
		t.Fatalf("labels missing from cold-start snapshot: %#v", snapshot["labels"])
	}
}

func TestPrewarmReverseSnapshotTimesOutWhenHealthBlocks(t *testing.T) {
	block := make(chan struct{})
	server := &Server{
		agentID: "agt-test",
		handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
			<-block
		}),
	}
	started := time.Now()
	server.prewarmReverseSnapshot(100 * time.Millisecond)
	elapsed := time.Since(started)
	close(block)
	if elapsed < 80*time.Millisecond || elapsed > time.Second {
		t.Fatalf("prewarm reverse snapshot elapsed = %s, want ~100ms timeout", elapsed)
	}
	if !server.reverseSnapshotAt.IsZero() {
		t.Fatal("blocked health handler must not mark the snapshot ready")
	}
}
