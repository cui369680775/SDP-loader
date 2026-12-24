import type { ResultRow, RunConfig } from "./types";
import type { BusinessExecutionJob, ExecutionJob, TunnelExecutionJob, WireGuardClientsExecutionJob } from "./runJob";
import type { BusinessTrendPoint } from "./businessResult";
import type { TunnelSummary } from "./tunnelResult";
import type { MonitoringSnapshot } from "./monitoringTypes";
import type { AIStoredAnalysis } from "./analysisReport";
import type { AcceptanceVerdictRecord } from "./acceptanceReport";

const HISTORY_KEY = "quic-loader.run-history.v1";
const MAX_HISTORY = 50;

export type TrendPoint = {
  at: string;
  phase?: string;
  concurrency?: number;
  samples: number;
  success: number;
  fail: number;
  tps: number;
  avgMs: number;
  p95: number;
  p99: number;
  latencyPercentilesHidden?: boolean;
  /**
   * 同一时间桶内按步骤拆分的明细（来自 timeline.csv 的 step 行）。
   * 只有整体行（step 为空）进入 samples/tps/avgMs/p95/p99；这里保留各步骤
   * 自己的计数与分位，供结果页按接口下钻，不参与整体口径的再汇总。
   */
  steps?: TrendStepBucket[];
};

export type TrendStepBucket = {
  step: string;
  samples: number;
  success: number;
  fail: number;
  avgMs: number;
  p95: number;
  p99: number;
};

export type RunHistoryRecord = {
  id: string;
  name: string;
  status: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  mode: "local" | "remote";
  domain?: "control" | "business" | "wireguard" | "tunnel" | "composite";
  scenarioIds: string[];
  scenarioNames: string[];
  run: RunConfig;
  jobs: ExecutionJob[];
  businessJobs?: BusinessExecutionJob[];
  businessSummary?: any;
  businessTrend?: BusinessTrendPoint[];
  wireGuardClientsJobs?: WireGuardClientsExecutionJob[];
  /** Snapshot captured before client-pool cleanup changes the live job summary. */
  wireGuardClientHealthRows?: any[];
  tunnelJobs?: TunnelExecutionJob[];
  tunnelSummaries?: TunnelSummary[];
  tunnelSamples?: Array<TunnelSummary & { key: string; sampledAt: string; status: string; final?: boolean; jobId?: string }>;
  summary?: any;
  rows: ResultRow[];
  trend: TrendPoint[];
  monitoring?: {
    monitorRunId: string;
    source: string;
    state: string;
    coverage: { expected: number; reporting: number };
    lastSampleAt?: string;
    gaps: Array<{ node_id?: string; metric?: string; reason: string }>;
    alerts: Array<{ node_id: string; metric: string; threshold: number; value: number }>;
  };
  monitoringSnapshot?: MonitoringSnapshot;
  error?: string;
  execLog?: string[];
  tunnelLog?: string[];
  businessLog?: string[];
  wireGuardClientsLog?: string[];
  aiAnalysis?: AIStoredAnalysis;
  /** 验收结论快照：历史恢复与报告导出需要它还原「验收目标对照」。 */
  acceptanceVerdicts?: AcceptanceVerdictRecord[];
};

export function historySampleCount(record: RunHistoryRecord): number {
  const overall = (record.rows || []).find((row) => row.label === "overall") || record.rows?.[0];
  const controlSamples = Number(overall?.samples || 0);
  if (controlSamples > 0) return controlSamples;

  const businessSummary = record.businessSummary || {};
  const businessSamples = Number(businessSummary.total_requests || businessSummary.total || 0);
  if (businessSamples > 0) return businessSamples;

  const clients = record.wireGuardClientHealthRows?.length
    ? record.wireGuardClientHealthRows
    : (record.wireGuardClientsJobs || []).flatMap((job) => Array.isArray(job.summary?.health_clients) ? job.summary.health_clients : []);
  return clients.length;
}


// 超限时先剥离失败样本的请求/响应大字段（保留错误信息与字节数），而不是把
// 整个 summary 替换成 stub——否则恢复历史/导出历史报告会把业务层算成"未执行"。
function stripFailureSamplePayloads(value: any): any {
  if (!value || typeof value !== "object" || !Array.isArray(value.failure_samples)) return value;
  let changed = false;
  const failure_samples = value.failure_samples.map((sample: any) => {
    if (!sample || typeof sample !== "object") return sample;
    if (sample.request === undefined && sample.response === undefined) return sample;
    changed = true;
    const { request, response, ...rest } = sample;
    return {
      ...rest,
      request_bytes: request === undefined ? undefined : String(request).length,
      response_bytes: response === undefined ? undefined : String(response).length
    };
  });
  if (!changed) return value;
  return { ...value, failure_samples, failure_samples_payloads_stripped: true };
}

