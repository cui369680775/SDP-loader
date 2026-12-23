export const WORKLOAD_SCHEMA_V1 = "sdp-workload/v1" as const;

export type WorkloadKind = "online" | "active" | "custom";
export type WorkloadBehaviorMode = "continuous" | "interval";
export type WorkloadAgentAllocation = "auto" | "manual";

export type WorkloadBehavior = {
  id: string;
  name: string;
  active_users?: number;
  active_ratio?: number;
  flow_ref: string;
  mode: WorkloadBehaviorMode;
  interval_sec?: number;
};

export type WorkloadPlan = {
  schema_version: typeof WORKLOAD_SCHEMA_V1;
  id: string;
  name: string;
  kind: WorkloadKind;
  inputs: { user_data_ref: string };
  population: {
    target_online_users: number;
    ramp_up_sec: number;
    hold_sec: number;
    stages?: Array<{
      id: string;
      name: string;
      target_online_users: number;
      transition_sec: number;
      hold_sec: number;
    }>;
  };
  behaviors: WorkloadBehavior[];
  agent_policy: {
    allocation: WorkloadAgentAllocation;
    selected_agent_ids?: string[];
  };
  acceptance_policy: {
    min_online_ratio: number;
    min_stable_sec: number;
    max_error_rate: number;
  };
};

export type RuntimeWorkloadPlan = {
  schema_version: "sdp-runtime/v1";
  workload: WorkloadPlan;
  load_plan: {
    model: "fixed" | "staircase";
    stages: Array<{ id: string; name: string; target_concurrency: number; transition_sec: number; hold_sec: number }>;
  };
  behavior_allocations: Array<{
    id: string;
    name: string;
    flow_ref: string;
    mode: WorkloadBehaviorMode;
    interval_sec?: number;
    user_start: number;
    user_count: number;
  }>;
  online_only_users: number;
  summary: string;
};

export function constrainWorkloadAcceptance(plan: WorkloadPlan): WorkloadPlan {
  const longestHoldSec = plan.population.stages?.length
    ? Math.max(1, ...plan.population.stages.map((stage) => Number(stage.hold_sec || 0)))
    : Math.max(1, Number(plan.population.hold_sec || 1));
  return {
    ...plan,
    acceptance_policy: {
      ...plan.acceptance_policy,
      min_stable_sec: Math.max(1, Math.min(Number(plan.acceptance_policy.min_stable_sec || 1), longestHoldSec))
    }
  };
}

/** 真实业务里只保持在线（登录建连后仅做令牌刷新）的场景 ID，与 Agent 侧 onlineIdleFlowRef 一致。 */
export const ONLINE_IDLE_FLOW_REF = "real-online-idle";

/**
 * 判断工作负载是否需要按「活跃业务」口径估算 Agent 容量：只有显式 online 或全部行为
 * 都指向只保活场景时才按在线口径；业务访问、登出重登、自定义流程或没有行为定义时
 * 一律按更保守的活跃业务口径，与 Agent 预检保持同一规则。
 */
export function workloadNeedsActiveBusinessCapacity(plan?: Pick<WorkloadPlan, "kind" | "behaviors"> | null): boolean {
  if (!plan) return true;
  if (plan.kind === "online") return false;
  const behaviors = plan.behaviors || [];
  if (!behaviors.length) return true;
  return behaviors.some((behavior) => String(behavior.flow_ref || "").trim() !== ONLINE_IDLE_FLOW_REF);
}

