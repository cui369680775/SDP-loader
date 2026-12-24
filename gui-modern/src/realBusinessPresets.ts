import { WORKLOAD_SCHEMA_V1, constrainWorkloadAcceptance, type WorkloadBehavior, type WorkloadPlan } from "./workloadPlan";

export type RealBusinessPreset = "online" | "business" | "session-cycle" | "business-combo";
export type RealBusinessTimeUnitKey = "second" | "minute" | "hour";
export type RealBusinessCacheMode = "cold" | "warm" | "origin";

export type RealBusinessTimeUnit = {
  key: RealBusinessTimeUnitKey;
  label: string;
  multiplier: number;
};

export type RealBusinessRunConfig = {
  preset: RealBusinessPreset;
  durationValue: number;
  durationUnit: RealBusinessTimeUnit;
  users: number;
  onlineUsers: number;
  businessUrl: string;
  businessHost: string;
  businessIntervalSec: number;
  rampUpSec: number;
  requestTimeoutSec: number;
  logoutDelaySec: number;
  reloginDelaySec: number;
  cacheMode: RealBusinessCacheMode;
};

export const REAL_BUSINESS_TIME_UNITS: Record<RealBusinessTimeUnitKey, RealBusinessTimeUnit> = {
  second: { key: "second", label: "秒", multiplier: 1 },
  minute: { key: "minute", label: "分钟", multiplier: 60 },
  hour: { key: "hour", label: "小时", multiplier: 3600 }
};

export const REAL_BUSINESS_GROUP = {
  online: "real-business-online",
  business: "real-business-active",
  session: "real-business-session",
  loginBusiness: "real-business-login-business"
} as const;

export function defaultRealBusinessConfig(): RealBusinessRunConfig {
  return {
    preset: "business",
    durationValue: 300,
    durationUnit: REAL_BUSINESS_TIME_UNITS.second,
    users: 100,
    onlineUsers: 50,
    businessUrl: "http://10.144.241.68/index.html",
    businessHost: "",
    businessIntervalSec: 15,
    rampUpSec: 60,
    requestTimeoutSec: 10,
    logoutDelaySec: 5,
    reloginDelaySec: 2,
    cacheMode: "cold"
  };
}

function positiveInteger(value: unknown, fallback: number, minimum = 1): number {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number >= minimum ? number : fallback;
}

function normalizeUnit(value: unknown): RealBusinessTimeUnit {
  const candidate = value as Partial<RealBusinessTimeUnit> | undefined;
  const key = candidate?.key && candidate.key in REAL_BUSINESS_TIME_UNITS ? candidate.key : "second";
  return REAL_BUSINESS_TIME_UNITS[key];
}

export function normalizeRealBusinessRunConfig(input: Partial<RealBusinessRunConfig>): RealBusinessRunConfig {
  const fallback = defaultRealBusinessConfig();
  return {
    preset: ["online", "business", "session-cycle", "business-combo"].includes(String(input.preset)) ? input.preset as RealBusinessPreset : fallback.preset,
    durationValue: positiveInteger(input.durationValue, fallback.durationValue),
    durationUnit: normalizeUnit(input.durationUnit),
    users: positiveInteger(input.users, fallback.users),
    onlineUsers: positiveInteger(input.onlineUsers, fallback.onlineUsers, 0),
    businessUrl: String(input.businessUrl ?? fallback.businessUrl).trim() || fallback.businessUrl,
    businessHost: String(input.businessHost ?? fallback.businessHost).trim(),
    businessIntervalSec: positiveInteger(input.businessIntervalSec, fallback.businessIntervalSec),
    rampUpSec: positiveInteger(input.rampUpSec, fallback.rampUpSec, 0),
    requestTimeoutSec: positiveInteger(input.requestTimeoutSec, fallback.requestTimeoutSec),
    logoutDelaySec: positiveInteger(input.logoutDelaySec, fallback.logoutDelaySec, 0),
    reloginDelaySec: positiveInteger(input.reloginDelaySec, fallback.reloginDelaySec),
    cacheMode: ["cold", "warm", "origin"].includes(String(input.cacheMode)) ? input.cacheMode as RealBusinessCacheMode : fallback.cacheMode
  };
}

export function realBusinessDurationSec(config: RealBusinessRunConfig): number {
  return Math.max(1, Math.round(config.durationValue * config.durationUnit.multiplier));
}