function compactValue(value: any, maxChars = 12000): any {
  if (value === undefined || value === null) return value;
  try {
    const originalText = JSON.stringify(value);
    if (originalText.length <= maxChars) return value;
    const stripped = stripFailureSamplePayloads(value);
    if (stripped !== value) {
      if (JSON.stringify(stripped).length <= maxChars) return stripped;
    }
    return { truncated: true, bytes: originalText.length, note: "large payload kept in task output directory" };
  } catch {
    return value;
  }
}

function compactJob<T extends { summary?: any; command?: string; error?: string }>(job: T): T {
  return {
    ...job,
    command: job.command ? String(job.command).slice(0, 500) : job.command,
    error: job.error ? String(job.error).slice(0, 1000) : job.error,
    summary: compactValue(job.summary, 8000)
  };
}

function compactRecord(record: RunHistoryRecord): RunHistoryRecord {
  const rows = record.rows || [];
  return {
    ...record,
    jobs: (record.jobs || []).map(compactJob),
    businessJobs: (record.businessJobs || []).map(compactJob),
    wireGuardClientsJobs: (record.wireGuardClientsJobs || []).map(compactJob),
    tunnelJobs: (record.tunnelJobs || []).map((job) => compactJob({ ...job, iperf3ClientLog: job.iperf3ClientLog ? "[see task output]" : job.iperf3ClientLog })),
    businessSummary: compactValue(record.businessSummary, 12000),
    wireGuardClientHealthRows: (record.wireGuardClientHealthRows || []).slice(0, 2000),
    tunnelSummaries: (record.tunnelSummaries || []).slice(-20),
    tunnelSamples: (record.tunnelSamples || []).slice(-50),
    summary: compactValue(record.summary, 12000),
    // 保留首行（overall）与尾部场景行，避免多接口场景把后面的行整段砍掉。
    rows: rows.length <= 200 ? rows : [rows[0], ...rows.slice(-199)],
    execLog: (record.execLog || []).slice(-300),
    tunnelLog: (record.tunnelLog || []).slice(-200),
    businessLog: (record.businessLog || []).slice(-240),
    wireGuardClientsLog: (record.wireGuardClientsLog || []).slice(-260),
    trend: downsampleArray(record.trend || [], 300),
    businessTrend: downsampleArray(record.businessTrend || [], 300)
    , monitoringSnapshot: record.monitoringSnapshot ? {
      ...record.monitoringSnapshot,
      series: (record.monitoringSnapshot.series || []).map((series) => ({ ...series, points: downsampleArray(series.points || [], 720) })),
      gaps: (record.monitoringSnapshot.gaps || []).slice(-100),
      alerts: (record.monitoringSnapshot.alerts || []).slice(-100)
    } : undefined
  };
}

function downsampleArray<T>(items: T[] | undefined, limit: number): T[] {
  const source = Array.isArray(items) ? items : [];
  if (source.length <= limit || limit < 2) return source.slice(0, limit);
  const out: T[] = [];
  const step = (source.length - 1) / (limit - 1);
  for (let i = 0; i < limit; i += 1) {
    out.push(source[Math.round(i * step)]);
  }
  return out;
}

function capCounterMap(value: any, limit: number): any {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const entries = Object.entries(value);
  if (entries.length <= limit) return value;
  const sorted = entries.sort((a: any, b: any) => Number(b[1] || 0) - Number(a[1] || 0));
  const kept: Record<string, any> = {};
  let other = 0;
  sorted.slice(0, Math.max(1, limit - 1)).forEach(([key, count]) => {
    kept[key] = count;
  });
  sorted.slice(Math.max(1, limit - 1)).forEach(([, count]) => {
    other += Number(count || 0);
  });
  if (other > 0) kept.other = Number(kept.other || 0) + other;
  return kept;
}

