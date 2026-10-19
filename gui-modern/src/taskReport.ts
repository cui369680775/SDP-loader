import { businessAgentRows, businessFailureRows, businessGroupRows } from "./businessResult";
import { buildScenarioInterfaceResultTree } from "./resultGrouper";
import { mergeSummaries } from "./resultParser";
import { scopeReportInput, type ReportDomain, type ReportMeta } from "./reportExport";
import type { RunHistoryRecord } from "./runHistory";
import type { ScenarioModel } from "./types";

export function taskReportDomain(record: RunHistoryRecord): ReportDomain {
  return String(record.summary?.kind || "").startsWith("mixed_journey") ? "realBusiness" : record.domain || "control";
}

export function buildTaskReportInput(record: RunHistoryRecord, scenarios: ScenarioModel[]) {
  const domain = taskReportDomain(record);
  const summary = Array.isArray(record.summary) ? mergeSummaries(record.summary) : record.summary;
  const businessSummary = record.businessSummary;
  const jobs = domain === "composite"
    ? [...(record.jobs || []), ...(record.businessJobs || []), ...(record.wireGuardClientsJobs || []), ...(record.tunnelJobs || [])]
    : domain === "tunnel" ? record.tunnelJobs || []
    : domain === "business" ? record.businessJobs || []
    : domain === "wireguard" ? [...(record.wireGuardClientsJobs || []), ...(record.businessJobs || [])]
    : record.jobs || [];
  const monitoring = record.monitoringSnapshot?.test_run_id && record.monitoringSnapshot.test_run_id !== record.id
    ? undefined : record.monitoringSnapshot || record.monitoring;
  const configuredRows = buildScenarioInterfaceResultTree(record.rows || [], scenarios, record.scenarioIds || [], Object.fromEntries((record.scenarioIds || []).map((id) => [id, true])));
  const controlRows = configuredRows.length ? configuredRows : (record.rows || []).filter((row) => row.label !== "overall").map((row) => ({ ...row, level: "interface" as const, scenarioName: "本任务结果" }));
  const input = scopeReportInput({
    rows: controlRows,
    failures: Object.entries(summary?.per_step_errors || {}).flatMap(([label, typeMap]) =>
      Object.entries(typeMap as Record<string, number>).map(([errorType, count]) => ({ label, errorType, errorMsg: "-", count: Number(count || 0) }))
    ),
    meta: {
      jobId: record.id,
      status: record.status,
      source: `历史任务 · ${record.domain || "control"}`,
      scope: "specialty",
      domain,
      domainLabel: ({ control: "控制层", business: "业务访问", wireguard: "客户端", tunnel: "网络链路", realBusiness: "真实业务场景", composite: "综合" })[domain],
      generatedAt: new Date().toLocaleString(),
      mode: record.mode,
      host: record.run.host,
      port: record.run.port,
      durationSec: record.run.durationSec,
      concurrency: record.run.concurrency,
      scenarioNames: record.scenarioNames,
      agents: [...new Set(jobs.map((job) => `${job.label}:${job.baseUrl}`))],
      runtimeLimitations: [...new Set(jobs.flatMap((job) => Array.isArray(job.summary?.runtime_limitations) ? job.summary.runtime_limitations.map(String) : []))],
      acceptance: (record.acceptanceVerdicts || []).filter((verdict) => verdict.testRunId === record.id),
      aiAnalysis: record.aiAnalysis,
      summary,
      monitoring,
      metricScope: "仅包含本任务实际执行的结果；资源监控与性能指标仅表达时间相关性，不自动判定根因。"
    } satisfies ReportMeta,
    tunnels: record.tunnelSamples?.length ? record.tunnelSamples : record.tunnelSummaries || [],
    business: {
      summary: businessSummary,
      scenarios: businessGroupRows(businessSummary?.business_scenarios, "history-scenario", Number(businessSummary?.elapsed_sec || 0)),
      interfaces: businessGroupRows(businessSummary?.business_interfaces, "history-interface", Number(businessSummary?.elapsed_sec || 0)),
      failures: businessFailureRows(businessSummary || {}),
      agents: businessAgentRows(record.businessJobs || []),
      trend: record.businessTrend || []
    },
    wireguard: {
      jobs: record.wireGuardClientsJobs || [],
      clients: record.wireGuardClientHealthRows || [],
      auditRecords: businessSummary?.client_audit_records || []
    },
    controlTrend: record.trend || []
  });
  return { ...input, trend: input.controlTrend };
}
