import { proxyAgentRequest, type CategrafDeployment } from "./managerClient";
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

const TERMINAL_CATEGRAF_DEPLOYMENT_STATUSES = new Set(["stopped", "failed"]);

export function isTerminalCategrafDeployment(deployment: CategrafDeployment): boolean {
  return TERMINAL_CATEGRAF_DEPLOYMENT_STATUSES.has(String(deployment?.status || "").trim().toLowerCase());
}

/**
 * pendingCategrafDeployments keeps the deployments that are still expected to
 * report. Only those are worth querying: re-asking the Manager about a
 * deployment it already marked stopped or failed just re-arms the same answer
 * on every poll.
 */
export function pendingCategrafDeployments(deployments: CategrafDeployment[]): CategrafDeployment[] {
  return (deployments || []).filter((deployment) => Boolean(deployment?.id) && !isTerminalCategrafDeployment(deployment));
}

/**
 * mergeCategrafDeployments folds a status response back into the deployment
 * list. The response only covers the ids that were queried, so a wholesale
 * replacement would drop every deployment that was already terminal.
 */
export function mergeCategrafDeployments(current: CategrafDeployment[], updates: CategrafDeployment[]): CategrafDeployment[] {
  const byId = new Map((updates || []).filter((update) => Boolean(update?.id)).map((update) => [update.id, update]));
  const known = new Set<string>();
  const merged = (current || []).map((deployment) => {
    if (!deployment?.id) return deployment;
    known.add(deployment.id);
    return byId.get(deployment.id) || deployment;
  });
  for (const update of updates || []) {
    if (update?.id && !known.has(update.id)) merged.push(update);
  }
  return merged;
}

/**
 * newlyTerminalCategrafDeployments reports the deployments that were pending in
 * the previous poll and are terminal in the current one -- the only transitions
 * that mean "this collector stopped while the run was still going".
 */
export function newlyTerminalCategrafDeployments(previous: CategrafDeployment[], latest: CategrafDeployment[]): CategrafDeployment[] {
  const asked = new Set(pendingCategrafDeployments(previous).map((deployment) => deployment.id));
  if (!asked.size) return [];
  return (latest || []).filter((deployment) => asked.has(deployment.id) && isTerminalCategrafDeployment(deployment));
}

/** Terminal deployments that carry a reason, i.e. the ones worth reporting. */
export function troubledCategrafDeployments(deployments: CategrafDeployment[]): CategrafDeployment[] {
  return (deployments || []).filter((deployment) => isTerminalCategrafDeployment(deployment) && Boolean(String(deployment?.error || "").trim() || String(deployment?.log_tail || "").trim()));
}

export function formatCategrafDeploymentFailures(deployments: CategrafDeployment[], resolveLabel?: (deployment: CategrafDeployment) => string): string {
  return (deployments || []).map((deployment) => formatCategrafDeploymentFailure(deployment, resolveLabel)).filter(Boolean).join("；");
}

function formatCategrafDeploymentFailure(deployment: CategrafDeployment, resolveLabel?: (deployment: CategrafDeployment) => string): string {
  const label = (resolveLabel ? resolveLabel(deployment) : "") || deployment.node_id || deployment.target_agent_id || deployment.id || "";
  const error = String(deployment.error || "").trim();
  if (error) return `${label}: ${error}`;
  const lines = String(deployment.log_tail || "").split("\n").map((line) => line.trim()).filter(Boolean);
  const lastLine = lines[lines.length - 1];
  return `${label}: ${lastLine ? lastLine.slice(-200) : "进程已退出"}`;
}
