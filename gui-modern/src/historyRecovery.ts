import { phaseFromJobs, type ExecutionJob } from "./runJob";
import { mergeSummaries, parseSummaryObject } from "./resultParser";
import type { RunHistoryRecord, TrendPoint } from "./runHistory";

// Manager 旧版核对逻辑在本地 Agent 上找不到执行端时写入的固定错误。
// 命中它的 interrupted 是误判，可以重新探测并恢复真实终态。
const FALSE_INTERRUPT_ERROR = "历史记录对应的 Agent 不存在";

export type RecoverableHistoryRecord = RunHistoryRecord & { resultStale?: boolean };

export function isFalseInterruptedHistoryJob(job: { status?: string; error?: string } | null | undefined): boolean {
  return String(job?.status || "").toLowerCase() === "interrupted"
    && String(job?.error || "").includes(FALSE_INTERRUPT_ERROR);
}

export function needsHistoryRecovery(record: RecoverableHistoryRecord | null | undefined): boolean {
  if (!record) return false;
  if (record.resultStale) return true;
  if (String(record.status || "").toLowerCase() === "interrupted"
    && String((record as any).error || "").includes(FALSE_INTERRUPT_ERROR)) {
    return true;
  }
  return (record.jobs || []).some((job: any) => isFalseInterruptedHistoryJob(job));
}

export function hasUsableJobSummary(summary: any): boolean {
  if (!summary || typeof summary !== "object" || summary.truncated) return false;
  return Number(summary.total_steps || 0) > 0 || Object.keys(summary.steps || {}).length > 0;
}

/**
 * Rebuild the derived result fields of a control-domain history record from
 * freshly probed Agent summaries. Manager reconciliation only proves the jobs
 * finished; rows/summary/trend are last written by the browser that was open
 * during the run, so a 48h task whose page closed early would otherwise keep
 * showing its 7.5h progress in the report.
 */
export function rebuildTerminalControlRecord(
  record: RecoverableHistoryRecord,
  jobs: any[],
  trend?: TrendPoint[]
): RecoverableHistoryRecord {
  const updated: any = { ...record, jobs, updatedAt: new Date().toISOString() };
  updated.status = phaseFromJobs(jobs as ExecutionJob[]);
  const finishedTimes = jobs
    .map((job) => String(job?.finishedAt || ""))
    .filter((value) => Number.isFinite(Date.parse(value)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  if (finishedTimes.length) updated.finishedAt = finishedTimes[finishedTimes.length - 1];
  if (updated.status === "done") {
    delete updated.error;
  } else {
    const firstError = jobs.map((job) => String(job?.error || "")).find(Boolean);
    if (firstError) updated.error = firstError;
  }
  const summaries = jobs.map((job) => job?.summary);
  if (summaries.length && summaries.every(hasUsableJobSummary)) {
    const merged = mergeSummaries(summaries);
    if (merged) {
      updated.summary = merged;
      updated.rows = parseSummaryObject(merged);
    }
  }
  if (trend && trend.length) updated.trend = trend;
  // The resource snapshot only covered the period in which the page kept
  // archiving it. Mark it partial instead of leaving "collecting" on a
  // finished task; complete snapshots are left untouched.
  const monitoring = updated.monitoringSnapshot;
  if (updated.status === "done" && monitoring
    && !["completed", "partial", "failed"].includes(String(monitoring.state || ""))) {
    updated.monitoringSnapshot = { ...monitoring, state: "partial" };
    if (updated.monitoring) updated.monitoring = { ...updated.monitoring, state: "partial" };
  }
  delete updated.resultStale;
  return updated;
}
