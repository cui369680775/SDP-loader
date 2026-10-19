import { Alert, Card, Collapse, Select, Space, Tag, Tooltip, Typography } from "antd";
import { MonitorOutlined, QuestionCircleOutlined } from "@ant-design/icons";
import { useMemo, useState } from "react";
import type { MonitoringPoint, MonitoringSeries, MonitoringSnapshot } from "./monitoringTypes";
import { PersistentHoverChart } from "./ui/PersistentHoverChart";
import { commonChartTooltip } from "./appShellChartOptions";

const { Text } = Typography;

const metricLabel: Record<string, string> = {
  cpu_usage_pct: "总使用率", cpu_user_pct: "用户态", cpu_system_pct: "系统态", cpu_iowait_pct: "I/O Wait",
  load_1: "1 分钟负载", load_5: "5 分钟负载", cpu_cores: "CPU 核数",
  memory_used_pct: "内存使用率", memory_available_bytes: "MemAvailable", memory_swap_used_pct: "Swap 使用率",
  filesystem_used_pct: "文件系统使用率",
  disk_io_util_pct: "每 1 秒 I/O 操作耗时占比", disk_io_queue_depth: "队列长度", disk_read_latency_ms: "读延迟", disk_write_latency_ms: "写延迟", disk_io_await_ms: "平均 I/O 等待",
  disk_read_iops: "读取 IOPS", disk_write_iops: "写入 IOPS", disk_read_MBps: "读取带宽", disk_write_MBps: "写入带宽",
  network_rx_bps: "接收带宽", network_tx_bps: "发送带宽",
  cpu_softirq_pct: "软中断总计", nf_conntrack_count: "连接跟踪表"
};

const RESOURCE_PANELS = [
  { key: "cpu", title: "CPU 使用率", help: "CPU 使用率持续偏高会增加请求排队和调度延迟，常表现为 TPS 无法继续提升、P95/P99 上升；I/O Wait 升高时需优先结合磁盘 I/O 压力判断。", charts: [{ unit: "percent", metrics: ["cpu_usage_pct", "cpu_user_pct", "cpu_system_pct", "cpu_iowait_pct"], colors: ["#faad14", "#1677ff", "#722ed1", "#fa8c16"] }] },
  { key: "load", title: "系统负载", help: "负载长期高于 CPU 核数意味着可运行或不可中断任务正在堆积；若同时 P95 上升、CPU 使用率偏高，通常说明主机调度已成为性能瓶颈。", charts: [{ unit: "count", metrics: ["load_1", "load_5", "cpu_cores"], colors: ["#722ed1", "#1677ff", "#8c8c8c"] }] },
  { key: "memory", title: "可用内存", help: "MemAvailable 持续下降并伴随 Swap 使用率上升，可能引发页换入换出、GC 或 OOM 风险，常表现为响应时间抖动、超时或错误率上升。单次波动不能单独判定为根因。", charts: [{ axes: [{ unit: "percent", position: "left" }, { unit: "bytes", position: "right" }], metrics: [{ key: "memory_used_pct", axis: 0, color: "#52c41a" }, { key: "memory_swap_used_pct", axis: 0, color: "#fa8c16" }, { key: "memory_available_bytes", axis: 1, color: "#1677ff" }] }] },
  { key: "filesystem", title: "文件系统容量", help: "文件系统使用率持续接近容量上限时，日志、临时文件和数据写入可能失败；应结合测试期间的增长趋势判断是否存在容量风险。", charts: [{ unit: "percent", metrics: ["filesystem_used_pct"], colors: ["#d4380d"] }] },
  { key: "disk-pressure", title: "磁盘 I/O 压力", help: "I/O 操作耗时占比或读写延迟升高时，日志、数据库、缓存落盘等路径可能拖慢请求；若与 P95、超时或错误率同一时段恶化，需进一步检查具体进程和存储设备。", charts: [{ axes: [{ unit: "percent", position: "left" }, { unit: "ms", position: "right" }], metrics: [{ key: "disk_io_util_pct", axis: 0, color: "#2f54eb" }, { key: "disk_read_latency_ms", axis: 1, color: "#52c41a" }, { key: "disk_write_latency_ms", axis: 1, color: "#fa8c16" }, { key: "disk_io_await_ms", axis: 1, color: "#8c8c8c" }] }] },
  { key: "disk-throughput", title: "磁盘吞吐量", help: "IOPS 的突增本身不一定异常；当 IOPS 增长同时延迟升高或业务性能下降，才说明存储路径可能接近瓶颈。", charts: [{ title: "读写 IOPS", unit: "iops", metrics: ["disk_read_iops", "disk_write_iops"], colors: ["#52c41a", "#722ed1"] }, { title: "读写带宽", unit: "MBps", metrics: ["disk_read_MBps", "disk_write_MBps"], colors: ["#1677ff", "#fa8c16"] }] },
  { key: "network", title: "网络吞吐", help: "接收或发送带宽接近链路上限时，可能导致排队、重传和业务吞吐受限；应与业务并发、隧道吞吐和接口延迟同步判断。", charts: [{ title: "网络带宽", unit: "bps", metrics: ["network_rx_bps", "network_tx_bps"], colors: ["#1677ff", "#fa8c16"] }] },
  { key: "softirq", title: "各核软中断", help: "单核 ksoftirqd 升高而总 CPU 不高时，网卡收包可能堆在一个核上，UDP 和 WireGuard 更容易丢包。", charts: [{ unit: "percent", metricPrefix: "cpu_softirq_pct", colors: ["#722ed1", "#1677ff", "#13c2c2", "#fa8c16", "#52c41a", "#eb2f96", "#2f54eb", "#faad14"] }] },
  { key: "conntrack", title: "连接跟踪表", help: "nf_conntrack_count 接近上限时，新建 TCP/UDP 会被内核直接丢弃。并发连接和新建速率验收要对照这条曲线。", charts: [{ unit: "count", metrics: ["nf_conntrack_count"], colors: ["#d4380d"] }] }
] as const;

