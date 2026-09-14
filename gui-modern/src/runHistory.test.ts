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
