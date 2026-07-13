# Unified Load Model Design

**Status:** Approved for implementation planning  
**Date:** 2026-07-13  
**Supersedes:** the load-model taxonomy in `2026-07-10-load-model-agent-result-design.md`

## 1. Purpose

SDP Loader must use one scheduler and one result vocabulary for control-plane,
client, business-access, and real-business-scenario tests. The test type selects
assets and capabilities; it must not select a different concurrency algorithm.

The product targets realistic virtual-user testing. One virtual user is one
independent execution context, with its own CSV identity, variables, client,
tunnel, and action order. A user repeats its configured scenario while active.

## 2. Non-goals

- Do not expose warmup, steady state, and cooldown as separate load models.
- Do not treat scenario weights, scenario order, Agent weights, or RPS as load
  models.
- Do not silently fall back to a different load mode when a configuration is
  unsupported.
- Do not migrate a live virtual user between Agents.

## 3. Unified Load Models

Only two user-facing load models are supported.

### 3.1 Fixed concurrency

Parameters:

- `targetConcurrency`: virtual users to maintain.
- `rampUp`: time to start users evenly. `0` starts them immediately.
- `holdDuration`: time to maintain the target after ramp-up completes.

The planned wall-clock duration is exactly `rampUp + holdDuration`. When the
hold period ends, the scheduler stops creating new users and sends existing
users through controlled cleanup.

### 3.2 Staircase load

The configuration is an ordered stage table. Each stage contains:

- `targetConcurrency`: desired active users at the end of the transition.
- `transitionDuration`: time to add or retire the delta from the prior stage.
- `holdDuration`: observation time after the target is reached.

The total planned wall-clock duration is the sum of every stage's transition
and hold durations. A stage transition retains existing virtual users and only
adds or retires the required delta. It never restarts all users.

Warmup/steady/cooldown, burst, and soak are presets that fill this table. They
are not scheduler modes and cannot change scheduler semantics.

## 4. Plan Compilation

All specialized test pages compile their inputs to the same internal plan.

```text
TestPlan
|- testType: control | client | business | realScenario
|- loadProfile: fixed | staircase
|- stages: Stage[]
|- scenarioAllocation: ScenarioAllocation
|- agentAllocation: AgentAllocation
`- diagnostics: DiagnosticPolicy
```

`fixed` compiles into a ramp stage and a hold stage. `staircase` compiles from
the user-entered stage table. The engine consumes only the normalized stages,
so every test type has identical duration, transition, and concurrency rules.

## 5. Scenario Allocation

Scenario allocation is independent from the load model.

- **Single scenario:** every user is permanently assigned to the selected
  scenario.
- **Weighted multi-scenario:** every scenario has a percentage weight. Users
  are allocated on startup and remain bound to that scenario for their
  lifetime.

The scheduler assigns new users to the scenario with the greatest current
weight deficit. This produces stable proportions at low concurrency without
depending on random draws. During scale-down, users belonging to scenarios
above their target proportion are retired first.

A scenario is never reselected at the beginning of each loop. Re-selection
would invalidate user-specific login, tunnel, and token context.

## 6. Virtual-User Lifecycle

Every scenario has three explicit action scopes:

```text
user start
  -> initialization actions (once)
  -> loop actions (repeat in configured order while active)
  -> cleanup actions (once on normal retirement or test end)
