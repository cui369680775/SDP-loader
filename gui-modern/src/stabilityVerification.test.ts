import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "./defaults_jmx";
import {
  STABILITY_GROUP,
  buildStabilityWorkloadPlan,
  groupBusinessSuccessRate,
  stabilityConfigFromPlan,
  stabilityGroupCards
} from "./stabilityVerification";

describe("stability verification template", () => {
  it("builds a fixed three-group 48 hour workload", () => {
    const plan = buildStabilityWorkloadPlan({
      runHours: 48,
      onlineUsers: 1000,
      activeUsers: 200,
      sessionUsers: 20,
      sessionIntervalSec: 2
    });
    expect(plan.id).toBe("stability-verification-v1");
    expect(plan.kind).toBe("custom");
    expect(plan.population.target_online_users).toBe(1220);
    expect(plan.population.hold_sec).toBe(48 * 3600);
    expect(plan.behaviors.map((item) => [item.id, item.flow_ref, item.mode])).toEqual([
      [STABILITY_GROUP.online, "real-online-idle", "continuous"],
      [STABILITY_GROUP.active, "real-online-business", "continuous"],
      [STABILITY_GROUP.session, "real-login-logout-cycle", "interval"]
    ]);
    expect(stabilityConfigFromPlan(plan)).toMatchObject({
      onlineUsers: 1000,
      activeUsers: 200,
      sessionUsers: 20,
      sessionIntervalSec: 2
    });
    expect(DEFAULT_MODEL.realBusiness.scenarios.some((scenario) => scenario.id === "real-login-logout-cycle")).toBe(true);
  });

  it("omits disabled groups without changing the fixed flows", () => {
    const plan = buildStabilityWorkloadPlan({ onlineUsers: 500, activeUsers: 0, sessionUsers: 0 });
    expect(plan.behaviors).toHaveLength(1);
    expect(plan.population.target_online_users).toBe(500);
  });

  it("normalizes runtime group summaries for cards", () => {
    const groups = stabilityGroupCards({
      groups: [{
        id: "real-business-active",
        name: "业务访问用户",
        desired_users: 200,
        online_peak: 198,
        action_metrics: [{ action: "business_access", success: 4, fail: 1 }],
        business: { total_requests: 100, successful_count: 99, failed_count: 1, p95_ms: 85 }
      }]
    });
    expect(groups).toHaveLength(1);
    expect(groups[0].desiredUsers).toBe(200);
    expect(groupBusinessSuccessRate(groups[0])).toBeCloseTo(0.99);
  });
});
