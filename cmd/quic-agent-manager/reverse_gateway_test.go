package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"quic-loader/internal/agentgateway"
)

// awaitReverseSession waits for a long-poll handler to register its session.
// A fixed sleep raced the poll goroutine and failed intermittently under load,
// so these tests poll with a deadline instead.
func awaitReverseSession(t *testing.T, server *Server, agentID string) *reverseSession {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		server.mu.Lock()
		session := server.reverseSessions[agentID]
		server.mu.Unlock()
		if session != nil {
			return session
		}
		if time.Now().After(deadline) {
			t.Fatalf("reverse session for %s was not created within 5s", agentID)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestReverseDispatcherRoundTrip(t *testing.T) {
	server := &Server{
		agents:          map[string]Agent{},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	session := server.touchReverseSession("agt-1", "")
	server.agents["agt-1"] = Agent{ID: "agt-1", BaseURL: "reverse://agt-1", Transport: "reverse", Status: "online"}
	done := make(chan struct{})
	go func() {
		command := <-session.Commands
		server.mu.Lock()
		channel := server.reversePending[command.ID]
		server.mu.Unlock()
		channel <- agentgateway.CommandResult{
			ProtocolVersion: agentgateway.ProtocolVersionV1,
			AgentID:         "agt-1",
			SessionID:       session.ID,
			CommandID:       command.ID,
			StatusCode:      http.StatusCreated,
			Body:            []byte(`{"ok":true}`),
		}
		close(done)
	}()
	response, err := server.dispatchAgentRequest(server.agents["agt-1"], http.MethodPost, "/api/run/start", nil, []byte(`{}`), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	<-done
	if response.StatusCode != http.StatusCreated || string(response.Body) != `{"ok":true}` {
		t.Fatalf("unexpected reverse response: %+v", response)
	}
}

func TestReversePollRedeliversCommandUntilAcknowledged(t *testing.T) {
	server := &Server{
		agents:          map[string]Agent{"agt-1": {ID: "agt-1", BaseURL: "reverse://agt-1", Transport: "reverse", AuthToken: "token"}},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	session := server.touchReverseSession("agt-1", "")
	session.Commands <- agentgateway.Command{ID: "first", Method: http.MethodGet, Path: "/health", ExpiresAt: time.Now().Add(time.Minute)}
	session.Commands <- agentgateway.Command{ID: "second", Method: http.MethodGet, Path: "/health", ExpiresAt: time.Now().Add(time.Minute)}

	poll := func(ack string) agentgateway.PollResponse {
		body, err := json.Marshal(agentgateway.PollRequest{
			ProtocolVersion: agentgateway.ProtocolVersionV1,
			AgentID:         "agt-1", SessionID: session.ID, AuthToken: "token", AckCommandID: ack,
		})
		if err != nil {
			t.Fatal(err)
		}
		recorder := httptest.NewRecorder()
		server.handleReversePoll(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body)))
		if recorder.Code != http.StatusOK {
			t.Fatalf("poll failed: status=%d body=%s", recorder.Code, recorder.Body.String())
		}
		var response agentgateway.PollResponse
		if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		return response
	}

	first := poll("")
	redelivered := poll("")
	second := poll("first")
	if first.Command == nil || first.Command.ID != "first" || redelivered.Command == nil || redelivered.Command.ID != "first" {
		t.Fatalf("unacknowledged command was not redelivered: first=%+v redelivered=%+v", first.Command, redelivered.Command)
	}
	if second.Command == nil || second.Command.ID != "second" {
		t.Fatalf("acknowledged command blocked the queue: %+v", second.Command)
	}
}

func TestUpsertReverseSnapshotPreservesHealthFieldsOnIdentityOnlyPoll(t *testing.T) {
	server := &Server{
		agents: map[string]Agent{
			"agt-1": {
				ID:               "agt-1",
				BaseURL:          "reverse://agt-1",
				AgentPort:        18082,
				Transport:        "reverse",
				DisplayName:      "业务节点-201",
				AllowedRoles:     []string{"load_generator"},
				Labels:           map[string]string{"zone": "a"},
				AuthToken:        "token-1",
				Version:          "0.6.6",
				Capabilities:     []string{"resource_prometheus", "reverse_channel"},
				CapabilityStatus: map[string]any{"resource_prometheus": map[string]any{"ok": true}},
				NamespaceMode:    true,
				WGLoader:         true,
				Iperf3Available:  true,
				OS:               "linux",
				Arch:             "amd64",
			},
		},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	session := server.touchReverseSession("agt-1", "")
	server.upsertReverseSnapshot("agt-1", "token-1", session, map[string]any{
		"version": "0.6.6",
		"name":    "sdp-agent-worker-01",
	})
	server.mu.Lock()
	got := server.agents["agt-1"]
	server.mu.Unlock()
	if got.AgentPort != 18082 {
		t.Fatalf("listener port cleared by identity-only poll: %d", got.AgentPort)
	}
	if len(got.Capabilities) != 2 || got.Capabilities[0] != "resource_prometheus" {
		t.Fatalf("capabilities cleared by identity-only poll: %#v", got.Capabilities)
	}
	if got.CapabilityStatus == nil {
		t.Fatal("capability_status cleared by identity-only poll")
	}
	if !got.NamespaceMode || !got.WGLoader || !got.Iperf3Available || got.OS != "linux" || got.Arch != "amd64" {
		t.Fatalf("health fields cleared by identity-only poll: %+v", got)
	}
	if len(got.AllowedRoles) != 1 || got.AllowedRoles[0] != "load_generator" || got.Labels["zone"] != "a" || got.DisplayName != "业务节点-201" {
		t.Fatalf("policy metadata not preserved: %+v", got)
	}
}

func TestUpsertReverseSnapshotAcceptsFullCapabilitySnapshot(t *testing.T) {
	server := &Server{
		agents: map[string]Agent{
			"agt-2": {
				ID:           "agt-2",
				BaseURL:      "reverse://agt-2",
				AgentPort:    18080,
				Transport:    "reverse",
				AuthToken:    "token-2",
				Capabilities: []string{"old_capability"},
			},
		},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	session := server.touchReverseSession("agt-2", "")
	server.upsertReverseSnapshot("agt-2", "token-2", session, map[string]any{
		"agent_port":     18082,
		"version":        "0.6.6",
		"capabilities":   []string{"resource_prometheus", "reverse_channel"},
		"namespace_mode": true,
	})
	server.mu.Lock()
	got := server.agents["agt-2"]
	server.mu.Unlock()
	if got.AgentPort != 18082 {
		t.Fatalf("full snapshot did not update listener port: %d", got.AgentPort)
	}
	if len(got.Capabilities) != 2 || got.Capabilities[0] != "resource_prometheus" {
		t.Fatalf("full snapshot did not replace capabilities: %#v", got.Capabilities)
	}
	if !got.NamespaceMode {
		t.Fatal("full snapshot did not apply namespace_mode")
	}
}

func TestReversePollRegistersStableAgent(t *testing.T) {
	// authorizeReverseAgent no longer default-allows an unknown agent_id when no
	// enrollment token is configured, so a first-time poll must present one.
	server := &Server{
		agents:          map[string]Agent{},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		enrollmentToken: "enroll-stable",
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	body, _ := json.Marshal(agentgateway.PollRequest{
		ProtocolVersion: agentgateway.ProtocolVersionV1,
		AgentID:         "agt-stable",
		AuthToken:       "enroll-stable",
		Agent: map[string]any{
			"version":       expectedLocalAgentVersion,
			"display_name":  "collector-1",
			"capabilities":  []string{"resource_prometheus", "reverse_channel"},
			"allowed_roles": []string{"monitor_collector"},
		},
	})
	request := httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body))
	recorder := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		server.handleReversePoll(recorder, request)
		close(done)
	}()
	session := awaitReverseSession(t, server, "agt-stable")
	server.mu.Lock()
	agent := server.agents["agt-stable"]
	server.mu.Unlock()
	if agent.ID != "agt-stable" || agent.Transport != "reverse" || agent.BaseURL != "reverse://agt-stable" {
		t.Fatalf("unexpected registered Agent: %+v", agent)
	}
	session.Commands <- agentgateway.Command{ID: "finish", Method: "GET", Path: "/health", ExpiresAt: time.Now().Add(time.Second)}
	<-done
}

func TestReversePollMigratesOfflineAgentWhenHostChangedButNameStable(t *testing.T) {
	// A reinstall can make the Agent self-report a different host (e.g. a
	// tunnel masquerade address). The hostname-derived Name survives the
	// reinstall, so the stale offline record must still be migrated instead of
	// lingering as a ghost entry in the terminal list.
	server := &Server{
		agents: map[string]Agent{
			"agt-old": {
				ID:           "agt-old",
				BaseURL:      "reverse://agt-old",
				Transport:    "reverse",
				Name:         "jmeter-slave-201",
				DisplayName:  "业务节点-201",
				Host:         "10.253.0.173",
				AllowedRoles: []string{"load_generator"},
				Status:       "offline",
				AuthToken:    "old-token",
			},
		},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		enrollmentToken: "enroll-stable",
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	body, _ := json.Marshal(agentgateway.PollRequest{
		ProtocolVersion: agentgateway.ProtocolVersionV1,
		AgentID:         "agt-new",
		AuthToken:       "enroll-stable",
		Agent: map[string]any{
			"host":         "192.168.91.201",
			"name":         "jmeter-slave-201",
			"display_name": "业务节点-201",
			"version":      expectedLocalAgentVersion,
		},
	})
	recorder := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		server.handleReversePoll(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body)))
		close(done)
	}()
	session := awaitReverseSession(t, server, "agt-new")
	session.Commands <- agentgateway.Command{ID: "finish", Method: http.MethodGet, Path: "/health", ExpiresAt: time.Now().Add(time.Second)}
	<-done

	server.mu.Lock()
	defer server.mu.Unlock()
	if _, exists := server.agents["agt-old"]; exists {
		t.Fatal("stale offline Agent record with a changed host was not migrated by name")
	}
	got, exists := server.agents["agt-new"]
	if !exists {
		t.Fatal("migrated Agent record is missing")
	}
	if got.Name != "jmeter-slave-201" {
		t.Fatalf("stable Agent name was not carried over: %q", got.Name)
	}
}

func TestReversePollMigratesOfflineAgentAfterIdentityReset(t *testing.T) {
	server := &Server{
		agents: map[string]Agent{
			"agt-old": {
				ID:           "agt-old",
				BaseURL:      "reverse://agt-old",
				Transport:    "reverse",
				DisplayName:  "业务节点-201",
				Host:         "192.168.91.201",
				AllowedRoles: []string{"load_generator"},
				Labels:       map[string]string{"zone": "a"},
				Status:       "offline",
				AuthToken:    "old-token",
				LastError:    "reverse Agent session heartbeat timed out",
			},
		},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		enrollmentToken: "enroll-stable",
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	body, _ := json.Marshal(agentgateway.PollRequest{
		ProtocolVersion: agentgateway.ProtocolVersionV1,
		AgentID:         "agt-new",
		AuthToken:       "enroll-stable",
		Agent: map[string]any{
			"host":         "192.168.91.201",
			"display_name": "业务节点-201",
			"version":      expectedLocalAgentVersion,
		},
	})
	recorder := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		server.handleReversePoll(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body)))
		close(done)
	}()
	session := awaitReverseSession(t, server, "agt-new")
	session.Commands <- agentgateway.Command{ID: "finish", Method: http.MethodGet, Path: "/health", ExpiresAt: time.Now().Add(time.Second)}
	<-done

	server.mu.Lock()
	defer server.mu.Unlock()
	if _, exists := server.agents["agt-old"]; exists {
		t.Fatal("old reverse Agent record was not migrated")
	}
	got, exists := server.agents["agt-new"]
	if !exists {
		t.Fatal("migrated reverse Agent record is missing")
	}
	if got.DisplayName != "业务节点-201" || got.Host != "192.168.91.201" || got.BaseURL != "reverse://agt-new" {
		t.Fatalf("Manager-owned Agent metadata was not preserved: %+v", got)
	}
	if len(got.AllowedRoles) != 1 || got.AllowedRoles[0] != "load_generator" || got.Labels["zone"] != "a" {
		t.Fatalf("Agent policy metadata was not preserved: %+v", got)
	}
	if got.AuthToken == "" || got.AuthToken == "enroll-stable" || got.AuthToken == "old-token" {
		t.Fatalf("Agent token was not rotated after identity migration: %q", got.AuthToken)
	}
}

