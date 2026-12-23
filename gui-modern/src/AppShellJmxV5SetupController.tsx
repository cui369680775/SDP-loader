import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import type { CsvDispatch } from "./csvDispatch";
import { pickWireGuardContextAgent, sliceContextCsvContent } from "./wireGuardContextTarget";
import { categrafCollectorAgentIds, resolvePressureTestAgents } from "./pressureTestAgents";
import { resolveWireGuardContextCsvInput } from "./appShellDataHelpers";
import { parseDebugLogs, stringifyPretty } from "./debugLogParser";
import { explainBusinessError } from "./businessErrorHints";
import { judgeBusinessDebugOutcome } from "./businessDebugOutcome";
import { downloadText } from "./download";
import { connectSSHManagedAgent, deleteAgentById, deleteManagerHistory, deployOfficialCategraf, disconnectSSHManagedAgent, ensureLocalAgent, explainAgentProxyError, fetchBundleInfo, fetchOfficialCategrafStatus, listAgents, listManagerHistory, proxyAgentRequest, refreshAgents, registerAgent, renameAgent, resetReverseAgentCredential, stopOfficialCategraf, stopOfficialCategrafByRun, testSSHManagedAgent, uninstallAgent, updateAgent, updateAgentAuthToken, updateAgentPolicy, upsertManagerHistory, type Agent, type CategrafDeployment } from "./managerClient";
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport, type BusinessReportData, type ControlTrendReportPoint, type ReportDomain, type ReportMeta, type ReportMetricMappingRow, type ReportScope, type WireGuardClientAuditReportRow, type WireGuardClientsReportData } from "./reportExport";
import { constrainMonitoringSnapshot, mergeMonitoringSnapshot } from "./monitoringClient";
import { buildScenarioInterfaceResultTree, type LayeredResultRow } from "./resultGrouper";
import { mergeSummaries, parseSummaryObject, type SummaryFile } from "./resultParser";
import { buildResultNodes } from "./resultTree";
import { appendTrendPoint, buildTrendPoint, deleteRunHistory, historySampleCount, listRunHistory, saveRunHistory, updateRunHistory, type RunHistoryRecord, type TrendPoint } from "./runHistory";
import { clampPercent, guardWireGuardLoadCompletion, isTerminalJobStatus, isTransientAgentPollingError, normalizeFinishedAt, normalizePrecheckConcurrency, phaseFromJobs, phaseFromJobsDuringPoll, realBusinessDeadlineBudget, splitConcurrency, splitConcurrencyExactly, summarizeJobTiming, trimPolledLogs, type BusinessExecutionJob, type ExecutionJob, type RunPhase, type TunnelExecutionJob, type WireGuardClientsExecutionJob } from "./runJob";
import { buildBusinessInterfaceDebugScenarioContent, buildCompositeScenarioContent, buildDebugScenarioContent, buildScenarioContent, CONTROL_DEBUG_FALLBACK_CSV, effectiveBusinessScenarioSteps, effectiveControlScenarioSteps, extractTemplateRefs, type ControlLoadPhase, type DebugVariableSelection } from "./scenarioBuilder";
import { analyzeStepConfig, BUILTIN_VARIABLES, collectUpstreamVariables, inferBindingsForTemplate, uniqueStrings } from "./variablePlanner";
import { effectiveRealBusinessSteps, REAL_BUSINESS_INITIAL_VARS } from "./flowModel";
import { compileRealBusinessJourneySteps, defaultRealBusinessJourney, journeyModeFor, normalizeRealBusinessJourney, realBusinessJourneyFor } from "./realBusinessJourney";
import { aggregateTunnelTransfer, buildTunnelSampleRows, normalizeTunnelSummary, type TunnelSampleRecord, type TunnelSummary } from "./tunnelResult";
import { LoadPlanEditor } from "./loadPlanEditor";
import { validateBusinessConfiguration, validateBusinessInterfaceUrl } from "./businessValidation";
import { defaultUnifiedLoadPlan, effectivePlanScenarioIds, equalScenarioAssignments, normalizeUnifiedLoadPlan, planDurationSec, planPeakConcurrency, partitionPlanForAgents, resolveStaircaseCursor, stageScenarioAssignments, type ScenarioAssignment, type UnifiedLoadPlan, type UnifiedLoadStage } from "./loadModel";
import { buildProjectTemplate } from "./projectTemplate";
import { parseControlTimelineCsv, mergeControlTrendSeries } from "./timelineParser";
import { appendBusinessTrendPoint, buildBusinessTrendPoint, businessAgentRows, businessFailureRows, businessGroupRows, businessOverview, mergeBusinessSummaries, type BusinessTrendPoint } from "./businessResult";
import { constrainWorkloadAcceptance, migrateLegacyWorkloadPlan, shardWorkloadPlan, type WorkloadPlan } from "./workloadPlan";
import { WorkloadSceneEditor } from "./WorkloadSceneEditor";
import { DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC, wireGuardObserveIntervals } from "./clientRuntime";
import { controlRunAdvancedPayload } from "./runAdvancedConfig";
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
import { agentUpdateConfirmed, resolveTrackedAgent } from "./appShellDataHelpers";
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

type AppShellJmxV5SetupControllerDependencies = Pick<
  AppShellJmxV5BaseControllerValue,
  | "setModel"
  | "model"
  | "setView"
  | "newScenarioName"
  | "setNewScenarioName"
  | "newStepTemplateId"
  | "runOrder"
  | "setRunOrder"
  | "setRunEnabled"
  | "runEnabled"
  | "summaryRaw"
  | "setPreview"
  | "preview"
  | "setPreviewFileName"
  | "previewFileName"
  | "running"
  | "csvContent"
  | "setCsvContent"
  | "csvName"
  | "setCsvName"
  | "setCsvSource"
  | "csvPathPreview"
  | "elapsedSec"
  | "setElapsedSec"
  | "liveClockTick"
  | "setLiveClockTick"
  | "setEditingTemplate"
  | "editingTemplate"
  | "setTemplateModalOpen"
  | "setAgentPolicyTarget"
  | "agentPolicyTarget"
  | "setAgentPolicyRoles"
  | "agentPolicyRoles"
  | "setAgentPolicyLabels"
  | "agentPolicyLabels"
  | "setAgentPolicySaving"
  | "setDebugResult"
  | "setStepConfigOpen"
  | "setEditingStepIndex"
  | "editingStepIndex"
  | "setEditingStepDraft"
  | "editingStepDraft"
  | "setBindingSource"
  | "bindingSource"
  | "setBindingTarget"
  | "bindingTarget"
  | "agents"
  | "setAgents"
  | "wireGuardAgentSelectionInitializedRef"
  | "executionJobs"
  | "monitoringServiceNodes"
  | "selectedMonitoringNodeIds"
  | "monitoringServiceOptions"
  | "tunnelRunning"
  | "businessJobs"
  | "businessRunning"
  | "setBusinessLog"
  | "wireGuardClientsJobs"
  | "wireGuardClientsRunning"
  | "wireGuardObserveJobs"
  | "tunnelJobs"
  | "compositeRunning"
  | "setEditingBusinessInterface"
  | "editingBusinessInterface"
  | "setBusinessInterfaceModalOpen"
  | "businessDebugTarget"
  | "businessDebugContextIds"
  | "setBusinessDebugResult"
  | "businessDebugLoading"
  | "setBusinessDebugLoading"
  | "businessContextGenerating"
  | "setBusinessContextGenerating"
  | "wireGuardContextTarget"
  | "wireGuardContextGenerating"
  | "setWireGuardContextGenerating"
  | "agentBaseUrl"
  | "setAgentBaseUrl"
  | "agentName"
  | "setAgentName"
  | "agentToken"
  | "setAgentToken"
  | "sshManagedEnabled"
  | "setSshManagedEnabled"
  | "setSshAgentForms"
  | "sshAgentForms"
  | "setSshAgentLoading"
  | "sshAgentLoading"
  | "setRuntimeCheckLoading"
  | "csvInputRef"
  | "seedPollTimerRef"
  | "pollTimerRef"
  | "tunnelPollTimerRef"
  | "businessPollTimerRef"
  | "wireGuardClientsPollTimerRef"
  | "wireGuardObservePollTimerRef"
  | "finalPullTimersRef"
  | "executionJobsRef"
  | "compositeRunningRef"
  | "managerBase"
  | "activeEnvironment"
  | "clearUploadedCsvCache"
  | "getEffectiveCsvInput"
  | "csvPathForAgentTarget"
  | "ensureManagedLocalAgent"
  | "fetchAgents"
  | "proxyAgent"
  | "probeAgentOnline"
