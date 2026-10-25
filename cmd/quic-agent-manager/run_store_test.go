package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"quic-loader/internal/runplan"
	"quic-loader/internal/testspec"
)

func newRunStore(t *testing.T) *RunStore {
	t.Helper()
	return NewRunStore(t.TempDir())
}

func planDocument(t *testing.T) testspec.Document {
	t.Helper()
	spec := `apiVersion: sdp-perf/v1
kind: TestRun
metadata:
  name: runplan-test
spec:
  environmentRef: "103"
  specialty: max_online_users
  execution:
    strictContract: true
  workload:
    template: online_users
    targetOnlineUsers: 450
    rampUpSec: 60
    holdSec: 120
`
	document, err := testspec.Parse([]byte(spec), true)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	return document
}

func threeRunAgents() []runplan.AgentInput {
	return []runplan.AgentInput{
		{ID: "a1", Host: "10.19.240.28", Weight: 1},
		{ID: "a2", Host: "10.19.240.29", Weight: 1},
		{ID: "a3", Host: "10.19.240.30", Weight: 1},
	}
}

func TestRunStoreCreateAndGet(t *testing.T) {
	store := newRunStore(t)
	created, err := store.Create(Run{ID: "run-1", Actor: "alice"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if created.State != RunCreated {
		t.Fatalf("state = %s", created.State)
	}
	loaded, err := store.Get("run-1")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if loaded.ID != "run-1" || len(loaded.History) != 1 {
		t.Fatalf("unexpected run: %+v", loaded)
	}
}

func TestRunStoreRejectsDuplicateID(t *testing.T) {
	store := newRunStore(t)
	if _, err := store.Create(Run{ID: "run-1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Create(Run{ID: "run-1"}); err == nil {
		t.Fatal("duplicate run id was accepted")
	}
}

func TestPlanRunFreezesSpecAndSplit(t *testing.T) {
	store := newRunStore(t)
	if _, err := store.Create(Run{ID: "run-1"}); err != nil {
		t.Fatal(err)
	}
	planned, err := store.PlanRun("run-1", planDocument(t), threeRunAgents(), "alice")
	if err != nil {
		t.Fatalf("plan: %v", err)
	}
	if planned.State != RunPlanned {
		t.Fatalf("state = %s", planned.State)
	}
	if len(planned.Spec) == 0 || planned.SpecHash == "" {
		t.Fatal("spec was not frozen")
	}
	sum := 0
	for _, shard := range planned.Plan.Shards {
		sum += shard.Target
	}
	if sum != 450 {
		t.Fatalf("split sums to %d, want 450", sum)
	}
	if planned.Environment != "103" {
		t.Fatalf("environment = %q", planned.Environment)
	}
}

func TestPlanRunRefusesNonCreatedRun(t *testing.T) {
	store := newRunStore(t)
	if _, err := store.Create(Run{ID: "run-1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.PlanRun("run-1", planDocument(t), threeRunAgents(), "alice"); err != nil {
		t.Fatal(err)
	}
	// Re-planning would let a caller change the target after the run exists.
	if _, err := store.PlanRun("run-1", planDocument(t), threeRunAgents(), "alice"); err == nil {
		t.Fatal("a planned run was re-planned")
	}
}

func TestRunStoreSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	first := NewRunStore(dir)
	if _, err := first.Create(Run{ID: "run-persist"}); err != nil {
		t.Fatal(err)
	}
	if _, err := first.PlanRun("run-persist", planDocument(t), threeRunAgents(), "alice"); err != nil {
		t.Fatal(err)
	}

	second := NewRunStore(dir)
	loaded, err := second.Get("run-persist")
	if err != nil {
		t.Fatalf("run lost across restart: %v", err)
	}
	if loaded.State != RunPlanned || len(loaded.Plan.Shards) != 3 {
		t.Fatalf("unexpected reloaded run: %+v", loaded)
	}
}

func TestRunStoreListFiltersByEnvironment(t *testing.T) {
	store := newRunStore(t)
	if _, err := store.Create(Run{ID: "run-a", Environment: "103"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Create(Run{ID: "run-b", Environment: "104"}); err != nil {
		t.Fatal(err)
	}
	runs, err := store.List("103", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 1 || runs[0].ID != "run-a" {
		t.Fatalf("filtered list = %+v", runs)
	}
}

func TestRunStoreUpdateIsSerialised(t *testing.T) {
	store := newRunStore(t)
	if _, err := store.Create(Run{ID: "run-1"}); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for index := 0; index < 10; index++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = store.Update("run-1", func(run *Run) error {
				run.StopReason = strings.Repeat("x", 1)
				return nil
			})
		}()
	}
	wg.Wait()
	loaded, err := store.Get("run-1")
	if err != nil {
		t.Fatalf("run corrupted by concurrent updates: %v", err)
	}
	if loaded.ID != "run-1" {
		t.Fatalf("run id lost: %+v", loaded)
	}
}

func TestIdempotencyKeyIsStableAndDistinct(t *testing.T) {
	first := IdempotencyKey("sha256:abc", "103", "max_online_users")
	second := IdempotencyKey("sha256:abc", "103", "max_online_users")
	if first != second {
		t.Fatalf("same input produced %q and %q", first, second)
	}
	other := IdempotencyKey("sha256:abc", "104", "max_online_users")
	if first == other {
		t.Fatal("different environments produced the same key")
	}
	if !strings.HasPrefix(first, "run-") {
		t.Fatalf("key %q lacks the run prefix", first)
	}
}

func TestFreezeGuardBlocksLiveRuns(t *testing.T) {
	for _, state := range []string{RunQueued, RunRunning, RunStopping} {
		if err := FreezeGuard(Run{ID: "run-1", State: state}); err == nil {
			t.Fatalf("%s must be frozen", state)
		}
	}
	for _, state := range []string{RunPlanned, RunStopped, RunFinalized} {
		if err := FreezeGuard(Run{ID: "run-1", State: state}); err != nil {
			t.Fatalf("%s should not be frozen: %v", state, err)
		}
	}
}

func TestRunStoreCreatesReadableJSON(t *testing.T) {
	dir := t.TempDir()
	store := NewRunStore(dir)
	if _, err := store.Create(Run{ID: "run-1"}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "runs", "run-1.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("run state file missing: %v", err)
	}
	var roundTrip Run
	if err := json.Unmarshal(data, &roundTrip); err != nil {
		t.Fatalf("run JSON on disk is not parsable: %v", err)
	}
	if roundTrip.ID != "run-1" || roundTrip.State != RunCreated {
		t.Fatalf("unexpected persisted run: %+v", roundTrip)
	}
}
