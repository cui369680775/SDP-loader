package main

import "testing"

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
