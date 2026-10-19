import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Card, Checkbox, Collapse, DatePicker, Dropdown, Input, InputNumber, Layout, Menu, Modal, Popconfirm, Progress, Radio, Segmented, Select, Space, Steps, Switch, Table, Tabs, Tag, Tooltip, Tree, Typography, message } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import ReactECharts from "echarts-for-react";
import { ApiOutlined, ApartmentOutlined, BarChartOutlined, ClearOutlined, CloudServerOutlined, DatabaseOutlined, DesktopOutlined, FileTextOutlined, FundProjectionScreenOutlined, HistoryOutlined, MonitorOutlined, ReloadOutlined, RocketOutlined, StopOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { Resizable } from "react-resizable";
import "react-resizable/css/styles.css";
import type { AppModel, BusinessInterface, BusinessScenario, BusinessScenarioStep, InterfaceTemplate, ReadyDiagnosticsSummary, RealBusinessFlowNode, RealBusinessFlowScope, RealBusinessJourneyConfig, RealBusinessScenario, RealBusinessScenarioStep, ResultRow, ScenarioModel, ScenarioStep, TunnelTestConfig, WireGuardKeyStrategy } from "./types";
import { loadModel, saveModel } from "./storage";
import type { JmxImportPreview } from "./jmx_import_v2";
import { parseJmxPreviewV2 } from "./jmx_import_v2";
import { parseDebugLogs, stringifyPretty } from "./debugLogParser";
import { resolveCsvDispatch } from "./csvDispatch";
import { explainBusinessError } from "./businessErrorHints";
import { downloadText } from "./download";
import { connectSSHManagedAgent, deleteAgentById, deleteManagerHistory, deployOfficialCategraf, disconnectSSHManagedAgent, ensureLocalAgent, explainAgentProxyError, fetchBundleInfo, fetchOfficialCategrafStatus, listAgents, listManagerHistory, proxyAgentRequest, refreshAgents, registerAgent, renameAgent, resetReverseAgentCredential, stopOfficialCategraf, stopOfficialCategrafByRun, testSSHManagedAgent, updateAgent, updateAgentAuthToken, updateAgentPolicy, upsertManagerHistory, type Agent, type CategrafDeployment } from "./managerClient";
import { getAcceptanceVerdicts, restoreAcceptanceVerdicts } from "./acceptanceReport";
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport, type BusinessReportData, type ControlTrendReportPoint, type ReportDomain, type ReportMeta, type ReportMetricMappingRow, type ReportScope, type WireGuardClientAuditReportRow, type WireGuardClientsReportData } from "./reportExport";
import { constrainMonitoringSnapshot, mergeMonitoringSnapshot } from "./monitoringClient";
import { captureMonitoringScreenshots } from "./monitoringCapture";
import type { MonitoringSnapshot } from "./monitoringTypes";
import { buildTaskReportInput, taskReportDomain } from "./taskReport";
import { buildScenarioInterfaceResultTree, type LayeredResultRow } from "./resultGrouper";
import { mergeSummaries, parseSummaryObject, type SummaryFile } from "./resultParser";
import { buildResultNodes } from "./resultTree";
import { appendTrendPoint, buildTrendPoint, deleteRunHistory, historySampleCount, listRunHistory, saveRunHistory, updateRunHistory, type RunHistoryRecord, type TrendPoint } from "./runHistory";
import { collectPendingStopTargets, recordHasPendingJobs, summarizePendingTargets } from "./pendingTasks";
import { clampPercent, guardWireGuardLoadCompletion, isTerminalJobStatus, normalizeFinishedAt, normalizePrecheckConcurrency, phaseFromJobs, phaseFromJobsDuringPoll, realBusinessDeadlineBudget, splitConcurrency, splitConcurrencyExactly, summarizeJobTiming, transientPollingFallback, trimPolledLogs, tunnelStartGuardAllows, type BusinessExecutionJob, type ExecutionJob, type RunPhase, type TunnelExecutionJob, type WireGuardClientsExecutionJob } from "./runJob";
import { buildBusinessInterfaceDebugScenarioContent, buildCompositeScenarioContent, buildDebugScenarioContent, buildScenarioContent, CONTROL_DEBUG_FALLBACK_CSV, effectiveBusinessScenarioSteps, effectiveControlScenarioSteps, extractTemplateRefs, type ControlLoadPhase } from "./scenarioBuilder";
import { analyzeStepConfig, BUILTIN_VARIABLES, collectUpstreamVariables, inferBindingsForTemplate, uniqueStrings } from "./variablePlanner";
import { effectiveRealBusinessSteps, REAL_BUSINESS_INITIAL_VARS } from "./flowModel";
import { compileRealBusinessJourneySteps, defaultRealBusinessJourney, journeyModeFor, normalizeRealBusinessJourney, realBusinessJourneyFor } from "./realBusinessJourney";
import { aggregateTunnelTransfer, applyServerConsoleToSummary, buildTunnelSampleRows, mergeTunnelSampleRows, normalizeTunnelSummary, parseServerOutputIntervalList, type ServerIntervalStats, type TunnelSampleRecord, type TunnelSummary } from "./tunnelResult";
import { isTunnelConnectBlackholeError } from "./tunnelDiagnostics";
import { LoadPlanEditor } from "./loadPlanEditor";
import { validateBusinessConfiguration, validateBusinessInterfaceUrl } from "./businessValidation";
import { defaultUnifiedLoadPlan, effectivePlanScenarioIds, equalScenarioAssignments, normalizeUnifiedLoadPlan, planDurationSec, planPeakConcurrency, partitionPlanForAgents, stageScenarioAssignments, type ScenarioAssignment, type UnifiedLoadPlan, type UnifiedLoadStage } from "./loadModel";
import { buildProjectTemplate } from "./projectTemplate";
import { parseControlTimelineCsv, mergeControlTrendSeries } from "./timelineParser";
import { appendBusinessTrendPoint, buildBusinessTrendPoint, businessAgentRows, businessFailureRows, businessGroupRows, businessOverview, mergeBusinessSummaries, type BusinessTrendPoint } from "./businessResult";
import { constrainWorkloadAcceptance, migrateLegacyWorkloadPlan, shardWorkloadPlan, type WorkloadPlan } from "./workloadPlan";
import { WorkloadSceneEditor } from "./WorkloadSceneEditor";
import { DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC, wireGuardObserveIntervals } from "./clientRuntime";
import { advanceWireGuardContextEnd, allocateTunnelServerPorts } from "./appShellDataHelpers";
import { ActionBar, AutoGrid, Field, FieldGrid, KeyValueList, MetricGrid, MetricTile, Section, Stack, Toolbar } from "./ui/Layout";
import { actionCol, dataTable, nameCol, numCol, tagCol } from "./ui/table";
import { ResourceCorrelationPanel } from "./ResourceCorrelationPanel";
import { CapacityPlannerCard } from "./CapacityPlannerCard";
import { KernelDiagnosticsCard } from "./KernelDiagnosticsCard";
import { AutoHuntingCard } from "./AutoHuntingCard";
import type { MonitoringConfig, MonitoringNodeConfig, MonitoringSource } from "./monitoringTypes";
import { EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";
import { semanticVersionAtLeast } from "./version";
import { hasRealBusinessResult, realBusinessActionHasEvidence, realBusinessScenarioMetrics, visibleRealBusinessUserStates } from "./realBusinessResult";
import sdpPerfLogo from "./assets/sdp-perf-logo.svg";
import { allocateWireGuardParticipants, buildStreamingOnboardingCsv, isWireGuardContextUsable, normalizeWireGuardContextContentInput, pickWireGuardStreamingScenarioId, planWireGuardPoolAllocation, resolveWireGuardStartMode, wireGuardPoolUsableClients } from "./appShellDataHelpers";
import { newConnectionOfferCps } from "./acceptanceTask";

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
  monitoringRunSource,
  normalizedMonitoringNodes,
  publicMonitoringNodes,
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
  categrafReceiverUrlForCoordinator,
  resolvedCategrafReceiverUrl,
  categrafReceiverEndpoint,
  knownAgentForCategrafReceiver,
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
import type { AppShellJmxV5BaseControllerValue } from "./AppShellJmxV5BaseController";
import type { AppShellJmxV5SetupControllerValue } from "./AppShellJmxV5SetupController";

type AppShellJmxV5ExecutionControllerDependencies = Pick<
  AppShellJmxV5BaseControllerValue & AppShellJmxV5SetupControllerValue,
  | "view"
  | "model"
  | "setView"
  | "setRunDomain"
  | "runOrder"
  | "runEnabled"
  | "setExecutedControlScenarioIds"
  | "setRows"
  | "setSummaryRaw"
  | "summaryRaw"
  | "setRunAssessment"
  | "runAssessment"
  | "mixedLogDetailMode"
  | "setReportPreviewHtml"
  | "setRunning"
  | "running"
  | "setRunPhase"
  | "runPhase"
  | "setExecLog"
  | "setRemoteJobId"
  | "remoteJobId"
  | "setRemoteStatus"
  | "remoteStatus"
  | "setResultSource"
  | "resultSource"
  | "csvName"
  | "setElapsedSec"
  | "setLiveClockTick"
  | "setTargetDuration"
  | "setExecutionJobs"
  | "executionJobs"
  | "setTunnelJobs"
  | "tunnelJobs"
  | "setTunnelSummaries"
  | "setTunnelSamples"
  | "setShowTunnelResourceTrends"
  | "monitoringSnapshotRef"
  | "updateMonitoringSnapshot"
  | "monitoringHistorySummary"
  | "monitoringHistorySnapshot"
  | "resolveReportMonitoringSnapshot"
  | "selectedMonitoringNodeIds"
  | "monitoringAutoManagedRef"
  | "tunnelRunTokenRef"
  | "tunnelTerminalHandledTokenRef"
  | "tunnelCompletionBehaviorRef"
  | "setTunnelRunning"
  | "tunnelRunning"
  | "setTunnelPhase"
  | "setTunnelLog"
  | "setBusinessJobs"
  | "businessJobs"
  | "setBusinessSummaryRaw"
  | "businessSummaryRaw"
  | "setBusinessTrendPoints"
  | "businessTrendPoints"
  | "setBusinessRunning"
  | "businessRunning"
  | "setBusinessPhase"
  | "setBusinessLog"
  | "setBusinessJobId"
  | "wireGuardClientsJobs"
  | "setWireGuardClientsJobs"
  | "setWireGuardClientEvidenceRows"
  | "setWireGuardClientsRunning"
  | "wireGuardClientsRunning"
  | "setWireGuardClientsPhase"
  | "setWireGuardClientsLog"
  | "wireGuardObserveJobs"
  | "setWireGuardObserveJobs"
  | "setWireGuardObserveRunning"
  | "wireGuardObserveRunning"
  | "compositeRunning"
  | "setCompositeRunning"
  | "setCompositePhase"
  | "setCompositeLog"
  | "selectedRealBusinessFlowNode"
  | "setSelectedRealBusinessFlowNode"
  | "setHistory"
  | "history"
  | "historyCompareIds"
  | "setActiveHistoryId"
  | "activeHistoryId"
  | "setTrendPoints"
  | "setResultSubView"
  | "resultSubView"
  | "reportScope"
  | "setReportScope"
  | "reportDomainSelection"
  | "setReportDomainSelection"
  | "pollTimerRef"
  | "tunnelPollTimerRef"
  | "businessPollTimerRef"
  | "wireGuardClientsPollTimerRef"
  | "wireGuardObservePollTimerRef"
  | "finalPullTimersRef"
  | "executionJobsRef"
  | "tunnelJobsRef"
  | "businessJobsRef"
  | "businessRunGenerationRef"
	| "businessCompletionBehaviorRef"
  | "wireGuardClientsJobsRef"
  | "compositeRunningRef"
  | "businessStopRequestedRef"
  | "controlStopRequestedRef"
  | "businessAutoStoppedRef"
  | "businessTrendPointsRef"
  | "tunnelServerJobsRef"
  | "tunnelSamplesRef"
  | "trendPointsRef"
  | "activeHistoryIdRef"
  | "lastExecutionStatusKeyRef"
  | "lastTunnelStatusKeyRef"
  | "completionNoticeRef"
  | "lastTunnelSummaryKeyRef"
  | "lastWireGuardClientsLogKeyRef"
  | "wireGuardObserveAutoStartedRef"
  | "autoBusinessStartedRef"
  | "wireGuardHoldMonitoringRef"
  | "tunnelHoldMonitoringRef"
  | "wireGuardPoolHistoryIdRef"
  | "managerBase"
  | "activeEnvironment"
  | "csvInputSummary"
  | "getEffectiveCsvInput"
  | "csvPathForAgentTarget"
  | "proxyAgent"
  | "ensureMonitoringForWorkload"
  | "waitForMonitoringMetricReadiness"
  | "finalizeMonitoringForWorkload"
  | "businessJobApiPath"
  | "formatAgentRequestError"
  | "fetchAgentHealth"
  | "persistHistoryRecord"
  | "patchModel"
  | "controlLoadPlan"
  | "realBusinessUnifiedLoadPlan"
  | "clientExecutionCount"
  | "clientBusinessIntervalSec"
  | "clientBusinessValidationRounds"
  | "clientBusinessParallelism"
  | "wireGuardClientBusiness"
  | "pressureTestAgents"
  | "tunnelServerAgents"
  | "agentWeights"
  | "selectedAgents"
  | "wireGuardAgentWeights"
  | "wireGuardSelectedAgents"
  | "wireGuardSelectedWeightTotal"
  | "realBusinessFlowAssetMap"
  | "scenarioNames"
  | "controlLoadTotalDuration"
  | "phaseFromAllJobs"
  | "resolveExecutionTargets"
  | "createRunPayload"
  | "createTunnelPayload"
  | "businessSelectedScenarioIds"
  | "selectedBusinessScenarios"
  | "wireGuardBusinessScenarioIds"
  | "orderedWireGuardBusinessScenarios"
  | "wireGuardBusinessScenarios"
  | "createBusinessScenarioContent"
  | "businessStepWeightTotal"
  | "latestControlContextPath"
  | "generateWireGuardContexts"
  | "createBusinessPayload"
>;
type AppShellJmxV5ExecutionFutureDependencies = {
  [key: string]: any;
  runRows: ScenarioModel[];
  controlSelectedScenarioIds: string[];
  layeredRows: LayeredResultRow[];
  controlTrendPoints: TrendPoint[];
  tunnelDisplayRows: TunnelSampleRow[];
  wireGuardClientHealthRows: WireGuardClientHealthRow[];
  reportWireGuardClientRows: WireGuardClientHealthRow[];
  executionReadinessRows: ReadinessRow[];
  realBusinessReadinessRows: ReadinessRow[];
  renderReadinessAction: (value: string, row: ReadinessRow) => ReactNode;
  businessResultSourceDomain: string;
};

type WireGuardCapacityRun = {
  metric: "concurrent_connections" | "new_connections";
  clientCount: number;
  connectionsPerClient: number;
  totalConnections?: number;
  targetRps?: number;
  /** 并发保持连接的拨号发起速率（连接/秒，0=不限速）。用于抑制 SYN 突发。 */
  dialRps?: number;
  durationSec: number;
};

type WireGuardClientsBusinessStartOptions = {
  completionBehavior?: "result" | "stay";
  capacity?: WireGuardCapacityRun;
  historyId?: string;
};

let wireGuardClientsStartInFlight = false;
let wireGuardClientsPollInFlightPromise: Promise<void> | null = null;
// 启动补拉守卫：StrictMode 下 effect 双执行、或多次 controller 重建时只接一次。
let interruptedRunResumed = false;
// 控制层结束保护预算（计划时长+缓冲）：到点后借轮询 tick 自动停止，防止
// Agent 失联/卡死让任务永久停在“执行中”。
let controlDeadlineAtMs = 0;
let controlStopAttemptedAtMs = 0;
// 控制层执行日志镜像：功能性 setState 在外部拿不到合并结果，用镜像算出同一
// 份 next，append 时同步写入历史（恢复历史后执行日志不再空白）。
let execLogMirror: string[] = [];
// 控制层轮询在途锁：串行多任务时单轮可能远超轮询间隔，无锁会并发叠加、后写覆盖先写。
let controlPollInFlight = false;
let controlPollInFlightPromise: Promise<void> | null = null;

// Agent 的惊群重连风暴响应字段（wireguard_storm.go）。GUI 曾读 reconnected_clients /
// rto_ms（均不存在），导致"成功恢复 0、最大RTO 0ms"恒成立的错误结论。
type WireGuardStormItem = {
  label?: string;
  ok?: boolean;
  job_id?: string;
  total_clients?: number;
  triggered_clients?: number;
  trigger_failed?: number;
  trigger_duration_ms?: number;
  trigger_errors?: string[];
  recovered_clients?: number;
  recovery_rate_percent?: number;
  recovery_duration_ms?: number;
  max_recovery_ms?: number;
  avg_recovery_ms?: number;
  messages?: string[];
};
type WireGuardStormState = {
  total: number;
  triggered: number;
  triggerFailed: number;
  recovered: number;
  recoveryRate: number;
  maxRto: number;
  avgRto: number;
  triggerMs: number;
  recoveryMs: number;
  items: WireGuardStormItem[];
};

export function useAppShellJmxV5ExecutionController(dependencies: AppShellJmxV5ExecutionControllerDependencies, executionFutureDependencies: { current: AppShellJmxV5ExecutionFutureDependencies }) {
  const {
    view, model, setView, setRunDomain, runOrder, runEnabled,
    setExecutedControlScenarioIds, setRows, setSummaryRaw, summaryRaw, setRunAssessment,
    runAssessment, mixedLogDetailMode, setReportPreviewHtml, setRunning, running,
    setRunPhase, runPhase, setExecLog, setRemoteJobId, remoteJobId,
    setRemoteStatus, remoteStatus, setResultSource, resultSource, csvName,
    setElapsedSec, setLiveClockTick, setTargetDuration, setExecutionJobs, executionJobs,
    setTunnelJobs, tunnelJobs, setTunnelSummaries, setTunnelSamples, setShowTunnelResourceTrends,
    monitoringSnapshotRef, updateMonitoringSnapshot, monitoringHistorySummary, monitoringHistorySnapshot, resolveReportMonitoringSnapshot,
    selectedMonitoringNodeIds, monitoringAutoManagedRef, tunnelRunTokenRef, tunnelTerminalHandledTokenRef, tunnelCompletionBehaviorRef, setTunnelRunning,
    tunnelRunning, setTunnelPhase, setTunnelLog, setBusinessJobs, businessJobs,
    setBusinessSummaryRaw, businessSummaryRaw, setBusinessTrendPoints, businessTrendPoints, setBusinessRunning,
    businessRunning, setBusinessPhase, setBusinessLog, setBusinessJobId, wireGuardClientsJobs,
    setWireGuardClientsJobs, setWireGuardClientEvidenceRows, setWireGuardClientsRunning, wireGuardClientsRunning, setWireGuardClientsPhase,
    setWireGuardClientsLog, wireGuardObserveJobs, setWireGuardObserveJobs, setWireGuardObserveRunning, wireGuardObserveRunning,
    compositeRunning, setCompositeRunning, setCompositePhase, setCompositeLog, selectedRealBusinessFlowNode,
    setSelectedRealBusinessFlowNode, setHistory, history, historyCompareIds, setActiveHistoryId,
    activeHistoryId, setTrendPoints, setResultSubView, resultSubView, reportScope,
    setReportScope, reportDomainSelection, setReportDomainSelection, pollTimerRef, tunnelPollTimerRef,
    businessPollTimerRef, wireGuardClientsPollTimerRef, wireGuardObservePollTimerRef, finalPullTimersRef, executionJobsRef,
    tunnelJobsRef, businessJobsRef, businessRunGenerationRef, businessCompletionBehaviorRef, wireGuardClientsJobsRef, compositeRunningRef,
    businessStopRequestedRef, controlStopRequestedRef, businessAutoStoppedRef, businessTrendPointsRef, tunnelServerJobsRef,
    tunnelSamplesRef, trendPointsRef, activeHistoryIdRef, lastExecutionStatusKeyRef, lastTunnelStatusKeyRef,
    completionNoticeRef, lastTunnelSummaryKeyRef, lastWireGuardClientsLogKeyRef, wireGuardObserveAutoStartedRef, autoBusinessStartedRef,
    wireGuardHoldMonitoringRef, tunnelHoldMonitoringRef, wireGuardPoolHistoryIdRef,
    managerBase, activeEnvironment, csvInputSummary, getEffectiveCsvInput, csvPathForAgentTarget,
    proxyAgent, ensureMonitoringForWorkload, waitForMonitoringMetricReadiness, finalizeMonitoringForWorkload, businessJobApiPath, formatAgentRequestError,
    fetchAgentHealth, persistHistoryRecord, patchModel, controlLoadPlan, realBusinessUnifiedLoadPlan,
    clientExecutionCount, clientBusinessIntervalSec, clientBusinessValidationRounds, clientBusinessParallelism, wireGuardClientBusiness,
    pressureTestAgents, tunnelServerAgents, agentWeights, selectedAgents, wireGuardAgentWeights,
    wireGuardSelectedAgents, wireGuardSelectedWeightTotal, realBusinessFlowAssetMap, scenarioNames, controlLoadTotalDuration,
    phaseFromAllJobs, resolveExecutionTargets, createRunPayload, createTunnelPayload, businessSelectedScenarioIds,
    selectedBusinessScenarios, wireGuardBusinessScenarioIds, orderedWireGuardBusinessScenarios, wireGuardBusinessScenarios, createBusinessScenarioContent,
    businessStepWeightTotal, latestControlContextPath, generateWireGuardContexts, createBusinessPayload,
  } = dependencies;
  const wireGuardObserveJobsRef = useRef(wireGuardObserveJobs);
  wireGuardObserveJobsRef.current = wireGuardObserveJobs;
  const wireGuardObserveStartInFlightRef = useRef(false);
  const wireGuardPoolPollEpochRef = useRef(0);

  const stopTunnelServerJobs = async (reason: string) => {
    const jobs = tunnelServerJobsRef.current.filter((job) => job.jobId);
    if (!jobs.length) return;
    tunnelServerJobsRef.current = [];
    setTunnelLog((prev) => [...prev, `停止隧道 Server: ${reason}`].slice(-200));
    await Promise.allSettled(
      jobs.map((job) => proxyAgent(job.baseUrl, `/api/tunnel/iperf3/${job.jobId}/stop`, "POST"))
    );
  };

  const syncExecLog = (updater: (prev: string[]) => string[]) => {
    execLogMirror = updater(execLogMirror);
    setExecLog(execLogMirror);
  };

  const persistExecLog = () => {
    if (!activeHistoryIdRef.current) return;
    const updated = updateRunHistory(activeHistoryIdRef.current, { execLog: execLogMirror });
    if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
  };

  const appendExecLog = (lines: string[]) => {
    const clean = lines.filter(Boolean);
    if (!clean.length) return;
    syncExecLog((prev) => {
      const next = [...prev];
      for (const line of clean) {
        if (next[next.length - 1] !== line) next.push(line);
      }
      return next.slice(-300);
    });
    persistExecLog();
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
    const customBucketSec = Math.max(1, Number(model.run.remotePullSec || 5));
    const settled = await Promise.allSettled(timelineJobs.map(async (job) => {
      const file = await proxyAgent(job.baseUrl, `/api/run/${job.jobId}/file?name=timeline.csv`) as RemoteJobFileResponse;
      return parseControlTimelineCsv(file.content || "", customBucketSec, job.summary);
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
    const shouldAppendAggregateTrend = !jobs.every((job) => isTerminalJobStatus(job.status));
    const nextTrend = shouldAppendAggregateTrend
      ? appendTrendPoint(trendPointsRef.current, buildTrendPoint(parsedRows))
      : trendPointsRef.current;
    trendPointsRef.current = nextTrend;
    setTrendPoints(nextTrend);
    if (activeHistoryIdRef.current) {
      const phasePoll = source.startsWith("control-phase-");
      const allTerminal = jobs.every((job) => isTerminalJobStatus(job.status));
      const status = phaseFromJobsDuringPoll(jobs, phasePoll);
      const patch = {
        status,
        jobs,
        summary: merged,
        rows: parsedRows,
        trend: nextTrend,
			monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
			monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current),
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

  const fetchControlContextContent = async (jobs: ExecutionJob[]) => {
    const sourceJobs = jobs.filter((job) => job.status === "done" && job.jobId && job.baseUrl);
    if (!sourceJobs.length) throw new Error("没有可读取的已完成控制层任务");
    const contents: string[] = [];
    const paths: string[] = [];
    const warnings: string[] = [];
    const emptyJobs: string[] = [];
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
        } else {
          emptyJobs.push(sourceJob.label);
        }
      } catch (error) {
        warnings.push(`${sourceJob.label} 读取失败: ${(error as Error).message}`);
      }
    }
    if (!contents.length) {
      const failureDetails = sourceJobs.map((job) => {
        const summary = job.summary && typeof job.summary === "object" ? job.summary : {};
        const total = Number(summary.total_steps || 0);
        const failed = Number(summary.failed_steps || 0);
        const successful = Number(summary.successful_steps || 0);
        const messages = Object.entries(summary.error_msg_counter || {})
          .sort(([, left], [, right]) => Number(right) - Number(left))
          .slice(0, 1)
          .map(([message, count]) => `${message}（${count}次）`);
        if (total <= 0 && failed <= 0 && successful <= 0 && !messages.length) return "";
        return `${job.label}: total=${total}, failed=${failed}, success=${successful}${messages.length ? `，代表错误 ${messages[0]}` : ""}`;
      }).filter(Boolean);
      if (emptyJobs.length) {
        const reason = failureDetails.length ? `；任务统计：${failureDetails.join("；")}` : "";
        throw new Error(`自动读取 user_contexts.jsonl 失败：文件接口读取成功，但文件为空（${emptyJobs.join("、")}）。这通常表示控制层没有生成成功的用户上下文${reason}`);
      }
      throw new Error(`自动读取 user_contexts.jsonl 失败: ${warnings.join("；") || "没有可读取的上下文"}${failureDetails.length ? `；任务统计：${failureDetails.join("；")}` : ""}`);
    }
    const mergedContexts = mergeWireGuardContextContents(contents);
    const sourceTimes = sourceJobs
      .map((job) => Date.parse(job.finishedAt || job.startedAt || ""))
      .filter((value) => Number.isFinite(value));
    const updatedAt = sourceTimes.length ? new Date(Math.max(...sourceTimes)).toISOString() : new Date().toISOString();
    return { content: mergedContexts.content, path: paths[0] || latestControlContextPath(), sourceCount: contents.length, warnings, mergedContexts, updatedAt };
  };

  const autoLoadControlContextContent = async (jobs: ExecutionJob[]) => {
    let loaded: Awaited<ReturnType<typeof fetchControlContextContent>>;
    try {
      loaded = await fetchControlContextContent(jobs);
    } catch (error) {
      const detail = (error as Error).message;
      appendExecLog([
        `[WARN] ${detail}`,
        ...(/读取失败:.*\/api\/run\/.*\/file|HTTP 404.*file/i.test(detail) ? ["若文件接口返回 404，请确认远程 Agent 已更新到当前版本；当前版本支持 /api/run/{job}/file 读取任务输出。"] : [])
      ]);
      return;
    }
    const { content: mergedContent, path, sourceCount, warnings, mergedContexts, updatedAt } = loaded;
    const stats = summarizeWireGuardContextContent(mergedContent);
    patchModel({
      ...model,
      business: {
        ...model.business,
        contextContent: mergedContent,
        contextUpdatedAt: updatedAt,
        // The downloaded content is sent to every target Agent. Multiple Agent
        // output paths are display metadata, not a valid filesystem path.
        contextPath: path
      }
    });
    setBusinessLog((prev) => [
      ...prev,
      `已刷新控制层上下文缓存: ${displayPath(path)}`,
      `上下文摘要: ${stats.rows} 行，私钥 ${stats.uniquePrivateKeys} 个，公钥 ${stats.uniquePublicKeys} 个，allowIps ${stats.allowedIpCount} 个`,
      `allowIps样例: ${stats.allowedIps.slice(0, 20).join(", ") || "-"}`
    ].slice(-240));
    appendExecLog([
      `已刷新 ${sourceCount} 个 Agent 的 user_contexts.jsonl 缓存，客户端专项会使用本次控制层最新上下文。`,
      `上下文摘要: ${stats.rows} 行，私钥 ${stats.uniquePrivateKeys} 个，公钥 ${stats.uniquePublicKeys} 个，allowIps ${stats.allowedIpCount} 个`,
      `allowIps样例: ${stats.allowedIps.slice(0, 20).join(", ") || "-"}`
    ]);
    if (warnings.length) {
      appendExecLog(warnings.map((item) => `[WARN] ${item}`));
    }
    if (mergedContexts.duplicatePrivateKeys || mergedContexts.duplicatePublicKeys) {
      appendExecLog([
        `[WARN] 合并多 Agent 上下文时已探测 ${mergedContexts.skippedRows} 条重复身份记录（private_key: ${mergedContexts.duplicatePrivateKeys}，public_key: ${mergedContexts.duplicatePublicKeys}）。客户端专项将使用去重后的上下文。`
      ]);
    }
  };

  const evaluateBusinessAutoStop = (jobs: BusinessExecutionJob[], summary: any, runGeneration = businessRunGenerationRef.current) => {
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
      if (runGeneration !== businessRunGenerationRef.current) return;
      message.warning(`已按阈值自动停止业务层压测: ${reasons.join("；")}`);
      pollBusinessJobs(jobs, "business-auto-stop", runGeneration).catch((error) => {
        setBusinessLog((prev) => [...prev, `[ERR] 自动停止后拉取业务状态失败: ${(error as Error).message}`].slice(-240));
      });
    });
  };

  const showCompletionNotice = (domain: string, jobs: Array<{ jobId?: string; status: string }>, result: ResultSubView) => {
    // 如果当前正在目标验收页面，不应被控制层压测完成弹窗打断或强制跳转
    if (view === "acceptance" && result === "control") return;

    // 同一批任务的状态从 running 变为 done 不应重复弹出完成提示。
    const key = jobs.map((job) => job.jobId || "-").sort().join("|");
    if (!key || completionNoticeRef.current[domain] === key) return;
    completionNoticeRef.current[domain] = key;
    const statuses = jobs.map((job) => String(job.status || "").toLowerCase());
    const stopped = statuses.some((status) => ["stopped", "interrupted", "cancelled", "canceled"].includes(status));
    const failed = !stopped && statuses.some((status) => ["failed", "error"].includes(status));
    const title = stopped ? `${domain}已停止` : failed ? `${domain}已结束（有失败）` : `${domain}已完成`;
    const content = stopped
      ? "测试已停止，已归集当前已完成的结果，可前往对应专项查看。"
      : failed
        ? "测试已结束，但存在失败任务，可前往对应专项查看失败样本和诊断信息。"
        : "测试结果已归集，可前往对应专项查看图表、指标与结论。";
    const modal = stopped || failed ? Modal.warning : Modal.success;
    modal({
      title,
      content,
      okText: "查看测试结果",
      onOk: () => { setView("result"); setResultSubView(result); }
    });
  };

  const pollExecutionJobsInner = async (jobs: ExecutionJob[], source = "status") => {
    // 结束保护：任务在预算内没等到终态就借本轮 tick 自动停止（60s 节流重试）。
    if (controlDeadlineAtMs > 0 && Date.now() > controlDeadlineAtMs && executionJobsRef.current.some((job) => !isTerminalJobStatus(job.status))) {
      if (Date.now() - controlStopAttemptedAtMs > 60_000) {
        controlStopAttemptedAtMs = Date.now();
        appendExecLog(["[WARN] 已超过结束保护预算（计划时长 + 180s 尾部 + 轮询缓冲），自动停止控制层任务"]);
        void stopRunMature();
      }
    }
    const currentJobs = executionJobsRef.current.length ? executionJobsRef.current : jobs;
    const nextJobs: ExecutionJob[] = [];
    for (const job of currentJobs) {
      try {
        const data = await proxyAgent(job.baseUrl, `/api/run/${job.jobId}/status?log_tail=120`) as RemoteStatusResponse;
        nextJobs.push({
          ...job,
          status: data.status || job.status,
			startedAt: job.startedAt || data.started_at,
          finishedAt: normalizeFinishedAt(data.finished_at) || normalizeFinishedAt(job.finishedAt),
          error: data.error || "",
          command: data.command || job.command,
          outputDir: data.output_dir || job.outputDir,
          summary: data.summary || job.summary
        });
      } catch (e) {
        const detail = (e as Error).message;
        // 与业务/建池轮询同口径：反向通道抖动等瞬时错误不判失败，任务在 Agent
        // 侧照常执行，下一轮拿到真实终态即可自愈；连续失败计数只作提示。
        const fallback = transientPollingFallback(job, e, (attempt, reason) => `状态同步暂时中断（第 ${attempt} 次），控制层压测继续执行：${reason}`);
        if (fallback) {
          nextJobs.push({ ...job, ...fallback });
        } else if (isTerminalJobStatus(job.status)) {
          nextJobs.push(job);
        } else {
          nextJobs.push({ ...job, status: "failed", error: detail });
        }
      }
    }
    executionJobsRef.current = nextJobs;
    setExecutionJobs(nextJobs);
    setRemoteStatus(nextJobs.map((job) => `${job.label}:${job.status}`).join(" | "));
    const phasePoll = source.startsWith("control-phase-");
    const allTerminal = nextJobs.every((job) => isTerminalJobStatus(job.status));
    const nextPhase = phaseFromJobsDuringPoll(nextJobs, phasePoll);
    setRunPhase(nextPhase);
    if (activeHistoryIdRef.current) {
      const updated = updateRunHistory(activeHistoryIdRef.current, {
        status: nextPhase,
        jobs: nextJobs,
			monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
			monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current),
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
      monitoringAutoManagedRef.current = false;
      controlDeadlineAtMs = 0;
      setRunning(false);
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      // 任务状态已终态时立即提示；监控归档和结果补拉继续后台执行，不能阻塞完成反馈。
      showCompletionNotice("控制层压测", nextJobs, "control");
      try {
        await finalizeMonitoringForWorkload();
      } catch (error) {
        appendExecLog([`[WARN] 资源监控归档失败: ${(error as Error).message}`]);
      }
      const isFinalPull = source.startsWith("final");
      appendExecLog([
        `最终状态: ${nextJobs.map((job) => `${job.label}=${job.status}`).join(", ")}`,
        `结果来源: ${source}${summaryApplied ? "" : "，暂未获取到 summary"}`
      ]);
      await autoLoadControlContextContent(nextJobs);
      if (!isFinalPull) {
        scheduleFinalResultPulls(nextJobs);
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

  const pollExecutionJobs = async (jobs: ExecutionJob[], source = "status") => {
    // 终态补拉（final-*）必须排队等到在途轮询结束，否则会被直接丢弃而错过终态
    // summary；周期 tick 撞上在途轮询则跳过本轮，下个周期自然补上。
    while (controlPollInFlight) {
      if (!source.startsWith("final")) return;
      await controlPollInFlightPromise;
    }
    controlPollInFlight = true;
    const run = pollExecutionJobsInner(jobs, source).then(() => undefined) as Promise<void>;
    controlPollInFlightPromise = run;
    try {
      await run;
    } finally {
      controlPollInFlight = false;
      controlPollInFlightPromise = null;
    }
  };

  /**
   * 压测过程中接收速率/丢包率/Jitter 的唯一来源是 iperf3 服务端 console：
   * 客户端自己的 interval 只有发送侧 sum，`--get-server-output` 的回传要等测试
   * 结束才到。这里按轮询周期取一次服务端任务日志，取不到就按原样出图。
   *
   * 同一台 Server 上并发多条连接时 console 会交叉打印不同连接的行，无法归属到
   * 某一个客户端，因此只在单客户端压测时启用（终态汇总仍会补齐接收侧）。
   */
  const loadTunnelServerConsoleIntervals = async (activeClientJobs: TunnelExecutionJob[]): Promise<ServerIntervalStats[]> => {
    if (activeClientJobs.length !== 1) return [];
    const serverJob = tunnelServerJobsRef.current.find((job) =>
      job.jobId
      && !isTerminalJobStatus(job.status)
      // startTunnelTest 在 Manager 已持有 iperf lease 时会兜底成合成 ID，那个 ID
      // 在 Agent 上并不存在，轮询它只会拿到 404。
      && !job.jobId.startsWith("iperf-server-leased-")
    );
    if (!serverJob) return [];
    try {
      const status = await proxyAgent(serverJob.baseUrl, `/api/tunnel/iperf3/${encodeURIComponent(serverJob.jobId)}/status?log_tail=600`, "GET", undefined, 5000) as { logs?: string };
      return parseServerOutputIntervalList(String(status.logs || ""));
    } catch {
      return [];
    }
  };

  // 隧道内 TCP SYN 被丢弃（243 侧 SDP 网关对个别 peer 的数据面黑洞）时，握手探针
  // 与目标端口探测都可能恰好赶在黑洞翻转前后而通过，iperf3 连接却仍然超时。命中这种
  // 失败就排除当前命名空间换池重跑本档，而不是让整轮探测（尤其峰值探测要连跑十几档）断掉。
  const tunnelBlackholeNamespacesRef = useRef<string[]>([]);
  const tunnelBlackholeRetryRef = useRef<null | { attempt: number; run: (failedNamespace: string) => Promise<boolean> }>(null);
  const tunnelBlackholeRunIdRef = useRef<string>("");

  const pollTunnelJobs = async (jobs: TunnelExecutionJob[], source = "status", runToken = tunnelRunTokenRef.current) => {
    if (runToken !== tunnelRunTokenRef.current) return;
    const currentJobs = tunnelJobsRef.current.length ? tunnelJobsRef.current : jobs;
    // 与本轮状态查询并发取服务端 console，状态刷新不必为它多等一个来回。
    const serverConsolePromise = loadTunnelServerConsoleIntervals(
      currentJobs.filter((job) => job.jobId && !isTerminalJobStatus(job.status))
    );
    const nextJobs: TunnelExecutionJob[] = [];
    for (const job of currentJobs) {
      if (runToken !== tunnelRunTokenRef.current) return;
      if (!job.jobId) {
        nextJobs.push(job);
        continue;
      }
      try {
        const data = await proxyAgent(job.baseUrl, `/api/tunnel/iperf3/${job.jobId}/status?log_tail=120`) as RemoteStatusResponse;
        const summaryError = typeof data.summary?.error === "string" ? data.summary.error : "";
        const logText = typeof data.logs === "string" ? data.logs : "";
        const clientError = typeof data.iperf3_client_log === "string"
          ? data.iperf3_client_log.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).reduce((detail, line) => {
            try {
              const event = JSON.parse(line);
              return event?.event === "error" && typeof event.data === "string" ? event.data : detail;
            } catch {
              return detail;
            }
          }, "")
          : "";
        const logDetail = (logText || clientError)
          .split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-1)[0] || "";
        const errorDetail = data.error && /^exit status \d+$/i.test(data.error) && logDetail
          ? `${data.error}: ${logDetail}`
          : data.error || summaryError || logDetail || "";
        nextJobs.push({
          ...job,
          status: data.status || job.status,
			startedAt: data.started_at || job.startedAt,
          localStartedAtMs: job.localStartedAtMs || (job.startedAt ? new Date(job.startedAt).getTime() : Date.now()),
          finishedAt: normalizeFinishedAt(data.finished_at) || normalizeFinishedAt(job.finishedAt),
          error: errorDetail,
          command: data.command || job.command,
          summary: data.summary || job.summary,
          iperf3ClientLog: data.iperf3_client_log ?? job.iperf3ClientLog,
          iperf3ClientLogPath: data.iperf3_client_log_path ?? job.iperf3ClientLogPath,
          iperf3ClientLogTruncated: data.iperf3_client_log_truncated ?? job.iperf3ClientLogTruncated
        });
      } catch (error) {
        const detail = (error as Error).message;
        // 满吞吐压测时 Agent 被压满，状态请求可能排队到代理超时。判失败会把
        // 已经跑完的隧道任务回写成 failed，并在验收页弹出“连接测试返回异常”，
        // 所以与其余轮询同口径：瞬时错误保留现状，下一轮拿到真实终态自愈。
        const fallback = transientPollingFallback(job, error, (attempt, reason) => `状态同步暂时中断（第 ${attempt} 次），隧道压测继续执行：${reason}`);
        if (fallback) {
          nextJobs.push({ ...job, ...fallback });
        } else if (isTerminalJobStatus(job.status)) {
          nextJobs.push(job);
        } else {
          nextJobs.push({ ...job, status: "failed", error: detail });
        }
      }
    }
    if (runToken !== tunnelRunTokenRef.current) return;
    // 接收速率/丢包率/Jitter 只在服务端 console 里有，补齐后再进卡片与采样行；
    // 取不到时这里返回空数组，出图与改动前一致。
    const serverConsoleIntervals = await serverConsolePromise;
    const withServerConsole = (summary: TunnelSummary | null) =>
      summary ? applyServerConsoleToSummary(summary, serverConsoleIntervals, summary.intervalStart, summary.intervalEnd) : null;
    const nextSummaries = nextJobs
      .map((job) => withServerConsole(normalizeTunnelSummary(job.summary, job.label)))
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
    // 运行时观测严格跟随全局日志拉取周期，即便终态未变化也更新卡片数据。
    setTunnelJobs(nextJobs);
    setTunnelSummaries(nextSummaries);
    if (summaryChanged) {
      lastTunnelSummaryKeyRef.current = summaryKey;
    }
    // 每次日志轮询都记录一个采样点，即使本轮吞吐数值没有变化，样本数也应反映实际观测次数。
    if (nextSummaries.length) {
      const sampledAt = new Date().toISOString();
      const nextSampleRows = nextJobs.flatMap((job) => {
        const summary = withServerConsole(normalizeTunnelSummary(job.summary, job.label));
        if (!summary) return [];
        return buildTunnelSampleRows(job, summary, { sampledAt, terminal: isTerminalJobStatus(job.status), serverIntervals: serverConsoleIntervals }) as TunnelSampleRow[];
      });
      if (nextSampleRows.length) {
        const nextSamples = mergeTunnelSampleRows(tunnelSamplesRef.current, nextSampleRows as TunnelSampleRecord[]);
        tunnelSamplesRef.current = nextSamples;
        setTunnelSamples(nextSamples);
      }
    }
    const nextPhase = phaseFromAllJobs([], nextJobs);
    setTunnelPhase(nextPhase);
    if (activeHistoryIdRef.current) {
      const updated = updateRunHistory(activeHistoryIdRef.current, {
        status: nextPhase,
        tunnelJobs: nextJobs,
        tunnelSummaries: nextSummaries,
        tunnelSamples: tunnelSamplesRef.current,
			monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
			monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current),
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
      if (tunnelTerminalHandledTokenRef.current === runToken) return;
      const blackholeFailed = nextJobs.find((job) => job.status === "failed" && isTunnelConnectBlackholeError(job.error) && String(job.namespace || "").trim());
      if (blackholeFailed && tunnelBlackholeRetryRef.current) {
        // 本档整体作废并换池重跑：数据面黑洞不是「链路不可达」的定论——同一执行端的其他池
        // 此刻往往是通的。不换池的话，一次黑洞就会把整轮峰值探测/吞吐验收打断成不可判定。
        tunnelTerminalHandledTokenRef.current = runToken;
        if (tunnelPollTimerRef.current) {
          window.clearInterval(tunnelPollTimerRef.current);
          tunnelPollTimerRef.current = null;
        }
        setTunnelRunning(false);
        // 重跑要重新做握手 + 目标端口探测再起新任务，耗时几十秒；页面必须显示
        // 「正在换池重跑」，否则用户看到的是采样进度冻在 100% 的「正在采样」。
        setTunnelPhase("starting");
        const failedNamespace = String(blackholeFailed.namespace || "").trim();
        setTunnelLog((prev) => [...prev, "[RETRY] 命名空间 " + failedNamespace + " 隧道内连接被丢弃（SYN 无应答），已排除该池换池重跑本档：" + String(blackholeFailed.error || "").trim()].slice(-200));
        message.warning("命名空间 " + failedNamespace + " 隧道内连接被丢弃（SYN 无应答），正在排除该池换池重跑本档");
        tunnelBlackholeRetryRef.current.run(failedNamespace).then((ok) => {
          if (!ok) {
            // 重跑没起来时必须把页面落到终态，否则阶段永远停在「正在采样」。
            setTunnelPhase("failed");
            message.error("命名空间 " + failedNamespace + " 隧道内连接被丢弃，且换池重跑未能启动。请在「客户端专项」重建客户端池后再试。");
          }
        }).catch((error) => {
          setTunnelPhase("failed");
          message.error("隧道任务换池重跑失败：" + (error as Error).message);
        });
        return;
      }
      tunnelTerminalHandledTokenRef.current = runToken;
      setTunnelRunning(false);
      if (!tunnelHoldMonitoringRef.current) {
        monitoringAutoManagedRef.current = false;
        finalizeMonitoringForWorkload().catch((error) => {
          setTunnelLog((prev) => [...prev, `[WARN] 资源监控归档失败: ${(error as Error).message}`].slice(-200));
        });
      }
      if (tunnelPollTimerRef.current) {
        window.clearInterval(tunnelPollTimerRef.current);
        tunnelPollTimerRef.current = null;
      }
      if (tunnelServerJobsRef.current.length) {
        stopTunnelServerJobs("客户端任务已结束").catch((error) => {
          setTunnelLog((prev) => [...prev, `[WARN] 停止隧道 Server 失败: ${(error as Error).message}`].slice(-200));
        });
      }
      if (tunnelCompletionBehaviorRef.current === "result") {
        setView("result");
        setResultSubView("tunnel");
        if (nextJobs.every((job) => job.status === "failed")) {
          const firstError = nextJobs.find((job) => job.error)?.error || "iperf3 Client 启动后立即结束，请检查 Server 地址、端口和网络连通性";
          Modal.error({
            title: "网络链路专项执行失败",
            content: firstError,
            okText: "查看失败结果",
            onOk: () => { setView("result"); setResultSubView("tunnel"); }
          });
        } else {
          showCompletionNotice("网络链路专项", nextJobs, "tunnel");
        }
      }
      // 终态回包可能截断/迟到：1.5s、4s 各补拉一次只刷新数据，不重放终态副作用
      // （tunnelTerminalHandledTokenRef 已消费本 token，补拉自然跳过副作用）。
      [1500, 4000].forEach((delay, index) => {
        window.setTimeout(() => {
          if (tunnelRunTokenRef.current !== runToken) return;
          const current = tunnelJobsRef.current;
          if (!current.length || !current.every((job) => isTerminalJobStatus(job.status))) return;
          pollTunnelJobs(current, `tunnel-final-${index + 1}`, runToken).catch(() => undefined);
        }, delay);
      });
    }
  };

  const pollBusinessJobs = async (
    jobs: BusinessExecutionJob[],
    source = "status",
    runGeneration = businessRunGenerationRef.current
  ): Promise<boolean> => {
    if (runGeneration !== businessRunGenerationRef.current) return false;
    const currentJobs = businessJobsRef.current.length ? businessJobsRef.current : jobs;
    const nextJobs: BusinessExecutionJob[] = [];
    for (const job of currentJobs) {
      if (runGeneration !== businessRunGenerationRef.current) return false;
      try {
        const path = `${businessJobApiPath(job, "status")}?log_tail=120`;
        const data = await proxyAgent(job.baseUrl, path) as RemoteStatusResponse;
        if (runGeneration !== businessRunGenerationRef.current) return false;
        const summary = data.summary || job.summary;
        const reportedStatus = data.status || job.status;
        const guardedCompletion = guardWireGuardLoadCompletion(job, reportedStatus, summary, data.finished_at);
        const totalRequests = Number(summary?.total_requests || 0);
        const successfulRequests = Number(summary?.successful_count || 0);
        // Older Agents could report a completed namespace job even when every
        // business request failed. Treat that result as failed at the manager
        // boundary as well, so stale Agents cannot publish a false success.
        const allNamespaceRequestsFailed = job.strategy === "wireguard_namespace"
          && reportedStatus === "done"
          && totalRequests > 0
          && successfulRequests === 0;
        const failureSample = Array.isArray(summary?.failure_samples) ? summary.failure_samples[0] : null;
        const allFailedError = allNamespaceRequestsFailed
          ? `客户端业务验证的 ${totalRequests} 个请求全部失败${failureSample?.error_msg ? `：${failureSample.error_msg}` : "；请查看失败样本"}`
          : "";
        nextJobs.push({
          ...job,
                        status: allNamespaceRequestsFailed ? "failed" : guardedCompletion.status,
                        startedAt: job.startedAt || data.started_at,
          finishedAt: normalizeFinishedAt(data.finished_at) || normalizeFinishedAt(job.finishedAt),
          error: data.error || allFailedError || guardedCompletion.error,
          statusSyncFailures: 0,
          command: data.command || job.command,
          outputDir: data.output_dir || job.outputDir,
          summary
        });
      } catch (error) {
        if (runGeneration !== businessRunGenerationRef.current) return false;
        const detail = (error as Error).message;
        const fallback = transientPollingFallback(job, error, (attempt, reason) => `状态同步暂时中断（第 ${attempt} 次），业务任务继续运行并等待 Agent 重连：${reason}`);
        if (fallback) {
          nextJobs.push({ ...job, ...fallback });
        } else if (isTerminalJobStatus(job.status)) {
          nextJobs.push(job);
        } else {
          nextJobs.push({ ...job, status: "failed", error: detail });
        }
      }
    }
    if (runGeneration !== businessRunGenerationRef.current) return false;
    businessJobsRef.current = nextJobs;
    setBusinessJobs(nextJobs);
    const phasePoll = source.startsWith("business-phase-");
    const allTerminal = nextJobs.every((job) => isTerminalJobStatus(job.status));
	// 客户端池验证只有一个阶段；收到所有 namespace 终态即可完成，无需等阶段收尾再查询一次。
	const completeImmediately = allTerminal && (!phasePoll || nextJobs.some((job) => job.strategy === "wireguard_namespace"));
    setBusinessPhase(completeImmediately ? phaseFromJobs(nextJobs) : "running");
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
      evaluateBusinessAutoStop(nextJobs, merged, runGeneration);
      const historyId = activeHistoryIdRef.current;
      if (historyId) {
        const status = phaseFromJobs(nextJobs);
        const updated = updateRunHistory(historyId, {
			status: completeImmediately ? status : "running",
          businessJobs: nextJobs,
			businessSummary: merged,
			businessTrend: nextBusinessTrend,
			monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
			monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current),
			finishedAt: completeImmediately ? new Date().toISOString() : undefined,
          error: nextJobs.find((job) => job.error)?.error
        });
        if (updated) {
          await upsertManagerHistory(managerBase, updated).catch(() => undefined);
          if (runGeneration !== businessRunGenerationRef.current) return false;
          setHistory(listRunHistory());
        }
      }
    } else {
      const firstSummary = nextJobs.find((job) => job.summary)?.summary;
      if (firstSummary) setBusinessSummaryRaw(firstSummary);
    }
    if (runGeneration !== businessRunGenerationRef.current) return false;
    setBusinessLog((prev) => [
      ...prev,
      ...nextJobs.map((job) => `[${job.label}] ${job.status}${job.error ? ` | ${job.error}` : ""}`),
      `结果来源: ${source}${nextJobs.some((job) => job.summary) ? "，已获取业务层 summary" : "，等待业务层 summary"}`
    ].slice(-240));
	if (completeImmediately) {
      if (runGeneration !== businessRunGenerationRef.current) return false;
      const runHistoryId = activeHistoryIdRef.current;
      const completedResult = nextJobs.some((job) => job.strategy === "wireguard_namespace") ? "wireguard" : "business";
      setBusinessRunning(false);
		const completionBehavior = businessCompletionBehaviorRef.current;
		if (completionBehavior === "result") {
			// 已收到所有终态后先反馈完成，资源监控归档不应让用户额外等待。
			showCompletionNotice(completedResult === "wireguard" ? "客户端池业务压测" : "业务层压测", nextJobs, completedResult);
		}
      try {
        // Archive before opening the result page so the resource panel is
        // attached to the just-finished specialty rather than appearing late.
        if (completionBehavior === "result") {
          monitoringAutoManagedRef.current = false;
          await finalizeMonitoringForWorkload(runHistoryId);
        }
      } catch (error) {
        setBusinessLog((prev) => [...prev, `[WARN] 资源监控归档失败: ${(error as Error).message}`].slice(-240));
      }
      if (runGeneration !== businessRunGenerationRef.current) return false;
      if (businessPollTimerRef.current) {
        window.clearInterval(businessPollTimerRef.current);
        businessPollTimerRef.current = null;
      }
		if (completionBehavior === "result") {
			setView("result");
			setResultSubView(completedResult);
		}
    }
    return true;
  };

  // 五个专项共用 activeHistoryIdRef 单槽历史：任意时刻只允许一个专项在跑，
  // 否则各轮轮询会把结果写进对方的历史记录，原记录永远停在 running。
  const otherSpecialtyRunning = (exclude: "control" | "business" | "tunnel" | "composite" | "wireguard") => {
    const busy: string[] = [];
    if (exclude !== "control" && running) busy.push("控制层压测");
    if (exclude !== "business" && businessRunning) busy.push("业务层压测");
    if (exclude !== "tunnel" && tunnelRunning) busy.push("网络链路专项");
    if (exclude !== "composite" && compositeRunning) busy.push("真实业务场景");
    if (exclude !== "wireguard" && wireGuardClientsRunning) busy.push("客户端池创建");
    return busy;
  };
  const warnOtherSpecialtyBusy = (busy: string[]) => {
    if (!busy.length) return false;
    message.warning(`已有任务正在执行：${busy.join("、")}。请先停止或等待其结束，避免历史记录互相覆盖。`);
    return true;
  };

  const startBusinessTest = async () => {
    if (warnOtherSpecialtyBusy(otherSpecialtyRunning("business"))) return;
    if (businessRunning) {
      message.warning("业务层压测正在执行中，请先停止或等待其结束");
      return;
    }
		businessCompletionBehaviorRef.current = "result";
    if (!model.business.enabled) {
      message.warning("请先开启业务层访问测试开关");
      return;
    }
    if (!model.business.interfaces.length || !model.business.scenarios.length) {
      message.error("请先配置业务接口和业务场景");
      return;
    }
    const businessConfigError = validateBusinessConfiguration({
      interfaces: model.business.interfaces,
      scenarios: model.business.scenarios,
      selectedScenarioIds: businessSelectedScenarioIds
    });
    if (businessConfigError) {
      message.error(businessConfigError);
      return;
    }
    const invalidWeightedScenario = selectedBusinessScenarios.find((scenario) => scenario.mode === "weighted_random" && businessStepWeightTotal(scenario.steps || []) !== 100);
    if (invalidWeightedScenario) {
      message.error(`业务场景「${invalidWeightedScenario.name}」接口权重合计必须为 100%`);
      return;
    }
    const runGeneration = ++businessRunGenerationRef.current;
    const monitoringHistoryId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
    activeHistoryIdRef.current = monitoringHistoryId;
    // 先落运行态再 await：启动守卫基于 state，await 窗口内双击会重复建任务/历史。
    setBusinessPhase("starting");
    setBusinessRunning(true);
    if (!(await ensureMonitoringForWorkload(monitoringHistoryId))) {
      setBusinessRunning(false);
      setBusinessPhase("idle");
      activeHistoryIdRef.current = "";
      return;
    }
    if (runGeneration !== businessRunGenerationRef.current) return;
    setBusinessJobs([]);
    setBusinessSummaryRaw(null);
	businessJobsRef.current = [];
	businessTrendPointsRef.current = [];
	setBusinessTrendPoints([]);
	businessStopRequestedRef.current = false;
	businessAutoStoppedRef.current = false;
    setBusinessTrendPoints([]);
    businessJobsRef.current = [];
    businessTrendPointsRef.current = [];
    businessStopRequestedRef.current = false;
    businessAutoStoppedRef.current = false;
    setBusinessLog([`开始业务层压测 ${new Date().toLocaleString()}`]);
    try {
      const targets = await resolveExecutionTargets();
      if (runGeneration !== businessRunGenerationRef.current) return;
      if (model.run.remoteEnabled && (targets.some((target) => target.weight <= 0) || targets.reduce((acc, item) => acc + item.weight, 0) !== 100)) {
        throw new Error("远程 Agent 分压比例必须合计 100%，且每个已选 Agent 比例需要大于 0");
      }
      const contextContentForRun = (model.business.contextContent || "").trim();
      const phases = buildBusinessLoadPhases(model.business, businessSelectedScenarioIds);
      // A direct business-access run must not inherit a previous control or
      // WireGuard-client task.  Mixing them makes the result source, charts,
      // and monitoring archive point to the wrong specialty.
      const historyId = monitoringHistoryId;
      const historyRecord: RunHistoryRecord = {
        id: historyId,
        name: `业务层压测 ${new Date().toLocaleString()}`,
        status: "running",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: model.run.remoteEnabled ? "remote" : "local",
        domain: "business",
        scenarioIds: [],
        scenarioNames: selectedBusinessScenarios.map((item) => item.name),
        run: { ...model.run, concurrency: model.business.concurrency, durationSec: phases.reduce((acc, item) => acc + item.durationSec, 0) },
        jobs: [],
        businessJobs: [],
		rows: [],
		trend: [],
		monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
		monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current)
      };
      await persistHistoryRecord(historyRecord);
      if (runGeneration !== businessRunGenerationRef.current) return;
      setActiveHistoryId(historyId);
      activeHistoryIdRef.current = historyId;
      setBusinessPhase("running");
      setBusinessLog((prev) => [
        ...prev,
        `执行端: ${targets.map((target) => `${target.label}(weight=${target.weight})`).join(", ")}`,
        `负载模型: ${model.business.loadProfile || "fixed"}，阶段: ${phases.map((phase) => `${phase.name}/${phase.concurrency}/${phase.duration}`).join(" -> ")}`,
        `上下文来源: ${contextContentForRun ? "已上传上下文内容" : "未使用上下文（普通业务访问压测）"}`,
        `实际执行业务场景: ${selectedBusinessScenarios.map((item) => `${item.name}(${item.id}, weight=${item.weight})`).join(" -> ")}`,
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`
      ]);
      message.success("已启动业务层压测");
      let allJobs: BusinessExecutionJob[] = [];
      for (const phase of phases) {
        if (businessStopRequestedRef.current) break;
        const allocations = splitConcurrency(phase.concurrency, targets.map((target) => target.weight));
        const phaseJobs: BusinessExecutionJob[] = [];
        setBusinessLog((prev) => [...prev, `启动业务阶段 ${phase.name}: 并发=${phase.concurrency}，时长=${phase.duration}，TPS=${phase.rps || "不限速"}，场景=${scenarioNames(phase.scenarioIds, "business")}`].slice(-240));
        for (let i = 0; i < targets.length; i += 1) {
          const target = targets[i];
          const allocation = allocations[i] || 0;
          if (allocation <= 0) continue;
          const payload = createBusinessPayload(allocation, {
            durationSec: phase.durationSec,
            rps: phase.rps,
            contextContent: contextContentForRun,
            contextPath: "",
            scenarioIds: phase.scenarioIds,
            scenarioAssignments: phase.scenarioAssignments,
            loadPlan: { model: "fixed", targetConcurrency: allocation, rampUpSec: 0, holdSec: phase.durationSec }
          });
          let data: RemoteStartResponse;
          try {
            data = await proxyAgent(target.baseUrl, "/api/business/start", "POST", payload, undefined, `business-${historyId}-${target.baseUrl}`) as RemoteStartResponse;
            if (runGeneration !== businessRunGenerationRef.current) return;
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
            startedAt: new Date().toISOString(),
            command: data.command,
            concurrency: allocation,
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
        if (!await pollBusinessJobs(businessJobsRef.current, `business-phase-${phase.name}-start`, runGeneration)) return;
        while (!businessStopRequestedRef.current) {
          await sleep(Math.max(1000, Number(model.run.remotePullSec || 1) * 1000));
          if (!await pollBusinessJobs(businessJobsRef.current, `business-phase-${phase.name}`, runGeneration)) return;
          const currentById = new Map(businessJobsRef.current.map((job) => [job.jobId, job]));
          const phaseDone = phaseJobs.every((job) => isTerminalJobStatus(currentById.get(job.jobId)?.status || job.status));
          if (phaseDone) break;
        }
        allJobs = businessJobsRef.current;
        setBusinessLog((prev) => [...prev, `业务阶段 ${phase.name} 结束: ${phaseJobs.map((job) => `${job.label}=${new Map(businessJobsRef.current.map((item) => [item.jobId, item.status])).get(job.jobId) || job.status}`).join(", ")}`].slice(-240));
      }
      if (businessStopRequestedRef.current) {
        if (!await pollBusinessJobs(businessJobsRef.current, "business-stop-final", runGeneration)) return;
      } else {
        if (!await pollBusinessJobs(businessJobsRef.current, "business-final", runGeneration)) return;
      }
    } catch (error) {
      if (runGeneration !== businessRunGenerationRef.current) return;
      setBusinessRunning(false);
      setBusinessPhase("failed");
      const historyId = activeHistoryIdRef.current;
      if (historyId) {
        const updated = updateRunHistory(historyId, {
          status: "failed",
          error: (error as Error).message,
          finishedAt: new Date().toISOString()
        });
        if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
      }
      if (businessPollTimerRef.current) {
        window.clearInterval(businessPollTimerRef.current);
        businessPollTimerRef.current = null;
      }
      setBusinessLog((prev) => [...prev, `[ERR] 启动失败: ${(error as Error).message}`].slice(-240));
      message.error((error as Error).message);
      setHistory(listRunHistory());
    }
  };

  const stopBusinessTest = async () => {
    if (!businessRunning && !businessJobsRef.current.length) return;
    const runGeneration = businessRunGenerationRef.current;
    businessStopRequestedRef.current = true;
    setBusinessPhase("stopping");
    try {
      await Promise.all(businessJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, businessJobApiPath(job, "stop"), "POST")));
      if (runGeneration !== businessRunGenerationRef.current) return;
      setBusinessLog((prev) => [...prev, `触发停止: ${new Date().toLocaleString()}`].slice(-240));
      await pollBusinessJobs(businessJobsRef.current, "stop-status", runGeneration);
    } catch (error) {
      if (runGeneration !== businessRunGenerationRef.current) return;
      setBusinessPhase("failed");
      message.error(`停止业务层压测失败: ${(error as Error).message}`);
    }
  };

  const wireGuardContextSourcePath = () => model.business.contextPath.trim() || latestControlContextPath();
  const wireGuardContextAgeMs = model.business.contextUpdatedAt ? Date.now() - Date.parse(model.business.contextUpdatedAt) : Number.POSITIVE_INFINITY;
  const wireGuardContextAgeMinutes = Number.isFinite(wireGuardContextAgeMs) && wireGuardContextAgeMs >= 0 ? Math.floor(wireGuardContextAgeMs / 60_000) : null;
  const wireGuardContextStats = useMemo(
    () => model.business.contextContent?.trim() ? summarizeWireGuardContextContent(model.business.contextContent) : null,
    [model.business.contextContent]
  );
  const wireGuardClientAgentPlan = useMemo(() => {
    const targets = wireGuardSelectedAgents.filter((agent) => agent.status === "online");
    const clientTotal = Math.max(1, Number(model.wireguardClientSim.clientCount || 1));
    const activeTargets = targets.slice(0, Math.max(1, clientTotal));
    const targetWeights = activeTargets.map((target) => clampPercent(wireGuardAgentWeights[target.id] || 0));
    const totalWeight = targetWeights.reduce((sum, w) => sum + w, 0);
    const hasValidCustomWeights = totalWeight === 100 && targetWeights.every((w) => w > 0);
    const effectiveWeights = hasValidCustomWeights ? targetWeights : activeTargets.map(() => 1);
    const allocations = splitConcurrency(clientTotal, effectiveWeights);
    let offset = 0;
    return activeTargets.map((agent, index) => {
      const count = allocations[index] || 0;
      if (count <= 0) return null;
      const start = offset;
      offset += count;
      return {
        key: agent.id,
        agent,
        label: agentDisplayName(agent),
        weight: effectiveWeights[index],
        clientCount: count,
        contextStart: start,
        contextEnd: start + count - 1,
        contextRange: `${start + 1}-${start + count}`
      };
    }).filter((item): item is NonNullable<typeof item> => Boolean(item));
  }, [model.wireguardClientSim.clientCount, wireGuardAgentWeights, wireGuardSelectedAgents]);
  const wireGuardBusinessConfiguredPlanSec = useMemo(() => {
    const mode = model.wireguardClientSim.businessRunMode || "validation";
    if (mode === "load") {
      return Math.max(5, Number(model.wireguardClientSim.loadDurationSec || 60));
    }
    const timeoutSec = Math.max(1, Number(model.wireguardClientSim.probeTimeoutSec || wireGuardClientBusiness.timeoutSec || 3));
    const perClientSec = Math.max(timeoutSec, (clientBusinessValidationRounds - 1) * clientBusinessIntervalSec + timeoutSec);
    const capacities = wireGuardClientAgentPlan.map((item) => Math.max(1, item.clientCount));
    const allocations = capacities.length
      ? splitConcurrencyExactly(clientExecutionCount, capacities)
      : [clientExecutionCount];
    const longestNodeSec = allocations.reduce((longest, clients) => (
      Math.max(longest, Math.ceil(Math.max(0, clients) / clientBusinessParallelism) * perClientSec)
    ), 0);
    return Math.max(perClientSec, longestNodeSec);
  }, [clientBusinessIntervalSec, clientBusinessParallelism, clientBusinessValidationRounds, clientExecutionCount, model.wireguardClientSim.businessRunMode, model.wireguardClientSim.loadDurationSec, model.wireguardClientSim.probeTimeoutSec, wireGuardClientAgentPlan, wireGuardClientBusiness.timeoutSec]);
  const currentResultTaskLabel = useMemo(() => {
    const record = history.find((item) => item.id === activeHistoryId);
    const source = record || {
      jobs: executionJobs,
      businessJobs,
      wireGuardClientsJobs,
      tunnelJobs
    };
    const ids = resultSubView === "control"
      ? (source.jobs || []).map((job) => `控制层 ${job.jobId}`)
      : resultSubView === "business" || resultSubView === "wireguard"
        ? (source.businessJobs || []).map((job) => `${resultSubView === "wireguard" ? "客户端业务" : "业务层"} ${job.label}:${job.jobId}`)
        : resultSubView === "tunnel"
          ? (source.tunnelJobs || []).map((job) => `隧道 ${job.jobId}`)
          : [];
    if (ids.length) return ids.join(" | ");
    if (activeHistoryId) return `历史任务 ${activeHistoryId}`;
    return resultSource || "暂无任务";
  }, [activeHistoryId, businessJobs, executionJobs, history, resultSource, resultSubView, tunnelJobs, wireGuardClientsJobs]);

  const pollWireGuardClientsJobs = async (jobs: WireGuardClientsExecutionJob[], source = "status") => {
    if (wireGuardClientsPollInFlightPromise) return wireGuardClientsPollInFlightPromise;
    const pollEpoch = wireGuardPoolPollEpochRef.current;
    const poll = (async () => {
      try {
        const currentJobs = wireGuardClientsJobsRef.current.length ? wireGuardClientsJobsRef.current : jobs;
        if (!currentJobs.length) return;
        const settledJobs = await Promise.all(currentJobs.map(async (job) => {
          try {
            const [data, pools] = await Promise.all([
              proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/status?log_tail=20`, "GET", undefined, 45_000) as Promise<RemoteStatusResponse>,
              fetchWireGuardPoolAssets(job.baseUrl).catch(() => [] as Awaited<ReturnType<typeof fetchWireGuardPoolAssets>>)
            ]);
            const poolSnapshot = pools.find((pool) => String(pool.clients_job_id || "") === job.jobId);
            const aliveClients = Number(poolSnapshot?.alive_clients || 0);
            const nextJob: WireGuardClientsExecutionJob = {
              ...job,
              status: data.status || job.status,
              error: data.error || "",
              command: data.command || job.command,
              outputDir: data.output_dir || job.outputDir,
              summary: data.summary || job.summary,
              poolSnapshot
            };
            if (aliveClients > 0) {
              const previousSummary = (data.summary || job.summary || {}) as Record<string, unknown>;
              nextJob.summary = {
                ...previousSummary,
                created_clients: Math.max(
                  Number(previousSummary.created_clients || 0) || 0,
                  Number(poolSnapshot?.client_count || 0) || 0,
                  aliveClients
                ),
                ready_clients: Math.max(
                  Number(previousSummary.ready_clients || 0) || 0,
                  Number(poolSnapshot?.ready_clients || 0) || 0
                ),
                alive_clients: aliveClients
              };
            }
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
            return nextJob;
          } catch (error) {
            const detail = (error as Error).message;
            const fallback = transientPollingFallback(job, error, (attempt, reason) => `状态同步暂时中断（第 ${attempt} 次），客户端池继续创建：${reason}`);
            if (fallback) return { ...job, ...fallback };
            if (isTerminalJobStatus(job.status)) return job;
            return { ...job, status: "failed", error: detail };
          }
        }));
        const nextJobs = settledJobs as WireGuardClientsExecutionJob[];
        if (pollEpoch !== wireGuardPoolPollEpochRef.current) return;
        wireGuardClientsJobsRef.current = nextJobs;
        setWireGuardClientsJobs(nextJobs);
        const phase = phaseFromJobs(nextJobs as any);
        setWireGuardClientsPhase(phase);
        const allTerminal = nextJobs.every((job) => isTerminalJobStatus(job.status));
        const prevPhase = phaseFromJobs(currentJobs as any);
        const phaseChanged = phase !== prevPhase;
        if (activeHistoryIdRef.current && (allTerminal || phaseChanged)) {
          const updated = updateRunHistory(activeHistoryIdRef.current, {
            status: phase,
            wireGuardClientsJobs: nextJobs,
            monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
            monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current),
            finishedAt: allTerminal ? new Date().toISOString() : undefined,
            error: nextJobs.find((job) => job.error)?.error
          });
          if (updated) {
            upsertManagerHistory(managerBase, updated).catch(() => undefined);
            setHistory(listRunHistory());
          }
        }
        if (nextJobs.length && nextJobs.every((job) => isTerminalJobStatus(job.status))) {
          const allDone = nextJobs.every((job) => job.status === "done");
          setWireGuardClientsRunning(false);
          const becameTerminal = currentJobs.some((job) => !isTerminalJobStatus(job.status));
          if (becameTerminal && (!allDone || !wireGuardHoldMonitoringRef.current)) {
            monitoringAutoManagedRef.current = false;
            try {
              await finalizeMonitoringForWorkload(wireGuardPoolHistoryIdRef.current || undefined);
            } catch (error) {
              setWireGuardClientsLog((prev) => [...prev, `[WARN] 资源监控归档失败: ${(error as Error).message}`].slice(-260));
            }
          }
          if (wireGuardClientsPollTimerRef.current) {
            window.clearInterval(wireGuardClientsPollTimerRef.current);
            wireGuardClientsPollTimerRef.current = null;
          }
          if (nextJobs.every((job) => job.status === "done") && Number(model.wireguardClientSim.tokenRefreshSec || 0) > 0 && !wireGuardObserveAutoStartedRef.current) {
            wireGuardObserveAutoStartedRef.current = true;
            setWireGuardClientsLog((prev) => [...prev, "客户端池创建完成，已自动启动在线观测与 Token 续存。"].slice(-260));
            startWireGuardObserve().catch(() => {
              wireGuardObserveAutoStartedRef.current = false;
            });
          }
        }
      } finally {
        wireGuardClientsPollInFlightPromise = null;
      }
    })();
    wireGuardClientsPollInFlightPromise = poll;
    return poll;
  };

  const startWireGuardClients = async (override?: {
    forceEnable?: boolean;
    clientCount?: number;
    selectedAgentIds?: string[];
    tokenRefreshSec?: number;
    contextContent?: string;
    contextUpdatedAt?: string;
    scenarioId?: string;
    scenarioContent?: string;
    rampUpSec?: number;
    historyId?: string;
    holdMonitoring?: boolean;
  }): Promise<boolean> => {
    if (wireGuardClientsStartInFlight || wireGuardClientsRunning) return true;
    if (warnOtherSpecialtyBusy(otherSpecialtyRunning("wireguard"))) return false;
    wireGuardClientsStartInFlight = true;
    wireGuardPoolPollEpochRef.current += 1;
    try {
    const isEnabled = override?.forceEnable ? true : model.wireguardClientSim.enabled;
    if (!isEnabled) {
      message.error("请先启用 WireGuard 客户端验证配置");
		return false;
    }
    if (!model.run.remoteEnabled) {
      message.error("WireGuard 客户端创建需要远程 Linux Agent，请先开启远程模式并选择 Agent");
		return false;
    }
    const effectiveAgentIds = override?.selectedAgentIds?.length
      ? override.selectedAgentIds
      : (wireGuardSelectedAgents.map((a) => a.id).length ? wireGuardSelectedAgents.map((a) => a.id) : model.run.selectedAgentIds || []);
    const targets = pressureTestAgents
      .filter((agent) => effectiveAgentIds.includes(agent.id) && agent.status === "online");
    if (!targets.length) {
      message.error("WireGuard 客户端创建需要至少选择 1 个在线 Linux Agent");
		return false;
    }
    const notReady = targets.filter((agent) => !agent.namespace_mode);
    if (notReady.length) {
      message.error(notReady.map((agent) => `${agentDisplayName(agent)} 多WG未就绪：${agent.capability_status?.wireguard_namespace?.error || "请在终端管理检测 WireGuard 命令、内核模块与权限"}`).join("；"));
		return false;
    }
    if (targets.length > 1 && !override?.selectedAgentIds && (wireGuardSelectedWeightTotal !== 100 || targets.some((agent) => clampPercent(wireGuardAgentWeights[agent.id] || 0) <= 0))) {
      message.error("多 Agent 创建客户端池时，请在客户端池中配置分配比例，要求选中 Agent 权重均大于 0 且合计 100%");
		return false;
    }

    const effectiveClientCount = Math.max(1, Number(override?.clientCount || model.wireguardClientSim.clientCount || 1));
    const activeTargets = targets.slice(0, Math.max(1, effectiveClientCount));
    const targetWeights = activeTargets.map((target) => clampPercent(wireGuardAgentWeights[target.id] || 0));
    const totalWeight = targetWeights.reduce((sum, w) => sum + w, 0);
    const hasValidCustomWeights = !override?.selectedAgentIds && totalWeight === 100 && targetWeights.every((w) => w > 0);
    const effectiveWeights = hasValidCustomWeights ? targetWeights : activeTargets.map(() => 1);
    const allocations = splitConcurrency(effectiveClientCount, effectiveWeights);

    // 上下文来源先于模式决策：缓存不可用时先自动补上下文（与验收页阶段一生成同款），
    // 补不上再走流式兜底，最后才落严格校验——手动建池不再要求先到「上下文」页单独生成。
    const rawContextContent = override?.contextContent !== undefined
      ? override.contextContent
      : model.business.contextContent;
    const configuredControllerHost = String(
      model.tunnel?.controllerHost?.trim()
      || activeEnvironment.controllerHost
      || model.run.host
      || ""
    ).trim();
    const configuredControllerPort = Number(
      model.tunnel?.controllerPort
      || activeEnvironment.controllerPort
      || model.run.port
      || 60001
    );
    // Whitespace-only context is treated as missing so the Agent never sees an empty materialize input.
    let effectiveContextContent = normalizeWireGuardContextContentInput(rawContextContent);
    let effectiveContextUpdatedAt = override?.contextUpdatedAt !== undefined
      ? override.contextUpdatedAt
      : model.business.contextUpdatedAt;
    const contextUsable = () => isWireGuardContextUsable({
      content: effectiveContextContent,
      updatedAt: effectiveContextUpdatedAt,
      requiredRows: effectiveClientCount,
      maxAgeMs: WIREGUARD_CONTEXT_MAX_AGE_MS
    });

    const { explicitScenarioId, explicitScenarioContent, wantsStreaming: explicitWantsStreaming } = resolveWireGuardStartMode(override);
    let wantsStreaming = explicitWantsStreaming;
    let streamingFallbackScenarioId = "";
    if (!wantsStreaming && !contextUsable()) {
      if (generateWireGuardContexts) {
        message.info(`缓存上下文不可用，先自动生成 ${effectiveClientCount} 条上下文，再继续创建客户端池…`);
        const generated = await generateWireGuardContexts(effectiveClientCount);
        const generatedContent = normalizeWireGuardContextContentInput(generated.contextContent);
        if (generated.ok && generatedContent) {
          effectiveContextContent = generatedContent;
          effectiveContextUpdatedAt = new Date().toISOString();
        }
      }
      if (!contextUsable()) {
        streamingFallbackScenarioId = pickWireGuardStreamingScenarioId({
          scenarios: model.scenarios,
          preferredId: model.wireguardClientSim.contextControlScenarioId,
          keyStrategy: model.run.wireGuardKeyStrategy
        });
        if (streamingFallbackScenarioId) wantsStreaming = true;
      }
    }
    const selectedScenario = explicitScenarioId
      ? model.scenarios.find((s) => s.id === explicitScenarioId)
      : (wantsStreaming
        ? (model.scenarios.find((s) => s.id === (streamingFallbackScenarioId || model.wireguardClientSim.contextControlScenarioId)) || model.scenarios[0])
        : undefined);
    const isStreamingOnboarding = Boolean(selectedScenario && wantsStreaming);
    if (isStreamingOnboarding) {
      const outdated = targets.filter((target) => !semanticVersionAtLeast(String(target.version || ""), EXPECTED_AGENT_VERSION));
      if (outdated.length) {
        message.error(`流式流水上线需要 Agent ${EXPECTED_AGENT_VERSION} 及以上版本，当前 ${outdated.map((agent) => `${agentDisplayName(agent)}=版本${agent.version || "未知"}`).join("、")} 过旧会报 context input failed: empty input。请先在终端管理更新 Agent 后重试。`);
        return false;
      }
    }

    let scenarioContent = "";
    let streamingCsv = "";

    if (isStreamingOnboarding && selectedScenario) {
      scenarioContent = String(explicitScenarioContent || buildScenarioContent(model, [selectedScenario.id], { [selectedScenario.id]: true }, { includePhases: false })).trim();
      const streamingCsvInput = getEffectiveCsvInput(model.environment.csvPath || model.run.csvPath);
      // 路径模式：CSV 内容在 Agent 侧，GUI 拿不到内容是预期行为。此时绝不能像以前
      // 那样用「环境默认账号」合成两列 CSV 内联下发——那会把 Agent 上真实的用户池
      // 替换成默认账号，所有登录被风控拒绝（biz_1112B0201），池子建出来 0 客户端，
      // 而任务还会被标成成功。口径与增量扩容（F6-1）保持一致：路径模式只发
      // csv_path，让 Agent 读自己那份真实用户池。
      const streamingCsvPath = String(streamingCsvInput.path || model.environment.csvPath || model.run.csvPath || "").trim();
      streamingCsv = String(streamingCsvInput.content || "");
      if (!streamingCsv.trim() && !streamingCsvPath) {
        // 只有既没有内容也没有执行端路径时，才允许用默认账号兜底（未配置 CSV 的
        // 临时调试场景）；一旦配置了 CSV 路径，就以 Agent 上的用户池为准。
        const fallbackUser = model.tunnel?.username?.trim() || model.environment?.defaultUsername?.trim() || "test_user_01";
        const fallbackPass = model.tunnel?.password?.trim() || model.environment?.defaultPassword?.trim() || "123456";
        streamingCsv = `username,password\n${fallbackUser},${fallbackPass}\n`;
      }
      if (!scenarioContent || (!streamingCsv.trim() && !streamingCsvPath)) {
        message.error("流式流水上线缺少场景内容或 CSV 用户，无法启动 WireGuard 客户端池。请先配置控制层场景与 CSV。");
        return false;
      }
      if (streamingCsv.trim()) {
        streamingCsv = buildStreamingOnboardingCsv(streamingCsv, effectiveClientCount);
      }
    }

    const contextPath = wireGuardContextSourcePath();
    if (!isStreamingOnboarding) {
      if (!effectiveContextContent && !contextPath) {
        message.error("请先生成控制层上下文 user_contexts.jsonl，或填写/上传上下文文件");
        return false;
      }
      if (!effectiveContextContent && model.run.remoteEnabled) {
        message.error("远程 Linux Agent 需要 GUI 已缓存的 user_contexts.jsonl 内容。请先执行控制层专项测试刷新上下文。");
        return false;
      }
      const currentContextAgeMs = effectiveContextUpdatedAt ? Date.now() - Date.parse(effectiveContextUpdatedAt) : Number.POSITIVE_INFINITY;
      if (effectiveContextContent && (!Number.isFinite(currentContextAgeMs) || currentContextAgeMs < 0 || currentContextAgeMs > WIREGUARD_CONTEXT_MAX_AGE_MS)) {
        message.error("当前 user_contexts.jsonl 已超过 20 分钟或没有生成时间，登录 Token 可能已过期。请重新生成/刷新控制层上下文后再创建客户端池。");
        return false;
      }
      if ((model.run.wireGuardKeyStrategy || "per_user") !== "per_user") {
        message.error("创建客户端专项池需要控制层公钥策略使用“按用户/devId生成”，请切换后重新生成 user_contexts.jsonl。");
        return false;
      }
    }
    const contextContent = effectiveContextContent;
    if (!isStreamingOnboarding && contextContent) {
      const validationError = validateWireGuardContextContent(contextContent);
      if (validationError) {
        message.error(validationError);
        return false;
      }
    }
    const stats = contextContent ? summarizeWireGuardContextContent(contextContent) : null;
    const contextLines = contextContent ? splitWireGuardContextLines(contextContent) : [];

    let offset = 0;
    const plan = activeTargets.map((agent, index) => {
      const count = allocations[index] || 0;
      if (count <= 0) return null;
      const start = offset;
      offset += count;
      return {
        key: agent.id,
        agent,
        label: agentDisplayName(agent),
        weight: effectiveWeights[index],
        clientCount: count,
        contextStart: start,
        contextEnd: start + count - 1,
        contextRange: `${start + 1}-${start + count}`
      };
    }).filter((item): item is NonNullable<typeof item> => Boolean(item));

    if (!plan.length) {
      message.error("客户端专项需要至少一个在线 Agent");
		return false;
    }
    if (!isStreamingOnboarding && contextContent && contextLines.length < effectiveClientCount) {
      message.error(`当前上下文只有 ${contextLines.length} 行，不足以创建 ${effectiveClientCount} 个客户端，请重新跑控制层生成更多用户上下文。`);
		return false;
    }
    const historyId = override?.historyId
      || `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
    activeHistoryIdRef.current = historyId;
    wireGuardPoolHistoryIdRef.current = historyId;
    wireGuardHoldMonitoringRef.current = override?.holdMonitoring !== false;
    if (!(await ensureMonitoringForWorkload(historyId))) return false;
    setWireGuardClientsRunning(true);
    setWireGuardClientsPhase("starting");
    lastWireGuardClientsLogKeyRef.current = {};
    wireGuardObserveAutoStartedRef.current = false;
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
        const payload: any = {
          client_count: item.clientCount,
          csv_start_row: item.contextStart,
          namespace_prefix: plan.length > 1 ? `${model.wireguardClientSim.namespacePrefix}-${i + 1}` : model.wireguardClientSim.namespacePrefix,
          wireguard_interface_prefix: model.wireguardClientSim.wireguardInterfacePrefix,
          cleanup_policy: "manual",
          cleanup_existing: true,
		  capacity_initial_clients: model.wireguardClientSim.capacityEnabled ? Math.min(item.clientCount, Math.max(1, Number(model.wireguardClientSim.capacityInitialClients || 1))) : 0,
		  capacity_step_clients: model.wireguardClientSim.capacityEnabled ? Math.min(item.clientCount, Math.max(1, Number(model.wireguardClientSim.capacityStepClients || 1))) : 0,
		  capacity_hold_sec: model.wireguardClientSim.capacityEnabled ? Math.max(0, Number(model.wireguardClientSim.capacityHoldSec || 0)) : 0,
		  capacity_min_ready_rate: model.wireguardClientSim.capacityEnabled ? Math.min(1, Math.max(0.01, Number(model.wireguardClientSim.capacityMinReadyRate || 95) / 100)) : 0,
		  capacity_max_failure_rate: model.wireguardClientSim.capacityEnabled ? Math.min(1, Math.max(0, Number(model.wireguardClientSim.capacityMaxFailureRate || 0) / 100)) : 0,
          weak_network_ratio: model.wireguardClientSim.weakNetworkEnabled ? Math.min(1, Math.max(0, Number(model.wireguardClientSim.weakNetworkRatio || 10) / 100)) : 0,
          weak_network_delay_ms: model.wireguardClientSim.weakNetworkEnabled ? Math.max(0, Number(model.wireguardClientSim.weakNetworkDelayMs || 0)) : 0,
          weak_network_jitter_ms: model.wireguardClientSim.weakNetworkEnabled ? Math.max(0, Number(model.wireguardClientSim.weakNetworkJitterMs || 0)) : 0,
          weak_network_loss_percent: model.wireguardClientSim.weakNetworkEnabled ? Math.min(100, Math.max(0, Number(model.wireguardClientSim.weakNetworkLossPercent || 0))) : 0,
          weak_network_rate_kbps: model.wireguardClientSim.weakNetworkEnabled ? Math.max(0, Number(model.wireguardClientSim.weakNetworkRateKbps || 0)) : 0,
          token_refresh_sec: Math.max(0, Number(override?.tokenRefreshSec || model.wireguardClientSim.tokenRefreshSec || 0)),
          insecure_tls: Boolean(wireGuardClientBusiness.insecureTLS),
          pool_ttl_hours: Math.min(24, Math.max(0.25, Number(model.wireguardClientSim.poolTTLHours || 2)))
        };
        if (isStreamingOnboarding) {
          const shardCsv = streamingCsv;
          // 与控制层下发同一套口径：先问 Agent 是否已经持有这份用户池（SHA 比对），
          // 命中就只发 csv_path，不再把几十 MB 的 CSV 重新推一遍反向隧道；改写过
          // （补行/追加 devId）或用户换了池导致 SHA 不同，仍然照旧内联推送。
          const streamingCsvInput = getEffectiveCsvInput(model.environment.csvPath || model.run.csvPath);
          const streamingCsvPath = csvPathForAgentTarget(streamingCsvInput.path || model.environment.csvPath || model.run.csvPath, target.base_url);
          if (!scenarioContent.trim() || (!String(shardCsv || "").trim() && !String(streamingCsvPath || "").trim())) {
            message.error("流式流水上线 payload 缺少 scenario_content，且既无 csv_content 也无执行端可读 csv_path，已阻止发送。请检查场景与 CSV 配置。");
            return false;
          }
          payload.scenario_content = scenarioContent;
          const streamingDispatch = await resolveCsvDispatch({
            proxyAgent,
            baseUrl: target.base_url,
            content: shardCsv,
            path: streamingCsvPath
          });
          if (streamingDispatch.content) {
            payload.csv_content = streamingDispatch.content;
            payload.csv_name = streamingCsvInput.displayName || csvName || "users.csv";
          } else {
            payload.csv_path = streamingDispatch.path;
          }
          payload.ramp_up_sec = override?.rampUpSec ?? 30;
          payload.control_host = configuredControllerHost;
          payload.control_port = configuredControllerPort;
          payload.control_public_key = model.run.publicKey;
          payload.control_peer_public_key = model.run.wireGuardPeerPublicKey;
          payload.control_endpoint = model.run.wireGuardEndpoint;
          payload.control_key_strategy = model.run.wireGuardKeyStrategy || "per_user";
          payload.control_insecure_tls = Boolean(model.run.insecure);
          payload.control_timeout_sec = 15;
        } else {
          const sendContext = String(slicedContext || contextContent || "").trim()
            ? (slicedContext || contextContent)
            : "";
          if (!sendContext && !String(contextPath || "").trim()) {
            message.error("客户端池启动请求缺少 context_content/context_path，已阻止发送空上下文。");
            return false;
          }
          payload.context_content = sendContext;
          payload.context_name = `user_contexts-${i + 1}.jsonl`;
          payload.context_path = sendContext ? "" : contextPath;
        }
        const data = await proxyAgent(target.base_url, "/api/wireguard/clients/start", "POST", payload, undefined, `wg-clients-${activeHistoryIdRef.current || "adhoc"}-${i}`) as RemoteStartResponse;
        if (!data.job_id) throw new Error(`${item.label} 未返回 WireGuard 客户端任务ID`);
        jobs.push({
          kind: "wireguard_clients",
          agentId: target.id,
          label: item.label,
          baseUrl: target.base_url,
          jobId: data.job_id,
          status: data.status || "running",
			startedAt: new Date().toISOString(),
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
      const historyRecord: RunHistoryRecord = {
        id: historyId,
        name: `客户端池 ${model.wireguardClientSim.clientCount}客户端/${plan.length}Agent ${new Date().toLocaleString()}`,
        status: "running",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: "remote",
        domain: "wireguard",
        scenarioIds: [],
        scenarioNames: ["客户端专项"],
        run: { ...model.run, concurrency: model.wireguardClientSim.clientCount },
        jobs: [],
		wireGuardClientsJobs: jobs,
		wireGuardClientHealthRows: [],
		rows: [],
		trend: [],
		monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
		monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current)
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
		return true;
    } catch (error) {
      setWireGuardClientsRunning(false);
      setWireGuardClientsPhase("failed");
      setWireGuardClientsLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
      message.error((error as Error).message);
		return false;
    }
    } finally {
      wireGuardClientsStartInFlight = false;
    }
  };

  // 增量扩容：池子已经活着但规模不够时，只把差额补进同一个池任务，
  // 已在线的客户端一个都不动（不重建、不重新登录）。pool 任务复用原
  // jobId，GUI 的轮询/观测/Token 续存都继续挂在同一个任务上。
  const topUpWireGuardClients = async (override?: {
    clientCount?: number;
    usableClientsByJob?: Record<string, number>;
    selectedAgentIds?: string[];
    streaming?: boolean;
    scenarioId?: string;
    tokenRefreshSec?: number;
    historyId?: string;
    holdMonitoring?: boolean;
  }): Promise<boolean> => {
    const jobs = wireGuardClientsJobsRef.current.slice();
    if (wireGuardClientsRunning || wireGuardClientsStartInFlight) {
      message.warning("客户端池任务正在运行中，请等待本轮结束再扩容");
      return false;
    }
    const targetClients = Math.max(1, Number(override?.clientCount || model.wireguardClientSim.clientCount || 1));
    const poolClientsOf = (job: WireGuardClientsExecutionJob) => {
      const fromSummary = Array.isArray(job.summary?.clients) ? job.summary.clients.length : 0;
      return Math.max(fromSummary, Number(job.summary?.created_clients || 0) || 0, Number(job.plannedClients || 0) || 0);
    };
    const selectedIds = override?.selectedAgentIds || model.wireguardClientSim.selectedAgentIds || jobs.map((job) => job.agentId);
    const selectedAgents = pressureTestAgents.filter((agent) => selectedIds.includes(agent.id));
    if (!selectedAgents.length || selectedAgents.some((agent) => agent.status !== "online" || !agent.namespace_mode)) {
      message.error("所选客户端 Agent 必须全部在线且支持 WireGuard 命名空间");
      return false;
    }
    const configuredWeights = selectedAgents.map((agent) => Math.max(0, Number(wireGuardAgentWeights[agent.id]) || 0));
    const validWeights = configuredWeights.every((weight) => weight > 0) && configuredWeights.reduce((sum, weight) => sum + weight, 0) === 100;
    const allocation = planWireGuardPoolAllocation({
      targetClients,
      agents: selectedAgents.map((agent, index) => ({ id: agent.id, weight: validWeights ? configuredWeights[index] : 1 })),
      pools: jobs.map((job) => ({ agentId: job.agentId, jobId: job.jobId, clients: poolClientsOf(job), usableClients: override?.usableClientsByJob?.[job.jobId] ?? wireGuardPoolUsableClients(job, executionFutureDependencies.current.wireGuardClientHealthRows), contextEnd: Math.max(Number(job.contextEnd) || 0, Number(job.poolSnapshot?.context_end) || 0) }))
    });
    const active = allocation.filter((item) => item.missingClients > 0).map((item) => {
      const agent = selectedAgents.find((agent) => agent.id === item.agentId)!;
      const oldJob = jobs.find((job) => job.jobId === item.jobId);
      const job: WireGuardClientsExecutionJob = oldJob || { kind: "wireguard_clients", agentId: agent.id, label: agentDisplayName(agent), baseUrl: agent.base_url, jobId: "", status: "starting" };
      return { job, target: item.poolTargetClients, existing: oldJob ? poolClientsOf(oldJob) : 0, missing: item.missingClients, csvStartRow: item.csvStartRow, contextEnd: item.contextEnd };
    });
    if (!active.length) {
      message.info("客户端池规模已满足，无需扩容");
      return true;
    }
    wireGuardPoolPollEpochRef.current += 1;
    // 新客户端接在所有旧客户端之后：contextEnd 是该任务已消耗的全局行数
    //（1-based 闭区间末位），新行从它的下一行开始，Agent 侧再按同一偏移
    // 决定命名空间序号，避免和在线客户端撞名。
    // The Agent records how many onboarding rows this pool has consumed in
    // pool_meta.json (context_end). That value is authoritative: the local
    // contextEnd can lag behind (or a stale poll snapshot can rewind it), and
    // slicing from a rewound offset re-authenticates users that are already
    // online. Per-user WireGuard keys then collide and the pool stalls on
    // "duplicates private_key". Continue from the furthest known cursor so both
    // the CSV padding and the Agent slice cover genuinely new rows.
    const requiredRows = Math.max(...active.map((item) => item.contextEnd));
    const contextContent = normalizeWireGuardContextContentInput(model.business.contextContent);
    const useStreaming = override?.streaming === true || !isWireGuardContextUsable({
      content: contextContent,
      updatedAt: model.business.contextUpdatedAt,
      requiredRows
    });
    let scenarioContent = "";
    let streamingCsv = "";
    if (useStreaming) {
      const scenarioId = String(override?.scenarioId || model.wireguardClientSim.contextControlScenarioId || "").trim();
      const scenario = model.scenarios.find((item) => item.id === scenarioId);
      if (!scenario) {
        message.error("增量扩容缺少上线编排场景，请先选择控制层登录/策略场景");
        return false;
      }
      scenarioContent = buildScenarioContent(model, [scenario.id], { [scenario.id]: true }, { includePhases: false }).trim();
      if (!scenarioContent) {
        message.error("上线编排场景内容为空，已阻止扩容");
        return false;
      }
      const csvInput = getEffectiveCsvInput(model.environment.csvPath || model.run.csvPath);
      streamingCsv = buildStreamingOnboardingCsv(String(csvInput.content || ""), requiredRows);
      // 路径模式：内容在 Agent 侧，payload 本来就支持 csv_path + csv_start_row，
      // 不能因为 GUI 没有内容就断言“缺少 CSV 用户”。
      if (!streamingCsv.trim() && !String(csvInput.path || "").trim()) {
        message.error("增量扩容缺少 CSV 用户（既无 CSV 内容也无执行端可读路径），无法补齐客户端池");
        return false;
      }
    } else {
      const contextRows = splitWireGuardContextLines(contextContent).length;
      if (contextRows < requiredRows) {
        message.error(`缓存上下文只有 ${contextRows} 行，不足以把池扩到 ${targetClients}（需要 ${requiredRows} 行）。请重新生成上下文，或改用流式上线补齐。`);
        return false;
      }
    }
    // 扩池是业务验收的前置阶段，不能在扩容完成时归档整轮监控。
    wireGuardHoldMonitoringRef.current = override?.holdMonitoring !== false;
    wireGuardPoolHistoryIdRef.current = override?.historyId || activeHistoryIdRef.current || "";
    setWireGuardClientsLog((prev) => [
      ...prev,
      `===== 客户端池增量扩容 ${new Date().toLocaleString()} =====`,
      ...active.map((item) => `${item.job.label}: ${item.existing} -> ${item.target}（补 ${item.missing}，上下文第 ${item.csvStartRow + 1}-${item.contextEnd} 行）`),
    ]);
    try {
      const updated = new Map<string, WireGuardClientsExecutionJob>();
      const addedJobs: WireGuardClientsExecutionJob[] = [];
      let addedTotal = 0;
      for (let i = 0; i < active.length; i++) {
        const item = active[i];
        const payload: any = {
          client_count: item.target,
          csv_start_row: item.csvStartRow,
          namespace_prefix: `${model.wireguardClientSim.namespacePrefix}-${item.job.agentId.slice(-8)}`,
          wireguard_interface_prefix: model.wireguardClientSim.wireguardInterfacePrefix,
          cleanup_policy: "manual",
          cleanup_existing: false,
          token_refresh_sec: Math.max(0, Number(override?.tokenRefreshSec ?? model.wireguardClientSim.tokenRefreshSec ?? 0)),
          insecure_tls: Boolean(wireGuardClientBusiness.insecureTLS),
          pool_ttl_hours: Math.min(24, Math.max(0.25, Number(model.wireguardClientSim.poolTTLHours || 2)))
        };
        if (useStreaming) {
          payload.scenario_content = scenarioContent;
          const csvInput = getEffectiveCsvInput(model.environment.csvPath || model.run.csvPath);
          // 与建池同一口径：Agent 已持有这份用户池（SHA 匹配）就只发路径 +
          // 起始行号，不把几十 MB 的 CSV 再推一遍反向隧道。
          const dispatch = await resolveCsvDispatch({
            proxyAgent,
            baseUrl: item.job.baseUrl,
            content: streamingCsv,
            path: csvPathForAgentTarget(csvInput.path || model.environment.csvPath || model.run.csvPath, item.job.baseUrl)
          });
          if (dispatch.content) {
            payload.csv_content = dispatch.content;
            payload.csv_name = csvInput.displayName || "users.csv";
          } else {
            payload.csv_path = dispatch.path;
          }
          payload.ramp_up_sec = 30;
          payload.control_host = model.run.host;
          payload.control_port = Number(model.run.port || 60001);
          payload.control_public_key = model.run.publicKey;
          payload.control_peer_public_key = model.run.wireGuardPeerPublicKey;
          payload.control_endpoint = model.run.wireGuardEndpoint;
          payload.control_key_strategy = model.run.wireGuardKeyStrategy || "per_user";
          payload.control_insecure_tls = Boolean(model.run.insecure);
          payload.control_timeout_sec = 15;
        } else {
          payload.context_content = sliceWireGuardContextContent(contextContent, item.csvStartRow, item.missing);
          payload.context_name = `user_contexts-topup-${i + 1}.jsonl`;
          payload.context_path = "";
        }
        const path = item.job.jobId ? `/api/wireguard/clients/${item.job.jobId}/topup` : "/api/wireguard/clients/start";
        const data = await proxyAgent(item.job.baseUrl, path, "POST", payload, undefined, `wg-pool-expand-${override?.historyId || activeHistoryIdRef.current}-${item.job.agentId}-${item.contextEnd}`) as RemoteStartResponse;
        if (!data.job_id) throw new Error(`${item.job.label} 增量扩容未返回任务ID`);
        const nextJob: WireGuardClientsExecutionJob = { ...item.job, jobId: data.job_id, plannedClients: item.target, status: data.status || "running", contextStart: item.job.contextStart || item.csvStartRow + 1, contextEnd: item.contextEnd };
        if (item.job.jobId) updated.set(item.job.jobId, nextJob);
        else addedJobs.push(nextJob);
        addedTotal += item.missing;
      }
      // 本次扩容从 contextEnd 之后切走了 missing 行，先把偏移推进到本次请求的
      // 末尾；等池任务回报后下面再用 Agent 池元数据里的权威值覆盖。
      const nextJobs = [...jobs.map((job) => updated.get(job.jobId) || job), ...addedJobs];
      wireGuardClientsJobsRef.current = nextJobs;
      setWireGuardClientsJobs(nextJobs);
      setWireGuardClientsRunning(true);
      setWireGuardClientsPhase("running");
      lastWireGuardClientsLogKeyRef.current = {};
      wireGuardObserveAutoStartedRef.current = false;
      if (wireGuardClientsPollTimerRef.current) window.clearInterval(wireGuardClientsPollTimerRef.current);
      wireGuardClientsPollTimerRef.current = window.setInterval(() => {
        pollWireGuardClientsJobs(wireGuardClientsJobsRef.current).catch((error) => {
          setWireGuardClientsLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
        });
      }, Math.max(1, model.run.remotePullSec) * 1000);
      await pollWireGuardClientsJobs(nextJobs, "topup");
      // contextEnd 是这条池任务已经消耗掉的上下文/CSV 行数（1-based 闭区间末位）。
      // 之前扩容只改 plannedClients、不动 contextEnd，于是下一次扩容仍从同一行切片，
      // 把池里已经在线的用户重新认证一遍。控制层按用户/devId 派生 WireGuard 私钥，
      // 重复用户必然撞出 "duplicates private_key"，池就卡在中间规模再也长不上去，
      // 页面表现为「扩容后卡住不动、随后报错」。
      // 行数偏移必须以 Agent 池元数据（context_end）为准，不能按"池里几个客户端"
      // 反推：用预生成上下文建池时两者并不相等，反推会把偏移推过头、跳过没用过的行。
      const syncedJobs = wireGuardClientsJobsRef.current.map((job) => {
        if (!updated.has(job.jobId) && !addedJobs.some((added) => added.jobId === job.jobId)) return job;
        // 池元数据已经落地时以它为准（扩容中途有客户端建失败时，实际消耗行数
        // 会小于请求差额）；还没落地就保留上面按请求推进的乐观值，避免退回旧偏移。
        return {
          ...job,
          contextEnd: advanceWireGuardContextEnd({
            currentContextEnd: Number(job.contextEnd || 0),
            addedClients: 0,
            agentContextEnd: Number(job.poolSnapshot?.context_end || 0) || 0,
          }),
        };
      });
      wireGuardClientsJobsRef.current = syncedJobs;
      setWireGuardClientsJobs(syncedJobs);
      const historyId = override?.historyId || activeHistoryIdRef.current;
      if (historyId) {
        updateRunHistory(historyId, {
          status: "running",
          updatedAt: new Date().toISOString(),
          wireGuardClientsJobs: syncedJobs
        });
      }
      message.success(`客户端池增量扩容已启动：新增 ${addedTotal} 个客户端，池规模 ${targetClients}`);
      return true;
    } catch (error) {
      setWireGuardClientsRunning(false);
      setWireGuardClientsLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
      message.error(`客户端池增量扩容失败: ${(error as Error).message}`);
      return false;
    }
  };

  const stopWireGuardClients = async () => {
    if (!wireGuardClientsJobsRef.current.length) return;
    setWireGuardClientsPhase("stopping");
    await Promise.allSettled(wireGuardClientsJobsRef.current.map((job) => proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/stop`, "POST")));
    await pollWireGuardClientsJobs(wireGuardClientsJobsRef.current, "stop-status");
  };

  // Pool assets live on the Agent (pool_meta.json), keyed by clients job id.
  // Reuse touches the pool to refresh LastUsedAt so the TTL sweeper keeps it.
  const fetchWireGuardPoolAssets = async (baseUrl: string, options?: { strict?: boolean }): Promise<Array<{ pool_id?: string; clients_job_id?: string; namespace_prefix?: string; client_count?: number; ready_clients?: number; alive_clients?: number; expired?: boolean; ttl_hours?: number; last_used_at?: string; created_at?: string; context_start?: number; context_end?: number }>> => {
    try {
      const data = await proxyAgent(baseUrl, "/api/wireguard/pools", "GET") as { pools?: Array<{ pool_id?: string; clients_job_id?: string; namespace_prefix?: string; client_count?: number; ready_clients?: number; alive_clients?: number; expired?: boolean; ttl_hours?: number; last_used_at?: string; created_at?: string; context_start?: number; context_end?: number }> };
      return Array.isArray(data?.pools) ? data.pools : [];
    } catch (error) {
      if (options?.strict) throw error;
      return [];
    }
  };

  // Cross-session pool discovery: the pool assets live on the Agent (pool_meta.json),
  // so a freshly opened page can recover them instead of rebuilding. Discovered
  // pools become normal job entries (status done, summary from the asset) so the
  // existing reuse/top-up planning works unchanged.
  const discoverWireGuardPoolJobs = async (): Promise<number> => {
    const agentIds = model.wireguardClientSim?.selectedAgentIds?.length
      ? model.wireguardClientSim.selectedAgentIds
      : model.run?.selectedAgentIds || [];
    const targets = (pressureTestAgents || []).filter((a) => agentIds.includes(a.id) && a.status === "online" && a.base_url);
    if (!targets.length) return 0;
    const discovered: WireGuardClientsExecutionJob[] = [];
    for (const agent of targets) {
      const pools = await fetchWireGuardPoolAssets(agent.base_url, { strict: true });
      for (const pool of pools) {
        if (pool.expired || Number(pool.alive_clients || 0) <= 0) continue;
        const jobId = String(pool.clients_job_id || "").trim();
        if (!jobId) continue;
        const clientCount = Number(pool.client_count || 0);
        if (clientCount <= 0) continue;
        const readyClients = Number(pool.ready_clients || 0);
        const contextEnd = Number((pool as any).context_end || 0);
        const contextStart = Number((pool as any).context_start || 0);
        // 恢复的池必须按 Agent 上真实存在的命名空间前缀合成客户端行（Agent 的
        // poolScopedNamespacePrefix 会给每个池加 jobID 哈希后缀）。否则新会话里
        // 健康行是空的，隧道/在线验收会退回过时的 `${namespacePrefix}-001` 兜底，
        // 拼出一个并不存在的命名空间，任务直接失败。
        const nsPrefix = String(pool.namespace_prefix || "").trim();
        const discoveredClients = nsPrefix
          ? Array.from({ length: clientCount }, (_, i) => {
              const index = i + 1;
              const namespace = `${nsPrefix}-${String(index).padStart(3, "0")}`;
              const alive = index <= Number(pool.alive_clients || 0);
              return {
                index,
                namespace,
                interface: `wg-sdp${index}`,
                ready: alive && index <= readyClients,
                namespace_exists: alive,
                interface_exists: alive,
              };
            })
          : [];
        discovered.push({
          kind: "wireguard_clients",
          agentId: agent.id,
          label: `${agent.name || agent.host || agent.id} 客户端池`,
          baseUrl: agent.base_url,
          jobId,
          status: "done",
          plannedClients: clientCount,
          contextStart: contextStart + 1,
          contextEnd: contextEnd > 0 ? contextEnd : clientCount,
          summary: {
            created_clients: clientCount,
            ready_clients: readyClients,
            pool_id: pool.pool_id,
            namespace_prefix: nsPrefix,
            clients: discoveredClients,
            discovered: true,
            context_end: contextEnd,
            context_start: contextStart,
          },
        });
      }
    }
    if (!discovered.length) return 0;
    const known = new Set(wireGuardClientsJobsRef.current.map((job) => `${job.baseUrl}::${job.jobId}`));
    const merged = [...wireGuardClientsJobsRef.current];
    for (const job of discovered) {
      const key = `${job.baseUrl}::${job.jobId}`;
      if (known.has(key)) continue;
      known.add(key);
      merged.push(job);
    }
    wireGuardClientsJobsRef.current = merged;
    setWireGuardClientsJobs(merged);
    // 复用路径不会走 startWireGuardClients，phase 没人翻；按池任务实际状态
    // 摆成终态，否则等待池就绪判定会把"已就绪的池"误报成"创建未完成"。
    setWireGuardClientsPhase(phaseFromJobs(merged as any));
    setWireGuardClientsRunning(false);
    // 复用路径也要有状态轮询：稳态观测期间就绪数必须持续刷新，不能停在
    // discover 那一刻的快照上。
    if (!wireGuardClientsPollTimerRef.current) {
      wireGuardClientsPollTimerRef.current = window.setInterval(() => {
        pollWireGuardClientsJobs(wireGuardClientsJobsRef.current, "status").catch(() => undefined);
      }, Math.max(1, model.run.remotePullSec) * 1000);
    }
    return discovered.length;
  };

  const touchWireGuardPoolAsset = async (baseUrl: string, clientsJobId: string): Promise<boolean> => {
    try {
      const ttlHours = Math.min(24, Math.max(0.25, Number(model.wireguardClientSim.poolTTLHours || 2)));
      await proxyAgent(baseUrl, `/api/wireguard/pools/${clientsJobId}/touch`, "POST", { ttl_hours: ttlHours });
      return true;
    } catch {
      return false;
    }
  };

  const [wireGuardStormRunning, setWireGuardStormRunning] = useState(false);
  // Agent 响应字段与历史错位（reconnected_clients/rto_ms 不存在）的修复见模块顶部
  // WireGuardStormItem 注释；结果状态此前从未被渲染。
  const [wireGuardStormResult, setWireGuardStormResult] = useState<WireGuardStormState | null>(null);

  const triggerWireGuardReconnectStorm = async () => {
    const activeJobs = wireGuardClientsJobsRef.current.filter((job) => job.status === "done" || job.status === "running");
    if (!activeJobs.length) {
      message.warning("当前没有已就绪的客户端池任务，无法触发重连风暴");
      return;
    }
    setWireGuardStormRunning(true);
    setWireGuardStormResult(null);
    setWireGuardClientsLog((prev) => [...prev, `[STORM] 正在向 ${activeJobs.length} 个 Agent 的客户端池发起惊群重连风暴（并发 64，恢复探测上限 30s）...`].slice(-260));
    try {
      const results = await Promise.allSettled(activeJobs.map(async (job): Promise<WireGuardStormItem> => {
        const res = await proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/storm`, "POST", { concurrency: 64, probe_sync: true, timeout_sec: 30 }) as WireGuardStormItem;
        return { label: job.label, ...res };
      }));
      const fulfilled = results
        .filter((r): r is PromiseFulfilledResult<WireGuardStormItem> => r.status === "fulfilled")
        .map((r) => r.value);
      const rejected = results
        .filter((r): r is PromiseRejectedResult => r.status === "rejected")
        .map((r) => r.reason);

      if (fulfilled.length > 0) {
        const total = fulfilled.reduce((acc, cur) => acc + Number(cur.total_clients || 0), 0);
        const triggered = fulfilled.reduce((acc, cur) => acc + Number(cur.triggered_clients || 0), 0);
        const triggerFailed = fulfilled.reduce((acc, cur) => acc + Number(cur.trigger_failed || 0), 0);
        const recovered = fulfilled.reduce((acc, cur) => acc + Number(cur.recovered_clients || 0), 0);
        const recoveryRate = total > 0 ? Math.round((recovered / total) * 1000) / 10 : 0;
        const maxRto = Math.max(0, ...fulfilled.map((cur) => Number(cur.max_recovery_ms || 0)));
        const recoveredWeighted = fulfilled.reduce((acc, cur) => acc + Number(cur.recovered_clients || 0), 0);
        const avgRto = recoveredWeighted > 0
          ? Math.round(fulfilled.reduce((acc, cur) => acc + Number(cur.avg_recovery_ms || 0) * Number(cur.recovered_clients || 0), 0) / recoveredWeighted)
          : 0;
        const triggerMs = Math.max(0, ...fulfilled.map((cur) => Number(cur.trigger_duration_ms || 0)));
        const recoveryMs = Math.max(0, ...fulfilled.map((cur) => Number(cur.recovery_duration_ms || 0)));
        setWireGuardStormResult({ total, triggered, triggerFailed, recovered, recoveryRate, maxRto, avgRto, triggerMs, recoveryMs, items: fulfilled });

        const summary = `总数 ${total}，触发成功 ${triggered}，触发失败 ${triggerFailed}，恢复 ${recovered}（${recoveryRate}%），最大恢复耗时 ${maxRto}ms，平均 ${avgRto}ms`;
        if (triggerFailed > 0) {
          message.warning(`惊群重连风暴完成，但有触发失败：${summary}`);
        } else if (recovered === 0) {
          message.warning(`惊群重连风暴完成，但未观测到握手恢复：${summary}。请检查隧道连通性与目标网关状态`);
        } else {
          message.success(`惊群重连风暴完成：${summary}`);
        }
        setWireGuardClientsLog((prev) => [
          ...prev,
          `[STORM] 打击结束: ${summary}`,
          ...fulfilled.flatMap((item) => (item.messages || []).map((line) => `[STORM][${item.label || item.job_id || "agent"}] ${line}`))
        ].slice(-260));

        // 风暴效果要体现在界面上：立即拉一轮客户端健康，让表格反映中断与恢复。
        if (wireGuardClientsJobsRef.current.length) {
          void pollWireGuardClientsJobs(wireGuardClientsJobsRef.current).catch(() => undefined);
        }
      }
      if (rejected.length > 0) {
        message.error(`部分 Agent 重连风暴触发失败 (${rejected.length} 个失败)`);
      }
    } catch (err: any) {
      message.error(`触发惊群重连风暴异常: ${err?.message || err}`);
    } finally {
      setWireGuardStormRunning(false);
    }
  };

  const cleanupWireGuardClients = async (options?: { skipConfirm?: boolean } | unknown) => {
    if (!wireGuardClientsJobsRef.current.length) {
      message.warning("暂无 WireGuard 客户端任务可清理");
      return;
    }
    const shouldSkipConfirm = Boolean(options && typeof options === "object" && "skipConfirm" in options && (options as { skipConfirm?: boolean }).skipConfirm);
    if (!shouldSkipConfirm) {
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
    }
    setWireGuardClientsLog((prev) => [
      ...prev,
      `===== 客户端专项池清理 ${new Date().toLocaleString()} =====`,
      `清理任务: ${wireGuardClientsJobsRef.current.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`
    ].slice(-260));
    // 观测任务独立于创建任务运行；先停止并清空它，避免清理后页面继续显示旧的 running/Ready 状态。
    const observeJobs = wireGuardObserveJobs;
    if (observeJobs.length) {
      await Promise.allSettled(observeJobs.map((job) => proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/stop`, "POST")));
    }
    if (wireGuardObservePollTimerRef.current) {
      window.clearInterval(wireGuardObservePollTimerRef.current);
      wireGuardObservePollTimerRef.current = null;
    }
    setWireGuardObserveRunning(false);
    setWireGuardObserveJobs([]);
    // Keep auto-start suppressed until the cleanup poll completes. The creation jobs
    // remain `done`, so polling them during cleanup would otherwise start observation again.
    wireGuardObserveAutoStartedRef.current = true;
    const cleanupResults = await Promise.allSettled(wireGuardClientsJobsRef.current.map((job) => proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/cleanup`, "POST")));
    await pollWireGuardClientsJobs(wireGuardClientsJobsRef.current, "cleanup");
    wireGuardObserveAutoStartedRef.current = false;
    if (wireGuardHoldMonitoringRef.current) {
      wireGuardHoldMonitoringRef.current = false;
      monitoringAutoManagedRef.current = false;
      finalizeMonitoringForWorkload().catch(() => undefined);
    }
    const failures = cleanupResults
      .map((result, index) => ({ result, job: wireGuardClientsJobsRef.current[index] }))
      .filter((item): item is { result: PromiseRejectedResult; job: WireGuardClientsExecutionJob } => item.result.status === "rejected");
    if (failures.length > 0) {
      const detail = failures.map(({ result, job }) => `${job.label}: ${String(result.reason?.message || result.reason)}`).join(" | ");
      setWireGuardClientsLog((prev) => [...prev, `[ERR] namespace 清理失败：${detail}`].slice(-260));
      message.error(`WireGuard namespace 清理失败（${failures.length}/${cleanupResults.length} 个 Agent），请查看执行明细`);
      return;
    }
    // 清理成功后必须把创建任务记录一并清空：残留的 done 任务会被
    // resolvePoolTopUpPlan 当成"池还活着"，下一次验收就跳过建池直接复用，
    // 结果是 Agent 上一个 namespace 都没有、就绪明细永远为空。
    setWireGuardClientsJobs([]);
    wireGuardClientsJobsRef.current = [];
    setWireGuardClientsPhase("idle");
    message.success(`WireGuard namespace 清理完成（${cleanupResults.length} 个 Agent）`);
  };

  // Pull the steady-state observe through /status rather than reading
  // token_keepalive_runtime.json directly. Two things only /status gives us:
  //   - live_summary.json carries health_clients, so the per-client list (ready,
  //     handshake age, transfer counters) keeps refreshing during the hold window
  //     instead of freezing on the pool-creation snapshot;
  //   - it records a poll on the observe job, and an observe with duration_sec=0
  //     shuts itself down after 5 minutes without one. The old /file read never
  //     counted, so a healthy observation still self-terminated mid-run.
  const refreshWireGuardObserveTokens = async (jobs = wireGuardObserveJobsRef.current) => {
    if (!jobs.length) return jobs;
    const next = await Promise.all(jobs.map(async (job) => {
      try {
        const status = await proxyAgent(job.baseUrl, `/api/run/${job.jobId}/status`, "GET", undefined, 20_000) as { status?: string; summary?: any };
        const summary = status?.summary && typeof status.summary === "object" ? status.summary : undefined;
        const previous = (job.summary || {}) as any;
        return {
          ...job,
          status: String(status?.status || job.status || "running"),
          summary: { ...previous, ...summary, token_keepalive: summary?.token_keepalive || previous.token_keepalive }
        };
      } catch {
        return job;
      }
    }));
    const updates = new Map(next.map((job) => [job.jobId, job]));
    const merged = wireGuardObserveJobsRef.current.map((job) => updates.get(job.jobId) || job);
    wireGuardObserveJobsRef.current = merged;
    setWireGuardObserveJobs(merged);
    return merged;
  };

  const pollWireGuardObserveJobs = async (jobs = wireGuardObserveJobsRef.current) => {
    return refreshWireGuardObserveTokens(jobs);
  };

  const startWireGuardObserve = async (options?: { quiet?: boolean; waitForHealth?: boolean; onReadyCounts?: (counts: Record<string, number>) => void }): Promise<boolean> => {
    const clients = wireGuardClientsJobsRef.current.filter((job) => (job.status === "done" || job.status === "running") && (!options?.waitForHealth || (model.wireguardClientSim.selectedAgentIds || []).includes(job.agentId)));
    // 原先这里静默 return，调用方（在线用户数验收）无从判断观测到底有没有起来，
    // 列表就会一直停在「创建期已结束，等待稳态保活启动」。返回布尔值让调用方能给出解释。
    if (!clients.length) return false;
    const waitForHealth = async () => {
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        const observes = await refreshWireGuardObserveTokens();
        const selected = clients.map((client) => observes.find((job) => job.parentJobId === client.jobId && job.agentId === client.agentId && !isTerminalJobStatus(job.status)));
        if (selected.every((job, index) => job && Date.now() - Date.parse(job.summary?.updated_at || "") < 20000 && Number(job.summary?.health_observed_clients || 0) >= Math.max(Number(clients[index].plannedClients || 0), Number(clients[index].summary?.created_clients || 0)))) {
          options?.onReadyCounts?.(Object.fromEntries(selected.map((job) => [job!.parentJobId!, Number(job!.summary?.ready || 0)])));
          return true;
        }
        await sleep(1500);
      }
      throw new Error("现有客户端池未在 90 秒内完成全量就绪核验，已停止分配任务");
    };
    if (wireGuardObserveStartInFlightRef.current) {
      // 客户端池轮询在池完成时已经自动拉起观测（wireGuardObserveRunning 只在
      // start 在途期间为 true），此时并发调用不是"观测未启动"：证据会由在途那一次
      // 补齐。返回 false 会把明明有保活/Token 续存的在线验收打成"无法判定"。
      return options?.waitForHealth ? waitForHealth() : true;
    }
	const { refreshIntervalSec, pollIntervalSec, healthIntervalSec } = wireGuardObserveIntervals(model.wireguardClientSim.tokenRefreshSec, model.run.remotePullSec);
    wireGuardObserveStartInFlightRef.current = true;
    setWireGuardObserveRunning(true);
    try {
      // Restarting an observation resets its steady-state token counters to zero,
      // so a pool that is already being observed keeps the one it has. Without this
      // every re-entry (pool poll auto-start, the online-users hold stage, a manual
      // start) restarted all pools at once and the client list kept snapping back
      // to "等待首次 refreshToken" instead of advancing.
      const refreshed = await refreshWireGuardObserveTokens();
      const liveObserves = refreshed.filter((job) => !isTerminalJobStatus(job.status));
      const observedPools = new Set(liveObserves.map((job) => `${job.agentId}::${job.parentJobId}`));
      const targets = clients.filter((clientJob) => !observedPools.has(`${clientJob.agentId}::${clientJob.jobId}`));
      if (!targets.length) {
        // Everything already observed; just make sure the token/health poller runs.
        if (!wireGuardObservePollTimerRef.current) {
          wireGuardObservePollTimerRef.current = window.setInterval(() => {
            refreshWireGuardObserveTokens().catch(() => undefined);
          }, pollIntervalSec * 1000);
        }
        return options?.waitForHealth ? await waitForHealth() : true;
      }
      const started = await Promise.all(targets.map(async (clientJob) => {
        const data = await proxyAgent(clientJob.baseUrl, `/api/wireguard/clients/${clientJob.jobId}/observe/start`, "POST", {
          client_count: clientJob.plannedClients || Number(clientJob.summary?.planned_clients || 0),
          duration_sec: 0,
          refresh_interval_sec: refreshIntervalSec,
          health_interval_sec: healthIntervalSec,
          failure_sample_limit: 50,
		  insecure_tls: Boolean(wireGuardClientBusiness.insecureTLS)
        }) as RemoteStartResponse;
        return { agentId: clientJob.agentId, parentJobId: clientJob.jobId, label: clientJob.label, baseUrl: clientJob.baseUrl, jobId: data.job_id, status: data.status || "running" };
      }));
      const restartedPools = new Set(targets.map((job) => `${job.agentId}::${job.jobId}`));
      const jobs = [...liveObserves.filter((job) => !restartedPools.has(`${job.agentId}::${job.parentJobId}`)), ...started];
      wireGuardObserveJobsRef.current = jobs;
      setWireGuardObserveJobs(jobs);
      // 观测任务已经起来了：随后的首次 token 轮询瞬时失败（Agent 状态抖动、网络
      // 超时）不能推翻"已启动"这个事实，否则调用方会把它当成"观测未启动"，
      // 白白把一整档在线验收打成"无法判定"。后台 interval 会继续补齐证据。
      try {
        await refreshWireGuardObserveTokens(jobs);
      } catch {
        // ignore：轮询失败交给下一次 interval 重试
      }
      if (wireGuardObservePollTimerRef.current) window.clearInterval(wireGuardObservePollTimerRef.current);
      wireGuardObservePollTimerRef.current = window.setInterval(() => {
        refreshWireGuardObserveTokens().catch(() => undefined);
      }, pollIntervalSec * 1000);
      return options?.waitForHealth ? await waitForHealth() : true;
    } catch (error) {
      if (options?.quiet) throw error;
      message.error(`启动在线观测失败: ${String(error)}`);
      return false;
    } finally {
      wireGuardObserveStartInFlightRef.current = false;
      setWireGuardObserveRunning(false);
    }
  };

  const stopWireGuardObserve = async () => {
    await Promise.allSettled(wireGuardObserveJobs.map((job) => proxyAgent(job.baseUrl, `/api/wireguard/clients/${job.jobId}/stop`, "POST")));
    await pollWireGuardObserveJobs();
  };

  const startWireGuardClientsBusiness = async (options: WireGuardClientsBusinessStartOptions = {}): Promise<boolean> => {
    if (businessRunning) {
      message.warning("客户端业务验收正在执行中，请等待当前档完成后再启动");
      return false;
    }
	const capacity = options.capacity;
	businessCompletionBehaviorRef.current = options.completionBehavior || "result";
    const runGeneration = ++businessRunGenerationRef.current;
    const historyId = options.historyId
      || wireGuardPoolHistoryIdRef.current
      || `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
    setBusinessPhase("starting");
    setBusinessRunning(true);
    const clientJobs = (wireGuardClientsJobsRef.current.length ? wireGuardClientsJobsRef.current : wireGuardClientsJobs)
      .filter((job) => !capacity || (model.wireguardClientSim.selectedAgentIds || []).includes(job.agentId))
      .filter((job) => job.status === "done" || (job.poolSnapshot && Number(job.poolSnapshot.alive_clients || 0) > 0))
      .map((job) => ({ ...job, summary: { ...job.summary, ready_clients: wireGuardPoolUsableClients(job, executionFutureDependencies.current.wireGuardClientHealthRows) ?? 0 } }));
    if (!clientJobs.length) {
      message.error("请先创建完成客户端专项池");
      setBusinessRunning(false);
      setBusinessPhase("failed");
      return false;
    }
    const mode = capacity ? "load" : (model.wireguardClientSim.businessRunMode || "validation");
    const availableHealthRows = executionFutureDependencies.current.wireGuardClientHealthRows.filter((row) => row.ready);
    const alivePoolClients = clientJobs.reduce((sum, job) => sum + Math.max(
      Number(job.poolSnapshot?.alive_clients || 0),
      Number(job.summary?.created_clients || 0),
      Number(job.plannedClients || 0)
    ), 0);
    const availableClientCount = capacity ? alivePoolClients : Math.max(1, availableHealthRows.length, alivePoolClients);
    const requestedClientCount = Math.max(1, Number(capacity?.clientCount || clientExecutionCount));
    if (requestedClientCount > availableClientCount) {
      message.error(`执行客户端数 ${requestedClientCount} 超过客户端池可用数量 ${availableClientCount}，请扩大客户端池或降低执行客户端数。`);
      setBusinessRunning(false);
      setBusinessPhase("failed");
      return false;
    }

    let configuredScenarios: BusinessScenario[] = [];
    let scenarioContent = "";
    let phases: Array<{ name: string; durationSec: number; duration: string; concurrency: number; rps: number; scenarioIds: string[]; scenarioAssignments: ScenarioAssignment[] }> = [];

    if (mode === "validation") {
      const probeAllowed = String(model.wireguardClientSim.probeAllowedUrl || model.wireguardClientSim.businessProbeUrl || "").trim();
      const probeBlocked = String(model.wireguardClientSim.probeBlockedUrl || "").trim();
      if (!probeAllowed && !probeBlocked) {
        message.error("模式 1（连通与策略验收）请至少填写一个正向放行探测 URL 或反向阻断探测 URL");
        setBusinessRunning(false);
        setBusinessPhase("failed");
        return false;
      }
      const probeInterfaces: BusinessInterface[] = [];
      const probeSteps: Array<{ interface_id: string; enabled: boolean }> = [];
      if (probeAllowed) {
        probeInterfaces.push({
          id: "probe-allowed",
          name: "正向放行连通探测",
          kind: "http",
          url: probeAllowed,
          method: "GET",
          headers: {},
          body: "",
          validation: {
            status_codes: [200, 204, 301, 302]
          },
          audit: true,
          audit_target_type: "allowed",
          audit_expected: "应放行（200/204/301/302）"
        });
        probeSteps.push({ interface_id: "probe-allowed", enabled: true });
      }
      if (probeBlocked) {
        probeInterfaces.push({
          id: "probe-blocked",
          name: "反向越权阻断探测",
          kind: "http",
          url: probeBlocked,
          method: "GET",
          headers: {},
          body: "",
          validation: {
            status_codes: [403, 401, 404, 502, 503, 504]
          },
          audit: true,
          audit_target_type: "blocked",
          audit_expected: "应阻断（401/403/404/502/503/504）"
        });
        probeSteps.push({ interface_id: "probe-blocked", enabled: true });
      }
      configuredScenarios = [{
        id: "client-audit-probe",
        name: "连通与策略验收巡检",
        mode: "sequence",
        weight: 1,
        think_ms: 0,
        steps: probeSteps
      }];
      scenarioContent = JSON.stringify({
        interfaces: probeInterfaces,
        scenarios: configuredScenarios
      }, null, 2);
      phases = [{
        name: "连通与策略验收",
        durationSec: Math.max(1, Number(model.wireguardClientSim.probeTimeoutSec || 3)),
        duration: `${Math.max(1, Number(model.wireguardClientSim.probeTimeoutSec || 3))}s`,
		concurrency: requestedClientCount,
        rps: 0,
        scenarioIds: ["client-audit-probe"],
        scenarioAssignments: equalScenarioAssignments(["client-audit-probe"])
      }];
    } else {
      phases = [{
		name: capacity ? (capacity.metric === "concurrent_connections" ? "最大并发连接验收" : "新建连接速率验收") : "多客户端业务压测",
		durationSec: capacity ? Math.max(5, Number(capacity.durationSec || 0)) : Math.max(5, Number(model.wireguardClientSim.loadDurationSec || 60)),
		duration: `${capacity ? Math.max(5, Number(capacity.durationSec || 0)) : Math.max(5, Number(model.wireguardClientSim.loadDurationSec || 60))}s`,
		concurrency: requestedClientCount,
		rps: capacity?.metric === "new_connections"
			? newConnectionOfferCps(Number(capacity.targetRps || 0))
			: capacity?.metric === "concurrent_connections"
				// 并发保持连接按全局速率限速发起：全部连接瞬间涌向同一目标端口会把
				// 接受队列打满，导致所有拨号超时（实测 10200 条零成功）。每个命名空间是
				// 独立进程，rps 是每进程上限，所以这里按客户端数分摊成全局速率。
				? requestedClientCount > 0
					? Math.max(0, Number(capacity.dialRps || 0)) / requestedClientCount
					: 0
				: Number(model.wireguardClientSim.loadTargetRps || 0),
        scenarioIds: wireGuardBusinessScenarioIds,
        scenarioAssignments: equalScenarioAssignments(wireGuardBusinessScenarioIds)
      }];
      const configuredScenarioIds = uniqueStrings(phases.flatMap((phase) => phase.scenarioIds));
      configuredScenarios = orderedWireGuardBusinessScenarios.filter((item) => configuredScenarioIds.includes(item.id));
      if (!configuredScenarios.length) {
        message.error("请为多客户端业务压测选择测试场景");
        setBusinessRunning(false);
        setBusinessPhase("failed");
        return false;
      }
      scenarioContent = createBusinessScenarioContent(configuredScenarios, wireGuardClientBusiness);
    }

    const targetHosts = extractBusinessTargetHosts(scenarioContent);
    const contextStats = model.business.contextContent ? summarizeWireGuardContextContent(model.business.contextContent) : null;
    const allowedHosts = new Set((contextStats?.allowedIps || []).map(normalizeWireGuardAllowedIp).filter(Boolean));
    const missingHosts = targetHosts.filter((host) => !allowedHosts.has(host));
    if (missingHosts.length && allowedHosts.size) {
      const sampleAllowed = Array.from(allowedHosts).slice(0, 12).join(", ");
      const msg = `业务目标 ${missingHosts.join(", ")} 不在当前 user_contexts.jsonl 的 allowIps 中，请重新执行控制层登录/策略链路刷新上下文后重新创建客户端池。当前allowIps: ${sampleAllowed || "-"}`;
      setBusinessLog((prev) => [...prev, `[ERR] ${msg}`].slice(-240));
      message.error(msg);
      setBusinessRunning(false);
      setBusinessPhase("failed");
      return false;
    }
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
      setBusinessRunning(false);
      setBusinessPhase("failed");
      return false;
    }
    const activeClientJobs = clientJobs;
    if (mode === "load" && options.historyId) {
      try {
        await waitForMonitoringMetricReadiness(options.historyId, selectedMonitoringNodeIds);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        message.error(`资源监控首轮采样未完成：${detail}`);
        setBusinessRunning(false);
        setBusinessPhase("failed");
        return false;
      }
    }
    const historyRecord: RunHistoryRecord = {
      id: historyId,
		name: `${capacity ? (capacity.metric === "concurrent_connections" ? "最大并发连接验收" : "新建连接速率验收") : (mode === "validation" ? "客户端连通与策略验收" : "多客户端业务压测")} ${new Date().toLocaleString()}`,
      status: "starting",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      mode: "remote",
      domain: "wireguard",
      scenarioIds: configuredScenarios.map((item) => item.id),
      scenarioNames: configuredScenarios.map((item) => item.name),
		run: { ...model.run, concurrency: requestedClientCount, durationSec: capacity?.durationSec || wireGuardBusinessConfiguredPlanSec },
      jobs: [],
      wireGuardClientsJobs: activeClientJobs,
      wireGuardClientHealthRows: executionFutureDependencies.current.reportWireGuardClientRows,
      businessJobs: [],
      rows: [],
      trend: [],
      monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
      monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current)
    };
    await persistHistoryRecord(historyRecord);
    if (runGeneration !== businessRunGenerationRef.current) return false;
    setActiveHistoryId(historyId);
    activeHistoryIdRef.current = historyId;
    if (mode === "load") {
		const monitoringReady = await ensureMonitoringForWorkload(historyId, selectedMonitoringNodeIds);
		if (!monitoringReady) {
        const updated = updateRunHistory(historyId, {
          status: "failed",
          finishedAt: new Date().toISOString(),
          error: "资源监控启动失败，客户端业务验证未启动"
        });
        if (updated) {
          upsertManagerHistory(managerBase, updated).catch(() => undefined);
          setHistory(listRunHistory());
        }
        setBusinessRunning(false);
        setBusinessPhase("failed");
        return false;
      }
      if (runGeneration !== businessRunGenerationRef.current) return false;
    }
    const monitoredRecord = updateRunHistory(historyId, {
      status: "running",
      monitoring: mode === "load" ? monitoringHistorySummary(monitoringSnapshotRef.current) : undefined,
      monitoringSnapshot: mode === "load" ? monitoringHistorySnapshot(monitoringSnapshotRef.current) : undefined
    });
    if (monitoredRecord) {
      upsertManagerHistory(managerBase, monitoredRecord).catch(() => undefined);
      setHistory(listRunHistory());
    }
    businessAutoStoppedRef.current = false;
    businessStopRequestedRef.current = false;
    businessJobsRef.current = [];
    businessTrendPointsRef.current = [];
    setBusinessJobs([]);
    setBusinessSummaryRaw(null);
    setBusinessTrendPoints([]);
    setBusinessLog([`开始客户端池业务${mode === "validation" ? "连通与策略验收" : "压测"} ${new Date().toLocaleString()}`]);
    try {
      let allJobs: BusinessExecutionJob[] = [];
      allJobs = [];
        businessJobsRef.current = [];
        setBusinessJobs([]);
        for (const phase of phases) {
        if (businessStopRequestedRef.current) break;
        const stageScenarios = configuredScenarios;
		const participatingClients = Math.min(requestedClientCount, availableClientCount);
        const clientAllocations = capacity
          ? allocateWireGuardParticipants(participatingClients, activeClientJobs, model.wireguardClientSim.selectedAgentIds || [], wireGuardAgentWeights)
          : splitConcurrencyExactly(participatingClients, activeClientJobs.map((job) => Math.max(1, Number(job.summary?.created_clients || job.plannedClients || 1))));
        const executableClientJobs = activeClientJobs.map((job, index) => ({ job, clients: clientAllocations[index] || 0 })).filter((item) => item.clients > 0);
        const connectionAllocations = capacity?.metric === "concurrent_connections" && capacity.totalConnections
          ? splitConcurrencyExactly(capacity.totalConnections, executableClientJobs.map((item) => item.clients))
          : [];
        if (!executableClientJobs.length) throw new Error(`阶段「${phase.name}」没有可执行的客户端 Agent`);
        const phaseJobs: BusinessExecutionJob[] = [];
		const rpsPerClient = capacity?.metric === "new_connections" ? phase.rps / Math.max(1, participatingClients) : phase.rps;
        setBusinessLog((prev) => [...prev, `启动客户端池${mode === "validation" ? "验收" : "压测"}: 模式=${mode === "validation" ? "连通与策略验收" : "业务持续压测"}，参与客户端=${participatingClients}，单 Agent 并行=${clientBusinessParallelism}，场景=${stageScenarios.map((item) => item.name).join(" -> ")}`].slice(-240));
        for (const [allocationIndex, allocation] of executableClientJobs.entries()) {
          const clientJob = allocation.job;
          const plannedDurationSec = mode === "load"
            ? phase.durationSec
            : Math.ceil(allocation.clients / clientBusinessParallelism) * phase.durationSec;
          const payload = {
            ...createBusinessPayload(1, { durationSec: phase.durationSec, contextContent: "", contextPath: "", scenarioIds: phase.scenarioIds }),
            duration: `${phase.durationSec}s`,
            duration_sec: phase.durationSec,
            // 采集摘要的落盘节奏就是实时图表的刷新节奏（状态接口读 live_summary.json）。
            // 这里原先取 businessIntervalSec（默认 20，且本意是客户端验证轮次间隔），
            // 会让「新建连接速率」验收在压测中每 20 秒才出一个点，短于 20 秒的验收
            // 干脆一个点都拿不到、只能等跑完。与其它路径一样跟随日志拉取频率。
            pull_interval_sec: Math.max(1, Number(model.run.remotePullSec || 5)),
            timeout: `${Number(mode === "validation" ? model.wireguardClientSim.probeTimeoutSec || 3 : wireGuardClientBusiness.timeoutSec || 10)}s`,
            insecure_tls: Boolean(wireGuardClientBusiness.insecureTLS),
			keep_alive: capacity ? false : Boolean(wireGuardClientBusiness.keepAlive),
			connection_mode: capacity?.metric === "concurrent_connections" ? "hold_open" : capacity?.metric === "new_connections" ? "request" : (mode === "load" ? (wireGuardClientBusiness.connectionMode || "request") : "request"),
            failure_sample_limit: Math.max(1, Number(wireGuardClientBusiness.failureSampleLimit || 50)),
            scenario_content: scenarioContent,
            concurrency: 1,
            client_count: allocation.clients,
            client_namespaces: capacity ? executionFutureDependencies.current.wireGuardClientHealthRows.filter((row) => row.key.startsWith(`${clientJob.jobId}-`) && row.ready).slice(0, allocation.clients).map((row) => row.namespace) : undefined,
            client_parallelism: clientBusinessParallelism,
			rps: rpsPerClient,
            iterations: mode === "validation" ? clientBusinessValidationRounds : 0,
            load_plan: undefined,
			capacity_mode: capacity?.metric,
			connections_per_client: capacity ? Math.max(1, Number(capacity.connectionsPerClient || 1)) : undefined,
            total_connections: connectionAllocations[allocationIndex],
            token_refresh_sec: Math.max(0, Number(model.wireguardClientSim.tokenRefreshSec || 20)),
            context_content: "",
            context_path: ""
          };
          const data = await proxyAgent(clientJob.baseUrl, `/api/wireguard/clients/${clientJob.jobId}/business/start`, "POST", payload) as RemoteStartResponse;
          if (runGeneration !== businessRunGenerationRef.current) return false;
          if (!data.job_id) throw new Error(`${clientJob.label} 未返回 namespace 业务任务ID`);
          phaseJobs.push({ kind: "business", agentId: clientJob.agentId, label: `${clientJob.label}/客户端池/${phase.name}`, baseUrl: clientJob.baseUrl, jobId: data.job_id, status: data.status || "running", startedAt: new Date().toISOString(), command: data.command, concurrency: allocation.clients, durationSec: plannedDurationSec, loadMode: mode === "load", phaseName: phase.name, phaseId: `${phase.name}-${allJobs.length}`, scenarioNames: stageScenarios.map((item) => item.name), strategy: "wireguard_namespace" });
        }
        allJobs = [...allJobs, ...phaseJobs];
        businessJobsRef.current = allJobs;
        setBusinessJobs(allJobs);
        setBusinessJobId(allJobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
        setBusinessPhase("running");
        if (!await pollBusinessJobs(allJobs, `business-phase-${phase.name}-start`, runGeneration)) return false;
        const phaseWatchdogMs = (capacity
          ? Math.max(5, Number(capacity.durationSec || 0))
          : Math.max(5, Number(model.wireguardClientSim.loadDurationSec || 60))) * 1000 + 180000;
        const phaseStartedAtMs = Date.now();
        while (!businessStopRequestedRef.current) {
          await sleep(Math.max(1000, Number(model.run.remotePullSec || 1) * 1000));
          if (!await pollBusinessJobs(businessJobsRef.current, `business-phase-${phase.name}`, runGeneration)) return false;
          const currentByID = new Map(businessJobsRef.current.map((job) => [job.jobId, job]));
          if (phaseJobs.every((job) => isTerminalJobStatus(currentByID.get(job.jobId)?.status || job.status))) break;
          if (Date.now() - phaseStartedAtMs > phaseWatchdogMs) {
            // Agent 未在预期时长内回报终态：不再无限轮询，按现有采样收敛判定，
            // 避免页面一直停在「正在通过虚拟隧道向目标服务发起连接与业务测量」。
            setBusinessLog((prev) => [...prev, `[ERR] 阶段「${phase.name}」超过 ${Math.round(phaseWatchdogMs / 1000)}s 仍未收到全部 namespace 终态，已按现有采样收敛判定，请检查 Agent 端 netns 业务进程状态。`].slice(-240));
            break;
          }
        }
        allJobs = businessJobsRef.current;
      }
      if (!await pollBusinessJobs(businessJobsRef.current, businessStopRequestedRef.current ? "business-stop-final" : "wireguard-namespace-business-final", runGeneration)) return false;
      if (runGeneration !== businessRunGenerationRef.current) return false;
      setBusinessRunning(false);
      setBusinessPhase(businessJobsRef.current.some((job) => job.status === "failed") ? "failed" : "done");
      return true;
    } catch (error) {
      if (runGeneration !== businessRunGenerationRef.current) return false;
      setBusinessRunning(false);
      setBusinessPhase("failed");
      setBusinessLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-240));
      message.error((error as Error).message);
      if (historyId) {
        const failed = updateRunHistory(historyId, {
          status: "failed",
          error: (error as Error).message,
          finishedAt: new Date().toISOString()
        });
        if (failed) {
          upsertManagerHistory(managerBase, failed).catch(() => undefined);
          setHistory(listRunHistory());
        }
      }
      return false;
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
    const nextModel: AppModel = { ...model, realBusiness: { ...model.realBusiness, ...patch } };
    if (patch.steadySec !== undefined) {
      const holdSec = Math.max(1, Number(patch.steadySec) || 1);
      const currentWorkloadPlan = model.workloadPlan || migrateLegacyWorkloadPlan(model).plan;
      nextModel.workloadPlan = {
        ...currentWorkloadPlan,
        acceptance_policy: {
          ...currentWorkloadPlan.acceptance_policy,
          min_stable_sec: Math.max(1, Math.min(Number(currentWorkloadPlan.acceptance_policy.min_stable_sec || 1), holdSec))
        }
      };
    }
    patchModel(nextModel);
  };

  const patchRealBusinessLoadPlan = (patch: Partial<NonNullable<AppModel["realBusiness"]["loadPlan"]>>) => {
    patchRealBusiness({ loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), ...patch } });
  };

  const applyWorkloadPlan = (workloadPlan: WorkloadPlan, realBusinessStages = model.realBusiness.stages) => {
    const migratedWorkloadPlan = workloadPlan.id === "migrated-legacy-workload"
      ? { ...workloadPlan, id: "real-business-workload", name: "真实业务场景负载" }
      : workloadPlan;
    const normalizedWorkloadPlan = constrainWorkloadAcceptance(migratedWorkloadPlan);
    const activeUsers = normalizedWorkloadPlan.behaviors.reduce((total, behavior) => total + Number(behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * normalizedWorkloadPlan.population.target_online_users)), 0);
    const unifiedLoadPlan: UnifiedLoadPlan = normalizedWorkloadPlan.population.stages?.length ? {
      model: "staircase",
      stages: normalizedWorkloadPlan.population.stages.map((stage) => ({
        id: stage.id,
        name: stage.name,
        targetConcurrency: stage.target_online_users,
        transitionSec: stage.transition_sec,
        holdSec: stage.hold_sec
      }))
    } : {
      model: "fixed",
      targetConcurrency: normalizedWorkloadPlan.population.target_online_users,
      rampUpSec: normalizedWorkloadPlan.population.ramp_up_sec,
      holdSec: normalizedWorkloadPlan.population.hold_sec
    };
    const selectedFlows = new Set(normalizedWorkloadPlan.behaviors.map((behavior) => behavior.flow_ref));
    const selectedScenarios = model.realBusiness.scenarios.map((scenario) => ({ ...scenario, enabled: normalizedWorkloadPlan.kind === "online" ? scenario.enabled : selectedFlows.has(scenario.id) }));
    const allocationMode = model.realBusiness.scenarioAllocationMode || (model.realBusiness.loadMode === "weighted" ? "weight" : "concurrency");
    const enabledScenarioIds = selectedScenarios.filter((scenario) => scenario.enabled).map((scenario) => scenario.id);
    const previousAssignments = enabledScenarioIds.map((scenarioId) => model.realBusiness.assignments.find((item) => item.scenarioId === scenarioId));
    const allocationBasis = previousAssignments.map((item) => Math.max(0, Number(allocationMode === "weight" ? item?.weight : item?.concurrency) || 0));
    const allocations = splitConcurrency(allocationMode === "weight" ? 100 : normalizedWorkloadPlan.population.target_online_users, allocationBasis.some((value) => value > 0) ? allocationBasis : enabledScenarioIds.map(() => 1));
    const assignments = selectedScenarios.map((scenario) => {
      const index = enabledScenarioIds.indexOf(scenario.id);
      return {
        scenarioId: scenario.id,
        enabled: index >= 0,
        concurrency: index >= 0 && allocationMode === "concurrency" ? allocations[index] || 0 : 0,
        weight: index >= 0 && allocationMode === "weight" ? allocations[index] || 0 : 0
      };
    });
    patchModel({
      ...model,
      workloadPlan: normalizedWorkloadPlan,
      workloadMigrationWarnings: [],
      realBusiness: {
        ...model.realBusiness,
        totalConcurrency: normalizedWorkloadPlan.population.target_online_users,
        rampUpSec: normalizedWorkloadPlan.population.ramp_up_sec,
        steadySec: normalizedWorkloadPlan.population.hold_sec,
        unifiedLoadPlan,
        stages: realBusinessStages,
        assignments,
        loadPlan: {
          ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>),
          profile: unifiedLoadPlan.model,
          totalConcurrency: normalizedWorkloadPlan.population.target_online_users,
          rampUpSec: normalizedWorkloadPlan.population.ramp_up_sec,
          durationSec: normalizedWorkloadPlan.population.hold_sec,
          assignments
        },
        scenarios: selectedScenarios
      },
      mixedScenario: { ...model.mixedScenario, onlineUsers: normalizedWorkloadPlan.population.target_online_users, activeUsers }
    });
  };

  const patchRealBusinessUnifiedLoadPlan = (unifiedLoadPlan: Parameters<typeof LoadPlanEditor>[0]["value"]) => {
    const previousStages = model.realBusiness.stages || [];
    const preserveStageOverrides = realBusinessUnifiedLoadPlan.model === "staircase";
    const realBusinessStages = unifiedLoadPlan.model === "staircase"
      ? unifiedLoadPlan.stages.map((stage, index) => {
        const previous = preserveStageOverrides ? previousStages.find((item) => item.id === stage.id) || previousStages[index] : undefined;
        return {
          id: stage.id,
          name: stage.name,
          durationSec: stage.transitionSec + stage.holdSec,
          concurrency: stage.targetConcurrency,
          assignments: previous?.assignments?.length ? previous.assignments : []
        };
      })
      : model.realBusiness.stages;
    const currentWorkloadPlan = model.workloadPlan || migrateLegacyWorkloadPlan(model).plan;
    const longestHoldSec = unifiedLoadPlan.model === "staircase"
      ? Math.max(1, ...unifiedLoadPlan.stages.map((stage) => stage.holdSec))
      : unifiedLoadPlan.holdSec;
    const workloadPlan: WorkloadPlan = {
      ...currentWorkloadPlan,
      population: unifiedLoadPlan.model === "staircase" ? {
        target_online_users: planPeakConcurrency(unifiedLoadPlan),
        ramp_up_sec: 0,
        hold_sec: planDurationSec(unifiedLoadPlan),
        stages: unifiedLoadPlan.stages.map((stage) => ({
          id: stage.id,
          name: stage.name,
          target_online_users: stage.targetConcurrency,
          transition_sec: stage.transitionSec,
          hold_sec: stage.holdSec
        }))
      } : {
        target_online_users: unifiedLoadPlan.targetConcurrency,
        ramp_up_sec: unifiedLoadPlan.rampUpSec,
        hold_sec: unifiedLoadPlan.holdSec
      },
      acceptance_policy: {
        ...currentWorkloadPlan.acceptance_policy,
        min_stable_sec: Math.min(currentWorkloadPlan.acceptance_policy.min_stable_sec, longestHoldSec)
      }
    };
    applyWorkloadPlan(workloadPlan, realBusinessStages);
  };

  const activeRealBusinessScenario = useMemo(() => {
    return model.realBusiness.scenarios.find((item) => item.id === model.realBusiness.activeScenarioId) || model.realBusiness.scenarios[0];
  }, [model.realBusiness.activeScenarioId, model.realBusiness.scenarios]);
  const activeRealBusinessJourney = useMemo(
    () => activeRealBusinessScenario ? realBusinessJourneyFor(activeRealBusinessScenario) : null,
    [activeRealBusinessScenario]
  );

  useEffect(() => {
    const flow = activeRealBusinessScenario?.flow;
    if (flow && (!selectedRealBusinessFlowNode || !findFlowNode(flow, selectedRealBusinessFlowNode))) {
      setSelectedRealBusinessFlowNode(flow.id);
    }
  }, [activeRealBusinessScenario, selectedRealBusinessFlowNode]);

  const enabledRealBusinessScenarios = useMemo(
    () => model.realBusiness.scenarios.filter((item) => item.enabled),
    [model.realBusiness.scenarios]
  );

  const patchRealBusinessScenario = (scenarioId: string, patch: Partial<RealBusinessScenario>) => {
    const scenarios = model.realBusiness.scenarios.map((item) => item.id === scenarioId ? { ...item, ...patch } : item);
    patchRealBusiness({ scenarios });
  };

  const patchRealBusinessJourney = (patch: Partial<RealBusinessJourneyConfig>) => {
    if (!activeRealBusinessScenario) return;
    const current = realBusinessJourneyFor(activeRealBusinessScenario);
    const next = normalizeRealBusinessJourney({ ...current, ...patch }, current);
    const nextScenario: RealBusinessScenario = { ...activeRealBusinessScenario, journey: next };
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      journey: next,
      mode: journeyModeFor(next),
      steps: compileRealBusinessJourneySteps(nextScenario, next),
      flow: undefined
    });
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
    const journey = base ? realBusinessJourneyFor(base) : defaultRealBusinessJourney();
    const created: RealBusinessScenario = {
      id,
      name: `真实业务场景${model.realBusiness.scenarios.length + 1}`,
      description: "按真实客户端行为编排控制动作、客户端动作和业务访问。",
      enabled: true,
      mode: journeyModeFor(journey),
      journey,
      steps: compileRealBusinessJourneySteps({ id, name: "", description: "", enabled: true, steps: [], journey }, journey)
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
    const journey = activeRealBusinessScenario.journey ? realBusinessJourneyFor(activeRealBusinessScenario) : undefined;
    const copy: RealBusinessScenario = {
      ...activeRealBusinessScenario,
      id,
      name: `${activeRealBusinessScenario.name} 副本`,
      ...(journey ? {
        journey,
        mode: journeyModeFor(journey),
        flow: undefined,
        steps: compileRealBusinessJourneySteps({ ...activeRealBusinessScenario, id, journey }, journey)
      } : {
        steps: activeRealBusinessScenario.steps.map((step, index) => ({ ...step, id: `step-${Date.now()}-${index}` }))
      })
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

  const createOnlineCapacityFlow = () => {
    if (!activeRealBusinessScenario) return;
    const flowID = `${activeRealBusinessScenario.id}-flow`;
    const login = newRealBusinessStep("login", 0);
    const client = newRealBusinessStep("create_client", 1);
    const ready = newRealBusinessStep("wait_ready", 2);
    const refresh = newRealBusinessStep("refresh_token", 3);
    refresh.schedule = { intervalSec: 20, stopWhen: "journey_end" };
    refresh.config = { ...refresh.config, intervalSec: 20 };
    const cleanup = newRealBusinessStep("cleanup_client", 4);
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      name: activeRealBusinessScenario.name === "新真实业务场景" ? "在线保持容量" : activeRealBusinessScenario.name,
      mode: "long_lived",
      flow: {
        id: flowID, name: "在线保持容量", kind: "sequence", enabled: true, scope: "user",
        children: [
          { id: `${flowID}-login-once`, name: "登录（仅一次）", kind: "once", enabled: true, scope: "user", children: [{ id: `${flowID}-login`, name: login.name, kind: "action", enabled: true, scope: "user", action: login }] },
          { id: `${flowID}-client`, name: client.name, kind: "action", enabled: true, scope: "user", action: client },
          { id: `${flowID}-ready`, name: ready.name, kind: "action", enabled: true, scope: "user", action: ready },
          { id: `${flowID}-refresh`, name: "Token 续期（每20秒）", kind: "action", enabled: true, scope: "user", action: refresh },
          { id: `${flowID}-cleanup`, name: "清理客户端", kind: "cleanup", enabled: true, scope: "user", children: [{ id: `${flowID}-cleanup-action`, name: cleanup.name, kind: "action", enabled: true, scope: "user", action: cleanup }] }
        ]
      }
    });
    setSelectedRealBusinessFlowNode(`${flowID}-refresh`);
  };

  const clearRealBusinessFlow = () => {
    if (activeRealBusinessScenario) patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: undefined });
  };

  const addRealBusinessFlowNode = (kind: RealBusinessFlowNode["kind"], actionType: RealBusinessScenarioStep["action"] = "login", asset?: RealBusinessFlowAssetOption) => {
    if (!activeRealBusinessScenario?.flow) return;
    const parentID = selectedRealBusinessFlowNode || activeRealBusinessScenario.flow.id;
    const parent = findFlowNode(activeRealBusinessScenario.flow, parentID);
    const id = nextFlowNodeID(activeRealBusinessScenario.flow);
    const action = kind === "action" ? (asset ? newRealBusinessAssetStep(asset, activeRealBusinessScenario.steps.length) : newRealBusinessStep(actionType, activeRealBusinessScenario.steps.length)) : undefined;
    const node: RealBusinessFlowNode = {
      id, name: kind === "action" ? action?.name || REAL_BUSINESS_ACTION_LABELS[actionType] : `新${FLOW_NODE_KIND_LABELS[kind]}`, kind, enabled: true, scope: "user",
      ...(action ? { action } : {}),
      ...(kind === "loop" ? { loop: { count: 1 } } : {}),
      ...(kind === "random" ? { branches: [{ id: `${id}-a`, weight: 1, children: [] }] } : {}),
      ...(kind === "condition" ? { condition: "变量名 == 值" } : {})
    };
    patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: appendFlowNode(activeRealBusinessScenario.flow, parentID, node) });
    // 新增容器后必须选中新容器；只有新增动作才保留父容器选中，便于连续插入动作时持续嵌套。
    setSelectedRealBusinessFlowNode(kind === "action" && flowNodeKeepsSelection(parent) ? parentID : id);
  };

  const addRealBusinessFlowAsset = (value: string) => {
    const asset = realBusinessFlowAssetMap.get(value);
    if (asset) addRealBusinessFlowNode("action", asset.action, asset);
  };

  const addRealBusinessRandomBranch = (nodeID: string) => {
    if (!activeRealBusinessScenario?.flow) return;
    const branchID = `branch-${Date.now()}`;
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      flow: updateFlowNode(activeRealBusinessScenario.flow, nodeID, (node) => ({
        ...node,
        branches: [...(node.branches || []), { id: branchID, weight: 1, children: [] }]
      }))
    });
  };

  const patchRealBusinessRandomBranch = (nodeID: string, branchID: string, patch: Partial<NonNullable<RealBusinessFlowNode["branches"]>[number]>) => {
    if (!activeRealBusinessScenario?.flow) return;
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      flow: updateFlowNode(activeRealBusinessScenario.flow, nodeID, (node) => ({
        ...node,
        branches: (node.branches || []).map((branch) => branch.id === branchID ? { ...branch, ...patch } : branch)
      }))
    });
  };

  const addRealBusinessBranchAction = (nodeID: string, branchID: string, actionType: RealBusinessScenarioStep["action"], elseBranch = false) => {
    if (!activeRealBusinessScenario?.flow) return;
    const id = `node-${Date.now()}`;
    const action = newRealBusinessStep(actionType, activeRealBusinessScenario.steps.length);
    const child: RealBusinessFlowNode = { id, name: action.name, kind: "action", enabled: true, scope: "user", action };
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      flow: updateFlowNode(activeRealBusinessScenario.flow, nodeID, (node) => {
        if (node.kind === "random") {
          return { ...node, branches: (node.branches || []).map((branch) => branch.id === branchID ? { ...branch, children: [...(branch.children || []), child] } : branch) };
        }
        return elseBranch ? { ...node, elseChildren: [...(node.elseChildren || []), child] } : { ...node, children: [...(node.children || []), child] };
      })
    });
    setSelectedRealBusinessFlowNode(id);
  };

  const addRealBusinessBranchAsset = (nodeID: string, branchID: string, value: string, elseBranch = false) => {
    const asset = realBusinessFlowAssetMap.get(value);
    if (!asset || !activeRealBusinessScenario?.flow) return;
    const id = `node-${Date.now()}`;
    const action = newRealBusinessAssetStep(asset, activeRealBusinessScenario.steps.length);
    const child: RealBusinessFlowNode = { id, name: action.name, kind: "action", enabled: true, scope: "user", action };
    patchRealBusinessScenario(activeRealBusinessScenario.id, {
      flow: updateFlowNode(activeRealBusinessScenario.flow, nodeID, (node) => {
        if (node.kind === "random") {
          return { ...node, branches: (node.branches || []).map((branch) => branch.id === branchID ? { ...branch, children: [...(branch.children || []), child] } : branch) };
        }
        return elseBranch ? { ...node, elseChildren: [...(node.elseChildren || []), child] } : { ...node, children: [...(node.children || []), child] };
      })
    });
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

  const realBusinessWorkloadPlan = model.workloadPlan || migrateLegacyWorkloadPlan(model).plan;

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

  const realBusinessWorkloadScenarios = useMemo(() => {
    if (realBusinessWorkloadPlan.kind === "online") return realBusinessSelectedScenarios;
    const flowIds = new Set(realBusinessWorkloadPlan.behaviors.map((behavior) => behavior.flow_ref));
    return model.realBusiness.scenarios.filter((scenario) => flowIds.has(scenario.id));
  }, [model.realBusiness.scenarios, realBusinessSelectedScenarios, realBusinessWorkloadPlan]);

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
    const allocatedUsers = realBusinessWorkloadPlan.behaviors.reduce((total, behavior) => total + Number(behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * realBusinessWorkloadPlan.population.target_online_users)), 0);
    const behaviorText = realBusinessWorkloadPlan.behaviors.map((behavior) => {
      const users = Number(behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * realBusinessWorkloadPlan.population.target_online_users));
      const scenario = model.realBusiness.scenarios.find((item) => item.id === behavior.flow_ref);
      return `${scenario?.name || behavior.name}(${users}人)`;
    });
    const onlineOnlyUsers = Math.max(0, realBusinessWorkloadPlan.population.target_online_users - allocatedUsers);
    if (onlineOnlyUsers > 0) behaviorText.push(`仅保持在线(${onlineOnlyUsers}人)`);
    const scenarioText = behaviorText.join("，") || `仅保持在线(${realBusinessWorkloadPlan.population.target_online_users}人)`;
    const agentText = model.run.remoteEnabled
      ? selectedAgents.map((agent) => `${agentDisplayName(agent)}(${clampPercent(agentWeights[agent.id] || 0)}%)`).join("，") || "未选择"
      : "本地Agent";
    const modelText = effectiveRealBusinessLoadMode === "fixed" ? "固定用户规模" : "阶梯用户规模";
    return { modelText, scenarioText, agentText, durationSec: realBusinessPlannedDurationSec };
  }, [agentWeights, effectiveRealBusinessLoadMode, model.realBusiness.scenarios, model.run.remoteEnabled, realBusinessPlannedDurationSec, realBusinessWorkloadPlan, selectedAgents]);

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
        if (!enabled.length) return;
        const concurrencySum = enabled.reduce((acc, item) => acc + Number(item.concurrency || 0), 0);
        const weightSum = enabled.reduce((acc, item) => acc + Number(item.weight || 0), 0);
        if (concurrencySum <= 0 && weightSum !== 100) issues.push(`${stage.name || stage.id} 使用权重分配时权重合计需要等于 100%`);
        if (concurrencySum > 0 && concurrencySum !== Number(stage.concurrency || 0)) issues.push(`${stage.name || stage.id} 场景并发合计为 ${concurrencySum}，需要等于阶段并发 ${stage.concurrency}`);
      });
    }
    const missingBusiness = realBusinessWorkloadScenarios.filter((scenario) =>
      effectiveRealBusinessSteps(scenario).some((step) => step.action === "business_access" && !(step.config.businessScenarioIds || []).length && !(step.config.businessInterfaceIds || []).length)
    );
    if (missingBusiness.length) issues.push(`业务访问动作未选择业务接口或业务场景：${missingBusiness.map((item) => item.name).join("、")}`);
    const emptyScenarios = realBusinessWorkloadScenarios.filter((scenario) => effectiveRealBusinessSteps(scenario).length === 0);
    if (emptyScenarios.length) issues.push(`以下业务场景没有可执行动作：${emptyScenarios.map((item) => item.name || item.id).join("、")}`);
    return issues;
  }, [effectiveRealBusinessLoadMode, model.realBusiness.stages, model.realBusiness.totalConcurrency, realBusinessAllocationMode, realBusinessAssignmentRows, realBusinessWorkloadScenarios]);

  const realBusinessDependencyIssues = useMemo(() => {
    return realBusinessWorkloadScenarios.flatMap((scenario) => analyzeRealBusinessScenarioDependencies(scenario, model));
  }, [model, realBusinessWorkloadScenarios]);

  const realBusinessStepOutputOptions = (step: RealBusinessScenarioStep) => {
    const assetVars = realBusinessAssetOutputVars(step, model);
    const currentVars = step.outputVars || [];
    return uniqueRealBusinessVars([...assetVars, ...currentVars, ...(REAL_BUSINESS_DEFAULT_OUTPUTS[step.action] || [])])
      .map((name) => ({
        label: assetVars.includes(name) ? `${name}（资产标记）` : name,
        value: name
      }));
  };

  const realBusinessReportScenarioPlanRows = useMemo(() => {
    if (realBusinessWorkloadPlan.kind !== "online" && realBusinessWorkloadPlan.behaviors.length) {
      return realBusinessWorkloadPlan.behaviors.map((behavior, index) => {
        const scenario = model.realBusiness.scenarios.find((item) => item.id === behavior.flow_ref);
        const enabledSteps = effectiveRealBusinessSteps(scenario);
        const users = Number(behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * realBusinessWorkloadPlan.population.target_online_users));
        return {
          key: behavior.id || `workload-scenario-${index}`,
          name: scenario?.name || behavior.name || behavior.flow_ref || "-",
          mode: "行为计划",
          concurrency: users,
          weight: realBusinessWorkloadPlan.population.target_online_users > 0 ? users / realBusinessWorkloadPlan.population.target_online_users * 100 : 0,
          steps: enabledSteps.map((step) => step.name || REAL_BUSINESS_ACTION_LABELS[step.action] || step.action).join(" -> "),
          stepCount: enabledSteps.length,
          dependencies: realBusinessDependencyIssues.filter((issue) => issue.scenarioId === behavior.flow_ref).length
        };
      });
    }
    return realBusinessSelectedScenarioRows.map((row, index) => {
      const scenario = model.realBusiness.scenarios.find((item) => item.id === row.scenarioId);
      const enabledSteps = effectiveRealBusinessSteps(scenario);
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
  }, [model.realBusiness.scenarios, realBusinessAllocationMode, realBusinessDependencyIssues, realBusinessSelectedScenarioRows, realBusinessWorkloadPlan]);

  const realBusinessBehaviorPreviewRows = useMemo(() => {
    const rows = realBusinessWorkloadPlan.behaviors.map((behavior, index) => {
      const scenario = model.realBusiness.scenarios.find((item) => item.id === behavior.flow_ref);
      const enabledSteps = effectiveRealBusinessSteps(scenario);
      const dependencyCount = realBusinessDependencyIssues.filter((issue) => issue.scenarioId === behavior.flow_ref).length;
      const users = Number(behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * realBusinessWorkloadPlan.population.target_online_users));
      return {
        key: behavior.id || `scenario-plan-${index}`,
        name: scenario?.name || behavior.name || behavior.flow_ref || "-",
        users,
        cadence: behavior.mode === "interval" ? `每 ${behavior.interval_sec || 0} 秒` : "持续执行",
        steps: enabledSteps.map((step) => step.name || REAL_BUSINESS_ACTION_LABELS[step.action] || step.action).join(" -> "),
        stepCount: enabledSteps.length,
        dependencies: dependencyCount
      };
    });
    const allocatedUsers = rows.reduce((total, row) => total + row.users, 0);
    const onlineOnlyUsers = Math.max(0, realBusinessWorkloadPlan.population.target_online_users - allocatedUsers);
    if (realBusinessWorkloadPlan.kind === "online" || onlineOnlyUsers > 0) {
      rows.push({
        key: "online-only-users",
        name: "仅保持在线",
        users: realBusinessWorkloadPlan.kind === "online" ? realBusinessWorkloadPlan.population.target_online_users : onlineOnlyUsers,
        cadence: "持续在线",
        steps: "认证、策略、隧道与在线维护",
        stepCount: 0,
        dependencies: 0
      });
    }
    return rows;
  }, [model.realBusiness.scenarios, realBusinessDependencyIssues, realBusinessWorkloadPlan]);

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

  const realBusinessPopulationPreviewRows = useMemo(() => {
    if (effectiveRealBusinessLoadMode !== "staircase") {
      return [{
        key: "steady",
        name: "固定用户规模",
        durationSec: realBusinessPlannedDurationSec,
        onlineUsers: realBusinessPeakConcurrency,
        behavior: realBusinessBehaviorPreviewRows.map((row) => `${row.name}:${row.users}人`).join("，") || "仅保持在线"
      }];
    }
    return realBusinessUnifiedLoadPlan.model === "staircase" ? realBusinessUnifiedLoadPlan.stages.map((stage, index) => ({
      key: stage.id,
      name: `阶梯阶段${index + 1}`,
      durationSec: Number(stage.transitionSec || 0) + Number(stage.holdSec || 0),
      onlineUsers: Number(stage.targetConcurrency || 0),
      behavior: model.realBusiness.stages.find((item) => item.id === stage.id)?.assignments?.length ? "使用阶段行为覆盖" : "沿用用户行为计划"
    })) : [];
  }, [effectiveRealBusinessLoadMode, model.realBusiness.stages, realBusinessBehaviorPreviewRows, realBusinessPeakConcurrency, realBusinessPlannedDurationSec, realBusinessUnifiedLoadPlan]);

  const realBusinessReportStagePlanRows = useMemo(() => {
    if (effectiveRealBusinessLoadMode !== "staircase") {
      return [{
        key: "steady",
        name: "固定并发",
        durationSec: realBusinessPlannedDurationSec,
        concurrency: realBusinessPeakConcurrency,
        assignments: realBusinessReportScenarioPlanRows.map((row) => `${row.name}:${row.mode === "权重" ? `${row.weight}%` : `${row.concurrency}并发`}`).join("，") || "-"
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
  }, [effectiveRealBusinessLoadMode, model.realBusiness.scenarios, model.realBusiness.stages, realBusinessPeakConcurrency, realBusinessPlannedDurationSec, realBusinessReportScenarioPlanRows]);

  const primaryRealBusinessScenario = () => {
    const workloadScenario = realBusinessWorkloadPlan.behaviors
      .map((behavior) => model.realBusiness.scenarios.find((scenario) => scenario.id === behavior.flow_ref))
      .find((scenario): scenario is RealBusinessScenario => Boolean(scenario));
    if (workloadScenario) return workloadScenario;
    const assigned = realBusinessAssignmentRows.find((item) => item.enabled && (Number(item.concurrency || 0) > 0 || Number(item.weight || 0) > 0));
    return model.realBusiness.scenarios.find((item) => item.id === assigned?.scenarioId) || enabledRealBusinessScenarios[0] || activeRealBusinessScenario;
  };

  const syncMixedScenarioFromRealBusiness = (concurrency: number) => {
    const scenario = primaryRealBusinessScenario();
    const steps = effectiveRealBusinessSteps(scenario);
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
      appListPollIntervalSec: Number(steps.find((step) => step.action === "app_list")?.schedule?.intervalSec || steps.find((step) => step.action === "app_list")?.config.intervalSec || model.mixedScenario.appListPollIntervalSec || 60),
      refreshTokenEnabled: hasRefresh,
      refreshTokenIntervalSec: Number(steps.find((step) => step.action === "refresh_token")?.schedule?.intervalSec || steps.find((step) => step.action === "refresh_token")?.config.intervalSec || model.mixedScenario.refreshTokenIntervalSec || 300),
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
        effectiveRealBusinessSteps(scenario)
          .filter((step) => step.action === "business_access")
          .flatMap((step) => step.config.businessScenarioIds || (step.assetRef?.kind === "business_scenario" ? [step.assetRef.id] : []))
      )
    );
    const interfaceIds = uniqueStrings(
      enabledRealBusinessScenarios.flatMap((scenario) =>
        effectiveRealBusinessSteps(scenario)
          .filter((step) => step.action === "business_access")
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
    const effectiveUnifiedPlan: UnifiedLoadPlan = agentPlan?.stages?.length ? { model: "staircase", stages: agentPlan.stages } : realBusinessUnifiedLoadPlan;
    const businessScenarios = selectedMixedBusinessScenarios();
    const effectiveCsv = getEffectiveCsvInput(model.environment.csvPath || model.run.csvPath);
    const controlScenarioIds = uniqueStrings(
      enabledRealBusinessScenarios.flatMap((scenario) =>
        effectiveRealBusinessSteps(scenario)
          .filter((step) => step.type === "control")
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
      ...(scenario.flow ? { flow: scenario.flow } : {}),
        steps: effectiveRealBusinessSteps(scenario).map((step) => ({
          id: step.id,
          enabled: step.enabled !== false,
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
    const standardPopulation = effectiveUnifiedPlan.model === "fixed"
      ? {
          target_online_users: Math.max(1, Number(effectiveUnifiedPlan.targetConcurrency || concurrency || 1)),
          ramp_up_sec: Math.max(0, Number(effectiveUnifiedPlan.rampUpSec || 0)),
          hold_sec: Math.max(1, Number(effectiveUnifiedPlan.holdSec || 1))
        }
      : {
          target_online_users: Math.max(1, ...effectiveUnifiedPlan.stages.map((stage) => Number(stage.targetConcurrency || 0))),
          ramp_up_sec: 0,
          hold_sec: Math.max(1, effectiveUnifiedPlan.stages.reduce((total, stage) => total + Number(stage.transitionSec || 0) + Number(stage.holdSec || 0), 0)),
          stages: effectiveUnifiedPlan.stages.map((stage) => ({
            id: stage.id,
            name: stage.name,
            target_online_users: Math.max(0, Number(stage.targetConcurrency || 0)),
            transition_sec: Math.max(0, Number(stage.transitionSec || 0)),
            hold_sec: Math.max(0, Number(stage.holdSec || 0))
          }))
        };
    const longestStableSec = effectiveUnifiedPlan.model === "fixed"
      ? standardPopulation.hold_sec
      : Math.max(0, ...effectiveUnifiedPlan.stages.map((stage) => Number(stage.holdSec || 0)));
    const baseWorkloadPlan = model.workloadPlan || migrateLegacyWorkloadPlan(model).plan;
    const standardWorkloadPlan: WorkloadPlan | undefined = longestStableSec > 0
      ? shardWorkloadPlan({
          ...baseWorkloadPlan,
          inputs: { user_data_ref: csvShard?.content ? `inline://${csvShard.startRow}-${csvShard.endRow}` : (effectiveCsv.path || effectiveCsv.displayName || "users.csv") }
        }, standardPopulation)
      : undefined;
    return {
      duration: `${Math.max(1, planDurationSec(effectiveUnifiedPlan))}s`,
      concurrency: Math.max(1, Number(agentPlan?.peakConcurrency || concurrency || mixed.concurrency || 1)),
      ramp_up: `${effectiveUnifiedPlan.model === "fixed" ? Math.max(0, Number(effectiveUnifiedPlan.rampUpSec || 0)) : 0}s`,
      load_plan: effectiveUnifiedPlan,
      ...(standardWorkloadPlan ? { workload_plan: standardWorkloadPlan } : {}),
      log_mode: mixedLogDetailMode ? "debug" : "compact",
      // 实时摘要只按全局日志拉取频率写入，运行时观测与日志刷新保持一致。
      live_summary_interval_sec: Math.max(1, Math.min(60, Number(model.run.remotePullSec || 5))),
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

  const applyMixedScenarioResults = async (jobs: ExecutionJob[]) => {
    const summaries = jobs.map((job) => job.summary).filter(Boolean);
    if (!summaries.length) {
      const emptySummary = {
        kind: "mixed_journey_multi_agent",
        total_users: model.realBusiness.totalConcurrency,
        completed_users: 0,
        failed_users: jobs.length,
        stages: { agent: { success: 0, fail: Math.max(1, jobs.length), rps: 0, p95_ms: 0 } },
        failure_top: jobs.map((job) => ({ stage: "agent", reason: `${job.label}: ${job.error || job.status || "未返回summary"}`, count: 1 }))
      };
      setSummaryRaw(emptySummary);
      setRows([]);
      setResultSource("mixed");
      setRunAssessment({ state: "inconclusive", title: "无法判断", confidence: "low", limitations: ["没有 Agent 返回有效结果"], recommendations: ["检查 Agent 任务和执行日志后重新测试"] });
      return emptySummary;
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
    // 实时观测合并各 Agent 的当前用户快照，累计场景次数不参与用户状态计算。
    const mergeCurrentUserStates = () => {
      const keys = ["pending", "initializing", "ready", "online", "business_running", "cleanup", "done", "failed"];
      return summaries.reduce((merged: Record<string, number>, summary: any) => {
        const states = summary?.metric_model?.user_states || summary?.user_states || {};
        keys.forEach((key) => { merged[key] = Number(merged[key] || 0) + Number(states[key] || 0); });
        return merged;
      }, {});
    };
    const mergeActionMetrics = () => {
      const byID = new Map<string, any>();
      summaries.forEach((summary: any) => {
        const metrics = Array.isArray(summary?.metric_model?.action_metrics)
          ? summary.metric_model.action_metrics
          : Array.isArray(summary?.action_metrics) ? summary.action_metrics : [];
        metrics.forEach((metric: any, index: number) => {
          const key = String(metric?.action_id || metric?.step_id || metric?.action || metric?.name || `action-${index}`);
          const current = byID.get(key) || { ...metric, action_id: key, samples: 0, success: 0, fail: 0, skipped: 0, rps: 0, avg_ms: 0, p95_ms: 0, p99_ms: 0, _weightedSamples: 0, _reasons: new Set<string>(), _missingVars: new Set<string>() };
          const samples = Number(metric?.samples || Number(metric?.success || 0) + Number(metric?.fail || 0));
          current.samples += samples;
          current.success += Number(metric?.success || 0);
          current.fail += Number(metric?.fail || 0);
          current.skipped += Number(metric?.skipped || 0);
          current.rps += Number(metric?.rps || 0);
          current.avg_ms += Number(metric?.avg_ms || metric?.avgMs || 0) * samples;
          current._weightedSamples += samples;
          current.p95_ms = Math.max(Number(current.p95_ms || 0), Number(metric?.p95_ms || metric?.p95Ms || 0));
          current.p99_ms = Math.max(Number(current.p99_ms || 0), Number(metric?.p99_ms || metric?.p99Ms || 0));
          if (metric?.reason) current._reasons.add(String(metric.reason));
          (Array.isArray(metric?.missing_vars) ? metric.missing_vars : []).forEach((name: string) => current._missingVars.add(name));
          byID.set(key, current);
        });
      });
      return [...byID.values()].map((metric) => ({
        ...metric,
        avg_ms: metric._weightedSamples > 0 ? metric.avg_ms / metric._weightedSamples : 0,
        reason: [...metric._reasons].slice(0, 5).join("；"),
        missing_vars: [...metric._missingVars],
        _weightedSamples: undefined,
        _reasons: undefined,
        _missingVars: undefined
      }));
    };
    const mergedUserStates = mergeCurrentUserStates();
    const mergedActionMetrics = mergeActionMetrics();
    const mergedStepResults = summaries.length === 1 && Array.isArray(summaries[0]?.step_results)
      ? summaries[0].step_results
      : mergedActionMetrics;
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
      user_states: mergedUserStates,
      metric_model: { user_states: mergedUserStates, action_metrics: mergedActionMetrics },
      action_metrics: mergedActionMetrics,
      step_results: mergedStepResults,
      failure_top: mergeFailureTop(),
      thresholds: mergeThresholds(),
      failure_samples: mergeFailureSamples(),
      scenario_results: summaries.flatMap((item: any) => Array.isArray(item?.scenario_results) ? item.scenario_results : [])
    };
    if (summaries.length === 1) {
      mixedSummary.user_states = mergedUserStates;
      mixedSummary.metric_model = { ...(mixedSummary.metric_model || {}), user_states: mergedUserStates, action_metrics: mergedActionMetrics };
      mixedSummary.action_metrics = mergedActionMetrics;
      mixedSummary.step_results = mergedStepResults;
    }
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
    const monitoringCoverage: { expected: number; reporting: number } = monitoringSnapshotRef.current?.coverage || { expected: 0, reporting: 0 };
    const validities = summaries.map((summary: any) => summary?.agent_validity).filter(Boolean);
    const workload = model.workloadPlan || migrateLegacyWorkloadPlan(model).plan;
    const elapsedSec = Number(mixedSummary.elapsed_sec || 0);
    const stableDurationSec = Math.max(0, elapsedSec - Number(workload.population.ramp_up_sec || 0));
    const totalRequests = Number(mergedBusiness?.total_requests || mixedSummary.business?.total_requests || 0);
    const failedRequests = Number(mergedBusiness?.failed_count || mixedSummary.business?.failed_count || 0);
    let assessedSummary = mixedSummary;
    try {
      const response = await proxyAgent(managerBase, "/api/assessment/evaluate", "POST", {
        run_id: String(activeHistoryIdRef.current || ""),
        execution_status: jobs.every((job) => job.status === "done") ? "completed" : "failed",
        workload,
        agent_validities: validities,
        peak_online_users: Number(mixedSummary.peak_online_users || mixedSummary.online_effective_peak || 0),
        stable_duration_sec: stableDurationSec,
        total_requests: totalRequests,
        failed_requests: failedRequests,
        monitoring_required: Boolean(model.monitoring.enabled),
        monitoring_expected: Number(monitoringCoverage.expected || 0),
        monitoring_reporting: Number(monitoringCoverage.reporting || 0),
        data_complete: summaries.length === jobs.length && summaries.every((summary: any) => Boolean(summary && typeof summary === "object"))
      });
      const output = response as { result_summary?: any; assessment?: any };
      setRunAssessment(output.assessment || null);
      assessedSummary = { ...mixedSummary, result_summary: output.result_summary, assessment: output.assessment };
      setSummaryRaw(assessedSummary);
      setRows(parseSummaryObject(assessedSummary));
    } catch (error) {
      const fallback = { state: "inconclusive", title: "无法判断", confidence: "low", limitations: [`统一结论服务不可用：${(error as Error).message}`], recommendations: ["检查 Manager 结论接口后重新测试"] };
      setRunAssessment(fallback);
      assessedSummary = { ...mixedSummary, assessment: fallback };
      setSummaryRaw(assessedSummary);
    }
    return assessedSummary;
  };

  useEffect(() => {
    const mixedJobs = executionJobs.filter((job) => String(job.jobId || "").startsWith("mixed-"));
    if (!mixedJobs.length || !mixedJobs.every((job) => isTerminalJobStatus(job.status))) return;
    const currentKind = summaryRaw && !Array.isArray(summaryRaw) ? String(summaryRaw.kind || "") : "";
    const hasCurrentData = summaryRaw && !Array.isArray(summaryRaw)
      && (Object.keys(summaryRaw.stages || {}).length > 0 || Array.isArray(summaryRaw.scenario_results));
    if (currentKind.startsWith("mixed_journey") && hasCurrentData) return;
    const merged = mergeSummaries(mixedJobs.map((job) => job.summary));
    if (!merged || !String(merged.kind || "").startsWith("mixed_journey")) return;
    // 历史记录可能来自旧版本的 summary 数组，终态任务可重新合并为结果页可识别对象。
    setSummaryRaw(merged);
    setRows(parseSummaryObject(merged));
    setResultSource("mixed");
  }, [executionJobs, summaryRaw]);

  const startTunnelTest = async (overrides: Partial<TunnelTestConfig> = {}, options: { completionBehavior?: "result" | "stay"; historyId?: string; holdMonitoring?: boolean; blackholeRetryAttempt?: number; blackholeRunId?: string; terminalRetry?: boolean } = {}) => {
    const tunnelConfig: TunnelTestConfig = { ...model.tunnel, ...overrides };
    const blackholeAttempt = options.blackholeRetryAttempt || 0;
    // 黑名单按「执行轮次」清空：一轮峰值探测的十几档共用同一个 blackholeRunId，
    // 坏命名空间要跨档排除（每档重新踩同一个黑洞只会让整轮白跑）；用户重新发起
    // 一轮新的执行（新的 runId）才清空，避免上一轮的坏池影响这一轮。
    const blackholeRunId = options.blackholeRunId || options.historyId || "adhoc";
    if (blackholeAttempt === 0 && tunnelBlackholeRunIdRef.current !== blackholeRunId) {
      tunnelBlackholeNamespacesRef.current = [];
      tunnelBlackholeRetryRef.current = null;
      tunnelBlackholeRunIdRef.current = blackholeRunId;
    }
    if (!tunnelStartGuardAllows(tunnelRunning, options.terminalRetry)) return false;
    if (warnOtherSpecialtyBusy(otherSpecialtyRunning("tunnel"))) return false;
    if (!tunnelConfig.enabled) {
      message.warning("请先开启网络链路专项开关");
      return false;
    }
    if (!tunnelConfig.autoServerEnabled && !tunnelConfig.server.trim()) {
      message.error("请填写 iperf3 Server 地址");
      return false;
    }
    if (tunnelConfig.port <= 0) {
      message.error("iperf3 端口必须大于 0");
      return false;
    }
    tunnelCompletionBehaviorRef.current = options.completionBehavior || "result";
    const runToken = tunnelRunTokenRef.current + 1;
    tunnelRunTokenRef.current = runToken;
    tunnelTerminalHandledTokenRef.current = 0;
    if (tunnelPollTimerRef.current) {
      window.clearInterval(tunnelPollTimerRef.current);
      tunnelPollTimerRef.current = null;
    }
    setTunnelPhase("starting");
    setTunnelRunning(true);
    setTunnelJobs([]);
    setTunnelSummaries([]);
    setTunnelSamples([]);
    setShowTunnelResourceTrends(true);
    setTunnelLog([`开始网络链路专项 ${new Date().toLocaleString()}`]);
    tunnelJobsRef.current = [];
    tunnelServerJobsRef.current = [];
    tunnelSamplesRef.current = [];
    lastTunnelStatusKeyRef.current = "";
    lastTunnelSummaryKeyRef.current = "";
    const monitoringHistoryId = options.historyId
      || `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
    activeHistoryIdRef.current = monitoringHistoryId;
    tunnelHoldMonitoringRef.current = Boolean(options.holdMonitoring);
    const workloadMonitoringNodeIds = [...selectedMonitoringNodeIds];
    if (!(await ensureMonitoringForWorkload(monitoringHistoryId, workloadMonitoringNodeIds))) {
      if (runToken === tunnelRunTokenRef.current) {
        setTunnelRunning(false);
        setTunnelPhase("failed");
      }
      tunnelHoldMonitoringRef.current = false;
      return false;
    }
    try {
      const configuredClientIds = (tunnelConfig.clientAgentIds || []).filter(Boolean);
      const targets = model.run.remoteEnabled && configuredClientIds.length
        ? pressureTestAgents
          .filter((agent) => agent.status === "online" && configuredClientIds.includes(agent.id))
          .map((agent) => ({ id: agent.id, label: agentDisplayName(agent), baseUrl: agent.base_url, host: agent.host }))
        : await resolveExecutionTargets();
      if (!targets.length) {
        throw new Error("请至少选择一个可用的 iperf3 Client Agent");
      }
      for (const target of targets) {
        const health = await fetchAgentHealth(target.baseUrl);
        if (!health.iperf3_available) {
          throw new Error(`${target.label} 执行端未找到可用 iperf3。请在终端管理中重新安装/更新 Agent，或在该机器安装 iperf3。health错误: ${health.iperf3_error || "-"}`);
        }
      }
      let clientTargets = targets;
      const clientPorts = allocateTunnelServerPorts(tunnelConfig.port, tunnelConfig.additionalServerPorts, targets.length);
      const portByAgent = new Map(targets.map((target, index) => [target.id, clientPorts[index]]));
      let serverHostOverride: string | undefined = undefined;

      // The iperf3 target address must be resolved from the selected Server
      // Agent BEFORE anything probes the tunnel. Reading model.tunnel.server
      // directly is wrong in auto mode: that field keeps whatever custom
      // address was last typed (often a stale host from an earlier run), so
      // the pool data-plane probe below would dial the old target and report
      // a bogus one-way tunnel while the real target was perfectly reachable.
      const resolveTunnelServerAddress = (): string => {
        if (!tunnelConfig.autoServerEnabled) return tunnelConfig.server.trim();
        if (!model.run.remoteEnabled) {
          const local = targets[0];
          const localHost = local?.host || safeUrlHostname(local?.baseUrl || "");
          if (!localHost) {
            throw new Error("已开启自动启动 Server Agent，但本地执行端未上报可作为 iperf3 Server 的网络地址");
          }
          return localHost;
        }
        const serverAgent = tunnelServerAgents.find((agent) => agent.id === tunnelConfig.serverAgentId);
        if (!serverAgent) {
          throw new Error("已开启自动启动 Server Agent，请先在终端管理中选择作为 iperf3 Server 的 Agent");
        }
        const host = tunnelAddressForAgent(serverAgent);
        if (!host || host.startsWith("agt-")) {
          throw new Error(`${agentDisplayName(serverAgent)} 未上报可作为 iperf3 Server 的网络地址，请更新该 Agent 后刷新终端状态`);
        }
        return host;
      };
      const effectiveServerAddress = resolveTunnelServerAddress();

            // 池级活性探针：陈旧握手（保活已停、对端不再应答）的池若被选中，iperf3
      // 只会耗尽超时后报 Operation timed out，页面永远拿不到根因。这里在选定
      // 命名空间前用 Agent 的握手探针逐池验证（要求刷新出新鲜握手），死池
      // 直接跳过；全部候选都死时把每个池的具体原因一起抛给页面，并指向
      // 「重建客户端池」这一本地动作，而不是含糊地怪被测端。
      const probeNamespaceDataPlane = async (baseUrl: string, namespace: string) => {
		try {
		  const hs = await proxyAgent(
			baseUrl,
			"/api/tunnel/handshake/probe",
			"POST",
			{ namespace, server_ip: effectiveServerAddress, server_port: tunnelConfig.port },
			20000,
			"tunnel-hs-" + (options.historyId || activeHistoryIdRef.current || "adhoc") + "" + baseUrl + "-" + namespace
		  ) as { ok?: boolean; message?: string };
		  if (hs?.ok === false) {
			return { ok: false, message: hs.message || ("命名空间 " + namespace + " 隧道数据面不可用") };
		  }
		  return { ok: true, message: "" };
		} catch (probeErr) {
		  const msg = String((probeErr as Error)?.message || "");
		  // 旧版本 Agent 没有握手探测接口（404）：降级为不拦截，保持原执行路径。
		  if (msg.includes("404")) return { ok: true, message: "" };
		  return { ok: false, message: msg || ("命名空间 " + namespace + " 握手探测失败") };
		}
	  };

      const resolveTargetNamespace = async (target?: { id: string; label: string }) => {
		const overrideNamespace = tunnelConfig.namespace?.trim();
		if (overrideNamespace && !model.run.remoteEnabled) {
		  return overrideNamespace;
		}
		if (!model.run.remoteEnabled) {
		  return undefined;
		}
		const healthRows = executionFutureDependencies.current.wireGuardClientHealthRows || [];
		const candidates: string[] = [];
		const pushCandidate = (ns?: string) => {
		  const value = String(ns || "").trim();
		  if (value && !candidates.includes(value) && !tunnelBlackholeNamespacesRef.current.includes(value)) candidates.push(value);
		};
		// probeBaseUrl 先算出来：下面查 Agent 存活池、后面探测数据面都要用。
		const probeBaseUrl = (target ? targets.find((item) => item.id === target.id)?.baseUrl : "") || targets[0]?.baseUrl || "";
		// 以 Agent 上的存活池为权威命名空间来源（poolScopedNamespacePrefix 会给每池加
		// jobID 哈希后缀，绝不能猜 -001），也不受页面陈旧闭包/健康明细影响。必须区分
		// "查到了池列表但没有存活池" 与 "池列表查询本身失败"：
		//  - 查到且无存活池 = 所有池都过期/TTL 清理了，直接报重建，不再拿页面里残留的
		//    旧命名空间（如已被清理的 sdp-client-7c3b2922）去探测然后甩锅给被测端；
		//  - 查询失败（网络/鉴权瞬时错误）才允许回退到页面候选兜底。
		let poolsFetchOk = false;
		const alivePools: Array<{ namespace_prefix?: string; client_count?: number; alive_clients?: number; expired?: boolean; last_used_at?: string; created_at?: string }> = [];
		try {
		  const data = await proxyAgent(probeBaseUrl, "/api/wireguard/pools", "GET") as { pools?: Array<{ pool_id?: string; clients_job_id?: string; namespace_prefix?: string; client_count?: number; ready_clients?: number; alive_clients?: number; expired?: boolean; last_used_at?: string; created_at?: string }> };
		  const pools = Array.isArray(data?.pools) ? data.pools : [];
		  poolsFetchOk = true;
		  pools
			.filter((pool) => !pool.expired && Number(pool.alive_clients || 0) > 0 && String(pool.namespace_prefix || "").trim())
			.sort((a, b) => String(b.last_used_at || b.created_at || "").localeCompare(String(a.last_used_at || a.created_at || "")))
			.forEach((pool) => alivePools.push(pool));
		} catch {
		  // 池列表查询失败，按 poolsFetchOk=false 走兜底。
		}
		if (poolsFetchOk && !alivePools.length) {
		  throw new Error("执行端 " + probeBaseUrl + " 上没有存活的 WireGuard 客户端池（Agent 返回的池全部已过期或已被 TTL 清理）。请先在「客户端专项」创建/重建客户端池，等待命名空间与握手就绪后再执行隧道验收；这不是被测业务侧的问题。");
		}
		const poolPrefixes = alivePools.map((pool) => String(pool.namespace_prefix || "").trim()).filter(Boolean);
		const nsBelongsToAlivePool = (ns?: string) => {
		  const value = String(ns || "").trim();
		  if (!value) return false;
		  return poolPrefixes.some((prefix) => value === prefix || value.startsWith(prefix + "-"));
		};
		const acceptCandidate = (ns?: string) => {
		  const value = String(ns || "").trim();
		  if (!value) return;
		  if (poolsFetchOk && !nsBelongsToAlivePool(value)) return;
		  pushCandidate(value);
		};
		// 页面显式指定的命名空间（准备阶段解析出的活跃命名空间）只是第一候选，不能
		// 直接短路：实测池内个别 peer 握手陈旧 / 数据面黑洞（-001 坏、-002 通），
		// 直接采用只会把 iperf3 送进 Operation timed out 的黑洞。改为照样探测，探不
		// 通就落到下面的池抽样候选。能查到存活池时，只采信属于某个存活池的命名空间，
		// 避免把已被 TTL 清理的旧池命名空间（如 sdp-client-7c3b2922）拿过来探测。
		acceptCandidate(overrideNamespace);
		if (target) {
		  const matchRow = healthRows.find((r) => r.ready && (r.agent === target.label || r.agent === target.id))
			|| healthRows.find((r) => r.agent === target.label || r.agent === target.id);
		  acceptCandidate(matchRow?.namespace);
		}
		acceptCandidate(healthRows.find((r) => r.ready)?.namespace || healthRows[0]?.namespace);
		// 一个池里有多个客户端命名空间：只探 -001 的话，一个坏 peer 就会把整个
		// 100 客户端池毙掉（实测同池 -001 握手陈旧而 -050 目标端口可达）。按序号
		// 抽样前几个命名空间逐一探测，探到第一个数据面可用的就用它。
		alivePools.forEach((pool) => {
		  const prefix = String(pool.namespace_prefix || "").trim();
		  if (!prefix) return;
		  const alive = Math.max(1, Number(pool.alive_clients || pool.client_count || 1));
		  const samples = Math.min(3, alive);
		  for (let index = 1; index <= samples; index += 1) {
		    pushCandidate(prefix + "-" + String(index).padStart(3, "0"));
		  }
		});
		if (!candidates.length) {
		  const prefix = model.wireguardClientSim.namespacePrefix || "sdp-client";
		  throw new Error("远程模式未找到就绪的 WireGuard 客户端命名空间（客户端健康明细为空或无 Ready 项，且无法从执行端 " + probeBaseUrl + " 读取存活池列表）。请先在「客户端专项」创建客户端池并等待 Ready 后再启动网络链路专项（默认前缀 " + prefix + "）。");
		}
		const failures: string[] = [];
		for (const ns of candidates) {
		  const res = await probeNamespaceDataPlane(probeBaseUrl, ns);
		  if (res.ok) return ns;
		  failures.push(ns + "：" + res.message);
		  // 本轮已确认不通的命名空间：后续档位与换池重试直接跳过，避免每档都在
		  // 同一个坏 peer 上浪费一次探针超时。
		  tunnelBlackholeNamespacesRef.current = Array.from(new Set([...tunnelBlackholeNamespacesRef.current, ns]));
		  if (failures.length >= 12) break;
		}
		throw new Error(
		  "所有候选 WireGuard 客户端池的隧道数据面都不可用（已跳过 " + failures.length + " 个候选命名空间仍全部失败，避免得出假结论）："
		  + failures.map((item, idx) => (idx + 1) + ". " + item).join("") 
		  + "请在「客户端专项」重建或清理这些客户端池后重试：握手刷新不出来的池，其隧道会话已经死了（iperf3 在这种池上只会报 Operation timed out）；这不是被测业务侧的问题。"
		);

      };
      const buildPayload = async (serverOverride?: string, target?: { id: string; label: string }) => ({
        server: (tunnelConfig.autoServerEnabled ? effectiveServerAddress : (serverOverride || tunnelConfig.server)).trim(),
        port: target ? portByAgent.get(target.id)! : tunnelConfig.port,
        protocol: tunnelConfig.protocol,
        duration_sec: tunnelConfig.durationSec,
        parallel: tunnelConfig.protocol === "udp" ? 1 : tunnelConfig.parallel,
        bandwidth: tunnelConfig.protocol === "udp" ? ((tunnelConfig.bandwidth || "").trim() || "100M") : "",
        reverse: tunnelConfig.protocol === "udp" ? false : Boolean(tunnelConfig.reverse),
        namespace: await resolveTargetNamespace(target),
        custom_args: tunnelConfig.customArgs?.trim() || undefined
      });
      let payload = await buildPayload();
      let topologyLine = `iperf3 Server: ${payload.server}`;
      if (tunnelConfig.autoServerEnabled) {
        const serverTarget = model.run.remoteEnabled
          ? tunnelServerAgents.map((agent) => ({ id: agent.id, label: agentDisplayName(agent), baseUrl: agent.base_url, serverHost: tunnelAddressForAgent(agent) })).find((target) => target.id === tunnelConfig.serverAgentId)
          : targets[0] ? { ...targets[0], serverHost: targets[0].host || safeUrlHostname(targets[0].baseUrl) } : undefined;
        if (!serverTarget) {
          throw new Error("已开启自动启动 Server Agent，请先在终端管理中选择作为 iperf3 Server 的 Agent");
        }
        for (const serverPort of clientPorts) {
          let serverData: RemoteStartResponse;
          try {
            serverData = await proxyAgent(serverTarget.baseUrl, "/api/tunnel/iperf3/server/start", "POST", { port: serverPort, bind_address: serverTarget.serverHost }, undefined, `tunnel-server-${options.historyId || activeHistoryIdRef.current || "adhoc"}-${serverPort}`) as RemoteStartResponse;
          } catch (startErr) {
            const errMsg = (startErr as Error).message || String(startErr);
            if (errMsg.includes("409") || errMsg.includes("already leased") || errMsg.includes("already running")) {
              // Manager 已持有 iperf lease，说明 Server 先前就起来了。沿用已经记下的
              // 真实任务 ID（准备阶段拿到的），否则合成 ID 在 Agent 上查不到任务，
              // 压测中就没法读它的 console 来画接收速率/丢包/Jitter 曲线。
              const existing = tunnelServerJobsRef.current.find((job) => job.port === serverPort && job.jobId && !job.jobId.startsWith("iperf-server-leased-"));
              serverData = existing
                ? { job_id: existing.jobId, status: existing.status || "running", command: existing.command || "" }
                : {
                  job_id: `iperf-server-leased-${serverPort}`,
                  status: "running",
                  command: `iperf3 -s -p ${serverPort} (already running)`
                };
            } else {
              throw new Error(formatAgentRequestError(errMsg, `${serverTarget.label} Server`));
            }
          }
          if (!serverData.job_id) throw new Error(`${serverTarget.label} Server 启动失败：执行端未返回任务ID`);
          const serverJob: TunnelExecutionJob = {
            kind: "tunnel",
            agentId: serverTarget.id,
            label: `${serverTarget.label} Server:${serverPort}`,
            port: serverPort,
            baseUrl: serverTarget.baseUrl,
            jobId: serverData.job_id,
            status: serverData.status || "running",
            startedAt: new Date().toISOString(),
            localStartedAtMs: Date.now(),
            command: serverData.command,
            durationSec: tunnelConfig.durationSec
          };
          tunnelServerJobsRef.current = [...tunnelServerJobsRef.current, serverJob];
          const serverHost = serverTarget.serverHost;
          if (!serverHost || serverHost.startsWith("agt-")) {
            throw new Error(`${serverTarget.label} 未上报可作为 iperf3 Server 的网络地址，请更新该 Agent 后刷新终端状态`);
          }
          serverHostOverride = serverHost;
          payload = await buildPayload(serverHost);
          topologyLine = `自动 Server: ${serverTarget.label} (${serverHost}:${serverPort})`;
          const nonServerTargets = targets.filter((target) => target.id !== serverTarget.id);
          clientTargets = nonServerTargets.length ? nonServerTargets : targets;
          setTunnelLog((prev) => [
            ...prev,
            `${topologyLine}`,
            `Server任务ID: ${serverTarget.label}:${serverData.job_id}`,
            `[${serverTarget.label} Server] ${serverData.command || ""}`
          ].slice(-200));
        }
      }
      const jobs: TunnelExecutionJob[] = [];
      const preparedPayloads = await Promise.all(clientTargets.map(async (target) => ({ target, payload: await buildPayload(serverHostOverride, target) })));
      await Promise.all(preparedPayloads.map(async ({ target, payload: targetPayload }) => {
        if (model.run.remoteEnabled && options.completionBehavior === "stay" && !targetPayload.namespace) {
          throw new Error("隧道吞吐量验收必须在 WireGuard 客户端网络命名空间中执行，未检测到可用命名空间，已终止执行以防物理机直连假达标。");
        }
        if (targetPayload.namespace) {
          // 握手前置检查：命名空间执行必须走虚拟隧道。配置齐全但对端数据面
          // 无应答时，iperf3 只会耗尽自己的超时再报 Operation timed out，
          // 这里先探握手，把根因直接摆到任务错误里。
          try {
            const hs = await proxyAgent(
              target.baseUrl,
              "/api/tunnel/handshake/probe",
              "POST",
               { namespace: targetPayload.namespace, server_ip: targetPayload.server, server_port: targetPayload.port },
              20000,
              `tunnel-hs-${options.historyId || activeHistoryIdRef.current || "adhoc"}-${target.baseUrl}`
            ) as { ok?: boolean; message?: string };
            if (hs?.ok === false) {
              throw new Error(formatAgentRequestError(hs.message || "WireGuard 握手未建立，对端 SDP 数据面无响应", target.label));
            }
          } catch (probeErr) {
            // 旧版本 Agent 没有握手探测接口（404）：降级为不拦截，保持原执行路径；
            // 其余错误照常上抛，由后续 iperf 启动暴露真实问题。
            if (!String((probeErr as Error)?.message || "").includes("404")) {
              throw probeErr;
            }
          }
        }
      }));
      const launches = await Promise.allSettled(preparedPayloads.map(async ({ target, payload: targetPayload }) => {
        let data: RemoteStartResponse;
        try {
          // 幂等键必须带档位参数与重试序号：Agent 按 X-Request-Id 把 job id 做成纯函数
// （tunnel-req-<hash>）。同一 historyId 下多档探测和换池重跑若共用一个键，重试
// 只会拿回同一个已经失败的任务（实测第 2 档超时后既没有新任务也没有 RETRY 日志，
// 页面表现为一永远停在正在采样）。
data = await proxyAgent(target.baseUrl, "/api/tunnel/iperf3/start", "POST", targetPayload, undefined, `tunnel-${options.historyId || activeHistoryIdRef.current || "adhoc"}-a${blackholeAttempt}-${tunnelConfig.protocol}-${(tunnelConfig.bandwidth || "auto").trim()}-${tunnelConfig.durationSec}-${target.baseUrl}`) as RemoteStartResponse;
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
          namespace: targetPayload.namespace,
          port: targetPayload.port,
          status: data.status || "running",
			startedAt: new Date().toISOString(),
          localStartedAtMs: Date.now(),
          command: data.command,
          durationSec: tunnelConfig.durationSec
        });
        tunnelJobsRef.current = jobs.slice();
      }));
      const failedLaunch = launches.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failedLaunch) throw failedLaunch.reason;
      tunnelJobsRef.current = jobs;
      setTunnelJobs(jobs);
      setLiveClockTick(Date.now());
      const historyId = monitoringHistoryId;
      await persistHistoryRecord({
        id: historyId,
        name: `网络链路专项 ${new Date().toLocaleString()}`,
        status: "running",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: "remote",
        domain: "tunnel",
        scenarioIds: [],
        scenarioNames: ["网络链路专项"],
        run: { ...model.run, durationSec: tunnelConfig.durationSec },
        jobs: [],
        tunnelJobs: jobs,
        tunnelSummaries: [],
        tunnelSamples: [],
        rows: [],
        trend: [],
			monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
			monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current)
      });
      setActiveHistoryId(historyId);
      activeHistoryIdRef.current = historyId;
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
        pollTunnelJobs(tunnelJobsRef.current, "status", runToken).catch((error) => {
          setTunnelLog((prev) => [...prev, `[ERR] ${(error as Error).message}`].slice(-200));
        });
      }, Math.max(1, model.run.remotePullSec) * 1000);
      await pollTunnelJobs(jobs, "status", runToken);
      message.success("已启动网络链路专项");
      // 数据面黑洞换池重试句柄：整轮最多 3 次尝试（首发 + 2 次换池）。
      if (blackholeAttempt < 2) {
        tunnelBlackholeRetryRef.current = {
          attempt: blackholeAttempt,
          run: (failedNamespace: string) => {
            tunnelBlackholeNamespacesRef.current = Array.from(new Set([...tunnelBlackholeNamespacesRef.current, failedNamespace]));
            // 换池必须让命名空间重新走握手 + 端口双检，不能沿用这一档 override 里的命名空间。
            const { namespace: _blackholed, ...retryConfig } = tunnelConfig;
            return startTunnelTest(retryConfig, {
              completionBehavior: options.completionBehavior,
              historyId: options.historyId,
              holdMonitoring: true,
              blackholeRetryAttempt: blackholeAttempt + 1,
              blackholeRunId,
              terminalRetry: true
            });
          }
        };
      }
      return true;
    } catch (error) {
      if (runToken !== tunnelRunTokenRef.current) return false;
      await Promise.allSettled(tunnelJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, `/api/tunnel/iperf3/${job.jobId}/stop`, "POST")));
      await stopTunnelServerJobs("启动失败回滚");
      try {
        await finalizeMonitoringForWorkload();
      } catch (monitoringError) {
        setTunnelLog((prev) => [...prev, `[WARN] 启动失败后资源监控归档失败: ${(monitoringError as Error).message}`].slice(-200));
      }
      tunnelHoldMonitoringRef.current = false;
      setTunnelRunning(false);
      setTunnelPhase("failed");
      if (tunnelPollTimerRef.current) {
        window.clearInterval(tunnelPollTimerRef.current);
        tunnelPollTimerRef.current = null;
      }
      const rawMessage = (error as Error).message;
      const friendlyMessage = rawMessage.includes("/api/tunnel/iperf3/start") && rawMessage.includes("HTTP 404")
        ? `${rawMessage}\n该 Agent 版本不支持网络链路专项，请在终端管理 > Agent手册 中重新安装/更新 quic-remote-agent 后再执行。`
        : rawMessage;
      setTunnelLog((prev) => [...prev, `[ERR] 启动失败: ${friendlyMessage}`].slice(-200));
      message.error(friendlyMessage);
      return false;
    }
  };

  const stopTunnelTest = async () => {
    if (!tunnelRunning && !tunnelJobsRef.current.length && !tunnelServerJobsRef.current.length) return;
    setTunnelPhase("stopping");
    try {
      await Promise.all(tunnelJobsRef.current.filter((job) => job.jobId).map((job) => proxyAgent(job.baseUrl, `/api/tunnel/iperf3/${job.jobId}/stop`, "POST")));
      await stopTunnelServerJobs("用户停止");
      setTunnelLog((prev) => [...prev, `触发停止: ${new Date().toLocaleString()}`].slice(-200));
      await pollTunnelJobs(tunnelJobsRef.current, "stop-status", tunnelRunTokenRef.current);
    } catch (error) {
      setTunnelPhase("failed");
      message.error(`停止隧道测试失败: ${(error as Error).message}`);
    }
  };

  const startRunMature = async () => {
    if (running) return;
    if (warnOtherSpecialtyBusy(otherSpecialtyRunning("control"))) return;
    setRunDomain("control");
    if (!getEffectiveCsvInput().content.trim() && !(activeEnvironment.csvPath.trim() || model.run.csvPath.trim())) {
      message.error("请先在测试环境中上传 CSV 文件，或填写执行端可读取的 CSV 路径");
      return;
    }
    const selectedScenarioIds = executionFutureDependencies.current.controlSelectedScenarioIds;
    if (!selectedScenarioIds.length) {
      message.error("请至少启用一个场景");
      return;
    }
    const stagedScenarioIds = controlLoadPlan.model === "staircase"
      ? uniqueStrings(controlLoadPlan.stages.flatMap((stage) => stageScenarioAssignments(stage, selectedScenarioIds)
        .filter((item) => selectedScenarioIds.includes(item.scenarioId))
        .map((item) => item.scenarioId)))
      : [];
    const monitoringHistoryId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
    activeHistoryIdRef.current = monitoringHistoryId;
    // 先落运行态再 await：启动守卫基于 state，await 窗口内双击会重复建任务/历史。
    setRunPhase("starting");
    setRunning(true);
    const controlPlannedSec = controlLoadPlan.model === "staircase"
      ? controlLoadPlan.stages.reduce((total, stage) => total + Number(stage.transitionSec || 0) + Number(stage.holdSec || 0), 0)
      : Number(controlLoadPlan.rampUpSec || 0) + Number(controlLoadPlan.holdSec || 0);
    controlDeadlineAtMs = Date.now() + (Math.max(60, controlPlannedSec) + 180 + Math.max(30, Number(model.run.remotePullSec || 5) * 3)) * 1000;
    controlStopAttemptedAtMs = 0;
    if (!(await ensureMonitoringForWorkload(monitoringHistoryId))) {
      setRunning(false);
      setRunPhase("idle");
      controlDeadlineAtMs = 0;
      activeHistoryIdRef.current = "";
      return;
    }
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
          // Hash-check the pool against the Agent's disk copy first: a rarely
          // changing CSV ships with the bundle or lands there on the first
          // push, and every later start dispatches by path alone.
          const csvInput = getEffectiveCsvInput();
          const csvDispatch = await resolveCsvDispatch({
            proxyAgent,
            baseUrl: target.baseUrl,
            content: csvInput.content,
            path: csvPathForAgentTarget(csvInput.path || activeEnvironment.csvPath || model.run.csvPath, target.baseUrl),
          });
          const payload = createRunPayload(content, peakConcurrency, { targetBaseUrl: target.baseUrl, loadPlan, csvDispatch });
          // Same history id + shard index => same key, so a retry after this
          // caller's own timeout re-attaches to the running job instead of
          // starting a second loader and doubling the load.
          const data = await proxyAgent(
            target.baseUrl,
            "/api/run/start",
            "POST",
            payload,
            undefined,
            `control-${monitoringHistoryId}-${scenarioIndex}-${i}`
          ) as RemoteStartResponse;
          if (!data.job_id) {
            throw new Error(`${target.label} 启动失败：执行端未返回任务ID`);
          }
          jobs.push({
            agentId: target.id,
            label: `${target.label}/${scenario.name}`,
            baseUrl: target.baseUrl,
            jobId: data.job_id,
            status: data.status || "running",
			startedAt: new Date().toISOString(),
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
      const historyId = monitoringHistoryId;
      const historyRecord: RunHistoryRecord = {
        id: historyId,
        name: `${scenarioNames.join(", ") || "未命名任务"} ${new Date().toLocaleString()}`,
        status: "running",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: model.run.remoteEnabled ? "remote" : "local",
        domain: "control",
        scenarioIds: executionScenarioIds,
        scenarioNames,
        run: { ...model.run },
          jobs,
          rows: [],
          trend: [],
			monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
			monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current)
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
      syncExecLog(() => [
        `开始执行 ${new Date().toLocaleString()}`,
        `执行端: ${jobs.map((job) => `${job.label}(${job.concurrency})`).join(", ")}`,
        `任务ID: ${jobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`,
        `执行场景快照: ${scenarioNames.map((name, index) => `${index + 1}. ${name}`).join(" | ")}`,
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`,
        ...jobs.map((job) => `[${job.label}] ${job.command || ""}`)
      ]);
      persistExecLog();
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
      appendExecLog([`[ERR] 启动失败: ${(e as Error).message}`]);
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
    if (warnOtherSpecialtyBusy(otherSpecialtyRunning("composite"))) return;
    const effectiveCsvPath = activeEnvironment.csvPath.trim() || model.run.csvPath.trim();
    const effectiveCsv = getEffectiveCsvInput(effectiveCsvPath);
    if (!effectiveCsv.content.trim() && !effectiveCsvPath) {
      message.error("真实业务场景压测需要 CSV 用户数据，请先在测试环境配置 CSV，或上传 CSV");
      return;
    }
    if (model.run.remoteEnabled && !effectiveCsv.content.trim()) {
      message.error("远程真实业务场景压测必须上传 CSV 内容，不能只填写执行端路径");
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
    const blockedReadiness = executionFutureDependencies.current.realBusinessReadinessRows.filter((row) => row.level === "block");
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
                { title: "建议动作", dataIndex: "action", width: 220, render: executionFutureDependencies.current.renderReadinessAction }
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

    let targets: Awaited<ReturnType<typeof resolveExecutionTargets>>;
    try {
      targets = await resolveExecutionTargets();
      if (model.run.remoteEnabled) {
        const unsupported = targets.filter((target: any) => !hasRealBusinessAgentCapability(target));
        if (unsupported.length) {
          throw new Error(`真实业务场景需要 Agent ${EXPECTED_AGENT_VERSION} 且上报 mixed_journey/real_business 能力，请先更新: ${unsupported.map((target: any) => `${target.label}=版本${target.version || "未知"}, mixed_journey=${target.mixed_journey ? "是" : "否"}, real_business=${target.real_business ? "是" : "否"}`).join(", ")}`);
        }
      }
      const preflightResults = await Promise.all(targets.map(async (target) => {
        try {
          return {
            target,
            result: await proxyAgent(target.baseUrl, "/api/preflight", "POST", {
              target_online_users: Math.max(1, Number(realBusinessPeakConcurrency || 1)),
              require_namespace: true
            }) as { status?: string; suggested_max_online_users?: number; reasons?: string[] }
          };
        } catch (error) {
          throw new Error(`${target.label} Agent 发压能力预检失败：${(error as Error).message}`);
        }
      }));
      const invalid = preflightResults.find(({ result }) => result.status === "invalid");
      if (invalid) {
        throw new Error(`${invalid.target.label} Agent 发压能力无效：${(invalid.result.reasons || []).join("；") || "请检查 Agent 资源和 namespace 能力"}`);
      }
    } catch (error) {
      message.error(`真实业务场景启动前检查失败：${(error as Error).message}`);
      return;
    }

    const monitoringHistoryId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
    if (!(await ensureMonitoringForWorkload(monitoringHistoryId))) return;
    activeHistoryIdRef.current = monitoringHistoryId;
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
        `动作链: ${effectiveRealBusinessSteps(primaryScenario).map((step) => step.name || REAL_BUSINESS_ACTION_LABELS[step.action]).join(" -> ") || "无可执行动作"}`,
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
        const allocation = allocations[i] || 0;
        if (allocation <= 0) continue;
        let data: RemoteStartResponse;
        try {
          data = await proxyAgent(target.baseUrl, "/api/mixed/start", "POST", createMixedJourneyPayload(allocation, csvShards[i], target.baseUrl, agentPlans[i]), undefined, `mixed-${activeHistoryIdRef.current || "adhoc"}-${i}`) as RemoteStartResponse;
        } catch (error) {
          const messageText = (error as Error).message || "";
          if (messageText.includes("HTTP 404") || messageText.includes("404 page not found")) {
            throw new Error(`${target.label} Agent 不支持真实业务场景接口 /api/mixed/start。当前运行包没有 mixed_journey/real_business 能力，请在终端管理更新 Agent 到 ${EXPECTED_AGENT_VERSION} 后重试。原始错误: ${messageText}`);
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
			startedAt: new Date().toISOString(),
          command: data.command,
          concurrency: allocation,
          durationSec: realBusinessPlannedDurationSec
        });
      }
      executionJobsRef.current = mixedJobs;
      setExecutionJobs(mixedJobs);
      const historyId = monitoringHistoryId;
      await persistHistoryRecord({
        id: historyId,
        name: `真实业务场景 ${new Date().toLocaleString()}`,
        status: "running",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: model.run.remoteEnabled ? "remote" : "local",
        domain: "composite",
        scenarioIds: realBusinessSelectedScenarios.map((scenario) => scenario.id),
        scenarioNames: realBusinessSelectedScenarios.map((scenario) => scenario.name),
        run: { ...model.run, concurrency: model.realBusiness.totalConcurrency, durationSec: realBusinessPlannedDurationSec },
        jobs: mixedJobs,
        wireGuardClientHealthRows: executionFutureDependencies.current.reportWireGuardClientRows,
        rows: [],
        trend: [],
			monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
			monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current)
      });
      setActiveHistoryId(historyId);
      activeHistoryIdRef.current = historyId;
      setRemoteJobId(mixedJobs.map((job) => `${job.label}:${job.jobId}`).join(" | "));
      setCompositePhase("running");
      appendCompositeLog([
        `mixed job: ${mixedJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`,
        `本轮计划: ${realBusinessPlanSummary.modelText} / ${realBusinessPlanSummary.scenarioText} / ${formatDurationSec(realBusinessPlanSummary.durationSec)}`,
        `Agent分片: ${mixedJobs.map((job) => `${job.label}=${job.concurrency}`).join(", ")}`,
        `日志拉取频率: ${Math.max(1, model.run.remotePullSec)}s`
      ]);

      let currentJobs = mixedJobs;
      const realBusinessSteps = realBusinessWorkloadScenarios.flatMap((scenario) => effectiveRealBusinessSteps(scenario));
      const realBusinessNeedsTunnel = realBusinessSteps.some((step) => step.action === "create_client" || step.action === "wait_ready");
      const realBusinessReadyTimeoutSec = Math.max(0, ...realBusinessSteps
        .filter((step) => step.action === "wait_ready")
        .map((step) => Math.max(Number(step.schedule?.waitTimeoutSec || 0), Number(step.config.waitSec || 0))));
      const deadlineBudget = realBusinessDeadlineBudget({
        plannedDurationSec: realBusinessPlannedDurationSec,
        remotePullSec: model.run.remotePullSec,
        needsTunnel: realBusinessNeedsTunnel,
        requestTimeoutSec: model.realBusiness.timeoutSec,
        readyTimeoutSec: realBusinessReadyTimeoutSec
      });
      const hardDeadlineMs = Date.now() + deadlineBudget.totalSec * 1000;
      appendCompositeLog([
        `结束保护预算: 业务计划 ${formatDurationSec(deadlineBudget.plannedDurationSec)} + 初始化缓冲 ${formatDurationSec(deadlineBudget.initializationGraceSec)} + 拉取缓冲 ${formatDurationSec(deadlineBudget.pullGraceSec)} = ${formatDurationSec(deadlineBudget.totalSec)}`,
        "Agent 提前正常结束时立即收敛；仅在超过上述前端保护预算后才自动停止未结束任务。"
      ]);
      let autoStoppedByDeadline = false;
      while (compositeRunningRef.current && !currentJobs.every((job) => isTerminalJobStatus(job.status))) {
        if (Date.now() > hardDeadlineMs) {
          autoStoppedByDeadline = true;
          appendCompositeLog([`[WARN] 真实业务场景压测触发前端结束保护：业务计划 ${formatDurationSec(deadlineBudget.plannedDurationSec)} + 初始化缓冲 ${formatDurationSec(deadlineBudget.initializationGraceSec)} + 拉取缓冲 ${formatDurationSec(deadlineBudget.pullGraceSec)} 已用尽，开始自动停止未结束 Agent 并拉取部分结果。`]);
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
                finishedAt: normalizeFinishedAt(data.finished_at) || new Date().toISOString(),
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
          status: (() => {
            const raw = String(data.status || job.status || "").trim().toLowerCase();
            if (raw === "completed" || raw === "complete" || raw === "success" || raw === "succeeded") return "done";
            if (raw === "error" || raw === "fail" || raw === "failure") return "failed";
            if (raw === "cancelled" || raw === "canceled") return "stopped";
            return String(data.status || job.status);
          })(),
            finishedAt: normalizeFinishedAt(data.finished_at) || (isTerminalJobStatus(data.status || job.status) ? new Date().toISOString() : normalizeFinishedAt(job.finishedAt)),
            command: data.command || job.command,
            error: mixedJobErrorDetail({ ...job, status: data.status || job.status, error: data.error || "", summary: data.summary || job.summary }),
            outputDir: data.output_dir || job.outputDir,
            // Agent 状态接口优先返回 live_summary；每个日志拉取周期都写回，观测卡片才能随全局频率刷新。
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
      const finalMixedSummary = await applyMixedScenarioResults(currentJobs);
      const updatedHistory = updateRunHistory(historyId, {
        jobs: currentJobs,
        status: failedMixedJobs.length ? "failed" : "done",
        finishedAt: new Date().toISOString(),
			summary: finalMixedSummary,
			// 历史对比/历史报告读的是 rows 与 businessSummary；真实业务记录缺这两项
			// 会让对比表全 0。rows 与结果页同源（parseSummaryObject(assessment)）。
			rows: parseSummaryObject(finalMixedSummary),
			businessSummary: (finalMixedSummary as any)?.business && typeof (finalMixedSummary as any).business === "object"
				? (finalMixedSummary as any).business
				: undefined,
			monitoring: monitoringHistorySummary(monitoringSnapshotRef.current),
			monitoringSnapshot: monitoringHistorySnapshot(monitoringSnapshotRef.current)
      });
      if (updatedHistory) upsertManagerHistory(managerBase, updatedHistory).catch(() => undefined);
      setHistory(listRunHistory());
      if (autoStoppedByDeadline) {
        setCompositePhase("failed");
        compositeRunningRef.current = false;
        setCompositeRunning(false);
        appendCompositeLog([`[ERR] 真实业务场景压测超过前端结束保护预算 ${formatDurationSec(deadlineBudget.totalSec)} 后仍未结束，已自动停止 Agent 任务并保留可拉取的部分结果。`]);
        message.warning("真实业务场景触发前端结束保护，已保留部分结果用于定位");
        monitoringAutoManagedRef.current = false;
        try {
          await finalizeMonitoringForWorkload();
        } catch (error) {
          appendCompositeLog([`[WARN] 资源监控归档失败: ${(error as Error).message}`]);
        }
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
      monitoringAutoManagedRef.current = false;
      // Agent 已终态时先冻结运行态，监控归档不能继续驱动倒计时和执行中状态。
      compositeRunningRef.current = false;
      setCompositeRunning(false);
      // Agent 已全部结束即可提示；后续监控归档仍会继续写入结果。
      showCompletionNotice("真实业务场景压测", currentJobs, "scenario");
      try {
        await finalizeMonitoringForWorkload();
      } catch (error) {
        appendCompositeLog([`[WARN] 资源监控归档失败: ${(error as Error).message}`]);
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
      // 导入的 summary 属于当前页面而非任何历史任务：清掉 activeHistoryId
      // 门禁与旧任务列表，否则结果页会按旧 domain 把刚导入的数据挡成“不是本专项”。
      activeHistoryIdRef.current = "";
      setActiveHistoryId("");
      setExecutionJobs([]);
      executionJobsRef.current = [];
      message.success("summary.json 导入成功");
    } catch {
      message.error("summary.json 格式错误");
    }
  };

  const currentReportDomain: ReportDomain = reportScope === "composite" ? "composite" : reportDomainSelection;
  const hasRealBusinessEvidence = resultSource === "mixed" || String(summaryRaw?.kind || "").startsWith("mixed_journey");
  const currentReportDomainLabel = ({
    realBusiness: "真实业务场景",
    control: "控制层",
    business: "业务访问",
    wireguard: "客户端",
    tunnel: "网络链路",
    composite: "综合"
  } as Record<ReportDomain, string>)[currentReportDomain];
  const openSpecialtyReport = (preferredRecord?: RunHistoryRecord) => {
    const record = preferredRecord
      || history.find((item) => item.id === activeHistoryId)
      || history.find((item) => historyCompareIds.includes(item.id));
    setReportScope("specialty");
    setReportDomainSelection(reportDomainFromHistoryRecord(record));
    setView("report");
  };
  const reportBusinessUrl = wireGuardBusinessScenarios
    .flatMap((scenario) => scenario.steps || [])
    .map((step) => wireGuardClientBusiness.interfaces.find((item) => item.id === step.interface_id)?.url || "")
    .find(Boolean) || model.wireguardClientSim.businessProbeUrl;
  const buildCurrentReportMeta = (): ReportMeta => {
    const record = history.find((item) => item.id === activeHistoryId);
    if (record && (reportScope === "composite" || taskReportDomain(record) === currentReportDomain)) {
      return buildTaskReportInput(record, model.scenarios).meta;
    }
    return ({
    // 验收页落定的目标对照结论：报告的“验收目标对照”章节直接用它，
    // 页面与导出报告不会出现两套结论。
    acceptance: record?.acceptanceVerdicts?.filter((verdict) => verdict.testRunId === record.id) || [],
    jobId: activeHistoryId || remoteJobId || "-",
    status: remoteStatus || runPhase,
    source: resultSource || (remoteJobId ? "执行任务" : "当前页面"),
    scope: reportScope,
    domain: currentReportDomain,
    domainLabel: currentReportDomainLabel,
    generatedAt: new Date().toLocaleString(),
    mode: model.run.remoteEnabled ? "remote" : "local",
    host: activeEnvironment.controllerHost || model.run.host,
    port: activeEnvironment.controllerPort || model.run.port,
    durationSec: resultSource === "mixed" ? realBusinessPlannedDurationSec : model.run.durationSec,
    concurrency: resultSource === "mixed" ? model.realBusiness.totalConcurrency : model.run.concurrency,
    scenarioNames: resultSource === "mixed" ? realBusinessSelectedScenarios.map((scenario) => scenario.name) : executionFutureDependencies.current.runRows.filter((scenario) => runEnabled[scenario.id]).map((scenario) => scenario.name),
    agents: executionJobs.map((job) => `${job.label}:${job.baseUrl}`),
    environment: { ...model.environment, businessBaseUrl: reportBusinessUrl || model.environment.businessBaseUrl },
    composite: model.composite,
    wireguardClientSim: { ...model.wireguardClientSim, businessProbeUrl: reportBusinessUrl || model.wireguardClientSim.businessProbeUrl },
    // The Agent self-reported limits decide whether the numbers above can be
    // read the way a reader will read them (e.g. connection reuse changes what
    // a per-second connection rate costs), so the report must carry them.
    runtimeLimitations: [...new Set(executionJobs.flatMap((job) => Array.isArray((job.summary as any)?.runtime_limitations) ? ((job.summary as any).runtime_limitations as unknown[]).map((item) => String(item)) : []))],
    realBusinessPlan: {
      model: realBusinessPlanSummary,
      scenarios: realBusinessReportScenarioPlanRows,
      stages: realBusinessReportStagePlanRows,
      agents: realBusinessAgentPlanRows
    },
    realBusinessAttribution: {
      primary: executionFutureDependencies.current.mixedPrimaryBottleneck,
      rows: executionFutureDependencies.current.mixedFailureAttributionRows,
      evidence: executionFutureDependencies.current.mixedFailureEvidenceRows
    },
    metricMappings: executionFutureDependencies.current.realBusinessMetricRows,
    realBusinessCapacity: executionFutureDependencies.current.realBusinessCapacityConclusionRows,
    realBusinessAcceptance: executionFutureDependencies.current.realBusinessAcceptanceConclusion,
    assessment: runAssessment,
    aiAnalysis: history.find((item) => item.id === activeHistoryId)?.aiAnalysis,
    realBusinessAgents: executionFutureDependencies.current.realBusinessAgentResultRows,
    realBusinessReadyDiagnostics: executionFutureDependencies.current.realBusinessReadyDiagnostics,
    realBusinessScenarioMetrics: executionFutureDependencies.current.realBusinessScenarioMetricRows,
    readiness: (resultSource === "mixed" ? executionFutureDependencies.current.realBusinessReadinessRows : executionFutureDependencies.current.executionReadinessRows).map(({ level, domain, item, detail, action }) => ({ level, domain, item, detail, action })),
    metricScope: "控制层结果反映 SDP 控制面接口容量；业务层结果反映授权应用访问链路端到端容量；网络链路结果反映 WireGuard 通道吞吐、丢包和稳定性。混合场景专项用于组合解释真实客户端在线访问能力。",
    summary: summaryRaw,
    monitoring: resolveReportMonitoringSnapshot() || undefined
    });
  };

  const buildBusinessReportData = (): BusinessReportData => ({
    summary: businessSummaryRaw,
    scenarios: executionFutureDependencies.current.businessScenarioRows,
    interfaces: executionFutureDependencies.current.businessInterfaceRows,
    failures: executionFutureDependencies.current.businessFailureDetails,
    agents: executionFutureDependencies.current.businessAgentSummaryRows,
    trend: businessTrendPoints
  });

  const buildWireGuardClientsReportData = (): WireGuardClientsReportData => ({
    jobs: wireGuardClientsJobs,
    clients: executionFutureDependencies.current.reportWireGuardClientRows,
    auditRecords: executionFutureDependencies.current.wireGuardAuditReportRows
  });

  const buildControlTrendReportData = (): ControlTrendReportPoint[] => executionFutureDependencies.current.controlTrendPoints.map((point) => ({
    at: point.at,
    samples: point.samples ?? (point.success || 0) + (point.fail || 0),
    success: point.success || 0,
    fail: point.fail || 0,
    tps: point.tps || 0,
    avgMs: point.avgMs || 0,
    p95: point.p95 || 0,
    p99: point.p99 || 0,
    concurrency: point.concurrency ?? 0,
    latencyPercentilesHidden: Boolean(point.latencyPercentilesHidden)
  }));

  const buildCurrentReportInput = () => {
    const record = history.find((item) => item.id === activeHistoryId);
    if (record) {
      if (reportScope === "specialty" && taskReportDomain(record) !== currentReportDomain) {
        return { rows: [], failures: [], tunnels: [], business: {} as BusinessReportData, wireguard: {} as WireGuardClientsReportData, controlTrend: [] };
      }
      return buildTaskReportInput(record, model.scenarios);
    }
    const allBusiness = buildBusinessReportData();
    const allWireguard = buildWireGuardClientsReportData();
    const allControlTrend = buildControlTrendReportData();
    if (reportScope === "composite") {
      return { rows: executionFutureDependencies.current.layeredRows, failures: executionFutureDependencies.current.failureDetails, tunnels: executionFutureDependencies.current.tunnelDisplayRows, business: allBusiness, wireguard: allWireguard, controlTrend: allControlTrend };
    }
    if (currentReportDomain === "control") {
      return { rows: executionFutureDependencies.current.layeredRows, failures: executionFutureDependencies.current.failureDetails, tunnels: [], business: {}, wireguard: {}, controlTrend: allControlTrend };
    }
    if (currentReportDomain === "tunnel") {
      return { rows: [], failures: [], tunnels: executionFutureDependencies.current.tunnelDisplayRows, business: {}, wireguard: {}, controlTrend: [] };
    }
    if (currentReportDomain === "wireguard") {
      const clientBusiness = executionFutureDependencies.current.businessResultSourceDomain === "wireguard" ? allBusiness : {};
      return { rows: [], failures: [], tunnels: [], business: clientBusiness, wireguard: allWireguard, controlTrend: [] };
    }
    if (currentReportDomain === "realBusiness") {
      return hasRealBusinessEvidence
        ? { rows: [], failures: [], tunnels: [], business: allBusiness, wireguard: allWireguard, controlTrend: [] }
        : { rows: [], failures: [], tunnels: [], business: {}, wireguard: {}, controlTrend: [] };
    }
    return { rows: [], failures: [], tunnels: [], business: executionFutureDependencies.current.businessResultSourceDomain === "business" ? allBusiness : {}, wireguard: {}, controlTrend: [] };
  };

  const reportFileStem = reportScope === "composite" ? "composite-performance-assessment" : `${currentReportDomain}-specialty-report`;
  const hasExportableData = () => {
    const input = buildCurrentReportInput();
    if (reportScope === "composite") {
      return input.rows.length > 0 || input.tunnels.length > 0 || Boolean(input.business.summary) || Boolean(input.wireguard.jobs?.length);
    }
    if (currentReportDomain === "control") return input.rows.length > 0;
    if (currentReportDomain === "tunnel") return input.tunnels.length > 0;
    if (currentReportDomain === "wireguard") return Boolean(input.wireguard.jobs?.length || input.wireguard.clients?.length);
    if (currentReportDomain === "realBusiness") return Boolean(input.business.summary || input.wireguard.jobs?.length);
    return Boolean(input.business.summary);
  };

  const exportCsvReport = () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    try {
      const input = buildCurrentReportInput();
      downloadText(`${reportFileStem}-${Date.now()}.csv`, buildCsvReport(input.rows, input.failures, input.tunnels, buildCurrentReportMeta(), input.business, input.wireguard, input.controlTrend), "text/csv;charset=utf-8");
    } catch (error) {
      message.error(`CSV 报告导出失败: ${(error as Error).message}`);
    }
  };

  const exportJsonReport = async () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    try {
      const input = buildCurrentReportInput();
      const meta = await withMonitoringScreenshots(buildCurrentReportMeta());
      await downloadText(`${reportFileStem}-${Date.now()}.json`, buildJsonReport(input.rows, input.failures, meta, input.tunnels, input.business, input.wireguard, input.controlTrend), "application/json;charset=utf-8");
    } catch (error) {
      message.error(`JSON 报告导出失败: ${(error as Error).message}`);
    }
  };

  const withMonitoringScreenshots = async (meta: ReportMeta): Promise<ReportMeta> => {
    const snapshot = meta.monitoring as MonitoringSnapshot | undefined;
    if (!snapshot?.series?.length || (snapshot.test_run_id && snapshot.test_run_id !== meta.jobId)) return meta;
    return { ...meta, monitoringScreenshots: await captureMonitoringScreenshots({ ...snapshot, test_run_id: meta.jobId }) };
  };

  const exportMarkdownReport = async () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    try {
      const input = buildCurrentReportInput();
      const meta = await withMonitoringScreenshots(buildCurrentReportMeta());
      await downloadText(`${reportFileStem}-${Date.now()}.md`, buildMarkdownReport(input.rows, input.failures, meta, input.tunnels, input.business, input.wireguard, input.controlTrend), "text/markdown;charset=utf-8");
    } catch (error) {
      message.error(`Markdown 报告导出失败: ${(error as Error).message}`);
    }
  };

  const copyMarkdownReport = async () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可复制");
      return;
    }
    try {
      const input = buildCurrentReportInput();
      const meta = await withMonitoringScreenshots(buildCurrentReportMeta());
      await navigator.clipboard.writeText(buildMarkdownReport(input.rows, input.failures, meta, input.tunnels, input.business, input.wireguard, input.controlTrend));
      message.success("Markdown 报告底稿已复制");
    } catch (error) {
      message.error(`Markdown 报告复制失败: ${(error as Error).message}`);
    }
  };

  const buildCurrentHtmlReport = async () => {
    const input = buildCurrentReportInput();
    const meta = await withMonitoringScreenshots(buildCurrentReportMeta());
    return buildHtmlReport(input.rows, input.failures, meta, input.tunnels, input.business, input.wireguard, input.controlTrend);
  };

  const buildHistoryReportInput = (record: RunHistoryRecord) => {
    return buildTaskReportInput(record, model.scenarios);
  };

  const exportHistoryHtmlReport = async (record: RunHistoryRecord, word = false) => {
    try {
      const input = buildHistoryReportInput(record);
      const meta = await withMonitoringScreenshots(input.meta);
      const html = buildHtmlReport(input.rows, input.failures, meta, input.tunnels, input.business, input.wireguard, input.trend);
      await downloadText(`history-${record.id}.${word ? "doc" : "html"}`, html, word ? "application/msword;charset=utf-8" : "text/html;charset=utf-8");
    } catch (error) {
      message.error(`历史任务报告导出失败: ${(error as Error).message}`);
    }
  };

  const previewHtmlReport = async () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可预览");
      return;
    }
    try {
      setReportPreviewHtml(await buildCurrentHtmlReport());
    } catch (error) {
      message.error(`报告预览失败: ${(error as Error).message}`);
    }
  };

  const exportHtmlReport = async () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可导出");
      return;
    }
    try {
      const html = await buildCurrentHtmlReport();
      await downloadText(`${reportFileStem}-${Date.now()}.html`, html, "text/html;charset=utf-8");
    } catch (error) {
      message.error(`HTML 报告导出失败: ${(error as Error).message}`);
    }
  };

  const printHtmlReport = async () => {
    if (!hasExportableData()) {
      message.warning("暂无结果可打印");
      return;
    }
    const printWindow = window.open("", "_blank");
    let reportHtml: string;
    try {
      reportHtml = await buildCurrentHtmlReport();
    } catch (error) {
      printWindow?.close();
      message.error(`报告打印失败: ${(error as Error).message}`);
      return;
    }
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
    // 执行日志随历史一并恢复（镜像同步，避免后续 append 用旧日志打底）。
    syncExecLog(() => (record.execLog || []).slice(-300));
    const restoredSummary = Array.isArray(record.summary) ? mergeSummaries(record.summary as any[]) : record.summary;
    setSummaryRaw(restoredSummary || null);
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
    setWireGuardClientEvidenceRows((record.wireGuardClientHealthRows || []) as WireGuardClientHealthRow[]);
    setWireGuardClientsPhase(phaseFromJobs((record.wireGuardClientsJobs || []) as any));
    setTunnelJobs(record.tunnelJobs || []);
    tunnelJobsRef.current = record.tunnelJobs || [];
    setTunnelSummaries(record.tunnelSummaries || []);
    setTunnelSamples((record.tunnelSamples || []) as TunnelSampleRow[]);
    tunnelSamplesRef.current = (record.tunnelSamples || []) as TunnelSampleRow[];
    // 三个阶段状态量必须随历史一起回写：否则结果页“状态”tile 会显示上一次
    // 运行的残留值或“未执行”，与表格里的 done 任务自相矛盾。
    setTunnelPhase(phaseFromJobs((record.tunnelJobs || []) as any));
    setBusinessPhase(phaseFromJobs((record.businessJobs || []) as any));
    setCompositePhase(phaseFromJobs(((record.jobs || []).filter((job) => String(job.jobId || "").startsWith("mixed-"))) as any));
    setTrendPoints(record.trend || []);
    trendPointsRef.current = record.trend || [];
    setRemoteJobId((record.jobs || []).map((job) => `${job.label}:${job.jobId}`).join(" | "));
    setRemoteStatus((record.jobs || []).map((job) => `${job.label}:${job.status}`).join(" | ") || record.status);
    if (record.monitoringSnapshot) {
      updateMonitoringSnapshot(record.monitoringSnapshot);
    } else if (record.monitoring) {
      updateMonitoringSnapshot({
        monitor_run_id: record.monitoring.monitorRunId,
        state: record.monitoring.state as MonitoringSnapshot["state"],
        source: record.monitoring.source as MonitoringSnapshot["source"],
        interval_sec: 0,
        started_at: record.startedAt,
        last_sample_at: record.monitoring.lastSampleAt,
        coverage: record.monitoring.coverage,
        nodes: [], series: [],
        gaps: record.monitoring.gaps.map((gap) => ({ ...gap, at: "" })),
        alerts: record.monitoring.alerts.map((alert) => ({ ...alert, at: "" }))
      });
    }
    setResultSource(`历史任务 ${record.id}`);
    setActiveHistoryId(record.id);
    activeHistoryIdRef.current = record.id;
    // 历史记录里的验收结论要回填到结论仓库：否则从历史恢复后导出报告会缺失
    // 「验收目标对照」，用户看到的是一份没有验收结论的报告。
    restoreAcceptanceVerdicts(record.acceptanceVerdicts);
    // 日志在门禁切到本记录之后回写（setter 会落历史，此时写回自身=无害幂等）。
    setTunnelLog((record.tunnelLog || []).slice(-200));
    setBusinessLog((record.businessLog || []).slice(-240));
    setWireGuardClientsLog((record.wireGuardClientsLog || []).slice(-260));
    if ((record.jobs || []).some((job) => job.jobId && job.baseUrl)) {
      hydrateControlTrendFromTimeline(record.jobs || [], record.id).catch(() => undefined);
    }
    const restoredResultSubView: ResultSubView | undefined = record.domain === "control" ? "control" :
      record.domain === "business" ? "business" :
      record.domain === "wireguard" ? "wireguard" :
      record.domain === "tunnel" ? "tunnel" :
      record.domain === "composite" ? "scenario" : undefined;
    if (restoredResultSubView) {
      setResultSubView(restoredResultSubView);
    } else if ((record.businessJobs || []).length) {
      setResultSubView(record.domain === "wireguard" ? "wireguard" : "business");
    }
    setReportDomainSelection(reportDomainFromHistoryRecord(record));
    if ((record.wireGuardClientsJobs || []).length && !record.rows?.length && !record.businessSummary && !(record.tunnelSamples || []).length && !(record.tunnelSummaries || []).length) {
      setView("run");
      setRunDomain("wireguard");
    } else {
      setView("result");
    }
    message.success("历史任务结果已恢复");
  };

  const hasPendingJobs = (jobs?: unknown[]) => Boolean(jobs && jobs.some((job) => !isTerminalJobStatus(String((job as any)?.status || ""))));

  // 把某条未结束历史记录的轮询接回去（activeHistoryIdRef 是单槽，一次只接一个）。
  // 真实业务的编排循环无法外部续跑，所以 composite 只提示到历史页恢复。
  const resumeInterruptedRecord = (record: RunHistoryRecord) => {
    const pullMs = Math.max(1, model.run.remotePullSec) * 1000;
    activeHistoryIdRef.current = record.id;
    setActiveHistoryId(record.id);
    if (hasPendingJobs(record.tunnelJobs)) {
      setTunnelJobs((record.tunnelJobs || []) as any);
      tunnelJobsRef.current = (record.tunnelJobs || []) as any;
      setTunnelSummaries((record.tunnelSummaries || []) as any);
      setTunnelSamples((record.tunnelSamples || []) as any);
      tunnelSamplesRef.current = (record.tunnelSamples || []) as any;
      setTunnelRunning(true);
      setTunnelPhase("running");
      const token = (tunnelRunTokenRef.current += 1);
      const tick = () => { pollTunnelJobs([], "status", token).catch(() => undefined); };
      tick();
      tunnelPollTimerRef.current = window.setInterval(tick, pullMs);
    } else if (hasPendingJobs(record.jobs)) {
      setExecutionJobs((record.jobs || []) as any);
      executionJobsRef.current = (record.jobs || []) as any;
      setRunning(true);
      setRunPhase("running");
      // 旧任务补拉完成时不触发“控制层结束自动启动业务层”的意外动作。
      autoBusinessStartedRef.current = true;
      const tick = () => { pollExecutionJobs([], "status").catch(() => undefined); };
      tick();
      pollTimerRef.current = window.setInterval(tick, pullMs);
    } else if (hasPendingJobs(record.businessJobs)) {
      setBusinessJobs((record.businessJobs || []) as any);
      businessJobsRef.current = (record.businessJobs || []) as any;
      setBusinessRunning(true);
      setBusinessPhase("running");
      const tick = () => { pollBusinessJobs([], "status").catch(() => undefined); };
      tick();
      businessPollTimerRef.current = window.setInterval(tick, pullMs);
    } else if (hasPendingJobs(record.wireGuardClientsJobs)) {
      setWireGuardClientsJobs((record.wireGuardClientsJobs || []) as any);
      wireGuardClientsJobsRef.current = (record.wireGuardClientsJobs || []) as any;
      setWireGuardClientsRunning(true);
      setWireGuardClientsPhase("running");
      const tick = () => { pollWireGuardClientsJobs([], "status").catch(() => undefined); };
      tick();
      wireGuardClientsPollTimerRef.current = window.setInterval(tick, pullMs);
    } else {
      return false;
    }
    setHistory(listRunHistory());
    return true;
  };

  // 页面刷新/进程重启后，上一会话的任务可能仍在 Agent 侧继续执行，而 GUI 永久
  // 失联。这里不再静默自动续接：启动时扫描历史，发现未结束任务就弹框让使用者
  // 决定“停止全部并进入 / 继续跟踪 / 知道了”，避免任务失控也留下遗漏。
  useEffect(() => {
    if (interruptedRunResumed) return;
    interruptedRunResumed = true;
    const records = listRunHistory();
    const targets = collectPendingStopTargets(records);
    if (!targets.length) return;
    const summary = summarizePendingTargets(targets);
    const firstResumable = records.find((record) => record.domain !== "composite" && recordHasPendingJobs(record));
    Modal.confirm({
      title: "检测到上次未结束的任务",
      width: 520,
      content: (
        <div>
          <Typography.Paragraph style={{ marginBottom: 8 }}>
            这些任务上次没有正常结束，Agent 侧可能仍在占用被测资源。请选择如何处理：
          </Typography.Paragraph>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {summary.map((item) => (
              <li key={item.recordId}>
                {item.recordName}{item.count > 1 ? `（${item.count} 个执行端任务）` : ""}
              </li>
            ))}
          </ul>
        </div>
      ),
      okText: "停止全部并进入",
      cancelText: firstResumable ? "继续跟踪" : "知道了",
      onOk: async () => {
        await Promise.allSettled(targets.map((t) => proxyAgent(t.baseUrl, t.path, "POST")));
        message.success("已向所有未结束任务发送停止请求");
      },
      onCancel: () => {
        if (!firstResumable) return;
        if (resumeInterruptedRecord(firstResumable)) {
          message.info(`已接回任务「${firstResumable.name || firstResumable.id}」继续跟踪。`);
        }
      },
    });
  }, []);

  return {
    stopTunnelServerJobs, appendExecLog, appendCompositeLog, sleep, clearFinalPullTimers,
    scheduleFinalResultPulls, hydrateControlTrendFromTimeline, applyMergedSummary, evaluateControlAutoStop, fetchControlContextContent,
    autoLoadControlContextContent, evaluateBusinessAutoStop, showCompletionNotice, pollExecutionJobs, pollTunnelJobs,
    pollBusinessJobs, startBusinessTest, stopBusinessTest, wireGuardContextSourcePath, wireGuardContextAgeMs,
    wireGuardContextAgeMinutes, wireGuardContextStats, wireGuardClientAgentPlan, wireGuardBusinessConfiguredPlanSec, currentResultTaskLabel,
    pollWireGuardClientsJobs, startWireGuardClients, topUpWireGuardClients, stopWireGuardClients, fetchWireGuardPoolAssets, discoverWireGuardPoolJobs, touchWireGuardPoolAsset,
    wireGuardStormRunning, setWireGuardStormRunning,
    wireGuardStormResult, setWireGuardStormResult, triggerWireGuardReconnectStorm, cleanupWireGuardClients, pollWireGuardObserveJobs,
    startWireGuardObserve, stopWireGuardObserve, startWireGuardClientsBusiness, patchMixedScenario, patchMixedThresholds,
    patchRealBusiness, patchRealBusinessLoadPlan, applyWorkloadPlan, patchRealBusinessUnifiedLoadPlan, activeRealBusinessScenario,
    activeRealBusinessJourney, enabledRealBusinessScenarios, patchRealBusinessScenario, patchRealBusinessJourney, patchRealBusinessStep,
    replaceRealBusinessStep, changeRealBusinessStepType, addRealBusinessScenario, duplicateRealBusinessScenario, deleteRealBusinessScenario,
    addRealBusinessStep, convertRealBusinessStepsToFlow, createEmptyRealBusinessFlow, createOnlineCapacityFlow, clearRealBusinessFlow,
    addRealBusinessFlowNode, addRealBusinessFlowAsset, addRealBusinessRandomBranch, patchRealBusinessRandomBranch, addRealBusinessBranchAction,
    addRealBusinessBranchAsset, deleteRealBusinessFlowNode, moveRealBusinessFlowNode, patchSelectedRealBusinessFlowNode, validateRealBusinessFlow,
    updateRealBusinessFlowJSON, realBusinessWorkloadPlan, realBusinessAssignmentRows, patchRealBusinessAssignment, effectiveRealBusinessLoadMode,
    realBusinessAllocationMode, balancedRealBusinessAssignments, realBusinessSelectedScenarioRows, realBusinessSelectedScenarios, realBusinessWorkloadScenarios,
    realBusinessPlannedDurationSec, realBusinessPeakConcurrency, realBusinessPlanSummary, realBusinessLoadIssues, realBusinessDependencyIssues,
    realBusinessStepOutputOptions, realBusinessReportScenarioPlanRows, realBusinessBehaviorPreviewRows, realBusinessAgentPlanRows, realBusinessPopulationPreviewRows,
    realBusinessReportStagePlanRows, primaryRealBusinessScenario, syncMixedScenarioFromRealBusiness, selectedMixedBusinessScenarios, createMixedJourneyPayload,
    applyMixedScenarioResults, startTunnelTest, stopTunnelTest, startRunMature, stopRunMature,
    contextPathFromControlJobs, startCompositeScenario, stopCompositeScenario, attachJourneyDebugFiles, loadSummary,
    currentReportDomain, hasRealBusinessEvidence, currentReportDomainLabel, openSpecialtyReport, reportBusinessUrl,
    buildCurrentReportMeta, buildBusinessReportData, buildWireGuardClientsReportData, buildControlTrendReportData, buildCurrentReportInput,
    reportFileStem, hasExportableData, exportCsvReport, exportJsonReport, exportMarkdownReport,
    copyMarkdownReport, buildCurrentHtmlReport, buildHistoryReportInput, exportHistoryHtmlReport, previewHtmlReport,
    exportHtmlReport, printHtmlReport, restoreHistoryRecord,
  };
}

export type AppShellJmxV5ExecutionControllerValue = ReturnType<typeof useAppShellJmxV5ExecutionController>;
