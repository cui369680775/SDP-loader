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
import { controlScenarioFreshProduces } from "./scenarioBuilder";
import type { ControlLoadPhase } from "./scenarioBuilder";
import type { TunnelSampleRecord, TunnelSummary } from "./tunnelResult";
import type { ScenarioAssignment, UnifiedLoadPlan, UnifiedLoadStage } from "./loadModel";
import type { BusinessTrendPoint } from "./businessResult";
import type { WorkloadPlan } from "./workloadPlan";
import type { MonitoringConfig, MonitoringNodeConfig, MonitoringSnapshot, MonitoringSource } from "./monitoringTypes";
import type { ViewKey, MonitoringRunEntry, NavKey, ResultSubView, SpecialtyReportDomain, RunDomain, ControlWorkStep, BusinessWorkStep, ClientWorkStep, TunnelWorkStep, CompositeWorkStep, AssetMode, BuildInfo, RemoteStartResponse, RemoteStatusResponse, RemoteJobFileResponse, DebugResult, BusinessDebugResult, BusinessLoadPhase, ReadinessRow, TunnelSampleRow, WireGuardClientHealthRow, DebugStepView, SSHAgentForm, RealBusinessAssetKind, RealBusinessFlowAssetOption, WireGuardContextStats, HistoryCompareRow, CsvShardInfo } from "./AppShellJmxV5Controller";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import { RealBusinessFlowEditor } from "./RealBusinessFlowEditor";
import { RuntimeFailureSamples } from "./RuntimeFailureSamples";
import { StabilityVerificationPanel } from "./StabilityVerificationPanel";
import { RealBusinessAdvancedConfig } from "./RealBusinessAdvancedConfig";
import { isWebMode } from "./webMode";

function wireGuardModeMessage(agent: Agent): string {
  const capability = agent.capability_status?.wireguard_namespace;
  return typeof capability?.mode_message === "string" ? capability.mode_message : "";
}

function wireGuardCapabilityTooltip(agent: Agent): string {
  return wireGuardModeMessage(agent) || agent.capability_status?.wireguard_namespace?.error || "WireGuard 网络命名空间能力";
}

function wireGuardCapabilityLabel(agent: Agent): string {
  return agent.capability_status?.wireguard_namespace?.resolved_mode === "userspace" ? "多WG·用户态" : "多WG";
}

