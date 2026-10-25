import { latencyStatsFromHistogram, mergeHistograms } from "./latencyStats";

export type BusinessGroupRow = {
  key: string;
  name: string;
  count: number;
  success: number;
  fail: number;
  rps: number;
  p50Ms: number;
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
  uploadMbps: number;
  downloadMbps: number;
};

export type BusinessFailureRow = {
  key: string;
  at: string;
  user: string;
  scenario: string;
  interface: string;
  statusCode: number;
  errorType: string;
  errorMsg: string;
  request: string;
  response: string;
  missingVars: string[];
};

export type BusinessTrendPoint = {
  at: string;
  total: number;
  success: number;
  fail: number;
  rps: number;
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
  uploadMbps: number;
  downloadMbps: number;
  sentBytes: number;
  receivedBytes: number;
  concurrency: number;
  maxConnections: number;
  newConnectionsPerSec: number;
};

export type BusinessAgentRow = {
  key: string;
  agentId: string;
  agent: string;
  status: string;
  concurrency: number;
  total: number;
  success: number;
  fail: number;
  successRate: number;
  rps: number;
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
  uploadMbps: number;
  downloadMbps: number;
  maxConnections: number;
  error: string;
};

function numberValue(value: unknown): number {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n : 0;
}

function displayLatencyValue(value: unknown): number {
  const n = numberValue(value);
  return n >= 30000 ? 0 : n;
}

function elapsedSec(summary: any): number {
  return numberValue(summary?.elapsed_sec ?? summary?.elapsedSec);
}

function bytesToMbps(bytes: number, seconds: number): number {
  return seconds > 0 && bytes > 0 ? bytes * 8 / seconds / 1_000_000 : 0;
}

function groupBytes(summary: any, field: "sent_bytes" | "received_bytes"): number {
  return (Object.values(summary?.business_interfaces || {}) as any[]).reduce((acc: number, item: any) => acc + numberValue(item?.[field]), 0);
}

/** 运行态快照使用 Go 默认字段名，兼容已存历史中的小写字段。 */
function businessRuntimeCounts(summary: any) {
  const timeline = Array.isArray(summary?.runtime_timeline) ? summary.runtime_timeline : [];
  const latest = summary?.runtime || timeline[timeline.length - 1] || {};
  return {
    target: numberValue(latest?.target ?? latest?.Target),
    started: numberValue(latest?.started ?? latest?.Started),
    online: numberValue(latest?.online ?? latest?.Online)
  };
}

function effectiveBusinessConcurrency(summary: any): number {
  const runtime = businessRuntimeCounts(summary);
  return numberValue(summary?.online_effective_current)
    || numberValue(summary?.active_workers)
    || numberValue(summary?.configured_concurrency)
    || runtime.online
    || runtime.started
    || runtime.target;
}

function effectiveRps(summary: any): number {
  const direct = numberValue(summary?.business_rps);
  if (direct > 0) return direct;
  const elapsed = elapsedSec(summary);
  return elapsed > 0 ? numberValue(summary?.total_requests) / elapsed : 0;
}

function effectiveMbps(summary: any, field: "business_upload_mbps" | "business_download_mbps", byteField: "sent_bytes" | "received_bytes"): number {
  const direct = numberValue(summary?.[field]);
  if (direct > 0) return direct;
  return bytesToMbps(groupBytes(summary, byteField), elapsedSec(summary));
}

function connectionRateBuckets(capacity: any): Record<string, number> {
  const raw = capacity?.new_business_connections_per_sec_buckets;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).map(([second, count]) => [second, numberValue(count)]));
}

// Drop ramp-up/drain buckets and use the median, matching the backend's
// sustainedDialRate. Sparse buckets are inconclusive, not a steady rate.
function sustainedDialRate(buckets: Record<string, number>): number {
  const points = Object.entries(buckets || {})
    .map(([second, value]) => ({ second: Number(second), value: Number(value) }))
    .filter((point) => Number.isFinite(point.second) && Number.isFinite(point.value) && point.value >= 0)
    .sort((left, right) => left.second - right.second);
  if (!points.length) return 0;
  const steady = points.length > 4 ? points.slice(1, -1) : points;
  if (steady.length < 5) return 0;
  const span = steady[steady.length - 1].second - steady[0].second + 1;
  if (span <= 0 || steady.length / span < 0.5) return 0;
  const values = steady.map((point) => point.value).sort((left, right) => left - right);
  return values[Math.floor((values.length - 1) / 2)];
}

