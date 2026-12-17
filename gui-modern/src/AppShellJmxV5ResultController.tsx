import { monitoringReadiness } from "./monitoringReadiness";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { wireGuardPoolUsableClients } from "./appShellDataHelpers";
import { Alert, Button, Card, Checkbox, Collapse, DatePicker, Dropdown, Input, InputNumber, Layout, Menu, Modal, Popconfirm, Progress, Radio, Segmented, Select, Space, Steps, Switch, Table, Tabs, Tag, Tooltip, Tree, Typography, message } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import ReactECharts from "echarts-for-react";
import { ApiOutlined, ApartmentOutlined, BarChartOutlined, ClearOutlined, CloudServerOutlined, DatabaseOutlined, DesktopOutlined, FileTextOutlined, FundProjectionScreenOutlined, HistoryOutlined, MonitorOutlined, ReloadOutlined, RocketOutlined, StopOutlined, ThunderboltOutlined } from "@ant-design/icons";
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
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport, buildWireGuardAuditIssueRows, normalizeWireGuardClientAuditRecord, type BusinessReportData, type ControlTrendReportPoint, type ReportDomain, type ReportMeta, type ReportMetricMappingRow, type ReportScope, type WireGuardClientAuditReportRow, type WireGuardClientsReportData } from "./reportExport";
import { constrainMonitoringSnapshot, mergeMonitoringSnapshot } from "./monitoringClient";
import { buildScenarioInterfaceResultTree, type LayeredResultRow } from "./resultGrouper";
import { mergeControlFailureSamples } from "./controlFailureSamples";
import { mergeSummaries, parseSummaryObject, type SummaryFile } from "./resultParser";
import { buildResultNodes } from "./resultTree";
import { appendTrendPoint, buildTrendPoint, deleteRunHistory, historySampleCount, listRunHistory, saveRunHistory, updateRunHistory, type RunHistoryRecord, type TrendPoint } from "./runHistory";
import { clampPercent, findWireGuardObserveJob, guardWireGuardLoadCompletion, isTerminalJobStatus, isTransientAgentPollingError, normalizePrecheckConcurrency, phaseFromJobs, phaseFromJobsDuringPoll, realBusinessDeadlineBudget, splitConcurrency, splitConcurrencyExactly, summarizeJobTiming, trimPolledLogs, type BusinessExecutionJob, type ExecutionJob, type RunPhase, type TunnelExecutionJob, type WireGuardClientsExecutionJob } from "./runJob";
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
  jobElapsedSeconds,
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
import type { AppShellJmxV5ExecutionControllerValue } from "./AppShellJmxV5ExecutionController";

type AppShellJmxV5ResultControllerDependencies = Pick<
  AppShellJmxV5BaseControllerValue & AppShellJmxV5SetupControllerValue & AppShellJmxV5ExecutionControllerValue,
  | "model"
  | "setWireGuardClientPagination"
  | "setView"
  | "view"
  | "acceptanceSubMetric"
  | "setAcceptanceSubMetric"
  | "runDomain"
  | "setRunDomain"
  | "setControlWorkStep"
  | "setBusinessWorkStep"
  | "setClientWorkStep"
  | "setTunnelWorkStep"
  | "assetMode"
  | "controlVariableFlowScenarioId"
  | "businessVariableFlowScenarioId"
  | "runOrder"
  | "runEnabled"
  | "executedControlScenarioIds"
  | "rows"
  | "summaryRaw"
  | "runAssessment"
  | "mixedLogDetailMode"
  | "resultSource"
  | "selectedMonitoringNodeIds"
  | "csvContent"
  | "csvName"
  | "liveClockTick"
  | "resultFocusLabel"
  | "setResultFocusLabel"
  | "agents"
  | "executionJobs"
  | "tunnelJobs"
  | "tunnelSummaries"
  | "tunnelSamples"
  | "tunnelPhase"
  | "businessJobs"
  | "businessSummaryRaw"
  | "businessTrendPoints"
  | "wireGuardClientsJobs"
  | "wireGuardClientEvidenceRows"
  | "setWireGuardClientEvidenceRows"
  | "wireGuardObserveJobs"
  | "setHistory"
  | "history"
  | "historyKeyword"
  | "historyStatusFilter"
  | "historyModeFilter"
  | "historyDomainFilter"
  | "historyRangeFilter"
  | "setHistoryCompareIds"
  | "historyCompareIds"
  | "historyBaselineId"
  | "setHistoryBaselineId"
  | "setActiveHistoryId"
  | "activeHistoryId"
  | "trendPoints"
  | "resultSubView"
  | "reportScope"
  | "reportDomainSelection"
  | "controlResultColumnWidths"
  | "setControlResultColumnWidths"
  | "activeHistoryIdRef"
  | "managerBase"
  | "activeEnvironment"
  | "environmentController"
  | "getEffectiveCsvInput"
  | "controlLoadPlan"
  | "clientBusinessParallelism"
  | "activeScenario"
  | "pressureTestAgents"
  | "agentWeights"
  | "selectedAgents"
  | "selectedWeightTotal"
  | "wireGuardAgentWeights"
  | "wireGuardSelectedAgents"
  | "csvInspection"
  | "csvVariableNames"
  | "resolveResultLinks"
  | "focusTemplateFromResult"
  | "focusScenarioStepFromResult"
  | "businessSelectedScenarioIds"
  | "selectedBusinessScenarios"
  | "wireGuardBusinessConfiguredPlanSec"
  | "enabledRealBusinessScenarios"
  | "realBusinessSelectedScenarios"
  | "realBusinessPlannedDurationSec"
  | "realBusinessPeakConcurrency"
  | "realBusinessLoadIssues"
  | "realBusinessDependencyIssues"
  | "realBusinessAgentPlanRows"
  | "currentReportDomain"
  | "hasRealBusinessEvidence"
  | "currentReportDomainLabel"
>;