```

Examples:

- Initialization: login, retrieve policy and keys, create a client, and wait
  for a WireGuard handshake.
- Loop: refresh token, access an authorized application, custom interface
  calls, and per-user waits.
- Cleanup: logout, disconnect the tunnel, and release client resources.

Actions execute strictly in the configured order. Variables are stored in the
current user's context and are available to later actions only for that user.
An action can configure timeout, wait, and failure handling. A prerequisite
failure must prevent dependent actions from running: for example, application
access requiring a tunnel must be skipped when the handshake is not ready.
Such a skip is reported as a prerequisite failure, not as an application
latency failure.

## 7. Agent Allocation and Data Ownership

Agent selection and weighting are task-level settings, shared by all stages.

- Agents may be assigned relative weights or explicit target shares.
- Every stage splits target concurrency using the same allocation policy.
- Each user is pinned to its starting Agent until cleanup completes.
- CSV identities are partitioned into disjoint Agent ranges, then allocated to
  individual users. Account names and device fingerprints must not be reused
  concurrently across Agents.

Before starting, the coordinator validates Agent reachability, version,
capabilities, required WireGuard dependencies, CSV availability, and identity
capacity. Agent failure must be visible as an actual-pressure deficit; the
coordinator must not silently redistribute those users to other Agents.

## 8. Runtime Observation

Observation is stage-aware and includes only configured scenarios and actions.

Required live metrics:

- planned concurrency, started users, initialization successes, tunnel-ready
  users, online users, and active loop users;
- scenario throughput, success rate, average latency, P95, P99, and errors;
- per-Agent planned/actual users, Ready users, throughput, and errors;
- current stage target, transition progress, hold countdown, and remaining
  plan time.

`online users` means users that completed initialization and satisfy the
scenario's online condition. For a tunnel-dependent scenario, handshake success
is required. It is never derived from cumulative logins or loop count.

Agent logs default to stage state, aggregate errors, and bounded diagnostic
examples. Detailed per-user logs require an explicit diagnostics switch.

## 9. Result Semantics

The primary result unit is one complete scenario loop, not an individual
interface request.

- Scenario TPS, end-to-end latency, success rate, and failure attribution are
  the primary conclusion.
- Configured actions provide secondary diagnostic metrics only.
- Average/P95/P99 use successful samples only. P95/P99 are hidden when the
  number of successful samples is insufficient for a meaningful percentile.
- Reports must display intended and actual effective pressure together, such as
  target concurrency, Ready peak, scenario TPS, failed users, and top failure
  cause.

This prevents an incomplete initialization, an Agent problem, or a missing
tunnel from being misrepresented as business-application performance.

## 10. Acceptance Criteria

1. All four test types serialize to the same normalized stage plan and use the
   same scheduler implementation.
2. Fixed and staircase tests report a planned duration equal to their compiled
   stage duration.
3. Staircase transitions preserve active users and alter only the required
   delta.
4. A virtual user keeps the same scenario, Agent, CSV identity, and context
   throughout its lifetime.
5. Tunnel-dependent actions run only after handshake success.
6. Runtime and final results distinguish target concurrency, started users,
   Ready users, online users, and scenario-loop throughput.
7. Unsupported legacy models are migrated to a documented equivalent or
   rejected with a clear validation error; they never execute as a hidden fixed
   test.

## 11. Migration Rules

- Existing warmup/steady/cooldown configuration migrates to a three-row
  staircase preset.
- Existing fixed tests migrate to fixed concurrency with explicit `rampUp` and
  `holdDuration`.
- Existing scenario weight controls migrate to `scenarioAllocation`; they do
  not remain in the load-model selector.
- Existing Agent weights migrate to task-level `agentAllocation`.

## 12. Implementation Evidence (2026-07-13)

- `internal/loadplan` is the canonical fixed/staircase contract. It validates
  plans, computes target concurrency and planned duration, accepts the GUI
  camel-case wire form, and migrates legacy three-stage profiles to ordinary
  staircase rows.
- `internal/vuscheduler` owns virtual-user lifetime. A user keeps its assigned
  CSV row and scenario while stages add or retire only the required user delta.
- Control, business access, namespace-client business execution, and real
  business scenarios all submit normalized `load_plan` data to the same
  scheduler semantics. Agent allocation partitions every stage deterministically
  and assigns disjoint CSV ranges.
- The real-business executor preserves ordered actions and context flow. A
  tunnel-dependent action runs only after Ready/handshake success. Long-lived
  continuous business access is one namespace business execution per virtual
  user, while interval actions continue on their own schedule; retirement first
  stops that execution and then performs cleanup.
- A failed control request is retained as a measured failed sample. It does not
  retire the virtual user or silently reduce configured pressure.
- Runtime results report target, pending, started, Ready, online, looping,
  cleanup, and failed-user state. Final results retain scheduler timelines and
  distinguish whole-scenario results from action-level diagnostics. Percentiles
  are hidden when fewer than twenty successful samples exist; average latency
  remains available.
- Browser persistence removes obsolete three-stage and step fields on save.
  Legacy fields remain reader-only migration inputs; all visible configuration
  paths use the shared fixed/staircase editor.
