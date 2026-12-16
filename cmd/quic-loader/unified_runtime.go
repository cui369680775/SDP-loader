package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/quic-go/quic-go/http3"

	"quic-loader/internal/loadplan"
	"quic-loader/internal/vuscheduler"
)

type controlAssignmentSource struct {
	users   []User
	next    int
	retired []vuscheduler.Assignment
}

func (s *controlAssignmentSource) Next() (vuscheduler.Assignment, error) {
	if len(s.retired) > 0 {
		assignment := s.retired[0]
		s.retired = s.retired[1:]
		return assignment, nil
	}
	if s.next >= len(s.users) {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	assignment := vuscheduler.Assignment{UserID: s.next + 1, CSVRow: s.next}
	s.next++
	return assignment, nil
}

func (s *controlAssignmentSource) Retire(assignment vuscheduler.Assignment) {
	s.retired = append(s.retired, assignment)
}

type controlUnifiedWorker struct {
	cfg           Config
	user          User
	steps         []scenarioStep
	keyManager    *wireGuardKeyManager
	workerPair    *wireGuardKeyPair
	sharedClient  *http.Client
	transport     *http3.Transport
	metrics       chan<- StepMetric
	contextWriter *userContextWriter
	// session must live as long as the virtual user. Passing nil to runScenario
	// rebuilds the once-set on every iteration, so a "login once then refresh"
	// flow degraded into a full login chain per loop and reported 0% errors
	// while measuring the wrong thing.
	session *userSession
}

func (w *controlUnifiedWorker) Initialize(context.Context) error {
	if w.cfg.Mode == ModeNewConnection {
		w.transport = newHTTP3Transport(w.cfg)
		w.sharedClient = &http.Client{Transport: w.transport, Timeout: w.cfg.Timeout}
	}
	if w.cfg.WireGuardKeyStrategy == WireGuardKeyStrategyPerWorker {
		pair, err := generateWireGuardKeyPair()
		if err != nil {
			return fmt.Errorf("generate per-user WireGuard key: %w", err)
		}
		w.workerPair = &pair
	}
	return nil
}

func (w *controlUnifiedWorker) Iterate(context.Context) error {
	client := w.sharedClient
	if client == nil {
		return fmt.Errorf("control HTTP client is not initialized")
	}
	if w.session == nil {
		w.session = &userSession{}
	}
	ok, vars := runScenarioWithFlow(w.cfg, w.user, client, w.steps, "统一调度", w.keyManager, w.workerPair, nil, w.metrics, false, selectedControlFlow(w.cfg), w.session)
	if w.contextWriter != nil && ok {
		writeSuccessfulUserContext(w.contextWriter, w.user, vars, w.cfg)
	}
	// A scenario failure is measured by runScenario. Retiring this virtual user
	// would silently reduce configured concurrency after transient service errors.
	return nil
}

func (w *controlUnifiedWorker) Cleanup(context.Context) error {
	if w.transport != nil {
		return w.transport.Close()
	}
	return nil
}

func runUnifiedControlLoad(cfg Config, users []User, plan loadplan.Plan, runStartedAt time.Time) loadRunResult {
	metrics := newLoadMetricAccumulator(cfg, runStartedAt)
	result := loadRunResult{metrics: metrics}
	if err := validateUnifiedControlCapacity(plan, users); err != nil {
		fmt.Fprintf(os.Stderr, "unified control load rejected: %v\n", err)
		return result
	}
	timeline, err := newStepTimelineWriter(cfg.OutputDir, plan.PlannedDuration())
	if err != nil {
		result.timelineErr = err
	}
	metricsCh := make(chan StepMetric, 4096)
	var collector sync.WaitGroup
	collector.Add(1)
	go func() {
		defer collector.Done()
		for metric := range metricsCh {
			metrics.add(metric)
			if err := timeline.write(metric); err != nil && result.timelineErr == nil {
				result.timelineErr = err
			}
		}
	}()

	stopLive := make(chan struct{})
	var liveWriter sync.WaitGroup
	if cfg.LiveSummaryInterval > 0 && strings.TrimSpace(cfg.OutputDir) != "" {
		liveWriter.Add(1)
		go func() {
			defer liveWriter.Done()
			ticker := time.NewTicker(cfg.LiveSummaryInterval)
			defer ticker.Stop()
			for {
				select {
				case <-stopLive:
					return
				case now := <-ticker.C:
					_ = writeLiveSummary(cfg.OutputDir, buildSummaryFromSnapshot(cfg, runStartedAt, now, metrics.snapshot()))
				}
			}
		}()
	}

	contextWriter, err := newUserContextWriter(cfg.UserContextOutput)
	if err != nil {
		close(metricsCh)
		collector.Wait()
		if closeErr := timeline.close(); result.timelineErr == nil {
			result.timelineErr = closeErr
		}
		fmt.Fprintf(os.Stderr, "create unified user context output failed: %v\n", err)
		return result
	}
	defer contextWriter.Close()

	keyManager := newWireGuardKeyManager(cfg.WireGuardKeyStrategy, cfg.PublicKey, cfg.WireGuardPeerPublicKey)
	var sharedClient *http.Client
	var sharedTransport *http3.Transport
	if cfg.Mode == ModeReuseConnection {
		sharedTransport = newHTTP3Transport(cfg)
		sharedClient = &http.Client{Transport: sharedTransport, Timeout: cfg.Timeout}
	}

	source := &controlAssignmentSource{users: users}
	runUnifiedControl := func(assignment vuscheduler.Assignment, _ vuscheduler.Reporter) vuscheduler.Worker {
		return &controlUnifiedWorker{
			cfg:           cfg,
			user:          users[assignment.CSVRow],
			steps:         scenarioStepsForRun(cfg, cfg.ScenarioRef),
			keyManager:    keyManager,
			sharedClient:  sharedClient,
			metrics:       metricsCh,
			contextWriter: contextWriter,
		}
	}
	const maxRetainedSnapshots = 1800
	runtimeSnapshots := make([]vuscheduler.Snapshot, 0, 256)
	var runtimeMu sync.Mutex
	retainInterval := vuscheduler.RetentionSnapshotInterval(plan.PlannedDuration(), maxRetainedSnapshots)
	lastRuntimeWrite := time.Time{}
	writeRuntime := func(snapshot vuscheduler.Snapshot) {
		if !lastRuntimeWrite.IsZero() && snapshot.At.Sub(lastRuntimeWrite) < retainInterval {
			return
		}
		lastRuntimeWrite = snapshot.At
		runtimeMu.Lock()
		runtimeSnapshots = append(runtimeSnapshots, snapshot)
		if len(runtimeSnapshots) > maxRetainedSnapshots {
			runtimeSnapshots = runtimeSnapshots[len(runtimeSnapshots)-maxRetainedSnapshots:]
		}
		timeline := append([]vuscheduler.Snapshot(nil), runtimeSnapshots...)
		runtimeMu.Unlock()
		if strings.TrimSpace(cfg.OutputDir) != "" {
			_ = writeJSONAtomic(filepath.Join(cfg.OutputDir, "scheduler_runtime.json"), map[string]any{
				"load_model": plan.Model, "planned_duration_sec": int(plan.PlannedDuration() / time.Second), "runtime_timeline": timeline, "runtime": snapshot,
			})
		}
	}
	runUnifiedMixedPlan(context.Background(), plan, source, runUnifiedControl, vuscheduler.Options{
		Tick:             10 * time.Millisecond,
		Snapshot:         writeRuntime,
		SnapshotInterval: retainInterval,
		MaxSnapshots:     maxRetainedSnapshots,
	})
	close(stopLive)
	liveWriter.Wait()
	close(metricsCh)
	collector.Wait()
	if err := timeline.close(); result.timelineErr == nil {
		result.timelineErr = err
	}
	if sharedTransport != nil {
		_ = sharedTransport.Close()
	}
	return result
}

func runUnifiedMixedPlan(ctx context.Context, plan loadplan.Plan, source vuscheduler.AssignmentSource, factory vuscheduler.Factory, opts vuscheduler.Options) vuscheduler.Result {
	return vuscheduler.Run(ctx, plan, source, factory, opts)
}
