package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"quic-loader/internal/contract"
)

// The lease and evidence endpoints exist so an Agent (or the GUI) can make
// "one run per environment" and "no report without valid evidence" enforceable
// rather than advisory. They are thin: all policy lives in lease.go and
// evidence.go.

type leaseRequest struct {
	Environment string `json:"environment"`
	RunID       string `json:"run_id"`
	Holder      string `json:"holder"`
	Reason      string `json:"reason"`
}

func (s *Server) handleLeaseAcquire(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request leaseRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&request); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(request.Environment) == "" || strings.TrimSpace(request.RunID) == "" {
		http.Error(w, "environment and run_id are required", http.StatusBadRequest)
		return
	}
	lease, err := s.leases.Acquire(request.Environment, request.RunID, request.Holder, request.Reason)
	if err != nil {
		var conflict LeaseConflict
		if errors.As(err, &conflict) {
			// 409 is the point of the endpoint: a second run must be told the
			// environment is busy, with enough detail to find the holder.
			writeJSONStatus(w, http.StatusConflict, map[string]any{
				"error":   "LEASE_HELD",
				"message": conflict.Error(),
				"lease":   conflict,
			})
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "lease": lease})
}

func (s *Server) handleLeaseRenew(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request leaseRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&request); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	lease, err := s.leases.Renew(request.Environment, request.RunID)
	if err != nil {
		writeJSONStatus(w, http.StatusConflict, map[string]any{"error": "LEASE_LOST", "message": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"ok": true, "lease": lease})
}

func (s *Server) handleLeaseRelease(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request leaseRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&request); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := s.leases.Release(request.Environment, request.RunID); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"ok": true})
}

func (s *Server) handleLeaseList(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	writeJSON(w, map[string]any{"leases": s.leases.List()})
}

// handleEvidenceUpsert stores one run's evidence bundle.
//
// It deliberately refuses invalid bundles instead of storing them with a flag:
// a file named evidence.json under runs/<id>/ is what the report generator
// trusts, so an invalid one must never reach disk.
func (s *Server) handleEvidenceUpsert(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var evidence Evidence
	if err := json.NewDecoder(io.LimitReader(r.Body, 8<<20)).Decode(&evidence); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	path, err := WriteEvidence(s.localWorkDir, evidence)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "path": path, "verdict": evidence.EffectiveVerdict()})
}

func (s *Server) handleEvidenceGet(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	runID := strings.TrimSpace(r.URL.Query().Get("run_id"))
	if runID == "" {
		http.Error(w, "run_id is required", http.StatusBadRequest)
		return
	}
	evidence, err := ReadEvidence(s.localWorkDir, runID)
	if err != nil {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "EVIDENCE_NOT_FOUND", "message": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"evidence": evidence, "verdict": evidence.EffectiveVerdict()})
}

// handleContract serves the single source of truth so the GUI and the report
// scripts cannot drift from the loader (the 10022/10027 incident was exactly
// that drift). Read-only and cheap.
func (s *Server) handleContract(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	// Load Agents are derived from the live registry, so refresh before serving:
	// an Agent that just registered is a load generator immediately.
	s.applyLiveContract(contract.Environments())
	writeJSON(w, contract.Snapshot())
}

// writeJSONStatus is writeJSON with an explicit status code.
func writeJSONStatus(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
