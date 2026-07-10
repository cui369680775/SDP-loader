# Load Model Agent Result Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the first phase of the shared pressure-test contracts: normalized load/Agent/result types, safer latency aggregation, lightweight trend structures, and a unified result-page foundation.

**Architecture:** Keep specialty executors and screens intact, then add adapter layers that normalize existing summaries into shared result structures. Backend executors emit additional latency fields and histograms without removing existing summary fields, so old UI paths keep working during migration.

**Tech Stack:** TypeScript, React 18, Ant Design, ECharts, Go, existing Go `testing`, frontend `tsc -b` and `npm run build`.

---

## Scope Check

The approved design covers four subsystems: load profile, Agent planning, result aggregation, and result-page UX. This plan implements the first vertical slice that is testable without rewriting every executor:

- shared TypeScript contracts
- frontend result parsing and normalized result-tree adapters
- Go summary latency fixes for control and business loaders
- histogram fields for future-accurate multi-Agent aggregation
- result-page layout foundation with charts and explicit latency-basis labels
- telemetry policy types and polling limits at the frontend contract layer

Runtime Agent rebalancing, full capacity search execution, and the final result-center navigation are deferred.

## File Structure

- Create `gui-modern/src/loadModel.ts`: shared load profile, Agent plan, telemetry policy, and result schema types.
- Create `gui-modern/src/latencyStats.ts`: frontend histogram merge and percentile helpers.
- Create `gui-modern/src/resultTree.ts`: adapters from control/business summaries into normalized `ResultNode` trees and `ResultSeries`.
- Modify `gui-modern/src/types.ts`: re-export or reference shared types without duplicating existing app models.
- Modify `gui-modern/src/resultParser.ts`: preserve failed samples while exposing success and all-timed latency bases.
- Modify `gui-modern/src/businessResult.ts`: normalize business result rows and trend points toward the shared result model.
- Modify `gui-modern/src/AppShellJmxV5.tsx`: introduce the unified result page layout foundation and chart slots while keeping existing data sources.
- Modify `cmd/quic-loader/main.go`: emit success/all-timed latency stats and histograms in control summaries.
- Modify `cmd/business-loader/model.go`: add summary fields for latency bases and histograms.
- Modify `cmd/business-loader/summary.go`: calculate successful-sample latency separately from all-timed latency.
- Modify `cmd/business-loader/runner_test.go`: add regression coverage for failed requests not poisoning successful latency.
- Create `cmd/quic-loader/summary_latency_test.go`: focused regression tests for successful-sample and all-timed latency bases.

## Task 1: Add Shared Frontend Contracts

**Files:**
- Create: `gui-modern/src/loadModel.ts`
- Modify: `gui-modern/src/types.ts`

- [ ] **Step 1: Create `loadModel.ts` with the shared contracts**

Add this file:

```ts
export type LoadModel = "fixed" | "staged" | "capacity_search" | "spike" | "soak" | "mix";

export type LoadGoal =
  | { kind: "concurrency"; target: number; unit: "user" | "client" | "worker" | "journey" }
  | { kind: "bandwidth"; targetMbps?: number; protocol: "tcp" | "udp" };

export type LoadStage = {
  id: string;
  name: string;
  durationSec: number;
  target: LoadGoal;
};

export type TpsConstraint = {
  enabled: boolean;
  scope: "overall" | "scenario" | "interface" | "business_app" | "business_service";
  targetId?: string;
  targetTps: number;
};

export type TelemetryPolicy = {
  summaryIntervalSec: number;
  logTailIntervalSec: number;
  maxLogBytesPerPoll: number;
  maxLogBytesPerAgent: number;
  includeDebugLogs: boolean;
  includeTimelineSamples: boolean;
  adaptiveBackoff: boolean;
};

export const DEFAULT_TELEMETRY_POLICY: TelemetryPolicy = {
  summaryIntervalSec: 5,
  logTailIntervalSec: 10,
  maxLogBytesPerPoll: 64 * 1024,
  maxLogBytesPerAgent: 2 * 1024 * 1024,
  includeDebugLogs: false,
  includeTimelineSamples: false,
  adaptiveBackoff: true
};

export type AgentPlan = {
  mode: "local" | "single_agent" | "multi_agent";
  allocationMode: "weighted" | "absolute";
  agents: AgentAllocation[];
  failurePolicy: "fail_fast" | "continue_partial" | "rebalance";
  telemetry: TelemetryPolicy;
};

export type AgentAllocation = {
  agentId: string;
  weight?: number;
  absoluteTarget?: number;
  maxTarget?: number;
};

export type LatencyStats = {
  basis: "successful_samples" | "all_timed_samples";
  samples: number;
  avgMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
};

export type LatencyHistogram = {
  unit: "ms";
  buckets: Array<{ le: number; count: number }>;
  overflowCount: number;
};

export type ErrorStats = {
  timeout: number;
  connect: number;
  protocol: number;
  assertion: number;
  other: number;
};

export type ResultNodeLevel =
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

export type ResultDimensions = {
  agentId?: string;
  stageId?: string;
  scenarioId?: string;
  interfaceId?: string;
  businessAppId?: string;
  businessServiceId?: string;
};

export type ResultNode = {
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
  latencyHistogram?: {
    success?: LatencyHistogram;
    allTimed?: LatencyHistogram;
  };
  errors: ErrorStats;
  dimensions: ResultDimensions;
  warnings?: string[];
};

export type TrendPoint = {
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

export type ResultSeries = {
  intervalSec: number;
  points: TrendPoint[];
};
```

