package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"quic-loader/internal/apierr"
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

func TestRequireAgentTokenDynamicSeparatesMissingAndInvalid(t *testing.T) {
	server := &Server{authToken: "expected-token"}
	handler := apierr.RequestIDMiddleware(requireAgentTokenDynamic(server, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))

	cases := []struct {
		name      string
		method    string
		header    string
		wantCode  int
		wantError string
	}{
		{name: "missing header", method: http.MethodPost, wantCode: http.StatusUnauthorized, wantError: "AUTH_TOKEN_MISSING"},
		{name: "bearer is not the agent header", method: http.MethodPost, header: "Bearer expected-token", wantCode: http.StatusUnauthorized, wantError: "AUTH_TOKEN_MISSING"},
		{name: "wrong token", method: http.MethodPost, header: "wrong-token", wantCode: http.StatusUnauthorized, wantError: "AUTH_TOKEN_INVALID"},
		{name: "header value is trimmed", method: http.MethodPost, header: " expected-token ", wantCode: http.StatusNoContent},
		{name: "valid token", method: http.MethodPost, header: "expected-token", wantCode: http.StatusNoContent},
		{name: "options bypass", method: http.MethodOptions, wantCode: http.StatusNoContent},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "/api/seed/start", nil)
			if tc.header != "" {
				if strings.HasPrefix(tc.header, "Bearer") {
					req.Header.Set("Authorization", tc.header)
				} else {
					req.Header.Set("X-Agent-Token", tc.header)
				}
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tc.wantCode {
				t.Fatalf("status=%d body=%s, want %d", rec.Code, rec.Body.String(), tc.wantCode)
			}
			if tc.wantError != "" {
				var payload struct {
					Code      string            `json:"code"`
					Error     string            `json:"error"`
					Where     map[string]string `json:"where"`
					Hint      []string          `json:"hint"`
					RequestID string            `json:"request_id"`
				}
				if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
					t.Fatal(err)
				}
				if payload.Code != tc.wantError {
					t.Fatalf("code=%q, want %q, body=%s", payload.Code, tc.wantError, rec.Body.String())
				}
				if payload.Error == "" || len(payload.Hint) == 0 || payload.Where["endpoint"] == "" || payload.RequestID == "" {
					t.Fatalf("expected actionable structured error, got %s", rec.Body.String())
				}
			}
		})
	}
}
