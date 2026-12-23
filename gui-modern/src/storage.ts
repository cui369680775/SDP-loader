import { DEFAULT_MODEL, JMX_DEFAULT_TEMPLATES } from "./defaults_jmx";
import type { AppModel } from "./types";
import { normalizeLoadModel, normalizeUnifiedLoadPlan } from "./loadModel";
import { migrateLegacyWorkloadPlan, validateWorkloadPlan } from "./workloadPlan";
import { deriveRealBusinessJourney, normalizeRealBusinessJourney } from "./realBusinessJourney";
import { queueWebModelSave } from "./webModel";
import { resolveManagerBase } from "./webMode";

const KEY = "quic-loader-modern-model-v1";
export const MODEL_STORAGE_KEY = KEY;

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
  const source = scenarios?.length ? [...scenarios] : [...DEFAULT_MODEL.realBusiness.scenarios];
  for (const required of DEFAULT_MODEL.realBusiness.scenarios) {
    if (!["real-online-idle", "real-online-business", "real-login-logout-cycle"].includes(required.id)) continue;
    if (!source.some((scenario) => scenario?.id === required.id)) {
      source.push(JSON.parse(JSON.stringify(required)));
    }
  }
  return source.map((scenario: any) => {
    const steps = (scenario.steps || []).map((step: any, index: number) => {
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
    });
    const flow = normalizeRealBusinessFlow(scenario.flow);
    const legacyScenario = { ...scenario, steps, flow };
    return {
      ...legacyScenario,
      ...(scenario.journey ? { journey: normalizeRealBusinessJourney(scenario.journey, deriveRealBusinessJourney(legacyScenario)) } : {})
    };
  });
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

// 旧配置里 iperf 吞吐与 Mock 新建连接共用 5201，两类验收指标会互相抢端口。
// 后续还出现过 10020/10021（iperf/mock 相邻）和 10022/10027 这两代历史口径，
// 其中 10022 恰好等于现行 Mock 端口，会让页面上 iperf 与 Mock 直接撞车。
// 这里把「已知历史口径且未落在现行契约上」的组合一次性迁移到 10021/10022；
// 用户自选的其它端口（如 5301）保持原样，不会被反复改写。
export const CONTRACT_IPERF_PORT = 10021;
export const CONTRACT_MOCK_PORT = 10022;
// 只迁移「成对出现」的历史口径，避免覆盖用户手工保存的端口组合。
// 5201 单独出现时按旧规则处理（mock 未配置才拆分），5201+5201 视为用户有意保留。
const LEGACY_PAIRS: Array<[number, number]> = [
  [10022, 10027],
  [10020, 10021],
  [10022, 10021]
];
const LEGACY_IPERF_PORTS = new Set([5201, 10020, 10021, 10022]);

function normalizeContractPorts(
  tunnel: Record<string, any> | undefined,
  business: Record<string, any> | undefined
): { iperfPort: number; mockPort: number; migrated: boolean } {
  const tunnelPort = Number(tunnel?.port) || 0;
  const rawMock = business?.mockServerPort;
  const mockConfigured = rawMock != null && Number(rawMock) > 0;
  const mockPort = Number(rawMock) || 0;

  if (tunnelPort === CONTRACT_IPERF_PORT && mockPort === CONTRACT_MOCK_PORT) {
    return { iperfPort: CONTRACT_IPERF_PORT, mockPort: CONTRACT_MOCK_PORT, migrated: false };
  }

  const pairIsLegacy = LEGACY_PAIRS.some(([a, b]) => tunnelPort === a && mockPort === b);
  const tunnelIsLegacy = tunnelPort === 0 || LEGACY_IPERF_PORTS.has(tunnelPort);

  if (pairIsLegacy || (tunnelIsLegacy && !mockConfigured)) {
    return { iperfPort: CONTRACT_IPERF_PORT, mockPort: CONTRACT_MOCK_PORT, migrated: true };
  }

  return {
    iperfPort: tunnelPort > 0 ? tunnelPort : CONTRACT_IPERF_PORT,
    mockPort: mockPort > 0 ? mockPort : CONTRACT_MOCK_PORT,
    migrated: false
  };
}

