import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Card, Checkbox, Input, InputNumber, Layout, Menu, Modal, Select, Space, Steps, Switch, Table, Tabs, Tag, Typography, message } from "antd";
import ReactECharts from "echarts-for-react";
import type { AppModel, BusinessInterface, InterfaceTemplate, ResultRow, ScenarioModel, ScenarioStep, WireGuardKeyStrategy } from "./types";
import { loadModel, saveModel } from "./storage";
import { JMX_DEFAULT_TEMPLATES } from "./defaults_jmx";
import type { JmxImportPreview } from "./jmx_import_v2";
import { parseJmxPreviewV2 } from "./jmx_import_v2";
import { parseDebugLogs, stringifyPretty } from "./debugLogParser";
import { explainBusinessError } from "./businessErrorHints";
import { downloadText } from "./download";
import { deleteAgentById, deleteManagerHistory, ensureLocalAgent, fetchBundleInfo, listAgents, listManagerHistory, proxyAgentRequest, refreshAgents, registerAgent, upsertManagerHistory, type Agent } from "./managerClient";
import { buildCsvReport, buildHtmlReport, buildJsonReport, type BusinessReportData, type ReportMeta } from "./reportExport";
import { buildLayeredResultRows, type LayeredResultRow } from "./resultGrouper";
import { mergeSummaries, parseSummaryObject, type SummaryFile } from "./resultParser";
import { appendTrendPoint, buildTrendPoint, deleteRunHistory, listRunHistory, saveRunHistory, updateRunHistory, type RunHistoryRecord, type TrendPoint } from "./runHistory";
import { clampPercent, isTerminalJobStatus, phaseFromJobs, splitConcurrency, type BusinessExecutionJob, type ExecutionJob, type RunPhase, type TunnelExecutionJob } from "./runJob";
import { buildCompositeScenarioContent, buildDebugScenarioContent, buildScenarioContent, extractTemplateRefs } from "./scenarioBuilder";
import { analyzeStepConfig, BUILTIN_VARIABLES, collectUpstreamVariables, inferBindingsForTemplate, uniqueStrings } from "./variablePlanner";
import { normalizeTunnelSummary, type TunnelSummary } from "./tunnelResult";
import { buildProjectTemplate, parseProjectTemplate } from "./projectTemplate";
import { appendBusinessTrendPoint, buildBusinessTrendPoint, businessAgentRows, businessFailureRows, businessGroupRows, businessOverview, mergeBusinessSummaries, type BusinessTrendPoint } from "./businessResult";

const { Sider, Content } = Layout;
const { Title, Text } = Typography;

type ViewKey = "environment" | "interfaces" | "scenario" | "run" | "result" | "report" | "agents" | "history";
type ResultSubView = "control" | "business" | "tunnel" | "raw";
type RunDomain = "control" | "business" | "tunnel" | "composite";
const APP_VERSION_LABEL = "业务层联调版";
const DEFAULT_PUBLIC_KEY = "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=";
const DEFAULT_WIREGUARD_PEER_PUBLIC_KEY = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=";
const EXPECTED_AGENT_VERSION = "0.4.0";

const CSV_CACHE_KEY = "quic-loader.csv-cache.v1";

type RemoteStartResponse = {
  job_id: string;
  status: string;
  command: string;
};

type RemoteStatusResponse = {
  job_id: string;
  status: string;
  exit_code: number;
  error?: string;
  output_dir: string;
  command: string;
  logs: string;
  log_lines?: number;
  log_tail?: number;
  log_trimmed?: boolean;
  summary_source?: string;
  summary?: any;
};

type DebugResult = {
  status: number;
  data: any;
  time: string;
} | null;

type BusinessDebugResult = {
  status: number;
  data: any;
  time: string;
  logs?: string;
} | null;

type TunnelSampleRow = TunnelSummary & {
  key: string;
  sampledAt: string;
  status: string;
  final?: boolean;
  jobId?: string;
};

type DebugStepView = {
  alias: string;
  templateId: string;
  name: string;
  method: string;
  path: string;
  bodyTemplate: string;
  dependsOn: string[];
  variableBindings: Array<{ from: string; to: string }>;
};

function move<T>(arr: T[], from: number, to: number): T[] {
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

async function ensureDesktopLocalServices(): Promise<void> {
  if (!(window as any).__TAURI_INTERNALS__) return;
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    await invoke("ensure_local_services");
  } catch (error) {
    throw new Error(
      `本地运行时启动失败：${(error as Error).message || String(error)}。请确认复制的是完整发布目录，且 tools 下包含 quic-agent-manager.exe、quic-remote-agent.exe、quic-loader.exe、business-loader.exe，并且 18081/18080 端口未被其他程序占用。`
    );
  }
}

async function checkDesktopDeliveryReadiness(): Promise<{ ready: boolean; root_dir: string; missing_bins: string[] } | null> {
  if (!(window as any).__TAURI_INTERNALS__) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke("check_delivery_readiness");
}

function fileNameFromPath(path: string): string {
  const p = path.replace(/\\/g, "/");
  const parts = p.split("/");
  return parts[parts.length - 1] || "users.csv";
}

function createWireGuardRunFields(model: AppModel) {
  return {
    wireguard_key_strategy: model.run.wireGuardKeyStrategy || "static",
    wireguard_peer_public_key: model.run.wireGuardPeerPublicKey?.trim() || DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
    wireguard_endpoint: model.run.wireGuardEndpoint?.trim() || ""
  };
}

function debugPayloadForDisplay(payload: any): any {
  const { csv_content: _csvContent, scenario_content: scenarioContent, ...rest } = payload || {};
  let scenario: any = scenarioContent;
  try {
    scenario = JSON.parse(String(scenarioContent || "{}"));
  } catch {
    scenario = scenarioContent;
  }
  return {
    ...rest,
    csv_content: _csvContent ? `[已加载 CSV，长度 ${String(_csvContent).length} 字符]` : "",
    scenario_content: scenario
  };
}

function normalizeImported(preview: JmxImportPreview, existing: InterfaceTemplate[], replaceTemplates: boolean): JmxImportPreview {
  const idMap = new Map<string, string>();
  const used = new Set<string>(replaceTemplates ? [] : existing.map((t) => t.id));
  const templates: InterfaceTemplate[] = [];
  for (const tpl of preview.templates) {
    let nextId = tpl.id;
    let idx = 2;
    while (used.has(nextId)) {
      nextId = `${tpl.id}_${idx}`;
      idx += 1;
    }
    used.add(nextId);
    idMap.set(tpl.id, nextId);
    templates.push({ ...tpl, id: nextId });
  }
  const aliasUsed = new Set<string>();
  const steps = preview.autoScenario.steps.map((step) => {
    const remappedId = idMap.get(step.templateId) || step.templateId;
    let alias = step.alias;
    let i = 2;
    while (aliasUsed.has(alias)) {
      alias = `${step.alias}_${i}`;
      i += 1;
    }
    aliasUsed.add(alias);
    return { ...step, templateId: remappedId, alias };
  });
  return { templates, autoScenario: { ...preview.autoScenario, steps } };
}

function shortTime(value: string): string {
  if (!value) return "-";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleTimeString();
}

function fixedNumber(value: unknown, digits = 2): string {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
}

