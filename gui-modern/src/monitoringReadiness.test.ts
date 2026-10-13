import { describe, expect, it } from "vitest";
import { monitoringMetricCoverage, monitoringReadiness } from "./monitoringReadiness";
import type { MonitoringSnapshot } from "./monitoringTypes";

describe("monitoringReadiness", () => {
  it("未启用资源监控时不做检查", () => {
    expect(monitoringReadiness(false, false, 0)).toBeNull();
  });
  it("已选择监控节点时为通过", () => {
    expect(monitoringReadiness(true, false, 2)).toMatchObject({ level: "ok", domain: "资源监控", item: "监控节点" });
  });
  it("启用监控但未选节点且未允许继续时阻断", () => {
    const row = monitoringReadiness(true, false, 0);
    expect(row?.level).toBe("block");
    expect(row?.detail).toContain("没有选择任何监控节点");
    expect(row?.action).toContain("监控失败仍继续压测");
  });
  it("启用监控但未选节点且允许继续时降级为警告", () => {
    expect(monitoringReadiness(true, true, 0)).toMatchObject({ level: "warn" });
  });
});

describe("monitoringMetricCoverage", () => {
  it("requires valid samples for every capacity monitoring metric on each selected node", () => {
    const snapshot = {
      series: [
        { node_id: "node-a", metric: "cpu_usage_pct", unit: "percent", points: [{ at: "", value: 12 }] },
        { node_id: "node-a", metric: "disk_io_util_pct", unit: "percent", points: [{ at: "", value: null }] }
      ]
    } as MonitoringSnapshot;

    expect(monitoringMetricCoverage(snapshot, ["node-a"], ["cpu_usage_pct", "disk_io_util_pct"])).toEqual({
      ready: false,
      missing: ["node-a:disk_io_util_pct"]
    });
  });

  it("treats zero as a valid sampled value", () => {
    const snapshot = {
      series: [
        { node_id: "node-a", metric: "disk_read_MBps", unit: "MBps", points: [{ at: "", value: 0 }] },
        { node_id: "node-a", metric: "nf_conntrack_count", unit: "count", points: [{ at: "", value: 0 }] }
      ]
    } as MonitoringSnapshot;

    expect(monitoringMetricCoverage(snapshot, ["node-a"], ["disk_read_MBps", "nf_conntrack_count"])).toEqual({
      ready: true,
      missing: []
    });
  });
});
