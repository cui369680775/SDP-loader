import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Card, Checkbox, Collapse, DatePicker, Dropdown, Input, InputNumber, Layout, Menu, Modal, Popconfirm, Progress, Radio, Segmented, Select, Space, Steps, Switch, Table, Tabs, Tag, Tooltip, Tree, Typography, message } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { PersistentHoverChart as ReactECharts } from "./ui/PersistentHoverChart";
import { ApiOutlined, ApartmentOutlined, BarChartOutlined, ClearOutlined, CloudServerOutlined, DatabaseOutlined, DesktopOutlined, FileTextOutlined, FundProjectionScreenOutlined, HistoryOutlined, MonitorOutlined, ReloadOutlined, RocketOutlined, StopOutlined, SyncOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { Resizable } from "react-resizable";
import "react-resizable/css/styles.css";
import type { AppModel, BusinessInterface, BusinessScenario, BusinessScenarioStep, InterfaceTemplate, ReadyDiagnosticsSummary, RealBusinessFlowNode, RealBusinessFlowScope, RealBusinessJourneyConfig, RealBusinessScenario, RealBusinessScenarioStep, ResultRow, ScenarioModel, ScenarioStep, WireGuardKeyStrategy } from "./types";
import { loadModel, saveModel } from "./storage";
import type { JmxImportPreview } from "./jmx_import_v2";
import { parseJmxPreviewV2 } from "./jmx_import_v2";
import { parseDebugLogs, stringifyPretty } from "./debugLogParser";
import { explainBusinessError } from "./businessErrorHints";
import { downloadText } from "./download";
import { connectSSHManagedAgent, deleteAgentById, deleteManagerHistory, deployOfficialCategraf, disconnectSSHManagedAgent, ensureLocalAgent, explainAgentProxyError, fetchBundleInfo, fetchOfficialCategrafStatus, listAgents, listManagerHistory, proxyAgentRequest, refreshAgents, registerAgent, renameAgent, resetReverseAgentCredential, stopOfficialCategraf, stopOfficialCategrafByRun, testSSHManagedAgent, updateAgent, updateAgentAuthToken, updateAgentPolicy, upsertManagerHistory, type Agent, type CategrafDeployment } from "./managerClient";
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport, type BusinessReportData, type ControlTrendReportPoint, type ReportDomain, type ReportMeta, type ReportMetricMappingRow, type ReportScope, type WireGuardClientAuditReportRow, type WireGuardClientsReportData } from "./reportExport";
import { constrainMonitoringSnapshot, mergeMonitoringSnapshot } from "./monitoringClient";
import { buildScenarioInterfaceResultTree, type LayeredResultRow } from "./resultGrouper";
import { mergeSummaries, parseSummaryObject, type SummaryFile } from "./resultParser";
import { buildResultNodes } from "./resultTree";
import { appendTrendPoint, buildTrendPoint, deleteRunHistory, historySampleCount, listRunHistory, saveRunHistory, updateRunHistory, type RunHistoryRecord, type TrendPoint } from "./runHistory";
import { clampPercent, guardWireGuardLoadCompletion, isTerminalJobStatus, isTransientAgentPollingError, normalizeFinishedAt, normalizePrecheckConcurrency, phaseFromJobs, phaseFromJobsDuringPoll, realBusinessDeadlineBudget, splitConcurrency, splitConcurrencyExactly, summarizeJobTiming, trimPolledLogs, type BusinessExecutionJob, type ExecutionJob, type RunPhase, type TunnelExecutionJob, type WireGuardClientsExecutionJob } from "./runJob";
import { buildBusinessInterfaceDebugScenarioContent, buildCompositeScenarioContent, buildDebugScenarioContent, buildScenarioContent, CONTROL_DEBUG_FALLBACK_CSV, effectiveBusinessScenarioSteps, effectiveControlScenarioSteps, extractTemplateRefs, type ControlLoadPhase } from "./scenarioBuilder";
import { analyzeStepConfig, BUILTIN_VARIABLES, collectUpstreamVariables, inferBindingsForTemplate, uniqueStrings } from "./variablePlanner";
import { effectiveRealBusinessSteps, REAL_BUSINESS_INITIAL_VARS } from "./flowModel";
import { compileRealBusinessJourneySteps, defaultRealBusinessJourney, journeyModeFor, normalizeRealBusinessJourney, realBusinessJourneyFor } from "./realBusinessJourney";
import { aggregateTunnelTransfer, buildTunnelSampleRows, normalizeTunnelSummary, type TunnelSampleRecord, type TunnelSummary } from "./tunnelResult";
import { LoadPlanEditor } from "./loadPlanEditor";
import { validateBusinessConfiguration, validateBusinessInterfaceUrl } from "./businessValidation";
import { defaultUnifiedLoadPlan, effectivePlanScenarioIds, equalScenarioAssignments, normalizeUnifiedLoadPlan, planDurationSec, planPeakConcurrency, partitionPlanForAgents, stageScenarioAssignments, type ScenarioAssignment, type UnifiedLoadPlan, type UnifiedLoadStage } from "./loadModel";
import { buildProjectTemplate } from "./projectTemplate";
import { parseControlTimelineCsv, mergeControlTrendSeries } from "./timelineParser";
import { appendBusinessTrendPoint, buildBusinessTrendPoint, businessAgentRows, businessFailureRows, businessGroupRows, businessOverview, mergeBusinessSummaries, type BusinessTrendPoint } from "./businessResult";
import { constrainWorkloadAcceptance, migrateLegacyWorkloadPlan, shardWorkloadPlan, type WorkloadPlan } from "./workloadPlan";
import { WorkloadSceneEditor } from "./WorkloadSceneEditor";
import { DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC, wireGuardObserveIntervals } from "./clientRuntime";
import { ActionBar, AutoGrid, Field, FieldGrid, KeyValueList, MetricGrid, MetricTile, Section, Stack, Toolbar } from "./ui/Layout";
import { actionCol, dataTable, nameCol, numCol, tagCol } from "./ui/table";

export const WIREGUARD_CONTEXT_MAX_AGE_MS = 20 * 60 * 1000;
export const CLIENT_BUSINESS_PARALLELISM_DEFAULT = 4;
export const CLIENT_BUSINESS_PARALLELISM_MAX = 128;
import { ResourceCorrelationPanel } from "./ResourceCorrelationPanel";
import { CapacityPlannerCard } from "./CapacityPlannerCard";
import { KernelDiagnosticsCard } from "./KernelDiagnosticsCard";
import { AutoHuntingCard } from "./AutoHuntingCard";
import type { MonitoringConfig, MonitoringNodeConfig, MonitoringSnapshot, MonitoringSource } from "./monitoringTypes";
import { APP_VERSION_LABEL as generatedAppVersionLabel, EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";
import { semanticVersionAtLeast } from "./version";
import { hasRealBusinessResult, realBusinessActionHasEvidence, realBusinessScenarioMetrics, visibleRealBusinessUserStates } from "./realBusinessResult";
import { commonChartTooltip, timeAxisLabelOption } from "./appShellChartOptions";
import sdpPerfLogo from "./assets/sdp-perf-logo.svg";

export { commonChartTooltip };

export const { Sider, Content } = Layout;

export const BUSINESS_CONTENT_TYPE_OPTIONS = [
  { label: "自动(JSON)", value: "json" },
  { label: "表单(application/x-www-form-urlencoded)", value: "form-urlencoded" },
  { label: "纯文本(text/plain)", value: "text" },
  { label: "不自动设置", value: "none" }
] as const;

export function inferBusinessContentType(headers: Record<string, string> | undefined): BusinessInterface["content_type"] {
  const value = Object.entries(headers || {}).find(([key]) => key.toLowerCase() === "content-type")?.[1]?.toLowerCase() || "";
  if (value.includes("application/x-www-form-urlencoded")) return "form-urlencoded";
  if (value.includes("text/plain")) return "text";
  if (value.includes("application/json")) return "json";
  return "none";
}

export function businessHeadersForContentType(headers: Record<string, string>, contentType: BusinessInterface["content_type"]): Record<string, string> {
  const next = Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== "content-type"));
  const value = contentType === "form-urlencoded" ? "application/x-www-form-urlencoded" : contentType === "text" ? "text/plain" : contentType === "json" ? "application/json" : "";
  return value ? { ...next, "Content-Type": value } : next;
}
export const { Title, Text } = Typography;

/** 铺底授权时间在 seed-loader 里按 `2006-01-02 15:04:05` 解析，留空表示用默认值 */
export const SEED_AUTH_TIME_FORMAT = "YYYY-MM-DD HH:mm:ss";

export function parseSeedAuthTime(value: string): Dayjs | null {
  const text = (value || "").trim();
  if (!text) return null;
  const parsed = dayjs(text);
  return parsed.isValid() ? parsed : null;
}

export function formatSeedAuthTime(value: Dayjs | null): string {
  return value ? value.format(SEED_AUTH_TIME_FORMAT) : "";
}

export const FLOW_NODE_KIND_LABELS: Record<RealBusinessFlowNode["kind"], string> = {
  sequence: "顺序执行",
  action: "动作",
  once: "仅执行一次",
  loop: "循环",
  random: "随机分支",
  condition: "条件分支",
  wait: "等待",
  cleanup: "清理"
};

export const FLOW_SCOPE_LABELS: Record<RealBusinessFlowScope, string> = {
  user: "用户级",
  client: "客户端级",
  job: "任务级"
};

export const FLOW_SCOPE_OPTIONS = Object.entries(FLOW_SCOPE_LABELS).map(([value, label]) => ({ value, label }));

export function flowScopeLabel(scope?: RealBusinessFlowScope): string {
  return FLOW_SCOPE_LABELS[scope || "user"] || "用户级";
}

export const FLOW_NODE_KIND_OPTIONS = Object.entries(FLOW_NODE_KIND_LABELS).map(([value, label]) => ({ value, label }));

export const FLOW_BRANCH_KEY_PREFIX = "flow-branch:";

export function monitoringNodeSource(node: MonitoringNodeConfig, fallback: string): "prometheus" | "categraf" {
  if (node.source === "categraf" || node.source === "prometheus") return node.source;
  return fallback === "categraf" ? "categraf" : "prometheus";
}

export function monitoringNodeDisplayName(node: MonitoringNodeConfig, agents: Agent[] = []): string {
  const explicit = String(node.display_name || "").trim();
  if (explicit) return explicit;
  // 「添加节点」生成的内部 ID（node-2）只是标识，不该被当成展示名。
  // Categraf 节点回退到绑定采集端的 Agent 名（如 perftest-243），最后才用 node_id。
  const boundAgentId = String(node.categraf_agent_id || "").trim();
  if (boundAgentId) {
    const bound = agents.find((agent) => agent.id === boundAgentId);
    if (bound) return agentDisplayName(bound);
  }
  return String(node.node_id || "").trim() || "未命名节点";
}