export function AppShellJmxV5ContentB() {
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
    DEFAULT_PUBLIC_KEY,
    DEFAULT_SEED_ADMIN_BASE_URL,
    DEFAULT_USERS_CSV_PATH,
    DEFAULT_WIREGUARD_PEER_PUBLIC_KEY,
    DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC,
    DatabaseOutlined,
    DatePicker,
    DesktopOutlined,
    EmptyGuide,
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
    FolderOpenOutlined,
    FundProjectionScreenOutlined,
    HISTORY_BASELINE_KEY,
    HelpTip,
    HistoryOutlined,
    Input,
    InputNumber,
    InlineText,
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
    ResizableHeaderCell,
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
    agentKernelText,
    agentResourceRows,
    agentStatusTag,
    agentTaskSummary,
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
    controlErrorRanking,
    controlFailureSamples,
    controlFailureTotal,
    controlInterfacePageSize,
    controlLatencyChartOption,
    controlLibraryVariableFlowRows,
    controlLiveObservation,
    controlLoadPlan,
    controlLoadTotalDuration,
    controlResultColumnWidths,
    controlResultMatchesSubView,
    controlResultSuggestions,
    controlScenarioOptions,
    controlScenarioOutputVars,
    controlSelectedScenarioIds,
    controlStageRows,
    controlStepAssetOutputVars,
    controlStopRequestedRef,
    controlThreeStageInvalid,
    controlThreeStageMaxConcurrency,
    controlThroughputChartOption,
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
    layeredResultColumns,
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
    resizableLayeredResultColumns,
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
    openOfflineBundleFolder,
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
    trendOverview,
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
    uninstallAgentFromHost,
    updateAgent,
    updateAgentAuthToken,
    updateAgentPolicy,
    updateBusinessExtractor,
    updateBusinessScenarioInterfaces,
    updateBusinessScenarioMode,
    updateBusinessScenarioStepWeight,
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
  const checkWireGuard = (agent: Agent) => Modal.confirm({
    title: `检测 WireGuard · ${agentDisplayName(agent)}`,
    content: "将创建并清理临时网络命名空间与网卡；内核不支持时尝试加载 wireguard 模块，不安装内核包或重启系统。",
    okText: "检测并加载模块",
    cancelText: "取消",
    onOk: async () => {
      try {
        const result = await proxyAgent(agent.base_url, "/api/wireguard/preflight", "POST", { load_module: true }) as {
          available?: boolean;
          error?: string;
          kernel_available?: boolean;
          userspace_available?: boolean;
          resolved_mode?: string;
          resolved_mode_reason?: string;
        };
        await fetchAgents();
        const userspaceFallback = result.resolved_mode === "userspace";
        Modal.info({
          title: result.available
            ? "WireGuard 实测可用"
            : userspaceFallback ? "WireGuard 将使用用户态" : "WireGuard 未就绪",
          content: result.available
            ? `临时网卡创建、wg 查询与清理均成功。${userspaceFallback ? "当前内核不支持 WireGuard，已自动回退到用户态 wireguard-go。" : ""}`
            : userspaceFallback
              ? `内核态不可用（${result.error || "内核不支持"}），但已检测到 wireguard-go，创建隧道时会自动使用用户态模式。`
              : result.error || "检测未通过",
        });
      } catch (error) {
        message.error(`WireGuard 检测失败，请确认 Agent 已更新：${(error as Error).message}`);
      }
    },
  });
  const businessWorkMode = assetMode === "none" && (businessWorkStep === "interfaces" || businessWorkStep === "scenarios")
    ? "execution" as BusinessWorkStep
    : businessWorkStep;
  const latestWireGuardContextError = [...businessLog].reverse().find((line) => line.startsWith("客户端专项上下文生成失败:"));
  return (
    <>
{view === "run" && (
            <Card bordered={false}>
              <Stack gap="md">
                  <Space wrap>
                    <Tag color="green">当前生效环境：{activeEnvironment.name || "未命名环境"}</Tag>
                    <Text type="secondary">{`${activeEnvironment.controllerScheme}://${activeEnvironment.controllerHost}:${activeEnvironment.controllerPort}`}</Text>
                    <Button type="link" size="small" onClick={() => setView("environment")}>切换测试环境</Button>
                  </Space>
                  {runDomain !== "env" && assetMode === "none" ? renderMonitoringServicePicker() : null}
                {runDomain === "env" && (
                  <Section
                    title={<SectionTitle title="终端管理" help="终端管理用于管理远程 Agent、确认节点在线状态、版本、namespace/WireGuard 能力、iperf3 能力，并配置多 Agent 分压比例。" />}
                  >
                    <Stack gap="md">
                      {agents.some((agent) => agent.status === "connecting") ? (
                        <Alert
                          type="info"
                          showIcon
                          message={`系统正在等待 ${agents.filter((agent) => agent.status === "connecting").length} 个反向 Agent 建立连接（心跳周期 1~3 秒内自动连入），请稍候...`}
                        />
                      ) : null}
                      <MetricGrid className="agent-summary-grid">
                        <MetricTile
                          label="在线节点"
                          value={
                            agentsRefreshing
                              ? "探测中"
                              : agents.some((agent) => agent.status === "connecting")
                                ? `${agents.filter((agent) => agent.status === "online").length}/${agents.length} (${agents.filter((agent) => agent.status === "connecting").length} 回连中)`
                                : `${agents.filter((agent) => agent.status === "online").length}/${agents.length}`
                          }
                          tone={
                            agentsRefreshing
                              ? "warning"
                              : agents.some((agent) => agent.status === "connecting")
                                ? "warning"
                                : agents.length && agents.every((agent) => agent.status === "online")
                                  ? "success"
                                  : agents.some((agent) => agent.status === "online")
                                    ? "warning"
                                    : "error"
                          }
                        />
                        <MetricTile label="版本达标" value={`${agents.filter((agent) => agentUpdateState(agent).status === "latest").length}/${agents.length}`} />
                        <MetricTile label="多 WG 能力" value={`${agents.filter((agent) => agent.namespace_mode).length}/${agents.length}`} />
                        <MetricTile label="iperf3 可用" value={`${agents.filter((agent) => agent.iperf3_available).length}/${agents.length}`} />
                      </MetricGrid>
                      <Section
                        collapsible
                        storageKey="terminal-manual"
                        title="手动接入 Agent"
                        description="填写远端 Agent 的访问地址后保存并探测；Token 需与安全安装命令保持一致。"
                        extra={<Button size="small" type="primary" onClick={saveManualAgent}>保存并探测</Button>}
                      >
                        <FieldGrid columns={3}>
                          <Field label="Agent 地址" required>
                            <Input placeholder="http://192.168.91.201:60442" value={agentBaseUrl} onChange={(e) => setAgentBaseUrl(e.target.value)} />
                          </Field>
                          <Field label="名称" hint="可选，便于在列表中识别节点">
                            <Input placeholder="可选" value={agentName} onChange={(e) => setAgentName(e.target.value)} />
                          </Field>
                          <Field label="Token" hint="可选；与安全安装命令保持一致">
                            <Input.Password value={agentToken} onChange={(e) => setAgentToken(e.target.value)} />
                          </Field>
                        </FieldGrid>
                      </Section>
                      <Section
                        collapsible
                        storageKey="terminal-pool-assets"
                        title="客户端池资产"
                        description="客户端池归属各 Agent，跨验收项复用（在线用户数建池 → 并发/新建连接复用）。到期后 Agent 后台自动回收；每次复用自动续期。"
                      >
                        <FieldGrid columns={3}>
                          <Field label="池 TTL（小时）" hint="默认 2 小时，可配 0.25–24 小时。建池时下发，复用时续期。">
                            <InputNumber
                              min={0.25}
                              max={24}
                              step={0.5}
                              style={{ width: "100%" }}
                              value={Number(model.wireguardClientSim.poolTTLHours || 2)}
                              onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, poolTTLHours: Math.min(24, Math.max(0.25, Number(v) || 2)) } })}
                            />
                          </Field>
                        </FieldGrid>
                      </Section>
                      <Toolbar extra={<Text type="secondary">共 {agents.length} 个节点</Text>}>
                        <Button loading={agentsRefreshing} onClick={() => fetchAgents()}>刷新 Agent</Button>
                        <Button loading={runtimeCheckLoading} onClick={runRuntimeCheck}>环境自检</Button>
                        <Button onClick={showInstallCommand}>Agent 手册</Button>
                        <Button onClick={copyInstallCommand}>复制安装 / 更新命令</Button>
                        {isWebMode() ? null : (
                          <Button icon={<FolderOpenOutlined />} onClick={openOfflineBundleFolder}>打开离线安装包目录</Button>
                        )}
                      </Toolbar>
                      {!model.tunnel.reverse ? renderSSHManagedAgentPanel() : null}
                      <Table
                        {...dataTable<Agent>({ scrollX: 888 })}
                        pagination={{ pageSize: 8, showSizeChanger: false }}
                        className="ui-table agent-table"
                        rowKey="id"
                        locale={{
                          emptyText: (
                            <EmptyGuide
                              icon={<DesktopOutlined />}
                              title="还没有 Agent 连入"
                              reason="Agent 通过反向心跳连到 Manager；Manager 启动后节点会在 1~3 秒内自动连入。若节点已装好但一直不出现，先确认它指向的 Manager 地址和 Token 与本页一致。"
                              actions={
                                <>
                                  <Button onClick={() => fetchAgents()} loading={agentsRefreshing}>刷新 Agent</Button>
                                  <Button onClick={showInstallCommand}>查看 Agent 手册</Button>
                                  <Button type="primary" onClick={copyInstallCommand}>复制安装 / 更新命令</Button>
                                </>
                              }
                              preview={[
                                { label: "节点状态", hint: "在线 / 回连中 / 离线与最近心跳" },
                                { label: "版本与安装包", hint: "是否与当前 Manager 一致" },
                                { label: "资源与网络", hint: "CPU、内存、网卡与 iperf3 可用性" }
                              ]}
                            />
                          )
                        }}
                        dataSource={agents}
                        rowClassName={(agent: Agent) => agent.status === "online" ? "agent-row-online" : agent.status === "connecting" ? "agent-row-connecting" : "agent-row-offline"}
                        tableLayout="fixed"
                        columns={[
                          {
                            title: "节点",
                            width: 196,
                            fixed: "left",
                            render: (_, agent: Agent) => (
                              <Stack gap="xs">
                                <Space size={6} wrap>
                                  <Input
                                    size="small"
                                    style={{ width: 150 }}
                                    defaultValue={agentDisplayName(agent)}
                                    placeholder={agentHostName(agent) || "默认使用节点IP"}
                                    onPressEnter={(e) => saveAgentDisplayName(agent, e.currentTarget.value)}
                                    onBlur={(e) => saveAgentDisplayName(agent, e.currentTarget.value)}
                                  />
                                  {agent.status === "connecting" ? (
                                    <Tooltip title={`Manager 启动后正在等待该 Agent 发起反向心跳（预计数秒内自动连入）。${agent.last_seen ? `上次在线：${new Date(agent.last_seen).toLocaleString()}` : ""}`}>
                                      {agentStatusTag(agent.status, agentsRefreshing)}
                                    </Tooltip>
                                  ) : (
                                    agentStatusTag(agent.status, agentsRefreshing)
                                  )}
                                  {agent.transport === "ssh_tunnel" ? <Tag color="geekblue">SSH托管</Tag> : null}
                                  {agent.local ? <Tag color="green">本机</Tag> : agent.auth_configured ? <Tag color="blue">Token</Tag> : <Tag>无Token</Tag>}
                                </Space>
                                <Text type="secondary" ellipsis>{agent.base_url || "-"}</Text>
                                <Text type="secondary" ellipsis>ID: {agent.id || "-"}</Text>
                                <Space size={4} wrap>
                                  {(agent.allowed_roles || []).map((role) => <Tag key={role} color="blue">用途:{role}</Tag>)}
                                  {Object.entries(agent.labels || {}).map(([key, value]) => <Tag key={`${key}=${value}`}>{key}={value}</Tag>)}
                                </Space>
                              </Stack>
                            )
                          },
                          {
                            title: "版本",
                            dataIndex: "version",
                            width: 104,
                            render: (_: unknown, agent: Agent) => {
                              const state = agentUpdateState(agent);
                              return (
                                <Stack gap="xs">
                                  <Tooltip title={state.status === "latest" ? (agent.version || state.label) : `${agent.version || "版本未知"} (${state.label})`}>
                                    <Tag color={state.color}>{state.status === "latest" ? (agent.version || state.label) : `${agent.version || "版本未知"} (${state.label})`}</Tag>
                                  </Tooltip>
                                  <Tooltip title={agent.bundle_revision || "远端尚未上报构建清单"}><Text type="secondary" ellipsis>{agentBuildRevisionLabel(agent)}</Text></Tooltip>
                                  {agent.bundle_mismatch ? <Tooltip title={agent.bundle_mismatch_reason || "安装包修订不一致"}><Tag color="warning">安装包不一致</Tag></Tooltip> : null}
                                </Stack>
                              );
                            }
                          },
                          {
                            title: "资源",
                            width: 164,
                            render: (_, agent: Agent) => {
                              const rows = agentResourceRows(agent);
                              return (
                                <Stack gap="xs">
                                  <Tooltip title={`${rows.os}${agentKernelText(agent) ? ` · 内核 ${agentKernelText(agent)}` : ""}`}><Text strong ellipsis>系统：{rows.os}</Text></Tooltip>
                                  <Tooltip title={rows.cpu}><Text ellipsis>CPU：{rows.cpu}</Text></Tooltip>
                                  <Tooltip title={rows.memory}><Text type="secondary" ellipsis>内存：{rows.memory}</Text></Tooltip>
                                  <Tooltip title={rows.disk}><Text type="secondary" ellipsis>磁盘：{rows.disk}</Text></Tooltip>
                                </Stack>
                              );
                            }
                          },
                          {
                            title: "能力",
                            width: 176,
                            render: (_, agent: Agent) => (
                              <Stack gap="xs">
                                <Space size={4} wrap>
                                  {(agent.capabilities || []).map((capability) => <Tag key={capability} color="green">{capability}</Tag>)}
                                  {capabilityTag(agent.namespace_business_pool, "客户端池", "客户端池缺失")}
                                  {capabilityTag(agent.wg_loader, "wg-loader", "wg-loader缺失", true)}
                                  <Tooltip title={wireGuardCapabilityTooltip(agent)}>{capabilityTag(agent.namespace_mode, wireGuardCapabilityLabel(agent), "多WG未就绪", true)}</Tooltip>
                                  {capabilityTag(agent.iperf3_available, "iperf3", "iperf3不可用")}
                                </Space>
                              </Stack>
                            )
                          },
                          {
                            title: "状态",
                            width: 136,
                            render: (_, agent: Agent) => {
                              const task = agentTaskSummary(agent);
                              return (
                                <Stack gap="xs">
                                  <Tooltip title={`已下发任务总数 ${task.total}，其中执行中 ${task.running}，已执行完成 ${task.finished}`}>
                                    <Text>任务 {task.running} / {task.finished}</Text>
                                  </Tooltip>
                                  <Tooltip title={agent.last_seen ? new Date(agent.last_seen).toLocaleString() : "尚未上报心跳"}>
                                    <Text type="secondary" ellipsis style={{ fontSize: 12 }}>最近 {agent.last_seen ? new Date(agent.last_seen).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "-"}</Text>
                                  </Tooltip>
                                  {agent.last_error ? <Tooltip title={agent.last_error}><Tag color="red" style={{ marginInlineEnd: 0 }}>连接异常</Tag></Tooltip> : null}
                                </Stack>
                              );
                            }
                          },
                          actionCol({
                            title: "操作",
                            width: 112,
                            render: (_: unknown, agent: Agent) => agent.local ? (
                              <Space size={4}>
                                <Tooltip title="本机节点随 Manager 安装，无需部署、更新或卸载">
                                  <Button size="small" onClick={() => diagnoseAgent(agent)}>诊断</Button>
                                </Tooltip>
                              </Space>
                            ) : (
                              <Space size={4}>
                                {agent.status === "connecting" ? (
                                  <Tooltip title="Agent 正在等待反向心跳建立连接（预计数秒内自动连入），无需手动恢复">
                                    <Button size="small" disabled loading>等待回连</Button>
                                  </Tooltip>
                                ) : agent.status !== "online" && agent.base_url.startsWith("reverse://") ? (
                                  <Tooltip title="清除 Manager 保存的过期凭据，等待仍在运行的 Agent 自动重新认证">
                                    <Button size="small" type="primary" onClick={() => recoverReverseAgentConnection(agent)}>恢复连接</Button>
                                  </Tooltip>
                                ) : (
                                  <Tooltip title={agent.status !== "online" && agentUpdateState(agent).status !== "latest" ? "Agent 当前离线；点击后会先重新探测，无法连接时将直接给出恢复建议" : undefined}>
                                    <Button
                                      size="small"
                                      type={agentUpdateState(agent).status === "latest" ? "default" : "primary"}
                                      disabled={agentUpdateState(agent).status === "latest"}
                                      onClick={() => updateRemoteAgent(agent)}
                                    >
                                      {agentUpdateState(agent).status === "latest" ? "已最新" : "更新"}
                                    </Button>
                                  </Tooltip>
                                )}
                                <Dropdown
                                  menu={{
                                    items: [
                                      { key: "diagnose", label: "诊断连通性", onClick: () => diagnoseAgent(agent) },
                                      { key: "wireguard", label: "检测 / 加载 WireGuard 模块", disabled: agent.status !== "online", onClick: () => checkWireGuard(agent) },
                                      { key: "policy", label: "用途 / 标签", onClick: () => openAgentPolicy(agent) },
                                      { key: "runtime", label: "查看运行信息", onClick: () => showAgentRuntimeInfo(agent) },
                                      { key: "token", label: "修改 Token", onClick: () => editAgentToken(agent) },
                                      ...(agent.status !== "online" && agent.base_url.startsWith("reverse://")
                                        ? [{ key: "update", label: agentUpdateState(agent).status === "latest" ? "已是最新版本" : "更新版本", disabled: agentUpdateState(agent).status === "latest", onClick: () => updateRemoteAgent(agent) }]
                                        : []),
                                      ...(agent.transport === "ssh_tunnel"
                                        ? [{ key: "disconnect", label: "断开 SSH 隧道", onClick: () => disconnectSSHAgent(agent) }]
                                        : []),
                                      { type: "divider" as const },
                                      { key: "uninstall", label: "卸载 Agent（清理压测现场）", danger: true, onClick: () => uninstallAgentFromHost(agent) },
                                      { key: "delete", label: "删除该节点", danger: true, onClick: () => deleteAgent(agent) }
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
                      <Modal
                        open={Boolean(agentPolicyTarget)}
                        title={agentPolicyTarget ? `Agent 用途和标签 - ${agentDisplayName(agentPolicyTarget)}` : "Agent 用途和标签"}
                        okText="保存"
                        cancelText="取消"
                        confirmLoading={agentPolicySaving}
                        onOk={saveAgentPolicy}
                        onCancel={() => setAgentPolicyTarget(null)}
                      >
                        <Stack gap="sm">
                          <Text type="secondary">能力由 Agent 自动探测；用途是管理员授权，标签只用于筛选，不会自动授予压测权限。</Text>
                          <Select
                            mode="multiple"
                            style={{ width: "100%" }}
                            value={agentPolicyRoles}
                            onChange={setAgentPolicyRoles}
                            options={[
                              { value: "load_generator", label: "压测执行端" },
                              { value: "monitor_collector", label: "资源采集端" },
                              { value: "network_client", label: "网络测试客户端" },
                              { value: "network_server", label: "网络测试服务端" }
                            ]}
                            placeholder="授权 Agent 用途"
                          />
                          <Input.TextArea rows={6} value={agentPolicyLabels} onChange={(event) => setAgentPolicyLabels(event.target.value)} placeholder={'{"environment":"production","zone":"shanghai-a"}'} />
                        </Stack>
                      </Modal>
                    </Stack>
                  </Section>
                )}
                {runDomain === "composite" && (
                  <Section
                    title={<SectionTitle title="真实业务场景" help="勾选本次要模拟的用户行为（可多选），分别填写每组用户数、执行时长与爬坡时间；验收口径、阶梯负载曲线收在高级配置中，流程细节收在下方的场景流程与流程树编排中。" />}
                  >
                    <Stack gap="md">
                      {compositeWorkStep === "status" ? (
                        <Stack gap="sm">
                          <Button onClick={() => setCompositeWorkStep("scenario")}>返回真实业务场景</Button>
                        </Stack>
                      ) : null}
                      {compositeWorkStep === "scenario" && (
                        <Stack gap="sm">
                          <StabilityVerificationPanel
                            value={model.workloadPlan || migrateLegacyWorkloadPlan(model).plan}
                            running={compositeRunning}
                            disabled={running || tunnelRunning || businessRunning || wireGuardClientsRunning}
                            onChange={applyWorkloadPlan}
                            onStart={() => confirmStartWithReadiness("真实业务场景", startCompositeScenario, realBusinessReadinessRows)}
                            advancedContent={(
                              <RealBusinessAdvancedConfig
                                plan={model.workloadPlan || migrateLegacyWorkloadPlan(model).plan}
                                onPlanChange={applyWorkloadPlan}
                                loadPlan={realBusinessUnifiedLoadPlan}
                                onLoadPlanChange={patchRealBusinessUnifiedLoadPlan}
                              />
                            )}
                          />
                            <Section
                              collapsible
                              defaultCollapsed
                              storageKey="composite-template-maintenance"
                              title="场景流程维护"
                              description="维护上方各用户行为引用的场景流程（在线保持、业务访问、登录登出循环、访问后退出）；日常测试只需在上方勾选行为并填写用户数与执行时长。"
                            extra={
                              <Space size={8}>
                                <Button size="small" type="primary" onClick={addRealBusinessScenario}>新增场景</Button>
                                <Button size="small" onClick={duplicateRealBusinessScenario} disabled={!activeRealBusinessScenario}>复制场景</Button>
                                <Button
                                  size="small"
                                  danger
                                  disabled={!activeRealBusinessScenario || model.realBusiness.scenarios.length <= 1}
                                  onClick={() => activeRealBusinessScenario && deleteRealBusinessScenario(activeRealBusinessScenario.id)}
                                >
                                  删除场景
                                </Button>
                              </Space>
                            }
                          >
                            <FieldGrid columns={3}>
                              <Field label="当前场景">
                                <Select
                                  style={{ width: "100%" }}
                                  value={activeRealBusinessScenario?.id}
                                  options={model.realBusiness.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))}
                                  onChange={(v) => patchRealBusiness({ activeScenarioId: v })}
                                />
                              </Field>
                              <Field label="场景名称">
                                <Input
                                  value={activeRealBusinessScenario?.name}
                                  onChange={(e) => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { name: e.target.value })}
                                />
                              </Field>
                              <Field label="执行模式" hint="决定同一虚拟用户内多个动作的组织方式">
                                <Select
                                  style={{ width: "100%" }}
                                  value={activeRealBusinessScenario?.mode || "transactional"}
                                  options={REAL_BUSINESS_JOURNEY_MODE_OPTIONS}
                                  onChange={(v) => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { mode: v as RealBusinessScenario["mode"] })}
                                />
                              </Field>
                            </FieldGrid>
                          </Section>
                          <Section
                      collapsible
                      storageKey="composite-tree"
                      title="流程树编排" description="真实业务场景只在这里定义用户动作顺序、嵌套关系和变量流；控制层场景、业务接口和客户端动作作为可复用资产插入。">
                            {activeRealBusinessScenario ? (
                              <RealBusinessFlowEditor
                                scenario={activeRealBusinessScenario}
                                selectedNodeID={selectedRealBusinessFlowNode}
                                onSelectNode={setSelectedRealBusinessFlowNode}
                                treeData={flowTreeData}
                                branchKeyPrefix={FLOW_BRANCH_KEY_PREFIX}
                                actionGroups={REAL_BUSINESS_ACTION_OPTIONS}
                                assetGroups={realBusinessFlowAssetOptions}
                                initialVariables={REAL_BUSINESS_INITIAL_VARS}
                                runModeOptions={REAL_BUSINESS_RUN_MODE_OPTIONS}
                                failurePolicyOptions={REAL_BUSINESS_FAILURE_POLICY_OPTIONS}
                                retryBackoffOptions={REAL_BUSINESS_RETRY_BACKOFF_OPTIONS}
                                stepOutputOptions={realBusinessStepOutputOptions}
                                onChangeFlow={(flow) => patchRealBusinessScenario(activeRealBusinessScenario.id, { flow })}
                                onCreateEmptyFlow={createEmptyRealBusinessFlow}
                                onCreateFromSteps={convertRealBusinessStepsToFlow}
                                onCreateOnlineCapacityFlow={createOnlineCapacityFlow}
                                onAddNode={addRealBusinessFlowNode}
                                onAddAsset={addRealBusinessFlowAsset}
                                onAddRandomBranch={addRealBusinessRandomBranch}
                                onPatchRandomBranch={patchRealBusinessRandomBranch}
                                onAddBranchAction={addRealBusinessBranchAction}
                                onAddBranchAsset={addRealBusinessBranchAsset}
                                onPatchSelectedNode={patchSelectedRealBusinessFlowNode}
                                onDeleteSelectedNode={deleteRealBusinessFlowNode}
                                onNewStep={newRealBusinessStep}
                                onNewAssetStep={newRealBusinessAssetStep}
                                onUpdateJSON={updateRealBusinessFlowJSON}
                              />
                            ) : <Alert type="info" showIcon message="请先新增真实业务场景" />}
                          </Section>
                        </Stack>
                      )}
                      {false && compositeWorkStep === "load" && (
                        <Stack gap="md">
                          <WorkloadSceneEditor
                            value={model.workloadPlan || migrateLegacyWorkloadPlan(model).plan}
                            flows={model.realBusiness.scenarios.map((scenario) => ({ value: scenario.id, label: scenario.name }))}
                            onChange={applyWorkloadPlan}
                          />
                          <Collapse size="small" items={[{ key: "advanced-load", label: "高级负载曲线", children: (
                          <LoadPlanEditor
                            value={realBusinessUnifiedLoadPlan}
                            onChange={patchRealBusinessUnifiedLoadPlan}
                            title="在线用户规模曲线"
                            fixedModelLabel="固定用户规模"
                            staircaseModelLabel="阶梯用户规模"
                            targetLabel="目标在线用户"
                            peakLabel="峰值在线用户"
                            hideFixedDetailsOnStaircase
                            hideFixedInputs
                            renderStageDetails={(stage) => {
                              const sourceStage = model.realBusiness.stages.find((item) => item.id === stage.id);
                               const hasStageOverride = Boolean(sourceStage?.assignments?.length);
                               const defaultBehaviorIds = (model.workloadPlan?.behaviors || []).map((behavior) => behavior.flow_ref).filter(Boolean);
                               const assignments = hasStageOverride ? sourceStage?.assignments || [] : [];
                               const patchStageAssignments = (nextAssignments: typeof assignments) => {
                                const nextStage = {
                                  id: stage.id,
                                  name: stage.name,
                                  durationSec: stage.transitionSec + stage.holdSec,
                                  concurrency: stage.targetConcurrency,
                                  assignments: nextAssignments
                                };
                                const stageExists = model.realBusiness.stages.some((item) => item.id === stage.id);
                                patchRealBusiness({
                                  stages: stageExists
                                    ? model.realBusiness.stages.map((item) => item.id === stage.id ? { ...item, assignments: nextAssignments } : item)
                                    : [...model.realBusiness.stages, nextStage]
                                });
                              };
                               const selectedIds = hasStageOverride ? assignments.filter((item) => item.enabled).map((item) => item.scenarioId) : defaultBehaviorIds;
                               const setStageScenarios = (ids: string[]) => {
                                 const weights = splitConcurrency(100, ids.map(() => 1));
                                 patchStageAssignments(model.realBusiness.scenarios.map((scenario) => {
                                   const index = ids.indexOf(scenario.id);
                                   return { scenarioId: scenario.id, enabled: index >= 0, concurrency: 0, weight: index >= 0 ? weights[index] : 0 };
                                 }));
                               };
                              return (
                                <Collapse
                                  ghost
                                  size="small"
                                  items={[{
                                    key: `stage-behavior-${stage.id}`,
                                     label: hasStageOverride ? `${selectedIds.length} 个行为覆盖` : "沿用用户行为",
                                     children: <Stack gap="xs">
                                       <Text type="secondary">本阶段目标在线用户已在上方配置；这里仅选择本阶段执行哪些行为，不改变在线用户峰值。</Text>
                                       <Checkbox.Group value={selectedIds} options={model.realBusiness.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => setStageScenarios(ids as string[])} />
                                      {hasStageOverride ? <Button size="small" onClick={() => patchStageAssignments([])}>恢复默认行为</Button> : null}
                                      {assignments.filter((item) => item.enabled).map((assignment) => {
                                        const scenario = model.realBusiness.scenarios.find((item) => item.id === assignment.scenarioId);
                                        return <Space key={assignment.scenarioId} size={4}><Text type="secondary">{scenario?.name || assignment.scenarioId}</Text><InputNumber addonBefore="权重" addonAfter="%" min={0} max={100} value={assignment.weight} onChange={(value) => patchStageAssignments(assignments.map((current) => current.scenarioId === assignment.scenarioId ? { ...current, weight: Number(value) || 0 } : current))} /></Space>;
                                      })}
                                    </Stack>
                                  }]}
                                />
                              );
                            }}
                          />
                          ) }]} />
                          <Section
                      collapsible
                      storageKey="composite-agents"
                      title="执行 Agent 分配">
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
                              <>
                                <Table
                                  {...dataTable()}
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
                                            const nextIds = e.target.checked ? Array.from(new Set([...selectedVisibleAgentIds, agent.id])) : selectedVisibleAgentIds.filter((id) => id !== agent.id);
                                            const avg = nextIds.length ? Math.floor(100 / nextIds.length) : 0;
                                            const nextWeights: Record<string, number> = {};
                                            nextIds.forEach((id, index) => { nextWeights[id] = index === nextIds.length - 1 ? 100 - avg * (nextIds.length - 1) : avg; });
                                            patchModel({ ...model, run: { ...model.run, selectedAgentIds: nextIds, agentWeights: nextWeights } });
                                          }}
                                        />
                                      )
                                    },
                                    { title: "Agent", width: 180, fixed: "left", render: (_, agent: Agent) => agentDisplayName(agent) },
                                    tagCol({ title: "状态", width: 100, render: (_, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> }),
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
                          </Section>
                          <Alert
                            type={realBusinessLoadIssues.length || realBusinessDependencyIssues.length ? "error" : "success"}
                            showIcon
                            message={realBusinessLoadIssues.length || realBusinessDependencyIssues.length ? "执行计划需要调整" : "本轮执行计划"}
                            description={realBusinessLoadIssues.length ? realBusinessLoadIssues.join("；") : realBusinessDependencyIssues.length ? `存在 ${realBusinessDependencyIssues.length} 个变量依赖问题，请回到业务场景页处理。` : `模型=${realBusinessPlanSummary.modelText}；场景=${realBusinessPlanSummary.scenarioText}；Agent=${realBusinessPlanSummary.agentText}；计划时长=${formatDurationSec(realBusinessPlanSummary.durationSec)}`}
                          />
                          <Section
                      collapsible
                      storageKey="composite-plan"
                      title="执行计划预览">
                            <Stack gap="sm">
                              <Table
                                {...dataTable()}
                                rowKey="key"
                                dataSource={realBusinessBehaviorPreviewRows}
                                columns={[
                                  { title: "用户行为", dataIndex: "name" },
                                  numCol({ title: "用户数", dataIndex: "users", width: 90 }),
                                  { title: "执行节奏", dataIndex: "cadence", width: 120 },
                                  numCol({ title: "动作数", dataIndex: "stepCount", width: 90 }),
                                  { title: "依赖问题", dataIndex: "dependencies", width: 100, render: (v: number) => <Tag color={v > 0 ? "red" : "green"}>{v}</Tag> },
                                  { title: "动作链", dataIndex: "steps", ellipsis: true }
                                ]}
                              />
                              <Table
                                {...dataTable()}
                                rowKey="key"
                                dataSource={realBusinessPopulationPreviewRows}
                                columns={[
                                  { title: "阶段", dataIndex: "name", width: 140 },
                                  numCol({ title: "时长", dataIndex: "durationSec", width: 100, render: (v: number) => formatDurationSec(v) }),
                                  numCol({ title: "在线用户", dataIndex: "onlineUsers", width: 100 }),
                                  { title: "用户行为", dataIndex: "behavior", ellipsis: true }
                                ]}
                              />
                              <Table
                                {...dataTable()}
                                rowKey="key"
                                dataSource={realBusinessAgentPlanRows}
                                columns={[
                                  { title: "Agent", dataIndex: "agent" },
                                  tagCol({ title: "状态", dataIndex: "status", width: 100, render: (v: string) => <Tag color={v === "online" || v === "local" ? "green" : "orange"}>{v}</Tag> }),
                                  { title: "版本", dataIndex: "version", width: 100 },
                                  numCol({ title: "权重", dataIndex: "weight", width: 80, render: (v: number) => `${v}%` }),
                                  numCol({ title: "计划在线用户", dataIndex: "concurrency", width: 120 }),
                                  numCol({ title: "CPU", dataIndex: "cpu", width: 70, render: (v: number) => v || "-" }),
                                  { title: "运行任务", dataIndex: "jobsRunning", width: 90, render: (v: number) => <Tag color={v > 0 ? "orange" : "green"}>{v}</Tag> },
                                  { title: "namespace", dataIndex: "namespaceMode", width: 110, render: (v: boolean) => <Tag color={v ? "green" : "red"}>{v ? "就绪" : "异常"}</Tag> },
                                  { title: "ip/wg", width: 100, render: (_: unknown, row: any) => <Tag color={row.ipReady && row.wgReady ? "green" : "red"}>{row.ipReady && row.wgReady ? "就绪" : "异常"}</Tag> }
                                ]}
                              />
                            </Stack>
                          </Section>
                        </Stack>
                      )}
                      {false && compositeWorkStep === "acceptance" && (
                        <Stack gap="sm">
                          <Alert
                            type="info"
                            showIcon
                            message="验收阈值已移出常用配置"
                            description="本页仅作为高级诊断保留底层默认值；当前真实业务场景页面只填写业务参数和执行时长，运行结果先展示实际观测数据。"
                          />
                          <Section
                            collapsible
                            defaultCollapsed
                            storageKey="composite-accept"
                            title="高级验收阈值（可选）"
                            description="仅在需要自动判定不达标时使用；任意字段留 0 表示不检查该项。"
                            extra={
                              <Space size={8}>
                                <Switch checked={model.mixedScenario.autoStopEnabled} onChange={(v) => patchMixedScenario({ autoStopEnabled: v })} />
                                <Text type="secondary">不满足验收标准时标记失败</Text>
                              </Space>
                            }
                          >
                            <FieldGrid columns={4}>
                              <Field label="登录失败率">
                                <InputNumber style={{ width: "100%" }} addonAfter="%" min={0} value={model.mixedScenario.thresholds.maxLoginErrorRate} onChange={(v) => patchMixedThresholds({ maxLoginErrorRate: Number(v) || 0 })} />
                              </Field>
                              <Field label="上线失败率">
                                <InputNumber style={{ width: "100%" }} addonAfter="%" min={0} value={model.mixedScenario.thresholds.maxTunnelErrorRate} onChange={(v) => patchMixedThresholds({ maxTunnelErrorRate: Number(v) || 0 })} />
                              </Field>
                              <Field label="业务失败率" hint={model.mixedScenario.businessEnabled ? undefined : "未启用业务访问"}>
                                <InputNumber style={{ width: "100%" }} addonAfter="%" min={0} disabled={!model.mixedScenario.businessEnabled} value={model.mixedScenario.thresholds.maxBusinessErrorRate} onChange={(v) => patchMixedThresholds({ maxBusinessErrorRate: Number(v) || 0 })} />
                              </Field>
                              <Field label="在线保持失败率" hint={model.mixedScenario.refreshTokenEnabled ? undefined : "未启用在线保持"}>
                                <InputNumber style={{ width: "100%" }} addonAfter="%" min={0} disabled={!model.mixedScenario.refreshTokenEnabled} value={model.mixedScenario.thresholds.maxRefreshErrorRate} onChange={(v) => patchMixedThresholds({ maxRefreshErrorRate: Number(v) || 0 })} />
                              </Field>
                              <Field label="登录 P95">
                                <InputNumber style={{ width: "100%" }} addonAfter="ms" min={0} value={model.mixedScenario.thresholds.maxLoginP95Ms} onChange={(v) => patchMixedThresholds({ maxLoginP95Ms: Number(v) || 0 })} />
                              </Field>
                              <Field label="上线 P95">
                                <InputNumber style={{ width: "100%" }} addonAfter="ms" min={0} value={model.mixedScenario.thresholds.maxTunnelReadyP95Ms} onChange={(v) => patchMixedThresholds({ maxTunnelReadyP95Ms: Number(v) || 0 })} />
                              </Field>
                              <Field label="业务 P95" hint={model.mixedScenario.businessEnabled ? undefined : "未启用业务访问"}>
                                <InputNumber style={{ width: "100%" }} addonAfter="ms" min={0} disabled={!model.mixedScenario.businessEnabled} value={model.mixedScenario.thresholds.maxBusinessP95Ms} onChange={(v) => patchMixedThresholds({ maxBusinessP95Ms: Number(v) || 0 })} />
                              </Field>
                            </FieldGrid>
                          </Section>
                          <Section
                      collapsible
                      storageKey="composite-policy"
                      title="执行与观测策略" description="控制收尾清理、失败样本留存与运行时观测的详细程度。">
                            <FieldGrid columns={4}>
                              <Field label="清理策略">
                                <Select
                                  style={{ width: "100%" }}
                                  value={model.realBusiness.cleanupPolicy}
                                  options={[
                                    { label: "结束后总是清理", value: "always" },
                                    { label: "成功后清理", value: "on_success" },
                                    { label: "手动清理", value: "manual" }
                                  ]}
                                  onChange={(v) => patchRealBusiness({ cleanupPolicy: v })}
                                />
                              </Field>
                              <Field label="失败样本" hint="每类失败最多保留的样本条数">
                                <InputNumber style={{ width: "100%" }} min={1} value={model.realBusiness.failureSampleLimit} onChange={(v) => patchRealBusiness({ failureSampleLimit: Number(v) || 1 })} />
                              </Field>
                              <Field label="Ready 预检用户" hint="正式加压前先验证的用户数">
                                <InputNumber style={{ width: "100%" }} min={1} max={Math.max(1, model.realBusiness.totalConcurrency || 1)} value={model.realBusiness.readyPreflightUsers || 10} onChange={(v) => patchRealBusiness({ readyPreflightUsers: Number(v) || 10 })} />
                              </Field>
                              <Field label="观测模式">
                                <Select
                                  style={{ width: "100%" }}
                                  value={model.realBusiness.observationMode || "formal"}
                                  options={[
                                    { label: "正式观测", value: "formal" },
                                    { label: "采样诊断", value: "sampled" },
                                    { label: "详细Debug", value: "debug" }
                                  ]}
                                  onChange={(v) => patchRealBusiness({ observationMode: v })}
                                />
                              </Field>
                            </FieldGrid>
                          </Section>
                        </Stack>
                      )}
                      {compositeWorkStep === "status" && (
                        <Stack gap="sm">
                          <Button onClick={() => setCompositeWorkStep("scenario")}>返回真实业务场景配置</Button>
                          <Section title="执行场景与操作">
                            <Stack gap="sm">
                              <Table
                                {...dataTable()}
                                rowKey="id"
                                dataSource={realBusinessWorkloadScenarios.filter((scenario) => scenario.enabled)}
                                columns={[
                                  { title: "场景", dataIndex: "name" },
                                  numCol({ title: "动作数", width: 100, render: (_, scenario: RealBusinessScenario) => effectiveRealBusinessSteps(scenario).length }),
                                  { title: "业务访问", width: 120, render: (_, scenario: RealBusinessScenario) => effectiveRealBusinessSteps(scenario).some((step) => step.action === "business_access") ? <Tag color="green">启用</Tag> : <Tag>无</Tag> },
                                  { title: "退出登录", width: 120, render: (_, scenario: RealBusinessScenario) => effectiveRealBusinessSteps(scenario).some((step) => step.action === "logout") ? <Tag color="blue">启用</Tag> : <Tag>无</Tag> }
                                ]}
                              />
                              <ActionBar
                                primary={
                                  <Button type="primary" onClick={() => confirmStartWithReadiness("真实业务场景压测", startCompositeScenario, realBusinessReadinessRows)} loading={compositePhase === "starting"} disabled={compositeRunning || running || tunnelRunning || businessRunning || wireGuardClientsRunning}>开始业务场景压测</Button>
                                }
                                secondary={
                                  <Space size={8}>
                                    <Button danger onClick={stopCompositeScenario} loading={compositePhase === "stopping"} disabled={!compositeRunning}>停止</Button>
                                    <Button onClick={() => { setView("result"); setResultSubView("scenario"); }}>查看业务场景结果</Button>
                                  </Space>
                                }
                              />
                            </Stack>
                          </Section>
                          {(compositeRunning || executionJobs.length || realBusinessLiveObservation) ? (
                            <Section title="运行时观测">
                              <Stack gap="sm">
                                <MetricGrid minTileWidth={140}>
                                  <MetricTile
                                    label="状态"
                                    value={compositeRunning || compositePhase === "starting" || compositePhase === "stopping" ? "执行中" : compositePhase === "done" ? "完成" : compositePhase === "failed" ? "失败" : compositePhase === "stopped" ? "已停止" : "未执行"}
                                    tone={compositePhase === "failed" ? "error" : compositePhase === "done" ? "success" : compositeRunning ? "brand" : "default"}
                                  />
                                  <MetricTile label="计划总时长" value={formatDurationSec(realBusinessLiveObservation?.plannedSec || realBusinessPlanSummary.durationSec)} />
                                  <MetricTile label="实际执行时长" value={executionJobs.length ? realBusinessTiming.value : "0秒"} footnote={executionJobs.length ? realBusinessTiming.footnote : undefined} />
                                  <MetricTile label="计划并发" value={realBusinessLiveObservation?.configuredConcurrency || 0} />
                                  <MetricTile label="活跃线程" value={realBusinessLiveObservation?.activeWorkers || 0} />
                                  <MetricTile label="在线有效" value={realBusinessLiveObservation?.onlineEffective || 0} footnote={`占计划 ${fixedNumber(realBusinessLiveObservation?.onlineRate || 0)}%`} />
                                  <MetricTile label="Ready 客户端" value={realBusinessLiveObservation?.readyClients || 0} footnote={`占计划 ${fixedNumber(realBusinessLiveObservation?.readyRate || 0)}%`} />
                                  <MetricTile label="累计场景尝试" value={realBusinessLiveObservation?.journeyAttempts || 0} />
                                  <MetricTile label="失败用户" value={realBusinessLiveObservation?.failedJourneys || 0} tone={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "error" : "default"} />
                                  <MetricTile label="业务 TPS" value={fixedNumber(realBusinessLiveObservation?.businessRps || 0)} tone="brand" />
                                  <MetricTile label="当前阶段" value={realBusinessLiveObservation?.currentStage || "-"} />
                                  <MetricTile label="剩余" value={formatDurationSec(realBusinessLiveObservation?.remainingSec || 0)} />
                                </MetricGrid>
                                <Toolbar dense>
                                  <Text type="secondary">日志模式</Text>
                                  <Switch checked={mixedLogDetailMode} onChange={setMixedLogDetailMode} />
                                  <Text type="secondary">{mixedLogDetailMode ? "详细" : "简洁"}</Text>
                                </Toolbar>
                                <Progress percent={(realBusinessLiveObservation?.plannedSec || 0) > 0 ? Math.min(100, Number((((realBusinessLiveObservation?.elapsedSec || 0) / (realBusinessLiveObservation?.plannedSec || 1) * 100).toFixed(1)))) : 0} status={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "exception" : "active"} />
                                <RuntimeFailureSamples
                                  samples={realBusinessLiveObservation?.failure_samples}
                                  totalFailures={realBusinessLiveObservation?.failedJourneys || 0}
                                  totalLabel="失败用户"
                                />
                                {realBusinessLiveObservation?.userStateRows?.length ? <Table
                                  {...dataTable()}
                                  rowKey="key"
                                  dataSource={realBusinessLiveObservation.userStateRows}
                                  columns={[
                                    { title: "用户状态", dataIndex: "name", width: 140 },
                                    numCol({ title: "数量", dataIndex: "value", width: 100, render: (v: number, row: any) => <Text strong type={row.key === "failed" && v > 0 ? "danger" : undefined}>{v}</Text> }),
                                    numCol({ title: "占比", width: 120, render: (_: unknown, row: any) => `${fixedNumber((Number(row.value || 0) / Math.max(1, Number(realBusinessLiveObservation.configuredConcurrency || 1))) * 100)}%` }),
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
                                /> : null}
                                {realBusinessLiveObservation?.stageRows?.length ? <Table
                                  {...dataTable()}
                                  rowKey="key"
                                  dataSource={realBusinessLiveObservation.stageRows}
                                  columns={[
                                    { title: "场景", dataIndex: "scenarioName", width: 160, render: (v: string, row: any) => v && v !== "-" ? `${v}${row.scenarioId ? ` (${row.scenarioId})` : ""}` : row.scenarioId || "-" },
                                    { title: "动作节点", dataIndex: "name", width: 180 },
                                    { title: "生命周期", dataIndex: "phase", width: 110, render: (v: string) => REAL_BUSINESS_PHASE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                                    { title: "执行策略", dataIndex: "runMode", width: 110, render: (v: string) => REAL_BUSINESS_RUN_MODE_OPTIONS.find((item) => item.value === v)?.label || v || "-" },
                                    { title: "底层阶段", dataIndex: "stage", width: 110 },
                                    numCol({ title: "成功", dataIndex: "success", width: 90, render: (v: number, row: any) => row.hasMetricEvidence ? v : "-" }),
                                    numCol({ title: "失败", dataIndex: "fail", width: 90, render: (v: number, row: any) => row.hasMetricEvidence ? <Text type={v > 0 ? "danger" : undefined}>{v}</Text> : "-" }),
                                    numCol({ title: "跳过", dataIndex: "skipped", width: 90, render: (v: number, row: any) => row.hasMetricEvidence ? v : "-" }),
                                    { title: "定位信息", dataIndex: "reason", ellipsis: true, render: (v: string) => v || "-" }
                                  ]}
                                /> : null}
                                {realBusinessLiveObservation?.actionMetricRows?.length ? (
                                  <Table
                                    {...dataTable()}
                                    rowKey="key"
                                    dataSource={realBusinessLiveObservation.actionMetricRows}
                                    columns={[
                                      { title: "场景", dataIndex: "scenarioName", width: 160, render: (v: string, row: any) => v && v !== "-" ? `${v}${row.scenarioId ? ` (${row.scenarioId})` : ""}` : row.scenarioId || "-" },
                                      { title: "动作指标", dataIndex: "name", width: 180 },
                                      { title: "类型", dataIndex: "type", width: 90, render: (v: string) => REAL_BUSINESS_STEP_TYPE_LABELS[v as RealBusinessScenarioStep["type"]] || v || "-" },
                                      numCol({ title: "样本", dataIndex: "samples", width: 80 }),
                                      numCol({ title: "成功", dataIndex: "success", width: 80 }),
                                      numCol({ title: "失败", dataIndex: "fail", width: 80, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> }),
                                      numCol({ title: "跳过", dataIndex: "skipped", width: 80 }),
                                      numCol({ title: "TPS", dataIndex: "rps", width: 90, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }),
                                      numCol({ title: "Avg(ms)", dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }),
                                      numCol({ title: "P95(ms)", dataIndex: "p95Ms", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }),
                                      numCol({ title: "P99(ms)", dataIndex: "p99Ms", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }),
                                      { title: "定位信息", dataIndex: "reason", ellipsis: true, render: (v: string) => v || "-" }
                                    ]}
                                  />
                                ) : null}
                                <Table
                                  {...dataTable()}
                                  rowKey="key"
                                  dataSource={realBusinessLiveObservation?.jobRows || []}
                                  columns={[
                                    { title: "Agent", dataIndex: "agent", width: 180 },
                                    { title: "任务ID", dataIndex: "jobId", width: 260 },
                                    tagCol({ title: "状态", dataIndex: "status", width: 100, render: (value: string) => runtimeStatusTag(value) }),
                                    numCol({ title: "并发", dataIndex: "concurrency", width: 90 }),
                                    { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                                  ]}
                                />
                              </Stack>
                            </Section>
                          ) : null}
                          <Collapse items={[{ key: "composite-log", label: `执行日志（${compositeLog.length} 条）`, children: <Input.TextArea rows={8} value={compositeLog.join("\n")} readOnly /> }]} />
                        </Stack>
                      )}
                    </Stack>
                  </Section>
                )}
                {runDomain === "wireguard" && (
                  <Section
                    title={
                      <SectionTitle
                        title="客户端专项创建与验证"
                        help="会在选中的 Linux Agent 上真实创建 namespace 客户端池。缓存的 user_contexts.jsonl 缺失、过期或行数不足时，点击创建会先按 per_user 策略自动生成上下文再建池（也可先在「上下文」步按 CSV 独立生成）；执行器会读取 vip4、allowIps、l4gwVip、MTU、客户端私钥和服务端公钥来创建 wg interface 与路由。"
                      />
                    }
                  >
                    <Stack gap="md">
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
                        <Section title={<SectionTitle title="客户端业务验证与压测" help="提供两种执行模式：1.「连通与策略合规验收」快速巡检各客户端的隧道连通状态与放行/阻断策略；2.「多客户端业务压测」在真实隔离的 namespace 客户端池中执行持续负载与流程压测。" />}>
                          <Stack gap="md">
                            <Field label="执行模式选择" required>
                              <Radio.Group
                                value={model.wireguardClientSim.businessRunMode || "validation"}
                                onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessRunMode: e.target.value } })}
                                optionType="button"
                                buttonStyle="solid"
                              >
                                <Radio.Button value="validation">连通与策略合规验收（快速巡检）</Radio.Button>
                                <Radio.Button value="load">真实多客户端业务压测（持续负载）</Radio.Button>
                              </Radio.Group>
                            </Field>

                            {(model.wireguardClientSim.businessRunMode || "validation") === "validation" ? (
                              <Stack gap="sm">
                                <Alert
                                  type="info"
                                  showIcon
                                  message="模式 1：连通与策略合规验收"
                                  description="快速遍历所有客户端 namespace，发起轻量连通探测与权限隔离审计，秒级验证正向业务是否可达、违规业务是否被网关有效阻断，并输出客户端就绪合规清单。"
                                />
                                <FieldGrid columns={3}>
                                  <Field label="正向放行探测 URL" required hint="期望访问成功 (如 HTTP 200)">
                                    <Input
                                      placeholder="http://10.0.0.10/api/health 或 http://oa.internal/"
                                      value={model.wireguardClientSim.probeAllowedUrl || model.wireguardClientSim.businessProbeUrl || ""}
                                      onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, probeAllowedUrl: e.target.value, businessProbeUrl: e.target.value } })}
                                    />
                                  </Field>
                                  <Field label="反向阻断探测 URL (可选)" hint="期望被网关阻断 (如 403 / Drop)">
                                    <Input
                                      placeholder="http://10.0.0.99/unauthorized 或越权服务地址"
                                      value={model.wireguardClientSim.probeBlockedUrl || ""}
                                      onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, probeBlockedUrl: e.target.value } })}
                                    />
                                  </Field>
                                  <Field label="探测超时时间">
                                    <InputNumber
                                      style={{ width: "100%" }}
                                      addonAfter="秒"
                                      min={1}
                                      max={30}
                                      value={Number(model.wireguardClientSim.probeTimeoutSec || 3)}
                                      onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, probeTimeoutSec: Math.max(1, Number(v) || 3) } })}
                                    />
                                  </Field>
                                </FieldGrid>
                                <FieldGrid columns={2}>
                                  <Field label="执行客户端数" hint={`上限 ${clientPoolExecutionLimit}`}>
                                    <InputNumber style={{ width: "100%" }} value={clientExecutionCount} min={1} max={clientPoolExecutionLimit} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, executionClientCount: Math.min(clientPoolExecutionLimit, Math.max(1, Number(value) || 1)) } })} />
                                  </Field>
                                  <Field label="单节点并行巡检数" hint="每个 Agent 节点并发巡检的 namespace 数">
                                    <InputNumber style={{ width: "100%" }} value={clientBusinessParallelism} min={1} max={CLIENT_BUSINESS_PARALLELISM_MAX} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessClientParallelism: Math.min(CLIENT_BUSINESS_PARALLELISM_MAX, Math.max(1, Number(value) || 1)) } })} />
                                  </Field>
                                </FieldGrid>
                                <Toolbar dense>
                                  <Tag color="blue">快速连通性巡检</Tag>
                                  <Tag color="cyan">单 Agent worker {clientBusinessParallelism}</Tag>
                                  <Checkbox checked={wireGuardClientBusiness.insecureTLS} onChange={(event) => patchWireGuardClientBusiness({ insecureTLS: event.target.checked })}>跳过业务 TLS 校验</Checkbox>
                                </Toolbar>
                              </Stack>
                            ) : (
                              <Stack gap="sm">
                                <Alert
                                  type="warning"
                                  showIcon
                                  message="模式 2：真实多客户端业务压测"
                                  description="在真实隔离的 namespace 客户端池中执行业务流程树，对后端业务网关施加持续的并发与吞吐负载，用于评估多隧道并发下的解密与转发性能。"
                                />
                                <FieldGrid columns={4}>
                                  <Field label="活跃客户端数" hint={`上限 ${clientPoolExecutionLimit}`}>
                                    <InputNumber style={{ width: "100%" }} value={clientExecutionCount} min={1} max={clientPoolExecutionLimit} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, executionClientCount: Math.min(clientPoolExecutionLimit, Math.max(1, Number(value) || 1)) } })} />
                                  </Field>
                                  <Field label="单 Agent 并发 Worker" hint="单个 Agent 同时执行的并发 namespace 数">
                                    <InputNumber style={{ width: "100%" }} value={clientBusinessParallelism} min={1} max={CLIENT_BUSINESS_PARALLELISM_MAX} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessClientParallelism: Math.min(CLIENT_BUSINESS_PARALLELISM_MAX, Math.max(1, Number(value) || 1)) } })} />
                                  </Field>
                                  <Field label="压测持续时长">
                                    <InputNumber style={{ width: "100%" }} addonAfter="秒" min={5} max={86400} value={Number(model.wireguardClientSim.loadDurationSec || 60)} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, loadDurationSec: Math.max(5, Number(value) || 60) } })} />
                                  </Field>
                                  <Field label="目标总 RPS (0 为无限制)">
                                    <InputNumber style={{ width: "100%" }} min={0} max={100000} value={Number(model.wireguardClientSim.loadTargetRps || 0)} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, loadTargetRps: Math.max(0, Number(value) || 0) } })} />
                                  </Field>
                                </FieldGrid>
                                <FieldGrid columns={2}>
                                  <Field label="业务连接模式" hint="最大并发连接验收必须保持 TCP/TLS 连接">
                                    <Select
                                      value={wireGuardClientBusiness.connectionMode || "request"}
                                      options={[{ label: "请求模式（request）", value: "request" }, { label: "保持连接（hold_open）", value: "hold_open" }]}
                                      onChange={(value) => patchWireGuardClientBusiness({ connectionMode: value as "request" | "hold_open" })}
                                    />
                                  </Field>
                                  <Alert
                                    type={wireGuardClientBusiness.connectionMode === "hold_open" ? "success" : "info"}
                                    showIcon
                                    message={wireGuardClientBusiness.connectionMode === "hold_open" ? "本轮可提供最大并发连接证据" : "请求模式不能证明最大并发保持连接数"}
                                  />
                                </FieldGrid>
                                <Field
                                  label="压测业务场景 / 流程树"
                                  required
                                  help={<HelpTip title={`客户端池压测直接复用业务场景与流程树编排。执行客户端上限 ${clientExecutionCount}，当前就绪池容量 ${wireGuardClientReadyCount}。`} />}
                                >
                                  <Checkbox.Group value={wireGuardBusinessScenarioIds} options={orderedWireGuardBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchWireGuardClientBusiness({ selectedScenarioIds: ids as string[] })} />
                                </Field>
                                {!orderedWireGuardBusinessScenarios.length ? <Alert type="warning" showIcon message="尚未配置业务场景，请在业务流程设计器中维护接口与场景后勾选。" /> : null}
                                <Toolbar dense>
                                  <Tag color="purple">持续业务压测</Tag>
                                  <Tag color="cyan">单 Agent worker {clientBusinessParallelism}</Tag>
                                  <Checkbox checked={wireGuardClientBusiness.insecureTLS} onChange={(event) => patchWireGuardClientBusiness({ insecureTLS: event.target.checked })}>跳过业务 TLS 校验</Checkbox>
                                </Toolbar>
                              </Stack>
                            )}
                          </Stack>
                        </Section>
                      </> : null}
                      {clientWorkStep === "pool" ? (
                        <Section
                      collapsible
                      storageKey="client-pool-base"
                      title="客户端池基础配置" description="客户端数量、Token 刷新周期与 namespace / WireGuard 命名前缀。">
                          <Stack gap="sm">
                            <FieldGrid columns={4}>
                              <Field label="客户端数" required>
                                <InputNumber
                                  style={{ width: "100%" }}
                                  value={model.wireguardClientSim.clientCount}
                                  min={1}
                                  onChange={(v) => { const clientCount = Math.max(1, Number(v) || 1); patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, clientCount, executionClientCount: Math.min(Math.max(1, Number(model.wireguardClientSim.executionClientCount || 1)), clientCount), capacityInitialClients: Math.min(Math.max(1, Number(model.wireguardClientSim.capacityInitialClients || 1)), clientCount), capacityStepClients: Math.min(Math.max(1, Number(model.wireguardClientSim.capacityStepClients || 1)), clientCount) } }); }}
                                />
                              </Field>
                              <Field label="Token 刷新">
                                <InputNumber style={{ width: "100%" }} addonAfter="秒" value={clientTokenRefreshSec} min={1} max={3600} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, tokenRefreshSec: Math.min(3600, Math.max(1, Number(v) || DEFAULT_WIREGUARD_TOKEN_REFRESH_SEC)) } })} />
                              </Field>
                              <Field label="Namespace 前缀">
                                <Input value={model.wireguardClientSim.namespacePrefix} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, namespacePrefix: e.target.value } })} />
                              </Field>
                              <Field label="WG 接口前缀">
                                <Input value={model.wireguardClientSim.wireguardInterfacePrefix} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, wireguardInterfacePrefix: e.target.value } })} />
                              </Field>
                            </FieldGrid>
                            <Toolbar dense>
                              <Checkbox checked={Boolean(model.wireguardClientSim.enabled)} onChange={(event) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, enabled: event.target.checked } })}>启用 WireGuard namespace 客户端池</Checkbox>
                              <Checkbox checked={Boolean(model.wireguardClientSim.capacityEnabled)} onChange={(event) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityEnabled: event.target.checked } })}>阶梯创建容量</Checkbox>
                              <Checkbox checked={Boolean((model.wireguardClientSim as any).weakNetworkEnabled)} onChange={(event) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, weakNetworkEnabled: event.target.checked } })}>弱网慢客户端掺杂 (tc netem)</Checkbox>
                              <Text type="secondary">按阶梯逐步创建或掺杂弱网丢包抖动，检验网关在恶劣网络与长尾慢连接下的抗压能力。</Text>
                            </Toolbar>
                            {(model.wireguardClientSim as any).weakNetworkEnabled ? (
                              <FieldGrid columns={5}>
                                <Field label="弱网比例">
                                  <InputNumber style={{ width: "100%" }} addonAfter="%" min={1} max={100} value={Number((model.wireguardClientSim as any).weakNetworkRatio || 10)} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, weakNetworkRatio: Math.min(100, Math.max(1, Number(v) || 10)) } })} />
                                </Field>
                                <Field label="延迟 (RTT)">
                                  <InputNumber style={{ width: "100%" }} addonAfter="ms" min={0} max={5000} value={Number((model.wireguardClientSim as any).weakNetworkDelayMs || 60)} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, weakNetworkDelayMs: Math.max(0, Number(v) || 0) } })} />
                                </Field>
                                <Field label="抖动 (Jitter)">
                                  <InputNumber style={{ width: "100%" }} addonAfter="±ms" min={0} max={1000} value={Number((model.wireguardClientSim as any).weakNetworkJitterMs || 15)} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, weakNetworkJitterMs: Math.max(0, Number(v) || 0) } })} />
                                </Field>
                                <Field label="随机丢包">
                                  <InputNumber style={{ width: "100%" }} addonAfter="%" min={0} max={100} step={0.5} value={Number((model.wireguardClientSim as any).weakNetworkLossPercent || 2)} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, weakNetworkLossPercent: Math.min(100, Math.max(0, Number(v) || 0)) } })} />
                                </Field>
                                <Field label="链路限速">
                                  <InputNumber style={{ width: "100%" }} addonAfter="Kbps" min={0} max={1000000} value={Number((model.wireguardClientSim as any).weakNetworkRateKbps || 1000)} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, weakNetworkRateKbps: Math.max(0, Number(v) || 0) } })} />
                                </Field>
                              </FieldGrid>
                            ) : null}
                            {model.wireguardClientSim.capacityEnabled ? (
                              <FieldGrid columns={5}>
                                <Field label="首阶客户端">
                                  <InputNumber style={{ width: "100%" }} min={1} max={configuredClientCount} value={Math.min(configuredClientCount, Number(model.wireguardClientSim.capacityInitialClients || 1))} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityInitialClients: Math.min(configuredClientCount, Math.max(1, Number(v) || 1)) } })} />
                                </Field>
                                <Field label="每阶增加">
                                  <InputNumber style={{ width: "100%" }} min={1} max={configuredClientCount} value={Math.min(configuredClientCount, Number(model.wireguardClientSim.capacityStepClients || 1))} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityStepClients: Math.min(configuredClientCount, Math.max(1, Number(v) || 1)) } })} />
                                </Field>
                                <Field label="观察时长">
                                  <InputNumber style={{ width: "100%" }} addonAfter="秒" min={0} value={model.wireguardClientSim.capacityHoldSec} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityHoldSec: Number(v) || 0 } })} />
                                </Field>
                                <Field label="最低 Ready 率">
                                  <InputNumber style={{ width: "100%" }} addonAfter="%" min={1} max={100} value={model.wireguardClientSim.capacityMinReadyRate} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityMinReadyRate: Number(v) || 95 } })} />
                                </Field>
                                <Field label="最大失败率">
                                  <InputNumber style={{ width: "100%" }} addonAfter="%" min={0} max={100} value={model.wireguardClientSim.capacityMaxFailureRate} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityMaxFailureRate: Number(v) || 0 } })} />
                                </Field>
                              </FieldGrid>
                            ) : null}
                          </Stack>
                        </Section>
                      ) : null}
                      {clientWorkStep === "business" ? (
                        <Section
                          title="客户端池内业务执行"
                          extra={<Text type="secondary">{wireGuardBusinessTimingText}</Text>}
                        >
                          <Stack gap="sm">
                            <ActionBar
								primary={<Button type="primary" onClick={() => { void startWireGuardClientsBusiness(); }} loading={businessRunning} disabled={!wireGuardClientsJobs.some((job) => job.status === "done") || businessRunning}>开始客户端业务验证</Button>}
                              secondary={<Button danger onClick={stopBusinessTest} disabled={!businessRunning}>停止执行</Button>}
                              note={!wireGuardClientsJobs.some((job) => job.status === "done") ? <Text type="secondary">需先在「客户端池」步骤完成创建</Text> : null}
                            />
                            <Section title={<SectionTitle title="客户端业务执行观测" help="实时展示当前客户端业务执行状态、耗时与进度。" />}>
                              <Stack gap="sm">
                                <MetricGrid minTileWidth={150}>
                                  <MetricTile
                                    label="执行状态"
                                    value={wireGuardBusinessPhase === "running" ? "执行中" : wireGuardBusinessPhase === "done" ? "已完成" : wireGuardBusinessPhase === "failed" ? "执行异常" : "待执行"}
                                    tone={wireGuardBusinessPhase === "failed" ? "error" : wireGuardBusinessLiveObservation.active ? "brand" : wireGuardBusinessJobs.length ? "success" : "default"}
                                  />
                                  <MetricTile label="当前阶段" value={wireGuardBusinessLiveObservation.phaseName} />
                                  <MetricTile label="已运行耗时" value={formatDurationSec(wireGuardBusinessLiveObservation.elapsedSec)} />
                                  <MetricTile
                                    label="客户端进度"
                                    value={`${wireGuardBusinessLiveObservation.completedClients}/${wireGuardBusinessLiveObservation.scheduledClients}`}
                                    footnote={wireGuardBusinessLiveObservation.active ? `并行执行中: ${wireGuardBusinessLiveObservation.activeClients}` : "全部已执行完毕"}
                                  />
                                  {wireGuardAuditReportRows.length > 0 ? (
                                    <>
                                      <MetricTile
                                        label="放行策略验证"
                                        value={`${wireGuardAuditStats.allowedPassed}/${wireGuardAuditStats.allowedTotal}`}
                                        suffix="项合规"
                                        tone={wireGuardAuditStats.allowedFailed === 0 ? "success" : "error"}
                                      />
                                      {wireGuardAuditStats.blockedTotal > 0 ? (
                                        <MetricTile
                                          label="阻断策略验证"
                                          value={`${wireGuardAuditStats.blockedPassed}/${wireGuardAuditStats.blockedTotal}`}
                                          suffix="项已拦截"
                                          tone={wireGuardAuditStats.blockedFailed === 0 ? "success" : "error"}
                                        />
                                      ) : null}
                                      <MetricTile
                                        label="综合策略合规率"
                                        value={fixedNumber(wireGuardAuditStats.passRate, 1)}
                                        suffix="%"
                                        tone={wireGuardAuditStats.passRate >= 100 ? "success" : wireGuardAuditStats.passRate >= 90 ? "warning" : "error"}
                                      />
                                    </>
                                  ) : (
                                    <>
                                      <MetricTile label="请求数" value={wireGuardBusinessLiveObservation.total} footnote={`成功: ${wireGuardBusinessLiveObservation.success}`} />
                                      <MetricTile
                                        label="成功率"
                                        value={fixedNumber(wireGuardBusinessLiveObservation.successRate * 100, 2)}
                                        suffix="%"
                                        tone={wireGuardBusinessLiveObservation.successRate >= 0.99 ? "success" : wireGuardBusinessLiveObservation.successRate >= 0.9 ? "warning" : "error"}
                                      />
                                      <MetricTile label="TPS" value={fixedNumber(wireGuardBusinessLiveObservation.rps)} tone="brand" />
                                    </>
                                  )}
                                </MetricGrid>
                                <Progress percent={wireGuardBusinessLiveObservation.scheduledClients > 0 ? Math.min(100, Math.round(wireGuardBusinessLiveObservation.completedClients / wireGuardBusinessLiveObservation.scheduledClients * 100)) : (wireGuardBusinessJobs.length && !wireGuardBusinessLiveObservation.active ? 100 : 0)} status={wireGuardBusinessPhase === "failed" ? "exception" : wireGuardBusinessLiveObservation.active ? "active" : wireGuardBusinessJobs.length ? "success" : "normal"} />
                                <RuntimeFailureSamples
                                  samples={wireGuardBusinessLiveObservation.failure_samples}
                                  totalFailures={wireGuardBusinessLiveObservation.fail}
                                  totalLabel="失败请求"
                                />
                              </Stack>
                            </Section>
                            <Table
                              {...dataTable()}
                              rowKey="jobId"
                              dataSource={wireGuardBusinessJobs}
                              locale={{ emptyText: "选择执行方式后，启动任务会在这里持续更新。" }}
                              columns={[
                                nameCol({ title: "阶段/任务", dataIndex: "label", width: 220 }),
                                tagCol({ title: "状态", dataIndex: "status", width: 100, render: (value: string) => runtimeStatusTag(value) }),
                                nameCol({ title: "场景", dataIndex: "scenarioNames", render: (value?: string[]) => (value || []).join(" -> ") || "-" }),
                                numCol({ title: "客户端", dataIndex: "concurrency", width: 100 }),
                                nameCol({ title: "错误", dataIndex: "error", render: (value: string) => value || "-" })
                              ]}
                            />
                          </Stack>
                        </Section>
                      ) : null}
                      {clientWorkStep === "pool" ? (
                        <Section
                    collapsible
                    storageKey="client-shard"
                          title={<SectionTitle title="客户端池执行明细与 Agent 分配" help="按权重把客户端数量和 user_contexts.jsonl 行分片分配给不同 Agent，同时展示 namespace、ip、wg、wg-loader 能力、创建任务明细及客户端池操作。" />}
                        >
                        <Stack gap="sm">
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
                          {!model.run.remoteEnabled ? <Text type="warning">WireGuard namespace 客户端池需要远程 Linux Agent。</Text> : null}
                        </Toolbar>
                        <Table
                          {...dataTable({ scrollX: 1450 })}
                          rowKey="key"
                          dataSource={pressureTestAgents}
                          locale={{ emptyText: "暂无 Agent，请先在终端管理注册或刷新 Agent。" }}
                          columns={[
                            {
                              title: "选择",
                              width: 80,
                              fixed: "left",
                              render: (_, agent: Agent) => <Checkbox checked={wireGuardSelectedAgentIds.includes(agent.id)} onChange={(event) => updateWireGuardSelectedAgentIds(event.target.checked ? [...wireGuardSelectedAgentIds, agent.id] : wireGuardSelectedAgentIds.filter((id) => id !== agent.id))} />
                            },
                            { title: "Agent", width: 180, fixed: "left", render: (_, agent: Agent) => agentDisplayName(agent) },
                            { title: "地址", dataIndex: "base_url", width: 250, ellipsis: true },
                            tagCol({ title: "在线", width: 90, render: (_, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> }),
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
                            { title: "Namespace", width: 120, render: (_, agent: Agent) => agent.namespace_mode ? <Tag color="green">可创建</Tag> : <Tag color="orange">未就绪</Tag> },
                            { title: "ip 工具", width: 180, render: (_, agent: Agent) => agent.ip_cmd_path ? <Text>{agent.ip_cmd_path}</Text> : <Text type="danger">{agent.ip_cmd_error || "未发现 ip"}</Text> },
                            { title: "wg 工具", width: 180, render: (_, agent: Agent) => agent.wg_cmd_path ? <Text>{agent.wg_cmd_path}</Text> : <Text type="danger">{agent.wg_cmd_error || "未发现 wg"}</Text> },
                            { title: "wg-loader", width: 120, render: (_, agent: Agent) => agent.wg_loader ? <Tag color="green">可用</Tag> : <Tag color="orange">未安装</Tag> }
                          ]}
                        />
                        <Text type={wireGuardSelectedAgents.length === 1 || wireGuardSelectedWeightTotal === 100 ? "secondary" : "danger"}>
                          已选 Agent: {wireGuardSelectedAgents.length}；分配比例: {wireGuardSelectedWeightTotal}%{wireGuardSelectedAgents.length > 1 && wireGuardSelectedWeightTotal < 100 ? `，剩余 ${100 - wireGuardSelectedWeightTotal}%` : wireGuardSelectedAgents.length > 1 && wireGuardSelectedWeightTotal > 100 ? `，超出 ${wireGuardSelectedWeightTotal - 100}%` : ""}
                        </Text>
                        <Table
                          {...dataTable()}
                          rowKey="key"
                          dataSource={wireGuardClientAgentPlan}
                          locale={{ emptyText: "选择在线 Agent 后显示客户端与上下文分片。" }}
                          columns={[
                            nameCol({ title: "分配 Agent", dataIndex: "label", width: 180 }),
                            numCol({ title: "客户端", dataIndex: "clientCount", width: 120 }),
                            nameCol({ title: "上下文行", dataIndex: "contextRange", width: 140 }),
                            numCol({ title: "权重", dataIndex: "weight", width: 100, render: (value: number) => `${value}%` })
                          ]}
                        />
                        <Section title="客户端池操作" bordered={false}>
                          <Stack gap="sm">
                            <ActionBar
                              primary={
                                <Space size={8}>
                                  <Button type="primary" onClick={() => confirmStartWithReadiness("客户端池创建", async () => { await startWireGuardClients(); })} loading={wireGuardClientsPhase === "starting" || wireGuardContextGenerating} disabled={wireGuardClientsRunning}>创建客户端池</Button>
                                  <Button onClick={() => setClientWorkStep("business")} disabled={!wireGuardClientsJobs.some((job) => job.status === "done")}>下一步：池内业务执行</Button>
                                </Space>
                              }
                              secondary={
                                <Space size={8}>
                                  <Button danger onClick={stopWireGuardClients} loading={wireGuardClientsPhase === "stopping"} disabled={!wireGuardClientsRunning}>停止创建</Button>
                                  <Button onClick={cleanupWireGuardClients} disabled={!wireGuardClientsJobs.length}>清理客户端池</Button>
                                  <Button type="primary" danger ghost onClick={triggerWireGuardReconnectStorm} loading={wireGuardStormRunning} disabled={!wireGuardClientsJobs.some(j => j.status === "done")}>触发惊群重连风暴</Button>
                                </Space>
                              }
                            />
                            <Alert
                              type={wireGuardClientsPhase === "failed" ? "error" : wireGuardClientsRunning ? "warning" : wireGuardClientsPhase === "done" ? "success" : "info"}
                              showIcon
                              message={`状态: ${wireGuardClientsPhase}　清理策略: 手动清理`}
                              description={`任务: ${wireGuardClientsJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ") || "-"}`}
                            />
                            {wireGuardStormResult ? (
                              <Section
                                title="惊群重连风暴结果"
                                bordered={false}
                                extra={
                                  <Tag color={wireGuardStormResult.recovered > 0 ? "green" : wireGuardStormResult.triggerFailed > 0 ? "orange" : "red"}>
                                    {wireGuardStormResult.recovered > 0 ? "已观测到握手恢复" : wireGuardStormResult.triggerFailed > 0 ? "存在触发失败" : "未观测到握手恢复"}
                                  </Tag>
                                }
                              >
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 16, marginBottom: 8 }}>
                                  <MetricTile label="客户端总数" value={wireGuardStormResult.total} />
                                  <MetricTile label="触发成功" value={`${wireGuardStormResult.triggered}/${wireGuardStormResult.total}`} />
                                  <MetricTile label="触发失败" value={wireGuardStormResult.triggerFailed} />
                                  <MetricTile label="握手恢复" value={`${wireGuardStormResult.recovered}（${wireGuardStormResult.recoveryRate}%）`} />
                                  <MetricTile label="最大恢复耗时" value={`${wireGuardStormResult.maxRto} ms`} />
                                  <MetricTile label="平均恢复耗时" value={`${wireGuardStormResult.avgRto} ms`} />
                                  <MetricTile label="触发耗时" value={`${wireGuardStormResult.triggerMs} ms`} />
                                  <MetricTile label="恢复探测耗时" value={`${wireGuardStormResult.recoveryMs} ms`} />
                                </div>
                                <Table
                                  {...dataTable()}
                                  rowKey={(item) => String(item.job_id || item.label || "agent")}
                                  dataSource={wireGuardStormResult.items}
                                  pagination={false}
                                  locale={{ emptyText: "无风暴结果" }}
                                  columns={[
                                    nameCol({ title: "Agent", dataIndex: "label", width: 160 }),
                                    numCol({ title: "总数", dataIndex: "total_clients", width: 80 }),
                                    numCol({ title: "触发成功", dataIndex: "triggered_clients", width: 90 }),
                                    numCol({ title: "触发失败", dataIndex: "trigger_failed", width: 90 }),
                                    numCol({ title: "恢复", dataIndex: "recovered_clients", width: 80 }),
                                    numCol({ title: "恢复率", width: 90, render: (_: unknown, item) => `${Number(item.recovery_rate_percent || 0).toFixed(1)}%` }),
                                    numCol({ title: "最大恢复(ms)", dataIndex: "max_recovery_ms", width: 110 }),
                                    numCol({ title: "平均恢复(ms)", dataIndex: "avg_recovery_ms", width: 110 }),
                                    numCol({ title: "探测耗时(ms)", dataIndex: "recovery_duration_ms", width: 110 }),
                                    nameCol({
                                      title: "消息 / 触发错误",
                                      render: (_: unknown, item) => (item.messages || []).join("；")
                                        || ((item.trigger_errors || []).length ? `触发错误: ${item.trigger_errors.join("；")}` : "-")
                                    })
                                  ]}
                                />
                              </Section>
                            ) : null}
                            <Table
                              {...dataTable({ scrollX: 1400 })}
                              rowKey="jobId"
                              dataSource={wireGuardClientsJobs}
                              locale={{ emptyText: "暂无客户端池任务" }}
                              columns={[
                                nameCol({ title: "Agent", dataIndex: "label", width: 180 }),
                                nameCol({ title: "任务ID", dataIndex: "jobId", width: 260 }),
                                tagCol({ title: "状态", dataIndex: "status", width: 110, render: (value: string) => runtimeStatusTag(value) }),
                                numCol({ title: "客户端", dataIndex: "plannedClients", width: 90, render: (value: number) => value || "-" }),
                                numCol({ title: "创建进度", width: 130, render: (_: unknown, job: WireGuardClientsExecutionJob) => `${Number(job.summary?.created_clients || 0)}/${Number(job.summary?.planned_clients || job.plannedClients || 0)}` }),
                                numCol({
                                  title: "Ready",
                                  width: 110,
                                  render: (_: unknown, job: WireGuardClientsExecutionJob) => {
                                    const planned = Number(job.summary?.planned_clients || job.plannedClients || 0);
                                    const fromRows = wireGuardClientHealthRows.filter((row) => row.agent === job.label && row.ready).length;
                                    return `${Math.max(Number(job.summary?.ready_clients || 0), fromRows)}/${planned}`;
                                  }
                                }),
                                numCol({ title: "Refresh", width: 120, render: (_: unknown, job: WireGuardClientsExecutionJob) => `${Number(job.summary?.token_keepalive?.succeeded || 0)}/${Number(job.summary?.token_keepalive?.attempts || 0)}` }),
                                numCol({ title: "上下文行", width: 120, render: (_: unknown, job: WireGuardClientsExecutionJob) => job.contextStart ? `${job.contextStart}-${job.contextEnd}` : "-" }),
                                nameCol({ title: "输出目录", dataIndex: "outputDir" }),
                                nameCol({ title: "错误", dataIndex: "error", render: (value: string) => value || "-" })
                              ]}
                            />
                          </Stack>
                        </Section>
                        </Stack>
                        </Section>
                      ) : null}
                      {clientWorkStep === "context" ? (
                        <Section
                    collapsible
                    storageKey="client-context"
                          title={<SectionTitle title="当前 WireGuard 上下文" help="应用授权变更后，需要重新执行控制层登录/策略链路刷新 getUserAccessPolicy 返回值；客户端池会使用最新缓存的 user_contexts.jsonl 创建。" />}
                        >
                        <Stack gap="sm">
                          <Text>来源: {model.business.contextContent ? (model.business.contextPath || "GUI 已缓存/上传内容") : displayPath(wireGuardContextSourcePath())}</Text>
                          {wireGuardContextStats ? (
                            <>
                              <Toolbar dense>
                                <Tag color="blue">{wireGuardContextStats.rows} 行上下文</Tag>
                                <Tag color="green">私钥 {wireGuardContextStats.uniquePrivateKeys}</Tag>
                                <Tag color="green">公钥 {wireGuardContextStats.uniquePublicKeys}</Tag>
                                <Tag color="purple">allowIps {wireGuardContextStats.allowedIpCount}</Tag>
                                <Tag color={wireGuardContextAgeMinutes !== null && wireGuardContextAgeMs <= WIREGUARD_CONTEXT_MAX_AGE_MS ? "green" : "red"}>
                                  Token上下文 {wireGuardContextAgeMinutes === null ? "时间未知" : `${wireGuardContextAgeMinutes}分钟前`}
                                </Tag>
                              </Toolbar>
                                  <Text type="secondary">allowIps样例: {wireGuardContextStats.allowedIps.slice(0, 20).join(", ") || "-"}</Text>
                            </>
                          ) : (
                            <Text type="secondary">当前未缓存上下文内容。可在下方按 CSV 独立生成（点「创建客户端池」时也会自动生成），不需要先运行控制层专项压测。</Text>
                          )}
                          {!wireGuardContextStats && latestWireGuardContextError ? (
                            <Alert
                              type="warning"
                              showIcon
                              message="最近一次上下文生成未形成有效上下文"
                              description={latestWireGuardContextError.replace("客户端专项上下文生成失败: ", "")}
                            />
                          ) : null}
                          <FieldGrid columns={2}>
                            <Field label="控制器场景" hint="选择用于生成 WireGuard 上下文的控制层场景（需包含 login 与 accessPolicy）">
                              <Select
                                style={{ width: "100%" }}
                                value={wireGuardContextScenario?.id}
                                options={model.scenarios.map((s) => {
                                  const steps = effectiveControlScenarioSteps(s);
                                  const hasLogin = steps.some((st) => st.templateId === "login" || st.alias === "login");
                                  const hasAP = steps.some((st) => st.templateId === "accessPolicy" || st.alias === "accessPolicy");
                                  let tag = "";
                                  if (hasLogin && hasAP) {
                                    tag = " [推荐: 完整认证]";
                                  } else if (!hasLogin && !hasAP) {
                                    tag = " [缺登录与策略]";
                                  } else if (!hasLogin) {
                                    tag = " [缺少登录]";
                                  } else if (!hasAP) {
                                    tag = " [缺少策略]";
                                  }
                                  return {
                                    label: `${s.name || s.id}${tag}`,
                                    value: s.id
                                  };
                                })}
                                onChange={handleWireGuardContextScenarioChange}
                              />
                            </Field>
                            <Field label="生成上下文数" hint="按 CSV 行数生成 user_contexts.jsonl">
                              <InputNumber
                                min={1}
                                value={wireGuardContextTarget}
                                style={{ width: "100%" }}
                                onChange={(value) => setWireGuardContextTarget(Math.max(1, Number(value) || 1))}
                              />
                            </Field>
                          </FieldGrid>
                          {wireGuardContextScenario && !effectiveControlScenarioSteps(wireGuardContextScenario).some((st) => st.templateId === "login" || st.alias === "login") ? (
                            <Alert
                              type="warning"
                              showIcon
                              message="所选场景缺少登录认证（login）步骤"
                              description="该场景未执行 login 换取最新 Token，accessPolicy 将直接读取 CSV 历史 Token。若 Token 过期将导致 1121B3044-1112B0103 错误。建议选择「登录完整链路」或其他包含登录的场景。"
                            />
                          ) : null}
                          {wireGuardContextScenario && !effectiveControlScenarioSteps(wireGuardContextScenario).some((st) => st.templateId === "accessPolicy" || st.alias === "accessPolicy") ? (
                            <Alert
                              type="error"
                              showIcon
                              message="所选场景缺少策略获取（accessPolicy）步骤"
                              description="WireGuard 隧道所需 VIP、公钥与 allowIps 均由 accessPolicy 接口提取，当前场景无法生成有效 WireGuard 上下文。"
                            />
                          ) : null}
                          <ActionBar
                            primary={<Button type="primary" loading={wireGuardContextGenerating} onClick={generateWireGuardContexts}>按 CSV 生成上下文</Button>}
                            secondary={<Button onClick={() => setClientWorkStep("pool")}>下一步：配置客户端池</Button>}
                          />
                        </Stack>
                        </Section>
                      ) : null}
                      {clientWorkStep === "pool" ? (
                        <Section
                    collapsible
                    storageKey="client-health"
                          title={<SectionTitle title="客户端池状态与健康明细" help="展示客户端在线观测、客户端状态、容量阶梯和日志；Agent 任务、分片和操作已合并到上方 Agent 分配卡片。" />}
                        >
                        <Stack gap="sm">
                          <Section
                            title={<SectionTitle title="客户端在线观测" help={`客户端建好一个就记为 Ready，并按 ${clientTokenRefreshSec} 秒开始 refreshToken，不必等整池创建结束。整池完成后会再切到全量在线观测。页面每 ${Math.max(1, Number(model.run.remotePullSec || 5))} 秒拉取一次结果。`} />}
                          >
                            {wireGuardObserveJobs.length ? <Table
                              {...dataTable()}
                              rowKey="jobId"
                              dataSource={wireGuardObserveJobs}
                              columns={[
                                { title: "Agent", dataIndex: "label" },
                                { title: "状态", dataIndex: "status" },
                                numCol({ title: "隧道 Ready", render: (_, row: any) => `${Number(row.summary?.ready || 0)}/${Number(row.summary?.clients || 0)}` }),
                                tagCol({ title: "健康覆盖", render: (_, row: any) => row.summary?.health_mode === "rotating_sample" ? `${Number(row.summary?.health_observed_clients || 0)}/${Number(row.summary?.clients || 0)} (${fixedNumber(Number(row.summary?.health_coverage_rate || 0) * 100, 1)}%)` : "全量" }),
                                numCol({ title: "Refresh（成功/尝试/失败）", render: (_, row: any) => `${Number(row.summary?.token_keepalive?.succeeded || 0)}/${Number(row.summary?.token_keepalive?.attempts || 0)}/${Number(row.summary?.token_keepalive?.failed || 0)}` }),
                                { title: "Refresh错误", width: 260, render: (_, row: any) => { const detail = tokenKeepaliveRepresentativeError(row.summary); return detail ? <Text type="danger" ellipsis={{ tooltip: detail }}>{detail}</Text> : "-"; } },
                                { title: "最近更新", render: (_, row: any) => row.summary?.updated_at ? new Date(row.summary.updated_at).toLocaleTimeString() : "等待首轮采集" },
                                numCol({ title: "失败样本", render: (_, row: any) => Number(row.summary?.failure_samples?.length || 0) })
                              ]}
                            /> : wireGuardClientsJobs.length ? (
                              wireGuardClientsJobs.every((job) => isTerminalJobStatus(job.status)) ? (
                                <Alert
                                  type="info"
                                  showIcon
                                  message={`在线观测未运行：客户端池任务已结束（当前 Ready ${wireGuardClientReadyCount}/${Math.max(wireGuardClientHealthRows.length, wireGuardClientsJobs.reduce((sum, job) => sum + Number(job.plannedClients || job.summary?.planned_clients || 0), 0))}）。`}
                                  description="历史恢复不包含观测任务，不会自动续跑；需要继续在线观测请重新创建客户端池，或在目标验收中启动。"
                                />
                              ) : (
                                <Alert
                                  type="info"
                                  showIcon
                                  message={`创建中：Ready ${wireGuardClientReadyCount}/${Math.max(wireGuardClientHealthRows.length, wireGuardClientsJobs.reduce((sum, job) => sum + Number(job.plannedClients || job.summary?.planned_clients || 0), 0))}。已就绪客户端已开始 refreshToken。`}
                                  description={wireGuardTokenKeepaliveTotals.attempts > 0
                                    ? `Token 续存 ${wireGuardTokenKeepaliveTotals.succeeded}/${wireGuardTokenKeepaliveTotals.attempts} 成功，失败 ${wireGuardTokenKeepaliveTotals.failed}。整池创建完成后继续全量在线观测。`
                                    : "等待首个客户端就绪后发出 refreshToken。整池创建完成后继续全量在线观测。"}
                                />
                              )
                            ) : <Text type="secondary">创建客户端池后，已就绪客户端会立即开始 refreshToken，并在这里显示在线观测。</Text>}
                          </Section>
                          <Section
                    collapsible
                    storageKey="client-list"
                            title={<SectionTitle title="客户端列表" help="Ready 表示 namespace、wg interface、隧道地址、路由和客户端侧 peer 均已配置；握手时间、RX/TX 用于判断隧道是否真实存活。当前没有服务端网关 peer 反查接口时，不会把服务端 peer 存活伪装成已验证。" />}
                            extra={<Space wrap size={4}><Text type="secondary">总数 {wireGuardClientHealthRows.length} · {wireGuardClientAgentCounts || "按 Agent 汇总中"} · Ready {wireGuardClientReadyCount}/{wireGuardClientHealthRows.length || 0}</Text>{wireGuardTokenKeepaliveTotals.attempts > 0 ? <Tag color={wireGuardTokenKeepaliveTotals.failed > 0 ? "red" : "green"}>Token续存 {wireGuardTokenKeepaliveTotals.succeeded}/{wireGuardTokenKeepaliveTotals.attempts} 成功，失败 {wireGuardTokenKeepaliveTotals.failed}</Tag> : null}</Space>}
                          >
                            <Stack gap="sm">
                              {wireGuardCapacityLadderRows.length ? <Section
                    collapsible
                    storageKey="client-ladder"
                    title={<SectionTitle title="客户端阶梯容量看板" help="容量阶梯是离散验证点：先看集群总容量结论，再按创建节点展开定位。创建/Ready 使用进度条表达完成情况，不展示与容量结论无直接关系的 FD、RSS。" />}>
                                <Stack gap="md">
                                  <MetricGrid minTileWidth={150}>
                                    <MetricTile label="已验证最大容量" value={wireGuardCapacityLadderOverview.verifiedCapacity} tone="brand" />
                                    <MetricTile label="最大 Ready 容量" value={wireGuardCapacityLadderOverview.maxReady} />
                                    <MetricTile label="首个异常阶梯" value={wireGuardCapacityLadderOverview.firstAbnormal} tone={wireGuardCapacityLadderOverview.firstAbnormal && wireGuardCapacityLadderOverview.firstAbnormal !== "-" ? "warning" : "default"} />
                                    <MetricTile label="创建节点数" value={wireGuardCapacityLadderOverview.nodeCount} />
                                  </MetricGrid>
                                  <Table
                                    {...dataTable()}
                                    rowKey="key"
                                    dataSource={wireGuardCapacityLadderRows}
                                    columns={[
                                      { title: "阶梯", dataIndex: "name", width: 100 },
                                      { title: "集群目标", dataIndex: "plannedClients", width: 110, render: (value: number, row: any) => `${value}（每节点 ${row.plannedPerNode}）` },
                                      { title: "创建", width: 210, render: (_: unknown, row: any) => <Space size={6}><Progress percent={row.plannedClients ? Math.round(row.createdClients / row.plannedClients * 100) : 0} size="small" showInfo={false} style={{ width: 100 }} /><Text>{row.createdClients}/{row.plannedClients}</Text></Space> },
                                      { title: "Ready", width: 220, render: (_: unknown, row: any) => <Space size={6}><Progress percent={row.plannedClients ? Math.round(row.readyClients / row.plannedClients * 100) : 0} size="small" status={row.readyClients === row.plannedClients ? "success" : "exception"} showInfo={false} style={{ width: 100 }} /><Text>{row.readyClients}/{row.plannedClients}</Text></Space> },
                                      { title: "结论", dataIndex: "status", render: (value: string) => <Tag color={value === "验证通过" ? "green" : "orange"}>{value}</Tag> }
                                    ]}
                                  />
                                  <Collapse items={[{ key: "capacity-node-detail", label: "按创建节点查看阶梯明细", children: <Table
                                    {...dataTable()} rowKey="key" dataSource={wireGuardCapacityStepRows} columns={[
                                    { title: "创建节点", dataIndex: "agent" },
                                    numCol({ title: "节点目标", dataIndex: "plannedClients", width: 110 }),
                                    numCol({ title: "已创建", dataIndex: "createdClients", width: 100 }),
                                    numCol({ title: "Ready", dataIndex: "readyClients", width: 100 }),
                                    numCol({ title: "Ready率", dataIndex: "readyRate", width: 110, render: (value: number) => `${fixedNumber(value * 100, 2)}%` })
                                  ]} /> }]} />
                                </Stack>
                              </Section> : null}
                              <Table<WireGuardClientHealthRow>
                                {...dataTable<WireGuardClientHealthRow>({ scrollX: 2270 })}
                                rowKey="key"
								pagination={{
									...wireGuardClientPagination,
									showSizeChanger: true,
									pageSizeOptions: [20, 50, 100, 200, 500, 1000],
									showTotal: (total, range) => `显示 ${range[0]}-${range[1]}，共 ${total} 个客户端`,
									onChange: (current, pageSize) => setWireGuardClientPagination({ current, pageSize })
								}}
                                dataSource={wireGuardClientHealthRows}
                                locale={{ emptyText: "创建客户端池后显示每个 WireGuard namespace 的客户端状态。" }}
                                columns={[
                                  tagCol({ title: "状态", width: 150, render: (_, row: WireGuardClientHealthRow) => <Space wrap size={4}>{row.creationStatus === "ready" ? <Tag color="green">Ready</Tag> : row.creationStatus === "failed" ? <Tag color="red">创建失败</Tag> : row.creationStatus === "creating" ? <Tag color="blue">创建中</Tag> : <Tag color="orange">检查中</Tag>}{Number(row.tokenKeepaliveFailed || 0) > 0 ? <Tag color="red">续存失败</Tag> : null}</Space> }),
                                  numCol({ title: "序号", dataIndex: "index", width: 70 }),
                                  { title: "用户", dataIndex: "username", width: 120, render: (value?: string) => value || "-" },
                                  { title: "Namespace", dataIndex: "namespace", width: 170 },
                                  { title: "接口", dataIndex: "interface", width: 110 },
                                  { title: "隧道IP", dataIndex: "address", width: 150 },
                                  { title: "Token 续存", width: 210, render: (_, row: WireGuardClientHealthRow) => <Tooltip title={row.tokenKeepaliveLastError || undefined}><Tag color={Number(row.tokenKeepaliveFailed || 0) > 0 ? "red" : Number(row.tokenKeepaliveAttempts || 0) > 0 ? "green" : "default"}>{row.tokenKeepalive || "未启动"}</Tag></Tooltip> },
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
                              />
                            </Stack>
                          </Section>
                          <Collapse items={[{ key: "wireguard-clients-log", label: `客户端池日志（${wireGuardClientsLog.length} 条）`, children: <Input.TextArea rows={8} value={wireGuardClientsLog.join("\n")} readOnly /> }]} />
                        </Stack>
                        </Section>
                      ) : null}
                    </Stack>
                  </Section>
                )}
                {runDomain === "control" && (
                  <Section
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
                  <Section title={assetMode === "none" ? "控制层接口库" : undefined}>
                    <Stack gap="sm">
                      <Toolbar
                        extra={
                          <Space size={8}>
                            <Button type="primary" onClick={createInterfaceTemplate}>新增接口</Button>
                            <Button onClick={() => jmxInputRef.current?.click()}>从 JMX 导入</Button>
                            <Button onClick={() => downloadText("interfaces.json", JSON.stringify(model.templates, null, 2), "application/json")}>导出接口库(JSON)</Button>
                          </Space>
                        }
                      >
                        <Tag color="blue">{model.templates.length} 个接口模板</Tag>
                      </Toolbar>
                      <Table
                        {...dataTable({ scrollX: 900 })}
                        rowKey="id"
                        pagination={{
                          pageSize: controlInterfacePageSize,
                          showSizeChanger: true,
                          pageSizeOptions: [20, 50, 100],
                          onShowSizeChange: (_, size) => setControlInterfacePageSize(size),
                          onChange: (_, size) => setControlInterfacePageSize(size)
                        }}
                        dataSource={model.templates}
                        columns={[
                          {
                            title: "接口",
                            width: 260,
                            render: (_, row: InterfaceTemplate) => (
                              <Stack gap="xs">
                                <Tooltip title={row.name || "未命名接口"}><Text strong ellipsis>{row.name || "未命名接口"}</Text></Tooltip>
                                {row.id && row.id !== row.name ? <Text type="secondary" ellipsis style={{ fontSize: 12 }}>{row.id}</Text> : null}
                              </Stack>
                            )
                          },
                          tagCol({ title: "方法", width: 88, render: (_, row: InterfaceTemplate) => <Tag color="blue">{row.method}</Tag> }),
                          {
                            title: "路径",
                            render: (_, row: InterfaceTemplate) => (
                              <Tooltip title={row.path || "未配置路径"}><Text ellipsis>{row.path || "未配置路径"}</Text></Tooltip>
                            )
                          },
                          { title: "提取变量", width: 170, ellipsis: true, render: (_, row) => row.extractors.map((x) => x.key).join(", ") || "-" },
                          actionCol({
                            title: "操作",
                            width: 210,
                            render: (_: unknown, row: InterfaceTemplate) => (
                              <Space size={4}>
                                <Button size="small" onClick={() => { setEditingTemplate(row); setTemplateModalOpen(true); setDebugResult(null); }}>编辑</Button>
                                <Button size="small" onClick={() => { setControlDebugTarget(row); setDebugResult(null); }}>调试</Button>
                                <Popconfirm title="删除当前控制层接口？" description="删除后会从控制层场景中移除此接口。" okText="删除" cancelText="取消" onConfirm={() => removeInterfaceTemplate(row.id)}>
                                  <Button danger size="small">删除</Button>
                                </Popconfirm>
                              </Space>
                            )
                          })
                        ]}
                      />
                      {assetMode === "none" ? (
                        <ActionBar
                          primary={<Button type="primary" onClick={() => setControlWorkStep("scenarios")}>下一步：场景编排</Button>}
                          secondary={<Button onClick={() => setControlWorkStep("execution")}>直接去执行配置</Button>}
                        />
                      ) : null}
                    </Stack>
                  </Section>
                )}
                {controlWorkStep === "scenarios" && (
                  <Section title={assetMode === "none" ? "控制层场景编排" : undefined} extra={<Button size="small" type="primary" onClick={() => createScenario()}>新增场景</Button>}>
                    <Stack gap="sm">
                      <Table
                        {...dataTable({ scrollX: 720 })}
                        rowKey="id"
                        dataSource={model.scenarios}
                        columns={[
                          {
                            title: "场景",
                            width: 300,
                            render: (_, row: ScenarioModel) => (
                              <Stack gap="xs">
                                <InlineText value={row.name} onSave={(name) => patchScenario({ ...row, name })} />
                                {row.id && row.id !== row.name ? <Text type="secondary" ellipsis style={{ fontSize: 12 }}>{row.id}</Text> : null}
                              </Stack>
                            )
                          },
                          { title: "模式", width: 104, render: () => <Tag color="blue">顺序执行</Tag> },
                          {
                            title: "变量流",
                            width: 190,
                            render: (_, row: ScenarioModel) => {
                              const steps = effectiveControlScenarioSteps(row);
                              const consumes = uniqueStrings(steps.flatMap((step) => {
                                const template = model.templates.find((item) => item.id === step.templateId);
                                const refs = template
                                  ? extractTemplateRefs([template.path, JSON.stringify(template.headers || {}), template.bodyTemplate || ""].join("\n"))
                                  : [];
                                return [...(step.variableBindings || []).map((item) => item.to), ...refs];
                              }));
                              const produces = controlScenarioFreshProduces(steps, model.templates);
                              return (
                                <Space size={4} wrap>
                                  <Tag color="orange">消费 {consumes.length}</Tag>
                                  <Tag color="green">产出 {produces.length}</Tag>
                                  <Text type="secondary">{steps.length} 步</Text>
                                </Space>
                              );
                            }
                          },
                          actionCol({
                            title: "操作",
                            width: 258,
                            render: (_: unknown, row: ScenarioModel) => (
                              <Space size={4}>
                                <Button size="small" onClick={() => setEditingControlFlowScenarioId(row.id)}>流程树</Button>
                                <Button size="small" onClick={() => downloadText(`${row.name || "scenario"}.json`, JSON.stringify(row, null, 2), "application/json")}>导出</Button>
                                <Popconfirm title="删除当前控制层场景？" description="删除后会从执行计划和真实业务场景引用中移除。" okText="删除" cancelText="取消" onConfirm={() => deleteScenarioById(row.id)} disabled={model.scenarios.length <= 1}>
                                  <Button danger size="small" disabled={model.scenarios.length <= 1}>删除</Button>
                                </Popconfirm>
                              </Space>
                            )
                          })
                          ]}
                        />
                      <Collapse
                        defaultActiveKey={[]}
                        items={[{
                          key: "control-variable-flow",
                          label: "变量流详情（按场景查看）",
                          children: (
                            <Stack gap="sm">
                              <Select
                                style={{ width: 360, maxWidth: "100%" }}
                                placeholder="选择场景查看变量流"
                                value={selectedControlVariableFlowScenario?.id}
                                options={model.scenarios.map((scenario) => ({ label: `${scenario.name}（${scenario.id}）`, value: scenario.id }))}
                                onChange={setControlVariableFlowScenarioId}
                              />
                              <Table
                                {...dataTable({ scrollX: 980 })}
                                rowKey="key"
                                dataSource={controlLibraryVariableFlowRows}
                                locale={{ emptyText: "当前场景暂无可执行接口动作" }}
                                columns={[
                                  numCol({ title: "顺序", dataIndex: "order", width: 70 }),
                                  nameCol({ title: "步骤", dataIndex: "alias", width: 180 }),
                                  nameCol({ title: "接口", dataIndex: "template", width: 220 }),
                                  {
                                    title: "消费变量",
                                    render: (_: unknown, row: any) => row.consumeSources?.length ? row.consumeSources.map((item: { name: string; source: string }) => <Tag key={`${row.key}-${item.name}`} color={item.source === "csv" ? "blue" : item.source === "binding" ? "green" : item.source === "runtime" ? "purple" : undefined}>{item.name}</Tag>) : <Text type="secondary">无</Text>
                                  },
                                  {
                                    title: "产出变量",
                                    render: (_: unknown, row: any) => row.produces.length ? row.produces.map((item: string) => <Tag color="green" key={`${row.key}-${item}`}>{item}</Tag>) : <Text type="secondary">无</Text>
                                  }
                                ]}
                              />
                            </Stack>
                          )
                        }]}
                      />
                      {assetMode === "none" ? (
                        <ActionBar
                          primary={<Button type="primary" onClick={() => setControlWorkStep("execution")}>下一步：执行配置</Button>}
                          secondary={
                            <Space size={8}>
                              <Button onClick={() => setControlWorkStep("interfaces")}>返回接口库</Button>
                              <Button onClick={() => setControlWorkStep("status")}>跳到执行状态</Button>
                            </Space>
                          }
                        />
                      ) : null}
                    </Stack>
                  </Section>
                )}
                {assetMode === "none" && controlWorkStep === "execution" && (
                  <>
                <LoadPlanEditor
                  value={controlLoadPlan}
                  onChange={patchControlLoadPlan}
                  title="控制层统一压测模型"
                  hideFixedDetailsOnStaircase
                  renderFixedDetails={() => <Checkbox.Group value={controlSelectedScenarioIds} options={runRows.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchControlRunScenarioSelection(ids as string[])} />}
                  renderStageDetails={(stage) => renderStageScenarioPicker(stage, runRows.map((scenario) => ({ label: scenario.name, value: scenario.id })), controlSelectedScenarioIds, (scenarioAssignments) => patchControlLoadPlan({ ...controlLoadPlan, model: "staircase", stages: controlLoadPlan.model === "staircase" ? controlLoadPlan.stages.map((item) => item.id === stage.id ? { ...item, scenarioIds: scenarioAssignments.map((assignment) => assignment.scenarioId), scenarioAssignments } : item) : [] }))}
                />
                <Section title="连接与超时" description="控制层请求的连接复用方式、超时上限与 WireGuard 握手参数；高并发场景重点看下方的「每个 VU 独立 HTTP/3 连接」开关。">
                  <FieldGrid columns={3}>
                    <Field label="超时(s)" hint="单请求等待上限，超过即计失败">
                      <InputNumber value={model.run.timeoutSec} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, timeoutSec: Number(v) || 1 } })} />
                    </Field>
                    <Field label="连接方式">
                      <Select style={{ width: "100%" }} value={model.run.mode} options={[{ label: "连接复用", value: "reuse_connection" }, { label: "新建连接", value: "new_connection" }]} onChange={(v) => patchModel({ ...model, run: { ...model.run, mode: v } })} />
                    </Field>
                    <Field label="客户端公钥策略">
                      <Select
                        style={{ width: "100%" }}
                        value={model.run.wireGuardKeyStrategy || "per_user"}
                        options={[
                          { label: "按用户/devId生成", value: "per_user" },
                          { label: "固定客户端公钥", value: "static" },
                          { label: "按并发worker生成", value: "per_worker" }
                        ]}
                        onChange={(v) => patchModel({ ...model, run: { ...model.run, wireGuardKeyStrategy: v as WireGuardKeyStrategy } })}
                      />
                    </Field>
                    <Field label="服务端 Peer 公钥" span={2}>
                      <Input
                        value={model.run.wireGuardPeerPublicKey ?? DEFAULT_WIREGUARD_PEER_PUBLIC_KEY}
                        placeholder={DEFAULT_WIREGUARD_PEER_PUBLIC_KEY}
                        onChange={(e) => patchModel({ ...model, run: { ...model.run, wireGuardPeerPublicKey: e.target.value } })}
                      />
                    </Field>
                    <Field label="WG Endpoint" hint="不填时使用当前控制器 IP + 60002；实际隧道接入地址不同则手动填写 ip:port。">
                      <Input
                        value={model.run.wireGuardEndpoint || ""}
                        placeholder="不填默认使用 控制器IP:60002"
                        onChange={(e) => patchModel({ ...model, run: { ...model.run, wireGuardEndpoint: e.target.value } })}
                      />
                    </Field>
                  </FieldGrid>
                  <Stack gap="sm">
                    <Toolbar dense>
                      <Checkbox
                        checked={Boolean(model.run.perWorkerTransport)}
                        disabled={model.run.mode === "new_connection"}
                        onChange={(e) => patchModel({ ...model, run: { ...model.run, perWorkerTransport: e.target.checked } })}
                      >
                        每个 VU 独立 HTTP/3 连接（每 Worker 独立传输）
                      </Checkbox>
                    </Toolbar>
                    <Alert
                      type={model.run.mode === "new_connection" ? "info" : model.run.perWorkerTransport ? "success" : "warning"}
                      showIcon
                      message={
                        model.run.mode === "new_connection"
                          ? "当前为「新建连接」模式：每轮迭代本就会新建并关闭独立 QUIC 连接，此开关不生效"
                          : model.run.perWorkerTransport
                            ? "已开启：每个虚拟用户独占一条 HTTP/3（QUIC）连接，并发 N 即最多 N 条独立连接并行"
                            : "当前关闭：本任务所有虚拟用户共用一条 HTTP/3（QUIC）连接，请求会受对端单连接并发流上限与同一拥塞窗口约束而排队"
                      }
                      description={
                        model.run.mode === "new_connection"
                          ? "如需稳定压出目标并发，建议改用「连接复用」并按需控制本开关。"
                          : "关闭（默认）时端口与内存开销最小，适合小并发或只看吞吐；要压出「N 并发 ≈ N 个账号同时在线」的目标并发/在线数，应开启本开关：每个 VU 各建一条 QUIC 连接，各有独立流控与拥塞窗口。代价是每个 VU 占用一个 UDP 套接字并各做一次握手，几百以上并发需要执行机有足够的内存、nofile 与过渡时间；上千并发请配合多 Agent 分配权重分摊。"
                      }
                    />
                  </Stack>
                </Section>
                {renderAgentAssignmentCard("控制器 Agent 压测分配")}
                <Section title="Precheck 与校验" description="正式加压前的预检规模，以及 TLS 校验开关。">
                  <Stack gap="sm">
                    <FieldGrid columns={3}>
                      <Field label="Precheck目标">
                        <InputNumber value={model.run.precheckTarget} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, precheckTarget: Number(v) || 0 } })} />
                      </Field>
                      <Field label="Precheck并发">
                        <InputNumber value={model.run.precheckConcurrency} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, precheckConcurrency: Number(v) || 0 } })} />
                      </Field>
                    </FieldGrid>
                    <Toolbar dense>
                      <Checkbox checked={model.run.precheckEnabled} onChange={(e) => patchModel({ ...model, run: { ...model.run, precheckEnabled: e.target.checked } })}>启用 Precheck</Checkbox>
                      <Checkbox checked={model.run.insecure} onChange={(e) => patchModel({ ...model, run: { ...model.run, insecure: e.target.checked } })}>跳过 TLS 校验</Checkbox>
                    </Toolbar>
                  </Stack>
                </Section>
                <Section title="高级：限流、重试与客户端保护" description="默认不限流、不重试、不克隆账号。只有需要抑制登录风暴或复用账号时才调整；这些参数会随任务下发给 Agent 并写入 summary.config。">
                  <Stack gap="sm">
                    <FieldGrid columns={3}>
                      <Field label="账号克隆上限" hint="每个物理账号可派生的独立逻辑身份数；1 表示一个账号只对应一个虚拟用户，容量不足时任务直接失败而不是静默降并发">
                        <InputNumber min={1} value={model.run.identityCloneLimit ?? 1} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, identityCloneLimit: Math.max(1, Math.round(Number(v) || 1)) } })} />
                      </Field>
                      <Field label="全局 RPS 上限" hint="所有请求共享的总速率上限；0 表示不限速">
                        <InputNumber min={0} value={model.run.globalRps ?? 0} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, globalRps: Math.max(0, Math.round(Number(v) || 0)) } })} />
                      </Field>
                      <Field label="登录 RPS" hint="login 步骤的速率上限；0 表示不限速">
                        <InputNumber min={0} value={model.run.loginRps ?? 0} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, loginRps: Math.max(0, Math.round(Number(v) || 0)) } })} />
                      </Field>
                      <Field label="登出 RPS" hint="logout 步骤的速率上限；0 表示不限速">
                        <InputNumber min={0} value={model.run.logoutRps ?? 0} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, logoutRps: Math.max(0, Math.round(Number(v) || 0)) } })} />
                      </Field>
                      <Field label="刷新 Token RPS" hint="refreshToken 步骤的速率上限；0 表示不限速">
                        <InputNumber min={0} value={model.run.refreshRps ?? 0} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, refreshRps: Math.max(0, Math.round(Number(v) || 0)) } })} />
                      </Field>
                      <Field label="瞬时重试次数" hint="传输错误/429/5xx 的额外重试次数；0 表示不重试，保持失败率原始口径">
                        <InputNumber min={0} value={model.run.transientRetryAttempts ?? 0} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, transientRetryAttempts: Math.max(0, Math.round(Number(v) || 0)) } })} />
                      </Field>
                      <Field label="重试退避(ms)" hint="瞬时重试的基础退避；默认 250ms">
                        <InputNumber min={0} value={model.run.transientRetryBackoffMs ?? 250} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, transientRetryBackoffMs: Math.max(0, Math.round(Number(v) || 0)) } })} />
                      </Field>
                      <Field label="客户端堆告警(MB)" hint="压测进程堆超过该值时记录 guard_events；0 表示不判定">
                        <InputNumber min={0} value={model.run.clientGuardMaxHeapMb ?? 0} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, clientGuardMaxHeapMb: Math.max(0, Math.round(Number(v) || 0)) } })} />
                      </Field>
                      <Field label="客户端 Goroutine 告警" hint="压测进程 goroutine 超过该值时记录 guard_events；0 表示不判定">
                        <InputNumber min={0} value={model.run.clientGuardMaxGoroutines ?? 0} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, run: { ...model.run, clientGuardMaxGoroutines: Math.max(0, Math.round(Number(v) || 0)) } })} />
                      </Field>
                    </FieldGrid>
                  </Stack>
                </Section>
                <ActionBar
                  primary={<Button type="primary" onClick={() => setControlWorkStep("status")}>下一步：执行状态</Button>}
                  secondary={<Button onClick={() => setControlWorkStep("scenarios")}>返回场景编排</Button>}
                />
                  </>
                )}
                {/* 执行状态页不再放「回到某一步」的按钮：上方步骤条已经能直接跳转 */}
                  </Section>
                )}
                {runDomain === "business" && (
                <Section
                  id="business-test-card"
                  title={<SectionTitle title={assetMode === "businessInterfaces" || assetMode === "businessScenarios" ? "业务访问资产" : "业务层访问测试"} help="业务接口库和业务场景库作为可复用资产；业务访问专项和真实业务场景会引用这些资产执行压测。" />}
                  extra={assetMode === "none" ? (
                    <Switch
                      checked={model.business.enabled}
                      onChange={(v) => patchModel({ ...model, business: { ...model.business, enabled: v } })}
                    />
                  ) : null}
                >
                  {model.business.enabled || assetMode === "businessInterfaces" || assetMode === "businessScenarios" ? (
                    <Stack gap="md">
                      {assetMode === "none" ? (
                        <Tabs
                          activeKey={businessWorkMode}
                          onChange={(key) => setBusinessWorkStep(key as BusinessWorkStep)}
                          items={[
                            { key: "execution", label: <RunDomainLabel title="执行配置" desc="负载/上下文/选择" /> },
                            { key: "status", label: <RunDomainLabel title="执行状态" desc="任务/日志/结果" /> }
                          ]}
                        />
                      ) : null}
                      {businessWorkMode === "execution" && (
                        <>
                      <LoadPlanEditor
                        value={businessLoadPlan}
                        onChange={patchBusinessLoadPlan}
                        title="业务访问统一压测模型"
                        hideFixedDetailsOnStaircase
                        extra={<Checkbox checked={model.business.insecureTLS} onChange={(e) => patchModel({ ...model, business: { ...model.business, insecureTLS: e.target.checked } })}>跳过业务 TLS 校验</Checkbox>}
                        renderFixedDetails={() => <Checkbox.Group value={businessSelectedScenarioIds} options={orderedBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchBusinessRunScenarioSelection(ids as string[])} />}
                        renderStageDetails={(stage) => renderStageScenarioPicker(stage, orderedBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id })), businessSelectedScenarioIds, (scenarioAssignments) => patchBusinessLoadPlan({ ...businessLoadPlan, model: "staircase", stages: businessLoadPlan.model === "staircase" ? businessLoadPlan.stages.map((item) => item.id === stage.id ? { ...item, scenarioIds: scenarioAssignments.map((assignment) => assignment.scenarioId), scenarioAssignments } : item) : [] }))}
                      />
                      <Section title="业务连接模式" description="请求模式适合业务功能和请求吞吐；hold_open 只用于验证经 WireGuard 转发的 TCP/TLS 保持连接数。">
                        <FieldGrid columns={2}>
                          <Field label="执行模式">
                            <Select
                              style={{ width: "100%" }}
                              value={model.business.connectionMode || "request"}
                              options={[{ label: "请求模式（request）", value: "request" }, { label: "保持连接（hold_open）", value: "hold_open" }]}
                              onChange={(value) => patchModel({ ...model, business: { ...model.business, connectionMode: value as "request" | "hold_open" } })}
                            />
                          </Field>
                          <Alert
                            type={model.business.connectionMode === "hold_open" ? "success" : "info"}
                            showIcon
                            message={model.business.connectionMode === "hold_open" ? "本轮将统计保持连接峰值" : "本轮按业务请求统计，不宣称长连接容量"}
                          />
                        </FieldGrid>
                      </Section>
                      {renderAgentAssignmentCard("业务访问 Agent 压测分配")}
                      <ActionBar
                        primary={<Button type="primary" onClick={() => setBusinessWorkStep("status")}>下一步：执行状态</Button>}
                        secondary={assetMode === "none" ? null : <Button onClick={() => setBusinessWorkStep("scenarios")}>返回场景编排</Button>}
                      />
                        </>
                      )}
                      {businessWorkMode === "interfaces" && (
                        <>
                      <Section
                      collapsible
                      storageKey="biz-interfaces"
                      title="业务接口库" extra={<Button size="small" type="primary" onClick={addBusinessInterface}>新增业务接口</Button>}>
                        <Table
                          {...dataTable({ scrollX: 900 })}
                          rowKey="id"
                          dataSource={model.business.interfaces}
                          columns={[
                            {
                              title: "接口",
                              width: 250,
                              render: (_, row: BusinessInterface) => (
                                <Stack gap="xs">
                                  <Tooltip title={row.name || "未命名接口"}><Text strong ellipsis>{row.name || "未命名接口"}</Text></Tooltip>
                                  <Text type="secondary" ellipsis style={{ fontSize: 12 }}>{row.id}</Text>
                                </Stack>
                              )
                            },
                            tagCol({ title: "类型", width: 88, render: (_, row: BusinessInterface) => <Tag color="geekblue">{({ http: "HTTP", download: "下载", upload: "上传" } as Record<string, string>)[row.kind] || row.kind}</Tag> }),
                            tagCol({ title: "方法", width: 88, render: (_, row: BusinessInterface) => <Tag color="blue">{row.method}</Tag> }),
                            {
                              title: "业务 URL",
                              render: (_, row: BusinessInterface) => <Tooltip title={row.url || "未配置 URL"}><Text ellipsis>{row.url || "未配置 URL"}</Text></Tooltip>
                            },
                            {
                              title: "校验",
                              width: 110,
                              render: (_, row: BusinessInterface) => <Text type="secondary">{(row.validation?.status_codes || [200]).join(", ")}</Text>
                            },
                            actionCol({
                              title: "操作",
                              width: 210,
                              render: (_: unknown, row: BusinessInterface) => (
                                <Space size={4}>
                                  <Button size="small" onClick={() => openBusinessInterfaceEditor(row)}>编辑</Button>
                                  <Button size="small" onClick={() => { setBusinessDebugTarget(row); setBusinessDebugContextIds([]); setBusinessDebugResult(null); }}>调试</Button>
                                  <Button danger size="small" onClick={() => removeBusinessInterface(row.id)}>删除</Button>
                                </Space>
                              )
                            })
                          ]}
                        />
                      </Section>
                      <Section title="业务变量流">
                        <Collapse
                          defaultActiveKey={[]}
                          items={[{
                            key: "business-variable-flow",
                            label: "变量流详情（按场景查看）",
                            children: (
                              <Stack gap="sm">
                                <Select
                                  style={{ width: 360, maxWidth: "100%" }}
                                  placeholder="选择场景查看变量流"
                                  value={selectedBusinessVariableFlowScenario?.id}
                                  options={model.business.scenarios.map((scenario) => ({ label: `${scenario.name}（${scenario.id}）`, value: scenario.id }))}
                                  onChange={setBusinessVariableFlowScenarioId}
                                />
                                <Table
                                  {...dataTable({ scrollX: 980 })}
                                  rowKey="key"
                                  dataSource={businessVariableFlowRows}
                                  locale={{ emptyText: "暂无业务变量流。请先在业务场景中添加接口，并在接口模板中使用 ${变量名} 或配置响应提取变量。" }}
                                  columns={[
                                    numCol({ title: "顺序", dataIndex: "order", width: 80 }),
                                    nameCol({ title: "接口", dataIndex: "interfaceName", width: 240 }),
                                    {
                                      title: "消费变量",
                                      render: (_: unknown, row: { key: string; consumes: string[] }) => row.consumes.length ? row.consumes.map((name) => <Tag key={`${row.key}-${name}`} color="orange">{name}</Tag>) : <Text type="secondary">无</Text>
                                    },
                                    {
                                      title: "产出变量",
                                      render: (_: unknown, row: { key: string; consumes: string[]; produces: string[] }) => row.produces.length ? row.produces.map((name) => <Tag key={`${row.key}-${name}`} color="green">{name}</Tag>) : <Text type="secondary">无</Text>
                                    }
                                  ]}
                                />
                              </Stack>
                            )
                          }]}
                        />
                      </Section>
                      <ActionBar
                        primary={<Button type="primary" onClick={() => setBusinessWorkStep("scenarios")}>下一步：场景编排</Button>}
                        secondary={assetMode === "none" ? <Button onClick={() => setBusinessWorkStep("execution")}>直接去执行配置</Button> : null}
                      />
                        </>
                      )}
                      {businessWorkMode === "scenarios" && (
                        <>
                      <Section
                      collapsible
                      storageKey="biz-scenarios"
                      title="业务场景编排" extra={<Button size="small" type="primary" onClick={addBusinessScenario}>新增业务场景</Button>}>
                        <Table<BusinessScenario>
                          {...dataTable<BusinessScenario>({ scrollX: 900 })}
                          rowKey="id"
                          dataSource={model.business.scenarios}
                          columns={[
                            {
                              title: "场景",
                              width: 200,
                              render: (_, row) => (
                                <Stack gap="xs">
                                  <InlineText value={row.name} onSave={(name) => patchBusinessScenario(row.id, { name })} />
                                  {row.id && row.id !== row.name ? <Text type="secondary" ellipsis style={{ fontSize: 12 }}>{row.id}</Text> : null}
                                </Stack>
                              )
                            },
                            {
                              title: "模式",
                              width: 116,
                              render: (_, row) => (
                                <Select
                                  value={row.mode}
                                  style={{ width: "100%" }}
                                  options={[{ label: "顺序执行", value: "sequence" }, { label: "权重随机", value: "weighted_random" }]}
                                  onChange={(v) => updateBusinessScenarioMode(row.id, v)}
                                />
                              )
                            },
                            {
                              title: "接口顺序",
                              width: 260,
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
                              width: 192,
                              render: (_, row) => {
                                if (row.mode !== "weighted_random") return <Text type="secondary">顺序执行时按选择顺序调用</Text>;
                                const total = businessStepWeightTotal(row.steps || []);
                                return (
                                  <Stack gap="xs">
                                    {(row.steps || []).filter((step) => step.enabled !== false).map((step) => {
                                      const iface = model.business.interfaces.find((item) => item.id === step.interface_id);
                                      return (
                                        <div key={step.interface_id} style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", minWidth: 0 }}>
                                          <Text style={{ flex: "1 1 0", minWidth: 0 }} ellipsis>{iface?.name || step.interface_id}</Text>
                                          <InputNumber
                                            min={0}
                                            max={100}
                                            addonAfter="%"
                                            value={Number(step.weight || 0)}
                                            style={{ width: 88, flex: "0 0 auto" }}
                                            onChange={(v) => updateBusinessScenarioStepWeight(row.id, step.interface_id, Number(v) || 0)}
                                          />
                                        </div>
                                      );
                                    })}
                                    <Text type={total === 100 ? "secondary" : "danger"}>合计 {total}/100</Text>
                                  </Stack>
                                );
                              }
                            },
                            actionCol({
                              title: "操作",
                              width: 132,
                              render: (_: unknown, row: BusinessScenario) => <Space size={4}><Button size="small" onClick={() => setEditingBusinessFlowScenarioId(row.id)}>流程树</Button><Button danger size="small" onClick={() => removeBusinessScenario(row.id)}>删除</Button></Space>
                            })
                          ]}
                        />
                      </Section>
                      <ActionBar
                        primary={assetMode === "none" ? <Button type="primary" onClick={() => setBusinessWorkStep("execution")}>下一步：执行配置</Button> : null}
                        secondary={
                          <Space size={8}>
                            <Button onClick={() => setBusinessWorkStep("interfaces")}>返回接口与变量</Button>
                            {assetMode === "none" ? <Button onClick={() => setBusinessWorkStep("status")}>跳到执行状态</Button> : null}
                          </Space>
                        }
                      />
                        </>
                      )}
                      {businessWorkMode === "status" && (
                        <>
                      {directBusinessJobs.length ? (
                        <Section title="运行时观测">
                          <Stack gap="sm">
                            <MetricGrid minTileWidth={150}>
                              <MetricTile
                                label="状态"
                                value={directBusinessRunning ? "执行中" : directBusinessPhase === "done" ? "完成" : directBusinessPhase === "failed" ? "失败" : directBusinessPhase === "stopped" ? "已停止" : "未执行"}
                                tone={directBusinessPhase === "failed" ? "error" : directBusinessRunning ? "brand" : directBusinessPhase === "done" ? "success" : "default"}
                              />
                              <MetricTile label="当前阶段" value={businessCurrentPhase} footnote={`任务数 ${businessLiveObservation.jobRows.length}`} />
                              <MetricTile label="计划总时长" value={formatDurationSec(businessLiveObservation.plannedSec)} />
                              <MetricTile label="实际执行时长" value={formatDurationSec(businessLiveObservation.elapsedSec)} footnote={`阶段剩余 ${formatDurationSec(businessLiveObservation.remainingSec)}`} />
                              <MetricTile label="样本数" value={businessLiveObservation.total} footnote={`成功 ${businessLiveObservation.success}${businessLiveObservation.basis === "last_phase" ? " · 末阶段口径" : ""}`} />
                              <MetricTile label="失败样本" value={businessLiveObservation.fail} tone={businessLiveObservation.fail > 0 ? "error" : "default"} />
                              <MetricTile
                                label="成功率"
                                value={fixedNumber(businessLiveObservation.successRate * 100)}
                                suffix="%"
                                tone={businessLiveObservation.successRate >= 0.99 ? "success" : businessLiveObservation.successRate >= 0.9 ? "warning" : "error"}
                              />
                              <MetricTile label="TPS" value={fixedNumber(businessLiveObservation.rps)} tone="brand" footnote={businessLiveObservation.basis === "last_phase" ? "末阶段口径" : undefined} />
                              <MetricTile label="响应体下载" value={fixedNumber(businessLiveObservation.downloadMbps, 3)} suffix="Mbps" />
                              <MetricTile label="请求体上传" value={fixedNumber(businessLiveObservation.uploadMbps, 3)} suffix="Mbps" />
                            </MetricGrid>
                            {businessLiveObservation.plannedSec > 0 ? <Progress percent={Math.min(100, Number((businessLiveObservation.elapsedSec / businessLiveObservation.plannedSec * 100).toFixed(1)))} status={directBusinessPhase === "failed" ? "exception" : directBusinessRunning ? "active" : "normal"} /> : null}
                            <RuntimeFailureSamples
                              samples={businessLiveObservation.failure_samples}
                              totalFailures={businessLiveObservation.fail}
                              totalLabel="失败请求"
                            />
                            <Table
                              {...dataTable({ scrollX: 980 })}
                              rowKey="jobId"
                              dataSource={directBusinessJobs}
                              locale={{ emptyText: "启动业务层压测后显示执行端任务状态。" }}
                              columns={[
                                nameCol({ title: "任务", dataIndex: "label", width: 180 }),
                                nameCol({ title: "任务ID", dataIndex: "jobId", width: 260 }),
                                tagCol({ title: "状态", dataIndex: "status", width: 100, render: (value: string) => runtimeStatusTag(value) }),
                                nameCol({ title: "场景", dataIndex: "scenarioNames", width: 240, render: (value?: string[]) => (value || []).join(" -> ") || "-" }),
                                numCol({ title: "并发", dataIndex: "concurrency", width: 90 })
                              ]}
                            />
                            {businessPhaseRows.length ? <Table
                              {...dataTable({ scrollX: 1080 })}
                              rowKey="key"
                              dataSource={businessPhaseRows}
                              columns={[
                                nameCol({ title: "阶段", dataIndex: "name" }),
                                numCol({ title: "并发", dataIndex: "concurrency", width: 90 }),
                                numCol({ title: "时长(s)", dataIndex: "durationSec", width: 100 }),
                                numCol({ title: "样本", dataIndex: "total", width: 90 }),
                                numCol({ title: "成功", dataIndex: "success", width: 90 }),
                                numCol({ title: "失败", dataIndex: "fail", width: 90, render: (value: number) => <Text type={value > 0 ? "danger" : undefined}>{value}</Text> }),
                                numCol({ title: "TPS", dataIndex: "rps", width: 90, render: (value: number) => fixedNumber(value) }),
                                numCol({ title: "平均(ms)", dataIndex: "avgMs", width: 110, render: (value: number) => fixedNumber(value) }),
                                numCol({ title: "P95(ms)", dataIndex: "p95Ms", width: 110, render: (value: number) => value > 0 ? fixedNumber(value) : "-" }),
                                numCol({ title: "P99(ms)", dataIndex: "p99Ms", width: 110, render: (value: number) => value > 0 ? fixedNumber(value) : "-" })
                              ]}
                            /> : null}
                          </Stack>
                        </Section>
                      ) : null}
                      <ActionBar
                        primary={
                          <Space size={8}>
                            <Button type="primary" onClick={() => confirmStartWithReadiness("业务层压测", startBusinessTest)} loading={businessPhase === "starting"} disabled={businessRunning}>开始业务层压测</Button>
                            <Button danger onClick={stopBusinessTest} loading={businessPhase === "stopping"} disabled={!directBusinessRunning || businessPhase === "stopping"}>停止业务层压测</Button>
                          </Space>
                        }
                        secondary={
                          <Space size={8}>
                            <Button disabled={!directBusinessJobs.length} onClick={() => { setView("result"); setResultSubView("business"); }}>查看业务层结果</Button>
                            <Button onClick={() => setBusinessWorkStep("execution")}>回到执行配置</Button>
                          </Space>
                        }
                        note={
                          assetMode === "none" ? null : (
                            <Space size={8}>
                              <Button size="small" type="text" onClick={() => setBusinessWorkStep("interfaces")}>回到接口与变量</Button>
                              <Button size="small" type="text" onClick={() => setBusinessWorkStep("scenarios")}>回到场景编排</Button>
                            </Space>
                          )
                        }
                      />
                      {directBusinessJobs.length ? <Collapse items={[{ key: "business-log", label: `执行日志（${businessLog.length} 条）`, children: <Input.TextArea rows={6} value={businessLog.join("\n")} readOnly /> }]} /> : null}
                        </>
                      )}
                    </Stack>
                  ) : (
                    <EmptyGuide
                      icon={<ApiOutlined />}
                      title="业务层访问测试尚未开启"
                      reason="这个专项默认关闭，避免每次跑控制层都顺带压业务接口。开启后它会复用控制层拿到的登录上下文，独立发起业务层访问压测。"
                      actions={
                        <Button type="primary" onClick={() => patchModel({ ...model, business: { ...model.business, enabled: true } })}>
                          开启业务层访问测试
                        </Button>
                      }
                      preview={[
                        { label: "执行配置", hint: "负载、上下文与接口选择" },
                        { label: "运行时观测", hint: "阶段、样本、成功率" },
                        { label: "业务阶段明细", hint: "预热 / 稳态 / 冷却" },
                        { label: "业务接口明细", hint: "TPS 与上下行带宽" }
                      ]}
                      footnote="需要先在「配置资产 › 业务接口库」里准备好接口；没有接口时开启也跑不出结果。"
                    />
                  )}
                </Section>
                )}
                {runDomain === "tunnel" && (
                <Section
                  id="tunnel-test-card"
                  title={<SectionTitle title="网络链路专项" help="通过本地或远程 Agent 调用 iperf3，适合观察 WireGuard 隧道吞吐、丢包率、jitter 和长时间稳定性。" />}
                  extra={
                    <Switch
                      checked={model.tunnel.enabled}
                      onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, enabled: v } })}
                    />
                  }
                >
                  {model.tunnel.enabled ? (
                    <Stack gap="md">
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
                      <Section
                      collapsible
                      storageKey="iperf-topo"
                      title="iperf3 拓扑" description="选择 Server 与 Client 执行端；未选择 Client 时沿用终端管理里已勾选的 Agent。">
                        <Stack gap="sm">
                          <FieldGrid columns={3}>
                            <Field label="Server 来源">
                              <Select
                                style={{ width: "100%" }}
                                value={model.tunnel.autoServerEnabled ? "agent" : "custom"}
                                options={[
                                  { label: "自定义 Server", value: "custom" },
                                  { label: "使用已有 Agent", value: "agent" }
                                ]}
                                onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, autoServerEnabled: v === "agent" } })}
                              />
                            </Field>
                            <Field
                              label={model.tunnel.autoServerEnabled ? "Server Agent" : "Server 地址"}
                              hint={model.tunnel.autoServerEnabled && model.run.remoteEnabled && !agents.some((agent) => agent.status === "online")
                                ? <Text type="danger">当前没有在线 Agent，无法启动 iperf3 Server</Text>
                                : undefined}
                            >
                              {model.tunnel.autoServerEnabled ? (
                                <Select
                                  style={{ width: "100%" }}
                                  placeholder={model.run.remoteEnabled ? "选择 Server Agent" : "本地执行端"}
                                  value={model.run.remoteEnabled ? (model.tunnel.serverAgentId || undefined) : "local"}
                                  disabled={!model.run.remoteEnabled}
                                  options={
                                    model.run.remoteEnabled
                                    ? tunnelServerAgents.map((agent) => ({
                                          label: agentDisplayName(agent),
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
                                  onChange={(e) => patchModel({ ...model, tunnel: { ...model.tunnel, server: e.target.value } })}
                                />
                              )}
                            </Field>
                            <Field label="端口">
                              <InputNumber value={model.tunnel.port} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, port: Number(v) || 10021 } })} />
                            </Field>
                            <Field label="Client Agent" span={2} hint="未选择时使用终端管理中已选择的 Agent。">
                              <Select
                                mode="multiple"
                                style={{ width: "100%" }}
                                placeholder={model.run.remoteEnabled ? "选择执行 iperf3 的 Client Agent" : "本地执行端"}
                                value={model.tunnel.clientAgentIds || []}
                                disabled={!model.run.remoteEnabled}
                                options={pressureTestAgents.filter((agent) => agent.status === "online").map((agent) => ({ label: agentDisplayName(agent), value: agent.id }))}
                                onChange={(clientAgentIds) => patchModel({ ...model, tunnel: { ...model.tunnel, clientAgentIds } })}
                              />
                            </Field>
                          </FieldGrid>
                          {model.tunnel.autoServerEnabled && model.run.remoteEnabled ? (
                            <Text type="secondary">实际 iperf3 Server 连接地址：{(() => {
                              const serverAgent = agents.find((agent) => agent.id === model.tunnel.serverAgentId);
                              const serverHost = serverAgent ? tunnelAddressForAgent(serverAgent) : "";
                              return serverHost ? `${serverHost}:${model.tunnel.port}` : "请选择 Server Agent";
                            })()}</Text>
                          ) : null}
                        </Stack>
                      </Section>
                      <Section
                      collapsible
                      storageKey="iperf-params"
                      title="链路参数" description="协议、压测时长、并行流与带宽上限；UDP 才需要指定带宽。">
                        <Stack gap="sm">
                          <FieldGrid columns={4}>
                            <Field label="协议">
                              <Select
                                style={{ width: "100%" }}
                                value={model.tunnel.protocol}
                                options={[{ label: "UDP", value: "udp" }, { label: "TCP", value: "tcp" }]}
                                onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, protocol: v } })}
                              />
                            </Field>
                            <Field label="时长(s)">
                              <InputNumber value={model.tunnel.durationSec} style={{ width: "100%" }} onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, durationSec: Number(v) || 60 } })} />
                            </Field>
                            <Field label="并行流" hint={model.tunnel.protocol === "udp" ? "UDP 单流，固定 1（不下发 -P）" : undefined}>
                              <InputNumber value={model.tunnel.parallel} style={{ width: "100%" }} disabled={model.tunnel.protocol === "udp"} onChange={(v) => patchModel({ ...model, tunnel: { ...model.tunnel, parallel: Number(v) || 1 } })} />
                            </Field>
                            {model.tunnel.protocol === "udp" ? (
                              <Field label="带宽" hint="留空默认 100M（执行器强制兜底，非 iperf3 默认限速）">
                                <Input
                                  value={model.tunnel.bandwidth}
                                  placeholder="100M"
                                  onChange={(e) => patchModel({ ...model, tunnel: { ...model.tunnel, bandwidth: e.target.value } })}
                                />
                              </Field>
                            ) : null}
                          </FieldGrid>
                          <Toolbar dense>
                            <Checkbox
                              checked={model.tunnel.protocol !== "udp" && model.tunnel.reverse}
                              disabled={model.tunnel.protocol === "udp"}
                              onChange={(e) => patchModel({ ...model, tunnel: { ...model.tunnel, reverse: e.target.checked } })}
                            >反向模式</Checkbox>
                            {model.tunnel.protocol === "udp" ? (
                              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                （UDP 模式下 SDP 零信任网关仅支持正向上行打流；反向打流需使用 TCP）
                              </Typography.Text>
                            ) : null}
                          </Toolbar>
                        </Stack>
                      </Section>
                        </>
                      )}
                      {tunnelWorkStep === "execution" && (
                        <>
                      {(tunnelRunning || tunnelJobs.length || tunnelSummaries.length) ? (
                        <Section title="运行时观测">
                          <Stack gap="sm">
                            <MetricGrid minTileWidth={150}>
                              <MetricTile
                                label="状态"
                                value={tunnelRunning || tunnelPhase === "starting" || tunnelPhase === "stopping" ? "执行中" : tunnelPhase === "done" ? "完成" : tunnelPhase === "failed" ? "失败" : tunnelPhase === "stopped" ? "已停止" : "未执行"}
                                tone={tunnelPhase === "failed" ? "error" : tunnelRunning ? "brand" : tunnelPhase === "done" ? "success" : "default"}
                              />
                              <MetricTile label="计划总时长" value={formatDurationSec(tunnelSummaries[0]?.durationSec || model.tunnel.durationSec)} />
                              <MetricTile label="实际执行时长" value={tunnelJobs.length ? tunnelTiming.value : "0秒"} footnote={tunnelJobs.length ? tunnelTiming.footnote : undefined} />
                              <MetricTile label="任务数" value={tunnelJobs.length} />
                              <MetricTile label="样本数" value={tunnelObservationRows.length} suffix="条" />
                              <MetricTile
                                label="协议"
                                value={(tunnelObservationRows.find((row) => row.protocol)?.protocol || model.tunnel.protocol).toUpperCase()}
                                footnote={(() => {
                                  const taskProtocol = tunnelObservationRows.find((row) => row.protocol)?.protocol || model.tunnel.protocol;
                                  return `并行流 ${taskProtocol === "udp" ? 1 : model.tunnel.parallel}`;
                                })()}
                              />
                            </MetricGrid>
                            <Table
                              {...dataTable({ scrollX: 900 })}
                              rowKey="jobId"
                              dataSource={tunnelJobs}
                              locale={{ emptyText: "启动网络链路专项后显示 iperf3 任务状态。" }}
                              columns={[
                                nameCol({ title: "任务", dataIndex: "label", width: 180 }),
                                nameCol({ title: "任务ID", dataIndex: "jobId", width: 260 }),
                                tagCol({ title: "状态", dataIndex: "status", width: 100, render: (value: string) => runtimeStatusTag(value) }),
                                nameCol({ title: "Server", dataIndex: "server", width: 180, render: (value: string) => value || model.tunnel.server || "-" }),
                                nameCol({ title: "错误", dataIndex: "error", render: (value: string) => value || "-" })
                              ]}
                            />
                          </Stack>
                        </Section>
                      ) : null}
                      <ActionBar
                        primary={
                          <Space size={8}>
                            <Button type="primary" onClick={() => confirmStartWithReadiness("网络链路专项", async () => { await startTunnelTest(); })} loading={tunnelPhase === "starting"} disabled={tunnelRunning}>开始链路测试</Button>
                            <Button danger onClick={stopTunnelTest} loading={tunnelPhase === "stopping"} disabled={!tunnelRunning || tunnelPhase === "stopping"}>停止链路测试</Button>
                          </Space>
                        }
                        secondary={<Button onClick={() => { setResultSubView("tunnel"); setReportDomainSelection("tunnel"); setView("result"); }}>查看链路结果</Button>}
                      />
                      <Collapse items={[{ key: "tunnel-log", label: `执行日志（${tunnelLog.length} 条）`, children: <Input.TextArea rows={5} value={tunnelLog.join("\n")} readOnly /> }]} />
                        </>
                      )}
                    </Stack>
                  ) : (
                    <EmptyGuide
                      icon={<CloudServerOutlined />}
                      title="网络链路专项尚未开启"
                      reason="这个专项默认关闭，避免误对生产链路打流。开启后可以单独启动 iperf3，测量 WireGuard 隧道的吞吐、丢包率与抖动，不依赖控制层压测按钮。"
                      actions={
                        <Button type="primary" onClick={() => patchModel({ ...model, tunnel: { ...model.tunnel, enabled: true } })}>
                          开启网络链路专项
                        </Button>
                      }
                      preview={[
                        { label: "隧道吞吐", hint: "发送 / 接收 Mbps" },
                        { label: "链路质量", hint: "丢包率与 Jitter" },
                        { label: "采样明细", hint: "按 Agent 与协议拆分" },
                        { label: "原始日志", hint: "iperf3 client JSON" }
                      ]}
                      footnote="UDP 与 TCP 的结论口径不同：UDP 看丢包与抖动，TCP 看接收侧吞吐；两者不能直接对比。"
                    />
                  )}
                </Section>
                )}
                {runDomain === "control" && assetMode === "none" && controlWorkStep === "status" && (
                  <Section
                    title={<SectionTitle title="控制层执行" help="开始压测会真实调用执行端 API。当前 Job 状态会持续回写到日志和结果展示。" />}
                  >
                {(running || executionJobs.length || summaryRaw) ? (
                  <Section title="运行时观测">
                      <Stack gap="sm">
                        <MetricGrid minTileWidth={150}>
                          <MetricTile
                            label="状态"
                            value={running || runPhase === "starting" || runPhase === "stopping" ? "执行中" : runPhase === "done" ? "完成" : runPhase === "failed" ? "失败" : runPhase === "stopped" ? "已停止" : "未执行"}
                            tone={runPhase === "failed" ? "error" : running ? "brand" : runPhase === "done" ? "success" : "default"}
                          />
                          <MetricTile label="计划总时长" value={targetDuration || controlLoadTotalDuration || 0} suffix="s" />
                          <MetricTile label="实际执行时长" value={controlLiveObservation?.elapsedSec || 0} suffix="s" />
                          <MetricTile label="任务 Agent 数" value={new Set((controlLiveObservation?.jobRows || []).map((job) => job.agent)).size} />
                          <MetricTile
                            label="当前阶段"
                            value={controlLiveObservation?.currentStage || "-"}
                            footnote={`已耗时 ${controlLiveObservation?.elapsedSec || 0}s · 剩余 ${controlLiveObservation?.remainingSec || 0}s`}
                          />
                          <MetricTile
                            label="样本数"
                            value={controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.total_steps || 0}
                            footnote={`成功 ${controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.success || 0}`}
                          />
                          <MetricTile
                            label="失败样本"
                            value={controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.fail || 0}
                            tone={Number(controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.fail || 0) > 0 ? "error" : "default"}
                          />
                        </MetricGrid>
                      {(controlLiveObservation?.plannedSec || 0) > 0 ? <Progress percent={Math.min(100, Number(((Number(controlLiveObservation?.elapsedSec || 0) / Number(controlLiveObservation?.plannedSec || 1) * 100).toFixed(1))))} status={runPhase === "failed" ? "exception" : running ? "active" : "normal"} /> : null}
                      <RuntimeFailureSamples
                        samples={controlLiveObservation?.failure_samples}
                        totalFailures={Number(controlLiveObservation?.stageRows.find((row) => row.key === controlLiveObservation.currentStageId)?.fail || 0)}
                        totalLabel="当前阶段失败"
                      />
                      {controlLiveObservation?.stageRows?.length ? <Table
                        {...dataTable()}
                        rowKey="key"
                        dataSource={controlLiveObservation.stageRows}
                        columns={[
                          nameCol({ title: "阶段", dataIndex: "name" }),
                          numCol({ title: "并发", dataIndex: "concurrency", width: 90 }),
                          numCol({ title: "样本", dataIndex: "total_steps", width: 90 }),
                          numCol({ title: "成功", dataIndex: "success", width: 90 }),
                          numCol({ title: "失败", dataIndex: "fail", width: 90 }),
                          numCol({ title: "TPS", dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) })
                        ]}
                      /> : null}
                      <Table
                        {...dataTable({ scrollX: 900 })}
                        rowKey="jobId"
                        dataSource={controlLiveObservation?.jobRows || []}
                        locale={{ emptyText: "当前阶段尚未启动执行端任务。" }}
                        columns={[
                          nameCol({ title: "任务", dataIndex: "agent", width: 180 }),
                          nameCol({ title: "任务ID", dataIndex: "jobId", width: 260 }),
                          tagCol({ title: "状态", dataIndex: "status", width: 100, render: (value: string) => runtimeStatusTag(value) }),
                          numCol({ title: "并发", dataIndex: "concurrency", width: 90 })
                        ]}
                      />
                    </Stack>
                  </Section>
                ) : null}
                <Section
                      collapsible
                      storageKey="control-actions"
                      title="压测操作">
                  <ActionBar
                    primary={
                      <Space size={8}>
                        <Button type="primary" onClick={() => confirmStartWithReadiness("控制层压测", startRunMature)} loading={runPhase === "starting"} disabled={running}>开始压测</Button>
                        <Button danger onClick={stopRunMature} loading={runPhase === "stopping"} disabled={!running || runPhase === "stopping"}>停止压测</Button>
                      </Space>
                    }
                    secondary={<Button onClick={exportProject}>导出完整项目</Button>}
                  />
                </Section>
                <Collapse items={[{ key: "control-log", label: `执行日志（${execLog.length} 条）`, children: <Input.TextArea rows={10} value={execLog.join("\n")} readOnly /> }]} />
                  </Section>
                )}
              </Stack>
            </Card>
          )}
{view === "agents" && (
            <Card bordered={false} title="Agent 管理">
              <Stack gap="md">
                {agents.some((agent) => agent.status === "connecting") ? (
                  <Alert
                    type="info"
                    showIcon
                    message={`系统正在等待 ${agents.filter((agent) => agent.status === "connecting").length} 个反向 Agent 建立连接（心跳周期 1~3 秒内自动连入），请稍候...`}
                  />
                ) : null}
                <MetricGrid className="history-summary-grid">
                  <MetricTile
                    label="在线节点"
                    value={
                      agents.some((agent) => agent.status === "connecting")
                        ? `${agents.filter((agent) => agent.status === "online").length}/${agents.length} (${agents.filter((agent) => agent.status === "connecting").length} 回连中)`
                        : `${agents.filter((agent) => agent.status === "online").length}/${agents.length}`
                    }
                    tone={
                      agents.some((agent) => agent.status === "connecting")
                        ? "warning"
                        : agents.length && agents.every((agent) => agent.status === "online")
                          ? "success"
                          : agents.some((agent) => agent.status === "online")
                            ? "warning"
                            : "error"
                    }
                  />
                  <MetricTile
                    label="版本达标"
                    value={`${agents.filter((agent) => agentUpdateState(agent).status === "latest").length}/${agents.length}`}
                    footnote="低于当前版本的节点需要更新"
                  />
                  <MetricTile label="多 WG 能力" value={`${agents.filter((agent) => agent.namespace_mode).length}/${agents.length}`} />
                  <MetricTile label="iperf3 可用" value={`${agents.filter((agent) => agent.iperf3_available).length}/${agents.length}`} />
                </MetricGrid>
                <Section
                  title="手动接入 Agent"
                  description="填写远端 Agent 的访问地址后保存并探测；Token 需与安全安装命令保持一致。"
                  extra={<Button size="small" type="primary" onClick={saveManualAgent}>保存并探测</Button>}
                >
                  <FieldGrid columns={3}>
                    <Field label="Agent 地址" required>
                      <Input placeholder="http://192.168.91.201:60442" value={agentBaseUrl} onChange={(e) => setAgentBaseUrl(e.target.value)} />
                    </Field>
                    <Field label="名称" hint="可选，便于在列表中识别节点">
                      <Input placeholder="可选" value={agentName} onChange={(e) => setAgentName(e.target.value)} />
                    </Field>
                    <Field label="Token" hint="可选；与安全安装命令保持一致">
                      <Input.Password value={agentToken} onChange={(e) => setAgentToken(e.target.value)} />
                    </Field>
                  </FieldGrid>
                </Section>
                <Toolbar extra={<Text type="secondary">共 {agents.length} 个节点</Text>}>
                  <Button loading={agentsRefreshing} onClick={() => fetchAgents()}>刷新 Agent</Button>
                  <Button loading={runtimeCheckLoading} onClick={runRuntimeCheck}>环境自检</Button>
                  <Button onClick={showInstallCommand}>Agent 手册</Button>
                  <Button onClick={copyInstallCommand}>复制安装 / 更新命令</Button>
                </Toolbar>
                {!model.tunnel.reverse ? renderSSHManagedAgentPanel() : null}
              <Table
                {...dataTable<Agent>({ scrollX: 888 })}
                pagination={{ pageSize: 8, showSizeChanger: false }}
                className="ui-table agent-table"
                rowKey="id"
                locale={{
                  emptyText: (
                    <EmptyGuide
                      icon={<DesktopOutlined />}
                      title="还没有 Agent 连入"
                      reason="Agent 通过反向心跳连到 Manager；Manager 启动后节点会在 1~3 秒内自动连入。若节点已装好但一直不出现，先确认它指向的 Manager 地址和 Token 与本页一致。"
                      actions={
                        <>
                          <Button onClick={() => fetchAgents()} loading={agentsRefreshing}>刷新 Agent</Button>
                          <Button onClick={showInstallCommand}>查看 Agent 手册</Button>
                          <Button type="primary" onClick={copyInstallCommand}>复制安装 / 更新命令</Button>
                        </>
                      }
                      preview={[
                        { label: "节点状态", hint: "在线 / 回连中 / 离线与最近心跳" },
                        { label: "版本与安装包", hint: "是否与当前 Manager 一致" },
                        { label: "资源与网络", hint: "CPU、内存、网卡与 iperf3 可用性" }
                      ]}
                    />
                  )
                }}
                dataSource={agents}
                rowClassName={(agent: Agent) => agent.status === "online" ? "agent-row-online" : agent.status === "connecting" ? "agent-row-connecting" : "agent-row-offline"}
                tableLayout="fixed"
                columns={[
                  {
                    title: "节点",
                    width: 196,
                    fixed: "left",
                    render: (_, agent: Agent) => (
                      <Space direction="vertical" size={2} style={{ width: "100%" }}>
                        <Space size={6} wrap>
                          <Tooltip title={agentDisplayName(agent)}><Text strong ellipsis style={{ maxWidth: 120 }}>{agentDisplayName(agent)}</Text></Tooltip>
                          {agent.status === "connecting" ? (
                            <Tooltip title={`Manager 启动后正在等待该 Agent 发起反向心跳（预计数秒内自动连入）。${agent.last_seen ? `上次在线：${new Date(agent.last_seen).toLocaleString()}` : ""}`}>
                              {agentStatusTag(agent.status, agentsRefreshing)}
                            </Tooltip>
                          ) : (
                            agentStatusTag(agent.status, agentsRefreshing)
                          )}
                          {agent.transport === "ssh_tunnel" ? <Tag color="geekblue">SSH托管</Tag> : null}
                          {agent.local ? <Tag color="green">本机</Tag> : agent.auth_configured ? <Tag color="blue">Token</Tag> : <Tag>无Token</Tag>}
                        </Space>
                        <Text type="secondary" ellipsis>{agent.base_url || "-"}</Text>
                        <Text type="secondary" ellipsis>ID: {agent.id || "-"}</Text>
                      </Space>
                    )
                  },
                  {
                    title: "版本",
                    dataIndex: "version",
                    width: 104,
                    render: (_: unknown, agent: Agent) => {
                      const state = agentUpdateState(agent);
                      return (
                        <Space direction="vertical" size={1}>
                          <Tooltip title={state.status === "latest" ? (agent.version || state.label) : `${agent.version || "版本未知"} (${state.label})`}>
                            <Tag color={state.color}>{state.status === "latest" ? (agent.version || state.label) : `${agent.version || "版本未知"} (${state.label})`}</Tag>
                          </Tooltip>
                          <Tooltip title={agent.bundle_revision || "远端尚未上报构建清单"}><Text type="secondary" ellipsis>{agentBuildRevisionLabel(agent)}</Text></Tooltip>
                          {agent.bundle_mismatch ? <Tooltip title={agent.bundle_mismatch_reason || "安装包修订不一致"}><Tag color="warning">安装包不一致</Tag></Tooltip> : null}
                        </Space>
                      );
                    }
                  },
                  {
                    title: "资源",
                    width: 164,
                    render: (_, agent: Agent) => {
                      const rows = agentResourceRows(agent);
                      return (
                        <Space direction="vertical" size={2}>
                          <Tooltip title={`${rows.os}${agentKernelText(agent) ? ` · 内核 ${agentKernelText(agent)}` : ""}`}><Text strong ellipsis>系统：{rows.os}</Text></Tooltip>
                          <Tooltip title={rows.cpu}><Text ellipsis>CPU：{rows.cpu}</Text></Tooltip>
                          <Tooltip title={rows.memory}><Text type="secondary" ellipsis>内存：{rows.memory}</Text></Tooltip>
                          <Tooltip title={rows.disk}><Text type="secondary" ellipsis>磁盘：{rows.disk}</Text></Tooltip>
                        </Space>
                      );
                    }
                  },
                  {
                    title: "能力",
                    width: 176,
                    render: (_, agent: Agent) => (
                      <Space direction="vertical" size={4} style={{ width: "100%" }}>
                        <Space size={4} wrap>
                          {(agent.capabilities || []).map((capability) => <Tag key={capability} color="green">{capability}</Tag>)}
                          {capabilityTag(agent.namespace_business_pool, "客户端池", "客户端池缺失")}
                          {capabilityTag(agent.wg_loader, "wg-loader", "wg-loader缺失", true)}
                          <Tooltip title={wireGuardCapabilityTooltip(agent)}>{capabilityTag(agent.namespace_mode, wireGuardCapabilityLabel(agent), "多WG未就绪", true)}</Tooltip>
                          {capabilityTag(agent.iperf3_available, "iperf3", "iperf3不可用")}
                        </Space>
                      </Space>
                    )
                  },
                  {
                    title: "状态",
                    width: 136,
                    render: (_, agent: Agent) => {
                      const task = agentTaskSummary(agent);
                      return (
                        <Space direction="vertical" size={2}>
                          <Tooltip title={`已下发任务总数 ${task.total}，其中执行中 ${task.running}，已执行完成 ${task.finished}`}>
                            <Text>任务 {task.running} / {task.finished}</Text>
                          </Tooltip>
                          <Tooltip title={agent.last_seen ? new Date(agent.last_seen).toLocaleString() : "尚未上报心跳"}>
                            <Text type="secondary" ellipsis style={{ fontSize: 12 }}>最近 {agent.last_seen ? new Date(agent.last_seen).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "-"}</Text>
                          </Tooltip>
                          {agent.last_error ? <Tooltip title={agent.last_error}><Tag color="red" style={{ marginInlineEnd: 0 }}>连接异常</Tag></Tooltip> : null}
                        </Space>
                      );
                    }
                  },
                  actionCol({
                    title: "操作",
                    width: 112,
                    render: (_: unknown, agent: Agent) => agent.local ? (
                      <Space size={4}>
                        <Tooltip title="本机节点随 Manager 安装，无需部署、更新或卸载">
                          <Button size="small" onClick={() => diagnoseAgent(agent)}>诊断</Button>
                        </Tooltip>
                      </Space>
                    ) : (
                      <Space size={4}>
                        {agent.status === "connecting" ? (
                          <Tooltip title="Agent 正在等待反向心跳建立连接（预计数秒内自动连入），无需操作">
                            <Button size="small" disabled loading>等待回连</Button>
                          </Tooltip>
                        ) : (
                          <Tooltip title={agent.status !== "online" && agentUpdateState(agent).status !== "latest" ? "Agent 当前离线；点击后会先重新探测，无法连接时将直接给出恢复建议" : undefined}>
                            <Button
                              size="small"
                              type={agentUpdateState(agent).status === "latest" ? "default" : "primary"}
                              disabled={agentUpdateState(agent).status === "latest"}
                              onClick={() => updateRemoteAgent(agent)}
                            >
                              {agentUpdateState(agent).status === "latest" ? "已最新" : "更新"}
                            </Button>
                          </Tooltip>
                        )}
                        <Dropdown
                          menu={{
                            items: [
                              { key: "diagnose", label: "诊断连通性", onClick: () => diagnoseAgent(agent) },
                              { key: "wireguard", label: "检测 / 加载 WireGuard 模块", disabled: agent.status !== "online", onClick: () => checkWireGuard(agent) },
                              { key: "runtime", label: "查看运行信息", onClick: () => showAgentRuntimeInfo(agent) },
                              { key: "token", label: "修改 Token", onClick: () => editAgentToken(agent) },
                              ...(agent.transport === "ssh_tunnel"
                                ? [{ key: "disconnect", label: "断开 SSH 隧道", onClick: () => disconnectSSHAgent(agent) }]
                                : []),
                              { type: "divider" as const },
                              { key: "uninstall", label: "卸载 Agent（清理压测现场）", danger: true, onClick: () => uninstallAgentFromHost(agent) },
                              { key: "delete", label: "删除该节点", danger: true, onClick: () => deleteAgent(agent) }
                            ]
                          }}
                        >
                          <Button size="small">更多</Button>
                        </Dropdown>
                      </Space>
                    )
                  }),
                ]}
              />
              </Stack>
            </Card>
          )}
    </>
  );
}
