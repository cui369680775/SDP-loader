/**
 * 验收结论 → 报告。
 *
 * 页面上四项验收（隧道吞吐 / 最大在线 / 最大并发 / 新建连接）跑完后，结论只存在
 * 组件本地 state 里，总报告导出时完全看不到验收目标这一层。这里把每条结论落成
 * 一份可序列化的记录（目标、实测、判定、依据、时序采样），提供
 * Markdown / HTML / CSV / JSON 四种导出，图用自绘 SVG 内嵌，不依赖运行时图表库。
 */

export type AcceptanceMetricKey = "tunnel" | "online_users" | "concurrent_connections" | "new_connections";

export type AcceptanceVerdictState = "pass" | "fail" | "inconclusive";

export type AcceptanceSeriesPoint = { time: string; value: number };

export type AcceptanceProbeRow = { target: number; actual?: number; state: string; explanation: string };

export type AcceptanceVerdictRecord = {
  metric: AcceptanceMetricKey;
  metricLabel: string;
  state: AcceptanceVerdictState;
  target: number;
  actual: number | null;
  unit: string;
  /** 与页面横幅一致的结论标题，例如“最大在线用户数：达标 (300 / 300 用户)”。 */
  headline: string;
  rateText: string;
  /** 判定依据：稳态口径、Agent 资源归因、无法判定的缺证据说明等。 */
  description: string;
  firstFailure?: string;
  judgedAt: string;
  agents: string[];
  targetEndpoint?: string;
  seriesTitle?: string;
  series: AcceptanceSeriesPoint[];
  probeRows?: AcceptanceProbeRow[];
};

export const ACCEPTANCE_METRIC_ORDER: AcceptanceMetricKey[] = ["tunnel", "online_users", "concurrent_connections", "new_connections"];

const METRIC_LABELS: Record<AcceptanceMetricKey, string> = {
  tunnel: "最大隧道吞吐量",
  online_users: "最大在线用户数",
  concurrent_connections: "最大并发连接数",
  new_connections: "新建连接数/秒"
};

const STATE_LABELS: Record<AcceptanceVerdictState, string> = {
  pass: "达标",
  fail: "未达标",
  inconclusive: "无法判定"
};

export function acceptanceMetricLabel(metric: AcceptanceMetricKey): string {
  return METRIC_LABELS[metric] || metric;
}

export function acceptanceStateLabel(state: AcceptanceVerdictState): string {
  return STATE_LABELS[state] || state;
}

export function isTerminalAcceptanceState(state: string | undefined): state is AcceptanceVerdictState {
  return state === "pass" || state === "fail" || state === "inconclusive";
}

export function acceptanceRate(record: Pick<AcceptanceVerdictRecord, "target" | "actual">): string {
  if (record.actual === null || record.target <= 0) return "-";
  return `${((record.actual / record.target) * 100).toFixed(1)}%`;
}

/* ---------------- 结论仓库：每个验收项只保留最近一条终态结论 ---------------- */

const STORE_KEY = "quic-loader-acceptance-verdicts-v1";
let store: AcceptanceVerdictRecord[] = loadPersistedVerdicts();
const listeners = new Set<() => void>();

// Verdicts used to live only in this module's memory: refreshing the page or
// opening a new session lost every 验收 conclusion, and the history record kept
// no acceptance layer either, so reports exported from a restored history entry
// silently had no 验收目标对照. Persist them next to the model and let the run
// history carry a copy so restoring a record repopulates the report.
function loadPersistedVerdicts(): AcceptanceVerdictRecord[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item.metric === "string" && typeof item.state === "string");
  } catch {
    return [];
  }
}

function persistVerdicts(): void {
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // 存储不可用（隐私模式/配额）时结论只留在内存，导出仍可在本会话使用。
  }
}

export function getAcceptanceVerdicts(): AcceptanceVerdictRecord[] {
  return [...store];
}

export function subscribeAcceptanceVerdicts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function recordAcceptanceVerdict(record: AcceptanceVerdictRecord): void {
  const next = store.filter((item) => item.metric !== record.metric);
  next.push(record);
  next.sort((a, b) => ACCEPTANCE_METRIC_ORDER.indexOf(a.metric) - ACCEPTANCE_METRIC_ORDER.indexOf(b.metric));
  if (JSON.stringify(next) === JSON.stringify(store)) return;
  store = next;
  persistVerdicts();
  listeners.forEach((listener) => listener());
}

