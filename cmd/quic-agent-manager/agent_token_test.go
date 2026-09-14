package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
