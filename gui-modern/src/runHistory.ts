import type { ResultRow, RunConfig } from "./types";
import type { BusinessExecutionJob, ExecutionJob, TunnelExecutionJob } from "./runJob";
import type { BusinessTrendPoint } from "./businessResult";
import type { TunnelSummary } from "./tunnelResult";

const HISTORY_KEY = "quic-loader.run-history.v1";
const MAX_HISTORY = 100;

export type TrendPoint = {
  at: string;
  samples: number;
  success: number;
  fail: number;
  tps: number;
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
  scenarioIds: string[];
  scenarioNames: string[];
  run: RunConfig;
  jobs: ExecutionJob[];
  businessJobs?: BusinessExecutionJob[];
  businessSummary?: any;
  businessTrend?: BusinessTrendPoint[];
  tunnelJobs?: TunnelExecutionJob[];
  tunnelSummaries?: TunnelSummary[];
  tunnelSamples?: Array<TunnelSummary & { key: string; sampledAt: string; status: string; final?: boolean; jobId?: string }>;
  summary?: any;
  rows: ResultRow[];
  trend: TrendPoint[];
  error?: string;
};

function readAll(): RunHistoryRecord[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(records: RunHistoryRecord[]): void {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(records.slice(0, MAX_HISTORY)));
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
    p95: overall.p95,
    p99: overall.p99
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
