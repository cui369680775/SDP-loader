# Unified Load Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace specialized, divergent load-model implementations with one fixed/staircase virtual-user scheduler used by control, business, client, and real-business-scenario tests.

**Architecture:** A new Go `internal/loadplan` package owns normalized plans, duration calculation, stage interpolation, scenario allocation, Agent allocation, and CSV ownership. `internal/vuscheduler` owns virtual-user lifecycle and scale transitions. Each executable supplies an action runner; no executable owns a second concurrency algorithm. The GUI stores and submits the same normalized plan, then renders the scheduler's stage-aware telemetry and result schema.

**Tech Stack:** Go 1.22, existing command packages, React 18, TypeScript, Ant Design 5, ECharts, Tauri/Vite.

---

## File Structure

- Create: `internal/loadplan/plan.go` - canonical fixed/staircase plan, validation, duration and target interpolation.
- Create: `internal/loadplan/plan_test.go` - pure plan compilation and allocation regression tests.
- Create: `internal/vuscheduler/scheduler.go` - reusable virtual-user scheduler and lifecycle state model.
- Create: `internal/vuscheduler/scheduler_test.go` - fake-worker tests for ramp, hold, stage transitions, cleanup, and stable identity.
- Create: `cmd/quic-remote-agent/unified_scheduler.go` - adapter from normalized plans to mixed real-business actions.
- Create: `cmd/quic-remote-agent/unified_scheduler_test.go` - real-business scheduler adapter tests.
- Modify: `cmd/quic-remote-agent/main.go` - accept normalized plans, delegate legacy mixed scheduling, emit live snapshots.
- Modify: `cmd/quic-remote-agent/mixed_real_business_test.go` - retire assertions tied to legacy three-stage worker rebuilding and add endpoint tests.
- Modify: `cmd/quic-loader/main.go` - compile legacy control scenario input into a normalized plan and use the shared scheduler.
- Modify: `cmd/quic-loader/summary_latency_test.go` - assert target/started/Ready metrics and successful-sample latency rules.
- Modify: `cmd/business-loader/model.go` - add normalized-plan input and result fields.
- Modify: `cmd/business-loader/runner.go` - replace per-phase goroutine loops with the shared scheduler adapter.
- Modify: `cmd/business-loader/runner_test.go` - cover persistent users across staircase stages.
- Create: `gui-modern/src/loadPlanEditor.tsx` - shared fixed/staircase form for all four test pages.
- Modify: `gui-modern/src/loadModel.ts` - canonical TypeScript contract, plan builders, persistence migration and plan validation.
- Modify: `gui-modern/src/types.ts` - replace new-write legacy fields with `UnifiedLoadPlan`, retain legacy read-only migration types.
- Modify: `gui-modern/src/storage.ts` - migrate persisted three-stage/step profiles to normalized plans once and save only normalized plans.
- Modify: `gui-modern/src/AppShellJmxV5.tsx` - use the shared editor, submit plans, display planned duration and runtime observation.
- Modify: `gui-modern/src/runJob.ts` - deterministic Agent splitting, CSV shard ownership, bounded observation/log polling.
- Modify: `gui-modern/src/resultParser.ts`, `gui-modern/src/resultTree.ts`, `gui-modern/src/businessResult.ts` - normalize stage/user/action results and suppress invalid percentile displays.
- Modify: `docs/superpowers/specs/2026-07-13-unified-load-model-design.md` - append implementation evidence and migration completion notes.

## Task 1: Add the Canonical Load Plan Contract

**Files:**
- Create: `internal/loadplan/plan.go`
- Create: `internal/loadplan/plan_test.go`
- Modify: `gui-modern/src/loadModel.ts`
- Modify: `gui-modern/src/types.ts`

- [ ] **Step 1: Write failing Go plan tests for fixed and staircase duration/targets.**