func TestReversePollPreservesManagerDisplayName(t *testing.T) {
	// Seeded with a persisted AuthToken, as a real already-enrolled Agent would
	// have from its first poll; authorizeReverseAgent requires it to match on
	// every subsequent poll now that an empty stored token no longer means
	// "allow any presented credential".
	server := &Server{
		agents:          map[string]Agent{"agt-renamed": {ID: "agt-renamed", BaseURL: "reverse://agt-renamed", Transport: "reverse", DisplayName: "业务节点-01", AuthToken: "agt-renamed-token"}},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	body, _ := json.Marshal(agentgateway.PollRequest{
		ProtocolVersion: agentgateway.ProtocolVersionV1,
		AgentID:         "agt-renamed",
		AuthToken:       "agt-renamed-token",
		Agent:           map[string]any{"display_name": "sdp-agent-worker-01"},
	})
	recorder := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		server.handleReversePoll(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body)))
		close(done)
	}()
	session := awaitReverseSession(t, server, "agt-renamed")
	session.Commands <- agentgateway.Command{ID: "finish", Method: http.MethodGet, Path: "/health", ExpiresAt: time.Now().Add(time.Second)}
	<-done
	server.mu.Lock()
	got := server.agents["agt-renamed"].DisplayName
	server.mu.Unlock()
	if got != "业务节点-01" {
		t.Fatalf("manager display name was overwritten: %q", got)
	}
}

