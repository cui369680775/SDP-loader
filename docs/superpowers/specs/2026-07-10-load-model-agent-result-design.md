# Load Model, Agent Plan, and Result Schema Design

Date: 2026-07-10

## Purpose

The current pressure-test modules use inconsistent load models, Agent distribution rules, and result displays. This design keeps each specialty module independent while defining shared contracts for load profile configuration, single-Agent and multi-Agent execution allocation, telemetry and log collection, and result aggregation and display.

## Scope

In scope:

- Control-plane pressure tests
- Business application and business service pressure tests
- Client and WireGuard client-pool tests
- Network link tests
- Real-business mixed journey tests
- Local, single-Agent, and multi-Agent execution
- Summary, trend, histogram, and error result schemas

Out of scope for the first implementation phase:

- Automatic Agent capacity-based rebalancing
- Full raw timeline upload as the default aggregation mechanism
- Separate result-center and specialty-detail navigation

## Core Direction

Specialty models remain separate. They share common protocols:

```ts
type SharedPressureTestProtocol = {
  loadProfile: LoadProfile;
  agentPlan: AgentPlan;
  resultSchema: ResultSchema;
};
```

The first implementation phase should use one unified result page whose contents change by specialty type. The target product shape is a unified result center with specialty detail pages.

## Load Profile

Top-level load models are intentionally limited:

```ts
type LoadModel =
  | "fixed"
  | "staged"
  | "capacity_search"
  | "spike"
  | "soak"
  | "mix";
```

Definitions:

- `fixed`: one stable load target for the whole run.
- `staged`: multiple explicit stages with different targets or durations.
- `capacity_search`: automatically increases load until configured threshold failure or capacity inflection.
- `spike`: sharply increases load, then decreases or returns to baseline.
- `soak`: long-running stable load focused on drift, leaks, and accumulated errors.
- `mix`: multiple scenarios or journeys running together by weight or explicit allocation.

Templates such as warmup-steady are not top-level models. They are presets for `staged`.

Concurrency is the main pressure target for this product. Network link tests use bandwidth as a separate goal.

```ts
type LoadGoal =
  | {
      kind: "concurrency";
      target: number;
      unit: "user" | "client" | "worker" | "journey";
    }
  | {
      kind: "bandwidth";
      targetMbps?: number;
      protocol: "tcp" | "udp";
    };
```

Specialty modules decide the unit and expose business wording in the UI:

- Control plane: concurrent users
- Business layer: concurrent business users or workers
- Client tests: concurrent clients
- Real-business tests: concurrent journeys
- Network link tests: target bandwidth, protocol, and direction

All load profiles can be represented as stages. A simple fixed test is a single implicit stage.

```ts
type Stage = {
  id: string;
  name: string;
  durationSec: number;
  target: LoadGoal;
};
```

TPS is a core result metric. It can also be an advanced execution constraint, but it is not the default top-level pressure target.

```ts
type TpsConstraint = {
  enabled: boolean;
  scope:
    | "overall"
    | "scenario"
    | "interface"
    | "business_app"
    | "business_service";
  targetId?: string;
  targetTps: number;
};
```

The first implementation should support interface-level and business-application-level TPS constraints where the underlying executor can enforce them. Unsupported scopes must be visible as unsupported rather than silently ignored.

## Agent Plan

Multi-Agent configuration must be shared across specialties instead of being embedded differently in each test type.

```ts
type AgentPlan = {
  mode: "local" | "single_agent" | "multi_agent";
  allocationMode: "weighted" | "absolute";
  agents: AgentAllocation[];
  failurePolicy: "fail_fast" | "continue_partial" | "rebalance";
  telemetry: TelemetryPolicy;
};

type AgentAllocation = {
  agentId: string;
  weight?: number;
  absoluteTarget?: number;
  maxTarget?: number;
};
```

Default behavior:

- `allocationMode` defaults to `weighted`.
- Selected Agents default to equal weight.
- `absolute` mode lets the user assign exact concurrency, client, worker, journey, or bandwidth targets per Agent.

For staged tests, each stage is split independently. Example: two equal-weight Agents receive 50/50 for a 100-concurrency stage and 150/150 for a 300-concurrency stage.

Failure policy:

- `fail_fast`: any required Agent startup failure fails the run.
- `continue_partial`: remaining Agents continue and the result is marked partially complete.
- `rebalance`: planned future behavior. Do not implement in the first phase.

## Agent Telemetry and Log Collection

Telemetry collection must not become the bottleneck in multi-Agent tests.

