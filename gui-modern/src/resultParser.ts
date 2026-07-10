import type { LatencyHistogram, LatencyStats, ResultNode } from "./loadModel";
import { latencyStatsFromHistogram, mergeLatencyHistograms, percentileFromHistogram } from "./latencyStats";
import type { ResultRow } from "./types";

export type SummaryFile = {
  total_steps: number;
  successful_steps: number;
  failed_steps: number;
  overall_rps: number;
  overall_p50_ms?: number;
  overall_avg_ms?: number;
  overall_p95_ms: number;
  overall_p99_ms: number;
  steps: Record<string, { count: number; success: number; fail: number; rps: number; p50_ms?: number; avg_ms?: number; p95_ms: number; p99_ms: number; latency_histogram?: unknown; success_latency_histogram?: unknown; all_timed_latency_histogram?: unknown; histograms?: Record<string, unknown>; latency_percentiles_hidden?: boolean }>;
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

function toLatencyHistogram(value: unknown): LatencyHistogram | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, any>;
  const rawBuckets = source.buckets;
  let buckets: Array<{ le: number; count: number }> = [];
  if (Array.isArray(rawBuckets)) {
    buckets = rawBuckets.map((bucket) => ({ le: numberValue(bucket?.le), count: numberValue(bucket?.count) }));
  } else if (rawBuckets && typeof rawBuckets === "object") {
    buckets = Object.entries(rawBuckets).map(([le, count]) => ({ le: numberValue(le), count: numberValue(count) }));
  }
  if (!buckets.length) return undefined;
  return { unit: "ms", buckets, overflowCount: numberValue(source.overflowCount ?? source.overflow_count) };
}

function histogramFor(source: Record<string, any>, basis: "success" | "allTimed"): LatencyHistogram | undefined {
  const histogram = source.latency_histogram && typeof source.latency_histogram === "object" ? source.latency_histogram as Record<string, any> : undefined;
  const candidates = basis === "success"
    ? [source.success_latency_histogram, source.successful_latency_histogram, source.latency_histogram_success, source.histograms?.success, histogram?.success, source.latency_histogram]
    : [source.all_timed_latency_histogram, source.latency_histogram_all_timed, source.histograms?.allTimed, source.histograms?.all_timed, histogram?.allTimed, histogram?.all_timed, source.latency_histogram];
  for (const candidate of candidates) {
    const parsed = toLatencyHistogram(candidate);
    if (parsed) return parsed;
  }
  return undefined;
}

function percentileMetric(source: Record<string, any>, field: string, percentile: number): number {
  const histogram = histogramFor(source, "success");
  return histogram ? percentileFromHistogram(histogram, percentile) : numberValue(source[field]);
}

export function calculateErrorRate(samples: unknown, fail: unknown): number {
  const total = numberValue(samples);
  return total > 0 ? roundNumber((numberValue(fail) / total) * 100) : 0;
}

export function normalizeResultRowMetrics(row: ResultRow): ResultRow {
  const samples = numberValue(row.samples);
  const success = numberValue(row.success);
  const fail = numberValue(row.fail);
  return {
    ...row,
    samples,
    success,
    fail,
    avgMs: roundNumber(row.avgMs),
    errorRate: calculateErrorRate(samples, fail),
    tps: roundNumber(row.tps),
    p95: roundNumber(row.p95),
    p99: roundNumber(row.p99),
    latencyPercentilesHidden: Boolean(row.latencyPercentilesHidden)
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
  for (const row of rows) {
    const samples = numberValue(row.samples);
    out.samples += samples;
    out.success += numberValue(row.success);
    out.fail += numberValue(row.fail);
    out.tps += numberValue(row.tps);
    avgWeightedSum += numberValue(row.avgMs) * samples;
    out.p95 = Math.max(out.p95, numberValue(row.p95));
    out.p99 = Math.max(out.p99, numberValue(row.p99));
    out.latencyPercentilesHidden = Boolean(out.latencyPercentilesHidden || row.latencyPercentilesHidden);
  }
  out.avgMs = out.samples > 0 ? avgWeightedSum / out.samples : 0;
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
      avgMs: Number(v.avg_ms ?? 0),
      minMs: 0,
      maxMs: 0,
      stddev: 0,
      errorRate: 0,
      tps: Number(Number(v.rps || 0).toFixed(2)),
      p95: percentileMetric(v, "p95_ms", 95),
      p99: percentileMetric(v, "p99_ms", 99),
      latencyPercentilesHidden: Boolean(v.latency_percentiles_hidden)
    }));
  }
  const backendOverall = normalizeResultRowMetrics({
    key: "overall",
    label: "overall",
    samples: Number(summary.total_steps || 0),
    success: Number(summary.successful_steps || 0),
    fail: Number(summary.failed_steps || 0),
    avgMs: Number(summary.overall_avg_ms ?? 0),
    minMs: 0,
    maxMs: 0,
    stddev: 0,
    errorRate: 0,
    tps: Number(Number(summary.overall_rps || 0).toFixed(2)),
    p95: percentileMetric(summary, "overall_p95_ms", 95),
    p99: percentileMetric(summary, "overall_p99_ms", 99),
    latencyPercentilesHidden: Boolean(summary.latency_percentiles_hidden)
  });
  const overall = stepRows.length ? aggregateResultRows("overall", "overall", stepRows) : backendOverall;
  return [overall, ...stepRows];
}