```go
func TestCompileFixedIncludesRampAndHold(t *testing.T) {
    plan, err := Compile(FixedInput{TargetConcurrency: 10, RampUp: 10 * time.Second, Hold: 30 * time.Second})
    if err != nil { t.Fatal(err) }
    if got, want := plan.PlannedDuration(), 40*time.Second; got != want { t.Fatalf("duration=%s want %s", got, want) }
    if got := plan.TargetAt(5 * time.Second); got != 5 { t.Fatalf("ramp target=%d want 5", got) }
    if got := plan.TargetAt(15 * time.Second); got != 10 { t.Fatalf("hold target=%d want 10", got) }
}

func TestCompileStaircaseKeepsExplicitTransitionAndHold(t *testing.T) {
    plan, err := Compile(StaircaseInput{Stages: []StageInput{
        {ID: "s1", TargetConcurrency: 10, Transition: 10 * time.Second, Hold: 20 * time.Second},
        {ID: "s2", TargetConcurrency: 30, Transition: 20 * time.Second, Hold: 40 * time.Second},
    }})
    if err != nil { t.Fatal(err) }
    if got, want := plan.PlannedDuration(), 90*time.Second; got != want { t.Fatalf("duration=%s want %s", got, want) }
    if got := plan.TargetAt(40 * time.Second); got != 20 { t.Fatalf("stage-2 target=%d want 20", got) }
}
```

- [ ] **Step 2: Run the package tests and verify they fail because the package does not exist.**

Run: `rtk go test ./internal/loadplan -count=1`  
Expected: FAIL with package/file not found.

- [ ] **Step 3: Implement a minimal normalized plan API.**

```go
package loadplan

type Model string
const ( ModelFixed Model = "fixed"; ModelStaircase Model = "staircase" )

type Stage struct { ID, Name string; TargetConcurrency int; Transition, Hold time.Duration }
type Plan struct { Model Model; Stages []Stage }

func (p Plan) PlannedDuration() time.Duration {
    total := time.Duration(0)
    for _, stage := range p.Stages { total += stage.Transition + stage.Hold }
    return total
}
func (p Plan) TargetAt(elapsed time.Duration) int {
    previous := 0
    for _, stage := range p.Stages {
        if elapsed < stage.Transition && stage.Transition > 0 {
            ratio := float64(elapsed) / float64(stage.Transition)
            return previous + int(math.Round(float64(stage.TargetConcurrency-previous)*ratio))
        }
        elapsed -= stage.Transition
        if elapsed < stage.Hold { return stage.TargetConcurrency }
        elapsed -= stage.Hold
        previous = stage.TargetConcurrency
    }
    return previous
}
func Compile(input any) (Plan, error) {
    switch v := input.(type) {
    case FixedInput:
        return Plan{Model: ModelFixed, Stages: []Stage{{ID: "fixed", Name: "固定并发", TargetConcurrency: v.TargetConcurrency, Transition: v.RampUp, Hold: v.Hold}}}.Validated()
    case StaircaseInput:
        return Plan{Model: ModelStaircase, Stages: v.Stages}.Validated()
    default:
        return Plan{}, fmt.Errorf("unsupported load-plan input %T", input)
    }
}
```

`TargetAt` must round deterministically, clamp elapsed time before/after the plan, and never return a negative target. Add `Validate()` so all API boundaries reject unknown models and invalid durations.

- [ ] **Step 4: Add the matching TypeScript contract and legacy migration boundary.**

```ts
export type LoadModel = "fixed" | "staircase";
export type LoadStage = { id: string; name: string; targetConcurrency: number; transitionSec: number; holdSec: number };
export type UnifiedLoadPlan =
  | { model: "fixed"; targetConcurrency: number; rampUpSec: number; holdSec: number }
  | { model: "staircase"; stages: LoadStage[] };

export function planDurationSec(plan: UnifiedLoadPlan): number {
  return plan.model === "fixed"
    ? plan.rampUpSec + plan.holdSec
    : plan.stages.reduce((total, stage) => total + stage.transitionSec + stage.holdSec, 0);
}
export function migrateLegacyLoadPlan(raw: unknown): UnifiedLoadPlan {
  const value = raw as Record<string, unknown>;
  const profile = String(value.loadProfile ?? value.profile ?? "fixed");
  if (profile === "fixed") return { model: "fixed", targetConcurrency: Number(value.concurrency ?? 1), rampUpSec: Number(value.rampUpSec ?? 0), holdSec: Number(value.durationSec ?? value.steadySec ?? 60) };
  if (profile === "three_stage") return legacyThreeStageToPlan(value);
  if (profile === "step") return legacyStepToPlan(value);
  throw new Error(`不支持的旧压测模型: ${profile}`);
}
```

`capacity_search`, `spike`, `soak`, `mix`, `three_stage`, and `step` may be read only for migration. New writes must always produce `fixed` or `staircase`.

- [ ] **Step 5: Verify the contract.**

Run: `rtk go test ./internal/loadplan -count=1; Set-Location gui-modern; rtk npm run typecheck`  
Expected: PASS.

