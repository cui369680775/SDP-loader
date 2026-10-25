package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/runplan"
	"quic-loader/internal/testspec"
)

// Run is one execution of a TestSpec.
//
// It deliberately keeps the frozen spec and the computed plan, so a number can
// be traced back to the intent and the split that produced it. When those were
// kept only in scripts, the same step produced 122 / 83 / 984 online users and
// nothing on disk explained why.
type Run struct {
	ID          string          `json:"id"`
	SpecHash    string          `json:"spec_hash"`
	Spec        json.RawMessage `json:"spec"`
	Plan        runplan.Plan    `json:"plan"`
	State       string          `json:"state"`
	Environment string          `json:"environment"`
	Specialty   string          `json:"specialty"`
	Actor       string          `json:"actor,omitempty"`
	Reason      string          `json:"reason,omitempty"`
	Jobs        []RunJob        `json:"jobs"`
	History     []Transition    `json:"history"`
	CreatedAt   time.Time       `json:"created_at"`
	UpdatedAt   time.Time       `json:"updated_at"`
	FinishedAt  *time.Time      `json:"finished_at,omitempty"`
	FinalizedAt *time.Time      `json:"finalized_at,omitempty"`
	// StopReason explains why the run ended; it is evidence, not a suggestion.
	StopReason string `json:"stop_reason,omitempty"`
	// Finalize holds what cleanup actually did, so "pools=0" is a measurement
	// rather than a promise.
	Finalize RunFinalize `json:"finalize"`
	Evidence string      `json:"evidence_path,omitempty"`
}

type RunJob struct {
	AgentID string `json:"agent_id"`
	Host    string `json:"host"`
	JobID   string `json:"job_id"`
	Target  int    `json:"target"`
	Path    string `json:"path"`
	Error   string `json:"error,omitempty"`
}

type RunFinalize struct {
	PoolsReleased int      `json:"pools_released"`
	PoolsFailed   int      `json:"pools_failed"`
	ServicesStop  int      `json:"services_stopped"`
	Errors        []string `json:"errors,omitempty"`
}

// RunStore persists runs under the Manager work dir. One JSON file per run
// keeps a corrupt run from taking down the whole list.
type RunStore struct {
	mu     sync.Mutex
	dir    string
	now    func() time.Time
	index  map[string]string
	loaded bool
	// events is optional: when nil the store still works, it just cannot be
	// watched. Keeping it optional lets tests exercise persistence without a
	// log file.
	events *EventLog
	// eventErrors records the last append failure so a caller can tell
	// "state changed but nobody was notified" from a clean update.
	eventErrors []string
}

func NewRunStore(workDir string) *RunStore {
	return &RunStore{dir: filepath.Join(workDir, "runs"), now: time.Now, index: map[string]string{}}
}

// UseEventLog attaches the append-only event stream. It must be called before
// the store is used concurrently.
func (s *RunStore) UseEventLog(events *EventLog) {
	s.events = events
}

// EventErrors returns and clears the recorded append failures.
func (s *RunStore) EventErrors() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.eventErrors) == 0 {
		return nil
	}
	errs := s.eventErrors
	s.eventErrors = nil
	return errs
}

// emitLocked appends an event for every transition a mutation added. A failure
// here must not roll back the state change: the run is already persisted, and
// losing the event is recoverable while losing the state is not.
func (s *RunStore) emitLocked(run Run, before int) {
	if s.events == nil || len(run.History) <= before {
		return
	}
	if err := s.events.Append(eventsFromTransitions(run, run.History[before:])); err != nil {
		s.eventErrors = append(s.eventErrors, fmt.Sprintf("%s: %v", run.ID, err))
	}
}

func (s *RunStore) ensureLoadedLocked() {
	if s.loaded {
		return
	}
	s.loaded = true
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		name := strings.TrimSuffix(entry.Name(), ".json")
		s.index[name] = filepath.Join(s.dir, entry.Name())
	}
}

func runStatePath(dir, runID string) string {
	return filepath.Join(dir, sanitizeRunID(runID)+".json")
}

func (s *RunStore) persistLocked(run Run) error {
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(run, "", "  ")
	if err != nil {
		return err
	}
	path := runStatePath(s.dir, run.ID)
	if err := writeFileAtomic(path, data, 0o644); err != nil {
		return err
	}
	s.index[run.ID] = path
	return nil
}

