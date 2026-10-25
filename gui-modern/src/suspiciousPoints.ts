import type { RunHistoryRecord } from "./runHistory";
import type { MonitoringAlert, MonitoringSeries } from "./monitoringTypes";

export type SuspiciousPoint = {
  metric: string;
  node_id?: string;
  start_at: string;
  end_at: string;
  peak_value: number;
  severity: "info" | "warning" | "critical";
  reason: string;
  related_log_lines?: string[];
};

export type SuspiciousPointOptions = {
  maxPoints?: number;
  maxLogLinesPerPoint?: number;
};

const PCT_METRICS = new Set([
  "cpu_usage_pct",
  "memory_used_pct",
  "memory_swap_used_pct",
  "filesystem_used_pct",
  "disk_io_util_pct"
]);

const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };

// Captures the full timestamp INCLUDING zone offset when present, so a log
// line written with an offset (Go RFC3339) resolves to the same instant as
// the monitoring points instead of being reinterpreted as local time.
const LOG_TIME_PATTERN = /(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)/;

export type MetricMeta = {
  /** 中文名，用于列表展示与理由文案 */
  label: string;
  /** 展示单位（% / MB/s / IOPS / ms / 空；bps 指标按 Mbps 换算展示） */
  unit: string;
  /** 为什么这个指标会异常、怎么判读——直接回答"这跳变算什么问题" */
  judgment: string;
};

/** 指标展示与判读元数据（判读口径与 ResourceCorrelationPanel 各面板 help 一致）。 */
export const METRIC_META: Record<string, MetricMeta> = {
  cpu_usage_pct: { label: "CPU 总使用率", unit: "%", judgment: "持续 ≥85% 时优先做进程级定位；单点尖峰需结合 P95/调度延迟是否同段恶化，孤立尖峰通常不构成瓶颈证据" },
  cpu_user_pct: { label: "CPU 用户态", unit: "%", judgment: "用户态偏高指向业务进程自身耗 CPU，需结合具体进程与线程定位" },
  cpu_system_pct: { label: "CPU 系统态", unit: "%", judgment: "系统态偏高常见于系统调用/软中断密集，需结合网络收包与上下文切换判断" },
  cpu_iowait_pct: { label: "CPU I/O Wait", unit: "%", judgment: "I/O 等待升高说明 CPU 在等磁盘，必须结合磁盘 I/O 指标与业务延迟定位" },
  load_1: { label: "1 分钟负载", unit: "", judgment: "负载持续高于 CPU 核数意味着任务堆积；与 CPU、P95 同段升高才指向调度瓶颈" },
  load_5: { label: "5 分钟负载", unit: "", judgment: "5 分钟趋势比单点更能说明持续压力；高于核数需查进程与 D 状态任务" },
  memory_used_pct: { label: "内存使用率", unit: "%", judgment: "持续走高且 Swap 上升时有换页/OOM 风险，常表现为响应抖动与超时；单次波动不能单独定根因" },
  memory_swap_used_pct: { label: "Swap 使用率", unit: "%", judgment: "Swap 被使用说明物理内存吃紧，常引发 GC 停顿或页换入换出导致的长尾延迟" },
  filesystem_used_pct: { label: "文件系统使用率", unit: "%", judgment: "接近容量上限会导致日志与临时文件写入失败，应结合测试期间增长趋势评估容量风险" },
  disk_io_util_pct: { label: "磁盘 I/O 耗时占比", unit: "%", judgment: "≥85% 且伴随 P95>200ms 或错误率上升才判定为磁盘瓶颈；孤立升高只说明磁盘忙" },
  disk_read_MBps: { label: "磁盘读取带宽", unit: "MB/s", judgment: "读带宽跳变常见于日志读取/批量加载等一次性行为；只有同时出现 I/O 占比或延迟恶化时才构成存储瓶颈证据" },
  disk_write_MBps: { label: "磁盘写入带宽", unit: "MB/s", judgment: "写带宽跳变常见于日志落盘/归档；需与 I/O 占比、延迟及业务错误率同段判断" },
  disk_read_iops: { label: "磁盘读取 IOPS", unit: "IOPS", judgment: "IOPS 突增本身不一定异常；只有伴随延迟升高或业务性能下降才说明存储接近瓶颈" },
  disk_write_iops: { label: "磁盘写入 IOPS", unit: "IOPS", judgment: "同读 IOPS：需与延迟、业务 P95 同段恶化一起看才有结论价值" },
  disk_read_latency_ms: { label: "磁盘读延迟", unit: "ms", judgment: "读延迟升高会直接放大依赖磁盘的请求耗时，优先核对同时段 P95 与错误率" },
  disk_write_latency_ms: { label: "磁盘写延迟", unit: "ms", judgment: "写延迟升高常伴随日志/落盘路径变慢，核对同时段业务错误与超时" },
  disk_io_await_ms: { label: "磁盘 I/O 平均等待", unit: "ms", judgment: "I/O 等待时间升高说明队列拥堵，结合队列长度与耗时占比判断存储压力" },
  network_rx_bps: { label: "网络接收带宽", unit: "bps", judgment: "接近链路上限时会导致排队、重传与业务吞吐受限；需与隧道丢包、接口延迟同步判断" },
  network_tx_bps: { label: "网络发送带宽", unit: "bps", judgment: "接近链路上限时会导致排队与重传；需与业务并发、隧道吞吐同步判断" },
  cpu_softirq_pct: { label: "单核软中断占比", unit: "%", judgment: "单核软中断偏高而总 CPU 不高时，网卡收包可能集中在一个核，UDP/WireGuard 更易丢包" },
  nf_conntrack_count: { label: "连接跟踪表项数", unit: "", judgment: "接近表容量上限时内核会直接丢弃新建连接，需对照并发连接与新建速率验收" },
  memory_available_bytes: { label: "可用内存", unit: "B", judgment: "持续下降并伴随 Swap 上升时需警惕 OOM 与 GC 停顿" },
  control_error_rate: { label: "控制层请求错误率", unit: "%", judgment: "控制层错误率是容量结论的硬门禁：>1% 即说明该并发档位已不可用，>5% 应直接停止加压；需按步骤定位是登录、策略还是刷新接口先崩" },
  control_p95_ms: { label: "控制层 P95 响应时长", unit: "ms", judgment: "P95 超过 3s 说明长尾已不可接受，继续加压只会放大排队；需结合 TPS 是否停止增长判断是否已到容量拐点" },
  control_avg_ms: { label: "控制层平均响应时长", unit: "ms", judgment: "平均响应超过 3s 时用户侧已明显卡顿；与 P95、错误率同段恶化即可判定该并发档位越过红线" }
};

