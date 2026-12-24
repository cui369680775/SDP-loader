import type { TrendPoint, TrendStepBucket } from "./runHistory";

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

type TimelineStage = { name: string; durationSec: number; concurrency: number };
type TimelineRuntimePoint = { at: number; target: number; online: number };

type AggregatedBucket = {
  samples: number;
  success: number;
  fail: number;
  avgWeighted: number;
  p95: number;
  p99: number;
};

function timelineStageAt(elapsedSec: number, stages: TimelineStage[]): TimelineStage | undefined {
  let cursorSec = 0;
  for (const stage of stages) {
    const duration = Math.max(0, Number(stage.durationSec || 0));
    if (duration === 0 || elapsedSec < cursorSec + duration) return stage;
    cursorSec += duration;
  }
  return stages[stages.length - 1];
}

function timelineRuntimeAt(ts: number, runtimeTimeline: TimelineRuntimePoint[]): TimelineRuntimePoint | null {
  let current: TimelineRuntimePoint | null = null;
  for (const point of runtimeTimeline) {
    if (point.at <= ts) current = point;
    else break;
  }
  return current;
}

function timelineConcurrency(ts: number, runtimeTimeline: TimelineRuntimePoint[], stage?: TimelineStage): number | undefined {
  const runtimePoint = timelineRuntimeAt(ts, runtimeTimeline);
  if (runtimePoint) return runtimePoint.online > 0 ? runtimePoint.online : runtimePoint.target;
  return stage?.concurrency || undefined;
}

function timelineContext(summary?: any): { stages: TimelineStage[]; runtimeTimeline: TimelineRuntimePoint[] } {
  const stages: TimelineStage[] = Array.isArray(summary?.load_stages)
    ? summary.load_stages.map((row: any) => ({
        name: String(row?.name || row?.phase || "").trim(),
        durationSec: Math.max(0, Number(row?.duration_sec ?? row?.durationSec ?? 0)),
        concurrency: Math.max(0, Number(row?.concurrency ?? 0))
      })).filter((row: TimelineStage) => row.concurrency > 0)
    : [];
  const runtimeTimeline: TimelineRuntimePoint[] = Array.isArray(summary?.runtime_timeline)
    ? summary.runtime_timeline
        .map((item: any) => ({
          at: new Date(item?.at || item?.At || "").getTime(),
          target: Number(item?.target ?? item?.Target ?? 0),
          online: Number(item?.online ?? item?.Online ?? 0)
        }))
        .filter((item: TimelineRuntimePoint) => Number.isFinite(item.at) && item.at > 0 && item.target >= 0)
        .sort((a: TimelineRuntimePoint, b: TimelineRuntimePoint) => a.at - b.at)
    : [];
  return { stages, runtimeTimeline };
}

function timelineStartBucket(firstDataBucket: number, runtimeTimeline: TimelineRuntimePoint[], bucketMs: number): number {
  if (!runtimeTimeline.length) return firstDataBucket;
  const runtimeStart = Math.floor(runtimeTimeline[0].at / bucketMs) * bucketMs;
  if (runtimeStart > firstDataBucket) return firstDataBucket;
  // Do not let a corrupt/stale summary expand the chart across an unbounded gap.
  if (firstDataBucket - runtimeStart > bucketMs * 2000) return firstDataBucket;
  return runtimeStart;
}

function timelineEndBucket(lastSampleBucket: number, runtimeTimeline: TimelineRuntimePoint[], bucketMs: number): number {
  if (!runtimeTimeline.length) return lastSampleBucket;
  const runtimeEnd = Math.floor(runtimeTimeline[runtimeTimeline.length - 1].at / bucketMs) * bucketMs;
  if (runtimeEnd <= lastSampleBucket) return lastSampleBucket;
  // Do not let a corrupt/stale summary stretch the chart across an unbounded gap.
  if (runtimeEnd - lastSampleBucket > bucketMs * 2000) return lastSampleBucket;
  return runtimeEnd;
}