export function buildRealBusinessWorkloadPlan(raw: Partial<RealBusinessRunConfig>): WorkloadPlan {
  const config = normalizeRealBusinessRunConfig(raw);
  const holdSec = realBusinessDurationSec(config);
  const behaviors: WorkloadPlan["behaviors"] = [];
  if (config.preset === "online") {
    behaviors.push({ id: REAL_BUSINESS_GROUP.online, name: "在线保持用户", active_users: config.users, flow_ref: "real-online-idle", mode: "continuous" });
  } else if (config.preset === "session-cycle") {
    behaviors.push({
      id: REAL_BUSINESS_GROUP.session,
      name: "登录等待后登出用户",
      active_users: config.users,
      flow_ref: "real-login-logout-cycle",
      mode: "interval",
      interval_sec: config.reloginDelaySec
    });
  } else if (config.preset === "business") {
    behaviors.push({ id: REAL_BUSINESS_GROUP.business, name: "业务访问用户", active_users: config.users, flow_ref: "real-online-business", mode: "continuous" });
  } else {
    const online = Math.min(config.users, config.onlineUsers);
    const active = Math.max(0, config.users - online);
    if (online > 0) behaviors.push({ id: REAL_BUSINESS_GROUP.online, name: "在线保持用户", active_users: online, flow_ref: "real-online-idle", mode: "continuous" });
    if (active > 0) behaviors.push({ id: REAL_BUSINESS_GROUP.business, name: "业务访问用户", active_users: active, flow_ref: "real-online-business", mode: "continuous" });
    if (!behaviors.length) behaviors.push({ id: REAL_BUSINESS_GROUP.business, name: "业务访问用户", active_users: config.users, flow_ref: "real-online-business", mode: "continuous" });
  }
  const total = behaviors.reduce((sum, behavior) => sum + Number(behavior.active_users || 0), 0);
  return {
    schema_version: WORKLOAD_SCHEMA_V1,
    id: "real-business-preset",
    name: "真实业务场景",
    kind: "custom",
    inputs: { user_data_ref: "users.csv" },
    population: {
      target_online_users: behaviors.reduce((sum, behavior) => sum + Number(behavior.active_users || 0), 0),
      ramp_up_sec: Math.min(config.rampUpSec, holdSec),
      hold_sec: holdSec
    },
    behaviors,
    agent_policy: { allocation: "auto" },
    acceptance_policy: {
      min_online_ratio: 0.01,
      min_stable_sec: 1,
      max_error_rate: 1
    }
  };
}

export function realBusinessConfigFromPlan(plan: WorkloadPlan | undefined): RealBusinessRunConfig {
  if (!plan || !plan.behaviors.length) return defaultRealBusinessConfig();
  const flowOffset = plan.behaviors.findIndex((behavior) => behavior.flow_ref === "real-online-business" || behavior.flow_ref === "real-online-idle");
  const preset: RealBusinessPreset = plan.behaviors.some((behavior) => behavior.flow_ref === "real-login-logout-cycle")
    ? "session-cycle"
    : plan.behaviors.some((behavior) => behavior.flow_ref === "real-online-idle") && plan.behaviors.some((behavior) => behavior.flow_ref === "real-online-business")
      ? "business-combo"
      : plan.behaviors.some((behavior) => behavior.flow_ref === "real-online-business")
        ? "business"
        : "online";
  const byFlow = (flow: string) => plan.behaviors.find((behavior) => behavior.flow_ref === flow);
  return normalizeRealBusinessRunConfig({
    preset,
    durationValue: plan.population.hold_sec,
    durationUnit: REAL_BUSINESS_TIME_UNITS.second,
    users: preset === "business-combo" ? plan.population.target_online_users : byFlow("real-online-business")?.active_users || byFlow("real-online-idle")?.active_users || byFlow("real-login-logout-cycle")?.active_users || plan.population.target_online_users,
    onlineUsers: byFlow("real-online-idle")?.active_users || 0,
    businessIntervalSec: byFlow("real-online-business")?.interval_sec || 15,
    reloginDelaySec: byFlow("real-login-logout-cycle")?.interval_sec || 2
  });
}

export function realBusinessPresetSummary(config: RealBusinessRunConfig): string {
  const duration = `${config.durationValue} ${config.durationUnit.label}`;
  switch (config.preset) {
    case "online": return `${config.users} 个用户在线保持 ${duration}`;
    case "session-cycle": return `${config.users} 个用户登录后保持 ${config.logoutDelaySec} 秒、登出、等待 ${config.reloginDelaySec} 秒重登，持续 ${duration}`;
    case "business-combo": return `${config.onlineUsers} 个在线用户和 ${Math.max(0, config.users - config.onlineUsers)} 个业务用户并行 ${duration}`;
    case "business":
    default: return `${config.users} 个用户通过隧道访问 ${config.businessUrl}，持续 ${duration}`;
  }
}