>;
type AppShellJmxV5SetupFutureDependencies = {
  sleep: (ms: number) => Promise<unknown>;
  fetchControlContextContent: (...args: any[]) => Promise<any>;
};
export function useAppShellJmxV5SetupController(dependencies: AppShellJmxV5SetupControllerDependencies, setupFutureDependencies: { current: AppShellJmxV5SetupFutureDependencies }) {
  const {
    setModel, model, setView, newScenarioName, setNewScenarioName,
    newStepTemplateId, runOrder, setRunOrder, setRunEnabled, runEnabled,
    summaryRaw, setPreview, preview, setPreviewFileName, previewFileName,
    running, csvContent, setCsvContent, csvName, setCsvName,
    setCsvSource, csvPathPreview, elapsedSec, setElapsedSec, liveClockTick, setLiveClockTick,
    setEditingTemplate, editingTemplate, setTemplateModalOpen, setAgentPolicyTarget, agentPolicyTarget,
    setAgentPolicyRoles, agentPolicyRoles, setAgentPolicyLabels, agentPolicyLabels, setAgentPolicySaving,
    setDebugResult, setStepConfigOpen, setEditingStepIndex, editingStepIndex, setEditingStepDraft,
    editingStepDraft, setBindingSource, bindingSource, setBindingTarget, bindingTarget,
    agents, setAgents, wireGuardAgentSelectionInitializedRef, executionJobs, monitoringServiceNodes,
    selectedMonitoringNodeIds, monitoringServiceOptions, tunnelRunning, tunnelJobs, businessJobs, businessRunning,
    setBusinessLog, wireGuardClientsJobs, wireGuardClientsRunning, wireGuardObserveJobs, compositeRunning,
    setEditingBusinessInterface, editingBusinessInterface, setBusinessInterfaceModalOpen, businessDebugTarget, businessDebugContextIds,
    setBusinessDebugResult, businessDebugLoading, setBusinessDebugLoading, businessContextGenerating, setBusinessContextGenerating,
    wireGuardContextTarget, wireGuardContextGenerating, setWireGuardContextGenerating, agentBaseUrl, setAgentBaseUrl,
    agentName, setAgentName, agentToken, setAgentToken, sshManagedEnabled,
    setSshManagedEnabled, setSshAgentForms, sshAgentForms, setSshAgentLoading, sshAgentLoading,
    setRuntimeCheckLoading, csvInputRef, seedPollTimerRef, pollTimerRef, tunnelPollTimerRef,
    businessPollTimerRef, wireGuardClientsPollTimerRef, wireGuardObservePollTimerRef, finalPullTimersRef, executionJobsRef,
    compositeRunningRef, managerBase, activeEnvironment, clearUploadedCsvCache, getEffectiveCsvInput,
    csvPathForAgentTarget, ensureManagedLocalAgent, fetchAgents, proxyAgent, probeAgentOnline,
  } = dependencies;

  const patchModel = (next: AppModel) => {
    setModel(next);
    saveModel(next);
  };
  const controlLoadPlan = useMemo(() => normalizeUnifiedLoadPlan(model.run.loadPlan || model.run, defaultUnifiedLoadPlan(model.run.concurrency, model.run.durationSec)), [model.run]);
  const businessLoadPlan = useMemo(() => normalizeUnifiedLoadPlan(model.business.loadPlan || model.business, defaultUnifiedLoadPlan(model.business.concurrency, model.business.durationSec)), [model.business]);
  const realBusinessUnifiedLoadPlan = useMemo(() => model.realBusiness.unifiedLoadPlan || normalizeUnifiedLoadPlan({ ...model.realBusiness, loadProfile: model.realBusiness.loadMode, concurrency: model.realBusiness.totalConcurrency, durationSec: model.realBusiness.steadySec, rampUpSec: model.realBusiness.rampUpSec }, defaultUnifiedLoadPlan(model.realBusiness.totalConcurrency, model.realBusiness.steadySec)), [model.realBusiness]);
  // 已创建客户端池优先作为池内业务的参与上限，创建前使用计划客户端数。
  const configuredClientCount = Math.max(1, Number(model.wireguardClientSim.clientCount || 1));
  const generatedClientPoolCount = wireGuardClientsJobs.reduce((total, job) => total + Math.max(0, Number(job.summary?.created_clients ?? job.plannedClients ?? 0)), 0);
  const clientPoolExecutionLimit = Math.max(1, Math.min(configuredClientCount, generatedClientPoolCount || configuredClientCount));
  const clientExecutionCount = Math.max(1, Math.min(Number(model.wireguardClientSim.executionClientCount || clientPoolExecutionLimit), clientPoolExecutionLimit));
  const clientBusinessIntervalSec = Math.max(1, Number(model.wireguardClientSim.businessIntervalSec || 20));
	const clientBusinessValidationRounds = Math.min(100, Math.max(1, Number(model.wireguardClientSim.businessValidationRounds || 1)));
	const clientTokenRefreshSec = Math.max(1, Number(model.wireguardClientSim.tokenRefreshSec) || DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC);
	const clientBusinessParallelism = Math.min(CLIENT_BUSINESS_PARALLELISM_MAX, Math.max(1, Number(model.wireguardClientSim.businessClientParallelism || CLIENT_BUSINESS_PARALLELISM_DEFAULT)));
	// Client-pool execution may keep client-specific options, but its interfaces
	// and scenarios must always come from the current reusable business assets.
	const wireGuardClientBusiness = {
		...model.business,
		...(model.wireguardClientSim.clientBusiness || {}),
		interfaces: model.business.interfaces,
		scenarios: model.business.scenarios
	};
	const patchWireGuardClientBusiness = (patch: Partial<typeof wireGuardClientBusiness>) => {
		patchModel({
			...model,
			wireguardClientSim: { ...model.wireguardClientSim, clientBusiness: { ...wireGuardClientBusiness, ...patch } }
		});
	};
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
  const configuredCategrafAgentIds = categrafCollectorAgentIds(
    model.monitoring.nodes,
    model.monitoring.source,
    monitoringNodeSource
  );
  // A node carrying Categraf is reserved for monitoring by default. Keep it out of every
  // load-test target list unless the operator explicitly opts in: a node that both collects
  // and generates load competes with itself for CPU/NIC, so the resource curves it produces
  // describe a mixed workload and must never be compared against a pure load run.
  const allowCollectorAsLoadAgent = Boolean(model.monitoring.allowCollectorAsLoadAgent);
  const pressureTestAgents = resolvePressureTestAgents(agents, configuredCategrafAgentIds, allowCollectorAsLoadAgent);
  // The iperf3 server is an independent endpoint and may intentionally share
  // a host with the Categraf monitoring collector.
  const tunnelServerAgents = agents.filter((agent) => agent.status === "online");
  const selectedAgentIds = model.run.selectedAgentIds || [];
  const agentWeights = model.run.agentWeights || {};
  const selectedAgents = [...pressureTestAgents]
    .filter((agent) => selectedAgentIds.includes(agent.id))
    .sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
  const selectedVisibleAgentIds = selectedAgents.map((agent) => agent.id);
  const selectedWeightTotal = selectedVisibleAgentIds.reduce((acc, id) => acc + clampPercent(agentWeights[id] || 0), 0);
  const wireGuardSelectedAgentIds = model.wireguardClientSim.selectedAgentIds || [];
  const wireGuardAgentWeights = model.wireguardClientSim.agentWeights || {};
  const wireGuardSelectedAgents = [...pressureTestAgents]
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
      for (const step of effectiveControlScenarioSteps(scenario)) {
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
  const realBusinessFlowAssetOptions = useMemo(() => {
    const actionOptions = CLIENT_ACTION_OPTIONS.map((item) => ({
      value: realBusinessAssetOptionKey("client_action", item.value),
      label: item.label,
      assetKind: "client_action" as const,
      assetId: item.value,
      action: item.value === "cleanup_client" ? "cleanup_client" as const : item.value === "wait_ready" ? "wait_ready" as const : "create_client" as const
    }));
    const businessScenarioOptions = model.business.scenarios.map((item) => ({ value: realBusinessAssetOptionKey("business_scenario", item.id), label: `业务场景：${item.name}`, assetKind: "business_scenario" as const, assetId: item.id, action: "business_access" as const }));
    const businessInterfaceOptions = model.business.interfaces.map((item) => ({ value: realBusinessAssetOptionKey("business_interface", item.id), label: `业务接口：${item.name}`, assetKind: "business_interface" as const, assetId: item.id, action: "business_access" as const }));
    const controlScenarioOptions = model.scenarios.map((item) => ({ value: realBusinessAssetOptionKey("control_scenario", item.id), label: `控制场景：${item.name}`, assetKind: "control_scenario" as const, assetId: item.id, action: inferControlActionFromAsset(item.id, item.name) }));
    const controlInterfaceOptions = model.templates.map((item) => ({ value: realBusinessAssetOptionKey("control_interface", item.id), label: `控制接口：${item.name}`, assetKind: "control_interface" as const, assetId: item.id, action: inferControlActionFromAsset(item.id, item.name) }));
    return [
      { label: "已有业务场景", options: businessScenarioOptions },
      { label: "已有业务接口", options: businessInterfaceOptions },
      { label: "已有控制场景", options: controlScenarioOptions },
      { label: "已有控制接口", options: controlInterfaceOptions },
      { label: "客户端动作", options: actionOptions }
    ];
  }, [model.business.interfaces, model.business.scenarios, model.scenarios, model.templates]);
  const realBusinessFlowAssetMap = useMemo(() => new Map(realBusinessFlowAssetOptions.flatMap((group) => group.options.map((item) => [item.value, item] as const))), [realBusinessFlowAssetOptions]);
  const businessDebugContextOptions = useMemo(() => {
    if (!businessDebugTarget) return [];
    const seen = new Set<string>();
    const options: Array<{ label: string; value: string }> = [];
    model.business.scenarios.forEach((scenario) => {
      const targetIndex = scenario.steps.findIndex((step) => step.interface_id === businessDebugTarget.id);
      if (targetIndex < 0) return;
      scenario.steps.slice(0, targetIndex).filter((step) => step.enabled !== false).forEach((step) => {
        if (seen.has(step.interface_id) || step.interface_id === businessDebugTarget.id) return;
        const iface = model.business.interfaces.find((item) => item.id === step.interface_id);
        if (!iface) return;
        seen.add(step.interface_id);
        options.push({ label: `${iface.name}（来自场景：${scenario.name}）`, value: iface.id });
      });
    });
    return options;
  }, [businessDebugTarget, model.business.interfaces, model.business.scenarios]);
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
    const elapsedForJob = (job: ExecutionJob) => jobElapsedSeconds(job, liveClockTick);
    const totalElapsedSec = Math.max(...jobs.map(elapsedForJob), 0) || Number((summaryRaw as any)?.elapsed_sec || 0) || elapsedSec;
    // 阶段推进必须用终态判定 + 不回卷，否则页面会在跑完后回到阶段 1 再跑一轮，
    // 把样本数与 TPS 放大。判定逻辑见 resolveStaircaseCursor 及其单测。
    const staircaseCompleted = continuousStaircase && jobs.every((job) => isTerminalJobStatus(job.status));
    const staircaseCursor = continuousStaircase
      ? resolveStaircaseCursor(configuredStages, totalElapsedSec, staircaseCompleted)
      : null;
    const phaseElapsedSec = staircaseCursor ? staircaseCursor.elapsedSec : totalElapsedSec;
    const scheduledStage = staircaseCursor ? staircaseCursor.stage : configuredStages[0];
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
    const elapsedFromJobs = Math.max(...currentJobs.map(elapsedForJob), 0);
    const elapsedSecValue = continuousStaircase
      ? phaseElapsedSec
      : elapsedFromJobs || Number(currentSummary?.elapsed_sec || 0) || Number((summaryRaw as any)?.elapsed_sec || 0) || elapsedSec;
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
      failure_samples: Array.isArray(currentSummary?.failure_samples)
        ? currentSummary.failure_samples
        : Array.isArray(continuousSummary?.failure_samples)
          ? continuousSummary.failure_samples
          : Array.isArray((summaryRaw as any)?.failure_samples) ? (summaryRaw as any).failure_samples : [],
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
  }, [controlLoadPlan, controlLoadTotalDuration, elapsedSec, executionJobs, liveClockTick, model.run.concurrency, model.run.durationSec, summaryRaw]);

  const phaseFromAllJobs = (quicJobs: ExecutionJob[], tunnels: TunnelExecutionJob[]): RunPhase => {
    const normalize = (s: unknown) => {
      const v = String(s || "").trim().toLowerCase();
      if (v === "completed" || v === "complete" || v === "success" || v === "succeeded") return "done";
      if (v === "error" || v === "fail" || v === "failure") return "failed";
      if (v === "cancelled" || v === "canceled" || v === "kill" || v === "killed") return "stopped";
      return v;
    };
    const statuses = [...quicJobs.map((job) => normalize(job.status)), ...tunnels.map((job) => normalize(job.status))];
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
        .filter((agent) => selectedAgentIds.includes(agent.id) && (allowCollectorAsLoadAgent || !configuredCategrafAgentIds.has(agent.id)) && agent.base_url)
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
      if (!targets.length) throw new Error("远程模式已开启，请选择至少一个在线 Agent（若选中的都是资源采集端，请在资源监控页开启“允许采集端同时发压”）");
      const onlineTargets = targets.filter((target) => {
        const agent = latestAgents.find((item) => item.id === target.id);
        return agent?.status === "online";
      });
      if (!onlineTargets.length) {
        throw new Error("远程模式已开启，但所选 Agent 在 manager 刷新后均为离线。请先在终端管理中刷新状态或诊断节点。");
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
    return [{ id: "local", label: "本地执行端", baseUrl: data.base_url || "http://127.0.0.1:60442", host: "127.0.0.1", weight: 100 }];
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
    let command = "curl -fsSLk https://<manager-ip>:60443/api/bundle/install.sh | sudo env SDP_AGENT_ENROLLMENT_TOKEN='<token>' bash";
    try {
      const data = await fetchBundleInfo(managerBase);
      command = String(data?.curl_command || data?.secure_curl_command || command);
    } catch {
      // keep fallback template
    }
    await navigator.clipboard.writeText(command);
    message.success("Agent 安装/更新命令已复制（已自动带上 Manager 的 enrollment token）");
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

  useEffect(() => {
    const hasLiveTask = running || businessRunning || tunnelRunning || wireGuardClientsRunning || compositeRunning
      || executionJobs.some((job) => !isTerminalJobStatus(job.status))
      || businessJobs.some((job) => !isTerminalJobStatus(job.status))
      || wireGuardObserveJobs.some((job) => !isTerminalJobStatus(job.status))
      || (Array.isArray(tunnelJobs) && tunnelJobs.some((job) => !isTerminalJobStatus(job.status)));
    if (!hasLiveTask) return;
    const syncClock = () => setLiveClockTick(Date.now());
    syncClock();
    const timer = window.setInterval(syncClock, 1000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") syncClock();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", syncClock);
    window.addEventListener("pageshow", syncClock);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", syncClock);
      window.removeEventListener("pageshow", syncClock);
    };
  }, [businessJobs, businessRunning, compositeRunning, executionJobs, running, tunnelJobs, tunnelRunning, wireGuardClientsRunning, wireGuardObserveJobs]);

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
      if (wireGuardObservePollTimerRef.current) {
        window.clearInterval(wireGuardObservePollTimerRef.current);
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
    // 卡片改顺序后以 steps 为准，清掉会覆盖顺序的流程树。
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
      message.error(explainAgentProxyError(e));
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
    remote_agent_port: Number(form.remoteAgentPort) || 60442,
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

  useEffect(() => {
    if (wireGuardAgentSelectionInitializedRef.current || !agents.length) return;
    wireGuardAgentSelectionInitializedRef.current = true;
    if (wireGuardSelectedAgentIds.length) return;
    const defaultAgent = agents.find((agent) => agent.status === "online" && agent.namespace_mode)
      || agents.find((agent) => agent.status === "online")
      || agents[0];
    if (defaultAgent) updateWireGuardSelectedAgentIds([defaultAgent.id]);
  }, [agents, wireGuardSelectedAgentIds]);

  const renderMonitoringServicePicker = (title = "本次被测服务监控") => (
    <Card size="small" title={<SectionTitle title={title} help="选择本次压测要观察的被测服务节点。Prometheus 节点由一个协调 Agent 统一查询，可覆盖多个服务或集群；Categraf 节点由绑定在目标机器上的 Agent 启停采集进程。" />}>
      {model.monitoring.enabled ? (
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
          <Space wrap>
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              style={{ minWidth: 420 }}
              placeholder="选择本次要观察的被测服务节点"
              value={selectedMonitoringNodeIds}
              options={monitoringServiceOptions}
              onChange={(selectedNodeIds) => patchModel({ ...model, monitoring: { ...model.monitoring, selectedNodeIds } })}
            />
            <Button
              disabled={!monitoringServiceNodes.length}
              onClick={() => patchModel({ ...model, monitoring: { ...model.monitoring, selectedNodeIds: monitoringServiceNodes.map((node) => node.node_id) } })}
            >
              全选
            </Button>
            <Button
              disabled={!selectedMonitoringNodeIds.length}
              onClick={() => patchModel({ ...model, monitoring: { ...model.monitoring, selectedNodeIds: [] } })}
            >
              清空
            </Button>
          </Space>
          <Text type={selectedMonitoringNodeIds.length ? "secondary" : "danger"}>
            已选择 {selectedMonitoringNodeIds.length}/{monitoringServiceNodes.length} 个被测服务节点；压测结束后结果页会按所选服务归档资源曲线。
          </Text>
        </Space>
      ) : (
        <Alert type="info" showIcon message="资源监控未启用" description="需要资源曲线时，请先到“资源监控”页启用并配置被测服务节点。" />
      )}
    </Card>
  );

  const renderAgentAssignmentCard = (title = "Agent 压测分配") => (
    <Card size="small" title={<SectionTitle title={title} help="按权重把本专项压测任务分配到已选择的远程 Agent；权重合计需要为 100%。" />}>
      <Space direction="vertical" style={{ width: "100%" }} size={8}>
        <Toolbar dense>
          <Text strong>执行模式</Text>
          <Switch
            checked={model.run.remoteEnabled}
            checkedChildren="远程"
            unCheckedChildren="本地"
            onChange={(remoteEnabled) => patchModel({ ...model, run: { ...model.run, remoteEnabled } })}
          />
          <Input
            addonBefore="Manager"
            style={{ width: 280 }}
            value={model.run.remoteUrl}
            onChange={(event) => patchModel({ ...model, run: { ...model.run, remoteUrl: event.target.value } })}
            placeholder="http://127.0.0.1:60443"
          />
        </Toolbar>
        {model.run.remoteEnabled ? (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Table
              {...dataTable({ scrollX: 760 })}
              rowKey="id"
              dataSource={pressureTestAgents}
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
                {
                  title: "Agent",
                  width: 260,
                  render: (_, agent: Agent) => (
                    <Space size={4} wrap>
                      <Text>{agentDisplayName(agent)}</Text>
                      {configuredCategrafAgentIds.has(agent.id) ? <Tag color="gold">采集端</Tag> : null}
                    </Space>
                  )
                },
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
      </Space>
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
            message="GUI 会通过 SSH 建立本地端口转发，把远端 127.0.0.1:60442 映射为本机 127.0.0.1:本地端口。SSH 托管 Agent 本身可使用普通用户目录；WireGuard namespace、路由和 wg 操作仍需要 root 或 CAP_NET_ADMIN。"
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
                  <InputNumber addonBefore="远端端口" min={1} max={65535} value={form.remoteAgentPort} style={{ width: 170 }} onChange={(v) => patchSSHAgentForm(form.key, { remoteAgentPort: Number(v) || 60442 })} />
                  <InputNumber addonBefore="本地端口" placeholder="自动" min={0} max={65535} value={form.localPort || undefined} style={{ width: 170 }} onChange={(v) => patchSSHAgentForm(form.key, { localPort: Number(v) || 0 })} />
                  <Checkbox checked={form.uploadBundle} onChange={(e) => patchSSHAgentForm(form.key, { uploadBundle: e.target.checked })}>自动上传/更新运行文件</Checkbox>
                  <Checkbox checked={form.ensureAgent} onChange={(e) => patchSSHAgentForm(form.key, { ensureAgent: e.target.checked })}>连接前尝试启动远端 Agent</Checkbox>
                  <Checkbox checked={form.autoReconnect} onChange={(e) => patchSSHAgentForm(form.key, { autoReconnect: e.target.checked })}>记住凭据并自动恢复</Checkbox>
                </Space>
                {form.user.trim() !== "" && form.user.trim() !== "root" && form.installDir.trim().startsWith("/") ? (
                  <Alert
                    type="warning"
                    showIcon
                    message="当前是普通用户但远端目录是绝对路径，必须确认该目录可写；/quic-remote、/opt 等通常无权限。建议使用 $HOME/quic-remote。"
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

  const deleteAgent = (agent: Agent) => {
    Modal.confirm({
      title: `删除 Agent：${agentDisplayName(agent)}`,
      okText: "确认删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      content: (
        <Space direction="vertical" size={6}>
          <Text>将从 Manager 的 Agent 列表中移除该节点登记。</Text>
          <Text type="secondary">节点：{agent.base_url || "-"}</Text>
          <Text type="secondary">ID: {agent.id || "-"}</Text>
          <Text type="danger">这会立即断开该节点的反向心跳，已下发的凭据随即失效；节点上的压测环境不会被清理（需要清理请使用「卸载 Agent」）。</Text>
        </Space>
      ),
      onOk: async () => {
        try {
          await deleteAgentById(managerBase, agent.id);
          await fetchAgents();
          message.success("Agent 已删除");
        } catch (e) {
          message.error(`删除 Agent 失败: ${(e as Error).message}`);
          throw e;
        }
      },
    });
  };

  /**
   * 卸载 Agent：把目标机上的压测环境清掉（服务、二进制、配置、残留任务与
   * sdp-client-* 命名空间），成功后才从列表移除。失败保留记录，可直接重试。
   */
  const uninstallAgentFromHost = (agent: Agent) => {
    if (agent.id === "local") {
      message.warning("本地 Agent 由 Manager 托管，不能卸载；如需从列表移除请使用「删除」。");
      return;
    }
    Modal.confirm({
      title: `卸载 Agent：${agentDisplayName(agent)}`,
      width: 600,
      okText: "确认卸载",
      okButtonProps: { danger: true },
      cancelText: "取消",
      content: (
        <Space direction="vertical" size={6}>
          <Text>将清理该节点上的压测现场环境：</Text>
          <ul style={{ paddingLeft: 18, margin: 0 }}>
            <li>停止并禁用 sdp-perf-agent 服务，删除安装目录与配置</li>
            <li>停止该节点残留的压测任务与 Categraf 采集进程</li>
            <li>删除 sdp-client-* WireGuard 网络命名空间</li>
            <li>清理成功后从终端列表移除该 Agent（失败则保留以便重试）</li>
          </ul>
          <Text type="secondary">
            卸载方式：优先让 Agent 自行清理（无需 SSH 凭据）；Agent 离线或自清理失败时，才回落到 Manager 保存的 SSH 凭据。
          </Text>
          <Text type="danger">该操作不可撤销，请确认该节点上的压测已经停止。</Text>
        </Space>
      ),
      onOk: async () => {
        try {
          const result = await uninstallAgent(managerBase, agent.id);
          await fetchAgents();
          const methodLabel = result.method === "ssh" ? "SSH 远程卸载" : "Agent 自清理";
          Modal.info({
            title: `Agent 已卸载（${methodLabel}）`,
            width: 640,
            okText: "知道了",
            content: (
              <pre style={{ background: "#f5f5f5", padding: 12, borderRadius: 4, whiteSpace: "pre-wrap", margin: 0 }}>
                {(result.steps || []).join("\n") || "卸载完成，未返回详细步骤。"}
              </pre>
            )
          });
        } catch (e) {
          message.error(`卸载 Agent 失败: ${(e as Error).message}`);
        }
      }
    });
  };

  const editAgentToken = (agent: Agent) => {
    let nextToken = "";
    Modal.confirm({
      title: `修改 ${agentDisplayName(agent)} 的 Token`,
      content: <Input.Password autoFocus placeholder="输入新的 Agent Token" onChange={(event) => { nextToken = event.target.value; }} />,
      okText: "保存并验证",
      cancelText: "取消",
      onOk: async () => {
        if (!nextToken.trim()) throw new Error("Token 不能为空");
        const result = await updateAgentAuthToken(managerBase, agent, nextToken);
        await fetchAgents();
        message.success(result.message || "Agent Token 已更新");
      }
    });
  };

  const recoverReverseAgentConnection = (agent: Agent) => {
    Modal.confirm({
      title: `恢复 ${agentDisplayName(agent)} 的反向连接？`,
      content: "将仅清除 Manager 保存的过期连接凭据。Agent 服务仍在运行时，会在下一次轮询自动领取并保存新凭据；名称、用途、标签和历史记录不会改变。",
      okText: "清除过期凭据并恢复",
      cancelText: "取消",
      onOk: async () => {
        try {
          const result = await resetReverseAgentCredential(managerBase, agent.id);
          message.success(result.message || "过期凭据已清除，正在等待 Agent 自动重连");
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
          await fetchAgents();
        } catch (e) {
          message.error((e as Error).message);
        }
      }
    });
  };

  const updateRemoteAgent = async (agent: Agent) => {
    const versionInfo = agentUpdateState(agent);
    if (versionInfo.status === "latest") {
      message.info("当前 Agent 已是最新版本");
      return;
    }
    if (agent.status !== "online" && agent.base_url.startsWith("reverse://")) {
      let installCommand = "curl -fsSLk https://<manager-ip>:60443/api/bundle/install.sh | sudo bash";
      try {
        const bundle = await fetchBundleInfo(managerBase);
        installCommand = String(bundle?.curl_command || installCommand);
      } catch {
        // Keep the command template when the Manager bundle endpoint is unavailable.
      }
      Modal.warning({
        title: "Agent 已离线，无法通过反向通道更新",
        width: 720,
        content: (
          <pre style={{ background: "#f5f5f5", padding: 12, borderRadius: 4, whiteSpace: "pre-wrap" }}>
            {`请先登录 ${agentDisplayName(agent)} 所在 Linux 节点并恢复服务：
sudo systemctl restart sdp-perf-agent
sudo systemctl status sdp-perf-agent --no-pager
sudo journalctl -u sdp-perf-agent -n 100 --no-pager

若服务无法恢复，重新执行当前 Manager 的安装脚本：
${installCommand}

Agent 重新显示在线后，再点击“更新”执行自动升级。`}
          </pre>
        )
      });
      return;
    }
    try {
      message.loading({ content: agent.status === "online" ? `正在更新 ${agentDisplayName(agent)} ...` : `正在重新探测 ${agentDisplayName(agent)} 并尝试更新 ...`, key: `agent-update-${agent.id}` });
      const resp = await updateAgent(managerBase, { id: agent.id, base_url: agent.base_url });
      const jobText = resp.job_id ? `任务 ${resp.job_id}` : "更新请求";
      const expectedVersion = resp.expected_version || EXPECTED_AGENT_VERSION;
      const expectedBuild = String(resp.expected_bundle_revision || "").trim();
      message.loading({ content: resp.message || `${jobText} 已下发，等待 ${agentDisplayName(agent)} 重启并确认版本与构建修订 ...`, key: `agent-update-${agent.id}` });
      let latestVersion = agent.version || "";
      let latestBuild = agent.bundle_revision || "";
      let latestStatus = agent.status || "unknown";
      let latestError = agent.last_error || "";
      let updateJobScheduled = false;
      let lastJobDetail = "";
      let latestAgents: Agent[] = [];
      let trackedId = agent.id;
      // 3 分钟窗口：Agent 自更新现在可能要按需拉取离线包文件（数十 MB），比原先的
      // 2 分钟留足时间；任务状态每轮都查，失败立刻抛出而不是等到超时才报。
      const maxAttempts = 90;
      for (let i = 0; i < maxAttempts; i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
        try {
          latestAgents = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
          setAgents(latestAgents);
          const updated = resolveTrackedAgent(agent, latestAgents);
          if (updated) trackedId = updated.id;
          latestVersion = updated?.version || latestVersion;
          latestBuild = updated?.bundle_revision || latestBuild;
          latestStatus = updated?.status || latestStatus;
          latestError = updated?.last_error || latestError;
          // Version can stay unchanged across bundle rebuilds; confirm the
          // Manager's exact bundle revision before reporting update success.
          const updateConfirmed = agentUpdateConfirmed(updated, expectedVersion, expectedBuild);
          if (updated && updateConfirmed) {
            message.success({ content: `${agentDisplayName(updated)} 已更新完成：${agentBuildRevisionLabel(updated)}`, key: `agent-update-${agent.id}`, duration: 5 });
            return;
          }
          if (resp.job_id && updated?.status === "online") {
            try {
              const job = await proxyAgentRequest(managerBase, updated.base_url, `/api/run/${encodeURIComponent(resp.job_id)}/status?log_tail=200`) as { status?: string; error?: string; logs?: string };
              lastJobDetail = [job.error, job.logs].filter(Boolean).join("\n").trim() || lastJobDetail;
              if (job.status === "failed") {
                // job.error is only the wrapper line ("FAILED with exit code 2").
                // The actual cause lives in the job log; keep both so the toast
                // is actionable instead of showing a bare exit code.
                const detail = lastJobDetail || "安装任务执行失败";
                const condensed = detail.length > 900 ? `…${detail.slice(-900)}` : detail;
                throw new Error(`Agent 自更新任务失败：${condensed}`);
              }
              updateJobScheduled = updateJobScheduled || job.status === "done";
            } catch (jobError) {
              const detail = (jobError as Error).message || String(jobError);
              if (detail.startsWith("Agent 自更新任务失败")) throw jobError;
              // Agent 进入重启窗口后任务接口会暂时不可达，继续等待版本确认。
            }
          }
          const phase = updateJobScheduled ? "安装任务已启动，等待重连" : "等待 Agent 接收安装任务并重连";
          // 更新窗口里 Agent 大部分时间是离线的（脚本正在替换二进制并重启服务）。
          // 只报「等待重连」看不出它到底是没收到任务还是正在重启，把在线状态和最近
          // 错误一起带上，卡住时一眼就知道该去看哪一头。
          let offlineHint = "";
          if (!updated) {
            offlineHint = "；列表里已找不到该记录，正在等它重新注册";
          } else if (latestStatus !== "online") {
            offlineHint = `；Agent 当前离线：${latestError || "安装进行中"}`;
          }
          message.loading({ content: `${jobText}：${phase}（${i + 1}/${maxAttempts}，最多 3 分钟）${offlineHint}...`, key: `agent-update-${agent.id}` });
        } catch (pollError) {
          const detail = (pollError as Error).message || String(pollError);
          if (detail.startsWith("Agent 自更新任务失败")) throw pollError;
          // Manager/Agent may be restarting. Keep polling until the bounded timeout.
        }
      }
      const identityNote = trackedId === agent.id ? "" : `；Agent 身份已变更，本次跟踪的是重装后的新记录（${trackedId}）`;
      const expectedBuildText = expectedBuild ? `、期望构建 ${expectedBuild.slice(0, 8)}` : "、Manager 未返回期望构建修订";
      throw new Error(`更新任务已下发，但 ${agentDisplayName(agent)} 未在 3 分钟内完成版本确认。期望版本 ${expectedVersion}${expectedBuildText}；当前状态 ${latestStatus}、版本 ${latestVersion || "未知"}${latestBuild ? `、构建 ${latestBuild.slice(0, 8)}` : "、构建未知"}${latestError ? `；最近错误 ${latestError}` : ""}${identityNote}${lastJobDetail ? `；更新任务日志：${lastJobDetail.slice(-500)}` : ""}。请执行诊断或使用 SSH/安装命令更新。`);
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

  const openAgentPolicy = (agent: Agent) => {
    setAgentPolicyTarget(agent);
    setAgentPolicyRoles(agent.allowed_roles || []);
    setAgentPolicyLabels(JSON.stringify(agent.labels || {}, null, 2));
  };

  const saveAgentPolicy = async () => {
    if (!agentPolicyTarget) return;
    let labels: Record<string, string>;
    try {
      const parsed = JSON.parse(agentPolicyLabels || "{}");
      if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("标签必须是 JSON 对象");
      labels = Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)]));
    } catch (error) {
      message.error(`标签格式错误: ${(error as Error).message}`);
      return;
    }
    setAgentPolicySaving(true);
    try {
      const updated = await updateAgentPolicy(managerBase, agentPolicyTarget.id, agentPolicyRoles, labels);
      if (updated) setAgents((prev) => prev.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
      setAgentPolicyTarget(null);
      message.success("Agent 用途和标签已保存");
      await fetchAgents();
    } catch (error) {
      message.error(`保存 Agent 用途失败: ${(error as Error).message}`);
    } finally {
      setAgentPolicySaving(false);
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
      lines.push(`[health] 获取失败: ${explainAgentProxyError(error)}`);
    }
    lines.push("");
    try {
      const list = await proxyAgent(agent.base_url, "/api/run/list");
      lines.push("[最近运行任务]");
      lines.push(JSON.stringify(list, null, 2));
    } catch (error) {
      lines.push(`[最近运行任务] 获取失败: ${explainAgentProxyError(error)}`);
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

  const createRunPayload = (scenarioContent: string, concurrency: number, overrides: Partial<{ durationSec: number; timeoutSec: number; csvPath: string; targetBaseUrl: string; loadPlan: unknown; csvDispatch: CsvDispatch; csvWindow: { startRow: number; endRow: number } }> = {}) => {
    const effectiveCsv = getEffectiveCsvInput(overrides.csvPath);
    const dispatch = overrides.csvDispatch;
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
      // The executor validates this field even when precheck is disabled.
      precheck_concurrency: normalizePrecheckConcurrency(model.run.precheckConcurrency),
      access_policy_rps: model.run.accessPolicyRps,
      ...controlRunAdvancedPayload(model.run),
      pull_interval_sec: model.run.remotePullSec,
      // csvDispatch resolved the Agent's copy up front: empty content means
      // the Agent already holds this exact pool and reads it from disk.
      csv_content: dispatch ? dispatch.content : effectiveCsv.content,
      csv_name: effectiveCsv.displayName,
      csv_path: dispatch ? dispatch.path : csvPathForAgentTarget(effectiveCsv.path, overrides.targetBaseUrl),
      // csvWindow is the shard's 0-based inclusive slice of the pool. Without
      // it every Agent starts at row 0 and the same accounts are logged in from
      // several Agents at once, which the server answers with "登录过期".
      ...(overrides.csvWindow && overrides.csvWindow.endRow >= overrides.csvWindow.startRow
        ? { csv_start_row: overrides.csvWindow.startRow, csv_end_row: overrides.csvWindow.endRow }
        : {}),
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
      const localBaseUrl = local.base_url || "http://127.0.0.1:60442";
      const scenarioContent = buildScenarioContent(model, [scenario.id], { [scenario.id]: true }, { includePhases: false });
      const payload = {
        ...createRunPayload(scenarioContent, 1, { targetBaseUrl: localBaseUrl }),
        duration: "1s",
        concurrency: 1,
        precheck: false,
        access_policy_rps: 0,
        ...controlRunAdvancedPayload({
          ...model.run,
          identityCloneLimit: 1,
          globalRps: 0,
          loginRps: 0,
          logoutRps: 0,
          refreshRps: 0,
          transientRetryAttempts: 0,
          perWorkerTransport: false
        })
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
        throw new Error(`控制层任务已结束，但读取上下文文件失败: ${(readError as Error).message}`);
      }
      if (!splitWireGuardContextLines(contextContent).length) {
        throw new Error("控制层场景未完整执行，未生成有效上下文。请查看任务日志中的流程步骤错误。");
      }
      patchModel({
        ...model,
        business: {
          ...model.business,
          contextContent,
          contextPath,
          contextUpdatedAt: normalizeFinishedAt(status.finished_at) || new Date().toISOString()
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

  const wireGuardContextScenario = useMemo(() => {
    const configuredId = model.wireguardClientSim.contextControlScenarioId;
    if (configuredId) {
      const found = model.scenarios.find((s) => s.id === configuredId);
      if (found) return found;
    }
    const fullChain = model.scenarios.find((s) => {
      const steps = effectiveControlScenarioSteps(s);
      const hasLogin = steps.some((st) => st.templateId === "login" || st.alias === "login");
      const hasAP = steps.some((st) => st.templateId === "accessPolicy" || st.alias === "accessPolicy");
      return hasLogin && hasAP;
    });
    if (fullChain) return fullChain;
    return activeScenario || model.scenarios[0];
  }, [model.wireguardClientSim.contextControlScenarioId, model.scenarios, activeScenario]);

  const handleWireGuardContextScenarioChange = (scenarioId: string) => {
    patchModel({
      ...model,
      wireguardClientSim: {
        ...model.wireguardClientSim,
        contextControlScenarioId: scenarioId
      }
    });
  };

  const wireGuardContextGeneratingRef = useRef(false);

const generateWireGuardContexts = async (targetOverride?: number | unknown, options?: { csvOverride?: string }): Promise<{ ok: boolean; contextContent?: string; error?: string }> => {
    if (wireGuardContextGeneratingRef.current || wireGuardContextGenerating) return { ok: false, error: "上下文生成正在进行中" };
    const scenario = wireGuardContextScenario;
    if (!scenario) {
      const err = "请先创建控制层登录/策略场景，才能生成客户端上下文";
      message.error(err);
      return { ok: false, error: err };
    }
    const scenarioSteps = effectiveControlScenarioSteps(scenario);
    if (!scenarioSteps.length) {
      const err = `控制层场景「${scenario.name || scenario.id}」没有可执行接口动作，请先添加场景步骤或在流程树中添加接口动作`;
      message.error(err);
      return { ok: false, error: err };
    }
    const hasAP = scenarioSteps.some((st) => st.templateId === "accessPolicy" || st.alias === "accessPolicy");
    if (!hasAP) {
      const err = `控制层场景「${scenario.name || scenario.id}」未包含 accessPolicy 步骤，无法提取 WireGuard 隧道参数`;
      message.error(err);
      return { ok: false, error: err };
    }
    const hasLogin = scenarioSteps.some((st) => st.templateId === "login" || st.alias === "login");
    if (!hasLogin) {
      message.warning(`提示：所选场景「${scenario.name || scenario.id}」未包含 login 登录步骤，将尝试使用 CSV 静态 Token`);
    }
    if ((model.run.wireGuardKeyStrategy || "per_user") !== "per_user") {
      const err = "客户端上下文生成需要使用“按用户/devId生成”公钥策略";
      message.error(err);
      return { ok: false, error: err };
    }
const overrideCsv = String(options?.csvOverride || "").trim();
    const baseCsv = getEffectiveCsvInput();
    const explicitTarget0 = typeof targetOverride === "number" && !Number.isNaN(targetOverride) && targetOverride > 0 ? Math.floor(targetOverride) : undefined;
    const target0 = Math.max(1, explicitTarget0 ?? Math.floor(Number(wireGuardContextTarget) || 1));
    const contextCsvInput = resolveWireGuardContextCsvInput({
      overrideCsv,
      content: baseCsv.content,
      path: baseCsv.path || model.run.csvPath || activeEnvironment.csvPath || "",
      displayName: baseCsv.displayName || baseCsv.name || "",
      target: target0,
      fallbackUser: model.tunnel?.username?.trim() || model.environment?.defaultUsername?.trim() || "test_user_01",
      fallbackPass: model.tunnel?.password?.trim() || model.environment?.defaultPassword?.trim() || "123456"
    });
    if (contextCsvInput.source === "uploaded") setCsvContent(contextCsvInput.content);
    const explicitTarget = explicitTarget0;
    const target = target0;
    if (contextCsvInput.source === "path" && contextCsvInput.rows === 0) {
      // Row count lives on the Agent; it slices the file for this run.
    } else if (contextCsvInput.rows > 0 && contextCsvInput.rows < target) {
      const err = `CSV 只有 ${contextCsvInput.rows} 条数据，不足以生成 ${target} 个客户端上下文。`;
      message.error(err);
      return { ok: false, error: err };
    }
    // 只带 target 行账号：上下文生成只需要少量账号登录，内联整份用户池
    // 会把控制层任务的 payload 放大到 20MB 级别。路径模式不内联任何内容，
    // Agent 直接按 csv_path 读取，避免合成 CSV 覆盖同名缓存文件。
    const contextCsvContent = contextCsvInput.content ? sliceContextCsvContent(contextCsvInput.content, target) : "";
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
    wireGuardContextGeneratingRef.current = true;
    setWireGuardContextGenerating(true);
    try {
// 被测服务端（iperf3 server）和纯监控节点不承载控制层任务：控制层登录是
      // 客户端建链的前置步骤，只应落在压测/客户端池节点上。
      const remoteContextAgent = model.run.remoteEnabled
        ? pickWireGuardContextAgent([...wireGuardSelectedAgents, ...pressureTestAgents], {
            wireGuardSelectedIds: wireGuardSelectedAgentIds,
            controllerHost: configuredControllerHost,
            allAgents: agents
          })
        : undefined;
      if (model.run.remoteEnabled && !remoteContextAgent) {
        throw new Error("没有可用于生成客户端上下文的压测节点：被测服务端与纯监控节点不承载控制层任务，请在客户端池或执行端中选择一个在线节点");
      }
      const executionBaseUrl = remoteContextAgent?.base_url || (await ensureManagedLocalAgent()).base_url || "http://127.0.0.1:60442";
      const scenarioContent = buildScenarioContent(model, [scenario.id], { [scenario.id]: true }, { includePhases: false });
      const contextScenarioContent = (() => {
        try {
          const parsed = JSON.parse(scenarioContent) as Record<string, unknown>;
          parsed.duration = "1s";
          parsed.concurrency = 1;
          delete parsed.phases;
          delete parsed.loadPlan;
          return JSON.stringify(parsed);
        } catch {
          return scenarioContent;
        }
      })();
      const { load_plan: _loadPlan, ...payload } = createRunPayload(contextScenarioContent, 1, { targetBaseUrl: executionBaseUrl });
      payload.host = configuredControllerHost;
      payload.port = configuredControllerPort;
      const generationConcurrency = 1;
      const started = await proxyAgent(executionBaseUrl, "/api/run/start", "POST", {
        ...payload,
        csv_content: contextCsvContent,
        // Path mode: keep the Agent-side pool; never persist synthetic rows under
        // the device CSV name (that overwrote the real shared CSV in cache).
        ...(contextCsvInput.source === "path" ? { csv_name: "", csv_path: csvPathForAgentTarget(contextCsvInput.path, executionBaseUrl) } : { csv_name: contextCsvInput.displayName }),
        duration: "1s",
        iterations: target,
        concurrency: generationConcurrency,
        precheck: false,
        access_policy_rps: 0,
        ...controlRunAdvancedPayload({
          ...model.run,
          identityCloneLimit: 1,
          globalRps: 0,
          loginRps: 0,
          logoutRps: 0,
          refreshRps: 0,
          transientRetryAttempts: 0,
          perWorkerTransport: false
        })
      }) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回上下文生成任务ID");

      let status: RemoteStatusResponse | null = null;
      const contextGenDeadlineMs = Date.now() + 10 * 60 * 1000;
      while (!status || !isTerminalJobStatus(status.status)) {
        if (Date.now() > contextGenDeadlineMs) {
          throw new Error("上下文生成任务超过 10 分钟仍未终止，已放弃等待；请到控制层结果查看该任务状态后重试。");
        }
        await setupFutureDependencies.current.sleep(status ? 1000 : 500);
        status = await proxyAgent(executionBaseUrl, `/api/run/${started.job_id}/status?log_tail=120`) as RemoteStatusResponse;
      }
      if (status.status !== "done") {
        throw new Error(remoteJobFailureDetail(status, "客户端上下文生成失败，请查看执行日志"));
      }
      const file = await proxyAgent(executionBaseUrl, `/api/run/${started.job_id}/file?name=user_contexts.jsonl`) as RemoteJobFileResponse;
      if (file.truncated) throw new Error("生成的上下文文件超过读取上限，无法安全同步到客户端专项");
      const contextContent = String(file.content || "").trim();
       const contextRows = splitWireGuardContextLines(contextContent).length;
       const invalidContextRows = splitWireGuardContextLines(contextContent).reduce((rows, line, index) => {
         try {
           const item = JSON.parse(line);
           const privateKey = String(wireGuardValue(item, ["private_key", "wireguard_private_key"])).trim();
           const publicKey = String(wireGuardValue(item, ["public_key", "wireguard_public_key"])).trim();
           const endpoint = String(wireGuardValue(item, ["endpoint", "wireguard_endpoint", "wg_endpoint"])).trim();
           const address = String(wireGuardValue(item, ["address", "wireguard_address", "wg_address", "tunnel_address", "vip4"])).trim();
           const allowedIps = splitWireGuardAllowedIps(wireGuardValue(item, ["allowed_ips", "wireguard_allowed_ips", "wg_allowed_ips", "allowIps"]));
           const dns = wireGuardValue(item, ["dns", "wireguard_dns", "wg_dns", "dnsServers"]); if (typeof dns === "string" && dns.trim().startsWith("[")) { throw new Error("DNS 列表格式错误: " + dns.trim()); }
           if (!privateKey || !publicKey || !endpoint || !address || !allowedIps.length) rows.push(index + 1);
         } catch {
           rows.push(index + 1);
         }
         return rows;
       }, [] as number[]);
       if (invalidContextRows.length) {
         throw new Error(`生成的上下文有 ${invalidContextRows.length}/${contextRows} 行缺少 WireGuard address/vip4、endpoint 或 allowed_ips（行号: ${invalidContextRows.slice(0, 8).join(",")}），请检查控制层策略返回后重试`);
       }
      const failedSteps = Math.max(0, Number(status.summary?.failed_steps || 0));
      const failureSamples = Array.isArray(status.summary?.failure_samples) ? status.summary.failure_samples : [];
      const failure = failureSamples[0];
      const failureDetail = failure
        ? `${failure.step || "未知步骤"}: ${failure.error_msg || failure.error_type || "请求失败"}`
        : failedSteps > 0
          ? `任务包含 ${failedSteps} 个失败步骤`
          : "任务完成但未生成有效上下文";
      if (!contextRows) {
        throw new Error(`上下文生成任务未生成有效上下文；${failureDetail}。请检查控制层可达性、登录认证和策略返回。`);
      }
      patchModel({
        ...model,
        business: {
          ...model.business,
          contextContent: `${contextContent}\n`,
          contextPath: file.path || "user_contexts.jsonl",
          contextUpdatedAt: new Date().toISOString()
        }
      });
      const stats = summarizeWireGuardContextContent(contextContent);
      setBusinessLog((prev) => [
        ...prev,
        `客户端专项已独立生成 ${contextRows}/${target} 条上下文: ${file.path || "user_contexts.jsonl"}`,
        `上下文生成任务ID: ${started.job_id}`,
        `上下文执行端: ${remoteContextAgent?.display_name || remoteContextAgent?.host || executionBaseUrl}`,
        `生成并发: ${generationConcurrency}（串行获取 accessPolicy，避免策略接口丢失 dataCenterList）`,
        `上下文摘要: 私钥 ${stats.uniquePrivateKeys} 个，公钥 ${stats.uniquePublicKeys} 个`,
        ...(contextRows < target ? [`部分用户生成失败（失败步骤 ${failedSteps}）: ${failureDetail}`] : [])
      ].slice(-240));
      if (contextRows < target) {
        message.warning(`已保留 ${contextRows}/${target} 条有效上下文，${target - contextRows} 条未生成；${failureDetail}`);
      } else {
        message.success(`已生成 ${contextRows} 条客户端上下文，可继续创建客户端池`);
      }
      return { ok: true, contextContent };
    } catch (error) {
      const detail = explainAgentProxyError(error);
      setBusinessLog((prev) => [
        ...prev,
        `客户端专项上下文生成失败: ${detail}`
      ].slice(-240));
      message.error(`生成客户端上下文失败: ${detail}`);
      return { ok: false, error: detail };
    } finally {
      wireGuardContextGeneratingRef.current = false;
      setWireGuardContextGenerating(false);
    }
  };

  const createTunnelPayload = (serverOverride?: string) => ({
    server: (serverOverride || model.tunnel.server).trim(),
    port: model.tunnel.port,
    protocol: model.tunnel.protocol,
    duration_sec: model.tunnel.durationSec,
    parallel: model.tunnel.protocol === "udp" ? 1 : model.tunnel.parallel,
    bandwidth: model.tunnel.protocol === "udp" ? ((model.tunnel.bandwidth || "").trim() || "100M") : "",
    reverse: model.tunnel.protocol === "udp" ? false : Boolean(model.tunnel.reverse)
  });

  const businessScenarioOrder = model.business.scenarioOrder?.length ? model.business.scenarioOrder : model.business.scenarios.map((item) => item.id);
  const businessScenarioFallbackIds = model.business.selectedScenarioIds?.length ? model.business.selectedScenarioIds : model.business.scenarios.map((item) => item.id);
  const businessSelectedScenarioIds = effectivePlanScenarioIds(businessLoadPlan, businessScenarioFallbackIds);
  const orderedBusinessScenarios = businessScenarioOrder
    .map((id) => model.business.scenarios.find((item) => item.id === id))
    .filter((item): item is typeof model.business.scenarios[number] => Boolean(item))
    .concat(model.business.scenarios.filter((item) => !businessScenarioOrder.includes(item.id)));
  const selectedBusinessScenarios = orderedBusinessScenarios.filter((item) => businessSelectedScenarioIds.includes(item.id));
  const wireGuardBusinessScenarioIds = wireGuardClientBusiness.selectedScenarioIds || [];
  const orderedWireGuardBusinessScenarios = (wireGuardClientBusiness.scenarioOrder || [])
    .map((id) => wireGuardClientBusiness.scenarios.find((item) => item.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .concat(wireGuardClientBusiness.scenarios.filter((item) => !(wireGuardClientBusiness.scenarioOrder || []).includes(item.id)));
  const wireGuardBusinessScenarios = orderedWireGuardBusinessScenarios.filter((item) => wireGuardBusinessScenarioIds.includes(item.id));

  const createBusinessScenarioContent = (scenarios = model.business.scenarios, businessConfig: Pick<AppModel["business"], "interfaces"> = model.business) => {
    const activeScenarios = (scenarios || [])
      .filter((item) => item && item.steps)
      .map((scenario) => ({ ...scenario, steps: effectiveBusinessScenarioSteps(scenario) }));
    const referencedInterfaceIds = new Set(
      activeScenarios.flatMap((scenario) => (scenario.steps || []).map((step) => step.interface_id).filter(Boolean))
    );
    const allInterfaces = businessConfig.interfaces || [];
    const filteredInterfaces = referencedInterfaceIds.size > 0
      ? allInterfaces.filter((iface) => referencedInterfaceIds.has(iface.id))
      : allInterfaces;

    return JSON.stringify({
      interfaces: filteredInterfaces,
      scenarios: activeScenarios
    }, null, 2);
  };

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
      content_type: item.content_type || inferBusinessContentType(item.headers),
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
        contextPath: file.name,
        contextUpdatedAt: new Date().toISOString()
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

  const resolveBusinessDebugContext = async (): Promise<{ content: string; path: string }> => {
    const cached = String(model.business.contextContent || "").trim();
    if (cached) return { content: cached, path: model.business.contextPath || "" };
    const jobs = executionJobsRef.current.length ? executionJobsRef.current : executionJobs;
    const sourceJobs = jobs.filter((job) => job.status === "done" && job.jobId && job.baseUrl);
    if (sourceJobs.length) {
      try {
        const loaded = await setupFutureDependencies.current.fetchControlContextContent(sourceJobs);
        const content = String(loaded.content || "").trim();
        if (content) return { content, path: loaded.path || "" };
      } catch (error) {
        throw new Error(`无法读取当前控制层上下文: ${(error as Error).message}。上下文路径仅对生成它的 Agent 有效，请重新生成或上传上下文文件。`);
      }
    }
    return { content: "", path: "" };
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
    connection_mode: model.business.connectionMode || "request",
    failure_sample_limit: model.business.failureSampleLimit,
    wireguard_interface: model.business.wireguardInterface,
    pull_interval_sec: Math.max(1, Number(model.run.remotePullSec || 5)),
    scenario_content: createBusinessScenarioContent(phaseScenarios.map((scenario) => ({ ...scenario, weight: weights.get(scenario.id) || scenario.weight }))),
    scenario_name: "business-scenario.generated.json",
    context_content: contextContent,
     context_name: "user_contexts.jsonl",
     context_path: contextContent ? "" : (overrides.contextPath || ""),
      load_plan: agentLoadPlan(overrides.loadPlan ?? model.business.loadPlan, defaultUnifiedLoadPlan(model.business.concurrency, model.business.durationSec))
  });
  };

  const debugBusinessInterface = async (
    iface: BusinessInterface,
    contextIds = businessDebugContextIds,
    dependencyVariables: DebugVariableSelection[] = []
  ) => {
    if (businessDebugLoading) return;
    const urlError = validateBusinessInterfaceUrl(iface);
    if (urlError) {
      message.error(`业务接口调试已阻断：${urlError}`);
      return;
    }
    setBusinessDebugLoading(true);
    try {
      let debugContext = { content: "", path: "" };
      try {
        debugContext = await resolveBusinessDebugContext();
      } catch {
        // 单接口调试允许使用执行器提供的匿名上下文。
      }
      const local = await ensureManagedLocalAgent();
      const localBaseUrl = local.base_url || "http://127.0.0.1:60442";
      const orderedContextIds = businessDebugContextOptions.map((item) => item.value).filter((id) => contextIds.includes(id));
      const upstreamInterfaces = orderedContextIds
        .map((id) => model.business.interfaces.find((item) => item.id === id))
        .filter((item): item is BusinessInterface => Boolean(item));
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
        scenario_content: buildBusinessInterfaceDebugScenarioContent(iface, upstreamInterfaces, dependencyVariables),
        scenario_name: "business-debug-scenario.generated.json",
        context_content: debugContext.content,
        context_name: "user_contexts.jsonl",
        context_path: "",
        debug_interface_id: iface.id,
        debug_scenario_id: "business-debug-scenario"
      };
      const started = await proxyAgent(localBaseUrl, "/api/business/start", "POST", payload) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回业务调试任务ID");
      const configuredTimeoutSec = Number(model.business.timeoutSec || 10);
      const requestTimeoutSec = Number.isFinite(configuredTimeoutSec) ? Math.max(1, configuredTimeoutSec) : 10;
      const statusDeadline = Date.now() + Math.max(15_000, (requestTimeoutSec + 15) * 1000);
      let status: RemoteStatusResponse | null = null;
      let lastStatusError = "";
      while (Date.now() < statusDeadline) {
        await new Promise((resolve) => window.setTimeout(resolve, status ? 800 : 300));
        try {
          status = await proxyAgent(localBaseUrl, `/api/business/${started.job_id}/status?log_tail=200`, "GET", undefined, 10_000) as RemoteStatusResponse;
          lastStatusError = "";
          if (isTerminalJobStatus(status.status)) break;
        } catch (error) {
          lastStatusError = (error as Error).message || String(error);
        }
      }
      if (!status) {
        throw new Error(`未获取到业务调试状态（任务 ${started.job_id}）。${lastStatusError || "状态查询超时"}`);
      }
      const statusTimedOut = !isTerminalJobStatus(status.status);
      const summary = status.summary || {};
      const outcome = judgeBusinessDebugOutcome({ jobStatus: status.status, jobError: status.error, summary });
      // summary.success is only written by a debug run that got far enough to
      // write summary.json. A job that dies while loading the scenario file has
      // no summary at all, and `status.summary || {...}` used to hand the panel
      // an object without `success`, which rendered as a green "done".
      const debugSucceeded = !statusTimedOut && outcome.succeeded;
      const failureReason = outcome.failureReason;
      setBusinessDebugResult({
        status: debugSucceeded ? 200 : statusTimedOut ? 504 : 502,
        data: {
          ...(summary && typeof summary === "object" ? summary : {}),
          ...(debugSucceeded ? {} : { success: false }),
          error: failureReason || (statusTimedOut ? `调试任务仍在执行，状态查询已超时。${lastStatusError}` : ""),
          failed_steps: outcome.failedSteps,
          job_id: started.job_id,
          status: status.status,
          command: status.command || started.command
        },
        logs: status.logs || "",
        time: new Date().toLocaleTimeString()
      });
      if (!debugSucceeded && !statusTimedOut) {
        message.error(`业务接口调试失败: ${failureReason || status.error || "请查看调试页"}`);
      } else if (statusTimedOut) {
        message.warning(`业务接口调试仍在执行，暂未取得终态（任务 ${started.job_id}）`);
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


  return {
    patchModel, controlLoadPlan, businessLoadPlan, realBusinessUnifiedLoadPlan, configuredClientCount,
    generatedClientPoolCount, clientPoolExecutionLimit, clientExecutionCount, clientBusinessIntervalSec, clientBusinessValidationRounds,
    clientTokenRefreshSec, clientBusinessParallelism, wireGuardClientBusiness, patchWireGuardClientBusiness, patchControlLoadPlan,
    patchControlRunScenarioSelection, patchBusinessLoadPlan, saveTemplate, patchScenario, patchInterfaceTemplate,
    removeInterfaceTemplate, activeScenario, configuredCategrafAgentIds, pressureTestAgents, tunnelServerAgents,
    selectedAgentIds, agentWeights, selectedAgents, selectedVisibleAgentIds, selectedWeightTotal,
    wireGuardSelectedAgentIds, wireGuardAgentWeights, wireGuardSelectedAgents, wireGuardSelectedWeightTotal, controlCsvRequiredFields,
    csvInspection, csvVariableNames, controlScenarioOptions, businessScenarioOptions, realBusinessFlowAssetOptions,
    realBusinessFlowAssetMap, businessDebugContextOptions, scenarioNames, maxPhaseConcurrency, controlThreeStageMaxConcurrency,
    businessThreeStageMaxConcurrency, controlThreeStageInvalid, businessThreeStageInvalid, patchControlThreeStagePhase, patchBusinessThreeStagePhase,
    patchControlStageDuration, patchBusinessStageDuration, patchControlStage, patchBusinessStage, loadPhasesPreview,
    businessLoadPhasesPreview, controlLoadTotalDuration, businessLoadTotalDuration, controlLiveObservation, phaseFromAllJobs,
    resolveExecutionTargets, templateById, resolveResultLinks, openStepConfig, closeStepConfig,
    saveStepConfig, focusTemplateFromResult, focusScenarioStepFromResult, showFailureContext, copyInstallCommand,
    copyTunnelClientLog, upstreamStepOptions, upstreamVariableOptions, getStepConfigAnalysis, inferCurrentStepBindings,
    editingStepAnalysis, editingStepTemplate, editingStepRefs, addVariableBinding, formatEditingTemplateBody,
    updateEditingExtractor, removeEditingExtractor, addEditingExtractor, readJmx, applyImport,
    createScenario, createInterfaceTemplate, deleteScenario, deleteScenarioById, updateControlScenarioInterfaces,
    addStepToScenario, removeStep, readCsvForRemote, updateRunCsvPath, saveManualAgent,
    patchSSHAgentForm, sshAgentPayload, testSSHAgent, connectSSHAgent, disconnectSSHAgent,
    updateSelectedAgentIds, patchAgentWeight, updateWireGuardSelectedAgentIds, patchWireGuardAgentWeight, renderMonitoringServicePicker,
    renderAgentAssignmentCard, renderSSHManagedAgentPanel, deleteAgent, uninstallAgentFromHost, editAgentToken, recoverReverseAgentConnection,
    updateRemoteAgent, saveAgentDisplayName, openAgentPolicy, saveAgentPolicy, diagnoseAgent,
    showAgentRuntimeInfo, runRuntimeCheck, createRunPayload, generateBusinessContextOnce, wireGuardContextScenario,
    handleWireGuardContextScenarioChange, generateWireGuardContexts, createTunnelPayload, businessScenarioOrder, businessScenarioFallbackIds,
    businessSelectedScenarioIds, orderedBusinessScenarios, selectedBusinessScenarios, wireGuardBusinessScenarioIds, orderedWireGuardBusinessScenarios,
    wireGuardBusinessScenarios, createBusinessScenarioContent, patchBusinessRunScenarioSelection, patchBusinessInterface, addBusinessInterface,
    openBusinessInterfaceEditor, saveBusinessInterfaceEditor, updateBusinessExtractor, addBusinessExtractor, removeBusinessInterface,
    patchBusinessScenario, normalizeBusinessStepWeights, updateBusinessScenarioInterfaces, updateBusinessScenarioMode, updateBusinessScenarioStepWeight,
    businessStepWeightTotal, addBusinessScenario, removeBusinessScenario, readBusinessContext, latestControlContextPath,
    resolveBusinessDebugContext, createBusinessPayload, debugBusinessInterface,
  };
}

export type AppShellJmxV5SetupControllerValue = ReturnType<typeof useAppShellJmxV5SetupController>;
