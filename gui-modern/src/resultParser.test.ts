import { describe, expect, it } from "vitest";
import { latencyStatsFromHistogram, mergeHistograms } from "./latencyStats";
import { aggregateResultRows, mergeSummaries, parseSummaryObject } from "./resultParser";
import type { ResultRow } from "./types";

const hist = (entries: Array<[number, number]>) => ({
  unit: "ms" as const,
  buckets: entries.map(([le, count]) => ({ le, count })),
  overflowCount: 0
});

const row = (key: string, samples: number, p95: number, histogram?: ResultRow["histogramSuccess"]): ResultRow => ({
  key,
  label: key,
  samples,
  success: samples,
  fail: 0,
  avgMs: 0,
  minMs: 0,
  maxMs: 0,
  stddev: 0,
  errorRate: 0,
  tps: 0,
  p95,
  p99: p95,
  histogramSuccess: histogram
});

describe("aggregateResultRows percentiles", () => {
  it("recomputes p95 from merged step histograms instead of weighting percentile values", () => {
    const fast = row("fast", 100, 80, hist([[100, 100]]));
    const slow = row("slow", 30, 5000, hist([[5000, 30]]));
    const out = aggregateResultRows("scene", "场景", [fast, slow]);

    const merged = mergeHistograms([fast.histogramSuccess, slow.histogramSuccess]);
    expect(merged).toBeTruthy();
    const expected = latencyStatsFromHistogram("successful_samples", merged!, out.avgMs);
    expect(out.p95).toBe(expected.p95Ms);
    expect(out.p99).toBe(expected.p99Ms);
    // 直方图合并的真分位与“分位数加权平均”必然不同（1197 vs 4020）。
    const weighted = (80 * 100 + 5000 * 30) / 130;
    expect(Math.abs(out.p95 - weighted)).toBeGreaterThan(1);
    // 合并向外传递：总体行可以继续合并场景行的直方图。
    expect(out.histogramSuccess).toBeTruthy();
  });

  it("falls back to weighted percentiles when no histograms exist", () => {
    const out = aggregateResultRows("scene", "场景", [row("a", 100, 80), row("b", 30, 5000)]);
    // 输出按 2 位小数归一。
    expect(out.p95).toBeCloseTo((80 * 100 + 5000 * 30) / 130, 2);
    expect(out.histogramSuccess).toBeUndefined();
  });
});

describe("parseSummaryObject histogram attachment", () => {
  it("attaches step latency histograms to result rows for scene aggregation", () => {
    const rows = parseSummaryObject({
      steps: {
        login: { count: 30, success: 30, fail: 0, rps: 30, latency_histogram_success: { unit: "ms", buckets: [{ le: 100, count: 30 }], overflow_count: 0 } }
      }
    });
    const login = rows.find((item) => item.label === "login");
    expect(login?.histogramSuccess?.buckets).toHaveLength(1);
    expect(login?.histogramSuccess?.buckets[0]).toEqual({ le: 100, count: 30 });
  });
});

describe("mergeSummaries elapsed_sec", () => {
  it("keeps the max wall clock across parallel agent summaries", () => {
    const merged = mergeSummaries([
      { total_steps: 10, successful_steps: 10, elapsed_sec: 5, overall_rps: 2, steps: { login: { count: 10, success: 10, rps: 2 } } },
      { total_steps: 20, successful_steps: 20, elapsed_sec: 9, overall_rps: 3, steps: { login: { count: 20, success: 20, rps: 3 } } }
    ]);
    expect(merged).toBeTruthy();
    expect(merged.elapsed_sec).toBe(9);
    expect(merged.total_steps).toBe(30);
  });

  it("starts elapsed_sec at 0 when no summary reports it", () => {
    const merged = mergeSummaries([{ total_steps: 5, steps: {} }]);
    expect(merged.elapsed_sec).toBe(0);
  });
});
