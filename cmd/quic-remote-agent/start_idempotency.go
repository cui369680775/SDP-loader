package main

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"
	"time"
)

// A retried start (client timeout followed by a second click, or a double
// click) must not launch a second loader against the same target: that doubles
// the load and corrupts the acceptance numbers. When the caller supplies a
// request id, the job id becomes a pure function of it, so a retry maps onto
// the same job and directory and is answered with that job instead.
const requestIDHeader = "X-Request-Id"

// startReservationTTL bounds how long an accepted-but-unregistered start blocks
// a duplicate. It only has to outlive the input staging writes.
const startReservationTTL = 10 * time.Minute

// requestScopedJobID maps an idempotency key onto a stable, filesystem-safe job
// id that keeps the caller's prefix, so the job family stays recognisable in
// logs and output directories. Hashing keeps the key itself out of the path.
func requestScopedJobID(prefix, requestID string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(requestID)))
	id := "req-" + hex.EncodeToString(sum[:8])
	if prefix == "" {
		return id
	}
	return prefix + id
}

func (s *Server) pruneStartReservationsLocked(now time.Time) {
	for id, at := range s.startReservations {
		if now.Sub(at) > startReservationTTL {
			delete(s.startReservations, id)
		}
	}
}

// releaseStartReservation drops a start reservation. It is a no-op once the job
// has been registered, so it is safe to defer unconditionally.
func (s *Server) releaseStartReservation(jobID string) {
	s.mu.Lock()
	delete(s.startReservations, jobID)
	s.mu.Unlock()
}

// beginRequestScopedStart resolves the job id for a start request and
// deduplicates retries. It returns handled=true when it already wrote the
// response (the duplicate job, or a conflict for an identical in-flight start)
// and the caller must return immediately.
func (s *Server) beginRequestScopedStart(w http.ResponseWriter, r *http.Request, prefix, generatedID string) (jobID string, handled bool) {
	requestID := strings.TrimSpace(r.Header.Get(requestIDHeader))
	if requestID == "" {
		return generatedID, false
	}
	jobID = requestScopedJobID(prefix, requestID)

	s.mu.Lock()
	existing := s.jobs[jobID]
	pending := false
	if existing == nil {
		if _, taken := s.startReservations[jobID]; taken {
			pending = true
		} else {
			s.pruneStartReservationsLocked(time.Now())
			s.startReservations[jobID] = time.Now()
		}
	}
	s.mu.Unlock()

	if pending {
		writeJSON(w, http.StatusConflict, map[string]string{
			"error":   "identical start already in progress",
			"job_id":  jobID,
			"request": requestID,
		})
		return jobID, true
	}
	if existing != nil {
		existing.Mu.Lock()
		status, command := existing.Status, existing.Command
		existing.Mu.Unlock()
		writeJSON(w, http.StatusOK, StartResponse{
			JobID:     jobID,
			Status:    status,
			Command:   command,
			Duplicate: true,
		})
		return jobID, true
	}
	return jobID, false
}