function migrateLegacySharedPort(tunnel: Record<string, any> | undefined, business: Record<string, any> | undefined): number {
  return normalizeContractPorts(tunnel, business).iperfPort;
}

function migrateLegacyMockPort(business: Record<string, any> | undefined, tunnel: Record<string, any> | undefined): number {
  return normalizeContractPorts(tunnel, business).mockPort;
}

function migrateLegacySeedPorts(seed: Record<string, any> | undefined): { iperfAppPort: number; mockAppPort: number } {
  const iperf = Number(seed?.iperfAppPort) || 0;
  const mock = Number(seed?.mockAppPort) || 0;
  const atContract = iperf === CONTRACT_IPERF_PORT && mock === CONTRACT_MOCK_PORT;
  if (atContract) return { iperfAppPort: iperf, mockAppPort: mock };
  const legacyPair = (iperf === 0 || iperf === 10020 || iperf === 5201) && (mock === 0 || mock === 10021 || mock === 5201);
  if (legacyPair) return { iperfAppPort: CONTRACT_IPERF_PORT, mockAppPort: CONTRACT_MOCK_PORT };
  return {
    iperfAppPort: iperf > 0 ? iperf : CONTRACT_IPERF_PORT,
    mockAppPort: mock > 0 ? mock : CONTRACT_MOCK_PORT
  };
}

