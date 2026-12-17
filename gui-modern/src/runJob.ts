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
  statusSyncFailures?: number;
  summary?: any;
  journeyDebug?: any;
};

export type TunnelExecutionJob = {
  kind: "tunnel";
  agentId: string;
  label: string;
  baseUrl: string;
  jobId: string;
  namespace?: string;
  port?: number;
  status: string;
  startedAt?: string;
  localStartedAtMs?: number;
  finishedAt?: string;
  durationSec?: number;
  command?: string;
  outputDir?: string;
  error?: string;
  statusSyncFailures?: number;
  summary?: any;
  iperf3ClientLog?: string;
  iperf3ClientLogPath?: string;
  iperf3ClientLogTruncated?: boolean;
};

/**
 * React state updates are not visible synchronously. A terminal retry starts in
 * the same stack as setTunnelRunning(false), so it must be allowed through even
 * though the current closure still reads the previous running value.
 */
export function tunnelStartGuardAllows(running: boolean, terminalRetry = false): boolean {
  return !running || terminalRetry;
}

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
  loadMode?: boolean;
  phaseName?: string;
  phaseId?: string;
  outputDir?: string;
  command?: string;
  error?: string;
  statusSyncFailures?: number;
  summary?: any;
  poolSnapshot?: {
    alive_clients?: number;
    ready_clients?: number;
    client_count?: number;
    expired?: boolean;
    // Pool metadata owned by the Agent: how many context/CSV rows this pool has
    // already consumed. The GUI must read it back after a top-up, otherwise the
    // next top-up re-slices rows that are already in use.
    context_start?: number;
    context_end?: number;
  };
};

export type WireGuardClientsExecutionJob = {
  kind: "wireguard_clients";
  agentId: string;
  label: string;
  baseUrl: string;
  jobId: string;
  status: string;
	startedAt?: string;
	finishedAt?: string;
  plannedClients?: number;
  contextStart?: number;
  contextEnd?: number;
  contextRows?: number;
  command?: string;
  outputDir?: string;
  error?: string;
  statusSyncFailures?: number;
  summary?: any;
  poolSnapshot?: {
    alive_clients?: number;
    ready_clients?: number;
    client_count?: number;
    expired?: boolean;
    // Pool metadata owned by the Agent: how many context/CSV rows this pool has
    // already consumed. The GUI must read it back after a top-up, otherwise the
    // next top-up re-slices rows that are already in use.
    context_start?: number;
    context_end?: number;
  };
};

export type WireGuardObserveExecutionJob = {
  agentId: string;
  parentJobId: string;
  label: string;
  baseUrl: string;
  jobId: string;
  status: string;
  startedAt?: string;
  finishedAt?: string;
  summary?: any;
};

export function findWireGuardObserveJob(
  observations: readonly WireGuardObserveExecutionJob[],
  clientJob: Pick<WireGuardClientsExecutionJob, "agentId" | "jobId">
): WireGuardObserveExecutionJob | undefined {
  return observations.find((observeJob) => (
    observeJob.agentId === clientJob.agentId && observeJob.parentJobId === clientJob.jobId
  ));
}

export type RunPhase = "idle" | "starting" | "running" | "stopping" | "done" | "failed" | "stopped";

export function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
}