export function validateWorkloadPlan(raw: unknown): WorkloadPlan {
  if (!raw || typeof raw !== "object") throw new Error("workload plan must be an object");
  const plan = raw as WorkloadPlan;
  if (plan.schema_version !== WORKLOAD_SCHEMA_V1) throw new Error(`unsupported workload schema version ${String(plan.schema_version || "")}`);
  if (!String(plan.id || "").trim() || !String(plan.name || "").trim()) throw new Error("workload plan id and name are required");
  if (!String(plan.inputs?.user_data_ref || "").trim()) throw new Error("workload user_data_ref is required");
  if (!Number.isInteger(plan.population?.target_online_users) || plan.population.target_online_users <= 0) throw new Error("target_online_users must be a positive integer");
  if (!Number.isInteger(plan.population?.ramp_up_sec) || plan.population.ramp_up_sec < 0) throw new Error("ramp_up_sec cannot be negative");
  if (!Number.isInteger(plan.population?.hold_sec) || plan.population.hold_sec <= 0) throw new Error("hold_sec must be a positive integer");
  let longestHoldSec = plan.population.hold_sec;
  if (plan.population.stages?.length) {
    const stageIds = new Set<string>();
    let peak = 0;
    longestHoldSec = 0;
    plan.population.stages.forEach((stage, index) => {
      if (!String(stage.id || "").trim() || !String(stage.name || "").trim()) throw new Error(`population stage ${index + 1} id and name are required`);
      if (stageIds.has(stage.id)) throw new Error(`duplicate population stage id ${stage.id}`);
      stageIds.add(stage.id);
      if (!Number.isInteger(stage.target_online_users) || stage.target_online_users < 0 || !Number.isInteger(stage.transition_sec) || stage.transition_sec < 0 || !Number.isInteger(stage.hold_sec) || stage.hold_sec < 0 || stage.transition_sec + stage.hold_sec <= 0) throw new Error(`population stage ${stage.id} has invalid target or duration`);
      peak = Math.max(peak, stage.target_online_users);
      longestHoldSec = Math.max(longestHoldSec, stage.hold_sec);
    });
    if (peak !== plan.population.target_online_users) throw new Error("population stages peak must equal target_online_users");
  }
  if (!Array.isArray(plan.behaviors)) throw new Error("behaviors must be an array");
  if (plan.kind === "online" && plan.behaviors.length !== 0) throw new Error("online workload must not contain explicit behaviors");
  if (plan.kind === "active" && plan.behaviors.length !== 1) throw new Error("active workload must contain exactly one behavior");
  if (plan.kind === "custom" && plan.behaviors.length === 0) throw new Error("custom workload must contain at least one behavior");
  if (!["online", "active", "custom"].includes(plan.kind)) throw new Error(`unsupported workload kind ${String(plan.kind || "")}`);

  const ids = new Set<string>();
  let allocatedUsers = 0;
  for (const behavior of plan.behaviors) {
    if (!String(behavior.id || "").trim() || !String(behavior.name || "").trim() || !String(behavior.flow_ref || "").trim()) throw new Error("behavior id, name and flow_ref are required");
    if (ids.has(behavior.id)) throw new Error(`duplicate behavior id ${behavior.id}`);
    ids.add(behavior.id);
    const hasUsers = behavior.active_users !== undefined;
    const hasRatio = behavior.active_ratio !== undefined;
    if (hasUsers === hasRatio) throw new Error(`behavior ${behavior.id} must set exactly one population selector`);
    if (hasUsers && (!Number.isInteger(behavior.active_users) || Number(behavior.active_users) <= 0 || Number(behavior.active_users) > plan.population.target_online_users)) throw new Error(`behavior ${behavior.id} active_users is outside the online population`);
    if (hasRatio && (Number(behavior.active_ratio) <= 0 || Number(behavior.active_ratio) > 1)) throw new Error(`behavior ${behavior.id} active_ratio is outside (0, 1]`);
    allocatedUsers += hasUsers ? Number(behavior.active_users) : Number(behavior.active_ratio) * plan.population.target_online_users;
    if (behavior.mode === "interval" && (!Number.isInteger(behavior.interval_sec) || Number(behavior.interval_sec) <= 0)) throw new Error(`behavior ${behavior.id} interval mode requires interval_sec`);
    if (behavior.mode === "continuous" && Number(behavior.interval_sec || 0) !== 0) throw new Error(`behavior ${behavior.id} continuous mode must not set interval_sec`);
    if (!["continuous", "interval"].includes(behavior.mode)) throw new Error(`behavior ${behavior.id} has unsupported mode`);
  }
  if (allocatedUsers > plan.population.target_online_users) throw new Error("behavior populations exceed target_online_users");
  if (Number(plan.acceptance_policy?.min_online_ratio) <= 0 || Number(plan.acceptance_policy?.min_online_ratio) > 1) throw new Error("min_online_ratio must be inside (0, 1]");
  if (!Number.isInteger(plan.acceptance_policy?.min_stable_sec) || plan.acceptance_policy.min_stable_sec <= 0 || plan.acceptance_policy.min_stable_sec > longestHoldSec) throw new Error("min_stable_sec must be positive and no more than the longest hold duration");
  if (Number(plan.acceptance_policy?.max_error_rate) < 0 || Number(plan.acceptance_policy?.max_error_rate) > 1) throw new Error("max_error_rate must be between zero and one");

  if (plan.agent_policy?.allocation === "auto" && (plan.agent_policy.selected_agent_ids?.length || 0) > 0) throw new Error("automatic agent allocation must not pin agents");
  if (plan.agent_policy?.allocation === "manual" && !(plan.agent_policy.selected_agent_ids?.length)) throw new Error("manual agent allocation requires selected agents");
  if (!["auto", "manual"].includes(plan.agent_policy?.allocation)) throw new Error("unsupported agent allocation");
  return plan;
}

