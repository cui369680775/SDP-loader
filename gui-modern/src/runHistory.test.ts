import { afterEach, describe, expect, it, vi } from "vitest";
import { clearRunHistory, compactHistoryRecordForManager, historySampleCount, mergeHistoryRecords, saveRunHistory, writeRunHistory } from "./runHistory";

const minimalRecord = {
  id: "run-1",
  name: "test run",
  status: "done",
  startedAt: "2026-08-11T00:00:00.000Z",
  updatedAt: "2026-08-11T00:00:00.000Z",
  mode: "local",
  scenarioIds: [],
  scenarioNames: [],
  run: {},
  jobs: [],
  rows: [],
  trend: []
} as any;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("compactHistoryRecordForManager", () => {
  it("bounds large timelines, logs, error maps and monitoring points while preserving span", () => {
    const many = (count: number) => Array.from({ length: count }, (_item, index) => ({ index }));
    const errors: Record<string, number> = {};
    for (let i = 0; i < 500; i += 1) errors[`err-${i}`] = 500 - i;
    const record: any = {
      ...minimalRecord,
      rows: Array.from({ length: 800 }, (_item, index) => ({ label: `row-${index}` })),
      trend: Array.from({ length: 5000 }, (_item, index) => ({ at: new Date(index * 1000).toISOString(), samples: 1, success: 1, fail: 0, tps: 1, avgMs: 1, p95: 1, p99: 1 })),
      execLog: Array.from({ length: 1000 }, (_item, index) => `line-${index}`),
      wireGuardClientHealthRows: many(200),
      monitoringSnapshot: {
        state: "completed",
        series: [{ node_id: "n1", metric: "cpu", unit: "pct", points: Array.from({ length: 5000 }, (_item, index) => ({ at: new Date(index * 1000).toISOString(), value: index })) }]
      },
      summary: {
        runtime_timeline: many(5000),
        groups: [{ id: "stability-online", name: "在线保持用户", desired_users: 1000 }],
        error_msg_counter: errors,
        per_step_error_msgs: { login: errors },
        failure_samples: Array.from({ length: 200 }, (_item, index) => ({ error_msg: `e${index}`, request: "x".repeat(100), response: "y".repeat(100) }))
      }
    };
    const compacted: any = compactHistoryRecordForManager(record);
    expect(compacted.rows.length).toBe(400);
    expect(compacted.rows[0].label).toBe("row-0");
    expect(compacted.rows[compacted.rows.length - 1].label).toBe("row-799");
    expect(compacted.trend.length).toBe(1200);
    expect(compacted.trend[0].at).toBe(record.trend[0].at);
    expect(compacted.trend[compacted.trend.length - 1].at).toBe(record.trend[record.trend.length - 1].at);
    expect(compacted.execLog.length).toBe(300);
    expect(compacted.wireGuardClientHealthRows.length).toBe(30);
    expect(compacted.monitoringSnapshot.series[0].points.length).toBe(720);
    expect(compacted.monitoringSnapshot.series[0].points[0].value).toBe(0);
    expect(compacted.monitoringSnapshot.series[0].points[719].value).toBe(4999);
    expect(compacted.summary.runtime_timeline.length).toBe(600);
    expect(compacted.summary.groups).toEqual(record.summary.groups);
    expect(Object.keys(compacted.summary.error_msg_counter).length).toBeLessThanOrEqual(100);
    expect(compacted.summary.failure_samples.length).toBe(50);
    expect(compacted.summary.failure_samples[0].request).toBeUndefined();
  });
});

describe("run history persistence", () => {
  it("degrades step by step and reports the outcome instead of dropping history silently", () => {
    const originalStorage = globalThis.localStorage;
    // 配额只容得下第二级（最简元信息）；前两级必须被拒，最后一级成功。
    const attempts: number[] = [];
    const setItem = vi.fn((_key: string, value: string) => {
      attempts.push(value.length);
      if (attempts.length < 3) throw new DOMException("quota", "QuotaExceededError");
    });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "[]", setItem } });

    const bulky = {
      ...minimalRecord,
      rows: Array.from({ length: 200 }, (_item, index) => ({ label: `scenario-${index}`, samples: index })),
      summary: { note: "s".repeat(4000) },
      monitoringSnapshot: {
        state: "completed",
        series: [{ metric: "cpu_usage_pct", points: Array.from({ length: 720 }, (_item, index) => [`2026-08-11T00:${String(index % 60).padStart(2, "0")}:00+08:00`, index]) }]
      }
    };
    const result = writeRunHistory([bulky as any]);

    expect(result).toEqual({ ok: true, degraded: 2 });
    // 原始写入 + 两级降级，共三次尝试。
    expect(setItem).toHaveBeenCalledTimes(3);
    // 降级必须真的变小，否则配额永远回不来。
    expect(attempts[2]).toBeLessThan(attempts[1]);
    expect(attempts[1]).toBeLessThan(attempts[0]);

    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
  });

  it("reports failure when even the minimal fallback exceeds the quota", () => {
    const originalStorage = globalThis.localStorage;
    const setItem = vi.fn(() => { throw new DOMException("quota", "QuotaExceededError"); });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "[]", setItem } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(writeRunHistory([minimalRecord])).toEqual({ ok: false, degraded: 3 });
    expect(setItem).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledOnce();

    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
  });

  it("does not throw when storage rejects every write", () => {
    const originalStorage = globalThis.localStorage;
    const setItem = vi.fn(() => { throw new DOMException("quota", "QuotaExceededError"); });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "[]", setItem } });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(() => saveRunHistory(minimalRecord)).not.toThrow();
    expect(() => clearRunHistory()).not.toThrow();

    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
  });

  it("drops the monitoring snapshot before anything else when degrading", () => {
    const originalStorage = globalThis.localStorage;
    const written: string[] = [];
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => "[]",
        setItem: (_key: string, value: string) => {
          written.push(value);
          if (written.length === 1) throw new DOMException("quota", "QuotaExceededError");
        }
      }
    });

    const result = writeRunHistory([{
      ...minimalRecord,
      monitoringSnapshot: {
        state: "completed",
        series: [{ metric: "cpu_usage_pct", points: Array.from({ length: 720 }, (_item, index) => [`2026-08-11T00:${String(index % 60).padStart(2, "0")}:00+08:00`, index]) }]
      }
    } as any]);

    expect(result).toEqual({ ok: true, degraded: 1 });
    const degraded = JSON.parse(written[1]);
    expect(degraded[0].monitoringSnapshot).toBeUndefined();
    expect(degraded[0].id).toBe("run-1");

    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
  });

  it("can clear history without storage failures escaping", () => {
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "[]", setItem: () => undefined } });

    expect(() => clearRunHistory()).not.toThrow();

    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
  });
});

