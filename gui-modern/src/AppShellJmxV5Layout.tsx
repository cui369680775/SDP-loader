import { startTransition, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { AppShellJmxV5ContentA } from "./AppShellJmxV5ContentA";
import { AppShellJmxV5ContentB } from "./AppShellJmxV5ContentB";
import { AppShellJmxV5ContentC } from "./AppShellJmxV5ContentC";
import { AppShellJmxV5Overlays } from "./AppShellJmxV5Overlays";
import { AcceptanceTaskView } from "./AcceptanceTaskView";
import { AIAssessmentView } from "./AIAssessmentView";
import { AIDiagnosticsView } from "./AIDiagnosticsView";
import { LicenseView } from "./LicenseView";
import { LicenseGate } from "./LicenseGate";
import { AppUsageGuideView } from "./AppUsageGuideView";
import { FieldTimeOutlined, LinkOutlined, LockOutlined, LogoutOutlined, QuestionCircleOutlined, ReadOutlined, RobotOutlined, SafetyCertificateOutlined, SyncOutlined, TeamOutlined } from "@ant-design/icons";
import { formatDispatchBytes, useDispatchProgress } from "./dispatchProgress";
import { collectPendingStopTargets, summarizePendingTargets } from "./pendingTasks";
import { BuildFreshnessBanner } from "./BuildFreshnessBanner";
import { WebPasswordDialog } from "./WebPasswordDialog";
import { isWebLoginRequired, logoutWeb } from "./webAuth";

export function AppShellJmxV5Layout() {
  const dispatchProgress = useDispatchProgress();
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
    acceptanceSubMetric,
    setAcceptanceSubMetric,
  } = useAppShellJmxV5Context();

  const [webPasswordOpen, setWebPasswordOpen] = useState(false);

  // 侧栏分组只默认展开「当前所在页」的那一组（配置资产嵌在测试准备下，需要同时展开父子两级）：
  // 全部分组展开会把下方的「历史对比 / 专项报告 / AI智辅」挤出视口，全部收起又让人找不到自己在哪里。
  // 切页时自动保证当前组的祖先链展开；用户仍可手动收起或展开其它组。
  const navGroupKeyByNavKey: Partial<Record<NavKey, string>> = {
    environment: "prepare",
    loadEnv: "prepare",
    monitoring: "prepare",
    seed: "prepare",
    assetControlInterfaces: "assets",
    assetControlScenarios: "assets",
    assetBusinessInterfaces: "assets",
    assetBusinessScenarios: "assets",
    runControl: "performance",
    runWireguard: "performance",
    runBusiness: "performance",
    runTunnel: "performance",
    runComposite: "performance",
    resultControl: "outputs",
    resultWireguard: "outputs",
    resultBusiness: "outputs",
    resultTunnel: "outputs",
    resultScenario: "outputs",
    acceptanceTunnel: "acceptance",
    acceptanceOnlineUsers: "acceptance",
    acceptanceConcurrentConnections: "acceptance",
    acceptanceNewConnections: "acceptance",
    aiAssessment: "aiAssist",
    aiDiagnostics: "aiAssist"
  };
  const activeNavGroup = navGroupKeyByNavKey[selectedNavKey];
  const activeNavOpenKeys = activeNavGroup === "assets" ? ["prepare", "assets"] : activeNavGroup ? [activeNavGroup] : [];
  const [openNavGroups, setOpenNavGroups] = useState<string[]>(() => activeNavOpenKeys);
  useEffect(() => {
    if (!activeNavGroup) return;
    const neededKeys = activeNavGroup === "assets" ? ["prepare", "assets"] : [activeNavGroup];
    setOpenNavGroups((previous) => {
      const missingKeys = neededKeys.filter((key) => !previous.includes(key));
      return missingKeys.length ? [...previous, ...missingKeys] : previous;
    });
  }, [activeNavGroup]);

  const onlineAgentCount = (pressureTestAgents || []).filter((agent) => agent.status === "online").length;
  const isAnyTestRunning = Boolean(tunnelRunning || running || wireGuardClientsRunning || businessRunning || compositeRunning);

  // 停止当前会话在途任务，并补扫历史里所有非终态任务。
  // 历史扫描覆盖全局停止原先够不着的两类：真实业务场景(composite，续接时
  // 只弹提示不接轮询)和同会话其它并发任务——它们不在内存 running 标记里，
  // 但 Agent 侧仍在跑，漏停就变成下次打开时的“未结束任务”。
  const stopEverything = async () => {
    if (tunnelRunning) void stopTunnelTest();
    if (wireGuardClientsRunning) void stopWireGuardClients();
    // 观测任务此前不在全局停止清单里：停止全部后 observe 定时器仍会继续轮询。
    if (wireGuardObserveRunning) void stopWireGuardObserve();
    if (businessRunning) void stopBusinessTest();
    if (running) void stopRunMature();
    if (compositeRunning) void stopCompositeScenario();
    const targets = collectPendingStopTargets(listRunHistory());
    if (!targets.length) return;
    await Promise.allSettled(targets.map((t) => proxyAgent(t.baseUrl, t.path, "POST")));
  };

  const stopAllActiveTasks = () => {
    void stopEverything();
  };

  // 关闭拦截：Agent 侧的任务不会因 GUI 退出而结束，漏停就会留成孤儿。
  // 关闭窗口前拦一道，让使用者决定“停干净再关 / 直接关 / 取消”。
  const [closeGuardOpen, setCloseGuardOpen] = useState(false);
  const [closeGuardTargets, setCloseGuardTargets] = useState<ReturnType<typeof collectPendingStopTargets>>([]);
  const [closeGuardStopping, setCloseGuardStopping] = useState(false);
  const closeGuardBypassRef = useRef(false);
  // onCloseRequested 注册时只会捕获初值，用 ref 读最新的运行态。
  const runningFlagsRef = useRef(false);
  runningFlagsRef.current = Boolean(tunnelRunning || running || wireGuardClientsRunning || businessRunning || compositeRunning || wireGuardObserveRunning);
  const closeGuardSummary = useMemo(() => summarizePendingTargets(closeGuardTargets), [closeGuardTargets]);

  const closeWindowNow = async () => {
    closeGuardBypassRef.current = true;
    if (!(window as any).__TAURI_INTERNALS__) return;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  };

  const handleCloseGuardStopAndExit = async () => {
    setCloseGuardStopping(true);
    try {
      await stopEverything();
    } finally {
      setCloseGuardStopping(false);
      setCloseGuardOpen(false);
      await closeWindowNow();
    }
  };

  const handleCloseGuardForceExit = async () => {
    setCloseGuardOpen(false);
    await closeWindowNow();
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      if (!(window as any).__TAURI_INTERNALS__) return;
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      if (disposed) return;
      unlisten = await getCurrentWindow().onCloseRequested(async (event) => {
        if (closeGuardBypassRef.current) return;
        const targets = collectPendingStopTargets(listRunHistory());
        if (!runningFlagsRef.current && targets.length === 0) return;
        event.preventDefault();
        setCloseGuardTargets(targets);
        setCloseGuardOpen(true);
      });
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return (
    <div className="page">
      <Modal
        open={closeGuardOpen}
        title="仍有未结束的任务"
        closable={!closeGuardStopping}
        maskClosable={false}
        keyboard={!closeGuardStopping}
        onCancel={() => setCloseGuardOpen(false)}
        footer={[
          <Button key="cancel" disabled={closeGuardStopping} onClick={() => setCloseGuardOpen(false)}>
            取消
          </Button>,
          <Button key="force" danger disabled={closeGuardStopping} onClick={handleCloseGuardForceExit}>
            直接退出（任务继续跑）
          </Button>,
          <Button key="stop" type="primary" danger loading={closeGuardStopping} onClick={handleCloseGuardStopAndExit}>
            停止全部任务并退出
          </Button>
        ]}
      >
        <Typography.Paragraph style={{ marginBottom: 8 }}>
          Agent 侧的任务不会随 GUI 退出而结束。如果直接关闭，这些任务会继续占用被测资源，下次打开时又会变成“上次未结束的任务”。
        </Typography.Paragraph>
        {closeGuardSummary.length ? (
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {closeGuardSummary.map((item) => (
              <li key={item.recordId}>
                {item.recordName}
                {item.count > 1 ? `（${item.count} 个执行端任务）` : ""}
              </li>
            ))}
          </ul>
        ) : null}
      </Modal>
      <header className="app-command-header">
        <div className="brand-lockup">
          <div className="brand-mark-wrap"><img className="app-brand-logo" src={sdpPerfLogo} alt="SDP性能测试平台" /></div>
          <div className="brand-copy">
            <div className="brand-title-row">
              <span className="brand-title">SDP性能测试平台</span>
              <span className="brand-version">{APP_VERSION_LABEL}</span>
            </div>
            <span className="brand-caption">全链路性能验证工作台</span>
          </div>
        </div>
        <div className="workbench-header-center">
          <div className="workbench-breadcrumb">
            <RocketOutlined style={{ color: "#1677ff", fontSize: 13 }} />
            <span className="workbench-crumb-label">当前功能</span>
            <span style={{ color: "#cbd5e1" }}>/</span>
            <span className="workbench-crumb-title">{workflowTitle}</span>
          </div>
        </div>
        <div className="workbench-header-right">
          <Space size={8}>
            <Tooltip title="点击进入终端管理，查看 Agent 详细健康状态与能力配置">
              <div
                className="status-pill"
                style={{ cursor: "pointer" }}
                onClick={() => {
                  setAssetMode("none");
                  setView("agents");
                }}
              >
                <span className={onlineAgentCount > 0 ? "pulse-dot-green" : "pulse-dot-blue"} />
                <span>Agent: <strong>{onlineAgentCount}</strong> 在线</span>
              </div>
            </Tooltip>
            {isAnyTestRunning ? (
              <div className="status-pill" style={{ borderColor: "#91caff", background: "#f0f5ff" }}>
                <SyncOutlined spin style={{ color: "#1677ff", fontSize: 12 }} />
                <span style={{ color: "#0958d9", fontWeight: 600 }}>任务执行中</span>
              </div>
            ) : (
              <div className="status-pill">
                <span style={{ color: "#8c8c8c" }}>系统空闲</span>
              </div>
            )}
            {dispatchProgress.active && (
              <Tooltip title={`正在向 ${dispatchProgress.targetLabel} 下发${dispatchProgress.label}，包大小 ${formatDispatchBytes(dispatchProgress.bytes)}。跨公网链路会先 gzip 压缩再走反向隧道，包越大下发越慢，请耐心等待，不要重复点击。`}>
                <div className="status-pill" style={{ borderColor: "#d48806", background: "#fffbe6" }}>
                  <SyncOutlined spin style={{ color: "#d48806", fontSize: 12 }} />
                  <span style={{ color: "#ad6800", fontWeight: 600 }}>
                    下发中 {dispatchProgress.label} · {formatDispatchBytes(dispatchProgress.bytes)} · 已用 {Math.round(dispatchProgress.elapsedMs / 1000)}s
                    {dispatchProgress.concurrent > 1 ? ` · 并发 ${dispatchProgress.concurrent}` : ""}
                  </span>
                </div>
              </Tooltip>
            )}
            {isAnyTestRunning && (
              <Popconfirm
                title="确定要全局停止所有任务吗？"
                description="此操作将立即终止当前所有正在运行的压测任务与链路连接。"
                okText="确认停止"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={stopAllActiveTasks}
              >
                <Button size="middle" danger type="primary" icon={<StopOutlined />}>
                  全局停止
                </Button>
              </Popconfirm>
            )}
            <Dropdown
              placement="bottomRight"
              trigger={["hover", "click"]}
              menu={{
                items: [
                  { key: "guide", label: "新手使用向导", icon: <ReadOutlined /> },
                  { key: "about", label: "关于本平台", icon: <QuestionCircleOutlined /> },
                  ...(isWebLoginRequired()
                    ? [
                        { key: "change-secret", label: "修改密码", icon: <LockOutlined /> },
                        { key: "logout", label: "退出登录", icon: <LogoutOutlined /> }
                      ]
                    : []),
                  { type: "divider" },
                  { key: "license", label: "License授权", icon: <SafetyCertificateOutlined /> }
                ],
                onClick: ({ key }) => {
                  if (key === "guide") {
                    setView("guide");
                  }
                  if (key === "about") {
                    Modal.info({
                      title: "关于SDP性能测试平台",
                      content:
                        "SDP性能测试平台：主要用于 SDP（软件定义边界）产品的性能测试，覆盖最大隧道吞吐、最大在线用户、最大并发连接、新建连接速率四项容量验收，以及控制层、客户端、业务访问、网络链路专项诊断。作者：cuinan",
                      okText: "知道了"
                    });
                  }
                  if (key === "license") {
                    setView("license");
                  }
                  if (key === "change-secret") {
                    setWebPasswordOpen(true);
                  }
                  if (key === "logout") {
                    void logoutWeb().finally(() => window.location.reload());
                  }
                }
              }}
            >
              <Button
                size="middle"
                type="text"
                icon={<QuestionCircleOutlined style={{ fontSize: 18, color: "#8c8c8c" }} />}
                aria-label="帮助、使用向导与License授权"
              />
            </Dropdown>
          </Space>
        </div>
      </header>
      <WebPasswordDialog open={webPasswordOpen} onClose={() => setWebPasswordOpen(false)} />
      <BuildFreshnessBanner buildInfo={buildInfo} />
      <Layout className="tree-layout">
        <Sider width={232} breakpoint="md" collapsedWidth={0} className="tree-sider">
          <Menu
            mode="inline"
            inlineIndent={14}
            // 受控展开：默认只展开当前所在分组（见上方 openNavGroups），用户可手动开关。
            openKeys={openNavGroups}
            onOpenChange={(keys) => setOpenNavGroups(keys as string[])}
            selectedKeys={[selectedNavKey]}
            items={[
              {
                key: "prepare",
                label: "测试准备",
                icon: <RocketOutlined />,
                children: [
                  { key: "environment", label: "测试环境", icon: <CloudServerOutlined /> },
                  { key: "loadEnv", label: "终端管理", icon: <DesktopOutlined /> },
                  { key: "monitoring", label: "资源监控", icon: <MonitorOutlined /> },
                  { key: "seed", label: "铺底数据", icon: <DatabaseOutlined /> },
                  {
                    key: "assets",
                    label: "配置资产",
                    icon: <ApiOutlined />,
                    children: [
                      { key: "assetControlInterfaces", label: "控制层接口库", icon: <ApiOutlined /> },
                      { key: "assetControlScenarios", label: "控制层场景库", icon: <ApartmentOutlined /> },
                      { key: "assetBusinessInterfaces", label: "业务接口库", icon: <ApiOutlined /> },
                      { key: "assetBusinessScenarios", label: "业务场景库", icon: <ApartmentOutlined /> }
                    ]
                  }
                ]
              },
              {
                key: "performance",
                label: "专项诊断",
                icon: <ThunderboltOutlined />,
                children: [
                  { key: "runControl", label: "控制器专项", icon: <ThunderboltOutlined /> },
                  { key: "runWireguard", label: "客户端专项", icon: <DesktopOutlined /> },
                  { key: "runBusiness", label: "业务访问专项", icon: <ApiOutlined /> },
                  { key: "runTunnel", label: "网络链路专项", icon: <CloudServerOutlined /> },
                  { key: "runComposite", label: "真实业务场景", icon: <FundProjectionScreenOutlined /> }
                ]
              },
              {
                key: "outputs",
                label: "测试结果",
                icon: <BarChartOutlined />,
                children: [
                  { key: "resultControl", label: "控制层结果", icon: <BarChartOutlined /> },
                  { key: "resultWireguard", label: "客户端业务结果", icon: <BarChartOutlined /> },
                  { key: "resultBusiness", label: "业务层结果", icon: <ApiOutlined /> },
                  { key: "resultTunnel", label: "隧道链路结果", icon: <CloudServerOutlined /> },
                  { key: "resultScenario", label: "真实业务场景结果", icon: <BarChartOutlined /> }
                ]
              },
              {
                key: "acceptance",
                label: "目标验收",
                icon: <SafetyCertificateOutlined />,
                children: [
                  { key: "acceptanceTunnel", label: "最大隧道吞吐量", icon: <ThunderboltOutlined /> },
                  { key: "acceptanceOnlineUsers", label: "最大在线用户数", icon: <TeamOutlined /> },
                  { key: "acceptanceConcurrentConnections", label: "最大并发连接", icon: <LinkOutlined /> },
                  { key: "acceptanceNewConnections", label: "新建连接数/秒", icon: <FieldTimeOutlined /> }
                ]
              },
              {
                key: "aiAssist",
                label: "AI智辅",
                icon: <RobotOutlined />,
                children: [
                  { key: "aiAssessment", label: "AI智能评估", icon: <BarChartOutlined /> },
                  { key: "aiDiagnostics", label: "AI智能诊断", icon: <ApiOutlined /> }
                ]
              },
              { key: "history", label: "历史对比", icon: <HistoryOutlined /> },
              { key: "report", label: "专项报告", icon: <FileTextOutlined /> }
            ]}
            onClick={(e) => {
              const key = e.key as NavKey;
              // 视图切换会首次挂载目标子树（编译并构建大量组件），同步渲染会把主线程
              // 连续占住数秒，表现为“点了菜单卡几秒才切过去”。交给 React 的
              // transition 分片执行，切换期间浏览器保持可响应。
              startTransition(() => {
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
                    // 跑测中不重置步骤：否则点菜单会把人从执行状态踢回配置页。
                    if (!running) setControlWorkStep("execution");
                    return;
                  }
                  if (key === "runBusiness") {
                    setAssetMode("none");
                    setView("run");
                    setRunDomain("business");
                    if (!businessRunning) setBusinessWorkStep("execution");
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
                    if (!compositeRunning) setCompositeWorkStep("scenario");
                    return;
                  }
                  if (key === "acceptance" || key === "acceptanceTunnel") {
                    setAssetMode("none");
                    setView("acceptance");
                    setAcceptanceSubMetric("tunnel");
                    return;
                  }
                  if (key === "acceptanceOnlineUsers") {
                    setAssetMode("none");
                    setView("acceptance");
                    setAcceptanceSubMetric("online_users");
                    return;
                  }
                  if (key === "acceptanceConcurrentConnections") {
                    setAssetMode("none");
                    setView("acceptance");
                    setAcceptanceSubMetric("concurrent_connections");
                    return;
                  }
                  if (key === "acceptanceNewConnections") {
                    setAssetMode("none");
                    setView("acceptance");
                    setAcceptanceSubMetric("new_connections");
                    return;
                  }
                  if (resultSubViewByNavKey[key]) {
                    const subView = resultSubViewByNavKey[key]!;
                    setAssetMode("none");
                    setView("result");
                    setResultSubView(subView);
                    setReportDomainSelection(reportDomainFromResultSubView(subView));
                    if (subView === "scenario") setRunDomain("composite");
                    if (subView === "control") setRunDomain("control");
                    if (subView === "business") setRunDomain("business");
                    if (subView === "wireguard") setRunDomain("wireguard");
                    if (subView === "tunnel") setRunDomain("tunnel");
                    return;
                  }
                  if (key === "aiAssist") {
                    // 分组标题只负责展开/收起；不把它当视图，否则点一下会
                    // setView("aiAssist") 落到未知视图，页面空白。
                    setView("aiAssessment");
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
          {view === "acceptance" && <AcceptanceTaskView />}
          {view === "aiAssessment" && <AIAssessmentView />}
          {view === "aiDiagnostics" && <AIDiagnosticsView />}
          {view === "license" && <LicenseView />}
          {view === "guide" && <AppUsageGuideView />}
          <AppShellJmxV5ContentA />
          <AppShellJmxV5ContentB />
          <AppShellJmxV5ContentC />
        </Content>
      </Layout>
      <AppShellJmxV5Overlays />
      <LicenseGate />
    </div>
  );
}
