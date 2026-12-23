import { describe, expect, it } from "vitest";
import {
  REAL_BUSINESS_GROUP,
  REAL_BUSINESS_TIME_UNITS,
  buildRealBusinessWorkloadPlan,
  normalizeRealBusinessRunConfig,
  realBusinessConfigFromPlan,
  realBusinessPresetSummary
} from "./realBusinessPresets";
import { validateWorkloadPlan } from "./workloadPlan";

describe("real business presets", () => {
  it("builds a business preset with custom duration and business parameters", () => {
    const plan = buildRealBusinessWorkloadPlan({
      preset: "business",
      durationValue: 2,
      durationUnit: REAL_BUSINESS_TIME_UNITS.hour,
      users: 80,
      businessUrl: "http://10.144.241.68/custom/index.html",
      businessHost: "app.example.test",
      businessIntervalSec: 20,
      rampUpSec: 30,
      requestTimeoutSec: 12
    });
    expect(plan.population.hold_sec).toBe(7200);
    expect(plan.population.target_online_users).toBe(80);
    expect(plan.acceptance_policy).toEqual({ min_online_ratio: 0.01, min_stable_sec: 1, max_error_rate: 1 });
    expect(() => validateWorkloadPlan(plan)).not.toThrow();
    expect(plan.behaviors).toEqual([
      {
        id: REAL_BUSINESS_GROUP.business,
        name: "业务访问用户",
        active_users: 80,
        flow_ref: "real-online-business",
        mode: "continuous"
      }
    ]);
    expect(realBusinessConfigFromPlan(plan)).toMatchObject({
      preset: "business",
      users: 80,
      durationValue: 7200,
      durationUnit: { key: "second" }
    });
    expect(realBusinessPresetSummary(normalizeRealBusinessRunConfig({
      preset: "business",
      durationValue: 2,
      durationUnit: REAL_BUSINESS_TIME_UNITS.hour,
      businessUrl: "http://10.144.241.68/custom/index.html",
      users: 80
    }))).toContain("http://10.144.241.68/custom/index.html");
  });

  it("supports custom session timers and combination populations", () => {
    const session = buildRealBusinessWorkloadPlan({
      preset: "session-cycle",
      durationValue: 5,
      durationUnit: REAL_BUSINESS_TIME_UNITS.minute,
      users: 20,
      logoutDelaySec: 8,
      reloginDelaySec: 3
    });
    expect(session.population.hold_sec).toBe(300);
    expect(session.behaviors[0]).toMatchObject({
      flow_ref: "real-login-logout-cycle",
      active_users: 20,
      mode: "interval",
      interval_sec: 3
    });

    const combo = buildRealBusinessWorkloadPlan({
      preset: "business-combo",
      users: 200,
      onlineUsers: 50,
      durationValue: 1,
      durationUnit: REAL_BUSINESS_TIME_UNITS.minute
    });
    expect(combo.population.target_online_users).toBe(200);
    expect(combo.behaviors.map((behavior) => behavior.active_users)).toEqual([50, 150]);
  });
});
