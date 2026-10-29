import { describe, expect, it } from "vitest";
import { buildTrendPoint } from "./runHistory";
import type { ResultRow } from "./types";

const rows: ResultRow[] = [
  {
    key: "overall",
    label: "overall",
    samples: 9518,
    success: 5426,
    fail: 4092,
    avgMs: 2634,
    minMs: 0,
    maxMs: 10000,
    stddev: 0,
    errorRate: 43,
    tps: 30.71,
    p95: 8750,
    p99: 9751
  }
];

describe("buildTrendPoint 采样时刻", () => {
  it("导入历史结果时用运行时间，而不是导入那一刻", () => {
    // 不传 at 时「趋势采样」会把导入时间显示成压测时间，用户看到的日期是错的
    const point = buildTrendPoint(rows, "2026-10-11T07:44:47.8260492+08:00");
    expect(point?.at).toBe("2026-10-11T07:44:47.8260492+08:00");
  });

  it("实时压测不传 at 时回落到当前时间", () => {
    const before = Date.now();
    const point = buildTrendPoint(rows);
    const at = Date.parse(point?.at || "");
    expect(Number.isFinite(at)).toBe(true);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
  });

  it("没有总体行时返回 null", () => {
    expect(buildTrendPoint([])).toBeNull();
  });
});