function holdOpenConnectionWindows(capacity: any): any[] {
  return Array.isArray(capacity?.hold_open_connection_windows)
    ? capacity.hold_open_connection_windows.filter((item: any) => item && typeof item === "object")
    : [];
}

function holdOpenConnectionPeak(windows: any[]): number {
  const events = new Map<number, number>();
  for (const window of windows) {
    const started = numberValue(window?.started_at_unix_ms);
    const ended = numberValue(window?.ended_at_unix_ms);
    const connections = numberValue(window?.connections);
    if (started <= 0 || ended <= started || connections <= 0) continue;
    events.set(started, numberValue(events.get(started)) + connections);
    events.set(ended, numberValue(events.get(ended)) - connections);
  }
  let active = 0;
  let peak = 0;
  for (const at of [...events.keys()].sort((left, right) => left - right)) {
    active += numberValue(events.get(at));
    peak = Math.max(peak, active);
  }
  return peak;
}

function readBusinessHistogram(raw: any, key: string) {
  const value = raw?.[key];
  if (!value || value.unit !== "ms" || !Array.isArray(value.buckets)) return undefined;
  return {
    unit: "ms" as const,
    buckets: value.buckets.map((bucket: any) => ({ le: numberValue(bucket.le), count: numberValue(bucket.count) })),
    overflowCount: numberValue(value.overflow_count ?? value.overflowCount)
  };
}

function applyMergedBusinessLatency(row: any) {
  const successHistogram = mergeHistograms(row._success_histograms || []);
  const allTimedHistogram = mergeHistograms(row._all_timed_histograms || []);
  if (successHistogram) {
    const stats = latencyStatsFromHistogram("successful_samples", successHistogram, row.success > 0 ? row._success_avg_weighted_sum / row.success : 0);
    row.latency_success = { samples: stats.samples, avg_ms: stats.avgMs, p50_ms: stats.p50Ms, p90_ms: stats.p90Ms, p95_ms: stats.p95Ms, p99_ms: stats.p99Ms, max_ms: stats.maxMs };
    row.latency_histogram_success = { unit: "ms", buckets: successHistogram.buckets, overflow_count: successHistogram.overflowCount };
    row.p50_ms = stats.p50Ms; row.avg_ms = stats.avgMs; row.p95_ms = stats.p95Ms; row.p99_ms = stats.p99Ms;
  }
  if (allTimedHistogram) {
    const stats = latencyStatsFromHistogram("all_timed_samples", allTimedHistogram, row.count > 0 ? row._all_timed_avg_weighted_sum / row.count : 0);
    row.latency_all_timed = { samples: stats.samples, avg_ms: stats.avgMs, p50_ms: stats.p50Ms, p90_ms: stats.p90Ms, p95_ms: stats.p95Ms, p99_ms: stats.p99Ms, max_ms: stats.maxMs };
    row.latency_histogram_all_timed = { unit: "ms", buckets: allTimedHistogram.buckets, overflow_count: allTimedHistogram.overflowCount };
  }
}
function weightedAverageLatency(rows: Array<{ count: number; avgMs: number }>): number {
  const total = rows.reduce((acc, item) => acc + numberValue(item.count), 0);
  if (total <= 0) return 0;
  const sum = rows.reduce((acc, item) => acc + numberValue(item.avgMs) * numberValue(item.count), 0);
  return Number((sum / total).toFixed(2));
}

