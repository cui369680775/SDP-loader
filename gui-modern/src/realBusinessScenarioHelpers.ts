import type { AppModel, InterfaceTemplate, RealBusinessScenario, RealBusinessScenarioStep, ScenarioModel } from "./types";
import { effectiveRealBusinessSteps } from "./flowModel";

export const REAL_BUSINESS_STEP_TYPE_LABELS: Record<RealBusinessScenarioStep["type"], string> = {
  control: "控制动作",
  client: "客户端动作",
  business: "业务动作",
  wait: "等待动作",
  cleanup: "清理动作",
  custom: "自定义动作",
  system: "系统动作"
};

export const REAL_BUSINESS_ACTION_LABELS: Record<RealBusinessScenarioStep["action"], string> = {
  login: "客户端登录",
  access_policy: "获取访问策略",
  app_list: "刷新应用列表",
  refresh_token: "刷新 Token",
  logout: "退出登录",
  device_report: "上报设备信息",
  create_client: "创建客户端",
  wait_ready: "等待隧道就绪",
  business_access: "访问授权应用",
  wait: "等待",
  cleanup_client: "清理客户端",
  custom: "自定义动作"
};

export const REAL_BUSINESS_ACTION_OPTIONS = Object.entries(REAL_BUSINESS_ACTION_LABELS).map(([value, label]) => ({ value, label }));

export const REAL_BUSINESS_STEP_TYPE_OPTIONS = [
  { label: "控制动作", value: "control" },
  { label: "客户端动作", value: "client" },
  { label: "业务访问", value: "business" }
];

export const REAL_BUSINESS_JOURNEY_MODE_OPTIONS = [
  { label: "长在线场景", value: "long_lived" },
  { label: "短事务场景", value: "transactional" },
  { label: "混合场景", value: "hybrid" }
];

export const REAL_BUSINESS_PHASE_OPTIONS = [
  { label: "初始化", value: "init" },
  { label: "在线保持", value: "online" },
  { label: "业务访问", value: "business" },
  { label: "退出清理", value: "cleanup" }
];

export const REAL_BUSINESS_RUN_MODE_OPTIONS = [
  { label: "执行一次", value: "once" },
  { label: "等待达成", value: "wait_until" },
  { label: "周期执行", value: "interval" },
  { label: "持续执行", value: "continuous" },
  { label: "退出执行", value: "on_exit" },
  { label: "延迟执行", value: "delay" }
];

export const REAL_BUSINESS_FAILURE_POLICY_OPTIONS = [
  { label: "继续执行", value: "continue" },
  { label: "停止该用户", value: "stop_user" },
  { label: "标记失败继续", value: "mark_failed_continue" },
  { label: "重试后停止", value: "retry_then_stop" },
  { label: "重试后继续", value: "retry_then_continue" }
];

export const REAL_BUSINESS_RETRY_BACKOFF_OPTIONS = [
  { label: "固定间隔", value: "fixed" },
  { label: "线性退避", value: "linear" },
  { label: "指数退避", value: "exponential" }
];

export const CLIENT_ACTION_OPTIONS = [
  { label: "创建 namespace 客户端", value: "create_namespace_client" },
  { label: "等待隧道就绪", value: "wait_ready" },
  { label: "断开并清理 namespace", value: "cleanup_client" }
];

export function realBusinessPhaseOptionsForStep(step: RealBusinessScenarioStep) {
  if (step.type === "business" || step.action === "business_access") return [{ label: "业务访问", value: "business" }];
  if (step.action === "refresh_token" || step.action === "app_list") return [{ label: "在线保持", value: "online" }];
  if (step.action === "logout" || step.action === "cleanup_client") return [{ label: "退出清理", value: "cleanup" }];
  return [
    { label: "初始化", value: "init" },
    { label: "在线保持", value: "online" }
  ];
}

export function realBusinessStageForAction(action: RealBusinessScenarioStep["action"]) {
  if (action === "login" || action === "device_report") return "login";
  if (action === "access_policy") return "policy";
  if (action === "create_client" || action === "wait_ready") return "tunnel_ready";
  if (action === "refresh_token") return "refresh";
  if (action === "app_list") return "app_list";
  if (action === "business_access") return "business";
  if (action === "logout") return "logout";
  if (action === "cleanup_client") return "cleanup";
  return action;
}

export function normalizeRealBusinessStepForType(step: RealBusinessScenarioStep, type: RealBusinessScenarioStep["type"], index: number): RealBusinessScenarioStep {
  const fallbackAction: RealBusinessScenarioStep["action"] =
    type === "client" ? "create_client" :
    type === "business" ? "business_access" :
    "login";
  const currentActionMatches =
    type === "client" ? ["create_client", "wait_ready", "cleanup_client"].includes(step.action) :
    type === "business" ? step.action === "business_access" :
    ["login", "access_policy", "app_list", "refresh_token", "logout", "device_report"].includes(step.action);
  const next = currentActionMatches ? step : newRealBusinessStep(fallbackAction, index);
  return {
    ...next,
    id: step.id,
    enabled: step.enabled,
    name: currentActionMatches ? step.name : next.name
  };
}

