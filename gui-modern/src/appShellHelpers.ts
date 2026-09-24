import { Typography } from "antd";
import { createElement, type ReactNode } from "react";
import type { Agent } from "./managerClient";
import type { JmxImportPreview } from "./jmx_import_v2";
import type { MonitoringSnapshot } from "./monitoringTypes";
import type { AppModel, InterfaceTemplate, ReadyDiagnosticsSummary, RealBusinessScenarioMetric } from "./types";
import { isTerminalJobStatus, normalizeFinishedAt } from "./runJob";
import { parseCsvLine } from "./appShellDataHelpers";

const { Text } = Typography;

export const CSV_CACHE_KEY = "quic-loader.csv-cache.v1";

export function requestUrlFromFailureSample(item: any): string {
  const request = item?.request;
  if (!request) return "";
  if (typeof request === "string") {
    try {
      const parsed = JSON.parse(request);
      return parsed?.url || "";
    } catch {
      const match = request.match(/https?:\/\/[^\s"'}]+/);
      return match?.[0] || "";
    }
  }
  return request?.url || "";
}

export function compactMixedFailureSamples(samples: any[], limit = 100) {
  const byKey = new Map<string, any>();
  for (const raw of samples || []) {
    const item = raw || {};
    const key = [
      item.stage || "business",
      item.user || "",
      item.interface || item.scenario || "",
      requestUrlFromFailureSample(item),
      item.error_type || "",
      item.error_msg || ""
    ].join("\u0000");
    const current = byKey.get(key);
    if (!current || (!current.namespace && item.namespace) || (!current.output_dir && item.output_dir)) {
      byKey.set(key, item);
    }
  }
  return [...byKey.values()].slice(0, limit);
}

export function mixedJobErrorDetail(job: { label?: string; status?: string; error?: string; summary?: any }) {
  const summary = job.summary || {};
  const top = Array.isArray(summary.failure_top) ? summary.failure_top : [];
  const sample = compactMixedFailureSamples([
    ...(Array.isArray(summary.failure_samples) ? summary.failure_samples : []),
    ...(Array.isArray(summary.business?.failure_samples) ? summary.business.failure_samples : [])
  ], 1)[0];
  const topText = top.slice(0, 3).map((item: any) => `${item.stage || "-"}:${item.reason || "-"}(${Number(item.count || 0)})`).join("；");
  if (sample) {
    const url = requestUrlFromFailureSample(sample);
    const who = [sample.user, sample.namespace].filter(Boolean).join("/");
    const msg = sample.error_msg || sample.error_type || "失败样本未返回错误信息";
    return `${topText || job.error || job.status || "失败"}；样本 ${who || "-"} ${sample.interface || sample.scenario || "-"}${url ? ` ${url}` : ""}: ${msg}`;
  }
  return topText || summary.error || job.error || job.status || "-";
}

export function snapshotFromMonitoringStart(response: unknown): MonitoringSnapshot {
  const snapshot = response && typeof response === "object" && "snapshot" in response
    ? (response as { snapshot?: unknown }).snapshot
    : response;
  if (!snapshot || typeof snapshot !== "object" || !("monitor_run_id" in snapshot) || typeof snapshot.monitor_run_id !== "string" || !snapshot.monitor_run_id) {
    throw new Error("监控执行端未返回任务ID");
  }
  return snapshot as MonitoringSnapshot;
}

export function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function loadCsvCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CSV_CACHE_KEY) || "{}");
    return {
      content: String(cached.content || ""),
      name: String(cached.name || ""),
      source: String(cached.source || "")
    };
  } catch {
    return { content: "", name: "", source: "" };
  }
}

export function extractCsvDeviceFingerprints(csvText: string): string[] {
  const lines = csvText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim());
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((item) => item.trim().toLowerCase());
  const candidates = ["devfp", "dev_fp", "devicefingerprint", "device_fingerprint", "fingerprint", "devid", "dev_id"];
  const indexes = headers
    .map((header, index) => candidates.includes(header) ? index : -1)
    .filter((index) => index >= 0);
  if (!indexes.length) return [];
  const values = new Set<string>();
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    for (const index of indexes) {
      const value = String(cols[index] || "").trim();
      if (value) values.add(value);
    }
  }
  return Array.from(values);
}

