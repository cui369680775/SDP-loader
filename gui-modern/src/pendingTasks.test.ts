import { describe, expect, it } from "vitest";
import { collectPendingStopTargets, collectRecordStopTargets, recordHasPendingJobs, summarizePendingTargets } from "./pendingTasks";

const record = (patch: any) => ({
  id: "run-1",
  name: "任务一",
  status: "running",
  startedAt: "",
  updatedAt: "",
  mode: "remote",
  scenarioIds: [],
  scenarioNames: [],
  run: {},
  jobs: [],
  rows: [],
  trend: [],
  ...patch
}) as any;

describe("pendingTasks", () => {
  it("ignores terminal jobs but keeps running ones", () => {
    expect(recordHasPendingJobs(record({ jobs: [{ status: "done" }] }))).toBe(false);
    expect(recordHasPendingJobs(record({ jobs: [{ status: "failed" }] }))).toBe(false);
    expect(recordHasPendingJobs(record({ jobs: [{ status: "interrupted" }] }))).toBe(false);
    expect(recordHasPendingJobs(record({ jobs: [{ status: "running" }] }))).toBe(true);
    expect(recordHasPendingJobs(record({ tunnelJobs: [{ status: "starting" }] }))).toBe(true);
  });

  it("routes control jobs to /api/run and composite jobs to /api/mixed", () => {
    const control = collectRecordStopTargets(record({ jobs: [{ status: "running", jobId: "j1", baseUrl: "http://a" }] }));
    expect(control.map((t) => t.path)).toEqual(["/api/run/j1/stop"]);
    const composite = collectRecordStopTargets(record({ domain: "composite", jobs: [{ status: "running", jobId: "j2", baseUrl: "http://a" }] }));
    expect(composite.map((t) => t.path)).toEqual(["/api/mixed/j2/stop"]);
  });

  it("covers tunnel, business and wireguard client jobs with their own endpoints", () => {
    const targets = collectRecordStopTargets(record({
      tunnelJobs: [{ status: "running", jobId: "t1", baseUrl: "http://a" }],
      businessJobs: [
        { status: "running", jobId: "b1", baseUrl: "http://a" },
        { status: "running", jobId: "b2", baseUrl: "http://a", strategy: "wireguard_namespace" }
      ],
      wireGuardClientsJobs: [{ status: "running", jobId: "w1", baseUrl: "http://a" }]
    }));
    expect(targets.map((t) => t.path).sort()).toEqual([
      "/api/business/b1/stop",
      "/api/tunnel/iperf3/t1/stop",
      "/api/wireguard/clients/b2/stop",
      "/api/wireguard/clients/w1/stop"
    ]);
  });

  it("skips terminal jobs and jobs missing jobId/baseUrl", () => {
    const targets = collectRecordStopTargets(record({
      jobs: [
        { status: "done", jobId: "d1", baseUrl: "http://a" },
        { status: "running", baseUrl: "http://a" },
        { status: "running", jobId: "r1" }
      ]
    }));
    expect(targets).toHaveLength(0);
  });

  it("summarizes by record and de-duplicates identical targets", () => {
    const records = [
      record({ id: "run-1", name: "任务一", jobs: [{ status: "running", jobId: "j1", baseUrl: "http://a" }] }),
      record({ id: "run-2", name: "任务二", domain: "composite", jobs: [{ status: "running", jobId: "j2", baseUrl: "http://a" }] }),
      record({ id: "run-3", name: "已完成", status: "done", jobs: [{ status: "done", jobId: "j3", baseUrl: "http://a" }] })
    ];
    const targets = collectPendingStopTargets(records);
    const summary = summarizePendingTargets(targets);
    expect(summary).toHaveLength(2);
    expect(summary.map((s) => s.recordName)).toEqual(["任务一", "任务二"]);
    expect(summary.every((s) => s.count === 1)).toBe(true);
    // 去重：同一目标重复传入不会重复计数
    expect(summarizePendingTargets([...targets, ...targets])).toEqual(summary);
  });
});