export function realBusinessStepTypeColor(type: RealBusinessScenarioStep["type"]): string {
  if (type === "control") return "blue";
  if (type === "client") return "purple";
  if (type === "business") return "green";
  if (type === "wait") return "orange";
  if (type === "cleanup") return "red";
  if (type === "custom") return "cyan";
  return "default";
}

export function newRealBusinessStep(action: RealBusinessScenarioStep["action"], index: number): RealBusinessScenarioStep {
  const type: RealBusinessScenarioStep["type"] =
    action === "create_client" || action === "wait_ready" ? "client" :
    action === "business_access" ? "business" :
    action === "wait" ? "wait" :
    action === "cleanup_client" || action === "logout" ? "cleanup" :
    action === "custom" ? "custom" :
    "control";
  const assetKind = type === "control" ? "control_scenario" : type === "business" ? "business_scenario" : type === "client" ? "client_action" : "system_action";
  const defaultAssetId =
    action === "business_access" ? "business-default" :
    action === "create_client" ? "create_namespace_client" :
    action === "wait_ready" ? "wait_ready" :
    action === "cleanup_client" ? "cleanup_client" :
    action === "refresh_token" ? "online_refresh_token" :
    action === "app_list" ? "login_app_list" :
    action === "logout" ? "logout" :
    "login_full_chain";
  return {
    id: `step-${Date.now()}-${index}`,
    type,
    action,
    name: REAL_BUSINESS_ACTION_LABELS[action],
    enabled: true,
    phase: action === "business_access" ? "business" : action === "refresh_token" || action === "app_list" ? "online" : action === "logout" || action === "cleanup_client" ? "cleanup" : "init",
    runMode: action === "refresh_token" || action === "app_list" ? "interval" : action === "business_access" ? "continuous" : action === "wait_ready" ? "wait_until" : action === "logout" || action === "cleanup_client" ? "on_exit" : "once",
    schedule: action === "refresh_token" ? { intervalSec: 15, stopWhen: "journey_end" } : action === "app_list" ? { intervalSec: 60, stopWhen: "journey_end" } : action === "wait_ready" ? { waitTimeoutSec: 30 } : {},
    assetRef: { kind: assetKind, id: defaultAssetId, name: REAL_BUSINESS_ACTION_LABELS[action] },
    inputVars: REAL_BUSINESS_DEFAULT_INPUTS[action] || [],
    outputVars: REAL_BUSINESS_DEFAULT_OUTPUTS[action] || [],
    failurePolicy: "continue",
    retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 },
    config: action === "business_access" ? { businessRefKind: "scenario", businessScenarioIds: ["business-default"] } : action === "create_client" ? { clientActionId: "create_namespace_client" } : action === "refresh_token" ? { controlRefKind: "scenario", controlScenarioId: defaultAssetId, intervalSec: 15 } : action === "app_list" ? { controlRefKind: "scenario", controlScenarioId: defaultAssetId, intervalSec: 60 } : action === "cleanup_client" ? {} : { controlRefKind: "scenario", controlScenarioId: defaultAssetId }
  };
}

export const REAL_BUSINESS_INITIAL_VARS = [
  "csvRow",
  "username",
  "password",
  "devId",
  "ipPrivate",
  "ipPublic",
  "agentVersion"
];

export const REAL_BUSINESS_DEFAULT_INPUTS: Record<RealBusinessScenarioStep["action"], string[]> = {
  login: ["csvRow"],
  access_policy: ["token"],
  app_list: ["token", "clientReady"],
  refresh_token: ["token", "clientReady"],
  logout: ["token"],
  device_report: ["token"],
  create_client: ["privateKey", "publicKey", "vip4", "allowIps"],
  wait_ready: ["namespace", "wgInterface"],
  business_access: ["clientReady", "allowIps"],
  wait: [],
  cleanup_client: ["namespace", "wgInterface"],
  custom: []
};

export const REAL_BUSINESS_DEFAULT_OUTPUTS: Record<RealBusinessScenarioStep["action"], string[]> = {
  login: ["token", "sessionId", "preTicket"],
  access_policy: ["privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip", "appList"],
  app_list: ["appList"],
  refresh_token: ["token"],
  logout: ["logoutResult"],
  device_report: ["deviceReportResult"],
  create_client: ["namespace", "wgInterface", "clientReady"],
  wait_ready: ["clientReady", "handshakeReady"],
  business_access: ["businessResult", "businessRps", "businessP95"],
  wait: [],
  cleanup_client: ["cleanupResult"],
  custom: []
};

export function inferControlActionFromAsset(id: string, name = ""): RealBusinessScenarioStep["action"] {
  const text = `${id} ${name}`.toLowerCase();
  if (text.includes("logout") || text.includes("登出") || text.includes("退出")) return "logout";
  if (text.includes("refresh")) return "refresh_token";
  if (text.includes("applist") || text.includes("app_list") || text.includes("应用列表")) return "app_list";
  if (text.includes("accesspolicy") || text.includes("access_policy") || text.includes("策略")) return "access_policy";
  if (text.includes("device")) return "device_report";
  return "login";
}

