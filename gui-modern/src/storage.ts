import { DEFAULT_MODEL, JMX_DEFAULT_TEMPLATES } from "./defaults_jmx";
import type { AppModel } from "./types";
import { normalizeLoadModel, normalizeUnifiedLoadPlan } from "./loadModel";

const KEY = "quic-loader-modern-model-v1";

function normalizeCsvPath(csvPath: unknown): string {
  const raw = String(csvPath || "").trim();
  if (!raw) return DEFAULT_MODEL.environment.csvPath;
  const normalized = raw.replace(/\//g, "\\");
  const fileName = normalized.split("\\").pop()?.toLowerCase() || "";
  if (fileName === "users_base_info.csv" || fileName === "基础信息获取0304.csv") {
    return DEFAULT_MODEL.environment.csvPath;
  }
  return raw;
}

function realBusinessStepDefaults(action: string, type?: string) {
  const stepType = type || (
    action === "create_client" || action === "wait_ready" ? "client" :
    action === "business_access" ? "business" :
    action === "wait" ? "wait" :
    action === "logout" || action === "cleanup_client" ? "cleanup" :
    "control"
  );
  const assetKind = stepType === "control" ? "control_scenario" : stepType === "business" ? "business_scenario" : stepType === "client" ? "client_action" : "system_action";
  const assetId =
    action === "business_access" ? "business-default" :
    action === "create_client" ? "create_namespace_client" :
    action === "wait_ready" ? "wait_ready" :
    action === "cleanup_client" ? "cleanup_client" :
    action === "refresh_token" ? "online_refresh_token" :
    action === "app_list" ? "login_app_list" :
    action === "logout" ? "logout" :
    "login_full_chain";
  return {
    type: stepType,
    assetRef: { kind: assetKind, id: assetId },
    inputVars: action === "business_access" ? ["namespace", "wgInterface", "appList", "allowIps"] : action === "create_client" ? ["privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip"] : action === "cleanup_client" ? ["namespace", "wgInterface"] : action === "login" ? [] : ["token"],
    outputVars: action === "business_access" ? ["businessResult", "businessRps", "businessP95"] : action === "create_client" ? ["namespace", "wgInterface", "clientReady"] : action === "cleanup_client" ? ["cleanupResult"] : action === "wait_ready" ? ["clientReady", "handshakeReady"] : action === "access_policy" ? ["privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip", "appList"] : ["token"],
    phase: action === "business_access" ? "business" : action === "refresh_token" || action === "app_list" ? "online" : action === "logout" || action === "cleanup_client" ? "cleanup" : "init",
    runMode: action === "refresh_token" || action === "app_list" ? "interval" : action === "business_access" ? "continuous" : action === "wait_ready" ? "wait_until" : action === "logout" || action === "cleanup_client" ? "on_exit" : "once",
    schedule: action === "refresh_token" ? { intervalSec: 15, stopWhen: "journey_end" } : action === "app_list" ? { intervalSec: 60, stopWhen: "journey_end" } : action === "wait_ready" ? { waitTimeoutSec: 30 } : {},
    retryPolicy: { maxRetries: action === "create_client" ? 1 : 0, backoff: "fixed", intervalSec: action === "create_client" ? 2 : 1 }
  };
}


function mergeDefaultTemplateExtractors(templates: AppModel["templates"] | undefined): AppModel["templates"] {
  const source = templates?.length ? templates : DEFAULT_MODEL.templates;
  const defaults = new Map(JMX_DEFAULT_TEMPLATES.map((item) => [item.id, item]));
  return source.map((template) => {
    const defaultTemplate = defaults.get(template.id);
    if (!defaultTemplate?.extractors?.length) return template;
    const existingKeys = new Set((template.extractors || []).map((item) => item.key).filter(Boolean));
    const merged = [
      ...(template.extractors || []),
      ...defaultTemplate.extractors.filter((item) => item.key && !existingKeys.has(item.key))
    ];
    return { ...template, extractors: merged };
  });
}

function normalizeRealBusinessScenarios(scenarios: any[] | undefined): AppModel["realBusiness"]["scenarios"] {
  const source = scenarios?.length ? scenarios : DEFAULT_MODEL.realBusiness.scenarios;
  return source.map((scenario: any) => ({
    ...scenario,
    steps: (scenario.steps || []).map((step: any, index: number) => {
      const action = step.action || "login";
      const defaults = realBusinessStepDefaults(action, step.type);
      return {
        ...step,
        id: step.id || `step-${Date.now()}-${index}`,
        type: step.type || defaults.type,
        enabled: step.enabled !== false,
        phase: step.phase || defaults.phase,
        runMode: step.runMode || step.run_mode || defaults.runMode,
        schedule: step.schedule || defaults.schedule,
        assetRef: step.assetRef || step.asset_ref || defaults.assetRef,
        inputVars: step.inputVars || step.input_vars || defaults.inputVars,
        outputVars: step.outputVars || step.output_vars || defaults.outputVars,
        variableBindings: step.variableBindings || step.variable_bindings || [],
        failurePolicy: step.failurePolicy || step.failure_policy || "continue",
        retryPolicy: step.retryPolicy || step.retry_policy || defaults.retryPolicy,
        config: step.config || {}
      };
    }),
    flow: normalizeRealBusinessFlow(scenario.flow)
  }));
}

function normalizeRealBusinessFlow(node: any): any | undefined {
  if (!node || typeof node !== "object") return undefined;
  const kind = ["sequence", "action", "once", "loop", "random", "wait", "cleanup"].includes(String(node.kind)) ? node.kind : "action";
  const children = Array.isArray(node.children) ? node.children.map(normalizeRealBusinessFlow).filter(Boolean) : undefined;
  const branches = Array.isArray(node.branches) ? node.branches.map((branch: any, index: number) => ({
    id: String(branch?.id || `branch-${index + 1}`),
    weight: Math.max(1, Number(branch?.weight) || 1),
    children: Array.isArray(branch?.children) ? branch.children.map(normalizeRealBusinessFlow).filter(Boolean) : []
  })) : undefined;
  const action = node.action && typeof node.action === "object"
    ? { ...realBusinessStepDefaults(node.action.action || "login", node.action.type), ...node.action, enabled: node.action.enabled !== false }
    : undefined;
  return {
    ...node,
    id: String(node.id || `flow-${Date.now()}`),
    name: String(node.name || kind),
    kind,
    enabled: node.enabled !== false,
    scope: ["user", "client", "job"].includes(String(node.scope)) ? node.scope : "user",
    action,
    loop: node.loop && typeof node.loop === "object" ? { ...node.loop } : undefined,
    children,
    branches,
    waitSec: Math.max(0, Number(node.waitSec) || 0)
  };
}

export function loadModel(): AppModel {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_MODEL, templates: mergeDefaultTemplateExtractors(DEFAULT_MODEL.templates) };
    const parsed = JSON.parse(raw) as AppModel;
    const normalizedSeedData = { ...DEFAULT_MODEL.seedData, ...(parsed.seedData || {}) };
    if ((normalizedSeedData as any).authMode === "cookie") {
      normalizedSeedData.authMode = "token";
    }
    const run = {
      ...DEFAULT_MODEL.run,
      ...(parsed.run || {}),
      remoteUrl: (parsed.run?.remoteUrl || DEFAULT_MODEL.run.remoteUrl).replace(":18080", ":18081"),
      selectedAgentIds: parsed.run?.selectedAgentIds || [],
      agentWeights: parsed.run?.agentWeights || {},
      agentTokens: parsed.run?.agentTokens || {}
    };
    run.loadProfile = normalizeLoadModel(run.loadProfile);
    run.loadPlan = normalizeUnifiedLoadPlan((parsed.run as any)?.loadPlan || parsed.run, (DEFAULT_MODEL.run as any).loadPlan);
    run.csvPath = normalizeCsvPath(run.csvPath);
    const environment = { ...DEFAULT_MODEL.environment, ...(parsed.environment || {}) };
    environment.csvPath = normalizeCsvPath(environment.csvPath);
    return {
      ...DEFAULT_MODEL,
      ...parsed,
      seedData: normalizedSeedData,
      templates: mergeDefaultTemplateExtractors(parsed.templates),
      environment,
      run,
      tunnel: { ...DEFAULT_MODEL.tunnel, ...(parsed.tunnel || {}) },
      business: { ...DEFAULT_MODEL.business, ...(parsed.business || {}), loadProfile: normalizeLoadModel((parsed.business as any)?.loadProfile), loadPlan: normalizeUnifiedLoadPlan((parsed.business as any)?.loadPlan || parsed.business, (DEFAULT_MODEL.business as any).loadPlan) },
      composite: { ...DEFAULT_MODEL.composite, ...(parsed.composite || {}) },
      realBusiness: {
        ...DEFAULT_MODEL.realBusiness,
        ...(parsed.realBusiness || {}),
        observationMode: ["formal", "sampled", "debug"].includes(String((parsed.realBusiness as any)?.observationMode || ""))
          ? (parsed.realBusiness as any).observationMode
          : DEFAULT_MODEL.realBusiness.observationMode,
        assignments: parsed.realBusiness?.assignments?.length ? parsed.realBusiness.assignments : DEFAULT_MODEL.realBusiness.assignments,
        stages: parsed.realBusiness?.stages?.length ? parsed.realBusiness.stages : DEFAULT_MODEL.realBusiness.stages,
        scenarios: normalizeRealBusinessScenarios(parsed.realBusiness?.scenarios),
        loadPlan: { ...DEFAULT_MODEL.realBusiness.loadPlan, ...(parsed.realBusiness as any)?.loadPlan, profile: normalizeLoadModel((parsed.realBusiness as any)?.loadPlan?.profile) },
        unifiedLoadPlan: normalizeUnifiedLoadPlan((parsed.realBusiness as any)?.unifiedLoadPlan || (parsed.realBusiness as any)?.loadPlan || parsed.realBusiness, (DEFAULT_MODEL.realBusiness as any).unifiedLoadPlan)
      },
      mixedScenario: {
        ...DEFAULT_MODEL.mixedScenario,
        ...(parsed.mixedScenario || {}),
        thresholds: {
          ...DEFAULT_MODEL.mixedScenario.thresholds,
          ...(parsed.mixedScenario?.thresholds || {})
        }
      },
      wireguardClientSim: {
        ...DEFAULT_MODEL.wireguardClientSim,
        ...(parsed.wireguardClientSim || {}),
        unifiedLoadPlan: normalizeUnifiedLoadPlan(
          (parsed.wireguardClientSim as any)?.unifiedLoadPlan || parsed.wireguardClientSim,
          (DEFAULT_MODEL.wireguardClientSim as any).unifiedLoadPlan
        )
      }
    };
  } catch {
    return { ...DEFAULT_MODEL, templates: mergeDefaultTemplateExtractors(DEFAULT_MODEL.templates) };
  }
}