export function bindCategrafNodeToAgent(node: MonitoringNodeConfig, agentId: string | undefined, agents: Agent[]): MonitoringNodeConfig {
  const previous = agents.find((agent) => agent.id === node.categraf_agent_id);
  const displayName = String(node.display_name || "").trim();
  const automatic = !displayName || Boolean(previous && displayName === agentDisplayName(previous));
  return { ...node, categraf_agent_id: agentId || "", display_name: automatic ? "" : node.display_name };
}

export function monitoringRunSource(nodes: MonitoringNodeConfig[], fallback: MonitoringSource): MonitoringSource {
  const sources = new Set(nodes.map((node) => monitoringNodeSource(node, fallback)));
  if (sources.size > 1) return "mixed";
  return sources.values().next().value || (fallback === "mixed" ? "prometheus" : fallback);
}

export function normalizedMonitoringNodes(config: MonitoringConfig): MonitoringNodeConfig[] {
  return (config.nodes || [])
    .map((node) => ({
      ...node,
      node_id: String(node.node_id || "").trim(),
      source: monitoringNodeSource(node, config.source)
    }))
    .filter((node) => node.node_id);
}

export function publicMonitoringNodes(nodes: MonitoringNodeConfig[]): MonitoringNodeConfig[] {
  return nodes.map((node) => ({ ...node, prometheus_bearer_token: "" }));
}

export function resolveCategrafNodeBindings(
  nodes: MonitoringNodeConfig[],
  source: MonitoringSource,
  agents: Agent[]
): { nodes: MonitoringNodeConfig[]; changed: boolean } {
  if (source !== "categraf" && source !== "mixed") return { nodes, changed: false };
  const usable = agents.filter(agentCanCollect);
  if (usable.length === 0) return { nodes, changed: false };
  const online = usable.filter((agent) => agent.status === "online");
  // 采集端优先用版本达标的在线 Agent。旧版节点（如 0.6.7）会因为「已绑定且在线」
  // 长期霸占绑定，采集超时和 Categraf 部署失败会拖累整次监控采样。
  const preferred = online.filter((agent) => agentVersionAtLeast(agent.version || "", EXPECTED_AGENT_VERSION));
  const claimed = new Set<string>();
  let changed = false;
  const next = nodes.map((node) => {
    if (monitoringNodeSource(node, source) !== "categraf") return node;
    const current = String(node.categraf_agent_id || "");
    const currentAgent = usable.find((agent) => agent.id === current);
    const stale = Boolean(currentAgent)
      && (currentAgent?.status !== "online" || !agentVersionAtLeast(currentAgent?.version || "", EXPECTED_AGENT_VERSION));
    if (current && currentAgent && !claimed.has(current) && !stale) {
      claimed.add(current);
      return node;
    }
    const candidate = [...preferred, ...online, ...usable].find((agent) => !claimed.has(agent.id));
    if (!candidate) {
      // 没有更合适的候选时保留原绑定，宁可不动也不要置空。
      if (current && currentAgent && !claimed.has(current)) claimed.add(current);
      return node;
    }
    claimed.add(candidate.id);
    if (candidate.id === current) return node;
    changed = true;
    return bindCategrafNodeToAgent(node, candidate.id, agents);
  });
  return { nodes: next, changed };
}

export function flowBranchTreeKey(nodeID: string, branchID: string) {
  return `${FLOW_BRANCH_KEY_PREFIX}${nodeID}:${branchID}`;
}

export function flowTreeData(node: any): any[] {
  if (!node) return [];
  const directChildren = (node.children || []).flatMap(flowTreeData);
  // 分支需要保留自己的容器层级，不能把子动作摊平，否则拖拽时会误以为它们属于普通顺序节点。
  const randomBranches = (node.branches || []).map((branch: any, index: number) => ({
    key: flowBranchTreeKey(String(node.id), String(branch.id || index + 1)),
    title: `随机分支 ${index + 1}（权重 ${Number(branch.weight || 0)}）`,
    selectable: false,
    children: (branch.children || []).flatMap(flowTreeData)
  }));
  const conditionBranches = node.kind === "condition" ? [
    {
      key: `${FLOW_BRANCH_KEY_PREFIX}${node.id}:then`,
      title: "条件成立",
      selectable: false,
      children: directChildren
    },
    {
      key: `${FLOW_BRANCH_KEY_PREFIX}${node.id}:else`,
      title: "否则",
      selectable: false,
      children: (node.elseChildren || []).flatMap(flowTreeData)
    }
  ] : directChildren;
  const children = node.kind === "random" ? randomBranches : conditionBranches;
  return [{ key: node.id, title: `${node.name || node.id}（${FLOW_NODE_KIND_LABELS[node.kind as RealBusinessFlowNode["kind"]] || node.kind} / ${flowScopeLabel(node.scope)}）`, children: children.length ? children : undefined }];
}

export function flowExpandableNodeIDs(root: RealBusinessFlowNode | undefined): string[] {
  if (!root) return [];
  const ids: string[] = [];
  const visit = (node: RealBusinessFlowNode) => {
    if (node.kind !== "action" && node.kind !== "wait") ids.push(node.id);
    (node.children || []).forEach(visit);
    (node.elseChildren || []).forEach(visit);
    (node.branches || []).forEach((branch) => branch.children.forEach(visit));
  };
  visit(root);
  return ids;
}

export function updateFlowNode(root: RealBusinessFlowNode, id: string, update: (node: RealBusinessFlowNode) => RealBusinessFlowNode): RealBusinessFlowNode {
  if (root.id === id) return update(root);
  return {
    ...root,
    children: root.children?.map((child) => updateFlowNode(child, id, update)),
    elseChildren: root.elseChildren?.map((child) => updateFlowNode(child, id, update)),
    branches: root.branches?.map((branch) => ({ ...branch, children: branch.children.map((child) => updateFlowNode(child, id, update)) }))
  };
}

export function removeFlowNode(root: RealBusinessFlowNode, id: string): RealBusinessFlowNode {
  return {
    ...root,
    children: root.children?.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id)),
    elseChildren: root.elseChildren?.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id)),
    branches: root.branches?.map((branch) => ({ ...branch, children: branch.children.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id)) }))
  };
}

export function findFlowNode(root: RealBusinessFlowNode, id: string): RealBusinessFlowNode | undefined {
  if (root.id === id) return root;
  for (const child of root.children || []) { const found = findFlowNode(child, id); if (found) return found; }
  for (const child of root.elseChildren || []) { const found = findFlowNode(child, id); if (found) return found; }
  for (const branch of root.branches || []) for (const child of branch.children) { const found = findFlowNode(child, id); if (found) return found; }
  return undefined;
}

export function insertFlowNodeAfter(root: RealBusinessFlowNode, targetID: string, node: RealBusinessFlowNode): RealBusinessFlowNode {
  const insert = (children: RealBusinessFlowNode[] | undefined) => {
    if (!children) return children;
    const index = children.findIndex((child) => child.id === targetID);
    if (index >= 0) return [...children.slice(0, index + 1), node, ...children.slice(index + 1)];
    return children.map((child) => insertFlowNodeAfter(child, targetID, node));
  };
  return {
    ...root,
    children: insert(root.children),
    elseChildren: insert(root.elseChildren),
    branches: root.branches?.map((branch) => ({ ...branch, children: insert(branch.children) || [] }))
  };
}

export function appendFlowNode(root: RealBusinessFlowNode, parentID: string, node: RealBusinessFlowNode): RealBusinessFlowNode {
  const parent = findFlowNode(root, parentID);
  if (!parent) return root;
  // 动作和等待节点没有子节点执行语义；此时插入同级，避免保存“看得到但不会执行”的配置。
  if (parent.kind === "action" || parent.kind === "wait") return insertFlowNodeAfter(root, parentID, node);
  return updateFlowNode(root, parentID, (current) => {
    if (current.kind === "random") {
      const branches = current.branches?.length ? current.branches : [{ id: `${current.id}-branch-1`, weight: 1, children: [] }];
      return {
        ...current,
        branches: branches.map((branch, index) => index === 0 ? { ...branch, children: [...(branch.children || []), node] } : branch)
      };
    }
    return { ...current, children: [...(current.children || []), node] };
  });
}

export function nextFlowNodeID(root: RealBusinessFlowNode): string {
  const base = `node-${Date.now()}`;
  let id = base;
  let suffix = 2;
  while (findFlowNode(root, id)) id = `${base}-${suffix++}`;
  return id;
}

export function flowNodeKeepsSelection(node: RealBusinessFlowNode | undefined): boolean {
  return Boolean(node && node.kind !== "action" && node.kind !== "wait");
}

export function moveFlowNode(root: RealBusinessFlowNode, id: string, offset: number): RealBusinessFlowNode {
  const reorder = (children: RealBusinessFlowNode[] | undefined): RealBusinessFlowNode[] | undefined => {
    if (!children) return children;
    const index = children.findIndex((child) => child.id === id);
    if (index < 0) return children.map((child) => moveFlowNode(child, id, offset));
    const target = index + offset;
    if (target < 0 || target >= children.length) return children;
    const next = [...children];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  };
  return { ...root, children: reorder(root.children), elseChildren: reorder(root.elseChildren), branches: root.branches?.map((branch) => ({ ...branch, children: reorder(branch.children) || [] })) };
}

export function relocateFlowNode(root: RealBusinessFlowNode, sourceID: string, targetID: string, asChild: boolean, after = false): RealBusinessFlowNode {
  if (sourceID === root.id || sourceID === targetID) return root;
  const source = findFlowNode(root, sourceID);
  const target = findFlowNode(root, targetID);
  if (!source || !target || findFlowNode(source, targetID)) return root;
  // 动作/等待节点不是容器；拖入时按同级排序处理，避免产生不可执行的隐藏子节点。
  if (asChild && (target.kind === "action" || target.kind === "wait")) return relocateFlowNode(root, sourceID, targetID, false, true);
  const withoutSource = removeFlowNode(root, sourceID);
  const insert = (node: RealBusinessFlowNode): RealBusinessFlowNode => {
    if (asChild && node.id === targetID) {
      if (node.kind === "random") {
        const branches = node.branches?.length ? node.branches : [{ id: `${node.id}-branch-1`, weight: 1, children: [] }];
        return { ...node, branches: branches.map((branch, index) => index === 0 ? { ...branch, children: [...(branch.children || []), source] } : branch) };
      }
      return { ...node, children: [...(node.children || []), source] };
    }
    const insertInto = (children: RealBusinessFlowNode[] | undefined) => {
      if (!children) return children;
      const index = children.findIndex((item) => item.id === targetID);
      if (index < 0 || asChild) return children.map(insert);
      const next = [...children];
      next.splice(index + (after ? 1 : 0), 0, source);
      return next;
    };
    return {
      ...node,
      children: insertInto(node.children),
      elseChildren: insertInto(node.elseChildren),
      branches: node.branches?.map((branch) => ({ ...branch, children: insertInto(branch.children) || [] }))
    };
  };
  return insert(withoutSource);
}

