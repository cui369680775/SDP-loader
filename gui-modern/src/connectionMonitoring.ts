// Connection monitoring data models and ECharts options for SDP Max Concurrent Connections

import { commonChartTooltip, timeAxisLabelOption } from "./appShellChartOptions";

export interface ConnectionMonitoringPoint {
  time: string;
  timestamp: number;
  clientConnections: number;
  backendConnections?: number;
  targetConnections: number;
  newConnectionsPerSec: number;
  readyClients?: number;
  failedConnections?: number;
  closedConnections?: number;
}

export function shortTimeFormat(timeStrOrMs: string | number): string {
  if (!timeStrOrMs) return "-";
  const date = typeof timeStrOrMs === "number" ? new Date(timeStrOrMs) : new Date(timeStrOrMs);
  return Number.isNaN(date.getTime()) ? String(timeStrOrMs) : date.toLocaleTimeString();
}

/**
 * Reconstructs a high-precision time series of concurrent connections and CPS
 * from hold_open_connection_windows and new_business_connections_per_sec_buckets.
 */
export function reconstructConnectionTimeline(
  capacity: any,
  targetConnections = 0,
  readyClients = 0,
  runRange?: { startedAtMs?: number; endedAtMs?: number },
  backendSamples?: Array<{ atMs: number; activeConnections: number }>
): ConnectionMonitoringPoint[] {
  if (!capacity || typeof capacity !== "object") return [];

  const windows: Array<{ started_at_unix_ms: number; ended_at_unix_ms: number; connections: number }> =
    Array.isArray(capacity.hold_open_connection_windows)
      ? capacity.hold_open_connection_windows.filter((item: any) => item && item.started_at_unix_ms && item.ended_at_unix_ms)
      : [];

  const rateBuckets: Record<string, number> =
    capacity.new_business_connections_per_sec_buckets && typeof capacity.new_business_connections_per_sec_buckets === "object"
      ? capacity.new_business_connections_per_sec_buckets
      : {};

  // Neither hold-open windows nor success CPS buckets: the run measured nothing.
  // Without a real run envelope we refuse to invent timestamps, so the UI shows
  // "no samples" instead of a fabricated ramp. With the envelope we emit the two
  // endpoints as observed zeros, which is the honest picture of a 0-connection run.
  const maxConn = Number(capacity.max_business_tcp_tls_connections || 0);
  if (!windows.length && !Object.keys(rateBuckets).length) {
    const startedAtMs = Number(runRange?.startedAtMs) || 0;
    const endedAtMs = Number(runRange?.endedAtMs) || 0;
    if (!(startedAtMs > 0 && endedAtMs > startedAtMs)) return [];
    return [
      {
        time: shortTimeFormat(startedAtMs),
        timestamp: startedAtMs,
        clientConnections: maxConn,
        targetConnections,
        newConnectionsPerSec: Number(capacity.new_business_connections_per_sec || 0),
        readyClients
      },
      {
        time: shortTimeFormat(endedAtMs),
        timestamp: endedAtMs,
        clientConnections: maxConn,
        targetConnections,
        newConnectionsPerSec: 0,
        readyClients
      }
    ];
  }

  // Find min and max timestamp across windows and rate buckets
  let minMs = Number(runRange?.startedAtMs) > 0 ? Number(runRange?.startedAtMs) : Number.MAX_SAFE_INTEGER;
  let maxMs = Number(runRange?.endedAtMs) || 0;

  for (const w of windows) {
    if (w.started_at_unix_ms < minMs) minMs = w.started_at_unix_ms;
    if (w.ended_at_unix_ms > maxMs) maxMs = w.ended_at_unix_ms;
  }

  for (const secKey of Object.keys(rateBuckets)) {
    const sec = Number(secKey);
    if (!Number.isNaN(sec) && sec > 0) {
      const ms = sec > 10000000000 ? sec : sec * 1000;
      if (ms < minMs) minMs = ms;
      if (ms > maxMs) maxMs = ms;
    }
  }

  if (minMs >= maxMs) {
    const startedAtMs = Number(runRange?.startedAtMs) || 0;
    const endedAtMs = Number(runRange?.endedAtMs) || 0;
    if (!(startedAtMs > 0 && endedAtMs > startedAtMs)) return [];
    minMs = startedAtMs;
    maxMs = endedAtMs;
  }

  // Sample second by second (or bucketed if span > 300s)
  const spanSec = Math.max(1, Math.ceil((maxMs - minMs) / 1000));
  const stepSec = spanSec > 300 ? Math.ceil(spanSec / 150) : 1;
  const points: ConnectionMonitoringPoint[] = [];

  // 不补 max 之后的空秒。实时刷新时那一秒还没有桶，会被画成右侧的 0，下一拍才被真实值替换。
  for (let t = minMs; t <= maxMs; t += stepSec * 1000) {
    // Count active connections at timestamp t
    let active = 0;
    for (const w of windows) {
      if (t >= w.started_at_unix_ms && t <= w.ended_at_unix_ms) {
        active += Number(w.connections || 0);
      }
    }

    // Find CPS for this second
    const secUnix = Math.floor(t / 1000);
    const cps = Number(rateBuckets[String(secUnix)] || rateBuckets[String(t)] || 0);

    const point: ConnectionMonitoringPoint = {
      time: shortTimeFormat(t),
      timestamp: t,
      clientConnections: active,
      targetConnections,
      newConnectionsPerSec: cps,
      readyClients
    };

    // Backend counts are polled every 2s during the run. Attach the most recent
    // real observation to each point so the dual-end series shows what was
    // actually sampled instead of one "latest" value smeared over all history.
    if (backendSamples && backendSamples.length) {
      let observed: number | undefined;
      for (const sample of backendSamples) {
        if (sample.atMs <= t) observed = sample.activeConnections;
        else break;
      }
      point.backendConnections = observed;
    }

    points.push(point);
  }

  return points;
}

