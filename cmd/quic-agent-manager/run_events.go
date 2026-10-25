package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// RunEvent is one line of a run's event stream.
//
// The stream exists because polling a snapshot cannot tell "still starting" from
// "stalled", and a caller that only sees states has to guess what happened
// between two polls. Every event carries the state it produced, so a late
// subscriber can still decide whether the run is safe to act on.
type RunEvent struct {
	Seq    int       `json:"seq"`
	At     time.Time `json:"at"`
	RunID  string    `json:"run_id"`
	Type   string    `json:"type"`
	From   string    `json:"from,omitempty"`
	To     string    `json:"to,omitempty"`
	State  string    `json:"state"`
	Actor  string    `json:"actor,omitempty"`
	Reason string    `json:"reason,omitempty"`
}

const (
	EventState = "state"
	EventJob   = "job"
	EventNote  = "note"
)

// EventLog appends to runs/<id>/events.jsonl. It keeps only the last seq in
// memory; the file stays the source of truth so a restarted Manager resumes at
// the right cursor instead of replaying from zero.
type EventLog struct {
	mu   sync.Mutex
	dir  string
	last map[string]int
}

func NewEventLog(runsDir string) *EventLog {
	return &EventLog{dir: runsDir, last: map[string]int{}}
}

func runEventsPath(runsDir, runID string) string {
	return filepath.Join(runsDir, sanitizeRunID(runID), "events.jsonl")
}

func (l *EventLog) lastSeqLocked(runID string) int {
	if seq, ok := l.last[runID]; ok {
		return seq
	}
	file, err := os.Open(runEventsPath(l.dir, runID))
	if err != nil {
		l.last[runID] = 0
		return 0
	}
	defer file.Close()
	seq := 0
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for scanner.Scan() {
		var event RunEvent
		if err := json.Unmarshal(scanner.Bytes(), &event); err != nil {
			continue
		}
		if event.Seq > seq {
			seq = event.Seq
		}
	}
	l.last[runID] = seq
	return seq
}

// Append writes events in order. A partially written line is worse than a
// missing event: readers would fail every subsequent scan.
func (l *EventLog) Append(events []RunEvent) error {
	if len(events) == 0 {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	runID := events[0].RunID
	path := runEventsPath(l.dir, runID)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	seq := l.lastSeqLocked(runID)
	var payload []byte
	for _, event := range events {
		seq++
		event.Seq = seq
		event.RunID = runID
		if event.At.IsZero() {
			event.At = time.Now()
		}
		line, err := json.Marshal(event)
		if err != nil {
			return err
		}
		payload = append(payload, line...)
		payload = append(payload, '\n')
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	if _, err := file.Write(payload); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	l.last[runID] = seq
	return nil
}

// Read returns events with Seq > cursor, in ascending order.
func (l *EventLog) Read(runID string, cursor int) ([]RunEvent, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	file, err := os.Open(runEventsPath(l.dir, runID))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	defer file.Close()
	events := make([]RunEvent, 0, 16)
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for scanner.Scan() {
		var event RunEvent
		if err := json.Unmarshal(scanner.Bytes(), &event); err != nil {
			return nil, fmt.Errorf("parse %s: %w", file.Name(), err)
		}
		if event.Seq > cursor {
			events = append(events, event)
		}
	}
	return events, scanner.Err()
}

// eventsFromTransitions converts newly appended state history into events. It
// is called with only the transitions a write added, so an event is never
// emitted twice for the same transition.
func eventsFromTransitions(run Run, transitions []Transition) []RunEvent {
	events := make([]RunEvent, 0, len(transitions))
	for _, transition := range transitions {
		events = append(events, RunEvent{
			At:     transition.At,
			RunID:  run.ID,
			Type:   EventState,
			From:   transition.From,
			To:     transition.To,
			State:  transition.To,
			Actor:  transition.Actor,
			Reason: transition.Reason,
		})
	}
	return events
}
