package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"quic-loader/internal/contract"
	"quic-loader/internal/runplan"
)

type runActionRequest struct {
	RunID  string `json:"run_id"`
	Actor  string `json:"actor"`
	Reason string `json:"reason"`
}

func decodeRunAction(r *http.Request) (runActionRequest, error) {
	var request runActionRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&request); err != nil {
		return request, err
	}
	request.RunID = strings.TrimSpace(request.RunID)
	if request.RunID == "" {
		return request, errors.New("run_id is required")
	}
	return request, nil
}

// handleRunApply starts a planned run: lease, dispatch, then running.
func (s *Server) handleRunApply(w http.ResponseWriter, r *http.Request) {
	if !requirePostJSON(w, r) {
		return
	}
	request, err := decodeRunAction(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	run, err := s.applyRun(request.RunID, request.Actor)
	if err != nil {
		var conflict LeaseConflict
		if errors.As(err, &conflict) {
			writeJSONStatus(w, http.StatusConflict, map[string]any{"error": "LEASE_HELD", "message": conflict.Error(), "lease": conflict})
			return
		}
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "already") {
			status = http.StatusConflict
		}
		http.Error(w, err.Error(), status)
		return
	}
	writeJSON(w, map[string]any{"run": run})
}

// handleRunStatus returns one run, or a filtered list when no run_id is given.
func (s *Server) handleRunStatus(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	runID := strings.TrimSpace(r.URL.Query().Get("run_id"))
	if runID == "" {
		environment := strings.TrimSpace(r.URL.Query().Get("environment"))
		limit := 50
		if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
			if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
				limit = parsed
			}
		}
		runs, err := s.runs.List(environment, limit)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"runs": runs})
		return
	}
	run, err := s.runs.Get(runID)
	if err != nil {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "RUN_NOT_FOUND", "message": err.Error()})
		return
	}
	writeJSON(w, map[string]any{
		"run":   run,
		"dirty": run.IsDirty(),
	})
}

// handleRunStop ends a run. A reason is mandatory: the stop cause is evidence.
func (s *Server) handleRunStop(w http.ResponseWriter, r *http.Request) {
	if !requirePostJSON(w, r) {
		return
	}
	request, err := decodeRunAction(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	run, err := s.stopRun(request.RunID, request.Actor, request.Reason)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, map[string]any{"run": run})
}

// handleRunFinalize clears pools and services, then closes the run.
func (s *Server) handleRunFinalize(w http.ResponseWriter, r *http.Request) {
	if !requirePostJSON(w, r) {
		return
	}
	request, err := decodeRunAction(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	run, err := s.finalizeRun(request.RunID, request.Actor)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, map[string]any{"run": run, "dirty": run.IsDirty()})
}

func requirePostJSON(w http.ResponseWriter, r *http.Request) bool {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return false
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return false
	}
	return true
}

// resolveRunAgents picks the load generators for a run.
//
// Explicit input wins. Otherwise every online Agent that advertises load
// generation is used: a single-Agent figure measures the generator, not the
// device, so silently falling back to one node would be worse than failing.
func (s *Server) resolveRunAgents(explicit []runAgentInput) []runplan.AgentInput {
	if len(explicit) > 0 {
		agents := make([]runplan.AgentInput, 0, len(explicit))
		for _, item := range explicit {
			weight := item.Weight
			if weight <= 0 {
				weight = 1
			}
			agents = append(agents, runplan.AgentInput{ID: item.ID, Host: item.Host, Weight: weight})
		}
		return agents
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	agents := make([]runplan.AgentInput, 0, len(s.agents))
	for _, agent := range s.agents {
		if agent.Status != "online" || !runAgentCanLoad(agent) {
			continue
		}
		// A device under test must never press itself: it is registered with
		// the Manager so its own metrics can be collected, not so it can
		// generate load. Including it would make the number describe the
		// device's spare CPU rather than its capacity, and would corrupt the
		// comparison between environments with different core counts.
		if isSystemUnderTest(agent.Host) {
			continue
		}
		agents = append(agents, runplan.AgentInput{ID: agent.ID, Host: agent.Host, Weight: 1})
	}
	return agents
}

// isSystemUnderTest reports whether the host is one of the measured
// environments rather than a dedicated load generator.
func isSystemUnderTest(host string) bool {
	_, ok := contract.FindEnvironment(host)
	return ok
}

// runAgentCanLoad mirrors the CLI's capability check: an Agent must advertise
// the client runtime (or namespace mode) that the mixed workload uses.
func runAgentCanLoad(agent Agent) bool {
	for _, capability := range agent.Capabilities {
		switch capability {
		case "client_runtime", "wireguard_namespace", "control_load":
			return true
		}
	}
	return agent.ClientRuntime != "" || agent.NamespaceMode
}