func TestReversePollMigratesLegacyDefaultDisplayName(t *testing.T) {
	// Seeded with a persisted AuthToken for the same reason as
	// TestReversePollPreservesManagerDisplayName above.
	server := &Server{
		agents:          map[string]Agent{"agt-legacy": {ID: "agt-legacy", BaseURL: "reverse://agt-legacy", Transport: "reverse", DisplayName: "jmeter-slave-201", AuthToken: "agt-legacy-token"}},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	body, _ := json.Marshal(agentgateway.PollRequest{
		ProtocolVersion: agentgateway.ProtocolVersionV1,
		AgentID:         "agt-legacy",
		AuthToken:       "agt-legacy-token",
		Agent:           map[string]any{"display_name": "jmeter-slave-201"},
	})
	recorder := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		server.handleReversePoll(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body)))
		close(done)
	}()
	session := awaitReverseSession(t, server, "agt-legacy")
	session.Commands <- agentgateway.Command{ID: "finish", Method: http.MethodGet, Path: "/health", ExpiresAt: time.Now().Add(time.Second)}
	<-done
	server.mu.Lock()
	got := server.agents["agt-legacy"].DisplayName
	server.mu.Unlock()
	if got != "sdp-agent-slave-201" {
		t.Fatalf("legacy display name was not migrated: %q", got)
	}
}

