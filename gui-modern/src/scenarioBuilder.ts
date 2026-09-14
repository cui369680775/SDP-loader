import type { AppModel, BusinessInterface, BusinessScenario, BusinessScenarioStep, RealBusinessFlowNode, ScenarioModel, ScenarioStep, ThreeStagePhaseConfig } from "./types";
import { normalizeLoadModel } from "./loadModel";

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

export function buildBusinessInterfaceDebugScenarioContent(iface: BusinessInterface, upstreamInterfaces: BusinessInterface[] = []): string {
  const selected = [...upstreamInterfaces, iface].filter((item, index, all) => item.id && all.findIndex((candidate) => candidate.id === item.id) === index);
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
    scenarioRef: phases[0]?.scenarioRef || selectedScenarios[0]?.id || "",
    phases,
    interfaces,
    scenarios
  };
  return JSON.stringify(payload, null, 2);
}
