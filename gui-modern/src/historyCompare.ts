import { businessOverview } from "./businessResult";
import type { RunHistoryRecord } from "./runHistory";

export type HistoryCompareRow = {
  key: string;
  id: string;
  name: string;
  status: string;
  mode: string;
  startedAt: string;
  durationSec: number;
  concurrency: number;
  scenarios: string;
  agents: string;
  controlSamples: number;
  controlTps: number;
  controlP95: number;
  controlP99: number;
  controlErrorRate: number;
  businessTotal: number;
  businessSuccessRate: number;
  businessRps: number;
  businessDownloadMbps: number;
  businessUploadMbps: number;
  businessMaxConnections: number;
  wireGuardReady: number;
  wireGuardTotal: number;
  tunnelSamples: number;
  tunnelMaxRxMbps: number;
  tunnelMaxLossPercent: number;
};

function fixedNumber(value: unknown, digits = 2): string {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number.toFixed(digits) : "-";
}

function deltaNumber(value: unknown, baseline?: unknown): number | null {
  if (baseline === undefined || baseline === null) return null;
  const number = Number(value || 0);
  const base = Number(baseline || 0);
  if (!Number.isFinite(number) || !Number.isFinite(base)) return null;
  return number - base;
}

function signedNumber(value: number, digits = 2): string {
  const fixed = fixedNumber(value, digits);
  return value > 0 ? `+${fixed}` : fixed;
}

function valueWithDelta(value: unknown, baseline?: unknown, unit = "", digits = 2): string {
  const current = `${fixedNumber(value, digits)}${unit}`;
  const delta = deltaNumber(value, baseline);
  if (delta === null) return current;
  return `${current} (${signedNumber(delta, digits)}${unit})`;
}

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function markdownCell(value: unknown): string {
  const text = String(value ?? "-").replace(/\r?\n/g, "<br>").replace(/\|/g, "\\|").trim();
  return text || "-";
}

function markdownTable(headers: string[], rows: unknown[][]): string {
  if (!rows.length) return "_无数据_";
  return [
    `| ${headers.map(markdownCell).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`)
  ].join("\n");
}

function historyAgentLabels(record: RunHistoryRecord): string {
  const labels = [
    ...(record.jobs || []).map((job) => job.label || job.agentId),
    ...(record.businessJobs || []).map((job) => job.label || job.agentId),
    ...(record.wireGuardClientsJobs || []).map((job) => job.label || job.agentId),
    ...(record.tunnelJobs || []).map((job) => job.label || job.agentId)
  ].filter(Boolean);
  return [...new Set(labels)].join(", ") || "-";
}

function historyWireGuardCounts(record: RunHistoryRecord) {
  const clients = (record.wireGuardClientsJobs || []).flatMap((job) => (
    Array.isArray(job.summary?.health_clients) ? job.summary.health_clients : []
  ));
  return {
    total: clients.length,
    ready: clients.filter((item: any) => Boolean(item?.ready)).length
  };
}

function historyTunnelMetrics(record: RunHistoryRecord) {
  const rows = (record.tunnelSamples?.length ? record.tunnelSamples : record.tunnelSummaries) || [];
  return {
    samples: rows.length,
    maxRx: Math.max(0, ...rows.map((row) => Number(row.receivedMbps || 0))),
    maxLoss: Math.max(0, ...rows.map((row) => Number(row.lossPercent || 0)))
  };
}

export function buildHistoryCompareRow(record: RunHistoryRecord): HistoryCompareRow {
  const overall = record.rows.find((row) => row.label === "overall") || record.rows[0];
  const business = businessOverview(record.businessSummary);
  const wireGuard = historyWireGuardCounts(record);
  const tunnel = historyTunnelMetrics(record);
  return {
    key: record.id,
    id: record.id,
    name: record.name || record.id,
    status: record.status || "-",
    mode: record.mode || "-",
    startedAt: record.startedAt,
    durationSec: Number(record.run?.durationSec || 0),
    concurrency: Number(record.run?.concurrency || 0),
    scenarios: (record.scenarioNames || []).join(", ") || "-",
    agents: historyAgentLabels(record),
    controlSamples: Number(overall?.samples || 0),
    controlTps: Number(overall?.tps || 0),
    controlP95: Number(overall?.p95 || 0),
    controlP99: Number(overall?.p99 || 0),
    controlErrorRate: Number(overall?.errorRate || 0),
    businessTotal: business.total,
    businessSuccessRate: business.successRate * 100,
    businessRps: business.rps,
    businessDownloadMbps: business.downloadMbps,
    businessUploadMbps: business.uploadMbps,
    businessMaxConnections: Number(business.capacity?.max_business_tcp_tls_connections || 0),
    wireGuardReady: wireGuard.ready,
    wireGuardTotal: wireGuard.total,
    tunnelSamples: tunnel.samples,
    tunnelMaxRxMbps: tunnel.maxRx,
    tunnelMaxLossPercent: tunnel.maxLoss
  };
}