export function useAppShellJmxV5ResultController(dependencies: AppShellJmxV5ResultControllerDependencies) {
  const {
    model, setWireGuardClientPagination, setView, view, acceptanceSubMetric, setAcceptanceSubMetric, runDomain,
    setRunDomain, setControlWorkStep, setBusinessWorkStep, setClientWorkStep, setTunnelWorkStep,
    assetMode, controlVariableFlowScenarioId, businessVariableFlowScenarioId, runOrder, runEnabled,
    executedControlScenarioIds, rows, summaryRaw, runAssessment, mixedLogDetailMode,
    resultSource, csvContent, csvName, selectedMonitoringNodeIds, liveClockTick, resultFocusLabel,
    setResultFocusLabel, agents, executionJobs, tunnelJobs, tunnelSummaries,
    tunnelSamples, tunnelPhase, businessJobs, businessSummaryRaw, businessTrendPoints,
    wireGuardClientsJobs, wireGuardClientEvidenceRows, setWireGuardClientEvidenceRows, wireGuardObserveJobs, setHistory,
    history, historyKeyword, historyStatusFilter, historyModeFilter, historyDomainFilter,
    historyRangeFilter, setHistoryCompareIds, historyCompareIds, historyBaselineId, setHistoryBaselineId,
    setActiveHistoryId, activeHistoryId, trendPoints, resultSubView, reportScope,
    reportDomainSelection, controlResultColumnWidths, setControlResultColumnWidths, activeHistoryIdRef, managerBase,
    activeEnvironment, environmentController, getEffectiveCsvInput, controlLoadPlan, clientBusinessParallelism,
    activeScenario, pressureTestAgents, agentWeights, selectedAgents, selectedWeightTotal,
    wireGuardAgentWeights, wireGuardSelectedAgents, csvInspection, csvVariableNames, resolveResultLinks,
    focusTemplateFromResult, focusScenarioStepFromResult, businessSelectedScenarioIds, selectedBusinessScenarios, wireGuardBusinessConfiguredPlanSec,
    enabledRealBusinessScenarios, realBusinessSelectedScenarios, realBusinessPlannedDurationSec, realBusinessPeakConcurrency, realBusinessLoadIssues,
    realBusinessDependencyIssues, realBusinessAgentPlanRows, currentReportDomain, hasRealBusinessEvidence, currentReportDomainLabel,
  } = dependencies;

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
  const controlSelectedScenarioIds = effectivePlanScenarioIds(controlLoadPlan, runOrder.filter((id) => runEnabled[id]));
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
      const domain = record.domain || ((record.businessJobs || []).length ? "business" : (record.wireGuardClientsJobs || []).length ? "wireguard" : (record.tunnelJobs || []).length ? "tunnel" : "control");
      if (historyStatusFilter !== "all" && record.status !== historyStatusFilter) return false;
      if (historyModeFilter !== "all" && record.mode !== historyModeFilter) return false;
      if (historyDomainFilter !== "all" && domain !== historyDomainFilter) return false;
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
  }, [history, historyDomainFilter, historyKeyword, historyModeFilter, historyRangeFilter, historyStatusFilter]);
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
  const historyCompareDomain = historyCompareRecords[0]?.domain || (historyCompareRecords[0]?.businessJobs?.length ? "business" : historyCompareRecords[0]?.wireGuardClientsJobs?.length ? "wireguard" : historyCompareRecords[0]?.tunnelJobs?.length ? "tunnel" : "control");
  const historyCompareMetricColumns = useMemo((): any[] => {
    if (historyCompareDomain === "business") return [
      { title: "请求", align: "right" as const, dataIndex: "businessTotal", width: 100 },
      { title: "成功率", align: "right" as const, dataIndex: "businessSuccessRate", width: 110, render: (value: number) => `${fixedNumber(value)}%` },
      { title: "TPS", align: "right" as const, dataIndex: "businessRps", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.businessRps) },
      { title: "上/下行吞吐", align: "right" as const, width: 170, render: (_: unknown, row: HistoryCompareRow) => `${fixedNumber(row.businessUploadMbps)}/${fixedNumber(row.businessDownloadMbps)} Mbps` },
      { title: "连接峰值", align: "right" as const, dataIndex: "businessMaxConnections", width: 100 }
    ];
    if (historyCompareDomain === "wireguard") return [
      { title: "Ready", align: "right" as const, width: 110, render: (_: unknown, row: HistoryCompareRow) => `${row.wireGuardReady}/${row.wireGuardTotal}` },
      { title: "客户端失败", align: "right" as const, width: 110, render: (_: unknown, row: HistoryCompareRow) => Math.max(0, row.wireGuardTotal - row.wireGuardReady) }
    ];
    if (historyCompareDomain === "tunnel") return [
      { title: "链路采样", dataIndex: "tunnelSamples", width: 100 },
      { title: "接收吞吐", align: "right" as const, dataIndex: "tunnelMaxRxMbps", width: 140, render: (value: number) => valueWithDelta(value, historyBaselineRow?.tunnelMaxRxMbps, " Mbps") },
      { title: "丢包", align: "right" as const, dataIndex: "tunnelMaxLossPercent", width: 100, render: (value: number) => `${fixedNumber(value, 3)}%` }
    ];
    if (historyCompareDomain === "composite") return [
      { title: "Ready", align: "right" as const, width: 100, render: (_: unknown, row: HistoryCompareRow) => `${row.wireGuardReady}/${row.wireGuardTotal}` },
      { title: "场景吞吐", align: "right" as const, dataIndex: "businessRps", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.businessRps, " TPS") },
      { title: "业务 P95", align: "right" as const, dataIndex: "controlP95", width: 120, render: (value: number) => `${fixedNumber(value)} ms` }
    ];
    return [
      { title: "样本", align: "right" as const, dataIndex: "controlSamples", width: 100 },
      { title: "TPS", align: "right" as const, dataIndex: "controlTps", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.controlTps) },
      { title: "P95", align: "right" as const, dataIndex: "controlP95", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.controlP95, " ms") },
      { title: "错误率", align: "right" as const, dataIndex: "controlErrorRate", width: 110, render: (value: number) => `${fixedNumber(value)}%` }
    ];
  }, [historyBaselineRow, historyCompareDomain]);
  const historyCompareSuggestions = useMemo(() => {
    if (historyCompareRows.length < 2) return ["勾选至少 2 条历史任务后，可以横向对比控制层、业务层、客户端专项和网络链路专项关键指标。"];
    const bestControl = historyCompareRows.reduce((best, row) => row.controlTps > best.controlTps ? row : best, historyCompareRows[0]);
    const bestBusiness = historyCompareRows.reduce((best, row) => row.businessRps > best.businessRps ? row : best, historyCompareRows[0]);
    const bestTunnel = historyCompareRows.reduce((best, row) => row.tunnelMaxRxMbps > best.tunnelMaxRxMbps ? row : best, historyCompareRows[0]);
    const out = [
      historyBaselineRow ? `当前基线: ${historyBaselineRow.name}。表格括号内为相对基线差值，正数代表高于基线。` : "未设置基线时，只展示横向排名；建议把最近一次稳定任务设为基线。",
      `控制层最高 TPS: ${bestControl.name}，${fixedNumber(bestControl.controlTps)} TPS，P95 ${fixedNumber(bestControl.controlP95)}ms。`,
      `业务层最高 TPS: ${bestBusiness.name}，${fixedNumber(bestBusiness.businessRps)} TPS，成功率 ${fixedNumber(bestBusiness.businessSuccessRate)}%。`,
      `隧道最高接收吞吐: ${bestTunnel.name}，${fixedNumber(bestTunnel.tunnelMaxRxMbps)} Mbps。`
    ];
    if (historyCompareRows.some((row) => row.controlSamples <= 0)) out.push("选中任务中存在控制层结果缺失项，对比时请结合单任务报告确认执行范围。");
    if (historyCompareRows.some((row) => row.businessTotal <= 0)) out.push("选中任务中存在业务层结果缺失项，业务 TPS/吞吐对比可能不完整。");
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
  const controlStageRows = useMemo(() => {
    const stageDefs = Array.isArray(summaryRaw?.load_stages) ? summaryRaw.load_stages : [];
    if (!stageDefs.length) return [];
    // 运行时快照带实测在线（Online/online）：按阶段窗口求峰值，作为“实测并发”
    // 与计划并发并列展示；样本窗口与执行器按同一套阶段时长分桶，口径一致。
    const snapshots = Array.isArray(summaryRaw?.runtime_timeline) ? summaryRaw.runtime_timeline : [];
    const points = snapshots
      .map((item: any) => ({ at: new Date(item?.at || item?.At || 0).getTime(), online: Number(item?.online ?? item?.Online ?? 0) }))
      .filter((item: any) => Number.isFinite(item.at) && item.at > 0)
      .sort((a: any, b: any) => a.at - b.at);
    const origin = points.length ? points[0].at : 0;
    let cursorSec = 0;
    return stageDefs.map((stage: any, index: number) => {
      const durationSec = Number(stage.duration_sec || 0);
      const startMs = origin + cursorSec * 1000;
      const endMs = durationSec > 0 ? startMs + durationSec * 1000 : startMs;
      cursorSec += durationSec;
      const actualConcurrency = origin && durationSec > 0
        ? points.reduce((peak: number, point: { at: number; online: number }) => (point.at >= startMs && point.at < endMs ? Math.max(peak, point.online) : peak), 0)
        : 0;
      return {
        key: String(stage.id || stage.name || index),
        name: String(stage.name || `阶段 ${index + 1}`),
        concurrency: Number(stage.concurrency || 0),
        actualConcurrency,
        durationSec,
        samples: Number(stage.total_steps || 0),
        success: Number(stage.success || 0),
        fail: Number(stage.fail || 0),
        rps: Number(stage.rps || 0),
        avgMs: Number(stage.avg_ms || 0),
        p95: Number(stage.p95_ms || 0),
        p99: Number(stage.p99_ms || 0)
      };
    });
  }, [summaryRaw]);
  const controlTrendPoints = useMemo(() => {
    if (trendPoints.length) return trendPoints;
    // 导入的历史结果没有实时采样点，用运行时间兜底，别把导入时刻当采样时刻
    const ranAt = String(summaryRaw?.run_started_at || "").trim() || undefined;
    const point = buildTrendPoint(rows, ranAt);
    return point ? [point] : [];
  }, [trendPoints, rows, summaryRaw]);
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
  const tunnelChartProtocol = useMemo(() => tunnelChartRows.find((row) => row.protocol)?.protocol || model.tunnel.protocol, [model.tunnel.protocol, tunnelChartRows]);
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
	  const capacitySteps = Array.isArray(job.summary?.capacity_steps) ? job.summary.capacity_steps : [];
	  const latestCapacityStep = capacitySteps[capacitySteps.length - 1] || {};
	  // During pool creation the Agent deliberately omits the large per-client
	  // health payload from live polling. A completed capacity step is itself a
	  // full health check, so preserve its verified Ready state in the list.
	  const capacityReady = !healthClients.length
		&& plannedClients.length > 0
		&& Number(job.summary?.ready_clients ?? latestCapacityStep.ready_clients ?? 0) >= plannedClients.length;
      const fallbackByKey = new Map<string, any>();
      plannedClients.forEach((item: any, index: number) => {
        fallbackByKey.set(String(item.namespace || index + 1), item);
        fallbackByKey.set(String(item.index || index + 1), item);
      });
      return clients.map((item: any, index: number) => {
        const fallback = fallbackByKey.get(String(item.namespace || "")) || fallbackByKey.get(String(item.index || index + 1)) || {};
        const observe = findWireGuardObserveJob(wireGuardObserveJobs, job);
        const observedHealth = Array.isArray(observe?.summary?.health_clients)
          ? observe.summary.health_clients.find((health: any) => String(health.namespace || "") === String(item.namespace || fallback.namespace || ""))
          : undefined;
        const isObservedActive = observedHealth && typeof observedHealth.ready === "boolean";
		const health = isObservedActive ? { ...item, ...observedHealth } : capacityReady
		  ? { ...item, ready: true, namespace_exists: true, interface_exists: true, address_configured: true, routes_configured: 1, peer_configured: true }
          : item;
		const namespace = String(health.namespace || fallback.namespace || "");
		const jobKeepalive = job.summary?.token_keepalive as any;
		const observeKeepalive = observe?.summary?.token_keepalive as any;
		// 稳态observe 的续存数据才是当前真实状态；创建任务那份快照在建完池时就冻结了
		// （keepalive goroutine 随job 结束停止），最后一批创建的客户端在里面永远
		// 是 attempts=0，任务结束后整列会一直显示「【创建期】等待首次 refreshToken」。
		// 所以按命名空间取数时优先用 observe 的条目，只有它还没有任何成功续存时才
		// 回退创建期条目兜底。
		const nsCandidates = [observeKeepalive?.by_namespace?.[namespace], jobKeepalive?.by_namespace?.[namespace]].filter(Boolean) as any[];
		const clientKeepalive = nsCandidates.find((item) => Number(item.attempts || 0) > 0) || nsCandidates[0];
		const keepalive = clientKeepalive === observeKeepalive?.by_namespace?.[namespace]
		  ? observeKeepalive
		  : clientKeepalive === jobKeepalive?.by_namespace?.[namespace]
		    ? jobKeepalive
		    : observeKeepalive || jobKeepalive;
		const keepalivePhase = String(
		  (observe ? observeKeepalive?.phase || "steady" : undefined)
		  || keepalive?.phase
		  || (observe ? "steady" : "creating")
		);
        const tokenKeepaliveAttempts = Number(clientKeepalive?.attempts || 0);
        const tokenKeepaliveSucceeded = Number(clientKeepalive?.succeeded || 0);
        const tokenKeepaliveFailed = Number(clientKeepalive?.failed || 0);
        const hasExplicitError = Boolean(health.error || (observedHealth && observedHealth.error));
        const provisioned = !hasExplicitError && (typeof health.ready === "boolean" ? health.ready : (
          Boolean(health.ready) ||
          Boolean(item.ready) ||
          capacityReady ||
          Boolean(health.namespace_exists && health.interface_exists)
        ));
        const phaseLabel = keepalivePhase === "steady" ? "稳态" : "创建期";
        const tokenKeepalive = !keepalive
          ? (provisioned ? "等待首次 refreshToken" : "未启动")
          : clientKeepalive?.terminal
            ? "登录已过期，请重新生成上下文"
            : tokenKeepaliveAttempts > 0
              ? `【${phaseLabel}】${tokenKeepaliveSucceeded}/${tokenKeepaliveAttempts} 成功，失败 ${tokenKeepaliveFailed}`
              : observe
                ? `【${phaseLabel}】等待首次 refreshToken`
                : isTerminalJobStatus(job.status)
                  ? "创建期已结束，等待稳态保活启动"
                  : `【${phaseLabel}】等待首次 refreshToken`;
        const observedRoutes = Array.isArray(health.observed_routes) ? health.observed_routes : (Array.isArray(health.observedRoutes) ? health.observedRoutes : []);
        const allowedIps = health.allowed_ips ?? health.allowedIps ?? fallback.allowed_ips ?? fallback.allowedIps;
        return {
          key: `${job.jobId}-${health.namespace || fallback.namespace || index}`,
          agent: job.label,
		  // Agent-local indexes restart from 1. contextStart is the 1-based
		  // global allocation offset, so it keeps the combined pool unambiguous.
		  index: Number(job.contextStart || 1) + Number(health.index || fallback.index || index + 1) - 1,
          namespace,
          interface: String(health.interface || fallback.interface || ""),
          username: health.username || fallback.username,
          address: health.address || fallback.address,
          endpoint: health.endpoint || fallback.endpoint,
          allowedIps,
          observedRoutes: observedRoutes.length ? observedRoutes : splitWireGuardAllowedIps(allowedIps),
          namespaceExists: Boolean(health.namespace_exists ?? health.namespaceExists),
          interfaceExists: Boolean(health.interface_exists ?? health.interfaceExists),
          addressConfigured: Boolean(health.address_configured ?? health.addressConfigured),
          routesConfigured: Number(health.routes_configured ?? health.routesConfigured ?? observedRoutes.length ?? 0),
          peerConfigured: Boolean(health.peer_configured ?? health.peerConfigured),
          latestHandshakeAgeSec: health.latest_handshake_age_sec ?? health.latestHandshakeAgeSec,
          transferRxBytes: health.transfer_rx_bytes ?? health.transferRxBytes,
          transferTxBytes: health.transfer_tx_bytes ?? health.transferTxBytes,
          ready: provisioned,
		  creationStatus: provisioned ? "ready" : health.error ? "failed" : observedHealth ? "checking" : "creating",
          tokenKeepalive,
          tokenKeepaliveAttempts,
          tokenKeepaliveSucceeded,
          tokenKeepaliveFailed,
          tokenKeepaliveLastError: String(clientKeepalive?.last_error || ""),
          warnings: Array.isArray(health.warnings) ? health.warnings : [],
          error: health.error
        } as WireGuardClientHealthRow;
      });
    })
  ), [wireGuardClientsJobs, wireGuardObserveJobs]);
	const reportWireGuardClientRows = wireGuardClientHealthRows.length
		? wireGuardClientHealthRows
		: wireGuardClientEvidenceRows;
	useEffect(() => {
		if (!wireGuardClientHealthRows.length) return;
		setWireGuardClientEvidenceRows(wireGuardClientHealthRows);
	}, [wireGuardClientHealthRows]);
	useEffect(() => {
		setWireGuardClientPagination((previous) => {
			const lastPage = Math.max(1, Math.ceil(wireGuardClientHealthRows.length / previous.pageSize));
			return previous.current <= lastPage ? previous : { ...previous, current: lastPage };
		});
	}, [wireGuardClientHealthRows.length]);
  const wireGuardClientReadyCount = useMemo(() => {
    return wireGuardClientsJobs.reduce((sum, job) => sum + (wireGuardPoolUsableClients(job, wireGuardClientHealthRows) ?? 0), 0);
  }, [wireGuardClientHealthRows, wireGuardClientsJobs]);
  const wireGuardTokenKeepaliveTotals = useMemo(() => wireGuardClientHealthRows.reduce((totals, row) => ({
    attempts: totals.attempts + Number(row.tokenKeepaliveAttempts || 0),
    succeeded: totals.succeeded + Number(row.tokenKeepaliveSucceeded || 0),
    failed: totals.failed + Number(row.tokenKeepaliveFailed || 0)
  }), { attempts: 0, succeeded: 0, failed: 0 }), [wireGuardClientHealthRows]);
  const wireGuardCapacityStepRows = useMemo(() => wireGuardClientsJobs.flatMap((job) => (
    Array.isArray(job.summary?.capacity_steps) ? job.summary.capacity_steps : []
  ).map((step: any, index: number) => {
    const plannedClients = Number(step.planned_clients || 0);
    const readyClients = Number(step.ready_clients || 0);
    return {
      key: `${job.jobId || job.agentId}-${index}`,
      agent: job.label,
      plannedClients,
      createdClients: Number(step.created_clients || 0),
      readyClients,
      readyRate: Number(step.ready_rate ?? (plannedClients > 0 ? readyClients / plannedClients : 0))
    };
  })), [wireGuardClientsJobs]);
  const wireGuardCapacityLadderRows = useMemo(() => {
    const grouped = new Map<number, typeof wireGuardCapacityStepRows>();
    wireGuardCapacityStepRows.forEach((row) => grouped.set(row.plannedClients, [...(grouped.get(row.plannedClients) || []), row]));
    return [...grouped.entries()].sort(([left], [right]) => left - right).map(([plannedPerNode, rows], index) => {
      const plannedClients = rows.reduce((sum, row) => sum + row.plannedClients, 0);
      const createdClients = rows.reduce((sum, row) => sum + row.createdClients, 0);
      const readyClients = rows.reduce((sum, row) => sum + row.readyClients, 0);
      const readyRate = plannedClients > 0 ? readyClients / plannedClients : 0;
      return {
        key: `ladder-${plannedPerNode}`,
        name: `阶梯 ${index + 1}`,
        plannedPerNode,
        plannedClients,
        createdClients,
        readyClients,
        readyRate,
        nodeCount: rows.length,
        status: createdClients < plannedClients ? "创建未完成" : readyClients < plannedClients ? "存在未 Ready 客户端" : "验证通过",
        rows
      };
    });
  }, [wireGuardCapacityStepRows]);
  const wireGuardCapacityLadderOverview = useMemo(() => {
    const passedRows = wireGuardCapacityLadderRows.filter((row) => row.readyClients === row.plannedClients && row.plannedClients > 0);
    const firstAbnormal = wireGuardCapacityLadderRows.find((row) => row.readyClients < row.plannedClients);
    const maxReady = wireGuardCapacityLadderRows.reduce((max, row) => Math.max(max, row.readyClients), 0);
    return {
      verifiedCapacity: passedRows.length ? passedRows[passedRows.length - 1].plannedClients : 0,
      maxReady,
      firstAbnormal: firstAbnormal?.name || "无",
      nodeCount: Math.max(0, ...wireGuardCapacityLadderRows.map((row) => row.nodeCount))
    };
  }, [wireGuardCapacityLadderRows]);
  const wireGuardClientAgentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    wireGuardClientHealthRows.forEach((row) => counts.set(row.agent, (counts.get(row.agent) || 0) + 1));
    return [...counts.entries()].map(([agent, count]) => `${agent}: ${count}`).join(" · ");
  }, [wireGuardClientHealthRows]);
  const reportCoverageRows = useMemo(() => {
    const controlSamples = Number(overallRow?.samples || 0);
    const businessTotal = Number(businessSummaryRaw?.total_requests || 0);
    const tunnelCount = tunnelDisplayRows.length;
    const wgTotal = reportWireGuardClientRows.length;
    const wgReady = reportWireGuardClientRows.filter((row) => row.ready).length;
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
    if (reportScope === "specialty") {
      const sourceKey = currentReportDomain === "realBusiness" ? "business" : currentReportDomain;
      const sourceRow = rows.find((row) => row.key === sourceKey);
      const specialtyRow = currentReportDomain === "realBusiness"
        ? {
            ...(sourceRow || rows[0]),
            key: "realBusiness",
            domain: "真实业务场景",
            status: hasRealBusinessEvidence ? "ready" : "missing",
            content: "业务旅程、完成用户、Ready、业务请求、成功率与验收结论",
            evidence: hasRealBusinessEvidence ? "已有真实业务场景结果" : "暂无真实业务场景结果"
          }
        : sourceRow;
      return [
        rows[0],
        ...(specialtyRow ? [specialtyRow] : []),
        rows.find((row) => row.key === "raw")!
      ].filter(Boolean);
    }
    return rows;
  }, [businessSummaryRaw, currentReportDomain, executionJobs.length, hasRealBusinessEvidence, overallRow, reportScope, reportWireGuardClientRows, summaryRaw, trendPoints.length, tunnelDisplayRows.length, tunnelSummaries.length, wireGuardClientReadyCount, wireGuardClientsJobs.length]);
  const reportPlanSuggestions = useMemo(() => {
    const missing = reportCoverageRows.filter((row) => row.status === "missing").map((row) => row.domain);
    const warn = reportCoverageRows.filter((row) => row.status === "warn").map((row) => row.domain);
    const out: string[] = [];
    if (reportScope === "specialty") {
      if (!missing.length && !warn.length) out.push(`当前${currentReportDomainLabel}证据已覆盖，可直接导出专项报告。`);
      if (missing.length) out.push(`当前${currentReportDomainLabel}暂无可用结果，请先完成该专项测试或从历史对比中恢复同专项任务。`);
      if (warn.length) out.push(`${currentReportDomainLabel}存在需要关注的结果项，建议在报告中保留风险说明。`);
      return out;
    }
    if (!missing.length && !warn.length) out.push("报告证据链完整，可作为一次综合性能测试交付。");
    if (missing.includes("控制层")) out.push("缺少控制层结果时，报告无法说明控制面登录、策略和上下文生成能力。");
    if (missing.includes("业务层")) out.push("缺少业务层结果时，报告无法说明授权应用访问链路的端到端容量。");
    if (missing.includes("网络链路专项")) out.push("缺少网络链路采样时，报告无法单独证明 WireGuard 通道吞吐和丢包情况。");
    if (missing.includes("客户端专项")) out.push("缺少客户端专项健康验收时，报告无法证明多客户端 namespace 是否真实可用。");
    if (warn.includes("客户端专项")) out.push("客户端专项存在未 Ready 项，建议先处理健康验收告警后再交付报告。");
    if (missing.includes("原始证据")) out.push("缺少原始证据时，建议先恢复历史任务或完成一次实际执行再导出。");
    return out;
  }, [currentReportDomainLabel, reportCoverageRows, reportScope]);
  const reportReadyCount = useMemo(() => reportCoverageRows.filter((row) => row.status === "ready").length, [reportCoverageRows]);
  const reportOverview = useMemo(() => ({
    coverage: `${reportReadyCount}/${reportCoverageRows.length}`,
    controlSamples: Number(overallRow?.samples || 0),
    businessRequests: Number(businessSummaryRaw?.total_requests || 0),
    wireGuardReady: `${reportWireGuardClientRows.filter((row) => row.ready).length}/${reportWireGuardClientRows.length}`,
    tunnelSamples: tunnelDisplayRows.length,
    rawEvidence: summaryRaw || businessSummaryRaw || tunnelSummaries.length || wireGuardClientsJobs.length ? "有" : "无"
  }), [businessSummaryRaw, overallRow, reportCoverageRows.length, reportReadyCount, reportWireGuardClientRows, summaryRaw, tunnelDisplayRows.length, tunnelSummaries.length, wireGuardClientsJobs.length]);
  const reportDomainOptions: Array<{ value: SpecialtyReportDomain; label: string; available: boolean }> = [
    { value: "control", label: "控制器专项", available: Number(overallRow?.samples || 0) > 0 },
    { value: "wireguard", label: "客户端专项", available: reportWireGuardClientRows.length > 0 || wireGuardClientsJobs.length > 0 },
    { value: "business", label: "业务访问专项", available: Number(businessSummaryRaw?.total_requests || 0) > 0 },
    { value: "tunnel", label: "网络链路专项", available: tunnelDisplayRows.length > 0 },
    { value: "realBusiness", label: "真实业务场景", available: hasRealBusinessEvidence }
  ];
  const selectedReportDomainOption = reportDomainOptions.find((item) => item.value === reportDomainSelection) || reportDomainOptions[0];
  // 「采样条数」应反映实际观测点数量。最终汇总行是同一次测试的结论行而不是
  // 一个额外的观测点，所以在计数口径里排除它。
  const tunnelObservationRows = useMemo(() => {
    const observations = tunnelDisplayRows.filter((item) => !item.final);
    return observations.length ? observations : tunnelDisplayRows;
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
      count: tunnelObservationRows.length,
      finalized: finalRows.length > 0,
      status: tunnelPhase
    };
  }, [tunnelDisplayRows, tunnelObservationRows.length, tunnelPhase]);
  const tunnelTiming = useMemo(() => jobsTimingTile(tunnelJobs, liveClockTick), [tunnelJobs, liveClockTick]);
  const tunnelSampleTotals = useMemo(() => {
    const finalRows = tunnelDisplayRows.filter((item) => item.final);
    const finalJobIds = new Set(finalRows.map((item) => item.jobId).filter(Boolean));
    const source = finalRows.length
      ? tunnelDisplayRows.filter((item) => item.final || !finalJobIds.has(item.jobId))
      : tunnelDisplayRows;
    const transfer = aggregateTunnelTransfer(source);
    const totals = (selector: (item: TunnelSampleRow) => number | undefined) => source
      .map(selector)
      .filter((value): value is number => Number.isFinite(Number(value)))
      .reduce((sum, value) => sum + Number(value), 0);
    const retransmits = source.reduce((acc, item) => acc + Number(item.retransmits || 0), 0);
    return {
      rows: tunnelObservationRows.length,
      agents: new Set(tunnelDisplayRows.map((item) => item.agent || item.jobId).filter(Boolean)).size,
      sentBytes: transfer.sentBytes,
      receivedBytes: transfer.receivedBytes,
      receivedMeasured: transfer.receivedMeasured,
      retransmits,
      lostPackets: totals((item) => item.lostPackets),
      packets: totals((item) => item.packets),
      errors: source.filter((item) => Boolean(item.error)).length,
      partial: source.filter((item) => Boolean(item.partial)).length
    };
  }, [tunnelDisplayRows, tunnelObservationRows.length]);
  const executionReadinessRows = useMemo(() => {
    const rows: ReadinessRow[] = [];
    const add = (level: ReadinessRow["level"], domain: string, item: string, detail: string, action = "-") => {
      rows.push({ key: `${domain}-${item}-${rows.length}`, level, domain, item, detail, action });
    };
    const wantsControl = runDomain === "control" || runDomain === "composite";
    const wantsBusiness = runDomain === "business" || runDomain === "composite";
    const wantsTunnel = runDomain === "tunnel" || runDomain === "composite";
    const wantsWireGuard = runDomain === "wireguard" || runDomain === "composite";
    const tunnelClientIds = (model.tunnel.clientAgentIds || []).filter(Boolean);
    const hasExplicitTunnelClients = runDomain === "tunnel" && tunnelClientIds.length > 0;
    const tunnelSelectedAgents = hasExplicitTunnelClients
      ? pressureTestAgents.filter((agent) => tunnelClientIds.includes(agent.id))
      : [];
    const readinessAgents = runDomain === "wireguard"
      ? wireGuardSelectedAgents
      : hasExplicitTunnelClients
        ? tunnelSelectedAgents
        : selectedAgents;
    const readinessAgentWeights = runDomain === "wireguard" ? wireGuardAgentWeights : agentWeights;
    const readinessWeightTotal = hasExplicitTunnelClients
      ? 100
      : readinessAgents.reduce((total, agent) => total + clampPercent(readinessAgentWeights[agent.id] || 0), 0);
    if (!activeEnvironment.controllerHost.trim() || !activeEnvironment.controllerPort) {
      add("block", "测试环境", "控制层地址", "当前测试环境缺少控制层地址或端口。", "到测试环境页补齐控制层地址。");
    } else {
      add("ok", "测试环境", "控制层地址", environmentController);
    }
    if (model.run.remoteEnabled) {
      if (!readinessAgents.length) {
        add("block", "Agent", "远程执行节点", "远程模式已开启，但没有选择 Agent。", "在终端管理中选择在线 Agent。");
      } else if (!hasExplicitTunnelClients && (readinessWeightTotal !== 100 || readinessAgents.some((agent) => clampPercent(readinessAgentWeights[agent.id] || 0) <= 0))) {
        add("block", "Agent", "分压比例", `当前分压合计 ${readinessWeightTotal}%，且每个选中 Agent 必须大于 0。`, "调整 Agent 分压比例为合计 100%。");
      } else {
        add("ok", "Agent", "分压比例", `已选择 ${readinessAgents.length} 个 Agent，分压合计 100%。`);
      }
      const offline = readinessAgents.filter((agent) => agent.status !== "online");
      if (offline.length) add("warn", "Agent", "在线状态", `存在非在线 Agent: ${offline.map((agent) => agentDisplayName(agent)).join(", ")}`, "执行前刷新 Agent 状态。");
      const requiredRole = wantsTunnel ? "network_client" : (wantsControl || wantsBusiness || wantsWireGuard ? "load_generator" : "");
      if (requiredRole) {
        const unauthorized = readinessAgents.filter((agent) => (agent.allowed_roles || []).length > 0 && !(agent.allowed_roles || []).includes(requiredRole));
        if (unauthorized.length) add("block", "Agent", "用途授权", `以下 Agent 未授权 ${requiredRole}: ${unauthorized.map((agent) => agentDisplayName(agent)).join(", ")}`, "在 Agent 管理中编辑用途授权，或更换候选节点。");
      }
      const collectorOnly = readinessAgents.filter((agent) => (agent.allowed_roles || []).length > 0 && (agent.allowed_roles || []).includes("monitor_collector") && !(agent.allowed_roles || []).includes("load_generator"));
      if (collectorOnly.length && (wantsControl || wantsBusiness || wantsWireGuard)) add("block", "Agent", "采集专用节点", `选中的 Agent 仅授权资源采集，不能用于压测: ${collectorOnly.map((agent) => agentDisplayName(agent)).join(", ")}`, "选择授权 load_generator 的 Agent。");
    } else {
      add("ok", "Agent", "执行模式", "本次使用本地托管 Agent。");
    }
    const monitoringRow = monitoringReadiness(
      Boolean(model.monitoring.enabled),
      Boolean(model.monitoring.continueOnFailure),
      selectedMonitoringNodeIds.length
    );
    if (monitoringRow) add(monitoringRow.level, monitoringRow.domain, monitoringRow.item, monitoringRow.detail, monitoringRow.action);
    if (wantsControl) {
      const selectedControl = controlSelectedScenarioIds;
      const effectiveControl = selectedControl;
      if (!effectiveControl.length) add("block", "控制层", "执行场景", "未勾选任何控制层场景。", "在控制层专项测试中至少勾选一个场景。");
      else add("ok", "控制层", "执行场景", `已选择 ${effectiveControl.length} 个控制层场景。`);
      if (!getEffectiveCsvInput().content && !getEffectiveCsvInput().path.trim()) {
        add("block", "控制层", "CSV 数据", "未上传 CSV，且测试环境没有 CSV 路径。", "在测试环境上传 CSV 或填写执行端可读取路径。");
      } else if (csvInspection.mode !== "path" && csvInspection.missing.length) {
        add("block", "控制层", "CSV 字段", `CSV 缺少字段: ${csvInspection.missing.join(", ")}`, "重新上传包含必需字段的 CSV。");
      } else if (csvInspection.mode === "path") {
        add("ok", "控制层", "CSV 路径", csvInspection.previewError ? `使用执行端路径，本机无法预览远端文件: ${csvInspection.previewError}` : "使用执行端路径，启动时由 Agent 读取并校验 CSV。", "无需处理；若 Agent 读取失败，任务日志会给出路径或字段错误。");
      } else {
        add("ok", "控制层", "CSV 字段", csvInspection.mode === "preview" ? `已读取本机 CSV 表头预览，估算 ${csvInspection.rowCount} 行数据。` : `已加载 CSV，${csvInspection.rowCount} 行数据。`);
      }
    }
    if (wantsBusiness) {
      const businessConfigError = validateBusinessConfiguration({
        interfaces: model.business.interfaces,
        scenarios: model.business.scenarios,
        selectedScenarioIds: businessSelectedScenarioIds
      });
      if (!model.business.enabled) add("warn", "业务层", "业务开关", "业务层访问测试当前未开启。", "需要业务流量时打开业务层开关。");
      if (!model.business.interfaces.length || !model.business.scenarios.length) {
        add("block", "业务层", "接口与场景", "业务接口库或业务场景为空。", "先配置业务接口和业务场景。");
      } else if (businessConfigError) {
        add("block", "业务层", "接口可执行性", businessConfigError, "补齐业务场景和真实接口 URL 后再启动。");
      } else if (!businessSelectedScenarioIds.length) {
        add("block", "业务层", "执行场景", "暂无可执行的业务场景。", "在业务场景编排中创建场景并选择接口。");
      } else {
        add("ok", "业务层", "执行场景", `已选择 ${businessSelectedScenarioIds.length} 个业务场景。`);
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
      if (model.wireguardClientSim.enabled && model.run.remoteEnabled && !readinessAgents.some((agent) => agent.namespace_mode)) {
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
      if (model.tunnel.enabled && model.tunnel.protocol === "udp" && !(model.tunnel.bandwidth || "").trim()) {
        add("warn", "隧道", "UDP 带宽", "UDP 模式未填写 bandwidth，将使用执行器默认 100M。", "建议填写如 100M、1G。");
      }
      if (model.tunnel.enabled && model.run.remoteEnabled && !(model.tunnel.namespace || "").trim() && !wireGuardClientHealthRows.some((row) => row.ready)) {
        add("block", "隧道", "命名空间", "远程模式下未发现就绪的 WireGuard 客户端命名空间，任务会因 ip netns exec 失败而终止。", "先在客户端专项创建客户端池并等待 Ready，或在链路参数中手动填写 namespace。");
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
    pressureTestAgents,
    selectedBusinessScenarios,
    businessSelectedScenarioIds,
    controlSelectedScenarioIds,
    selectedWeightTotal,
    agentWeights,
    wireGuardAgentWeights,
    wireGuardSelectedAgents,
    wireGuardClientHealthRows,
    model.monitoring.enabled,
    model.monitoring.continueOnFailure,
    selectedMonitoringNodeIds.length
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
    } else if (model.run.remoteEnabled && !effectiveCsv.content.trim()) {
      add("block", "测试环境", "远程 CSV 内容", "远程真实业务执行必须上传 CSV 内容，不能只填写执行端路径。", "点击上传 CSV，确保页面加载完整文件内容后再启动。");
    } else if (csvInspection.mode !== "path" && csvInspection.missing.length) {
      add("block", "测试环境", "CSV 字段", `CSV 缺少字段: ${csvInspection.missing.join(", ")}`, "重新上传包含必需字段的 CSV。");
    } else {
      add("ok", "测试环境", "CSV 数据", effectiveCsv.content.trim() ? `已加载 CSV，${csvInspection.rowCount} 行数据。` : csvInspection.mode === "preview" ? `使用路径: ${displayPath(effectiveCsv.path)}，已读取本机表头预览。` : `使用路径: ${displayPath(effectiveCsv.path)}`);
    }
    if (model.run.remoteEnabled) {
      if (!selectedAgents.length) {
        add("block", "Agent", "远程执行节点", "远程模式已开启，但没有选择 Agent。", "在终端管理中选择在线 Agent。");
      } else if (selectedWeightTotal !== 100 || selectedAgents.some((agent) => clampPercent(agentWeights[agent.id] || 0) <= 0)) {
        add("block", "Agent", "分压比例", `当前分压合计 ${selectedWeightTotal}%，且每个选中 Agent 必须大于 0。`, "调整 Agent 分压比例为合计 100%。");
      } else {
        add("ok", "Agent", "分压比例", `已选择 ${selectedAgents.length} 个 Agent，分压合计 100%。`);
      }
      const offline = selectedAgents.filter((agent) => agent.status !== "online");
      if (offline.length) add("warn", "Agent", "在线状态", `存在非在线 Agent: ${offline.map((agent) => agentDisplayName(agent)).join(", ")}`, "执行前刷新 Agent 状态。");
      const unsupported = selectedAgents.filter((agent) => !agentVersionAtLeast(agent.version || "", EXPECTED_AGENT_VERSION) || agent.mixed_journey === false || agent.real_business === false);
      if (unsupported.length) {
        add("block", "Agent", "版本能力", `真实业务场景需要 Agent ${EXPECTED_AGENT_VERSION} 且支持 mixed_journey/real_business，当前不匹配: ${unsupported.map((agent) => `${agentDisplayName(agent)}=版本${agent.version || "未知"}, mixed_journey=${agent.mixed_journey === undefined ? "未透传" : agent.mixed_journey ? "是" : "否"}, real_business=${agent.real_business === undefined ? "未透传" : agent.real_business ? "是" : "否"}`).join(", ")}`, "在终端管理点击更新，或复制安装/更新命令重新安装 Agent。");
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
    const monitoringRow = monitoringReadiness(
      Boolean(model.monitoring.enabled),
      Boolean(model.monitoring.continueOnFailure),
      selectedMonitoringNodeIds.length
    );
    if (monitoringRow) add(monitoringRow.level, monitoringRow.domain, monitoringRow.item, monitoringRow.detail, monitoringRow.action);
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
    const enabledSteps = enabledRealBusinessScenarios.flatMap((scenario) => effectiveRealBusinessSteps(scenario));
    const needsNamespace = enabledSteps.some((step) => step.type === "client" || step.action === "create_client" || step.action === "wait_ready" || step.action === "business_access");
    if (needsNamespace && model.run.remoteEnabled && !selectedAgents.some((agent) => agent.namespace_mode)) {
      add("block", "WireGuard", "namespace 能力", "真实业务场景包含客户端/业务访问动作，但已选 Agent 未报告 namespace 能力。", "在终端管理刷新能力，或更新 Linux Agent。");
    }
    if (enabledSteps.some((step) => step.action === "business_access") && model.run.remoteEnabled) {
      const missingRuntime = selectedAgents.filter((agent) => agent.namespace_business_pool === false);
      if (missingRuntime.length) add("block", "Agent", "客户端运行时", `以下 Agent 未报告统一 namespace worker pool: ${missingRuntime.map((agent) => agentDisplayName(agent)).join("，")}`, "更新 Agent 后重新刷新能力。");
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
    selectedWeightTotal,
    model.monitoring.enabled,
    model.monitoring.continueOnFailure,
    selectedMonitoringNodeIds.length
  ]);

  const jumpToReadinessTarget = (row: ReadinessRow) => {
    if (row.domain === "测试环境") {
      setView("environment");
      return;
    }
    if (row.domain === "资源监控") {
      setView("run");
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
      setControlWorkStep("execution");
      return;
    }
    if (row.domain === "业务层") {
      setView("run");
      setRunDomain("business");
      setBusinessWorkStep("execution");
      return;
    }
    if (row.domain === "WireGuard") {
      setView("run");
      setRunDomain("wireguard");
      setClientWorkStep("pool");
      return;
    }
    if (row.domain === "隧道") {
      setView("run");
      setRunDomain("tunnel");
      setTunnelWorkStep("topology");
    }
  };
  const renderReadinessAction = (_: string, row: ReadinessRow) => (
    <Space direction="vertical" size={4}>
      <Text type="secondary">{row.action}</Text>
      {row.level !== "ok" ? (
        <Button size="small" onClick={() => { Modal.destroyAll(); jumpToReadinessTarget(row); }}>去处理</Button>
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
  const businessResultSourceDomain = useMemo(() => {
    const historyDomain = history.find((record) => record.id === activeHistoryId)?.domain;
    if (historyDomain === "business" || historyDomain === "wireguard") return historyDomain;
    if (!businessJobs.length) return "";
    return businessJobs.some((job) => job.strategy === "wireguard_namespace") ? "wireguard" : "business";
  }, [activeHistoryId, businessJobs, history]);
  const businessResultMatchesSubView = (resultSubView === "business" || resultSubView === "wireguard") && businessResultSourceDomain === resultSubView;
  const activeResultDomain = useMemo(() => {
    const historyDomain = history.find((record) => record.id === activeHistoryId)?.domain;
    if (historyDomain) return historyDomain;
    if (resultSource === "mixed") return "composite";
    if (businessResultSourceDomain) return businessResultSourceDomain;
    if (tunnelJobs.length || tunnelSamples.length || tunnelSummaries.length) return "tunnel";
    if (executionJobs.length || summaryRaw) return "control";
    return "";
  }, [activeHistoryId, businessResultSourceDomain, executionJobs.length, history, resultSource, summaryRaw, tunnelJobs.length, tunnelSamples.length, tunnelSummaries.length]);
  const controlResultMatchesSubView = !activeResultDomain || activeResultDomain === "control";
  const tunnelResultMatchesSubView = !activeResultDomain || activeResultDomain === "tunnel";
  const normalizedBusinessNodes = useMemo(() => buildResultNodes(businessSummaryRaw, "business_app"), [businessSummaryRaw]);
  const directBusinessJobs = useMemo(
    () => businessJobs.filter((job) => job.strategy !== "wireguard_namespace"),
    [businessJobs]
  );
  const directBusinessRunning = directBusinessJobs.some((job) => !isTerminalJobStatus(job.status));
  const directBusinessPhase = !directBusinessJobs.length
    ? "idle"
    : directBusinessRunning
      ? "running"
      : directBusinessJobs.some((job) => job.status === "failed")
        ? "failed"
        : directBusinessJobs.some((job) => job.status === "stopped")
          ? "stopped"
          : "done";
  const businessTiming = useMemo(() => jobsTimingTile(directBusinessJobs, liveClockTick), [directBusinessJobs, liveClockTick]);
  const realBusinessTiming = useMemo(() => jobsTimingTile(executionJobs, liveClockTick), [executionJobs, liveClockTick]);
  const businessCurrentPhase = useMemo(() => directBusinessJobs.find((job) => !isTerminalJobStatus(job.status))?.phaseName || directBusinessJobs[directBusinessJobs.length - 1]?.phaseName || "-", [directBusinessJobs]);
  const businessLiveObservation = useMemo(() => {
    const activeJobs = directBusinessJobs.filter((job) => !isTerminalJobStatus(job.status));
    const lastPhaseId = directBusinessJobs[directBusinessJobs.length - 1]?.phaseId;
    const lastPhaseJobs = lastPhaseId ? directBusinessJobs.filter((job) => job.phaseId === lastPhaseId) : directBusinessJobs;
    const currentJobs = activeJobs.length ? activeJobs : lastPhaseJobs;
    const currentSummary = mergeBusinessSummaries(currentJobs.map((job) => job.summary), "parallel") || {};
    const currentOverview = businessOverview(currentSummary);
		const elapsedSec = Math.max(Number(currentSummary.elapsed_sec || 0), ...currentJobs.map((job) => jobElapsedSeconds(job, liveClockTick)), 0);
		const plannedSec = Math.max(Number(currentSummary.planned_duration_sec || 0), ...currentJobs.map((job) => Number(job.durationSec || 0)), 0);
    return {
      jobRows: currentJobs,
      // 终态回退到末阶段任务时，样本/TPS 等只是末阶段口径，界面必须标注。
      basis: activeJobs.length ? "running" : (currentJobs.length < directBusinessJobs.length ? "last_phase" : "all"),
      elapsedSec,
      plannedSec,
      remainingSec: activeJobs.length && plannedSec > 0 ? Math.max(0, plannedSec - elapsedSec) : 0,
      total: Number(currentOverview.total || 0),
      success: Number(currentOverview.success || 0),
      fail: Number(currentOverview.fail || 0),
      successRate: Number(currentOverview.successRate || 0),
      rps: Number(currentOverview.rps || 0),
      uploadMbps: Number(currentOverview.uploadMbps || 0),
      downloadMbps: Number(currentOverview.downloadMbps || 0),
      failure_samples: Array.isArray(currentSummary?.failure_samples) ? currentSummary.failure_samples : []
    };
  }, [directBusinessJobs, liveClockTick]);
	const wireGuardBusinessJobs = useMemo(() => businessJobs.filter((job) => job.strategy === "wireguard_namespace"), [businessJobs]);
	const wireGuardBusinessActive = wireGuardBusinessJobs.some((job) => !isTerminalJobStatus(job.status));
	const [wireGuardElapsedTick, setWireGuardElapsedTick] = useState(Date.now());
	useEffect(() => {
		if (!wireGuardBusinessActive) return;
		const syncTick = () => setWireGuardElapsedTick(Date.now());
		syncTick();
		const timer = window.setInterval(syncTick, 1000);
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") syncTick();
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		window.addEventListener("focus", syncTick);
		window.addEventListener("pageshow", syncTick);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("focus", syncTick);
			window.removeEventListener("pageshow", syncTick);
		};
	}, [wireGuardBusinessActive]);

  const wireGuardAuditReportRows = useMemo((): WireGuardClientAuditReportRow[] => {
    const list: WireGuardClientAuditReportRow[] = [];
    for (const job of wireGuardBusinessJobs) {
      const records = (job.summary as any)?.client_audit_records || [];
      for (const rec of records) {
        if (rec?.audit === true || String(rec?.scenario || "").includes("连通与策略验收")) {
          list.push(normalizeWireGuardClientAuditRecord(rec, job.agentId || job.label));
        }
      }
    }
    return list;
  }, [wireGuardBusinessJobs]);

  const wireGuardAuditIssueRows = useMemo(() => buildWireGuardAuditIssueRows(wireGuardAuditReportRows), [wireGuardAuditReportRows]);
  const [clientAuditFilter, setClientAuditFilter] = useState<"all" | "allowed" | "blocked">("all");

  const filteredWireGuardAuditRows = useMemo(() => {
    if (clientAuditFilter === "allowed") return wireGuardAuditIssueRows.filter((r) => r.targetType === "allowed");
    if (clientAuditFilter === "blocked") return wireGuardAuditIssueRows.filter((r) => r.targetType === "blocked");
    return wireGuardAuditIssueRows;
  }, [clientAuditFilter, wireGuardAuditIssueRows]);

  const wireGuardAuditStats = useMemo(() => {
    const total = wireGuardAuditReportRows.length;
    const passed = wireGuardAuditReportRows.filter((r) => r.passed).length;
    const failed = total - passed;
    const allowedRows = wireGuardAuditReportRows.filter((r) => r.targetType === "allowed");
    const allowedPassed = allowedRows.filter((r) => r.passed).length;
    const blockedRows = wireGuardAuditReportRows.filter((r) => r.targetType === "blocked");
    const blockedPassed = blockedRows.filter((r) => r.passed).length;
    return {
      total,
      passed,
      failed,
      allowedTotal: allowedRows.length,
      allowedPassed,
      allowedFailed: allowedRows.length - allowedPassed,
      blockedTotal: blockedRows.length,
      blockedPassed,
      blockedFailed: blockedRows.length - blockedPassed,
      passRate: total > 0 ? (passed / total) * 100 : 100
    };
  }, [wireGuardAuditReportRows]);
  const wireGuardBusinessPhase = wireGuardBusinessJobs.length
    ? (wireGuardBusinessActive ? "running" : (wireGuardBusinessJobs.some((job) => job.status === "failed") ? "failed" : "done"))
    : "idle";
  const wireGuardBusinessOverviewData = wireGuardBusinessJobs.length ? businessOverviewData : businessOverview(null);
	const wireGuardBusinessLiveObservation = useMemo(() => {
		const activeJobs = wireGuardBusinessJobs.filter((job) => !isTerminalJobStatus(job.status));
		const lastPhaseID = wireGuardBusinessJobs[wireGuardBusinessJobs.length - 1]?.phaseId;
		const currentJobs = activeJobs.length ? activeJobs : (lastPhaseID ? wireGuardBusinessJobs.filter((job) => job.phaseId === lastPhaseID) : wireGuardBusinessJobs);
		const summary = mergeBusinessSummaries(currentJobs.map((job) => job.summary), "parallel") || {};
		const overview = businessOverview(summary);
		const elapsedSec = Math.max(Number(summary.elapsed_sec || 0), ...currentJobs.map((job) => jobElapsedSeconds(job, wireGuardElapsedTick)), 0);
		const plannedSec = Math.max(Number(summary.planned_duration_sec || 0), ...currentJobs.map((job) => Number(job.durationSec || 0)), wireGuardBusinessConfiguredPlanSec, 0);
		const activeClients = currentJobs.reduce((sum, job) => sum + Number(job.summary?.active_clients ?? job.concurrency ?? 0), 0);
		const completedClients = currentJobs.reduce((sum, job) => sum + Number(job.summary?.completed_clients || 0), 0);
		const scheduledClients = currentJobs.reduce((sum, job) => sum + Number(job.summary?.scheduled_clients ?? job.concurrency ?? 0), 0);
		const requestedParallelism = currentJobs.reduce((sum, job) => sum + Number(job.summary?.requested_client_parallelism ?? clientBusinessParallelism), 0);
		const actualWorkers = currentJobs.reduce((sum, job) => sum + Number(job.summary?.worker_limit || 0), 0);
		const queueDepth = currentJobs.reduce((sum, job) => sum + Number(job.summary?.queue_depth || 0), 0);
		const queueDelayCount = currentJobs.reduce((sum, job) => sum + Number(job.summary?.queue_delay_count || 0), 0);
		const queueDelayTotalMs = currentJobs.reduce((sum, job) => {
			const summary = job.summary || {};
			return sum + Number(summary.queue_delay_avg_ms || 0) * Number(summary.queue_delay_count || 0);
		}, 0);
		const queueDelayAvgMs = queueDelayCount > 0 ? queueDelayTotalMs / queueDelayCount : 0;
		const queueDelayMaxMs = currentJobs.reduce((max, job) => Math.max(max, Number(job.summary?.queue_delay_max_ms || 0)), 0);
		const runtimeLimitations = [...new Set(currentJobs.flatMap((job) => Array.isArray(job.summary?.runtime_limitations) ? job.summary.runtime_limitations.map((item: unknown) => String(item)) : []))];
		return {
			jobs: currentJobs,
			active: activeJobs.length > 0,
			phaseName: currentJobs[0]?.phaseName || "等待业务验证",
			elapsedSec,
			plannedSec,
			remainingSec: activeJobs.length && plannedSec > 0 ? Math.max(0, plannedSec - elapsedSec) : 0,
			activeClients, completedClients, scheduledClients, requestedParallelism, actualWorkers, queueDepth, queueDelayCount, queueDelayAvgMs, queueDelayMaxMs, runtimeLimitations,
			pendingClients: Math.max(0, scheduledClients - activeClients - completedClients),
			total: Number(overview.total || 0), success: Number(overview.success || 0), fail: Number(overview.fail || 0),
			successRate: Number(overview.successRate || 0), rps: Number(overview.rps || 0),
			failure_samples: Array.isArray(summary?.failure_samples) ? summary.failure_samples : []
		};
	}, [clientBusinessParallelism, wireGuardBusinessConfiguredPlanSec, wireGuardBusinessJobs, wireGuardElapsedTick]);
	const wireGuardBusinessTimingText = useMemo(() => {
		const observation = wireGuardBusinessLiveObservation;
		if (!wireGuardBusinessJobs.length) return `预计计划 ${formatDurationSec(wireGuardBusinessConfiguredPlanSec)}`;
		if (!observation.active) return `已运行 ${formatDurationSec(observation.elapsedSec)} / 计划 ${formatDurationSec(observation.plannedSec)}，已结束`;
		return `已运行 ${formatDurationSec(observation.elapsedSec)} / 计划 ${formatDurationSec(observation.plannedSec)}，剩余 ${formatDurationSec(observation.remainingSec)}`;
	}, [wireGuardBusinessConfiguredPlanSec, wireGuardBusinessJobs.length, wireGuardBusinessLiveObservation]);
  const businessAgentSummaryRows = useMemo(() => businessAgentRows(directBusinessJobs), [directBusinessJobs]);
	const wireGuardBusinessResultRows = useMemo(() => wireGuardBusinessJobs.map((job) => {
		const summary = job.summary || {};
		const overview = businessOverview(summary);
		const terminal = isTerminalJobStatus(job.status);
		return {
			key: job.jobId,
			agent: job.label,
			phase: job.phaseName || "-",
			status: job.status,
			scheduledClients: Number(summary.scheduled_clients ?? job.concurrency ?? 0),
			activeClients: Number(summary.active_clients ?? 0),
			completedClients: Number(summary.completed_clients ?? (terminal ? job.concurrency : 0)),
			requestedParallelism: Number(summary.requested_client_parallelism ?? clientBusinessParallelism),
			workerLimit: Number(summary.worker_limit || 0),
			queueDepth: Number(summary.queue_depth || 0),
			queueDelayAvgMs: Number(summary.queue_delay_avg_ms || 0),
			queueDelayMaxMs: Number(summary.queue_delay_max_ms || 0),
			queueDelayCount: Number(summary.queue_delay_count || 0),
			total: Number(overview.total || 0),
			fail: Number(overview.fail || 0),
			successRate: Number(overview.successRate || 0),
			avgMs: Number(overview.avgMs || 0),
			error: job.error || ""
		};
	}), [clientBusinessParallelism, wireGuardBusinessJobs]);
	const wireGuardBusinessClientTotals = useMemo(() => wireGuardBusinessResultRows.reduce((acc, row) => ({
		scheduled: acc.scheduled + row.scheduledClients,
		active: acc.active + row.activeClients,
		completed: acc.completed + row.completedClients
	}), { scheduled: 0, active: 0, completed: 0 }), [wireGuardBusinessResultRows]);
  const businessScenarioRows = useMemo(() => businessGroupRows(businessSummaryRaw?.business_scenarios, "scenario", Number(businessSummaryRaw?.elapsed_sec || 0)), [businessSummaryRaw]);
  const businessInterfaceRows = useMemo(() => businessGroupRows(businessSummaryRaw?.business_interfaces, "interface", Number(businessSummaryRaw?.elapsed_sec || 0)), [businessSummaryRaw]);
  const businessFailureDetails = useMemo(() => businessFailureRows(businessSummaryRaw), [businessSummaryRaw]);
  const businessPhaseRows = useMemo(() => {
    const groups = new Map<string, BusinessExecutionJob[]>();
    for (const job of directBusinessJobs) {
      const key = job.phaseId || job.phaseName || job.label;
      groups.set(key, [...(groups.get(key) || []), job]);
    }
    return [...groups.entries()].map(([key, jobs], index) => {
      const summary = mergeBusinessSummaries(jobs.map((job) => job.summary), "parallel") || {};
      const overview = businessOverview(summary);
      const interfaceRows = businessGroupRows(summary.business_interfaces, "phase-interface", Number(summary.elapsed_sec || 0));
      const elapsedSec = Math.max(
        Number(summary.elapsed_sec || 0),
        ...jobs.map((job) => secondsBetween(job.startedAt, job.finishedAt)),
        0
      );
      const durationSec = Math.max(...jobs.map((job) => Number(job.durationSec || 0)), Number(summary.planned_duration_sec || 0), 0);
      const total = Number(overview.total || 0);
      const success = Number(overview.success || 0);
      const fail = Number(overview.fail || 0);
      return {
        key,
        name: jobs[0]?.phaseName || `阶段 ${index + 1}`,
        concurrency: jobs.reduce((sum, job) => sum + Number(job.concurrency || 0), 0),
        durationSec,
        elapsedSec,
        total,
        success,
        fail,
        successRate: total > 0 ? success / total : 0,
        rps: Number(overview.rps || 0),
        avgMs: Number(overview.avgMs || interfaceRows.reduce((sum, row) => sum + Number(row.avgMs || 0) * Number(row.count || 0), 0) / Math.max(1, total)),
        p95Ms: interfaceRows.reduce((max, row) => Math.max(max, Number(row.p95Ms || 0)), 0),
        p99Ms: interfaceRows.reduce((max, row) => Math.max(max, Number(row.p99Ms || 0)), 0),
        uploadMbps: Number(overview.uploadMbps || 0),
        downloadMbps: Number(overview.downloadMbps || 0),
        status: phaseFromJobs(jobs)
      };
    });
  }, [directBusinessJobs]);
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
    const stageEntries = Object.entries(summaryRaw.stages || {});
    if (!stageEntries.length) {
      const derived: Record<string, any> = {};
      const metrics = Array.isArray(summaryRaw.metric_model?.action_metrics)
        ? summaryRaw.metric_model.action_metrics
        : Array.isArray(summaryRaw.action_metrics) ? summaryRaw.action_metrics : [];
      metrics.forEach((item: any) => {
        const key = realBusinessStageForAction(String(item?.action || item?.action_id || "unknown") as any);
        const row = derived[key] || { success: 0, fail: 0, rps: 0, avg_ms: 0, p95_ms: 0 };
        row.success += Number(item?.success || 0);
        row.fail += Number(item?.fail || 0);
        row.rps += Number(item?.rps || 0);
        row.avg_ms = Math.max(row.avg_ms, Number(item?.avg_ms || 0));
        row.p95_ms = Math.max(row.p95_ms, Number(item?.p95_ms || 0));
        derived[key] = row;
      });
      stageEntries.push(...Object.entries(derived));
    }
    return stageEntries.map(([key, value]: [string, any]) => {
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
    }).filter((row) => row.success > 0 || row.fail > 0 || row.rps > 0 || row.avgMs > 0 || row.p95Ms > 0);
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
            skipped: 0,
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
    const aggregateUserStates = () => {
      const keys = ["pending", "initializing", "ready", "online", "business_running", "cleanup", "done", "failed"];
      return liveSummaries.reduce((acc: Record<string, number>, item: any) => {
        const states = item?.metric_model?.user_states || item?.user_states || {};
        keys.forEach((key) => { acc[key] = Number(acc[key] || 0) + Number(states[key] || 0); });
        return acc;
      }, {});
    };
    const aggregateActionMetrics = () => {
      const byID = new Map<string, any>();
      liveSummaries.forEach((item: any) => {
        const metrics = Array.isArray(item?.metric_model?.action_metrics)
          ? item.metric_model.action_metrics
          : Array.isArray(item?.action_metrics) ? item.action_metrics : [];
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
    const liveRemainingValues = liveSummaries.map((item: any) => Number(item?.remaining_sec ?? Math.max(0, Number(item?.planned_duration_sec || 0) - Number(item?.elapsed_sec || 0))));
    const liveUserStates = aggregateUserStates();
    const liveActionMetrics = aggregateActionMetrics();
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
      user_states: liveUserStates,
      metric_model: { user_states: liveUserStates, action_metrics: liveActionMetrics },
      action_metrics: liveActionMetrics,
      step_results: liveActionMetrics,
      failure_samples: compactMixedFailureSamples(liveSummaries.flatMap((item: any) => [
        ...(Array.isArray(item?.failure_samples) ? item.failure_samples : []),
        ...(Array.isArray(item?.business?.failure_samples) ? item.business.failure_samples : [])
      ]), 100),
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
    const reportedElapsedSec = Number(sourceSummary.elapsed_sec || 0);
    const plannedSecValue = Number(sourceSummary.planned_duration_sec || sourceSummary.real_business?.planned_duration_sec || realBusinessPlannedDurationSec || 0);
    const activeMixedJobs = mixedJobs.filter((job) => !isTerminalJobStatus(job.status));
    const elapsedSecValue = Math.max(reportedElapsedSec, ...mixedJobs.map((job) => jobElapsedSeconds(job, liveClockTick)), 0);
    const sourceScenarioResults = Array.isArray(sourceSummary.scenario_results) ? sourceSummary.scenario_results : [];
    const scenarioBusinessRequests = sourceScenarioResults.reduce((acc: number, item: any) => acc + Number(item?.business?.total_requests || 0), 0);
    const scenarioBusinessRps = sourceScenarioResults.reduce((acc: number, item: any) => acc + Number(item?.business?.business_rps || item?.stages?.business?.rps || 0), 0)
      || (elapsedSecValue > 0 ? scenarioBusinessRequests / elapsedSecValue : 0);
    const scenarioBusinessFail = sourceScenarioResults.reduce((acc: number, item: any) => acc + Number(item?.business?.failed_count ?? item?.stages?.business?.fail ?? 0), 0);
    const rawUserStates = sourceSummary.metric_model?.user_states || sourceSummary.user_states || {};
    const rawUserStateTotal = ["pending", "initializing", "ready", "online", "business_running", "cleanup", "done", "failed"].reduce((acc, key) => acc + Number(rawUserStates[key] || 0), 0);
    const normalizedUserStates = rawUserStateTotal > 0 ? rawUserStates : {
      // 缺少状态快照时只展示当前可验证状态，不能把累计场景次数写入“完成”。
      pending: Math.max(0, configuredConcurrency - Math.min(configuredConcurrency, Number(sourceSummary.active_workers || 0))),
      initializing: Math.min(configuredConcurrency, Math.max(0, Number(sourceSummary.active_workers || 0) - readyClients)),
      ready: Math.min(configuredConcurrency, readyClients),
      online: Math.min(configuredConcurrency, onlineEffective),
      business_running: 0,
      cleanup: 0,
      done: 0,
      failed: Math.min(configuredConcurrency, Number(sourceSummary.runtime?.failed || 0))
    };
    const userStateRows = visibleRealBusinessUserStates(normalizedUserStates);
    const rawActionMetrics = Array.isArray(sourceSummary.metric_model?.action_metrics)
      ? sourceSummary.metric_model.action_metrics
      : Array.isArray(sourceSummary.action_metrics) ? sourceSummary.action_metrics : [];
    const actionMetricRows = rawActionMetrics.filter(realBusinessActionHasEvidence).map((item: any, index: number) => ({
      key: `${item?.scenario_id || item?.journey_id || "scenario"}:${item?.action_id || item?.name || `action-${index}`}`,
      scenarioId: item?.scenario_id || item?.journey_id || "",
      scenarioName: item?.scenario_name || item?.journey_name || "-",
      name: item?.name || item?.action_id || "-",
      type: item?.type || "-",
      samples: Number(item?.samples || 0),
      success: Number(item?.success || 0),
      fail: Number(item?.fail || 0),
      skipped: Number(item?.skipped || 0),
      rps: Number(item?.rps || 0),
      avgMs: Number(item?.avg_ms || item?.avgMs || 0),
      p95Ms: Number(item?.p95_ms || item?.p95Ms || 0),
      p99Ms: Number(item?.p99_ms || item?.p99Ms || 0),
      reason: item?.reason || (Array.isArray(item?.missing_vars) && item.missing_vars.length ? `缺少变量: ${item.missing_vars.join(", ")}` : "")
    }));
    const configuredSteps = realBusinessSelectedScenarios.flatMap((scenario) =>
      effectiveRealBusinessSteps(scenario).map((step, index) => ({ scenario, step, index }))
    );
    const summaryStepRows = Array.isArray(sourceSummary.step_results) ? sourceSummary.step_results : [];
    const actionReceipts = summaryStepRows.length ? summaryStepRows : rawActionMetrics;
    const stageRows = actionReceipts.filter(realBusinessActionHasEvidence).map((receipt: any, index: number) => {
      const receiptID = String(receipt?.step_id || receipt?.action_id || "");
      const receiptAction = String(receipt?.action || receipt?.action_id || "");
      const receiptScenarioID = String(receipt?.scenario_id || receipt?.journey_id || "");
      const receiptName = String(receipt?.step_name || receipt?.name || "");
      const sameScenario = ({ scenario }: { scenario: RealBusinessScenario }) => !receiptScenarioID || receiptScenarioID === String(scenario.id || "");
      const configured = configuredSteps.find(({ scenario, step }) => sameScenario({ scenario }) && receiptID && receiptID === String(step.id || ""))
        || configuredSteps.find(({ scenario, step }) => sameScenario({ scenario }) && receiptName && receiptName === String(step.name || ""))
        || configuredSteps.find(({ scenario, step }) => sameScenario({ scenario }) && receiptAction && receiptAction === String(step.action || ""));
      const metric = rawActionMetrics.find((item: any) => {
        const keys = [item?.step_id, item?.action_id, item?.action, item?.name].map((key) => String(key || ""));
        const metricScenarioID = String(item?.scenario_id || item?.journey_id || "");
        return (!receiptScenarioID || !metricScenarioID || metricScenarioID === receiptScenarioID)
          && Boolean((receiptID && keys.includes(receiptID)) || (receiptAction && keys.includes(receiptAction)) || (receiptName && keys.includes(receiptName)));
      }) || {};
      const action = receiptAction || String(configured?.step.action || metric?.action || metric?.action_id || "unknown");
      const stageKey = String(receipt?.stage || metric?.stage || realBusinessStageForAction(action as RealBusinessScenarioStep["action"]));
      return {
        key: `${receiptScenarioID || configured?.scenario.id || "scenario"}:${receiptID || `${action}-${index}`}`,
        scenarioId: receiptScenarioID || configured?.scenario.id || "",
        scenarioName: configured?.scenario.name || receipt?.scenario_name || "-",
        name: receiptName || configured?.step.name || metric?.name || REAL_BUSINESS_ACTION_LABELS[action as RealBusinessScenarioStep["action"]] || action,
        stage: stageKey,
        phase: receipt?.phase || metric?.phase || configured?.step.phase || "-",
        runMode: receipt?.run_mode || metric?.run_mode || configured?.step.runMode || "-",
        success: Number(receipt?.success_count ?? receipt?.success ?? metric?.success ?? 0),
        fail: Number(receipt?.fail_count ?? receipt?.fail ?? metric?.fail ?? 0),
        skipped: Number(receipt?.skipped ?? metric?.skipped ?? 0),
        reason: receipt?.reason || metric?.reason || (Array.isArray(receipt?.missing_vars) && receipt.missing_vars.length ? `缺少变量: ${receipt.missing_vars.join(", ")}` : "") || (Array.isArray(metric?.missing_vars) && metric.missing_vars.length ? `缺少变量: ${metric.missing_vars.join(", ")}` : ""),
        hasMetricEvidence: true
      };
    });
    return {
      configuredConcurrency,
      activeWorkers: Number(sourceSummary.active_workers ?? sourceSummary.runtime?.started ?? (activeMixedJobs.length ? configuredConcurrency : 0)),
      journeyAttempts,
      completedJourneys,
      failedJourneys,
      onlineEffective,
      readyClients,
      loginOk: Number(login.success || 0),
      policyOk: Number(policy.success || 0),
      refreshOk: Number(refresh.success || 0),
      refreshFail: Number(refresh.fail || 0),
      businessRps: Number(business.rps || sourceSummary.business?.business_rps || scenarioBusinessRps || 0),
      businessFail: Number(business.fail || sourceSummary.business?.failed_count || scenarioBusinessFail || 0),
      currentStage: String(sourceSummary.runtime?.stage_id || sourceSummary.current_stage_id || ""),
      elapsedSec: elapsedSecValue,
      plannedSec: plannedSecValue,
      remainingSec: activeMixedJobs.length && plannedSecValue > 0 ? Math.max(0, plannedSecValue - elapsedSecValue) : 0,
      onlineRate: configuredConcurrency > 0 ? onlineEffective / configuredConcurrency * 100 : 0,
      readyRate: configuredConcurrency > 0 ? readyClients / configuredConcurrency * 100 : 0,
      userStateRows,
      actionMetricRows,
      selectedScenarioNames: Array.isArray(sourceSummary.real_business_selected_scenario_names) ? sourceSummary.real_business_selected_scenario_names : [],
      stageRows,
      failure_samples: Array.isArray(sourceSummary.failure_samples) ? sourceSummary.failure_samples : [],
      jobRows: mixedJobs.map((job) => ({
        key: job.jobId || job.label,
        agent: job.label || job.agentId || "-",
        jobId: job.jobId || "-",
        status: job.status || "-",
        concurrency: Number(job.concurrency || 0),
        error: job.error || mixedJobErrorDetail(job)
      }))
    };
  }, [executionJobs, liveClockTick, realBusinessPeakConcurrency, realBusinessPlannedDurationSec, realBusinessSelectedScenarios, summaryRaw]);

  const mixedBusinessConclusion = useMemo(() => {
    if (!hasRealBusinessResult(summaryRaw)) return null;
    const stage = (key: string) => mixedStageRows.find((item) => item.key === key);
    const scenarioResults = Array.isArray(summaryRaw?.scenario_results) ? summaryRaw.scenario_results : [];
    const totalUsers = Number(summaryRaw?.total_users || scenarioResults.reduce((acc: number, item: any) => acc + Number(item?.total_users || 0), 0));
    const completedUsers = Number(summaryRaw?.completed_users || scenarioResults.reduce((acc: number, item: any) => acc + Number(item?.completed_users || 0), 0));
    const failedUsers = Number(summaryRaw?.failed_users || scenarioResults.reduce((acc: number, item: any) => acc + Number(item?.failed_users || 0), 0));
    const configuredConcurrency = Number(summaryRaw?.configured_concurrency || summaryRaw?.worker_count || realBusinessPeakConcurrency || 0);
    const journeyAttempts = Number(summaryRaw?.journey_attempts || summaryRaw?.cumulative_journeys || totalUsers || 0);
    const business = stage("business");
    const online = stage("tunnel_ready");
    const scenarioBusiness = scenarioResults.reduce((acc: any, item: any) => {
      const detail = item?.business || {};
      const stageDetail = item?.stages?.business || {};
      const requests = Number(detail.total_requests || Number(stageDetail.success || 0) + Number(stageDetail.fail || 0));
      const success = Number(detail.successful_count ?? stageDetail.success ?? 0);
      const fail = Number(detail.failed_count ?? stageDetail.fail ?? 0);
      const avgMs = Number(detail.latency_success?.avg_ms ?? detail.avg_ms ?? stageDetail.avg_ms ?? 0);
      acc.requests += requests;
      acc.success += success;
      acc.fail += fail;
      acc.rps += Number(detail.business_rps || stageDetail.rps || 0);
      acc.avgWeighted += avgMs * requests;
      acc.p95Ms = Math.max(acc.p95Ms, normalizeBusinessP95ForDisplay(Number(detail.latency_success?.p95_ms ?? detail.p95_ms ?? stageDetail.p95_ms ?? 0)));
      return acc;
    }, { requests: 0, success: 0, fail: 0, rps: 0, avgWeighted: 0, p95Ms: 0 });
    const resultElapsedSec = Number(summaryRaw?.elapsed_sec || 0);
    const businessRequests = Number(businessSummaryRaw?.total_requests || scenarioBusiness.requests || 0);
    const businessSuccessRate = businessOverviewData.total > 0
      ? businessOverviewData.successRate
      : scenarioBusiness.requests > 0 ? scenarioBusiness.success / scenarioBusiness.requests : 0;
    const businessRps = Number(business?.rps || businessOverviewData.rps || scenarioBusiness.rps || (resultElapsedSec > 0 ? businessRequests / resultElapsedSec : 0));
    const businessAvgMs = Number(business?.avgMs || businessOverviewData.avgMs || (scenarioBusiness.requests > 0 ? scenarioBusiness.avgWeighted / scenarioBusiness.requests : 0));
    const businessP95 = normalizeBusinessP95ForDisplay(Number(business?.p95Ms || 0)) || businessInterfaceRows.reduce((acc, item) => Math.max(acc, normalizeBusinessP95ForDisplay(Number(item.p95Ms || 0))), 0) || scenarioBusiness.p95Ms;
    return {
      totalUsers,
      completedUsers,
      failedUsers,
      configuredConcurrency,
      journeyAttempts,
      onlineUsers: Number(summaryRaw?.online_effective_peak || summaryRaw?.peak_online_users || summaryRaw?.peak_ready_clients || online?.success || 0),
      readyClients: Number(summaryRaw?.peak_ready_clients || online?.success || 0),
      elapsedSec: resultElapsedSec,
      plannedSec: Number(summaryRaw?.planned_duration_sec || summaryRaw?.real_business?.planned_duration_sec || realBusinessPlannedDurationSec || 0),
      pass: runAssessment?.state === "meets_target",
      assessmentState: runAssessment?.state || "inconclusive",
      businessRequests,
      businessSuccessRate,
      businessRps,
      avgMs: businessAvgMs,
      businessP95,
      businessFail: business?.fail || Number(businessSummaryRaw?.failed_count || scenarioBusiness.fail || 0)
    };
  }, [businessInterfaceRows, businessOverviewData, businessSummaryRaw, mixedStageRows, realBusinessPlannedDurationSec, runAssessment, summaryRaw]);

  const mixedBusinessSuggestions = useMemo(() => {
    if (!mixedBusinessConclusion) return ["暂无真实业务场景结果。运行真实业务场景压测后，这里会显示业务结论。"];
    const out: string[] = [];
    if (runAssessment?.state === "meets_target" && mixedBusinessConclusion.failedUsers <= 0) out.push(runAssessment.title || "当前真实业务场景达到验收标准，可以作为本轮容量结果的候选基线。");
    if (runAssessment?.state === "fails_target") out.push(runAssessment.title || "当前真实业务场景未达到验收标准，暂不建议作为容量基线。");
    if (!runAssessment || runAssessment.state === "inconclusive") out.push(runAssessment?.title || "当前证据不足，暂时无法判断是否达到验收标准。");
    if (mixedPrimaryBottleneck) out.push(`主瓶颈候选：${mixedPrimaryBottleneck.domain}，失败 ${mixedPrimaryBottleneck.fail}，错误率 ${fixedNumber(mixedPrimaryBottleneck.errorRate)}%，${mixedPrimaryBottleneck.advice}`);
    if (mixedBusinessConclusion.failedUsers > 0) out.push(`存在 ${mixedBusinessConclusion.failedUsers} 个用户场景失败，优先查看失败阶段 Top 和失败样本。`);
    if (mixedBusinessConclusion.onlineUsers < mixedBusinessConclusion.configuredConcurrency) out.push("在线有效峰值低于计划并发，优先检查认证、策略下发、隧道创建、refresh 和 Agent namespace 能力。");
    for (const recommendation of Array.isArray(runAssessment?.recommendations) ? runAssessment.recommendations : []) {
      if (mixedBusinessConclusion.failedUsers <= 0 && recommendation && !out.includes(String(recommendation))) out.push(String(recommendation));
    }
    if (!mixedBusinessConclusion.businessP95 && mixedBusinessConclusion.businessFail > 0) out.push("业务请求存在失败或超时，P95 已隐藏超时哨兵值，请优先查看失败集中位置和业务错误样本。");
    if (!out.length) out.push("结果已生成，建议结合历史任务对比确认是否达到目标容量。");
    return out;
  }, [mixedBusinessConclusion, mixedPrimaryBottleneck, runAssessment]);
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
        { key: "business", name: "业务访问能力", value: `${fixedNumber(Number(realBusinessCapacityModel.business_rps || 0))} TPS / 平均 ${fixedNumber(Number(realBusinessCapacityModel.business_avg_ms || 0))} ms / P95 ${latencyText(realBusinessCapacityModel.business_p95_ms)} ms`, status: businessSuccessRate >= 97 ? "ready" : "warn", detail: `业务成功率 ${fixedNumber(businessSuccessRate)}%；数据来源 ${realBusinessCapacityModel.source || "metric_model"}。` }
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
      ? `最高通过阶段：${capacityStage.name}；Ready率 ${fixedNumber(capacityStage.readyRate)}%，完成率 ${fixedNumber(capacityStage.completionRate)}%，业务成功率 ${fixedNumber(capacityStage.businessSuccessRate)}%，P95 ${latencyText(capacityStage.businessP95)}ms。`
      : firstFailedStage
        ? `未形成通过容量；首个未通过阶段：${firstFailedStage.name}，原因：${firstFailedStage.reasons.join("；") || "未满足容量阈值"}。`
        : "本轮存在失败、Ready不足或阈值未通过，不能给出稳定容量值。";
    return [
      { key: "capacity", name: "容量用户数", value: capacityStage ? `${capacityStage.concurrency} 用户` : "未形成通过容量", status: capacityStage ? "ready" : "warn", detail: capacityDetail },
      { key: "peak", name: "峰值并发", value: `${Number(peakStage?.concurrency || realBusinessPeakConcurrency || 0)} 用户`, status: "ready", detail: "压测模型配置的峰值并发，不等同于容量结论；容量只取满足稳定通过规则的最高阶段。" },
      { key: "online", name: "在线有效峰值", value: `${mixedBusinessConclusion.onlineUsers} 用户`, status: readyRate >= minReadyRate ? "ready" : "warn", detail: `相对计划并发 ${mixedBusinessConclusion.configuredConcurrency} 的在线有效率 ${fixedNumber(readyRate)}%；口径为登录/策略成功且隧道 Ready，启用 refresh 时要求刷新成功。` },
      { key: "complete", name: "场景完成率", value: `${fixedNumber(completionRate)}%`, status: completionRate >= minCompletionRate ? "ready" : "warn", detail: `累计场景完成 ${mixedBusinessConclusion.completedUsers}/${mixedBusinessConclusion.journeyAttempts}，失败 ${mixedBusinessConclusion.failedUsers}。` },
      { key: "business", name: "业务访问能力", value: `${fixedNumber(mixedBusinessConclusion.businessRps)} TPS / 平均 ${fixedNumber(mixedBusinessConclusion.avgMs)} ms / P95 ${latencyText(mixedBusinessConclusion.businessP95)} ms`, status: mixedBusinessConclusion.businessSuccessRate * 100 >= minBusinessSuccessRate && (!mixedBusinessConclusion.businessP95 || mixedBusinessConclusion.businessP95 <= maxBusinessP95) ? "ready" : "warn", detail: `成功率 ${fixedNumber(mixedBusinessConclusion.businessSuccessRate * 100)}%，业务请求 ${mixedBusinessConclusion.businessRequests}，平均 ${fixedNumber(mixedBusinessConclusion.avgMs)} ms。容量判定阈值：成功率 >= ${minBusinessSuccessRate}%，P95 <= ${maxBusinessP95}ms。` }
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
        const plannedConcurrency = Number(job.concurrency || summary.configured_concurrency || 0);
        const total = Math.max(
          Number(summary.total_users || 0),
          Number(summary.journey_attempts || 0),
          Number(summary.completed_users || 0) + Number(summary.failed_users || 0),
          plannedConcurrency
        );
        const failed = Number(summary.failed_users || 0);
        const ready = Number(summary.peak_ready_clients || tunnel.success || 0);
        return {
          key: job.agentId || job.label || job.jobId,
          agent: formatJobAgentName(job),
          status: job.status,
          plannedConcurrency,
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
    const assessmentState = runAssessment?.state || "inconclusive";
    // The generic Manager assessment does not receive journey completion/failure counts.
    // Gate the user-facing capacity conclusion on the real-business capacity evidence too.
    const accepted = assessmentState === "meets_target"
      && capacityRow?.status === "ready"
      && mixedBusinessConclusion.failedUsers <= 0;
    const hasConcreteFailure = !accepted && (
      mixedBusinessConclusion.failedUsers > 0
      || capacityRow?.status === "warn"
      || onlineRow?.status === "warn"
      || businessRow?.status === "warn"
    );
    const nextActions: string[] = [];
    if (accepted) {
      nextActions.push("使用阶梯加压或提高 20%-30% 并发复跑，确认容量拐点和安全余量。");
      nextActions.push("至少保留本轮 HTML/JSON 报告和服务端监控截图，作为容量基线证据。");
    } else {
      if (mixedPrimaryBottleneck?.key === "control") nextActions.push("先降低并发或拆分登录/策略接口复跑，定位控制层超时、服务端异常和变量提取问题。");
      if (mixedPrimaryBottleneck?.key === "client") nextActions.push("先验证 Agent namespace、WireGuard handshake、allowedIps、MTU 和网关 peer，再复跑业务访问。");
      if (mixedPrimaryBottleneck?.key === "business") nextActions.push("先查看业务失败样本和授权应用链路，确认业务 URL、路由、网关到应用服务是否稳定。");
      if (mixedPrimaryBottleneck?.key === "session") nextActions.push("先检查 refreshToken、应用列表和登出动作的 token 生命周期，再复跑长稳态场景。");
      if (!nextActions.length) nextActions.push("建议切换为阶梯加压，从低并发开始复跑，观察 Ready、业务TPS和P95的拐点。");
      nextActions.push("复跑前请确认失败样本中请求/响应原文，避免把接口参数错误误判为容量瓶颈。");
    }
    return {
      status: accepted ? "accepted" : assessmentState === "fails_target" || hasConcreteFailure ? "failed" : "inconclusive",
      title: accepted ? (runAssessment?.title || "本轮可作为容量候选结论") : hasConcreteFailure ? "不满足目标" : (runAssessment?.title || "本轮暂不建议作为容量结论"),
      confidence: runAssessment?.confidence || "low",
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
      failedReasons: Array.isArray(runAssessment?.limitations) && runAssessment.limitations.length
        ? [...runAssessment.limitations, ...failedReasons]
        : failedReasons.length ? failedReasons : ["未发现阻断容量结论的失败项"],
      nextActions: accepted && Array.isArray(runAssessment?.recommendations) && runAssessment.recommendations.length
        ? runAssessment.recommendations
        : nextActions
    };
  }, [mixedBusinessConclusion, mixedPrimaryBottleneck, realBusinessCapacityConclusionRows, runAssessment]);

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
    const peakConcurrency = Number(mixedBusinessConclusion?.configuredConcurrency || 0) || Math.max(realBusinessPeakConcurrency, maxStageConcurrency);
    const tunnelReadySuccess = Number(tunnelStage?.success ?? mixedBusinessConclusion?.readyClients ?? 0);
    const tunnelReadyTotal = Number(tunnelStage?.success || 0) + Number(tunnelStage?.fail || 0) || tunnelReadySuccess;
    const cap = businessOverviewData.capacity || {};
    const maxBusinessP99 = businessInterfaceRows.reduce((acc: number, item: any) => Math.max(acc, normalizeBusinessP95ForDisplay(Number(item.p99Ms || 0))), 0);
    const encryptedTraffic = Number(businessOverviewData.wgTxMbps || 0) > 0 || Number(businessOverviewData.wgRxMbps || 0) > 0
      ? `TX ${fixedNumber(businessOverviewData.wgTxMbps)} / RX ${fixedNumber(businessOverviewData.wgRxMbps)}`
      : "-";
    const capacityValue = realBusinessCapacityConclusionRows.find((row) => row.key === "capacity")?.value || (mixedBusinessConclusion ? "未形成稳定容量" : "-");
    const hasBusinessAccess = enabledRealBusinessScenarios.some((scenario) => effectiveRealBusinessSteps(scenario).some((step) => step.action === "business_access"));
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
        limitation: "连接复用策略会显著影响该指标，不能直接等同于请求 TPS。"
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
        value: `${valueText(tunnelReadySuccess, -1)} / ${valueText(tunnelReadyTotal, -1)}`,
        unit: "客户端",
        sourceType: "采集值",
        source: "tunnel_ready 阶段结果",
        interpretation: "创建客户端并完成 WireGuard handshake 的数量，是业务访问前置条件。",
        limitation: "Ready 不代表业务应用一定可达，仍需 allowedIps、路由和授权共同满足。"
      },
      {
        key: "business-rps",
        layer: "业务访问",
        metric: "业务 TPS",
        value: valueText(mixedBusinessConclusion?.businessRps),
        unit: "req/s",
        sourceType: "计算值",
        source: "业务请求总量 / 业务执行耗时",
        interpretation: "授权应用访问请求吞吐，用于观察业务层承压效果是否持续。",
        limitation: "多场景混跑时是整体 TPS，单接口 TPS 需查看业务层明细。"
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

  const controlVariableFlowRowsFor = (scenario: ScenarioModel | undefined) => {
    if (!scenario) return [];
    const steps = effectiveControlScenarioSteps(scenario);
    const analysisScenario = { ...scenario, steps };
    const csvKeys = new Set(csvVariableNames.map((item) => item.toLowerCase()));
    return steps.map((step, index) => {
      const tpl = model.templates.find((item) => item.id === step.templateId);
      const refs = extractTemplateRefs([
        tpl?.path || "",
        JSON.stringify(tpl?.headers || {}),
        tpl?.bodyTemplate || ""
      ].join("\n"));
      const produces = (tpl?.extractors || []).map((item) => item.key).filter(Boolean);
      const analysis = analyzeStepConfig(analysisScenario, model.templates, step, index, csvVariableNames);
      return {
        key: `${scenario.id}-${step.alias}-${index}`,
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
  };
  const variableFlowRows = useMemo(() => controlVariableFlowRowsFor(activeScenario), [activeScenario, model.templates, csvVariableNames]);
  const selectedControlVariableFlowScenario = model.scenarios.find((scenario) => scenario.id === controlVariableFlowScenarioId) || model.scenarios[0];
  const controlLibraryVariableFlowRows = useMemo(
    () => controlVariableFlowRowsFor(selectedControlVariableFlowScenario),
    [selectedControlVariableFlowScenario, model.templates, csvVariableNames]
  );
  const selectedBusinessVariableFlowScenario = model.business.scenarios.find((scenario) => scenario.id === businessVariableFlowScenarioId) || model.business.scenarios[0];
  const businessVariableFlowRows = useMemo(() => {
    if (!selectedBusinessVariableFlowScenario) return [];
    const ifaceMap = new Map(model.business.interfaces.map((item) => [item.id, item]));
    return effectiveBusinessScenarioSteps(selectedBusinessVariableFlowScenario).map((step, index) => {
      const iface = ifaceMap.get(step.interface_id);
      const renderSource = [
        iface?.url || "",
        iface?.body || "",
        JSON.stringify(iface?.headers || {}),
        JSON.stringify(iface?.cookies || {})
      ].join("\n");
      return {
        key: `${selectedBusinessVariableFlowScenario.id}-${step.interface_id}-${index}`,
        scenario: selectedBusinessVariableFlowScenario.name || selectedBusinessVariableFlowScenario.id,
        order: index + 1,
        interfaceName: iface ? `${iface.name} (${iface.id})` : step.interface_id,
        consumes: extractTemplateRefs(renderSource).filter((name) => !BUILTIN_VARIABLES.has(name)),
        produces: (iface?.extractors || []).map((item) => item.name).filter(Boolean)
      };
    });
  }, [model.business.interfaces, selectedBusinessVariableFlowScenario]);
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
    return mergeControlFailureSamples(summaryRaw?.failure_samples);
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
    { title: "样本数", align: "right" as const, dataIndex: "samples", width: 100 },
    { title: "成功", align: "right" as const, dataIndex: "success", width: 100 },
    { title: "失败", align: "right" as const, dataIndex: "fail", width: 100 },
    { title: "TPS", align: "right" as const, dataIndex: "tps", width: 120 },
    { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 120 },
    { title: "P95(ms)", align: "right" as const, dataIndex: "p95", width: 140, render: (value: number, row: ResultRow) => latencyPercentileText(row, value) },
    { title: "P99(ms)", align: "right" as const, dataIndex: "p99", width: 140, render: (value: number, row: ResultRow) => latencyPercentileText(row, value) },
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
    { title: "样本数", align: "right" as const, dataIndex: "samples", width: 100 },
    { title: "成功", align: "right" as const, dataIndex: "success", width: 100 },
    { title: "失败", align: "right" as const, dataIndex: "fail", width: 100, render: (value: number) => <Text type={value > 0 ? "danger" : undefined}>{value}</Text> },
    { title: "异常率(%)", align: "right" as const, dataIndex: "errorRate", width: 110 },
    { title: "TPS", align: "right" as const, dataIndex: "tps", width: 120 },
    { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 120 },
    { title: "P95(ms)", align: "right" as const, dataIndex: "p95", width: 140, render: (value: number, row: LayeredResultRow) => latencyPercentileText(row, value) },
    { title: "P99(ms)", align: "right" as const, dataIndex: "p99", width: 140, render: (value: number, row: LayeredResultRow) => latencyPercentileText(row, value) },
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
    wireguard: "resultWireguard",
    tunnel: "resultTunnel"
  };
  const resultSubViewByNavKey: Partial<Record<NavKey, ResultSubView>> = {
    resultScenario: "scenario",
    resultControl: "control",
    resultBusiness: "business",
    resultWireguard: "wireguard",
    resultTunnel: "tunnel"
  };
  const selectedNavKey: NavKey =
    view === "acceptance" ? (
      acceptanceSubMetric === "online_users" ? "acceptanceOnlineUsers" :
      acceptanceSubMetric === "concurrent_connections" ? "acceptanceConcurrentConnections" :
      acceptanceSubMetric === "new_connections" ? "acceptanceNewConnections" :
      "acceptanceTunnel"
    ) :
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
  const workflowStepIndex = ({ environment: 0, seed: 1, monitoring: 2, agents: 2, interfaces: 3, scenario: 3, acceptance: 4, run: runDomain === "env" ? 2 : 4, result: 5, aiAssessment: 6, aiDiagnostics: 6, history: 7, report: 8, license: 9, guide: -1 }[view] ?? 0);
  const workflowItems = ["测试环境", "铺底数据", "终端管理", "配置资产", "性能测试", "测试结果", "AI智辅", "历史对比", "专项报告", "License授权"].map((title) => ({ title }));
  const acceptanceSubMetricTitle = ({
    tunnel: "最大隧道吞吐量",
    online_users: "最大在线用户数",
    concurrent_connections: "最大并发连接",
    new_connections: "新建连接数/秒"
  } as const)[acceptanceSubMetric] || "最大隧道吞吐量";
  // 面包屑必须写出操作员当前所在的页面。原先按 workflowStepIndex 取名，
  // 资源监控会显示成「终端管理」（同属第 3 步），配置资产四个子页全部显示
  // 「配置资产」，AI智能诊断还会继承 AI智能评估——页头和下方内容对不上。
  const navTitleByKey: Partial<Record<NavKey, string>> = {
    environment: "测试环境",
    seed: "铺底数据",
    loadEnv: "终端管理",
    monitoring: "资源监控",
    assetControlInterfaces: "配置资产 › 控制层接口库",
    assetControlScenarios: "配置资产 › 控制层场景库",
    assetBusinessInterfaces: "配置资产 › 业务接口库",
    assetBusinessScenarios: "配置资产 › 业务场景库",
    runControl: "专项诊断 › 控制器专项",
    runWireguard: "专项诊断 › 客户端专项",
    runBusiness: "专项诊断 › 业务访问专项",
    runTunnel: "专项诊断 › 网络链路专项",
    runComposite: "专项诊断 › 真实业务场景",
    resultControl: "测试结果 › 控制层结果",
    resultWireguard: "测试结果 › 客户端业务结果",
    resultBusiness: "测试结果 › 业务层结果",
    resultTunnel: "测试结果 › 隧道链路结果",
    resultScenario: "测试结果 › 真实业务场景结果",
    history: "历史对比",
    report: "专项报告",
    guide: "新手使用向导"
  };
  const workflowTitle =
    view === "guide" ? "帮助 › 新手使用向导" :
    view === "acceptance" ? `目标验收 › ${acceptanceSubMetricTitle}` :
    view === "aiAssessment" ? "AI智辅 › AI智能评估" :
    view === "aiDiagnostics" ? "AI智辅 › AI智能诊断" :
    navTitleByKey[selectedNavKey] ||
    workflowItems[workflowStepIndex]?.title || "测试环境";


  return {
    removeHistoryRecord, setHistoryBaseline, clearHistoryBaseline, runRows, controlSelectedScenarioIds,
    renderStageScenarioPicker, filteredHistory, historyOverview, historyBaselineRecord, historyBaselineRow,
    historyCompareRecords, historyCompareRows, historyCompareDomain, historyCompareMetricColumns, historyCompareSuggestions,
    exportHistoryCompareCsv, exportHistoryCompareMarkdown, overallRow, resultScenarioIds, resultScenarioEnabled,
    layeredRows, controlStageRows, controlTrendPoints, trendOverview, trendDisplayRows,
    tunnelDisplayRows, tunnelChartRows, tunnelChartProtocol, tunnelTableRows, tunnelClientLogJobs,
    wireGuardClientHealthRows, reportWireGuardClientRows, wireGuardClientReadyCount, wireGuardTokenKeepaliveTotals, wireGuardCapacityStepRows,
    wireGuardCapacityLadderRows, wireGuardCapacityLadderOverview, wireGuardClientAgentCounts, reportCoverageRows, reportPlanSuggestions,
    reportReadyCount, reportOverview, reportDomainOptions, selectedReportDomainOption, tunnelObservationRows,
    tunnelOverview, tunnelTiming, tunnelSampleTotals, executionReadinessRows, realBusinessReadinessRows,
    jumpToReadinessTarget, renderReadinessAction, confirmStartWithReadiness, businessOverviewData, businessResultSourceDomain,
    businessResultMatchesSubView, activeResultDomain, controlResultMatchesSubView, tunnelResultMatchesSubView, normalizedBusinessNodes,
    directBusinessJobs, directBusinessRunning, directBusinessPhase, businessTiming, realBusinessTiming,
    businessCurrentPhase, businessLiveObservation, wireGuardBusinessJobs, wireGuardAuditReportRows, wireGuardAuditIssueRows, clientAuditFilter,
    setClientAuditFilter, filteredWireGuardAuditRows, wireGuardAuditStats, wireGuardBusinessActive, wireGuardBusinessPhase,
    wireGuardBusinessOverviewData, wireGuardBusinessLiveObservation, wireGuardBusinessTimingText, businessAgentSummaryRows, wireGuardBusinessResultRows,
    wireGuardBusinessClientTotals, businessScenarioRows, businessInterfaceRows, businessFailureDetails, businessPhaseRows,
    businessErrorRankingRows, businessResultSuggestions, businessTrendDisplayRows, mixedStageRows, mixedLoadStageRows,
    mixedThresholdRows, mixedFailureTopRows, realBusinessReadyDiagnostics, realBusinessScenarioMetricRows, mixedFailureEvidenceRows,
    mixedFailureAttributionRows, mixedPrimaryBottleneck, realBusinessScenarioResultRows, realBusinessJourneyDebugRows, realBusinessLiveObservation,
    mixedBusinessConclusion, mixedBusinessSuggestions, realBusinessCapacityModel, realBusinessCapacityConclusionRows, formatJobAgentName,
    realBusinessAgentResultRows, realBusinessAcceptanceConclusion, realBusinessMetricRows, controlVariableFlowRowsFor, variableFlowRows,
    selectedControlVariableFlowScenario, controlLibraryVariableFlowRows, selectedBusinessVariableFlowScenario, businessVariableFlowRows, failureDetails,
    controlErrorRanking, controlFailureSamples, controlFailureTotal, controlResultSuggestions, resultColumns,
    layeredResultColumns, resizableLayeredResultColumns, resultNavKeyBySubView, resultSubViewByNavKey, selectedNavKey,
    workflowStepIndex, workflowItems, workflowTitle, acceptanceSubMetric, setAcceptanceSubMetric,
  };
}

export type AppShellJmxV5ResultControllerValue = ReturnType<typeof useAppShellJmxV5ResultController>;