export function metricMeta(metric: string): MetricMeta {
  return METRIC_META[metric] || {
    label: metric,
    unit: "",
    judgment: "该指标无内置判读说明，请结合指标业务含义与同时段业务性能（TPS/P95/错误率）变化综合判断"
  };
}

/** Format a raw metric value for humans (units, rounding, bps → Mbps). */
export function formatMetricValue(metric: string, value: number): string {
  if (!Number.isFinite(value)) return "-";
  if (metric.endsWith("_bps")) return `${Math.round((value / 1_000_000) * 100) / 100} Mbps`;
  const meta = metricMeta(metric);
  if (meta.unit === "%") return `${Math.round(value * 10) / 10}%`;
  if (meta.unit === "MB/s") return `${Math.round(value * 10) / 10} MB/s`;
  if (meta.unit === "IOPS") return `${Math.round(value)} IOPS`;
  if (meta.unit === "ms") return `${Math.round(value * 10) / 10} ms`;
  return meta.unit ? `${Math.round(value * 100) / 100} ${meta.unit}` : `${Math.round(value * 100) / 100}`;
}

/** Local-time HH:MM:SS — raw ISO strings are UTC, slicing them showed clock
 * time 8 hours off for CN users. */
export function formatPointTime(iso: string): string {
  if (!iso) return "-";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

/**
 * extractSuspiciousPoints marks anomalous metric windows for one finished run
 * and aligns business logs to each window. The result is the L2 evidence fed
 * into the AI assessment prompt (and rendered in the UI).
 *
 * Sources:
 *  1. threshold alerts already recorded by the Agent (monitoring.go 85% rule)
 *  2. spike detection over monitoring series (absolute threshold for percent
 *     metrics, relative jump vs median otherwise)
 *  3. log lines whose parseable timestamp falls inside a window
 */
export function extractSuspiciousPoints(record: RunHistoryRecord | undefined, options: SuspiciousPointOptions = {}): SuspiciousPoint[] {
  if (!record) return [];
  const maxPoints = options.maxPoints ?? 12;
  const maxLogLines = options.maxLogLinesPerPoint ?? 8;
  const snapshot = record.monitoringSnapshot;
  const points: SuspiciousPoint[] = [];

  for (const alert of snapshot?.alerts || []) {
    points.push(pointFromAlert(alert));
  }
  if (!snapshot?.alerts?.length) {
    for (const alert of record.monitoring?.alerts || []) {
      points.push({
        metric: String(alert.metric || ""),
        node_id: alert.node_id,
        start_at: "",
        end_at: "",
        peak_value: round(Number(alert.value || 0)),
        severity: alertSeverity(String(alert.metric || ""), Number(alert.value || 0), Number(alert.threshold || 0)),
        reason: alertReason(String(alert.metric || ""), Number(alert.value || 0), Number(alert.threshold || 0))
      });
    }
  }
  for (const series of snapshot?.series || []) {
    points.push(...detectSeriesSpikes(series));
  }
  // 控制层异常不依赖监控快照：没有 Categraf 数据时也必须能报出错误率与延迟。
  points.push(...detectControlIssues(record));

  const merged = mergePoints(points);
  const logs = collectLogLines(record);
  const enriched = merged
    .map((point) => attachLogLines(point, logs, maxLogLines))
    .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) || b.peak_value - a.peak_value);
  return enriched.slice(0, maxPoints);
}

