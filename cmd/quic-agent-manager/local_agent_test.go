package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"quic-loader/internal/agentconfig"
)

func TestLocalAgentRenamePersists(t *testing.T) {
	dir := t.TempDir()
	server := &Server{localWorkDir: dir}
	if err := server.setLocalAgentName("  29环境  "); err != nil {
		t.Fatal(err)
	}
	if got := server.localAgentName(); got != "29环境" {
		t.Fatalf("in-memory name = %q", got)
	}

	restarted := &Server{localWorkDir: dir}
	restarted.loadLocalAgentName()
	if got := restarted.localAgentName(); got != "29环境" {
		t.Fatalf("persisted name = %q", got)
	}
}

func TestLocalAgentPortParsing(t *testing.T) {
	cases := map[string]int{
		":18080":          18080,
		"127.0.0.1:18180": 18180,
		"0.0.0.0:60443":   60443,
		"":                defaultLocalAgentPort,
		"not-a-port":      defaultLocalAgentPort,
	}
	for listen, want := range cases {
		if got := localAgentPort(listen); got != want {
			t.Fatalf("localAgentPort(%q) = %d, want %d", listen, got, want)
		}
	}
}

func TestEnsureLocalAgentConfigOwnsTokenAndClearsEnrollmentToken(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "local-agent.yaml")
	legacy := `schema_version: sdp-agent/v1
agent_id: agt-existing
listen: ":18080"
work_dir: "./old-jobs"
manager:
  transport: reverse
  urls:
    - "http://manager.example:60443"
  auth_token: ""
  enrollment_token: "old-enrollment-token"
`
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	server := &Server{
		localWorkDir:           dir,
		localAgentListen:       ":60442",
		localRunWorkDir:        filepath.Join(dir, "remote-jobs"),
		localLoaderBin:         filepath.Join(dir, "quic-loader"),
		localBusinessLoaderBin: filepath.Join(dir, "business-loader"),
		localSeedLoaderBin:     filepath.Join(dir, "seed-loader"),
	}

	configPath, token, err := server.ensureLocalAgentConfig("")
	if err != nil {
		t.Fatal(err)
	}
	if configPath != path {
		t.Fatalf("configPath=%q, want %q", configPath, path)
	}
	if token == "" || token == "old-enrollment-token" {
		t.Fatalf("generated token=%q", token)
	}
	if got := server.localAgentAuthTokenValue(); got != token {
		t.Fatalf("cached token=%q, want %q", got, token)
	}
	cfg, found, err := agentconfig.Load(path)
	if err != nil || !found {
		t.Fatalf("load rewritten config: found=%v err=%v", found, err)
	}
	if cfg.AgentID != "agt-existing" {
		t.Fatalf("agent id changed: %q", cfg.AgentID)
	}
	if cfg.Listen != ":60442" || cfg.WorkDir != filepath.Join(dir, "remote-jobs") {
		t.Fatalf("listen/workdir not synchronized: listen=%q workdir=%q", cfg.Listen, cfg.WorkDir)
	}
	if cfg.Manager.Transport != agentconfig.TransportDirect || len(cfg.Manager.URLs) != 0 {
		t.Fatalf("local config must be direct with no Manager URLs: %+v", cfg.Manager)
	}
	if cfg.Manager.EnrollmentToken != "" || cfg.Manager.AuthToken != token {
		t.Fatalf("manager tokens not normalized: auth=%q enrollment=%q", cfg.Manager.AuthToken, cfg.Manager.EnrollmentToken)
	}
}

func TestLocalAgentSummaryExposesAuthConfiguredAndRedactsToken(t *testing.T) {
	health := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" {
			t.Fatalf("path=%s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"version":"0.6.11","agent_port":60442,"auth_configured":true}`))
	}))
	defer health.Close()
	server := &Server{
		localWorkDir:     t.TempDir(),
		localAgentURL:    health.URL,
		localAgentListen: ":60442",
		localAgentToken:  "unit-test-token",
	}
	agent, ok := server.localAgentSummary("127.0.0.1:60443")
	if !ok {
		t.Fatal("local agent summary not built")
	}
	if agent.AuthToken != "unit-test-token" {
		t.Fatalf("internal local token=%q", agent.AuthToken)
	}
	sanitized := sanitizeAgentForResponse(agent)
	if !sanitized.AuthConfigured || sanitized.AuthToken != "" {
		t.Fatalf("sanitized local Agent leaked token or lost auth_configured: %+v", sanitized)
	}
}
