// @ts-nocheck
import { useMemo } from "react";
import { Alert, Card, Modal, Space, Typography, message } from "antd";
import type { ScenarioStep } from "./types";
import { analyzeStepConfig, BUILTIN_VARIABLES, collectUpstreamVariables, inferBindingsForTemplate } from "./variablePlanner";
import { extractTemplateRefs } from "./scenarioBuilder";
import { explainBusinessError } from "./businessErrorHints";
import { fetchBundleInfo } from "./managerClient";
import { stringifyPretty } from "./debugLogParser";

export function useStepEditorController(context: Record<string, any>) {
  const { Text } = Typography;
  const { model, activeScenario, editingStepIndex, editingStepDraft, bindingSource, bindingTarget, csvVariableNames, resolveResultLinks, setEditingTemplate, setTemplateModalOpen, setDebugResult, setView, patchModel, openStepConfig, closeStepConfig, patchScenario, setEditingStepDraft, setBindingSource, setBindingTarget, agentToken, managerBase } = context;

  const showFailureContext = (label: string, errorMsg?: string) => {
    const resolved = resolveResultLinks(label);
    const template = resolved.template;
    const matches = resolved.scenarioMatches;
    const hints = explainBusinessError(errorMsg || "");
    Modal.info({
      title: `失败上下文 - ${label}`,
      width: 900,
      content: (
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Alert type="error" showIcon message={errorMsg || "暂无错误消息样例"} />
          {hints.length ? (
            <Card size="small" title="业务错误解释">
              <Space direction="vertical" style={{ width: "100%" }}>
                {hints.map((hint) => (
                  <Alert
                    key={hint.code}
                    type={hint.title.includes("未内置") ? "warning" : "info"}
                    showIcon
                    message={`${hint.code}：${hint.title}`}
                    description={hint.advice}
                  />
                ))}
              </Space>
            </Card>
          ) : null}
          <Text>接口模板: {template ? `${template.name} ${template.method} ${template.path}` : "未匹配"}</Text>
          <Text>关联场景: {matches.length ? matches.map((item) => `${item.scenario.name}/${item.step.alias}`).join("，") : "未匹配"}</Text>
          {template ? (
            <div>
              <Text strong>请求模板</Text>
              <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>{stringifyPretty(template.bodyTemplate)}</pre>
            </div>
          ) : null}
        </Space>
      )
    });
  };

  const copyInstallCommand = async () => {
    let command = "curl -fsSL http://<manager-ip>:18081/api/bundle/install.sh | sudo bash";
    try {
      const data = await fetchBundleInfo(managerBase);
      command = agentToken.trim()
        ? String(data?.secure_curl_command || command).replace("<token>", agentToken.trim())
        : String(data?.curl_command || command);
    } catch {
      // keep fallback template
    }
    await navigator.clipboard.writeText(command);
    message.success("Agent 安装/更新命令已复制");
  };

  const copyTunnelClientLog = async (logText: string) => {
    if (!logText) {
      message.warning("暂无可复制的 iperf3 client 原始日志");
      return;
    }
    await navigator.clipboard.writeText(logText);
    message.success("iperf3 client 原始日志已复制");
  };

  const upstreamStepOptions = useMemo(() => {
    if (!activeScenario || editingStepIndex <= 0) return [];
    return activeScenario.steps.slice(0, editingStepIndex).map((step) => ({
      label: step.alias,
      value: step.alias
    }));
  }, [activeScenario, editingStepIndex]);

  const upstreamVariableOptions = useMemo(() => {
    if (!activeScenario || editingStepIndex <= 0) return [] as Array<{ label: string; value: string; to: string }>;
    const items: Array<{ label: string; value: string; to: string }> = [];
    activeScenario.steps.slice(0, editingStepIndex).forEach((step) => {
      const tpl = model.templates.find((item) => item.id === step.templateId);
      (tpl?.extractors || []).forEach((extractor) => {
        const key = String(extractor.key || "").trim();
        if (!key) return;
        items.push({
          label: `${step.alias}.${key}`,
          value: `${step.alias}.${key}`,
          to: key
        });
      });
    });
    return items;
  }, [activeScenario, editingStepIndex, model.templates]);

  const getStepConfigAnalysis = (step: ScenarioStep, index: number) => {
    return analyzeStepConfig(activeScenario, model.templates, step, index, csvVariableNames);
  };

  const inferCurrentStepBindings = () => {
    if (!activeScenario || !editingStepDraft || editingStepIndex < 0) return;
    const tpl = model.templates.find((item) => item.id === editingStepDraft.templateId);
    if (!tpl) return;
    const priorVars = collectUpstreamVariables(activeScenario, model.templates, editingStepIndex);
    const inferred = inferBindingsForTemplate(tpl, priorVars);
    const inferredDependsOn = [...new Set(inferred.map((item) => item.from.split(".")[0]).filter(Boolean))];
    setEditingStepDraft({
      ...editingStepDraft,
      dependsOn: inferredDependsOn.length ? inferredDependsOn : editingStepDraft.dependsOn,
      variableBindings: inferred.length ? inferred : editingStepDraft.variableBindings
    });
    message.success("已根据上游可提取变量自动推断");
  };

  const editingStepAnalysis = useMemo(() => {
    if (!editingStepDraft || editingStepIndex < 0) return null;
    return getStepConfigAnalysis(editingStepDraft, editingStepIndex);
  }, [editingStepDraft, editingStepIndex, activeScenario, model.templates, csvVariableNames]);
  const editingStepTemplate = useMemo(() => {
    if (!editingStepDraft) return null;
    return model.templates.find((item) => item.id === editingStepDraft.templateId) || null;
  }, [editingStepDraft, model.templates]);
  const editingStepRefs = useMemo(() => {
    if (!editingStepTemplate) return [];
    return extractTemplateRefs(editingStepTemplate.bodyTemplate);
  }, [editingStepTemplate]);

  const addVariableBinding = () => {
    if (!editingStepDraft) return;
    const from = bindingSource.trim();
    const to = bindingTarget.trim();
    if (!from || !to) {
      message.warning("请先选择来源变量并填写目标变量名");
      return;
    }
    if ((editingStepDraft.variableBindings || []).some((item) => item.from === from && item.to === to)) {
      message.warning("变量绑定已存在");
      return;
    }
    const nextBindings = [...(editingStepDraft.variableBindings || []), { from, to }];
    setEditingStepDraft({ ...editingStepDraft, variableBindings: nextBindings });
    setBindingSource("");
    setBindingTarget("");
  };

  const formatEditingTemplateBody = () => {
    if (!editingTemplate) return;
    try {
      const parsed = JSON.parse(editingTemplate.bodyTemplate || "{}");
      setEditingTemplate({ ...editingTemplate, bodyTemplate: JSON.stringify(parsed, null, 2) });
    } catch (e) {
      message.error(`Body 不是合法 JSON: ${(e as Error).message}`);
    }
  };

  const updateEditingExtractor = (index: number, patch: Partial<{ key: string; jsonPath: string }>) => {
    if (!editingTemplate) return;
    setEditingTemplate({
      ...editingTemplate,
      extractors: editingTemplate.extractors.map((item, i) => i === index ? { ...item, ...patch } : item)
    });
  };

  const removeEditingExtractor = (index: number) => {
    if (!editingTemplate) return;
    setEditingTemplate({
      ...editingTemplate,
      extractors: editingTemplate.extractors.filter((_, i) => i !== index)
    });
  };

  const addEditingExtractor = () => {
    if (!editingTemplate) return;
    setEditingTemplate({
      ...editingTemplate,
      extractors: [...editingTemplate.extractors, { key: "", jsonPath: "$.data" }]
    });
  };

  return {
    showFailureContext,
    copyInstallCommand,
    copyTunnelClientLog,
    upstreamStepOptions,
    upstreamVariableOptions,
    getStepConfigAnalysis,
    inferCurrentStepBindings,
    editingStepAnalysis,
    editingStepTemplate,
    editingStepRefs,
    addVariableBinding,
    formatEditingTemplateBody,
    updateEditingExtractor,
    removeEditingExtractor,
    addEditingExtractor
  };
}
