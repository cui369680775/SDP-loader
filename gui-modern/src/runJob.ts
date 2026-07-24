import { partitionPlanForAgents, type AgentAllocation, type AgentPlanRequest, type UnifiedLoadPlan } from "./loadModel";

export type ExecutionJob = {
  agentId: string;
  label: string;
  baseUrl: string;
  jobId: string;
  status: string;
  concurrency: number;
  startedAt?: string;
  finishedAt?: string;
  durationSec?: number;
  phaseName?: string;
  phaseId?: string;
  outputDir?: string;
  command?: string;
  error?: string;
  summary?: any;
  journeyDebug?: any;
};

export type TunnelExecutionJob = {
  kind: "tunnel";
  agentId: string;
  label: string;
  baseUrl: string;
  jobId: string;
  status: string;
  startedAt?: string;
  finishedAt?: string;
  durationSec?: number;
  command?: string;
  outputDir?: string;
  error?: string;
  summary?: any;
  iperf3ClientLog?: string;
  iperf3ClientLogPath?: string;
  iperf3ClientLogTruncated?: boolean;
};

export type BusinessExecutionJob = {
  kind: "business";
  agentId: string;
  label: string;
  baseUrl: string;
  jobId: string;
  status: string;
  concurrency: number;
  scenarioNames?: string[];
  strategy?: string;
  startedAt?: string;
  finishedAt?: string;
  durationSec?: number;
  phaseName?: string;
  phaseId?: string;
  outputDir?: string;
  command?: string;
  error?: string;
  summary?: any;
};

export type WireGuardClientsExecutionJob = {
  kind: "wireguard_clients";
  agentId: string;
  label: string;
  baseUrl: string;
  jobId: string;
  status: string;
  plannedClients?: number;
  contextStart?: number;
  contextEnd?: number;
  contextRows?: number;
  command?: string;
  outputDir?: string;
  error?: string;
  summary?: any;
};

export type RunPhase = "idle" | "starting" | "running" | "stopping" | "done" | "failed" | "stopped";

export function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
}

export function splitConcurrency(total: number, weights: number[]): number[] {
  if (!weights.length) return [];
  const safeTotal = Math.max(1, Math.floor(total || 1));
  const sum = weights.reduce((acc, item) => acc + Math.max(0, item), 0) || 100;
  const raw = weights.map((weight) => safeTotal * Math.max(0, weight) / sum);
  const base = raw.map((item) => Math.floor(item));
  let remain = safeTotal - base.reduce((acc, item) => acc + item, 0);
  raw
    .map((item, index) => ({ index, frac: item - Math.floor(item) }))
    .sort((a, b) => b.frac - a.frac)
    .forEach((item) => {
      if (remain > 0) {
        base[item.index] += 1;
        remain -= 1;
      }
    });
  return base.map((item) => Math.max(1, item));
}

export function splitConcurrencyExactly(total: number, weights: number[]): number[] {
  if (!weights.length) return [];
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  const safeWeights = weights.map((weight) => Math.max(0, Number(weight) || 0));
  const sum = safeWeights.reduce((acc, weight) => acc + weight, 0) || safeWeights.length;
  const raw = safeWeights.map((weight) => safeTotal * (sum === safeWeights.length && !safeWeights.some(Boolean) ? 1 : weight) / sum);
  const base = raw.map((value) => Math.floor(value));
  let remaining = safeTotal - base.reduce((acc, value) => acc + value, 0);
  raw.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction)
    .forEach(({ index }) => {
      if (remaining > 0) {
        base[index] += 1;
        remaining -= 1;
      }
    });
  return base;
}

export function buildAgentPlanRequests(plan: UnifiedLoadPlan, agents: AgentAllocation[]): AgentPlanRequest[] {
  return partitionPlanForAgents(plan, agents);
}

export function isTerminalJobStatus(status: string): boolean {
  return ["done", "failed", "stopped"].includes(status);
}

export function phaseFromJobs(jobs: ExecutionJob[]): RunPhase {
  if (!jobs.length) return "idle";
  if (jobs.some((job) => job.status === "failed")) return "failed";
  if (jobs.some((job) => job.status === "stopped")) return "stopped";
  if (jobs.every((job) => job.status === "done")) return "done";
  if (jobs.some((job) => job.status === "stopping")) return "stopping";
  return "running";
}

export type LogPollingPolicy = {
  maxLogBytesPerPoll: number;
  maxLogBytesPerAgent: number;
  includeDebugLogs: boolean;
};

export const DEFAULT_LOG_POLLING_POLICY: LogPollingPolicy = {
  maxLogBytesPerPoll: 64 * 1024,
  maxLogBytesPerAgent: 2 * 1024 * 1024,
  includeDebugLogs: false
};

export function trimPolledLogs(logs: unknown, policy: Partial<LogPollingPolicy> = {}): string {
  const effective = { ...DEFAULT_LOG_POLLING_POLICY, ...policy };
  const text = String(logs || "");
  if (text.length <= effective.maxLogBytesPerPoll) return text;
  return text.slice(-effective.maxLogBytesPerPoll);
}
