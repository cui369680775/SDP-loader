import type { ResultRow } from "./types";
import { latencyStatsFromHistogram, mergeHistograms } from "./latencyStats";

export type SummaryFile = {
  total_steps: number;
  successful_steps: number;
  failed_steps: number;
  overall_rps: number;
  overall_p50_ms?: number;
  overall_avg_ms?: number;
  overall_p95_ms: number;
  overall_p99_ms: number;
  steps: Record<string, { count: number; success: number; fail: number; rps: number; p50_ms?: number; avg_ms?: number; p95_ms: number; p99_ms: number }>;
  per_step_errors?: Record<string, Record<string, number>>;
  per_step_error_msgs?: Record<string, Record<string, number>>;
  error_type_counter?: Record<string, number>;
  error_msg_counter?: Record<string, number>;
  failure_samples?: Array<Record<string, any>>;
  target_duration_sec?: number;
};

function numberValue(value: unknown): number {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n : 0;
}

function roundNumber(value: unknown, digits = 2): number {
  const n = numberValue(value);
  return Number(n.toFixed(digits));
}

export function calculateErrorRate(samples: unknown, fail: unknown): number {
  const total = numberValue(samples);
  return total > 0 ? roundNumber((numberValue(fail) / total) * 100) : 0;
}

export function normalizeResultRowMetrics(row: ResultRow): ResultRow {
  const samples = numberValue(row.samples);
  const success = numberValue(row.success);
  const fail = numberValue(row.fail);
  const hidePercentiles = Boolean(row.latencyPercentilesHidden) || success < 20;
  return {
    ...row,
    samples,
    success,
    fail,
    avgMs: roundNumber(row.avgMs),
    errorRate: calculateErrorRate(samples, fail),
    tps: roundNumber(row.tps),
    p95: hidePercentiles ? 0 : roundNumber(row.p95),
    p99: hidePercentiles ? 0 : roundNumber(row.p99),
    latencyPercentilesHidden: hidePercentiles
  };
}

export function aggregateResultRows(key: string, label: string, rows: ResultRow[]): ResultRow {
  const out: ResultRow = {
    key,
    label,
    samples: 0,
    success: 0,
    fail: 0,
    avgMs: 0,
    minMs: 0,
    maxMs: 0,
    stddev: 0,
    errorRate: 0,
    tps: 0,
    p95: 0,
    p99: 0
  };
  let avgWeightedSum = 0;
  let p95WeightedSum = 0;
  let p99WeightedSum = 0;
  for (const row of rows) {
    const samples = numberValue(row.samples);
    out.samples += samples;
    out.success += numberValue(row.success);
    out.fail += numberValue(row.fail);
    out.tps += numberValue(row.tps);
    avgWeightedSum += numberValue(row.avgMs) * samples;
    p95WeightedSum += numberValue(row.p95) * samples;
    p99WeightedSum += numberValue(row.p99) * samples;
    out.latencyPercentilesHidden = Boolean(out.latencyPercentilesHidden || row.latencyPercentilesHidden);
  }
  out.avgMs = out.samples > 0 ? avgWeightedSum / out.samples : 0;
  // 有步骤直方图时合并直方图重算真实分位数；加权平均只作无直方图时的回退。
  const mergedHistogram = mergeHistograms(rows.map((row) => row.histogramSuccess));
  if (mergedHistogram) {
    const stats = latencyStatsFromHistogram("successful_samples", mergedHistogram, out.avgMs);
    out.p95 = stats.p95Ms;
    out.p99 = stats.p99Ms;
    // 向上层继续传递：总体行 = 各场景行直方图的再合并。
    out.histogramSuccess = mergedHistogram;
  } else {
    out.p95 = out.samples > 0 ? p95WeightedSum / out.samples : 0;
    out.p99 = out.samples > 0 ? p99WeightedSum / out.samples : 0;
  }
  return normalizeResultRowMetrics(out);
}