- [ ] **Step 2: Export shared contracts from `types.ts`**

At the bottom of `gui-modern/src/types.ts`, add:

```ts
export type {
  AgentAllocation,
  AgentPlan,
  ErrorStats,
  LatencyHistogram,
  LatencyStats,
  LoadGoal,
  LoadModel,
  LoadStage,
  ResultNode,
  ResultNodeLevel,
  ResultSeries,
  TelemetryPolicy,
  TpsConstraint,
  TrendPoint
} from "./loadModel";
```

- [ ] **Step 3: Run frontend typecheck**

Run: `rtk powershell -NoProfile -Command "npm run typecheck"` from `gui-modern`.

Expected: `tsc -b` completes without errors.

- [ ] **Step 4: Commit**

```bash
rtk git add gui-modern/src/loadModel.ts gui-modern/src/types.ts
rtk git commit -m "feat: add shared load and result contracts"
```

## Task 2: Add Frontend Latency Histogram Utilities

**Files:**
- Create: `gui-modern/src/latencyStats.ts`

- [ ] **Step 1: Add histogram and latency helper functions**

Create `gui-modern/src/latencyStats.ts`:

```ts
import type { LatencyHistogram, LatencyStats } from "./loadModel";

export const EMPTY_LATENCY_STATS = (basis: LatencyStats["basis"]): LatencyStats => ({
  basis,
  samples: 0,
  avgMs: 0,
  p50Ms: 0,
  p90Ms: 0,
  p95Ms: 0,
  p99Ms: 0,
  maxMs: 0
});

export function normalizeNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function mergeHistograms(items: Array<LatencyHistogram | undefined | null>): LatencyHistogram | undefined {
  const valid = items.filter((item): item is LatencyHistogram => Boolean(item && item.unit === "ms"));
  if (!valid.length) return undefined;
  const counts = new Map<number, number>();
  let overflowCount = 0;
  for (const histogram of valid) {
    overflowCount += normalizeNumber(histogram.overflowCount);
    for (const bucket of histogram.buckets || []) {
      const le = normalizeNumber(bucket.le);
      counts.set(le, (counts.get(le) || 0) + normalizeNumber(bucket.count));
    }
  }
  return {
    unit: "ms",
    buckets: [...counts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([le, count]) => ({ le, count })),
    overflowCount
  };
}

export function percentileFromHistogram(histogram: LatencyHistogram | undefined, percentile: number): number {
  if (!histogram) return 0;
  const total = histogram.buckets.reduce((acc, bucket) => acc + normalizeNumber(bucket.count), 0) + normalizeNumber(histogram.overflowCount);
  if (total <= 0) return 0;
  const rank = Math.ceil(total * percentile);
  let seen = 0;
  for (const bucket of histogram.buckets) {
    seen += normalizeNumber(bucket.count);
    if (seen >= rank) return normalizeNumber(bucket.le);
  }
  const last = histogram.buckets[histogram.buckets.length - 1];
  return last ? normalizeNumber(last.le) : 0;
}

export function latencyStatsFromHistogram(basis: LatencyStats["basis"], histogram: LatencyHistogram | undefined, avgMs = 0): LatencyStats {
  const samples = histogram ? histogram.buckets.reduce((acc, bucket) => acc + normalizeNumber(bucket.count), 0) + normalizeNumber(histogram.overflowCount) : 0;
  const maxBucket = histogram?.buckets?.[histogram.buckets.length - 1];
  return {
    basis,
    samples,
    avgMs: normalizeNumber(avgMs),
    p50Ms: percentileFromHistogram(histogram, 0.5),
    p90Ms: percentileFromHistogram(histogram, 0.9),
    p95Ms: percentileFromHistogram(histogram, 0.95),
    p99Ms: percentileFromHistogram(histogram, 0.99),
    maxMs: maxBucket ? normalizeNumber(maxBucket.le) : 0
  };
}
```

- [ ] **Step 2: Run frontend typecheck**

Run: `rtk powershell -NoProfile -Command "npm run typecheck"` from `gui-modern`.

Expected: no TypeScript errors.

- [ ] **Step 3: Commit**

```bash
rtk git add gui-modern/src/latencyStats.ts
rtk git commit -m "feat: add latency histogram utilities"
```

## Task 3: Normalize Control Summary Parsing

**Files:**
- Modify: `gui-modern/src/resultParser.ts`

- [ ] **Step 1: Import shared latency helpers**

Add imports:

```ts
import type { LatencyHistogram, LatencyStats, ResultNode } from "./loadModel";
import { EMPTY_LATENCY_STATS, latencyStatsFromHistogram, mergeHistograms, normalizeNumber } from "./latencyStats";
```

- [ ] **Step 2: Add helpers for legacy and new latency fields**

Add near existing helper functions:

