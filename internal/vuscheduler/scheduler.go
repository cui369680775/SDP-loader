package vuscheduler

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"quic-loader/internal/loadplan"
)

var ErrAssignmentExhausted = errors.New("virtual-user assignment source exhausted")

const defaultMaxRetainedSnapshots = 1800

type UserState string

const (
	StatePending      UserState = "pending"
	StateInitializing UserState = "initializing"
	StateReady        UserState = "ready"
	StateOnline       UserState = "online"
	StateLooping      UserState = "looping"
	StateCleanup      UserState = "cleanup"
	StateDone         UserState = "done"
	StateFailed       UserState = "failed"
)

type Assignment struct {
	UserID     int
	ScenarioID string
	CSVRow     int
}

type IterationResult struct {
	Success  bool
	Duration time.Duration
}

type Reporter interface {
	State(UserState)
	Iteration(IterationResult)
}

type Worker interface {
	Initialize(context.Context) error
	Iterate(context.Context) error
	Cleanup(context.Context) error
}

type Factory func(Assignment, Reporter) Worker

type AssignmentSource interface {
	Next() (Assignment, error)
	Retire(Assignment)
}

type Options struct {
	Tick           time.Duration
	CleanupTimeout time.Duration
	Snapshot       func(Snapshot)
	// SnapshotInterval limits how often snapshots are retained in Result.Snapshots
	// and emitted to Snapshot. 0 means every scheduler tick (useful for short tests).
	SnapshotInterval time.Duration
	// MaxSnapshots caps the retained snapshot ring; 0 uses the default (1800).
	MaxSnapshots int
}

type Snapshot struct {
	At           time.Time
	StageID      string
	Target       int
	Started      int
	Initializing int
	Ready        int
	Online       int
	Looping      int
	Cleaning     int
	Done         int
	Failed       int
}

type Result struct {
	StartedUsers   int
	RetiredUsers   int
	PeakTarget     int
	PeakOnline     int
	PeakReady      int
	PeakLooping    int
	AssignmentErrs int
	Iterations     int64
	IterationTime  time.Duration
	CleanupErrors  int64
	Snapshots      []Snapshot
}

type runningUser struct {
	assignment Assignment
	worker     Worker
	cancel     context.CancelFunc
	state      atomic.Value
}

func (u *runningUser) setState(state UserState) { u.state.Store(state) }

func (u *runningUser) currentState() UserState {
	value, _ := u.state.Load().(UserState)
	return value
}

type runtime struct {
	mu            sync.Mutex
	users         map[int]*runningUser
	result        Result
	snapshots     []Snapshot
	peakOnline    int
	peakReady     int
	peakLooping   int
	maxSnapshots  int
	snapshotEvery time.Duration
	lastSnapshot  time.Time
	workers       sync.WaitGroup
	iterations    atomic.Int64
	iterationTime atomic.Int64
	cleanupErrors atomic.Int64
}

// RetentionSnapshotInterval returns a snapshot cadence that keeps roughly
// targetPoints samples across the whole run. It bounds memory and summary size
// for multi-day runs while preserving full-run coverage.
func RetentionSnapshotInterval(total time.Duration, targetPoints int) time.Duration {
	if total <= 0 || targetPoints <= 0 {
		return time.Second
	}
	interval := total / time.Duration(targetPoints)
	if interval < time.Second {
		interval = time.Second
	}
	if remainder := interval % time.Second; remainder != 0 {
		interval += time.Second - remainder
	}
	if interval > 5*time.Minute {
		interval = 5 * time.Minute
	}
	return interval
}

type reporter struct {
	runtime *runtime
	user    *runningUser
}

func (r reporter) State(state UserState) {
	if r.user != nil {
		r.user.setState(state)
	}
}

func (r reporter) Iteration(result IterationResult) {
	if r.runtime == nil {
		return
	}
	r.runtime.iterations.Add(1)
	r.runtime.iterationTime.Add(result.Duration.Nanoseconds())
}

