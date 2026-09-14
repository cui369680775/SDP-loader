import { partitionPlanForAgents as partitionRuntime } from "./loadPlanCore.mjs";

export type LoadModel = "fixed" | "staircase";
export type ScenarioAssignment = { scenarioId: string; weight: number };
export type UnifiedLoadStage = { id: string; name: string; targetConcurrency: number; transitionSec: number; holdSec: number; scenarioIds?: string[]; scenarioAssignments?: ScenarioAssignment[] };
export type UnifiedLoadPlan =
  | { model: "fixed"; targetConcurrency: number; rampUpSec: number; holdSec: number }
  | { model: "staircase"; stages: UnifiedLoadStage[] };

export function equalScenarioAssignments(ids: string[]): ScenarioAssignment[] {
  const scenarioIds = Array.from(new Set(ids.filter(Boolean)));
  if (!scenarioIds.length) return [];
  const base = Math.floor(100 / scenarioIds.length);
  let remaining = 100;
  return scenarioIds.map((scenarioId, index) => {
    const weight = index === scenarioIds.length - 1 ? remaining : base;
    remaining -= weight;
    return { scenarioId, weight };
  });
}
export type AgentPlanRequest = {
  agentId: string;
  label: string;
  weight: number;
  stages: UnifiedLoadStage[];
  peakConcurrency: number;
  csvStartRow: number;
  csvEndRow: number;
  globalPlan: UnifiedLoadPlan;
};

export function planDurationSec(plan: UnifiedLoadPlan): number {
  return plan.model === "fixed"
    ? Math.max(0, Number(plan.rampUpSec) || 0) + Math.max(0, Number(plan.holdSec) || 0)
    : plan.stages.reduce((total, stage) => total + Math.max(0, Number(stage.transitionSec) || 0) + Math.max(0, Number(stage.holdSec) || 0), 0);
}

export function planPeakConcurrency(plan: UnifiedLoadPlan): number {
  return plan.model === "fixed"
    ? Math.max(0, Math.floor(Number(plan.targetConcurrency) || 0))
    : plan.stages.reduce((peak, stage) => Math.max(peak, Math.max(0, Math.floor(Number(stage.targetConcurrency) || 0))), 0);
}

export function defaultUnifiedLoadPlan(targetConcurrency = 1, holdSec = 60): UnifiedLoadPlan {
  return { model: "fixed", targetConcurrency: Math.max(1, Math.floor(Number(targetConcurrency) || 1)), rampUpSec: 0, holdSec: Math.max(1, Math.floor(Number(holdSec) || 1)) };
}

export function stageScenarioAssignments(stage: Pick<UnifiedLoadStage, "scenarioIds" | "scenarioAssignments">, fallbackIds: string[] = []): ScenarioAssignment[] {
  const seen = new Set<string>();
  const configured = (stage.scenarioAssignments || [])
    .filter((item) => item?.scenarioId && !seen.has(item.scenarioId))
    .map((item) => {
      seen.add(item.scenarioId);
      return { scenarioId: item.scenarioId, weight: Math.max(0, Number(item.weight) || 0) };
    });
  // Versions before percentage weights stored the default as 1. Treat that
  // legacy default as an even 100% allocation instead of displaying 1%.
  if (configured.length) {
    return configured.every((item) => item.weight === 1)
      ? equalScenarioAssignments(configured.map((item) => item.scenarioId))
      : configured;
  }
  const ids = (stage.scenarioIds?.length ? stage.scenarioIds : fallbackIds).filter((id) => id && !seen.has(id));
  return equalScenarioAssignments(ids);
}

// 阶梯模式优先使用各阶段配置的场景，未配置时回退到全局选择。
export function effectivePlanScenarioIds(plan: UnifiedLoadPlan, fallbackIds: string[] = []): string[] {
  const fallback = Array.from(new Set(fallbackIds.filter(Boolean)));
  if (plan.model !== "staircase") return fallback;
  const stageIds = plan.stages.flatMap((stage) => stageScenarioAssignments(stage, fallback).map((item) => item.scenarioId));
  return Array.from(new Set((stageIds.length ? stageIds : fallback).filter(Boolean)));
}