function alertSeverity(metric: string, value: number, threshold: number): SuspiciousPoint["severity"] {
  if (threshold > 0 && value >= threshold * 1.25) return "critical";
  if (PCT_METRICS.has(metric) && value >= 95) return "critical";
  return "warning";
}

/** Explains an alert hit: what crossed which threshold, and how to read it. */
function alertReason(metric: string, value: number, threshold: number): string {
  const meta = metricMeta(metric);
  return `${meta.label}（${metric}）超过告警阈值 ${formatMetricValue(metric, threshold)}（实测 ${formatMetricValue(metric, value)}）。判读：${meta.judgment}`;
}

function pointFromAlert(alert: MonitoringAlert): SuspiciousPoint {
  const value = Number(alert.value || 0);
  const threshold = Number(alert.threshold || 0);
  const at = String(alert.at || "");
  const pad = 30;
  return {
    metric: String(alert.metric || ""),
    node_id: alert.node_id,
    start_at: at ? shiftSeconds(at, -pad) : "",
    end_at: at ? shiftSeconds(at, pad) : "",
    peak_value: round(value),
    severity: alertSeverity(String(alert.metric || ""), value, threshold),
    reason: alertReason(String(alert.metric || ""), value, threshold)
  };
}

function detectSeriesSpikes(series: MonitoringSeries): SuspiciousPoint[] {
  const points = (series.points || []).filter((point) => typeof point.value === "number") as Array<{ at: string; value: number }>;
  if (points.length < 6) return [];
  const values = points.map((point) => point.value).sort((a, b) => a - b);
  const median = quantile(values, 0.5);
  const isPct = PCT_METRICS.has(series.metric);
  const interval = medianIntervalMs(points);

  const candidateIndexes: number[] = [];
  points.forEach((point, index) => {
    const hitAbsolute = isPct && point.value >= 85;
    const hitJump = median > 0 && point.value >= median * 2.5 && (isPct ? point.value >= median + 30 : point.value >= median * 3);
    const hitRelative = !isPct && median > 0 && point.value >= median * 3;
    if (hitAbsolute || hitJump || hitRelative) candidateIndexes.push(index);
  });
  if (!candidateIndexes.length) return [];

  const windows: Array<{ start: number; end: number; peak: number }> = [];
  for (const index of candidateIndexes) {
    const atMs = Date.parse(points[index].at);
    if (!Number.isFinite(atMs)) continue;
    const current = windows[windows.length - 1];
    const gapMs = current ? atMs - current.end : Infinity;
    if (current && gapMs <= Math.max(interval * 3, 45_000)) {
      current.end = atMs;
      current.peak = Math.max(current.peak, points[index].value);
    } else {
      windows.push({ start: atMs, end: atMs, peak: points[index].value });
    }
  }

  return windows.map((window) => {
    const peak = window.peak;
    const severity: SuspiciousPoint["severity"] = isPct
      ? peak >= 95
        ? "critical"
        : peak >= 85
          ? "warning"
          : "info"
      : peak >= Math.max(median * 10, 1)
        ? "warning"
        : "info";
    const meta = metricMeta(String(series.metric || ""));
    const peakText = formatMetricValue(String(series.metric || ""), peak);
    const medianText = formatMetricValue(String(series.metric || ""), median);
    const ratio = median > 0 ? Math.round((peak / median) * 10) / 10 : 0;
    // 理由必须自带解释：检出规则（绝对阈值 vs 相对跳变）、倍数、基线、判读口径，
    // 否则"3.3→118"这类跳变在界面上无从判断是否真的构成问题。
    const reason = isPct
      ? median > 0 && peak < 85
        ? `${meta.label}（${series.metric}）相对基线中位数 ${medianText} 跳变至 ${peakText}（${ratio}×）。判读：${meta.judgment}`
        : `${meta.label}（${series.metric}）达到 ${peakText}，超过 85% 阈值（基线中位数 ${medianText}）。判读：${meta.judgment}`
      : `${meta.label}（${series.metric}）自基线中位数 ${medianText} 跳变至 ${peakText}（${ratio}×）。判读：${meta.judgment}`;
    return {
      metric: String(series.metric || ""),
      node_id: series.node_id,
      start_at: new Date(window.start).toISOString(),
      end_at: new Date(window.end).toISOString(),
      peak_value: round(peak),
      severity,
      reason,
      related_log_lines: [] as string[]
    };
  });
}