export function loadModel(): AppModel {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      const base = { ...DEFAULT_MODEL, templates: mergeDefaultTemplateExtractors(DEFAULT_MODEL.templates) };
      const migrated = migrateLegacyWorkloadPlan(base);
      return { ...base, workloadPlan: migrated.plan, workloadMigrationWarnings: migrated.warnings };
    }
    const parsed = JSON.parse(raw) as AppModel;
    const hasPendingLegacyMigration = Boolean(parsed.workloadMigrationWarnings?.length) || parsed.workloadPlan?.id === "migrated-legacy-workload";
    const migratedWorkload = parsed.workloadPlan && !hasPendingLegacyMigration
      ? { plan: validateWorkloadPlan(parsed.workloadPlan), warnings: [] }
      : migrateLegacyWorkloadPlan(parsed);
    const normalizedSeedData = { ...DEFAULT_MODEL.seedData, ...(parsed.seedData || {}) };
    Object.assign(normalizedSeedData, migrateLegacySeedPorts(parsed.seedData));
    if ((normalizedSeedData as any).authMode === "cookie") {
      normalizedSeedData.authMode = "token";
    }
    const run = {
      ...DEFAULT_MODEL.run,
      ...(parsed.run || {}),
      // Web 模式下 Manager 就是页面源站：把历史配置里的回环地址换成源站，
      // 输入框显示与实际请求保持一致。
      remoteUrl: resolveManagerBase((parsed.run?.remoteUrl || DEFAULT_MODEL.run.remoteUrl).replace(":18080", ":60443")),
      selectedAgentIds: parsed.run?.selectedAgentIds || [],
      agentWeights: parsed.run?.agentWeights || {},
      agentTokens: parsed.run?.agentTokens || {}
    };
    run.loadProfile = normalizeLoadModel(run.loadProfile);
    run.loadPlan = normalizeUnifiedLoadPlan((parsed.run as any)?.loadPlan || parsed.run, (DEFAULT_MODEL.run as any).loadPlan);
    run.csvPath = normalizeCsvPath(run.csvPath);
    const environment = { ...DEFAULT_MODEL.environment, ...(parsed.environment || {}) };
    environment.csvPath = normalizeCsvPath(environment.csvPath);
    const environmentCollection = normalizeEnvironmentCollection((parsed as any).environments, environment, (parsed as any).activeEnvironmentId);
    const monitoring = { ...DEFAULT_MODEL.monitoring, ...(parsed.monitoring || {}), prometheusBearerToken: "" };
    // 历史上「协调 Agent 可达地址」手输字段存在过，但当前界面已经改成
    // 节点表里每个被测服务节点各自选择 Categraf 采集端。旧的、被持久化
    // 的 categrafReceiverUrl（如默认指向某个遗留主机）没有任何 UI 入口
    // 能清空，会让 BaseController 里校验直接拦截。加载时直接作废它，
    // 让系统从协调 Agent 自动推导回传地址。
    monitoring.categrafReceiverUrl = "";
    monitoring.nodes = Array.isArray((parsed.monitoring || {}).nodes)
      ? (parsed.monitoring || {}).nodes.map((node: any) => ({ ...node, prometheus_bearer_token: "" }))
      : [];
    monitoring.selectedNodeIds = Array.isArray((parsed.monitoring || {}).selectedNodeIds)
      ? (parsed.monitoring || {}).selectedNodeIds
      : (Array.isArray((parsed.monitoring || {}).nodes) ? (parsed.monitoring || {}).nodes.map((node: any) => String(node?.node_id || "")).filter(Boolean) : []);
    const persistedClientSim = (parsed.wireguardClientSim || {}) as any;
    const clientBusinessRunMode = persistedClientSim.businessRunMode
      || (persistedClientSim.businessExecutionMode === "continuous" ? "load" : DEFAULT_MODEL.wireguardClientSim.businessRunMode);
    return {
      ...DEFAULT_MODEL,
      ...parsed,
      seedData: normalizedSeedData,
      templates: mergeDefaultTemplateExtractors(parsed.templates),
      environment,
      environments: environmentCollection.environments,
      activeEnvironmentId: environmentCollection.activeEnvironmentId,
      monitoring,
      specification: { ...DEFAULT_MODEL.specification, ...(parsed.specification || {}) },
      workloadPlan: migratedWorkload.plan,
      workloadMigrationWarnings: migratedWorkload.warnings,
      run,
      tunnel: { ...DEFAULT_MODEL.tunnel, ...(parsed.tunnel || {}), port: migrateLegacySharedPort(parsed.tunnel, parsed.business) },
      business: { ...DEFAULT_MODEL.business, ...(parsed.business || {}), mockServerPort: migrateLegacyMockPort(parsed.business, parsed.tunnel), loadProfile: normalizeLoadModel((parsed.business as any)?.loadProfile), loadPlan: normalizeUnifiedLoadPlan((parsed.business as any)?.loadPlan || parsed.business, (DEFAULT_MODEL.business as any).loadPlan) },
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
        ...persistedClientSim,
		businessRunMode: clientBusinessRunMode,
		clientBusiness: (parsed.wireguardClientSim as any)?.clientBusiness || {
			...parsed.business,
			interfaces: [...(parsed.business?.interfaces || DEFAULT_MODEL.business.interfaces)],
			scenarios: [...(parsed.business?.scenarios || DEFAULT_MODEL.business.scenarios)],
			selectedScenarioIds: [...(parsed.business?.selectedScenarioIds || DEFAULT_MODEL.business.selectedScenarioIds || [])],
			scenarioOrder: [...(parsed.business?.scenarioOrder || DEFAULT_MODEL.business.scenarioOrder || [])]
		},
        unifiedLoadPlan: normalizeUnifiedLoadPlan(
          (parsed.wireguardClientSim as any)?.unifiedLoadPlan || parsed.wireguardClientSim,
          (DEFAULT_MODEL.wireguardClientSim as any).unifiedLoadPlan
        )
      }
    };
  } catch (error) {
    console.warn("无法读取已保存的测试配置，将使用默认配置", error);
    const base = { ...DEFAULT_MODEL, templates: mergeDefaultTemplateExtractors(DEFAULT_MODEL.templates) };
    const migrated = migrateLegacyWorkloadPlan(base);
    return { ...base, workloadPlan: migrated.plan, workloadMigrationWarnings: migrated.warnings };
  }
}