- [ ] **Step 6: Commit the isolated contract.**

```text
git add internal/loadplan gui-modern/src/loadModel.ts gui-modern/src/types.ts
git commit -m "feat: add unified load plan contract"
```

## Task 2: Build the Shared Virtual-User Scheduler

**Files:**
- Create: `internal/vuscheduler/scheduler.go`
- Create: `internal/vuscheduler/scheduler_test.go`
- Modify: `internal/loadplan/plan.go`

- [ ] **Step 1: Write scheduler tests with a controllable fake virtual user.**

```go
func TestSchedulerPreservesUsersAcrossStageGrowth(t *testing.T) {
    plan := mustPlan(t, []loadplan.Stage{
        {ID: "one", TargetConcurrency: 2, Hold: 30 * time.Millisecond},
        {ID: "two", TargetConcurrency: 4, Hold: 30 * time.Millisecond},
    })
    factory := newRecordingFactory()
    result := Run(context.Background(), plan, sequentialAssignments([]string{"default"}, []int{0, 1, 2, 3}), factory, Options{Tick: time.Millisecond})
    if got, want := factory.UniqueStarted(), 4; got != want { t.Fatalf("users started=%d want %d", got, want) }
    if factory.RestartedBeforeCleanup() { t.Fatal("existing users were rebuilt at stage transition") }
    if result.PeakTarget != 4 { t.Fatalf("peak=%d", result.PeakTarget) }
}

func TestSchedulerRunsCleanupOnceForEveryRetiredUser(t *testing.T) {
    factory := newRecordingFactory()
    Run(context.Background(), mustPlan(t, []loadplan.Stage{{ID: "up", TargetConcurrency: 2, Hold: 20*time.Millisecond}, {ID: "down", TargetConcurrency: 1, Hold: 20*time.Millisecond}}), sequentialAssignments([]string{"default"}, []int{0, 1}), factory, Options{Tick: time.Millisecond})
    for _, id := range factory.UserIDs() {
        if factory.CleanupCalls(id) != 1 { t.Fatalf("user %d cleanup=%d", id, factory.CleanupCalls(id)) }
    }
}
func TestSchedulerPinsScenarioAndCSVIdentityForUserLifetime(t *testing.T) {
    factory := newRecordingFactory()
    Run(context.Background(), mustPlan(t, []loadplan.Stage{{ID: "hold", TargetConcurrency: 2, Hold: 25*time.Millisecond}}), weightedAssignments([]string{"a", "b"}, []int{1, 1}, []int{10, 11}), factory, Options{Tick: time.Millisecond})
    for _, id := range factory.UserIDs() { if !factory.HasStableAssignment(id) { t.Fatalf("user %d assignment changed", id) } }
}
```

- [ ] **Step 2: Run scheduler tests and verify they fail.**

Run: `rtk go test ./internal/vuscheduler -count=1`  
Expected: FAIL because `Run`, `Options`, and fake-worker interfaces are absent.

- [ ] **Step 3: Implement lifecycle-based scheduling rather than phase-by-phase worker rebuilding.**

```go
type UserState string
const ( StatePending UserState = "pending"; StateInitializing UserState = "initializing"; StateReady UserState = "ready"; StateOnline UserState = "online"; StateLooping UserState = "looping"; StateCleanup UserState = "cleanup"; StateDone UserState = "done"; StateFailed UserState = "failed" )

type Assignment struct { UserID int; ScenarioID string; CSVRow int }
type Worker interface { Initialize(context.Context) error; Iterate(context.Context) error; Cleanup(context.Context) error }
type Factory func(Assignment, Reporter) Worker

func Run(ctx context.Context, plan loadplan.Plan, assignments AssignmentSource, factory Factory, opts Options) Result
```

The scheduler must reconcile active users against `plan.TargetAt(elapsed)` on each tick. It starts only the positive delta, retires only the negative delta, calls `Cleanup` exactly once, and lets each active worker execute `Initialize` once then `Iterate` until cancelled. It must publish state counts and the current stage without retaining per-iteration logs.

- [ ] **Step 4: Implement stable scenario selection and CSV ownership.**

```go
type ScenarioWeight struct { ID string; Weight int }
type AssignmentSource interface { Next() (Assignment, error); Retire(Assignment) }

// Next chooses the largest (desiredWeight - allocatedWeight) deficit and consumes
// the next unused CSV row. It never changes Assignment.ScenarioID or CSVRow later.
```