export function compileWorkloadPlan(raw: unknown): RuntimeWorkloadPlan {
  const workload = validateWorkloadPlan(raw);
  let userStart = 0;
  const behaviorAllocations = workload.behaviors.map((behavior) => {
    const userCount = behavior.active_users ?? Math.max(1, Math.round(Number(behavior.active_ratio) * workload.population.target_online_users));
    if (userStart + userCount > workload.population.target_online_users) throw new Error("compiled behavior populations exceed target_online_users");
    const allocation = {
      id: behavior.id,
      name: behavior.name,
      flow_ref: behavior.flow_ref,
      mode: behavior.mode,
      ...(behavior.mode === "interval" ? { interval_sec: behavior.interval_sec } : {}),
      user_start: userStart,
      user_count: userCount
    };
    userStart += userCount;
    return allocation;
  });
  const population = workload.population;
  const plannedSec = population.stages?.length
    ? population.stages.reduce((total, stage) => total + stage.transition_sec + stage.hold_sec, 0)
    : population.ramp_up_sec + population.hold_sec;
  const populationSummary = population.stages?.length
    ? `${population.target_online_users} 个在线用户峰值，${population.stages.length} 个阶段，共 ${plannedSec} 秒`
    : `${population.target_online_users} 个在线用户，${population.ramp_up_sec} 秒达到目标，稳定 ${population.hold_sec} 秒`;
  const summaryParts = [populationSummary];
  behaviorAllocations.forEach((behavior) => {
    const cadence = behavior.mode === "interval" ? `每 ${behavior.interval_sec} 秒执行` : "持续执行";
    summaryParts.push(`${behavior.user_count} 个用户${cadence} ${behavior.name}`);
  });
  const onlineOnlyUsers = population.target_online_users - userStart;
  if (onlineOnlyUsers > 0) summaryParts.push(`${onlineOnlyUsers} 个用户仅保持在线`);
  return {
    schema_version: "sdp-runtime/v1",
    workload,
    load_plan: population.stages?.length ? {
      model: "staircase",
      stages: population.stages.map((stage) => ({
        id: stage.id,
        name: stage.name,
        target_concurrency: stage.target_online_users,
        transition_sec: stage.transition_sec,
        hold_sec: stage.hold_sec
      }))
    } : {
      model: "fixed",
      stages: [{
        id: "fixed",
        name: "固定并发",
        target_concurrency: population.target_online_users,
        transition_sec: population.ramp_up_sec,
        hold_sec: population.hold_sec
      }]
    },
    behavior_allocations: behaviorAllocations,
    online_only_users: onlineOnlyUsers,
    summary: summaryParts.join("；")
  };
}

