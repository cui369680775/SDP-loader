import type { LatencyHistogram, LatencyStats } from './loadModel';

export const EMPTY_LATENCY_HISTOGRAM: LatencyHistogram = {
  unit: 'ms',
  buckets: [],
  overflowCount: 0
};

export function emptyLatencyStats(basis: LatencyStats['basis']): LatencyStats {
  return {
    basis,
    samples: 0,
    avgMs: 0,
    p50Ms: 0,
    p90Ms: 0,
    p95Ms: 0,
    p99Ms: 0,
    maxMs: 0
  };
}

function finiteNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function normalizeBucketLe(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function normalizeLatencyHistogram(histogram?: LatencyHistogram | null): LatencyHistogram {
  if (!histogram) return EMPTY_LATENCY_HISTOGRAM;
  const buckets = [...(histogram.buckets || [])]
    .map((bucket) => ({
      le: normalizeBucketLe(bucket.le),
      count: Math.max(0, finiteNumber(bucket.count))
    }))
    .sort((a, b) => a.le - b.le);

  const mergedBuckets: Array<{ le: number; count: number }> = [];
  for (const bucket of buckets) {
    const previous = mergedBuckets[mergedBuckets.length - 1];
    const count = previous ? Math.max(previous.count, bucket.count) : bucket.count;
    if (previous && previous.le === bucket.le) {
      previous.count = Math.max(previous.count, count);
    } else {
      mergedBuckets.push({ le: bucket.le, count });
    }
  }

  return {
    unit: 'ms',
    buckets: mergedBuckets,
    overflowCount: Math.max(0, finiteNumber(histogram.overflowCount))
  };
}

export function histogramSampleCount(histogram?: LatencyHistogram | null): number {
  const normalized = normalizeLatencyHistogram(histogram);
  const lastBucket = normalized.buckets[normalized.buckets.length - 1];
  return (lastBucket?.count || 0) + normalized.overflowCount;
}

function cumulativeCountAt(histogram: LatencyHistogram, le: number): number {
  let count = 0;
  for (const bucket of histogram.buckets) {
    if (bucket.le > le) break;
    count = bucket.count;
  }
  return count;
}

export function mergeLatencyHistograms(histograms: Array<LatencyHistogram | null | undefined>): LatencyHistogram {
  const normalized = histograms.map(normalizeLatencyHistogram).filter((histogram) => histogram.buckets.length || histogram.overflowCount);
  if (!normalized.length) return EMPTY_LATENCY_HISTOGRAM;

  const boundaries = Array.from(new Set(normalized.flatMap((histogram) => histogram.buckets.map((bucket) => bucket.le)))).sort((a, b) => a - b);
  const buckets = boundaries.map((le) => ({
    le,
    count: normalized.reduce((sum, histogram) => sum + cumulativeCountAt(histogram, le), 0)
  }));

  return normalizeLatencyHistogram({
    unit: 'ms',
    buckets,
    overflowCount: normalized.reduce((sum, histogram) => sum + histogram.overflowCount, 0)
  });
}

export function percentileFromHistogram(histogram: LatencyHistogram | null | undefined, percentile: number): number {
  const normalized = normalizeLatencyHistogram(histogram);
  const samples = histogramSampleCount(normalized);
  if (samples <= 0) return 0;
  const boundedPercentile = Math.min(100, Math.max(0, percentile));
  const rank = Math.max(1, Math.ceil((boundedPercentile / 100) * samples));
  for (const bucket of normalized.buckets) {
    if (bucket.count >= rank) return bucket.le;
  }
  const lastBucket = normalized.buckets[normalized.buckets.length - 1];
  return lastBucket?.le || 0;
}

export function approximateAverageFromHistogram(histogram: LatencyHistogram | null | undefined): number {
  const normalized = normalizeLatencyHistogram(histogram);
  let previousLe = 0;
  let previousCount = 0;
  let weightedSum = 0;
  for (const bucket of normalized.buckets) {
    const bucketCount = Math.max(0, bucket.count - previousCount);
    const midpoint = previousLe === 0 ? bucket.le / 2 : (previousLe + bucket.le) / 2;
    weightedSum += bucketCount * midpoint;
    previousLe = bucket.le;
    previousCount = bucket.count;
  }
  const samples = histogramSampleCount(normalized);
  return samples > 0 ? Number((weightedSum / samples).toFixed(2)) : 0;
}

export function latencyStatsFromHistogram(basis: LatencyStats['basis'], histogram: LatencyHistogram | null | undefined): LatencyStats {
  const normalized = normalizeLatencyHistogram(histogram);
  const samples = histogramSampleCount(normalized);
  if (samples <= 0) return emptyLatencyStats(basis);
  const maxBucket = normalized.buckets[normalized.buckets.length - 1]?.le || 0;
  return {
    basis,
    samples,
    avgMs: approximateAverageFromHistogram(normalized),
    p50Ms: percentileFromHistogram(normalized, 50),
    p90Ms: percentileFromHistogram(normalized, 90),
    p95Ms: percentileFromHistogram(normalized, 95),
    p99Ms: percentileFromHistogram(normalized, 99),
    maxMs: maxBucket
  };
}
