import { describe, expect, it } from "vitest";
import { agentCanRunLoad, findWireGuardObserveJob, guardWireGuardLoadCompletion, isTerminalJobStatus, isTransientAgentPollingError, normalizeFinishedAt, normalizePrecheckConcurrency, phaseFromJobs, phaseFromJobsDuringPoll, realBusinessDeadlineBudget, splitConcurrency, splitRpsByClientCount, summarizeJobTiming, transientPollingFallback, tunnelStartGuardAllows } from "./runJob";

describe("tunnelStartGuardAllows", () => {
  it("keeps ordinary starts blocked while the current tunnel state is running", () => {
    expect(tunnelStartGuardAllows(true)).toBe(false);
  });

  it("allows a terminal retry before React commits the cleared running state", () => {
    expect(tunnelStartGuardAllows(true, true)).toBe(true);
  });
});

describe("normalizePrecheckConcurrency", () => {
  it("keeps executor input valid when the precheck is disabled or misconfigured", () => {
    expect(normalizePrecheckConcurrency(0)).toBe(1);
    expect(normalizePrecheckConcurrency(-3)).toBe(1);
    expect(normalizePrecheckConcurrency(undefined)).toBe(1);
    expect(normalizePrecheckConcurrency(12.9)).toBe(12);
  });
});

describe("splitConcurrency", () => {
  it("keeps the requested total when a weighted share rounds to zero", () => {
    expect(splitConcurrency(1, [50, 50])).toEqual([1, 0]);
    expect(splitConcurrency(3, [50, 50])).toEqual([2, 1]);
  });

  it("splits target equally across multiple agents and guarantees exact total sum", () => {
    // 2 agents with equal weights [1, 1] or [50, 50]
    const split2 = splitConcurrency(1000, [1, 1]);
    expect(split2).toEqual([500, 500]);
    expect(split2.reduce((a, b) => a + b, 0)).toBe(1000);

    // 3 agents with equal weights [1, 1, 1]
    const split3 = splitConcurrency(1000, [1, 1, 1]);
    expect(split3).toEqual([334, 333, 333]);
    expect(split3.reduce((a, b) => a + b, 0)).toBe(1000);
  });
});

describe("splitRpsByClientCount", () => {
  it("keeps total RPS as a cross-Agent budget", () => {
    expect(splitRpsByClientCount(10, [1, 3])).toEqual([2.5, 7.5]);
    expect(splitRpsByClientCount(10, [1, 0])).toEqual([10, 0]);
  });

  it("does not invent traffic when the configured target is unlimited", () => {
    expect(splitRpsByClientCount(0, [2, 2])).toEqual([0, 0]);
  });
});

describe("agentCanRunLoad", () => {
  it("keeps legacy Agents without an explicit role policy eligible", () => {
    expect(agentCanRunLoad({})).toBe(true);
    expect(agentCanRunLoad({ allowed_roles: [] })).toBe(true);
  });

  it("allows load_generator Agents", () => {
    expect(agentCanRunLoad({ allowed_roles: ["load_generator", "monitor_collector"] })).toBe(true);
  });

  it("excludes Agents explicitly limited to monitoring", () => {
    expect(agentCanRunLoad({ allowed_roles: ["monitor_collector"] })).toBe(false);
  });
});

describe("findWireGuardObserveJob", () => {
  it("keeps observation results bound to their parent client-pool task", () => {
    const observations = [
      { agentId: "agent-1", parentJobId: "pool-old", label: "Agent 1", baseUrl: "http://agent-1", jobId: "observe-old", status: "done" },
      { agentId: "agent-1", parentJobId: "pool-current", label: "Agent 1", baseUrl: "http://agent-1", jobId: "observe-current", status: "running" }
    ];

    expect(findWireGuardObserveJob(observations, { agentId: "agent-1", jobId: "pool-current" })?.jobId).toBe("observe-current");
    expect(findWireGuardObserveJob(observations, { agentId: "agent-1", jobId: "pool-missing" })).toBeUndefined();
  });
});