```ts
type TelemetryPolicy = {
  summaryIntervalSec: number;
  logTailIntervalSec: number;
  maxLogBytesPerPoll: number;
  maxLogBytesPerAgent: number;
  includeDebugLogs: boolean;
  includeTimelineSamples: boolean;
  adaptiveBackoff: boolean;
};
```

Recommended defaults:

- Summary and live metrics: 3-5 seconds.
- Log tail: 10 seconds or on-demand.
- Debug logs: off by default.
- Timeline samples: stored locally on the Agent by default, not continuously uploaded.
- Adaptive backoff: enabled for logs.

Rules:

- Poll logs by incremental offset, not by downloading the whole log repeatedly.
- Apply per-poll and per-Agent byte limits.
- Apply an overall multi-Agent polling budget.
- If log polling repeatedly reaches the byte limit, automatically reduce polling frequency.
- Use structured live result files for charts and aggregation. Logs are for diagnosis, not the main data path.

Agents should produce small structured artifacts: `live_summary.json`, `trend_series.json`, `latency_histogram.json`, and `error_summary.json`.

## Result Schema

Results are normalized into a tree. Specialty modules choose different levels and primary metrics.

```ts
type ResultNodeLevel =
  | "overall"
  | "agent"
  | "stage"
  | "scenario"
  | "interface"
  | "business_app"
  | "business_service"
  | "client_pool"
  | "journey"
  | "action"
  | "link";

type ResultNode = {
  id: string;
  name: string;
  level: ResultNodeLevel;
  parentId?: string;
  samples: number;
  success: number;
  fail: number;
  actualTps?: number;
  successRate: number;
  latency: {
    success: LatencyStats;
    allTimed: LatencyStats;
  };
  latencyHistogram: {
    success: LatencyHistogram;
    allTimed: LatencyHistogram;
  };
  errors: ErrorStats;
  dimensions: ResultDimensions;
};
```

Latency has two supported bases:

```ts
type LatencyStats = {
  basis: "successful_samples" | "all_timed_samples";
  samples: number;
  avgMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
};
```

The overview uses successful-sample P95 and P99 as the primary latency indicators. Details and reports show both successful-sample and all-timed-sample percentiles. Errors, timeouts, connect failures, protocol failures, and assertion failures are separate metrics.

Cross-Agent and cross-stage P95/P99 aggregation must be based on merged latency histograms, not on simple max or average of percentile values.

```ts
type LatencyHistogram = {
  unit: "ms";
  buckets: Array<{
    le: number;
    count: number;
  }>;
  overflowCount: number;
};
```

Raw timelines may still be retained locally for troubleshooting, but default aggregation should use summary, trend series, histograms, and error summaries.

Aggregation rules:

- `samples`, `success`, `fail`: sum.
- `successRate`: `success / samples`.
- `actualTps`: for parallel Agents in the same time window, sum; for sequential stages, calculate from total successful transactions over effective elapsed time.
- `avgMs`: weighted average by latency sample count.
- `p95Ms`, `p99Ms`: merge histograms and calculate percentile.
- Errors: sum by error type and retain Top N representative messages.

## Trend Series

The result page needs chart-first visibility, not only a tree table.

```ts
type TrendPoint = {
  at: string;
  elapsedSec: number;
  activeConcurrency?: number;
  tps?: number;
  successTps?: number;
  failTps?: number;
  avgMs?: number;
  p95Ms?: number;
  p99Ms?: number;
  errorRate?: number;
};

type ResultSeries = {
  intervalSec: number;
  points: TrendPoint[];
};
```

Multi-Agent trend aggregation:

- `activeConcurrency`: sum by aligned time bucket.
- `tps`, `successTps`, `failTps`: sum by aligned time bucket.
- `errorRate`: aggregate as `fail / samples` in the bucket.
- `avgMs`: weighted average by sample count.
- `p95Ms`, `p99Ms`: calculate from merged time-bucket histograms when available.

## Result Page

First-phase UI: one unified result page that adapts to the specialty type.

Target product shape: unified result center plus specialty detail pages.

The result page should have four layers:

1. Metric cards: peak concurrency, TPS, success rate, P95, P99, and error count.
2. Charts: throughput trend, latency trend, concurrency plus TPS dual-axis trend, and error trend.
3. Dimension table: expandable tree by Agent, stage, scenario, interface, business application, journey, or link depending on specialty.
4. Error analysis: error type distribution, Top error messages, timeout, connect, protocol, assertion, and other failures.

Specialty result hierarchy:

- Control plane: `overall -> agent -> stage -> scenario -> interface`
- Business layer: `overall -> agent -> stage -> business_app/business_service -> interface`
- Client tests: `overall -> agent -> stage -> client_pool -> action`
- Network link tests: `overall -> agent -> stage -> link`
- Real-business tests: `overall -> agent -> stage -> journey -> action -> business_app/interface`

