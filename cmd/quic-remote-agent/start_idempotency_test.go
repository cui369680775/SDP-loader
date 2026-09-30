package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
	"testing"
	"time"
)

func startRequestBody(t *testing.T, mutate func(req *StartRequest)) []byte {
	t.Helper()
	req := StartRequest{
		Host:        "192.0.2.10",
		Port:        8443,
		Concurrency: 1,
		Duration:    "1s",
		Mode:        "request",
		CSVContent:  "username,password\nu1,p1\n",
	}
	if mutate != nil {
		mutate(&req)
	}
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func postStart(t *testing.T, server *Server, requestID string, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/run/start", bytes.NewReader(body))
	if requestID != "" {
		req.Header.Set(requestIDHeader, requestID)
	}
	res := httptest.NewRecorder()
	server.handleStart(res, req)
	return res
}

// A retried start must resolve to the job that already exists instead of
// launching a second loader against the same target.
func TestHandleStartAnswersDuplicateWithExistingJob(t *testing.T) {
	server := &Server{jobs: map[string]*jobrunner.Job{}, startReservations: map[string]time.Time{}, workDir: t.TempDir()}
	jobID := requestScopedJobID("", "run-1-s0-i0")
	server.jobs[jobID] = &jobrunner.Job{ID: jobID, Status: "running", Command: "loader -concurrency 1"}

	res := postStart(t, server, "run-1-s0-i0", startRequestBody(t, nil))
	if res.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", res.Code, res.Body.String())
	}
	var response StartResponse
	if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if !response.Duplicate {
		t.Fatal("duplicate start was not flagged")
	}
	if response.JobID != jobID {
		t.Fatalf("job id = %q, want %q", response.JobID, jobID)
	}
	if response.Status != "running" {
		t.Fatalf("status = %q, want running", response.Status)
	}
	if len(server.jobs) != 1 {
		t.Fatalf("duplicate start created another job: %d jobs", len(server.jobs))
	}
	if len(server.startReservations) != 0 {
		t.Fatalf("duplicate start left a reservation: %v", server.startReservations)
	}
}

func TestHandleStartRejectsSecondInFlightStartForSameRequestID(t *testing.T) {
	server := &Server{jobs: map[string]*jobrunner.Job{}, startReservations: map[string]time.Time{}, workDir: t.TempDir()}
	server.startReservations[requestScopedJobID("", "run-2-s0-i0")] = time.Now()

	res := postStart(t, server, "run-2-s0-i0", startRequestBody(t, nil))
	if res.Code != http.StatusConflict {
		t.Fatalf("status = %d body = %s", res.Code, res.Body.String())
	}
	if len(server.jobs) != 0 {
		t.Fatalf("in-flight duplicate created a job: %d jobs", len(server.jobs))
	}
}

// A start that fails after reserving must not block the caller's retry.
func TestHandleStartReleasesReservationWhenRequestFails(t *testing.T) {
	server := &Server{jobs: map[string]*jobrunner.Job{}, startReservations: map[string]time.Time{}, workDir: t.TempDir()}
	body := startRequestBody(t, func(req *StartRequest) {
		req.CSVContent = ""
		req.CSVPath = filepath.Join(t.TempDir(), "missing.csv")
	})

	res := postStart(t, server, "run-3-s0-i0", body)
	if res.Code != http.StatusBadRequest {
		t.Fatalf("status = %d body = %s", res.Code, res.Body.String())
	}
	if len(server.startReservations) != 0 {
		t.Fatalf("failed start kept its reservation: %v", server.startReservations)
	}
}

func TestRequestScopedJobIDIsDeterministicAndPathSafe(t *testing.T) {
	first := requestScopedJobID("", "run-4-s0-i0")
	if first != requestScopedJobID("", "run-4-s0-i0") {
		t.Fatal("job id is not deterministic")
	}
	if first == requestScopedJobID("", "run-4-s0-i1") {
		t.Fatal("different request ids mapped to the same job id")
	}
	if first != requestScopedJobID("", "  run-4-s0-i0  ") {
		t.Fatal("surrounding whitespace changed the job id")
	}
	if strings.ContainsAny(first, `/\:`) || len(first) > 64 {
		t.Fatalf("job id %q is not path safe", first)
	}
}

