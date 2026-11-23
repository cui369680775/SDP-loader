package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// A write action without a reason must be rejected by the adapter itself.
// Relying on the Agent to reject it would mean the audit log learns about
// half-formed attempts, and the caller gets a 400 from a remote host instead
// of a precise local error.
func TestDiagActionRequiresReasonForWrites(t *testing.T) {
	posts := 0
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/agent/proxy" {
			posts++
		}
		_, _ = w.Write([]byte(`{"agents":[]}`))
	})
	for _, action := range []string{"container_restart", "container_stop", "container_start", "service_restart", "service_stop", "service_start", "compose_up", "etcd_compact", "etcd_defrag", "etcd_disarm"} {
		isErr, payload := callTool(t, server, "diag.action", map[string]any{
			"agent":  "10.19.240.28",
			"action": action,
		})
		if !isErr {
			t.Fatalf("%s without reason must fail", action)
		}
		if payload["error"] != "CONFIG_INVALID" {
			t.Fatalf("%s: wrong code %v", action, payload["error"])
		}
	}
	if posts != 0 {
		t.Fatalf("rejected calls must never reach the Manager, got %d proxy calls", posts)
	}
}

func TestDiagActionContainerWritesDisabledByDefault(t *testing.T) {
	called := false
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		called = true
		http.Error(w, "must not be called", http.StatusInternalServerError)
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":          "10.19.240.28",
		"action":         "container_restart",
		"target":         "xd-sdp-controller",
		"reason":         "approved change window",
		"expected_state": "running",
	})
	if !isErr || payload["error"] != "WRITE_DISABLED" {
		t.Fatalf("disabled container writes must fail locally: %v", payload)
	}
	if called {
		t.Fatal("disabled write reached the Manager")
	}
}

func TestDiagActionContainerWriteRequiresExpectedState(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Fatalf("invalid write must not reach the Manager: %s", r.URL.Path)
	})
	server.SetContainerWrites(true)
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":  "10.19.240.28",
		"action": "container_restart",
		"target": "xd-sdp-controller",
		"reason": "approved change window",
	})
	if !isErr || payload["error"] != "CONFIG_INVALID" {
		t.Fatalf("missing expected_state must fail: %v", payload)
	}
}

func TestDiagActionContainerAliasUsesCanonicalGuard(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Fatalf("disabled alias must not reach the Manager: %s", r.URL.Path)
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":          "10.19.240.28",
		"action":         "service_restart",
		"target":         "xd-sdp-controller",
		"reason":         "approved change window",
		"expected_state": "running",
	})
	if !isErr || payload["error"] != "WRITE_DISABLED" {
		t.Fatalf("legacy alias bypassed the canonical write guard: %v", payload)
	}
}

func TestDiagActionRejectsUnknownAction(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Fatalf("unknown action must not reach the Manager: %s", r.URL.Path)
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":  "10.19.240.28",
		"action": "rm_rf",
		"reason": "x",
	})
	if !isErr {
		t.Fatal("unknown action must be rejected")
	}
	message := strings.ToLower(strings.TrimSpace(fmtAny(payload["message"])))
	if !strings.Contains(message, "unknown diag action") {
		t.Fatalf("unhelpful message: %v", payload["message"])
	}
	if !strings.Contains(message, "service_restart") {
		t.Fatalf("error must list the allowlist, got: %v", payload["message"])
	}
}

func TestDiagActionRejectsAgentNameAsContainerReadTarget(t *testing.T) {
	proxyCalls := 0
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/list":
			_, _ = w.Write([]byte(`{"agents":[{"id":"agt-201","host":"192.0.2.201","name":"jmeter-slave-201","status":"online"}]}`))
		case "/api/agent/proxy":
			proxyCalls++
			t.Fatal("Agent identity must not be forwarded as a container target")
		default:
			http.NotFound(w, r)
		}
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent": "192.0.2.201", "action": "container_read",
		"target": "jmeter-slave-201", "command": "loadavg",
	})
	if !isErr || payload["error"] != "INVALID_TARGET" {
		t.Fatalf("expected targeted invalid-container error, got %v", payload)
	}
	if proxyCalls != 0 {
		t.Fatalf("invalid target reached Agent proxy %d times", proxyCalls)
	}
}

