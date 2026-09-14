package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"quic-loader/internal/agentconfig"
)

func TestHelpDescribesManagerMigration(t *testing.T) {
	var output bytes.Buffer
	if err := run([]string{"-h"}, &output, &output); err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{"manager set", "diagnose", "service <action>", "stable agent_id"} {
		if !strings.Contains(output.String(), expected) {
			t.Fatalf("help missing %q:\n%s", expected, output.String())
		}
	}
}

func TestManagerSetPreservesIdentityAndRedactsToken(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.yaml")
	cfg := agentconfig.Default()
	cfg.AgentID = "agt-stable"
	cfg.Manager.URLs = []string{"https://old.example.com"}
	cfg.Manager.AuthToken = "secret"
	if err := agentconfig.Save(path, cfg); err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	if err := run([]string{"-config", path, "manager", "set", "new.example.com"}, &output, &output); err != nil {
		t.Fatal(err)
	}
	loaded, _, err := agentconfig.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.AgentID != "agt-stable" || loaded.Manager.URLs[0] != "https://new.example.com" {
		t.Fatalf("unexpected migrated config: %+v", loaded)
	}
	output.Reset()
	if err := run([]string{"-config", path, "config", "show"}, &output, &output); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(output.String(), "secret") || !strings.Contains(output.String(), "***") {
		t.Fatalf("config output was not redacted: %s", output.String())
	}
}

func TestStatusUsesRuntimeAgentIDWhenConfigIDIsEmpty(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"agent_id":"agt-runtime","version":"0.6.0","jobs_running":0}`))
	}))
	defer server.Close()

	cfg := agentconfig.Default()
	cfg.AgentID = ""
	cfg.Listen = strings.TrimPrefix(server.URL, "http://")
	var output bytes.Buffer
	if err := printStatus(&output, cfg); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "Agent ID:       agt-runtime") {
		t.Fatalf("status did not use runtime Agent ID:\n%s", output.String())
	}
}
