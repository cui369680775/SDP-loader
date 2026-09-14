import { describe, it, expect } from "vitest";
import { diagnoseSystemBottlenecks } from "./kernelDiagnostics";
import type { MonitoringSnapshot } from "./monitoringTypes";

describe("diagnoseSystemBottlenecks", () => {
  it("detects softirq bottleneck when softirq is high while overall cpu is moderate", () => {
    const snapshot: MonitoringSnapshot = {
      monitor_run_id: "test-run",
      state: "running",
      source: "prometheus",
      interval_sec: 10,
      started_at: "2026-09-07T10:00:00Z",
      coverage: { expected: 1, reporting: 1 },
      nodes: [{ id: "gw-node-1", name: "gw-1", role: "target", ip: "10.0.0.1" }],
      alerts: [],
      gaps: [],
      series: [
        {
          node_id: "gw-node-1",
          metric: "cpu_softirq_pct",
          unit: "percent",
          points: [{ at: "2026-09-07T10:00:10Z", value: 82.5 }]
        },
        {
          node_id: "gw-node-1",
          metric: "cpu_used_pct",
          unit: "percent",
          points: [{ at: "2026-09-07T10:00:10Z", value: 35.0 }]
        }
      ]
    };

    const diagnoses = diagnoseSystemBottlenecks({
      snapshot,
      errorRate: 0.05,
      p95LatencyMs: 350
    });

    expect(diagnoses.length).toBe(1);
    expect(diagnoses[0].category).toBe("cpu_softirq");
    expect(diagnoses[0].severity).toBe("critical");
    expect(diagnoses[0].recommendation).toContain("多队列");
  });

  it("detects conntrack near-full bottleneck", () => {
    const snapshot: MonitoringSnapshot = {
      monitor_run_id: "test-run",
      state: "running",
      source: "prometheus",
      interval_sec: 10,
      started_at: "2026-09-07T10:00:00Z",
      coverage: { expected: 1, reporting: 1 },
      nodes: [{ id: "gw-node-2", name: "gw-2", role: "target", ip: "10.0.0.2" }],
      alerts: [],
      gaps: [],
      series: [
        {
          node_id: "gw-node-2",
          metric: "netfilter_conntrack_count",
          unit: "count",
          points: [{ at: "2026-09-07T10:00:10Z", value: 250000 }]
        },
        {
          node_id: "gw-node-2",
          metric: "netfilter_conntrack_max",
          unit: "count",
          points: [{ at: "2026-09-07T10:00:10Z", value: 262144 }]
        }
      ]
    };

    const diagnoses = diagnoseSystemBottlenecks({
      snapshot
    });

    expect(diagnoses.length).toBe(1);
    expect(diagnoses[0].category).toBe("conntrack");
    expect(diagnoses[0].severity).toBe("critical");
    expect(diagnoses[0].kernelParamFix).toContain("nf_conntrack_max");
  });
});