function mergeHistogramField(target: Record<string, any>, field: string, next?: LatencyHistogram): void {
  if (!next) return;
  target[field] = mergeLatencyHistograms([target[field] as LatencyHistogram | undefined, next]);
}

export function mergeSummaries(summaries: any[]): any {
  const valid = summaries.filter((item) => item && typeof item === "object");
  if (!valid.length) return null;
  const merged: any = {
    total_steps: 0,
    successful_steps: 0,
    failed_steps: 0,
    overall_rps: 0,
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
  for (const summary of valid) {
    const summaryCount = Number(summary.total_steps || 0);
    const summaryAvg = Number(summary.overall_avg_ms ?? 0);
    overallAvgWeighted += summaryAvg * summaryCount;
    merged.total_steps += summaryCount;
    merged.successful_steps += Number(summary.successful_steps || 0);
    merged.failed_steps += Number(summary.failed_steps || 0);
    merged.overall_rps += Number(summary.overall_rps || 0);
    merged.overall_p95_ms = Math.max(merged.overall_p95_ms, Number(summary.overall_p95_ms || 0));
    merged.overall_p99_ms = Math.max(merged.overall_p99_ms, Number(summary.overall_p99_ms || 0));
    mergeHistogramField(merged, "success_latency_histogram", histogramFor(summary, "success"));
    mergeHistogramField(merged, "all_timed_latency_histogram", histogramFor(summary, "allTimed"));
    for (const [name, value] of Object.entries(summary.steps || {})) {
      const v = value as Record<string, any>;
      const target = merged.steps[name] || { count: 0, success: 0, fail: 0, rps: 0, avg_ms: 0, p95_ms: 0, p99_ms: 0, _avg_weighted_sum: 0 };
      const count = Number(v.count || 0);
      const avg = Number(v.avg_ms ?? 0);
      target._avg_weighted_sum = Number(target._avg_weighted_sum || 0) + avg * count;
      target.count += count;
      target.success += Number(v.success || 0);
      target.fail += Number(v.fail || 0);
      target.rps += Number(v.rps || 0);
      target.avg_ms = target.count > 0 ? Number((target._avg_weighted_sum / target.count).toFixed(2)) : 0;
      mergeHistogramField(target, "success_latency_histogram", histogramFor(v, "success"));
      mergeHistogramField(target, "all_timed_latency_histogram", histogramFor(v, "allTimed"));
      target.p95_ms = target.success_latency_histogram ? percentileFromHistogram(target.success_latency_histogram, 95) : Math.max(target.p95_ms, Number(v.p95_ms || 0));
      target.p99_ms = target.success_latency_histogram ? percentileFromHistogram(target.success_latency_histogram, 99) : Math.max(target.p99_ms, Number(v.p99_ms || 0));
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
        mergeHistogramField(target, "success_latency_histogram", histogramFor(stage, "success"));
        mergeHistogramField(target, "all_timed_latency_histogram", histogramFor(stage, "allTimed"));
        target.p95_ms = target.success_latency_histogram ? percentileFromHistogram(target.success_latency_histogram, 95) : Math.max(Number(target.p95_ms || 0), Number(stage?.p95_ms || 0));
        target.p99_ms = target.success_latency_histogram ? percentileFromHistogram(target.success_latency_histogram, 99) : Math.max(Number(target.p99_ms || 0), Number(stage?.p99_ms || 0));
        target.success_rate = target.total_steps > 0 ? target.success / target.total_steps : 0;
      }
    }
    if (Array.isArray(summary.failure_samples)) {
      merged.failure_samples.push(...summary.failure_samples.slice(0, Math.max(0, 50 - merged.failure_samples.length)));
    }
  }
  merged.overall_avg_ms = merged.total_steps > 0 ? Number((overallAvgWeighted / merged.total_steps).toFixed(2)) : 0;
  if (!merged.success_latency_histogram) {
    const stepHistograms = Object.values(merged.steps || {}).map((step: any) => step.success_latency_histogram).filter(Boolean);
    if (stepHistograms.length) merged.success_latency_histogram = mergeLatencyHistograms(stepHistograms as LatencyHistogram[]);
  }
  if (merged.success_latency_histogram) {
    merged.overall_p95_ms = percentileFromHistogram(merged.success_latency_histogram, 95);
    merged.overall_p99_ms = percentileFromHistogram(merged.success_latency_histogram, 99);
  }
  for (const value of Object.values(merged.steps || {})) {
    delete (value as Record<string, any>)._avg_weighted_sum;
  }
  for (const value of merged.load_stages || []) {
    delete (value as Record<string, any>)._avg_weighted_sum;
  }
  const stepRows = parseSummaryObject({ steps: merged.steps }).filter((row) => row.label !== "overall");
  if (stepRows.length) {
    const overall = aggregateResultRows("overall", "overall", stepRows);
    merged.total_steps = overall.samples;
    merged.successful_steps = overall.success;
    merged.failed_steps = overall.fail;
    merged.overall_rps = overall.tps;
    merged.overall_avg_ms = overall.avgMs;
    if (!merged.success_latency_histogram) {
      merged.overall_p95_ms = overall.p95;
      merged.overall_p99_ms = overall.p99;
    }
  }
  return merged;
}

