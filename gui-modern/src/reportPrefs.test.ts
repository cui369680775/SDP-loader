import { describe, expect, it } from "vitest";
import { loadReportConcurrency, saveReportConcurrency } from "./reportPrefs";

/** vitest 跑在 node 环境，没有 localStorage：注入一个内存版 Storage。 */
function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value)
  } as Storage;
}

describe("reportPrefs", () => {
  it("缺省或不可用时回落到 2", () => {
    expect(loadReportConcurrency(null)).toBe(2);
    expect(loadReportConcurrency(memoryStorage())).toBe(2);
  });

  it("非法值不生效（NaN / 越界 / 非数字）", () => {
    const KEY = "quic-loader-report-prefs-v1";
    expect(loadReportConcurrency(memoryStorage({ [KEY]: "abc" }))).toBe(2);
    expect(loadReportConcurrency(memoryStorage({ [KEY]: "0" }))).toBe(2);
    expect(loadReportConcurrency(memoryStorage({ [KEY]: "9" }))).toBe(2);
  });

  it("保存后读回，值被夹在 1-4 并取整", () => {
    const store = memoryStorage();
    saveReportConcurrency(3, store);
    expect(loadReportConcurrency(store)).toBe(3);
    saveReportConcurrency(99, store);
    expect(loadReportConcurrency(store)).toBe(4);
    saveReportConcurrency(0, store);
    expect(loadReportConcurrency(store)).toBe(1);
    saveReportConcurrency(2.4, store);
    expect(loadReportConcurrency(store)).toBe(2);
  });

  it("store 为 null 时安静跳过", () => {
    expect(() => saveReportConcurrency(3, null)).not.toThrow();
  });
});