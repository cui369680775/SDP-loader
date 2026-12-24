import { businessGroupRows, type BusinessTrendPoint } from "./businessResult";
import type { TrendPoint } from "./runHistory";
import type { TunnelSampleRecord } from "./tunnelResult";

function seriesSpansMultipleDays(values: string[]): boolean {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    const time = new Date(value).getTime();
    if (Number.isFinite(time)) {
      if (time < min) min = time;
      if (time > max) max = time;
    }
  }
  return Number.isFinite(min) && Number.isFinite(max) && max - min > 24 * 60 * 60 * 1000;
}

function shortTime(value: string, multiDay = false): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (!multiDay) return date.toLocaleTimeString();
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 时轴标签配置：始终开启防重叠；数据跨度超过 15 分钟时去掉秒（HH:mm:ss -> HH:mm），
 * 让几十分钟~小时级压测的时间刻度更短、更不易互相压盖。短时程保持原样。
 */
export function timeAxisLabelOption(values: Array<string | number>): {
  hideOverlap: boolean;
  formatter: (label: string) => string;
} {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    const time = typeof value === "number" ? value : new Date(value).getTime();
    if (Number.isFinite(time)) {
      if (time < min) min = time;
      if (time > max) max = time;
    }
  }
  let dropSeconds = Number.isFinite(min) && Number.isFinite(max) && max - min > 15 * 60 * 1000;
  if (!Number.isFinite(min)) {
    // 只有 HH:mm:ss 文本时按当日秒数估算跨度（跨午顶多漏掉去秒，不影响可读）。
    let secMin = Number.POSITIVE_INFINITY;
    let secMax = Number.NEGATIVE_INFINITY;
    for (const value of values) {
      const match = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(String(value));
      if (match) {
        const sec = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
        if (sec < secMin) secMin = sec;
        if (sec > secMax) secMax = sec;
      }
    }
    dropSeconds = Number.isFinite(secMin) && secMax - secMin > 15 * 60;
  }
  return {
    hideOverlap: true,
    formatter: (label: string) => (dropSeconds ? String(label).replace(/(\d{1,2}:\d{2}):\d{2}$/, "$1") : label)
  };
}

function roundNumber(value: unknown, digits = 3): number {
  const number = Number(value || 0);
  return Number.isFinite(number) ? Number(number.toFixed(digits)) : 0;
}

export const commonChartTooltip = {
  trigger: "axis" as const,
  confine: true,
  enterable: true,
  hideDelay: 500,
  transitionDuration: 0
};

export function controlLatencyChartOption(points: TrendPoint[]) {
  const multiDay = seriesSpansMultipleDays(points.map((item) => item.at));
  // 空桶（该采样窗内没有完成样本）和样本不足的桶都不能画成 0ms 的假低谷：
  // 平均值仅在有样本时输出，P95 还要尊重 latencyPercentilesHidden。
  const hasSamples = (item: TrendPoint) => Number(item.samples || 0) > 0;
  const avgData = points.map((item) => (hasSamples(item) && Number.isFinite(Number(item.avgMs)) ? Number(item.avgMs) : null));
  const p95Data = points.map((item) =>
    hasSamples(item) && !item.latencyPercentilesHidden && Number.isFinite(Number(item.p95)) ? Number(item.p95) : null
  );
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["TPS", "平均(ms)", "P95(ms)"], bottom: 0 },
    grid: { left: 44, right: 50, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at, multiDay)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: true },
    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "ms" }],
    series: [
      { name: "TPS", type: "bar", data: points.map((item) => (hasSamples(item) ? item.tps : 0)), barMaxWidth: 22 },
      { name: "平均(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, connectNulls: false, data: avgData, lineStyle: { width: 2 } },
      { name: "P95(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, connectNulls: false, data: p95Data, lineStyle: { width: 3 } }
    ]
  };
}

