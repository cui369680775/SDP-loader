import { describe, it, expect } from "vitest";
import { extractCapacityBaseline, calculateCapacityPlan } from "./capacityPlanning";
import { diagnoseSystemBottlenecks } from "./kernelDiagnostics";
import { evaluateHuntingStep, type HuntingStepResult, type HuntingGuardrails } from "./autoHunting";
import type { MonitoringSnapshot } from "./monitoringTypes";

describe("Real Integrated Functional Verification Suite", () => {
  it("Scenario 1: Capacity planning extracts baseline and calculates scaled hardware recommendations", () => {
    const fakeSnapshot: MonitoringSnapshot = {
      series: [
        { metric: "cpu_usage_pct", points: [{ timestamp: 1, value: 35 }, { timestamp: 2, value: 45 }] },
        { metric: "cpu_cores", points: [{ timestamp: 1, value: 8 }] },
        { metric: "memory_used_pct", points: [{ timestamp: 1, value: 40 }] },
        { metric: "network_tx_bps", points: [{ timestamp: 1, value: 15 * 1024 * 1024 }] },
        { metric: "network_rx_bps", points: [{ timestamp: 1, value: 12 * 1024 * 1024 }] },
      ],
      nodes: [],
    };

    const baseline = extractCapacityBaseline(1000, 200, fakeSnapshot, 500);
    expect(baseline.valid).toBe(true);
    expect(baseline.avgCpuUsagePct).toBe(40);
    expect(baseline.cpuCores).toBe(8);

    const plan = calculateCapacityPlan(baseline, {
      targetOnlineUsers: 10000,
      targetActiveRatioPct: 20,
      safetyMarginPct: 30,
      targetNodeCount: 2,
    });

    expect(plan.targetActiveUsers).toBe(2000);
    expect(plan.perNodeCpuCores).toBeGreaterThanOrEqual(8);
    expect(plan.perNodeMemGb).toBeGreaterThanOrEqual(16);
    expect(plan.recommendedBandwidthMbps).toBeGreaterThan(0);
    expect(plan.kernelSysctlRecommendations.length).toBeGreaterThan(0);
    expect(plan.kernelSysctlRecommendations.some(s => s.param === "net.netfilter.nf_conntrack_max")).toBe(true);
  });

  it("Scenario 2: Kernel diagnostics accurately flags softirq imbalance, conntrack and udp buffer drop", () => {
    const unhealthySnapshot: MonitoringSnapshot = {
      series: [
        { metric: "cpu_softirq_pct", points: [{ timestamp: 1, value: 92 }] },
        { metric: "netfilter_conntrack_count", points: [{ timestamp: 1, value: 95000 }] },
        { metric: "netfilter_conntrack_max", points: [{ timestamp: 1, value: 100000 }] },
        { metric: "net_snmp_udp_rcvbuferrors", points: [{ timestamp: 1, value: 10 }, { timestamp: 2, value: 130 }] },
      ],
      nodes: [],
    };

    const issues = diagnoseSystemBottlenecks({
      snapshot: unhealthySnapshot,
      errorRate: 0.05,
      p95LatencyMs: 1200,
    });

    expect(issues.length).toBeGreaterThanOrEqual(3);
    const categories = issues.map(i => i.category);
    expect(categories).toContain("cpu_softirq");
    expect(categories).toContain("conntrack");
    expect(categories).toContain("udp_buffer");

    const criticalIssues = issues.filter(i => i.severity === "critical");
    expect(criticalIssues.length).toBeGreaterThanOrEqual(2);
    expect(criticalIssues[0].kernelParamFix).toBeTruthy();
  });

  it("Scenario 3: Auto-hunting adaptive control scales up under healthy load and trips fuse on threshold violations", () => {
    const guardrails: HuntingGuardrails = {
      maxErrorRate: 0.02,
      maxP95LatencyMs: 600,
      maxCpuUsagePercent: 80,
      maxMemoryUsagePercent: 85,
    };

    const healthyStep: HuntingStepResult = {
      concurrency: 500,
      errorRate: 0.001,
      p95LatencyMs: 150,
      cpuUsagePercent: 45,
      memoryUsagePercent: 40,
    };

    // Step 1: Good health -> should step up
    const decision1 = evaluateHuntingStep(healthyStep, guardrails, 250, 50, 250);
    expect(decision1.action).toBe("step_up");
    expect(decision1.isSafe).toBe(true);
    expect(decision1.nextConcurrency).toBe(750);
    expect(decision1.safeCapacityLimit).toBe(500);

    // Step 2: Severe degradation at min step size -> should trip cliff
    const severeDegradedStep: HuntingStepResult = {
      concurrency: 750,
      errorRate: 0.08,
      p95LatencyMs: 950,
      cpuUsagePercent: 88,
      memoryUsagePercent: 80,
    };

    const decision2 = evaluateHuntingStep(severeDegradedStep, guardrails, 50, 50, 500);
    expect(decision2.action).toBe("trip_cliff");
    expect(decision2.isSafe).toBe(false);
    expect(decision2.safeCapacityLimit).toBe(500);
    expect(decision2.violatedReasons.some(r => r.includes("错误率"))).toBe(true);
    expect(decision2.violatedReasons.some(r => r.includes("CPU"))).toBe(true);
  });
});
