// Real-business plan derivation, lifted out of
// useAppShellJmxV5ExecutionController.
//
// These nine values (selected rows -> selected scenarios -> workload scenarios
// -> duration -> peak -> summary -> issues) are a pure pipeline: inputs are the
// model and two candidate lists, output is what the plan preview and the start
// guard read. Nothing here writes state, so it can live in its own hook and be
// tested without mounting the 5900-line controller.
//
// Order matters and is deliberate: each step depends on the one above it
// (selected rows feed selected scenarios, which feed the workload list, which
// feeds the issue scan). Reordering them silently changes what the preview
// claims, which is why they stay in one file rather than being inlined where
// they are used.

import { useMemo } from "react";
import type { AppModel, RealBusinessScenario } from "./types";
import { effectiveRealBusinessSteps } from "./flowModel";
import { planDurationSec, type UnifiedLoadPlan } from "./loadModel";
import type { WorkloadPlan } from "./workloadPlan";
// analyzeRealBusinessScenarioDependencies lives in the shared module because it
// needs the whole model (assets, credentials, interfaces), not just the plan.
import { analyzeRealBusinessScenarioDependencies } from "./AppShellJmxV5Shared";
import type { Agent } from "./managerClient";

// The dependency scanner returns an inline object type at its definition site;
// naming it here keeps the hook's public shape readable without touching that
// signature (which other call sites already consume).
export type RealBusinessDependencyIssue = ReturnType<typeof analyzeRealBusinessScenarioDependencies>[number];

export type RealBusinessScenarioAssignmentRow = {
  scenarioId: string;
  enabled: boolean;
  concurrency: number;
  weight: number;
};

export type RealBusinessPlanSummary = {
  modelText: string;
  scenarioText: string;
  agentText: string;
  durationSec: number;
};

export type RealBusinessPlanDerivationInput = {
  model: AppModel;
  /** Scenario rows after defaults are filled in (see realBusinessAssignmentRows). */
  assignmentRows: RealBusinessScenarioAssignmentRow[];
  /** Enabled scenarios, in model order. */
  enabledScenarios: RealBusinessScenario[];
  /** The load plan actually in force (model.workloadPlan or the legacy migration). */
  workloadPlan: WorkloadPlan;
  /** model / staircase / fixed, after legacy normalisation. */
  loadMode: string;
  /** concurrency or weight. */
  allocationMode: string;
  /** Plan used for the staircase duration calculation. */
  unifiedLoadPlan: UnifiedLoadPlan;
  selectedAgents: Agent[];
  agentWeights: Record<string, number>;
  agentDisplayName: (agent: Agent) => string;
  clampPercent: (value: number) => number;
};

export type RealBusinessPlanDerivation = {
  selectedScenarioRows: RealBusinessScenarioAssignmentRow[];
  selectedScenarios: RealBusinessScenario[];
  workloadScenarios: RealBusinessScenario[];
  plannedDurationSec: number;
  peakConcurrency: number;
  planSummary: RealBusinessPlanSummary;
  loadIssues: string[];
  dependencyIssues: RealBusinessDependencyIssue[];
};

