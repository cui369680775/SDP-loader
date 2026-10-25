package main

import (
	"fmt"
	"strings"
	"time"
)

// Run states. The transitions are a closed set: a run cannot jump from
// "planned" straight to "completed", because that would skip finalize and leave
// client pools behind for the next environment to inherit.
const (
	RunCreated   = "created"
	RunPlanned   = "planned"
	RunQueued    = "queued"
	RunRunning   = "running"
	RunStopping  = "stopping"
	RunStopped   = "stopped"
	RunFailed    = "failed"
	RunComplete  = "completed"
	RunFinalized = "finalized"
)

// terminalStates need a finalize before they can be evidence.
var terminalStates = map[string]bool{
	RunStopped:  true,
	RunFailed:   true,
	RunComplete: true,
}

// Transition describes one state change with enough context to audit it later.
type Transition struct {
	From   string    `json:"from"`
	To     string    `json:"to"`
	At     time.Time `json:"at"`
	Actor  string    `json:"actor"`
	Reason string    `json:"reason,omitempty"`
}

// allowedTransitions is the single source of truth for the state machine.
var allowedTransitions = map[string][]string{
	RunCreated:  {RunPlanned, RunFailed},
	RunPlanned:  {RunQueued, RunFailed},
	RunQueued:   {RunRunning, RunStopping, RunFailed},
	RunRunning:  {RunStopping, RunComplete, RunFailed},
	RunStopping: {RunStopped, RunFailed},
	// Terminal states can only move to finalized, so evidence is always
	// produced from a settled run rather than a live one.
	RunStopped:   {RunFinalized},
	RunFailed:    {RunFinalized},
	RunComplete:  {RunFinalized},
	RunFinalized: {},
}

// CanTransition reports whether a state change is legal and explains why not.
func CanTransition(from, to string) error {
	allowed, known := allowedTransitions[from]
	if !known {
		return fmt.Errorf("unknown run state %q", from)
	}
	for _, candidate := range allowed {
		if candidate == to {
			return nil
		}
	}
	return fmt.Errorf("illegal transition %s -> %s (allowed from %s: %s)", from, to, from, strings.Join(allowed, ", "))
}

// ApplyTransition validates and records a transition. The caller owns storage;
// this only enforces the rules.
func (r *Run) ApplyTransition(to, actor, reason string, now time.Time) error {
	if err := CanTransition(r.State, to); err != nil {
		return err
	}
	r.History = append(r.History, Transition{From: r.State, To: to, At: now, Actor: actor, Reason: reason})
	r.State = to
	r.UpdatedAt = now
	return nil
}

// RequiresFinalize reports whether the run still owes cleanup.
func (r Run) RequiresFinalize() bool {
	return terminalStates[r.State]
}

// IsDirty is true when a run has settled but was never finalized. Dirty runs
// may have left client pools behind, so they must not feed a report.
func (r Run) IsDirty() bool {
	return r.RequiresFinalize()
}

// InitialState is where every run starts.
const InitialState = RunCreated
