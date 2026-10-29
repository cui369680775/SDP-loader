import { describe, expect, it } from "vitest";

import { judgeBusinessDebugOutcome } from "./businessDebugOutcome";

describe("judgeBusinessDebugOutcome", () => {
  it("treats a job that died without a summary as failed", () => {
    const outcome = judgeBusinessDebugOutcome({
      jobStatus: "failed",
      jobError: "exit status 2",
      summary: null
    });
    expect(outcome.succeeded).toBe(false);
    expect(outcome.failureReason).toBe("exit status 2");
  });

  it("treats a rejected request as failed even when the job is done", () => {
    const outcome = judgeBusinessDebugOutcome({
      jobStatus: "done",
      summary: {
        success: false,
        steps: [{ interface: "登录", success: false, error_msg: "HTTP 401" }]
      }
    });
    expect(outcome.succeeded).toBe(false);
    expect(outcome.failedSteps).toHaveLength(1);
    expect(outcome.failureReason).toContain("登录: HTTP 401");
  });

  it("passes only when the target step succeeded", () => {
    const outcome = judgeBusinessDebugOutcome({
      jobStatus: "done",
      summary: { success: true, steps: [{ interface: "mock", success: true }] }
    });
    expect(outcome.succeeded).toBe(true);
    expect(outcome.failureReason).toBe("");
  });
});
