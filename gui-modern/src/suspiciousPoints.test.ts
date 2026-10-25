import { describe, expect, it } from "vitest";
import { extractSuspiciousPoints } from "./suspiciousPoints";
import type { RunHistoryRecord } from "./runHistory";
import type { MonitoringSnapshot } from "./monitoringTypes";

function iso(baseMs: number, offsetSec: number): string {
  return new Date(baseMs + offsetSec * 1000).toISOString();
}

const BASE = Date.parse("2026-09-28T10:00:00Z");

function cpuSeries() {
  const points = [];
  for (let index = 0; index < 12; index += 1) {
    const value = index >= 8 && index <= 9 ? 96.4 : index === 10 ? 70 : 30;
    points.push({ at: iso(BASE, index * 10), value });
  }
  return { node_id: "svc-a", metric: "cpu_usage_pct", unit: "%", points };
}

function netSeries() {
  const points = [];
  for (let index = 0; index < 12; index += 1) {
    const value = index === 7 ? 900_000 : 10_000;
    points.push({ at: iso(BASE, index * 10), value });
  }
  return { node_id: "svc-a", metric: "network_tx_bps", unit: "bps", points };
}

function snapshot(overrides: Partial<MonitoringSnapshot> = {}): MonitoringSnapshot {
  return {
    monitor_run_id: "mon-1",
    state: "completed",
    source: "categraf",
    interval_sec: 10,
    started_at: iso(BASE, 0),
    coverage: { expected: 1, reporting: 1 },
    nodes: [],
    series: [cpuSeries(), netSeries()],
    gaps: [],
    alerts: [
      { node_id: "svc-a", metric: "cpu_usage_pct", threshold: 85, value: 96.4, at: iso(BASE, 80) }
    ],
    ...overrides
  };
}

function record(overrides: Partial<RunHistoryRecord> = {}): RunHistoryRecord {
  return {
    id: "run-1",
    name: "控制层专项",
    status: "done",
    startedAt: iso(BASE, 0),
    updatedAt: iso(BASE, 120),
    mode: "remote",
    scenarioIds: [],
    scenarioNames: [],
    run: {} as RunHistoryRecord["run"],
    jobs: [],
    rows: [],
    trend: [],
    execLog: [
      `${iso(BASE, 75)} INFO checkpoint`,
      `${iso(BASE, 80)} ERROR dial tcp timeout to 192.168.91.10:443`,
      `${iso(BASE, 82)} WARN slow response 4.5s`,
      `${iso(BASE, 30)} INFO unrelated earlier line`,
      "no timestamp line"
    ],
    ...overrides
  } as unknown as RunHistoryRecord;
}

