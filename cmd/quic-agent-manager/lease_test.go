package main

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func newTestLeaseStore(t *testing.T, now func() time.Time) *LeaseStore {
	t.Helper()
	store := NewLeaseStore(filepath.Join(t.TempDir(), "leases.json"))
	if now != nil {
		store.now = now
	}
	return store
}

func TestLeaseAcquireAndRelease(t *testing.T) {
	store := newTestLeaseStore(t, nil)

	lease, err := store.Acquire("103", "run-1", "alice", "max online ladder")
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	if lease.RunID != "run-1" || lease.Environment != "103" {
		t.Fatalf("unexpected lease: %+v", lease)
	}
	if _, ok := store.Get("103"); !ok {
		t.Fatal("lease not visible after acquire")
	}
	if err := store.Release("103", "run-1"); err != nil {
		t.Fatalf("release: %v", err)
	}
	if _, ok := store.Get("103"); ok {
		t.Fatal("lease still present after release")
	}
}

func TestLeaseBlocksASecondRunOnTheSameEnvironment(t *testing.T) {
	store := newTestLeaseStore(t, nil)
	if _, err := store.Acquire("104", "run-1", "alice", ""); err != nil {
		t.Fatalf("first acquire: %v", err)
	}

	_, err := store.Acquire("104", "run-2", "bob", "")
	if err == nil {
		t.Fatal("second run acquired a held environment")
	}
	var conflict LeaseConflict
	if !errors.As(err, &conflict) {
		t.Fatalf("want LeaseConflict, got %T: %v", err, err)
	}
	if conflict.Holder != "run-1" {
		t.Fatalf("conflict holder = %q, want run-1", conflict.Holder)
	}
}

func TestLeaseAllowsDifferentEnvironmentsInParallel(t *testing.T) {
	store := newTestLeaseStore(t, nil)
	if _, err := store.Acquire("103", "run-1", "alice", ""); err != nil {
		t.Fatalf("acquire 103: %v", err)
	}
	if _, err := store.Acquire("27", "run-2", "bob", ""); err != nil {
		t.Fatalf("acquire 27: %v", err)
	}
	if len(store.List()) != 2 {
		t.Fatalf("want 2 leases, got %d", len(store.List()))
	}
}

func TestLeaseReacquireBySameRunRenews(t *testing.T) {
	store := newTestLeaseStore(t, nil)
	first, err := store.Acquire("103", "run-1", "alice", "")
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.Acquire("103", "run-1", "alice", "")
	if err != nil {
		t.Fatalf("re-acquire by the same run must renew, not fail: %v", err)
	}
	if !second.ExpiresAt.After(first.ExpiresAt) && !second.ExpiresAt.Equal(first.ExpiresAt) {
		t.Fatalf("expiry moved backwards: %v -> %v", first.ExpiresAt, second.ExpiresAt)
	}
}

func TestLeaseExpiresAndBecomesAvailable(t *testing.T) {
	current := time.Date(2026, 10, 22, 10, 0, 0, 0, time.UTC)
	store := newTestLeaseStore(t, func() time.Time { return current })
	if _, err := store.Acquire("103", "run-1", "alice", ""); err != nil {
		t.Fatal(err)
	}

	current = current.Add(LeaseTTL + time.Second)
	if _, ok := store.Get("103"); ok {
		t.Fatal("expired lease still reported as live")
	}
	if _, err := store.Acquire("103", "run-2", "bob", ""); err != nil {
		t.Fatalf("expired lease must free the environment: %v", err)
	}
}

func TestLeaseRenewRequiresTheSameRun(t *testing.T) {
	store := newTestLeaseStore(t, nil)
	if _, err := store.Acquire("103", "run-1", "alice", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Renew("103", "run-2"); !errors.Is(err, ErrNoLease) {
		t.Fatalf("want ErrNoLease, got %v", err)
	}
	if _, err := store.Renew("103", "run-1"); err != nil {
		t.Fatalf("renew by holder failed: %v", err)
	}
}

func TestLeaseReleaseByNonHolderIsANoOp(t *testing.T) {
	store := newTestLeaseStore(t, nil)
	if _, err := store.Acquire("103", "run-1", "alice", ""); err != nil {
		t.Fatal(err)
	}
	// finalize must be safe to call twice, and a stale run must not be able to
	// free an environment it no longer owns.
	if err := store.Release("103", "run-2"); err != nil {
		t.Fatalf("release by non-holder errored: %v", err)
	}
	if _, ok := store.Get("103"); !ok {
		t.Fatal("non-holder release freed the lease")
	}
}

func TestLeaseSurvivesProcessRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "leases.json")
	first := NewLeaseStore(path)
	if _, err := first.Acquire("27", "run-1", "alice", "restart test"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("lease file not written: %v", err)
	}

	second := NewLeaseStore(path)
	lease, ok := second.Get("27")
	if !ok || lease.RunID != "run-1" {
		t.Fatalf("lease lost across restart: %+v %v", lease, ok)
	}
}

func TestLeaseConcurrentAcquireHasOneWinner(t *testing.T) {
	store := newTestLeaseStore(t, nil)
	var wg sync.WaitGroup
	var mu sync.Mutex
	winners := 0
	for index := 0; index < 20; index++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			if _, err := store.Acquire("103", runIDForTest(id), "tester", ""); err == nil {
				mu.Lock()
				winners++
				mu.Unlock()
			}
		}(index)
	}
	wg.Wait()
	if winners != 1 {
		t.Fatalf("want exactly one winner, got %d", winners)
	}
}

func runIDForTest(index int) string {
	return "run-" + string(rune('a'+index%26))
}
