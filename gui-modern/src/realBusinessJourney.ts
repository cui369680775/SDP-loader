import type {
  RealBusinessBusinessMode,
  RealBusinessJourneyConfig,
  RealBusinessScenario,
  RealBusinessScenarioStep
} from "./types";

export const REAL_BUSINESS_JOURNEY_SCHEMA_VERSION = 1 as const;

const ACTION_NAMES: Record<RealBusinessScenarioStep["action"], string> = {
  login: "登录并获取访问策略",
  access_policy: "获取访问策略",
  app_list: "刷新应用列表",
  refresh_token: "刷新 Token",
  logout: "退出登录",
  device_report: "上报设备信息",
  create_client: "创建客户端",
  wait_ready: "等待客户端 Ready",
  business_access: "执行业务场景",
  wait: "等待",
  cleanup_client: "清理客户端",
  custom: "自定义动作"
};

const DEFAULT_INPUTS: Record<RealBusinessScenarioStep["action"], string[]> = {
  login: ["csvRow"],
  access_policy: ["token"],
  app_list: ["token", "clientReady"],
  refresh_token: ["token", "clientReady"],
  logout: ["token"],
  device_report: ["token"],
  create_client: ["privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip"],
  wait_ready: ["namespace", "wgInterface"],
  business_access: ["clientReady", "allowIps"],
  wait: [],
  cleanup_client: ["namespace", "wgInterface"],
  custom: []
};