/** 控制层错误率红线：>1% 即该档位不可用（用户口径），达到配置上限记 critical。 */
const CONTROL_ERROR_WARN_PCT = 1;

/** 控制层延迟红线默认值；配置了 maxP95Ms 时以配置为准。 */
const CONTROL_LATENCY_WARN_MS = 3000;

type ControlIssue = {
  metric: "control_error_rate" | "control_p95_ms" | "control_avg_ms";
  peak: number;
  threshold: number;
  severity: SuspiciousPoint["severity"];
  reason: string;
};

/**
 * 从控制层结果里找异常：错误率与延迟。
 *
 * 这里刻意只用「最差的一行」出一到两个点，而不是每个步骤各出一个——步骤
 * 动辄几十个，全列出来会把真正的资源异常挤出 maxPoints 名额，模型反而看不
 * 到重点。理由文案里带上最差步骤名，定位信息不丢。
 */
function detectControlIssues(record: RunHistoryRecord): SuspiciousPoint[] {
  const rows = (record.rows || []).filter((row) => Number(row.samples || 0) > 0);
  const trend = (record.trend || []).filter((point) => Number(point.samples || 0) > 0);
  if (!rows.length && !trend.length) return [];

  const configuredError = Number(record.run?.maxErrorRatePercent || 0);
  const errorCritical = configuredError > CONTROL_ERROR_WARN_PCT ? configuredError : 5;
  const latencyThreshold = Number(record.run?.maxP95Ms || 0) > 0 ? Number(record.run?.maxP95Ms) : CONTROL_LATENCY_WARN_MS;

  const issues: ControlIssue[] = [];

  const worstError = rows.reduce<ResultRowLike | null>((worst, row) => {
    const rate = Number(row.errorRate || 0);
    if (!(rate > 0)) return worst;
    if (!worst || rate > Number(worst.errorRate || 0)) return row as ResultRowLike;
    return worst;
  }, null);
  const trendError = trend.reduce((max, point) => Math.max(max, errorRateOf(point)), 0);
  const peakError = Math.max(Number(worstError?.errorRate || 0), trendError);
  if (peakError >= CONTROL_ERROR_WARN_PCT) {
    const step = worstError?.label || worstError?.key || "控制层请求";
    const fail = Number(worstError?.fail || 0);
    const samples = Number(worstError?.samples || 0);
    const severity: SuspiciousPoint["severity"] = peakError >= errorCritical ? "critical" : "warning";
    const evidence = samples > 0 ? `失败 ${fail}/${samples} 样本` : "由趋势采样检出";
    issues.push({
      metric: "control_error_rate",
      peak: round(peakError),
      threshold: CONTROL_ERROR_WARN_PCT,
      severity,
      reason: `控制层「${step}」错误率 ${round(peakError)}%（${evidence}），超过 ${CONTROL_ERROR_WARN_PCT}% 可用性红线${severity === "critical" ? `，且已达到停止加压阈值 ${errorCritical}%` : ""}。判读：${metricMeta("control_error_rate").judgment}`
    });
  }

  const worstP95 = rows.reduce<ResultRowLike | null>((worst, row) => {
    const value = Number(row.p95 || 0);
    if (!(value > 0)) return worst;
    if (!worst || value > Number(worst.p95 || 0)) return row as ResultRowLike;
    return worst;
  }, null);
  const worstAvg = rows.reduce<ResultRowLike | null>((worst, row) => {
    const value = Number(row.avgMs || 0);
    if (!(value > 0)) return worst;
    if (!worst || value > Number(worst.avgMs || 0)) return row as ResultRowLike;
    return worst;
  }, null);
  const trendP95 = trend.reduce((max, point) => Math.max(max, Number(point.p95 || 0)), 0);
  const trendAvg = trend.reduce((max, point) => Math.max(max, Number(point.avgMs || 0)), 0);
  const peakP95 = Math.max(Number(worstP95?.p95 || 0), trendP95);
  const peakAvg = Math.max(Number(worstAvg?.avgMs || 0), trendAvg);

  if (peakP95 >= latencyThreshold || peakAvg >= latencyThreshold) {
    const useP95 = peakP95 >= latencyThreshold;
    const step = (useP95 ? worstP95?.label : worstAvg?.label) || (useP95 ? worstP95?.key : worstAvg?.key) || "控制层请求";
    const peak = round(useP95 ? peakP95 : peakAvg);
    const metric = useP95 ? "control_p95_ms" : "control_avg_ms";
    const severity: SuspiciousPoint["severity"] = peak >= latencyThreshold * 2 ? "critical" : "warning";
    const other = useP95
      ? `平均 ${round(peakAvg)}ms`
      : `P95 ${round(peakP95)}ms`;
    issues.push({
      metric,
      peak,
      threshold: latencyThreshold,
      severity,
      reason: `控制层「${step}」${useP95 ? "P95" : "平均"}响应 ${peak}ms（${other}），超过 ${latencyThreshold}ms 延迟红线${severity === "critical" ? "（已达红线 2 倍）" : ""}。判读：${metricMeta(metric).judgment}`
    });
  }

  if (!issues.length) return [];

  const window = controlWindow(record, trend, issues);
  return issues.map((issue) => ({
    metric: issue.metric,
    start_at: window.start,
    end_at: window.end,
    peak_value: issue.peak,
    severity: issue.severity,
    reason: issue.reason,
    related_log_lines: [] as string[]
  }));
}