function compactSummaryForManager(value: any): any {
  if (!value || typeof value !== "object") return value;
  let summary: any = stripFailureSamplePayloads({ ...value });
  if (summary.business && typeof summary.business === "object") {
    summary.business = stripFailureSamplePayloads({ ...summary.business });
    if (summary.business.error_msg_counter) summary.business.error_msg_counter = capCounterMap(summary.business.error_msg_counter, 100);
    if (summary.business.per_step_error_msgs) {
      const capped: Record<string, any> = {};
      for (const [key, row] of Object.entries(summary.business.per_step_error_msgs)) capped[key] = capCounterMap(row, 60);
      summary.business.per_step_error_msgs = capped;
    }
  }
  if (Array.isArray(summary.failure_samples)) summary.failure_samples = summary.failure_samples.slice(0, 50).map((sample: any) => sample && typeof sample === "object" ? stripFailureSamplePayloads({ failure_samples: [sample] }).failure_samples[0] : sample);
  if (Array.isArray(summary.runtime_timeline)) summary.runtime_timeline = downsampleArray(summary.runtime_timeline, 600);
  if (summary.error_msg_counter) summary.error_msg_counter = capCounterMap(summary.error_msg_counter, 100);
  if (summary.per_step_error_msgs) {
    const capped: Record<string, any> = {};
    for (const [key, row] of Object.entries(summary.per_step_error_msgs)) capped[key] = capCounterMap(row, 60);
    summary.per_step_error_msgs = capped;
  }
  if (summary.per_step_errors) {
    const capped: Record<string, any> = {};
    for (const [key, row] of Object.entries(summary.per_step_errors)) capped[key] = capCounterMap(row, 60);
    summary.per_step_errors = capped;
  }
  try {
    if (JSON.stringify(summary).length > 400000) {
      if (Array.isArray(summary.runtime_timeline)) summary.runtime_timeline = downsampleArray(summary.runtime_timeline, 120);
      delete summary.failure_samples;
      if (summary.business) delete summary.business.failure_samples;
    }
  } catch {
    // Keep the summary; JSON serialization failure will be reported by the caller.
  }
  return summary;
}

function compactJobSummaryForManager<T extends { summary?: any; command?: string; error?: string }>(job: T): T {
  return {
    ...job,
    command: job.command ? String(job.command).slice(0, 500) : job.command,
    error: job.error ? String(job.error).slice(0, 1000) : job.error,
    summary: compactSummaryForManager(job.summary)
  };
}

/** Bounded copy used for Manager history sync; avoids shipping full raw timelines and logs on every poll. */
export function compactHistoryRecordForManager(record: RunHistoryRecord): RunHistoryRecord {
  const rows = record.rows || [];
  const snapshot = record.monitoringSnapshot ? {
    ...record.monitoringSnapshot,
    series: (record.monitoringSnapshot.series || []).map((series) => ({
      ...series,
      points: downsampleArray(series.points || [], 720)
    })),
    gaps: (record.monitoringSnapshot.gaps || []).slice(-100),
    alerts: (record.monitoringSnapshot.alerts || []).slice(-100)
  } : undefined;
  return {
    ...record,
    jobs: (record.jobs || []).map(compactJobSummaryForManager),
    businessJobs: (record.businessJobs || []).map(compactJobSummaryForManager),
    wireGuardClientsJobs: (record.wireGuardClientsJobs || []).map(compactJobSummaryForManager),
    tunnelJobs: (record.tunnelJobs || []).map((job) => compactJobSummaryForManager({
      ...job,
      iperf3ClientLog: job.iperf3ClientLog ? "[see task output]" : job.iperf3ClientLog
    })),
    businessSummary: compactSummaryForManager(record.businessSummary),
    summary: compactSummaryForManager(record.summary),
    rows: rows.length <= 400 ? rows : [rows[0], ...rows.slice(-399)],
    trend: downsampleArray(record.trend || [], 1200),
    businessTrend: downsampleArray(record.businessTrend || [], 1200),
    execLog: (record.execLog || []).slice(-300),
    tunnelLog: (record.tunnelLog || []).slice(-200),
    businessLog: (record.businessLog || []).slice(-240),
    wireGuardClientsLog: (record.wireGuardClientsLog || []).slice(-260),
    tunnelSummaries: downsampleArray(record.tunnelSummaries || [], 50),
    tunnelSamples: downsampleArray(record.tunnelSamples || [], 200),
    wireGuardClientHealthRows: (record.wireGuardClientHealthRows || []).slice(0, 30),
    monitoringSnapshot: snapshot
  };
}

