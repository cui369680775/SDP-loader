import { describe, expect, it } from "vitest";
import {
  REAL_BUSINESS_GROUP,
  REAL_BUSINESS_TIME_UNITS,
  buildRealBusinessWorkloadPlan,
  normalizeRealBusinessRunConfig,
  realBusinessConfigFromPlan,
  realBusinessDraftSummary,
  realBusinessPlanDraft,
  realBusinessPlanFromDraft,
  realBusinessPresetSummary
} from "./realBusinessPresets";
import { validateWorkloadPlan, type WorkloadPlan } from "./workloadPlan";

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

describe("real business multi-select behavior groups", () => {
  const fixedBase = (): WorkloadPlan => buildRealBusinessWorkloadPlan({
    preset: "business",
    durationValue: 300,
    durationUnit: REAL_BUSINESS_TIME_UNITS.second,
    users: 100,
    rampUpSec: 30
  });

  it("derives the page draft from the plan instead of a second config copy", () => {
    const draft = realBusinessPlanDraft(fixedBase());
    expect(draft.groups.online).toEqual({ enabled: false, users: 50 });
    expect(draft.groups.business).toEqual({ enabled: true, users: 100 });
    expect(draft.groups.session).toEqual({ enabled: false, users: 20, reloginDelaySec: 2 });
    expect(draft.groups.loginBusiness).toEqual({ enabled: false, users: 20, cycleIntervalSec: 30 });
    expect(draft.durationValue).toBe(5);
    expect(draft.durationUnit.key).toBe("minute");
    expect(draft.rampUpSec).toBe(30);
    expect(draft.targetOnlineUsers).toBe(100);
    expect(draft.onlineOnlyUsers).toBe(0);
    expect(realBusinessDraftSummary(draft)).toContain("业务访问 100 人");
  });

  it("runs any combination of groups in parallel and sums their users into the online population", () => {
    const draft = realBusinessPlanDraft(fixedBase());
    const combined = realBusinessPlanFromDraft({
      ...draft,
      groups: {
        online: { enabled: true, users: 50 },
        business: { enabled: true, users: 150 },
        session: { enabled: true, users: 20, reloginDelaySec: 7 },
        loginBusiness: { enabled: false, users: 20, cycleIntervalSec: 30 }
      }
    }, fixedBase());
    expect(() => validateWorkloadPlan(combined)).not.toThrow();
    expect(combined.kind).toBe("custom");
    expect(combined.population).toEqual({ target_online_users: 220, ramp_up_sec: 30, hold_sec: 300 });
    expect(combined.behaviors).toEqual([
      { id: REAL_BUSINESS_GROUP.online, name: "在线保持用户", active_users: 50, flow_ref: "real-online-idle", mode: "continuous" },
      { id: REAL_BUSINESS_GROUP.business, name: "业务访问用户", active_users: 150, flow_ref: "real-online-business", mode: "continuous" },
      { id: REAL_BUSINESS_GROUP.session, name: "登录等待后登出用户", active_users: 20, flow_ref: "real-login-logout-cycle", mode: "interval", interval_sec: 7 }
    ]);
    const roundTrip = realBusinessPlanDraft(combined);
    expect(roundTrip.groups.online).toEqual({ enabled: true, users: 50 });
    expect(roundTrip.groups.business).toEqual({ enabled: true, users: 150 });
    expect(roundTrip.groups.session).toEqual({ enabled: true, users: 20, reloginDelaySec: 7 });
    expect(roundTrip.groups.loginBusiness).toEqual({ enabled: false, users: 20, cycleIntervalSec: 30 });
    expect(roundTrip.onlineOnlyUsers).toBe(0);
  });

  it("shows the migrated legacy default behaviour as the 访问后退出 group instead of an unknown custom behaviour", () => {
    const migrated: WorkloadPlan = {
      schema_version: "sdp-workload/v1",
      id: "migrated-legacy-workload",
      name: "迁移的旧版 SDP 场景",
      kind: "active",
      inputs: { user_data_ref: "legacy://project-user-data" },
      population: { target_online_users: 100, ramp_up_sec: 60, hold_sec: 300 },
      behaviors: [{ id: "migrated-active-users", name: "旧版业务访问", active_users: 100, flow_ref: "real-login-business-logout", mode: "interval", interval_sec: 20 }],
      agent_policy: { allocation: "auto" },
      acceptance_policy: { min_online_ratio: 0.01, min_stable_sec: 1, max_error_rate: 1 }
    };
    const draft = realBusinessPlanDraft(migrated);
    expect(draft.customBehaviorCount).toBe(0);
    expect(draft.groups.loginBusiness).toEqual({ enabled: true, users: 100, cycleIntervalSec: 20 });
    expect(draft.groups.online.enabled).toBe(false);
    expect(realBusinessDraftSummary(draft)).toContain("访问后退出 100 人（循环间隔 20 秒）");
    const next = realBusinessPlanFromDraft({ ...draft, groups: { ...draft.groups, online: { enabled: true, users: 50 } } }, migrated);
    expect(next.behaviors).toEqual([
      { id: REAL_BUSINESS_GROUP.online, name: "在线保持用户", active_users: 50, flow_ref: "real-online-idle", mode: "continuous" },
      { id: REAL_BUSINESS_GROUP.loginBusiness, name: "访问后退出用户", active_users: 100, flow_ref: "real-login-business-logout", mode: "interval", interval_sec: 20 }
    ]);
    expect(next.population.target_online_users).toBe(150);
    expect(() => validateWorkloadPlan(next)).not.toThrow();
  });

  it("keeps acceptance policy, ramp and stage data intact when the panel edits a group", () => {
    const tuned: WorkloadPlan = {
      ...fixedBase(),
      acceptance_policy: { min_online_ratio: 0.95, min_stable_sec: 120, max_error_rate: 0.01 }
    };
    const draft = realBusinessPlanDraft(tuned);
    const next = realBusinessPlanFromDraft({
      ...draft,
      groups: { ...draft.groups, session: { enabled: true, users: 20, reloginDelaySec: 3 } }
    }, tuned);
    expect(next.acceptance_policy).toEqual({ min_online_ratio: 0.95, min_stable_sec: 120, max_error_rate: 0.01 });
    expect(next.population.hold_sec).toBe(300);
    expect(next.population.ramp_up_sec).toBe(30);

    const shorter = realBusinessPlanFromDraft({ ...draft, durationValue: 30, durationUnit: REAL_BUSINESS_TIME_UNITS.second }, tuned);
    expect(shorter.population.hold_sec).toBe(30);
    expect(shorter.population.ramp_up_sec).toBe(30);
    expect(shorter.acceptance_policy.min_stable_sec).toBe(30);
    expect(() => validateWorkloadPlan(shorter)).not.toThrow();
  });

  it("keeps staircase peaks from the load curve and only allocates within the remaining capacity", () => {
    const staircase: WorkloadPlan = {
      ...buildRealBusinessWorkloadPlan({ preset: "business-combo", users: 100, onlineUsers: 50, durationValue: 300 }),
      population: {
        target_online_users: 200,
        ramp_up_sec: 0,
        hold_sec: 300,
        stages: [{ id: "stage-1", name: "阶段 1", target_online_users: 200, transition_sec: 30, hold_sec: 300 }]
      }
    };
    const draft = realBusinessPlanDraft(staircase);
    expect(draft.staircase).toBe(true);
    expect(draft.groups.online).toEqual({ enabled: true, users: 50 });
    expect(draft.groups.business).toEqual({ enabled: true, users: 50 });
    expect(draft.onlineOnlyUsers).toBe(100);

    const withSession = realBusinessPlanFromDraft({
      ...draft,
      groups: { ...draft.groups, session: { enabled: true, users: 20, reloginDelaySec: 2 } }
    }, staircase);
    expect(withSession.population.stages).toEqual(staircase.population.stages);
    expect(withSession.behaviors.map((behavior) => behavior.active_users)).toEqual([50, 50, 20]);
    expect(() => validateWorkloadPlan(withSession)).not.toThrow();

    // 页面把单组用户数钳制在「本组 + 空闲用户」以内，不会挤掉其他已开启的行为
    const afterSession = realBusinessPlanDraft(withSession);
    expect(afterSession.onlineOnlyUsers).toBe(80);
    const businessMax = afterSession.groups.business.users + afterSession.onlineOnlyUsers;
    expect(businessMax).toBe(130);
    const rebalanced = realBusinessPlanFromDraft({
      ...afterSession,
      groups: { ...afterSession.groups, business: { enabled: true, users: businessMax } }
    }, withSession);
    expect(rebalanced.behaviors.map((behavior) => behavior.active_users)).toEqual([50, 130, 20]);
    expect(rebalanced.population.target_online_users).toBe(200);
    expect(() => validateWorkloadPlan(rebalanced)).not.toThrow();
    expect(realBusinessPlanDraft(rebalanced).onlineOnlyUsers).toBe(0);
  });

  it("preserves behaviors that are not one of the preset groups", () => {
    const custom: WorkloadPlan = {
      ...fixedBase(),
      kind: "custom",
      population: { target_online_users: 130, ramp_up_sec: 0, hold_sec: 300 },
      behaviors: [
        { id: "custom-1", name: "自定义行为", active_users: 30, flow_ref: "custom-flow", mode: "interval", interval_sec: 10 },
        { id: REAL_BUSINESS_GROUP.business, name: "业务访问用户", active_users: 100, flow_ref: "real-online-business", mode: "continuous" }
      ]
    };
    const draft = realBusinessPlanDraft(custom);
    expect(draft.customBehaviorCount).toBe(1);
    expect(draft.groups.business.users).toBe(100);
    const next = realBusinessPlanFromDraft({ ...draft, groups: { ...draft.groups, online: { enabled: true, users: 10 } } }, custom);
    expect(next.behaviors.map((behavior) => behavior.id)).toEqual([REAL_BUSINESS_GROUP.online, REAL_BUSINESS_GROUP.business, "custom-1"]);
    expect(next.population.target_online_users).toBe(140);
    expect(() => validateWorkloadPlan(next)).not.toThrow();
  });
});
