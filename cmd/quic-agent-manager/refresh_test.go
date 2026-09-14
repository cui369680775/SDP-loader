package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleRefreshCommitsHealthBeforeReturning(t *testing.T) {
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok","version":"0.5.44"}`))
	}))
	defer remote.Close()

	server := &Server{
		agents: map[string]Agent{
			"agent-1": {ID: "agent-1", BaseURL: remote.URL, Status: "offline"},
		},
		bundleDir: t.TempDir(),
	}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/agent/refresh", nil)

	server.handleRefresh(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("refresh status = %d, want 200", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), `"refreshing":false`) {
		t.Fatalf("refresh response = %s, want completed refresh", recorder.Body.String())
	}
	if got := server.agents["agent-1"].Status; got != "online" {
		t.Fatalf("agent status after refresh = %q, want online", got)
	}
}