function parseObjectText(text: string, fieldName: string): Record<string, any> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${fieldName} 必须是 JSON 对象`);
    }
    return parsed as Record<string, any>;
  } catch (error) {
    throw new Error(`${fieldName} JSON 格式错误: ${(error as Error).message}`);
  }
}

function safeUrlHostname(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

function businessMissingVarHint(name: string): string {
  const lower = name.toLowerCase();
  if (["username", "password", "code", "ipprivate", "ippublic", "devid", "agentversion"].includes(lower)) {
    return "通常来自 CSV 用户数据，请检查调试 CSV 或用户上下文。";
  }
  if (["token", "preticket", "sessionid", "publickey"].includes(lower)) {
    return "通常来自控制层登录链路，请先生成 user_contexts.jsonl 或检查控制层提取变量。";
  }
  return "可能来自上游业务接口响应提取变量，请检查业务场景顺序和上游接口的提取变量配置。";
}

function controlLatencyChartOption(points: TrendPoint[]) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["P95(ms)", "P99(ms)"], bottom: 0 },
    grid: { left: 44, right: 18, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), boundaryGap: false },
    yAxis: { type: "value", name: "ms" },
    series: [
      { name: "P95(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.p95), lineStyle: { width: 3 } },
      { name: "P99(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.p99), lineStyle: { width: 3 } }
    ]
  };
}

function controlThroughputChartOption(points: TrendPoint[], concurrency: number) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["TPS", "并发数"], bottom: 0 },
    grid: { left: 44, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "并发" }],
    series: [
      { name: "TPS", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.tps), lineStyle: { width: 3 } },
      { name: "并发数", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map(() => concurrency), lineStyle: { width: 2, type: "dashed" } }
    ]
  };
}

function tunnelThroughputChartOption(samples: TunnelSampleRow[]) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["发送 Mbps", "接收 Mbps"], bottom: 0 },
    grid: { left: 54, right: 18, top: 24, bottom: 44 },
    xAxis: { type: "category", data: samples.map((item) => item.final ? "最终" : shortTime(item.sampledAt)), boundaryGap: false },
    yAxis: { type: "value", name: "Mbps" },
    series: [
      { name: "发送 Mbps", type: "line", smooth: true, showSymbol: false, data: samples.map((item) => Number(item.sentMbps || 0)), lineStyle: { width: 3 } },
      { name: "接收 Mbps", type: "line", smooth: true, showSymbol: false, data: samples.map((item) => Number(item.receivedMbps || 0)), lineStyle: { width: 3 } }
    ]
  };
}

function tunnelLossChartOption(samples: TunnelSampleRow[]) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["丢包率(%)", "Jitter(ms)"], bottom: 0 },
    grid: { left: 54, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: samples.map((item) => item.final ? "最终" : shortTime(item.sampledAt)), boundaryGap: false },
    yAxis: [{ type: "value", name: "丢包率" }, { type: "value", name: "Jitter" }],
    series: [
      { name: "丢包率(%)", type: "line", smooth: true, showSymbol: false, data: samples.map((item) => item.lossPercent ?? null), lineStyle: { width: 3 } },
      { name: "Jitter(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: samples.map((item) => item.jitterMs ?? null), lineStyle: { width: 3 } }
    ]
  };
}

function businessThroughputChartOption(summary: any) {
  const scenarios = businessGroupRows(summary?.business_scenarios, "scenario").slice(0, 20);
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["RPS", "下载 Mbps", "上传 Mbps"], bottom: 0 },
    grid: { left: 54, right: 24, top: 24, bottom: 58 },
    xAxis: { type: "category", data: scenarios.map((item) => item.name) },
    yAxis: [{ type: "value", name: "RPS" }, { type: "value", name: "Mbps" }],
    series: [
      { name: "RPS", type: "bar", data: scenarios.map((item) => Number(item.rps.toFixed(2))) },
      { name: "下载 Mbps", type: "line", yAxisIndex: 1, smooth: true, data: scenarios.map((item) => Number(item.downloadMbps.toFixed(2))) },
      { name: "上传 Mbps", type: "line", yAxisIndex: 1, smooth: true, data: scenarios.map((item) => Number(item.uploadMbps.toFixed(2))) }
    ]
  };
}

function businessLatencyTrendChartOption(points: BusinessTrendPoint[]) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["P95(ms)", "P99(ms)", "失败数"], bottom: 0 },
    grid: { left: 54, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "ms" }, { type: "value", name: "失败" }],
    series: [
      { name: "P95(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.p95Ms), lineStyle: { width: 3 } },
      { name: "P99(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.p99Ms), lineStyle: { width: 3 } },
      { name: "失败数", type: "bar", yAxisIndex: 1, data: points.map((item) => item.fail) }
    ]
  };
}

function businessTrafficTrendChartOption(points: BusinessTrendPoint[]) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["业务RPS", "下载 Mbps", "上传 Mbps", "连接数"], bottom: 0 },
    grid: { left: 54, right: 54, top: 24, bottom: 54 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "RPS/Mbps" }, { type: "value", name: "连接" }],
    series: [
      { name: "业务RPS", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.rps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "下载 Mbps", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.downloadMbps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "上传 Mbps", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.uploadMbps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "连接数", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => item.maxConnections), lineStyle: { width: 2, type: "dashed" } }
    ]
  };
}

export default function AppShellJmxV5() {
  const [model, setModel] = useState<AppModel>(() => loadModel());
  const [view, setView] = useState<ViewKey>("run");
  const [runDomain, setRunDomain] = useState<RunDomain>("control");
  const [newScenarioName, setNewScenarioName] = useState("");
  const [newStepTemplateId, setNewStepTemplateId] = useState("");
  const [runOrder, setRunOrder] = useState<string[]>(model.scenarios.map((s) => s.id));
  const [runEnabled, setRunEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(model.scenarios.map((s) => [s.id, false])));
  const [rows, setRows] = useState<ResultRow[]>([]);
  const [summaryRaw, setSummaryRaw] = useState<any>(null);
  const [preview, setPreview] = useState<JmxImportPreview | null>(null);
  const [previewFileName, setPreviewFileName] = useState("");
  const [running, setRunning] = useState(false);
  const [runPhase, setRunPhase] = useState<RunPhase>("idle");
  const [execLog, setExecLog] = useState<string[]>([]);
  const [remoteJobId, setRemoteJobId] = useState("");
  const [remoteStatus, setRemoteStatus] = useState("");
  const [resultSource, setResultSource] = useState("");
  const [csvContent, setCsvContent] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(CSV_CACHE_KEY) || "{}").content || "";
    } catch {
      return "";
    }
  });
  const [csvName, setCsvName] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(CSV_CACHE_KEY) || "{}").name || "";
    } catch {
      return "";
    }
  });
  const [elapsedSec, setElapsedSec] = useState(0);
  const [targetDuration, setTargetDuration] = useState(0);
  const [editingTemplate, setEditingTemplate] = useState<InterfaceTemplate | null>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [debugResult, setDebugResult] = useState<DebugResult>(null);
  const [debugLoading, setDebugLoading] = useState(false);
  const [stepConfigOpen, setStepConfigOpen] = useState(false);
  const [editingStepIndex, setEditingStepIndex] = useState(-1);
  const [editingStepDraft, setEditingStepDraft] = useState<ScenarioStep | null>(null);
  const [bindingSource, setBindingSource] = useState("");
  const [bindingTarget, setBindingTarget] = useState("");
  const [resultFocusLabel, setResultFocusLabel] = useState("");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [executionJobs, setExecutionJobs] = useState<ExecutionJob[]>([]);
  const [tunnelJobs, setTunnelJobs] = useState<TunnelExecutionJob[]>([]);
  const [tunnelSummaries, setTunnelSummaries] = useState<TunnelSummary[]>([]);
  const [tunnelSamples, setTunnelSamples] = useState<TunnelSampleRow[]>([]);
  const [tunnelRunning, setTunnelRunning] = useState(false);
  const [tunnelPhase, setTunnelPhase] = useState<RunPhase>("idle");
  const [tunnelLog, setTunnelLog] = useState<string[]>([]);
  const [businessJobs, setBusinessJobs] = useState<BusinessExecutionJob[]>([]);
  const [businessSummaryRaw, setBusinessSummaryRaw] = useState<any>(null);
  const [businessTrendPoints, setBusinessTrendPoints] = useState<BusinessTrendPoint[]>([]);
  const [businessRunning, setBusinessRunning] = useState(false);
  const [businessPhase, setBusinessPhase] = useState<RunPhase>("idle");
  const [businessLog, setBusinessLog] = useState<string[]>([]);
  const [businessJobId, setBusinessJobId] = useState("");
  const [compositeRunning, setCompositeRunning] = useState(false);
  const [compositePhase, setCompositePhase] = useState<RunPhase>("idle");
  const [compositeLog, setCompositeLog] = useState<string[]>([]);
  const [businessJsonDraft, setBusinessJsonDraft] = useState("");
  const [editingBusinessInterface, setEditingBusinessInterface] = useState<BusinessInterface | null>(null);
  const [businessInterfaceModalOpen, setBusinessInterfaceModalOpen] = useState(false);
  const [businessDebugResult, setBusinessDebugResult] = useState<BusinessDebugResult>(null);
  const [businessDebugLoading, setBusinessDebugLoading] = useState(false);
  const [businessContextGenerating, setBusinessContextGenerating] = useState(false);
  const [history, setHistory] = useState<RunHistoryRecord[]>(() => listRunHistory());
  const [historySource, setHistorySource] = useState<"manager" | "local">("local");
  const [historyKeyword, setHistoryKeyword] = useState("");
  const [historyStatusFilter, setHistoryStatusFilter] = useState("all");
  const [historyModeFilter, setHistoryModeFilter] = useState("all");
  const [historyRangeFilter, setHistoryRangeFilter] = useState("all");
  const [activeHistoryId, setActiveHistoryId] = useState("");
  const [trendPoints, setTrendPoints] = useState<TrendPoint[]>([]);
  const [resultSubView, setResultSubView] = useState<ResultSubView>("control");
  const [agentBaseUrl, setAgentBaseUrl] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentToken, setAgentToken] = useState("");
  const [deployLoading, setDeployLoading] = useState(false);
  const [deployModalOpen, setDeployModalOpen] = useState(false);
  const [deployForm, setDeployForm] = useState({ host: "", user: "root", password: "" });
  const [runtimeCheckLoading, setRuntimeCheckLoading] = useState(false);
  const summaryInputRef = useRef<HTMLInputElement>(null);
  const jmxInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const businessContextInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const pollTimerRef = useRef<number | null>(null);
  const tunnelPollTimerRef = useRef<number | null>(null);
  const businessPollTimerRef = useRef<number | null>(null);
  const agentTimerRef = useRef<number | null>(null);
  const finalPullTimersRef = useRef<number[]>([]);
  const executionJobsRef = useRef<ExecutionJob[]>([]);
  const tunnelJobsRef = useRef<TunnelExecutionJob[]>([]);
  const businessJobsRef = useRef<BusinessExecutionJob[]>([]);
  const compositeRunningRef = useRef(false);
  const businessTrendPointsRef = useRef<BusinessTrendPoint[]>([]);
  const tunnelServerJobsRef = useRef<TunnelExecutionJob[]>([]);
  const tunnelSamplesRef = useRef<TunnelSampleRow[]>([]);
  const trendPointsRef = useRef<TrendPoint[]>([]);
  const activeHistoryIdRef = useRef("");
  const lastExecutionStatusKeyRef = useRef("");
  const lastTunnelStatusKeyRef = useRef("");
  const lastTunnelSummaryKeyRef = useRef("");
  const autoBusinessStartedRef = useRef(false);
  const managerBase = (model.run.remoteUrl || "http://127.0.0.1:18081").replace(/\/+$/, "");
  const activeEnvironment = model.environment;
  const environmentController = `${activeEnvironment.controllerScheme}://${activeEnvironment.controllerHost}:${activeEnvironment.controllerPort}`;
  const patchEnvironment = (patch: Partial<AppModel["environment"]>) => {
    patchModel({ ...model, environment: { ...model.environment, ...patch } });
  };
  const applyEnvironmentToExecution = () => {
    patchModel({
      ...model,
      run: {
        ...model.run,
        host: activeEnvironment.controllerHost,
        port: activeEnvironment.controllerPort,
        csvPath: activeEnvironment.csvPath,
        insecure: activeEnvironment.tlsInsecure,
        remoteEnabled: activeEnvironment.remoteEnabled,
        remotePullSec: activeEnvironment.remotePullSec
      },
      business: {
        ...model.business,
        interfaces: model.business.interfaces.map((item) => ({
          ...item,
          url: item.url || activeEnvironment.businessBaseUrl
        }))
      }
    });
    message.success("已将当前测试环境应用到执行配置");
  };

  const ensureManagedLocalAgent = async () => {
    await ensureDesktopLocalServices();
    return ensureLocalAgent(managerBase);
  };

  useEffect(() => {
    ensureDesktopLocalServices().catch((error) => {
      message.warning((error as Error).message);
    });
  }, []);

  useEffect(() => {
    if (view === "agents" || (view === "run" && model.run.remoteEnabled)) {
      fetchAgents();
      if (!agentTimerRef.current) {
        agentTimerRef.current = window.setInterval(fetchAgents, 5000);
      }
    } else {
      if (agentTimerRef.current) {
        window.clearInterval(agentTimerRef.current);
        agentTimerRef.current = null;
      }
    }
  }, [view, model.run.remoteEnabled, model.run.remoteUrl]);

  const fetchAgents = async () => {
    try {
      await refreshAgents(managerBase);
      setAgents(await listAgents(managerBase));
    } catch {
      // ignore
    }
  };

  const proxyAgent = async (baseUrl: string, path: string, method = "GET", body?: any) => {
    return proxyAgentRequest(managerBase, baseUrl, path, method, body);
  };

  const probeAgentOnline = async (baseUrl: string): Promise<boolean> => {
    try {
      await proxyAgent(baseUrl, "/health");
      return true;
    } catch {
      return false;
    }
  };

  const isExpectedAgentVersion = (version?: string) => version === EXPECTED_AGENT_VERSION;

  const formatAgentRequestError = (messageText: string, targetLabel?: string) => {
    const prefix = targetLabel ? `${targetLabel}: ` : "";
    if (messageText.includes("iperf3 unavailable") || messageText.includes("exec: \"iperf3\"") || messageText.includes("executable file not found")) {
      return `${prefix}执行端未找到可用 iperf3。请确认 Agent 安装包已内置 iperf3，或系统 PATH 中存在 iperf3；生产压测建议使用已更新的远程 Linux Agent。原始错误: ${messageText}`;
    }
    return `${prefix}${messageText}`;
  };

  const fetchAgentHealth = async (baseUrl: string): Promise<Record<string, any>> => {
    const health = await proxyAgent(baseUrl, "/health");
    return typeof health === "object" && health ? health as Record<string, any> : {};
  };

  const refreshHistory = async () => {
    try {
      const records = await listManagerHistory<RunHistoryRecord>(managerBase);
      setHistory(records);
      setHistorySource("manager");
    } catch {
      setHistory(listRunHistory());
      setHistorySource("local");
    }
  };

  useEffect(() => {
    if (view === "history") {
      refreshHistory().catch(() => undefined);
    }
  }, [view, managerBase]);

  const persistHistoryRecord = async (record: RunHistoryRecord) => {
    saveRunHistory(record);
    try {
      await upsertManagerHistory(managerBase, record);
      setHistorySource("manager");
    } catch {
      setHistorySource("local");
    }
    setHistory(listRunHistory());
  };

  const deployAgent = async () => {
    setDeployLoading(true);
    try {
      const resp = await fetch(`${managerBase}/api/agent/deploy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(deployForm)
      });
      if (resp.ok) {
        message.success("部署指令已发送，请在 Agent 列表查看状态");
        setDeployModalOpen(false);
      } else {
        const text = await resp.text();
        message.error(`部署失败: ${text}`);
      }
    } catch (e) {
      message.error(`网络错误: ${(e as Error).message}`);
    } finally {
      setDeployLoading(false);
    }
  };

  const showInstallCommand = async () => {
    let command = "curl -fsSL http://<manager-ip>:18081/api/bundle/install.sh | sudo bash";
    let secureCommand = "curl -fsSL http://<manager-ip>:18081/api/bundle/install.sh | sudo env SDP_AGENT_TOKEN='<token>' bash";
    try {
      const data = await fetchBundleInfo(managerBase);
      command = String(data?.curl_command || command);
      secureCommand = String(data?.secure_curl_command || secureCommand);
    } catch {
      // keep fallback template
    }
    Modal.info({
      title: "Agent手册",
      width: 720,
      content: (
        <pre style={{ background: "#f5f5f5", padding: 12, borderRadius: 4, whiteSpace: "pre-wrap" }}>
          {`# 安装/更新 Agent
# 当前 GUI 期望 Agent 版本: ${EXPECTED_AGENT_VERSION}
# 如果列表中显示“旧版/未知/需升级”，请重新执行下面命令。
${command}

# 带访问 token 的安装/更新方式
# 将 <token> 替换为你计划在 Agent 管理中保存的 token。
${secureCommand}

# 查看状态
sudo systemctl status quic-remote-agent --no-pager
curl -fsSL http://127.0.0.1:18080/health

# 启动/停止/重启
sudo systemctl start quic-remote-agent
sudo systemctl stop quic-remote-agent
sudo systemctl restart quic-remote-agent

# 查看日志
sudo journalctl -u quic-remote-agent -n 200 --no-pager
sudo journalctl -u quic-remote-agent -f

# WireGuard 隧道链路测试依赖
# 新版本 Agent 安装包会优先携带 /opt/quic-remote/iperf3。
# 如果 Agent 健康检查显示 iperf3 不可用，可用系统包安装：
# CentOS/RHEL:
sudo yum install -y iperf3
# Ubuntu/Debian:
sudo apt-get update && sudo apt-get install -y iperf3

# 启动 iperf3 服务端示例
iperf3 -s -p 5201

# 手工验证 UDP 打流示例
iperf3 -J -u -b 100M -c <iperf3-server-ip> -p 5201 -t 30

# 卸载
sudo systemctl stop quic-remote-agent
sudo systemctl disable quic-remote-agent
sudo rm -f /etc/systemd/system/quic-remote-agent.service
sudo systemctl daemon-reload
sudo rm -rf /opt/quic-remote`}
        </pre>
      )
    });
  };

  const debugTemplate = async (template: InterfaceTemplate, scenario?: ScenarioModel, stepIndex?: number) => {
    setDebugLoading(true);
    try {
      const effectiveCsvPath = model.run.csvPath.trim() || activeEnvironment.csvPath.trim();
      if (!csvContent.trim() && !effectiveCsvPath) {
        throw new Error("调试依赖 CSV 用户数据，请先在测试环境中配置 CSV，或在执行计划中上传 CSV。");
      }
      const sourceScenario =
        scenario ||
        (activeScenario?.steps.some((step) => step.templateId === template.id) ? activeScenario : undefined) ||
        model.scenarios.find((s) => s.steps.some((step) => step.templateId === template.id));
      let debugSteps: ScenarioStep[] = [{ templateId: template.id, alias: `${template.id}_debug`, dependsOn: [], variableBindings: [] }];
      let hint = "单接口调试：未找到场景上下文，仅执行当前接口。";
      if (sourceScenario) {
        const idx = typeof stepIndex === "number" ? stepIndex : sourceScenario.steps.findIndex((step) => step.templateId === template.id);
        if (idx >= 0) {
          debugSteps = sourceScenario.steps.slice(0, idx + 1);
          const priorVars: string[] = [];
          debugSteps = debugSteps.map((step) => {
            const tpl = model.templates.find((item) => item.id === step.templateId);
            const inferred = tpl ? inferBindingsForTemplate(tpl, priorVars) : [];
            const existing = step.variableBindings || [];
            const merged = [...existing];
            for (const binding of inferred) {
              if (!merged.some((item) => item.from === binding.from && item.to === binding.to)) {
                merged.push(binding);
              }
            }
            (tpl?.extractors || []).forEach((extractor) => priorVars.push(`${step.alias}.${extractor.key}`));
            return { ...step, variableBindings: merged };
          });
          hint = idx > 0
            ? `顺序调试：已按场景"${sourceScenario.name}"从第 1 步执行到当前步骤。`
            : `顺序调试：当前接口是场景"${sourceScenario.name}"的第 1 步。`;
        }
      }
      const resolvedVars = new Set(
        debugSteps.flatMap((step) => {
          const tpl = model.templates.find((item) => item.id === step.templateId);
          return tpl?.extractors.map((item) => item.key) || [];
        })
      );
      const missingRefs = extractTemplateRefs(template.bodyTemplate).filter((name) => !resolvedVars.has(name));
      if (missingRefs.length) {
        hint += ` 未覆盖变量: ${missingRefs.join(", ")}。如仍返回参数错误，需要先补充上游接口或变量绑定。`;
      }
      const stepViews: DebugStepView[] = debugSteps.map((step) => {
        const tpl = model.templates.find((item) => item.id === step.templateId);
        return {
          alias: step.alias,
          templateId: step.templateId,
          name: tpl?.name || step.templateId,
          method: tpl?.method || "POST",
          path: tpl?.path || "",
          bodyTemplate: tpl?.bodyTemplate || "",
          dependsOn: [...(step.dependsOn || [])],
          variableBindings: [...(step.variableBindings || [])]
        };
      });
      const scenarioName = `debug_${Date.now()}`;
      const effectivePublicKey = model.run.publicKey?.trim() || DEFAULT_PUBLIC_KEY;
      const payload = {
        host: model.run.host || activeEnvironment.controllerHost,
        port: model.run.port || activeEnvironment.controllerPort,
        public_key: effectivePublicKey,
        ...createWireGuardRunFields(model),
        username: "",
        duration: "1s",
        iterations: 1,
        concurrency: 1,
        timeout: `${model.run.timeoutSec}s`,
        mode: model.run.mode,
        scenario: "full",
        insecure: model.run.insecure || activeEnvironment.tlsInsecure,
        precheck: false,
        precheck_target: 1,
        precheck_concurrency: 1,
        access_policy_rps: 0,
        pull_interval_sec: 1,
        csv_content: csvContent,
        csv_name: csvName || fileNameFromPath(effectiveCsvPath),
        csv_path: effectiveCsvPath,
        scenario_content: buildDebugScenarioContent(model, debugSteps, scenarioName),
        scenario_name: "scenario.debug.json"
      };
      const ensuredData = await ensureManagedLocalAgent();
      const localBaseUrl = ensuredData.base_url || "http://127.0.0.1:18080";
      let parsed: any;
      try {
        parsed = await proxyAgent(localBaseUrl, "/api/run/start", "POST", payload);
      } catch (e) {
        setDebugResult({
          status: 500,
          data: {
            hint,
            steps_meta: stepViews,
            request: debugPayloadForDisplay(payload),
            error: (e as Error).message
          },
          time: new Date().toLocaleTimeString()
        });
        return;
      }
      const started = parsed as RemoteStartResponse;
      let finalStatus: RemoteStatusResponse | null = null;
      for (let i = 0; i < 30; i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 500));
        let statusParsed: any = null;
        try {
          statusParsed = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/status`);
        } catch {
          statusParsed = null;
        }
        if (statusParsed && typeof statusParsed === "object") {
          finalStatus = statusParsed as RemoteStatusResponse;
          if (finalStatus.status === "done" || finalStatus.status === "failed" || finalStatus.status === "stopped") {
            break;
          }
        }
      }
      const debugLogs = String(finalStatus?.logs || "");
      const debugLogMap = parseDebugLogs(debugLogs);
      const loginStep = stepViews.find((step) => step.templateId === "login" || step.name === "login" || step.alias.toLowerCase().includes("login"));
      const loginDetail = loginStep ? debugLogMap.get(loginStep.alias) : undefined;
      const loginRequest = String(loginDetail?.request || "");
      const preTicketEmpty = Boolean(loginStep && /"preTicket"\s*:\s*""/.test(loginRequest));
      const preTicketExtracted = debugLogs.includes("extract preTicket=");
      setDebugResult({
        status: finalStatus?.status === "done" ? 200 : finalStatus?.exit_code || 500,
        data: {
          hint,
          validation: loginStep ? {
            preTicketExtracted,
            preTicketEmpty,
            message: preTicketEmpty
              ? "login 请求中的 preTicket 为空，请检查 mfa 响应是否提取到 preTicket，以及 login 步骤是否存在 preTicket 变量绑定。"
              : "login 请求中的 preTicket 已填充。"
          } : null,
          local_agent: localBaseUrl,
          executed_steps: debugSteps.map((step) => step.alias || step.templateId),
          steps_meta: stepViews,
          request: debugPayloadForDisplay(payload),
          start: started,
          status: finalStatus
        },
        time: new Date().toLocaleTimeString()
      });
    } catch (err) {
      setDebugResult({
        status: 500,
        data: { error: (err as Error).message, steps_meta: [] },
        time: new Date().toLocaleTimeString()
      });
      message.error("调试请求失败: " + (err as Error).message);
    } finally {
      setDebugLoading(false);
    }
  };

  const exportProject = () => {
    downloadText(`sdp-perfload-project-${new Date().getTime()}.json`, JSON.stringify(buildProjectTemplate(model), null, 2), "application/json");
  };

  const importProject = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const next = parseProjectTemplate(JSON.parse(e.target?.result as string));
        patchModel(next);
        message.success(`项目模板导入成功：${next.templates.length} 个接口，${next.scenarios.length} 个场景`);
      } catch (error) {
        message.error(`项目文件格式错误：${(error as Error).message}`);
      }
    };
    reader.readAsText(file);
  };

  const patchModel = (next: AppModel) => {
    setModel(next);
    saveModel(next);
  };

  const saveTemplate = (tpl: InterfaceTemplate) => {
    const existing = model.templates.find((t) => t.id === tpl.id);
    if (existing) {
      patchModel({ ...model, templates: model.templates.map((t) => (t.id === tpl.id ? tpl : t)) });
    } else {
      patchModel({ ...model, templates: [...model.templates, tpl] });
    }
    setTemplateModalOpen(false);
  };

  const patchScenario = (scenario: ScenarioModel) => {
    patchModel({ ...model, scenarios: model.scenarios.map((s) => (s.id === scenario.id ? scenario : s)) });
  };

  const activeScenario = model.scenarios.find((s) => s.id === model.activeScenarioId);
  const selectedAgentIds = model.run.selectedAgentIds || [];
  const agentWeights = model.run.agentWeights || {};
  const selectedAgents = agents.filter((agent) => selectedAgentIds.includes(agent.id));
  const selectedVisibleAgentIds = selectedAgents.map((agent) => agent.id);
  const selectedWeightTotal = selectedVisibleAgentIds.reduce((acc, id) => acc + clampPercent(agentWeights[id] || 0), 0);

  const phaseFromAllJobs = (quicJobs: ExecutionJob[], tunnels: TunnelExecutionJob[]): RunPhase => {
    const statuses = [...quicJobs.map((job) => job.status), ...tunnels.map((job) => job.status)];
    if (!statuses.length) return "idle";
    if (statuses.some((status) => status === "failed")) return "failed";
    if (statuses.some((status) => status === "stopped")) return "stopped";
    if (statuses.every((status) => status === "done")) return "done";
    if (statuses.some((status) => status === "stopping")) return "stopping";
    return "running";
  };

  const resolveExecutionTargets = async () => {
    if (model.run.remoteEnabled) {
      await refreshAgents(managerBase);
      const latestAgents = await listAgents(managerBase);
      setAgents(latestAgents);
      const targets = latestAgents
        .filter((agent) => selectedAgentIds.includes(agent.id) && agent.base_url)
        .map((agent) => ({
          id: agent.id,
          label: agent.label || agent.name || agent.id,
          baseUrl: agent.base_url,
          host: agent.host || safeUrlHostname(agent.base_url),
          weight: clampPercent(agentWeights[agent.id] || 0)
        }));
      if (!targets.length) throw new Error("远程模式已开启，请先选择至少一个在线 Agent");
      const onlineTargets = targets.filter((target) => {
        const agent = latestAgents.find((item) => item.id === target.id);
        return agent?.status === "online";
      });
      if (!onlineTargets.length) {
        throw new Error("远程模式已开启，但所选 Agent 在 manager 刷新后均为离线。请先在 Agent管理中刷新状态或诊断节点。");
      }
      return onlineTargets;
    }
    const data = await ensureManagedLocalAgent();
    return [{ id: "local", label: "本地执行端", baseUrl: data.base_url || "http://127.0.0.1:18080", host: "127.0.0.1", weight: 100 }];
  };

  const templateById = useMemo(() => new Map(model.templates.map((item) => [item.id, item])), [model.templates]);

  const resolveResultLinks = (label: string) => {
    const normalized = String(label || "").trim();
    if (!normalized || normalized === "overall") {
      return {
        template: null as InterfaceTemplate | null,
        scenarioMatches: [] as Array<{ scenario: ScenarioModel; step: ScenarioStep; index: number }>
      };
    }
    const template = templateById.get(normalized) || model.templates.find((item) => item.name === normalized) || null;
    const scenarioMatches = model.scenarios.flatMap((scenario) =>
      scenario.steps
        .map((step, index) => ({ scenario, step, index }))
        .filter(({ step }) => step.templateId === normalized || step.alias === normalized)
    );
    if (!template && scenarioMatches.length) {
      const matchTemplate = templateById.get(scenarioMatches[0].step.templateId) || null;
      return { template: matchTemplate, scenarioMatches };
    }
    return { template, scenarioMatches };
  };

  const openStepConfig = (index: number) => {
    if (!activeScenario || index < 0 || index >= activeScenario.steps.length) return;
    const step = activeScenario.steps[index];
    setEditingStepIndex(index);
    setEditingStepDraft({
      ...step,
      dependsOn: [...(step.dependsOn || [])],
      variableBindings: [...(step.variableBindings || [])]
    });
    setBindingSource("");
    setBindingTarget("");
    setStepConfigOpen(true);
  };

  const closeStepConfig = () => {
    setStepConfigOpen(false);
    setEditingStepIndex(-1);
    setEditingStepDraft(null);
    setBindingSource("");
    setBindingTarget("");
  };

  const saveStepConfig = () => {
    if (!activeScenario || !editingStepDraft || editingStepIndex < 0) return;
    const alias = editingStepDraft.alias.trim();
    if (!alias) {
      message.warning("步骤别名不能为空");
      return;
    }
    const duplicate = activeScenario.steps.some((step, index) => index !== editingStepIndex && step.alias === alias);
    if (duplicate) {
      message.warning("步骤别名不能重复");
      return;
    }
    const nextSteps = activeScenario.steps.map((step, index) => index === editingStepIndex ? {
      ...editingStepDraft,
      alias,
      dependsOn: [...new Set((editingStepDraft.dependsOn || []).map((item) => item.trim()).filter(Boolean))],
      variableBindings: (editingStepDraft.variableBindings || []).filter((item) => item.from.trim() && item.to.trim())
    } : step);
    patchScenario({ ...activeScenario, steps: nextSteps });
    closeStepConfig();
    message.success("步骤配置已保存");
  };

  const focusTemplateFromResult = (label: string) => {
    const resolved = resolveResultLinks(label);
    if (!resolved.template) {
      message.warning("未找到对应接口模板");
      return;
    }
    setEditingTemplate(resolved.template);
    setTemplateModalOpen(true);
    setDebugResult(null);
    setView("interfaces");
  };

  const focusScenarioStepFromResult = (label: string) => {
    const resolved = resolveResultLinks(label);
    const match = resolved.scenarioMatches[0];
    if (!match) {
      message.warning("未找到对应场景步骤");
      return;
    }
    patchModel({ ...model, activeScenarioId: match.scenario.id });
    setView("scenario");
    window.setTimeout(() => openStepConfig(match.index), 80);
  };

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
    return analyzeStepConfig(activeScenario, model.templates, step, index);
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
  }, [editingStepDraft, editingStepIndex, activeScenario, model.templates]);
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

  const cmdLine = useMemo(() => {
    const selected = runOrder.filter((id) => runEnabled[id]).join(",");
    const wireGuardKeyStrategy = model.run.wireGuardKeyStrategy || "static";
    const wireGuardPeerPublicKey = model.run.wireGuardPeerPublicKey?.trim() || DEFAULT_WIREGUARD_PEER_PUBLIC_KEY;
    const wireGuardEndpoint = model.run.wireGuardEndpoint?.trim() || "";
    return [
      "./quic-loader",
      `-host=${model.run.host}`,
      `-port=${model.run.port}`,
      `-csv=${model.run.csvPath}`,
      `-duration=${model.run.durationSec}s`,
      `-concurrency=${model.run.concurrency}`,
      `-timeout=${model.run.timeoutSec}s`,
      `-mode=${model.run.mode}`,
      `-insecure=${model.run.insecure}`,
      `-precheck=${model.run.precheckEnabled}`,
      `-precheck-target=${model.run.precheckTarget}`,
      `-precheck-concurrency=${model.run.precheckConcurrency}`,
      `-access-policy-rps=${model.run.accessPolicyRps}`,
      `-wireguard-key-strategy=${wireGuardKeyStrategy}`,
      `-wireguard-peer-public-key=${wireGuardPeerPublicKey}`,
      ...(wireGuardEndpoint ? [`-wireguard-endpoint=${wireGuardEndpoint}`] : []),
      `-scenarios=${selected || "none"}`
    ].join(" ");
  }, [model, runOrder, runEnabled]);

  useEffect(() => {
    let timer: number | null = null;
    if (running) {
      timer = window.setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
    }
    return () => {
      if (timer) window.clearInterval(timer);
    };
  }, [running]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
      }
      if (tunnelPollTimerRef.current) {
        window.clearInterval(tunnelPollTimerRef.current);
      }
      if (businessPollTimerRef.current) {
        window.clearInterval(businessPollTimerRef.current);
      }
      compositeRunningRef.current = false;
      finalPullTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      finalPullTimersRef.current = [];
    };
  }, []);

  const importBuiltin = () => {
    patchModel({ ...model, templates: [...JMX_DEFAULT_TEMPLATES] });
    message.success("已导入内置模板");
  };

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

  const createScenario = () => {
    const name = newScenarioName.trim();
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
    patchScenario({ ...activeScenario, steps: [...activeScenario.steps, step] });
  };

  const removeStep = (index: number) => {
    if (!activeScenario) return;
    patchScenario({ ...activeScenario, steps: activeScenario.steps.filter((_, i) => i !== index) });
  };

  const readCsvForRemote = async (file?: File) => {
    if (!file) return;
    const text = await file.text();
    setCsvContent(text);
    setCsvName(file.name);
    localStorage.setItem(CSV_CACHE_KEY, JSON.stringify({ name: file.name, content: text, updatedAt: Date.now() }));
    patchModel({ ...model, run: { ...model.run, csvPath: file.name } });
    message.success(`CSV 已加载: ${file.name}`);
  };

  const saveManualAgent = async () => {
    const baseUrl = agentBaseUrl.trim().replace(/\/+$/, "");
    if (!baseUrl) {
      message.warning("请输入 Agent 地址");
      return;
    }
    try {
      await registerAgent(managerBase, baseUrl, agentName, agentToken);
      setAgentBaseUrl("");
      setAgentName("");
      setAgentToken("");
      await fetchAgents();
      message.success("Agent 已保存并加入列表");
    } catch (e) {
      message.error(`保存 Agent 失败: ${(e as Error).message}`);
    }
  };

  const deleteAgent = async (agent: Agent) => {
    try {
      await deleteAgentById(managerBase, agent.id);
      await fetchAgents();
      message.success("Agent 已删除");
    } catch (e) {
      message.error(`删除 Agent 失败: ${(e as Error).message}`);
    }
  };

  const diagnoseAgent = async (agent: Agent) => {
    const lines: string[] = [];
    const started = Date.now();
    try {
      const data = await proxyAgent(agent.base_url, "/health");
      lines.push(`[health] OK ${agent.base_url}/health cost=${Date.now() - started}ms`);
      lines.push(JSON.stringify(data, null, 2));
    } catch (e) {
      lines.push(`[health] FAIL ${agent.base_url}/health cost=${Date.now() - started}ms`);
      lines.push((e as Error).message);
    }
    Modal.info({
      title: `Agent 诊断 - ${agent.label || agent.name || agent.id}`,
      width: 760,
      content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6 }}>{lines.join("\n")}</pre>
    });
  };

  const showAgentRuntimeInfo = async (agent: Agent) => {
    const lines: string[] = [];
    lines.push(`Agent: ${agent.label || agent.name || agent.id}`);
    lines.push(`地址: ${agent.base_url}`);
    lines.push(`状态: ${agent.status || "-"}`);
    lines.push("");
    try {
      const health = await proxyAgent(agent.base_url, "/health");
      lines.push("[health]");
      lines.push(JSON.stringify(health, null, 2));
    } catch (error) {
      lines.push(`[health] 获取失败: ${(error as Error).message}`);
    }
    lines.push("");
    try {
      const list = await proxyAgent(agent.base_url, "/api/run/list");
      lines.push("[最近运行任务]");
      lines.push(JSON.stringify(list, null, 2));
    } catch (error) {
      lines.push(`[最近运行任务] 获取失败: ${(error as Error).message}`);
    }
    Modal.info({
      title: `Agent 运行信息 - ${agent.label || agent.name || agent.id}`,
      width: 860,
      content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6, maxHeight: 520, overflow: "auto" }}>{lines.join("\n")}</pre>
    });
  };

  const runRuntimeCheck = async () => {
    setRuntimeCheckLoading(true);
    const lines: string[] = [];
    const mark = (ok: boolean, text: string) => lines.push(`${ok ? "[OK]" : "[FAIL]"} ${text}`);
    try {
      lines.push(`检查时间: ${new Date().toLocaleString()}`);
      try {
        const readiness = await checkDesktopDeliveryReadiness();
        if (readiness) {
          lines.push(`发布目录: ${readiness.root_dir}`);
          mark(readiness.ready, readiness.ready ? "发布包运行时文件完整" : `发布包缺少运行时文件: ${readiness.missing_bins.join(", ")}`);
        }
      } catch (error) {
        mark(false, `发布包自检失败: ${(error as Error).message}`);
      }
      try {
        const resp = await fetch(`${managerBase}/api/health`);
        mark(resp.ok, `Manager 健康检查 HTTP ${resp.status}`);
      } catch (error) {
        mark(false, `Manager 健康检查失败: ${(error as Error).message}`);
      }

      try {
        await refreshAgents(managerBase);
        mark(true, "Agent 状态刷新成功");
      } catch (error) {
        mark(false, `Agent 状态刷新失败: ${(error as Error).message}`);
      }

      let latestAgents: Agent[] = [];
      try {
        latestAgents = await listAgents(managerBase);
        setAgents(latestAgents);
        const duplicated = latestAgents.length - new Set(latestAgents.map((item) => item.base_url)).size;
        mark(duplicated === 0, duplicated === 0 ? `Agent 列表无重复，共 ${latestAgents.length} 个` : `Agent 列表存在 ${duplicated} 个重复地址`);
      } catch (error) {
        mark(false, `Agent 列表获取失败: ${(error as Error).message}`);
      }

      for (const agent of latestAgents) {
        const ok = await probeAgentOnline(agent.base_url);
        mark(ok, `${agent.label || agent.name || agent.id} ${agent.base_url} ${ok ? "可达" : "不可达"}`);
      }

      try {
        const local = await ensureManagedLocalAgent();
        mark(Boolean(local.base_url), `本地 Agent 已就绪: ${local.base_url || "-"}`);
        if (local.base_url) {
          const ok = await probeAgentOnline(local.base_url);
          mark(ok, `本地 Agent 代理链路 ${ok ? "可达" : "不可达"}`);
        }
      } catch (error) {
        mark(false, `本地 Agent 启动/探测失败: ${(error as Error).message}`);
      }
    } finally {
      setRuntimeCheckLoading(false);
      Modal.info({
        title: "环境自检结果",
        width: 820,
        content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6 }}>{lines.join("\n")}</pre>
      });
    }
  };

  const createRunPayload = (scenarioContent: string, concurrency: number, overrides: Partial<{ durationSec: number; timeoutSec: number; csvPath: string }> = {}) => ({
    host: model.run.host || activeEnvironment.controllerHost,
    port: model.run.port || activeEnvironment.controllerPort,
    public_key: model.run.publicKey?.trim() || DEFAULT_PUBLIC_KEY,
    ...createWireGuardRunFields(model),
    username: "",
    duration: `${overrides.durationSec ?? model.run.durationSec}s`,
    concurrency,
    timeout: `${overrides.timeoutSec ?? model.run.timeoutSec}s`,
    mode: model.run.mode,
    scenario: "full",
    insecure: model.run.insecure || activeEnvironment.tlsInsecure,
    precheck: model.run.precheckEnabled,
    precheck_target: model.run.precheckTarget,
    precheck_concurrency: model.run.precheckConcurrency,
    access_policy_rps: model.run.accessPolicyRps,
    pull_interval_sec: model.run.remotePullSec,
    csv_content: csvContent,
    csv_name: csvName || fileNameFromPath(overrides.csvPath || model.run.csvPath || activeEnvironment.csvPath),
    csv_path: overrides.csvPath || model.run.csvPath || activeEnvironment.csvPath,
    scenario_content: scenarioContent,
    scenario_name: "scenario.generated.json",
    user_context_output: "user_contexts.jsonl"
  });

  const generateBusinessContextOnce = async () => {
    if (businessContextGenerating) return;
    const scenario = activeScenario || model.scenarios[0];
    if (!scenario) {
      message.error("请先创建控制层场景，才能生成业务上下文");
      return;
    }
    if (!csvContent && !model.run.csvPath.trim()) {
      message.error("请先上传 CSV，或填写执行端可读取的 CSV 路径");
      return;
    }
    setBusinessContextGenerating(true);
    try {
      const local = await ensureManagedLocalAgent();
      const localBaseUrl = local.base_url || "http://127.0.0.1:18080";
      const scenarioContent = buildScenarioContent(model, [scenario.id], { [scenario.id]: true });
      const payload = {
        ...createRunPayload(scenarioContent, 1),
        duration: "1s",
        concurrency: 1,
        precheck: false,
        access_policy_rps: 0
      };
      const started = await proxyAgent(localBaseUrl, "/api/run/start", "POST", payload) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回控制层任务ID");
      let status: RemoteStatusResponse | null = null;
      for (let i = 0; i < 45; i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, i === 0 ? 500 : 1000));
        status = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/status?log_tail=120`) as RemoteStatusResponse;
        if (isTerminalJobStatus(status.status)) break;
      }
      if (!status) throw new Error("未获取到控制层任务状态");
      if (status.status === "failed") {
        throw new Error(status.error || "控制层上下文生成失败，请查看执行日志");
      }
      const outputDir = status.output_dir || "";
      const sep = outputDir.includes("\\") ? "\\" : "/";
      const contextPath = outputDir ? `${outputDir.replace(/[\\/]+$/, "")}${sep}user_contexts.jsonl` : "user_contexts.jsonl";
      patchModel({
        ...model,
        business: {
          ...model.business,
          contextContent: "",
          contextPath
        }
      });
      setBusinessLog((prev) => [
        ...prev,
        `已生成业务上下文: ${contextPath}`,
        `控制层上下文任务ID: ${started.job_id}`
      ].slice(-240));
      message.success("业务上下文已生成，可继续调试或启动业务层压测");
    } catch (error) {
      message.error(`生成业务上下文失败: ${(error as Error).message}`);
    } finally {
      setBusinessContextGenerating(false);
    }
  };

  const createTunnelPayload = (serverOverride?: string) => ({
    server: (serverOverride || model.tunnel.server).trim(),
    port: model.tunnel.port,
    protocol: model.tunnel.protocol,
    duration_sec: model.tunnel.durationSec,
    parallel: model.tunnel.parallel,
    bandwidth: model.tunnel.protocol === "udp" ? (model.tunnel.bandwidth.trim() || "100M") : "",
    reverse: model.tunnel.reverse
  });

  const businessScenarioOrder = model.business.scenarioOrder?.length ? model.business.scenarioOrder : model.business.scenarios.map((item) => item.id);
  const businessSelectedScenarioIds = model.business.selectedScenarioIds?.length ? model.business.selectedScenarioIds : model.business.scenarios.map((item) => item.id);
  const orderedBusinessScenarios = businessScenarioOrder
    .map((id) => model.business.scenarios.find((item) => item.id === id))
    .filter((item): item is typeof model.business.scenarios[number] => Boolean(item))
    .concat(model.business.scenarios.filter((item) => !businessScenarioOrder.includes(item.id)));
  const selectedBusinessScenarios = orderedBusinessScenarios.filter((item) => businessSelectedScenarioIds.includes(item.id));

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

  const applyBusinessJsonDraft = () => {
    try {
      const parsed = JSON.parse(businessJsonDraft || createBusinessScenarioContent());
      patchModel({
        ...model,
        business: {
          ...model.business,
          interfaces: Array.isArray(parsed.interfaces) ? parsed.interfaces : model.business.interfaces,
          scenarios: Array.isArray(parsed.scenarios) ? parsed.scenarios : model.business.scenarios,
          selectedScenarioIds: Array.isArray(parsed.scenarios) ? parsed.scenarios.map((item: any) => item.id).filter(Boolean) : model.business.selectedScenarioIds,
          scenarioOrder: Array.isArray(parsed.scenarios) ? parsed.scenarios.map((item: any) => item.id).filter(Boolean) : model.business.scenarioOrder
        }
      });
      message.success("业务接口与场景 JSON 已应用");
    } catch (error) {
      message.error(`业务 JSON 格式错误: ${(error as Error).message}`);
    }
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

  const createBusinessPayload = (concurrency: number, overrides: Partial<{ durationSec: number; rps: number; contextPath: string; contextContent: string }> = {}) => {
    const contextContent = overrides.contextContent ?? model.business.contextContent ?? "";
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
    scenario_content: createBusinessScenarioContent(selectedBusinessScenarios),
    scenario_name: "business-scenario.generated.json",
    context_content: contextContent,
    context_name: "user_contexts.jsonl",
    context_path: contextContent ? "" : (overrides.contextPath || latestControlContextPath())
  });
  };

  const debugBusinessInterface = async (iface: BusinessInterface) => {
    if (businessDebugLoading) return;
    if (!model.business.interfaces.length || !model.business.scenarios.length) {
      message.error("请先配置业务接口和业务场景");
      return;
    }
    if (!selectedBusinessScenarios.length) {
      message.error("请先在业务层访问测试中勾选至少一个业务场景");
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
        message.error(`业务接口调试失败: ${status.error || "请查看调试结果"}`);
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

  const stopTunnelServerJobs = async (reason: string) => {
    const jobs = tunnelServerJobsRef.current.filter((job) => job.jobId);
    if (!jobs.length) return;
    tunnelServerJobsRef.current = [];
    setTunnelLog((prev) => [...prev, `停止隧道 Server: ${reason}`].slice(-200));
    await Promise.allSettled(
      jobs.map((job) => proxyAgent(job.baseUrl, `/api/tunnel/iperf3/${job.jobId}/stop`, "POST"))
    );
  };

  const appendExecLog = (lines: string[]) => {
    setExecLog((prev) => {
      const next = [...prev];
      for (const line of lines.filter(Boolean)) {
        if (next[next.length - 1] !== line) next.push(line);
      }
      return next.slice(-300);
    });
  };

  const appendCompositeLog = (lines: string[]) => {
    setCompositeLog((prev) => {
      const next = [...prev];
      for (const line of lines.filter(Boolean)) {
        if (next[next.length - 1] !== line) next.push(line);
      }
      return next.slice(-300);
    });
  };

  const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

  const clearFinalPullTimers = () => {
    finalPullTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    finalPullTimersRef.current = [];
  };

  const scheduleFinalResultPulls = (jobs: ExecutionJob[]) => {
    clearFinalPullTimers();
    [1500, 3500, 6500].forEach((delay, index) => {
      const timer = window.setTimeout(() => {
        appendExecLog([`终态结果补拉 ${index + 1}/3`]);
        pollExecutionJobs(jobs, `final-${index + 1}`).catch((error) => {
          appendExecLog([`[ERR] 终态结果补拉失败: ${(error as Error).message}`]);
        });
      }, delay);
      finalPullTimersRef.current.push(timer);
    });
  };

  const applyMergedSummary = (jobs: ExecutionJob[], source: string): boolean => {
    const merged = mergeSummaries(jobs.map((job) => job.summary));
    if (!merged) return false;
    const parsedRows = parseSummaryObject(merged);
    setSummaryRaw(merged);
    setRows(parsedRows);
    setResultSource(source);
    const nextTrend = appendTrendPoint(trendPointsRef.current, buildTrendPoint(parsedRows));
    trendPointsRef.current = nextTrend;
    setTrendPoints(nextTrend);
    if (activeHistoryIdRef.current) {
      const status = phaseFromJobs(jobs);
      const patch = {
        status,
        jobs,
        summary: merged,
        rows: parsedRows,
        trend: nextTrend,
        finishedAt: jobs.every((job) => isTerminalJobStatus(job.status)) ? new Date().toISOString() : undefined
      };
      const updated = updateRunHistory(activeHistoryIdRef.current, patch);
      if (updated) {
        upsertManagerHistory(managerBase, updated).catch(() => undefined);
        setHistory(listRunHistory());
      }
    }
    return true;
  };

  const pollExecutionJobs = async (jobs: ExecutionJob[], source = "status") => {
    const currentJobs = executionJobsRef.current.length ? executionJobsRef.current : jobs;
    const nextJobs: ExecutionJob[] = [];
    for (const job of currentJobs) {
      try {
        const data = await proxyAgent(job.baseUrl, `/api/run/${job.jobId}/status?log_tail=120`) as RemoteStatusResponse;
        nextJobs.push({
          ...job,
          status: data.status || job.status,
          error: data.error || "",
          command: data.command || job.command,
          outputDir: data.output_dir || job.outputDir,
          summary: data.summary || job.summary
        });
      } catch (e) {
        nextJobs.push({ ...job, status: "failed", error: (e as Error).message });
      }
    }
    executionJobsRef.current = nextJobs;
    setExecutionJobs(nextJobs);
    setRemoteStatus(nextJobs.map((job) => `${job.label}:${job.status}`).join(" | "));
    const nextPhase = phaseFromJobs(nextJobs);
    setRunPhase(nextPhase);
    if (activeHistoryIdRef.current) {
      const updated = updateRunHistory(activeHistoryIdRef.current, {
        status: nextPhase,
        jobs: nextJobs,
        finishedAt: nextJobs.every((job) => isTerminalJobStatus(job.status)) ? new Date().toISOString() : undefined,
        error: nextJobs.find((job) => job.error)?.error
      });
      if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
      setHistory(listRunHistory());
    }
    const statusKey = nextJobs.map((job) => `${job.label}:${job.status}:${job.error || ""}`).join("|");
    if (statusKey !== lastExecutionStatusKeyRef.current) {
      lastExecutionStatusKeyRef.current = statusKey;
      appendExecLog(nextJobs.map((job) => `[${job.label}] ${job.status}${job.error ? ` | ${job.error}` : ""}`));
    }
    const summaryApplied = applyMergedSummary(nextJobs, source);
    if (nextJobs.every((job) => isTerminalJobStatus(job.status))) {
      setRunning(false);
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      const isFinalPull = source.startsWith("final");
      appendExecLog([
        `最终状态: ${nextJobs.map((job) => `${job.label}=${job.status}`).join(", ")}`,
        `结果来源: ${source}${summaryApplied ? "" : "，暂未获取到 summary"}`
      ]);
      if (!isFinalPull) {
        scheduleFinalResultPulls(nextJobs);
        message.info(`压测结束: ${nextJobs.map((job) => `${job.label}=${job.status}`).join(", ")}`);
      } else if (!summaryApplied && source === "final-3") {
        appendExecLog(["终态补拉完成：仍未获取到 summary，请在 Agent 运行信息中查看任务输出"]);
      }
      if (
        model.business.enabled
        && model.business.autoStartAfterControl
        && !autoBusinessStartedRef.current
        && nextJobs.every((job) => job.status === "done")
        && summaryApplied
      ) {
        autoBusinessStartedRef.current = true;
        appendExecLog(["控制层已完成，开始自动启动业务层压测"]);
        startBusinessTest().catch((error) => {
          appendExecLog([`[ERR] 自动启动业务层失败: ${(error as Error).message}`]);
        });
      }
    }
  };

  const pollTunnelJobs = async (jobs: TunnelExecutionJob[], source = "status") => {
    const currentJobs = tunnelJobsRef.current.length ? tunnelJobsRef.current : jobs;
    const nextJobs: TunnelExecutionJob[] = [];
    for (const job of currentJobs) {
      if (!job.jobId) {
        nextJobs.push(job);
        continue;
      }
      try {
        const data = await proxyAgent(job.baseUrl, `/api/tunnel/iperf3/${job.jobId}/status?log_tail=120`) as RemoteStatusResponse;
        const summaryError = typeof data.summary?.error === "string" ? data.summary.error : "";
        nextJobs.push({
          ...job,
          status: data.status || job.status,
          error: data.error || summaryError || "",
          command: data.command || job.command,
          summary: data.summary || job.summary
        });
      } catch (error) {
        nextJobs.push({ ...job, status: "failed", error: (error as Error).message });
      }
    }
    const nextSummaries = nextJobs
      .map((job) => normalizeTunnelSummary(job.summary, job.label))
      .filter((item): item is TunnelSummary => Boolean(item));
    const statusKey = nextJobs.map((job) => `${job.label}:${job.status}:${job.error || ""}`).join("|");
    const summaryKey = JSON.stringify(nextSummaries.map((item) => ({
      agent: item.agent,
      sent: Number(item.sentMbps || 0).toFixed(3),
      received: Number(item.receivedMbps || 0).toFixed(3),
      loss: item.lossPercent === undefined ? "" : Number(item.lossPercent).toFixed(3),
      error: item.error || "",
      partial: item.partial ? 1 : 0
    })));
    const statusChanged = statusKey !== lastTunnelStatusKeyRef.current;
    const summaryChanged = summaryKey !== lastTunnelSummaryKeyRef.current;
    tunnelJobsRef.current = nextJobs;
    if (statusChanged) {
      setTunnelJobs(nextJobs);
    }
    if (summaryChanged) {
      setTunnelSummaries(nextSummaries);
      lastTunnelSummaryKeyRef.current = summaryKey;
      const sampledAt = new Date().toISOString();
      const nextSampleRows = nextJobs
        .map((job) => {
          const summary = normalizeTunnelSummary(job.summary, job.label);
          if (!summary) return null;
          const final = isTerminalJobStatus(job.status) && !summary.partial;
          return {
            ...summary,
            key: `${job.jobId || job.label}-${final ? "final" : sampledAt}`,
            sampledAt,
            status: job.status,
            final,
            jobId: job.jobId
          } as TunnelSampleRow;
        })
        .filter((item): item is TunnelSampleRow => Boolean(item));
      if (nextSampleRows.length) {
        const existing = tunnelSamplesRef.current.filter((item) => !nextSampleRows.some((next) => next.final && item.jobId === next.jobId && item.final));
        const nextSamples = [...existing, ...nextSampleRows].slice(-2000);
        tunnelSamplesRef.current = nextSamples;
        setTunnelSamples(nextSamples);
      }
    }
    const nextPhase = phaseFromAllJobs([], nextJobs);
    setTunnelPhase(nextPhase);
    if (activeHistoryIdRef.current) {
      const updated = updateRunHistory(activeHistoryIdRef.current, {
        tunnelJobs: nextJobs,
        tunnelSummaries: nextSummaries,
        tunnelSamples: tunnelSamplesRef.current,
        finishedAt: nextJobs.every((job) => isTerminalJobStatus(job.status)) ? new Date().toISOString() : undefined,
        error: nextJobs.find((job) => job.error)?.error
      });
      if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
      setHistory(listRunHistory());
    }
    if (statusChanged || summaryChanged) {
      lastTunnelStatusKeyRef.current = statusKey;
      setTunnelLog((prev) => [
        ...prev,
        ...nextJobs.map((job) => `[${job.label}] ${job.status}${job.error ? ` | ${job.error}` : ""}`),
        `结果来源: ${source}${nextSummaries.length ? "，已获取隧道采样" : "，等待首个采样"}`
      ].slice(-200));
    }
    if (nextJobs.every((job) => isTerminalJobStatus(job.status))) {
      setTunnelRunning(false);
      if (tunnelPollTimerRef.current) {
        window.clearInterval(tunnelPollTimerRef.current);
        tunnelPollTimerRef.current = null;
      }
      if (tunnelServerJobsRef.current.length) {
        stopTunnelServerJobs("客户端任务已结束").catch((error) => {
          setTunnelLog((prev) => [...prev, `[WARN] 停止隧道 Server 失败: ${(error as Error).message}`].slice(-200));
        });
      }
      message.info(`隧道链路测试结束: ${nextJobs.map((job) => `${job.label}=${job.status}`).join(", ")}`);
      setView("result");
    }
  };

  const pollBusinessJobs = async (jobs: BusinessExecutionJob[], source = "status") => {
    const currentJobs = businessJobsRef.current.length ? businessJobsRef.current : jobs;
    const nextJobs: BusinessExecutionJob[] = [];
    for (const job of currentJobs) {
      try {
        const data = await proxyAgent(job.baseUrl, `/api/business/${job.jobId}/status?log_tail=120`) as RemoteStatusResponse;
        nextJobs.push({
          ...job,
          status: data.status || job.status,
          error: data.error || "",
          command: data.command || job.command,
          outputDir: data.output_dir || job.outputDir,
          summary: data.summary || job.summary
        });
      } catch (error) {
        nextJobs.push({ ...job, status: "failed", error: (error as Error).message });
      }
    }
    businessJobsRef.current = nextJobs;
    setBusinessJobs(nextJobs);
    setBusinessPhase(phaseFromJobs(nextJobs));
    const merged = mergeBusinessSummaries(nextJobs.map((job) => job.summary).filter(Boolean));
    if (merged) {
      setBusinessSummaryRaw(merged);
      const nextBusinessTrend = appendBusinessTrendPoint(businessTrendPointsRef.current, buildBusinessTrendPoint(merged));
      businessTrendPointsRef.current = nextBusinessTrend;
      setBusinessTrendPoints(nextBusinessTrend);
      if (activeHistoryIdRef.current) {
        const status = phaseFromJobs(nextJobs);
        const updated = updateRunHistory(activeHistoryIdRef.current, {
          status,
          businessJobs: nextJobs,
          businessSummary: merged,
          businessTrend: nextBusinessTrend,
          finishedAt: nextJobs.every((job) => isTerminalJobStatus(job.status)) ? new Date().toISOString() : undefined,
          error: nextJobs.find((job) => job.error)?.error
        });
        if (updated) {
          upsertManagerHistory(managerBase, updated).catch(() => undefined);
          setHistory(listRunHistory());
        }
      }
    } else {
      const firstSummary = nextJobs.find((job) => job.summary)?.summary;
      if (firstSummary) setBusinessSummaryRaw(firstSummary);
    }
    setBusinessLog((prev) => [
      ...prev,
      ...nextJobs.map((job) => `[${job.label}] ${job.status}${job.error ? ` | ${job.error}` : ""}`),
      `结果来源: ${source}${nextJobs.some((job) => job.summary) ? "，已获取业务层 summary" : "，等待业务层 summary"}`
    ].slice(-240));
    if (nextJobs.every((job) => isTerminalJobStatus(job.status))) {
      setBusinessRunning(false);
      if (businessPollTimerRef.current) {
        window.clearInterval(businessPollTimerRef.current);
        businessPollTimerRef.current = null;
      }
      message.info(`业务层压测结束: ${nextJobs.map((job) => `${job.label}=${job.status}`).join(", ")}`);
      setView("result");
      setResultSubView("business");
    }
  };

  const startBusinessTest = async () => {
    if (businessRunning) return;
    if (!model.business.enabled) {
      message.warning("请先开启业务层访问测试开关");
      return;
    }
    if (!model.business.interfaces.length || !model.business.scenarios.length) {
      message.error("请先配置业务接口和业务场景");
      return;
    }
    if (!model.business.contextContent && !latestControlContextPath()) {
      message.error("请先运行控制层生成 user_contexts.jsonl，或填写执行端可读取的上下文路径");
      return;
    }
    setBusinessPhase("starting");
    setBusinessRunning(true);
    setBusinessJobs([]);
    setBusinessSummaryRaw(null);
    setBusinessTrendPoints([]);
    businessJobsRef.current = [];
    businessTrendPointsRef.current = [];
    setBusinessLog([`开始业务层压测 ${new Date().toLocaleString()}`]);
    try {
      const targets = await resolveExecutionTargets();
      if (model.run.remoteEnabled && (targets.some((target) => target.weight <= 0) || targets.reduce((acc, item) => acc + item.weight, 0) !== 100)) {
        throw new Error("远程 Agent 分压比例必须合计 100%，且每个已选 Agent 比例需要大于 0");
      }
      const allocations = splitConcurrency(model.business.concurrency, targets.map((target) => target.weight));
      const jobs: BusinessExecutionJob[] = [];
      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i];
        const payload = createBusinessPayload(allocations[i] || 1);
        let data: RemoteStartResponse;
        try {
          data = await proxyAgent(target.baseUrl, "/api/business/start", "POST", payload) as RemoteStartResponse;
        } catch (error) {
          throw new Error(`${target.label} 业务层启动失败: ${(error as Error).message}`);
        }
        if (!data.job_id) throw new Error(`${target.label} 业务层启动失败：执行端未返回任务ID`);
        jobs.push({
          kind: "business",
          agentId: target.id,
          label: target.label,
          baseUrl: target.baseUrl,
          jobId: data.job_id,
          status: data.status || "running",
          command: data.command,
          concurrency: allocations[i] || 1
        });
      }
      businessJobsRef.current = jobs;
      setBusinessJobs(jobs);
      setBusinessJobId(jobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
      const historyId = activeHistoryIdRef.current || `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
      if (!activeHistoryIdRef.current) {
        const historyRecord: RunHistoryRecord = {
          id: historyId,
          name: `业务层压测 ${new Date().toLocaleString()}`,
          status: "running",
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          mode: model.run.remoteEnabled ? "remote" : "local",
          scenarioIds: [],
          scenarioNames: selectedBusinessScenarios.map((item) => item.name),
          run: { ...model.run, concurrency: model.business.concurrency, durationSec: model.business.durationSec },
          jobs: [],
          businessJobs: jobs,
          rows: [],
          trend: []
        };
        await persistHistoryRecord(historyRecord);
        setActiveHistoryId(historyId);
        activeHistoryIdRef.current = historyId;
      } else {
        const updated = updateRunHistory(historyId, {
          status: "running",
          businessJobs: jobs,
          scenarioNames: selectedBusinessScenarios.map((item) => item.name)
        });
        if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
      }
      setBusinessPhase("running");
      setBusinessLog((prev) => [
        ...prev,
        `执行端: ${jobs.map((job) => `${job.label}(${job.concurrency})`).join(", ")}`,
        `业务任务ID: ${jobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`,
        `上下文来源: ${model.business.contextContent ? "手动上传/粘贴" : latestControlContextPath()}`,
        `实际执行业务场景: ${selectedBusinessScenarios.map((item) => `${item.name}(${item.id}, weight=${item.weight})`).join(" -> ")}`,
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`,
        ...jobs.map((job) => `[${job.label}] ${job.command || ""}`)
      ]);
      if (businessPollTimerRef.current) window.clearInterval(businessPollTimerRef.current);
      businessPollTimerRef.current = window.setInterval(() => {
        pollBusinessJobs(businessJobsRef.current).catch((error) => {
          setBusinessLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
        });
      }, Math.max(1, model.run.remotePullSec) * 1000);
      await pollBusinessJobs(jobs);
      message.success("已启动业务层压测");
    } catch (error) {
      setBusinessRunning(false);
      setBusinessPhase("failed");
      if (businessPollTimerRef.current) {
        window.clearInterval(businessPollTimerRef.current);
        businessPollTimerRef.current = null;
      }
      setBusinessLog((prev) => [...prev, `[ERR] 启动失败: ${(error as Error).message}`].slice(-240));
      message.error((error as Error).message);
    }
  };

  const stopBusinessTest = async () => {
    if (!businessRunning && !businessJobsRef.current.length) return;
    setBusinessPhase("stopping");
    try {
      await Promise.all(businessJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, `/api/business/${job.jobId}/stop`, "POST")));
      setBusinessLog((prev) => [...prev, `触发停止: ${new Date().toLocaleString()}`].slice(-240));
      await pollBusinessJobs(businessJobsRef.current, "stop-status");
    } catch (error) {
      setBusinessPhase("failed");
      message.error(`停止业务层压测失败: ${(error as Error).message}`);
    }
  };

  const startTunnelTest = async () => {
    if (tunnelRunning) return;
    if (!model.tunnel.enabled) {
      message.warning("请先开启隧道链路测试开关");
      return;
    }
    if (!model.tunnel.autoServerEnabled && !model.tunnel.server.trim()) {
      message.error("请填写 iperf3 Server 地址");
      return;
    }
    if (model.tunnel.port <= 0) {
      message.error("iperf3 端口必须大于 0");
      return;
    }
    setTunnelPhase("starting");
    setTunnelRunning(true);
    setTunnelJobs([]);
    setTunnelSummaries([]);
    setTunnelSamples([]);
    setTunnelLog([`开始隧道链路测试 ${new Date().toLocaleString()}`]);
    tunnelJobsRef.current = [];
    tunnelServerJobsRef.current = [];
    tunnelSamplesRef.current = [];
    lastTunnelStatusKeyRef.current = "";
    lastTunnelSummaryKeyRef.current = "";
    try {
      const targets = await resolveExecutionTargets();
      for (const target of targets) {
        const health = await fetchAgentHealth(target.baseUrl);
        const version = String(health.version || "");
        if (!isExpectedAgentVersion(version)) {
          throw new Error(`${target.label} Agent 版本为 ${version || "旧版/未知"}，不支持隧道链路测试。请在 Agent管理中复制安装/更新命令，在该服务器重新安装 Agent。`);
        }
        if (!health.iperf3_available) {
          throw new Error(`${target.label} 执行端未找到可用 iperf3。请在 Agent管理中重新安装/更新 Agent，或在该机器安装 iperf3。health错误: ${health.iperf3_error || "-"}`);
        }
      }
      let clientTargets = targets;
      let payload = createTunnelPayload();
      let topologyLine = `iperf3 Server: ${payload.server}`;
      if (model.tunnel.autoServerEnabled) {
        const serverTarget = model.run.remoteEnabled
          ? targets.find((target) => target.id === model.tunnel.serverAgentId)
          : targets[0];
        if (!serverTarget) {
          throw new Error("已开启自动启动 Server Agent，请先在执行计划中选择作为 iperf3 Server 的 Agent");
        }
        let serverData: RemoteStartResponse;
        try {
          serverData = await proxyAgent(serverTarget.baseUrl, "/api/tunnel/iperf3/server/start", "POST", { port: model.tunnel.port }) as RemoteStartResponse;
        } catch (startErr) {
          throw new Error(formatAgentRequestError((startErr as Error).message, `${serverTarget.label} Server`));
        }
        if (!serverData.job_id) throw new Error(`${serverTarget.label} Server 启动失败：执行端未返回任务ID`);
        const serverJob: TunnelExecutionJob = {
          kind: "tunnel",
          agentId: serverTarget.id,
          label: `${serverTarget.label} Server`,
          baseUrl: serverTarget.baseUrl,
          jobId: serverData.job_id,
          status: serverData.status || "running",
          command: serverData.command
        };
        tunnelServerJobsRef.current = [serverJob];
        const serverHost = serverTarget.host || safeUrlHostname(serverTarget.baseUrl);
        if (!serverHost) throw new Error(`${serverTarget.label} 未解析到可作为 iperf3 Server 的地址`);
        payload = createTunnelPayload(serverHost);
        topologyLine = `自动 Server: ${serverTarget.label} (${serverHost}:${model.tunnel.port})`;
        const nonServerTargets = targets.filter((target) => target.id !== serverTarget.id);
        clientTargets = nonServerTargets.length ? nonServerTargets : targets;
        setTunnelLog((prev) => [
          ...prev,
          `${topologyLine}`,
          `Server任务ID: ${serverTarget.label}:${serverData.job_id}`,
          `[${serverTarget.label} Server] ${serverData.command || ""}`
        ].slice(-200));
      }
      const jobs: TunnelExecutionJob[] = [];
      for (const target of clientTargets) {
        let data: RemoteStartResponse;
        try {
          data = await proxyAgent(target.baseUrl, "/api/tunnel/iperf3/start", "POST", payload) as RemoteStartResponse;
        } catch (startErr) {
          throw new Error(formatAgentRequestError((startErr as Error).message, target.label));
        }
        if (!data.job_id) throw new Error(`${target.label} 启动失败：执行端未返回隧道任务ID`);
        jobs.push({
          kind: "tunnel",
          agentId: target.id,
          label: target.label,
          baseUrl: target.baseUrl,
          jobId: data.job_id,
          status: data.status || "running",
          command: data.command
        });
      }
      tunnelJobsRef.current = jobs;
      setTunnelJobs(jobs);
      setTunnelPhase("running");
      setTunnelLog((prev) => [
        ...prev,
        topologyLine,
        `执行端: ${jobs.map((job) => job.label).join(", ")}`,
        `隧道任务ID: ${jobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`,
        ...jobs.map((job) => `[${job.label}] ${job.command || ""}`),
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`
      ]);
      if (tunnelPollTimerRef.current) window.clearInterval(tunnelPollTimerRef.current);
      tunnelPollTimerRef.current = window.setInterval(() => {
        pollTunnelJobs(tunnelJobsRef.current).catch((error) => {
          setTunnelLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-200));
        });
      }, Math.max(1, model.run.remotePullSec) * 1000);
      await pollTunnelJobs(jobs);
      message.success("已启动隧道链路测试");
    } catch (error) {
      await stopTunnelServerJobs("启动失败回滚");
      setTunnelRunning(false);
      setTunnelPhase("failed");
      if (tunnelPollTimerRef.current) {
        window.clearInterval(tunnelPollTimerRef.current);
        tunnelPollTimerRef.current = null;
      }
      const rawMessage = (error as Error).message;
      const friendlyMessage = rawMessage.includes("/api/tunnel/iperf3/start") && rawMessage.includes("HTTP 404")
        ? `${rawMessage}\n该 Agent 版本不支持隧道链路测试，请在 Agent管理 -> Agent手册 中重新安装/更新 quic-remote-agent 后再执行。`
        : rawMessage;
      setTunnelLog((prev) => [...prev, `[ERR] 启动失败: ${friendlyMessage}`].slice(-200));
      message.error(friendlyMessage);
    }
  };

  const stopTunnelTest = async () => {
    if (!tunnelRunning && !tunnelJobsRef.current.length && !tunnelServerJobsRef.current.length) return;
    setTunnelPhase("stopping");
    try {
      await Promise.all(tunnelJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, `/api/tunnel/iperf3/${job.jobId}/stop`, "POST")));
      await stopTunnelServerJobs("用户停止");
      setTunnelLog((prev) => [...prev, `触发停止: ${new Date().toLocaleString()}`].slice(-200));
      await pollTunnelJobs(tunnelJobsRef.current, "stop-status");
    } catch (error) {
      setTunnelPhase("failed");
      message.error(`停止隧道测试失败: ${(error as Error).message}`);
    }
  };

  const startRunMature = async () => {
    if (running) return;
    if (!csvContent.trim() && !model.run.csvPath.trim()) {
      message.error("请先在执行计划页面上传 CSV 文件，或填写执行端可读取的 CSV 路径");
      return;
    }
    const selectedScenarioIds = runOrder.filter((id) => runEnabled[id]);
    if (!selectedScenarioIds.length) {
      message.error("请至少启用一个场景");
      return;
    }
    setRunPhase("starting");
    setRunning(true);
    setRows([]);
    setSummaryRaw(null);
    setResultSource("");
    setTrendPoints([]);
    trendPointsRef.current = [];
    setExecutionJobs([]);
    executionJobsRef.current = [];
    lastExecutionStatusKeyRef.current = "";
    autoBusinessStartedRef.current = false;
    clearFinalPullTimers();
    try {
      const scenarioContent = buildScenarioContent(model, runOrder, runEnabled);
      const targets = await resolveExecutionTargets();
      if (model.run.remoteEnabled && (targets.some((target) => target.weight <= 0) || targets.reduce((acc, item) => acc + item.weight, 0) !== 100)) {
        throw new Error("远程 Agent 分压比例必须合计 100%，且每个已选 Agent 比例需要大于 0");
      }
      const allocations = splitConcurrency(model.run.concurrency, targets.map((target) => target.weight));
      const jobs: ExecutionJob[] = [];
      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i];
        const payload = createRunPayload(scenarioContent, allocations[i] || 1);
        const data = await proxyAgent(target.baseUrl, "/api/run/start", "POST", payload) as RemoteStartResponse;
        if (!data.job_id) {
          throw new Error(`${target.label} 启动失败：执行端未返回任务ID`);
        }
        jobs.push({
          agentId: target.id,
          label: target.label,
          baseUrl: target.baseUrl,
          jobId: data.job_id,
          status: data.status || "running",
          command: data.command,
          concurrency: allocations[i] || 1
        });
      }
      executionJobsRef.current = jobs;
      setExecutionJobs(jobs);
      const scenarioNames = selectedScenarioIds.map((id) => model.scenarios.find((scenario) => scenario.id === id)?.name || id);
      const historyId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
      const historyRecord: RunHistoryRecord = {
        id: historyId,
        name: `${scenarioNames.join(", ") || "未命名任务"} ${new Date().toLocaleString()}`,
        status: "running",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: model.run.remoteEnabled ? "remote" : "local",
        scenarioIds: selectedScenarioIds,
        scenarioNames,
        run: { ...model.run },
        jobs,
        rows: [],
        trend: []
      };
      await persistHistoryRecord(historyRecord);
      setActiveHistoryId(historyId);
      activeHistoryIdRef.current = historyId;
      setRemoteJobId(jobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
      setRunning(true);
      setRunPhase("running");
      setElapsedSec(0);
      setTargetDuration(model.run.durationSec);
      setRemoteStatus(jobs.map((job) => `${job.label}:${job.status}`).join(" | "));
      setExecLog([
        `开始执行 ${new Date().toLocaleString()}`,
        `执行端: ${jobs.map((job) => `${job.label}(${job.concurrency})`).join(", ")}`,
        `任务ID: ${jobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`,
        `执行场景快照: ${scenarioNames.map((name, index) => `${index + 1}. ${name}`).join(" | ")}`,
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`,
        ...jobs.map((job) => `[${job.label}] ${job.command || ""}`)
      ]);
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = window.setInterval(() => {
        pollExecutionJobs(executionJobsRef.current).catch((err) => {
          appendExecLog([`[ERR] ${String(err)}`]);
        });
      }, Math.max(1, model.run.remotePullSec) * 1000);
      await pollExecutionJobs(jobs);
      message.success("已发送压测任务");
    } catch (e) {
      setRunning(false);
      setRunPhase("failed");
      if (activeHistoryIdRef.current) {
        const updated = updateRunHistory(activeHistoryIdRef.current, { status: "failed", error: (e as Error).message, finishedAt: new Date().toISOString() });
        if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
        setHistory(listRunHistory());
      }
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      clearFinalPullTimers();
      setExecLog((prev) => [...prev, `[ERR] 启动失败: ${(e as Error).message}`].slice(-300));
      message.error((e as Error).message);
    }
  };

  const stopRunMature = async () => {
    if (!running || !executionJobs.length) return;
    setRunPhase("stopping");
    try {
      const quicStopJobs = executionJobsRef.current.length ? executionJobsRef.current : executionJobs;
      await Promise.all(quicStopJobs.map((job) => proxyAgent(job.baseUrl, `/api/run/${job.jobId}/stop`, "POST")));
      appendExecLog([`触发停止: ${new Date().toLocaleString()}`]);
      message.warning("已向所有执行端发送停止请求");
      await pollExecutionJobs(executionJobsRef.current.length ? executionJobsRef.current : executionJobs, "stop-status");
    } catch (e) {
      message.error(`停止失败: ${(e as Error).message}`);
      setRunPhase("failed");
    }
  };

  const contextPathFromControlJobs = (jobs: ExecutionJob[]): string => {
    const first = jobs.find((job) => job.outputDir);
    if (!first?.outputDir) return latestControlContextPath();
    const sep = first.outputDir.includes("\\") ? "\\" : "/";
    return `${first.outputDir.replace(/[\\/]+$/, "")}${sep}user_contexts.jsonl`;
  };

  const startCompositeScenario = async () => {
    if (compositeRunning || running || businessRunning || tunnelRunning) {
      message.warning("已有任务正在执行，请先停止或等待结束");
      return;
    }
    if (!model.composite.enabled) {
      message.warning("请先启用综合业务场景");
      return;
    }
    const effectiveCsvPath = model.run.csvPath.trim() || activeEnvironment.csvPath.trim();
    if (!csvContent.trim() && !effectiveCsvPath) {
      message.error("综合业务场景需要 CSV 用户数据，请先在测试环境配置 CSV，或上传 CSV");
      return;
    }
    const lifecyclePhases = (model.composite.controlLifecycle || []).filter((phase) => phase.enabled && phase.scenarioId);
    if (!lifecyclePhases.length) {
      message.error("请至少启用一个控制层生命周期阶段");
      return;
    }
    if (model.composite.includeBusinessTraffic && (!model.business.interfaces.length || !selectedBusinessScenarios.length)) {
      message.error("综合业务场景包含业务流量，请先配置并勾选业务场景");
      return;
    }

    compositeRunningRef.current = true;
    setCompositeRunning(true);
    setCompositePhase("starting");
    setCompositeLog([`开始综合业务场景 ${new Date().toLocaleString()}`]);
    setRunDomain("composite");
    setResultSource("");
    setRows([]);
    setSummaryRaw(null);
    setBusinessSummaryRaw(null);
    setBusinessTrendPoints([]);
    businessTrendPointsRef.current = [];
    clearFinalPullTimers();

    try {
      const targets = await resolveExecutionTargets();
      if (model.run.remoteEnabled && (targets.some((target) => target.weight <= 0) || targets.reduce((acc, item) => acc + item.weight, 0) !== 100)) {
        throw new Error("远程 Agent 分压比例必须合计 100%，且每个已选 Agent 比例需要大于 0");
      }
      const bootstrapPhase = lifecyclePhases[0];
      const maintenancePhases = lifecyclePhases.slice(1);
      const bootstrapScenarioContent = buildCompositeScenarioContent(model, [bootstrapPhase]);
      const maintenanceScenarioContent = maintenancePhases.length ? buildCompositeScenarioContent(model, maintenancePhases) : "";
      const scenarioNames = lifecyclePhases.map((phase) => `${phase.name || phase.id}(${model.scenarios.find((scenario) => scenario.id === phase.scenarioId)?.name || phase.scenarioId})`);
      const controlAllocations = splitConcurrency(model.composite.virtualUsers, targets.map((target) => target.weight));
      const controlJobs: ExecutionJob[] = [];

      setRunning(true);
      setRunPhase("starting");
      setElapsedSec(0);
      setTargetDuration(model.composite.durationSec);
      appendCompositeLog([
        `控制层登录上下文阶段启动: ${bootstrapPhase.name || bootstrapPhase.id}`,
        `后续在线维护阶段: ${maintenancePhases.map((phase) => phase.name || phase.id).join(" -> ") || "未配置"}`,
        `虚拟用户: ${model.composite.virtualUsers}，业务持续 ${model.composite.durationSec}s，每秒新用户 ${model.composite.newUsersPerSec}`
      ]);

      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i];
        const payload = createRunPayload(bootstrapScenarioContent, controlAllocations[i] || 1, {
          durationSec: Math.max(1, Number(bootstrapPhase.durationSec || model.composite.rampUpSec || 60)),
          csvPath: effectiveCsvPath
        });
        const data = await proxyAgent(target.baseUrl, "/api/run/start", "POST", payload) as RemoteStartResponse;
        if (!data.job_id) throw new Error(`${target.label} 控制层启动失败：执行端未返回任务ID`);
        controlJobs.push({
          agentId: target.id,
          label: target.label,
          baseUrl: target.baseUrl,
          jobId: data.job_id,
          status: data.status || "running",
          command: data.command,
          concurrency: controlAllocations[i] || 1
        });
      }
      executionJobsRef.current = controlJobs;
      setExecutionJobs(controlJobs);
      setRemoteJobId(controlJobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
      setRunPhase("running");
      setCompositePhase("running");
      appendCompositeLog([
        `控制层登录任务ID: ${controlJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`,
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`
      ]);
      await pollExecutionJobs(controlJobs, "composite-control-start");

      while (compositeRunningRef.current && !executionJobsRef.current.every((job) => isTerminalJobStatus(job.status))) {
        await sleep(Math.max(1, model.run.remotePullSec) * 1000);
        await pollExecutionJobs(executionJobsRef.current, "composite-control");
      }
      const finishedControlJobs = executionJobsRef.current;
      if (!compositeRunningRef.current) throw new Error("综合业务场景已停止");
      if (finishedControlJobs.some((job) => job.status !== "done")) {
        throw new Error(`控制层阶段未全部成功: ${finishedControlJobs.map((job) => `${job.label}=${job.status}${job.error ? `(${job.error})` : ""}`).join(", ")}`);
      }

      const contextPath = contextPathFromControlJobs(finishedControlJobs);
      appendCompositeLog([`登录上下文阶段完成，上下文: ${contextPath}`]);

      const maintenanceJobs: ExecutionJob[] = [];
      if (maintenancePhases.length) {
        appendCompositeLog([`控制层在线维护负载启动: ${maintenancePhases.map((phase) => phase.name || phase.id).join(" -> ")}`]);
        for (let i = 0; i < targets.length; i += 1) {
          const target = targets[i];
          const payload = createRunPayload(maintenanceScenarioContent, controlAllocations[i] || 1, {
            durationSec: model.composite.durationSec,
            csvPath: effectiveCsvPath
          });
          const data = await proxyAgent(target.baseUrl, "/api/run/start", "POST", payload) as RemoteStartResponse;
          if (!data.job_id) throw new Error(`${target.label} 控制层在线维护启动失败：执行端未返回任务ID`);
          maintenanceJobs.push({
            agentId: target.id,
            label: target.label,
            baseUrl: target.baseUrl,
            jobId: data.job_id,
            status: data.status || "running",
            command: data.command,
            concurrency: controlAllocations[i] || 1
          });
        }
        executionJobsRef.current = [...finishedControlJobs, ...maintenanceJobs];
        setExecutionJobs(executionJobsRef.current);
        appendCompositeLog([`控制层在线维护任务ID: ${maintenanceJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`]);
        await pollExecutionJobs(executionJobsRef.current, "composite-maintenance-start");
      }

      if (model.composite.includeBusinessTraffic) {
        const businessTotalRps = Number((model.composite.virtualUsers * model.composite.businessRpsPerUser).toFixed(2));
        const businessAllocations = splitConcurrency(model.composite.virtualUsers, targets.map((target) => target.weight));
        const weightSum = targets.reduce((acc, target) => acc + Math.max(0, target.weight), 0) || 100;
        const nextBusinessJobs: BusinessExecutionJob[] = [];
        setBusinessRunning(true);
        setBusinessPhase("starting");
        setBusinessJobs([]);
        businessJobsRef.current = [];
        setBusinessLog([`综合场景自动启动业务访问 ${new Date().toLocaleString()}`]);
        appendCompositeLog([`业务访问阶段启动: 总RPS=${businessTotalRps || "不限速"}，业务场景=${selectedBusinessScenarios.map((item) => item.name).join(" -> ")}`]);

        for (let i = 0; i < targets.length; i += 1) {
          const target = targets[i];
          const payload = createBusinessPayload(businessAllocations[i] || 1, {
            durationSec: model.composite.durationSec,
            rps: businessTotalRps > 0 ? Number((businessTotalRps * Math.max(0, target.weight) / weightSum).toFixed(2)) : 0,
            contextPath
          });
          const data = await proxyAgent(target.baseUrl, "/api/business/start", "POST", payload) as RemoteStartResponse;
          if (!data.job_id) throw new Error(`${target.label} 业务访问启动失败：执行端未返回任务ID`);
          nextBusinessJobs.push({
            kind: "business",
            agentId: target.id,
            label: target.label,
            baseUrl: target.baseUrl,
            jobId: data.job_id,
            status: data.status || "running",
            command: data.command,
            concurrency: businessAllocations[i] || 1
          });
        }
        businessJobsRef.current = nextBusinessJobs;
        setBusinessJobs(nextBusinessJobs);
        setBusinessJobId(nextBusinessJobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
        setBusinessPhase("running");
        appendCompositeLog([`业务访问任务ID: ${nextBusinessJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`]);
        await pollBusinessJobs(nextBusinessJobs, "composite-business-start");
        while (
          compositeRunningRef.current
          && (
            !businessJobsRef.current.every((job) => isTerminalJobStatus(job.status))
            || (maintenanceJobs.length > 0 && !executionJobsRef.current.filter((job) => maintenanceJobs.some((m) => m.jobId === job.jobId)).every((job) => isTerminalJobStatus(job.status)))
          )
        ) {
          await sleep(Math.max(1, model.run.remotePullSec) * 1000);
          if (businessJobsRef.current.some((job) => !isTerminalJobStatus(job.status))) {
            await pollBusinessJobs(businessJobsRef.current, "composite-business");
          }
          if (maintenanceJobs.length > 0 && executionJobsRef.current.some((job) => maintenanceJobs.some((m) => m.jobId === job.jobId) && !isTerminalJobStatus(job.status))) {
            await pollExecutionJobs(executionJobsRef.current, "composite-maintenance");
          }
        }
        const finishedBusinessJobs = businessJobsRef.current;
        if (!compositeRunningRef.current) throw new Error("综合业务场景已停止");
        if (finishedBusinessJobs.some((job) => job.status !== "done")) {
          throw new Error(`业务访问阶段未全部成功: ${finishedBusinessJobs.map((job) => `${job.label}=${job.status}${job.error ? `(${job.error})` : ""}`).join(", ")}`);
        }
        const finishedMaintenanceJobs = executionJobsRef.current.filter((job) => maintenanceJobs.some((m) => m.jobId === job.jobId));
        if (finishedMaintenanceJobs.some((job) => job.status !== "done")) {
          throw new Error(`控制层在线维护阶段未全部成功: ${finishedMaintenanceJobs.map((job) => `${job.label}=${job.status}${job.error ? `(${job.error})` : ""}`).join(", ")}`);
        }
      } else {
        if (maintenanceJobs.length > 0) {
          while (compositeRunningRef.current && executionJobsRef.current.some((job) => maintenanceJobs.some((m) => m.jobId === job.jobId) && !isTerminalJobStatus(job.status))) {
            await sleep(Math.max(1, model.run.remotePullSec) * 1000);
            await pollExecutionJobs(executionJobsRef.current, "composite-maintenance");
          }
        }
        appendCompositeLog(["未启用业务访问流量，综合场景仅执行控制层登录与在线维护负载"]);
      }

      if (model.composite.includeTunnelMetrics) {
        appendCompositeLog(["隧道指标采集说明: 本轮综合执行已保留 WireGuard 网卡 TX/RX 指标入口；如需 iperf3 专项吞吐，请使用隧道链路专项测试。"]);
      }
      setCompositePhase("done");
      appendCompositeLog([`综合业务场景完成 ${new Date().toLocaleString()}`]);
      message.success("综合业务场景执行完成");
      setView("result");
      setResultSubView(model.composite.includeBusinessTraffic ? "business" : "control");
    } catch (error) {
      setCompositePhase(compositeRunningRef.current ? "failed" : "stopped");
      appendCompositeLog([`[ERR] ${(error as Error).message}`]);
      message.error((error as Error).message);
    } finally {
      compositeRunningRef.current = false;
      setCompositeRunning(false);
      setRunning(false);
      setBusinessRunning(false);
    }
  };

  const stopCompositeScenario = async () => {
    if (!compositeRunningRef.current && !compositeRunning) return;
    compositeRunningRef.current = false;
    setCompositePhase("stopping");
    appendCompositeLog([`触发停止: ${new Date().toLocaleString()}`]);
    await Promise.allSettled([
      ...executionJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, `/api/run/${job.jobId}/stop`, "POST")),
      ...businessJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, `/api/business/${job.jobId}/stop`, "POST"))
    ]);
    setCompositePhase("stopped");
    setRunning(false);
    setBusinessRunning(false);
    message.warning("已向综合业务场景相关任务发送停止请求");
  };

  const loadSummary = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      const summary = JSON.parse(text) as SummaryFile;
      const parsedRows = parseSummaryObject(summary);
      setSummaryRaw(summary);
      setRows(parsedRows);
      const importedTrend = appendTrendPoint([], buildTrendPoint(parsedRows));
      setTrendPoints(importedTrend);
      trendPointsRef.current = importedTrend;
      setResultSource("import");
      message.success("summary.json 导入成功");
    } catch {
      message.error("summary.json 格式错误");
    }
  };

  const buildCurrentReportMeta = (): ReportMeta => ({
    jobId: remoteJobId || activeHistoryId || "-",
    status: remoteStatus || runPhase,
    source: resultSource || (remoteJobId ? "执行任务" : "当前页面"),
    generatedAt: new Date().toLocaleString(),
    mode: model.run.remoteEnabled ? "remote" : "local",
    host: model.run.host,
    port: model.run.port,
    durationSec: model.run.durationSec,
    concurrency: model.run.concurrency,
    scenarioNames: runRows.filter((scenario) => runEnabled[scenario.id]).map((scenario) => scenario.name),
    agents: executionJobs.map((job) => `${job.label}:${job.baseUrl}`),
    environment: model.environment,
    composite: model.composite,
    wireguardClientSim: model.wireguardClientSim,
    metricScope: "控制层结果反映 SDP 控制面接口容量；业务层结果反映授权应用访问链路端到端容量；隧道链路结果反映 WireGuard 通道吞吐、丢包和稳定性。综合业务场景用于组合解释真实客户端在线访问能力。",
    summary: summaryRaw
  });

  const buildBusinessReportData = (): BusinessReportData => ({
    summary: businessSummaryRaw,
    scenarios: businessScenarioRows,
    interfaces: businessInterfaceRows,
    failures: businessFailureDetails,
    agents: businessAgentSummaryRows,
    trend: businessTrendPoints
  });

  const hasExportableData = () => layeredRows.length > 0 || tunnelSummaries.length > 0 || Boolean(businessSummaryRaw);

  const exportCsvReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    downloadText(`report-${Date.now()}.csv`, buildCsvReport(layeredRows, failureDetails, tunnelDisplayRows, buildCurrentReportMeta(), buildBusinessReportData()), "text/csv;charset=utf-8");
  };

  const exportJsonReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    downloadText(`report-${Date.now()}.json`, buildJsonReport(layeredRows, failureDetails, buildCurrentReportMeta(), tunnelDisplayRows, buildBusinessReportData()), "application/json;charset=utf-8");
  };

  const exportHtmlReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    downloadText(`report-${Date.now()}.html`, buildHtmlReport(layeredRows, failureDetails, buildCurrentReportMeta(), tunnelDisplayRows, buildBusinessReportData()), "text/html;charset=utf-8");
  };

  const restoreHistoryRecord = (record: RunHistoryRecord) => {
    setRows(record.rows || []);
    setSummaryRaw(record.summary || null);
    setExecutionJobs(record.jobs || []);
    executionJobsRef.current = record.jobs || [];
    setBusinessJobs(record.businessJobs || []);
    businessJobsRef.current = record.businessJobs || [];
    setBusinessSummaryRaw(record.businessSummary || null);
    setBusinessTrendPoints(record.businessTrend || []);
    businessTrendPointsRef.current = record.businessTrend || [];
    setBusinessJobId((record.businessJobs || []).map((job) => `${job.label}:${job.jobId}`).join(" | "));
    setTunnelJobs(record.tunnelJobs || []);
    tunnelJobsRef.current = record.tunnelJobs || [];
    setTunnelSummaries(record.tunnelSummaries || []);
    setTunnelSamples((record.tunnelSamples || []) as TunnelSampleRow[]);
    tunnelSamplesRef.current = (record.tunnelSamples || []) as TunnelSampleRow[];
    setTrendPoints(record.trend || []);
    trendPointsRef.current = record.trend || [];
    setRemoteJobId((record.jobs || []).map((job) => `${job.label}:${job.jobId}`).join(" | "));
    setRemoteStatus((record.jobs || []).map((job) => `${job.label}:${job.status}`).join(" | ") || record.status);
    setResultSource(`历史任务 ${record.id}`);
    setActiveHistoryId(record.id);
    activeHistoryIdRef.current = record.id;
    setView("result");
    message.success("历史任务结果已恢复");
  };

  const removeHistoryRecord = async (id: string) => {
    deleteRunHistory(id);
    try {
      await deleteManagerHistory(managerBase, id);
    } catch {
      // Local deletion still applies if Manager is unavailable.
    }
    setHistory(listRunHistory());
    if (activeHistoryIdRef.current === id) {
      activeHistoryIdRef.current = "";
      setActiveHistoryId("");
    }
  };

  const runRows = runOrder.map((id) => model.scenarios.find((s) => s.id === id)).filter((x): x is ScenarioModel => Boolean(x));
  const filteredHistory = useMemo(() => {
    const keyword = historyKeyword.trim().toLowerCase();
    const now = Date.now();
    const maxAgeMs = historyRangeFilter === "7d" ? 7 * 24 * 3600 * 1000 : historyRangeFilter === "30d" ? 30 * 24 * 3600 * 1000 : 0;
    return history.filter((record) => {
      if (historyStatusFilter !== "all" && record.status !== historyStatusFilter) return false;
      if (historyModeFilter !== "all" && record.mode !== historyModeFilter) return false;
      if (maxAgeMs > 0 && now - new Date(record.startedAt).getTime() > maxAgeMs) return false;
      if (!keyword) return true;
      const haystack = [
        record.id,
        record.name,
        record.status,
        record.mode,
        ...(record.scenarioNames || []),
        ...(record.jobs || []).map((job) => `${job.label} ${job.jobId} ${job.baseUrl}`),
        ...(record.businessJobs || []).map((job) => `${job.label} ${job.jobId} ${job.baseUrl}`)
      ].join(" ").toLowerCase();
      return haystack.includes(keyword);
    });
  }, [history, historyKeyword, historyModeFilter, historyRangeFilter, historyStatusFilter]);
  const overallRow = useMemo(() => rows.find((row) => row.label === "overall") || rows[0], [rows]);
  const layeredRows = useMemo(() => buildLayeredResultRows(rows, model.scenarios, runOrder, runEnabled), [rows, model.scenarios, runOrder, runEnabled]);
  const failedResultRows = useMemo(() => rows.filter((row) => row.label !== "overall" && row.fail > 0), [rows]);
  const trendOverview = useMemo(() => {
    if (!trendPoints.length) return null;
    const first = trendPoints[0];
    const last = trendPoints[trendPoints.length - 1];
    const maxTps = Math.max(...trendPoints.map((item) => Number(item.tps || 0)));
    const maxP95 = Math.max(...trendPoints.map((item) => Number(item.p95 || 0)));
    const maxFail = Math.max(...trendPoints.map((item) => Number(item.fail || 0)));
    return { first, last, maxTps, maxP95, maxFail, count: trendPoints.length };
  }, [trendPoints]);
  const trendDisplayRows = useMemo(() => {
    const reversed = [...trendPoints].reverse();
    if (reversed.length <= 30) return reversed;
    return reversed.slice(0, 30);
  }, [trendPoints]);
  const tunnelDisplayRows = useMemo(() => (
    tunnelSamples.length ? tunnelSamples : tunnelSummaries.map((summary, index) => ({
      ...summary,
      key: `${summary.agent}-${summary.server}-${summary.port}-${index}`,
      sampledAt: new Date().toISOString(),
      status: summary.error ? "failed" : summary.partial ? "running" : "done",
      final: !summary.partial
    } as TunnelSampleRow))
  ), [tunnelSamples, tunnelSummaries]);
  const tunnelChartRows = useMemo(() => {
    if (tunnelDisplayRows.length <= 300) return tunnelDisplayRows;
    return tunnelDisplayRows.slice(-300);
  }, [tunnelDisplayRows]);
  const tunnelTableRows = useMemo(() => {
    if (tunnelDisplayRows.length <= 120) return tunnelDisplayRows;
    return tunnelDisplayRows.slice(-120);
  }, [tunnelDisplayRows]);
  const tunnelOverview = useMemo(() => {
    const finalRows = tunnelDisplayRows.filter((item) => item.final);
    const source = finalRows.length ? finalRows : tunnelDisplayRows;
    if (!source.length) return null;
    const avg = (selector: (item: TunnelSampleRow) => number | undefined) => {
      const values = source.map(selector).filter((item): item is number => Number.isFinite(Number(item)));
      if (!values.length) return undefined;
      return values.reduce((acc, item) => acc + Number(item), 0) / values.length;
    };
    return {
      sent: avg((item) => item.sentMbps),
      received: avg((item) => item.receivedMbps),
      loss: avg((item) => item.lossPercent),
      jitter: avg((item) => item.jitterMs),
      count: tunnelDisplayRows.length,
      status: tunnelPhase
    };
  }, [tunnelDisplayRows, tunnelPhase]);
  const businessOverviewData = useMemo(() => businessOverview(businessSummaryRaw), [businessSummaryRaw]);
  const businessAgentSummaryRows = useMemo(() => businessAgentRows(businessJobs), [businessJobs]);
  const businessScenarioRows = useMemo(() => businessGroupRows(businessSummaryRaw?.business_scenarios, "scenario"), [businessSummaryRaw]);
  const businessInterfaceRows = useMemo(() => businessGroupRows(businessSummaryRaw?.business_interfaces, "interface"), [businessSummaryRaw]);
  const businessFailureDetails = useMemo(() => businessFailureRows(businessSummaryRaw), [businessSummaryRaw]);
  const businessTrendDisplayRows = useMemo(() => {
    const reversed = [...businessTrendPoints].reverse();
    return reversed.length <= 60 ? reversed : reversed.slice(0, 60);
  }, [businessTrendPoints]);
  const businessVariableFlowRows = useMemo(() => {
    const ifaceMap = new Map(model.business.interfaces.map((item) => [item.id, item]));
    const rows: Array<{ key: string; scenario: string; order: number; interfaceName: string; consumes: string[]; produces: string[] }> = [];
    for (const scenario of model.business.scenarios) {
      (scenario.steps || []).forEach((step, index) => {
        const iface = ifaceMap.get(step.interface_id);
        const renderSource = [
          iface?.url || "",
          iface?.body || "",
          JSON.stringify(iface?.headers || {}),
          JSON.stringify(iface?.cookies || {})
        ].join("\n");
        rows.push({
          key: `${scenario.id}-${step.interface_id}-${index}`,
          scenario: scenario.name || scenario.id,
          order: index + 1,
          interfaceName: iface ? `${iface.name} (${iface.id})` : step.interface_id,
          consumes: extractTemplateRefs(renderSource).filter((name) => !BUILTIN_VARIABLES.has(name)),
          produces: (iface?.extractors || []).map((item) => item.name).filter(Boolean)
        });
      });
    }
    return rows;
  }, [model.business.interfaces, model.business.scenarios]);
  const variableFlowRows = useMemo(() => {
    if (!activeScenario) return [];
    return activeScenario.steps.map((step, index) => {
      const tpl = model.templates.find((item) => item.id === step.templateId);
      const refs = extractTemplateRefs(tpl?.bodyTemplate || "").filter((name) => !BUILTIN_VARIABLES.has(name));
      const produces = (tpl?.extractors || []).map((item) => item.key).filter(Boolean);
      const analysis = analyzeStepConfig(activeScenario, model.templates, step, index);
      return {
        key: `${step.alias}-${index}`,
        order: index + 1,
        alias: step.alias,
        template: tpl?.name || step.templateId,
        consumes: refs,
        produces,
        bindings: step.variableBindings || [],
        analysis
      };
    });
  }, [activeScenario, model.templates]);
  const failureDetails = useMemo(() => {
    const perStepErrors = summaryRaw?.per_step_errors || {};
    const perStepErrorMsgs = summaryRaw?.per_step_error_msgs || {};
    const details: Array<{ key: string; label: string; errorType: string; errorMsg: string; count: number }> = [];
    Object.entries(perStepErrors).forEach(([label, typeMap]) => {
      const msgMap = perStepErrorMsgs[label] || {};
      const topMsgs = Object.entries(msgMap).sort((a, b) => Number(b[1]) - Number(a[1]));
      Object.entries(typeMap as Record<string, number>).forEach(([errorType, count]) => {
        const matchedMsg = topMsgs.find(([, msgCount]) => Number(msgCount) === Number(count))?.[0] || topMsgs[0]?.[0] || "-";
        details.push({
          key: `${label}_${errorType}_${matchedMsg}`,
          label,
          errorType,
          errorMsg: matchedMsg,
          count: Number(count || 0)
        });
      });
    });
    return details.sort((a, b) => b.count - a.count);
  }, [summaryRaw]);
  const resultColumns = useMemo(() => ([
    {
      title: "Label",
      dataIndex: "label",
      render: (value: string, row: ResultRow) => {
        const active = resultFocusLabel === row.label;
        return <Text strong={active}>{value}</Text>;
      }
    },
    { title: "样本数", dataIndex: "samples", width: 100 },
    { title: "成功", dataIndex: "success", width: 100 },
    { title: "失败", dataIndex: "fail", width: 100 },
    { title: "TPS(RPS)", dataIndex: "tps", width: 120 },
    { title: "P95(ms)", dataIndex: "p95", width: 120 },
    { title: "P99(ms)", dataIndex: "p99", width: 120 },
    {
      title: "关联定位",
      width: 280,
      render: (_: unknown, row: ResultRow) => {
        const resolved = resolveResultLinks(row.label);
        if (row.label === "overall") return <Text type="secondary">总体汇总</Text>;
        return (
          <Space wrap>
            <Button size="small" disabled={!resolved.template} onClick={() => { setResultFocusLabel(row.label); focusTemplateFromResult(row.label); }}>接口模板</Button>
            <Button size="small" disabled={!resolved.scenarioMatches.length} onClick={() => { setResultFocusLabel(row.label); focusScenarioStepFromResult(row.label); }}>场景步骤</Button>
            {!resolved.template && !resolved.scenarioMatches.length ? <Text type="secondary">未匹配</Text> : null}
          </Space>
        );
      }
    }
  ]), [resultFocusLabel, rows, model]);
  const layeredResultColumns = useMemo(() => ([
    {
      title: "层级",
      dataIndex: "level",
      width: 100,
      render: (value: LayeredResultRow["level"]) => {
        const label = value === "overall" ? "总览" : value === "scenario" ? "场景" : "接口";
        const color = value === "overall" ? "blue" : value === "scenario" ? "purple" : "default";
        return <Tag color={color}>{label}</Tag>;
      }
    },
    {
      title: "名称",
      dataIndex: "label",
      render: (value: string, row: LayeredResultRow) => (
        <Text strong={row.level !== "interface"} style={{ paddingLeft: row.level === "interface" ? 20 : 0 }}>{value}</Text>
      )
    },
    { title: "场景", dataIndex: "scenarioName", width: 180, render: (value: string) => value || "-" },
    { title: "样本数", dataIndex: "samples", width: 100 },
    { title: "成功", dataIndex: "success", width: 100 },
    { title: "失败", dataIndex: "fail", width: 100, render: (value: number) => <Text type={value > 0 ? "danger" : undefined}>{value}</Text> },
    { title: "异常率(%)", dataIndex: "errorRate", width: 110 },
    { title: "TPS(RPS)", dataIndex: "tps", width: 120 },
    { title: "P95(ms)", dataIndex: "p95", width: 120 },
    { title: "P99(ms)", dataIndex: "p99", width: 120 },
    {
      title: "定位",
      width: 180,
      render: (_: unknown, row: LayeredResultRow) => {
        if (row.level !== "interface") return <Text type="secondary">-</Text>;
        return (
          <Space>
            <Button size="small" onClick={() => { setResultFocusLabel(row.label); focusTemplateFromResult(row.label); }}>接口</Button>
            <Button size="small" onClick={() => { setResultFocusLabel(row.label); focusScenarioStepFromResult(row.label); }}>步骤</Button>
          </Space>
        );
      }
    }
  ]), [resultFocusLabel, model]);

  return (
    <div className="page">
      <Card className="top-card" bordered={false}>
        <Space align="center" wrap>
          <Title level={3} style={{ margin: 0 }}>SDP 压测工具</Title>
          <Tag color="blue">{APP_VERSION_LABEL}</Tag>
          <Tag color="green">历史任务</Tag>
          <Tag color="purple">隧道链路测试</Tag>
        </Space>
        <Text type="secondary">目标 {"->"} 测试环境 {"->"} 配置接口 {"->"} 配置场景和参数 {"->"} 开始执行 {"->"} 结果展示 {"->"} 导出报告</Text>
      </Card>

      <Card className="steps-card" bordered={false}>
        <Steps current={{ environment: 0, interfaces: 1, scenario: 2, agents: 3, run: 4, result: 5, history: 6, report: 7 }[view]} items={[{ title: "测试环境" }, { title: "接口库" }, { title: "场景编排" }, { title: "Agent管理" }, { title: "执行计划" }, { title: "结果展示" }, { title: "历史任务" }, { title: "导出报告" }]} />
      </Card>

      <Layout className="tree-layout">
        <Sider width={220} className="tree-sider">
          <Menu
            mode="inline"
            selectedKeys={[view]}
            items={[
              { key: "environment", label: "测试环境" },
              { key: "interfaces", label: "接口库" },
              { key: "scenario", label: "场景编排" },
              { key: "agents", label: "Agent管理" },
              { key: "run", label: "执行计划" },
              { key: "result", label: "结果展示" },
              { key: "history", label: "历史任务" },
              { key: "report", label: "导出报告" }
            ]}
            onClick={(e) => setView(e.key as ViewKey)}
          />
        </Sider>

        <Content className="tree-content">
          {view === "environment" && (
            <Card bordered={false} title="测试环境">
              <Space direction="vertical" style={{ width: "100%" }} size={16}>
                <Alert
                  type="info"
                  showIcon
                  message="接口调试、场景调试、控制层压测、业务访问测试都会引用这里的环境信息。不同项目或不同服务地址时，先切换/修改测试环境，再执行调试或压测。"
                />
                <Card size="small" title="基础信息">
                  <Space wrap>
                    <Input addonBefore="环境名称" value={activeEnvironment.name} style={{ width: 280 }} onChange={(e) => patchEnvironment({ name: e.target.value })} />
                    <Select
                      style={{ width: 150 }}
                      value={activeEnvironment.controllerScheme}
                      options={[{ label: "HTTPS", value: "https" }, { label: "HTTP", value: "http" }]}
                      onChange={(v) => patchEnvironment({ controllerScheme: v })}
                    />
                    <Input addonBefore="控制层IP" value={activeEnvironment.controllerHost} style={{ width: 260 }} onChange={(e) => patchEnvironment({ controllerHost: e.target.value })} />
                    <InputNumber addonBefore="控制层端口" value={activeEnvironment.controllerPort} style={{ width: 190 }} onChange={(v) => patchEnvironment({ controllerPort: Number(v) || 0 })} />
                    <Input addonBefore="业务访问Base URL" value={activeEnvironment.businessBaseUrl} style={{ width: 360 }} onChange={(e) => patchEnvironment({ businessBaseUrl: e.target.value })} />
                  </Space>
                </Card>
                <Card size="small" title="账号与数据">
                  <Space wrap>
                    <Input addonBefore="CSV路径" value={activeEnvironment.csvPath} style={{ width: 420 }} onChange={(e) => patchEnvironment({ csvPath: e.target.value })} />
                    <Input addonBefore="默认用户名" value={activeEnvironment.defaultUsername} style={{ width: 240 }} onChange={(e) => patchEnvironment({ defaultUsername: e.target.value })} />
                    <Input.Password addonBefore="默认密码" value={activeEnvironment.defaultPassword} style={{ width: 300 }} onChange={(e) => patchEnvironment({ defaultPassword: e.target.value })} />
                    <Checkbox checked={activeEnvironment.tlsInsecure} onChange={(e) => patchEnvironment({ tlsInsecure: e.target.checked })}>跳过 TLS 校验</Checkbox>
                  </Space>
                </Card>
                <Card size="small" title="执行端">
                  <Space wrap>
                    <Switch checked={activeEnvironment.remoteEnabled} onChange={(v) => patchEnvironment({ remoteEnabled: v })} />
                    <Text>默认远程模式</Text>
                    <InputNumber addonBefore="日志拉取频率(s)" value={activeEnvironment.remotePullSec} style={{ width: 210 }} onChange={(v) => patchEnvironment({ remotePullSec: Number(v) || 5 })} />
                    <Input addonBefore="网关地址" value={activeEnvironment.gatewayHost} style={{ width: 260 }} onChange={(e) => patchEnvironment({ gatewayHost: e.target.value })} />
                    <InputNumber addonBefore="网关端口" value={activeEnvironment.gatewayPort} style={{ width: 180 }} onChange={(v) => patchEnvironment({ gatewayPort: Number(v) || 0 })} />
                  </Space>
                </Card>
                <Card size="small" title="默认变量">
                  <Input.TextArea
                    rows={8}
                    value={JSON.stringify(activeEnvironment.variables || {}, null, 2)}
                    onChange={(e) => {
                      try {
                        const parsed = JSON.parse(e.target.value || "{}");
                        patchEnvironment({ variables: parsed });
                      } catch {
                        patchEnvironment({ variables: activeEnvironment.variables });
                      }
                    }}
                  />
                  <Text type="secondary">这些变量用于接口调试说明和后续模板补全，例如 IP、ControllerPort、password、agentVersion、authType。</Text>
                </Card>
                <Space>
                  <Button type="primary" onClick={applyEnvironmentToExecution}>应用到执行配置</Button>
                  <Button onClick={() => setView("run")}>进入执行计划</Button>
                </Space>
              </Space>
            </Card>
          )}

          {view === "interfaces" && (
            <Card bordered={false}>
              <Alert
                style={{ marginBottom: 12 }}
                type="info"
                showIcon
                message={`当前调试环境：${activeEnvironment.name}，控制层 ${environmentController}，账号数据 ${activeEnvironment.csvPath || model.run.csvPath || "未配置"}`}
                description="接口编辑页的调试会优先使用当前测试环境、CSV账号和场景上游变量。不同项目或不同服务地址时，请先到“测试环境”中修改。"
              />
              <Space style={{ marginBottom: 12 }} wrap>
                <Button type="primary" onClick={importBuiltin}>导入内置模板</Button>
                <Button onClick={() => jmxInputRef.current?.click()}>从 JMX 导入</Button>
                <Button onClick={() => downloadText("interfaces.json", JSON.stringify(model.templates, null, 2), "application/json")}>导出接口库(JSON)</Button>
                <Button onClick={() => {
                  const input = document.createElement("input");
                  input.type = "file";
                  input.accept = ".json";
                  input.onchange = async (e) => {
                    const file = (e.target as HTMLInputElement).files?.[0];
                    if (!file) return;
                    try {
                      const text = await file.text();
                      const imported = JSON.parse(text);
                      if (Array.isArray(imported)) {
                        patchModel({ ...model, templates: [...model.templates, ...imported] });
                        message.success("接口库导入成功");
                      }
                    } catch (err) {
                      message.error("解析失败");
                    }
                  };
                  input.click();
                }}>导入接口库(JSON)</Button>
                <input ref={jmxInputRef} type="file" accept=".jmx,.xml" style={{ display: "none" }} onChange={(e) => readJmx(e.target.files?.[0])} />
              </Space>
              <Table 
                rowKey="id" 
                pagination={false} 
                dataSource={model.templates} 
                columns={[
                  { title: "名称", dataIndex: "name", width: 260 }, 
                  { title: "方法", dataIndex: "method", width: 80 }, 
                  { title: "路径", dataIndex: "path" }, 
                  { title: "提取变量", render: (_, row) => row.extractors.map((x) => x.key).join(", ") || "-" },
                  { 
                    title: "操作", 
                    width: 100, 
                    render: (_, row) => (
                      <Button size="small" onClick={() => { setEditingTemplate(row); setTemplateModalOpen(true); setDebugResult(null); }}>编辑</Button>
                    )
                  }
                ]} 
              />
            </Card>
          )}

          {view === "scenario" && (
            <Card bordered={false}>
              <Alert
                style={{ marginBottom: 12 }}
                type="info"
                showIcon
                message={`当前调试环境：${activeEnvironment.name}，控制层 ${environmentController}`}
                description="场景调试会按当前场景顺序执行上游接口，自动提取 preTicket、token 等变量，再执行当前步骤。调试账号来自测试环境配置的 CSV 或执行计划中已上传的 CSV。"
              />
              <Space style={{ marginBottom: 12 }} wrap>
                <Select style={{ width: 240 }} value={model.activeScenarioId} options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))} onChange={(v) => patchModel({ ...model, activeScenarioId: v })} />
                <Input style={{ width: 140 }} placeholder="新场景" value={newScenarioName} onChange={(e) => setNewScenarioName(e.target.value)} />
                <Button onClick={createScenario}>创建场景</Button>
                <Button onClick={() => downloadText(`${activeScenario?.name || "scenario"}.json`, JSON.stringify(activeScenario, null, 2), "application/json")}>导出场景</Button>
              </Space>
              <Space style={{ marginBottom: 12 }} wrap>
                <Select style={{ width: 460 }} placeholder="从接口库选择接口" value={newStepTemplateId || undefined} options={model.templates.map((t) => ({ label: `${t.name} ${t.method} ${t.path}`, value: t.id }))} onChange={setNewStepTemplateId} />
                <Button type="primary" onClick={addStepToScenario}>添加到当前场景</Button>
              </Space>
              <Card size="small" title="变量流视图" style={{ marginBottom: 12 }}>
                <Table
                  rowKey="key"
                  size="small"
                  pagination={false}
                  dataSource={variableFlowRows}
                  locale={{ emptyText: "当前场景暂无步骤" }}
                  columns={[
                    { title: "顺序", dataIndex: "order", width: 70 },
                    { title: "步骤", dataIndex: "alias", width: 180 },
                    { title: "接口", dataIndex: "template", width: 220 },
                    {
                      title: "消费变量",
                      render: (_, row: any) => row.consumes.length ? row.consumes.map((item: string) => <Tag key={item}>{item}</Tag>) : <Text type="secondary">无</Text>
                    },
                    {
                      title: "产出变量",
                      render: (_, row: any) => row.produces.length ? row.produces.map((item: string) => <Tag color="green" key={item}>{item}</Tag>) : <Text type="secondary">无</Text>
                    },
                    {
                      title: "绑定关系",
                      render: (_, row: any) => row.bindings.length ? row.bindings.map((item: { from: string; to: string }) => <Tag color="blue" key={`${item.from}-${item.to}`}>{`${item.to} <= ${item.from}`}</Tag>) : <Text type="secondary">无</Text>
                    },
                    {
                      title: "状态",
                      width: 180,
                      render: (_, row: any) => {
                        const color = row.analysis.status === "success" ? "green" : row.analysis.status === "error" ? "red" : "orange";
                        return <Tag color={color}>{row.analysis.label}</Tag>;
                      }
                    }
                  ]}
                />
              </Card>
              <Table
                rowKey="alias"
                pagination={false}
                dataSource={activeScenario?.steps || []}
                columns={[
                  { title: "接口别名", dataIndex: "alias" },
                  { title: "模板 ID", dataIndex: "templateId" },
                  { title: "依赖", render: (_, row: ScenarioStep) => row.dependsOn.join(", ") || "-" },
                  { title: "变量绑定", render: (_, row: ScenarioStep) => row.variableBindings.map((x) => `${x.to} <= ${x.from}`).join(" | ") || "-" },
                  {
                    title: "配置状态",
                    width: 160,
                    render: (_, row: ScenarioStep, index) => {
                      const analysis = getStepConfigAnalysis(row, index);
                      const color = analysis.status === "success" ? "green" : analysis.status === "error" ? "red" : "blue";
                      return <Tag color={color}>{analysis.label}</Tag>;
                    }
                  },
                  {
                    title: "顺序",
                    width: 260,
                    render: (_, step: ScenarioStep, index) => (
                      <Space>
                        <Button size="small" onClick={() => openStepConfig(index)}>配置</Button>
                        <Button size="small" loading={debugLoading} onClick={() => {
                          const tpl = model.templates.find(t => t.id === step.templateId);
                          if (tpl) {
                            debugTemplate(tpl, activeScenario, index);
                          }
                        }}>调试</Button>
                        <Button size="small" onClick={() => activeScenario && index > 0 && patchScenario({ ...activeScenario, steps: move(activeScenario.steps, index, index - 1) })}>上移</Button>
                        <Button size="small" onClick={() => activeScenario && index < (activeScenario.steps.length - 1) && patchScenario({ ...activeScenario, steps: move(activeScenario.steps, index, index + 1) })}>下移</Button>
                        <Button danger size="small" onClick={() => removeStep(index)}>删除</Button>
                      </Space>
                    )
                  }
                ]}
              />
            </Card>
          )}

          {view === "run" && (
            <Card bordered={false}>
              <Space direction="vertical" style={{ width: "100%" }} size={12}>
                <Card size="small" title="当前测试环境">
                  <Space direction="vertical" style={{ width: "100%" }} size={8}>
                    <Space wrap>
                      <Tag color="blue">{activeEnvironment.name}</Tag>
                      <Text>控制层: <Text strong>{environmentController}</Text></Text>
                      <Text>业务Base URL: <Text strong>{activeEnvironment.businessBaseUrl || "-"}</Text></Text>
                      <Text>CSV: <Text strong>{activeEnvironment.csvPath || model.run.csvPath || "-"}</Text></Text>
                      <Text>默认执行端: <Text strong>{activeEnvironment.remoteEnabled ? "远程 Agent" : "本地 Agent"}</Text></Text>
                    </Space>
                    <Space wrap>
                      <Switch checked={model.run.remoteEnabled} onChange={(v) => patchModel({ ...model, run: { ...model.run, remoteEnabled: v } })} />
                      <Text>本次执行远程模式</Text>
                      <InputNumber addonBefore="日志拉取频率(s)" value={model.run.remotePullSec} style={{ width: 210 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, remotePullSec: Number(v) || 5 } })} />
                      <Button size="small" onClick={() => setView("environment")}>修改测试环境</Button>
                      <Button size="small" onClick={applyEnvironmentToExecution}>应用环境到执行参数</Button>
                    </Space>
                  </Space>
                </Card>
                <Tabs
                  activeKey={runDomain}
                  onChange={(key) => setRunDomain(key as RunDomain)}
                  items={[
                    { key: "control", label: "控制层专项测试" },
                    { key: "business", label: "业务访问专项测试" },
                    { key: "tunnel", label: "隧道链路专项测试" },
                    { key: "composite", label: "综合业务场景" }
                  ]}
                />
                {model.run.remoteEnabled && (
                  <Card size="small" title="本次执行 Agent 选择与分压">
                    <Table
                      rowKey="id"
                      size="small"
                      pagination={false}
                      dataSource={agents}
                      columns={[
                        {
                          title: "选择",
                          width: 72,
                          render: (_, agent: Agent) => (
                            <Checkbox
                              checked={selectedVisibleAgentIds.includes(agent.id)}
                              onChange={(e) => {
                                const nextIds = e.target.checked
                                  ? Array.from(new Set([...selectedVisibleAgentIds, agent.id]))
                                  : selectedVisibleAgentIds.filter((id) => id !== agent.id);
                                const avg = nextIds.length ? Math.floor(100 / nextIds.length) : 0;
                                const nextWeights: Record<string, number> = {};
                                nextIds.forEach((id, index) => {
                                  nextWeights[id] = index === nextIds.length - 1 ? 100 - avg * (nextIds.length - 1) : avg;
                                });
                                patchModel({ ...model, run: { ...model.run, selectedAgentIds: nextIds, agentWeights: nextWeights } });
                              }}
                            />
                          )
                        },
                        { title: "名称", width: 180, render: (_, agent: Agent) => agent.label || agent.name || agent.id },
                        { title: "地址", dataIndex: "base_url" },
                        { title: "状态", width: 100, render: (_, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
                        {
                          title: "分压比例",
                          width: 160,
                          render: (_, agent: Agent) => (
                            <InputNumber
                              min={0}
                              max={100}
                              addonAfter="%"
                              disabled={!selectedVisibleAgentIds.includes(agent.id)}
                              value={clampPercent(agentWeights[agent.id] || 0)}
                              onChange={(v) => patchModel({ ...model, run: { ...model.run, agentWeights: { ...agentWeights, [agent.id]: clampPercent(Number(v) || 0) } } })}
                            />
                          )
                        }
                      ]}
                    />
                    <Text type={selectedWeightTotal === 100 ? "secondary" : "danger"}>
                      分压总和: {selectedWeightTotal}%{selectedWeightTotal < 100 ? `，剩余 ${100 - selectedWeightTotal}%` : selectedWeightTotal > 100 ? `，超出 ${selectedWeightTotal - 100}%` : ""}
                    </Text>
                  </Card>
                )}
                {runDomain === "composite" && (
                  <Card size="small" title="综合业务场景模型">
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <Alert
                        type="warning"
                        showIcon
                        message="综合业务场景用于模拟同一批虚拟用户的完整生命周期：登录认证、拉取授权应用、周期性刷新/心跳，并通过 WireGuard 隧道持续访问授权应用。"
                        description="综合执行会先按勾选场景完成控制层登录并生成用户上下文，再按配置启动业务访问；刷新、心跳和应用列表周期用于容量口径与报告解释，后续会继续细化为独立周期任务。"
                      />
                      <Space wrap>
                        <Switch checked={model.composite.enabled} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, enabled: v } })} />
                        <Text>启用综合业务场景</Text>
                        <Select
                          style={{ width: 220 }}
                          value={model.composite.profile}
                          options={[
                            { label: "登录风暴", value: "login_storm" },
                            { label: "在线稳态", value: "steady_online" },
                            { label: "混合生命周期", value: "mixed_lifecycle" }
                          ]}
                          onChange={(v) => patchModel({ ...model, composite: { ...model.composite, profile: v } })}
                        />
                        <InputNumber addonBefore="虚拟用户" value={model.composite.virtualUsers} style={{ width: 180 }} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, virtualUsers: Number(v) || 1 } })} />
                        <InputNumber addonBefore="加压时长(s)" value={model.composite.rampUpSec} style={{ width: 190 }} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, rampUpSec: Number(v) || 0 } })} />
                        <InputNumber addonBefore="持续时长(s)" value={model.composite.durationSec} style={{ width: 190 }} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, durationSec: Number(v) || 1 } })} />
                        <InputNumber addonBefore="每秒新用户" value={model.composite.newUsersPerSec} style={{ width: 190 }} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, newUsersPerSec: Number(v) || 0 } })} />
                      </Space>
                      <Space wrap>
                        <InputNumber addonBefore="Token刷新(s)" value={model.composite.tokenRefreshSec} style={{ width: 190 }} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, tokenRefreshSec: Number(v) || 0 } })} />
                        <InputNumber addonBefore="心跳周期(s)" value={model.composite.heartbeatSec} style={{ width: 190 }} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, heartbeatSec: Number(v) || 0 } })} />
                        <InputNumber addonBefore="应用列表刷新(s)" value={model.composite.appListRefreshSec} style={{ width: 210 }} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, appListRefreshSec: Number(v) || 0 } })} />
                        <InputNumber addonBefore="单用户业务RPS" value={model.composite.businessRpsPerUser} style={{ width: 210 }} step={0.1} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, businessRpsPerUser: Number(v) || 0 } })} />
                        <InputNumber addonBefore="重连比例" addonAfter="%" value={model.composite.reconnectPercent} style={{ width: 190 }} min={0} max={100} onChange={(v) => patchModel({ ...model, composite: { ...model.composite, reconnectPercent: Number(v) || 0 } })} />
                      </Space>
                      <Space wrap>
                        <Checkbox checked={model.composite.includeBusinessTraffic} onChange={(e) => patchModel({ ...model, composite: { ...model.composite, includeBusinessTraffic: e.target.checked } })}>包含业务访问流量</Checkbox>
                        <Checkbox checked={model.composite.includeTunnelMetrics} onChange={(e) => patchModel({ ...model, composite: { ...model.composite, includeTunnelMetrics: e.target.checked } })}>采集隧道吞吐指标</Checkbox>
                      </Space>
                      <Card size="small" title="控制层生命周期阶段">
                        <Table
                          rowKey="id"
                          size="small"
                          pagination={false}
                          dataSource={model.composite.controlLifecycle || []}
                          columns={[
                            {
                              title: "启用",
                              width: 70,
                              render: (_, phase, index) => (
                                <Checkbox
                                  checked={phase.enabled}
                                  onChange={(event) => {
                                    const next = [...(model.composite.controlLifecycle || [])];
                                    next[index] = { ...phase, enabled: event.target.checked };
                                    patchModel({ ...model, composite: { ...model.composite, controlLifecycle: next } });
                                  }}
                                />
                              )
                            },
                            {
                              title: "阶段",
                              render: (_, phase, index) => (
                                <Input
                                  value={phase.name}
                                  onChange={(event) => {
                                    const next = [...(model.composite.controlLifecycle || [])];
                                    next[index] = { ...phase, name: event.target.value };
                                    patchModel({ ...model, composite: { ...model.composite, controlLifecycle: next } });
                                  }}
                                />
                              )
                            },
                            {
                              title: "控制层场景",
                              width: 230,
                              render: (_, phase, index) => (
                                <Select
                                  value={phase.scenarioId}
                                  style={{ width: "100%" }}
                                  options={model.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))}
                                  onChange={(value) => {
                                    const next = [...(model.composite.controlLifecycle || [])];
                                    next[index] = { ...phase, scenarioId: value };
                                    patchModel({ ...model, composite: { ...model.composite, controlLifecycle: next } });
                                  }}
                                />
                              )
                            },
                            {
                              title: "时长(s)",
                              width: 120,
                              render: (_, phase, index) => (
                                <InputNumber
                                  min={1}
                                  value={phase.durationSec}
                                  style={{ width: "100%" }}
                                  onChange={(value) => {
                                    const next = [...(model.composite.controlLifecycle || [])];
                                    next[index] = { ...phase, durationSec: Number(value) || 1 };
                                    patchModel({ ...model, composite: { ...model.composite, controlLifecycle: next } });
                                  }}
                                />
                              )
                            },
                            {
                              title: "并发比例",
                              width: 130,
                              render: (_, phase, index) => (
                                <InputNumber
                                  min={1}
                                  max={100}
                                  addonAfter="%"
                                  value={phase.concurrencyPercent}
                                  style={{ width: "100%" }}
                                  onChange={(value) => {
                                    const next = [...(model.composite.controlLifecycle || [])];
                                    next[index] = { ...phase, concurrencyPercent: Number(value) || 1 };
                                    patchModel({ ...model, composite: { ...model.composite, controlLifecycle: next } });
                                  }}
                                />
                              )
                            },
                            {
                              title: "限速RPS",
                              width: 120,
                              render: (_, phase, index) => (
                                <InputNumber
                                  min={0}
                                  value={phase.accessPolicyRps}
                                  style={{ width: "100%" }}
                                  onChange={(value) => {
                                    const next = [...(model.composite.controlLifecycle || [])];
                                    next[index] = { ...phase, accessPolicyRps: Number(value) || 0 };
                                    patchModel({ ...model, composite: { ...model.composite, controlLifecycle: next } });
                                  }}
                                />
                              )
                            }
                          ]}
                          scroll={{ x: 900 }}
                        />
                        <Text type="secondary">这些阶段会写入控制层 scenario_content 的 phases，用于模拟登录、刷新、应用列表轮询等在线生命周期行为。</Text>
                      </Card>
                      <Input.TextArea
                        rows={3}
                        value={model.composite.notes}
                        onChange={(e) => patchModel({ ...model, composite: { ...model.composite, notes: e.target.value } })}
                      />
                      <Alert
                        type={compositePhase === "failed" ? "error" : compositeRunning ? "warning" : compositePhase === "done" ? "success" : "info"}
                        showIcon
                        message={
                          <Space wrap>
                            <Text strong>综合场景状态: {compositePhase}</Text>
                            <Text>控制层: {runPhase}</Text>
                            <Text>业务访问: {businessPhase}</Text>
                            <Text>日志拉取频率: {Math.max(1, model.run.remotePullSec)}s</Text>
                          </Space>
                        }
                      />
                      <Space>
                        <Button type="primary" onClick={startCompositeScenario} loading={compositePhase === "starting"} disabled={compositeRunning || running || businessRunning || tunnelRunning}>
                          开始综合业务场景
                        </Button>
                        <Button danger onClick={stopCompositeScenario} loading={compositePhase === "stopping"} disabled={!compositeRunning}>
                          停止综合业务场景
                        </Button>
                        <Button onClick={() => { setView("result"); setResultSubView(model.composite.includeBusinessTraffic ? "business" : "control"); }}>
                          查看综合结果
                        </Button>
                      </Space>
                      <Input.TextArea rows={6} value={compositeLog.join("\n")} readOnly />
                    </Space>
                  </Card>
                )}
                {runDomain === "composite" && (
                  <Card size="small" title="WireGuard 客户端模拟">
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <Alert
                        type="info"
                        showIcon
                        message="WireGuard 客户端模拟按阶段接入：当前可验证已有隧道和源 IP 绑定流量，多 Namespace 自动建客户端属于后续需要真实网关配置配合的增强模式。"
                        description="如果 Agent 列表中的“多WG验证”为可验证，说明该 Linux 节点具备 ip netns 和 wg 工具链，可以进入 namespace_validation/managed_namespace 阶段。"
                      />
                      <Space wrap>
                        <Switch checked={model.wireguardClientSim.enabled} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, enabled: v } })} />
                        <Text>启用 WireGuard 客户端模拟配置</Text>
                        <Select
                          style={{ width: 240 }}
                          value={model.wireguardClientSim.mode}
                          options={[
                            { label: "已有隧道", value: "existing_tunnel" },
                            { label: "源IP池绑定", value: "bind_ip_pool" },
                            { label: "Namespace能力验证", value: "namespace_validation" },
                            { label: "托管Namespace客户端", value: "managed_namespace" }
                          ]}
                          onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, mode: v } })}
                        />
                        <InputNumber addonBefore="客户端数" value={model.wireguardClientSim.clientCount} style={{ width: 180 }} min={1} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, clientCount: Number(v) || 1 } })} />
                        <Input addonBefore="Namespace前缀" value={model.wireguardClientSim.namespacePrefix} style={{ width: 260 }} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, namespacePrefix: e.target.value } })} />
                        <Input addonBefore="WG接口前缀" value={model.wireguardClientSim.wireguardInterfacePrefix} style={{ width: 240 }} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, wireguardInterfacePrefix: e.target.value } })} />
                      </Space>
                      <Space wrap>
                        <Input addonBefore="源IP池" placeholder="例如 10.20.0.11-10.20.0.50 或逐行维护" value={model.wireguardClientSim.sourceIpPool} style={{ width: 480 }} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, sourceIpPool: e.target.value } })} />
                        <Input addonBefore="业务探测URL" value={model.wireguardClientSim.businessProbeUrl} style={{ width: 420 }} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessProbeUrl: e.target.value } })} />
                        <Select
                          style={{ width: 180 }}
                          value={model.wireguardClientSim.cleanupPolicy}
                          options={[
                            { label: "总是清理", value: "always" },
                            { label: "成功后清理", value: "on_success" },
                            { label: "手动清理", value: "manual" }
                          ]}
                          onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, cleanupPolicy: v } })}
                        />
                      </Space>
                      <Input.TextArea
                        rows={3}
                        value={model.wireguardClientSim.notes}
                        onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, notes: e.target.value } })}
                      />
                      <Alert
                        type={model.wireguardClientSim.mode === "managed_namespace" ? "warning" : "success"}
                        showIcon
                        message={model.wireguardClientSim.mode === "managed_namespace" ? "托管 Namespace 客户端模式需要网关侧 WireGuard Peer/地址池/路由策略配合，本版本先固化配置与能力探测。" : "当前模式可用于已有隧道或源 IP 绑定验证，可结合业务访问专项测试观察流量与容量。"}
                      />
                    </Space>
                  </Card>
                )}
                {(runDomain === "control" || runDomain === "composite") && (
                  <Card size="small" title={runDomain === "composite" ? "控制层生命周期配置" : "控制层专项测试"}>
                <Space wrap style={{ width: "100%" }}>
                  <Input addonBefore="服务IP" value={model.run.host} style={{ width: 260 }} onChange={(e) => patchModel({ ...model, run: { ...model.run, host: e.target.value } })} />
                  <InputNumber addonBefore="端口" value={model.run.port} style={{ width: 160 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, port: Number(v) || 0 } })} />
                  <InputNumber addonBefore="并发" value={model.run.concurrency} style={{ width: 180 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, concurrency: Number(v) || 1 } })} />
                  <InputNumber addonBefore="时长(s)" value={model.run.durationSec} style={{ width: 180 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, durationSec: Number(v) || 1 } })} />
                  <InputNumber addonBefore="超时(s)" value={model.run.timeoutSec} style={{ width: 180 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, timeoutSec: Number(v) || 1 } })} />
                </Space>
                <Space wrap style={{ width: "100%" }}>
                  <Input addonBefore="CSV路径" value={model.run.csvPath} style={{ width: 500 }} onChange={(e) => patchModel({ ...model, run: { ...model.run, csvPath: e.target.value } })} />
                  <Button onClick={() => csvInputRef.current?.click()}>上传CSV用于执行</Button>
                  <input ref={csvInputRef} type="file" accept=".csv,text/csv" style={{ display: "none" }} onChange={(e) => readCsvForRemote(e.target.files?.[0])} />
                  <Text type="secondary">{csvName ? `已加载 ${csvName}` : "未上传CSV"}</Text>
                </Space>
                <Space wrap style={{ width: "100%" }}>
                  <Select style={{ width: 200 }} value={model.run.mode} options={[{ label: "连接复用", value: "reuse_connection" }, { label: "新建连接", value: "new_connection" }]} onChange={(v) => patchModel({ ...model, run: { ...model.run, mode: v } })} />
                  <InputNumber addonBefore="AccessPolicy RPS" value={model.run.accessPolicyRps} style={{ width: 220 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, accessPolicyRps: Number(v) || 0 } })} />
                  <Space>
                    <Text>客户端公钥策略</Text>
                    <Select
                      style={{ width: 220 }}
                      value={model.run.wireGuardKeyStrategy || "static"}
                      options={[
                        { label: "固定客户端公钥", value: "static" },
                        { label: "按用户/devId生成", value: "per_user" },
                        { label: "按并发worker生成", value: "per_worker" }
                      ]}
                      onChange={(v) => patchModel({ ...model, run: { ...model.run, wireGuardKeyStrategy: v as WireGuardKeyStrategy } })}
                    />
                  </Space>
                  <Input
                    addonBefore="服务端Peer公钥"
                    value={model.run.wireGuardPeerPublicKey ?? DEFAULT_WIREGUARD_PEER_PUBLIC_KEY}
                    placeholder={DEFAULT_WIREGUARD_PEER_PUBLIC_KEY}
                    style={{ width: 520 }}
                    onChange={(e) => patchModel({ ...model, run: { ...model.run, wireGuardPeerPublicKey: e.target.value } })}
                  />
                  <Input
                    addonBefore="WG Endpoint"
                    value={model.run.wireGuardEndpoint || ""}
                    placeholder="不填默认使用 控制器IP:60002"
                    title="不填时使用当前控制器 IP + 60002；如果实际隧道接入地址不同，可手动填写 ip:port。"
                    style={{ width: 320 }}
                    onChange={(e) => patchModel({ ...model, run: { ...model.run, wireGuardEndpoint: e.target.value } })}
                  />
                </Space>
                <Space wrap style={{ width: "100%" }}>
                  <InputNumber addonBefore="Precheck目标" value={model.run.precheckTarget} style={{ width: 220 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, precheckTarget: Number(v) || 0 } })} />
                  <InputNumber addonBefore="Precheck并发" value={model.run.precheckConcurrency} style={{ width: 220 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, precheckConcurrency: Number(v) || 0 } })} />
                  <Checkbox checked={model.run.insecure} onChange={(e) => patchModel({ ...model, run: { ...model.run, insecure: e.target.checked } })}>跳过 TLS 校验</Checkbox>
                  <Checkbox checked={model.run.precheckEnabled} onChange={(e) => patchModel({ ...model, run: { ...model.run, precheckEnabled: e.target.checked } })}>启用 Precheck</Checkbox>
                </Space>
                <Table
                  rowKey="id"
                  size="small"
                  pagination={false}
                  dataSource={runRows}
                  columns={[
                    { title: "启用", width: 80, render: (_, s: ScenarioModel) => <Checkbox checked={!!runEnabled[s.id]} onChange={(e) => setRunEnabled({ ...runEnabled, [s.id]: e.target.checked })} /> },
                    { title: "场景", dataIndex: "name" },
                    {
                      title: "顺序",
                      width: 140,
                      render: (_, s: ScenarioModel) => {
                        const idx = runOrder.indexOf(s.id);
                        return (
                          <Space>
                            <Button size="small" onClick={() => idx > 0 && setRunOrder((prev) => move(prev, idx, idx - 1))}>上移</Button>
                            <Button size="small" onClick={() => idx < runOrder.length - 1 && setRunOrder((prev) => move(prev, idx, idx + 1))}>下移</Button>
                          </Space>
                        );
                      }
                    }
                  ]}
                />
                  </Card>
                )}
                {(runDomain === "business" || runDomain === "composite") && (
                <Card
                  id="business-test-card"
                  size="small"
                  title="业务层访问测试"
                  extra={
                    <Switch
                      checked={model.business.enabled}
                      onChange={(v) => patchModel({ ...model, business: { ...model.business, enabled: v } })}
                    />
                  }
                >
                  {model.business.enabled ? (
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <Alert type="info" showIcon message="业务层访问测试基于控制层成功登录后生成的 user_contexts.jsonl，通过已有 WireGuard 隧道路由访问真实业务地址，可观察业务吞吐、业务连接数和可选 WireGuard 网卡流量。" />
                      <Space wrap>
                        <InputNumber addonBefore="业务并发" value={model.business.concurrency} style={{ width: 180 }} onChange={(v) => patchModel({ ...model, business: { ...model.business, concurrency: Number(v) || 1 } })} />
                        <InputNumber addonBefore="业务时长(s)" value={model.business.durationSec} style={{ width: 190 }} onChange={(v) => patchModel({ ...model, business: { ...model.business, durationSec: Number(v) || 1 } })} />
                        <InputNumber addonBefore="业务RPS" value={model.business.rps} style={{ width: 170 }} onChange={(v) => patchModel({ ...model, business: { ...model.business, rps: Number(v) || 0 } })} />
                        <InputNumber addonBefore="超时(s)" value={model.business.timeoutSec} style={{ width: 170 }} onChange={(v) => patchModel({ ...model, business: { ...model.business, timeoutSec: Number(v) || 1 } })} />
                        <Input addonBefore="WG接口" value={model.business.wireguardInterface} style={{ width: 190 }} placeholder="wg0" onChange={(e) => patchModel({ ...model, business: { ...model.business, wireguardInterface: e.target.value } })} />
                      </Space>
                      <Space wrap>
                        <Input addonBefore="上下文路径" value={model.business.contextPath} style={{ width: 520 }} onChange={(e) => patchModel({ ...model, business: { ...model.business, contextPath: e.target.value } })} />
                        <Button onClick={() => businessContextInputRef.current?.click()}>上传上下文文件</Button>
                        <input ref={businessContextInputRef} type="file" accept=".jsonl,.txt,application/json" style={{ display: "none" }} onChange={(e) => readBusinessContext(e.target.files?.[0])} />
                        <Button onClick={() => patchModel({ ...model, business: { ...model.business, contextContent: "", contextPath: latestControlContextPath() } })}>使用最近控制层上下文</Button>
                        <Button loading={businessContextGenerating} onClick={generateBusinessContextOnce}>生成一次控制层上下文</Button>
                        <Text type="secondary">{model.business.contextContent ? `已加载上下文内容，长度 ${model.business.contextContent.length} 字符` : "留空时优先使用最近一次控制层任务输出目录下的 user_contexts.jsonl。"}</Text>
                      </Space>
                      <Space wrap>
                        <Checkbox checked={model.business.insecureTLS} onChange={(e) => patchModel({ ...model, business: { ...model.business, insecureTLS: e.target.checked } })}>跳过业务 TLS 校验</Checkbox>
                        <Checkbox checked={model.business.keepAlive} onChange={(e) => patchModel({ ...model, business: { ...model.business, keepAlive: e.target.checked } })}>复用业务连接</Checkbox>
                        <Checkbox checked={Boolean(model.business.autoStartAfterControl)} onChange={(e) => patchModel({ ...model, business: { ...model.business, autoStartAfterControl: e.target.checked, enabled: e.target.checked ? true : model.business.enabled } })}>控制层完成后自动执行业务层</Checkbox>
                        <InputNumber addonBefore="失败样本" value={model.business.failureSampleLimit} style={{ width: 190 }} onChange={(v) => patchModel({ ...model, business: { ...model.business, failureSampleLimit: Number(v) || 50 } })} />
                      </Space>
                      <Card size="small" title="业务场景执行选择">
                        <Table
                          rowKey="id"
                          size="small"
                          pagination={false}
                          dataSource={orderedBusinessScenarios}
                          locale={{ emptyText: "暂无业务场景，请先在业务场景编排中创建。" }}
                          columns={[
                            {
                              title: "启用",
                              width: 80,
                              render: (_, scenario) => (
                                <Checkbox
                                  checked={businessSelectedScenarioIds.includes(scenario.id)}
                                  onChange={(e) => {
                                    const next = e.target.checked
                                      ? Array.from(new Set([...businessSelectedScenarioIds, scenario.id]))
                                      : businessSelectedScenarioIds.filter((id) => id !== scenario.id);
                                    patchBusinessRunScenarioSelection(next);
                                  }}
                                />
                              )
                            },
                            { title: "场景", dataIndex: "name", width: 220 },
                            { title: "模式", dataIndex: "mode", width: 130, render: (v: string) => v === "weighted_random" ? "权重随机" : "顺序执行" },
                            {
                              title: "权重",
                              width: 120,
                              render: (_, scenario) => (
                                <InputNumber
                                  min={1}
                                  value={scenario.weight}
                                  disabled={!businessSelectedScenarioIds.includes(scenario.id)}
                                  onChange={(v) => patchBusinessScenario(scenario.id, { weight: Number(v) || 1 })}
                                />
                              )
                            },
                            {
                              title: "接口链路",
                              render: (_, scenario) => (
                                <Text type="secondary">
                                  {(scenario.steps || []).map((step) => model.business.interfaces.find((item) => item.id === step.interface_id)?.name || step.interface_id).join(" -> ") || "-"}
                                </Text>
                              )
                            },
                            {
                              title: "顺序",
                              width: 150,
                              render: (_, scenario) => {
                                const idx = orderedBusinessScenarios.findIndex((item) => item.id === scenario.id);
                                return (
                                  <Space>
                                    <Button size="small" disabled={idx <= 0} onClick={() => patchBusinessRunScenarioSelection(businessSelectedScenarioIds, move(orderedBusinessScenarios.map((item) => item.id), idx, idx - 1))}>上移</Button>
                                    <Button size="small" disabled={idx >= orderedBusinessScenarios.length - 1} onClick={() => patchBusinessRunScenarioSelection(businessSelectedScenarioIds, move(orderedBusinessScenarios.map((item) => item.id), idx, idx + 1))}>下移</Button>
                                  </Space>
                                );
                              }
                            }
                          ]}
                          scroll={{ x: 980 }}
                        />
                        <Text type={selectedBusinessScenarios.length ? "secondary" : "danger"}>
                          本次将执行业务场景: {selectedBusinessScenarios.map((item) => item.name).join(" -> ") || "未选择"}
                        </Text>
                      </Card>
                      <Card size="small" title="业务接口库" extra={<Button size="small" type="primary" onClick={addBusinessInterface}>新增业务接口</Button>}>
                        <Table
                          rowKey="id"
                          size="small"
                          pagination={false}
                          dataSource={model.business.interfaces}
                          columns={[
                            { title: "接口ID", dataIndex: "id", width: 170 },
                            {
                              title: "名称",
                              width: 190,
                              render: (_, row: BusinessInterface) => <Input value={row.name} onChange={(e) => patchBusinessInterface(row.id, { name: e.target.value })} />
                            },
                            {
                              title: "类型",
                              width: 120,
                              render: (_, row: BusinessInterface) => (
                                <Select
                                  value={row.kind}
                                  style={{ width: 105 }}
                                  options={[{ label: "HTTP", value: "http" }, { label: "下载", value: "download" }, { label: "上传", value: "upload" }]}
                                  onChange={(v) => patchBusinessInterface(row.id, { kind: v })}
                                />
                              )
                            },
                            {
                              title: "方法",
                              width: 110,
                              render: (_, row: BusinessInterface) => (
                                <Select
                                  value={row.method}
                                  style={{ width: 95 }}
                                  options={["GET", "POST", "PUT", "DELETE"].map((item) => ({ label: item, value: item }))}
                                  onChange={(v) => patchBusinessInterface(row.id, { method: v })}
                                />
                              )
                            },
                            {
                              title: "业务URL",
                              render: (_, row: BusinessInterface) => <Input value={row.url} placeholder="https://10.0.0.10/api" onChange={(e) => patchBusinessInterface(row.id, { url: e.target.value })} />
                            },
                            {
                              title: "校验HTTP",
                              width: 140,
                              render: (_, row: BusinessInterface) => (
                                <Input
                                  value={(row.validation?.status_codes || [200]).join(",")}
                                  onChange={(e) => patchBusinessInterface(row.id, { validation: { ...(row.validation || {}), status_codes: e.target.value.split(",").map((item) => Number(item.trim())).filter(Boolean) } })}
                                />
                              )
                            },
                            {
                              title: "操作",
                              width: 210,
                              render: (_, row: BusinessInterface) => (
                                <Space>
                                  <Button size="small" onClick={() => openBusinessInterfaceEditor(row)}>详情</Button>
                                  <Button size="small" loading={businessDebugLoading} onClick={() => debugBusinessInterface(row)}>调试</Button>
                                  <Button danger size="small" onClick={() => removeBusinessInterface(row.id)}>删除</Button>
                                </Space>
                              )
                            }
                          ]}
                          scroll={{ x: 1050 }}
                        />
                      </Card>
                      <Card size="small" title="业务变量流">
                        <Table
                          rowKey="key"
                          size="small"
                          pagination={false}
                          dataSource={businessVariableFlowRows}
                          locale={{ emptyText: "暂无业务变量流。请先在业务场景中添加接口，并在接口模板中使用 ${变量名} 或配置响应提取变量。" }}
                          columns={[
                            { title: "场景", dataIndex: "scenario", width: 180 },
                            { title: "顺序", dataIndex: "order", width: 80 },
                            { title: "接口", dataIndex: "interfaceName", width: 240 },
                            {
                              title: "消费变量",
                              render: (_, row) => row.consumes.length ? row.consumes.map((name: string) => <Tag key={name} color="orange">{name}</Tag>) : <Text type="secondary">无</Text>
                            },
                            {
                              title: "产出变量",
                              render: (_, row) => row.produces.length ? row.produces.map((name: string) => <Tag key={name} color="green">{name}</Tag>) : <Text type="secondary">无</Text>
                            }
                          ]}
                        />
                      </Card>
                      <Card size="small" title="业务场景编排" extra={<Button size="small" type="primary" onClick={addBusinessScenario}>新增业务场景</Button>}>
                        <Table
                          rowKey="id"
                          size="small"
                          pagination={false}
                          dataSource={model.business.scenarios}
                          columns={[
                            { title: "场景ID", dataIndex: "id", width: 190 },
                            {
                              title: "名称",
                              width: 200,
                              render: (_, row) => <Input value={row.name} onChange={(e) => patchBusinessScenario(row.id, { name: e.target.value })} />
                            },
                            {
                              title: "模式",
                              width: 150,
                              render: (_, row) => (
                                <Select
                                  value={row.mode}
                                  style={{ width: 135 }}
                                  options={[{ label: "顺序执行", value: "sequence" }, { label: "权重随机", value: "weighted_random" }]}
                                  onChange={(v) => patchBusinessScenario(row.id, { mode: v })}
                                />
                              )
                            },
                            {
                              title: "权重",
                              width: 120,
                              render: (_, row) => <InputNumber min={1} value={row.weight} onChange={(v) => patchBusinessScenario(row.id, { weight: Number(v) || 1 })} />
                            },
                            {
                              title: "接口顺序",
                              render: (_, row) => (
                                <Select
                                  mode="multiple"
                                  style={{ width: "100%" }}
                                  value={(row.steps || []).map((step) => step.interface_id)}
                                  options={model.business.interfaces.map((item) => ({ label: `${item.name} (${item.id})`, value: item.id }))}
                                  onChange={(ids) => patchBusinessScenario(row.id, { steps: ids.map((id) => ({ interface_id: id, enabled: true })) })}
                                />
                              )
                            },
                            {
                              title: "操作",
                              width: 90,
                              render: (_, row) => <Button danger size="small" onClick={() => removeBusinessScenario(row.id)}>删除</Button>
                            }
                          ]}
                          scroll={{ x: 1050 }}
                        />
                      </Card>
                      <Card
                        size="small"
                        title="高级 JSON 编辑"
                        extra={
                          <Space>
                            <Button size="small" onClick={() => setBusinessJsonDraft(createBusinessScenarioContent())}>刷新JSON</Button>
                            <Button size="small" type="primary" onClick={applyBusinessJsonDraft}>应用JSON</Button>
                          </Space>
                        }
                      >
                        <Input.TextArea
                          rows={8}
                          value={businessJsonDraft || createBusinessScenarioContent()}
                          onChange={(e) => setBusinessJsonDraft(e.target.value)}
                        />
                      </Card>
                      <Alert
                        type={businessPhase === "failed" ? "error" : businessRunning ? "warning" : "success"}
                        showIcon
                        message={
                          <Space wrap>
                            <Text strong>状态: {businessPhase}</Text>
                            <Text>业务任务ID: {businessJobId || "-"}</Text>
                            <Text>执行模式: {model.run.remoteEnabled ? "远程 Agent" : "本地 Agent"}</Text>
                            <Text>日志拉取频率: {Math.max(1, model.run.remotePullSec)}s</Text>
                          </Space>
                        }
                      />
                      <Space>
                        <Button type="primary" onClick={startBusinessTest} loading={businessPhase === "starting"} disabled={businessRunning}>开始业务层压测</Button>
                        <Button danger onClick={stopBusinessTest} loading={businessPhase === "stopping"} disabled={!businessRunning || businessPhase === "stopping"}>停止业务层压测</Button>
                        <Button onClick={() => { setView("result"); setResultSubView("business"); }}>查看业务层结果</Button>
                      </Space>
                      <Input.TextArea rows={6} value={businessLog.join("\n")} readOnly />
                    </Space>
                  ) : (
                    <Text type="secondary">关闭。开启后可基于控制层登录上下文独立启动业务层访问测试。</Text>
                  )}
                </Card>
                )}
                {(runDomain === "tunnel" || runDomain === "composite") && (
                <Card
                  id="tunnel-test-card"
                  size="small"
                  title="隧道链路测试"
                  extra={
                    <Switch
                      checked={model.tunnel.enabled}
                      onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, enabled: v } })}
                    />
                  }
                >
                  {model.tunnel.enabled ? (
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <Alert type="info" showIcon message="隧道链路测试通过本地或远程 Agent 调用 iperf3，适合观察 WireGuard 隧道吞吐、丢包率、jitter 和长时间稳定性。" />
                      <Space wrap>
                        <Checkbox
                          checked={Boolean(model.tunnel.autoServerEnabled)}
                          onChange={(e) => patchModel({ ...model, tunnel: { ...model.tunnel, autoServerEnabled: e.target.checked } })}
                        >
                          自动启动 iperf3 Server
                        </Checkbox>
                        {model.tunnel.autoServerEnabled && (
                          <Select
                            style={{ width: 320 }}
                            placeholder={model.run.remoteEnabled ? "选择 Server Agent" : "本地执行端"}
                            value={model.run.remoteEnabled ? (model.tunnel.serverAgentId || undefined) : "local"}
                            disabled={!model.run.remoteEnabled}
                            options={
                              model.run.remoteEnabled
                                ? selectedAgents.map((agent) => ({
                                    label: `${agent.label || agent.name || agent.id} (${agent.host || safeUrlHostname(agent.base_url) || agent.base_url})`,
                                    value: agent.id
                                  }))
                                : [{ label: "本地执行端 (127.0.0.1)", value: "local" }]
                            }
                            onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, serverAgentId: v } })}
                          />
                        )}
                        {model.tunnel.autoServerEnabled && model.run.remoteEnabled && !selectedAgents.length && (
                          <Text type="danger">请先在远程 Agent 列表中勾选至少一个节点</Text>
                        )}
                      </Space>
                      <Space wrap>
                        <Select
                          style={{ width: 140 }}
                          value={model.tunnel.protocol}
                          options={[{ label: "UDP", value: "udp" }, { label: "TCP", value: "tcp" }]}
                          onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, protocol: v } })}
                        />
                        <Input
                          addonBefore="iperf3 Server"
                          placeholder="192.168.91.202"
                          value={model.tunnel.server}
                          style={{ width: 320 }}
                          disabled={Boolean(model.tunnel.autoServerEnabled)}
                          onChange={(e) => patchModel({ ...model, tunnel: { ...model.tunnel, server: e.target.value } })}
                        />
                        <InputNumber addonBefore="端口" value={model.tunnel.port} style={{ width: 170 }} onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, port: Number(v) || 5201 } })} />
                        <InputNumber addonBefore="时长(s)" value={model.tunnel.durationSec} style={{ width: 180 }} onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, durationSec: Number(v) || 60 } })} />
                        <InputNumber addonBefore="并行流" value={model.tunnel.parallel} style={{ width: 170 }} onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, parallel: Number(v) || 1 } })} />
                        {model.tunnel.protocol === "udp" && (
                          <Input
                            addonBefore="带宽"
                            value={model.tunnel.bandwidth}
                            style={{ width: 180 }}
                            placeholder="100M"
                            onChange={(e) => patchModel({ ...model, tunnel: { ...model.tunnel, bandwidth: e.target.value } })}
                          />
                        )}
                        <Checkbox checked={model.tunnel.reverse} onChange={(e) => patchModel({ ...model, tunnel: { ...model.tunnel, reverse: e.target.checked } })}>反向模式</Checkbox>
                      </Space>
                      <Alert
                        type={tunnelPhase === "failed" ? "error" : tunnelRunning ? "warning" : "success"}
                        showIcon
                        message={
                          <Space wrap>
                            <Text strong>状态: {tunnelPhase}</Text>
                            <Text>执行模式: {model.run.remoteEnabled ? "远程 Agent" : "本地 Agent"}</Text>
                            <Text>日志拉取频率: {Math.max(1, model.run.remotePullSec)}s</Text>
                          </Space>
                        }
                      />
                      <Space>
                        <Button type="primary" onClick={startTunnelTest} loading={tunnelPhase === "starting"} disabled={tunnelRunning}>开始隧道测试</Button>
                        <Button danger onClick={stopTunnelTest} loading={tunnelPhase === "stopping"} disabled={!tunnelRunning || tunnelPhase === "stopping"}>停止隧道测试</Button>
                        <Button onClick={() => setView("result")}>查看隧道结果</Button>
                      </Space>
                      <Input.TextArea rows={5} value={tunnelLog.join("\n")} readOnly />
                    </Space>
                  ) : (
                    <Text type="secondary">关闭。开启后可单独启动 iperf3 隧道链路测试，不依赖下方控制层压测按钮。</Text>
                  )}
                </Card>
                )}
                {(runDomain === "control" || runDomain === "composite") && (
                  <Card size="small" title={runDomain === "composite" ? "控制层执行与日志" : "控制层执行"}>
                <Alert type="info" showIcon message="开始压测会真实调用执行端 API。当前 Job 状态会持续回写到日志和结果展示。" />
                <Alert
                  type={runPhase === "failed" ? "error" : running ? "warning" : "success"}
                  showIcon
                  message={
                    <Space wrap>
                      <Text strong>状态: {runPhase}</Text>
                      <Text>任务ID: {remoteJobId || "-"}</Text>
                      <Text>耗时: {elapsedSec}s</Text>
                      <Text>结果来源: {resultSource || "-"}</Text>
                    </Space>
                  }
                />
                <Space>
                  <Button type="primary" onClick={startRunMature} loading={runPhase === "starting"} disabled={running}>开始压测</Button>
                  <Button danger onClick={stopRunMature} loading={runPhase === "stopping"} disabled={!running || runPhase === "stopping"}>停止压测</Button>
                  <Button onClick={exportProject}>导出完整项目</Button>
                  <Button onClick={() => projectInputRef.current?.click()}>导入项目文件</Button>
                  <input ref={projectInputRef} type="file" accept=".json" style={{ display: "none" }} onChange={(e) => importProject(e.target.files?.[0])} />
                  <Button onClick={() => navigator.clipboard.writeText(cmdLine)}>复制命令</Button>
                </Space>
                <Text type="secondary">任务ID: {remoteJobId || "-"}</Text>
                <Text type="secondary">执行状态: {remoteStatus || "-"}</Text>
                {running && (
                  <Alert
                    type="warning"
                    message={
                      <Space>
                        <Text strong>压测执行中</Text>
                        <Text>已耗时: {elapsedSec}s</Text>
                        {targetDuration > 0 && <Text>预计剩余: {Math.max(0, targetDuration - elapsedSec)}s</Text>}
                      </Space>
                    }
                  />
                )}
                <Input.TextArea rows={2} value={cmdLine} readOnly />
                <Input.TextArea rows={10} value={execLog.join("\n")} readOnly />
                  </Card>
                )}
              </Space>
            </Card>
          )}

          {view === "agents" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }} wrap>
                <Input addonBefore="Agent地址" placeholder="http://192.168.91.201:18080" value={agentBaseUrl} style={{ width: 360 }} onChange={(e) => setAgentBaseUrl(e.target.value)} />
                <Input addonBefore="名称" placeholder="可选" value={agentName} style={{ width: 220 }} onChange={(e) => setAgentName(e.target.value)} />
                <Input.Password addonBefore="Token" placeholder="可选；与安全安装命令保持一致" value={agentToken} style={{ width: 320 }} onChange={(e) => setAgentToken(e.target.value)} />
                <Button type="primary" onClick={saveManualAgent}>保存并探测</Button>
                <Button onClick={showInstallCommand}>Agent手册</Button>
                <Button onClick={copyInstallCommand}>复制安装/更新命令</Button>
                <Button onClick={fetchAgents}>刷新 Agent</Button>
                <Button loading={runtimeCheckLoading} onClick={runRuntimeCheck}>环境自检</Button>
              </Space>
                  <Table
                    rowKey="id"
                    dataSource={agents}
                    columns={[
                      { title: "ID", dataIndex: "id" },
                      { title: "名称", render: (_, agent: Agent) => agent.label || agent.name || agent.id },
                      { title: "地址", dataIndex: "base_url" },
                      { title: "访问控制", width: 110, render: (_, agent: Agent) => agent.auth_token ? <Tag color="blue">Token</Tag> : <Tag>无</Tag> },
                      {
                        title: "版本",
                        dataIndex: "version",
                        width: 150,
                        render: (value?: string) => isExpectedAgentVersion(value)
                          ? <Tag color="green">{value}</Tag>
                          : <Tag color="orange">{value || "旧版/未知"} 需升级</Tag>
                      },
                      { title: "资源", width: 170, render: (_, agent: Agent) => <Text type="secondary">{agent.cpu_num ? `${agent.cpu_num}核 ` : ""}{agent.mem_alloc_mb ? `${fixedNumber(agent.mem_alloc_mb)}MB` : "-"}</Text> },
                      { title: "任务", width: 110, render: (_, agent: Agent) => `${agent.jobs_running || 0}/${agent.jobs_total || 0}` },
                      {
                        title: "业务引擎",
                        width: 130,
                        render: (_, agent: Agent) => agent.business_loader
                          ? <Tag color="green">business 可用</Tag>
                          : <Tag color="red">business 缺失</Tag>
                      },
                      {
                        title: "WG流量器",
                        width: 120,
                        render: (_, agent: Agent) => agent.wg_loader
                          ? <Tag color="green">wg 可用</Tag>
                          : <Tag color="orange">wg 缺失</Tag>
                      },
                      { title: "多WG验证", width: 110, render: (_, agent: Agent) => agent.namespace_mode ? <Tag color="green">可验证</Tag> : <Tag color="orange">未就绪</Tag> },
                      {
                        title: "iperf3",
                        width: 210,
                        render: (_, agent: Agent) => agent.iperf3_available
                          ? (
                            <Space direction="vertical" size={0}>
                              <Tag color="green">{agent.iperf3_version || "可用"}</Tag>
                              <Text type="secondary">{agent.iperf3_source || agent.iperf3_path || "-"}</Text>
                            </Space>
                          )
                          : <Tag color="red">{agent.iperf3_error || "不可用"}</Tag>
                      },
                      { title: "状态", dataIndex: "status", render: (s) => <Alert message={s} type={s === "online" ? "success" : "warning"} showIcon style={{ padding: "0 8px" }} /> },
                      { title: "错误", dataIndex: "last_error", render: (v) => v || "-" },
                      { title: "最后在线", dataIndex: "last_seen", render: (d) => d ? new Date(d).toLocaleString() : "-" },
                      {
                        title: "操作",
                        width: 230,
                        render: (_, agent: Agent) => (
                          <Space>
                            <Button size="small" onClick={() => diagnoseAgent(agent)}>诊断</Button>
                            <Button size="small" onClick={() => showAgentRuntimeInfo(agent)}>运行信息</Button>
                            <Button danger size="small" onClick={() => deleteAgent(agent)}>删除</Button>
                          </Space>
                        )
                      },
                    ]}
                  />
                </Card>
              )}

          {view === "result" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }} wrap>
                <Button type="primary" onClick={() => summaryInputRef.current?.click()}>导入 summary.json</Button>
                <input ref={summaryInputRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => loadSummary(e.target.files?.[0])} />
                <Text type="secondary">结果按业务域拆分展示：控制层、隧道链路、原始数据。</Text>
              </Space>
              <Tabs
                activeKey={resultSubView}
                onChange={(key) => setResultSubView(key as ResultSubView)}
                items={[
                  { key: "control", label: "控制层结果" },
                  { key: "business", label: "业务层结果" },
                  { key: "tunnel", label: "隧道链路结果" },
                  { key: "raw", label: "原始数据" }
                ]}
              />

              {resultSubView === "control" ? (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  <Card size="small" title="控制层总览">
                    <Space wrap size={24}>
                      <Text>样本数: <Text strong>{overallRow?.samples ?? "-"}</Text></Text>
                      <Text>成功: <Text strong>{overallRow?.success ?? "-"}</Text></Text>
                      <Text>失败: <Text strong type={(overallRow?.fail || 0) > 0 ? "danger" : undefined}>{overallRow?.fail ?? "-"}</Text></Text>
                      <Text>TPS(RPS): <Text strong>{overallRow?.tps ?? "-"}</Text></Text>
                      <Text>P95(ms): <Text strong>{overallRow?.p95 ?? "-"}</Text></Text>
                      <Text>P99(ms): <Text strong>{overallRow?.p99 ?? "-"}</Text></Text>
                      <Text type="secondary">来源: {resultSource || (remoteJobId ? `执行任务 ${remoteJobId}` : "导入/暂无")}</Text>
                    </Space>
                  </Card>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 12 }}>
                    <Card size="small" title="响应时间趋势">
                      {trendPoints.length ? <ReactECharts style={{ height: 300 }} option={controlLatencyChartOption(trendPoints)} /> : <Alert type="info" showIcon message="暂无趋势数据，运行压测或导入 summary 后显示。" />}
                    </Card>
                    <Card size="small" title="并发数与吞吐量趋势">
                      {trendPoints.length ? <ReactECharts style={{ height: 300 }} option={controlThroughputChartOption(trendPoints, model.run.concurrency)} /> : <Alert type="info" showIcon message="暂无趋势数据，运行压测或导入 summary 后显示。" />}
                    </Card>
                  </div>

                  {failedResultRows.length ? (
                    <Card size="small" title="失败回溯">
                      <Space direction="vertical" style={{ width: "100%" }} size={8}>
                        {failedResultRows.map((row) => (
                          <Space key={row.key} wrap style={{ justifyContent: "space-between", width: "100%" }}>
                            <Text strong>{row.label}</Text>
                            <Text type="danger">失败 {row.fail}</Text>
                            <Space wrap>
                              <Button size="small" onClick={() => { setResultFocusLabel(row.label); focusTemplateFromResult(row.label); }}>定位到接口模板</Button>
                              <Button size="small" onClick={() => { setResultFocusLabel(row.label); focusScenarioStepFromResult(row.label); }}>定位到场景步骤</Button>
                            </Space>
                          </Space>
                        ))}
                      </Space>
                    </Card>
                  ) : null}

                  <Card size="small" title="场景与接口分层统计">
                    <Table rowKey="key" pagination={false} dataSource={layeredRows} columns={layeredResultColumns} scroll={{ x: 1100 }} />
                  </Card>

                  {rows.length ? (
                    <Card size="small" title="接口明细">
                      <Table rowKey="key" size="small" pagination={{ pageSize: 10, showSizeChanger: true }} dataSource={rows} columns={resultColumns} scroll={{ x: 1100 }} />
                    </Card>
                  ) : null}

                  {failureDetails.length ? (
                    <Card size="small" title="失败明细">
                      <Table
                        rowKey="key"
                        size="small"
                        pagination={false}
                        dataSource={failureDetails}
                        columns={[
                          { title: "失败接口", dataIndex: "label", width: 180 },
                          { title: "错误类型", dataIndex: "errorType", width: 220 },
                          { title: "错误信息", dataIndex: "errorMsg" },
                          { title: "次数", dataIndex: "count", width: 100 },
                          {
                            title: "定位",
                            width: 180,
                            render: (_: unknown, row: { label: string; errorMsg: string }) => (
                              <Space>
                                <Button size="small" onClick={() => showFailureContext(row.label, row.errorMsg)}>上下文</Button>
                                <Button size="small" onClick={() => { setResultFocusLabel(row.label); focusTemplateFromResult(row.label); }}>接口模板</Button>
                                <Button size="small" onClick={() => { setResultFocusLabel(row.label); focusScenarioStepFromResult(row.label); }}>场景步骤</Button>
                              </Space>
                            )
                          }
                        ]}
                      />
                    </Card>
                  ) : null}

                  {trendPoints.length ? (
                    <Card size="small" title="趋势采样明细">
                      {trendOverview ? (
                        <Space wrap size={24} style={{ marginBottom: 12 }}>
                          <Text>采样点: <Text strong>{trendOverview.count}</Text></Text>
                          <Text>时间范围: <Text strong>{new Date(trendOverview.first.at).toLocaleTimeString()} - {new Date(trendOverview.last.at).toLocaleTimeString()}</Text></Text>
                          <Text>当前TPS: <Text strong>{trendOverview.last.tps}</Text></Text>
                          <Text>峰值TPS: <Text strong>{trendOverview.maxTps}</Text></Text>
                          <Text>当前P95: <Text strong>{trendOverview.last.p95}</Text></Text>
                          <Text>峰值P95: <Text strong>{trendOverview.maxP95}</Text></Text>
                        </Space>
                      ) : null}
                      {trendPoints.length > trendDisplayRows.length ? (
                        <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`长时间压测已压缩展示，仅显示最近 ${trendDisplayRows.length} 个趋势点；完整趋势仍保留在历史任务/导出数据中。`} />
                      ) : null}
                      <Table
                        rowKey="at"
                        size="small"
                        pagination={{ pageSize: 10 }}
                        dataSource={trendDisplayRows}
                        columns={[
                          { title: "时间", dataIndex: "at", width: 190, render: (value: string) => new Date(value).toLocaleString() },
                          { title: "样本数", dataIndex: "samples", width: 100 },
                          { title: "成功", dataIndex: "success", width: 100 },
                          { title: "失败", dataIndex: "fail", width: 100 },
                          { title: "TPS", dataIndex: "tps", width: 100 },
                          { title: "P95", dataIndex: "p95", width: 100 },
                          { title: "P99", dataIndex: "p99", width: 100 }
                        ]}
                      />
                    </Card>
                  ) : null}
                </Space>
              ) : null}

              {resultSubView === "business" ? (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  <Alert
                    type="info"
                    showIcon
                    message="业务层结果口径：这里展示的是授权应用访问链路的端到端容量，不单独等同于 SDP 产品总容量。"
                    description="当业务流量经过 SDP 网关转发、策略匹配和 WireGuard 隧道时，这些指标可以反映业务访问链路承载能力；若要证明 SDP 网关自身容量，需要结合网关侧 CPU、内存、连接数、加解密吞吐和转发吞吐一起解释。"
                  />
                  <Card size="small" title="业务层总览">
                    <Space wrap size={24}>
                      <Text>请求数: <Text strong>{businessOverviewData.total || "-"}</Text></Text>
                      <Text>成功: <Text strong>{businessOverviewData.success || "-"}</Text></Text>
                      <Text>失败: <Text strong type={businessOverviewData.fail > 0 ? "danger" : undefined}>{businessOverviewData.fail || "-"}</Text></Text>
                      <Text>成功率: <Text strong>{fixedNumber(businessOverviewData.successRate * 100, 2)}</Text>%</Text>
                      <Text>业务RPS: <Text strong>{fixedNumber(businessOverviewData.rps)}</Text></Text>
                      <Text>上传: <Text strong>{fixedNumber(businessOverviewData.uploadMbps)}</Text> Mbps</Text>
                      <Text>下载: <Text strong>{fixedNumber(businessOverviewData.downloadMbps)}</Text> Mbps</Text>
                      <Text>WG TX/RX: <Text strong>{fixedNumber(businessOverviewData.wgTxMbps)} / {fixedNumber(businessOverviewData.wgRxMbps)}</Text> Mbps</Text>
                      <Text>状态: <Tag color={businessPhase === "failed" ? "red" : businessPhase === "running" ? "blue" : "green"}>{businessPhase}</Tag></Text>
                    </Space>
                    {businessOverviewData.wgError ? <Alert style={{ marginTop: 12 }} type="warning" showIcon message={`WireGuard 网卡统计不可用: ${businessOverviewData.wgError}`} /> : null}
                  </Card>

                  <Card size="small" title="业务链路容量指标">
                    <Space wrap size={24}>
                      <Text>最大虚拟用户数: <Text strong>{businessOverviewData.capacity.max_virtual_users ?? "-"}</Text></Text>
                      <Text>最大业务并发用户数: <Text strong>{businessOverviewData.capacity.max_business_users ?? "-"}</Text></Text>
                      <Text>最大业务 TCP/TLS 连接数: <Text strong>{businessOverviewData.capacity.max_business_tcp_tls_connections ?? "-"}</Text></Text>
                      <Text>新建业务连接数: <Text strong>{businessOverviewData.capacity.new_business_connections ?? "-"}</Text></Text>
                      <Text>每秒新建业务连接数: <Text strong>{fixedNumber(businessOverviewData.capacity.new_business_connections_per_sec)}</Text></Text>
                    </Space>
                  </Card>

                  <Card size="small" title="Agent 维度统计">
                    <Table
                      rowKey="key"
                      size="small"
                      pagination={false}
                      dataSource={businessAgentSummaryRows}
                      locale={{ emptyText: "暂无 Agent 维度数据，远程或本地业务层执行后显示。" }}
                      columns={[
                        { title: "Agent", dataIndex: "agent", width: 180 },
                        { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <Tag color={v === "done" ? "green" : v === "failed" ? "red" : "blue"}>{v}</Tag> },
                        { title: "并发", dataIndex: "concurrency", width: 90 },
                        { title: "请求数", dataIndex: "total", width: 100 },
                        { title: "成功", dataIndex: "success", width: 90 },
                        { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                        { title: "成功率", dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(v * 100, 2)}%` },
                        { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
                        { title: "P95(ms)", dataIndex: "p95Ms", width: 100 },
                        { title: "连接峰值", dataIndex: "maxConnections", width: 110 },
                        { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                        { title: "错误", dataIndex: "error", render: (v: string) => v || "-" }
                      ]}
                      scroll={{ x: 1300 }}
                    />
                  </Card>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 12 }}>
                    <Card size="small" title="业务响应时间趋势">
                      {businessTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={businessLatencyTrendChartOption(businessTrendPoints)} /> : <Alert type="info" showIcon message="暂无业务层趋势数据，启动业务层访问测试后按日志拉取频率生成。" />}
                    </Card>
                    <Card size="small" title="业务吞吐与连接趋势">
                      {businessTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={businessTrafficTrendChartOption(businessTrendPoints)} /> : <Alert type="info" showIcon message="暂无业务层趋势数据，启动业务层访问测试后显示 RPS、上传/下载 Mbps 和连接数。" />}
                    </Card>
                  </div>

                  <Card size="small" title="业务场景吞吐对比">
                    {businessScenarioRows.length ? <ReactECharts style={{ height: 320 }} option={businessThroughputChartOption(businessSummaryRaw)} /> : <Alert type="info" showIcon message="暂无业务层结果，启动业务层访问测试后显示。" />}
                  </Card>

                  <Card size="small" title="业务场景统计">
                    <Table
                      rowKey="key"
                      size="small"
                      pagination={{ pageSize: 10 }}
                      dataSource={businessScenarioRows}
                      columns={[
                        { title: "场景", dataIndex: "name" },
                        { title: "请求数", dataIndex: "count", width: 100 },
                        { title: "成功", dataIndex: "success", width: 100 },
                        { title: "失败", dataIndex: "fail", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                        { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
                        { title: "P95(ms)", dataIndex: "p95Ms", width: 110 },
                        { title: "P99(ms)", dataIndex: "p99Ms", width: 110 },
                        { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                        { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }
                      ]}
                      scroll={{ x: 1100 }}
                    />
                  </Card>

                  <Card size="small" title="业务接口明细">
                    <Table
                      rowKey="key"
                      size="small"
                      pagination={{ pageSize: 10 }}
                      dataSource={businessInterfaceRows}
                      columns={[
                        { title: "接口", dataIndex: "name" },
                        { title: "请求数", dataIndex: "count", width: 100 },
                        { title: "成功", dataIndex: "success", width: 100 },
                        { title: "失败", dataIndex: "fail", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                        { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
                        { title: "P50(ms)", dataIndex: "p50Ms", width: 110 },
                        { title: "P95(ms)", dataIndex: "p95Ms", width: 110 },
                        { title: "P99(ms)", dataIndex: "p99Ms", width: 110 },
                        { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                        { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }
                      ]}
                      scroll={{ x: 1200 }}
                    />
                  </Card>

                  {businessTrendPoints.length ? (
                    <Card size="small" title="业务趋势采样明细">
                      {businessTrendPoints.length > businessTrendDisplayRows.length ? (
                        <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`长时间业务压测已压缩展示，仅显示最近 ${businessTrendDisplayRows.length} 个趋势点；完整趋势保留在历史任务与导出数据中。`} />
                      ) : null}
                      <Table
                        rowKey="at"
                        size="small"
                        pagination={{ pageSize: 10 }}
                        dataSource={businessTrendDisplayRows}
                        columns={[
                          { title: "时间", dataIndex: "at", width: 190, render: (value: string) => new Date(value).toLocaleString() },
                          { title: "请求数", dataIndex: "total", width: 100 },
                          { title: "成功", dataIndex: "success", width: 90 },
                          { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                          { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) },
                          { title: "P95(ms)", dataIndex: "p95Ms", width: 100 },
                          { title: "P99(ms)", dataIndex: "p99Ms", width: 100 },
                          { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                          { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                          { title: "连接峰值", dataIndex: "maxConnections", width: 110 },
                          { title: "新建连接/s", dataIndex: "newConnectionsPerSec", width: 120, render: (v: number) => fixedNumber(v) }
                        ]}
                        scroll={{ x: 1300 }}
                      />
                    </Card>
                  ) : null}

                  {businessFailureDetails.length ? (
                    <Card size="small" title="业务失败样本">
                      <Table
                        rowKey="key"
                        size="small"
                        pagination={{ pageSize: 5 }}
                        dataSource={businessFailureDetails}
                        expandable={{
                          expandedRowRender: (row) => (
                            <Space direction="vertical" style={{ width: "100%" }}>
                              <Text strong>请求报文</Text>
                              <Input.TextArea rows={5} value={row.request || "无"} readOnly />
                              <Text strong>响应报文</Text>
                              <Input.TextArea rows={5} value={row.response || "无"} readOnly />
                              {row.missingVars.length ? <Alert type="warning" showIcon message={`缺失变量: ${row.missingVars.join(", ")}`} /> : null}
                            </Space>
                          )
                        }}
                        columns={[
                          { title: "时间", dataIndex: "at", width: 180, render: (v: string) => v ? new Date(v).toLocaleString() : "-" },
                          { title: "用户", dataIndex: "user", width: 120 },
                          { title: "场景", dataIndex: "scenario", width: 160 },
                          { title: "接口", dataIndex: "interface", width: 160 },
                          { title: "HTTP", dataIndex: "statusCode", width: 90 },
                          { title: "错误类型", dataIndex: "errorType", width: 180 },
                          { title: "错误信息", dataIndex: "errorMsg" }
                        ]}
                      />
                    </Card>
                  ) : null}
                </Space>
              ) : null}

              {resultSubView === "tunnel" ? (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  <Card size="small" title="隧道链路总览">
                    <Space wrap size={24}>
                      <Text>平均发送: <Text strong>{tunnelOverview?.sent === undefined ? "-" : fixedNumber(tunnelOverview.sent)}</Text> Mbps</Text>
                      <Text>平均接收: <Text strong>{tunnelOverview?.received === undefined ? "-" : fixedNumber(tunnelOverview.received)}</Text> Mbps</Text>
                      <Text>丢包率: <Text strong type={(tunnelOverview?.loss || 0) > 0 ? "warning" : undefined}>{tunnelOverview?.loss === undefined ? "-" : fixedNumber(tunnelOverview.loss, 3)}</Text>%</Text>
                      <Text>Jitter: <Text strong>{tunnelOverview?.jitter === undefined ? "-" : fixedNumber(tunnelOverview.jitter, 3)}</Text> ms</Text>
                      <Text>采样行数: <Text strong>{tunnelOverview?.count ?? 0}</Text></Text>
                      <Text>状态: <Tag color={tunnelPhase === "failed" ? "red" : tunnelPhase === "running" ? "blue" : "green"}>{tunnelPhase}</Tag></Text>
                    </Space>
                  </Card>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 12 }}>
                    <Card size="small" title="隧道吞吐趋势">
                      {tunnelChartRows.length ? <ReactECharts style={{ height: 300 }} option={tunnelThroughputChartOption(tunnelChartRows)} /> : <Alert type="info" showIcon message="暂无隧道采样数据，启动隧道链路测试后显示。" />}
                    </Card>
                    <Card size="small" title="丢包率 / Jitter 趋势">
                      {tunnelChartRows.length ? <ReactECharts style={{ height: 300 }} option={tunnelLossChartOption(tunnelChartRows)} /> : <Alert type="info" showIcon message="UDP 测试会显示丢包率和 Jitter；TCP 测试该图可为空。" />}
                    </Card>
                  </div>

                  <Card size="small" title="隧道采样明细">
                    {tunnelDisplayRows.length > tunnelTableRows.length ? (
                      <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`长时间隧道测试已压缩展示，仅显示最近 ${tunnelTableRows.length} 个采样点；完整数据保留在任务结果和导出数据中。`} />
                    ) : null}
                    <Table<TunnelSampleRow>
                      rowKey="key"
                      size="small"
                      pagination={{ pageSize: 12, showSizeChanger: true }}
                      dataSource={tunnelTableRows}
                      columns={[
                        { title: "时间", dataIndex: "sampledAt", width: 180, render: (value: string, row) => row.final ? "最终汇总" : new Date(value).toLocaleString() },
                        { title: "Agent", dataIndex: "agent", width: 150 },
                        { title: "协议", dataIndex: "protocol", width: 90, render: (value: string) => value.toUpperCase() },
                        { title: "Server", dataIndex: "server", width: 170 },
                        { title: "发送 Mbps", dataIndex: "sentMbps", width: 120, render: (value: number) => fixedNumber(value) },
                        { title: "接收 Mbps", dataIndex: "receivedMbps", width: 120, render: (value: number) => fixedNumber(value) },
                        { title: "Retransmits", dataIndex: "retransmits", width: 120, render: (value?: number) => value ?? "-" },
                        { title: "Jitter(ms)", dataIndex: "jitterMs", width: 110, render: (value?: number) => value === undefined ? "-" : fixedNumber(value, 3) },
                        { title: "丢包率(%)", dataIndex: "lossPercent", width: 110, render: (value?: number) => value === undefined ? "-" : fixedNumber(value, 3) },
                        { title: "Lost/Total", width: 130, render: (_: unknown, row) => row.lostPackets === undefined ? "-" : `${row.lostPackets}/${row.packets ?? "-"}` },
                        { title: "状态", dataIndex: "error", width: 130, render: (value?: string, row?: TunnelSampleRow) => value ? <Text type="danger">{value}</Text> : <Tag color={row?.final ? "green" : "blue"}>{row?.final ? "done" : row?.status || "running"}</Tag> }
                      ]}
                      scroll={{ x: 1300 }}
                    />
                  </Card>
                </Space>
              ) : null}

              {resultSubView === "raw" ? (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  <Card size="small" title="控制层 summary.json">
                    <Input.TextArea rows={12} readOnly value={summaryRaw ? stringifyPretty(summaryRaw) : "暂无 summary 数据"} />
                  </Card>
                  <Card size="small" title="隧道原始汇总">
                    <Input.TextArea rows={10} readOnly value={tunnelSummaries.length ? stringifyPretty(tunnelSummaries) : "暂无隧道汇总数据"} />
                  </Card>
                  <Card size="small" title="业务层原始汇总">
                    <Input.TextArea rows={10} readOnly value={businessSummaryRaw ? stringifyPretty(businessSummaryRaw) : "暂无业务层汇总数据"} />
                  </Card>
                  <Card size="small" title="执行日志">
                    <Input.TextArea rows={10} readOnly value={[...execLog, ...businessLog, ...tunnelLog].join("\n") || "暂无日志"} />
                  </Card>
                </Space>
              ) : null}
            </Card>
          )}

          {view === "history" && (
            <Card bordered={false}>
              <Space direction="vertical" style={{ width: "100%" }} size={12}>
                <Space>
                  <Button onClick={refreshHistory}>刷新历史</Button>
                  <Text type="secondary">当前来源: {historySource === "manager" ? "Manager 持久化" : "浏览器本地缓存"}</Text>
                </Space>
                <Space wrap>
                  <Input.Search
                    allowClear
                    placeholder="搜索任务ID、名称、场景、Agent"
                    value={historyKeyword}
                    style={{ width: 320 }}
                    onChange={(event) => setHistoryKeyword(event.target.value)}
                  />
                  <Select
                    value={historyStatusFilter}
                    style={{ width: 130 }}
                    onChange={setHistoryStatusFilter}
                    options={[
                      { value: "all", label: "全部状态" },
                      { value: "running", label: "运行中" },
                      { value: "done", label: "完成" },
                      { value: "failed", label: "失败" },
                      { value: "stopped", label: "已停止" }
                    ]}
                  />
                  <Select
                    value={historyModeFilter}
                    style={{ width: 130 }}
                    onChange={setHistoryModeFilter}
                    options={[
                      { value: "all", label: "全部模式" },
                      { value: "local", label: "本地" },
                      { value: "remote", label: "远程" }
                    ]}
                  />
                  <Select
                    value={historyRangeFilter}
                    style={{ width: 140 }}
                    onChange={setHistoryRangeFilter}
                    options={[
                      { value: "all", label: "全部时间" },
                      { value: "7d", label: "最近7天" },
                      { value: "30d", label: "最近30天" }
                    ]}
                  />
                  <Text type="secondary">显示 {filteredHistory.length}/{history.length} 条</Text>
                </Space>
                <Table
                  rowKey="id"
                  pagination={{ pageSize: 10 }}
                  dataSource={filteredHistory}
                  columns={[
                    { title: "任务ID", dataIndex: "id", width: 170 },
                    { title: "名称", dataIndex: "name" },
                    { title: "状态", dataIndex: "status", width: 110, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "default"}>{value}</Tag> },
                    { title: "模式", dataIndex: "mode", width: 90 },
                    { title: "场景", dataIndex: "scenarioNames", render: (value: string[]) => value?.join(", ") || "-" },
                    { title: "开始时间", dataIndex: "startedAt", width: 180, render: (value: string) => new Date(value).toLocaleString() },
                    { title: "更新时间", dataIndex: "updatedAt", width: 180, render: (value: string) => new Date(value).toLocaleString() },
                    { title: "样本", width: 90, render: (_: unknown, record: RunHistoryRecord) => record.rows.find((row) => row.label === "overall")?.samples || 0 },
                    {
                      title: "操作",
                      width: 180,
                      render: (_: unknown, record: RunHistoryRecord) => (
                        <Space>
                          <Button size="small" type="primary" onClick={() => restoreHistoryRecord(record)}>恢复</Button>
                          <Button size="small" danger onClick={() => removeHistoryRecord(record.id)}>删除</Button>
                        </Space>
                      )
                    }
                  ]}
                />
              </Space>
            </Card>
          )}

          {view === "report" && (
            <Card bordered={false}>
              <Space direction="vertical">
                <Text>报告结构：总体 {"->"} 场景 {"->"} 接口</Text>
                <Text>导出格式：CSV / JSON / HTML</Text>
                <Space>
                  <Button onClick={exportCsvReport}>导出CSV</Button>
                  <Button onClick={exportJsonReport}>导出JSON</Button>
                  <Button type="primary" onClick={exportHtmlReport}>导出HTML</Button>
                </Space>
              </Space>
            </Card>
          )}
        </Content>
      </Layout>

      <Modal
        title={`导入预览 - ${previewFileName || "JMX 文件"}`}
        open={Boolean(preview)}
        onCancel={() => setPreview(null)}
        width={980}
        footer={[
          <Button key="cancel" onClick={() => setPreview(null)}>取消</Button>,
          <Button key="append" onClick={() => applyImport(false)}>追加导入</Button>,
          <Button key="replace" type="primary" danger onClick={() => applyImport(true)}>覆盖接口并导入</Button>
        ]}
      >
        <Space direction="vertical" style={{ width: "100%" }} size={10}>
          <Text>识别接口数：{preview?.templates.length || 0}</Text>
          <Text>自动场景步骤数：{preview?.autoScenario.steps.length || 0}</Text>
          <Table
            rowKey="id"
            pagination={{ pageSize: 8 }}
            dataSource={preview?.templates || []}
            columns={[
              { title: "模板ID", dataIndex: "id", width: 180 },
              { title: "名称", dataIndex: "name", width: 260 },
              { title: "方法", dataIndex: "method", width: 80 },
              { title: "路径", dataIndex: "path" },
              { title: "提取变量", render: (_, row) => row.extractors.map((x) => x.key).join(", ") || "-" }
            ]}
          />
        </Space>
      </Modal>

      <Modal
        title={editingTemplate ? "编辑/调试接口" : "新增接口"}
        open={templateModalOpen}
        onCancel={() => setTemplateModalOpen(false)}
        onOk={() => editingTemplate && saveTemplate(editingTemplate)}
        width={800}
      >
        {editingTemplate && (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Input addonBefore="名称" value={editingTemplate.name} onChange={(e) => setEditingTemplate({ ...editingTemplate, name: e.target.value })} />
            <Space wrap>
              <Select value={editingTemplate.method} options={["GET", "POST", "PUT", "DELETE"].map((x) => ({ label: x, value: x }))} onChange={(v) => setEditingTemplate({ ...editingTemplate, method: v })} />
              <Input addonBefore="路径" style={{ width: 400 }} value={editingTemplate.path} onChange={(e) => setEditingTemplate({ ...editingTemplate, path: e.target.value })} />
            </Space>
            <Space>
              <Text strong>请求 Body 模板</Text>
              <Button size="small" onClick={formatEditingTemplateBody}>格式化 JSON</Button>
            </Space>
            <Input.TextArea rows={10} placeholder="Body Template" value={editingTemplate.bodyTemplate} onChange={(e) => setEditingTemplate({ ...editingTemplate, bodyTemplate: e.target.value })} />
            <Card size="small" title="响应提取变量" extra={<Button size="small" onClick={addEditingExtractor}>添加变量</Button>}>
              <Table
                size="small"
                rowKey={(_, index) => String(index)}
                pagination={false}
                dataSource={editingTemplate.extractors}
                locale={{ emptyText: "暂无提取变量" }}
                columns={[
                  {
                    title: "变量名",
                    width: 220,
                    render: (_, row, index) => (
                      <Input value={row.key} placeholder="如 token" onChange={(e) => updateEditingExtractor(index, { key: e.target.value })} />
                    )
                  },
                  {
                    title: "JSONPath",
                    render: (_, row, index) => (
                      <Input value={row.jsonPath} placeholder="如 $.data.token" onChange={(e) => updateEditingExtractor(index, { jsonPath: e.target.value })} />
                    )
                  },
                  {
                    title: "操作",
                    width: 90,
                    render: (_, row, index) => <Button danger size="small" onClick={() => removeEditingExtractor(index)}>删除</Button>
                  }
                ]}
              />
            </Card>
            <Space>
              <Button type="primary" onClick={() => editingTemplate && debugTemplate(editingTemplate)} loading={debugLoading}>发送网关代理调试</Button>
              <Text type="secondary">发送到 target: {model.run.host}:{model.run.port}</Text>
            </Space>
          </Space>
        )}
      </Modal>
      <Modal
        title="步骤依赖与变量配置"
        open={stepConfigOpen}
        onCancel={closeStepConfig}
        onOk={saveStepConfig}
        width={860}
        okText="保存"
        cancelText="取消"
      >
        {editingStepDraft && (
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            {editingStepAnalysis ? (
              <Alert
                type={editingStepAnalysis.status === "success" ? "success" : editingStepAnalysis.status === "error" ? "error" : "info"}
                showIcon
                message={`当前状态: ${editingStepAnalysis.label}`}
                description={editingStepAnalysis.detail}
              />
            ) : null}
            <Input
              addonBefore="步骤别名"
              value={editingStepDraft.alias}
              onChange={(e) => setEditingStepDraft({ ...editingStepDraft, alias: e.target.value })}
            />
            <Card size="small" title="变量需求与上游变量">
              <Space direction="vertical" style={{ width: "100%" }} size={8}>
                <Text>当前接口引用变量: {editingStepRefs.length ? editingStepRefs.join(", ") : "无"}</Text>
                <Text>上游可用变量: {upstreamVariableOptions.length ? upstreamVariableOptions.map((item) => item.value).join(", ") : "无"}</Text>
                {editingStepAnalysis?.unboundRefs?.length ? (
                  <Alert type="warning" showIcon message={`建议绑定: ${editingStepAnalysis.unboundRefs.join(", ")}`} />
                ) : null}
                {editingStepAnalysis?.missingRefs?.length ? (
                  <Alert type="error" showIcon message={`缺少来源: ${editingStepAnalysis.missingRefs.join(", ")}`} />
                ) : null}
              </Space>
            </Card>
            <Select
              mode="multiple"
              allowClear
              placeholder="选择当前步骤依赖的上游步骤"
              value={editingStepDraft.dependsOn}
              options={upstreamStepOptions}
              onChange={(value) => setEditingStepDraft({ ...editingStepDraft, dependsOn: value })}
            />
            <Space wrap>
              <Button onClick={inferCurrentStepBindings}>自动推断</Button>
              <Select
                style={{ width: 300 }}
                placeholder="上游变量来源"
                value={bindingSource || undefined}
                options={upstreamVariableOptions.map((item) => ({ label: item.label, value: item.value }))}
                onChange={(value) => {
                  setBindingSource(value);
                  const matched = upstreamVariableOptions.find((item) => item.value === value);
                  if (matched && !bindingTarget) setBindingTarget(matched.to);
                }}
              />
              <Input
                style={{ width: 220 }}
                placeholder="目标变量名(to)"
                value={bindingTarget}
                onChange={(e) => setBindingTarget(e.target.value)}
              />
              <Button onClick={addVariableBinding}>添加变量绑定</Button>
            </Space>
            <Table
              size="small"
              rowKey={(row) => `${row.from}_${row.to}`}
              pagination={false}
              dataSource={editingStepDraft.variableBindings}
              locale={{ emptyText: "暂无变量绑定" }}
              columns={[
                { title: "来源变量", dataIndex: "from" },
                { title: "目标变量", dataIndex: "to", width: 180 },
                {
                  title: "操作",
                  width: 100,
                  render: (_, row, index) => (
                    <Button
                      danger
                      size="small"
                      onClick={() => setEditingStepDraft({
                        ...editingStepDraft,
                        variableBindings: editingStepDraft.variableBindings.filter((_, i) => i !== index)
                      })}
                    >
                      删除
                    </Button>
                  )
                }
              ]}
            />
            {editingStepAnalysis?.inferredBindings?.length ? (
              <Card size="small" title="自动推断建议">
                <Text type="secondary">
                  依赖建议: {uniqueStrings(editingStepAnalysis.inferredBindings.map((item) => item.from.split(".")[0])).join(", ") || "-"}
                </Text>
                <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>
                  {editingStepAnalysis.inferredBindings.map((item) => `${item.to} <= ${item.from}`).join("\n")}
                </pre>
              </Card>
            ) : null}
            <Alert
              type="info"
              showIcon
              message="调试当前步骤时，会按场景顺序从第 1 步执行到当前步骤；这里的依赖和变量绑定用于标注链路关系，并辅助人工核对变量传递。"
            />
          </Space>
        )}
      </Modal>
      <Modal
        title="业务接口详情"
        open={businessInterfaceModalOpen}
        onCancel={() => { setBusinessInterfaceModalOpen(false); setEditingBusinessInterface(null); }}
        onOk={saveBusinessInterfaceEditor}
        width={900}
        okText="保存"
        cancelText="取消"
      >
        {editingBusinessInterface && (
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Space wrap>
              <Input addonBefore="接口ID" value={editingBusinessInterface.id} style={{ width: 260 }} disabled />
              <Input addonBefore="名称" value={editingBusinessInterface.name} style={{ width: 300 }} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, name: e.target.value })} />
              <Select
                value={editingBusinessInterface.kind}
                style={{ width: 130 }}
                options={[{ label: "HTTP", value: "http" }, { label: "下载", value: "download" }, { label: "上传", value: "upload" }]}
                onChange={(v) => setEditingBusinessInterface({ ...editingBusinessInterface, kind: v })}
              />
              <Select
                value={editingBusinessInterface.method}
                style={{ width: 110 }}
                options={["GET", "POST", "PUT", "DELETE"].map((item) => ({ label: item, value: item }))}
                onChange={(v) => setEditingBusinessInterface({ ...editingBusinessInterface, method: v })}
              />
            </Space>
            <Input addonBefore="业务URL" value={editingBusinessInterface.url} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, url: e.target.value })} />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Card size="small" title="Headers(JSON对象)">
                <Input.TextArea
                  rows={7}
                  value={JSON.stringify(editingBusinessInterface.headers || {}, null, 2)}
                  onChange={(e) => {
                    try {
                      setEditingBusinessInterface({ ...editingBusinessInterface, headers: parseObjectText(e.target.value, "Headers") as Record<string, string> });
                    } catch {
                      setEditingBusinessInterface({ ...editingBusinessInterface, headers: editingBusinessInterface.headers || {} });
                    }
                  }}
                />
              </Card>
              <Card size="small" title="Cookies(JSON对象)">
                <Input.TextArea
                  rows={7}
                  value={JSON.stringify(editingBusinessInterface.cookies || {}, null, 2)}
                  onChange={(e) => {
                    try {
                      setEditingBusinessInterface({ ...editingBusinessInterface, cookies: parseObjectText(e.target.value, "Cookies") as Record<string, string> });
                    } catch {
                      setEditingBusinessInterface({ ...editingBusinessInterface, cookies: editingBusinessInterface.cookies || {} });
                    }
                  }}
                />
              </Card>
            </div>
            <Card size="small" title="请求 Body 模板">
              <Input.TextArea rows={8} value={editingBusinessInterface.body || ""} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, body: e.target.value })} />
            </Card>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Card size="small" title="断言规则">
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Input
                    addonBefore="HTTP状态码"
                    value={(editingBusinessInterface.validation?.status_codes || [200]).join(",")}
                    onChange={(e) => setEditingBusinessInterface({
                      ...editingBusinessInterface,
                      validation: {
                        ...(editingBusinessInterface.validation || {}),
                        status_codes: e.target.value.split(",").map((item) => Number(item.trim())).filter(Boolean)
                      }
                    })}
                  />
                  <Input.TextArea
                    rows={4}
                    placeholder="响应必须包含的文本，每行一条"
                    value={(editingBusinessInterface.validation?.contains || []).join("\n")}
                    onChange={(e) => setEditingBusinessInterface({
                      ...editingBusinessInterface,
                      validation: {
                        ...(editingBusinessInterface.validation || {}),
                        contains: e.target.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
                      }
                    })}
                  />
                  <Input.TextArea
                    rows={4}
                    placeholder='JSON 等值断言，例如 {"$.code":"0"}'
                    value={JSON.stringify(editingBusinessInterface.validation?.json_equals || {}, null, 2)}
                    onChange={(e) => {
                      try {
                        setEditingBusinessInterface({
                          ...editingBusinessInterface,
                          validation: {
                            ...(editingBusinessInterface.validation || {}),
                            json_equals: parseObjectText(e.target.value, "JSON 等值断言") as Record<string, string>
                          }
                        });
                      } catch {
                        setEditingBusinessInterface({ ...editingBusinessInterface });
                      }
                    }}
                  />
                </Space>
              </Card>
              <Card size="small" title="上传/下载配置">
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Input addonBefore="上传字段" value={editingBusinessInterface.upload?.field_name || ""} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, upload: { ...(editingBusinessInterface.upload || {}), field_name: e.target.value } })} />
                  <Input addonBefore="文件路径" value={editingBusinessInterface.upload?.file_path || ""} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, upload: { ...(editingBusinessInterface.upload || {}), file_path: e.target.value } })} />
                  <Input addonBefore="文件名" value={editingBusinessInterface.upload?.file_name || ""} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, upload: { ...(editingBusinessInterface.upload || {}), file_name: e.target.value } })} />
                  <Checkbox checked={Boolean(editingBusinessInterface.download?.save_body)} onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, download: { ...(editingBusinessInterface.download || {}), save_body: e.target.checked } })}>保存下载响应体统计</Checkbox>
                </Space>
              </Card>
            </div>
            <Card size="small" title="响应提取变量" extra={<Button size="small" onClick={addBusinessExtractor}>添加变量</Button>}>
              <Table
                size="small"
                rowKey={(_, index) => String(index)}
                pagination={false}
                dataSource={editingBusinessInterface.extractors || []}
                locale={{ emptyText: "暂无提取变量" }}
                columns={[
                  { title: "变量名", width: 180, render: (_, row, index) => <Input value={row.name} onChange={(e) => updateBusinessExtractor(index, { name: e.target.value })} /> },
                  {
                    title: "来源",
                    width: 130,
                    render: (_, row, index) => (
                      <Select
                        value={row.from || "json"}
                        style={{ width: 110 }}
                        options={[{ label: "JSON", value: "json" }, { label: "Header", value: "header" }, { label: "Body", value: "body" }]}
                        onChange={(v) => updateBusinessExtractor(index, { from: v })}
                      />
                    )
                  },
                  { title: "路径/规则", render: (_, row, index) => <Input value={row.path} placeholder="$.data.token / Set-Cookie / contains:OK" onChange={(e) => updateBusinessExtractor(index, { path: e.target.value })} /> },
                  {
                    title: "操作",
                    width: 90,
                    render: (_, row, index) => <Button danger size="small" onClick={() => setEditingBusinessInterface({ ...editingBusinessInterface, extractors: (editingBusinessInterface.extractors || []).filter((_, i) => i !== index) })}>删除</Button>
                  }
                ]}
              />
            </Card>
          </Space>
        )}
      </Modal>
      <Modal
        title="业务接口调试结果"
        open={!!businessDebugResult}
        onCancel={() => setBusinessDebugResult(null)}
        footer={[<Button key="ok" onClick={() => setBusinessDebugResult(null)}>确定</Button>]}
        width={980}
      >
        {businessDebugResult && (() => {
          const data = typeof businessDebugResult.data === "object" && businessDebugResult.data ? businessDebugResult.data : { raw: businessDebugResult.data };
          const steps = Array.isArray(data.steps) ? data.steps : [];
          return (
            <Space direction="vertical" style={{ width: "100%" }} size={12}>
              <Alert
                type={businessDebugResult.status < 400 && data.success !== false ? "success" : "error"}
                showIcon
                message={`状态: ${data.success === false ? "failed" : "done"} | 用户: ${data.user || "-"} | 时间: ${businessDebugResult.time}`}
                description={
                  <div>
                    <div>调试接口: {data.debug_interface_id || "-"}</div>
                    <div>调试场景: {data.debug_scenario_id || "-"}</div>
                    <div>最终业务变量: {data.final_business_vars ? Object.keys(data.final_business_vars).join(", ") || "-" : "-"}</div>
                  </div>
                }
              />
              {data.context ? (
                <Card size="small" title="变量上下文快照">
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
                    <Card size="small" title="CSV变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context.csv || {})}</pre>
                    </Card>
                    <Card size="small" title="控制层变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context.control || {})}</pre>
                    </Card>
                    <Card size="small" title="业务层变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context.business || data.final_business_vars || {})}</pre>
                    </Card>
                  </div>
                </Card>
              ) : null}
              {steps.map((step: any, index: number) => (
                <Card
                  key={`${step.interface_id}-${index}`}
                  size="small"
                  title={`接口: ${step.interface || step.interface_id}`}
                  extra={<Tag color={step.success ? "green" : "red"}>{step.success ? "成功" : "失败"}</Tag>}
                >
                  <Space direction="vertical" style={{ width: "100%" }} size={10}>
                    <Text strong>{`${step.method || ""} ${step.url || ""}`}</Text>
                    {step.missing_vars?.length ? (
                      <Alert
                        type="warning"
                        showIcon
                        message={`缺失变量: ${step.missing_vars.join(", ")}`}
                        description={
                          <Space direction="vertical" size={2}>
                            {step.missing_vars.map((name: string) => <Text key={name}>{name}: {businessMissingVarHint(name)}</Text>)}
                          </Space>
                        }
                      />
                    ) : null}
                    {step.error_msg ? (
                      <Alert type="error" showIcon message={`接口名: ${step.interface || step.interface_id}，请求错误: ${step.error_msg}`} description={step.error_type || ""} />
                    ) : null}
                    <div>
                      <Text strong>请求报文信息</Text>
                      <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6, maxHeight: 260, overflow: "auto" }}>{stringifyPretty(step.request || "")}</pre>
                    </div>
                    <div>
                      <Text strong>接收报文信息</Text>
                      <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6, maxHeight: 320, overflow: "auto" }}>{stringifyPretty(step.response || "")}</pre>
                    </div>
                    <div>
                      <Text strong>提取变量</Text>
                      <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#f6ffed", padding: 12, borderRadius: 6 }}>{stringifyPretty(step.extracted || {})}</pre>
                    </div>
                  </Space>
                </Card>
              ))}
              {data.error ? (
                <Card size="small" title="错误详情">
                  <pre style={{ whiteSpace: "pre-wrap", margin: 0, background: "#fff7e6", padding: 12, borderRadius: 6 }}>{stringifyPretty(data.error)}</pre>
                </Card>
              ) : null}
              {businessDebugResult.logs ? (
                <Card size="small" title="执行端日志">
                  <Input.TextArea rows={6} readOnly value={businessDebugResult.logs} />
                </Card>
              ) : null}
            </Space>
          );
        })()}
      </Modal>
      <Modal
        title="接口调试结果"
        open={!!debugResult}
        onCancel={() => setDebugResult(null)}
        footer={[<Button key="ok" onClick={() => setDebugResult(null)}>确定</Button>]}
        width={800}
      >
        {debugResult && (() => {
          const data = typeof debugResult.data === "object" && debugResult.data ? debugResult.data : { raw: debugResult.data };
          const stepViews: DebugStepView[] = Array.isArray(data.steps_meta) ? data.steps_meta : [];
          const logs = String(data?.status?.logs || "");
          const logMap = parseDebugLogs(logs);
          const validation = data.validation;
          return (
            <Space direction="vertical" style={{ width: "100%" }} size={12}>
              <Alert
                type={debugResult.status < 400 ? "success" : "error"}
                showIcon
                message={`状态: ${debugResult.status < 400 ? "done" : "failed"} | 时间: ${debugResult.time}`}
                description={
                  <div>
                    <div>提示: {data.hint || "-"}</div>
                    <div>执行步骤: {(data.executed_steps || stepViews.map((item: DebugStepView) => item.alias) || []).join(" -> ") || "-"}</div>
                  </div>
                }
              />
              {validation ? (
                <Alert
                  type={validation.preTicketEmpty ? "error" : "success"}
                  showIcon
                  message={validation.message}
                  description={`mfa提取preTicket: ${validation.preTicketExtracted ? "是" : "否"}`}
                />
              ) : null}
              {stepViews.map((step) => {
                const detail = logMap.get(step.alias);
                const refs = extractTemplateRefs(step.bodyTemplate || "").filter((name) => !BUILTIN_VARIABLES.has(name));
                const boundTargets = new Set(step.variableBindings.map((item) => item.to));
                const unboundRefs = refs.filter((name) => !boundTargets.has(name));
                return (
                  <Card
                    key={step.alias}
                    size="small"
                    title={`${step.alias} | ${step.name}`}
                    extra={<Text type={detail?.error ? "danger" : "secondary"}>{detail?.error ? "请求失败" : (detail?.summary || "待检查")}</Text>}
                  >
                    <Space direction="vertical" style={{ width: "100%" }} size={8}>
                      <Text strong>{`${step.method} ${step.path}`}</Text>
                      {refs.length ? (
                        <div>
                          <Text strong>变量检查</Text>
                          <div style={{ marginTop: 8 }}>
                            {refs.map((name) => (
                              <Tag key={name} color={boundTargets.has(name) ? "green" : "orange"}>
                                {name}{boundTargets.has(name) ? " 已绑定" : " 未显式绑定"}
                              </Tag>
                            ))}
                          </div>
                          {unboundRefs.length ? (
                            <Alert style={{ marginTop: 8 }} type="warning" showIcon message={`以下变量未显式绑定: ${unboundRefs.join(", ")}。如果变量来自 CSV 或内置上下文可忽略；如果来自上游接口，请在场景步骤配置中绑定。`} />
                          ) : null}
                        </div>
                      ) : null}
                      <div>
                        <Text strong>请求报文信息</Text>
                        {detail?.request ? null : (
                          <Alert style={{ marginTop: 8, marginBottom: 8 }} type="info" showIcon message="当前步骤没有采集到实际请求，下面展示的是接口模板，${...} 会在执行端运行时替换。" />
                        )}
                        <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>{stringifyPretty(detail?.request || step.bodyTemplate)}</pre>
                      </div>
                      <div>
                        <Text strong>接收报文信息</Text>
                        <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>{stringifyPretty(detail?.response)}</pre>
                      </div>
                      {detail?.extracts?.length ? (
                        <div>
                          <Text strong>提取变量</Text>
                          <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>{detail.extracts.join("\n")}</pre>
                        </div>
                      ) : null}
                      {detail?.error ? (
                        <Alert type="error" showIcon message={`请求错误: ${detail.error}`} />
                      ) : null}
                      {step.variableBindings.length ? (
                        <Text type="secondary">变量绑定: {step.variableBindings.map((item) => `${item.to} <= ${item.from}`).join(" | ")}</Text>
                      ) : null}
                    </Space>
                  </Card>
                );
              })}
              {data.error ? (
                <Card size="small" title="错误详情">
                  <pre style={{ whiteSpace: "pre-wrap", margin: 0, background: "#fff7e6", padding: 12, borderRadius: 6 }}>{stringifyPretty(data.error)}</pre>
                </Card>
              ) : null}
              <Card size="small" title="执行端场景模板（非实际请求）">
                <Alert style={{ marginBottom: 8 }} type="info" showIcon message="这里是发送给本地执行端的场景配置模板，不是最终请求报文；实际请求请以上方每个步骤的“请求报文信息”为准。" />
                <pre style={{ whiteSpace: "pre-wrap", margin: 0, background: "#fafafa", padding: 12, borderRadius: 6 }}>{stringifyPretty(data.request)}</pre>
              </Card>
            </Space>
          );
        })()}
      </Modal>
    </div>
  );
}