export function businessGroupRows(groups: Record<string, any> | undefined, prefix: string, parentElapsedSec = 0): BusinessGroupRow[] {
  return Object.entries(groups || {}).map(([name, item]) => {
    const successfulSamples = numberValue((item as any)?.latency_success?.samples ?? (item as any)?.success);
    const hidePercentiles = successfulSamples < 20;
    return ({
    key: `${prefix}-${name}`,
    name,
    count: numberValue(item?.count),
    success: numberValue(item?.success),
    fail: numberValue(item?.fail),
    rps: numberValue(item?.rps) || (parentElapsedSec > 0 ? numberValue(item?.count) / parentElapsedSec : 0),
    p50Ms: displayLatencyValue(item?.latency_success?.p50_ms ?? item?.p50_ms),
    avgMs: displayLatencyValue(item?.latency_success?.avg_ms ?? item?.avg_ms ?? item?.p50_ms),
    p95Ms: hidePercentiles ? 0 : displayLatencyValue(item?.latency_success?.p95_ms ?? item?.p95_ms),
    p99Ms: hidePercentiles ? 0 : displayLatencyValue(item?.latency_success?.p99_ms ?? item?.p99_ms),
    uploadMbps: numberValue(item?.upload_mbps) || bytesToMbps(numberValue(item?.sent_bytes), parentElapsedSec),
    downloadMbps: numberValue(item?.download_mbps) || bytesToMbps(numberValue(item?.received_bytes), parentElapsedSec)
    });
  }).sort((a, b) => b.count - a.count);
}

export function buildBusinessTrendPoint(summary: any, at = new Date().toISOString()): BusinessTrendPoint | null {
	if (!summary || typeof summary !== "object") return null;
	const interfaceRows = businessGroupRows(summary.business_interfaces, "interface", elapsedSec(summary));
	const avgMs = weightedAverageLatency(interfaceRows) || displayLatencyValue(summary?.latency_success?.avg_ms ?? summary?.latency_all_timed?.avg_ms);
	const maxP95 = interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p95Ms || 0)), 0);
	const maxP99 = interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p99Ms || 0)), 0);
	const capacity = summary.capacity || {};
	const concurrency = effectiveBusinessConcurrency(summary);
	return {
    at,
    total: numberValue(summary.total_requests),
    success: numberValue(summary.successful_count),
    fail: numberValue(summary.failed_count),
    rps: effectiveRps(summary),
    avgMs,
    p95Ms: maxP95,
    p99Ms: maxP99,
    uploadMbps: effectiveMbps(summary, "business_upload_mbps", "sent_bytes"),
    downloadMbps: effectiveMbps(summary, "business_download_mbps", "received_bytes"),
    sentBytes: groupBytes(summary, "sent_bytes"),
    receivedBytes: groupBytes(summary, "received_bytes"),
		concurrency,
    maxConnections: numberValue(capacity.max_business_tcp_tls_connections),
    newConnectionsPerSec: numberValue(capacity.new_business_connections_per_sec)
  };
}

export function appendBusinessTrendPoint(existing: BusinessTrendPoint[], point: BusinessTrendPoint | null): BusinessTrendPoint[] {
  if (!point) return existing;
  const prev = existing[existing.length - 1];
  if (prev && prev.total === point.total && prev.success === point.success && prev.fail === point.fail) {
    return existing;
  }
  if (!prev) return [point];
  const elapsed = Math.max(0.001, (new Date(point.at).getTime() - new Date(prev.at).getTime()) / 1000);
  return [...existing, {
    ...point,
    rps: Math.max(0, point.total - prev.total) / elapsed,
    uploadMbps: bytesToMbps(Math.max(0, point.sentBytes - prev.sentBytes), elapsed),
    downloadMbps: bytesToMbps(Math.max(0, point.receivedBytes - prev.receivedBytes), elapsed)
  }].slice(-2000);
}

export function businessAgentRows(jobs: Array<{ agentId: string; label: string; status: string; concurrency: number; summary?: any; error?: string }>): BusinessAgentRow[] {
  return jobs.map((job) => {
    const summary = job.summary || {};
    const interfaceRows = businessGroupRows(summary.business_interfaces, "interface", elapsedSec(summary));
    const total = numberValue(summary.total_requests);
    const success = numberValue(summary.successful_count);
    const fail = numberValue(summary.failed_count);
    const capacity = summary.capacity || {};
    return {
      key: job.agentId || job.label,
      agentId: job.agentId,
      agent: job.label,
      status: job.status,
      concurrency: numberValue(job.concurrency),
      total,
      success,
      fail,
      successRate: total > 0 ? success / total : 0,
      rps: effectiveRps(summary),
      avgMs: weightedAverageLatency(interfaceRows) || displayLatencyValue(summary?.latency_success?.avg_ms ?? summary?.latency_all_timed?.avg_ms),
      p95Ms: interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p95Ms || 0)), 0),
      p99Ms: interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p99Ms || 0)), 0),
      uploadMbps: effectiveMbps(summary, "business_upload_mbps", "sent_bytes"),
      downloadMbps: effectiveMbps(summary, "business_download_mbps", "received_bytes"),
      maxConnections: numberValue(capacity.max_business_tcp_tls_connections),
      error: job.error || ""
    };
  });
}

