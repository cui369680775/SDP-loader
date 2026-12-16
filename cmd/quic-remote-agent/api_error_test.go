package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func decodeTestError(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("body is not JSON: %v (%s)", err, string(body))
	}
	return payload
}

func TestSeedStartReturnsStructuredDependencyAndValidationErrors(t *testing.T) {
	server := &Server{}
	req := httptest.NewRequest(http.MethodPost, "/api/seed/start", strings.NewReader(`{}`))
	rec := httptest.NewRecorder()
	server.handleSeedStart(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	payload := decodeTestError(t, rec.Body.Bytes())
	if payload["code"] != "SEED_LOADER_UNAVAILABLE" || payload["cause"] == "" {
		t.Fatalf("unexpected error payload: %s", rec.Body.String())
	}

	server.seedLoaderBin = "seed-loader"
	req = httptest.NewRequest(http.MethodPost, "/api/seed/start", strings.NewReader(`{}`))
	rec = httptest.NewRecorder()
	server.handleSeedStart(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	payload = decodeTestError(t, rec.Body.Bytes())
	if payload["code"] != "VALIDATION_REQUIRED" {
		t.Fatalf("unexpected error payload: %s", rec.Body.String())
	}
	where, _ := payload["where"].(map[string]any)
	if where["field"] != "config_content/config_path" {
		t.Fatalf("where=%v", payload["where"])
	}
}

func TestAgentInputValidationErrorMapsFieldAndHint(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/run/start", nil)
	rec := httptest.NewRecorder()
	writeAgentInputValidationError(rec, req, "run.start", errString("host is required"))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	payload := decodeTestError(t, rec.Body.Bytes())
	if payload["code"] != "VALIDATION_REQUIRED" {
		t.Fatalf("payload=%s", rec.Body.String())
	}
	where, _ := payload["where"].(map[string]any)
	if where["field"] != "host" || where["component"] != "run.start" {
		t.Fatalf("where=%v", payload["where"])
	}
}

type errString string

func (e errString) Error() string { return string(e) }