// Create stores a new run in the created state.
func (s *RunStore) Create(run Run) (Run, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLoadedLocked()
	if run.ID == "" {
		return Run{}, fmt.Errorf("run id is required")
	}
	if _, exists := s.index[run.ID]; exists {
		return Run{}, fmt.Errorf("run %q already exists", run.ID)
	}
	now := s.now()
	run.State = InitialState
	run.CreatedAt = now
	run.UpdatedAt = now
	run.History = []Transition{{From: "", To: InitialState, At: now, Actor: run.Actor, Reason: "created"}}
	if err := s.persistLocked(run); err != nil {
		return Run{}, err
	}
	s.emitLocked(run, 0)
	return run, nil
}

// Get loads one run.
func (s *RunStore) Get(runID string) (Run, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLoadedLocked()
	path, ok := s.index[sanitizeRunID(runID)]
	if !ok {
		return Run{}, fmt.Errorf("run %q not found", runID)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return Run{}, err
	}
	var run Run
	if err := json.Unmarshal(data, &run); err != nil {
		return Run{}, fmt.Errorf("parse run %s: %w", path, err)
	}
	return run, nil
}

// Update applies a mutation under the store lock so two concurrent callers
// cannot interleave a read/modify/write and lose a transition.
func (s *RunStore) Update(runID string, mutate func(*Run) error) (Run, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLoadedLocked()
	path, ok := s.index[sanitizeRunID(runID)]
	if !ok {
		return Run{}, fmt.Errorf("run %q not found", runID)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return Run{}, err
	}
	var run Run
	if err := json.Unmarshal(data, &run); err != nil {
		return Run{}, fmt.Errorf("parse run %s: %w", path, err)
	}
	before := len(run.History)
	if err := mutate(&run); err != nil {
		return Run{}, err
	}
	run.UpdatedAt = s.now()
	if err := s.persistLocked(run); err != nil {
		return Run{}, err
	}
	s.emitLocked(run, before)
	return run, nil
}

// List returns runs newest first.
func (s *RunStore) List(environment string, limit int) ([]Run, error) {
	s.mu.Lock()
	s.ensureLoadedLocked()
	paths := make([]string, 0, len(s.index))
	for _, path := range s.index {
		paths = append(paths, path)
	}
	s.mu.Unlock()

	runs := make([]Run, 0, len(paths))
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var run Run
		if err := json.Unmarshal(data, &run); err != nil {
			continue
		}
		if environment != "" && run.Environment != environment {
			continue
		}
		runs = append(runs, run)
	}
	sort.Slice(runs, func(i, j int) bool { return runs[i].CreatedAt.After(runs[j].CreatedAt) })
	if limit > 0 && len(runs) > limit {
		runs = runs[:limit]
	}
	return runs, nil
}

// IdempotencyKey derives the key for a submit so a retried request resolves to
// the same run instead of starting a second load.
func IdempotencyKey(specHash, environment, slot string) string {
	sum := sha256.Sum256([]byte(specHash + "\x00" + environment + "\x00" + slot))
	return "run-" + hex.EncodeToString(sum[:])[:16]
}

// PlanRun freezes the spec and computes the split for a run that has just been
// created. Only a created run may be planned; re-planning a live run would let
// a caller silently change the target mid-flight.
func (s *RunStore) PlanRun(runID string, document testspec.Document, agents []runplan.AgentInput, actor string) (Run, error) {
	now := s.now()
	return s.Update(runID, func(run *Run) error {
		if run.State != RunCreated {
			return fmt.Errorf("run %s is %s; only a created run can be planned", run.ID, run.State)
		}
		plan, _, err := runplan.Build(document, agents, run.ID)
		if err != nil {
			return err
		}
		encoded, err := json.Marshal(document)
		if err != nil {
			return err
		}
		run.Spec = encoded
		run.SpecHash = plan.SpecHash
		run.Plan = plan
		run.Environment = plan.Environment
		run.Specialty = plan.Specialty
		return run.ApplyTransition(RunPlanned, actor, "plan created", now)
	})
}

// FreezeGuard blocks edits to the spec once a run is executing.
func FreezeGuard(run Run) error {
	switch run.State {
	case RunQueued, RunRunning, RunStopping:
		return fmt.Errorf("run %s is %s; its spec is frozen and its stop thresholds cannot be relaxed", run.ID, run.State)
	}
	return nil
}