export function realBusinessGroupResult(summary: Record<string, any> | undefined, id: string): Record<string, any> | undefined {
  const groups = Array.isArray(summary?.groups) ? summary.groups : [];
  return groups.find((group: any) => String(group.id || "") === id);
}

// ---------------------------------------------------------------------------
// 多选行为组：真实业务场景页面的主模型
//
// 旧版把 4 个「固定预设」做成互斥单选，其中「业务访问组合」只是「在线保持 + 业务访问」
// 的预组合；而 WorkloadPlan 本身支持任意多个行为并存。这里把页面模型改为三类可独立
// 开关的行为组，每组各带用户数，合计即总在线用户数，输出仍是同一个 WorkloadPlan。
// 上面的旧预设 API（buildRealBusinessWorkloadPlan 等）保留，供历史调用与测试兼容。
// ---------------------------------------------------------------------------

export type RealBusinessGroupKey = "online" | "business" | "session" | "loginBusiness";
export type RealBusinessIntervalField = "reloginDelaySec" | "cycleIntervalSec";

export type RealBusinessGroupDef = {
  key: RealBusinessGroupKey;
  label: string;
  description: string;
  flowRef: string;
  behaviorId: string;
  behaviorName: string;
  /** 打开开关但计划里还没有该行为时填入的默认用户数 */
  defaultUsers: number;
  /** interval：行为按固定间隔重复执行（每次重新走一遍流程）；continuous：持续执行不中断 */
  mode: "continuous" | "interval";
  /** interval 行为在计划 interval_sec 上对应的字段与界面文案 */
  intervalField?: RealBusinessIntervalField;
  intervalLabel?: string;
  defaultIntervalSec?: number;
};

export const REAL_BUSINESS_GROUP_DEFS: readonly RealBusinessGroupDef[] = [
  { key: "online", label: "在线保持", description: "登录建连后只周期刷新会话，不访问业务页面。", flowRef: "real-online-idle", behaviorId: REAL_BUSINESS_GROUP.online, behaviorName: "在线保持用户", defaultUsers: 50, mode: "continuous" },
  { key: "business", label: "业务访问", description: "登录建连后持续访问授权业务页面。", flowRef: "real-online-business", behaviorId: REAL_BUSINESS_GROUP.business, behaviorName: "业务访问用户", defaultUsers: 100, mode: "continuous" },
  { key: "session", label: "登录登出循环", description: "登录并保持指定时间后登出，等待间隔后重新登录。", flowRef: "real-login-logout-cycle", behaviorId: REAL_BUSINESS_GROUP.session, behaviorName: "登录等待后登出用户", defaultUsers: 20, mode: "interval", intervalField: "reloginDelaySec", intervalLabel: "重登间隔", defaultIntervalSec: 2 },
  { key: "loginBusiness", label: "访问后退出", description: "登录建连后访问一次业务随即登出，按间隔重新登录，模拟短会话用户。", flowRef: "real-login-business-logout", behaviorId: REAL_BUSINESS_GROUP.loginBusiness, behaviorName: "访问后退出用户", defaultUsers: 20, mode: "interval", intervalField: "cycleIntervalSec", intervalLabel: "循环间隔", defaultIntervalSec: 30 }
];

const KNOWN_REAL_BUSINESS_FLOW_REFS = new Set(REAL_BUSINESS_GROUP_DEFS.map((def) => def.flowRef));

export type RealBusinessGroupDraft = { enabled: boolean; users: number };

export type RealBusinessPlanDraft = {
  groups: {
    online: RealBusinessGroupDraft;
    business: RealBusinessGroupDraft;
    session: RealBusinessGroupDraft & { reloginDelaySec: number };
    loginBusiness: RealBusinessGroupDraft & { cycleIntervalSec: number };
  };
  durationValue: number;
  durationUnit: RealBusinessTimeUnit;
  rampUpSec: number;
  /** 阶梯用户规模：峰值与时长由高级配置里的负载曲线决定，本页不改写 population */
  staircase: boolean;
  /** 计划总在线用户：固定规模 = 各组之和；阶梯规模 = 曲线峰值 */
  targetOnlineUsers: number;
  /** 未分配到三类行为、仅保持在线的用户（阶梯峰值大于已分配用户时出现） */
  onlineOnlyUsers: number;
  /** 计划里来自旧版/高级编辑的自定义行为数量：本页不改写它们，只原样保留 */
  customBehaviorCount: number;
};