export function normalizeUnifiedLoadPlan(raw: unknown, fallback?: UnifiedLoadPlan): UnifiedLoadPlan {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  if (value.model === "fixed") {
    return {
      model: "fixed",
      targetConcurrency: Math.max(1, Math.floor(Number(value.targetConcurrency ?? value.concurrency) || 1)),
      rampUpSec: Math.max(0, Number(value.rampUpSec ?? value.ramp_up_sec) || 0),
      holdSec: Math.max(1, Number(value.holdSec ?? value.durationSec ?? value.duration_sec ?? 60) || 60)
    };
  }
  if (value.model === "staircase") {
    const stages = Array.isArray(value.stages) ? value.stages : [];
    if (stages.length) {
      return {
        model: "staircase",
        stages: stages.map((stage: any, index: number) => ({
          id: String(stage.id || `stage-${index + 1}`),
          name: String(stage.name || `阶段 ${index + 1}`),
          targetConcurrency: Math.max(1, Math.floor(Number(stage.targetConcurrency ?? stage.concurrency ?? stage.target?.target) || 1)),
          transitionSec: Math.max(0, Number(stage.transitionSec ?? stage.transition_sec ?? stage.rampUpSec) || 0),
          holdSec: Math.max(1, Number(stage.holdSec ?? stage.hold_sec ?? stage.durationSec ?? stage.duration_sec) || 1),
          scenarioIds: Array.isArray(stage.scenarioIds ?? stage.scenario_ids) ? (stage.scenarioIds ?? stage.scenario_ids).filter(Boolean).map(String) : undefined,
          scenarioAssignments: Array.isArray(stage.scenarioAssignments ?? stage.scenario_assignments)
            ? (stage.scenarioAssignments ?? stage.scenario_assignments).filter((item: any) => item?.scenarioId ?? item?.scenario_id).map((item: any) => ({ scenarioId: String(item.scenarioId ?? item.scenario_id), weight: Math.max(0, Number(item.weight) || 0) }))
            : undefined
        }))
      };
    }
  }

  const profile = String(value.loadProfile ?? value.profile ?? "").trim();
  const legacyStages = Array.isArray(value.threeStagePhases) && value.threeStagePhases.length
    ? value.threeStagePhases
    : Array.isArray(value.stages) && value.stages.length ? value.stages : [];
  if (profile === "staircase" || profile === "staged" || profile === "three_stage") {
    return {
      model: "staircase",
      stages: legacyStages.map((stage: any, index: number) => ({
        id: `migrated-stage-${index + 1}`,
        name: String(stage.name || `阶段 ${index + 1}`),
        targetConcurrency: Math.max(1, Math.floor(Number(stage.concurrency ?? stage.target?.target) || 1)),
        transitionSec: index === 0 ? Math.max(0, Number(value.rampUpSec) || 0) : 0,
        holdSec: Math.max(1, Number(stage.durationSec ?? stage.duration_sec ?? value.steadySec ?? 60) || 60)
      }))
    };
  }
  if (profile === "step") {
    const start = Math.max(1, Math.floor(Number(value.stepStartConcurrency) || 1));
    const max = Math.max(start, Math.floor(Number(value.stepMaxConcurrency ?? value.concurrency) || start));
    const increment = Math.max(1, Math.floor(Number(value.stepSize) || 1));
    const hold = Math.max(1, Number(value.stepDurationSec ?? value.durationSec ?? 60) || 60);
    const stages: UnifiedLoadStage[] = [];
    for (let target = start; target <= max; target += increment) {
      stages.push({ id: `migrated-step-${stages.length + 1}`, name: `阶段 ${stages.length + 1}`, targetConcurrency: target, transitionSec: stages.length ? 0 : Math.max(0, Number(value.rampUpSec) || 0), holdSec: hold });
    }
    if (stages[stages.length - 1]?.targetConcurrency !== max) stages.push({ id: `migrated-step-${stages.length + 1}`, name: `阶段 ${stages.length + 1}`, targetConcurrency: max, transitionSec: 0, holdSec: hold });
    return { model: "staircase", stages };
  }
  if (profile === "fixed" || value.concurrency !== undefined || value.targetConcurrency !== undefined) {
    return defaultUnifiedLoadPlan(Number(value.targetConcurrency ?? value.concurrency) || 1, Number(value.durationSec ?? value.steadySec) || 60);
  }
  return fallback || defaultUnifiedLoadPlan();
}
export type LegacyLoadModel = "three_stage" | "step" | "staged";
export type LoadGoal =
  | { kind: "concurrency"; target: number; unit: "user" | "client" | "worker" | "journey" }
  | { kind: "bandwidth"; targetMbps?: number; protocol: "tcp" | "udp" };
