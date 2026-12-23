import { WORKLOAD_SCHEMA_V1, type WorkloadPlan } from "./workloadPlan";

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
  session: "real-business-session"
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