export function serializePersistedModel(model: AppModel): AppModel {
  const stripLegacyLoadFields = (value: Record<string, any>) => {
    const next = { ...value };
    ["warmupSec", "steadySec", "cooldownSec", "threeStagePhases", "stepStartConcurrency", "stepMaxConcurrency", "stepSize", "stepDurationSec", "executionLog", "logs", "summary", "result", "failureSamples", "contextContent"].forEach((key) => delete next[key]);
    return next;
  };
  const migratedWorkload = model.workloadPlan
    ? { plan: validateWorkloadPlan(model.workloadPlan), warnings: model.workloadMigrationWarnings || [] }
    : migrateLegacyWorkloadPlan(model);
  return {
    ...model,
    workloadPlan: migratedWorkload.plan,
    workloadMigrationWarnings: migratedWorkload.warnings,
    monitoring: { ...model.monitoring, prometheusBearerToken: "", nodes: model.monitoring.nodes.map((node) => ({ ...node, prometheus_bearer_token: "" })) },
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

function normalizeEnvironmentCollection(rawList: unknown, activeEnvironment: AppModel["environment"], rawActiveId: unknown) {
  const used = new Set<string>();
  const ensureID = (value: unknown, index: number) => {
    const base = String((value as string) || "").trim() || `env-${index + 1}`;
    let id = base;
    let suffix = 2;
    while (used.has(id)) { id = `${base}-${suffix}`; suffix += 1; }
    used.add(id);
    return id;
  };
  const list = Array.isArray(rawList) && rawList.length
    ? (rawList as any[]).map((item, index) => {
      const merged = { ...DEFAULT_MODEL.environment, ...(item || {}) };
      merged.csvPath = normalizeCsvPath(merged.csvPath);
      return { ...merged, id: ensureID(item?.id, index) };
    })
    : [{ ...activeEnvironment, id: ensureID((activeEnvironment as any).id, 0) }];
  const requested = String((rawActiveId as string) || "").trim();
  const activeId = list.some((item) => item.id === requested) ? requested : list[0].id;
  // model.environment 是执行配置实际使用的环境，也是运行期直接写入的那份；
  // 加载时让它覆盖生效环境对应的那条，保证运行期的改动不会丢。
  return {
    environments: list.map((item) => (item.id === activeId ? { ...activeEnvironment, id: item.id } : item)),
    activeEnvironmentId: activeId
  };
}

function compactPersistedModel(model: AppModel): AppModel {
  const persisted = serializePersistedModel(model);
  return {
    ...DEFAULT_MODEL,
    environment: persisted.environment,
    environments: persisted.environments,
    activeEnvironmentId: persisted.activeEnvironmentId,
    templates: persisted.templates,
    scenarios: persisted.scenarios,
    activeScenarioId: persisted.activeScenarioId,
    monitoring: persisted.monitoring,
    specification: persisted.specification,
    run: persisted.run,
    tunnel: persisted.tunnel,
    business: persisted.business,
    composite: persisted.composite,
    realBusiness: persisted.realBusiness,
    mixedScenario: persisted.mixedScenario,
    wireguardClientSim: persisted.wireguardClientSim,
    workloadPlan: persisted.workloadPlan,
    workloadMigrationWarnings: persisted.workloadMigrationWarnings
  };
}

export function saveModel(model: AppModel): void {
  const persisted = serializePersistedModel(model);
  let payload = JSON.stringify(persisted);
  try {
    localStorage.setItem(KEY, payload);
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "QuotaExceededError") {
      console.warn("测试配置持久化失败", error);
      queueWebModelSave(payload);
      return;
    }
    try {
      payload = JSON.stringify(compactPersistedModel(model));
      localStorage.setItem(KEY, payload);
    } catch (compactError) {
      console.warn("压缩后的测试配置仍无法持久化", compactError);
    }
  }
  // Web 模式下再镜像一份到 Manager 主机；桌面版这里是空操作。
  queueWebModelSave(payload);
}