function readAll(): RunHistoryRecord[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// localStorage 对同源约 5MB，而一条带监控快照的历史记录就能到几百 KB：50 条
// 上限与每序列 720 点不可调和，原始实现只降级一次且不清 monitoringSnapshot，
// 于是配额必然溢出，失败被 console.warn 吞掉，用户看到的是"历史凭空消失"。
// 这里按"丢大块、保元信息"的顺序逐级降级，每一级都真删掉最大的体积来源。
export type RunHistoryWriteResult =
  | { ok: true; degraded: 0 }
  | { ok: true; degraded: 1 | 2 }
  | { ok: false; degraded: 3 };

function degradedRecords(records: RunHistoryRecord[], level: 1 | 2): RunHistoryRecord[] {
  if (level === 1) {
    return records.slice(0, 20).map((record) => ({
      ...record,
      businessSummary: undefined,
      summary: undefined,
      rows: [],
      trend: [],
      businessTrend: [],
      tunnelSummaries: [],
      tunnelSamples: [],
      wireGuardClientHealthRows: (record.wireGuardClientHealthRows || []).slice(0, 200),
      // 监控快照是单条记录里最大的块（20 序列 × 720 点），第一级就必须让位；
      // 完整数据仍在 Manager 侧 run-history.json 中。
      monitoringSnapshot: undefined,
      jobs: (record.jobs || []).map((job) => ({ ...job, summary: undefined })),
      businessJobs: (record.businessJobs || []).map((job) => ({ ...job, summary: undefined })),
      wireGuardClientsJobs: (record.wireGuardClientsJobs || []).map((job) => ({ ...job, summary: undefined })),
      tunnelJobs: (record.tunnelJobs || []).map((job) => ({ ...job, summary: undefined, iperf3ClientLog: undefined }))
    }));
  }
  return records.slice(0, 5).map((record) => ({
    id: record.id,
    name: record.name,
    status: record.status,
    mode: record.mode,
    domain: record.domain,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    finishedAt: record.finishedAt,
    scenarioIds: (record.scenarioIds || []).slice(0, 20),
    scenarioNames: (record.scenarioNames || []).slice(0, 20),
    run: record.run,
    jobs: [],
    rows: [],
    trend: [],
    businessTrend: []
  }));
}

export function writeRunHistory(records: RunHistoryRecord[]): RunHistoryWriteResult {
  const compacted = records.slice(0, MAX_HISTORY).map(compactRecord);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(compacted));
    return { ok: true, degraded: 0 };
  } catch {
    // 第一级：丢掉体积最大的监控快照与行级明细。
  }
  for (const level of [1, 2] as const) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(degradedRecords(compacted, level)));
      return { ok: true, degraded: level };
    } catch {
      // 继续降级。
    }
  }
  console.warn("压测历史超出浏览器存储配额，已降级到最简元信息；完整记录仍保存在 Manager 侧");
  return { ok: false, degraded: 3 };
}

// Manager 不可用或本地存储降级时，历史列表要"合并"而不是"替换"：
// 本地 localStorage 有配额降级（超出时 50→20→5 条），一旦整表替换掉 Manager
// 侧完整列表，用户在历史对比里已选的记录会凭空消失、对比区不再渲染，导出按钮
// 看起来"点了没反应"。current 里已有的记录一律保留，只补入本地新增/更新的条目。
export function mergeHistoryRecords(current: RunHistoryRecord[], incoming: RunHistoryRecord[]): RunHistoryRecord[] {
  const byId = new Map<string, RunHistoryRecord>();
  for (const record of current || []) {
    if (record?.id) byId.set(record.id, record);
  }
  for (const record of incoming || []) {
    if (!record?.id) continue;
    const prev = byId.get(record.id);
    byId.set(record.id, prev && new Date(prev.updatedAt || prev.startedAt || 0).getTime() > new Date(record.updatedAt || record.startedAt || 0).getTime() ? prev : record);
  }
  return Array.from(byId.values()).sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
}

export function listRunHistory(): RunHistoryRecord[] {
  return readAll().sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
}

export function saveRunHistory(record: RunHistoryRecord): void {
  const records = readAll().filter((item) => item.id !== record.id);
  writeRunHistory([record, ...records]);
}

export function updateRunHistory(id: string, patch: Partial<RunHistoryRecord>): RunHistoryRecord | null {
  const records = readAll();
  const index = records.findIndex((item) => item.id === id);
  if (index < 0) return null;
  const next = { ...records[index], ...patch, updatedAt: new Date().toISOString() };
  records[index] = next;
  writeRunHistory(records);
  return next;
}

export function deleteRunHistory(id: string): void {
  writeRunHistory(readAll().filter((item) => item.id !== id));
}

export function clearRunHistory(): void {
  writeRunHistory([]);
}

/**
 * at 是采样时刻。实时压测时不传（用当前时间），但导入历史 summary 时必须传
 * 运行时间：否则「趋势采样」页签会把导入那一刻当成采样时刻，显示一个
 * 与压测无关的日期。
 */
export function buildTrendPoint(rows: ResultRow[], at?: string): TrendPoint | null {
  const overall = rows.find((row) => row.label === "overall") || rows[0];
  if (!overall) return null;
  return {
    at: at || new Date().toISOString(),
    samples: overall.samples,
    success: overall.success,
    fail: overall.fail,
    tps: overall.tps,
    avgMs: overall.avgMs,
    p95: overall.p95,
    p99: overall.p99,
    latencyPercentilesHidden: Boolean(overall.latencyPercentilesHidden)
  };
}

export function appendTrendPoint(existing: TrendPoint[], point: TrendPoint | null): TrendPoint[] {
  if (!point) return existing;
  const prev = existing[existing.length - 1];
  if (prev && prev.samples === point.samples && prev.success === point.success && prev.fail === point.fail && prev.tps === point.tps) {
    return existing;
  }
  return [...existing, point].slice(-2000);
}
