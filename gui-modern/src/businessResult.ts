export type BusinessGroupRow = {
  key: string;
  name: string;
  count: number;
  success: number;
  fail: number;
  rps: number;
  p50Ms: number;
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
  p95Ms: number;
  p99Ms: number;
  uploadMbps: number;
  downloadMbps: number;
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
  p95Ms: number;
  p99Ms: number;
  uploadMbps: number;
  downloadMbps: number;
  maxConnections: number;
  error: string;
};

export function businessGroupRows(groups: Record<string, any> | undefined, prefix: string): BusinessGroupRow[] {
  return Object.entries(groups || {}).map(([name, item]) => ({
    key: `${prefix}-${name}`,
    name,
    count: Number(item?.count || 0),
    success: Number(item?.success || 0),
    fail: Number(item?.fail || 0),
    rps: Number(item?.rps || 0),
    p50Ms: Number(item?.p50_ms || 0),
    p95Ms: Number(item?.p95_ms || 0),
    p99Ms: Number(item?.p99_ms || 0),
    uploadMbps: Number(item?.upload_mbps || 0),
    downloadMbps: Number(item?.download_mbps || 0)
  })).sort((a, b) => b.count - a.count);
}

export function buildBusinessTrendPoint(summary: any, at = new Date().toISOString()): BusinessTrendPoint | null {
  if (!summary || typeof summary !== "object") return null;
  const interfaceRows = businessGroupRows(summary.business_interfaces, "interface");
  const maxP95 = interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p95Ms || 0)), 0);
  const maxP99 = interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p99Ms || 0)), 0);
  const capacity = summary.capacity || {};
  return {
    at,
    total: Number(summary.total_requests || 0),
    success: Number(summary.successful_count || 0),
    fail: Number(summary.failed_count || 0),
    rps: Number(summary.business_rps || 0),
    p95Ms: maxP95,
    p99Ms: maxP99,
    uploadMbps: Number(summary.business_upload_mbps || 0),
    downloadMbps: Number(summary.business_download_mbps || 0),
    maxConnections: Number(capacity.max_business_tcp_tls_connections || 0),
    newConnectionsPerSec: Number(capacity.new_business_connections_per_sec || 0)
  };
}

export function appendBusinessTrendPoint(existing: BusinessTrendPoint[], point: BusinessTrendPoint | null): BusinessTrendPoint[] {
  if (!point) return existing;
  const prev = existing[existing.length - 1];
  if (prev && prev.total === point.total && prev.success === point.success && prev.fail === point.fail && prev.rps === point.rps) {
    return existing;
  }
  return [...existing, point].slice(-2000);
}

export function businessAgentRows(jobs: Array<{ agentId: string; label: string; status: string; concurrency: number; summary?: any; error?: string }>): BusinessAgentRow[] {
  return jobs.map((job) => {
    const summary = job.summary || {};
    const interfaceRows = businessGroupRows(summary.business_interfaces, "interface");
    const total = Number(summary.total_requests || 0);
    const success = Number(summary.successful_count || 0);
    const fail = Number(summary.failed_count || 0);
    const capacity = summary.capacity || {};
    return {
      key: job.agentId || job.label,
      agentId: job.agentId,
      agent: job.label,
      status: job.status,
      concurrency: Number(job.concurrency || 0),
      total,
      success,
      fail,
      successRate: total > 0 ? success / total : 0,
      rps: Number(summary.business_rps || 0),
      p95Ms: interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p95Ms || 0)), 0),
      p99Ms: interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p99Ms || 0)), 0),
      uploadMbps: Number(summary.business_upload_mbps || 0),
      downloadMbps: Number(summary.business_download_mbps || 0),
      maxConnections: Number(capacity.max_business_tcp_tls_connections || 0),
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
  return {
    total: Number(summary?.total_requests || 0),
    success: Number(summary?.successful_count || 0),
    fail: Number(summary?.failed_count || 0),
    successRate: Number(summary?.success_rate || 0),
    rps: Number(summary?.business_rps || 0),
    uploadMbps: Number(summary?.business_upload_mbps || 0),
    downloadMbps: Number(summary?.business_download_mbps || 0),
    wgTxMbps: Number(summary?.wireguard_tx_mbps || 0),
    wgRxMbps: Number(summary?.wireguard_rx_mbps || 0),
    capacity: summary?.capacity || {},
    wgError: summary?.wireguard_stats_error || ""
  };
}