type ResultRowLike = {
  key?: string;
  label?: string;
  samples?: number;
  success?: number;
  fail?: number;
  avgMs?: number;
  errorRate?: number;
  p95?: number;
};

function errorRateOf(point: { samples?: number; fail?: number }): number {
  const samples = Number(point.samples || 0);
  if (samples <= 0) return 0;
  return (Number(point.fail || 0) / samples) * 100;
}

/**
 * 控制层异常的时间窗：优先用趋势里真正越线的采样点，其次退回整段压测。
 * 没有窗口就没法对齐日志，所以宁可给一个偏宽的窗口也不给空串。
 */
function controlWindow(
  record: RunHistoryRecord,
  trend: Array<{ at: string; samples?: number; fail?: number; p95?: number; avgMs?: number }>,
  issues: ControlIssue[]
): { start: string; end: string } {
  const needError = issues.some((issue) => issue.metric === "control_error_rate");
  const needLatency = issues.some((issue) => issue.metric !== "control_error_rate");
  const latencyThreshold = issues.find((issue) => issue.metric !== "control_error_rate")?.threshold || CONTROL_LATENCY_WARN_MS;
  const hits = trend
    .filter((point) => {
      const errorHit = needError && errorRateOf(point) >= CONTROL_ERROR_WARN_PCT;
      const latencyHit = needLatency && (Number(point.p95 || 0) >= latencyThreshold || Number(point.avgMs || 0) >= latencyThreshold);
      return errorHit || latencyHit;
    })
    .map((point) => point.at)
    .filter(Boolean)
    .sort();
  if (hits.length) {
    return { start: hits[0], end: hits[hits.length - 1] };
  }
  const start = record.startedAt || record.updatedAt || "";
  const end = record.finishedAt || record.updatedAt || start;
  return { start, end };
}