Specialty charts:

- Control plane and business layer: TPS trend, latency trend, concurrency plus TPS, error trend.
- Client tests: online client trend, connection success trend, handshake latency trend, client-pool business TPS.
- Network link tests: Mbps trend, packet loss and jitter trend, direction comparison.
- Real-business tests: online user trend, journey completion TPS, action latency trend, failed user trend.

### UI and Visual Design Requirements

The result page is an operational analysis surface for performance engineers and delivery engineers. It should feel dense, reliable, and scan-friendly rather than decorative or marketing-oriented.

Layout requirements:

- Use a clear top-down reading flow: run context, health summary, trend diagnosis, dimension drilldown, then errors and raw evidence.
- Keep metric cards compact and comparable. Cards should show label, value, unit, delta or status, and warning state without oversized hero styling.
- Put the most diagnostic charts above the table: throughput trend, latency trend, concurrency plus TPS trend, and error trend.
- Use a two-level chart layout on desktop: primary trend charts first, supporting error or specialty charts below.
- On narrower screens, stack charts in priority order and keep the tree table horizontally usable.
- Keep Agent, stage, and specialty filters sticky or easy to reach during analysis.
- Avoid nested cards. Use full-width bands, tool panels, and tables instead of card-in-card layouts.

Visual hierarchy requirements:

- Status should be readable at a glance with restrained color: green for healthy, amber for threshold warning, red for failure, blue or neutral for informational metrics.
- P95/P99 basis must be visually explicit. The UI must distinguish successful-sample latency from all-timed-sample latency.
- Partial Agent completion, legacy percentile aggregation, missing histograms, and telemetry backoff must be shown as visible badges or warnings.
- Long Agent names, scenario names, interface names, and business application names must truncate predictably with tooltips.
- Chart legends and table columns must use consistent metric names: TPS, success rate, P95, P99, active concurrency, errors.

Interaction requirements:

- Chart hover should reveal time bucket, concurrency, TPS, success/fail counts, latency basis, and error rate.
- Clicking a trend point should filter or highlight the corresponding stage, Agent, and result rows when possible.
- Clicking a tree row should update side details with latency breakdown, histogram availability, Top errors, and raw evidence links.
- Users should be able to compare Agents and stages without leaving the page.
- Empty, loading, partial, and failed telemetry states must be designed explicitly.

Motion and effects requirements:

- Use subtle transitions for chart updates, row expansion, warning badge changes, and filter changes.
- Avoid decorative effects that reduce trust or data readability.
- Live runs may use lightweight pulse or progress indicators for active Agents and incoming telemetry.
- Animations must not block interaction, shift layout, or make dense data harder to scan.

Design quality gate before implementation completion:

- Review the result page with a design checklist covering product fit, UX flow, information architecture, visual hierarchy, and frontend resilience.
- Verify desktop and narrow-width layouts with realistic long names, no data, partial Agent failure, high error rate, and missing histogram states.
- Treat unclear primary diagnosis, unreadable charts, ambiguous latency basis, or hidden partial-failure state as blocking issues.
## First Implementation Phase

Recommended first phase:

1. Introduce shared TypeScript types for load profile, Agent plan, telemetry policy, result nodes, latency stats, histograms, and trend series.
2. Add adapters from existing specialty-specific summaries into the normalized result tree.
3. Update result parsing so P95/P99 are not hidden or invalidated just because failures exist.
4. Add successful-sample and all-timed-sample latency bases.
5. Add histogram output to the executors that already own raw sample timing.
6. Update multi-Agent aggregation to merge histograms when present, with an explicit fallback label when old summaries only provide precomputed percentiles.
7. Build the unified result page with metric cards, throughput trend, latency trend, concurrency plus TPS trend, error trend, tree table, and error analysis.
8. Add telemetry limits for log polling and make logs secondary to structured summary/trend/histogram artifacts.

## Non-Goals for First Phase

- Rewriting every executor into a single engine.
- Making TPS the default top-level pressure target.
- Implementing Agent capacity-based automatic allocation.
- Implementing runtime rebalance after an Agent fails mid-test.
- Depending on full raw timeline upload for normal result aggregation.

## Open Implementation Notes

- Existing summaries that lack histograms should be marked as using legacy percentile aggregation.
- JMeter-style percentile calculation should be matched closely enough for user-facing interpretation, but the exact algorithm and bucket boundaries must be documented when implemented.
- UI labels must distinguish successful-sample P95/P99 from all-timed-sample P95/P99.
- Trend bucket alignment must be deterministic across Agents, preferably by elapsed seconds from run start rather than local wall-clock time alone.