export function useRealBusinessPlan(input: RealBusinessPlanDerivationInput): RealBusinessPlanDerivation {
  const {
    model,
    assignmentRows,
    enabledScenarios,
    workloadPlan,
    loadMode,
    allocationMode,
    unifiedLoadPlan,
    selectedAgents,
    agentWeights,
    agentDisplayName,
    clampPercent
  } = input;

  // Staircase keeps the first occurrence of a scenario across stages: the same
  // scenario may appear in several stages with different concurrency, and the
  // preview wants one row per scenario, not one per stage.
  const selectedScenarioRows = useMemo<RealBusinessScenarioAssignmentRow[]>(() => {
    if (loadMode === "staircase") {
      const seen = new Set<string>();
      const rows: RealBusinessScenarioAssignmentRow[] = [];
      (model.realBusiness.stages || []).forEach((stage) => {
        (stage.assignments || []).forEach((item) => {
          if (!item.enabled || seen.has(item.scenarioId)) return;
          seen.add(item.scenarioId);
          rows.push({ scenarioId: item.scenarioId, enabled: true, concurrency: item.concurrency || 0, weight: item.weight || 0 });
        });
      });
      // A staircase with no per-stage assignments yet falls back to the flat
      // list rather than showing an empty preview while the operator is still
      // configuring the plan.
      return rows.length ? rows : assignmentRows;
    }
    return assignmentRows.filter((item) => item.enabled && (Number(item.concurrency || 0) > 0 || Number(item.weight || 0) > 0));
  }, [loadMode, model.realBusiness.stages, assignmentRows]);

  const selectedScenarios = useMemo(() => {
    const byId = new Map(model.realBusiness.scenarios.map((scenario) => [scenario.id, scenario]));
    return selectedScenarioRows
      .map((row) => byId.get(row.scenarioId))
      .filter((scenario): scenario is NonNullable<typeof scenario> => Boolean(scenario));
  }, [model.realBusiness.scenarios, selectedScenarioRows]);

  // An online-only plan keeps every selected scenario; a behaviour plan keeps
  // only the flows it references, otherwise a scenario the operator deselected
  // in the plan would still appear in the report preview.
  const workloadScenarios = useMemo(() => {
    if (workloadPlan.kind === "online") return selectedScenarios;
    const flowIds = new Set(workloadPlan.behaviors.map((behavior) => behavior.flow_ref));
    return model.realBusiness.scenarios.filter((scenario) => flowIds.has(scenario.id));
  }, [model.realBusiness.scenarios, selectedScenarios, workloadPlan]);

  const plannedDurationSec = useMemo(() => {
    if (loadMode === "staircase") {
      return planDurationSec(unifiedLoadPlan);
    }
    return Math.max(1, Number(model.realBusiness.rampUpSec || 0) + Number(model.realBusiness.steadySec || 0));
  }, [loadMode, model.realBusiness.rampUpSec, model.realBusiness.steadySec, unifiedLoadPlan]);

  const peakConcurrency = useMemo(() => {
    if (loadMode !== "staircase") {
      return Math.max(1, Number(model.realBusiness.totalConcurrency || 1));
    }
    const peak = Math.max(...(model.realBusiness.stages || []).map((stage) => Number(stage.concurrency || 0)), 0);
    return Math.max(1, peak || Number(model.realBusiness.totalConcurrency || 1));
  }, [loadMode, model.realBusiness.stages, model.realBusiness.totalConcurrency]);

  const planSummary = useMemo<RealBusinessPlanSummary>(() => {
    const allocatedUsers = workloadPlan.behaviors.reduce(
      (total, behavior) => total + Number(behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * workloadPlan.population.target_online_users)),
      0
    );
    const behaviorText = workloadPlan.behaviors.map((behavior) => {
      const users = Number(behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * workloadPlan.population.target_online_users));
      const scenario = model.realBusiness.scenarios.find((item) => item.id === behavior.flow_ref);
      return `${scenario?.name || behavior.name}(${users}人)`;
    });
    // Users not attached to any behaviour still stay online; saying so avoids
    // the impression that the plan explains only part of the population.
    const onlineOnlyUsers = Math.max(0, workloadPlan.population.target_online_users - allocatedUsers);
    if (onlineOnlyUsers > 0) behaviorText.push(`仅保持在线(${onlineOnlyUsers}人)`);
    const scenarioText = behaviorText.join("，") || `仅保持在线(${workloadPlan.population.target_online_users}人)`;
    const agentText = model.run.remoteEnabled
      ? selectedAgents.map((agent) => `${agentDisplayName(agent)}(${clampPercent(agentWeights[agent.id] || 0)}%)`).join("，") || "未选择"
      : "本地Agent";
    const modelText = loadMode === "fixed" ? "固定用户规模" : "阶梯用户规模";
    return { modelText, scenarioText, agentText, durationSec: plannedDurationSec };
  }, [agentWeights, loadMode, model.realBusiness.scenarios, model.run.remoteEnabled, plannedDurationSec, selectedAgents, workloadPlan, agentDisplayName, clampPercent]);

  const loadIssues = useMemo(() => {
    const issues: string[] = [];
    if (!enabledScenarios.length) issues.push("至少启用一个业务场景");
    if (loadMode === "fixed" && allocationMode === "concurrency") {
      const sum = assignmentRows.filter((item) => item.enabled).reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
      if (sum !== Number(model.realBusiness.totalConcurrency || 0)) issues.push(`固定并发分配合计为 ${sum}，需要等于总并发 ${model.realBusiness.totalConcurrency}`);
    }
    if (loadMode === "fixed" && allocationMode === "weight") {
      const sum = assignmentRows.filter((item) => item.enabled).reduce((acc, item) => acc + Number(item.weight || 0), 0);
      if (sum !== 100) issues.push(`权重合计为 ${sum}%，需要等于 100%`);
    }
    if (loadMode === "staircase") {
      if (!(model.realBusiness.stages || []).length) {
        issues.push("阶梯加压至少需要一个阶段");
      }
      (model.realBusiness.stages || []).forEach((stage) => {
        if (Number(stage.durationSec || 0) <= 0) issues.push(`${stage.name || stage.id} 阶段时长必须大于 0`);
        if (Number(stage.concurrency || 0) <= 0) issues.push(`${stage.name || stage.id} 阶段并发必须大于 0`);
        const enabled = (stage.assignments || []).filter((item) => item.enabled);
        if (!enabled.length) return;
        const concurrencySum = enabled.reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
        const weightSum = enabled.reduce((acc, item) => acc + Number(item.weight || 0), 0);
        if (concurrencySum <= 0 && weightSum !== 100) issues.push(`${stage.name || stage.id} 使用权重分配时权重合计需要等于 100%`);
        if (concurrencySum > 0 && concurrencySum !== Number(stage.concurrency || 0)) issues.push(`${stage.name || stage.id} 场景并发合计为 ${concurrencySum}，需要等于阶段并发 ${stage.concurrency}`);
      });
    }
    const missingBusiness = workloadScenarios.filter((scenario) =>
      effectiveRealBusinessSteps(scenario).some((step) => step.action === "business_access" && !(step.config.businessScenarioIds || []).length && !(step.config.businessInterfaceIds || []).length)
    );
    if (missingBusiness.length) issues.push(`业务访问动作未选择业务接口或业务场景：${missingBusiness.map((item) => item.name).join("、")}`);
    const emptyScenarios = workloadScenarios.filter((scenario) => effectiveRealBusinessSteps(scenario).length === 0);
    if (emptyScenarios.length) issues.push(`以下业务场景没有可执行动作：${emptyScenarios.map((item) => item.name || item.id).join("、")}`);
    return issues;
  }, [loadMode, model.realBusiness.stages, model.realBusiness.totalConcurrency, allocationMode, assignmentRows, workloadScenarios]);

  // Dependency analysis walks the whole model (assets, credentials, interfaces),
  // so it depends on model rather than on a narrower slice.
  const dependencyIssues = useMemo(() => {
    return workloadScenarios.flatMap((scenario) => analyzeRealBusinessScenarioDependencies(scenario, model));
  }, [model, workloadScenarios]);

  return {
    selectedScenarioRows,
    selectedScenarios,
    workloadScenarios,
    plannedDurationSec,
    peakConcurrency,
    planSummary,
    loadIssues,
    dependencyIssues
  };
}