```ts
function readLatencyStats(raw: any, basis: LatencyStats["basis"], fallback: Partial<LatencyStats> = {}): LatencyStats {
  const source = basis === "successful_samples" ? raw?.latency_success : raw?.latency_all_timed;
  if (source && typeof source === "object") {
    return {
      basis,
      samples: normalizeNumber(source.samples),
      avgMs: normalizeNumber(source.avg_ms),
      p50Ms: normalizeNumber(source.p50_ms),
      p90Ms: normalizeNumber(source.p90_ms),
      p95Ms: normalizeNumber(source.p95_ms),
      p99Ms: normalizeNumber(source.p99_ms),
      maxMs: normalizeNumber(source.max_ms)
    };
  }
  return {
    ...EMPTY_LATENCY_STATS(basis),
    ...fallback,
    basis
  };
}

function readHistogram(raw: any, key: "latency_histogram_success" | "latency_histogram_all_timed"): LatencyHistogram | undefined {
  const source = raw?.[key];
  if (!source || source.unit !== "ms" || !Array.isArray(source.buckets)) return undefined;
  return {
    unit: "ms",
    buckets: source.buckets.map((bucket: any) => ({ le: normalizeNumber(bucket.le), count: normalizeNumber(bucket.count) })),
    overflowCount: normalizeNumber(source.overflow_count ?? source.overflowCount)
  };
}
```

- [ ] **Step 3: Update row normalization to stop hiding latency on failures**

Find logic that sets `latencyPercentilesHidden` based on failed steps. Replace that rule so failures add a warning but do not erase P95/P99:

```ts
latencyPercentilesHidden: false,
warnings: Number(summary.failed_steps || 0) > 0 ? ["存在失败请求，P95/P99 默认显示成功样本口径，错误请查看错误统计。"] : []
```

If `ResultRow` does not yet have `warnings`, add it as optional in `gui-modern/src/types.ts`:

```ts
warnings?: string[];
```

- [ ] **Step 4: Add a normalized control result builder**

Export this function from `resultParser.ts`:

```ts
export function buildControlResultNodes(summary: any): ResultNode[] {
  if (!summary || typeof summary !== "object") return [];
  const stepEntries = Object.entries(summary.steps || {});
  const children: ResultNode[] = stepEntries.map(([name, raw]) => {
    const value: any = raw || {};
    const success = normalizeNumber(value.success);
    const fail = normalizeNumber(value.fail);
    const samples = normalizeNumber(value.count);
    const successHistogram = readHistogram(value, "latency_histogram_success");
    const allTimedHistogram = readHistogram(value, "latency_histogram_all_timed");
    return {
      id: `interface:${name}`,
      name,
      level: "interface",
      parentId: "overall",
      samples,
      success,
      fail,
      actualTps: normalizeNumber(value.rps),
      successRate: samples > 0 ? success / samples : 0,
      latency: {
        success: successHistogram ? latencyStatsFromHistogram("successful_samples", successHistogram, value.avg_ms) : readLatencyStats(value, "successful_samples", { samples: success, avgMs: normalizeNumber(value.avg_ms), p50Ms: normalizeNumber(value.p50_ms), p95Ms: normalizeNumber(value.p95_ms), p99Ms: normalizeNumber(value.p99_ms) }),
        allTimed: allTimedHistogram ? latencyStatsFromHistogram("all_timed_samples", allTimedHistogram, value.avg_ms) : readLatencyStats(value, "all_timed_samples", { samples, avgMs: normalizeNumber(value.avg_ms), p50Ms: normalizeNumber(value.p50_ms), p95Ms: normalizeNumber(value.p95_ms), p99Ms: normalizeNumber(value.p99_ms) })
      },
      latencyHistogram: {
        success: successHistogram,
        allTimed: allTimedHistogram
      },
      errors: { timeout: 0, connect: 0, protocol: 0, assertion: 0, other: fail },
      dimensions: { interfaceId: name },
      warnings: successHistogram || allTimedHistogram ? [] : ["legacy_percentile_aggregation"]
    };
  });
  const successHistogram = mergeHistograms(children.map((node) => node.latencyHistogram?.success));
  const allTimedHistogram = mergeHistograms(children.map((node) => node.latencyHistogram?.allTimed));
  const samples = children.reduce((acc, node) => acc + node.samples, 0);
  const success = children.reduce((acc, node) => acc + node.success, 0);
  const fail = children.reduce((acc, node) => acc + node.fail, 0);
  const overall: ResultNode = {
    id: "overall",
    name: "总体",
    level: "overall",
    samples,
    success,
    fail,
    actualTps: children.reduce((acc, node) => acc + normalizeNumber(node.actualTps), 0),
    successRate: samples > 0 ? success / samples : 0,
    latency: {
      success: successHistogram ? latencyStatsFromHistogram("successful_samples", successHistogram) : readLatencyStats(summary, "successful_samples", { samples: success, avgMs: normalizeNumber(summary.overall_avg_ms), p95Ms: normalizeNumber(summary.overall_p95_ms), p99Ms: normalizeNumber(summary.overall_p99_ms) }),
      allTimed: allTimedHistogram ? latencyStatsFromHistogram("all_timed_samples", allTimedHistogram) : readLatencyStats(summary, "all_timed_samples", { samples, avgMs: normalizeNumber(summary.overall_avg_ms), p95Ms: normalizeNumber(summary.overall_p95_ms), p99Ms: normalizeNumber(summary.overall_p99_ms) })
    },
    latencyHistogram: {
      success: successHistogram,
      allTimed: allTimedHistogram
    },
    errors: { timeout: 0, connect: 0, protocol: 0, assertion: 0, other: fail },
    dimensions: {},
    warnings: successHistogram || allTimedHistogram ? [] : ["legacy_percentile_aggregation"]
  };
  return [overall, ...children];
}
```