export function businessFailureRows(summary: any): BusinessFailureRow[] {
  return (summary?.failure_samples || []).map((item: any, index: number) => ({
    key: `business-failure-${index}`,
    at: item?.at || "",
    user: item?.user || "",
    scenario: item?.scenario || "",
    interface: item?.interface || "",
    statusCode: Number(item?.status_code || 0),
    errorType: item?.error_type || "",
    errorMsg: item?.error_msg || "",
    request: item?.request || "",
    response: item?.response || "",
    missingVars: Array.isArray(item?.missing_vars) ? item.missing_vars : []
  }));
}

export function businessOverview(summary: any) {
  const total = numberValue(summary?.total_requests);
  const success = numberValue(summary?.successful_count);
  const interfaceRows = businessGroupRows(summary?.business_interfaces, "overview", elapsedSec(summary));
  return {
    total,
    success,
    fail: numberValue(summary?.failed_count),
    successRate: numberValue(summary?.success_rate) || (total > 0 ? success / total : 0),
    rps: effectiveRps(summary),
    avgMs: weightedAverageLatency(interfaceRows) || displayLatencyValue(summary?.latency_success?.avg_ms ?? summary?.latency_all_timed?.avg_ms),
    uploadMbps: effectiveMbps(summary, "business_upload_mbps", "sent_bytes"),
    downloadMbps: effectiveMbps(summary, "business_download_mbps", "received_bytes"),
    wgTxMbps: numberValue(summary?.wireguard_tx_mbps),
    wgRxMbps: numberValue(summary?.wireguard_rx_mbps),
    capacity: summary?.capacity || {},
    wgError: summary?.wireguard_stats_error || ""
  };
}