export function parseSummaryObject(summary: any): ResultRow[] {
  if (!summary || typeof summary !== "object") return [];
  const stepRows: ResultRow[] = [];
  const steps = summary.steps || {};
  for (const [name, value] of Object.entries(steps)) {
    const v = value as Record<string, any>;
    stepRows.push(normalizeResultRowMetrics({
      key: name,
      label: name,
      samples: Number(v.count || 0),
      success: Number(v.success || 0),
      fail: Number(v.fail || 0),
      avgMs: Number(v.latency_success?.avg_ms ?? v.avg_ms ?? 0),
      minMs: 0,
      maxMs: 0,
      stddev: 0,
      errorRate: 0,
      tps: Number(Number(v.rps || 0).toFixed(2)),
      p95: Number(v.latency_success?.p95_ms ?? v.p95_ms ?? 0),
      p99: Number(v.latency_success?.p99_ms ?? v.p99_ms ?? 0),
      histogramSuccess: readHistogram(v, "latency_histogram_success"),
      latencyPercentilesHidden: false
    }));
  }
  const backendOverall = normalizeResultRowMetrics({
    key: "overall",
    label: "overall",
    samples: Number(summary.total_steps || 0),
    success: Number(summary.successful_steps || 0),
    fail: Number(summary.failed_steps || 0),
    avgMs: Number(summary.latency_success?.avg_ms ?? summary.overall_avg_ms ?? 0),
    minMs: 0,
    maxMs: 0,
    stddev: 0,
    errorRate: 0,
    tps: Number(Number(summary.overall_rps || 0).toFixed(2)),
    p95: Number(summary.latency_success?.p95_ms ?? summary.overall_p95_ms ?? 0),
    p99: Number(summary.latency_success?.p99_ms ?? summary.overall_p99_ms ?? 0),
    latencyPercentilesHidden: false
  });
  const overall = backendOverall.samples > 0 ? backendOverall : (stepRows.length ? aggregateResultRows("overall", "overall", stepRows) : backendOverall);
  return [overall, ...stepRows];
}

function readHistogram(raw: any, key: string) {
  const value = raw?.[key];
  if (!value || value.unit !== "ms" || !Array.isArray(value.buckets)) return undefined;
  return {
    unit: "ms" as const,
    buckets: value.buckets.map((bucket: any) => ({ le: numberValue(bucket.le), count: numberValue(bucket.count) })),
    overflowCount: numberValue(value.overflow_count ?? value.overflowCount)
  };
}

