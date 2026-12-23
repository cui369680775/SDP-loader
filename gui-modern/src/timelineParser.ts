import type { TrendPoint } from "./runHistory";

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      inQuotes = !inQuotes;
    } else if (c === "," && !inQuotes) {
      result.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  result.push(cur);
  return result;
}

function percentileValue(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

export type TimelineBucketOptions = {
  /** If true, prune/smooth tail partial buckets created by worker exit / draining. Defaults to true. */
  pruneTailArtifacts?: boolean;
};

/**
 * Parses control timeline CSV data into aggregated TrendPoints.
 * Dynamically handles user-configured bucketSec (e.g. 1s, 2s, 5s, 10s)
 * and filters tail drain artifacts (partial buckets with severe TPS drops & P95 spikes).
 */
export function parseControlTimelineCsv(
  content: string,
  bucketSec = 5,
  summary?: any,
  options: TimelineBucketOptions = { pruneTailArtifacts: true }
): TrendPoint[] {
  const lines = String(content || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter(Boolean);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((item) => item.trim().toLowerCase());
  const atIndex = headers.indexOf("at");
  const successIndex = headers.indexOf("success");
  const latencyIndex = headers.indexOf("latency_ms");
  if (atIndex < 0) return [];

  const effectiveBucketSec = Math.max(1, Number(bucketSec) || 5);
  const bucketMs = effectiveBucketSec * 1000;
  const stages = Array.isArray(summary?.load_stages)
    ? summary.load_stages.map((row: any) => ({
        name: String(row?.name || row?.phase || "").trim(),
        durationSec: Math.max(0, Number(row?.duration_sec ?? row?.durationSec ?? 0)),
        concurrency: Math.max(0, Number(row?.concurrency ?? 0))
      })).filter((row: any) => row.concurrency > 0)
    : [];
  const runtimeTimeline = Array.isArray(summary?.runtime_timeline)
    ? summary.runtime_timeline
        .map((item: any) => ({
          at: new Date(item?.at || item?.At || 0).getTime(),
          target: Number(item?.target ?? item?.Target ?? 0),
          online: Number(item?.online ?? item?.Online ?? 0)
        }))
        .filter((item: any) => Number.isFinite(item.at) && item.target >= 0)
        .sort((a: any, b: any) => a.at - b.at)
    : [];

  const samplesIndex = headers.indexOf("samples");
  const p95Index = headers.indexOf("p95_ms");
  const p99Index = headers.indexOf("p99_ms");
  const bucketSecIndex = headers.indexOf("bucket_sec");
  const avgIndex = headers.indexOf("avg_ms");
  const failIndex = headers.indexOf("fail");
  const successCountIndex = headers.indexOf("success_count");
  if (samplesIndex >= 0 && p95Index >= 0 && p99Index >= 0) {
    // Aggregated timeline format (new loaders): one row per bucket, bounded by
    // duration, instead of one CSV row per request.
    const aggregated = new Map<number, {
      samples: number;
      success: number;
      fail: number;
      avgWeighted: number;
      p95: number;
      p99: number;
      bucketSec: number;
      phase?: string;
    }>();
    for (const line of lines.slice(1)) {
      const cols = parseCsvLine(line);
      const ts = new Date(cols[atIndex] || "").getTime();
      if (!Number.isFinite(ts)) continue;
      const samples = Math.max(0, Number(cols[samplesIndex] || 0));
      if (samples <= 0) continue;
      const success = Math.max(0, Number(cols[successCountIndex >= 0 ? successCountIndex : successIndex] || 0));
      const fail = failIndex >= 0 ? Math.max(0, Number(cols[failIndex] || 0)) : Math.max(0, samples - success);
      const rowBucketSec = Math.max(1, Number(cols[bucketSecIndex >= 0 ? bucketSecIndex : -1] || effectiveBucketSec));
      const avg = Math.max(0, Number(cols[avgIndex >= 0 ? avgIndex : -1] || 0));
      const p95 = Math.max(0, Number(cols[p95Index] || 0));
      const p99 = Math.max(0, Number(cols[p99Index] || 0));
      const existing = aggregated.get(ts);
      if (existing) {
        existing.avgWeighted += avg * samples;
        existing.samples += samples;
        existing.success += success;
        existing.fail += fail;
        existing.p95 = Math.max(existing.p95, p95);
        existing.p99 = Math.max(existing.p99, p99);
        existing.bucketSec = Math.max(existing.bucketSec, rowBucketSec);
      } else {
        aggregated.set(ts, {
          samples,
          success,
          fail,
          avgWeighted: avg * samples,
          p95,
          p99,
          bucketSec: rowBucketSec,
          phase: ``
        });
      }
    }
    if (aggregated.size === 0) return [];
    const entries = [...aggregated.entries()].sort((a, b) => a[0] - b[0]);
    const firstTs = entries[0][0];
    return entries.map(([ts, item]) => {
      const elapsedSec = Math.max(0, (ts - firstTs) / 1000);
      let cursorSec = 0;
      const stage = stages.find((row: any) => {
        const duration = Math.max(0, Number(row.durationSec || 0));
        const matched = duration === 0 || elapsedSec < cursorSec + duration;
        cursorSec += duration;
        return matched;
      }) || stages[stages.length - 1];
      const runtimePoint = runtimeTimeline.reduce((current: any, point: any) => (point.at <= ts ? point : current), null);
      const effectiveSpanSec = item.bucketSec > 0 ? item.bucketSec : effectiveBucketSec;
      // Keep the first partial bucket's TPS conservative; tail partial buckets
      // already contain an aggregated count and are pruned below when tiny.
      const tps = Number((item.samples / Math.max(0.1, effectiveSpanSec)).toFixed(2));
      return {
        at: new Date(ts).toISOString(),
        phase: stage?.name || undefined,
        concurrency: runtimePoint ? (runtimePoint.online > 0 ? runtimePoint.online : runtimePoint.target) : stage?.concurrency || undefined,
        samples: item.samples,
        success: item.success,
        fail: item.fail,
        tps,
        avgMs: Number((item.avgWeighted / Math.max(1, item.samples)).toFixed(2)),
        p95: Number(item.p95.toFixed(2)),
        p99: Number(item.p99.toFixed(2)),
        latencyPercentilesHidden: item.success < 10
      };
    });
  }

  if (successIndex < 0 || latencyIndex < 0) return [];

  type BucketItem = {
    samples: number;
    success: number;
    fail: number;
    latencies: number[];
    minTs: number;
    maxTs: number;
  };

  const buckets = new Map<number, BucketItem>();

  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const ts = new Date(cols[atIndex] || "").getTime();
    if (!Number.isFinite(ts)) continue;
    const bucket = Math.floor(ts / bucketMs) * bucketMs;
    const item = buckets.get(bucket) || {
      samples: 0,
      success: 0,
      fail: 0,
      latencies: [],
      minTs: ts,
      maxTs: ts
    };

    const ok = String(cols[successIndex] || "").toLowerCase() === "true";
    const latency = Number(cols[latencyIndex] || 0);
    item.samples += 1;
    if (ok) item.success += 1;
    else item.fail += 1;
    if (ok && Number.isFinite(latency) && latency >= 0) item.latencies.push(latency);
    if (ts < item.minTs) item.minTs = ts;
    if (ts > item.maxTs) item.maxTs = ts;

    buckets.set(bucket, item);
  }

  let sortedBuckets = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
  if (sortedBuckets.length === 0) return [];

  // Tail artifact pruning: When workers exit/drain, the last bucket often covers only a fraction of bucketSec
  // and consists mostly of stranded slow requests. If it's a severe partial bucket, prune it or adjust its duration.
  if (options.pruneTailArtifacts !== false && sortedBuckets.length > 2) {
    const lastBucketEntry = sortedBuckets[sortedBuckets.length - 1];
    const lastItem = lastBucketEntry[1];
    const actualDurationSec = Math.max(0.001, (lastItem.maxTs - lastItem.minTs) / 1000);

    // Calculate median/average samples of preceding full buckets
    const priorSamples = sortedBuckets.slice(0, -1).map((b) => b[1].samples);
    const avgPriorSamples = priorSamples.reduce((a, b) => a + b, 0) / priorSamples.length;

    const isSeverelyTruncatedTime = actualDurationSec < effectiveBucketSec * 0.4;
    const isSeverelyDepletedSamples =
      lastItem.samples < avgPriorSamples * 0.35 ||
      (lastItem.samples < 20 && lastItem.samples < avgPriorSamples * 0.7);

    if (isSeverelyTruncatedTime || isSeverelyDepletedSamples) {
      sortedBuckets = sortedBuckets.slice(0, -1);
    }
  }

  const firstBucket = sortedBuckets[0]?.[0] ?? 0;
  return sortedBuckets.map(([bucket, item], index) => {
    const avgMs = item.latencies.length ? item.latencies.reduce((acc, value) => acc + value, 0) / item.latencies.length : 0;
    const elapsedSec = Math.max(0, (bucket - firstBucket) / 1000);
    let cursorSec = 0;
    const stage = stages.find((row: any) => {
      const duration = Math.max(0, Number(row.durationSec || 0));
      const matched = duration === 0 || elapsedSec < cursorSec + duration;
      cursorSec += duration;
      return matched;
    }) || stages[stages.length - 1];
    const runtimePoint = runtimeTimeline.reduce((current: any, point: any) => (point.at <= bucket ? point : current), null);

    // For TPS calculation:
    // If this is the last bucket in a multi-bucket sequence and its span is truncated,
    // we can use effectiveSpanSec, otherwise standard bucket window effectiveBucketSec is used.
    const isLast = index === sortedBuckets.length - 1;
    const isMultiBucket = sortedBuckets.length > 1;
    const bucketSpanSec = (item.maxTs - item.minTs) / 1000;
    const effectiveSpanSec = isMultiBucket && isLast && bucketSpanSec > 0.5 && bucketSpanSec < effectiveBucketSec * 0.8
      ? bucketSpanSec
      : effectiveBucketSec;

    const tps = Number((item.samples / Math.max(0.1, effectiveSpanSec)).toFixed(2));

    return {
      at: new Date(bucket).toISOString(),
      phase: stage?.name || undefined,
      // 优先展示运行时快照的实测在线（Online），旧快照缺字段时回退逐拍计划目标，
      // 最后才用阶段配置值兜底——不把计划并发冒充实测。
      concurrency: runtimePoint ? (runtimePoint.online > 0 ? runtimePoint.online : runtimePoint.target) : stage?.concurrency || undefined,
      samples: item.samples,
      success: item.success,
      fail: item.fail,
      tps,
      avgMs: Number(avgMs.toFixed(2)),
      p95: percentileValue(item.latencies, 95),
      p99: percentileValue(item.latencies, 99),
      latencyPercentilesHidden: item.success < 10
    };
  });
}

export function mergeControlTrendSeries(series: TrendPoint[][]): TrendPoint[] {
  type ParsedSeries = { origin: number; step: number; points: Array<{ ts: number; point: TrendPoint }> };
  const parsed: ParsedSeries[] = [];
  for (const points of series) {
    const sorted = points
      .map((point) => ({ point, ts: new Date(point.at || "").getTime() }))
      .filter((item) => Number.isFinite(item.ts))
      .sort((a, b) => a.ts - b.ts);
    if (!sorted.length) continue;
    let step = 0;
    for (let index = 1; index < sorted.length; index += 1) {
      const diff = sorted[index].ts - sorted[index - 1].ts;
      if (diff > 0 && (step === 0 || diff < step)) step = diff;
    }
    parsed.push({ origin: sorted[0].ts, step: step > 0 ? step : 1000, points: sorted });
  }
  if (!parsed.length) return [];
  // Agents stamp their timeline buckets with their own wall clock. A host
  // whose clock drifts (e.g. two minutes behind) then has every bucket on a
  // different `at` string, so joining on exact timestamps silently drops that
  // Agent from the sum: 50 configured concurrency shows as 33 (16+17).
  // Merge by elapsed time from each series' first bucket instead, and anchor
  // the output axis on the middle first-bucket timestamp so one skewed Agent
  // cannot shift the whole chart either.
  const origins = parsed.map((item) => item.origin).sort((a, b) => a - b);
  const base = origins[Math.floor((origins.length - 1) / 2)];
  const buckets = new Map<
    number,
    { samples: number; success: number; fail: number; tps: number; concurrency: number; avgWeighted: number; p95: number; p99: number; hidden: boolean }
  >();
  for (const { origin, step, points } of parsed) {
    for (const { ts, point } of points) {
      // Quantise to the series' own bucket step so sub-second start offsets
      // between Agents still land on the same elapsed bucket.
      const offset = Math.max(0, Math.round((ts - origin) / step) * step);
      const item = buckets.get(offset) || { samples: 0, success: 0, fail: 0, tps: 0, concurrency: 0, avgWeighted: 0, p95: 0, p99: 0, hidden: false };
      item.samples += Number(point.samples || 0);
      item.success += Number(point.success || 0);
      item.fail += Number(point.fail || 0);
      item.tps += Number(point.tps || 0);
      item.concurrency += Number(point.concurrency || 0);
      item.avgWeighted += Number(point.avgMs || 0) * Number(point.samples || 0);
      item.p95 = Math.max(item.p95, Number(point.p95 || 0));
      item.p99 = Math.max(item.p99, Number(point.p99 || 0));
      item.hidden = Boolean(item.hidden || point.latencyPercentilesHidden);
      buckets.set(offset, item);
    }
  }
  const sortedEntries = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
  return sortedEntries.map(([offset, item]) => ({
    at: new Date(base + offset).toISOString(),
    samples: item.samples,
    success: item.success,
    fail: item.fail,
    tps: Number(item.tps.toFixed(2)),
    concurrency: item.concurrency || undefined,
    avgMs: item.samples ? Number((item.avgWeighted / item.samples).toFixed(2)) : 0,
    p95: item.p95,
    p99: item.p99,
    latencyPercentilesHidden: item.hidden || item.success < 10
  }));
}
