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
function downsamplePoints<T>(points: T[], limit: number): T[] {
  if (!Array.isArray(points) || limit <= 0 || points.length <= limit) return points;
  if (limit === 1) return [points[points.length - 1]];
  const out: T[] = [];
  const step = (points.length - 1) / (limit - 1);
  for (let i = 0; i < limit; i += 1) {
    out.push(points[Math.round(i * step)]);
  }
  return out;
}

export function mergeMonitoringSnapshot(previous: MonitoringSnapshot | null, incoming: MonitoringSnapshot, maxPointsPerSeries = 1440): MonitoringSnapshot {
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
    const trimmed = maxPointsPerSeries > 0 && merged.length > maxPointsPerSeries ? downsamplePoints(merged, maxPointsPerSeries) : merged;
    bySeriesKey.set(key, { ...series, points: trimmed });
  }
  return { ...incoming, series: Array.from(bySeriesKey.values()) };
}

function isTerminalMonitoringState(state: string): boolean {
  return state === "completed" || state === "partial" || state === "failed";
}

/**
 * combineMonitoringSnapshots aggregates the per-Agent runs that make up one
 * logical monitoring session. Each Categraf collector hosts its own run and
 * remote-writes to its local Agent, so the GUI sees several snapshots with
 * disjoint nodes. Node/series state is unioned; run state is derived from all
 * children (any active run keeps the session collecting, while a fully
 * terminal session is only "completed" when every child completed).
 */
export function combineMonitoringSnapshots(
  snapshots: Array<MonitoringSnapshot | null | undefined>,
  monitorRunId = "",
  maxPointsPerSeries = 1440
): MonitoringSnapshot | null {
  const items = (snapshots || []).filter(Boolean) as MonitoringSnapshot[];
  if (!items.length) return null;
  const first = items[0];
  const nodes = new Map<string, MonitoringSnapshot["nodes"][number]>();
  const bySeriesKey = new Map<string, MonitoringSeries>();
  const gaps: MonitoringSnapshot["gaps"] = [];
  const alerts: MonitoringSnapshot["alerts"] = [];
  const seenGaps = new Set<string>();
  const seenAlerts = new Set<string>();
  const errors: string[] = [];
  let startedAt = first.started_at;
  let finishedAt = "";
  let lastSampleAt = "";
  let truncated = false;

  for (const item of items) {
    for (const node of item.nodes || []) nodes.set(node.node_id, node);
    for (const series of item.series || []) {
      const key = series.node_id + "\u0000" + series.metric;
      const existing = bySeriesKey.get(key);
      if (!existing) {
        bySeriesKey.set(key, { ...series, points: [...(series.points || [])] });
        continue;
      }
      const seenAt = new Set(existing.points.map((point) => point.at));
      const merged = existing.points.concat((series.points || []).filter((point) => !seenAt.has(point.at)));
      merged.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      const points = maxPointsPerSeries > 0 && merged.length > maxPointsPerSeries ? downsamplePoints(merged, maxPointsPerSeries) : merged;
      bySeriesKey.set(key, { ...series, points });
    }
    for (const gap of item.gaps || []) {
      const key = (gap.node_id || "") + "\u0000" + (gap.metric || "") + "\u0000" + gap.at + "\u0000" + gap.reason;
      if (seenGaps.has(key)) continue;
      seenGaps.add(key);
      gaps.push(gap);
    }
    for (const alert of item.alerts || []) {
      const key = alert.node_id + "\u0000" + alert.metric + "\u0000" + alert.at + "\u0000" + alert.threshold + "\u0000" + alert.value;
      if (seenAlerts.has(key)) continue;
      seenAlerts.add(key);
      alerts.push(alert);
    }
    if (item.started_at && (!startedAt || item.started_at < startedAt)) startedAt = item.started_at;
    if (item.finished_at && item.finished_at > finishedAt) finishedAt = item.finished_at;
    if (item.last_sample_at && item.last_sample_at > lastSampleAt) lastSampleAt = item.last_sample_at;
    if (item.truncated) truncated = true;
    const error = String(item.error || "").trim();
    if (error && !errors.includes(error)) errors.push(error);
  }

  const states = items.map((item) => item.state);
  const terminal = states.every(isTerminalMonitoringState);
  let state = first.state;
  if (terminal) {
    if (states.every((value) => value === "completed")) state = "completed";
    else if (states.every((value) => value === "failed")) state = "failed";
    else state = "partial";
  } else if (states.includes("collecting")) state = "collecting";
  else if (states.includes("finalizing")) state = "finalizing";
  else if (states.includes("ready")) state = "ready";
  else if (states.includes("validating")) state = "validating";

  const combinedNodes = Array.from(nodes.values());
  const combinedSeries = Array.from(bySeriesKey.values());
  const reportingNodes = new Set(
    combinedSeries
      .filter((series) => (series.points || []).some((point) => point.value !== null && Number.isFinite(Number(point.value))))
      .map((series) => series.node_id)
  );
  const expectedCount = combinedNodes.length || items.reduce((total, item) => total + Math.max(0, item.coverage?.expected || 0), 0);
  // Agents report coverage from their own run, including samples whose series
  // may have been trimmed out of a response. Sum the child counters, but never
  // claim more nodes than the combined run actually contains.
  const childReporting = items.reduce((total, item) => total + Math.max(0, item.coverage?.reporting || 0), 0);
  const nodeSources = new Set(combinedNodes.map((node) => node.source).filter(Boolean));
  const source = nodeSources.size > 1
    ? "mixed"
    : (nodeSources.values().next().value || first.source);

  return {
    ...first,
    monitor_run_id: monitorRunId || first.monitor_run_id,
    source,
    state,
    started_at: startedAt,
    finished_at: terminal && finishedAt ? finishedAt : undefined,
    last_sample_at: lastSampleAt || undefined,
    coverage: { expected: expectedCount, reporting: Math.min(expectedCount, Math.max(reportingNodes.size, childReporting)) },
    nodes: combinedNodes,
    series: combinedSeries,
    gaps,
    alerts,
    error: errors.join("；") || undefined,
    cursor: undefined,
    truncated
  };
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