export function FlowConfigEditor({
  scenario,
  actionOptions,
  onChange
}: {
  scenario: { id: string; name: string; flow?: RealBusinessFlowNode };
  actionOptions: Array<{ label: string; value: string }>;
  onChange: (flow: RealBusinessFlowNode | undefined) => void;
}) {
  const [selectedID, setSelectedID] = useState("");
  const [expandedKeys, setExpandedKeys] = useState<string[]>(() => flowExpandableNodeIDs(scenario.flow));
  const flow = scenario.flow;
  useEffect(() => {
    if (flow && (!selectedID || !findFlowNode(flow, selectedID))) setSelectedID(flow.id);
  }, [flow, selectedID]);
  useEffect(() => {
    const expandableIDs = new Set(flowExpandableNodeIDs(flow));
    setExpandedKeys((current) => current.length ? current.filter((id) => expandableIDs.has(id)) : [...expandableIDs]);
  }, [flow]);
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
  const addNode = (kind: RealBusinessFlowNode["kind"], actionID = actionOptions[0]?.value || "") => {
    if (!flow) return;
    const id = nextFlowNodeID(flow);
    const node: RealBusinessFlowNode = {
      id, name: kind === "action" ? actionOptions.find((item) => item.value === actionID)?.label || "未选择接口" : `新${FLOW_NODE_KIND_LABELS[kind]}`, kind, enabled: true, scope: "user",
      ...(kind === "action" ? { action: { interface_id: actionID } } : {}),
      ...(kind === "loop" ? { loop: { count: 1 } } : {}),
      ...(kind === "random" ? { branches: [{ id: `${id}-a`, weight: 1, children: [] }] } : {}),
      ...(kind === "condition" ? { condition: "变量名 == 值" } : {})
    };
    const parentID = selectedID || flow.id;
    const parent = findFlowNode(flow, parentID);
    onChange(appendFlowNode(flow, parentID, node));
    setExpandedKeys((current) => {
      const next = new Set(current);
      if (parent && parent.kind !== "action" && parent.kind !== "wait") next.add(parentID);
      if (kind !== "action" && kind !== "wait") next.add(id);
      return [...next];
    });
    setSelectedID(kind !== "action" && kind !== "wait" ? id : flowNodeKeepsSelection(parent) ? parentID : id);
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
    <div className="flow-editor-layout">
      <section className="flow-editor-palette" aria-label="组件库">
        <Text strong>组件库</Text><Text type="secondary">拖到流程区，或直接选择后插入当前节点。</Text>
        <Select placeholder="选择并插入接口动作" options={actionOptions} onChange={(value) => addNode("action", value)} />
        {(["once", "loop", "random", "condition", "wait", "cleanup"] as RealBusinessFlowNode["kind"][]).map((kind) => <Button key={kind} className="flow-palette-item" draggable onDragStart={(event) => event.dataTransfer.setData("flow-kind", kind)} onClick={() => addNode(kind)}>{FLOW_NODE_KIND_LABELS[kind]}</Button>)}
      </section>
      <section className="flow-editor-tree" aria-label="流程树" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { const kind = event.dataTransfer.getData("flow-kind") as RealBusinessFlowNode["kind"]; if (kind) { event.stopPropagation(); addNode(kind); } }}><Text strong>流程结构</Text><Text type="secondary">直接拖动任意非根节点即可排序或嵌套；随机、条件分支请在右侧属性中添加动作。</Text><Tree expandedKeys={expandedKeys} onExpand={(keys) => setExpandedKeys(keys.map(String))} blockNode draggable={{ icon: false, nodeDraggable: (node: any) => !String(node.key).startsWith(FLOW_BRANCH_KEY_PREFIX) && String(node.key) !== flow.id }} allowDrop={({ dropNode }: any) => !String(dropNode.key).startsWith(FLOW_BRANCH_KEY_PREFIX)} selectedKeys={[selectedID || flow.id]} onSelect={(keys) => setSelectedID(String(keys[0] || flow.id))} onDragStart={({ node }: any) => setSelectedID(String(node.key))} onDrop={(info: any) => { info.nativeEvent?.stopPropagation(); const targetID = String(info.node.key); if (targetID.startsWith(FLOW_BRANCH_KEY_PREFIX)) { message.info("请通过节点属性向指定分支添加动作"); return; } const dropPos = Number(String(info.node.pos).split("-").pop()); onChange(relocateFlowNode(flow, String(info.dragNode.key), targetID, !info.dropToGap, info.dropPosition > dropPos)); setSelectedID(String(info.dragNode.key)); }} treeData={flowTreeData(flow)} /></section>
      <section className="flow-editor-properties" aria-label="节点属性"><Text strong>节点属性</Text>{selected ? <Space direction="vertical" size={8} style={{ width: "100%" }}>
        {selected.kind !== "action" ? <Input addonBefore="名称" value={selected.name} onChange={(event) => patchSelected({ name: event.target.value })} /> : null}
        <Text type="secondary">节点类型：{FLOW_NODE_KIND_LABELS[selected.kind]}</Text>
        <Space size={8}><Text type="secondary">作用域</Text><Select value={selected.scope || "user"} options={FLOW_SCOPE_OPTIONS} onChange={(scope) => patchSelected({ scope: scope as RealBusinessFlowScope })} /></Space>
        <Switch checked={selected.enabled} checkedChildren="启用" unCheckedChildren="禁用" onChange={(enabled) => patchSelected({ enabled })} />
        {selected.kind === "action" ? <Select value={String((selected.action as { interface_id?: string } | undefined)?.interface_id || "")} options={actionOptions} placeholder="选择接口动作" onChange={(interface_id) => patchSelected({ name: actionOptions.find((item) => item.value === interface_id)?.label || String(interface_id), action: { interface_id } })} /> : null}
        {selected.kind === "condition" ? <Input addonBefore="条件" value={selected.condition || ""} onChange={(event) => patchSelected({ condition: event.target.value })} placeholder="变量名 == 值" /> : null}
        {selected.kind === "wait" ? <InputNumber min={0} value={selected.waitSec || 0} onChange={(waitSec) => patchSelected({ waitSec: Number(waitSec || 0) })} addonAfter="秒" /> : null}
        {selected.kind === "loop" ? <InputNumber min={1} value={selected.loop?.count || 1} onChange={(count) => patchSelected({ loop: { ...selected.loop, count: Number(count || 1) } })} addonAfter="轮" /> : null}
        {selected.id !== flow.id ? <Space wrap>
          <Button onClick={() => onChange(moveFlowNode(flow, selected.id, -1))}>上移</Button>
          <Button onClick={() => onChange(moveFlowNode(flow, selected.id, 1))}>下移</Button>
          <Button danger onClick={() => { onChange(removeFlowNode(flow, selected.id)); setSelectedID(flow.id); }}>删除当前节点</Button>
        </Space> : null}
      </Space> : <Text type="secondary">请选择流程节点。</Text>}</section>
    </div>
    <Collapse className="flow-json-collapse" size="small" items={[{ key: "json", label: "高级配置（JSON）", children: <Input.TextArea key={flow.id} autoSize={{ minRows: 12, maxRows: 28 }} defaultValue={JSON.stringify(flow, null, 2)} onBlur={(event) => { try { onChange(JSON.parse(event.target.value)); message.success("流程树已更新"); } catch { message.error("流程 JSON 格式错误"); } }} /> }]} />
  </Space>;
}

