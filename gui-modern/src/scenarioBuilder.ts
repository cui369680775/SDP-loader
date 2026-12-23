import type { AppModel, BusinessInterface, BusinessScenario, BusinessScenarioStep, InterfaceTemplate, RealBusinessFlowNode, ScenarioModel, ScenarioStep, ThreeStagePhaseConfig } from "./types";
import { normalizeLoadModel } from "./loadModel";
import { controlRunAdvancedScenarioFields } from "./runAdvancedConfig";

const DEFAULT_WIREGUARD_PEER_PUBLIC_KEY = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=";

export function asJsonBody(bodyTemplate: string): any {
  try {
    return JSON.parse(bodyTemplate);
  } catch {
    return bodyTemplate;
  }
}

export function extractTemplateRefs(bodyTemplate: string): string[] {
  const refs = new Set<string>();
  const re = /\$\{([A-Za-z0-9_.-]+)\}/g;
  let m: RegExpExecArray | null = re.exec(bodyTemplate || "");
  while (m) {
    if (m[1]) refs.add(m[1]);
    m = re.exec(bodyTemplate || "");
  }
  return [...refs];
}

export function buildDebugScenarioContent(model: AppModel, steps: ScenarioStep[], scenarioName: string): string {
  const stepTemplateIds = new Set(steps.map((s) => s.templateId));
  const interfaces = model.templates
    .filter((tpl) => stepTemplateIds.has(tpl.id))
    .map((tpl) => ({
      name: tpl.id,
      method: tpl.method,
      path: tpl.path,
      body: asJsonBody(tpl.bodyTemplate),
      extract: Object.fromEntries(tpl.extractors.map((e) => [e.key, e.jsonPath]))
    }));
  const payload = {
    scenarioRef: scenarioName,
    interfaces,
    scenarios: [
      {
        name: scenarioName,
        steps: steps.map((s) => ({
          interface: s.templateId,
          alias: s.alias,
          dependsOn: s.dependsOn,
          variableBindings: s.variableBindings
        }))
      }
    ]
  };
  return JSON.stringify(payload, null, 2);
}

export const CONTROL_DEBUG_FALLBACK_CSV = "username\nanonymous-debug\n";

export type DebugVariableSelection = {
  interfaceId: string;
  variable: string;
};

export function buildBusinessInterfaceDebugScenarioContent(
  iface: BusinessInterface,
  upstreamInterfaces: BusinessInterface[] = [],
  dependencyVariables: DebugVariableSelection[] = []
): string {
  const selectedVariables = new Map<string, Set<string>>();
  dependencyVariables.forEach(({ interfaceId, variable }) => {
    const variables = selectedVariables.get(interfaceId) || new Set<string>();
    variables.add(variable);
    selectedVariables.set(interfaceId, variables);
  });
  const contextInterfaces = upstreamInterfaces.map((item) => {
    const variables = selectedVariables.get(item.id);
    if (!variables) return item;
    return { ...item, extractors: (item.extractors || []).filter((extractor) => variables.has(extractor.name)) };
  });
  const selected = [...contextInterfaces, iface].filter((item, index, all) => item.id && all.findIndex((candidate) => candidate.id === item.id) === index);
  return JSON.stringify({
    interfaces: selected,
    scenarios: [{
      id: "business-debug-scenario",
      name: "业务接口单次调试",
      mode: "sequence",
      weight: 1,
      think_ms: 0,
      steps: selected.map((item) => ({ interface_id: item.id, enabled: true }))
    }]
  }, null, 2);
}

export type ControlDebugSelection = {
  upstreamStepIndices: number[];
  dependencyVariables: Array<{ stepIndex: number; variable: string }>;
};

