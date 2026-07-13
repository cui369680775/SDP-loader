import type { ErrorStats, ResultNode, ResultSeries, TrendPoint } from "./loadModel";
import { emptyLatencyStats, latencyStatsFromHistogram, mergeHistograms, normalizeNumber } from "./latencyStats";

export function emptyErrors(other = 0): ErrorStats { return { timeout: 0, connect: 0, protocol: 0, assertion: 0, other }; }

function histogram(raw: any, key: string) {
  const value = raw?.[key];
  if (!value || value.unit !== "ms" || !Array.isArray(value.buckets)) return undefined;
  return { unit: "ms" as const, buckets: value.buckets.map((b: any) => ({ le: normalizeNumber(b.le), count: normalizeNumber(b.count) })), overflowCount: normalizeNumber(value.overflow_count ?? value.overflowCount) };
}

function nodeFromSummary(id: string, name: string, level: ResultNode["level"], raw: any, parentId?: string): ResultNode {
  const samples = normalizeNumber(raw?.count ?? raw?.total_steps ?? raw?.total_requests);
  const success = normalizeNumber(raw?.success ?? raw?.successful_steps ?? raw?.successful_count);
  const fail = normalizeNumber(raw?.fail ?? raw?.failed_steps ?? raw?.failed_count);
  const successHistogram = histogram(raw, "latency_histogram_success");
  const allTimedHistogram = histogram(raw, "latency_histogram_all_timed");
  const fallback = (basis: "successful_samples" | "all_timed_samples", count: number) => ({ ...emptyLatencyStats(basis), samples: count, avgMs: normalizeNumber(raw?.avg_ms), p95Ms: normalizeNumber(raw?.p95_ms ?? raw?.overall_p95_ms), p99Ms: normalizeNumber(raw?.p99_ms ?? raw?.overall_p99_ms) });
  return { id, name, level, parentId, samples, success, fail, actualTps: normalizeNumber(raw?.rps ?? raw?.overall_rps ?? raw?.business_rps), successRate: samples > 0 ? success / samples : 0, latency: { success: successHistogram ? latencyStatsFromHistogram("successful_samples", successHistogram, raw?.avg_ms) : fallback("successful_samples", success), allTimed: allTimedHistogram ? latencyStatsFromHistogram("all_timed_samples", allTimedHistogram, raw?.avg_ms) : fallback("all_timed_samples", samples) }, latencyHistogram: { success: successHistogram, allTimed: allTimedHistogram }, errors: emptyErrors(fail), dimensions: {}, warnings: successHistogram || allTimedHistogram ? [] : ["legacy_percentile_aggregation"] };
}

export function buildResultNodes(summary: any, level: "interface" | "business_app" | "journey" = "interface"): ResultNode[] {
  if (!summary || typeof summary !== "object") return [];
  const groups = summary.steps || summary.business_interfaces || summary.business_scenarios || {};
  const children = Object.entries(groups).map(([name, raw]) => nodeFromSummary(`${level}:${name}`, name, level, raw));
  const successHistogram = mergeHistograms(children.map((node) => node.latencyHistogram?.success));
  const allTimedHistogram = mergeHistograms(children.map((node) => node.latencyHistogram?.allTimed));
  const overall = nodeFromSummary("overall", "总体", "overall", { ...summary, count: children.reduce((sum, n) => sum + n.samples, 0), success: children.reduce((sum, n) => sum + n.success, 0), fail: children.reduce((sum, n) => sum + n.fail, 0), latency_histogram_success: successHistogram, latency_histogram_all_timed: allTimedHistogram });
  return [overall, ...children];
}

export function buildResultSeries(points: Array<any>, intervalSec = 5): ResultSeries {
  const normalized: TrendPoint[] = points.map((point) => ({ at: String(point?.at || ""), elapsedSec: normalizeNumber(point?.elapsedSec ?? point?.elapsed_sec), activeConcurrency: normalizeNumber(point?.activeConcurrency ?? point?.concurrency), tps: normalizeNumber(point?.tps ?? point?.rps), successTps: normalizeNumber(point?.successTps ?? point?.success_tps), failTps: normalizeNumber(point?.failTps ?? point?.fail_tps), avgMs: normalizeNumber(point?.avgMs ?? point?.avg_ms), p95Ms: normalizeNumber(point?.p95Ms ?? point?.p95_ms), p99Ms: normalizeNumber(point?.p99Ms ?? point?.p99_ms), errorRate: normalizeNumber(point?.errorRate ?? point?.error_rate) }));
  return { intervalSec, points: normalized };
}
