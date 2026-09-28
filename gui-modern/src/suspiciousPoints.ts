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
        peak_value: Number(alert.value || 0),
        severity: alertSeverity(String(alert.metric || ""), Number(alert.value || 0), Number(alert.threshold || 0)),
        reason: `超过告警阈值 ${alert.threshold}（实测 ${alert.value}）`
      });
    }
  }
  for (const series of snapshot?.series || []) {
    points.push(...detectSeriesSpikes(series));
  }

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
    peak_value: value,
    severity: alertSeverity(String(alert.metric || ""), value, threshold),
    reason: `超过告警阈值 ${threshold}（实测 ${value}）`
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
    const reason = isPct
      ? median > 0 && peak < 85
        ? `${series.metric} 相对基线中位数 ${round(median)} 跳变至 ${round(peak)}`
        : `${series.metric} 达到 ${round(peak)}，超过 85% 阈值（基线中位数 ${round(median)}）`
      : `${series.metric} 相对基线中位数 ${round(median)} 跳变至 ${round(peak)}`;
    return {
      metric: String(series.metric || ""),
      node_id: series.node_id,
      start_at: new Date(window.start).toISOString(),
      end_at: new Date(window.end).toISOString(),
      peak_value: peak,
      severity,
      reason,
      related_log_lines: [] as string[]
    };
  });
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