function timelinePoint(
  bucket: number,
  bucketMs: number,
  firstBucket: number,
  item: AggregatedBucket | undefined,
  stages: TimelineStage[],
  runtimeTimeline: TimelineRuntimePoint[],
  steps?: TrendStepBucket[]
): TrendPoint {
  const bucketSec = Math.max(0.1, bucketMs / 1000);
  const elapsedSec = Math.max(0, (bucket - firstBucket) / 1000);
  const stage = timelineStageAt(elapsedSec, stages);
  const samples = Math.max(0, Number(item?.samples || 0));
  const success = Math.max(0, Number(item?.success || 0));
  const fail = Math.max(0, Number(item?.fail || 0));
  const point: TrendPoint = {
    at: new Date(bucket).toISOString(),
    phase: stage?.name || undefined,
    // The bucket spans [bucket, bucket+bucketMs); take the latest runtime
    // snapshot inside the bucket so a sparse sample row still reflects how
    // many VUs were actually online during that window.
    concurrency: timelineConcurrency(bucket + bucketMs - 1, runtimeTimeline, stage),
    samples,
    success,
    fail,
    tps: Number((samples / bucketSec).toFixed(2)),
    avgMs: samples > 0 ? Number(((item?.avgWeighted || 0) / samples).toFixed(2)) : 0,
    p95: samples > 0 ? Number((item?.p95 || 0).toFixed(2)) : 0,
    p99: samples > 0 ? Number((item?.p99 || 0).toFixed(2)) : 0,
    latencyPercentilesHidden: samples <= 0 || success < 10
  };
  if (steps && steps.length) point.steps = steps;
  return point;
}

