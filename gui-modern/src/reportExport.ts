import type { BusinessAgentRow, BusinessFailureRow, BusinessGroupRow, BusinessTrendPoint } from "./businessResult";
import type { LayeredResultRow } from "./resultGrouper";
import type { TunnelSummary } from "./tunnelResult";
import { aiReportSections } from "./analysisReport";
import type { MonitoringScreenshot } from "./monitoringCapture";

export type FailureDetail = { label: string; errorType: string; errorMsg: string; count: number };

export type ReportScope = "specialty" | "composite";
export type ReportDomain = "control" | "business" | "wireguard" | "tunnel" | "realBusiness" | "composite";

import { acceptanceRate, acceptanceStateLabel, type AcceptanceVerdictRecord } from "./acceptanceReport";

export type ReportMeta = {
  // acceptance 是验收页落定的目标对照结论（目标/实测/达标与否），
  // 与专项报告的容量结论是两层：这一层回答“验收目标达成了吗”。
  acceptance?: AcceptanceVerdictRecord[];
  jobId?: string;
  status?: string;
  source?: string;
  generatedAt?: string;
  mode?: string;
  host?: string;
  port?: number;
  durationSec?: number;
  concurrency?: number;
  scenarioNames?: string[];
  agents?: string[];
  environment?: unknown;
  composite?: unknown;
  wireguardClientSim?: unknown;
  readiness?: unknown;
  realBusinessPlan?: unknown;
  realBusinessAttribution?: unknown;
  metricMappings?: ReportMetricMappingRow[];
  // runtimeLimitations is what the Agent reported about its own runtime; those
  // limits decide how the numbers in this report may be read.
  runtimeLimitations?: string[];
  // Caveats are the measurement limits that actually applied to this run. They
  // are collected from the run's own data instead of being hardcoded, so a
  // report cannot claim a limit that did not happen, or hide one that did.
  caveats?: string[];
  realBusinessCapacity?: unknown;
  realBusinessAcceptance?: unknown;
  assessment?: unknown;
  realBusinessAgents?: unknown;
  realBusinessReadyDiagnostics?: unknown;
  realBusinessScenarioMetrics?: unknown;
  metricScope?: string;
  summary?: unknown;
  monitoring?: unknown;
  monitoringScreenshots?: MonitoringScreenshot[];
  aiAnalysis?: unknown;
  scope?: ReportScope;
  domain?: ReportDomain;
  domainLabel?: string;
};

export type ReportMetricMappingRow = {
  key?: string;
  layer: string;
  metric: string;
  value: string;
  unit?: string;
  sourceType: string;
  source: string;
  formula?: string;
  interpretation: string;
  limitation?: string;
};

export type TunnelReportRow = TunnelSummary & {
  sampledAt?: string;
  status?: string;
  final?: boolean;
  jobId?: string;
};

export type BusinessReportData = {
  summary?: any;
  scenarios?: BusinessGroupRow[];
  interfaces?: BusinessGroupRow[];
  failures?: BusinessFailureRow[];
  agents?: BusinessAgentRow[];
  trend?: BusinessTrendPoint[];
};

export type ControlTrendReportPoint = {
  at: string;
  samples: number;
  success: number;
  fail: number;
  tps: number;
  avgMs: number;
  p95: number;
  p99: number;
  concurrency?: number;
  // Carried through so an exported percentile cannot silently become a concrete
  // number that the UI is careful enough to mark as "insufficient samples".
  latencyPercentilesHidden?: boolean;
};

export type WireGuardClientReportRow = {
  agent: string;
  index: number;
  namespace: string;
  interface: string;
  username?: string;
  address?: string;
  endpoint?: string;
  namespaceExists?: boolean;
  interfaceExists?: boolean;
  addressConfigured?: boolean;
  routesConfigured?: number;
  peerConfigured?: boolean;
  latestHandshakeAgeSec?: number;
  transferRxBytes?: number;
  transferTxBytes?: number;
  ready?: boolean;
  warnings?: string[];
  error?: string;
};

export type WireGuardClientAuditReportRow = {
  agent: string;
  clientIndex: number;
  namespace: string;
  user: string;
  targetType: string;
  url: string;
  expected: string;
  status: string;
  httpStatus?: number;
  latencyMs: number;
  passed: boolean;
  error?: string;
};

export type WireGuardClientAuditIssueRow = WireGuardClientAuditReportRow & {
  key: string;
  occurrences: number;
  affectedClients: number;
  affectedNamespaces: string[];
  affectedUsers: string[];
  affectedAgents: string[];
};

function auditBoolean(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value !== "string") return false;
  return ["true", "1", "yes"].includes(value.trim().toLowerCase());
}

export function normalizeWireGuardClientAuditRecord(record: any, agent: string): WireGuardClientAuditReportRow {
  const interfaceName = String(record?.interface || record?.interface_name || "");
  const targetType = String(record?.target_type || record?.targetType || "").toLowerCase() === "blocked"
    || interfaceName.includes("阻断")
    ? "blocked"
    : "allowed";
  const httpStatusValue = record?.http_status ?? record?.status_code ?? record?.httpStatus;
  const httpStatus = Number(httpStatusValue);
  const hasHttpStatus = Number.isFinite(httpStatus) && httpStatus > 0;
  const error = String(record?.error ?? record?.error_msg ?? "");

  const explicitPassed = record?.passed ?? record?.success;
  const passedByStatus = !error && hasHttpStatus && (targetType === "blocked"
    ? [401, 403, 404, 502, 503, 504].includes(httpStatus)
    : httpStatus >= 200 && httpStatus < 400);

  return {
    agent,
    clientIndex: Number(record?.client_index ?? record?.clientIndex ?? 0),
    namespace: String(record?.namespace || ""),
    user: String(record?.user || ""),
    targetType,
    url: String(record?.url ?? record?.target ?? ""),
    expected: String(record?.expected ?? record?.audit_expected ?? (targetType === "blocked"
      ? "应阻断（401/403/404/502/503/504）"
      : "应放行（200/204/301/302）")),
    status: String(record?.status || (hasHttpStatus ? `HTTP ${httpStatus}` : error ? "请求失败" : "-")),
    httpStatus: hasHttpStatus ? httpStatus : undefined,
    latencyMs: Number(record?.latency_ms ?? record?.latencyMs ?? 0),
    // Old agents emitted success/status_code/error_msg. Read both shapes so a
    // completed task is not retroactively marked non-compliant after UI update.
    passed: auditBoolean(explicitPassed) || passedByStatus,
    error
  };
}

export function buildWireGuardAuditIssueRows(rows: WireGuardClientAuditReportRow[]): WireGuardClientAuditIssueRow[] {
  const groups = new Map<string, {
    row: WireGuardClientAuditReportRow;
    occurrences: number;
    clients: Set<string>;
    namespaces: Set<string>;
    users: Set<string>;
    agents: Set<string>;
  }>();

  for (const row of rows) {
    if (row.passed && !row.error) continue;
    const key = [row.targetType, row.url, row.expected, row.status, row.httpStatus ?? "", row.error || ""].join("\u0000");
    const group = groups.get(key) || {
      row: { ...row },
      occurrences: 0,
      clients: new Set<string>(),
      namespaces: new Set<string>(),
      users: new Set<string>(),
      agents: new Set<string>()
    };
    group.occurrences += 1;
    group.row.latencyMs = Math.max(group.row.latencyMs, row.latencyMs);
    group.clients.add(`${row.agent}\u0000${row.namespace}\u0000${row.clientIndex}`);
    if (row.namespace) group.namespaces.add(row.namespace);
    if (row.user) group.users.add(row.user);
    if (row.agent) group.agents.add(row.agent);
    groups.set(key, group);
  }

  return [...groups.entries()]
    .map(([key, group]) => ({
      ...group.row,
      key,
      occurrences: group.occurrences,
      affectedClients: group.clients.size,
      affectedNamespaces: [...group.namespaces].sort(),
      affectedUsers: [...group.users].sort(),
      affectedAgents: [...group.agents].sort()
    }))
    .sort((left, right) => right.occurrences - left.occurrences || left.url.localeCompare(right.url));
}

export type WireGuardClientsReportData = {
  jobs?: any[];
  clients?: WireGuardClientReportRow[];
  auditRecords?: WireGuardClientAuditReportRow[];
};

export function scopeReportInput(input: {
  rows: LayeredResultRow[];
  failures: FailureDetail[];
  meta: ReportMeta;
  tunnels: TunnelReportRow[];
  business: BusinessReportData;
  wireguard: WireGuardClientsReportData;
  controlTrend: ControlTrendReportPoint[];
}) {
  const meta = { ...input.meta };
  if (meta.jobId) meta.acceptance = (meta.acceptance || []).filter((verdict) => verdict.testRunId === meta.jobId);
  const snapshot = meta.monitoring as { test_run_id?: string } | undefined;
  if (snapshot?.test_run_id && snapshot.test_run_id !== meta.jobId) {
    meta.monitoring = undefined;
    meta.monitoringScreenshots = [];
  }
  meta.monitoringScreenshots = (meta.monitoringScreenshots || []).filter((image) => image.testRunId === meta.jobId);
  if (meta.scope !== "specialty" || !meta.domain || meta.domain === "composite") return { ...input, meta };
  const control = meta.domain === "control";
  const business = ["business", "wireguard", "realBusiness"].includes(meta.domain);
  const wireguard = ["wireguard", "realBusiness"].includes(meta.domain);
  const tunnel = meta.domain === "tunnel";
  if (meta.domain !== "realBusiness") {
    for (const key of ["composite", "realBusinessPlan", "realBusinessAttribution", "realBusinessCapacity", "realBusinessAcceptance", "realBusinessAgents", "realBusinessReadyDiagnostics", "realBusinessScenarioMetrics"] as const) {
      delete meta[key];
    }
  }
  if (!control && meta.domain !== "realBusiness") meta.summary = undefined;
  if (!wireguard) meta.wireguardClientSim = undefined;
  meta.metricMappings = metricMappingRows(meta);
  return {
    rows: control ? input.rows : [],
    failures: control ? input.failures : [],
    tunnels: tunnel ? input.tunnels : [],
    business: business ? input.business : {},
    wireguard: wireguard ? input.wireguard : {},
    controlTrend: control ? input.controlTrend : [],
    meta
  };
}

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function htmlCell(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fixed(value: unknown, digits = 2): string {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
}

function controlLatencyText(row: { fail?: number; latencyPercentilesHidden?: boolean } | undefined, value: unknown): string {
  if (!row) return "-";
  if (row.latencyPercentilesHidden) return "成功样本不足";
  const n = Number(value || 0);
  return Number.isFinite(n) && n > 0 ? fixed(n) : "-";
}

// 分位数在成功样本 <20（或超时哨兵）时被置 0 表示“已隐藏”，页面渲染为 “-”；
// 报告里必须同口径，否则 0.00 会被读成“延迟极好”。
function pctText(value: unknown): string | number {
  return Number(value) > 0 ? Number(value) : "-";
}

function pctCsv(value: unknown): string | number {
  return Number(value) > 0 ? Number(value) : "";
}

function controlResultCells(row: LayeredResultRow): Array<string | number> {
  return [
    row.level,
    row.scenarioName || "-",
    row.label,
    row.samples,
    row.success,
    row.fail,
    `${row.errorRate}%`,
    row.tps,
    row.avgMs,
    controlLatencyText(row, row.p95),
    controlLatencyText(row, row.p99)
  ];
}

function summaryValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (Array.isArray(value)) return `${value.length}项`;
  if (typeof value === "object") return "已配置";
  return String(value);
}

function configSummary(value: unknown, fields: Array<[string, string]>): string {
  const record = objectValue(value);
  if (!Object.keys(record).length) return "-";
  const parts = fields.flatMap(([key, label]) => {
    const summary = summaryValue(record[key]);
    return summary ? [`${label} ${summary}`] : [];
  });
  return parts.length ? parts.join(" · ") : `已配置 ${Object.keys(record).length} 项`;
}

function collectionSummary(value: unknown, label: string): string {
  if (Array.isArray(value)) return `${label} ${value.length} 项`;
  return configSummary(value, []);
}

function readinessSummary(value: unknown): string {
  const rows = arrayRows(value);
  if (!rows.length) return "-";
  const counts = rows.reduce((result, row) => {
    const level = String(row.level || "other");
    result[level] = (result[level] || 0) + 1;
    return result;
  }, {} as Record<string, number>);
  const important = rows
    .filter((row) => row.level === "block" || row.level === "warn")
    .slice(0, 2)
    .map((row) => row.item || row.detail)
    .filter(Boolean)
    .join("；");
  const summary = `检查 ${rows.length} 项 · 正常 ${counts.ok || 0} · 告警 ${counts.warn || 0} · 阻断 ${counts.block || 0}`;
  return important ? `${summary} · ${important}` : summary;
}

/**
 * meta.monitoring 可能是完整的 MonitoringSnapshot（带 series，可达数百 KB），
 * 也可能是历史记录里的精简摘要（无 series）。测试信息表只放摘要，
 * 完整曲线由 resourceCharts / monitoringEvidence 和资源明细章节呈现。
 */
function monitoringSummaryText(monitoring: unknown): string {
  const snapshot = monitoring as {
    source?: string;
    state?: string;
    coverage?: { expected?: number; reporting?: number };
    last_sample_at?: string;
    lastSampleAt?: string;
    series?: Array<{ points?: unknown[] }>;
    gaps?: unknown[];
    alerts?: unknown[];
  } | undefined;
  if (!snapshot || typeof snapshot !== "object") return "-";
  const series = snapshot.series || [];
  const parts = [
    `采集源 ${snapshot.source || "-"}`,
    `状态 ${snapshot.state || "-"}`,
    `覆盖 ${snapshot.coverage?.reporting ?? 0}/${snapshot.coverage?.expected ?? 0}`
  ];
  if (series.length) {
    const points = series.reduce((sum, item) => sum + (item.points?.length || 0), 0);
    parts.push(`指标序列 ${series.length}`, `采样点 ${points}`);
  } else {
    parts.push("指标序列 0（本次导出未包含资源曲线）");
  }
  parts.push(`缺口 ${snapshot.gaps?.length ?? 0}`, `告警 ${snapshot.alerts?.length ?? 0}`);
  const lastSample = snapshot.last_sample_at || snapshot.lastSampleAt;
  if (lastSample) parts.push(`最后采样 ${lastSample}`);
  return parts.join(" · ");
}

/** 区分"没有采到值"和"采到了 0"，避免把空 series 渲染成 0.00。 */
function statValue(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "-" : Number(value).toFixed(digits);
}

type MonitoringSeriesStat = {
  node: string;
  metric: string;
  unit: string;
  source: string;
  count: number;
  latest: number | null;
  min: number | null;
  max: number | null;
  average: number | null;
};

function monitoringSeriesStats(monitoring: unknown): MonitoringSeriesStat[] {
  const snapshot = monitoring as { source?: string; series?: Array<{ node_id?: string; metric?: string; unit?: string; points?: Array<{ value: number | null }> }> } | undefined;
  // The snapshot records which collector produced the series. Without it a
  // reader cannot tell that "average cpu_softirq_pct" may mix the Prometheus
  // definition (max across cores) with the categraf one (cpu-total average).
  const source = String(snapshot?.source || "").trim() || "-";
  return (snapshot?.series || []).map((item) => {
    const values = (item.points || []).map((point) => point.value).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return {
      node: item.node_id || "-",
      metric: item.metric || "-",
      unit: item.unit || "-",
      source,
      count: values.length,
      latest: values.length ? values[values.length - 1] : null,
      min: values.length ? Math.min(...values) : null,
      max: values.length ? Math.max(...values) : null,
      average: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
    };
  });
}

function formatMonitoringValue(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  switch (unit) {
    case "percent":
      return `${fixed(value)}%`;
    case "bytes":
      return scaledUnit(value, "bytes", "");
    case "bps":
      return scaledUnit(value, "bps", "");
    case "count":
      return fixed(value);
    case "ms":
      return `${fixed(value)} ms`;
    default:
      return `${fixed(value)}${unit && unit !== "-" ? ` ${unit}` : ""}`;
  }
}

function monitoringSamples(monitoring: unknown): Array<{ at: string; node: string; metric: string; unit: string; value: number | null }> {
  const snapshot = monitoring as { series?: Array<{ node_id?: string; metric?: string; unit?: string; points?: Array<{ at: string; value: number | null }> }> } | undefined;
  return (snapshot?.series || [])
    .flatMap((item) => (item.points || []).map((point) => ({
      at: point.at,
      node: item.node_id || "-",
      metric: item.metric || "-",
      unit: item.unit || "-",
      value: point.value
    })))
    .sort((a, b) => a.at.localeCompare(b.at) || a.metric.localeCompare(b.metric));
}

function metaRows(meta: ReportMeta): Array<[string, unknown]> {
  const specialtyOnly = meta.scope === "specialty" && meta.domain !== "composite";
  const rows: Array<[string, unknown]> = [
    ["报告类型", meta.scope === "composite" ? "综合性能评估" : `${meta.domainLabel || "专项"}性能报告`],
    ["报告范围", meta.scope === "composite" ? "全部专项汇总" : "当前专项"],
    ["生成时间", meta.generatedAt || new Date().toLocaleString()],
    ["任务ID", meta.jobId || "-"],
    ["状态", meta.status || "-"],
    ["结果来源", meta.source || "-"],
    ["执行模式", meta.mode || "-"],
    ["目标服务", meta.host ? `${meta.host}:${meta.port || ""}` : "-"],
    ["时长(s)", meta.durationSec ?? "-"],
    ["并发数", meta.concurrency ?? "-"],
    ["执行场景", meta.scenarioNames?.join(", ") || "-"],
    ["执行节点", meta.agents?.join(", ") || "-"],
    ["指标口径", meta.metricScope || "-"],
    ["测试环境", configSummary(meta.environment, [
      ["name", "环境"],
      ["controllerHost", "控制器"],
      ["controllerPort", "端口"],
      ["businessBaseUrl", "业务地址"],
      ["csvPath", "CSV"],
      ["remoteEnabled", "远程执行"]
    ])],
    ["执行前检查", readinessSummary(meta.readiness)],
    ["资源监控", monitoringSummaryText(meta.monitoring)]
  ];
  if (!specialtyOnly || meta.domain === "wireguard" || meta.domain === "realBusiness") {
    rows.splice(rows.length - 2, 0, ["WireGuard 客户端模拟", configSummary(meta.wireguardClientSim, [
      ["enabled", "启用"],
      ["mode", "模式"],
      ["executionClientCount", "执行客户端"],
      ["clientCount", "配置客户端"],
      ["businessExecutionMode", "业务模式"],
      ["businessClientParallelism", "业务并行"],
      ["businessDurationSec", "业务时长(s)"],
      ["selectedAgentIds", "Agent"]
    ])]);
  }
  if (!specialtyOnly || meta.domain === "realBusiness") {
    rows.splice(rows.length - 2, 0,
      ["综合业务场景", configSummary(meta.composite, [["name", "场景"], ["scenarioCount", "场景数"], ["interfaceCount", "接口数"]])],
      ["真实业务执行计划", configSummary(meta.realBusinessPlan, [["mode", "模式"], ["peakConcurrency", "峰值并发"], ["durationSec", "时长(s)"], ["agentCount", "Agent"]])],
      ["真实业务瓶颈归因", configSummary(meta.realBusinessAttribution, [["mode", "模式"], ["primaryDomain", "主要域"], ["confidence", "置信度"]])],
      ["真实业务容量结论", collectionSummary(meta.realBusinessCapacity, "容量指标")],
      ["真实业务验收结论", configSummary(meta.realBusinessAcceptance, [["title", "结论"], ["recommendedCapacity", "推荐容量"], ["peakConcurrency", "峰值并发"], ["maxReadyUsers", "最大Ready"]])],
      ["真实业务Agent贡献", collectionSummary(meta.realBusinessAgents, "Agent")]
    );
  }
  return rows;
}

