// @ts-nocheck
import { message } from "antd";
import type { AppModel, BusinessInterface, BusinessScenarioStep } from "./types";
import { agentLoadPlan } from "./appShellDataHelpers";
import { defaultUnifiedLoadPlan, type ScenarioAssignment } from "./loadModel";
import { isTerminalJobStatus } from "./runJob";

type RemoteStartResponse = { job_id: string; command?: string };
type RemoteStatusResponse = { status: string; summary?: any; logs?: string; error?: string; command?: string };
type BusinessScenario = AppModel["business"]["scenarios"][number];
type BusinessScenarioConfigData = Record<string, any> & {
  businessScenarioOrder: string[];
  businessSelectedScenarioIds: string[];
  orderedBusinessScenarios: BusinessScenario[];
  selectedBusinessScenarios: BusinessScenario[];
  wireGuardBusinessScenarioIds: string[];
  wireGuardBusinessScenarios: BusinessScenario[];
};

export function useBusinessScenarioConfig(context: Record<string, any>): BusinessScenarioConfigData {
  const { model, patchModel, editingBusinessInterface, setEditingBusinessInterface, setBusinessInterfaceModalOpen, businessDebugLoading, setBusinessDebugLoading, setBusinessDebugResult, executionJobsRef, executionJobs, ensureManagedLocalAgent, proxyAgent } = context;


  const businessScenarioOrder = model.business.scenarioOrder?.length ? model.business.scenarioOrder : model.business.scenarios.map((item) => item.id);
  const businessSelectedScenarioIds = model.business.selectedScenarioIds?.length ? model.business.selectedScenarioIds : model.business.scenarios.map((item) => item.id);
  const orderedBusinessScenarios = businessScenarioOrder
    .map((id) => model.business.scenarios.find((item) => item.id === id))
    .filter((item): item is typeof model.business.scenarios[number] => Boolean(item))
    .concat(model.business.scenarios.filter((item) => !businessScenarioOrder.includes(item.id)));
  const selectedBusinessScenarios = orderedBusinessScenarios.filter((item) => businessSelectedScenarioIds.includes(item.id));
  const wireGuardBusinessScenarioIds = model.wireguardClientSim.businessScenarioIds || [];
  const wireGuardBusinessScenarios = orderedBusinessScenarios.filter((item) => wireGuardBusinessScenarioIds.includes(item.id));

  const createBusinessScenarioContent = (scenarios = model.business.scenarios) => JSON.stringify({
    interfaces: model.business.interfaces,
    scenarios
  }, null, 2);

  const patchBusinessRunScenarioSelection = (selectedScenarioIds: string[], scenarioOrder = businessScenarioOrder) => {
    patchModel({
      ...model,
      business: {
        ...model.business,
        selectedScenarioIds,
        scenarioOrder
      }
    });
  };

  const findBusinessScenarioForInterface = (interfaceId: string) => (
    model.business.scenarios.find((scenario) => !scenario.disabled && (scenario.steps || []).some((step) => step.enabled !== false && step.interface_id === interfaceId))
    || model.business.scenarios.find((scenario) => !scenario.disabled)
  );

  const createBusinessDebugScenarioContent = (iface: BusinessInterface) => {
    const scenario = findBusinessScenarioForInterface(iface.id);
    const steps = scenario?.steps || [{ interface_id: iface.id, enabled: true }];
    const targetIndex = steps.findIndex((step) => step.interface_id === iface.id);
    const debugSteps = (targetIndex >= 0 ? steps.slice(0, targetIndex + 1) : [{ interface_id: iface.id, enabled: true }])
      .filter((step) => step.enabled !== false);
    const interfaceIds = new Set(debugSteps.map((step) => step.interface_id));
    return JSON.stringify({
      interfaces: model.business.interfaces.filter((item) => interfaceIds.has(item.id)),
      scenarios: [{
        id: scenario?.id || "business-debug-scenario",
        name: scenario?.name || "业务接口单次调试",
        mode: "sequence",
        weight: 1,
        think_ms: 0,
        steps: debugSteps
      }]
    }, null, 2);
  };

  const patchBusinessInterface = (id: string, patch: Partial<BusinessInterface>) => {
    patchModel({
      ...model,
      business: {
        ...model.business,
        interfaces: model.business.interfaces.map((item) => item.id === id ? { ...item, ...patch } : item)
      }
    });
  };

  const addBusinessInterface = () => {
    const id = `business-api-${Date.now()}`;
    patchModel({
      ...model,
      business: {
        ...model.business,
        interfaces: [
          ...model.business.interfaces,
          {
            id,
            name: "新业务接口",
            kind: "http",
            method: "GET",
            url: "https://10.0.0.10/",
            headers: {},
            cookies: {},
            body: "",
            timeoutSec: model.business.timeoutSec,
            validation: { status_codes: [200] },
            extractors: [],
            upload: {},
            download: { save_body: false }
          }
        ]
      }
    });
  };

  const openBusinessInterfaceEditor = (item: BusinessInterface) => {
    setEditingBusinessInterface({
      ...item,
      headers: item.headers || {},
      cookies: item.cookies || {},
      validation: item.validation || { status_codes: [200] },
      extractors: item.extractors || [],
      upload: item.upload || {},
      download: item.download || {}
    });
    setBusinessInterfaceModalOpen(true);
  };

  const saveBusinessInterfaceEditor = () => {
    if (!editingBusinessInterface) return;
    patchBusinessInterface(editingBusinessInterface.id, editingBusinessInterface);
    setBusinessInterfaceModalOpen(false);
    setEditingBusinessInterface(null);
  };

  const updateBusinessExtractor = (index: number, patch: Partial<{ name: string; from: "json" | "header" | "body"; path: string }>) => {
    if (!editingBusinessInterface) return;
    const extractors = editingBusinessInterface.extractors || [];
    setEditingBusinessInterface({
      ...editingBusinessInterface,
      extractors: extractors.map((item, i) => i === index ? { ...item, ...patch } : item)
    });
  };

  const addBusinessExtractor = () => {
    if (!editingBusinessInterface) return;
    setEditingBusinessInterface({
      ...editingBusinessInterface,
      extractors: [...(editingBusinessInterface.extractors || []), { name: "", from: "json", path: "$.data" }]
    });
  };

  const removeBusinessInterface = (id: string) => {
    patchModel({
      ...model,
      business: {
        ...model.business,
        interfaces: model.business.interfaces.filter((item) => item.id !== id),
        scenarios: model.business.scenarios.map((scenario) => ({
          ...scenario,
          steps: scenario.steps.filter((step) => step.interface_id !== id)
        }))
      }
    });
  };

  const patchBusinessScenario = (id: string, patch: Partial<typeof model.business.scenarios[number]>) => {
    patchModel({
      ...model,
      business: {
        ...model.business,
        scenarios: model.business.scenarios.map((item) => item.id === id ? { ...item, ...patch } : item)
      }
    });
  };

  const normalizeBusinessStepWeights = (steps: BusinessScenarioStep[]) => {
    const enabledSteps = steps.filter((step) => step.enabled !== false);
    const count = enabledSteps.length;
    if (!count) return steps;
    let remaining = 100;
    return steps.map((step, index) => {
      if (step.enabled === false) return step;
      const enabledIndex = enabledSteps.findIndex((item) => item.interface_id === step.interface_id);
      const weight = enabledIndex === count - 1 ? remaining : Math.floor(100 / count);
      remaining -= weight;
      return { ...step, weight };
    });
  };

  const updateBusinessScenarioInterfaces = (scenarioId: string, interfaceIds: string[]) => {
    const scenario = model.business.scenarios.find((item) => item.id === scenarioId);
    const previous = new Map((scenario?.steps || []).map((step) => [step.interface_id, step]));
    const nextSteps = interfaceIds.map((id) => ({
      ...previous.get(id),
      interface_id: id,
      enabled: previous.get(id)?.enabled ?? true
    }));
    patchBusinessScenario(scenarioId, {
      steps: scenario?.mode === "weighted_random" ? normalizeBusinessStepWeights(nextSteps) : nextSteps,
      // The simple interface-order editor is a legacy/flat mode. Once the
      // user edits it, remove the advanced tree so execution and variable
      // flow cannot keep reading a stale flow over the new steps.
      flow: undefined
    });
  };

  const updateBusinessScenarioMode = (scenarioId: string, mode: "sequence" | "weighted_random") => {
    const scenario = model.business.scenarios.find((item) => item.id === scenarioId);
    patchBusinessScenario(scenarioId, {
      mode,
      steps: mode === "weighted_random" ? normalizeBusinessStepWeights(scenario?.steps || []) : scenario?.steps || []
    });
  };

  const updateBusinessScenarioStepWeight = (scenarioId: string, interfaceId: string, weight: number) => {
    const scenario = model.business.scenarios.find((item) => item.id === scenarioId);
    if (!scenario) return;
    patchBusinessScenario(scenarioId, {
      steps: (scenario.steps || []).map((step) => step.interface_id === interfaceId ? { ...step, weight } : step)
    });
  };

  const businessStepWeightTotal = (steps: BusinessScenarioStep[]) => steps
    .filter((step) => step.enabled !== false)
    .reduce((sum, step) => sum + Number(step.weight || 0), 0);

  const addBusinessScenario = () => {
    const firstInterface = model.business.interfaces[0]?.id || "";
    const id = `business-scenario-${Date.now()}`;
    patchModel({
      ...model,
      business: {
        ...model.business,
        selectedScenarioIds: [...businessSelectedScenarioIds, id],
        scenarioOrder: [...businessScenarioOrder, id],
        scenarios: [
          ...model.business.scenarios,
          {
            id,
            name: "新业务场景",
            mode: "sequence",
            weight: 100,
            think_ms: 0,
            steps: firstInterface ? [{ interface_id: firstInterface, enabled: true }] : []
          }
        ]
      }
    });
  };

  const removeBusinessScenario = (id: string) => {
    patchModel({
      ...model,
      business: {
        ...model.business,
        selectedScenarioIds: businessSelectedScenarioIds.filter((item) => item !== id),
        scenarioOrder: businessScenarioOrder.filter((item) => item !== id),
        scenarios: model.business.scenarios.filter((item) => item.id !== id)
      }
    });
  };

  const readBusinessContext = async (file?: File) => {
    if (!file) return;
    const text = await file.text();
    patchModel({
      ...model,
      business: {
        ...model.business,
        contextContent: text,
        contextPath: file.name
      }
    });
    message.success(`已加载业务上下文文件: ${file.name}`);
  };

  const latestControlContextPath = () => {
    const jobs = executionJobsRef.current.length ? executionJobsRef.current : executionJobs;
    const first = jobs.find((job) => job.outputDir);
    if (first?.outputDir) {
      const sep = first.outputDir.includes("\\") ? "\\" : "/";
      return `${first.outputDir.replace(/[\\/]+$/, "")}${sep}user_contexts.jsonl`;
    }
    return model.business.contextPath || "user_contexts.jsonl";
  };

  const createBusinessPayload = (concurrency: number, overrides: Partial<{ durationSec: number; rps: number; contextPath: string; contextContent: string; scenarioIds: string[]; scenarioAssignments: ScenarioAssignment[]; loadPlan: unknown }> = {}) => {
    const contextContent = overrides.contextContent ?? model.business.contextContent ?? "";
    const phaseScenarios = overrides.scenarioIds?.length
      ? model.business.scenarios.filter((scenario) => overrides.scenarioIds?.includes(scenario.id))
      : selectedBusinessScenarios;
    const weights = new Map((overrides.scenarioAssignments || []).map((item) => [item.scenarioId, Math.max(1, Math.round(Number(item.weight) || 0))]));
    return ({
    duration: `${overrides.durationSec ?? model.business.durationSec}s`,
    concurrency,
    rps: overrides.rps ?? model.business.rps,
    timeout: `${model.business.timeoutSec}s`,
    insecure_tls: model.business.insecureTLS,
    keep_alive: model.business.keepAlive,
    failure_sample_limit: model.business.failureSampleLimit,
    wireguard_interface: model.business.wireguardInterface,
    pull_interval_sec: Math.max(1, model.run.remotePullSec),
    scenario_content: createBusinessScenarioContent(phaseScenarios.map((scenario) => ({ ...scenario, weight: weights.get(scenario.id) || scenario.weight }))),
    scenario_name: "business-scenario.generated.json",
    context_content: contextContent,
     context_name: "user_contexts.jsonl",
     context_path: contextContent ? "" : (overrides.contextPath || latestControlContextPath()),
      load_plan: agentLoadPlan(overrides.loadPlan ?? model.business.loadPlan, defaultUnifiedLoadPlan(model.business.concurrency, model.business.durationSec))
  });
  };

  const debugBusinessInterface = async (iface: BusinessInterface) => {
    if (businessDebugLoading) return;
    if (!model.business.interfaces.length || !model.business.scenarios.length) {
      message.error("请先配置业务接口和业务场景");
      return;
    }
    if (!selectedBusinessScenarios.length) {
      message.error("请先在业务场景编排中创建至少一个业务场景");
      return;
    }
    if (!model.business.contextContent && !latestControlContextPath()) {
      message.error("请先运行控制层生成 user_contexts.jsonl，或上传业务上下文文件");
      return;
    }
    const scenario = findBusinessScenarioForInterface(iface.id);
    if (!scenario) {
      message.error("当前接口未加入任何业务场景，无法自动执行上游依赖");
      return;
    }
    setBusinessDebugLoading(true);
    try {
      const local = await ensureManagedLocalAgent();
      const localBaseUrl = local.base_url || "http://127.0.0.1:18080";
      const payload = {
        duration: "1s",
        concurrency: 1,
        rps: 0,
        timeout: `${model.business.timeoutSec || 10}s`,
        insecure_tls: model.business.insecureTLS,
        keep_alive: model.business.keepAlive,
        failure_sample_limit: 10,
        wireguard_interface: model.business.wireguardInterface,
        pull_interval_sec: 1,
        scenario_content: createBusinessDebugScenarioContent(iface),
        scenario_name: "business-debug-scenario.generated.json",
        context_content: model.business.contextContent || "",
        context_name: "user_contexts.jsonl",
        context_path: model.business.contextContent ? "" : latestControlContextPath(),
        debug_interface_id: iface.id,
        debug_scenario_id: scenario.id
      };
      const started = await proxyAgent(localBaseUrl, "/api/business/start", "POST", payload) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回业务调试任务ID");
      let status: RemoteStatusResponse | null = null;
      for (let i = 0; i < 30; i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, i === 0 ? 300 : 800));
        status = await proxyAgent(localBaseUrl, `/api/business/${started.job_id}/status?log_tail=200`) as RemoteStatusResponse;
        if (isTerminalJobStatus(status.status)) break;
      }
      if (!status) throw new Error("未获取到业务调试状态");
      setBusinessDebugResult({
        status: status.status === "failed" ? 500 : 200,
        data: status.summary || { error: status.error || "调试任务未返回 summary", job_id: started.job_id, command: status.command || started.command },
        logs: status.logs || "",
        time: new Date().toLocaleTimeString()
      });
      if (status.status === "failed") {
        message.error(`业务接口调试失败: ${status.error || "请查看调试页"}`);
      } else {
        message.success("业务接口调试完成");
      }
    } catch (error) {
      message.error(`业务接口调试失败: ${(error as Error).message}`);
      setBusinessDebugResult({
        status: 500,
        data: { error: (error as Error).message, interface: iface.name, interface_id: iface.id },
        logs: "",
        time: new Date().toLocaleTimeString()
      });
    } finally {
      setBusinessDebugLoading(false);
    }
  };

  return {
    businessScenarioOrder,
    businessSelectedScenarioIds,
    orderedBusinessScenarios,
    selectedBusinessScenarios,
    wireGuardBusinessScenarioIds,
    wireGuardBusinessScenarios,
    createBusinessScenarioContent,
    patchBusinessRunScenarioSelection,
    findBusinessScenarioForInterface,
    createBusinessDebugScenarioContent,
    patchBusinessInterface,
    addBusinessInterface,
    openBusinessInterfaceEditor,
    saveBusinessInterfaceEditor,
    updateBusinessExtractor,
    addBusinessExtractor,
    removeBusinessInterface,
    patchBusinessScenario,
    normalizeBusinessStepWeights,
    updateBusinessScenarioInterfaces,
    updateBusinessScenarioMode,
    updateBusinessScenarioStepWeight,
    businessStepWeightTotal,
    addBusinessScenario,
    removeBusinessScenario,
    readBusinessContext,
    latestControlContextPath,
    createBusinessPayload,
    debugBusinessInterface
  };
}
