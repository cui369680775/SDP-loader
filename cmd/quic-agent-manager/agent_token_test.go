package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"quic-loader/internal/agentconfig"
)

func TestHandleAgentAuthTokenUpdateUpdatesAgentAfterRemoteConfirmation(t *testing.T) {
	var receivedToken string
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/self/auth-token" {
			t.Fatalf("path=%s", r.URL.Path)
		}
		if got := r.Header.Get("X-Agent-Token"); got != "old-token" {
			t.Fatalf("authorization token=%q", got)
		}
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		receivedToken = body["auth_token"]
		writeJSON(w, map[string]any{"ok": true})
	}))
	defer remote.Close()

	server := &Server{agents: map[string]Agent{
		"agent-1": {ID: "agent-1", BaseURL: remote.URL, AuthToken: "old-token"},
	}}
	req := httptest.NewRequest(http.MethodPost, "/api/agent/auth-token", strings.NewReader(`{"id":"agent-1","auth_token":"new-token"}`))
	rec := httptest.NewRecorder()

	server.handleAgentAuthTokenUpdate(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if receivedToken != "new-token" {
		t.Fatalf("remote token=%q", receivedToken)
	}
	if got := server.agents["agent-1"].AuthToken; got != "new-token" {
		t.Fatalf("stored token=%q", got)
	}
}

func TestHandleAgentAuthTokenUpdateSupportsLocalAgentAndPersistsConfig(t *testing.T) {
	var receivedToken string
	var receivedHeader string
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/self/auth-token" {
			t.Fatalf("path=%s", r.URL.Path)
		}
		receivedHeader = r.Header.Get("X-Agent-Token")
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		receivedToken = body["auth_token"]
		writeJSON(w, map[string]any{"ok": true})
	}))
	defer remote.Close()

	workDir := t.TempDir()
	server := &Server{
		agents:          map[string]Agent{},
		localWorkDir:    workDir,
		localAgentURL:   remote.URL,
		localAgentToken: "legacy-token",
		localRunWorkDir: filepath.Join(workDir, "remote-jobs"),
	}
	req := httptest.NewRequest(http.MethodPost, "/api/agent/auth-token", strings.NewReader(`{"id":"local","base_url":"`+remote.URL+`","auth_token":"new-local-token"}`))
	rec := httptest.NewRecorder()

	server.handleAgentAuthTokenUpdate(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if receivedHeader != "legacy-token" {
		t.Fatalf("remote received X-Agent-Token=%q", receivedHeader)
	}
	if receivedToken != "new-local-token" {
		t.Fatalf("remote received token=%q", receivedToken)
	}
	if got := server.localAgentAuthTokenValue(); got != "new-local-token" {
		t.Fatalf("local token=%q", got)
	}
	cfg, found, err := agentconfig.Load(filepath.Join(workDir, "local-agent.yaml"))
	if err != nil || !found {
		t.Fatalf("local config not persisted: found=%v err=%v", found, err)
	}
	if cfg.Manager.AuthToken != "new-local-token" || cfg.Manager.EnrollmentToken != "" {
		t.Fatalf("local config manager=%+v", cfg.Manager)
	}
	if _, err := os.Stat(filepath.Join(workDir, "local-agent.yaml")); err != nil {
		t.Fatalf("stat local config: %v", err)
	}
}
