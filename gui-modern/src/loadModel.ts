import { partitionPlanForAgents as partitionRuntime } from "./loadPlanCore.mjs";

export type LoadModel = "fixed" | "staged" | "capacity_search" | "spike" | "soak" | "mix";
export type UnifiedLoadStage = { id: string; name: string; targetConcurrency: number; transitionSec: number; holdSec: number };
export type UnifiedLoadPlan =
  | { model: "fixed"; targetConcurrency: number; rampUpSec: number; holdSec: number }
  | { model: "staircase"; stages: UnifiedLoadStage[] };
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
export type LegacyLoadModel = "three_stage" | "step";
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
export function normalizeLoadModel(value: unknown): LoadModel { switch (String(value || "").trim()) { case "staged": case "capacity_search": case "spike": case "soak": case "mix": return String(value) as LoadModel; case "three_stage": case "step": return "staged"; default: return "fixed"; } }
export function loadModelLabel(value: unknown): string { const labels: Record<LoadModel, string> = { fixed: "固定并发", staged: "分阶段加压", capacity_search: "容量搜索", spike: "突发流量", soak: "长稳压测", mix: "混合场景" }; return labels[normalizeLoadModel(value)]; }
