import { describe, expect, it } from "vitest";
import {
  reconstructConnectionTimeline,
  concurrentConnectionsTrendOption,
  connectionRateAndQualityOption,
  newConnectionsRateTrendOption,
  onlineUsersTrendOption
} from "./connectionMonitoring";

describe("connectionMonitoring", () => {
  it("reconstructs timeline from hold_open_connection_windows", () => {
    const capacity = {
      max_business_tcp_tls_connections: 500,
      hold_open_connection_windows: [
        { started_at_unix_ms: 100000, ended_at_unix_ms: 120000, connections: 250 },
        { started_at_unix_ms: 105000, ended_at_unix_ms: 125000, connections: 250 }
      ],
      new_business_connections_per_sec_buckets: {
        "100": 50,
        "105": 50
      }
    };

    const points = reconstructConnectionTimeline(capacity, 500, 10);
    expect(points.length).toBeGreaterThan(0);

    // At 100s, only first window is active: 250
    const pointAt100 = points.find((p) => p.timestamp === 100000);
    expect(pointAt100?.clientConnections).toBe(250);

    // At 110s, both windows are active: 500
    const pointAt110 = points.find((p) => p.timestamp === 110000);
    expect(pointAt110?.clientConnections).toBe(500);

    // Check target and readyClients
    expect(pointAt110?.targetConnections).toBe(500);
    expect(pointAt110?.readyClients).toBe(10);
  });

  it("refuses to invent a ramp when no windows, buckets or run envelope exist", () => {
    const capacity = {
      max_business_tcp_tls_connections: 1000,
      new_business_connections_per_sec: 100
    };
    const points = reconstructConnectionTimeline(capacity, 1000, 20);
    expect(points).toEqual([]);
  });

  it("draws an honest zero line on the real run envelope when nothing connected", () => {
    const capacity = {
      max_business_tcp_tls_connections: 0,
      new_business_connections_per_sec: 0
    };
    const points = reconstructConnectionTimeline(
      capacity,
      10000,
      300,
      { startedAtMs: 1_000_000, endedAtMs: 1_060_000 }
    );
    expect(points.length).toBe(2);
    expect(points[0].timestamp).toBe(1_000_000);
    expect(points[1].timestamp).toBe(1_060_000);
    expect(points.every((p) => p.clientConnections === 0)).toBe(true);
    expect(points[0].targetConnections).toBe(10000);
  });

  it("aligns backend samples by timestamp instead of smearing the latest value", () => {
    const capacity = {
      max_business_tcp_tls_connections: 100,
      hold_open_connection_windows: [
        { started_at_unix_ms: 100000, ended_at_unix_ms: 130000, connections: 100 }
      ]
    };
    const points = reconstructConnectionTimeline(
      capacity,
      100,
      5,
      undefined,
      [
        { atMs: 105000, activeConnections: 40 },
        { atMs: 125000, activeConnections: 90 }
      ]
    );
    const at110 = points.find((p) => p.timestamp === 110000);
    const at130 = points.find((p) => p.timestamp === 130000);
    expect(at110?.backendConnections).toBe(40);
    expect(at130?.backendConnections).toBe(90);
  });

  it("keeps the backend series visible when the only observation is zero", () => {
    const opt = concurrentConnectionsTrendOption([
      {
        time: "12:00:00",
        timestamp: 1000,
        clientConnections: 0,
        backendConnections: 0,
        targetConnections: 100,
        newConnectionsPerSec: 0,
        readyClients: 5
      }
    ], 100);
    expect(opt.legend.data).toContain("后端维持连接");
  });

  it("generates valid ECharts options", () => {
    const points = [
      {
        time: "12:00:00",
        timestamp: 1000,
        clientConnections: 100,
        backendConnections: 98,
        targetConnections: 100,
        newConnectionsPerSec: 50,
        readyClients: 5
      }
    ];

    const trendOpt = concurrentConnectionsTrendOption(points, 100);
    expect(trendOpt.series.length).toBeGreaterThanOrEqual(3);
    expect(trendOpt.legend.data).toContain("客户端维持连接");
    expect(trendOpt.legend.data).toContain("后端维持连接");

    const rateOpt = connectionRateAndQualityOption(points);
    expect(rateOpt.series[0].name).toBe("新建速率(CPS)");

    const cpsTrendOpt = newConnectionsRateTrendOption(points, 100);
    expect(cpsTrendOpt.series.length).toBeGreaterThanOrEqual(2);
    expect(cpsTrendOpt.legend.data).toContain("实测新建速率(CPS)");
    expect(cpsTrendOpt.legend.data).toContain("目标CPS基准线");
  });

  it("generates onlineUsersTrendOption with real points and empty fallback", () => {
    const realPoints = [
      { time: "18:00:00", online: 0, target: 500 },
      { time: "18:00:03", online: 150, target: 500 },
      { time: "18:00:06", online: 480, target: 500 }
    ];
    const optWithPoints = onlineUsersTrendOption(480, 500, 60, 50, realPoints);
    expect(optWithPoints.xAxis.data).toEqual(["18:00:00", "18:00:03", "18:00:06"]);
    expect(optWithPoints.series[0].data).toEqual([0, 150, 480]);
    expect(optWithPoints.series[1].data).toEqual([500, 500, 500]);
    expect(optWithPoints.yAxis.max).toBeGreaterThanOrEqual(500);

    const optEmpty = onlineUsersTrendOption(0, 0, 60, 0, []);
    expect(optEmpty.xAxis.data).toEqual([]);
    expect(optEmpty.series[0].data).toEqual([]);

    const optSinglePoint = onlineUsersTrendOption(1000, 1000, 60, 60, [{ time: "22:38:33", online: 1000, target: 1000 }]);
    expect(optSinglePoint.xAxis.data.length).toBe(2);
    expect(optSinglePoint.series[0].data[1]).toBe(1000);
    expect(optSinglePoint.series[0].showSymbol).toBe(true);
  });
});