export function ResizableHeaderCell({ width, onResize, ...props }: any) {
  if (!width) return <th {...props} />;
  /* const monitoringConfigCard = (
    <Card bordered={false} title="资源监控">
      <Space direction="vertical" style={{ width: "100%" }} size={14}>
        <Alert showIcon type="info" message="全局监控环境" description="先在此完成监控配置与样本验证；之后任意专项压测会复用该配置，并将资源曲线关联到专项结果。" />
        <Card size="small" title={<SectionTitle title="资源监控配置" help="Prometheus 仅由协调 Agent 查询；Categraf 仅部署到明确选择的 SSH 托管被测服务。" />} extra={<Switch checked={model.monitoring.enabled} onChange={(enabled) => patchModel({ ...model, monitoring: { ...model.monitoring, enabled } })} />}>
          {model.monitoring.enabled ? <Space direction="vertical" style={{ width: "100%" }} size={10}>
            <Space wrap>
              <Select value={model.monitoring.source} style={{ width: 180 }} options={[{ label: "复用 Prometheus", value: "prometheus" }, { label: "Categraf Remote Write", value: "categraf" }]} onChange={(source) => patchModel({ ...model, monitoring: { ...model.monitoring, source } })} />
              <Select style={{ width: 300 }} placeholder="选择监控协调 Agent" value={model.monitoring.coordinatorAgentId || undefined} options={agents.filter((agent) => agent.status === "online").map((agent) => ({ value: agent.id, label: agentDisplayName(agent) }))} onChange={(coordinatorAgentId) => patchModel({ ...model, monitoring: { ...model.monitoring, coordinatorAgentId } })} />
              <InputNumber addonBefore="采样(s)" min={2} max={60} value={model.monitoring.intervalSec} onChange={(value) => patchModel({ ...model, monitoring: { ...model.monitoring, intervalSec: Number(value) || 5 } })} />
              <Checkbox checked={model.monitoring.continueOnFailure} onChange={(event) => patchModel({ ...model, monitoring: { ...model.monitoring, continueOnFailure: event.target.checked } })}>监控失败仍继续压测</Checkbox>
            </Space>
            {model.monitoring.source === "prometheus" ? <Space wrap>
              <Input addonBefore="Prometheus" placeholder="http://prometheus:9090" style={{ width: 360 }} value={model.monitoring.prometheusUrl} onChange={(event) => patchModel({ ...model, monitoring: { ...model.monitoring, prometheusUrl: event.target.value } })} />
              <Input.Password addonBefore="Bearer Token" placeholder="仅本次使用，不保存" style={{ width: 280 }} value={model.monitoring.prometheusBearerToken} onChange={(event) => patchModel({ ...model, monitoring: { ...model.monitoring, prometheusBearerToken: event.target.value } })} />
              <Checkbox checked={model.monitoring.prometheusInsecureTLS} onChange={(event) => patchModel({ ...model, monitoring: { ...model.monitoring, prometheusInsecureTLS: event.target.checked } })}>跳过 Prometheus TLS 校验</Checkbox>
            </Space> : <Space direction="vertical" style={{ width: "100%" }} size={8}>
              <Alert type="info" showIcon message="临时部署使用发布包内置的 flashcatcloud/categraf 官方 v0.5.17 Linux amd64/arm64 Release，并核验固定 SHA-256；运行时不联网下载。短期 Remote Write 令牌不会显示或保存到 GUI。" />
              <Space wrap>
                <Input addonBefore="协调 Agent 可达地址" placeholder="http://10.0.0.20:60442" style={{ width: 390 }} value={model.monitoring.categrafReceiverUrl} onChange={(event) => patchModel({ ...model, monitoring: { ...model.monitoring, categrafReceiverUrl: event.target.value } })} />
                <Input addonBefore="远端目录" placeholder="默认 ~/.quic-remote/categraf-monitoring" style={{ width: 310 }} value={model.monitoring.categrafInstallDir} onChange={(event) => patchModel({ ...model, monitoring: { ...model.monitoring, categrafInstallDir: event.target.value } })} />
                <Checkbox checked={model.monitoring.categrafCleanupOnStop} onChange={(event) => patchModel({ ...model, monitoring: { ...model.monitoring, categrafCleanupOnStop: event.target.checked } })}>停止后删除本次目录</Checkbox>
              </Space>
              <Text type="secondary">每个被选 Agent 必须在下方节点表中有同名“节点 ID”，用于把 Categraf 样本稳定映射到被测服务节点。</Text>
              {categrafDeployments.length ? <Table size="small" pagination={false} rowKey="id" dataSource={categrafDeployments} columns={[
                { title: "目标", dataIndex: "target_agent_id", width: 220 }, { title: "节点", dataIndex: "node_id", width: 180 },
                { title: "状态", dataIndex: "status", width: 140, render: (value: string) => runtimeStatusTag(value) },
                { title: "说明", dataIndex: "error", render: (value: string) => value || "等待首个采样" }
              ]} /> : null}
            </Space>}
            <Table size="small" rowKey="node_id" pagination={false} dataSource={model.monitoring.nodes} locale={{ emptyText: "请添加被测服务节点；Prometheus 模式填写标签选择器，Categraf 模式节点 ID 必须匹配所选 Agent ID。" }} columns={[
              { title: "节点 ID", dataIndex: "node_id", render: (_, node: any, index: number) => <Input value={node.node_id} onChange={(event) => { const nodes = [...model.monitoring.nodes]; nodes[index] = { ...node, node_id: event.target.value }; patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} /> },
              { title: "展示名", dataIndex: "display_name", render: (_, node: any, index: number) => <Input value={node.display_name} onChange={(event) => { const nodes = [...model.monitoring.nodes]; nodes[index] = { ...node, display_name: event.target.value }; patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} /> },
              { title: model.monitoring.source === "prometheus" ? "Prometheus 标签选择器" : "节点映射", dataIndex: "selector", render: (_, node: any, index: number) => model.monitoring.source === "prometheus" ? <Input placeholder={'instance="10.0.0.10:9100"'} value={node.selector} onChange={(event) => { const nodes = [...model.monitoring.nodes]; nodes[index] = { ...node, selector: event.target.value }; patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} /> : <Text type="secondary">由节点 ID 自动写入 Categraf 标签</Text> },
              { title: "操作", width: 90, render: (_, __, index: number) => <Button danger size="small" onClick={() => patchModel({ ...model, monitoring: { ...model.monitoring, nodes: model.monitoring.nodes.filter((_, itemIndex) => itemIndex !== index) } })}>删除</Button> }
            ]} />
            <Space wrap>
              <Button onClick={() => patchModel({ ...model, monitoring: { ...model.monitoring, nodes: [...model.monitoring.nodes, { node_id: `node-${model.monitoring.nodes.length + 1}`, display_name: "", selector: "" }] } })}>添加节点</Button>
              <Button type="primary" loading={monitoringLoading} onClick={verifyMonitoringConfiguration}>验证配置并采样</Button>
              <Button loading={monitoringLoading} onClick={startMonitoringRun}>启动资源监控</Button>
              <Button loading={monitoringLoading} disabled={!monitoringRunId} onClick={refreshMonitoringRun}>刷新资源数据</Button>
              <Button danger loading={monitoringLoading} disabled={!monitoringRunId} onClick={stopMonitoringRun}>停止并归档</Button>
            </Space>
            <Alert showIcon type={monitoringVerification.status === "success" ? "success" : monitoringVerification.status === "failed" ? "error" : "info"} message={monitoringVerification.status === "checking" ? "正在验证资源监控" : "资源监控验证结果"} description={monitoringVerification.detail + (monitoringVerification.checkedAt ? `（${new Date(monitoringVerification.checkedAt).toLocaleString()}）` : "")} />
          </Space> : <Text type="secondary">启用后先点击“验证配置并采样”；验证通过后，压测任务会自动复用全局配置。</Text>}
        </Card>
      </Space>
    </Card>
  ); */

  return (
    <Resizable width={width} height={0} handle={<span className="react-resizable-handle" onClick={(event) => event.stopPropagation()} />} onResize={onResize} draggableOpts={{ enableUserSelectHack: false }}>
      <th {...props} />
    </Resizable>
  );
}