describe("historySampleCount", () => {
  it("uses business requests when a business-only record has no control rows", () => {
    expect(historySampleCount({
      ...minimalRecord,
      businessSummary: { total_requests: 64 },
      wireGuardClientHealthRows: Array.from({ length: 64 }, () => ({ ready: true }))
    } as any)).toBe(64);
  });

  it("falls back to client health rows when no request summary exists", () => {
    expect(historySampleCount({
      ...minimalRecord,
      wireGuardClientHealthRows: [{ ready: true }, { ready: false }]
    } as any)).toBe(2);
  });
});

describe("history business summary compaction", () => {
  const withCapturedStorage = (run: (written: string[]) => void) => {
    const originalStorage = globalThis.localStorage;
    const written: string[] = [];
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => "[]",
        setItem: (_key: string, value: string) => {
          written.push(value);
        }
      }
    });
    try {
      run(written);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
    }
  };

  it("keeps business summary metrics when only failure sample payloads exceed the size cap", () => {
    withCapturedStorage((written) => {
      const payload = "x".repeat(7000);
      saveRunHistory({
        ...minimalRecord,
        businessSummary: {
          total_requests: 500,
          success_requests: 480,
          business_rps: 80,
          failure_samples: [{ error: "boom", request: payload, response: payload }]
        }
      } as any);

      expect(written.length).toBeGreaterThan(0);
      const saved = JSON.parse(written[0]);
      const summary = saved[0].businessSummary;
      expect(summary.truncated).toBeUndefined();
      expect(summary.total_requests).toBe(500);
      expect(summary.failure_samples[0].error).toBe("boom");
      expect(summary.failure_samples[0].request).toBeUndefined();
      expect(summary.failure_samples[0].response).toBeUndefined();
      expect(summary.failure_samples[0].request_bytes).toBe(payload.length);
      expect(summary.failure_samples_payloads_stripped).toBe(true);
    });
  });

  it("falls back to a stub only when the summary stays oversized after stripping", () => {
    withCapturedStorage((written) => {
      saveRunHistory({
        ...minimalRecord,
        businessSummary: {
          total_requests: 500,
          // 没有可剥离的大字段：样本条数本身超过上限。
          failure_samples: Array.from({ length: 300 }, (_item, index) => ({ error: `boom-${index}-`.padEnd(80, "y") }))
        }
      } as any);

      const saved = JSON.parse(written[0]);
      expect(saved[0].businessSummary.truncated).toBe(true);
    });
  });
});

describe("mergeHistoryRecords", () => {
  const rec = (id: string, updatedAt: string, startedAt = updatedAt): any => ({
    ...minimalRecord,
    id,
    updatedAt,
    startedAt
  });

  it("本地降级列表不含已选记录时，保留 current 里的记录不丢", () => {
    const current = [rec("run-old", "2026-08-10T00:00:00.000Z")];
    const incoming = [rec("run-new", "2026-08-12T00:00:00.000Z")];
    const merged = mergeHistoryRecords(current, incoming);
    expect(merged.map((r) => r.id)).toEqual(["run-new", "run-old"]);
  });

  it("同一条记录两侧都有时取 updatedAt 更新的一侧", () => {
    const stale = rec("run-1", "2026-08-10T00:00:00.000Z");
    const fresh = rec("run-1", "2026-08-11T00:00:00.000Z");
    expect(mergeHistoryRecords([stale], [fresh])[0].updatedAt).toBe("2026-08-11T00:00:00.000Z");
    expect(mergeHistoryRecords([fresh], [stale])[0].updatedAt).toBe("2026-08-11T00:00:00.000Z");
  });

  it("结果按开始时间倒序", () => {
    const merged = mergeHistoryRecords([], [
      rec("a", "2026-08-01T00:00:00.000Z", "2026-08-01T00:00:00.000Z"),
      rec("b", "2026-08-03T00:00:00.000Z", "2026-08-03T00:00:00.000Z"),
      rec("c", "2026-08-02T00:00:00.000Z", "2026-08-02T00:00:00.000Z")
    ]);
    expect(merged.map((r) => r.id)).toEqual(["b", "c", "a"]);
  });
});
