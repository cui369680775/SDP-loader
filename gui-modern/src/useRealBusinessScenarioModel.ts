// @ts-nocheck
import { useMemo } from "react";
import { message } from "antd";
import type { AppModel, RealBusinessFlowNode, RealBusinessJourneyConfig, RealBusinessScenario, RealBusinessScenarioStep } from "./types";
import { buildScenarioContent } from "./scenarioBuilder";
import { parseSummaryObject } from "./resultParser";
import { appendFlowNode, moveFlowNode, nextFlowNodeID, removeFlowNode, updateFlowNode } from "./flowTreeModel";
import { compileRealBusinessJourneySteps, defaultRealBusinessJourney, journeyModeFor, realBusinessJourneyFor } from "./realBusinessJourney";
import { effectiveRealBusinessSteps } from "./flowModel";
import { CLIENT_ACTION_OPTIONS, REAL_BUSINESS_ACTION_LABELS, analyzeRealBusinessScenarioDependencies, effectiveRealBusinessOutputsWithAssets, newRealBusinessStep, normalizeRealBusinessStepForType, realBusinessAssetOutputVars, uniqueRealBusinessVars } from "./realBusinessScenarioHelpers";
import { compactMixedFailureSamples, agentDisplayName } from "./appShellHelpers";
import { buildBusinessTrendPoint, mergeBusinessSummaries } from "./businessResult";
import { clampPercent, splitConcurrency, type ExecutionJob } from "./runJob";
import { planDurationSec } from "./loadModel";
import { EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";

type RealBusinessScenarioModelData = Record<string, any> & {
  activeRealBusinessScenario?: RealBusinessScenario;
  activeRealBusinessJourney: RealBusinessJourneyConfig;
  activeRealBusinessLegacyFlow: boolean;
  enabledRealBusinessScenarios: RealBusinessScenario[];
  realBusinessAssignmentRows: any[];
  realBusinessSelectedScenarioRows: any[];
  realBusinessSelectedScenarios: RealBusinessScenario[];
  realBusinessPlannedDurationSec: number;
  realBusinessPeakConcurrency: number;
  realBusinessPlanSummary: any;
  realBusinessLoadIssues: string[];
  realBusinessDependencyIssues: any[];
  realBusinessScenarioPlanRows: any[];
  realBusinessAgentPlanRows: any[];
  realBusinessStagePlanRows: any[];
  primaryRealBusinessScenario: () => RealBusinessScenario | undefined;
};

export function useRealBusinessScenarioModel(context: Record<string, any>): RealBusinessScenarioModelData {
  const { model, patchModel, selectedRealBusinessFlowNode, setSelectedRealBusinessFlowNode, selectedAgents, agentWeights, activeEnvironment, runOrder, runEnabled, mixedLogDetailMode, getEffectiveCsvInput, csvName, csvPathForAgentTarget, createBusinessScenarioContent, buildScenarioContent, defaultWireGuardPeerPublicKey, realBusinessUnifiedLoadPlan, selectedBusinessScenarios, setSummaryRaw, setRows, setResultSource, setBusinessSummaryRaw, setBusinessTrendPoints, businessTrendPointsRef } = context;
  const DEFAULT_WIREGUARD_PEER_PUBLIC_KEY = defaultWireGuardPeerPublicKey;

  const patchMixedScenario = (patch: Partial<AppModel["mixedScenario"]>) => {
    patchModel({ ...model, mixedScenario: { ...model.mixedScenario, ...patch } });
  };

  const patchMixedThresholds = (patch: Partial<AppModel["mixedScenario"]["thresholds"]>) => {
    patchModel({
      ...model,
      mixedScenario: {
        ...model.mixedScenario,
        thresholds: { ...model.mixedScenario.thresholds, ...patch }
      }
    });
  };

  const patchRealBusiness = (patch: Partial<AppModel["realBusiness"]>) => {
    patchModel({ ...model, realBusiness: { ...model.realBusiness, ...patch } });
  };

  const patchRealBusinessLoadPlan = (patch: Partial<NonNullable<AppModel["realBusiness"]["loadPlan"]>>) => {
    patchRealBusiness({ loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), ...patch } });
  };

  const activeRealBusinessScenario = useMemo(() => {
    return model.realBusiness.scenarios.find((item) => item.id === model.realBusiness.activeScenarioId) || model.realBusiness.scenarios[0];
  }, [model.realBusiness.activeScenarioId, model.realBusiness.scenarios]);

  const activeRealBusinessJourney = useMemo(
    () => activeRealBusinessScenario ? realBusinessJourneyFor(activeRealBusinessScenario) : defaultRealBusinessJourney(),
    [activeRealBusinessScenario]
  );
  const activeRealBusinessLegacyFlow = Boolean(activeRealBusinessScenario?.flow && !activeRealBusinessScenario.journey);

  const enabledRealBusinessScenarios = useMemo(
    () => model.realBusiness.scenarios.filter((item) => item.enabled),
    [model.realBusiness.scenarios]
  );

  const patchRealBusinessScenario = (scenarioId: string, patch: Partial<RealBusinessScenario>) => {
    const scenarios = model.realBusiness.scenarios.map((item) => item.id === scenarioId ? { ...item, ...patch } : item);
    patchRealBusiness({ scenarios });
  };

  const saveRealBusinessJourney = (scenario: RealBusinessScenario, journey: RealBusinessJourneyConfig) => {
    const nextScenario = { ...scenario, journey };
    patchRealBusinessScenario(scenario.id, {
      journey,
      mode: journeyModeFor(journey),
      steps: compileRealBusinessJourneySteps(nextScenario, journey),
      flow: undefined
    });
  };

  const patchRealBusinessJourney = (scenarioId: string, patch: Partial<RealBusinessJourneyConfig>) => {
    const scenario = model.realBusiness.scenarios.find((item) => item.id === scenarioId);
    if (!scenario) return;
    const current = realBusinessJourneyFor(scenario);
    const next: RealBusinessJourneyConfig = {
      ...current,
      ...patch,
      client: { ...current.client, ...(patch.client || {}) },
      business: { ...current.business, ...(patch.business || {}) },
      onlineMaintenance: { ...current.onlineMaintenance, ...(patch.onlineMaintenance || {}) }
    };
    saveRealBusinessJourney(scenario, next);
  };

  const convertLegacyRealBusinessFlow = () => {
    if (!activeRealBusinessScenario) return;
    saveRealBusinessJourney(activeRealBusinessScenario, realBusinessJourneyFor(activeRealBusinessScenario));
    setSelectedRealBusinessFlowNode("");
  };

  const patchRealBusinessStep = (scenarioId: string, stepId: string, patch: Partial<RealBusinessScenarioStep>) => {
    const scenarios = model.realBusiness.scenarios.map((scenario) => {
      if (scenario.id !== scenarioId) return scenario;
      return {
        ...scenario,
        steps: scenario.steps.map((step) => step.id === stepId ? { ...step, ...patch, config: patch.config ? { ...step.config, ...patch.config } : step.config } : step)
      };
    });
    patchRealBusiness({ scenarios });
  };

  const replaceRealBusinessStep = (scenarioId: string, stepId: string, nextStep: RealBusinessScenarioStep) => {
    const scenarios = model.realBusiness.scenarios.map((scenario) => {
      if (scenario.id !== scenarioId) return scenario;
      return {
        ...scenario,
        steps: scenario.steps.map((step) => step.id === stepId ? nextStep : step)
      };
    });
    patchRealBusiness({ scenarios });
  };

  const changeRealBusinessStepType = (scenarioId: string, step: RealBusinessScenarioStep, type: RealBusinessScenarioStep["type"], index: number) => {
    replaceRealBusinessStep(scenarioId, step.id, normalizeRealBusinessStepForType(step, type, index));
  };

  const addRealBusinessScenario = () => {
    const id = `real-scenario-${Date.now()}`;
    const base = activeRealBusinessScenario || model.realBusiness.scenarios[0];
    const created: RealBusinessScenario = {
      id,
      name: `真实业务场景${model.realBusiness.scenarios.length + 1}`,
      description: "按真实客户端行为编排控制动作、客户端动作和业务访问。",
      enabled: true,
      steps: base?.steps?.length ? base.steps.map((step, index) => ({ ...step, id: `step-${Date.now()}-${index}` })) : [
        newRealBusinessStep("login", 0),
        newRealBusinessStep("access_policy", 1),
        newRealBusinessStep("create_client", 2),
        newRealBusinessStep("business_access", 3)
      ]
    };
    patchRealBusiness({
      activeScenarioId: id,
      scenarios: [...model.realBusiness.scenarios, created],
      assignments: [...model.realBusiness.assignments, { scenarioId: id, concurrency: 0, weight: 0, enabled: true }]
    });
  };

  const duplicateRealBusinessScenario = () => {
    if (!activeRealBusinessScenario) return;
    const id = `real-scenario-${Date.now()}`;
    const copy: RealBusinessScenario = {
      ...activeRealBusinessScenario,
      id,
      name: `${activeRealBusinessScenario.name} 副本`,
      steps: activeRealBusinessScenario.steps.map((step, index) => ({ ...step, id: `step-${Date.now()}-${index}` }))
    };
    patchRealBusiness({
      activeScenarioId: id,
      scenarios: [...model.realBusiness.scenarios, copy],
      assignments: [...model.realBusiness.assignments, { scenarioId: id, concurrency: 0, weight: 0, enabled: true }]
    });
  };

  const deleteRealBusinessScenario = (scenarioId: string) => {
    if (model.realBusiness.scenarios.length <= 1) {
      message.warning("至少保留一个真实业务场景");
      return;
    }
    const scenarios = model.realBusiness.scenarios.filter((item) => item.id !== scenarioId);
    patchRealBusiness({
      activeScenarioId: scenarios[0]?.id || "",
      scenarios,
      assignments: model.realBusiness.assignments.filter((item) => item.scenarioId !== scenarioId)
    });
  };

  const addRealBusinessStep = (action: RealBusinessScenarioStep["action"]) => {
    if (!activeRealBusinessScenario) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      steps: [...activeRealBusinessScenario.steps, newRealBusinessStep(action, activeRealBusinessScenario.steps.length)]
    });
  };

  const convertRealBusinessStepsToFlow = () => {
    if (!activeRealBusinessScenario) return;
    const id = activeRealBusinessScenario.id;
    const flowID = `${id}-flow`;
    patchRealBusinessScenario(id, {
      flow: {
        id: flowID, name: "业务流程", kind: "sequence", enabled: true, scope: "user",
        children: activeRealBusinessScenario.steps.filter((step) => step.enabled).map((step) => ({
          id: `node-${step.id}`, name: step.name, kind: "action", enabled: true, scope: "user", action: { ...step }
        }))
      }
    });
    setSelectedRealBusinessFlowNode(flowID);
  };

  const createEmptyRealBusinessFlow = () => {
    if (!activeRealBusinessScenario) return;
    const flowID = `${activeRealBusinessScenario.id}-flow`;
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: { id: flowID, name: "新流程", kind: "sequence", enabled: true, scope: "user", children: [] } });
    setSelectedRealBusinessFlowNode(flowID);
  };

  const createOnlineCapacityFlow = () => {
    if (!activeRealBusinessScenario) return;
    const flowID = `${activeRealBusinessScenario.id}-flow`;
    const login = newRealBusinessStep("login", 0);
    const client = newRealBusinessStep("create_client", 1);
    const ready = newRealBusinessStep("wait_ready", 2);
    const refresh = newRealBusinessStep("refresh_token", 3);
    refresh.schedule = { intervalSec: 20, stopWhen: "journey_end" };
    refresh.config = { ...refresh.config, intervalSec: 20 };
    const cleanup = newRealBusinessStep("cleanup_client", 4);
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      name: activeRealBusinessScenario.name === "新真实业务场景" ? "在线保持容量" : activeRealBusinessScenario.name,
      mode: "long_lived",
      flow: {
        id: flowID, name: "在线保持容量", kind: "sequence", enabled: true, scope: "user",
        children: [
          { id: `${flowID}-login-once`, name: "登录（仅一次）", kind: "once", enabled: true, scope: "user", children: [{ id: `${flowID}-login`, name: login.name, kind: "action", enabled: true, scope: "user", action: login }] },
          { id: `${flowID}-client`, name: client.name, kind: "action", enabled: true, scope: "user", action: client },
          { id: `${flowID}-ready`, name: ready.name, kind: "action", enabled: true, scope: "user", action: ready },
          { id: `${flowID}-refresh`, name: "Token 续期（每20秒）", kind: "action", enabled: true, scope: "user", action: refresh },
          { id: `${flowID}-cleanup`, name: "清理客户端", kind: "cleanup", enabled: true, scope: "user", children: [{ id: `${flowID}-cleanup-action`, name: cleanup.name, kind: "action", enabled: true, scope: "user", action: cleanup }] }
        ]
      }
    });
    setSelectedRealBusinessFlowNode(`${flowID}-refresh`);
  };

  const clearRealBusinessFlow = () => {
    if (activeRealBusinessScenario) patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: undefined });
  };

  const addRealBusinessFlowNode = (kind: RealBusinessFlowNode["kind"], actionType: RealBusinessScenarioStep["action"] = "login") => {
    if (!activeRealBusinessScenario?.flow) return;
    const id = nextFlowNodeID(activeRealBusinessScenario.flow);
    const node: RealBusinessFlowNode = {
      id, name: kind === "action" ? REAL_BUSINESS_ACTION_LABELS[actionType] : `新${FLOW_NODE_KIND_LABELS[kind]}`, kind, enabled: true, scope: "user",
      ...(kind === "action" ? { action: newRealBusinessStep(actionType, activeRealBusinessScenario.steps.length) } : {}),
      ...(kind === "loop" ? { loop: { count: 1 } } : {}),
      ...(kind === "random" ? { branches: [{ id: `${id}-a`, weight: 1, children: [] }] } : {}),
      ...(kind === "condition" ? { condition: "变量名 == 值" } : {})
    };
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: appendFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode, node) });
    setSelectedRealBusinessFlowNode(id);
  };

  const deleteRealBusinessFlowNode = () => {
    if (!activeRealBusinessScenario?.flow || !selectedRealBusinessFlowNode || selectedRealBusinessFlowNode === activeRealBusinessScenario.flow.id) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: removeFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode) });
    setSelectedRealBusinessFlowNode(activeRealBusinessScenario.flow.id);
  };

  const moveRealBusinessFlowNode = (offset: number) => {
    if (!activeRealBusinessScenario?.flow || !selectedRealBusinessFlowNode) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: moveFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode, offset) });
  };

  const patchSelectedRealBusinessFlowNode = (patch: Partial<RealBusinessFlowNode>) => {
    if (!activeRealBusinessScenario?.flow || !selectedRealBusinessFlowNode) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: updateFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode, (node) => ({ ...node, ...patch })) });
  };

  const validateRealBusinessFlow = (root: any) => {
    const ids = new Set<string>();
    const visit = (node: any, insideLoop = false): void => {
      if (!node || typeof node !== "object" || !node.id || !node.kind) throw new Error("每个节点都需要 id 和 kind");
      if (ids.has(node.id)) throw new Error(`节点 ID 重复: ${node.id}`);
      ids.add(node.id);
      if (insideLoop && (node.scope === "client" || node.scope === "job" || node.kind === "cleanup")) throw new Error(`循环内不允许节点: ${node.id}`);
      if (node.scope === "job") throw new Error("job 作用域暂不支持放入虚拟用户流程");
      if (node.kind === "loop" && !node.loop?.count && !node.loop?.durationSec && !node.loop?.stopWhen) throw new Error(`循环节点缺少终止条件: ${node.id}`);
      if (node.kind === "condition" && !String(node.condition || "").trim()) throw new Error(`条件节点缺少变量表达式: ${node.id}`);
      if (node.kind === "random") {
        if (!Array.isArray(node.branches) || !node.branches.length) throw new Error(`随机节点缺少分支: ${node.id}`);
        node.branches.forEach((branch: any) => { if (!(Number(branch.weight) > 0)) throw new Error(`随机分支权重无效: ${branch.id || node.id}`); (branch.children || []).forEach((child: any) => visit(child, insideLoop || node.kind === "loop")); });
      }
      (node.children || []).forEach((child: any) => visit(child, insideLoop || node.kind === "loop"));
      (node.elseChildren || []).forEach((child: any) => visit(child, insideLoop || node.kind === "loop"));
    };
    visit(root);
  };

  const updateRealBusinessFlowJSON = (value: string) => {
    if (!activeRealBusinessScenario) return;
    try {
      const flow = JSON.parse(value);
      validateRealBusinessFlow(flow);
      patchRealBusinessScenario(activeRealBusinessScenario.id, { flow });
      message.success("流程树已更新");
    } catch (error) {
      message.error(`流程 JSON 无法保存: ${error instanceof Error ? error.message : "格式错误"}`);
    }
  };

  const realBusinessAssignmentRows = useMemo(() => {
    const byId = new Map(model.realBusiness.assignments.map((item) => [item.scenarioId, item]));
    return enabledRealBusinessScenarios.map((scenario) => byId.get(scenario.id) || { scenarioId: scenario.id, concurrency: 0, weight: 0, enabled: true });
  }, [enabledRealBusinessScenarios, model.realBusiness.assignments]);

  const patchRealBusinessAssignment = (scenarioId: string, patch: Partial<AppModel["realBusiness"]["assignments"][number]>) => {
    const existing = new Map(model.realBusiness.assignments.map((item) => [item.scenarioId, item]));
    const current = existing.get(scenarioId) || { scenarioId, concurrency: 0, weight: 0, enabled: true };
    existing.set(scenarioId, { ...current, ...patch });
    const assignments = Array.from(existing.values());
    patchRealBusiness({
      assignments,
      loadPlan: {
        ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>),
        assignments,
        mixMode: realBusinessAllocationMode === "weight" ? "weighted" : "fixed_concurrency"
      }
    });
  };

  const effectiveRealBusinessLoadMode = model.realBusiness.unifiedLoadPlan?.model || (model.realBusiness.loadMode === "weighted" ? "fixed" : model.realBusiness.loadMode);
  const realBusinessAllocationMode = model.realBusiness.scenarioAllocationMode || (model.realBusiness.loadMode === "weighted" ? "weight" : "concurrency");

  const balancedRealBusinessAssignments = (allocationMode = realBusinessAllocationMode, total = model.realBusiness.totalConcurrency) => {
    const scenarios = enabledRealBusinessScenarios;
    if (!scenarios.length) return model.realBusiness.assignments;
    const concurrency = splitConcurrency(Math.max(1, Number(total || 1)), scenarios.map(() => 1));
    const weights = splitConcurrency(100, scenarios.map(() => 1));
    return scenarios.map((scenario, index) => ({
      scenarioId: scenario.id,
      enabled: true,
      concurrency: allocationMode === "concurrency" ? concurrency[index] || 0 : 0,
      weight: allocationMode === "weight" ? weights[index] || 0 : 0
    }));
  };

  const realBusinessSelectedScenarioRows = useMemo(() => {
    if (effectiveRealBusinessLoadMode === "staircase") {
      const seen = new Set<string>();
      const rows: Array<{ scenarioId: string; enabled: boolean; concurrency: number; weight: number }> = [];
      (model.realBusiness.stages || []).forEach((stage) => {
        (stage.assignments || []).forEach((item) => {
          if (!item.enabled || seen.has(item.scenarioId)) return;
          seen.add(item.scenarioId);
          rows.push({ scenarioId: item.scenarioId, enabled: true, concurrency: item.concurrency || 0, weight: item.weight || 0 });
        });
      });
      return rows.length ? rows : realBusinessAssignmentRows;
    }
    return realBusinessAssignmentRows.filter((item) => item.enabled && (Number(item.concurrency || 0) > 0 || Number(item.weight || 0) > 0));
  }, [effectiveRealBusinessLoadMode, model.realBusiness.stages, realBusinessAssignmentRows]);

  const realBusinessSelectedScenarios = useMemo(() => {
    const byId = new Map(model.realBusiness.scenarios.map((scenario) => [scenario.id, scenario]));
    return realBusinessSelectedScenarioRows
      .map((row) => byId.get(row.scenarioId))
      .filter((scenario): scenario is NonNullable<typeof scenario> => Boolean(scenario));
  }, [model.realBusiness.scenarios, realBusinessSelectedScenarioRows]);

  const realBusinessPlannedDurationSec = useMemo(() => {
    if (effectiveRealBusinessLoadMode === "staircase") {
      return planDurationSec(realBusinessUnifiedLoadPlan);
    }
    return Math.max(1, Number(model.realBusiness.rampUpSec || 0) + Number(model.realBusiness.steadySec || 0));
  }, [effectiveRealBusinessLoadMode, model.realBusiness.rampUpSec, model.realBusiness.stages, model.realBusiness.steadySec, realBusinessUnifiedLoadPlan]);

  const realBusinessPeakConcurrency = useMemo(() => {
    if (effectiveRealBusinessLoadMode !== "staircase") {
      return Math.max(1, Number(model.realBusiness.totalConcurrency || 1));
    }
    const peak = Math.max(...(model.realBusiness.stages || []).map((stage) => Number(stage.concurrency || 0)), 0);
    return Math.max(1, peak || Number(model.realBusiness.totalConcurrency || 1));
  }, [effectiveRealBusinessLoadMode, model.realBusiness.stages, model.realBusiness.totalConcurrency]);

  const realBusinessPlanSummary = useMemo(() => {
    const scenarioText = realBusinessSelectedScenarioRows.map((row) => {
      const scenario = model.realBusiness.scenarios.find((item) => item.id === row.scenarioId);
      const value = realBusinessAllocationMode === "weight" ? `${row.weight || 0}%` : `${row.concurrency || 0}并发`;
      return `${scenario?.name || row.scenarioId}(${value})`;
    }).join("，") || "未选择";
    const agentText = model.run.remoteEnabled
      ? selectedAgents.map((agent) => `${agentDisplayName(agent)}(${clampPercent(agentWeights[agent.id] || 0)}%)`).join("，") || "未选择"
      : "本地Agent";
    const modelText = effectiveRealBusinessLoadMode === "fixed" ? "固定并发" : "阶梯加压";
    return { modelText, scenarioText, agentText, durationSec: realBusinessPlannedDurationSec };
  }, [agentWeights, effectiveRealBusinessLoadMode, model.realBusiness.scenarios, model.run.remoteEnabled, realBusinessAllocationMode, realBusinessPlannedDurationSec, realBusinessSelectedScenarioRows, selectedAgents]);

  const realBusinessLoadIssues = useMemo(() => {
    const issues: string[] = [];
    if (!enabledRealBusinessScenarios.length) issues.push("至少启用一个业务场景");
    if (effectiveRealBusinessLoadMode === "fixed" && realBusinessAllocationMode === "concurrency") {
      const sum = realBusinessAssignmentRows.filter((item) => item.enabled).reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
      if (sum !== Number(model.realBusiness.totalConcurrency || 0)) issues.push(`固定并发分配合计为 ${sum}，需要等于总并发 ${model.realBusiness.totalConcurrency}`);
    }
    if (effectiveRealBusinessLoadMode === "fixed" && realBusinessAllocationMode === "weight") {
      const sum = realBusinessAssignmentRows.filter((item) => item.enabled).reduce((acc, item) => acc + Number(item.weight || 0), 0);
      if (sum !== 100) issues.push(`权重合计为 ${sum}%，需要等于 100%`);
    }
    if (effectiveRealBusinessLoadMode === "staircase") {
      if (!(model.realBusiness.stages || []).length) {
        issues.push("阶梯加压至少需要一个阶段");
      }
      (model.realBusiness.stages || []).forEach((stage) => {
        if (Number(stage.durationSec || 0) <= 0) issues.push(`${stage.name || stage.id} 阶段时长必须大于 0`);
        if (Number(stage.concurrency || 0) <= 0) issues.push(`${stage.name || stage.id} 阶段并发必须大于 0`);
        const enabled = (stage.assignments || []).filter((item) => item.enabled);
        if (!enabled.length) issues.push(`${stage.name || stage.id} 至少选择一个业务场景`);
        const concurrencySum = enabled.reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
        const weightSum = enabled.reduce((acc, item) => acc + Number(item.weight || 0), 0);
        if (concurrencySum <= 0 && weightSum !== 100) issues.push(`${stage.name || stage.id} 使用权重分配时权重合计需要等于 100%`);
        if (concurrencySum > 0 && concurrencySum !== Number(stage.concurrency || 0)) issues.push(`${stage.name || stage.id} 场景并发合计为 ${concurrencySum}，需要等于阶段并发 ${stage.concurrency}`);
      });
    }
    const missingBusiness = realBusinessSelectedScenarios.filter((scenario) =>
      effectiveRealBusinessSteps(scenario).some((step) => step.action === "business_access" && !(step.config.businessScenarioIds || []).length && !(step.config.businessInterfaceIds || []).length)
    );
    if (missingBusiness.length) issues.push(`业务访问动作未选择业务接口或业务场景：${missingBusiness.map((item) => item.name).join("、")}`);
    return issues;
  }, [effectiveRealBusinessLoadMode, model.realBusiness.stages, model.realBusiness.totalConcurrency, realBusinessAllocationMode, realBusinessAssignmentRows, realBusinessSelectedScenarios]);

  const realBusinessDependencyIssues = useMemo(() => {
    return realBusinessSelectedScenarios.flatMap((scenario) => analyzeRealBusinessScenarioDependencies(scenario, model));
  }, [model, realBusinessSelectedScenarios]);

  const realBusinessStepOutputOptions = (step: RealBusinessScenarioStep) => {
    const assetVars = realBusinessAssetOutputVars(step, model);
    const currentVars = step.outputVars || [];
    return uniqueRealBusinessVars([...assetVars, ...currentVars, ...(REAL_BUSINESS_DEFAULT_OUTPUTS[step.action] || [])])
      .map((name) => ({
        label: assetVars.includes(name) ? `${name}（资产标记）` : name,
        value: name
      }));
  };

  const realBusinessScenarioPlanRows = useMemo(() => {
    return realBusinessSelectedScenarioRows.map((row, index) => {
      const scenario = model.realBusiness.scenarios.find((item) => item.id === row.scenarioId);
      const enabledSteps = (scenario?.steps || []).filter((step) => step.enabled);
      const dependencyCount = realBusinessDependencyIssues.filter((issue) => issue.scenarioId === row.scenarioId).length;
      return {
        key: row.scenarioId || `scenario-plan-${index}`,
        name: scenario?.name || row.scenarioId || "-",
        mode: realBusinessAllocationMode === "weight" ? "权重" : "并发",
        concurrency: Number(row.concurrency || 0),
        weight: Number(row.weight || 0),
        steps: enabledSteps.map((step) => step.name || REAL_BUSINESS_ACTION_LABELS[step.action] || step.action).join(" -> "),
        stepCount: enabledSteps.length,
        dependencies: dependencyCount
      };
    });
  }, [model.realBusiness.scenarios, realBusinessAllocationMode, realBusinessDependencyIssues, realBusinessSelectedScenarioRows]);

  const realBusinessAgentPlanRows = useMemo(() => {
    const targets = model.run.remoteEnabled && selectedAgents.length
      ? selectedAgents.map((agent) => ({ ...agent, id: agent.id, label: agentDisplayName(agent), weight: clampPercent(agentWeights[agent.id] || 0), status: agent.status || "unknown", version: agent.version || "-" }))
      : [{ id: "local", label: "本地Agent", weight: 100, status: "local", version: EXPECTED_AGENT_VERSION, namespace_mode: true, ip_cmd_path: "local", wg_cmd_path: "local" }];
    const allocations = splitConcurrency(realBusinessPeakConcurrency, targets.map((target) => target.weight || 0));
    return targets.map((target: any, index) => ({
      key: target.id,
      agent: target.label,
      status: target.status,
      version: target.version,
      weight: target.weight,
      concurrency: allocations[index] || 0,
      cpu: Number(target.cpu_num || 0),
      jobsRunning: Number(target.jobs_running || 0),
      namespaceMode: target.namespace_mode,
      ipReady: Boolean(target.ip_cmd_path) && !target.ip_cmd_error,
      wgReady: Boolean(target.wg_cmd_path) && !target.wg_cmd_error,
      memMb: Number(target.mem_alloc_mb || 0)
    }));
  }, [agentWeights, model.run.remoteEnabled, realBusinessPeakConcurrency, selectedAgents]);

  const realBusinessStagePlanRows = useMemo(() => {
    if (effectiveRealBusinessLoadMode !== "staircase") {
      return [{
        key: "steady",
        name: "固定并发",
        durationSec: realBusinessPlannedDurationSec,
        concurrency: realBusinessPeakConcurrency,
        assignments: realBusinessScenarioPlanRows.map((row) => `${row.name}:${row.mode === "权重" ? `${row.weight}%` : `${row.concurrency}并发`}`).join("，") || "-"
      }];
    }
    return (model.realBusiness.stages || []).map((stage, index) => ({
      key: stage.id,
      name: `阶梯阶段${index + 1}`,
      durationSec: Number(stage.durationSec || 0),
      concurrency: Number(stage.concurrency || 0),
      assignments: (stage.assignments || []).filter((item) => item.enabled).map((item) => {
        const scenario = model.realBusiness.scenarios.find((candidate) => candidate.id === item.scenarioId);
        return `${scenario?.name || item.scenarioId}:${Number(item.concurrency || 0) > 0 ? `${item.concurrency}并发` : `${item.weight || 0}%`}`;
      }).join("，") || "-"
    }));
  }, [effectiveRealBusinessLoadMode, model.realBusiness.scenarios, model.realBusiness.stages, realBusinessPeakConcurrency, realBusinessPlannedDurationSec, realBusinessScenarioPlanRows]);

  const primaryRealBusinessScenario = () => {
    const assigned = realBusinessAssignmentRows.find((item) => item.enabled && (Number(item.concurrency || 0) > 0 || Number(item.weight || 0) > 0));
    return model.realBusiness.scenarios.find((item) => item.id === assigned?.scenarioId) || enabledRealBusinessScenarios[0] || activeRealBusinessScenario;
  };

  const syncMixedScenarioFromRealBusiness = (concurrency: number) => {
    const scenario = primaryRealBusinessScenario();
    const steps = effectiveRealBusinessSteps(scenario);
    const hasBusiness = steps.some((step) => step.action === "business_access");
    const hasLogout = steps.some((step) => step.action === "logout");
    const hasRefresh = steps.some((step) => step.action === "refresh_token");
    const hasAppList = steps.some((step) => step.action === "app_list");
    const businessStep = steps.find((step) => step.action === "business_access");
    return {
      ...model.mixedScenario,
      enabled: true,
      journeyType: hasBusiness ? (hasLogout ? "login_business_logout" : "login_business") : "login_tunnel",
      concurrency,
      rampUpSec: model.realBusiness.rampUpSec,
      steadySec: model.realBusiness.steadySec,
      timeoutSec: model.realBusiness.timeoutSec,
      appListPollEnabled: hasAppList,
      appListPollIntervalSec: Number(steps.find((step) => step.action === "app_list")?.schedule?.intervalSec || steps.find((step) => step.action === "app_list")?.config.intervalSec || model.mixedScenario.appListPollIntervalSec || 60),
      refreshTokenEnabled: hasRefresh,
      refreshTokenIntervalSec: Number(steps.find((step) => step.action === "refresh_token")?.schedule?.intervalSec || steps.find((step) => step.action === "refresh_token")?.config.intervalSec || model.mixedScenario.refreshTokenIntervalSec || 300),
      businessEnabled: hasBusiness,
      businessScenarioIds: businessStep?.config.businessScenarioIds?.length ? businessStep.config.businessScenarioIds : model.mixedScenario.businessScenarioIds,
      businessDurationSec: Number(model.mixedScenario.businessDurationSec || model.realBusiness.timeoutSec || 10),
      businessRpsMode: model.realBusiness.businessRpsMode,
      businessRps: model.realBusiness.businessRps,
      keepAlive: model.realBusiness.keepAlive,
      failureSampleLimit: model.realBusiness.failureSampleLimit,
      logoutEnabled: hasLogout,
      cleanupPolicy: model.realBusiness.cleanupPolicy
    } as AppModel["mixedScenario"];
  };

  const selectedMixedBusinessScenarios = () => {
    const scenarioIds = uniqueStrings(
      enabledRealBusinessScenarios.flatMap((scenario) =>
        effectiveRealBusinessSteps(scenario)
          .filter((step) => step.action === "business_access")
          .flatMap((step) => step.config.businessScenarioIds || (step.assetRef?.kind === "business_scenario" ? [step.assetRef.id] : []))
      )
    );
    const interfaceIds = uniqueStrings(
      enabledRealBusinessScenarios.flatMap((scenario) =>
        effectiveRealBusinessSteps(scenario)
          .filter((step) => step.action === "business_access")
          .flatMap((step) => step.config.businessInterfaceIds || (step.assetRef?.kind === "business_interface" ? [step.assetRef.id] : []))
      )
    );
    const selected = model.business.scenarios.filter((scenario) => (scenarioIds || []).includes(scenario.id));
    if (selected.length) return selected;
    if (interfaceIds.length) {
      return [{
        id: "real-business-inline-interfaces",
        name: "真实业务场景内联业务接口",
        mode: "sequence" as const,
        weight: 100,
        steps: interfaceIds.map((interface_id) => ({ interface_id, enabled: true }))
      }];
    }
    return selectedBusinessScenarios;
  };

  const createMixedJourneyPayload = (concurrency: number, csvShard?: CsvShardInfo, targetBaseUrl = "http://127.0.0.1:18080", agentPlan?: any) => {
    const mixed = syncMixedScenarioFromRealBusiness(concurrency);
    const effectiveUnifiedPlan = agentPlan?.stages?.length ? { model: "staircase" as const, stages: agentPlan.stages } : realBusinessUnifiedLoadPlan;
    const businessScenarios = selectedMixedBusinessScenarios();
    const effectiveCsv = getEffectiveCsvInput(model.environment.csvPath || model.run.csvPath);
    const controlScenarioIds = uniqueStrings(
      enabledRealBusinessScenarios.flatMap((scenario) =>
        effectiveRealBusinessSteps(scenario)
          .filter((step) => step.type === "control")
          .map((step) => step.config.controlScenarioId || (step.assetRef?.kind === "control_scenario" ? step.assetRef.id : ""))
          .filter(Boolean)
      )
    );
    const controlOrder = controlScenarioIds.length ? controlScenarioIds : runOrder;
    const controlEnabled = controlScenarioIds.length
      ? Object.fromEntries(controlScenarioIds.map((id) => [id, true]))
      : runEnabled;
    const realScenarios = realBusinessSelectedScenarios.map((scenario) => ({
      id: scenario.id,
      name: scenario.name,
      description: scenario.description,
      enabled: scenario.enabled,
      mode: scenario.mode || "transactional",
      ...(scenario.flow ? { flow: scenario.flow } : {}),
      steps: effectiveRealBusinessSteps(scenario).map((step) => ({
        id: step.id,
        type: step.type,
        action: step.action,
        name: step.name,
        phase: step.phase || "init",
        run_mode: step.runMode || "once",
        schedule: step.schedule || {},
        failure_policy: step.failurePolicy,
        retry_policy: step.retryPolicy || { maxRetries: 0, backoff: "fixed", intervalSec: 1 },
        asset_ref: step.assetRef,
        input_vars: step.inputVars || [],
        output_vars: effectiveRealBusinessOutputsWithAssets(step, model),
        config: step.config
      }))
    }));
    const realAssignments = realBusinessAssignmentRows
      .filter((item) => item.enabled && (Number(item.concurrency || 0) > 0 || Number(item.weight || 0) > 0))
      .map((item) => ({
        scenario_id: item.scenarioId,
        concurrency: Number(item.concurrency || 0),
        weight: Number(item.weight || 0)
      }));
    const scaleStageAssignments = (stage: AppModel["realBusiness"]["stages"][number], targetConcurrency: number) => {
      const enabled = (stage.assignments || []).filter((item) => item.enabled);
      if (!enabled.length) return [];
      const explicitTotal = enabled.reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
      const weights = explicitTotal > 0
        ? enabled.map((item) => Math.max(0, Number(item.concurrency || 0)))
        : enabled.map((item) => Math.max(0, Number(item.weight || 0)));
      const split = splitConcurrency(Math.max(1, targetConcurrency), weights.some((value) => value > 0) ? weights : enabled.map(() => 1));
      return enabled.map((item, index) => ({
        scenario_id: item.scenarioId,
        concurrency: split[index] || 0,
        weight: explicitTotal > 0 ? 0 : Number(item.weight || 0)
      }));
    };
    const realStages = effectiveRealBusinessLoadMode === "staircase"
      ? (model.realBusiness.stages || []).map((stage) => {
        const scaledConcurrency = Math.max(1, Math.round(Number(stage.concurrency || 1) * Math.max(1, concurrency) / realBusinessPeakConcurrency));
        return {
          id: stage.id,
          name: stage.name,
          duration_sec: Math.max(1, Number(stage.durationSec || 1)),
          concurrency: scaledConcurrency,
          assignments: scaleStageAssignments(stage, scaledConcurrency)
        };
      })
      : [];
    return {
      duration: `${Math.max(1, planDurationSec(effectiveUnifiedPlan))}s`,
      concurrency: Math.max(1, Number(agentPlan?.peakConcurrency || concurrency || mixed.concurrency || 1)),
      ramp_up: `${effectiveUnifiedPlan.model === "fixed" ? Math.max(0, Number(effectiveUnifiedPlan.rampUpSec || 0)) : 0}s`,
      load_plan: effectiveUnifiedPlan,
      log_mode: mixedLogDetailMode ? "debug" : "compact",
      csv_content: csvShard?.content || effectiveCsv.content,
      csv_name: csvShard ? `${effectiveCsv.displayName || csvName || "users.csv"}#rows-${csvShard.startRow}-${csvShard.endRow}` : (csvName || effectiveCsv.displayName || fileNameFromPath(model.environment.csvPath || model.run.csvPath || "users.csv")),
      csv_path: csvShard?.content ? "" : csvPathForAgentTarget(effectiveCsv.path, targetBaseUrl),
      timeout: `${Math.max(1, Number(mixed.timeoutSec || 1))}s`,
      journey: {
        type: mixed.journeyType,
        device_report: mixed.deviceReportEnabled,
        app_list_poll: mixed.appListPollEnabled,
        app_list_poll_interval: `${Math.max(1, Number(mixed.appListPollIntervalSec || 1))}s`,
        refresh_token: mixed.refreshTokenEnabled,
        refresh_token_interval: `${Math.max(1, Number(mixed.refreshTokenIntervalSec || 1))}s`,
        logout: mixed.logoutEnabled,
        cleanup_policy: mixed.cleanupPolicy
      },
      real_business: {
        enabled: true,
        observation_mode: model.realBusiness.observationMode || "formal",
        ready_preflight_users: Math.max(1, Number(model.realBusiness.readyPreflightUsers || 10)),
        load_mode: effectiveRealBusinessLoadMode,
        scenario_allocation_mode: realBusinessAllocationMode,
        total_concurrency: effectiveRealBusinessLoadMode === "staircase" ? Math.max(...(model.realBusiness.stages || []).map((stage) => Number(stage.concurrency || 0)), model.realBusiness.totalConcurrency) : model.realBusiness.totalConcurrency,
        planned_duration_sec: realBusinessPlannedDurationSec,
        assets_snapshot: {
          control_scenarios: model.scenarios.filter((scenario) => controlScenarioIds.includes(scenario.id)),
          control_interfaces: model.templates,
          business_scenarios: businessScenarios,
          business_interfaces: model.business.interfaces,
          client_actions: CLIENT_ACTION_OPTIONS
        },
        scenarios: realScenarios,
        assignments: realAssignments,
        stages: realStages,
        load_plan: {
          profile: effectiveRealBusinessLoadMode,
          mix_mode: realBusinessAllocationMode === "weight" ? "weighted" : "fixed_concurrency",
          total_concurrency: model.realBusiness.totalConcurrency,
          ramp_up_sec: model.realBusiness.rampUpSec,
          duration_sec: realBusinessPlannedDurationSec,
          assignments: realAssignments,
          stages: realStages,
          refill_transactional_users: model.realBusiness.loadPlan?.refillTransactionalUsers ?? true,
          keep_long_lived_users: model.realBusiness.loadPlan?.keepLongLivedUsers ?? true
        },
        unified_load_plan: effectiveUnifiedPlan,
        thresholds: model.realBusiness.thresholds || {}
      },
      control: {
        host: activeEnvironment.controllerHost || model.run.host,
        port: activeEnvironment.controllerPort || model.run.port,
        public_key: model.run.publicKey,
        duration: `${Math.max(1, Number(mixed.timeoutSec || model.run.timeoutSec || 1))}s`,
        action_duration: `${Math.max(1, Number(mixed.timeoutSec || model.run.timeoutSec || 1))}s`,
        timeout: `${Math.max(1, Number(mixed.timeoutSec || model.run.timeoutSec || 1))}s`,
        mode: model.run.mode,
        scenario_content: buildScenarioContent(model, controlOrder, controlEnabled, { includePhases: false }),
        scenario_name: "control-scenario.generated.json",
        wireguard_key_strategy: model.run.wireGuardKeyStrategy || "per_user",
        wireguard_peer_public_key: model.run.wireGuardPeerPublicKey || DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
        wireguard_endpoint: model.run.wireGuardEndpoint || "",
        insecure: model.run.insecure
      },
      wireguard: {
        namespace_prefix: model.wireguardClientSim.namespacePrefix,
        interface_prefix: model.wireguardClientSim.wireguardInterfacePrefix,
        ready_mode: mixed.tunnelReadyMode,
        max_clients_per_agent: Math.max(1, Number(mixed.maxClientsPerAgent || 1)),
        business_probe_url: model.wireguardClientSim.businessProbeUrl
      },
      business: {
        enabled: mixed.businessEnabled,
        scenario_content: createBusinessScenarioContent(businessScenarios),
        scenario_name: "business-scenario.generated.json",
        rps_mode: mixed.businessRpsMode,
        rps: Math.max(0, Number(mixed.businessRps || 0)),
        duration: `${Math.max(1, Number(mixed.businessDurationSec || 1))}s`,
        action_duration: `${Math.max(1, Number(model.realBusiness.timeoutSec || mixed.timeoutSec || 10))}s`,
        iterations: 1,
        keep_alive: mixed.keepAlive,
        failure_sample_limit: Math.max(1, Number(mixed.failureSampleLimit || 1)),
        insecure_tls: model.business.insecureTLS
      },
      thresholds: {
        max_login_error_rate: mixed.thresholds.maxLoginErrorRate,
        max_policy_error_rate: mixed.thresholds.maxPolicyErrorRate,
        max_tunnel_error_rate: mixed.thresholds.maxTunnelErrorRate,
        max_business_error_rate: mixed.thresholds.maxBusinessErrorRate,
        max_refresh_error_rate: mixed.thresholds.maxRefreshErrorRate,
        max_logout_error_rate: mixed.thresholds.maxLogoutErrorRate,
        max_login_p95_ms: mixed.thresholds.maxLoginP95Ms,
        max_tunnel_ready_p95_ms: mixed.thresholds.maxTunnelReadyP95Ms,
        max_business_p95_ms: mixed.thresholds.maxBusinessP95Ms,
        auto_stop: mixed.autoStopEnabled
      }
    };
  };

  const applyMixedScenarioResults = (jobs: ExecutionJob[]) => {
    const summaries = jobs.map((job) => job.summary).filter(Boolean);
    if (!summaries.length) {
      setSummaryRaw({
        kind: "mixed_journey_multi_agent",
        total_users: model.realBusiness.totalConcurrency,
        completed_users: 0,
        failed_users: jobs.length,
        stages: { agent: { success: 0, fail: Math.max(1, jobs.length), rps: 0, p95_ms: 0 } },
        failure_top: jobs.map((job) => ({ stage: "agent", reason: `${job.label}: ${job.error || job.status || "未返回summary"}`, count: 1 }))
      });
      setRows([]);
      setResultSource("mixed");
      return;
    }
    const mergeMixedStages = () => {
      const out: Record<string, any> = {};
      summaries.forEach((summary: any) => {
        Object.entries(summary?.stages || {}).forEach(([key, value]: [string, any]) => {
          const current = out[key] || { success: 0, fail: 0, rps: 0, p95_ms: 0 };
          current.success += Number(value?.success || 0);
          current.fail += Number(value?.fail || 0);
          current.rps += Number(value?.rps || 0);
          current.p95_ms = Math.max(Number(current.p95_ms || 0), Number(value?.p95_ms || 0));
          out[key] = current;
        });
      });
      return out;
    };
    const mergeFailureTop = () => {
      const byKey = new Map<string, any>();
      summaries.forEach((summary: any) => {
        (Array.isArray(summary?.failure_top) ? summary.failure_top : []).forEach((item: any) => {
          const key = `${item?.stage || "-"}::${item?.reason || "-"}`;
          const current = byKey.get(key) || { stage: item?.stage || "-", reason: item?.reason || "-", count: 0 };
          current.count += Number(item?.count || 0);
          byKey.set(key, current);
        });
      });
      return [...byKey.values()].sort((a, b) => Number(b.count || 0) - Number(a.count || 0)).slice(0, 20);
    };
    const mergeThresholds = () => {
      const checks = summaries.flatMap((summary: any) => Array.isArray(summary?.thresholds?.checks) ? summary.thresholds.checks : []);
      if (!checks.length) return undefined;
      return { pass: checks.every((item: any) => item?.pass !== false), checks };
    };
    const mergeFailureSamples = () => compactMixedFailureSamples(summaries.flatMap((summary: any) => {
      const top = Array.isArray(summary?.failure_samples) ? summary.failure_samples : [];
      const business = Array.isArray(summary?.business?.failure_samples) ? summary.business.failure_samples : [];
      return [...top, ...business].map((item: any) => ({
        stage: item?.stage || "business",
        agent: item?.agent || summary?.agent || summary?.agent_label || "",
        ...item
      }));
    }), 100);
    const mixedSummary = summaries.length === 1 ? {
      ...summaries[0],
      failure_samples: compactMixedFailureSamples([
        ...(Array.isArray(summaries[0]?.failure_samples) ? summaries[0].failure_samples : []),
        ...(Array.isArray(summaries[0]?.business?.failure_samples) ? summaries[0].business.failure_samples : [])
      ], 100)
    } : {
      kind: "mixed_journey_multi_agent",
      jobs: summaries,
      total_users: summaries.reduce((acc, item: any) => acc + Number(item?.total_users || item?.journey_attempts || 0), 0),
      completed_users: summaries.reduce((acc, item: any) => acc + Number(item?.completed_users || 0), 0),
      failed_users: summaries.reduce((acc, item: any) => acc + Number(item?.failed_users || 0), 0),
      configured_concurrency: summaries.reduce((acc, item: any) => acc + Number(item?.configured_concurrency || item?.worker_count || 0), 0),
      worker_count: summaries.reduce((acc, item: any) => acc + Number(item?.worker_count || item?.configured_concurrency || 0), 0),
      journey_attempts: summaries.reduce((acc, item: any) => acc + Number(item?.journey_attempts || item?.cumulative_journeys || item?.total_users || 0), 0),
      cumulative_journeys: summaries.reduce((acc, item: any) => acc + Number(item?.cumulative_journeys || item?.journey_attempts || item?.total_users || 0), 0),
      peak_online_users: summaries.reduce((acc, item: any) => acc + Number(item?.online_effective_peak || item?.peak_online_users || 0), 0),
      online_effective_peak: summaries.reduce((acc, item: any) => acc + Number(item?.online_effective_peak || item?.peak_online_users || 0), 0),
      online_effective_current: summaries.reduce((acc, item: any) => acc + Number(item?.online_effective_current || item?.online_effective_peak || item?.peak_online_users || 0), 0),
      peak_ready_clients: summaries.reduce((acc, item: any) => acc + Number(item?.peak_ready_clients || 0), 0),
      elapsed_sec: Math.max(...summaries.map((item: any) => Number(item?.elapsed_sec || 0))),
      stages: mergeMixedStages(),
      failure_top: mergeFailureTop(),
      thresholds: mergeThresholds(),
      failure_samples: mergeFailureSamples(),
      scenario_results: summaries.flatMap((item: any) => Array.isArray(item?.scenario_results) ? item.scenario_results : [])
    };
    setSummaryRaw(mixedSummary);
    setRows(parseSummaryObject(mixedSummary));
    setResultSource("mixed");
    const businessSummaries = summaries.map((item: any) => item?.business || item).filter((item: any) => item?.business_interfaces || item?.business_scenarios || item?.total_requests);
    const mergedBusiness = mergeBusinessSummaries(businessSummaries, "parallel");
    if (mergedBusiness) {
      setBusinessSummaryRaw(mergedBusiness);
      const point = buildBusinessTrendPoint(mergedBusiness);
      setBusinessTrendPoints(point ? [point] : []);
      businessTrendPointsRef.current = point ? [point] : [];
    } else {
      setBusinessSummaryRaw(null);
      setBusinessTrendPoints([]);
      businessTrendPointsRef.current = [];
    }
  };

  return {
    patchMixedScenario,
    patchMixedThresholds,
    patchRealBusiness,
    patchRealBusinessLoadPlan,
    activeRealBusinessScenario,
    activeRealBusinessJourney,
    activeRealBusinessLegacyFlow,
    enabledRealBusinessScenarios,
    patchRealBusinessScenario,
    saveRealBusinessJourney,
    patchRealBusinessJourney,
    convertLegacyRealBusinessFlow,
    patchRealBusinessStep,
    replaceRealBusinessStep,
    changeRealBusinessStepType,
    addRealBusinessScenario,
    duplicateRealBusinessScenario,
    deleteRealBusinessScenario,
    addRealBusinessStep,
    convertRealBusinessStepsToFlow,
    createEmptyRealBusinessFlow,
    createOnlineCapacityFlow,
    clearRealBusinessFlow,
    addRealBusinessFlowNode,
    deleteRealBusinessFlowNode,
    moveRealBusinessFlowNode,
    patchSelectedRealBusinessFlowNode,
    validateRealBusinessFlow,
    updateRealBusinessFlowJSON,
    realBusinessAssignmentRows,
    patchRealBusinessAssignment,
    effectiveRealBusinessLoadMode,
    realBusinessAllocationMode,
    balancedRealBusinessAssignments,
    realBusinessSelectedScenarioRows,
    realBusinessSelectedScenarios,
    realBusinessPlannedDurationSec,
    realBusinessPeakConcurrency,
    realBusinessPlanSummary,
    realBusinessLoadIssues,
    realBusinessDependencyIssues,
    realBusinessStepOutputOptions,
    realBusinessScenarioPlanRows,
    realBusinessAgentPlanRows,
    realBusinessStagePlanRows,
    primaryRealBusinessScenario,
    syncMixedScenarioFromRealBusiness,
    selectedMixedBusinessScenarios,
    createMixedJourneyPayload,
    applyMixedScenarioResults
  };
}