export function normalizePrecheckConcurrency(value: unknown): number {
  return Math.max(1, Math.floor(Number(value) || 1));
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
  // The total is a hard cap. Agents whose weighted share rounds to zero must
  // remain idle instead of creating an extra user and inflating concurrency.
  return base;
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

export function splitRpsByClientCount(totalRps: number, clientCounts: number[]): number[] {
  if (!clientCounts.length) return [];
  const safeRps = Math.max(0, Number(totalRps) || 0);
  const safeCounts = clientCounts.map((count) => Math.max(0, Number(count) || 0));
  const totalClients = safeCounts.reduce((sum, count) => sum + count, 0);
  if (totalClients <= 0 || safeRps <= 0) return safeCounts.map(() => 0);
  return safeCounts.map((count) => safeRps * count / totalClients);
}

export function buildAgentPlanRequests(plan: UnifiedLoadPlan, agents: AgentAllocation[]): AgentPlanRequest[] {
  return partitionPlanForAgents(plan, agents);
}

export function isTerminalJobStatus(status: string): boolean {
  const v = String(status || "").trim().toLowerCase();
  // interrupted 是 Manager 对账（≥15min 无轮询）写入的终态：不识别它会把已中断
  // 的任务恢复成 running，轮询与阶段判断永远收不了尾。
  return ["done", "failed", "stopped", "completed", "complete", "success", "succeeded", "error", "interrupted"].includes(v);
}

/**
 * Agent（Go）未结束的任务会返回零时间 finished_at（"0001-01-01T00:00:00Z"），
 * 它是 truthy 字符串，若直接透传会导致 elapsed 计算为负并被钳到 0，
 * 进度/耗时全冻住。统一归一化：缺失、非法或早于 1970 的都视为“未结束”。
 */
export function normalizeFinishedAt(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return text;
}

export function agentCanRunLoad(agent: { allowed_roles?: string[] }): boolean {
  const roles = Array.isArray(agent.allowed_roles)
    ? agent.allowed_roles.map((role) => String(role || "").trim().toLowerCase()).filter(Boolean)
    : [];
  // Empty roles preserve compatibility with Agents registered before role
  // policy was introduced. An explicit policy must opt into load generation.
  return roles.length === 0 || roles.includes("load_generator");
}

export function agentLoadRoleReason(agent: { allowed_roles?: string[] }): string {
  return agentCanRunLoad(agent)
    ? ""
    : "该 Agent 已明确限制为非压测用途（缺少 load_generator 角色）";
}

export function guardWireGuardLoadCompletion(
  job: Pick<BusinessExecutionJob, "strategy" | "loadMode" | "durationSec" | "startedAt">,
  status: string,
  summary?: any,
  finishedAt?: string,
  nowMs = Date.now()
): { status: string; error?: string; completedAt?: string; acceptedAfterDeadline?: boolean } {
  const normalizedStatus = String(status || "").trim().toLowerCase();
  if (job.strategy !== "wireguard_namespace" || job.loadMode !== true || normalizedStatus !== "done") {
    return { status };
  }

  const plannedDurationSec = Number(job.durationSec || summary?.planned_duration_sec || 0);
  if (!Number.isFinite(plannedDurationSec) || plannedDurationSec <= 0) {
    return { status };
  }

  const startedMs = Date.parse(String(job.startedAt || ""));
  const reportedFinishedAt = normalizeFinishedAt(finishedAt) || normalizeFinishedAt(summary?.finished_at);
  const endedMs = reportedFinishedAt ? Date.parse(String(reportedFinishedAt)) : nowMs;
  const timestampElapsedMs = Number.isFinite(startedMs) && Number.isFinite(endedMs)
    ? Math.max(0, endedMs - startedMs)
    : 0;
  const reportedElapsedMs = Number(summary?.elapsed_sec) * 1000;
  const elapsedMs = Math.max(timestampElapsedMs, Number.isFinite(reportedElapsedMs) ? Math.max(0, reportedElapsedMs) : 0);
  if (!Number.isFinite(startedMs) && !Number.isFinite(reportedElapsedMs)) {
    // Agent 没有提供开始时间或 elapsed 时，不能把一次误报 done 当成失败。
    // 先保持运行态，后续轮询仍有机会拿到完整的运行证据。
    return { status: "running" };
  }

  // 一秒容差覆盖轮询间隔和时钟偏差，但不会接受只执行首轮请求的旧状态。
  if (elapsedMs + 1000 >= plannedDurationSec * 1000) {
    return { status };
  }

  // 某些旧 Agent 会在首轮请求完成后永久保留 done。前端必须等到本次
  // 配置时长真正走完后才放行这个终态，否则任务会在启动后立即结束。
  const wallElapsedMs = Number.isFinite(startedMs) ? Math.max(0, nowMs - startedMs) : 0;
  if (wallElapsedMs + 1000 >= plannedDurationSec * 1000) {
    return { status, completedAt: new Date(nowMs).toISOString(), acceptedAfterDeadline: true };
  }

  // namespace 压测可能在首轮请求完成时短暂报告 done。这里必须继续轮询，
  // 否则前端会立即清理计时器并把本次 60 秒压测写成一条错误终态记录。
  return { status: "running" };
}

export type RealBusinessDeadlineBudgetInput = {
  plannedDurationSec: number;
  remotePullSec: number;
  needsTunnel: boolean;
  requestTimeoutSec?: number;
  readyTimeoutSec?: number;
};

export type RealBusinessDeadlineBudget = {
  plannedDurationSec: number;
  initializationGraceSec: number;
  pullGraceSec: number;
  totalSec: number;
};

export function realBusinessDeadlineBudget(input: RealBusinessDeadlineBudgetInput): RealBusinessDeadlineBudget {
  const plannedDurationSec = Math.max(1, Number(input.plannedDurationSec) || 0);
  const remotePullSec = Math.max(1, Number(input.remotePullSec) || 0);
  const requestTimeoutSec = Math.max(1, Number(input.requestTimeoutSec) || 30);
  const readyTimeoutSec = Math.max(requestTimeoutSec, Number(input.readyTimeoutSec) || 0);
  const initializationGraceSec = input.needsTunnel
    ? Math.max(35, requestTimeoutSec + 5, readyTimeoutSec + 5)
    : 0;
  const pullGraceSec = Math.max(30, remotePullSec * 3);

  return {
    plannedDurationSec,
    initializationGraceSec,
    pullGraceSec,
    totalSec: plannedDurationSec + initializationGraceSec + pullGraceSec
  };
}

export function summarizeJobTiming(
  jobs: Array<{ status: string; startedAt?: string; finishedAt?: string; durationSec?: number; localStartedAtMs?: number; summary?: { elapsed_sec?: number } }>,
  nowMs = Date.now()
): { elapsedSec: number; plannedSec: number; remainingSec: number; running: boolean } {
  if (!jobs.length) return { elapsedSec: 0, plannedSec: 0, remainingSec: 0, running: false };
  const runningJobs = jobs.filter((job) => !isTerminalJobStatus(job.status));
  const source = runningJobs.length ? runningJobs : jobs;
  const plannedSec = Math.max(0, ...source.map((job) => Number(job.durationSec || 0)));
  const elapsedSec = Math.max(0, ...source.map((job) => {
    // Go 零时间 finished_at 已在入库时清洗，这里再归一化一次兜底（历史记录/旧状态可能残留）
    const finishedAt = normalizeFinishedAt(job.finishedAt);
    const reportedElapsed = Number(job.summary?.elapsed_sec);
    if (isTerminalJobStatus(job.status) && Number.isFinite(reportedElapsed) && reportedElapsed > 0) {
      return Math.floor(reportedElapsed);
    }
    if (isTerminalJobStatus(job.status) && !finishedAt) return plannedSec;
    // 优先使用本地启动时间戳计算运行中耗时，避免远程 Agent 时钟超前导致 endMs < startMs 锁死在 0 秒
    if (job.localStartedAtMs && !finishedAt && Number.isFinite(job.localStartedAtMs)) {
      return Math.max(0, Math.floor((nowMs - job.localStartedAtMs) / 1000));
    }
    const startMs = new Date(job.startedAt || "").getTime();
    const endMs = finishedAt ? new Date(finishedAt).getTime() : nowMs;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
    if (endMs < startMs) {
      // 跨机时钟漂移容错：如果还在运行中，使用本地启动时间或当前时间进行保底计算
      if (!finishedAt) {
        const baseStart = job.localStartedAtMs && Number.isFinite(job.localStartedAtMs) ? job.localStartedAtMs : (Number.isFinite(startMs) ? startMs : nowMs);
        return Math.max(0, Math.floor((nowMs - baseStart) / 1000));
      }
      // 已结束任务若因跨机时钟漂移导致 endMs < startMs，done 状态回退至计划时长，有本地打点则使用本地时长
      if (job.localStartedAtMs && Number.isFinite(job.localStartedAtMs)) {
        return Math.max(0, Math.floor((endMs - job.localStartedAtMs) / 1000));
      }
      if (job.status === "done" && plannedSec > 0) {
        return plannedSec;
      }
      return 0;
    }
    return Math.floor((endMs - startMs) / 1000);
  }));
  return {
    elapsedSec,
    plannedSec,
    remainingSec: runningJobs.length && plannedSec > 0 ? Math.max(0, plannedSec - elapsedSec) : 0,
    running: runningJobs.length > 0
  };
}

export function isTransientAgentPollingError(error: unknown): boolean {
  const detail = String(error instanceof Error ? error.message : error || "").toLowerCase();
  return [
    "http 502",
    "timed out waiting for reverse agent",
    "timed out queueing command for reverse agent",
    "reverse agent session heartbeat timed out",
    "is not connected",
    "failed to fetch",
    "network request failed",
    "context deadline exceeded",
    "client.timeout exceeded",
    "i/o timeout",
    "网络请求超时",
    "请求超时"
  ].some((marker) => detail.includes(marker));
}

export type TransientPollingFallback = {
  status: string;
  statusSyncFailures: number;
  error: string;
};

/**
 * transientPollingFallback decides what a job looks like after one status
 * request failed with a failure the link recovers from on its own: reverse
 * channel jitter, a reconnect, or a busy node (a line-rate tunnel test makes
 * status requests queue past the proxy timeout). The job keeps running on the
 * Agent and the next successful poll overwrites the notice.
 *
 * Returns null when the caller must decide instead: a terminal job is left
 * untouched, a still-running one fails. Every status poller shares this rule --
 * tunnel polling used to skip it, so a single 30s proxy timeout flipped a run
 * that had already finished back to "failed" and surfaced as a connection-fault
 * diagnosis after the test completed.
 */
export function transientPollingFallback(
  job: { status: string; statusSyncFailures?: number },
  error: unknown,
  notice: (attempt: number, detail: string) => string
): TransientPollingFallback | null {
  if (isTerminalJobStatus(job.status) || !isTransientAgentPollingError(error)) return null;
  const statusSyncFailures = Number(job.statusSyncFailures || 0) + 1;
  return {
    status: job.status === "starting" ? "running" : job.status,
    statusSyncFailures,
    error: notice(statusSyncFailures, String((error as Error)?.message ?? error))
  };
}

export function phaseFromJobs(jobs: ExecutionJob[]): RunPhase {
  if (!jobs.length) return "idle";
  const normalizePhaseStatus = (s: unknown) => {
    const v = String(s || "").trim().toLowerCase();
    if (v === "completed" || v === "complete" || v === "success" || v === "succeeded") return "done";
    if (v === "error" || v === "fail" || v === "failure") return "failed";
    if (v === "cancelled" || v === "canceled") return "stopped";
    if (v === "interrupted") return "stopped";
    return v;
  };
  const statuses = jobs.map((job) => normalizePhaseStatus(job.status));
  if (statuses.some((status) => status === "failed")) return "failed";
  if (statuses.some((status) => status === "stopped")) return "stopped";
  if (statuses.every((status) => status === "done")) return "done";
  if (statuses.some((status) => status === "stopping")) return "stopping";
  return "running";
}

export function phaseFromJobsDuringPoll(jobs: ExecutionJob[], holdTerminalPhase: boolean): RunPhase {
  if (holdTerminalPhase && jobs.length && jobs.every((job) => isTerminalJobStatus(job.status))) {
    return "running";
  }
  return phaseFromJobs(jobs);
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