type ChartLine = { name: string; unit: string; color: string; points: MonitoringPoint[]; yAxisIndex?: number };
type Aggregation = "raw" | "minute" | "hour" | "day";
type AxisSpec = { unit: string; position?: "left" | "right" };

const aggregationOptions: Array<{ value: Aggregation; label: string }> = [
  { value: "raw", label: "原始采样" },
  { value: "minute", label: "按分钟" },
  { value: "hour", label: "按小时" },
  { value: "day", label: "按天" }
];

function aggregatePoints(points: MonitoringPoint[], aggregation: Aggregation): MonitoringPoint[] {
  const bucketMs = aggregation === "minute" ? 60_000 : aggregation === "hour" ? 3_600_000 : aggregation === "day" ? 86_400_000 : 0;
  if (!bucketMs) return points;
  const buckets = new Map<number, { sum: number; count: number }>();
  for (const point of points) {
    if (point.value === null || !Number.isFinite(point.value)) continue;
    const bucket = Math.floor(new Date(point.at).getTime() / bucketMs) * bucketMs;
    const current = buckets.get(bucket) || { sum: 0, count: 0 };
    current.sum += point.value;
    current.count += 1;
    buckets.set(bucket, current);
  }
  return [...buckets.entries()].map(([at, value]) => ({ at: new Date(at).toISOString(), value: value.sum / value.count }));
}

function statusColor(state: MonitoringSnapshot["state"]): string {
  if (state === "completed") return "green";
  if (state === "partial" || state === "finalizing") return "gold";
  if (state === "failed") return "red";
  return "blue";
}