Reject a plan before start when the configured peak concurrency exceeds available unique CSV identities for the Agent shard.

- [ ] **Step 5: Verify scheduler correctness and race safety.**

Run: `rtk go test -race ./internal/loadplan ./internal/vuscheduler -count=1`  
Expected: PASS with no data races.

- [ ] **Step 6: Commit the reusable scheduler.**

```text
git add internal/loadplan internal/vuscheduler
git commit -m "feat: add shared virtual user scheduler"
```

## Task 3: Adopt the Shared Scheduler in the Remote Agent

**Files:**
- Create: `cmd/quic-remote-agent/unified_scheduler.go`
- Create: `cmd/quic-remote-agent/unified_scheduler_test.go`
- Modify: `cmd/quic-remote-agent/main.go`
- Modify: `cmd/quic-remote-agent/mixed_real_business_test.go`

- [ ] **Step 1: Write a regression test for the current failure mode.**

```go
func TestUnifiedMixedSchedulerDoesNotRecreateReadyTunnelEachLoop(t *testing.T) {
    runner := newFakeMixedRunner()
    result := runUnifiedMixed(context.Background(), testRequest(), twoUserFixedPlan(), runner)
    if got := runner.InitializeCalls(1); got != 1 { t.Fatalf("user 1 initialized %d times", got) }
    if got := runner.IterationCalls(1); got < 2 { t.Fatalf("user 1 iterations=%d", got) }
    if got := runner.CleanupCalls(1); got != 1 { t.Fatalf("user 1 cleanup=%d", got) }
    if result.ReadyPeak != 2 { t.Fatalf("ready peak=%d", result.ReadyPeak) }
}
```

- [ ] **Step 2: Run the targeted Agent tests and verify the legacy scheduler does not satisfy them.**

Run: `rtk go test ./cmd/quic-remote-agent -run 'TestUnifiedMixedScheduler' -count=1`  
Expected: FAIL because the unified adapter is absent.

- [ ] **Step 3: Add normalized plan input to the Agent API and reject ambiguous legacy modes.**

```go
type MixedStartRequest struct {
    // existing compatibility fields remain during migration
    LoadPlan *loadplan.Plan `json:"load_plan,omitempty"`
    AgentShard AgentShardRequest `json:"agent_shard,omitempty"`
}
type AgentShardRequest struct { AgentID string `json:"agent_id"`; CSVStart int `json:"csv_start"`; CSVEnd int `json:"csv_end"` }
```

`handleMixedStart` validates the normalized plan, verifies the shard has enough rows for its peak target, and routes normalized requests only to `runUnifiedMixed`. Legacy `load_mode=staged` requests are converted once by a compatibility function; no new caller may emit `warmup/steady/cooldown`.

- [ ] **Step 4: Implement the Agent worker adapter.**

```go
type mixedUserRunner struct { server *Server; job *Job; request MixedStartRequest; assignment vuscheduler.Assignment }
func (r *mixedUserRunner) Initialize(ctx context.Context) error {
    return r.server.runMixedActions(ctx, r.job, r.request, r.assignment, "init", true)
}
func (r *mixedUserRunner) Iterate(ctx context.Context) error {
    return r.server.runMixedActions(ctx, r.job, r.request, r.assignment, "loop", false)
}
func (r *mixedUserRunner) Cleanup(ctx context.Context) error {
    return r.server.runMixedActions(ctx, r.job, r.request, r.assignment, "cleanup", false)
}
```

Reuse existing request and WireGuard helpers, but stop calling `mixedIterationWireGuardRequest` for every loop. Namespace/interface names derive from the stable virtual-user ID, not the iteration number. Emit prerequisite skips as `tunnel_not_ready` action failures with an upstream cause.

- [ ] **Step 5: Emit bounded live snapshots and final scenario/action results.**

```go
func writeUnifiedMixedSnapshot(dir string, snapshot vuscheduler.Snapshot, metrics *mixedMetrics) {
    // Write active target, started, ready, online, looping, per-scenario counts,
    // per-action successful samples, and bounded failure examples.
}
```

`/api/mixed/{id}` must return this snapshot while running. Final `summary.json` must include configured stages, actual user state peaks, scenario-loop samples, action metrics, successful-only latency distributions, and top failure causes.

- [ ] **Step 6: Run Agent tests.**

Run: `rtk go test ./cmd/quic-remote-agent -count=1`  
Expected: PASS, including existing handshake, missing-variable, log-compaction, and staged-summary tests updated to normalized semantics.

