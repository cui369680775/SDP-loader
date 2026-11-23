package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func controlRequestBody(t *testing.T, payload map[string]any) []byte {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	return body
}

func controlErrorCode(t *testing.T, err error) string {
	t.Helper()
	var controlErr *containerControlError
	if !errors.As(err, &controlErr) {
		t.Fatalf("expected containerControlError, got %T: %v", err, err)
	}
	return controlErr.Code
}

func runningRun(t *testing.T, store *RunStore, id, environment string) {
	t.Helper()
	if _, err := store.Create(Run{ID: id, Environment: environment, Actor: "tester"}); err != nil {
		t.Fatal(err)
	}
	for _, state := range []string{RunPlanned, RunQueued, RunRunning} {
		if _, err := store.Update(id, func(run *Run) error {
			return run.ApplyTransition(state, "tester", "test setup", time.Now())
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestAuthorizeMCPControlRequiresExactToken(t *testing.T) {
	server := &Server{mcpControlToken: "manager-secret"}
	for _, tc := range []struct {
		header string
		ok     bool
	}{
		{"", false},
		{"Bearer wrong", false},
		{"manager-secret", false},
		{"Bearer manager-secret", true},
	} {
		request := httptest.NewRequest(http.MethodPost, "/api/agent/proxy", nil)
		if tc.header != "" {
			request.Header.Set("Authorization", tc.header)
		}
		response := httptest.NewRecorder()
		if got := server.authorizeMCPControl(response, request); got != tc.ok {
			t.Fatalf("authorizeMCPControl(%q) = %t, want %t", tc.header, got, tc.ok)
		}
		if !tc.ok && response.Code != http.StatusUnauthorized {
			t.Fatalf("status for %q = %d, want 401", tc.header, response.Code)
		}
	}
}

func TestControlAuthFailureDoesNotEchoTokens(t *testing.T) {
	server := &Server{mcpControlToken: "manager-secret"}
	request := httptest.NewRequest(http.MethodPost, "/api/agent/proxy", nil)
	request.Header.Set("Authorization", "Bearer wrong-secret")
	response := httptest.NewRecorder()
	if server.authorizeMCPControl(response, request) {
		t.Fatal("wrong token must be rejected")
	}
	body := response.Body.String()
	if strings.Contains(body, "manager-secret") || strings.Contains(body, "wrong-secret") {
		t.Fatalf("auth response leaked token material: %s", body)
	}
}

func TestAgentProxyAuthenticatesDiagActionBeforeTargetLookup(t *testing.T) {
	server := &Server{mcpControlToken: "manager-secret", agents: map[string]Agent{}}
	for _, targetPath := range []string{
		"/api/diag/action",
		"/api/diag/action/",
		"/api//diag/action",
		"/api/diag/action/../action",
		"/api/diag/%2e%2e/diag/action",
	} {
		t.Run(targetPath, func(t *testing.T) {
			payload := map[string]any{
				"target_url": "reverse://missing-agent" + targetPath,
				"method":     http.MethodPost,
				"body":       `{}`,
			}

			unauthorized := httptest.NewRecorder()
			server.handleAgentProxy(unauthorized, httptest.NewRequest(http.MethodPost, "/api/agent/proxy", strings.NewReader(string(controlRequestBody(t, payload)))))
			if unauthorized.Code != http.StatusUnauthorized {
				t.Fatalf("unauthenticated diag proxy status = %d, want 401", unauthorized.Code)
			}

			request := httptest.NewRequest(http.MethodPost, "/api/agent/proxy", strings.NewReader(string(controlRequestBody(t, payload))))
			request.Header.Set("Authorization", "Bearer manager-secret")
			authorized := httptest.NewRecorder()
			server.handleAgentProxy(authorized, request)
			if authorized.Code != http.StatusNotFound {
				t.Fatalf("authenticated unknown target status = %d, want 404", authorized.Code)
			}
		})
	}
}

func TestContainerControlAuthorization(t *testing.T) {
	agent := Agent{ID: "agt-103", Host: "10.19.174.103"}
	cases := []struct {
		name     string
		writes   bool
		payload  map[string]any
		agent    Agent
		wantCode string
	}{
		{
			name:    "container read without write switch",
			payload: map[string]any{"action": "container_status", "target": "xd-sdp-controller"},
			agent:   agent,
		},
		{
			name:    "legacy read alias without write switch",
			payload: map[string]any{"action": "service_logs", "target": "xd-sdp-controller"},
			agent:   agent,
		},
		{
			name:     "container write disabled",
			payload:  map[string]any{"action": "container_restart", "target": "xd-sdp-controller", "reason": "window", "expected_state": "running"},
			agent:    agent,
			wantCode: "WRITE_DISABLED",
		},
		{
			name:     "legacy write alias disabled",
			payload:  map[string]any{"action": "service_stop", "target": "xd-sdp-controller", "reason": "window", "expected_state": "running"},
			agent:    agent,
			wantCode: "WRITE_DISABLED",
		},
		{
			name:    "non-container diagnostic remains available",
			payload: map[string]any{"action": "etcd_status"},
			agent:   agent,
		},
		{
			name:     "unknown action",
			payload:  map[string]any{"action": "docker_exec"},
			agent:    agent,
			wantCode: "CONFIG_INVALID",
		},
		{
			name:    "container read on any registered host",
			payload: map[string]any{"action": "container_list"},
			agent:   Agent{ID: "agt-load", Host: "192.168.91.201"},
		},
		{
			name:     "container write on unmapped host",
			writes:   true,
			payload:  map[string]any{"action": "container_restart", "target": "nginx", "reason": "window", "expected_state": "running"},
			agent:    Agent{ID: "agt-load", Host: "192.168.91.201"},
			wantCode: "TARGET_UNRESOLVED",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server := &Server{
				containerWrites: tc.writes,
				runs:            NewRunStore(t.TempDir()),
			}
			request := httptest.NewRequest(http.MethodPost, "/api/diag/action", nil)
			err := server.authorizeContainerControl(request, tc.agent, controlRequestBody(t, tc.payload))
			if tc.wantCode == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				return
			}
			if got := controlErrorCode(t, err); got != tc.wantCode {
				t.Fatalf("code = %q, want %q", got, tc.wantCode)
			}
		})
	}
}

func TestContainerWriteRequiresRunStoreAndNoActiveRun(t *testing.T) {
	agent := Agent{ID: "agt-103", Host: "10.19.174.103"}
	payload := map[string]any{
		"action":         "container_restart",
		"target":         "xd-sdp-controller",
		"reason":         "approved change window",
		"expected_state": "running",
	}

	withoutStore := &Server{containerWrites: true}
	request := httptest.NewRequest(http.MethodPost, "/api/diag/action", nil)
	err := withoutStore.authorizeContainerControl(request, agent, controlRequestBody(t, payload))
	if got := controlErrorCode(t, err); got != "RUN_CHECK_FAILED" {
		t.Fatalf("nil RunStore code = %q, want RUN_CHECK_FAILED", got)
	}

	store := NewRunStore(t.TempDir())
	runningRun(t, store, "run-active", "103")
	server := &Server{containerWrites: true, runs: store}
	err = server.authorizeContainerControl(request, agent, controlRequestBody(t, payload))
	if got := controlErrorCode(t, err); got != "RUN_ACTIVE" {
		t.Fatalf("active Run code = %q, want RUN_ACTIVE", got)
	}
	if !strings.Contains(err.Error(), "run-active") {
		t.Fatalf("RUN_ACTIVE must name the conflicting run: %v", err)
	}

	payload["action"] = "service_restart"
	err = server.authorizeContainerControl(request, agent, controlRequestBody(t, payload))
	if got := controlErrorCode(t, err); got != "RUN_ACTIVE" {
		t.Fatalf("legacy alias bypassed Run guard: %q", got)
	}

	idle := &Server{containerWrites: true, runs: NewRunStore(t.TempDir())}
	if err := idle.authorizeContainerControl(request, agent, controlRequestBody(t, payload)); err != nil {
		t.Fatalf("write should pass when no Run is active: %v", err)
	}
}

func TestContainerActionWarningShowsActiveRun(t *testing.T) {
	store := NewRunStore(t.TempDir())
	runningRun(t, store, "run-warning", "103")
	server := &Server{runs: store, agents: map[string]Agent{
		"agt-103": {ID: "agt-103", Host: "10.19.174.103"},
	}}

	warning := server.containerActionWarning("service_restart", "agt-103")
	if !strings.Contains(warning, "run-warning") || !strings.Contains(warning, "RUN_ACTIVE") {
		t.Fatalf("approval warning must name the conflict: %q", warning)
	}
	if got := server.containerActionWarning("container_start", "10.19.240.28"); !strings.Contains(got, "无法") {
		t.Fatalf("unmapped target must warn before approval: %q", got)
	}
}

func TestEnrichDiagControlBodyOverwritesUntrustedIdentity(t *testing.T) {
	agent := Agent{ID: "agt-103", Host: "10.19.174.103"}
	body := controlRequestBody(t, map[string]any{
		"action":         "container_restart",
		"target":         "xd-sdp-controller",
		"reason":         "approved change window",
		"expected_state": "running",
		"agent_id":       "agt-forged",
		"environment_id": "forged",
		"source":         "forged",
	})

	var payload map[string]any
	if err := json.Unmarshal(enrichDiagControlBody(agent, body), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["agent_id"] != agent.ID {
		t.Fatalf("agent_id = %v, want %s", payload["agent_id"], agent.ID)
	}
	if payload["environment_id"] != "103" {
		t.Fatalf("environment_id = %v, want 103", payload["environment_id"])
	}
	if payload["source"] != "mcp" {
		t.Fatalf("source = %v, want mcp", payload["source"])
	}
}
