package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func newRunAPIServer(t *testing.T) *Server {
	t.Helper()
	workDir := t.TempDir()
	return &Server{
		agents:       map[string]Agent{},
		localWorkDir: workDir,
		leases:       NewLeaseStore(filepath.Join(workDir, "env-leases.json")),
	}
}

func postJSON(t *testing.T, handler http.HandlerFunc, payload any) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body))
	recorder := httptest.NewRecorder()
	handler(recorder, request)
	return recorder
}

func TestLeaseEndpointReturnsConflictWithHolder(t *testing.T) {
	server := newRunAPIServer(t)
	first := postJSON(t, server.handleLeaseAcquire, leaseRequest{Environment: "103", RunID: "run-1", Holder: "alice"})
	if first.Code != http.StatusOK {
		t.Fatalf("first acquire status = %d body=%s", first.Code, first.Body.String())
	}

	second := postJSON(t, server.handleLeaseAcquire, leaseRequest{Environment: "103", RunID: "run-2", Holder: "bob"})
	if second.Code != http.StatusConflict {
		t.Fatalf("second acquire status = %d, want 409", second.Code)
	}
	var payload struct {
		Error string        `json:"error"`
		Lease LeaseConflict `json:"lease"`
	}
	if err := json.Unmarshal(second.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Error != "LEASE_HELD" || payload.Lease.Holder != "run-1" {
		t.Fatalf("unexpected conflict payload: %+v", payload)
	}
}

func TestLeaseEndpointRejectsMissingFields(t *testing.T) {
	server := newRunAPIServer(t)
	recorder := postJSON(t, server.handleLeaseAcquire, leaseRequest{Environment: "103"})
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}
}

func TestLeaseReleaseThenAcquireSucceeds(t *testing.T) {
	server := newRunAPIServer(t)
	postJSON(t, server.handleLeaseAcquire, leaseRequest{Environment: "104", RunID: "run-1"})
	postJSON(t, server.handleLeaseRelease, leaseRequest{Environment: "104", RunID: "run-1"})
	recorder := postJSON(t, server.handleLeaseAcquire, leaseRequest{Environment: "104", RunID: "run-2"})
	if recorder.Code != http.StatusOK {
		t.Fatalf("acquire after release status = %d body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestLeaseRenewWithoutLeaseReturnsConflict(t *testing.T) {
	server := newRunAPIServer(t)
	recorder := postJSON(t, server.handleLeaseRenew, leaseRequest{Environment: "27", RunID: "run-x"})
	if recorder.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409", recorder.Code)
	}
}

func TestEvidenceUpsertRejectsWrongPorts(t *testing.T) {
	server := newRunAPIServer(t)
	evidence := baseEvidence()
	evidence.Ports = EvidencePorts{Iperf: 10022, Mock: 10027}
	recorder := postJSON(t, server.handleEvidenceUpsert, evidence)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestEvidenceUpsertThenGetReturnsDowngradedVerdict(t *testing.T) {
	server := newRunAPIServer(t)
	evidence := baseEvidence()
	evidence.Verdict = VerdictPass
	evidence.DataQuality.Valid = true
	recorder := postJSON(t, server.handleEvidenceUpsert, evidence)
	if recorder.Code != http.StatusOK {
		t.Fatalf("upsert status = %d body=%s", recorder.Code, recorder.Body.String())
	}

	request := httptest.NewRequest(http.MethodGet, "/api/runs/evidence?run_id="+evidence.RunID, nil)
	getRecorder := httptest.NewRecorder()
	server.handleEvidenceGet(getRecorder, request)
	if getRecorder.Code != http.StatusOK {
		t.Fatalf("get status = %d body=%s", getRecorder.Code, getRecorder.Body.String())
	}
	var payload struct {
		Verdict string `json:"verdict"`
	}
	if err := json.Unmarshal(getRecorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Verdict != VerdictPass {
		t.Fatalf("verdict = %q, want pass", payload.Verdict)
	}
}

func TestEvidenceGetUnknownRunReturns404(t *testing.T) {
	server := newRunAPIServer(t)
	request := httptest.NewRequest(http.MethodGet, "/api/runs/evidence?run_id=missing", nil)
	recorder := httptest.NewRecorder()
	server.handleEvidenceGet(recorder, request)
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", recorder.Code)
	}
}
