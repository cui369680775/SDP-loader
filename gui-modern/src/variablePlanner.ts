import type { InterfaceTemplate, ScenarioModel, ScenarioStep } from "./types";
import { extractTemplateRefs } from "./scenarioBuilder";

export type VariableBinding = { from: string; to: string };

export type StepVariableAnalysis = {
  status: "success" | "warning" | "error" | "processing";
  label: string;
  detail: string;
  inferredBindings: VariableBinding[];
  missingRefs: string[];
  unboundRefs: string[];
  csvRefs: string[];
};

export const BUILTIN_VARIABLES = new Set([
  "username",
  "password",
  "PublicKey",
  "publicKey",
  "host",
  "port",
  "IP",
  "ControllerPort",
  "code",
  "authType",
  "isSecondAuth",
  "ipPrivate",
  "ipPublic",
  "agentVersion",
  "devId",
  "cpuArchitecture",
  "brandName",
  "brandModel",
  "osTypeDetails",
  "sessionId",
  "NginxIP",
  "acePort",
  "osVersion",
  "osName",
  "os",
  "devType",
  "devName",
  "brand",
  "isRoot",
  "mac",
  "riskData"
]);

export function uniqueStrings(items: string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

export function inferBindingsForTemplate(template: InterfaceTemplate, priorVars: string[]): VariableBinding[] {
  const refs = extractTemplateRefs(template.bodyTemplate || "");
  return refs
    .filter((name) => !name.includes(".") && !BUILTIN_VARIABLES.has(name))
    .map((name) => {
      const source = [...priorVars].reverse().find((item) => item.endsWith(`.${name}`));
      return source ? { from: source, to: name } : null;
    })
    .filter((item): item is VariableBinding => item !== null);
}

export function compareBindings(actual: VariableBinding[], inferred: VariableBinding[]): { matches: boolean; missingTargets: string[]; extraTargets: string[] } {
  const actualSet = new Set(actual.map((item) => `${item.from}->${item.to}`));
  const inferredSet = new Set(inferred.map((item) => `${item.from}->${item.to}`));
  const matches = actualSet.size === inferredSet.size && [...actualSet].every((item) => inferredSet.has(item));
  const inferredTargets = uniqueStrings(inferred.map((item) => item.to));
  const actualTargets = uniqueStrings(actual.map((item) => item.to));
  return {
    matches,
    missingTargets: inferredTargets.filter((item) => !actualTargets.includes(item)),
    extraTargets: actualTargets.filter((item) => !inferredTargets.includes(item))
  };
}

export function collectUpstreamVariables(scenario: ScenarioModel | null | undefined, templates: InterfaceTemplate[], stepIndex: number): string[] {
  if (!scenario || stepIndex <= 0) return [];
  return scenario.steps.slice(0, stepIndex).flatMap((step) => {
    const tpl = templates.find((item) => item.id === step.templateId);
    return (tpl?.extractors || []).map((extractor) => `${step.alias}.${extractor.key}`);
  });
}

export function analyzeStepConfig(
  scenario: ScenarioModel | null | undefined,
  templates: InterfaceTemplate[],
  step: ScenarioStep,
  index: number,
  csvVars: string[] = []
): StepVariableAnalysis {
  const tpl = templates.find((item) => item.id === step.templateId);
  if (!tpl) {
    return {
      status: "warning",
      label: "模板缺失",
      detail: "当前步骤关联的接口模板不存在",
      inferredBindings: [],
      missingRefs: [],
      unboundRefs: [],
      csvRefs: []
    };
  }
  const priorVars = collectUpstreamVariables(scenario, templates, index);
  const inferredBindings = inferBindingsForTemplate(tpl, priorVars);
  const inferredDependsOn = uniqueStrings(inferredBindings.map((item) => item.from.split(".")[0]));
  const refs = extractTemplateRefs(tpl.bodyTemplate).filter((name) => !BUILTIN_VARIABLES.has(name));
  const boundTargets = new Set((step.variableBindings || []).map((item) => item.to));
  const upstreamKeys = new Set(priorVars.map((item) => item.split(".").pop() || item));
  const csvKeyMap = new Map(csvVars.map((name) => [name.toLowerCase(), name]));
  const csvRefs = refs.filter((name) => csvKeyMap.has(name.toLowerCase()));
  const csvKeys = new Set(csvRefs.map((name) => name.toLowerCase()));
  const missingRefs = refs.filter((name) => !boundTargets.has(name) && !upstreamKeys.has(name) && !csvKeys.has(name.toLowerCase()));
  const unboundRefs = refs.filter((name) => !boundTargets.has(name) && upstreamKeys.has(name));
  const bindingCompare = compareBindings(step.variableBindings || [], inferredBindings);
  const dependsOnMatches = uniqueStrings(step.dependsOn || []).join("|") === inferredDependsOn.join("|");

  if (missingRefs.length) {
    return {
      status: "error",
      label: "变量缺失",
      detail: `缺少变量来源: ${missingRefs.join(", ")}`,
      inferredBindings,
      missingRefs,
      unboundRefs,
      csvRefs
    };
  }
  if (unboundRefs.length) {
    return {
      status: "warning",
      label: "建议绑定变量",
      detail: `上游存在同名变量但未显式绑定: ${unboundRefs.join(", ")}`,
      inferredBindings,
      missingRefs,
      unboundRefs,
      csvRefs
    };
  }
  if (bindingCompare.matches && dependsOnMatches) {
    return {
      status: "success",
      label: "自动推断一致",
      detail: "当前配置与自动推断结果一致",
      inferredBindings,
      missingRefs,
      unboundRefs,
      csvRefs
    };
  }
  return {
    status: "processing",
    label: "手工修改",
    detail: "当前配置与自动推断结果存在差异",
    inferredBindings,
    missingRefs,
    unboundRefs,
    csvRefs
  };
}