function behaviorUsers(behavior: WorkloadBehavior, targetOnlineUsers: number): number {
  return Math.max(0, Math.round(Number(behavior.active_users ?? Number(behavior.active_ratio || 0) * targetOnlineUsers)));
}

function draftDurationUnit(holdSec: number): RealBusinessTimeUnit {
  if (holdSec > 0 && holdSec % 3600 === 0) return REAL_BUSINESS_TIME_UNITS.hour;
  if (holdSec > 0 && holdSec % 60 === 0) return REAL_BUSINESS_TIME_UNITS.minute;
  return REAL_BUSINESS_TIME_UNITS.second;
}

/**
 * 从 WorkloadPlan 派生页面状态。页面不另存一份配置，计划是唯一真源：
 * 高级配置里改了验收口径或阶梯曲线后，这里读到的永远是同一份数据，不再有往返丢失。
 */
export function realBusinessPlanDraft(plan: WorkloadPlan): RealBusinessPlanDraft {
  const target = Math.max(1, Math.round(Number(plan.population?.target_online_users) || 1));
  const holdSec = Math.max(1, Math.round(Number(plan.population?.hold_sec) || 1));
  const behaviors = Array.isArray(plan.behaviors) ? plan.behaviors : [];
  const usersByFlow = new Map<string, number>();
  let customAllocated = 0;
  let customBehaviorCount = 0;
  for (const behavior of behaviors) {
    if (!KNOWN_REAL_BUSINESS_FLOW_REFS.has(behavior.flow_ref)) {
      customBehaviorCount += 1;
      customAllocated += behaviorUsers(behavior, target);
      continue;
    }
    usersByFlow.set(behavior.flow_ref, (usersByFlow.get(behavior.flow_ref) || 0) + behaviorUsers(behavior, target));
  }
  const groupOf = (def: RealBusinessGroupDef): RealBusinessGroupDraft => {
    const users = usersByFlow.get(def.flowRef) || 0;
    return { enabled: users > 0, users: users > 0 ? users : def.defaultUsers };
  };
  const online = groupOf(REAL_BUSINESS_GROUP_DEFS[0]);
  const business = groupOf(REAL_BUSINESS_GROUP_DEFS[1]);
  const session = groupOf(REAL_BUSINESS_GROUP_DEFS[2]);
  const loginBusiness = groupOf(REAL_BUSINESS_GROUP_DEFS[3]);
  const sessionBehavior = behaviors.find((behavior) => behavior.flow_ref === "real-login-logout-cycle");
  const loginBusinessBehavior = behaviors.find((behavior) => behavior.flow_ref === "real-login-business-logout");
  const knownAllocated = (online.enabled ? online.users : 0) + (business.enabled ? business.users : 0) + (session.enabled ? session.users : 0) + (loginBusiness.enabled ? loginBusiness.users : 0);
  const unit = draftDurationUnit(holdSec);
  return {
    groups: {
      online,
      business,
      session: { ...session, reloginDelaySec: positiveInteger(sessionBehavior?.interval_sec, REAL_BUSINESS_GROUP_DEFS[2].defaultIntervalSec || 2) },
      loginBusiness: { ...loginBusiness, cycleIntervalSec: positiveInteger(loginBusinessBehavior?.interval_sec, REAL_BUSINESS_GROUP_DEFS[3].defaultIntervalSec || 30) }
    },
    durationValue: Math.max(1, Math.round(holdSec / unit.multiplier)),
    durationUnit: unit,
    rampUpSec: Math.max(0, Math.round(Number(plan.population?.ramp_up_sec) || 0)),
    staircase: Boolean(plan.population?.stages?.length),
    targetOnlineUsers: target,
    onlineOnlyUsers: Math.max(0, target - knownAllocated - customAllocated),
    customBehaviorCount
  };
}

/**
 * 把页面草稿写回 WorkloadPlan。除行为、用户规模与时长外的字段（验收口径、agent_policy、
 * 阶梯 population、未知的自定义行为）全部沿用 base，不再被重建覆盖。
 */