func Run(ctx context.Context, plan loadplan.Plan, assignments AssignmentSource, factory Factory, opts Options) Result {
	if ctx == nil {
		ctx = context.Background()
	}
	if opts.Tick <= 0 {
		opts.Tick = 10 * time.Millisecond
	}
	if opts.CleanupTimeout <= 0 {
		opts.CleanupTimeout = 5 * time.Second
	}

	runCtx, stop := context.WithCancel(ctx)
	defer stop()
	maxSnapshots := opts.MaxSnapshots
	if maxSnapshots <= 0 {
		maxSnapshots = defaultMaxRetainedSnapshots
	}
	rt := &runtime{
		users:         make(map[int]*runningUser),
		maxSnapshots:  maxSnapshots,
		snapshotEvery: opts.SnapshotInterval,
	}
	started := time.Now()
	deadline := started.Add(plan.PlannedDuration())
	ticker := time.NewTicker(opts.Tick)
	defer ticker.Stop()

	reconcile := func(now time.Time) {
		elapsed := now.Sub(started)
		target := plan.TargetAt(elapsed)
		if target > plan.PeakConcurrency() {
			target = plan.PeakConcurrency()
		}
		rt.mu.Lock()
		active := len(rt.users)
		if target > rt.result.PeakTarget {
			rt.result.PeakTarget = target
		}
		toStart := target - active
		toRetire := active - target
		retire := make([]*runningUser, 0, maxInt(toRetire, 0))
		if toRetire > 0 {
			for _, user := range rt.users {
				if user.currentState() == StateCleanup || user.currentState() == StateDone {
					continue
				}
				retire = append(retire, user)
				if len(retire) == toRetire {
					break
				}
			}
		}
		rt.mu.Unlock()

		retiredAssignments := make([]Assignment, 0, len(retire))
		rt.mu.Lock()
		for _, user := range retire {
			if current, ok := rt.users[user.assignment.UserID]; ok && current.currentState() != StateCleanup {
				current.setState(StateCleanup)
				current.cancel()
				retiredAssignments = append(retiredAssignments, current.assignment)
				rt.result.RetiredUsers++
			}
		}
		rt.mu.Unlock()
		for _, assignment := range retiredAssignments {
			assignments.Retire(assignment)
		}

		for i := 0; i < toStart; i++ {
			assignment, err := assignments.Next()
			if err != nil {
				rt.mu.Lock()
				rt.result.AssignmentErrs++
				rt.mu.Unlock()
				break
			}
			startUser(runCtx, rt, assignment, factory, opts.CleanupTimeout)
		}
		snapshot, _ := rt.recordSnapshot(plan, elapsed, now)
		if opts.Snapshot != nil {
			opts.Snapshot(snapshot)
		}
	}

	reconcile(started)
	for {
		select {
		case <-runCtx.Done():
			stopUsers(rt)
			return rt.finish()
		case now := <-ticker.C:
			if !now.Before(deadline) {
				stopUsers(rt)
				return rt.finish()
			}
			reconcile(now)
		}
	}
}

