import type { AppModel, ScenarioModel, ScenarioStep } from "./types";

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
  const re = /\$\{([A-Za-z0-9_]+)\}/g;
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

export function buildScenarioContent(model: AppModel, runOrder: string[], runEnabled: Record<string, boolean>): string {
  const selectedIds = runOrder.filter((id) => runEnabled[id]);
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
    scenarioRef: selectedScenarios[0]?.id || "",
    interfaces,
    scenarios
  };
  return JSON.stringify(payload, null, 2);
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
