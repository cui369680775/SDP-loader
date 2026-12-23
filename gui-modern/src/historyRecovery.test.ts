import { describe, expect, it } from "vitest";
import { hasUsableJobSummary, needsHistoryRecovery, rebuildTerminalControlRecord, type RecoverableHistoryRecord } from "./historyRecovery";

function job(jobId: string, overrides: Record<string, any> = {}) {
  return {
    jobId,
    label: "local/" + jobId,
    baseUrl: "http://127.0.0.1:60442",
    status: "done",
    finishedAt: "2026-12-20T14:44:30.838+08:00",
    error: "",
    summary: {
      total_steps: 100,
      successful_steps: 99,
      failed_steps: 1,
      overall_rps: 10,
      overall_avg_ms: 100,
      overall_p95_ms: 200,
      overall_p99_ms: 300,
      steps: {
        login: { count: 100, success: 99, fail: 1, rps: 10, avg_ms: 100, p95_ms: 200, p99_ms: 300 }
      }
    },
    ...overrides
  };
}

function record(overrides: Partial<RecoverableHistoryRecord> = {}): RecoverableHistoryRecord {
  return {
    id: "run-1",
    name: "完整登录链路（含登出）",
    status: "interrupted",
    startedAt: "2026-12-18T06:44:28.836Z",
    updatedAt: "2026-12-21T01:33:28.396Z",
    finishedAt: "2026-12-21T01:33:28.396Z",
    mode: "remote",
    domain: "control",
    scenarioIds: ["full"],
    scenarioNames: ["完整登录链路（含登出）"],
    run: {} as any,
    jobs: [job("req-local", { status: "interrupted", error: "无法从执行端确认任务状态: 历史记录对应的 Agent 不存在" })],
    rows: [{ key: "overall", label: "overall", samples: 12, success: 12, fail: 0, avgMs: 100, tps: 1, p95: 100, p99: 100 } as any],
    trend: [],
    error: "无法从执行端确认任务状态: 历史记录对应的 Agent 不存在",
    monitoring: { monitorRunId: "m-1", source: "categraf", state: "collecting", coverage: { expected: 3, reporting: 3 }, gaps: [], alerts: [] },
    monitoringSnapshot: {
      monitor_run_id: "m-1", source: "categraf", state: "collecting", interval_sec: 10,
      started_at: "2026-12-18T06:44:27Z", coverage: { expected: 3, reporting: 3 }, nodes: [], series: [], gaps: [], alerts: []
    } as any,
    ...overrides
  };
}

describe("historyRecovery", () => {
  it("detects false-interrupted local jobs and resultStale marks", () => {
    expect(needsHistoryRecovery(record())).toBe(true);
    expect(needsHistoryRecovery(record({
      status: "done",
      error: undefined,
      jobs: [job("req-local")],
      resultStale: true
    }))).toBe(true);
    expect(needsHistoryRecovery(record({
      status: "done",
      error: undefined,
      jobs: [job("req-local")]
    }))).toBe(false);
    expect(needsHistoryRecovery(record({
      status: "stopped",
      error: "stopped by user",
      jobs: [job("req-local", { status: "stopped", error: "stopped by user" })]
    }))).toBe(false);
  });

  it("rebuilds rows, summary, status and monitoring state from final job summaries", () => {
    const jobs = [
      job("req-a", { finishedAt: "2026-12-20T14:44:30.54285889+08:00" }),
      job("req-b", { finishedAt: "2026-12-20T14:44:30.971483519+08:00" })
    ];
    const trend = [{ at: "2026-12-18T06:44:00.000Z", samples: 100, success: 99, fail: 1, tps: 20, avgMs: 100, p95: 200, p99: 300 }];
    const updated = rebuildTerminalControlRecord(record({ resultStale: true }), jobs, trend);

    expect(updated.status).toBe("done");
    expect(updated.error).toBeUndefined();
    expect(updated.finishedAt).toBe("2026-12-20T14:44:30.971483519+08:00");
    expect(updated.summary?.total_steps).toBe(200);
    expect((updated.rows || []).find((row) => row.label === "overall")?.samples).toBe(200);
    expect(updated.trend).toEqual(trend);
    expect(updated.monitoring?.state).toBe("partial");
    expect(updated.monitoringSnapshot?.state).toBe("partial");
    expect(updated.resultStale).toBeUndefined();
  });

  it("keeps existing rows when a job summary is a truncated stub", () => {
    expect(hasUsableJobSummary({ truncated: true, bytes: 100, note: "x" })).toBe(false);
    const jobs = [
      job("req-a"),
      job("req-b", { summary: { truncated: true, bytes: 100, note: "large payload kept in task output directory" } })
    ];
    const original = record({ resultStale: true });
    const updated = rebuildTerminalControlRecord(original, jobs);
    expect(updated.rows).toBe(original.rows);
    expect(updated.summary).toBe(original.summary);
    expect(updated.status).toBe("done");
  });
});
