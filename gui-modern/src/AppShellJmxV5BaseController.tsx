import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Card, Checkbox, Collapse, DatePicker, Dropdown, Input, InputNumber, Layout, Menu, Modal, Popconfirm, Progress, Radio, Segmented, Select, Space, Steps, Switch, Table, Tabs, Tag, Tooltip, Tree, Typography, message } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import ReactECharts from "echarts-for-react";
import { ApiOutlined, ApartmentOutlined, BarChartOutlined, ClearOutlined, CloudServerOutlined, DatabaseOutlined, DesktopOutlined, FileTextOutlined, FundProjectionScreenOutlined, HistoryOutlined, MonitorOutlined, ReloadOutlined, RocketOutlined, StopOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { Resizable } from "react-resizable";
import "react-resizable/css/styles.css";
import type { AppModel, BusinessInterface, BusinessScenario, BusinessScenarioStep, InterfaceTemplate, ReadyDiagnosticsSummary, RealBusinessFlowNode, RealBusinessFlowScope, RealBusinessJourneyConfig, RealBusinessScenario, RealBusinessScenarioStep, ResultRow, ScenarioModel, ScenarioStep, WireGuardKeyStrategy } from "./types";
import { loadModel, saveModel } from "./storage";
import { describeClearedAgentSelections, reconcileAgentSelection } from "./agentSelectionReconcile";
import { validateEnvironmentForApply } from "./appShellDataHelpers";
import type { JmxImportPreview } from "./jmx_import_v2";
import { parseJmxPreviewV2 } from "./jmx_import_v2";
import { parseDebugLogs, stringifyPretty } from "./debugLogParser";
import { explainBusinessError } from "./businessErrorHints";
import { syncContractEnvironments, toContractEnvironments } from "./contractSync";
import { downloadText } from "./download";
import { probeLicense, readLicenseStartupFailure } from "./licenseBridge";
import { isLicenseBlocking } from "./licenseStatus";
import { resolveManagerBase } from "./webMode";
import { connectSSHManagedAgent, deleteAgentById, deleteManagerHistory, deployOfficialCategraf, disconnectSSHManagedAgent, ensureLocalAgent, explainAgentProxyError, fetchBundleInfo, fetchOfficialCategrafStatus, listAgents, listManagerHistory, openBundleFolder, proxyAgentRequest, refreshAgents, registerAgent, renameAgent, resetReverseAgentCredential, stopOfficialCategraf, stopOfficialCategrafByRun, testSSHManagedAgent, updateAgent, updateAgentAuthToken, updateAgentPolicy, upsertManagerHistory, type Agent, type CategrafDeployment } from "./managerClient";
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport, type BusinessReportData, type ControlTrendReportPoint, type ReportDomain, type ReportMeta, type ReportMetricMappingRow, type ReportScope, type WireGuardClientAuditReportRow, type WireGuardClientsReportData } from "./reportExport";
import { combineMonitoringSnapshots, constrainMonitoringSnapshot, formatCategrafDeploymentFailures, mergeCategrafDeployments, mergeMonitoringSnapshot, newlyTerminalCategrafDeployments, pendingCategrafDeployments, troubledCategrafDeployments } from "./monitoringClient";
import { monitoringMetricCoverage } from "./monitoringReadiness";
import { buildScenarioInterfaceResultTree, type LayeredResultRow } from "./resultGrouper";
import { mergeSummaries, parseSummaryObject, type SummaryFile } from "./resultParser";
import { buildResultNodes } from "./resultTree";
import { appendTrendPoint, buildTrendPoint, deleteRunHistory, historySampleCount, listRunHistory, mergeHistoryRecords, saveRunHistory, updateRunHistory, type RunHistoryRecord, type TrendPoint } from "./runHistory";
import { needsHistoryRecovery, rebuildTerminalControlRecord } from "./historyRecovery";
import { clampPercent, guardWireGuardLoadCompletion, isTerminalJobStatus, isTransientAgentPollingError, normalizeFinishedAt, normalizePrecheckConcurrency, phaseFromJobs, phaseFromJobsDuringPoll, realBusinessDeadlineBudget, splitConcurrency, splitConcurrencyExactly, summarizeJobTiming, trimPolledLogs, type BusinessExecutionJob, type ExecutionJob, type RunPhase, type TunnelExecutionJob, type WireGuardClientsExecutionJob, type WireGuardObserveExecutionJob } from "./runJob";
import { buildBusinessInterfaceDebugScenarioContent, buildCompositeScenarioContent, buildControlInterfaceDebugSteps, buildDebugScenarioContent, buildScenarioContent, CONTROL_DEBUG_FALLBACK_CSV, effectiveBusinessScenarioSteps, effectiveControlScenarioSteps, extractTemplateRefs, type ControlDebugSelection, type ControlLoadPhase } from "./scenarioBuilder";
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
import { ResourceCorrelationPanel } from "./ResourceCorrelationPanel";
import { CapacityPlannerCard } from "./CapacityPlannerCard";
import { KernelDiagnosticsCard } from "./KernelDiagnosticsCard";
import { AutoHuntingCard } from "./AutoHuntingCard";
import type { MonitoringConfig, MonitoringNodeConfig, MonitoringSnapshot, MonitoringSource } from "./monitoringTypes";
import { EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";
import { semanticVersionAtLeast } from "./version";
import { hasRealBusinessResult, realBusinessActionHasEvidence, realBusinessScenarioMetrics, visibleRealBusinessUserStates } from "./realBusinessResult";
import sdpPerfLogo from "./assets/sdp-perf-logo.svg";

import {
  WIREGUARD_CONTEXT_MAX_AGE_MS,
  CLIENT_BUSINESS_PARALLELISM_DEFAULT,
  CLIENT_BUSINESS_PARALLELISM_MAX,
  Sider,
  Content,
  BUSINESS_CONTENT_TYPE_OPTIONS,
  inferBusinessContentType,
  businessHeadersForContentType,
  Title,
  Text,
  SEED_AUTH_TIME_FORMAT,
  parseSeedAuthTime,
  formatSeedAuthTime,
  FLOW_NODE_KIND_LABELS,
  FLOW_SCOPE_LABELS,
  FLOW_SCOPE_OPTIONS,
  flowScopeLabel,
  FLOW_NODE_KIND_OPTIONS,
  FLOW_BRANCH_KEY_PREFIX,
  monitoringNodeSource,
  monitoringNodeDisplayName,
  monitoringRunSource,
  normalizedMonitoringNodes,
  publicMonitoringNodes,
  resolveCategrafNodeBindings,
  flowBranchTreeKey,
  flowTreeData,
  flowExpandableNodeIDs,
  updateFlowNode,
  removeFlowNode,
  findFlowNode,
  insertFlowNodeAfter,
  appendFlowNode,
  nextFlowNodeID,
  flowNodeKeepsSelection,
  moveFlowNode,
  relocateFlowNode,
  FlowConfigEditor,
  ResizableHeaderCell,
  HelpTip,
  SectionTitle,
  RunDomainLabel,
  requestUrlFromFailureSample,
  compactMixedFailureSamples,
  mixedJobErrorDetail,
  APP_VERSION_LABEL,
  DEFAULT_USERS_CSV_PATH,
  DEFAULT_PUBLIC_KEY,
  DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
  DEFAULT_SEED_ADMIN_BASE_URL,
  CSV_CACHE_KEY,
  HISTORY_BASELINE_KEY,
  reportDomainFromResultSubView,
  reportDomainFromHistoryRecord,
  loadCsvCache,
  extractCsvDeviceFingerprints,
  remoteJobFailureDetail,
  move,
  ensureDesktopLocalServices,
  checkDesktopDeliveryReadiness,
  readDesktopCsvPreview,
  fileNameFromPath,
  displayPath,
  createWireGuardRunFields,
  debugPayloadForDisplay,
  normalizeImported,
  shortTime,
  fixedNumber,
  latencyText,
  normalizeBusinessP95ForDisplay,
  deltaNumber,
  signedNumber,
  roundNumber,
  mixedReadyDiagnostics,
  secondsBetween,
  formatDurationSec,
  jobsTimingTile,
  valueWithDelta,
  latencyPercentileText,
  agentHostName,
  resolvedCategrafReceiverUrl,
  normalizeLegacyAgentLabel,
  agentDisplayName,
  agentCanCollect,
  agentCategrafOptionLabel,
  tokenKeepaliveRepresentativeError,
  agentResourceText,
  newSSHAgentForm,
  agentStatusTag,
  capabilityTag,
  RUNTIME_STATUS_LABELS,
  runtimeStatusTag,
  MONITORING_STATE_LABELS,
  monitoringStateTag,
  isMonitoringTerminalState,
  REAL_BUSINESS_STEP_TYPE_LABELS,
  REAL_BUSINESS_ACTION_LABELS,
  REAL_BUSINESS_ACTION_OPTIONS,
  realBusinessAssetOptionKey,
  REAL_BUSINESS_STEP_TYPE_OPTIONS,
  REAL_BUSINESS_JOURNEY_MODE_OPTIONS,
  REAL_BUSINESS_PHASE_OPTIONS,
  REAL_BUSINESS_RUN_MODE_OPTIONS,
  REAL_BUSINESS_FAILURE_POLICY_OPTIONS,
  REAL_BUSINESS_RETRY_BACKOFF_OPTIONS,
  CLIENT_ACTION_OPTIONS,
  realBusinessPhaseOptionsForStep,
  realBusinessStageForAction,
  normalizeRealBusinessStepForType,
  realBusinessStepTypeColor,
  newRealBusinessStep,
  newRealBusinessAssetStep,
  REAL_BUSINESS_DEFAULT_INPUTS,
  REAL_BUSINESS_DEFAULT_OUTPUTS,
  inferControlActionFromAsset,
  uniqueRealBusinessVars,
  effectiveRealBusinessInputs,
  effectiveRealBusinessOutputs,
  controlScenarioOutputVars,
  controlStepAssetOutputVars,
  businessStepAssetOutputVars,
  realBusinessAssetOutputVars,
  effectiveRealBusinessOutputsWithAssets,
  analyzeRealBusinessScenarioDependencies,
  agentVersionAtLeast,
  agentVersionState,
  agentUpdateState,
  agentBuildRevisionLabel,
  hasRealBusinessAgentCapability,
  validateWireGuardContextContent,
  wireGuardValue,
  splitWireGuardAllowedIps,
  splitWireGuardContextLines,
  mergeWireGuardContextContents,
  sliceWireGuardContextContent,
  summarizeWireGuardContextContent,
  extractBusinessTargetHosts,
  normalizeWireGuardAllowedIp,
  csvCell,
  markdownCell,
  markdownTable,
  historyAgentLabels,
  historyWireGuardCounts,
  historyTunnelMetrics,
  buildHistoryCompareRow,
  buildHistoryCompareCsv,
  buildHistoryCompareMarkdown,
  parseObjectText,
  safeUrlHostname,
  tunnelAddressForAgent,
  businessMissingVarHint,
  parseCsvLine,
  percentileValue,
  inspectCsvContent,
  csvUsernameFromLine,
  buildCsvContentShards,
  controlLatencyChartOption,
  controlThroughputChartOption,
  tunnelThroughputChartOption,
  formatTunnelRate,
  formatByteVolume,
  formatCompactCount,
  formatExactCount,
  tunnelLossChartOption,
  tunnelTcpReliabilityChartOption,
  businessThroughputChartOption,
  businessLatencyTrendChartOption,
  businessTrafficTrendChartOption,
  realBusinessStageCapacityChartOption,
  wireGuardBusinessLatencyTrendChartOption,
  realBusinessStageQualityChartOption,
  realBusinessBottleneckChartOption,
  realBusinessScenarioAttributionChartOption,
  buildBusinessLoadPhases,
  agentLoadPlan,
  agentLoadPlanDurationSec,
  buildControlLoadPhasesPreview,
  type ViewKey,
  type AcceptanceSubMetric,
  type MonitoringRunEntry,
  type NavKey,
  type ResultSubView,
  type SpecialtyReportDomain,
  type RunDomain,
  type ControlWorkStep,
  type BusinessWorkStep,
  type ClientWorkStep,
  type TunnelWorkStep,
  type CompositeWorkStep,
  type AssetMode,
  type BuildInfo,
  type RemoteStartResponse,
  type RemoteStatusResponse,
  type RemoteJobFileResponse,
  type DebugResult,
  type BusinessDebugResult,
  type BusinessLoadPhase,
  type ReadinessRow,
  type TunnelSampleRow,
  type WireGuardClientHealthRow,
  type DebugStepView,
  type SSHAgentForm,
  type RealBusinessAssetKind,
  type RealBusinessFlowAssetOption,
  type WireGuardContextStats,
  type HistoryCompareRow,
  type CsvShardInfo,
} from "./AppShellJmxV5Shared";

type MonitoringRuntimeRun = {
  runId: string;
  agentBaseUrl: string;
  agentId?: string;
  nodeIds: string[];
  snapshot?: MonitoringSnapshot;
};

type MonitoringRuntime = {
  runId: string;
  agentBaseUrl: string;
  historyId: string;
  nodeIds: string[];
  deployments: CategrafDeployment[];
  runs: MonitoringRuntimeRun[];
};

type AppShellJmxV5BaseFutureDependencies = {
  patchModel: (next: AppModel) => void;
  selectedAgents: Agent[];
  csvVariableNames: string[];
  phaseFromAllJobs: (quicJobs: ExecutionJob[], tunnels: TunnelExecutionJob[]) => RunPhase;
};

// Agent 手册里允许改监听端口：默认 60442 已经避开了 18080 这类常被占用的端口
// （业务节点上 18080 是 cAdvisor 的 docker-proxy），个别机器还冲突时再手工指定。
// 端口改动交给 Manager 重新生成命令，前端不改写命令文本。
function AgentManualContent({ managerBase, initialCommand, enrollmentToken }: { managerBase: string; initialCommand: string; enrollmentToken: string }) {
  const [listenPort, setListenPort] = useState("");
  const [command, setCommand] = useState(initialCommand);
  const [commandError, setCommandError] = useState("");
  const port = listenPort.trim();
  const healthPort = port || "60442";

  useEffect(() => {
    if (!port) {
      setCommand(initialCommand);
      setCommandError("");
      return;
    }
    const portNumber = Number(port);
    if (!/^\d{1,5}$/.test(port) || portNumber < 1 || portNumber > 65535) {
      setCommandError("监听端口需为 1-65535 的数字，例如 18082");
      return;
    }
    setCommandError("");
    const timer = setTimeout(() => {
      fetchBundleInfo(managerBase, `:${port}`)
        .then((data) => setCommand(String(data?.curl_command || data?.secure_curl_command || initialCommand)))
        .catch((e) => setCommandError(`安装命令生成失败: ${(e as Error).message}`));
    }, 300);
    return () => clearTimeout(timer);
  }, [port, managerBase, initialCommand]);

  return (
    <Space direction="vertical" style={{ width: "100%" }} size={10}>
      <Space size={8} wrap>
        <Input
          addonBefore="监听端口"
          placeholder="默认 60442"
          value={listenPort}
          style={{ width: 220 }}
          onChange={(e) => setListenPort(e.target.value)}
        />
        <Typography.Text type="secondary">留空即默认 60442；如果目标机上这个端口也被占用，再填一个空闲端口。</Typography.Text>
      </Space>
      {commandError ? <Typography.Text type="warning">{commandError}</Typography.Text> : null}
      <pre style={{ background: "#f5f5f5", padding: 12, borderRadius: 4, whiteSpace: "pre-wrap" }}>
        {`# 安装/更新 Agent
# 当前 GUI 期望 Agent 版本: ${EXPECTED_AGENT_VERSION}
# 如果列表中显示“旧版/未知/需升级”，请重新执行下面命令。
# 安装脚本会自动检测并尝试安装 iproute2/iproute 与 wireguard-tools，用于多 WireGuard 客户端 namespace 验证。
# 正式 systemd 服务名为 sdp-perf-agent.service；quic-remote-agent 是二进制名，不是服务名。
# 监听端口: ${healthPort}${port ? "（自定义）" : "（默认）"}
# Manager 已自动生成本机 enrollment token，下面命令已带上该 token，可直接复制执行；
# 该 token 相当于 Agent 的入网凭证，请勿泄露给非授权人员。当前 token: ${enrollmentToken || "(获取中，可点击“复制安装/更新命令”重试)"}
${command}

# 查看状态
sudo systemctl status sdp-perf-agent --no-pager
curl -fsS http://127.0.0.1:${healthPort}/health

# 启动/停止/重启/开机自启
sudo systemctl start sdp-perf-agent
sudo systemctl stop sdp-perf-agent
sudo systemctl restart sdp-perf-agent
sudo systemctl enable sdp-perf-agent

# 查看日志
sudo journalctl -u sdp-perf-agent -n 200 --no-pager
sudo journalctl -u sdp-perf-agent -f

# 反向连接恢复
# GUI 退出时本地 Manager 会停止；GUI 重新打开后会自动启动 Manager。
# 保持 sdp-perf-agent 运行即可自动重连，不需要重装 Agent。
# 若日志显示 "invalid Agent credential" 或页面持续离线：
# 在终端管理中，对该离线反向 Agent 点击“恢复连接”并确认。
# 此操作只清除 Manager 侧的过期凭据；Agent 下次轮询会自动领取新凭据，无需重新提供 enrollment token。
#
# 若该 Agent 记录已被从终端管理中删除（不再是“已知但离线”，而是“未知”），
# 则无法用“恢复连接”找回；必须使用上面带 enrollment token 的安装命令重新入网。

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
iperf3 -s -p 10021

# 手工验证 UDP 打流示例
iperf3 -J -u -b 100M -c <iperf3-server-ip> -p 10021 -t 30

# 卸载
sudo systemctl disable --now sdp-perf-agent
sudo rm -f /etc/systemd/system/sdp-perf-agent.service
sudo systemctl daemon-reload
sudo rm -rf /opt/quic-remote
sudo rm -rf /etc/sdp-perf-agent`}
      </pre>
    </Space>
  );
}

export function useAppShellJmxV5BaseController(baseFutureDependencies: { current: AppShellJmxV5BaseFutureDependencies }) {
  const [model, setModel] = useState<AppModel>(() => loadModel());
  // modelRef 始终指向最新模型，供异步回调（Agent 轮询对账等）读取，避免用闭包里的
  // 旧快照做 reconcile 导致反复弹提示、并把用户期间的修改覆盖回旧值。
  const modelRef = useRef(model);
  modelRef.current = model;
	const [wireGuardClientPagination, setWireGuardClientPagination] = useState({ current: 1, pageSize: 20 });
  const [view, setView] = useState<ViewKey>("environment");
  const [acceptanceSubMetric, setAcceptanceSubMetric] = useState<AcceptanceSubMetric>("tunnel");
  const [runDomain, setRunDomain] = useState<RunDomain>("control");
  const [controlWorkStep, setControlWorkStep] = useState<ControlWorkStep>("execution");
  const [businessWorkStep, setBusinessWorkStep] = useState<BusinessWorkStep>("interfaces");
  const [clientWorkStep, setClientWorkStep] = useState<ClientWorkStep>("context");
  const [tunnelWorkStep, setTunnelWorkStep] = useState<TunnelWorkStep>("topology");
  const [compositeWorkStep, setCompositeWorkStep] = useState<CompositeWorkStep>("scenario");
  const [assetMode, setAssetMode] = useState<AssetMode>("none");
  const [editingControlFlowScenarioId, setEditingControlFlowScenarioId] = useState("");
  const [editingBusinessFlowScenarioId, setEditingBusinessFlowScenarioId] = useState("");
  const [controlVariableFlowScenarioId, setControlVariableFlowScenarioId] = useState("");
  const [businessVariableFlowScenarioId, setBusinessVariableFlowScenarioId] = useState("");
  const [newScenarioName, setNewScenarioName] = useState("");
  const [newStepTemplateId, setNewStepTemplateId] = useState("");
  const [runOrder, setRunOrder] = useState<string[]>(model.scenarios.map((s) => s.id));
  const [runEnabled, setRunEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(model.scenarios.map((s) => [s.id, false])));
  const [executedControlScenarioIds, setExecutedControlScenarioIds] = useState<string[]>([]);
  const [rows, setRows] = useState<ResultRow[]>([]);
  const [summaryRaw, setSummaryRaw] = useState<any>(null);
  const [runAssessment, setRunAssessment] = useState<any>(null);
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
  const [seedError, setSeedError] = useState("");
  const [remoteJobId, setRemoteJobId] = useState("");
  const [remoteStatus, setRemoteStatus] = useState("");
  const [resultSource, setResultSource] = useState("");
  const [csvContent, setCsvContent] = useState("");
  const [csvName, setCsvName] = useState("");
  const [csvSource, setCsvSource] = useState("");
  const [csvPathPreview, setCsvPathPreview] = useState<{ path: string; content: string; rowCount: number; error?: string } | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveClockTick, setLiveClockTick] = useState(Date.now());
  const [targetDuration, setTargetDuration] = useState(0);
  const [editingTemplate, setEditingTemplate] = useState<InterfaceTemplate | null>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [agentPolicyTarget, setAgentPolicyTarget] = useState<Agent | null>(null);
  const [agentPolicyRoles, setAgentPolicyRoles] = useState<string[]>([]);
  const [agentPolicyLabels, setAgentPolicyLabels] = useState("{}");
  const [agentPolicySaving, setAgentPolicySaving] = useState(false);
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
  const wireGuardAgentSelectionInitializedRef = useRef(false);
  const [executionJobs, setExecutionJobs] = useState<ExecutionJob[]>([]);
  const [tunnelJobs, setTunnelJobs] = useState<TunnelExecutionJob[]>([]);
  const [tunnelSummaries, setTunnelSummaries] = useState<TunnelSummary[]>([]);
  const [tunnelSamples, setTunnelSamples] = useState<TunnelSampleRow[]>([]);
  const [showTunnelResourceTrends, setShowTunnelResourceTrends] = useState(true);
  const [monitoringSnapshot, setMonitoringSnapshot] = useState<MonitoringSnapshot | null>(null);
	const monitoringSnapshotRef = useRef<MonitoringSnapshot | null>(null);
	const updateMonitoringSnapshot = (snapshot: MonitoringSnapshot | null) => {
		monitoringSnapshotRef.current = snapshot;
		setMonitoringSnapshot(snapshot);
	};
  const [monitoringRuns, setMonitoringRuns] = useState<MonitoringRunEntry[]>([]);
  const [monitoringRunsLoading, setMonitoringRunsLoading] = useState(false);
  const [monitoringRunsError, setMonitoringRunsError] = useState("");
  const [monitoringRunId, setMonitoringRunId] = useState("");
  const [monitoringAgentBaseUrl, setMonitoringAgentBaseUrl] = useState("");
  const [categrafDeployments, setCategrafDeployments] = useState<CategrafDeployment[]>([]);
  const monitoringHistorySummary = (snapshot = monitoringSnapshot) => snapshot ? ({
    monitorRunId: snapshot.monitor_run_id,
    source: snapshot.source,
    state: snapshot.state,
    coverage: snapshot.coverage,
    lastSampleAt: snapshot.last_sample_at,
    gaps: (snapshot.gaps || []).slice(-20).map(({ node_id, metric, reason }) => ({ node_id, metric, reason })),
    alerts: (snapshot.alerts || []).slice(-20).map(({ node_id, metric, threshold, value }) => ({ node_id, metric, threshold, value }))
  }) : undefined;
  const monitoringHistorySnapshot = (snapshot = monitoringSnapshot) => snapshot ? ({
    ...snapshot,
    series: (snapshot.series || []).map((series) => ({ ...series, points: (series.points || []).slice(-720) })),
    gaps: (snapshot.gaps || []).slice(-100),
    alerts: (snapshot.alerts || []).slice(-100)
  }) : undefined;
  const monitoringForDomain = (domain: "control" | "business" | "wireguard" | "tunnel" | "composite") => {
		const historyRecord = history.find((record) => record.id === activeHistoryId);
		const historyDomain = historyRecord?.domain;
		if (historyDomain && historyDomain !== domain) return null;
		if (!historyDomain && runDomain !== domain) return null;
		if (historyRecord?.monitoringSnapshot) return historyRecord.monitoringSnapshot;
		const resultHistoryId = historyRecord?.id || activeHistoryId;
		const liveMonitoringBelongsToResult = Boolean(resultHistoryId && (
			monitoringRuntimeRef.current.historyId === resultHistoryId
			|| monitoringSnapshot?.test_run_id === resultHistoryId
		));
		return liveMonitoringBelongsToResult ? monitoringSnapshot : null;
  };
  /**
   * Export reports combine every domain's data (control/business/tunnel/wireguard)
   * into one document, so there's no single domain to gate on like the live
   * ResourceCorrelationPanel does via monitoringForDomain(). Instead this only
   * checks that the monitoring snapshot actually belongs to the result being
   * exported (matching history record, or a live run tied to the same historyId),
   * so a stale monitoring run from an unrelated test doesn't leak into the report.
   */
  const resolveReportMonitoringSnapshot = (): MonitoringSnapshot | null => {
		const historyRecord = history.find((record) => record.id === activeHistoryId);
		if (historyRecord) return historyRecord.monitoringSnapshot || null;
		const resultHistoryId = activeHistoryId;
		const liveMonitoringBelongsToResult = !resultHistoryId || Boolean(
			monitoringRuntimeRef.current.historyId === resultHistoryId
			|| monitoringSnapshot?.test_run_id === resultHistoryId
		);
		return liveMonitoringBelongsToResult ? monitoringSnapshot : null;
  };
  const monitoringServiceNodes = useMemo(() => normalizedMonitoringNodes(model.monitoring), [model.monitoring]);
  const selectedMonitoringNodeIds = useMemo(() => (
    (model.monitoring.selectedNodeIds || []).filter((id) => monitoringServiceNodes.some((node) => node.node_id === id))
  ), [model.monitoring.selectedNodeIds, monitoringServiceNodes]);
  const monitoringServiceOptions = useMemo(() => monitoringServiceNodes.map((node) => {
    const agent = node.categraf_agent_id ? agents.find((item) => item.id === node.categraf_agent_id) : undefined;
    const source = monitoringNodeSource(node, model.monitoring.source);
    const collector = source === "categraf"
      ? (agent ? agentDisplayName(agent) : node.categraf_agent_id || "未选择采集端")
      : (node.label_value || node.selector || node.prometheus_url || model.monitoring.prometheusUrl || "由协调 Agent 查询");
    return {
      value: node.node_id,
      label: `${monitoringNodeDisplayName(node, agents)}（${source === "categraf" ? "Categraf 部署" : "Prometheus 查询"} / ${collector}）`
    };
  }), [agents, model.monitoring.prometheusUrl, model.monitoring.source, monitoringServiceNodes]);
  const [monitoringLoading, setMonitoringLoading] = useState(false);
  const [monitoringVerification, setMonitoringVerification] = useState<{ status: "idle" | "checking" | "success" | "failed"; detail: string; checkedAt?: string }>({ status: "idle", detail: "尚未验证" });
  const monitoringAutoManagedRef = useRef(false);
  const monitoringSawWorkloadRef = useRef(false);
  const monitoringWorkloadActiveRef = useRef(false);
  const monitoringStartTimerRef = useRef<number | null>(null);
  const monitoringStartDelayResolveRef = useRef<(() => void) | null>(null);
  const monitoringStartPromiseRef = useRef<Promise<unknown> | null>(null);
  const monitoringEnsureChainRef = useRef<Promise<boolean> | null>(null);
  const monitoringReadinessByHistoryRef = useRef<Map<string, boolean>>(new Map());
  const monitoringPollInFlightRef = useRef(false);
  const monitoringRuntimeRef = useRef<MonitoringRuntime>({ runId: "", agentBaseUrl: "", historyId: "", nodeIds: [], deployments: [], runs: [] });
  // Deployments whose terminal state was already reported. A collector that is
  // gone must warn on the transition, not on every poll that follows it.
  const categrafTroubleNotifiedRef = useRef<Set<string>>(new Set());
  // Deployments the GUI is deliberately stopping (verify / finalize teardown).
  // Their terminal state is expected, so the trouble notifier must skip them.
  const categrafIntentionalStopRef = useRef<Set<string>>(new Set());
  const markCategrafIntentionalStop = (ids: Array<string | undefined>) => {
    ids.forEach((id) => {
      if (id) categrafIntentionalStopRef.current.add(id);
    });
  };
  const categrafDeploymentLabel = (deployment: CategrafDeployment) => {
    const agent = agents.find((item) => item.id === deployment.target_agent_id);
    if (agent) return agentDisplayName(agent);
    const node = monitoringServiceNodes.find((item) => item.node_id === deployment.node_id);
    if (node) return monitoringNodeDisplayName(node, agents);
    return deployment.node_id || deployment.target_agent_id || deployment.id || "";
  };
  const clearMonitoringRuntime = () => {
    setMonitoringRunId("");
    setMonitoringAgentBaseUrl("");
    monitoringRuntimeRef.current = { runId: "", agentBaseUrl: "", historyId: "", nodeIds: [], deployments: [], runs: [] };
    monitoringSawWorkloadRef.current = false;
    categrafTroubleNotifiedRef.current.clear();
    categrafIntentionalStopRef.current.clear();
  };
  const currentMonitoringRuns = (): MonitoringRuntimeRun[] => {
    const runtime = monitoringRuntimeRef.current;
    if (runtime.runs.length) return runtime.runs;
    // Keep state written by older callers/tests working: a singular run id plus
    // Agent URL is migrated into the multi-run shape on first use.
    if (monitoringRunId && monitoringAgentBaseUrl) {
      const fallback: MonitoringRuntimeRun = {
        runId: monitoringRunId,
        agentBaseUrl: monitoringAgentBaseUrl,
        nodeIds: runtime.nodeIds,
        snapshot: monitoringSnapshotRef.current || undefined
      };
      runtime.runs = [fallback];
      runtime.runId = monitoringRunId;
      runtime.agentBaseUrl = monitoringAgentBaseUrl;
      return runtime.runs;
    }
    return [];
  };
  const notifyCategrafDeploymentTrouble = (deployments: CategrafDeployment[]) => {
    const fresh = deployments.filter((item) => item.id && !categrafTroubleNotifiedRef.current.has(item.id) && !categrafIntentionalStopRef.current.has(item.id));
    if (!fresh.length) return;
    fresh.forEach((item) => categrafTroubleNotifiedRef.current.add(item.id));
    message.warning(`Categraf 采集进程异常: ${formatCategrafDeploymentFailures(fresh, categrafDeploymentLabel)}`);
  };
  const tunnelRunTokenRef = useRef(0);
  const tunnelTerminalHandledTokenRef = useRef(0);
  const tunnelCompletionBehaviorRef = useRef<"result" | "stay">("result");
  const [tunnelRunning, setTunnelRunning] = useState(false);
  const [tunnelPhase, setTunnelPhase] = useState<RunPhase>("idle");
  // 各专项日志写入历史：以 ref 为唯一真源同步计算 next（功能性 setState 在调用
  // 点拿不到合并结果），变更即落盘；恢复历史后隧道/业务/客户端池日志不再空白。
  const persistHistoryLog = (patch: Partial<RunHistoryRecord>) => {
    const id = activeHistoryIdRef.current;
    if (!id) return;
    const record = listRunHistory().find((item) => item.id === id);
    if (!record) return;
    const updated = { ...record, ...patch, updatedAt: new Date().toISOString() };
    saveRunHistory(updated);
    upsertManagerHistory(managerBase, updated).catch(() => undefined);
    setHistory((prev) => prev.map((item) => (item.id === id ? updated : item)));
  };
  type LogAction = string[] | ((prev: string[]) => string[]);
  const tunnelLogRef = useRef<string[]>([]);
  const [tunnelLog, setTunnelLogState] = useState<string[]>([]);
  const setTunnelLog = (value: LogAction) => {
    const next = typeof value === "function" ? value(tunnelLogRef.current) : value;
    tunnelLogRef.current = next;
    setTunnelLogState(next);
    persistHistoryLog({ tunnelLog: next });
  };
  const [businessJobs, setBusinessJobs] = useState<BusinessExecutionJob[]>([]);
  const [businessSummaryRaw, setBusinessSummaryRaw] = useState<any>(null);
  const [businessTrendPoints, setBusinessTrendPoints] = useState<BusinessTrendPoint[]>([]);
  const [businessRunning, setBusinessRunning] = useState(false);
  const [businessPhase, setBusinessPhase] = useState<RunPhase>("idle");
  const businessLogRef = useRef<string[]>([]);
  const [businessLog, setBusinessLogState] = useState<string[]>([]);
  const setBusinessLog = (value: LogAction) => {
    const next = typeof value === "function" ? value(businessLogRef.current) : value;
    businessLogRef.current = next;
    setBusinessLogState(next);
    persistHistoryLog({ businessLog: next });
  };
  const [businessJobId, setBusinessJobId] = useState("");
  const [wireGuardClientsJobs, setWireGuardClientsJobs] = useState<WireGuardClientsExecutionJob[]>([]);
  const [wireGuardClientEvidenceRows, setWireGuardClientEvidenceRows] = useState<WireGuardClientHealthRow[]>([]);
  const [wireGuardClientsRunning, setWireGuardClientsRunning] = useState(false);
  const [wireGuardClientsPhase, setWireGuardClientsPhase] = useState<RunPhase>("idle");
  const wireGuardClientsLogRef = useRef<string[]>([]);
  const [wireGuardClientsLog, setWireGuardClientsLogState] = useState<string[]>([]);
  const setWireGuardClientsLog = (value: LogAction) => {
    const next = typeof value === "function" ? value(wireGuardClientsLogRef.current) : value;
    wireGuardClientsLogRef.current = next;
    setWireGuardClientsLogState(next);
    persistHistoryLog({ wireGuardClientsLog: next });
  };
	const [wireGuardObserveJobs, setWireGuardObserveJobs] = useState<WireGuardObserveExecutionJob[]>([]);
	const [wireGuardObserveRunning, setWireGuardObserveRunning] = useState(false);
  const [compositeRunning, setCompositeRunning] = useState(false);
  const [compositePhase, setCompositePhase] = useState<RunPhase>("idle");
  const [compositeLog, setCompositeLog] = useState<string[]>([]);
  const [editingBusinessInterface, setEditingBusinessInterface] = useState<BusinessInterface | null>(null);
  const [businessInterfaceModalOpen, setBusinessInterfaceModalOpen] = useState(false);
  const [businessDebugTarget, setBusinessDebugTarget] = useState<BusinessInterface | null>(null);
  const [businessDebugContextIds, setBusinessDebugContextIds] = useState<string[]>([]);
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
  const [historyDomainFilter, setHistoryDomainFilter] = useState("all");
  const [historyRangeFilter, setHistoryRangeFilter] = useState("all");
  const [historyCompareIds, setHistoryCompareIds] = useState<string[]>([]);
  const [historyBaselineId, setHistoryBaselineId] = useState(() => localStorage.getItem(HISTORY_BASELINE_KEY) || "");
  const [activeHistoryId, setActiveHistoryId] = useState("");
  const [trendPoints, setTrendPoints] = useState<TrendPoint[]>([]);
  const [resultSubView, setResultSubView] = useState<ResultSubView>("scenario");
  const [reportScope, setReportScope] = useState<ReportScope>("specialty");
  const [reportDomainSelection, setReportDomainSelection] = useState<SpecialtyReportDomain>("control");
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
  const [agentsRefreshing, setAgentsRefreshing] = useState(false);
  const summaryInputRef = useRef<HTMLInputElement>(null);
  const jmxInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const businessContextInputRef = useRef<HTMLInputElement>(null);
  const seedPollTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const tunnelPollTimerRef = useRef<number | null>(null);
  const businessPollTimerRef = useRef<number | null>(null);
  const wireGuardClientsPollTimerRef = useRef<number | null>(null);
  const wireGuardObservePollTimerRef = useRef<number | null>(null);
  const agentTimerRef = useRef<number | null>(null);
  // 最近一次 Agent 对账清除的签名，用于提示去重（见 fetchAgents）。
  const agentReconcileToastSignatureRef = useRef("");
  const agentFetchInFlightRef = useRef(false);
  const agentListLoadedRef = useRef(false);
  const finalPullTimersRef = useRef<number[]>([]);
  const executionJobsRef = useRef<ExecutionJob[]>([]);
  const tunnelJobsRef = useRef<TunnelExecutionJob[]>([]);
  const businessJobsRef = useRef<BusinessExecutionJob[]>([]);
  const businessRunGenerationRef = useRef(0);
	const businessCompletionBehaviorRef = useRef<"result" | "stay">("result");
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
  const completionNoticeRef = useRef<Record<string, string>>({});
  const lastTunnelSummaryKeyRef = useRef("");
  const lastWireGuardClientsLogKeyRef = useRef<Record<string, string>>({});
  const wireGuardObserveAutoStartedRef = useRef(false);
  const autoBusinessStartedRef = useRef(false);
  const wireGuardHoldMonitoringRef = useRef(false);
  const tunnelHoldMonitoringRef = useRef(false);
  const wireGuardPoolHistoryIdRef = useRef("");
  const managerBase = resolveManagerBase(model.run.remoteUrl);
  // 测试环境支持多套配置：model.environment 始终是「当前生效环境」（执行配置实际使用的），
  // model.environments 保存全部环境，model.activeEnvironmentId 指向生效的那条。
  const environmentList = useMemo(() => {
    const list = Array.isArray(model.environments) && model.environments.length ? model.environments : [model.environment];
    const used = new Set<string>();
    return list.map((item, index) => {
      const base = String(item?.id || "").trim() || `env-${index + 1}`;
      let id = base;
      let suffix = 2;
      while (used.has(id)) { id = `${base}-${suffix}`; suffix += 1; }
      used.add(id);
      return { ...item, id };
    });
  }, [model.environments, model.environment]);
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState(() => {
    // 打开程序默认落在当前生效环境，而不是环境列表第一条
    const activeId = String(model.activeEnvironmentId || "").trim();
    const matched = activeId ? environmentList.find((item) => item.id === activeId) : undefined;
    return matched?.id || environmentList[0]?.id || "";
  });
  useEffect(() => {
    // 生效环境变化（例如外部改了持久化配置）时，选中项要跟着生效环境走
    if (environmentList.some((item) => item.id === selectedEnvironmentId)) return;
    const activeId = String(model.activeEnvironmentId || "").trim();
    const matched = activeId ? environmentList.find((item) => item.id === activeId) : undefined;
    setSelectedEnvironmentId(matched?.id || environmentList[0]?.id || "");
  }, [environmentList, model.activeEnvironmentId]);
  const selectedEnvironment = environmentList.find((item) => item.id === selectedEnvironmentId) || environmentList[0] || model.environment;
  const selectedEnvironmentIsActive = selectedEnvironment.id === model.activeEnvironmentId;
  const activeEnvironment = model.environment;
  // 当前生效的测试环境是本项目的唯一事实来源：切换环境后自动同步到 Manager
  // 的测量契约。只同步生效的那一条——environmentList 里还有历史上保存过的
  // 环境，把它们一起同步等于把旧服务器塞回契约。
  useEffect(() => {
    const environments = toContractEnvironments([activeEnvironment]);
    if (!environments.length) return;
    const timer = window.setTimeout(() => {
      void syncContractEnvironments(managerBase, environments);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [activeEnvironment, managerBase]);
  const environmentController = `${activeEnvironment.controllerScheme}://${activeEnvironment.controllerHost}:${activeEnvironment.controllerPort}`;
  const environmentAdminBase = `${activeEnvironment.controllerScheme}://${activeEnvironment.controllerHost}:${activeEnvironment.adminPort || 65443}`;
  const csvInputSummary = (preferredPath = "") => {
    const input = getEffectiveCsvInput(preferredPath);
    const rows = input.content ? Math.max(0, input.content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim()).length - 1) : 0;
    const sourceText = input.source === "seed-data" ? "铺底数据" : input.source === "uploaded" ? "上传CSV" : "执行端路径";
    return `${input.displayName || "未选择"} / ${sourceText}${rows ? ` / ${rows}行用户` : ""}`;
  };

  const patchSeedData = (patch: Partial<AppModel["seedData"]>) => {
    baseFutureDependencies.current.patchModel({ ...model, seedData: { ...model.seedData, ...patch } });
  };
  const patchEnvironment = (patch: Partial<AppModel["environment"]>) => {
    // 只改「正在编辑」的那条环境；点「应用到执行配置」才会同步到 model.environment 和执行配置。
    baseFutureDependencies.current.patchModel({
      ...model,
      environments: environmentList.map((item) => (item.id === selectedEnvironment.id ? { ...item, ...patch } : item))
    });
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
  const addEnvironment = () => {
    const created = {
      ...selectedEnvironment,
      id: `env-${Date.now().toString(36)}`,
      name: `新测试环境 ${environmentList.length + 1}`
    };
    baseFutureDependencies.current.patchModel({ ...model, environments: [...environmentList, created] });
    setSelectedEnvironmentId(created.id);
    message.info(`已新增「${created.name}」，填写地址后点「应用到执行配置」才会生效`);
  };
  const removeEnvironment = (id: string) => {
    if (environmentList.length <= 1) {
      message.warning("至少保留一个测试环境");
      return;
    }
    if (id === model.activeEnvironmentId) {
      message.warning("当前生效环境不能删除，请先把其他环境应用到执行配置");
      return;
    }
    const target = environmentList.find((item) => item.id === id);
    baseFutureDependencies.current.patchModel({ ...model, environments: environmentList.filter((item) => item.id !== id) });
    if (selectedEnvironmentId === id) {
      setSelectedEnvironmentId(environmentList.find((item) => item.id !== id)?.id || "");
    }
    message.success(`已删除测试环境「${target?.name || id}」`);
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
    const host = safeUrlHostname(baseUrl || "http://127.0.0.1:60442").toLowerCase();
    return !host || host === "127.0.0.1" || host === "localhost" || host === "::1";
  };
  const csvPathForAgentTarget = (csvPath: string, targetBaseUrl = "http://127.0.0.1:60442") => {
    if ((csvContent || csvPathPreview?.content || "").trim()) return csvPath;
    if (isLocalAgentTarget(targetBaseUrl) && csvPathPreview?.path && !csvPathPreview.error) {
      return csvPathPreview.path;
    }
    return csvPath;
  };
  const applyEnvironmentToExecution = () => {
    const invalid = validateEnvironmentForApply(selectedEnvironment);
    if (invalid) {
      message.error(`当前环境不可应用：${invalid}`);
      return;
    }
    const next = {
      ...selectedEnvironment,
      variables: {
        ...selectedEnvironment.variables,
        IP: selectedEnvironment.controllerHost,
        ControllerPort: String(selectedEnvironment.controllerPort)
      }
    };
    baseFutureDependencies.current.patchModel({
      ...model,
      environment: next,
      environments: environmentList.map((item) => (item.id === next.id ? next : item)),
      activeEnvironmentId: next.id,
      run: {
        ...model.run,
        host: next.controllerHost,
        port: next.controllerPort,
        csvPath: next.csvPath,
        insecure: next.tlsInsecure,
        remoteEnabled: model.run.remoteEnabled,
        remotePullSec: model.run.remotePullSec
      }
    });
    message.success(`已应用「${next.name}」到执行配置，后续压测与调试都会使用该环境`);
  };

  const applyEnvironmentToSeedData = () => {
    patchSeedData({ adminBaseUrl: environmentAdminBase });
    message.success("已使用当前测试环境管理平台地址：" + environmentAdminBase);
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
      create_tool_apps: seed.createToolApps,
      tool_target_ip: seed.toolTargetIp.trim() || seed.targetIp.trim(),
      tool_target_ip_mock: seed.toolTargetIpMock.trim() || activeEnvironment?.controllerHost?.trim() ||"",
      iperf_app_port: seed.iperfAppPort,
      mock_app_port: seed.mockAppPort,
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
    if (seed.createToolApps && !seed.toolTargetIp.trim() && !seed.targetIp.trim()) throw new Error("工具应用目标IP不能为空，请填写或沿用应用目标起始IP");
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
        message.error(status.error
          ? `铺底任务执行失败（${baseUrl}）：${status.error}。请展开下方日志查看失败步骤，修正后重试。`
          : `铺底数据创建失败（${baseUrl}）：未返回具体错误。请展开下方日志和 summary 查看失败步骤。`);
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
    return ensured.base_url || "http://127.0.0.1:60442";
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
    baseFutureDependencies.current.patchModel({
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
    setSeedError("");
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
            const detail = explainAgentProxyError(error);
            setSeedError(detail);
            setSeedLog((prev) => [...prev, `轮询铺底任务失败: ${detail}`].slice(-240));
            message.error(detail);
          });
        }, 1000);
      }
    } catch (error) {
      stopSeedPolling();
      setSeedRunning(false);
      setSeedPhase("failed");
      const detail = explainAgentProxyError(error);
      setSeedError(detail);
      setSeedLog((prev) => [...prev, `启动铺底任务失败: ${detail}`].slice(-240));
      message.error(detail);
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
      void (async () => {
        // Manager and Agent refuse to start without a usable license, so do not
        // even try: LicenseGate reads the file itself and explains what is wrong.
        const evaluation = await probeLicense();
        if (evaluation && isLicenseBlocking(evaluation.state)) return;
        const attemptedAt = Date.now();
        try {
          await ensureDesktopLocalServices();
        } catch (error) {
          // Some refusals (forged signature, backwards clock) look perfectly
          // valid when dates are read from the payload alone; the Manager's own
          // fatal line is the only place that says so. Only lines from this
          // attempt count, so an older refusal cannot blame the license for an
          // unrelated startup failure.
          const failure = await readLicenseStartupFailure(attemptedAt - 15000);
          if (failure) {
            const gated = await probeLicense(failure);
            if (gated && isLicenseBlocking(gated.state)) return;
          }
          message.warning((error as Error).message);
        }
      })();
    }, 500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (view === "agents" || view === "monitoring" || view === "acceptance" || (view === "run" && (runDomain === "env" || model.run.remoteEnabled)) || (view === "seed" && model.seedData.executionMode === "agent")) {
      fetchAgents();
      if (!agentTimerRef.current) {
        agentTimerRef.current = window.setInterval(() => { fetchAgents({ silent: true }); }, 5000);
      }
    } else {
      if (agentTimerRef.current) {
        window.clearInterval(agentTimerRef.current);
        agentTimerRef.current = null;
      }
    }
  }, [view, runDomain, model.run.remoteEnabled, model.run.remoteUrl, model.seedData.executionMode]);

  const fetchAgents = async (options?: { silent?: boolean }) => {
    if (agentFetchInFlightRef.current) return;
    agentFetchInFlightRef.current = true;
    const silent = options?.silent === true;
    if (!silent) {
      setAgentsRefreshing(true);
    }
    try {
      if (!agentListLoadedRef.current) {
        const listed = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
        setAgents(listed);
        agentListLoadedRef.current = true;
      }
      await refreshAgents(managerBase);
      const latest = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
      setAgents(latest);
      // Agent 重装后 id 会变，配置里残留的旧 id 会让下拉框直接显示 agt-xxxx 原文，
      // 这里对账清掉失效引用，让选择回到占位提示、可重新挑选。
      // 必须基于最新 model（modelRef）做：失效 id 清掉后本就是幂等的，若用闭包旧
      // 快照会每轮都判定“有变化”而反复弹提示，并覆盖用户期间的修改。
      const base = modelRef.current;
      const reconciled = reconcileAgentSelection(base, latest);
      if (reconciled !== base) {
        modelRef.current = reconciled;
        baseFutureDependencies.current.patchModel(reconciled);
        // 同一批失效 id 被反复写回时（如旧页面/旧配置回灌），按清除签名去重，避免提示反复弹出。
        const cleared = describeClearedAgentSelections(base, reconciled);
        const signature = cleared.join("|");
        if (signature && signature !== agentReconcileToastSignatureRef.current) {
          agentReconcileToastSignatureRef.current = signature;
          message.info(
            `检测到部分 Agent 已重新安装（ID 变化），已清除失效的节点选择（${cleared.join("、")}），请重新选择需要使用的节点`
          );
        }
      }
    } catch {
      // ignore
    } finally {
      if (!silent) {
        setAgentsRefreshing(false);
      }
      agentFetchInFlightRef.current = false;
    }
  };

  const proxyAgent = async (baseUrl: string, path: string, method = "GET", body?: any, timeoutMs?: number, requestId?: string) => {
    return proxyAgentRequest(managerBase, baseUrl, path, method, body, timeoutMs, requestId);
  };

  const monitoringCoordinator = (preferredAgentIds: string[] = [], preferTargets = false) => {
    const configured = agents.find((agent) => agent.id === model.monitoring.coordinatorAgentId);
    const usable = (agent?: Agent) => Boolean(agent && agent.status === "online" && agentVersionAtLeast(agent.version || "", EXPECTED_AGENT_VERSION));
    const preferred = preferredAgentIds.map((id) => agents.find((agent) => agent.id === id)).find(usable);
    if (preferTargets && preferred) return preferred;
    if (usable(configured)) return configured!;
    if (preferred) return preferred;
    const selected = baseFutureDependencies.current.selectedAgents.find(usable);
    if (selected) return selected;
    return agents.find(usable) || null;
  };

  const refreshMonitoringRuns = async () => {
    const candidates = agents.filter((agent) => agent.status === "online" && agent.base_url);
    if (!candidates.length) {
      setMonitoringRuns([]);
      setMonitoringRunsError("没有可查询的在线 Agent；请先刷新终端状态。");
      return;
    }
    setMonitoringRunsLoading(true);
    try {
      const responses = await Promise.allSettled(candidates.map(async (agent) => {
        const result = await proxyAgent(agent.base_url, "/api/monitor/runs", "GET", undefined, 10_000) as { runs?: MonitoringSnapshot[] };
        return (Array.isArray(result?.runs) ? result.runs : []).map((run) => ({
          ...run,
          coordinator_agent_id: agent.id,
          coordinator_agent_name: agentDisplayName(agent),
          coordinator_base_url: agent.base_url
        }));
      }));
      const flattened = responses.flatMap((response) => response.status === "fulfilled" ? response.value : []).sort((a, b) => Date.parse(b.started_at || "") - Date.parse(a.started_at || ""));
      setMonitoringRuns(flattened);
      const failedCount = responses.filter((response) => response.status === "rejected").length;
      setMonitoringRunsError(failedCount ? `${failedCount} 个 Agent 的监控任务列表无法查询，可能需要更新 Agent。` : "");
    } catch (error) {
      setMonitoringRunsError(`监控任务列表刷新失败：${(error as Error).message}`);
    } finally {
      setMonitoringRunsLoading(false);
    }
  };

  // 监控启动失败时把具体原因留给验证结果卡片：toast 会消失，
  // 但排障需要可回看的证据（否则页面只剩「监控启动失败」的泛化文案）。
  const monitoringStartFailureRef = useRef("");
  const failMonitoringStart = (reason: string): false => {
    monitoringStartFailureRef.current = reason;
    message.error(reason);
    return false;
  };

  const startMonitoringRun = async (nodeIds?: string[], historyId = activeHistoryIdRef.current) => {
    if (!model.monitoring.enabled) {
      message.warning("请先在资源监控配置中启用监控");
      return false;
    }
    const configuredNodes = normalizedMonitoringNodes(model.monitoring);
    const boundCategraf = resolveCategrafNodeBindings(configuredNodes, model.monitoring.source, agents);
    const requestedNodeIds = nodeIds ?? boundCategraf.nodes.map((node) => node.node_id);
    const requestedNodeIdSet = new Set(requestedNodeIds);
    const monitoringNodes = boundCategraf.nodes.filter((node) => requestedNodeIdSet.has(node.node_id));
    if (!monitoringNodes.length) {
      return failMonitoringStart("请至少配置一个被测服务节点");
    }
    const prometheusNodes = monitoringNodes.filter((node) => node.source === "prometheus");
    const categrafNodes = monitoringNodes.filter((node) => node.source === "categraf");
    const coordinator = monitoringCoordinator(
      categrafNodes.map((node) => node.categraf_agent_id?.trim()).filter(Boolean) as string[],
      categrafNodes.length === 1 && prometheusNodes.length === 0
    );
    if (!coordinator) {
      return failMonitoringStart("没有可用的监控执行 Agent，请在终端管理中确保至少一个 Agent 在线并升级到 " + EXPECTED_AGENT_VERSION);
    }
    if (coordinator.status !== "online") {
      return failMonitoringStart("监控协调 Agent " + agentDisplayName(coordinator) + " 当前不在线，请刷新终端状态并确认 Agent 服务已启动");
    }
    if (!agentVersionAtLeast(coordinator.version || "", EXPECTED_AGENT_VERSION)) {
      return failMonitoringStart("资源监控协调 Agent 必须更新到 " + EXPECTED_AGENT_VERSION + "；当前 " + agentDisplayName(coordinator) + " 为 " + (coordinator.version || "未知") + "。旧版仍使用范围查询，可能产生错误曲线和采集缺口。");
    }
    const coordinatorAgentIdChanged = (model.monitoring.coordinatorAgentId || "") !== coordinator.id;
    if (boundCategraf.changed || coordinatorAgentIdChanged) {
      const nextMonitoringNodes = boundCategraf.changed
        ? (model.monitoring.nodes || []).map((node) => {
            const normalizedId = String(node.node_id || "").trim();
            const bound = boundCategraf.nodes.find((item) => item.node_id === normalizedId);
            return bound && bound.categraf_agent_id !== node.categraf_agent_id
              ? { ...node, categraf_agent_id: bound.categraf_agent_id, display_name: bound.display_name }
              : node;
          })
        : model.monitoring.nodes;
      baseFutureDependencies.current.patchModel({
        ...model,
        monitoring: {
          ...model.monitoring,
          nodes: nextMonitoringNodes,
          coordinatorAgentId: coordinator.id
        }
      });
    }
    const runSource = monitoringRunSource(monitoringNodes, model.monitoring.source);
    const nodesWithoutPrometheusUrl = prometheusNodes.filter((node) => !node.prometheus_url?.trim());
    if (prometheusNodes.length && !model.monitoring.prometheusUrl.trim() && nodesWithoutPrometheusUrl.length) {
      return failMonitoringStart("请为 Prometheus 服务节点填写地址：" + nodesWithoutPrometheusUrl.map((node) => node.display_name || node.node_id).join("、"));
    }

    const categrafNodeIds: Record<string, string> = {};
    for (const node of categrafNodes) {
      const targetAgentID = node.categraf_agent_id?.trim();
      if (!targetAgentID) {
        return failMonitoringStart("请为 Categraf 服务节点 " + (node.display_name || node.node_id) + " 选择采集端");
      }
      const targetAgent = agents.find((agent) => agent.id === targetAgentID);
      if (!targetAgent) {
        return failMonitoringStart("Categraf 采集端 " + targetAgentID + " 已不在 Agent 列表中，请刷新终端状态后重新选择");
      }
      const targetIsReverse = targetAgent.transport === "reverse" || String(targetAgent.base_url || "").toLowerCase().startsWith("reverse://");
      if (targetIsReverse && targetAgent.status !== "online") {
        return failMonitoringStart("Categraf 采集端 " + agentDisplayName(targetAgent) + " 的反向连接未建立，请确认节点 Agent 在线后重试");
      }
      if (!agentVersionAtLeast(targetAgent.version || "", EXPECTED_AGENT_VERSION)) {
        return failMonitoringStart("Categraf 采集端必须更新到 " + EXPECTED_AGENT_VERSION + "；当前 " + agentDisplayName(targetAgent) + " 为 " + (targetAgent.version || "未知") + "。");
      }
      if (categrafNodeIds[targetAgentID]) {
        return failMonitoringStart("采集端 " + targetAgentID + " 已关联多个服务节点；每个 Categraf 采集端一次只能对应一个服务节点");
      }
      categrafNodeIds[targetAgentID] = node.node_id;
    }
    const categrafReceivers: Record<string, string> = {};
    for (const node of categrafNodes) {
      const targetAgentID = node.categraf_agent_id?.trim() || "";
      const targetAgent = agents.find((agent) => agent.id === targetAgentID);
      if (!targetAgent) {
        return failMonitoringStart("Categraf 采集端 " + targetAgentID + " 已不在 Agent 列表中，请刷新终端状态后重新选择");
      }
      const receiverURL = resolvedCategrafReceiverUrl(targetAgent, "", [targetAgentID]);
      if (!receiverURL) {
        return failMonitoringStart("系统无法确认 Categraf 采集端 " + agentDisplayName(targetAgent) + " 的实际监听端口；请刷新终端状态，确认 Agent 已上报监听端口。系统不会默认使用 60442。");
      }
      categrafReceivers[targetAgentID] = receiverURL;
    }

    // 每个 Categraf 采集端各自创建一个本地监控运行：采集端 remote-write
    // 到本机 Agent 的 127.0.0.1:<agent_port>，不再跨主机回传。Prometheus
    // 节点仍由协调 Agent 查询，因此可能和该 Agent 的 Categraf 节点合并到同
    // 一个运行里。所有运行共享同一个 monitor_run_id，便于统一停止和归档。
    const groups: Array<{ agent: Agent; nodes: MonitoringNodeConfig[] }> = [];
    const addGroupNodes = (agent: Agent, nodes: MonitoringNodeConfig[]) => {
      if (!nodes.length) return;
      const existing = groups.find((item) => item.agent.id === agent.id);
      if (existing) existing.nodes.push(...nodes);
      else groups.push({ agent, nodes: [...nodes] });
    };
    if (prometheusNodes.length) addGroupNodes(coordinator, prometheusNodes);
    for (const node of categrafNodes) {
      const targetAgent = agents.find((agent) => agent.id === node.categraf_agent_id?.trim());
      if (targetAgent) addGroupNodes(targetAgent, [node]);
    }
    if (!groups.length) {
      return failMonitoringStart("没有可用的监控执行 Agent，请检查节点与采集端绑定");
    }
    const coordinatorGroupIndex = groups.findIndex((group) => group.agent.id === coordinator.id);
    if (coordinatorGroupIndex > 0) groups.unshift(groups.splice(coordinatorGroupIndex, 1)[0]);

    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    const runID = "monitor-" + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + "-" + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + "-" + Math.random().toString(16).slice(2, 10);

    setMonitoringLoading(true);
    let deployments: CategrafDeployment[] = [];
    const startedRuns: MonitoringRuntimeRun[] = [];
    try {
      updateMonitoringSnapshot(null);
      for (const group of groups) {
        const result: any = await proxyAgent(group.agent.base_url, "/api/monitor/runs/start", "POST", {
          monitor_run_id: runID,
          test_run_id: historyId || ("test-" + Date.now()),
          source: monitoringRunSource(group.nodes, model.monitoring.source),
          interval_sec: model.monitoring.intervalSec,
          baseline_sec: model.monitoring.baselineSec,
          tail_sec: model.monitoring.tailSec,
          prometheus: { url: model.monitoring.prometheusUrl, bearer_token: model.monitoring.prometheusBearerToken, insecure_tls: model.monitoring.prometheusInsecureTLS },
          nodes: group.nodes.map((node) => ({ ...node, display_name: monitoringNodeDisplayName(node, agents) }))
        });
        const snapshot = (result.snapshot || result) as MonitoringSnapshot;
        if (!snapshot?.monitor_run_id) throw new Error("Agent " + agentDisplayName(group.agent) + " 未返回监控运行 ID");
        startedRuns.push({
          runId: snapshot.monitor_run_id,
          agentBaseUrl: group.agent.base_url,
          agentId: group.agent.id,
          nodeIds: group.nodes.map((node) => node.node_id),
          snapshot
        });
      }
      const combined = combineMonitoringSnapshots(startedRuns.map((run) => run.snapshot), runID);
      if (!combined) throw new Error("监控运行未返回有效快照");
      updateMonitoringSnapshot(combined);
      setMonitoringRunId(runID);
      setMonitoringAgentBaseUrl(groups[0].agent.base_url);
      monitoringRuntimeRef.current = {
        runId: runID,
        agentBaseUrl: groups[0].agent.base_url,
        historyId,
        nodeIds: monitoringNodes.map((node) => node.node_id),
        deployments: [],
        runs: startedRuns
      };

      if (categrafNodes.length) {
        for (const node of categrafNodes) {
          const targetAgentID = node.categraf_agent_id?.trim() || "";
          const targetAgent = agents.find((agent) => agent.id === targetAgentID);
          if (!targetAgent) throw new Error("Categraf 采集端 " + targetAgentID + " 已不在 Agent 列表中");
          const receiverURL = categrafReceivers[targetAgentID];
          if (!receiverURL) throw new Error("Categraf 采集端 " + agentDisplayName(targetAgent) + " 缺少本机回传地址");
          const deployed = await deployOfficialCategraf(managerBase, {
            coordinator_agent_id: targetAgentID,
            monitor_run_id: runID,
            receiver_url: receiverURL,
            target_agent_ids: [targetAgentID],
            node_ids: { [targetAgentID]: node.node_id },
            install_dir: model.monitoring.categrafInstallDir.trim(),
            cleanup_on_stop: model.monitoring.categrafCleanupOnStop
          });
          deployments = deployments.concat(deployed.deployments || []);
          setCategrafDeployments([...deployments]);
          monitoringRuntimeRef.current.deployments = [...deployments];
        }
        const failed = deployments.filter((item) => item.status === "failed");
        if (failed.length) throw new Error("Categraf 部署失败: " + failed.map((item) => item.target_agent_id + ": " + (item.error || item.status)).join("；"));
      }
      message.success("资源监控已启动");
      return { snapshot: (monitoringSnapshotRef.current || combined) as MonitoringSnapshot, deployments };
    } catch (error) {
      const detail = (error as Error).message;
      const startedDeploymentIds = deployments.map((item) => item.id).filter(Boolean);
      if (startedDeploymentIds.length) {
        markCategrafIntentionalStop(startedDeploymentIds);
        await stopOfficialCategraf(managerBase, startedDeploymentIds, model.monitoring.categrafCleanupOnStop).catch(() => undefined);
      }
      let monitoringStopError: unknown;
      for (const run of startedRuns) {
        try {
          await stopMonitoringAtAgent(run.agentBaseUrl, run.runId);
        } catch (cleanupError) {
          monitoringStopError = cleanupError;
        }
      }
      updateMonitoringSnapshot({
        monitor_run_id: "",
        state: "failed",
        source: runSource,
        interval_sec: model.monitoring.intervalSec,
        started_at: new Date().toISOString(),
        coverage: { expected: monitoringNodes.length, reporting: 0 },
        nodes: publicMonitoringNodes(monitoringNodes),
        series: [],
        gaps: [],
        alerts: [],
        error: detail
      });
      if (startedRuns.length && !monitoringStopError) clearMonitoringRuntime();
      return failMonitoringStart("资源监控启动失败: " + detail);
    } finally {
      setMonitoringLoading(false);
    }
  };

  const ensureMonitoringForWorkload = async (historyId = activeHistoryIdRef.current, requestedNodeIds = selectedMonitoringNodeIds) => {
    if (historyId && monitoringReadinessByHistoryRef.current.get(historyId) === true) return true;
    if (monitoringEnsureChainRef.current) return monitoringEnsureChainRef.current;

    const ensure = async (): Promise<boolean> => {
      if (!model.monitoring.enabled) return true;
      if (monitoringRuntimeRef.current.runId) {
        if (historyId && monitoringRuntimeRef.current.historyId && monitoringRuntimeRef.current.historyId !== historyId) {
          try {
            await finalizeMonitoringForWorkload();
          } catch {
            // fall through to re-check below
          }
          if (monitoringRuntimeRef.current.runId) {
            message.error("上一专项的资源监控仍在运行或归档中，请等待完成后再启动新专项");
            return false;
          }
        } else {
          return true;
        }
      }

      const workloadNodeIds = [...requestedNodeIds];
      if (!workloadNodeIds.length) {
        if (model.monitoring.continueOnFailure) {
          message.warning("资源监控已启用但未选择监控节点：本次压测不会启动资源监控。");
          return true;
        }
        message.error("资源监控已启用但未选择监控节点：请勾选至少一个被测服务节点，或勾选「监控失败仍继续压测」后再启动。");
        return false;
      }

      const startDelaySec = Math.max(0, Number(model.monitoring.startDelaySec) || 0);
      monitoringWorkloadActiveRef.current = true;
      monitoringAutoManagedRef.current = true;
      monitoringSawWorkloadRef.current = false;

      if (startDelaySec > 0) {
        if (monitoringStartTimerRef.current !== null) window.clearTimeout(monitoringStartTimerRef.current);
        await new Promise<void>((resolve) => {
          monitoringStartDelayResolveRef.current = resolve;
          monitoringStartTimerRef.current = window.setTimeout(() => {
            monitoringStartTimerRef.current = null;
            monitoringStartDelayResolveRef.current = null;
            resolve();
          }, startDelaySec * 1000);
        });
        if (!monitoringWorkloadActiveRef.current) return false;
      }

      const startPromise = startMonitoringRun(workloadNodeIds, historyId);
      monitoringStartPromiseRef.current = startPromise;
      try {
        const started = await startPromise;
        if (started) return true;
        monitoringWorkloadActiveRef.current = false;
        monitoringAutoManagedRef.current = false;
        return Boolean(model.monitoring.continueOnFailure);
      } finally {
        if (monitoringStartPromiseRef.current === startPromise) monitoringStartPromiseRef.current = null;
      }
    };

    const pending = ensure().finally(() => {
      monitoringEnsureChainRef.current = null;
    });
    monitoringEnsureChainRef.current = pending;
    return pending;
  };

  const waitForMonitoringMetricReadiness = async (
    historyId = activeHistoryIdRef.current,
    requestedNodeIds = selectedMonitoringNodeIds
  ): Promise<boolean> => {
    if (!model.monitoring.enabled || !requestedNodeIds.length) return true;
    if (historyId && monitoringReadinessByHistoryRef.current.get(historyId) === true) return true;
    const intervalSec = Math.max(2, Number(model.monitoring.intervalSec) || 10);
    const deadline = Date.now() + Math.max(15_000, intervalSec * 4_000);
    const pollMs = Math.min(3_000, Math.max(500, intervalSec * 500));
    let lastMissing: string[] = [];
    let lastError = "";

    while (Date.now() < deadline) {
      if (historyId && activeHistoryIdRef.current !== historyId) return false;
      if (monitoringEnsureChainRef.current) await monitoringEnsureChainRef.current;
      const pendingStart = monitoringStartPromiseRef.current;
      if (pendingStart) await pendingStart;
      const runs = currentMonitoringRuns();
      if (!runs.length) {
        if (monitoringStartTimerRef.current === null) {
          lastError = "资源监控未启动";
        }
      } else {
        const latest = monitoringSnapshotRef.current;
        const coverage = monitoringMetricCoverage(latest, requestedNodeIds);
        if (!lastMissing.length || coverage.missing.length < lastMissing.length) lastMissing = coverage.missing;
        if (coverage.ready) {
          if (historyId) monitoringReadinessByHistoryRef.current.set(historyId, true);
          return true;
        }
        try {
          await pollMonitoringRuntimeRuns();
          const merged = monitoringSnapshotRef.current;
          const nextCoverage = monitoringMetricCoverage(merged, requestedNodeIds);
          if (nextCoverage.ready) {
            if (historyId) monitoringReadinessByHistoryRef.current.set(historyId, true);
            return true;
          }
          lastMissing = nextCoverage.missing;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
      await new Promise((resolve) => window.setTimeout(resolve, pollMs));
    }
    if (!lastMissing.length && lastError) throw new Error(lastError);
    return false;
  };

  const pollMonitoringRuntimeRuns = async (): Promise<MonitoringSnapshot | null> => {
    const runs = currentMonitoringRuns();
    if (!runs.length) return null;
    const results = await Promise.allSettled(runs.map(async (run) => {
      const since = run.snapshot?.cursor;
      const path = "/api/monitor/runs/" + encodeURIComponent(run.runId) + "/snapshot" + (since ? "?since=" + encodeURIComponent(since) : "");
      const fetched = await proxyAgent(run.agentBaseUrl, path, "GET", undefined, 120_000) as MonitoringSnapshot;
      run.snapshot = mergeMonitoringSnapshot(run.snapshot || null, fetched);
      return fetched;
    }));
    const errors = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => (result.reason instanceof Error ? result.reason.message : String(result.reason)));
    if (errors.length === runs.length) {
      if (errors.every((detail) => /monitor run not found/i.test(detail))) {
        updateMonitoringSnapshot(null);
        clearMonitoringRuntime();
        monitoringAutoManagedRef.current = false;
        return null;
      }
      throw new Error(errors[0]);
    }
    if (errors.length) {
      message.warning("部分监控运行暂时无法刷新: " + errors.join("；"));
    }
    const combined = combineMonitoringSnapshots(
      runs.map((run) => run.snapshot),
      monitoringRuntimeRef.current.runId || runs[0].runId
    );
    if (combined) updateMonitoringSnapshot(combined);
    return combined;
  };

  const refreshMonitoringRun = async () => {
    if (!monitoringRunId || !monitoringAgentBaseUrl || monitoringPollInFlightRef.current) return;
    if (!currentMonitoringRuns().length) return;
    monitoringPollInFlightRef.current = true;
    setMonitoringLoading(true);
    try {
      // Only deployments that are still expected to report are queried: a
      // terminal one would just hand back the same answer on every poll.
      const pendingDeployments = pendingCategrafDeployments(categrafDeployments);
      if (pendingDeployments.length) {
        const deploymentStatus = await fetchOfficialCategrafStatus(managerBase, pendingDeployments.map((item) => item.id));
        const latestDeployments = mergeCategrafDeployments(categrafDeployments, deploymentStatus.deployments || []);
        const newlyTerminal = newlyTerminalCategrafDeployments(categrafDeployments, latestDeployments);
        setCategrafDeployments(latestDeployments);
        monitoringRuntimeRef.current.deployments = latestDeployments;
        // A collector that died mid-run is reported once and then left alone.
        // It must NOT abort the snapshot fetch below: the nodes that are still
        // reporting (and every Prometheus source) would otherwise stop drawing
        // for the rest of the test.
        notifyCategrafDeploymentTrouble(newlyTerminal);
      }
      // Poll incrementally once we have a cursor from a previous response.
      // Each Agent owns its own cursor; folding them into one combined
      // snapshot keeps every node's history while avoiding full series pulls.
      await pollMonitoringRuntimeRuns();
    } catch (error) {
      const detail = (error as Error).message;
      if (/monitor run not found/i.test(detail)) {
        updateMonitoringSnapshot(null);
        clearMonitoringRuntime();
        monitoringAutoManagedRef.current = false;
        return;
      }
      // Reverse Agents may be busy finishing another command while this poll
      // arrives. Keep the last good snapshot and retry on the next interval.
      if (!/not connected|timed out|timeout|超时|HTTP 502|gateway timeout|connection reset|EOF/i.test(detail)) {
        message.warning("资源监控暂时无法刷新: " + detail);
      }
    } finally {
      monitoringPollInFlightRef.current = false;
      setMonitoringLoading(false);
    }
  };

  const verifyMonitoringConfiguration = async () => {
    if (!model.monitoring.enabled) {
      message.warning("请先启用资源监控");
      return;
    }
    const active = Boolean((monitoringRuntimeRef.current.runs.length > 0 || (monitoringRunId && monitoringAgentBaseUrl)) && !["completed", "partial", "failed"].includes(monitoringSnapshot?.state || ""));
    monitoringStartFailureRef.current = "";
    setMonitoringVerification({ status: "checking", detail: active ? "正在读取当前监控运行的最新样本…" : "正在启动临时监控并等待首个有效样本…" });
    try {
      const started = active ? { snapshot: monitoringSnapshot!, deployments: categrafDeployments } : await startMonitoringRun();
      if (!started) {
        const recordedError = monitoringSnapshotRef.current?.error?.trim();
        const startFailure = monitoringStartFailureRef.current.trim();
        monitoringStartFailureRef.current = "";
        throw new Error(recordedError || startFailure || "监控启动失败；请查看上方提示并检查配置和 Agent 连通性");
      }
      const sampleWaitMs = Math.max(10_000, model.monitoring.intervalSec * 3_000);
      let deadline = Date.now() + sampleWaitMs;
      // A first-time Categraf install pulls the ~55 MiB archive from the
      // Manager on the Agent's own connection, so on a slow link the deploy
      // can legitimately take minutes while the sample window is only tens of
      // seconds. Deployments that are still pending extend the wait up to
      // installDeadline instead of failing the verification prematurely.
      const installDeadline = Date.now() + 16 * 60_000;
      // Seed from whatever is already rendered (active run) so this loop's
      // merges don't discard history the same way refreshMonitoringRun's would
      // -- see mergeMonitoringSnapshot for why series need point-level merging
      // rather than wholesale replacement.
      let latest: MonitoringSnapshot | null = active ? monitoringSnapshotRef.current : null;
      let latestDeployments = started.deployments;
      while (currentMonitoringRuns().length) {
        const pendingDeployments = pendingCategrafDeployments(latestDeployments);
        const wasInstalling = pendingDeployments.some((item) => item.status === "deploying");
        if (Date.now() >= (wasInstalling ? installDeadline : deadline)) break;
        let newlyTerminal: CategrafDeployment[] = [];
        if (pendingDeployments.length) {
          const deploymentStatus = await fetchOfficialCategrafStatus(managerBase, pendingDeployments.map((item) => item.id));
          const nextDeployments = mergeCategrafDeployments(latestDeployments, deploymentStatus.deployments || []);
          newlyTerminal = newlyTerminalCategrafDeployments(latestDeployments, nextDeployments);
          latestDeployments = nextDeployments;
          setCategrafDeployments(latestDeployments);
          monitoringRuntimeRef.current.deployments = latestDeployments;
          // A lost collector only shortens the coverage this loop waits for.
          // Aborting here would hide the nodes that are reporting fine, so the
          // shortfall is reported through coverage below instead.
          if (wasInstalling && !latestDeployments.some((item) => item.status === "deploying")) {
            deadline = Date.now() + sampleWaitMs;
          }
        }
        await pollMonitoringRuntimeRuns();
        latest = monitoringSnapshotRef.current;
        if (!latest) {
          await new Promise((resolve) => window.setTimeout(resolve, 1_000));
          continue;
        }
        if (latest.coverage.expected > 0 && latest.coverage.reporting >= latest.coverage.expected) break;
        if (["completed", "partial", "failed"].includes(latest.state)) break;
        notifyCategrafDeploymentTrouble(newlyTerminal);
        const installingDeployments = latestDeployments.filter((item) => item.status === "deploying");
        const waitUntil = installingDeployments.length ? installDeadline : deadline;
        const remainingSec = Math.max(0, Math.ceil((waitUntil - Date.now()) / 1_000));
        setMonitoringVerification({
          status: "checking",
          detail: installingDeployments.length
            ? `正在安装 Categraf 采集端（${installingDeployments.map((item) => item.node_id || item.target_agent_id || item.id).join("、")}），最多还等待 ${remainingSec} 秒`
            : `等待资源样本回传：${latest.coverage.reporting}/${latest.coverage.expected || model.monitoring.nodes.length} 个节点，最多还等待 ${remainingSec} 秒`
        });
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
      }
      const ended = Boolean(latest && ["completed", "partial", "failed"].includes(latest.state));
      const troubled = troubledCategrafDeployments(latestDeployments).filter((item) =>
        !categrafIntentionalStopRef.current.has(item.id) && (!ended || item.status === "failed" || Boolean(item.error?.trim()))
      );
      if (!latest || latest.coverage.reporting < latest.coverage.expected) {
        const stillPending = latestDeployments.filter((item) => item.status === "deploying");
        if (stillPending.length) {
          throw new Error(`Categraf 采集端安装未完成（${stillPending.map((item) => item.node_id || item.target_agent_id || item.id).join("、")}）；请检查节点到 Manager 的网络后重试`);
        }
        const collectorSuffix = troubled.length ? `；采集进程异常：${formatCategrafDeploymentFailures(troubled, categrafDeploymentLabel)}` : "";
        const deploymentHint = troubled.map((item) => item.log_tail).filter(Boolean).join("\n");
        const logSuffix = deploymentHint ? `；Categraf 日志：${deploymentHint.slice(-800)}` : "";
        const reportingNodes = new Set((latest?.series || []).filter((series) => series.points.some((point) => point.value !== null)).map((series) => series.node_id));
        const missingDetails = (latest?.nodes || []).filter((node) => !reportingNodes.has(node.node_id)).map((node) => {
          const gaps = (latest?.gaps || []).filter((gap) => gap.node_id === node.node_id);
          const reason = gaps[gaps.length - 1]?.reason || (node.source === "categraf"
            ? "未收到 remote-write 样本，请检查采集端本机 Agent 的监听端口和进程状态"
            : "未收到 Prometheus 样本，请检查查询地址和标签选择器");
          return `${node.display_name || node.node_id}（${node.source || latest?.source}）：${reason}`;
        });
        const sampleSuffix = missingDetails.length ? `；缺样原因：${missingDetails.join("；")}` : "";
        const endedSuffix = ended ? "；监控运行已结束" : "";
        throw new Error(`仅 ${latest?.coverage.reporting || 0}/${latest?.coverage.expected || model.monitoring.nodes.length} 个节点返回样本${endedSuffix}${sampleSuffix}${collectorSuffix}${logSuffix}`);
      }
      const collectorNote = troubled.length ? `；${troubled.length} 个采集进程已退出，详见采集部署列表` : "";
      const detail = `${latest.source} 已验证：${latest.coverage.reporting}/${latest.coverage.expected} 个节点已回传资源样本${collectorNote}`;
      setMonitoringVerification({ status: "success", detail, checkedAt: new Date().toISOString() });
      message.success(detail);
      if (!active) {
        if (started.deployments.length) {
          markCategrafIntentionalStop(started.deployments.map((item) => item.id));
          await stopOfficialCategraf(managerBase, started.deployments.map((item) => item.id), model.monitoring.categrafCleanupOnStop);
        }
        for (const run of currentMonitoringRuns()) {
          await stopMonitoringAtAgent(run.agentBaseUrl, run.runId);
        }
        setCategrafDeployments([]);
        updateMonitoringSnapshot(null);
        clearMonitoringRuntime();
      }
    } catch (error) {
      const rawDetail = (error as Error).message || String(error);
      const detail = /个节点返回样本/.test(rawDetail)
        ? rawDetail
        : /not connected/i.test(rawDetail)
        ? "监控 Agent 的反向连接已断开，请在终端管理中刷新 Agent 状态并确认节点在线后重试。"
        : /timed out|timeout|deadline exceeded|超时/i.test(rawDetail)
          ? "监控 Agent 请求超时，请确认 Manager 到 Agent 的网络链路正常后重试。"
          : rawDetail;
      setMonitoringVerification({ status: "failed", detail, checkedAt: new Date().toISOString() });
      message.error(`资源监控验证失败: ${detail}`);
      if (!active && currentMonitoringRuns().length) {
        try {
          await finalizeMonitoringForWorkload();
        } catch {
          // Keep the runtime owner when the remote stop cannot be confirmed;
          // the next workload must remain blocked until it can be archived.
        }
      }
    }
  };

  const stopMonitoringAtAgent = async (agentURL: string, runID: string): Promise<MonitoringSnapshot> => {
    const path = `/api/monitor/runs/${encodeURIComponent(runID)}/stop`;
    const stop = () => proxyAgent(agentURL, path, "POST") as Promise<MonitoringSnapshot>;
    try {
      return await stop();
    } catch (firstError) {
      // 代理到 Agent 的连接偶发 EOF 时，停止操作可能已在远端完成；重试并以终态快照兜底。
      await new Promise((resolve) => window.setTimeout(resolve, 800));
      try {
        return await stop();
      } catch (retryError) {
        try {
          const snapshot = await proxyAgent(agentURL, `/api/monitor/runs/${encodeURIComponent(runID)}/snapshot`) as MonitoringSnapshot;
          if (["completed", "partial", "failed"].includes(snapshot.state)) return snapshot;
        } catch {
          // 保留停止请求的原始上下文，由下方统一报告。
        }
        throw new Error(`监控停止请求失败：${(retryError as Error).message || (firstError as Error).message}`);
      }
    }
  };

  const finalizeMonitoringForWorkload = async (expectedHistoryId?: string): Promise<MonitoringSnapshot | null> => {
    if (expectedHistoryId && activeHistoryIdRef.current !== expectedHistoryId) return null;
    monitoringWorkloadActiveRef.current = false;
    if (monitoringStartTimerRef.current !== null) {
      window.clearTimeout(monitoringStartTimerRef.current);
      monitoringStartTimerRef.current = null;
      const resolveDelay = monitoringStartDelayResolveRef.current;
      monitoringStartDelayResolveRef.current = null;
      resolveDelay?.();
    }
    const pendingStart = monitoringStartPromiseRef.current;
    if (pendingStart) await pendingStart;
    const pendingEnsure = monitoringEnsureChainRef.current;
    if (pendingEnsure) await pendingEnsure;
    if (expectedHistoryId && activeHistoryIdRef.current !== expectedHistoryId) return null;
    const runtime = monitoringRuntimeRef.current;
    const runs = currentMonitoringRuns().filter((run) => run.runId && run.agentBaseUrl);
    if (!runs.length) {
      clearMonitoringRuntime();
      return null;
    }
    if (runtime.deployments.some((item) => !["stopped", "failed"].includes(item.status))) {
      markCategrafIntentionalStop(runtime.deployments.map((item) => item.id));
      const stopped = await stopOfficialCategraf(managerBase, runtime.deployments.map((item) => item.id), model.monitoring.categrafCleanupOnStop);
      if (expectedHistoryId && activeHistoryIdRef.current !== expectedHistoryId) return null;
      setCategrafDeployments(stopped.deployments || []);
    }
    const stoppedSnapshots: MonitoringSnapshot[] = [];
    const stopErrors: string[] = [];
    for (const run of runs) {
      try {
        const stoppedSnapshot = await stopMonitoringAtAgent(run.agentBaseUrl, run.runId);
        if (runtime.historyId && stoppedSnapshot.test_run_id && stoppedSnapshot.test_run_id !== runtime.historyId) {
          throw new Error("监控任务归属不一致：期望 " + runtime.historyId + "，实际 " + stoppedSnapshot.test_run_id);
        }
        stoppedSnapshots.push(stoppedSnapshot);
      } catch (error) {
        stopErrors.push((error as Error).message || String(error));
      }
    }
    if (expectedHistoryId && activeHistoryIdRef.current !== expectedHistoryId) return null;
    if (stopErrors.length) {
      throw new Error("监控停止失败：" + stopErrors.join("；"));
    }
    const combined = combineMonitoringSnapshots(stoppedSnapshots, runtime.runId);
    if (!combined) throw new Error("监控停止后未返回有效快照");
    const snapshot = constrainMonitoringSnapshot(combined, runtime.nodeIds);
    updateMonitoringSnapshot(snapshot);
    const monitoringHistoryId = runtime.historyId;
    clearMonitoringRuntime();
    if (monitoringHistoryId) {
      const updated = updateRunHistory(monitoringHistoryId, { monitoring: monitoringHistorySummary(snapshot), monitoringSnapshot: monitoringHistorySnapshot(snapshot) });
      if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
      setHistory((prev) => mergeHistoryRecords(prev, listRunHistory()));
    }
    return snapshot;
  };

  const stopMonitoringTask = async (task: MonitoringRunEntry) => {
    setMonitoringRunsLoading(true);
    let collectorWarning = "";
    try {
      const runtimeRuns = currentMonitoringRuns();
      if (runtimeRuns.some((run) => run.runId === task.monitor_run_id && run.agentBaseUrl === task.coordinator_base_url)) {
        const stopped = await finalizeMonitoringForWorkload();
        if (!stopped) throw new Error("当前监控运行未找到本地归属，无法安全归档");
      } else {
        try {
          const stoppedCollectors = await stopOfficialCategrafByRun(managerBase, task.monitor_run_id, model.monitoring.categrafCleanupOnStop);
          const failedCollectors = (stoppedCollectors.deployments || []).filter((item) => item.status === "failed");
          if (failedCollectors.length) {
            collectorWarning = `Categraf 仍有 ${failedCollectors.length} 个实例未确认停止`;
          }
        } catch (error) {
          collectorWarning = `Categraf 回收失败：${(error as Error).message}`;
        }
        // A logical run now spans one Agent per Categraf node. Stopping any
        // row in the run list must stop every Agent that hosts that run id.
        const targets = new Map<string, string>();
        for (const entry of monitoringRuns) {
          if (entry.monitor_run_id === task.monitor_run_id && entry.coordinator_base_url) {
            targets.set(entry.coordinator_base_url, entry.monitor_run_id);
          }
        }
        targets.set(task.coordinator_base_url, task.monitor_run_id);
        for (const [agentURL, runID] of targets) {
          const stopped = await stopMonitoringAtAgent(agentURL, runID);
          if (!isMonitoringTerminalState(stopped.state)) throw new Error("远端返回非终态：" + (stopped.state || "未知"));
        }
      }
      await refreshMonitoringRuns();
      if (collectorWarning) message.warning(`监控任务已归档，但${collectorWarning}`);
      else message.success("监控任务已停止并归档");
    } catch (error) {
      message.error(`监控任务停止失败：${(error as Error).message}`);
      await refreshMonitoringRuns().catch(() => undefined);
    } finally {
      setMonitoringRunsLoading(false);
    }
  };

  const clearMonitoringLocalState = (task?: MonitoringRunEntry) => {
    const runtimeRuns = currentMonitoringRuns();
    if (task && !runtimeRuns.some((run) => run.runId === task.monitor_run_id)) return;
    if (task && !isMonitoringTerminalState(task.state)) {
      message.warning("远端监控仍未结束，请先执行“停止并归档”");
      return;
    }
    clearMonitoringRuntime();
    updateMonitoringSnapshot(null);
    setCategrafDeployments([]);
    setMonitoringVerification({ status: "idle", detail: "尚未验证" });
    message.success("本地监控状态已初始化");
  };

  const initializeMonitoringLocalState = () => {
    Modal.confirm({
      title: "初始化本地监控状态？",
      content: "此操作只清理当前 GUI 保存的监控引用，不会停止 Agent 上的远端任务。请仅在确认远端任务已停止或任务列表无法查询时使用。",
      okText: "初始化",
      cancelText: "取消",
      onOk: () => clearMonitoringLocalState()
    });
  };

  const stopMonitoringRun = async () => {
    setMonitoringLoading(true);
    try {
      const snapshot = await finalizeMonitoringForWorkload();
      if (snapshot) message.success("资源监控已归档");
    } catch (error) {
      message.error(`资源监控停止失败: ${(error as Error).message}`);
    } finally {
      setMonitoringLoading(false);
    }
  };

  useEffect(() => {
    if (view !== "monitoring") return;
    refreshMonitoringRuns().catch(() => undefined);
  }, [agents, model.monitoring.coordinatorAgentId, view]);

  useEffect(() => {
    if (!monitoringRunId || !monitoringAgentBaseUrl) return;
    const active = running || businessRunning || tunnelRunning || compositeRunning || wireGuardClientsRunning;
    if (active) monitoringSawWorkloadRef.current = true;
    const terminal = monitoringSnapshot?.state === "completed" || monitoringSnapshot?.state === "partial" || monitoringSnapshot?.state === "failed";
    if (terminal) return;
		const timer = window.setInterval(() => { refreshMonitoringRun().catch(() => undefined); }, Math.max(1, Number(model.run.remotePullSec || 1)) * 1000);
		return () => window.clearInterval(timer);
	}, [businessRunning, compositeRunning, monitoringAgentBaseUrl, monitoringRunId, monitoringSnapshot?.state, model.run.remotePullSec, running, tunnelRunning, wireGuardClientsRunning]);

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
    return `${prefix}${explainAgentProxyError(messageText)}`;
  };

  const fetchAgentHealth = async (baseUrl: string): Promise<Record<string, any>> => {
    const health = await proxyAgent(baseUrl, "/health");
    return typeof health === "object" && health ? health as Record<string, any> : {};
  };

  const hydrateWireGuardBusinessHistory = async (record: RunHistoryRecord): Promise<RunHistoryRecord> => {
    if (record.domain !== "wireguard" || !record.businessJobs?.length || record.businessSummary) return record;
    const businessJobs = await Promise.all(record.businessJobs.map(async (job) => {
      try {
        const data = await proxyAgent(job.baseUrl, `${businessJobApiPath(job, "status")}?log_tail=0`) as RemoteStatusResponse;
        return {
          ...job,
          status: data.status || job.status,
          startedAt: job.startedAt || data.started_at,
          finishedAt: normalizeFinishedAt(data.finished_at) || normalizeFinishedAt(job.finishedAt),
          error: data.error || job.error || "",
          summary: data.summary || job.summary
        };
      } catch {
        return job;
      }
    }));
    const summaries = businessJobs.map((job) => job.summary).filter(Boolean);
    if (!summaries.length) return { ...record, businessJobs };
    const phaseGroups = new Map<string, any[]>();
    businessJobs.forEach((job) => {
      if (!job.summary) return;
      const phaseName = job.phaseName || (job.label.includes("/") ? job.label.split("/").slice(1).join("/") : "");
      phaseGroups.set(phaseName || "__parallel__", [...(phaseGroups.get(phaseName || "__parallel__") || []), phaseName ? { ...job.summary, phase_name: phaseName } : job.summary]);
    });
    const phaseSummaries = [...phaseGroups.entries()]
      .map(([phaseName, items]) => {
        const merged = mergeBusinessSummaries(items, "parallel");
        return phaseName && merged ? { ...merged, phase_name: phaseName } : merged;
      })
      .filter(Boolean);
    const businessSummary = phaseSummaries.length > 1
      ? mergeBusinessSummaries(phaseSummaries, "sequential")
      : (phaseSummaries[0] || null);
    if (!businessSummary) return { ...record, businessJobs };
    const updated = {
      ...record,
      status: phaseFromJobs(businessJobs),
      businessJobs,
      businessSummary,
      finishedAt: record.finishedAt || (businessJobs.every((job) => isTerminalJobStatus(job.status)) ? new Date().toISOString() : undefined),
      updatedAt: new Date().toISOString()
    };
    saveRunHistory(updated);
    await upsertManagerHistory(managerBase, updated).catch(() => undefined);
    return updated;
  };

  const refreshHistory = async () => {
    try {
      const records = await listManagerHistory<RunHistoryRecord & { resultStale?: boolean }>(managerBase);
      const reconciled = await Promise.all(records.map(async (record) => {
        const hydrated = await hydrateWireGuardBusinessHistory(record);
        if (hydrated !== record) record = hydrated;
        const live = ["running", "starting", "stopping"].includes(record.status);
        const recovering = needsHistoryRecovery(record);
        if (!live && !recovering) return record;
        // 各域取对应任务数组并向执行端对账：此前只有隧道域补拉，控制/客户端/
        // 业务/真实业务的中断记录会永远停在 running（Manager 对账要 15 分钟）。
        const jobsKey = record.domain === "tunnel" ? "tunnelJobs"
          : record.domain === "business" ? "businessJobs"
          : record.domain === "wireguard" ? "wireGuardClientsJobs"
          : "jobs";
        const jobs = (record as any)[jobsKey] as any[] | undefined;
        if (!jobs?.length) return record;
        if (live && !recovering && jobs.every((job) => isTerminalJobStatus(job.status))) return record;
        const statusPathFor = (job: any): string => {
          if (record.domain === "tunnel") return `/api/tunnel/iperf3/${job.jobId}/status?log_tail=0`;
          if (record.domain === "business") return `${businessJobApiPath(job, "status")}?log_tail=0`;
          if (record.domain === "wireguard") return `/api/wireguard/clients/${job.jobId}/status?log_tail=0`;
          if (record.domain === "composite") return `/api/mixed/${job.jobId}/status?log_tail=0`;
          return `/api/run/${job.jobId}/status?log_tail=0`;
        };
        const polled = await Promise.all(jobs.map(async (job) => {
          try {
            const data = await proxyAgent(job.baseUrl, statusPathFor(job)) as RemoteStatusResponse;
            const status = data.status || job.status;
            return {
              ...job,
              status,
              startedAt: job.startedAt || data.started_at,
              finishedAt: normalizeFinishedAt(data.finished_at) || normalizeFinishedAt((data.summary as any)?.run_ended_at) || normalizeFinishedAt(job.finishedAt),
              // 探测成功时清掉历史里的旧错误（例如误判中断留下的“Agent 不存在”），
              // 只有真正 failed 的任务才保留错误信息。
              error: status === "failed" ? (data.error || job.error || "") : (data.error || ""),
              summary: data.summary || job.summary
            };
          } catch {
            return job;
          }
        }));
        const updated = { ...record, [jobsKey]: polled } as RunHistoryRecord;
        if (!polled.every((job) => isTerminalJobStatus(job.status))) return updated;
        let trend: TrendPoint[] | undefined;
        if ((record.domain === "control" || !record.domain) && recovering) {
          const customBucketSec = Math.max(1, Number(model.run.remotePullSec || 5));
          const series = await Promise.all(polled.map(async (job) => {
            try {
              const file = await proxyAgent(job.baseUrl, `/api/run/${job.jobId}/file?name=timeline.csv`) as { content?: string };
              return parseControlTimelineCsv(file.content || "", customBucketSec, job.summary);
            } catch {
              return null;
            }
          }));
          // 任一分片的 timeline 拉取失败时不重建：部分分片的趋势会把并发与
          // P95 算少，不如保留记录里已有的趋势。
          if (series.every((points): points is TrendPoint[] => points !== null)) {
            const nonEmpty = series.filter((points) => points.length);
            if (nonEmpty.length && (nonEmpty.length === series.length || !(record.trend || []).length)) {
              const mergedTrend = mergeControlTrendSeries(nonEmpty);
              if (mergedTrend.length) trend = mergedTrend;
            }
          }
        }
        const finalRecord = (record.domain === "control" || !record.domain)
          ? rebuildTerminalControlRecord(record, polled, trend)
          : (() => {
              const next = { ...updated } as RunHistoryRecord & { resultStale?: boolean };
              next.status = baseFutureDependencies.current.phaseFromAllJobs([], polled as any);
              next.finishedAt = polled.map((job: any) => normalizeFinishedAt(job.finishedAt)).filter(Boolean).sort().pop()
                || record.finishedAt || new Date().toISOString();
              next.updatedAt = new Date().toISOString();
              delete next.resultStale;
              return next;
            })();
        saveRunHistory(finalRecord);
        await upsertManagerHistory(managerBase, finalRecord).catch(() => undefined);
        return finalRecord;
      }));
      reconciled.forEach((record) => saveRunHistory(record));
      setHistory(reconciled);
      setHistorySource("manager");
    } catch {
      // 回退到本地时只做合并：整表替换会丢掉 Manager 侧已有记录（本地有配额降级），
      // 让历史对比里已选的记录凭空消失、导出按钮变成"点了没反应"。
      setHistory((prev) => mergeHistoryRecords(prev, listRunHistory()));
      setHistorySource("local");
    }
  };

  useEffect(() => {
    if (view === "history" || view === "aiAssessment") {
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
    setHistory((prev) => mergeHistoryRecords(prev, listRunHistory()));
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
    let command = "curl -fsSLk https://<manager-ip>:60443/api/bundle/install.sh | sudo env SDP_AGENT_ENROLLMENT_TOKEN='<token>' bash";
    let enrollmentToken = "";
    try {
      const data = await fetchBundleInfo(managerBase);
      command = String(data?.curl_command || data?.secure_curl_command || command);
      enrollmentToken = String(data?.enrollment_token || "");
    } catch {
      // keep fallback template
    }
    Modal.info({
      title: "Agent手册",
      width: 760,
      content: (
        <AgentManualContent managerBase={managerBase} initialCommand={command} enrollmentToken={enrollmentToken} />
      )
    });
  };

  const openOfflineBundleFolder = async () => {
    try {
      if ((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__) {
        const { invoke } = await import("@tauri-apps/api/core");
        const folder = await invoke<string>("open_offline_bundle_folder");
        message.success(`已在文件资源管理器中打开离线安装包目录：${folder}`);
        return;
      }
    } catch (e) {
      console.warn("Tauri open_offline_bundle_folder failed, trying manager API:", e);
    }
    try {
      const res = await openBundleFolder(managerBase);
      message.success(`已在资源管理器中打开离线安装包目录：${res.path}`);
      return;
    } catch {}
    try {
      const info = await fetchBundleInfo(managerBase);
      Modal.info({
        title: "Agent 离线安装包说明",
        width: 680,
        content: (
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            <Typography.Paragraph>
              离线安装包位于桌面包目录：<code>{info.bundle_dir || "dist/sdp-agent-v*（版本号+架构）"}</code>
            </Typography.Paragraph>
            <Typography.Paragraph>
              压缩包文件名：<code>{(info as any).archive_name || "sdp-agent-v<版本>-<架构>.tar.gz"}</code>（版本号取 Agent 版本，架构取 amd64/arm64，解压后同名目录）
            </Typography.Paragraph>
            <Typography.Paragraph>
              <strong>Linux 部署方法：</strong>
              <pre style={{ background: "#f5f5f5", padding: 10, borderRadius: 4 }}>
{`# 1. 将 sdp-agent-v<版本>-<架构>.tar.gz 复制到目标服务器
# 2. 解压安装包（解压后目录与包名一致）
tar -xzf sdp-agent-v<版本>-<架构>.tar.gz
cd sdp-agent-v<版本>-<架构>

# 3. 执行一键安装（内置标准凭证，免手动输入 Token）
sudo ./install.sh https://<本机IP>:60443
# 无 sudo 的监控/mock 节点：
./install.sh --manager-url https://<本机IP>:60443 --user-mode --name srv-monitor-01`}
              </pre>
            </Typography.Paragraph>
          </Space>
        )
      });
    } catch (err) {
      message.error(`无法获取离线包信息: ${(err as Error).message}`);
    }
  };

  const debugTemplate = async (
    template: InterfaceTemplate,
    scenario?: ScenarioModel,
    stepIndex?: number,
    selection?: ControlDebugSelection
  ) => {
    setDebugLoading(true);
    try {
      const effectiveCsvPath = activeEnvironment.csvPath.trim() || model.run.csvPath.trim();
      const sourceScenario = scenario;
      let debugSteps: ScenarioStep[] = [{ templateId: template.id, alias: `${template.id}_debug`, dependsOn: [], variableBindings: [] }];
      let hint = "接口库单接口调试：仅执行当前接口。";
      if (sourceScenario) {
        const scenarioSteps = effectiveControlScenarioSteps(sourceScenario);
        const idx = typeof stepIndex === "number"
          ? stepIndex
          : scenarioSteps.map((step) => step.templateId).lastIndexOf(template.id);
        if (idx >= 0) {
          if (selection) {
            debugSteps = buildControlInterfaceDebugSteps(sourceScenario, idx, selection, (step) => {
              const tpl = model.templates.find((item) => item.id === step.templateId);
              const selectedVariables = selection.dependencyVariables
                .filter((item) => scenarioSteps[item.stepIndex]?.alias === step.alias)
                .map((item) => `${step.alias}.${item.variable}`);
              return tpl ? inferBindingsForTemplate(tpl, selectedVariables) : [];
            });
            const selectedAliases = new Set(debugSteps.slice(0, -1).map((item) => item.alias));
            hint = `依赖调试：已选择 ${selectedAliases.size} 个上游接口、${selection.dependencyVariables.length} 个依赖变量，按场景顺序执行后调试当前接口。`;
          } else {
            debugSteps = scenarioSteps.slice(0, idx + 1);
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
      }
      const resolvedVars = new Set(
        debugSteps.flatMap((step) => {
          const tpl = model.templates.find((item) => item.id === step.templateId);
          return tpl?.extractors.map((item) => item.key) || [];
        })
      );
      const csvKeys = new Set(baseFutureDependencies.current.csvVariableNames.map((item) => item.toLowerCase()));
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
      const configuredCsv = getEffectiveCsvInput(effectiveCsvPath);
      const effectiveCsv = configuredCsv.content.trim() || configuredCsv.path.trim()
        ? configuredCsv
        : { ...configuredCsv, content: CONTROL_DEBUG_FALLBACK_CSV, path: "", displayName: "control-debug-anonymous.csv", source: "debug-fallback" };
      if (effectiveCsv.source === "debug-fallback") {
        hint += " 未配置 CSV，使用匿名调试数据；模板引用的用户变量将为空。";
      }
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
      const localBaseUrl = ensuredData.base_url || "http://127.0.0.1:60442";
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
      // A debug run is one iteration, but it still has to authenticate, and a
      // dependency chain runs every upstream step before the target. The old
      // 30 x 500ms budget expired mid-chain and the UI then reported "failed"
      // with no evidence even though the job was still running.
      const debugDeadline = Date.now() + 180_000;
      while (Date.now() < debugDeadline) {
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
      const failedSteps = stepViews
        .map((step) => ({ alias: step.alias, detail: debugLogMap.get(step.alias) }))
        .filter((item) => item.detail?.error);
      // The loader exits 0 whenever the run itself completed; business-code
      // rejections live only in the step log. Report those as failures instead
      // of showing a green "done" for a rejected request.
      const timedOut = !finalStatus || (finalStatus.status !== "done" && finalStatus.status !== "failed" && finalStatus.status !== "stopped");
      const debugOk = Boolean(finalStatus?.status === "done") && failedSteps.length === 0 && !timedOut;
      const debugSummary = timedOut
        ? `调试任务在 ${Math.round(180_000 / 1000)} 秒内未结束，任务仍在执行：${started.job_id}。可到 Agent 任务列表继续查看。`
        : failedSteps.length
          ? `调试执行完成，但有 ${failedSteps.length} 个步骤失败：${failedSteps.map((item) => `${item.alias} (${item.detail?.error})`).join("；")}`
          : "调试执行完成，全部步骤成功。";
      setDebugResult({
        status: debugOk ? 200 : (finalStatus?.status === "done" ? 502 : finalStatus?.exit_code || 504),
        data: {
          hint,
          summary: debugSummary,
          failed_steps: failedSteps.map((item) => ({ alias: item.alias, error: item.detail?.error })),
          timed_out: timedOut,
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


  return {
    model, setModel, wireGuardClientPagination, setWireGuardClientPagination, view,
    setView, acceptanceSubMetric, setAcceptanceSubMetric, runDomain, setRunDomain, controlWorkStep, setControlWorkStep,
    businessWorkStep, setBusinessWorkStep, clientWorkStep, setClientWorkStep, tunnelWorkStep,
    setTunnelWorkStep, compositeWorkStep, setCompositeWorkStep, assetMode, setAssetMode,
    editingControlFlowScenarioId, setEditingControlFlowScenarioId, editingBusinessFlowScenarioId, setEditingBusinessFlowScenarioId, controlVariableFlowScenarioId,
    setControlVariableFlowScenarioId, businessVariableFlowScenarioId, setBusinessVariableFlowScenarioId, newScenarioName, setNewScenarioName,
    newStepTemplateId, setNewStepTemplateId, runOrder, setRunOrder, runEnabled,
    setRunEnabled, executedControlScenarioIds, setExecutedControlScenarioIds, rows, setRows,
    summaryRaw, setSummaryRaw, runAssessment, setRunAssessment, mixedLogDetailMode,
    setMixedLogDetailMode, buildInfo, setBuildInfo, preview, setPreview,
    previewFileName, setPreviewFileName, reportPreviewHtml, setReportPreviewHtml, running,
    setRunning, runPhase, setRunPhase, execLog, setExecLog,
    seedRunning, setSeedRunning, seedPhase, setSeedPhase, seedLog,
    setSeedLog, seedJobId, setSeedJobId, seedAgentBaseUrl, setSeedAgentBaseUrl,
    seedSummaryRaw, setSeedSummaryRaw, seedOutputDir, setSeedOutputDir, seedError,
    setSeedError, remoteJobId, setRemoteJobId, remoteStatus, setRemoteStatus,
    resultSource, setResultSource, csvContent, setCsvContent, csvName,
    setCsvName, csvSource, setCsvSource, csvPathPreview, setCsvPathPreview,
    elapsedSec, setElapsedSec, liveClockTick, setLiveClockTick, targetDuration,
    setTargetDuration, editingTemplate, setEditingTemplate, templateModalOpen, setTemplateModalOpen,
    agentPolicyTarget, setAgentPolicyTarget, agentPolicyRoles, setAgentPolicyRoles, agentPolicyLabels,
    setAgentPolicyLabels, agentPolicySaving, setAgentPolicySaving, controlDebugTarget, setControlDebugTarget,
    debugResult, setDebugResult, debugLoading, setDebugLoading, stepConfigOpen,
    setStepConfigOpen, editingStepIndex, setEditingStepIndex, editingStepDraft, setEditingStepDraft,
    bindingSource, setBindingSource, bindingTarget, setBindingTarget, resultFocusLabel,
    setResultFocusLabel, agents, setAgents, wireGuardAgentSelectionInitializedRef, executionJobs,
    setExecutionJobs, tunnelJobs, setTunnelJobs, tunnelSummaries, setTunnelSummaries,
    tunnelSamples, setTunnelSamples, showTunnelResourceTrends, setShowTunnelResourceTrends, monitoringSnapshot,
    setMonitoringSnapshot, monitoringSnapshotRef, updateMonitoringSnapshot, monitoringRuns, setMonitoringRuns,
    monitoringRunsLoading, setMonitoringRunsLoading, monitoringRunsError, setMonitoringRunsError, monitoringRunId,
    setMonitoringRunId, monitoringAgentBaseUrl, setMonitoringAgentBaseUrl, categrafDeployments, setCategrafDeployments,
    monitoringHistorySummary, monitoringHistorySnapshot, monitoringForDomain, resolveReportMonitoringSnapshot, monitoringServiceNodes,
    selectedMonitoringNodeIds, monitoringServiceOptions, monitoringLoading, setMonitoringLoading, monitoringVerification,
    setMonitoringVerification, monitoringAutoManagedRef, monitoringSawWorkloadRef, monitoringWorkloadActiveRef, monitoringStartTimerRef,
    monitoringStartPromiseRef, monitoringPollInFlightRef, monitoringRuntimeRef, clearMonitoringRuntime, tunnelRunTokenRef,
    tunnelTerminalHandledTokenRef, tunnelCompletionBehaviorRef, tunnelRunning, setTunnelRunning, tunnelPhase, setTunnelPhase,
    tunnelLog, setTunnelLog, businessJobs, setBusinessJobs, businessSummaryRaw,
    setBusinessSummaryRaw, businessTrendPoints, setBusinessTrendPoints, businessRunning, setBusinessRunning,
    businessPhase, setBusinessPhase, businessLog, setBusinessLog, businessJobId,
    setBusinessJobId, wireGuardClientsJobs, setWireGuardClientsJobs, wireGuardClientEvidenceRows, setWireGuardClientEvidenceRows,
    wireGuardClientsRunning, setWireGuardClientsRunning, wireGuardClientsPhase, setWireGuardClientsPhase, wireGuardClientsLog,
    setWireGuardClientsLog, wireGuardObserveJobs, setWireGuardObserveJobs, wireGuardObserveRunning, setWireGuardObserveRunning,
    compositeRunning, setCompositeRunning, compositePhase, setCompositePhase, compositeLog,
    setCompositeLog, editingBusinessInterface, setEditingBusinessInterface, businessInterfaceModalOpen, setBusinessInterfaceModalOpen,
    businessDebugTarget, setBusinessDebugTarget, businessDebugContextIds, setBusinessDebugContextIds, businessDebugResult,
    setBusinessDebugResult, businessDebugLoading, setBusinessDebugLoading, selectedRealBusinessFlowNode, setSelectedRealBusinessFlowNode,
    businessContextGenerating, setBusinessContextGenerating, wireGuardContextTarget, setWireGuardContextTarget, wireGuardContextGenerating,
    setWireGuardContextGenerating, history, setHistory, historySource, setHistorySource,
    historyKeyword, setHistoryKeyword, historyStatusFilter, setHistoryStatusFilter, historyModeFilter,
    setHistoryModeFilter, historyDomainFilter, setHistoryDomainFilter, historyRangeFilter, setHistoryRangeFilter,
    historyCompareIds, setHistoryCompareIds, historyBaselineId, setHistoryBaselineId, activeHistoryId,
    setActiveHistoryId, trendPoints, setTrendPoints, resultSubView, setResultSubView,
    reportScope, setReportScope, reportDomainSelection, setReportDomainSelection, controlResultColumnWidths,
    setControlResultColumnWidths, agentBaseUrl, setAgentBaseUrl, agentName, setAgentName,
    agentToken, setAgentToken, sshManagedEnabled, setSshManagedEnabled, sshAgentForms,
    setSshAgentForms, sshAgentLoading, setSshAgentLoading, controlInterfacePageSize, setControlInterfacePageSize,
    deployLoading, setDeployLoading, deployModalOpen, setDeployModalOpen, deployForm,
    setDeployForm, runtimeCheckLoading, setRuntimeCheckLoading, agentsRefreshing, setAgentsRefreshing,
    summaryInputRef, jmxInputRef, csvInputRef, businessContextInputRef, seedPollTimerRef,
    pollTimerRef, tunnelPollTimerRef, businessPollTimerRef, wireGuardClientsPollTimerRef, wireGuardObservePollTimerRef,
    agentTimerRef, agentFetchInFlightRef, agentListLoadedRef, finalPullTimersRef, executionJobsRef,
    tunnelJobsRef, businessJobsRef, businessRunGenerationRef, businessCompletionBehaviorRef, wireGuardClientsJobsRef, compositeRunningRef,
    businessStopRequestedRef, controlStopRequestedRef, businessAutoStoppedRef, businessTrendPointsRef, tunnelServerJobsRef,
    tunnelSamplesRef, trendPointsRef, activeHistoryIdRef, lastExecutionStatusKeyRef, lastTunnelStatusKeyRef,
    completionNoticeRef, lastTunnelSummaryKeyRef, lastWireGuardClientsLogKeyRef, wireGuardObserveAutoStartedRef, autoBusinessStartedRef,
    wireGuardHoldMonitoringRef, tunnelHoldMonitoringRef, wireGuardPoolHistoryIdRef,
    managerBase, activeEnvironment, environmentController, csvInputSummary, patchSeedData,
    environments: environmentList, selectedEnvironment, selectedEnvironmentId, selectedEnvironmentIsActive,
    setSelectedEnvironmentId, addEnvironment, removeEnvironment,
    patchEnvironment, clearUploadedCsvCache, updateEnvironmentCsvPath, getCachedCsv, getEffectiveCsvInput,
    isLocalAgentTarget, csvPathForAgentTarget, applyEnvironmentToExecution, applyEnvironmentToSeedData, seedPlanPreview,
    createSeedLoaderConfig, validateSeedData, validateSeedCleanup, stopSeedPolling, pollSeedJob,
    resolveSeedExecutionTarget, stopSeedDataJob, seedSummaryUsersCsv, applySeedUsersToEnvironment, startSeedDataJob,
    ensureManagedLocalAgent, fetchAgents, proxyAgent, monitoringCoordinator, refreshMonitoringRuns,
    startMonitoringRun, ensureMonitoringForWorkload, waitForMonitoringMetricReadiness, refreshMonitoringRun, verifyMonitoringConfiguration, stopMonitoringAtAgent,
    finalizeMonitoringForWorkload, stopMonitoringTask, clearMonitoringLocalState, initializeMonitoringLocalState, stopMonitoringRun,
    businessJobApiPath, probeAgentOnline, formatAgentRequestError, fetchAgentHealth, hydrateWireGuardBusinessHistory,
    refreshHistory, persistHistoryRecord, deployAgent, showInstallCommand, openOfflineBundleFolder, debugTemplate,
    exportProject,
  };
}

export type AppShellJmxV5BaseControllerValue = ReturnType<typeof useAppShellJmxV5BaseController>;
