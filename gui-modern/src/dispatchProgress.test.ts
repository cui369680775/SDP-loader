import { afterEach, describe, expect, it } from "vitest";
import { beginDispatchProgress, endDispatchProgress, formatDispatchBytes, getDispatchProgress, resetDispatchProgressForTest } from "./dispatchProgress";

const bigBytes = (mb: number) => mb * 1024 * 1024;

afterEach(() => {
  resetDispatchProgressForTest();
});

describe("task dispatch progress", () => {
  it("ignores small payloads so health checks and status polling never raise a progress card", () => {
    expect(beginDispatchProgress("控制层任务", "reverse://agt-1", 1024)).toBe("");
    expect(getDispatchProgress().active).toBe(false);
  });

  it("tracks a large payload and reports elapsed time and size while in flight", () => {
    beginDispatchProgress("控制层任务", "reverse://agt-1", bigBytes(2));
    const snapshot = getDispatchProgress();
    expect(snapshot.active).toBe(true);
    expect(snapshot.label).toBe("控制层任务");
    expect(snapshot.targetLabel).toBe("reverse://agt-1");
    expect(snapshot.bytes).toBe(2 * 1024 * 1024);
    expect(snapshot.concurrent).toBe(1);
  });

  it("keeps other dispatches running when one finishes", () => {
    const first = beginDispatchProgress("控制层任务", "reverse://agt-1", bigBytes(1));
    beginDispatchProgress("控制层任务", "reverse://agt-2", bigBytes(2));
    expect(getDispatchProgress().concurrent).toBe(2);
    endDispatchProgress(first);
    const snapshot = getDispatchProgress();
    expect(snapshot.active).toBe(true);
    expect(snapshot.concurrent).toBe(1);
    expect(snapshot.targetLabel).toBe("reverse://agt-2");
  });

  it("clears the card once every dispatch completes", () => {
    const key = beginDispatchProgress("业务层任务", "reverse://agt-9", bigBytes(3));
    endDispatchProgress(key);
    expect(getDispatchProgress().active).toBe(false);
    expect(getDispatchProgress().concurrent).toBe(0);
  });

  it("treats an empty key as a no-op so unbalanced end calls cannot clear a live card", () => {
    beginDispatchProgress("控制层任务", "reverse://agt-1", bigBytes(1));
    endDispatchProgress("");
    expect(getDispatchProgress().active).toBe(true);
  });

  it("formats payload sizes for the header pill", () => {
    expect(formatDispatchBytes(512)).toBe("512 B");
    expect(formatDispatchBytes(2048)).toBe("2 KB");
    expect(formatDispatchBytes(7.5 * 1024 * 1024)).toBe("7.5 MB");
  });
});
