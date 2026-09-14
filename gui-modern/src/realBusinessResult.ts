import type { RealBusinessScenarioMetric } from "./types";

const USER_STATE_LABELS: Array<{ key: string; name: string }> = [
  { key: "pending", name: "待启动" },
  { key: "initializing", name: "初始化中" },
  { key: "ready", name: "Ready" },
  { key: "online", name: "在线有效" },
  { key: "business_running", name: "业务中" },
  { key: "cleanup", name: "清理中" },
  { key: "done", name: "完成" },
  { key: "failed", name: "失败" }
];

function numberValue(value: unknown): number {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function displayLatency(value: unknown): number {
  const parsed = numberValue(value);
  return parsed >= 30000 ? 0 : parsed;
}

export function visibleRealBusinessUserStates(states: Record<string, unknown> | undefined) {
  return USER_STATE_LABELS
    .map((item) => ({ ...item, value: numberValue(states?.[item.key]) }))
    .filter((item) => item.value > 0);
}

export function realBusinessActionHasEvidence(item: any): boolean {
  if (!item || typeof item !== "object") return false;
  const count = numberValue(item.samples)
    + numberValue(item.success_count ?? item.success)
    + numberValue(item.fail_count ?? item.fail)
    + numberValue(item.skipped);
  return count > 0
    || Boolean(String(item.reason || "").trim())
    || (Array.isArray(item.missing_vars) && item.missing_vars.length > 0);
}

export function hasRealBusinessResult(summary: any): boolean {
  if (!summary || typeof summary !== "object") return false;
  if (Array.isArray(summary.scenario_results) && summary.scenario_results.length > 0) return true;
  if (!String(summary.kind || "").startsWith("mixed_journey")) return false;
  const journeys = summary.metric_model?.journey_metrics;
  if (Array.isArray(journeys) && journeys.some((item: any) => numberValue(item?.completed) + numberValue(item?.failed) > 0)) return true;
  if (numberValue(summary.total_users) + numberValue(summary.completed_users) + numberValue(summary.failed_users) > 0) return true;
  return Object.values(summary.stages || {}).some((stage: any) => numberValue(stage?.success) + numberValue(stage?.fail) > 0);
}

export function realBusinessScenarioMetrics(summary: any): RealBusinessScenarioMetric[] {
  const elapsedSec = Math.max(1, numberValue(summary?.elapsed_sec) || 1);
  const scenarioResults = Array.isArray(summary?.scenario_results) ? summary.scenario_results : [];
  if (scenarioResults.length) {
    const grouped = new Map<string, any>();
    scenarioResults.forEach((item: any, index: number) => {
      const scenarioName = String(item?.scenario_name || item?.name || "").trim();
      const scenarioId = String(item?.scenario_id || scenarioName || `scenario-${index}`);
      const business = item?.business || {};
      const businessStage = item?.stages?.business || {};
      const requests = numberValue(business.total_requests) || numberValue(businessStage.success) + numberValue(businessStage.fail);
      const avgMs = displayLatency(business.latency_success?.avg_ms ?? business.avg_ms ?? businessStage.avg_ms);
      const current = grouped.get(scenarioId) || {
        scenarioId,
        scenarioName: scenarioName || scenarioId || "-",
        completed: 0,
        failed: 0,
        requests: 0,
        avgWeighted: 0,
        p95Ms: 0,
        p99Ms: 0
      };
      current.completed += numberValue(item?.completed_users);
      current.failed += numberValue(item?.failed_users);
      current.requests += requests;
      current.avgWeighted += avgMs * requests;
      current.p95Ms = Math.max(current.p95Ms, displayLatency(business.latency_success?.p95_ms ?? business.p95_ms ?? businessStage.p95_ms));
      current.p99Ms = Math.max(current.p99Ms, displayLatency(business.latency_success?.p99_ms ?? business.p99_ms ?? businessStage.p99_ms));
      grouped.set(scenarioId, current);
    });
    return [...grouped.values()].map((item) => {
      const total = item.completed + item.failed;
      return {
        scenarioId: item.scenarioId,
        scenarioName: item.scenarioName,
        scenarioTps: item.completed / elapsedSec,
        completed: item.completed,
        success: item.completed,
        failed: item.failed,
        successRate: total > 0 ? item.completed / total : 0,
        avgMs: item.requests > 0 ? item.avgWeighted / item.requests : 0,
        p95Ms: item.p95Ms,
        p99Ms: item.p99Ms
      };
    }).sort((a, b) => b.completed + b.failed - (a.completed + a.failed));
  }

  const journeys = Array.isArray(summary?.metric_model?.journey_metrics) ? summary.metric_model.journey_metrics : [];
  return journeys.map((item: any) => {
    const completed = numberValue(item.completed);
    const failed = numberValue(item.failed);
    const total = completed + failed;
    return {
      scenarioId: String(item.journey_id || item.journeyId || item.scenario_id || item.scenarioId || item.id || item.name || ""),
      scenarioName: String(item.name || item.scenario_name || item.scenarioName || item.journey_id || item.journeyId || "-"),
      scenarioTps: numberValue(item.tps ?? item.scenario_tps ?? item.scenarioTps) || completed / elapsedSec,
      completed,
      success: completed,
      failed,
      successRate: total > 0 ? completed / total : 0,
      avgMs: displayLatency(item.avg_ms ?? item.avgMs),
      p95Ms: displayLatency(item.p95_ms ?? item.p95Ms),
      p99Ms: displayLatency(item.p99_ms ?? item.p99Ms)
    };
  });
}
