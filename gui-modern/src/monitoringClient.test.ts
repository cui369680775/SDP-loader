import { describe, expect, it } from "vitest";
import type { CategrafDeployment } from "./managerClient";
import { combineMonitoringSnapshots, constrainMonitoringSnapshot, formatCategrafDeploymentFailures, mergeCategrafDeployments, mergeMonitoringSnapshot, newlyTerminalCategrafDeployments, pendingCategrafDeployments, troubledCategrafDeployments } from "./monitoringClient";
import type { MonitoringSnapshot } from "./monitoringTypes";

function makeDeployment(overrides: Partial<CategrafDeployment> = {}): CategrafDeployment {
  return {
    id: "dep-1",
    monitor_run_id: "monitor-1",
    coordinator_agent_id: "agt-coord",
    target_agent_id: "agt-target",
    node_id: "243",
    cleanup_on_stop: false,
    status: "running",
    ...overrides
  };
}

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

  it("downsamples merged history to maxPointsPerSeries while preserving the full time span", () => {
    const previous = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:00Z", value: 1 }, { at: "2026-01-01T00:00:01Z", value: 2 }] }]
    });
    const incoming = makeSnapshot({
      series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:02Z", value: 3 }] }]
    });
    const merged = mergeMonitoringSnapshot(previous, incoming, 2);
    expect(merged.series[0].points.map((p) => p.value)).toEqual([1, 3]);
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