func TestDiagActionHostReadDoesNotRequireContainer(t *testing.T) {
	var proxyBody map[string]any
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/list":
			_, _ = w.Write([]byte(`{"agents":[{"id":"agt-201","host":"192.0.2.201","status":"online"}]}`))
		case "/api/agent/proxy":
			var envelope map[string]any
			_ = json.NewDecoder(r.Body).Decode(&envelope)
			_ = json.Unmarshal([]byte(fmtAny(envelope["body"])), &proxyBody)
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			http.NotFound(w, r)
		}
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent": "192.0.2.201", "action": "host_read", "command": "mem",
	})
	if isErr {
		t.Fatalf("host_read must be accepted for a bare-metal Agent: %v", payload)
	}
	if proxyBody["action"] != "host_read" || proxyBody["command"] != "mem" || proxyBody["target"] != nil {
		t.Fatalf("unexpected host_read payload: %#v", proxyBody)
	}
}

// A bad diag.action argument has nothing to do with the environment contract.
// Sending the caller to env.validate would waste a round trip and imply the
// ports or the ladder are wrong, which is how a healthy host gets "fixed".
func TestDiagActionErrorsDoNotPointAtEnvValidate(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Fatalf("local validation failures must not reach the Manager: %s", r.URL.Path)
	})
	cases := []map[string]any{
		{"agent": "10.19.240.28", "action": "rm_rf"},
		{"agent": "10.19.240.28", "action": "service_restart", "target": "xd-sdp-admin"},
	}
	for _, args := range cases {
		isErr, payload := callTool(t, server, "diag.action", args)
		if !isErr {
			t.Fatalf("%v must fail", args)
		}
		actions, _ := payload["next_actions"].([]any)
		if len(actions) == 0 {
			t.Fatalf("%v: next_actions must not be empty", args)
		}
		for _, action := range actions {
			if strings.Contains(fmtAny(action), "env.validate") {
				t.Fatalf("%v: diag.action failure must not advise env.validate, got %q", args, fmtAny(action))
			}
		}
	}
}

// The reason hint has to name the field to add, otherwise the caller retries
// the same body and sees the same rejection.
func TestDiagActionReasonHintNamesTheField(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Fatalf("must not reach the Manager: %s", r.URL.Path)
	})
	_, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":  "10.19.240.28",
		"action": "service_stop",
	})
	joined := strings.Join(stringSlice(payload["next_actions"]), " | ")
	if !strings.Contains(joined, "reason") {
		t.Fatalf("next_actions must tell the caller to supply reason, got: %v", joined)
	}
}

func fmtAny(value any) string {
	text, _ := value.(string)
	return text
}

func stringSlice(value any) []string {
	items, _ := value.([]any)
	out := make([]string, 0, len(items))
	for _, item := range items {
		out = append(out, fmtAny(item))
	}
	return out
}

// Read-only actions must not require a reason: diag.collect style probing is
// how an operator gathers evidence before deciding to change anything.
func TestDiagActionAllowsReadWithoutReason(t *testing.T) {
	var received map[string]any
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/list":
			_, _ = w.Write([]byte(`{"agents":[{"id":"agt-28","host":"10.19.240.28","display_name":"28","status":"online"}]}`))
		case "/api/agent/proxy":
			var envelope map[string]any
			_ = json.NewDecoder(r.Body).Decode(&envelope)
			_ = json.Unmarshal([]byte(fmtAny(envelope["body"])), &received)
			_, _ = w.Write([]byte(`{"action":"service_status","exit_code":0,"output":"running","audit_id":"aud-1"}`))
		default:
			http.NotFound(w, r)
		}
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":  "10.19.240.28",
		"action": "service_status",
		"target": "zts-sdp-ace",
	})
	if isErr {
		t.Fatalf("read action rejected: %v", payload)
	}
	if received["action"] != "service_status" || received["target"] != "zts-sdp-ace" {
		t.Fatalf("payload not forwarded: %v", received)
	}
	if received["operator"] != "agent" {
		t.Fatalf("default operator missing: %v", received)
	}
	if payload["audit_id"] != "aud-1" {
		t.Fatalf("audit id must surface to the caller: %v", payload)
	}
	if payload["write"] != false {
		t.Fatalf("service_status is not a write action: %v", payload)
	}
}

