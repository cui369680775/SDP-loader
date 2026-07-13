package vuscheduler

import (
	"context"
	"errors"
	"sync"
	"time"

	"quic-loader/internal/loadplan"
)

var ErrAssignmentExhausted = errors.New("virtual-user assignment source exhausted")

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
	AssignmentErrs int
	Snapshots      []Snapshot
}

type runningUser struct {
	assignment Assignment
	worker     Worker
	cancel     context.CancelFunc
	state      UserState
}

type runtime struct {
	mu        sync.Mutex
	users     map[int]*runningUser
	result    Result
	snapshots []Snapshot
}

type reporter struct {
	runtime *runtime
	userID  int
}

func (r reporter) State(state UserState) {
	r.runtime.mu.Lock()
	defer r.runtime.mu.Unlock()
	if user, ok := r.runtime.users[r.userID]; ok {
		user.state = state
	}
}

func (reporter) Iteration(IterationResult) {}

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
	rt := &runtime{users: make(map[int]*runningUser)}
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
				if user.state == StateCleanup || user.state == StateDone {
					continue
				}
				retire = append(retire, user)
				if len(retire) == toRetire {
					break
				}
			}
		}
		rt.mu.Unlock()

		for _, user := range retire {
			rt.mu.Lock()
			if current, ok := rt.users[user.assignment.UserID]; ok && current.state != StateCleanup {
				current.state = StateCleanup
				current.cancel()
				assignments.Retire(current.assignment)
				rt.result.RetiredUsers++
			}
			rt.mu.Unlock()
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
		snapshot := rt.recordSnapshot(plan, elapsed, now)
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
	worker := factory(assignment, reporter{runtime: rt, userID: assignment.UserID})
	entry := &runningUser{assignment: assignment, worker: worker, cancel: cancel, state: StateInitializing}
	rt.mu.Lock()
	if _, exists := rt.users[assignment.UserID]; exists {
		rt.mu.Unlock()
		cancel()
		return
	}
	rt.users[assignment.UserID] = entry
	rt.result.StartedUsers++
	rt.mu.Unlock()

	go func() {
		defer func() {
			cancel()
			rt.mu.Lock()
			delete(rt.users, assignment.UserID)
			rt.mu.Unlock()
		}()

		if err := worker.Initialize(userCtx); err != nil {
			setUserState(rt, assignment.UserID, StateFailed)
			runCleanup(worker, cleanupTimeout)
			return
		}
		setUserState(rt, assignment.UserID, StateReady)
		setUserState(rt, assignment.UserID, StateOnline)
		for {
			select {
			case <-userCtx.Done():
				runCleanup(worker, cleanupTimeout)
				setUserState(rt, assignment.UserID, StateDone)
				return
			default:
			}
			setUserState(rt, assignment.UserID, StateLooping)
			started := time.Now()
			if err := worker.Iterate(userCtx); err != nil {
				if userCtx.Err() == nil {
					setUserState(rt, assignment.UserID, StateFailed)
				}
				runCleanup(worker, cleanupTimeout)
				return
			}
			setUserState(rt, assignment.UserID, StateOnline)
			_ = started
		}
	}()
}

func runCleanup(worker Worker, timeout time.Duration) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	_ = worker.Cleanup(ctx)
}

func stopUsers(rt *runtime) {
	rt.mu.Lock()
	users := make([]*runningUser, 0, len(rt.users))
	for _, user := range rt.users {
		users = append(users, user)
		user.state = StateCleanup
		user.cancel()
	}
	rt.mu.Unlock()
	for _, user := range users {
		_ = user
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		rt.mu.Lock()
		remaining := len(rt.users)
		rt.mu.Unlock()
		if remaining == 0 {
			return
		}
		time.Sleep(time.Millisecond)
	}
}

func setUserState(rt *runtime, userID int, state UserState) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if user, ok := rt.users[userID]; ok {
		user.state = state
	}
}

func (rt *runtime) recordSnapshot(plan loadplan.Plan, elapsed time.Duration, at time.Time) Snapshot {
	rt.mu.Lock()
	stage, _ := plan.StageAt(elapsed)
	snapshot := Snapshot{At: at, StageID: stage.ID, Target: plan.TargetAt(elapsed)}
	for _, user := range rt.users {
		snapshot.Started++
		switch user.state {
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
	rt.snapshots = append(rt.snapshots, snapshot)
	rt.mu.Unlock()
	return snapshot
}

func (rt *runtime) finish() Result {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.result.Snapshots = append([]Snapshot(nil), rt.snapshots...)
	return rt.result
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