function legacyLatencyStats(basis: LatencyStats["basis"], source: Record<string, any>, samples: number): LatencyStats {
  return { basis, samples, avgMs: numberValue(source.avg_ms ?? source.overall_avg_ms), p50Ms: numberValue(source.p50_ms ?? source.overall_p50_ms), p90Ms: numberValue(source.p90_ms ?? source.overall_p90_ms), p95Ms: numberValue(source.p95_ms ?? source.overall_p95_ms), p99Ms: numberValue(source.p99_ms ?? source.overall_p99_ms), maxMs: numberValue(source.max_ms ?? source.overall_max_ms) };
}
function latencyPair(source: Record<string, any>, successSamples: number, allSamples: number) {
  const successHistogram = histogramFor(source, 'success');
  const allTimedHistogram = histogramFor(source, 'allTimed');
  return {
    latency: {
      success: successHistogram ? latencyStatsFromHistogram('successful_samples', successHistogram) : legacyLatencyStats('successful_samples', source, successSamples),
      allTimed: allTimedHistogram ? latencyStatsFromHistogram('all_timed_samples', allTimedHistogram) : legacyLatencyStats('all_timed_samples', source, allSamples)
    },
    latencyHistogram: { success: successHistogram, allTimed: allTimedHistogram },
    warnings: successHistogram ? [] : ['legacy_percentile_aggregation']
  };
}

function errorStats(source?: Record<string, number>) {
  const entries = source || {};
  const out = { timeout: 0, connect: 0, protocol: 0, assertion: 0, other: 0 };
  for (const [key, value] of Object.entries(entries)) {
    const normalized = key.toLowerCase();
    if (normalized.includes('timeout')) out.timeout += Number(value || 0);
    else if (normalized.includes('connect') || normalized.includes('connection')) out.connect += Number(value || 0);
    else if (normalized.includes('protocol') || normalized.includes('http') || normalized.includes('status')) out.protocol += Number(value || 0);
    else if (normalized.includes('assert')) out.assertion += Number(value || 0);
    else out.other += Number(value || 0);
  }
  return out;
}

function nodeId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'node';
}
export function buildControlResultNodes(summary: any): ResultNode[] {
  if (!summary || typeof summary !== 'object') return [];
  const steps = summary.steps || {};
  const nodes: ResultNode[] = [];
  const overallSamples = numberValue(summary.total_steps);
  const overallSuccess = numberValue(summary.successful_steps);
  const overallFail = numberValue(summary.failed_steps);
  const overallLatency = latencyPair(summary, overallSuccess, overallSamples);
  nodes.push({ id: 'overall', name: 'overall', level: 'overall', samples: overallSamples, success: overallSuccess, fail: overallFail, actualTps: numberValue(summary.overall_rps), successRate: overallSamples > 0 ? overallSuccess / overallSamples : 0, latency: overallLatency.latency, latencyHistogram: overallLatency.latencyHistogram, errors: errorStats(summary.error_type_counter), dimensions: {}, warnings: overallLatency.warnings });
  for (const [name, raw] of Object.entries(steps)) {
    const step = raw as Record<string, any>;
    const samples = numberValue(step.count);
    const success = numberValue(step.success);
    const fail = numberValue(step.fail);
    const latency = latencyPair(step, success, samples);
    nodes.push({ id: 'interface:' + nodeId(name), name, level: 'interface', parentId: 'overall', samples, success, fail, actualTps: numberValue(step.rps), successRate: samples > 0 ? success / samples : 0, latency: latency.latency, latencyHistogram: latency.latencyHistogram, errors: errorStats(summary.per_step_errors?.[name]), dimensions: { interfaceId: name }, warnings: latency.warnings });
  }
  return nodes;
}