func TestDiagActionContainerWriteForwardsExpectedState(t *testing.T) {
	var received map[string]any
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/list":
			_, _ = w.Write([]byte(`{"agents":[{"id":"agt-sdp","host":"10.19.174.103","status":"online"}]}`))
		case "/api/agent/proxy":
			var envelope map[string]any
			_ = json.NewDecoder(r.Body).Decode(&envelope)
			_ = json.Unmarshal([]byte(fmtAny(envelope["body"])), &received)
			_, _ = w.Write([]byte(`{"action":"container_restart","exit_code":0,"audit_id":"aud-1","verified":true}`))
		default:
			http.NotFound(w, r)
		}
	})
	server.SetContainerWrites(true)
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":          "10.19.174.103",
		"action":         "service_restart",
		"target":         "xd-sdp-controller",
		"reason":         "approved change window",
		"expected_state": "running",
		"ticket":         "CHG-1",
	})
	if isErr {
		t.Fatalf("authorized container write failed: %v", payload)
	}
	if received["action"] != "service_restart" || received["expected_state"] != "running" {
		t.Fatalf("expected_state not forwarded under the legacy action name: %v", received)
	}
	if payload["canonical_action"] != "container_restart" {
		t.Fatalf("canonical action missing: %v", payload)
	}
}

func TestDiagActionReturnsAgentFailureOutputInsteadOfInvalidRequest(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/list":
			_, _ = w.Write([]byte(`{"agents":[{"id":"agt-28","host":"10.19.240.28","status":"online"}]}`))
		case "/api/agent/proxy":
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"action":"container_inspect","target":"coredns","command":"docker inspect --format container-config coredns","exit_code":1,"output":"Error: No such object: coredns"}`))
		default:
			http.NotFound(w, r)
		}
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":  "10.19.240.28",
		"action": "container_inspect",
		"target": "coredns",
	})
	if isErr {
		t.Fatalf("an executed-but-failed diagnostic is data, not a contract error: %v", payload)
	}
	if payload["ok"] != false || payload["exit_code"] != float64(1) {
		t.Fatalf("failure fields missing: %v", payload)
	}
	output := fmtAny(payload["output"])
	if !strings.Contains(output, "No such object") {
		t.Fatalf("docker error lost: %v", payload)
	}
}

func TestDiagActionReportsOutdatedAgentInsteadOfRetryingUnknownAction(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/list":
			_, _ = w.Write([]byte(`{"agents":[{"id":"agt-28","host":"10.19.240.28","status":"online"}]}`))
		case "/api/agent/proxy":
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"未知动作 \"host_read\"，可用: container_list, container_status"}`))
		default:
			http.NotFound(w, r)
		}
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":   "10.19.240.28",
		"action":  "host_read",
		"command": "cpu",
	})
	if !isErr {
		t.Fatalf("an outdated Agent must be a blocking error: %v", payload)
	}
	if payload["error"] != "AGENT_OUTDATED" {
		t.Fatalf("error code = %v, want AGENT_OUTDATED", payload["error"])
	}
	joined := strings.Join(stringSlice(payload["next_actions"]), " | ")
	if !strings.Contains(joined, "update") {
		t.Fatalf("next_actions must tell the caller to update the Agent: %v", joined)
	}
}

// The reverse channel is the only reachable path from outside the SUT network,
// so the tool must dispatch on the Agent id, not on a direct host URL.
func TestDiagActionDispatchesOverReverseChannel(t *testing.T) {
	var target string
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/list":
			_, _ = w.Write([]byte(`{"agents":[{"id":"agt-28","host":"10.19.240.28","status":"online"}]}`))
		case "/api/agent/proxy":
			var envelope map[string]any
			_ = json.NewDecoder(r.Body).Decode(&envelope)
			target = fmtAny(envelope["target_url"])
			_, _ = w.Write([]byte(`{"ok":true}`))
		}
	})
	callTool(t, server, "diag.action", map[string]any{
		"agent":  "10.19.240.28",
		"action": "port_probe",
		"port":   22,
	})
	if target != "reverse://agt-28/api/diag/action" {
		t.Fatalf("must dispatch over the reverse channel, got %q", target)
	}
}

func TestResolveAgentRefAcceptsTerminalManagementBaseURL(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"agents":[{"id":"agt-demo","host":"192.0.2.10","base_url":"http://192.0.2.10:18080/","display_name":"demo-agent","status":"online"}]}`))
	})
	id, host, err := server.resolveAgentRef(context.Background(), "http://192.0.2.10:18080")
	if err != nil {
		t.Fatalf("base_url should resolve to the registered Agent: %v", err)
	}
	if id != "agt-demo" || host != "192.0.2.10" {
		t.Fatalf("resolved (%s, %s), want (agt-demo, 192.0.2.10)", id, host)
	}
}

func TestResolveAgentRefNumericAlias(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"agents":[{"id":"agt-201","host":"192.0.2.201","status":"online"},{"id":"agt-other","host":"192.0.2.202","status":"online"}]}`))
	})
	id, host, err := server.resolveAgentRef(context.Background(), "201")
	if err != nil || id != "agt-201" || host != "192.0.2.201" {
		t.Fatalf("numeric alias resolved (%s, %s, %v)", id, host, err)
	}
}

