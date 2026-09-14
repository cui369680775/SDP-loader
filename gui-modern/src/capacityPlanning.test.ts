import { describe, expect, it } from "vitest";
import { calculateCapacityPlan, extractCapacityBaseline } from "./capacityPlanning";

describe("capacity planning calculation", () => {
  it("extracts baseline defaults gracefully when snapshot is empty", () => {
    const baseline = extractCapacityBaseline(1000, 200, null, 500);
    expect(baseline.testedOnlineUsers).toBe(1000);
    expect(baseline.testedActiveUsers).toBe(200);
    expect(baseline.businessRps).toBe(500);
    expect(baseline.valid).toBe(true);
  });

  it("calculates capacity recommendations for 10000 users across 2 nodes", () => {
    const baseline = extractCapacityBaseline(1000, 200, {
      source: "prometheus",
      state: "completed",
      coverage: { expected: 1, reporting: 1 },
      series: [
        { metric: "cpu_usage_pct", points: [{ at: "2026-01-01T00:00:00Z", value: 40 }] },
        { metric: "cpu_cores", points: [{ at: "2026-01-01T00:00:00Z", value: 8 }] },
        { metric: "memory_used_pct", points: [{ at: "2026-01-01T00:00:00Z", value: 35 }] },
        { metric: "network_tx_bps", points: [{ at: "2026-01-01T00:00:00Z", value: 20_000_000 }] },
        { metric: "network_rx_bps", points: [{ at: "2026-01-01T00:00:00Z", value: 20_000_000 }] }
      ]
    }, 1000);

    const plan = calculateCapacityPlan(baseline, {
      targetOnlineUsers: 10000,
      targetActiveRatioPct: 20,
      safetyMarginPct: 30,
      targetNodeCount: 2
    });

    expect(plan.targetActiveUsers).toBe(2000);
    expect(plan.perNodeCpuCores).toBeGreaterThanOrEqual(8);
    expect(plan.perNodeMemGb).toBeGreaterThanOrEqual(8);
    expect(plan.recommendedBandwidthMbps).toBeGreaterThan(0);
    expect(plan.kernelSysctlRecommendations.length).toBe(4);
    expect(Number(plan.kernelSysctlRecommendations.find((k) => k.param === "net.netfilter.nf_conntrack_max")?.value)).toBeGreaterThanOrEqual(40000);
  });
});