export function HelpTip({ title, children }: { title: ReactNode; children?: ReactNode }) {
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

export function SectionTitle({ title, help }: { title: string; help?: ReactNode }) {
  return (
    <Space size={6}>
      <Text strong>{title}</Text>
      {help ? <HelpTip title={help} /> : null}
    </Space>
  );
}

export function RunDomainLabel({ title, desc }: { title: string; desc: string }) {
  return (
    <Space direction="vertical" size={0} style={{ minWidth: 118, lineHeight: 1.2 }}>
      <Text strong>{title}</Text>
      <Text type="secondary" style={{ fontSize: 12 }}>{desc}</Text>
    </Space>
  );
}

export function requestUrlFromFailureSample(item: any): string {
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

export function compactMixedFailureSamples(samples: any[], limit = 100) {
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

export function mixedJobErrorDetail(job: { label?: string; status?: string; error?: string; summary?: any }) {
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

export type ViewKey = "seed" | "environment" | "monitoring" | "interfaces" | "scenario" | "run" | "result" | "report" | "agents" | "history" | "acceptance" | "aiAssessment" | "aiDiagnostics" | "license" | "guide";
export type MonitoringRunEntry = MonitoringSnapshot & { coordinator_agent_id: string; coordinator_agent_name: string; coordinator_base_url: string };
export type AcceptanceSubMetric = "tunnel" | "online_users" | "concurrent_connections" | "new_connections";
export type NavKey =
  | ViewKey
  | "loadEnv"
  | "assets"
  | "assetControlInterfaces"
  | "assetControlScenarios"
  | "assetBusinessInterfaces"
  | "assetBusinessScenarios"
  | "aiAssist"
  | "runControl"
  | "runBusiness"
  | "runWireguard"
  | "runTunnel"
  | "runComposite"
  | "acceptanceTunnel"
  | "acceptanceOnlineUsers"
  | "acceptanceConcurrentConnections"
  | "acceptanceNewConnections"
  | "resultScenario"
  | "resultControl"
  | "resultBusiness"
  | "resultWireguard"
  | "resultTunnel";
export type ResultSubView = "scenario" | "control" | "business" | "wireguard" | "tunnel";
export type SpecialtyReportDomain = Exclude<ReportDomain, "composite">;
export type RunDomain = "env" | "control" | "business" | "wireguard" | "tunnel" | "composite";
export type ControlWorkStep = "interfaces" | "scenarios" | "execution" | "status";
export type BusinessWorkStep = "interfaces" | "scenarios" | "execution" | "status";
export type ClientWorkStep = "context" | "pool" | "business";
export type TunnelWorkStep = "topology" | "execution";
export type CompositeWorkStep = "scenario" | "load" | "acceptance" | "status";
export type AssetMode = "none" | "controlInterfaces" | "controlScenarios" | "businessInterfaces" | "businessScenarios";
export const APP_VERSION_LABEL = generatedAppVersionLabel;
export const DEFAULT_USERS_CSV_PATH = "samples/users_base_info.csv";
export const DEFAULT_PUBLIC_KEY = "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=";
export const DEFAULT_WIREGUARD_PEER_PUBLIC_KEY = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=";
export const DEFAULT_SEED_ADMIN_BASE_URL = "https://192.168.91.249:65443";
export type BuildInfo = {
  generated_at?: string;
  git_commit?: string;
  build_id?: string;
};

export const CSV_CACHE_KEY = "quic-loader.csv-cache.v1";
export const HISTORY_BASELINE_KEY = "quic-loader.history-baseline.v1";

export function reportDomainFromResultSubView(subView: ResultSubView): SpecialtyReportDomain {
  return ({
    scenario: "realBusiness",
    control: "control",
    business: "business",
    wireguard: "wireguard",
    tunnel: "tunnel"
  } as Record<ResultSubView, SpecialtyReportDomain>)[subView];
}

export function reportDomainFromHistoryRecord(record?: RunHistoryRecord): SpecialtyReportDomain {
  if (record?.domain === "business") return "business";
  if (record?.domain === "wireguard") return "wireguard";
  if (record?.domain === "tunnel") return "tunnel";
  if (record?.domain === "composite") return "realBusiness";
  if (record?.domain === "control") return "control";
  if ((record?.businessJobs || []).length) return "business";
  if ((record?.wireGuardClientsJobs || []).length) return "wireguard";
  if ((record?.tunnelJobs || []).length) return "tunnel";
  return "control";
}

export function loadCsvCache() {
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

export function extractCsvDeviceFingerprints(csvText: string): string[] {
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

export type RemoteStartResponse = {
  job_id: string;
  status: string;
  command: string;
};

export type RemoteStatusResponse = {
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

export type RemoteJobFileResponse = {
  job_id: string;
  name: string;
  path: string;
  content: string;
  truncated?: boolean;
};

export function remoteJobFailureDetail(status: RemoteStatusResponse, fallback: string): string {
  const reason = String(status.error || fallback).trim();
  const logs = String(status.logs || "").trim();
  if (!logs) return reason;
  const tail = logs.split(/\r?\n/).filter(Boolean).slice(-8).join(" | ");
  return `${reason}；执行日志：${tail}`;
}

export type DebugResult = {
  status: number;
  data: any;
  time: string;
} | null;

export type BusinessDebugResult = {
  status: number;
  data: any;
  time: string;
  logs?: string;
} | null;

export type BusinessLoadPhase = {
  name: string;
  durationSec: number;
  duration: string;
  concurrency: number;
  rps: number;
  scenarioIds: string[];
  scenarioAssignments: ScenarioAssignment[];
};

export type ReadinessRow = {
  key: string;
  level: "ok" | "warn" | "block";
  domain: string;
  item: string;
  detail: string;
  action: string;
};

export type TunnelSampleRow = TunnelSampleRecord;

export type WireGuardClientHealthRow = {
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
	creationStatus?: "creating" | "ready" | "failed" | "checking";
  tokenKeepalive?: string;
  tokenKeepaliveAttempts?: number;
  tokenKeepaliveSucceeded?: number;
  tokenKeepaliveFailed?: number;
  tokenKeepaliveLastError?: string;
  warnings?: string[];
  error?: string;
};

export type DebugStepView = {
  alias: string;
  templateId: string;
  name: string;
  method: string;
  path: string;
  bodyTemplate: string;
  dependsOn: string[];
  variableBindings: Array<{ from: string; to: string }>;
};

export function move<T>(arr: T[], from: number, to: number): T[] {
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export async function ensureDesktopLocalServices(): Promise<void> {
  if (!(window as any).__TAURI_INTERNALS__) return;
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    await invoke("ensure_local_services");
  } catch (error) {
    const detail = (error as Error).message || String(error);
    // The shell appends the service's own fatal line when it has one; adding
    // the "check your ports" hint on top would send the operator looking in
    // the wrong direction (a refused license is not a port problem).
    const explained = /license check failed|许可证/i.test(detail);
    throw new Error(
      explained
        ? `本地运行时启动失败：${detail}`
        : `本地运行时启动失败：${detail}。请确认复制的是完整发布目录，且 tools 下包含 quic-agent-manager.exe、quic-remote-agent.exe、quic-loader.exe、business-loader.exe，并且 60443/60442 端口未被其他程序占用。`
    );
  }
}

export async function checkDesktopDeliveryReadiness(): Promise<{ ready: boolean; root_dir: string; missing_bins: string[] } | null> {
  if (!(window as any).__TAURI_INTERNALS__) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke("check_delivery_readiness");
}

export async function readDesktopCsvPreview(csvPath: string): Promise<{ path: string; content: string; row_count: number; truncated: boolean } | null> {
  if (!(window as any).__TAURI_INTERNALS__ || !csvPath.trim()) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke("read_csv_preview", { csvPath });
}

export function fileNameFromPath(path: string): string {
  const p = path.replace(/\\/g, "/");
  const parts = p.split("/");
  return parts[parts.length - 1] || "users.csv";
}

export function displayPath(path: string): string {
  return String(path || "").replace(/^\\\\\?\\/, "");
}

export function createWireGuardRunFields(model: AppModel) {
  return {
    wireguard_key_strategy: model.run.wireGuardKeyStrategy || "static",
    wireguard_peer_public_key: model.run.wireGuardPeerPublicKey?.trim() || DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
    wireguard_endpoint: model.run.wireGuardEndpoint?.trim() || ""
  };
}

export function debugPayloadForDisplay(payload: any): any {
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

export function normalizeImported(preview: JmxImportPreview, existing: InterfaceTemplate[], replaceTemplates: boolean): JmxImportPreview {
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

export function shortTime(value: string): string {
  if (!value) return "-";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleTimeString();
}

export function fixedNumber(value: unknown, digits = 2): string {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
}

export function latencyText(value: unknown, digits = 2): string {
  const n = Number(value || 0);
  return Number.isFinite(n) && n > 0 ? n.toFixed(digits) : "-";
}

export function normalizeBusinessP95ForDisplay(value: unknown): number {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // 30s is the common request-timeout sentinel. Treat it as a failure signal,
  // not as a real latency percentile in the business-facing result view.
  if (n >= 30000) return 0;
  return n;
}

export function deltaNumber(value: unknown, baseline?: unknown): number | null {
  if (baseline === undefined || baseline === null) return null;
  const n = Number(value || 0);
  const b = Number(baseline || 0);
  if (!Number.isFinite(n) || !Number.isFinite(b)) return null;
  return n - b;
}

export function signedNumber(value: number, digits = 2): string {
  const fixed = fixedNumber(value, digits);
  return value > 0 ? `+${fixed}` : fixed;
}

export function roundNumber(value: unknown, digits = 3): number {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Number(n.toFixed(digits)) : 0;
}

export function mixedReadyDiagnostics(summary: any): ReadyDiagnosticsSummary | null {
  const value = summary?.ready_diagnostics || summary?.metric_model?.ready_diagnostics;
  return value && typeof value === "object" ? value as ReadyDiagnosticsSummary : null;
}

export function secondsBetween(start?: string, end?: string, nowMs = Date.now()): number {
  if (!start) return 0;
  const startMs = new Date(start).getTime();
  // Go 零时间 finished_at（0001-01-01）视为未结束，回退到 nowMs，避免运行中耗时被钳到 0
  const endMs = normalizeFinishedAt(end) ? new Date(String(end)).getTime() : nowMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 0;
  return Math.floor((endMs - startMs) / 1000);
}

/**
 * Wall-clock elapsed time for one runtime-observation job.
 * Running jobs use the absolute clock (so background-tab timer throttling cannot
 * slow the counter); terminal jobs use the Agent summary duration when present
 * and otherwise freeze at their finish timestamp instead of continuing to grow.
 */
export function jobElapsedSeconds(
  job: { status?: string; startedAt?: string; finishedAt?: string; localStartedAtMs?: number; summary?: { elapsed_sec?: number } },
  nowMs = Date.now()
): number {
  const terminal = isTerminalJobStatus(String(job.status || ""));
  const reported = Number(job.summary?.elapsed_sec);
  const hasReported = Number.isFinite(reported) && reported >= 0;
  if (terminal) {
    if (hasReported && reported > 0) return Math.floor(reported);
    const finishedAt = normalizeFinishedAt(job.finishedAt);
    if (finishedAt) return secondsBetween(job.startedAt, finishedAt, nowMs);
    return 0;
  }
  const live = job.localStartedAtMs && Number.isFinite(job.localStartedAtMs)
    ? Math.max(0, Math.floor((nowMs - job.localStartedAtMs) / 1000))
    : secondsBetween(job.startedAt, undefined, nowMs);
  return Math.max(live, hasReported ? Math.floor(reported) : 0);
}

export function formatDurationSec(value: unknown): string {
  const total = Math.max(0, Math.floor(Number(value || 0)));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return min > 0 ? `${min}分${sec.toString().padStart(2, "0")}秒` : `${sec}秒`;
}

/**
 * 指标卡数值区是单行 ellipsis，整句「已运行 x / 计划 y，剩余 z」会被截成
 * 「已运行 1分…」——跳动的秒数正好落在省略号后面，看起来像计时停住了。
 * 所以数值只放已运行时长，计划/剩余放进可换行的脚注。
 */
export function jobsTimingTile(jobs: Array<{ status: string; startedAt?: string; finishedAt?: string; durationSec?: number }>, nowMs = Date.now()): { value: string; footnote: string } {
  if (!jobs.length) return { value: "未启动", footnote: "尚未下发任务" };
  const timing = summarizeJobTiming(jobs, nowMs);
  const parts = timing.plannedSec > 0 ? [`计划 ${formatDurationSec(timing.plannedSec)}`] : [];
  parts.push(timing.running
    ? timing.plannedSec > 0 ? `剩余 ${formatDurationSec(timing.remainingSec)}` : "进行中"
    : "已结束");
  return { value: formatDurationSec(timing.elapsedSec), footnote: parts.join(" · ") };
}

export function valueWithDelta(value: unknown, baseline?: unknown, unit = "", digits = 2): string {
  const current = `${fixedNumber(value, digits)}${unit}`;
  const delta = deltaNumber(value, baseline);
  if (delta === null) return current;
  return `${current} (${signedNumber(delta, digits)}${unit})`;
}

export function latencyPercentileText(row?: { fail?: number; latencyPercentilesHidden?: boolean }, value?: unknown): ReactNode {
  if (!row) return "-";
  if (row.latencyPercentilesHidden && Number(value || 0) <= 0) {
    return <Text type="secondary">-（成功样本不足）</Text>;
  }
  const n = Number(value || 0);
  return n > 0 ? fixedNumber(n) : "-";
}

export function agentHostName(agent: Agent): string {
  if (agent.host) return agent.host;
  try {
    return new URL(agent.base_url || "").hostname;
  } catch {
    return String(agent.id || "").split(":")[0] || "";
  }
}

function categrafListenerPort(agent: Agent): number | null {
  if (agent.transport !== "ssh_tunnel") {
    const reported = Number(agent.agent_port);
    if (Number.isInteger(reported) && reported > 0 && reported <= 65535) return reported;
  }
  const listenerURL = agent.transport === "ssh_tunnel" ? agent.remote_agent_url : agent.base_url;
  try {
    const parsed = new URL(String(listenerURL || "").trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  } catch {
    return null;
  }
}

export function categrafReceiverUrlForCoordinator(agent: Agent | null): string {
  if (!agent) return "";
  const baseURL = String(agent.base_url || "").trim();
  if (/^https?:\/\//i.test(baseURL) && !/https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(baseURL)) {
    return baseURL.replace(/\/$/, "");
  }
  const host = (agent.transport === "ssh_tunnel" ? agent.ssh_host : agent.host) || agent.host || "";
  const normalizedHost = String(host).trim();
  if (!normalizedHost) return "";
  const port = categrafListenerPort(agent);
  if (!port) return "";
  const hostWithBrackets = normalizedHost.includes(":") && !normalizedHost.startsWith("[") ? `[${normalizedHost}]` : normalizedHost;
  return `http://${hostWithBrackets}:${port}`;
}

export function resolvedCategrafReceiverUrl(coordinator: Agent | null, configuredURL: string, targetAgentIDs: string[]): string {
  const explicit = configuredURL.trim();
  if (explicit) return explicit;
  if (coordinator && targetAgentIDs.length > 0 && targetAgentIDs.every((agentID) => agentID === coordinator.id)) {
    const port = categrafListenerPort(coordinator);
    return port ? `http://127.0.0.1:${port}` : "";
  }
  return categrafReceiverUrlForCoordinator(coordinator);
}

export function categrafReceiverEndpoint(agent: Agent): { host: string; port: number } | null {
  const baseURL = String(agent.transport === "ssh_tunnel" ? categrafReceiverUrlForCoordinator(agent) : agent.base_url || "").trim();
  if (/^https?:\/\//i.test(baseURL)) {
    try {
      const parsed = new URL(baseURL);
      return { host: parsed.hostname.toLowerCase(), port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)) };
    } catch {
      return null;
    }
  }
  const host = String(agent.host || "").trim().toLowerCase();
  const port = categrafListenerPort(agent);
  return host && port ? { host, port } : null;
}

export function knownAgentForCategrafReceiver(receiverURL: string, agents: Agent[]): Agent | null {
  try {
    const parsed = new URL(receiverURL);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const endpoint = { host: parsed.hostname.toLowerCase(), port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)) };
    return agents.find((agent) => {
      const candidate = categrafReceiverEndpoint(agent);
      return Boolean(candidate && candidate.host === endpoint.host && candidate.port === endpoint.port);
    }) || null;
  } catch {
    return null;
  }
}

export function normalizeLegacyAgentLabel(value: string): string {
  const trimmed = value.trim();
  const match = /^(?:jmeter|jemter)-(.*)$/i.exec(trimmed);
  return match ? `sdp-agent-${match[1] || "node"}` : trimmed;
}

export function agentDisplayName(agent: Agent): string {
  return normalizeLegacyAgentLabel(agent.display_name?.trim() || agent.name || agent.label || agentHostName(agent) || agent.id || "-");
}

export function agentCanCollect(agent: Agent): boolean {
  const roles = agent.allowed_roles || [];
  const isReverse = agent.transport === "reverse" || String(agent.base_url || "").toLowerCase().startsWith("reverse://");
  // A reverse deployment target must have a live command session. An offline
  // reverse record can remain in the Manager inventory after the service exits,
  // but it cannot accept the Categraf install or monitoring commands.
  if (isReverse && agent.status !== "online") return false;
  if (roles.length > 0 && !roles.includes("monitor_collector") && !isReverse) return false;
  // A reverse Agent can still be selected as a deployment target before its
  // local Categraf binary has been discovered.
  return Boolean(isReverse || agent.ssh_host || agent.categraf_available || agent.capabilities?.includes("resource_categraf_managed") || agent.capabilities?.includes("resource_prometheus"));
}

export function agentCategrafOptionLabel(agent: Agent): string {
  return agent.categraf_available ? agentDisplayName(agent) : `${agentDisplayName(agent)}（部署时自动安装）`;
}

export function tokenKeepaliveRepresentativeError(summary: any): string {
  const byNamespace = summary?.token_keepalive?.by_namespace;
  if (!byNamespace || typeof byNamespace !== "object") return "";
  for (const item of Object.values(byNamespace) as any[]) {
    const detail = String(item?.last_error || "").trim();
    if (detail) return detail;
  }
  return "";
}

export type AgentResourceRows = {
  os: string;
  cpu: string;
  memory: string;
  disk: string;
};

export function agentOSText(agent: Agent): string {
  const metrics = agent.host_metrics || {};
  const pretty = String(metrics.os_pretty_name || "").trim();
  if (pretty) return pretty;
  const name = String(metrics.os_name || "").trim();
  const version = String(metrics.os_version || "").trim();
  if (name || version) return [name, version].filter(Boolean).join(" ");
  // os-release 是事实标准，但极老发行版可能缺失；此时只报内核也不至于空白。
  return agent.os && agent.os !== "linux" ? agent.os : "未识别";
}

export function agentKernelText(agent: Agent): string {
  return String((agent.host_metrics || {}).kernel_release || "").trim();
}

export function agentArchText(agent: Agent): string {
  const arch = String(agent.arch || "").toLowerCase();
  if (arch === "amd64" || arch === "x86_64" || arch === "x86-64") return "x86_64";
  if (arch === "arm64" || arch === "aarch64") return "ARM64";
  return agent.arch || "";
}

function agentBytesText(bytes?: number): string {
  const value = Number(bytes || 0);
  if (value <= 0) return "";
  if (value >= 1024 ** 3) return `${fixedNumber(value / 1024 ** 3, value / 1024 ** 3 >= 100 ? 0 : 1)}GB`;
  if (value >= 1024 ** 2) return `${fixedNumber(value / 1024 ** 2, 0)}MB`;
  return `${fixedNumber(value / 1024, 0)}KB`;
}

export function agentResourceRows(agent: Agent): AgentResourceRows {
  const metrics = agent.host_metrics || {};
  const cores = Number(metrics.cpu_count || agent.cpu_num || 0);
  const arch = agentArchText(agent);
  const model = String(metrics.cpu_model || "").trim();
  const cpuParts = [arch || "架构未识别", cores > 0 ? `${cores}核` : "核数未识别"];
  if (model) cpuParts.push(model);
  const cpu = cpuParts.join(" · ");

  const memoryParts: string[] = [];
  const memTotal = agentBytesText(metrics.memory_total_bytes);
  if (memTotal) memoryParts.push(memTotal);
  const memType = String(metrics.memory_type || "").trim();
  const memSpeed = Number(metrics.memory_speed_mhz || 0);
  if (memType) memoryParts.push(memType + (memSpeed > 0 ? ` ${memSpeed}MHz` : ""));
  const memAvailable = agentBytesText(metrics.memory_available_bytes);
  let memory = memoryParts.length ? memoryParts.join(" · ") : "未识别";
  if (!memType && memAvailable) memory += ` · 可用 ${memAvailable}`;

  const disks = (metrics.disk_devices || []).filter((item) => item && item.name);
  const summed = disks.reduce((sum, item) => sum + Number(item.size_bytes || 0), 0);
  const diskTotal = Number(metrics.disk_total_bytes || 0) || summed;
  let disk: string;
  if (disks.length) {
    // media_type 是 Agent 归一化后的结论：虚拟/云盘一律 unknown，因为它们的
    // rotational 由 hypervisor 声明（QEMU 默认 rotational=1），并不代表宿主机
    // 真实介质。只有缺少 media_type 的旧 Agent 才回退到 rotational。
    const mediaOf = (item: { media_type?: string; rotational?: boolean }) => {
      const declared = String(item.media_type || "").trim().toLowerCase();
      if (declared === "ssd" || declared === "hdd" || declared === "unknown") return declared;
      return item.rotational ? "hdd" : "ssd";
    };
    const label = (media: string) => (media === "ssd" ? "SSD" : media === "hdd" ? "机械" : "介质未识别");
    const kinds = new Set(disks.map(mediaOf));
    const kindText =
      kinds.size > 1
        ? [...kinds].map(label).join("+")
        : label(kinds.values().next().value as string);
    const parts: string[] = [];
    if (diskTotal > 0) parts.push(`合计 ${agentBytesText(diskTotal)}`);
    parts.push(`${disks.length} 块 · ${kindText}`);
    disk = parts.join(" · ");
  } else if (diskTotal > 0) {
    disk = `合计 ${agentBytesText(diskTotal)} · 类型未识别`;
  } else {
    disk = "未识别";
  }
  const os = agentOSText(agent);
  return { os, cpu, memory, disk };
}

export function agentTaskSummary(agent: Agent): { running: number; finished: number; total: number } {
  const total = Number(agent.jobs_total || 0);
  const running = Number(agent.jobs_running || 0);
  return { running, finished: Math.max(total - running, 0), total };
}

export function agentResourceText(agent: Agent): string {
  const cpu = agent.host_metrics?.cpu_count || agent.cpu_num ? `${agent.host_metrics?.cpu_count || agent.cpu_num}核` : "";
  const available = Number(agent.host_metrics?.memory_available_bytes || 0);
  const total = Number(agent.host_metrics?.memory_total_bytes || 0);
  const mem = total > 0 ? `可用内存 ${fixedNumber(available / 1024 / 1024 / 1024, 1)}/${fixedNumber(total / 1024 / 1024 / 1024, 1)}G` : (agent.mem_alloc_mb ? `进程 ${fixedNumber(agent.mem_alloc_mb, 0)}MB` : "");
  const capacity = agent.capacity || agent.agent_validity;
  const capacityText = capacity?.suggested_max_online_users ? `建议 ${capacity.suggested_max_online_users} 在线` : "";
  return [cpu, mem, capacityText].filter(Boolean).join(" / ") || "-";
}

export type SSHAgentForm = {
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

export function newSSHAgentForm(): SSHAgentForm {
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
    remoteAgentPort: 60442,
    installDir: "$HOME/quic-remote",
    ensureAgent: true,
    uploadBundle: true,
    autoReconnect: true
  };
}

export function agentStatusTag(status?: string, checking = false) {
  if (checking) return <Tag color="orange" icon={<SyncOutlined spin />}>探测中</Tag>;
  if (status === "connecting") return <Tag color="processing" icon={<SyncOutlined spin />}>等待回连</Tag>;
  if (status === "online") return <Tag color="green">在线</Tag>;
  if (status === "offline") return <Tag color="red">离线</Tag>;
  return <Tag color="orange">{status || "未知"}</Tag>;
}

export function capabilityTag(ok: boolean | undefined, readyText: string, missingText: string, warn = false) {
  if (ok) return <Tag color="green">{readyText}</Tag>;
  return <Tag color={warn ? "orange" : "red"}>{missingText}</Tag>;
}

export const RUNTIME_STATUS_LABELS: Record<string, string> = {
  idle: "未执行",
  starting: "启动中",
  running: "执行中",
  stopping: "停止中",
  done: "完成",
  failed: "失败",
  stopped: "已停止",
  interrupted: "已中断"
};

export function runtimeStatusTag(status?: string) {
  const value = String(status || "idle");
  const label = RUNTIME_STATUS_LABELS[value] || value;
  if (value === "done") return <Tag color="green">{label}</Tag>;
  if (value === "failed") return <Tag color="red">{label}</Tag>;
  if (value === "running") return <Tag color="blue">{label}</Tag>;
  if (value === "interrupted") return <Tag color="volcano">{label}</Tag>;
  if (value === "stopping" || value === "starting") return <Tag color="orange">{label}</Tag>;
  return <Tag>{label}</Tag>;
}

export const MONITORING_STATE_LABELS: Record<string, string> = {
  ready: "就绪",
  collecting: "采集中",
  finalizing: "归档中",
  completed: "已完成",
  partial: "部分完成",
  failed: "失败"
};

export function monitoringStateTag(status?: string) {
  const value = String(status || "unknown");
  const color = value === "completed" ? "green" : value === "partial" ? "gold" : value === "failed" ? "red" : value === "collecting" ? "blue" : value === "finalizing" ? "orange" : "default";
  return <Tag color={color}>{MONITORING_STATE_LABELS[value] || value}</Tag>;
}

export function isMonitoringTerminalState(status?: string) {
  return ["completed", "partial", "failed"].includes(String(status || ""));
}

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
  login: "登录并获取访问策略/密钥",
  access_policy: "复用访问策略上下文",
  app_list: "刷新应用列表",
  refresh_token: "刷新 Token",
  logout: "退出登录",
  device_report: "上报设备信息",
  create_client: "创建客户端并等待隧道就绪",
  wait_ready: "校验隧道就绪状态",
  business_access: "访问授权应用",
  wait: "等待",
  cleanup_client: "清理客户端",
  custom: "自定义动作"
};

// 组件库只展示与执行器一一对应的编排单元；历史动作仍可被流程解析和执行。
export const REAL_BUSINESS_ACTION_OPTIONS: Array<{
  label: string;
  options: Array<{ value: RealBusinessScenarioStep["action"]; label: string }>;
}> = [
  { label: "初始化", options: (["login", "create_client"] as const).map((value) => ({ value, label: REAL_BUSINESS_ACTION_LABELS[value] })) },
  { label: "在线会话", options: (["refresh_token", "app_list"] as const).map((value) => ({ value, label: REAL_BUSINESS_ACTION_LABELS[value] })) },
  { label: "业务访问", options: (["business_access", "wait"] as const).map((value) => ({ value, label: REAL_BUSINESS_ACTION_LABELS[value] })) },
  { label: "退出清理", options: (["logout", "cleanup_client"] as const).map((value) => ({ value, label: REAL_BUSINESS_ACTION_LABELS[value] })) },
  { label: "扩展", options: (["device_report", "custom"] as const).map((value) => ({ value, label: REAL_BUSINESS_ACTION_LABELS[value] })) }
];

export type RealBusinessAssetKind = NonNullable<RealBusinessScenarioStep["assetRef"]>["kind"];
export type RealBusinessFlowAssetOption = {
  value: string;
  label: string;
  assetKind: RealBusinessAssetKind;
  assetId: string;
  action: RealBusinessScenarioStep["action"];
};

export function realBusinessAssetOptionKey(kind: RealBusinessAssetKind, id: string): string {
  return `asset:${kind}:${id}`;
}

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

export function newRealBusinessAssetStep(asset: RealBusinessFlowAssetOption, index: number): RealBusinessScenarioStep {
  const step = newRealBusinessStep(asset.action, index);
  const config = { ...step.config };
  if (asset.assetKind === "business_interface") {
    config.businessRefKind = "interface";
    config.businessInterfaceIds = [asset.assetId];
  } else if (asset.assetKind === "business_scenario") {
    config.businessRefKind = "scenario";
    config.businessScenarioIds = [asset.assetId];
  } else if (asset.assetKind === "control_interface") {
    config.controlRefKind = "interface";
    config.controlInterfaceId = asset.assetId;
  } else if (asset.assetKind === "control_scenario") {
    config.controlRefKind = "scenario";
    config.controlScenarioId = asset.assetId;
  } else if (asset.assetKind === "client_action") {
    config.clientActionId = asset.assetId;
  }
  return {
    ...step,
    name: asset.label,
    assetRef: { kind: asset.assetKind, id: asset.assetId, name: asset.label },
    config
  };
}

export const REAL_BUSINESS_DEFAULT_INPUTS: Record<RealBusinessScenarioStep["action"], string[]> = {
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

export const REAL_BUSINESS_DEFAULT_OUTPUTS: Record<RealBusinessScenarioStep["action"], string[]> = {
  // 默认登录动作引用“登录获取策略”资产，需声明该链路会产出的隧道配置变量。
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

export function controlScenarioOutputVars(scenario: ScenarioModel | undefined, templates: InterfaceTemplate[]): string[] {
  if (!scenario) return [];
  const templateMap = new Map(templates.map((item) => [item.id, item]));
  return uniqueRealBusinessVars(effectiveControlScenarioSteps(scenario).flatMap((step) =>
    (templateMap.get(step.templateId)?.extractors || []).map((extractor) => extractor.key)
  ));
}

export function controlStepAssetOutputVars(step: RealBusinessScenarioStep, scenarios: ScenarioModel[], templates: InterfaceTemplate[]): string[] {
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

export function businessStepAssetOutputVars(step: RealBusinessScenarioStep, business: AppModel["business"]): string[] {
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
        return (scenario ? effectiveBusinessScenarioSteps(scenario) : []).flatMap((scenarioStep) =>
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
  const available = new Set<string>(REAL_BUSINESS_INITIAL_VARS);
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

export function agentVersionAtLeast(version: string, expected: string) {
  return semanticVersionAtLeast(version, expected);
}

export function agentVersionState(version?: string) {
  if (!version) return { status: "unknown", label: "版本未知", color: "orange" };
  if (agentVersionAtLeast(version, EXPECTED_AGENT_VERSION)) return { status: "latest", label: "已最新", color: "green" };
  return { status: "updatable", label: "可更新", color: "blue" };
}

export function agentUpdateState(agent: Pick<Agent, "version" | "update_available" | "bundle_mismatch">) {
  // 修订不一致优先于版本号：同版本不同构建必须提示更新。此前版本号判定排在
  // 前面，旧构建 Agent 恒显"已最新"、更新按钮被禁用，双端修复只生效一半时
  // 看起来像"修过的问题在新包里复现"。
  if (agent.bundle_mismatch) return { status: "stale_build", label: "构建过旧", color: "gold" };
  if (agentVersionAtLeast(agent.version || "", EXPECTED_AGENT_VERSION)) {
    return { status: "latest", label: "已最新", color: "green" };
  }
  if (agent.update_available) return { status: "updatable", label: "需更新", color: "gold" };
  return agentVersionState(agent.version);
}

export function agentBuildRevisionLabel(agent: Pick<Agent, "bundle_revision" | "bundle_built_at">) {
  const revision = String(agent.bundle_revision || "").trim();
  if (!revision) return "构建修订未知";
  const builtAt = String(agent.bundle_built_at || "").trim();
  return `构建 ${revision.slice(0, 8)}${builtAt ? ` | ${builtAt}` : ""}`;
}

export function hasRealBusinessAgentCapability(agent: Pick<Agent, "version" | "mixed_journey" | "real_business">) {
  return agentVersionAtLeast(agent.version || "", EXPECTED_AGENT_VERSION) && agent.mixed_journey === true && agent.real_business === true;
}

export function validateWireGuardContextContent(content: string): string | null {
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

export type WireGuardContextStats = {
  rows: number;
  uniquePrivateKeys: number;
  uniquePublicKeys: number;
  allowedIpCount: number;
  allowedIps: string[];
  firstAllowedIps: string[];
};

export function wireGuardValue(item: any, keys: string[]): any {
  for (const key of keys) {
    const value = item?.wireguard?.[key] ?? item?.control?.[key] ?? item?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return "";
}

export function splitWireGuardAllowedIps(value: any): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

export function splitWireGuardContextLines(content: string): string[] {
  return content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function mergeWireGuardContextContents(contents: string[]) {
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

export function sliceWireGuardContextContent(content: string, start: number, count: number): string {
  const lines = splitWireGuardContextLines(content);
  const selected = lines.slice(Math.max(0, start), Math.max(0, start) + Math.max(0, count));
  return selected.length ? `${selected.join("\n")}\n` : "";
}

export function summarizeWireGuardContextContent(content: string): WireGuardContextStats {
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

export function extractBusinessTargetHosts(content: string): string[] {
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

export function normalizeWireGuardAllowedIp(value: string): string {
  return String(value || "").trim().split("/")[0];
}

export type HistoryCompareRow = {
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

export function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

export function markdownCell(value: unknown): string {
  const text = String(value ?? "-").replace(/\r?\n/g, "<br>").replace(/\|/g, "\\|").trim();
  return text || "-";
}

export function markdownTable(headers: string[], rows: unknown[][]): string {
  if (!rows.length) return "_无数据_";
  return [
    `| ${headers.map(markdownCell).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`)
  ].join("\n");
}

export function historyAgentLabels(record: RunHistoryRecord): string {
  const labels = [
    ...(record.jobs || []).map((job) => job.label || job.agentId),
    ...(record.businessJobs || []).map((job) => job.label || job.agentId),
    ...(record.wireGuardClientsJobs || []).map((job) => job.label || job.agentId),
    ...(record.tunnelJobs || []).map((job) => job.label || job.agentId)
  ].filter(Boolean);
  return [...new Set(labels)].join(", ") || "-";
}

export function historyWireGuardCounts(record: RunHistoryRecord) {
  const clients = record.wireGuardClientHealthRows?.length
    ? record.wireGuardClientHealthRows
    : (record.wireGuardClientsJobs || []).flatMap((job) => (
      Array.isArray(job.summary?.health_clients) ? job.summary.health_clients : []
    ));
  return {
    total: clients.length,
    ready: clients.filter((item: any) => Boolean(item?.ready)).length
  };
}

export function historyTunnelMetrics(record: RunHistoryRecord) {
  const rows = (record.tunnelSamples?.length ? record.tunnelSamples : record.tunnelSummaries) || [];
  return {
    samples: rows.length,
    maxRx: Math.max(0, ...rows.map((row) => Number(row.receivedMbps || 0))),
    maxLoss: Math.max(0, ...rows.map((row) => Number(row.lossPercent || 0)))
  };
}

export function buildHistoryCompareRow(record: RunHistoryRecord): HistoryCompareRow {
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

export function buildHistoryCompareCsv(rows: HistoryCompareRow[], baseline?: HistoryCompareRow): string {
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

export function buildHistoryCompareMarkdown(rows: HistoryCompareRow[], baseline?: HistoryCompareRow): string {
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
    `- 业务层最高 TPS：${bestBusiness?.name || "-"}，${fixedNumber(bestBusiness?.businessRps)} TPS，成功率 ${fixedNumber(bestBusiness?.businessSuccessRate)}%。`,
    `- 隧道最高接收吞吐：${bestTunnel?.name || "-"}，${fixedNumber(bestTunnel?.tunnelMaxRxMbps)} Mbps。`,
    "",
    "## 对比明细",
    markdownTable(
      ["任务", "基线", "状态", "开始时间", "场景", "并发", "控制TPS/P95/错误率", "业务TPS/成功率/下载", "WG Ready", "隧道RX/丢包"],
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

export function parseObjectText(text: string, fieldName: string): Record<string, any> {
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

export function safeUrlHostname(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

export function tunnelAddressForAgent(agent: Pick<Agent, "host" | "base_url" | "transport" | "ssh_host">): string {
  if (agent.transport === "ssh_tunnel" && agent.ssh_host?.trim()) return agent.ssh_host.trim();
  return agent.host?.trim() || safeUrlHostname(agent.base_url);
}

export function businessMissingVarHint(name: string): string {
  const lower = name.toLowerCase();
  if (["username", "password", "code", "ipprivate", "ippublic", "devid", "agentversion"].includes(lower)) {
    return "通常来自 CSV 用户数据，请检查调试 CSV 或用户上下文。";
  }
  if (["token", "preticket", "sessionid", "publickey"].includes(lower)) {
    return "通常来自控制层登录链路，请先生成 user_contexts.jsonl 或检查控制层提取变量。";
  }
  return "可能来自上游业务接口响应提取变量，请检查业务场景顺序和上游接口的提取变量配置。";
}

export function parseCsvLine(line: string): string[] {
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

export function percentileValue(values: number[], percentile: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1));
  return sorted[index] || 0;
}

export function inspectCsvContent(content: string, requiredFields: string[]) {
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

export type CsvShardInfo = {
  content: string;
  rowCount: number;
  startRow: number;
  endRow: number;
  firstUser: string;
  lastUser: string;
};

export function csvUsernameFromLine(headerLine: string, rowLine: string): string {
  const headers = parseCsvLine(headerLine).map((item) => item.trim().toLowerCase());
  const cols = parseCsvLine(rowLine);
  const usernameIndex = headers.findIndex((item) => ["username", "user", "account", "loginname", "login_name"].includes(item));
  const fallbackIndex = usernameIndex >= 0 ? usernameIndex : 0;
  return String(cols[fallbackIndex] || "").trim();
}

export function buildCsvContentShards(content: string, weights: number[]): CsvShardInfo[] {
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

export function controlLatencyChartOption(points: TrendPoint[]) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["TPS", "平均(ms)", "P95(ms)"], bottom: 0 },
    grid: { left: 44, right: 50, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: true },
    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "ms" }],
    series: [
      { name: "TPS", type: "bar", data: points.map((item) => item.tps), barMaxWidth: 22 },
      { name: "平均(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => item.avgMs), lineStyle: { width: 2 } },
      { name: "P95(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => item.p95), lineStyle: { width: 3 } }
    ]
  };
}

export function controlThroughputChartOption(points: TrendPoint[]) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["TPS", "并发数"], bottom: 0 },
    grid: { left: 44, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "并发" }],
    series: [
      { name: "TPS", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.tps), lineStyle: { width: 3 } },
      { name: "并发数", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => Number.isFinite(Number(item.concurrency)) ? Number(item.concurrency) : null), lineStyle: { width: 2, type: "dashed" } }
    ]
  };
}

export function tunnelThroughputChartOption(samples: TunnelSampleRow[]) {
  const peakMbps = Math.max(0, ...samples.flatMap((item) => [Number(item.sentMbps || 0), Number(item.receivedMbps || 0)]));
  const useGbps = peakMbps >= 1000;
  const factor = useGbps ? 1000 : 1;
  const unit = useGbps ? "Gbps" : "Mbps";
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: [`发送 ${unit}`, `接收 ${unit}`], bottom: 0 },
    grid: { left: 54, right: 18, top: 24, bottom: 44 },
    xAxis: { type: "category", data: samples.map((item) => item.final ? "最终" : shortTime(item.sampledAt)), axisLabel: timeAxisLabelOption(samples.map((item) => item.sampledAt)), boundaryGap: false },
    yAxis: { type: "value", name: unit },
    series: [
      { name: `发送 ${unit}`, type: "line", smooth: false, showSymbol: false, data: samples.map((item) => roundNumber(Number(item.sentMbps || 0) / factor, 3)), lineStyle: { width: 2 } },
      // 没有接收侧采样（老日志/服务端回报缺失）时留空且不连线，避免终点汇总被画成从 0 拉起。
      { name: `接收 ${unit}`, type: "line", smooth: false, showSymbol: true, connectNulls: false, data: samples.map((item) => item.receivedMbps === undefined ? null : roundNumber(Number(item.receivedMbps) / factor, 3)), lineStyle: { width: 3 } }
    ]
  };
}

export function formatTunnelRate(value: unknown, digits = 3): string {
  const mbps = Math.max(0, Number(value || 0));
  return mbps >= 1000 ? `${fixedNumber(mbps / 1000, digits)} Gbps` : `${fixedNumber(mbps, digits)} Mbps`;
}

export function formatByteVolume(value: unknown, digits = 3): string {
  const bytes = Math.max(0, Number(value || 0));
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = bytes;
  let unitIndex = 0;
  while (amount >= 1000 && unitIndex < units.length - 1) {
    amount /= 1000;
    unitIndex += 1;
  }
  return `${fixedNumber(amount, unitIndex === 0 ? 0 : digits)} ${units[unitIndex]}`;
}

/** 指标卡数值只有一行且会被省略号截断，大计数改用万/亿收敛到 5-6 个字符。 */
export function formatCompactCount(value: unknown): string {
  const total = Math.max(0, Math.round(Number(value || 0)));
  if (total < 10_000) return String(total);
  if (total < 100_000_000) return `${fixedNumber(total / 10_000, 2)}万`;
  return `${fixedNumber(total / 100_000_000, 2)}亿`;
}

/** 明细/脚注里给出精确值，避免只能看到收敛后的数量级。 */
export function formatExactCount(value: unknown): string {
  return Math.max(0, Math.round(Number(value || 0))).toLocaleString("zh-CN");
}

export function tunnelLossChartOption(samples: TunnelSampleRow[]) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["丢包率(%)", "Jitter(ms)"], bottom: 0 },
    grid: { left: 54, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: samples.map((item) => item.final ? "最终" : shortTime(item.sampledAt)), axisLabel: timeAxisLabelOption(samples.map((item) => item.sampledAt)), boundaryGap: false },
    yAxis: [{ type: "value", name: "丢包率" }, { type: "value", name: "Jitter" }],
    series: [
      { name: "丢包率(%)", type: "line", smooth: true, showSymbol: false, data: samples.map((item) => item.lossPercent === undefined ? null : roundNumber(item.lossPercent, 3)), lineStyle: { width: 3 } },
      { name: "Jitter(ms)", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: samples.map((item) => item.jitterMs === undefined ? null : roundNumber(item.jitterMs, 3)), lineStyle: { width: 3 } }
    ]
  };
}

export function tunnelTcpReliabilityChartOption(samples: TunnelSampleRow[]) {
  const retransmitRate = (item: TunnelSampleRow) => {
    if (item.retransmits === undefined) return null;
    // Interval rows are per-second counts; iperf3's terminal sum_sent.retransmits
    // is cumulative over the entire run. Put the final point on the same rate axis.
    return item.final
      ? roundNumber(Number(item.retransmits || 0) / Math.max(1, Number(item.durationSec || 0)), 2)
      : Number(item.retransmits || 0);
  };
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["TCP 重传(次/秒)", "发送/接收差值 Mbps"], bottom: 0 },
    grid: { left: 54, right: 54, top: 24, bottom: 44 },
    xAxis: { type: "category", data: samples.map((item) => item.final ? "最终" : shortTime(item.sampledAt)), axisLabel: timeAxisLabelOption(samples.map((item) => item.sampledAt)), boundaryGap: false },
    yAxis: [{ type: "value", name: "重传" }, { type: "value", name: "Mbps" }],
    series: [
      { name: "TCP 重传(次/秒)", type: "line", smooth: true, showSymbol: false, data: samples.map(retransmitRate), lineStyle: { width: 3 } },
      { name: "发送/接收差值 Mbps", type: "line", yAxisIndex: 1, smooth: true, showSymbol: true, connectNulls: true, data: samples.map((item) => item.receivedMbps === undefined ? null : roundNumber(Math.abs(Number(item.sentMbps || 0) - Number(item.receivedMbps)), 3)), lineStyle: { width: 2, type: "dashed" } }
    ]
  };
}

export function businessThroughputChartOption(summary: any) {
  const scenarios = businessGroupRows(summary?.business_scenarios, "scenario").slice(0, 20);
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["TPS", "下载 Mbps", "上传 Mbps"], bottom: 0 },
    grid: { left: 54, right: 24, top: 24, bottom: 58 },
    xAxis: { type: "category", data: scenarios.map((item) => item.name) },
    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "Mbps" }],
    series: [
      { name: "TPS", type: "bar", data: scenarios.map((item) => Number(item.rps.toFixed(2))) },
      { name: "下载 Mbps", type: "line", yAxisIndex: 1, smooth: true, data: scenarios.map((item) => Number(item.downloadMbps.toFixed(2))) },
      { name: "上传 Mbps", type: "line", yAxisIndex: 1, smooth: true, data: scenarios.map((item) => Number(item.uploadMbps.toFixed(2))) }
    ]
  };
}

export function businessLatencyTrendChartOption(points: BusinessTrendPoint[]) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["平均(ms)", "并发量"], bottom: 0 },
    grid: { left: 54, right: 44, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "ms" }, { type: "value", name: "并发" }],
    series: [
      { name: "平均(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.avgMs), lineStyle: { width: 3 } },
      { name: "并发量", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => Number(item.concurrency || 0)), lineStyle: { width: 2, type: "dashed" } }
    ]
  };
}