- [ ] **Step 5: Run frontend typecheck and build**

Run from `gui-modern`:

```bash
rtk powershell -NoProfile -Command "npm run typecheck"
rtk powershell -NoProfile -Command "npm run build"
```

Expected: both commands complete successfully.

- [ ] **Step 6: Commit**

```bash
rtk git add gui-modern/src/resultParser.ts gui-modern/src/types.ts
rtk git commit -m "feat: normalize control result latency"
```

## Task 4: Fix Business Summary Latency Bases in Go

**Files:**
- Modify: `cmd/business-loader/model.go`
- Modify: `cmd/business-loader/summary.go`
- Modify: `cmd/business-loader/runner_test.go`

- [ ] **Step 1: Add latency stats and histogram structs**

In `cmd/business-loader/model.go`, add:

```go
type LatencyStats struct {
	Basis   string `json:"basis"`
	Samples int    `json:"samples"`
	AvgMs   int64  `json:"avg_ms"`
	P50Ms   int64  `json:"p50_ms"`
	P90Ms   int64  `json:"p90_ms"`
	P95Ms   int64  `json:"p95_ms"`
	P99Ms   int64  `json:"p99_ms"`
	MaxMs   int64  `json:"max_ms"`
}

type LatencyHistogram struct {
	Unit          string            `json:"unit"`
	Buckets       []LatencyBucket   `json:"buckets"`
	OverflowCount int               `json:"overflow_count"`
}

type LatencyBucket struct {
	LE    int64 `json:"le"`
	Count int   `json:"count"`
}
```

Add fields to `BusinessMetricGroup`:

```go
LatencySuccess       LatencyStats     `json:"latency_success"`
LatencyAllTimed      LatencyStats     `json:"latency_all_timed"`
LatencyHistSuccess   LatencyHistogram `json:"latency_histogram_success"`
LatencyHistAllTimed  LatencyHistogram `json:"latency_histogram_all_timed"`
```

- [ ] **Step 2: Separate success and all-timed latencies**

In `summary.go`, replace the single `scenarioLatencies` and `interfaceLatencies` maps with success/all maps:

```go
scenarioSuccessLatencies := map[string][]int64{}
scenarioAllLatencies := map[string][]int64{}
interfaceSuccessLatencies := map[string][]int64{}
interfaceAllLatencies := map[string][]int64{}
```

Change `addMetric` signature:

```go
func addMetric(groups map[string]BusinessMetricGroup, successLatencies map[string][]int64, allLatencies map[string][]int64, name string, metric BusinessMetric) {
	group := groups[name]
	group.Count++
	if metric.Success {
		group.Success++
		successLatencies[name] = append(successLatencies[name], metric.LatencyMs)
	} else {
		group.Fail++
	}
	allLatencies[name] = append(allLatencies[name], metric.LatencyMs)
	group.SentBytes += metric.BytesSent
	group.ReceivedBytes += metric.BytesRecv
	groups[name] = group
}
```

- [ ] **Step 3: Add histogram and stats helpers**

Add to `summary.go`:

```go
func buildLatencyStats(basis string, values []int64) LatencyStats {
	return LatencyStats{
		Basis:   basis,
		Samples: len(values),
		AvgMs:   averageLatency(values),
		P50Ms:   percentile(values, 0.50),
		P90Ms:   percentile(values, 0.90),
		P95Ms:   percentile(values, 0.95),
		P99Ms:   percentile(values, 0.99),
		MaxMs:   maxLatency(values),
	}
}

func averageLatency(values []int64) int64 {
	if len(values) == 0 {
		return 0
	}
	var total int64
	for _, value := range values {
		total += value
	}
	return total / int64(len(values))
}

func maxLatency(values []int64) int64 {
	var max int64
	for _, value := range values {
		if value > max {
			max = value
		}
	}
	return max
}

func buildLatencyHistogram(values []int64) LatencyHistogram {
	bounds := []int64{1, 5, 10, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000}
	h := LatencyHistogram{Unit: "ms", Buckets: make([]LatencyBucket, 0, len(bounds))}
	for _, bound := range bounds {
		count := 0
		for _, value := range values {
			if value <= bound {
				count++
			}
		}
		h.Buckets = append(h.Buckets, LatencyBucket{LE: bound, Count: count})
	}
	for _, value := range values {
		if value > bounds[len(bounds)-1] {
			h.OverflowCount++
		}
	}
	return h
}
```

- [ ] **Step 4: Update finalizeGroups**

Change `finalizeGroups` signature and body:

