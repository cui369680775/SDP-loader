import type { BusinessAgentRow, BusinessFailureRow, BusinessGroupRow, BusinessTrendPoint } from "./businessResult";
import type { LayeredResultRow } from "./resultGrouper";
import type { TunnelSummary } from "./tunnelResult";

export type FailureDetail = { label: string; errorType: string; errorMsg: string; count: number };

export type ReportMeta = {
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
  realBusinessCapacity?: unknown;
  realBusinessAcceptance?: unknown;
  realBusinessAgents?: unknown;
  realBusinessReadyDiagnostics?: unknown;
  realBusinessScenarioMetrics?: unknown;
  metricScope?: string;
  summary?: unknown;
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

export type WireGuardClientsReportData = {
  jobs?: any[];
  clients?: WireGuardClientReportRow[];
};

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
  if (row.latencyPercentilesHidden || Number(row.fail || 0) > 0) return "失败时不参考";
  const n = Number(value || 0);
  return Number.isFinite(n) && n > 0 ? fixed(n) : "-";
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

function compactJson(value: unknown): string {
  if (!value) return "-";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function metaRows(meta: ReportMeta): Array<[string, unknown]> {
  return [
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
    ["测试环境", compactJson(meta.environment)],
    ["综合业务场景", compactJson(meta.composite)],
    ["WireGuard 客户端模拟", compactJson(meta.wireguardClientSim)],
    ["真实业务执行计划", compactJson(meta.realBusinessPlan)],
    ["真实业务瓶颈归因", compactJson(meta.realBusinessAttribution)],
    ["真实业务容量结论", compactJson(meta.realBusinessCapacity)],
    ["真实业务验收结论", compactJson(meta.realBusinessAcceptance)],
    ["真实业务Agent贡献", compactJson(meta.realBusinessAgents)],
    ["执行前检查", compactJson(meta.readiness)]
  ];
}

function metricMappingRows(meta: ReportMeta): ReportMetricMappingRow[] {
  return Array.isArray(meta.metricMappings) ? meta.metricMappings : [];
}

function arrayRows(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function objectValue(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

function capacityConclusion(rows: LayeredResultRow[], tunnels: TunnelReportRow[], business: BusinessReportData = {}, wireguard: WireGuardClientsReportData = {}, meta: ReportMeta = {}): string[] {
  const realBusinessCapacityRows = arrayRows(meta.realBusinessCapacity);
  if (realBusinessCapacityRows.length) {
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
  const out = [
    `控制层容量：样本 ${overall?.samples ?? 0}，成功 ${overall?.success ?? 0}，失败 ${overall?.fail ?? 0}，TPS ${overall?.tps ?? 0}，平均 ${overall?.avgMs ?? 0}ms，P95 ${controlLatencyText(overall, overall?.p95)}。`,
    `业务访问链路：请求 ${summary.total_requests ?? 0}，成功率 ${fixed(Number(summary.success_rate || 0) * 100)}%，业务RPS ${fixed(summary.business_rps)}，下载 ${fixed(summary.business_download_mbps)} Mbps，上传 ${fixed(summary.business_upload_mbps)} Mbps。`,
    `业务连接能力：最大业务并发用户 ${cap.max_business_users ?? "-"}，最大 TCP/TLS 连接 ${cap.max_business_tcp_tls_connections ?? "-"}，每秒新建业务连接 ${fixed(cap.new_business_connections_per_sec)}。`,
    `WireGuard 客户端池：Ready ${wgReady}/${wgClients.length}，用于证明多 namespace 客户端池是否真实可用。`,
    `隧道链路能力：本报告采样到的最高接收吞吐 ${fixed(tunnelRx)} Mbps。`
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
  if (!clients.length) return ["当前报告没有 WireGuard 客户端池健康验收结果。"];
  const ready = clients.filter((row) => row.ready).length;
  const out: string[] = [`WireGuard 客户端池 Ready ${ready}/${clients.length}。`];
  if (ready < clients.length) out.push("存在未 Ready 客户端，建议优先查看 namespace/interface/ip/route/peer 标记和告警列。");
  if (clients.some((row) => !row.peerConfigured)) out.push("存在 peer 未配置客户端，建议检查 getUserAccessPolicy 返回的服务端公钥、endpoint、allowedIps 和私钥写入。");
  if (clients.some((row) => !row.addressConfigured)) out.push("存在隧道 IP 未配置客户端，建议检查 vip4/address 是否正确写入 namespace 接口。");
  if (clients.some((row) => !row.routesConfigured)) out.push("存在未配置路由客户端，业务访问可能不会走 WireGuard 隧道。");
  if (clients.some((row) => !row.latestHandshakeAgeSec || Number(row.latestHandshakeAgeSec) <= 0)) out.push("部分客户端尚未 handshake，建议先产生业务流量或等待 keepalive 后再复查。");
  if (clients.some((row) => row.error)) out.push("健康验收存在执行错误，请查看客户端错误列和 Agent 输出目录。");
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

function chartSvg(title: string, rows: Array<{ label: string; value: number }>, color: string, unit = ""): string {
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
  const circles = points.map((point) => `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.5"><title>${htmlCell(point.label)} ${fixed(point.value)}${htmlCell(unit)}</title></circle>`).join("");
  const labels = points
    .filter((_, index) => index === 0 || index === points.length - 1 || index % Math.ceil(points.length / 6) === 0)
    .map((point) => `<text x="${point.x.toFixed(1)}" y="${height - 18}" text-anchor="middle">${htmlCell(point.label.slice(0, 12))}</text>`)
    .join("");
  return `<section class="chart-card">
    <h3>${htmlCell(title)}</h3>
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${htmlCell(title)}">
      <line x1="${left}" y1="${top}" x2="${left}" y2="${top + chartH}" class="axis"/>
      <line x1="${left}" y1="${top + chartH}" x2="${left + chartW}" y2="${top + chartH}" class="axis"/>
      <text x="${left - 8}" y="${top + 4}" text-anchor="end">${fixed(max)}${htmlCell(unit)}</text>
      <text x="${left - 8}" y="${top + chartH}" text-anchor="end">0</text>
      <polyline points="${polyline}" fill="none" stroke="${color}" stroke-width="3"/>
      <g fill="${color}">${circles}</g>
      <g class="x-labels">${labels}</g>
    </svg>
  </section>`;
}

function buildCharts(rows: LayeredResultRow[], tunnels: TunnelReportRow[], business: BusinessReportData = {}, controlTrend: ControlTrendReportPoint[] = []): string {
  const controlRows = rows.filter((row) => row.level !== "overall" && row.samples > 0);
  const charts = [
    chartSvg("控制层 TPS 趋势", controlTrend.map((row) => ({ label: new Date(row.at).toLocaleTimeString(), value: Number(row.tps || 0) })), "#1d4ed8", " TPS"),
    chartSvg("控制层 P95 趋势", controlTrend.map((row) => ({ label: new Date(row.at).toLocaleTimeString(), value: Number(row.p95 || 0) })), "#b91c1c", " ms"),
    chartSvg("控制层 TPS 对比", controlRows.map((row) => ({ label: row.scenarioName ? `${row.scenarioName}/${row.label}` : row.label, value: Number(row.tps || 0) })), "#2563eb", " TPS"),
    chartSvg("控制层 P95 响应时间", controlRows.map((row) => ({ label: row.scenarioName ? `${row.scenarioName}/${row.label}` : row.label, value: Number(row.p95 || 0) })), "#dc2626", " ms"),
    chartSvg("业务层 RPS 趋势", (business.trend || []).map((row) => ({ label: new Date(row.at).toLocaleTimeString(), value: Number(row.rps || 0) })), "#7c3aed", " RPS"),
    chartSvg("业务层下载吞吐趋势", (business.trend || []).map((row) => ({ label: new Date(row.at).toLocaleTimeString(), value: Number(row.downloadMbps || 0) })), "#0891b2", " Mbps"),
    chartSvg("隧道链路接收吞吐", tunnels.map((row, index) => ({ label: row.sampledAt || row.agent || String(index + 1), value: Number(row.receivedMbps || 0) })), "#059669", " Mbps")
  ].filter(Boolean).join("");
  return charts ? `<h2>趋势图表</h2><div class="chart-grid">${charts}</div>` : "";
}

function table(headers: string[], body: string): string {
  if (!body) return "";
  return `<table><thead><tr>${headers.map((item) => `<th>${htmlCell(item)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`;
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
  const realBusinessAttributionRows = arrayRows(objectValue(meta.realBusinessAttribution).evidence || objectValue(meta.realBusinessAttribution).rows);

  const sections: string[] = [
    "# SDP 压测报告",
    `生成时间：${mdCell(meta.generatedAt || new Date().toLocaleString())}`,
    "",
    "## 容量结论",
    mdList(capacityConclusion(rows, tunnels, business, wireguard, meta)),
    "",
    "## 诊断建议",
    "### 控制层",
    mdList(controlDiagnostics(rows, failures)),
    "",
    "### 业务层",
    mdList(businessDiagnostics(business)),
    "",
    "### WireGuard 客户端池",
    mdList(wireGuardClientDiagnostics(wireguard)),
    "",
    "### 隧道链路",
    mdList(tunnelDiagnostics(tunnels)),
    "",
    "## 测试信息",
    mdTable(["项目", "值"], metaRows(meta))
  ];

  if (realBusinessCapacityRows.length) {
    sections.push(
      "",
      "## 真实业务容量评估",
      mdTable(
        ["评估项", "结论值", "状态", "解释"],
        realBusinessCapacityRows.map((row) => [row.name || "-", row.value || "-", row.status || "-", row.detail || "-"])
      )
    );
  }

  if (realBusinessScenarioMetricRows.length) {
    sections.push(
      "",
      "## 业务场景性能",
      mdTable(
        ["场景", "场景TPS", "完成", "失败", "成功率", "平均(ms)", "P95(ms)", "P99(ms)"],
        realBusinessScenarioMetricRows.map((row) => [row.scenarioName || "-", fixed(row.scenarioTps), row.completed ?? 0, row.failed ?? 0, `${fixed(Number(row.successRate || 0) * 100)}%`, fixed(row.avgMs), row.p95Ms ? fixed(row.p95Ms) : "-", row.p99Ms ? fixed(row.p99Ms) : "-"])
      )
    );
  }

  if (arrayRows(realBusinessReadyDiagnostics.reason_top).length) {
    sections.push(
      "",
      "## 隧道 Ready 失败归因",
      mdTable(
        ["可信度", "主要归因", "观测模式", "阶段", "原因", "次数"],
        arrayRows(realBusinessReadyDiagnostics.reason_top).map((row) => [realBusinessReadyDiagnostics.credibility?.level || "-", realBusinessReadyDiagnostics.credibility?.primary_domain || "-", realBusinessReadyDiagnostics.mode || "-", row.stage || "-", row.reason || "-", row.count ?? 0])
      )
    );
  }

  if (realBusinessAgentRows.length) {
    sections.push(
      "",
      "## 真实业务Agent贡献",
      mdTable(
        ["Agent", "状态", "分配并发", "完成/总用户", "Ready", "Ready率", "失败", "业务RPS", "业务P95", "错误"],
        realBusinessAgentRows.map((row) => [row.agent || "-", row.status || "-", row.plannedConcurrency ?? "-", `${row.completedUsers ?? 0}/${row.totalUsers ?? 0}`, row.readyClients ?? "-", `${fixed(row.readyRate)}%`, row.failedUsers ?? 0, fixed(row.businessRps), row.businessP95 ? `${fixed(row.businessP95)} ms` : "-", row.error || "-"])
      )
    );
  }
  if (realBusinessAttributionRows.length) {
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
        business.agents.map((row) => [row.agent, row.status, row.concurrency, row.total, row.success, row.fail, `${fixed(row.successRate * 100)}%`, fixed(row.rps), row.avgMs, row.p95Ms, fixed(row.downloadMbps), row.maxConnections, row.error || "-"])
      )
    );
  }

  if (businessRows.length) {
    sections.push(
      "",
      "## 业务层场景与接口结果",
      mdTable(
        ["类型", "名称", "请求数", "成功", "失败", "RPS", "P50(ms)", "平均(ms)", "P95(ms)", "P99(ms)", "上传Mbps", "下载Mbps"],
        businessRows.map(({ type, row }) => [type, row.name, row.count, row.success, row.fail, fixed(row.rps), row.p50Ms, row.avgMs, row.p95Ms, row.p99Ms, fixed(row.uploadMbps), fixed(row.downloadMbps)])
      )
    );
  }

  if (businessTrendPreview.length) {
    sections.push(
      "",
      "## 业务层趋势（最近30点）",
      mdTable(
        ["时间", "请求数", "成功", "失败", "RPS", "平均(ms)", "P95(ms)", "P99(ms)", "上传Mbps", "下载Mbps", "连接峰值", "新建连接/s"],
        businessTrendPreview.map((row) => [row.at, row.total, row.success, row.fail, fixed(row.rps), row.avgMs, row.p95Ms, row.p99Ms, fixed(row.uploadMbps), fixed(row.downloadMbps), row.maxConnections, row.newConnectionsPerSec])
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

  if (wireguard.clients?.length) {
    sections.push(
      "",
      "## WireGuard 客户端池健康验收",
      mdTable(
        ["Agent", "序号", "Namespace", "接口", "用户", "隧道IP", "Endpoint", "状态", "ns/iface/ip/route/peer", "握手", "RX/TX(MB)", "告警"],
        wireGuardPreview.rows.map((row) => [
          row.agent,
          row.index,
          row.namespace,
          row.interface,
          row.username || "-",
          row.address || "-",
          row.endpoint || "-",
          row.ready ? "Ready" : "检查中",
          `${row.namespaceExists ? "Y" : "N"}/${row.interfaceExists ? "Y" : "N"}/${row.addressConfigured ? "Y" : "N"}/${row.routesConfigured || 0}/${row.peerConfigured ? "Y" : "N"}`,
          row.latestHandshakeAgeSec === undefined ? "未握手" : `${Math.round(Number(row.latestHandshakeAgeSec))}s前`,
          `${fixed(Number(row.transferRxBytes || 0) / 1024 / 1024, 2)}/${fixed(Number(row.transferTxBytes || 0) / 1024 / 1024, 2)}`,
          row.error || (row.warnings || []).join("；") || "-"
        ])
      ) + wireGuardPreview.note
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
          fixed(row.receivedMbps),
          row.retransmits ?? "-",
          row.jitterMs === undefined ? "-" : fixed(row.jitterMs, 3),
          row.lossPercent === undefined ? "-" : fixed(row.lossPercent, 3),
          row.lostPackets === undefined ? "-" : `${row.lostPackets}/${row.packets ?? "-"}`,
          row.error || "完成"
        ])
      ) + tunnelPreview.note
    );
  }

  sections.push(
    "",
    "## 数据边界",
    "- Markdown 报告用于评审、结论撰写和交付底稿，不包含完整原始 iperf3 日志和业务请求/响应体。",
    "- 完整机器可解析数据请同时归档 JSON；需要 Excel 透视或横向对比时请导出 CSV；需要带图表的评审件请导出 HTML。"
  );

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
  const sections: string[] = [];
  const metricRows = metricMappingRows(meta);
  const realBusinessCapacityRows = arrayRows(meta.realBusinessCapacity);
  const realBusinessAcceptance = objectValue(meta.realBusinessAcceptance);
  const realBusinessAgentRows = arrayRows(meta.realBusinessAgents);
  const realBusinessReadyDiagnostics = objectValue(meta.realBusinessReadyDiagnostics);
  const realBusinessScenarioMetricRows = arrayRows(meta.realBusinessScenarioMetrics);
  const realBusinessAttributionRows = arrayRows(objectValue(meta.realBusinessAttribution).evidence || objectValue(meta.realBusinessAttribution).rows);
  sections.push(["section,key,value", ...metaRows(meta).map(([k, v]) => ["meta", csvCell(k), csvCell(v)].join(","))].join("\n"));
  if (realBusinessAcceptance.title) {
    sections.push(
      "",
      "## 真实业务验收结论",
      mdTable(
        ["项目", "内容"],
        [
          ["结论", realBusinessAcceptance.title || "-"],
          ["推荐容量", realBusinessAcceptance.recommendedCapacity || "-"],
          ["峰值并发", realBusinessAcceptance.peakConcurrency || "-"],
          ["最大Ready", realBusinessAcceptance.maxReadyUsers || "-"],
          ["业务能力", realBusinessAcceptance.businessCapability || "-"],
          ["风险原因", arrayRows(realBusinessAcceptance.failedReasons).join("；") || "-"],
          ["下一轮建议", arrayRows(realBusinessAcceptance.nextActions).join("；") || "-"]
        ]
      )
    );
  }

  if (realBusinessAcceptance.title) {
    sections.push([
      "real_business_acceptance,key,value",
      ["title", "recommended_capacity", "peak_concurrency", "max_ready_users", "business_capability", "failed_reasons", "next_actions"].map((key) => ["acceptance", csvCell(key), csvCell(key === "title" ? realBusinessAcceptance.title : key === "recommended_capacity" ? realBusinessAcceptance.recommendedCapacity : key === "peak_concurrency" ? realBusinessAcceptance.peakConcurrency : key === "max_ready_users" ? realBusinessAcceptance.maxReadyUsers : key === "business_capability" ? realBusinessAcceptance.businessCapability : key === "failed_reasons" ? arrayRows(realBusinessAcceptance.failedReasons).join("；") : arrayRows(realBusinessAcceptance.nextActions).join("；"))].join(",")).join("\n")
    ].join("\n"));
  }
  if (realBusinessCapacityRows.length) {
    sections.push([
      "real_business_capacity,name,value,status,detail",
      ...realBusinessCapacityRows.map((row) => [csvCell(row.name || ""), csvCell(row.value || ""), csvCell(row.status || ""), csvCell(row.detail || "")].join(","))
    ].join("\n"));
  }
  if (realBusinessScenarioMetricRows.length) {
    sections.push([
      "real_business_scenario_metric,scenario,tps,completed,failed,success_rate,avg_ms,p95_ms,p99_ms",
      ...realBusinessScenarioMetricRows.map((row) => [csvCell(row.scenarioName || ""), fixed(row.scenarioTps), row.completed ?? 0, row.failed ?? 0, fixed(Number(row.successRate || 0) * 100), fixed(row.avgMs), row.p95Ms ? fixed(row.p95Ms) : "", row.p99Ms ? fixed(row.p99Ms) : ""].join(","))
    ].join("\n"));
  }
  if (arrayRows(realBusinessReadyDiagnostics.reason_top).length) {
    sections.push([
      "real_business_ready,credibility,primary_domain,mode,stage,reason,count",
      ...arrayRows(realBusinessReadyDiagnostics.reason_top).map((row) => [csvCell(realBusinessReadyDiagnostics.credibility?.level || ""), csvCell(realBusinessReadyDiagnostics.credibility?.primary_domain || ""), csvCell(realBusinessReadyDiagnostics.mode || ""), csvCell(row.stage || ""), csvCell(row.reason || ""), row.count ?? 0].join(","))
    ].join("\n"));
  }
  if (realBusinessAgentRows.length) {
    sections.push([
      "real_business_agent,agent,status,planned_concurrency,total_users,completed_users,failed_users,ready_clients,ready_rate,business_rps,business_p95,error",
      ...realBusinessAgentRows.map((row) => [csvCell(row.agent || ""), csvCell(row.status || ""), row.plannedConcurrency ?? "", row.totalUsers ?? "", row.completedUsers ?? "", row.failedUsers ?? "", row.readyClients ?? "", fixed(row.readyRate), fixed(row.businessRps), fixed(row.businessP95), csvCell(row.error || "")].join(","))
    ].join("\n"));
  }
  if (realBusinessAttributionRows.length) {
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
  sections.push(["control_diagnostic,line", ...controlDiagnostics(rows, failures).map((line) => ["diagnostic", csvCell(line)].join(","))].join("\n"));
  sections.push(["business_diagnostic,line", ...businessDiagnostics(business).map((line) => ["diagnostic", csvCell(line)].join(","))].join("\n"));
  sections.push(["wireguard_client_diagnostic,line", ...wireGuardClientDiagnostics(wireguard).map((line) => ["diagnostic", csvCell(line)].join(","))].join("\n"));
  sections.push(["tunnel_diagnostic,line", ...tunnelDiagnostics(tunnels).map((line) => ["diagnostic", csvCell(line)].join(","))].join("\n"));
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
    sections.push([
      "control_trend_time,samples,success,fail,error_rate,tps,avg_ms,p95,p99",
      ...controlTrend.map((row) => {
        const errorRate = Number(row.samples || 0) > 0 ? (Number(row.fail || 0) / Number(row.samples || 0)) * 100 : 0;
        return [csvCell(row.at), row.samples, row.success, row.fail, fixed(errorRate, 4), row.tps, row.avgMs, row.p95, row.p99].join(",");
      })
    ].join("\n"));
  }
  if (business.agents?.length) {
    sections.push([
      "business_agent,status,concurrency,total,success,fail,success_rate,rps,avg_ms,p95_ms,p99_ms,upload_mbps,download_mbps,max_connections,error",
      ...business.agents.map((row) => [csvCell(row.agent), csvCell(row.status), row.concurrency, row.total, row.success, row.fail, fixed(row.successRate * 100), row.rps, row.avgMs, row.p95Ms, row.p99Ms, row.uploadMbps, row.downloadMbps, row.maxConnections, csvCell(row.error)].join(","))
    ].join("\n"));
  }
  const businessRows = [
    ...(business.scenarios || []).map((row) => ["scenario", row] as const),
    ...(business.interfaces || []).map((row) => ["interface", row] as const)
  ];
  if (businessRows.length) {
    sections.push([
      "business_type,name,count,success,fail,rps,p50_ms,avg_ms,p95_ms,p99_ms,upload_mbps,download_mbps",
      ...businessRows.map(([type, row]) => [csvCell(type), csvCell(row.name), row.count, row.success, row.fail, row.rps, row.p50Ms, row.avgMs, row.p95Ms, row.p99Ms, row.uploadMbps, row.downloadMbps].join(","))
    ].join("\n"));
  }
  if (business.trend?.length) {
    sections.push([
      "business_trend_time,total,success,fail,rps,avg_ms,p95_ms,p99_ms,upload_mbps,download_mbps,max_connections,new_connections_per_sec",
      ...business.trend.map((row) => [csvCell(row.at), row.total, row.success, row.fail, row.rps, row.avgMs, row.p95Ms, row.p99Ms, row.uploadMbps, row.downloadMbps, row.maxConnections, row.newConnectionsPerSec].join(","))
    ].join("\n"));
  }
  if (business.failures?.length) {
    sections.push([
      "business_time,user,scenario,interface,status_code,error_type,error_msg,request,response,missing_vars",
      ...business.failures.map((row) => [csvCell(row.at), csvCell(row.user), csvCell(row.scenario), csvCell(row.interface), row.statusCode, csvCell(row.errorType), csvCell(row.errorMsg), csvCell(row.request), csvCell(row.response), csvCell(row.missingVars.join("|"))].join(","))
    ].join("\n"));
  }
  if (wireguard.clients?.length) {
    sections.push([
      "wireguard_agent,index,namespace,interface,user,address,endpoint,ready,namespace_exists,interface_exists,address_configured,routes_configured,peer_configured,handshake_age_sec,rx_bytes,tx_bytes,warnings,error",
      ...wireguard.clients.map((row) => [
        csvCell(row.agent),
        row.index,
        csvCell(row.namespace),
        csvCell(row.interface),
        csvCell(row.username || ""),
        csvCell(row.address || ""),
        csvCell(row.endpoint || ""),
        row.ready ? "true" : "false",
        row.namespaceExists ? "true" : "false",
        row.interfaceExists ? "true" : "false",
        row.addressConfigured ? "true" : "false",
        row.routesConfigured || 0,
        row.peerConfigured ? "true" : "false",
        row.latestHandshakeAgeSec ?? "",
        row.transferRxBytes ?? "",
        row.transferTxBytes ?? "",
        csvCell((row.warnings || []).join("|")),
        csvCell(row.error || "")
      ].join(","))
    ].join("\n"));
  }
  if (tunnels.length) {
    sections.push([
      "tunnel_sample_time,status,final,job_id,agent,protocol,server,port,duration_sec,sent_mbps,received_mbps,retransmits,jitter_ms,loss_percent,lost_packets,packets,error",
      ...tunnels.map((row) => [csvCell(row.sampledAt || ""), csvCell(row.status || ""), row.final ? "true" : "false", csvCell(row.jobId || ""), csvCell(row.agent), csvCell(row.protocol), csvCell(row.server), row.port, row.durationSec, row.sentMbps, row.receivedMbps, row.retransmits ?? "", row.jitterMs ?? "", row.lossPercent ?? "", row.lostPackets ?? "", row.packets ?? "", csvCell(row.error || "")].join(","))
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
  return JSON.stringify({
    meta: { generatedAt: new Date().toISOString(), ...meta },
    capacityConclusion: capacityConclusion(rows, tunnels, business, wireguard, meta),
    controlDiagnostics: controlDiagnostics(rows, failures),
    controlErrorRanking: controlErrorRanking(failures),
    businessDiagnostics: businessDiagnostics(business),
    businessErrorRanking: businessErrorRanking(business),
    wireGuardClientDiagnostics: wireGuardClientDiagnostics(wireguard),
    tunnelDiagnostics: tunnelDiagnostics(tunnels),
    tunnelAnomalyRanking: tunnelAnomalyRanking(tunnels),
    metricMappings: metricMappingRows(meta),
    realBusinessAcceptance: objectValue(meta.realBusinessAcceptance),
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
  const metaTableRows = metaRows(meta).map(([key, value]) => `<tr><th>${htmlCell(key)}</th><td>${htmlCell(value)}</td></tr>`).join("");
  const conclusionRows = capacityConclusion(rows, tunnels, business, wireguard, meta).map((line) => `<li>${htmlCell(line)}</li>`).join("");
  const diagnosticRows = controlDiagnostics(rows, failures).map((line) => `<li>${htmlCell(line)}</li>`).join("");
  const businessDiagnosticRows = businessDiagnostics(business).map((line) => `<li>${htmlCell(line)}</li>`).join("");
  const wireGuardDiagnosticRows = wireGuardClientDiagnostics(wireguard).map((line) => `<li>${htmlCell(line)}</li>`).join("");
  const tunnelDiagnosticRows = tunnelDiagnostics(tunnels).map((line) => `<li>${htmlCell(line)}</li>`).join("");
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
  const realBusinessCapacityRows = arrayRows(meta.realBusinessCapacity).map((row) => `<tr><td>${htmlCell(row.name || "-")}</td><td>${htmlCell(row.value || "-")}</td><td>${htmlCell(row.status || "-")}</td><td>${htmlCell(row.detail || "-")}</td></tr>`).join("");
  const realBusinessScenarioMetricRows = arrayRows(meta.realBusinessScenarioMetrics).map((row) => `<tr><td>${htmlCell(row.scenarioName || "-")}</td><td>${fixed(row.scenarioTps)}</td><td>${row.completed ?? 0}</td><td>${row.failed ?? 0}</td><td>${fixed(Number(row.successRate || 0) * 100)}%</td><td>${fixed(row.avgMs)}</td><td>${row.p95Ms ? fixed(row.p95Ms) : "-"}</td><td>${row.p99Ms ? fixed(row.p99Ms) : "-"}</td></tr>`).join("");
  const realBusinessReadyDiagnostics = objectValue(meta.realBusinessReadyDiagnostics);
  const realBusinessReadyRows = arrayRows(realBusinessReadyDiagnostics.reason_top).map((row) => `<tr><td>${htmlCell(realBusinessReadyDiagnostics.credibility?.level || "-")}</td><td>${htmlCell(realBusinessReadyDiagnostics.credibility?.primary_domain || "-")}</td><td>${htmlCell(realBusinessReadyDiagnostics.mode || "-")}</td><td>${htmlCell(row.stage || "-")}</td><td>${htmlCell(row.reason || "-")}</td><td>${row.count ?? 0}</td></tr>`).join("");
  const realBusinessAgentRows = arrayRows(meta.realBusinessAgents).map((row) => `<tr><td>${htmlCell(row.agent || "-")}</td><td>${htmlCell(row.status || "-")}</td><td>${row.plannedConcurrency ?? "-"}</td><td>${row.completedUsers ?? 0}/${row.totalUsers ?? 0}</td><td>${row.readyClients ?? "-"}</td><td>${fixed(row.readyRate)}%</td><td>${row.failedUsers ?? 0}</td><td>${fixed(row.businessRps)}</td><td>${row.businessP95 ? `${fixed(row.businessP95)} ms` : "-"}</td><td>${htmlCell(row.error || "-")}</td></tr>`).join("");
  const realBusinessAttributionRows = arrayRows(objectValue(meta.realBusinessAttribution).evidence || objectValue(meta.realBusinessAttribution).rows).map((row) => `<tr><td>${htmlCell(row.domain || "-")}</td><td>${htmlCell(row.stage || "-")}</td><td>${htmlCell(row.reason || "-")}</td><td>${row.count ?? "-"}</td><td>${htmlCell(row.sampleUser || row.sample_user || "-")}</td><td>${htmlCell(row.sampleNamespace || row.sample_namespace || "-")}</td><td>${htmlCell(row.sampleUrl || row.sample_url || "-")}</td><td>${htmlCell(row.sampleError || row.sample_error || "-")}</td></tr>`).join("");
  const controlRows = rows.map((row) => `<tr class="${htmlCell(row.level)}">${controlResultCells(row).map((cell) => `<td>${htmlCell(cell)}</td>`).join("")}</tr>`).join("");
  const controlFailureRows = failures.map((row) => `<tr><td>${htmlCell(row.label)}</td><td>${htmlCell(row.errorType)}</td><td>${htmlCell(row.errorMsg)}</td><td>${row.count}</td></tr>`).join("");
  const businessAgentRows = (business.agents || []).map((row) => `<tr><td>${htmlCell(row.agent)}</td><td>${htmlCell(row.status)}</td><td>${row.concurrency}</td><td>${row.total}</td><td>${row.success}</td><td>${row.fail}</td><td>${fixed(row.successRate * 100)}%</td><td>${fixed(row.rps)}</td><td>${row.avgMs}</td><td>${row.p95Ms}</td><td>${fixed(row.downloadMbps)}</td><td>${row.maxConnections}</td><td>${htmlCell(row.error || "-")}</td></tr>`).join("");
  const businessRows = [
    ...(business.scenarios || []).map((row) => ({ type: "场景", row })),
    ...(business.interfaces || []).map((row) => ({ type: "接口", row }))
  ].map(({ type, row }) => `<tr><td>${type}</td><td>${htmlCell(row.name)}</td><td>${row.count}</td><td>${row.success}</td><td>${row.fail}</td><td>${fixed(row.rps)}</td><td>${row.p50Ms}</td><td>${row.avgMs}</td><td>${row.p95Ms}</td><td>${row.p99Ms}</td><td>${fixed(row.uploadMbps)}</td><td>${fixed(row.downloadMbps)}</td></tr>`).join("");
  const businessFailureRows = (business.failures || []).map((row) => `<tr><td>${htmlCell(row.user)}</td><td>${htmlCell(row.scenario)}</td><td>${htmlCell(row.interface)}</td><td>${row.statusCode}</td><td>${htmlCell(row.errorType)}</td><td>${htmlCell(row.errorMsg)}</td><td><pre>${htmlCell(row.request || "-")}</pre></td><td><pre>${htmlCell(row.response || "-")}</pre></td></tr>`).join("");
  const wireGuardRows = (wireguard.clients || []).map((row) => `<tr><td>${htmlCell(row.agent)}</td><td>${row.index}</td><td>${htmlCell(row.namespace)}</td><td>${htmlCell(row.interface)}</td><td>${htmlCell(row.username || "-")}</td><td>${htmlCell(row.address || "-")}</td><td>${htmlCell(row.endpoint || "-")}</td><td>${row.ready ? "Ready" : "检查中"}</td><td>${row.namespaceExists ? "Y" : "N"}/${row.interfaceExists ? "Y" : "N"}/${row.addressConfigured ? "Y" : "N"}/${row.routesConfigured || 0}/${row.peerConfigured ? "Y" : "N"}</td><td>${row.latestHandshakeAgeSec === undefined ? "未握手" : `${Math.round(Number(row.latestHandshakeAgeSec))}s前`}</td><td>${fixed(Number(row.transferRxBytes || 0) / 1024 / 1024, 2)}/${fixed(Number(row.transferTxBytes || 0) / 1024 / 1024, 2)}</td><td>${htmlCell(row.error || (row.warnings || []).join("；") || "-")}</td></tr>`).join("");
  const tunnelRows = tunnels.map((row) => `<tr><td>${htmlCell(row.final ? "最终汇总" : row.sampledAt || "-")}</td><td>${htmlCell(row.status || (row.final ? "done" : "-"))}</td><td>${htmlCell(row.agent)}</td><td>${htmlCell(String(row.protocol || "").toUpperCase())}</td><td>${htmlCell(row.server)}:${row.port}</td><td>${fixed(row.sentMbps)}</td><td>${fixed(row.receivedMbps)}</td><td>${row.retransmits ?? "-"}</td><td>${row.jitterMs === undefined ? "-" : fixed(row.jitterMs, 3)}</td><td>${row.lossPercent === undefined ? "-" : fixed(row.lossPercent, 3)}</td><td>${row.lostPackets === undefined ? "-" : `${row.lostPackets}/${row.packets ?? "-"}`}</td><td>${htmlCell(row.error || "完成")}</td></tr>`).join("");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>SDP 压测报告</title>
  <style>
    body{font-family:Arial,"Microsoft YaHei",sans-serif;padding:24px;color:#172033;background:#fff}
    h1{font-size:24px;margin:0 0 8px} h2{font-size:18px;margin:24px 0 8px} h3{font-size:14px;margin:0 0 10px}
    .meta{color:#667085;margin-bottom:16px}.conclusion{background:#f8fafc;border:1px solid #dde3ea;border-radius:8px;padding:12px 16px}
    table{border-collapse:collapse;width:100%;font-size:13px;margin-bottom:18px} th,td{border:1px solid #dde3ea;padding:8px;text-align:left;vertical-align:top} th{background:#f5f7fa}
    pre{white-space:pre-wrap;max-width:420px;margin:0;font-family:Consolas,monospace;font-size:12px}
    tr.overall{font-weight:700;background:#eef6ff} tr.scenario{font-weight:700;background:#f7fafc}
    .chart-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px}.chart-card{border:1px solid #dde3ea;border-radius:8px;padding:12px;background:#fbfcfe}
    svg{width:100%;height:auto}.axis{stroke:#94a3b8;stroke-width:1} text{font-size:11px;fill:#64748b}
  </style>
</head>
<body>
  <h1>SDP 压测报告</h1>
  <div class="meta">报告生成时间：${htmlCell(meta.generatedAt || new Date().toLocaleString())}</div>
  <h2>容量结论</h2>
  <ul class="conclusion">${conclusionRows}</ul>
  <h2>控制层诊断建议</h2>
  <ul class="conclusion">${diagnosticRows}</ul>
  <h2>业务层诊断建议</h2>
  <ul class="conclusion">${businessDiagnosticRows}</ul>
  <h2>WireGuard 客户端池诊断建议</h2>
  <ul class="conclusion">${wireGuardDiagnosticRows}</ul>
  <h2>隧道链路诊断建议</h2>
  <ul class="conclusion">${tunnelDiagnosticRows}</ul>
  <h2>测试信息</h2>
  <table><tbody>${metaTableRows}</tbody></table>
  ${realBusinessAcceptanceRows ? `<h2>真实业务验收结论</h2>${table(["项目", "内容"], realBusinessAcceptanceRows)}` : ""}
  ${realBusinessCapacityRows ? `<h2>真实业务容量评估</h2>${table(["评估项", "结论值", "状态", "解释"], realBusinessCapacityRows)}` : ""}
  ${realBusinessScenarioMetricRows ? `<h2>业务场景性能</h2>${table(["场景", "场景TPS", "完成", "失败", "成功率", "平均(ms)", "P95(ms)", "P99(ms)"], realBusinessScenarioMetricRows)}` : ""}
  ${realBusinessReadyRows ? `<h2>隧道 Ready 失败归因</h2>${table(["可信度", "主要归因", "观测模式", "阶段", "原因", "次数"], realBusinessReadyRows)}` : ""}
  ${realBusinessAgentRows ? `<h2>真实业务Agent贡献</h2>${table(["Agent", "状态", "分配并发", "完成/总用户", "Ready", "Ready率", "失败", "业务RPS", "业务P95", "错误"], realBusinessAgentRows)}` : ""}
  ${realBusinessAttributionRows ? `<h2>真实业务失败归因样本</h2>${table(["归因域", "阶段", "原因", "次数", "样本用户", "Namespace", "URL", "样本错误"], realBusinessAttributionRows)}` : ""}
  ${metricRows ? `<h2>性能指标解释与映射</h2>${table(["层级", "指标", "当前值", "口径", "数据来源", "解释", "口径限制"], metricRows)}` : ""}
  ${buildCharts(rows, tunnels, business, controlTrend)}
  <h2>控制层结果</h2>
  ${controlRows ? table(["层级", "场景", "接口", "样本", "成功", "失败", "异常率", "TPS", "平均(ms)", "P95(ms)", "P99(ms)"], controlRows) : "<p>当前报告没有控制层压测结果。</p>"}
  ${rankingRows ? `<h2>控制层错误排行榜</h2>${table(["维度", "内容", "次数"], rankingRows)}` : ""}
  ${controlFailureRows ? `<h2>控制层失败明细</h2>${table(["失败接口", "错误类型", "错误信息", "次数"], controlFailureRows)}` : ""}
  ${businessAgentRows ? `<h2>业务层 Agent 统计</h2>${table(["Agent", "状态", "并发", "请求数", "成功", "失败", "成功率", "RPS", "平均(ms)", "P95(ms)", "下载Mbps", "连接峰值", "错误"], businessAgentRows)}` : ""}
  ${businessRows ? `<h2>业务层场景与接口结果</h2>${table(["类型", "名称", "请求数", "成功", "失败", "RPS", "P50(ms)", "平均(ms)", "P95(ms)", "P99(ms)", "上传Mbps", "下载Mbps"], businessRows)}` : ""}
  ${businessRankingRows ? `<h2>业务层错误排行榜</h2>${table(["维度", "内容", "次数"], businessRankingRows)}` : ""}
  ${businessFailureRows ? `<h2>业务层失败样本</h2>${table(["用户", "场景", "接口", "HTTP", "错误类型", "错误信息", "请求", "响应"], businessFailureRows)}` : ""}
  ${wireGuardRows ? `<h2>WireGuard 客户端池健康验收</h2>${table(["Agent", "序号", "Namespace", "接口", "用户", "隧道IP", "Endpoint", "状态", "ns/iface/ip/route/peer", "握手", "RX/TX(MB)", "告警"], wireGuardRows)}` : ""}
  ${tunnelRankingRows ? `<h2>隧道链路异常排行</h2>${table(["维度", "内容", "数值"], tunnelRankingRows)}` : ""}
  ${tunnelRows ? `<h2>隧道链路采样明细</h2>${table(["采样时间", "状态", "Agent", "协议", "Server", "发送Mbps", "接收Mbps", "Retransmits", "Jitter(ms)", "丢包率(%)", "Lost/Total", "备注"], tunnelRows)}` : ""}
</body>
</html>`;
}
