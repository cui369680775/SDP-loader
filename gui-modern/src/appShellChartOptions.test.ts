import { describe, expect, it } from "vitest";
import { controlLatencyChartOption, timeAxisLabelOption, tunnelThroughputChartOption } from "./appShellChartOptions";

describe("timeAxisLabelOption", () => {
  it("短时程保留秒并开启防重叠", () => {
    const option = timeAxisLabelOption(["2026-09-27T14:00:00+08:00", "2026-09-27T14:10:00+08:00"]);
    expect(option.hideOverlap).toBe(true);
    expect(option.formatter("14:05:33")).toBe("14:05:33");
  });

  it("超过 15 分钟去掉秒", () => {
    const option = timeAxisLabelOption(["2026-09-27T14:00:00+08:00", "2026-09-27T16:00:00+08:00"]);
    expect(option.hideOverlap).toBe(true);
    expect(option.formatter("14:20:35")).toBe("14:20");
    expect(option.formatter("最终")).toBe("最终");
    expect(option.formatter("-")).toBe("-");
  });

  it("毫秒时间戳可用", () => {
    const base = Date.parse("2026-09-27T14:00:00+08:00");
    const option = timeAxisLabelOption([base, base + 60 * 60 * 1000]);
    expect(option.formatter("15:07:09")).toBe("15:07");
  });

  it("纯 HH:mm:ss 文本按当日秒数估算跨度", () => {
    const option = timeAxisLabelOption(["14:00:00", "14:45:00"]);
    expect(option.formatter("14:12:34")).toBe("14:12");
    const shortOption = timeAxisLabelOption(["14:00:00", "14:10:00"]);
    expect(shortOption.formatter("14:12:34")).toBe("14:12:34");
  });

  it("无法解析的值不改标签但保留防重叠", () => {
    const option = timeAxisLabelOption(["-", "最终"]);
    expect(option.hideOverlap).toBe(true);
    expect(option.formatter("14:05:33")).toBe("14:05:33");
  });
});

describe("时轴图表接入防重叠", () => {
  it("controlLatencyChartOption 携带 axisLabel 配置", () => {
    const option = controlLatencyChartOption([
      { at: "2026-09-27T14:00:00+08:00", tps: 10, avgMs: 20, p95: 30, concurrency: 1 } as any
    ]);
    const axisLabel = (option.xAxis as any).axisLabel;
    expect(axisLabel.hideOverlap).toBe(true);
    expect(typeof axisLabel.formatter).toBe("function");
    expect(axisLabel.formatter("14:00:05")).toBe("14:00:05");
  });

  it("隧道吞吐长时程标签去掉秒且最终点保留", () => {
    const samples = [
      { sampledAt: "2026-09-27T14:00:00+08:00", sentMbps: 100, receivedMbps: 99 },
      { sampledAt: "2026-09-27T15:00:00+08:00", sentMbps: 101, receivedMbps: 98 },
      { final: true, sampledAt: "", sentMbps: 100, receivedMbps: 99 }
    ] as any[];
    const option = tunnelThroughputChartOption(samples);
    const axisLabel = (option.xAxis as any).axisLabel;
    expect(axisLabel.hideOverlap).toBe(true);
    expect(axisLabel.formatter("14:30:15")).toBe("14:30");
    expect(axisLabel.formatter("最终")).toBe("最终");
  });

  it("跨多天压测的类别标签带日期，避免两天数据看起来像同一天", () => {
    const points = [
      { at: "2026-12-18T06:44:00.000Z", tps: 10, avgMs: 20, p95: 30, concurrency: 1 },
      { at: "2026-12-20T06:44:00.000Z", tps: 11, avgMs: 21, p95: 31, concurrency: 1 }
    ] as any[];
    const option = controlLatencyChartOption(points);
    const data = (option.xAxis as any).data as string[];
    expect(data).toHaveLength(2);
    expect(data[0]).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(data[1]).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(data[0]).not.toEqual(data[1]);
  });
});