```go
func finalizeGroups(groups map[string]BusinessMetricGroup, successLatencies map[string][]int64, allLatencies map[string][]int64, elapsed float64) {
	for name, group := range groups {
		successValues := successLatencies[name]
		allValues := allLatencies[name]
		group.RPS = float64(group.Count) / elapsed
		group.AvgMs = averageLatency(successValues)
		group.P50Ms = percentile(successValues, 0.50)
		group.P95Ms = percentile(successValues, 0.95)
		group.P99Ms = percentile(successValues, 0.99)
		group.LatencySuccess = buildLatencyStats("successful_samples", successValues)
		group.LatencyAllTimed = buildLatencyStats("all_timed_samples", allValues)
		group.LatencyHistSuccess = buildLatencyHistogram(successValues)
		group.LatencyHistAllTimed = buildLatencyHistogram(allValues)
		groups[name] = group
	}
}
```

- [ ] **Step 5: Add failing regression test**

Add to `cmd/business-loader/runner_test.go`:

```go
func TestBusinessSummaryKeepsSuccessfulLatencySeparateFromFailures(t *testing.T) {
	start := time.Now()
	end := start.Add(10 * time.Second)
	result := BusinessRunResult{
		Metrics: []BusinessMetric{
			{At: start, Scenario: "S", Interface: "A", Success: true, LatencyMs: 10},
			{At: start, Scenario: "S", Interface: "A", Success: true, LatencyMs: 20},
			{At: start, Scenario: "S", Interface: "A", Success: false, LatencyMs: 30000, ErrorType: "timeout"},
		},
	}
	summary := buildBusinessSummary(BusinessConfig{}, result, start, end)
	group := summary.Interfaces["A"]
	if group.P95Ms != 20 {
		t.Fatalf("successful p95 should ignore failed timeout latency, got %d group=%+v", group.P95Ms, group)
	}
	if group.LatencySuccess.Samples != 2 || group.LatencyAllTimed.Samples != 3 {
		t.Fatalf("unexpected latency sample counts: success=%+v all=%+v", group.LatencySuccess, group.LatencyAllTimed)
	}
	if group.LatencyAllTimed.P95Ms != 30000 {
		t.Fatalf("all timed p95 should include timeout latency, got %d", group.LatencyAllTimed.P95Ms)
	}
}
```

- [ ] **Step 6: Run business-loader tests**

Run:

```bash
rtk powershell -NoProfile -Command "go test ./cmd/business-loader -count=1"
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
rtk git add cmd/business-loader/model.go cmd/business-loader/summary.go cmd/business-loader/runner_test.go
rtk git commit -m "fix: separate business latency bases"
```

## Task 5: Add Control Summary Latency Bases and Histograms

**Files:**
- Modify: `cmd/quic-loader/main.go`
- Test: existing `cmd/quic-loader/*_test.go`

- [ ] **Step 1: Add control latency stats and histogram structs**

Near the existing summary structs in `cmd/quic-loader/main.go`, add:

```go
type LatencyStats struct {
	Basis   string `json:"basis"`
	Samples int    `json:"samples"`
	AvgMs   int64  `json:"avg_ms"`
	P50Ms   int64  `json:"p50_ms"`
	P90Ms   int64  `json:"p90_ms"`
	P95Ms   int64  `json:"p95_ms"`
	P99Ms   int64  `json:"p99_ms"`
	MaxMs   int64  `json:"max_ms"`
}

type LatencyHistogram struct {
	Unit          string          `json:"unit"`
	Buckets       []LatencyBucket `json:"buckets"`
	OverflowCount int             `json:"overflow_count"`
}

type LatencyBucket struct {
	LE    int64 `json:"le"`
	Count int   `json:"count"`
}
```

Add fields to step and overall summaries where existing `P95Ms`/`P99Ms` live:

```go
LatencySuccess      LatencyStats     `json:"latency_success"`
LatencyAllTimed     LatencyStats     `json:"latency_all_timed"`
LatencyHistSuccess  LatencyHistogram `json:"latency_histogram_success"`
LatencyHistAllTimed LatencyHistogram `json:"latency_histogram_all_timed"`
```

- [ ] **Step 2: Add helper functions mirroring business-loader**

Add helper functions equivalent to `buildLatencyStats`, `averageLatency`, `maxLatency`, and `buildLatencyHistogram`. Use `[]time.Duration` if the current summary code stores durations, or convert `LatencyMs` to `[]int64` before calling helpers.

Concrete conversion helper:

```go
func metricLatenciesMs(metrics []StepMetric, successOnly bool) []int64 {
	out := make([]int64, 0, len(metrics))
	for _, metric := range metrics {
		if successOnly && !metric.Success {
			continue
		}
		out = append(out, metric.LatencyMs)
	}
	return out
}
```

- [ ] **Step 3: Update `buildSummary`**

In `buildSummary`, calculate two latency sets:

```go
successLatencies := metricLatenciesMs(metrics, true)
allTimedLatencies := metricLatenciesMs(metrics, false)
```

Use `successLatencies` for the legacy `OverallP95Ms` and `OverallP99Ms` fields. Use both sets for the new `latency_success` and `latency_all_timed` fields.

- [ ] **Step 4: Add regression test**

If no focused summary test exists, add `cmd/quic-loader/summary_latency_test.go`:

```go
package main

import (
	"testing"
	"time"
)

func TestBuildSummaryKeepsSuccessfulLatencySeparateFromFailures(t *testing.T) {
	start := time.Now()
	end := start.Add(10 * time.Second)
	metrics := []StepMetric{
		{Step: "login", Success: true, LatencyMs: 10},
		{Step: "login", Success: true, LatencyMs: 20},
		{Step: "login", Success: false, LatencyMs: 30000, ErrorType: "timeout"},
	}
	summary := buildSummary(Config{}, start, end, metrics)
	if summary.OverallP95Ms != 20 {
		t.Fatalf("successful p95 should ignore failed timeout latency, got %d", summary.OverallP95Ms)
	}
	if summary.LatencySuccess.Samples != 2 || summary.LatencyAllTimed.Samples != 3 {
		t.Fatalf("unexpected latency sample counts: success=%+v all=%+v", summary.LatencySuccess, summary.LatencyAllTimed)
	}
}
```

- [ ] **Step 5: Run control-loader tests**

Run:

```bash
rtk powershell -NoProfile -Command "go test ./cmd/quic-loader -count=1"
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
rtk git add cmd/quic-loader/main.go cmd/quic-loader/summary_latency_test.go
rtk git commit -m "fix: separate control latency bases"
```

## Task 6: Add Business Result Normalization in Frontend

**Files:**
- Modify: `gui-modern/src/businessResult.ts`
- Create: `gui-modern/src/resultTree.ts`

- [ ] **Step 1: Create result tree adapter file**

Create `gui-modern/src/resultTree.ts`:

```ts
import type { ErrorStats, ResultNode, ResultSeries, TrendPoint } from "./loadModel";
import { EMPTY_LATENCY_STATS, latencyStatsFromHistogram, mergeHistograms, normalizeNumber } from "./latencyStats";

export function emptyErrors(other = 0): ErrorStats {
  return { timeout: 0, connect: 0, protocol: 0, assertion: 0, other };
}

export function buildBusinessResultNodes(summary: any): ResultNode[] {
  const groups = summary?.business_interfaces || {};
  const children = Object.entries(groups).map(([name, raw]) => {
    const value: any = raw || {};
    const success = normalizeNumber(value.success);
    const fail = normalizeNumber(value.fail);
    const samples = normalizeNumber(value.count);
    const successHistogram = value.latency_histogram_success;
    const allTimedHistogram = value.latency_histogram_all_timed;
    return {
      id: `business_interface:${name}`,
      name,
      level: "interface" as const,
      parentId: "overall",
      samples,
      success,
      fail,
      actualTps: normalizeNumber(value.rps),
      successRate: samples > 0 ? success / samples : 0,
      latency: {
        success: successHistogram ? latencyStatsFromHistogram("successful_samples", successHistogram, value.avg_ms) : { ...EMPTY_LATENCY_STATS("successful_samples"), samples: success, avgMs: normalizeNumber(value.avg_ms), p95Ms: normalizeNumber(value.p95_ms), p99Ms: normalizeNumber(value.p99_ms) },
        allTimed: allTimedHistogram ? latencyStatsFromHistogram("all_timed_samples", allTimedHistogram, value.avg_ms) : { ...EMPTY_LATENCY_STATS("all_timed_samples"), samples, avgMs: normalizeNumber(value.avg_ms), p95Ms: normalizeNumber(value.p95_ms), p99Ms: normalizeNumber(value.p99_ms) }
      },
      latencyHistogram: { success: successHistogram, allTimed: allTimedHistogram },
      errors: emptyErrors(fail),
      dimensions: { interfaceId: name },
      warnings: successHistogram || allTimedHistogram ? [] : ["legacy_percentile_aggregation"]
    };
  });
  const samples = children.reduce((acc, node) => acc + node.samples, 0);
  const success = children.reduce((acc, node) => acc + node.success, 0);
  const fail = children.reduce((acc, node) => acc + node.fail, 0);
  const successHistogram = mergeHistograms(children.map((node) => node.latencyHistogram?.success));
  const allTimedHistogram = mergeHistograms(children.map((node) => node.latencyHistogram?.allTimed));
  return [{
    id: "overall",
    name: "业务总体",
    level: "overall",
    samples,
    success,
    fail,
    actualTps: normalizeNumber(summary?.business_rps),
    successRate: samples > 0 ? success / samples : 0,
    latency: {
      success: successHistogram ? latencyStatsFromHistogram("successful_samples", successHistogram) : EMPTY_LATENCY_STATS("successful_samples"),
      allTimed: allTimedHistogram ? latencyStatsFromHistogram("all_timed_samples", allTimedHistogram) : EMPTY_LATENCY_STATS("all_timed_samples")
    },
    latencyHistogram: { success: successHistogram, allTimed: allTimedHistogram },
    errors: emptyErrors(fail),
    dimensions: {},
    warnings: successHistogram || allTimedHistogram ? [] : ["legacy_percentile_aggregation"]
  }, ...children];
}

export function buildResultSeriesFromBusinessTrend(points: Array<any>, intervalSec = 5): ResultSeries {
  const normalized: TrendPoint[] = points.map((point) => ({
    at: String(point.at || ""),
    elapsedSec: normalizeNumber(point.elapsedSec),
    activeConcurrency: normalizeNumber(point.activeConcurrency ?? point.concurrency),
    tps: normalizeNumber(point.rps),
    successTps: normalizeNumber(point.successTps),
    failTps: normalizeNumber(point.failTps),
    avgMs: normalizeNumber(point.avgMs),
    p95Ms: normalizeNumber(point.p95Ms),
    p99Ms: normalizeNumber(point.p99Ms),
    errorRate: normalizeNumber(point.errorRate)
  }));
  return { intervalSec, points: normalized };
}
```