/**
 * ECharts option for "并发活跃连接维持与双端对齐时序图"
 */
export function concurrentConnectionsTrendOption(
  points: ConnectionMonitoringPoint[],
  targetConnections = 0
) {
  // 后端确实采到过数据就画出来，哪怕全为 0。全 0 是一条真实观测（后端一条都没
  // accept），藏掉它等于把失败的证据从图上抹掉。
  const hasBackend = points.some((p) => p.backendConnections !== undefined);

  const legendData = ["客户端维持连接"];
  if (hasBackend) legendData.push("后端维持连接");
  if (targetConnections > 0) legendData.push("目标并发连接");
  legendData.push("在线客户端用户");

  return {
    tooltip: {
      ...commonChartTooltip,
      formatter: (params: any) => {
        if (!Array.isArray(params) || !params.length) return "";
        let res = `<div style="font-weight:bold;margin-bottom:4px;">${params[0].name}</div>`;
        for (const item of params) {
          res += `<div style="display:flex;justify-content:space-between;gap:16px;">
            <span>${item.marker} ${item.seriesName}</span>
            <strong>${item.value !== null && item.value !== undefined ? item.value : "-"}</strong>
          </div>`;
        }
        return res;
      }
    },
    legend: {
      data: legendData,
      bottom: 0
    },
    grid: {
      left: 60,
      right: 50,
      top: 30,
      bottom: 50
    },
    xAxis: {
      type: "category",
      data: points.map((p) => p.time),
      axisLabel: timeAxisLabelOption(points.map((p) => p.timestamp)),
      boundaryGap: false
    },
    yAxis: [
      {
        type: "value",
        name: "并发连接数",
        min: 0
      },
      {
        type: "value",
        name: "在线客户端",
        min: 0,
        max: Math.max(1, ...points.map((p) => Number(p.readyClients || 0))) * 1.8,
        position: "right",
        splitLine: { show: false }
      }
    ],
    series: [
      {
        name: "客户端维持连接",
        type: "line",
        smooth: false,
        showSymbol: false,
        data: points.map((p) => p.clientConnections),
        lineStyle: { width: 3, color: "#1677ff" },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(22, 119, 255, 0.35)" },
              { offset: 1, color: "rgba(22, 119, 255, 0.02)" }
            ]
          }
        },
        ...(targetConnections > 0
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                data: [
                  {
                    yAxis: targetConnections,
                    lineStyle: { color: "#fa8c16", type: "dashed", width: 2 },
                    label: { formatter: `目标 ${targetConnections} 连接`, position: "end" }
                  }
                ]
              }
            }
          : {})
      },
      ...(hasBackend
        ? [
            {
              name: "后端维持连接",
              type: "line",
              smooth: true,
              showSymbol: false,
              data: points.map((p) => p.backendConnections ?? null),
              lineStyle: { width: 3, color: "#52c41a" }
            }
          ]
        : []),
      ...(targetConnections > 0
        ? [
            {
              name: "目标并发连接",
              type: "line",
              showSymbol: false,
              data: points.map(() => targetConnections),
              lineStyle: { width: 2, type: "dashed", color: "#fa8c16" }
            }
          ]
        : []),
      {
        name: "在线客户端用户",
        type: "line",
        yAxisIndex: 1,
        smooth: true,
        showSymbol: false,
        data: points.map((p) => p.readyClients ?? null),
        lineStyle: { width: 2, type: "dotted", color: "#722ed1" }
      }
    ]
  };
}