function formatValue(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  if (unit === "percent") return `${value.toFixed(1)}%`;
  const normalizedUnit = (unit || "").toLowerCase();
  if (normalizedUnit === "bytes" || normalizedUnit.includes("byte") || unit === "B" || normalizedUnit === "kib" || normalizedUnit === "kb") {
    const isKib = normalizedUnit === "kib" || normalizedUnit === "kb";
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let scaled = isKib ? value * 1024 : value;
    let index = 0;
    while (Math.abs(scaled) >= 1024 && index < units.length - 1) { scaled /= 1024; index += 1; }
    return `${scaled.toFixed(Math.abs(scaled) >= 100 ? 0 : 1)} ${units[index]}`;
  }
  if (unit === "bps") {
    const units = ["bps", "Kbps", "Mbps", "Gbps"];
    let scaled = value;
    let index = 0;
    while (Math.abs(scaled) >= 1000 && index < units.length - 1) { scaled /= 1000; index += 1; }
    return `${scaled.toFixed(scaled >= 100 ? 0 : 1)} ${units[index]}`;
  }
  if (unit === "MBps") return `${value.toFixed(value >= 100 ? 0 : 1)} MB/s`;
  if (unit === "iops") return `${value.toFixed(value >= 100 ? 0 : 1)} IOPS`;
  if (unit === "ms") return `${value.toFixed(value >= 100 ? 0 : 1)} ms`;
  if (unit === "rps") return `${value.toFixed(1)} RPS`;
  if (unit === "Mbps") return `${value.toFixed(1)} Mbps`;
  return value.toFixed(value >= 100 ? 0 : 2);
}

function validValues(points: ChartLine["points"]): number[] {
  return points.map((point) => point.value).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
}