/**
 * Parses control timeline CSV data into aggregated TrendPoints.
 *
 * Aggregated rows are re-bucketed to at least the requested sampling window
 * (default 5s) and missing windows are materialised with zero samples, so the
 * chart uses a regular time axis instead of compressing sparse seconds
 * together. Concurrency comes from the runtime snapshots (or stage fallback)
 * and is therefore independent of whether a window happened to contain a
 * completed request.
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

  const requestedBucketSec = Math.max(1, Number(bucketSec) || 5);
  const requestedBucketMs = requestedBucketSec * 1000;
  const { stages, runtimeTimeline } = timelineContext(summary);

  const samplesIndex = headers.indexOf("samples");
  const p95Index = headers.indexOf("p95_ms");
  const p99Index = headers.indexOf("p99_ms");
  const bucketSecIndex = headers.indexOf("bucket_sec");
  const avgIndex = headers.indexOf("avg_ms");
  const failIndex = headers.indexOf("fail");
  const successCountIndex = headers.indexOf("success_count");
  const stepIndex = headers.indexOf("step");
  if (samplesIndex >= 0 && p95Index >= 0 && p99Index >= 0) {
    type AggregatedRow = {
      ts: number;
      step: string;
      samples: number;
      success: number;
      fail: number;
      avg: number;
      p95: number;
      p99: number;
    };
    const rows: AggregatedRow[] = [];
    // step 非空的是同桶内的按步骤拆分行，只用于下钻，不能混进整体趋势重复计数。
    const stepRows: AggregatedRow[] = [];
    let maxRowBucketSec = 1;
    for (const line of lines.slice(1)) {
      const cols = parseCsvLine(line);
      const ts = new Date(cols[atIndex] || "").getTime();
      if (!Number.isFinite(ts)) continue;
      const samples = Math.max(0, Number(cols[samplesIndex] || 0));
      if (samples <= 0) continue;
      const success = Math.max(0, Number(cols[successCountIndex >= 0 ? successCountIndex : successIndex] || 0));
      const fail = failIndex >= 0 ? Math.max(0, Number(cols[failIndex] || 0)) : Math.max(0, samples - success);
      const rowBucketSec = Math.max(1, Number(cols[bucketSecIndex >= 0 ? bucketSecIndex : -1] || requestedBucketSec));
      maxRowBucketSec = Math.max(maxRowBucketSec, rowBucketSec);
      const row: AggregatedRow = {
        ts,
        step: stepIndex >= 0 ? String(cols[stepIndex] || "").trim() : "",
        samples,
        success,
        fail,
        avg: Math.max(0, Number(cols[avgIndex >= 0 ? avgIndex : -1] || 0)),
        p95: Math.max(0, Number(cols[p95Index] || 0)),
        p99: Math.max(0, Number(cols[p99Index] || 0))
      };
      if (row.step) stepRows.push(row);
      else rows.push(row);
    }
    if (!rows.length) return [];
    // A loader that already wrote 60s rows cannot be split into 5s points;
    // older loaders that wrote 1s rows are merged into the requested 5s view.
    const displayBucketSec = Math.max(requestedBucketSec, maxRowBucketSec);
    const displayBucketMs = displayBucketSec * 1000;
    const buckets = new Map<number, AggregatedBucket>();
    for (const row of rows) {
      const bucket = Math.floor(row.ts / displayBucketMs) * displayBucketMs;
      const item = buckets.get(bucket) || { samples: 0, success: 0, fail: 0, avgWeighted: 0, p95: 0, p99: 0 };
      item.samples += row.samples;
      item.success += row.success;
      item.fail += row.fail;
      item.avgWeighted += row.avg * row.samples;
      // Exact merged percentiles require the raw latencies/histogram. For
      // coarse display buckets keep the worst sub-bucket percentile rather
      // than inventing a lower value.
      item.p95 = Math.max(item.p95, row.p95);
      item.p99 = Math.max(item.p99, row.p99);
      buckets.set(bucket, item);
    }
    const emptyBucket = (): AggregatedBucket => ({ samples: 0, success: 0, fail: 0, avgWeighted: 0, p95: 0, p99: 0 });
    const stepBuckets = new Map<string, Map<number, AggregatedBucket>>();
    for (const row of stepRows) {
      const bucket = Math.floor(row.ts / displayBucketMs) * displayBucketMs;
      let byBucket = stepBuckets.get(row.step);
      if (!byBucket) {
        byBucket = new Map<number, AggregatedBucket>();
        stepBuckets.set(row.step, byBucket);
      }
      const item = byBucket.get(bucket) || emptyBucket();
      item.samples += row.samples;
      item.success += row.success;
      item.fail += row.fail;
      item.avgWeighted += row.avg * row.samples;
      item.p95 = Math.max(item.p95, row.p95);
      item.p99 = Math.max(item.p99, row.p99);
      byBucket.set(bucket, item);
    }
    const stepNames = [...stepBuckets.keys()].sort();
    const keys = [...buckets.keys()].sort((a, b) => a - b);
    if (!keys.length) return [];
    const firstBucket = timelineStartBucket(keys[0], runtimeTimeline, displayBucketMs);
    // Every Agent's trend must cover the same run window: extend to the last
    // runtime snapshot so an Agent whose tail windows had no samples still
    // contributes its measured concurrency there.
    const lastBucket = timelineEndBucket(keys[keys.length - 1], runtimeTimeline, displayBucketMs);
    const points: TrendPoint[] = [];
    for (let bucket = firstBucket; bucket <= lastBucket; bucket += displayBucketMs) {
      const steps: TrendStepBucket[] = [];
      for (const name of stepNames) {
        const item = stepBuckets.get(name)?.get(bucket);
        if (!item || item.samples <= 0) continue;
        steps.push({
          step: name,
          samples: item.samples,
          success: item.success,
          fail: item.fail,
          avgMs: Number((item.avgWeighted / item.samples).toFixed(2)),
          p95: Number(item.p95.toFixed(2)),
          p99: Number(item.p99.toFixed(2))
        });
      }
      points.push(timelinePoint(bucket, displayBucketMs, firstBucket, buckets.get(bucket), stages, runtimeTimeline, steps));
    }
    return points;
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
    const bucket = Math.floor(ts / requestedBucketMs) * requestedBucketMs;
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

    const priorSamples = sortedBuckets.slice(0, -1).map((b) => b[1].samples);
    const avgPriorSamples = priorSamples.reduce((a, b) => a + b, 0) / priorSamples.length;

    const isSeverelyTruncatedTime = actualDurationSec < requestedBucketSec * 0.4;
    const isSeverelyDepletedSamples =
      lastItem.samples < avgPriorSamples * 0.35 ||
      (lastItem.samples < 20 && lastItem.samples < avgPriorSamples * 0.7);

    if (isSeverelyTruncatedTime || isSeverelyDepletedSamples) {
      sortedBuckets = sortedBuckets.slice(0, -1);
    }
  }

  const firstDataBucket = sortedBuckets[0]?.[0] ?? 0;
  const lastBucket = timelineEndBucket(sortedBuckets[sortedBuckets.length - 1]?.[0] ?? firstDataBucket, runtimeTimeline, requestedBucketMs);
  const firstBucket = timelineStartBucket(firstDataBucket, runtimeTimeline, requestedBucketMs);
  const byBucket = new Map(sortedBuckets);
  const points: TrendPoint[] = [];
  for (let bucket = firstBucket; bucket <= lastBucket; bucket += requestedBucketMs) {
    const item = byBucket.get(bucket);
    if (!item) {
      points.push(timelinePoint(bucket, requestedBucketMs, firstBucket, undefined, stages, runtimeTimeline));
      continue;
    }
    const avgMs = item.latencies.length ? item.latencies.reduce((acc, value) => acc + value, 0) / item.latencies.length : 0;
    const elapsedSec = Math.max(0, (bucket - firstBucket) / 1000);
    const stage = timelineStageAt(elapsedSec, stages);
    points.push({
      at: new Date(bucket).toISOString(),
      phase: stage?.name || undefined,
      concurrency: timelineConcurrency(bucket + requestedBucketMs - 1, runtimeTimeline, stage),
      samples: item.samples,
      success: item.success,
      fail: item.fail,
      tps: Number((item.samples / Math.max(0.1, requestedBucketSec)).toFixed(2)),
      avgMs: Number(avgMs.toFixed(2)),
      p95: percentileValue(item.latencies, 95),
      p99: percentileValue(item.latencies, 99),
      latencyPercentilesHidden: item.success < 10
    });
  }
  return points;
}

export function mergeControlTrendSeries(series: TrendPoint[][]): TrendPoint[] {
  type ParsedSeries = { origin: number; step: number; byOffset: Map<number, TrendPoint> };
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
    const seriesStep = step > 0 ? step : 1000;
    // Quantise to the series' own bucket step so sub-second start offsets
    // between Agents still land on the same elapsed bucket.
    const byOffset = new Map<number, TrendPoint>();
    for (const { ts, point } of sorted) {
      const offset = Math.max(0, Math.round((ts - sorted[0].ts) / seriesStep) * seriesStep);
      byOffset.set(offset, point);
    }
    parsed.push({ origin: sorted[0].ts, step: seriesStep, byOffset });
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
  const commonStep = Math.min(...parsed.map((item) => item.step));
  let globalMaxOffset = 0;
  for (const item of parsed) {
    for (const offset of item.byOffset.keys()) {
      if (offset > globalMaxOffset) globalMaxOffset = offset;
    }
  }
  const buckets = new Map<
    number,
    {
      samples: number;
      success: number;
      fail: number;
      tps: number;
      concurrency: number;
      avgWeighted: number;
      p95: number;
      p99: number;
      steps: Map<string, { samples: number; success: number; fail: number; avgWeighted: number; p95: number; p99: number }>;
    }
  >();
  // Walk every series across the full merged window. A window where an Agent
  // has no point (sparse legacy input, or its timeline ended earlier) keeps
  // that Agent's last measured online count instead of dropping its
  // concurrency contribution to zero.
  for (const { byOffset } of parsed) {
    let lastConcurrency: number | undefined;
    for (let offset = 0; offset <= globalMaxOffset; offset += commonStep) {
      const point = byOffset.get(offset);
      if (point) {
        const concurrency = Number(point.concurrency);
        if (Number.isFinite(concurrency) && concurrency > 0) lastConcurrency = concurrency;
        const item = buckets.get(offset) || { samples: 0, success: 0, fail: 0, tps: 0, concurrency: 0, avgWeighted: 0, p95: 0, p99: 0, steps: new Map() };
        item.samples += Number(point.samples || 0);
        item.success += Number(point.success || 0);
        item.fail += Number(point.fail || 0);
        item.tps += Number(point.tps || 0);
        item.concurrency += Number.isFinite(concurrency) && concurrency > 0 ? concurrency : lastConcurrency || 0;
        item.avgWeighted += Number(point.avgMs || 0) * Number(point.samples || 0);
        item.p95 = Math.max(item.p95, Number(point.p95 || 0));
        item.p99 = Math.max(item.p99, Number(point.p99 || 0));
        // 多 Agent 合并时各步骤样本同样累加，平均按样本加权，分位取各 Agent 的最差值。
        for (const step of point.steps || []) {
          const acc = item.steps.get(step.step) || { samples: 0, success: 0, fail: 0, avgWeighted: 0, p95: 0, p99: 0 };
          const stepSamples = Number(step.samples || 0);
          acc.samples += stepSamples;
          acc.success += Number(step.success || 0);
          acc.fail += Number(step.fail || 0);
          acc.avgWeighted += Number(step.avgMs || 0) * stepSamples;
          acc.p95 = Math.max(acc.p95, Number(step.p95 || 0));
          acc.p99 = Math.max(acc.p99, Number(step.p99 || 0));
          item.steps.set(step.step, acc);
        }
        buckets.set(offset, item);
      } else if (lastConcurrency !== undefined) {
        const item = buckets.get(offset) || { samples: 0, success: 0, fail: 0, tps: 0, concurrency: 0, avgWeighted: 0, p95: 0, p99: 0, steps: new Map() };
        item.concurrency += lastConcurrency;
        buckets.set(offset, item);
      }
    }
  }
  const sortedEntries = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
  return sortedEntries.map(([offset, item]) => {
    const steps: TrendStepBucket[] = [...item.steps.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([step, acc]) => ({
        step,
        samples: acc.samples,
        success: acc.success,
        fail: acc.fail,
        avgMs: acc.samples ? Number((acc.avgWeighted / acc.samples).toFixed(2)) : 0,
        p95: acc.p95,
        p99: acc.p99
      }));
    const point: TrendPoint = {
      at: new Date(base + offset).toISOString(),
      samples: item.samples,
      success: item.success,
      fail: item.fail,
      tps: Number(item.tps.toFixed(2)),
      concurrency: item.concurrency || undefined,
      avgMs: item.samples ? Number((item.avgWeighted / item.samples).toFixed(2)) : 0,
      p95: item.p95,
      p99: item.p99,
      // Hide only when the combined bucket is too small. One sparse Agent must
      // not hide a percentile that another Agent measured with enough samples.
      latencyPercentilesHidden: item.success < 10
    };
    if (steps.length) point.steps = steps;
    return point;
  });
}

/**
 * 历史记录持久化前剥离分步骤明细：steps 只在实时结果页下钻用，
 * 写入 localStorage / 同步给 Manager 会让每条趋势点膨胀数倍。
 */
