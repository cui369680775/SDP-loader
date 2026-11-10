import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Card, Empty, Input, message, Modal, Progress, Select, Space, Spin, Switch, Table, Tag, Typography } from "antd";
import { FileTextOutlined, RobotOutlined, SafetyCertificateOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import {
  authorizeDiagAction,
  bytesToBase64,
  exportReportDocx,
  fetchLLMConfig,
  runAIAnalysis,
  runReportSection,
  saveLLMConfig,
  startDiagAnalysis,
  testLLMConnection,
  type DiagResponse,
  type LLMConfig,
  type ReportSectionPayload
} from "./llmClient";
import {
  AI_CONFIDENCE_LABEL,
  AI_DATA_QUALITY_LABEL,
  AI_SEVERITY_LABEL,
  aiReportSections,
  validateAnalysisResponse,
  type AIAnalysisResponse,
  type AIStoredAnalysis
} from "./analysisReport";
import { extractSuspiciousPoints, formatMetricValue, formatPointTime, metricMeta, type SuspiciousPoint } from "./suspiciousPoints";
import { listRunHistory, updateRunHistory, type RunHistoryRecord } from "./runHistory";
import { upsertManagerHistory } from "./managerClient";
import { ActionBar, EmptyGuide, FieldGrid, Field, Section, Stack, StepNav, type StepState } from "./ui/Layout";
import { downloadBlob } from "./download";
import { fillTemplate, parseTemplate, type ParsedTemplate, type TemplateFillSection } from "./docxTemplate";
import {
  blocksOf,
  captionWithNumbers,
  domainLabel,
  isGeneratable,
  suggestRecordIdsForSection,
  type BlockSpec,
  type CaptionedSection,
  type PriorSection,
  type ReportBlock,
  type ReportSectionSpec,
  type SectionState
} from "./reportBlocks";
import { buildReportFigures, type ReportFigure } from "./reportExport";
import { AcceptanceVerdictSection } from "./AcceptanceVerdictSection";
import { buildDiagramSvg } from "./reportDiagram";
import { diagramBlockSpecs, figureBlockSpecs, parsePictureBlockId, rasterizeSvgToPng } from "./reportFigures";
import { clearReportDraft, loadReportDraft, reportDraftSignature, saveReportDraft } from "./reportDraft";
import { loadReportConcurrency, saveReportConcurrency } from "./reportPrefs";
import { DataEgressDemo } from "./DataEgressDemo";

const { Text, Paragraph } = Typography;

/**
 * normalizeBaseUrl 与后端 NormalizeBaseURL 保持同一套规则：去掉尾斜杠、
 * query/fragment，以及误粘贴进来的 /chat/completions、/completions、/models。
 * 只做展示层归一，不猜 /v1——补 /v1 交给服务端重试，改了用户填的值反而让
 * "我填的地址最后变成了什么"不可预期。
 */
export function normalizeBaseUrl(raw: string): string {
  let value = String(raw || "").trim();
  if (!value) return "";
  const cut = value.search(/[?#]/);
  if (cut >= 0) value = value.slice(0, cut).trim();
  for (;;) {
    const trimmed = value.replace(/\/+$/, "");
    const lower = trimmed.toLowerCase();
    const suffixes = ["/chat/completions", "/completions", "/models"];
    const hit = suffixes.find((suffix) => lower.endsWith(suffix));
    if (!hit) return trimmed.replace(/\/+$/, "");
    value = trimmed.slice(0, trimmed.length - hit.length);
  }
}

/** 明显填错时给黄色边框，而不是等「测试连接」报 404 */
export function baseUrlLooksWrong(raw: string): boolean {
  const value = String(raw || "").trim();
  if (!value) return false;
  return /[?#]/.test(value) || /\/(chat\/completions|completions|models)\/?$/i.test(value);
}
const { TextArea } = Input;

const DOMAIN_LABEL: Record<string, string> = {
  control: "控制层",
  business: "业务访问",
  wireguard: "客户端",
  tunnel: "网络链路",
  composite: "真实业务场景"
};

const SEVERITY_COLOR: Record<string, string> = {
  critical: "red",
  warning: "orange",
  info: "blue"
};

function recordEvidence(record: RunHistoryRecord) {
  return {
    hasResult: (record.rows || []).length > 0 || Boolean(record.summary) || Boolean(record.businessSummary),
    hasMonitoring: Boolean(record.monitoringSnapshot?.series?.length),
    hasAssessment: Boolean((record.summary as any)?.assessment),
    hasLogs: Boolean((record.execLog || []).length || (record.businessLog || []).length || (record.tunnelLog || []).length)
  };
}

export function AIAssessmentView() {
  const { managerBase, history, setHistory, buildHistoryReportInput, setView } = useAppShellJmxV5Context();
  const [config, setConfig] = useState<LLMConfig>({ base_url: "", model: "" });
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKeySet, setApiKeySet] = useState(false);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState("");
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testing, setTesting] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  // 勾选的记录同时服务两处：AI 评估对象（最后勾选的那一条）与模板化报告的
  // 数据源，因此报告步骤不再放第二个记录选择器。
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [extraNotes, setExtraNotes] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState("");
  const [result, setResult] = useState<AIAnalysisResponse | null>(null);
  const [resultIssues, setResultIssues] = useState<string[]>([]);
  const [diagBusy, setDiagBusy] = useState(false);
  const [pendingDiag, setPendingDiag] = useState<DiagResponse | null>(null);
  const [diagLog, setDiagLog] = useState<string[]>([]);
  const diagPointsRef = useRef<SuspiciousPoint[]>([]);
  const [modelOptions, setModelOptions] = useState<string[]>([]);

  // ---- 5. 模板化报告生成 ----
  const templateInputRef = useRef<HTMLInputElement>(null);
  const [templateBytes, setTemplateBytes] = useState<Uint8Array | null>(null);
  const [draftSignature, setDraftSignature] = useState("");
  const [hasDraft, setHasDraft] = useState(false);
  const [template, setTemplate] = useState<ParsedTemplate | null>(null);
  const [templateError, setTemplateError] = useState("");
  const [sectionStates, setSectionStates] = useState<Record<string, SectionState>>({});
  const [generating, setGenerating] = useState(false);
  const [genProgress, setGenProgress] = useState({ done: 0, total: 0 });
  const [genTokens, setGenTokens] = useState({ prompt: 0, completion: 0 });
  const [reportError, setReportError] = useState("");
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const [reportConcurrency, setReportConcurrencyState] = useState(() => loadReportConcurrency());
  const [exporting, setExporting] = useState(false);
  const [reportNotes, setReportNotes] = useState("");
  const reportAbortRef = useRef<AbortController | null>(null);
  // Manager 导出失败回退浏览器装配只提示一次，别每次点导出都刷屏。
  const exportFallbackNotified = useRef(false);
  // 本轮深度排查里用户是否已批准过只读采集：批准一次后，后续只读采集
  // 自动执行（只记日志），每次重新发起排查会重置。
  const diagAutoApprovedRef = useRef(false);
  // 图表渲染结果按记录缓存：同一张图只光栅化一次。
  const figureCacheRef = useRef<Map<string, ReportFigure[]>>(new Map());
  const sectionStatesRef = useRef<Record<string, SectionState>>({});
  useEffect(() => {
    sectionStatesRef.current = sectionStates;
  }, [sectionStates]);

  const records = useMemo(
    () => [...(history || [])].sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()),
    [history]
  );
  const selected = useMemo(() => records.find((record) => record.id === selectedId), [records, selectedId]);
  const suspiciousPoints = useMemo(() => (selected ? extractSuspiciousPoints(selected) : []), [selected]);

  useEffect(() => {
    let cancelled = false;
    setConfigLoading(true);
    setConfigError("");
    fetchLLMConfig(managerBase)
      .then((response) => {
        if (cancelled) return;
        setConfig(response.config || { base_url: "", model: "" });
        setApiKeySet(Boolean(response.api_key_set));
        setApiKeyInput("");
      })
      .catch((error) => {
        if (!cancelled) setConfigError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [managerBase]);

  useEffect(() => {
    // 首次进入时默认勾选最近一条：评估对象与报告数据源都有默认值，不会出现"两边都没选"。
    if (records.length && !checkedIds.length && !selectedId) {
      setCheckedIds([records[0].id]);
      setSelectedId(records[0].id);
    }
  }, [records, checkedIds, selectedId]);

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const response = await saveLLMConfig(managerBase, { ...config, api_key: apiKeyInput });
      setConfig(response.config || config);
      setApiKeySet(Boolean(response.api_key_set));
      setApiKeyInput("");
      if (response.warning) message.warning(response.warning);
      message.success("LLM 配置已保存");
    } catch (error) {
      message.error(`配置保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTestConnection = async () => {
    if (!config.base_url.trim()) {
      message.warning("请先填写 Base URL");
      return;
    }
    setTesting(true);
    setModelOptions([]);
    try {
      // 用表单里还没保存的值做一次性测试，服务端不落盘。模型列表只进入
      // 当前表单，必须由操作者选择后显式点击「保存配置」才会生效。
      const response = await testLLMConnection(managerBase, {
        ...config,
        base_url: config.base_url.trim(),
        api_key: apiKeyInput || undefined
      });
      const models = (response.models || []).map((item) => String(item || "").trim()).filter(Boolean);
      setModelOptions(models);
      const currentModel = (config.model || "").trim();
      // 原模型仍可用就保留；不在新列表里则清空，等待操作者从下拉框选择。
      const picked = models.length && !models.includes(currentModel) ? "" : currentModel;
      if (picked !== currentModel) setConfig({ ...config, model: picked });
      message.success(
        models.length
          ? `连接测试通过：${response.message || "连通正常"}，已获取 ${models.length} 个可用模型。请选择模型后点击「保存配置」`
          : `连接测试通过：${response.message || "连通正常"}（端点未返回模型列表，可手动输入模型名称）`
      );
    } catch (error) {
      message.error(`连接测试失败：${error instanceof Error ? error.message : String(error)}（当前填写的内容未保存）`);
    } finally {
      setTesting(false);
    }
  };

  const finalizeAnalysis = (response: AIAnalysisResponse, points: SuspiciousPoint[]) => {
    const issues = validateAnalysisResponse(response);
    const stored: AIStoredAnalysis = {
      report: response.report,
      analyzed_at: response.analyzed_at,
      model: response.model,
      evidence_keys: response.evidence_keys,
      warnings: [...(response.warnings || []), ...issues],
      omitted_sections: response.omitted_sections,
      knowledge_docs: response.knowledge_docs,
      truncated: response.truncated,
      suspicious_points: points
    };
    const updated = updateRunHistory(selectedId, { aiAnalysis: stored });
    if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
    setHistory(listRunHistory());
    setResult(response);
    setResultIssues(issues);
    if (issues.length) message.warning("结论已生成，但部分引用未通过校验（已在结果中标注）");
    else message.success("AI 智能评估完成，已写入历史记录");
    return issues;
  };

  const handleAnalyze = async () => {
    if (!selected) return;
    setAnalyzing(true);
    setAnalysisError("");
    setResult(null);
    setResultIssues([]);
    try {
      const points: SuspiciousPoint[] = extractSuspiciousPoints(selected);
      const response = await runAIAnalysis(managerBase, {
        record_id: selected.id,
        suspicious_points: points,
        extra_notes: extraNotes.trim()
      }, config.timeout_sec);
      finalizeAnalysis(response, points);
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : String(error));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleDiagResponse = (resp: DiagResponse) => {
    if (resp.status === "pending_authorization" && resp.action && resp.session_id) {
      const action = resp.action;
      // 用户在本轮首次批准过只读采集后，其余纯只读采集直接放行，只在日志里留痕；
      // 任何非只读动作（服务端 read_only=false，将来若新增会改动系统的工具）
      // 仍然逐条弹框。
      if (action.read_only && diagAutoApprovedRef.current) {
        setDiagLog((prev) => [
          ...prev,
          `第 ${resp.iterations} 轮：按本轮已授权自动执行只读采集【${action.summary}】— ${action.reason}`
        ]);
        void runDiagAuthorize(resp.session_id, true);
        return;
      }
      setDiagLog((prev) => [...prev, `第 ${resp.iterations} 轮：请求采集【${action.summary}】— ${action.reason}`]);
      setPendingDiag(resp);
      return;
    }
    if (resp.report) {
      const normalized: AIAnalysisResponse = {
        report: resp.report,
        record_id: resp.record_id || selectedId,
        model: resp.model || "",
        evidence_keys: resp.evidence_keys || [],
        omitted_sections: resp.omitted_sections || [],
        knowledge_docs: resp.knowledge_docs,
        truncated: Boolean(resp.truncated),
        warnings: resp.warnings || [],
        analyzed_at: resp.analyzed_at || new Date().toISOString(),
        attempts: resp.attempts || resp.iterations
      };
      finalizeAnalysis(normalized, diagPointsRef.current);
      setDiagLog((prev) => [...prev, `完成：${normalized.attempts} 轮调用，产出 ${normalized.report.findings.length} 条发现`]);
      return;
    }
    setAnalysisError("排查结束但未返回结论");
  };

  const handleDiagStart = async () => {
    if (!selected) return;
    setDiagBusy(true);
    setAnalysisError("");
    setResult(null);
    setResultIssues([]);
    diagAutoApprovedRef.current = false;
    setDiagLog(["发起深度排查：首次只读采集会弹出风险确认；确认后本轮其余只读采集自动执行并在日志中留痕…"]);
    try {
      const points = extractSuspiciousPoints(selected);
      diagPointsRef.current = points;
      const resp = await startDiagAnalysis(managerBase, {
        record_id: selected.id,
        suspicious_points: points,
        extra_notes: extraNotes.trim()
      }, config.timeout_sec);
      handleDiagResponse(resp);
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : String(error));
    } finally {
      setDiagBusy(false);
    }
  };

  /** 提交一次授权/拒绝并接回后续轮次：弹框按钮与只读自动放行共用同一条链路。 */
  const runDiagAuthorize = async (sessionId: string, approve: boolean) => {
    setDiagBusy(true);
    setDiagLog((prev) => [...prev, approve ? "→ 已授权，执行只读采集…" : "→ 已拒绝该采集请求，模型将基于已有证据继续"]);
    try {
      const resp = await authorizeDiagAction(managerBase, sessionId, approve, config.timeout_sec);
      handleDiagResponse(resp);
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : String(error));
    } finally {
      setDiagBusy(false);
    }
  };

  const handleDiagDecision = (approve: boolean) => {
    const current = pendingDiag;
    if (!current?.session_id) return;
    setPendingDiag(null);
    if (approve) {
      // 首次批准即视为本轮"只读采集免弹框"授权。
      diagAutoApprovedRef.current = true;
    }
    void runDiagAuthorize(current.session_id, approve);
  };

  const display: { report: AIStoredAnalysis["report"]; meta: AIStoredAnalysis } | null = useMemo(() => {
    if (result) {
      return {
        report: result.report,
        meta: {
          report: result.report,
          analyzed_at: result.analyzed_at,
          model: result.model,
          evidence_keys: result.evidence_keys,
          warnings: [...(result.warnings || []), ...resultIssues],
          omitted_sections: result.omitted_sections,
          knowledge_docs: result.knowledge_docs,
          truncated: result.truncated
        }
      };
    }
    if (selected?.aiAnalysis) return { report: selected.aiAnalysis.report, meta: selected.aiAnalysis };
    return null;
  }, [result, resultIssues, selected]);

  const configured = Boolean(config.base_url && config.model);

  const selectRecord = (record: RunHistoryRecord) => {
    setSelectedId(record.id);
    setResult(null);
    setResultIssues([]);
    setAnalysisError("");
  };

  // ---------------------------------------------------------- 模板化报告

  const reportRecords = useMemo(
    () => checkedIds.map((id) => records.find((record) => record.id === id)).filter((record): record is RunHistoryRecord => Boolean(record)),
    [checkedIds, records]
  );
  const recordOptions = useMemo(
    () => records.map((record) => ({ value: record.id, label: `${record.name || record.id} · ${domainLabel(record.domain)}` })),
    [records]
  );
  const reportSections = template?.sections || [];

  // 图表 SVG 由既有的报告图表引擎按记录生成，与「专项报告」里的是同一批图。
  const figuresForRecordId = (recordId: string): ReportFigure[] => {
    const cached = figureCacheRef.current.get(recordId);
    if (cached) return cached;
    const record = records.find((item) => item.id === recordId);
    if (!record || !buildHistoryReportInput) return [];
    try {
      const input = buildHistoryReportInput(record);
      const figures = buildReportFigures(input.rows, input.tunnels, input.business, input.trend, (input.meta as { monitoring?: unknown }).monitoring);
      figureCacheRef.current.set(recordId, figures);
      return figures;
    } catch {
      return [];
    }
  };

  // 可疑点按记录缓存：同一份记录在每个章节请求里都重算一遍是纯重复功，
  // 历史记录变化（history 引用改变）时整体失效。
  const pointsCacheRef = useRef<Map<string, SuspiciousPoint[]>>(new Map());
  useEffect(() => {
    pointsCacheRef.current = new Map();
  }, [history]);
  const pointsForRecord = useCallback((recordId: string): SuspiciousPoint[] => {
    const cached = pointsCacheRef.current.get(recordId);
    if (cached) return cached;
    const record = records.find((item) => item.id === recordId);
    const points = record ? extractSuspiciousPoints(record) : [];
    pointsCacheRef.current.set(recordId, points);
    return points;
  }, [records]);

  // 稳定引用的图表查询：章节卡片做了 memo，函数身份每渲染都变会让 memo 失效。
  const figuresForRecordIdRef = useRef(figuresForRecordId);
  figuresForRecordIdRef.current = figuresForRecordId;
  const stableFiguresFor = useCallback((recordId: string) => figuresForRecordIdRef.current(recordId), []);

  // 按专项把记录映射到章节；已生成的章节不回改，避免生成结果被后续选择冲掉。
  useEffect(() => {
    if (!template) return;
    setSectionStates((prev) => {
      const next: Record<string, SectionState> = { ...prev };
      let changed = false;
      for (const section of template.sections) {
        const state = prev[section.id];
        if (state?.status === "done" || state?.status === "running") continue;
        const suggested = suggestRecordIdsForSection(section, reportRecords);
        const mode = state?.mode ?? (section.fixed ? "keep" : "replace");
        const unchanged = state
          && state.recordIds.length === suggested.length
          && state.recordIds.every((id, index) => id === suggested[index])
          && state.mode === mode
          && state.status === "pending";
        if (unchanged) continue;
        next[section.id] = {
          status: state?.status === "error" ? "error" : "pending",
          recordIds: suggested,
          mode,
          result: state?.result,
          error: state?.error
        };
        changed = true;
      }
      if (changed) sectionStatesRef.current = next;
      return changed ? next : prev;
    });
  }, [template, reportRecords]);

  const updateSectionState = (sectionId: string, patch: Partial<SectionState>) => {
    const defaults: SectionState = { status: "pending", recordIds: [], mode: "replace" };
    const next: Record<string, SectionState> = {
      ...sectionStatesRef.current,
      [sectionId]: { ...defaults, ...sectionStatesRef.current[sectionId], ...patch }
    };
    sectionStatesRef.current = next;
    setSectionStates(next);
  };

  const handleTemplateFile = async (file?: File | null) => {
    if (!file) return;
    setTemplateError("");
    if (!/\.docx$/i.test(file.name)) {
      setTemplateError("只支持 .docx 报告模板");
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = await parseTemplate(bytes, file.name);
      const signature = reportDraftSignature(file.name, bytes);
      setDraftSignature(signature);
      const initial = freshSectionStates(parsed);
      figureCacheRef.current = new Map();
      setTemplateBytes(bytes);
      setTemplate(parsed);
      setReportError("");

      // 上次生成到一半被关掉/崩溃时自动恢复已完成的章节，不必从头再跑一遍。
      const draft = loadReportDraft(signature);
      const restoredDone = draft ? Object.values(draft.states || {}).filter((state) => state.status === "done").length : 0;
      const applyStates = (states: Record<string, SectionState>, restoredNote: boolean) => {
        sectionStatesRef.current = states;
        setSectionStates(states);
        setHasDraft(restoredNote);
        message.success(
          restoredNote
            ? `模板已解析：${parsed.sections.length} 个章节，已恢复上次草稿（${restoredDone} 节已生成）`
            : `模板已解析：识别到 ${parsed.sections.length} 个章节`
        );
      };

      if (!draft || !restoredDone) {
        clearReportDraft(signature);
        applyStates(initial, false);
        return;
      }
      // 草稿的记录集/模型与当前选择不一致时，恢复会把不同来源的内容混在一起，
      // 先问一句而不是悄悄恢复。
      const drift: string[] = [];
      if (!sameIdSet(draft.recordIds || [], checkedIds)) {
        drift.push(`记录集不同（草稿 ${(draft.recordIds || []).length} 条，当前 ${checkedIds.length} 条）`);
      }
      if (draft.model && config.model && draft.model !== config.model) {
        drift.push(`模型不同（草稿 ${draft.model}，当前 ${config.model}）`);
      }
      if (!drift.length) {
        applyStates(draft.states, true);
        return;
      }
      Modal.confirm({
        title: "检测到上次生成的草稿",
        content: `草稿基于其他设置生成：${drift.join("；")}。恢复会把不同来源的内容混在一份报告里，建议改为重新生成。`,
        okText: "仍然恢复",
        cancelText: "丢弃草稿并重新生成",
        onOk: () => applyStates(draft.states, true),
        onCancel: () => {
          clearReportDraft(signature);
          applyStates(initial, false);
        }
      });
    } catch (error) {
      setTemplate(null);
      setTemplateBytes(null);
      setTemplateError(error instanceof Error ? error.message : String(error));
    }
  };

  const availableBlocksFor = (recordIds: string[]): BlockSpec[] => [
    ...figureBlockSpecs(recordIds.map((id) => ({ recordId: id, figures: figuresForRecordId(id) }))),
    ...diagramBlockSpecs(recordIds)
  ];

  // 只有收敛型章节才带上前面各节的摘要，其余章节拿全文摘要反而容易跑题。
  const carriesPrior = (section: ReportSectionSpec) =>
    section.level === 1 || /(总结|结论|评估|准出|概述|总述|汇总|改进)/.test(section.title);

  // 每完成一节立即落盘：程序崩溃/被关掉后，重新上传同一份模板即可续写。
  // 写入失败（浏览器存储满）必须让用户知道，否则"有草稿"是假的。
  const persistDraft = () => {
    if (!draftSignature) return;
    const ok = saveReportDraft({
      signature: draftSignature,
      fileName: template?.fileName || "",
      recordIds: checkedIds,
      model: config.model,
      states: sectionStatesRef.current
    });
    setDraftSaveFailed(!ok);
    if (ok) setHasDraft(true);
  };
  const persistDraftRef = useRef(persistDraft);
  persistDraftRef.current = persistDraft;
  useEffect(
    () => () => {
      // 离开页面/卸载时中止仍在飞的生成请求：否则循环会继续把剩余章节
      // 全部跑完，token 白花、状态写进已卸载的组件。已完成的章节先落盘。
      reportAbortRef.current?.abort();
      persistDraftRef.current();
    },
    []
  );

  const generateSections = async (targets: string[], options: { skipDone?: boolean } = {}) => {
    if (!template) return;
    if (!checkedIds.length) {
      message.warning("请先在「2. 选择压测记录」勾选参与报告的压测记录");
      return;
    }
    const sectionById = (id: string) => template.sections.find((item) => item.id === id);
    let queue = targets.filter((id) => {
      const section = sectionById(id);
      return Boolean(section && isGeneratable(section));
    });
    if (options.skipDone) {
      const skipped = queue.filter((id) => sectionStatesRef.current[id]?.status === "done").length;
      queue = queue.filter((id) => sectionStatesRef.current[id]?.status !== "done");
      if (skipped) message.info(`已跳过 ${skipped} 个已生成章节（需要重写请在章节表点「生成」）`);
    }
    if (!queue.length) {
      message.warning(options.skipDone ? "所有章节都已生成" : "没有可生成的章节");
      return;
    }
    const edited = queue.filter((id) => sectionStatesRef.current[id]?.editedBlocks?.length);
    if (edited.length) {
      const go = await confirmAsync(`重新生成会覆盖 ${edited.length} 个章节的手工修改，是否继续？`);
      if (!go) return;
    }
    setGenerating(true);
    setReportError("");
    setGenProgress({ done: 0, total: queue.length });
    setGenTokens({ prompt: 0, completion: 0 });
    const controller = new AbortController();
    reportAbortRef.current = controller;
    const prior: PriorSection[] = [];
    let done = 0;

    const runOne = async (sectionId: string) => {
      const section = sectionById(sectionId)!;
      const state = sectionStatesRef.current[sectionId];
      const recordIds = state?.recordIds?.length ? state.recordIds : checkedIds;
      updateSectionState(sectionId, { status: "running", error: undefined });
      try {
        const payload: ReportSectionPayload = {
          record_ids: recordIds,
          suspicious_points: Object.fromEntries(recordIds.map((id) => [id, pointsForRecord(id)])),
          section: { id: section.id, title: section.title, level: section.level, guidance: section.guidance || "" },
          // 摘要按模板顺序给出，避免并发完成顺序把总结类章节的引用打乱。
          prior_sections: carriesPrior(section) && prior.length ? sortPriors(prior, template.sections) : undefined,
          available_blocks: availableBlocksFor(recordIds),
          extra_notes: reportNotes.trim() || undefined
        };
        const response = await runReportSection(managerBase, payload, controller.signal, config.timeout_sec);
        updateSectionState(sectionId, { status: "done", result: response, error: undefined });
        if (response.usage) {
          const { prompt_tokens: prompt = 0, completion_tokens: completion = 0 } = response.usage;
          setGenTokens((prev) => ({ prompt: prev.prompt + prompt, completion: prev.completion + completion }));
        }
        if (response.digest) prior.push({ id: section.id, title: section.title, digest: response.digest });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (controller.signal.aborted) {
          updateSectionState(sectionId, { status: "pending" });
          setReportError("已取消本次生成（已完成的章节已保存为草稿）");
        } else {
          updateSectionState(sectionId, { status: "error", error: detail });
        }
      }
      done += 1;
      setGenProgress((prev) => ({ ...prev, done }));
      persistDraft();
    };

    try {
      // 普通章节互不依赖（不看前文摘要），受限并发跑；总结类章节等摘要齐了再按顺序跑。
      const plain = queue.filter((id) => !carriesPrior(sectionById(id)!));
      const summary = queue.filter((id) => carriesPrior(sectionById(id)!));
      await runLimited(plain, reportConcurrency, controller.signal, runOne);
      if (!controller.signal.aborted) await runLimited(summary, 1, controller.signal, runOne);
    } finally {
      reportAbortRef.current = null;
      setGenerating(false);
      persistDraft();
    }
  };

  const cancelGenerate = () => reportAbortRef.current?.abort();

  const saveSectionEdits = (sectionId: string, editedBlocks: ReportBlock[]) => {
    updateSectionState(sectionId, { editedBlocks });
    message.success("已保存手工修改，预览与导出 Word 均以修改后内容为准");
  };

  const restoreSectionEdits = (sectionId: string) => {
    updateSectionState(sectionId, { editedBlocks: undefined });
    message.info("已还原为 AI 生成内容");
  };

  /**
   * 图/表按模板自身的编号层级（"5.1" → 第 5 章）重新编号，返回值同时是
   * 预览与导出的唯一来源，避免两处编号不一致。
   */
  const captioned = useMemo(
    () =>
      captionWithNumbers(
        reportSections,
        Object.fromEntries(reportSections.map((section) => [section.id, blocksOf(sectionStates[section.id])]))
      ),
    [reportSections, sectionStates]
  );
  const captionedSections = (): CaptionedSection[] => captioned;

  // 逐节「数据源」允许选到第 2 步没勾选的记录；报告以章节数据源为准，但要让
  // 用户看见这个偏差，否则「已选N 条」与实际参与生成的不一致会很难排查。
  const overselectedSections = useMemo(
    () =>
      reportSections.filter(
        (section) =>
          !section.fixed && (sectionStates[section.id]?.recordIds || []).some((id) => !checkedIds.includes(id))
      ),
    [reportSections, sectionStates, checkedIds]
  );

  const imagesForSections = async (filled: Array<{ section: ReportSectionSpec; blocks: ReportBlock[] }>) => {
    const images: Record<string, string> = {};
    for (const { section, blocks } of filled) {
      for (let index = 0; index < blocks.length; index++) {
        const block = blocks[index];
        let svg = "";
        if (block.type === "figure") {
          const parsed = parsePictureBlockId(block.block_id || "");
          if (!parsed) continue;
          svg = figuresForRecordId(parsed.recordId).find((figure) => figure.id === parsed.baseId)?.svg || "";
        } else if (block.type === "diagram") {
          svg = buildDiagramSvg({ layers: block.layers || [], nodes: block.nodes || [], edges: block.edges || [] });
        } else {
          continue;
        }
        if (!svg) continue;
        try {
          images[`${section.id}#${index}`] = await rasterizeSvgToPng(svg);
        } catch (error) {
          message.warning(`图片渲染失败（${block.caption || block.block_id || "图"}）：${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    return images;
  };

  // Go 侧按节收图片：只把 `${sectionId}#` 前缀的键切给该节。
  const pickSectionImages = (sectionId: string, images: Record<string, string>) => {
    const prefix = `${sectionId}#`;
    const owned: Record<string, string> = {};
    for (const [key, value] of Object.entries(images)) {
      if (key.startsWith(prefix)) owned[key] = value;
    }
    return owned;
  };

  /** 丢弃当前草稿：所有章节回到待生成，下一次生成从干净状态开始。 */
  const discardDraft = () => {
    if (!template || !draftSignature) return;
    clearReportDraft(draftSignature);
    setHasDraft(false);
    const initial = freshSectionStates(template);
    sectionStatesRef.current = initial;
    setSectionStates(initial);
    message.success("已丢弃草稿，所有章节回到待生成");
  };

  const handleExportWord = async () => {
    if (!template || !templateBytes) {
      message.warning("请先上传报告模板");
      return;
    }
    const filled = captionedSections().filter((item) => item.blocks.length);
    if (!filled.length) {
      message.warning("还没有生成任何章节内容");
      return;
    }
    setExporting(true);
    try {
      const images = await imagesForSections(filled);
      const payload: TemplateFillSection[] = filled.map(({ section, blocks }) => ({
        id: section.id,
        mode: sectionStates[section.id]?.mode || "replace",
        blocks
      }));
      let blob: Blob;
      try {
        // 优先在 Manager 侧装配：模板/图片/zip 都不压 WebView 堆。
        blob = await exportReportDocx(managerBase, {
          template_base64: bytesToBase64(templateBytes),
          file_name: template.fileName,
          heading_index: template.headingIndex,
          heading_indexes: template.headingIndexes,
          default_body_style_id: template.defaultBodyStyleId,
          sections: payload.map((item) => ({
            id: item.id,
            mode: item.mode,
            blocks: item.blocks,
            images: pickSectionImages(item.id, images)
          }))
        });
      } catch (managerError) {
        if (exportFallbackNotified.current) {
          message.error(`导出失败：${managerError instanceof Error ? managerError.message : String(managerError)}`);
          return;
        }
        exportFallbackNotified.current = true;
        message.info("Manager 导出不可用，已回退到浏览器装配（大模板仍可能占用较多内存）");
        blob = await fillTemplate(templateBytes, template, payload, images);
      }
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      await downloadBlob(`${template.fileName.replace(/\.docx$/i, "")}-生成-${stamp}.docx`, blob);
      if (draftSignature) clearReportDraft(draftSignature);
      setHasDraft(false);
      message.success("Word 已生成，本地草稿已清理");
    } catch (error) {
      message.error(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setExporting(false);
    }
  };

  const columns = [
    {
      title: "任务",
      dataIndex: "name",
      key: "name",
      width: 240,
      ellipsis: true,
      render: (value: string, record: RunHistoryRecord) => (
        <Space size={4}>
          <Text strong>{value || record.id}</Text>
          {record.aiAnalysis ? <Tag color="green">已分析</Tag> : null}
        </Space>
      )
    },
    {
      title: "专项",
      key: "domain",
      width: 100,
      render: (_: unknown, record: RunHistoryRecord) => DOMAIN_LABEL[record.domain || ""] || record.domain || "-"
    },
    {
      title: "状态",
      key: "status",
      width: 84,
      render: (_: unknown, record: RunHistoryRecord) => record.status || "-"
    },
    {
      title: "时间",
      key: "finishedAt",
      width: 160,
      render: (_: unknown, record: RunHistoryRecord) => {
        const at = record.finishedAt || record.startedAt || "";
        if (!at) return "-";
        const date = new Date(at);
        return Number.isNaN(date.getTime()) ? at : date.toLocaleString("zh-CN", { hour12: false });
      }
    },
    {
      title: "证据",
      key: "evidence",
      render: (_: unknown, record: RunHistoryRecord) => {
        const evidence = recordEvidence(record);
        const points = record.aiAnalysis?.suspicious_points?.length ?? extractSuspiciousPoints(record).length;
        // 可用证据用蓝 Tag，缺的只留灰字：五个 Tag 并排会占掉半行，反而看不出哪些缺。
        return (
          <Space size={4} wrap>
            <Tag color={evidence.hasResult ? "blue" : "default"}>{evidence.hasResult ? "结果" : "无结果"}</Tag>
            <Tag color={evidence.hasMonitoring ? "blue" : "default"}>{evidence.hasMonitoring ? "监控" : "无监控"}</Tag>
            <Tag color={evidence.hasAssessment ? "blue" : "default"}>{evidence.hasAssessment ? "评估" : "无评估"}</Tag>
            {evidence.hasLogs ? <Tag color="blue">日志</Tag> : null}
            {points > 0 ? <Tag color="orange">{points} 可疑点</Tag> : null}
          </Space>
        );
      }
    },
    {
      title: "分析",
      key: "analyzedAt",
      width: 150,
      render: (_: unknown, record: RunHistoryRecord) =>
        record.aiAnalysis ? String(record.aiAnalysis.analyzed_at || "").replace("T", " ").slice(0, 19) : "-"
    }
  ];

  const reportSectionColumns = [
    {
      title: "章节",
      key: "section",
      render: (_: unknown, section: ReportSectionSpec) => (
        <Space size={6} wrap>
          <Text style={{ paddingLeft: Math.max(0, section.level - 1) * 14 }}>{section.title}</Text>
          <Tag>{section.id}</Tag>
          {section.fixed ? <Tag>模板固定</Tag> : null}
        </Space>
      )
    },
    {
      title: "数据源",
      key: "source",
      width: 280,
      render: (_: unknown, section: ReportSectionSpec) =>
        section.fixed ? (
          <Text type="secondary">原样保留</Text>
        ) : (
          <Select
            mode="multiple"
            size="small"
            style={{ width: "100%" }}
            value={sectionStates[section.id]?.recordIds || []}
            options={recordOptions}
            placeholder="选择记录"
            onChange={(ids: string[]) => updateSectionState(section.id, { recordIds: ids })}
          />
        )
    },
    {
      title: "正文处理",
      key: "mode",
      width: 140,
      render: (_: unknown, section: ReportSectionSpec) =>
        section.fixed ? (
          <Text type="secondary">保留</Text>
        ) : (
          <Select
            size="small"
            style={{ width: "100%" }}
            value={sectionStates[section.id]?.mode || "replace"}
            options={[
              { value: "replace", label: "替换占位正文" },
              { value: "append", label: "追加到末尾" },
              { value: "keep", label: "保留模板正文" }
            ]}
            onChange={(mode: SectionState["mode"]) => updateSectionState(section.id, { mode })}
          />
        )
    },
    {
      title: "状态",
      key: "status",
      width: 110,
      render: (_: unknown, section: ReportSectionSpec) => sectionStatusTag(sectionStates[section.id])
    },
    {
      title: "操作",
      key: "action",
      width: 90,
      render: (_: unknown, section: ReportSectionSpec) =>
        section.fixed ? null : (
          <Button
            size="small"
            loading={sectionStates[section.id]?.status === "running"}
            disabled={generating || !configured}
            onClick={() => generateSections([section.id])}
          >
            生成
          </Button>
        )
    }
  ];

  return (
    <Stack>
      <div style={{ marginBottom: 16 }}>
        <Paragraph style={{ marginBottom: 4 }}>
          <RobotOutlined style={{ marginRight: 8 }} />
          <Text strong style={{ fontSize: 18 }}>AI 智能评估</Text>
        </Paragraph>
        <Text type="secondary">
          基于本次压测的真实结果数据、资源监控、日志与规则引擎评估，接入 LLM 产出可追溯的诊断结论。
          本页结论仅作诊断参考，容量验收判定始终以规则引擎（assessment）与纯函数结论为准。
        </Text>
      </div>

      <StepNav
        onSelect={(key) => {
          const node = document.getElementById(key);
          node?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
        steps={[
          {
            key: "ai-step-llm",
            label: "接入模型",
            state: configured ? "done" : "current",
            hint: configured ? config.model || "已配置" : "填 Base URL 与模型"
          },
          {
            key: "ai-step-records",
            label: "选择记录",
            state: checkedIds.length ? "done" : configured ? "current" : "pending",
            hint: checkedIds.length ? `已选 ${checkedIds.length} 条` : "勾选要分析的压测"
          },
          {
            key: "ai-step-verdict",
            label: "验收结论",
            state: selected ? "done" : checkedIds.length ? "current" : "pending",
            hint: selected ? "随记录保存" : "等待选择记录"
          },
          {
            key: "ai-step-run",
            label: "执行评估",
            state: display ? "done" : selected && configured ? "current" : "pending",
            hint: display ? "已出结论" : "约 30-90 秒"
          },
          {
            key: "ai-step-report",
            label: "生成报告",
            state: template ? "done" : display ? "current" : "pending",
            hint: template ? `${template.sections.length} 个章节` : "上传 .docx 模板"
          }
        ]}
      />

      <Section
        id="ai-step-llm"
        title="接入模型"
        collapsible
        storageKey="ai-assessment-section-1"
        extra={
        <Space>
          <Tag color={configured ? "green" : "red"}>{configured ? "已配置" : "未配置"}</Tag>
          <Button size="small" onClick={handleTestConnection} loading={testing} disabled={!config.base_url.trim() || configLoading}>测试连接</Button>
          <Button
            size="small"
            type="primary"
            onClick={handleSaveConfig}
            loading={savingConfig}
            disabled={!config.base_url.trim() || !config.model.trim() || configLoading}
          >
            保存配置
          </Button>
        </Space>
      }>
        {configLoading ? (
          <Text type="secondary">正在从 Manager 读取 LLM 配置…</Text>
        ) : configError ? (
          <Alert
            type="warning"
            showIcon
            message="读取 LLM 配置失败"
            description={`${configError}。请确认 Manager 已启动且地址为 ${managerBase}，修改后可点「保存配置」重试，或刷新页面重新读取。`}
          />
        ) : (
          <FieldGrid columns={3}>
            <Field
              label="Base URL（OpenAI 兼容）"
              hint="填到 /v1 即可，也可直接粘贴完整的 /chat/completions 地址；留空 /v1 时会自动补试"
            >
              <Input
                value={config.base_url}
                placeholder="https://api.deepseek.com/v1 或 http://127.0.0.1:11434/v1"
                onChange={(event) => {
                  setModelOptions([]);
                  setConfig({ ...config, base_url: event.target.value });
                }}
                onBlur={() => {
                  // 失焦时做一次本地归一：粘贴完整 endpoint 后立刻看到干净的
                  // 前缀，不用等保存或测试才发现多了一段路径。
                  const cleaned = normalizeBaseUrl(config.base_url);
                  if (cleaned !== config.base_url) setConfig({ ...config, base_url: cleaned });
                }}
                status={baseUrlLooksWrong(config.base_url) ? "warning" : undefined}
              />
            </Field>
            {modelOptions.length > 0 ? (
              <Field label="模型名称（测试连接已获取可用列表）" hint="点击展开并选择模型，再点击右上角「保存配置」后生效">
                <Select
                  showSearch
                  allowClear
                  value={config.model || undefined}
                  options={modelOptions.map((value) => ({ value, label: value }))}
                  placeholder="请选择模型"
                  optionFilterProp="label"
                  notFoundContent="没有匹配的模型"
                  onChange={(value) => setConfig({ ...config, model: value || "" })}
                />
              </Field>
            ) : config.model ? (
              <Field label="模型名称" hint="点击「测试连接」可刷新为下拉选择">
                <Input
                  value={config.model}
                  placeholder="qwen-max / deepseek-v3 / llama3 等"
                  onChange={(event) => setConfig({ ...config, model: event.target.value })}
                />
              </Field>
            ) : (
              <Field label="模型名称" hint="点「测试连接」拉取模型列表，选择后再点「保存配置」生效；也可直接手动输入">
                <Input
                  value={config.model}
                  placeholder="测试连接后可从下拉选择，或直接输入如 qwen-max / deepseek-v3"
                  onChange={(event) => setConfig({ ...config, model: event.target.value })}
                />
              </Field>
            )}
            <Field label={`API Key${apiKeySet ? "（已保存，留空保持不变）" : ""}`}>
              <Input.Password
                value={apiKeyInput}
                placeholder={apiKeySet ? "••••••（已保存）" : "sk-..."}
                onChange={(event) => setApiKeyInput(event.target.value)}
              />
            </Field>
            <Field label="超时（秒）">
              <Input
                type="number"
                value={config.timeout_sec ?? 180}
                onChange={(event) => setConfig({ ...config, timeout_sec: Number(event.target.value) || 180 })}
              />
            </Field>
            <Field label="最大输出 Token">
              <Input
                type="number"
                value={config.max_tokens ?? 4096}
                onChange={(event) => setConfig({ ...config, max_tokens: Number(event.target.value) || 4096 })}
              />
            </Field>
            <Field label="温度">
              <Input
                type="number"
                step={0.1}
                value={config.temperature ?? 0.2}
                onChange={(event) => setConfig({ ...config, temperature: Number(event.target.value) })}
              />
            </Field>
            <Field label="发送前脱敏（推荐保持开启）" hint="Authorization/Token/JWT/密钥/设备指纹/手机号等出站前替换为 [REDACTED]">
              <Switch
                checked={!config.keep_sensitive}
                onChange={(checked) => setConfig({ ...config, keep_sensitive: !checked })}
              />
            </Field>
            <Field label="不发送任何日志内容" hint="勾选后上下文完全不含日志行与可疑点关联日志">
              <Switch
                checked={Boolean(config.hide_logs)}
                onChange={(checked) => setConfig({ ...config, hide_logs: checked })}
              />
            </Field>
          </FieldGrid>
        )}
        <DataEgressDemo />
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            className="ui-inline-disclosure"
            aria-expanded={disclosureOpen}
            onClick={() => setDisclosureOpen((value) => !value)}
          >
            <span className="ui-inline-disclosure-caret" aria-hidden="true" />
            数据出境说明：分析会把结果与证据发往上面的 Base URL
          </button>
          {disclosureOpen ? (
            <Alert
              style={{ marginTop: 8 }}
              type="warning"
              showIcon
              message="发送范围与脱敏规则"
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  <li>
                    发送内容：结果统计与评估证据、资源指标摘要、可疑点标记、
                    {config.hide_logs ? "（日志已按配置禁止发送）" : "日志错误切片（默认脱敏后发送）"}、
                    产品知识库文档、你填写的补充说明。
                  </li>
                  <li>默认脱敏覆盖：Authorization/Token/JWT/API Key/WireGuard 密钥/设备指纹/用户 ID/手机号/邮箱。</li>
                  <li>公有云端点请保持脱敏开启；内网自建（vLLM/Ollama）如需原始日志细节，可临时关闭脱敏。</li>
                  <li>API Key 仅存 Manager 本地 llm-config.json（0600 权限），不会出现在回显或日志中。</li>
                </ul>
              }
            />
          ) : null}
        </div>
      </Section>

      <Section id="ai-step-records" title="选择压测记录" collapsible storageKey="ai-assessment-section-2">
        <Alert
          style={{ marginBottom: 12 }}
          type="info"
          showIcon
          message="勾选一条记录即可：它同时是评估对象和报告数据源"
          description="勾选框与行点击等效，最后勾选的那条作为评估对象；验收结论随记录保存，不需要再选一次。证据列是该记录可用的结果 / 监控 / 规则评估 / 日志数量。"
        />
        <Table
          rowKey="id"
          size="small"
          columns={columns}
          dataSource={records}
          pagination={{ pageSize: 8, showSizeChanger: false }}
          rowSelection={{
            type: "checkbox",
            selectedRowKeys: checkedIds,
            onSelect: (record, selected) => {
              // 勾选=加入报告数据源；最后勾选的一条同时作为 AI 评估对象。
              // 取消勾选不释放评估对象（分析必须有目标记录）。
              const id = (record as RunHistoryRecord).id;
              setCheckedIds((prev) => (selected ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id)));
              if (selected) selectRecord(record as RunHistoryRecord);
            },
            getCheckboxProps: () => ({ name: "ai-analysis-record" })
          }}
          rowClassName={(record) => (checkedIds.includes(record.id) ? "ant-table-row-selected" : "")}
          onRow={(record) => ({
            onClick: () => {
              selectRecord(record);
              setCheckedIds((prev) => (prev.includes(record.id) ? prev : [...prev, record.id]));
            }
          })}
          locale={{
            emptyText: (
              <EmptyGuide
                icon={<FileTextOutlined />}
                title="还没有可分析的压测记录"
                reason="AI 评估只读取已落盘的历史任务。完成一次压测后，记录会出现在这里，勾选即可生成可疑点预览和评估结论。"
                actions={<Button onClick={() => setView("run")}>去跑一次压测</Button>}
                preview={[
                  { label: "可疑点预览", hint: "规则引擎自动标出的异常指标" },
                  { label: "验收目标结论", hint: "该记录保存的四项验收判定" },
                  { label: "AI 评估报告", hint: "结论、证据链与改进建议" }
                ]}
              />
            )
          }}
        />
        {selected ? (
          <Card size="small" style={{ marginTop: 12 }} title={`可疑点预览：${selected.name || selected.id}`} extra={<Tag>{suspiciousPoints.length} 个</Tag>}>
            {suspiciousPoints.length ? (
              <Stack gap="xs">
                {suspiciousPoints.map((point, index) => {
                  const meta = metricMeta(point.metric);
                  const startMs = Date.parse(point.start_at);
                  const endMs = Date.parse(point.end_at);
                  const durationSec = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs ? Math.round((endMs - startMs) / 1000) : 0;
                  return (
                    <div key={`${point.metric}-${index}`} style={{ padding: "8px 10px", border: "1px solid #f0f0f0", borderRadius: 6, background: "#fff" }}>
                      <Space size={6} wrap>
                        <Tag color={SEVERITY_COLOR[point.severity] || "default"}>{AI_SEVERITY_LABEL[point.severity] || point.severity}</Tag>
                        <Text strong>{point.node_id ? `${point.node_id} · ` : ""}{meta.label}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>{point.metric}</Text>
                        <Text>峰值 {formatMetricValue(point.metric, point.peak_value)}</Text>
                        {point.start_at ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {formatPointTime(point.start_at)} ~ {formatPointTime(point.end_at)}{durationSec > 0 ? `（持续 ${durationSec}s）` : ""}
                          </Text>
                        ) : (
                          <Text type="secondary" style={{ fontSize: 12 }}>阈值告警（无采样窗口）</Text>
                        )}
                      </Space>
                      <div style={{ marginTop: 4 }}>
                        <Text type="secondary" style={{ fontSize: 12 }}>{point.reason}</Text>
                      </div>
                      {point.related_log_lines?.length ? (
                        <div style={{ marginTop: 6 }}>
                          <Text type="secondary" style={{ fontSize: 12 }}>关联日志（{point.related_log_lines.length} 条）：</Text>
                          {point.related_log_lines.map((line, lineIndex) => (
                            <div
                              key={lineIndex}
                              style={{ marginTop: 2, padding: "2px 6px", background: "#f8fafc", border: "1px solid #eef2f7", borderRadius: 4, fontFamily: "Consolas, monospace", fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-all" }}
                            >
                              {line}
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </Stack>
            ) : (
              <Text type="secondary">未检测到指标异常窗口（监控告警/尖峰/对齐日志均无命中）。</Text>
            )}
          </Card>
        ) : null}
      </Section>

      <AcceptanceVerdictSection record={selected || null} />

      <Section id="ai-step-run" title="执行评估" collapsible storageKey="ai-assessment-section-3">
        <FieldGrid columns={1}>
          <Field label="补充说明（可选）：传给模型的额外关注点">
            <TextArea
              rows={2}
              value={extraNotes}
              placeholder="例如：重点关注控制面接口在高并发下的延迟劣化；本次被测节点 svc-a 部署了网关与业务两套服务。"
              onChange={(event) => setExtraNotes(event.target.value)}
            />
          </Field>
        </FieldGrid>
        <Text type="secondary" style={{ display: "block", marginTop: 8, fontSize: 12 }}>
          {selected
            ? `将分析「${selected.name || selected.id}」，含 ${suspiciousPoints.length} 个可疑点；结果写入该记录，可随时回看。`
            : "在上一步勾选一条记录后即可开始。"}
        </Text>
        {diagLog.length ? (
          <div style={{ marginTop: 10, padding: "8px 12px", background: "#f8fafc", border: "1px solid #e4e7ec", borderRadius: 6 }}>
            {diagLog.map((line, index) => (
              <div key={index}>
                <Text type="secondary" style={{ fontSize: 12 }}>{line}</Text>
              </div>
            ))}
          </div>
        ) : null}
        {analysisError ? (
          <Alert style={{ marginTop: 12 }} type="error" showIcon message="分析失败" description={analysisError} />
        ) : null}
      </Section>

      <Modal
        title="深度排查 · 采集授权"
        open={Boolean(pendingDiag?.action)}
        onCancel={() => handleDiagDecision(false)}
        footer={[
          <Button key="deny" onClick={() => handleDiagDecision(false)}>拒绝</Button>,
          <Button key="approve" type="primary" onClick={() => handleDiagDecision(true)}>批准执行</Button>
        ]}
      >
        {pendingDiag?.action ? (
          <Stack gap="xs">
            <Space wrap>
              <Tag color="orange">{pendingDiag.action.tool}</Tag>
              <Text strong>{pendingDiag.action.summary}</Text>
            </Space>
            <div>
              <Text type="secondary">目标执行端：</Text>
              <Text code>{pendingDiag.action.target}</Text>
            </div>
            <div>
              <Text type="secondary">将执行（只读）：</Text>
              <Text code style={{ whiteSpace: "pre-wrap" }}>{pendingDiag.action.command}</Text>
            </div>
            <div>
              <Text type="secondary">模型申请理由：</Text>
              <Text>{pendingDiag.action.reason}</Text>
            </div>
            <Alert type="warning" showIcon message="风险说明" description={pendingDiag.action.risk} />
            <Text type="secondary" style={{ fontSize: 12 }}>
              拒绝后模型将基于已有证据继续分析，不会重复请求同一工具。采集输出经脱敏后才会发给 LLM。
            </Text>
            <Alert
              type="info"
              showIcon
              message="批准一次即可"
              description="本次排查中，后续纯只读采集（不修改任何配置、数据、进程）将自动执行并在日志中留痕，不再逐条弹框；任何非只读操作仍会单独询问。"
            />
          </Stack>
        ) : null}
      </Modal>

      {display ? (
      <Section
        title="分析结论"
        collapsible
        storageKey="ai-assessment-section-4"
        extra={
          <Space>
            {display.meta.model ? <Tag>模型 {display.meta.model}</Tag> : null}
            {display.meta.knowledge_docs?.length ? <Tag color="purple">知识库 {display.meta.knowledge_docs.length} 篇</Tag> : null}
            <Tag color={AI_CONFIDENCE_LABEL[display.report.confidence] === "高" ? "green" : "default"}>
                置信度 {AI_CONFIDENCE_LABEL[display.report.confidence] || display.report.confidence}
              </Tag>
              <Tag color={display.report.data_quality === "complete" ? "green" : "orange"}>
                数据 {AI_DATA_QUALITY_LABEL[display.report.data_quality] || display.report.data_quality}
              </Tag>
            </Space>
          }
        >
          {display.meta.truncated || display.meta.omitted_sections?.length ? (
            <Alert
              style={{ marginBottom: 12 }}
              type="warning"
              showIcon
              message="上下文经过裁剪"
              description={`为控制长度，以下章节未进入模型上下文：${(display.meta.omitted_sections || []).join("、") || "部分内容截断"}。结论的完整性受限，已在局限中说明。`}
            />
          ) : null}
          {(display.meta.warnings || []).length ? (
            <Alert
              style={{ marginBottom: 12 }}
              type="warning"
              showIcon
              message={`校验提示（${display.meta.warnings!.length}）`}
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {display.meta.warnings!.map((warning, index) => <li key={index}>{warning}</li>)}
                </ul>
              }
            />
          ) : null}
          {aiReportSections(display.report, {
            includeMeta: true,
            model: display.meta.model,
            analyzedAt: display.meta.analyzed_at
          }).map((section) => (
            <div key={section.key} style={{ marginBottom: 16 }}>
              <Text strong>{section.title}</Text>
              <div style={{ marginTop: 4 }}>
                {section.key === "findings"
                  ? chunkFindings(section.lines).map((finding, index) => (
                    <Card key={index} size="small" style={{ marginBottom: 8 }}>
                      {finding.map((line, lineIndex) => {
                        if (lineIndex === 0) {
                          const match = /^\[(.+?)\]\s*(.*)$/.exec(line);
                          return (
                            <div key={lineIndex}>
                              {match ? <Tag color={SEVERITY_COLOR[match[1]] || "default"}>{match[1]}</Tag> : null}
                              <Text strong>{match ? match[2] : line}</Text>
                            </div>
                          );
                        }
                        if (line.startsWith("  证据：")) {
                          return (
                            <div key={lineIndex}>
                              <Text type="secondary" style={{ fontSize: 12 }}>{line}</Text>
                            </div>
                          );
                        }
                        return (
                          <Paragraph key={lineIndex} style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>
                            <Text type={line.startsWith("  ") ? undefined : "secondary"}>{line.trim()}</Text>
                          </Paragraph>
                        );
                      })}
                    </Card>
                  ))
                  : section.lines.map((line, index) => (
                    <Paragraph key={index} style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>
                      <Text>{line}</Text>
                    </Paragraph>
                  ))}
              </div>
            </div>
          ))}
          <Alert
            type="info"
            showIcon
            message="红线提示"
            description="以上为 LLM 基于真实证据的诊断参考，不构成验收判定；验收结论请以目标验收页与报告中的规则引擎评估为准。"
          />
        </Section>
      ) : null}

      <Section
        id="ai-step-report"
        title="生成报告"
        collapsible
        storageKey="ai-assessment-section-5"
        extra={
          <Space wrap>
            {template ? <Tag color="green">模板 {template.sections.length} 个章节</Tag> : <Tag>未上传模板</Tag>}
            <Tag>已选 {checkedIds.length} 条记录</Tag>
            {hasDraft ? <Tag color="orange">有本地草稿</Tag> : null}
            <Button size="small" icon={<FileTextOutlined />} onClick={() => templateInputRef.current?.click()}>
              上传报告模板
            </Button>
            <Button size="small" danger disabled={!hasDraft || generating} onClick={discardDraft}>
              丢弃草稿
            </Button>
          </Space>
        }
      >
        <input
          ref={templateInputRef}
          type="file"
          accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          style={{ display: "none" }}
          onChange={(event) => {
            void handleTemplateFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <Alert
          type="info"
          showIcon
          message="按公司报告模板逐节生成，导出可直接交付的 .docx"
          description="模板的标题层级、编号、样式与页眉页脚原样保留；正文按所选模式替换或追加。表格数字与曲线图全部来自压测实测数据（由程序生成，不经过模型），验收结论由规则引擎给出，AI 只写叙述。"
        />
        {templateError ? (
          <Alert style={{ marginTop: 12 }} type="error" showIcon message="模板解析失败" description={templateError} />
        ) : null}
        <FieldGrid columns={2}>
          <Field label="并发生成章节数" hint="越高整体越快，但本地单并发端点无收益、云端可能触发限流；不影响总结类章节（按顺序收敛全文）">
            <Select
              size="small"
              value={reportConcurrency}
              options={[1, 2, 3, 4].map((value) => ({ value, label: `${value} 节` }))}
              onChange={(value: number) => {
                setReportConcurrencyState(value);
                saveReportConcurrency(value);
              }}
            />
          </Field>
          <Field label="贯穿全文的补充要求（可选）">
            <TextArea
              rows={2}
              value={reportNotes}
              placeholder="例如：被测版本 v1.1.0；报告面向客户交付，避免内部术语。"
              onChange={(event) => setReportNotes(event.target.value)}
            />
          </Field>
        </FieldGrid>
        <Text type="secondary" style={{ fontSize: 12, display: "block", marginTop: 4 }}>
          报告数据源即「选择压测记录」中勾选的 {checkedIds.length} 条记录，按专项自动映射到各章节，可在下方表格逐节改选。
          生成时每完成一节自动存草稿，程序意外关闭后重新上传同一份模板即可续写。
        </Text>

        {overselectedSections.length ? (
          <Alert
            style={{ marginTop: 12 }}
            type="warning"
            showIcon
            message={`${overselectedSections.length} 个章节的数据源包含未勾选的记录`}
            description={`${overselectedSections.map((section) => section.title).join("、")}：生成与导出以章节自己的数据源为准，与顶部「已选 N 条」不一致。如需统一，请在上表「数据源」列改选。`}
          />
        ) : null}
        {reportSections.length ? (
          <Table
            rowKey="id"
            size="small"
            style={{ marginTop: 12 }}
            columns={reportSectionColumns}
            dataSource={reportSections}
            pagination={{ pageSize: 6, showSizeChanger: false }}
          />
        ) : (
          <div style={{ marginTop: 16 }}>
            <EmptyGuide
              icon={<FileTextOutlined />}
              title="还没有上传报告模板"
              reason="上传一份公司 .docx 报告模板后，页面会按模板的标题层级拆出章节，并把压测数据自动映射到对应章节；正文由 AI 撰写，表格与曲线由程序从实测数据生成。"
              actions={
                <Button type="primary" icon={<FileTextOutlined />} onClick={() => templateInputRef.current?.click()}>
                  上传报告模板
                </Button>
              }
              preview={[
                { label: "章节清单", hint: "按模板标题拆分，可逐节改选数据源" },
                { label: "逐节生成", hint: "每完成一节自动存草稿" },
                { label: "导出 Word", hint: "样式与页眉页脚原样保留" }
              ]}
            />
          </div>
        )}

        <div style={{ marginTop: 12 }}>
          <ActionBar
            primary={
              <>
                <Button
                  type="primary"
                  loading={generating}
                  disabled={generating || !reportSections.length || !configured || !checkedIds.length}
                  onClick={() => generateSections(reportSections.map((section) => section.id), { skipDone: true })}
                >
                  生成未完成章节
                </Button>
                <Button
                  icon={<FileTextOutlined />}
                  loading={exporting}
                  disabled={!template || !captionedSections().some((item) => item.blocks.length)}
                  onClick={() => void handleExportWord()}
                >
                  生成 Word
                </Button>
                {generating ? <Button danger onClick={cancelGenerate}>取消</Button> : null}
              </>
            }
            note={
              !configured
                ? "请先完成 LLM 配置"
                : !checkedIds.length
                  ? "未选择记录：先在上方勾选一条压测记录"
                  : Object.values(sectionStates).some((state) => state.status === "error")
                    ? "有章节生成失败，可点右侧「重试失败章节」"
                    : undefined
            }
            secondary={
              Object.values(sectionStates).some((state) => state.status === "error") ? (
                <Button
                  loading={generating}
                  disabled={generating || !configured}
                  onClick={() => generateSections(Object.entries(sectionStates).filter(([, state]) => state.status === "error").map(([id]) => id))}
                >
                  重试失败章节
                </Button>
              ) : undefined
            }
          />
        </div>

        {generating ? (
          <Progress
            style={{ marginTop: 12 }}
            percent={genProgress.total ? Math.round((genProgress.done / genProgress.total) * 100) : 0}
            status="active"
            format={() => `第 ${genProgress.done}/${genProgress.total} 节`}
          />
        ) : null}
        {genTokens.prompt || genTokens.completion ? (
          <div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              本轮累计 token：输入 {genTokens.prompt} / 输出 {genTokens.completion}
            </Text>
          </div>
        ) : null}
        {reportError ? <Alert style={{ marginTop: 12 }} type="warning" showIcon message={reportError} /> : null}
        {draftSaveFailed ? (
          <Alert
            style={{ marginTop: 12 }}
            type="warning"
            showIcon
            message="本地草稿保存失败（浏览器存储空间已满）"
            description="程序崩溃或被关闭时，已生成章节会丢失。请先「生成 Word」导出，或减少单次参与报告的记录数后重试。"
          />
        ) : null}

        {captioned
          .filter((item) => item.blocks.length || sectionStates[item.section.id]?.status === "error")
          .map(({ section, blocks }) => (
            <ReportSectionCard
              key={section.id}
              section={section}
              state={sectionStates[section.id]}
              blocks={blocks}
              figuresForRecordId={stableFiguresFor}
              onSaveEdits={saveSectionEdits}
              onRestoreEdits={restoreSectionEdits}
            />
          ))}
      </Section>

      <ActionBar
        sticky
        primary={
          <>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={analyzing}
              disabled={!selected || !configured || diagBusy}
              onClick={handleAnalyze}
            >
              {analyzing ? "分析中（约 30-90 秒）..." : "开始智能评估"}
            </Button>
            <Button
              icon={<SafetyCertificateOutlined />}
              loading={diagBusy}
              disabled={!selected || !configured || analyzing}
              onClick={handleDiagStart}
            >
              {diagBusy ? "排查进行中..." : "深度排查"}
            </Button>
          </>
        }
        note={
          !configured ? (
            <Text type="danger">请先完成 LLM 配置</Text>
          ) : selected ? (
            `将分析「${selected.name || selected.id}」，含 ${suspiciousPoints.length} 个可疑点`
          ) : (
            "在「选择压测记录」勾选一条记录后即可开始"
          )
        }
        secondary={
          <Button
            type="link"
            onClick={() => document.getElementById("ai-step-report")?.scrollIntoView({ behavior: "smooth", block: "start" })}
          >
            去生成报告
          </Button>
        }
      />
    </Stack>
  );
}

/**
 * 单节预览卡片。memo + 可收起：生成过程中每完成一节都会触发一次列表更新，
 * 若整页重渲染，所有已完成章节内联的大图会被反复重建，章节越多页面越卡、
 * 内存涨得越快（曾经把 WebView 直接撑到关掉）。收起后不再渲染正文与图表。
 */
const ReportSectionCard = memo(function ReportSectionCard({
  section,
  state,
  blocks,
  figuresForRecordId,
  onSaveEdits,
  onRestoreEdits
}: {
  section: ReportSectionSpec;
  state?: SectionState;
  blocks: ReportBlock[];
  figuresForRecordId: (recordId: string) => ReportFigure[];
  onSaveEdits: (sectionId: string, blocks: ReportBlock[]) => void;
  onRestoreEdits: (sectionId: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ReportBlock[]>(blocks);
  const warnings = state?.result?.warnings || [];
  const edited = Boolean(state?.editedBlocks?.length);
  const hasParagraph = blocks.some((block) => block.type === "paragraph");

  const startEdit = () => {
    setDraft(blocks.map((block) => ({ ...block })));
    setCollapsed(false);
    setEditing(true);
  };
  const saveEdit = () => {
    const cleaned = draft.filter((block) => block.type !== "paragraph" || (block.text || "").trim());
    if (!cleaned.some((block) => block.type === "paragraph")) {
      message.warning("至少保留一段正文");
      return;
    }
    onSaveEdits(section.id, cleaned);
    setEditing(false);
  };
  const blockLockedHint = (block: ReportBlock) =>
    block.type === "table"
      ? `表格（${block.headers?.length || 0} 列 × ${block.rows?.length || 0} 行，数据由实测生成，不可编辑）`
      : block.type === "figure"
        ? "曲线图（由实测数据生成，不可编辑）"
        : "框图（由实测数据生成，不可编辑）";

  return (
    <Card
      size="small"
      style={{ marginTop: 12 }}
      title={
        <Space size={6} wrap>
          <Text strong>{section.title}</Text>
          <Tag>{section.id}</Tag>
          {sectionStatusTag(state)}
        </Space>
      }
      extra={
        <Space size={6} wrap>
          {state?.result?.data_quality ? (
            <Tag color={state.result.data_quality === "complete" ? "green" : "orange"}>
              数据 {AI_DATA_QUALITY_LABEL[state.result.data_quality] || state.result.data_quality}
            </Tag>
          ) : null}
          {editing ? (
            <>
              <Button size="small" type="primary" onClick={saveEdit}>保存</Button>
              <Button size="small" onClick={() => setEditing(false)}>取消</Button>
            </>
          ) : (
            <>
              <Button size="small" disabled={!hasParagraph} onClick={startEdit}>
                {edited ? "继续编辑" : "编辑正文"}
              </Button>
              {edited ? (
                <Button size="small" onClick={() => onRestoreEdits(section.id)}>还原 AI 原文</Button>
              ) : null}
            </>
          )}
          <Button size="small" type="text" onClick={() => setCollapsed((value) => !value)}>
            {collapsed ? "展开" : "收起"}
          </Button>
        </Space>
      }
    >
      {state?.error ? (
        <Alert style={{ marginBottom: 8 }} type="error" showIcon message="本节生成失败" description={state.error} />
      ) : null}
      {warnings.length && !collapsed && !editing ? (
        <Alert
          style={{ marginBottom: 8 }}
          type="warning"
          showIcon
          message={`校验提示（${warnings.length}）`}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          }
        />
      ) : null}
      {editing ? (
        <Stack gap="xs">
          {draft.map((block, index) =>
            block.type === "paragraph" ? (
              <div key={index}>
                <TextArea
                  rows={3}
                  value={block.text || ""}
                  onChange={(event) =>
                    setDraft((prev) => prev.map((item, position) => (position === index ? { ...item, text: event.target.value } : item)))
                  }
                />
                <div style={{ marginTop: 2 }}>
                  <Button size="small" type="text" danger onClick={() => setDraft((prev) => prev.filter((_, position) => position !== index))}>
                    删除本段
                  </Button>
                </div>
              </div>
            ) : (
              <Text key={index} type="secondary" style={{ fontSize: 12 }}>{blockLockedHint(block)}</Text>
            )
          )}
          <Button size="small" onClick={() => setDraft((prev) => [...prev, { type: "paragraph", text: "" }])}>
            添加段落
          </Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            表格与图表由实测数据程序生成，不可编辑；如需更正数据请重新生成对应记录。
          </Text>
        </Stack>
      ) : blocks.length && !collapsed ? (
        <ReportBlocksPreview blocks={blocks} figureSvg={(block) => figureSvgForBlock(block, figuresForRecordId)} />
      ) : null}
    </Card>
  );
});

function figureSvgForBlock(block: ReportBlock, figuresForRecordId: (recordId: string) => ReportFigure[]): string {
  if (block.type === "diagram") {
    return buildDiagramSvg({ layers: block.layers || [], nodes: block.nodes || [], edges: block.edges || [] });
  }
  if (block.type !== "figure") return "";
  const parsed = parsePictureBlockId(block.block_id || "");
  if (!parsed) return "";
  return figuresForRecordId(parsed.recordId).find((figure) => figure.id === parsed.baseId)?.svg || "";
}

/**
 * 面板预览：直接内联 SVG，不走光栅化（导出时才转 PNG），所以预览秒开。
 */
function ReportBlocksPreview({ blocks, figureSvg }: { blocks: ReportBlock[]; figureSvg: (block: ReportBlock) => string }) {
  return (
    <Stack gap="xs">
      {blocks.map((block, index) => {
        if (block.type === "table" && block.headers?.length && block.rows?.length) {
          const headers = block.headers;
          return (
            <div key={index}>
              {block.caption ? <Text strong>{block.caption}</Text> : null}
              <Table
                size="small"
                rowKey={(_row, position) => String(position ?? 0)}
                columns={headers.map((header, position) => ({
                  title: header,
                  key: `c${position}`,
                  render: (_: unknown, row: string[]) => row[position] ?? ""
                }))}
                dataSource={block.rows}
                pagination={block.rows.length > 20 ? { pageSize: 20, showSizeChanger: false } : false}
                scroll={{ x: "max-content" }}
              />
            </div>
          );
        }
        if (block.type === "figure" || block.type === "diagram") {
          const svg = figureSvg(block);
          return (
            <div key={index}>
              {block.caption ? <Text strong>{block.caption}</Text> : null}
              {svg ? (
                <div style={{ maxWidth: "100%", overflowX: "auto" }} dangerouslySetInnerHTML={{ __html: svg }} />
              ) : (
                <Text type="secondary">图片暂不可用（缺少对应记录的图表数据）</Text>
              )}
            </div>
          );
        }
        return (
          <Paragraph key={index} style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>
            <Text>{block.text}</Text>
            {block.evidence_refs?.length ? (
              <div>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  证据：{block.evidence_refs.join("、")}
                </Text>
              </div>
            ) : null}
          </Paragraph>
        );
      })}
    </Stack>
  );
}

/** 受限并发地执行任务列表：用于互不依赖的章节；失败或取消只影响各自的 worker。 */
async function runLimited(ids: string[], limit: number, signal: AbortSignal, worker: (id: string) => Promise<void>) {
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, ids.length)) }, async () => {
    while (cursor < ids.length) {
      if (signal.aborted) return;
      const id = ids[cursor];
      cursor += 1;
      await worker(id);
    }
  });
  await Promise.all(runners);
}

/** 摘要按章节在模板中的先后排序，保证总结类章节看到的是有先后的上下文。 */
function sortPriors(prior: PriorSection[], sections: ReportSectionSpec[]): PriorSection[] {
  const order = new Map(sections.map((section, index) => [section.id, index]));
  return [...prior].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

/** Promise 化的 Modal.confirm：重新生成覆盖手工修改等场景要先等用户拍板。 */
function confirmAsync(content: string): Promise<boolean> {
  return new Promise((resolve) => {
    Modal.confirm({
      title: "确认",
      content,
      okText: "继续",
      cancelText: "取消",
      onOk: () => resolve(true),
      onCancel: () => resolve(false)
    });
  });
}

function freshSectionStates(template: ParsedTemplate): Record<string, SectionState> {
  const initial: Record<string, SectionState> = {};
  for (const section of template.sections) {
    initial[section.id] = { status: "pending", recordIds: [], mode: section.fixed ? "keep" : "replace" };
  }
  return initial;
}

function sameIdSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((id, index) => id === b[index]);
}

function sectionStatusTag(state?: SectionState) {
  switch (state?.status) {
    case "running":
      return <Tag color="blue">生成中</Tag>;
    case "done":
      return state?.editedBlocks?.length ? <Tag color="gold">已编辑</Tag> : <Tag color="green">已生成</Tag>;
    case "error":
      return <Tag color="red">失败</Tag>;
    default:
      return <Tag>待生成</Tag>;
  }
}

function chunkFindings(lines: string[]): string[][] {
  const findings: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith("[")) {
      if (current.length) findings.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length) findings.push(current);
  return findings;
}