- [ ] **Step 7: Commit the Agent migration.**

```text
git add cmd/quic-remote-agent internal/loadplan internal/vuscheduler
git commit -m "feat: run real scenarios with unified scheduler"
```

## Task 4: Migrate Control and Business Specialists to the Same Plan

**Files:**
- Modify: `cmd/quic-loader/main.go`
- Modify: `cmd/quic-loader/summary_latency_test.go`
- Modify: `cmd/business-loader/model.go`
- Modify: `cmd/business-loader/runner.go`
- Modify: `cmd/business-loader/runner_test.go`

- [ ] **Step 1: Write control-loader tests that prove stage transitions keep users alive.**

```go
func TestRunLoadUsesSharedPlanWithoutRestartingStageUsers(t *testing.T) {
    cfg := testConfigWithPlan(staircasePlan(2, 4))
    metrics := runLoad(cfg, testUsers(4), time.Now())
    if got := countMetricValue(metrics, "virtual_user_initialized", "1"); got != 4 { t.Fatalf("initializations=%d", got) }
    if got := stagePeak(metrics, "stage-2"); got != 4 { t.Fatalf("stage 2 target=%d", got) }
}
```

- [ ] **Step 2: Write business-loader tests for stable context and planned duration.**

```go
func TestBusinessRunnerKeepsAssignedContextAcrossStaircase(t *testing.T) {
    result := runBusinessLoad(testBusinessConfig(staircasePlan(1, 2)), testScenarios(), testContexts(2))
    if result.TargetDurationSec != 60 { t.Fatalf("duration=%d", result.TargetDurationSec) }
    if result.UserIdentityChanges != 0 { t.Fatalf("identity changes=%d", result.UserIdentityChanges) }
}
```

- [ ] **Step 3: Run both focused tests and verify they fail before replacing the phase loops.**

Run: `rtk go test ./cmd/quic-loader ./cmd/business-loader -run 'TestRunLoadUsesSharedPlan|TestBusinessRunnerKeepsAssignedContext' -count=1`  
Expected: FAIL because the current `runLoad` and `runBusinessLoad` create a worker set for every phase.

- [ ] **Step 4: Replace local phase loops with adapters over `vuscheduler.Run`.**

```go
func runLoad(cfg Config, users []User, started time.Time) []StepMetric {
    plan := normalizedPlanFromConfig(cfg)
    result := vuscheduler.Run(context.Background(), plan, controlAssignments(users), newControlWorkerFactory(cfg, metricsCh), schedulerOptions(cfg))
    return appendSchedulerMetrics(result, collectedMetrics)
}
```

Use the same pattern in `runBusinessLoad`. A control/business action runner may initialize only its HTTP client/context and repeat its selected scenario in `Iterate`; it must not inherit real-business tunnel requirements unless the selected asset explicitly requires them.

- [ ] **Step 5: Replace summary fields based on legacy phases.**

```go
type LoadStageSummary struct {
    ID string `json:"id"`
    TargetConcurrency int `json:"target_concurrency"`
    TransitionSec int `json:"transition_sec"`
    HoldSec int `json:"hold_sec"`
    StartedUsers int `json:"started_users"`
    ReadyUsers int `json:"ready_users"`
    ActiveUsers int `json:"active_users"`
}
```

Compute `TargetDurationSec` only from `loadplan.Plan.PlannedDuration()`. Keep old `phases` parsing only as an input migration adapter and remove all new output labels such as fixed load, warmup, steady, or cooldown.

- [ ] **Step 6: Verify specialist parity.**

Run: `rtk go test ./cmd/quic-loader ./cmd/business-loader -count=1`  
Expected: PASS.

- [ ] **Step 7: Commit specialist adoption.**

```text
git add cmd/quic-loader cmd/business-loader internal/loadplan internal/vuscheduler
git commit -m "feat: unify control and business load scheduling"
```

## Task 5: Make Multi-Agent Allocation and CSV Ownership Deterministic