/** Restore verdicts captured in a run-history record (history 恢复/报告导出场景). */
export function restoreAcceptanceVerdicts(records: AcceptanceVerdictRecord[] | undefined | null): void {
  if (!Array.isArray(records) || !records.length) return;
  const valid = records.filter((item) => item && typeof item.metric === "string" && typeof item.state === "string");
  if (!valid.length) return;
  const byMetric = new Map(store.map((item) => [item.metric, item] as const));
  for (const item of valid) byMetric.set(item.metric, item);
  const next = [...byMetric.values()].sort(
    (a, b) => ACCEPTANCE_METRIC_ORDER.indexOf(a.metric) - ACCEPTANCE_METRIC_ORDER.indexOf(b.metric)
  );
  store = next;
  persistVerdicts();
  listeners.forEach((listener) => listener());
}

export function clearAcceptanceVerdicts(): void {
  if (!store.length) return;
  store = [];
  persistVerdicts();
  listeners.forEach((listener) => listener());
}

/* ---------------- SVG 图 ---------------- */

export type AcceptanceFigure = { id: string; title: string; svg: string };

const FIG_W = 720;
const FIG_H = 240;
const PAD = { l: 56, r: 16, t: 16, b: 28 };

function escapeXml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatValue(value: number): string {
  if (!Number.isFinite(value)) return "-";
  if (Math.abs(value) >= 100) return value.toFixed(0);
  if (Math.abs(value) >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

export function buildAcceptanceFigure(record: AcceptanceVerdictRecord): AcceptanceFigure | null {
  const series = (record.series || []).filter((point) => Number.isFinite(point.value));
  if (series.length < 2) return null;
  const values = series.map((point) => point.value);
  const maxValue = Math.max(...values, record.target, 1) * 1.1;
  const innerW = FIG_W - PAD.l - PAD.r;
  const innerH = FIG_H - PAD.t - PAD.b;
  const x = (index: number) => PAD.l + (index * innerW) / Math.max(1, series.length - 1);
  const y = (value: number) => FIG_H - PAD.b - (Math.max(0, value) / maxValue) * innerH;
  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const gy = (FIG_H - PAD.b) - ratio * innerH;
    const label = formatValue(ratio * maxValue);
    return `<line class="axis" x1="${PAD.l}" y1="${gy.toFixed(1)}" x2="${FIG_W - PAD.r}" y2="${gy.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>
    <text x="${PAD.l - 6}" y="${(gy + 3).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10">${label}</text>`;
  }).join("");
  const points = series.map((point, index) => `${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ");
  const targetY = y(record.target).toFixed(1);
  const first = series[0];
  const last = series[series.length - 1];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${FIG_W} ${FIG_H}" role="img" aria-label="${escapeXml(record.metricLabel)}趋势">
  <rect x="0" y="0" width="${FIG_W}" height="${FIG_H}" fill="#ffffff"/>
  ${gridLines}
  <line class="axis" x1="${PAD.l}" y1="${FIG_H - PAD.b}" x2="${FIG_W - PAD.r}" y2="${FIG_H - PAD.b}" stroke="#94a3b8" stroke-width="1"/>
  <line x1="${PAD.l}" y1="${targetY}" x2="${FIG_W - PAD.r}" y2="${targetY}" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="6 4"/>
  <text x="${FIG_W - PAD.r}" y="${(Number(targetY) - 4).toFixed(1)}" text-anchor="end" fill="#b45309" font-size="10">目标 ${escapeXml(record.target)} ${escapeXml(record.unit)}</text>
  <polyline fill="none" stroke="#2563eb" stroke-width="2" points="${points}"/>
  <text x="${PAD.l}" y="${FIG_H - 8}" fill="#64748b" font-size="10">${escapeXml(first.time)}</text>
  <text x="${FIG_W - PAD.r}" y="${FIG_H - 8}" text-anchor="end" fill="#64748b" font-size="10">${escapeXml(last.time)}（${escapeXml(record.seriesTitle || record.metricLabel)}）</text>
</svg>`;
  return { id: `acceptance-${record.metric}`, title: `${record.metricLabel}趋势`, svg };
}

export function acceptanceFigureDataUri(svg: string): string {
  const base64 = typeof btoa === "function"
    ? btoa(String.fromCharCode(...new TextEncoder().encode(svg)))
    : Buffer.from(svg, "utf-8").toString("base64");
  return `data:image/svg+xml;base64,${base64}`;
}

/* ---------------- 导出构建器 ---------------- */

export type AcceptanceReportOptions = {
  generatedAt?: string;
  environment?: string;
};

const SERIES_PREVIEW = 200;

function actualText(record: AcceptanceVerdictRecord): string {
  if (record.actual === null || !Number.isFinite(record.actual)) return "-";
  return `${formatValue(record.actual)} ${record.unit}`.trim();
}

function targetText(record: AcceptanceVerdictRecord): string {
  return `${formatValue(record.target)} ${record.unit}`.trim();
}

function overviewTableRows(records: AcceptanceVerdictRecord[]): string[][] {
  return records.map((record) => [
    record.metricLabel,
    targetText(record),
    actualText(record),
    acceptanceStateLabel(record.state),
    acceptanceRate(record),
    record.judgedAt
  ]);
}

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildAcceptanceMarkdownReport(records: AcceptanceVerdictRecord[], options: AcceptanceReportOptions = {}): string {
  const generatedAt = options.generatedAt || new Date().toLocaleString();
  const lines: string[] = [
    "# 验收结论报告",
    `生成时间：${generatedAt}`,
    ""
  ];
  if (!records.length) {
    lines.push("> 暂无已完成的验收结论记录。在验收页完成任意一项验收后再次导出。", "");
    return lines.join("\n");
  }
  const agents = [...new Set(records.flatMap((record) => record.agents || []))];
  const endpoints = [...new Set(records.map((record) => record.targetEndpoint).filter(Boolean))] as string[];
  lines.push(
    `- 执行 Agent：${agents.length ? agents.join("、") : "-"}`,
    `- 被测目标：${endpoints.length ? endpoints.join("、") : "-"}`,
    "",
    "## 结论总览",
    `| 验收项 | 目标 | 实测 | 结论 | 达成率 | 判定时间 |`,
    `| --- | --- | --- | --- | --- | --- |`,
    ...overviewTableRows(records).map((row) => `| ${row.join(" | ")} |`),
    ""
  );
  records.forEach((record, index) => {
    lines.push(
      `## ${index + 1}. ${record.metricLabel}`,
      `- 结论：${acceptanceStateLabel(record.state)}（${record.headline}）`,
      `- 目标：${targetText(record)}；实测：${actualText(record)}；达成率：${acceptanceRate(record)}`,
      `- 判定说明：${record.description || "-"}`,
      `- 首个失败样本：${record.firstFailure || "-"}`,
      `- 判定时间：${record.judgedAt}`
    );
    if (record.probeRows?.length) {
      lines.push(
        "",
        "探测档位：",
        `| 档位目标 | 实测 | 结果 | 说明 |`,
        `| --- | --- | --- | --- |`,
        ...record.probeRows.map((row) => `| ${row.target} | ${row.actual === undefined ? "-" : formatValue(row.actual)} | ${row.state} | ${row.explanation || "-"} |`)
      );
    }
    const figure = buildAcceptanceFigure(record);
    if (figure) {
      lines.push("", `![${figure.title}](${acceptanceFigureDataUri(figure.svg)})`);
    }
    if (record.series.length) {
      const preview = record.series.slice(-SERIES_PREVIEW);
      lines.push(
        "",
        `采样数据（共 ${record.series.length} 点${preview.length < record.series.length ? `，导出最近 ${preview.length} 点` : ""}，${record.seriesTitle || record.metricLabel}）：`,
        `| 时间 | 数值(${record.unit}) |`,
        `| --- | --- |`,
        ...preview.map((point) => `| ${point.time} | ${formatValue(point.value)} |`)
      );
    }
    lines.push("");
  });
  return lines.join("\n");
}

export function buildAcceptanceHtmlReport(records: AcceptanceVerdictRecord[], options: AcceptanceReportOptions = {}): string {
  const generatedAt = options.generatedAt || new Date().toLocaleString();
  const esc = escapeXml;
  const overview = overviewTableRows(records)
    .map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`)
    .join("");
  const details = records.map((record, index) => {
    const figure = buildAcceptanceFigure(record);
    const series = record.series.slice(-SERIES_PREVIEW).map((point) => `<tr><td>${esc(point.time)}</td><td>${esc(formatValue(point.value))}</td></tr>`).join("");
    return `<section>
  <h3>${index + 1}. ${esc(record.metricLabel)}</h3>
  <table><tbody>
    <tr><th>结论</th><td>${esc(acceptanceStateLabel(record.state))}（${esc(record.headline)}）</td></tr>
    <tr><th>目标</th><td>${esc(targetText(record))}</td></tr>
    <tr><th>实测</th><td>${esc(actualText(record))}</td></tr>
    <tr><th>达成率</th><td>${esc(acceptanceRate(record))}</td></tr>
    <tr><th>判定说明</th><td>${esc(record.description || "-")}</td></tr>
    <tr><th>首个失败样本</th><td>${esc(record.firstFailure || "-")}</td></tr>
    <tr><th>判定时间</th><td>${esc(record.judgedAt)}</td></tr>
  </tbody></table>
  ${figure ? `<img alt="${esc(figure.title)}" src="${acceptanceFigureDataUri(figure.svg)}" style="width:100%;max-width:960px;border:1px solid #e2e8f0;border-radius:6px;margin:8px 0 16px"/>` : ""}
  ${series ? `<details><summary>采样数据（共 ${record.series.length} 点${record.series.length > SERIES_PREVIEW ? `，展示最近 ${SERIES_PREVIEW} 点` : ""}）</summary><table><thead><tr><th>时间</th><th>数值(${esc(record.unit)})</th></tr></thead><tbody>${series}</tbody></table></details>` : ""}
</section>`;
  }).join("\n");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>验收结论报告</title>
<style>
  @page{size:A4;margin:14mm}
  body{font-family:Arial,"Microsoft YaHei",sans-serif;margin:0;padding:24px;color:#172033;background:#eef2f6;line-height:1.5}
  .report{max-width:1080px;margin:0 auto;padding:28px 32px;background:#fff}
  h1{font-size:24px;margin:0 0 8px} h2{font-size:18px;margin:28px 0 10px;padding-bottom:6px;border-bottom:2px solid #dde3ea}
  h3{font-size:15px;margin:20px 0 8px}
  .meta{color:#667085;margin-bottom:16px}
  table{border-collapse:collapse;width:100%;font-size:13px;margin:0 0 14px} th,td{border:1px solid #dde3ea;padding:7px 8px;text-align:left;vertical-align:top}
  th{background:#f8fafc;white-space:nowrap}
  @media print{body{padding:0;background:#fff}.report{max-width:none;padding:0}}
</style>
</head>
<body>
<main class="report">
  <h1>验收结论报告</h1>
  <div class="meta">生成时间：${esc(generatedAt)}</div>
  <h2>结论总览</h2>
  ${records.length ? `<table><thead><tr><th>验收项</th><th>目标</th><th>实测</th><th>结论</th><th>达成率</th><th>判定时间</th></tr></thead><tbody>${overview}</tbody></table>` : "<p>暂无已完成的验收结论记录。</p>"}
  ${details}
</main>
</body>
</html>`;
}

export function buildAcceptanceCsvReport(records: AcceptanceVerdictRecord[], options: AcceptanceReportOptions = {}): string {
  const generatedAt = options.generatedAt || new Date().toLocaleString();
  const sections: string[] = [
    [
      "acceptance_verdict,metric,target,target_unit,actual,actual_unit,state,rate,judged_at,agents,target_endpoint,headline,description,first_failure",
      ...records.map((record) => [
        "acceptance_verdict",
        csvCell(record.metricLabel),
        csvCell(record.target),
        csvCell(record.unit),
        csvCell(record.actual === null ? "" : record.actual),
        csvCell(record.unit),
        csvCell(acceptanceStateLabel(record.state)),
        csvCell(acceptanceRate(record)),
        csvCell(record.judgedAt),
        csvCell((record.agents || []).join("/")),
        csvCell(record.targetEndpoint || ""),
        csvCell(record.headline),
        csvCell(record.description),
        csvCell(record.firstFailure || "")
      ].join(","))
    ].join("\n")
  ];
  records.forEach((record) => {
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
  sections.push(`report_meta,generated_at,verdict_count,verdicts,${csvCell(generatedAt)},${records.length},${csvCell(acceptanceStateLabelSummary(records))}`);
  return sections.join("\n\n");
}

function acceptanceStateLabelSummary(records: AcceptanceVerdictRecord[]): string {
  if (!records.length) return "无";
  const counts = ACCEPTANCE_METRIC_ORDER
    .map((metric) => {
      const record = records.find((item) => item.metric === metric);
      return record ? `${record.metricLabel}=${acceptanceStateLabel(record.state)}` : "";
    })
    .filter(Boolean);
  return counts.join("；");
}

export function buildAcceptanceJsonReport(records: AcceptanceVerdictRecord[], options: AcceptanceReportOptions = {}): string {
  return JSON.stringify({
    generatedAt: options.generatedAt || new Date().toISOString(),
    verdictCount: records.length,
    summary: acceptanceStateLabelSummary(records),
    records: records.map((record) => ({
      ...record,
      stateLabel: acceptanceStateLabel(record.state),
      rate: acceptanceRate(record),
      figureSvg: buildAcceptanceFigure(record)?.svg || ""
    }))
  }, null, 2);
}