export function averageMetricValue(points: MonitoringPoint[]): number | null {
  const values = validValues(points);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function buildMetricTrendOption(lines: ChartLine[], aggregation: Aggregation, axes: AxisSpec[]) {
  const yAxes = axes.length ? axes : [{ unit: lines[0]?.unit || "count", position: "left" as const }];
  return {
    color: lines.map((line) => line.color),
    animation: false,
    grid: { top: 20, right: yAxes.length > 1 ? 64 : 12, bottom: 28, left: 56, containLabel: true },
    tooltip: {
      ...commonChartTooltip,
      formatter: (params: any) => {
        if (!Array.isArray(params) || !params.length) return "";
        const timeStr = params[0].axisValueLabel || params[0].name || (Array.isArray(params[0].value) ? String(params[0].value[0]) : "");
        const rows = params.map((item: any) => {
          const lineIndex = typeof item.seriesIndex === "number" ? item.seriesIndex : 0;
          const line = lines[lineIndex] || lines.find((l) => l.name === item.seriesName);
          const rawVal = Array.isArray(item.value) ? item.value[1] : item.value;
          const unit = line?.unit || (line?.yAxisIndex !== undefined ? yAxes[line.yAxisIndex]?.unit : yAxes[0]?.unit) || "count";
          const formatted = formatValue(Number(rawVal), unit);
          return `<div style="display:flex;align-items:center;justify-content:space-between;gap:16px;margin:2px 0;">
            <span>${item.marker || ""} ${item.seriesName}</span>
            <span style="font-weight:600">${formatted}</span>
          </div>`;
        }).join("");
        return `<div><div style="margin-bottom:4px;color:#8c8c8c;font-size:12px">${timeStr}</div>${rows}</div>`;
      }
    },
    xAxis: { type: "time", axisLabel: { fontSize: 11, hideOverlap: true, margin: 10 }, splitLine: { show: false } },
    yAxis: yAxes.map((axis, index) => ({
      type: "value",
      position: axis.position || (index ? "right" : "left"),
      min: axis.unit === "percent" ? 0 : undefined,
      max: axis.unit === "percent" ? 100 : undefined,
      splitNumber: 4,
      axisLabel: { fontSize: 11, formatter: (value: number) => formatValue(value, axis.unit) },
      splitLine: index ? { show: false } : { lineStyle: { color: "#edf0f5" } }
    })),
    series: lines.map((line) => ({
      name: line.name,
      type: "line",
      yAxisIndex: line.yAxisIndex || 0,
      showSymbol: false,
      smooth: false,
      lineStyle: { width: 1.8 },
      emphasis: { focus: "series" },
      tooltip: {
        valueFormatter: (value: any) => formatValue(Number(value), line.unit)
      },
      data: aggregatePoints(line.points, aggregation).map((point) => [point.at, point.value])
    }))
  };
}

function MetricTrend({ lines, aggregation, axes = [] }: { lines: ChartLine[]; aggregation: Aggregation; axes?: AxisSpec[] }) {
  const option = useMemo(() => buildMetricTrendOption(lines, aggregation, axes), [aggregation, axes, lines]);
  return <PersistentHoverChart className="resource-metric-chart" style={{ height: 208 }} option={option} />;
}

function limitPrefixedSeries(series: MonitoringSeries[]): MonitoringSeries[] {
  if (series.length <= 9) return series;
  const last = (item: MonitoringSeries) => {
    const point = [...item.points].reverse().find((entry) => typeof entry.value === "number");
    return typeof point?.value === "number" ? point.value : 0;
  };
  const total = series.filter((item) => !item.metric.includes("_cpu"));
  const cores = series.filter((item) => item.metric.includes("_cpu")).sort((a, b) => last(b) - last(a)).slice(0, 8);
  return [...total, ...cores];
}

function ResourcePanelCard({ panel, series, aggregation }: { panel: typeof RESOURCE_PANELS[number]; series: MonitoringSeries[]; aggregation: Aggregation }) {
  const charts = panel.charts.map((chart, chartIndex) => ({
    ...chart,
    key: `${panel.key}-${chartIndex}`,
    lines: ("metricPrefix" in chart
      ? limitPrefixedSeries(series.filter((item) => item.metric === chart.metricPrefix || item.metric.startsWith(`${chart.metricPrefix}_`))).map((item, index) => ({
          name: item.metric === chart.metricPrefix ? (metricLabel[item.metric] || "总计") : item.metric.slice(chart.metricPrefix.length + 1),
          unit: item.unit || chart.unit,
          color: chart.colors[index % chart.colors.length],
          points: item.points,
          yAxisIndex: 0
        }))
      : chart.metrics.flatMap((metric, index) => {
      const definition: { key: string; axis: number; color: string } = "axes" in chart
        ? metric as { key: string; axis: number; color: string }
        : { key: metric as string, axis: 0, color: ("colors" in chart ? chart.colors[index] : "#1677ff") };
      const isMemMatch = (candidate: MonitoringSeries) => definition.key === "memory_available_bytes" && (candidate.metric === "mem_available" || candidate.metric === "memavailable" || candidate.metric === "node_memory_MemAvailable_bytes");
      const item = series.find((candidate) => candidate.metric === definition.key
        || candidate.metric.toLowerCase() === definition.key.toLowerCase()
        || isMemMatch(candidate));
      const unit = item?.unit || (definition.key === "memory_available_bytes" ? "bytes" : undefined) || ("axes" in chart ? chart.axes[definition.axis].unit : chart.unit);
      return item ? [{ name: metricLabel[definition.key] || item.metric || definition.key, unit, color: definition.color, points: item.points, yAxisIndex: definition.axis }] : [];
    }))
  }));
  const lines = charts.flatMap((chart) => chart.lines);

  return <Card size="small" className="resource-metric-card" title={<Space size={6}>{panel.title}<Tooltip title={panel.help} placement="top" overlayStyle={{ maxWidth: 420 }}><QuestionCircleOutlined aria-label={`${panel.title} 对性能影响说明`} /></Tooltip></Space>}>
    {lines.length ? <>
      <div className={`resource-metric-chart-grid resource-metric-chart-grid-${Math.min(charts.filter((chart) => chart.lines.length).length, 3)}`}>
        {charts.filter((chart) => chart.lines.length).map((chart) => <div className="resource-metric-chart-section" key={chart.key}>
          {"title" in chart && chart.title ? <Text className="resource-metric-chart-title">{chart.title}</Text> : null}
          <MetricTrend lines={chart.lines} aggregation={aggregation} axes={"axes" in chart ? [...chart.axes] : [{ unit: chart.unit }]} />
        </div>)}
      </div>
    <div className="resource-metric-summary">
      {lines.map((line) => {
        const values = validValues(line.points);
        const average = averageMetricValue(line.points);
        return <div className="resource-metric-summary-row" key={line.name}>
          <span className="resource-metric-name"><i style={{ background: line.color }} />{line.name}</span>
          <span>平均 <strong>{formatValue(average, line.unit)}</strong></span>
          <span>最小 {formatValue(values.length ? Math.min(...values) : null, line.unit)}</span>
          <span>最大 {formatValue(values.length ? Math.max(...values) : null, line.unit)}</span>
        </div>;
      })}
    </div>
    </> : <Alert type="info" showIcon message="当前采集源未提供此组资源指标" />}
  </Card>;
}

export function ResourceCorrelationPanel({ title, snapshot }: { title: string; snapshot?: MonitoringSnapshot | null }) {
  const nodeOptions = useMemo(() => (snapshot?.nodes || []).map((node) => ({ value: node.node_id, label: String(node.display_name || "").trim() || node.node_id })), [snapshot]);
  const [nodeId, setNodeId] = useState("__all__");
  const visibleNodes = useMemo(() => nodeId === "__all__" ? nodeOptions : nodeOptions.filter((node) => node.value === nodeId), [nodeId, nodeOptions]);
  const gaps = snapshot?.gaps || [];
  const [aggregation, setAggregation] = useState<Aggregation>("raw");
  if (!snapshot) return <Alert type="info" showIcon message={`${title}未关联资源监控数据`} description="启用资源监控并完成压测后，这里会显示与本专项时间轴同步的资源证据。" />;

  return <Card size="small" title={<Space><MonitorOutlined /><span>资源监控</span><Tag color={statusColor(snapshot.state)}>{snapshot.state}</Tag><Text type="secondary">{snapshot.source} · {snapshot.coverage.reporting}/{snapshot.coverage.expected} 节点</Text></Space>}>
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      {snapshot.error ? <Alert type="error" showIcon message="资源监控失败" description={snapshot.error} /> : null}
      {gaps.length ? <Alert type="warning" showIcon message={`资源证据存在 ${gaps.length} 个缺口`} description={gaps[0].reason} /> : null}
      {!snapshot.series?.length ? <Alert type="warning" showIcon message="资源监控已关联，但尚未采到有效指标" description={`当前覆盖 ${snapshot.coverage.reporting}/${snapshot.coverage.expected} 节点。请检查节点 Prometheus 地址、标签选择器与采样间隔；结果会在下一次全局日志拉取后更新。`} /> : null}
      <div className="resource-dashboard-toolbar">
        <Select style={{ width: 300 }} value={nodeId} onChange={setNodeId} options={[{ value: "__all__", label: "总览：全部被测服务" }, ...nodeOptions]} placeholder="选择资源监控节点" />
        <Select style={{ width: 130 }} value={aggregation} onChange={setAggregation} options={aggregationOptions} aria-label="资源图表时间聚合" />
        <Text type="secondary">全部服务按节点分开展示，可独立展开或收起。时间聚合对本页全部资源图表生效。</Text>
      </div>
      <Collapse
        className="resource-node-collapse"
        defaultActiveKey={visibleNodes.map((node) => node.value)}
        items={visibleNodes.map((node) => ({
          key: node.value,
          label: <Space><Text strong>{node.label}</Text><Tag>{node.value}</Tag></Space>,
          children: <div className="resource-dashboard-grid" data-monitor-node={node.value}>{RESOURCE_PANELS.map((panel) => <ResourcePanelCard key={`${node.value}-${panel.key}`} panel={panel} series={(snapshot.series || []).filter((item) => item.node_id === node.value)} aggregation={aggregation} />)}</div>
        }))}
      />
    </Space>
  </Card>;
}