describe("realBusinessDeadlineBudget", () => {
  it("keeps enough time for tunnel readiness and result polling", () => {
    expect(realBusinessDeadlineBudget({
      plannedDurationSec: 9,
      remotePullSec: 5,
      needsTunnel: true,
      requestTimeoutSec: 30,
      readyTimeoutSec: 30
    })).toEqual({
      plannedDurationSec: 9,
      initializationGraceSec: 35,
      pullGraceSec: 30,
      totalSec: 74
    });
  });

  it("does not add initialization time when no client or Ready action is configured", () => {
    expect(realBusinessDeadlineBudget({
      plannedDurationSec: 9,
      remotePullSec: 5,
      needsTunnel: false,
      requestTimeoutSec: 30,
      readyTimeoutSec: 30
    }).initializationGraceSec).toBe(0);
  });

  it("honors a longer configured Ready timeout", () => {
    expect(realBusinessDeadlineBudget({
      plannedDurationSec: 9,
      remotePullSec: 2,
      needsTunnel: true,
      requestTimeoutSec: 10,
      readyTimeoutSec: 45
    })).toMatchObject({ initializationGraceSec: 50, pullGraceSec: 30, totalSec: 89 });
  });
});

describe("summarizeJobTiming", () => {
  it("advances elapsed time for a running job", () => {
    const jobs = [{ status: "running", startedAt: "2026-08-17T00:00:00.000Z", durationSec: 60 }];

    expect(summarizeJobTiming(jobs, Date.parse("2026-08-17T00:00:12.900Z"))).toEqual({
      elapsedSec: 12,
      plannedSec: 60,
      remainingSec: 48,
      running: true
    });
  });

  it("calculates elapsed time using localStartedAtMs when remote clock drifts into the future", () => {
    const localStart = Date.now() - 25000;
    const jobs = [{
      status: "running",
      startedAt: new Date(Date.now() + 60000).toISOString(), // 远程 Agent 时钟超前 1 分钟
      localStartedAtMs: localStart,
      durationSec: 60
    }];

    const timing = summarizeJobTiming(jobs, Date.now());
    expect(timing.elapsedSec).toBeGreaterThanOrEqual(24);
    expect(timing.elapsedSec).toBeLessThanOrEqual(26);
    expect(timing.plannedSec).toBe(60);
    expect(timing.remainingSec).toBeLessThanOrEqual(36);
    expect(timing.running).toBe(true);
  });

  it("freezes terminal elapsed time at the Agent finish timestamp", () => {
    const jobs = [{
      status: "done",
      startedAt: "2026-08-17T00:00:00.000Z",
      finishedAt: "2026-08-17T00:00:37.000Z",
      durationSec: 60
    }];

    expect(summarizeJobTiming(jobs, Date.parse("2026-08-17T01:00:00.000Z"))).toEqual({
      elapsedSec: 37,
      plannedSec: 60,
      remainingSec: 0,
      running: false
    });
  });

  it("freezes terminal elapsed time at the Agent summary duration when finishedAt is missing", () => {
    const jobs = [{
      status: "stopped",
      startedAt: "2026-08-17T00:00:00.000Z",
      durationSec: 172800,
      summary: { elapsed_sec: 3068 }
    }];

    expect(summarizeJobTiming(jobs, Date.parse("2026-08-17T04:46:31.000Z"))).toEqual({
      elapsedSec: 3068,
      plannedSec: 172800,
      remainingSec: 0,
      running: false
    });
  });

  it("handles clock drift for finished jobs using localStartedAtMs or falling back to plannedSec", () => {
    // 跨机时间漂移导致 finishedAt < startedAt，但有 localStartedAtMs
    const localStart = Date.parse("2026-08-17T00:00:00.000Z");
    const driftedJobsWithLocal = [{
      status: "done",
      startedAt: "2026-08-17T00:05:00.000Z",
      finishedAt: "2026-08-17T00:00:50.000Z",
      localStartedAtMs: localStart,
      durationSec: 60
    }];
    expect(summarizeJobTiming(driftedJobsWithLocal, localStart + 50000)).toEqual({
      elapsedSec: 50,
      plannedSec: 60,
      remainingSec: 0,
      running: false
    });

    // 跨机时间漂移导致 finishedAt < startedAt，无 localStartedAtMs，但为 done 终态回退至计划时长
    const driftedJobsWithoutLocal = [{
      status: "done",
      startedAt: "2026-08-17T00:05:00.000Z",
      finishedAt: "2026-08-17T00:00:50.000Z",
      durationSec: 60
    }];
    expect(summarizeJobTiming(driftedJobsWithoutLocal, Date.parse("2026-08-17T00:06:00.000Z"))).toEqual({
      elapsedSec: 60,
      plannedSec: 60,
      remainingSec: 0,
      running: false
    });
  });
});