export type LoadStage = { id: string; name: string; durationSec: number; target: LoadGoal; scenarioIds?: string[] };
export type TpsConstraint = { enabled: boolean; scope: "overall" | "scenario" | "interface" | "business_app" | "business_service"; targetId?: string; targetTps: number };
export type TelemetryPolicy = { summaryIntervalSec: number; logTailIntervalSec: number; maxLogBytesPerPoll: number; maxLogBytesPerAgent: number; includeDebugLogs: boolean; includeTimelineSamples: boolean; adaptiveBackoff: boolean };
export const DEFAULT_TELEMETRY_POLICY: TelemetryPolicy = { summaryIntervalSec: 5, logTailIntervalSec: 10, maxLogBytesPerPoll: 64 * 1024, maxLogBytesPerAgent: 2 * 1024 * 1024, includeDebugLogs: false, includeTimelineSamples: false, adaptiveBackoff: true };
export type AgentAllocation = { agentId: string; weight?: number; absoluteTarget?: number; maxTarget?: number };

export function partitionPlanForAgents(plan: UnifiedLoadPlan, agents: AgentAllocation[]): AgentPlanRequest[] {
  return partitionRuntime(plan, agents) as AgentPlanRequest[];
}
export type AgentPlan = { mode: "local" | "single_agent" | "multi_agent"; allocationMode: "weighted" | "absolute"; agents: AgentAllocation[]; failurePolicy: "fail_fast" | "continue_partial" | "rebalance"; telemetry: TelemetryPolicy };
export type LatencyStats = { basis: "successful_samples" | "all_timed_samples"; samples: number; avgMs: number; p50Ms: number; p90Ms: number; p95Ms: number; p99Ms: number; maxMs: number };
export type LatencyHistogram = { unit: "ms"; buckets: Array<{ le: number; count: number }>; overflowCount: number };
export type ErrorStats = { timeout: number; connect: number; protocol: number; assertion: number; other: number };
export type ResultNodeLevel = "overall" | "agent" | "stage" | "scenario" | "interface" | "business_app" | "business_service" | "client_pool" | "journey" | "action" | "link";
export type ResultDimensions = { agentId?: string; stageId?: string; scenarioId?: string; interfaceId?: string; businessAppId?: string; businessServiceId?: string };
export type ResultNode = { id: string; name: string; level: ResultNodeLevel; parentId?: string; samples: number; success: number; fail: number; actualTps?: number; successRate: number; latency: { success: LatencyStats; allTimed: LatencyStats }; latencyHistogram?: { success?: LatencyHistogram; allTimed?: LatencyHistogram }; errors: ErrorStats; dimensions: ResultDimensions; warnings?: string[] };
export type TrendPoint = { at: string; elapsedSec: number; activeConcurrency?: number; tps?: number; successTps?: number; failTps?: number; avgMs?: number; p95Ms?: number; p99Ms?: number; errorRate?: number };
export type ResultSeries = { intervalSec: number; points: TrendPoint[] };
export function normalizeLoadModel(value: unknown): LoadModel { return ["staircase", "staged", "three_stage", "step"].includes(String(value || "").trim()) ? "staircase" : "fixed"; }
export function loadModelLabel(value: unknown): string { return normalizeLoadModel(value) === "staircase" ? "阶梯压测" : "固定并发"; }