func startUser(ctx context.Context, rt *runtime, assignment Assignment, factory Factory, cleanupTimeout time.Duration) {
	userCtx, cancel := context.WithCancel(ctx)
	entry := &runningUser{assignment: assignment, cancel: cancel}
	entry.setState(StateInitializing)
	progress := reporter{runtime: rt, user: entry}
	worker := factory(assignment, progress)
	entry.worker = worker
	rt.mu.Lock()
	if _, exists := rt.users[assignment.UserID]; exists {
		rt.mu.Unlock()
		cancel()
		return
	}
	rt.users[assignment.UserID] = entry
	rt.result.StartedUsers++
	rt.mu.Unlock()

	rt.workers.Add(1)
	go func() {
		defer rt.workers.Done()
		defer func() {
			cancel()
			rt.mu.Lock()
			delete(rt.users, assignment.UserID)
			rt.mu.Unlock()
		}()

		if err := worker.Initialize(userCtx); err != nil {
			entry.setState(StateFailed)
			if err := runCleanup(worker, cleanupTimeout); err != nil {
				rt.cleanupErrors.Add(1)
			}
			return
		}
		entry.setState(StateReady)
		entry.setState(StateOnline)
		for {
			select {
			case <-userCtx.Done():
				if err := runCleanup(worker, cleanupTimeout); err != nil {
					rt.cleanupErrors.Add(1)
				}
				entry.setState(StateDone)
				return
			default:
			}
			entry.setState(StateLooping)
			started := time.Now()
			err := worker.Iterate(userCtx)
			progress.Iteration(IterationResult{Success: err == nil, Duration: time.Since(started)})
			if err != nil {
				if userCtx.Err() == nil {
					entry.setState(StateFailed)
				}
				if cleanupErr := runCleanup(worker, cleanupTimeout); cleanupErr != nil {
					rt.cleanupErrors.Add(1)
				}
				return
			}
			entry.setState(StateOnline)
		}
	}()
}

func runCleanup(worker Worker, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return worker.Cleanup(ctx)
}

func stopUsers(rt *runtime) {
	rt.mu.Lock()
	users := make([]*runningUser, 0, len(rt.users))
	for _, user := range rt.users {
		users = append(users, user)
		user.setState(StateCleanup)
		user.cancel()
	}
	rt.mu.Unlock()
	// A worker can be inside a request when cancellation is requested. Do not
	// let callers tear down shared result channels until every worker has exited.
	rt.workers.Wait()
}

func (rt *runtime) recordSnapshot(plan loadplan.Plan, elapsed time.Duration, at time.Time) (Snapshot, bool) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	stage, _ := plan.StageAt(elapsed)
	snapshot := Snapshot{At: at, StageID: stage.ID, Target: plan.TargetAt(elapsed)}
	for _, user := range rt.users {
		snapshot.Started++
		switch user.currentState() {
		case StateInitializing, StatePending:
			snapshot.Initializing++
		case StateReady:
			snapshot.Ready++
		case StateOnline:
			snapshot.Ready++
			snapshot.Online++
		case StateLooping:
			snapshot.Ready++
			snapshot.Online++
			snapshot.Looping++
		case StateCleanup:
			snapshot.Cleaning++
		case StateDone:
			snapshot.Done++
		case StateFailed:
			snapshot.Failed++
		}
	}
	if snapshot.Online > rt.peakOnline {
		rt.peakOnline = snapshot.Online
	}
	if snapshot.Ready > rt.peakReady {
		rt.peakReady = snapshot.Ready
	}
	if snapshot.Looping > rt.peakLooping {
		rt.peakLooping = snapshot.Looping
	}
	retain := rt.snapshotEvery <= 0 || rt.lastSnapshot.IsZero() || at.Sub(rt.lastSnapshot) >= rt.snapshotEvery
	if retain {
		rt.lastSnapshot = at
		rt.snapshots = append(rt.snapshots, snapshot)
		if len(rt.snapshots) > rt.maxSnapshots {
			trim := len(rt.snapshots) - rt.maxSnapshots
			copy(rt.snapshots, rt.snapshots[trim:])
			rt.snapshots = rt.snapshots[:rt.maxSnapshots]
		}
	}
	return snapshot, retain
}

func (rt *runtime) finish() Result {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.result.Snapshots = append([]Snapshot(nil), rt.snapshots...)
	rt.result.PeakOnline = rt.peakOnline
	rt.result.PeakReady = rt.peakReady
	rt.result.PeakLooping = rt.peakLooping
	rt.result.Iterations = rt.iterations.Load()
	rt.result.IterationTime = time.Duration(rt.iterationTime.Load())
	rt.result.CleanupErrors = rt.cleanupErrors.Load()
	return rt.result
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