describe("combineMonitoringSnapshots", () => {
  it("unions disjoint per-Agent runs into one logical snapshot", () => {
    const first = makeSnapshot({
      monitor_run_id: "monitor-shared",
      nodes: [{ node_id: "10.19.174.104", source: "categraf", categraf_agent_id: "agt-104" }],
      coverage: { expected: 1, reporting: 1 },
      series: [{ node_id: "10.19.174.104", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:10Z", value: 10 }] }]
    });
    const second = makeSnapshot({
      monitor_run_id: "monitor-shared",
      nodes: [{ node_id: "10.19.214.27", source: "categraf", categraf_agent_id: "agt-214" }],
      coverage: { expected: 1, reporting: 1 },
      series: [{ node_id: "10.19.214.27", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-01-01T00:00:10Z", value: 20 }] }]
    });

    const combined = combineMonitoringSnapshots([first, second], "monitor-shared");

    expect(combined?.monitor_run_id).toBe("monitor-shared");
    expect(combined?.nodes.map((node) => node.node_id)).toEqual(["10.19.174.104", "10.19.214.27"]);
    expect(combined?.series.map((series) => series.node_id)).toEqual(["10.19.174.104", "10.19.214.27"]);
    expect(combined?.coverage).toEqual({ expected: 2, reporting: 2 });
    expect(combined?.state).toBe("collecting");
  });

  it("keeps the session active until every child run reaches a terminal state", () => {
    const completed = makeSnapshot({ state: "completed", coverage: { expected: 1, reporting: 1 } });
    const collecting = makeSnapshot({ state: "collecting", coverage: { expected: 1, reporting: 0 } });

    expect(combineMonitoringSnapshots([completed, collecting], "monitor-shared")?.state).toBe("collecting");
    expect(combineMonitoringSnapshots([completed, { ...collecting, state: "failed" }], "monitor-shared")?.state).toBe("partial");
    expect(combineMonitoringSnapshots([completed, { ...collecting, state: "completed" }], "monitor-shared")?.state).toBe("completed");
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

describe("pendingCategrafDeployments", () => {
  it("keeps only deployments that are still expected to report", () => {
    const deployments = [
      makeDeployment({ id: "dep-running", status: "running" }),
      makeDeployment({ id: "dep-awaiting", status: "awaiting_samples" }),
      makeDeployment({ id: "dep-stopped", status: "stopped" }),
      makeDeployment({ id: "dep-failed", status: "failed" }),
      makeDeployment({ id: "dep-unknown", status: "" })
    ];

    expect(pendingCategrafDeployments(deployments).map((item) => item.id)).toEqual(["dep-running", "dep-awaiting", "dep-unknown"]);
  });

  it("tolerates a missing list", () => {
    expect(pendingCategrafDeployments([])).toEqual([]);
  });
});

describe("mergeCategrafDeployments", () => {
  it("applies updates for queried ids and keeps deployments that were not queried", () => {
    const current = [
      makeDeployment({ id: "dep-1", status: "running" }),
      makeDeployment({ id: "dep-2", status: "stopped" }),
      makeDeployment({ id: "dep-3", status: "running" })
    ];
    const updates = [makeDeployment({ id: "dep-1", status: "failed", error: "boom" })];

    const merged = mergeCategrafDeployments(current, updates);

    expect(merged.map((item) => [item.id, item.status])).toEqual([["dep-1", "failed"], ["dep-2", "stopped"], ["dep-3", "running"]]);
    expect(merged[0].error).toBe("boom");
  });

  it("appends a deployment the caller did not know about yet", () => {
    const current = [makeDeployment({ id: "dep-1" })];
    const updates = [makeDeployment({ id: "dep-2", node_id: "244" })];

    const merged = mergeCategrafDeployments(current, updates);

    expect(merged.map((item) => item.id)).toEqual(["dep-1", "dep-2"]);
  });
});

describe("newlyTerminalCategrafDeployments", () => {
  it("reports a deployment that turned terminal during this poll", () => {
    const previous = [makeDeployment({ id: "dep-1", status: "running" }), makeDeployment({ id: "dep-2", status: "running" })];
    const latest = [makeDeployment({ id: "dep-1", status: "failed", error: "进程已退出" }), makeDeployment({ id: "dep-2", status: "running" })];

    expect(newlyTerminalCategrafDeployments(previous, latest).map((item) => item.id)).toEqual(["dep-1"]);
  });

  it("ignores a deployment that was already terminal before the poll", () => {
    const previous = [makeDeployment({ id: "dep-1", status: "stopped" }), makeDeployment({ id: "dep-2", status: "running" })];
    const latest = [makeDeployment({ id: "dep-1", status: "stopped" }), makeDeployment({ id: "dep-2", status: "stopped" })];

    expect(newlyTerminalCategrafDeployments(previous, latest).map((item) => item.id)).toEqual(["dep-2"]);
  });

  it("reports nothing when every deployment was already terminal", () => {
    const previous = [makeDeployment({ id: "dep-1", status: "stopped" })];
    const latest = [makeDeployment({ id: "dep-1", status: "stopped" })];

    expect(newlyTerminalCategrafDeployments(previous, latest)).toEqual([]);
  });
});

describe("troubledCategrafDeployments", () => {
  it("keeps terminal deployments that carry a reason and drops healthy ones", () => {
    const deployments = [
      makeDeployment({ id: "dep-1", status: "failed", error: "boom" }),
      makeDeployment({ id: "dep-2", status: "running", error: "boom" }),
      makeDeployment({ id: "dep-3", status: "stopped", log_tail: "connection refused" }),
      makeDeployment({ id: "dep-4", status: "stopped" })
    ];

    expect(troubledCategrafDeployments(deployments).map((item) => item.id)).toEqual(["dep-1", "dep-3"]);
  });
});

describe("formatCategrafDeploymentFailures", () => {
  it("labels each deployment with its node and prefers the recorded error", () => {
    const deployments = [
      makeDeployment({ id: "dep-1", node_id: "243", status: "failed", error: "Agent 上已无该采集任务" }),
      makeDeployment({ id: "dep-2", node_id: "", target_agent_id: "agt-target", status: "failed", error: "进程已退出" })
    ];

    expect(formatCategrafDeploymentFailures(deployments)).toBe("243: Agent 上已无该采集任务；agt-target: 进程已退出");
  });

  it("falls back to the last log line and truncates it", () => {
    const longLine = "x".repeat(300);
    const deployments = [makeDeployment({ id: "dep-1", node_id: "243", status: "stopped", log_tail: `first line\n${longLine}` })];

    expect(formatCategrafDeploymentFailures(deployments)).toBe(`243: ${longLine.slice(-200)}`);
  });

  it("falls back to a generic reason when the Agent reported nothing", () => {
    expect(formatCategrafDeploymentFailures([makeDeployment({ id: "dep-1", node_id: "243", status: "failed" })])).toBe("243: 进程已退出");
  });

  it("prefers the caller supplied friendly label over the raw node id", () => {
    const deployments = [makeDeployment({ id: "dep-1", node_id: "node-2", target_agent_id: "agt-243", status: "stopped", error: "采集进程已退出" })];

    expect(formatCategrafDeploymentFailures(deployments, (deployment) => (deployment.target_agent_id === "agt-243" ? "perftest-243" : ""))).toBe("perftest-243: 采集进程已退出");
  });

  it("keeps the raw label when the resolver returns nothing", () => {
    const deployments = [makeDeployment({ id: "dep-1", node_id: "node-2", status: "stopped", error: "boom" })];

    expect(formatCategrafDeploymentFailures(deployments, () => "")).toBe("node-2: boom");
  });
});