func TestReverseEnrollmentExchangesDedicatedAgentToken(t *testing.T) {
	server := &Server{
		agents:          map[string]Agent{},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		enrollmentToken: "enroll-only",
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	wrongBody, _ := json.Marshal(agentgateway.PollRequest{ProtocolVersion: agentgateway.ProtocolVersionV1, AgentID: "agt-new", AuthToken: "wrong"})
	wrong := httptest.NewRecorder()
	server.handleReversePoll(wrong, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(wrongBody)))
	if wrong.Code != http.StatusUnauthorized {
		t.Fatalf("wrong enrollment status=%d body=%s", wrong.Code, wrong.Body.String())
	}
	body, _ := json.Marshal(agentgateway.PollRequest{ProtocolVersion: agentgateway.ProtocolVersionV1, AgentID: "agt-new", AuthToken: "enroll-only"})
	recorder := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		server.handleReversePoll(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body)))
		close(done)
	}()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		server.mu.Lock()
		session := server.reverseSessions["agt-new"]
		server.mu.Unlock()
		if session != nil {
			session.Commands <- agentgateway.Command{ID: "finish", Method: http.MethodGet, Path: "/health", ExpiresAt: time.Now().Add(time.Second)}
			break
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("reverse enrollment poll did not return")
	}
	var response agentgateway.PollResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.IssuedAuthToken == "" || response.IssuedAuthToken == "enroll-only" {
		t.Fatalf("expected dedicated issued token, got %q", response.IssuedAuthToken)
	}
	server.mu.Lock()
	agent := server.agents["agt-new"]
	server.mu.Unlock()
	if agent.AuthToken != response.IssuedAuthToken || !server.authorizeReverseAgent("agt-new", response.IssuedAuthToken) {
		t.Fatalf("issued token was not persisted: %+v", agent)
	}
}

