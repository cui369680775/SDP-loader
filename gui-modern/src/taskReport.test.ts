import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "./defaults_jmx";
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport, scopeReportInput, type ReportDomain } from "./reportExport";
import { buildTaskReportInput } from "./taskReport";
import type { RunHistoryRecord } from "./runHistory";
import type { MonitoringSnapshot } from "./monitoringTypes";

const monitoring: MonitoringSnapshot = {
  monitor_run_id: "monitor-1", test_run_id: "task-1", state: "completed", source: "prometheus", interval_sec: 10,
  started_at: "2026-10-19T00:00:00Z", coverage: { expected: 1, reporting: 1 }, nodes: [{ node_id: "node-1" }],
  series: [{ node_id: "node-1", metric: "custom_metric", unit: "count", points: [{ at: "first", value: null }, { at: "second", value: 42 }] }],
  gaps: [{ node_id: "node-1", at: "first", reason: "missing sample" }], alerts: []
};

function record(domain: RunHistoryRecord["domain"]): RunHistoryRecord {
  return {
    id: "task-1", name: "task-1", domain, status: "done", mode: "remote", startedAt: monitoring.started_at, updatedAt: monitoring.started_at,
    run: { ...DEFAULT_MODEL.run, host: "task-host", concurrency: 42 }, scenarioIds: [], scenarioNames: ["task-scenario"],
    jobs: [], rows: [
      { label: "overall", samples: 7, success: 7, fail: 0, tps: 1, avgMs: 5, minMs: 1, maxMs: 7, p95: 6, p99: 7 },
      { label: "login", samples: 7, success: 7, fail: 0, tps: 1, avgMs: 5, minMs: 1, maxMs: 7, p95: 6, p99: 7 }
    ],
    trend: [{ at: "first", samples: 7, success: 7, fail: 0, tps: 1, avgMs: 5, p95: 6, p99: 7 }],
    summary: { marker: "control-only", per_step_errors: { login: { timeout: 1 } } },
    businessSummary: { marker: "business-only", total_requests: 12 },
    wireGuardClientsJobs: [{ jobId: "client-only", label: "client", baseUrl: "http://client", status: "done", concurrency: 1 } as any],
    tunnelSummaries: [{ agent: "tunnel-only", server: "server", port: 5201, protocol: "tcp", sentMbps: 10, receivedMbps: 9 } as any],
    monitoringSnapshot: monitoring
  };
}

describe("task-scoped reports", () => {
  it.each(["control", "business", "wireguard", "tunnel", "composite"] as const)("isolates %s results even when old history contains other specialties", (domain) => {
    const input = buildTaskReportInput(record(domain), []);
    const json = JSON.parse(buildJsonReport(input.rows, input.failures, input.meta, input.tunnels, input.business, input.wireguard, input.trend));
    expect(json.meta.jobId).toBe("task-1");
    expect(json.meta.host).toBe("task-host");
    expect(json.meta.concurrency).toBe(42);
    expect(json.meta.scenarioNames).toEqual(["task-scenario"]);
    expect(json.controlRows.length > 0).toBe(["control", "composite"].includes(domain));
    expect(json.controlTrend.length > 0).toBe(["control", "composite"].includes(domain));
    expect(Boolean(json.business.summary)).toBe(["business", "wireguard", "composite"].includes(domain));
    expect(Boolean(json.wireguard.jobs?.length)).toBe(["wireguard", "composite"].includes(domain));
    expect(json.tunnelRows.length > 0).toBe(["tunnel", "composite"].includes(domain));
    expect(json.meta.monitoring).toEqual(monitoring);
    const text = [
      buildMarkdownReport(input.rows, input.failures, input.meta, input.tunnels, input.business, input.wireguard, input.trend),
      buildHtmlReport(input.rows, input.failures, input.meta, input.tunnels, input.business, input.wireguard, input.trend),
      buildCsvReport(input.rows, input.failures, input.tunnels, input.meta, input.business, input.wireguard, input.trend)
    ].join("\n");
    if (!["tunnel", "composite"].includes(domain)) expect(text).not.toContain("tunnel-only");
    if (!["wireguard", "composite"].includes(domain)) expect(text).not.toContain("client-only");
  });

  it("recognizes real-business tasks stored under the composite history domain", () => {
    const source = record("composite");
    source.summary = { kind: "mixed_journey_multi_agent", business: source.businessSummary };
    const input = buildTaskReportInput(source, []);
    expect(input.meta.domain).toBe("realBusiness");
    expect(input.rows).toEqual([]);
    expect(input.tunnels).toEqual([]);
    expect(input.business.summary).toEqual(source.businessSummary);
  });

  it("drops monitoring and screenshots belonging to another task", () => {
    const source = record("control");
    source.monitoringSnapshot = { ...monitoring, test_run_id: "old-task" };
    expect(buildTaskReportInput(source, []).meta.monitoring).toBeUndefined();
    const scoped = scopeReportInput({ rows: [], failures: [], tunnels: [], business: {}, wireguard: {}, controlTrend: [], meta: {
      jobId: "task-1", scope: "specialty", domain: "control", monitoring: source.monitoringSnapshot,
      monitoringScreenshots: [{ testRunId: "old-task", nodeId: "old-node", title: "old image", dataUrl: "data:image/png;base64,aGVsbG8=" }]
    } });
    expect(scoped.meta.monitoring).toBeUndefined();
    expect(scoped.meta.monitoringScreenshots).toEqual([]);
  });

  it("filters real-business metadata and all raw objects in every specialty builder", () => {
    const input = buildTaskReportInput(record("control"), []);
    input.meta.realBusinessPlan = { marker: "foreign-plan" };
    input.meta.realBusinessAcceptance = { title: "foreign-acceptance" };
    const json = JSON.parse(buildJsonReport(input.rows, input.failures, input.meta, record("tunnel").tunnelSummaries, { summary: { marker: "foreign-business" } }, { jobs: [{ jobId: "foreign-client" }] }));
    expect(JSON.stringify(json)).not.toMatch(/foreign-|tunnel-only/);
  });

  it("keeps null samples, unsupported metrics, gaps and all points in raw exports", () => {
    const input = buildTaskReportInput(record("tunnel"), []);
    const json = JSON.parse(buildJsonReport([], [], input.meta, input.tunnels));
    expect(json.meta.monitoring.series[0].points[0].value).toBeNull();
    expect(json.meta.monitoring.gaps).toEqual(monitoring.gaps);
    const csv = buildCsvReport([], [], input.tunnels, input.meta);
    expect(csv).toContain("custom_metric");
    expect(csv).toContain("second");
    expect(csv).toContain("42");
  });
});