export function move<T>(arr: T[], from: number, to: number): T[] {
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function fileNameFromPath(path: string): string {
  const p = path.replace(/\\/g, "/");
  const parts = p.split("/");
  return parts[parts.length - 1] || "users.csv";
}

export function displayPath(path: string): string {
  return String(path || "").replace(/^\\\\\?\\/, "");
}

export function debugPayloadForDisplay(payload: any): any {
  const { csv_content: _csvContent, scenario_content: scenarioContent, ...rest } = payload || {};
  let scenario: any = scenarioContent;
  try {
    scenario = JSON.parse(String(scenarioContent || "{}"));
  } catch {
    scenario = scenarioContent;
  }
  return {
    ...rest,
    csv_content: _csvContent ? `[已加载 CSV，长度 ${String(_csvContent).length} 字符]` : "",
    scenario_content: scenario
  };
}

export function normalizeImported(preview: JmxImportPreview, existing: InterfaceTemplate[], replaceTemplates: boolean): JmxImportPreview {
  const idMap = new Map<string, string>();
  const used = new Set<string>(replaceTemplates ? [] : existing.map((t) => t.id));
  const templates: InterfaceTemplate[] = [];
  for (const tpl of preview.templates) {
    let nextId = tpl.id;
    let idx = 2;
    while (used.has(nextId)) {
      nextId = `${tpl.id}_${idx}`;
      idx += 1;
    }
    used.add(nextId);
    idMap.set(tpl.id, nextId);
    templates.push({ ...tpl, id: nextId });
  }
  const aliasUsed = new Set<string>();
  const steps = preview.autoScenario.steps.map((step) => {
    const remappedId = idMap.get(step.templateId) || step.templateId;
    let alias = step.alias;
    let i = 2;
    while (aliasUsed.has(alias)) {
      alias = `${step.alias}_${i}`;
      i += 1;
    }
    aliasUsed.add(alias);
    return { ...step, templateId: remappedId, alias };
  });
  return { templates, autoScenario: { ...preview.autoScenario, steps } };
}

export function shortTime(value: string): string {
  if (!value) return "-";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleTimeString();
}

export function fixedNumber(value: unknown, digits = 2): string {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
}

export function normalizeBusinessP95ForDisplay(value: unknown): number {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // 30s is the common request-timeout sentinel. Treat it as a failure signal,
  // not as a real latency percentile in the business-facing result view.
  if (n >= 30000) return 0;
  return n;
}

export function roundNumber(value: unknown, digits = 3): number {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Number(n.toFixed(digits)) : 0;
}

export function mixedReadyDiagnostics(summary: any): ReadyDiagnosticsSummary | null {
  const value = summary?.ready_diagnostics || summary?.metric_model?.ready_diagnostics;
  return value && typeof value === "object" ? value as ReadyDiagnosticsSummary : null;
}

export function realBusinessScenarioMetrics(summary: any): RealBusinessScenarioMetric[] {
  const metricModel = summary?.metric_model || {};
  const journeys = Array.isArray(metricModel.journey_metrics) ? metricModel.journey_metrics : [];
  const elapsedSec = Math.max(1, Number(summary?.elapsed_sec || 1));
  if (journeys.length) {
    return journeys.map((item: any) => {
      const completed = Number(item.completed || 0);
      const failed = Number(item.failed || 0);
      const total = completed + failed;
      return {
        scenarioId: String(item.journeyId || item.scenarioId || item.id || item.name || ""),
        scenarioName: String(item.name || item.scenarioName || item.journeyId || "-"),
        scenarioTps: Number(item.tps || item.scenarioTps || (completed > 0 ? completed / elapsedSec : 0)),
        completed,
        success: completed,
        failed,
        successRate: total > 0 ? completed / total : 0,
        avgMs: Number(item.avgMs || item.avg_ms || 0),
        p95Ms: normalizeBusinessP95ForDisplay(Number(item.p95Ms || item.p95_ms || 0)),
        p99Ms: normalizeBusinessP95ForDisplay(Number(item.p99Ms || item.p99_ms || 0))
      };
    });
  }
  const rows = Array.isArray(summary?.scenario_results) ? summary.scenario_results : [];
  return rows.map((item: any, index: number) => {
    const completed = Number(item.completed_users || 0);
    const failed = Number(item.failed_users || 0);
    const total = completed + failed;
    return {
      scenarioId: String(item.scenario_id || `scenario-${index}`),
      scenarioName: String(item.scenario_name || item.scenario_id || "-"),
      scenarioTps: Number(item.scenario_tps || item.scenarioTps || (completed > 0 ? completed / elapsedSec : 0)),
      completed,
      success: completed,
      failed,
      successRate: total > 0 ? completed / total : 0,
      avgMs: Number(item.avg_ms || item.business?.avg_ms || 0),
      p95Ms: normalizeBusinessP95ForDisplay(Number(item.p95_ms || item.business?.p95_ms || 0)),
      p99Ms: normalizeBusinessP95ForDisplay(Number(item.p99_ms || item.business?.p99_ms || 0))
    };
  });
}

export function secondsBetween(start?: string, end?: string): number {
  if (!start) return 0;
  const startMs = new Date(start).getTime();
  // Go 零时间 finished_at（0001-01-01）视为未结束，回退到 nowMs，避免运行中耗时被钳到 0
  const endMs = normalizeFinishedAt(end) ? new Date(String(end)).getTime() : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 0;
  return Math.floor((endMs - startMs) / 1000);
}

export function formatDurationSec(value: unknown): string {
  const total = Math.max(0, Math.floor(Number(value || 0)));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return min > 0 ? `${min}分${sec.toString().padStart(2, "0")}秒` : `${sec}秒`;
}

export function jobsTimingText(jobs: Array<{ status: string; startedAt?: string; finishedAt?: string; durationSec?: number }>): string {
  if (!jobs.length) return "未启动";
  const runningJobs = jobs.filter((job) => !isTerminalJobStatus(job.status));
  const source = runningJobs.length ? runningJobs : jobs;
  const elapsed = Math.max(...source.map((job) => secondsBetween(job.startedAt, job.finishedAt)), 0);
  const durations = source.map((job) => Number(job.durationSec || 0)).filter((item) => item > 0);
  const duration = durations.length ? Math.max(...durations) : 0;
  const remaining = runningJobs.length && duration > 0 ? Math.max(0, duration - elapsed) : 0;
  return duration > 0
    ? `已运行 ${formatDurationSec(elapsed)} / 计划 ${formatDurationSec(duration)}${runningJobs.length ? `，剩余 ${formatDurationSec(remaining)}` : "，已结束"}`
    : `已运行 ${formatDurationSec(elapsed)}`;
}

export function latencyPercentileText(row?: { fail?: number; latencyPercentilesHidden?: boolean }, value?: unknown): ReactNode {
  if (!row) return "-";
  if (row.latencyPercentilesHidden && Number(value || 0) <= 0) {
    return createElement(Text, { type: "secondary" }, "-（成功样本不足）");
  }
  const n = Number(value || 0);
  return n > 0 ? fixedNumber(n) : "-";
}

export function agentHostName(agent: Agent): string {
  if (agent.host) return agent.host;
  try {
    return new URL(agent.base_url || "").hostname;
  } catch {
    return String(agent.id || "").split(":")[0] || "";
  }
}

export function agentDisplayName(agent: Agent): string {
  return agent.display_name?.trim() || agentHostName(agent) || agent.name || agent.label || agent.id || "-";
}

export function agentResourceText(agent: Agent): string {
  const cpu = agent.cpu_num ? `${agent.cpu_num}核` : "";
  const mem = agent.mem_alloc_mb ? `${fixedNumber(agent.mem_alloc_mb, 0)}MB` : "";
  return [cpu, mem].filter(Boolean).join(" / ") || "-";
}

export type SSHAgentForm = {
  key: string;
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  privateKey: string;
  localPort: number;
  remoteAgentHost: string;
  remoteAgentPort: number;
  installDir: string;
  ensureAgent: boolean;
  uploadBundle: boolean;
  autoReconnect: boolean;
};

export function newSSHAgentForm(): SSHAgentForm {
  return {
    key: `ssh-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: "",
    host: "",
    port: 22,
    user: "",
    password: "",
    privateKey: "",
    localPort: 0,
    remoteAgentHost: "127.0.0.1",
    remoteAgentPort: 18080,
    installDir: "$HOME/quic-remote",
    ensureAgent: true,
    uploadBundle: true,
    autoReconnect: true
  };
}
