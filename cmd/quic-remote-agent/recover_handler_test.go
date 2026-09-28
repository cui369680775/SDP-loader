package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRecoverHandlerTurnsPanicIntoInternalError(t *testing.T) {
	handler := recoverHandler("agent", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		panic("boom")
	}))
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/run/start", nil))
	if res.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", res.Code)
	}
}

func TestRecoverHandlerPassesHealthyResponsesThrough(t *testing.T) {
	handler := recoverHandler("agent", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte("ok"))
	}))
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/health", nil))
	if res.Code != http.StatusAccepted || res.Body.String() != "ok" {
		t.Fatalf("status = %d body = %q", res.Code, res.Body.String())
	}
}

func TestRecoverHandlerToleratesPanicAfterPartialWrite(t *testing.T) {
	// A handler that already flushed a status must not turn the recovery into
	// a second panic of its own.
	handler := recoverHandler("agent", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("partial"))
		panic("late boom")
	}))
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/health", nil))
	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, want the already-written 200", res.Code)
	}
}
