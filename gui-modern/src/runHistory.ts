import type { ResultRow, RunConfig } from "./types";
import type { BusinessExecutionJob, ExecutionJob, TunnelExecutionJob, WireGuardClientsExecutionJob } from "./runJob";
import type { BusinessTrendPoint } from "./businessResult";
import type { TunnelSummary } from "./tunnelResult";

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
};

export type RunHistoryRecord = {
  id: string;
  name: string;
  status: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  mode: "local" | "remote";
  scenarioIds: string[];
  scenarioNames: string[];
  run: RunConfig;
  jobs: ExecutionJob[];
  businessJobs?: BusinessExecutionJob[];
  businessSummary?: any;
  businessTrend?: BusinessTrendPoint[];
  wireGuardClientsJobs?: WireGuardClientsExecutionJob[];
  tunnelJobs?: TunnelExecutionJob[];
  tunnelSummaries?: TunnelSummary[];
  tunnelSamples?: Array<TunnelSummary & { key: string; sampledAt: string; status: string; final?: boolean; jobId?: string }>;
  summary?: any;
  rows: ResultRow[];
  trend: TrendPoint[];
  error?: string;
};


function compactValue(value: any, maxChars = 12000): any {
  if (value === undefined || value === null) return value;
  try {
    const text = JSON.stringify(value);
    if (text.length <= maxChars) return value;
    return { truncated: true, bytes: text.length, note: "large payload kept in task output directory" };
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
  return {
    ...record,
    jobs: (record.jobs || []).map(compactJob),
    businessJobs: (record.businessJobs || []).map(compactJob),
    wireGuardClientsJobs: (record.wireGuardClientsJobs || []).map(compactJob),
    tunnelJobs: (record.tunnelJobs || []).map((job) => compactJob({ ...job, iperf3ClientLog: job.iperf3ClientLog ? "[see task output]" : job.iperf3ClientLog })),
    businessSummary: compactValue(record.businessSummary, 12000),
    tunnelSummaries: (record.tunnelSummaries || []).slice(-20),
    tunnelSamples: (record.tunnelSamples || []).slice(-50),
    summary: compactValue(record.summary, 12000),
    rows: (record.rows || []).slice(0, 200),
    trend: (record.trend || []).slice(-300),
    businessTrend: (record.businessTrend || []).slice(-300)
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

function writeAll(records: RunHistoryRecord[]): void {
  const compacted = records.slice(0, MAX_HISTORY).map(compactRecord);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(compacted));
  } catch {
    const minimal = compacted.slice(0, 20).map((record) => ({
      ...record,
      businessSummary: undefined,
      summary: undefined,
      rows: [],
      trend: [],
      businessTrend: [],
      tunnelSummaries: [],
      tunnelSamples: [],
      jobs: (record.jobs || []).map((job) => ({ ...job, summary: undefined })),
      businessJobs: (record.businessJobs || []).map((job) => ({ ...job, summary: undefined })),
      wireGuardClientsJobs: (record.wireGuardClientsJobs || []).map((job) => ({ ...job, summary: undefined })),
      tunnelJobs: (record.tunnelJobs || []).map((job) => ({ ...job, summary: undefined, iperf3ClientLog: undefined }))
    }));
    localStorage.setItem(HISTORY_KEY, JSON.stringify(minimal));
  }
}

export function listRunHistory(): RunHistoryRecord[] {
  return readAll().sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
}

export function saveRunHistory(record: RunHistoryRecord): void {
  const records = readAll().filter((item) => item.id !== record.id);
  writeAll([record, ...records]);
}

export function updateRunHistory(id: string, patch: Partial<RunHistoryRecord>): RunHistoryRecord | null {
  const records = readAll();
  const index = records.findIndex((item) => item.id === id);
  if (index < 0) return null;
  const next = { ...records[index], ...patch, updatedAt: new Date().toISOString() };
  records[index] = next;
  writeAll(records);
  return next;
}

export function deleteRunHistory(id: string): void {
  writeAll(readAll().filter((item) => item.id !== id));
}

export function clearRunHistory(): void {
  writeAll([]);
}

export function buildTrendPoint(rows: ResultRow[]): TrendPoint | null {
  const overall = rows.find((row) => row.label === "overall") || rows[0];
  if (!overall) return null;
  return {
    at: new Date().toISOString(),
    samples: overall.samples,
    success: overall.success,
    fail: overall.fail,
    tps: overall.tps,
    avgMs: overall.avgMs,
    p95: overall.p95,
    p99: overall.p99,
    latencyPercentilesHidden: Boolean(overall.latencyPercentilesHidden || overall.fail > 0)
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
