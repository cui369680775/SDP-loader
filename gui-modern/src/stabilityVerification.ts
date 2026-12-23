import { constrainWorkloadAcceptance, WORKLOAD_SCHEMA_V1, type WorkloadPlan } from "./workloadPlan";

export const STABILITY_TEMPLATE_ID = "stability-verification-v1";
export const STABILITY_TEMPLATE_NAME = "稳定性验证组合场景";

export const STABILITY_GROUP = {
  online: "stability-online",
  active: "stability-active",
  session: "stability-session"
} as const;

export type StabilityVerificationConfig = {
  runHours: number;
  onlineUsers: number;
  activeUsers: number;
  sessionUsers: number;
  sessionIntervalSec: number;
};

export type StabilityGroupCard = {
  id: string;
  name: string;
  mode: string;
  desiredUsers: number;
  startedUsers: number;
  retiredUsers: number;
  failedUsers: number;
  onlinePeak: number;
  scenarioAttempts: number;
  scenarioSuccess: number;
  scenarioFail: number;
  actionMetrics: Array<Record<string, unknown>>;
  failureTop: Array<Record<string, unknown>>;
  business: Record<string, unknown>;
};

export function defaultStabilityConfig(): StabilityVerificationConfig {
  return {
    runHours: 48,
    onlineUsers: 1000,
    activeUsers: 200,
    sessionUsers: 20,
    sessionIntervalSec: 2
  };
}

function positiveInteger(value: unknown, fallback: number, minimum = 1): number {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number >= minimum ? number : fallback;
}

export function normalizeStabilityConfig(input: Partial<StabilityVerificationConfig>): StabilityVerificationConfig {
  const fallback = defaultStabilityConfig();
  return {
    runHours: Math.min(168, positiveInteger(input.runHours, fallback.runHours)),
    onlineUsers: positiveInteger(input.onlineUsers, fallback.onlineUsers, 0),
    activeUsers: positiveInteger(input.activeUsers, fallback.activeUsers, 0),
    sessionUsers: positiveInteger(input.sessionUsers, fallback.sessionUsers, 0),
    sessionIntervalSec: Math.min(3600, positiveInteger(input.sessionIntervalSec, fallback.sessionIntervalSec))
  };
}

export function buildStabilityWorkloadPlan(raw: Partial<StabilityVerificationConfig>): WorkloadPlan {
  const config = normalizeStabilityConfig(raw);
  const behaviors: WorkloadPlan["behaviors"] = [];
  if (config.onlineUsers > 0) {
    behaviors.push({
      id: STABILITY_GROUP.online,
      name: "在线保持用户",
      active_users: config.onlineUsers,
      flow_ref: "real-online-idle",
      mode: "continuous"
    });
  }
  if (config.activeUsers > 0) {
    behaviors.push({
      id: STABILITY_GROUP.active,
      name: "业务访问用户",
      active_users: config.activeUsers,
      flow_ref: "real-online-business",
      mode: "continuous"
    });
  }
  if (config.sessionUsers > 0) {
    behaviors.push({
      id: STABILITY_GROUP.session,
      name: "登录等待后登出循环用户",
      active_users: config.sessionUsers,
      flow_ref: "real-login-logout-cycle",
      mode: "interval",
      interval_sec: config.sessionIntervalSec
    });
  }
  if (!behaviors.length) {
    throw new Error("至少需要填写一个行为组的用户数");
  }
  const total = config.onlineUsers + config.activeUsers + config.sessionUsers;
  const holdSec = config.runHours * 3600;
  return constrainWorkloadAcceptance({
    schema_version: WORKLOAD_SCHEMA_V1,
    id: STABILITY_TEMPLATE_ID,
    name: STABILITY_TEMPLATE_NAME,
    kind: "custom",
    inputs: { user_data_ref: "users.csv" },
    population: {
      target_online_users: total,
      ramp_up_sec: Math.min(60, holdSec),
      hold_sec: holdSec
    },
    behaviors,
    agent_policy: { allocation: "auto" },
    acceptance_policy: {
      min_online_ratio: 0.98,
      min_stable_sec: Math.min(holdSec, 48 * 3600),
      max_error_rate: 0.01
    }
  });
}

export function isStabilityWorkloadPlan(plan: WorkloadPlan | undefined): boolean {
  return Boolean(
    plan &&
    plan.id === STABILITY_TEMPLATE_ID &&
    plan.behaviors.length > 0 &&
    plan.behaviors.every((behavior) => Object.values(STABILITY_GROUP).includes(behavior.id as never))
  );
}

export function stabilityConfigFromPlan(plan: WorkloadPlan | undefined): StabilityVerificationConfig {
  if (!isStabilityWorkloadPlan(plan) || !plan) return defaultStabilityConfig();
  const byID = new Map(plan.behaviors.map((behavior) => [behavior.id, behavior]));
  return normalizeStabilityConfig({
    runHours: plan.population.hold_sec / 3600,
    onlineUsers: byID.get(STABILITY_GROUP.online)?.active_users ?? 0,
    activeUsers: byID.get(STABILITY_GROUP.active)?.active_users ?? 0,
    sessionUsers: byID.get(STABILITY_GROUP.session)?.active_users ?? 0,
    sessionIntervalSec: byID.get(STABILITY_GROUP.session)?.interval_sec ?? 2
  });
}

export function stabilityTemplateSummary(config: StabilityVerificationConfig): string {
  const groups = [
    config.onlineUsers > 0 ? `${config.onlineUsers} 人在线保持` : "",
    config.activeUsers > 0 ? `${config.activeUsers} 人访问业务` : "",
    config.sessionUsers > 0 ? `${config.sessionUsers} 人登录并保持 5 秒后登出，等待 ${config.sessionIntervalSec} 秒重登` : ""
  ].filter(Boolean);
  return `${config.runHours} 小时稳定性验证：${groups.join("；")}`;
}

export function stabilityGroupCards(summary: Record<string, any> | undefined): StabilityGroupCard[] {
  const groups = Array.isArray(summary?.groups) ? summary.groups : [];
  const realBusiness = groups.find((item: any) => String(item?.id || "").startsWith("real-business-"));
  if (!realBusiness) return [];
  return [...groups]
    .filter((item: unknown) => item && typeof item === "object")
    .map((item: Record<string, any>) => ({
      id: String(item.id || ""),
      name: String(item.name || item.id || "未命名行为组"),
      mode: String(item.mode || ""),
      desiredUsers: Number(item.desired_users || 0),
      startedUsers: Number(item.started_users || 0),
      retiredUsers: Number(item.retired_users || 0),
      failedUsers: Number(item.failed_users || 0),
      onlinePeak: Number(item.online_peak || 0),
      scenarioAttempts: Number(item.scenario_attempts || 0),
      scenarioSuccess: Number(item.scenario_success || 0),
      scenarioFail: Number(item.scenario_fail || 0),
      actionMetrics: Array.isArray(item.action_metrics) ? item.action_metrics : [],
      failureTop: Array.isArray(item.failure_top) ? item.failure_top : [],
      business: item.business && typeof item.business === "object" ? item.business : {}
    }))
    .filter((item) => item.id);
}

export function groupActionMetric(group: StabilityGroupCard, action: string): Record<string, unknown> | undefined {
  return group.actionMetrics.find((item) => String(item.action || "") === action);
}

export function groupBusinessSuccessRate(group: StabilityGroupCard): number | undefined {
  const total = Number(group.business.total_requests || 0);
  if (!total) return undefined;
  return Number(group.business.successful_count || 0) / total;
}