export function mergeBusinessSummaries(summaries: any[]): any {
  const valid = summaries.filter((item) => item && typeof item === "object");
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  const merged: any = {
    kind: "business",
    elapsed_sec: Math.max(...valid.map((item) => Number(item.elapsed_sec || 0))),
    total_requests: 0,
    successful_count: 0,
    failed_count: 0,
    business_rps: 0,
    business_upload_mbps: 0,
    business_download_mbps: 0,
    wireguard_tx_mbps: 0,
    wireguard_rx_mbps: 0,
    capacity: {
      max_virtual_users: 0,
      max_business_users: 0,
      max_business_tcp_tls_connections: 0,
      new_business_connections: 0,
      new_business_connections_per_sec: 0
    },
    business_scenarios: {},
    business_interfaces: {},
    error_counter: {},
    failure_samples: []
  };
  for (const summary of valid) {
    merged.total_requests += Number(summary.total_requests || 0);
    merged.successful_count += Number(summary.successful_count || 0);
    merged.failed_count += Number(summary.failed_count || 0);
    merged.business_rps += Number(summary.business_rps || 0);
    merged.business_upload_mbps += Number(summary.business_upload_mbps || 0);
    merged.business_download_mbps += Number(summary.business_download_mbps || 0);
    merged.wireguard_tx_mbps += Number(summary.wireguard_tx_mbps || 0);
    merged.wireguard_rx_mbps += Number(summary.wireguard_rx_mbps || 0);
    const cap = summary.capacity || {};
    merged.capacity.max_virtual_users += Number(cap.max_virtual_users || 0);
    merged.capacity.max_business_users += Number(cap.max_business_users || 0);
    merged.capacity.max_business_tcp_tls_connections += Number(cap.max_business_tcp_tls_connections || 0);
    merged.capacity.new_business_connections += Number(cap.new_business_connections || 0);
    mergeBusinessGroups(merged.business_scenarios, summary.business_scenarios || {});
    mergeBusinessGroups(merged.business_interfaces, summary.business_interfaces || {});
    for (const [key, count] of Object.entries(summary.error_counter || {})) {
      merged.error_counter[key] = (merged.error_counter[key] || 0) + Number(count || 0);
    }
    merged.failure_samples.push(...(summary.failure_samples || []));
  }
  if (merged.total_requests > 0) {
    merged.success_rate = merged.successful_count / merged.total_requests;
  }
  if (merged.elapsed_sec > 0) {
    merged.capacity.new_business_connections_per_sec = merged.capacity.new_business_connections / merged.elapsed_sec;
  }
  merged.failure_samples = merged.failure_samples.slice(0, 100);
  return merged;
}

function mergeBusinessGroups(target: Record<string, any>, source: Record<string, any>) {
  for (const [name, item] of Object.entries(source || {})) {
    const row = target[name] || {
      count: 0,
      success: 0,
      fail: 0,
      rps: 0,
      p50_ms: 0,
      p95_ms: 0,
      p99_ms: 0,
      sent_bytes: 0,
      received_bytes: 0,
      upload_mbps: 0,
      download_mbps: 0
    };
    row.count += Number(item?.count || 0);
    row.success += Number(item?.success || 0);
    row.fail += Number(item?.fail || 0);
    row.rps += Number(item?.rps || 0);
    row.p50_ms = Math.max(row.p50_ms, Number(item?.p50_ms || 0));
    row.p95_ms = Math.max(row.p95_ms, Number(item?.p95_ms || 0));
    row.p99_ms = Math.max(row.p99_ms, Number(item?.p99_ms || 0));
    row.sent_bytes += Number(item?.sent_bytes || 0);
    row.received_bytes += Number(item?.received_bytes || 0);
    row.upload_mbps += Number(item?.upload_mbps || 0);
    row.download_mbps += Number(item?.download_mbps || 0);
    target[name] = row;
  }
}