export function buildControlInterfaceDebugSteps(
  sourceScenario: ScenarioModel,
  targetIndex: number,
  selection: ControlDebugSelection,
  inferBindings: (step: ScenarioStep, priorVariables: string[]) => ScenarioStep["variableBindings"]
): ScenarioStep[] {
  const steps = effectiveControlScenarioSteps(sourceScenario);
  const target = steps[targetIndex];
  if (!target || targetIndex < 0) return [];

  const selectedIndices = new Set<number>();
  const dependencyVariables = selection.dependencyVariables
    .filter(({ stepIndex }) => stepIndex >= 0 && stepIndex < targetIndex)
    .sort((left, right) => left.stepIndex - right.stepIndex || left.variable.localeCompare(right.variable));
  const selectedUpstreamIndices = selection.upstreamStepIndices.filter((index) => index >= 0 && index < targetIndex);
  if (!selectedUpstreamIndices.length && !dependencyVariables.length) return [{ ...target }];

  const stepIndexByAlias = new Map<string, number>();
  steps.slice(0, targetIndex).forEach((step, index) => {
    if (!stepIndexByAlias.has(step.alias)) stepIndexByAlias.set(step.alias, index);
  });
  const addTransitiveDependency = (index: number) => {
    if (index < 0 || index >= targetIndex || selectedIndices.has(index)) return;
    const step = steps[index];
    selectedIndices.add(index);
    (step.dependsOn || []).forEach((alias) => addTransitiveDependency(stepIndexByAlias.get(alias) ?? -1));
    (step.variableBindings || []).forEach(({ from }) => {
      const alias = from.split(".")[0];
      addTransitiveDependency(stepIndexByAlias.get(alias) ?? -1);
    });
  };
  selectedUpstreamIndices.forEach(addTransitiveDependency);
  dependencyVariables.forEach(({ stepIndex }) => addTransitiveDependency(stepIndex));
  (target.dependsOn || []).forEach((alias) => addTransitiveDependency(stepIndexByAlias.get(alias) ?? -1));
  (target.variableBindings || []).forEach(({ from }) => {
    addTransitiveDependency(stepIndexByAlias.get(from.split(".")[0]) ?? -1);
  });

  const contextSteps = [...selectedIndices]
    .sort((left, right) => left - right)
    .map((index) => ({ ...steps[index] }));
  const selectedBindings = new Map<string, { from: string; to: string }>();
  dependencyVariables.forEach(({ stepIndex, variable }) => {
    selectedBindings.set(variable, { from: `${steps[stepIndex].alias}.${variable}`, to: variable });
  });
  const variableBindings = [...selectedBindings.values()];
  const boundTargets = new Set(variableBindings.map((item) => item.to));
  (target.variableBindings || []).forEach((binding) => {
    if (!boundTargets.has(binding.to)) {
      variableBindings.push(binding);
      boundTargets.add(binding.to);
    }
  });
  inferBindings(target, [...selectedBindings.values()].map((binding) => binding.from)).forEach((binding) => {
    if (!boundTargets.has(binding.to)) {
      variableBindings.push(binding);
      boundTargets.add(binding.to);
    }
  });
  const selectedAliases = contextSteps.map((step) => step.alias);
  return [
    ...contextSteps,
    {
      ...target,
      dependsOn: [...new Set([...(target.dependsOn || []), ...selectedAliases])],
      variableBindings
    }
  ];
}

function controlFlowSteps(root: RealBusinessFlowNode | undefined): ScenarioStep[] {
  if (!root) return [];
  const steps: ScenarioStep[] = [];
  const visit = (node: RealBusinessFlowNode) => {
    if (node.enabled === false) return;
    if (node.kind === "action" && node.action && typeof node.action === "object" && "interface_id" in node.action) {
      const templateId = String(node.action.interface_id || "").trim();
      if (templateId) {
        steps.push({
          templateId,
          alias: node.name?.trim() || templateId,
          dependsOn: [],
          variableBindings: []
        });
      }
    }
    (node.children || []).forEach(visit);
    (node.elseChildren || []).forEach(visit);
    (node.branches || []).forEach((branch) => (branch.children || []).forEach(visit));
  };
  visit(root);
  return steps;
}