// Each job family keeps its prefix so logs and output directories stay
// recognisable, while the id stays a pure function of the idempotency key.
func TestRequestScopedJobIDKeepsFamilyPrefix(t *testing.T) {
	for _, prefix := range []string{"", "business-", "mixed-", "seed-", "wg-", "wg-clients-", "tunnel-", "tunnel-server-"} {
		id := requestScopedJobID(prefix, "run-9-s0-i0")
		if prefix != "" && !strings.HasPrefix(id, prefix) {
			t.Fatalf("job id %q lost prefix %q", id, prefix)
		}
		if strings.ContainsAny(strings.TrimPrefix(id, prefix), `/\:`) {
			t.Fatalf("job id %q is not path safe", id)
		}
	}
	if requestScopedJobID("business-", "k") == requestScopedJobID("tunnel-", "k") {
		t.Fatal("different families produced the same job id")
	}
}

// Every externally dispatched start handler goes through the same guard.
func TestBeginRequestScopedStartDeduplicatesAcrossFamilies(t *testing.T) {
	families := []string{"", "business-", "mixed-", "seed-", "wg-", "wg-clients-", "tunnel-", "tunnel-server-"}
	for _, prefix := range families {
		server := &Server{jobs: map[string]*jobrunner.Job{}, startReservations: map[string]time.Time{}, workDir: t.TempDir()}
		jobID := requestScopedJobID(prefix, "run-10-s0-i0")
		server.jobs[jobID] = &jobrunner.Job{ID: jobID, Status: "running", Command: "loader"}

		request := httptest.NewRequest(http.MethodPost, "/api/anything/start", nil)
		request.Header.Set(requestIDHeader, "run-10-s0-i0")
		res := httptest.NewRecorder()
		resolved, handled := server.beginRequestScopedStart(res, request, prefix, "generated-id")
		if !handled {
			t.Fatalf("prefix %q: duplicate start was not handled", prefix)
		}
		if resolved != jobID {
			t.Fatalf("prefix %q: job id = %q, want %q", prefix, resolved, jobID)
		}
		var response StartResponse
		if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil {
			t.Fatalf("prefix %q: %v", prefix, err)
		}
		if !response.Duplicate || res.Code != http.StatusOK {
			t.Fatalf("prefix %q: duplicate = %v code = %d", prefix, response.Duplicate, res.Code)
		}
	}
}

func TestBeginRequestScopedStartReservesAndConflicts(t *testing.T) {
	server := &Server{jobs: map[string]*jobrunner.Job{}, startReservations: map[string]time.Time{}, workDir: t.TempDir()}
	newRequest := func() *http.Request {
		request := httptest.NewRequest(http.MethodPost, "/api/run/start", nil)
		request.Header.Set(requestIDHeader, "run-11-s0-i0")
		return request
	}

	first := httptest.NewRecorder()
	jobID, handled := server.beginRequestScopedStart(first, newRequest(), "", "generated-1")
	if handled {
		t.Fatal("first start was treated as a duplicate")
	}
	if jobID != requestScopedJobID("", "run-11-s0-i0") {
		t.Fatalf("job id = %q", jobID)
	}
	if len(server.startReservations) != 1 {
		t.Fatalf("reservation missing: %v", server.startReservations)
	}

	second := httptest.NewRecorder()
	if _, handled = server.beginRequestScopedStart(second, newRequest(), "", "generated-2"); !handled {
		t.Fatal("in-flight duplicate was not rejected")
	}
	if second.Code != http.StatusConflict {
		t.Fatalf("conflict status = %d", second.Code)
	}

	// Releasing the reservation lets an honest retry through.
	server.releaseStartReservation(jobID)
	third := httptest.NewRecorder()
	if _, handled = server.beginRequestScopedStart(third, newRequest(), "", "generated-3"); handled {
		t.Fatal("released reservation still blocked the retry")
	}
}

func TestBeginRequestScopedStartPassesThroughWithoutRequestID(t *testing.T) {
	server := &Server{jobs: map[string]*jobrunner.Job{}, startReservations: map[string]time.Time{}, workDir: t.TempDir()}
	request := httptest.NewRequest(http.MethodPost, "/api/run/start", nil)
	jobID, handled := server.beginRequestScopedStart(httptest.NewRecorder(), request, "business-", "business-generated")
	if handled {
		t.Fatal("a request without an idempotency key was deduplicated")
	}
	if jobID != "business-generated" {
		t.Fatalf("job id = %q, want the generated one", jobID)
	}
	if len(server.startReservations) != 0 {
		t.Fatalf("unexpected reservation: %v", server.startReservations)
	}
}