**Files:**
- Modify: `gui-modern/src/runJob.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `cmd/quic-remote-agent/main.go`
- Modify: `cmd/quic-remote-agent/start_validation_test.go`

- [ ] **Step 1: Add pure allocation tests beside `splitConcurrency`.**

```ts
const plan = partitionPlanForAgents(staircasePlan, [
  { id: "agent-a", weight: 1 }, { id: "agent-b", weight: 2 }
]);
assert.deepEqual(plan[0].stages.map(s => s.targetConcurrency), [3, 7]);
assert.deepEqual(plan[1].stages.map(s => s.targetConcurrency), [7, 13]);
```

Use a deterministic Node test file (`gui-modern/scripts/load-plan-check.mjs`) so it runs in CI without adding a test framework.

- [ ] **Step 2: Run the allocation check and verify it fails before the new splitter exists.**

Run: `Set-Location gui-modern; rtk node --test scripts/load-plan-check.mjs`  
Expected: FAIL with `partitionPlanForAgents is not a function`.

- [ ] **Step 3: Partition every normalized stage, not only peak concurrency.**

```ts
export function partitionPlanForAgents(plan: UnifiedLoadPlan, agents: AgentAllocation[]): AgentPlanRequest[] {
  // Normalize weights, use largest-remainder allocation per stage, and preserve
  // a stable agent sort by configured display name then ID.
}
```

The coordinator sends each Agent only its stage targets and a disjoint CSV row interval. It validates that each Agent has a positive allocation only when selected, and that the union of intervals is sufficient for the global peak target.

- [ ] **Step 4: Make Agent start validation authoritative.**

```go
func validateAgentShard(req MixedStartRequest, plan loadplan.Plan) error {
    if req.AgentShard.CSVEnd-req.AgentShard.CSVStart < plan.PeakConcurrency() {
        return fmt.Errorf("agent shard has insufficient unique CSV users for peak concurrency")
    }
    return nil
}
```

Reject duplicate shard ranges, stale Agent versions, unavailable WireGuard capability, and missing CSV rows before any job is started. Return structured validation messages to the GUI.

- [ ] **Step 5: Verify deterministic splitting.**

Run: `Set-Location gui-modern; rtk node --test scripts/load-plan-check.mjs; Set-Location ..; rtk go test ./cmd/quic-remote-agent -run 'Test.*Shard|TestValidateStart' -count=1`  
Expected: PASS.

- [ ] **Step 6: Commit allocation and validation.**

```text
git add gui-modern/src/runJob.ts gui-modern/src/AppShellJmxV5.tsx gui-modern/scripts/load-plan-check.mjs cmd/quic-remote-agent
git commit -m "feat: partition unified plans across agents"
```

## Task 6: Replace Divergent GUI Load Forms

**Files:**
- Create: `gui-modern/src/loadPlanEditor.tsx`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/src/storage.ts`
- Modify: `gui-modern/src/types.ts`

- [ ] **Step 1: Add pure UI-plan validation checks.**

```ts
assert.throws(() => validateLoadPlan({ model: "staircase", stages: [] }), /至少一个阶段/);
assert.equal(planDurationSec({ model: "fixed", targetConcurrency: 100, rampUpSec: 60, holdSec: 300 }), 360);
assert.deepEqual(warmupSteadyCooldownPreset(), {
  model: "staircase",
  stages: [
    { id: "preset-1", name: "阶段 1", targetConcurrency: 10, transitionSec: 10, holdSec: 60 },
    { id: "preset-2", name: "阶段 2", targetConcurrency: 100, transitionSec: 30, holdSec: 300 },
    { id: "preset-3", name: "阶段 3", targetConcurrency: 10, transitionSec: 30, holdSec: 60 }
  ]
});
```

- [ ] **Step 2: Run the plan checks and verify the old UI contract cannot satisfy them.**

Run: `Set-Location gui-modern; rtk node --test scripts/load-plan-check.mjs`  
Expected: FAIL until the new plan helpers and preset are exported.

- [ ] **Step 3: Implement one shared editor.**

```tsx
export function LoadPlanEditor({ value, onChange }: {
  value: UnifiedLoadPlan;
  onChange(next: UnifiedLoadPlan): void;
}) {
  // Segmented: 固定并发 / 阶梯压测
  // Fixed: target, ramp-up, hold duration
  // Staircase table: stage name, target concurrency, transition duration, hold duration, add/delete, preset menu
}
```

The editor displays calculated planned duration and peak concurrency. It must not render warmup/steady/cooldown fields except when a user explicitly chooses the preset, which creates ordinary editable rows. It must not show `weighted`, `mix`, `capacity_search`, `spike`, or `soak` in any load-model selector.

- [ ] **Step 4: Embed the editor in all four test pages.**

