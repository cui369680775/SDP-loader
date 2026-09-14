package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleAuthTokenUpdateRequiresCurrentTokenAndRotatesIt(t *testing.T) {
	server := &Server{authToken: "old-token"}
	handler := requireAgentTokenDynamic(server, server.handleAuthTokenUpdate)
	req := httptest.NewRequest(http.MethodPost, "/api/self/auth-token", strings.NewReader(`{"auth_token":"new-token"}`))
	req.Header.Set("X-Agent-Token", "old-token")
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if got := server.currentAuthToken(); got != "new-token" {
		t.Fatalf("token=%q", got)
	}
}