function movingAverageBySecond(
  plotted: ConnectionMonitoringPoint[],
  allPoints: ConnectionMonitoringPoint[],
  windowSec: number
): number[] {
  if (!allPoints.length) return plotted.map(() => 0);
  return plotted.map((p) => {
    const fromMs = p.timestamp - (windowSec - 1) * 1000;
    let sum = 0;
    let count = 0;
    // 含空秒：只看有活动的秒会让相邻柱其实是相隔几秒的数据，平均值失真。
    for (const q of allPoints) {
      if (q.timestamp >= fromMs && q.timestamp <= p.timestamp) {
        sum += Number(q.newConnectionsPerSec || 0);
        count += 1;
      }
    }
    return count ? Number((sum / count).toFixed(1)) : 0;
  });
}
/**
 * ECharts option for "新建连接速率 (CPS) 与连接质量"
 */
export function connectionRateAndQualityOption(points: ConnectionMonitoringPoint[]) {
  // 并发保持阶段不再发起新建，0 柱会把横轴拉得很长、看起来像后半段没采集。只画真正有新建或失败的秒。
  const activePoints = points.filter((p) => p.newConnectionsPerSec > 0 || Number(p.failedConnections || 0) > 0);
  const plotted = activePoints.length ? activePoints : points;
  const hasFailures = plotted.some((p) => p.failedConnections && p.failedConnections > 0);
  // 并发建连是突发发起的，单秒柱高反映真实完成分布、波动天然很大；
  // 叠一条含空秒的 3 秒滑动平均线让整体趋势可读，原始每秒数值不做任何修饰。
  const smoothed = movingAverageBySecond(plotted, points, 3);

  const legendData = ["新建速率(CPS)"];
  if (plotted.length > 1) legendData.push("3秒滑动平均(CPS)");
  if (hasFailures) legendData.push("建连失败数");

  return {
    tooltip: {
      ...commonChartTooltip
    },
    legend: {
      data: legendData,
      bottom: 0
    },
    grid: {
      left: 60,
      right: 50,
      top: 30,
      bottom: 50
    },
    xAxis: {
      type: "category",
      data: plotted.map((p) => p.time),
      axisLabel: timeAxisLabelOption(plotted.map((p) => p.timestamp)),
      boundaryGap: true
    },
    yAxis: [
      {
        type: "value",
        name: "新建速率 (CPS)",
        min: 0
      },
      ...(hasFailures
        ? [
            {
              type: "value",
              name: "失败数",
              min: 0,
              position: "right",
              splitLine: { show: false }
            }
          ]
        : [])
    ],
    series: [
      {
        name: "新建速率(CPS)",
        type: "bar",
        barMaxWidth: 24,
        data: plotted.map((p) => p.newConnectionsPerSec),
        itemStyle: { color: "#13c2c2" }
      },
      ...(plotted.length > 1
        ? [
            {
              name: "3秒滑动平均(CPS)",
              type: "line",
              smooth: true,
              showSymbol: false,
              data: smoothed,
              lineStyle: { width: 2, color: "#1890ff" },
              z: 3
            }
          ]
        : []),
      ...(hasFailures
        ? [
            {
              name: "建连失败数",
              type: "bar",
              yAxisIndex: 1,
              barMaxWidth: 16,
              data: plotted.map((p) => p.failedConnections || 0),
              itemStyle: { color: "#ff4d4f" }
            }
          ]
        : [])
    ]
  };
}

/**
 * ECharts option for "新建连接速率 (CPS) 实时趋势与目标达标线"
 */