export function buildHistoryCompareCsv(rows: HistoryCompareRow[], baseline?: HistoryCompareRow): string {
  const headers = [
    "task_id", "name", "is_baseline", "status", "mode", "started_at", "duration_sec", "concurrency", "scenarios", "agents",
    "control_samples", "control_tps", "control_tps_delta_vs_baseline", "control_p95_ms", "control_p95_delta_vs_baseline", "control_p99_ms", "control_error_rate_percent",
    "business_total", "business_success_rate_percent", "business_rps", "business_rps_delta_vs_baseline", "business_download_mbps", "business_download_delta_vs_baseline", "business_upload_mbps", "business_max_connections",
    "wireguard_ready", "wireguard_total", "tunnel_samples", "tunnel_max_rx_mbps", "tunnel_rx_delta_vs_baseline", "tunnel_max_loss_percent"
  ];
  const body = rows.map((row) => [
    row.id, row.name, baseline?.id === row.id ? "true" : "false", row.status, row.mode, row.startedAt, row.durationSec, row.concurrency, row.scenarios, row.agents,
    row.controlSamples, fixedNumber(row.controlTps), baseline ? fixedNumber(deltaNumber(row.controlTps, baseline.controlTps)) : "", fixedNumber(row.controlP95), baseline ? fixedNumber(deltaNumber(row.controlP95, baseline.controlP95)) : "", fixedNumber(row.controlP99), fixedNumber(row.controlErrorRate),
    row.businessTotal, fixedNumber(row.businessSuccessRate), fixedNumber(row.businessRps), baseline ? fixedNumber(deltaNumber(row.businessRps, baseline.businessRps)) : "", fixedNumber(row.businessDownloadMbps), baseline ? fixedNumber(deltaNumber(row.businessDownloadMbps, baseline.businessDownloadMbps)) : "", fixedNumber(row.businessUploadMbps), row.businessMaxConnections,
    row.wireGuardReady, row.wireGuardTotal, row.tunnelSamples, fixedNumber(row.tunnelMaxRxMbps), baseline ? fixedNumber(deltaNumber(row.tunnelMaxRxMbps, baseline.tunnelMaxRxMbps)) : "", fixedNumber(row.tunnelMaxLossPercent, 3)
  ].map(csvCell).join(","));
  return [headers.join(","), ...body].join("\n");
}

export function buildHistoryCompareMarkdown(rows: HistoryCompareRow[], baseline?: HistoryCompareRow): string {
  const generatedAt = new Date().toLocaleString();
  const bestControl = rows.reduce((best, row) => row.controlTps > best.controlTps ? row : best, rows[0]);
  const bestBusiness = rows.reduce((best, row) => row.businessRps > best.businessRps ? row : best, rows[0]);
  const bestTunnel = rows.reduce((best, row) => row.tunnelMaxRxMbps > best.tunnelMaxRxMbps ? row : best, rows[0]);
  return [
    "# SDP 压测历史任务对比",
    `生成时间：${generatedAt}`,
    "",
    "## 对比结论",
    baseline ? `- 基线任务：${baseline.name}，开始时间 ${baseline.startedAt}。` : "- 未设置基线，本报告只做横向排名，不输出回归差值判断。",
    `- 控制层最高 TPS：${bestControl?.name || "-"}，${fixedNumber(bestControl?.controlTps)} TPS，P95 ${fixedNumber(bestControl?.controlP95)}ms。`,
    `- 业务层最高 RPS：${bestBusiness?.name || "-"}，${fixedNumber(bestBusiness?.businessRps)} RPS，成功率 ${fixedNumber(bestBusiness?.businessSuccessRate)}%。`,
    `- 隧道最高接收吞吐：${bestTunnel?.name || "-"}，${fixedNumber(bestTunnel?.tunnelMaxRxMbps)} Mbps。`,
    "",
    "## 对比明细",
    markdownTable(
      ["任务", "基线", "状态", "开始时间", "场景", "并发", "控制TPS/P95/错误率", "业务RPS/成功率/下载", "WG Ready", "隧道RX/丢包"],
      rows.map((row) => [
        row.name,
        baseline?.id === row.id ? "是" : "否",
        row.status,
        row.startedAt,
        row.scenarios,
        row.concurrency,
        `${valueWithDelta(row.controlTps, baseline?.controlTps)} / ${valueWithDelta(row.controlP95, baseline?.controlP95, "ms")} / ${fixedNumber(row.controlErrorRate)}%`,
        `${valueWithDelta(row.businessRps, baseline?.businessRps)} / ${fixedNumber(row.businessSuccessRate)}% / ${valueWithDelta(row.businessDownloadMbps, baseline?.businessDownloadMbps, "Mbps")}`,
        `${row.wireGuardReady}/${row.wireGuardTotal}`,
        `${valueWithDelta(row.tunnelMaxRxMbps, baseline?.tunnelMaxRxMbps, "Mbps")} / ${fixedNumber(row.tunnelMaxLossPercent, 3)}%`
      ])
    ),
    "",
    "## 说明",
    "- 对比数据来自历史任务快照，用于同环境多轮压测横向比较。",
    "- 正式结论仍建议打开单次任务报告，结合 HTML/JSON/CSV 的明细证据确认。"
  ].join("\n");
}