describe("guardWireGuardLoadCompletion", () => {
  const job = {
    strategy: "wireguard_namespace",
    loadMode: true,
    durationSec: 60,
    startedAt: "2026-08-17T00:00:00.000Z"
  };

  it("keeps an early done status running until the configured duration is reached", () => {
    expect(guardWireGuardLoadCompletion(
      job,
      "done",
      { elapsed_sec: 1 },
      "2026-08-17T00:00:01.000Z",
      Date.parse("2026-08-17T00:00:01.000Z")
    )).toEqual({ status: "running" });
  });

  it("accepts done after the configured duration", () => {
    expect(guardWireGuardLoadCompletion(
      job,
      "done",
      { elapsed_sec: 60 },
      "2026-08-17T00:01:00.000Z",
      Date.parse("2026-08-17T00:01:00.000Z")
    )).toEqual({ status: "done" });
  });

  it("accepts a stale done response only after the configured wall-clock duration", () => {
    expect(guardWireGuardLoadCompletion(
      job,
      "done",
      { elapsed_sec: 1 },
      "2026-08-17T00:00:01.000Z",
      Date.parse("2026-08-17T00:01:00.000Z")
    )).toMatchObject({ status: "done", acceptedAfterDeadline: true });
  });

  it("does not alter validation or failure terminal states", () => {
    expect(guardWireGuardLoadCompletion({ ...job, loadMode: false }, "done")).toEqual({ status: "done" });
    expect(guardWireGuardLoadCompletion(job, "failed")).toEqual({ status: "failed" });
  });

  it("keeps done running when the Agent provides no duration evidence yet", () => {
    expect(guardWireGuardLoadCompletion({ ...job, startedAt: undefined }, "done")).toEqual({ status: "running" });
  });
});

describe("isTransientAgentPollingError", () => {
  it("recognizes reverse Agent transport interruptions", () => {
    expect(isTransientAgentPollingError(new Error("HTTP 502, timed out waiting for reverse Agent agt-1"))).toBe(true);
    expect(isTransientAgentPollingError("reverse Agent agt-1 is not connected")).toBe(true);
    expect(isTransientAgentPollingError(new Error("context deadline exceeded (Client.Timeout exceeded while awaiting headers)"))).toBe(true);
    expect(isTransientAgentPollingError(new Error("网络请求超时（30 秒）：http://127.0.0.1:18081/api/agent/proxy"))).toBe(true);
  });

  it("does not hide task-level API failures", () => {
    expect(isTransientAgentPollingError(new Error("HTTP 400: invalid scenario"))).toBe(false);
    expect(isTransientAgentPollingError(new Error("HTTP 404: job not found"))).toBe(false);
    expect(isTransientAgentPollingError(new Error("reverse Agent agt-1 command failed: invalid scenario"))).toBe(false);
  });
});