func TestReverseCredentialResetAllowsStaleAgentToReconnect(t *testing.T) {
	server := &Server{
		agents: map[string]Agent{
			"agt-stale": {
				ID:           "agt-stale",
				BaseURL:      "reverse://agt-stale",
				Transport:    "reverse",
				AuthToken:    "manager-stale-token",
				DisplayName:  "sdp-agent-slave-201",
				AllowedRoles: []string{"load_generator"},
				Labels:       map[string]string{"zone": "load-a"},
			},
		},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	reset := httptest.NewRecorder()
	server.handleReverseCredentialReset(reset, httptest.NewRequest(http.MethodPost, "/api/agent/reverse-credential/reset", bytes.NewBufferString(`{"id":"agt-stale"}`)))
	if reset.Code != http.StatusOK {
		t.Fatalf("reset status=%d body=%s", reset.Code, reset.Body.String())
	}
	if token := server.agents["agt-stale"].AuthToken; token != "" {
		t.Fatalf("stale token was not cleared: %q", token)
	}
	body, _ := json.Marshal(agentgateway.PollRequest{ProtocolVersion: agentgateway.ProtocolVersionV1, AgentID: "agt-stale", AuthToken: "agent-persisted-token"})
	poll := httptest.NewRecorder()
	server.handleReversePoll(poll, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body)))
	if poll.Code != http.StatusOK {
		t.Fatalf("reconnect status=%d body=%s", poll.Code, poll.Body.String())
	}
	var response agentgateway.PollResponse
	if err := json.Unmarshal(poll.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.IssuedAuthToken == "" || response.IssuedAuthToken == "agent-persisted-token" {
		t.Fatalf("expected a new credential, got %q", response.IssuedAuthToken)
	}
	got := server.agents["agt-stale"]
	if got.AuthToken != response.IssuedAuthToken || got.DisplayName != "sdp-agent-slave-201" || got.Labels["zone"] != "load-a" || len(got.AllowedRoles) != 1 {
		t.Fatalf("credential reset did not preserve metadata: %+v", got)
	}
}

// TestReversePollRejectsUnknownAgentWithoutEnrollmentToken guards against the
// authorizeReverseAgent default-allow regression: without an enrollment token
// configured, and without any prior handleReverseCredentialReset for this
// specific agent_id, an unknown agent_id must not be able to register itself
// just by presenting an empty or arbitrary credential.
func TestReversePollRejectsUnknownAgentWithoutEnrollmentToken(t *testing.T) {
	server := &Server{
		agents:          map[string]Agent{},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	body, _ := json.Marshal(agentgateway.PollRequest{ProtocolVersion: agentgateway.ProtocolVersionV1, AgentID: "agt-stranger", AuthToken: ""})
	recorder := httptest.NewRecorder()
	server.handleReversePoll(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/session/poll", bytes.NewReader(body)))
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("expected unauthorized, got status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	server.mu.Lock()
	_, registered := server.agents["agt-stranger"]
	server.mu.Unlock()
	if registered {
		t.Fatal("unknown agent should not have been registered without a valid credential")
	}
}

// TestReverseResultRejectsForgedCommandResult guards against the missing
// authentication on handleReverseResult: a caller who guesses or observes a
// live command_id/session_id must not be able to post a forged result without
// the Agent's credential.
func TestReverseResultRejectsForgedCommandResult(t *testing.T) {
	server := &Server{
		agents:          map[string]Agent{"agt-1": {ID: "agt-1", BaseURL: "reverse://agt-1", Transport: "reverse", AuthToken: "agt-1-token"}},
		reverseSessions: map[string]*reverseSession{},
		reversePending:  map[string]chan agentgateway.CommandResult{},
		bundleDir:       t.TempDir(),
		storePath:       t.TempDir() + "/agents.json",
	}
	session := server.touchReverseSession("agt-1", "")
	responseChannel := make(chan agentgateway.CommandResult, 1)
	server.mu.Lock()
	server.reversePending["command-1"] = responseChannel
	server.mu.Unlock()
	body, _ := json.Marshal(agentgateway.CommandResult{
		ProtocolVersion: agentgateway.ProtocolVersionV1,
		AgentID:         "agt-1",
		SessionID:       session.ID,
		CommandID:       "command-1",
		AuthToken:       "wrong-token",
		StatusCode:      http.StatusOK,
	})
	recorder := httptest.NewRecorder()
	server.handleReverseResult(recorder, httptest.NewRequest(http.MethodPost, "/api/agent/session/result", bytes.NewReader(body)))
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("expected unauthorized, got status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	select {
	case <-responseChannel:
		t.Fatal("forged result must not be delivered to the pending command")
	default:
	}
}
