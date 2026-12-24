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
	users        []User
	identities   *IdentityPool
	byAssignment map[int]Identity
	next         int
	retired      []vuscheduler.Assignment
}

func (s *controlAssignmentSource) Next() (vuscheduler.Assignment, error) {
	for len(s.retired) > 0 {
		assignment := s.retired[0]
		s.retired = s.retired[1:]
		// 退役的 VU 再次启动时必须拿回它原来的账号：Retire 只归还租约、
		// 保留 UserID -> Identity 映射，这里再把该身份重新租给同一个 VU。
		// 映射缺失或身份已无法再租时跳过该条，继续给新 VU 领新身份，绝不
		// 把零值 Identity（空用户名）交给 Worker。
		if identity, ok := s.byAssignment[assignment.UserID]; ok && s.identities != nil && s.identities.Reacquire(identity) {
			return assignment, nil
		}
	}
	if s.identities == nil {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	identity, ok := s.identities.Acquire()
	if !ok {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	assignment := vuscheduler.Assignment{UserID: s.next + 1, CSVRow: identity.ID}
	if s.byAssignment == nil {
		s.byAssignment = map[int]Identity{}
	}
	s.byAssignment[assignment.UserID] = identity
	s.next++
	return assignment, nil
}

func (s *controlAssignmentSource) Retire(assignment vuscheduler.Assignment) {
	// 归还租约但保留映射：调度器升载复用同一 assignment 时，Worker 仍按
	// UserID 从 byAssignment 取回同一个账号。
	if identity, ok := s.byAssignment[assignment.UserID]; ok {
		s.identities.Release(identity)
	}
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
	// transportFactory 仅供测试替换；为空时用 newHTTP3Transport。
	transportFactory func(Config) *http3.Transport
	metrics       chan<- StepMetric
	contextWriter *userContextWriter
	// session must live as long as the virtual user. Passing nil to runScenario
	// rebuilds the once-set on every iteration, so a "login once then refresh"
	// flow degraded into a full login chain per loop and reported 0% errors
	// while measuring the wrong thing.
	session *userSession
}

func (w *controlUnifiedWorker) Initialize(context.Context) error {
	// ModeNewConnection 不在这里建 transport：它要求每次迭代都新建 QUIC 连接，
	// transport 的生命周期是单次迭代而不是整个虚拟用户，见 iterationClient。
	if w.cfg.Mode != ModeNewConnection && w.cfg.PerWorkerTransport {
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

// iterationClient 返回本轮迭代使用的 HTTP 客户端以及迭代结束后的释放函数。
// ModeNewConnection 下每轮都新建独立 HTTP/3 transport 并在本轮结束时关闭，
// 与旧固定负载路径“每次迭代新建连接”的语义一致；其余模式复用初始化阶段
// 建立的客户端（每 Worker 独立 transport 或全局共享 transport）。
func (w *controlUnifiedWorker) iterationClient() (*http.Client, func()) {
	if w.cfg.Mode == ModeNewConnection {
		factory := w.transportFactory
		if factory == nil {
			factory = newHTTP3Transport
		}
		transport := factory(w.cfg)
		return &http.Client{Transport: transport, Timeout: w.cfg.Timeout}, func() { _ = transport.Close() }
	}
	if w.sharedClient == nil {
		return nil, func() {}
	}
	return w.sharedClient, func() {}
}

func (w *controlUnifiedWorker) Iterate(context.Context) error {
	client, release := w.iterationClient()
	defer release()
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
	if cfg.IdentityCloneLimit < 1 {
		cfg.IdentityCloneLimit = 1
	}
	if err := validateUnifiedControlCapacity(plan, users, cfg.IdentityCloneLimit); err != nil {
		fmt.Fprintf(os.Stderr, "unified control load rejected: %v\n", err)
		result.failure = fmt.Sprintf("unified control load rejected: %v", err)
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
		result.failure = fmt.Sprintf("create unified user context output failed: %v", err)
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

	identityPool, poolErr := NewIdentityPool(users, plan.PeakConcurrency(), cfg.IdentityCloneLimit)
	if poolErr != nil {
		fmt.Fprintf(os.Stderr, "identity pool rejected for unified control load: %v\n", poolErr)
		result.failure = fmt.Sprintf("identity pool rejected for unified control load: %v", poolErr)
		close(metricsCh)
		collector.Wait()
		if err := timeline.close(); result.timelineErr == nil {
			result.timelineErr = err
		}
		return result
	}
	rateLimits := newRequestRateLimitSet(cfg, -1)
	controlSteps := attachRateLimiters(scenarioStepsForRun(cfg, cfg.ScenarioRef), rateLimits)
	// Resolve assignments against a logical identity snapshot; the assignment
	// source owns the lease and releases it when the scheduler retires a user.
	source := &controlAssignmentSource{identities: identityPool, byAssignment: map[int]Identity{}}
	runUnifiedControl := func(assignment vuscheduler.Assignment, _ vuscheduler.Reporter) vuscheduler.Worker {
		identity := source.byAssignment[assignment.UserID]
		return &controlUnifiedWorker{
			cfg:           cfg,
			user:          identity.User,
			steps:         controlSteps,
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
	unifiedResult := runUnifiedMixedPlan(context.Background(), plan, source, runUnifiedControl, vuscheduler.Options{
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
	result.concurrency.target = plan.PeakConcurrency()
	result.concurrency.peak = unifiedResult.PeakReady
	result.concurrency.reached = unifiedResult.PeakReady >= plan.PeakConcurrency()
	result.identityPool = identityPool.Stats(plan.PeakConcurrency(), cfg.IdentityCloneLimit)
	result.rateLimitStats = rateLimits.Stats()
	return result
}

func runUnifiedMixedPlan(ctx context.Context, plan loadplan.Plan, source vuscheduler.AssignmentSource, factory vuscheduler.Factory, opts vuscheduler.Options) vuscheduler.Result {
	return vuscheduler.Run(ctx, plan, source, factory, opts)
}