export function serializePersistedModel(model: AppModel): AppModel {
  const stripLegacyLoadFields = (value: Record<string, any>) => {
    const next = { ...value };
    ["warmupSec", "steadySec", "cooldownSec", "threeStagePhases", "stepStartConcurrency", "stepMaxConcurrency", "stepSize", "stepDurationSec", "executionLog", "logs", "summary", "result", "failureSamples", "contextContent"].forEach((key) => delete next[key]);
    return next;
  };
  return {
    ...model,
    run: {
      ...stripLegacyLoadFields(model.run as any),
      loadProfile: model.run.loadPlan?.model || normalizeLoadModel(model.run.loadProfile),
      loadPlan: normalizeUnifiedLoadPlan(model.run.loadPlan || model.run)
    },
    business: {
      ...stripLegacyLoadFields(model.business as any),
      loadProfile: model.business.loadPlan?.model || normalizeLoadModel(model.business.loadProfile),
      loadPlan: normalizeUnifiedLoadPlan(model.business.loadPlan || model.business)
    },
    realBusiness: {
      ...stripLegacyLoadFields(model.realBusiness as any),
      unifiedLoadPlan: normalizeUnifiedLoadPlan(model.realBusiness.unifiedLoadPlan || model.realBusiness)
    },
    wireguardClientSim: {
      ...model.wireguardClientSim,
      unifiedLoadPlan: normalizeUnifiedLoadPlan(model.wireguardClientSim.unifiedLoadPlan || model.wireguardClientSim)
    }
  } as AppModel;
}

function compactPersistedModel(model: AppModel): AppModel {
  const persisted = serializePersistedModel(model);
  return {
    ...DEFAULT_MODEL,
    environment: persisted.environment,
    templates: persisted.templates,
    scenarios: persisted.scenarios,
    activeScenarioId: persisted.activeScenarioId,
    run: persisted.run,
    tunnel: persisted.tunnel,
    business: persisted.business,
    composite: persisted.composite,
    realBusiness: persisted.realBusiness,
    mixedScenario: persisted.mixedScenario,
    wireguardClientSim: persisted.wireguardClientSim
  };
}

export function saveModel(model: AppModel): void {
  const persisted = serializePersistedModel(model);
  try {
    localStorage.setItem(KEY, JSON.stringify(persisted));
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "QuotaExceededError") return;
    try {
      localStorage.setItem(KEY, JSON.stringify(compactPersistedModel(model)));
    } catch {
      // Persistence is optional; a full browser storage must not interrupt a run.
    }
  }
}