export function mergeBusinessSummaries(summaries: any[], mode: "parallel" | "sequential" = "parallel"): any {
  const valid = summaries.filter((item) => item && typeof item === "object");
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  const merged: any = {
    kind: "business",
    elapsed_sec: mode === "sequential" ? valid.reduce((acc, item) => acc + Number(item.elapsed_sec || 0), 0) : Math.max(...valid.map((item) => Number(item.elapsed_sec || 0))),
		planned_duration_sec: mode === "sequential" ? valid.reduce((acc, item) => acc + Number(item.planned_duration_sec || 0), 0) : Math.max(...valid.map((item) => Number(item.planned_duration_sec || 0))),
		configured_concurrency: 0,
		active_workers: 0,
		online_effective_current: 0,
    total_requests: 0,
    successful_count: 0,
    failed_count: 0,
    business_rps: 0,
    business_upload_mbps: 0,
    business_download_mbps: 0,
    business_phases: [],
    wireguard_tx_mbps: 0,
    wireguard_rx_mbps: 0,
    capacity: {
      max_virtual_users: 0,
      max_business_users: 0,
      max_business_tcp_tls_connections: 0,
		hold_open_connection_windows: [],
      new_business_connections: 0,
		new_business_connections_per_sec: 0,
		new_business_connections_per_sec_avg: 0,
		new_business_connections_per_sec_peak: 0,
		new_business_connections_per_sec_buckets: {},
		connection_mode: "request",
		connection_peak_basis: "",
		connection_rate_basis: ""
    },
    business_scenarios: {},
    business_interfaces: {},
    error_counter: {},
    failure_samples: []
  };
  for (const summary of valid) {
		// 保留真实的运行起止时间包络：并发验收实测为 0 时，前端要靠它画出
		// 带真实时间轴的 0 曲线，而不是"暂无采样"。
		const start = typeof summary.run_started_at === "string" ? summary.run_started_at : "";
		const end = typeof summary.run_ended_at === "string" ? summary.run_ended_at : "";
		if (start && (!merged.run_started_at || start < merged.run_started_at)) merged.run_started_at = start;
		if (end && end > (merged.run_ended_at || "")) merged.run_ended_at = end;
		const runtime = businessRuntimeCounts(summary);
		merged.configured_concurrency += numberValue(summary.configured_concurrency) || numberValue(summary.worker_count) || runtime.target;
		merged.active_workers += numberValue(summary.active_workers) || runtime.started;
		merged.online_effective_current += numberValue(summary.online_effective_current) || runtime.online;
    merged.total_requests += numberValue(summary.total_requests);
    merged.successful_count += numberValue(summary.successful_count);
    merged.failed_count += numberValue(summary.failed_count);
    if (mode === "parallel") {
      merged.business_rps += effectiveRps(summary);
      merged.business_upload_mbps += effectiveMbps(summary, "business_upload_mbps", "sent_bytes");
      merged.business_download_mbps += effectiveMbps(summary, "business_download_mbps", "received_bytes");
    }
    merged.wireguard_tx_mbps += numberValue(summary.wireguard_tx_mbps);
    merged.wireguard_rx_mbps += numberValue(summary.wireguard_rx_mbps);
    const cap = summary.capacity || {};
    merged.capacity.max_virtual_users += numberValue(cap.max_virtual_users);
    merged.capacity.max_business_users += numberValue(cap.max_business_users);
    merged.capacity.max_business_tcp_tls_connections += numberValue(cap.max_business_tcp_tls_connections);
		merged.capacity.hold_open_connection_windows.push(...holdOpenConnectionWindows(cap));
    merged.capacity.new_business_connections += numberValue(cap.new_business_connections);
		const buckets = connectionRateBuckets(cap);
		for (const [second, count] of Object.entries(buckets)) {
			merged.capacity.new_business_connections_per_sec_buckets[second] = numberValue(merged.capacity.new_business_connections_per_sec_buckets[second]) + count;
		}
		if (cap.connection_mode && cap.connection_mode !== "request") merged.capacity.connection_mode = cap.connection_mode;
		if (cap.connection_peak_basis) merged.capacity.connection_peak_basis = cap.connection_peak_basis;
		if (cap.connection_rate_basis) merged.capacity.connection_rate_basis = cap.connection_rate_basis;
    merged.capacity.new_business_connections_per_sec_peak = mode === "parallel"
      ? numberValue(merged.capacity.new_business_connections_per_sec_peak) + numberValue(cap.new_business_connections_per_sec_peak)
      : Math.max(numberValue(merged.capacity.new_business_connections_per_sec_peak), numberValue(cap.new_business_connections_per_sec_peak));
    mergeBusinessGroups(merged.business_scenarios, summary.business_scenarios || {});
    mergeBusinessGroups(merged.business_interfaces, summary.business_interfaces || {});
    for (const [key, count] of Object.entries(summary.error_counter || {})) {
      merged.error_counter[key] = (merged.error_counter[key] || 0) + numberValue(count);
    }
    merged.failure_samples.push(...(summary.failure_samples || []));
    if (Array.isArray(summary.client_audit_records)) {
      if (!merged.client_audit_records) merged.client_audit_records = [];
      merged.client_audit_records.push(...summary.client_audit_records);
    }
    if (mode === "sequential") {
      merged.business_phases.push({
        name: summary.phase_name || summary.name || `阶段${merged.business_phases.length + 1}`,
        elapsed_sec: numberValue(summary.elapsed_sec),
        total_requests: numberValue(summary.total_requests),
        successful_count: numberValue(summary.successful_count),
        failed_count: numberValue(summary.failed_count),
        business_rps: effectiveRps(summary),
        business_upload_mbps: effectiveMbps(summary, "business_upload_mbps", "sent_bytes"),
        business_download_mbps: effectiveMbps(summary, "business_download_mbps", "received_bytes")
      });
    }
  }
  if (merged.total_requests > 0) {
    merged.success_rate = merged.successful_count / merged.total_requests;
  }
  if (merged.elapsed_sec > 0) {
    const steadyDialRate = sustainedDialRate(merged.capacity.new_business_connections_per_sec_buckets);
    merged.capacity.new_business_connections_per_sec_avg = merged.capacity.new_business_connections / merged.elapsed_sec;
    merged.capacity.new_business_connections_per_sec = steadyDialRate > 0 ? steadyDialRate : merged.capacity.new_business_connections_per_sec_avg;
    if (mode === "sequential") {
      merged.business_rps = merged.total_requests / merged.elapsed_sec;
      merged.business_upload_mbps = bytesToMbps(groupBytes(merged, "sent_bytes"), merged.elapsed_sec);
      merged.business_download_mbps = bytesToMbps(groupBytes(merged, "received_bytes"), merged.elapsed_sec);
    } else if (merged.business_rps <= 0) {
      merged.business_rps = merged.total_requests / merged.elapsed_sec;
    }
  }
	const mergedConnectionBuckets = connectionRateBuckets(merged.capacity);
	if (Object.keys(mergedConnectionBuckets).length) {
		merged.capacity.new_business_connections_per_sec_peak = Math.max(0, ...Object.values(mergedConnectionBuckets));
	}
	const heldConnectionPeak = holdOpenConnectionPeak(merged.capacity.hold_open_connection_windows);
	if (heldConnectionPeak > 0) {
		merged.capacity.max_business_tcp_tls_connections = heldConnectionPeak;
	}
  stripBusinessMergeInternals(merged.business_scenarios);
  stripBusinessMergeInternals(merged.business_interfaces);
  merged.failure_samples = merged.failure_samples.slice(0, 100);
  return merged;
}

