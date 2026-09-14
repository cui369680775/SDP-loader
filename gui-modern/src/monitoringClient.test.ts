import { describe, expect, it } from "vitest";
import { constrainMonitoringSnapshot, mergeMonitoringSnapshot } from "./monitoringClient";
import type { MonitoringSnapshot } from "./monitoringTypes";

function makeSnapshot(overrides: Partial<MonitoringSnapshot> = {}): MonitoringSnapshot {
  return {
    monitor_run_id: "run-1",
    state: "collecting",
    source: "prometheus",
    interval_sec: 10,
    started_at: "2026-01-01T00:00:00Z",
    coverage: { expected: 1, reporting: 1 },
    nodes: [],
    series: [],
    gaps: [],
    alerts: [],
    ...overrides
  };
}

describe("mergeMonitoringSnapshot", () => {
  it("returns the incoming snapshot as-is when there is no previous snapshot", () => {
    const incoming = makeSnapshot({ series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:10Z", value: 10 }] }] });
    const merged = mergeMonitoringSnapshot(null, incoming);
    expect(merged).toBe(incoming);
  });

  it("returns the incoming snapshot as-is when it belongs to a different monitor run", () => {
    const previous = makeSnapshot({ monitor_run_id: "run-1", series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:10Z", value: 10 }] }] });
    const incoming = makeSnapshot({ monitor_run_id: "run-2", series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T01:00:00Z", value: 99 }] }] });
    const merged = mergeMonitoringSnapshot(previous, incoming);
    expect(merged).toBe(incoming);
  });

  it("folds new points into existing history for the same series instead of replacing it", () => {
    const previous = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 10 }, { at: "2026-01-01T00:00:10Z", value: 20 }] }]
    });
    const incoming = makeSnapshot({
      cursor: "1735689620000",
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:20Z", value: 30 }] }]
    });
    const merged = mergeMonitoringSnapshot(previous, incoming);
    expect(merged.series).toHaveLength(1);
    expect(merged.series[0].points.map((p) => p.value)).toEqual([10, 20, 30]);
  });

  it("does not duplicate a point that reappears in an incremental response", () => {
    const previous = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 10 }, { at: "2026-01-01T00:00:10Z", value: 20 }] }]
    });
    // Simulates an Agent that returns the boundary sample again because
    // `since` is inclusive-adjacent, or a retry after a dropped response.
    const incoming = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:10Z", value: 20 }, { at: "2026-01-01T00:00:20Z", value: 30 }] }]
    });
    const merged = mergeMonitoringSnapshot(previous, incoming);
    expect(merged.series[0].points.map((p) => p.at)).toEqual(["2026-01-01T00:00:00Z", "2026-01-01T00:00:10Z", "2026-01-01T00:00:20Z"]);
  });

  it("keeps a series untouched by the incremental response instead of dropping it", () => {
    const previous = makeSnapshot({
      series: [
        { node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 10 }] },
        { node_id: "app-02", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 50 }] }
      ]
    });
    // app-02 had nothing new this round -- a since-filtered poll omits it
    // entirely rather than returning an empty points array for it.
    const incoming = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:10Z", value: 20 }] }]
    });
    const merged = mergeMonitoringSnapshot(previous, incoming);
    const app02 = merged.series.find((s) => s.node_id === "app-02");
    expect(app02?.points.map((p) => p.value)).toEqual([50]);
  });

  it("introduces a brand-new series reported for the first time", () => {
    const previous = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 10 }] }]
    });
    const incoming = makeSnapshot({
      series: [{ node_id: "app-01", metric: "memory_used_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:10Z", value: 40 }] }]
    });
    const merged = mergeMonitoringSnapshot(previous, incoming);
    expect(merged.series.map((s) => s.metric).sort()).toEqual(["cpu_usage_pct", "memory_used_pct"]);
  });

  it("trims merged history to maxPointsPerSeries, keeping the newest points", () => {
    const previous = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 1 }, { at: "2026-01-01T00:00:01Z", value: 2 }] }]
    });
    const incoming = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:02Z", value: 3 }] }]
    });
    const merged = mergeMonitoringSnapshot(previous, incoming, 2);
    expect(merged.series[0].points.map((p) => p.value)).toEqual([2, 3]);
  });

  it("takes non-series fields (coverage, state, cursor) from the incoming snapshot", () => {
    const previous = makeSnapshot({ state: "collecting", coverage: { expected: 2, reporting: 1 } });
    const incoming = makeSnapshot({ state: "finalizing", coverage: { expected: 2, reporting: 2 }, cursor: "123" });
    const merged = mergeMonitoringSnapshot(previous, incoming);
    expect(merged.state).toBe("finalizing");
    expect(merged.coverage).toEqual({ expected: 2, reporting: 2 });
    expect(merged.cursor).toBe("123");
  });
});

describe("constrainMonitoringSnapshot", () => {
  it("keeps only the nodes selected for this workload and recalculates coverage", () => {
    const snapshot = makeSnapshot({
      coverage: { expected: 2, reporting: 2 },
      nodes: [{ node_id: "controller" }, { node_id: "tunnel" }],
      series: [
        { node_id: "controller", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 10 }] },
        { node_id: "tunnel", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 20 }] }
      ],
      gaps: [{ node_id: "controller", metric: "cpu_usage_pct", at: "2026-01-01T00:00:00Z", reason: "old" }],
      alerts: [{ node_id: "controller", metric: "cpu_usage_pct", threshold: 90, value: 95, at: "2026-01-01T00:00:00Z" }]
    });

    const constrained = constrainMonitoringSnapshot(snapshot, ["tunnel"]);

    expect(constrained.nodes.map((node) => node.node_id)).toEqual(["tunnel"]);
    expect(constrained.series.map((series) => series.node_id)).toEqual(["tunnel"]);
    expect(constrained.gaps).toEqual([]);
    expect(constrained.alerts).toEqual([]);
    expect(constrained.coverage).toEqual({ expected: 1, reporting: 1 });
  });
});
