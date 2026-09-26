import { afterEach, describe, expect, it, vi } from "vitest";
import { clearRunHistory, historySampleCount, saveRunHistory } from "./runHistory";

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

describe("run history persistence", () => {
  it("does not throw when both normal and compact writes exceed storage quota", () => {
    const originalStorage = globalThis.localStorage;
    const setItem = vi.fn(() => { throw new DOMException("quota", "QuotaExceededError"); });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "[]", setItem } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(() => saveRunHistory(minimalRecord)).not.toThrow();
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledOnce();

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