/**
 * Variables the chain genuinely adds. A step that consumes a variable and extracts it
 * again (refreshToken) is renewing the same value, not producing a new one; counting it
 * twice makes the scenario list claim more outputs than the chain actually creates.
 */
export function controlScenarioFreshProduces(
  steps: ScenarioStep[],
  templates: Array<Pick<InterfaceTemplate, "id" | "extractors">>,
): string[] {
  const produced = new Set<string>();
  const out: string[] = [];
  for (const step of steps) {
    const template = templates.find((item) => item.id === step.templateId);
    if (!template) continue;
    const inbound = new Set<string>([
      ...(step.variableBindings || []).map((item) => item.to),
      ...((step.dependsOn || []).flatMap((dep) => {
        const upstream = templates.find((item) => item.id === dep);
        return upstream ? upstream.extractors.map((extractor) => extractor.key) : [];
      })),
    ]);
    for (const extractor of template.extractors || []) {
      const key = extractor.key;
      if (inbound.has(key) || produced.has(key)) continue;
      produced.add(key);
      out.push(key);
    }
  }
  return out;
}

export function effectiveControlScenarioSteps(scenario: ScenarioModel): ScenarioStep[] {
  return scenario.flow ? controlFlowSteps(scenario.flow) : (scenario.steps || []);
}

function businessFlowSteps(root: RealBusinessFlowNode | undefined): BusinessScenarioStep[] {
  if (!root) return [];
  const steps: BusinessScenarioStep[] = [];
  const visit = (node: RealBusinessFlowNode) => {
    if (node.enabled === false) return;
    if (node.kind === "action" && node.action && typeof node.action === "object" && "interface_id" in node.action) {
      const interfaceID = String(node.action.interface_id || "").trim();
      if (interfaceID) steps.push({ interface_id: interfaceID, enabled: true });
    }
    (node.children || []).forEach(visit);
    (node.elseChildren || []).forEach(visit);
    (node.branches || []).forEach((branch) => (branch.children || []).forEach(visit));
  };
  visit(root);
  return steps;
}

export function effectiveBusinessScenarioSteps(scenario: BusinessScenario): BusinessScenarioStep[] {
  return scenario.flow ? businessFlowSteps(scenario.flow) : (scenario.steps || []);
}

export function buildScenarioContent(model: AppModel, runOrder: string[], runEnabled: Record<string, boolean>, options: { includePhases?: boolean } = {}): string {
  const selectedIds = runOrder.filter((id) => runEnabled[id]);
  const selectedScenarios = selectedIds.map((id) => model.scenarios.find((s) => s.id === id)).filter((x): x is ScenarioModel => Boolean(x));
  const controlPhases = options.includePhases === false ? [] : buildControlLoadPhases(model, selectedScenarios[0]?.id || "");
  const phaseScenarioIds = controlPhases.flatMap((phase) => String(phase.scenarioRef || "").split(",").map((item) => item.trim()).filter(Boolean));
  const allScenarioIds = [...new Set([...selectedIds, ...phaseScenarioIds])];
  const allScenarios = allScenarioIds.map((id) => model.scenarios.find((s) => s.id === id)).filter((x): x is ScenarioModel => Boolean(x));
  const interfaces = model.templates.map((tpl) => ({
    name: tpl.id,
    method: tpl.method,
    path: tpl.path,
    body: asJsonBody(tpl.bodyTemplate),
    extract: Object.fromEntries(tpl.extractors.map((e) => [e.key, e.jsonPath]))
  }));
  const scenarios = allScenarios.map((sc) => ({
    name: sc.id,
    ...(sc.flow ? { flow: sc.flow } : {}),
    steps: effectiveControlScenarioSteps(sc).map((s) => ({
      interface: s.templateId,
      alias: s.alias,
      dependsOn: s.dependsOn,
      variableBindings: s.variableBindings
      }))
  }));
  const phaseScenarioRef = controlPhases[0]?.scenarioRef || selectedScenarios[0]?.id || "";
  const payload = {
    host: model.run.host,
    port: model.run.port,
    publicKey: model.run.publicKey,
    wireguardKeyStrategy: model.run.wireGuardKeyStrategy || "static",
    wireguardPeerPublicKey: model.run.wireGuardPeerPublicKey?.trim() || DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
    wireguardEndpoint: model.run.wireGuardEndpoint?.trim() || "",
    duration: `${model.run.durationSec}s`,
    concurrency: model.run.concurrency,
    timeout: `${model.run.timeoutSec}s`,
    mode: model.run.mode,
    insecure: model.run.insecure,
    precheck: model.run.precheckEnabled,
    precheckTarget: model.run.precheckTarget,
    precheckConcurrency: model.run.precheckConcurrency,
    accessPolicyRps: model.run.accessPolicyRps,
    ...controlRunAdvancedScenarioFields(model.run),
    scenarioRef: phaseScenarioRef,
    ...(controlPhases.length ? { phases: controlPhases } : {}),
    interfaces,
    scenarios
  };
  return JSON.stringify(payload, null, 2);
}