export function migrateLegacyWorkloadPlan(raw: any): { plan: WorkloadPlan; warnings: string[] } {
  const realBusiness = raw?.realBusiness || {};
  const mixed = raw?.mixedScenario || {};
  const wireguard = raw?.wireguardClientSim || {};
  const firstPositive = (...values: unknown[]) => values.map(Number).find((value) => Number.isFinite(value) && value > 0) || 0;
  const targetOnline = firstPositive(mixed.onlineUsers, realBusiness.totalConcurrency, wireguard.clientCount, 1);
  let activeUsers = firstPositive(mixed.activeUsers, realBusiness.totalConcurrency, wireguard.executionClientCount);
  const warnings: string[] = [];
  if (activeUsers > targetOnline) {
    warnings.push(`旧配置活跃用户 ${activeUsers} 超过在线用户 ${targetOnline}，已收敛为在线用户总量`);
    activeUsers = targetOnline;
  }
  const rampUp = Math.max(0, Number(realBusiness.rampUpSec ?? mixed.rampUpSec ?? 0) || 0);
  const hold = firstPositive(realBusiness.steadySec, mixed.steadySec, wireguard.businessDurationSec, 300);
  const interval = firstPositive(mixed.businessIntervalSec, wireguard.businessIntervalSec, 30);
  const intervalMode = Number(interval) > 0;
  const assignedFlows = Array.isArray(realBusiness.assignments)
    ? [...realBusiness.assignments].filter((item: any) => item?.enabled !== false && String(item?.scenarioId || "").trim()).sort((a: any, b: any) => Number(b.concurrency || b.weight || 0) - Number(a.concurrency || a.weight || 0))
    : [];
  const flowRef = String(realBusiness.activeScenarioId || assignedFlows[0]?.scenarioId || realBusiness.scenarios?.[0]?.id || "legacy://real-business/default");
  const plan: WorkloadPlan = {
    schema_version: WORKLOAD_SCHEMA_V1,
    id: "migrated-legacy-workload",
    name: "迁移的旧版 SDP 场景",
    kind: activeUsers > 0 ? "active" : "online",
    inputs: { user_data_ref: "legacy://project-user-data" },
    population: { target_online_users: targetOnline, ramp_up_sec: rampUp, hold_sec: hold },
    behaviors: activeUsers > 0 ? [{
      id: "migrated-active-users",
      name: "旧版业务访问",
      active_users: activeUsers,
      flow_ref: flowRef,
      mode: intervalMode ? "interval" : "continuous",
      ...(intervalMode ? { interval_sec: interval } : {})
    }] : [],
    agent_policy: { allocation: "auto" },
    acceptance_policy: { min_online_ratio: 0.95, min_stable_sec: Math.min(300, hold), max_error_rate: 0.01 }
  };
  warnings.push(
    "已将 realBusiness、mixedScenario 和 wireguardClientSim 合并为一个 WorkloadPlan",
    "旧配置仍保留用于兼容读取，新运行应只提交标准计划"
  );
  return { plan: validateWorkloadPlan(plan), warnings };
}

export function shardWorkloadPlan(planRaw: unknown, population: WorkloadPlan["population"]): WorkloadPlan {
  const plan = validateWorkloadPlan(planRaw);
  const ratio = population.target_online_users / plan.population.target_online_users;
  let remaining = population.target_online_users;
  const behaviors = plan.behaviors.flatMap((behavior) => {
    const globalUsers = behavior.active_users ?? Math.max(1, Math.round(Number(behavior.active_ratio) * plan.population.target_online_users));
    const users = Math.min(remaining, Math.max(0, Math.round(globalUsers * ratio)));
    if (users <= 0) return [];
    remaining -= users;
    return [{ ...behavior, active_users: users, active_ratio: undefined }];
  });
  const longestHold = population.stages?.length
    ? Math.max(0, ...population.stages.map((stage) => stage.hold_sec))
    : population.hold_sec;
  return validateWorkloadPlan({
    ...plan,
    id: `${plan.id}-shard-${population.target_online_users}`,
    kind: behaviors.length === 0 ? "online" : behaviors.length === 1 ? "active" : "custom",
    population,
    behaviors,
    agent_policy: { allocation: "auto" },
    acceptance_policy: {
      ...plan.acceptance_policy,
      min_stable_sec: Math.max(1, Math.min(plan.acceptance_policy.min_stable_sec, longestHold))
    }
  });
}