export function controlThroughputChartOption(points: TrendPoint[]) {
  const multiDay = seriesSpansMultipleDays(points.map((item) => item.at));
  const concurrencyData = points.map((item) => {
    const value = Number(item.concurrency);
    return Number.isFinite(value) && value > 0 ? value : null;
  });
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["TPS", "并发数"], bottom: 0 },
    grid: { left: 44, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at, multiDay)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "并发" }],
    series: [
      { name: "TPS", type: "line", smooth: true, showSymbol: false, connectNulls: false, data: points.map((item) => (Number.isFinite(Number(item.tps)) ? Number(item.tps) : null)), lineStyle: { width: 3 } },
      { name: "并发数", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, connectNulls: false, data: concurrencyData, lineStyle: { width: 2, type: "dashed" } }
    ]
  };
}

export function tunnelThroughputChartOption(samples: TunnelSampleRecord[]) {
  const multiDay = seriesSpansMultipleDays(samples.map((item) => item.sampledAt));
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["发送 Mbps", "接收 Mbps"], bottom: 0 },
    grid: { left: 54, right: 18, top: 24, bottom: 44 },
    xAxis: { type: "category", data: samples.map((item) => item.final ? "最终" : shortTime(item.sampledAt, multiDay)), axisLabel: timeAxisLabelOption(samples.map((item) => item.sampledAt)), boundaryGap: false },
    yAxis: { type: "value", name: "Mbps" },
    series: [
      { name: "发送 Mbps", type: "line", smooth: false, showSymbol: false, data: samples.map((item) => roundNumber(item.sentMbps, 3)), lineStyle: { width: 2 } },
      // 没有接收侧采样（老日志/服务端回报缺失）时留空且不连线，避免终点汇总被画成从 0 垂直拉起的尖峰。
      { name: "接收 Mbps", type: "line", smooth: false, showSymbol: true, connectNulls: false, data: samples.map((item) => item.receivedMbps === undefined ? null : roundNumber(item.receivedMbps, 3)), lineStyle: { width: 3 } }
    ]
  };
}

export function tunnelLossChartOption(samples: TunnelSampleRecord[]) {
  const multiDay = seriesSpansMultipleDays(samples.map((item) => item.sampledAt));
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["丢包率(%)", "Jitter(ms)"], bottom: 0 },
    grid: { left: 54, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: samples.map((item) => item.final ? "最终" : shortTime(item.sampledAt, multiDay)), axisLabel: timeAxisLabelOption(samples.map((item) => item.sampledAt)), boundaryGap: false },
    yAxis: [{ type: "value", name: "丢包率" }, { type: "value", name: "Jitter" }],
    series: [
      { name: "丢包率(%)", type: "line", smooth: true, showSymbol: false, data: samples.map((item) => item.lossPercent === undefined ? null : roundNumber(item.lossPercent, 3)), lineStyle: { width: 3 } },
      { name: "Jitter(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: samples.map((item) => item.jitterMs === undefined ? null : roundNumber(item.jitterMs, 3)), lineStyle: { width: 3 } }
    ]
  };
}

export function businessThroughputChartOption(summary: any) {
  const scenarios = businessGroupRows(summary?.business_scenarios, "scenario").slice(0, 20);
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["RPS", "下载 Mbps", "上传 Mbps"], bottom: 0 },
    grid: { left: 54, right: 24, top: 24, bottom: 58 },
    xAxis: { type: "category", data: scenarios.map((item) => item.name) },
    yAxis: [{ type: "value", name: "RPS" }, { type: "value", name: "Mbps" }],
    series: [
      { name: "RPS", type: "bar", data: scenarios.map((item) => Number(item.rps.toFixed(2))) },
      { name: "下载 Mbps", type: "line", yAxisIndex: 1, smooth: true, data: scenarios.map((item) => Number(item.downloadMbps.toFixed(2))) },
      { name: "上传 Mbps", type: "line", yAxisIndex: 1, smooth: true, data: scenarios.map((item) => Number(item.uploadMbps.toFixed(2))) }
    ]
  };
}