Replace the control, client, business, and real-business model cards in `AppShellJmxV5.tsx`. Scenario allocation and Agent allocation remain separate task-level cards below the shared load plan editor. Remove all three-stage helper functions and legacy display branches once storage migration is in place.

- [ ] **Step 5: Migrate saved browser models once.**

```ts
const migrated = migrateLegacyLoadPlan(parsed.run?.loadPlan ?? parsed.run);
// Persist `loadPlan: migrated`; do not write legacy warmupSec/steadySec/cooldownSec fields.
```

For a legacy three-stage model, generate three named regular staircase rows with the preserved concurrency and duration. For unsupported legacy models, show a clear review notice and select fixed concurrency only after the user confirms the converted values.

- [ ] **Step 6: Verify all GUI compilation and pure checks.**

Run: `Set-Location gui-modern; rtk node --test scripts/load-plan-check.mjs; rtk npm run build`  
Expected: PASS.

- [ ] **Step 7: Commit the shared load-plan UI.**

```text
git add gui-modern/src/loadPlanEditor.tsx gui-modern/src/loadModel.ts gui-modern/src/storage.ts gui-modern/src/types.ts gui-modern/src/AppShellJmxV5.tsx gui-modern/scripts/load-plan-check.mjs
git commit -m "feat: unify load plan configuration UI"
```

## Task 7: Complete Observation and Results Using Actual Scheduler State

**Files:**
- Modify: `cmd/quic-remote-agent/main.go`
- Modify: `cmd/quic-loader/main.go`
- Modify: `cmd/business-loader/summary.go`
- Modify: `gui-modern/src/resultParser.ts`
- Modify: `gui-modern/src/resultTree.ts`
- Modify: `gui-modern/src/businessResult.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [ ] **Step 1: Add failing result normalization tests.**

```go
func TestResultSummaryDoesNotCountLoopAttemptsAsOnlineUsers(t *testing.T) {
    got := normalizeUserStateSummary(SchedulerSnapshot{Target: 10, Started: 10, Ready: 8, Online: 8, Iterations: 360})
    if got.OnlinePeak != 8 { t.Fatalf("online peak=%d", got.OnlinePeak) }
}