func TestResolveAgentRefRejectsAmbiguousNumericAlias(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"agents":[{"id":"agt-a","host":"192.0.2.201","status":"online"},{"id":"agt-b","host":"198.51.100.201","status":"online"}]}`))
	})
	_, _, err := server.resolveAgentRef(context.Background(), "201")
	apiErr, ok := err.(*APIError)
	if !ok || apiErr.Code != "AMBIGUOUS_AGENT" {
		t.Fatalf("expected ambiguous agent error, got %v", err)
	}
}

func TestDiagActionRejectsOfflineAgent(t *testing.T) {
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"agents":[{"id":"agt-28","host":"10.19.240.28","status":"offline"}]}`))
	})
	isErr, payload := callTool(t, server, "diag.action", map[string]any{
		"agent":  "10.19.240.28",
		"action": "service_status",
	})
	if !isErr || payload["error"] != "AGENT_UNAVAILABLE" {
		t.Fatalf("offline agent must be reported as unavailable: %v", payload)
	}
	if payload["retryable"] != true {
		t.Fatalf("a temporarily offline Agent is retryable: %v", payload)
	}
}

// Design doc §8 requires a machine-readable playbook, not just a boolean.
func TestErrorsCarryNextActions(t *testing.T) {
	cases := map[string]string{
		"LEASE_HELD":          "run.status",
		"MANAGER_UNREACHABLE": "18081",
		"INVALID_SPEC":        "env.validate",
		"CLEANUP_INCOMPLETE":  "finalize",
	}
	for code, want := range cases {
		actions := nextActions(code)
		if len(actions) == 0 {
			t.Fatalf("%s has no next_actions", code)
		}
		joined := strings.ToLower(strings.Join(actions, " | "))
		if !strings.Contains(joined, strings.ToLower(want)) {
			t.Fatalf("%s next_actions should mention %q, got %v", code, want, actions)
		}
	}
}

func TestErrorPayloadIncludesNextActions(t *testing.T) {
	result := errorResult("LEASE_HELD", "103 is held")
	var payload map[string]any
	_ = json.Unmarshal([]byte(result.Content[0].Text), &payload)
	actions, ok := payload["next_actions"].([]any)
	if !ok || len(actions) == 0 {
		t.Fatalf("next_actions missing from error payload: %v", payload)
	}
}

// DSH sanitises dots and appends a hash, so "diag.action" would surface as
// "mcp__sdp_perf__diag_action_1c768755b6ed". Underscore mode keeps the
// advertised name short and predictable.
func TestToolNameStyleUnderscore(t *testing.T) {
	server := NewServer(NewManagerClient("http://127.0.0.1:1"))
	if err := server.applyToolNameStyle("underscore"); err != nil {
		t.Fatal(err)
	}
	if _, ok := server.funcs["diag_action"]; !ok {
		t.Fatalf("underscore alias missing; have %v", server.order)
	}
	if _, ok := server.funcs["env_list"]; !ok {
		t.Fatalf("env_list missing; have %v", server.order)
	}
	// The dotted spelling must stay callable so flipping the flag does not
	// break a caller that already holds the old name.
	if _, ok := server.funcs["diag.action"]; !ok {
		t.Fatal("dotted alias must remain callable")
	}
	for _, name := range server.order {
		if strings.Contains(name, ".") {
			t.Fatalf("advertised list still contains a dot: %q", name)
		}
	}
	if len(server.order) != 18 {
		t.Fatalf("expected 18 advertised tools, got %d", len(server.order))
	}
}

func TestToolNameStyleRejectsUnknown(t *testing.T) {
	server := NewServer(NewManagerClient("http://127.0.0.1:1"))
	if err := server.applyToolNameStyle("camelCase"); err == nil {
		t.Fatal("unknown style must be rejected instead of silently ignored")
	}
	if err := server.applyToolNameStyle("dotted"); err != nil {
		t.Fatalf("dotted is the default and must be accepted: %v", err)
	}
}
