package main

import (
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	watchPollInterval = 400 * time.Millisecond
	watchDefaultWait  = 25 * time.Second
	watchMaxWait      = 60 * time.Second
)

// handleRunWatch is a cursor long-poll over a run's event stream.
//
// It exists because an Agent driving a 30-minute ramp cannot poll a snapshot at
// a useful interval: too often floods the Manager, too rarely misses the stop
// signal. The call returns as soon as there is something new, the run reaches a
// settled state, or the wait budget expires — the last case returns an empty
// batch rather than an error, so a caller can simply watch again.
func (s *Server) handleRunWatch(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	runID := strings.TrimSpace(r.URL.Query().Get("run_id"))
	if runID == "" {
		http.Error(w, "run_id is required", http.StatusBadRequest)
		return
	}
	cursor := 0
	if raw := strings.TrimSpace(r.URL.Query().Get("cursor")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 {
			http.Error(w, "cursor must be a non-negative integer", http.StatusBadRequest)
			return
		}
		cursor = parsed
	}
	wait := watchDefaultWait
	if raw := strings.TrimSpace(r.URL.Query().Get("timeout_ms")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 {
			http.Error(w, "timeout_ms must be a non-negative integer", http.StatusBadRequest)
			return
		}
		wait = time.Duration(parsed) * time.Millisecond
		if wait > watchMaxWait {
			wait = watchMaxWait
		}
	}

	run, err := s.runs.Get(runID)
	if err != nil {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "RUN_NOT_FOUND", "message": err.Error()})
		return
	}

	deadline := time.Now().Add(wait)
	for {
		events := []RunEvent{}
		if s.events != nil {
			events, err = s.events.Read(run.ID, cursor)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
		}
		for _, event := range events {
			if event.Seq > cursor {
				cursor = event.Seq
			}
		}

		run, err = s.runs.Get(run.ID)
		if err != nil {
			writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "RUN_NOT_FOUND", "message": err.Error()})
			return
		}
		settled := run.State == RunFinalized || run.RequiresFinalize()

		if len(events) > 0 || settled || !time.Now().Before(deadline) {
			writeJSON(w, map[string]any{
				"run_id":            run.ID,
				"cursor":            cursor,
				"events":            events,
				"state":             run.State,
				"dirty":             run.IsDirty(),
				"settled":           settled,
				"requires_finalize": run.RequiresFinalize(),
				"stop_reason":       run.StopReason,
				"finalize":          run.Finalize,
			})
			return
		}

		select {
		case <-r.Context().Done():
			return
		case <-time.After(watchPollInterval):
		}
	}
}
