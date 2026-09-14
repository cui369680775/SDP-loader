import { proxyAgentRequest } from "./managerClient";
import type { MonitoringSeries, MonitoringConfig, MonitoringSnapshot } from "./monitoringTypes";

export async function startMonitoring(managerBase: string, agentBaseUrl: string, config: MonitoringConfig, testRunId: string): Promise<MonitoringSnapshot & { remote_write_token?: string; remote_write_path?: string }> {
  return proxyAgentRequest(managerBase, agentBaseUrl, "/api/monitor/runs/start", "POST", {
    test_run_id: testRunId,
    source: config.source,
    interval_sec: config.intervalSec,
    baseline_sec: config.baselineSec,
    tail_sec: config.tailSec,
    prometheus: {
      url: config.prometheusUrl,
      bearer_token: config.prometheusBearerToken,
      insecure_tls: config.prometheusInsecureTLS
    },
    receiver_url: config.categrafReceiverUrl,
    nodes: config.nodes
  }) as Promise<MonitoringSnapshot & { remote_write_token?: string; remote_write_path?: string }>;
}

export async function getMonitoringSnapshot(managerBase: string, agentBaseUrl: string, monitorRunId: string, since?: string): Promise<MonitoringSnapshot> {
  const suffix = since ? `?since=${encodeURIComponent(since)}` : "";
  return proxyAgentRequest(managerBase, agentBaseUrl, `/api/monitor/runs/${encodeURIComponent(monitorRunId)}/snapshot${suffix}`) as Promise<MonitoringSnapshot>;
}

/**
 * mergeMonitoringSnapshot combines an incremental snapshot (fetched with
 * `since` set to the previous snapshot's cursor) into the previously held
 * snapshot, so a poll that returns only newly-arrived points does not wipe
 * out the history already rendered in the resource trend charts.
 *
 * Without this merge, switching a poller from a full (since-less) fetch to an
 * incremental one would make every chart driven by `snapshot.series` collapse
 * to just the latest window on every refresh -- ResourceCorrelationPanel and
 * similar consumers hold no history of their own; they render exactly what
 * `snapshot.series` contains on each render.
 *
 * `incoming` is expected to be authoritative for every field EXCEPT series:
 * state/coverage/gaps/alerts/cursor come from the Agent's own bookkeeping,
 * which already accounts for the full run regardless of the since filter
 * (see the Coverage.Reporting fix in cmd/quic-remote-agent/monitoring.go's
 * snapshot function). Only `series[*].points` needs point-level merging.
 */
export function mergeMonitoringSnapshot(previous: MonitoringSnapshot | null, incoming: MonitoringSnapshot, maxPointsPerSeries = 720): MonitoringSnapshot {
  if (!previous || previous.monitor_run_id !== incoming.monitor_run_id) {
    // Different (or first) run: nothing to merge, and merging series across
    // two different monitor runs would silently blend unrelated data.
    return incoming;
  }
  const bySeriesKey = new Map<string, MonitoringSeries>();
  for (const series of previous.series || []) {
    bySeriesKey.set(`${series.node_id}\u0000${series.metric}`, series);
  }
  for (const series of incoming.series || []) {
    const key = `${series.node_id}\u0000${series.metric}`;
    const existing = bySeriesKey.get(key);
    if (!existing) {
      bySeriesKey.set(key, series);
      continue;
    }
    const seenAt = new Set(existing.points.map((point) => point.at));
    const merged = existing.points.concat(series.points.filter((point) => !seenAt.has(point.at)));
    merged.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const trimmed = maxPointsPerSeries > 0 && merged.length > maxPointsPerSeries ? merged.slice(merged.length - maxPointsPerSeries) : merged;
    bySeriesKey.set(key, { ...series, points: trimmed });
  }
  return { ...incoming, series: Array.from(bySeriesKey.values()) };
}

export function constrainMonitoringSnapshot(snapshot: MonitoringSnapshot, nodeIds: string[]): MonitoringSnapshot {
  const selected = new Set(nodeIds.filter(Boolean));
  if (!selected.size) return snapshot;
  const series = (snapshot.series || []).filter((item) => selected.has(item.node_id));
  return {
    ...snapshot,
    nodes: (snapshot.nodes || []).filter((node) => selected.has(node.node_id)),
    series,
    gaps: (snapshot.gaps || []).filter((gap) => Boolean(gap.node_id && selected.has(gap.node_id))),
    alerts: (snapshot.alerts || []).filter((alert) => selected.has(alert.node_id)),
    coverage: {
      expected: selected.size,
      reporting: new Set(series.filter((item) => item.points?.length).map((item) => item.node_id)).size
    }
  };
}

export async function stopMonitoring(managerBase: string, agentBaseUrl: string, monitorRunId: string): Promise<MonitoringSnapshot> {
  return proxyAgentRequest(managerBase, agentBaseUrl, `/api/monitor/runs/${encodeURIComponent(monitorRunId)}/stop`, "POST") as Promise<MonitoringSnapshot>;
}
