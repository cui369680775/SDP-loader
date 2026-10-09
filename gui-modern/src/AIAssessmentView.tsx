import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AutoComplete, Button, Card, Empty, Input, message, Modal, Progress, Select, Space, Spin, Switch, Table, Tag, Typography } from "antd";
import { FileTextOutlined, RobotOutlined, SafetyCertificateOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import {
  authorizeDiagAction,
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
import { FieldGrid, Field, Section, Stack } from "./ui/Layout";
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
import { buildDiagramSvg } from "./reportDiagram";
import { diagramBlockSpecs, figureBlockSpecs, parsePictureBlockId, rasterizeSvgToPng } from "./reportFigures";

const { Text, Paragraph } = Typography;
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
  const { managerBase, history, setHistory, buildHistoryReportInput } = useAppShellJmxV5Context();
  const [config, setConfig] = useState<LLMConfig>({ base_url: "", model: "" });
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKeySet, setApiKeySet] = useState(false);
  const [configLoading, setConfigLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testing, setTesting] = useState(false);
  const [selectedId, setSelectedId] = useState("");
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
  const [template, setTemplate] = useState<ParsedTemplate | null>(null);
  const [templateError, setTemplateError] = useState("");
  const [reportRecordIds, setReportRecordIds] = useState<string[]>([]);
  const [sectionStates, setSectionStates] = useState<Record<string, SectionState>>({});
  const [generating, setGenerating] = useState(false);
  const [genProgress, setGenProgress] = useState({ done: 0, total: 0 });
  const [reportError, setReportError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [reportNotes, setReportNotes] = useState("");
  const reportAbortRef = useRef<AbortController | null>(null);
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
    fetchLLMConfig(managerBase)
      .then((response) => {
        if (cancelled) return;
        setConfig(response.config || { base_url: "", model: "" });
        setApiKeySet(Boolean(response.api_key_set));
        setApiKeyInput("");
      })
      .catch((error) => {
        if (!cancelled) message.error(`LLM 配置加载失败：${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [managerBase]);

  useEffect(() => {
    if (!selectedId && records.length) setSelectedId(records[0].id);
  }, [records, selectedId]);

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const response = await saveLLMConfig(managerBase, { ...config, api_key: apiKeyInput });
      setConfig(response.config || config);
      setApiKeySet(Boolean(response.api_key_set));
      setApiKeyInput("");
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
    try {
      // /api/analysis/test 走的是服务端已保存的配置：先把手头的 Base URL/Key 存下去，
      // 否则刚填未保存的值测的还是旧配置（api_key 传空时服务端保留原密钥）。
      let savedConfig: LLMConfig;
      try {
        const saved = await saveLLMConfig(managerBase, { ...config, base_url: config.base_url.trim(), api_key: apiKeyInput });
        savedConfig = saved.config || { ...config, api_key: "" };
        setConfig(savedConfig);
        setApiKeySet(Boolean(saved.api_key_set));
        setApiKeyInput("");
      } catch (error) {
        message.error(`配置保存失败：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      const response = await testLLMConnection(managerBase);
      const models = (response.models || []).map((item) => String(item || "").trim()).filter(Boolean);
      setModelOptions(models);
      if (models.length) {
        const picked = savedConfig.model || models[0];
        if (picked && picked !== savedConfig.model) {
          // 自动补选的模型要落盘，否则服务端仍认为未配置，生成入口照样不可用
          const saved = await saveLLMConfig(managerBase, { ...savedConfig, model: picked, api_key: "" });
          const nextConfig = { ...(saved.config || savedConfig), model: picked };
          setConfig(nextConfig);
          setApiKeySet(Boolean(saved.api_key_set));
          message.success(`连接测试通过：${response.message || "连通正常"}，已获取 ${models.length} 个可用模型，已自动选择并保存「${picked}」`);
        } else {
          message.success(`连接测试通过：${response.message || "连通正常"}，已获取 ${models.length} 个可用模型，请在下拉中选择`);
        }
      } else {
        message.success(`连接测试通过：${response.message || "连通正常"}（端点未返回模型列表，可手动输入模型名称）`);
      }
    } catch (error) {
      message.error(`连接测试失败：${error instanceof Error ? error.message : String(error)}`);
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
      });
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
    setDiagLog(["发起深度排查：LLM 可在你逐条授权后于执行端做只读采集…"]);
    try {
      const points = extractSuspiciousPoints(selected);
      diagPointsRef.current = points;
      const resp = await startDiagAnalysis(managerBase, {
        record_id: selected.id,
        suspicious_points: points,
        extra_notes: extraNotes.trim()
      });
      handleDiagResponse(resp);
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : String(error));
    } finally {
      setDiagBusy(false);
    }
  };

  const handleDiagDecision = async (approve: boolean) => {
    const current = pendingDiag;
    if (!current?.session_id) return;
    setPendingDiag(null);
    setDiagBusy(true);
    setDiagLog((prev) => [...prev, approve ? "→ 已授权，执行只读采集…" : "→ 已拒绝该采集请求，模型将基于已有证据继续"]);
    try {
      const resp = await authorizeDiagAction(managerBase, current.session_id, approve);
      handleDiagResponse(resp);
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : String(error));
    } finally {
      setDiagBusy(false);
    }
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
    () => reportRecordIds.map((id) => records.find((record) => record.id === id)).filter((record): record is RunHistoryRecord => Boolean(record)),
    [reportRecordIds, records]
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
      return changed ? next : prev;
    });
  }, [template, reportRecords]);

  const updateSectionState = (sectionId: string, patch: Partial<SectionState>) => {
    setSectionStates((prev) => {
      const defaults: SectionState = { status: "pending", recordIds: [], mode: "replace" };
      return { ...prev, [sectionId]: { ...defaults, ...prev[sectionId], ...patch } };
    });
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
      const initial: Record<string, SectionState> = {};
      for (const section of parsed.sections) {
        initial[section.id] = { status: "pending", recordIds: [], mode: section.fixed ? "keep" : "replace" };
      }
      figureCacheRef.current = new Map();
      setTemplateBytes(bytes);
      setTemplate(parsed);
      setSectionStates(initial);
      setReportError("");
      message.success(`模板已解析：识别到 ${parsed.sections.length} 个章节`);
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

  const generateSections = async (targets: string[]) => {
    if (!template) return;
    if (!reportRecordIds.length) {
      message.warning("请先选择参与报告的压测记录");
      return;
    }
    const queue = targets.filter((id) => {
      const section = template.sections.find((item) => item.id === id);
      return Boolean(section && isGeneratable(section));
    });
    if (!queue.length) {
      message.warning("没有可生成的章节");
      return;
    }
    setGenerating(true);
    setReportError("");
    setGenProgress({ done: 0, total: queue.length });
    const controller = new AbortController();
    reportAbortRef.current = controller;
    const prior: PriorSection[] = [];

    try {
      for (let index = 0; index < queue.length; index++) {
        const sectionId = queue[index];
        const section = template.sections.find((item) => item.id === sectionId)!;
        const state = sectionStatesRef.current[sectionId];
        const recordIds = state?.recordIds?.length ? state.recordIds : reportRecordIds;
        updateSectionState(sectionId, { status: "running", error: undefined });
        try {
          const payload: ReportSectionPayload = {
            record_ids: recordIds,
            suspicious_points: Object.fromEntries(recordIds.map((id) => [id, extractSuspiciousPoints(records.find((item) => item.id === id) || ({ id } as RunHistoryRecord))])),
            section: { id: section.id, title: section.title, level: section.level, guidance: section.guidance || "" },
            prior_sections: carriesPrior(section) && prior.length ? prior : undefined,
            available_blocks: availableBlocksFor(recordIds),
            extra_notes: reportNotes.trim() || undefined
          };
          const response = await runReportSection(managerBase, payload, controller.signal);
          updateSectionState(sectionId, { status: "done", result: response, error: undefined });
          if (response.digest) prior.push({ id: section.id, title: section.title, digest: response.digest });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          if (controller.signal.aborted) {
            updateSectionState(sectionId, { status: "pending" });
            setReportError("已取消本次生成");
            break;
          }
          updateSectionState(sectionId, { status: "error", error: detail });
        }
        setGenProgress((prev) => ({ ...prev, done: index + 1 }));
      }
    } finally {
      reportAbortRef.current = null;
      setGenerating(false);
    }
  };

  const cancelGenerate = () => reportAbortRef.current?.abort();

  /**
   * 图/表按模板自身的编号层级（"5.1" → 第 5 章）重新编号，返回值同时是
   * 预览与导出的唯一来源，避免两处编号不一致。
   */
  const captionedSections = (): CaptionedSection[] =>
    captionWithNumbers(
      reportSections,
      Object.fromEntries(reportSections.map((section) => [section.id, blocksOf(sectionStates[section.id])]))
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
      const blob = await fillTemplate(templateBytes, template, payload, images);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      await downloadBlob(`${template.fileName.replace(/\.docx$/i, "")}-生成-${stamp}.docx`, blob);
    } catch (error) {
      message.error(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setExporting(false);
    }
  };

  const columns = [
    {
      title: "任务名称",
      dataIndex: "name",
      key: "name",
      width: 220,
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
      width: 110,
      render: (_: unknown, record: RunHistoryRecord) => DOMAIN_LABEL[record.domain || ""] || record.domain || "-"
    },
    {
      title: "状态",
      key: "status",
      width: 90,
      render: (_: unknown, record: RunHistoryRecord) => record.status || "-"
    },
    {
      title: "完成时间",
      key: "finishedAt",
      width: 170,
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
      width: 230,
      render: (_: unknown, record: RunHistoryRecord) => {
        const evidence = recordEvidence(record);
        const points = record.aiAnalysis?.suspicious_points?.length ?? extractSuspiciousPoints(record).length;
        return (
          <Space size={4} wrap>
            <Tag color={evidence.hasResult ? "blue" : "default"}>{evidence.hasResult ? "结果" : "无结果"}</Tag>
            <Tag color={evidence.hasMonitoring ? "blue" : "default"}>{evidence.hasMonitoring ? "监控" : "无监控"}</Tag>
            <Tag color={evidence.hasAssessment ? "blue" : "default"}>{evidence.hasAssessment ? "规则评估" : "无评估"}</Tag>
            <Tag color={evidence.hasLogs ? "blue" : "default"}>{evidence.hasLogs ? "日志" : "无日志"}</Tag>
            {points > 0 ? <Tag color="orange">{points} 可疑点</Tag> : null}
          </Space>
        );
      }
    },
    {
      title: "分析时间",
      key: "analyzedAt",
      width: 170,
      render: (_: unknown, record: RunHistoryRecord) =>
        record.aiAnalysis ? String(record.aiAnalysis.analyzed_at || "").replace("T", " ").slice(0, 19) : "-"
    }
  ];

  const sectionStatusTag = (state?: SectionState) => {
    switch (state?.status) {
      case "running":
        return <Tag color="blue">生成中</Tag>;
      case "done":
        return <Tag color="green">已生成</Tag>;
      case "error":
        return <Tag color="red">失败</Tag>;
      default:
        return <Tag>待生成</Tag>;
    }
  };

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

      <Section title="1. LLM 接入配置" extra={
        <Space>
          <Tag color={configured ? "green" : "red"}>{configured ? "已配置" : "未配置"}</Tag>
          <Button size="small" onClick={handleTestConnection} loading={testing} disabled={!config.base_url.trim() || configLoading}>测试连接</Button>
          <Button size="small" type="primary" onClick={handleSaveConfig} loading={savingConfig}>保存配置</Button>
        </Space>
      }>
        {configLoading ? (
          <Spin size="small" />
        ) : (
          <FieldGrid columns={3}>
            <Field label="Base URL（OpenAI 兼容，含 /v1）">
              <Input
                value={config.base_url}
                placeholder="http://127.0.0.1:11434/v1 或 https://api.deepseek.com/v1"
                onChange={(event) => setConfig({ ...config, base_url: event.target.value })}
              />
            </Field>
            {modelOptions.length > 0 ? (
              <Field label="模型名称（测试连接已获取可用列表）" hint="可下拉选择，也支持手动输入其它模型名">
                <AutoComplete
                  value={config.model}
                  options={[...new Set([config.model, ...modelOptions])].filter(Boolean).map((value) => ({ value }))}
                  placeholder="请选择或输入模型名称"
                  onChange={(value) => setConfig({ ...config, model: value })}
                  filterOption={(input, option) => String(option?.value || "").toLowerCase().includes(input.toLowerCase())}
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
              <Field label="模型名称" hint="点「测试连接」自动保存配置并拉取模型列表；也可直接手动输入">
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
        <Alert
          style={{ marginTop: 12 }}
          type="warning"
          showIcon
          message="数据出境说明（本页分析会将数据发往上方 Base URL 指向的 LLM 服务）"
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
      </Section>

      <Section title="2. 选择压测记录">
        <Alert
          style={{ marginBottom: 12 }}
          type="info"
          showIcon
          message="勾选要分析的记录（每项分析针对单条记录）"
          description="勾选框与行点击等效；切换勾选会清空上一次的分析展示。证据列标出该记录可用的结果/监控/规则评估/日志与自动检出的可疑点数量。"
        />
        <Table
          rowKey="id"
          size="small"
          columns={columns}
          dataSource={records}
          pagination={{ pageSize: 8, showSizeChanger: false }}
          rowSelection={{
            type: "checkbox",
            selectedRowKeys: selectedId ? [selectedId] : [],
            onSelect: (record, selected) => {
              // 单选语义：勾选即切换；取消勾选不释放选择（分析必须有目标记录）。
              if (selected) selectRecord(record as RunHistoryRecord);
            },
            getCheckboxProps: () => ({ name: "ai-analysis-record" })
          }}
          rowClassName={(record) => (record.id === selectedId ? "ant-table-row-selected" : "")}
          onRow={(record) => ({
            onClick: () => selectRecord(record)
          })}
          locale={{ emptyText: <Empty description="暂无历史记录，请先完成一次压测" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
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

      <Section title="3. 执行智能评估">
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
        <Space style={{ marginTop: 12 }} wrap>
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
            {diagBusy ? "排查进行中..." : "深度排查（逐条授权）"}
          </Button>
          {selected && !configured ? <Text type="danger">请先完成 LLM 配置</Text> : null}
          {selected && configured ? <Text type="secondary">将分析「{selected.name || selected.id}」，含 {suspiciousPoints.length} 个可疑点</Text> : null}
        </Space>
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
          </Stack>
        ) : null}
      </Modal>

      {display ? (
      <Section
        title="4. 分析结论"        extra={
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
        title="5. 模板化报告生成"
        extra={
          <Space wrap>
            {template ? <Tag color="green">模板 {template.sections.length} 个章节</Tag> : <Tag>未上传模板</Tag>}
            <Tag>已选 {reportRecordIds.length} 条记录</Tag>
            <Button size="small" icon={<FileTextOutlined />} onClick={() => templateInputRef.current?.click()}>
              上传报告模板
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
          <Field label="参与报告的压测记录" hint="按专项自动映射到各章节，可在下方逐节改选">
            <Select
              mode="multiple"
              allowClear
              value={reportRecordIds}
              options={recordOptions}
              placeholder="选择要写进报告的压测记录"
              onChange={(ids: string[]) => setReportRecordIds(ids)}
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
          <Empty style={{ marginTop: 16 }} description="上传 .docx 报告模板后，这里会列出可生成的章节" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        )}

        <Space style={{ marginTop: 12 }} wrap>
          <Button
            type="primary"
            loading={generating}
            disabled={!reportSections.length || !configured || !reportRecordIds.length}
            onClick={() => generateSections(reportSections.map((section) => section.id))}
          >
            逐节生成全部章节
          </Button>
          <Button
            loading={generating}
            disabled={!configured || !Object.values(sectionStates).some((state) => state.status === "error")}
            onClick={() => generateSections(Object.entries(sectionStates).filter(([, state]) => state.status === "error").map(([id]) => id))}
          >
            重试失败章节
          </Button>
          <Button danger onClick={cancelGenerate} disabled={!generating}>
            取消
          </Button>
          <Button
            icon={<FileTextOutlined />}
            loading={exporting}
            disabled={!template || !captionedSections().some((item) => item.blocks.length)}
            onClick={() => void handleExportWord()}
          >
            生成 Word
          </Button>
          {!configured ? <Text type="danger">请先完成 LLM 配置</Text> : null}
          {!reportRecordIds.length ? <Text type="secondary">未选择记录</Text> : null}
        </Space>

        {generating ? (
          <Progress
            style={{ marginTop: 12 }}
            percent={genProgress.total ? Math.round((genProgress.done / genProgress.total) * 100) : 0}
            status="active"
            format={() => `第 ${genProgress.done}/${genProgress.total} 节`}
          />
        ) : null}
        {reportError ? <Alert style={{ marginTop: 12 }} type="warning" showIcon message={reportError} /> : null}

        {captionedSections()
          .filter((item) => item.blocks.length || sectionStates[item.section.id]?.status === "error")
          .map(({ section, blocks }) => {
            const state = sectionStates[section.id];
            const warnings = state?.result?.warnings || [];
            return (
              <Card
                key={section.id}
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
                  state?.result?.data_quality ? (
                    <Tag color={state.result.data_quality === "complete" ? "green" : "orange"}>
                      数据 {AI_DATA_QUALITY_LABEL[state.result.data_quality] || state.result.data_quality}
                    </Tag>
                  ) : null
                }
              >
                {state?.error ? (
                  <Alert style={{ marginBottom: 8 }} type="error" showIcon message="本节生成失败" description={state.error} />
                ) : null}
                {warnings.length ? (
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
                {blocks.length ? (
                  <ReportBlocksPreview blocks={blocks} figureSvg={(block) => figureSvgForBlock(block, figuresForRecordId)} />
                ) : null}
              </Card>
            );
          })}
      </Section>
    </Stack>
  );
}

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