export function stripTrendStepDetails(points: TrendPoint[]): TrendPoint[] {
  return points.map((point) => {
    if (!point.steps) return point;
    const copy = { ...point };
    delete copy.steps;
    return copy;
  });
}

/**
 * A hydrated control trend has a regular sampling cadence, carries measured
 * concurrency, and covers the expected run span. Older sparse merges (where
 * missing seconds compressed the axis and dropped an Agent's concurrency)
 * fail this check and should be rebuilt from the job timeline files.
 */
export function controlTrendLooksComplete(
  points: TrendPoint[],
  expectedDurationSec?: number,
  expectedFixedConcurrency?: number
): boolean {
  if (!points.length) return false;
  const times = points
    .map((point) => new Date(point.at || "").getTime())
    .filter((time) => Number.isFinite(time))
    .sort((a, b) => a - b);
  if (times.length !== points.length) return false;
  const expectedSpanMs = Math.max(0, Number(expectedDurationSec || 0)) * 1000;
  if (expectedSpanMs > 0 && times.length > 1 && times[times.length - 1] - times[0] < expectedSpanMs * 0.9) return false;
  if (times.length >= 3) {
    const diffs: number[] = [];
    for (let index = 1; index < times.length; index += 1) {
      const diff = times[index] - times[index - 1];
      if (diff <= 0) return false;
      diffs.push(diff);
    }
    const step = Math.min(...diffs);
    const tolerance = Math.max(1000, step * 0.25);
    if (diffs.some((diff) => Math.abs(diff - step) > tolerance)) return false;
  }
  const measuredConcurrency = points.some((point) => Number.isFinite(Number(point.concurrency)) && Number(point.concurrency) > 0);
  if (!measuredConcurrency) return false;
  if (expectedFixedConcurrency && expectedFixedConcurrency > 0) {
    const sampled = points.filter((point) => Number(point.samples || 0) > 0);
    if (!sampled.length) return false;
    const tolerance = Math.max(1, expectedFixedConcurrency * 0.02);
    if (sampled.some((point) => Math.abs(Number(point.concurrency || 0) - expectedFixedConcurrency) > tolerance)) return false;
  }
  return true;
}
