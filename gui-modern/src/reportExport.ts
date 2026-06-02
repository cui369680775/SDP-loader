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
  metricScope?: string;
  summary?: unknown;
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
    ["WireGuard 客户端模拟", compactJson(meta.wireguardClientSim)]
  ];
}

function capacityConclusion(rows: LayeredResultRow[], tunnels: TunnelReportRow[], business: BusinessReportData = {}): string[] {
  const overall = rows.find((row) => row.level === "overall") || rows[0];
  const summary = business.summary || {};
  const cap = summary.capacity || {};
  const tunnelRx = tunnels.length ? Math.max(...tunnels.map((row) => Number(row.receivedMbps || 0))) : 0;
  const out = [
    `控制层容量：样本 ${overall?.samples ?? 0}，成功 ${overall?.success ?? 0}，失败 ${overall?.fail ?? 0}，TPS ${overall?.tps ?? 0}，P95 ${overall?.p95 ?? 0}ms。`,
    `业务访问链路：请求 ${summary.total_requests ?? 0}，成功率 ${fixed(Number(summary.success_rate || 0) * 100)}%，业务RPS ${fixed(summary.business_rps)}，下载 ${fixed(summary.business_download_mbps)} Mbps，上传 ${fixed(summary.business_upload_mbps)} Mbps。`,
    `业务连接能力：最大业务并发用户 ${cap.max_business_users ?? "-"}，最大 TCP/TLS 连接 ${cap.max_business_tcp_tls_connections ?? "-"}，每秒新建业务连接 ${fixed(cap.new_business_connections_per_sec)}。`,
    `隧道链路能力：本报告采样到的最高接收吞吐 ${fixed(tunnelRx)} Mbps。`
  ];
  out.push("解释边界：业务层指标代表授权应用访问链路的端到端容量；若要证明 SDP 网关自身容量，需要结合网关 CPU、内存、连接数、WireGuard peer 数、加解密吞吐和转发吞吐。");
  return out;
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

function buildCharts(rows: LayeredResultRow[], tunnels: TunnelReportRow[], business: BusinessReportData = {}): string {
  const controlRows = rows.filter((row) => row.level !== "overall" && row.samples > 0);
  const charts = [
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

export function buildCsvReport(
  rows: LayeredResultRow[],
  failures: FailureDetail[],
  tunnels: TunnelReportRow[] = [],
  meta: ReportMeta = {},
  business: BusinessReportData = {}
): string {
  const sections: string[] = [];
  sections.push(["section,key,value", ...metaRows(meta).map(([k, v]) => ["meta", csvCell(k), csvCell(v)].join(","))].join("\n"));
  sections.push(["capacity_conclusion,line", ...capacityConclusion(rows, tunnels, business).map((line) => ["capacity", csvCell(line)].join(","))].join("\n"));

  if (rows.length) {
    sections.push([
      "control_level,scenario,label,samples,success,fail,error_rate,tps,p95,p99",
      ...rows.map((row) => [csvCell(row.level), csvCell(row.scenarioName || ""), csvCell(row.label), row.samples, row.success, row.fail, row.errorRate, row.tps, row.p95, row.p99].join(","))
    ].join("\n"));
  }
  if (failures.length) {
    sections.push([
      "control_failed_label,error_type,error_msg,count",
      ...failures.map((row) => [csvCell(row.label), csvCell(row.errorType), csvCell(row.errorMsg), row.count].join(","))
    ].join("\n"));
  }
  if (business.agents?.length) {
    sections.push([
      "business_agent,status,concurrency,total,success,fail,success_rate,rps,p95_ms,p99_ms,upload_mbps,download_mbps,max_connections,error",
      ...business.agents.map((row) => [csvCell(row.agent), csvCell(row.status), row.concurrency, row.total, row.success, row.fail, fixed(row.successRate * 100), row.rps, row.p95Ms, row.p99Ms, row.uploadMbps, row.downloadMbps, row.maxConnections, csvCell(row.error)].join(","))
    ].join("\n"));
  }
  const businessRows = [
    ...(business.scenarios || []).map((row) => ["scenario", row] as const),
    ...(business.interfaces || []).map((row) => ["interface", row] as const)
  ];
  if (businessRows.length) {
    sections.push([
      "business_type,name,count,success,fail,rps,p50_ms,p95_ms,p99_ms,upload_mbps,download_mbps",
      ...businessRows.map(([type, row]) => [csvCell(type), csvCell(row.name), row.count, row.success, row.fail, row.rps, row.p50Ms, row.p95Ms, row.p99Ms, row.uploadMbps, row.downloadMbps].join(","))
    ].join("\n"));
  }
  if (business.trend?.length) {
    sections.push([
      "business_trend_time,total,success,fail,rps,p95_ms,p99_ms,upload_mbps,download_mbps,max_connections,new_connections_per_sec",
      ...business.trend.map((row) => [csvCell(row.at), row.total, row.success, row.fail, row.rps, row.p95Ms, row.p99Ms, row.uploadMbps, row.downloadMbps, row.maxConnections, row.newConnectionsPerSec].join(","))
    ].join("\n"));
  }
  if (business.failures?.length) {
    sections.push([
      "business_time,user,scenario,interface,status_code,error_type,error_msg,request,response,missing_vars",
      ...business.failures.map((row) => [csvCell(row.at), csvCell(row.user), csvCell(row.scenario), csvCell(row.interface), row.statusCode, csvCell(row.errorType), csvCell(row.errorMsg), csvCell(row.request), csvCell(row.response), csvCell(row.missingVars.join("|"))].join(","))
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
  business: BusinessReportData = {}
): string {
  return JSON.stringify({
    meta: { generatedAt: new Date().toISOString(), ...meta },
    capacityConclusion: capacityConclusion(rows, tunnels, business),
    controlRows: rows,
    controlFailures: failures,
    business,
    tunnelRows: tunnels
  }, null, 2);
}

export function buildHtmlReport(
  rows: LayeredResultRow[],
  failures: FailureDetail[],
  meta: ReportMeta,
  tunnels: TunnelReportRow[] = [],
  business: BusinessReportData = {}
): string {
  const metaTableRows = metaRows(meta).map(([key, value]) => `<tr><th>${htmlCell(key)}</th><td>${htmlCell(value)}</td></tr>`).join("");
  const conclusionRows = capacityConclusion(rows, tunnels, business).map((line) => `<li>${htmlCell(line)}</li>`).join("");
  const controlRows = rows.map((row) => `<tr class="${htmlCell(row.level)}"><td>${htmlCell(row.level)}</td><td>${htmlCell(row.scenarioName || "")}</td><td>${htmlCell(row.label)}</td><td>${row.samples}</td><td>${row.success}</td><td>${row.fail}</td><td>${row.errorRate}%</td><td>${row.tps}</td><td>${row.p95}</td><td>${row.p99}</td></tr>`).join("");
  const controlFailureRows = failures.map((row) => `<tr><td>${htmlCell(row.label)}</td><td>${htmlCell(row.errorType)}</td><td>${htmlCell(row.errorMsg)}</td><td>${row.count}</td></tr>`).join("");
  const businessAgentRows = (business.agents || []).map((row) => `<tr><td>${htmlCell(row.agent)}</td><td>${htmlCell(row.status)}</td><td>${row.concurrency}</td><td>${row.total}</td><td>${row.success}</td><td>${row.fail}</td><td>${fixed(row.successRate * 100)}%</td><td>${fixed(row.rps)}</td><td>${row.p95Ms}</td><td>${fixed(row.downloadMbps)}</td><td>${row.maxConnections}</td><td>${htmlCell(row.error || "-")}</td></tr>`).join("");
  const businessRows = [
    ...(business.scenarios || []).map((row) => ({ type: "场景", row })),
    ...(business.interfaces || []).map((row) => ({ type: "接口", row }))
  ].map(({ type, row }) => `<tr><td>${type}</td><td>${htmlCell(row.name)}</td><td>${row.count}</td><td>${row.success}</td><td>${row.fail}</td><td>${fixed(row.rps)}</td><td>${row.p50Ms}</td><td>${row.p95Ms}</td><td>${row.p99Ms}</td><td>${fixed(row.uploadMbps)}</td><td>${fixed(row.downloadMbps)}</td></tr>`).join("");
  const businessFailureRows = (business.failures || []).map((row) => `<tr><td>${htmlCell(row.user)}</td><td>${htmlCell(row.scenario)}</td><td>${htmlCell(row.interface)}</td><td>${row.statusCode}</td><td>${htmlCell(row.errorType)}</td><td>${htmlCell(row.errorMsg)}</td><td><pre>${htmlCell(row.request || "-")}</pre></td><td><pre>${htmlCell(row.response || "-")}</pre></td></tr>`).join("");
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
  <h2>测试信息</h2>
  <table><tbody>${metaTableRows}</tbody></table>
  ${buildCharts(rows, tunnels, business)}
  <h2>控制层结果</h2>
  ${controlRows ? table(["层级", "场景", "接口", "样本", "成功", "失败", "异常率", "TPS", "P95(ms)", "P99(ms)"], controlRows) : "<p>当前报告没有控制层压测结果。</p>"}
  ${controlFailureRows ? `<h2>控制层失败明细</h2>${table(["失败接口", "错误类型", "错误信息", "次数"], controlFailureRows)}` : ""}
  ${businessAgentRows ? `<h2>业务层 Agent 统计</h2>${table(["Agent", "状态", "并发", "请求数", "成功", "失败", "成功率", "RPS", "P95(ms)", "下载Mbps", "连接峰值", "错误"], businessAgentRows)}` : ""}
  ${businessRows ? `<h2>业务层场景与接口结果</h2>${table(["类型", "名称", "请求数", "成功", "失败", "RPS", "P50(ms)", "P95(ms)", "P99(ms)", "上传Mbps", "下载Mbps"], businessRows)}` : ""}
  ${businessFailureRows ? `<h2>业务层失败样本</h2>${table(["用户", "场景", "接口", "HTTP", "错误类型", "错误信息", "请求", "响应"], businessFailureRows)}` : ""}
  ${tunnelRows ? `<h2>隧道链路采样明细</h2>${table(["采样时间", "状态", "Agent", "协议", "Server", "发送Mbps", "接收Mbps", "Retransmits", "Jitter(ms)", "丢包率(%)", "Lost/Total", "备注"], tunnelRows)}` : ""}
</body>
</html>`;
}