export function businessLatencyTrendChartOption(points: BusinessTrendPoint[]) {
  const multiDay = seriesSpansMultipleDays(points.map((item) => item.at));
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["平均(ms)", "P95(ms)", "P99(ms)", "失败数"], bottom: 0 },
    grid: { left: 54, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at, multiDay)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "ms" }, { type: "value", name: "失败" }],
    series: [
      { name: "平均(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.avgMs), lineStyle: { width: 3 } },
      { name: "P95(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.p95Ms), lineStyle: { width: 3 } },
      { name: "P99(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.p99Ms), lineStyle: { width: 3 } },
      { name: "失败数", type: "bar", yAxisIndex: 1, data: points.map((item) => item.fail) }
    ]
  };
}

export function businessTrafficTrendChartOption(points: BusinessTrendPoint[]) {
  const multiDay = seriesSpansMultipleDays(points.map((item) => item.at));
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["业务RPS", "下载 Mbps", "上传 Mbps", "连接数"], bottom: 0 },
    grid: { left: 54, right: 54, top: 24, bottom: 54 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at, multiDay)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "RPS/Mbps" }, { type: "value", name: "连接" }],
    series: [
      { name: "业务RPS", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.rps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "下载 Mbps", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.downloadMbps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "上传 Mbps", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.uploadMbps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "连接数", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => item.maxConnections), lineStyle: { width: 2, type: "dashed" } }
    ]
  };
}

export function realBusinessStageCapacityChartOption(rows: Array<{ name: string; concurrency: number; completedUsers: number; failedUsers: number; readyClients: number }>) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["阶段并发", "完成场景", "Ready客户端", "失败场景"], bottom: 0 },
    grid: { left: 54, right: 24, top: 24, bottom: 52 },
    xAxis: { type: "category", data: rows.map((item) => item.name) },
    yAxis: { type: "value", name: "用户" },
    series: [
      { name: "阶段并发", type: "bar", data: rows.map((item) => item.concurrency) },
      { name: "完成场景", type: "bar", data: rows.map((item) => item.completedUsers) },
      { name: "Ready客户端", type: "line", smooth: true, data: rows.map((item) => item.readyClients), lineStyle: { width: 3 } },
      { name: "失败场景", type: "bar", data: rows.map((item) => item.failedUsers), itemStyle: { color: "#ff4d4f" } }
    ]
  };
}

export function realBusinessStageQualityChartOption(rows: Array<{ name: string; businessRps: number; businessP95: number; failedUsers: number; totalUsers: number }>) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["业务RPS", "业务P95(ms)", "失败率(%)"], bottom: 0 },
    grid: { left: 54, right: 54, top: 24, bottom: 52 },
    xAxis: { type: "category", data: rows.map((item) => item.name) },
    yAxis: [{ type: "value", name: "TPS/ms" }, { type: "value", name: "失败率" }],
    series: [
      { name: "业务RPS", type: "line", smooth: true, data: rows.map((item) => roundNumber(item.businessRps, 2)), lineStyle: { width: 3 } },
      { name: "业务P95(ms)", type: "line", smooth: true, data: rows.map((item) => roundNumber(item.businessP95, 2)), lineStyle: { width: 3 } },
      { name: "失败率(%)", type: "bar", yAxisIndex: 1, data: rows.map((item) => item.totalUsers > 0 ? roundNumber(item.failedUsers / item.totalUsers * 100, 2) : 0) }
    ]
  };
}

export function realBusinessBottleneckChartOption(rows: Array<{ domain: string; success: number; fail: number }>) {
  return {
    tooltip: { ...commonChartTooltip, trigger: "item" },
    legend: { bottom: 0 },
    series: [{
      name: "失败归因",
      type: "pie",
      radius: ["42%", "68%"],
      center: ["50%", "45%"],
      data: rows.map((item) => ({ name: item.domain, value: item.fail || 0 })),
      label: { formatter: "{b}: {c}" }
    }]
  };
}

export function realBusinessScenarioAttributionChartOption(rows: Array<{ name: string; completedUsers: number; failedUsers: number; readyClients: number }>) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { top: 0 },
    grid: { left: 48, right: 24, top: 48, bottom: 42 },
    xAxis: { type: "category", data: rows.map((row) => row.name), axisLabel: { interval: 0, overflow: "truncate", width: 120 } },
    yAxis: { type: "value" },
    series: [
      { name: "完成场景", type: "bar", stack: "journey", data: rows.map((row) => row.completedUsers) },
      { name: "失败场景", type: "bar", stack: "journey", data: rows.map((row) => row.failedUsers) },
      { name: "Ready客户端", type: "line", data: rows.map((row) => row.readyClients) }
    ]
  };
}
