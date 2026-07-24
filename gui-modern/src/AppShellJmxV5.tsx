import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { Alert, Button, Card, Checkbox, Collapse, Input, InputNumber, Layout, Menu, Modal, Popconfirm, Progress, Select, Space, Steps, Switch, Table, Tabs, Tag, Tooltip, Tree, Typography, message } from "antd";
import ReactECharts from "echarts-for-react";
import { Resizable } from "react-resizable";
import "react-resizable/css/styles.css";
import type { AppModel, BusinessInterface, BusinessScenarioStep, InterfaceTemplate, ReadyDiagnosticsSummary, RealBusinessFlowNode, RealBusinessScenario, RealBusinessScenarioMetric, RealBusinessScenarioStep, ResultRow, ScenarioModel, ScenarioStep, WireGuardKeyStrategy } from "./types";
import { loadModel, saveModel } from "./storage";
import type { JmxImportPreview } from "./jmx_import_v2";
import { parseJmxPreviewV2 } from "./jmx_import_v2";
import { parseDebugLogs, stringifyPretty } from "./debugLogParser";
import { explainBusinessError } from "./businessErrorHints";
import { downloadText } from "./download";
import { connectSSHManagedAgent, deleteAgentById, deleteManagerHistory, disconnectSSHManagedAgent, ensureLocalAgent, fetchBundleInfo, listAgents, listManagerHistory, proxyAgentRequest, refreshAgents, registerAgent, renameAgent, testSSHManagedAgent, updateAgent, upsertManagerHistory, type Agent } from "./managerClient";
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport, type BusinessReportData, type ControlTrendReportPoint, type ReportMeta, type ReportMetricMappingRow, type WireGuardClientsReportData } from "./reportExport";
import { buildScenarioInterfaceResultTree, type LayeredResultRow } from "./resultGrouper";
import { mergeSummaries, parseSummaryObject, type SummaryFile } from "./resultParser";
import { buildResultNodes } from "./resultTree";
import { appendTrendPoint, buildTrendPoint, deleteRunHistory, listRunHistory, saveRunHistory, updateRunHistory, type RunHistoryRecord, type TrendPoint } from "./runHistory";
import { clampPercent, isTerminalJobStatus, phaseFromJobs, splitConcurrency, splitConcurrencyExactly, trimPolledLogs, type BusinessExecutionJob, type ExecutionJob, type RunPhase, type TunnelExecutionJob, type WireGuardClientsExecutionJob } from "./runJob";
import { buildCompositeScenarioContent, buildDebugScenarioContent, buildScenarioContent, extractTemplateRefs, type ControlLoadPhase } from "./scenarioBuilder";
import { analyzeStepConfig, BUILTIN_VARIABLES, collectUpstreamVariables, inferBindingsForTemplate, uniqueStrings } from "./variablePlanner";
import { normalizeTunnelSummary, parseIperf3ClientLogSamples, type TunnelSummary } from "./tunnelResult";
import { LoadPlanEditor } from "./loadPlanEditor";
import { defaultUnifiedLoadPlan, equalScenarioAssignments, normalizeUnifiedLoadPlan, planDurationSec, planPeakConcurrency, partitionPlanForAgents, stageScenarioAssignments, type ScenarioAssignment, type UnifiedLoadStage } from "./loadModel";
import { buildProjectTemplate, parseProjectTemplate } from "./projectTemplate";
import { appendBusinessTrendPoint, buildBusinessTrendPoint, businessAgentRows, businessFailureRows, businessGroupRows, businessOverview, mergeBusinessSummaries, type BusinessTrendPoint } from "./businessResult";
import sdpPerfLogo from "./assets/sdp-perf-logo.svg";

const { Sider, Content } = Layout;
const { Title, Text } = Typography;

const FLOW_NODE_KIND_LABELS: Record<RealBusinessFlowNode["kind"], string> = {
  sequence: "顺序执行",
  action: "动作",
  once: "仅执行一次",
  loop: "循环",
  random: "随机分支",
  condition: "条件分支",
  wait: "等待",
  cleanup: "清理"
};

const FLOW_NODE_KIND_OPTIONS = Object.entries(FLOW_NODE_KIND_LABELS).map(([value, label]) => ({ value, label }));

function flowTreeData(node: any): any[] {
  if (!node) return [];
  const children = [
    ...(node.children || []),
    ...((node.branches || []).flatMap((branch: any) => (branch.children || []).map((child: any) => ({ ...child, name: `${branch.weight}% ${child.name || child.id}` })))),
    ...(node.elseChildren || [])
  ];
  return [{ key: node.id, title: `${node.name || node.id}（${FLOW_NODE_KIND_LABELS[node.kind as RealBusinessFlowNode["kind"]] || node.kind}）`, children: children.length ? children.flatMap(flowTreeData) : undefined }];
}

function updateFlowNode(root: RealBusinessFlowNode, id: string, update: (node: RealBusinessFlowNode) => RealBusinessFlowNode): RealBusinessFlowNode {
  if (root.id === id) return update(root);
  return {
    ...root,
    children: root.children?.map((child) => updateFlowNode(child, id, update)),
    elseChildren: root.elseChildren?.map((child) => updateFlowNode(child, id, update)),
    branches: root.branches?.map((branch) => ({ ...branch, children: branch.children.map((child) => updateFlowNode(child, id, update)) }))
  };
}

function removeFlowNode(root: RealBusinessFlowNode, id: string): RealBusinessFlowNode {
  return {
    ...root,
    children: root.children?.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id)),
    elseChildren: root.elseChildren?.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id)),
    branches: root.branches?.map((branch) => ({ ...branch, children: branch.children.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id)) }))
  };
}

function findFlowNode(root: RealBusinessFlowNode, id: string): RealBusinessFlowNode | undefined {
  if (root.id === id) return root;
  for (const child of root.children || []) { const found = findFlowNode(child, id); if (found) return found; }
  for (const child of root.elseChildren || []) { const found = findFlowNode(child, id); if (found) return found; }
  for (const branch of root.branches || []) for (const child of branch.children) { const found = findFlowNode(child, id); if (found) return found; }
  return undefined;
}

function moveFlowNode(root: RealBusinessFlowNode, id: string, offset: number): RealBusinessFlowNode {
  const reorder = (children: RealBusinessFlowNode[] | undefined) => {
    if (!children) return children;
    const index = children.findIndex((child) => child.id === id);
    if (index < 0 || index + offset < 0 || index + offset >= children.length) return children.map((child) => moveFlowNode(child, id, offset));
    const next = [...children];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    return next;
  };
  return { ...root, children: reorder(root.children), elseChildren: reorder(root.elseChildren), branches: root.branches?.map((branch) => ({ ...branch, children: reorder(branch.children) || [] })) };
}

function FlowConfigEditor({
  scenario,
  actionOptions,
  onChange
}: {
  scenario: { id: string; name: string; flow?: RealBusinessFlowNode };
  actionOptions: Array<{ label: string; value: string }>;
  onChange: (flow: RealBusinessFlowNode | undefined) => void;
}) {
  const [selectedID, setSelectedID] = useState("");
  const flow = scenario.flow;
  const createFlow = () => {
    const id = `${scenario.id}-flow`;
    onChange({ id, name: `${scenario.name}流程`, kind: "sequence", enabled: true, scope: "user", children: [] });
    setSelectedID(id);
  };
  const createFromActions = () => {
    const id = `${scenario.id}-flow`;
    onChange({
      id, name: `${scenario.name}流程`, kind: "sequence", enabled: true, scope: "user",
      children: actionOptions.map((action, index) => ({
        id: `${id}-action-${index + 1}`, name: action.label, kind: "action", enabled: true, scope: "user",
        action: { interface_id: action.value }
      }))
    });
    setSelectedID(id);
  };
  const addNode = (kind: RealBusinessFlowNode["kind"]) => {
    if (!flow) return;
    const id = `node-${Date.now()}`;
    const node: RealBusinessFlowNode = {
      id, name: kind === "action" ? "新动作" : `新${FLOW_NODE_KIND_LABELS[kind]}`, kind, enabled: true, scope: "user",
      ...(kind === "action" ? { action: { interface_id: actionOptions[0]?.value || "" } } : {}),
      ...(kind === "loop" ? { loop: { count: 1 } } : {}),
      ...(kind === "random" ? { branches: [{ id: `${id}-a`, weight: 1, children: [] }] } : {}),
      ...(kind === "condition" ? { condition: "变量名 == 值" } : {})
    };
    const parentID = selectedID || flow.id;
    onChange(updateFlowNode(flow, parentID, (parent) => ({ ...parent, children: [...(parent.children || []), node] })));
    setSelectedID(id);
  };
  if (!flow) return <Space direction="vertical" size={8} style={{ width: "100%" }}>
    <Text type="secondary">流程树会替代步骤表的顺序或随机执行，动作节点引用本场景已选接口。</Text>
    <Space wrap><Button type="primary" onClick={createFlow}>新建流程树</Button><Button onClick={createFromActions} disabled={!actionOptions.length}>从现有接口生成</Button></Space>
  </Space>;
  const selected = findFlowNode(flow, selectedID || flow.id);
  const patchSelected = (patch: Partial<RealBusinessFlowNode>) => {
    const id = selectedID || flow.id;
    onChange(updateFlowNode(flow, id, (node) => ({ ...node, ...patch })));
  };
  return <Space direction="vertical" size={10} style={{ width: "100%" }}>
    <Space wrap>
      <Button size="small" onClick={() => addNode("action")}>添加动作</Button><Button size="small" onClick={() => addNode("loop")}>添加循环</Button><Button size="small" onClick={() => addNode("random")}>添加随机分支</Button><Button size="small" onClick={() => addNode("condition")}>添加条件</Button><Button size="small" onClick={() => addNode("wait")}>添加等待</Button>
      <Button size="small" disabled={!selectedID || selectedID === flow.id} onClick={() => onChange(moveFlowNode(flow, selectedID, -1))}>上移</Button><Button size="small" disabled={!selectedID || selectedID === flow.id} onClick={() => onChange(moveFlowNode(flow, selectedID, 1))}>下移</Button>
      <Button size="small" danger disabled={!selectedID || selectedID === flow.id} onClick={() => { onChange(removeFlowNode(flow, selectedID)); setSelectedID(flow.id); }}>删除节点</Button>
      <Button size="small" onClick={() => onChange(undefined)}>恢复步骤表执行</Button>
    </Space>
    <div className="flow-editor-layout">
      <section className="flow-editor-tree" aria-label="流程树"><Text strong>流程结构</Text><Tree defaultExpandAll blockNode selectedKeys={[selectedID || flow.id]} onSelect={(keys) => setSelectedID(String(keys[0] || flow.id))} treeData={flowTreeData(flow)} /></section>
      <section className="flow-editor-properties" aria-label="节点属性"><Text strong>节点属性</Text>{selected ? <Space direction="vertical" size={8} style={{ width: "100%" }}>
        <Input addonBefore="名称" value={selected.name} onChange={(event) => patchSelected({ name: event.target.value })} />
        <Select value={selected.kind} options={FLOW_NODE_KIND_OPTIONS} onChange={(kind) => patchSelected({ kind: kind as RealBusinessFlowNode["kind"] })} />
        <Switch checked={selected.enabled} checkedChildren="启用" unCheckedChildren="禁用" onChange={(enabled) => patchSelected({ enabled })} />
        {selected.kind === "action" ? <Select value={String((selected.action as { interface_id?: string } | undefined)?.interface_id || "")} options={actionOptions} placeholder="选择接口动作" onChange={(interface_id) => patchSelected({ action: { interface_id } })} /> : null}
        {selected.kind === "condition" ? <Input addonBefore="条件" value={selected.condition || ""} onChange={(event) => patchSelected({ condition: event.target.value })} placeholder="变量名 == 值" /> : null}
        {selected.kind === "wait" ? <InputNumber min={0} value={selected.waitSec || 0} onChange={(waitSec) => patchSelected({ waitSec: Number(waitSec || 0) })} addonAfter="秒" /> : null}
        {selected.kind === "loop" ? <InputNumber min={1} value={selected.loop?.count || 1} onChange={(count) => patchSelected({ loop: { ...selected.loop, count: Number(count || 1) } })} addonAfter="轮" /> : null}
      </Space> : <Text type="secondary">请选择流程节点。</Text>}</section>
    </div>
    <Collapse className="flow-json-collapse" size="small" items={[{ key: "json", label: "高级配置（JSON）", children: <Input.TextArea key={flow.id} autoSize={{ minRows: 12, maxRows: 28 }} defaultValue={JSON.stringify(flow, null, 2)} onBlur={(event) => { try { onChange(JSON.parse(event.target.value)); message.success("流程树已更新"); } catch { message.error("流程 JSON 格式错误"); } }} /> }]} />
  </Space>;
}

function ResizableHeaderCell({ width, onResize, ...props }: any) {
  if (!width) return <th {...props} />;
  return (
    <Resizable width={width} height={0} handle={<span className="react-resizable-handle" onClick={(event) => event.stopPropagation()} />} onResize={onResize} draggableOpts={{ enableUserSelectHack: false }}>
      <th {...props} />
    </Resizable>
  );
}

function HelpTip({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <Tooltip trigger={["hover", "click"]} title={title}>
      <Text
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 18,
          height: 18,
          borderRadius: 9,
          border: "1px solid #d9d9d9",
          color: "#1677ff",
          fontSize: 12,
          cursor: "help",
          userSelect: "none"
        }}
      >
        {children || "?"}
      </Text>
    </Tooltip>
  );
}

function SectionTitle({ title, help }: { title: string; help?: ReactNode }) {
  return (
    <Space size={6}>
      <Text strong>{title}</Text>
      {help ? <HelpTip title={help} /> : null}
    </Space>
  );
}

function RunDomainLabel({ title, desc }: { title: string; desc: string }) {
  return (
    <Space direction="vertical" size={0} style={{ minWidth: 118, lineHeight: 1.2 }}>
      <Text strong>{title}</Text>
      <Text type="secondary" style={{ fontSize: 12 }}>{desc}</Text>
    </Space>
  );
}

function requestUrlFromFailureSample(item: any): string {
  const request = item?.request;
  if (!request) return "";
  if (typeof request === "string") {
    try {
      const parsed = JSON.parse(request);
      return parsed?.url || "";
    } catch {
      const match = request.match(/https?:\/\/[^\s"'}]+/);
      return match?.[0] || "";
    }
  }
  return request?.url || "";
}

function compactMixedFailureSamples(samples: any[], limit = 100) {
  const byKey = new Map<string, any>();
  for (const raw of samples || []) {
    const item = raw || {};
    const key = [
      item.stage || "business",
      item.user || "",
      item.interface || item.scenario || "",
      requestUrlFromFailureSample(item),
      item.error_type || "",
      item.error_msg || ""
    ].join("\u0000");
    const current = byKey.get(key);
    if (!current || (!current.namespace && item.namespace) || (!current.output_dir && item.output_dir)) {
      byKey.set(key, item);
    }
  }
  return [...byKey.values()].slice(0, limit);
}

function mixedJobErrorDetail(job: { label?: string; status?: string; error?: string; summary?: any }) {
  const summary = job.summary || {};
  const top = Array.isArray(summary.failure_top) ? summary.failure_top : [];
  const sample = compactMixedFailureSamples([
    ...(Array.isArray(summary.failure_samples) ? summary.failure_samples : []),
    ...(Array.isArray(summary.business?.failure_samples) ? summary.business.failure_samples : [])
  ], 1)[0];
  const topText = top.slice(0, 3).map((item: any) => `${item.stage || "-"}:${item.reason || "-"}(${Number(item.count || 0)})`).join("；");
  if (sample) {
    const url = requestUrlFromFailureSample(sample);
    const who = [sample.user, sample.namespace].filter(Boolean).join("/");
    const msg = sample.error_msg || sample.error_type || "失败样本未返回错误信息";
    return `${topText || job.error || job.status || "失败"}；样本 ${who || "-"} ${sample.interface || sample.scenario || "-"}${url ? ` ${url}` : ""}: ${msg}`;
  }
  return topText || summary.error || job.error || job.status || "-";
}

type ViewKey = "seed" | "environment" | "interfaces" | "scenario" | "run" | "result" | "report" | "agents" | "history";
type NavKey =
  | ViewKey
  | "loadEnv"
  | "assets"
  | "assetControlInterfaces"
  | "assetControlScenarios"
  | "assetBusinessInterfaces"
  | "assetBusinessScenarios"
  | "runControl"
  | "runBusiness"
  | "runWireguard"
  | "runTunnel"
  | "runComposite"
  | "resultScenario"
  | "resultControl"
  | "resultBusiness"
  | "resultTunnel"
  | "resultRaw";
type ResultSubView = "scenario" | "control" | "business" | "tunnel" | "raw";
type RunDomain = "env" | "control" | "business" | "wireguard" | "tunnel" | "composite";
type ControlWorkStep = "interfaces" | "scenarios" | "execution" | "status";
type BusinessWorkStep = "interfaces" | "scenarios" | "execution" | "status";
type ClientWorkStep = "context" | "pool" | "business";
type TunnelWorkStep = "topology" | "execution";
type CompositeWorkStep = "scenario" | "load" | "acceptance" | "status";
type AssetMode = "none" | "controlInterfaces" | "controlScenarios" | "businessInterfaces" | "businessScenarios";
const APP_VERSION_LABEL = "V2.0.0";
const DEFAULT_USERS_CSV_PATH = "samples/users_base_info.csv";
const DEFAULT_PUBLIC_KEY = "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=";
const DEFAULT_WIREGUARD_PEER_PUBLIC_KEY = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=";
const DEFAULT_SEED_ADMIN_BASE_URL = "https://192.168.91.249:65443";
const EXPECTED_AGENT_VERSION = "0.4.48";

type BuildInfo = {
  generated_at?: string;
  git_commit?: string;
  build_id?: string;
};

const CSV_CACHE_KEY = "quic-loader.csv-cache.v1";
const HISTORY_BASELINE_KEY = "quic-loader.history-baseline.v1";

function loadCsvCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CSV_CACHE_KEY) || "{}");
    return {
      content: String(cached.content || ""),
      name: String(cached.name || ""),
      source: String(cached.source || "")
    };
  } catch {
    return { content: "", name: "", source: "" };
  }
}

function extractCsvDeviceFingerprints(csvText: string): string[] {
  const lines = csvText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim());
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((item) => item.trim().toLowerCase());
  const candidates = ["devfp", "dev_fp", "devicefingerprint", "device_fingerprint", "fingerprint", "devid", "dev_id"];
  const indexes = headers
    .map((header, index) => candidates.includes(header) ? index : -1)
    .filter((index) => index >= 0);
  if (!indexes.length) return [];
  const values = new Set<string>();
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    for (const index of indexes) {
      const value = String(cols[index] || "").trim();
      if (value) values.add(value);
    }
  }
  return Array.from(values);
}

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
  started_at?: string;
  finished_at?: string;
  summary_source?: string;
  summary?: any;
  iperf3_client_log?: string;
  iperf3_client_log_path?: string;
  iperf3_client_log_truncated?: boolean;
};

type RemoteJobFileResponse = {
  job_id: string;
  name: string;
  path: string;
  content: string;
  truncated?: boolean;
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

type BusinessLoadPhase = {
  name: string;
  durationSec: number;
  duration: string;
  concurrency: number;
  rps: number;
  scenarioIds: string[];
  scenarioAssignments: ScenarioAssignment[];
};

type ReadinessRow = {
  key: string;
  level: "ok" | "warn" | "block";
  domain: string;
  item: string;
  detail: string;
  action: string;
};

type TunnelSampleRow = TunnelSummary & {
  key: string;
  sampledAt: string;
  status: string;
  final?: boolean;
  jobId?: string;
};

type WireGuardClientHealthRow = {
  key: string;
  agent: string;
  index: number;
  namespace: string;
  interface: string;
  username?: string;
  address?: string;
  endpoint?: string;
  allowedIps?: string;
  observedRoutes?: string[];
  namespaceExists?: boolean;
  interfaceExists?: boolean;
  addressConfigured?: boolean;
  routesConfigured?: number;
  peerConfigured?: boolean;
  latestHandshakeAgeSec?: number;
  transferRxBytes?: number;
  transferTxBytes?: number;
  ready?: boolean;
  warnings?: string[];
  error?: string;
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

async function readDesktopCsvPreview(csvPath: string): Promise<{ path: string; content: string; row_count: number; truncated: boolean } | null> {
  if (!(window as any).__TAURI_INTERNALS__ || !csvPath.trim()) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke("read_csv_preview", { csvPath });
}

function fileNameFromPath(path: string): string {
  const p = path.replace(/\\/g, "/");
  const parts = p.split("/");
  return parts[parts.length - 1] || "users.csv";
}

function displayPath(path: string): string {
  return String(path || "").replace(/^\\\\\?\\/, "");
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

function normalizeBusinessP95ForDisplay(value: unknown): number {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // 30s is the common request-timeout sentinel. Treat it as a failure signal,
  // not as a real latency percentile in the business-facing result view.
  if (n >= 30000) return 0;
  return n;
}

function deltaNumber(value: unknown, baseline?: unknown): number | null {
  if (baseline === undefined || baseline === null) return null;
  const n = Number(value || 0);
  const b = Number(baseline || 0);
  if (!Number.isFinite(n) || !Number.isFinite(b)) return null;
  return n - b;
}

function signedNumber(value: number, digits = 2): string {
  const fixed = fixedNumber(value, digits);
  return value > 0 ? `+${fixed}` : fixed;
}

function roundNumber(value: unknown, digits = 3): number {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Number(n.toFixed(digits)) : 0;
}

function mixedReadyDiagnostics(summary: any): ReadyDiagnosticsSummary | null {
  const value = summary?.ready_diagnostics || summary?.metric_model?.ready_diagnostics;
  return value && typeof value === "object" ? value as ReadyDiagnosticsSummary : null;
}

function realBusinessScenarioMetrics(summary: any): RealBusinessScenarioMetric[] {
  const metricModel = summary?.metric_model || {};
  const journeys = Array.isArray(metricModel.journey_metrics) ? metricModel.journey_metrics : [];
  const elapsedSec = Math.max(1, Number(summary?.elapsed_sec || 1));
  if (journeys.length) {
    return journeys.map((item: any) => {
      const completed = Number(item.completed || 0);
      const failed = Number(item.failed || 0);
      const total = completed + failed;
      return {
        scenarioId: String(item.journeyId || item.scenarioId || item.id || item.name || ""),
        scenarioName: String(item.name || item.scenarioName || item.journeyId || "-"),
        scenarioTps: Number(item.tps || item.scenarioTps || (completed > 0 ? completed / elapsedSec : 0)),
        completed,
        success: completed,
        failed,
        successRate: total > 0 ? completed / total : 0,
        avgMs: Number(item.avgMs || item.avg_ms || 0),
        p95Ms: normalizeBusinessP95ForDisplay(Number(item.p95Ms || item.p95_ms || 0)),
        p99Ms: normalizeBusinessP95ForDisplay(Number(item.p99Ms || item.p99_ms || 0))
      };
    });
  }
  const rows = Array.isArray(summary?.scenario_results) ? summary.scenario_results : [];
  return rows.map((item: any, index: number) => {
    const completed = Number(item.completed_users || 0);
    const failed = Number(item.failed_users || 0);
    const total = completed + failed;
    return {
      scenarioId: String(item.scenario_id || `scenario-${index}`),
      scenarioName: String(item.scenario_name || item.scenario_id || "-"),
      scenarioTps: Number(item.scenario_tps || item.scenarioTps || (completed > 0 ? completed / elapsedSec : 0)),
      completed,
      success: completed,
      failed,
      successRate: total > 0 ? completed / total : 0,
      avgMs: Number(item.avg_ms || item.business?.avg_ms || 0),
      p95Ms: normalizeBusinessP95ForDisplay(Number(item.p95_ms || item.business?.p95_ms || 0)),
      p99Ms: normalizeBusinessP95ForDisplay(Number(item.p99_ms || item.business?.p99_ms || 0))
    };
  });
}

function secondsBetween(start?: string, end?: string): number {
  if (!start) return 0;
  const startMs = new Date(start).getTime();
  const endMs = end ? new Date(end).getTime() : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 0;
  return Math.floor((endMs - startMs) / 1000);
}

function formatDurationSec(value: unknown): string {
  const total = Math.max(0, Math.floor(Number(value || 0)));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return min > 0 ? `${min}分${sec.toString().padStart(2, "0")}秒` : `${sec}秒`;
}

function jobsTimingText(jobs: Array<{ status: string; startedAt?: string; finishedAt?: string; durationSec?: number }>): string {
  if (!jobs.length) return "未启动";
  const runningJobs = jobs.filter((job) => !isTerminalJobStatus(job.status));
  const source = runningJobs.length ? runningJobs : jobs;
  const elapsed = Math.max(...source.map((job) => secondsBetween(job.startedAt, job.finishedAt)), 0);
  const durations = source.map((job) => Number(job.durationSec || 0)).filter((item) => item > 0);
  const duration = durations.length ? Math.max(...durations) : 0;
  const remaining = runningJobs.length && duration > 0 ? Math.max(0, duration - elapsed) : 0;
  return duration > 0
    ? `已运行 ${formatDurationSec(elapsed)} / 计划 ${formatDurationSec(duration)}${runningJobs.length ? `，剩余 ${formatDurationSec(remaining)}` : "，已结束"}`
    : `已运行 ${formatDurationSec(elapsed)}`;
}

function valueWithDelta(value: unknown, baseline?: unknown, unit = "", digits = 2): string {
  const current = `${fixedNumber(value, digits)}${unit}`;
  const delta = deltaNumber(value, baseline);
  if (delta === null) return current;
  return `${current} (${signedNumber(delta, digits)}${unit})`;
}

function latencyPercentileText(row?: { fail?: number; latencyPercentilesHidden?: boolean }, value?: unknown): ReactNode {
  if (!row) return "-";
  if (row.latencyPercentilesHidden && Number(value || 0) <= 0) {
    return <Text type="secondary">-（成功样本不足）</Text>;
  }
  const n = Number(value || 0);
  return n > 0 ? fixedNumber(n) : "-";
}

function agentHostName(agent: Agent): string {
  if (agent.host) return agent.host;
  try {
    return new URL(agent.base_url || "").hostname;
  } catch {
    return String(agent.id || "").split(":")[0] || "";
  }
}

function agentDisplayName(agent: Agent): string {
  return agent.display_name?.trim() || agentHostName(agent) || agent.name || agent.label || agent.id || "-";
}

function agentResourceText(agent: Agent): string {
  const cpu = agent.cpu_num ? `${agent.cpu_num}核` : "";
  const mem = agent.mem_alloc_mb ? `${fixedNumber(agent.mem_alloc_mb, 0)}MB` : "";
  return [cpu, mem].filter(Boolean).join(" / ") || "-";
}

type SSHAgentForm = {
  key: string;
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  privateKey: string;
  localPort: number;
  remoteAgentHost: string;
  remoteAgentPort: number;
  installDir: string;
  ensureAgent: boolean;
  uploadBundle: boolean;
  autoReconnect: boolean;
};

function newSSHAgentForm(): SSHAgentForm {
  return {
    key: `ssh-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: "",
    host: "",
    port: 22,
    user: "",
    password: "",
    privateKey: "",
    localPort: 0,
    remoteAgentHost: "127.0.0.1",
    remoteAgentPort: 18080,
    installDir: "$HOME/quic-remote",
    ensureAgent: true,
    uploadBundle: true,
    autoReconnect: true
  };
}

function agentStatusTag(status?: string) {
  if (status === "online") return <Tag color="green">在线</Tag>;
  if (status === "offline") return <Tag color="red">离线</Tag>;
  return <Tag color="orange">{status || "未知"}</Tag>;
}

function capabilityTag(ok: boolean | undefined, readyText: string, missingText: string, warn = false) {
  if (ok) return <Tag color="green">{readyText}</Tag>;
  return <Tag color={warn ? "orange" : "red"}>{missingText}</Tag>;
}

const REAL_BUSINESS_STEP_TYPE_LABELS: Record<RealBusinessScenarioStep["type"], string> = {
  control: "控制动作",
  client: "客户端动作",
  business: "业务动作",
  wait: "等待动作",
  cleanup: "清理动作",
  custom: "自定义动作",
  system: "系统动作"
};

const REAL_BUSINESS_ACTION_LABELS: Record<RealBusinessScenarioStep["action"], string> = {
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

const REAL_BUSINESS_STEP_TYPE_OPTIONS = [
  { label: "控制动作", value: "control" },
  { label: "客户端动作", value: "client" },
  { label: "业务访问", value: "business" }
];

const REAL_BUSINESS_JOURNEY_MODE_OPTIONS = [
  { label: "长在线场景", value: "long_lived" },
  { label: "短事务场景", value: "transactional" },
  { label: "混合场景", value: "hybrid" }
];

const REAL_BUSINESS_PHASE_OPTIONS = [
  { label: "初始化", value: "init" },
  { label: "在线保持", value: "online" },
  { label: "业务访问", value: "business" },
  { label: "退出清理", value: "cleanup" }
];

const REAL_BUSINESS_RUN_MODE_OPTIONS = [
  { label: "执行一次", value: "once" },
  { label: "等待达成", value: "wait_until" },
  { label: "周期执行", value: "interval" },
  { label: "持续执行", value: "continuous" },
  { label: "退出执行", value: "on_exit" },
  { label: "延迟执行", value: "delay" }
];

const REAL_BUSINESS_FAILURE_POLICY_OPTIONS = [
  { label: "继续执行", value: "continue" },
  { label: "停止该用户", value: "stop_user" },
  { label: "标记失败继续", value: "mark_failed_continue" },
  { label: "重试后停止", value: "retry_then_stop" },
  { label: "重试后继续", value: "retry_then_continue" }
];

const REAL_BUSINESS_RETRY_BACKOFF_OPTIONS = [
  { label: "固定间隔", value: "fixed" },
  { label: "线性退避", value: "linear" },
  { label: "指数退避", value: "exponential" }
];

const CLIENT_ACTION_OPTIONS = [
  { label: "创建 namespace 客户端", value: "create_namespace_client" },
  { label: "等待隧道就绪", value: "wait_ready" },
  { label: "断开并清理 namespace", value: "cleanup_client" }
];

function realBusinessPhaseOptionsForStep(step: RealBusinessScenarioStep) {
  if (step.type === "business" || step.action === "business_access") return [{ label: "业务访问", value: "business" }];
  if (step.action === "refresh_token" || step.action === "app_list") return [{ label: "在线保持", value: "online" }];
  if (step.action === "logout" || step.action === "cleanup_client") return [{ label: "退出清理", value: "cleanup" }];
  return [
    { label: "初始化", value: "init" },
    { label: "在线保持", value: "online" }
  ];
}

function realBusinessStageForAction(action: RealBusinessScenarioStep["action"]) {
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

function normalizeRealBusinessStepForType(step: RealBusinessScenarioStep, type: RealBusinessScenarioStep["type"], index: number): RealBusinessScenarioStep {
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

function realBusinessStepTypeColor(type: RealBusinessScenarioStep["type"]): string {
  if (type === "control") return "blue";
  if (type === "client") return "purple";
  if (type === "business") return "green";
  if (type === "wait") return "orange";
  if (type === "cleanup") return "red";
  if (type === "custom") return "cyan";
  return "default";
}

function newRealBusinessStep(action: RealBusinessScenarioStep["action"], index: number): RealBusinessScenarioStep {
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
    config: action === "business_access" ? { businessRefKind: "scenario", businessScenarioIds: ["business-default"] } : action === "create_client" ? { clientActionId: "create_namespace_client" } : action === "refresh_token" || action === "app_list" ? { controlRefKind: "scenario", controlScenarioId: defaultAssetId, intervalSec: 60 } : action === "cleanup_client" ? {} : { controlRefKind: "scenario", controlScenarioId: defaultAssetId }
  };
}

const REAL_BUSINESS_INITIAL_VARS = [
  "csvRow",
  "username",
  "password",
  "devId",
  "ipPrivate",
  "ipPublic",
  "agentVersion"
];

const REAL_BUSINESS_DEFAULT_INPUTS: Record<RealBusinessScenarioStep["action"], string[]> = {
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

const REAL_BUSINESS_DEFAULT_OUTPUTS: Record<RealBusinessScenarioStep["action"], string[]> = {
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

function inferControlActionFromAsset(id: string, name = ""): RealBusinessScenarioStep["action"] {
  const text = `${id} ${name}`.toLowerCase();
  if (text.includes("logout") || text.includes("登出") || text.includes("退出")) return "logout";
  if (text.includes("refresh")) return "refresh_token";
  if (text.includes("applist") || text.includes("app_list") || text.includes("应用列表")) return "app_list";
  if (text.includes("accesspolicy") || text.includes("access_policy") || text.includes("策略")) return "access_policy";
  if (text.includes("device")) return "device_report";
  return "login";
}

function uniqueRealBusinessVars(values: string[]): string[] {
  return Array.from(new Set(values.map((item) => String(item || "").trim()).filter(Boolean)));
}

function effectiveRealBusinessInputs(step: RealBusinessScenarioStep): string[] {
  return uniqueRealBusinessVars([...(REAL_BUSINESS_DEFAULT_INPUTS[step.action] || []), ...(step.inputVars || [])]);
}

function effectiveRealBusinessOutputs(step: RealBusinessScenarioStep): string[] {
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

function realBusinessAssetOutputVars(step: RealBusinessScenarioStep, model: AppModel): string[] {
  if (step.type === "control") return controlStepAssetOutputVars(step, model.scenarios, model.templates);
  if (step.type === "business") return businessStepAssetOutputVars(step, model.business);
  return [];
}

function effectiveRealBusinessOutputsWithAssets(step: RealBusinessScenarioStep, model: AppModel): string[] {
  return uniqueRealBusinessVars([...effectiveRealBusinessOutputs(step), ...realBusinessAssetOutputVars(step, model)]);
}

function analyzeRealBusinessScenarioDependencies(scenario: RealBusinessScenario, model: AppModel): Array<{ scenarioId: string; scenarioName: string; stepId: string; stepName: string; index: number; missing: string[] }> {
  const available = new Set(REAL_BUSINESS_INITIAL_VARS);
  const issues: Array<{ scenarioId: string; scenarioName: string; stepId: string; stepName: string; index: number; missing: string[] }> = [];
  (scenario.steps || []).filter((step) => step.enabled).forEach((step, index) => {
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

function agentVersionAtLeast(version: string, expected: string) {
  const parse = (value: string) => value.trim().replace(/^v/i, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const actualParts = parse(version);
  const expectedParts = parse(expected);
  const size = Math.max(actualParts.length, expectedParts.length);
  for (let index = 0; index < size; index += 1) {
    const actual = actualParts[index] || 0;
    const required = expectedParts[index] || 0;
    if (actual !== required) return actual > required;
  }
  return true;
}

function agentVersionState(version?: string) {
  if (!version) return { status: "unknown", label: "版本未知", color: "orange" };
  if (agentVersionAtLeast(version, EXPECTED_AGENT_VERSION)) return { status: "latest", label: "已最新", color: "green" };
  return { status: "updatable", label: "可更新", color: "blue" };
}

function agentUpdateState(agent: Pick<Agent, "version" | "update_available">) {
  if (agent.update_available) return { status: "updatable", label: "需更新", color: "gold" };
  return agentVersionState(agent.version);
}

function agentBuildRevisionLabel(agent: Pick<Agent, "bundle_revision" | "bundle_built_at">) {
  const revision = String(agent.bundle_revision || "").trim();
  if (!revision) return "构建修订未知";
  const builtAt = String(agent.bundle_built_at || "").trim();
  return `构建 ${revision.slice(0, 8)}${builtAt ? ` | ${builtAt}` : ""}`;
}

function hasRealBusinessAgentCapability(agent: Pick<Agent, "version" | "mixed_journey" | "real_business">) {
  return agent.version === EXPECTED_AGENT_VERSION && agent.mixed_journey === true && agent.real_business === true;
}

function validateWireGuardContextContent(content: string): string | null {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const seenPrivate = new Map<string, number>();
  const seenPublic = new Map<string, number>();
  for (let i = 0; i < lines.length; i += 1) {
    let item: any;
    try {
      item = JSON.parse(lines[i]);
    } catch {
      return `user_contexts.jsonl 第 ${i + 1} 行不是有效 JSON`;
    }
    const privateKey = String(item?.wireguard?.private_key || item?.control?.wireguard_private_key || item?.control?.private_key || "").trim();
    const publicKey = String(item?.wireguard?.public_key || item?.control?.wireguard_public_key || item?.control?.public_key || "").trim();
    if (privateKey) {
      const prev = seenPrivate.get(privateKey);
      if (prev) return `user_contexts.jsonl 第 ${i + 1} 行 private_key 与第 ${prev} 行重复，请使用最新控制层任务刷新上下文缓存`;
      seenPrivate.set(privateKey, i + 1);
    }
    if (publicKey) {
      const prev = seenPublic.get(publicKey);
      if (prev) return `user_contexts.jsonl 第 ${i + 1} 行 public_key 与第 ${prev} 行重复，请使用最新控制层任务刷新上下文缓存`;
      seenPublic.set(publicKey, i + 1);
    }
  }
  return null;
}

type WireGuardContextStats = {
  rows: number;
  uniquePrivateKeys: number;
  uniquePublicKeys: number;
  allowedIpCount: number;
  allowedIps: string[];
  firstAllowedIps: string[];
};

function wireGuardValue(item: any, keys: string[]): any {
  for (const key of keys) {
    const value = item?.wireguard?.[key] ?? item?.control?.[key] ?? item?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return "";
}

function splitWireGuardAllowedIps(value: any): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

function splitWireGuardContextLines(content: string): string[] {
  return content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function mergeWireGuardContextContents(contents: string[]) {
  const lines: string[] = [];
  const seenPrivateKeys = new Set<string>();
  const seenPublicKeys = new Set<string>();
  let duplicatePrivateKeys = 0;
  let duplicatePublicKeys = 0;
  let skippedRows = 0;
  for (const content of contents) {
    for (const line of splitWireGuardContextLines(content)) {
      try {
        const item = JSON.parse(line);
        const privateKey = String(wireGuardValue(item, ["private_key", "wireguard_private_key"])).trim();
        const publicKey = String(wireGuardValue(item, ["public_key", "wireguard_public_key"])).trim();
        const duplicatePrivate = Boolean(privateKey && seenPrivateKeys.has(privateKey));
        const duplicatePublic = Boolean(publicKey && seenPublicKeys.has(publicKey));
        if (duplicatePrivate || duplicatePublic) {
          skippedRows += 1;
          if (duplicatePrivate) duplicatePrivateKeys += 1;
          if (duplicatePublic) duplicatePublicKeys += 1;
          continue;
        }
        if (privateKey) seenPrivateKeys.add(privateKey);
        if (publicKey) seenPublicKeys.add(publicKey);
      } catch {
        // Keep malformed records so the existing validation can identify the source line.
      }
      lines.push(line);
    }
  }
  return {
    content: lines.length ? `${lines.join("\n")}\n` : "",
    skippedRows,
    duplicatePrivateKeys,
    duplicatePublicKeys
  };
}

function sliceWireGuardContextContent(content: string, start: number, count: number): string {
  const lines = splitWireGuardContextLines(content);
  const selected = lines.slice(Math.max(0, start), Math.max(0, start) + Math.max(0, count));
  return selected.length ? `${selected.join("\n")}\n` : "";
}

function summarizeWireGuardContextContent(content: string): WireGuardContextStats {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const privateKeys = new Set<string>();
  const publicKeys = new Set<string>();
  const allowedIps = new Set<string>();
  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      const privateKey = String(wireGuardValue(item, ["private_key", "wireguard_private_key"])).trim();
      const publicKey = String(wireGuardValue(item, ["public_key", "wireguard_public_key"])).trim();
      if (privateKey) privateKeys.add(privateKey);
      if (publicKey) publicKeys.add(publicKey);
      splitWireGuardAllowedIps(wireGuardValue(item, ["allowed_ips", "wireguard_allowed_ips", "wg_allowed_ips", "allowIps"])).forEach((ip) => allowedIps.add(ip));
    } catch {
      // Validation reports malformed lines before start; stats simply skips them.
    }
  }
  return {
    rows: lines.length,
    uniquePrivateKeys: privateKeys.size,
    uniquePublicKeys: publicKeys.size,
    allowedIpCount: allowedIps.size,
    allowedIps: Array.from(allowedIps),
    firstAllowedIps: Array.from(allowedIps).slice(0, 8)
  };
}

function extractBusinessTargetHosts(content: string): string[] {
  const hosts = new Set<string>();
  if (!content) return [];
  try {
    const parsed = JSON.parse(content);
    for (const item of Array.isArray(parsed?.interfaces) ? parsed.interfaces : []) {
      const url = String(item?.url || "").trim();
      if (!url) continue;
      try {
        const host = new URL(url).hostname.trim();
        if (host) hosts.add(host);
      } catch {
        const match = url.match(/^(?:https?:\/\/)?([^/:?#\s]+)/i);
        if (match?.[1]) hosts.add(match[1].trim());
      }
    }
  } catch {
    return [];
  }
  return Array.from(hosts);
}

function normalizeWireGuardAllowedIp(value: string): string {
  return String(value || "").trim().split("/")[0];
}

type HistoryCompareRow = {
  key: string;
  id: string;
  name: string;
  status: string;
  mode: string;
  startedAt: string;
  durationSec: number;
  concurrency: number;
  scenarios: string;
  agents: string;
  controlSamples: number;
  controlTps: number;
  controlP95: number;
  controlP99: number;
  controlErrorRate: number;
  businessTotal: number;
  businessSuccessRate: number;
  businessRps: number;
  businessDownloadMbps: number;
  businessUploadMbps: number;
  businessMaxConnections: number;
  wireGuardReady: number;
  wireGuardTotal: number;
  tunnelSamples: number;
  tunnelMaxRxMbps: number;
  tunnelMaxLossPercent: number;
};

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function markdownCell(value: unknown): string {
  const text = String(value ?? "-").replace(/\r?\n/g, "<br>").replace(/\|/g, "\\|").trim();
  return text || "-";
}

function markdownTable(headers: string[], rows: unknown[][]): string {
  if (!rows.length) return "_无数据_";
  return [
    `| ${headers.map(markdownCell).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`)
  ].join("\n");
}

function historyAgentLabels(record: RunHistoryRecord): string {
  const labels = [
    ...(record.jobs || []).map((job) => job.label || job.agentId),
    ...(record.businessJobs || []).map((job) => job.label || job.agentId),
    ...(record.wireGuardClientsJobs || []).map((job) => job.label || job.agentId),
    ...(record.tunnelJobs || []).map((job) => job.label || job.agentId)
  ].filter(Boolean);
  return [...new Set(labels)].join(", ") || "-";
}

function historyWireGuardCounts(record: RunHistoryRecord) {
  const clients = (record.wireGuardClientsJobs || []).flatMap((job) => (
    Array.isArray(job.summary?.health_clients) ? job.summary.health_clients : []
  ));
  return {
    total: clients.length,
    ready: clients.filter((item: any) => Boolean(item?.ready)).length
  };
}

function historyTunnelMetrics(record: RunHistoryRecord) {
  const rows = (record.tunnelSamples?.length ? record.tunnelSamples : record.tunnelSummaries) || [];
  return {
    samples: rows.length,
    maxRx: Math.max(0, ...rows.map((row) => Number(row.receivedMbps || 0))),
    maxLoss: Math.max(0, ...rows.map((row) => Number(row.lossPercent || 0)))
  };
}

function buildHistoryCompareRow(record: RunHistoryRecord): HistoryCompareRow {
  const overall = record.rows.find((row) => row.label === "overall") || record.rows[0];
  const business = businessOverview(record.businessSummary);
  const wg = historyWireGuardCounts(record);
  const tunnel = historyTunnelMetrics(record);
  return {
    key: record.id,
    id: record.id,
    name: record.name || record.id,
    status: record.status || "-",
    mode: record.mode || "-",
    startedAt: record.startedAt,
    durationSec: Number(record.run?.durationSec || 0),
    concurrency: Number(record.run?.concurrency || 0),
    scenarios: (record.scenarioNames || []).join(", ") || "-",
    agents: historyAgentLabels(record),
    controlSamples: Number(overall?.samples || 0),
    controlTps: Number(overall?.tps || 0),
    controlP95: Number(overall?.p95 || 0),
    controlP99: Number(overall?.p99 || 0),
    controlErrorRate: Number(overall?.errorRate || 0),
    businessTotal: business.total,
    businessSuccessRate: business.successRate * 100,
    businessRps: business.rps,
    businessDownloadMbps: business.downloadMbps,
    businessUploadMbps: business.uploadMbps,
    businessMaxConnections: Number(business.capacity?.max_business_tcp_tls_connections || 0),
    wireGuardReady: wg.ready,
    wireGuardTotal: wg.total,
    tunnelSamples: tunnel.samples,
    tunnelMaxRxMbps: tunnel.maxRx,
    tunnelMaxLossPercent: tunnel.maxLoss
  };
}

function buildHistoryCompareCsv(rows: HistoryCompareRow[], baseline?: HistoryCompareRow): string {
  const headers = [
    "task_id", "name", "is_baseline", "status", "mode", "started_at", "duration_sec", "concurrency", "scenarios", "agents",
    "control_samples", "control_tps", "control_tps_delta_vs_baseline", "control_p95_ms", "control_p95_delta_vs_baseline", "control_p99_ms", "control_error_rate_percent",
    "business_total", "business_success_rate_percent", "business_rps", "business_rps_delta_vs_baseline", "business_download_mbps", "business_download_delta_vs_baseline", "business_upload_mbps", "business_max_connections",
    "wireguard_ready", "wireguard_total", "tunnel_samples", "tunnel_max_rx_mbps", "tunnel_rx_delta_vs_baseline", "tunnel_max_loss_percent"
  ];
  const body = rows.map((row) => [
    row.id, row.name, baseline?.id === row.id ? "true" : "false", row.status, row.mode, row.startedAt, row.durationSec, row.concurrency, row.scenarios, row.agents,
    row.controlSamples, fixedNumber(row.controlTps), baseline ? fixedNumber(deltaNumber(row.controlTps, baseline.controlTps)) : "", fixedNumber(row.controlP95), baseline ? fixedNumber(deltaNumber(row.controlP95, baseline.controlP95)) : "", fixedNumber(row.controlP99), fixedNumber(row.controlErrorRate),
    row.businessTotal, fixedNumber(row.businessSuccessRate), fixedNumber(row.businessRps), baseline ? fixedNumber(deltaNumber(row.businessRps, baseline.businessRps)) : "", fixedNumber(row.businessDownloadMbps), baseline ? fixedNumber(deltaNumber(row.businessDownloadMbps, baseline.businessDownloadMbps)) : "", fixedNumber(row.businessUploadMbps), row.businessMaxConnections,
    row.wireGuardReady, row.wireGuardTotal, row.tunnelSamples, fixedNumber(row.tunnelMaxRxMbps), baseline ? fixedNumber(deltaNumber(row.tunnelMaxRxMbps, baseline.tunnelMaxRxMbps)) : "", fixedNumber(row.tunnelMaxLossPercent, 3)
  ].map(csvCell).join(","));
  return [headers.join(","), ...body].join("\n");
}

function buildHistoryCompareMarkdown(rows: HistoryCompareRow[], baseline?: HistoryCompareRow): string {
  const generatedAt = new Date().toLocaleString();
  const bestControl = rows.reduce((best, row) => row.controlTps > best.controlTps ? row : best, rows[0]);
  const bestBusiness = rows.reduce((best, row) => row.businessRps > best.businessRps ? row : best, rows[0]);
  const bestTunnel = rows.reduce((best, row) => row.tunnelMaxRxMbps > best.tunnelMaxRxMbps ? row : best, rows[0]);
  return [
    "# SDP 压测历史任务对比",
    `生成时间：${generatedAt}`,
    "",
    "## 对比结论",
    baseline ? `- 基线任务：${baseline.name}，开始时间 ${baseline.startedAt}。` : "- 未设置基线，本报告只做横向排名，不输出回归差值判断。",
    `- 控制层最高 TPS：${bestControl?.name || "-"}，${fixedNumber(bestControl?.controlTps)} TPS，P95 ${fixedNumber(bestControl?.controlP95)}ms。`,
    `- 业务层最高 RPS：${bestBusiness?.name || "-"}，${fixedNumber(bestBusiness?.businessRps)} RPS，成功率 ${fixedNumber(bestBusiness?.businessSuccessRate)}%。`,
    `- 隧道最高接收吞吐：${bestTunnel?.name || "-"}，${fixedNumber(bestTunnel?.tunnelMaxRxMbps)} Mbps。`,
    "",
    "## 对比明细",
    markdownTable(
      ["任务", "基线", "状态", "开始时间", "场景", "并发", "控制TPS/P95/错误率", "业务RPS/成功率/下载", "WG Ready", "隧道RX/丢包"],
      rows.map((row) => [
        row.name,
        baseline?.id === row.id ? "是" : "否",
        row.status,
        row.startedAt,
        row.scenarios,
        row.concurrency,
        `${valueWithDelta(row.controlTps, baseline?.controlTps)} / ${valueWithDelta(row.controlP95, baseline?.controlP95, "ms")} / ${fixedNumber(row.controlErrorRate)}%`,
        `${valueWithDelta(row.businessRps, baseline?.businessRps)} / ${fixedNumber(row.businessSuccessRate)}% / ${valueWithDelta(row.businessDownloadMbps, baseline?.businessDownloadMbps, "Mbps")}`,
        `${row.wireGuardReady}/${row.wireGuardTotal}`,
        `${valueWithDelta(row.tunnelMaxRxMbps, baseline?.tunnelMaxRxMbps, "Mbps")} / ${fixedNumber(row.tunnelMaxLossPercent, 3)}%`
      ])
    ),
    "",
    "## 说明",
    "- 对比数据来自历史任务快照，用于同环境多轮压测横向比较。",
    "- 正式结论仍建议打开单次任务报告，结合 HTML/JSON/CSV 的明细证据确认。"
  ].join("\n");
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

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted && ch === '"' && line[i + 1] === '"') {
      cur += '"';
      i += 1;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((item) => item.trim().replace(/^\uFEFF/, ""));
}

function percentileValue(values: number[], percentile: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1));
  return sorted[index] || 0;
}

function parseControlTimelineCsv(content: string, bucketSec = 5, summary?: any): TrendPoint[] {
  const lines = String(content || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter(Boolean);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((item) => item.trim().toLowerCase());
  const atIndex = headers.indexOf("at");
  const successIndex = headers.indexOf("success");
  const latencyIndex = headers.indexOf("latency_ms");
  if (atIndex < 0 || successIndex < 0 || latencyIndex < 0) return [];
  const bucketMs = Math.max(1, bucketSec) * 1000;
  const stages = Array.isArray(summary?.load_stages) ? summary.load_stages.map((row: any) => ({ name: String(row?.name || row?.phase || "").trim(), durationSec: Math.max(0, Number(row?.duration_sec ?? row?.durationSec ?? 0)), concurrency: Math.max(0, Number(row?.concurrency ?? 0)) })).filter((row: any) => row.concurrency > 0) : [];
  const runtimeTimeline = Array.isArray(summary?.runtime_timeline) ? summary.runtime_timeline
    .map((item: any) => ({ at: new Date(item?.at || item?.At || 0).getTime(), target: Number(item?.target ?? item?.Target ?? 0) }))
    .filter((item: any) => Number.isFinite(item.at) && item.target >= 0)
    .sort((a: any, b: any) => a.at - b.at) : [];
  const buckets = new Map<number, { samples: number; success: number; fail: number; latencies: number[] }>();
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const ts = new Date(cols[atIndex] || "").getTime();
    if (!Number.isFinite(ts)) continue;
    const bucket = Math.floor(ts / bucketMs) * bucketMs;
    const item = buckets.get(bucket) || { samples: 0, success: 0, fail: 0, latencies: [] };
    const ok = String(cols[successIndex] || "").toLowerCase() === "true";
    const latency = Number(cols[latencyIndex] || 0);
    item.samples += 1;
    if (ok) item.success += 1;
    else item.fail += 1;
    if (ok && Number.isFinite(latency) && latency >= 0) item.latencies.push(latency);
    buckets.set(bucket, item);
  }
  const sortedBuckets = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
  const firstBucket = sortedBuckets[0]?.[0] ?? 0;
  return sortedBuckets.map(([bucket, item]) => {
    const avgMs = item.latencies.length ? item.latencies.reduce((acc, value) => acc + value, 0) / item.latencies.length : 0;
    const elapsedSec = Math.max(0, (bucket - firstBucket) / 1000);
    let cursorSec = 0;
    const stage = stages.find((row: any) => { const duration = Math.max(0, Number(row.durationSec || 0)); const matched = duration === 0 || elapsedSec < cursorSec + duration; cursorSec += duration; return matched; }) || stages[stages.length - 1];
    const runtimePoint = runtimeTimeline.reduce((current: any, point: any) => point.at <= bucket ? point : current, null);
    return {
      at: new Date(bucket).toISOString(),
      phase: stage?.name || undefined,
      concurrency: runtimePoint ? runtimePoint.target : stage?.concurrency || undefined,
      samples: item.samples,
      success: item.success,
      fail: item.fail,
      tps: Number((item.samples / Math.max(1, bucketSec)).toFixed(2)),
      avgMs: Number(avgMs.toFixed(2)),
      p95: percentileValue(item.latencies, 95),
      p99: percentileValue(item.latencies, 99),
      latencyPercentilesHidden: item.success < 20
    };
  });
}

function mergeControlTrendSeries(series: TrendPoint[][]): TrendPoint[] {
  const buckets = new Map<string, { samples: number; success: number; fail: number; tps: number; concurrency: number; avgWeighted: number; p95: number; p99: number; hidden: boolean }>();
  for (const points of series) {
    for (const point of points) {
      const item = buckets.get(point.at) || { samples: 0, success: 0, fail: 0, tps: 0, concurrency: 0, avgWeighted: 0, p95: 0, p99: 0, hidden: false };
      item.samples += Number(point.samples || 0);
      item.success += Number(point.success || 0);
      item.fail += Number(point.fail || 0);
      item.tps += Number(point.tps || 0);
      item.concurrency += Number(point.concurrency || 0);
      item.avgWeighted += Number(point.avgMs || 0) * Number(point.samples || 0);
      item.p95 = Math.max(item.p95, Number(point.p95 || 0));
      item.p99 = Math.max(item.p99, Number(point.p99 || 0));
      item.hidden = Boolean(item.hidden || point.latencyPercentilesHidden);
      buckets.set(point.at, item);
    }
  }
  return [...buckets.entries()].sort((a, b) => new Date(a[0]).getTime() - new Date(b[0]).getTime()).map(([at, item]) => ({
    at,
    samples: item.samples,
    success: item.success,
    fail: item.fail,
    tps: Number(item.tps.toFixed(2)),
    concurrency: item.concurrency > 0 ? item.concurrency : undefined,
    avgMs: item.samples > 0 ? Number((item.avgWeighted / item.samples).toFixed(2)) : 0,
    p95: item.p95,
    p99: item.p99,
    latencyPercentilesHidden: item.hidden
  }));
}

function inspectCsvContent(content: string, requiredFields: string[]) {
  const lines = String(content || "").split(/\r?\n/).filter((line) => line.trim());
  const headers = lines.length ? parseCsvLine(lines[0]) : [];
  const firstRow = lines.length > 1 ? parseCsvLine(lines[1]) : [];
  const headerSet = new Set(headers.map((header) => header.toLowerCase()));
  const requiredSet = new Set(requiredFields.map((field) => field.toLowerCase()));
  const missing = requiredFields.filter((field) => !headerSet.has(field.toLowerCase()));
  const emptyInFirstRow = headers.filter((header, index) => requiredSet.has(header.toLowerCase()) && !String(firstRow[index] || "").trim());
  return {
    headers,
    rowCount: Math.max(0, lines.length - 1),
    missing,
    emptyInFirstRow
  };
}

type CsvShardInfo = {
  content: string;
  rowCount: number;
  startRow: number;
  endRow: number;
  firstUser: string;
  lastUser: string;
};

function csvUsernameFromLine(headerLine: string, rowLine: string): string {
  const headers = parseCsvLine(headerLine).map((item) => item.trim().toLowerCase());
  const cols = parseCsvLine(rowLine);
  const usernameIndex = headers.findIndex((item) => ["username", "user", "account", "loginname", "login_name"].includes(item));
  const fallbackIndex = usernameIndex >= 0 ? usernameIndex : 0;
  return String(cols[fallbackIndex] || "").trim();
}

function buildCsvContentShards(content: string, weights: number[]): CsvShardInfo[] {
  const lines = String(content || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim());
  if (lines.length < 2 || !weights.length) return [];
  const header = lines[0];
  const rows = lines.slice(1);
  const allocations = splitConcurrency(rows.length, weights.map((item) => Math.max(0, Number(item || 0))));
  let offset = 0;
  return weights.map((_, index) => {
    const take = Math.max(0, allocations[index] || 0);
    const shardRows = rows.slice(offset, offset + take);
    const startRow = shardRows.length ? offset + 1 : 0;
    const endRow = shardRows.length ? offset + shardRows.length : 0;
    offset += take;
    return {
      content: shardRows.length ? [header, ...shardRows].join("\n") : "",
      rowCount: shardRows.length,
      startRow,
      endRow,
      firstUser: shardRows.length ? csvUsernameFromLine(header, shardRows[0]) : "",
      lastUser: shardRows.length ? csvUsernameFromLine(header, shardRows[shardRows.length - 1]) : ""
    };
  });
}

function controlLatencyChartOption(points: TrendPoint[]) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["TPS", "平均(ms)", "P95(ms)"], bottom: 0 },
    grid: { left: 44, right: 50, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), boundaryGap: true },
    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "ms" }],
    series: [
      { name: "TPS", type: "bar", data: points.map((item) => item.tps), barMaxWidth: 22 },
      { name: "平均(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => item.avgMs), lineStyle: { width: 2 } },
      { name: "P95(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => item.p95), lineStyle: { width: 3 } }
    ]
  };
}

function controlThroughputChartOption(points: TrendPoint[]) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["TPS", "并发数"], bottom: 0 },
    grid: { left: 44, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "并发" }],
    series: [
      { name: "TPS", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.tps), lineStyle: { width: 3 } },
      { name: "并发数", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => Number.isFinite(Number(item.concurrency)) ? Number(item.concurrency) : null), lineStyle: { width: 2, type: "dashed" } }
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
      { name: "发送 Mbps", type: "line", smooth: true, showSymbol: false, data: samples.map((item) => roundNumber(item.sentMbps, 3)), lineStyle: { width: 3 } },
      { name: "接收 Mbps", type: "line", smooth: true, showSymbol: false, data: samples.map((item) => roundNumber(item.receivedMbps, 3)), lineStyle: { width: 3 } }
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
      { name: "丢包率(%)", type: "line", smooth: true, showSymbol: false, data: samples.map((item) => item.lossPercent === undefined ? null : roundNumber(item.lossPercent, 3)), lineStyle: { width: 3 } },
      { name: "Jitter(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: samples.map((item) => item.jitterMs === undefined ? null : roundNumber(item.jitterMs, 3)), lineStyle: { width: 3 } }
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
    legend: { data: ["平均(ms)", "P95(ms)", "P99(ms)", "失败数"], bottom: 0 },
    grid: { left: 54, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "ms" }, { type: "value", name: "失败" }],
    series: [
      { name: "平均(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.avgMs), lineStyle: { width: 3 } },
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


function realBusinessStageCapacityChartOption(rows: Array<{ name: string; concurrency: number; completedUsers: number; failedUsers: number; readyClients: number }>) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["阶段并发", "完成场景", "Ready客户端", "失败场景"], bottom: 0 },
    grid: { left: 54, right: 24, top: 24, bottom: 52 },
    xAxis: { type: "category", data: rows.map((item) => item.name) },
    yAxis: { type: "value", name: "用户" },
    series: [
      { name: "阶段并发", type: "bar", data: rows.map((item) => item.concurrency) },
      { name: "完成场景", type: "bar", data: rows.map((item) => item.completedUsers) },
      { name: "Ready客户端", type: "line", smooth: true, data: rows.map((item) => item.readyClients), lineStyle: { width: 3 } },
      { name: "失败场景", type: "bar", data: rows.map((item) => item.failedUsers), itemStyle: { color: "#ff4d4f" } }
    ]
  };
}

function realBusinessStageQualityChartOption(rows: Array<{ name: string; businessRps: number; businessP95: number; failedUsers: number; totalUsers: number }>) {
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["业务RPS", "业务P95(ms)", "失败率(%)"], bottom: 0 },
    grid: { left: 54, right: 54, top: 24, bottom: 52 },
    xAxis: { type: "category", data: rows.map((item) => item.name) },
    yAxis: [{ type: "value", name: "RPS/ms" }, { type: "value", name: "失败率" }],
    series: [
      { name: "业务RPS", type: "line", smooth: true, data: rows.map((item) => roundNumber(item.businessRps, 2)), lineStyle: { width: 3 } },
      { name: "业务P95(ms)", type: "line", smooth: true, data: rows.map((item) => roundNumber(item.businessP95, 2)), lineStyle: { width: 3 } },
      { name: "失败率(%)", type: "bar", yAxisIndex: 1, data: rows.map((item) => item.totalUsers > 0 ? roundNumber(item.failedUsers / item.totalUsers * 100, 2) : 0) }
    ]
  };
}

function realBusinessBottleneckChartOption(rows: Array<{ domain: string; success: number; fail: number }>) {
  return {
    tooltip: { trigger: "item" },
    legend: { bottom: 0 },
    series: [{
      name: "失败归因",
      type: "pie",
      radius: ["42%", "68%"],
      center: ["50%", "45%"],
      data: rows.map((item) => ({ name: item.domain, value: item.fail || 0 })),
      label: { formatter: "{b}: {c}" }
    }]
  };
}

function realBusinessScenarioAttributionChartOption(rows: Array<{ name: string; completedUsers: number; failedUsers: number; readyClients: number }>) {
  return {
    tooltip: { trigger: "axis" },
    legend: { top: 0 },
    grid: { left: 48, right: 24, top: 48, bottom: 42 },
    xAxis: { type: "category", data: rows.map((row) => row.name), axisLabel: { interval: 0, overflow: "truncate", width: 120 } },
    yAxis: { type: "value" },
    series: [
      { name: "完成场景", type: "bar", stack: "journey", data: rows.map((row) => row.completedUsers) },
      { name: "失败场景", type: "bar", stack: "journey", data: rows.map((row) => row.failedUsers) },
      { name: "Ready客户端", type: "line", data: rows.map((row) => row.readyClients) }
    ]
  };
}

function buildBusinessLoadPhases(business: AppModel["business"]): BusinessLoadPhase[] {
  const selectedIds = (business.selectedScenarioIds || []).filter(Boolean);
  const defaultScenarioIds = selectedIds.length ? selectedIds : (business.scenarios[0]?.id ? [business.scenarios[0].id] : []);
  const phase = (name: string, durationSec: number, concurrency: number, rps = business.rps, scenarioAssignments = defaultScenarioIds.map((scenarioId) => ({ scenarioId, weight: 1 }))): BusinessLoadPhase => {
    const safeDuration = Math.max(1, Math.round(Number(durationSec || 1)));
    return {
      name,
      durationSec: safeDuration,
      duration: `${safeDuration}s`,
      concurrency: Math.max(1, Math.round(Number(concurrency || 1))),
      rps: Math.max(0, Number(rps || 0)),
      scenarioIds: scenarioAssignments.map((item) => item.scenarioId).filter(Boolean),
      scenarioAssignments
    };
  };
  const plan = normalizeUnifiedLoadPlan(
    business.loadPlan || business,
    defaultUnifiedLoadPlan(Math.max(1, Number(business.concurrency || 1)), Math.max(1, Number(business.durationSec || 60)))
  );
  if (plan.model === "fixed") {
    return [phase("固定并发", plan.rampUpSec + plan.holdSec, plan.targetConcurrency)];
  }
  return plan.stages.map((stage, index) => phase(
    stage.name || `阶段 ${index + 1}`,
    stage.transitionSec + stage.holdSec,
    stage.targetConcurrency,
    business.rps,
    stageScenarioAssignments(stage, defaultScenarioIds)
  ));
}

function agentLoadPlan(value: unknown, fallback: ReturnType<typeof defaultUnifiedLoadPlan>) {
  const raw = value && typeof value === "object" ? value as Record<string, any> : null;
  if (raw?.model === "staircase" && Array.isArray(raw.stages)) {
    return {
      model: "staircase" as const,
      stages: raw.stages.map((stage: any, index: number) => ({
        id: String(stage.id || `stage-${index + 1}`),
        name: String(stage.name || `阶段 ${index + 1}`),
        targetConcurrency: Math.max(0, Math.floor(Number(stage.targetConcurrency ?? stage.target_concurrency) || 0)),
        transitionSec: Math.max(0, Number(stage.transitionSec ?? stage.transition_sec) || 0),
        holdSec: Math.max(1, Number(stage.holdSec ?? stage.hold_sec) || 1),
        scenarioIds: Array.isArray(stage.scenarioIds ?? stage.scenario_ids) ? (stage.scenarioIds ?? stage.scenario_ids).filter(Boolean).map(String) : undefined
      }))
    };
  }
  const plan = normalizeUnifiedLoadPlan(value, fallback);
  return {
    model: plan.model,
    stages: plan.model === "fixed"
      ? [{ id: "fixed", name: "固定并发", targetConcurrency: plan.targetConcurrency, transitionSec: plan.rampUpSec, holdSec: plan.holdSec }]
      : plan.stages.map((stage) => ({ id: stage.id, name: stage.name, targetConcurrency: stage.targetConcurrency, transitionSec: stage.transitionSec, holdSec: stage.holdSec, scenarioIds: stage.scenarioIds }))
  };
}

function agentLoadPlanDurationSec(plan: ReturnType<typeof agentLoadPlan>): number {
  return plan.stages.reduce((total, stage) => {
    return total + Math.max(0, Number(stage.transitionSec) || 0) + Math.max(0, Number(stage.holdSec) || 0);
  }, 0);
}

function buildControlLoadPhasesPreview(model: AppModel, scenarioRef: string): ControlLoadPhase[] {
  const plan = normalizeUnifiedLoadPlan(
    model.run.loadPlan || model.run,
    defaultUnifiedLoadPlan(Math.max(1, Number(model.run.concurrency || 1)), Math.max(1, Number(model.run.durationSec || 60)))
  );
  if (plan.model === "fixed") {
    return [{
      name: "固定并发",
      durationSec: plan.rampUpSec + plan.holdSec,
      duration: `${plan.rampUpSec + plan.holdSec}s`,
      concurrency: plan.targetConcurrency,
      accessPolicyRps: Math.max(0, Math.round(Number(model.run.accessPolicyRps || 0))),
      scenarioRef
    }];
  }
  return plan.stages.map((stage, index) => ({
    name: stage.name || `阶段 ${index + 1}`,
    durationSec: stage.transitionSec + stage.holdSec,
    duration: `${stage.transitionSec + stage.holdSec}s`,
    concurrency: stage.targetConcurrency,
    accessPolicyRps: Math.max(0, Math.round(Number(model.run.accessPolicyRps || 0))),
    scenarioRef
  }));
}

export default function AppShellJmxV5() {
  const [, startNavigationTransition] = useTransition();
  const [model, setModel] = useState<AppModel>(() => loadModel());
  const [view, setView] = useState<ViewKey>("environment");
  const [runDomain, setRunDomain] = useState<RunDomain>("control");
  const [controlWorkStep, setControlWorkStep] = useState<ControlWorkStep>("execution");
  const [businessWorkStep, setBusinessWorkStep] = useState<BusinessWorkStep>("interfaces");
  const [clientWorkStep, setClientWorkStep] = useState<ClientWorkStep>("context");
  const [tunnelWorkStep, setTunnelWorkStep] = useState<TunnelWorkStep>("topology");
  const [compositeWorkStep, setCompositeWorkStep] = useState<CompositeWorkStep>("scenario");
  const [assetMode, setAssetMode] = useState<AssetMode>("none");
  const [editingControlFlowScenarioId, setEditingControlFlowScenarioId] = useState("");
  const [editingBusinessFlowScenarioId, setEditingBusinessFlowScenarioId] = useState("");
  const [newScenarioName, setNewScenarioName] = useState("");
  const [newStepTemplateId, setNewStepTemplateId] = useState("");
  const [runOrder, setRunOrder] = useState<string[]>(model.scenarios.map((s) => s.id));
  const [runEnabled, setRunEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(model.scenarios.map((s) => [s.id, false])));
  const [executedControlScenarioIds, setExecutedControlScenarioIds] = useState<string[]>([]);
  const [rows, setRows] = useState<ResultRow[]>([]);
  const [summaryRaw, setSummaryRaw] = useState<any>(null);
  const [mixedLogDetailMode, setMixedLogDetailMode] = useState<boolean>(() => false);
  const [buildInfo, setBuildInfo] = useState<BuildInfo | null>(null);
  const [preview, setPreview] = useState<JmxImportPreview | null>(null);
  const [previewFileName, setPreviewFileName] = useState("");
  const [reportPreviewHtml, setReportPreviewHtml] = useState("");
  const [running, setRunning] = useState(false);
  const [runPhase, setRunPhase] = useState<RunPhase>("idle");
  const [execLog, setExecLog] = useState<string[]>([]);
  const [seedRunning, setSeedRunning] = useState(false);
  const [seedPhase, setSeedPhase] = useState<RunPhase>("idle");
  const [seedLog, setSeedLog] = useState<string[]>([]);
  const [seedJobId, setSeedJobId] = useState("");
  const [seedAgentBaseUrl, setSeedAgentBaseUrl] = useState("");
  const [seedSummaryRaw, setSeedSummaryRaw] = useState<any>(null);
  const [seedOutputDir, setSeedOutputDir] = useState("");
  const [remoteJobId, setRemoteJobId] = useState("");
  const [remoteStatus, setRemoteStatus] = useState("");
  const [resultSource, setResultSource] = useState("");
  const [csvContent, setCsvContent] = useState("");
  const [csvName, setCsvName] = useState("");
  const [csvSource, setCsvSource] = useState("");
  const [csvPathPreview, setCsvPathPreview] = useState<{ path: string; content: string; rowCount: number; error?: string } | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [targetDuration, setTargetDuration] = useState(0);
  const [editingTemplate, setEditingTemplate] = useState<InterfaceTemplate | null>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [controlDebugTarget, setControlDebugTarget] = useState<InterfaceTemplate | null>(null);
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
  const [wireGuardClientsJobs, setWireGuardClientsJobs] = useState<WireGuardClientsExecutionJob[]>([]);
  const [wireGuardClientsRunning, setWireGuardClientsRunning] = useState(false);
  const [wireGuardClientsPhase, setWireGuardClientsPhase] = useState<RunPhase>("idle");
  const [wireGuardClientsLog, setWireGuardClientsLog] = useState<string[]>([]);
  const [wireGuardContextPath, setWireGuardContextPath] = useState("");
	const [wireGuardObserveJobs, setWireGuardObserveJobs] = useState<Array<{ agentId: string; label: string; baseUrl: string; jobId: string; status: string; summary?: any }>>([]);
	const [wireGuardObserveRunning, setWireGuardObserveRunning] = useState(false);
  const [compositeRunning, setCompositeRunning] = useState(false);
  const [compositePhase, setCompositePhase] = useState<RunPhase>("idle");
  const [compositeLog, setCompositeLog] = useState<string[]>([]);
  const [editingBusinessInterface, setEditingBusinessInterface] = useState<BusinessInterface | null>(null);
  const [businessInterfaceModalOpen, setBusinessInterfaceModalOpen] = useState(false);
  const [businessDebugTarget, setBusinessDebugTarget] = useState<BusinessInterface | null>(null);
  const [businessDebugResult, setBusinessDebugResult] = useState<BusinessDebugResult>(null);
  const [businessDebugLoading, setBusinessDebugLoading] = useState(false);
  const [selectedRealBusinessFlowNode, setSelectedRealBusinessFlowNode] = useState("");
  const [businessContextGenerating, setBusinessContextGenerating] = useState(false);
  const [wireGuardContextTarget, setWireGuardContextTarget] = useState(1);
  const [wireGuardContextGenerating, setWireGuardContextGenerating] = useState(false);
  const [history, setHistory] = useState<RunHistoryRecord[]>([]);
  const [historySource, setHistorySource] = useState<"manager" | "local">("local");
  const [historyKeyword, setHistoryKeyword] = useState("");
  const [historyStatusFilter, setHistoryStatusFilter] = useState("all");
  const [historyModeFilter, setHistoryModeFilter] = useState("all");
  const [historyRangeFilter, setHistoryRangeFilter] = useState("all");
  const [historyCompareIds, setHistoryCompareIds] = useState<string[]>([]);
  const [historyBaselineId, setHistoryBaselineId] = useState(() => localStorage.getItem(HISTORY_BASELINE_KEY) || "");
  const [activeHistoryId, setActiveHistoryId] = useState("");
  const [trendPoints, setTrendPoints] = useState<TrendPoint[]>([]);
  const [resultSubView, setResultSubView] = useState<ResultSubView>("scenario");
  const [controlResultColumnWidths, setControlResultColumnWidths] = useState<Record<string, number>>({ level: 100, label: 260, scenarioName: 180, samples: 100, success: 100, fail: 100, errorRate: 110, tps: 120, avgMs: 120, p95: 140, p99: 140 });
  const [agentBaseUrl, setAgentBaseUrl] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentToken, setAgentToken] = useState("");
  const [sshManagedEnabled, setSshManagedEnabled] = useState(false);
  const [sshAgentForms, setSshAgentForms] = useState<SSHAgentForm[]>(() => [newSSHAgentForm()]);
  const [sshAgentLoading, setSshAgentLoading] = useState(false);
  const [controlInterfacePageSize, setControlInterfacePageSize] = useState(20);
  const [deployLoading, setDeployLoading] = useState(false);
  const [deployModalOpen, setDeployModalOpen] = useState(false);
  const [deployForm, setDeployForm] = useState({ host: "", user: "root", password: "" });
  const [runtimeCheckLoading, setRuntimeCheckLoading] = useState(false);
  const summaryInputRef = useRef<HTMLInputElement>(null);
  const jmxInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const businessContextInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const seedPollTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const tunnelPollTimerRef = useRef<number | null>(null);
  const businessPollTimerRef = useRef<number | null>(null);
  const wireGuardClientsPollTimerRef = useRef<number | null>(null);
  const agentTimerRef = useRef<number | null>(null);
  const agentFetchInFlightRef = useRef(false);
  const finalPullTimersRef = useRef<number[]>([]);
  const executionJobsRef = useRef<ExecutionJob[]>([]);
  const tunnelJobsRef = useRef<TunnelExecutionJob[]>([]);
  const businessJobsRef = useRef<BusinessExecutionJob[]>([]);
  const wireGuardClientsJobsRef = useRef<WireGuardClientsExecutionJob[]>([]);
  const compositeRunningRef = useRef(false);
  const businessStopRequestedRef = useRef(false);
  const controlStopRequestedRef = useRef(false);
  const businessAutoStoppedRef = useRef(false);
  const businessTrendPointsRef = useRef<BusinessTrendPoint[]>([]);
  const tunnelServerJobsRef = useRef<TunnelExecutionJob[]>([]);
  const tunnelSamplesRef = useRef<TunnelSampleRow[]>([]);
  const trendPointsRef = useRef<TrendPoint[]>([]);
  const activeHistoryIdRef = useRef("");
  const lastExecutionStatusKeyRef = useRef("");
  const lastTunnelStatusKeyRef = useRef("");
  const lastTunnelSummaryKeyRef = useRef("");
  const lastWireGuardClientsLogKeyRef = useRef<Record<string, string>>({});
  const autoBusinessStartedRef = useRef(false);
  const managerBase = (model.run.remoteUrl || "http://127.0.0.1:18081").replace(/\/+$/, "");
  const activeEnvironment = model.environment;
  const environmentController = `${activeEnvironment.controllerScheme}://${activeEnvironment.controllerHost}:${activeEnvironment.controllerPort}`;
  const csvInputSummary = (preferredPath = "") => {
    const input = getEffectiveCsvInput(preferredPath);
    const rows = input.content ? Math.max(0, input.content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim()).length - 1) : 0;
    const sourceText = input.source === "seed-data" ? "铺底数据" : input.source === "uploaded" ? "上传CSV" : "执行端路径";
    return `${input.displayName || "未选择"} / ${sourceText}${rows ? ` / ${rows}行用户` : ""}`;
  };

  const patchSeedData = (patch: Partial<AppModel["seedData"]>) => {
    patchModel({ ...model, seedData: { ...model.seedData, ...patch } });
  };
  const patchEnvironment = (patch: Partial<AppModel["environment"]>) => {
    patchModel({ ...model, environment: { ...model.environment, ...patch } });
  };
  const clearUploadedCsvCache = (notify = false) => {
    if (!csvContent && !csvName) return;
    setCsvContent("");
    setCsvName("");
    setCsvSource("");
    localStorage.removeItem(CSV_CACHE_KEY);
    if (notify) {
      message.info("已切换为执行端路径读取 CSV，压测时会重新读取路径文件");
    }
  };
  const updateEnvironmentCsvPath = (csvPath: string) => {
    clearUploadedCsvCache(Boolean(csvPath));
    patchEnvironment({ csvPath });
  };
  const getCachedCsv = () => {
    return { content: csvContent, name: csvName, source: csvSource };
  };
  const getEffectiveCsvInput = (preferredPath = "") => {
    const cached = getCachedCsv();
    const path = preferredPath || activeEnvironment.csvPath || model.run.csvPath;
    const previewContent = csvPathPreview?.content && !csvPathPreview.error ? csvPathPreview.content : "";
    const content = csvContent || cached.content || previewContent;
    const name = csvName || cached.name || (previewContent ? fileNameFromPath(csvPathPreview?.path || path) : "");
    return {
      content,
      name,
      path: content ? "" : path,
      displayName: name || fileNameFromPath(path),
      source: content ? (cached.source || (previewContent ? "desktop-path" : "uploaded")) : "path"
    };
  };
  const isLocalAgentTarget = (baseUrl = "") => {
    const host = safeUrlHostname(baseUrl || "http://127.0.0.1:18080").toLowerCase();
    return !host || host === "127.0.0.1" || host === "localhost" || host === "::1";
  };
  const csvPathForAgentTarget = (csvPath: string, targetBaseUrl = "http://127.0.0.1:18080") => {
    if ((csvContent || csvPathPreview?.content || "").trim()) return csvPath;
    if (isLocalAgentTarget(targetBaseUrl) && csvPathPreview?.path && !csvPathPreview.error) {
      return csvPathPreview.path;
    }
    return csvPath;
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
        remoteEnabled: model.run.remoteEnabled,
        remotePullSec: model.run.remotePullSec
      }
    });
    message.success("已将当前测试环境应用到执行配置");
  };

  const applyEnvironmentToSeedData = () => {
    patchSeedData({ adminBaseUrl: environmentController });
    message.success("已使用当前测试环境控制层地址作为管理平台地址");
  };

  const seedPlanPreview = () => {
    const seed = model.seedData;
    const targetAgent = agents.find((agent) => agent.id === seed.agentId);
    return {
      execution: seed.executionMode === "agent"
        ? `指定 Agent: ${targetAgent?.label || targetAgent?.name || seed.agentId || "未选择"}`
        : "本地托管 Agent",
      auth: seed.authMode === "token" ? "Bearer Token 复用" : "账号密码获取 token",
      adminBaseUrl: seed.adminBaseUrl,
      userGroup: seed.createUserGroup ? `${seed.userGroupNamePrefix}{timestamp}` : (seed.userGroupId || "使用已有用户组"),
      users: {
        count: seed.userCount,
        username: `${seed.usernamePrefix}{1..${seed.userCount}}`,
        deptId: seed.deptId,
        password: seed.userPassword ? "[已配置]" : "[未配置]"
      },
      apps: {
        count: seed.appCount,
        types: seed.appTypes,
        name: `${seed.appNamePrefix}{type}{index}`,
        target: {
          ip: seed.targetIp,
          domain: seed.targetDomain,
          portRange: `${seed.targetPortStart}-${seed.targetPortEnd}`
        }
      },
      appAccount: seed.bindAppAccount ? {
        username: seed.appAccountUsername,
        password: seed.appAccountPassword ? "[已配置]" : "[未配置]"
      } : "不绑定应用账号",
      authorization: seed.authorizeApps ? {
        enabled: true,
        validStart: seed.authValidStart || "执行当天 00:00:00",
        validEnd: seed.authValidEnd || "长期有效"
      } : "不自动授权用户访问应用"
    };
  };

  const createSeedLoaderConfig = () => {
    const seed = model.seedData;
    return {
      admin_base_url: seed.adminBaseUrl.trim(),
      auth_mode: seed.authMode,
      admin_username: seed.adminUsername.trim(),
      admin_password: seed.adminPassword,
      oauth_basic: seed.oauthBasic.trim(),
      login_random_str: seed.loginRandomStr.trim(),
      login_code: seed.loginCode.trim(),
      captcha_token: seed.captchaToken.trim(),
      access_token: seed.accessToken.trim(),
      insecure_tls: activeEnvironment.tlsInsecure,
      cleanup_before_create: seed.cleanupBeforeCreate,
      cleanup_only: false,
      cleanup_devices: seed.cleanupDevices,
      cleanup_device_fps: extractCsvDeviceFingerprints(csvContent),
      create_user_group: seed.createUserGroup,
      user_group_name_prefix: seed.userGroupNamePrefix.trim(),
      dept_id: seed.deptId.trim(),
      user_group_id: seed.userGroupId.trim(),
      user_count: seed.userCount,
      username_prefix: seed.usernamePrefix.trim(),
      user_password: seed.userPassword,
      app_count: seed.appCount,
      app_name_prefix: seed.appNamePrefix.trim(),
      app_types: seed.appTypes,
      target_ip: seed.targetIp.trim(),
      target_domain: seed.targetDomain.trim(),
      target_port_start: seed.targetPortStart,
      target_port_end: seed.targetPortEnd,
      app_center_id: seed.appCenterId.trim(),
      app_label_id: seed.appLabelId.trim(),
      gateway_vip: seed.gatewayVip.trim(),
      app_account_username: seed.appAccountUsername.trim(),
      app_account_password: seed.appAccountPassword,
      bind_app_account: seed.bindAppAccount,
      authorize_apps: seed.authorizeApps,
      auth_valid_start: seed.authValidStart.trim(),
      auth_valid_end: seed.authValidEnd.trim()
    };
  };

  const validateSeedData = () => {
    const seed = model.seedData;
    if (seed.executionMode === "agent" && !seed.agentId.trim()) {
      throw new Error("指定 Agent 执行时，请先选择一个在线 Agent");
    }
    if (!seed.adminBaseUrl.trim()) throw new Error("请填写管理平台地址");
    if (seed.authMode === "password" && (!seed.adminUsername.trim() || !seed.adminPassword)) {
      throw new Error("账号密码登录需要填写管理员账号和密码");
    }
    if (seed.authMode === "token" && !seed.accessToken.trim()) {
      throw new Error("Bearer Token 复用需要粘贴 access_token");
    }
    if (!seed.createUserGroup && !seed.userGroupId.trim()) {
      throw new Error("不创建用户组时，需要填写已有用户组ID");
    }
    if (!seed.appTypes.length) throw new Error("请至少选择一种应用类型");
    if (seed.appTypes.length > 0 && !seed.targetIp.trim()) {
      throw new Error("创建应用时，请填写应用目标起始IP");
    }
    if (seed.bindAppAccount && !seed.appAccountUsername.trim()) {
      throw new Error("创建应用账号绑定时，请填写应用账号");
    }
    if (seed.targetPortEnd < seed.targetPortStart) throw new Error("结束端口不能小于起始端口");
  };

  const validateSeedCleanup = () => {
    const seed = model.seedData;
    if (seed.executionMode === "agent" && !seed.agentId.trim()) {
      throw new Error("指定 Agent 执行时，请先选择一个在线 Agent");
    }
    if (!seed.adminBaseUrl.trim()) throw new Error("请填写管理平台地址");
    if (seed.authMode === "password" && (!seed.adminUsername.trim() || !seed.adminPassword)) {
      throw new Error("账号密码登录需要填写管理员账号和密码");
    }
    if (seed.authMode === "token" && !seed.accessToken.trim()) {
      throw new Error("Bearer Token 复用需要粘贴 access_token");
    }
    if (!seed.userGroupNamePrefix.trim() && !seed.appNamePrefix.trim() && !seed.usernamePrefix.trim()) {
      throw new Error("请至少保留一个用户组、应用或用户名清理前缀");
    }
  };

  const stopSeedPolling = () => {
    if (seedPollTimerRef.current) {
      window.clearInterval(seedPollTimerRef.current);
      seedPollTimerRef.current = null;
    }
  };

  const pollSeedJob = async (baseUrl: string, jobId: string) => {
    const status = await proxyAgent(baseUrl, `/api/seed/${jobId}/status?log_tail=240`) as RemoteStatusResponse;
    setSeedLog(String(status.logs || "").split("\n").filter(Boolean).slice(-240));
    setSeedOutputDir(status.output_dir || "");
    if (status.summary) setSeedSummaryRaw(status.summary);
    if (isTerminalJobStatus(status.status)) {
      stopSeedPolling();
      setSeedRunning(false);
      setSeedPhase(status.status === "done" ? "done" : "failed");
      if (status.status === "done") {
        message.success(status.summary?.config?.cleanup_only ? "铺底资产清理完成" : "铺底数据创建完成");
      } else {
        message.error(status.error || "铺底数据创建失败，请查看日志和 summary");
      }
    } else {
      setSeedPhase("running");
    }
    return status;
  };

  const resolveSeedExecutionTarget = async () => {
    if (model.seedData.executionMode === "agent") {
      await refreshAgents(managerBase);
      const latestAgents = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
      setAgents(latestAgents);
      const target = latestAgents.find((agent) => agent.id === model.seedData.agentId);
      if (!target?.base_url) throw new Error("未找到铺底任务选择的 Agent，请刷新后重新选择");
      if (target.status !== "online") throw new Error(`选择的 Agent 当前不是在线状态: ${target.status || "未知"}`);
      return target.base_url;
    }
    const ensured = await ensureManagedLocalAgent();
    return ensured.base_url || "http://127.0.0.1:18080";
  };

  const stopSeedDataJob = async () => {
    if (!seedJobId || !seedAgentBaseUrl) return;
    stopSeedPolling();
    setSeedPhase("stopping");
    try {
      await proxyAgent(seedAgentBaseUrl, `/api/seed/${seedJobId}/stop`, "POST");
      await pollSeedJob(seedAgentBaseUrl, seedJobId);
      message.success("已发送停止铺底任务请求");
    } catch (error) {
      setSeedRunning(false);
      setSeedPhase("failed");
      message.error(`停止铺底任务失败: ${(error as Error).message}`);
    }
  };

  const seedSummaryUsersCsv = () => {
    const users = Array.isArray(seedSummaryRaw?.users) ? seedSummaryRaw.users : [];
    if (!users.length) return "";
    const cfg = seedSummaryRaw?.config || createSeedLoaderConfig();
    const headers = [
      "username",
      "ipPrivate",
      "NginxIP",
      "acePort",
      "ipPublic",
      "agentVersion",
      "devId",
      "osVersion",
      "osName",
      "os",
      "devType",
      "devName",
      "brand",
      "isRoot",
      "mac",
      "authType",
      "isSecondAuth",
      "code",
      "cpuArchitecture",
      "brandName",
      "brandModel",
      "osTypeDetails"
    ];
    const csvEscape = (value: any) => {
      const text = String(value ?? "");
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
    };
    const rows = users.map((user: any, index: number) => {
      const username = String(user.username || "");
      const row: Record<string, any> = {
        username,
        ipPrivate: `172.16.${Math.floor(index / 240)}.${10 + (index % 240)}`,
        NginxIP: "",
        acePort: "",
        ipPublic: "1.203.158.118",
        agentVersion: activeEnvironment.variables.agentVersion || "V6.2.6_1",
        devId: String(user.dev_id || user.devId || `seed-${username || index + 1}`),
        osVersion: "Windows 11 专业版",
        osName: "Windows",
        os: "windows",
        devType: "1",
        devName: `seed-${index + 1}`,
        brand: "Windows 11 专业版",
        isRoot: "0",
        mac: String(user.mac || `02:00:${(index + 1).toString(16).padStart(2, "0")}:00:00:01`),
        authType: activeEnvironment.variables.authType || "password",
        isSecondAuth: "false",
        code: cfg.user_password || model.seedData.userPassword,
        cpuArchitecture: "amd64",
        brandName: "Windows",
        brandModel: "Windows",
        osTypeDetails: activeEnvironment.variables.osTypeDetails || "Windows"
      };
      return headers.map((header) => csvEscape(row[header])).join(",");
    });
    return [headers.join(","), ...rows].join("\n");
  };

  const applySeedUsersToEnvironment = () => {
    const csv = seedSummaryUsersCsv();
    if (!csv) {
      message.warning("当前铺底结果没有可应用的用户 CSV");
      return;
    }
    const name = `seed-users-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
    setCsvContent(csv);
    setCsvName(name);
    setCsvSource("seed-data");
    localStorage.setItem(CSV_CACHE_KEY, JSON.stringify({ name, content: csv, updatedAt: Date.now(), source: "seed-data" }));
    patchModel({
      ...model,
      environment: {
        ...model.environment,
        csvPath: name,
        defaultPassword: model.seedData.userPassword,
        variables: {
          ...model.environment.variables,
          password: model.seedData.userPassword,
          code: model.seedData.userPassword,
          authType: model.environment.variables.authType || "password",
          agentVersion: model.environment.variables.agentVersion || "V6.2.6_1",
          osTypeDetails: model.environment.variables.osTypeDetails || "Windows"
        }
      },
      run: {
        ...model.run,
        csvPath: name
      }
    });
    message.success("已将铺底用户 CSV 应用到测试环境，接口调试会使用这些用户数据");
  };

  const startSeedDataJob = async (mode: "create" | "cleanup" = "create") => {
    if (mode === "cleanup") {
      const confirmed = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: "确认清理铺底资产？",
          okText: "确认清理",
          okButtonProps: { danger: true },
          cancelText: "取消",
          content: (
            <Space direction="vertical">
              <Text>将按当前前缀清理管理平台中的测试用户组、测试应用和测试用户。</Text>
              <Text type="secondary">用户组前缀: {model.seedData.userGroupNamePrefix || "-"}</Text>
              <Text type="secondary">应用前缀: {model.seedData.appNamePrefix || "-"}</Text>
              <Text type="secondary">用户名前缀: {model.seedData.usernamePrefix || "-"}</Text>
            </Space>
          ),
          onOk: () => resolve(true),
          onCancel: () => resolve(false)
        });
      });
      if (!confirmed) return;
    }
    try {
      if (mode === "cleanup") {
        validateSeedCleanup();
      } else {
        validateSeedData();
      }
    } catch (error) {
      message.error((error as Error).message);
      return;
    }
    if (mode === "create") {
      const seed = model.seedData;
      const targetAgent = agents.find((agent) => agent.id === seed.agentId);
      const confirmed = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: "确认执行铺底任务？",
          okText: "确认执行",
          cancelText: "取消",
          content: (
            <Space direction="vertical">
              <Text>将按当前配置在管理平台创建测试用户、测试应用，并按配置完成场景组和授权。</Text>
              <Text type="secondary">管理平台: {seed.adminBaseUrl || "-"}</Text>
              <Text type="secondary">执行端: {seed.executionMode === "agent" ? (targetAgent?.label || targetAgent?.name || seed.agentId || "-") : "本地托管 Agent"}</Text>
              <Text type="secondary">用户: {seed.usernamePrefix}{`1..${seed.userCount}`}，默认密码: {seed.userPassword ? "已填写" : "未填写"}</Text>
              <Text type="secondary">应用: {seed.appNamePrefix || "-"}，数量: {seed.appCount}，类型: {seed.appTypes.join(", ") || "-"}</Text>
              <Text type="secondary">用户组: {seed.createUserGroup ? `${seed.userGroupNamePrefix || "未命名"}{timestamp}` : (seed.userGroupId || "不创建/未指定")}</Text>
              <Text type="secondary">授权: {seed.authorizeApps ? "自动授权用户/用户组访问本次应用" : "不自动授权"}</Text>
            </Space>
          ),
          onOk: () => resolve(true),
          onCancel: () => resolve(false)
        });
      });
      if (!confirmed) return;
    }
    stopSeedPolling();
    setSeedRunning(true);
    setSeedPhase("starting");
    setSeedJobId("");
    setSeedOutputDir("");
    setSeedSummaryRaw(null);
    setSeedLog([`正在准备执行端并提交${mode === "cleanup" ? "清理任务" : "铺底任务"}...`]);
    try {
      const targetBaseUrl = await resolveSeedExecutionTarget();
      setSeedAgentBaseUrl(targetBaseUrl);
      const config = createSeedLoaderConfig();
      const payload = {
        config_name: "seed-config.json",
        config_content: stringifyPretty(mode === "cleanup" ? { ...config, cleanup_only: true, cleanup_before_create: true } : config),
        pull_interval_sec: 1
      };
      const started = await proxyAgent(targetBaseUrl, "/api/seed/start", "POST", payload) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回铺底任务ID");
      setSeedJobId(started.job_id);
      setSeedPhase("running");
      setSeedLog((prev) => [...prev, `${mode === "cleanup" ? "清理任务" : "铺底任务"}已启动: ${started.job_id}`, started.command || ""].filter(Boolean).slice(-240));
      const firstStatus = await pollSeedJob(targetBaseUrl, started.job_id);
      if (!isTerminalJobStatus(firstStatus.status)) {
        seedPollTimerRef.current = window.setInterval(() => {
          pollSeedJob(targetBaseUrl, started.job_id).catch((error) => {
            stopSeedPolling();
            setSeedRunning(false);
            setSeedPhase("failed");
            setSeedLog((prev) => [...prev, `轮询铺底任务失败: ${(error as Error).message}`].slice(-240));
          });
        }, 1000);
      }
    } catch (error) {
      stopSeedPolling();
      setSeedRunning(false);
      setSeedPhase("failed");
      setSeedLog((prev) => [...prev, `启动铺底任务失败: ${(error as Error).message}`].slice(-240));
      message.error(`启动铺底任务失败: ${(error as Error).message}`);
    }
  };

  const ensureManagedLocalAgent = async () => {
    await ensureDesktopLocalServices();
    return ensureLocalAgent(managerBase);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const cached = loadCsvCache();
      if (cached.content || cached.name) {
        setCsvContent(cached.content);
        setCsvName(cached.name);
        setCsvSource(cached.source);
      }
      setHistory(listRunHistory());
    }, 100);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    fetch("./build-info.json", { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((info) => {
        if (info) setBuildInfo(info);
      })
      .catch(() => {
        setBuildInfo(null);
      });
  }, []);

  useEffect(() => {
    const csvPath = (activeEnvironment.csvPath || model.run.csvPath || "").trim();
    if (csvContent.trim() || !csvPath) {
      setCsvPathPreview(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      readDesktopCsvPreview(csvPath)
        .then((preview) => {
          if (cancelled) return;
          if (preview?.content) {
            setCsvPathPreview({
              path: preview.path || csvPath,
              content: preview.content,
              rowCount: Number(preview.row_count || 0)
            });
          } else {
            setCsvPathPreview(null);
          }
        })
        .catch((error) => {
          if (!cancelled) {
            setCsvPathPreview({ path: csvPath, content: "", rowCount: 0, error: (error as Error).message || String(error) });
          }
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeEnvironment.csvPath, model.run.csvPath, csvContent]);

  useEffect(() => {
    const scenarioIds = model.scenarios.map((scenario) => scenario.id);
    setRunOrder((prev) => {
      const next = [...prev.filter((id) => scenarioIds.includes(id)), ...scenarioIds.filter((id) => !prev.includes(id))];
      return next.length === prev.length && next.every((id, index) => id === prev[index]) ? prev : next;
    });
    setRunEnabled((prev) => {
      let changed = Object.keys(prev).some((id) => !scenarioIds.includes(id));
      const next: Record<string, boolean> = {};
      scenarioIds.forEach((id) => {
        if (Object.prototype.hasOwnProperty.call(prev, id)) {
          next[id] = prev[id];
        } else {
          next[id] = false;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [model.scenarios]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      ensureDesktopLocalServices()
        .then(() => fetchAgents())
        .catch((error) => {
          message.warning((error as Error).message);
        });
    }, 500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (view === "agents" || (view === "run" && model.run.remoteEnabled) || (view === "seed" && model.seedData.executionMode === "agent")) {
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
  }, [view, model.run.remoteEnabled, model.run.remoteUrl, model.seedData.executionMode]);

  const fetchAgents = async () => {
    if (agentFetchInFlightRef.current) return;
    agentFetchInFlightRef.current = true;
    try {
      const listed = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
      setAgents(listed);
      refreshAgents(managerBase)
        .then(() => listAgents(managerBase))
        .then((items) => setAgents([...items].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"))))
        .catch(() => undefined);
    } catch {
      // ignore
    } finally {
      agentFetchInFlightRef.current = false;
    }
  };

  const proxyAgent = async (baseUrl: string, path: string, method = "GET", body?: any) => {
    return proxyAgentRequest(managerBase, baseUrl, path, method, body);
  };

  const businessJobApiPath = (job: BusinessExecutionJob, action: "status" | "stop") => (
    job.strategy === "wireguard_namespace"
      ? `/api/wireguard/clients/${job.jobId}/${action}`
      : `/api/business/${job.jobId}/${action}`
  );

  const probeAgentOnline = async (baseUrl: string): Promise<boolean> => {
    try {
      await proxyAgent(baseUrl, "/health");
      return true;
    } catch {
      return false;
    }
  };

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
# 安装脚本会自动检测并尝试安装 iproute2/iproute 与 wireguard-tools，用于多 WireGuard 客户端 namespace 验证。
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

# WireGuard / namespace 依赖
# 新版本安装脚本会自动尝试安装 iproute2/iproute 与 wireguard-tools。
# 如果 Agent 健康检查显示“多WG验证”未就绪，可手工执行：
# CentOS/RHEL:
sudo yum install -y iproute wireguard-tools
# Ubuntu/Debian:
sudo apt-get update && sudo apt-get install -y iproute2 wireguard-tools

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
      const effectiveCsvPath = activeEnvironment.csvPath.trim() || model.run.csvPath.trim();
      if (!getEffectiveCsvInput(effectiveCsvPath).content.trim() && !effectiveCsvPath) {
        throw new Error("调试依赖 CSV 用户数据，请先在测试环境中上传 CSV 或配置 CSV 路径。");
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
      const csvKeys = new Set(csvVariableNames.map((item) => item.toLowerCase()));
      const runtimeVars = new Set([...BUILTIN_VARIABLES, ...Object.keys(activeEnvironment.variables || {})]);
      const missingRefs = extractTemplateRefs(template.bodyTemplate).filter((name) => !resolvedVars.has(name) && !csvKeys.has(name.toLowerCase()) && !runtimeVars.has(name));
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
      const effectiveCsv = getEffectiveCsvInput(effectiveCsvPath);
      const payload = {
        host: activeEnvironment.controllerHost || model.run.host,
        port: activeEnvironment.controllerPort || model.run.port,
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
        csv_content: effectiveCsv.content,
        csv_name: effectiveCsv.displayName,
        csv_path: csvPathForAgentTarget(effectiveCsv.path),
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
      const debugLogs = trimPolledLogs(finalStatus?.logs);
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
  const controlLoadPlan = useMemo(() => normalizeUnifiedLoadPlan(model.run.loadPlan || model.run, defaultUnifiedLoadPlan(model.run.concurrency, model.run.durationSec)), [model.run]);
  const businessLoadPlan = useMemo(() => normalizeUnifiedLoadPlan(model.business.loadPlan || model.business, defaultUnifiedLoadPlan(model.business.concurrency, model.business.durationSec)), [model.business]);
  const realBusinessUnifiedLoadPlan = useMemo(() => model.realBusiness.unifiedLoadPlan || normalizeUnifiedLoadPlan({ ...model.realBusiness, loadProfile: model.realBusiness.loadMode, concurrency: model.realBusiness.totalConcurrency, durationSec: model.realBusiness.steadySec, rampUpSec: model.realBusiness.rampUpSec }, defaultUnifiedLoadPlan(model.realBusiness.totalConcurrency, model.realBusiness.steadySec)), [model.realBusiness]);
  const clientExecutionCount = Math.max(1, Math.min(Number(model.wireguardClientSim.executionClientCount || model.wireguardClientSim.clientCount || 1), model.wireguardClientSim.clientCount || 1));
  const clientBusinessDurationSec = Math.max(1, Number(model.wireguardClientSim.businessDurationSec || 300));
  const clientBusinessIntervalSec = Math.max(1, Number(model.wireguardClientSim.businessIntervalSec || 20));
  const clientBusinessExecutionMode = model.wireguardClientSim.businessExecutionMode || "continuous";
  const patchControlLoadPlan = (loadPlan: Parameters<typeof LoadPlanEditor>[0]["value"]) => {
    patchModel({ ...model, run: { ...model.run, loadPlan, loadProfile: loadPlan.model, concurrency: planPeakConcurrency(loadPlan), durationSec: planDurationSec(loadPlan) } });
  };
  const patchControlRunScenarioSelection = (scenarioIds: string[]) => {
    const selected = uniqueStrings(scenarioIds);
    setRunEnabled(Object.fromEntries(runOrder.map((id) => [id, selected.includes(id)])));
    if (controlLoadPlan.model === "staircase") {
      patchControlLoadPlan({
        ...controlLoadPlan,
        stages: controlLoadPlan.stages.map((stage) => ({
          ...stage,
          scenarioIds: selected,
          scenarioAssignments: equalScenarioAssignments(selected)
        }))
      });
    }
  };
  const patchBusinessLoadPlan = (loadPlan: Parameters<typeof LoadPlanEditor>[0]["value"]) => {
    patchModel({ ...model, business: { ...model.business, loadPlan, loadProfile: loadPlan.model, concurrency: planPeakConcurrency(loadPlan), durationSec: planDurationSec(loadPlan) } });
  };
  const patchRealBusinessUnifiedLoadPlan = (unifiedLoadPlan: Parameters<typeof LoadPlanEditor>[0]["value"]) => {
    const stages = unifiedLoadPlan.model === "staircase" ? unifiedLoadPlan.stages.map((stage) => ({ id: stage.id, name: stage.name, durationSec: stage.transitionSec + stage.holdSec, concurrency: stage.targetConcurrency, assignments: model.realBusiness.stages.find((item) => item.id === stage.id)?.assignments || [] })) : model.realBusiness.stages;
    patchRealBusiness({ unifiedLoadPlan, loadMode: unifiedLoadPlan.model, totalConcurrency: planPeakConcurrency(unifiedLoadPlan), rampUpSec: unifiedLoadPlan.model === "fixed" ? unifiedLoadPlan.rampUpSec : 0, steadySec: unifiedLoadPlan.model === "fixed" ? unifiedLoadPlan.holdSec : planDurationSec(unifiedLoadPlan), stages });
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

  const patchInterfaceTemplate = (id: string, patch: Partial<InterfaceTemplate>) => {
    patchModel({
      ...model,
      templates: model.templates.map((item) => item.id === id ? { ...item, ...patch } : item)
    });
  };

  const removeInterfaceTemplate = (id: string) => {
    patchModel({
      ...model,
      templates: model.templates.filter((item) => item.id !== id),
      scenarios: model.scenarios.map((scenario) => ({
        ...scenario,
        steps: scenario.steps.filter((step) => step.templateId !== id)
      }))
    });
  };

  const activeScenario = model.scenarios.find((s) => s.id === model.activeScenarioId);
  const selectedAgentIds = model.run.selectedAgentIds || [];
  const agentWeights = model.run.agentWeights || {};
  const selectedAgents = [...agents]
    .filter((agent) => selectedAgentIds.includes(agent.id))
    .sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
  const selectedVisibleAgentIds = selectedAgents.map((agent) => agent.id);
  const selectedWeightTotal = selectedVisibleAgentIds.reduce((acc, id) => acc + clampPercent(agentWeights[id] || 0), 0);
  const wireGuardSelectedAgentIds = model.wireguardClientSim.selectedAgentIds || [];
  const wireGuardAgentWeights = model.wireguardClientSim.agentWeights || {};
  const wireGuardSelectedAgents = [...agents]
    .filter((agent) => wireGuardSelectedAgentIds.includes(agent.id))
    .sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
  const wireGuardSelectedWeightTotal = wireGuardSelectedAgents.reduce((acc, agent) => acc + clampPercent(wireGuardAgentWeights[agent.id] || 0), 0);
  const controlCsvRequiredFields = useMemo(() => {
    const selectedIds = runOrder.filter((id) => runEnabled[id]);
    const scenarios = (selectedIds.length ? selectedIds : model.scenarios.map((s) => s.id))
      .map((id) => model.scenarios.find((scenario) => scenario.id === id))
      .filter((item): item is ScenarioModel => Boolean(item));
    const required = new Set<string>();
    const runtimeGenerated = new Set(["sessionId"]);
    const defaulted = new Set(["IP", "ControllerPort", "PublicKey", "publicKey", "host", "port", ...runtimeGenerated, ...Object.keys(activeEnvironment.variables || {})]);
    for (const scenario of scenarios) {
      const available = new Set<string>();
      for (const step of scenario.steps) {
        const tpl = model.templates.find((item) => item.id === step.templateId);
        const boundTargets = new Set((step.variableBindings || []).map((item) => item.to));
        extractTemplateRefs(tpl?.bodyTemplate || "").forEach((name) => {
          if (defaulted.has(name) || boundTargets.has(name) || available.has(name)) return;
          required.add(name);
        });
        (tpl?.extractors || []).forEach((extractor) => {
          if (extractor.key) available.add(extractor.key);
        });
      }
    }
    return [...required].sort();
  }, [activeEnvironment.variables, model.scenarios, model.templates, runEnabled, runOrder]);
  const csvInspection = useMemo(() => {
    const effective = getEffectiveCsvInput();
    if (effective.content.trim()) {
      return { mode: "content" as const, required: controlCsvRequiredFields, ...inspectCsvContent(effective.content, controlCsvRequiredFields) };
    }
    if (csvPathPreview?.content.trim()) {
      return {
        mode: "preview" as const,
        required: controlCsvRequiredFields,
        previewPath: csvPathPreview.path,
        previewError: "",
        ...inspectCsvContent(csvPathPreview.content, controlCsvRequiredFields),
        rowCount: csvPathPreview.rowCount
      };
    }
    return { mode: "path" as const, required: controlCsvRequiredFields, headers: [], rowCount: 0, missing: [], emptyInFirstRow: [], previewPath: "", previewError: csvPathPreview?.error || "" };
  }, [controlCsvRequiredFields, csvContent, csvName, activeEnvironment.csvPath, model.run.csvPath, csvPathPreview]);
  const csvVariableNames = useMemo(() => csvInspection.headers || [], [csvInspection.headers]);
  const controlScenarioOptions = useMemo(() => model.scenarios.map((item) => ({ label: item.name, value: item.id })), [model.scenarios]);
  const businessScenarioOptions = useMemo(() => model.business.scenarios.map((item) => ({ label: item.name, value: item.id })), [model.business.scenarios]);
  const scenarioNames = (ids?: string[], kind: "control" | "business" = "control") => {
    const source = kind === "business" ? model.business.scenarios : model.scenarios;
    return (ids || [])
      .map((id) => source.find((item) => item.id === id)?.name || id)
      .filter(Boolean)
      .join(", ") || "-";
  };
  const maxPhaseConcurrency = (phases?: Array<{ concurrency: number }>) => (phases || []).reduce((acc, phase) => Math.max(acc, Math.max(0, Number(phase.concurrency || 0))), 0);
  const controlThreeStageMaxConcurrency = model.run.stages?.length ? Math.max(...model.run.stages.map((stage) => stage.target.kind === "concurrency" ? Number(stage.target.target || 0) : 0)) : maxPhaseConcurrency(model.run.threeStagePhases);
  const businessThreeStageMaxConcurrency = model.business.stages?.length ? Math.max(...model.business.stages.map((stage) => stage.target.kind === "concurrency" ? Number(stage.target.target || 0) : 0)) : maxPhaseConcurrency(model.business.threeStagePhases);
  const controlThreeStageInvalid = model.run.loadProfile === "staircase" && controlThreeStageMaxConcurrency > model.run.concurrency;
  const businessThreeStageInvalid = model.business.loadProfile === "staircase" && businessThreeStageMaxConcurrency > model.business.concurrency;
  const patchControlThreeStagePhase = (key: "warmup" | "steady" | "cooldown", patch: Partial<NonNullable<AppModel["run"]["threeStagePhases"]>[number]>) => {
    const fallbackId = runOrder.find((id) => runEnabled[id]) || model.scenarios[0]?.id || "";
    const base = model.run.threeStagePhases?.length ? model.run.threeStagePhases : [
      { key: "warmup" as const, name: "预热", concurrency: Math.max(1, Math.floor(model.run.concurrency * 0.4)), scenarioIds: fallbackId ? [fallbackId] : [] },
      { key: "steady" as const, name: "稳态", concurrency: Math.max(1, Math.floor(model.run.concurrency * 0.4)), scenarioIds: fallbackId ? [fallbackId] : [] },
      { key: "cooldown" as const, name: "冷却", concurrency: Math.max(1, model.run.concurrency - Math.max(1, Math.floor(model.run.concurrency * 0.4)) * 2), scenarioIds: fallbackId ? [fallbackId] : [] }
    ];
    const next = base.map((phase) => phase.key === key ? { ...phase, ...patch } : phase);
    patchModel({ ...model, run: { ...model.run, threeStagePhases: next, stages: next.map((phase, index) => ({
      id: `preset-${phase.key}-${index}`,
      name: phase.name,
      durationSec: phase.key === "warmup" ? model.run.warmupSec : phase.key === "steady" ? model.run.steadySec : model.run.cooldownSec,
      target: { kind: "concurrency", target: phase.concurrency, unit: "user" },
      scenarioIds: phase.scenarioIds
    })) } });
  };
  const patchBusinessThreeStagePhase = (key: "warmup" | "steady" | "cooldown", patch: Partial<NonNullable<AppModel["business"]["threeStagePhases"]>[number]>) => {
    const fallbackIds = selectedBusinessScenarios.length ? selectedBusinessScenarios.map((item) => item.id) : (model.business.scenarios[0]?.id ? [model.business.scenarios[0].id] : []);
    const base = model.business.threeStagePhases?.length ? model.business.threeStagePhases : [
      { key: "warmup" as const, name: "预热", concurrency: Math.max(1, Math.floor(model.business.concurrency * 0.4)), scenarioIds: fallbackIds },
      { key: "steady" as const, name: "稳态", concurrency: Math.max(1, Math.floor(model.business.concurrency * 0.4)), scenarioIds: fallbackIds },
      { key: "cooldown" as const, name: "冷却", concurrency: Math.max(1, model.business.concurrency - Math.max(1, Math.floor(model.business.concurrency * 0.4)) * 2), scenarioIds: fallbackIds }
    ];
    const next = base.map((phase) => phase.key === key ? { ...phase, ...patch } : phase);
    patchModel({ ...model, business: { ...model.business, threeStagePhases: next, stages: next.map((phase, index) => ({
      id: `preset-${phase.key}-${index}`,
      name: phase.name,
      durationSec: phase.key === "warmup" ? model.business.warmupSec : phase.key === "steady" ? model.business.steadySec : model.business.cooldownSec,
      target: { kind: "concurrency", target: phase.concurrency, unit: "worker" },
      scenarioIds: phase.scenarioIds
    })) } });
  };
  const patchControlStageDuration = (name: string, durationSec: number) => {
    const safe = Math.max(1, Number(durationSec || 1));
    const legacy = name === "预热" ? { warmupSec: safe } : name === "稳态" ? { steadySec: safe } : name === "冷却" ? { cooldownSec: safe } : {};
    patchModel({ ...model, run: { ...model.run, ...legacy, stages: (model.run.stages || []).map((stage) => stage.name === name ? { ...stage, durationSec: safe } : stage) } });
  };
  const patchBusinessStageDuration = (name: string, durationSec: number) => {
    const safe = Math.max(1, Number(durationSec || 1));
    const legacy = name === "预热" ? { warmupSec: safe } : name === "稳态" ? { steadySec: safe } : name === "冷却" ? { cooldownSec: safe } : {};
    patchModel({ ...model, business: { ...model.business, ...legacy, stages: (model.business.stages || []).map((stage) => stage.name === name ? { ...stage, durationSec: safe } : stage) } });
  };  const patchControlStage = (name: string, patch: { name?: string; durationSec?: number; target?: { kind: "concurrency"; target: number; unit: "user" }; scenarioIds?: string[] }) => {
    const stages = model.run.stages || [];
    patchModel({ ...model, run: { ...model.run, stages: stages.map((stage) => stage.name === name ? { ...stage, ...patch, target: patch.target || stage.target } : stage) } });
  };
  const patchBusinessStage = (name: string, patch: { name?: string; durationSec?: number; target?: { kind: "concurrency"; target: number; unit: "worker" }; scenarioIds?: string[] }) => {
    const stages = model.business.stages || [];
    patchModel({ ...model, business: { ...model.business, stages: stages.map((stage) => stage.name === name ? { ...stage, ...patch, target: patch.target || stage.target } : stage) } });
  };  const loadPhasesPreview = useMemo(() => {
    const firstScenarioId = runOrder.find((id) => runEnabled[id]) || model.scenarios[0]?.id || "";
    return buildControlLoadPhasesPreview(model, firstScenarioId).map((phase) => ({
      ...phase,
      key: phase.name,
      scenarioName: scenarioNames(String(phase.scenarioRef || "").split(",").map((item) => item.trim()).filter(Boolean), "control")
    }));
  }, [model, runEnabled, runOrder]);
  const businessLoadPhasesPreview = useMemo(() => buildBusinessLoadPhases(model.business), [model.business]);
  const controlLoadTotalDuration = useMemo(() => loadPhasesPreview.reduce((acc, phase) => {
    return acc + Math.max(0, Number((phase as any).durationSec || 0));
  }, 0), [loadPhasesPreview]);
  const businessLoadTotalDuration = useMemo(() => businessLoadPhasesPreview.reduce((acc, phase) => acc + phase.durationSec, 0), [businessLoadPhasesPreview]);
  const controlLiveObservation = useMemo(() => {
    const jobs = executionJobs.filter((job) => !String(job.jobId || "").startsWith("mixed-"));
    if (!jobs.length && !summaryRaw) return null;
    const configuredStages = controlLoadPlan.model === "staircase"
      ? controlLoadPlan.stages.map((stage, index) => ({
        id: stage.id,
        name: stage.name || `阶段 ${index + 1}`,
        durationSec: Math.max(1, Number(stage.transitionSec || 0) + Number(stage.holdSec || 0)),
        concurrency: Math.max(1, Number(stage.targetConcurrency || 0))
      }))
      : [{ id: "fixed", name: "固定并发", durationSec: Math.max(1, controlLoadTotalDuration || Number(model.run.durationSec || 0)), concurrency: Math.max(1, Number(model.run.concurrency || 0)) }];
    const continuousStaircase = controlLoadPlan.model === "staircase" && jobs.length > 0 && jobs.every((job) => !job.phaseId);
    const totalElapsedSec = Math.max(...jobs.map((job) => secondsBetween(job.startedAt, job.finishedAt)), 0) || elapsedSec;
    let phaseElapsedSec = totalElapsedSec;
    let scheduledStage = configuredStages[0];
    const staircaseCompleted = continuousStaircase && jobs.every((job) => job.status === "done");
    if (staircaseCompleted) {
      scheduledStage = configuredStages[configuredStages.length - 1] || configuredStages[0];
      phaseElapsedSec = scheduledStage?.durationSec || 0;
    } else if (continuousStaircase) {
      for (const stage of configuredStages) {
        if (phaseElapsedSec < stage.durationSec) {
          scheduledStage = stage;
          break;
        }
        phaseElapsedSec -= stage.durationSec;
        scheduledStage = stage;
      }
    }
    const currentStage = continuousStaircase
      ? scheduledStage
      : configuredStages.find((stage) => jobs.some((job) => job.phaseId === stage.id && !isTerminalJobStatus(job.status)))
        || [...configuredStages].reverse().find((stage) => jobs.some((job) => job.phaseId === stage.id))
        || configuredStages[0];
    const currentJobs = continuousStaircase
      ? jobs
      : currentStage && controlLoadPlan.model === "staircase"
      ? jobs.filter((job) => job.phaseId === currentStage.id)
      : jobs;
    const currentSummary = mergeSummaries(currentJobs.map((job) => job.summary));
    const elapsedFromJobs = Math.max(...currentJobs.map((job) => secondsBetween(job.startedAt, job.finishedAt)), 0);
    const elapsedSecValue = continuousStaircase
      ? phaseElapsedSec
      : elapsedFromJobs || Number(currentSummary?.elapsed_sec || 0) || elapsedSec;
    const plannedSecValue = Math.max(1, Number(currentStage?.durationSec || controlLoadTotalDuration || model.run.durationSec || 0));
    const continuousSummary = continuousStaircase ? mergeSummaries(jobs.map((job) => job.summary)) : null;
    const stageRows = configuredStages.map((stage) => {
      const stageJobs = controlLoadPlan.model === "staircase" ? jobs.filter((job) => job.phaseId === stage.id) : jobs;
      const stageSummary = mergeSummaries(stageJobs.map((job) => job.summary));
      const runtimeStage = Array.isArray(continuousSummary?.load_stages)
        ? continuousSummary.load_stages.find((item: any) => String(item?.name || "") === stage.name)
        : null;
      return {
        key: stage.id,
        name: stage.name,
        duration: `${stage.durationSec}s`,
        concurrency: stage.concurrency,
        total_steps: Number(runtimeStage?.total_steps ?? stageSummary?.total_steps ?? 0),
        success: Number(runtimeStage?.success ?? runtimeStage?.successful_steps ?? stageSummary?.successful_steps ?? 0),
        fail: Number(runtimeStage?.fail ?? runtimeStage?.failed_steps ?? stageSummary?.failed_steps ?? 0),
        rps: Number(runtimeStage?.rps ?? runtimeStage?.overall_rps ?? stageSummary?.overall_rps ?? 0)
      };
    });
    return {
      configuredConcurrency: Number(currentStage?.concurrency || model.run.concurrency || 0),
      activeWorkers: continuousStaircase
        ? Number(currentStage?.concurrency || 0)
        : currentJobs.filter((job) => !isTerminalJobStatus(job.status)).reduce((acc, job) => acc + Number(job.concurrency || 0), 0),
      elapsedSec: elapsedSecValue,
      plannedSec: plannedSecValue,
      remainingSec: Math.max(0, plannedSecValue - elapsedSecValue),
      currentStage: currentStage?.name || "",
      currentStageId: currentStage?.id || "",
      stageRows,
      jobRows: currentJobs.map((job) => ({
        key: job.jobId || job.label,
        agent: job.label || job.agentId || "-",
        jobId: job.jobId || "-",
        status: job.status || "-",
        concurrency: Number(job.concurrency || 0),
        error: job.error || mixedJobErrorDetail(job)
      }))
    };
  }, [controlLoadPlan, controlLoadTotalDuration, elapsedSec, executionJobs, model.run.concurrency, model.run.durationSec, summaryRaw]);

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
      const latestAgents = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
      setAgents(latestAgents);
      const targets = latestAgents
        .filter((agent) => selectedAgentIds.includes(agent.id) && agent.base_url)
        .map((agent) => ({
          id: agent.id,
          label: agentDisplayName(agent),
          baseUrl: agent.base_url,
          host: agent.host || safeUrlHostname(agent.base_url),
          weight: clampPercent(agentWeights[agent.id] || 0),
          version: agent.version || "",
          mixed_journey: agent.mixed_journey,
          real_business: agent.real_business
        }));
      if (!targets.length) throw new Error("远程模式已开启，请先选择至少一个在线 Agent");
      const onlineTargets = targets.filter((target) => {
        const agent = latestAgents.find((item) => item.id === target.id);
        return agent?.status === "online";
      });
      if (!onlineTargets.length) {
        throw new Error("远程模式已开启，但所选 Agent 在 manager 刷新后均为离线。请先在压测环境中刷新状态或诊断节点。");
      }
      const enrichedTargets = await Promise.all(onlineTargets.map(async (target) => {
        try {
          const health = await proxyAgent(target.baseUrl, "/health") as any;
          return {
            ...target,
            version: String(health.version || target.version || ""),
            mixed_journey: health.mixed_journey === true,
            real_business: health.real_business === true
          };
        } catch {
          return target;
        }
      }));
      return enrichedTargets;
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

  const cmdLine = useMemo(() => {
    const selected = runOrder.filter((id) => runEnabled[id]).join(",");
    const wireGuardKeyStrategy = model.run.wireGuardKeyStrategy || "static";
    const wireGuardPeerPublicKey = model.run.wireGuardPeerPublicKey?.trim() || DEFAULT_WIREGUARD_PEER_PUBLIC_KEY;
    const wireGuardEndpoint = model.run.wireGuardEndpoint?.trim() || "";
    const csvPath = activeEnvironment.csvPath || model.run.csvPath;
    return [
      "./quic-loader",
      `-host=${activeEnvironment.controllerHost || model.run.host}`,
      `-port=${activeEnvironment.controllerPort || model.run.port}`,
      `-csv=${csvName || csvPath}`,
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
  }, [model, runOrder, runEnabled, activeEnvironment.controllerHost, activeEnvironment.controllerPort, activeEnvironment.csvPath, csvName]);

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
      if (seedPollTimerRef.current) {
        window.clearInterval(seedPollTimerRef.current);
      }
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
      }
      if (tunnelPollTimerRef.current) {
        window.clearInterval(tunnelPollTimerRef.current);
      }
      if (businessPollTimerRef.current) {
        window.clearInterval(businessPollTimerRef.current);
      }
      if (wireGuardClientsPollTimerRef.current) {
        window.clearInterval(wireGuardClientsPollTimerRef.current);
      }
      compositeRunningRef.current = false;
      finalPullTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      finalPullTimersRef.current = [];
    };
  }, []);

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
    patchScenario({ ...scenario, steps: nextSteps });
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

  const patchSSHAgentForm = (key: string, patch: Partial<SSHAgentForm>) => {
    setSshAgentForms((prev) => prev.map((item) => item.key === key ? { ...item, ...patch } : item));
  };

  const sshAgentPayload = (form: SSHAgentForm) => ({
    name: form.name.trim(),
    host: form.host.trim(),
    port: Number(form.port) || 22,
    user: form.user.trim(),
    password: form.password,
    private_key: form.privateKey,
    local_port: Number(form.localPort) || 0,
    remote_agent_host: form.remoteAgentHost.trim() || "127.0.0.1",
    remote_agent_port: Number(form.remoteAgentPort) || 18080,
    install_dir: form.installDir.trim() || "$HOME/quic-remote",
    auth_token: agentToken.trim(),
    ensure_agent: form.ensureAgent,
    upload_bundle: form.uploadBundle,
    auto_reconnect: form.autoReconnect
  });

  const testSSHAgent = async (form: SSHAgentForm) => {
    if (!form.host.trim() || !form.user.trim()) {
      message.warning("请填写 SSH 地址和用户名");
      return;
    }
    setSshAgentLoading(true);
    try {
      const resp = await testSSHManagedAgent(managerBase, sshAgentPayload(form));
      Modal.success({
        title: "SSH 连接测试通过",
        width: 640,
        content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6 }}>{resp.output || "OK"}</pre>
      });
    } catch (error) {
      Modal.error({
        title: "SSH 托管 Agent 连接失败",
        width: 860,
        content: (
          <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6, maxHeight: 420, overflow: "auto" }}>
            {(error as Error).message}
          </pre>
        )
      });
    } finally {
      setSshAgentLoading(false);
    }
  };

  const connectSSHAgent = async (form: SSHAgentForm) => {
    if (!form.host.trim() || !form.user.trim()) {
      message.warning("请填写 SSH 地址和用户名");
      return;
    }
    setSshAgentLoading(true);
    try {
      const resp = await connectSSHManagedAgent(managerBase, sshAgentPayload(form));
      await fetchAgents();
      Modal.success({
        title: "SSH 托管 Agent 已连接",
        width: 760,
        content: (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Text>GUI 后续将通过 <Text code>{resp.base_url}</Text> 访问远端 Agent。</Text>
            <Text type="secondary">远端地址: {resp.remote_url || `${form.remoteAgentHost}:${form.remoteAgentPort}`}</Text>
            {resp.logs?.length ? <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6, maxHeight: 320, overflow: "auto" }}>{resp.logs.join("\n")}</pre> : null}
          </Space>
        )
      });
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSshAgentLoading(false);
    }
  };

  const disconnectSSHAgent = async (agent: Agent) => {
    try {
      await disconnectSSHManagedAgent(managerBase, { id: agent.id, base_url: agent.base_url });
      message.success("SSH 隧道已断开");
      await fetchAgents();
    } catch (error) {
      message.error((error as Error).message);
    }
  };

  const updateSelectedAgentIds = (nextIds: string[]) => {
    const avg = nextIds.length ? Math.floor(100 / nextIds.length) : 0;
    const nextWeights: Record<string, number> = {};
    nextIds.forEach((id, index) => {
      nextWeights[id] = index === nextIds.length - 1 ? 100 - avg * (nextIds.length - 1) : avg;
    });
    patchModel({ ...model, run: { ...model.run, selectedAgentIds: nextIds, agentWeights: nextWeights } });
  };

  const patchAgentWeight = (agentId: string, weight: number) => {
    patchModel({ ...model, run: { ...model.run, agentWeights: { ...agentWeights, [agentId]: clampPercent(weight) } } });
  };

  const updateWireGuardSelectedAgentIds = (nextIds: string[]) => {
    const avg = nextIds.length ? Math.floor(100 / nextIds.length) : 0;
    const nextWeights: Record<string, number> = {};
    nextIds.forEach((id, index) => {
      nextWeights[id] = index === nextIds.length - 1 ? 100 - avg * (nextIds.length - 1) : avg;
    });
    patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, selectedAgentIds: nextIds, agentWeights: nextWeights } });
  };

  const patchWireGuardAgentWeight = (agentId: string, weight: number) => {
    patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, agentWeights: { ...wireGuardAgentWeights, [agentId]: clampPercent(weight) } } });
  };

  const renderAgentAssignmentCard = (title = "Agent 压测分配") => (
    <Card size="small" title={<SectionTitle title={title} help="按权重把本专项压测任务分配到已选择的远程 Agent；权重合计需要为 100%。" />}>
      {model.run.remoteEnabled ? (
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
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
                      updateSelectedAgentIds(nextIds);
                    }}
                  />
                )
              },
              { title: "Agent", width: 180, render: (_, agent: Agent) => agentDisplayName(agent) },
              { title: "地址", dataIndex: "base_url" },
              { title: "状态", width: 100, render: (_, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
              {
                title: "分压权重",
                width: 160,
                render: (_, agent: Agent) => (
                  <InputNumber
                    min={0}
                    max={100}
                    addonAfter="%"
                    disabled={!selectedVisibleAgentIds.includes(agent.id)}
                    value={clampPercent(agentWeights[agent.id] || 0)}
                    onChange={(v) => patchAgentWeight(agent.id, Number(v) || 0)}
                  />
                )
              }
            ]}
          />
          <Text type={selectedWeightTotal === 100 ? "secondary" : "danger"}>
            Agent 分压总和: {selectedWeightTotal}%{selectedWeightTotal < 100 ? `，剩余 ${100 - selectedWeightTotal}%` : selectedWeightTotal > 100 ? `，超出 ${selectedWeightTotal - 100}%` : ""}
          </Text>
        </Space>
      ) : (
        <Alert type="info" showIcon message="当前为本地执行；开启远程执行后可在这里选择多 Agent 并配置分压权重。" />
      )}
    </Card>
  );

  const renderSSHManagedAgentPanel = () => (
    <Card
      size="small"
      title={<SectionTitle title="SSH 托管 Agent" help="客户压测机只开放 SSH 端口时开启。GUI 会为每台机器建立本地端口转发，后续仍按普通 Agent 选择和执行。" />}
      extra={<Switch checked={sshManagedEnabled} onChange={setSshManagedEnabled} checkedChildren="开启" unCheckedChildren="关闭" />}
    >
      {sshManagedEnabled ? (
        <Space direction="vertical" style={{ width: "100%" }} size={10}>
          <Alert
            type="info"
            showIcon
            message="GUI 会通过 SSH 建立本地端口转发，把远端 127.0.0.1:18080 映射为本机 127.0.0.1:本地端口。SSH 托管 Agent 本身可使用普通用户目录；WireGuard namespace、路由和 wg 操作仍需要 root 或 CAP_NET_ADMIN。"
          />
          {sshAgentForms.map((form, index) => (
            <Card
              key={form.key}
              size="small"
              title={`SSH 托管节点 ${index + 1}`}
              extra={<Button size="small" danger disabled={sshAgentForms.length <= 1} onClick={() => setSshAgentForms((prev) => prev.filter((item) => item.key !== form.key))}>删除</Button>}
            >
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <Space wrap>
                  <Input addonBefore="节点名称" placeholder="客户压测机-01" value={form.name} style={{ width: 260 }} onChange={(e) => patchSSHAgentForm(form.key, { name: e.target.value })} />
                  <Input addonBefore="SSH地址" placeholder="公网SSH地址/堡垒机地址" value={form.host} style={{ width: 300 }} onChange={(e) => patchSSHAgentForm(form.key, { host: e.target.value })} />
                  <InputNumber addonBefore="SSH端口" min={1} max={65535} value={form.port} style={{ width: 160 }} onChange={(v) => patchSSHAgentForm(form.key, { port: Number(v) || 22 })} />
                  <Input addonBefore="用户名" placeholder="普通用户或 root" value={form.user} style={{ width: 180 }} onChange={(e) => patchSSHAgentForm(form.key, { user: e.target.value })} />
                  <Input.Password addonBefore="密码" placeholder={form.autoReconnect ? "将用于自动恢复 SSH 隧道" : "不保存，仅本次连接使用"} value={form.password} style={{ width: 260 }} onChange={(e) => patchSSHAgentForm(form.key, { password: e.target.value })} />
                </Space>
                <Space wrap>
                  <Input addonBefore="远端目录" placeholder="$HOME/quic-remote" value={form.installDir} style={{ width: 330 }} onChange={(e) => patchSSHAgentForm(form.key, { installDir: e.target.value })} />
                  <Input addonBefore="远端Agent" value={form.remoteAgentHost} style={{ width: 220 }} onChange={(e) => patchSSHAgentForm(form.key, { remoteAgentHost: e.target.value })} />
                  <InputNumber addonBefore="远端端口" min={1} max={65535} value={form.remoteAgentPort} style={{ width: 170 }} onChange={(v) => patchSSHAgentForm(form.key, { remoteAgentPort: Number(v) || 18080 })} />
                  <InputNumber addonBefore="本地端口" placeholder="自动" min={0} max={65535} value={form.localPort || undefined} style={{ width: 170 }} onChange={(v) => patchSSHAgentForm(form.key, { localPort: Number(v) || 0 })} />
                  <Checkbox checked={form.uploadBundle} onChange={(e) => patchSSHAgentForm(form.key, { uploadBundle: e.target.checked })}>自动上传/更新运行文件</Checkbox>
                  <Checkbox checked={form.ensureAgent} onChange={(e) => patchSSHAgentForm(form.key, { ensureAgent: e.target.checked })}>连接前尝试启动远端 Agent</Checkbox>
                  <Checkbox checked={form.autoReconnect} onChange={(e) => patchSSHAgentForm(form.key, { autoReconnect: e.target.checked })}>记住凭据并自动恢复</Checkbox>
                </Space>
                {form.user.trim() !== "" && form.user.trim() !== "root" && form.installDir.trim().startsWith("/opt/") ? (
                  <Alert
                    type="warning"
                    showIcon
                    message="当前是普通用户但远端目录位于 /opt，通常会因为没有写入权限导致上传失败。建议改为 $HOME/quic-remote 或 /home/用户名/quic-remote。"
                  />
                ) : null}
                <Input.TextArea
                  rows={3}
                  placeholder={form.autoReconnect ? "私钥可选。勾选自动恢复时会保存到本地 manager store，用于 GUI 重启后重建 SSH 隧道。" : "私钥可选。填私钥时可以不填密码；不会保存。"}
                  value={form.privateKey}
                  onChange={(e) => patchSSHAgentForm(form.key, { privateKey: e.target.value })}
                />
                <Space wrap>
                  <Button loading={sshAgentLoading} onClick={() => testSSHAgent(form)}>测试 SSH</Button>
                  <Button type="primary" loading={sshAgentLoading} onClick={() => connectSSHAgent(form)}>建立 SSH 托管 Agent</Button>
                </Space>
              </Space>
            </Card>
          ))}
          <Button onClick={() => setSshAgentForms((prev) => [...prev, newSSHAgentForm()])}>添加 SSH 托管 Agent</Button>
        </Space>
      ) : (
        <Text type="secondary">开启后可配置一台或多台只开放 SSH 的客户压测机，并通过隧道托管为普通 Agent 使用。</Text>
      )}
    </Card>
  );

  const deleteAgent = async (agent: Agent) => {
    try {
      await deleteAgentById(managerBase, agent.id);
      await fetchAgents();
      message.success("Agent 已删除");
    } catch (e) {
      message.error(`删除 Agent 失败: ${(e as Error).message}`);
    }
  };

  const updateRemoteAgent = async (agent: Agent) => {
    const versionInfo = agentUpdateState(agent);
    if (versionInfo.status === "latest") {
      message.info("当前 Agent 已是最新版本");
      return;
    }
    try {
      message.loading({ content: `正在更新 ${agentDisplayName(agent)} ...`, key: `agent-update-${agent.id}` });
      const resp = await updateAgent(managerBase, { id: agent.id, base_url: agent.base_url });
      const jobText = resp.job_id ? `任务 ${resp.job_id}` : "更新请求";
      message.loading({ content: `${jobText} 已下发，等待 ${agentDisplayName(agent)} 重启并上报构建修订 ...`, key: `agent-update-${agent.id}` });
      let latestVersion = agent.version || "";
      let latestBuild = agent.bundle_revision || "";
      let latestAgents: Agent[] = [];
      for (let i = 0; i < 40; i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        try {
          await refreshAgents(managerBase);
          latestAgents = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
          setAgents(latestAgents);
          const updated = latestAgents.find((item) => item.id === agent.id || item.base_url === agent.base_url);
          latestVersion = updated?.version || latestVersion;
          latestBuild = updated?.bundle_revision || latestBuild;
          if (updated && agentUpdateState(updated).status === "latest") {
            message.success({ content: `${agentDisplayName(updated)} 已更新完成：${agentBuildRevisionLabel(updated)}`, key: `agent-update-${agent.id}`, duration: 5 });
            return;
          }
          message.loading({ content: `${jobText} 已下发，正在确认 ${agentDisplayName(agent)} 重启（${i + 1}/40）...`, key: `agent-update-${agent.id}` });
        } catch {
          // The agent may be restarting. Keep polling until timeout.
        }
      }
      throw new Error(`更新任务已下发，但 ${agentDisplayName(agent)} 未在 60 秒内上报最新构建，当前功能版本 ${latestVersion || "未知"}，构建修订 ${latestBuild ? latestBuild.slice(0, 8) : "未知"}。请查看 Agent 诊断或重新执行安装命令。`);
    } catch (e) {
      message.error({ content: `更新 Agent 失败: ${(e as Error).message}`, key: `agent-update-${agent.id}` });
      await fetchAgents();
    }
  };

  const saveAgentDisplayName = async (agent: Agent, displayName: string) => {
    const normalized = displayName.trim();
    if ((agent.display_name || "") === normalized) return;
    try {
      await renameAgent(managerBase, { id: agent.id, base_url: agent.base_url }, normalized);
      setAgents((prev) => prev.map((item) => item.id === agent.id ? { ...item, display_name: normalized } : item));
      message.success("Agent 显示名称已保存");
      await fetchAgents();
    } catch (e) {
      message.error((e as Error).message);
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
      title: `Agent 诊断 - ${agentDisplayName(agent)}`,
      width: 760,
      content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6 }}>{lines.join("\n")}</pre>
    });
  };

  const showAgentRuntimeInfo = async (agent: Agent) => {
    const lines: string[] = [];
    lines.push(`Agent: ${agentDisplayName(agent)}`);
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
      title: `Agent 运行信息 - ${agentDisplayName(agent)}`,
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
        mark(ok, `${agentDisplayName(agent)} ${agent.base_url} ${ok ? "可达" : "不可达"}`);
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

  const createRunPayload = (scenarioContent: string, concurrency: number, overrides: Partial<{ durationSec: number; timeoutSec: number; csvPath: string; targetBaseUrl: string; loadPlan: unknown }> = {}) => {
    const effectiveCsv = getEffectiveCsvInput(overrides.csvPath);
    const loadPlan = agentLoadPlan(overrides.loadPlan ?? model.run.loadPlan, defaultUnifiedLoadPlan(model.run.concurrency, model.run.durationSec));
    const plannedDurationSec = agentLoadPlanDurationSec(loadPlan);
    const durationSec = overrides.durationSec ?? (plannedDurationSec || model.run.durationSec);
    return {
      host: activeEnvironment.controllerHost || model.run.host,
      port: activeEnvironment.controllerPort || model.run.port,
      public_key: model.run.publicKey?.trim() || DEFAULT_PUBLIC_KEY,
      ...createWireGuardRunFields(model),
      username: "",
      duration: `${durationSec}s`,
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
      csv_content: effectiveCsv.content,
      csv_name: effectiveCsv.displayName,
      csv_path: csvPathForAgentTarget(effectiveCsv.path, overrides.targetBaseUrl),
      scenario_content: scenarioContent,
      scenario_name: "scenario.generated.json",
      user_context_output: "user_contexts.jsonl",
      load_plan: loadPlan
    };
  };

  const generateBusinessContextOnce = async () => {
    if (businessContextGenerating) return;
    const scenario = activeScenario || model.scenarios[0];
    if (!scenario) {
      message.error("请先创建控制层场景，才能生成业务上下文");
      return;
    }
    if (!getEffectiveCsvInput().content && !(model.run.csvPath.trim() || activeEnvironment.csvPath.trim())) {
      message.error("请先在测试环境中上传 CSV，或填写执行端可读取的 CSV 路径");
      return;
    }
    setBusinessContextGenerating(true);
    try {
      const local = await ensureManagedLocalAgent();
      const localBaseUrl = local.base_url || "http://127.0.0.1:18080";
      const scenarioContent = buildScenarioContent(model, [scenario.id], { [scenario.id]: true }, { includePhases: false });
      const payload = {
        ...createRunPayload(scenarioContent, 1, { targetBaseUrl: localBaseUrl }),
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
      let contextContent = "";
      try {
        const file = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/file?name=user_contexts.jsonl`) as RemoteJobFileResponse;
        contextContent = String(file.content || "");
      } catch (readError) {
        setBusinessLog((prev) => [...prev, `[WARN] 自动读取上下文内容失败: ${(readError as Error).message}`].slice(-240));
      }
      patchModel({
        ...model,
        business: {
          ...model.business,
          contextContent,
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

  const generateWireGuardContexts = async () => {
    if (wireGuardContextGenerating) return;
    const scenario = activeScenario || model.scenarios[0];
    if (!scenario) {
      message.error("请先创建控制层登录/策略场景，才能生成客户端上下文");
      return;
    }
    if ((model.run.wireGuardKeyStrategy || "per_user") !== "per_user") {
      message.error("客户端上下文生成需要使用“按用户/devId生成”公钥策略");
      return;
    }
    const effectiveCsv = getEffectiveCsvInput();
    if (!effectiveCsv.content.trim()) {
      message.error("请先上传完整 CSV。客户端上下文生成需要校验每个上下文对应一条 CSV 数据。");
      return;
    }
    const csvRows = Math.max(0, effectiveCsv.content.split(/\r?\n/).filter((line) => line.trim()).length - 1);
    const target = Math.max(1, Math.floor(Number(wireGuardContextTarget) || 1));
    if (csvRows < target) {
      message.error(`CSV 只有 ${csvRows} 条数据，不足以生成 ${target} 个客户端上下文。`);
      return;
    }
    setWireGuardContextGenerating(true);
    try {
      const local = await ensureManagedLocalAgent();
      const localBaseUrl = local.base_url || "http://127.0.0.1:18080";
      const scenarioContent = buildScenarioContent(model, [scenario.id], { [scenario.id]: true }, { includePhases: false });
      const { load_plan: _loadPlan, ...payload } = createRunPayload(scenarioContent, 1, { targetBaseUrl: localBaseUrl });
      const generationConcurrency = Math.min(20, target);
      const started = await proxyAgent(localBaseUrl, "/api/run/start", "POST", {
        ...payload,
        duration: "1s",
        iterations: target,
        concurrency: generationConcurrency,
        precheck: false,
        access_policy_rps: 0
      }) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回上下文生成任务ID");

      let status: RemoteStatusResponse | null = null;
      while (!status || !isTerminalJobStatus(status.status)) {
        await sleep(status ? 1000 : 500);
        status = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/status?log_tail=120`) as RemoteStatusResponse;
      }
      if (status.status !== "done") {
        throw new Error(status.error || "客户端上下文生成失败，请查看执行日志");
      }
      const file = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/file?name=user_contexts.jsonl`) as RemoteJobFileResponse;
      if (file.truncated) throw new Error("生成的上下文文件超过读取上限，无法安全同步到客户端专项");
      const contextContent = String(file.content || "").trim();
      const contextRows = splitWireGuardContextLines(contextContent).length;
      if (contextRows < target) {
        throw new Error(`仅生成 ${contextRows} 条有效上下文，目标为 ${target}。请检查登录/策略链路和任务日志。`);
      }
      patchModel({
        ...model,
        business: {
          ...model.business,
          contextContent: `${contextContent}\n`,
          contextPath: file.path || "user_contexts.jsonl"
        }
      });
      const stats = summarizeWireGuardContextContent(contextContent);
      setBusinessLog((prev) => [
        ...prev,
        `客户端专项已独立生成 ${contextRows} 条上下文: ${file.path || "user_contexts.jsonl"}`,
        `上下文生成任务ID: ${started.job_id}`,
        `生成并发: ${generationConcurrency}（不使用控制层压测模型）`,
        `上下文摘要: 私钥 ${stats.uniquePrivateKeys} 个，公钥 ${stats.uniquePublicKeys} 个`
      ].slice(-240));
      message.success(`已生成 ${contextRows} 条客户端上下文，可继续创建客户端池`);
    } catch (error) {
      message.error(`生成客户端上下文失败: ${(error as Error).message}`);
    } finally {
      setWireGuardContextGenerating(false);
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
      steps: scenario?.mode === "weighted_random" ? normalizeBusinessStepWeights(nextSteps) : nextSteps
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

  const hydrateControlTrendFromTimeline = async (jobs: ExecutionJob[], historyId: string) => {
    const timelineJobs = jobs.filter((job) => job.baseUrl && job.jobId && isTerminalJobStatus(job.status));
    if (!timelineJobs.length) return;
    const settled = await Promise.allSettled(timelineJobs.map(async (job) => {
      const file = await proxyAgent(job.baseUrl, `/api/run/${job.jobId}/file?name=timeline.csv`) as RemoteJobFileResponse;
      return parseControlTimelineCsv(file.content || "", 5, job.summary);
    }));
    const series = settled
      .filter((item): item is PromiseFulfilledResult<TrendPoint[]> => item.status === "fulfilled")
      .map((item) => item.value)
      .filter((points) => points.length);
    const timelineTrend = mergeControlTrendSeries(series);
    if (!timelineTrend.length) return;
    trendPointsRef.current = timelineTrend;
    setTrendPoints(timelineTrend);
    if (historyId) {
      const updated = updateRunHistory(historyId, { trend: timelineTrend });
      if (updated) {
        upsertManagerHistory(managerBase, updated).catch(() => undefined);
        setHistory(listRunHistory());
      }
    }
  };

  const applyMergedSummary = (jobs: ExecutionJob[], source: string): boolean => {
    const merged = mergeSummaries(jobs.map((job) => job.summary));
    if (!merged) return false;
    const phaseGroups = new Map<string, any[]>();
    jobs.filter((job) => job.phaseName && job.summary).forEach((job) => {
      const group = phaseGroups.get(job.phaseName!) || [];
      group.push(job.summary);
      phaseGroups.set(job.phaseName!, group);
    });
    if (phaseGroups.size) {
      (merged as any).phase_summaries = [...phaseGroups.entries()].map(([name, summaries]) => ({ name, summary: mergeSummaries(summaries) }));
    }
    const parsedRows = parseSummaryObject(merged);
    setSummaryRaw(merged);
    setRows(parsedRows);
    setResultSource(source);
    const nextTrend = appendTrendPoint(trendPointsRef.current, buildTrendPoint(parsedRows));
    trendPointsRef.current = nextTrend;
    setTrendPoints(nextTrend);
    if (activeHistoryIdRef.current) {
      const phasePoll = source.startsWith("control-phase-");
      const allTerminal = jobs.every((job) => isTerminalJobStatus(job.status));
      const status = phasePoll && allTerminal ? "running" : phaseFromJobs(jobs);
      const patch = {
        status,
        jobs,
        summary: merged,
        rows: parsedRows,
        trend: nextTrend,
        finishedAt: !phasePoll && allTerminal ? new Date().toISOString() : undefined
      };
      const updated = updateRunHistory(activeHistoryIdRef.current, patch);
      if (updated) {
        upsertManagerHistory(managerBase, updated).catch(() => undefined);
        setHistory(listRunHistory());
      }
    }
    if (!source.startsWith("control-phase-") && jobs.every((job) => isTerminalJobStatus(job.status))) {
      hydrateControlTrendFromTimeline(jobs, activeHistoryIdRef.current).catch(() => undefined);
    }
    return true;
  };

  const evaluateControlAutoStop = (jobs: ExecutionJob[], summary: any) => {
    if (!model.run.autoStopEnabled || !summary || jobs.every((job) => isTerminalJobStatus(job.status))) return;
    const total = Number(summary.total_steps || 0);
    const failed = Number(summary.failed_steps || 0);
    const p95 = Number(summary.overall_p95_ms || 0);
    const minSamples = Math.max(1, Number(model.run.minSamplesForAutoStop || 1));
    if (total < minSamples) return;
    const errorRate = total > 0 ? (failed / total) * 100 : 0;
    const reasons: string[] = [];
    if (model.run.maxErrorRatePercent > 0 && errorRate >= model.run.maxErrorRatePercent) {
      reasons.push(`错误率 ${errorRate.toFixed(2)}% >= ${model.run.maxErrorRatePercent}%`);
    }
    if (model.run.maxP95Ms > 0 && p95 >= model.run.maxP95Ms) {
      reasons.push(`P95 ${p95}ms >= ${model.run.maxP95Ms}ms`);
    }
    if (!reasons.length) return;
    appendExecLog([`触发自动停止: ${reasons.join("；")}`]);
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setRunPhase("stopping");
    Promise.allSettled(
      jobs
        .filter((job) => job.jobId && !isTerminalJobStatus(job.status))
        .map((job) => proxyAgent(job.baseUrl, `/api/run/${job.jobId}/stop`, "POST"))
    ).then(() => {
      message.warning(`已按阈值自动停止控制层压测: ${reasons.join("；")}`);
      pollExecutionJobs(jobs, "auto-stop").catch((error) => appendExecLog([`[ERR] 自动停止后拉取状态失败: ${(error as Error).message}`]));
    });
  };

  const autoLoadControlContextContent = async (jobs: ExecutionJob[]) => {
    const sourceJobs = jobs.filter((job) => job.status === "done" && job.jobId && job.baseUrl);
    if (!sourceJobs.length) return;
    const contents: string[] = [];
    const paths: string[] = [];
    const warnings: string[] = [];
    for (const sourceJob of sourceJobs) {
      try {
        const file = await proxyAgent(sourceJob.baseUrl, `/api/run/${sourceJob.jobId}/file?name=user_contexts.jsonl`) as RemoteJobFileResponse;
        const content = String(file.content || "").trim();
        if (file.truncated) {
          warnings.push(`${sourceJob.label} 的 user_contexts.jsonl 超过读取上限，未写入不完整缓存。请让执行端直接使用任务输出路径，或升级 Agent 后重试。`);
          continue;
        }
        if (content) {
          contents.push(content);
          paths.push(file.path || `${sourceJob.label}:${sourceJob.jobId}`);
        }
      } catch (error) {
        warnings.push(`${sourceJob.label} 读取失败: ${(error as Error).message}`);
      }
    }
    if (!contents.length) {
      appendExecLog([
        `[WARN] 自动读取 user_contexts.jsonl 失败: ${warnings.join("；") || "没有可读取的上下文"}`,
        "请确认远程 Agent 已更新到当前版本；旧版 Agent 不支持 /api/run/{job}/file 读取任务输出。"
      ]);
      return;
    }
    const mergedContexts = mergeWireGuardContextContents(contents);
    const mergedContent = mergedContexts.content;
    const stats = summarizeWireGuardContextContent(mergedContent);
    patchModel({
      ...model,
      business: {
        ...model.business,
        contextContent: mergedContent,
        // The downloaded content is sent to every target Agent. Multiple Agent
        // output paths are display metadata, not a valid filesystem path.
        contextPath: paths[0] || latestControlContextPath()
      }
    });
    setBusinessLog((prev) => [
      ...prev,
      `已刷新控制层上下文缓存: ${paths.map(displayPath).join(" | ")}`,
      `上下文摘要: ${stats.rows} 行，私钥 ${stats.uniquePrivateKeys} 个，公钥 ${stats.uniquePublicKeys} 个，allowIps ${stats.allowedIpCount} 个`,
      `allowIps样例: ${stats.allowedIps.slice(0, 20).join(", ") || "-"}`
    ].slice(-240));
    appendExecLog([
      `已刷新 ${contents.length} 个 Agent 的 user_contexts.jsonl 缓存，客户端专项会使用本次控制层最新上下文。`,
      `上下文摘要: ${stats.rows} 行，私钥 ${stats.uniquePrivateKeys} 个，公钥 ${stats.uniquePublicKeys} 个，allowIps ${stats.allowedIpCount} 个`,
      `allowIps样例: ${stats.allowedIps.slice(0, 20).join(", ") || "-"}`
    ]);
    if (warnings.length) {
      appendExecLog(warnings.map((item) => `[WARN] ${item}`));
    }
    if (mergedContexts.duplicatePrivateKeys || mergedContexts.duplicatePublicKeys) {
      appendExecLog([
        `[WARN] 合并多 Agent 上下文时已跳过 ${mergedContexts.skippedRows} 条重复身份记录（private_key: ${mergedContexts.duplicatePrivateKeys}，public_key: ${mergedContexts.duplicatePublicKeys}）。客户端专项将使用去重后的上下文。`
      ]);
    }
  };

  const evaluateBusinessAutoStop = (jobs: BusinessExecutionJob[], summary: any) => {
    if (
      !model.business.autoStopEnabled
      || businessAutoStoppedRef.current
      || !summary
      || jobs.every((job) => isTerminalJobStatus(job.status))
    ) return;
    const total = Number(summary.total_requests || 0);
    const failed = Number(summary.failed_count || 0);
    const minSamples = Math.max(1, Number(model.business.minSamplesForAutoStop || 1));
    if (total < minSamples) return;
    const interfaceRows = businessGroupRows(summary.business_interfaces, "business-interface");
    const p95 = interfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p95Ms || 0)), 0);
    const errorRate = total > 0 ? (failed / total) * 100 : 0;
    const reasons: string[] = [];
    if (model.business.maxErrorRatePercent > 0 && errorRate >= model.business.maxErrorRatePercent) {
      reasons.push(`错误率 ${errorRate.toFixed(2)}% >= ${model.business.maxErrorRatePercent}%`);
    }
    if (model.business.maxP95Ms > 0 && p95 >= model.business.maxP95Ms) {
      reasons.push(`P95 ${p95}ms >= ${model.business.maxP95Ms}ms`);
    }
    if (!reasons.length) return;
    businessAutoStoppedRef.current = true;
    businessStopRequestedRef.current = true;
    setBusinessPhase("stopping");
    setBusinessLog((prev) => [...prev, `触发业务层自动停止: ${reasons.join("；")}`].slice(-240));
    if (businessPollTimerRef.current) {
      window.clearInterval(businessPollTimerRef.current);
      businessPollTimerRef.current = null;
    }
    Promise.allSettled(
      jobs
        .filter((job) => job.jobId && !isTerminalJobStatus(job.status))
        .map((job) => proxyAgent(job.baseUrl, businessJobApiPath(job, "stop"), "POST"))
    ).then(() => {
      message.warning(`已按阈值自动停止业务层压测: ${reasons.join("；")}`);
      pollBusinessJobs(jobs, "business-auto-stop").catch((error) => {
        setBusinessLog((prev) => [...prev, `[ERR] 自动停止后拉取业务状态失败: ${(error as Error).message}`].slice(-240));
      });
    });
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
          startedAt: data.started_at || job.startedAt,
          finishedAt: data.finished_at || job.finishedAt,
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
    const phasePoll = source.startsWith("control-phase-");
    const allTerminal = nextJobs.every((job) => isTerminalJobStatus(job.status));
    const nextPhase = phasePoll && allTerminal ? "running" : phaseFromJobs(nextJobs);
    setRunPhase(nextPhase);
    if (activeHistoryIdRef.current) {
      const updated = updateRunHistory(activeHistoryIdRef.current, {
        status: nextPhase,
        jobs: nextJobs,
        finishedAt: !phasePoll && allTerminal ? new Date().toISOString() : undefined,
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
    const mergedSummary = mergeSummaries(nextJobs.map((job) => job.summary));
    if (summaryApplied && mergedSummary) {
      evaluateControlAutoStop(nextJobs, mergedSummary);
    }
    if (allTerminal && !phasePoll) {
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
      await autoLoadControlContextContent(nextJobs);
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
          startedAt: data.started_at || job.startedAt,
          finishedAt: data.finished_at || job.finishedAt,
          error: data.error || summaryError || "",
          command: data.command || job.command,
          summary: data.summary || job.summary,
          iperf3ClientLog: data.iperf3_client_log ?? job.iperf3ClientLog,
          iperf3ClientLogPath: data.iperf3_client_log_path ?? job.iperf3ClientLogPath,
          iperf3ClientLogTruncated: data.iperf3_client_log_truncated ?? job.iperf3ClientLogTruncated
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
        .flatMap((job) => {
          const summary = normalizeTunnelSummary(job.summary, job.label);
          if (!summary) return [];
          const final = isTerminalJobStatus(job.status) && !summary.partial;
          if (final && job.iperf3ClientLog) {
            const logRows = parseIperf3ClientLogSamples(job.iperf3ClientLog, summary, job.label).map((sample) => ({
              ...sample,
              key: `${job.jobId || job.label}-interval-${sample.intervalIndex}`,
              sampledAt: job.startedAt
                ? new Date(new Date(job.startedAt).getTime() + Math.max(0, sample.endSec) * 1000).toISOString()
                : new Date().toISOString(),
              status: job.status,
              final: false,
              jobId: job.jobId
            } as TunnelSampleRow));
            if (logRows.length) return logRows;
          }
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
        const finalJobIds = new Set(nextSampleRows.filter((row) => isTerminalJobStatus(row.status)).map((row) => row.jobId).filter(Boolean));
        const existing = tunnelSamplesRef.current.filter((item) => !finalJobIds.has(item.jobId));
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
      message.info(`网络链路专项测试结束: ${nextJobs.map((job) => `${job.label}=${job.status}`).join(", ")}`);
      setView("result");
    }
  };

  const pollBusinessJobs = async (jobs: BusinessExecutionJob[], source = "status") => {
    const currentJobs = businessJobsRef.current.length ? businessJobsRef.current : jobs;
    const nextJobs: BusinessExecutionJob[] = [];
    for (const job of currentJobs) {
      try {
        const path = `${businessJobApiPath(job, "status")}?log_tail=120`;
        const data = await proxyAgent(job.baseUrl, path) as RemoteStatusResponse;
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
    const phasePoll = source.startsWith("business-phase-");
    const allTerminal = nextJobs.every((job) => isTerminalJobStatus(job.status));
    setBusinessPhase(phasePoll && allTerminal ? "running" : phaseFromJobs(nextJobs));
    const businessSummaryGroups = new Map<string, any[]>();
    for (const job of nextJobs) {
      if (!job.summary) continue;
      const phaseName = job.phaseName || (job.label.includes("/") ? job.label.split("/").slice(1).join("/") : "");
      const summaryWithPhase = phaseName ? { ...job.summary, phase_name: phaseName } : job.summary;
      const key = phaseName || "__parallel__";
      businessSummaryGroups.set(key, [...(businessSummaryGroups.get(key) || []), summaryWithPhase]);
    }
    const businessPhaseSummaries = [...businessSummaryGroups.entries()].map(([phaseName, summaries]) => {
      const mergedPhase = mergeBusinessSummaries(summaries, "parallel");
      return phaseName && mergedPhase ? { ...mergedPhase, phase_name: phaseName } : mergedPhase;
    }).filter(Boolean);
      const merged = businessPhaseSummaries.length > 1 ? mergeBusinessSummaries(businessPhaseSummaries, "sequential") : (businessPhaseSummaries[0] || null);
      if (merged) {
        if (businessPhaseSummaries.length) (merged as any).phase_summaries = businessPhaseSummaries;
        setBusinessSummaryRaw(merged);
      const nextBusinessTrend = appendBusinessTrendPoint(businessTrendPointsRef.current, buildBusinessTrendPoint(merged));
      businessTrendPointsRef.current = nextBusinessTrend;
      setBusinessTrendPoints(nextBusinessTrend);
      evaluateBusinessAutoStop(nextJobs, merged);
      if (activeHistoryIdRef.current) {
        const status = phaseFromJobs(nextJobs);
        const updated = updateRunHistory(activeHistoryIdRef.current, {
          status: phasePoll && allTerminal ? "running" : status,
          businessJobs: nextJobs,
          businessSummary: merged,
          businessTrend: nextBusinessTrend,
          finishedAt: !phasePoll && allTerminal ? new Date().toISOString() : undefined,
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
    if (allTerminal && !phasePoll) {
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
    const invalidWeightedScenario = selectedBusinessScenarios.find((scenario) => scenario.mode === "weighted_random" && businessStepWeightTotal(scenario.steps || []) !== 100);
    if (invalidWeightedScenario) {
      message.error(`业务场景「${invalidWeightedScenario.name}」接口权重合计必须为 100%`);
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
    businessStopRequestedRef.current = false;
    businessAutoStoppedRef.current = false;
    setBusinessLog([`开始业务层压测 ${new Date().toLocaleString()}`]);
    try {
      const targets = await resolveExecutionTargets();
      if (model.run.remoteEnabled && (targets.some((target) => target.weight <= 0) || targets.reduce((acc, item) => acc + item.weight, 0) !== 100)) {
        throw new Error("远程 Agent 分压比例必须合计 100%，且每个已选 Agent 比例需要大于 0");
      }
      const phases = buildBusinessLoadPhases(model.business);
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
          run: { ...model.run, concurrency: model.business.concurrency, durationSec: phases.reduce((acc, item) => acc + item.durationSec, 0) },
          jobs: [],
          businessJobs: [],
          rows: [],
          trend: []
        };
        await persistHistoryRecord(historyRecord);
        setActiveHistoryId(historyId);
        activeHistoryIdRef.current = historyId;
      } else {
        const updated = updateRunHistory(historyId, {
          status: "running",
          businessJobs: [],
          scenarioNames: selectedBusinessScenarios.map((item) => item.name)
        });
        if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
      }
      setBusinessPhase("running");
      setBusinessLog((prev) => [
        ...prev,
        `执行端: ${targets.map((target) => `${target.label}(weight=${target.weight})`).join(", ")}`,
        `负载模型: ${model.business.loadProfile || "fixed"}，阶段: ${phases.map((phase) => `${phase.name}/${phase.concurrency}/${phase.duration}`).join(" -> ")}`,
        `上下文来源: ${model.business.contextContent ? "手动上传/粘贴" : latestControlContextPath()}`,
        `实际执行业务场景: ${selectedBusinessScenarios.map((item) => `${item.name}(${item.id}, weight=${item.weight})`).join(" -> ")}`,
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`
      ]);
      message.success("已启动业务层压测");
      let allJobs: BusinessExecutionJob[] = [];
      for (const phase of phases) {
        if (businessStopRequestedRef.current) break;
        const allocations = splitConcurrency(phase.concurrency, targets.map((target) => target.weight));
        const phaseJobs: BusinessExecutionJob[] = [];
        setBusinessLog((prev) => [...prev, `启动业务阶段 ${phase.name}: 并发=${phase.concurrency}，时长=${phase.duration}，RPS=${phase.rps || "不限速"}，场景=${scenarioNames(phase.scenarioIds, "business")}`].slice(-240));
        for (let i = 0; i < targets.length; i += 1) {
          const target = targets[i];
          const payload = createBusinessPayload(allocations[i] || 1, {
            durationSec: phase.durationSec,
            rps: phase.rps,
            scenarioIds: phase.scenarioIds,
            scenarioAssignments: phase.scenarioAssignments,
            loadPlan: { model: "fixed", targetConcurrency: allocations[i] || 1, rampUpSec: 0, holdSec: phase.durationSec }
          });
          let data: RemoteStartResponse;
          try {
            data = await proxyAgent(target.baseUrl, "/api/business/start", "POST", payload) as RemoteStartResponse;
          } catch (error) {
            throw new Error(`${target.label} 业务阶段 ${phase.name} 启动失败: ${(error as Error).message}`);
          }
          if (!data.job_id) throw new Error(`${target.label} 业务阶段 ${phase.name} 启动失败：执行端未返回任务ID`);
          phaseJobs.push({
            kind: "business",
            agentId: target.id,
            label: `${target.label}/${phase.name}`,
            baseUrl: target.baseUrl,
            jobId: data.job_id,
            status: data.status || "running",
            command: data.command,
            concurrency: allocations[i] || 1,
            durationSec: phase.durationSec,
            phaseName: phase.name,
            phaseId: `${phase.name}-${allJobs.length}`
          });
        }
        allJobs = [...allJobs, ...phaseJobs];
        businessJobsRef.current = allJobs;
        setBusinessJobs(allJobs);
        setBusinessJobId(allJobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
        setBusinessLog((prev) => [
          ...prev,
          `业务阶段 ${phase.name} 任务ID: ${phaseJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`,
          ...phaseJobs.map((job) => `[${job.label}] ${job.command || ""}`)
        ].slice(-240));
        while (!businessStopRequestedRef.current) {
          await sleep(Math.max(1, model.run.remotePullSec) * 1000);
          await pollBusinessJobs(businessJobsRef.current, `business-phase-${phase.name}`);
          const currentById = new Map(businessJobsRef.current.map((job) => [job.jobId, job]));
          const phaseDone = phaseJobs.every((job) => isTerminalJobStatus(currentById.get(job.jobId)?.status || job.status));
          if (phaseDone) break;
        }
        allJobs = businessJobsRef.current;
        setBusinessLog((prev) => [...prev, `业务阶段 ${phase.name} 结束: ${phaseJobs.map((job) => `${job.label}=${new Map(businessJobsRef.current.map((item) => [item.jobId, item.status])).get(job.jobId) || job.status}`).join(", ")}`].slice(-240));
      }
      if (businessStopRequestedRef.current) {
        await pollBusinessJobs(businessJobsRef.current, "business-stop-final");
      } else {
        await pollBusinessJobs(businessJobsRef.current, "business-final");
      }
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
    businessStopRequestedRef.current = true;
    setBusinessPhase("stopping");
    try {
      await Promise.all(businessJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, businessJobApiPath(job, "stop"), "POST")));
      setBusinessLog((prev) => [...prev, `触发停止: ${new Date().toLocaleString()}`].slice(-240));
      await pollBusinessJobs(businessJobsRef.current, "stop-status");
    } catch (error) {
      setBusinessPhase("failed");
      message.error(`停止业务层压测失败: ${(error as Error).message}`);
    }
  };

  const wireGuardContextSourcePath = () => wireGuardContextPath.trim() || model.business.contextPath.trim() || latestControlContextPath();
  const wireGuardContextStats = useMemo(
    () => model.business.contextContent ? summarizeWireGuardContextContent(model.business.contextContent) : null,
    [model.business.contextContent]
  );
  const wireGuardClientAgentPlan = useMemo(() => {
    const targets = wireGuardSelectedAgents.filter((agent) => agent.status === "online");
    const clientTotal = Math.max(1, Number(model.wireguardClientSim.clientCount || 1));
    const activeTargets = targets.slice(0, Math.max(1, clientTotal));
    const weights = activeTargets.map((target) => clampPercent(wireGuardAgentWeights[target.id] || 0));
    const allocations = splitConcurrency(clientTotal, weights.some((item) => item > 0) ? weights : activeTargets.map(() => 1));
    let offset = 0;
    return activeTargets.map((agent, index) => {
      const count = Math.max(1, allocations[index] || 1);
      const start = offset;
      offset += count;
      return {
        key: agent.id,
        agent,
        label: agentDisplayName(agent),
        weight: clampPercent(wireGuardAgentWeights[agent.id] || 0),
        clientCount: count,
        contextStart: start,
        contextEnd: start + count - 1,
        contextRange: `${start + 1}-${start + count}`
      };
    });
  }, [model.wireguardClientSim.clientCount, wireGuardAgentWeights, wireGuardSelectedAgents]);
  const currentResultTaskLabel = useMemo(() => {
    const ids = [
      remoteJobId ? `控制层 ${remoteJobId}` : "",
      businessJobId ? `业务层 ${businessJobId}` : "",
      ...wireGuardClientsJobs.map((job) => `WG ${job.jobId}`),
      ...tunnelJobs.map((job) => `隧道 ${job.jobId}`)
    ].filter(Boolean);
    if (ids.length) return ids.join(" | ");
    if (activeHistoryId) return `历史任务 ${activeHistoryId}`;
    return resultSource || "暂无任务";
  }, [activeHistoryId, businessJobId, remoteJobId, resultSource, tunnelJobs, wireGuardClientsJobs]);

  const pollWireGuardClientsJobs = async (jobs: WireGuardClientsExecutionJob[], source = "status") => {
    const currentJobs = wireGuardClientsJobsRef.current.length ? wireGuardClientsJobsRef.current : jobs;
    const nextJobs: WireGuardClientsExecutionJob[] = [];
    for (const job of currentJobs) {
      try {
        const data = await proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/status?log_tail=160`) as RemoteStatusResponse;
        nextJobs.push({
          ...job,
          status: data.status || job.status,
          error: data.error || "",
          command: data.command || job.command,
          outputDir: data.output_dir || job.outputDir,
          summary: data.summary || job.summary
        });
        const logKey = `${data.status || ""}:${data.error || ""}:${data.log_lines || 0}:${String(data.logs || "")}`;
        if (logKey !== lastWireGuardClientsLogKeyRef.current[job.jobId]) {
          lastWireGuardClientsLogKeyRef.current[job.jobId] = logKey;
          setWireGuardClientsLog((prev) => {
            const lines = [
              ...prev,
              `[${source}] ${job.label} task=${job.jobId} status=${data.status || job.status}${data.error ? ` error=${data.error}` : ""}`,
              data.logs || ""
            ].filter(Boolean);
            return lines.join("\n").split("\n").slice(-260);
          });
        }
      } catch (error) {
        nextJobs.push({ ...job, status: "failed", error: (error as Error).message });
      }
    }
    wireGuardClientsJobsRef.current = nextJobs;
    setWireGuardClientsJobs(nextJobs);
    const phase = phaseFromJobs(nextJobs as any);
    setWireGuardClientsPhase(phase);
    if (activeHistoryIdRef.current) {
      const updated = updateRunHistory(activeHistoryIdRef.current, {
        status: phase,
        wireGuardClientsJobs: nextJobs,
        finishedAt: nextJobs.every((job) => isTerminalJobStatus(job.status)) ? new Date().toISOString() : undefined,
        error: nextJobs.find((job) => job.error)?.error
      });
      if (updated) {
        upsertManagerHistory(managerBase, updated).catch(() => undefined);
        setHistory(listRunHistory());
      }
    }
    if (nextJobs.length && nextJobs.every((job) => isTerminalJobStatus(job.status))) {
      setWireGuardClientsRunning(false);
      if (wireGuardClientsPollTimerRef.current) {
        window.clearInterval(wireGuardClientsPollTimerRef.current);
        wireGuardClientsPollTimerRef.current = null;
      }
    }
  };

  const startWireGuardClients = async () => {
    if (wireGuardClientsRunning) return;
    if (!model.wireguardClientSim.enabled) {
      message.error("请先启用 WireGuard 客户端验证配置");
      return;
    }
    if (!model.run.remoteEnabled) {
      message.error("WireGuard 客户端创建需要远程 Linux Agent，请先开启远程模式并选择 Agent");
      return;
    }
    const targets = wireGuardSelectedAgents.filter((agent) => agent.status === "online");
    if (!targets.length) {
      message.error("WireGuard 客户端创建需要至少选择 1 个在线 Linux Agent");
      return;
    }
    const notReady = targets.filter((agent) => !agent.namespace_mode);
    if (notReady.length) {
      message.error(`${notReady.map((agent) => agentDisplayName(agent)).join(", ")} 多WG验证未就绪，请先重新安装/更新 Agent 或安装 iproute2/wireguard-tools`);
      return;
    }
    if (targets.length > 1 && (wireGuardSelectedWeightTotal !== 100 || targets.some((agent) => clampPercent(wireGuardAgentWeights[agent.id] || 0) <= 0))) {
      message.error("多 Agent 创建客户端池时，请在客户端池中配置分配比例，要求选中 Agent 权重均大于 0 且合计 100%");
      return;
    }
    const contextPath = wireGuardContextSourcePath();
    if (!model.business.contextContent && !contextPath) {
      message.error("请先生成控制层上下文 user_contexts.jsonl，或填写/上传上下文文件");
      return;
    }
    if (!model.business.contextContent && model.run.remoteEnabled) {
      message.error("远程 Linux Agent 需要 GUI 已缓存的 user_contexts.jsonl 内容。请先执行控制层专项测试刷新上下文。");
      return;
    }
    if ((model.run.wireGuardKeyStrategy || "per_user") !== "per_user") {
      message.error("创建客户端专项池需要控制层公钥策略使用“按用户/devId生成”，请切换后重新生成 user_contexts.jsonl。");
      return;
    }
    const contextContent = model.business.contextContent;
    if (contextContent) {
      const validationError = validateWireGuardContextContent(contextContent);
      if (validationError) {
        message.error(validationError);
        return;
      }
    }
    const stats = contextContent ? summarizeWireGuardContextContent(contextContent) : null;
    const contextLines = contextContent ? splitWireGuardContextLines(contextContent) : [];
    const plan = wireGuardClientAgentPlan;
    if (!plan.length) {
      message.error("客户端专项需要至少一个在线 Agent");
      return;
    }
    if (contextContent && contextLines.length < model.wireguardClientSim.clientCount) {
      message.error(`当前上下文只有 ${contextLines.length} 行，不足以创建 ${model.wireguardClientSim.clientCount} 个客户端，请重新跑控制层生成更多用户上下文。`);
      return;
    }
    setWireGuardClientsRunning(true);
    setWireGuardClientsPhase("starting");
    lastWireGuardClientsLogKeyRef.current = {};
    setWireGuardClientsLog([
      `===== 客户端专项池创建 ${new Date().toLocaleString()} =====`,
      `目标 Agent: ${plan.map((item) => `${item.label}=${item.clientCount}客户端/上下文${item.contextRange}/权重${item.weight || "均分"}`).join(" | ")}`,
      `上下文来源: ${contextContent ? (model.business.contextPath || "GUI缓存内容") : contextPath}`,
      stats ? `上下文摘要: ${stats.rows} 行，私钥 ${stats.uniquePrivateKeys} 个，公钥 ${stats.uniquePublicKeys} 个，allowIps ${stats.allowedIpCount} 个` : "上下文摘要: 使用执行端路径，启动前无法在 GUI 统计",
      stats?.firstAllowedIps.length ? `allowIps样例: ${stats.firstAllowedIps.join(", ")}` : ""
    ].filter(Boolean));
    setWireGuardClientsJobs([]);
    wireGuardClientsJobsRef.current = [];
    try {
      const jobs: WireGuardClientsExecutionJob[] = [];
      for (let i = 0; i < plan.length; i++) {
        const item = plan[i];
        const target = item.agent;
        const slicedContext = contextContent ? sliceWireGuardContextContent(contextContent, item.contextStart, item.clientCount) : "";
        const payload = {
          client_count: item.clientCount,
          namespace_prefix: plan.length > 1 ? `${model.wireguardClientSim.namespacePrefix}-${i + 1}` : model.wireguardClientSim.namespacePrefix,
          wireguard_interface_prefix: model.wireguardClientSim.wireguardInterfacePrefix,
          cleanup_policy: "manual",
          cleanup_existing: true,
		  capacity_initial_clients: model.wireguardClientSim.capacityEnabled ? Math.max(1, Number(model.wireguardClientSim.capacityInitialClients || 1)) : 0,
		  capacity_step_clients: model.wireguardClientSim.capacityEnabled ? Math.max(1, Number(model.wireguardClientSim.capacityStepClients || 1)) : 0,
		  capacity_hold_sec: model.wireguardClientSim.capacityEnabled ? Math.max(0, Number(model.wireguardClientSim.capacityHoldSec || 0)) : 0,
		  capacity_min_ready_rate: model.wireguardClientSim.capacityEnabled ? Math.min(1, Math.max(0.01, Number(model.wireguardClientSim.capacityMinReadyRate || 95) / 100)) : 0,
		  capacity_max_failure_rate: model.wireguardClientSim.capacityEnabled ? Math.min(1, Math.max(0, Number(model.wireguardClientSim.capacityMaxFailureRate || 0) / 100)) : 0,
          context_content: slicedContext || contextContent,
          context_name: `user_contexts-${i + 1}.jsonl`,
          context_path: contextContent ? "" : contextPath
        };
        const data = await proxyAgent(target.base_url, "/api/wireguard/clients/start", "POST", payload) as RemoteStartResponse;
        if (!data.job_id) throw new Error(`${item.label} 未返回 WireGuard 客户端任务ID`);
        jobs.push({
          kind: "wireguard_clients",
          agentId: target.id,
          label: item.label,
          baseUrl: target.base_url,
          jobId: data.job_id,
          status: data.status || "running",
          command: data.command,
          plannedClients: item.clientCount,
          contextStart: item.contextStart + 1,
          contextEnd: item.contextEnd + 1,
          contextRows: contextContent ? item.clientCount : undefined
        });
      }
      wireGuardClientsJobsRef.current = jobs;
      setWireGuardClientsJobs(jobs);
      setWireGuardClientsPhase("running");
      const historyId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
      const historyRecord: RunHistoryRecord = {
        id: historyId,
        name: `客户端池 ${model.wireguardClientSim.clientCount}客户端/${plan.length}Agent ${new Date().toLocaleString()}`,
        status: "running",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: "remote",
        scenarioIds: [],
        scenarioNames: ["客户端专项"],
        run: { ...model.run, concurrency: model.wireguardClientSim.clientCount },
        jobs: [],
        wireGuardClientsJobs: jobs,
        rows: [],
        trend: []
      };
      await persistHistoryRecord(historyRecord);
      setActiveHistoryId(historyId);
      activeHistoryIdRef.current = historyId;
      setWireGuardClientsLog((prev) => [
        ...prev,
        `===== 已启动 ${jobs.length} 个客户端池任务 =====`,
        ...jobs.map((job) => `${job.label}: ${job.jobId}，客户端数 ${job.plannedClients || 1}，上下文 ${job.contextStart || "-"}-${job.contextEnd || "-"}`),
        `上下文: ${model.business.contextContent ? (model.business.contextPath || "已上传/缓存内容") : contextPath}`,
        ...jobs.map((job) => job.command || "").filter(Boolean)
      ]);
      if (wireGuardClientsPollTimerRef.current) window.clearInterval(wireGuardClientsPollTimerRef.current);
      wireGuardClientsPollTimerRef.current = window.setInterval(() => {
        pollWireGuardClientsJobs(wireGuardClientsJobsRef.current).catch((error) => {
          setWireGuardClientsLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
        });
      }, Math.max(1, model.run.remotePullSec) * 1000);
      await pollWireGuardClientsJobs(jobs, "start");
      message.success("已启动 WireGuard 客户端创建任务");
    } catch (error) {
      setWireGuardClientsRunning(false);
      setWireGuardClientsPhase("failed");
      setWireGuardClientsLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
      message.error((error as Error).message);
    }
  };

  const stopWireGuardClients = async () => {
    if (!wireGuardClientsJobsRef.current.length) return;
    setWireGuardClientsPhase("stopping");
    await Promise.allSettled(wireGuardClientsJobsRef.current.map((job) => proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/stop`, "POST")));
    await pollWireGuardClientsJobs(wireGuardClientsJobsRef.current, "stop-status");
  };

  const cleanupWireGuardClients = async () => {
    if (!wireGuardClientsJobsRef.current.length) {
      message.warning("暂无 WireGuard 客户端任务可清理");
      return;
    }
    const confirmed = await new Promise<boolean>((resolve) => {
      Modal.confirm({
        title: "确认清理客户端专项池？",
        okText: "确认清理",
        okButtonProps: { danger: true },
        cancelText: "取消",
        content: "将删除本次任务创建的 namespace、wg interface 和相关临时文件。",
        onOk: () => resolve(true),
        onCancel: () => resolve(false)
      });
    });
    if (!confirmed) return;
    setWireGuardClientsLog((prev) => [
      ...prev,
      `===== 客户端专项池清理 ${new Date().toLocaleString()} =====`,
      `清理任务: ${wireGuardClientsJobsRef.current.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`
    ].slice(-260));
    await Promise.allSettled(wireGuardClientsJobsRef.current.map((job) => proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/cleanup`, "POST")));
    await pollWireGuardClientsJobs(wireGuardClientsJobsRef.current, "cleanup");
    message.success("已发送 WireGuard namespace 清理命令");
  };

  const pollWireGuardObserveJobs = async (jobs = wireGuardObserveJobs) => {
    const next = await Promise.all(jobs.map(async (job) => {
      try {
        const data = await proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/status?log_tail=40`) as RemoteStatusResponse;
        return { ...job, status: data.status || job.status, summary: data.summary || job.summary };
      } catch {
        return job;
      }
    }));
    setWireGuardObserveJobs(next);
    return next;
  };

  const startWireGuardObserve = async () => {
    const clients = wireGuardClientsJobsRef.current.filter((job) => job.status === "done");
    if (!clients.length || wireGuardObserveRunning) return;
    setWireGuardObserveRunning(true);
    try {
      const jobs = await Promise.all(clients.map(async (clientJob) => {
        const data = await proxyAgent(clientJob.baseUrl, `/api/wireguard/clients/${clientJob.jobId}/observe/start`, "POST", {
          client_count: clientJob.plannedClients || 0,
          duration_sec: Math.max(60, Number(model.wireguardClientSim.businessDurationSec || 300)),
          refresh_interval_sec: Math.max(5, Number(model.wireguardClientSim.tokenRefreshSec || 20)),
          health_interval_sec: 30,
          failure_sample_limit: 50,
          insecure_tls: Boolean(model.business.insecureTLS)
        }) as RemoteStartResponse;
        return { agentId: clientJob.agentId, label: clientJob.label, baseUrl: clientJob.baseUrl, jobId: data.job_id, status: data.status || "running" };
      }));
      setWireGuardObserveJobs(jobs);
      await pollWireGuardObserveJobs(jobs);
    } catch (error) {
      message.error(`启动在线观测失败: ${String(error)}`);
    } finally {
      setWireGuardObserveRunning(false);
    }
  };

  const stopWireGuardObserve = async () => {
    await Promise.allSettled(wireGuardObserveJobs.map((job) => proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/stop`, "POST")));
    await pollWireGuardObserveJobs();
  };

  const startWireGuardClientsBusiness = async () => {
    if (businessRunning) return;
    const clientJobs = (wireGuardClientsJobsRef.current.length ? wireGuardClientsJobsRef.current : wireGuardClientsJobs).filter((job) => job.status === "done");
    if (!clientJobs.length) {
      message.error("请先创建完成客户端专项池");
      return;
    }
    if (!wireGuardBusinessScenarios.length) {
      message.error("请先在池内业务执行中勾选业务场景");
      return;
    }
    const scenarioContent = createBusinessScenarioContent(wireGuardBusinessScenarios);
    const targetHosts = extractBusinessTargetHosts(scenarioContent);
    const contextStats = model.business.contextContent ? summarizeWireGuardContextContent(model.business.contextContent) : null;
    const allowedHosts = new Set((contextStats?.allowedIps || []).map(normalizeWireGuardAllowedIp).filter(Boolean));
    const missingHosts = targetHosts.filter((host) => !allowedHosts.has(host));
    if (missingHosts.length && allowedHosts.size) {
      const sampleAllowed = Array.from(allowedHosts).slice(0, 12).join(", ");
      const msg = `业务目标 ${missingHosts.join(", ")} 不在当前 user_contexts.jsonl 的 allowIps 中，请重新执行控制层登录/策略链路刷新上下文后重新创建客户端池。当前allowIps: ${sampleAllowed || "-"}`;
      setBusinessLog((prev) => [...prev, `[ERR] ${msg}`].slice(-240));
      message.error(msg);
      return;
    }
    const availableHealthRows = wireGuardClientHealthRows.filter((row) => row.ready);
    const observedRouteHosts = new Set(
      availableHealthRows
        .flatMap((row) => [
          ...splitWireGuardAllowedIps(row.allowedIps),
          ...(row.observedRoutes || []).map((route: string) => route.split(/\s+/)[0])
        ])
        .map(normalizeWireGuardAllowedIp)
        .filter(Boolean)
    );
    const missingRouteHosts = targetHosts.filter((host) => observedRouteHosts.size > 0 && !observedRouteHosts.has(host));
    if (missingRouteHosts.length) {
      const sampleRoutes = Array.from(observedRouteHosts).slice(0, 12).join(", ");
      const msg = `业务目标 ${missingRouteHosts.join(", ")} 不在当前客户端池实际路由中，请重新执行控制层刷新上下文后重新创建客户端池。当前客户端路由: ${sampleRoutes || "-"}`;
      setBusinessLog((prev) => [...prev, `[ERR] ${msg}`].slice(-240));
      message.error(msg);
      return;
    }
    const availableClientCount = availableHealthRows.length || model.wireguardClientSim.clientCount || 1;
    if (clientExecutionCount > availableClientCount) {
      message.error(`池内业务活跃客户端 ${clientExecutionCount} 超过客户端池可用数量 ${availableClientCount}，请扩大客户端池或降低活跃客户端数。`);
      return;
    }
    const activeClientJobs = clientJobs;
    const clientAllocations = splitConcurrencyExactly(clientExecutionCount, activeClientJobs.map((job) => Math.max(1, Number(job.summary?.created_clients || job.plannedClients || 1))));
    const executableClientJobs = activeClientJobs.map((job, index) => ({ job, clients: clientAllocations[index] || 0 })).filter((item) => item.clients > 0);
    if (!executableClientJobs.length) {
      message.error("没有分配到可执行的客户端 Agent");
      return;
    }
    setBusinessPhase("starting");
    setBusinessRunning(true);
    setBusinessJobs([]);
    setBusinessSummaryRaw(null);
    setBusinessLog([`开始在 WireGuard namespace 客户端池内执行业务场景 ${new Date().toLocaleString()}`]);
    try {
      const jobs: BusinessExecutionJob[] = [];
      for (const allocation of executableClientJobs) {
        const clientJob = allocation.job;
        const payload = {
          ...createBusinessPayload(1, {
            durationSec: clientBusinessDurationSec,
            contextContent: "",
            contextPath: "",
            scenarioIds: wireGuardBusinessScenarioIds
          }),
          concurrency: 1,
          client_count: allocation.clients,
          rps: clientBusinessExecutionMode === "interval" ? 1 / clientBusinessIntervalSec : 0,
          load_plan: undefined,
          token_refresh_sec: Math.max(0, Number(model.wireguardClientSim.tokenRefreshSec || 20)),
          context_content: "",
          context_path: ""
        };
        const data = await proxyAgent(clientJob.baseUrl, `/api/wireguard/clients/${clientJob.jobId}/business/start`, "POST", payload) as RemoteStartResponse;
        if (!data.job_id) throw new Error(`${clientJob.label} 未返回 namespace 业务任务ID`);
        jobs.push({
          kind: "business",
          agentId: clientJob.agentId,
          label: `${clientJob.label}/WG客户端池`,
          baseUrl: clientJob.baseUrl,
          jobId: data.job_id,
          status: data.status || "running",
          command: data.command,
          concurrency: allocation.clients,
          durationSec: clientBusinessDurationSec,
          scenarioNames: wireGuardBusinessScenarios.map((item) => item.name),
          strategy: "wireguard_namespace"
        });
      }
      businessJobsRef.current = jobs;
      setBusinessJobs(jobs);
      setBusinessJobId(jobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
      setBusinessPhase("running");
      setBusinessLog((prev) => [
        ...prev,
        ...jobs.map((job) => `${job.label}: ${job.jobId}，客户端数 ${job.concurrency || 1}，场景 ${(job.scenarioNames || []).join(" -> ") || "-"}`),
        `本次活跃客户端: ${clientExecutionCount}/${availableClientCount}，按客户端池实际分布到 ${executableClientJobs.length} 个 Agent`
      ].filter(Boolean));
      if (businessPollTimerRef.current) window.clearInterval(businessPollTimerRef.current);
      businessPollTimerRef.current = window.setInterval(() => {
        pollBusinessJobs(businessJobsRef.current, "wireguard-namespace-business").catch((error) => {
          setBusinessLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
        });
      }, Math.max(1, model.run.remotePullSec) * 1000);
      await pollBusinessJobs(jobs, "wireguard-namespace-business-start");
      message.success("已启动 WireGuard namespace 内业务执行");
    } catch (error) {
      setBusinessRunning(false);
      setBusinessPhase("failed");
      setBusinessLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
      message.error((error as Error).message);
    }
  };

  const patchMixedScenario = (patch: Partial<AppModel["mixedScenario"]>) => {
    patchModel({ ...model, mixedScenario: { ...model.mixedScenario, ...patch } });
  };

  const patchMixedThresholds = (patch: Partial<AppModel["mixedScenario"]["thresholds"]>) => {
    patchModel({
      ...model,
      mixedScenario: {
        ...model.mixedScenario,
        thresholds: { ...model.mixedScenario.thresholds, ...patch }
      }
    });
  };

  const patchRealBusiness = (patch: Partial<AppModel["realBusiness"]>) => {
    patchModel({ ...model, realBusiness: { ...model.realBusiness, ...patch } });
  };

  const patchRealBusinessLoadPlan = (patch: Partial<NonNullable<AppModel["realBusiness"]["loadPlan"]>>) => {
    patchRealBusiness({ loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), ...patch } });
  };

  const activeRealBusinessScenario = useMemo(() => {
    return model.realBusiness.scenarios.find((item) => item.id === model.realBusiness.activeScenarioId) || model.realBusiness.scenarios[0];
  }, [model.realBusiness.activeScenarioId, model.realBusiness.scenarios]);

  const enabledRealBusinessScenarios = useMemo(
    () => model.realBusiness.scenarios.filter((item) => item.enabled),
    [model.realBusiness.scenarios]
  );

  const patchRealBusinessScenario = (scenarioId: string, patch: Partial<RealBusinessScenario>) => {
    const scenarios = model.realBusiness.scenarios.map((item) => item.id === scenarioId ? { ...item, ...patch } : item);
    patchRealBusiness({ scenarios });
  };

  const patchRealBusinessStep = (scenarioId: string, stepId: string, patch: Partial<RealBusinessScenarioStep>) => {
    const scenarios = model.realBusiness.scenarios.map((scenario) => {
      if (scenario.id !== scenarioId) return scenario;
      return {
        ...scenario,
        steps: scenario.steps.map((step) => step.id === stepId ? { ...step, ...patch, config: patch.config ? { ...step.config, ...patch.config } : step.config } : step)
      };
    });
    patchRealBusiness({ scenarios });
  };

  const replaceRealBusinessStep = (scenarioId: string, stepId: string, nextStep: RealBusinessScenarioStep) => {
    const scenarios = model.realBusiness.scenarios.map((scenario) => {
      if (scenario.id !== scenarioId) return scenario;
      return {
        ...scenario,
        steps: scenario.steps.map((step) => step.id === stepId ? nextStep : step)
      };
    });
    patchRealBusiness({ scenarios });
  };

  const changeRealBusinessStepType = (scenarioId: string, step: RealBusinessScenarioStep, type: RealBusinessScenarioStep["type"], index: number) => {
    replaceRealBusinessStep(scenarioId, step.id, normalizeRealBusinessStepForType(step, type, index));
  };

  const addRealBusinessScenario = () => {
    const id = `real-scenario-${Date.now()}`;
    const base = activeRealBusinessScenario || model.realBusiness.scenarios[0];
    const created: RealBusinessScenario = {
      id,
      name: `真实业务场景${model.realBusiness.scenarios.length + 1}`,
      description: "按真实客户端行为编排控制动作、客户端动作和业务访问。",
      enabled: true,
      steps: base?.steps?.length ? base.steps.map((step, index) => ({ ...step, id: `step-${Date.now()}-${index}` })) : [
        newRealBusinessStep("login", 0),
        newRealBusinessStep("access_policy", 1),
        newRealBusinessStep("create_client", 2),
        newRealBusinessStep("business_access", 3)
      ]
    };
    patchRealBusiness({
      activeScenarioId: id,
      scenarios: [...model.realBusiness.scenarios, created],
      assignments: [...model.realBusiness.assignments, { scenarioId: id, concurrency: 0, weight: 0, enabled: true }]
    });
  };

  const duplicateRealBusinessScenario = () => {
    if (!activeRealBusinessScenario) return;
    const id = `real-scenario-${Date.now()}`;
    const copy: RealBusinessScenario = {
      ...activeRealBusinessScenario,
      id,
      name: `${activeRealBusinessScenario.name} 副本`,
      steps: activeRealBusinessScenario.steps.map((step, index) => ({ ...step, id: `step-${Date.now()}-${index}` }))
    };
    patchRealBusiness({
      activeScenarioId: id,
      scenarios: [...model.realBusiness.scenarios, copy],
      assignments: [...model.realBusiness.assignments, { scenarioId: id, concurrency: 0, weight: 0, enabled: true }]
    });
  };

  const deleteRealBusinessScenario = (scenarioId: string) => {
    if (model.realBusiness.scenarios.length <= 1) {
      message.warning("至少保留一个真实业务场景");
      return;
    }
    const scenarios = model.realBusiness.scenarios.filter((item) => item.id !== scenarioId);
    patchRealBusiness({
      activeScenarioId: scenarios[0]?.id || "",
      scenarios,
      assignments: model.realBusiness.assignments.filter((item) => item.scenarioId !== scenarioId)
    });
  };

  const addRealBusinessStep = (action: RealBusinessScenarioStep["action"]) => {
    if (!activeRealBusinessScenario) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      steps: [...activeRealBusinessScenario.steps, newRealBusinessStep(action, activeRealBusinessScenario.steps.length)]
    });
  };

  const convertRealBusinessStepsToFlow = () => {
    if (!activeRealBusinessScenario) return;
    const id = activeRealBusinessScenario.id;
    const flowID = `${id}-flow`;
    patchRealBusinessScenario(id, {
      flow: {
        id: flowID, name: "业务流程", kind: "sequence", enabled: true, scope: "user",
        children: activeRealBusinessScenario.steps.filter((step) => step.enabled).map((step) => ({
          id: `node-${step.id}`, name: step.name, kind: "action", enabled: true, scope: "user", action: { ...step }
        }))
      }
    });
    setSelectedRealBusinessFlowNode(flowID);
  };

  const createEmptyRealBusinessFlow = () => {
    if (!activeRealBusinessScenario) return;
    const flowID = `${activeRealBusinessScenario.id}-flow`;
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: { id: flowID, name: "新流程", kind: "sequence", enabled: true, scope: "user", children: [] } });
    setSelectedRealBusinessFlowNode(flowID);
  };

  const clearRealBusinessFlow = () => {
    if (activeRealBusinessScenario) patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: undefined });
  };

  const addRealBusinessFlowNode = (kind: RealBusinessFlowNode["kind"]) => {
    if (!activeRealBusinessScenario?.flow) return;
    const parentID = selectedRealBusinessFlowNode || activeRealBusinessScenario.flow.id;
    const id = `node-${Date.now()}`;
    const node: RealBusinessFlowNode = {
      id, name: kind === "action" ? "新动作" : `新${kind}`, kind, enabled: true, scope: "user",
      ...(kind === "action" ? { action: { id: `${id}-action`, type: "custom", action: "custom", name: "新动作", enabled: true, failurePolicy: "stop_user", config: {} } } : {}),
      ...(kind === "loop" ? { loop: { count: 1 } } : {}),
      ...(kind === "random" ? { branches: [{ id: `${id}-a`, weight: 1, children: [] }] } : {}),
      ...(kind === "condition" ? { condition: "变量名 == 值" } : {})
    };
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: updateFlowNode(activeRealBusinessScenario.flow, parentID, (parent) => ({ ...parent, children: [...(parent.children || []), node] })) });
    setSelectedRealBusinessFlowNode(id);
  };

  const deleteRealBusinessFlowNode = () => {
    if (!activeRealBusinessScenario?.flow || !selectedRealBusinessFlowNode || selectedRealBusinessFlowNode === activeRealBusinessScenario.flow.id) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: removeFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode) });
    setSelectedRealBusinessFlowNode(activeRealBusinessScenario.flow.id);
  };

  const moveRealBusinessFlowNode = (offset: number) => {
    if (!activeRealBusinessScenario?.flow || !selectedRealBusinessFlowNode) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: moveFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode, offset) });
  };

  const patchSelectedRealBusinessFlowNode = (patch: Partial<RealBusinessFlowNode>) => {
    if (!activeRealBusinessScenario?.flow || !selectedRealBusinessFlowNode) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: updateFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode, (node) => ({ ...node, ...patch })) });
  };

  const validateRealBusinessFlow = (root: any) => {
    const ids = new Set<string>();
    const visit = (node: any, insideLoop = false): void => {
      if (!node || typeof node !== "object" || !node.id || !node.kind) throw new Error("每个节点都需要 id 和 kind");
      if (ids.has(node.id)) throw new Error(`节点 ID 重复: ${node.id}`);
      ids.add(node.id);
      if (insideLoop && (node.scope === "client" || node.scope === "job" || node.kind === "cleanup")) throw new Error(`循环内不允许节点: ${node.id}`);
      if (node.scope === "job") throw new Error("job 作用域暂不支持放入虚拟用户流程");
      if (node.kind === "loop" && !node.loop?.count && !node.loop?.durationSec && !node.loop?.stopWhen) throw new Error(`循环节点缺少终止条件: ${node.id}`);
      if (node.kind === "condition" && !String(node.condition || "").trim()) throw new Error(`条件节点缺少变量表达式: ${node.id}`);
      if (node.kind === "random") {
        if (!Array.isArray(node.branches) || !node.branches.length) throw new Error(`随机节点缺少分支: ${node.id}`);
        node.branches.forEach((branch: any) => { if (!(Number(branch.weight) > 0)) throw new Error(`随机分支权重无效: ${branch.id || node.id}`); (branch.children || []).forEach((child: any) => visit(child, insideLoop || node.kind === "loop")); });
      }
      (node.children || []).forEach((child: any) => visit(child, insideLoop || node.kind === "loop"));
      (node.elseChildren || []).forEach((child: any) => visit(child, insideLoop || node.kind === "loop"));
    };
    visit(root);
  };

  const updateRealBusinessFlowJSON = (value: string) => {
    if (!activeRealBusinessScenario) return;
    try {
      const flow = JSON.parse(value);
      validateRealBusinessFlow(flow);
      patchRealBusinessScenario(activeRealBusinessScenario.id, { flow });
      message.success("流程树已更新");
    } catch (error) {
      message.error(`流程 JSON 无法保存: ${error instanceof Error ? error.message : "格式错误"}`);
    }
  };

  const realBusinessAssignmentRows = useMemo(() => {
    const byId = new Map(model.realBusiness.assignments.map((item) => [item.scenarioId, item]));
    return enabledRealBusinessScenarios.map((scenario) => byId.get(scenario.id) || { scenarioId: scenario.id, concurrency: 0, weight: 0, enabled: true });
  }, [enabledRealBusinessScenarios, model.realBusiness.assignments]);

  const patchRealBusinessAssignment = (scenarioId: string, patch: Partial<AppModel["realBusiness"]["assignments"][number]>) => {
    const existing = new Map(model.realBusiness.assignments.map((item) => [item.scenarioId, item]));
    const current = existing.get(scenarioId) || { scenarioId, concurrency: 0, weight: 0, enabled: true };
    existing.set(scenarioId, { ...current, ...patch });
    const assignments = Array.from(existing.values());
    patchRealBusiness({
      assignments,
      loadPlan: {
        ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>),
        assignments,
        mixMode: realBusinessAllocationMode === "weight" ? "weighted" : "fixed_concurrency"
      }
    });
  };

  const effectiveRealBusinessLoadMode = model.realBusiness.unifiedLoadPlan?.model || (model.realBusiness.loadMode === "weighted" ? "fixed" : model.realBusiness.loadMode);
  const realBusinessAllocationMode = model.realBusiness.scenarioAllocationMode || (model.realBusiness.loadMode === "weighted" ? "weight" : "concurrency");

  const balancedRealBusinessAssignments = (allocationMode = realBusinessAllocationMode, total = model.realBusiness.totalConcurrency) => {
    const scenarios = enabledRealBusinessScenarios;
    if (!scenarios.length) return model.realBusiness.assignments;
    const concurrency = splitConcurrency(Math.max(1, Number(total || 1)), scenarios.map(() => 1));
    const weights = splitConcurrency(100, scenarios.map(() => 1));
    return scenarios.map((scenario, index) => ({
      scenarioId: scenario.id,
      enabled: true,
      concurrency: allocationMode === "concurrency" ? concurrency[index] || 0 : 0,
      weight: allocationMode === "weight" ? weights[index] || 0 : 0
    }));
  };

  const realBusinessSelectedScenarioRows = useMemo(() => {
    if (effectiveRealBusinessLoadMode === "staircase") {
      const seen = new Set<string>();
      const rows: Array<{ scenarioId: string; enabled: boolean; concurrency: number; weight: number }> = [];
      (model.realBusiness.stages || []).forEach((stage) => {
        (stage.assignments || []).forEach((item) => {
          if (!item.enabled || seen.has(item.scenarioId)) return;
          seen.add(item.scenarioId);
          rows.push({ scenarioId: item.scenarioId, enabled: true, concurrency: item.concurrency || 0, weight: item.weight || 0 });
        });
      });
      return rows.length ? rows : realBusinessAssignmentRows;
    }
    return realBusinessAssignmentRows.filter((item) => item.enabled && (Number(item.concurrency || 0) > 0 || Number(item.weight || 0) > 0));
  }, [effectiveRealBusinessLoadMode, model.realBusiness.stages, realBusinessAssignmentRows]);

  const realBusinessSelectedScenarios = useMemo(() => {
    const byId = new Map(model.realBusiness.scenarios.map((scenario) => [scenario.id, scenario]));
    return realBusinessSelectedScenarioRows
      .map((row) => byId.get(row.scenarioId))
      .filter((scenario): scenario is NonNullable<typeof scenario> => Boolean(scenario));
  }, [model.realBusiness.scenarios, realBusinessSelectedScenarioRows]);

  const realBusinessPlannedDurationSec = useMemo(() => {
    if (effectiveRealBusinessLoadMode === "staircase") {
      return planDurationSec(realBusinessUnifiedLoadPlan);
    }
    return Math.max(1, Number(model.realBusiness.rampUpSec || 0) + Number(model.realBusiness.steadySec || 0));
  }, [effectiveRealBusinessLoadMode, model.realBusiness.rampUpSec, model.realBusiness.stages, model.realBusiness.steadySec, realBusinessUnifiedLoadPlan]);

  const realBusinessPeakConcurrency = useMemo(() => {
    if (effectiveRealBusinessLoadMode !== "staircase") {
      return Math.max(1, Number(model.realBusiness.totalConcurrency || 1));
    }
    const peak = Math.max(...(model.realBusiness.stages || []).map((stage) => Number(stage.concurrency || 0)), 0);
    return Math.max(1, peak || Number(model.realBusiness.totalConcurrency || 1));
  }, [effectiveRealBusinessLoadMode, model.realBusiness.stages, model.realBusiness.totalConcurrency]);

  const realBusinessPlanSummary = useMemo(() => {
    const scenarioText = realBusinessSelectedScenarioRows.map((row) => {
      const scenario = model.realBusiness.scenarios.find((item) => item.id === row.scenarioId);
      const value = realBusinessAllocationMode === "weight" ? `${row.weight || 0}%` : `${row.concurrency || 0}并发`;
      return `${scenario?.name || row.scenarioId}(${value})`;
    }).join("，") || "未选择";
    const agentText = model.run.remoteEnabled
      ? selectedAgents.map((agent) => `${agentDisplayName(agent)}(${clampPercent(agentWeights[agent.id] || 0)}%)`).join("，") || "未选择"
      : "本地Agent";
    const modelText = effectiveRealBusinessLoadMode === "fixed" ? "固定并发" : "阶梯加压";
    return { modelText, scenarioText, agentText, durationSec: realBusinessPlannedDurationSec };
  }, [agentWeights, effectiveRealBusinessLoadMode, model.realBusiness.scenarios, model.run.remoteEnabled, realBusinessAllocationMode, realBusinessPlannedDurationSec, realBusinessSelectedScenarioRows, selectedAgents]);

  const realBusinessLoadIssues = useMemo(() => {
    const issues: string[] = [];
    if (!enabledRealBusinessScenarios.length) issues.push("至少启用一个业务场景");
    if (effectiveRealBusinessLoadMode === "fixed" && realBusinessAllocationMode === "concurrency") {
      const sum = realBusinessAssignmentRows.filter((item) => item.enabled).reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
      if (sum !== Number(model.realBusiness.totalConcurrency || 0)) issues.push(`固定并发分配合计为 ${sum}，需要等于总并发 ${model.realBusiness.totalConcurrency}`);
    }
    if (effectiveRealBusinessLoadMode === "fixed" && realBusinessAllocationMode === "weight") {
      const sum = realBusinessAssignmentRows.filter((item) => item.enabled).reduce((acc, item) => acc + Number(item.weight || 0), 0);
      if (sum !== 100) issues.push(`权重合计为 ${sum}%，需要等于 100%`);
    }
    if (effectiveRealBusinessLoadMode === "staircase") {
      if (!(model.realBusiness.stages || []).length) {
        issues.push("阶梯加压至少需要一个阶段");
      }
      (model.realBusiness.stages || []).forEach((stage) => {
        if (Number(stage.durationSec || 0) <= 0) issues.push(`${stage.name || stage.id} 阶段时长必须大于 0`);
        if (Number(stage.concurrency || 0) <= 0) issues.push(`${stage.name || stage.id} 阶段并发必须大于 0`);
        const enabled = (stage.assignments || []).filter((item) => item.enabled);
        if (!enabled.length) issues.push(`${stage.name || stage.id} 至少选择一个业务场景`);
        const concurrencySum = enabled.reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
        const weightSum = enabled.reduce((acc, item) => acc + Number(item.weight || 0), 0);
        if (concurrencySum <= 0 && weightSum !== 100) issues.push(`${stage.name || stage.id} 使用权重分配时权重合计需要等于 100%`);
        if (concurrencySum > 0 && concurrencySum !== Number(stage.concurrency || 0)) issues.push(`${stage.name || stage.id} 场景并发合计为 ${concurrencySum}，需要等于阶段并发 ${stage.concurrency}`);
      });
    }
    const missingBusiness = realBusinessSelectedScenarios.filter((scenario) =>
      scenario.steps.some((step) => step.enabled && step.action === "business_access" && !(step.config.businessScenarioIds || []).length && !(step.config.businessInterfaceIds || []).length)
    );
    if (missingBusiness.length) issues.push(`业务访问动作未选择业务接口或业务场景：${missingBusiness.map((item) => item.name).join("、")}`);
    return issues;
  }, [effectiveRealBusinessLoadMode, model.realBusiness.stages, model.realBusiness.totalConcurrency, realBusinessAllocationMode, realBusinessAssignmentRows, realBusinessSelectedScenarios]);

  const realBusinessDependencyIssues = useMemo(() => {
    return realBusinessSelectedScenarios.flatMap((scenario) => analyzeRealBusinessScenarioDependencies(scenario, model));
  }, [model, realBusinessSelectedScenarios]);

  const realBusinessStepOutputOptions = (step: RealBusinessScenarioStep) => {
    const assetVars = realBusinessAssetOutputVars(step, model);
    const currentVars = step.outputVars || [];
    return uniqueRealBusinessVars([...assetVars, ...currentVars, ...(REAL_BUSINESS_DEFAULT_OUTPUTS[step.action] || [])])
      .map((name) => ({
        label: assetVars.includes(name) ? `${name}（资产标记）` : name,
        value: name
      }));
  };

  const realBusinessScenarioPlanRows = useMemo(() => {
    return realBusinessSelectedScenarioRows.map((row, index) => {
      const scenario = model.realBusiness.scenarios.find((item) => item.id === row.scenarioId);
      const enabledSteps = (scenario?.steps || []).filter((step) => step.enabled);
      const dependencyCount = realBusinessDependencyIssues.filter((issue) => issue.scenarioId === row.scenarioId).length;
      return {
        key: row.scenarioId || `scenario-plan-${index}`,
        name: scenario?.name || row.scenarioId || "-",
        mode: realBusinessAllocationMode === "weight" ? "权重" : "并发",
        concurrency: Number(row.concurrency || 0),
        weight: Number(row.weight || 0),
        steps: enabledSteps.map((step) => step.name || REAL_BUSINESS_ACTION_LABELS[step.action] || step.action).join(" -> "),
        stepCount: enabledSteps.length,
        dependencies: dependencyCount
      };
    });
  }, [model.realBusiness.scenarios, realBusinessAllocationMode, realBusinessDependencyIssues, realBusinessSelectedScenarioRows]);

  const realBusinessAgentPlanRows = useMemo(() => {
    const targets = model.run.remoteEnabled && selectedAgents.length
      ? selectedAgents.map((agent) => ({ ...agent, id: agent.id, label: agentDisplayName(agent), weight: clampPercent(agentWeights[agent.id] || 0), status: agent.status || "unknown", version: agent.version || "-" }))
      : [{ id: "local", label: "本地Agent", weight: 100, status: "local", version: EXPECTED_AGENT_VERSION, namespace_mode: true, ip_cmd_path: "local", wg_cmd_path: "local" }];
    const allocations = splitConcurrency(realBusinessPeakConcurrency, targets.map((target) => target.weight || 0));
    return targets.map((target: any, index) => ({
      key: target.id,
      agent: target.label,
      status: target.status,
      version: target.version,
      weight: target.weight,
      concurrency: allocations[index] || 0,
      cpu: Number(target.cpu_num || 0),
      jobsRunning: Number(target.jobs_running || 0),
      namespaceMode: target.namespace_mode,
      ipReady: Boolean(target.ip_cmd_path) && !target.ip_cmd_error,
      wgReady: Boolean(target.wg_cmd_path) && !target.wg_cmd_error,
      memMb: Number(target.mem_alloc_mb || 0)
    }));
  }, [agentWeights, model.run.remoteEnabled, realBusinessPeakConcurrency, selectedAgents]);

  const realBusinessStagePlanRows = useMemo(() => {
    if (effectiveRealBusinessLoadMode !== "staircase") {
      return [{
        key: "steady",
        name: "固定并发",
        durationSec: realBusinessPlannedDurationSec,
        concurrency: realBusinessPeakConcurrency,
        assignments: realBusinessScenarioPlanRows.map((row) => `${row.name}:${row.mode === "权重" ? `${row.weight}%` : `${row.concurrency}并发`}`).join("，") || "-"
      }];
    }
    return (model.realBusiness.stages || []).map((stage, index) => ({
      key: stage.id,
      name: `阶梯阶段${index + 1}`,
      durationSec: Number(stage.durationSec || 0),
      concurrency: Number(stage.concurrency || 0),
      assignments: (stage.assignments || []).filter((item) => item.enabled).map((item) => {
        const scenario = model.realBusiness.scenarios.find((candidate) => candidate.id === item.scenarioId);
        return `${scenario?.name || item.scenarioId}:${Number(item.concurrency || 0) > 0 ? `${item.concurrency}并发` : `${item.weight || 0}%`}`;
      }).join("，") || "-"
    }));
  }, [effectiveRealBusinessLoadMode, model.realBusiness.scenarios, model.realBusiness.stages, realBusinessPeakConcurrency, realBusinessPlannedDurationSec, realBusinessScenarioPlanRows]);

  const primaryRealBusinessScenario = () => {
    const assigned = realBusinessAssignmentRows.find((item) => item.enabled && (Number(item.concurrency || 0) > 0 || Number(item.weight || 0) > 0));
    return model.realBusiness.scenarios.find((item) => item.id === assigned?.scenarioId) || enabledRealBusinessScenarios[0] || activeRealBusinessScenario;
  };

  const syncMixedScenarioFromRealBusiness = (concurrency: number) => {
    const scenario = primaryRealBusinessScenario();
    const steps = scenario?.steps?.filter((step) => step.enabled) || [];
    const hasBusiness = steps.some((step) => step.action === "business_access");
    const hasLogout = steps.some((step) => step.action === "logout");
    const hasRefresh = steps.some((step) => step.action === "refresh_token");
    const hasAppList = steps.some((step) => step.action === "app_list");
    const businessStep = steps.find((step) => step.action === "business_access");
    return {
      ...model.mixedScenario,
      enabled: true,
      journeyType: hasBusiness ? (hasLogout ? "login_business_logout" : "login_business") : "login_tunnel",
      concurrency,
      rampUpSec: model.realBusiness.rampUpSec,
      steadySec: model.realBusiness.steadySec,
      timeoutSec: model.realBusiness.timeoutSec,
      appListPollEnabled: hasAppList,
      appListPollIntervalSec: Number(steps.find((step) => step.action === "app_list")?.config.intervalSec || model.mixedScenario.appListPollIntervalSec || 60),
      refreshTokenEnabled: hasRefresh,
      refreshTokenIntervalSec: Number(steps.find((step) => step.action === "refresh_token")?.config.intervalSec || model.mixedScenario.refreshTokenIntervalSec || 300),
      businessEnabled: hasBusiness,
      businessScenarioIds: businessStep?.config.businessScenarioIds?.length ? businessStep.config.businessScenarioIds : model.mixedScenario.businessScenarioIds,
      businessDurationSec: Number(model.mixedScenario.businessDurationSec || model.realBusiness.timeoutSec || 10),
      businessRpsMode: model.realBusiness.businessRpsMode,
      businessRps: model.realBusiness.businessRps,
      keepAlive: model.realBusiness.keepAlive,
      failureSampleLimit: model.realBusiness.failureSampleLimit,
      logoutEnabled: hasLogout,
      cleanupPolicy: model.realBusiness.cleanupPolicy
    } as AppModel["mixedScenario"];
  };

  const selectedMixedBusinessScenarios = () => {
    const scenarioIds = uniqueStrings(
      enabledRealBusinessScenarios.flatMap((scenario) =>
        scenario.steps
          .filter((step) => step.enabled && step.action === "business_access")
          .flatMap((step) => step.config.businessScenarioIds || (step.assetRef?.kind === "business_scenario" ? [step.assetRef.id] : []))
      )
    );
    const interfaceIds = uniqueStrings(
      enabledRealBusinessScenarios.flatMap((scenario) =>
        scenario.steps
          .filter((step) => step.enabled && step.action === "business_access")
          .flatMap((step) => step.config.businessInterfaceIds || (step.assetRef?.kind === "business_interface" ? [step.assetRef.id] : []))
      )
    );
    const selected = model.business.scenarios.filter((scenario) => (scenarioIds || []).includes(scenario.id));
    if (selected.length) return selected;
    if (interfaceIds.length) {
      return [{
        id: "real-business-inline-interfaces",
        name: "真实业务场景内联业务接口",
        mode: "sequence" as const,
        weight: 100,
        steps: interfaceIds.map((interface_id) => ({ interface_id, enabled: true }))
      }];
    }
    return selectedBusinessScenarios;
  };

  const createMixedJourneyPayload = (concurrency: number, csvShard?: CsvShardInfo, targetBaseUrl = "http://127.0.0.1:18080", agentPlan?: any) => {
    const mixed = syncMixedScenarioFromRealBusiness(concurrency);
    const effectiveUnifiedPlan = agentPlan?.stages?.length ? { model: "staircase" as const, stages: agentPlan.stages } : realBusinessUnifiedLoadPlan;
    const businessScenarios = selectedMixedBusinessScenarios();
    const effectiveCsv = getEffectiveCsvInput(model.environment.csvPath || model.run.csvPath);
    const controlScenarioIds = uniqueStrings(
      enabledRealBusinessScenarios.flatMap((scenario) =>
        scenario.steps
          .filter((step) => step.enabled && step.type === "control")
          .map((step) => step.config.controlScenarioId || (step.assetRef?.kind === "control_scenario" ? step.assetRef.id : ""))
          .filter(Boolean)
      )
    );
    const controlOrder = controlScenarioIds.length ? controlScenarioIds : runOrder;
    const controlEnabled = controlScenarioIds.length
      ? Object.fromEntries(controlScenarioIds.map((id) => [id, true]))
      : runEnabled;
    const realScenarios = realBusinessSelectedScenarios.map((scenario) => ({
      id: scenario.id,
      name: scenario.name,
      description: scenario.description,
      enabled: scenario.enabled,
      mode: scenario.mode || "transactional",
      steps: scenario.steps.filter((step) => step.enabled).map((step) => ({
        id: step.id,
        type: step.type,
        action: step.action,
        name: step.name,
        phase: step.phase || "init",
        run_mode: step.runMode || "once",
        schedule: step.schedule || {},
        failure_policy: step.failurePolicy,
        retry_policy: step.retryPolicy || { maxRetries: 0, backoff: "fixed", intervalSec: 1 },
        asset_ref: step.assetRef,
        input_vars: step.inputVars || [],
        output_vars: effectiveRealBusinessOutputsWithAssets(step, model),
        config: step.config
      }))
    }));
    const realAssignments = realBusinessAssignmentRows
      .filter((item) => item.enabled && (Number(item.concurrency || 0) > 0 || Number(item.weight || 0) > 0))
      .map((item) => ({
        scenario_id: item.scenarioId,
        concurrency: Number(item.concurrency || 0),
        weight: Number(item.weight || 0)
      }));
    const scaleStageAssignments = (stage: AppModel["realBusiness"]["stages"][number], targetConcurrency: number) => {
      const enabled = (stage.assignments || []).filter((item) => item.enabled);
      if (!enabled.length) return [];
      const explicitTotal = enabled.reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
      const weights = explicitTotal > 0
        ? enabled.map((item) => Math.max(0, Number(item.concurrency || 0)))
        : enabled.map((item) => Math.max(0, Number(item.weight || 0)));
      const split = splitConcurrency(Math.max(1, targetConcurrency), weights.some((value) => value > 0) ? weights : enabled.map(() => 1));
      return enabled.map((item, index) => ({
        scenario_id: item.scenarioId,
        concurrency: split[index] || 0,
        weight: explicitTotal > 0 ? 0 : Number(item.weight || 0)
      }));
    };
    const realStages = effectiveRealBusinessLoadMode === "staircase"
      ? (model.realBusiness.stages || []).map((stage) => {
        const scaledConcurrency = Math.max(1, Math.round(Number(stage.concurrency || 1) * Math.max(1, concurrency) / realBusinessPeakConcurrency));
        return {
          id: stage.id,
          name: stage.name,
          duration_sec: Math.max(1, Number(stage.durationSec || 1)),
          concurrency: scaledConcurrency,
          assignments: scaleStageAssignments(stage, scaledConcurrency)
        };
      })
      : [];
    return {
      duration: `${Math.max(1, planDurationSec(effectiveUnifiedPlan))}s`,
      concurrency: Math.max(1, Number(agentPlan?.peakConcurrency || concurrency || mixed.concurrency || 1)),
      ramp_up: `${effectiveUnifiedPlan.model === "fixed" ? Math.max(0, Number(effectiveUnifiedPlan.rampUpSec || 0)) : 0}s`,
      load_plan: effectiveUnifiedPlan,
      log_mode: mixedLogDetailMode ? "debug" : "compact",
      csv_content: csvShard?.content || effectiveCsv.content,
      csv_name: csvShard ? `${effectiveCsv.displayName || csvName || "users.csv"}#rows-${csvShard.startRow}-${csvShard.endRow}` : (csvName || effectiveCsv.displayName || fileNameFromPath(model.environment.csvPath || model.run.csvPath || "users.csv")),
      csv_path: csvShard?.content ? "" : csvPathForAgentTarget(effectiveCsv.path, targetBaseUrl),
      timeout: `${Math.max(1, Number(mixed.timeoutSec || 1))}s`,
      journey: {
        type: mixed.journeyType,
        device_report: mixed.deviceReportEnabled,
        app_list_poll: mixed.appListPollEnabled,
        app_list_poll_interval: `${Math.max(1, Number(mixed.appListPollIntervalSec || 1))}s`,
        refresh_token: mixed.refreshTokenEnabled,
        refresh_token_interval: `${Math.max(1, Number(mixed.refreshTokenIntervalSec || 1))}s`,
        logout: mixed.logoutEnabled,
        cleanup_policy: mixed.cleanupPolicy
      },
      real_business: {
        enabled: true,
        observation_mode: model.realBusiness.observationMode || "formal",
        ready_preflight_users: Math.max(1, Number(model.realBusiness.readyPreflightUsers || 10)),
        load_mode: effectiveRealBusinessLoadMode,
        scenario_allocation_mode: realBusinessAllocationMode,
        total_concurrency: effectiveRealBusinessLoadMode === "staircase" ? Math.max(...(model.realBusiness.stages || []).map((stage) => Number(stage.concurrency || 0)), model.realBusiness.totalConcurrency) : model.realBusiness.totalConcurrency,
        planned_duration_sec: realBusinessPlannedDurationSec,
        assets_snapshot: {
          control_scenarios: model.scenarios.filter((scenario) => controlScenarioIds.includes(scenario.id)),
          control_interfaces: model.templates,
          business_scenarios: businessScenarios,
          business_interfaces: model.business.interfaces,
          client_actions: CLIENT_ACTION_OPTIONS
        },
        scenarios: realScenarios,
        assignments: realAssignments,
        stages: realStages,
        load_plan: {
          profile: effectiveRealBusinessLoadMode,
          mix_mode: realBusinessAllocationMode === "weight" ? "weighted" : "fixed_concurrency",
          total_concurrency: model.realBusiness.totalConcurrency,
          ramp_up_sec: model.realBusiness.rampUpSec,
          duration_sec: realBusinessPlannedDurationSec,
          assignments: realAssignments,
          stages: realStages,
          refill_transactional_users: model.realBusiness.loadPlan?.refillTransactionalUsers ?? true,
          keep_long_lived_users: model.realBusiness.loadPlan?.keepLongLivedUsers ?? true
        },
        unified_load_plan: effectiveUnifiedPlan,
        thresholds: model.realBusiness.thresholds || {}
      },
      control: {
        host: activeEnvironment.controllerHost || model.run.host,
        port: activeEnvironment.controllerPort || model.run.port,
        public_key: model.run.publicKey,
        duration: `${Math.max(1, Number(mixed.timeoutSec || model.run.timeoutSec || 1))}s`,
        action_duration: `${Math.max(1, Number(mixed.timeoutSec || model.run.timeoutSec || 1))}s`,
        timeout: `${Math.max(1, Number(mixed.timeoutSec || model.run.timeoutSec || 1))}s`,
        mode: model.run.mode,
        scenario_content: buildScenarioContent(model, controlOrder, controlEnabled, { includePhases: false }),
        scenario_name: "control-scenario.generated.json",
        wireguard_key_strategy: model.run.wireGuardKeyStrategy || "per_user",
        wireguard_peer_public_key: model.run.wireGuardPeerPublicKey || DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
        wireguard_endpoint: model.run.wireGuardEndpoint || "",
        insecure: model.run.insecure
      },
      wireguard: {
        namespace_prefix: model.wireguardClientSim.namespacePrefix,
        interface_prefix: model.wireguardClientSim.wireguardInterfacePrefix,
        ready_mode: mixed.tunnelReadyMode,
        max_clients_per_agent: Math.max(1, Number(mixed.maxClientsPerAgent || 1)),
        business_probe_url: model.wireguardClientSim.businessProbeUrl
      },
      business: {
        enabled: mixed.businessEnabled,
        scenario_content: createBusinessScenarioContent(businessScenarios),
        scenario_name: "business-scenario.generated.json",
        rps_mode: mixed.businessRpsMode,
        rps: Math.max(0, Number(mixed.businessRps || 0)),
        duration: `${Math.max(1, Number(mixed.businessDurationSec || 1))}s`,
        action_duration: `${Math.max(1, Number(model.realBusiness.timeoutSec || mixed.timeoutSec || 10))}s`,
        iterations: 1,
        keep_alive: mixed.keepAlive,
        failure_sample_limit: Math.max(1, Number(mixed.failureSampleLimit || 1)),
        insecure_tls: model.business.insecureTLS
      },
      thresholds: {
        max_login_error_rate: mixed.thresholds.maxLoginErrorRate,
        max_policy_error_rate: mixed.thresholds.maxPolicyErrorRate,
        max_tunnel_error_rate: mixed.thresholds.maxTunnelErrorRate,
        max_business_error_rate: mixed.thresholds.maxBusinessErrorRate,
        max_refresh_error_rate: mixed.thresholds.maxRefreshErrorRate,
        max_logout_error_rate: mixed.thresholds.maxLogoutErrorRate,
        max_login_p95_ms: mixed.thresholds.maxLoginP95Ms,
        max_tunnel_ready_p95_ms: mixed.thresholds.maxTunnelReadyP95Ms,
        max_business_p95_ms: mixed.thresholds.maxBusinessP95Ms,
        auto_stop: mixed.autoStopEnabled
      }
    };
  };

  const applyMixedScenarioResults = (jobs: ExecutionJob[]) => {
    const summaries = jobs.map((job) => job.summary).filter(Boolean);
    if (!summaries.length) {
      setSummaryRaw({
        kind: "mixed_journey_multi_agent",
        total_users: model.realBusiness.totalConcurrency,
        completed_users: 0,
        failed_users: jobs.length,
        stages: { agent: { success: 0, fail: Math.max(1, jobs.length), rps: 0, p95_ms: 0 } },
        failure_top: jobs.map((job) => ({ stage: "agent", reason: `${job.label}: ${job.error || job.status || "未返回summary"}`, count: 1 }))
      });
      setRows([]);
      setResultSource("mixed");
      return;
    }
    const mergeMixedStages = () => {
      const out: Record<string, any> = {};
      summaries.forEach((summary: any) => {
        Object.entries(summary?.stages || {}).forEach(([key, value]: [string, any]) => {
          const current = out[key] || { success: 0, fail: 0, rps: 0, p95_ms: 0 };
          current.success += Number(value?.success || 0);
          current.fail += Number(value?.fail || 0);
          current.rps += Number(value?.rps || 0);
          current.p95_ms = Math.max(Number(current.p95_ms || 0), Number(value?.p95_ms || 0));
          out[key] = current;
        });
      });
      return out;
    };
    const mergeFailureTop = () => {
      const byKey = new Map<string, any>();
      summaries.forEach((summary: any) => {
        (Array.isArray(summary?.failure_top) ? summary.failure_top : []).forEach((item: any) => {
          const key = `${item?.stage || "-"}::${item?.reason || "-"}`;
          const current = byKey.get(key) || { stage: item?.stage || "-", reason: item?.reason || "-", count: 0 };
          current.count += Number(item?.count || 0);
          byKey.set(key, current);
        });
      });
      return [...byKey.values()].sort((a, b) => Number(b.count || 0) - Number(a.count || 0)).slice(0, 20);
    };
    const mergeThresholds = () => {
      const checks = summaries.flatMap((summary: any) => Array.isArray(summary?.thresholds?.checks) ? summary.thresholds.checks : []);
      if (!checks.length) return undefined;
      return { pass: checks.every((item: any) => item?.pass !== false), checks };
    };
    const mergeFailureSamples = () => compactMixedFailureSamples(summaries.flatMap((summary: any) => {
      const top = Array.isArray(summary?.failure_samples) ? summary.failure_samples : [];
      const business = Array.isArray(summary?.business?.failure_samples) ? summary.business.failure_samples : [];
      return [...top, ...business].map((item: any) => ({
        stage: item?.stage || "business",
        agent: item?.agent || summary?.agent || summary?.agent_label || "",
        ...item
      }));
    }), 100);
    const mixedSummary = summaries.length === 1 ? {
      ...summaries[0],
      failure_samples: compactMixedFailureSamples([
        ...(Array.isArray(summaries[0]?.failure_samples) ? summaries[0].failure_samples : []),
        ...(Array.isArray(summaries[0]?.business?.failure_samples) ? summaries[0].business.failure_samples : [])
      ], 100)
    } : {
      kind: "mixed_journey_multi_agent",
      jobs: summaries,
      total_users: summaries.reduce((acc, item: any) => acc + Number(item?.total_users || item?.journey_attempts || 0), 0),
      completed_users: summaries.reduce((acc, item: any) => acc + Number(item?.completed_users || 0), 0),
      failed_users: summaries.reduce((acc, item: any) => acc + Number(item?.failed_users || 0), 0),
      configured_concurrency: summaries.reduce((acc, item: any) => acc + Number(item?.configured_concurrency || item?.worker_count || 0), 0),
      worker_count: summaries.reduce((acc, item: any) => acc + Number(item?.worker_count || item?.configured_concurrency || 0), 0),
      journey_attempts: summaries.reduce((acc, item: any) => acc + Number(item?.journey_attempts || item?.cumulative_journeys || item?.total_users || 0), 0),
      cumulative_journeys: summaries.reduce((acc, item: any) => acc + Number(item?.cumulative_journeys || item?.journey_attempts || item?.total_users || 0), 0),
      peak_online_users: summaries.reduce((acc, item: any) => acc + Number(item?.online_effective_peak || item?.peak_online_users || 0), 0),
      online_effective_peak: summaries.reduce((acc, item: any) => acc + Number(item?.online_effective_peak || item?.peak_online_users || 0), 0),
      online_effective_current: summaries.reduce((acc, item: any) => acc + Number(item?.online_effective_current || item?.online_effective_peak || item?.peak_online_users || 0), 0),
      peak_ready_clients: summaries.reduce((acc, item: any) => acc + Number(item?.peak_ready_clients || 0), 0),
      elapsed_sec: Math.max(...summaries.map((item: any) => Number(item?.elapsed_sec || 0))),
      stages: mergeMixedStages(),
      failure_top: mergeFailureTop(),
      thresholds: mergeThresholds(),
      failure_samples: mergeFailureSamples(),
      scenario_results: summaries.flatMap((item: any) => Array.isArray(item?.scenario_results) ? item.scenario_results : [])
    };
    setSummaryRaw(mixedSummary);
    setRows(parseSummaryObject(mixedSummary));
    setResultSource("mixed");
    const businessSummaries = summaries.map((item: any) => item?.business || item).filter((item: any) => item?.business_interfaces || item?.business_scenarios || item?.total_requests);
    const mergedBusiness = mergeBusinessSummaries(businessSummaries, "parallel");
    if (mergedBusiness) {
      setBusinessSummaryRaw(mergedBusiness);
      const point = buildBusinessTrendPoint(mergedBusiness);
      setBusinessTrendPoints(point ? [point] : []);
      businessTrendPointsRef.current = point ? [point] : [];
    } else {
      setBusinessSummaryRaw(null);
      setBusinessTrendPoints([]);
      businessTrendPointsRef.current = [];
    }
  };

  const startTunnelTest = async () => {
    if (tunnelRunning) return;
    if (!model.tunnel.enabled) {
      message.warning("请先开启网络链路专项开关");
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
    setTunnelLog([`开始网络链路专项 ${new Date().toLocaleString()}`]);
    tunnelJobsRef.current = [];
    tunnelServerJobsRef.current = [];
    tunnelSamplesRef.current = [];
    lastTunnelStatusKeyRef.current = "";
    lastTunnelSummaryKeyRef.current = "";
    try {
      const targets = await resolveExecutionTargets();
      for (const target of targets) {
        const health = await fetchAgentHealth(target.baseUrl);
        if (!health.iperf3_available) {
          throw new Error(`${target.label} 执行端未找到可用 iperf3。请在压测环境中重新安装/更新 Agent，或在该机器安装 iperf3。health错误: ${health.iperf3_error || "-"}`);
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
          throw new Error("已开启自动启动 Server Agent，请先在压测环境中选择作为 iperf3 Server 的 Agent");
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
          command: serverData.command,
          durationSec: model.tunnel.durationSec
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
          command: data.command,
          durationSec: model.tunnel.durationSec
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
      message.success("已启动网络链路专项");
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
        ? `${rawMessage}\n该 Agent 版本不支持网络链路专项，请在压测环境 > Agent手册 中重新安装/更新 quic-remote-agent 后再执行。`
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
    if (!getEffectiveCsvInput().content.trim() && !(activeEnvironment.csvPath.trim() || model.run.csvPath.trim())) {
      message.error("请先在测试环境中上传 CSV 文件，或填写执行端可读取的 CSV 路径");
      return;
    }
    const selectedScenarioIds = runOrder.filter((id) => runEnabled[id]);
    const stagedScenarioIds = controlLoadPlan.model === "staircase"
      ? uniqueStrings(controlLoadPlan.stages.flatMap((stage) => stageScenarioAssignments(stage, selectedScenarioIds)
        .filter((item) => !selectedScenarioIds.length || selectedScenarioIds.includes(item.scenarioId))
        .map((item) => item.scenarioId)))
      : [];
    if (!selectedScenarioIds.length && !stagedScenarioIds.length) {
      message.error("请至少启用一个场景");
      return;
    }
    setRunPhase("starting");
    setRunning(true);
    controlStopRequestedRef.current = false;
    setRows([]);
    setSummaryRaw(null);
    setResultSource("");
    setTrendPoints([]);
    trendPointsRef.current = [];
    setExecutionJobs([]);
    executionJobsRef.current = [];
    setExecutedControlScenarioIds([]);
    lastExecutionStatusKeyRef.current = "";
    autoBusinessStartedRef.current = false;
    clearFinalPullTimers();
    try {
      const targets = await resolveExecutionTargets();
      if (model.run.remoteEnabled && (targets.some((target) => target.weight <= 0) || targets.reduce((acc, item) => acc + item.weight, 0) !== 100)) {
        throw new Error("远程 Agent 分压比例必须合计 100%，且每个已选 Agent 比例需要大于 0");
      }
      const jobs: ExecutionJob[] = [];
      const executionScenarioIds = controlLoadPlan.model === "staircase"
        ? stagedScenarioIds
        : selectedScenarioIds;
      setExecutedControlScenarioIds(executionScenarioIds);
      const scenarioPlans = new Map<string, Array<{ id: string; name: string; targetConcurrency: number; transitionSec: number; holdSec: number }>>();
      if (controlLoadPlan.model === "staircase") {
        for (const scenarioId of executionScenarioIds) {
          for (let targetIndex = 0; targetIndex < targets.length; targetIndex += 1) {
            const stages = controlLoadPlan.stages.map((stage) => {
              const assignments = stageScenarioAssignments(stage, selectedScenarioIds)
                .filter((item) => !selectedScenarioIds.length || selectedScenarioIds.includes(item.scenarioId));
              const scenarioIndex = assignments.findIndex((item) => item.scenarioId === scenarioId);
              const scenarioConcurrency = scenarioIndex < 0 ? 0 : splitConcurrencyExactly(stage.targetConcurrency, assignments.map((item) => item.weight))[scenarioIndex] || 0;
              const targetConcurrency = splitConcurrencyExactly(scenarioConcurrency, targets.map((target) => target.weight))[targetIndex] || 0;
              return { id: stage.id, name: stage.name, targetConcurrency, transitionSec: stage.transitionSec, holdSec: stage.holdSec };
            });
            scenarioPlans.set(`${scenarioId}:${targetIndex}`, stages);
          }
        }
      }
      const scenarioAllocations = controlLoadPlan.model === "staircase"
        ? executionScenarioIds.map(() => 1)
        : splitConcurrencyExactly(model.run.concurrency, selectedScenarioIds.map(() => 1));
      for (let scenarioIndex = 0; scenarioIndex < executionScenarioIds.length; scenarioIndex += 1) {
        const scenarioId = executionScenarioIds[scenarioIndex];
        const scenario = model.scenarios.find((item) => item.id === scenarioId);
        if (!scenario || (scenarioAllocations[scenarioIndex] || 0) <= 0) continue;
        const enabled = Object.fromEntries(model.scenarios.map((item) => [item.id, item.id === scenarioId]));
        const content = buildScenarioContent(model, runOrder, enabled, { includePhases: false });
        for (let i = 0; i < targets.length; i += 1) {
          const target = targets[i];
          const continuousStages = scenarioPlans.get(`${scenarioId}:${i}`);
          const peakConcurrency = continuousStages
            ? Math.max(...continuousStages.map((stage) => stage.targetConcurrency), 0)
            : splitConcurrencyExactly(scenarioAllocations[scenarioIndex], targets.map((target) => target.weight))[i] || 0;
          if (peakConcurrency <= 0) continue;
          const loadPlan = continuousStages
            ? { model: "staircase", stages: continuousStages }
            : { model: "fixed", targetConcurrency: peakConcurrency, rampUpSec: controlLoadPlan.model === "fixed" ? controlLoadPlan.rampUpSec : 0, holdSec: controlLoadPlan.model === "fixed" ? controlLoadPlan.holdSec : model.run.durationSec };
          const payload = createRunPayload(content, peakConcurrency, { targetBaseUrl: target.baseUrl, loadPlan });
          const data = await proxyAgent(target.baseUrl, "/api/run/start", "POST", payload) as RemoteStartResponse;
          if (!data.job_id) {
            throw new Error(`${target.label} 启动失败：执行端未返回任务ID`);
          }
          jobs.push({
            agentId: target.id,
            label: `${target.label}/${scenario.name}`,
            baseUrl: target.baseUrl,
            jobId: data.job_id,
            status: data.status || "running",
            command: data.command,
            concurrency: peakConcurrency,
            durationSec: controlLoadPlan.model === "staircase" ? controlLoadTotalDuration : undefined
          });
        }
      }
      if (!jobs.length) throw new Error("当前并发不足以分配给所选场景，请提高并发或减少场景");
      executionJobsRef.current = jobs;
      setExecutionJobs(jobs);
      const scenarioNames = executionScenarioIds.map((id) => model.scenarios.find((scenario) => scenario.id === id)?.name || id);
      const historyId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
      const historyRecord: RunHistoryRecord = {
        id: historyId,
        name: `${scenarioNames.join(", ") || "未命名任务"} ${new Date().toLocaleString()}`,
        status: "running",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: model.run.remoteEnabled ? "remote" : "local",
        scenarioIds: executionScenarioIds,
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
      setTargetDuration(controlLoadTotalDuration || model.run.durationSec);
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
    controlStopRequestedRef.current = true;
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
    if (compositeRunning || running || tunnelRunning) {
      message.warning("已有控制层、链路或真实业务场景任务正在执行，请先停止或等待结束");
      return;
    }
    const effectiveCsvPath = activeEnvironment.csvPath.trim() || model.run.csvPath.trim();
    const effectiveCsv = getEffectiveCsvInput(effectiveCsvPath);
    if (!effectiveCsv.content.trim() && !effectiveCsvPath) {
      message.error("真实业务场景压测需要 CSV 用户数据，请先在测试环境配置 CSV，或上传 CSV");
      return;
    }
    if (realBusinessLoadIssues.length) {
      message.error(realBusinessLoadIssues[0]);
      return;
    }

    for (const scenario of enabledRealBusinessScenarios) {
      if (!scenario.flow) continue;
      try {
        validateRealBusinessFlow(scenario.flow);
      } catch (error) {
        message.error(`场景“${scenario.name}”流程树无效: ${error instanceof Error ? error.message : "配置错误"}`);
        return;
      }
    }
    const blockedReadiness = realBusinessReadinessRows.filter((row) => row.level === "block");
    if (blockedReadiness.length) {
      Modal.error({
        title: "真实业务场景压测已被执行前检查阻断",
        width: 720,
        content: (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Text>请先处理以下阻断项，再启动任务。</Text>
            <Table
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={blockedReadiness}
              columns={[
                { title: "域", dataIndex: "domain", width: 100 },
                { title: "检查项", dataIndex: "item", width: 140 },
                { title: "说明", dataIndex: "detail" },
                { title: "建议动作", dataIndex: "action", width: 220, render: renderReadinessAction }
              ]}
            />
          </Space>
        )
      });
      return;
    }
    const primaryScenario = primaryRealBusinessScenario();
    const primaryMixed = syncMixedScenarioFromRealBusiness(model.realBusiness.totalConcurrency);
    if (primaryMixed.businessEnabled && (!model.business.interfaces.length || !selectedMixedBusinessScenarios().length)) {
      message.error("真实业务场景包含业务访问，请先配置业务场景");
      return;
    }

    compositeRunningRef.current = true;
    setCompositeRunning(true);
    setCompositePhase("starting");
    setCompositeLog([`开始真实业务场景压测 ${new Date().toLocaleString()}`]);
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
      if (model.run.remoteEnabled) {
        const unsupported = targets.filter((target: any) => !hasRealBusinessAgentCapability(target));
        if (unsupported.length) {
          throw new Error(`真实业务场景需要 Agent ${EXPECTED_AGENT_VERSION} 且上报 mixed_journey/real_business 能力，请先更新: ${unsupported.map((target: any) => `${target.label}=版本${target.version || "未知"}, mixed_journey=${target.mixed_journey ? "是" : "否"}, real_business=${target.real_business ? "是" : "否"}`).join(", ")}`);
        }
      }
      if (model.run.remoteEnabled && (targets.some((target) => target.weight <= 0) || targets.reduce((acc, item) => acc + item.weight, 0) !== 100)) {
        throw new Error("远程 Agent 分压比例必须合计 100%，且每个已选 Agent 比例需要大于 0");
      }
      const agentPlans = partitionPlanForAgents(realBusinessUnifiedLoadPlan, targets.map((target) => ({ agentId: target.id, label: target.label, weight: target.weight })));
      const allocations = agentPlans.map((item) => item.peakConcurrency);
      const csvShards = effectiveCsv.content.trim()
        ? buildCsvContentShards(effectiveCsv.content, targets.map((target) => target.weight))
        : [];
      if (csvShards.length && csvShards.some((shard, index) => (allocations[index] || 0) > 0 && shard.rowCount < (allocations[index] || 0))) {
        throw new Error(`CSV 用户数据不足以按 Agent 分片：${targets.map((target, index) => `${target.label}=并发${allocations[index] || 0}/CSV${csvShards[index]?.rowCount || 0}行`).join("，")}`);
      }
      const mixedJobs: ExecutionJob[] = [];
      setElapsedSec(0);
      setTargetDuration(realBusinessPlannedDurationSec);
      appendCompositeLog([
        `真实业务场景: ${primaryScenario?.name || "未命名场景"}`,
        `动作链: ${(primaryScenario?.steps || []).filter((step) => step.enabled).map((step) => step.name || REAL_BUSINESS_ACTION_LABELS[step.action]).join(" -> ")}`,
        `执行模型: ${realBusinessPlanSummary.modelText}，计划时长: ${formatDurationSec(realBusinessPlanSummary.durationSec)}`,
        `业务场景: ${realBusinessPlanSummary.scenarioText}`,
        `Agent分片并发: ${targets.map((target, index) => `${target.label}=单节点${allocations[index] || 1}`).join(", ")}；合计 ${allocations.reduce((acc, item) => acc + Number(item || 0), 0)}`,
        `用户CSV: ${csvInputSummary(effectiveCsvPath)}`,
        ...(csvShards.length ? [`CSV分片: ${targets.map((target, index) => {
          const shard = csvShards[index];
          return `${target.label}=行${shard?.startRow || 0}-${shard?.endRow || 0}/${shard?.rowCount || 0}，用户${shard?.firstUser || "-"}~${shard?.lastUser || "-"}`;
        }).join("；")}`] : ["CSV分片: 路径模式，由各 Agent 读取执行端本地 CSV，请确保不同 Agent 路径数据不重复或由 Agent 端分片配置隔离"])
      ]);

      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i];
        let data: RemoteStartResponse;
        try {
          data = await proxyAgent(target.baseUrl, "/api/mixed/start", "POST", createMixedJourneyPayload(allocations[i] || 1, csvShards[i], target.baseUrl, agentPlans[i])) as RemoteStartResponse;
        } catch (error) {
          const messageText = (error as Error).message || "";
          if (messageText.includes("HTTP 404") || messageText.includes("404 page not found")) {
            throw new Error(`${target.label} Agent 不支持真实业务场景接口 /api/mixed/start。当前运行包没有 mixed_journey/real_business 能力，请在压测环境更新 Agent 到 ${EXPECTED_AGENT_VERSION} 后重试。原始错误: ${messageText}`);
          }
          throw error;
        }
        if (!data.job_id) throw new Error(`${target.label} 混合场景启动失败：执行端未返回任务ID`);
        mixedJobs.push({
          agentId: target.id,
          label: target.label,
          baseUrl: target.baseUrl,
          jobId: data.job_id,
          status: data.status || "running",
          command: data.command,
          concurrency: allocations[i] || 1,
          durationSec: realBusinessPlannedDurationSec
        });
      }
      executionJobsRef.current = mixedJobs;
      setExecutionJobs(mixedJobs);
      setRemoteJobId(mixedJobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
      setCompositePhase("running");
      appendCompositeLog([
        `mixed job: ${mixedJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`,
        `本轮计划: ${realBusinessPlanSummary.modelText} / ${realBusinessPlanSummary.scenarioText} / ${formatDurationSec(realBusinessPlanSummary.durationSec)}`,
        `Agent分片: ${mixedJobs.map((job) => `${job.label}=${job.concurrency}`).join(", ")}`,
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`
      ]);

      let currentJobs = mixedJobs;
      const hardDeadlineMs = Date.now() + Math.max(1, realBusinessPlannedDurationSec + Math.max(30, model.run.remotePullSec * 3)) * 1000;
      let autoStoppedByDeadline = false;
      while (compositeRunningRef.current && !currentJobs.every((job) => isTerminalJobStatus(job.status))) {
        if (Date.now() > hardDeadlineMs) {
          autoStoppedByDeadline = true;
          appendCompositeLog([`[WARN] 真实业务场景压测超过计划时长 ${formatDurationSec(realBusinessPlannedDurationSec)}，开始自动停止未结束 Agent 并拉取部分结果。`]);
          await Promise.allSettled(currentJobs.filter((job) => job.jobId && !isTerminalJobStatus(job.status)).map((job) => proxyAgent(job.baseUrl, `/api/mixed/${job.jobId}/stop`, "POST")));
          await sleep(Math.max(1, model.run.remotePullSec) * 1000);
          const stoppedJobs: ExecutionJob[] = [];
          for (const job of currentJobs) {
            if (!job.jobId) {
              stoppedJobs.push(job);
              continue;
            }
            try {
              const data = await proxyAgent(job.baseUrl, `/api/mixed/${job.jobId}/status?log_tail=${mixedLogDetailMode ? 240 : 80}`) as RemoteStatusResponse;
              stoppedJobs.push({
                ...job,
                status: data.status || "stopped",
                command: data.command || job.command,
                error: mixedJobErrorDetail({ ...job, status: data.status || "stopped", error: data.error || "超过计划时长自动停止", summary: data.summary || job.summary }),
                outputDir: data.output_dir || job.outputDir,
                summary: data.summary || job.summary
              });
            } catch (error) {
              stoppedJobs.push({ ...job, status: "stopped", error: `超过计划时长自动停止，状态拉取失败: ${(error as Error).message}` });
            }
          }
          currentJobs = stoppedJobs;
          executionJobsRef.current = currentJobs;
          setExecutionJobs(currentJobs);
          break;
        }
        await sleep(Math.max(1, model.run.remotePullSec) * 1000);
        const nextJobs: ExecutionJob[] = [];
        for (const job of currentJobs) {
          if (isTerminalJobStatus(job.status)) {
            nextJobs.push(job);
            continue;
          }
          const mixedLogTail = mixedLogDetailMode ? 240 : 40;
          const data = await proxyAgent(job.baseUrl, `/api/mixed/${job.jobId}/status?log_tail=${mixedLogTail}`) as RemoteStatusResponse;
          nextJobs.push({
            ...job,
            status: data.status || job.status,
            command: data.command || job.command,
            error: mixedJobErrorDetail({ ...job, status: data.status || job.status, error: data.error || "", summary: data.summary || job.summary }),
            outputDir: data.output_dir || job.outputDir,
            summary: data.summary || job.summary
          });
          if (data.logs) {
            appendCompositeLog([`[${job.label}] ${data.status || job.status}`, ...String(data.logs).split(/\r?\n/).slice(-8)]);
          }
        }
        currentJobs = nextJobs;
        executionJobsRef.current = nextJobs;
        setExecutionJobs(nextJobs);
      }
      if (!compositeRunningRef.current) throw new Error("真实业务场景压测已停止");
      const failedMixedJobs = currentJobs.filter((job) => job.status !== "done");
      if (failedMixedJobs.length && !failedMixedJobs.some((job) => job.summary)) {
        throw new Error(`真实业务场景压测未全部成功: ${currentJobs.map((job) => `${job.label}=${job.status}${job.error ? `(${job.error})` : ""}`).join(", ")}`);
      }
      currentJobs = await attachJourneyDebugFiles(currentJobs);
      executionJobsRef.current = currentJobs;
      setExecutionJobs(currentJobs);
      applyMixedScenarioResults(currentJobs);
      if (autoStoppedByDeadline) {
        setCompositePhase("failed");
        appendCompositeLog([`[ERR] 真实业务场景压测超过计划时长 ${formatDurationSec(realBusinessPlannedDurationSec)} 后仍未结束，已自动停止 Agent 任务并保留可拉取的部分结果。`]);
        message.warning("真实业务场景压测超时自动停止，已保留部分结果用于定位");
        setView("result");
        setResultSubView("scenario");
        return;
      }
      if (failedMixedJobs.length) {
        setCompositePhase("failed");
        appendCompositeLog([`真实业务场景压测完成但未通过 ${new Date().toLocaleString()}`, ...failedMixedJobs.map((job) => `${job.label}: ${mixedJobErrorDetail(job)}`)]);
        message.warning("真实业务场景压测完成，但存在失败或阈值未通过，请查看结果页结论");
      } else {
        setCompositePhase("done");
        appendCompositeLog([`真实业务场景压测完成 ${new Date().toLocaleString()}`]);
        message.success("真实业务场景压测执行完成");
      }
      setView("result");
      setResultSubView("scenario");
    } catch (error) {
      setCompositePhase(compositeRunningRef.current ? "failed" : "stopped");
      appendCompositeLog([`[ERR] ${(error as Error).message}`]);
      message.error((error as Error).message);
    } finally {
      compositeRunningRef.current = false;
      setCompositeRunning(false);
    }
  };

  const stopCompositeScenario = async () => {
    if (!compositeRunningRef.current && !compositeRunning) return;
    compositeRunningRef.current = false;
    setCompositePhase("stopping");
    appendCompositeLog([`触发停止: ${new Date().toLocaleString()}`]);
    await Promise.allSettled([
      ...executionJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, `/api/mixed/${job.jobId}/stop`, "POST"))
    ]);
    setCompositePhase("stopped");
    message.warning("已向真实业务场景压测任务发送停止请求");
  };

  const attachJourneyDebugFiles = async (jobs: ExecutionJob[]): Promise<ExecutionJob[]> => {
    const settled = await Promise.allSettled(jobs.map(async (job) => {
      if (!job.jobId) return job;
      try {
        const file = await proxyAgent(job.baseUrl, `/api/mixed/${job.jobId}/file?name=journey_debug.json`) as RemoteJobFileResponse;
        const parsed = JSON.parse(file.content || "{}");
        return { ...job, journeyDebug: parsed };
      } catch {
        return job;
      }
    }));
    return settled.map((item, index) => item.status === "fulfilled" ? item.value : jobs[index]);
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
    host: activeEnvironment.controllerHost || model.run.host,
    port: activeEnvironment.controllerPort || model.run.port,
    durationSec: resultSource === "mixed" ? realBusinessPlannedDurationSec : model.run.durationSec,
    concurrency: resultSource === "mixed" ? model.realBusiness.totalConcurrency : model.run.concurrency,
    scenarioNames: resultSource === "mixed" ? realBusinessSelectedScenarios.map((scenario) => scenario.name) : runRows.filter((scenario) => runEnabled[scenario.id]).map((scenario) => scenario.name),
    agents: executionJobs.map((job) => `${job.label}:${job.baseUrl}`),
    environment: model.environment,
    composite: model.composite,
    wireguardClientSim: model.wireguardClientSim,
    realBusinessPlan: {
      model: realBusinessPlanSummary,
      scenarios: realBusinessScenarioPlanRows,
      stages: realBusinessStagePlanRows,
      agents: realBusinessAgentPlanRows
    },
    realBusinessAttribution: {
      primary: mixedPrimaryBottleneck,
      rows: mixedFailureAttributionRows,
      evidence: mixedFailureEvidenceRows
    },
    metricMappings: realBusinessMetricRows,
    realBusinessCapacity: realBusinessCapacityConclusionRows,
    realBusinessAcceptance: realBusinessAcceptanceConclusion,
    realBusinessAgents: realBusinessAgentResultRows,
    realBusinessReadyDiagnostics,
    realBusinessScenarioMetrics: realBusinessScenarioMetricRows,
    readiness: (resultSource === "mixed" ? realBusinessReadinessRows : executionReadinessRows).map(({ level, domain, item, detail, action }) => ({ level, domain, item, detail, action })),
    metricScope: "控制层结果反映 SDP 控制面接口容量；业务层结果反映授权应用访问链路端到端容量；网络链路结果反映 WireGuard 通道吞吐、丢包和稳定性。混合场景专项用于组合解释真实客户端在线访问能力。",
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

  const buildWireGuardClientsReportData = (): WireGuardClientsReportData => ({
    jobs: wireGuardClientsJobs,
    clients: wireGuardClientHealthRows
  });

  const buildControlTrendReportData = (): ControlTrendReportPoint[] => controlTrendPoints;

  const hasExportableData = () => layeredRows.length > 0 || tunnelSummaries.length > 0 || Boolean(businessSummaryRaw) || wireGuardClientsJobs.length > 0;

  const exportCsvReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    downloadText(`report-${Date.now()}.csv`, buildCsvReport(layeredRows, failureDetails, tunnelDisplayRows, buildCurrentReportMeta(), buildBusinessReportData(), buildWireGuardClientsReportData(), buildControlTrendReportData()), "text/csv;charset=utf-8");
  };

  const exportJsonReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    downloadText(`report-${Date.now()}.json`, buildJsonReport(layeredRows, failureDetails, buildCurrentReportMeta(), tunnelDisplayRows, buildBusinessReportData(), buildWireGuardClientsReportData(), buildControlTrendReportData()), "application/json;charset=utf-8");
  };

  const exportMarkdownReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    downloadText(`report-${Date.now()}.md`, buildMarkdownReport(layeredRows, failureDetails, buildCurrentReportMeta(), tunnelDisplayRows, buildBusinessReportData(), buildWireGuardClientsReportData(), buildControlTrendReportData()), "text/markdown;charset=utf-8");
  };

  const copyMarkdownReport = async () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可复制");
      return;
    }
    await navigator.clipboard.writeText(buildMarkdownReport(layeredRows, failureDetails, buildCurrentReportMeta(), tunnelDisplayRows, buildBusinessReportData(), buildWireGuardClientsReportData(), buildControlTrendReportData()));
    message.success("Markdown 报告底稿已复制");
  };

  const buildCurrentHtmlReport = () => (
    buildHtmlReport(layeredRows, failureDetails, buildCurrentReportMeta(), tunnelDisplayRows, buildBusinessReportData(), buildWireGuardClientsReportData(), buildControlTrendReportData())
  );

  const previewHtmlReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可预览");
      return;
    }
    setReportPreviewHtml(buildCurrentHtmlReport());
  };

  const exportHtmlReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    downloadText(`report-${Date.now()}.html`, buildCurrentHtmlReport(), "text/html;charset=utf-8");
  };

  const printHtmlReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可打印");
      return;
    }
    const reportHtml = buildCurrentHtmlReport();
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      setReportPreviewHtml(reportHtml);
      message.warning("未能打开打印窗口，已切换到 HTML 预览；可在预览窗口中导出 HTML 后用浏览器打印为 PDF。");
      return;
    }
    printWindow.document.open();
    printWindow.document.write(reportHtml);
    printWindow.document.close();
    printWindow.setTimeout(() => {
      printWindow.focus();
      printWindow.print();
    }, 500);
  };

  const restoreHistoryRecord = (record: RunHistoryRecord) => {
    setRows(record.rows || []);
    setSummaryRaw(record.summary || null);
    setExecutionJobs(record.jobs || []);
    executionJobsRef.current = record.jobs || [];
    setExecutedControlScenarioIds(record.scenarioIds || []);
    setBusinessJobs(record.businessJobs || []);
    businessJobsRef.current = record.businessJobs || [];
    setBusinessSummaryRaw(record.businessSummary || null);
    setBusinessTrendPoints(record.businessTrend || []);
    businessTrendPointsRef.current = record.businessTrend || [];
    setBusinessJobId((record.businessJobs || []).map((job) => `${job.label}:${job.jobId}`).join(" | "));
    setWireGuardClientsJobs(record.wireGuardClientsJobs || []);
    wireGuardClientsJobsRef.current = record.wireGuardClientsJobs || [];
    setWireGuardClientsPhase(phaseFromJobs((record.wireGuardClientsJobs || []) as any));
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
    if ((record.jobs || []).some((job) => job.jobId && job.baseUrl)) {
      hydrateControlTrendFromTimeline(record.jobs || [], record.id).catch(() => undefined);
    }
    if ((record.wireGuardClientsJobs || []).length && !record.rows?.length && !record.businessSummary && !(record.tunnelSamples || []).length && !(record.tunnelSummaries || []).length) {
      setView("run");
      setRunDomain("wireguard");
    } else {
      setView("result");
    }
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
    setHistoryCompareIds((prev) => prev.filter((item) => item !== id));
    if (historyBaselineId === id) {
      localStorage.removeItem(HISTORY_BASELINE_KEY);
      setHistoryBaselineId("");
    }
    if (activeHistoryIdRef.current === id) {
      activeHistoryIdRef.current = "";
      setActiveHistoryId("");
    }
  };

  const setHistoryBaseline = (record: RunHistoryRecord) => {
    localStorage.setItem(HISTORY_BASELINE_KEY, record.id);
    setHistoryBaselineId(record.id);
    setHistoryCompareIds((prev) => prev.includes(record.id) ? prev : [record.id, ...prev]);
    message.success("已设置为历史对比基线");
  };

  const clearHistoryBaseline = () => {
    localStorage.removeItem(HISTORY_BASELINE_KEY);
    setHistoryBaselineId("");
    message.info("已清除历史对比基线");
  };

  const runRows = runOrder.map((id) => model.scenarios.find((s) => s.id === id)).filter((x): x is ScenarioModel => Boolean(x));
  const controlSelectedScenarioIds = runOrder.filter((id) => runEnabled[id]);
  const renderStageScenarioPicker = (
    stage: UnifiedLoadStage,
    options: Array<{ label: string; value: string }>,
    fallbackIds: string[],
    onChange: (assignments: ScenarioAssignment[]) => void
  ) => {
    const assignments = stageScenarioAssignments(stage, fallbackIds);
    return (
      <Space direction="vertical" size={6} style={{ width: "100%" }}>
        <Checkbox.Group
          value={assignments.map((item) => item.scenarioId)}
          options={options}
          onChange={(values) => onChange(equalScenarioAssignments(values as string[]))}
        />
        {assignments.length > 1 ? (
          <Space wrap size={6}>
            {assignments.map((assignment) => (
              <Space key={assignment.scenarioId} size={4}>
                <Text type="secondary">{options.find((option) => option.value === assignment.scenarioId)?.label || assignment.scenarioId}</Text>
                <InputNumber addonBefore="权重" addonAfter="%" min={0} max={100} value={assignment.weight} onChange={(value) => onChange(assignments.map((item) => item.scenarioId === assignment.scenarioId ? { ...item, weight: Math.max(0, Number(value) || 0) } : item))} />
              </Space>
            ))}
          </Space>
        ) : null}
      </Space>
    );
  };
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
  const historyOverview = useMemo(() => {
    const total = history.length;
    const done = history.filter((record) => record.status === "done").length;
    const failed = history.filter((record) => record.status === "failed").length;
    const running = history.filter((record) => record.status === "running").length;
    const remote = history.filter((record) => record.mode === "remote").length;
    const latest = history[0];
    const successRate = total ? (done / total) * 100 : 0;
    return {
      total,
      done,
      failed,
      running,
      remote,
      successRate,
      latestAt: latest?.startedAt || "",
      latestName: latest?.name || latest?.id || "-"
    };
  }, [history]);
  const historyBaselineRecord = useMemo(() => (
    history.find((record) => record.id === historyBaselineId) || null
  ), [history, historyBaselineId]);
  const historyBaselineRow = useMemo(() => (
    historyBaselineRecord ? buildHistoryCompareRow(historyBaselineRecord) : undefined
  ), [historyBaselineRecord]);
  const historyCompareRecords = useMemo(() => {
    const selected = new Set(historyCompareIds);
    const rows = history.filter((record) => selected.has(record.id));
    if (historyBaselineRecord && !selected.has(historyBaselineRecord.id)) {
      return [historyBaselineRecord, ...rows];
    }
    return rows;
  }, [history, historyBaselineRecord, historyCompareIds]);
  const historyCompareRows = useMemo(() => (
    historyCompareRecords.map(buildHistoryCompareRow)
  ), [historyCompareRecords]);
  const historyCompareSuggestions = useMemo(() => {
    if (historyCompareRows.length < 2) return ["勾选至少 2 条历史任务后，可以横向对比控制层、业务层、客户端专项和网络链路专项关键指标。"];
    const bestControl = historyCompareRows.reduce((best, row) => row.controlTps > best.controlTps ? row : best, historyCompareRows[0]);
    const bestBusiness = historyCompareRows.reduce((best, row) => row.businessRps > best.businessRps ? row : best, historyCompareRows[0]);
    const bestTunnel = historyCompareRows.reduce((best, row) => row.tunnelMaxRxMbps > best.tunnelMaxRxMbps ? row : best, historyCompareRows[0]);
    const out = [
      historyBaselineRow ? `当前基线: ${historyBaselineRow.name}。表格括号内为相对基线差值，正数代表高于基线。` : "未设置基线时，只展示横向排名；建议把最近一次稳定任务设为基线。",
      `控制层最高 TPS: ${bestControl.name}，${fixedNumber(bestControl.controlTps)} TPS，P95 ${fixedNumber(bestControl.controlP95)}ms。`,
      `业务层最高 RPS: ${bestBusiness.name}，${fixedNumber(bestBusiness.businessRps)} RPS，成功率 ${fixedNumber(bestBusiness.businessSuccessRate)}%。`,
      `隧道最高接收吞吐: ${bestTunnel.name}，${fixedNumber(bestTunnel.tunnelMaxRxMbps)} Mbps。`
    ];
    if (historyCompareRows.some((row) => row.controlSamples <= 0)) out.push("选中任务中存在控制层结果缺失项，对比时请结合单任务报告确认执行范围。");
    if (historyCompareRows.some((row) => row.businessTotal <= 0)) out.push("选中任务中存在业务层结果缺失项，业务 RPS/吞吐对比可能不完整。");
    if (historyCompareRows.some((row) => row.wireGuardTotal > 0 && row.wireGuardReady < row.wireGuardTotal)) out.push("选中任务中存在 WireGuard 客户端未 Ready，建议查看对应任务健康验收明细。");
    return out;
  }, [historyBaselineRow, historyCompareRows]);
  const exportHistoryCompareCsv = () => {
    if (historyCompareRows.length < 2) {
      message.warning("请至少选择 2 条历史任务进行对比");
      return;
    }
    downloadText(`history-compare-${Date.now()}.csv`, buildHistoryCompareCsv(historyCompareRows, historyBaselineRow), "text/csv;charset=utf-8");
  };
  const exportHistoryCompareMarkdown = () => {
    if (historyCompareRows.length < 2) {
      message.warning("请至少选择 2 条历史任务进行对比");
      return;
    }
    downloadText(`history-compare-${Date.now()}.md`, buildHistoryCompareMarkdown(historyCompareRows, historyBaselineRow), "text/markdown;charset=utf-8");
  };
  const overallRow = useMemo(() => rows.find((row) => row.label === "overall") || rows[0], [rows]);
  const resultScenarioIds = executedControlScenarioIds.length ? executedControlScenarioIds : controlSelectedScenarioIds;
  const resultScenarioEnabled = useMemo(() => Object.fromEntries(runOrder.map((id) => [id, resultScenarioIds.includes(id)])), [resultScenarioIds, runOrder]);
  const layeredRows = useMemo(() => buildScenarioInterfaceResultTree(rows, model.scenarios, runOrder, resultScenarioEnabled), [rows, model.scenarios, resultScenarioEnabled, runOrder]);
  const controlStageRows = useMemo(() => (
    (Array.isArray(summaryRaw?.load_stages) ? summaryRaw.load_stages : []).map((stage: any, index: number) => ({
      key: String(stage.id || stage.name || index),
      name: String(stage.name || `阶段 ${index + 1}`),
      concurrency: Number(stage.concurrency || 0),
      durationSec: Number(stage.duration_sec || 0),
      samples: Number(stage.total_steps || 0),
      success: Number(stage.success || 0),
      fail: Number(stage.fail || 0),
      rps: Number(stage.rps || 0),
      avgMs: Number(stage.avg_ms || 0),
      p95: Number(stage.p95_ms || 0),
      p99: Number(stage.p99_ms || 0)
    }))
  ), [summaryRaw]);
  const controlTrendPoints = useMemo(() => {
    if (trendPoints.length) return trendPoints;
    const point = buildTrendPoint(rows);
    return point ? [point] : [];
  }, [trendPoints, rows]);
  const trendOverview = useMemo(() => {
    if (!controlTrendPoints.length) return null;
    const first = controlTrendPoints[0];
    const last = controlTrendPoints[controlTrendPoints.length - 1];
    const maxTps = Math.max(...controlTrendPoints.map((item) => Number(item.tps || 0)));
    const maxP95 = Math.max(...controlTrendPoints.map((item) => Number(item.p95 || 0)));
    const maxFail = Math.max(...controlTrendPoints.map((item) => Number(item.fail || 0)));
    return { first, last, maxTps, maxP95, maxFail, count: controlTrendPoints.length };
  }, [controlTrendPoints]);
  const trendDisplayRows = useMemo(() => {
    const reversed = [...controlTrendPoints].reverse();
    if (reversed.length <= 30) return reversed;
    return reversed.slice(0, 30);
  }, [controlTrendPoints]);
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
  const tunnelClientLogJobs = useMemo(() => (
    tunnelJobs.filter((job) => Boolean(job.iperf3ClientLog || job.iperf3ClientLogPath))
  ), [tunnelJobs]);
  const wireGuardClientHealthRows = useMemo(() => (
    wireGuardClientsJobs.flatMap((job) => {
      const healthClients = Array.isArray(job.summary?.health_clients) ? job.summary.health_clients : [];
      const plannedClients = Array.isArray(job.summary?.clients) ? job.summary.clients : [];
      const clients = healthClients.length ? healthClients : plannedClients;
      const fallbackByKey = new Map<string, any>();
      plannedClients.forEach((item: any, index: number) => {
        fallbackByKey.set(String(item.namespace || index + 1), item);
        fallbackByKey.set(String(item.index || index + 1), item);
      });
      return clients.map((item: any, index: number) => {
        const fallback = fallbackByKey.get(String(item.namespace || "")) || fallbackByKey.get(String(item.index || index + 1)) || {};
        const observedRoutes = Array.isArray(item.observed_routes) ? item.observed_routes : (Array.isArray(item.observedRoutes) ? item.observedRoutes : []);
        const allowedIps = item.allowed_ips ?? item.allowedIps ?? fallback.allowed_ips ?? fallback.allowedIps;
        return {
          key: `${job.jobId}-${item.namespace || fallback.namespace || index}`,
          agent: job.label,
          index: Number(item.index || fallback.index || index + 1),
          namespace: String(item.namespace || fallback.namespace || ""),
          interface: String(item.interface || fallback.interface || ""),
          username: item.username || fallback.username,
          address: item.address || fallback.address,
          endpoint: item.endpoint || fallback.endpoint,
          allowedIps,
          observedRoutes: observedRoutes.length ? observedRoutes : splitWireGuardAllowedIps(allowedIps),
          namespaceExists: Boolean(item.namespace_exists ?? item.namespaceExists),
          interfaceExists: Boolean(item.interface_exists ?? item.interfaceExists),
          addressConfigured: Boolean(item.address_configured ?? item.addressConfigured),
          routesConfigured: Number(item.routes_configured ?? item.routesConfigured ?? observedRoutes.length ?? 0),
          peerConfigured: Boolean(item.peer_configured ?? item.peerConfigured),
          latestHandshakeAgeSec: item.latest_handshake_age_sec ?? item.latestHandshakeAgeSec,
          transferRxBytes: item.transfer_rx_bytes ?? item.transferRxBytes,
          transferTxBytes: item.transfer_tx_bytes ?? item.transferTxBytes,
          ready: Boolean(item.ready),
          warnings: Array.isArray(item.warnings) ? item.warnings : [],
          error: item.error
        } as WireGuardClientHealthRow;
      });
    })
  ), [wireGuardClientsJobs]);
  const wireGuardClientReadyCount = useMemo(() => (
    wireGuardClientHealthRows.filter((row) => row.ready).length
  ), [wireGuardClientHealthRows]);
  const wireGuardClientAgentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    wireGuardClientHealthRows.forEach((row) => counts.set(row.agent, (counts.get(row.agent) || 0) + 1));
    return [...counts.entries()].map(([agent, count]) => `${agent}: ${count}`).join(" · ");
  }, [wireGuardClientHealthRows]);
  const reportCoverageRows = useMemo(() => {
    const controlSamples = layeredRows.find((row) => row.level === "overall")?.samples || 0;
    const businessTotal = Number(businessSummaryRaw?.total_requests || 0);
    const tunnelCount = tunnelDisplayRows.length;
    const wgTotal = wireGuardClientHealthRows.length;
    const wgReady = wireGuardClientReadyCount;
    const controlTrendCount = trendPoints.length;
    const rows = [
      {
        key: "meta",
        domain: "测试信息",
        status: "ready",
        content: "环境、执行模式、Agent、执行前检查、指标口径",
        evidence: "随报告生成"
      },
      {
        key: "control",
        domain: "控制层",
        status: controlSamples > 0 ? "ready" : "missing",
        content: "总体容量、场景/接口统计、失败排行、趋势",
        evidence: controlSamples > 0 ? `${controlSamples} 个控制层样本，${controlTrendCount} 个趋势点` : "暂无控制层结果"
      },
      {
        key: "business",
        domain: "业务层",
        status: businessTotal > 0 ? "ready" : "missing",
        content: "业务请求、吞吐、连接能力、失败样本、趋势",
        evidence: businessTotal > 0 ? `${businessTotal} 个业务请求` : "暂无业务层结果"
      },
      {
        key: "wireguard",
        domain: "客户端专项",
        status: wgTotal ? (wgReady === wgTotal ? "ready" : "warn") : "missing",
        content: "namespace 客户端健康验收、握手、RX/TX、告警",
        evidence: wgTotal ? `Ready ${wgReady}/${wgTotal}` : "暂无客户端池健康数据"
      },
      {
        key: "tunnel",
        domain: "网络链路专项",
        status: tunnelCount > 0 ? "ready" : "missing",
        content: "iperf3 吞吐、丢包、Jitter、Retransmits、原始日志",
        evidence: tunnelCount > 0 ? `${tunnelCount} 条网络链路采样` : "暂无网络链路采样"
      },
      {
        key: "raw",
        domain: "原始证据",
        status: summaryRaw || businessSummaryRaw || tunnelSummaries.length || wireGuardClientsJobs.length ? "ready" : "missing",
        content: "summary、业务 summary、隧道 summary、客户端池 job",
        evidence: summaryRaw || businessSummaryRaw || tunnelSummaries.length || wireGuardClientsJobs.length ? "已有原始数据" : "暂无原始数据"
      }
    ];
    return rows;
  }, [businessSummaryRaw, layeredRows, summaryRaw, trendPoints.length, tunnelDisplayRows.length, tunnelSummaries.length, wireGuardClientHealthRows.length, wireGuardClientReadyCount, wireGuardClientsJobs.length]);
  const reportPlanSuggestions = useMemo(() => {
    const missing = reportCoverageRows.filter((row) => row.status === "missing").map((row) => row.domain);
    const warn = reportCoverageRows.filter((row) => row.status === "warn").map((row) => row.domain);
    const out: string[] = [];
    if (!missing.length && !warn.length) out.push("报告证据链完整，可作为一次综合性能测试交付。");
    if (missing.includes("控制层")) out.push("缺少控制层结果时，报告无法说明控制面登录、策略和上下文生成能力。");
    if (missing.includes("业务层")) out.push("缺少业务层结果时，报告无法说明授权应用访问链路的端到端容量。");
    if (missing.includes("网络链路专项")) out.push("缺少网络链路采样时，报告无法单独证明 WireGuard 通道吞吐和丢包情况。");
    if (missing.includes("客户端专项")) out.push("缺少客户端专项健康验收时，报告无法证明多客户端 namespace 是否真实可用。");
    if (warn.includes("客户端专项")) out.push("客户端专项存在未 Ready 项，建议先处理健康验收告警后再交付报告。");
    if (missing.includes("原始证据")) out.push("缺少原始证据时，建议先恢复历史任务或完成一次实际执行再导出。");
    return out;
  }, [reportCoverageRows]);
  const reportReadyCount = useMemo(() => reportCoverageRows.filter((row) => row.status === "ready").length, [reportCoverageRows]);
  const reportOverview = useMemo(() => ({
    coverage: `${reportReadyCount}/${reportCoverageRows.length}`,
    controlSamples: layeredRows.find((row) => row.level === "overall")?.samples || 0,
    businessRequests: Number(businessSummaryRaw?.total_requests || 0),
    wireGuardReady: `${wireGuardClientReadyCount}/${wireGuardClientHealthRows.length}`,
    tunnelSamples: tunnelDisplayRows.length,
    rawEvidence: summaryRaw || businessSummaryRaw || tunnelSummaries.length || wireGuardClientsJobs.length ? "有" : "无"
  }), [businessSummaryRaw, layeredRows, reportCoverageRows.length, reportReadyCount, summaryRaw, tunnelDisplayRows.length, tunnelSummaries.length, wireGuardClientHealthRows.length, wireGuardClientReadyCount, wireGuardClientsJobs.length]);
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
  const tunnelTimingText = useMemo(() => jobsTimingText(tunnelJobs), [tunnelJobs]);
  const tunnelResultSuggestions = useMemo(() => {
    const finalRows = tunnelDisplayRows.filter((item) => item.final);
    const source = finalRows.length ? finalRows : tunnelDisplayRows;
    if (!source.length) return [];
    const maxLoss = Math.max(0, ...source.map((item) => Number(item.lossPercent || 0)));
    const maxJitter = Math.max(0, ...source.map((item) => Number(item.jitterMs || 0)));
    const retransmits = source.reduce((acc, item) => acc + Number(item.retransmits || 0), 0);
    const maxSent = Math.max(0, ...source.map((item) => Number(item.sentMbps || 0)));
    const maxReceived = Math.max(0, ...source.map((item) => Number(item.receivedMbps || 0)));
    const out: string[] = [];
    if (source.some((item) => item.error)) out.push("隧道采样存在执行错误，请先查看明细中的备注列和 Agent 运行日志。");
    if (source.some((item) => item.partial)) out.push("结果包含部分采样，建议等待终态或确认任务是否被提前停止。");
    if (maxLoss > 1) out.push(`UDP 最大丢包率 ${fixedNumber(maxLoss, 3)}%，建议检查 WireGuard 隧道、网关队列、MTU 和链路限速。`);
    if (maxJitter > 30) out.push(`UDP 最大 Jitter ${fixedNumber(maxJitter, 3)}ms，建议关注链路抖动和压测机 CPU 调度。`);
    if (retransmits > 0) out.push(`TCP retransmits 合计 ${retransmits}，建议检查拥塞、丢包、网卡队列和网关转发压力。`);
    if (maxSent > 0 && maxReceived > 0 && maxReceived < maxSent * 0.7) out.push("接收吞吐低于发送吞吐 70%，建议确认测试方向、反向模式、服务端带宽和中间链路限速。");
    if (maxSent === 0 && maxReceived === 0) out.push("隧道吞吐为 0，建议确认 iperf3 server 地址、端口、防火墙以及 WireGuard 路由是否可达。");
    if (!out.length) out.push("网络链路专项暂未发现明显异常，可继续提高并行流、调整 UDP bandwidth 或延长测试时长观察稳定性。");
    return out;
  }, [tunnelDisplayRows]);
  const tunnelAnomalyRows = useMemo(() => {
    const rows: Array<{ key: string; kind: string; name: string; value: number }> = [];
    tunnelDisplayRows.forEach((row, index) => {
      const label = row.agent || `${row.server}:${row.port}`;
      if (row.error) rows.push({ key: `error-${index}`, kind: "错误", name: `${label}: ${row.error}`, value: 1 });
      if (Number(row.lossPercent || 0) > 0) rows.push({ key: `loss-${index}`, kind: "丢包率", name: label, value: Number(row.lossPercent || 0) });
      if (Number(row.retransmits || 0) > 0) rows.push({ key: `retrans-${index}`, kind: "Retransmits", name: label, value: Number(row.retransmits || 0) });
      if (Number(row.jitterMs || 0) > 0) rows.push({ key: `jitter-${index}`, kind: "Jitter", name: label, value: Number(row.jitterMs || 0) });
    });
    return rows.sort((a, b) => b.value - a.value).slice(0, 10);
  }, [tunnelDisplayRows]);
  const executionReadinessRows = useMemo(() => {
    const rows: ReadinessRow[] = [];
    const add = (level: ReadinessRow["level"], domain: string, item: string, detail: string, action = "-") => {
      rows.push({ key: `${domain}-${item}-${rows.length}`, level, domain, item, detail, action });
    };
    const wantsControl = runDomain === "control" || runDomain === "composite";
    const wantsBusiness = runDomain === "business" || runDomain === "composite";
    const wantsTunnel = runDomain === "tunnel" || runDomain === "composite";
    const wantsWireGuard = runDomain === "wireguard" || runDomain === "composite";
    if (!activeEnvironment.controllerHost.trim() || !activeEnvironment.controllerPort) {
      add("block", "测试环境", "控制层地址", "当前测试环境缺少控制层地址或端口。", "到测试环境页补齐控制层地址。");
    } else {
      add("ok", "测试环境", "控制层地址", environmentController);
    }
    if (model.run.remoteEnabled) {
      if (!selectedAgents.length) {
        add("block", "Agent", "远程执行节点", "远程模式已开启，但没有选择 Agent。", "在压测环境中选择在线 Agent。");
      } else if (selectedWeightTotal !== 100 || selectedAgents.some((agent) => clampPercent(agentWeights[agent.id] || 0) <= 0)) {
        add("block", "Agent", "分压比例", `当前分压合计 ${selectedWeightTotal}%，且每个选中 Agent 必须大于 0。`, "调整 Agent 分压比例为合计 100%。");
      } else {
        add("ok", "Agent", "分压比例", `已选择 ${selectedAgents.length} 个 Agent，分压合计 100%。`);
      }
      const offline = selectedAgents.filter((agent) => agent.status !== "online");
      if (offline.length) add("warn", "Agent", "在线状态", `存在非在线 Agent: ${offline.map((agent) => agentDisplayName(agent)).join(", ")}`, "执行前刷新 Agent 状态。");
    } else {
      add("ok", "Agent", "执行模式", "本次使用本地托管 Agent。");
    }
    if (wantsControl) {
      const selectedControl = runOrder.filter((id) => runEnabled[id]);
      const stagedControl = controlLoadPlan.model === "staircase"
        ? uniqueStrings(controlLoadPlan.stages.flatMap((stage) => stageScenarioAssignments(stage, selectedControl).map((item) => item.scenarioId)))
        : [];
      const effectiveControl = selectedControl.length ? selectedControl : stagedControl;
      if (!effectiveControl.length) add("block", "控制层", "执行场景", "未勾选任何控制层场景。", "在控制层专项测试中至少勾选一个场景。");
      else add("ok", "控制层", "执行场景", `已选择 ${effectiveControl.length} 个控制层场景。`);
      if (!getEffectiveCsvInput().content && !getEffectiveCsvInput().path.trim()) {
        add("block", "控制层", "CSV 数据", "未上传 CSV，且测试环境没有 CSV 路径。", "在测试环境上传 CSV 或填写执行端可读取路径。");
      } else if (csvInspection.mode !== "path" && csvInspection.missing.length) {
        add("block", "控制层", "CSV 字段", `CSV 缺少字段: ${csvInspection.missing.join(", ")}`, "重新上传包含必需字段的 CSV。");
      } else if (csvInspection.mode === "path") {
        add("warn", "控制层", "CSV 字段", csvInspection.previewError ? `当前使用执行端路径，页面读取本机预览失败: ${csvInspection.previewError}` : "当前使用执行端路径，页面无法预检查远端文件表头。", "确认 Agent 机器可读取该路径文件。");
      } else {
        add("ok", "控制层", "CSV 字段", csvInspection.mode === "preview" ? `已读取本机 CSV 表头预览，估算 ${csvInspection.rowCount} 行数据。` : `已加载 CSV，${csvInspection.rowCount} 行数据。`);
      }
    }
    if (wantsBusiness) {
      if (!model.business.enabled) add("warn", "业务层", "业务开关", "业务层访问测试当前未开启。", "需要业务流量时打开业务层开关。");
      if (!model.business.interfaces.length || !model.business.scenarios.length) {
        add("block", "业务层", "接口与场景", "业务接口库或业务场景为空。", "先配置业务接口和业务场景。");
      } else if (!selectedBusinessScenarios.length) {
        add("block", "业务层", "执行场景", "暂无可执行的业务场景。", "在业务场景编排中创建场景并选择接口。");
      } else {
        add("ok", "业务层", "执行场景", `已选择 ${selectedBusinessScenarios.length} 个业务场景。`);
      }
      if (!model.business.contextContent && !model.business.contextPath.trim()) {
        add("warn", "业务层", "用户上下文", "未上传上下文，也没有填写 user_contexts.jsonl 路径。", "先跑控制层生成上下文，或上传/填写上下文路径。");
      } else {
        add("ok", "业务层", "用户上下文", model.business.contextContent ? "已加载上下文内容。" : `使用路径: ${displayPath(model.business.contextPath)}`);
      }
      if (!activeEnvironment.businessBaseUrl.trim()) add("warn", "业务层", "业务 Base URL", "测试环境未填写业务 Base URL。", "如业务接口使用相对地址，请补齐业务 Base URL。");
    }
    if (wantsWireGuard) {
      if (!model.wireguardClientSim.enabled) add("warn", "WireGuard", "客户端池开关", "WireGuard namespace 客户端池当前未开启。", "需要创建多客户端时打开开关。");
      if (model.wireguardClientSim.enabled && !model.run.remoteEnabled) {
        add("warn", "WireGuard", "执行节点", "namespace 客户端池通常需要 Linux Agent root 网络能力，本地 Windows 执行不可验证。", "切换远程模式并选择 Linux Agent。");
      }
      if (model.wireguardClientSim.enabled && model.run.remoteEnabled && !selectedAgents.some((agent) => agent.namespace_mode)) {
        add("block", "WireGuard", "namespace 能力", "已选 Agent 未报告 namespace 能力。", "在 Agent 管理刷新能力，或更新 Linux Agent。");
      }
      if (model.wireguardClientSim.clientCount <= 0) add("block", "WireGuard", "客户端数量", "客户端数量必须大于 0。", "填写要创建的客户端数量。");
    }
    if (wantsTunnel) {
      if (!model.tunnel.enabled) add("warn", "隧道", "隧道开关", "网络链路专项当前未开启。", "需要 iperf3 指标时打开隧道开关。");
      if (model.tunnel.enabled && !model.tunnel.autoServerEnabled && !model.tunnel.server.trim()) {
        add("block", "隧道", "Server 地址", "未启用自动 Server，且未填写 iperf3 server。", "填写 Server 地址或启用自动启动 Server。");
      }
      if (model.tunnel.enabled && model.tunnel.port <= 0) add("block", "隧道", "端口", "iperf3 端口必须大于 0。", "填写可用端口。");
      if (model.tunnel.enabled && model.tunnel.protocol === "udp" && !model.tunnel.bandwidth.trim()) {
        add("warn", "隧道", "UDP 带宽", "UDP 模式未填写 bandwidth，将使用执行器默认值。", "建议填写如 100M、1G。");
      }
    }
    return rows;
  }, [
    activeEnvironment.businessBaseUrl,
    activeEnvironment.controllerHost,
    activeEnvironment.controllerPort,
    activeEnvironment.csvPath,
    csvInspection,
    csvContent,
    csvName,
    environmentController,
    model.business,
    model.run.csvPath,
    model.run.remoteEnabled,
    model.tunnel,
    model.wireguardClientSim,
    runDomain,
    runEnabled,
    runOrder,
    selectedAgents,
    selectedBusinessScenarios,
    selectedWeightTotal,
    agentWeights
  ]);
  const realBusinessReadinessRows = useMemo(() => {
    const rows: ReadinessRow[] = [];
    const add = (level: ReadinessRow["level"], domain: string, item: string, detail: string, action = "-") => {
      rows.push({ key: `real-${domain}-${item}-${rows.length}`, level, domain, item, detail, action });
    };
    if (!activeEnvironment.controllerHost.trim() || !activeEnvironment.controllerPort) {
      add("block", "测试环境", "控制层地址", "当前测试环境缺少控制层地址或端口。", "到测试环境页补齐控制层地址。");
    } else {
      add("ok", "测试环境", "控制层地址", environmentController);
    }
    const effectiveCsv = getEffectiveCsvInput(activeEnvironment.csvPath.trim() || model.run.csvPath.trim());
    if (!effectiveCsv.content.trim() && !effectiveCsv.path.trim()) {
      add("block", "测试环境", "CSV 数据", "真实业务场景需要 CSV 用户数据。", "在测试环境上传 CSV 或填写执行端可读取路径。");
    } else if (csvInspection.mode !== "path" && csvInspection.missing.length) {
      add("block", "测试环境", "CSV 字段", `CSV 缺少字段: ${csvInspection.missing.join(", ")}`, "重新上传包含必需字段的 CSV。");
    } else {
      add("ok", "测试环境", "CSV 数据", effectiveCsv.content.trim() ? `已加载 CSV，${csvInspection.rowCount} 行数据。` : csvInspection.mode === "preview" ? `使用路径: ${displayPath(effectiveCsv.path)}，已读取本机表头预览。` : `使用路径: ${displayPath(effectiveCsv.path)}`);
    }
    if (model.run.remoteEnabled) {
      if (!selectedAgents.length) {
        add("block", "Agent", "远程执行节点", "远程模式已开启，但没有选择 Agent。", "在压测环境中选择在线 Agent。");
      } else if (selectedWeightTotal !== 100 || selectedAgents.some((agent) => clampPercent(agentWeights[agent.id] || 0) <= 0)) {
        add("block", "Agent", "分压比例", `当前分压合计 ${selectedWeightTotal}%，且每个选中 Agent 必须大于 0。`, "调整 Agent 分压比例为合计 100%。");
      } else {
        add("ok", "Agent", "分压比例", `已选择 ${selectedAgents.length} 个 Agent，分压合计 100%。`);
      }
      const offline = selectedAgents.filter((agent) => agent.status !== "online");
      if (offline.length) add("warn", "Agent", "在线状态", `存在非在线 Agent: ${offline.map((agent) => agentDisplayName(agent)).join(", ")}`, "执行前刷新 Agent 状态。");
      const unsupported = selectedAgents.filter((agent) => agent.version !== EXPECTED_AGENT_VERSION || agent.mixed_journey === false || agent.real_business === false);
      if (unsupported.length) {
        add("block", "Agent", "版本能力", `真实业务场景需要 Agent ${EXPECTED_AGENT_VERSION} 且支持 mixed_journey/real_business，当前不匹配: ${unsupported.map((agent) => `${agentDisplayName(agent)}=版本${agent.version || "未知"}, mixed_journey=${agent.mixed_journey === undefined ? "未透传" : agent.mixed_journey ? "是" : "否"}, real_business=${agent.real_business === undefined ? "未透传" : agent.real_business ? "是" : "否"}`).join(", ")}`, "在压测环境点击更新，或复制安装/更新命令重新安装 Agent。");
      } else {
        add("ok", "Agent", "版本能力", `已满足真实业务场景能力版本 ${EXPECTED_AGENT_VERSION}；若旧 manager 未透传能力字段，启动前会直连 /health 再确认。`);
      }
      const busy = selectedAgents.filter((agent) => Number(agent.jobs_running || 0) > 0);
      if (busy.length) add("warn", "Agent", "运行中任务", `存在运行中任务: ${busy.map((agent) => `${agentDisplayName(agent)}=${agent.jobs_running}`).join("，")}`, "建议等待任务结束或清理后再启动真实业务压测。");
      const toolBroken = selectedAgents.filter((agent) => agent.ip_cmd_error || agent.wg_cmd_error || !agent.ip_cmd_path || !agent.wg_cmd_path);
      if (toolBroken.length) add("block", "Agent", "ip/wg 能力", `存在 ip/wg 能力异常 Agent: ${toolBroken.map((agent) => `${agentDisplayName(agent)}`).join("，")}`, "更新 Agent 安装脚本，或在 Linux 节点安装 iproute/wireguard-tools。");
      const overloadRisk = realBusinessAgentPlanRows.filter((row: any) => Number(row.cpu || 0) > 0 && Number(row.concurrency || 0) > Number(row.cpu || 0) * 200);
      if (overloadRisk.length) add("warn", "Agent", "单节点并发风险", `部分 Agent 单节点计划并发超过 CPU*200: ${overloadRisk.map((row: any) => `${row.agent}=${row.concurrency}/${row.cpu}核`).join("，")}`, "建议增加 Agent 或降低单节点分片，避免压测端先成为瓶颈。");
    } else {
      add("ok", "Agent", "执行模式", "本次使用本地托管 Agent。");
    }
    if (!enabledRealBusinessScenarios.length) {
      add("block", "真实业务场景", "业务场景", "至少启用一个真实业务场景。", "在真实业务场景中新增或启用场景。");
    } else {
      add("ok", "真实业务场景", "业务场景", `已启用 ${enabledRealBusinessScenarios.length} 个真实业务场景。`);
    }
    realBusinessLoadIssues.forEach((issue) => add("block", "真实业务场景", "压测模型", issue, "调整真实业务场景的压测模型配置。"));
    realBusinessDependencyIssues.slice(0, 8).forEach((issue) => add(
      "block",
      "真实业务场景",
      "变量依赖",
      `${issue.scenarioName} 第${issue.index}步 ${issue.stepName} 缺少上游变量: ${issue.missing.join(", ")}`,
      "调整动作顺序，或在变量流中补齐上游输出。"
    ));
    if (realBusinessDependencyIssues.length > 8) {
      add("block", "真实业务场景", "变量依赖", `还有 ${realBusinessDependencyIssues.length - 8} 个变量依赖问题未展示。`, "打开真实业务场景页逐项处理。")
    }
    const enabledSteps = enabledRealBusinessScenarios.flatMap((scenario) => scenario.steps.filter((step) => step.enabled));
    const needsNamespace = enabledSteps.some((step) => step.type === "client" || step.action === "create_client" || step.action === "wait_ready" || step.action === "business_access");
    const needsBusinessLoader = enabledSteps.some((step) => step.action === "business_access");
    if (needsNamespace && model.run.remoteEnabled && !selectedAgents.some((agent) => agent.namespace_mode)) {
      add("block", "WireGuard", "namespace 能力", "真实业务场景包含客户端/业务访问动作，但已选 Agent 未报告 namespace 能力。", "在压测环境刷新能力，或更新 Linux Agent。");
    }
    if (needsBusinessLoader && model.run.remoteEnabled) {
      const missingBusinessLoader = selectedAgents.filter((agent) => agent.business_loader === false);
      if (missingBusinessLoader.length) {
        add("block", "Agent", "business-loader", `真实业务场景包含业务访问，但以下 Agent 未报告 business-loader: ${missingBusinessLoader.map((agent) => agentDisplayName(agent)).join("，")}`, "重新安装或更新 Agent，确认 business-loader 已随包部署。");
      }
    }
    if (csvInspection.mode === "content" && csvInspection.rowCount > 0 && csvInspection.rowCount < realBusinessPeakConcurrency) {
      add("block", "测试环境", "CSV 行数", `当前 CSV 只有 ${csvInspection.rowCount} 行，峰值并发需要 ${realBusinessPeakConcurrency} 个用户。`, "补充 CSV 用户数据，或降低真实业务峰值并发。");
    }
    if (model.run.remoteEnabled && csvInspection.mode === "content" && csvInspection.rowCount > 0) {
      const insufficientShards = realBusinessAgentPlanRows.filter((row: any) => Number(row.concurrency || 0) > csvInspection.rowCount);
      if (insufficientShards.length && selectedAgents.length === 1) {
        add("block", "测试环境", "CSV 分片", `单 Agent 计划并发 ${insufficientShards[0].concurrency}，CSV 行数 ${csvInspection.rowCount}。`, "补充 CSV 或降低该 Agent 分片并发。");
      } else if (selectedAgents.length > 1) {
        add("ok", "测试环境", "CSV 分片", `GUI 启动时会按 Agent 权重分片 CSV，当前峰值并发 ${realBusinessPeakConcurrency}。`);
      }
    }
    if (mixedLogDetailMode && realBusinessPeakConcurrency >= 1000) {
      add("warn", "日志", "详细日志模式", `当前峰值并发 ${realBusinessPeakConcurrency} 且开启详细日志，可能增加 GUI 和 Agent 回传压力。`, "正式压测建议切换为简洁日志，仅排障时开启详细日志。");
    } else {
      add("ok", "日志", "日志模式", mixedLogDetailMode ? "详细日志，仅建议排障使用。" : "简洁日志，适合正式压测。");
    }
    const missingControl = enabledSteps.filter((step) => step.type === "control" && !step.assetRef?.id && !step.config.controlScenarioId && !step.config.controlInterfaceId);
    if (missingControl.length) add("block", "真实业务场景", "控制动作资产", "存在控制动作未选择接口或场景。", "在业务场景动作表中补齐引用资产。");
    const missingBusiness = enabledSteps.filter((step) => step.type === "business" && !(step.config.businessScenarioIds || []).length && !(step.config.businessInterfaceIds || []).length);
    if (missingBusiness.length) add("block", "真实业务场景", "业务访问资产", "存在业务访问动作未选择业务接口或业务场景。", "在业务场景动作表中补齐引用资产。");
    return rows;
  }, [
    activeEnvironment.controllerHost,
    activeEnvironment.controllerPort,
    activeEnvironment.csvPath,
    agentWeights,
    csvInspection,
    enabledRealBusinessScenarios,
    environmentController,
    mixedLogDetailMode,
    model.run.csvPath,
    model.run.remoteEnabled,
    realBusinessPeakConcurrency,
    realBusinessLoadIssues,
    realBusinessDependencyIssues,
    realBusinessAgentPlanRows,
    selectedAgents,
    selectedWeightTotal
  ]);

  const jumpToReadinessTarget = (row: ReadinessRow) => {
    if (row.domain === "测试环境") {
      setView("environment");
      return;
    }
    if (row.domain === "Agent") {
      setView("run");
      setRunDomain("env");
      return;
    }
    if (row.domain === "控制层") {
      setView("run");
      setRunDomain("control");
      return;
    }
    if (row.domain === "业务层") {
      setView("run");
      setRunDomain("business");
      return;
    }
    if (row.domain === "WireGuard") {
      setView("run");
      setRunDomain("wireguard");
      return;
    }
    if (row.domain === "隧道") {
      setView("run");
      setRunDomain("tunnel");
    }
  };
  const renderReadinessAction = (_: string, row: ReadinessRow) => (
    <Space direction="vertical" size={4}>
      <Text type="secondary">{row.action}</Text>
      {row.level !== "ok" ? (
        <Button size="small" onClick={() => jumpToReadinessTarget(row)}>去处理</Button>
      ) : null}
    </Space>
  );
  const confirmStartWithReadiness = async (title: string, starter: () => Promise<void>, readinessRows = executionReadinessRows) => {
    const blocks = readinessRows.filter((row) => row.level === "block");
    if (blocks.length) {
      Modal.error({
        title: `${title} 已被执行前检查阻断`,
        width: 720,
        content: (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Text>请先处理以下阻断项，再启动任务。</Text>
            <Table
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={blocks}
              columns={[
                { title: "域", dataIndex: "domain", width: 100 },
                { title: "检查项", dataIndex: "item", width: 140 },
                { title: "说明", dataIndex: "detail" },
                { title: "建议动作", dataIndex: "action", width: 220, render: renderReadinessAction }
              ]}
            />
          </Space>
        )
      });
      return;
    }
    const warnings = readinessRows.filter((row) => row.level === "warn");
    if (warnings.length) {
      const confirmed = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: `${title} 存在 ${warnings.length} 个提醒项`,
          width: 720,
          okText: "继续启动",
          cancelText: "先去处理",
          content: (
            <Space direction="vertical" style={{ width: "100%" }}>
              <Text>这些问题不一定阻断执行，但可能影响结果解释或现场稳定性。</Text>
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={warnings}
                columns={[
                  { title: "域", dataIndex: "domain", width: 100 },
                  { title: "检查项", dataIndex: "item", width: 140 },
                  { title: "说明", dataIndex: "detail" },
                  { title: "建议动作", dataIndex: "action", width: 220, render: renderReadinessAction }
                ]}
              />
            </Space>
          ),
          onOk: () => resolve(true),
          onCancel: () => resolve(false)
        });
      });
      if (!confirmed) return;
    }
    await starter();
  };
  const businessOverviewData = useMemo(() => businessOverview(businessSummaryRaw), [businessSummaryRaw]);
  const normalizedBusinessNodes = useMemo(() => buildResultNodes(businessSummaryRaw, "business_app"), [businessSummaryRaw]);
  const businessTimingText = useMemo(() => jobsTimingText(businessJobs), [businessJobs]);
  const businessCurrentPhase = useMemo(() => businessJobs.find((job) => !isTerminalJobStatus(job.status))?.phaseName || businessJobs[businessJobs.length - 1]?.phaseName || "-", [businessJobs]);
  const wireGuardBusinessJobs = useMemo(() => businessJobs.filter((job) => job.label.includes("WG客户端池")), [businessJobs]);
  const wireGuardBusinessActive = wireGuardBusinessJobs.some((job) => !isTerminalJobStatus(job.status));
  const wireGuardBusinessPhase = wireGuardBusinessJobs.length
    ? (wireGuardBusinessActive ? "running" : (wireGuardBusinessJobs.some((job) => job.status === "failed") ? "failed" : "done"))
    : "idle";
  const wireGuardBusinessOverviewData = wireGuardBusinessJobs.length ? businessOverviewData : businessOverview(null);
  const wireGuardBusinessTimingText = useMemo(() => jobsTimingText(wireGuardBusinessJobs), [wireGuardBusinessJobs]);
  const businessAgentSummaryRows = useMemo(() => businessAgentRows(businessJobs), [businessJobs]);
  const businessScenarioRows = useMemo(() => businessGroupRows(businessSummaryRaw?.business_scenarios, "scenario", Number(businessSummaryRaw?.elapsed_sec || 0)), [businessSummaryRaw]);
  const businessInterfaceRows = useMemo(() => businessGroupRows(businessSummaryRaw?.business_interfaces, "interface", Number(businessSummaryRaw?.elapsed_sec || 0)), [businessSummaryRaw]);
  const businessFailureDetails = useMemo(() => businessFailureRows(businessSummaryRaw), [businessSummaryRaw]);
  const businessPhaseRows = useMemo(() => {
    const rows = Array.isArray(businessSummaryRaw?.business_phases) ? businessSummaryRaw.business_phases : [];
    return rows.map((item: any, index: number) => {
      const total = Number(item?.total_requests || 0);
      const success = Number(item?.successful_count || 0);
      const fail = Number(item?.failed_count || 0);
      return {
        key: `${item?.name || "phase"}-${index}`,
        name: item?.name || `阶段${index + 1}`,
        elapsedSec: Number(item?.elapsed_sec || 0),
        total,
        success,
        fail,
        successRate: total > 0 ? success / total : 0,
        rps: Number(item?.business_rps || 0),
        uploadMbps: Number(item?.business_upload_mbps || 0),
        downloadMbps: Number(item?.business_download_mbps || 0)
      };
    });
  }, [businessSummaryRaw]);
  const businessErrorRankingRows = useMemo(() => {
    const byType = new Map<string, number>();
    const byMsg = new Map<string, number>();
    const add = (map: Map<string, number>, key: string, count = 1) => map.set(key || "-", (map.get(key || "-") || 0) + Number(count || 0));
    for (const row of businessFailureDetails) {
      add(byType, row.errorType);
      add(byMsg, row.errorMsg);
    }
    Object.entries(businessSummaryRaw?.error_counter || {}).forEach(([name, count]) => add(byType, name, Number(count || 0)));
    const top = (kind: string, map: Map<string, number>) => [...map.entries()]
      .map(([name, count]) => ({ key: `${kind}-${name}`, kind, name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    return [...top("错误类型", byType), ...top("错误信息", byMsg)];
  }, [businessFailureDetails, businessSummaryRaw]);
  const businessResultSuggestions = useMemo(() => {
    const out: string[] = [];
    const total = Number(businessSummaryRaw?.total_requests || 0);
    const fail = Number(businessSummaryRaw?.failed_count || 0);
    const maxP95 = businessInterfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p95Ms || 0)), 0);
    if (total > 0 && fail / total > 0.05) out.push("业务层错误率超过 5%，建议先查看业务错误排行榜和失败样本，再继续扩大并发。");
    if (maxP95 > 3000) out.push("业务接口最大 P95 超过 3s，建议用阶梯加压复跑，定位业务链路容量拐点。");
    if (businessFailureDetails.some((item) => item.missingVars.length)) out.push("失败样本中存在缺失变量，优先检查 user_contexts.jsonl、业务变量流和上游提取变量。");
    if (businessFailureDetails.some((item) => /timeout|deadline|connection|tls|handshake/i.test(`${item.errorType} ${item.errorMsg}`))) out.push("存在 timeout/connection/TLS 类错误，建议同步检查 Agent、WireGuard 隧道路由、网关和业务服务。");
    if (total > 0 && Number(businessSummaryRaw?.business_download_mbps || 0) <= 0 && Number(businessSummaryRaw?.business_upload_mbps || 0) <= 0) out.push("业务吞吐为 0 或接近 0，建议确认业务 URL 是否返回有效响应体，以及隧道路由是否真正经过业务链路。");
    if (!out.length && total > 0) out.push("业务层结果暂未发现明显异常，可继续延长稳态时间或切换阶梯加压寻找容量边界。");
    return out;
  }, [businessFailureDetails, businessInterfaceRows, businessSummaryRaw]);
  const businessTrendDisplayRows = useMemo(() => {
    const reversed = [...businessTrendPoints].reverse();
    return reversed.length <= 60 ? reversed : reversed.slice(0, 60);
  }, [businessTrendPoints]);
  const mixedStageRows = useMemo(() => {
    if (!summaryRaw || !String(summaryRaw.kind || "").startsWith("mixed_journey")) return [];
    const labels: Record<string, string> = {
      login: "登录",
      policy: "策略获取",
      tunnel_ready: "客户端/隧道 Ready",
      business: "业务访问",
      refresh: "refreshToken",
      app_list: "应用列表",
      logout: "登出",
      cleanup: "清理"
    };
    return Object.entries(summaryRaw.stages || {}).map(([key, value]: [string, any]) => {
      const success = Number(value?.success || 0);
      const fail = Number(value?.fail || 0);
      const total = success + fail;
      return {
        key,
        stage: labels[key] || key,
        success,
        fail,
        errorRate: total > 0 ? fail / total * 100 : 0,
        rps: Number(value?.rps || 0),
        avgMs: Number(value?.avg_ms || 0),
        p95Ms: Number(value?.p95_ms || 0)
      };
    });
  }, [summaryRaw]);
  const mixedLoadStageRows = useMemo(() => {
    const rows = Array.isArray(summaryRaw?.load_stages) ? summaryRaw.load_stages : [];
    return rows.map((item: any, index: number) => {
      const stages = item?.stages || {};
      const business = stages.business || {};
      const tunnel = stages.tunnel_ready || {};
      return {
        key: item?.id || `load-stage-${index}`,
        index: Number(item?.index || index + 1),
        name: item?.name || item?.id || `阶段${index + 1}`,
        durationSec: Number(item?.duration_sec || 0),
        concurrency: Number(item?.concurrency || 0),
        totalUsers: Number(item?.total_users || 0),
        completedUsers: Number(item?.completed_users || 0),
        failedUsers: Number(item?.failed_users || 0),
        readyClients: Number(item?.peak_ready || tunnel.success || 0),
        businessRps: Number(business.rps || item?.business?.business_rps || 0),
        avgMs: Number(business.avg_ms || item?.business?.avg_ms || 0),
        businessP95: normalizeBusinessP95ForDisplay(Number(business.p95_ms || 0))
      };
    });
  }, [summaryRaw]);

  const mixedThresholdRows = useMemo(() => {
    const checks = Array.isArray(summaryRaw?.thresholds?.checks) ? summaryRaw.thresholds.checks : [];
    return checks.map((item: any, index: number) => ({
      key: `${item?.name || "threshold"}-${index}`,
      label: item?.label || item?.name || "-",
      type: item?.type === "p95_ms" ? "P95" : "错误率",
      value: Number(item?.value || 0),
      threshold: Number(item?.threshold || 0),
      pass: item?.pass !== false
    }));
  }, [summaryRaw]);
  const mixedFailureTopRows = useMemo(() => {
    const rows = Array.isArray(summaryRaw?.failure_top) ? summaryRaw.failure_top : [];
    return rows.map((item: any, index: number) => ({
      key: `${item?.stage || "failure"}-${index}`,
      stage: item?.stage || "-",
      reason: item?.reason || "-",
      count: Number(item?.count || 0)
    }));
  }, [summaryRaw]);
  const realBusinessReadyDiagnostics = useMemo(() => mixedReadyDiagnostics(summaryRaw), [summaryRaw]);
  const realBusinessScenarioMetricRows = useMemo(() => realBusinessScenarioMetrics(summaryRaw), [summaryRaw]);
  const mixedFailureEvidenceRows = useMemo(() => {
    const rows = Array.isArray(summaryRaw?.failure_attribution) ? summaryRaw.failure_attribution : [];
    return rows.map((item: any, index: number) => ({
      key: `${item?.stage || "failure"}-${item?.reason || index}-${index}`,
      domain: item?.domain || "-",
      stage: item?.stage || "-",
      reason: item?.reason || "-",
      count: Number(item?.count || 0),
      sampleUser: item?.sample_user || "-",
      sampleNamespace: item?.sample_namespace || "-",
      sampleUrl: item?.sample_url || "-",
      sampleError: item?.sample_error || "-",
      evidenceFile: item?.evidence_file || "-"
    }));
  }, [summaryRaw]);
  const mixedFailureAttributionRows = useMemo(() => {
    if (!mixedStageRows.length) return [];
    const groups = [
      { key: "control", domain: "控制层", stages: ["login", "policy"], advice: "优先检查控制器认证/策略接口容量、超时、变量提取和服务端错误。" },
      { key: "client", domain: "客户端/隧道", stages: ["tunnel_ready"], advice: "优先检查 Agent namespace、WireGuard handshake、allowedIps、MTU 和网关 peer。" },
      { key: "business", domain: "业务访问", stages: ["business"], advice: "优先检查授权应用、业务接口成功率、隧道路由和网关到应用链路。" },
      { key: "session", domain: "会话维护", stages: ["refresh", "app_list", "logout"], advice: "优先检查 refreshToken、应用列表、登出接口和 token 生命周期。" },
      { key: "cleanup", domain: "资源清理", stages: ["cleanup"], advice: "优先检查 namespace/interface 残留和 Agent 清理权限。" }
    ];
    return groups.map((group) => {
      const rows = mixedStageRows.filter((row) => group.stages.includes(row.key));
      const success = rows.reduce((acc, row) => acc + Number(row.success || 0), 0);
      const fail = rows.reduce((acc, row) => acc + Number(row.fail || 0), 0);
      const total = success + fail;
      const p95 = rows.reduce((acc, row) => Math.max(acc, Number(row.p95Ms || 0)), 0);
      const rps = rows.reduce((acc, row) => acc + Number(row.rps || 0), 0);
      return {
        key: group.key,
        domain: group.domain,
        success,
        fail,
        errorRate: total > 0 ? fail / total * 100 : 0,
        p95,
        rps,
        advice: group.advice
      };
    }).filter((row) => row.success > 0 || row.fail > 0 || row.key === "control" || row.key === "client" || row.key === "business");
  }, [mixedStageRows]);

  const mixedPrimaryBottleneck = useMemo(() => {
    if (!mixedFailureAttributionRows.length) return null;
    const failed = [...mixedFailureAttributionRows].filter((row) => row.fail > 0).sort((a, b) => b.fail - a.fail || b.errorRate - a.errorRate);
    if (failed.length) return failed[0];
    const slow = [...mixedFailureAttributionRows].filter((row) => row.p95 > 3000).sort((a, b) => b.p95 - a.p95);
    return slow[0] || null;
  }, [mixedFailureAttributionRows]);

  const realBusinessScenarioResultRows = useMemo(() => {
    const rows = Array.isArray(summaryRaw?.scenario_results) ? summaryRaw.scenario_results : [];
    const byScenario = new Map<string, any>();
    rows.forEach((item: any, index: number) => {
      const id = item?.scenario_id || `scenario-${index}`;
      const stages = item?.stages || {};
      const business = stages.business || {};
      const tunnel = stages.tunnel_ready || {};
      const current = byScenario.get(id) || {
        key: id,
        name: item?.scenario_name || id || "-",
        totalUsers: 0,
        completedUsers: 0,
        failedUsers: 0,
        readyClients: 0,
        businessSuccess: 0,
        businessFail: 0,
        businessRps: 0,
        businessP95: 0,
        samples: 0,
        stepMap: new Map<string, any>()
      };
      current.samples += 1;
      current.totalUsers += Number(item?.total_users || 0);
      current.completedUsers += Number(item?.completed_users || 0);
      current.failedUsers += Number(item?.failed_users || 0);
      current.readyClients = Math.max(current.readyClients, Number(item?.peak_ready_clients || tunnel.success || 0));
      current.businessSuccess += Number(business.success || 0);
      current.businessFail += Number(business.fail || 0);
      current.businessRps += Number(business.rps || item?.business?.business_rps || 0);
      current.businessP95 = Math.max(current.businessP95, normalizeBusinessP95ForDisplay(Number(business.p95_ms || 0)));
      if (Array.isArray(item?.step_results)) {
        item.step_results.forEach((step: any, stepIndex: number) => {
          const stepKey = `${step?.step_id || step?.action || stepIndex}`;
          const existing = current.stepMap.get(stepKey) || {
            key: `${id}-step-${stepKey}`,
            index: Number(step?.index || stepIndex + 1),
            name: step?.step_name || step?.action || "-",
            flowNodeKind: step?.flow_node_kind || "",
            flowIteration: Number(step?.flow_iteration || 0),
            flowPath: step?.flow_path || "",
            flowBranch: step?.flow_branch || "",
            action: step?.action || "-",
            stage: step?.stage || "-",
            phase: step?.phase || "-",
            runMode: step?.run_mode || "-",
            schedule: step?.schedule || {},
            asset: step?.asset || "-",
            success: 0,
            fail: 0,
            inputVars: Array.isArray(step?.input_vars) ? step.input_vars.join(", ") : "-",
            outputVars: Array.isArray(step?.output_vars) ? step.output_vars.join(", ") : "-",
            missingVars: new Set<string>(),
            reasons: new Set<string>()
          };
          const ok = step?.status ? step.status === "success" : Boolean(step?.success);
          const successCount = Number(step?.success || 0);
          const failCount = Number(step?.fail || 0);
          const skippedCount = Number(step?.skipped || 0);
          if (successCount > 0 || failCount > 0 || skippedCount > 0) {
            existing.success += successCount;
            existing.fail += failCount;
            existing.skipped = Number(existing.skipped || 0) + skippedCount;
          } else if (ok) existing.success += 1;
          else existing.fail += 1;
          (Array.isArray(step?.missing_vars) ? step.missing_vars : []).forEach((name: string) => existing.missingVars.add(name));
          if (step?.reason) existing.reasons.add(String(step.reason));
          current.stepMap.set(stepKey, existing);
        });
      }
      byScenario.set(id, current);
    });
    return [...byScenario.values()].map((item) => ({
      ...item,
      stepResults: [...item.stepMap.values()]
        .sort((a: any, b: any) => Number(a.index || 0) - Number(b.index || 0))
        .map((step: any) => ({
          ...step,
          missingVars: [...step.missingVars].join(", "),
          reason: [...step.reasons].slice(0, 3).join("；")
        })),
      stepMap: undefined
    }));
  }, [summaryRaw]);

  const realBusinessJourneyDebugRows = useMemo(() => {
    const rows: any[] = [];
    executionJobs.forEach((job) => {
      const debug = job.journeyDebug;
      if (!debug || typeof debug !== "object") return;
      const virtualUser = debug.virtual_user && typeof debug.virtual_user === "object" ? debug.virtual_user : {};
      const steps = Array.isArray(debug.steps) ? debug.steps : [];
      steps.forEach((step: any, index: number) => {
        rows.push({
          key: `${job.agentId || job.label || job.jobId || "agent"}-${index}`,
          agent: formatJobAgentName(job),
          user: virtualUser.id || virtualUser.user_id || virtualUser.virtual_user_id || "-",
          scenario: virtualUser.scenario || debug.scenario || "-",
          state: virtualUser.state || debug.state || "-",
          index: Number(step.index || step.step_index || index + 1),
          name: step.step_name || step.name || step.action || "-",
          action: step.action || "-",
          phase: step.phase || "-",
          runMode: step.run_mode || step.runMode || "-",
          status: step.status || "-",
          inputVars: Array.isArray(step.input_vars) ? step.input_vars.join(", ") : Array.isArray(step.inputVars) ? step.inputVars.join(", ") : "",
          outputVars: Array.isArray(step.output_vars) ? step.output_vars.join(", ") : Array.isArray(step.outputVars) ? step.outputVars.join(", ") : "",
          missingVars: Array.isArray(step.missing_vars) ? step.missing_vars.join(", ") : Array.isArray(step.missingVars) ? step.missingVars.join(", ") : "",
          reason: step.reason || step.error || "",
          contextPath: debug.context_path || debug.contextPath || ""
        });
      });
    });
    return rows.slice(0, 200);
  }, [executionJobs]);

  const realBusinessLiveObservation = useMemo(() => {
    const mixedJobs = executionJobs.filter((job) => String(job.jobId || "").startsWith("mixed-"));
    const liveSummaries = mixedJobs.map((job) => job.summary).filter(Boolean);
    const isFinalMixedSummary = summaryRaw && String(summaryRaw.kind || "").startsWith("mixed_journey");
    const aggregateStage = (stageKey: string) => liveSummaries.reduce((acc: any, item: any) => {
      const stage = item?.stages?.[stageKey] || {};
      acc.success += Number(stage.success || 0);
      acc.fail += Number(stage.fail || 0);
      acc.rps += Number(stage.rps || 0);
      acc.p95_ms = Math.max(Number(acc.p95_ms || 0), Number(stage.p95_ms || 0));
      return acc;
    }, { success: 0, fail: 0, rps: 0, p95_ms: 0 });
    const liveRemainingValues = liveSummaries.map((item: any) => Number(item?.remaining_sec ?? Math.max(0, Number(item?.planned_duration_sec || 0) - Number(item?.elapsed_sec || 0))));
    const liveSummary = liveSummaries.length ? {
      kind: "mixed_journey_live",
      configured_concurrency: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.configured_concurrency || item?.worker_count || item?.runtime?.target || 0), 0),
      worker_count: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.worker_count || item?.configured_concurrency || item?.runtime?.target || 0), 0),
      active_workers: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.active_workers || item?.runtime?.started || 0), 0),
      journey_attempts: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.journey_attempts || item?.cumulative_journeys || item?.total_users || 0), 0),
      cumulative_journeys: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.cumulative_journeys || item?.journey_attempts || item?.total_users || 0), 0),
      completed_users: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.completed_users || 0), 0),
      failed_users: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.failed_users || 0), 0),
      online_effective_current: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.online_effective_current || item?.runtime?.online || 0), 0),
      online_effective_peak: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.online_effective_peak || item?.peak_online_users || item?.runtime?.online || 0), 0),
      peak_online_users: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.online_effective_peak || item?.peak_online_users || item?.runtime?.online || 0), 0),
      peak_ready_clients: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.peak_ready_clients || item?.runtime?.ready || 0), 0),
      elapsed_sec: Math.max(...liveSummaries.map((item: any) => Number(item?.elapsed_sec || 0))),
      planned_duration_sec: Math.max(...liveSummaries.map((item: any) => Number(item?.planned_duration_sec || item?.real_business?.planned_duration_sec || realBusinessPlannedDurationSec || 0))),
      remaining_sec: Math.max(...liveRemainingValues),
      stages: {
        login: aggregateStage("login"),
        policy: aggregateStage("policy"),
        tunnel_ready: aggregateStage("tunnel_ready"),
        refresh: aggregateStage("refresh"),
        business: aggregateStage("business")
      }
    } : null;
    const sourceSummary = isFinalMixedSummary ? summaryRaw : liveSummary;
    if (!sourceSummary) return null;
    const stages = sourceSummary.stages || {};
    const login = stages.login || {};
    const policy = stages.policy || {};
    const tunnel = stages.tunnel_ready || {};
    const refresh = stages.refresh || {};
    const business = stages.business || {};
    const configuredConcurrency = Number(sourceSummary.configured_concurrency || sourceSummary.worker_count || realBusinessPeakConcurrency || 0);
    const journeyAttempts = Number(sourceSummary.journey_attempts || sourceSummary.cumulative_journeys || sourceSummary.total_users || 0);
    const completedJourneys = Number(sourceSummary.completed_users || 0);
    const failedJourneys = Number(sourceSummary.failed_users || 0);
    const onlineEffective = Number(sourceSummary.online_effective_current || sourceSummary.online_effective_peak || sourceSummary.peak_online_users || 0);
    const readyClients = Number(sourceSummary.peak_ready_clients || tunnel.success || 0);
    const elapsedSecValue = Number(sourceSummary.elapsed_sec || 0);
    const plannedSecValue = Number(sourceSummary.planned_duration_sec || sourceSummary.real_business?.planned_duration_sec || realBusinessPlannedDurationSec || 0);
    const rawUserStates = sourceSummary.metric_model?.user_states || sourceSummary.user_states || {};
    const rawUserStateTotal = ["pending", "initializing", "ready", "online", "business_running", "cleanup", "done", "failed"].reduce((acc, key) => acc + Number(rawUserStates[key] || 0), 0);
    const normalizedUserStates = rawUserStateTotal > 0 ? rawUserStates : {
      pending: Math.max(0, configuredConcurrency - completedJourneys - failedJourneys - readyClients),
      initializing: 0,
      ready: readyClients,
      online: onlineEffective,
      business_running: 0,
      cleanup: 0,
      done: completedJourneys,
      failed: failedJourneys
    };
    const userStateRows = [
      { key: "pending", name: "待启动", value: Number(normalizedUserStates.pending || 0) },
      { key: "initializing", name: "初始化中", value: Number(normalizedUserStates.initializing || 0) },
      { key: "ready", name: "Ready", value: Number(normalizedUserStates.ready || 0) },
      { key: "online", name: "在线有效", value: Number(normalizedUserStates.online || 0) },
      { key: "business_running", name: "业务中", value: Number(normalizedUserStates.business_running || 0) },
      { key: "cleanup", name: "清理中", value: Number(normalizedUserStates.cleanup || 0) },
      { key: "done", name: "完成", value: Number(normalizedUserStates.done || 0) },
      { key: "failed", name: "失败", value: Number(normalizedUserStates.failed || 0) }
    ];
    const rawActionMetrics = Array.isArray(sourceSummary.metric_model?.action_metrics)
      ? sourceSummary.metric_model.action_metrics
      : Array.isArray(sourceSummary.action_metrics) ? sourceSummary.action_metrics : [];
    const actionMetricRows = rawActionMetrics.map((item: any, index: number) => ({
      key: item?.action_id || item?.name || `action-${index}`,
      name: item?.name || item?.action_id || "-",
      type: item?.type || "-",
      samples: Number(item?.samples || 0),
      success: Number(item?.success || 0),
      fail: Number(item?.fail || 0),
      rps: Number(item?.rps || 0),
      avgMs: Number(item?.avg_ms || item?.avgMs || 0),
      p95Ms: Number(item?.p95_ms || item?.p95Ms || 0),
      p99Ms: Number(item?.p99_ms || item?.p99Ms || 0)
    }));
    const configuredSteps = realBusinessSelectedScenarios.flatMap((scenario) =>
      (scenario.steps || []).filter((step) => step.enabled).map((step, index) => ({ scenario, step, index }))
    );
    const summaryStepRows = Array.isArray(sourceSummary.step_results) ? sourceSummary.step_results : [];
    const summaryStepById = new Map<string, any>();
    summaryStepRows.forEach((step: any, index: number) => {
      const keys = [
        String(step?.step_id || ""),
        String(step?.action || ""),
        String(step?.step_name || ""),
        `${String(step?.action || "")}-${index}`
      ].filter(Boolean);
      keys.forEach((key) => summaryStepById.set(key, step));
    });
    const stageRows = configuredSteps.map(({ scenario, step, index }) => {
      const stageKey = realBusinessStageForAction(step.action);
      const matched = summaryStepById.get(step.id) || summaryStepById.get(step.action) || summaryStepById.get(step.name || "") || {};
      const stage = stages[stageKey] || {};
      return {
        key: `${scenario.id}-${step.id || index}`,
        name: step.name || REAL_BUSINESS_ACTION_LABELS[step.action] || step.action,
        stage: stageKey,
        phase: step.phase || matched?.phase || "-",
        runMode: step.runMode || matched?.run_mode || "-",
        success: Number(matched?.success_count ?? matched?.success ?? stage.success ?? 0),
        fail: Number(matched?.fail_count ?? matched?.fail ?? stage.fail ?? 0),
        skipped: Number(matched?.skipped || 0),
        reason: matched?.reason || ""
      };
    });
    return {
      configuredConcurrency,
      activeWorkers: Number(sourceSummary.active_workers || configuredConcurrency || 0),
      journeyAttempts,
      completedJourneys,
      failedJourneys,
      onlineEffective,
      readyClients,
      loginOk: Number(login.success || 0),
      policyOk: Number(policy.success || 0),
      refreshOk: Number(refresh.success || 0),
      refreshFail: Number(refresh.fail || 0),
      businessRps: Number(business.rps || sourceSummary.business?.business_rps || 0),
      businessFail: Number(business.fail || sourceSummary.business?.failed_count || 0),
      currentStage: String(sourceSummary.runtime?.stage_id || sourceSummary.current_stage_id || ""),
      elapsedSec: elapsedSecValue,
      plannedSec: plannedSecValue,
      remainingSec: Number(sourceSummary.remaining_sec ?? Math.max(0, plannedSecValue - elapsedSecValue)),
      onlineRate: configuredConcurrency > 0 ? onlineEffective / configuredConcurrency * 100 : 0,
      readyRate: configuredConcurrency > 0 ? readyClients / configuredConcurrency * 100 : 0,
      userStateRows,
      actionMetricRows,
      selectedScenarioNames: Array.isArray(sourceSummary.real_business_selected_scenario_names) ? sourceSummary.real_business_selected_scenario_names : [],
      stageRows,
      jobRows: mixedJobs.map((job) => ({
        key: job.jobId || job.label,
        agent: job.label || job.agentId || "-",
        jobId: job.jobId || "-",
        status: job.status || "-",
        concurrency: Number(job.concurrency || 0),
        error: job.error || mixedJobErrorDetail(job)
      }))
    };
  }, [executionJobs, realBusinessPeakConcurrency, realBusinessPlannedDurationSec, realBusinessSelectedScenarios, summaryRaw]);

  const mixedBusinessConclusion = useMemo(() => {
    if (!mixedStageRows.length) return null;
    const stage = (key: string) => mixedStageRows.find((item) => item.key === key);
    const totalUsers = Number(summaryRaw?.total_users || 0);
    const completedUsers = Number(summaryRaw?.completed_users || 0);
    const failedUsers = Number(summaryRaw?.failed_users || 0);
    const configuredConcurrency = Number(summaryRaw?.configured_concurrency || summaryRaw?.worker_count || realBusinessPeakConcurrency || 0);
    const journeyAttempts = Number(summaryRaw?.journey_attempts || summaryRaw?.cumulative_journeys || totalUsers || 0);
    const business = stage("business");
    const online = stage("tunnel_ready");
    return {
      totalUsers,
      completedUsers,
      failedUsers,
      configuredConcurrency,
      journeyAttempts,
      onlineUsers: Number(summaryRaw?.online_effective_peak || summaryRaw?.peak_online_users || summaryRaw?.peak_ready_clients || online?.success || 0),
      readyClients: Number(summaryRaw?.peak_ready_clients || online?.success || 0),
      elapsedSec: Number(summaryRaw?.elapsed_sec || 0),
      plannedSec: Number(summaryRaw?.real_business?.planned_duration_sec || realBusinessPlannedDurationSec || 0),
      pass: summaryRaw?.thresholds?.pass !== false && failedUsers <= 0,
      businessRequests: Number(businessSummaryRaw?.total_requests || 0),
      businessSuccessRate: businessOverviewData.successRate,
      businessRps: businessOverviewData.rps,
      avgMs: Number(business?.avgMs || businessInterfaceRows.reduce((acc, item) => acc + Number(item.avgMs || 0) * Number(item.count || 0), 0) / Math.max(1, businessInterfaceRows.reduce((acc, item) => acc + Number(item.count || 0), 0)) || 0),
      businessP95: normalizeBusinessP95ForDisplay(Number(business?.p95Ms || 0)) || businessInterfaceRows.reduce((acc, item) => Math.max(acc, normalizeBusinessP95ForDisplay(Number(item.p95Ms || 0))), 0),
      businessFail: business?.fail || Number(businessSummaryRaw?.failed_count || 0)
    };
  }, [businessInterfaceRows, businessOverviewData, businessSummaryRaw, mixedStageRows, realBusinessPlannedDurationSec, summaryRaw]);
  const mixedBusinessSuggestions = useMemo(() => {
    if (!mixedBusinessConclusion) return ["暂无真实业务场景结果。运行真实业务场景压测后，这里会显示业务结论。"];
    const out: string[] = [];
    if (mixedBusinessConclusion.pass) out.push("当前真实业务场景通过验收标准，可以作为本轮容量结果的候选基线。");
    if (mixedPrimaryBottleneck) out.push(`主瓶颈候选：${mixedPrimaryBottleneck.domain}，失败 ${mixedPrimaryBottleneck.fail}，错误率 ${fixedNumber(mixedPrimaryBottleneck.errorRate)}%，${mixedPrimaryBottleneck.advice}`);
    if (mixedBusinessConclusion.failedUsers > 0) out.push(`存在 ${mixedBusinessConclusion.failedUsers} 个用户场景失败，优先查看失败阶段 Top 和失败样本。`);
    if (mixedBusinessConclusion.onlineUsers < mixedBusinessConclusion.configuredConcurrency) out.push("在线有效峰值低于计划并发，优先检查认证、策略下发、隧道创建、refresh 和 Agent namespace 能力。");
    if (mixedBusinessConclusion.businessRequests > 0 && mixedBusinessConclusion.businessSuccessRate < 0.97) out.push("业务访问成功率低于 97%，建议先定位失败业务接口或应用授权/路由问题。");
    if (mixedBusinessConclusion.businessP95 > 3000) out.push("业务 P95 超过 3s，建议降低并发或用阶梯压测定位容量拐点。");
    if (!mixedBusinessConclusion.businessP95 && mixedBusinessConclusion.businessFail > 0) out.push("业务请求存在失败或超时，P95 已隐藏超时哨兵值，请优先查看失败集中位置和业务错误样本。");
    if (!out.length) out.push("结果已生成，建议结合历史任务对比确认是否达到目标容量。");
    return out;
  }, [mixedBusinessConclusion, mixedPrimaryBottleneck]);
  const realBusinessCapacityModel = useMemo(() => {
    const raw = summaryRaw?.metric_model?.capacity_model || summaryRaw?.capacity_model;
    return raw && typeof raw === "object" ? raw as any : null;
  }, [summaryRaw]);
  const realBusinessCapacityConclusionRows = useMemo(() => {
    if (!mixedBusinessConclusion) return [];
    if (realBusinessCapacityModel) {
      const passed = Boolean(realBusinessCapacityModel.passed);
      const reasons = Array.isArray(realBusinessCapacityModel.blocking_reasons) ? realBusinessCapacityModel.blocking_reasons.filter(Boolean).join("；") : "";
      const readyRate = Number(realBusinessCapacityModel.ready_rate || 0);
      const completionRate = Number(realBusinessCapacityModel.completion_rate || 0);
      const businessSuccessRate = Number(realBusinessCapacityModel.business_success_rate || 0);
      return [
        { key: "capacity", name: "容量用户数", value: passed ? `${Number(realBusinessCapacityModel.capacity_users || 0)} 用户` : "未形成通过容量", status: passed ? "ready" : "warn", detail: passed ? String(realBusinessCapacityModel.capacity_formula || "通过阈值时取压测模型目标并发。") : `未通过容量判定：${reasons || "未满足容量阈值"}。` },
        { key: "peak", name: "峰值并发", value: `${Number(realBusinessCapacityModel.peak_concurrency || 0)} 用户`, status: "ready", detail: "压测模型配置的峰值并发，不等同于容量结论；容量只取满足稳定通过规则的最高并发。" },
        { key: "online", name: "在线有效峰值", value: `${Number(realBusinessCapacityModel.max_online_users || 0)} 用户`, status: readyRate >= 95 ? "ready" : "warn", detail: `${realBusinessCapacityModel.online_formula || "登录/策略成功且隧道Ready的在线有效用户。"} Ready率 ${fixedNumber(readyRate)}%。` },
        { key: "complete", name: "场景完成率", value: `${fixedNumber(completionRate)}%`, status: completionRate >= 95 ? "ready" : "warn", detail: `完成 ${Number(realBusinessCapacityModel.completed_users || 0)}，失败 ${Number(realBusinessCapacityModel.failed_users || 0)}。${realBusinessCapacityModel.cumulative_journey_policy || ""}` },
        { key: "business", name: "业务访问能力", value: `${fixedNumber(Number(realBusinessCapacityModel.business_rps || 0))} RPS / 平均 ${fixedNumber(Number(realBusinessCapacityModel.business_avg_ms || 0))} ms / P95 ${fixedNumber(Number(realBusinessCapacityModel.business_p95_ms || 0))} ms`, status: businessSuccessRate >= 97 ? "ready" : "warn", detail: `业务成功率 ${fixedNumber(businessSuccessRate)}%；数据来源 ${realBusinessCapacityModel.source || "metric_model"}。` }
      ];
    }
    const maxBusinessP95 = Math.max(1, Number(model.mixedScenario.thresholds.maxBusinessP95Ms || 3000));
    const minReadyRate = 95;
    const minCompletionRate = 95;
    const minBusinessSuccessRate = 97;
    const stageRows = mixedLoadStageRows.length ? mixedLoadStageRows : [{
      name: "本轮",
      concurrency: mixedBusinessConclusion.configuredConcurrency || realBusinessPeakConcurrency,
      completedUsers: mixedBusinessConclusion.completedUsers,
      failedUsers: mixedBusinessConclusion.failedUsers,
      readyClients: mixedBusinessConclusion.onlineUsers,
      businessRps: mixedBusinessConclusion.businessRps,
      avgMs: mixedBusinessConclusion.avgMs,
      businessP95: mixedBusinessConclusion.businessP95,
      totalUsers: mixedBusinessConclusion.journeyAttempts || mixedBusinessConclusion.totalUsers,
      businessSuccessRate: mixedBusinessConclusion.businessSuccessRate * 100
    }];
    const judgedStages = stageRows.map((row: any) => {
      const concurrency = Math.max(0, Number(row.concurrency || 0));
      const totalUsers = Math.max(0, Number(row.totalUsers || row.completedUsers || concurrency || 0));
      const completedUsers = Math.max(0, Number(row.completedUsers || 0));
      const failedUsers = Math.max(0, Number(row.failedUsers || 0));
      const readyClients = Math.max(0, Number(row.readyClients || 0));
      const businessP95 = normalizeBusinessP95ForDisplay(Number(row.businessP95 || 0));
      const avgMs = Number(row.avgMs || 0);
      const readyRate = concurrency > 0 ? readyClients / concurrency * 100 : 0;
      const completionRate = totalUsers > 0 ? completedUsers / totalUsers * 100 : 0;
      const businessSuccessRate = Number(row.businessSuccessRate ?? (mixedBusinessConclusion.businessSuccessRate * 100));
      const reasons: string[] = [];
      if (failedUsers > 0) reasons.push(`失败场景 ${failedUsers}`);
      if (readyRate < minReadyRate) reasons.push(`Ready率 ${fixedNumber(readyRate)}% < ${minReadyRate}%`);
      if (completionRate < minCompletionRate) reasons.push(`完成率 ${fixedNumber(completionRate)}% < ${minCompletionRate}%`);
      if (businessSuccessRate < minBusinessSuccessRate) reasons.push(`业务成功率 ${fixedNumber(businessSuccessRate)}% < ${minBusinessSuccessRate}%`);
      if (businessP95 > 0 && businessP95 > maxBusinessP95) reasons.push(`业务P95 ${fixedNumber(businessP95)}ms > ${maxBusinessP95}ms`);
      return {
        ...row,
        concurrency,
        totalUsers,
        completedUsers,
        failedUsers,
        readyClients,
        businessP95,
        avgMs,
        readyRate,
        completionRate,
        businessSuccessRate,
        passed: reasons.length === 0,
        reasons
      };
    });
    const passedStages = judgedStages.filter((row: any) => row.passed);
    const capacityStage = passedStages.length ? passedStages.reduce((best: any, row: any) => Number(row.concurrency || 0) > Number(best.concurrency || 0) ? row : best, passedStages[0]) : null;
    const peakStage = judgedStages.reduce((best: any, row: any) => Number(row.concurrency || 0) > Number(best.concurrency || 0) ? row : best, judgedStages[0]);
    const firstFailedStage = judgedStages.find((row: any) => !row.passed);
    const readyRate = mixedBusinessConclusion.configuredConcurrency > 0 ? mixedBusinessConclusion.onlineUsers / mixedBusinessConclusion.configuredConcurrency * 100 : 0;
    const completionRate = mixedBusinessConclusion.journeyAttempts > 0 ? mixedBusinessConclusion.completedUsers / mixedBusinessConclusion.journeyAttempts * 100 : 0;
    const capacityDetail = capacityStage
      ? `最高通过阶段：${capacityStage.name}；Ready率 ${fixedNumber(capacityStage.readyRate)}%，完成率 ${fixedNumber(capacityStage.completionRate)}%，业务成功率 ${fixedNumber(capacityStage.businessSuccessRate)}%，P95 ${fixedNumber(capacityStage.businessP95)}ms。`
      : firstFailedStage
        ? `未形成通过容量；首个未通过阶段：${firstFailedStage.name}，原因：${firstFailedStage.reasons.join("；") || "未满足容量阈值"}。`
        : "本轮存在失败、Ready不足或阈值未通过，不能给出稳定容量值。";
    return [
      { key: "capacity", name: "容量用户数", value: capacityStage ? `${capacityStage.concurrency} 用户` : "未形成通过容量", status: capacityStage ? "ready" : "warn", detail: capacityDetail },
      { key: "peak", name: "峰值并发", value: `${Number(peakStage?.concurrency || realBusinessPeakConcurrency || 0)} 用户`, status: "ready", detail: "压测模型配置的峰值并发，不等同于容量结论；容量只取满足稳定通过规则的最高阶段。" },
      { key: "online", name: "在线有效峰值", value: `${mixedBusinessConclusion.onlineUsers} 用户`, status: readyRate >= minReadyRate ? "ready" : "warn", detail: `相对计划并发 ${mixedBusinessConclusion.configuredConcurrency} 的在线有效率 ${fixedNumber(readyRate)}%；口径为登录/策略成功且隧道 Ready，启用 refresh 时要求刷新成功。` },
      { key: "complete", name: "场景完成率", value: `${fixedNumber(completionRate)}%`, status: completionRate >= minCompletionRate ? "ready" : "warn", detail: `累计场景完成 ${mixedBusinessConclusion.completedUsers}/${mixedBusinessConclusion.journeyAttempts}，失败 ${mixedBusinessConclusion.failedUsers}。` },
      { key: "business", name: "业务访问能力", value: `${fixedNumber(mixedBusinessConclusion.businessRps)} RPS / 平均 ${fixedNumber(mixedBusinessConclusion.avgMs)} ms / P95 ${fixedNumber(mixedBusinessConclusion.businessP95)} ms`, status: mixedBusinessConclusion.businessSuccessRate * 100 >= minBusinessSuccessRate && (!mixedBusinessConclusion.businessP95 || mixedBusinessConclusion.businessP95 <= maxBusinessP95) ? "ready" : "warn", detail: `成功率 ${fixedNumber(mixedBusinessConclusion.businessSuccessRate * 100)}%，业务请求 ${mixedBusinessConclusion.businessRequests}，平均 ${fixedNumber(mixedBusinessConclusion.avgMs)} ms。容量判定阈值：成功率 >= ${minBusinessSuccessRate}%，P95 <= ${maxBusinessP95}ms。` }
    ];
  }, [mixedBusinessConclusion, mixedLoadStageRows, model.mixedScenario.thresholds.maxBusinessP95Ms, realBusinessCapacityModel, realBusinessPeakConcurrency]);

  const formatJobAgentName = (job: ExecutionJob) => {
    const normalizedBaseUrl = String(job.baseUrl || "").replace(/\/+$/, "");
    const matched = agents.find((agent) => agent.id === job.agentId || String(agent.base_url || "").replace(/\/+$/, "") === normalizedBaseUrl);
    return matched ? agentDisplayName(matched) : job.label || job.agentId || "-";
  };

  const realBusinessAgentResultRows = useMemo(() => {
    return executionJobs
      .filter((job) => job.summary && String(job.summary?.kind || "").startsWith("mixed_journey"))
      .map((job) => {
        const summary = job.summary || {};
        const stages = summary.stages || {};
        const business = stages.business || {};
        const tunnel = stages.tunnel_ready || {};
        const total = Number(summary.total_users || 0);
        const failed = Number(summary.failed_users || 0);
        const ready = Number(summary.peak_ready_clients || tunnel.success || 0);
        return {
          key: job.agentId || job.label || job.jobId,
          agent: formatJobAgentName(job),
          status: job.status,
          plannedConcurrency: Number(job.concurrency || summary.configured_concurrency || 0),
          totalUsers: total,
          completedUsers: Number(summary.completed_users || 0),
          failedUsers: failed,
          readyClients: ready,
          readyRate: total > 0 ? ready / total * 100 : 0,
          businessRps: Number(business.rps || summary.business?.business_rps || 0),
          businessP95: normalizeBusinessP95ForDisplay(Number(business.p95_ms || 0)),
          error: mixedJobErrorDetail(job)
        };
      });
  }, [agents, executionJobs]);

  const realBusinessAcceptanceConclusion = useMemo(() => {
    if (!mixedBusinessConclusion) return null;
    const capacityRow = realBusinessCapacityConclusionRows.find((row) => row.key === "capacity");
    const onlineRow = realBusinessCapacityConclusionRows.find((row) => row.key === "online");
    const businessRow = realBusinessCapacityConclusionRows.find((row) => row.key === "business");
    const failedReasons: string[] = [];
    if (mixedBusinessConclusion.failedUsers > 0) failedReasons.push(`存在 ${mixedBusinessConclusion.failedUsers} 个用户场景失败`);
    if (onlineRow?.status === "warn") failedReasons.push("在线有效峰值 未达到预期，隧道或客户端上线能力需复核");
    if (businessRow?.status === "warn") failedReasons.push("业务访问成功率或 P95 未达到验收阈值");
    if (mixedPrimaryBottleneck) failedReasons.push(`主瓶颈候选为 ${mixedPrimaryBottleneck.domain}`);
    const capacityValue = capacityRow?.status === "ready" ? String(capacityRow.value || "-") : "未形成稳定容量";
    const accepted = Boolean(mixedBusinessConclusion.pass && capacityRow?.status === "ready" && !failedReasons.some((item) => !item.includes("主瓶颈候选")));
    const nextActions: string[] = [];
    if (accepted) {
      nextActions.push("使用阶梯加压或提高 20%-30% 并发复跑，确认容量拐点和安全余量。");
      nextActions.push("至少保留本轮 HTML/JSON 报告和服务端监控截图，作为容量基线证据。");
    } else {
      if (mixedPrimaryBottleneck?.key === "control") nextActions.push("先降低并发或拆分登录/策略接口复跑，定位控制层超时、服务端异常和变量提取问题。");
      if (mixedPrimaryBottleneck?.key === "client") nextActions.push("先验证 Agent namespace、WireGuard handshake、allowedIps、MTU 和网关 peer，再复跑业务访问。");
      if (mixedPrimaryBottleneck?.key === "business") nextActions.push("先查看业务失败样本和授权应用链路，确认业务 URL、路由、网关到应用服务是否稳定。");
      if (mixedPrimaryBottleneck?.key === "session") nextActions.push("先检查 refreshToken、应用列表和登出动作的 token 生命周期，再复跑长稳态场景。");
      if (!nextActions.length) nextActions.push("建议切换为阶梯加压，从低并发开始复跑，观察 Ready、业务RPS和P95的拐点。");
      nextActions.push("复跑前请确认失败样本中请求/响应原文，避免把接口参数错误误判为容量瓶颈。");
    }
    return {
      status: accepted ? "accepted" : "review",
      title: accepted ? "本轮可作为容量候选结论" : "本轮暂不建议作为容量结论",
      recommendedCapacity: capacityValue,
      peakConcurrency: realBusinessCapacityConclusionRows.find((row) => row.key === "peak")?.value || "-",
      maxReadyUsers: onlineRow?.value || "-",
      businessCapability: businessRow?.value || "-",
      evidence: [
        `计划/峰值并发：${realBusinessCapacityConclusionRows.find((row) => row.key === "peak")?.value || "-"}`,
        `在线有效峰值：${onlineRow?.value || "-"}`,
        `业务访问能力：${businessRow?.value || "-"}`,
        `场景完成：${mixedBusinessConclusion.completedUsers}/${mixedBusinessConclusion.totalUsers}，失败 ${mixedBusinessConclusion.failedUsers}`
      ],
      failedReasons: failedReasons.length ? failedReasons : ["未发现阻断容量结论的失败项"],
      nextActions
    };
  }, [mixedBusinessConclusion, mixedPrimaryBottleneck, realBusinessCapacityConclusionRows]);

  const realBusinessMetricRows = useMemo<ReportMetricMappingRow[]>(() => {
    const valueText = (value: unknown, digits = 2) => {
      if (value === undefined || value === null || value === "") return "-";
      const n = Number(value);
      if (!Number.isFinite(n)) return String(value);
      return digits < 0 ? String(Math.round(n)) : fixedNumber(n, digits);
    };
    const stage = (key: string) => mixedStageRows.find((item) => item.key === key);
    const controlP95 = Math.max(Number(stage("login")?.p95Ms || 0), Number(stage("policy")?.p95Ms || 0));
    const tunnelStage = stage("tunnel_ready");
    const maxStageConcurrency = mixedLoadStageRows.reduce((acc: number, item: any) => Math.max(acc, Number(item.concurrency || 0)), 0);
    const peakConcurrency = Math.max(realBusinessPeakConcurrency, maxStageConcurrency);
    const cap = businessOverviewData.capacity || {};
    const maxBusinessP99 = businessInterfaceRows.reduce((acc: number, item: any) => Math.max(acc, normalizeBusinessP95ForDisplay(Number(item.p99Ms || 0))), 0);
    const encryptedTraffic = Number(businessOverviewData.wgTxMbps || 0) > 0 || Number(businessOverviewData.wgRxMbps || 0) > 0
      ? `TX ${fixedNumber(businessOverviewData.wgTxMbps)} / RX ${fixedNumber(businessOverviewData.wgRxMbps)}`
      : "-";
    const capacityValue = realBusinessCapacityConclusionRows.find((row) => row.key === "capacity")?.value || (mixedBusinessConclusion ? "未形成稳定容量" : "-");
    const hasBusinessAccess = enabledRealBusinessScenarios.some((scenario) => (scenario.steps || []).some((step) => step.enabled && step.action === "business_access"));
    const onlineInterpretation = hasBusinessAccess
      ? "表示业务场景中同时满足在线有效条件的客户端峰值；若要证明产品最大在线用户数，建议使用不含业务访问的在线保持场景复跑。"
      : "表示在线保持场景中同时满足登录、策略、隧道 Ready 和 refresh 条件的客户端峰值，可作为产品在线承载能力候选值。";
    const onlineLimitation = hasBusinessAccess
      ? "业务访问失败可能来自第三方应用或应用链路，不能单独用于否定产品在线能力。"
      : "仍建议结合服务端会话、网关 peer 和 refresh 成功率监控交叉确认。";
    const rows: ReportMetricMappingRow[] = [
      {
        key: "planned-concurrency",
        layer: "压测模型",
        metric: "计划并发用户数",
        value: valueText(peakConcurrency, -1),
        unit: "用户",
        sourceType: "配置值",
        source: "真实业务场景压测模型",
        formula: "固定/权重模型取总并发；阶梯模型取阶段峰值并发",
        interpretation: "本轮计划同时驱动的虚拟用户线程上限，用于校验任务是否按预期施压。",
        limitation: "这是调度目标，不等于服务端真实在线用户。"
      },
      {
        key: "max-active-users",
        layer: "压测模型",
        metric: "最大并发用户数",
        value: valueText(peakConcurrency, -1),
        unit: "用户",
        sourceType: "计算值",
        source: "压测阶段配置 + Agent分片计划",
        formula: "max(阶段并发, 计划峰值并发)",
        interpretation: "压测引擎在同一时间窗口内尝试维持的最大活跃用户规模。",
        limitation: "若 Agent 资源不足或服务端大量超时，实际完成场景会低于该值。"
      },
      {
        key: "max-online-users",
        layer: "客户端/隧道",
        metric: "最大在线用户数",
        value: valueText(mixedBusinessConclusion?.onlineUsers, -1),
        unit: "用户",
        sourceType: "近似采集值",
        source: "mixed summary online_effective_peak / peak_ready_clients",
        formula: "登录成功 + 策略成功 + WireGuard handshake Ready；启用 refresh 时要求 refresh 成功",
        interpretation: onlineInterpretation,
        limitation: onlineLimitation
      },
      {
        key: "capacity-users",
        layer: "容量结论",
        metric: "容量用户数",
        value: capacityValue,
        unit: mixedBusinessConclusion?.pass ? "用户" : "",
        sourceType: "推导值",
        source: "验收阈值 + 本轮压测模型 + 失败场景数",
        formula: "固定/权重模型通过稳定窗口时取本轮并发；阶梯模型取最高通过阶段并发；未通过时不输出容量值",
        interpretation: "代表当前业务场景在验收阈值内可稳定承载的候选用户规模。",
        limitation: "正式容量需要稳定窗口、服务端监控和至少一次复测确认，不能由累计场景数推导。"
      },
      {
        key: "new-connections",
        layer: "业务访问",
        metric: "新建连接数",
        value: valueText(cap.new_business_connections, -1),
        unit: "个",
        sourceType: "采集值",
        source: "business summary capacity.new_business_connections",
        interpretation: "业务访问阶段累计新建的 TCP/TLS 连接数量。",
        limitation: "仅覆盖业务访问执行器可观测连接，不包含控制层 HTTP 连接和服务端内部连接。"
      },
      {
        key: "new-connections-per-sec",
        layer: "业务访问",
        metric: "每秒新建连接数",
        value: valueText(cap.new_business_connections_per_sec),
        unit: "个/s",
        sourceType: "计算值",
        source: "business summary capacity.new_business_connections_per_sec",
        formula: "新建连接数 / 业务执行耗时",
        interpretation: "用于评估业务访问链路的新建连接压力。",
        limitation: "连接复用策略会显著影响该指标，不能直接等同于请求 RPS。"
      },
      {
        key: "max-business-connections",
        layer: "业务访问",
        metric: "最大业务连接数",
        value: valueText(cap.max_business_tcp_tls_connections, -1),
        unit: "个",
        sourceType: "采集值",
        source: "business summary capacity.max_business_tcp_tls_connections",
        interpretation: "业务访问阶段观测到的 TCP/TLS 连接峰值。",
        limitation: "这是执行端口径；服务端连接峰值建议结合网关和应用服务器监控交叉验证。"
      },
      {
        key: "encrypted-throughput",
        layer: "加密隧道",
        metric: "最大加密流量",
        value: encryptedTraffic,
        unit: "Mbps",
        sourceType: "采集值",
        source: "WireGuard 网卡 TX/RX 统计",
        interpretation: "WireGuard 隧道接口侧的加密流量吞吐，用于观察加解密链路压力。",
        limitation: "该值是隧道接口流量，不等同于应用层响应体吞吐；网卡统计不可用时显示为空。"
      },
      {
        key: "business-latency",
        layer: "业务访问",
        metric: "访问应用延时",
        value: `P95 ${valueText(mixedBusinessConclusion?.businessP95)} / P99 ${valueText(maxBusinessP99)}`,
        unit: "ms",
        sourceType: "采集值",
        source: "业务接口请求耗时统计",
        interpretation: "客户端经隧道访问授权应用的端到端 HTTP 延时。",
        limitation: "包含客户端执行器、隧道、网关转发和应用服务耗时，需结合阶段归因定位瓶颈。"
      },
      {
        key: "control-latency",
        layer: "控制层",
        metric: "控制层延时",
        value: valueText(controlP95),
        unit: "ms(P95)",
        sourceType: "采集值",
        source: "登录/策略阶段耗时统计",
        interpretation: "真实业务场景中控制面认证与策略获取的高分位耗时。",
        limitation: "这里只取登录和策略阶段较大 P95；接口级详情需查看控制层结果页。"
      },
      {
        key: "tunnel-ready",
        layer: "客户端/隧道",
        metric: "隧道 Ready 成功数",
        value: `${valueText(tunnelStage?.success, -1)} / ${valueText(Number(tunnelStage?.success || 0) + Number(tunnelStage?.fail || 0), -1)}`,
        unit: "客户端",
        sourceType: "采集值",
        source: "tunnel_ready 阶段结果",
        interpretation: "创建客户端并完成 WireGuard handshake 的数量，是业务访问前置条件。",
        limitation: "Ready 不代表业务应用一定可达，仍需 allowedIps、路由和授权共同满足。"
      },
      {
        key: "business-rps",
        layer: "业务访问",
        metric: "业务 RPS",
        value: valueText(businessOverviewData.rps),
        unit: "req/s",
        sourceType: "计算值",
        source: "业务请求总量 / 业务执行耗时",
        interpretation: "授权应用访问请求吞吐，用于观察业务层承压效果是否持续。",
        limitation: "多场景混跑时是整体 RPS，单接口 RPS 需查看业务层明细。"
      },
      {
        key: "failed-users",
        layer: "结果质量",
        metric: "失败场景数",
        value: valueText(mixedBusinessConclusion?.failedUsers, -1),
        unit: "用户",
        sourceType: "采集值",
        source: "mixed summary failed_users",
        interpretation: "任一关键动作失败的用户场景数量，用于判断容量结论是否可信。",
        limitation: "失败原因需结合瓶颈归因、失败集中位置和原始失败样本继续定位。"
      }
    ];
    return rows;
  }, [businessInterfaceRows, businessOverviewData, enabledRealBusinessScenarios, mixedBusinessConclusion, mixedLoadStageRows, mixedStageRows, realBusinessCapacityConclusionRows, realBusinessPeakConcurrency]);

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
    const csvKeys = new Set(csvVariableNames.map((item) => item.toLowerCase()));
    return activeScenario.steps.map((step, index) => {
      const tpl = model.templates.find((item) => item.id === step.templateId);
      const refs = extractTemplateRefs(tpl?.bodyTemplate || "");
      const produces = (tpl?.extractors || []).map((item) => item.key).filter(Boolean);
      const analysis = analyzeStepConfig(activeScenario, model.templates, step, index, csvVariableNames);
      return {
        key: `${step.alias}-${index}`,
        order: index + 1,
        alias: step.alias,
        template: tpl?.name || step.templateId,
        consumes: refs,
        consumeSources: refs.map((name) => ({
          name,
          source: csvKeys.has(name.toLowerCase())
            ? "csv"
            : (step.variableBindings || []).some((binding) => binding.to === name)
              ? "binding"
              : BUILTIN_VARIABLES.has(name)
                ? "runtime"
                : "context"
        })),
        produces,
        bindings: step.variableBindings || [],
        analysis
      };
    });
  }, [activeScenario, model.templates, csvVariableNames]);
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
  const controlErrorRanking = useMemo(() => {
    const byType = Object.entries(summaryRaw?.error_type_counter || {})
      .map(([name, count]) => ({ key: `type-${name}`, kind: "错误类型", name, count: Number(count || 0) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    const byMsg = Object.entries(summaryRaw?.error_msg_counter || {})
      .map(([name, count]) => ({ key: `msg-${name}`, kind: "错误信息", name, count: Number(count || 0) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    return [...byType, ...byMsg];
  }, [summaryRaw]);
  const controlFailureSamples = useMemo(() => {
    const samples = Array.isArray(summaryRaw?.failure_samples) ? summaryRaw.failure_samples : [];
    const grouped = new Map<string, {
      key: string;
      at: string;
      user: string;
      steps: Set<string>;
      statusCode: number;
      errorType: string;
      errorMsg: string;
      request: string;
      response: string;
      sampleCount: number;
    }>();
    samples.forEach((item: any, index: number) => {
      const statusCode = Number(item.status_code || 0);
      const errorType = String(item.error_type || "-");
      const errorMsg = String(item.error_msg || "-");
      const key = `${statusCode}\u0000${errorType}\u0000${errorMsg}`;
      const step = String(item.step || "-");
      const existing = grouped.get(key);
      if (existing) {
        existing.steps.add(step);
        existing.sampleCount += 1;
        return;
      }
      grouped.set(key, {
        key: `control-failure-${index}`,
        at: item.at || "",
        user: item.user || "",
        steps: new Set([step]),
        statusCode,
        errorType,
        errorMsg,
        request: item.request || "",
        response: item.response || "",
        sampleCount: 1
      });
    });
    return [...grouped.values()]
      .map((item) => ({ ...item, step: [...item.steps].sort().join("、") }))
      .sort((a, b) => b.sampleCount - a.sampleCount || a.errorType.localeCompare(b.errorType));
  }, [summaryRaw]);
  const controlFailureTotal = useMemo(() => (
    failureDetails.reduce((total, item) => total + Number(item.count || 0), 0)
  ), [failureDetails]);
  const controlResultSuggestions = useMemo(() => {
    const out: string[] = [];
    const fail = Number(overallRow?.fail || 0);
    const samples = Number(overallRow?.samples || 0);
    const p95 = Number(overallRow?.p95 || 0);
    if (samples > 0 && fail / samples > 0.05) out.push("错误率超过 5%，建议先查看错误排行榜和失败接口，不要直接扩大并发。");
    if (fail > 0) out.push("当前存在失败请求，P95/P99 已隐藏；请优先按错误排行榜定位失败根因，再看平均响应时间。");
    if (fail <= 0 && p95 > 3000) out.push("P95 超过 3s，建议用阶梯加压复跑，定位从哪个并发台阶开始劣化。");
    if (failureDetails.some((item) => item.errorMsg.includes("preTicket") || item.errorMsg.includes("token"))) out.push("失败信息包含 preTicket/token，优先检查变量绑定、CSV 第一条数据和登录链路提取器。");
    if (failureDetails.some((item) => item.errorType.includes("http") || item.errorMsg.includes("timeout"))) out.push("存在 HTTP/timeout 类错误，建议同时观察 Agent 资源、控制器负载和网络丢包。");
    if (!out.length && samples > 0) out.push("控制层结果暂未发现明显异常，可继续提高并发或切换为三阶段稳态压测。");
    return out;
  }, [failureDetails, overallRow]);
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
    { title: "平均(ms)", dataIndex: "avgMs", width: 120 },
    { title: "P95(ms)", dataIndex: "p95", width: 140, render: (value: number, row: ResultRow) => latencyPercentileText(row, value) },
    { title: "P99(ms)", dataIndex: "p99", width: 140, render: (value: number, row: ResultRow) => latencyPercentileText(row, value) },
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
    { title: "平均(ms)", dataIndex: "avgMs", width: 120 },
    { title: "P95(ms)", dataIndex: "p95", width: 140, render: (value: number, row: LayeredResultRow) => latencyPercentileText(row, value) },
    { title: "P99(ms)", dataIndex: "p99", width: 140, render: (value: number, row: LayeredResultRow) => latencyPercentileText(row, value) },
  ]), []);
  const resizableLayeredResultColumns = useMemo(() => layeredResultColumns.map((column: any, index: number) => {
    const key = String(column.dataIndex || `column-${index}`);
    const width = controlResultColumnWidths[key] || Number(column.width || 180);
    return {
      ...column,
      width,
      onHeaderCell: () => ({
        width,
        onResize: (_event: unknown, data: { size: { width: number } }) => setControlResultColumnWidths((current) => ({ ...current, [key]: Math.max(80, Math.round(data.size.width)) }))
      })
    };
  }), [controlResultColumnWidths, layeredResultColumns]);

  const resultNavKeyBySubView: Record<ResultSubView, NavKey> = {
    scenario: "resultScenario",
    control: "resultControl",
    business: "resultBusiness",
    tunnel: "resultTunnel",
    raw: "resultRaw"
  };
  const resultSubViewByNavKey: Partial<Record<NavKey, ResultSubView>> = {
    resultScenario: "scenario",
    resultControl: "control",
    resultBusiness: "business",
    resultTunnel: "tunnel",
    resultRaw: "raw"
  };
  const selectedNavKey: NavKey =
    view === "run" && runDomain === "env" ? "loadEnv" :
    assetMode === "controlInterfaces" ? "assetControlInterfaces" :
    assetMode === "controlScenarios" ? "assetControlScenarios" :
    assetMode === "businessInterfaces" ? "assetBusinessInterfaces" :
    assetMode === "businessScenarios" ? "assetBusinessScenarios" :
    view === "run" ? `run${runDomain.charAt(0).toUpperCase()}${runDomain.slice(1)}` as NavKey :
    view === "interfaces" ? "assetControlInterfaces" :
    view === "scenario" ? "assetControlScenarios" :
    view === "result" ? resultNavKeyBySubView[resultSubView] :
    view;

  return (
    <div className="page">
      <Card className="top-card" bordered={false}>
          <Space align="center" size={12} wrap>
            <img className="app-brand-logo" src={sdpPerfLogo} alt="SDP 压测工具" />
            <Space align="center" wrap>
              <Title level={3} style={{ margin: 0 }}>SDP 压测工具</Title>
              <Tag color="blue">{APP_VERSION_LABEL}</Tag>
            </Space>
          </Space>
      </Card>

      <Card className="steps-card" bordered={false}>
        <Steps current={{ environment: 0, seed: 1, agents: 2, interfaces: 3, scenario: 3, run: runDomain === "env" ? 2 : 4, result: 5, history: 6, report: 7 }[view]} items={[{ title: "测试环境" }, { title: "铺底数据" }, { title: "压测环境" }, { title: "配置资产" }, { title: "性能测试" }, { title: "测试结果" }, { title: "历史结果" }, { title: "导出报告" }]} />
      </Card>

      <Layout className="tree-layout">
        <Sider width={220} className="tree-sider">
          <Menu
            mode="inline"
            defaultOpenKeys={["prepare", "assets", "performance", "outputs"]}
            selectedKeys={[selectedNavKey]}
            items={[
              {
                key: "prepare",
                label: "测试准备",
                children: [
                  { key: "environment", label: "测试环境" },
                  { key: "seed", label: "铺底数据" },
                  { key: "loadEnv", label: "压测环境" }
                ]
              },
              {
                key: "assets",
                label: "配置资产",
                children: [
                  { key: "assetControlInterfaces", label: "控制层接口库" },
                  { key: "assetControlScenarios", label: "控制层场景库" },
                  { key: "assetBusinessInterfaces", label: "业务接口库" },
                  { key: "assetBusinessScenarios", label: "业务场景库" }
                ]
              },
              {
                key: "performance",
                label: "性能测试",
                children: [
                  { key: "runControl", label: "控制器专项" },
                  { key: "runWireguard", label: "客户端专项" },
                  { key: "runBusiness", label: "业务访问专项" },
                  { key: "runTunnel", label: "网络链路专项" },
                  { key: "runComposite", label: "真实业务场景" }
                ]
              },
              {
                key: "outputs",
                label: "测试结果",
                children: [
                  { key: "resultControl", label: "控制层结果" },
                  { key: "resultBusiness", label: "业务层结果" },
                  { key: "resultTunnel", label: "隧道链路结果" },
                  { key: "resultScenario", label: "真实业务场景结果" },
                  { key: "resultRaw", label: "原始数据" }
                ]
              },
              { key: "history", label: "历史结果" },
              { key: "report", label: "导出报告" }
            ]}
            onClick={(e) => {
              startNavigationTransition(() => {
              const key = e.key as NavKey;
              if (key === "loadEnv") {
                setAssetMode("none");
                setView("run");
                setRunDomain("env");
                return;
              }
              if (key === "assets") {
                setAssetMode("controlInterfaces");
                setView("run");
                setRunDomain("control");
                setControlWorkStep("interfaces");
                return;
              }
              if (key === "assetControlInterfaces") {
                setAssetMode("controlInterfaces");
                setView("run");
                setRunDomain("control");
                setControlWorkStep("interfaces");
                return;
              }
              if (key === "assetControlScenarios") {
                setAssetMode("controlScenarios");
                setView("run");
                setRunDomain("control");
                setControlWorkStep("scenarios");
                return;
              }
              if (key === "assetBusinessInterfaces") {
                setAssetMode("businessInterfaces");
                setView("run");
                setRunDomain("business");
                setBusinessWorkStep("interfaces");
                return;
              }
              if (key === "assetBusinessScenarios") {
                setAssetMode("businessScenarios");
                setView("run");
                setRunDomain("business");
                setBusinessWorkStep("scenarios");
                return;
              }
              if (key === "runControl") {
                setAssetMode("none");
                setView("run");
                setRunDomain("control");
                setControlWorkStep("execution");
                return;
              }
              if (key === "runBusiness") {
                setAssetMode("none");
                setView("run");
                setRunDomain("business");
                setBusinessWorkStep("execution");
                return;
              }
              if (key === "runWireguard") {
                setAssetMode("none");
                setView("run");
                setRunDomain("wireguard");
                return;
              }
              if (key === "runTunnel") {
                setAssetMode("none");
                setView("run");
                setRunDomain("tunnel");
                return;
              }
              if (key === "runComposite") {
                setAssetMode("none");
                setView("run");
                setRunDomain("composite");
                setCompositeWorkStep("scenario");
                return;
              }
              if (resultSubViewByNavKey[key]) {
                setAssetMode("none");
                setView("result");
                setResultSubView(resultSubViewByNavKey[key]!);
                return;
              }
              if (key === "run" && runDomain === "env") {
                setRunDomain("control");
              }
              setAssetMode("none");
              setView(key as ViewKey);
              });
            }}
          />
        </Sider>

        <Content className="tree-content">
          {view === "seed" && (
            <Card bordered={false} title="铺底数据">
              <Space direction="vertical" style={{ width: "100%" }} size={16}>
                <Alert
                  type="info"
                  showIcon
                  message="铺底数据用于压测前创建管理端测试资产，包括用户、4层应用、7层应用、4+7层应用和应用账号绑定。默认参数按常见压测场景给出，通常只需要调整数量、目标地址和认证方式。"
                />
                <Card size="small" title="执行端">
                  <Space direction="vertical" style={{ width: "100%" }} size={12}>
                    <Space wrap>
                      <Select
                        style={{ width: 180 }}
                        value={model.seedData.executionMode}
                        options={[
                          { label: "本地托管 Agent", value: "local" },
                          { label: "指定 Agent", value: "agent" }
                        ]}
                        onChange={(v) => patchSeedData({ executionMode: v, agentId: v === "local" ? "" : model.seedData.agentId })}
                      />
                      {model.seedData.executionMode === "agent" && (
                        <>
                          <Select
                            showSearch
                            style={{ width: 360 }}
                            placeholder="选择在线 Agent"
                            value={model.seedData.agentId || undefined}
                            optionFilterProp="label"
                            options={agents.map((agent) => ({
                              label: `${agentDisplayName(agent)} | ${agent.status || "未知"} | ${agent.base_url}`,
                              value: agent.id,
                              disabled: agent.status !== "online"
                            }))}
                            onChange={(v) => patchSeedData({ agentId: v })}
                          />
                          <Button onClick={fetchAgents}>刷新 Agent</Button>
                        </>
                      )}
                    </Space>
                    <Text type="secondary">铺底任务只访问管理平台接口，默认本地执行即可；只有本机无法访问管理平台时，再选择能访问该地址的 Agent。</Text>
                  </Space>
                </Card>
                <Card size="small" title="管理端认证">
                  <Space direction="vertical" style={{ width: "100%" }} size={12}>
                    <Space wrap>
                      <Input addonBefore="管理平台地址" value={model.seedData.adminBaseUrl} style={{ width: 420 }} onChange={(e) => patchSeedData({ adminBaseUrl: e.target.value })} />
                      <Button onClick={() => patchSeedData({ adminBaseUrl: DEFAULT_SEED_ADMIN_BASE_URL })}>使用默认管理平台</Button>
                      <Button onClick={applyEnvironmentToSeedData}>使用测试环境地址</Button>
                      <Select
                        style={{ width: 180 }}
                        value={model.seedData.authMode}
                        options={[
                          { label: "账号密码", value: "password" },
                          { label: "Bearer Token", value: "token" }
                        ]}
                        onChange={(v) => patchSeedData({ authMode: v })}
                      />
                    </Space>
                    {model.seedData.authMode === "password" ? (
                      <Space wrap>
                        <Input addonBefore="管理员账号" value={model.seedData.adminUsername} style={{ width: 260 }} onChange={(e) => patchSeedData({ adminUsername: e.target.value })} />
                        <Input.Password addonBefore="管理员密码" value={model.seedData.adminPassword} style={{ width: 320 }} onChange={(e) => patchSeedData({ adminPassword: e.target.value })} />
                        <Input addonBefore="OAuth Basic" value={model.seedData.oauthBasic} style={{ width: 300 }} onChange={(e) => patchSeedData({ oauthBasic: e.target.value })} />
                        <Input addonBefore="randomStr" placeholder="图形验证码 randomStr，可空" value={model.seedData.loginRandomStr} style={{ width: 300 }} onChange={(e) => patchSeedData({ loginRandomStr: e.target.value })} />
                        <Input addonBefore="验证码" placeholder="图形验证码 code，可空" value={model.seedData.loginCode} style={{ width: 260 }} onChange={(e) => patchSeedData({ loginCode: e.target.value })} />
                        <Input addonBefore="验证码令牌" placeholder="captchaToken，可空" value={model.seedData.captchaToken} style={{ width: 360 }} onChange={(e) => patchSeedData({ captchaToken: e.target.value })} />
                        <Text type="secondary">账密登录会按管理端前端 JS 加密；若开启图形验证码，填 randomStr/code；若开启二次验证，可改用 Bearer Token。</Text>
                      </Space>
                    ) : (
                      <Input.TextArea
                        rows={3}
                        value={model.seedData.accessToken}
                        placeholder="粘贴请求标头 Authorization 的完整值，例如 Bearer xxxxxx"
                        onChange={(e) => patchSeedData({ accessToken: e.target.value })}
                      />
                    )}
                  </Space>
                </Card>
                <Card size="small" title="用户铺底">
                  <Space direction="vertical" style={{ width: "100%" }} size={10}>
                    <Space wrap>
                      <Checkbox checked={model.seedData.cleanupBeforeCreate} onChange={(e) => patchSeedData({ cleanupBeforeCreate: e.target.checked })}>执行前清理同前缀资产</Checkbox>
                      <Text type="secondary">会按用户组前缀、应用名前缀、用户名前缀查找并删除历史铺底数据。</Text>
                    </Space>
                    <Space wrap>
                      <Checkbox checked={model.seedData.cleanupDevices} onChange={(e) => patchSeedData({ cleanupDevices: e.target.checked })}>清理用户绑定设备</Checkbox>
                      <Tag color={extractCsvDeviceFingerprints(csvContent).length ? "green" : "orange"}>CSV设备指纹 {extractCsvDeviceFingerprints(csvContent).length} 个</Tag>
                      <Text type="secondary">优先按 CSV 中 devFp/devId 精确清理；CSV 无设备指纹时才按用户名前缀兜底清理。</Text>
                    </Space>
                    <Space wrap>
                    <Checkbox checked={model.seedData.createUserGroup} onChange={(e) => patchSeedData({ createUserGroup: e.target.checked })}>创建用户组</Checkbox>
                    <Input addonBefore="用户组前缀" value={model.seedData.userGroupNamePrefix} style={{ width: 300 }} onChange={(e) => patchSeedData({ userGroupNamePrefix: e.target.value })} />
                    <Input addonBefore="已有用户组ID" value={model.seedData.userGroupId} style={{ width: 300 }} onChange={(e) => patchSeedData({ userGroupId: e.target.value })} />
                    <Input addonBefore="部门ID" value={model.seedData.deptId} style={{ width: 320 }} onChange={(e) => patchSeedData({ deptId: e.target.value })} />
                    <InputNumber addonBefore="用户数" min={1} value={model.seedData.userCount} style={{ width: 180 }} onChange={(v) => patchSeedData({ userCount: Number(v) || 1 })} />
                    <Input addonBefore="用户名前缀" value={model.seedData.usernamePrefix} style={{ width: 240 }} onChange={(e) => patchSeedData({ usernamePrefix: e.target.value })} />
                    <Input.Password addonBefore="用户初始密码" value={model.seedData.userPassword} style={{ width: 300 }} onChange={(e) => patchSeedData({ userPassword: e.target.value })} />
                    </Space>
                  </Space>
                </Card>
                <Card size="small" title="应用铺底">
                  <Space direction="vertical" style={{ width: "100%" }} size={12}>
                    <Space wrap>
                      <Select
                        mode="multiple"
                        style={{ width: 320 }}
                        value={model.seedData.appTypes}
                        options={[
                          { label: "4层应用", value: "l4" },
                          { label: "7层应用", value: "l7" },
                          { label: "4+7层应用", value: "l4_l7" }
                        ]}
                        onChange={(v) => patchSeedData({ appTypes: v as Array<"l4" | "l7" | "l4_l7"> })}
                      />
                      <InputNumber addonBefore="每类应用数" min={1} value={model.seedData.appCount} style={{ width: 180 }} onChange={(v) => patchSeedData({ appCount: Number(v) || 1 })} />
                      <Input addonBefore="应用名前缀" value={model.seedData.appNamePrefix} style={{ width: 280 }} onChange={(e) => patchSeedData({ appNamePrefix: e.target.value })} />
                    </Space>
                    <Space wrap>
                      <Input addonBefore="应用目标起始IP" value={model.seedData.targetIp} style={{ width: 280 }} onChange={(e) => patchSeedData({ targetIp: e.target.value })} />
                      <Input addonBefore="7层目标域名" value={model.seedData.targetDomain} style={{ width: 300 }} onChange={(e) => patchSeedData({ targetDomain: e.target.value })} />
                      <InputNumber addonBefore="起始端口" min={1} value={model.seedData.targetPortStart} style={{ width: 180 }} onChange={(v) => patchSeedData({ targetPortStart: Number(v) || 1 })} />
                      <InputNumber addonBefore="结束端口" min={1} value={model.seedData.targetPortEnd} style={{ width: 180 }} onChange={(v) => patchSeedData({ targetPortEnd: Number(v) || 1 })} />
                      <Input addonBefore="接入区域ID" value={model.seedData.appCenterId} style={{ width: 300 }} onChange={(e) => patchSeedData({ appCenterId: e.target.value })} />
                      <Input addonBefore="应用标签ID" value={model.seedData.appLabelId} style={{ width: 300 }} onChange={(e) => patchSeedData({ appLabelId: e.target.value })} />
                      <Input addonBefore="网关虚拟IP" value={model.seedData.gatewayVip} style={{ width: 260 }} onChange={(e) => patchSeedData({ gatewayVip: e.target.value })} />
                    </Space>
                    <Text type="secondary">7层和 4+7层应用的目标域名需要管理平台可解析；测试环境没有 DNS 时可先填写目标 IP。</Text>
                  </Space>
                </Card>
                <Card size="small" title="应用账号绑定">
                  <Space wrap>
                    <Checkbox checked={model.seedData.bindAppAccount} onChange={(e) => patchSeedData({ bindAppAccount: e.target.checked })}>创建应用账号绑定</Checkbox>
                    <Input addonBefore="应用账号" value={model.seedData.appAccountUsername} style={{ width: 260 }} onChange={(e) => patchSeedData({ appAccountUsername: e.target.value })} />
                    <Input.Password addonBefore="应用账号密码" value={model.seedData.appAccountPassword} style={{ width: 320 }} onChange={(e) => patchSeedData({ appAccountPassword: e.target.value })} />
                  </Space>
                </Card>
                <Card size="small" title="用户应用授权">
                  <Space direction="vertical" style={{ width: "100%" }} size={10}>
                    <Space wrap>
                      <Checkbox checked={model.seedData.authorizeApps} onChange={(e) => patchSeedData({ authorizeApps: e.target.checked })}>自动授权本次用户访问本次应用</Checkbox>
                      <Input addonBefore="授权开始" placeholder="留空默认执行当天 00:00:00" value={model.seedData.authValidStart} style={{ width: 330 }} onChange={(e) => patchSeedData({ authValidStart: e.target.value })} />
                      <Input addonBefore="授权结束" placeholder="留空长期有效" value={model.seedData.authValidEnd} style={{ width: 300 }} onChange={(e) => patchSeedData({ authValidEnd: e.target.value })} />
                    </Space>
                    <Text type="secondary">铺底数据阶段只负责创建测试资产并完成可压测授权；失败原因会在执行结果中直接显示，详细资产写入输出文件。</Text>
                  </Space>
                </Card>
                <Card size="small" title="执行控制">
                  <Space wrap style={{ width: "100%", marginBottom: 12 }}>
                    <Button type="primary" loading={seedRunning} onClick={() => startSeedDataJob()}>执行铺底任务</Button>
                    <Button danger disabled={seedRunning} onClick={() => startSeedDataJob("cleanup")}>仅清理资产</Button>
                    <Button danger disabled={!seedRunning || !seedJobId} onClick={stopSeedDataJob}>停止任务</Button>
                    <Button onClick={() => downloadText("seed-plan.json", stringifyPretty(model.seedData), "application/json;charset=utf-8")}>导出页面配置</Button>
                    <Button onClick={() => downloadText("seed-loader-config.json", stringifyPretty(createSeedLoaderConfig()), "application/json;charset=utf-8")}>导出执行配置</Button>
                    <Button disabled={!seedSummaryUsersCsv()} onClick={() => downloadText("seed-users-control.csv", seedSummaryUsersCsv(), "text/csv;charset=utf-8")}>导出压测CSV</Button>
                    <Button type="default" disabled={!seedSummaryUsersCsv()} onClick={applySeedUsersToEnvironment}>应用到测试环境</Button>
                  </Space>
                  <Alert
                    type="info"
                    showIcon
                    message="铺底任务会通过本地托管 Agent 调用 seed-loader 执行。"
                    description="执行前清理会先删除同前缀资产再创建；仅清理资产只删除同前缀用户组、应用和用户。输出 summary.json、seed_users.csv、seed_users_assets.csv、seed_apps.jsonl、seed_bindings.jsonl 和 seed_authorizations.jsonl。"
                  />
                  <Collapse
                    style={{ marginTop: 12 }}
                    size="small"
                    items={[{
                      key: "seed-plan-preview",
                      label: "执行计划预览",
                      children: <Input.TextArea rows={12} readOnly value={stringifyPretty(seedPlanPreview())} />
                    }]}
                  />
                  {(seedJobId || seedLog.length > 0 || seedSummaryRaw) && (
                    <Card size="small" title="执行结果" style={{ marginTop: 12 }}>
                      <Space direction="vertical" style={{ width: "100%" }} size={12}>
                        <Space wrap>
                          <Tag color={seedPhase === "done" ? "success" : seedPhase === "failed" ? "error" : seedRunning ? "processing" : "default"}>{seedPhase}</Tag>
                          {seedSummaryRaw && <Text>用户 {Array.isArray(seedSummaryRaw.users) ? seedSummaryRaw.users.length : 0} / 应用 {Array.isArray(seedSummaryRaw.apps) ? seedSummaryRaw.apps.length : 0} / 绑定 {Array.isArray(seedSummaryRaw.bindings) ? seedSummaryRaw.bindings.length : 0} / 授权 {Array.isArray(seedSummaryRaw.authorizations) ? seedSummaryRaw.authorizations.length : 0}</Text>}
                          {seedJobId && <Text copyable>任务ID: {seedJobId}</Text>}
                          {seedAgentBaseUrl && <Text copyable>Agent: {seedAgentBaseUrl}</Text>}
                          {seedOutputDir && <Text copyable>输出目录: {displayPath(seedOutputDir)}</Text>}
                        </Space>
                        {Array.isArray(seedSummaryRaw?.errors) && seedSummaryRaw.errors.length ? (
                          <Alert
                            type="error"
                            showIcon
                            message="铺底任务失败原因"
                            description={
                              <Space direction="vertical">
                                {seedSummaryRaw.errors.map((item: string, index: number) => <Text key={index} type="danger">{item}</Text>)}
                                {seedSummaryRaw.errors.some((item: string) => /auth failed|access_token|token/i.test(item)) ? (
                                  <Text type="secondary">如果管理端账号密码登录需要验证码，请填写 randomStr/code 或 captchaToken；二次校验场景建议切换为 Bearer Token。</Text>
                                ) : null}
                              </Space>
                            }
                          />
                        ) : null}
                        <Collapse
                          size="small"
                          items={[{
                            key: "seed-log",
                            label: "执行日志",
                            children: <Input.TextArea rows={8} readOnly value={seedLog.join("\n")} placeholder="铺底任务日志会显示在这里" />
                          }, {
                            key: "seed-summary",
                            label: "summary.json",
                            children: seedSummaryRaw ? <Input.TextArea rows={12} readOnly value={stringifyPretty(seedSummaryRaw)} /> : <Text type="secondary">暂无 summary</Text>
                          }]}
                        />
                      </Space>
                    </Card>
                  )}
                </Card>
              </Space>
            </Card>
          )}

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
                    <InputNumber addonBefore="日志拉取频率(s)" min={1} value={model.run.remotePullSec} style={{ width: 210 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, remotePullSec: Number(v) || 5 }, environment: { ...model.environment, remotePullSec: Number(v) || 5 } })} />
                  </Space>
                </Card>
                <Card size="small" title="账号与数据">
                  <Space wrap>
                    <Input addonBefore="CSV路径" value={getEffectiveCsvInput().content ? getEffectiveCsvInput().name : activeEnvironment.csvPath} style={{ width: 420 }} onChange={(e) => updateEnvironmentCsvPath(e.target.value)} />
                    <Button onClick={() => csvInputRef.current?.click()}>上传CSV</Button>
                    {getEffectiveCsvInput().content ? <Button onClick={() => clearUploadedCsvCache(true)}>使用路径读取</Button> : null}
                    <input ref={csvInputRef} type="file" accept=".csv,text/csv" style={{ display: "none" }} onChange={(e) => readCsvForRemote(e.target.files?.[0])} />
                    <Checkbox checked={activeEnvironment.tlsInsecure} onChange={(e) => patchEnvironment({ tlsInsecure: e.target.checked })}>跳过 TLS 校验</Checkbox>
                    <Text type="secondary">
                      {getEffectiveCsvInput().content
                        ? `当前使用已上传内容: ${getEffectiveCsvInput().name || "CSV"}，调试和压测都会优先使用该内容`
                        : activeEnvironment.csvPath
                          ? "当前使用执行端路径读取，调试和压测启动时会读取该路径文件"
                          : "未配置CSV"}
                    </Text>
                  </Space>
                  <Card size="small" title="CSV字段体检" style={{ marginTop: 12 }}>
                    <Space direction="vertical" style={{ width: "100%" }} size={8}>
                      <Space wrap>
                        <Tag color={csvInspection.mode === "content" ? "green" : csvInspection.mode === "preview" ? "cyan" : "blue"}>
                          {csvInspection.mode === "content" ? "上传内容" : csvInspection.mode === "preview" ? "路径预览" : "路径模式"}
                        </Tag>
                        <Text>期望字段: {csvInspection.required.length ? csvInspection.required.join(", ") : "当前场景未发现必须 CSV 字段"}</Text>
                        {csvInspection.mode !== "path" && <Text>数据行: <Text strong>{csvInspection.rowCount}</Text></Text>}
                      </Space>
                      {csvInspection.mode === "path" ? (
                        <Alert type="info" showIcon message={csvInspection.previewError ? `当前配置了 CSV 路径，但页面读取本机预览失败: ${csvInspection.previewError}` : "当前仅配置了 CSV 路径，页面无法读取执行端文件内容；压测启动时会在 Agent 上读取该路径。建议团队协作时优先上传 CSV，便于调试和字段体检。"} />
                      ) : csvInspection.missing.length ? (
                        <Alert type="error" showIcon message={`缺失字段: ${csvInspection.missing.join(", ")}`} description="这些字段被当前控制层场景引用，缺失后调试或压测大概率会出现空变量。" />
                      ) : csvInspection.emptyInFirstRow.length ? (
                        <Alert type="warning" showIcon message={`首行样本存在空字段: ${csvInspection.emptyInFirstRow.join(", ")}`} description="字段存在但第一条调试数据为空，接口调试通常只请求第一条数据，请先修正样本。" />
                      ) : csvInspection.mode === "preview" ? (
                        <Alert type="success" showIcon message="已从本机 CSV 路径读取字段预览，变量流会按该表头识别 CSV 来源；远程 Agent 执行仍以配置路径读取完整 CSV。" />
                      ) : (
                        <Alert type="success" showIcon message="CSV字段满足当前控制层场景调试和压测要求" />
                      )}
                    </Space>
                  </Card>
                </Card>
                <Space>
                  <Button type="primary" onClick={applyEnvironmentToExecution}>应用到执行配置</Button>
                  <Button onClick={() => setView("seed")}>下一步：铺底数据</Button>
                  <Button onClick={() => { setView("run"); setRunDomain("env"); }}>跳到压测环境</Button>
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
                description="接口编辑页的调试会默认使用当前测试环境 CSV 的第一条账号数据，请求一次；场景步骤调试会按上游依赖执行到当前步骤。不同项目或不同服务地址时，请先到“测试环境”中修改。"
              />
              <Space style={{ marginBottom: 12 }} wrap>
                <Button type="primary" onClick={createInterfaceTemplate}>新增接口</Button>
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
                description="场景调试会按当前场景顺序执行上游接口，自动提取 preTicket、token 等变量，再执行当前步骤。调试账号来自测试环境配置的 CSV 或性能测试中已上传的 CSV。"
              />
              <Space style={{ marginBottom: 12 }} wrap>
                <Select style={{ width: 240 }} value={model.activeScenarioId} options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))} onChange={(v) => patchModel({ ...model, activeScenarioId: v })} />
                <Input addonBefore="场景名称" style={{ width: 300 }} value={activeScenario?.name || ""} onChange={(e) => activeScenario && patchScenario({ ...activeScenario, name: e.target.value })} />
                <Input style={{ width: 140 }} placeholder="新场景" value={newScenarioName} onChange={(e) => setNewScenarioName(e.target.value)} />
                <Button onClick={() => createScenario("")}>创建场景</Button>
                <Button onClick={() => downloadText(`${activeScenario?.name || "scenario"}.json`, JSON.stringify(activeScenario, null, 2), "application/json")}>导出场景</Button>
              </Space>
              <Space style={{ marginBottom: 12 }} wrap>
                <Select style={{ width: 460 }} placeholder="从接口库选择接口" value={newStepTemplateId || undefined} options={model.templates.map((t) => ({ label: `${t.name} ${t.method} ${t.path}`, value: t.id }))} onChange={setNewStepTemplateId} />
                <Button type="primary" onClick={addStepToScenario}>添加到当前场景</Button>
              </Space>
              <Card size="small" title="变量流视图" style={{ marginBottom: 12 }}>
                <Space direction="vertical" style={{ width: "100%", marginBottom: 12 }} size={8}>
                  {variableFlowRows.some((row: any) => row.analysis.missingRefs?.length) ? (
                    <Alert type="error" showIcon message={`当前场景存在缺失变量: ${uniqueStrings(variableFlowRows.flatMap((row: any) => row.analysis.missingRefs || [])).join(", ")}`} />
                  ) : variableFlowRows.some((row: any) => row.analysis.unboundRefs?.length) ? (
                    <Alert type="warning" showIcon message={`建议显式绑定上游变量: ${uniqueStrings(variableFlowRows.flatMap((row: any) => row.analysis.unboundRefs || [])).join(", ")}`} />
                  ) : (
                    <Alert type="success" showIcon message="当前场景变量链路检查通过" />
                  )}
                  {csvInspection.mode !== "path" && csvInspection.missing.length ? (
                    <Alert type="error" showIcon message={`当前 CSV 缺少场景依赖字段: ${csvInspection.missing.join(", ")}`} />
                  ) : null}
                </Space>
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
                      render: (_, row: any) => row.consumeSources?.length ? row.consumeSources.map((item: { name: string; source: string }) => (
                        <Tag
                          key={item.name}
                          color={item.source === "csv" ? "blue" : item.source === "binding" ? "green" : item.source === "runtime" ? "purple" : undefined}
                        >
                          {item.name}{item.source === "csv" ? " CSV" : item.source === "binding" ? " 绑定" : item.source === "runtime" ? " 运行时" : ""}
                        </Tag>
                      )) : <Text type="secondary">无</Text>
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
                {runDomain === "env" && (
                  <Card
                    size="small"
                    title={<SectionTitle title="压测环境" help="压测环境用于管理远程 Agent、确认节点在线状态、版本、namespace/WireGuard 能力、iperf3 能力，并配置多 Agent 分压比例。" />}
                  >
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <div className="agent-summary-grid">
                        <Card size="small" className="metric-card">
                          <Text type="secondary">在线节点</Text>
                          <div>{agents.filter((agent) => agent.status === "online").length}/{agents.length}</div>
                        </Card>
                        <Card size="small" className="metric-card">
                          <Text type="secondary">版本达标</Text>
                          <div>{agents.filter((agent) => agentUpdateState(agent).status === "latest").length}/{agents.length}</div>
                        </Card>
                        <Card size="small" className="metric-card">
                          <Text type="secondary">多 WG 能力</Text>
                          <div>{agents.filter((agent) => agent.namespace_mode).length}/{agents.length}</div>
                        </Card>
                        <Card size="small" className="metric-card">
                          <Text type="secondary">iperf3 可用</Text>
                          <div>{agents.filter((agent) => agent.iperf3_available).length}/{agents.length}</div>
                        </Card>
                      </div>
                      <Space className="agent-toolbar" wrap>
                        <Input addonBefore="Agent地址" placeholder="http://192.168.91.201:18080" value={agentBaseUrl} style={{ width: 360 }} onChange={(e) => setAgentBaseUrl(e.target.value)} />
                        <Input addonBefore="名称" placeholder="可选" value={agentName} style={{ width: 220 }} onChange={(e) => setAgentName(e.target.value)} />
                        <Input.Password addonBefore="Token" placeholder="可选；与安全安装命令保持一致" value={agentToken} style={{ width: 320 }} onChange={(e) => setAgentToken(e.target.value)} />
                        <Button type="primary" onClick={saveManualAgent}>保存并探测</Button>
                        <Button onClick={fetchAgents}>刷新 Agent</Button>
                        <Button loading={runtimeCheckLoading} onClick={runRuntimeCheck}>环境自检</Button>
                        <Button onClick={showInstallCommand}>Agent手册</Button>
                        <Button onClick={copyInstallCommand}>复制安装/更新命令</Button>
                      </Space>
                      {renderSSHManagedAgentPanel()}
                      <Table
                        rowKey="id"
                        dataSource={agents}
                        rowClassName={(agent: Agent) => agent.status === "online" ? "agent-row-online" : "agent-row-offline"}
                        tableLayout="fixed"
                        className="agent-table"
                        scroll={{ x: 1180 }}
                        pagination={{ pageSize: 8 }}
                        columns={[
                          {
                            title: "节点",
                            width: 330,
                            render: (_, agent: Agent) => (
                              <Space direction="vertical" size={2} style={{ width: "100%" }}>
                                <Space size={6} wrap>
                                  <Input
                                    size="small"
                                    style={{ width: 190 }}
                                    defaultValue={agent.display_name || ""}
                                    placeholder={agentHostName(agent) || "默认使用节点IP"}
                                    onPressEnter={(e) => saveAgentDisplayName(agent, e.currentTarget.value)}
                                    onBlur={(e) => saveAgentDisplayName(agent, e.currentTarget.value)}
                                  />
                                  {agentStatusTag(agent.status)}
                                  {agent.transport === "ssh_tunnel" ? <Tag color="geekblue">SSH托管</Tag> : null}
                                  {agent.auth_token ? <Tag color="blue">Token</Tag> : <Tag>无Token</Tag>}
                                </Space>
                                <Text type="secondary" ellipsis>显示名: {agentDisplayName(agent)}</Text>
                                <Text type="secondary" ellipsis>{agent.base_url || "-"}</Text>
                                <Text type="secondary" ellipsis>ID: {agent.id || "-"}</Text>
                              </Space>
                            )
                          },
                          {
                            title: "版本",
                            dataIndex: "version",
                            width: 210,
                            render: (_: unknown, agent: Agent) => {
                              const state = agentUpdateState(agent);
                              return (
                                <Space direction="vertical" size={1}>
                                  <Tag color={state.color}>{state.status === "latest" ? (agent.version || state.label) : `${agent.version || "版本未知"} (${state.label})`}</Tag>
                                  <Tooltip title={agent.bundle_revision || "远端尚未上报构建清单"}><Text type="secondary" ellipsis style={{ maxWidth: 190 }}>{agentBuildRevisionLabel(agent)}</Text></Tooltip>
                                </Space>
                              );
                            }
                          },
                          {
                            title: "资源 / 任务",
                            width: 150,
                            render: (_, agent: Agent) => (
                              <Space direction="vertical" size={2}>
                                <Text>{agentResourceText(agent)}</Text>
                                <Text type="secondary">任务 {agent.jobs_running || 0}/{agent.jobs_total || 0}</Text>
                              </Space>
                            )
                          },
                          {
                            title: "能力",
                            width: 360,
                            render: (_, agent: Agent) => (
                              <Space direction="vertical" size={4} style={{ width: "100%" }}>
                                <Space size={4} wrap>
                                  {capabilityTag(agent.business_loader, "business", "business缺失")}
                                  {capabilityTag(agent.wg_loader, "wg-loader", "wg-loader缺失", true)}
                                  {capabilityTag(agent.namespace_mode, "多WG", "多WG未就绪", true)}
                                  {capabilityTag(agent.iperf3_available, "iperf3", "iperf3不可用")}
                                </Space>
                                {agent.iperf3_available ? (
                                  <Text type="secondary" ellipsis>{agent.iperf3_version || "iperf3 可用"} | {agent.iperf3_source || agent.iperf3_path || "-"}</Text>
                                ) : (
                                  <Text type="danger" ellipsis>{agent.iperf3_error || "iperf3 不可用"}</Text>
                                )}
                              </Space>
                            )
                          },
                          {
                            title: "最近状态",
                            width: 190,
                            render: (_, agent: Agent) => (
                              <Space direction="vertical" size={2}>
                                <Text type={agent.last_error ? "danger" : "secondary"} ellipsis style={{ maxWidth: 170 }}>{agent.last_error || "无错误"}</Text>
                                <Text type="secondary">{agent.last_seen ? new Date(agent.last_seen).toLocaleString() : "-"}</Text>
                              </Space>
                            )
                          },
                          {
                            title: "操作",
                            width: 190,
                            fixed: "right",
                            render: (_, agent: Agent) => (
                              <Space direction="vertical" size={4}>
                                <Button size="small" onClick={() => updateRemoteAgent(agent)} disabled={agentUpdateState(agent).status === "latest"}>更新</Button>
                                <Button size="small" onClick={() => diagnoseAgent(agent)}>诊断</Button>
                                <Button size="small" onClick={() => showAgentRuntimeInfo(agent)}>运行信息</Button>
                                {agent.transport === "ssh_tunnel" ? <Button size="small" onClick={() => disconnectSSHAgent(agent)}>断开隧道</Button> : null}
                                <Button danger size="small" onClick={() => deleteAgent(agent)}>删除</Button>
                              </Space>
                            )
                          }
                        ]}
                      />
                    </Space>
                  </Card>
                )}
                {runDomain === "composite" && (
                  <Card
                    size="small"
                    title={<SectionTitle title="真实业务仿真压测" help="面向业务场景配置：选择虚拟用户要完成的动作链、压测模型、场景组合和验收标准。控制层、客户端、业务访问和清理动作都作为场景节点按顺序或调度策略执行。" />}
                  >
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <Tabs
                        activeKey={compositeWorkStep}
                        onChange={(key) => setCompositeWorkStep(key as CompositeWorkStep)}
                        items={[
                          { key: "scenario", label: <RunDomainLabel title="业务场景" desc="用户要做什么" /> },
                          { key: "load", label: <RunDomainLabel title="压测模型" desc="多少用户跑多久" /> },
                          { key: "acceptance", label: <RunDomainLabel title="验收标准" desc="什么算通过" /> },
                          { key: "status", label: <RunDomainLabel title="执行" desc="启动/停止/日志" /> }
                        ]}
                      />
                      {compositeWorkStep === "scenario" && (
                        <Space direction="vertical" style={{ width: "100%" }} size={10}>
                          <Space wrap align="center">
                            <Button size="small" onClick={addRealBusinessScenario}>新增场景</Button>
                            <Button size="small" onClick={duplicateRealBusinessScenario} disabled={!activeRealBusinessScenario}>复制场景</Button>
                            <Button size="small" type="primary" onClick={() => addRealBusinessStep("login")}>添加动作</Button>
                            <Button size="small" onClick={convertRealBusinessStepsToFlow} disabled={!activeRealBusinessScenario || Boolean(activeRealBusinessScenario.flow)}>生成流程树</Button>
                            <Button size="small" onClick={clearRealBusinessFlow} disabled={!activeRealBusinessScenario?.flow}>恢复步骤表执行</Button>
                            <Button size="small" danger onClick={() => activeRealBusinessScenario && deleteRealBusinessScenario(activeRealBusinessScenario.id)} disabled={!activeRealBusinessScenario || model.realBusiness.scenarios.length <= 1}>删除场景</Button>
                          </Space>
                          <Space wrap align="start">
                            <Select
                              style={{ width: 280 }}
                              value={activeRealBusinessScenario?.id}
                              options={model.realBusiness.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))}
                              onChange={(v) => patchRealBusiness({ activeScenarioId: v })}
                            />
                            <Input
                              addonBefore="场景名称"
                              style={{ width: 360 }}
                              value={activeRealBusinessScenario?.name}
                              onChange={(e) => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { name: e.target.value })}
                            />
                            <Select
                              style={{ width: 180 }}
                              value={activeRealBusinessScenario?.mode || "transactional"}
                              options={REAL_BUSINESS_JOURNEY_MODE_OPTIONS}
                              onChange={(v) => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { mode: v as RealBusinessScenario["mode"] })}
                            />
                            <Checkbox
                              checked={Boolean(activeRealBusinessScenario?.enabled)}
                              onChange={(e) => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { enabled: e.target.checked })}
                            >
                              参与压测
                            </Checkbox>
                          </Space>
                          <Card size="small" title="流程树编排">
                          {activeRealBusinessScenario?.flow ? (
                            <>
                              <Text type="secondary">当前流程：{activeRealBusinessScenario.flow.name}</Text>
                              <Space wrap style={{ marginBottom: 10 }}>
                                <Button size="small" onClick={() => addRealBusinessFlowNode("action")}>添加动作</Button>
                                <Button size="small" onClick={() => addRealBusinessFlowNode("loop")}>添加循环</Button>
                                <Button size="small" onClick={() => addRealBusinessFlowNode("random")}>添加随机分支</Button>
                                <Button size="small" onClick={() => addRealBusinessFlowNode("condition")}>添加条件</Button>
                                <Button size="small" onClick={() => addRealBusinessFlowNode("wait")}>添加等待</Button>
                                <Button size="small" disabled={!selectedRealBusinessFlowNode} onClick={() => moveRealBusinessFlowNode(-1)}>上移</Button>
                                <Button size="small" disabled={!selectedRealBusinessFlowNode} onClick={() => moveRealBusinessFlowNode(1)}>下移</Button>
                                <Button size="small" danger disabled={!selectedRealBusinessFlowNode || selectedRealBusinessFlowNode === activeRealBusinessScenario.flow.id} onClick={deleteRealBusinessFlowNode}>删除节点</Button>
                              </Space>
                              <div className="flow-editor-layout">
                                <section className="flow-editor-tree" aria-label="流程树">
                                  <Text strong>流程结构</Text>
                                  <Tree defaultExpandAll blockNode selectedKeys={selectedRealBusinessFlowNode ? [selectedRealBusinessFlowNode] : []} onSelect={(keys) => setSelectedRealBusinessFlowNode(String(keys[0] || ""))} treeData={flowTreeData(activeRealBusinessScenario.flow)} />
                                </section>
                                {(() => {
                                  const selected = findFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode);
                                  return <section className="flow-editor-properties" aria-label="节点属性">
                                    <Text strong>节点属性</Text>
                                    {selected ? <Space direction="vertical" style={{ width: "100%" }} size={8}>
                                      <Input addonBefore="名称" value={selected.name} onChange={(event) => patchSelectedRealBusinessFlowNode({ name: event.target.value })} placeholder="节点名称" />
                                      <Select value={selected.kind} options={FLOW_NODE_KIND_OPTIONS} onChange={(kind) => patchSelectedRealBusinessFlowNode({ kind: kind as RealBusinessFlowNode["kind"] })} />
                                      <Switch checked={selected.enabled} checkedChildren="启用" unCheckedChildren="禁用" onChange={(enabled) => patchSelectedRealBusinessFlowNode({ enabled })} />
                                      {selected.kind === "condition" ? <Input addonBefore="条件" value={selected.condition || ""} onChange={(event) => patchSelectedRealBusinessFlowNode({ condition: event.target.value })} placeholder="变量名 == 值" /> : null}
                                      {selected.kind === "wait" ? <InputNumber min={0} value={selected.waitSec || 0} onChange={(waitSec) => patchSelectedRealBusinessFlowNode({ waitSec: Number(waitSec || 0) })} addonAfter="秒" /> : null}
                                      {selected.kind === "loop" ? <InputNumber min={1} value={selected.loop?.count || 1} onChange={(count) => patchSelectedRealBusinessFlowNode({ loop: { ...selected.loop, count: Number(count || 1) } })} addonAfter="轮" /> : null}
                                    </Space> : <Text type="secondary">从左侧选择一个节点以编辑属性。</Text>}
                                  </section>;
                                })()}
                              </div>
                              <Collapse
                                className="flow-json-collapse"
                                size="small"
                                items={[{ key: "json", label: "高级配置（JSON）", children: <Input.TextArea key={activeRealBusinessScenario.flow.id} autoSize={{ minRows: 12, maxRows: 28 }} defaultValue={JSON.stringify(activeRealBusinessScenario.flow, null, 2)} onBlur={(event) => updateRealBusinessFlowJSON(event.target.value)} /> }]}
                              />
                            </>
                          ) : (
                            <Space direction="vertical" style={{ width: "100%" }} size={8}>
                              <Text type="secondary">流程树可组合动作、循环、随机分支、条件、等待和清理节点。</Text>
                              <Space wrap>
                                <Button type="primary" onClick={createEmptyRealBusinessFlow} disabled={!activeRealBusinessScenario}>新建流程树</Button>
                                <Button onClick={convertRealBusinessStepsToFlow} disabled={!activeRealBusinessScenario}>从现有动作生成</Button>
                              </Space>
                            </Space>
                          )}
                          </Card>
                          <Table
                            size="small"
                            rowKey="id"
                            pagination={false}
                            dataSource={activeRealBusinessScenario?.steps || []}
                            columns={[
                              {
                                title: "启用",
                                width: 72,
                                render: (_, step: RealBusinessScenarioStep) => (
                                  <Switch size="small" checked={step.enabled} onChange={(v) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, { enabled: v })} />
                                )
                              },
                              {
                                title: "动作项",
                                width: 170,
                                render: (_, step: RealBusinessScenarioStep, index) => (
                                  <Select
                                    style={{ width: 150 }}
                                    value={step.type}
                                    options={REAL_BUSINESS_STEP_TYPE_OPTIONS}
                                    onChange={(v) => activeRealBusinessScenario && changeRealBusinessStepType(activeRealBusinessScenario.id, step, v as RealBusinessScenarioStep["type"], index)}
                                  />
                                )
                              },
                              {
                                title: "动作阶段",
                                width: 140,
                                render: (_, step: RealBusinessScenarioStep) => (
                                  <Select
                                    style={{ width: 120 }}
                                    value={step.phase || "init"}
                                    options={realBusinessPhaseOptionsForStep(step)}
                                    onChange={(v) => {
                                      if (!activeRealBusinessScenario) return;
                                      const nextPhase = v as RealBusinessScenarioStep["phase"];
                                      const nextAction =
                                        nextPhase === "business" ? "business_access" :
                                        nextPhase === "cleanup" ? (step.type === "client" ? "cleanup_client" : "logout") :
                                        step.action;
                                      patchRealBusinessStep(activeRealBusinessScenario.id, step.id, {
                                        phase: nextPhase,
                                        action: nextAction,
                                        name: step.name || REAL_BUSINESS_ACTION_LABELS[nextAction]
                                      });
                                    }}
                                  />
                                )
                              },
                              {
                                title: "执行策略",
                                width: 150,
                                render: (_, step: RealBusinessScenarioStep) => (
                                  <Select
                                    style={{ width: 130 }}
                                    value={step.runMode || "once"}
                                    options={REAL_BUSINESS_RUN_MODE_OPTIONS}
                                    onChange={(v) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, { runMode: v as RealBusinessScenarioStep["runMode"] })}
                                  />
                                )
                              },
                              {
                                title: "名称",
                                width: 220,
                                render: (_, step: RealBusinessScenarioStep) => (
                                  <Input value={step.name} placeholder="动作名称" onChange={(e) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, { name: e.target.value })} />
                                )
                              },
                              {
                                title: "引用资产",
                                render: (_, step: RealBusinessScenarioStep) => {
                                  if (step.type === "control") {
                                    const kind = step.config.controlRefKind || (step.assetRef?.kind === "control_interface" ? "interface" : "scenario");
                                    return (
                                      <Space wrap>
                                        <Select
                                          style={{ width: 120 }}
                                          value={kind}
                                          options={[{ label: "接口库", value: "interface" }, { label: "场景库", value: "scenario" }]}
                                          onChange={(v) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, {
                                            assetRef: { kind: v === "interface" ? "control_interface" : "control_scenario", id: "", name: "" },
                                            config: { controlRefKind: v as "interface" | "scenario", controlInterfaceId: "", controlScenarioId: "" }
                                          })}
                                        />
                                        <Select
                                          showSearch
                                          style={{ width: 320 }}
                                          placeholder={kind === "interface" ? "选择控制层接口" : "选择控制层场景"}
                                          value={kind === "interface" ? step.config.controlInterfaceId || step.assetRef?.id : step.config.controlScenarioId || step.assetRef?.id}
                                          options={kind === "interface" ? model.templates.map((item) => ({ label: `${item.name} ${item.method} ${item.path}`, value: item.id })) : controlScenarioOptions}
                                          onChange={(id) => {
                                            if (!activeRealBusinessScenario) return;
                                            const name = kind === "interface" ? model.templates.find((item) => item.id === id)?.name || id : model.scenarios.find((item) => item.id === id)?.name || id;
                                            const action = inferControlActionFromAsset(id, name);
                                            patchRealBusinessStep(activeRealBusinessScenario.id, step.id, {
                                              action,
                                              name: step.name && step.name !== REAL_BUSINESS_ACTION_LABELS[step.action] ? step.name : REAL_BUSINESS_ACTION_LABELS[action],
                                              inputVars: REAL_BUSINESS_DEFAULT_INPUTS[action] || step.inputVars,
                                              outputVars: REAL_BUSINESS_DEFAULT_OUTPUTS[action] || step.outputVars,
                                              assetRef: {
                                                kind: kind === "interface" ? "control_interface" : "control_scenario",
                                                id,
                                                name
                                              },
                                              config: kind === "interface" ? { controlRefKind: "interface", controlInterfaceId: id } : { controlRefKind: "scenario", controlScenarioId: id }
                                            });
                                          }}
                                        />
                                      </Space>
                                    );
                                  }
                                  if (step.type === "business") {
                                    const kind = step.config.businessRefKind || (step.assetRef?.kind === "business_interface" ? "interface" : "scenario");
                                    return (
                                      <Space wrap>
                                        <Select
                                          style={{ width: 120 }}
                                          value={kind}
                                          options={[{ label: "业务接口", value: "interface" }, { label: "业务场景", value: "scenario" }]}
                                          onChange={(v) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, {
                                            assetRef: { kind: v === "interface" ? "business_interface" : "business_scenario", id: "", name: "" },
                                            config: { businessRefKind: v as "interface" | "scenario", businessInterfaceIds: [], businessScenarioIds: [] }
                                          })}
                                        />
                                        <Select
                                          mode="multiple"
                                          showSearch
                                          style={{ width: 360 }}
                                          placeholder={kind === "interface" ? "选择业务接口" : "选择业务场景"}
                                          value={kind === "interface" ? step.config.businessInterfaceIds || [] : step.config.businessScenarioIds || []}
                                          options={kind === "interface" ? model.business.interfaces.map((item) => ({ label: item.name, value: item.id })) : businessScenarioOptions}
                                          onChange={(ids) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, {
                                            assetRef: {
                                              kind: kind === "interface" ? "business_interface" : "business_scenario",
                                              id: ids[0] || "",
                                              name: kind === "interface" ? model.business.interfaces.find((item) => item.id === ids[0])?.name || ids[0] : model.business.scenarios.find((item) => item.id === ids[0])?.name || ids[0]
                                            },
                                            config: kind === "interface" ? { businessRefKind: "interface", businessInterfaceIds: ids } : { businessRefKind: "scenario", businessScenarioIds: ids }
                                          })}
                                        />
                                      </Space>
                                    );
                                  }
                                  if (step.type === "client") {
                                    return (
                                      <Space direction="vertical" size={4} style={{ width: "100%" }}>
                                        <Select
                                          style={{ width: 280 }}
                                          value={step.config.clientActionId || step.assetRef?.id || "create_namespace_client"}
                                          options={CLIENT_ACTION_OPTIONS}
                                          onChange={(id) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, {
                                            action: id === "wait_ready" ? "wait_ready" : id === "cleanup_client" ? "cleanup_client" : "create_client",
                                            phase: id === "cleanup_client" ? "cleanup" : "init",
                                            runMode: id === "wait_ready" ? "wait_until" : id === "cleanup_client" ? "on_exit" : "once",
                                            schedule: id === "wait_ready" ? { waitTimeoutSec: 30 } : {},
                                            assetRef: { kind: "client_action", id, name: CLIENT_ACTION_OPTIONS.find((item) => item.value === id)?.label || id },
                                            config: { clientActionId: id }
                                          })}
                                        />
                                        <Text type="secondary">客户端动作可创建、等待握手或退出清理</Text>
                                      </Space>
                                    );
                                  }
                                  return <Text type="secondary">按动作类型自动执行</Text>;
                                }
                              },
                              {
                                title: "调度",
                                width: 250,
                                render: (_, step: RealBusinessScenarioStep) => {
                                  const schedule = step.schedule || {};
                                  const mode = step.runMode || "once";
                                  const patchSchedule = (next: Partial<NonNullable<RealBusinessScenarioStep["schedule"]>>, configPatch: Partial<RealBusinessScenarioStep["config"]> = {}) => {
                                    if (!activeRealBusinessScenario) return;
                                    patchRealBusinessStep(activeRealBusinessScenario.id, step.id, {
                                      schedule: { ...schedule, ...next },
                                      config: configPatch
                                    });
                                  };
                                  if (mode === "interval") {
                                    return (
                                      <Space wrap size={4}>
                                        <InputNumber addonBefore="间隔" addonAfter="秒" min={1} value={schedule.intervalSec ?? step.config.intervalSec ?? 15} style={{ width: 150 }} onChange={(v) => patchSchedule({ intervalSec: Number(v) || 1 }, { intervalSec: Number(v) || 1 })} />
                                        <InputNumber addonBefore="次数" min={0} placeholder="不限" value={schedule.maxTimes} style={{ width: 95 }} onChange={(v) => patchSchedule({ maxTimes: Number(v) || undefined })} />
                                      </Space>
                                    );
                                  }
                                  if (mode === "continuous") {
                                    return <InputNumber addonBefore="持续" addonAfter="秒" min={0} placeholder="随阶段结束" value={schedule.durationSec ?? step.config.durationSec} style={{ width: 180 }} onChange={(v) => patchSchedule({ durationSec: Number(v) || undefined }, { durationSec: Number(v) || 0 })} />;
                                  }
                                  if (mode === "wait_until") {
                                    return <InputNumber addonBefore="超时" addonAfter="秒" min={1} value={schedule.waitTimeoutSec ?? step.config.waitSec ?? 30} style={{ width: 170 }} onChange={(v) => patchSchedule({ waitTimeoutSec: Number(v) || 1 }, { waitSec: Number(v) || 1 })} />;
                                  }
                                  if (mode === "delay") {
                                    return <InputNumber addonBefore="延迟" addonAfter="秒" min={0} value={schedule.delaySec ?? step.config.waitSec ?? 0} style={{ width: 170 }} onChange={(v) => patchSchedule({ delaySec: Number(v) || 0 }, { waitSec: Number(v) || 0 })} />;
                                  }
                                  if (mode === "on_exit") return <Tag color="red">退出阶段自动执行</Tag>;
                                  return <Tag>执行一次</Tag>;
                                }
                              },
                              {
                                title: "变量流",
                                width: 300,
                                render: (_, step: RealBusinessScenarioStep) => (
                                  <Space direction="vertical" style={{ width: "100%" }} size={4}>
                                    <Select mode="tags" size="small" style={{ width: "100%" }} placeholder="输入变量" value={step.inputVars || []} onChange={(vars) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, { inputVars: vars })} />
                                    <Select mode="tags" size="small" style={{ width: "100%" }} placeholder="输出变量" value={step.outputVars || []} options={realBusinessStepOutputOptions(step)} onChange={(vars) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, { outputVars: vars })} />
                                  </Space>
                                )
                              },
                              {
                                title: "失败策略",
                                width: 250,
                                render: (_, step: RealBusinessScenarioStep) => (
                                  <Space wrap size={4}>
                                    <Select
                                      style={{ width: 130 }}
                                      value={step.failurePolicy || "continue"}
                                      options={REAL_BUSINESS_FAILURE_POLICY_OPTIONS}
                                      onChange={(v) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, { failurePolicy: v as RealBusinessScenarioStep["failurePolicy"] })}
                                    />
                                    <InputNumber
                                      addonBefore="重试"
                                      min={0}
                                      value={step.retryPolicy?.maxRetries ?? 0}
                                      style={{ width: 96 }}
                                      onChange={(v) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, { retryPolicy: { ...(step.retryPolicy || { backoff: "fixed", intervalSec: 1 }), maxRetries: Number(v) || 0 } })}
                                    />
                                    <Select
                                      style={{ width: 100 }}
                                      value={step.retryPolicy?.backoff || "fixed"}
                                      options={REAL_BUSINESS_RETRY_BACKOFF_OPTIONS}
                                      onChange={(v) => activeRealBusinessScenario && patchRealBusinessStep(activeRealBusinessScenario.id, step.id, { retryPolicy: { ...(step.retryPolicy || { maxRetries: 0, intervalSec: 1 }), backoff: v as NonNullable<RealBusinessScenarioStep["retryPolicy"]>["backoff"] } })}
                                    />
                                  </Space>
                                )
                              },
                              {
                                title: "操作",
                                width: 150,
                                render: (_, step: RealBusinessScenarioStep, index) => (
                                  <Space>
                                    <Button size="small" onClick={() => activeRealBusinessScenario && index > 0 && patchRealBusinessScenario(activeRealBusinessScenario.id, { steps: move(activeRealBusinessScenario.steps, index, index - 1) })}>上移</Button>
                                    <Button size="small" danger onClick={() => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { steps: activeRealBusinessScenario.steps.filter((item) => item.id !== step.id) })}>删除</Button>
                                  </Space>
                                )
                              }
                            ]}
                            scroll={{ x: 2050 }}
                          />
                          {(() => {
                            const issues = realBusinessDependencyIssues.filter((issue) => issue.scenarioId === activeRealBusinessScenario?.id);
                            return issues.length ? (
                              <Card size="small" title="变量依赖检查">
                                <Table
                                  rowKey={(row: any) => `${row.stepId}-${row.index}`}
                                  size="small"
                                  pagination={false}
                                  dataSource={issues}
                                  columns={[
                                    { title: "步骤", width: 90, render: (_: unknown, row: any) => `第${row.index}步` },
                                    { title: "动作", dataIndex: "stepName", width: 180 },
                                    { title: "缺少变量", render: (_: unknown, row: any) => <Text type="danger">{row.missing.join(", ")}</Text> },
                                    { title: "处理建议", width: 260, render: () => "调整动作顺序，或补齐上游输出变量" }
                                  ]}
                                />
                              </Card>
                            ) : <Alert type="success" showIcon message="当前场景变量依赖检查通过" description="动作链会按配置顺序执行，下游动作可以拿到上游动作声明的输出变量。" />;
                          })()}
                        </Space>
                      )}
                      {compositeWorkStep === "load" && (
                        <Space direction="vertical" style={{ width: "100%" }} size={12}>
                          <LoadPlanEditor
                            value={realBusinessUnifiedLoadPlan}
                            onChange={patchRealBusinessUnifiedLoadPlan}
                            title="真实业务场景统一压测模型"
                            renderFixedDetails={() => <Checkbox.Group value={realBusinessAssignmentRows.filter((item) => item.enabled).map((item) => item.scenarioId)} options={model.realBusiness.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(values) => { const ids = values as string[]; const allocations = splitConcurrency(Math.max(1, model.realBusiness.totalConcurrency), ids.map(() => 1)); patchRealBusiness({ assignments: model.realBusiness.scenarios.map((scenario) => { const index = ids.indexOf(scenario.id); return { scenarioId: scenario.id, enabled: index >= 0, concurrency: index >= 0 ? allocations[index] : 0, weight: index >= 0 ? Math.round(100 / Math.max(1, ids.length)) : 0 }; }) }); }} />}
                            renderStageDetails={(stage) => {
                              const sourceStage = model.realBusiness.stages.find((item) => item.id === stage.id);
                              const assignments = sourceStage?.assignments || [];
                              const selectedIds = assignments.filter((item) => item.enabled).map((item) => item.scenarioId);
                              const setStageScenarios = (ids: string[]) => {
                                const weights = splitConcurrency(100, ids.map(() => 1));
                                const concurrency = splitConcurrency(Math.max(1, stage.targetConcurrency), ids.map(() => 1));
                                patchRealBusiness({
                                  stages: model.realBusiness.stages.map((item) => item.id !== stage.id ? item : {
                                    ...item,
                                    assignments: model.realBusiness.scenarios.map((scenario) => {
                                      const index = ids.indexOf(scenario.id);
                                      return { scenarioId: scenario.id, enabled: index >= 0, concurrency: index >= 0 ? concurrency[index] : 0, weight: index >= 0 ? weights[index] : 0 };
                                    })
                                  })
                                });
                              };
                              return (
                                <Space direction="vertical" size={4} style={{ width: "100%" }}>
                                  <Checkbox.Group value={selectedIds} options={model.realBusiness.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => setStageScenarios(ids as string[])} />
                                  {assignments.filter((item) => item.enabled).map((assignment) => {
                                    const scenario = model.realBusiness.scenarios.find((item) => item.id === assignment.scenarioId);
                                    return <Space key={assignment.scenarioId} size={4}><Text type="secondary">{scenario?.name || assignment.scenarioId}</Text><InputNumber addonBefore="权重" addonAfter="%" min={0} max={100} value={assignment.weight} onChange={(value) => patchRealBusiness({ stages: model.realBusiness.stages.map((item) => item.id !== stage.id ? item : { ...item, assignments: item.assignments.map((current) => current.scenarioId === assignment.scenarioId ? { ...current, weight: Number(value) || 0 } : current) }) })} /></Space>;
                                  })}
                                </Space>
                              );
                            }}
                          />
                          <Card size="small" title="压测模型" style={{ display: "none" }}>
                            <Space direction="vertical" style={{ width: "100%" }} size={10}>
                              <Space wrap>
                                <Select
                                  style={{ width: 180 }}
                                  value={effectiveRealBusinessLoadMode}
                                  options={[
                                    { label: "固定并发", value: "fixed" },
                                    { label: "阶梯压测", value: "staircase" }
                                  ]}
                                  onChange={(v) => {
                                    const assignments = v === "fixed" ? balancedRealBusinessAssignments(realBusinessAllocationMode) : model.realBusiness.assignments;
                                    patchRealBusiness({
                                      loadMode: v,
                                      assignments,
                                      loadPlan: {
                                        ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>),
                                        profile: v,
                                        totalConcurrency: model.realBusiness.totalConcurrency,
                                        durationSec: realBusinessPlannedDurationSec,
                                        assignments,
                                        stages: model.realBusiness.stages
                                      }
                                    });
                                  }}
                                />
                                {effectiveRealBusinessLoadMode !== "staircase" ? (
                                  <InputNumber addonBefore="真实并发用户" min={1} value={model.realBusiness.totalConcurrency} style={{ width: 210 }} onChange={(v) => { const total = Number(v) || 1; const assignments = realBusinessAllocationMode === "concurrency" ? balancedRealBusinessAssignments("concurrency", total) : model.realBusiness.assignments; patchRealBusiness({ totalConcurrency: total, assignments, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), totalConcurrency: total, assignments } }); }} />
                                ) : null}
                                {effectiveRealBusinessLoadMode === "fixed" ? (
                                  <InputNumber addonBefore="持续时间" addonAfter="秒" min={1} value={model.realBusiness.steadySec} style={{ width: 190 }} onChange={(v) => { const steadySec = Number(v) || 1; patchRealBusiness({ steadySec, rampUpSec: 0, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), durationSec: steadySec, rampUpSec: 0 } }); }} />
                                ) : null}
                              </Space>
                              {effectiveRealBusinessLoadMode === "staircase" ? (
                                <Table
                                  size="small"
                                  rowKey="id"
                                  pagination={false}
                                  dataSource={model.realBusiness.stages || []}
                                  columns={[
                                    { title: "阶段", dataIndex: "name", width: 160, render: (v: string, stage: any) => <Input value={v} onChange={(e) => { const stages = model.realBusiness.stages.map((item) => item.id === stage.id ? { ...item, name: e.target.value } : item); patchRealBusiness({ stages, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), stages } }); }} /> },
                                    { title: "时长(s)", dataIndex: "durationSec", width: 130, render: (v: number, stage: any) => <InputNumber min={1} value={v} onChange={(next) => { const stages = model.realBusiness.stages.map((item) => item.id === stage.id ? { ...item, durationSec: Number(next) || 1 } : item); patchRealBusiness({ stages, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), stages } }); }} /> },
                                    { title: "并发", dataIndex: "concurrency", width: 130, render: (v: number, stage: any) => <InputNumber min={1} value={v} onChange={(next) => { const stages = model.realBusiness.stages.map((item) => item.id === stage.id ? { ...item, concurrency: Number(next) || 1 } : item); patchRealBusiness({ stages, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), stages, totalConcurrency: Math.max(...stages.map((item) => Number(item.concurrency || 0)), model.realBusiness.totalConcurrency) } }); }} /> },
                                    { title: "场景分配", render: (_: unknown, stage: any) => (stage.assignments || []).filter((item: any) => item.enabled).map((item: any) => `${model.realBusiness.scenarios.find((scenario) => scenario.id === item.scenarioId)?.name || item.scenarioId}:${item.weight || item.concurrency || 0}${item.weight ? "%" : "并发"}`).join("，") || "沿用场景组合配置" }
                                  ]}
                                />
                              ) : (
                                <Space direction="vertical" style={{ width: "100%" }} size={10}>
                                <Space wrap>
                                  <Text>场景组合方式</Text>
                                  <Select
                                    style={{ width: 180 }}
                                    value={realBusinessAllocationMode}
                                    options={[
                                      { label: "固定并发分配", value: "concurrency" },
                                      { label: "权重分配", value: "weight" }
                                    ]}
                                    onChange={(v) => {
                                      const assignments = balancedRealBusinessAssignments(v);
                                      patchRealBusiness({
                                        scenarioAllocationMode: v,
                                        assignments,
                                        loadPlan: {
                                          ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>),
                                          mixMode: v === "weight" ? "weighted" : "fixed_concurrency",
                                          assignments
                                        }
                                      });
                                    }}
                                  />
                                </Space>
                                <Table
                                  size="small"
                                  rowKey="scenarioId"
                                  pagination={false}
                                  dataSource={realBusinessAssignmentRows}
                                  columns={[
                                    {
                                      title: "参与",
                                      width: 72,
                                      render: (_, row: AppModel["realBusiness"]["assignments"][number]) => (
                                        <Switch size="small" checked={row.enabled} onChange={(v) => patchRealBusinessAssignment(row.scenarioId, { enabled: v })} />
                                      )
                                    },
                                    {
                                      title: "业务场景",
                                      render: (_, row: AppModel["realBusiness"]["assignments"][number]) => model.realBusiness.scenarios.find((item) => item.id === row.scenarioId)?.name || row.scenarioId
                                    },
                                    ...(realBusinessAllocationMode === "concurrency" ? [{
                                      title: "固定并发",
                                      width: 180,
                                      render: (_: unknown, row: AppModel["realBusiness"]["assignments"][number]) => (
                                        <InputNumber min={0} disabled={!row.enabled} value={row.concurrency} style={{ width: 150 }} onChange={(v) => patchRealBusinessAssignment(row.scenarioId, { concurrency: Number(v) || 0 })} />
                                      )
                                    }] : [{
                                      title: "权重",
                                      width: 180,
                                      render: (_: unknown, row: AppModel["realBusiness"]["assignments"][number]) => (
                                        <InputNumber min={0} max={100} addonAfter="%" disabled={!row.enabled} value={row.weight} style={{ width: 150 }} onChange={(v) => patchRealBusinessAssignment(row.scenarioId, { weight: Number(v) || 0 })} />
                                      )
                                    }])
                                  ]}
                                />
                                </Space>
                              )}
                              <Space wrap>
                                <Select
                                  style={{ width: 160 }}
                                  value={model.realBusiness.businessRpsMode}
                                  options={[
                                    { label: "每用户RPS", value: "per_user" },
                                    { label: "总RPS", value: "total" }
                                  ]}
                                  onChange={(v) => patchRealBusiness({ businessRpsMode: v })}
                                />
                                <InputNumber addonBefore="业务RPS" min={0} step={0.1} value={model.realBusiness.businessRps} style={{ width: 180 }} onChange={(v) => patchRealBusiness({ businessRps: Number(v) || 0 })} />
                                <Checkbox checked={model.realBusiness.keepAlive} onChange={(e) => patchRealBusiness({ keepAlive: e.target.checked })}>复用业务连接</Checkbox>
                              </Space>
                            </Space>
                          </Card>
                          <Card size="small" title="执行 Agent 分配">
                            {model.run.remoteEnabled ? (
                              <>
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
                                            const nextIds = e.target.checked ? Array.from(new Set([...selectedVisibleAgentIds, agent.id])) : selectedVisibleAgentIds.filter((id) => id !== agent.id);
                                            const avg = nextIds.length ? Math.floor(100 / nextIds.length) : 0;
                                            const nextWeights: Record<string, number> = {};
                                            nextIds.forEach((id, index) => { nextWeights[id] = index === nextIds.length - 1 ? 100 - avg * (nextIds.length - 1) : avg; });
                                            patchModel({ ...model, run: { ...model.run, selectedAgentIds: nextIds, agentWeights: nextWeights } });
                                          }}
                                        />
                                      )
                                    },
                                    { title: "Agent", width: 180, render: (_, agent: Agent) => agentDisplayName(agent) },
                                    { title: "状态", width: 100, render: (_, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
                                    {
                                      title: "分压权重",
                                      width: 160,
                                      render: (_, agent: Agent) => <InputNumber min={0} max={100} addonAfter="%" disabled={!selectedVisibleAgentIds.includes(agent.id)} value={clampPercent(agentWeights[agent.id] || 0)} onChange={(v) => patchModel({ ...model, run: { ...model.run, agentWeights: { ...agentWeights, [agent.id]: clampPercent(Number(v) || 0) } } })} />
                                    }
                                  ]}
                                />
                                <Text type={selectedWeightTotal === 100 ? "secondary" : "danger"}>Agent 分压总和: {selectedWeightTotal}%</Text>
                              </>
                            ) : <Alert type="info" showIcon message="当前为本地执行；开启远程执行后可在这里选择多 Agent 并配置分压权重。" />}
                          </Card>
                          <Alert
                            type={realBusinessLoadIssues.length || realBusinessDependencyIssues.length ? "error" : "success"}
                            showIcon
                            message={realBusinessLoadIssues.length || realBusinessDependencyIssues.length ? "执行计划需要调整" : "本轮执行计划"}
                            description={realBusinessLoadIssues.length ? realBusinessLoadIssues.join("；") : realBusinessDependencyIssues.length ? `存在 ${realBusinessDependencyIssues.length} 个变量依赖问题，请回到业务场景页处理。` : `模型=${realBusinessPlanSummary.modelText}；场景=${realBusinessPlanSummary.scenarioText}；Agent=${realBusinessPlanSummary.agentText}；计划时长=${formatDurationSec(realBusinessPlanSummary.durationSec)}`}
                          />
                          <Card size="small" title="执行计划预览">
                            <Space direction="vertical" style={{ width: "100%" }} size={10}>
                              <Table
                                rowKey="key"
                                size="small"
                                pagination={false}
                                dataSource={realBusinessScenarioPlanRows}
                                columns={[
                                  { title: "业务场景", dataIndex: "name" },
                                  { title: "动作数", dataIndex: "stepCount", width: 90 },
                                  { title: "分配方式", dataIndex: "mode", width: 100 },
                                  { title: "并发", dataIndex: "concurrency", width: 90, render: (v: number, row: any) => row.mode === "并发" ? v : "-" },
                                  { title: "权重", dataIndex: "weight", width: 90, render: (v: number, row: any) => row.mode === "权重" ? `${v}%` : "-" },
                                  { title: "依赖问题", dataIndex: "dependencies", width: 100, render: (v: number) => <Tag color={v > 0 ? "red" : "green"}>{v}</Tag> },
                                  { title: "动作链", dataIndex: "steps", ellipsis: true }
                                ]}
                              />
                              <Table
                                rowKey="key"
                                size="small"
                                pagination={false}
                                dataSource={realBusinessStagePlanRows}
                                columns={[
                                  { title: "阶段", dataIndex: "name", width: 140 },
                                  { title: "时长", dataIndex: "durationSec", width: 100, render: (v: number) => formatDurationSec(v) },
                                  { title: "并发", dataIndex: "concurrency", width: 90 },
                                  { title: "场景分配", dataIndex: "assignments", ellipsis: true }
                                ]}
                              />
                              <Table
                                rowKey="key"
                                size="small"
                                pagination={false}
                                dataSource={realBusinessAgentPlanRows}
                                columns={[
                                  { title: "Agent", dataIndex: "agent" },
                                  { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <Tag color={v === "online" || v === "local" ? "green" : "orange"}>{v}</Tag> },
                                  { title: "版本", dataIndex: "version", width: 100 },
                                  { title: "权重", dataIndex: "weight", width: 80, render: (v: number) => `${v}%` },
                                  { title: "计划并发", dataIndex: "concurrency", width: 100 },
                                  { title: "CPU", dataIndex: "cpu", width: 70, render: (v: number) => v || "-" },
                                  { title: "运行任务", dataIndex: "jobsRunning", width: 90, render: (v: number) => <Tag color={v > 0 ? "orange" : "green"}>{v}</Tag> },
                                  { title: "namespace", dataIndex: "namespaceMode", width: 110, render: (v: boolean) => <Tag color={v ? "green" : "red"}>{v ? "就绪" : "异常"}</Tag> },
                                  { title: "ip/wg", width: 100, render: (_: unknown, row: any) => <Tag color={row.ipReady && row.wgReady ? "green" : "red"}>{row.ipReady && row.wgReady ? "就绪" : "异常"}</Tag> }
                                ]}
                              />
                            </Space>
                          </Card>
                        </Space>
                      )}
                      {compositeWorkStep === "acceptance" && (
                        <Space direction="vertical" style={{ width: "100%" }} size={10}>
                          <Space wrap>
                            <Switch checked={model.mixedScenario.autoStopEnabled} onChange={(v) => patchMixedScenario({ autoStopEnabled: v })} />
                            <Text>不满足验收标准时标记失败</Text>
                          </Space>
                          <Space wrap>
                            <InputNumber addonBefore="登录失败率" addonAfter="%" min={0} value={model.mixedScenario.thresholds.maxLoginErrorRate} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxLoginErrorRate: Number(v) || 0 })} />
                            <InputNumber addonBefore="上线失败率" addonAfter="%" min={0} value={model.mixedScenario.thresholds.maxTunnelErrorRate} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxTunnelErrorRate: Number(v) || 0 })} />
                            <InputNumber addonBefore="业务失败率" addonAfter="%" min={0} disabled={!model.mixedScenario.businessEnabled} value={model.mixedScenario.thresholds.maxBusinessErrorRate} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxBusinessErrorRate: Number(v) || 0 })} />
                            <InputNumber addonBefore="在线保持失败率" addonAfter="%" min={0} disabled={!model.mixedScenario.refreshTokenEnabled} value={model.mixedScenario.thresholds.maxRefreshErrorRate} style={{ width: 210 }} onChange={(v) => patchMixedThresholds({ maxRefreshErrorRate: Number(v) || 0 })} />
                          </Space>
                          <Space wrap>
                            <InputNumber addonBefore="登录P95(ms)" min={0} value={model.mixedScenario.thresholds.maxLoginP95Ms} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxLoginP95Ms: Number(v) || 0 })} />
                            <InputNumber addonBefore="上线P95(ms)" min={0} value={model.mixedScenario.thresholds.maxTunnelReadyP95Ms} style={{ width: 200 }} onChange={(v) => patchMixedThresholds({ maxTunnelReadyP95Ms: Number(v) || 0 })} />
                            <InputNumber addonBefore="业务P95(ms)" min={0} disabled={!model.mixedScenario.businessEnabled} value={model.mixedScenario.thresholds.maxBusinessP95Ms} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxBusinessP95Ms: Number(v) || 0 })} />
                          </Space>
                          <Space wrap>
                            <Select
                              style={{ width: 180 }}
                              value={model.realBusiness.cleanupPolicy}
                              options={[
                                { label: "结束后总是清理", value: "always" },
                                { label: "成功后清理", value: "on_success" },
                                { label: "手动清理", value: "manual" }
                              ]}
                              onChange={(v) => patchRealBusiness({ cleanupPolicy: v })}
                            />
                            <InputNumber addonBefore="失败样本" min={1} value={model.realBusiness.failureSampleLimit} style={{ width: 180 }} onChange={(v) => patchRealBusiness({ failureSampleLimit: Number(v) || 1 })} />
                            <InputNumber addonBefore="Ready预检用户" min={1} max={Math.max(1, model.realBusiness.totalConcurrency || 1)} value={model.realBusiness.readyPreflightUsers || 10} style={{ width: 210 }} onChange={(v) => patchRealBusiness({ readyPreflightUsers: Number(v) || 10 })} />
                            <Select
                              style={{ width: 180 }}
                              value={model.realBusiness.observationMode || "formal"}
                              options={[
                                { label: "正式观测", value: "formal" },
                                { label: "采样诊断", value: "sampled" },
                                { label: "详细Debug", value: "debug" }
                              ]}
                              onChange={(v) => patchRealBusiness({ observationMode: v })}
                            />
                          </Space>
                        </Space>
                      )}
                      {compositeWorkStep === "status" && (
                        <Space direction="vertical" style={{ width: "100%" }} size={10}>
                          <Alert
                            type={compositePhase === "failed" ? "error" : compositeRunning ? "warning" : compositePhase === "done" ? "success" : "info"}
                            showIcon
                            message={
                            <Space wrap>
                              <Text strong>业务场景状态: {compositePhase}</Text>
                              <Text>真实用户并发: {model.realBusiness.totalConcurrency}</Text>
                              <Text>执行场景数: {(realBusinessLiveObservation?.selectedScenarioNames || []).length || realBusinessSelectedScenarioRows.length}</Text>
                              <Text>日志拉取频率: {Math.max(1, model.run.remotePullSec)}s</Text>
                                <Space size={8}>
                                  <Text>日志模式</Text>
                                  <Switch checked={mixedLogDetailMode} onChange={setMixedLogDetailMode} />
                                  <Text type="secondary">{mixedLogDetailMode ? "详细" : "简洁"}</Text>
                                </Space>
                              </Space>
                            }
                          />
                          {realBusinessLiveObservation ? (
                            <Card size="small" title="运行时观测">
                              <Space direction="vertical" style={{ width: "100%" }} size={8}>
                                <Space wrap size={20}>
                                  <Text>计划并发: <Text strong>{realBusinessLiveObservation?.configuredConcurrency || 0}</Text></Text>
                                  <Text>活跃线程: <Text strong>{realBusinessLiveObservation?.activeWorkers || 0}</Text></Text>
                                  <Text>在线有效: <Text strong>{realBusinessLiveObservation?.onlineEffective || 0}</Text> / {fixedNumber(realBusinessLiveObservation?.onlineRate || 0)}%</Text>
                                  <Text>Ready客户端: <Text strong>{realBusinessLiveObservation?.readyClients || 0}</Text> / {fixedNumber(realBusinessLiveObservation?.readyRate || 0)}%</Text>
                                  <Text>累计场景: <Text strong>{realBusinessLiveObservation?.journeyAttempts || 0}</Text></Text>
                                  <Text>失败场景: <Text strong type={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "danger" : undefined}>{realBusinessLiveObservation?.failedJourneys || 0}</Text></Text>
                                  <Text>业务RPS: <Text strong>{fixedNumber(realBusinessLiveObservation?.businessRps || 0)}</Text></Text>
                                  <Text>当前阶段: <Text strong>{realBusinessLiveObservation?.currentStage || "-"}</Text></Text>
                                  <Text>剩余: <Text strong>{formatDurationSec(realBusinessLiveObservation?.remainingSec || 0)}</Text></Text>
                                </Space>
                                <Progress percent={(realBusinessLiveObservation?.plannedSec || 0) > 0 ? Math.min(100, Number((((realBusinessLiveObservation?.elapsedSec || 0) / (realBusinessLiveObservation?.plannedSec || 1) * 100).toFixed(1)))) : 0} status={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "exception" : "active"} />
                                <Table
                                  size="small"
                                  rowKey="key"
                                  pagination={false}
                                  dataSource={realBusinessLiveObservation?.userStateRows || []}
                                  columns={[
                                    { title: "用户状态", dataIndex: "name", width: 140 },
                                    { title: "数量", dataIndex: "value", width: 100, render: (v: number, row: any) => <Text strong type={row.key === "failed" && v > 0 ? "danger" : undefined}>{v}</Text> },
                                    { title: "占比", width: 120, render: (_: unknown, row: any) => `${fixedNumber((Number(row.value || 0) / Math.max(1, Number(realBusinessLiveObservation?.configuredConcurrency || 1))) * 100)}%` },
                                    { title: "口径", render: (_: unknown, row: any) => {
                                      const details: Record<string, string> = {
                                        pending: "已分配但尚未开始执行的虚拟用户。",
                                        initializing: "已启动但尚未完成控制层与隧道 Ready 的虚拟用户。",
                                        ready: "客户端隧道已 Ready 的虚拟用户。",
                                        online: "登录/策略/隧道/refresh 条件满足的在线有效用户。",
                                        business_running: "正在执行业务访问动作的虚拟用户。",
                                        cleanup: "正在执行退出或资源清理的虚拟用户。",
                                        done: "场景完成并退出统计的虚拟用户。",
                                        failed: "任一关键动作失败后计入失败的虚拟用户。"
                                      };
                                      return details[row.key] || "-";
                                    } }
                                  ]}
                                />
                                <Table
                                  size="small"
                                  rowKey="key"
                                  pagination={false}
                                  dataSource={realBusinessLiveObservation?.stageRows || []}
                                  columns={[
                                    { title: "动作节点", dataIndex: "name", width: 180 },
                                    { title: "生命周期", dataIndex: "phase", width: 110, render: (v: string) => REAL_BUSINESS_PHASE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                                    { title: "执行策略", dataIndex: "runMode", width: 110, render: (v: string) => REAL_BUSINESS_RUN_MODE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                                    { title: "底层阶段", dataIndex: "stage", width: 110 },
                                    { title: "成功", dataIndex: "success", width: 90 },
                                    { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                                    { title: "跳过", dataIndex: "skipped", width: 90 },
                                    { title: "定位信息", dataIndex: "reason", ellipsis: true, render: (v: string) => v || "-" }
                                  ]}
                                />
                                {realBusinessLiveObservation?.actionMetricRows?.length ? (
                                  <Table
                                    size="small"
                                    rowKey="key"
                                    pagination={false}
                                    dataSource={realBusinessLiveObservation.actionMetricRows}
                                    columns={[
                                      { title: "动作指标", dataIndex: "name", width: 180 },
                                      { title: "类型", dataIndex: "type", width: 90, render: (v: string) => REAL_BUSINESS_STEP_TYPE_LABELS[v as RealBusinessScenarioStep["type"]] || v || "-" },
                                      { title: "样本", dataIndex: "samples", width: 80 },
                                      { title: "成功", dataIndex: "success", width: 80 },
                                      { title: "失败", dataIndex: "fail", width: 80, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                                      { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                                      { title: "Avg(ms)", dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                                      { title: "P95(ms)", dataIndex: "p95Ms", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                                      { title: "P99(ms)", dataIndex: "p99Ms", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
                                    ]}
                                  />
                                ) : null}
                                <Table
                                  size="small"
                                  rowKey="key"
                                  pagination={false}
                                  dataSource={realBusinessLiveObservation?.jobRows || []}
                                  columns={[
                                    { title: "Agent", dataIndex: "agent", width: 180 },
                                    { title: "任务ID", dataIndex: "jobId", width: 260 },
                                    { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                                    { title: "并发", dataIndex: "concurrency", width: 90 },
                                    { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                                  ]}
                                />
                              </Space>
                            </Card>
                          ) : null}
                          <Table
                            size="small"
                            rowKey="id"
                            pagination={false}
                            dataSource={enabledRealBusinessScenarios.filter((scenario) => (realBusinessSelectedScenarioRows || []).some((row) => row.scenarioId === scenario.id))}
                            columns={[
                              { title: "场景", dataIndex: "name" },
                              { title: "动作数", width: 100, render: (_, scenario: RealBusinessScenario) => scenario.steps.filter((step) => step.enabled).length },
                              { title: "业务访问", width: 120, render: (_, scenario: RealBusinessScenario) => scenario.steps.some((step) => step.enabled && step.action === "business_access") ? <Tag color="green">启用</Tag> : <Tag>无</Tag> },
                              { title: "退出登录", width: 120, render: (_, scenario: RealBusinessScenario) => scenario.steps.some((step) => step.enabled && step.action === "logout") ? <Tag color="blue">启用</Tag> : <Tag>无</Tag> }
                            ]}
                          />
                          <Space>
                            <Button type="primary" onClick={() => confirmStartWithReadiness("真实业务场景压测", startCompositeScenario, realBusinessReadinessRows)} loading={compositePhase === "starting"} disabled={compositeRunning || running || tunnelRunning || !enabledRealBusinessScenarios.length}>
                              开始业务场景压测
                            </Button>
                            <Button danger onClick={stopCompositeScenario} loading={compositePhase === "stopping"} disabled={!compositeRunning}>
                              停止业务场景压测
                            </Button>
                            <Button onClick={() => { setView("result"); setResultSubView("scenario"); }}>
                              查看业务场景结果
                            </Button>
                          </Space>
                          <Input.TextArea rows={8} value={compositeLog.join("\n")} readOnly />
                        </Space>
                      )}
                    </Space>
                  </Card>
                )}
                {runDomain === "wireguard" && (
                  <Card
                    size="small"
                    title={
                      <SectionTitle
                        title="客户端专项创建与验证"
                        help="会在选中的 Linux Agent 上真实创建 namespace 客户端池。请先用控制层按 per_user 或 per_worker 公钥策略生成 user_contexts.jsonl；执行器会读取 vip4、allowIps、l4gwVip、MTU、客户端私钥和服务端公钥来创建 wg interface 与路由。"
                      />
                    }
                  >
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <Tabs
                        activeKey={clientWorkStep}
                        onChange={(key) => setClientWorkStep(key as ClientWorkStep)}
                        items={[
                          { key: "context", label: <RunDomainLabel title="上下文" desc="user_contexts/allowIps" /> },
                          { key: "pool", label: <RunDomainLabel title="客户端池" desc="数量/Agent/清理" /> },
                          { key: "business", label: <RunDomainLabel title="池内业务" desc="场景/客户端数" /> }
                        ]}
                      />
                      {clientWorkStep === "business" ? <>
                      <Card size="small" title="池内客户端执行配置">
                        <Space direction="vertical" style={{ width: "100%" }} size={10}>
                          <Space wrap>
                            <InputNumber addonBefore="活跃客户端数" value={clientExecutionCount} min={1} max={model.wireguardClientSim.clientCount} style={{ width: 190 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, executionClientCount: Number(value) || 1 } })} />
                            <Select value={clientBusinessExecutionMode} style={{ width: 160 }} options={[{ value: "continuous", label: "持续访问" }, { value: "interval", label: "间隔轮询" }]} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessExecutionMode: value } })} />
                            {clientBusinessExecutionMode === "interval" ? <InputNumber addonBefore="间隔(秒)" value={clientBusinessIntervalSec} min={1} style={{ width: 160 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessIntervalSec: Number(value) || 1 } })} /> : null}
                            <InputNumber addonBefore="执行时长(秒)" value={clientBusinessDurationSec} min={1} style={{ width: 170 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessDurationSec: Number(value) || 1 } })} />
                            <InputNumber addonBefore="refresh(秒)" value={Number(model.wireguardClientSim.tokenRefreshSec || 20)} min={0} style={{ width: 160 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, tokenRefreshSec: Math.max(0, Number(value) || 0) } })} />
                          </Space>
                          <Checkbox.Group value={wireGuardBusinessScenarioIds} options={orderedBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessScenarioIds: ids as string[] } })} />
                        </Space>
                      </Card>
                      <Alert
                        type={clientExecutionCount <= model.wireguardClientSim.clientCount ? "info" : "warning"}
                        showIcon
                        message={`池内活跃客户端 ${clientExecutionCount}；Ready 客户端池容量 ${model.wireguardClientSim.clientCount}`}
                        description="每个活跃客户端在自己的 namespace 内持续或按间隔访问业务场景；refresh 用于维持客户端登录状态。"
                      />
                      </> : null}
                      <Space wrap style={{ display: clientWorkStep === "pool" ? undefined : "none" }}>
                        <InputNumber addonBefore="客户端数" value={model.wireguardClientSim.clientCount} style={{ width: 180 }} min={1} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, clientCount: Number(v) || 1 } })} />
                        <Input addonBefore="Namespace前缀" value={model.wireguardClientSim.namespacePrefix} style={{ width: 260 }} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, namespacePrefix: e.target.value } })} />
                        <Input addonBefore="WG接口前缀" value={model.wireguardClientSim.wireguardInterfacePrefix} style={{ width: 240 }} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, wireguardInterfacePrefix: e.target.value } })} />
                      </Space>
					  <Space wrap style={{ display: clientWorkStep === "pool" ? undefined : "none", marginTop: 8 }}>
						<Checkbox checked={Boolean(model.wireguardClientSim.capacityEnabled)} onChange={(event) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityEnabled: event.target.checked } })}>阶梯创建容量</Checkbox>
						{model.wireguardClientSim.capacityEnabled ? <>
						  <InputNumber addonBefore="首阶客户端" min={1} max={model.wireguardClientSim.clientCount} value={model.wireguardClientSim.capacityInitialClients} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityInitialClients: Number(v) || 1 } })} />
						  <InputNumber addonBefore="每阶增加" min={1} value={model.wireguardClientSim.capacityStepClients} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityStepClients: Number(v) || 1 } })} />
						  <InputNumber addonBefore="观察秒" min={0} value={model.wireguardClientSim.capacityHoldSec} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityHoldSec: Number(v) || 0 } })} />
						  <InputNumber addonBefore="最低Ready%" min={1} max={100} value={model.wireguardClientSim.capacityMinReadyRate} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityMinReadyRate: Number(v) || 95 } })} />
						  <InputNumber addonBefore="最大失败%" min={0} max={100} value={model.wireguardClientSim.capacityMaxFailureRate} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityMaxFailureRate: Number(v) || 0 } })} />
						</> : null}
					  </Space>
                      <Card
                        size="small"
                        title="客户端在线观测"
                        style={{ display: clientWorkStep === "business" ? undefined : "none" }}
                      >
                        <Space direction="vertical" style={{ width: "100%" }} size={8}>
                          <Space wrap>
                            <Button type="primary" onClick={startWireGuardObserve} loading={wireGuardObserveRunning} disabled={!wireGuardClientsJobs.some((job) => job.status === "done")}>启动在线观测</Button>
                            <Button onClick={stopWireGuardObserve} disabled={!wireGuardObserveJobs.some((job) => !isTerminalJobStatus(job.status))}>停止观测</Button>
                            <Button onClick={() => pollWireGuardObserveJobs()} disabled={!wireGuardObserveJobs.length}>刷新结果</Button>
                          </Space>
                          {wireGuardObserveJobs.length ? <Table
                            size="small"
                            pagination={false}
                            rowKey="jobId"
                            dataSource={wireGuardObserveJobs}
                            columns={[
                              { title: "Agent", dataIndex: "label" },
                              { title: "状态", dataIndex: "status" },
                              { title: "隧道 Ready", render: (_, row: any) => `${Number(row.summary?.ready || 0)}/${Number(row.summary?.clients || 0)}` },
                              { title: "Refresh", render: (_, row: any) => `${Number(row.summary?.token_keepalive?.succeeded || 0)}/${Number(row.summary?.token_keepalive?.attempts || 0)}` },
                              { title: "失败样本", render: (_, row: any) => Number(row.summary?.failure_samples?.length || 0) }
                            ]}
                          /> : null}
                        </Space>
                      </Card>
                      <Card
                        size="small"
                        title={<SectionTitle title="Agent 任务分配" help="客户端专项会按这里的权重把客户端数量和 user_contexts.jsonl 行分片分配给不同 Agent，避免多 Agent 重复使用同一批用户身份。" />}
                        style={{ display: clientWorkStep === "pool" ? undefined : "none" }}
                      >
                        <Table
                          rowKey="key"
                          size="small"
                          pagination={false}
                          dataSource={agents}
                          locale={{ emptyText: "暂无 Agent，请先在压测环境注册或刷新 Agent。" }}
                          columns={[
                            {
                              title: "选择",
                              width: 80,
                              render: (_, agent: Agent) => <Checkbox checked={wireGuardSelectedAgentIds.includes(agent.id)} onChange={(event) => updateWireGuardSelectedAgentIds(event.target.checked ? [...wireGuardSelectedAgentIds, agent.id] : wireGuardSelectedAgentIds.filter((id) => id !== agent.id))} />
                            },
                            { title: "Agent", width: 180, render: (_, agent: Agent) => agentDisplayName(agent) },
                            { title: "在线", width: 90, render: (_, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
                            {
                              title: "权重",
                              width: 150,
                              render: (_, agent: Agent) => (
                                <InputNumber
                                  min={0}
                                  max={100}
                                  addonAfter="%"
                                  disabled={!wireGuardSelectedAgentIds.includes(agent.id)}
                                  value={clampPercent(wireGuardAgentWeights[agent.id] || 0)}
                                  onChange={(v) => patchWireGuardAgentWeight(agent.id, Number(v) || 0)}
                                />
                              )
                            },
                            { title: "Namespace", width: 120, render: (_, agent: Agent) => agent.namespace_mode ? <Tag color="green">可创建</Tag> : <Tag color="orange">未就绪</Tag> }
                          ]}
                        />
                        <Text type={wireGuardSelectedAgents.length === 1 || wireGuardSelectedWeightTotal === 100 ? "secondary" : "danger"}>
                          已选 Agent: {wireGuardSelectedAgents.length}；分配比例: {wireGuardSelectedWeightTotal}%{wireGuardSelectedAgents.length > 1 && wireGuardSelectedWeightTotal < 100 ? `，剩余 ${100 - wireGuardSelectedWeightTotal}%` : wireGuardSelectedAgents.length > 1 && wireGuardSelectedWeightTotal > 100 ? `，超出 ${wireGuardSelectedWeightTotal - 100}%` : ""}
                        </Text>
                        <Table
                          rowKey="key"
                          size="small"
                          pagination={false}
                          dataSource={wireGuardClientAgentPlan}
                          style={{ marginTop: 8 }}
                          locale={{ emptyText: "选择在线 Agent 后显示客户端与上下文分片。" }}
                          columns={[
                            { title: "分配 Agent", dataIndex: "label", width: 180 },
                            { title: "客户端", dataIndex: "clientCount", width: 120 },
                            { title: "上下文行", dataIndex: "contextRange", width: 140 },
                            { title: "权重", dataIndex: "weight", width: 100, render: (value: number) => `${value}%` }
                          ]}
                        />
                      </Card>
                      <Space wrap style={{ display: clientWorkStep === "context" ? undefined : "none" }}>
                        <Input
                          addonBefore="上下文路径"
                          placeholder="默认使用最近控制层输出 user_contexts.jsonl"
                          value={wireGuardContextPath}
                          style={{ width: 560 }}
                          onChange={(e) => setWireGuardContextPath(e.target.value)}
                        />
                        <Button onClick={() => setWireGuardContextPath(latestControlContextPath())}>使用最近控制层上下文</Button>
                        <HelpTip title={model.business.contextContent ? "当前会优先上传已缓存的控制层上下文内容。" : `实际使用: ${displayPath(wireGuardContextSourcePath()) || "未找到上下文"}；远程 Linux Agent 需要先执行控制层专项测试来缓存内容。`} />
                      </Space>
                      <Card
                        size="small"
                        title={<SectionTitle title="当前 WireGuard 上下文" help="应用授权变更后，需要重新执行控制层登录/策略链路刷新 getUserAccessPolicy 返回值；客户端池会使用最新缓存的 user_contexts.jsonl 创建。" />}
                        style={{ display: clientWorkStep === "context" ? undefined : "none" }}
                      >
                        <Space direction="vertical" style={{ width: "100%" }} size={6}>
                          <Text>来源: {model.business.contextContent ? (model.business.contextPath || "GUI 已缓存/上传内容") : displayPath(wireGuardContextSourcePath())}</Text>
                          {wireGuardContextStats ? (
                            <>
                              <Space wrap>
                                <Tag color="blue">{wireGuardContextStats.rows} 行上下文</Tag>
                                <Tag color="green">私钥 {wireGuardContextStats.uniquePrivateKeys}</Tag>
                                <Tag color="green">公钥 {wireGuardContextStats.uniquePublicKeys}</Tag>
                                <Tag color="purple">allowIps {wireGuardContextStats.allowedIpCount}</Tag>
                              </Space>
                              <Text type="secondary">allowIps样例: {wireGuardContextStats.allowedIps.slice(0, 20).join(", ") || "-"}</Text>
                            </>
                          ) : (
                            <Text type="secondary">当前未缓存上下文内容。可在下方按 CSV 独立生成，不需要先运行控制层专项压测。</Text>
                          )}
                          <Space wrap>
                            <InputNumber
                              addonBefore="生成上下文数"
                              min={1}
                              value={wireGuardContextTarget}
                              style={{ width: 210 }}
                              onChange={(value) => setWireGuardContextTarget(Math.max(1, Number(value) || 1))}
                            />
                            <Button type="primary" loading={wireGuardContextGenerating} onClick={generateWireGuardContexts}>
                              按 CSV 生成上下文
                            </Button>
                            <Button type="primary" onClick={() => setClientWorkStep("pool")}>下一步：配置客户端池</Button>
                            <Button onClick={() => { setRunDomain("control"); setControlWorkStep("execution"); }}>去控制层刷新上下文</Button>
                          </Space>
                        </Space>
                      </Card>
                      <Card
                        size="small"
                        title={<SectionTitle title="Agent namespace 能力" help="如果 Namespace 显示未就绪，请在目标 Linux Agent 上重新执行 Agent 安装/更新命令。安装脚本会自动尝试补齐 iproute2/iproute 与 wireguard-tools；企业内网源不可用时，请按 Agent 手册中的命令手工安装。" />}
                        style={{ display: clientWorkStep === "pool" ? undefined : "none" }}
                      >
                        <Table
                          rowKey="id"
                          size="small"
                          pagination={false}
                          dataSource={agents}
                          locale={{ emptyText: "暂无 Agent，请先在压测环境中注册或刷新 Agent。" }}
                          columns={[
                            { title: "Agent", width: 180, render: (_, agent: Agent) => agentDisplayName(agent) },
                            { title: "地址", dataIndex: "base_url" },
                            { title: "状态", width: 90, render: (_, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
                            { title: "Namespace", width: 120, render: (_, agent: Agent) => agent.namespace_mode ? <Tag color="green">可验证</Tag> : <Tag color="orange">未就绪</Tag> },
                            { title: "ip 工具", width: 180, render: (_, agent: Agent) => agent.ip_cmd_path ? <Text>{agent.ip_cmd_path}</Text> : <Text type="danger">{agent.ip_cmd_error || "未发现 ip"}</Text> },
                            { title: "wg 工具", width: 180, render: (_, agent: Agent) => agent.wg_cmd_path ? <Text>{agent.wg_cmd_path}</Text> : <Text type="danger">{agent.wg_cmd_error || "未发现 wg"}</Text> },
                            { title: "wg-loader", width: 120, render: (_, agent: Agent) => agent.wg_loader ? <Tag color="green">可用</Tag> : <Tag color="orange">未安装</Tag> }
                          ]}
                          scroll={{ x: 980 }}
                        />
                      </Card>
                      <Card
                        size="small"
                        title={<SectionTitle title="操作" help="推荐路径：先在 Agent 管理中确认 Linux Agent 多WG验证可用；再在控制层专项测试中用 per_user 或 per_worker 公钥策略生成 user_contexts.jsonl；然后创建客户端池并在池内执行业务场景。" />}
                        style={{ display: clientWorkStep === "pool" ? undefined : "none" }}
                      >
                        <Space direction="vertical" style={{ width: "100%" }} size={8}>
                          <Space wrap>
                            <Button type="primary" onClick={() => confirmStartWithReadiness("客户端池创建", startWireGuardClients)} loading={wireGuardClientsPhase === "starting"} disabled={wireGuardClientsRunning}>创建客户端池</Button>
                            <Button
                              onClick={() => setClientWorkStep("business")}
                              disabled={!wireGuardClientsJobs.some((job) => job.status === "done")}
                            >
                              下一步：池内业务执行
                            </Button>
                            <Button danger onClick={stopWireGuardClients} loading={wireGuardClientsPhase === "stopping"} disabled={!wireGuardClientsRunning}>停止创建</Button>
                            <Button onClick={cleanupWireGuardClients} disabled={!wireGuardClientsJobs.length}>清理客户端池</Button>
                            <Button onClick={() => setRunDomain("business")}>打开业务层专项配置</Button>
                            <Tooltip title="当前隧道专项仍是普通 Agent iperf3 测试，不会自动进入 WireGuard namespace。池内隧道压测需要后端新增 namespace iperf3 执行能力。">
                              <Button onClick={() => setRunDomain("tunnel")}>打开隧道专项配置</Button>
                            </Tooltip>
                          </Space>
                          <Alert
                            type={wireGuardClientsPhase === "failed" ? "error" : wireGuardClientsRunning ? "warning" : wireGuardClientsPhase === "done" ? "success" : "info"}
                            showIcon
                            message={
                              <Space wrap>
                                <Text strong>状态: {wireGuardClientsPhase}</Text>
                                <Text>任务: {wireGuardClientsJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ") || "-"}</Text>
                                <Text>清理策略: 手动清理</Text>
                              </Space>
                            }
                          />
                          <Table
                            rowKey="jobId"
                            size="small"
                            pagination={false}
                            dataSource={wireGuardClientsJobs}
                            locale={{ emptyText: "暂无客户端池任务" }}
                            columns={[
                              { title: "Agent", dataIndex: "label", width: 180 },
                              { title: "任务ID", dataIndex: "jobId", width: 260 },
                              { title: "状态", dataIndex: "status", width: 110, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                              { title: "客户端", dataIndex: "plannedClients", width: 90, render: (value: number) => value || "-" },
                              { title: "创建进度", width: 130, render: (_: unknown, job: WireGuardClientsExecutionJob) => `${Number(job.summary?.created_clients || 0)}/${Number(job.summary?.planned_clients || job.plannedClients || 0)}` },
                              { title: "上下文行", width: 120, render: (_, job: WireGuardClientsExecutionJob) => job.contextStart ? `${job.contextStart}-${job.contextEnd}` : "-" },
                              { title: "输出目录", dataIndex: "outputDir" },
                              { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                            ]}
                          />
                          <Card
                            size="small"
                            title="客户端列表"
                            extra={<Text type="secondary">总数 {wireGuardClientHealthRows.length} · {wireGuardClientAgentCounts || "按 Agent 汇总中"} · Ready {wireGuardClientReadyCount}/{wireGuardClientHealthRows.length || 0}</Text>}
                          >
                            <Space direction="vertical" style={{ width: "100%" }} size={8}>
                              <Alert
                                type={wireGuardClientHealthRows.length && wireGuardClientReadyCount === wireGuardClientHealthRows.length ? "success" : "info"}
                                showIcon
                                message="Ready 表示 namespace、wg interface、隧道地址、路由和客户端侧 peer 均已配置；握手时间、RX/TX 用于判断隧道是否真实存活。当前没有服务端网关 peer 反查接口时，不会把服务端 peer 存活伪装成已验证。"
                              />
                              <Table<WireGuardClientHealthRow>
                                rowKey="key"
                                size="small"
                                pagination={{ pageSize: 8, showSizeChanger: true }}
                                dataSource={wireGuardClientHealthRows}
                                locale={{ emptyText: "创建客户端池后显示每个 WireGuard namespace 的客户端状态。" }}
                                columns={[
                                  { title: "状态", dataIndex: "ready", width: 90, render: (value: boolean) => value ? <Tag color="green">Ready</Tag> : <Tag color="orange">检查中</Tag> },
                                  { title: "序号", dataIndex: "index", width: 70 },
                                  { title: "用户", dataIndex: "username", width: 120, render: (value?: string) => value || "-" },
                                  { title: "Namespace", dataIndex: "namespace", width: 170 },
                                  { title: "接口", dataIndex: "interface", width: 110 },
                                  { title: "隧道IP", dataIndex: "address", width: 150 },
                                  {
                                    title: "基础项",
                                    width: 240,
                                    render: (_, row) => (
                                      <Space wrap size={4}>
                                        <Tag color={row.namespaceExists ? "green" : "red"}>ns</Tag>
                                        <Tag color={row.interfaceExists ? "green" : "red"}>iface</Tag>
                                        <Tag color={row.addressConfigured ? "green" : "red"}>ip</Tag>
                                        <Tag color={(row.routesConfigured || 0) > 0 ? "green" : "red"}>route {row.routesConfigured || 0}</Tag>
                                        <Tag color={row.peerConfigured ? "green" : "red"}>peer</Tag>
                                      </Space>
                                    )
                                  },
                                  { title: "Endpoint", dataIndex: "endpoint", width: 180, render: (value?: string) => value || "-" },
                                  { title: "allowIps", dataIndex: "allowedIps", width: 260, ellipsis: true, render: (value?: string) => value || "-" },
                                  { title: "实际路由", dataIndex: "observedRoutes", width: 320, ellipsis: true, render: (value?: string[]) => (value || []).map((route) => route.split(/\s+/)[0]).join(", ") || "-" },
                                  { title: "握手", dataIndex: "latestHandshakeAgeSec", width: 120, render: (value?: number) => value === undefined ? "未握手" : `${Math.max(0, Math.round(Number(value)))}s前` },
                                  { title: "RX/TX(MB)", width: 130, render: (_, row) => `${fixedNumber(Number(row.transferRxBytes || 0) / 1024 / 1024, 2)}/${fixedNumber(Number(row.transferTxBytes || 0) / 1024 / 1024, 2)}` },
                                  {
                                    title: "告警",
                                    dataIndex: "warnings",
                                    render: (value?: string[], row?: WireGuardClientHealthRow) => row?.error
                                      ? <Text type="danger">{row.error}</Text>
                                      : (value || []).length
                                        ? <Text type="secondary">{(value || []).join("；")}</Text>
                                        : "-"
                                  }
                                ]}
                                scroll={{ x: 2080 }}
                              />
                            </Space>
                          </Card>
                          {wireGuardClientsJobs.some((job) => Array.isArray(job.summary?.capacity_steps) && job.summary.capacity_steps.length) ? <Table
                            size="small"
                            title={() => "客户端阶梯容量结果"}
                            pagination={false}
                            rowKey={(row: any, index) => `${row.agent}-${index}`}
                            dataSource={wireGuardClientsJobs.flatMap((job) => (Array.isArray(job.summary?.capacity_steps) ? job.summary.capacity_steps : []).map((step: any) => ({ ...step, agent: job.label })))}
                            columns={[
                              { title: "Agent", dataIndex: "agent" },
                              { title: "计划", dataIndex: "planned_clients" },
                              { title: "创建", dataIndex: "created_clients" },
                              { title: "Ready", dataIndex: "ready_clients" },
                              { title: "Ready率", render: (_, row: any) => `${(Number(row.ready_rate || 0) * 100).toFixed(1)}%` },
                              { title: "失败率", render: (_, row: any) => `${(Number(row.failure_rate || 0) * 100).toFixed(1)}%` },
                              { title: "FD", render: (_, row: any) => row.agent_resources?.open_fds ?? "-" },
                              { title: "RSS", render: (_, row: any) => row.agent_resources?.VmRSS ?? "-" }
                            ]}
                          /> : null}
                          <Input.TextArea rows={8} value={wireGuardClientsLog.join("\n")} readOnly />
                        </Space>
                      </Card>
                      <Card
                        size="small"
                        title="客户端池内业务执行"
                        extra={<Text type="secondary">{wireGuardBusinessJobs.length ? wireGuardBusinessTimingText : "未启动"}</Text>}
                        style={{ display: clientWorkStep === "business" ? undefined : "none" }}
                      >
                        <Space direction="vertical" style={{ width: "100%" }} size={8}>
                          <Space wrap>
                            <Button
                              type="primary"
                              onClick={() => confirmStartWithReadiness("客户端池业务场景", startWireGuardClientsBusiness)}
                              loading={businessRunning && businessPhase === "starting"}
                              disabled={
                                !wireGuardClientsJobs.some((job) => job.status === "done")
                                || businessRunning
                              }
                            >
                              在客户端池内执行业务场景
                            </Button>
                            <Button onClick={() => { setView("interfaces"); setAssetMode("businessScenarios"); }}>管理共享业务场景</Button>
                          </Space>
                          <Alert
                            type={wireGuardBusinessPhase === "failed" ? "error" : wireGuardBusinessActive ? "warning" : wireGuardBusinessJobs.length ? "success" : "info"}
                            showIcon
                            message={
                              <Space wrap>
                                <Text strong>状态: {wireGuardBusinessPhase}</Text>
                                <Text>活跃客户端: {clientExecutionCount}</Text>
                                <Text>业务场景: {wireGuardBusinessScenarios.map((item) => item.name).join(" -> ") || "未选择"}</Text>
                                <Text>计时: {wireGuardBusinessJobs.length ? wireGuardBusinessTimingText : "未启动"}</Text>
                                <Text>结果请求数: {wireGuardBusinessOverviewData.total || 0}</Text>
                                <Text>RPS: {fixedNumber(wireGuardBusinessOverviewData.rps)}</Text>
                                <Text type="secondary">完成后自动跳转结果展示</Text>
                                <HelpTip title="如果执行结束但请求数为 0，请先展开业务日志和业务失败样本；常见原因是业务层专项未启用、未选择业务场景、业务接口地址不可达，或 namespace 内 DNS/路由不通。" />
                              </Space>
                            }
                          />
                          <Table
                            rowKey="jobId"
                            size="small"
                            pagination={false}
                            dataSource={wireGuardBusinessJobs}
                            locale={{ emptyText: "点击“在客户端池内执行业务场景”后显示任务状态。" }}
                            columns={[
                              { title: "任务", dataIndex: "label", width: 180 },
                              { title: "任务ID", dataIndex: "jobId", width: 260 },
                              { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                              { title: "策略", dataIndex: "strategy", width: 150, render: (value: string) => value === "wireguard_namespace" ? "namespace内业务" : "普通业务" },
                              { title: "场景", dataIndex: "scenarioNames", width: 240, render: (value?: string[]) => (value || []).join(" -> ") || "-" },
                              { title: "并发/客户端", dataIndex: "concurrency", width: 120 },
                              { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                            ]}
                            scroll={{ x: 900 }}
                          />
                          <Input.TextArea rows={6} value={businessLog.join("\n")} readOnly />
                        </Space>
                      </Card>
                    </Space>
                  </Card>
                )}
                {runDomain === "control" && (
                  <Card
                    size="small"
                    title={assetMode === "controlInterfaces" ? "控制层接口库" : assetMode === "controlScenarios" ? "控制层场景库" : "控制层专项测试"}
                  >
                {assetMode === "none" ? (
                  <Tabs
                    activeKey={controlWorkStep}
                    onChange={(key) => setControlWorkStep(key as ControlWorkStep)}
                    items={[
                      { key: "execution", label: <RunDomainLabel title="执行配置" desc="负载/CSV/密钥" /> },
                      { key: "status", label: <RunDomainLabel title="执行状态" desc="任务/日志/结果" /> }
                    ]}
                  />
                ) : null}
                {controlWorkStep === "interfaces" && (
                  <Card size="small" title={assetMode === "none" ? "控制层接口库" : undefined}>
                    <Space direction="vertical" style={{ width: "100%" }} size={8}>
                      <Space wrap>
                        <Tag color="blue">{model.templates.length} 个接口模板</Tag>
                        <Button type="primary" onClick={createInterfaceTemplate}>新增接口</Button>
                        <Button onClick={() => jmxInputRef.current?.click()}>从 JMX 导入</Button>
                        <Button onClick={() => downloadText("interfaces.json", JSON.stringify(model.templates, null, 2), "application/json")}>导出接口库(JSON)</Button>
                      </Space>
                      <Table
                        rowKey="id"
                        size="small"
                        pagination={{
                          pageSize: controlInterfacePageSize,
                          showSizeChanger: true,
                          pageSizeOptions: [20, 50, 100],
                          onShowSizeChange: (_, size) => setControlInterfacePageSize(size),
                          onChange: (_, size) => setControlInterfacePageSize(size)
                        }}
                        dataSource={model.templates}
                        columns={[
                          { title: "接口ID", dataIndex: "id", width: 170 },
                          {
                            title: "名称",
                            width: 220,
                            render: (_, row: InterfaceTemplate) => <Input value={row.name} onChange={(e) => patchInterfaceTemplate(row.id, { name: e.target.value })} />
                          },
                          {
                            title: "方法",
                            width: 110,
                            render: (_, row: InterfaceTemplate) => (
                              <Select
                                value={row.method}
                                style={{ width: 95 }}
                                options={["GET", "POST", "PUT", "DELETE"].map((item) => ({ label: item, value: item }))}
                                onChange={(v) => patchInterfaceTemplate(row.id, { method: v })}
                              />
                            )
                          },
                          {
                            title: "路径",
                            width: 460,
                            render: (_, row: InterfaceTemplate) => (
                              <Tooltip title={row.path || "未配置路径"}>
                                <Input
                                  value={row.path}
                                  style={{ width: "100%" }}
                                  onChange={(e) => patchInterfaceTemplate(row.id, { path: e.target.value })}
                                />
                              </Tooltip>
                            )
                          },
                          { title: "提取变量", width: 220, ellipsis: true, render: (_, row) => row.extractors.map((x) => x.key).join(", ") || "-" },
                          {
                            title: "操作",
                            width: 210,
                            render: (_, row: InterfaceTemplate) => (
                              <Space>
                                  <Button size="small" onClick={() => { setEditingTemplate(row); setTemplateModalOpen(true); setDebugResult(null); }}>编辑</Button>
                                  <Button size="small" onClick={() => { setControlDebugTarget(row); setDebugResult(null); }}>调试</Button>
                                <Popconfirm title="删除当前控制层接口？" description="删除后会从控制层场景中移除此接口。" okText="删除" cancelText="取消" onConfirm={() => removeInterfaceTemplate(row.id)}>
                                  <Button danger size="small">删除</Button>
                                </Popconfirm>
                              </Space>
                            )
                          }
                        ]}
                        scroll={{ x: 1280 }}
                      />
                      {assetMode === "none" ? (
                        <Space wrap>
                          <Button type="primary" onClick={() => setControlWorkStep("scenarios")}>下一步：场景编排</Button>
                          <Button onClick={() => setControlWorkStep("execution")}>直接去执行配置</Button>
                        </Space>
                      ) : null}
                    </Space>
                  </Card>
                )}
                {controlWorkStep === "scenarios" && (
                  <Card size="small" title={assetMode === "none" ? "控制层场景编排" : undefined} extra={<Button size="small" type="primary" onClick={() => createScenario()}>新增场景</Button>}>
                    <Space direction="vertical" style={{ width: "100%" }} size={8}>
                      <Table
                        rowKey="id"
                        size="small"
                        pagination={false}
                        dataSource={model.scenarios}
                        columns={[
                          { title: "场景ID", dataIndex: "id", width: 190 },
                          {
                            title: "名称",
                            width: 220,
                            render: (_, row: ScenarioModel) => <Input value={row.name} onChange={(e) => patchScenario({ ...row, name: e.target.value })} />
                          },
                          { title: "模式", width: 140, render: () => <Tag color="blue">顺序执行</Tag> },
                          {
                            title: "接口顺序",
                            render: (_, row: ScenarioModel) => (
                              <Select
                                mode="multiple"
                                style={{ width: "100%" }}
                                value={(row.steps || []).map((step) => step.templateId)}
                                options={model.templates.map((item) => ({ label: `${item.name} (${item.id})`, value: item.id }))}
                                onChange={(ids) => updateControlScenarioInterfaces(row.id, ids)}
                              />
                            )
                          },
                          {
                            title: "变量流",
                            width: 360,
                            render: (_, row: ScenarioModel) => {
                              const csvKeys = new Set(csvVariableNames.map((item) => item.toLowerCase()));
                              const bindingTargets = new Set(row.steps.flatMap((step) => step.variableBindings.map((item) => item.to)));
                              const consumes = uniqueStrings(row.steps.flatMap((step) => {
                                const template = model.templates.find((item) => item.id === step.templateId);
                                const refs = template
                                  ? extractTemplateRefs([template.path, JSON.stringify(template.headers || {}), template.bodyTemplate || ""].join("\n"))
                                  : [];
                                return [...step.variableBindings.map((item) => item.to), ...refs];
                              }));
                              const produces = uniqueStrings(row.steps.flatMap((step) => model.templates.find((item) => item.id === step.templateId)?.extractors.map((extractor) => extractor.key) || []));
                              const consumeSource = (name: string) => {
                                if (bindingTargets.has(name)) return "binding";
                                if (csvKeys.has(name.toLowerCase())) return "csv";
                                if (BUILTIN_VARIABLES.has(name)) return "runtime";
                                return "context";
                              };
                              return (
                                <Space direction="vertical" size={6} style={{ width: "100%" }}>
                                  <div>
                                    <Text type="secondary">消费</Text>
                                    <div style={{ marginTop: 4 }}>
                                      {consumes.length ? consumes.map((name) => {
                                        const source = consumeSource(name);
                                        return (
                                          <Tag key={`consume-${name}`} color={source === "csv" ? "blue" : source === "binding" ? "green" : source === "runtime" ? "purple" : "orange"}>
                                            {name}{source === "csv" ? " CSV" : source === "binding" ? " 绑定" : source === "runtime" ? " 运行时" : ""}
                                          </Tag>
                                        );
                                      }) : <Text type="secondary">无</Text>}
                                    </div>
                                  </div>
                                  <div>
                                    <Text type="secondary">产出</Text>
                                    <div style={{ marginTop: 4 }}>
                                      {produces.length ? produces.map((name) => <Tag key={`produce-${name}`} color="green">{name}</Tag>) : <Text type="secondary">无</Text>}
                                    </div>
                                  </div>
                                </Space>
                              );
                            }
                          },
                          {
                            title: "操作",
                            width: 310,
                            render: (_, row: ScenarioModel) => (
                            <Space>
                              <Button size="small" onClick={() => setEditingControlFlowScenarioId(row.id)}>流程树</Button>
                              <Button size="small" onClick={() => downloadText(`${row.name || "scenario"}.json`, JSON.stringify(row, null, 2), "application/json")}>导出</Button>
                              <Popconfirm title="删除当前控制层场景？" description="删除后会从执行计划和真实业务场景引用中移除。" okText="删除" cancelText="取消" onConfirm={() => deleteScenarioById(row.id)} disabled={model.scenarios.length <= 1}>
                                <Button danger size="small" disabled={model.scenarios.length <= 1}>删除</Button>
                              </Popconfirm>
                            </Space>
                            )
                          }
                        ]}
                        scroll={{ x: 1050 }}
                      />
                      {assetMode === "none" ? (
                        <Space wrap>
                          <Button onClick={() => setControlWorkStep("interfaces")}>返回接口库</Button>
                          <Button type="primary" onClick={() => setControlWorkStep("execution")}>下一步：执行配置</Button>
                          <Button onClick={() => setControlWorkStep("status")}>跳到执行状态</Button>
                        </Space>
                      ) : null}
                    </Space>
                  </Card>
                )}
                {assetMode === "none" && controlWorkStep === "execution" && (
                  <>
                <LoadPlanEditor
                  value={controlLoadPlan}
                  onChange={patchControlLoadPlan}
                  title="控制层统一压测模型"
                  renderFixedDetails={() => <Checkbox.Group value={controlSelectedScenarioIds} options={runRows.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchControlRunScenarioSelection(ids as string[])} />}
                />
                <Space wrap style={{ width: "100%" }}>
                  <InputNumber addonBefore="并发" value={model.run.concurrency} style={{ width: 180, display: "none" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, concurrency: Number(v) || 1 } })} />
                  <InputNumber addonBefore="时长(s)" value={model.run.durationSec} style={{ width: 180, display: "none" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, durationSec: Number(v) || 1 } })} />
                  <InputNumber addonBefore="超时(s)" value={model.run.timeoutSec} style={{ width: 180 }} onChange={(v) => patchModel({ ...model, run: { ...model.run, timeoutSec: Number(v) || 1 } })} />
                </Space>
                {renderAgentAssignmentCard("控制器 Agent 压测分配")}
                <Space wrap style={{ width: "100%" }}>
                  <Select style={{ width: 200 }} value={model.run.mode} options={[{ label: "连接复用", value: "reuse_connection" }, { label: "新建连接", value: "new_connection" }]} onChange={(v) => patchModel({ ...model, run: { ...model.run, mode: v } })} />
                  <Space>
                    <Text>客户端公钥策略</Text>
                    <Select
                      style={{ width: 220 }}
                      value={model.run.wireGuardKeyStrategy || "per_user"}
                      options={[
                        { label: "按用户/devId生成", value: "per_user" },
                        { label: "固定客户端公钥", value: "static" },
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
                <Space wrap style={{ marginTop: 12 }}>
                  <Button onClick={() => setControlWorkStep("scenarios")}>返回场景编排</Button>
                  <Button type="primary" onClick={() => setControlWorkStep("status")}>下一步：执行状态</Button>
                </Space>
                  </>
                )}
                {assetMode === "none" && controlWorkStep === "status" && (
                  <Space wrap style={{ marginTop: 12 }}>
                    <Button onClick={() => setControlWorkStep("interfaces")}>回到接口库</Button>
                    <Button onClick={() => setControlWorkStep("scenarios")}>回到场景编排</Button>
                    <Button onClick={() => setControlWorkStep("execution")}>回到执行配置</Button>
                  </Space>
                )}
                  </Card>
                )}
                {runDomain === "business" && (
                <Card
                  id="business-test-card"
                  size="small"
                  title={<SectionTitle title={assetMode === "businessInterfaces" || assetMode === "businessScenarios" ? "业务访问资产" : "业务层访问测试"} help="业务接口库和业务场景库作为可复用资产；业务访问专项和真实业务场景会引用这些资产执行压测。" />}
                  extra={assetMode === "none" ? (
                    <Switch
                      checked={model.business.enabled}
                      onChange={(v) => patchModel({ ...model, business: { ...model.business, enabled: v } })}
                    />
                  ) : null}
                >
                  {model.business.enabled || assetMode === "businessInterfaces" || assetMode === "businessScenarios" ? (
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      {assetMode === "none" ? (
                        <Tabs
                          activeKey={businessWorkStep}
                          onChange={(key) => setBusinessWorkStep(key as BusinessWorkStep)}
                          items={[
                            { key: "execution", label: <RunDomainLabel title="执行配置" desc="负载/上下文/选择" /> },
                            { key: "status", label: <RunDomainLabel title="执行状态" desc="任务/日志/结果" /> }
                          ]}
                        />
                      ) : null}
                      {businessWorkStep === "execution" && (
                        <>
                      <LoadPlanEditor
                        value={businessLoadPlan}
                        onChange={patchBusinessLoadPlan}
                        title="业务访问统一压测模型"
                        extra={<Checkbox checked={model.business.insecureTLS} onChange={(e) => patchModel({ ...model, business: { ...model.business, insecureTLS: e.target.checked } })}>跳过业务 TLS 校验</Checkbox>}
                        renderFixedDetails={() => <Checkbox.Group value={businessSelectedScenarioIds} options={orderedBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchBusinessRunScenarioSelection(ids as string[])} />}
                        renderStageDetails={(stage) => renderStageScenarioPicker(stage, orderedBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id })), businessSelectedScenarioIds, (scenarioAssignments) => patchBusinessLoadPlan({ ...businessLoadPlan, model: "staircase", stages: businessLoadPlan.model === "staircase" ? businessLoadPlan.stages.map((item) => item.id === stage.id ? { ...item, scenarioIds: scenarioAssignments.map((assignment) => assignment.scenarioId), scenarioAssignments } : item) : [] }))}
                      />
                      {renderAgentAssignmentCard("业务访问 Agent 压测分配")}
                      <Space wrap>
                        <Button onClick={() => setBusinessWorkStep("scenarios")}>返回场景编排</Button>
                        <Button type="primary" onClick={() => setBusinessWorkStep("status")}>下一步：执行状态</Button>
                      </Space>
                        </>
                      )}
                      {businessWorkStep === "interfaces" && (
                        <>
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
                                  <Button size="small" onClick={() => openBusinessInterfaceEditor(row)}>编辑</Button>
                                  <Button size="small" onClick={() => { setBusinessDebugTarget(row); setBusinessDebugResult(null); }}>调试</Button>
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
                      <Space wrap>
                        <Button type="primary" onClick={() => setBusinessWorkStep("scenarios")}>下一步：场景编排</Button>
                        {assetMode === "none" ? <Button onClick={() => setBusinessWorkStep("execution")}>直接去执行配置</Button> : null}
                      </Space>
                        </>
                      )}
                      {businessWorkStep === "scenarios" && (
                        <>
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
                                  onChange={(v) => updateBusinessScenarioMode(row.id, v)}
                                />
                              )
                            },
                            {
                              title: "接口顺序",
                              render: (_, row) => (
                                <Select
                                  mode="multiple"
                                  style={{ width: "100%" }}
                                  value={(row.steps || []).map((step) => step.interface_id)}
                                  options={model.business.interfaces.map((item) => ({ label: `${item.name} (${item.id})`, value: item.id }))}
                                  onChange={(ids) => updateBusinessScenarioInterfaces(row.id, ids)}
                                />
                              )
                            },
                            {
                              title: "接口权重",
                              width: 260,
                              render: (_, row) => {
                                if (row.mode !== "weighted_random") return <Text type="secondary">顺序执行时按选择顺序调用</Text>;
                                const total = businessStepWeightTotal(row.steps || []);
                                return (
                                  <Space direction="vertical" size={4} style={{ width: "100%" }}>
                                    {(row.steps || []).filter((step) => step.enabled !== false).map((step) => {
                                      const iface = model.business.interfaces.find((item) => item.id === step.interface_id);
                                      return (
                                        <Space key={step.interface_id} size={6}>
                                          <Text style={{ width: 100 }} ellipsis>{iface?.name || step.interface_id}</Text>
                                          <InputNumber
                                            min={0}
                                            max={100}
                                            addonAfter="%"
                                            value={Number(step.weight || 0)}
                                            style={{ width: 120 }}
                                            onChange={(v) => updateBusinessScenarioStepWeight(row.id, step.interface_id, Number(v) || 0)}
                                          />
                                        </Space>
                                      );
                                    })}
                                    <Text type={total === 100 ? "secondary" : "danger"}>合计 {total}/100</Text>
                                  </Space>
                                );
                              }
                            },
                            {
                              title: "操作",
                              width: 170,
                              render: (_, row) => <Space><Button size="small" onClick={() => setEditingBusinessFlowScenarioId(row.id)}>流程树</Button><Button danger size="small" onClick={() => removeBusinessScenario(row.id)}>删除</Button></Space>
                            }
                          ]}
                          scroll={{ x: 1050 }}
                        />
                      </Card>
                      <Space wrap>
                        <Button onClick={() => setBusinessWorkStep("interfaces")}>返回接口与变量</Button>
                        {assetMode === "none" ? <Button type="primary" onClick={() => setBusinessWorkStep("execution")}>下一步：执行配置</Button> : null}
                        {assetMode === "none" ? <Button onClick={() => setBusinessWorkStep("status")}>跳到执行状态</Button> : null}
                      </Space>
                        </>
                      )}
                      {businessWorkStep === "status" && (
                        <>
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
                      {(businessRunning || businessJobs.length || businessSummaryRaw) ? (
                        <Card size="small" title="运行时观测">
                          <Space direction="vertical" style={{ width: "100%" }} size={8}>
                            <Space wrap size={20}>
                              <Text>任务数: <Text strong>{businessJobs.length}</Text></Text>
                              <Text>当前阶段: <Text strong>{businessCurrentPhase}</Text></Text>
                              <Text>计时: <Text strong>{businessJobs.length ? businessTimingText : "未启动"}</Text></Text>
                              <Text>请求数: <Text strong>{businessOverviewData.total || 0}</Text></Text>
                              <Text>成功率: <Text strong>{fixedNumber((businessOverviewData.successRate || 0) * 100)}%</Text></Text>
                              <Text>RPS: <Text strong>{fixedNumber(businessOverviewData.rps)}</Text></Text>
                              <Text>下载: <Text strong>{fixedNumber(businessOverviewData.downloadMbps, 3)} Mbps</Text></Text>
                              <Text>上传: <Text strong>{fixedNumber(businessOverviewData.uploadMbps, 3)} Mbps</Text></Text>
                            </Space>
                            <Table
                              rowKey="jobId"
                              size="small"
                              pagination={false}
                              dataSource={businessJobs}
                              locale={{ emptyText: "启动业务层压测后显示执行端任务状态。" }}
                              columns={[
                                { title: "任务", dataIndex: "label", width: 180 },
                                { title: "任务ID", dataIndex: "jobId", width: 260 },
                                { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                                { title: "场景", dataIndex: "scenarioNames", width: 240, render: (value?: string[]) => (value || []).join(" -> ") || "-" },
                                { title: "并发", dataIndex: "concurrency", width: 90 }
                              ]}
                              scroll={{ x: 980 }}
                            />
                            {businessPhaseRows.length ? <Table rowKey="key" size="small" pagination={false} dataSource={businessPhaseRows} columns={[{ title: "阶段", dataIndex: "name" }, { title: "样本", dataIndex: "total", width: 90 }, { title: "成功", dataIndex: "success", width: 90 }, { title: "失败", dataIndex: "fail", width: 90 }, { title: "RPS", dataIndex: "rps", width: 90, render: (value: number) => fixedNumber(value) }]} /> : null}
                          </Space>
                        </Card>
                      ) : null}
                      <Space>
                        <Button type="primary" onClick={() => confirmStartWithReadiness("业务层压测", startBusinessTest)} loading={businessPhase === "starting"} disabled={businessRunning}>开始业务层压测</Button>
                        <Button danger onClick={stopBusinessTest} loading={businessPhase === "stopping"} disabled={!businessRunning || businessPhase === "stopping"}>停止业务层压测</Button>
                        <Button onClick={() => { setView("result"); setResultSubView("business"); }}>查看业务层结果</Button>
                      </Space>
                      <Space wrap>
                        <Button onClick={() => setBusinessWorkStep("interfaces")}>回到接口与变量</Button>
                        <Button onClick={() => setBusinessWorkStep("scenarios")}>回到场景编排</Button>
                        <Button onClick={() => setBusinessWorkStep("execution")}>回到执行配置</Button>
                      </Space>
                      <Input.TextArea rows={6} value={businessLog.join("\n")} readOnly />
                        </>
                      )}
                    </Space>
                  ) : (
                    <Text type="secondary">关闭。开启后可基于控制层登录上下文独立启动业务层访问测试。</Text>
                  )}
                </Card>
                )}
                {runDomain === "tunnel" && (
                <Card
                  id="tunnel-test-card"
                  size="small"
                  title={<SectionTitle title="网络链路专项" help="通过本地或远程 Agent 调用 iperf3，适合观察 WireGuard 隧道吞吐、丢包率、jitter 和长时间稳定性。" />}
                  extra={
                    <Switch
                      checked={model.tunnel.enabled}
                      onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, enabled: v } })}
                    />
                  }
                >
                  {model.tunnel.enabled ? (
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <Tabs
                        activeKey={tunnelWorkStep}
                        onChange={(key) => setTunnelWorkStep(key as TunnelWorkStep)}
                        items={[
                          { key: "topology", label: <RunDomainLabel title="拓扑配置" desc="Server/协议/带宽" /> },
                          { key: "execution", label: <RunDomainLabel title="执行状态" desc="任务/日志/结果" /> }
                        ]}
                      />
                      {tunnelWorkStep === "topology" && (
                        <>
                      <Space wrap>
                        <Text>iperf3 Server</Text>
                        <Select
                          style={{ width: 240 }}
                          value={model.tunnel.autoServerEnabled ? "agent" : "custom"}
                          options={[
                            { label: "自定义 Server", value: "custom" },
                            { label: "使用已有 Agent", value: "agent" }
                          ]}
                          onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, autoServerEnabled: v === "agent" } })}
                        />
                        {model.tunnel.autoServerEnabled ? (
                          <Select
                            style={{ width: 320 }}
                            placeholder={model.run.remoteEnabled ? "选择 Server Agent" : "本地执行端"}
                            value={model.run.remoteEnabled ? (model.tunnel.serverAgentId || undefined) : "local"}
                            disabled={!model.run.remoteEnabled}
                            options={
                              model.run.remoteEnabled
                                ? selectedAgents.map((agent) => ({
                                    label: `${agentDisplayName(agent)} (${agent.host || safeUrlHostname(agent.base_url) || agent.base_url})`,
                                    value: agent.id
                                  }))
                                : [{ label: "本地执行端 (127.0.0.1)", value: "local" }]
                            }
                            onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, serverAgentId: v } })}
                          />
                        ) : (
                          <Input
                            placeholder="192.168.91.202"
                            value={model.tunnel.server}
                            style={{ width: 320 }}
                            onChange={(e) => patchModel({ ...model, tunnel: { ...model.tunnel, server: e.target.value } })}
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
                        </>
                      )}
                      {tunnelWorkStep === "execution" && (
                        <>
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
                      {(tunnelRunning || tunnelJobs.length || tunnelSummaries.length) ? (
                        <Card size="small" title="运行时观测">
                          <Space direction="vertical" style={{ width: "100%" }} size={8}>
                            <Space wrap size={20}>
                              <Text>任务数: <Text strong>{tunnelJobs.length}</Text></Text>
                              <Text>计时: <Text strong>{tunnelJobs.length ? tunnelTimingText : "未启动"}</Text></Text>
                              <Text>样本数: <Text strong>{tunnelDisplayRows.length}</Text></Text>
                              <Text>协议: <Text strong>{model.tunnel.protocol.toUpperCase()}</Text></Text>
                              <Text>并行流: <Text strong>{model.tunnel.parallel}</Text></Text>
                              <Text>计划时长: <Text strong>{formatDurationSec(model.tunnel.durationSec)}</Text></Text>
                            </Space>
                            <Table
                              rowKey="jobId"
                              size="small"
                              pagination={false}
                              dataSource={tunnelJobs}
                              locale={{ emptyText: "启动网络链路专项后显示 iperf3 任务状态。" }}
                              columns={[
                                { title: "任务", dataIndex: "label", width: 180 },
                                { title: "任务ID", dataIndex: "jobId", width: 260 },
                                { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                                { title: "Server", dataIndex: "server", width: 180, render: (value: string) => value || model.tunnel.server || "-" },
                                { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                              ]}
                              scroll={{ x: 900 }}
                            />
                          </Space>
                        </Card>
                      ) : null}
                      <Space>
                        <Button type="primary" onClick={() => confirmStartWithReadiness("网络链路专项", startTunnelTest)} loading={tunnelPhase === "starting"} disabled={tunnelRunning}>开始链路测试</Button>
                        <Button danger onClick={stopTunnelTest} loading={tunnelPhase === "stopping"} disabled={!tunnelRunning || tunnelPhase === "stopping"}>停止链路测试</Button>
                        <Button onClick={() => setView("result")}>查看链路结果</Button>
                      </Space>
                      <Input.TextArea rows={5} value={tunnelLog.join("\n")} readOnly />
                        </>
                      )}
                    </Space>
                  ) : (
                    <Text type="secondary">关闭。开启后可单独启动 iperf3 网络链路专项，不依赖下方控制层压测按钮。</Text>
                  )}
                </Card>
                )}
                {runDomain === "control" && assetMode === "none" && controlWorkStep === "status" && (
                  <Card
                    size="small"
                    title={<SectionTitle title="控制层执行" help="开始压测会真实调用执行端 API。当前 Job 状态会持续回写到日志和结果展示。" />}
                  >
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
                {(running || executionJobs.length || summaryRaw) ? (
                  <Card size="small" title="运行时观测">
                    <Space direction="vertical" style={{ width: "100%" }} size={8}>
                      <Space wrap size={20}>
                        <Text>当前阶段任务数: <Text strong>{controlLiveObservation?.jobRows.length || 0}</Text></Text>
                        {controlLiveObservation?.currentStage ? <Text>当前阶段: <Text strong>{controlLiveObservation.currentStage}</Text></Text> : null}
                        <Text>阶段已耗时: <Text strong>{controlLiveObservation?.elapsedSec || 0}s</Text></Text>
                        <Text>阶段剩余: <Text strong>{controlLiveObservation?.remainingSec || 0}s</Text></Text>
                        <Text>样本数: <Text strong>{controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.total_steps || 0}</Text></Text>
                        <Text>成功样本: <Text strong>{controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.success || 0}</Text></Text>
                        <Text>失败样本: <Text strong type={Number(controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.fail || 0) > 0 ? "danger" : undefined}>{controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.fail || 0}</Text></Text>
                      </Space>
                      {(controlLiveObservation?.plannedSec || 0) > 0 ? <Progress percent={Math.min(100, Number(((Number(controlLiveObservation?.elapsedSec || 0) / Number(controlLiveObservation?.plannedSec || 1) * 100).toFixed(1))))} status={runPhase === "failed" ? "exception" : running ? "active" : "normal"} /> : null}
                      {controlLiveObservation?.stageRows?.length ? <Table rowKey="key" size="small" pagination={false} dataSource={controlLiveObservation.stageRows} columns={[{ title: "阶段", dataIndex: "name" }, { title: "并发", dataIndex: "concurrency", width: 90 }, { title: "样本", dataIndex: "total_steps", width: 90 }, { title: "成功", dataIndex: "success", width: 90 }, { title: "失败", dataIndex: "fail", width: 90 }, { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) }]} /> : null}
                      <Table
                        rowKey="jobId"
                        size="small"
                        pagination={false}
                        dataSource={controlLiveObservation?.jobRows || []}
                        locale={{ emptyText: "当前阶段尚未启动执行端任务。" }}
                        columns={[
                          { title: "任务", dataIndex: "agent", width: 180 },
                          { title: "任务ID", dataIndex: "jobId", width: 260 },
                          { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                          { title: "并发", dataIndex: "concurrency", width: 90 }
                        ]}
                        scroll={{ x: 900 }}
                      />
                    </Space>
                  </Card>
                ) : null}
                <Space>
                  <Button type="primary" onClick={() => confirmStartWithReadiness("控制层压测", startRunMature)} loading={runPhase === "starting"} disabled={running}>开始压测</Button>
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
                <Input.TextArea rows={10} value={execLog.join("\n")} readOnly />
                  </Card>
                )}
              </Space>
            </Card>
          )}

          {view === "agents" && (
            <Card bordered={false} title="Agent 管理">
              <Space direction="vertical" style={{ width: "100%" }} size={12}>
                <div className="agent-summary-grid">
                  <Card size="small" className="metric-card">
                    <Text type="secondary">在线节点</Text>
                    <div>{agents.filter((agent) => agent.status === "online").length}/{agents.length}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">版本达标</Text>
                    <div>{agents.filter((agent) => agentUpdateState(agent).status === "latest").length}/{agents.length}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">多 WG 能力</Text>
                    <div>{agents.filter((agent) => agent.namespace_mode).length}/{agents.length}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">iperf3 可用</Text>
                    <div>{agents.filter((agent) => agent.iperf3_available).length}/{agents.length}</div>
                  </Card>
                </div>
                <Space className="agent-toolbar" wrap>
                  <Input addonBefore="Agent地址" placeholder="http://192.168.91.201:18080" value={agentBaseUrl} style={{ width: 360 }} onChange={(e) => setAgentBaseUrl(e.target.value)} />
                  <Input addonBefore="名称" placeholder="可选" value={agentName} style={{ width: 220 }} onChange={(e) => setAgentName(e.target.value)} />
                  <Input.Password addonBefore="Token" placeholder="可选；与安全安装命令保持一致" value={agentToken} style={{ width: 320 }} onChange={(e) => setAgentToken(e.target.value)} />
                  <Button type="primary" onClick={saveManualAgent}>保存并探测</Button>
                  <Button onClick={fetchAgents}>刷新 Agent</Button>
                  <Button loading={runtimeCheckLoading} onClick={runRuntimeCheck}>环境自检</Button>
                  <Button onClick={showInstallCommand}>Agent手册</Button>
                  <Button onClick={copyInstallCommand}>复制安装/更新命令</Button>
                </Space>
                {renderSSHManagedAgentPanel()}
              <Table
                rowKey="id"
                dataSource={agents}
                rowClassName={(agent: Agent) => agent.status === "online" ? "agent-row-online" : "agent-row-offline"}
                tableLayout="fixed"
                className="agent-table"
                scroll={{ x: 1180 }}
                pagination={{ pageSize: 8 }}
                columns={[
                  {
                    title: "节点",
                    width: 330,
                    render: (_, agent: Agent) => (
                      <Space direction="vertical" size={2} style={{ width: "100%" }}>
                        <Space size={6} wrap>
                          <Text strong ellipsis style={{ maxWidth: 190 }}>{agentDisplayName(agent)}</Text>
                          {agentStatusTag(agent.status)}
                          {agent.transport === "ssh_tunnel" ? <Tag color="geekblue">SSH托管</Tag> : null}
                          {agent.auth_token ? <Tag color="blue">Token</Tag> : <Tag>无Token</Tag>}
                        </Space>
                        <Text type="secondary" ellipsis>{agent.base_url || "-"}</Text>
                        <Text type="secondary" ellipsis>ID: {agent.id || "-"}</Text>
                      </Space>
                    )
                  },
                  {
                    title: "版本",
                    dataIndex: "version",
                    width: 210,
                    render: (_: unknown, agent: Agent) => {
                      const state = agentUpdateState(agent);
                      return (
                        <Space direction="vertical" size={1}>
                          <Tag color={state.color}>{state.status === "latest" ? (agent.version || state.label) : `${agent.version || "版本未知"} (${state.label})`}</Tag>
                          <Tooltip title={agent.bundle_revision || "远端尚未上报构建清单"}><Text type="secondary" ellipsis style={{ maxWidth: 190 }}>{agentBuildRevisionLabel(agent)}</Text></Tooltip>
                        </Space>
                      );
                    }
                  },
                  {
                    title: "资源 / 任务",
                    width: 150,
                    render: (_, agent: Agent) => (
                      <Space direction="vertical" size={2}>
                        <Text>{agentResourceText(agent)}</Text>
                        <Text type="secondary">任务 {agent.jobs_running || 0}/{agent.jobs_total || 0}</Text>
                      </Space>
                    )
                  },
                  {
                    title: "能力",
                    width: 360,
                    render: (_, agent: Agent) => (
                      <Space direction="vertical" size={4} style={{ width: "100%" }}>
                        <Space size={4} wrap>
                          {capabilityTag(agent.business_loader, "business", "business缺失")}
                          {capabilityTag(agent.wg_loader, "wg-loader", "wg-loader缺失", true)}
                          {capabilityTag(agent.namespace_mode, "多WG", "多WG未就绪", true)}
                          {capabilityTag(agent.iperf3_available, "iperf3", "iperf3不可用")}
                        </Space>
                        {agent.iperf3_available ? (
                          <Text type="secondary" ellipsis>{agent.iperf3_version || "iperf3 可用"} | {agent.iperf3_source || agent.iperf3_path || "-"}</Text>
                        ) : (
                          <Text type="danger" ellipsis>{agent.iperf3_error || "iperf3 不可用"}</Text>
                        )}
                      </Space>
                    )
                  },
                  {
                    title: "最近状态",
                    width: 190,
                    render: (_, agent: Agent) => (
                      <Space direction="vertical" size={2}>
                        <Text type={agent.last_error ? "danger" : "secondary"} ellipsis style={{ maxWidth: 170 }}>{agent.last_error || "无错误"}</Text>
                        <Text type="secondary">{agent.last_seen ? new Date(agent.last_seen).toLocaleString() : "-"}</Text>
                      </Space>
                    )
                  },
                  {
                    title: "操作",
                    width: 190,
                    fixed: "right",
                    render: (_, agent: Agent) => (
                      <Space direction="vertical" size={4}>
                        <Button size="small" onClick={() => updateRemoteAgent(agent)} disabled={agentUpdateState(agent).status === "latest"}>更新</Button>
                        <Button size="small" onClick={() => diagnoseAgent(agent)}>诊断</Button>
                        <Button size="small" onClick={() => showAgentRuntimeInfo(agent)}>运行信息</Button>
                        {agent.transport === "ssh_tunnel" ? <Button size="small" onClick={() => disconnectSSHAgent(agent)}>断开隧道</Button> : null}
                        <Button danger size="small" onClick={() => deleteAgent(agent)}>删除</Button>
                      </Space>
                    )
                  },
                ]}
              />
              </Space>
            </Card>
          )}

          {view === "result" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }} wrap>
                <SectionTitle
                  title={
                    resultSubView === "control" ? "控制层结果" :
                    resultSubView === "business" ? "业务层结果" :
                    resultSubView === "tunnel" ? "隧道链路结果" :
                    resultSubView === "raw" ? "原始数据" :
                    "真实业务场景结果"
                  }
                  help="结果页已拆分为左侧子菜单。真实业务场景用于业务容量结论；控制层、业务层、网络链路和原始数据用于专项诊断。"
                />
                <Button type="primary" onClick={() => summaryInputRef.current?.click()}>导入 summary.json</Button>
                <input ref={summaryInputRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => loadSummary(e.target.files?.[0])} />
                <Button
                  onClick={() => {
                    if (activeHistoryId && !historyCompareIds.includes(activeHistoryId)) {
                      setHistoryCompareIds([...historyCompareIds, activeHistoryId]);
                    }
                    setView("history");
                  }}
                >
                  到历史任务对比
                </Button>
                <Text type="secondary">来源: {currentResultTaskLabel}</Text>
                <HelpTip title="当前来源表示页面正在展示的任务或导入数据。切换左侧结果子菜单不会改变数据来源，只改变分析视角。" />
              </Space>

              {resultSubView === "scenario" ? (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  {mixedBusinessConclusion ? (
                    <>
                      <Card
                        size="small"
                        title="业务容量结论"
                        extra={<Tag color={mixedBusinessConclusion.pass ? "green" : "red"}>{mixedBusinessConclusion.pass ? "通过" : "未通过"}</Tag>}
                      >
                        <Space wrap size={24}>
                          <Text>计划并发: <Text strong>{mixedBusinessConclusion.configuredConcurrency}</Text></Text>
                          <Text>累计场景: <Text strong>{mixedBusinessConclusion.journeyAttempts}</Text></Text>
                          <Text>完成场景: <Text strong>{mixedBusinessConclusion.completedUsers}</Text></Text>
                          <Text>失败场景: <Text strong type={mixedBusinessConclusion.failedUsers > 0 ? "danger" : undefined}>{mixedBusinessConclusion.failedUsers}</Text></Text>
                          <Text>在线有效峰值: <Text strong>{mixedBusinessConclusion.onlineUsers}</Text></Text>
                          <Text>Ready峰值: <Text strong>{mixedBusinessConclusion.readyClients}</Text></Text>
                          <Text>业务请求: <Text strong>{mixedBusinessConclusion.businessRequests}</Text></Text>
                          <Text>业务成功率: <Text strong>{fixedNumber(mixedBusinessConclusion.businessSuccessRate * 100)}%</Text></Text>
                          <Text>业务RPS: <Text strong>{fixedNumber(mixedBusinessConclusion.businessRps)}</Text></Text>
                          <Text>业务P95: <Text strong>{fixedNumber(mixedBusinessConclusion.businessP95)} ms</Text></Text>
                          <Text>计划时长: <Text strong>{formatDurationSec(mixedBusinessConclusion.plannedSec)}</Text></Text>
                          <Text>实际耗时: <Text strong>{formatDurationSec(mixedBusinessConclusion.elapsedSec)}</Text></Text>
                        </Space>
                      </Card>
                      {realBusinessScenarioMetricRows.length ? (
                        <Card size="small" title="业务场景性能">
                          <Table
                            rowKey="scenarioId"
                            size="small"
                            pagination={false}
                            dataSource={realBusinessScenarioMetricRows}
                            columns={[
                              { title: "场景", dataIndex: "scenarioName" },
                              { title: "场景TPS", dataIndex: "scenarioTps", width: 110, render: (v: number) => fixedNumber(v) },
                              { title: "完成", dataIndex: "completed", width: 90 },
                              { title: "失败", dataIndex: "failed", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                              { title: "成功率", dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(Number(v || 0) * 100)}%` },
                              { title: "平均(ms)", dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "P95(ms)", dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "P99(ms)", dataIndex: "p99Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
                            ]}
                          />
                        </Card>
                      ) : null}
                      {realBusinessReadyDiagnostics ? (
                        <Card
                          size="small"
                          title="场景可信度"
                          extra={
                            <Tag color={realBusinessReadyDiagnostics.credibility.level === "trusted" ? "green" : realBusinessReadyDiagnostics.credibility.level === "review" ? "orange" : "red"}>
                              {realBusinessReadyDiagnostics.credibility.level === "trusted" ? "可信" : realBusinessReadyDiagnostics.credibility.level === "review" ? "需复核" : "不可信"}
                            </Tag>
                          }
                        >
                          <Space direction="vertical" style={{ width: "100%" }} size={10}>
                            <Space wrap size={16}>
                              <Text>观测模式: <Text strong>{realBusinessReadyDiagnostics.mode}</Text></Text>
                              <Text>Ready成功: <Text strong>{realBusinessReadyDiagnostics.total_ok}</Text></Text>
                              <Text>Ready失败: <Text strong type={realBusinessReadyDiagnostics.total_fail > 0 ? "danger" : undefined}>{realBusinessReadyDiagnostics.total_fail}</Text></Text>
                              <Text>主要归因: <Text strong>{realBusinessReadyDiagnostics.credibility.primary_domain || "-"}</Text></Text>
                            </Space>
                            {(realBusinessReadyDiagnostics.credibility.reasons || []).length ? (
                              <Space direction="vertical" size={4}>
                                {(realBusinessReadyDiagnostics.credibility.reasons || []).map((reason) => <Text key={reason} type="secondary">{reason}</Text>)}
                              </Space>
                            ) : null}
                            {realBusinessReadyDiagnostics.reason_top?.length ? (
                              <Table
                                rowKey={(row) => `${row.stage}-${row.reason}`}
                                size="small"
                                pagination={false}
                                dataSource={realBusinessReadyDiagnostics.reason_top}
                                columns={[
                                  { title: "阶段", dataIndex: "stage", width: 150 },
                                  { title: "原因", dataIndex: "reason" },
                                  { title: "次数", dataIndex: "count", width: 90 }
                                ]}
                              />
                            ) : null}
                          </Space>
                        </Card>
                      ) : null}
                      {realBusinessLiveObservation ? (
                        <Card size="small" title="运行时观测">
                          <Space direction="vertical" style={{ width: "100%" }} size={10}>
                            <Space wrap size={24}>
                              <Text>计划并发: <Text strong>{realBusinessLiveObservation?.configuredConcurrency || 0}</Text></Text>
                              <Text>活跃线程: <Text strong>{realBusinessLiveObservation?.activeWorkers || 0}</Text></Text>
                              <Text>在线有效: <Text strong>{realBusinessLiveObservation?.onlineEffective || 0}</Text> / {fixedNumber(realBusinessLiveObservation?.onlineRate || 0)}%</Text>
                              <Text>Ready客户端: <Text strong>{realBusinessLiveObservation?.readyClients || 0}</Text> / {fixedNumber(realBusinessLiveObservation?.readyRate || 0)}%</Text>
                              <Text>累计场景: <Text strong>{realBusinessLiveObservation?.journeyAttempts || 0}</Text></Text>
                              <Text>失败场景: <Text strong type={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "danger" : undefined}>{realBusinessLiveObservation?.failedJourneys || 0}</Text></Text>
                              <Text>业务RPS: <Text strong>{fixedNumber(realBusinessLiveObservation?.businessRps || 0)}</Text></Text>
                              <Text>剩余: <Text strong>{formatDurationSec(realBusinessLiveObservation?.remainingSec || 0)}</Text></Text>
                            </Space>
                            <Progress percent={(realBusinessLiveObservation?.plannedSec || 0) > 0 ? Math.min(100, Number((((realBusinessLiveObservation?.elapsedSec || 0) / (realBusinessLiveObservation?.plannedSec || 1) * 100).toFixed(1)))) : 0} status={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "exception" : "active"} />
                          </Space>
                        </Card>
                      ) : null}
                      {realBusinessAcceptanceConclusion ? (
                        <Card
                          size="small"
                          title="真实业务验收结论"
                          extra={<Tag color={realBusinessAcceptanceConclusion.status === "accepted" ? "green" : "orange"}>{realBusinessAcceptanceConclusion.status === "accepted" ? "可作为候选容量" : "需复核"}</Tag>}
                        >
                          <Space direction="vertical" style={{ width: "100%" }} size={10}>
                            <Alert
                              type={realBusinessAcceptanceConclusion.status === "accepted" ? "success" : "warning"}
                              showIcon
                              message={realBusinessAcceptanceConclusion.title}
                              description={`推荐容量：${realBusinessAcceptanceConclusion.recommendedCapacity}；峰值并发：${realBusinessAcceptanceConclusion.peakConcurrency}；在线有效峰值：${realBusinessAcceptanceConclusion.maxReadyUsers}；业务能力：${realBusinessAcceptanceConclusion.businessCapability}`}
                            />
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                              <Card size="small" title="结论证据">
                                <Space direction="vertical" size={4}>
                                  {realBusinessAcceptanceConclusion.evidence.map((item: string, index: number) => <Text key={index}>{item}</Text>)}
                                </Space>
                              </Card>
                              <Card size="small" title="未通过/风险原因">
                                <Space direction="vertical" size={4}>
                                  {realBusinessAcceptanceConclusion.failedReasons.map((item: string, index: number) => <Text key={index} type={item.includes("未发现") ? undefined : "warning"}>{item}</Text>)}
                                </Space>
                              </Card>
                              <Card size="small" title="下一轮建议">
                                <Space direction="vertical" size={4}>
                                  {realBusinessAcceptanceConclusion.nextActions.map((item: string, index: number) => <Text key={index}>{index + 1}. {item}</Text>)}
                                </Space>
                              </Card>
                            </div>
                          </Space>
                        </Card>
                      ) : null}
                      {realBusinessCapacityConclusionRows.length ? (
                        <Card size="small" title="容量评估摘要">
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={realBusinessCapacityConclusionRows}
                            columns={[
                              { title: "评估项", dataIndex: "name", width: 150 },
                              { title: "结论值", dataIndex: "value", width: 180, render: (v: string, row: any) => <Text strong type={row.status === "warn" ? "warning" : undefined}>{v}</Text> },
                              { title: "状态", dataIndex: "status", width: 90, render: (v: string) => <Tag color={v === "ready" ? "green" : "orange"}>{v === "ready" ? "可信" : "需复核"}</Tag> },
                              { title: "解释", dataIndex: "detail" }
                            ]}
                          />
                        </Card>
                      ) : null}
                      <Card size="small" title="结论建议">
                        <Space direction="vertical" style={{ width: "100%" }}>
                          {mixedBusinessSuggestions.map((item, index) => (
                            <Alert key={index} type={item.includes("通过") ? "success" : item.includes("暂无") ? "info" : "warning"} showIcon message={item} />
                          ))}
                        </Space>
                      </Card>
                      {mixedLoadStageRows.length ? (
                        <Card size="small" title="真实业务压测阶段趋势">
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 12 }}>
                            <ReactECharts style={{ height: 300 }} option={realBusinessStageCapacityChartOption(mixedLoadStageRows)} />
                            <ReactECharts style={{ height: 300 }} option={realBusinessStageQualityChartOption(mixedLoadStageRows)} />
                          </div>
                        </Card>
                      ) : null}
                      {mixedFailureAttributionRows.some((row) => row.fail > 0) ? (
                        <Card size="small" title="瓶颈占比视图">
                          <ReactECharts style={{ height: 280 }} option={realBusinessBottleneckChartOption(mixedFailureAttributionRows)} />
                        </Card>
                      ) : null}
                      {realBusinessAgentResultRows.length ? (
                        <Card size="small" title="Agent执行贡献">
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={realBusinessAgentResultRows}
                            columns={[
                              { title: "Agent", dataIndex: "agent" },
                              { title: "状态", dataIndex: "status", width: 90, render: (v: string) => <Tag color={v === "done" ? "green" : v === "failed" ? "red" : "blue"}>{v}</Tag> },
                              { title: "分配并发", dataIndex: "plannedConcurrency", width: 100 },
                              { title: "完成/累计场景", width: 130, render: (_, row: any) => `${row.completedUsers}/${row.totalUsers}` },
                              { title: "Ready", dataIndex: "readyClients", width: 90 },
                              { title: "Ready率", dataIndex: "readyRate", width: 100, render: (v: number) => `${fixedNumber(v)}%` },
                              { title: "失败", dataIndex: "failedUsers", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                              { title: "业务RPS", dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "业务P95", dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" },
                              { title: "错误", dataIndex: "error", ellipsis: true, render: (v: string) => v || "-" }
                            ]}
                          />
                        </Card>
                      ) : null}
                      {realBusinessMetricRows.length ? (
                        <Card size="small" title="性能指标解释与映射">
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={realBusinessMetricRows}
                            columns={[
                              { title: "层级", dataIndex: "layer", width: 120, render: (v: string) => <Tag>{v}</Tag> },
                              { title: "指标", dataIndex: "metric", width: 150 },
                              { title: "当前值", dataIndex: "value", width: 150, render: (v: string, row: ReportMetricMappingRow) => <Text strong>{v}{row.unit ? ` ${row.unit}` : ""}</Text> },
                              { title: "口径", dataIndex: "sourceType", width: 100 },
                              { title: "数据来源", dataIndex: "source", ellipsis: true },
                              { title: "解释", dataIndex: "interpretation", ellipsis: true },
                              { title: "口径限制", dataIndex: "limitation", ellipsis: true }
                            ]}
                          />
                        </Card>
                      ) : null}
                      {mixedFailureAttributionRows.length ? (
                        <Card size="small" title="瓶颈归因">
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={mixedFailureAttributionRows}
                            columns={[
                              { title: "归因域", dataIndex: "domain", width: 140, render: (v: string, row: any) => <Tag color={mixedPrimaryBottleneck?.key === row.key ? "red" : "blue"}>{v}</Tag> },
                              { title: "成功", dataIndex: "success", width: 90 },
                              { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                              { title: "错误率", dataIndex: "errorRate", width: 100, render: (v: number) => `${fixedNumber(v)}%` },
                              { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "P95", dataIndex: "p95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" },
                              { title: "定位建议", dataIndex: "advice" }
                            ]}
                          />
                        </Card>
                      ) : null}
                      {realBusinessScenarioResultRows.length ? (
                        <Card size="small" title="业务场景归因">
                          <Space direction="vertical" style={{ width: "100%" }} size={10}>
                            <ReactECharts style={{ height: 280 }} option={realBusinessScenarioAttributionChartOption(realBusinessScenarioResultRows)} />
                            <Table
                              rowKey="key"
                              size="small"
                              pagination={false}
                              dataSource={realBusinessScenarioResultRows}
                              expandable={{
                                rowExpandable: (row: any) => Boolean(row.stepResults?.length),
                                expandedRowRender: (row: any) => (
                                  <Table
                                    rowKey="key"
                                    size="small"
                                    pagination={false}
                                    dataSource={row.stepResults || []}
                                    columns={[
                                      { title: "序号", dataIndex: "index", width: 70 },
                                      { title: "动作节点", dataIndex: "name", width: 160 },
                                      { title: "流程节点", dataIndex: "flowNodeKind", width: 100, render: (v: string) => v || "步骤" },
                                      { title: "循环", dataIndex: "flowIteration", width: 80, render: (v: number) => v > 0 ? `第${v}轮` : "-" },
                                      { title: "节点路径", dataIndex: "flowPath", width: 240, ellipsis: true, render: (v: string) => v || "-" },
                                      { title: "随机分支", dataIndex: "flowBranch", width: 120, render: (v: string) => v || "-" },
                                      { title: "生命周期", dataIndex: "phase", width: 110, render: (v: string) => REAL_BUSINESS_PHASE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                                      { title: "执行策略", dataIndex: "runMode", width: 110, render: (v: string) => REAL_BUSINESS_RUN_MODE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                                      { title: "底层阶段", dataIndex: "stage", width: 110 },
                                      { title: "引用资产", dataIndex: "asset", width: 220 },
                                      { title: "成功", dataIndex: "success", width: 80 },
                                      { title: "失败", dataIndex: "fail", width: 80, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                                      { title: "输入变量", dataIndex: "inputVars", ellipsis: true },
                                      { title: "输出变量", dataIndex: "outputVars", ellipsis: true },
                                      {
                                        title: "定位信息",
                                        dataIndex: "reason",
                                        ellipsis: true,
                                        render: (v: string, step: any) => v || (step.missingVars ? `缺少变量: ${step.missingVars}` : "-")
                                      }
                                    ]}
                                  />
                                )
                              }}
                              columns={[
                                { title: "业务场景", dataIndex: "name" },
                                { title: "样本轮次", dataIndex: "samples", width: 100 },
                                { title: "累计场景", dataIndex: "totalUsers", width: 100 },
                                { title: "完成场景", dataIndex: "completedUsers", width: 100 },
                                { title: "失败场景", dataIndex: "failedUsers", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                                { title: "Ready峰值", dataIndex: "readyClients", width: 100 },
                                { title: "业务成功/失败", width: 130, render: (_: unknown, row: any) => `${row.businessSuccess}/${row.businessFail}` },
                                { title: "业务RPS", dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                                { title: "业务P95", dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" }
                              ]}
                            />
                          </Space>
                        </Card>
                      ) : null}
                      {mixedLoadStageRows.length ? (
                        <Card size="small" title="压测阶段结果">
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={mixedLoadStageRows}
                            columns={[
                              { title: "序号", dataIndex: "index", width: 70 },
                              { title: "阶段", dataIndex: "name", width: 140 },
                              { title: "时长", dataIndex: "durationSec", width: 100, render: (v: number) => formatDurationSec(v) },
                              { title: "并发", dataIndex: "concurrency", width: 90 },
                              { title: "完成", dataIndex: "completedUsers", width: 90 },
                              { title: "失败", dataIndex: "failedUsers", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                              { title: "Ready客户端", dataIndex: "readyClients", width: 110 },
                              { title: "业务RPS", dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "业务P95", dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" }
                            ]}
                          />
                        </Card>
                      ) : null}
                      {realBusinessJourneyDebugRows.length ? (
                        <Card size="small" title="场景调试样本">
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={{ pageSize: 10, showSizeChanger: false }}
                            dataSource={realBusinessJourneyDebugRows}
                            columns={[
                              { title: "Agent", dataIndex: "agent", width: 140, ellipsis: true },
                              { title: "虚拟用户", dataIndex: "user", width: 120, ellipsis: true },
                              { title: "状态", dataIndex: "state", width: 90, render: (v: string) => <Tag color={v === "failed" ? "red" : v === "done" ? "green" : "blue"}>{v || "-"}</Tag> },
                              { title: "序号", dataIndex: "index", width: 70 },
                              { title: "动作节点", dataIndex: "name", width: 160, ellipsis: true },
                              { title: "生命周期", dataIndex: "phase", width: 110, render: (v: string) => REAL_BUSINESS_PHASE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                              { title: "执行策略", dataIndex: "runMode", width: 110, render: (v: string) => REAL_BUSINESS_RUN_MODE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                              { title: "结果", dataIndex: "status", width: 90, render: (v: string) => <Tag color={v === "failed" ? "red" : v === "success" ? "green" : "default"}>{v || "-"}</Tag> },
                              { title: "输入变量", dataIndex: "inputVars", width: 180, ellipsis: true, render: (v: string) => v || "-" },
                              { title: "输出变量", dataIndex: "outputVars", width: 180, ellipsis: true, render: (v: string) => v || "-" },
                              { title: "缺失变量", dataIndex: "missingVars", width: 160, ellipsis: true, render: (v: string) => v ? <Text type="danger">{v}</Text> : "-" },
                              { title: "失败原因", dataIndex: "reason", ellipsis: true, render: (v: string) => v || "-" }
                            ]}
                          />
                        </Card>
                      ) : null}
                      <Card size="small" title="底层执行阶段诊断">
                        <Table
                          rowKey="key"
                          size="small"
                          pagination={false}
                          dataSource={mixedStageRows}
                          columns={[
                            { title: "底层阶段", dataIndex: "stage", width: 160 },
                            { title: "成功", dataIndex: "success", width: 90 },
                            { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                            { title: "失败率", dataIndex: "errorRate", width: 110, render: (v: number) => `${fixedNumber(v)}%` },
                            { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                            { title: "P95(ms)", dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
                          ]}
                        />
                      </Card>
                      {mixedFailureTopRows.length ? (
                        <Card size="small" title="失败集中位置">
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={mixedFailureEvidenceRows.length ? mixedFailureEvidenceRows : mixedFailureTopRows}
                            columns={[
                              { title: "阶段", dataIndex: "stage", width: 160 },
                              { title: "原因", dataIndex: "reason" },
                              { title: "次数", dataIndex: "count", width: 90, render: (v: number) => <Text type="danger">{v}</Text> },
                              { title: "样本用户", dataIndex: "sampleUser", width: 120, render: (v: string) => v || "-" },
                              { title: "Namespace", dataIndex: "sampleNamespace", width: 150, ellipsis: true, render: (v: string) => v || "-" },
                              { title: "样本URL", dataIndex: "sampleUrl", width: 180, ellipsis: true, render: (v: string) => v || "-" },
                              { title: "样本错误", dataIndex: "sampleError", ellipsis: true, render: (v: string) => v || "-" }
                            ]}
                          />
                        </Card>
                      ) : null}
                      {businessSummaryRaw ? (
                        <Card size="small" title="业务层明细（真实业务场景内）">
                          <Space direction="vertical" style={{ width: "100%" }} size={10}>
                            <Space wrap size={24}>
                              <Text>请求数: <Text strong>{businessOverviewData.total}</Text></Text>
                              <Text>成功率: <Text strong>{fixedNumber(businessOverviewData.successRate * 100)}%</Text></Text>
                              <Text>RPS: <Text strong>{fixedNumber(businessOverviewData.rps)}</Text></Text>
                              <Text>下载: <Text strong>{fixedNumber(businessOverviewData.downloadMbps)} Mbps</Text></Text>
                              <Text>上传: <Text strong>{fixedNumber(businessOverviewData.uploadMbps)} Mbps</Text></Text>
                            </Space>
                            {businessInterfaceRows.length ? (
                              <Table
                                rowKey="key"
                                size="small"
                                pagination={false}
                                dataSource={businessInterfaceRows}
                                columns={[
                                  { title: "接口", dataIndex: "name" },
                                  { title: "请求", dataIndex: "total", width: 90 },
                                  { title: "失败", dataIndex: "failed", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                                  { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) },
                                  { title: "P95", dataIndex: "p95Ms", width: 100, render: (v: number) => normalizeBusinessP95ForDisplay(v) ? `${fixedNumber(normalizeBusinessP95ForDisplay(v))} ms` : "-" }
                                ]}
                              />
                            ) : null}
                          </Space>
                        </Card>
                      ) : null}
                      {mixedThresholdRows.length ? (
                        <Card size="small" title="验收标准">
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={mixedThresholdRows}
                            columns={[
                              { title: "验收项", dataIndex: "label", width: 180 },
                              { title: "类型", dataIndex: "type", width: 90 },
                              { title: "实际值", dataIndex: "value", width: 120, render: (v: number, row: any) => row.type === "P95" ? `${fixedNumber(v)} ms` : `${fixedNumber(v)}%` },
                              { title: "阈值", dataIndex: "threshold", width: 120, render: (v: number, row: any) => v <= 0 ? "不限制" : row.type === "P95" ? `${fixedNumber(v)} ms` : `${fixedNumber(v)}%` },
                              { title: "结论", dataIndex: "pass", width: 100, render: (v: boolean) => <Tag color={v ? "green" : "red"}>{v ? "通过" : "失败"}</Tag> }
                            ]}
                          />
                        </Card>
                      ) : null}
                    </>
                  ) : (
                    <Alert type="info" showIcon message="暂无真实业务场景结果" />
                  )}
                </Space>
              ) : null}

              {resultSubView === "control" ? (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  <Card size="small" title="控制层总览">
                    <Space wrap size={24}>
                      <Text>样本数: <Text strong>{overallRow?.samples ?? "-"}</Text></Text>
                      <Text>成功: <Text strong>{overallRow?.success ?? "-"}</Text></Text>
                      <Text>失败: <Text strong type={(overallRow?.fail || 0) > 0 ? "danger" : undefined}>{overallRow?.fail ?? "-"}</Text></Text>
                      <Text>TPS(RPS): <Text strong>{overallRow?.tps ?? "-"}</Text></Text>
                      <Text>平均(ms): <Text strong>{overallRow?.avgMs ?? "-"}</Text></Text>
                      <Text>P95(ms): <Text strong>{latencyPercentileText(overallRow, overallRow?.p95)}</Text></Text>
                      <Text>P99(ms): <Text strong>{latencyPercentileText(overallRow, overallRow?.p99)}</Text></Text>
                      <Text type="secondary">来源: {resultSource || (remoteJobId ? `执行任务 ${remoteJobId}` : "导入/暂无")}</Text>
                    </Space>
                    {(overallRow?.fail || 0) > 0 ? (
                      <Alert style={{ marginTop: 12 }} type="warning" showIcon message="当前结果包含失败请求。P95/P99 按成功样本口径展示；全计时口径和失败原因请查看明细。" />
                    ) : null}
                  </Card>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 12 }}>
                    <Card size="small" title="吞吐量与响应时间趋势">
                      {controlTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={controlLatencyChartOption(controlTrendPoints)} /> : <Alert type="info" showIcon message="暂无趋势数据，运行压测或导入 summary 后显示。" />}
                    </Card>
                    <Card size="small" title="吞吐量与并发量趋势">
                      {controlTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={controlThroughputChartOption(controlTrendPoints)} /> : <Alert type="info" showIcon message="暂无趋势数据，运行压测或导入 summary 后显示。" />}
                    </Card>
                  </div>

                  {controlStageRows.length ? (
                    <Card size="small" title="阶段统计">
                      <Table
                        rowKey="key"
                        size="small"
                        pagination={false}
                        dataSource={controlStageRows}
                        scroll={{ x: 1050 }}
                        columns={[
                          { title: "阶段", dataIndex: "name", width: 180 },
                          { title: "并发", dataIndex: "concurrency", width: 90 },
                          { title: "时长(s)", dataIndex: "durationSec", width: 100 },
                          { title: "样本数", dataIndex: "samples", width: 100 },
                          { title: "成功", dataIndex: "success", width: 100 },
                          { title: "失败", dataIndex: "fail", width: 100, render: (value: number) => <Text type={value > 0 ? "danger" : undefined}>{value}</Text> },
                          { title: "TPS(RPS)", dataIndex: "rps", width: 110, render: (value: number) => fixedNumber(value) },
                          { title: "平均(ms)", dataIndex: "avgMs", width: 110 },
                          { title: "P95(ms)", dataIndex: "p95", width: 110 },
                          { title: "P99(ms)", dataIndex: "p99", width: 110 }
                        ]}
                      />
                    </Card>
                  ) : null}

                  <Card size="small" title="场景 / 接口统计">
                    <Table rowKey="key" defaultExpandAllRows pagination={false} dataSource={layeredRows} columns={resizableLayeredResultColumns} components={{ header: { cell: ResizableHeaderCell } }} scroll={{ x: 1100 }} />
                  </Card>

                  {controlFailureTotal > 0 || controlFailureSamples.length ? (
                    <Card
                      size="small"
                      title="控制层失败统计与样本"
                      extra={<Text type="secondary">全量失败 {controlFailureTotal} · 不同错误 {controlFailureSamples.length} / 采样 {Number(summaryRaw?.failure_samples?.length || 0)}</Text>}
                    >
                      {failureDetails.length ? (
                        <Table
                          rowKey="key"
                          size="small"
                          pagination={false}
                          dataSource={failureDetails}
                          style={{ marginBottom: 12 }}
                          columns={[
                            { title: "接口", dataIndex: "label", width: 220 },
                            { title: "错误类型", dataIndex: "errorType", width: 180 },
                            { title: "错误信息（代表）", dataIndex: "errorMsg" },
                            { title: "失败次数", dataIndex: "count", width: 100, render: (value: number) => <Text type="danger">{value}</Text> }
                          ]}
                        />
                      ) : null}
                      {controlFailureSamples.length ? (
                        <>
                          <Text type="secondary">失败请求样本（相同 HTTP 状态、错误类型和错误信息已去重；仅展示采样记录，不代表失败总数）</Text>
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={{ pageSize: 5 }}
                            dataSource={controlFailureSamples}
                            expandable={{
                              expandedRowRender: (row: (typeof controlFailureSamples)[number]) => (
                                <Space direction="vertical" style={{ width: "100%" }}>
                                  <Text strong>请求报文</Text>
                                  <Input.TextArea rows={5} value={row.request || "无"} readOnly />
                                  <Text strong>响应报文</Text>
                                  <Input.TextArea rows={5} value={row.response || "无响应体"} readOnly />
                                </Space>
                              )
                            }}
                            columns={[
                              { title: "时间", dataIndex: "at", width: 180, render: (v: string) => v ? new Date(v).toLocaleString() : "-" },
                              { title: "用户", dataIndex: "user", width: 130 },
                              { title: "接口", dataIndex: "step", width: 150 },
                              { title: "HTTP", dataIndex: "statusCode", width: 90 },
                              { title: "错误类型", dataIndex: "errorType", width: 180 },
                              { title: "样本命中", dataIndex: "sampleCount", width: 100 },
                              { title: "错误信息", dataIndex: "errorMsg" }
                            ]}
                          />
                        </>
                      ) : null}
                    </Card>
                  ) : null}

                  {controlTrendPoints.length ? (
                    <Card size="small" title="趋势采样明细">
                      {trendOverview ? (
                        <Space wrap size={24} style={{ marginBottom: 12 }}>
                          <Text>采样点: <Text strong>{trendOverview.count}</Text></Text>
                          <Text>时间范围: <Text strong>{new Date(trendOverview.first.at).toLocaleTimeString()} - {new Date(trendOverview.last.at).toLocaleTimeString()}</Text></Text>
                          <Text>当前TPS: <Text strong>{trendOverview.last.tps}</Text></Text>
                          <Text>峰值TPS: <Text strong>{trendOverview.maxTps}</Text></Text>
                          <Text>当前平均: <Text strong>{trendOverview.last.avgMs}</Text></Text>
                          <Text>峰值P95: <Text strong>{trendOverview.maxP95}</Text></Text>
                        </Space>
                      ) : null}
                      {controlTrendPoints.length > trendDisplayRows.length ? (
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
                          { title: "平均(ms)", dataIndex: "avgMs", width: 100 },
                          { title: "P95", dataIndex: "p95", width: 120, render: (value: number, row: TrendPoint) => latencyPercentileText(row, value) },
                          { title: "P99", dataIndex: "p99", width: 120, render: (value: number, row: TrendPoint) => latencyPercentileText(row, value) }
                        ]}
                      />
                    </Card>
                  ) : null}
                </Space>
              ) : null}

              {resultSubView === "business" ? (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  <Card
                    size="small"
                    title={<SectionTitle title="业务层总览" help="这里展示授权应用访问链路的端到端容量，不单独等同于 SDP 产品总容量。若要证明网关自身容量，需要结合网关 CPU、内存、连接数、加解密吞吐和转发吞吐一起解释。" />}
                  >
                    <Space wrap size={24}>
                      <Text>请求数: <Text strong>{businessOverviewData.total || "-"}</Text></Text>
                      <Text>成功: <Text strong>{businessOverviewData.success || "-"}</Text></Text>
                      <Text>失败: <Text strong type={businessOverviewData.fail > 0 ? "danger" : undefined}>{businessOverviewData.fail || "-"}</Text></Text>
                      <Text>成功率: <Text strong>{fixedNumber(businessOverviewData.successRate * 100, 2)}</Text>%</Text>
                      <Text>业务RPS: <Text strong>{fixedNumber(businessOverviewData.rps)}</Text></Text>
                      <Text>上传: <Text strong>{fixedNumber(businessOverviewData.uploadMbps)}</Text> Mbps</Text>
                      <Text>下载: <Text strong>{fixedNumber(businessOverviewData.downloadMbps)}</Text> Mbps</Text>
                      <Text>WG TX/RX: <Text strong>{fixedNumber(businessOverviewData.wgTxMbps)} / {fixedNumber(businessOverviewData.wgRxMbps)}</Text> Mbps</Text>
                      <Text>计时: <Text strong>{businessTimingText}</Text></Text>
                      <Text>状态: <Tag color={businessPhase === "failed" ? "red" : businessPhase === "running" ? "blue" : "green"}>{businessPhase}</Tag></Text>
                    </Space>
                    {businessOverviewData.wgError ? <Alert style={{ marginTop: 12 }} type="warning" showIcon message={`WireGuard 网卡统计不可用: ${businessOverviewData.wgError}`} /> : null}
                  </Card>

                  {normalizedBusinessNodes.length ? (
                    <Card size="small" title="统一结果树">
                      <Table
                        rowKey="id"
                        size="small"
                        pagination={false}
                        dataSource={normalizedBusinessNodes}
                        columns={[
                          { title: "层级", dataIndex: "level", width: 100 },
                          { title: "对象", dataIndex: "name", width: 220 },
                          { title: "样本", dataIndex: "samples", width: 90 },
                          { title: "成功率", width: 110, render: (_: unknown, row: any) => `${fixedNumber(Number(row.successRate || 0) * 100, 2)}%` },
                          { title: "RPS", width: 100, render: (_: unknown, row: any) => fixedNumber(row.actualTps) },
                          { title: "平均(ms)", width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.avgMs) },
                          { title: "P95(ms)", width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.p95Ms) },
                          { title: "P99(ms)", width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.p99Ms) },
                          { title: "口径", width: 160, render: (_: unknown, row: any) => row.warnings?.length ? "旧摘要口径" : "成功样本" }
                        ]}
                        scroll={{ x: 1100 }}
                      />
                    </Card>
                  ) : null}

                  <Card size="small" title="业务链路容量指标">
                    <Space wrap size={24}>
                      <Text>最大虚拟用户数: <Text strong>{businessOverviewData.capacity.max_virtual_users ?? "-"}</Text></Text>
                      <Text>最大业务并发用户数: <Text strong>{businessOverviewData.capacity.max_business_users ?? "-"}</Text></Text>
                      <Text>最大业务 TCP/TLS 连接数: <Text strong>{businessOverviewData.capacity.max_business_tcp_tls_connections ?? "-"}</Text> 个</Text>
                      <Text>新建业务连接数: <Text strong>{businessOverviewData.capacity.new_business_connections ?? "-"}</Text> 个</Text>
                      <Text>每秒新建业务连接数: <Text strong>{fixedNumber(businessOverviewData.capacity.new_business_connections_per_sec)}</Text> 个/s</Text>
                    </Space>
                  </Card>

                  {businessPhaseRows.length ? (
                    <Card
                      size="small"
                      title={<SectionTitle title="业务阶段明细" help="预热、稳态、冷却等阶段是串行执行的，这里单独展示每个阶段的请求量、RPS 和吞吐；业务层总览会按总请求数 / 总阶段时长重新计算整体 RPS。" />}
                    >
                      <Table
                        rowKey="key"
                        size="small"
                        pagination={false}
                        dataSource={businessPhaseRows}
                        columns={[
                          { title: "阶段", dataIndex: "name", width: 140 },
                          { title: "时长(s)", dataIndex: "elapsedSec", width: 100, render: (v: number) => fixedNumber(v, 1) },
                          { title: "请求数", dataIndex: "total", width: 100 },
                          { title: "成功", dataIndex: "success", width: 90 },
                          { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                          { title: "成功率", dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(v * 100, 2)}%` },
                          { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
                          { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                          { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }
                        ]}
                        scroll={{ x: 980 }}
                      />
                    </Card>
                  ) : null}

                  {businessOverviewData.total ? (
                    <Card size="small" title="业务异常判断与错误排行榜">
                      <Space direction="vertical" style={{ width: "100%" }} size={10}>
                        {businessResultSuggestions.map((item, index) => (
                          <Alert key={index} type={item.includes("暂未发现") ? "success" : "warning"} showIcon message={item} />
                        ))}
                        {businessErrorRankingRows.length ? (
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={businessErrorRankingRows}
                            columns={[
                              { title: "维度", dataIndex: "kind", width: 120 },
                              { title: "内容", dataIndex: "name" },
                              { title: "次数", dataIndex: "count", width: 100 }
                            ]}
                          />
                        ) : (
                          <Text type="secondary">暂无业务错误聚合数据。</Text>
                        )}
                      </Space>
                    </Card>
                  ) : null}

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
                        { title: "平均(ms)", dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "P95(ms)", dataIndex: "p95Ms", width: 100 },
                        { title: "连接峰值(个)", dataIndex: "maxConnections", width: 120 },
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
                        { title: "平均(ms)", dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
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
                        { title: "平均(ms)", dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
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
                          { title: "平均(ms)", dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                          { title: "P95(ms)", dataIndex: "p95Ms", width: 100 },
                          { title: "P99(ms)", dataIndex: "p99Ms", width: 100 },
                          { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                          { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                          { title: "连接峰值(个)", dataIndex: "maxConnections", width: 120 },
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
                      <Text>计时: <Text strong>{tunnelTimingText}</Text></Text>
                      <Text>状态: <Tag color={tunnelPhase === "failed" ? "red" : tunnelPhase === "running" ? "blue" : "green"}>{tunnelPhase}</Tag></Text>
                    </Space>
                  </Card>

                  {tunnelDisplayRows.length ? (
                    <Card size="small" title="隧道异常判断与排行">
                      <Space direction="vertical" style={{ width: "100%" }} size={10}>
                        {tunnelResultSuggestions.map((item, index) => (
                          <Alert key={index} type={item.includes("暂未发现") ? "success" : "warning"} showIcon message={item} />
                        ))}
                        {tunnelAnomalyRows.length ? (
                          <Table
                            rowKey="key"
                            size="small"
                            pagination={false}
                            dataSource={tunnelAnomalyRows}
                            columns={[
                              { title: "维度", dataIndex: "kind", width: 130 },
                              { title: "内容", dataIndex: "name" },
                              { title: "数值", dataIndex: "value", width: 120, render: (value: number) => fixedNumber(value, 3) }
                            ]}
                          />
                        ) : (
                          <Text type="secondary">暂无隧道异常聚合数据。</Text>
                        )}
                      </Space>
                    </Card>
                  ) : null}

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
                        { title: "发送 Mbps", dataIndex: "sentMbps", width: 120, render: (value: number) => fixedNumber(value, 3) },
                        { title: "接收 Mbps", dataIndex: "receivedMbps", width: 120, render: (value: number) => fixedNumber(value, 3) },
                        { title: "Retransmits", dataIndex: "retransmits", width: 120, render: (value?: number) => value ?? "-" },
                        { title: "Jitter(ms)", dataIndex: "jitterMs", width: 110, render: (value?: number) => value === undefined ? "-" : fixedNumber(value, 3) },
                        { title: "丢包率(%)", dataIndex: "lossPercent", width: 110, render: (value?: number) => value === undefined ? "-" : fixedNumber(value, 3) },
                        { title: "Lost/Total", width: 130, render: (_: unknown, row) => row.lostPackets === undefined ? "-" : `${row.lostPackets}/${row.packets ?? "-"}` },
                        { title: "状态", dataIndex: "error", width: 130, render: (value?: string, row?: TunnelSampleRow) => value ? <Text type="danger">{value}</Text> : <Tag color={row?.final ? "green" : "blue"}>{row?.final ? "done" : row?.status || "running"}</Tag> }
                      ]}
                      scroll={{ x: 1300 }}
                    />
                  </Card>

                  <Card size="small" title="iperf3 Client 原始日志">
                    <Space direction="vertical" style={{ width: "100%" }} size={12}>
                      <Alert type="info" showIcon message="实时趋势仍按日志拉取频率刷新；任务结束后这里展示 Agent 返回的完整 iperf3 client JSON stream，用于和客户端秒级日志对账。" />
                      {tunnelClientLogJobs.length ? tunnelClientLogJobs.map((job) => (
                        <Card key={job.jobId || job.label} size="small" title={`${job.label} ${job.jobId || ""}`}>
                          <Space direction="vertical" style={{ width: "100%" }} size={8}>
                            <Space wrap>
                              <Tag color={job.iperf3ClientLogTruncated ? "orange" : "green"}>{job.iperf3ClientLogTruncated ? "已截断" : "完整日志"}</Tag>
                              <Text type="secondary">Agent路径: {job.iperf3ClientLogPath || "-"}</Text>
                              <Button size="small" onClick={() => copyTunnelClientLog(job.iperf3ClientLog || "")}>复制日志</Button>
                            </Space>
                            {job.iperf3ClientLogTruncated ? (
                              <Alert type="warning" showIcon message="本次 iperf3 client 日志超过 Agent 单次响应上限，页面展示最近一段完整 JSON 行；需要全量文件时请到 Agent 路径查看。" />
                            ) : null}
                            <Input.TextArea
                              rows={10}
                              readOnly
                              value={job.iperf3ClientLog || "终态响应暂未返回原始日志；如任务仍在运行，请等待完成后刷新。"}
                            />
                          </Space>
                        </Card>
                      )) : (
                        <Text type="secondary">暂无终态 iperf3 client 原始日志。任务完成后 Agent 会返回 `iperf3.json` 内容。</Text>
                      )}
                    </Space>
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
                  <Card size="small" title="iperf3 Client 原始日志">
                    <Input.TextArea
                      rows={12}
                      readOnly
                      value={tunnelClientLogJobs.length ? stringifyPretty(tunnelClientLogJobs.map((job) => ({
                        agent: job.label,
                        jobId: job.jobId,
                        path: job.iperf3ClientLogPath,
                        truncated: Boolean(job.iperf3ClientLogTruncated),
                        log: job.iperf3ClientLog || ""
                      }))) : "暂无 iperf3 client 原始日志"}
                    />
                  </Card>
                  <Card size="small" title="WireGuard 客户端池原始数据">
                    <Input.TextArea rows={10} readOnly value={wireGuardClientsJobs.length ? stringifyPretty(wireGuardClientsJobs) : "暂无 WireGuard 客户端池数据"} />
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
            <Card bordered={false} title="历史任务">
              <Space direction="vertical" style={{ width: "100%" }} size={12}>
                <div className="history-summary-grid">
                  <Card size="small" className="metric-card">
                    <Text type="secondary">历史任务</Text>
                    <div>{historyOverview.total}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">完成率</Text>
                    <div>{fixedNumber(historyOverview.successRate, 1)}%</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">失败 / 运行中</Text>
                    <div>{historyOverview.failed} / {historyOverview.running}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">远程任务</Text>
                    <div>{historyOverview.remote}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">当前基线</Text>
                    <div>{historyBaselineRow ? "已设置" : "未设置"}</div>
                  </Card>
                </div>
                <Alert
                  type="info"
                  showIcon
                  message={`最近任务: ${historyOverview.latestName}${historyOverview.latestAt ? `，开始于 ${new Date(historyOverview.latestAt).toLocaleString()}` : ""}。历史对比建议选择同一测试环境、同一数据规模、同一执行模式的任务。`}
                />
                <Space>
                  <Button onClick={refreshHistory}>刷新历史</Button>
                  <Button onClick={exportHistoryCompareMarkdown} disabled={historyCompareRows.length < 2}>导出对比Markdown</Button>
                  <Button onClick={exportHistoryCompareCsv} disabled={historyCompareRows.length < 2}>导出对比CSV</Button>
                  <Button onClick={() => setHistoryCompareIds([])} disabled={!historyCompareIds.length}>清空对比</Button>
                  <Button onClick={clearHistoryBaseline} disabled={!historyBaselineId}>清除基线</Button>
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
                  <Button
                    onClick={() => {
                      setHistoryKeyword("");
                      setHistoryStatusFilter("all");
                      setHistoryModeFilter("all");
                      setHistoryRangeFilter("all");
                    }}
                  >
                    清空筛选
                  </Button>
                  <Text type="secondary">显示 {filteredHistory.length}/{history.length} 条，已选 {historyCompareIds.length} 条</Text>
                </Space>
                <Alert
                  type={historyBaselineRow ? "success" : "info"}
                  showIcon
                  message={historyBaselineRow ? `当前基线: ${historyBaselineRow.name}` : "未设置历史基线。可在任务操作中选择“设基线”，后续对比和导出会自动计算相对基线差值。"}
                />
                {historyCompareRows.length > 0 && (
                  <Card size="small" title="历史任务对比">
                    <Space direction="vertical" style={{ width: "100%" }} size={10}>
                      {historyCompareSuggestions.map((item, index) => (
                        <Alert key={index} type={historyCompareRows.length >= 2 ? "info" : "warning"} showIcon message={item} />
                      ))}
                      <Table
                        rowKey="id"
                        size="small"
                        pagination={false}
                        scroll={{ x: 1900 }}
                        dataSource={historyCompareRows}
                        columns={[
                          {
                            title: "任务",
                            dataIndex: "name",
                            width: 260,
                            fixed: "left",
                            render: (value: string, record: HistoryCompareRow) => (
                              <Space direction="vertical" size={0}>
                                <Space size={6}>
                                  <Text strong>{value}</Text>
                                  {historyBaselineRow?.id === record.id ? <Tag color="gold">基线</Tag> : null}
                                </Space>
                                <Text type="secondary">{record.id}</Text>
                              </Space>
                            )
                          },
                          { title: "状态", dataIndex: "status", width: 90, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "default"}>{value}</Tag> },
                          { title: "开始时间", dataIndex: "startedAt", width: 170, render: (value: string) => new Date(value).toLocaleString() },
                          { title: "场景", dataIndex: "scenarios", width: 220 },
                          { title: "Agent", dataIndex: "agents", width: 220 },
                          { title: "并发", dataIndex: "concurrency", width: 80 },
                          { title: "控制样本", dataIndex: "controlSamples", width: 100 },
                          { title: "控制TPS", dataIndex: "controlTps", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.controlTps) },
                          { title: "控制P95", dataIndex: "controlP95", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.controlP95, " ms") },
                          { title: "控制错误率", dataIndex: "controlErrorRate", width: 110, render: (value: number) => `${fixedNumber(value)}%` },
                          { title: "业务请求", dataIndex: "businessTotal", width: 100 },
                          { title: "业务成功率", dataIndex: "businessSuccessRate", width: 110, render: (value: number) => `${fixedNumber(value)}%` },
                          { title: "业务RPS", dataIndex: "businessRps", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.businessRps) },
                          { title: "下载Mbps", dataIndex: "businessDownloadMbps", width: 140, render: (value: number) => valueWithDelta(value, historyBaselineRow?.businessDownloadMbps, " Mbps") },
                          { title: "连接峰值", dataIndex: "businessMaxConnections", width: 100 },
                          { title: "WG Ready", width: 100, render: (_: unknown, record: HistoryCompareRow) => `${record.wireGuardReady}/${record.wireGuardTotal}` },
                          { title: "隧道采样", dataIndex: "tunnelSamples", width: 100 },
                          { title: "隧道RX", dataIndex: "tunnelMaxRxMbps", width: 140, render: (value: number) => valueWithDelta(value, historyBaselineRow?.tunnelMaxRxMbps, " Mbps") },
                          { title: "隧道丢包", dataIndex: "tunnelMaxLossPercent", width: 100, render: (value: number) => `${fixedNumber(value, 3)}%` }
                        ]}
                      />
                    </Space>
                  </Card>
                )}
                <Table
                  rowKey="id"
                  rowSelection={{
                    selectedRowKeys: historyCompareIds,
                    preserveSelectedRowKeys: true,
                    onChange: (keys) => setHistoryCompareIds(keys.map(String))
                  }}
                  pagination={{ pageSize: 10 }}
                  scroll={{ x: 1200 }}
                  dataSource={filteredHistory}
                  columns={[
                    { title: "任务ID", dataIndex: "id", width: 170, ellipsis: true },
                    { title: "名称", dataIndex: "name", width: 220, ellipsis: true },
                    { title: "状态", dataIndex: "status", width: 110, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "default"}>{value}</Tag> },
                    { title: "模式", dataIndex: "mode", width: 90 },
                    { title: "场景", dataIndex: "scenarioNames", width: 220, ellipsis: true, render: (value: string[]) => value?.join(", ") || "-" },
                    { title: "开始时间", dataIndex: "startedAt", width: 180, render: (value: string) => new Date(value).toLocaleString() },
                    { title: "更新时间", dataIndex: "updatedAt", width: 180, render: (value: string) => new Date(value).toLocaleString() },
                    { title: "样本", width: 90, render: (_: unknown, record: RunHistoryRecord) => record.rows.find((row) => row.label === "overall")?.samples || 0 },
                    {
                      title: "操作",
                      width: 240,
                      render: (_: unknown, record: RunHistoryRecord) => (
                        <Space>
                          <Button size="small" type="primary" onClick={() => restoreHistoryRecord(record)}>恢复</Button>
                          <Button size="small" onClick={() => setHistoryBaseline(record)}>{historyBaselineId === record.id ? "基线" : "设基线"}</Button>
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
            <Card bordered={false} title="导出报告">
              <Space direction="vertical" style={{ width: "100%" }} size={12}>
                <div className="report-summary-grid">
                  <Card size="small" className="metric-card">
                    <Text type="secondary">报告完整度</Text>
                    <div>{reportOverview.coverage}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">控制样本</Text>
                    <div>{reportOverview.controlSamples}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">业务请求</Text>
                    <div>{reportOverview.businessRequests}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">WG Ready</Text>
                    <div>{reportOverview.wireGuardReady}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">隧道采样</Text>
                    <div>{reportOverview.tunnelSamples}</div>
                  </Card>
                  <Card size="small" className="metric-card">
                    <Text type="secondary">原始证据</Text>
                    <div>{reportOverview.rawEvidence}</div>
                  </Card>
                </div>
                <Alert
                  type={hasExportableData() ? (reportCoverageRows.some((row) => row.status === "warn") ? "warning" : "success") : "info"}
                  showIcon
                  message={
                    <Space wrap>
                      <Text strong>报告完整度: {reportReadyCount}/{reportCoverageRows.length}</Text>
                      <Text>结构: 测试信息 {"->"} 容量结论 {"->"} 控制层 {"->"} 业务层 {"->"} WireGuard 客户端池 {"->"} 隧道链路 {"->"} 原始证据</Text>
                    </Space>
                  }
                />
                <Card size="small" title="报告范围与数据完整度">
                  <Table
                    rowKey="key"
                    size="small"
                    pagination={false}
                    dataSource={reportCoverageRows}
                    columns={[
                      { title: "模块", dataIndex: "domain", width: 170 },
                      {
                        title: "状态",
                        dataIndex: "status",
                        width: 110,
                        render: (value: string) => value === "ready"
                          ? <Tag color="green">已覆盖</Tag>
                          : value === "warn"
                            ? <Tag color="orange">需关注</Tag>
                            : <Tag>缺少</Tag>
                      },
                      { title: "报告内容", dataIndex: "content" },
                      { title: "当前证据", dataIndex: "evidence", width: 240 }
                    ]}
                  />
                </Card>
                <Card size="small" title="导出前建议">
                  <Space direction="vertical" style={{ width: "100%" }} size={8}>
                    {reportPlanSuggestions.map((item, index) => (
                      <Alert key={index} type={item.includes("完整") ? "success" : "warning"} showIcon message={item} />
                    ))}
                  </Space>
                </Card>
                <Card size="small" title="交付报告规划">
                  <Space direction="vertical" style={{ width: "100%" }} size={8}>
                    <Text>1. HTML 用于评审和归档，包含图表、诊断建议、健康验收和明细表。</Text>
                    <Text>2. Markdown 用于交付底稿、结论撰写和转 Word/PDF，保留关键证据但不堆原始日志。</Text>
                    <Text>3. JSON 用于二次分析，保留控制层、业务层、WireGuard 客户端池、隧道链路和原始对象。</Text>
                    <Text>4. CSV 用于 Excel 透视和横向对比，按 section 拆分控制层、业务层、隧道和客户端池明细。</Text>
                    <Text>5. 正式交付前建议先从历史任务恢复一次，确认结果页各分区都有数据，再导出 HTML + Markdown + JSON。</Text>
                    <Text>6. 报告里的业务吞吐和隧道吞吐是不同指标口径：业务层反映授权应用访问链路，隧道链路反映 iperf3 对 WireGuard 通道的独立压测。</Text>
                  </Space>
                </Card>
                <Space>
                  <Button onClick={previewHtmlReport} disabled={!hasExportableData()}>预览HTML报告</Button>
                  <Button onClick={exportCsvReport} disabled={!hasExportableData()}>导出CSV</Button>
                  <Button onClick={exportJsonReport} disabled={!hasExportableData()}>导出JSON</Button>
                  <Button onClick={exportMarkdownReport} disabled={!hasExportableData()}>导出Markdown</Button>
                  <Button onClick={copyMarkdownReport} disabled={!hasExportableData()}>复制Markdown</Button>
                  <Button onClick={printHtmlReport} disabled={!hasExportableData()}>打印/PDF</Button>
                  <Button type="primary" onClick={exportHtmlReport} disabled={!hasExportableData()}>导出HTML</Button>
                  <Button onClick={() => setView("result")} disabled={!hasExportableData()}>查看结果</Button>
                  <Button onClick={() => setView("history")}>从历史任务恢复</Button>
                </Space>
              </Space>
            </Card>
          )}
        </Content>
      </Layout>

      <Modal
        title="控制层流程树配置"
        open={Boolean(editingControlFlowScenarioId)}
        onCancel={() => setEditingControlFlowScenarioId("")}
        footer={null}
        width={980}
      >
        {(() => {
          const scenario = model.scenarios.find((item) => item.id === editingControlFlowScenarioId);
          return scenario ? <FlowConfigEditor
            scenario={scenario}
            actionOptions={scenario.steps.map((step) => {
              const template = model.templates.find((item) => item.id === step.templateId);
              return { value: step.templateId, label: `${template?.name || step.templateId} (${step.templateId})` };
            })}
            onChange={(flow) => patchScenario({ ...scenario, flow })}
          /> : null;
        })()}
      </Modal>

      <Modal
        title="业务层流程树配置"
        open={Boolean(editingBusinessFlowScenarioId)}
        onCancel={() => setEditingBusinessFlowScenarioId("")}
        footer={null}
        width={980}
      >
        {(() => {
          const scenario = model.business.scenarios.find((item) => item.id === editingBusinessFlowScenarioId);
          return scenario ? <FlowConfigEditor
            scenario={scenario}
            actionOptions={scenario.steps.filter((step) => step.enabled !== false).map((step) => {
              const iface = model.business.interfaces.find((item) => item.id === step.interface_id);
              return { value: step.interface_id, label: `${iface?.name || step.interface_id} (${step.interface_id})` };
            })}
            onChange={(flow) => patchBusinessScenario(scenario.id, { flow })}
          /> : null;
        })()}
      </Modal>

      <Modal
        title="HTML 报告预览"
        open={Boolean(reportPreviewHtml)}
        onCancel={() => setReportPreviewHtml("")}
        width={1180}
        footer={[
          <Button key="close" onClick={() => setReportPreviewHtml("")}>关闭</Button>,
          <Button key="print" onClick={printHtmlReport}>打印/PDF</Button>,
          <Button key="export" type="primary" onClick={exportHtmlReport}>导出HTML</Button>
        ]}
      >
        <iframe
          title="report-preview"
          srcDoc={reportPreviewHtml}
          style={{ width: "100%", height: "70vh", border: "1px solid #dde3ea", borderRadius: 6, background: "#fff" }}
        />
      </Modal>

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
            <Card size="small" title="响应提取变量 / 标记产出变量" extra={<Button size="small" onClick={addEditingExtractor}>添加变量</Button>}>
              <Table
                size="small"
                rowKey={(_, index) => String(index)}
                pagination={false}
                dataSource={editingTemplate.extractors}
                locale={{ emptyText: "暂无提取变量" }}
                columns={[
                  {
                    title: "产出变量名",
                    width: 220,
                    render: (_, row, index) => (
                      <Input value={row.key} placeholder="如 token / vip4 / allowIps" onChange={(e) => updateEditingExtractor(index, { key: e.target.value })} />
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
        title="业务接口编辑"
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
        title="业务接口调试页"
        open={!!businessDebugTarget}
        onCancel={() => { setBusinessDebugTarget(null); setBusinessDebugResult(null); }}
        footer={[<Button key="ok" onClick={() => { setBusinessDebugTarget(null); setBusinessDebugResult(null); }}>关闭</Button>]}
        width={980}
        bodyStyle={{ maxHeight: "72vh", overflowY: "auto" }}
      >
        {businessDebugTarget ? (
          <Space direction="vertical" style={{ width: "100%", marginBottom: 12 }} size={8}>
            <Alert
              type="info"
              showIcon
              message={`调试接口: ${businessDebugTarget.name}`}
              description={`${businessDebugTarget.method} ${businessDebugTarget.url || "未配置URL"}；点击下方按钮后使用当前测试环境与上下文执行一次调试请求。`}
            />
            <Space wrap>
              <Button type="primary" loading={businessDebugLoading} onClick={() => debugBusinessInterface(businessDebugTarget)}>发送调试请求</Button>
              <Text type="secondary">调试完成后会在本页展示请求、响应、提取变量和业务变量快照。</Text>
            </Space>
          </Space>
        ) : null}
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
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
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
        title="控制层接口调试页"
        open={!!controlDebugTarget}
        onCancel={() => { setControlDebugTarget(null); setDebugResult(null); }}
        footer={[<Button key="ok" onClick={() => { setControlDebugTarget(null); setDebugResult(null); }}>关闭</Button>]}
        width={980}
        bodyStyle={{ maxHeight: "72vh", overflowY: "auto" }}
      >
        {controlDebugTarget ? (
          <Space direction="vertical" style={{ width: "100%", marginBottom: 12 }} size={8}>
            <Alert
              type="info"
              showIcon
              message={`调试接口: ${controlDebugTarget.name}`}
              description={`${controlDebugTarget.method} ${controlDebugTarget.path || "未配置路径"}；点击下方按钮后使用当前测试环境和 CSV 第一条数据执行一次控制层调试请求。`}
            />
            <Space wrap>
              <Button type="primary" loading={debugLoading} onClick={() => debugTemplate(controlDebugTarget)}>发送调试请求</Button>
              <Text type="secondary">调试完成后会在本页展示执行链路、实际请求、响应和控制层变量。</Text>
            </Space>
          </Space>
        ) : null}
        {debugResult && (() => {
          const data = typeof debugResult.data === "object" && debugResult.data ? debugResult.data : { raw: debugResult.data };
          const stepViews: DebugStepView[] = Array.isArray(data.steps_meta) ? data.steps_meta : [];
          const logs = trimPolledLogs(data?.status?.logs);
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
              {(data.context || data.final_vars || data.final_control_vars) ? (
                <Card size="small" title="变量上下文快照">
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                    <Card size="small" title="CSV变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context?.csv || data.csv_vars || {})}</pre>
                    </Card>
                    <Card size="small" title="控制层变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context?.control || data.final_control_vars || data.final_vars || {})}</pre>
                    </Card>
                  </div>
                </Card>
              ) : null}
              {stepViews.map((step) => {
                const detail = logMap.get(step.alias);
                const refs = extractTemplateRefs(step.bodyTemplate || "").filter((name) => !BUILTIN_VARIABLES.has(name));
                const boundTargets = new Set(step.variableBindings.map((item) => item.to));
                const csvKeys = new Set(csvVariableNames.map((item) => item.toLowerCase()));
                const unboundRefs = refs.filter((name) => !boundTargets.has(name) && !csvKeys.has(name.toLowerCase()));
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
                              <Tag key={name} color={boundTargets.has(name) ? "green" : csvKeys.has(name.toLowerCase()) ? "blue" : "orange"}>
                                {name}{boundTargets.has(name) ? " 已绑定" : csvKeys.has(name.toLowerCase()) ? " CSV来源" : " 未显式绑定"}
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
