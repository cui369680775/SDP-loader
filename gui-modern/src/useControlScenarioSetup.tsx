// @ts-nocheck
import { message } from "antd";
import { parseJmxPreviewV2 } from "./jmx_import_v2";
import { normalizeImported, move } from "./appShellHelpers";
import { collectUpstreamVariables, inferBindingsForTemplate } from "./variablePlanner";

export function useControlScenarioSetup(context: Record<string, any>) {
  const { model, patchModel, preview, previewFileName, setPreview, setPreviewFileName, setRunOrder, setRunEnabled, newScenarioName, setNewScenarioName, newStepTemplateId, setNewStepTemplateId, activeScenario, csvInputRef, setCsvContent, setCsvName, setCsvSource, clearUploadedCsvCache } = context;

  const readJmx = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseJmxPreviewV2(text);
      setPreview(parsed);
      setPreviewFileName(file.name);
    } catch (e) {
      message.error(`JMX 解析失败: ${(e as Error).message}`);
    }
  };

  const applyImport = (replaceTemplates: boolean) => {
    if (!preview) return;
    const normalized = normalizeImported(preview, model.templates, replaceTemplates);
    const scenarioId = `scenario_${Date.now()}`;
    const scenarioName = `${previewFileName || "JMX"} 导入场景`;
    const nextScenario: ScenarioModel = { ...normalized.autoScenario, id: scenarioId, name: scenarioName };
    const nextTemplates = replaceTemplates ? normalized.templates : [...model.templates, ...normalized.templates];
    patchModel({ ...model, templates: nextTemplates, scenarios: [...model.scenarios, nextScenario], activeScenarioId: scenarioId });
    setRunOrder((prev) => [...prev, scenarioId]);
    setRunEnabled((prev) => ({ ...prev, [scenarioId]: true }));
    setPreview(null);
    message.success(`已导入 ${normalized.templates.length} 个接口，并创建场景`);
  };

  const createScenario = (fallbackName?: string) => {
    const name = newScenarioName.trim() || fallbackName?.trim() || `控制层场景${String(model.scenarios.length + 1).padStart(3, "0")}`;
    if (!name) {
      message.warning("请输入场景名称");
      return;
    }
    const id = `scenario_${Date.now()}`;
    const created: ScenarioModel = { id, name, steps: [] };
    patchModel({ ...model, scenarios: [...model.scenarios, created], activeScenarioId: id });
    setRunOrder((prev) => [...prev, id]);
    setRunEnabled((prev) => ({ ...prev, [id]: true }));
    setNewScenarioName("");
  };

  const createInterfaceTemplate = () => {
    const id = `api_${Date.now()}`;
    setEditingTemplate({
      id,
      name: "新接口",
      method: "POST",
      path: "/",
      headers: { "Content-Type": "application/json" },
      bodyTemplate: "{}",
      extractors: []
    });
    setDebugResult(null);
    setTemplateModalOpen(true);
  };

  const deleteScenario = () => {
    if (!activeScenario || model.scenarios.length <= 1) {
      message.warning("至少保留一个场景");
      return;
    }
    const remain = model.scenarios.filter((s) => s.id !== activeScenario.id);
    patchModel({ ...model, scenarios: remain, activeScenarioId: remain[0].id });
    setRunOrder((prev) => prev.filter((id) => id !== activeScenario.id));
    setRunEnabled((prev) => {
      const next = { ...prev };
      delete next[activeScenario.id];
      return next;
    });
  };

  const deleteScenarioById = (scenarioId: string) => {
    const scenario = model.scenarios.find((item) => item.id === scenarioId);
    if (!scenario || model.scenarios.length <= 1) {
      message.warning("至少保留一个场景");
      return;
    }
    const remain = model.scenarios.filter((item) => item.id !== scenarioId);
    patchModel({ ...model, scenarios: remain, activeScenarioId: remain[0].id });
    setRunOrder((prev) => prev.filter((id) => id !== scenarioId));
    setRunEnabled((prev) => {
      const next = { ...prev };
      delete next[scenarioId];
      return next;
    });
  };

  const updateControlScenarioInterfaces = (scenarioId: string, templateIds: string[]) => {
    const scenario = model.scenarios.find((item) => item.id === scenarioId);
    if (!scenario) return;
    const previous = new Map((scenario.steps || []).map((step) => [step.templateId, step]));
    const nextSteps = templateIds.map((templateId, index) => {
      const existing = previous.get(templateId);
      if (existing) return existing;
      return {
        templateId,
        alias: `${templateId}_${index + 1}`,
        dependsOn: [],
        variableBindings: []
      };
    });
    patchScenario({ ...scenario, steps: nextSteps, flow: undefined });
  };

  const addStepToScenario = () => {
    if (!activeScenario || !newStepTemplateId) {
      message.warning("请选择接口模板");
      return;
    }
    const tpl = model.templates.find((x) => x.id === newStepTemplateId);
    if (!tpl) return;
    const priorVars = collectUpstreamVariables(activeScenario, model.templates, activeScenario.steps.length);
    const inferredBindings = inferBindingsForTemplate(tpl, priorVars);
    const step: ScenarioStep = {
      templateId: tpl.id,
      alias: `${tpl.id}_${activeScenario.steps.length + 1}`,
      dependsOn: [...new Set(inferredBindings.map((item) => item.from.split(".")[0]).filter(Boolean))],
      variableBindings: inferredBindings
    };
    // 通过平面步骤表编辑时，步骤表重新成为权威来源，避免旧流程树遮住新接口。
    patchScenario({ ...activeScenario, steps: [...activeScenario.steps, step], flow: undefined });
  };

  const removeStep = (index: number) => {
    if (!activeScenario) return;
    patchScenario({ ...activeScenario, steps: activeScenario.steps.filter((_, i) => i !== index), flow: undefined });
  };

  const moveScenarioStep = (index: number, offset: number) => {
    if (!activeScenario) return;
    const target = index + offset;
    if (target < 0 || target >= activeScenario.steps.length) return;
    patchScenario({ ...activeScenario, steps: move(activeScenario.steps, index, target), flow: undefined });
  };

  const readCsvForRemote = async (file?: File) => {
    if (!file) return;
    const text = await file.text();
    const nextCsvPath = file.name === "users_base_info.csv" ? DEFAULT_USERS_CSV_PATH : file.name;
    setCsvContent(text);
    setCsvName(file.name);
    setCsvSource("uploaded");
    localStorage.setItem(CSV_CACHE_KEY, JSON.stringify({ name: file.name, content: text, updatedAt: Date.now(), source: "uploaded" }));
    patchModel({
      ...model,
      environment: { ...model.environment, csvPath: nextCsvPath },
      run: { ...model.run, csvPath: nextCsvPath }
    });
    if (csvInputRef.current) csvInputRef.current.value = "";
    message.success(`CSV 已加载: ${file.name}`);
  };

  const updateRunCsvPath = (csvPath: string) => {
    clearUploadedCsvCache(Boolean(csvPath));
    patchModel({ ...model, run: { ...model.run, csvPath } });
  };

  return {
    readJmx,
    applyImport,
    createScenario,
    createInterfaceTemplate,
    deleteScenario,
    deleteScenarioById,
    updateControlScenarioInterfaces,
    addStepToScenario,
    removeStep,
    moveScenarioStep,
    readCsvForRemote,
    updateRunCsvPath
  };
}