function defaultThreeStagePhases(totalConcurrency: number, fallbackScenarioId: string): ThreeStagePhaseConfig[] {
  const total = Math.max(1, Math.round(Number(totalConcurrency || 1)));
  const warmup = Math.max(1, Math.floor(total * 0.4));
  const steady = Math.max(1, Math.floor(total * 0.4));
  const cooldown = Math.max(1, total - warmup - steady);
  return [
    { key: "warmup", name: "预热", concurrency: warmup, scenarioIds: fallbackScenarioId ? [fallbackScenarioId] : [] },
    { key: "steady", name: "稳态", concurrency: steady, scenarioIds: fallbackScenarioId ? [fallbackScenarioId] : [] },
    { key: "cooldown", name: "冷却", concurrency: cooldown, scenarioIds: fallbackScenarioId ? [fallbackScenarioId] : [] }
  ];
}

export type ControlLoadPhase = { name: string; duration: string; durationSec: number; concurrency: number; accessPolicyRps: number; scenarioRef: string };

export function buildControlLoadPhases(model: AppModel, scenarioRef: string): ControlLoadPhase[] {
	const run = model.run;
	const loadModel = normalizeLoadModel(run.loadProfile);
	const legacyStepModel = run.loadProfile === 'step';
  const ref = scenarioRef || "";
  if (!ref || loadModel === "fixed") return [];
	const phase = (name: string, durationSec: number, concurrency: number, scenarioIds?: string[], accessPolicyRps = run.accessPolicyRps): ControlLoadPhase => {
		const safeDuration = Math.max(1, Math.round(durationSec || 1));
		return {
		name,
		durationSec: safeDuration,
		duration: `${safeDuration}s`,
		concurrency: Math.max(1, Math.round(concurrency || 1)),
		accessPolicyRps: Math.max(0, Math.round(accessPolicyRps || 0)),
		scenarioRef: (scenarioIds || []).filter(Boolean).join(",") || ref
		};
	};
  if (loadModel === "staircase" && run.loadPlan?.model === "staircase") {
    return run.loadPlan.stages.map((stage) => phase(
      stage.name || stage.id,
      Number(stage.transitionSec || 0) + Number(stage.holdSec || 0),
      stage.targetConcurrency,
      [ref]
    ));
  }
  if (loadModel === "staircase" && Array.isArray(run.stages) && run.stages.length) {
    return run.stages.map((stage) => phase(
      stage.name || stage.id,
      stage.durationSec,
      stage.target.kind === "concurrency" ? stage.target.target : run.concurrency,
      stage.scenarioIds
    ));
  }
  if (loadModel === "staircase" && !legacyStepModel) {
    const configured = (run.threeStagePhases?.length ? run.threeStagePhases : defaultThreeStagePhases(run.concurrency, ref));
    const byKey = Object.fromEntries(configured.map((item) => [item.key, item]));
    return [
      phase("预热", run.warmupSec, byKey.warmup?.concurrency || 1, byKey.warmup?.scenarioIds),
      phase("稳态", run.steadySec || run.durationSec, byKey.steady?.concurrency || 1, byKey.steady?.scenarioIds),
      phase("冷却", run.cooldownSec, byKey.cooldown?.concurrency || 1, byKey.cooldown?.scenarioIds)
    ];
  }
  if (loadModel === "staircase" && legacyStepModel) {
    const start = Math.max(1, Math.round(run.stepStartConcurrency || 1));
    const max = Math.max(start, Math.round(run.stepMaxConcurrency || run.concurrency || start));
    const size = Math.max(1, Math.round(run.stepSize || 1));
    const out = [];
    for (let cur = start; cur <= max; cur += size) {
      out.push(phase(`阶梯${out.length + 1}`, run.stepDurationSec || run.durationSec, cur));
      if (out.length > 100) break;
    }
    if (out.length && out[out.length - 1].concurrency < max) {
      out.push(phase(`阶梯${out.length + 1}`, run.stepDurationSec || run.durationSec, max));
    }
    return out;
  }
  return [];
}