function stripBusinessMergeInternals(groups: Record<string, any>) {
  for (const row of Object.values(groups || {})) {
    delete row._avg_weighted_sum;
    delete row._success_avg_weighted_sum;
    delete row._all_timed_avg_weighted_sum;
    delete row._success_histograms;
    delete row._all_timed_histograms;
  }
}

function mergeBusinessGroups(target: Record<string, any>, source: Record<string, any>) {
  for (const [name, item] of Object.entries(source || {})) {
    const row = target[name] || {
      count: 0,
      success: 0,
      fail: 0,
      rps: 0,
      p50_ms: 0,
      avg_ms: 0,
      p95_ms: 0,
      p99_ms: 0,
      sent_bytes: 0,
      received_bytes: 0,
      upload_mbps: 0,
      download_mbps: 0,
      _success_avg_weighted_sum: 0,
      _all_timed_avg_weighted_sum: 0,
      _success_histograms: [],
      _all_timed_histograms: []
    };
    row.count += Number(item?.count || 0);
    row.success += Number(item?.success || 0);
    row.fail += Number(item?.fail || 0);
    row.rps += Number(item?.rps || 0);
    const count = Number(item?.count || 0);
    row._avg_weighted_sum = Number(row._avg_weighted_sum || 0) + displayLatencyValue(item?.avg_ms ?? item?.p50_ms) * count;
    const successStats = item?.latency_success || {};
    const allTimedStats = item?.latency_all_timed || {};
    row._success_avg_weighted_sum += numberValue(successStats.avg_ms) * numberValue(successStats.samples);
    row._all_timed_avg_weighted_sum += numberValue(allTimedStats.avg_ms) * numberValue(allTimedStats.samples);
    const successHistogram = readBusinessHistogram(item, "latency_histogram_success");
    const allTimedHistogram = readBusinessHistogram(item, "latency_histogram_all_timed");
    if (successHistogram) row._success_histograms.push(successHistogram);
    if (allTimedHistogram) row._all_timed_histograms.push(allTimedHistogram);
    row.p50_ms = Math.max(row.p50_ms, Number(item?.p50_ms || 0));
    row.avg_ms = row.count > 0 ? Number((row._avg_weighted_sum / row.count).toFixed(2)) : 0;
    row.p95_ms = Math.max(row.p95_ms, displayLatencyValue(item?.p95_ms));
    row.p99_ms = Math.max(row.p99_ms, displayLatencyValue(item?.p99_ms));
    row.sent_bytes += Number(item?.sent_bytes || 0);
    row.received_bytes += Number(item?.received_bytes || 0);
    row.upload_mbps += Number(item?.upload_mbps || 0);
    row.download_mbps += Number(item?.download_mbps || 0);
    applyMergedBusinessLatency(row);
    target[name] = row;
  }
}