- [ ] **Step 2: Import the adapter in the active shell**

If `AppShellJmxV5.tsx` needs the new adapter, import:

```ts
import { buildBusinessResultNodes, buildResultSeriesFromBusinessTrend } from "./resultTree";
```

- [ ] **Step 3: Run frontend typecheck**

Run: `rtk powershell -NoProfile -Command "npm run typecheck"` from `gui-modern`.

Expected: PASS.

- [ ] **Step 4: Commit**

```bash
rtk git add gui-modern/src/resultTree.ts gui-modern/src/businessResult.ts
rtk git commit -m "feat: normalize business result tree"
```

## Task 7: Add Unified Result Page Layout Foundation

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/src/styles.css`

- [ ] **Step 1: Add compact metric card helper component**

Near local result rendering helpers in `AppShellJmxV5.tsx`, add:

```tsx
function ResultMetricCard({ label, value, unit, status }: { label: string; value: React.ReactNode; unit?: string; status?: "ok" | "warn" | "error" | "info" }) {
  return (
    <div className={`result-metric-card result-metric-card-${status || "info"}`}>
      <div className="result-metric-label">{label}</div>
      <div className="result-metric-value">
        {value}
        {unit ? <span className="result-metric-unit">{unit}</span> : null}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Add chart panel component using existing ECharts dependency**

If `ReactECharts` is already imported elsewhere, reuse it. Otherwise import:

```tsx
import ReactECharts from "echarts-for-react";
```

Add:

```tsx
function ResultChartPanel({ title, option }: { title: string; option: any }) {
  return (
    <section className="result-chart-panel">
      <div className="result-chart-title">{title}</div>
      <ReactECharts option={option} style={{ height: 260 }} notMerge lazyUpdate />
    </section>
  );
}
```

- [ ] **Step 3: Add chart option builders**

Add:

```tsx
function buildTrendOption(points: Array<{ elapsedSec: number; tps?: number; p95Ms?: number; p99Ms?: number; activeConcurrency?: number }>, mode: "throughput" | "latency" | "concurrency_tps") {
  const x = points.map((point) => `${Math.round(point.elapsedSec || 0)}s`);
  if (mode === "latency") {
    return {
      tooltip: { trigger: "axis" },
      legend: { data: ["P95", "P99"] },
      xAxis: { type: "category", data: x },
      yAxis: { type: "value", name: "ms" },
      series: [
        { name: "P95", type: "line", smooth: true, data: points.map((point) => point.p95Ms || 0) },
        { name: "P99", type: "line", smooth: true, data: points.map((point) => point.p99Ms || 0) }
      ]
    };
  }
  if (mode === "concurrency_tps") {
    return {
      tooltip: { trigger: "axis" },
      legend: { data: ["并发", "TPS"] },
      xAxis: { type: "category", data: x },
      yAxis: [{ type: "value", name: "并发" }, { type: "value", name: "TPS" }],
      series: [
        { name: "并发", type: "line", smooth: true, data: points.map((point) => point.activeConcurrency || 0) },
        { name: "TPS", type: "line", smooth: true, yAxisIndex: 1, data: points.map((point) => point.tps || 0) }
      ]
    };
  }
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["TPS"] },
    xAxis: { type: "category", data: x },
    yAxis: { type: "value", name: "TPS" },
    series: [{ name: "TPS", type: "line", smooth: true, data: points.map((point) => point.tps || 0) }]
  };
}
```

- [ ] **Step 4: Replace result tab top block with four-layer layout**

Inside the existing result view, keep existing tables but place them under:

```tsx
<div className="result-page">
  <section className="result-summary-band">
    <ResultMetricCard label="峰值并发" value={peakConcurrency || 0} status="info" />
    <ResultMetricCard label="TPS" value={actualTps.toFixed(2)} status="info" />
    <ResultMetricCard label="成功率" value={(successRate * 100).toFixed(2)} unit="%" status={successRate >= 0.99 ? "ok" : "warn"} />
    <ResultMetricCard label="P95" value={p95Ms || 0} unit="ms" status="info" />
    <ResultMetricCard label="P99" value={p99Ms || 0} unit="ms" status="info" />
    <ResultMetricCard label="错误数" value={fail || 0} status={fail > 0 ? "error" : "ok"} />
  </section>
  <section className="result-chart-grid">
    <ResultChartPanel title="吞吐量趋势" option={buildTrendOption(trendPoints, "throughput")} />
    <ResultChartPanel title="响应时长趋势" option={buildTrendOption(trendPoints, "latency")} />
    <ResultChartPanel title="并发量与吞吐量趋势" option={buildTrendOption(trendPoints, "concurrency_tps")} />
  </section>
  <section className="result-detail-band">
    {/* existing result tree/table stays here */}
  </section>
</div>
```

Compute the display metrics from parsed rows near the result render block:

```tsx
const overallRow = rows.find((row) => row.label === "overall" || row.key === "overall") || rows[0];
const actualTps = Number(overallRow?.tps || 0);
const successRate = Number(overallRow?.successRate || 0);
const p95Ms = Number(overallRow?.p95 || 0);
const p99Ms = Number(overallRow?.p99 || 0);
const fail = Number(overallRow?.fail || 0);
const peakConcurrency = Number(model.run.concurrency || 0);
const trendPoints = businessTrend.map((point) => ({
  elapsedSec: point.elapsedSec || 0,
  tps: point.rps || 0,
  p95Ms: point.p95Ms || 0,
  p99Ms: point.p99Ms || 0,
  activeConcurrency: peakConcurrency
}));
```

- [ ] **Step 5: Add CSS**

Add to `gui-modern/src/styles.css`:

```css
.result-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.result-summary-band {
  display: grid;
  grid-template-columns: repeat(6, minmax(120px, 1fr));
  gap: 12px;
}

.result-metric-card {
  border: 1px solid #d9d9d9;
  border-radius: 6px;
  padding: 10px 12px;
  background: #fff;
  min-width: 0;
}

.result-metric-label {
  font-size: 12px;
  color: #667085;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.result-metric-value {
  margin-top: 6px;
  font-size: 22px;
  font-weight: 650;
  line-height: 1.1;
  color: #101828;
}

.result-metric-unit {
  margin-left: 4px;
  font-size: 12px;
  color: #667085;
}

.result-metric-card-ok {
  border-color: #b7eb8f;
}

.result-metric-card-warn {
  border-color: #ffe58f;
}

.result-metric-card-error {
  border-color: #ffccc7;
}

.result-chart-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.result-chart-panel {
  border: 1px solid #d9d9d9;
  border-radius: 6px;
  background: #fff;
  padding: 12px;
  min-width: 0;
}

.result-chart-title {
  font-size: 13px;
  font-weight: 600;
  color: #344054;
  margin-bottom: 8px;
}

.result-detail-band {
  min-width: 0;
}

@media (max-width: 1100px) {
  .result-summary-band {
    grid-template-columns: repeat(3, minmax(120px, 1fr));
  }

  .result-chart-grid {
    grid-template-columns: 1fr;
  }
}
```

- [ ] **Step 6: Run frontend build**

Run from `gui-modern`:

```bash
rtk powershell -NoProfile -Command "npm run build"
```

Expected: build passes.

- [ ] **Step 7: Commit**

```bash
rtk git add gui-modern/src/AppShellJmxV5.tsx gui-modern/src/styles.css
rtk git commit -m "feat: add unified result layout foundation"
```

## Task 8: Add Telemetry Policy Guards to Job Polling

**Files:**
- Modify: `gui-modern/src/runJob.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [ ] **Step 1: Add log trim helper in `runJob.ts`**

Add:

```ts
import { DEFAULT_TELEMETRY_POLICY, type TelemetryPolicy } from "./loadModel";

export function trimPolledLogs(logs: string, policy: Partial<TelemetryPolicy> = {}): string {
  const effective = { ...DEFAULT_TELEMETRY_POLICY, ...policy };
  const text = String(logs || "");
  if (text.length <= effective.maxLogBytesPerPoll) return text;
  return text.slice(text.length - effective.maxLogBytesPerPoll);
}
```

- [ ] **Step 2: Use trim helper wherever Agent logs are appended**

In `AppShellJmxV5.tsx`, import:

```ts
import { trimPolledLogs } from "./runJob";
```

Replace direct high-volume log appends such as:

```ts
String(data.logs).split(/\r?\n/).slice(-8)
```

with:

```ts
trimPolledLogs(String(data.logs || "")).split(/\r?\n/).slice(-8)
```

For larger log panels, keep existing visible line limits but trim before splitting:

```ts
const visibleLogs = trimPolledLogs(String(status.logs || "")).split(/\r?\n/).filter(Boolean).slice(-240);
```

- [ ] **Step 3: Run frontend build**

Run from `gui-modern`:

```bash
rtk powershell -NoProfile -Command "npm run build"
```

Expected: build passes.

- [ ] **Step 4: Commit**

```bash
rtk git add gui-modern/src/runJob.ts gui-modern/src/AppShellJmxV5.tsx
rtk git commit -m "feat: limit agent log polling volume"
```

## Task 9: Full Verification

**Files:**
- No new source files. Verification only.

- [ ] **Step 1: Run Go tests**

Run:

```bash
rtk powershell -NoProfile -Command "go test ./cmd/quic-loader ./cmd/business-loader ./cmd/quic-remote-agent ./cmd/quic-agent-manager -count=1"
```

Expected: PASS for all listed packages.

- [ ] **Step 2: Run frontend build**

Run from `gui-modern`:

```bash
rtk powershell -NoProfile -Command "npm run build"
```

Expected: TypeScript build and Vite build pass.

- [ ] **Step 3: Inspect final git diff**

Run:

```bash
rtk git status --short
rtk git log --oneline -8
```

Expected: only intentional changes remain. User pre-existing unstaged changes must not be reverted.

- [ ] **Step 4: Final implementation note**

Document in the final response:

- successful-sample and all-timed-sample latency behavior
- histogram aggregation fallback behavior for legacy summaries
- result-page chart coverage
- telemetry log limits
- tests/builds run and any failures