/** Merge overlapping windows per node+metric (alert vs series spike). */
function mergePoints(points: SuspiciousPoint[]): SuspiciousPoint[] {
  const groups = new Map<string, SuspiciousPoint[]>();
  for (const point of points) {
    if (!point.metric) continue;
    const key = `${point.node_id || ""}|${point.metric}`;
    const group = groups.get(key);
    if (group) group.push(point);
    else groups.set(key, [point]);
  }
  const merged: SuspiciousPoint[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => (Date.parse(a.start_at || "") || 0) - (Date.parse(b.start_at || "") || 0));
    let current: SuspiciousPoint | null = null;
    for (const point of group) {
      if (current && overlaps(current, point)) {
        current.start_at = earliest(current.start_at, point.start_at);
        current.end_at = latest(current.end_at, point.end_at);
        current.peak_value = Math.max(current.peak_value, point.peak_value);
        if ((SEVERITY_RANK[point.severity] ?? 3) < (SEVERITY_RANK[current.severity] ?? 3)) current.severity = point.severity;
        if (!current.reason.includes(point.reason)) current.reason = `${current.reason}；${point.reason}`;
        continue;
      }
      if (current) merged.push(current);
      current = { ...point };
    }
    if (current) merged.push(current);
  }
  return merged;
}

function overlaps(a: SuspiciousPoint, b: SuspiciousPoint): boolean {
  if (!a.start_at || !b.start_at) return true;
  const aStart = Date.parse(a.start_at);
  const aEnd = Date.parse(a.end_at || a.start_at);
  const bStart = Date.parse(b.start_at);
  const bEnd = Date.parse(b.end_at || b.start_at);
  if (![aStart, aEnd, bStart, bEnd].every(Number.isFinite)) return true;
  return aStart <= bEnd && bStart <= aEnd;
}

function collectLogLines(record: RunHistoryRecord): Array<{ atMs: number; line: string }> {
  const lines = [
    ...(record.execLog || []),
    ...(record.businessLog || []),
    ...(record.tunnelLog || []),
    ...(record.wireGuardClientsLog || [])
  ];
  const collected: Array<{ atMs: number; line: string }> = [];
  for (const raw of lines) {
    const line = String(raw || "").trim();
    if (!line) continue;
    const match = LOG_TIME_PATTERN.exec(line);
    if (!match) continue;
    const atMs = Date.parse(match[1]);
    if (!Number.isFinite(atMs)) continue;
    collected.push({ atMs, line });
  }
  return collected;
}

function attachLogLines(point: SuspiciousPoint, logs: Array<{ atMs: number; line: string }>, maxLines: number): SuspiciousPoint {
  if (!point.start_at || !logs.length) return point;
  const start = Date.parse(point.start_at);
  const end = Date.parse(point.end_at || point.start_at);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return point;
  const windowStart = start - 5_000;
  const windowEnd = end + 5_000;
  const matched = logs.filter((entry) => entry.atMs >= windowStart && entry.atMs <= windowEnd).map((entry) => entry.line.slice(0, 300));
  if (!matched.length) return point;
  return { ...point, related_log_lines: matched.slice(0, maxLines) };
}

function medianIntervalMs(points: Array<{ at: string }>): number {
  const deltas: number[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const prev = Date.parse(points[index - 1].at);
    const next = Date.parse(points[index].at);
    if (Number.isFinite(prev) && Number.isFinite(next) && next > prev) deltas.push(next - prev);
  }
  if (!deltas.length) return 10_000;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)];
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index];
}

function shiftSeconds(iso: string, seconds: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms + seconds * 1000).toISOString();
}

function earliest(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

function latest(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