const specialtyMetricKeys: Record<Exclude<ReportDomain, "composite" | "realBusiness">, ReadonlySet<string>> = {
  control: new Set(["planned-concurrency", "max-active-users", "control-latency", "failed-users"]),
  business: new Set([
    "planned-concurrency",
    "max-active-users",
    "new-connections",
    "new-connections-per-sec",
    "max-business-connections",
    "business-latency",
    "business-rps",
    "failed-users"
  ]),
  wireguard: new Set(["planned-concurrency", "max-active-users", "max-online-users", "tunnel-ready", "failed-users"]),
  tunnel: new Set(["encrypted-throughput"])
};

function metricMappingRows(meta: ReportMeta): ReportMetricMappingRow[] {
  const rows = Array.isArray(meta.metricMappings) ? meta.metricMappings : [];
  if (meta.scope !== "specialty" || !meta.domain || meta.domain === "composite" || meta.domain === "realBusiness") return rows;
  const allowedKeys = specialtyMetricKeys[meta.domain];
  return rows.filter((row) => allowedKeys.has(row.key || ""));
}

function arrayRows(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function objectValue(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

function stabilityGroupRows(meta: ReportMeta): Array<Record<string, any>> {
  return arrayRows(objectValue(meta.summary).groups).filter((item) => item && typeof item === "object");
}

function stabilityGroupTableRow(group: Record<string, any>): string[] {
  const business = objectValue(group.business);
  const total = Number(business.total_requests || 0);
  const successRate = total ? Number(business.successful_count || 0) / total * 100 : 0;
  return [
    String(group.name || group.id || "-"),
    String(group.desired_users ?? 0),
    String(group.online_peak ?? 0),
    String(group.scenario_success ?? 0),
    String(group.failed_users ?? 0),
    fixed(successRate),
    fixed(business.business_rps),
    business.p95_ms ? fixed(business.p95_ms) : "-",
    String(group.mode || "-")
  ];
}

// buildReportCaveats lists the measurement limits that actually applied to this
// run. Each entry is derived from the run's own evidence, so it neither claims a
// limit that did not happen nor hides one that did. The acceptance rules in
// AGENTS.md forbid deriving numbers from planned values; several of these limits
// are what would silently break that rule if the report did not say so.
export function buildReportCaveats(meta: ReportMeta, tunnels: TunnelReportRow[] = []): string[] {
  const caveats: string[] = [];

  const limitations = collectStrings(meta, "runtimeLimitations");
  for (const item of limitations) {
    caveats.push(`执行端运行时限制：${item}`);
  }

  const peakBasis = stringField(meta, "connectionPeakBasis");
  const rateBasis = stringField(meta, "connectionRateBasis");
  const capacityMode = stringField(meta, "connectionMode");
  if (capacityMode && capacityMode !== "hold_open" && peakBasis) {
    caveats.push("并发连接口径：本次为请求期并发口径，峰值不等于 hold_open 持续维持的连接数，不能用于并发容量验收。");
  }
  if (!peakBasis && capacityMode) {
    caveats.push("并发连接口径：未提供 connection_peak_basis，报告中的连接峰值为观测值，不作为 hold_open 交叠窗口口径的验收证据。");
  }
  if (rateBasis) {
    caveats.push(`新建连接速率口径：${rateBasis}；统计对象为完成 TCP connect 的秒桶，TLS 握手失败仍计入该秒。`);
  } else if (capacityMode) {
    caveats.push("新建连接速率口径：未提供 connection_rate_basis，报告中的速率不作为一秒桶稳态速率的验收证据。");
  }

  if (tunnels.length > 1) {
    caveats.push("隧道吞吐口径：报告表格为单任务最高接收吞吐，多任务合计吞吐以「目标验收」页的求和口径为准，两者不可直接比较。");
  }

  if (meta.wireguardClientSim) {
    caveats.push("WireGuard ready 口径：ready 表示 namespace/接口/地址/路由/peer 配置就绪，不包含握手成功校验；需要连通性结论请另看握手与探测证据。");
  }

  const snapshotSource = String((meta.monitoring as { source?: unknown } | undefined)?.source ?? "").toLowerCase();
  if (snapshotSource === "mixed") {
    caveats.push("资源采集源为混合模式：同名指标可能来自 Prometheus 与 categraf，两者定义不同（如 softirq 为核间最大值对 cpu-total 平均值、可用内存为 MemAvailable 对 MemFree），平均值仅供趋势参考。");
  }

  return caveats;
}

function collectStrings(meta: ReportMeta, key: string): string[] {
  const value = (meta as unknown as Record<string, unknown>)[key];
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string" && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function stringField(meta: ReportMeta, key: string): string {
  const value = collectStrings(meta, key)[0] || "";
  return value;
}

function capacityConclusion(rows: LayeredResultRow[], tunnels: TunnelReportRow[], business: BusinessReportData = {}, wireguard: WireGuardClientsReportData = {}, meta: ReportMeta = {}): string[] {
  const realBusinessCapacityRows = arrayRows(meta.realBusinessCapacity);
  if ((meta.scope !== "specialty" || meta.domain === "realBusiness") && realBusinessCapacityRows.length) {
    const lines = realBusinessCapacityRows.map((row) => `${row.name || "容量指标"}：${row.value || "-"}（${row.status || "-"}），${row.detail || "-"}`);
    lines.push("口径说明：真实业务容量结论优先来自 metric_model.capacity_model；累计旅程数只用于吞吐和完成量，不用于推导在线用户数。");
    return lines;
  }
  const overall = rows.find((row) => row.level === "overall") || rows[0];
  const summary = business.summary || {};
  const cap = summary.capacity || {};
  const tunnelRx = tunnels.length ? Math.max(...tunnels.map((row) => Number(row.receivedMbps || 0))) : 0;
  const wgClients = wireguard.clients || [];
  const wgReady = wgClients.filter((row) => row.ready).length;
  const wgTotal = wgClients.length || wireguard.jobs?.length || 0;
  const hasBusinessEvidence = Object.keys(summary).length > 0 || Boolean(business.scenarios?.length || business.interfaces?.length || business.failures?.length);
  if (meta.scope === "specialty") {
    switch (meta.domain) {
      case "control":
        return [
          overall ? `控制器专项：样本 ${overall.samples ?? 0}，成功 ${overall.success ?? 0}，失败 ${overall.fail ?? 0}，TPS ${overall.tps ?? 0}，平均 ${overall.avgMs ?? 0}ms，P95 ${controlLatencyText(overall, overall.p95)}。` : "控制器专项：未执行，暂无控制层结果。",
          "控制器趋势：结合 TPS、平均响应时间和 P95/P99 随时间变化观察容量拐点。",
          "解释边界：本报告只评价控制面接口和场景执行能力，不代表业务访问链路或 WireGuard 通道吞吐。"
        ];
      case "business":
        return [
          hasBusinessEvidence ? `业务访问专项：请求 ${summary.total_requests ?? 0}，成功率 ${fixed(Number(summary.success_rate || 0) * 100)}%，业务RPS ${fixed(summary.business_rps)}，下载 ${fixed(summary.business_download_mbps)} Mbps，上传 ${fixed(summary.business_upload_mbps)} Mbps。` : "业务访问专项：未执行，暂无业务层请求结果。",
    hasBusinessEvidence ? `业务连接能力：最大业务并发用户 ${cap.max_business_users ?? "-"}，最大 TCP/TLS 连接 ${cap.max_business_tcp_tls_connections ?? "-"}，每秒新建业务连接 ${fixed(cap.new_business_connections_per_sec)}。` : "业务连接能力：未执行，暂无连接指标。",
    ...(hasBusinessEvidence && (cap.connection_rate_basis || cap.connection_peak_basis)
      ? [`连接口径：模式 ${cap.connection_mode || "-"}${cap.connection_peak_basis ? `，峰值口径 ${cap.connection_peak_basis}` : ""}${cap.connection_rate_basis ? `，速率口径 ${cap.connection_rate_basis}` : ""}；并发峰值按交叠保持窗口扫掠，CPS 按稳态一秒桶判定，启动峰值不计入达标。`]
      : []),
          ...(hasBusinessEvidence && (cap.connection_rate_basis || cap.connection_peak_basis)
            ? [`连接口径：模式 ${cap.connection_mode || "-"}${cap.connection_peak_basis ? `，峰值口径 ${cap.connection_peak_basis}` : ""}${cap.connection_rate_basis ? `，速率口径 ${cap.connection_rate_basis}` : ""}；并发峰值按交叠保持窗口扫掠，CPS 按稳态一秒桶判定，启动峰值不计入达标。`]
            : []),
          "解释边界：业务层指标代表授权应用访问链路的端到端容量，不单独等同于 SDP 产品总容量。"
        ];
      case "wireguard":
        return [
          wgTotal > 0 ? `客户端专项：Ready ${wgReady}/${wgTotal}，用于验收 namespace、接口、隧道地址、路由、peer 和握手状态。` : "客户端专项：未执行，暂无客户端池结果。",
          wgTotal > 0 ? `客户端证据：健康验收 ${wgClients.length} 条，客户端池任务 ${wireguard.jobs?.length || 0} 个。` : "客户端证据：未执行。",
          ...(Number(summary.total_requests || 0) > 0 ? [
            `客户端业务验证：请求 ${summary.total_requests}，成功率 ${fixed(Number(summary.success_rate || 0) * 100)}%，业务RPS ${fixed(summary.business_rps)}，平均 ${fixed(summary.avg_response_ms)}ms。`,
            "解释边界：本报告同时评价客户端池健康状态和本轮客户端业务验证结果；业务请求样本不代表业务服务容量上限。"
          ] : ["解释边界：本报告评价多客户端池的创建和健康状态，不代表业务访问接口容量。"])
        ];
      case "tunnel":
        return [
          tunnels.length ? `网络链路专项：采样 ${tunnels.length} 条，最高发送吞吐 ${fixed(Math.max(0, ...tunnels.map((row) => Number(row.sentMbps || 0))))} Mbps，最高接收吞吐 ${fixed(tunnelRx)} Mbps。` : "网络链路专项：未执行，暂无网络链路采样。",
          "网络质量指标：结合丢包率、Jitter、Retransmits 和 iperf3 原始结果判断链路稳定性。",
          "解释边界：本报告评价 WireGuard 通道链路能力，不代表控制面接口或业务接口容量。"
        ];
      case "realBusiness": {
        const acceptance = objectValue(meta.realBusinessAcceptance);
        const lines = [
          `真实业务场景：业务请求 ${summary.total_requests ?? 0}，成功率 ${fixed(Number(summary.success_rate || 0) * 100)}%，业务RPS ${fixed(summary.business_rps)}。`,
          `在线客户端证据：Ready ${wgReady}/${wgTotal}，用于解释登录、业务访问和退出链路的完成情况。`,
          `验收结论：${acceptance.title || "暂无统一验收结论"}。`,
          "解释边界：真实业务场景用于组合解释在线用户、Ready 和业务访问能力；控制器、客户端和网络链路专项仍应单独查看。"
        ];
        const groups = stabilityGroupRows(meta);
        if (groups.length) {
          lines.splice(2, 0,
            `行为组结果：${groups.map((group) => {
              const row = stabilityGroupTableRow(group);
              return `${row[0]}计划${row[1]}人/在线峰值${row[2]}/失败${row[4]}/业务RPS${row[6]}`;
            }).join("；")}。`
          );
        }
        return lines;
      }
    }
  }
  const out = [
    overall ? `控制层容量：样本 ${overall.samples ?? 0}，成功 ${overall.success ?? 0}，失败 ${overall.fail ?? 0}，TPS ${overall.tps ?? 0}，平均 ${overall.avgMs ?? 0}ms，P95 ${controlLatencyText(overall, overall.p95)}。` : "控制层容量：未执行，暂无控制层结果。",
    hasBusinessEvidence ? `业务访问链路：请求 ${summary.total_requests ?? 0}，成功率 ${fixed(Number(summary.success_rate || 0) * 100)}%，业务RPS ${fixed(summary.business_rps)}，下载 ${fixed(summary.business_download_mbps)} Mbps，上传 ${fixed(summary.business_upload_mbps)} Mbps。` : "业务访问链路：未执行，暂无业务层请求结果。",
    hasBusinessEvidence ? `业务连接能力：最大业务并发用户 ${cap.max_business_users ?? "-"}，最大 TCP/TLS 连接 ${cap.max_business_tcp_tls_connections ?? "-"}，每秒新建业务连接 ${fixed(cap.new_business_connections_per_sec)}。` : "业务连接能力：未执行，暂无连接指标。",
    wgTotal > 0 ? `WireGuard 客户端池：Ready ${wgReady}/${wgTotal}，用于证明多 namespace 客户端池是否真实可用。` : "WireGuard 客户端池：未执行，暂无客户端池结果。",
    tunnels.length ? `隧道链路能力：本报告采样到的最高接收吞吐 ${fixed(tunnelRx)} Mbps。` : "隧道链路能力：未执行，暂无网络链路采样。"
  ];
  out.push("解释边界：业务层指标代表授权应用访问链路的端到端容量；若要证明 SDP 网关自身容量，需要结合网关 CPU、内存、连接数、WireGuard peer 数、加解密吞吐和转发吞吐。");
  return out;
}

function controlDiagnostics(rows: LayeredResultRow[], failures: FailureDetail[]): string[] {
  const overall = rows.find((row) => row.level === "overall") || rows[0];
  if (!overall) return ["当前报告没有控制层结果，无法生成控制层诊断建议。"];
  const out: string[] = [];
  const samples = Number(overall.samples || 0);
  const fail = Number(overall.fail || 0);
  const errorRate = samples > 0 ? (fail / samples) * 100 : 0;
  if (errorRate > 5) out.push(`控制层错误率 ${fixed(errorRate)}%，超过 5%，建议先处理主要失败接口后再扩大并发。`);
  if (!overall.latencyPercentilesHidden && fail <= 0 && Number(overall.p95 || 0) > 3000) out.push(`控制层 P95 ${overall.p95}ms，超过 3s，建议使用阶梯加压定位劣化并发点。`);
  const unmatched = rows.find((row) => /未匹配场景|unmatched/i.test(`${row.label || ""} ${row.scenarioName || ""}`) && Number(row.fail || 0) > 0);
  if (unmatched) {
    out.push(`检测到未匹配场景失败 ${unmatched.fail}/${unmatched.samples}（异常率 ${fixed(Number(unmatched.fail || 0) / Math.max(1, Number(unmatched.samples || 0)) * 100)}%）：需核对控件场景步骤与报告归因映射，不能将本结果判为“未发现明显异常”。`);
  }
  const failedRows = rows.filter((row) => Number(row.fail || 0) > 0);
  if (!failures.length && failedRows.length) {
    const detailFailCount = Math.max(0, ...failedRows.map((row) => Number(row.fail || 0)));
    out.push(`明细中最多有 ${detailFailCount} 条失败（按单行峰值口径，避免父子/场景汇总行重复计数），但报告未收到错误类型/错误消息明细；请补充失败样本后再做最终结论。`);
  }
  if (failures.some((item) => /token|preTicket|session/i.test(`${item.errorType} ${item.errorMsg}`))) out.push("失败中包含 token/preTicket/session 相关信息，建议检查登录链路变量提取和步骤绑定。");
  if (failures.some((item) => /timeout|deadline|connection|http/i.test(`${item.errorType} ${item.errorMsg}`))) out.push("失败中包含 timeout/connection/http 类信息，建议同步检查 Agent 资源、控制器负载和网络链路。");
  if (!out.length) out.push("控制层未发现明显异常，可继续提高并发、延长稳态时间或切换阶梯加压模型。");
  return out;
}

function controlErrorRanking(failures: FailureDetail[]): Array<{ kind: string; name: string; count: number }> {
  const add = (map: Map<string, number>, key: string, count: number) => map.set(key || "-", (map.get(key || "-") || 0) + Number(count || 0));
  const byType = new Map<string, number>();
  const byMsg = new Map<string, number>();
  failures.forEach((item) => {
    add(byType, item.errorType, item.count);
    add(byMsg, item.errorMsg, item.count);
  });
  const top = (kind: string, map: Map<string, number>) => [...map.entries()]
    .map(([name, count]) => ({ kind, name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
  return [...top("错误类型", byType), ...top("错误信息", byMsg)];
}

function businessDiagnostics(business: BusinessReportData = {}): string[] {
  const summary = business.summary || {};
  if (!summary || !Number(summary.total_requests || 0)) return ["当前报告没有业务层请求结果，无法生成业务层诊断建议。"];
  const total = Number(summary.total_requests || 0);
  const fail = Number(summary.failed_count || 0);
  const successRate = total > 0 ? ((Number(summary.successful_count || 0) / total) * 100) : 0;
  const maxP95 = Math.max(0, ...(business.interfaces || []).map((row) => Number(row.p95Ms || 0)));
  const cap = summary.capacity || {};
  const out: string[] = [];
  if (fail > 0 && successRate < 95) out.push(`业务层成功率 ${fixed(successRate)}%，低于 95%，建议先查看业务失败样本和错误排行榜。`);
  if (maxP95 > 3000) out.push(`业务接口最大 P95 ${maxP95}ms，超过 3s，建议使用阶梯加压定位业务链路拐点。`);
  if (Number(summary.business_download_mbps || 0) <= 0 && Number(summary.business_upload_mbps || 0) <= 0 && total > 0) out.push("业务吞吐为 0 或接近 0，建议检查业务 URL、WireGuard 路由、网关转发和响应体大小。");
  if (Number(cap.max_business_tcp_tls_connections || 0) > 0 && Number(cap.new_business_connections_per_sec || 0) > 100) out.push("业务新建连接速率较高，建议确认 keep-alive 配置、服务端连接池和网关连接数上限。");
  if ((business.failures || []).some((item) => item.missingVars.length)) out.push("失败样本中存在缺失变量，建议检查 user_contexts.jsonl、业务变量流和上游接口提取配置。");
  if ((business.failures || []).some((item) => /timeout|deadline|connection|tls|handshake/i.test(`${item.errorType} ${item.errorMsg}`))) out.push("业务失败中包含 timeout/connection/TLS 类错误，建议同步检查 Agent 到隧道网关、网关到业务服务的链路。");
  if (!out.length) out.push("业务层未发现明显异常，可继续延长稳态时间、提升并发或切换阶梯加压寻找容量边界。");
  return out;
}

function businessErrorRanking(business: BusinessReportData = {}): Array<{ kind: string; name: string; count: number }> {
  const add = (map: Map<string, number>, key: string, count = 1) => map.set(key || "-", (map.get(key || "-") || 0) + Number(count || 0));
  const byType = new Map<string, number>();
  const byMsg = new Map<string, number>();
  for (const row of business.failures || []) {
    add(byType, row.errorType);
    add(byMsg, row.errorMsg);
  }
  for (const [name, count] of Object.entries(business.summary?.error_counter || {})) {
    add(byType, name, Number(count || 0));
  }
  const top = (kind: string, map: Map<string, number>) => [...map.entries()]
    .map(([name, count]) => ({ kind, name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
  return [...top("错误类型", byType), ...top("错误信息", byMsg)];
}

function wireGuardClientDiagnostics(wireguard: WireGuardClientsReportData = {}): string[] {
  const clients = wireguard.clients || [];
  const auditRecords = wireguard.auditRecords || [];
  if (!clients.length && !auditRecords.length) return ["当前报告没有 WireGuard 客户端池健康验收或策略合规结果。"];
  const out: string[] = [];
  if (clients.length) {
    const ready = clients.filter((row) => row.ready).length;
    out.push(`WireGuard 客户端池 Ready ${ready}/${clients.length}。`);
    if (ready < clients.length) out.push("存在未 Ready 客户端，建议优先查看 namespace/interface/ip/route/peer 标记和告警列。");
    if (clients.some((row) => !row.peerConfigured)) out.push("存在 peer 未配置客户端，建议检查 getUserAccessPolicy 返回的服务端公钥、endpoint、allowedIps 和私钥写入。");
    if (clients.some((row) => !row.addressConfigured)) out.push("存在隧道 IP 未配置客户端，建议检查 vip4/address 是否正确写入 namespace 接口。");
    if (clients.some((row) => !row.routesConfigured)) out.push("存在未配置路由客户端，业务访问可能不会走 WireGuard 隧道。");
    if (clients.some((row) => !row.latestHandshakeAgeSec || Number(row.latestHandshakeAgeSec) <= 0)) out.push("部分客户端尚未 handshake，建议先产生业务流量或等待 keepalive 后再复查。");
    if (clients.some((row) => row.error)) out.push("健康验收存在执行错误，请查看客户端错误列和 Agent 输出目录。");
  }
  if (auditRecords.length) {
    const passedCount = auditRecords.filter((row) => row.passed).length;
    out.push(`客户端策略合规验收通过率 ${fixed((passedCount / auditRecords.length) * 100, 1)}% (${passedCount}/${auditRecords.length})。`);
    const blockedFails = auditRecords.filter((row) => row.targetType === "blocked" && !row.passed);
    if (blockedFails.length > 0) {
      out.push(`存在 ${blockedFails.length} 条反向阻断策略未按预期拦截（可能发生越权穿透或放行策略过宽）。`);
    }
    const allowedFails = auditRecords.filter((row) => row.targetType !== "blocked" && !row.passed);
    if (allowedFails.length > 0) {
      out.push(`存在 ${allowedFails.length} 条正向放行策略访问失败，请检查后端服务连通性与路由。`);
    }
  }
  return out;
}

function tunnelDiagnostics(tunnels: TunnelReportRow[] = []): string[] {
  if (!tunnels.length) return ["当前报告没有隧道链路采样，无法生成隧道诊断建议。"];
  const finalRows = tunnels.filter((row) => row.final);
  const source = finalRows.length ? finalRows : tunnels;
  const maxLoss = Math.max(0, ...source.map((row) => Number(row.lossPercent || 0)));
  const maxJitter = Math.max(0, ...source.map((row) => Number(row.jitterMs || 0)));
  const retransmits = source.reduce((acc, row) => acc + Number(row.retransmits || 0), 0);
  const maxSent = Math.max(0, ...source.map((row) => Number(row.sentMbps || 0)));
  const maxReceived = Math.max(0, ...source.map((row) => Number(row.receivedMbps || 0)));
  const out: string[] = [];
  if (source.some((row) => row.error)) out.push("隧道采样中存在 Agent 或 iperf3 错误，请先查看隧道链路采样明细中的备注列。");
  if (source.some((row) => row.partial)) out.push("隧道结果包含运行中或部分采样，建议等待终态或检查任务是否被提前停止。");
  if (maxLoss > 1) out.push(`UDP 最大丢包率 ${fixed(maxLoss, 3)}%，超过 1%，建议检查 WireGuard 隧道、网关队列、MTU 和链路限速。`);
  if (maxJitter > 30) out.push(`UDP 最大 Jitter ${fixed(maxJitter, 3)}ms，超过 30ms，建议关注链路抖动和压测机 CPU 调度。`);
  if (retransmits > 0) out.push(`TCP retransmits 合计 ${retransmits}，建议检查拥塞、丢包、网卡队列和网关转发压力。`);
  if (maxSent > 0 && maxReceived > 0 && maxReceived < maxSent * 0.7) out.push(`接收吞吐低于发送吞吐 70%，建议确认方向、反向模式、服务端带宽和中间链路限速。`);
  if (maxSent === 0 && maxReceived === 0) out.push("隧道吞吐为 0，建议确认 iperf3 server 地址、端口、防火墙以及 WireGuard 路由是否可达。");
  if (!out.length) out.push("隧道链路未发现明显异常，可继续提高并行流、调整 UDP bandwidth 或延长测试时长观察稳定性。");
  return out;
}

type ReportDiagnosticSection = { key: string; title: string; lines: string[] };

const AI_ANALYSIS_DISCLAIMER = "本段为 LLM 基于真实压测证据生成的诊断参考；容量验收判定以规则引擎（assessment）与纯函数结论为准。";

/** AI 智能评估结论的导出视图；没有分析记录时返回空数组（各格式据此跳过整段）。 */
function aiAnalysisSections(meta: ReportMeta): ReportDiagnosticSection[] {
  const stored = objectValue(meta.aiAnalysis);
  const report = stored?.report;
  if (!report?.summary) return [];
  return aiReportSections(report, { includeMeta: true, model: stored.model, analyzedAt: stored.analyzed_at });
}

function reportDiagnosticSections(
  meta: ReportMeta,
  rows: LayeredResultRow[],
  failures: FailureDetail[],
  business: BusinessReportData,
  wireguard: WireGuardClientsReportData,
  tunnels: TunnelReportRow[]
): ReportDiagnosticSection[] {
  const all: ReportDiagnosticSection[] = [
    { key: "control", title: "控制层诊断建议", lines: controlDiagnostics(rows, failures) },
    { key: "business", title: "业务层诊断建议", lines: businessDiagnostics(business) },
    { key: "wireguard", title: "WireGuard 客户端池诊断建议", lines: wireGuardClientDiagnostics(wireguard) },
    { key: "tunnel", title: "隧道链路诊断建议", lines: tunnelDiagnostics(tunnels) }
  ];
  if (meta.scope !== "specialty" || !meta.domain || meta.domain === "composite") return all;
  switch (meta.domain) {
    case "control":
      return [all[0]];
    case "business":
      return [all[1]];
    case "wireguard":
      return [all[2]];
    case "tunnel":
      return [all[3]];
    case "realBusiness":
      return [
        { ...all[1], key: "real_business_business", title: "真实业务场景业务链路诊断建议" },
        { ...all[2], key: "real_business_wireguard", title: "真实业务场景客户端诊断建议" }
      ];
  }
  return all;
}

function tunnelAnomalyRanking(tunnels: TunnelReportRow[] = []): Array<{ kind: string; name: string; count: number }> {
  const rows: Array<{ kind: string; name: string; count: number }> = [];
  for (const row of tunnels) {
    const label = row.agent || `${row.server}:${row.port}`;
    if (row.error) rows.push({ kind: "错误", name: `${label}: ${row.error}`, count: 1 });
    if (Number(row.lossPercent || 0) > 0) rows.push({ kind: "丢包率", name: label, count: Number(row.lossPercent || 0) });
    if (Number(row.retransmits || 0) > 0) rows.push({ kind: "Retransmits", name: label, count: Number(row.retransmits || 0) });
    if (Number(row.jitterMs || 0) > 0) rows.push({ kind: "Jitter", name: label, count: Number(row.jitterMs || 0) });
  }
  return rows.sort((a, b) => Number(b.count || 0) - Number(a.count || 0)).slice(0, 10);
}

/**
 * Mirrors ResourceCorrelationPanel's formatValue() scaling so exported charts
 * read the same way as the live panel (e.g. bytes -> MiB, bps -> Mbps) instead
 * of dumping raw magnitudes that are unreadable on an axis label.
 */
function scaledUnit(value: number, kind: "bytes" | "bps" | "plain", suffix: string): string {
  if (kind === "bytes") {
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let scaled = value;
    let index = 0;
    while (Math.abs(scaled) >= 1024 && index < units.length - 1) { scaled /= 1024; index += 1; }
    return `${fixed(scaled, Math.abs(scaled) >= 100 ? 0 : 1)} ${units[index]}`;
  }
  if (kind === "bps") {
    const units = ["bps", "Kbps", "Mbps", "Gbps"];
    let scaled = value;
    let index = 0;
    while (Math.abs(scaled) >= 1000 && index < units.length - 1) { scaled /= 1000; index += 1; }
    return `${fixed(scaled, Math.abs(scaled) >= 100 ? 0 : 1)} ${units[index]}`;
  }
  return `${fixed(value)}${suffix}`;
}

type ChartSeries = {
  name: string;
  data: Array<{ label: string; value: number }>;
  color: string;
  type?: "line" | "bar";
  yAxisIndex?: 0 | 1;
  unit?: string;
  scaleKind?: "bytes" | "bps" | "plain";
};

type MultiSeriesChartOptions = {
  title: string;
  yAxes?: Array<{ name?: string; unit?: string; scaleKind?: "bytes" | "bps" | "plain" }>;
  series: ChartSeries[];
};

function multiSeriesChartSvg(options: MultiSeriesChartOptions): string {
  const activeSeries = options.series.filter((s) => s.data && s.data.length > 0);
  if (!activeSeries.length) return "";

  // Get common timestamps/labels
  const sampleData = activeSeries.reduce((prev, curr) => curr.data.length > prev.data.length ? curr : prev, activeSeries[0]);
  const labelsCount = sampleData.data.length;
  if (labelsCount === 0) return "";

  const width = 760;
  const height = 250;
  const hasRightAxis = activeSeries.some((s) => (s.yAxisIndex ?? 0) === 1);
  const left = 60;
  const right = hasRightAxis ? 64 : 24;
  const top = 36;
  const bottom = 44;
  const chartW = width - left - right;
  const chartH = height - top - bottom;

  // Compute max for left axis (0) and right axis (1)
  const leftSeries = activeSeries.filter((s) => (s.yAxisIndex ?? 0) === 0);
  const rightSeries = activeSeries.filter((s) => (s.yAxisIndex ?? 0) === 1);

  const leftMax = Math.max(...leftSeries.flatMap((s) => s.data.map((d) => Number.isFinite(d.value) ? d.value : 0)), 1);
  const rightMax = rightSeries.length ? Math.max(...rightSeries.flatMap((s) => s.data.map((d) => Number.isFinite(d.value) ? d.value : 0)), 1) : 1;

  const leftAxisDef = options.yAxes?.[0] || { unit: leftSeries[0]?.unit || "", scaleKind: leftSeries[0]?.scaleKind || "plain" };
  const rightAxisDef = options.yAxes?.[1] || { unit: rightSeries[0]?.unit || "", scaleKind: rightSeries[0]?.scaleKind || "plain" };

  // Generate legend items
  const legendHtml = activeSeries.map((s) => {
    return `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:12px;font-size:12px;color:#475467;"><span style="display:inline-block;width:10px;height:10px;background:${s.color};border-radius:${s.type === "bar" ? "2px" : "50%"}"></span>${htmlCell(s.name)}</span>`;
  }).join("");

  // Series rendering
  const seriesSvgElements: string[] = [];

  activeSeries.forEach((series) => {
    const isRight = (series.yAxisIndex ?? 0) === 1;
    const max = isRight ? rightMax : leftMax;
    const isBar = series.type === "bar";

    if (isBar) {
      const barWidth = Math.max(2, Math.min(18, (chartW / labelsCount) * 0.45));
      const rects = series.data.map((point, index) => {
        const cx = left + (labelsCount === 1 ? chartW / 2 : (index * chartW) / (labelsCount - 1));
        const val = Number.isFinite(point.value) ? Math.max(0, point.value) : 0;
        const barH = (val / max) * chartH;
        const y = top + chartH - barH;
        const x = cx - barWidth / 2;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barH.toFixed(1)}" fill="${series.color}" opacity="0.85" rx="1"><title>${htmlCell(series.name)}: ${htmlCell(scaledUnit(val, series.scaleKind || "plain", series.unit || ""))}</title></rect>`;
      }).join("");
      seriesSvgElements.push(`<g class="series-bars">${rects}</g>`);
    } else {
      const points = series.data.map((point, index) => {
        const x = left + (labelsCount === 1 ? chartW / 2 : (index * chartW) / (labelsCount - 1));
        const val = Number.isFinite(point.value) ? point.value : 0;
        const y = top + chartH - (val / max) * chartH;
        return { ...point, x, y, val };
      });
      const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      const circles = points.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3" fill="${series.color}"><title>${htmlCell(series.name)}: ${htmlCell(scaledUnit(p.val, series.scaleKind || "plain", series.unit || ""))}</title></circle>`).join("");
      seriesSvgElements.push(`<polyline points="${polyline}" fill="none" stroke="${series.color}" stroke-width="2.5" stroke-linejoin="round"/><g>${circles}</g>`);
    }
  });

  // X axis labels
  const xLabels = sampleData.data
    .filter((_, index) => index === 0 || index === labelsCount - 1 || index % Math.ceil(labelsCount / 6) === 0)
    .map((point) => {
      const index = sampleData.data.indexOf(point);
      const x = left + (labelsCount === 1 ? chartW / 2 : (index * chartW) / (labelsCount - 1));
      return `<text x="${x.toFixed(1)}" y="${height - 14}" text-anchor="middle">${htmlCell(point.label.slice(0, 12))}</text>`;
    })
    .join("");

  return `<section class="chart-card" style="width:100%;margin-right:0;">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <h3 style="margin:0;">${htmlCell(options.title)}</h3>
      <div class="chart-legend">${legendHtml}</div>
    </div>
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${htmlCell(options.title)}">
      <!-- Grid lines -->
      <line x1="${left}" y1="${top}" x2="${left + chartW}" y2="${top}" stroke="#f1f5f9" stroke-dasharray="3,3" stroke-width="1"/>
      <line x1="${left}" y1="${top + chartH / 2}" x2="${left + chartW}" y2="${top + chartH / 2}" stroke="#f1f5f9" stroke-dasharray="3,3" stroke-width="1"/>
      <!-- Axes -->
      <line x1="${left}" y1="${top}" x2="${left}" y2="${top + chartH}" class="axis"/>
      <line x1="${left}" y1="${top + chartH}" x2="${left + chartW}" y2="${top + chartH}" class="axis"/>
      ${hasRightAxis ? `<line x1="${left + chartW}" y1="${top}" x2="${left + chartW}" y2="${top + chartH}" class="axis"/>` : ""}
      <!-- Left Y Axis Labels -->
      <text x="${left - 8}" y="${top + 4}" text-anchor="end">${htmlCell(scaledUnit(leftMax, leftAxisDef.scaleKind || "plain", leftAxisDef.unit || ""))}</text>
      <text x="${left - 8}" y="${top + chartH / 2 + 4}" text-anchor="end">${htmlCell(scaledUnit(leftMax / 2, leftAxisDef.scaleKind || "plain", leftAxisDef.unit || ""))}</text>
      <text x="${left - 8}" y="${top + chartH}" text-anchor="end">0</text>
      <!-- Right Y Axis Labels -->
      ${hasRightAxis ? `
        <text x="${left + chartW + 8}" y="${top + 4}" text-anchor="start">${htmlCell(scaledUnit(rightMax, rightAxisDef.scaleKind || "plain", rightAxisDef.unit || ""))}</text>
        <text x="${left + chartW + 8}" y="${top + chartH / 2 + 4}" text-anchor="start">${htmlCell(scaledUnit(rightMax / 2, rightAxisDef.scaleKind || "plain", rightAxisDef.unit || ""))}</text>
        <text x="${left + chartW + 8}" y="${top + chartH}" text-anchor="start">0</text>
      ` : ""}
      <!-- Series Render -->
      ${seriesSvgElements.join("\n")}
      <!-- X Labels -->
      <g class="x-labels">${xLabels}</g>
    </svg>
  </section>`;
}

function chartSvg(title: string, rows: Array<{ label: string; value: number }>, color: string, unit = "", scaleKind: "bytes" | "bps" | "plain" = "plain"): string {
  const data = rows.filter((row) => Number.isFinite(row.value)).slice(-60);
  if (!data.length) return "";
  const width = 760;
  const height = 220;
  const left = 54;
  const top = 28;
  const chartW = width - 88;
  const chartH = height - 72;
  const max = Math.max(...data.map((row) => row.value), 1);
  const points = data.map((row, index) => {
    const x = left + (data.length === 1 ? chartW / 2 : (index * chartW) / (data.length - 1));
    const y = top + chartH - (row.value / max) * chartH;
    return { ...row, x, y };
  });
  const polyline = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
  const circles = points.map((point) => `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.5"><title>${htmlCell(point.label)} ${htmlCell(scaledUnit(point.value, scaleKind, unit))}</title></circle>`).join("");
  const labels = points
    .filter((_, index) => index === 0 || index === points.length - 1 || index % Math.ceil(points.length / 6) === 0)
    .map((point) => `<text x="${point.x.toFixed(1)}" y="${height - 18}" text-anchor="middle">${htmlCell(point.label.slice(0, 12))}</text>`)
    .join("");
  return `<section class="chart-card">
    <h3>${htmlCell(title)}</h3>
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${htmlCell(title)}">
      <line x1="${left}" y1="${top}" x2="${left}" y2="${top + chartH}" class="axis"/>
      <line x1="${left}" y1="${top + chartH}" x2="${left + chartW}" y2="${top + chartH}" class="axis"/>
      <text x="${left - 8}" y="${top + 4}" text-anchor="end">${htmlCell(scaledUnit(max, scaleKind, unit))}</text>
      <text x="${left - 8}" y="${top + chartH}" text-anchor="end">0</text>
      <polyline points="${polyline}" fill="none" stroke="${color}" stroke-width="3"/>
      <g fill="${color}">${circles}</g>
      <g class="x-labels">${labels}</g>
    </svg>
  </section>`;
}

const RESOURCE_METRIC_DEFS: Array<{ title: string; metric: string; color: string; unit: string; scaleKind?: "bytes" | "bps"; featured?: boolean }> = [
  { title: "资源 CPU 使用率", metric: "cpu_usage_pct", color: "#d97706", unit: " %", featured: true },
  { title: "资源 CPU 用户态", metric: "cpu_user_pct", color: "#1677ff", unit: " %" },
  { title: "资源 CPU 系统态", metric: "cpu_system_pct", color: "#722ed1", unit: " %" },
  { title: "资源 I/O Wait", metric: "cpu_iowait_pct", color: "#fa8c16", unit: " %" },
  { title: "系统 1 分钟负载", metric: "load_1", color: "#722ed1", unit: "", featured: true },
  { title: "系统 5 分钟负载", metric: "load_5", color: "#1677ff", unit: "" },
  { title: "CPU 核数", metric: "cpu_cores", color: "#8c8c8c", unit: "" },
  { title: "可用内存 MemAvailable", metric: "memory_available_bytes", color: "#1677ff", unit: " bytes", scaleKind: "bytes" },
  { title: "资源内存使用率", metric: "memory_used_pct", color: "#16a34a", unit: " %", featured: true },
  { title: "Swap 使用率", metric: "memory_swap_used_pct", color: "#fa8c16", unit: " %" },
  { title: "文件系统使用率", metric: "filesystem_used_pct", color: "#d4380d", unit: " %" },
  { title: "磁盘 I/O 操作耗时占比", metric: "disk_io_util_pct", color: "#2563eb", unit: " %", featured: true },
  { title: "磁盘 I/O 队列长度", metric: "disk_io_queue_depth", color: "#8c8c8c", unit: "" },
  { title: "磁盘读延迟", metric: "disk_read_latency_ms", color: "#52c41a", unit: " ms" },
  { title: "磁盘写延迟", metric: "disk_write_latency_ms", color: "#fa8c16", unit: " ms" },
  { title: "磁盘平均 I/O 等待", metric: "disk_io_await_ms", color: "#8c8c8c", unit: " ms" },
  { title: "磁盘读取 IOPS", metric: "disk_read_iops", color: "#52c41a", unit: " iops" },
  { title: "磁盘写入 IOPS", metric: "disk_write_iops", color: "#722ed1", unit: " iops" },
  { title: "网络发送带宽", metric: "network_tx_bps", color: "#fa8c16", unit: " bps", scaleKind: "bps", featured: true },
  { title: "网络接收带宽", metric: "network_rx_bps", color: "#0891b2", unit: " bps", scaleKind: "bps", featured: true }
];

type ResourceSeries = { node_id?: string; metric?: string; points?: Array<{ at: string; value: number | null }> };

function resourceMetricDefsForNode(nodeSeries: ResourceSeries[]) {
  return RESOURCE_METRIC_DEFS
    .filter(({ metric }) => nodeSeries.some((item) => item.metric === metric && (item.points || []).some((point) => typeof point.value === "number" && Number.isFinite(point.value))))
    .sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)))
    .slice(0, 6);
}

function resourceMetricKeys(monitoring: unknown): Set<string> {
  const snapshot = monitoring as { series?: ResourceSeries[] } | undefined;
  const series = snapshot?.series || [];
  const nodeIds = [...new Set(series.map((item) => item.node_id || "-"))];
  return new Set(nodeIds.flatMap((nodeId) => resourceMetricDefsForNode(series.filter((item) => (item.node_id || "-") === nodeId)).map((def) => `${nodeId}\u0000${def.metric}`)));
}

// A single chart rendered as standalone SVG. `buildReportFigures` exposes the
// same charts the HTML report embeds, so the template-driven Word report can
// cite them by id instead of re-implementing the chart engine.
export type ReportFigure = { id: string; title: string; svg: string };

type ResourceFigureGroup = { nodeId: string; label: string; nodeCount: number; figures: ReportFigure[] };

function resourceFigureGroups(monitoring: unknown): ResourceFigureGroup[] {
  const snapshot = monitoring as {
    nodes?: Array<{ node_id?: string; display_name?: string }>;
    series?: Array<{ node_id?: string; metric?: string; points?: Array<{ at: string; value: number | null }> }>;
  } | undefined;
  const series = snapshot?.series || [];
  if (!series.length) return [];
  // Mirror the live 测试结果面板 (ResourceCorrelationPanel): resource metrics
  // are collected and displayed per monitored node, so the export must keep
  // the same per-node grouping instead of collapsing every node into a
  // single chart per metric (which silently dropped all but one node).
  const nodeIds = [...new Set(series.map((item) => item.node_id || "-"))];
  const nodeLabel = (nodeId: string) => snapshot?.nodes?.find((node) => (node.node_id || "-") === nodeId)?.display_name || nodeId;
  const groups = nodeIds.map((nodeId) => {
    const nodeSeries = series.filter((item) => (item.node_id || "-") === nodeId);
    const figures = resourceMetricDefsForNode(nodeSeries)
      .map(({ title, metric, color, unit, scaleKind }) => {
        const points = nodeSeries.find((item) => item.metric === metric)?.points || [];
        const svg = chartSvg(title, points.filter((point) => typeof point.value === "number" && Number.isFinite(point.value)).map((point) => ({ label: new Date(point.at).toLocaleTimeString(), value: point.value as number })), color, unit, scaleKind || "plain");
        if (!svg) return null;
        return { id: `figure.resource.${nodeId}.${metric}`, title, svg };
      })
      .filter((figure): figure is ReportFigure => Boolean(figure));
    return { nodeId, label: nodeLabel(nodeId), nodeCount: nodeIds.length, figures };
  });
  return groups.filter((group) => group.figures.length > 0);
}

function resourceCharts(monitoring: unknown): string {
  const groups = resourceFigureGroups(monitoring);
  if (!groups.length) return "";
  const sections = groups.map((group) => {
    const label = group.label && group.label !== group.nodeId ? `${group.label}（${group.nodeId}）` : group.label || group.nodeId;
    const heading = group.nodeCount > 1 ? `<h3>节点：${htmlCell(label)}</h3>` : "";
    return `${heading}<div class="chart-grid">${group.figures.map((figure) => figure.svg).join("")}</div>`;
  }).join("");
  return sections ? `<h2>资源监控趋势</h2><p class="report-note">正文仅展示关键资源趋势；资源指标表达与性能结果的时间相关性，不自动判定根因。监控快照单序列上限 720 点，JSON/CSV 与本报告同源；全量原始采样在 Agent 输出目录 resource_summary.json。</p>${sections}` : "";
}

function monitoringEvidence(monitoring: unknown): string {
  const snapshot = monitoring as { source?: string; state?: string; started_at?: string; finished_at?: string; coverage?: { expected?: number; reporting?: number }; nodes?: Array<{ node_id?: string; display_name?: string }> } | undefined;
  if (!snapshot) return "";
  const stats = monitoringSeriesStats(monitoring);
  const samples = monitoringSamples(monitoring);
  const csv = ["time,node,metric,unit,value", ...samples.map((sample) => [sample.at, sample.node, sample.metric, sample.unit, sample.value ?? ""].map(csvCell).join(","))].join("\n");
  const downloads = `<p><a download="monitoring.json" href="data:application/json;charset=utf-8,${htmlCell(encodeURIComponent(JSON.stringify(monitoring, null, 2)))}">下载本任务监控原始数据（JSON）</a> · <a download="monitoring.csv" href="data:text/csv;charset=utf-8,${htmlCell(encodeURIComponent(`\uFEFF${csv}`))}">下载本任务全部监控采样（CSV）</a></p>`;
  const pointCount = monitoringSeriesStats(monitoring).reduce((sum, stat) => sum + stat.count, 0);
  const nodeIds = [...new Set(stats.map((stat) => stat.node))];
  const nodeLabel = (nodeId: string) => {
    const display = snapshot.nodes?.find((node) => (node.node_id || "-") === nodeId)?.display_name;
    return display && display !== nodeId ? `${display}（${nodeId}）` : nodeId;
  };
  const nodeCount = nodeIds.length;
  const seriesCount = stats.length;
  const summaryMetrics: Array<[string, string]> = [
    ["cpu_usage_pct", "CPU 使用率"],
    ["memory_used_pct", "内存使用率"],
    ["load_1", "Load1"],
    ["disk_io_util_pct", "磁盘利用率"],
    ["disk_write_iops", "磁盘写 IOPS"],
    ["network_tx_bps", "网络 TX"],
    ["network_rx_bps", "网络 RX"],
    ["nf_conntrack_count", "连接跟踪表"]
  ];
  const comparisonRows = nodeCount > 1
    ? summaryMetrics.map(([metric, label]) => {
      const cells = nodeIds.map((node) => {
        const stat = stats.find((item) => item.node === node && item.metric === metric);
        if (!stat) return "<td>-</td>";
        const average = formatMonitoringValue(stat.average, stat.unit);
        const peak = formatMonitoringValue(stat.max, stat.unit);
        return `<td><span class="monitor-value-main">${htmlCell(average)}</span><span class="monitor-value-sub">峰值 ${htmlCell(peak)}</span></td>`;
      }).join("");
      return `<tr><td>${htmlCell(label)}</td>${cells}</tr>`;
    }).join("")
    : "";
  const perNodeTables = nodeIds.map((node) => {
    const nodeStats = stats.filter((stat) => stat.node === node);
    const rows = nodeStats.map((stat) =>
      `<tr><td>${htmlCell(stat.metric)}</td><td>${stat.count}</td><td>${htmlCell(formatMonitoringValue(stat.latest, stat.unit))}</td><td>${htmlCell(formatMonitoringValue(stat.average, stat.unit))}</td><td>${htmlCell(formatMonitoringValue(stat.min, stat.unit))}</td><td>${htmlCell(formatMonitoringValue(stat.max, stat.unit))}</td><td>${htmlCell(stat.unit)}</td></tr>`
    ).join("");
    return `<section class="monitoring-node-section">
      <h3>节点：${htmlCell(nodeLabel(node))}</h3>
      <div class="table-scroll">${table(["指标", "采样点", "最新", "平均", "最小", "最大", "单位"], rows, "monitoring-summary")}</div>
    </section>`;
  }).join("");
  return `<h2>资源监控证据</h2>
    <div class="monitoring-overview">
      <div><strong>状态</strong><span>${htmlCell(snapshot?.state || "-")}</span></div>
      <div><strong>节点覆盖</strong><span>${nodeCount} 个节点</span></div>
      <div><strong>指标序列</strong><span>${seriesCount} 条</span></div>
      <div><strong>采样点</strong><span>${pointCount} 个</span></div>
      <div><strong>覆盖率</strong><span>${snapshot?.coverage?.reporting ?? 0}/${snapshot?.coverage?.expected ?? 0}</span></div>
      <div><strong>告警 / 缺口</strong><span>${(snapshot as { alerts?: unknown[] } | undefined)?.alerts?.length ?? 0} / ${(snapshot as { gaps?: unknown[] } | undefined)?.gaps?.length ?? 0}</span></div>
    </div>
    <p class="report-note">采集源：${htmlCell(snapshot?.source || "-")}；采样时段：${htmlCell(snapshot?.started_at || "-")} 至 ${htmlCell(snapshot?.finished_at || "-")}。随报告附带本任务快照中的全部采样点（含空值）、告警与缺口；若 Agent 已截断采样，全量原始数据以 Agent 输出目录 resource_summary.json 为准。</p>${downloads}
    ${comparisonRows ? `<h3>跨节点核心指标对比</h3><p class="report-note">单元格格式为“均值 / 峰值”，同一指标使用同一单位换算。</p><div class="table-scroll">${table(["指标", ...nodeIds.map(nodeLabel)], comparisonRows, "monitoring-comparison")}</div>` : ""}
    <h3>各节点指标明细</h3>
    ${perNodeTables}`;
}

// trendReportFigures renders the trend charts as individually addressable
// figures. The HTML report joins their SVG; the Word report cites them by id.
function trendReportFigures(controlTrend: ControlTrendReportPoint[] = [], business: BusinessReportData = {}, tunnels: TunnelReportRow[] = []): ReportFigure[] {
  const figures: ReportFigure[] = [];

  // 1. 控制层专项趋势图表（对应测试结果面板中的图表）
  if (controlTrend.length > 0) {
    const timeLabels = controlTrend.map((row) => ({ label: new Date(row.at).toLocaleTimeString() }));

    // 吞吐量与响应时间趋势图 (TPS 柱状图 + 平均响应时间/P95 曲线)
    figures.push({
      id: "figure.control_tps_trend",
      title: "控制器吞吐量与响应时间趋势",
      svg: multiSeriesChartSvg({
        title: "控制器吞吐量与响应时间趋势",
        yAxes: [
          { name: "TPS", unit: " TPS", scaleKind: "plain" },
          { name: "响应时间", unit: " ms", scaleKind: "plain" }
        ],
        series: [
          {
            name: "TPS",
            color: "#1d4ed8",
            type: "bar",
            yAxisIndex: 0,
            unit: " TPS",
            data: controlTrend.map((row, i) => ({ label: timeLabels[i].label, value: Number(row.tps || 0) }))
          },
          {
            name: "平均响应时间",
            color: "#16a34a",
            type: "line",
            yAxisIndex: 1,
            unit: " ms",
            data: controlTrend.map((row, i) => ({ label: timeLabels[i].label, value: Number(row.avgMs || 0) }))
          },
          {
            name: "P95 响应时间",
            color: "#b91c1c",
            type: "line",
            yAxisIndex: 1,
            unit: " ms",
            data: controlTrend.map((row, i) => ({ label: timeLabels[i].label, value: Number(row.p95 || 0) }))
          }
        ]
      })
    });

    // 并发量与响应时间 / TPS 趋势图
    figures.push({
      id: "figure.control_concurrency_trend",
      title: "控制器并发量与响应时间趋势",
      svg: multiSeriesChartSvg({
        title: "控制器并发量与响应时间趋势",
        yAxes: [
          { name: "并发数", unit: " 并发", scaleKind: "plain" },
          { name: "响应时间", unit: " ms", scaleKind: "plain" }
        ],
        series: [
          {
            name: "并发数",
            color: "#7c3aed",
            type: "line",
            yAxisIndex: 0,
            unit: " 并发",
            data: controlTrend.map((row, i) => ({ label: timeLabels[i].label, value: Number(row.concurrency ?? row.samples ?? 0) }))
          },
          {
            name: "平均响应时间",
            color: "#16a34a",
            type: "line",
            yAxisIndex: 1,
            unit: " ms",
            data: controlTrend.map((row, i) => ({ label: timeLabels[i].label, value: Number(row.avgMs || 0) }))
          },
          {
            name: "P95 响应时间",
            color: "#dc2626",
            type: "line",
            yAxisIndex: 1,
            unit: " ms",
            data: controlTrend.map((row, i) => ({ label: timeLabels[i].label, value: Number(row.p95 || 0) }))
          }
        ]
      })
    });
  }

  // 2. 业务专项趋势图表（对应测试结果面板中的业务吞吐与响应时间/并发趋势）
  const businessTrend = business.trend || [];
  if (businessTrend.length > 0) {
    const bizTimeLabels = businessTrend.map((row) => ({ label: new Date(row.at).toLocaleTimeString() }));

    // 业务吞吐与带宽趋势 (RPS + 下载/上传带宽)
    figures.push({
      id: "figure.business_throughput_trend",
      title: "业务吞吐与网络带宽趋势",
      svg: multiSeriesChartSvg({
        title: "业务吞吐与网络带宽趋势",
        yAxes: [
          { name: "RPS", unit: " RPS", scaleKind: "plain" },
          { name: "带宽", unit: " Mbps", scaleKind: "plain" }
        ],
        series: [
          {
            name: "业务 RPS",
            color: "#2563eb",
            type: "line",
            yAxisIndex: 0,
            unit: " RPS",
            data: businessTrend.map((row, i) => ({ label: bizTimeLabels[i].label, value: Number(row.rps || 0) }))
          },
          {
            name: "下载带宽",
            color: "#0891b2",
            type: "line",
            yAxisIndex: 1,
            unit: " Mbps",
            data: businessTrend.map((row, i) => ({ label: bizTimeLabels[i].label, value: Number(row.downloadMbps || 0) }))
          },
          {
            name: "上传带宽",
            color: "#16a34a",
            type: "line",
            yAxisIndex: 1,
            unit: " Mbps",
            data: businessTrend.map((row, i) => ({ label: bizTimeLabels[i].label, value: Number(row.uploadMbps || 0) }))
          }
        ]
      })
    });

    // 业务并发与响应时间趋势
    figures.push({
      id: "figure.business_concurrency_trend",
      title: "业务并发与响应时间趋势",
      svg: multiSeriesChartSvg({
        title: "业务并发与响应时间趋势",
        yAxes: [
          { name: "并发数", unit: " 并发", scaleKind: "plain" },
          { name: "响应时间", unit: " ms", scaleKind: "plain" }
        ],
        series: [
          {
            name: "并发量",
            color: "#7c3aed",
            type: "line",
            yAxisIndex: 0,
            unit: " 并发",
            data: businessTrend.map((row, i) => ({ label: bizTimeLabels[i].label, value: Number(row.concurrency || 0) }))
          },
          {
            name: "平均响应时间",
            color: "#dc2626",
            type: "line",
            yAxisIndex: 1,
            unit: " ms",
            data: businessTrend.map((row, i) => ({ label: bizTimeLabels[i].label, value: Number(row.avgMs || 0) }))
          },
          {
            name: "P95 响应时间",
            color: "#b91c1c",
            type: "line",
            yAxisIndex: 1,
            unit: " ms",
            data: businessTrend.map((row, i) => ({ label: bizTimeLabels[i].label, value: Number(row.p95Ms || 0) }))
          }
        ]
      })
    });
  }

  // 3. 隧道吞吐趋势
  if (tunnels.length > 0) {
    const tunnelLabels = tunnels.map((row, index) => row.sampledAt || row.agent || String(index + 1));
    figures.push({
      id: "figure.tunnel_throughput_trend",
      title: "隧道链路吞吐趋势",
      svg: multiSeriesChartSvg({
        title: "隧道链路吞吐趋势",
        yAxes: [{ name: "吞吐", unit: " Mbps", scaleKind: "plain" }],
        series: [
          {
            name: "发送吞吐",
            color: "#0d9488",
            type: "line",
            yAxisIndex: 0,
            unit: " Mbps",
            data: tunnels.map((row, i) => ({ label: tunnelLabels[i], value: Number(row.sentMbps || 0) }))
          },
          {
            name: "接收吞吐",
            color: "#059669",
            type: "line",
            yAxisIndex: 0,
            unit: " Mbps",
            data: tunnels.map((row, i) => ({ label: tunnelLabels[i], value: row.receivedMbps !== undefined ? Number(row.receivedMbps) : 0 }))
          }
        ]
      })
    });
  }

  return figures;
}

// buildReportFigures is the same chart set the HTML report embeds, returned as
// addressable figures so the Word report can cite them by block id.
export function buildReportFigures(rows: LayeredResultRow[], tunnels: TunnelReportRow[], business: BusinessReportData = {}, controlTrend: ControlTrendReportPoint[] = [], monitoring?: unknown): ReportFigure[] {
  return [...trendReportFigures(controlTrend, business, tunnels), ...resourceFigureGroups(monitoring).flatMap((group) => group.figures)];
}

function monitoringScreenshotHtml(meta: ReportMeta): string {
  const images = (meta.monitoringScreenshots || []).filter((image) => /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(image.dataUrl));
  if (!images.length) return "";
  const byNode = new Map<string, MonitoringScreenshot[]>();
  images.forEach((image) => {
    const nodeId = image.nodeId || "未标识节点";
    byNode.set(nodeId, [...(byNode.get(nodeId) || []), image]);
  });
  const sections = [...byNode.entries()].map(([nodeId, nodeImages]) => `<section class="monitoring-node-section">
    <h3>节点：${htmlCell(nodeId)}</h3>
    <div class="chart-grid">${nodeImages.map((image, index) => `<figure class="chart-card"><figcaption>${htmlCell(image.title)}</figcaption><a download="monitoring-${nodeId}-${index + 1}.png" href="${image.dataUrl}"><img alt="${htmlCell(image.title)}" src="${image.dataUrl}" /></a></figure>`).join("")}</div>
  </section>`).join("");
  return `<h2>资源监控截图（兼容回退）</h2><p class="report-note">当前报告没有可重绘的监控序列，以下按节点展示本任务截图；建议优先使用同源的监控趋势数据生成矢量图。</p>${sections}`;
}

function reportOverviewKpis(rows: LayeredResultRow[], meta: ReportMeta): string {
  const overall = rows.find((row) => row.level === "overall") || rows[0];
  const monitoring = meta.monitoring as { coverage?: { expected?: number; reporting?: number }; alerts?: unknown[]; gaps?: unknown[] } | undefined;
  const cards: string[] = [];
  const add = (label: string, value: string, note = "", tone = "") => {
    cards.push(`<div class="kpi-card${tone ? ` ${tone}` : ""}"><span>${htmlCell(label)}</span><strong>${htmlCell(value)}</strong>${note ? `<small>${htmlCell(note)}</small>` : ""}</div>`);
  };
  if (overall) {
    const samples = Number(overall.samples || 0);
    const success = Number(overall.success || 0);
    const fail = Number(overall.fail || 0);
    const successRate = samples > 0 ? (success / samples) * 100 : 0;
    const errorRate = samples > 0 ? (fail / samples) * 100 : 0;
    add("样本总数", String(samples), `成功 ${success} · 失败 ${fail}`);
    add("成功率", `${fixed(successRate)}%`, "", successRate >= 99 ? "positive" : successRate >= 95 ? "warning" : "negative");
    add("异常率", `${fixed(errorRate)}%`, "", errorRate > 0 ? "negative" : "positive");
    add("TPS", fixed(overall.tps), "平均每秒事务数");
    add("平均响应", `${fixed(overall.avgMs)} ms`);
    add("P95 响应", overall.latencyPercentilesHidden ? "-" : `${fixed(overall.p95)} ms`, overall.latencyPercentilesHidden ? "成功样本不足" : "");
    add("P99 响应", overall.latencyPercentilesHidden ? "-" : `${fixed(overall.p99)} ms`, overall.latencyPercentilesHidden ? "成功样本不足" : "");
  }
  if (meta.concurrency !== undefined) add("配置并发", String(meta.concurrency), meta.durationSec !== undefined ? `时长 ${meta.durationSec}s` : "");
  if (monitoring?.coverage) {
    const reporting = Number(monitoring.coverage.reporting || 0);
    const expected = Number(monitoring.coverage.expected || 0);
    add("监控覆盖", `${reporting}/${expected}`, "节点采集就绪率", expected > 0 && reporting >= expected ? "positive" : expected > 0 ? "warning" : "");
    const alerts = Array.isArray(monitoring.alerts) ? monitoring.alerts.length : 0;
    const gaps = Array.isArray(monitoring.gaps) ? monitoring.gaps.length : 0;
    add("监控告警 / 缺口", `${alerts} / ${gaps}`, "告警数 / 采样缺口数", alerts > 0 || gaps > 0 ? "warning" : "positive");
  }
  return cards.length ? `<h2>核心指标概览</h2><div class="kpi-grid">${cards.join("")}</div>` : "";
}

function reportAnomalyHtml(rows: LayeredResultRow[], failures: FailureDetail[]): string {
  const items: string[] = [];
  const unmatched = rows.find((row) => /未匹配场景|unmatched/i.test(`${row.label || ""} ${row.scenarioName || ""}`) && Number(row.fail || 0) > 0);
  if (unmatched) {
    const samples = Math.max(1, Number(unmatched.samples || 0));
    items.push(`未匹配场景失败：${unmatched.fail}/${samples}（${fixed(Number(unmatched.fail || 0) / samples * 100)}%），需核对场景步骤与结果归因。`);
  }
  const otherFailures = unmatched ? [] : rows.filter((row) => Number(row.fail || 0) > 0);
  if (otherFailures.length) {
    const totalFail = otherFailures.reduce((sum, row) => sum + Number(row.fail || 0), 0);
    items.push(`其余失败 ${totalFail} 条，集中在 ${otherFailures.slice(0, 3).map((row) => row.label || row.key || "-").join("、")}${otherFailures.length > 3 ? " 等" : ""}。`);
  }
  if (!failures.length && items.length) {
    items.push("当前报告尚未附带错误类型/错误消息明细，需补充失败样本后再做最终异常归因。");
  }
  if (!items.length) return "";
  return `<div class="alert-box warning"><strong>异常提示</strong><ul>${items.map((item) => `<li>${htmlCell(item)}</li>`).join("")}</ul></div>`;
}

function table(headers: string[], body: string, className = ""): string {
  if (!body) return "";
  const classAttribute = className ? ` class="${htmlCell(className)}"` : "";
  return `<table${classAttribute}><thead><tr>${headers.map((item) => `<th>${htmlCell(item)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`;
}

function previewTable<T>(headers: string[], rows: T[], max: number, renderRow: (row: T) => string, className = ""): string {
  if (!rows.length) return "";
  const visibleRows = rows.slice(0, max);
  const note = rows.length > visibleRows.length
    ? `<p class="preview-note">正文展示前 ${visibleRows.length} 条，共 ${rows.length} 条；完整明细请导出 JSON/CSV。</p>`
    : "";
  return `${table(headers, visibleRows.map(renderRow).join(""), className)}${note}`;
}

function mdCell(value: unknown): string {
  const text = String(value ?? "-")
    .replace(/\r?\n/g, "<br>")
    .replace(/\|/g, "\\|")
    .trim();
  return text || "-";
}

function mdList(lines: string[]): string {
  return lines.map((line) => `- ${line}`).join("\n");
}

function mdTable(headers: string[], rows: unknown[][]): string {
  if (!rows.length) return "_无数据_";
  return [
    `| ${headers.map(mdCell).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(mdCell).join(" | ")} |`)
  ].join("\n");
}

function takeRows<T>(rows: T[], max: number): { rows: T[]; note: string } {
  if (rows.length <= max) return { rows, note: "" };
  return { rows: rows.slice(0, max), note: `\n\n> 仅展示前 ${max} 条，完整明细请导出 JSON/CSV/HTML。` };
}

export function buildMarkdownReport(
  rows: LayeredResultRow[],
  failures: FailureDetail[],
  meta: ReportMeta,
  tunnels: TunnelReportRow[] = [],
  business: BusinessReportData = {},
  wireguard: WireGuardClientsReportData = {},
  controlTrend: ControlTrendReportPoint[] = []
): string {
  ({ rows, failures, meta, tunnels, business, wireguard, controlTrend } = scopeReportInput({ rows, failures, meta, tunnels, business, wireguard, controlTrend }));
  const controlFailurePreview = takeRows(failures, 50);
  const businessFailurePreview = takeRows(business.failures || [], 50);
  const wireGuardPreview = takeRows(wireguard.clients || [], 200);
  const tunnelPreview = takeRows(tunnels, 200);
  const controlTrendPreview = controlTrend.slice(-30);
  const businessTrendPreview = (business.trend || []).slice(-30);
  const businessRows = [
    ...(business.scenarios || []).map((row) => ({ type: "场景", row })),
    ...(business.interfaces || []).map((row) => ({ type: "接口", row }))
  ];
  const metricRows = metricMappingRows(meta);
  const realBusinessCapacityRows = arrayRows(meta.realBusinessCapacity);
  const realBusinessAcceptance = objectValue(meta.realBusinessAcceptance);
  const realBusinessAgentRows = arrayRows(meta.realBusinessAgents);
  const realBusinessReadyDiagnostics = objectValue(meta.realBusinessReadyDiagnostics);
  const realBusinessScenarioMetricRows = arrayRows(meta.realBusinessScenarioMetrics);
  const stabilityGroups = stabilityGroupRows(meta);
  const realBusinessAttributionRows = arrayRows(objectValue(meta.realBusinessAttribution).evidence || objectValue(meta.realBusinessAttribution).rows);
  const includeRealBusinessDetails = meta.scope !== "specialty" || meta.domain === "realBusiness";
  const diagnosticSections = reportDiagnosticSections(meta, rows, failures, business, wireguard, tunnels);
  const diagnosticMarkdown = diagnosticSections.flatMap((section) => [
    `### ${section.title}`,
    mdList(section.lines),
    ""
  ]).join("\n").trim();

  const acceptanceVerdicts = meta.acceptance || [];
  const reportTitle = meta.scope === "composite" ? "SDP 综合性能评估报告" : `SDP ${meta.domainLabel || "专项"}性能报告`;
  const sections: string[] = [
    `# ${reportTitle}`,
    `生成时间：${mdCell(meta.generatedAt || new Date().toLocaleString())}`,
    "",
    "## 容量结论",
    mdList(capacityConclusion(rows, tunnels, business, wireguard, meta)),
    "",
    ...(acceptanceVerdicts.length
      ? [
        "## 验收目标对照",
        mdTable(
          ["验收项", "目标", "实测", "结论", "达成率", "判定说明"],
          acceptanceVerdicts.map((record) => [
            record.metricLabel,
            `${record.target} ${record.unit}`,
            record.actual === null ? "-" : `${record.actual} ${record.unit}`,
            acceptanceStateLabel(record.state),
            acceptanceRate(record),
            record.description || "-"
          ])
        ),
        ...acceptanceVerdicts.flatMap((record) => [
          `- **${record.metricLabel}**：${record.headline}`,
          ...(record.firstFailure ? [`- 首个失败样本：${record.firstFailure}`] : []),
          ...(record.probeRows?.length
            ? [`- 探测档位：${record.probeRows.map((row) => `${row.target}(${row.actual === undefined ? "-" : row.actual}${row.state === "pass" ? " 达标" : row.state === "fail" ? " 未达标" : " 无法判定"})`).join("；")}`]
            : []),
          `- 判定时间：${record.judgedAt}`
        ]),
        ""
      ]
      : []),
    "## 诊断建议",
    diagnosticMarkdown,
    "",
    "## 测试信息",
    mdTable(["项目", "值"], metaRows(meta))
  ];

  if (includeRealBusinessDetails && realBusinessCapacityRows.length) {
    sections.push(
      "",
      "## 真实业务容量评估",
      mdTable(
        ["评估项", "结论值", "状态", "解释"],
        realBusinessCapacityRows.map((row) => [row.name || "-", row.value || "-", row.status || "-", row.detail || "-"])
      )
    );
  }
  if (includeRealBusinessDetails && realBusinessAcceptance.title) {
    sections.push(
      "",
      "## 真实业务验收结论",
      mdTable(["项目", "内容"], [
        ["结论", realBusinessAcceptance.title || "-"],
        ["推荐容量", realBusinessAcceptance.recommendedCapacity || "-"],
        ["峰值并发", realBusinessAcceptance.peakConcurrency || "-"],
        ["最大Ready", realBusinessAcceptance.maxReadyUsers || "-"],
        ["业务能力", realBusinessAcceptance.businessCapability || "-"],
        ["风险原因", arrayRows(realBusinessAcceptance.failedReasons).join("；") || "-"],
        ["下一轮建议", arrayRows(realBusinessAcceptance.nextActions).join("；") || "-"]
      ])
    );
  }
  const assessment = objectValue(meta.assessment);
  if (assessment.title || assessment.state) {
    sections.push(
      "",
      "## 统一验收评估",
      mdTable(["项目", "内容"], [
        ["状态", assessment.state || "inconclusive"],
        ["结论", assessment.title || "无法判断"],
        ["置信度", assessment.confidence || "low"],
        ["限制条件", arrayRows(assessment.limitations).join("；") || "-"],
        ["下一步建议", arrayRows(assessment.recommendations).join("；") || "-"]
      ])
    );
  }
  const aiSections = aiAnalysisSections(meta);
  if (aiSections.length) {
    sections.push("", "## AI 智能评估结论", `> ${AI_ANALYSIS_DISCLAIMER}`, "");
    aiSections.forEach((section) => {
      sections.push(`### ${section.title}`, section.lines.join("\n"), "");
    });
  }
  if (includeRealBusinessDetails && stabilityGroups.length) {
    sections.push(
      "",
      "## 行为组稳定性结果",
      mdTable(
        ["行为组", "计划用户", "在线峰值", "场景成功", "失败用户", "业务成功率(%)", "业务RPS", "业务P95(ms)", "模式"],
        stabilityGroups.map(stabilityGroupTableRow)
      )
    );
  }
  if (includeRealBusinessDetails && realBusinessScenarioMetricRows.length) {
    sections.push(
      "",
      "## 业务场景性能",
      mdTable(
        ["场景", "场景TPS", "完成", "失败", "成功率", "平均(ms)", "P95(ms)", "P99(ms)"],
        realBusinessScenarioMetricRows.map((row) => [row.scenarioName || "-", fixed(row.scenarioTps), row.completed ?? 0, row.failed ?? 0, `${fixed(Number(row.successRate || 0) * 100)}%`, fixed(row.avgMs), row.p95Ms ? fixed(row.p95Ms) : "-", row.p99Ms ? fixed(row.p99Ms) : "-"])
      )
    );
  }

  if (includeRealBusinessDetails && arrayRows(realBusinessReadyDiagnostics.reason_top).length) {
    sections.push(
      "",
      "## 隧道 Ready 失败归因",
      mdTable(
        ["可信度", "主要归因", "观测模式", "阶段", "原因", "次数"],
        arrayRows(realBusinessReadyDiagnostics.reason_top).map((row) => [realBusinessReadyDiagnostics.credibility?.level || "-", realBusinessReadyDiagnostics.credibility?.primary_domain || "-", realBusinessReadyDiagnostics.mode || "-", row.stage || "-", row.reason || "-", row.count ?? 0])
      )
    );
  }

  if (includeRealBusinessDetails && realBusinessAgentRows.length) {
    sections.push(
      "",
      "## 真实业务Agent贡献",
      mdTable(
        ["Agent", "状态", "分配并发", "完成/总用户", "Ready", "Ready率", "失败", "业务RPS", "业务P95", "错误"],
        realBusinessAgentRows.map((row) => [row.agent || "-", row.status || "-", row.plannedConcurrency ?? "-", `${row.completedUsers ?? 0}/${row.totalUsers ?? 0}`, row.readyClients ?? "-", `${fixed(row.readyRate)}%`, row.failedUsers ?? 0, fixed(row.businessRps), row.businessP95 ? `${fixed(row.businessP95)} ms` : "-", row.error || "-"])
      )
    );
  }
  if (includeRealBusinessDetails && realBusinessAttributionRows.length) {
    sections.push(
      "",
      "## 真实业务失败归因样本",
      mdTable(
        ["归因域", "阶段", "原因", "次数", "样本用户", "Namespace", "URL", "样本错误"],
        realBusinessAttributionRows.map((row) => [row.domain || "-", row.stage || "-", row.reason || "-", row.count ?? "-", row.sampleUser || row.sample_user || "-", row.sampleNamespace || row.sample_namespace || "-", row.sampleUrl || row.sample_url || "-", row.sampleError || row.sample_error || "-"])
      )
    );
  }

  if (metricRows.length) {
    sections.push(
      "",
      "## 性能指标解释与映射",
      mdTable(
        ["层级", "指标", "当前值", "口径", "数据来源", "解释", "口径限制"],
        metricRows.map((row) => [row.layer, row.metric, `${row.value}${row.unit ? ` ${row.unit}` : ""}`, row.sourceType, row.source, row.interpretation, row.limitation || "-"])
      )
    );
  }

  const ranking = controlErrorRanking(failures);
  if (ranking.length) {
    sections.push(
      "",
      "## 控制层错误排行榜",
      mdTable(["维度", "内容", "次数"], ranking.map((row) => [row.kind, row.name, row.count]))
    );
  }

  const businessRanking = businessErrorRanking(business);
  if (businessRanking.length) {
    sections.push(
      "",
      "## 业务层错误排行榜",
      mdTable(["维度", "内容", "次数"], businessRanking.map((row) => [row.kind, row.name, row.count]))
    );
  }

  const tunnelRanking = tunnelAnomalyRanking(tunnels);
  if (tunnelRanking.length) {
    sections.push(
      "",
      "## 隧道链路异常排行",
      mdTable(["维度", "内容", "数值"], tunnelRanking.map((row) => [row.kind, row.name, fixed(row.count, 3)]))
    );
  }

  sections.push(
    "",
    "## 控制层结果",
    mdTable(
      ["层级", "场景", "接口", "样本", "成功", "失败", "异常率", "TPS", "平均(ms)", "P95(ms)", "P99(ms)"],
      rows.map(controlResultCells)
    )
  );

  if (controlTrendPreview.length) {
    sections.push(
      "",
      "## 控制层趋势（最近30点）",
      mdTable(
        ["时间", "样本", "成功", "失败", "异常率", "TPS", "平均(ms)", "P95(ms)", "P99(ms)"],
        controlTrendPreview.map((row) => {
          const errorRate = Number(row.samples || 0) > 0 ? (Number(row.fail || 0) / Number(row.samples || 0)) * 100 : 0;
          return [row.at, row.samples, row.success, row.fail, `${fixed(errorRate, 4)}%`, row.tps, row.avgMs, controlLatencyText(row, row.p95), controlLatencyText(row, row.p99)];
        })
      )
    );
  }

  if (failures.length) {
    sections.push(
      "",
      "## 控制层失败明细",
      mdTable(
        ["失败接口", "错误类型", "错误信息", "次数"],
        controlFailurePreview.rows.map((row) => [row.label, row.errorType, row.errorMsg, row.count])
      ) + controlFailurePreview.note
    );
  }

  if (business.agents?.length) {
    sections.push(
      "",
      "## 业务层 Agent 统计",
      mdTable(
        ["Agent", "状态", "并发", "请求数", "成功", "失败", "成功率", "RPS", "平均(ms)", "P95(ms)", "下载Mbps", "连接峰值", "错误"],
        business.agents.map((row) => [row.agent, row.status, row.concurrency, row.total, row.success, row.fail, `${fixed(row.successRate * 100)}%`, fixed(row.rps), row.avgMs, pctText(row.p95Ms), fixed(row.downloadMbps), row.maxConnections, row.error || "-"])
      )
    );
  }

  if (businessRows.length) {
    sections.push(
      "",
      "## 业务层场景与接口结果",
      mdTable(
        ["类型", "名称", "请求数", "成功", "失败", "RPS", "P50(ms)", "平均(ms)", "P95(ms)", "P99(ms)", "上传Mbps", "下载Mbps"],
        businessRows.map(({ type, row }) => [type, row.name, row.count, row.success, row.fail, fixed(row.rps), row.p50Ms, row.avgMs, pctText(row.p95Ms), pctText(row.p99Ms), fixed(row.uploadMbps), fixed(row.downloadMbps)])
      )
    );
  }

  if (businessTrendPreview.length) {
    sections.push(
      "",
      "## 业务层趋势（最近30点）",
      mdTable(
        ["时间", "请求数", "成功", "失败", "RPS", "平均(ms)", "P95(ms)", "P99(ms)", "上传Mbps", "下载Mbps", "连接峰值", "新建连接/s"],
        businessTrendPreview.map((row) => [row.at, row.total, row.success, row.fail, fixed(row.rps), row.avgMs, pctText(row.p95Ms), pctText(row.p99Ms), fixed(row.uploadMbps), fixed(row.downloadMbps), row.maxConnections, row.newConnectionsPerSec])
      )
    );
  }

  if (business.failures?.length) {
    sections.push(
      "",
      "## 业务层失败样本",
      mdTable(
        ["时间", "用户", "场景", "接口", "HTTP", "错误类型", "错误信息", "缺失变量"],
        businessFailurePreview.rows.map((row) => [row.at, row.user, row.scenario, row.interface, row.statusCode, row.errorType, row.errorMsg, row.missingVars.join(", ") || "-"])
      ) + businessFailurePreview.note
    );
  }

  if (wireguard.auditRecords?.length) {
    const auditPreview = takeRows(wireguard.auditRecords, 100);
    sections.push(
      "",
      "## WireGuard 客户端策略合规与连通验收明细",
      mdTable(
        ["Agent", "客户端", "Namespace", "用户", "探测类型", "探测地址", "期望状态", "实际结果", "耗时(ms)", "判定", "异常信息"],
        auditPreview.rows.map((row) => [
          row.agent,
          `#${row.clientIndex}`,
          row.namespace,
          row.user || "-",
          row.targetType === "blocked" ? "阻断验证" : "放行验证",
          row.url,
          row.expected,
          row.status,
          row.latencyMs,
          row.passed ? "✅ 合规通过" : "❌ 违规/异常",
          row.error || "-"
        ])
      ) + auditPreview.note
    );
  }

  if (tunnels.length) {
    sections.push(
      "",
      "## 隧道链路采样明细",
      mdTable(
        ["采样时间", "状态", "Agent", "协议", "Server", "发送Mbps", "接收Mbps", "Retransmits", "Jitter(ms)", "丢包率(%)", "Lost/Total", "备注"],
        tunnelPreview.rows.map((row) => [
          row.final ? "最终汇总" : row.sampledAt || "-",
          row.status || (row.final ? "done" : "-"),
          row.agent,
          String(row.protocol || "").toUpperCase(),
          `${row.server}:${row.port}`,
          fixed(row.sentMbps),
          // interval 采样没有服务端回报的接收速率，写 0.00 会被当成「接收侧掉零」。
          row.receivedMbps === undefined ? "-" : fixed(row.receivedMbps),
          row.retransmits ?? "-",
          row.jitterMs === undefined ? "-" : fixed(row.jitterMs, 3),
          row.lossPercent === undefined ? "-" : fixed(row.lossPercent, 3),
          row.lostPackets === undefined ? "-" : `${row.lostPackets}/${row.packets ?? "-"}`,
          row.error || "完成"
        ])
      ) + tunnelPreview.note
    );
  }

  const monitoringStats = monitoringSeriesStats(meta.monitoring);
  if (meta.monitoringScreenshots?.length) {
    sections.push("", "## 资源监控截图", ...meta.monitoringScreenshots.map((image) => `![${mdCell(`${image.nodeId} · ${image.title}`)}](${image.dataUrl})`));
  }
  if (monitoringStats.length) {
    sections.push(
      "",
      "## 资源监控证据",
      `采集口径：${monitoringSummaryText(meta.monitoring)}。资源指标仅表达与性能结果的时间相关性，不自动判定根因。`,
      "",
      mdTable(
        ["节点", "指标", "采集源", "采样点", "平均", "最小", "最大", "单位"],
        monitoringStats.map((stat) => [stat.node, stat.metric, stat.source, stat.count, statValue(stat.average), statValue(stat.min), statValue(stat.max), stat.unit])
      )
    );
  }

  const caveats = meta.caveats?.length ? meta.caveats : buildReportCaveats(meta, tunnels);
  sections.push(
    "",
    "## 数据边界",
    "- Markdown 报告用于评审、结论撰写和交付底稿，不包含完整原始 iperf3 日志和业务请求/响应体。",
    "- 完整机器可解析数据请同时归档 JSON；需要 Excel 透视或横向对比时请导出 CSV；需要带图表的评审件请导出 HTML。"
  );
  if (caveats.length) {
    sections.push(
      "",
      "## 本次运行的测量限定",
      ...caveats.map((item) => `- ${item}`)
    );
  }

  return `${sections.join("\n")}\n`;
}

export function buildCsvReport(
  rows: LayeredResultRow[],
  failures: FailureDetail[],
  tunnels: TunnelReportRow[] = [],
  meta: ReportMeta = {},
  business: BusinessReportData = {},
  wireguard: WireGuardClientsReportData = {},
  controlTrend: ControlTrendReportPoint[] = []
): string {
  ({ rows, failures, meta, tunnels, business, wireguard, controlTrend } = scopeReportInput({ rows, failures, meta, tunnels, business, wireguard, controlTrend }));
  const sections: string[] = [];
  const metricRows = metricMappingRows(meta);
  const realBusinessCapacityRows = arrayRows(meta.realBusinessCapacity);
  const realBusinessAcceptance = objectValue(meta.realBusinessAcceptance);
  const assessment = objectValue(meta.assessment);
  const realBusinessAgentRows = arrayRows(meta.realBusinessAgents);
  const realBusinessReadyDiagnostics = objectValue(meta.realBusinessReadyDiagnostics);
  const realBusinessScenarioMetricRows = arrayRows(meta.realBusinessScenarioMetrics);
  const stabilityGroups = stabilityGroupRows(meta);
  const realBusinessAttributionRows = arrayRows(objectValue(meta.realBusinessAttribution).evidence || objectValue(meta.realBusinessAttribution).rows);
  const includeRealBusinessDetails = meta.scope !== "specialty" || meta.domain === "realBusiness";
  const diagnosticSections = reportDiagnosticSections(meta, rows, failures, business, wireguard, tunnels);
  sections.push(["section,key,value", ...metaRows(meta).map(([k, v]) => ["meta", csvCell(k), csvCell(v)].join(","))].join("\n"));
  if ((meta.acceptance || []).length) {
    sections.push([
      "acceptance_verdict,metric,target,target_unit,actual,state,rate,judged_at,agents,target_endpoint,headline,description,first_failure",
      ...meta.acceptance!.map((record) => [
        "acceptance_verdict",
        csvCell(record.metricLabel),
        csvCell(record.target),
        csvCell(record.unit),
        csvCell(record.actual === null ? "" : record.actual),
        csvCell(acceptanceStateLabel(record.state)),
        csvCell(acceptanceRate(record)),
        csvCell(record.judgedAt),
        csvCell((record.agents || []).join("/")),
        csvCell(record.targetEndpoint || ""),
        csvCell(record.headline),
        csvCell(record.description),
        csvCell(record.firstFailure || "")
      ].join(","))
    ].join("\n"));
    meta.acceptance!.forEach((record) => {
      if (!record.series?.length) return;
      sections.push([
        "acceptance_series,metric,series_title,time,value,unit",
        ...record.series.map((point) => [
          "acceptance_series",
          csvCell(record.metricLabel),
          csvCell(record.seriesTitle || record.metricLabel),
          csvCell(point.time),
          csvCell(point.value),
          csvCell(record.unit)
        ].join(","))
      ].join("\n"));
    });
  }
  if (includeRealBusinessDetails && realBusinessAcceptance.title) {
    sections.push([
      "real_business_acceptance,key,value",
      ["title", "recommended_capacity", "peak_concurrency", "max_ready_users", "business_capability", "failed_reasons", "next_actions"].map((key) => ["acceptance", csvCell(key), csvCell(key === "title" ? realBusinessAcceptance.title : key === "recommended_capacity" ? realBusinessAcceptance.recommendedCapacity : key === "peak_concurrency" ? realBusinessAcceptance.peakConcurrency : key === "max_ready_users" ? realBusinessAcceptance.maxReadyUsers : key === "business_capability" ? realBusinessAcceptance.businessCapability : key === "failed_reasons" ? arrayRows(realBusinessAcceptance.failedReasons).join("；") : arrayRows(realBusinessAcceptance.nextActions).join("；"))].join(",")).join("\n")
    ].join("\n"));
  }
  if (includeRealBusinessDetails && realBusinessCapacityRows.length) {
    sections.push([
      "real_business_capacity,name,value,status,detail",
      ...realBusinessCapacityRows.map((row) => [csvCell(row.name || ""), csvCell(row.value || ""), csvCell(row.status || ""), csvCell(row.detail || "")].join(","))
    ].join("\n"));
  }
  if (assessment.title || assessment.state) {
    sections.push([
      "assessment,key,value",
      ...([
        ["state", assessment.state || "inconclusive"],
        ["title", assessment.title || "无法判断"],
        ["confidence", assessment.confidence || "low"],
        ["limitations", arrayRows(assessment.limitations).join("；")],
        ["recommendations", arrayRows(assessment.recommendations).join("；")]
      ] as Array<[string, unknown]>).map(([key, value]) => ["assessment", csvCell(key), csvCell(value)].join(","))
    ].join("\n"));
  }
  const aiReport = objectValue(meta.aiAnalysis)?.report;
  if (aiReport?.summary) {
    const aiStored = objectValue(meta.aiAnalysis);
    const aiRows: Array<[string, unknown]> = [
      ["summary", aiReport.summary],
      ["confidence", aiReport.confidence || ""],
      ["data_quality", aiReport.data_quality || ""],
      ["model", aiStored.model || ""],
      ["analyzed_at", aiStored.analyzed_at || ""],
      ["disclaimer", AI_ANALYSIS_DISCLAIMER],
      ...arrayRows(aiReport.findings).map((finding, index) => [
        `finding_${index + 1}`,
        `[${finding.severity || "info"}] ${finding.title || ""}：${finding.detail || ""}（证据：${arrayRows(finding.evidence_refs).join(" ") || "-"}）`
      ] as [string, unknown]),
      ["limitations", arrayRows(aiReport.limitations).join("；")],
      ["recommendations", arrayRows(aiReport.recommendations).join("；")]
    ];
    sections.push([
      "ai_analysis,key,value",
      ...aiRows.map(([key, value]) => ["ai_analysis", csvCell(key), csvCell(value)].join(","))
    ].join("\n"));
  }
  if (includeRealBusinessDetails && stabilityGroups.length) {
    sections.push([
      "stability_group,name,planned_users,online_peak,scenario_success,failed_users,business_success_rate,business_rps,business_p95_ms,mode",
      ...stabilityGroups.map((group) => stabilityGroupTableRow(group).map(csvCell).join(","))
    ].join("\n"));
  }
  if (includeRealBusinessDetails && realBusinessScenarioMetricRows.length) {
    sections.push([
      "real_business_scenario_metric,scenario,tps,completed,failed,success_rate,avg_ms,p95_ms,p99_ms",
      ...realBusinessScenarioMetricRows.map((row) => [csvCell(row.scenarioName || ""), fixed(row.scenarioTps), row.completed ?? 0, row.failed ?? 0, fixed(Number(row.successRate || 0) * 100), fixed(row.avgMs), row.p95Ms ? fixed(row.p95Ms) : "", row.p99Ms ? fixed(row.p99Ms) : ""].join(","))
    ].join("\n"));
  }
  if (includeRealBusinessDetails && arrayRows(realBusinessReadyDiagnostics.reason_top).length) {
    sections.push([
      "real_business_ready,credibility,primary_domain,mode,stage,reason,count",
      ...arrayRows(realBusinessReadyDiagnostics.reason_top).map((row) => [csvCell(realBusinessReadyDiagnostics.credibility?.level || ""), csvCell(realBusinessReadyDiagnostics.credibility?.primary_domain || ""), csvCell(realBusinessReadyDiagnostics.mode || ""), csvCell(row.stage || ""), csvCell(row.reason || ""), row.count ?? 0].join(","))
    ].join("\n"));
  }
  if (includeRealBusinessDetails && realBusinessAgentRows.length) {
    sections.push([
      "real_business_agent,agent,status,planned_concurrency,total_users,completed_users,failed_users,ready_clients,ready_rate,business_rps,business_p95,error",
      ...realBusinessAgentRows.map((row) => [csvCell(row.agent || ""), csvCell(row.status || ""), row.plannedConcurrency ?? "", row.totalUsers ?? "", row.completedUsers ?? "", row.failedUsers ?? "", row.readyClients ?? "", fixed(row.readyRate), fixed(row.businessRps), fixed(row.businessP95), csvCell(row.error || "")].join(","))
    ].join("\n"));
  }
  if (includeRealBusinessDetails && realBusinessAttributionRows.length) {
    sections.push([
      "real_business_failure_attribution,domain,stage,reason,count,sample_user,sample_namespace,sample_url,sample_error,evidence_file",
      ...realBusinessAttributionRows.map((row) => [csvCell(row.domain || ""), csvCell(row.stage || ""), csvCell(row.reason || ""), row.count ?? "", csvCell(row.sampleUser || row.sample_user || ""), csvCell(row.sampleNamespace || row.sample_namespace || ""), csvCell(row.sampleUrl || row.sample_url || ""), csvCell(row.sampleError || row.sample_error || ""), csvCell(row.evidenceFile || row.evidence_file || "")].join(","))
    ].join("\n"));
  }
  if (metricRows.length) {
    sections.push([
      "metric_layer,metric,value,unit,source_type,source,formula,interpretation,limitation",
      ...metricRows.map((row) => [csvCell(row.layer), csvCell(row.metric), csvCell(row.value), csvCell(row.unit || ""), csvCell(row.sourceType), csvCell(row.source), csvCell(row.formula || ""), csvCell(row.interpretation), csvCell(row.limitation || "")].join(","))
    ].join("\n"));
  }
  sections.push(["capacity_conclusion,line", ...capacityConclusion(rows, tunnels, business, wireguard, meta).map((line) => ["capacity", csvCell(line)].join(","))].join("\n"));
  diagnosticSections.forEach((section) => {
    sections.push([`${section.key}_diagnostic,line`, ...section.lines.map((line) => ["diagnostic", csvCell(line)].join(","))].join("\n"));
  });
  const ranking = controlErrorRanking(failures);
  if (ranking.length) {
    sections.push([
      "control_error_ranking,kind,name,count",
      ...ranking.map((row) => ["ranking", csvCell(row.kind), csvCell(row.name), row.count].join(","))
    ].join("\n"));
  }
  const businessRanking = businessErrorRanking(business);
  if (businessRanking.length) {
    sections.push([
      "business_error_ranking,kind,name,count",
      ...businessRanking.map((row) => ["ranking", csvCell(row.kind), csvCell(row.name), row.count].join(","))
    ].join("\n"));
  }
  const tunnelRanking = tunnelAnomalyRanking(tunnels);
  if (tunnelRanking.length) {
    sections.push([
      "tunnel_anomaly_ranking,kind,name,value",
      ...tunnelRanking.map((row) => ["ranking", csvCell(row.kind), csvCell(row.name), fixed(row.count, 3)].join(","))
    ].join("\n"));
  }

  if (rows.length) {
    sections.push([
      "control_level,scenario,label,samples,success,fail,error_rate,tps,avg_ms,p95,p99",
      ...rows.map((row) => controlResultCells(row).map(csvCell).join(","))
    ].join("\n"));
  }
  if (failures.length) {
    sections.push([
      "control_failed_label,error_type,error_msg,count",
      ...failures.map((row) => [csvCell(row.label), csvCell(row.errorType), csvCell(row.errorMsg), row.count].join(","))
    ].join("\n"));
  }
  if (controlTrend.length) {
    // The percentile column is blanked for buckets whose percentile was hidden
    // in the UI, so an export cannot turn "not enough samples" into a number.
    sections.push([
      "control_trend_time,samples,success,fail,error_rate,tps,avg_ms,p95,p99,percentiles_hidden",
      ...controlTrend.map((row) => {
        const errorRate = Number(row.samples || 0) > 0 ? (Number(row.fail || 0) / Number(row.samples || 0)) * 100 : 0;
        const hidden = Boolean(row.latencyPercentilesHidden);
        return [
          csvCell(row.at),
          row.samples,
          row.success,
          row.fail,
          fixed(errorRate, 4),
          row.tps,
          row.avgMs,
          hidden ? "" : row.p95,
          hidden ? "" : row.p99,
          hidden ? "insufficient_samples" : ""
        ].join(",");
      })
    ].join("\n"));
  }
  if (business.agents?.length) {
    sections.push([
      "business_agent,status,concurrency,total,success,fail,success_rate,rps,avg_ms,p95_ms,p99_ms,upload_mbps,download_mbps,max_connections,error",
      ...business.agents.map((row) => [csvCell(row.agent), csvCell(row.status), row.concurrency, row.total, row.success, row.fail, fixed(row.successRate * 100), row.rps, row.avgMs, pctCsv(row.p95Ms), row.p99Ms, row.uploadMbps, row.downloadMbps, row.maxConnections, csvCell(row.error)].join(","))
    ].join("\n"));
  }
  const businessRows = [
    ...(business.scenarios || []).map((row) => ["scenario", row] as const),
    ...(business.interfaces || []).map((row) => ["interface", row] as const)
  ];
  if (businessRows.length) {
    sections.push([
      "business_type,name,count,success,fail,rps,p50_ms,avg_ms,p95_ms,p99_ms,upload_mbps,download_mbps",
      ...businessRows.map(([type, row]) => [csvCell(type), csvCell(row.name), row.count, row.success, row.fail, row.rps, row.p50Ms, row.avgMs, pctCsv(row.p95Ms), pctCsv(row.p99Ms), row.uploadMbps, row.downloadMbps].join(","))
    ].join("\n"));
  }
  if (business.trend?.length) {
    sections.push([
      "business_trend_time,total,success,fail,rps,avg_ms,p95_ms,p99_ms,upload_mbps,download_mbps,max_connections,new_connections_per_sec",
      ...business.trend.map((row) => [csvCell(row.at), row.total, row.success, row.fail, row.rps, row.avgMs, pctCsv(row.p95Ms), pctCsv(row.p99Ms), row.uploadMbps, row.downloadMbps, row.maxConnections, row.newConnectionsPerSec].join(","))
    ].join("\n"));
  }
  if (business.failures?.length) {
    sections.push([
      "business_time,user,scenario,interface,status_code,error_type,error_msg,request,response,missing_vars",
      ...business.failures.map((row) => [csvCell(row.at), csvCell(row.user), csvCell(row.scenario), csvCell(row.interface), row.statusCode, csvCell(row.errorType), csvCell(row.errorMsg), csvCell(row.request), csvCell(row.response), csvCell(row.missingVars.join("|"))].join(","))
    ].join("\n"));
  }
  if (wireguard.auditRecords?.length) {
    sections.push([
      "wireguard_audit_agent,client_index,namespace,user,target_type,url,expected,status,http_status,latency_ms,passed,error",
      ...wireguard.auditRecords.map((row) => [
        csvCell(row.agent),
        row.clientIndex,
        csvCell(row.namespace),
        csvCell(row.user || ""),
        csvCell(row.targetType),
        csvCell(row.url),
        csvCell(row.expected),
        csvCell(row.status),
        row.httpStatus ?? "",
        row.latencyMs,
        row.passed ? "true" : "false",
        csvCell(row.error || "")
      ].join(","))
    ].join("\n"));
  }
  if (tunnels.length) {
    sections.push([
      "tunnel_sample_time,status,final,job_id,agent,protocol,server,port,duration_sec,sent_mbps,received_mbps,retransmits,jitter_ms,loss_percent,lost_packets,packets,error",
      ...tunnels.map((row) => [csvCell(row.sampledAt || ""), csvCell(row.status || ""), row.final ? "true" : "false", csvCell(row.jobId || ""), csvCell(row.agent), csvCell(row.protocol), csvCell(row.server), row.port, row.durationSec, row.sentMbps, row.receivedMbps ?? "", row.retransmits ?? "", row.jitterMs ?? "", row.lossPercent ?? "", row.lostPackets ?? "", row.packets ?? "", csvCell(row.error || "")].join(","))
    ].join("\n"));
  }
  const monitoringStats = monitoringSeriesStats(meta.monitoring);
  if (monitoringStats.length) {
    sections.push([
      "monitoring_series,node,metric,source,samples,average,min,max,unit",
      ...monitoringStats.map((stat) => ["monitoring", csvCell(stat.node), csvCell(stat.metric), csvCell(stat.source), stat.count, csvCell(statValue(stat.average)), csvCell(statValue(stat.min)), csvCell(statValue(stat.max)), csvCell(stat.unit)].join(","))
    ].join("\n"));
    sections.push([
      "monitoring_sample_at,node,metric,value,unit",
      ...monitoringSamples(meta.monitoring).map((sample) => [csvCell(sample.at), csvCell(sample.node), csvCell(sample.metric), csvCell(statValue(sample.value, 4)), csvCell(sample.unit)].join(","))
    ].join("\n"));
  }
  return sections.join("\n\n");
}

export function buildJsonReport(
  rows: LayeredResultRow[],
  failures: FailureDetail[],
  meta: ReportMeta,
  tunnels: TunnelReportRow[] = [],
  business: BusinessReportData = {},
  wireguard: WireGuardClientsReportData = {},
  controlTrend: ControlTrendReportPoint[] = []
): string {
  ({ rows, failures, meta, tunnels, business, wireguard, controlTrend } = scopeReportInput({ rows, failures, meta, tunnels, business, wireguard, controlTrend }));
  const diagnosticSections = reportDiagnosticSections(meta, rows, failures, business, wireguard, tunnels);
  const diagnosticMap = Object.fromEntries(diagnosticSections.map((section) => [section.key, section.lines]));
  const includeRealBusinessDetails = meta.scope !== "specialty" || meta.domain === "realBusiness";
  const scopedMetricMappings = metricMappingRows(meta);
  return JSON.stringify({
    meta: { generatedAt: new Date().toISOString(), ...meta, metricMappings: scopedMetricMappings },
    caveats: meta.caveats?.length ? meta.caveats : buildReportCaveats(meta, tunnels),
    capacityConclusion: capacityConclusion(rows, tunnels, business, wireguard, meta),
    diagnostics: diagnosticMap,
    controlDiagnostics: diagnosticMap.control || [],
    controlErrorRanking: controlErrorRanking(failures),
    businessDiagnostics: diagnosticMap.business || diagnosticMap.real_business_business || [],
    businessErrorRanking: businessErrorRanking(business),
    wireGuardClientDiagnostics: diagnosticMap.wireguard || diagnosticMap.real_business_wireguard || [],
    tunnelDiagnostics: diagnosticMap.tunnel || [],
    tunnelAnomalyRanking: tunnelAnomalyRanking(tunnels),
    metricMappings: scopedMetricMappings,
    stabilityGroups: includeRealBusinessDetails ? stabilityGroupRows(meta) : [],
    realBusinessAcceptance: includeRealBusinessDetails ? objectValue(meta.realBusinessAcceptance) : {},
    assessment: objectValue(meta.assessment),
    aiAnalysis: objectValue(meta.aiAnalysis),
    controlRows: rows,
    controlFailures: failures,
    controlTrend,
    business,
    wireguard,
    tunnelRows: tunnels
  }, null, 2);
}

export function buildHtmlReport(
  rows: LayeredResultRow[],
  failures: FailureDetail[],
  meta: ReportMeta,
  tunnels: TunnelReportRow[] = [],
  business: BusinessReportData = {},
  wireguard: WireGuardClientsReportData = {},
  controlTrend: ControlTrendReportPoint[] = []
): string {
  ({ rows, failures, meta, tunnels, business, wireguard, controlTrend } = scopeReportInput({ rows, failures, meta, tunnels, business, wireguard, controlTrend }));
  const metaTableRows = metaRows(meta).map(([key, value]) => `<tr><th>${htmlCell(key)}</th><td>${htmlCell(value)}</td></tr>`).join("");
  const conclusionRows = capacityConclusion(rows, tunnels, business, wireguard, meta).map((line) => `<li>${htmlCell(line)}</li>`).join("");
  const diagnosticSections = reportDiagnosticSections(meta, rows, failures, business, wireguard, tunnels);
  const diagnosticHtml = diagnosticSections.map((section) => `<h2>${htmlCell(section.title)}</h2><ul class="conclusion">${section.lines.map((line) => `<li>${htmlCell(line)}</li>`).join("")}</ul>`).join("");
  const acceptanceVerdicts = meta.acceptance || [];
  const acceptanceOverviewRows = acceptanceVerdicts.map((record) =>
    `<tr><td>${htmlCell(record.metricLabel)}</td><td>${htmlCell(`${record.target} ${record.unit}`)}</td><td>${htmlCell(record.actual === null ? "-" : `${record.actual} ${record.unit}`)}</td><td>${htmlCell(acceptanceStateLabel(record.state))}</td><td>${htmlCell(acceptanceRate(record))}</td><td>${htmlCell(record.description || "-")}</td></tr>`
  ).join("");
  const acceptanceDetailHtml = acceptanceVerdicts.map((record) =>
    `<h3>${htmlCell(record.metricLabel)}</h3><ul class="conclusion"><li>${htmlCell(record.headline)}</li><li>目标 ${htmlCell(`${record.target} ${record.unit}`)}，实测 ${htmlCell(record.actual === null ? "-" : `${record.actual} ${record.unit}`)}，达成率 ${htmlCell(acceptanceRate(record))}</li><li>${htmlCell(record.description || "-")}</li>${record.firstFailure ? `<li>首个失败样本：${htmlCell(record.firstFailure)}</li>` : ""}<li>判定时间：${htmlCell(record.judgedAt)}</li></ul>`
  ).join("");
  const reportCaveats = meta.caveats?.length ? meta.caveats : buildReportCaveats(meta, tunnels);
  const caveatsHtml = reportCaveats.length
    ? `<h2>本次运行的测量限定</h2><ul class="conclusion">${reportCaveats.map((item) => `<li>${htmlCell(item)}</li>`).join("")}</ul>`
    : "";
  const includeRealBusinessDetails = meta.scope !== "specialty" || meta.domain === "realBusiness";
  const includeControl = meta.scope !== "specialty" || meta.domain === "control";
  const hasClientBusinessResults = meta.domain === "wireguard" && Number(business.summary?.total_requests || 0) > 0;
  const includeBusiness = meta.scope !== "specialty" || meta.domain === "business" || meta.domain === "realBusiness" || hasClientBusinessResults;
  const includeWireguard = meta.scope !== "specialty" || meta.domain === "wireguard" || meta.domain === "realBusiness";
  const includeTunnel = meta.scope !== "specialty" || meta.domain === "tunnel";
  const rankingRows = controlErrorRanking(failures).map((row) => `<tr><td>${htmlCell(row.kind)}</td><td>${htmlCell(row.name)}</td><td>${row.count}</td></tr>`).join("");
  const businessRankingRows = businessErrorRanking(business).map((row) => `<tr><td>${htmlCell(row.kind)}</td><td>${htmlCell(row.name)}</td><td>${row.count}</td></tr>`).join("");
  const tunnelRankingRows = tunnelAnomalyRanking(tunnels).map((row) => `<tr><td>${htmlCell(row.kind)}</td><td>${htmlCell(row.name)}</td><td>${fixed(row.count, 3)}</td></tr>`).join("");
  const metricRows = metricMappingRows(meta).map((row) => `<tr><td>${htmlCell(row.layer)}</td><td>${htmlCell(row.metric)}</td><td>${htmlCell(`${row.value}${row.unit ? ` ${row.unit}` : ""}`)}</td><td>${htmlCell(row.sourceType)}</td><td>${htmlCell(row.source)}</td><td>${htmlCell(row.interpretation)}</td><td>${htmlCell(row.limitation || "-")}</td></tr>`).join("");
  const realBusinessAcceptance = objectValue(meta.realBusinessAcceptance);
  const realBusinessAcceptanceRows = realBusinessAcceptance.title ? [
    ["结论", realBusinessAcceptance.title],
    ["推荐容量", realBusinessAcceptance.recommendedCapacity || "-"],
    ["峰值并发", realBusinessAcceptance.peakConcurrency || "-"],
    ["最大Ready", realBusinessAcceptance.maxReadyUsers || "-"],
    ["业务能力", realBusinessAcceptance.businessCapability || "-"],
    ["风险原因", arrayRows(realBusinessAcceptance.failedReasons).join("；") || "-"],
    ["下一轮建议", arrayRows(realBusinessAcceptance.nextActions).join("；") || "-"]
  ].map((row) => `<tr><td>${htmlCell(row[0])}</td><td>${htmlCell(row[1])}</td></tr>`).join("") : "";
  const assessment = objectValue(meta.assessment);
  const assessmentRows = assessment.title || assessment.state ? [
    ["状态", assessment.state || "inconclusive"],
    ["结论", assessment.title || "无法判断"],
    ["置信度", assessment.confidence || "low"],
    ["限制条件", arrayRows(assessment.limitations).join("；") || "-"],
    ["下一步建议", arrayRows(assessment.recommendations).join("；") || "-"]
  ].map((row) => `<tr><td>${htmlCell(row[0])}</td><td>${htmlCell(row[1])}</td></tr>`).join("") : "";
  const aiSections = aiAnalysisSections(meta);
  const aiAnalysisHtml = aiSections.length
    ? `<h2>AI 智能评估结论</h2><p class="report-note">${htmlCell(AI_ANALYSIS_DISCLAIMER)}</p>${aiSections.map((section) => `<h3>${htmlCell(section.title)}</h3><ul class="conclusion">${section.lines.map((line) => `<li>${htmlCell(line.trim())}</li>`).join("")}</ul>`).join("")}`
    : "";
  const realBusinessCapacityRows = arrayRows(meta.realBusinessCapacity).map((row) => `<tr><td>${htmlCell(row.name || "-")}</td><td>${htmlCell(row.value || "-")}</td><td>${htmlCell(row.status || "-")}</td><td>${htmlCell(row.detail || "-")}</td></tr>`).join("");
  const realBusinessScenarioMetricRows = arrayRows(meta.realBusinessScenarioMetrics).map((row) => `<tr><td>${htmlCell(row.scenarioName || "-")}</td><td>${fixed(row.scenarioTps)}</td><td>${row.completed ?? 0}</td><td>${row.failed ?? 0}</td><td>${fixed(Number(row.successRate || 0) * 100)}%</td><td>${fixed(row.avgMs)}</td><td>${row.p95Ms ? fixed(row.p95Ms) : "-"}</td><td>${row.p99Ms ? fixed(row.p99Ms) : "-"}</td></tr>`).join("");
  const stabilityGroups = stabilityGroupRows(meta);
  const stabilityGroupTableRows = stabilityGroups.map((group) => `<tr>${stabilityGroupTableRow(group).map((cell) => `<td>${htmlCell(cell)}</td>`).join("")}</tr>`).join("");
  const realBusinessReadyDiagnostics = objectValue(meta.realBusinessReadyDiagnostics);
  const realBusinessReadyRows = arrayRows(realBusinessReadyDiagnostics.reason_top).map((row) => `<tr><td>${htmlCell(realBusinessReadyDiagnostics.credibility?.level || "-")}</td><td>${htmlCell(realBusinessReadyDiagnostics.credibility?.primary_domain || "-")}</td><td>${htmlCell(realBusinessReadyDiagnostics.mode || "-")}</td><td>${htmlCell(row.stage || "-")}</td><td>${htmlCell(row.reason || "-")}</td><td>${row.count ?? 0}</td></tr>`).join("");
  const realBusinessAgentRows = arrayRows(meta.realBusinessAgents).map((row) => `<tr><td>${htmlCell(row.agent || "-")}</td><td>${htmlCell(row.status || "-")}</td><td>${row.plannedConcurrency ?? "-"}</td><td>${row.completedUsers ?? 0}/${row.totalUsers ?? 0}</td><td>${row.readyClients ?? "-"}</td><td>${fixed(row.readyRate)}%</td><td>${row.failedUsers ?? 0}</td><td>${fixed(row.businessRps)}</td><td>${row.businessP95 ? `${fixed(row.businessP95)} ms` : "-"}</td><td>${htmlCell(row.error || "-")}</td></tr>`).join("");
  const realBusinessAttributionRows = arrayRows(objectValue(meta.realBusinessAttribution).evidence || objectValue(meta.realBusinessAttribution).rows).map((row) => `<tr><td>${htmlCell(row.domain || "-")}</td><td>${htmlCell(row.stage || "-")}</td><td>${htmlCell(row.reason || "-")}</td><td>${row.count ?? "-"}</td><td>${htmlCell(row.sampleUser || row.sample_user || "-")}</td><td>${htmlCell(row.sampleNamespace || row.sample_namespace || "-")}</td><td>${htmlCell(row.sampleUrl || row.sample_url || "-")}</td><td>${htmlCell(row.sampleError || row.sample_error || "-")}</td></tr>`).join("");
  const controlRows = rows.map((row) => `<tr class="${htmlCell(row.level)}">${controlResultCells(row).map((cell) => `<td>${htmlCell(cell)}</td>`).join("")}</tr>`).join("");
  const controlFailureRows = failures.map((row) => `<tr><td>${htmlCell(row.label)}</td><td>${htmlCell(row.errorType)}</td><td>${htmlCell(row.errorMsg)}</td><td>${row.count}</td></tr>`).join("");
  const businessAgentRows = (business.agents || []).map((row) => `<tr><td>${htmlCell(row.agent)}</td><td>${htmlCell(row.status)}</td><td>${row.concurrency}</td><td>${row.total}</td><td>${row.success}</td><td>${row.fail}</td><td>${fixed(row.successRate * 100)}%</td><td>${fixed(row.rps)}</td><td>${row.avgMs}</td><td>${pctText(row.p95Ms)}</td><td>${fixed(row.downloadMbps)}</td><td>${row.maxConnections}</td><td>${htmlCell(row.error || "-")}</td></tr>`).join("");
  const businessRows = [
    ...(business.scenarios || []).map((row) => ({ type: "场景", row })),
    ...(business.interfaces || []).map((row) => ({ type: "接口", row }))
  ].map(({ type, row }) => `<tr><td>${type}</td><td>${htmlCell(row.name)}</td><td>${row.count}</td><td>${row.success}</td><td>${row.fail}</td><td>${fixed(row.rps)}</td><td>${row.p50Ms}</td><td>${row.avgMs}</td><td>${pctText(row.p95Ms)}</td><td>${pctText(row.p99Ms)}</td><td>${fixed(row.uploadMbps)}</td><td>${fixed(row.downloadMbps)}</td></tr>`).join("");
  const businessFailureTable = previewTable(
    ["用户", "场景", "接口", "HTTP", "错误类型", "错误信息"],
    business.failures || [],
    20,
    (row) => `<tr><td>${htmlCell(row.user)}</td><td>${htmlCell(row.scenario)}</td><td>${htmlCell(row.interface)}</td><td>${row.statusCode}</td><td>${htmlCell(row.errorType)}</td><td>${htmlCell(row.errorMsg)}</td></tr>`
  );
  const wireGuardTable = previewTable(
    ["Agent", "序号", "用户", "状态", "配置验收", "握手", "RX/TX(MB)", "告警"],
    wireguard.clients || [],
    24,
    (row) => `<tr><td>${htmlCell(row.agent)}</td><td>${row.index}</td><td>${htmlCell(row.username || "-")}</td><td>${row.ready ? "Ready" : "检查中"}</td><td>${row.namespaceExists ? "Y" : "N"}/${row.interfaceExists ? "Y" : "N"}/${row.addressConfigured ? "Y" : "N"}/${row.routesConfigured || 0}/${row.peerConfigured ? "Y" : "N"}</td><td>${row.latestHandshakeAgeSec === undefined ? "未握手" : `${Math.round(Number(row.latestHandshakeAgeSec))}s前`}</td><td>${fixed(Number(row.transferRxBytes || 0) / 1024 / 1024, 2)}/${fixed(Number(row.transferTxBytes || 0) / 1024 / 1024, 2)}</td><td>${htmlCell(row.error || (row.warnings || []).join("；") || "-")}</td></tr>`
  );
  const wireGuardAuditTable = previewTable(
    ["Agent", "客户端", "Namespace", "用户", "类型", "探测地址", "期望", "实际结果", "耗时(ms)", "判定", "异常信息"],
    wireguard.auditRecords || [],
    40,
    (row) => `<tr><td>${htmlCell(row.agent)}</td><td>#${row.clientIndex}</td><td>${htmlCell(row.namespace)}</td><td>${htmlCell(row.user || "-")}</td><td>${row.targetType === "blocked" ? "阻断验证" : "放行验证"}</td><td>${htmlCell(row.url)}</td><td>${htmlCell(row.expected)}</td><td>${htmlCell(row.status)}</td><td>${row.latencyMs}</td><td>${row.passed ? "✅ 合规" : "❌ 异常"}</td><td>${htmlCell(row.error || "-")}</td></tr>`
  );
  const tunnelTable = previewTable(
    ["采样时间", "状态", "Agent", "Server", "发送Mbps", "接收Mbps", "丢包率(%)", "Jitter(ms)", "Retransmits", "备注"],
    tunnels,
    60,
    (row) => `<tr><td>${htmlCell(row.final ? "最终汇总" : row.sampledAt || "-")}</td><td>${htmlCell(row.status || (row.final ? "done" : "-"))}</td><td>${htmlCell(row.agent)}</td><td>${htmlCell(row.server)}:${row.port}</td><td>${fixed(row.sentMbps)}</td><td>${row.receivedMbps === undefined ? "-" : fixed(row.receivedMbps)}</td><td>${row.lossPercent === undefined ? "-" : fixed(row.lossPercent, 3)}</td><td>${row.jitterMs === undefined ? "-" : fixed(row.jitterMs, 3)}</td><td>${row.retransmits ?? "-"}</td><td>${htmlCell(row.error || "完成")}</td></tr>`
  );
  const overviewHtml = reportOverviewKpis(rows, meta);
  const anomalyHtml = reportAnomalyHtml(rows, failures);
  const controlTrendFigures = includeControl ? trendReportFigures(controlTrend) : [];
  const controlTrendHtml = controlTrendFigures.length
    ? `<h2>控制层性能趋势</h2><p class="report-note">趋势图直接基于本任务状态轮询结果生成，时间轴与压测阶段保持一致；资源曲线见后续监控章节。</p><div class="chart-grid">${controlTrendFigures.map((figure) => figure.svg).join("")}</div>`
    : includeControl
      ? `<h2>控制层性能趋势</h2><p class="report-note">当前报告输入未包含 controlTrend 时间序列，无法绘制吞吐、并发和响应时间趋势；请从执行任务结果页导出，或在历史记录中保存逐时间桶采样。</p>`
      : "";
  const monitoringChartsHtml = resourceCharts(meta.monitoring) || monitoringScreenshotHtml(meta);

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>${htmlCell(meta.scope === "composite" ? "SDP 综合性能评估报告" : `SDP ${meta.domainLabel || "专项"}性能报告`)}</title>
  <style>
    @page{size:A4;margin:14mm}
    *{box-sizing:border-box}
    :root{--ink:#172033;--muted:#667085;--line:#dbe3ee;--soft:#f6f8fb;--blue:#2563eb;--green:#15803d;--red:#b42318;--amber:#b45309}
    body{font-family:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",Arial,sans-serif;margin:0;padding:28px 18px;color:var(--ink);background:#e9eef5;line-height:1.6;font-size:14px}
    .report{max-width:1120px;margin:0 auto;padding:36px 44px 48px;background:#fff;border-radius:6px;box-shadow:0 12px 30px rgba(15,23,42,.08)}
    .report-header{padding:4px 0 22px;margin-bottom:4px;border-bottom:3px solid #172033}
    .report-eyebrow{color:var(--blue);font-size:11px;font-weight:700;letter-spacing:.12em;margin-bottom:8px}
    h1{font-size:28px;line-height:1.25;margin:0 0 10px;color:#101828;letter-spacing:-.01em}
    .report-meta-line{display:flex;flex-wrap:wrap;gap:6px 16px;color:var(--muted);font-size:12px}
    .status-badge{display:inline-block;padding:1px 8px;border-radius:999px;background:#ecfdf3;color:var(--green);font-weight:600}
    h2{font-size:20px;line-height:1.3;margin:34px 0 14px;padding-bottom:8px;border-bottom:2px solid #e4e7ec;color:#101828;break-after:avoid;page-break-after:avoid}
    h3{font-size:15px;line-height:1.4;margin:22px 0 10px;color:#344054;break-after:avoid;page-break-after:avoid}
    .meta{color:var(--muted);margin-bottom:16px}
    .conclusion{background:#f8fafc;border:1px solid var(--line);border-left:4px solid var(--blue);border-radius:8px;padding:14px 18px;margin:0 0 18px}
    .conclusion li{margin:4px 0}
    .alert-box{border:1px solid #fedf89;border-left:4px solid #f79009;border-radius:8px;background:#fffaeb;padding:12px 16px;margin:0 0 18px}
    .alert-box strong{display:block;margin-bottom:4px;color:#93370d}.alert-box ul{margin:0;padding-left:18px}
    .kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:0 0 20px}
    .kpi-card{min-width:0;padding:13px 14px;border:1px solid var(--line);border-top:3px solid #98a2b3;border-radius:8px;background:#fff}
    .kpi-card span,.kpi-card small{display:block;color:var(--muted);font-size:12px}.kpi-card strong{display:block;margin:4px 0;color:#101828;font-size:22px;line-height:1.2;font-variant-numeric:tabular-nums}
    .kpi-card.positive{border-top-color:#12b76a}.kpi-card.warning{border-top-color:#f79009}.kpi-card.negative{border-top-color:#f04438}
    table{border-collapse:collapse;width:100%;font-size:13px;margin:0 0 20px;table-layout:auto}
    th,td{border:1px solid var(--line);padding:8px 9px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
    th{background:#eef3f9;font-weight:600;white-space:nowrap;color:#344054}
    tbody tr:nth-child(even){background:#fbfcfe}
    tr.overall{font-weight:700;background:#eef6ff} tr.scenario{font-weight:700;background:#f7fafc}
    thead{display:table-header-group} tr{break-inside:avoid;page-break-inside:avoid}
    .table-scroll{width:100%;overflow-x:auto}.monitoring-summary{min-width:640px}.monitoring-summary td:nth-child(2){white-space:nowrap;overflow-wrap:normal}
    .monitoring-overview{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:0 0 12px}
    .monitoring-overview>div{padding:10px 12px;border:1px solid #e4e7ec;border-radius:8px;background:#f8fafc;font-size:12px}
    .monitoring-overview strong,.monitoring-overview span{display:block}.monitoring-overview strong{color:var(--muted);font-size:11px;font-weight:500}.monitoring-overview span{margin-top:3px;font-size:16px;font-weight:600;color:#101828}
    .monitoring-node-section{margin:0 0 24px}.monitoring-node-section h3{margin-top:18px}
    .monitoring-comparison td .monitor-value-main{display:block;font-weight:600;color:#101828}.monitoring-comparison td .monitor-value-sub{display:block;color:var(--muted);font-size:12px}
    .report-note,.preview-note{color:var(--muted);font-size:12px;margin:0 0 12px}.preview-note{padding:8px 10px;background:#f8fafc;border-left:3px solid #98a2b3}
    pre{white-space:pre-wrap;max-width:420px;margin:0;font-family:Consolas,monospace;font-size:12px;overflow-wrap:anywhere}
    figure{margin:0}.chart-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:0 0 20px}
    .chart-card{min-width:0;margin:0;padding:12px;border:1px solid var(--line);border-radius:8px;background:#fff;font-size:13px;break-inside:avoid;page-break-inside:avoid}
    .chart-card h3{font-size:14px;margin:0 0 8px;color:#101828}.chart-card figcaption{font-size:13px;font-weight:600;margin-bottom:8px;color:#344054}
    .chart-card img{display:block;width:auto;max-width:100%;max-height:420px;height:auto;margin:0 auto}
    .chart-legend{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:#475467}
    svg{display:block;width:100%;height:auto}.axis{stroke:#94a3b8;stroke-width:1} text{font-size:12px;fill:#475467}
    @media print{body{padding:0;background:#fff}.report{max-width:none;padding:0;box-shadow:none}.chart-grid{grid-template-columns:1fr}.chart-card{background:#fff;break-inside:avoid;page-break-inside:avoid}figure{break-inside:avoid;page-break-inside:avoid}a{color:inherit;text-decoration:none}h2,h3{break-after:avoid;page-break-after:avoid}}
    @media screen and (max-width:820px){body{padding:12px}.report{padding:24px 18px}.kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.monitoring-overview{grid-template-columns:repeat(2,minmax(0,1fr))}.chart-grid{grid-template-columns:1fr}}
  </style>
</head>
<body>
<main class="report">
  <header class="report-header">
    <div class="report-eyebrow">SDP PERFORMANCE REPORT · ${htmlCell(meta.domainLabel || meta.domain || "专项")}</div>
    <h1>${htmlCell(meta.scope === "composite" ? "SDP 综合性能评估报告" : `SDP ${meta.domainLabel || "专项"}性能报告`)}</h1>
    <div class="report-meta-line"><span>报告生成时间：${htmlCell(meta.generatedAt || new Date().toLocaleString())}</span><span>任务 ID：${htmlCell(meta.jobId || "-")}</span><span class="status-badge">状态：${htmlCell(meta.status || "-")}</span></div>
  </header>
  ${overviewHtml}
  ${anomalyHtml}
  <h2>容量结论</h2>
  <ul class="conclusion">${conclusionRows}</ul>
  ${acceptanceVerdicts.length ? `<h2>验收目标对照</h2><table><thead><tr><th>验收项</th><th>目标</th><th>实测</th><th>结论</th><th>达成率</th><th>判定说明</th></tr></thead><tbody>${acceptanceOverviewRows}</tbody></table>${acceptanceDetailHtml}` : ""}
  ${caveatsHtml}
  ${diagnosticHtml}
  <h2>测试信息</h2>
  <table><tbody>${metaTableRows}</tbody></table>
  ${includeRealBusinessDetails && realBusinessAcceptanceRows ? `<h2>真实业务验收结论</h2>${table(["项目", "内容"], realBusinessAcceptanceRows)}` : ""}
  ${assessmentRows ? `<h2>统一验收评估</h2>${table(["项目", "内容"], assessmentRows)}` : ""}
  ${aiAnalysisHtml}
  ${includeRealBusinessDetails && realBusinessCapacityRows ? `<h2>真实业务容量评估</h2>${table(["评估项", "结论值", "状态", "解释"], realBusinessCapacityRows)}` : ""}
  ${includeRealBusinessDetails && stabilityGroupTableRows ? `<h2>行为组稳定性结果</h2>${table(["行为组", "计划用户", "在线峰值", "场景成功", "失败用户", "业务成功率(%)", "业务RPS", "业务P95(ms)", "模式"], stabilityGroupTableRows)}` : ""}
  ${includeRealBusinessDetails && realBusinessScenarioMetricRows ? `<h2>业务场景性能</h2>${table(["场景", "场景TPS", "完成", "失败", "成功率", "平均(ms)", "P95(ms)", "P99(ms)"], realBusinessScenarioMetricRows)}` : ""}
  ${includeRealBusinessDetails && realBusinessReadyRows ? `<h2>隧道 Ready 失败归因</h2>${table(["可信度", "主要归因", "观测模式", "阶段", "原因", "次数"], realBusinessReadyRows)}` : ""}
  ${includeRealBusinessDetails && realBusinessAgentRows ? `<h2>真实业务Agent贡献</h2>${table(["Agent", "状态", "分配并发", "完成/总用户", "Ready", "Ready率", "失败", "业务RPS", "业务P95", "错误"], realBusinessAgentRows)}` : ""}
  ${includeRealBusinessDetails && realBusinessAttributionRows ? `<h2>真实业务失败归因样本</h2>${table(["归因域", "阶段", "原因", "次数", "样本用户", "Namespace", "URL", "样本错误"], realBusinessAttributionRows)}` : ""}
  ${metricRows ? `<details style="margin: 16px 0; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px 14px; background: #fafafa;"><summary style="cursor: pointer; font-weight: 600; color: #374151;">📖 性能指标口径与来源映射（参考定义）</summary><div style="margin-top: 10px;">${table(["层级", "指标", "当前值", "口径", "数据来源", "解释", "口径限制"], metricRows)}</div></details>` : ""}
  ${includeControl ? `<h2>控制层结果</h2>${controlRows ? table(["层级", "场景", "接口", "样本", "成功", "失败", "异常率", "TPS", "平均(ms)", "P95(ms)", "P99(ms)"], controlRows) : "<p>当前报告没有控制层压测结果。</p>"}${controlTrendHtml}${rankingRows ? `<h2>控制层错误排行榜</h2>${table(["维度", "内容", "次数"], rankingRows)}` : ""}${controlFailureRows ? `<h2>控制层失败明细</h2>${table(["失败接口", "错误类型", "错误信息", "次数"], controlFailureRows)}` : ""}` : ""}
  ${monitoringChartsHtml}
  ${monitoringEvidence(meta.monitoring)}
  ${includeBusiness ? `${businessAgentRows ? `<h2>业务层 Agent 统计</h2>${table(["Agent", "状态", "并发", "请求数", "成功", "失败", "成功率", "RPS", "平均(ms)", "P95(ms)", "下载Mbps", "连接峰值", "错误"], businessAgentRows)}` : ""}${businessRows ? `<h2>业务层场景与接口结果</h2>${table(["类型", "名称", "请求数", "成功", "失败", "RPS", "P50(ms)", "平均(ms)", "P95(ms)", "P99(ms)", "上传Mbps", "下载Mbps"], businessRows)}` : ""}${businessRankingRows ? `<h2>业务层错误排行榜</h2>${table(["维度", "内容", "次数"], businessRankingRows)}` : ""}${businessFailureTable ? `<h2>业务层失败样本</h2>${businessFailureTable}` : ""}` : ""}
  ${includeWireguard && wireGuardTable ? `<h2>WireGuard 客户端池健康验收</h2>${wireGuardTable}` : ""}
  ${includeWireguard && wireguard.auditRecords?.length && wireGuardAuditTable ? `<h2>客户端策略合规与连通验收明细</h2>${wireGuardAuditTable}` : ""}
  ${includeTunnel && tunnelRankingRows ? `<h2>隧道链路异常排行</h2>${table(["维度", "内容", "数值"], tunnelRankingRows)}` : ""}
  ${includeTunnel && tunnelTable ? `<h2>隧道链路采样明细</h2>${tunnelTable}` : ""}
</main>
</body>
</html>`;
}