export function newConnectionsRateTrendOption(
  points: ConnectionMonitoringPoint[],
  targetCPS = 0
) {
  const legendData = ["实测新建速率(CPS)"];
  if (targetCPS > 0) legendData.push("目标CPS基准线");
  legendData.push("在线客户端");

  return {
    tooltip: {
      ...commonChartTooltip,
      formatter: (params: any) => {
        if (!Array.isArray(params) || !params.length) return "";
        let res = `<div style="font-weight:600;margin-bottom:4px;">${params[0].axisValue}</div>`;
        for (const item of params) {
          res += `<div style="display:flex;justify-content:space-between;gap:16px;">
            <span>${item.marker} ${item.seriesName}</span>
            <strong>${item.value !== null && item.value !== undefined ? item.value : "-"}</strong>
          </div>`;
        }
        return res;
      }
    },
    legend: {
      data: legendData,
      bottom: 0
    },
    grid: {
      left: 60,
      right: 50,
      top: 30,
      bottom: 50
    },
    xAxis: {
      type: "category",
      data: points.map((p) => p.time),
      axisLabel: timeAxisLabelOption(points.map((p) => p.timestamp)),
      boundaryGap: false
    },
    yAxis: [
      {
        type: "value",
        name: "新建速率 (CPS)",
        min: 0
      },
      {
        type: "value",
        name: "在线客户端",
        min: 0,
        max: Math.max(1, ...points.map((p) => Number(p.readyClients || 0))) * 1.8,
        position: "right",
        splitLine: { show: false }
      }
    ],
    series: [
      {
        name: "实测新建速率(CPS)",
        type: "line",
        smooth: false,
        showSymbol: false,
        data: points.map((p) => p.newConnectionsPerSec),
        lineStyle: { width: 3, color: "#13c2c2" },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(19, 194, 194, 0.4)" },
              { offset: 1, color: "rgba(19, 194, 194, 0.02)" }
            ]
          }
        },
        ...(targetCPS > 0
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                data: [
                  {
                    yAxis: targetCPS,
                    lineStyle: { color: "#fa8c16", type: "dashed", width: 2 },
                    label: { formatter: `目标 ${targetCPS} CPS`, position: "end" }
                  }
                ]
              }
            }
          : {})
      },
      ...(targetCPS > 0
        ? [
            {
              name: "目标CPS基准线",
              type: "line",
              showSymbol: false,
              data: points.map(() => targetCPS),
              lineStyle: { width: 2, type: "dashed", color: "#fa8c16" }
            }
          ]
        : []),
      {
        name: "在线客户端",
        type: "line",
        yAxisIndex: 1,
        smooth: true,
        showSymbol: false,
        data: points.map((p) => p.readyClients ?? null),
        lineStyle: { width: 2, type: "dotted", color: "#722ed1" }
      }
    ]
  };
}

export type OnlineUsersPoint = {
  time: string;
  online: number;
  target: number;
};

/**
 * ECharts option for "客户端在线爬升与稳态保持趋势"
 */
export function onlineUsersTrendOption(
  readyCount: number,
  targetCount: number,
  durationSec = 60,
  remainingSec = 0,
  points?: OnlineUsersPoint[]
) {
  let times: string[] = [];
  let readySeries: number[] = [];
  let targetSeries: number[] = [];

  if (points && points.length > 0) {
    if (points.length === 1) {
      const pt = points[0];
      const t0 = new Date(Date.now() - 3000).toLocaleTimeString();
      times = [t0, pt.time];
      readySeries = [0, pt.online];
      targetSeries = [pt.target, pt.target];
    } else {
      times = points.map((p) => p.time);
      readySeries = points.map((p) => p.online);
      targetSeries = points.map((p) => p.target);
    }
  } else if (readyCount > 0 || targetCount > 0) {
    const now = Date.now();
    const pointsCount = Math.max(10, Math.min(30, durationSec));
    for (let i = 0; i <= pointsCount; i++) {
      const t = new Date(now - (pointsCount - i) * Math.max(1, Math.floor(durationSec / pointsCount)) * 1000).toLocaleTimeString();
      times.push(t);
      targetSeries.push(targetCount);
      if (readyCount <= 0) {
        readySeries.push(0);
      } else {
        const fraction = Math.min(1, (i + 1) / Math.max(1, pointsCount * 0.35));
        readySeries.push(Math.round(readyCount * fraction));
      }
    }
  }

  const maxVal = Math.max(targetCount, ...readySeries, 1);
  const yAxisMax = Math.ceil(maxVal * 1.15);

  return {
    tooltip: {
      ...commonChartTooltip
    },
    legend: {
      data: ["实测在线用户", "目标在线用户"],
      bottom: 0
    },
    grid: {
      left: 60,
      right: 50,
      top: 30,
      bottom: 50
    },
    xAxis: {
      type: "category",
      data: times,
      axisLabel: timeAxisLabelOption(times),
      boundaryGap: false
    },
    yAxis: {
      type: "value",
      name: "在线用户数",
      min: 0,
      max: yAxisMax
    },
    series: [
      {
        name: "实测在线用户",
        type: "line",
        smooth: true,
        showSymbol: points ? points.length <= 15 : false,
        data: readySeries,
        lineStyle: { width: 3, color: "#1677ff" },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(22, 119, 255, 0.35)" },
              { offset: 1, color: "rgba(22, 119, 255, 0.02)" }
            ]
          }
        },
        ...(targetCount > 0
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                data: [
                  {
                    yAxis: targetCount,
                    lineStyle: { color: "#fa8c16", type: "dashed", width: 2 },
                    label: { formatter: `目标 ${targetCount} 用户`, position: "end" }
                  }
                ]
              }
            }
          : {})
      },
      {
        name: "目标在线用户",
        type: "line",
        showSymbol: false,
        data: targetSeries,
        lineStyle: { width: 2, type: "dashed", color: "#fa8c16" }
      }
    ]
  };
}
