import type { ReactNode } from "react";
import type { Dayjs } from "dayjs";
import type { AppModel, BusinessInterface, BusinessScenario, BusinessScenarioStep, InterfaceTemplate, ReadyDiagnosticsSummary, RealBusinessFlowNode, RealBusinessFlowScope, RealBusinessJourneyConfig, RealBusinessScenario, RealBusinessScenarioStep, ResultRow, ScenarioModel, ScenarioStep, WireGuardKeyStrategy } from "./types";
import type { JmxImportPreview } from "./jmx_import_v2";
import type { Agent, CategrafDeployment } from "./managerClient";
import type { BusinessReportData, ControlTrendReportPoint, ReportDomain, ReportMeta, ReportMetricMappingRow, ReportScope, WireGuardClientAuditReportRow, WireGuardClientsReportData } from "./reportExport";
import type { LayeredResultRow } from "./resultGrouper";
import type { SummaryFile } from "./resultParser";
import type { RunHistoryRecord, TrendPoint } from "./runHistory";
import type { BusinessExecutionJob, ExecutionJob, RunPhase, TunnelExecutionJob, WireGuardClientsExecutionJob } from "./runJob";
import type { ControlLoadPhase } from "./scenarioBuilder";
import type { TunnelSampleRecord, TunnelSummary } from "./tunnelResult";
import type { ScenarioAssignment, UnifiedLoadPlan, UnifiedLoadStage } from "./loadModel";
import type { BusinessTrendPoint } from "./businessResult";
import type { WorkloadPlan } from "./workloadPlan";
import type { MonitoringConfig, MonitoringNodeConfig, MonitoringSnapshot, MonitoringSource } from "./monitoringTypes";
import type { ViewKey, MonitoringRunEntry, NavKey, ResultSubView, SpecialtyReportDomain, RunDomain, ControlWorkStep, BusinessWorkStep, ClientWorkStep, TunnelWorkStep, CompositeWorkStep, AssetMode, BuildInfo, RemoteStartResponse, RemoteStatusResponse, RemoteJobFileResponse, DebugResult, BusinessDebugResult, BusinessLoadPhase, ReadinessRow, TunnelSampleRow, WireGuardClientHealthRow, DebugStepView, SSHAgentForm, RealBusinessAssetKind, RealBusinessFlowAssetOption, WireGuardContextStats, HistoryCompareRow, CsvShardInfo } from "./AppShellJmxV5Controller";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import { ControlResultView } from "./ControlResultView";
import { StabilityVerificationResult } from "./StabilityVerificationResult";
import { stabilityGroupCards } from "./stabilityVerification";

