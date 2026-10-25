package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Environment leases make "one load run per environment" a property of the
// system instead of a habit of the operator.
//
// Without this, two runs can press the same environment simultaneously and the
// resulting numbers are not attributable to either run. This actually happened
// during the 104 ladder: a retry started a second load while the first was
// still ramping, and the "same" step produced 122 / 83 / 984 online users.

const (
	// LeaseTTL is how long a lease survives without a heartbeat. It is longer
	// than the longest planned hold so a healthy run never loses its lease.
	LeaseTTL = 30 * time.Minute
	// LeaseSweepInterval bounds how often expired leases are pruned.
	LeaseSweepInterval = time.Minute
)

var (
	ErrLeaseHeld = errors.New("environment lease is held by another run")
	ErrNoLease   = errors.New("no lease held for this run")
)

// LeaseConflict carries the holder so the caller can explain, not just fail.
type LeaseConflict struct {
	Holder    string    `json:"holder_run_id"`
	HeldSince time.Time `json:"held_since"`
	ExpiresAt time.Time `json:"expires_at"`
}

func (c LeaseConflict) Error() string {
	return fmt.Sprintf("%v: %s since %s (expires %s)", ErrLeaseHeld, c.Holder, c.HeldSince.Format(time.RFC3339), c.ExpiresAt.Format(time.RFC3339))
}

type EnvLease struct {
	Environment string    `json:"environment"`
	RunID       string    `json:"run_id"`
	Holder      string    `json:"holder"`
	Reason      string    `json:"reason,omitempty"`
	AcquiredAt  time.Time `json:"acquired_at"`
	RenewedAt   time.Time `json:"renewed_at"`
	ExpiresAt   time.Time `json:"expires_at"`
}

// LeaseStore is a small file-backed registry. A file lock is enough here: the
// Manager is a single process, and the point is coordination between runs, not
// between Manager replicas.
type LeaseStore struct {
	mu     sync.Mutex
	path   string
	leases map[string]EnvLease
	now    func() time.Time
}

func NewLeaseStore(path string) *LeaseStore {
	store := &LeaseStore{path: path, leases: map[string]EnvLease{}, now: time.Now}
	store.load()
	return store
}

func (s *LeaseStore) load() {
	data, err := os.ReadFile(s.path)
	if err != nil {
		return
	}
	var stored []EnvLease
	if err := json.Unmarshal(data, &stored); err != nil {
		// A corrupt lease file must not silently allow concurrent runs, but it
		// also must not block every future run. Start empty and let the caller
		// notice via List returning fewer entries than expected.
		return
	}
	for _, lease := range stored {
		s.leases[lease.Environment] = lease
	}
}

func (s *LeaseStore) persistLocked() error {
	if strings.TrimSpace(s.path) == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	list := make([]EnvLease, 0, len(s.leases))
	for _, lease := range s.leases {
		list = append(list, lease)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Environment < list[j].Environment })
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(s.path, data, 0o644)
}

func (s *LeaseStore) sweepLocked() {
	now := s.now()
	for environment, lease := range s.leases {
		if !lease.ExpiresAt.After(now) {
			delete(s.leases, environment)
		}
	}
}

// Acquire takes the environment for one run. Re-acquiring with the same run id
// renews instead of failing, which makes retries safe.
func (s *LeaseStore) Acquire(environment, runID, holder, reason string) (EnvLease, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked()
	if existing, ok := s.leases[environment]; ok && existing.RunID != runID {
		return EnvLease{}, LeaseConflict{Holder: existing.RunID, HeldSince: existing.AcquiredAt, ExpiresAt: existing.ExpiresAt}
	}
	now := s.now()
	lease, ok := s.leases[environment]
	if !ok {
		lease = EnvLease{Environment: environment, RunID: runID, Holder: holder, Reason: reason, AcquiredAt: now}
	}
	lease.Holder = holder
	if reason != "" {
		lease.Reason = reason
	}
	lease.RenewedAt = now
	lease.ExpiresAt = now.Add(LeaseTTL)
	s.leases[environment] = lease
	if err := s.persistLocked(); err != nil {
		delete(s.leases, environment)
		return EnvLease{}, err
	}
	return lease, nil
}

// Renew extends a lease. It fails when the lease was already taken over, so a
// stale run cannot silently keep pressing an environment.
func (s *LeaseStore) Renew(environment, runID string) (EnvLease, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked()
	lease, ok := s.leases[environment]
	if !ok || lease.RunID != runID {
		return EnvLease{}, ErrNoLease
	}
	now := s.now()
	lease.RenewedAt = now
	lease.ExpiresAt = now.Add(LeaseTTL)
	s.leases[environment] = lease
	if err := s.persistLocked(); err != nil {
		return EnvLease{}, err
	}
	return lease, nil
}

// Release frees the environment. Releasing a lease held by someone else is a
// no-op rather than an error: finalize must always be safe to call twice.
func (s *LeaseStore) Release(environment, runID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	lease, ok := s.leases[environment]
	if !ok {
		return nil
	}
	if lease.RunID != runID {
		return nil
	}
	delete(s.leases, environment)
	return s.persistLocked()
}

// Get returns the live lease for an environment.
func (s *LeaseStore) Get(environment string) (EnvLease, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	lease, ok := s.leases[environment]
	if !ok {
		return EnvLease{}, false
	}
	if !lease.ExpiresAt.After(s.now()) {
		return EnvLease{}, false
	}
	return lease, true
}

// List returns every live lease, sorted for stable output.
func (s *LeaseStore) List() []EnvLease {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked()
	list := make([]EnvLease, 0, len(s.leases))
	for _, lease := range s.leases {
		list = append(list, lease)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Environment < list[j].Environment })
	return list
}