export function buildCompositeScenarioContent(model: AppModel, phasesOverride?: AppModel["composite"]["controlLifecycle"]): string {
  const enabledPhases = (phasesOverride || model.composite.controlLifecycle || []).filter((phase) => phase.enabled);
  const selectedIds = [...new Set(enabledPhases.map((phase) => phase.scenarioId).filter(Boolean))];
  const selectedScenarios = selectedIds.map((id) => model.scenarios.find((s) => s.id === id)).filter((x): x is ScenarioModel => Boolean(x));
  const interfaces = model.templates.map((tpl) => ({
    name: tpl.id,
    method: tpl.method,
    path: tpl.path,
    body: asJsonBody(tpl.bodyTemplate),
    extract: Object.fromEntries(tpl.extractors.map((e) => [e.key, e.jsonPath]))
  }));
  const scenarios = selectedScenarios.map((sc) => ({
    name: sc.id,
    steps: sc.steps.map((s) => ({
      interface: s.templateId,
      alias: s.alias,
      dependsOn: s.dependsOn,
      variableBindings: s.variableBindings
    }))
  }));
  const phases = enabledPhases.map((phase) => ({
    name: phase.name || phase.id,
    duration: `${Math.max(1, Number(phase.durationSec || model.composite.durationSec || 60))}s`,
    concurrency: Math.max(1, Math.round(model.composite.virtualUsers * Math.max(1, Number(phase.concurrencyPercent || 1)) / 100)),
    accessPolicyRps: Math.max(0, Math.round(Number(phase.accessPolicyRps || 0))),
    scenarioRef: phase.scenarioId
  }));
  const payload = {
    host: model.run.host,
    port: model.run.port,
    publicKey: model.run.publicKey,
    wireguardKeyStrategy: model.run.wireGuardKeyStrategy || "static",
    wireguardPeerPublicKey: model.run.wireGuardPeerPublicKey?.trim() || DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
    wireguardEndpoint: model.run.wireGuardEndpoint?.trim() || "",
    duration: `${model.composite.durationSec}s`,
    concurrency: model.composite.virtualUsers,
    timeout: `${model.run.timeoutSec}s`,
    mode: model.run.mode,
    insecure: model.run.insecure,
    precheck: model.run.precheckEnabled,
    precheckTarget: model.run.precheckTarget,
    precheckConcurrency: model.run.precheckConcurrency,
    accessPolicyRps: model.run.accessPolicyRps,
    ...controlRunAdvancedScenarioFields(model.run),
    scenarioRef: phases[0]?.scenarioRef || selectedScenarios[0]?.id || "",
    phases,
    interfaces,
    scenarios
  };
  return JSON.stringify(payload, null, 2);
}
