import { describe, expect, it } from "vitest";
import { controlLatencyChartOption, controlThroughputChartOption, timeAxisLabelOption, tunnelThroughputChartOption } from "./appShellChartOptions";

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

  it("隐藏分位的桶与空桶不画 P95 假低谷，平均值只在有样本时输出", () => {
    const points = [
      { at: "2026-12-24T06:42:00.000Z", samples: 20, success: 20, fail: 0, tps: 4, avgMs: 400, p95: 3050, p99: 3200, concurrency: 10 },
      { at: "2026-12-24T06:42:05.000Z", samples: 8, success: 8, fail: 0, tps: 1.6, avgMs: 380, p95: 0, p99: 0, concurrency: 10, latencyPercentilesHidden: true },
      { at: "2026-12-24T06:42:10.000Z", samples: 0, success: 0, fail: 0, tps: 0, avgMs: 0, p95: 0, p99: 0, concurrency: 10, latencyPercentilesHidden: true }
    ] as any[];
    const series = controlLatencyChartOption(points).series as any[];
    const p95 = series.find((item) => item.name === "P95(ms)");
    const avg = series.find((item) => item.name === "平均(ms)");
    const tps = series.find((item) => item.name === "TPS");
    expect(p95.data).toEqual([3050, null, null]);
    expect(p95.connectNulls).toBe(false);
    expect(avg.data).toEqual([400, 380, null]);
    expect(avg.connectNulls).toBe(false);
    expect(tps.data).toEqual([4, 1.6, 0]);
  });

  it("吞吐图并发数缺失时为 null 且不连线，空桶保持实测并发", () => {
    const points = [
      { at: "2026-12-24T06:42:00.000Z", samples: 20, success: 20, fail: 0, tps: 4, avgMs: 400, p95: 3050, p99: 3200, concurrency: 10 },
      { at: "2026-12-24T06:42:05.000Z", samples: 0, success: 0, fail: 0, tps: 0, avgMs: 0, p95: 0, p99: 0, concurrency: 10 },
      { at: "2026-12-24T06:42:10.000Z", samples: 12, success: 12, fail: 0, tps: 2.4, avgMs: 420, p95: 3100, p99: 3300 }
    ] as any[];
    const series = controlThroughputChartOption(points).series as any[];
    const concurrency = series.find((item) => item.name === "并发数");
    expect(concurrency.data).toEqual([10, 10, null]);
    expect(concurrency.connectNulls).toBe(false);
  });
});