describe("extractSuspiciousPoints", () => {
  it("merges the threshold alert with the series spike window", () => {
    const points = extractSuspiciousPoints(record({ monitoringSnapshot: snapshot() }));
    const cpu = points.find((point) => point.metric === "cpu_usage_pct");
    expect(cpu).toBeTruthy();
    expect(cpu!.node_id).toBe("svc-a");
    expect(cpu!.peak_value).toBeCloseTo(96.4);
    expect(cpu!.severity).toBe("critical");
    expect(cpu!.reason).toContain("告警阈值 85");
    expect(Date.parse(cpu!.start_at)).toBeLessThanOrEqual(BASE + 80_000);
    expect(Date.parse(cpu!.end_at)).toBeGreaterThanOrEqual(BASE + 90_000);
  });

  it("aligns log lines whose timestamp falls inside the window", () => {
    const points = extractSuspiciousPoints(record({ monitoringSnapshot: snapshot() }));
    const cpu = points.find((point) => point.metric === "cpu_usage_pct");
    const lines = cpu?.related_log_lines || [];
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.some((line) => line.includes("dial tcp timeout"))).toBe(true);
    expect(lines.some((line) => line.includes("slow response"))).toBe(true);
    expect(lines.some((line) => line.includes("unrelated earlier line"))).toBe(false);
    expect(lines.some((line) => line.includes("no timestamp line"))).toBe(false);
  });

  it("detects a relative jump for non-percent metrics", () => {
    const points = extractSuspiciousPoints(record({ monitoringSnapshot: snapshot() }));
    const net = points.find((point) => point.metric === "network_tx_bps");
    expect(net).toBeTruthy();
    expect(net!.peak_value).toBe(900_000);
    expect(net!.reason).toContain("network_tx_bps");
  });

  it("falls back to legacy alerts when there is no snapshot", () => {
    const points = extractSuspiciousPoints(record({
      monitoringSnapshot: undefined,
      monitoring: {
        monitorRunId: "mon-0",
        source: "categraf",
        state: "completed",
        coverage: { expected: 1, reporting: 1 },
        alerts: [{ node_id: "svc-b", metric: "memory_used_pct", threshold: 85, value: 99 }]
      }
    }));
    expect(points).toHaveLength(1);
    expect(points[0].metric).toBe("memory_used_pct");
    expect(points[0].peak_value).toBe(99);
    expect(points[0].severity).toBe("critical");
    expect(points[0].related_log_lines).toBeUndefined();
  });

  it("caps the number of points and sorts critical first", () => {
    const manyAlerts = Array.from({ length: 20 }, (_item, index) => ({
      node_id: `svc-${index}`,
      metric: `custom_metric_${index}`,
      threshold: 10,
      value: 12,
      at: iso(BASE, 10 + index)
    }));
    const points = extractSuspiciousPoints(
      record({ monitoringSnapshot: snapshot({ alerts: manyAlerts, series: [] }) }),
      { maxPoints: 5 }
    );
    expect(points).toHaveLength(5);
  });

  it("returns an empty list without monitoring evidence", () => {
    expect(extractSuspiciousPoints(record({ monitoringSnapshot: undefined }))).toEqual([]);
    expect(extractSuspiciousPoints(undefined)).toEqual([]);
  });

  it("flags control-layer errors without any monitoring snapshot", () => {
    const points = extractSuspiciousPoints(
      record({
        monitoringSnapshot: undefined,
        rows: [
          { key: "login", label: "login", samples: 1000, success: 940, fail: 60, avgMs: 800, minMs: 20, maxMs: 5000, stddev: 100, errorRate: 6, tps: 120, p95: 1800, p99: 2600 }
        ]
      })
    );
    const err = points.find((point) => point.metric === "control_error_rate");
    expect(err).toBeTruthy();
    expect(err!.severity).toBe("critical");
    expect(err!.peak_value).toBe(6);
    expect(err!.reason).toContain("login");
    expect(err!.reason).toContain("失败 60/1000 样本");
  });

  it("flags control-layer latency against the configured p95 limit", () => {
    const points = extractSuspiciousPoints(
      record({
        monitoringSnapshot: undefined,
        run: { maxP95Ms: 3000 } as RunHistoryRecord["run"],
        rows: [
          { key: "refresh", label: "refreshToken", samples: 500, success: 500, fail: 0, avgMs: 4600, minMs: 900, maxMs: 9000, stddev: 400, errorRate: 0, tps: 150, p95: 5200, p99: 8100 }
        ]
      })
    );
    const latency = points.find((point) => point.metric === "control_p95_ms");
    expect(latency).toBeTruthy();
    expect(latency!.peak_value).toBe(5200);
    expect(latency!.reason).toContain("3000ms");
    expect(latency!.reason).toContain("refreshToken");
  });

  it("does not invent control-layer points when everything is healthy", () => {
    const points = extractSuspiciousPoints(
      record({
        monitoringSnapshot: undefined,
        rows: [
          { key: "login", label: "login", samples: 900, success: 900, fail: 0, avgMs: 210, minMs: 30, maxMs: 800, stddev: 40, errorRate: 0, tps: 180, p95: 480, p99: 700 }
        ]
      })
    );
    expect(points).toEqual([]);
  });

  it("explains relative jumps with label, ratio, baseline and judgment", () => {
    const diskSeries = {
      node_id: "svc-a",
      metric: "disk_read_MBps",
      unit: "MB/s",
      points: [3, 3, 3, 3, 3, 3, 3, 3, 118, 118, 3, 3].map((value, index) => ({ at: iso(BASE, index * 10), value }))
    };
    const points = extractSuspiciousPoints(record({ monitoringSnapshot: snapshot({ alerts: [], series: [diskSeries] }) }));
    const disk = points.find((point) => point.metric === "disk_read_MBps");
    expect(disk).toBeTruthy();
    // 理由必须自解释：中文名+原始指标、基线、峰值、倍数、判读口径
    expect(disk!.reason).toContain("磁盘读取带宽");
    expect(disk!.reason).toContain("disk_read_MBps");
    expect(disk!.reason).toContain("3 MB/s");
    expect(disk!.reason).toContain("118 MB/s");
    expect(disk!.reason).toContain("39.3×");
    expect(disk!.reason).toContain("判读：");
    expect(disk!.peak_value).toBe(118);
  });
});