export function businessTrafficTrendChartOption(points: BusinessTrendPoint[]) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["业务TPS", "下载 Mbps", "上传 Mbps", "连接数"], bottom: 0 },
    grid: { left: 54, right: 54, top: 24, bottom: 54 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: false },
    yAxis: [{ type: "value", name: "TPS/Mbps" }, { type: "value", name: "连接" }],
    series: [
      { name: "业务TPS", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.rps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "下载 Mbps", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.downloadMbps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "上传 Mbps", type: "line", smooth: true, showSymbol: false, data: points.map((item) => Number(item.uploadMbps.toFixed(2))), lineStyle: { width: 3 } },
      { name: "连接数", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: points.map((item) => item.maxConnections), lineStyle: { width: 2, type: "dashed" } }
    ]
  };
}


export function realBusinessStageCapacityChartOption(rows: Array<{ name: string; concurrency: number; completedUsers: number; failedUsers: number; readyClients: number }>) {
  return {
    tooltip: { ...commonChartTooltip },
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

/** 客户端验证只表达响应时间；namespace 内固定单并发，不能伪造并发趋势。 */
export function wireGuardBusinessLatencyTrendChartOption(points: BusinessTrendPoint[]) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["平均(ms)"], bottom: 0 },
    grid: { left: 54, right: 24, top: 24, bottom: 44 },
    xAxis: { type: "category", data: points.map((item) => shortTime(item.at)), axisLabel: timeAxisLabelOption(points.map((item) => item.at)), boundaryGap: false },
    yAxis: { type: "value", name: "ms" },
    series: [
      { name: "平均(ms)", type: "line", smooth: true, showSymbol: false, data: points.map((item) => item.avgMs), lineStyle: { width: 3 } }
    ]
  };
}

