package main

import (
	"bytes"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAgentHelpDescribesConfigAndReverseMode(t *testing.T) {
	var output bytes.Buffer
	_, err := parseAgentStartupOptions([]string{"-h"}, &output)
	if !errors.Is(err, flag.ErrHelp) {
		t.Fatalf("parse help error = %v", err)
	}
	for _, expected := range []string{"sdp-perf", "-config", "direct", "reverse", "no inbound Agent port"} {
		if !strings.Contains(output.String(), expected) {
			t.Fatalf("help output missing %q:\n%s", expected, output.String())
		}
	}
}

func TestAgentStartupPersistsIdentityAndHonorsOverrides(t *testing.T) {
	dir := t.TempDir()
	configPath := filepath.Join(dir, "agent.yaml")
	options, err := parseAgentStartupOptions([]string{
		"-config", configPath,
		"-work-dir", filepath.Join(dir, "jobs"),
		"-manager-url", "manager.example.com",
		"-transport", "reverse",
		"-agent-name", "load-201",
	}, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if options.Config.AgentID == "" || options.Config.DisplayName != "load-201" {
		t.Fatalf("unexpected startup config: %+v", options.Config)
	}
	if got := options.Config.Manager.URLs[0]; got != "https://manager.example.com" {
		t.Fatalf("manager URL = %q", got)
	}
	if _, err := os.Stat(configPath); err != nil {
		t.Fatalf("stable config was not persisted: %v", err)
	}
	second, err := parseAgentStartupOptions([]string{"-config", configPath}, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if second.Config.AgentID != options.Config.AgentID {
		t.Fatalf("Agent ID changed: %q -> %q", options.Config.AgentID, second.Config.AgentID)
	}
}

func TestDefaultAgentDisplayNameUsesSDPPrefix(t *testing.T) {
	if got := defaultAgentDisplayName("jmeter-worker-07", "agt-12345678"); got != "sdp-agent-worker-07" {
		t.Fatalf("legacy hostname default = %q", got)
	}
	if got := defaultAgentDisplayName("", "agt-1234567890"); got != "sdp-agent-34567890" {
		t.Fatalf("Agent ID fallback = %q", got)
	}
}