func TestLatencySummaryHidesPercentilesForInsufficientSuccessfulSamples(t *testing.T) {
    got := summarizeLatency([]Sample{{Success: true, Duration: time.Millisecond}})
    if got.HasPercentiles { t.Fatal("percentiles must be hidden for one success sample") }
}
```

- [ ] **Step 2: Run the focused tests and verify the old aggregation is rejected.**

Run: `rtk go test ./cmd/quic-remote-agent ./cmd/quic-loader ./cmd/business-loader -run 'TestResultSummaryDoesNotCount|TestLatencySummaryHides' -count=1`  
Expected: FAIL until summary adapters consume scheduler state.

- [ ] **Step 3: Emit a common observation/result schema.**

```json
{
  "load_stages": [{"id":"s2","target_concurrency":300,"transition_sec":60,"hold_sec":300,"started_users":296,"ready_users":291,"online_users":291}],
  "runtime": {"target_users":300,"started_users":296,"ready_users":291,"online_users":291,"active_loop_users":290},
  "scenarios": [{"id":"login-business","samples":1200,"success":1188,"avg_ms":420,"p95_ms":680}],
  "actions": [{"id":"wait-ready","samples":296,"success":291,"failure_top":["handshake_timeout"]}]
}
```

Use configured action IDs/names only. The primary result card and trend chart use complete scenario-loop samples. Action-level charts are diagnostic and never overwrite the scenario conclusion.

- [ ] **Step 4: Update GUI parsing and runtime widgets.**

`resultParser.ts` must map only actual scheduler stages. `resultTree.ts` must place scenario nodes under each selected scenario and action nodes only beneath their configured scenario. `AppShellJmxV5.tsx` must show target/started/Ready/online/active-loop counts, current stage progress, and remaining hold time while polling. Hide P95/P99 when `successSamples < 20`; retain average latency whenever at least one successful sample exists.

- [ ] **Step 5: Bound diagnostic collection.**

Keep default Agent polling at summary plus bounded error examples. Route detailed worker logs only when the user turns on the diagnostics switch. Assert that each poll truncates payloads and that final summaries include aggregated failure attribution even when verbose logs are disabled.

- [ ] **Step 6: Verify result behavior.**

Run: `rtk go test ./cmd/quic-loader ./cmd/business-loader ./cmd/quic-remote-agent -count=1; Set-Location gui-modern; rtk npm run build`  
Expected: PASS.

- [ ] **Step 7: Commit observation and result semantics.**

```text
git add cmd/quic-loader cmd/business-loader cmd/quic-remote-agent gui-modern/src/resultParser.ts gui-modern/src/resultTree.ts gui-modern/src/businessResult.ts gui-modern/src/AppShellJmxV5.tsx
git commit -m "feat: report unified scheduler telemetry"
```

## Task 8: Migration Audit and End-to-End Verification

**Files:**
- Modify: `docs/superpowers/specs/2026-07-13-unified-load-model-design.md`
- Modify: `README.md`
- Modify: `cmd/quic-remote-agent/mixed_real_business_test.go`
- Modify: `cmd/quic-loader/summary_latency_test.go`
- Modify: `cmd/business-loader/runner_test.go`

- [ ] **Step 1: Add migration regression tests.**

```go
func TestLegacyThreeStageMigrationProducesOrdinaryStaircaseRows(t *testing.T) {
    plan, err := loadplan.MigrateLegacy(legacyThreeStage(10, 30, 20, 60, 5, 10))
    if err != nil { t.Fatal(err) }
    if plan.Model != loadplan.ModelStaircase || len(plan.Stages) != 3 { t.Fatalf("unexpected migrated plan: %#v", plan) }
    for _, stage := range plan.Stages { if stage.ID == "warmup" || stage.ID == "steady" || stage.ID == "cooldown" { t.Fatalf("legacy stage key leaked: %s", stage.ID) } }
}
func TestUnsupportedLegacyModelReturnsValidationError(t *testing.T) {
    if _, err := loadplan.MigrateLegacy(map[string]any{"loadProfile": "mix"}); err == nil { t.Fatal("expected unsupported-model error") }
}
```

```ts
assert.throws(() => migrateLegacyLoadPlan({ loadProfile: "mix" }), /不再支持/);
```

- [ ] **Step 2: Run migration tests and verify there is no hidden fallback.**

Run: `rtk go test ./... -run 'TestLegacy|TestUnsupported' -count=1; Set-Location gui-modern; rtk node --test scripts/load-plan-check.mjs`  
Expected: PASS.

- [ ] **Step 3: Run a local simulated multi-Agent scenario.**

Use two fake Agent endpoints or the existing Agent test server to run a 2 -> 4 -> 2 staircase with two weighted scenarios. Verify all of the following from `live_summary.json` and final `summary.json`:

```text
stage targets: 2, 4, 2
unique CSV identities at peak: 4
stable scenario assignment per virtual user: true
cleanup calls: one per retired user
online users: never greater than Ready users
scenario-loop samples: greater than active-user count after repeated loops
```

- [ ] **Step 4: Run the full repository verification suite.**

Run:

```text
rtk go test ./cmd/quic-loader ./cmd/business-loader ./cmd/quic-remote-agent ./cmd/quic-agent-manager -count=1
Set-Location gui-modern
rtk npm run build
```

Expected: PASS.

- [ ] **Step 5: Inspect semantic diff and update the specification evidence.**

Run:

```text
rtk git diff --check
rtk git diff --stat origin/main...HEAD
rtk rg -n "warmupSec|steadySec|cooldownSec|threeStagePhases|capacity_search|spike|soak|\\\"mix\\\"" gui-modern/src cmd
```

Expected: legacy field hits only in explicit migration readers/tests; no new runtime or GUI selector branch remains.

- [ ] **Step 6: Commit the audit and documentation.**

```text
git add docs/superpowers/specs/2026-07-13-unified-load-model-design.md README.md cmd gui-modern
git commit -m "docs: verify unified load model migration"
```

## Plan Self-Review

- Spec coverage: Tasks 1-4 implement one plan and scheduler for all specialties; Task 5 covers task-level Agent allocation and unique CSV ownership; Task 6 removes model/UI divergence; Task 7 implements live observation and trustworthy result semantics; Task 8 proves migration and end-to-end acceptance.
- No hidden model fallback: Tasks 1, 3, 6, and 8 explicitly reject or migrate legacy models rather than executing them as fixed concurrency.
- Type consistency: `loadplan.Plan` is the Go scheduler contract; `UnifiedLoadPlan` is the matching TypeScript request contract; `LoadStage` uses target/transition/hold in every layer.
- Scope: SSH lifecycle management, capacity-search automation, and extra scenario types are intentionally excluded. They can use this scheduler in later plans without changing its model semantics.