const DEFAULT_OUTPUTS: Record<RealBusinessScenarioStep["action"], string[]> = {
  login: ["token", "sessionId", "preTicket", "privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip", "appList"],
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

function isObject(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isActionStep(value: unknown): value is RealBusinessScenarioStep {
  return isObject(value) && typeof value.action === "string";
}

function legacySteps(scenario: RealBusinessScenario): RealBusinessScenarioStep[] {
  if (!scenario.flow) return (scenario.steps || []).filter((step) => step.enabled !== false);
  const steps: RealBusinessScenarioStep[] = [];
  const visit = (node: any) => {
    if (!isObject(node) || node.enabled === false) return;
    if (node.kind === "action" && isActionStep(node.action) && node.action.enabled !== false) {
      steps.push(node.action);
    }
    (node.children || []).forEach(visit);
    (node.elseChildren || []).forEach(visit);
    (node.branches || []).forEach((branch: any) => (branch?.children || []).forEach(visit));
  };
  visit(scenario.flow);
  return steps;
}

function firstAssetID(step: RealBusinessScenarioStep | undefined, kind: "control_scenario" | "business_scenario"): string {
  if (!step) return "";
  if (kind === "control_scenario") {
    return String(step.config.controlScenarioId || (step.assetRef?.kind === kind ? step.assetRef.id : ""));
  }
  return String(step.config.businessScenarioIds?.[0] || (step.assetRef?.kind === kind ? step.assetRef.id : ""));
}

export function defaultRealBusinessJourney(): RealBusinessJourneyConfig {
  return {
    schemaVersion: REAL_BUSINESS_JOURNEY_SCHEMA_VERSION,
    controlScenarioId: "",
    client: { enabled: true, readyTimeoutSec: 30 },
    business: { enabled: false, scenarioId: "", mode: "once", intervalSec: 30 },
    onlineMaintenance: {
      refreshTokenEnabled: false,
      refreshTokenIntervalSec: 300,
      appListEnabled: false,
      appListIntervalSec: 60
    },
    logoutEnabled: true
  };
}

export function deriveRealBusinessJourney(scenario: RealBusinessScenario): RealBusinessJourneyConfig {
  const steps = legacySteps(scenario);
  const login = steps.find((step) => step.action === "login" || step.action === "access_policy");
  const ready = steps.find((step) => step.action === "wait_ready");
  const business = steps.find((step) => step.action === "business_access");
  const refresh = steps.find((step) => step.action === "refresh_token");
  const appList = steps.find((step) => step.action === "app_list");
  const client = steps.some((step) => step.action === "create_client" || step.action === "wait_ready");
  const businessMode: RealBusinessBusinessMode = business?.runMode === "continuous"
    ? "continuous"
    : business?.runMode === "interval"
      ? "interval"
      : "once";
  const refreshInterval = Number(refresh?.schedule?.intervalSec || refresh?.config.intervalSec || 300);
  const appListInterval = Number(appList?.schedule?.intervalSec || appList?.config.intervalSec || 60);
  return {
    ...defaultRealBusinessJourney(),
    controlScenarioId: firstAssetID(login, "control_scenario"),
    client: {
      enabled: steps.length === 0 ? true : client,
      readyTimeoutSec: Math.max(1, Number(ready?.schedule?.waitTimeoutSec || ready?.config.waitSec || 30))
    },
    business: {
      enabled: Boolean(business),
      scenarioId: firstAssetID(business, "business_scenario"),
      mode: businessMode,
      intervalSec: Math.max(1, Number(business?.schedule?.intervalSec || business?.config.intervalSec || 30))
    },
    onlineMaintenance: {
      refreshTokenEnabled: Boolean(refresh),
      refreshTokenIntervalSec: Math.max(1, refreshInterval),
      appListEnabled: Boolean(appList),
      appListIntervalSec: Math.max(1, appListInterval)
    },
    logoutEnabled: Boolean(steps.find((step) => step.action === "logout"))
  };
}

export function normalizeRealBusinessJourney(raw: unknown, fallback: RealBusinessJourneyConfig = defaultRealBusinessJourney()): RealBusinessJourneyConfig {
  const source = isObject(raw) ? raw : {};
  const client = isObject(source.client) ? source.client : {};
  const business = isObject(source.business) ? source.business : {};
  const maintenance = isObject(source.onlineMaintenance) ? source.onlineMaintenance : {};
  const mode: RealBusinessBusinessMode = ["once", "continuous", "interval"].includes(String(business.mode))
    ? business.mode as RealBusinessBusinessMode
    : fallback.business.mode;
  return {
    schemaVersion: REAL_BUSINESS_JOURNEY_SCHEMA_VERSION,
    controlScenarioId: String(source.controlScenarioId ?? fallback.controlScenarioId ?? ""),
    client: {
      enabled: client.enabled !== undefined ? Boolean(client.enabled) : fallback.client.enabled,
      readyTimeoutSec: Math.max(1, Number(client.readyTimeoutSec ?? fallback.client.readyTimeoutSec ?? 30))
    },
    business: {
      enabled: business.enabled !== undefined ? Boolean(business.enabled) : fallback.business.enabled,
      scenarioId: String(business.scenarioId ?? fallback.business.scenarioId ?? ""),
      mode,
      intervalSec: Math.max(1, Number(business.intervalSec ?? fallback.business.intervalSec ?? 30))
    },
    onlineMaintenance: {
      refreshTokenEnabled: maintenance.refreshTokenEnabled !== undefined ? Boolean(maintenance.refreshTokenEnabled) : fallback.onlineMaintenance.refreshTokenEnabled,
      refreshTokenIntervalSec: Math.max(1, Number(maintenance.refreshTokenIntervalSec ?? fallback.onlineMaintenance.refreshTokenIntervalSec ?? 300)),
      appListEnabled: maintenance.appListEnabled !== undefined ? Boolean(maintenance.appListEnabled) : fallback.onlineMaintenance.appListEnabled,
      appListIntervalSec: Math.max(1, Number(maintenance.appListIntervalSec ?? fallback.onlineMaintenance.appListIntervalSec ?? 60))
    },
    logoutEnabled: source.logoutEnabled !== undefined ? Boolean(source.logoutEnabled) : fallback.logoutEnabled
  };
}

export function realBusinessJourneyFor(scenario: RealBusinessScenario): RealBusinessJourneyConfig {
  return normalizeRealBusinessJourney(scenario.journey, deriveRealBusinessJourney(scenario));
}

function buildStep(
  scenarioID: string,
  id: string,
  type: RealBusinessScenarioStep["type"],
  action: RealBusinessScenarioStep["action"],
  patch: Partial<RealBusinessScenarioStep> = {}
): RealBusinessScenarioStep {
  return {
    id: `${scenarioID}-journey-${id}`,
    type,
    action,
    name: ACTION_NAMES[action],
    enabled: true,
    phase: action === "business_access" ? "business" : action === "refresh_token" || action === "app_list" ? "online" : action === "logout" ? "cleanup" : "init",
    runMode: action === "business_access" ? "once" : action === "refresh_token" || action === "app_list" ? "interval" : action === "logout" ? "on_exit" : action === "wait_ready" ? "wait_until" : "once",
    schedule: action === "wait_ready" ? { waitTimeoutSec: 30 } : {},
    inputVars: DEFAULT_INPUTS[action],
    outputVars: DEFAULT_OUTPUTS[action],
    failurePolicy: action === "login" || action === "create_client" || action === "wait_ready" ? "stop_user" : "mark_failed_continue",
    retryPolicy: { maxRetries: action === "create_client" ? 1 : 0, backoff: "fixed", intervalSec: action === "create_client" ? 2 : 1 },
    config: {},
    ...patch
  };
}

export function compileRealBusinessJourneySteps(scenario: RealBusinessScenario, config = realBusinessJourneyFor(scenario)): RealBusinessScenarioStep[] {
  const steps: RealBusinessScenarioStep[] = [];
  if (config.controlScenarioId) {
    steps.push(buildStep(scenario.id, "control", "control", "login", {
      assetRef: { kind: "control_scenario", id: config.controlScenarioId, name: "控制层场景" },
      config: { controlRefKind: "scenario", controlScenarioId: config.controlScenarioId }
    }));
  }
  if (config.client.enabled) {
    steps.push(buildStep(scenario.id, "client", "client", "create_client", {
      assetRef: { kind: "client_action", id: "create_namespace_client", name: "创建 namespace 客户端" },
      config: { clientActionId: "create_namespace_client" }
    }));
    steps.push(buildStep(scenario.id, "ready", "client", "wait_ready", {
      schedule: { waitTimeoutSec: config.client.readyTimeoutSec },
      config: { waitSec: config.client.readyTimeoutSec }
    }));
  }
  if (config.business.enabled && config.business.scenarioId) {
    steps.push(buildStep(scenario.id, "business", "business", "business_access", {
      runMode: config.business.mode,
      schedule: config.business.mode === "interval" ? { intervalSec: config.business.intervalSec, stopWhen: "journey_end" } : { stopWhen: "journey_end" },
      assetRef: { kind: "business_scenario", id: config.business.scenarioId, name: "业务场景" },
      config: { businessRefKind: "scenario", businessScenarioIds: [config.business.scenarioId] }
    }));
  }
  if (config.onlineMaintenance.refreshTokenEnabled) {
    steps.push(buildStep(scenario.id, "refresh-token", "control", "refresh_token", {
      name: "Token 刷新（在线维护）",
      schedule: { intervalSec: config.onlineMaintenance.refreshTokenIntervalSec, stopWhen: "journey_end" },
      assetRef: { kind: "control_scenario", id: "online_refresh_token", name: "Token 刷新" },
      config: { controlRefKind: "scenario", controlScenarioId: "online_refresh_token", intervalSec: config.onlineMaintenance.refreshTokenIntervalSec }
    }));
  }
  if (config.onlineMaintenance.appListEnabled) {
    steps.push(buildStep(scenario.id, "app-list", "control", "app_list", {
      name: "应用列表刷新（在线维护）",
      schedule: { intervalSec: config.onlineMaintenance.appListIntervalSec, stopWhen: "journey_end" },
      assetRef: { kind: "control_scenario", id: "login_app_list", name: "应用列表刷新" },
      config: { controlRefKind: "scenario", controlScenarioId: "login_app_list", intervalSec: config.onlineMaintenance.appListIntervalSec }
    }));
  }
  if (config.logoutEnabled) {
    steps.push(buildStep(scenario.id, "logout", "cleanup", "logout", {
      name: "退出登录（结束处理）",
      assetRef: { kind: "control_scenario", id: "logout", name: "退出登录" },
      config: { controlRefKind: "scenario", controlScenarioId: "logout" },
      failurePolicy: "continue"
    }));
  }
  return steps;
}

export function journeyModeFor(config: RealBusinessJourneyConfig): RealBusinessScenario["mode"] {
  return config.business.mode === "once" && !config.onlineMaintenance.refreshTokenEnabled && !config.onlineMaintenance.appListEnabled
    ? "transactional"
    : "long_lived";
}
