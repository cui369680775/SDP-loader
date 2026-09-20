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
  let prevLe = 0;
  let prevSeen = 0;
  let seen = 0;
  for (const bucket of histogram.buckets) {
    const count = normalizeNumber(bucket.count);
    seen += count;
    const le = normalizeNumber(bucket.le);
    if (seen >= rank) {
      if (count <= 0) return le;
      const fraction = (rank - prevSeen) / count;
      const interpolated = prevLe + (le - prevLe) * Math.min(Math.max(fraction, 0), 1);
      return Math.round(interpolated * 100) / 100;
    }
    prevLe = le;
    prevSeen = seen;
  }
  if (normalizeNumber(histogram.overflowCount) > 0) return Number.POSITIVE_INFINITY;
  return histogram.buckets.length ? normalizeNumber(histogram.buckets[histogram.buckets.length - 1].le) : 0;
}

export function latencyStatsFromHistogram(basis: LatencyStats["basis"], histogram: LatencyHistogram | undefined, avgMs = 0): LatencyStats {
  if (!histogram) return emptyLatencyStats(basis);
  const overflowCount = normalizeNumber(histogram.overflowCount);
  const bucketCounts = histogram.buckets.map((item) => normalizeNumber(item.count));
  const samples = bucketCounts.reduce((sum, count) => sum + count, 0) + overflowCount;
  if (samples <= 0) return emptyLatencyStats(basis);
  const ranks = [.5, .9, .95, .99].map((percentile) => Math.max(1, Math.ceil(samples * percentile)));
  const values: Array<number | undefined> = [undefined, undefined, undefined, undefined];
  let prevLe = 0;
  let prevSeen = 0;
  let seen = 0;
  for (let index = 0; index < histogram.buckets.length; index += 1) {
    const count = bucketCounts[index];
    seen += count;
    const le = normalizeNumber(histogram.buckets[index].le);
    for (let rankIndex = 0; rankIndex < ranks.length; rankIndex += 1) {
      if (values[rankIndex] === undefined && seen >= ranks[rankIndex]) {
        if (count <= 0) {
          values[rankIndex] = le;
        } else {
          const fraction = (ranks[rankIndex] - prevSeen) / count;
          const interpolated = prevLe + (le - prevLe) * Math.min(Math.max(fraction, 0), 1);
          values[rankIndex] = Math.round(interpolated * 100) / 100;
        }
      }
    }
    prevLe = le;
    prevSeen = seen;
  }
  const fallback = overflowCount > 0 ? Number.POSITIVE_INFINITY : (histogram.buckets.length ? normalizeNumber(histogram.buckets[histogram.buckets.length - 1].le) : 0);
  const resolved = values.map((value) => value === undefined ? fallback : value);
  return { basis, samples, avgMs: normalizeNumber(avgMs), p50Ms: resolved[0], p90Ms: resolved[1], p95Ms: resolved[2], p99Ms: resolved[3], maxMs: overflowCount > 0 ? Number.POSITIVE_INFINITY : fallback };
}
