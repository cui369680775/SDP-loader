package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"quic-loader/internal/agentgateway"
)

func TestHandleAgentUninstallRejectsUnknownAndLocalAgents(t *testing.T) {
	server := &Server{
		localAgentURL:   "http://127.0.0.1:18080",
		agents:          map[string]Agent{"local": {ID: "local", BaseURL: "http://127.0.0.1:18080"}},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		storePath:       t.TempDir() + "/agents.json",
	}

	cases := []struct {
		name string
		id   string
		want int
	}{
		{name: "unknown agent", id: "nope", want: http.StatusNotFound},
		{name: "manager local agent", id: "local", want: http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			server.handleAgentUninstall(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/uninstall", strings.NewReader(`{"id":"`+tc.id+`"}`)))

			if recorder.Code != tc.want {
				t.Fatalf("status = %d, want %d; body=%s", recorder.Code, tc.want, recorder.Body.String())
			}
		})
	}

	if _, exists := server.agents["local"]; !exists {
		t.Fatal("the Manager's local Agent record must survive a refused uninstall")
	}
}

// Agents installed without SSH credentials on file are cleaned by the Agent
// itself, and the record is dropped only after that succeeds.
func TestHandleAgentUninstallFallsBackToSelfUninstall(t *testing.T) {
	server := &Server{
		agents:          map[string]Agent{"agt-x": {ID: "agt-x", BaseURL: "reverse://agt-x", Transport: "reverse", Status: "online"}},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		storePath:       t.TempDir() + "/agents.json",
	}
	session := server.touchReverseSession("agt-x", "")
	answerReverseCommands(t, server, session, "agt-x", func(command agentgateway.Command) agentgateway.CommandResult {
		if !strings.Contains(command.Path, "/api/self/uninstall") {
			return agentgateway.CommandResult{StatusCode: http.StatusNotFound, Body: []byte(`{}`)}
		}
		return agentgateway.CommandResult{
			StatusCode: http.StatusOK,
			Body:       []byte(`{"ok":true,"steps":["已删除安装目录 /opt/quic-remote"],"failures":[]}`),
		}
	})

	recorder := httptest.NewRecorder()
	server.handleAgentUninstall(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/uninstall", strings.NewReader(`{"id":"agt-x"}`)))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", recorder.Code, recorder.Body.String())
	}
	var payload struct {
		OK      bool     `json:"ok"`
		Method  string   `json:"method"`
		Steps   []string `json:"steps"`
		Removed string   `json:"removed"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !payload.OK || payload.Method != "self" || payload.Removed != "agt-x" {
		t.Fatalf("payload = %+v, want ok/method=self/removed=agt-x", payload)
	}
	if len(payload.Steps) == 0 || !strings.Contains(strings.Join(payload.Steps, "\n"), "已删除安装目录") {
		t.Fatalf("steps = %v, want the agent's own report", payload.Steps)
	}
	if _, exists := server.agents["agt-x"]; exists {
		t.Fatal("record should be dropped after a successful uninstall")
	}
}

// The script this dispatches runs as root on someone else's machine, so the
// removal must be guarded; and its runtime-built process pattern must never
// appear literally in the script, or `pkill -f` would match the very shell
// executing it.
func TestAgentUninstallScriptIsGuarded(t *testing.T) {
	script := agentUninstallScript("/opt/quic-remote")

	wants := []string{
		"D='/opt/quic-remote'",
		`PAT="${D%/}/"`,
		`pkill -f "$PAT"`,
		"unsafe install dir",
		"/etc/sdp-perf-agent",
		"/etc/systemd/system/sdp-perf-agent.service",
		"sdp-client-",
		"UNINSTALL_DONE",
	}
	for _, want := range wants {
		if !strings.Contains(script, want) {
			t.Fatalf("script is missing %q:\n%s", want, script)
		}
	}
	if strings.Contains(script, "/opt/quic-remote/") {
		t.Fatalf("script leaks the runtime process pattern, pkill -f would match its own shell:\n%s", script)
	}
}
