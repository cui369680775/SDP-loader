package vuscheduler

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"quic-loader/internal/loadplan"
)

type recordingSource struct {
	mu          sync.Mutex
	assignments []Assignment
	next        int
}

func (s *recordingSource) Next() (Assignment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.next >= len(s.assignments) {
		return Assignment{}, ErrAssignmentExhausted
	}
	assignment := s.assignments[s.next]
	s.next++
	return assignment, nil
}

func (s *recordingSource) Retire(Assignment) {}

type recordedUser struct {
	assignment  Assignment
	initializes int
	iterations  int
	cleanups    int
}

type recordingFactory struct {
	mu    sync.Mutex
	users map[int]*recordedUser
}

func newRecordingFactory() *recordingFactory {
	return &recordingFactory{users: make(map[int]*recordedUser)}
}

func (f *recordingFactory) build(assignment Assignment, _ Reporter) Worker {
	f.mu.Lock()
	f.users[assignment.UserID] = &recordedUser{assignment: assignment}
	f.mu.Unlock()
	return &recordingWorker{factory: f, id: assignment.UserID}
}

func (f *recordingFactory) user(id int) recordedUser {
	f.mu.Lock()
	defer f.mu.Unlock()
	return *f.users[id]
}

func (f *recordingFactory) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.users)
}

type recordingWorker struct {
	factory *recordingFactory
	id      int
}

type cleanupErrorWorker struct{}

func (cleanupErrorWorker) Initialize(context.Context) error { return nil }
func (cleanupErrorWorker) Iterate(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(time.Millisecond):
		return nil
	}
}
func (cleanupErrorWorker) Cleanup(context.Context) error { return errors.New("cleanup failed") }

func (w *recordingWorker) Initialize(context.Context) error {
	w.factory.mu.Lock()
	w.factory.users[w.id].initializes++
	w.factory.mu.Unlock()
	return nil
}

func (w *recordingWorker) Iterate(ctx context.Context) error {
	w.factory.mu.Lock()
	w.factory.users[w.id].iterations++
	w.factory.mu.Unlock()
	timer := time.NewTimer(time.Millisecond)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (w *recordingWorker) Cleanup(context.Context) error {
	w.factory.mu.Lock()
	w.factory.users[w.id].cleanups++
	w.factory.mu.Unlock()
	return nil
}

func mustPlan(t *testing.T, stages []loadplan.Stage) loadplan.Plan {
	t.Helper()
	plan, err := (loadplan.Plan{Model: loadplan.ModelStaircase, Stages: stages}).Validated()
	if err != nil {
		t.Fatal(err)
	}
	return plan
}

func sourceFor(count int) *recordingSource {
	assignments := make([]Assignment, 0, count)
	for i := 0; i < count; i++ {
		assignments = append(assignments, Assignment{UserID: i + 1, ScenarioID: "scenario-a", CSVRow: i})
	}
	return &recordingSource{assignments: assignments}
}

func TestSchedulerReportsIterationAndCleanupMetrics(t *testing.T) {
	plan := mustPlan(t, []loadplan.Stage{{ID: "hold", TargetConcurrency: 1, Hold: 8 * time.Millisecond}})
	result := Run(context.Background(), plan, sourceFor(1), func(Assignment, Reporter) Worker { return cleanupErrorWorker{} }, Options{Tick: time.Millisecond})

	if result.Iterations == 0 || result.IterationTime <= 0 {
		t.Fatalf("iteration metrics=%d/%s", result.Iterations, result.IterationTime)
	}
	if result.CleanupErrors == 0 {
		t.Fatal("expected cleanup error to be observable")
	}
}

func TestSchedulerPreservesUsersAcrossStageGrowth(t *testing.T) {
	plan := mustPlan(t, []loadplan.Stage{
		{ID: "one", TargetConcurrency: 2, Hold: 20 * time.Millisecond},
		{ID: "two", TargetConcurrency: 4, Transition: 10 * time.Millisecond, Hold: 20 * time.Millisecond},
	})
	factory := newRecordingFactory()
	result := Run(context.Background(), plan, sourceFor(4), factory.build, Options{Tick: time.Millisecond})

	if got, want := factory.count(), 4; got != want {
		t.Fatalf("unique users started=%d want %d", got, want)
	}
	for id := 1; id <= 4; id++ {
		user := factory.user(id)
		if user.initializes != 1 {
			t.Fatalf("user %d initialized %d times", id, user.initializes)
		}
		if user.cleanups != 1 {
			t.Fatalf("user %d cleaned up %d times", id, user.cleanups)
		}
	}
	if result.PeakTarget != 4 {
		t.Fatalf("peak target=%d want 4", result.PeakTarget)
	}
}

func TestSchedulerRunsCleanupOnceForEveryRetiredUser(t *testing.T) {
	plan := mustPlan(t, []loadplan.Stage{
		{ID: "up", TargetConcurrency: 2, Hold: 15 * time.Millisecond},
		{ID: "down", TargetConcurrency: 1, Transition: 15 * time.Millisecond, Hold: 15 * time.Millisecond},
	})
	factory := newRecordingFactory()
	Run(context.Background(), plan, sourceFor(2), factory.build, Options{Tick: time.Millisecond})

	cleaned := 0
	for id := 1; id <= 2; id++ {
		if factory.user(id).cleanups != 1 {
			t.Fatalf("user %d cleanup=%d want 1", id, factory.user(id).cleanups)
		}
		if factory.user(id).iterations > 0 {
			cleaned++
		}
	}
	if cleaned == 0 {
		t.Fatal("expected at least one user to execute before cleanup")
	}
}

func TestSchedulerPinsScenarioAndCSVIdentityForUserLifetime(t *testing.T) {
	plan := mustPlan(t, []loadplan.Stage{{ID: "hold", TargetConcurrency: 2, Hold: 20 * time.Millisecond}})
	source := &recordingSource{assignments: []Assignment{
		{UserID: 1, ScenarioID: "scenario-a", CSVRow: 10},
		{UserID: 2, ScenarioID: "scenario-b", CSVRow: 11},
	}}
	factory := newRecordingFactory()
	Run(context.Background(), plan, source, factory.build, Options{Tick: time.Millisecond})

	if got := factory.user(1).assignment; got.ScenarioID != "scenario-a" || got.CSVRow != 10 {
		t.Fatalf("user 1 assignment changed: %#v", got)
	}
	if got := factory.user(2).assignment; got.ScenarioID != "scenario-b" || got.CSVRow != 11 {
		t.Fatalf("user 2 assignment changed: %#v", got)
	}
}

func TestSchedulerBoundsRetainedSnapshotsAndKeepsPeaks(t *testing.T) {
	plan := mustPlan(t, []loadplan.Stage{{ID: "hold", TargetConcurrency: 2, Hold: 30 * time.Millisecond}})
	factory := newRecordingFactory()
	result := Run(context.Background(), plan, sourceFor(2), factory.build, Options{
		Tick:             time.Millisecond,
		SnapshotInterval: 5 * time.Millisecond,
		MaxSnapshots:     3,
	})
	if len(result.Snapshots) == 0 || len(result.Snapshots) > 3 {
		t.Fatalf("retained snapshots=%d want 1..3", len(result.Snapshots))
	}
	if result.PeakOnline < 1 || result.PeakReady < 1 {
		t.Fatalf("peak fields not tracked: online=%d ready=%d", result.PeakOnline, result.PeakReady)
	}
	if got := RetentionSnapshotInterval(48*time.Hour, 1800); got <= 0 || got > 5*time.Minute {
		t.Fatalf("48h retention interval=%s", got)
	}
}