/** 历史表的时间列：完整时间放 tooltip，单元格只留「月-日 时:分」，避免 170px 里塞年份和秒。 */
function historyStamp(value: string): string {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return value || "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function AppShellJmxV5ContentC() {
  const {
    APP_VERSION_LABEL,
    ActionBar,
    Alert,
    ApartmentOutlined,
    ApiOutlined,
    AutoGrid,
    AutoHuntingCard,
    BUILTIN_VARIABLES,
    BUSINESS_CONTENT_TYPE_OPTIONS,
    BarChartOutlined,
    Button,
    CLIENT_ACTION_OPTIONS,
    CLIENT_BUSINESS_PARALLELISM_DEFAULT,
    CLIENT_BUSINESS_PARALLELISM_MAX,
    CONTROL_DEBUG_FALLBACK_CSV,
    CSV_CACHE_KEY,
    CapacityPlannerCard,
    Card,
    Checkbox,
    ClearOutlined,
    CloudServerOutlined,
    Collapse,
    Content,
    EmptyGuide,
    DEFAULT_PUBLIC_KEY,
    DEFAULT_SEED_ADMIN_BASE_URL,
    DEFAULT_USERS_CSV_PATH,
    DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
    DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC,
    DatabaseOutlined,
    DatePicker,
    DesktopOutlined,
    Dropdown,
    EXPECTED_AGENT_VERSION,
    FLOW_BRANCH_KEY_PREFIX,
    FLOW_NODE_KIND_LABELS,
    FLOW_NODE_KIND_OPTIONS,
    FLOW_SCOPE_LABELS,
    FLOW_SCOPE_OPTIONS,
    Field,
    FieldGrid,
    FileTextOutlined,
    FlowConfigEditor,
    FundProjectionScreenOutlined,
    HISTORY_BASELINE_KEY,
    HelpTip,
    HistoryOutlined,
    Input,
    InputNumber,
    KernelDiagnosticsCard,
    KeyValueList,
    Layout,
    LoadPlanEditor,
    MONITORING_STATE_LABELS,
    Menu,
    MetricGrid,
    MetricTile,
    Modal,
    MonitorOutlined,
    Popconfirm,
    Progress,
    REAL_BUSINESS_ACTION_LABELS,
    REAL_BUSINESS_ACTION_OPTIONS,
    REAL_BUSINESS_DEFAULT_INPUTS,
    REAL_BUSINESS_DEFAULT_OUTPUTS,
    REAL_BUSINESS_FAILURE_POLICY_OPTIONS,
    REAL_BUSINESS_INITIAL_VARS,
    REAL_BUSINESS_JOURNEY_MODE_OPTIONS,
    REAL_BUSINESS_PHASE_OPTIONS,
    REAL_BUSINESS_RETRY_BACKOFF_OPTIONS,
    REAL_BUSINESS_RUN_MODE_OPTIONS,
    REAL_BUSINESS_STEP_TYPE_LABELS,
    REAL_BUSINESS_STEP_TYPE_OPTIONS,
    RUNTIME_STATUS_LABELS,
    Radio,
    ReactECharts,
    ReloadOutlined,
    Resizable,
    ResourceCorrelationPanel,
    RocketOutlined,
    RunDomainLabel,
    SEED_AUTH_TIME_FORMAT,
    Section,
    SectionTitle,
    Segmented,
    Select,
    Sider,
    Space,
    Stack,
    Steps,
    StopOutlined,
    Switch,
    Table,
    Tabs,
    Tag,
    Text,
    ThunderboltOutlined,
    Title,
    Toolbar,
    Tooltip,
    Tree,
    Typography,
    WIREGUARD_CONTEXT_MAX_AGE_MS,
    WorkloadSceneEditor,
    actionCol,
    activeEnvironment,
    activeHistoryId,
    activeHistoryIdRef,
    activeRealBusinessJourney,
    activeRealBusinessScenario,
    activeResultDomain,
    activeScenario,
    addBusinessExtractor,
    addBusinessInterface,
    addBusinessScenario,
    addEditingExtractor,
    addRealBusinessBranchAction,
    addRealBusinessBranchAsset,
    addRealBusinessFlowAsset,
    addRealBusinessFlowNode,
    addRealBusinessRandomBranch,
    addRealBusinessScenario,
    addRealBusinessStep,
    addStepToScenario,
    addVariableBinding,
    agentBaseUrl,
    agentBuildRevisionLabel,
    agentCanCollect,
    agentCategrafOptionLabel,
    agentDisplayName,
    agentFetchInFlightRef,
    agentHostName,
    agentListLoadedRef,
    agentLoadPlan,
    agentLoadPlanDurationSec,
    agentName,
    agentPolicyLabels,
    agentPolicyRoles,
    agentPolicySaving,
    agentPolicyTarget,
    agentResourceText,
    agentStatusTag,
    agentTimerRef,
    agentToken,
    agentUpdateState,
    agentVersionAtLeast,
    agentVersionState,
    agentWeights,
    agents,
    agentsRefreshing,
    aggregateTunnelTransfer,
    analyzeRealBusinessScenarioDependencies,
    analyzeStepConfig,
    appendBusinessTrendPoint,
    appendCompositeLog,
    appendExecLog,
    appendFlowNode,
    appendTrendPoint,
    applyEnvironmentToExecution,
    applyEnvironmentToSeedData,
    applyImport,
    applyMergedSummary,
    applyMixedScenarioResults,
    applySeedUsersToEnvironment,
    applyWorkloadPlan,
    assetMode,
    attachJourneyDebugFiles,
    autoBusinessStartedRef,
    autoLoadControlContextContent,
    balancedRealBusinessAssignments,
    bindingSource,
    bindingTarget,
    buildBusinessInterfaceDebugScenarioContent,
    buildBusinessLoadPhases,
    buildBusinessReportData,
    buildBusinessTrendPoint,
    buildCompositeScenarioContent,
    buildControlLoadPhasesPreview,
    buildControlTrendReportData,
    buildCsvContentShards,
    buildCsvReport,
    buildCurrentHtmlReport,
    buildCurrentReportInput,
    buildCurrentReportMeta,
    buildDebugScenarioContent,
    buildHistoryCompareCsv,
    buildHistoryCompareMarkdown,
    buildHistoryCompareRow,
    buildHistoryReportInput,
    buildHtmlReport,
    buildInfo,
    buildJsonReport,
    buildMarkdownReport,
    buildProjectTemplate,
    buildResultNodes,
    buildScenarioContent,
    buildScenarioInterfaceResultTree,
    buildTrendPoint,
    buildTunnelSampleRows,
    buildWireGuardClientsReportData,
    businessAgentRows,
    businessAgentSummaryRows,
    businessAutoStoppedRef,
    businessContextGenerating,
    businessContextInputRef,
    businessCurrentPhase,
    businessDebugContextIds,
    businessDebugContextOptions,
    businessDebugLoading,
    businessDebugResult,
    businessDebugTarget,
    businessErrorRankingRows,
    businessFailureDetails,
    businessFailureRows,
    businessGroupRows,
    businessHeadersForContentType,
    businessInterfaceModalOpen,
    businessInterfaceRows,
    businessJobApiPath,
    businessJobId,
    businessJobs,
    businessJobsRef,
    businessLatencyTrendChartOption,
    businessLiveObservation,
    businessLoadPhasesPreview,
    businessLoadPlan,
    businessLoadTotalDuration,
    businessLog,
    businessMissingVarHint,
    businessOverview,
    businessOverviewData,
    businessPhase,
    businessPhaseRows,
    businessPollTimerRef,
    businessResultMatchesSubView,
    businessResultSourceDomain,
    businessResultSuggestions,
    businessRunGenerationRef,
    businessRunning,
    businessScenarioFallbackIds,
    businessScenarioOptions,
    businessScenarioOrder,
    businessScenarioRows,
    businessSelectedScenarioIds,
    businessStepAssetOutputVars,
    businessStepWeightTotal,
    businessStopRequestedRef,
    businessSummaryRaw,
    businessThreeStageInvalid,
    businessThreeStageMaxConcurrency,
    businessThroughputChartOption,
    businessTiming,
    businessTrafficTrendChartOption,
    businessTrendDisplayRows,
    businessTrendPoints,
    businessTrendPointsRef,
    businessVariableFlowRows,
    businessVariableFlowScenarioId,
    businessWorkStep,
    capabilityTag,
    categrafDeployments,
    categrafReceiverEndpoint,
    categrafReceiverUrlForCoordinator,
    changeRealBusinessStepType,
    checkDesktopDeliveryReadiness,
    clampPercent,
    cleanupWireGuardClients,
    clearFinalPullTimers,
    clearHistoryBaseline,
    clearMonitoringLocalState,
    clearMonitoringRuntime,
    clearRealBusinessFlow,
    clearUploadedCsvCache,
    clientAuditFilter,
    clientBusinessIntervalSec,
    clientBusinessParallelism,
    clientBusinessValidationRounds,
    clientExecutionCount,
    clientPoolExecutionLimit,
    clientTokenRefreshSec,
    clientWorkStep,
    closeStepConfig,
    collectUpstreamVariables,
    compactMixedFailureSamples,
    compileRealBusinessJourneySteps,
    completionNoticeRef,
    compositeLog,
    compositePhase,
    compositeRunning,
    compositeRunningRef,
    compositeWorkStep,
    configuredCategrafAgentIds,
    configuredClientCount,
    confirmStartWithReadiness,
    connectSSHAgent,
    connectSSHManagedAgent,
    constrainMonitoringSnapshot,
    constrainWorkloadAcceptance,
    contextPathFromControlJobs,
    controlCsvRequiredFields,
    controlDebugTarget,
    controlFailureSamples,
    controlFailureTotal,
    controlInterfacePageSize,
    controlLibraryVariableFlowRows,
    controlLiveObservation,
    controlLoadPlan,
    controlLoadTotalDuration,
    controlResultColumnWidths,
    controlResultMatchesSubView,
    controlScenarioOptions,
    controlScenarioOutputVars,
    controlSelectedScenarioIds,
    controlStageRows,
    controlStepAssetOutputVars,
    controlStopRequestedRef,
    controlThreeStageInvalid,
    controlThreeStageMaxConcurrency,
    controlTrendPoints,
    controlVariableFlowRowsFor,
    controlVariableFlowScenarioId,
    controlWorkStep,
    convertRealBusinessStepsToFlow,
    copyInstallCommand,
    copyMarkdownReport,
    copyTunnelClientLog,
    createBusinessPayload,
    createBusinessScenarioContent,
    createEmptyRealBusinessFlow,
    createInterfaceTemplate,
    createMixedJourneyPayload,
    createOnlineCapacityFlow,
    createRunPayload,
    createScenario,
    createSeedLoaderConfig,
    createTunnelPayload,
    createWireGuardRunFields,
    csvCell,
    csvContent,
    csvInputRef,
    csvInputSummary,
    csvInspection,
    csvName,
    csvPathForAgentTarget,
    csvPathPreview,
    csvSource,
    csvUsernameFromLine,
    csvVariableNames,
    currentReportDomain,
    currentReportDomainLabel,
    currentResultTaskLabel,
    dataTable,
    dayjs,
    debugBusinessInterface,
    debugLoading,
    debugPayloadForDisplay,
    debugResult,
    debugTemplate,
    defaultRealBusinessJourney,
    defaultUnifiedLoadPlan,
    deleteAgent,
    deleteAgentById,
    deleteManagerHistory,
    deleteRealBusinessFlowNode,
    deleteRealBusinessScenario,
    deleteRunHistory,
    deleteScenario,
    deleteScenarioById,
    deltaNumber,
    deployAgent,
    deployForm,
    deployLoading,
    deployModalOpen,
    deployOfficialCategraf,
    diagnoseAgent,
    directBusinessJobs,
    directBusinessPhase,
    directBusinessRunning,
    disconnectSSHAgent,
    disconnectSSHManagedAgent,
    displayPath,
    downloadText,
    duplicateRealBusinessScenario,
    editAgentToken,
    editingBusinessFlowScenarioId,
    editingBusinessInterface,
    editingControlFlowScenarioId,
    editingStepAnalysis,
    editingStepDraft,
    editingStepIndex,
    editingStepRefs,
    editingStepTemplate,
    editingTemplate,
    effectiveBusinessScenarioSteps,
    effectiveControlScenarioSteps,
    effectivePlanScenarioIds,
    effectiveRealBusinessInputs,
    effectiveRealBusinessLoadMode,
    effectiveRealBusinessOutputs,
    effectiveRealBusinessOutputsWithAssets,
    effectiveRealBusinessSteps,
    elapsedSec,
    enabledRealBusinessScenarios,
    ensureDesktopLocalServices,
    ensureLocalAgent,
    ensureManagedLocalAgent,
    ensureMonitoringForWorkload,
    environmentController,
    equalScenarioAssignments,
    evaluateBusinessAutoStop,
    evaluateControlAutoStop,
    execLog,
    executedControlScenarioIds,
    executionJobs,
    executionJobsRef,
    executionReadinessRows,
    explainAgentProxyError,
    explainBusinessError,
    exportCsvReport,
    exportHistoryCompareCsv,
    exportHistoryCompareMarkdown,
    exportHistoryHtmlReport,
    exportHtmlReport,
    exportJsonReport,
    exportMarkdownReport,
    exportProject,
    extractBusinessTargetHosts,
    extractCsvDeviceFingerprints,
    extractTemplateRefs,
    failureDetails,
    fetchAgentHealth,
    fetchAgents,
    fetchBundleInfo,
    fetchControlContextContent,
    fetchOfficialCategrafStatus,
    fileNameFromPath,
    filteredHistory,
    filteredWireGuardAuditRows,
    finalPullTimersRef,
    finalizeMonitoringForWorkload,
    findFlowNode,
    fixedNumber,
    flowBranchTreeKey,
    flowExpandableNodeIDs,
    flowNodeKeepsSelection,
    flowScopeLabel,
    flowTreeData,
    focusScenarioStepFromResult,
    focusTemplateFromResult,
    formatAgentRequestError,
    formatByteVolume,
    formatCompactCount,
    formatDurationSec,
    formatEditingTemplateBody,
    formatExactCount,
    formatJobAgentName,
    formatSeedAuthTime,
    formatTunnelRate,
    generateBusinessContextOnce,
    generateWireGuardContexts,
    generatedClientPoolCount,
    getCachedCsv,
    getEffectiveCsvInput,
    getStepConfigAnalysis,
    guardWireGuardLoadCompletion,
    handleWireGuardContextScenarioChange,
    hasExportableData,
    hasRealBusinessAgentCapability,
    hasRealBusinessEvidence,
    hasRealBusinessResult,
    history,
    historyAgentLabels,
    historyBaselineId,
    historyBaselineRecord,
    historyBaselineRow,
    historyCompareDomain,
    historyCompareIds,
    historyCompareMetricColumns,
    historyCompareRecords,
    historyCompareRows,
    historyCompareSuggestions,
    historyDomainFilter,
    historyKeyword,
    historyModeFilter,
    historyOverview,
    historyRangeFilter,
    historySampleCount,
    historySource,
    historyStatusFilter,
    historyTunnelMetrics,
    historyWireGuardCounts,
    hydrateControlTrendFromTimeline,
    hydrateWireGuardBusinessHistory,
    inferBindingsForTemplate,
    inferBusinessContentType,
    inferControlActionFromAsset,
    inferCurrentStepBindings,
    initializeMonitoringLocalState,
    insertFlowNodeAfter,
    inspectCsvContent,
    isLocalAgentTarget,
    isMonitoringTerminalState,
    isTerminalJobStatus,
    isTransientAgentPollingError,
    jmxInputRef,
    jobsTimingTile,
    journeyModeFor,
    jumpToReadinessTarget,
    knownAgentForCategrafReceiver,
    lastExecutionStatusKeyRef,
    lastTunnelStatusKeyRef,
    lastTunnelSummaryKeyRef,
    lastWireGuardClientsLogKeyRef,
    latencyPercentileText,
    latencyText,
    latestControlContextPath,
    layeredRows,
    listAgents,
    listManagerHistory,
    listRunHistory,
    liveClockTick,
    loadCsvCache,
    loadModel,
    loadPhasesPreview,
    loadSummary,
    managerBase,
    markdownCell,
    markdownTable,
    maxPhaseConcurrency,
    mergeBusinessSummaries,
    mergeControlTrendSeries,
    mergeMonitoringSnapshot,
    mergeSummaries,
    mergeWireGuardContextContents,
    message,
    migrateLegacyWorkloadPlan,
    mixedBusinessConclusion,
    mixedBusinessSuggestions,
    mixedFailureAttributionRows,
    mixedFailureEvidenceRows,
    mixedFailureTopRows,
    mixedJobErrorDetail,
    mixedLoadStageRows,
    mixedLogDetailMode,
    mixedPrimaryBottleneck,
    mixedReadyDiagnostics,
    mixedStageRows,
    mixedThresholdRows,
    model,
    monitoringAgentBaseUrl,
    monitoringAutoManagedRef,
    monitoringCoordinator,
    monitoringForDomain,
    monitoringHistorySnapshot,
    monitoringHistorySummary,
    monitoringLoading,
    monitoringNodeSource,
    monitoringPollInFlightRef,
    monitoringRunId,
    monitoringRunSource,
    monitoringRuns,
    monitoringRunsError,
    monitoringRunsLoading,
    monitoringRuntimeRef,
    monitoringSawWorkloadRef,
    monitoringServiceNodes,
    monitoringServiceOptions,
    monitoringSnapshot,
    monitoringSnapshotRef,
    monitoringStartPromiseRef,
    monitoringStartTimerRef,
    monitoringStateTag,
    monitoringVerification,
    monitoringWorkloadActiveRef,
    move,
    moveFlowNode,
    moveRealBusinessFlowNode,
    nameCol,
    newRealBusinessAssetStep,
    newRealBusinessStep,
    newSSHAgentForm,
    newScenarioName,
    newStepTemplateId,
    nextFlowNodeID,
    normalizeBusinessP95ForDisplay,
    normalizeBusinessStepWeights,
    normalizeImported,
    normalizeLegacyAgentLabel,
    normalizePrecheckConcurrency,
    normalizeRealBusinessJourney,
    normalizeRealBusinessStepForType,
    normalizeTunnelSummary,
    normalizeUnifiedLoadPlan,
    normalizeWireGuardAllowedIp,
    normalizedBusinessNodes,
    normalizedMonitoringNodes,
    numCol,
    openAgentPolicy,
    openBusinessInterfaceEditor,
    openSpecialtyReport,
    openStepConfig,
    orderedBusinessScenarios,
    orderedWireGuardBusinessScenarios,
    overallRow,
    parseControlTimelineCsv,
    parseCsvLine,
    parseDebugLogs,
    parseJmxPreviewV2,
    parseObjectText,
    parseSeedAuthTime,
    parseSummaryObject,
    partitionPlanForAgents,
    patchAgentWeight,
    patchBusinessInterface,
    patchBusinessLoadPlan,
    patchBusinessRunScenarioSelection,
    patchBusinessScenario,
    patchBusinessStage,
    patchBusinessStageDuration,
    patchBusinessThreeStagePhase,
    patchControlLoadPlan,
    patchControlRunScenarioSelection,
    patchControlStage,
    patchControlStageDuration,
    patchControlThreeStagePhase,
    patchEnvironment,
    patchInterfaceTemplate,
    patchMixedScenario,
    patchMixedThresholds,
    patchModel,
    patchRealBusiness,
    patchRealBusinessAssignment,
    patchRealBusinessJourney,
    patchRealBusinessLoadPlan,
    patchRealBusinessRandomBranch,
    patchRealBusinessScenario,
    patchRealBusinessStep,
    patchRealBusinessUnifiedLoadPlan,
    patchSSHAgentForm,
    patchScenario,
    patchSeedData,
    patchSelectedRealBusinessFlowNode,
    patchWireGuardAgentWeight,
    patchWireGuardClientBusiness,
    percentileValue,
    persistHistoryRecord,
    phaseFromAllJobs,
    phaseFromJobs,
    phaseFromJobsDuringPoll,
    planDurationSec,
    planPeakConcurrency,
    pollBusinessJobs,
    pollExecutionJobs,
    pollSeedJob,
    pollTimerRef,
    pollTunnelJobs,
    pollWireGuardClientsJobs,
    pollWireGuardObserveJobs,
    pressureTestAgents,
    preview,
    previewFileName,
    previewHtmlReport,
    primaryRealBusinessScenario,
    printHtmlReport,
    probeAgentOnline,
    proxyAgent,
    proxyAgentRequest,
    publicMonitoringNodes,
    readBusinessContext,
    readCsvForRemote,
    readDesktopCsvPreview,
    readJmx,
    realBusinessAcceptanceConclusion,
    realBusinessActionHasEvidence,
    realBusinessAgentPlanRows,
    realBusinessAgentResultRows,
    realBusinessAllocationMode,
    realBusinessAssetOptionKey,
    realBusinessAssetOutputVars,
    realBusinessAssignmentRows,
    realBusinessBehaviorPreviewRows,
    realBusinessBottleneckChartOption,
    realBusinessCapacityConclusionRows,
    realBusinessCapacityModel,
    realBusinessDeadlineBudget,
    realBusinessDependencyIssues,
    realBusinessFlowAssetMap,
    realBusinessFlowAssetOptions,
    realBusinessJourneyDebugRows,
    realBusinessJourneyFor,
    realBusinessLiveObservation,
    realBusinessLoadIssues,
    realBusinessMetricRows,
    realBusinessPeakConcurrency,
    realBusinessPhaseOptionsForStep,
    realBusinessPlanSummary,
    realBusinessPlannedDurationSec,
    realBusinessPopulationPreviewRows,
    realBusinessReadinessRows,
    realBusinessReadyDiagnostics,
    realBusinessReportScenarioPlanRows,
    realBusinessReportStagePlanRows,
    realBusinessScenarioAttributionChartOption,
    realBusinessScenarioMetricRows,
    realBusinessScenarioMetrics,
    realBusinessScenarioResultRows,
    realBusinessSelectedScenarioRows,
    realBusinessSelectedScenarios,
    realBusinessStageCapacityChartOption,
    realBusinessStageForAction,
    realBusinessStageQualityChartOption,
    realBusinessStepOutputOptions,
    realBusinessStepTypeColor,
    realBusinessTiming,
    realBusinessUnifiedLoadPlan,
    realBusinessWorkloadPlan,
    realBusinessWorkloadScenarios,
    recoverReverseAgentConnection,
    refreshAgents,
    refreshHistory,
    refreshMonitoringRun,
    refreshMonitoringRuns,
    registerAgent,
    relocateFlowNode,
    remoteJobFailureDetail,
    remoteJobId,
    remoteStatus,
    removeBusinessInterface,
    removeBusinessScenario,
    removeEditingExtractor,
    removeFlowNode,
    removeHistoryRecord,
    removeInterfaceTemplate,
    removeStep,
    renameAgent,
    renderAgentAssignmentCard,
    renderMonitoringServicePicker,
    renderReadinessAction,
    renderSSHManagedAgentPanel,
    renderStageScenarioPicker,
    replaceRealBusinessStep,
    reportBusinessUrl,
    reportCoverageRows,
    reportDomainFromHistoryRecord,
    reportDomainFromResultSubView,
    reportDomainOptions,
    reportDomainSelection,
    reportFileStem,
    reportOverview,
    reportPlanSuggestions,
    reportPreviewHtml,
    reportReadyCount,
    reportScope,
    reportWireGuardClientRows,
    requestUrlFromFailureSample,
    resetReverseAgentCredential,
    resolveBusinessDebugContext,
    resolveExecutionTargets,
    resolveReportMonitoringSnapshot,
    resolveResultLinks,
    resolveSeedExecutionTarget,
    resolvedCategrafReceiverUrl,
    restoreHistoryRecord,
    resultColumns,
    resultFocusLabel,
    resultNavKeyBySubView,
    resultScenarioEnabled,
    resultScenarioIds,
    resultSource,
    resultSubView,
    resultSubViewByNavKey,
    roundNumber,
    rows,
    runAssessment,
    runDomain,
    runEnabled,
    runOrder,
    runPhase,
    runRows,
    runRuntimeCheck,
    running,
    runtimeCheckLoading,
    runtimeStatusTag,
    safeUrlHostname,
    saveAgentDisplayName,
    saveAgentPolicy,
    saveBusinessInterfaceEditor,
    saveManualAgent,
    saveModel,
    saveRunHistory,
    saveStepConfig,
    saveTemplate,
    scenarioNames,
    scheduleFinalResultPulls,
    sdpPerfLogo,
    secondsBetween,
    seedAgentBaseUrl,
    seedError,
    seedJobId,
    seedLog,
    seedOutputDir,
    seedPhase,
    seedPlanPreview,
    seedPollTimerRef,
    seedRunning,
    seedSummaryRaw,
    seedSummaryUsersCsv,
    selectedAgentIds,
    selectedAgents,
    selectedBusinessScenarios,
    selectedBusinessVariableFlowScenario,
    selectedControlVariableFlowScenario,
    selectedMixedBusinessScenarios,
    selectedMonitoringNodeIds,
    selectedNavKey,
    selectedRealBusinessFlowNode,
    selectedReportDomainOption,
    selectedVisibleAgentIds,
    selectedWeightTotal,
    semanticVersionAtLeast,
    setActiveHistoryId,
    setAgentBaseUrl,
    setAgentName,
    setAgentPolicyLabels,
    setAgentPolicyRoles,
    setAgentPolicySaving,
    setAgentPolicyTarget,
    setAgentToken,
    setAgents,
    setAgentsRefreshing,
    setAssetMode,
    setBindingSource,
    setBindingTarget,
    setBuildInfo,
    setBusinessContextGenerating,
    setBusinessDebugContextIds,
    setBusinessDebugLoading,
    setBusinessDebugResult,
    setBusinessDebugTarget,
    setBusinessInterfaceModalOpen,
    setBusinessJobId,
    setBusinessJobs,
    setBusinessLog,
    setBusinessPhase,
    setBusinessRunning,
    setBusinessSummaryRaw,
    setBusinessTrendPoints,
    setBusinessVariableFlowScenarioId,
    setBusinessWorkStep,
    setCategrafDeployments,
    setClientAuditFilter,
    setClientWorkStep,
    setCompositeLog,
    setCompositePhase,
    setCompositeRunning,
    setCompositeWorkStep,
    setControlDebugTarget,
    setControlInterfacePageSize,
    setControlResultColumnWidths,
    setControlVariableFlowScenarioId,
    setControlWorkStep,
    setCsvContent,
    setCsvName,
    setCsvPathPreview,
    setCsvSource,
    setDebugLoading,
    setDebugResult,
    setDeployForm,
    setDeployLoading,
    setDeployModalOpen,
    setEditingBusinessFlowScenarioId,
    setEditingBusinessInterface,
    setEditingControlFlowScenarioId,
    setEditingStepDraft,
    setEditingStepIndex,
    setEditingTemplate,
    setElapsedSec,
    setExecLog,
    setExecutedControlScenarioIds,
    setExecutionJobs,
    setHistory,
    setHistoryBaseline,
    setHistoryBaselineId,
    setHistoryCompareIds,
    setHistoryDomainFilter,
    setHistoryKeyword,
    setHistoryModeFilter,
    setHistoryRangeFilter,
    setHistorySource,
    setHistoryStatusFilter,
    setLiveClockTick,
    setMixedLogDetailMode,
    setModel,
    setMonitoringAgentBaseUrl,
    setMonitoringLoading,
    setMonitoringRunId,
    setMonitoringRuns,
    setMonitoringRunsError,
    setMonitoringRunsLoading,
    setMonitoringSnapshot,
    setMonitoringVerification,
    setNewScenarioName,
    setNewStepTemplateId,
    setPreview,
    setPreviewFileName,
    setRemoteJobId,
    setRemoteStatus,
    setReportDomainSelection,
    setReportPreviewHtml,
    setReportScope,
    setResultFocusLabel,
    setResultSource,
    setResultSubView,
    setRows,
    setRunAssessment,
    setRunDomain,
    setRunEnabled,
    setRunOrder,
    setRunPhase,
    setRunning,
    setRuntimeCheckLoading,
    setSeedAgentBaseUrl,
    setSeedError,
    setSeedJobId,
    setSeedLog,
    setSeedOutputDir,
    setSeedPhase,
    setSeedRunning,
    setSeedSummaryRaw,
    setSelectedRealBusinessFlowNode,
    setShowTunnelResourceTrends,
    setSshAgentForms,
    setSshAgentLoading,
    setSshManagedEnabled,
    setStepConfigOpen,
    setSummaryRaw,
    setTargetDuration,
    setTemplateModalOpen,
    setTrendPoints,
    setTunnelJobs,
    setTunnelLog,
    setTunnelPhase,
    setTunnelRunning,
    setTunnelSamples,
    setTunnelSummaries,
    setTunnelWorkStep,
    setView,
    setWireGuardClientEvidenceRows,
    setWireGuardClientPagination,
    setWireGuardClientsJobs,
    setWireGuardClientsLog,
    setWireGuardClientsPhase,
    setWireGuardClientsRunning,
    setWireGuardContextGenerating,
    setWireGuardContextTarget,
    setWireGuardObserveJobs,
    setWireGuardObserveRunning,
    setWireGuardStormResult,
    setWireGuardStormRunning,
    shardWorkloadPlan,
    shortTime,
    showAgentRuntimeInfo,
    showCompletionNotice,
    showFailureContext,
    showInstallCommand,
    showTunnelResourceTrends,
    signedNumber,
    sleep,
    sliceWireGuardContextContent,
    splitConcurrency,
    splitConcurrencyExactly,
    splitWireGuardAllowedIps,
    splitWireGuardContextLines,
    sshAgentForms,
    sshAgentLoading,
    sshAgentPayload,
    sshManagedEnabled,
    stageScenarioAssignments,
    startBusinessTest,
    startCompositeScenario,
    startMonitoringRun,
    startRunMature,
    startSeedDataJob,
    startTunnelTest,
    startWireGuardClients,
    topUpWireGuardClients,
    startWireGuardClientsBusiness,
    startWireGuardObserve,
    stepConfigOpen,
    stopBusinessTest,
    stopCompositeScenario,
    stopMonitoringAtAgent,
    stopMonitoringRun,
    stopMonitoringTask,
    stopOfficialCategraf,
    stopOfficialCategrafByRun,
    stopRunMature,
    stopSeedDataJob,
    stopSeedPolling,
    stopTunnelServerJobs,
    stopTunnelTest,
    stopWireGuardClients,
    stopWireGuardObserve,
    stringifyPretty,
    summarizeJobTiming,
    summarizeWireGuardContextContent,
    summaryInputRef,
    summaryRaw,
    syncMixedScenarioFromRealBusiness,
    tagCol,
    targetDuration,
    templateById,
    templateModalOpen,
    testSSHAgent,
    testSSHManagedAgent,
    tokenKeepaliveRepresentativeError,
    trendDisplayRows,
    trendPoints,
    trendPointsRef,
    triggerWireGuardReconnectStorm,
    trimPolledLogs,
    tunnelAddressForAgent,
    tunnelChartProtocol,
    tunnelChartRows,
    tunnelClientLogJobs,
    tunnelDisplayRows,
    tunnelJobs,
    tunnelJobsRef,
    tunnelLog,
    tunnelLossChartOption,
    tunnelObservationRows,
    tunnelOverview,
    tunnelPhase,
    tunnelPollTimerRef,
    tunnelResultMatchesSubView,
    tunnelRunTokenRef,
    tunnelRunning,
    tunnelSampleTotals,
    tunnelSamples,
    tunnelSamplesRef,
    tunnelServerAgents,
    tunnelServerJobsRef,
    tunnelSummaries,
    tunnelTableRows,
    tunnelTcpReliabilityChartOption,
    tunnelTerminalHandledTokenRef,
    tunnelThroughputChartOption,
    tunnelTiming,
    tunnelWorkStep,
    uniqueRealBusinessVars,
    uniqueStrings,
    updateAgent,
    updateAgentAuthToken,
    updateAgentPolicy,
    updateBusinessExtractor,
    updateBusinessScenarioInterfaces,
    updateBusinessScenarioMode,
    updateBusinessScenarioStepWeight,
    updateControlScenarioInterfaces,
    updateEditingExtractor,
    updateEnvironmentCsvPath,
    updateFlowNode,
    updateMonitoringSnapshot,
    updateRealBusinessFlowJSON,
    updateRemoteAgent,
    updateRunCsvPath,
    updateRunHistory,
    updateSelectedAgentIds,
    updateWireGuardSelectedAgentIds,
    upsertManagerHistory,
    upstreamStepOptions,
    upstreamVariableOptions,
    useEffect,
    useMemo,
    useRef,
    useState,
    validateBusinessConfiguration,
    validateBusinessInterfaceUrl,
    validateRealBusinessFlow,
    validateSeedCleanup,
    validateSeedData,
    validateWireGuardContextContent,
    valueWithDelta,
    variableFlowRows,
    verifyMonitoringConfiguration,
    view,
    visibleRealBusinessUserStates,
    wireGuardAgentSelectionInitializedRef,
    wireGuardAgentWeights,
    wireGuardAuditReportRows,
		wireGuardAuditIssueRows,
    wireGuardAuditStats,
    wireGuardBusinessActive,
    wireGuardBusinessClientTotals,
    wireGuardBusinessConfiguredPlanSec,
    wireGuardBusinessJobs,
    wireGuardBusinessLatencyTrendChartOption,
    wireGuardBusinessLiveObservation,
    wireGuardBusinessOverviewData,
    wireGuardBusinessPhase,
    wireGuardBusinessResultRows,
    wireGuardBusinessScenarioIds,
    wireGuardBusinessScenarios,
    wireGuardBusinessTimingText,
    wireGuardCapacityLadderOverview,
    wireGuardCapacityLadderRows,
    wireGuardCapacityStepRows,
    wireGuardClientAgentCounts,
    wireGuardClientAgentPlan,
    wireGuardClientBusiness,
    wireGuardClientEvidenceRows,
    wireGuardClientHealthRows,
    wireGuardClientPagination,
    wireGuardClientReadyCount,
    wireGuardClientsJobs,
    wireGuardClientsJobsRef,
    wireGuardClientsLog,
    wireGuardClientsPhase,
    wireGuardClientsPollTimerRef,
    wireGuardClientsRunning,
    wireGuardContextAgeMinutes,
    wireGuardContextAgeMs,
    wireGuardContextGenerating,
    wireGuardContextScenario,
    wireGuardContextSourcePath,
    wireGuardContextStats,
    wireGuardContextTarget,
    wireGuardObserveAutoStartedRef,
    wireGuardObserveIntervals,
    wireGuardObserveJobs,
    wireGuardObservePollTimerRef,
    wireGuardObserveRunning,
    wireGuardSelectedAgentIds,
    wireGuardSelectedAgents,
    wireGuardSelectedWeightTotal,
    wireGuardStormResult,
    wireGuardStormRunning,
    wireGuardTokenKeepaliveTotals,
    wireGuardValue,
    workflowItems,
    workflowStepIndex,
    workflowTitle,
  } = useAppShellJmxV5Context();

  /**
   * 空结果页最容易卡住的地方不是「没数据」，而是「知道该看哪条历史却翻不到」。
   * 这里按当前结果子页的专项取最近 5 条可恢复任务，让空页本身就能一键打开同专项结果。
   */
  const recentHistoryForSubView = (subView: ResultSubView, limit = 5) => {
    const domainOf = (record: RunHistoryRecord) =>
      record.domain || ((record.businessJobs || []).length ? "business" : (record.wireGuardClientsJobs || []).length ? "wireguard" : (record.tunnelJobs || []).length ? "tunnel" : "control");
    const target = subView === "scenario" ? "composite" : subView;
    return filteredHistory.filter((record) => domainOf(record) === target).slice(0, limit);
  };

  const renderRecentHistory = (subView: ResultSubView) => {
    const records = recentHistoryForSubView(subView);
    if (!records.length) {
      // 历史里确实没有同专项任务时也要说清楚，否则用户会以为这块没加载出来。
      return (
        <div className="ui-empty-guide-recent">
          <span className="ui-empty-guide-preview-label">最近同专项任务</span>
          <div className="ui-empty-guide-recent-empty">
            历史里还没有这个专项的任务。完成一次上面的测试后，这里会列出可直接恢复的记录。
          </div>
        </div>
      );
    }
    return (
      <div className="ui-empty-guide-recent">
        <span className="ui-empty-guide-preview-label">最近同专项任务</span>
        <div className="ui-empty-guide-recent-list">
          {records.map((record) => (
            <button
              type="button"
              className="ui-empty-guide-recent-item"
              key={record.id}
              onClick={() => restoreHistoryRecord(record)}
              title="恢复这条任务，并直接在本页查看结果"
            >
              <span className="ui-empty-guide-recent-name">{record.name || record.id}</span>
              <span className="ui-empty-guide-recent-meta">
                {runtimeStatusTag(record.status)}
                <span>{record.startedAt ? new Date(record.startedAt).toLocaleString() : "-"}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  };

  return (
    <>
{view === "result" && (
            <Card
              bordered={false}
              title={resultSubView === "control" ? undefined : (
                <SectionTitle
                  title={
                    resultSubView === "business" ? "业务层结果" :
                    resultSubView === "wireguard" ? "客户端业务结果" :
                    resultSubView === "tunnel" ? "隧道链路结果" :
                    "真实业务场景结果"
                  }
                  help="结果页已拆分为左侧子菜单。真实业务场景用于业务容量结论；控制层、业务层和网络链路用于专项诊断。"
                />
              )}
              extra={
                <Space size={8}>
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
                  <Button onClick={() => { setReportScope("specialty"); setReportDomainSelection(reportDomainFromResultSubView(resultSubView)); setView("report"); }}>
                    导出当前专项报告
                  </Button>
                </Space>
              }
            >
              <Stack gap="md">
              <Toolbar dense>
                <Text type="secondary">来源: {currentResultTaskLabel}</Text>
                {/* 未关联时不再重复一遍：页内 ResourceCorrelationPanel 已经说明了缺什么、怎么补。 */}
                {monitoringSnapshot ? (
                  <Tag color={monitoringSnapshot.state === "completed" ? "green" : monitoringSnapshot.state === "partial" ? "gold" : monitoringSnapshot.state === "failed" ? "red" : "default"} icon={<MonitorOutlined />}>
                    {`资源监控 ${monitoringSnapshot.state} · ${monitoringSnapshot.coverage.reporting}/${monitoringSnapshot.coverage.expected} 节点`}
                  </Tag>
                ) : null}
                <HelpTip title="当前来源表示页面正在展示的任务或导入数据。切换左侧结果子菜单不会改变数据来源，只改变分析视角。" />
              </Toolbar>

              {resultSubView === "scenario" ? (
                stabilityGroupCards(summaryRaw || {}).length ? (
                  <StabilityVerificationResult summary={summaryRaw || {}} />
                ) : (
                <Stack gap="md">
                  <ResourceCorrelationPanel title="真实业务场景" snapshot={monitoringForDomain("composite")} />
                  {mixedBusinessConclusion ? (
                    <>
                      <Section
                        title="业务容量结论"
                        extra={<Tag color={realBusinessAcceptanceConclusion?.status === "accepted" ? "green" : realBusinessAcceptanceConclusion?.status === "failed" ? "red" : "gold"}>{realBusinessAcceptanceConclusion?.status === "accepted" ? "通过" : realBusinessAcceptanceConclusion?.status === "failed" ? "未通过" : "无法判断"}</Tag>}
                      >
                        <MetricGrid minTileWidth={140}>
                          <MetricTile label="计划并发" value={mixedBusinessConclusion.configuredConcurrency} />
                          <MetricTile label="累计场景尝试" value={mixedBusinessConclusion.journeyAttempts} />
                          <MetricTile label="完成用户" value={mixedBusinessConclusion.completedUsers} tone="success" />
                          <MetricTile label="失败用户" value={mixedBusinessConclusion.failedUsers} tone={mixedBusinessConclusion.failedUsers > 0 ? "error" : "default"} />
                          <MetricTile label="在线有效峰值" value={mixedBusinessConclusion.onlineUsers} />
                          <MetricTile label="Ready 峰值" value={mixedBusinessConclusion.readyClients} />
                          <MetricTile label="业务请求" value={mixedBusinessConclusion.businessRequests} />
                          <MetricTile label="业务成功率" value={fixedNumber(mixedBusinessConclusion.businessSuccessRate * 100)} suffix="%" tone={mixedBusinessConclusion.businessSuccessRate >= 0.99 ? "success" : mixedBusinessConclusion.businessSuccessRate >= 0.9 ? "warning" : "error"} />
                          <MetricTile label="业务 TPS" value={fixedNumber(mixedBusinessConclusion.businessRps)} tone="brand" />
                          <MetricTile label="业务平均" value={fixedNumber(mixedBusinessConclusion.avgMs)} suffix="ms" />
                          <MetricTile label="业务 P95" value={latencyText(mixedBusinessConclusion.businessP95)} suffix={mixedBusinessConclusion.businessP95 > 0 ? "ms" : undefined} />
                          <MetricTile label="结论置信度" value={String(runAssessment?.confidence || "low")} />
                          <MetricTile label="计划时长" value={formatDurationSec(mixedBusinessConclusion.plannedSec)} />
                          <MetricTile label="实际耗时" value={formatDurationSec(mixedBusinessConclusion.elapsedSec)} />
                        </MetricGrid>
                      </Section>
                      {realBusinessScenarioMetricRows.length ? (
                        <Section title="业务场景性能">
                          <Table
                            {...dataTable()}
                            rowKey="scenarioId"
                            dataSource={realBusinessScenarioMetricRows}
                            columns={[
                              { title: "场景", dataIndex: "scenarioName" },
                              { title: "场景TPS", align: "right" as const, dataIndex: "scenarioTps", width: 110, render: (v: number) => fixedNumber(v) },
                              { title: "完成", dataIndex: "completed", width: 90 },
                              { title: "失败", align: "right" as const, dataIndex: "failed", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                              { title: "成功率", align: "right" as const, dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(Number(v || 0) * 100)}%` },
                              { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "P95(ms)", align: "right" as const, dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "P99(ms)", align: "right" as const, dataIndex: "p99Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
                            ]}
                          />
                        </Section>
                      ) : null}
                      {realBusinessReadyDiagnostics ? (
                        <Section
                          title="场景可信度"
                          extra={
                            <Tag color={realBusinessReadyDiagnostics.credibility.level === "trusted" ? "green" : realBusinessReadyDiagnostics.credibility.level === "review" ? "orange" : "red"}>
                              {realBusinessReadyDiagnostics.credibility.level === "trusted" ? "可信" : realBusinessReadyDiagnostics.credibility.level === "review" ? "需复核" : "不可信"}
                            </Tag>
                          }
                        >
                          <Stack gap="sm">
                            <MetricGrid minTileWidth={150}>
                              <MetricTile label="观测模式" value={realBusinessReadyDiagnostics.mode} />
                              <MetricTile label="Ready 成功" value={realBusinessReadyDiagnostics.total_ok} tone="success" />
                              <MetricTile label="Ready 失败" value={realBusinessReadyDiagnostics.total_fail} tone={realBusinessReadyDiagnostics.total_fail > 0 ? "error" : "default"} />
                              <MetricTile label="主要归因" value={realBusinessReadyDiagnostics.credibility.primary_domain || "-"} />
                            </MetricGrid>
                            {(realBusinessReadyDiagnostics.credibility.reasons || []).length ? (
                              <Stack gap="xs">
                                {(realBusinessReadyDiagnostics.credibility.reasons || []).map((reason) => <Text key={reason} type="secondary">{reason}</Text>)}
                              </Stack>
                            ) : null}
                            {realBusinessReadyDiagnostics.reason_top?.length ? (
                              <Table
                                {...dataTable()}
                                rowKey={(row) => `${row.stage}-${row.reason}`}
                                dataSource={realBusinessReadyDiagnostics.reason_top}
                                columns={[
                                  { title: "阶段", dataIndex: "stage", width: 150 },
                                  { title: "原因", dataIndex: "reason" },
                                  { title: "次数", align: "right" as const, dataIndex: "count", width: 90 }
                                ]}
                              />
                            ) : null}
                          </Stack>
                        </Section>
                      ) : null}
                      {realBusinessAcceptanceConclusion ? (
                        <Section
                          title="真实业务验收结论"
                          extra={<Tag color={realBusinessAcceptanceConclusion.status === "accepted" ? "green" : realBusinessAcceptanceConclusion.status === "failed" ? "red" : "gold"}>{realBusinessAcceptanceConclusion.status === "accepted" ? "可作为候选容量" : realBusinessAcceptanceConclusion.status === "failed" ? "未达到目标" : "无法判断"}</Tag>}
                        >
                          <Stack gap="sm">
                            <Alert
                              type={realBusinessAcceptanceConclusion.status === "accepted" ? "success" : realBusinessAcceptanceConclusion.status === "failed" ? "error" : "warning"}
                              showIcon
                              message={realBusinessAcceptanceConclusion.title}
                              description={`推荐容量：${realBusinessAcceptanceConclusion.recommendedCapacity}；峰值并发：${realBusinessAcceptanceConclusion.peakConcurrency}；在线有效峰值：${realBusinessAcceptanceConclusion.maxReadyUsers}；业务能力：${realBusinessAcceptanceConclusion.businessCapability}`}
                            />
                            <AutoGrid minWidth={260}>
                              <Section title="结论证据">
                                <Stack gap="xs">
                                  {realBusinessAcceptanceConclusion.evidence.map((item: string, index: number) => <Text key={index}>{item}</Text>)}
                                </Stack>
                              </Section>
                              <Section title="未通过/风险原因">
                                <Stack gap="xs">
                                  {realBusinessAcceptanceConclusion.failedReasons.map((item: string, index: number) => <Text key={index} type={item.includes("未发现") ? undefined : "warning"}>{item}</Text>)}
                                </Stack>
                              </Section>
                              <Section title="下一轮建议">
                                <Stack gap="xs">
                                  {realBusinessAcceptanceConclusion.nextActions.map((item: string, index: number) => <Text key={index}>{index + 1}. {item}</Text>)}
                                </Stack>
                              </Section>
                            </AutoGrid>
                          </Stack>
                        </Section>
                      ) : null}
                      {realBusinessCapacityConclusionRows.length ? (
                        <Section title="容量评估摘要">
                          <Table
                            {...dataTable()}
                            rowKey="key"
                            dataSource={realBusinessCapacityConclusionRows}
                            columns={[
                              { title: "评估项", dataIndex: "name", width: 150 },
                              { title: "结论值", dataIndex: "value", width: 180, render: (v: string, row: any) => <Text strong type={row.status === "warn" ? "warning" : undefined}>{v}</Text> },
                              { title: "状态", dataIndex: "status", width: 90, render: (v: string) => <Tag color={v === "ready" ? "green" : "orange"}>{v === "ready" ? "可信" : "需复核"}</Tag> },
                              { title: "解释", dataIndex: "detail" }
                            ]}
                          />
                          <CapacityPlannerCard
                            testedOnlineUsers={mixedBusinessConclusion?.onlineUsers || 0}
                            testedActiveUsers={mixedBusinessConclusion?.readyClients || 0}
                            monitoringSnapshot={monitoringForDomain("composite")}
                            businessRps={mixedBusinessConclusion?.businessRps || 0}
                          />
                          <KernelDiagnosticsCard
                            snapshot={monitoringForDomain("composite") || undefined}
                            errorRate={mixedBusinessConclusion?.businessSuccessRate !== undefined ? (1 - mixedBusinessConclusion.businessSuccessRate) : 0}
                            p95LatencyMs={mixedBusinessConclusion?.businessP95 || 0}
                          />
                          <AutoHuntingCard
                            currentConcurrency={mixedBusinessConclusion?.configuredConcurrency || mixedBusinessConclusion?.onlineUsers || 0}
                          />
                        </Section>
                      ) : null}
                      <Section title="结论建议">
                        <Stack gap="md">
                          {mixedBusinessSuggestions.map((item, index) => (
                            <Alert key={index} type={item.includes("通过") ? "success" : item.includes("暂无") ? "info" : "warning"} showIcon message={item} />
                          ))}
                        </Stack>
                      </Section>
                      {mixedLoadStageRows.length ? (
                        <Section title="真实业务压测阶段趋势">
                          <AutoGrid minWidth={360}>
                            <ReactECharts style={{ height: 300 }} option={realBusinessStageCapacityChartOption(mixedLoadStageRows)} />
                            <ReactECharts style={{ height: 300 }} option={realBusinessStageQualityChartOption(mixedLoadStageRows)} />
                          </AutoGrid>
                        </Section>
                      ) : null}
                      {mixedFailureAttributionRows.some((row) => row.fail > 0) ? (
                        <Section title="瓶颈占比视图">
                          <ReactECharts style={{ height: 280 }} option={realBusinessBottleneckChartOption(mixedFailureAttributionRows)} />
                        </Section>
                      ) : null}
                      {realBusinessAgentResultRows.length ? (
                        <Section title="Agent执行贡献">
                          <Table
                            {...dataTable()}
                            rowKey="key"
                            dataSource={realBusinessAgentResultRows}
                            columns={[
                              { title: "Agent", dataIndex: "agent" },
                              { title: "状态", dataIndex: "status", width: 90, render: (v: string) => runtimeStatusTag(v) },
                              { title: "分配并发", align: "right" as const, dataIndex: "plannedConcurrency", width: 100 },
                              { title: "完成/累计场景", width: 130, render: (_, row: any) => `${row.completedUsers}/${row.totalUsers}` },
                              { title: "Ready", align: "right" as const, dataIndex: "readyClients", width: 90 },
                              { title: "Ready率", align: "right" as const, dataIndex: "readyRate", width: 100, render: (v: number) => `${fixedNumber(v)}%` },
                              { title: "失败", align: "right" as const, dataIndex: "failedUsers", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                              { title: "业务TPS", align: "right" as const, dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "业务P95", align: "right" as const, dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" },
                              { title: "错误", dataIndex: "error", ellipsis: true, render: (v: string) => v || "-" }
                            ]}
                          />
                        </Section>
                      ) : null}
                      {realBusinessMetricRows.length ? (
                        <Collapse
                          ghost
                          items={[{
                            key: "metric-mappings",
                            label: (
                              <Space size={6}>
                                <Text strong>性能指标口径与来源映射（参考）</Text>
                                <HelpTip title="定义本轮测试中各业务层级性能指标的统计口径、数据采集来源及解释；点击可展开查看详细映射定义，默认折叠收敛以聚焦真实测试数据。" />
                              </Space>
                            ),
                            children: (
                              <Table
                                {...dataTable()}
                                rowKey="key"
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
                            )
                          }]}
                        />
                      ) : null}
                      {mixedFailureAttributionRows.length ? (
                        <Section title="瓶颈归因">
                          <Table
                            {...dataTable()}
                            rowKey="key"
                            dataSource={mixedFailureAttributionRows}
                            columns={[
                              { title: "归因域", dataIndex: "domain", width: 140, render: (v: string, row: any) => <Tag color={mixedPrimaryBottleneck?.key === row.key ? "red" : "blue"}>{v}</Tag> },
                              { title: "成功", align: "right" as const, dataIndex: "success", width: 90 },
                              { title: "失败", align: "right" as const, dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                              { title: "错误率", align: "right" as const, dataIndex: "errorRate", width: 100, render: (v: number) => `${fixedNumber(v)}%` },
                              { title: "TPS", align: "right" as const, dataIndex: "rps", width: 90, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "P95", align: "right" as const, dataIndex: "p95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" },
                              { title: "定位建议", dataIndex: "advice" }
                            ]}
                          />
                        </Section>
                      ) : null}
                      {realBusinessScenarioResultRows.length ? (
                        <Section title={<SectionTitle title="业务场景与流程执行回执" help="数据来自 Agent 返回的 step_results；展开场景可核对实际执行的节点路径、循环轮次、随机分支、输入/输出变量和失败原因。复用的控制上下文或客户端隧道会明确标注，避免被误解为重复请求。" />}>
                          <Stack gap="sm">
                            <Alert type="info" showIcon message="仅显示 Agent 实际回传的流程执行回执" description="条件或随机分支未命中时不会伪造成成功；请展开对应场景核对节点路径、分支与定位信息。" />
                            <ReactECharts style={{ height: 280 }} option={realBusinessScenarioAttributionChartOption(realBusinessScenarioResultRows)} />
                            <Table
                              {...dataTable({ scrollX: 1150 })}
                              rowKey="key"
                              dataSource={realBusinessScenarioResultRows}
                              expandable={{
                                rowExpandable: (row: any) => Boolean(row.stepResults?.length),
                                expandedRowRender: (row: any) => (
                                  <Table
                                    {...dataTable({ scrollX: 2000 })}
                                    rowKey="key"
                                    dataSource={row.stepResults || []}
                                    columns={[
                                      numCol({ title: "序号", dataIndex: "index", width: 70 }),
                                      { title: "动作节点", dataIndex: "name", width: 160 },
                                      { title: "流程节点", dataIndex: "flowNodeKind", width: 100, render: (v: string) => v || "步骤" },
                                      { title: "循环", dataIndex: "flowIteration", width: 80, render: (v: number) => v > 0 ? `第${v}轮` : "-" },
                                      { title: "节点路径", dataIndex: "flowPath", width: 240, ellipsis: true, render: (v: string) => v || "-" },
                                      { title: "随机分支", dataIndex: "flowBranch", width: 120, render: (v: string) => v || "-" },
                                      { title: "生命周期", dataIndex: "phase", width: 110, render: (v: string) => REAL_BUSINESS_PHASE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                                      { title: "执行策略", dataIndex: "runMode", width: 110, render: (v: string) => REAL_BUSINESS_RUN_MODE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                                      { title: "底层阶段", dataIndex: "stage", width: 110 },
                                      { title: "引用资产", dataIndex: "asset", width: 220 },
                                      { title: "成功", align: "right" as const, dataIndex: "success", width: 80 },
                                      { title: "失败", align: "right" as const, dataIndex: "fail", width: 80, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                                      numCol({ title: "跳过", dataIndex: "skipped", width: 80 }),
                                      nameCol({ title: "输入变量", dataIndex: "inputVars" }),
                                      nameCol({ title: "输出变量", dataIndex: "outputVars" }),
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
                                nameCol({ title: "业务场景", dataIndex: "name", width: 220 }),
                                numCol({ title: "样本轮次", dataIndex: "samples", width: 100 }),
                                numCol({ title: "累计场景", dataIndex: "totalUsers", width: 100 }),
                                numCol({ title: "完成场景", dataIndex: "completedUsers", width: 100 }),
                                numCol({ title: "失败场景", dataIndex: "failedUsers", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> }),
                                numCol({ title: "Ready峰值", dataIndex: "readyClients", width: 100 }),
                                numCol({ title: "业务成功/失败", width: 130, render: (_: unknown, row: any) => `${row.businessSuccess}/${row.businessFail}` }),
                                numCol({ title: "业务TPS", dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }),
                                numCol({ title: "业务P95", dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" })
                              ]}
                            />
                          </Stack>
                        </Section>
                      ) : null}
                      {mixedLoadStageRows.length ? (
                        <Section title="压测阶段结果">
                          <Table
                            {...dataTable()}
                            rowKey="key"
                            dataSource={mixedLoadStageRows}
                            columns={[
                              { title: "序号", dataIndex: "index", width: 70 },
                              { title: "阶段", dataIndex: "name", width: 140 },
                              { title: "时长", align: "right" as const, dataIndex: "durationSec", width: 100, render: (v: number) => formatDurationSec(v) },
                              { title: "并发", align: "right" as const, dataIndex: "concurrency", width: 90 },
                              { title: "完成", dataIndex: "completedUsers", width: 90 },
                              { title: "失败", align: "right" as const, dataIndex: "failedUsers", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                              { title: "Ready客户端", align: "right" as const, dataIndex: "readyClients", width: 110 },
                              { title: "业务TPS", align: "right" as const, dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                              { title: "业务P95", align: "right" as const, dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" }
                            ]}
                          />
                        </Section>
                      ) : null}
                      {realBusinessJourneyDebugRows.length ? (
                        <Section title="场景调试样本">
                          <Table
                            {...dataTable()}
                            rowKey="key"
                            pagination={{ pageSize: 10, showSizeChanger: false }}
                            dataSource={realBusinessJourneyDebugRows}
                            columns={[
                              { title: "Agent", dataIndex: "agent", width: 140, ellipsis: true },
                              { title: "虚拟用户", dataIndex: "user", width: 120, ellipsis: true },
                              { title: "状态", dataIndex: "state", width: 90, render: (v: string) => runtimeStatusTag(v) },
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
                        </Section>
                      ) : null}
                      <Section title="底层执行阶段诊断">
                        <Table
                          {...dataTable()}
                          rowKey="key"
                          dataSource={mixedStageRows}
                          columns={[
                            { title: "底层阶段", dataIndex: "stage", width: 160 },
                            { title: "成功", align: "right" as const, dataIndex: "success", width: 90 },
                            { title: "失败", align: "right" as const, dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                            { title: "失败率", align: "right" as const, dataIndex: "errorRate", width: 110, render: (v: number) => `${fixedNumber(v)}%` },
                            { title: "TPS", align: "right" as const, dataIndex: "rps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                            { title: "P95(ms)", align: "right" as const, dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
                          ]}
                        />
                      </Section>
                      {mixedFailureTopRows.length ? (
                        <Section title="失败集中位置">
                          <Table
                            {...dataTable()}
                            rowKey="key"
                            dataSource={mixedFailureEvidenceRows.length ? mixedFailureEvidenceRows : mixedFailureTopRows}
                            columns={[
                              { title: "阶段", dataIndex: "stage", width: 160 },
                              { title: "原因", dataIndex: "reason" },
                              { title: "次数", align: "right" as const, dataIndex: "count", width: 90, render: (v: number) => <Text type="danger">{v}</Text> },
                              { title: "样本用户", align: "right" as const, dataIndex: "sampleUser", width: 120, render: (v: string) => v || "-" },
                              { title: "Namespace", dataIndex: "sampleNamespace", width: 150, ellipsis: true, render: (v: string) => v || "-" },
                              { title: "样本URL", dataIndex: "sampleUrl", width: 180, ellipsis: true, render: (v: string) => v || "-" },
                              { title: "样本错误", dataIndex: "sampleError", ellipsis: true, render: (v: string) => v || "-" }
                            ]}
                          />
                        </Section>
                      ) : null}
                      {businessSummaryRaw ? (
                        <Section title="业务层明细（真实业务场景内）">
                          <Stack gap="sm">
                            <MetricGrid minTileWidth={140}>
                              <MetricTile label="请求数" value={businessOverviewData.total} />
                              <MetricTile label="成功率" value={fixedNumber(businessOverviewData.successRate * 100)} suffix="%" tone={businessOverviewData.successRate >= 0.99 ? "success" : businessOverviewData.successRate >= 0.9 ? "warning" : "error"} />
                              <MetricTile label="TPS" value={fixedNumber(businessOverviewData.rps)} tone="brand" />
                              <MetricTile label="平均" value={fixedNumber(businessOverviewData.avgMs)} suffix="ms" />
                              <MetricTile label="下载" value={fixedNumber(businessOverviewData.downloadMbps)} suffix="Mbps" />
                              <MetricTile label="上传" value={fixedNumber(businessOverviewData.uploadMbps)} suffix="Mbps" />
                            </MetricGrid>
                            {businessInterfaceRows.length ? (
                              <Table
                                {...dataTable()}
                                rowKey="key"
                                dataSource={businessInterfaceRows}
                                columns={[
                                  { title: "接口", dataIndex: "name" },
                                  { title: "请求", align: "right" as const, dataIndex: "total", width: 90 },
                                  { title: "失败", align: "right" as const, dataIndex: "failed", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                                  { title: "TPS", align: "right" as const, dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) },
                                  { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                                  { title: "P95", align: "right" as const, dataIndex: "p95Ms", width: 100, render: (v: number) => normalizeBusinessP95ForDisplay(v) ? `${fixedNumber(normalizeBusinessP95ForDisplay(v))} ms` : "-" }
                                ]}
                              />
                            ) : null}
                          </Stack>
                        </Section>
                      ) : null}
                      {mixedThresholdRows.length ? (
                        <Section title="验收标准">
                          <Table
                            {...dataTable()}
                            rowKey="key"
                            dataSource={mixedThresholdRows}
                            columns={[
                              { title: "验收项", dataIndex: "label", width: 180 },
                              { title: "类型", dataIndex: "type", width: 90 },
                              { title: "实际值", dataIndex: "value", width: 120, render: (v: number, row: any) => row.type === "P95" ? `${fixedNumber(v)} ms` : `${fixedNumber(v)}%` },
                              { title: "阈值", dataIndex: "threshold", width: 120, render: (v: number, row: any) => v <= 0 ? "不限制" : row.type === "P95" ? `${fixedNumber(v)} ms` : `${fixedNumber(v)}%` },
                              { title: "结论", dataIndex: "pass", width: 100, render: (v: boolean) => <Tag color={v ? "green" : "red"}>{v ? "通过" : "失败"}</Tag> }
                            ]}
                          />
                        </Section>
                      ) : null}
                    </>
                  ) : (
                    <EmptyGuide
                      icon={<FundProjectionScreenOutlined />}
                      title="还没有真实业务场景结果"
                      reason="真实业务场景结果只由「专项诊断 › 真实业务场景」产生。当前展示的这条记录来自其它专项，因此这里没有业务容量结论、场景指标和验收判定。"
                      actions={
                        <>
                          <Button type="primary" onClick={() => { setAssetMode("none"); setRunDomain("composite"); setView("run"); }}>
                            去真实业务场景
                          </Button>
                          <Button onClick={() => setView("history")}>从历史对比恢复同专项任务</Button>
                        </>
                      }
                      preview={[
                        { label: "业务容量结论", hint: "计划并发 / 完成用户 / 在线峰值" },
                        { label: "业务场景性能", hint: "每场景 TPS、成功率、P95" },
                        { label: "场景可信度", hint: "Ready 客户端与执行口径" },
                        { label: "验收标准", hint: "阈值、实测值与通过判定" }
                      ]}
                      extra={renderRecentHistory("scenario")}
                      footnote="结果按专项隔离：导入的 summary.json 只属于控制层，不会填充这一页。"
                    />
                  )}
                </Stack>
                )
              ) : null}

              {resultSubView === "control" ? (
                controlResultMatchesSubView ? (
                <ControlResultView
                  overallRow={overallRow}
                  summaryRaw={summaryRaw}
                  layeredRows={layeredRows}
                  stageRows={controlStageRows}
                  trendPoints={controlTrendPoints}
                  trendDisplayRows={trendDisplayRows}
                  failureDetails={failureDetails}
                  failureSamples={controlFailureSamples}
                  failureTotal={controlFailureTotal}
                  scenarioLabel={
                    // 只有一个场景被真正执行时才敢把它当成本次链路名；
                    // 多场景时页面已改为按「接口明细」展示，标签交给分组自己说明。
                    executedControlScenarioIds.length === 1
                      ? model.scenarios.find((item) => item.id === executedControlScenarioIds[0])?.name
                      : undefined
                  }
                  resultSource={resultSource}
                  remoteJobId={remoteJobId}
                  resourcePanel={<ResourceCorrelationPanel title="控制层" snapshot={monitoringForDomain("control")} />}
                />
                ) : (
                  <Alert
                    type="info"
                    showIcon
                    message="当前任务不是控制器专项"
                    description="结果已按专项隔离。请从对应专项完成一次测试，或在历史对比中选择同专项任务后查看。"
                  />
                )
              ) : null}

              {resultSubView === "business" || resultSubView === "wireguard" ? businessResultMatchesSubView ? (
                <Stack gap="md">
                  {resultSubView === "business" || (resultSubView === "wireguard" && wireGuardAuditReportRows.length === 0) ? (
                    <ResourceCorrelationPanel title={resultSubView === "wireguard" ? "客户端业务验证" : "业务层"} snapshot={monitoringForDomain(resultSubView === "wireguard" ? "wireguard" : "business")} />
                  ) : null}
                  <Section
                    title={<SectionTitle title={resultSubView === "wireguard" ? "客户端业务验证总览" : "业务层总览"} help={resultSubView === "wireguard" ? "这里展示 WireGuard namespace 客户端的业务可达性验证结果，包括覆盖客户端、完成情况、成功率、响应时间与失败样本；不作为业务容量或吞吐结论。" : "这里展示授权应用访问链路的端到端容量，不单独等同于 SDP 产品总容量。若要证明网关自身容量，需要结合网关 CPU、内存、连接数、加解密吞吐和转发吞吐一起解释。"} />}
                  >
                    <Stack gap="sm">
                    {resultSubView === "wireguard" ? (
                      wireGuardAuditReportRows.length > 0 ? (
                        <MetricGrid minTileWidth={150}>
                          <MetricTile label="验证客户端数" value={wireGuardBusinessClientTotals.completed || wireGuardBusinessClientTotals.scheduled || "-"} />
                          <MetricTile label="放行策略验证" value={`${wireGuardAuditStats.allowedPassed}/${wireGuardAuditStats.allowedTotal}`} suffix="项合规" tone={wireGuardAuditStats.allowedFailed === 0 ? "success" : "error"} />
                          {wireGuardAuditStats.blockedTotal > 0 ? (
                            <MetricTile label="阻断策略验证" value={`${wireGuardAuditStats.blockedPassed}/${wireGuardAuditStats.blockedTotal}`} suffix="项已拦截" tone={wireGuardAuditStats.blockedFailed === 0 ? "success" : "error"} />
                          ) : null}
                          <MetricTile label="综合合规率" value={fixedNumber(wireGuardAuditStats.passRate, 1)} suffix="%" tone={wireGuardAuditStats.passRate >= 100 ? "success" : wireGuardAuditStats.passRate >= 90 ? "warning" : "error"} />
                          <MetricTile label="平均探测时延" value={businessOverviewData.avgMs > 0 ? fixedNumber(businessOverviewData.avgMs) : "-"} suffix="ms" />
                          <MetricTile label="执行总耗时" value={wireGuardBusinessTimingText} />
                          <MetricTile label="验收结论" value={wireGuardAuditStats.passRate >= 100 ? "全部通过" : "存在异常/违规"} tone={wireGuardAuditStats.passRate >= 100 ? "success" : "error"} />
                        </MetricGrid>
                      ) : (
                        <MetricGrid minTileWidth={150}>
                          <MetricTile label="计划客户端" value={wireGuardBusinessClientTotals.scheduled || "-"} />
                          <MetricTile label="已完成客户端" value={wireGuardBusinessClientTotals.completed || "-"} tone="success" />
                          <MetricTile label="总请求数" value={businessOverviewData.total || "-"} />
                          <MetricTile label="失败请求" value={businessOverviewData.fail || "-"} tone={businessOverviewData.fail > 0 ? "error" : "default"} />
                          <MetricTile label="业务成功率" value={fixedNumber(businessOverviewData.successRate * 100, 2)} suffix="%" tone={businessOverviewData.successRate >= 0.99 ? "success" : businessOverviewData.successRate >= 0.9 ? "warning" : "error"} />
                          <MetricTile label="全局 TPS" value={fixedNumber(businessOverviewData.rps)} tone="brand" />
                          <MetricTile label="平均耗时" value={businessOverviewData.avgMs > 0 ? fixedNumber(businessOverviewData.avgMs) : "-"} suffix="ms" />
                          <MetricTile label="执行总耗时" value={wireGuardBusinessTimingText} />
                          <MetricTile label="状态" value={runtimeStatusTag(wireGuardBusinessPhase)} />
                        </MetricGrid>
                      )
                    ) : <MetricGrid minTileWidth={150}>
                      <MetricTile label="总请求数" value={businessOverviewData.total || "-"} footnote="全周期累积" />
                      <MetricTile label="成功" value={businessOverviewData.success || "-"} tone="success" />
                      <MetricTile label="失败" value={businessOverviewData.fail || "-"} tone={businessOverviewData.fail > 0 ? "error" : "default"} />
                      <MetricTile label="成功率" value={fixedNumber(businessOverviewData.successRate * 100, 2)} suffix="%" tone={businessOverviewData.successRate >= 0.99 ? "success" : businessOverviewData.successRate >= 0.9 ? "warning" : "error"} />
                      <MetricTile label="全局 TPS" value={fixedNumber(businessOverviewData.rps)} tone="brand" footnote="总请求 / 总时长" />
                      <MetricTile label="全局平均" value={businessOverviewData.avgMs > 0 ? fixedNumber(businessOverviewData.avgMs) : "-"} suffix="ms" footnote="全周期均值" />
                      <MetricTile label="上传带宽" value={fixedNumber(businessOverviewData.uploadMbps)} suffix="Mbps" />
                      <MetricTile label="下载带宽" value={fixedNumber(businessOverviewData.downloadMbps)} suffix="Mbps" />
                      <MetricTile label="已运行" value={businessTiming.value} footnote={businessTiming.footnote} />
                      <MetricTile label="状态" value={runtimeStatusTag(businessPhase)} />
                    </MetricGrid>}
                    {resultSubView === "wireguard" && businessOverviewData.wgError ? <Alert type="warning" showIcon message={`WireGuard 网卡统计不可用: ${businessOverviewData.wgError}`} /> : null}
                    {resultSubView === "wireguard" && wireGuardBusinessLiveObservation.runtimeLimitations.length ? <Alert type="warning" showIcon message="当前客户端专项存在执行口径限制" description={wireGuardBusinessLiveObservation.runtimeLimitations.join("；")} /> : null}
                    </Stack>
                  </Section>

                  {resultSubView === "business" && normalizedBusinessNodes.length ? (
                    <Section
                      collapsible
                      storageKey="result-tree" title="统一结果树">
                      <Table
                        {...dataTable({ scrollX: 1100 })}
                        rowKey="id"
                        dataSource={normalizedBusinessNodes}
                        columns={[
                          { title: "层级", dataIndex: "level", width: 100 },
                          { title: "对象", dataIndex: "name", width: 220 },
                          { title: "样本", align: "right" as const, dataIndex: "samples", width: 90 },
                          { title: "成功率", align: "right" as const, width: 110, render: (_: unknown, row: any) => `${fixedNumber(Number(row.successRate || 0) * 100, 2)}%` },
                          { title: "TPS", align: "right" as const, width: 100, render: (_: unknown, row: any) => fixedNumber(row.actualTps) },
                          { title: "平均(ms)", align: "right" as const, width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.avgMs) },
                          { title: "P95(ms)", align: "right" as const, width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.p95Ms) },
                          { title: "P99(ms)", align: "right" as const, width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.p99Ms) },
                          { title: "口径", width: 160, render: (_: unknown, row: any) => row.warnings?.length ? "旧摘要口径" : "成功样本" }
                        ]}
                      />
                    </Section>
                  ) : null}

                  {resultSubView === "business" ? <Section
                    collapsible
                    storageKey="result-biz-capacity" title="业务链路容量指标" description="连接模式与峰值/速率口径是验收采信的证据字段：并发峰值需 hold_open + overlapping_hold_open_windows，新建速率需 request + successful_dials_one_second_bucket。">
                    <MetricGrid minTileWidth={170}>
                      <MetricTile label="最大虚拟用户数" value={businessOverviewData.capacity.max_virtual_users ?? "-"} />
                      <MetricTile label="最大业务并发用户数" value={businessOverviewData.capacity.max_business_users ?? "-"} />
                      <MetricTile label="最大业务 TCP/TLS 连接数" value={businessOverviewData.capacity.max_business_tcp_tls_connections ?? "-"} suffix="个" />
                      <MetricTile label="新建业务连接数" value={businessOverviewData.capacity.new_business_connections ?? "-"} suffix="个" />
                      <MetricTile label="每秒新建业务连接数" value={fixedNumber(businessOverviewData.capacity.new_business_connections_per_sec)} suffix="个/s" />
                      <MetricTile label="连接模式" value={businessOverviewData.capacity.connection_mode ?? "-"} />
                      <MetricTile label="连接峰值口径" value={businessOverviewData.capacity.connection_peak_basis ?? "-"} />
                      <MetricTile label="新建速率口径" value={businessOverviewData.capacity.connection_rate_basis ?? "-"} />
                    </MetricGrid>
                  </Section> : null}

                  {resultSubView === "business" && businessPhaseRows.length ? (
                    <Section
                      collapsible
                      storageKey="result-biz-stages"
                      title={<SectionTitle title="业务阶段明细" help="预热、稳态、冷却等阶段是串行执行的，这里单独展示每个阶段的请求量、TPS 和吞吐；业务层总览会按总请求数 / 总阶段时长重新计算整体 TPS。" />}
                    >
                      <Table
                        {...dataTable({ scrollX: 1320 })}
                        rowKey="key"
                        dataSource={businessPhaseRows}
                        columns={[
                          { title: "阶段", dataIndex: "name", width: 140 },
                          { title: "并发", align: "right" as const, dataIndex: "concurrency", width: 90 },
                          { title: "时长(s)", align: "right" as const, dataIndex: "durationSec", width: 100 },
                          { title: "样本", align: "right" as const, dataIndex: "total", width: 100 },
                          { title: "成功", align: "right" as const, dataIndex: "success", width: 90 },
                          { title: "失败", align: "right" as const, dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                          { title: "TPS", align: "right" as const, dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
                          { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 110, render: (v: number) => fixedNumber(v) },
                          { title: "P95(ms)", align: "right" as const, dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                          { title: "P99(ms)", align: "right" as const, dataIndex: "p99Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                          { title: "上传Mbps", align: "right" as const, dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                          { title: "下载Mbps", align: "right" as const, dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }
                        ]}
                      />
                    </Section>
                  ) : null}

                  {resultSubView === "business" && businessOverviewData.total ? (
                    <Section
                      collapsible
                      storageKey="result-biz-errors" title="业务异常判断与错误排行榜">
                      <Stack gap="sm">
                        {businessResultSuggestions.map((item, index) => (
                          <Alert key={index} type={item.includes("暂未发现") ? "success" : "warning"} showIcon message={item} />
                        ))}
                        {businessErrorRankingRows.length ? (
                          <Table
                            {...dataTable()}
                            rowKey="key"
                            dataSource={businessErrorRankingRows}
                            columns={[
                              { title: "维度", dataIndex: "kind", width: 120 },
                              { title: "内容", dataIndex: "name" },
                              { title: "次数", align: "right" as const, dataIndex: "count", width: 100 }
                            ]}
                          />
                        ) : (
                          <Text type="secondary">暂无业务错误聚合数据。</Text>
                        )}
                      </Stack>
                    </Section>
                  ) : null}

                  {resultSubView === "business" ? <Section
                    collapsible
                    storageKey="result-agents" title="Agent 维度统计">
                    <Table
                      {...dataTable({ scrollX: 1300 })}
                      rowKey="key"
                      dataSource={businessAgentSummaryRows}
                      locale={{ emptyText: "暂无 Agent 维度数据，远程或本地业务层执行后显示。" }}
                      columns={[
                        { title: "Agent", dataIndex: "agent", width: 180 },
                        { title: "状态", dataIndex: "status", width: 100, render: (v: string) => runtimeStatusTag(v) },
                        { title: "并发", align: "right" as const, dataIndex: "concurrency", width: 90 },
                        { title: "请求数", align: "right" as const, dataIndex: "total", width: 100 },
                        { title: "成功", align: "right" as const, dataIndex: "success", width: 90 },
                        { title: "失败", align: "right" as const, dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                        { title: "成功率", align: "right" as const, dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(v * 100, 2)}%` },
                        { title: "TPS", align: "right" as const, dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
                        { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "P95(ms)", align: "right" as const, dataIndex: "p95Ms", width: 100 },
                        { title: "连接峰值(个)", align: "right" as const, dataIndex: "maxConnections", width: 120 },
                        { title: "下载Mbps", align: "right" as const, dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) },
                        { title: "错误", dataIndex: "error", render: (v: string) => v || "-" }
                      ]}
                    />
                  </Section> : <>
                    <Section
                      collapsible
                      storageKey="result-client-shards" title="客户端业务执行分片">
                      <Table
                        {...dataTable({ scrollX: 1200 })}
                        rowKey="key"
                        dataSource={wireGuardBusinessResultRows}
                        locale={{ emptyText: "暂无客户端业务执行分片结果。" }}
                        columns={[
                          { title: "客户端 Agent", dataIndex: "agent", width: 220 },
                          { title: "状态", dataIndex: "status", width: 100, render: (v: string) => runtimeStatusTag(v) },
                          { title: "计划客户端", dataIndex: "scheduledClients", width: 110 },
                          { title: "完成客户端", dataIndex: "completedClients", width: 110 },
                          { title: "请求并行", align: "right" as const, dataIndex: "requestedParallelism", width: 100 },
                          { title: "实际 worker", align: "right" as const, dataIndex: "workerLimit", width: 100 },
                          { title: "队列深度", align: "right" as const, dataIndex: "queueDepth", width: 100 },
                          { title: "请求数", align: "right" as const, dataIndex: "total", width: 100 },
                          { title: "失败", align: "right" as const, dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                          { title: "成功率", align: "right" as const, dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(v * 100, 2)}%` },
                          { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                          { title: "错误", dataIndex: "error", render: (v: string) => v || "-" }
                        ]}
                      />
                    </Section>

                    {wireGuardAuditReportRows.length > 0 ? (
                      <Section
                        title="客户端策略异常与未合规项"
                        extra={
                          <Space>
                            <Segmented
                              value={clientAuditFilter}
                              onChange={(v) => setClientAuditFilter(v as any)}
                              options={[
                                { label: `全部异常 (${wireGuardAuditIssueRows.length})`, value: "all" },
                                { label: `放行未合规 (${wireGuardAuditIssueRows.filter((r) => r.targetType === "allowed").length})`, value: "allowed" },
                                { label: `阻断未合规 (${wireGuardAuditIssueRows.filter((r) => r.targetType === "blocked").length})`, value: "blocked" }
                              ]}
                            />
                          </Space>
                        }
                      >
                        <Text type="secondary">仅展示异常或未合规项；相同的目标、实际结果与原因会合并，保留发生次数和影响客户端数。</Text>
                        {filteredWireGuardAuditRows.length ? <Table
                          {...dataTable({ scrollX: 1250 })}
                          rowKey="key"
                          pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (total) => `共 ${total} 个去重问题` }}
                          dataSource={filteredWireGuardAuditRows}
                          columns={[
                            { title: "结论", width: 120, render: () => <Tag color="error">异常/未合规</Tag> },
                            {
                              title: "策略类型",
                              dataIndex: "targetType",
                              width: 120,
                              render: (v: string) => <Tag color={v === "blocked" ? "orange" : "blue"}>{v === "blocked" ? "反向阻断" : "正向放行"}</Tag>
                            },
                            { title: "探测目标 URL", dataIndex: "url", width: 260, ellipsis: true, render: (v: string) => v || "-" },
                            { title: "期望判定", dataIndex: "expected", width: 190 },
                            { title: "实际结果", dataIndex: "status", width: 120 },
                            { title: "发生/影响", width: 130, render: (_: unknown, row: any) => `${row.occurrences} 次 / ${row.affectedClients} 客户端` },
                            { title: "Agent", width: 150, render: (_: unknown, row: any) => row.affectedAgents.join(", ") || "-" },
                            { title: "Namespace", width: 180, ellipsis: true, render: (_: unknown, row: any) => row.affectedNamespaces.join(", ") || "-" },
                            { title: "最大时延", dataIndex: "latencyMs", width: 105, align: "right" as const, render: (v: number) => v > 0 ? `${v} ms` : "-" },
                            { title: "原因/错误", dataIndex: "error", width: 260, ellipsis: true, render: (v: string) => v ? <Text type="danger">{v}</Text> : "-" }
                          ]}
                        /> : <Alert type="success" showIcon message="全部客户端策略探测均合规，未发现异常或未合规项。" />}
                      </Section>
                    ) : null}
                  </>}

				  {resultSubView === "wireguard" ? <Section title="客户端验证响应时间趋势">
					{businessTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={wireGuardBusinessLatencyTrendChartOption(businessTrendPoints)} /> : <Alert type="info" showIcon message="暂无客户端业务验证趋势数据。" />}
                  </Section> : <AutoGrid minWidth={420}>
                    <Section title="业务响应时间与并发趋势">
                      {businessTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={businessLatencyTrendChartOption(businessTrendPoints)} /> : <Alert type="info" showIcon message="暂无业务层趋势数据，启动业务层访问测试后按日志拉取频率生成。" />}
                    </Section>
                    <Section title="业务吞吐与连接趋势">
                      {businessTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={businessTrafficTrendChartOption(businessTrendPoints)} /> : <Alert type="info" showIcon message="暂无业务层趋势数据，启动业务层访问测试后显示 TPS、上传/下载 Mbps 和连接数。" />}
                    </Section>
                  </AutoGrid>}

                  {resultSubView === "business" ? <Section title="业务场景吞吐对比">
                    {businessScenarioRows.length ? <ReactECharts style={{ height: 320 }} option={businessThroughputChartOption(businessSummaryRaw)} /> : <Alert type="info" showIcon message="暂无业务层结果，启动业务层访问测试后显示。" />}
                  </Section> : null}

                  <Section title={resultSubView === "wireguard" ? "客户端业务验证场景统计" : "业务场景统计"}>
                    <Table
                      {...dataTable({ scrollX: 1100 })}
                      rowKey="key"
                      pagination={{ pageSize: 10 }}
                      dataSource={businessScenarioRows}
                      columns={[
                        { title: "场景", dataIndex: "name" },
                        { title: "请求数", align: "right" as const, dataIndex: "count", width: 100 },
                        { title: "成功", align: "right" as const, dataIndex: "success", width: 100 },
                        { title: "失败", align: "right" as const, dataIndex: "fail", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                        { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "P95(ms)", align: "right" as const, dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "P99(ms)", align: "right" as const, dataIndex: "p99Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        ...(resultSubView === "wireguard" ? [] : [{ title: "TPS", align: "right" as const, dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) }, { title: "上传Mbps", align: "right" as const, dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) }, { title: "下载Mbps", align: "right" as const, dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }])
                      ]}
                    />
                  </Section>

                  <Section title={resultSubView === "wireguard" ? "客户端业务验证接口明细" : "业务接口明细"}>
                    <Table
                      {...dataTable({ scrollX: 1200 })}
                      rowKey="key"
                      pagination={{ pageSize: 10 }}
                      dataSource={businessInterfaceRows}
                      columns={[
                        { title: "接口", dataIndex: "name" },
                        { title: "请求数", align: "right" as const, dataIndex: "count", width: 100 },
                        { title: "成功", align: "right" as const, dataIndex: "success", width: 100 },
                        { title: "失败", align: "right" as const, dataIndex: "fail", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                        { title: "P50(ms)", align: "right" as const, dataIndex: "p50Ms", width: 110 },
                        { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "P95(ms)", align: "right" as const, dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "P99(ms)", align: "right" as const, dataIndex: "p99Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        ...(resultSubView === "wireguard" ? [] : [{ title: "TPS", align: "right" as const, dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) }, { title: "上传Mbps", align: "right" as const, dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) }, { title: "下载Mbps", align: "right" as const, dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }])
                      ]}
                    />
                  </Section>

                  {businessTrendPoints.length ? (
                    <Section title={resultSubView === "wireguard" ? "客户端业务验证趋势采样明细" : "业务趋势采样明细"}>
                      {businessTrendPoints.length > businessTrendDisplayRows.length ? (
                        <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`长时间${resultSubView === "wireguard" ? "客户端验证" : "业务压测"}已压缩展示，仅显示最近 ${businessTrendDisplayRows.length} 个趋势点；完整趋势保留在历史任务与导出数据中。`} />
                      ) : null}
                      <Table
                        {...dataTable({ scrollX: 1300 })}
                        rowKey="at"
                        pagination={{ pageSize: 10 }}
                        dataSource={businessTrendDisplayRows}
                        columns={[
                          { title: "时间", dataIndex: "at", width: 190, render: (value: string) => new Date(value).toLocaleString() },
                          { title: "请求数", align: "right" as const, dataIndex: "total", width: 100 },
                          { title: "成功", align: "right" as const, dataIndex: "success", width: 90 },
                          { title: "失败", align: "right" as const, dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                          { title: "平均(ms)", align: "right" as const, dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                          { title: "P95(ms)", align: "right" as const, dataIndex: "p95Ms", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                          { title: "P99(ms)", align: "right" as const, dataIndex: "p99Ms", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                          ...(resultSubView === "wireguard" ? [] : [{ title: "TPS", align: "right" as const, dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) }, { title: "上传Mbps", align: "right" as const, dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) }, { title: "下载Mbps", align: "right" as const, dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }, { title: "连接峰值(个)", align: "right" as const, dataIndex: "maxConnections", width: 120 }, { title: "新建连接/s", align: "right" as const, dataIndex: "newConnectionsPerSec", width: 120, render: (v: number) => fixedNumber(v) }])
                        ]}
                      />
                    </Section>
                  ) : null}

                  {businessFailureDetails.length ? (
                    <Section title={resultSubView === "wireguard" ? "客户端业务验证失败样本" : "业务失败样本"}>
                      <Table
                        {...dataTable()}
                        rowKey="key"
                        pagination={{ pageSize: 5 }}
                        dataSource={businessFailureDetails}
                        expandable={{
                          expandedRowRender: (row) => (
                            <Stack gap="md">
                              <Text strong>请求报文</Text>
                              <Input.TextArea rows={5} value={row.request || "无"} readOnly />
                              <Text strong>响应报文</Text>
                              <Input.TextArea rows={5} value={row.response || "无"} readOnly />
                              {row.missingVars.length ? <Alert type="warning" showIcon message={`缺失变量: ${row.missingVars.join(", ")}`} /> : null}
                            </Stack>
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
                    </Section>
                  ) : null}
                </Stack>
              ) : (
                <EmptyGuide
                  icon={resultSubView === "business" ? <ApiOutlined /> : <DesktopOutlined />}
                  title={resultSubView === "business" ? "当前记录不是业务访问专项" : "当前记录不是客户端业务验证"}
                  reason={
                    resultSubView === "business"
                      ? "业务层结果只统计「专项诊断 › 业务访问专项」跑出的授权应用访问链路。当前展示的记录来自其它专项，所以这里没有 TPS、阶段明细和失败样本。"
                      : "客户端业务结果只统计「专项诊断 › 客户端专项」在 WireGuard 客户端池里做的可达性验证。当前展示的记录来自其它专项。"
                  }
                  actions={
                    <>
                      <Button
                        type="primary"
                        onClick={() => {
                          setAssetMode("none");
                          setRunDomain(resultSubView === "business" ? "business" : "wireguard");
                          setView("run");
                        }}
                      >
                        {resultSubView === "business" ? "去业务访问专项" : "去客户端专项"}
                      </Button>
                      <Button onClick={() => setView("history")}>从历史对比恢复同专项任务</Button>
                      <Button onClick={() => summaryInputRef.current?.click()}>导入 summary.json</Button>
                    </>
                  }
                  preview={
                    resultSubView === "business"
                      ? [
                          { label: "业务层总览", hint: "TPS、成功率、平均/P95" },
                          { label: "业务阶段明细", hint: "预热 / 稳态 / 冷却" },
                          { label: "业务场景统计", hint: "按场景拆分 TPS 与上下行" },
                          { label: "业务失败样本", hint: "HTTP 状态与错误类型" }
                        ]
                      : [
                          { label: "客户端验证总览", hint: "覆盖客户端、完成情况" },
                          { label: "策略合规明细", hint: "放行 / 阻断逐条判定" },
                          { label: "响应时间趋势", hint: "验证请求延迟分布" },
                          { label: "验证失败样本", hint: "失败原因与报文" }
                        ]
                  }
                  extra={renderRecentHistory(resultSubView)}
                  footnote="结果按专项隔离：同一份记录不会同时出现在控制层、业务层和链路结果里。"
                />
              ) : null}

              {resultSubView === "tunnel" ? (
                tunnelResultMatchesSubView ? (
                <Stack gap="md">
                  <Toolbar dense>
                    <Text strong>系统资源趋势</Text>
                    <Switch checked={showTunnelResourceTrends} checkedChildren="显示" unCheckedChildren="隐藏" onChange={setShowTunnelResourceTrends} />
                  </Toolbar>
                  {showTunnelResourceTrends ? <ResourceCorrelationPanel title="隧道链路" snapshot={monitoringForDomain("tunnel")} /> : null}
                  {/*
                    没有采样时不要先画一张全「-」的总览卡再叠两条「暂无数据」提示：
                    那三块说的是同一件事，还把首屏占满。改成一条引导，跑完再展开真实指标。
                  */}
                  {!tunnelDisplayRows.length && !tunnelOverview ? (
                    <EmptyGuide
                      icon={<CloudServerOutlined />}
                      title="这条记录还没有隧道采样"
                      reason="当前记录属于网络链路专项，但没有任何 iperf3 采样行：可能是任务刚启动、被停止，或只完成了连接握手。"
                      actions={
                        <>
                          <Button type="primary" onClick={() => { setAssetMode("none"); setRunDomain("tunnel"); setView("run"); }}>
                            去网络链路专项发起打流
                          </Button>
                          <Button onClick={() => setView("history")}>换一条已完成的历史任务</Button>
                        </>
                      }
                      preview={[
                        { label: "隧道链路总览", hint: "发送 / 接收 / 丢包 / Jitter" },
                        { label: "吞吐量时序", hint: "逐秒发送与接收速率" },
                        { label: "采样明细", hint: "按 Agent 与协议拆分" },
                        { label: "iperf3 原始日志", hint: "与 Agent 文件对账" }
                      ]}
                      extra={renderRecentHistory("tunnel")}
                      footnote="UDP 看丢包与抖动，TCP 看接收侧吞吐；两者口径不同，不能直接对比。"
                    />
                  ) : null}
                  {tunnelDisplayRows.length || tunnelOverview ? (
                  <>
                  <Section
                    collapsible
                    storageKey="result-tunnel-overview" title={<SectionTitle title="隧道链路总览" help="发送/接收速率、丢包率与 Jitter 取自 iperf3 的最终汇总（end 块）；测试结束前只有客户端发送侧的 interval 采样，接收侧尚未由服务端回报，会显示「-」。" />}>
                    <MetricGrid minTileWidth={150}>
                      <MetricTile label="平均发送" value={tunnelOverview?.sent === undefined ? "-" : formatTunnelRate(tunnelOverview.sent)} tone="brand" footnote={tunnelOverview?.finalized ? "iperf3 最终汇总" : tunnelOverview && ["done", "failed", "stopped"].includes(tunnelOverview.status) ? "任务已结束（部分数据）：interval 发送侧均值" : "运行中 interval 均值"} />
                      <MetricTile label="平均接收" value={tunnelOverview?.received === undefined ? "-" : formatTunnelRate(tunnelOverview.received)} tone="brand" footnote={tunnelOverview?.received === undefined ? "等待服务端回报接收速率" : "iperf3 最终汇总"} />
                      <MetricTile label="丢包率" value={tunnelOverview?.loss === undefined ? "-" : fixedNumber(tunnelOverview.loss, 3)} suffix="%" tone={(tunnelOverview?.loss || 0) > 0 ? "warning" : "default"} />
                      <MetricTile label="Jitter" value={tunnelOverview?.jitter === undefined ? "-" : fixedNumber(tunnelOverview.jitter, 3)} suffix="ms" />
                      <MetricTile label="采样行数" value={tunnelOverview?.count ?? 0} suffix="条" />
                      <MetricTile label="已运行" value={tunnelTiming.value} footnote={tunnelTiming.footnote} />
                      <MetricTile label="状态" value={runtimeStatusTag(tunnelPhase)} />
                    </MetricGrid>
                  </Section>

                  {tunnelDisplayRows.length ? (
                    <Section title="隧道采样汇总">
                      <MetricGrid minTileWidth={150}>
                        <MetricTile label="采样" value={tunnelSampleTotals.rows} suffix="条" />
                        <MetricTile label="执行端" value={tunnelSampleTotals.agents} suffix="个" />
                        <MetricTile label="发送数据量" value={formatByteVolume(tunnelSampleTotals.sentBytes)} />
                        <MetricTile label="接收数据量" value={tunnelSampleTotals.receivedMeasured ? formatByteVolume(tunnelSampleTotals.receivedBytes) : "-"} footnote={tunnelSampleTotals.receivedMeasured ? undefined : "等待服务端回报接收速率"} />
                        <MetricTile label="重传累计" value={formatCompactCount(tunnelSampleTotals.retransmits)} suffix="次" footnote={tunnelSampleTotals.retransmits >= 10_000 ? formatExactCount(tunnelSampleTotals.retransmits) : undefined} tone={tunnelSampleTotals.retransmits > 0 ? "warning" : "default"} />
                        <MetricTile
                          label="丢包"
                          value={formatCompactCount(tunnelSampleTotals.lostPackets)}
                          suffix="包"
                          footnote={tunnelSampleTotals.packets > 0
                            ? `总包 ${formatExactCount(tunnelSampleTotals.packets)} · 丢 ${formatExactCount(tunnelSampleTotals.lostPackets)}`
                            : "未上报 UDP 包统计"}
                          tone={tunnelSampleTotals.lostPackets > 0 ? "warning" : "default"}
                        />
                        <MetricTile label="异常采样" value={tunnelSampleTotals.errors} suffix="条" tone={tunnelSampleTotals.errors > 0 ? "error" : "default"} />
                        <MetricTile label="部分采样" value={tunnelSampleTotals.partial} suffix="条" />
                      </MetricGrid>
                    </Section>
                  ) : null}

                  <AutoGrid minWidth={420}>
                    <Section
                      collapsible
                      storageKey="result-tunnel-trend" title="隧道吞吐趋势">
                      {tunnelChartRows.length ? <ReactECharts style={{ height: 300 }} option={tunnelThroughputChartOption(tunnelChartRows)} /> : <Alert type="info" showIcon message="暂无隧道采样数据，启动隧道链路测试后显示。" />}
                    </Section>
                    <Section title={tunnelChartProtocol === "tcp" ? "TCP 重传 / 发送接收差趋势" : "丢包率 / Jitter 趋势"}>
                      {tunnelChartRows.length ? <ReactECharts style={{ height: 300 }} option={tunnelChartProtocol === "tcp" ? tunnelTcpReliabilityChartOption(tunnelChartRows) : tunnelLossChartOption(tunnelChartRows)} /> : <Alert type="info" showIcon message="暂无隧道采样数据，启动网络链路测试后显示。" />}
                    </Section>
                  </AutoGrid>

                  <Section
                    collapsible
                    storageKey="result-tunnel-samples" title="隧道采样明细">
                    {tunnelDisplayRows.length > tunnelTableRows.length ? (
                      <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`长时间隧道测试已压缩展示，仅显示最近 ${tunnelTableRows.length} 个采样点；完整数据保留在任务结果和导出数据中。`} />
                    ) : null}
                    <Table<TunnelSampleRow>
                      {...dataTable<TunnelSampleRow>({ scrollX: 1300 })}
                      rowKey="key"
                      pagination={{ pageSize: 12, showSizeChanger: true }}
                      dataSource={tunnelTableRows}
                      columns={[
                        { title: "时间", dataIndex: "sampledAt", width: 180, render: (value: string, row) => row.final ? "最终汇总" : new Date(value).toLocaleString() },
                        { title: "Agent", dataIndex: "agent", width: 150 },
                        { title: "协议", dataIndex: "protocol", width: 90, render: (value: string) => value.toUpperCase() },
                        { title: "Server", dataIndex: "server", width: 170 },
                        { title: "发送吞吐", align: "right" as const, dataIndex: "sentMbps", width: 130, render: (value: number) => formatTunnelRate(value) },
                        { title: "接收吞吐", align: "right" as const, dataIndex: "receivedMbps", width: 130, render: (value?: number) => value === undefined ? "-" : formatTunnelRate(value) },
                        { title: "Retransmits", dataIndex: "retransmits", width: 120, render: (value?: number) => value ?? "-" },
                        { title: "Jitter(ms)", align: "right" as const, dataIndex: "jitterMs", width: 110, render: (value?: number) => value === undefined ? "-" : fixedNumber(value, 3) },
                        { title: "丢包率(%)", align: "right" as const, dataIndex: "lossPercent", width: 110, render: (value?: number) => value === undefined ? "-" : fixedNumber(value, 3) },
                        { title: "Lost/Total", width: 130, render: (_: unknown, row) => row.lostPackets === undefined ? "-" : `${row.lostPackets}/${row.packets ?? "-"}` },
                        { title: "状态", dataIndex: "error", width: 130, render: (value?: string, row?: TunnelSampleRow) => value ? <Text type="danger">{value}</Text> : <Tag color={row?.final ? "green" : "blue"}>{row?.final ? "done" : row?.status || "running"}</Tag> }
                      ]}
                    />
                  </Section>

                  <Collapse
                    items={[{ key: "tunnel-client-log", label: <SectionTitle title="iperf3 Client 原始日志" help="原始 JSON 日志仅用于与 Agent 文件对账。结果图表和采样明细已展示压测结论，因此默认收敛；需要排障时再展开查看或复制。" />, children: (
                    <Stack gap="md">
                      {tunnelClientLogJobs.length ? tunnelClientLogJobs.map((job) => (
                        <Section
                          collapsible
                          storageKey="result-compare" key={job.jobId || job.label} title={`${job.label} ${job.jobId || ""}`}>
                          <Stack gap="sm">
                            <Toolbar
                              dense
                              extra={<Button size="small" onClick={() => copyTunnelClientLog(job.iperf3ClientLog || "")}>复制日志</Button>}
                            >
                              <Tag color={job.iperf3ClientLogTruncated ? "orange" : "green"}>{job.iperf3ClientLogTruncated ? "已截断" : "完整日志"}</Tag>
                              <Text type="secondary">Agent路径: {job.iperf3ClientLogPath || "-"}</Text>
                            </Toolbar>
                            {job.iperf3ClientLogTruncated ? (
                              <Alert type="warning" showIcon message="本次 iperf3 client 日志超过 Agent 单次响应上限，页面展示最近一段完整 JSON 行；需要全量文件时请到 Agent 路径查看。" />
                            ) : null}
                            <Input.TextArea
                              rows={10}
                              readOnly
                              value={job.iperf3ClientLog || "终态响应暂未返回原始日志；如任务仍在运行，请等待完成后刷新。"}
                            />
                          </Stack>
                        </Section>
                      )) : (
                        <Text type="secondary">暂无终态 iperf3 client 原始日志。任务完成后 Agent 会返回 `iperf3.json` 内容。</Text>
                      )}
                    </Stack>
                    ) }]}
                  />
                  </>
                  ) : null}
                </Stack>
                ) : (
                  <EmptyGuide
                    icon={<CloudServerOutlined />}
                    title="当前记录不是网络链路专项"
                    reason="隧道链路结果只统计「专项诊断 › 网络链路专项」跑出的 iperf3 打流。当前展示的记录来自其它专项，所以这里没有发送/接收速率、丢包率和 Jitter。"
                    actions={
                      <>
                        <Button type="primary" onClick={() => { setAssetMode("none"); setRunDomain("tunnel"); setView("run"); }}>
                          去网络链路专项
                        </Button>
                        <Button onClick={() => setView("history")}>从历史对比恢复同专项任务</Button>
                      </>
                    }
                    preview={[
                      { label: "隧道链路总览", hint: "发送 / 接收 / 丢包 / Jitter" },
                      { label: "吞吐量时序", hint: "逐秒发送与接收速率" },
                      { label: "采样明细", hint: "按 Agent 与协议拆分" },
                      { label: "iperf3 原始日志", hint: "与 Agent 文件对账" }
                    ]}
                    extra={renderRecentHistory("tunnel")}
                    footnote="链路结果以 iperf3 服务端回报为准；只有客户端发送侧数据时，接收列会显示「—」而不是 0。"
                  />
                )
              ) : null}
              </Stack>
            </Card>
          )}
{view === "history" && (
            <Card bordered={false} title="历史任务对比">
              <Stack gap="md">
                <MetricGrid className="report-summary-grid">
                  <MetricTile label="历史任务" value={historyOverview.total} suffix="个" />
                  <MetricTile
                    label="完成率"
                    value={historyOverview.total > 0 ? fixedNumber(historyOverview.successRate, 1) : "—"}
                    suffix={historyOverview.total > 0 ? "%" : undefined}
                    tone={historyOverview.total > 0 ? (historyOverview.successRate >= 90 ? "success" : historyOverview.successRate >= 60 ? "warning" : "error") : "default"}
                    footnote={historyOverview.total > 0 ? undefined : "完成一次压测后才有完成率"}
                  />
                  <MetricTile
                    label="失败 / 运行中"
                    value={`${historyOverview.failed} / ${historyOverview.running}`}
                    tone={historyOverview.failed ? "error" : "default"}
                  />
                  <MetricTile label="远程任务" value={historyOverview.remote} suffix="个" />
                  <MetricTile
                    label="当前基线"
                    value={historyBaselineRow ? "已设置" : "未设置"}
                    tone={historyBaselineRow ? "success" : "default"}
                    footnote={historyBaselineRow ? historyBaselineRow.name : "在任务行「更多」中设为基线"}
                  />
                </MetricGrid>

                {history.length > 0 ? (
                  <Alert
                    type="info"
                    showIcon
                    message={`最近任务：${historyOverview.latestName}${historyOverview.latestAt ? `，开始于 ${new Date(historyOverview.latestAt).toLocaleString()}` : ""}`}
                    description="历史对比建议选择同一测试环境、同一数据规模、同一执行模式的任务；跨专项无法对比。"
                  />
                ) : null}

                <Toolbar
                  extra={
                    <>
                      <Text type="secondary">显示 {filteredHistory.length}/{history.length} 条 · 已选 {historyCompareIds.length} 条</Text>
                      <Button
                        type="link"
                        disabled={!historyKeyword && historyStatusFilter === "all" && historyModeFilter === "all" && historyDomainFilter === "all" && historyRangeFilter === "all"}
                        onClick={() => {
                          setHistoryKeyword("");
                          setHistoryStatusFilter("all");
                          setHistoryModeFilter("all");
                          setHistoryDomainFilter("all");
                          setHistoryRangeFilter("all");
                        }}
                      >
                        清空筛选
                      </Button>
                    </>
                  }
                >
                  <Input.Search
                    allowClear
                    placeholder="搜索任务 ID、名称、场景、Agent"
                    value={historyKeyword}
                    style={{ width: 260 }}
                    onChange={(event) => setHistoryKeyword(event.target.value)}
                  />
                  <Select
                    value={historyStatusFilter}
                    style={{ width: 120 }}
                    onChange={setHistoryStatusFilter}
        options={[
                      { value: "all", label: "全部状态" },
                      { value: "running", label: "运行中" },
                      { value: "done", label: "完成" },
                      { value: "failed", label: "失败" },
                      { value: "stopped", label: "已停止" },
                      { value: "interrupted", label: "已中断" }
                    ]}
                  />
                  <Select
                    value={historyModeFilter}
                    style={{ width: 120 }}
                    onChange={setHistoryModeFilter}
                    options={[
                      { value: "all", label: "全部模式" },
                      { value: "local", label: "本地" },
                      { value: "remote", label: "远程" }
                    ]}
                  />
                  <Select
                    value={historyDomainFilter}
                    style={{ width: 150 }}
                    onChange={setHistoryDomainFilter}
                    options={[
                      { value: "all", label: "全部专项" },
                      { value: "control", label: "控制层专项" },
                      { value: "business", label: "业务访问专项" },
                      { value: "wireguard", label: "客户端专项" },
                      { value: "tunnel", label: "网络链路专项" },
                      { value: "composite", label: "真实业务场景" }
                    ]}
                  />
                  <Select
                    value={historyRangeFilter}
                    style={{ width: 130 }}
                    onChange={setHistoryRangeFilter}
                    options={[
                      { value: "all", label: "全部时间" },
                      { value: "7d", label: "最近 7 天" },
                      { value: "30d", label: "最近 30 天" }
                    ]}
                  />
                </Toolbar>
                {historyCompareRows.length > 0 && (
                  <Section
                    title="历史任务对比"
                    description={`已选 ${historyCompareRows.length} 条任务${historyBaselineRow ? `，基线：${historyBaselineRow.name}` : ""}`}
                    extra={
                      <>
                        <Button size="small" onClick={exportHistoryCompareMarkdown} disabled={historyCompareRows.length < 2}>导出对比 Markdown</Button>
                        <Button size="small" onClick={exportHistoryCompareCsv} disabled={historyCompareRows.length < 2}>导出对比 CSV</Button>
                        <Button size="small" type="link" onClick={() => setHistoryCompareIds([])}>清空对比</Button>
                      </>
                    }
                  >
                    <Stack gap="sm">
                      {historyCompareSuggestions.length ? (
                        <Alert
                          type={historyCompareRows.length >= 2 ? "info" : "warning"}
                          showIcon
                          message={historyCompareRows.length >= 2 ? "对比要点" : "至少选择两条同专项任务才能得到差值"}
                          description={
                            <ul className="ui-list">
                              {historyCompareSuggestions.map((item, index) => <li key={index}>{item}</li>)}
                            </ul>
                          }
                        />
                      ) : null}
                      <Table
                        {...dataTable<HistoryCompareRow>({ scrollX: 1900, sticky: false })}
                        rowKey="id"
                        dataSource={historyCompareRows}
                        columns={[
                          {
                            title: "任务",
                            dataIndex: "name",
                            width: 260,
                            fixed: "left" as const,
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
                          tagCol({ title: "状态", dataIndex: "status", width: 90, render: (value: string) => runtimeStatusTag(value) }),
                          { title: "开始时间", dataIndex: "startedAt", width: 170, render: (value: string) => new Date(value).toLocaleString() },
                          nameCol({ title: "场景", dataIndex: "scenarios", width: 220 }),
                          nameCol({ title: "Agent", dataIndex: "agents", width: 220 }),
                          numCol({ title: "并发", dataIndex: "concurrency", width: 80 }),
                          ...historyCompareMetricColumns
                        ]}
                      />
                    </Stack>
                  </Section>
                )}
                <Table
                  {...dataTable<RunHistoryRecord>({ scrollX: 900 })}
                  pagination={{ pageSize: 10, showSizeChanger: false }}
                  rowKey="id"
                  locale={{
                    emptyText: history.length === 0 ? (
                      <EmptyGuide
                        icon={<HistoryOutlined />}
                        title="还没有历史任务"
                        reason="历史任务在压测开始、结束或中断时自动落盘，来源为 Manager 持久化或浏览器本地缓存。跑过一次任务后，这里可以按专项筛选、选基线并做横向对比。"
                        actions={
                          <Button type="primary" onClick={() => setView("run")}>去跑一次压测</Button>
                        }
                        preview={[
                          { label: "任务列表", hint: "名称、专项、执行模式、时间、样本量" },
                          { label: "对比基线", hint: "任选一条任务设为基线" },
                          { label: "对比结论", hint: "同专项任务之间的指标差值与建议" }
                        ]}
                      />
                    ) : (
                      <EmptyGuide
                        icon={<ClearOutlined />}
                        title="没有符合筛选条件的任务"
                        reason="当前关键字、状态、模式、专项或时间范围过滤后为空。放宽条件或清空筛选即可看到全部历史任务。"
                        actions={<Button onClick={() => { setHistoryKeyword(""); setHistoryStatusFilter("all"); setHistoryModeFilter("all"); setHistoryDomainFilter("all"); setHistoryRangeFilter("all"); }}>清空筛选</Button>}
                      />
                    )
                  }}
                  rowSelection={{
                    selectedRowKeys: historyCompareIds,
                    preserveSelectedRowKeys: true,
                    onChange: (keys) => {
                      const selected = keys.map(String).map((id) => history.find((record) => record.id === id)).filter((record): record is RunHistoryRecord => Boolean(record));
                      const domainOf = (record: RunHistoryRecord) => record.domain || ((record.businessJobs || []).length ? "business" : (record.wireGuardClientsJobs || []).length ? "wireguard" : (record.tunnelJobs || []).length ? "tunnel" : "control");
                      const domain = selected[0] ? domainOf(selected[0]) : "";
                      const comparable = selected.filter((record) => domainOf(record) === domain).map((record) => record.id);
                      if (comparable.length !== selected.length) message.warning("历史对比仅支持同一专项；已自动保留同专项任务。");
                      setHistoryCompareIds(comparable);
                    }
                  }}
                  dataSource={filteredHistory}
                  columns={[
                    {
                      title: "任务",
                      width: 280,
                      render: (_: unknown, record: RunHistoryRecord) => {
                        const scenarios = (record.scenarioNames || []).join(", ") || "-";
                        return (
                          <Stack gap="xs">
                            <Tooltip title={record.name}><Text strong ellipsis>{record.name}</Text></Tooltip>
                            <Text type="secondary" ellipsis style={{ fontSize: 12 }}>{record.id}</Text>
                            <Tooltip title={scenarios}><Text type="secondary" ellipsis style={{ fontSize: 12 }}>{scenarios}</Text></Tooltip>
                          </Stack>
                        );
                      }
                    },
                    tagCol({ title: "状态", dataIndex: "status", width: 92, render: (value: string) => runtimeStatusTag(value) }),
                    {
                      title: "专项",
                      width: 132,
                      render: (_: unknown, record: RunHistoryRecord) => {
                        const domain = record.domain || ((record.businessJobs || []).length ? "business" : (record.wireGuardClientsJobs || []).length ? "wireguard" : (record.tunnelJobs || []).length ? "tunnel" : "control");
                        const label = ({ control: "控制层", business: "业务访问", wireguard: "客户端", tunnel: "网络链路", composite: "真实业务" } as Record<string, string>)[domain] || "-";
                        return (
                          <Stack gap="xs">
                            <Text>{label}</Text>
                            <Text type="secondary" style={{ fontSize: 12 }}>{record.mode === "remote" ? "远程" : "本地"}</Text>
                          </Stack>
                        );
                      }
                    },
                    {
                      title: "时间",
                      width: 132,
                      render: (_: unknown, record: RunHistoryRecord) => (
                        <Tooltip title={`开始 ${new Date(record.startedAt).toLocaleString()} / 更新 ${new Date(record.updatedAt).toLocaleString()}`}>
                          <Stack gap="xs">
                            <Text>{historyStamp(record.startedAt)}</Text>
                            <Text type="secondary" style={{ fontSize: 12 }}>更新 {historyStamp(record.updatedAt)}</Text>
                          </Stack>
                        </Tooltip>
                      )
                    },
                    numCol({ title: "样本", width: 76, render: (_: unknown, record: RunHistoryRecord) => historySampleCount(record) }),
                    actionCol({
                      title: "操作",
                      width: 150,
                      render: (_: unknown, record: RunHistoryRecord) => (
                        <Space size={4}>
                          <Button size="small" type="primary" onClick={() => restoreHistoryRecord(record)}>恢复</Button>
                          <Dropdown
                            menu={{
                              items: [
                                { key: "html", label: "导出专项 HTML", onClick: () => exportHistoryHtmlReport(record) },
                                { key: "word", label: "导出专项 Word", onClick: () => exportHistoryHtmlReport(record, true) },
                                { type: "divider" as const },
                                {
                                  key: "baseline",
                                  label: historyBaselineId === record.id ? "已是基线" : "设为对比基线",
                                  disabled: historyBaselineId === record.id,
                                  onClick: () => setHistoryBaseline(record)
                                },
                                { type: "divider" as const },
                                { key: "remove", label: "删除该任务", danger: true, onClick: () => removeHistoryRecord(record.id) }
                              ]
                            }}
                          >
                            <Button size="small">更多</Button>
                          </Dropdown>
                        </Space>
                      )
                    })
                  ]}
                />
                <ActionBar
                  primary={
                    <>
                      <Button onClick={refreshHistory}>刷新历史</Button>
                      <Button onClick={clearHistoryBaseline} disabled={!historyBaselineId}>清除基线</Button>
                    </>
                  }
                  note={`当前来源：${historySource === "manager" ? "Manager 持久化" : "浏览器本地缓存"}`}
                  secondary={
                    <>
                      <Button type="link" onClick={() => setView("result")}>查看当前结果</Button>
                      <Button type="link" onClick={() => openSpecialtyReport()}>去专项报告</Button>
                    </>
                  }
                />
              </Stack>
            </Card>
          )}
{view === "report" && (
            <Card bordered={false} title="专项报告">
              <Stack gap="md">
                <Section
                  collapsible
                  storageKey="report-scope"
                  title="报告范围"
                  description="专项报告只分析选中的测试专项；综合评估用于汇总全部专项证据。专项没有结果时仍可进入查看缺口，或先从历史对比恢复同专项任务。"
                >
                  <Space wrap>
                    <Segmented
                      options={[{ label: "当前专项", value: "specialty" }, { label: "综合评估", value: "composite" }]}
                      value={reportScope}
                      onChange={(value) => setReportScope(value as ReportScope)}
                    />
                    {reportScope === "specialty" ? <>
                      <Text strong>专项：</Text>
                      <Select
                        aria-label="选择报告专项"
                        value={reportDomainSelection}
                        style={{ minWidth: 220 }}
                        options={reportDomainOptions.map((item) => ({
                          value: item.value,
                          label: `${item.label} · ${item.available ? "已有结果" : "暂无结果"}`
                        }))}
                        onChange={(value) => setReportDomainSelection(value as SpecialtyReportDomain)}
                      />
                      <Tag color={selectedReportDomainOption.available ? "green" : "default"}>
                        {selectedReportDomainOption.available ? "已有可用证据" : "暂无当前结果"}
                      </Tag>
                    </> : <Tag color="blue">全部专项汇总</Tag>}
                  </Space>
                </Section>
                <MetricGrid>
                  <MetricTile label={reportScope === "composite" ? "报告完整度" : "当前专项覆盖"} value={reportOverview.coverage} tone={reportReadyCount === reportCoverageRows.length ? "success" : reportReadyCount ? "warning" : "error"} footnote="已覆盖模块 / 总模块" />
                  {reportScope === "composite" ? <>
                    <MetricTile label="控制样本" value={reportOverview.controlSamples} tone={reportOverview.controlSamples ? "brand" : "default"} />
                    <MetricTile label="业务请求" value={reportOverview.businessRequests} tone={reportOverview.businessRequests ? "brand" : "default"} />
                    <MetricTile label="客户端 Ready" value={reportOverview.wireGuardReady} footnote="Ready / 总客户端" />
                    <MetricTile label="隧道采样" value={reportOverview.tunnelSamples} suffix="条" />
                    <MetricTile label="原始证据" value={reportOverview.rawEvidence} tone={reportOverview.rawEvidence === "有" ? "success" : "warning"} />
                  </> : null}
                </MetricGrid>

                {!hasExportableData() ? (
                  <Alert
                    type="info"
                    showIcon
                    message="当前没有可导出的结果"
                    description="请先执行一次压测，或在「历史对比」中恢复一次同专项任务，再回到本页导出。"
                    action={<Button size="small" onClick={() => setView("history")}>去历史对比</Button>}
                  />
                ) : reportPlanSuggestions.some((item) => !item.includes("已覆盖") && !item.includes("完整")) ? (
                  <Alert
                    type="warning"
                    showIcon
                    message={reportScope === "composite" ? `综合评估完整度 ${reportReadyCount}/${reportCoverageRows.length}，以下专项会影响整体结论` : `${currentReportDomainLabel}专项结果需要关注`}
                    description={
                      <ul className="ui-list">
                        {reportPlanSuggestions.map((item, index) => <li key={index}>{item}</li>)}
                      </ul>
                    }
                  />
                ) : (
                  <Alert type="success" showIcon message={reportScope === "composite" ? `综合评估完整度 ${reportReadyCount}/${reportCoverageRows.length}，证据链完整，可作为一次整体性能测试交付。` : `当前${currentReportDomainLabel}结果已覆盖，可导出专项性能报告。`} />
                )}

                <Section
                  title={reportScope === "composite" ? "综合评估范围与数据完整度" : "当前专项范围与数据完整度"}
                  description={reportScope === "composite" ? "综合报告结构：测试信息 → 容量结论 → 控制层 → 业务层 → 客户端池 → 隧道链路 → 原始证据" : `本次导出只聚焦${currentReportDomainLabel}，不会因为其他专项未执行而阻止导出。`}
                >
                  <Table
                    {...dataTable({ sticky: false })}
                    rowKey="key"
                    dataSource={reportCoverageRows}
                    columns={[
                      nameCol({ title: "模块", dataIndex: "domain", width: 150 }),
                      tagCol({
                        title: "状态",
                        dataIndex: "status",
                        render: (value: string) => value === "ready"
                          ? <Tag color="green">已覆盖</Tag>
                          : value === "warn"
                            ? <Tag color="orange">需关注</Tag>
                            : <Tag color="red">缺少</Tag>
                      }),
                      { title: "报告内容", dataIndex: "content" },
                      nameCol({ title: "当前证据", dataIndex: "evidence", width: 240 })
                    ]}
                  />
                </Section>

                <Section
                  collapsible
                  storageKey="report-format" title="格式选择建议" description="同一次执行的数据，按用途选择格式即可，不需要全部导出">
                  <KeyValueList
                    columns={2}
                    items={[
                      { label: "HTML", value: "当前任务报告：监控截图、诊断与明细，附监控 JSON/CSV 下载" },
                      { label: "Markdown", value: "交付底稿：便于撰写结论并转 Word / PDF" },
                      { label: "JSON", value: "二次分析：仅保留本任务实际执行结果与监控原始采样" },
                      { label: "CSV", value: "Excel 透视：按 section 拆分明细" }
                    ]}
                  />
                  <div className="ui-field-hint" style={{ marginTop: 8 }}>
                    注意：业务吞吐与隧道吞吐口径不同 —— 业务层反映授权应用访问链路，隧道链路反映 iperf3 对 WireGuard 通道的独立压测。
                  </div>
                </Section>

                <ActionBar
                  sticky
                  primary={
                    <>
                      <Button type="primary" onClick={exportHtmlReport} disabled={!hasExportableData()}>导出 HTML 报告</Button>
                      <Button onClick={previewHtmlReport} disabled={!hasExportableData()}>预览</Button>
                      <Dropdown
                        disabled={!hasExportableData()}
                        menu={{
                          items: [
                            { key: "markdown", label: "导出 Markdown", onClick: exportMarkdownReport },
                            { key: "copy-markdown", label: "复制 Markdown 到剪贴板", onClick: copyMarkdownReport },
                            { key: "json", label: "导出 JSON", onClick: exportJsonReport },
                            { key: "csv", label: "导出 CSV", onClick: exportCsvReport },
                            { type: "divider" },
                            { key: "print", label: "打印 / 另存为 PDF", onClick: printHtmlReport }
                          ]
                        }}
                      >
                        <Button>其他格式</Button>
                      </Dropdown>
                    </>
                  }
                  note={hasExportableData() ? null : "需要先有结果数据才能导出"}
                  secondary={
                    <>
                      <Button type="link" onClick={() => { setResultSubView(reportDomainSelection === "realBusiness" ? "scenario" : reportDomainSelection); setView("result"); }} disabled={!hasExportableData()}>查看结果</Button>
                      <Button type="link" onClick={() => setView("history")}>从历史对比恢复</Button>
                    </>
                  }
                />
              </Stack>
            </Card>
          )}
    </>
  );
}
