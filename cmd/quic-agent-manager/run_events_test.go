package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEventLogAppendsMonotonicSeq(t *testing.T) {
	dir := t.TempDir()
	log := NewEventLog(dir)
	if err := log.Append([]RunEvent{{RunID: "run-1", Type: EventState, State: RunPlanned}}); err != nil {
		t.Fatal(err)
	}
	if err := log.Append([]RunEvent{{RunID: "run-1", Type: EventState, State: RunRunning}}); err != nil {
		t.Fatal(err)
	}
	events, err := log.Read("run-1", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 {
		t.Fatalf("got %d events, want 2", len(events))
	}
	if events[0].Seq != 1 || events[1].Seq != 2 {
		t.Fatalf("seq not monotonic: %d, %d", events[0].Seq, events[1].Seq)
	}
}

func TestEventLogReadHonoursCursor(t *testing.T) {
	dir := t.TempDir()
	log := NewEventLog(dir)
	_ = log.Append([]RunEvent{{RunID: "run-1", Type: EventState, State: RunPlanned}})
	_ = log.Append([]RunEvent{{RunID: "run-1", Type: EventState, State: RunRunning}})

	events, err := log.Read("run-1", 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || events[0].Seq != 2 {
		t.Fatalf("cursor ignored: %+v", events)
	}
}

func TestEventLogResumesSeqAfterRestart(t *testing.T) {
	dir := t.TempDir()
	first := NewEventLog(dir)
	if err := first.Append([]RunEvent{{RunID: "run-1", Type: EventState, State: RunPlanned}}); err != nil {
		t.Fatal(err)
	}
	// A new process must continue the sequence, not restart it: a duplicate
	// seq would make every cursor skip an event.
	second := NewEventLog(dir)
	if err := second.Append([]RunEvent{{RunID: "run-1", Type: EventState, State: RunRunning}}); err != nil {
		t.Fatal(err)
	}
	events, err := second.Read("run-1", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[1].Seq != 2 {
		t.Fatalf("seq not resumed: %+v", events)
	}
}

func TestEventLogUnknownRunReturnsEmpty(t *testing.T) {
	events, err := NewEventLog(t.TempDir()).Read("missing", 0)
	if err != nil {
		t.Fatalf("missing run must not be an error: %v", err)
	}
	if len(events) != 0 {
		t.Fatalf("want no events, got %d", len(events))
	}
}

func TestRunStoreEmitsEventPerTransition(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	events := NewEventLog(store.dir)
	store.UseEventLog(events)

	if _, err := store.Create(Run{ID: "run-events", Actor: "tester"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update("run-events", func(run *Run) error {
		return run.ApplyTransition(RunPlanned, "tester", "plan created", time.Now())
	}); err != nil {
		t.Fatal(err)
	}

	recorded, err := events.Read("run-events", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(recorded) != 2 {
		t.Fatalf("got %d events, want created+planned", len(recorded))
	}
	if recorded[0].State != RunCreated || recorded[1].State != RunPlanned {
		t.Fatalf("unexpected states: %+v", recorded)
	}
	if recorded[1].From != RunCreated {
		t.Fatalf("transition source lost: %+v", recorded[1])
	}
}

func TestEventFileIsLineDelimitedJSON(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	store.UseEventLog(NewEventLog(store.dir))
	if _, err := store.Create(Run{ID: "run-jsonl", Actor: "tester"}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(store.dir, "run-jsonl", "events.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 1 {
		t.Fatalf("want 1 line, got %d", len(lines))
	}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &decoded); err != nil {
		t.Fatalf("line is not JSON: %v", err)
	}
	if decoded["state"] != RunCreated {
		t.Fatalf("state missing from event: %v", decoded)
	}
}

func newWatchServer(t *testing.T) (*Server, *RunStore, *EventLog) {
	t.Helper()
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	events := NewEventLog(store.dir)
	store.UseEventLog(events)
	if _, err := store.Create(Run{ID: "run-watch", Actor: "tester"}); err != nil {
		t.Fatal(err)
	}
	return &Server{runs: store, events: events, agents: map[string]Agent{}}, store, events
}

func TestHandleRunWatchReturnsSettledImmediately(t *testing.T) {
	server, store, _ := newWatchServer(t)
	if _, err := store.Update("run-watch", func(run *Run) error {
		if err := run.ApplyTransition(RunPlanned, "tester", "plan", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunQueued, "tester", "queued", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunStopping, "tester", "red line", time.Now()); err != nil {
			return err
		}
		run.StopReason = "CPU above 90%"
		return run.ApplyTransition(RunStopped, "tester", "stopped", time.Now())
	}); err != nil {
		t.Fatal(err)
	}

	request := httptest.NewRequest(http.MethodGet, "/api/runs/watch?run_id=run-watch&cursor=0&timeout_ms=100", nil)
	response := httptest.NewRecorder()
	start := time.Now()
	server.handleRunWatch(response, request)
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("settled run must return immediately, took %s", elapsed)
	}
	if response.Code != http.StatusOK {
		t.Fatalf("status %d: %s", response.Code, response.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["settled"] != true {
		t.Fatalf("settled not reported: %v", payload)
	}
	if payload["requires_finalize"] != true {
		t.Fatalf("a stopped run must require finalize: %v", payload)
	}
	if payload["stop_reason"] != "CPU above 90%" {
		t.Fatalf("stop reason lost: %v", payload)
	}
}

func TestHandleRunWatchRespectsTimeoutBudget(t *testing.T) {
	server, _, _ := newWatchServer(t)
	// Cursor 1 already consumed the "created" event, so there is nothing to
	// report and the handler must hold the request for the full budget.
	request := httptest.NewRequest(http.MethodGet, "/api/runs/watch?run_id=run-watch&cursor=1&timeout_ms=300", nil)
	response := httptest.NewRecorder()
	start := time.Now()
	server.handleRunWatch(response, request)
	elapsed := time.Since(start)
	if elapsed < 250*time.Millisecond {
		t.Fatalf("returned before the wait budget: %s", elapsed)
	}
	if response.Code != http.StatusOK {
		t.Fatalf("status %d: %s", response.Code, response.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload["events"].([]any)) != 0 {
		t.Fatalf("no new events expected: %v", payload)
	}
	if payload["settled"] != false {
		t.Fatalf("created run must not look settled: %v", payload)
	}
}

func TestHandleRunWatchRejectsBadCursor(t *testing.T) {
	server, _, _ := newWatchServer(t)
	request := httptest.NewRequest(http.MethodGet, "/api/runs/watch?run_id=run-watch&cursor=abc", nil)
	response := httptest.NewRecorder()
	server.handleRunWatch(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("want 400, got %d", response.Code)
	}
}

func TestHandleRunWatchUnknownRunIs404(t *testing.T) {
	server, _, _ := newWatchServer(t)
	request := httptest.NewRequest(http.MethodGet, "/api/runs/watch?run_id=nope", nil)
	response := httptest.NewRecorder()
	server.handleRunWatch(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("want 404, got %d", response.Code)
	}
}