export function uniqueRealBusinessVars(values: string[]): string[] {
  return Array.from(new Set(values.map((item) => String(item || "").trim()).filter(Boolean)));
}

export function effectiveRealBusinessInputs(step: RealBusinessScenarioStep): string[] {
  return uniqueRealBusinessVars([...(REAL_BUSINESS_DEFAULT_INPUTS[step.action] || []), ...(step.inputVars || [])]);
}

export function effectiveRealBusinessOutputs(step: RealBusinessScenarioStep): string[] {
  return uniqueRealBusinessVars([...(REAL_BUSINESS_DEFAULT_OUTPUTS[step.action] || []), ...(step.outputVars || [])]);
}

function controlScenarioOutputVars(scenario: ScenarioModel | undefined, templates: InterfaceTemplate[]): string[] {
  if (!scenario) return [];
  const templateMap = new Map(templates.map((item) => [item.id, item]));
  return uniqueRealBusinessVars((scenario.steps || []).flatMap((step) =>
    (templateMap.get(step.templateId)?.extractors || []).map((extractor) => extractor.key)
  ));
}

function controlStepAssetOutputVars(step: RealBusinessScenarioStep, scenarios: ScenarioModel[], templates: InterfaceTemplate[]): string[] {
  const kind = step.config.controlRefKind || (step.assetRef?.kind === "control_interface" ? "interface" : step.assetRef?.kind === "control_scenario" ? "scenario" : undefined);
  if (kind === "interface") {
    const id = step.config.controlInterfaceId || (step.assetRef?.kind === "control_interface" ? step.assetRef.id : "");
    return uniqueRealBusinessVars((templates.find((item) => item.id === id)?.extractors || []).map((extractor) => extractor.key));
  }
  if (kind === "scenario") {
    const id = step.config.controlScenarioId || (step.assetRef?.kind === "control_scenario" ? step.assetRef.id : "");
    return controlScenarioOutputVars(scenarios.find((item) => item.id === id), templates);
  }
  return [];
}

function businessStepAssetOutputVars(step: RealBusinessScenarioStep, business: AppModel["business"]): string[] {
  const interfaceMap = new Map(business.interfaces.map((item) => [item.id, item]));
  const kind = step.config.businessRefKind || (step.assetRef?.kind === "business_interface" ? "interface" : step.assetRef?.kind === "business_scenario" ? "scenario" : undefined);
  if (kind === "interface") {
    const ids = step.config.businessInterfaceIds?.length ? step.config.businessInterfaceIds : (step.assetRef?.kind === "business_interface" ? [step.assetRef.id] : []);
    return uniqueRealBusinessVars(ids.flatMap((id) => (interfaceMap.get(id)?.extractors || []).map((extractor) => extractor.name)));
  }
  if (kind === "scenario") {
    const scenarioIds = step.config.businessScenarioIds?.length ? step.config.businessScenarioIds : (step.assetRef?.kind === "business_scenario" ? [step.assetRef.id] : []);
    return uniqueRealBusinessVars(
      scenarioIds.flatMap((id) => {
        const scenario = business.scenarios.find((item) => item.id === id);
        return (scenario?.steps || []).flatMap((scenarioStep) =>
          (interfaceMap.get(scenarioStep.interface_id)?.extractors || []).map((extractor) => extractor.name)
        );
      })
    );
  }
  return [];
}

export function realBusinessAssetOutputVars(step: RealBusinessScenarioStep, model: AppModel): string[] {
  if (step.type === "control") return controlStepAssetOutputVars(step, model.scenarios, model.templates);
  if (step.type === "business") return businessStepAssetOutputVars(step, model.business);
  return [];
}

export function effectiveRealBusinessOutputsWithAssets(step: RealBusinessScenarioStep, model: AppModel): string[] {
  return uniqueRealBusinessVars([...effectiveRealBusinessOutputs(step), ...realBusinessAssetOutputVars(step, model)]);
}

export function analyzeRealBusinessScenarioDependencies(scenario: RealBusinessScenario, model: AppModel): Array<{ scenarioId: string; scenarioName: string; stepId: string; stepName: string; index: number; missing: string[] }> {
  const available = new Set(REAL_BUSINESS_INITIAL_VARS);
  const issues: Array<{ scenarioId: string; scenarioName: string; stepId: string; stepName: string; index: number; missing: string[] }> = [];
  effectiveRealBusinessSteps(scenario).forEach((step, index) => {
    const missing = effectiveRealBusinessInputs(step).filter((name) => !available.has(name));
    if (missing.length) {
      issues.push({
        scenarioId: scenario.id,
        scenarioName: scenario.name || scenario.id,
        stepId: step.id,
        stepName: step.name || REAL_BUSINESS_ACTION_LABELS[step.action] || step.action,
        index: index + 1,
        missing
      });
    }
    effectiveRealBusinessOutputsWithAssets(step, model).forEach((name) => available.add(name));
  });
  return issues;
}