describe("transientPollingFallback", () => {
  const notice = (attempt: number, detail: string) => `状态同步暂时中断（第 ${attempt} 次）：${detail}`;
  const proxyTimeout = new Error("网络请求超时（30 秒）：http://127.0.0.1:18081/api/agent/proxy");

  it("keeps a running job running when one status call times out", () => {
    expect(transientPollingFallback({ status: "running" }, proxyTimeout, notice)).toEqual({
      status: "running",
      statusSyncFailures: 1,
      error: "状态同步暂时中断（第 1 次）：网络请求超时（30 秒）：http://127.0.0.1:18081/api/agent/proxy"
    });
  });

  it("promotes a starting job and counts consecutive failures", () => {
    const fallback = transientPollingFallback({ status: "starting", statusSyncFailures: 2 }, "reverse Agent agt-1 is not connected", notice);
    expect(fallback?.status).toBe("running");
    expect(fallback?.statusSyncFailures).toBe(3);
  });

  it("never flips a finished job back to failed", () => {
    expect(transientPollingFallback({ status: "done" }, proxyTimeout, notice)).toBeNull();
    expect(transientPollingFallback({ status: "stopped" }, proxyTimeout, notice)).toBeNull();
    expect(transientPollingFallback({ status: "failed", error: "exit status 1" }, proxyTimeout, notice)).toBeNull();
  });

  it("still fails a running job when the Agent reported a real error", () => {
    expect(transientPollingFallback({ status: "running" }, new Error("HTTP 400: invalid scenario"), notice)).toBeNull();
  });
});

describe("phaseFromJobsDuringPoll", () => {
  const doneJob = {
    agentId: "agent-1",
    label: "Agent 1",
    baseUrl: "http://agent-1",
    jobId: "job-1",
    status: "done",
    concurrency: 1
  };

  it("keeps a terminal poll snapshot running when the phase is still active", () => {
    expect(phaseFromJobsDuringPoll([doneJob], true)).toBe("running");
  });

  it("uses the normal terminal phase when the poll should complete", () => {
    expect(phaseFromJobsDuringPoll([doneJob], false)).toBe("done");
    expect(phaseFromJobsDuringPoll([], true)).toBe("idle");
  });
});

describe("normalizeFinishedAt", () => {
  it("treats Go zero time as unfinished", () => {
    expect(normalizeFinishedAt("0001-01-01T00:00:00Z")).toBeUndefined();
    expect(normalizeFinishedAt("")).toBeUndefined();
    expect(normalizeFinishedAt(undefined)).toBeUndefined();
    expect(normalizeFinishedAt("not-a-date")).toBeUndefined();
  });

  it("keeps real finished timestamps", () => {
    expect(normalizeFinishedAt("2026-09-22T18:00:02.870571314+08:00")).toBe("2026-09-22T18:00:02.870571314+08:00");
  });
});

describe("summarizeJobTiming with agent zero time", () => {
  it("keeps elapsed advancing while running even when finished_at is Go zero time", () => {
    const now = Date.now();
    const jobs = [{
      status: "running",
      startedAt: new Date(now - 20000).toISOString(),
      finishedAt: "0001-01-01T00:00:00Z",
      localStartedAtMs: now - 20000,
      durationSec: 60
    }];
    const timing = summarizeJobTiming(jobs as any, now);
    expect(timing.running).toBe(true);
    expect(timing.plannedSec).toBe(60);
    expect(timing.elapsedSec).toBeGreaterThanOrEqual(20);
    expect(timing.remainingSec).toBeLessThanOrEqual(40);
    expect(isTerminalJobStatus(jobs[0].status)).toBe(false);
  });
});

describe("interrupted status handling", () => {
  it("treats interrupted as a terminal job status", () => {
    expect(isTerminalJobStatus("interrupted")).toBe(true);
    expect(isTerminalJobStatus("INTERRUPTED")).toBe(true);
  });

  it("maps interrupted jobs to the stopped phase instead of running", () => {
    expect(phaseFromJobs([{ status: "interrupted" }] as any)).toBe("stopped");
    expect(phaseFromJobs([{ status: "done" }, { status: "interrupted" }] as any)).toBe("stopped");
    expect(phaseFromJobsDuringPoll([{ status: "interrupted" }] as any, false)).toBe("stopped");
  });
});
