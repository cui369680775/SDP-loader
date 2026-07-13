import type { LatencyHistogram, LatencyStats } from "./loadModel";

export function normalizeNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export const emptyLatencyStats = (basis: LatencyStats["basis"]): LatencyStats => ({ basis, samples: 0, avgMs: 0, p50Ms: 0, p90Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 });

export function mergeHistograms(items: Array<LatencyHistogram | undefined | null>): LatencyHistogram | undefined {
  const valid = items.filter((item): item is LatencyHistogram => Boolean(item && item.unit === "ms" && Array.isArray(item.buckets)));
  if (!valid.length) return undefined;
  const counts = new Map<number, number>();
  let overflowCount = 0;
  for (const histogram of valid) {
    overflowCount += normalizeNumber(histogram.overflowCount);
    for (const bucket of histogram.buckets) counts.set(bucket.le, (counts.get(bucket.le) || 0) + normalizeNumber(bucket.count));
  }
  return { unit: "ms", buckets: [...counts.entries()].sort(([a], [b]) => a - b).map(([le, count]) => ({ le, count })), overflowCount };
}

export function percentileFromHistogram(histogram: LatencyHistogram | undefined, percentile: number): number {
  if (!histogram) return 0;
  const total = histogram.buckets.reduce((sum, item) => sum + normalizeNumber(item.count), 0) + normalizeNumber(histogram.overflowCount);
  if (total <= 0) return 0;
  const rank = Math.max(1, Math.ceil(total * percentile));
  let seen = 0;
  for (const bucket of histogram.buckets) { seen += normalizeNumber(bucket.count); if (seen >= rank) return normalizeNumber(bucket.le); }
  return histogram.buckets.length ? normalizeNumber(histogram.buckets[histogram.buckets.length - 1].le) : 0;
}

export function latencyStatsFromHistogram(basis: LatencyStats["basis"], histogram: LatencyHistogram | undefined, avgMs = 0): LatencyStats {
  if (!histogram) return emptyLatencyStats(basis);
  const samples = histogram.buckets.reduce((sum, item) => sum + normalizeNumber(item.count), 0) + normalizeNumber(histogram.overflowCount);
  return { basis, samples, avgMs: normalizeNumber(avgMs), p50Ms: percentileFromHistogram(histogram, .5), p90Ms: percentileFromHistogram(histogram, .9), p95Ms: percentileFromHistogram(histogram, .95), p99Ms: percentileFromHistogram(histogram, .99), maxMs: histogram.overflowCount > 0 ? Number.POSITIVE_INFINITY : percentileFromHistogram(histogram, 1) };
}
