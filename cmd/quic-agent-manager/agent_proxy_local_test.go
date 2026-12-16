package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleAgentProxyForwardsLocalAgentToken(t *testing.T) {
	var receivedToken string
	var receivedRequestID string
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedToken = r.Header.Get("X-Agent-Token")
		receivedRequestID = r.Header.Get("X-Request-Id")
		if r.URL.Path != "/api/seed/start" {
			t.Fatalf("path=%s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"job_id":"seed-1","status":"running"}`))
	}))
	defer fake.Close()

	server := &Server{
		agents:          map[string]Agent{},
		localAgentURL:   fake.URL,
		localAgentToken: "expected-local-header",
	}
	body := `{"target_url":"` + fake.URL + `/api/seed/start","method":"POST","headers":{"Content-Type":"application/json"},"body":"{}"}`
	req := httptest.NewRequest(http.MethodPost, "/api/agent/proxy", strings.NewReader(body))
	req.Header.Set("X-Request-Id", "trace-proxy-1")
	rec := httptest.NewRecorder()

	server.handleAgentProxy(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if receivedToken != "expected-local-header" {
		t.Fatalf("local Agent received X-Agent-Token=%q", receivedToken)
	}
	if receivedRequestID != "trace-proxy-1" {
		t.Fatalf("local Agent received X-Request-Id=%q", receivedRequestID)
	}
	if !strings.Contains(rec.Body.String(), `"job_id":"seed-1"`) {
		t.Fatalf("unexpected proxy body=%s", rec.Body.String())
	}
}