export function realBusinessPlanFromDraft(draft: RealBusinessPlanDraft, base: WorkloadPlan): WorkloadPlan {
  const baseTarget = Math.max(1, Math.round(Number(base.population.target_online_users) || 1));
  const extras = (base.behaviors || []).filter((behavior) => !KNOWN_REAL_BUSINESS_FLOW_REFS.has(behavior.flow_ref));
  const extrasUsers = extras.reduce((sum, behavior) => sum + behaviorUsers(behavior, baseTarget), 0);
  const staircase = Boolean(base.population.stages?.length);
  // 阶梯模式的峰值由曲线固定：三类已知行为只能在「峰值 - 自定义行为」内分配
  let remaining = staircase ? Math.max(0, baseTarget - extrasUsers) : Number.MAX_SAFE_INTEGER;
  const behaviors: WorkloadBehavior[] = [];
  for (const def of REAL_BUSINESS_GROUP_DEFS) {
    const group = draft.groups[def.key];
    if (!group.enabled) continue;
    const users = Math.min(Math.max(1, Math.floor(Number(group.users) || 1)), remaining);
    if (users <= 0) continue;
    remaining -= users;
    if (def.mode === "interval" && def.intervalField) {
      behaviors.push({
        id: def.behaviorId,
        name: def.behaviorName,
        active_users: users,
        flow_ref: def.flowRef,
        mode: "interval",
        interval_sec: Math.max(1, Math.floor(Number((draft.groups[def.key] as unknown as Record<string, number>)[def.intervalField]) || 1))
      });
    } else {
      behaviors.push({ id: def.behaviorId, name: def.behaviorName, active_users: users, flow_ref: def.flowRef, mode: "continuous" });
    }
  }
  const allBehaviors = [...behaviors, ...extras];
  const knownUsers = behaviors.reduce((sum, behavior) => sum + Number(behavior.active_users || 0), 0);
  const holdSec = Math.max(1, Math.round(Number(draft.durationValue) * draft.durationUnit.multiplier) || 1);
  const population: WorkloadPlan["population"] = staircase
    ? base.population
    : {
        target_online_users: Math.max(1, knownUsers + extrasUsers),
        ramp_up_sec: Math.min(Math.max(0, Math.floor(Number(draft.rampUpSec) || 0)), holdSec),
        hold_sec: holdSec
      };
  const kind: WorkloadPlan["kind"] = allBehaviors.length === 0 ? "online" : allBehaviors.length === 1 ? "active" : "custom";
  return constrainWorkloadAcceptance({
    ...base,
    schema_version: WORKLOAD_SCHEMA_V1,
    kind,
    population,
    behaviors: allBehaviors,
    acceptance_policy: { ...base.acceptance_policy }
  });
}

export function realBusinessDraftTotalUsers(draft: RealBusinessPlanDraft): number {
  return (draft.groups.online.enabled ? draft.groups.online.users : 0)
    + (draft.groups.business.enabled ? draft.groups.business.users : 0)
    + (draft.groups.session.enabled ? draft.groups.session.users : 0)
    + (draft.groups.loginBusiness.enabled ? draft.groups.loginBusiness.users : 0);
}

/** 页面底部的一行执行摘要：只陈述计划里真正生效的行为、人数与时长。 */
export function realBusinessDraftSummary(draft: RealBusinessPlanDraft): string {
  const parts: string[] = [];
  if (draft.groups.online.enabled) parts.push(`在线保持 ${draft.groups.online.users} 人`);
  if (draft.groups.business.enabled) parts.push(`业务访问 ${draft.groups.business.users} 人`);
  if (draft.groups.session.enabled) parts.push(`登录登出循环 ${draft.groups.session.users} 人（重登间隔 ${draft.groups.session.reloginDelaySec} 秒）`);
  if (draft.groups.loginBusiness.enabled) parts.push(`访问后退出 ${draft.groups.loginBusiness.users} 人（循环间隔 ${draft.groups.loginBusiness.cycleIntervalSec} 秒）`);
  const durationText = `${draft.durationValue} ${draft.durationUnit.label}`;
  const leftover = draft.onlineOnlyUsers > 0 ? `；另有 ${draft.onlineOnlyUsers} 人未分配行为，仅保持在线` : "";
  if (draft.staircase) {
    const head = `阶梯负载峰值 ${draft.targetOnlineUsers} 人、总时长 ${durationText}`;
    return parts.length ? `${head}：${parts.join("、")}${leftover}。` : `${head}，尚未选择任何用户行为。`;
  }
  if (!parts.length) return `尚未选择任何用户行为：${draft.targetOnlineUsers} 人仅保持在线，持续 ${durationText}。`;
  const ramp = draft.rampUpSec > 0 ? `，${draft.rampUpSec} 秒爬坡后达到目标` : "";
  return `并行 ${realBusinessDraftTotalUsers(draft)} 个用户持续 ${durationText}${ramp}：${parts.join("、")}${leftover}。`;
}
