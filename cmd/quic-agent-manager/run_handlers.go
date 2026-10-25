package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"quic-loader/internal/testspec"
)

type runCreateRequest struct {
	Spec           json.RawMessage `json:"spec"`
	Environment    string          `json:"environment"`
	Specialty      string          `json:"specialty"`
	Actor          string          `json:"actor"`
	IdempotencyKey string          `json:"idempotency_key"`
	// Agents is optional; when empty the Manager selects every online Agent
	// that can generate load.
	Agents []runAgentInput `json:"agents"`
}

type runAgentInput struct {
	ID     string  `json:"id"`
	Host   string  `json:"host"`
	Weight float64 `json:"weight"`
}

// handleRunCreate accepts a TestSpec, freezes it and plans the split.
//
// Creation and planning are one call because a run without a plan is not
// actionable, and splitting them invites callers to edit the spec in between.
func (s *Server) handleRunCreate(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request runCreateRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 32<<20)).Decode(&request); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if len(request.Spec) == 0 {
		http.Error(w, "spec is required", http.StatusBadRequest)
		return
	}
	document, err := testspec.Parse(request.Spec, false)
	if err != nil {
		http.Error(w, "invalid spec: "+err.Error(), http.StatusBadRequest)
		return
	}
	// An explicit environment on the request wins, so a generic spec can be
	// pointed at 103/104/27 without editing the file.
	if value := strings.TrimSpace(request.Environment); value != "" {
		document.Spec.EnvironmentRef = value
	}
	if value := strings.TrimSpace(request.Specialty); value != "" {
		document.Spec.Specialty = value
	}
	if err := document.Validate(); err != nil {
		http.Error(w, "invalid spec: "+err.Error(), http.StatusBadRequest)
		return
	}

	agents := s.resolveRunAgents(request.Agents)
	if len(agents) == 0 {
		http.Error(w, "no online Agent can generate load for this run", http.StatusServiceUnavailable)
		return
	}

	runID := strings.TrimSpace(request.IdempotencyKey)
	if runID == "" {
		// Derive the id from the spec so a retried submit resolves to the same
		// run instead of starting a second load.
		runID = IdempotencyKey(testspec.Hash(document), document.Spec.EnvironmentRef, document.Spec.Specialty)
	}
	if existing, err := s.runs.Get(runID); err == nil {
		// Idempotent replay: hand back the original run, do not re-dispatch.
		writeJSON(w, map[string]any{"run": existing, "duplicate": true})
		return
	}

	_, err = s.runs.Create(Run{ID: runID, Actor: request.Actor, Environment: document.Spec.EnvironmentRef, Specialty: document.Spec.Specialty})
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	planned, err := s.runs.PlanRun(runID, document, agents, request.Actor)
	if err != nil {
		_, _ = s.runs.Update(runID, func(item *Run) error {
			item.StopReason = "PLAN_FAILED: " + err.Error()
			return item.ApplyTransition(RunFailed, request.Actor, err.Error(), time.Now())
		})
		http.Error(w, "plan failed: "+err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, map[string]any{"run": planned})
}