export function realBusinessStageQualityChartOption(rows: Array<{ name: string; businessRps: number; businessP95: number; failedUsers: number; totalUsers: number }>) {
  return {
    tooltip: { ...commonChartTooltip },
    legend: { data: ["业务TPS", "业务P95(ms)", "失败率(%)"], bottom: 0 },
    grid: { left: 54, right: 54, top: 24, bottom: 52 },
    xAxis: { type: "category", data: rows.map((item) => item.name) },
    yAxis: [{ type: "value", name: "TPS/ms" }, { type: "value", name: "失败率" }],
    series: [
      { name: "业务TPS", type: "line", smooth: true, data: rows.map((item) => roundNumber(item.businessRps, 2)), lineStyle: { width: 3 } },
      { name: "业务P95(ms)", type: "line", smooth: true, data: rows.map((item) => roundNumber(item.businessP95, 2)), lineStyle: { width: 3 } },
      { name: "失败率(%)", type: "bar", yAxisIndex: 1, data: rows.map((item) => item.totalUsers > 0 ? roundNumber(item.failedUsers / item.totalUsers * 100, 2) : 0) }
    ]
  };
}

export function realBusinessBottleneckChartOption(rows: Array<{ domain: string; success: number; fail: number }>) {
  return {
    tooltip: { ...commonChartTooltip, trigger: "item" },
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

export function realBusinessScenarioAttributionChartOption(rows: Array<{ name: string; completedUsers: number; failedUsers: number; readyClients: number }>) {
  return {
    tooltip: { ...commonChartTooltip },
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

export function buildBusinessLoadPhases(business: AppModel["business"], fallbackScenarioIds: string[] = []): BusinessLoadPhase[] {
  const selectedIds = (business.selectedScenarioIds || []).filter(Boolean);
  const defaultScenarioIds = selectedIds.length
    ? selectedIds
    : (fallbackScenarioIds.filter(Boolean).length ? fallbackScenarioIds.filter(Boolean) : (business.scenarios[0]?.id ? [business.scenarios[0].id] : []));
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

export function agentLoadPlan(value: unknown, fallback: ReturnType<typeof defaultUnifiedLoadPlan>) {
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

export function agentLoadPlanDurationSec(plan: ReturnType<typeof agentLoadPlan>): number {
  return plan.stages.reduce((total, stage) => {
    return total + Math.max(0, Number(stage.transitionSec) || 0) + Math.max(0, Number(stage.holdSec) || 0);
  }, 0);
}

export function buildControlLoadPhasesPreview(model: AppModel, scenarioRef: string): ControlLoadPhase[] {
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
