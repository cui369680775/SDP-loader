// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { readCollapsedState, writeCollapsedState } from "./Layout";

// 折叠状态只做两件事：记得住、坏了也别崩。这两条都属于"用户已经踩过"的
// 场景：刷新后回到全展开，或者隐私模式下 localStorage 抛异常白屏。
describe("Section 折叠状态", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("没有记录时用默认值", () => {
    expect(readCollapsedState("missing-key", false)).toBe(false);
    expect(readCollapsedState("missing-key", true)).toBe(true);
  });

  it("记住并回读折叠状态", () => {
    writeCollapsedState("k", true);
    expect(readCollapsedState("k", false)).toBe(true);
    writeCollapsedState("k", false);
    expect(readCollapsedState("k", true)).toBe(false);
  });

  it("不传 storageKey 时完全不碰存储", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    writeCollapsedState(undefined, true);
    expect(setItem).not.toHaveBeenCalled();
    expect(readCollapsedState(undefined, true)).toBe(true);
  });

  it("存储抛异常时回落到默认值而不是崩溃", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(() => writeCollapsedState("k", true)).not.toThrow();
    expect(readCollapsedState("k", false)).toBe(false);
  });
});
