import { describe, expect, it } from "vitest";
import onlinePlan from "../../testdata/workload/online-users-v1.json";
import activePlan from "../../testdata/workload/active-users-v1.json";
import customPlan from "../../testdata/workload/custom-flow-v1.json";
import legacyConfig from "../../testdata/workload/legacy-config-v1.json";
import runtimeActive from "../../testdata/workload/runtime-active-v1.json";
import { ONLINE_IDLE_FLOW_REF, compileWorkloadPlan, constrainWorkloadAcceptance, migrateLegacyWorkloadPlan, shardWorkloadPlan, validateWorkloadPlan, workloadNeedsActiveBusinessCapacity } from "./workloadPlan";
import { buildRealBusinessWorkloadPlan } from "./realBusinessPresets";

describe("constrainWorkloadAcceptance", () => {
  it("clamps the minimum stable duration when the hold duration is shortened", () => {
    const plan = structuredClone(activePlan);
    plan.population.hold_sec = 8;
    plan.acceptance_policy.min_stable_sec = 300;
    const constrained = constrainWorkloadAcceptance(plan);

    expect(constrained.acceptance_policy.min_stable_sec).toBe(8);
    expect(() => validateWorkloadPlan(constrained)).not.toThrow();
  });
});

describe("validateWorkloadPlan", () => {
  it.each([
    [onlinePlan, "online", 0],
    [activePlan, "active", 1],
    [customPlan, "custom", 2]
  ])("accepts the shared contract fixtures", (fixture, kind, behaviorCount) => {
    const plan = validateWorkloadPlan(fixture);
    expect(plan.kind).toBe(kind);
    expect(plan.population.target_online_users).toBe(1000);
    expect(plan.behaviors).toHaveLength(behaviorCount);
  });

  it("rejects active users outside the online population", () => {
    const invalid = structuredClone(activePlan);
    invalid.behaviors[0].active_users = 1001;
    expect(() => validateWorkloadPlan(invalid)).toThrow(/outside the online population/);
  });

  it("rejects aggregate behavior populations above the online population", () => {
    const invalid = structuredClone(customPlan);
    invalid.behaviors[0].active_ratio = 0.99;
    expect(() => validateWorkloadPlan(invalid)).toThrow(/exceed target_online_users/);
  });

  it("compiles the same active RuntimePlan as the Go golden fixture", () => {
    expect(compileWorkloadPlan(activePlan)).toEqual(runtimeActive);
  });

  it("migrates the frozen legacy configuration without losing population semantics", () => {
    const migrated = migrateLegacyWorkloadPlan(legacyConfig);
    expect(migrated.plan).toMatchObject({
      kind: "active",
      population: { target_online_users: 100, ramp_up_sec: 60, hold_sec: 300 },
      behaviors: [{ active_users: 50, mode: "interval", interval_sec: 30, flow_ref: "real-online-business" }]
    });
    expect(migrated.warnings).toHaveLength(2);
  });

  it("shards active users proportionally with the online population", () => {
    const shard = shardWorkloadPlan(activePlan, { target_online_users: 500, ramp_up_sec: 60, hold_sec: 600 });
    expect(shard).toMatchObject({
      kind: "active",
      population: { target_online_users: 500 },
      behaviors: [{ active_users: 100 }]
    });
  });
});

describe("workloadNeedsActiveBusinessCapacity", () => {
  it("treats only keep-online plans as online capacity", () => {
    expect(workloadNeedsActiveBusinessCapacity(onlinePlan)).toBe(false);
    expect(workloadNeedsActiveBusinessCapacity(buildRealBusinessWorkloadPlan({ preset: "online", users: 500 }))).toBe(false);
    expect(ONLINE_IDLE_FLOW_REF).toBe("real-online-idle");
  });

  it("uses active-business capacity for any business behavior, custom flow or missing plan", () => {
    expect(workloadNeedsActiveBusinessCapacity(activePlan)).toBe(true);
    expect(workloadNeedsActiveBusinessCapacity(customPlan)).toBe(true);
    expect(workloadNeedsActiveBusinessCapacity(buildRealBusinessWorkloadPlan({ preset: "business", users: 50 }))).toBe(true);
    expect(workloadNeedsActiveBusinessCapacity(buildRealBusinessWorkloadPlan({ preset: "session-cycle", users: 50 }))).toBe(true);
    expect(workloadNeedsActiveBusinessCapacity(buildRealBusinessWorkloadPlan({ preset: "business-combo", users: 50, onlineUsers: 20 }))).toBe(true);
    expect(workloadNeedsActiveBusinessCapacity(buildRealBusinessWorkloadPlan({ preset: "business-combo", users: 20, onlineUsers: 20 }))).toBe(false);
    expect(workloadNeedsActiveBusinessCapacity(undefined)).toBe(true);
    expect(workloadNeedsActiveBusinessCapacity({ kind: "custom", behaviors: [] })).toBe(true);
  });
});