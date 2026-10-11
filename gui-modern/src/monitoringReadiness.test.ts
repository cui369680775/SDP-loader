import { describe, expect, it } from "vitest";
import { monitoringReadiness } from "./monitoringReadiness";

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