function applyMergedLatency(raw: any, successItems: any[], allTimedItems: any[], successAverage: number, allTimedAverage: number) {
  const successHistogram = mergeHistograms(successItems);
  const allTimedHistogram = mergeHistograms(allTimedItems);
  if (successHistogram) {
    const stats = latencyStatsFromHistogram("successful_samples", successHistogram, successAverage);
    raw.latency_histogram_success = { unit: "ms", buckets: successHistogram.buckets, overflow_count: successHistogram.overflowCount };
    raw.latency_success = { samples: stats.samples, avg_ms: stats.avgMs, p50_ms: stats.p50Ms, p90_ms: stats.p90Ms, p95_ms: stats.p95Ms, p99_ms: stats.p99Ms, max_ms: stats.maxMs };
    raw.p50_ms = stats.p50Ms; raw.p95_ms = stats.p95Ms; raw.p99_ms = stats.p99Ms;
  }
  if (allTimedHistogram) {
    const stats = latencyStatsFromHistogram("all_timed_samples", allTimedHistogram, allTimedAverage);
    raw.latency_histogram_all_timed = { unit: "ms", buckets: allTimedHistogram.buckets, overflow_count: allTimedHistogram.overflowCount };
    raw.latency_all_timed = { samples: stats.samples, avg_ms: stats.avgMs, p50_ms: stats.p50Ms, p90_ms: stats.p90Ms, p95_ms: stats.p95Ms, p99_ms: stats.p99Ms, max_ms: stats.maxMs };
  }
}
export function mergeSummaries(summaries: any[]): any {
  const valid = summaries.filter((item) => item && typeof item === "object");
  if (!valid.length) return null;
  const merged: any = {
    total_steps: 0,
    successful_steps: 0,
    failed_steps: 0,
    overall_rps: 0,
    // 多 Agent 并行执行：合并口径取最大墙钟，供 elapsed 回退链使用。
    elapsed_sec: 0,
    overall_p50_ms: 0,
    overall_avg_ms: 0,
    overall_p95_ms: 0,
    overall_p99_ms: 0,
    steps: {},
    per_step_errors: {},
    per_step_error_msgs: {},
    error_type_counter: {},
    error_msg_counter: {},
    failure_samples: [],
    load_stages: []
  };
  let overallAvgWeighted = 0;
  let overallSuccessAvgWeighted = 0;
  let overallAllTimedAvgWeighted = 0;
  const overallSuccessHistograms: any[] = [];
  const overallAllTimedHistograms: any[] = [];
  for (const summary of valid) {
    const summaryCount = Number(summary.total_steps || 0);
    const summaryAvg = Number(summary.overall_avg_ms ?? 0);
    overallAvgWeighted += summaryAvg * summaryCount;
    const successStats = summary.latency_success || {};
    const allTimedStats = summary.latency_all_timed || {};
    overallSuccessAvgWeighted += numberValue(successStats.avg_ms) * numberValue(successStats.samples);
    overallAllTimedAvgWeighted += numberValue(allTimedStats.avg_ms) * numberValue(allTimedStats.samples);
    const successHistogram = readHistogram(summary, "latency_histogram_success");
    const allTimedHistogram = readHistogram(summary, "latency_histogram_all_timed");
    if (successHistogram) overallSuccessHistograms.push(successHistogram);
    if (allTimedHistogram) overallAllTimedHistograms.push(allTimedHistogram);
    merged.total_steps += summaryCount;
    merged.successful_steps += Number(summary.successful_steps || 0);
    merged.failed_steps += Number(summary.failed_steps || 0);
    merged.overall_rps += Number(summary.overall_rps || 0);
    merged.elapsed_sec = Math.max(numberValue(merged.elapsed_sec), numberValue(summary.elapsed_sec));
    merged.overall_p95_ms = Math.max(merged.overall_p95_ms, Number(summary.overall_p95_ms || 0));
    merged.overall_p99_ms = Math.max(merged.overall_p99_ms, Number(summary.overall_p99_ms || 0));
    for (const [name, value] of Object.entries(summary.steps || {})) {
      const v = value as Record<string, any>;
      const target = merged.steps[name] || { count: 0, success: 0, fail: 0, rps: 0, avg_ms: 0, p95_ms: 0, p99_ms: 0, _avg_weighted_sum: 0, _success_avg_weighted_sum: 0, _all_timed_avg_weighted_sum: 0, _success_histograms: [], _all_timed_histograms: [] };
      const count = Number(v.count || 0);
      const avg = Number(v.avg_ms ?? 0);
      target._avg_weighted_sum = Number(target._avg_weighted_sum || 0) + avg * count;
      const stepSuccess = v.latency_success || {};
      const stepAllTimed = v.latency_all_timed || {};
      target._success_avg_weighted_sum += numberValue(stepSuccess.avg_ms) * numberValue(stepSuccess.samples);
      target._all_timed_avg_weighted_sum += numberValue(stepAllTimed.avg_ms) * numberValue(stepAllTimed.samples);
      const stepSuccessHistogram = readHistogram(v, "latency_histogram_success");
      const stepAllTimedHistogram = readHistogram(v, "latency_histogram_all_timed");
      if (stepSuccessHistogram) target._success_histograms.push(stepSuccessHistogram);
      if (stepAllTimedHistogram) target._all_timed_histograms.push(stepAllTimedHistogram);

      target.count += count;
      target.success += Number(v.success || 0);
      target.fail += Number(v.fail || 0);
      target.rps += Number(v.rps || 0);
      target.avg_ms = target.count > 0 ? Number((target._avg_weighted_sum / target.count).toFixed(2)) : 0;
      target.p95_ms = Math.max(target.p95_ms, Number(v.p95_ms || 0));
      target.p99_ms = Math.max(target.p99_ms, Number(v.p99_ms || 0));
      merged.steps[name] = target;
    }
    for (const [step, m] of Object.entries(summary.per_step_errors || {})) {
      merged.per_step_errors[step] = merged.per_step_errors[step] || {};
      for (const [k, n] of Object.entries(m as Record<string, number>)) {
        merged.per_step_errors[step][k] = (merged.per_step_errors[step][k] || 0) + Number(n || 0);
      }
    }
    for (const [step, m] of Object.entries(summary.per_step_error_msgs || {})) {
      merged.per_step_error_msgs[step] = merged.per_step_error_msgs[step] || {};
      for (const [k, n] of Object.entries(m as Record<string, number>)) {
        merged.per_step_error_msgs[step][k] = (merged.per_step_error_msgs[step][k] || 0) + Number(n || 0);
      }
    }

    if (Array.isArray(summary.load_stages)) {
      for (const stage of summary.load_stages) {
        const key = String(stage?.name || "").trim() || `stage-${merged.load_stages.length + 1}`;
        const target = merged.load_stages.find((item: any) => item.name === key) || { name: key, duration_sec: 0, concurrency: 0, scenario_ref: stage?.scenario_ref, total_steps: 0, success: 0, fail: 0, success_rate: 0, rps: 0, avg_ms: 0, p95_ms: 0, p99_ms: 0, _avg_weighted_sum: 0 };
        if (!merged.load_stages.includes(target)) merged.load_stages.push(target);
        const count = Number(stage?.total_steps || 0);
        const avg = Number(stage?.avg_ms ?? 0);
        target.duration_sec = Math.max(Number(target.duration_sec || 0), Number(stage?.duration_sec || 0));
        target.concurrency += Number(stage?.concurrency || 0);
        target.total_steps += count;
        target.success += Number(stage?.success || 0);
        target.fail += Number(stage?.fail || 0);
        target.rps += Number(stage?.rps || 0);
        target._avg_weighted_sum = Number(target._avg_weighted_sum || 0) + avg * count;

        target.avg_ms = target.total_steps > 0 ? Number((target._avg_weighted_sum / target.total_steps).toFixed(2)) : 0;
        target.p95_ms = Math.max(Number(target.p95_ms || 0), Number(stage?.p95_ms || 0));
        target.p99_ms = Math.max(Number(target.p99_ms || 0), Number(stage?.p99_ms || 0));
        if (target.success < 20) {
          target.p95_ms = 0;
          target.p99_ms = 0;
        }
        target.success_rate = target.total_steps > 0 ? target.success / target.total_steps : 0;
      }
    }
    if (Array.isArray(summary.failure_samples)) {
      merged.failure_samples.push(...summary.failure_samples.slice(0, Math.max(0, 50 - merged.failure_samples.length)));
    }
  }
  merged.overall_avg_ms = merged.total_steps > 0 ? Number((overallAvgWeighted / merged.total_steps).toFixed(2)) : 0;
  applyMergedLatency(
    merged,
    overallSuccessHistograms,
    overallAllTimedHistograms,
    merged.successful_steps > 0 ? overallSuccessAvgWeighted / merged.successful_steps : 0,
    merged.total_steps > 0 ? overallAllTimedAvgWeighted / merged.total_steps : 0
  );
  for (const value of Object.values(merged.steps || {})) {
    const step: any = value;
    applyMergedLatency(step, step._success_histograms || [], step._all_timed_histograms || [], step.success > 0 ? step._success_avg_weighted_sum / step.success : 0, step.count > 0 ? step._all_timed_avg_weighted_sum / step.count : 0);
    delete (value as Record<string, any>)._avg_weighted_sum;
    delete (value as Record<string, any>)._success_avg_weighted_sum;
    delete (value as Record<string, any>)._all_timed_avg_weighted_sum;
    delete (value as Record<string, any>)._success_histograms;
    delete (value as Record<string, any>)._all_timed_histograms;
  }
  for (const value of merged.load_stages || []) {
    delete (value as Record<string, any>)._avg_weighted_sum;
    delete (value as Record<string, any>)._success_avg_weighted_sum;
    delete (value as Record<string, any>)._all_timed_avg_weighted_sum;
    delete (value as Record<string, any>)._success_histograms;
    delete (value as Record<string, any>)._all_timed_histograms;
  }
  const stepRows = parseSummaryObject({ steps: merged.steps }).filter((row) => row.label !== "overall");
  if (stepRows.length) {
    const overall = aggregateResultRows("overall", "overall", stepRows);
    merged.total_steps = overall.samples;
    merged.successful_steps = overall.success;
    merged.failed_steps = overall.fail;
    merged.overall_rps = overall.tps;
    merged.overall_avg_ms = overall.avgMs;
    merged.overall_p95_ms = overall.p95;
    merged.overall_p99_ms = overall.p99;
  }
  return merged;
}
