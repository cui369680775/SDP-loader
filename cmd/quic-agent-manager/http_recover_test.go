package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRecoverManagerHandlerTurnsPanicIntoInternalError(t *testing.T) {
	handler := recoverManagerHandler("manager", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		panic("boom")
	}))
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/api/agent/proxy", nil))
	if res.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", res.Code)
	}
}

func TestRecoverManagerHandlerPassesHealthyResponsesThrough(t *testing.T) {
	handler := recoverManagerHandler("manager", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/agent/list", nil))
	if res.Code != http.StatusOK || res.Body.String() != `{"ok":true}` {
		t.Fatalf("status = %d body = %q", res.Code, res.Body.String())
	}
}
