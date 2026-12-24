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
import { bindCategrafNodeToAgent, monitoringNodeDisplayName } from "./AppShellJmxV5Shared";

export function AppShellJmxV5ContentA() {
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
    StepNav,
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
    environments: environmentList,
    selectedEnvironment,
    selectedEnvironmentId,
    setSelectedEnvironmentId,
    addEnvironment,
    removeEnvironment,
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
  } = useAppShellJmxV5Context();
  return (
    <>
{view === "seed" && (
            <Card bordered={false} title="铺底数据">
              <Stack gap="md">
                <Alert
                  type="info"
                  showIcon
                  message="铺底数据用于压测前创建管理端测试资产"
                  description="覆盖用户、4 层应用、7 层应用、4+7 层应用与应用账号绑定。默认参数按常见压测场景给出，通常只需要调整数量、目标地址和认证方式。"
                />
                <StepNav
                  onSelect={(key) => {
                    document.getElementById(key)?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                  steps={(() => {
                    const execReady = model.seedData.executionMode === "local" || model.seedData.agentId.trim() !== "";
                    const authReady = model.seedData.adminBaseUrl.trim() !== "" && (model.seedData.authMode === "token"
                      ? model.seedData.accessToken.trim() !== ""
                      : model.seedData.adminUsername.trim() !== "" && model.seedData.adminPassword.trim() !== "");
                    const assetsReady = model.seedData.userCount > 0 && model.seedData.appCount > 0;
                    const done = seedPhase === "done";
                    const currentIndex = done ? 4 : !execReady ? 0 : !authReady ? 1 : !assetsReady ? 2 : 3;
                    const states: Array<"done" | "current" | "pending"> = ["done", "done", "done", "done"];
                    if (currentIndex < 4) {
                      for (let i = currentIndex; i < 4; i += 1) states[i] = "pending";
                      states[currentIndex] = "current";
                    }
                    return [
                      {
                        key: "seed-step-exec",
                        label: "执行端",
                        state: states[0],
                        hint: model.seedData.executionMode === "local" ? "本地托管" : model.seedData.agentId || "未选择 Agent"
                      },
                      {
                        key: "seed-step-auth",
                        label: "账号认证",
                        state: states[1],
                        hint: model.seedData.authMode === "token" ? "Bearer Token" : "账号密码"
                      },
                      {
                        key: "seed-step-assets",
                        label: "资产铺底",
                        state: states[2],
                        hint: `用户 ${model.seedData.userCount} · 应用 ${model.seedData.appCount}`
                      },
                      {
                        key: "seed-step-grants",
                        label: "授权与执行",
                        state: states[3],
                        hint: done ? "已完成" : seedRunning ? "执行中" : seedPhase === "failed" ? "执行失败" : "等待执行"
                      }
                    ];
                  })()}
                />
                <Section
                  id="seed-step-exec"
                  title="执行端"
                  description="铺底任务只访问管理平台接口，默认本地执行即可；只有本机无法访问管理平台时，再选择能访问该地址的 Agent。"
                  extra={model.seedData.executionMode === "agent" ? <Button size="small" onClick={() => fetchAgents()}>刷新 Agent</Button> : null}
                >
                  <FieldGrid columns={3}>
                    <Field label="执行方式">
                      <Select
                        value={model.seedData.executionMode}
                        options={[
                          { label: "本地托管 Agent", value: "local" },
                          { label: "指定 Agent", value: "agent" }
                        ]}
                        onChange={(v) => patchSeedData({ executionMode: v, agentId: v === "local" ? "" : model.seedData.agentId })}
                      />
                    </Field>
                    {model.seedData.executionMode === "agent" ? (
                      <Field label="目标 Agent" span={2} required hint="仅在线 Agent 可选，离线项已置灰">
                        <Select
                          showSearch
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
                      </Field>
                    ) : null}
                  </FieldGrid>
                </Section>
                <Section
                  id="seed-step-auth"
                  title="管理端认证"
                  description="账密登录会按管理端前端 JS 加密；开启图形验证码时填 randomStr / code，开启二次验证建议改用 Bearer Token。"
                  extra={
                    <>
                      <Button size="small" onClick={() => patchSeedData({ adminBaseUrl: DEFAULT_SEED_ADMIN_BASE_URL })}>填入默认地址</Button>
                      <Button size="small" onClick={applyEnvironmentToSeedData}>取测试环境地址</Button>
                    </>
                  }
                >
                  <FieldGrid columns={3}>
                    <Field label="管理平台地址" span={2} required>
                      <Input value={model.seedData.adminBaseUrl} onChange={(e) => patchSeedData({ adminBaseUrl: e.target.value })} />
                    </Field>
                    <Field label="认证方式">
                      <Select
                        value={model.seedData.authMode}
                        options={[
                          { label: "账号密码", value: "password" },
                          { label: "Bearer Token", value: "token" }
                        ]}
                        onChange={(v) => patchSeedData({ authMode: v })}
                      />
                    </Field>
                    {model.seedData.authMode === "password" ? (
                      <>
                        <Field label="管理员账号" required>
                          <Input value={model.seedData.adminUsername} onChange={(e) => patchSeedData({ adminUsername: e.target.value })} />
                        </Field>
                        <Field label="管理员密码" required>
                          <Input.Password value={model.seedData.adminPassword} onChange={(e) => patchSeedData({ adminPassword: e.target.value })} />
                        </Field>
                        <Field label="OAuth Basic">
                          <Input value={model.seedData.oauthBasic} onChange={(e) => patchSeedData({ oauthBasic: e.target.value })} />
                        </Field>
                        <Field label="randomStr" hint="图形验证码 randomStr，可留空">
                          <Input value={model.seedData.loginRandomStr} onChange={(e) => patchSeedData({ loginRandomStr: e.target.value })} />
                        </Field>
                        <Field label="图形验证码" hint="验证码 code，可留空">
                          <Input value={model.seedData.loginCode} onChange={(e) => patchSeedData({ loginCode: e.target.value })} />
                        </Field>
                        <Field label="验证码令牌" hint="captchaToken，可留空">
                          <Input value={model.seedData.captchaToken} onChange={(e) => patchSeedData({ captchaToken: e.target.value })} />
                        </Field>
                      </>
                    ) : (
                      <Field label="Authorization" span={3} hint="粘贴请求标头 Authorization 的完整值，例如 Bearer xxxxxx">
                        <Input.TextArea
                          rows={3}
                          value={model.seedData.accessToken}
                          onChange={(e) => patchSeedData({ accessToken: e.target.value })}
                        />
                      </Field>
                    )}
                  </FieldGrid>
                </Section>
                <Section
                  id="seed-step-assets"
                  collapsible
                  storageKey="seed-users" title="用户铺底" description="用户组与用户按前缀批量创建，压测 CSV 由本次创建的用户生成。">
                  <Stack gap="sm">
                    <Toolbar dense>
                      <Checkbox checked={model.seedData.cleanupBeforeCreate} onChange={(e) => patchSeedData({ cleanupBeforeCreate: e.target.checked })}>执行前清理同前缀资产</Checkbox>
                      <Checkbox checked={model.seedData.cleanupDevices} onChange={(e) => patchSeedData({ cleanupDevices: e.target.checked })}>清理用户绑定设备</Checkbox>
                      <Checkbox checked={model.seedData.createUserGroup} onChange={(e) => patchSeedData({ createUserGroup: e.target.checked })}>创建用户组</Checkbox>
                      <Tag color={extractCsvDeviceFingerprints(csvContent).length ? "green" : "orange"}>
                        CSV 设备指纹 {extractCsvDeviceFingerprints(csvContent).length} 个
                      </Tag>
                    </Toolbar>
                    <div className="ui-field-hint">
                      清理会按用户组前缀、应用名前缀、用户名前缀查找并删除历史铺底数据；设备清理优先按 CSV 中 devFp/devId 精确匹配，CSV 无设备指纹时才按用户名前缀兜底。
                    </div>
                    <FieldGrid columns={3}>
                      <Field label="用户组前缀">
                        <Input value={model.seedData.userGroupNamePrefix} onChange={(e) => patchSeedData({ userGroupNamePrefix: e.target.value })} />
                      </Field>
                      <Field label="已有用户组 ID" hint="填写后复用该用户组，不再新建">
                        <Input value={model.seedData.userGroupId} onChange={(e) => patchSeedData({ userGroupId: e.target.value })} />
                      </Field>
                      <Field label="部门 ID">
                        <Input value={model.seedData.deptId} onChange={(e) => patchSeedData({ deptId: e.target.value })} />
                      </Field>
                      <Field label="用户数">
                        <InputNumber min={1} value={model.seedData.userCount} onChange={(v) => patchSeedData({ userCount: Number(v) || 1 })} />
                      </Field>
                      <Field label="用户名前缀">
                        <Input value={model.seedData.usernamePrefix} onChange={(e) => patchSeedData({ usernamePrefix: e.target.value })} />
                      </Field>
                      <Field label="用户初始密码">
                        <Input.Password value={model.seedData.userPassword} onChange={(e) => patchSeedData({ userPassword: e.target.value })} />
                      </Field>
                    </FieldGrid>
                  </Stack>
                </Section>
                <Section
                  collapsible
                  storageKey="seed-apps" title="应用铺底" description="7 层与 4+7 层应用的目标域名需要管理平台可解析；测试环境没有 DNS 时先填目标 IP。">
                  <FieldGrid columns={3}>
                    <Field label="应用类型" hint="可多选，按类型分别创建">
                      <Select
                        mode="multiple"
                        value={model.seedData.appTypes}
                        options={[
                          { label: "4 层应用", value: "l4" },
                          { label: "7 层应用", value: "l7" },
                          { label: "4+7 层应用", value: "l4_l7" }
                        ]}
                        onChange={(v) => patchSeedData({ appTypes: v as Array<"l4" | "l7" | "l4_l7"> })}
                      />
                    </Field>
                    <Field label="每类应用数">
                      <InputNumber min={1} value={model.seedData.appCount} onChange={(v) => patchSeedData({ appCount: Number(v) || 1 })} />
                    </Field>
                    <Field label="应用名前缀">
                      <Input value={model.seedData.appNamePrefix} onChange={(e) => patchSeedData({ appNamePrefix: e.target.value })} />
                    </Field>
                    <Field label="应用目标起始 IP">
                      <Input value={model.seedData.targetIp} onChange={(e) => patchSeedData({ targetIp: e.target.value })} />
                    </Field>
                    <Field label="7 层目标域名">
                      <Input value={model.seedData.targetDomain} onChange={(e) => patchSeedData({ targetDomain: e.target.value })} />
                    </Field>
                    <Field label="端口范围" hint="起始端口 - 结束端口，按应用数量顺序分配">
                      <Space.Compact style={{ width: "100%" }}>
                        <InputNumber min={1} style={{ flex: 1 }} value={model.seedData.targetPortStart} onChange={(v) => patchSeedData({ targetPortStart: Number(v) || 1 })} />
                        <InputNumber min={1} style={{ flex: 1 }} value={model.seedData.targetPortEnd} onChange={(v) => patchSeedData({ targetPortEnd: Number(v) || 1 })} />
                      </Space.Compact>
                    </Field>
                    <Field label="接入区域 ID">
                      <Input value={model.seedData.appCenterId} onChange={(e) => patchSeedData({ appCenterId: e.target.value })} />
                    </Field>
                    <Field label="应用标签 ID">
                      <Input value={model.seedData.appLabelId} onChange={(e) => patchSeedData({ appLabelId: e.target.value })} />
                    </Field>
                    <Field label="网关虚拟 IP">
                      <Input value={model.seedData.gatewayVip} onChange={(e) => patchSeedData({ gatewayVip: e.target.value })} />
                    </Field>
                  </FieldGrid>
                </Section>
                <Section
                  title="工具应用铺底"
                  description="为目标验收预建两个专用应用：iperf 吞吐压测走 10021，Mock 新建连接走 10022，端口分开后两类指标可连续执行互不占用。"
                >
                  <FieldGrid columns={3}>
                    <Field label="创建工具应用" hint="默认开启；创建后自动完成账号绑定与性能组授权">
                      <Switch checked={model.seedData.createToolApps} onChange={(v) => patchSeedData({ createToolApps: v })} />
                    </Field>
                    <Field label="iperf 应用端口" hint="协议 http/udp/tcp，与吞吐测试端口一致">
                      <InputNumber min={1} max={65535} value={model.seedData.iperfAppPort} onChange={(v) => patchSeedData({ iperfAppPort: Number(v) || 10021 })} />
                    </Field>
                    <Field label="Mock 应用端口" hint="协议 http，与新建连接测试端口一致">
                      <InputNumber min={1} max={65535} value={model.seedData.mockAppPort} onChange={(v) => patchSeedData({ mockAppPort: Number(v) || 10022 })} />
                    </Field>
                    <Field label="iperf 应用目标 IP" hint="工具应用回源地址，留空沿用应用目标起始 IP">
                      <Input value={model.seedData.toolTargetIp} onChange={(e) => patchSeedData({ toolTargetIp: e.target.value })} />
                    </Field>
                    <Field label="Mock 应用目标 IP" hint="留空时使用环境配置的控制器 IP">
                      <Input value={model.seedData.toolTargetIpMock} onChange={(e) => patchSeedData({ toolTargetIpMock: e.target.value })} />
                    </Field>
                  </FieldGrid>
                </Section>
                <Section
                  id="seed-step-grants"
                  collapsible
                  storageKey="seed-grants" title="应用账号与授权" description="铺底阶段只负责创建测试资产并完成可压测授权；失败原因会在执行结果中直接显示，详细资产写入输出文件。">
                  <Stack gap="sm">
                    <Toolbar dense>
                      <Checkbox checked={model.seedData.bindAppAccount} onChange={(e) => patchSeedData({ bindAppAccount: e.target.checked })}>创建应用账号绑定</Checkbox>
                      <Checkbox checked={model.seedData.authorizeApps} onChange={(e) => patchSeedData({ authorizeApps: e.target.checked })}>自动授权本次用户访问本次应用</Checkbox>
                    </Toolbar>
                    <FieldGrid columns={2} minColumnWidth={280}>
                      <Field label="应用账号">
                        <Input disabled={!model.seedData.bindAppAccount} value={model.seedData.appAccountUsername} onChange={(e) => patchSeedData({ appAccountUsername: e.target.value })} />
                      </Field>
                      <Field label="应用账号密码">
                        <Input.Password disabled={!model.seedData.bindAppAccount} value={model.seedData.appAccountPassword} onChange={(e) => patchSeedData({ appAccountPassword: e.target.value })} />
                      </Field>
                      <Field label="授权开始时间" hint="留空默认执行当天 00:00:00">
                        <DatePicker
                          showTime
                          allowClear
                          format={SEED_AUTH_TIME_FORMAT}
                          placeholder="执行当天 00:00:00"
                          disabled={!model.seedData.authorizeApps}
                          value={parseSeedAuthTime(model.seedData.authValidStart)}
                          onChange={(value) => patchSeedData({ authValidStart: formatSeedAuthTime(value) })}
                        />
                      </Field>
                      <Field label="授权结束时间" hint="留空表示长期有效">
                        <DatePicker
                          showTime
                          allowClear
                          format={SEED_AUTH_TIME_FORMAT}
                          placeholder="长期有效"
                          disabled={!model.seedData.authorizeApps}
                          value={parseSeedAuthTime(model.seedData.authValidEnd)}
                          onChange={(value) => patchSeedData({ authValidEnd: formatSeedAuthTime(value) })}
                        />
                      </Field>
                    </FieldGrid>
                  </Stack>
                </Section>
                <Section
                  collapsible
                  storageKey="seed-run" title="执行控制" description="铺底任务通过本地托管 Agent 调用 seed-loader 执行。">
                  <Stack gap="sm">
                    <Alert
                      type="info"
                      showIcon
                      message="执行前清理会先删除同前缀资产再创建；仅清理资产只删除同前缀用户组、应用和用户。"
                      description="输出文件：summary.json、seed_users.csv、seed_users_assets.csv、seed_apps.jsonl、seed_bindings.jsonl、seed_authorizations.jsonl。"
                    />
                    {seedError ? <Alert type="error" showIcon message="铺底任务无法启动或轮询失败" description={seedError} /> : null}
                    <Collapse
                      size="small"
                      items={[{
                        key: "seed-plan-preview",
                        label: "执行计划预览",
                        children: <Input.TextArea rows={12} readOnly value={stringifyPretty(seedPlanPreview())} />
                      }]}
                    />
                  </Stack>
                </Section>
                {(seedJobId || seedLog.length > 0 || seedSummaryRaw) && (
                  <Section
                    collapsible
                    storageKey="seed-result" title="执行结果">
                    <Stack gap="sm">
                      <Toolbar
                        dense
                        extra={
                          <>
                            {seedJobId ? <Text copyable={{ text: seedJobId }} type="secondary">任务 {seedJobId}</Text> : null}
                            {seedAgentBaseUrl ? <Text copyable={{ text: seedAgentBaseUrl }} type="secondary">Agent {seedAgentBaseUrl}</Text> : null}
                            {seedOutputDir ? <Text copyable={{ text: seedOutputDir }} type="secondary">输出 {displayPath(seedOutputDir)}</Text> : null}
                          </>
                        }
                      >
                        <Tag color={seedPhase === "done" ? "success" : seedPhase === "failed" ? "error" : seedRunning ? "processing" : "default"}>{seedPhase}</Tag>
                        {seedSummaryRaw ? (
                          <Text>
                            用户 {Array.isArray(seedSummaryRaw.users) ? seedSummaryRaw.users.length : 0}
                            {" · "}应用 {Array.isArray(seedSummaryRaw.apps) ? seedSummaryRaw.apps.length : 0}
                            {" · "}绑定 {Array.isArray(seedSummaryRaw.bindings) ? seedSummaryRaw.bindings.length : 0}
                            {" · "}授权 {Array.isArray(seedSummaryRaw.authorizations) ? seedSummaryRaw.authorizations.length : 0}
                            {Array.isArray(seedSummaryRaw.skipped) && seedSummaryRaw.skipped.length ? ` · 跳过 ${seedSummaryRaw.skipped.length}` : ""}
                          </Text>
                        ) : null}
                      </Toolbar>
                      {Array.isArray(seedSummaryRaw?.errors) && seedSummaryRaw.errors.length ? (
                        <Alert
                          type="error"
                          showIcon
                          message="铺底任务失败原因"
                          description={
                            <>
                              <ul className="ui-list">
                                {seedSummaryRaw.errors.map((item: string, index: number) => <li key={index}>{item}</li>)}
                              </ul>
                              {seedSummaryRaw.errors.some((item: string) => /auth failed|access_token|token/i.test(item)) ? (
                                <div className="ui-field-hint">管理端账密登录需要验证码时请填写 randomStr / code 或 captchaToken；二次校验场景建议切换为 Bearer Token。</div>
                              ) : null}
                            </>
                          }
                        />
                      ) : null}
                      {Array.isArray(seedSummaryRaw?.skipped) && seedSummaryRaw.skipped.length ? (
                        <Alert
                          type="warning"
                          showIcon
                          message={`已跳过 ${seedSummaryRaw.skipped.length} 项已存在/重复数据`}
                          description={
                            <ul className="ui-list">
                              {seedSummaryRaw.skipped.map((item: any, index: number) => {
                                const text = typeof item === "string"
                                  ? item
                                  : [item?.stage, item?.name, item?.id ? `id=${item.id}` : "", item?.reason].filter(Boolean).join(" · ");
                                return <li key={index}>{text}</li>;
                              })}
                            </ul>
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
                    </Stack>
                  </Section>
                )}
                <ActionBar
                  sticky
                  primary={
                    <>
                      <Button type="primary" loading={seedRunning} onClick={() => startSeedDataJob()}>执行铺底任务</Button>
                      <Button danger disabled={!seedRunning || !seedJobId} onClick={stopSeedDataJob}>停止任务</Button>
                      <Dropdown
                        menu={{
                          items: [
                            { key: "plan", label: "导出页面配置 JSON", onClick: () => downloadText("seed-plan.json", stringifyPretty(model.seedData), "application/json;charset=utf-8") },
                            { key: "config", label: "导出 seed-loader 执行配置", onClick: () => downloadText("seed-loader-config.json", stringifyPretty(createSeedLoaderConfig()), "application/json;charset=utf-8") },
                            { type: "divider" as const },
                            { key: "csv", label: "导出压测 CSV", disabled: !seedSummaryUsersCsv(), onClick: () => downloadText("seed-users-control.csv", seedSummaryUsersCsv(), "text/csv;charset=utf-8") }
                          ]
                        }}
                      >
                        <Button>导出配置</Button>
                      </Dropdown>
                      <Popconfirm
                        title="仅清理资产"
                        description="会删除同前缀的用户组、应用和用户，操作不可撤销。"
                        okText="确认清理"
                        okButtonProps={{ danger: true }}
                        cancelText="取消"
                        disabled={seedRunning}
                        onConfirm={() => startSeedDataJob("cleanup")}
                      >
                        <Button danger disabled={seedRunning}>仅清理资产</Button>
                      </Popconfirm>
                    </>
                  }
                  note={seedSummaryUsersCsv() ? "本次铺底已生成压测用户 CSV，可直接应用到测试环境" : "执行完成后才会生成压测用户 CSV"}
                  secondary={
                    <>
                      <Button type="link" disabled={!seedSummaryUsersCsv()} onClick={applySeedUsersToEnvironment}>应用到测试环境</Button>
                      <Button type="link" onClick={() => setView("environment")}>去测试环境</Button>
                    </>
                  }
                />
              </Stack>
            </Card>
          )}
{view === "environment" && (
            <Card bordered={false} title="测试环境">
              <Stack gap="md">
                <Alert
                  type="info"
                  showIcon
                  message="接口调试、场景调试、控制层压测、业务访问测试都会引用这里的环境信息。切换项目或服务地址时，先在此修改并「应用到执行配置」，再执行调试或压测。"
                />
                <Section
                  collapsible
                  storageKey="env-switch" title="环境切换与生效">
                  <Stack gap="sm">
                    <Space wrap>
                      <Select
                        style={{ width: 260 }}
                        value={selectedEnvironment.id}
                        options={environmentList.map((item) => ({
                          value: item.id,
                          // 契约只跟随生效环境，下拉里必须能一眼看出是哪一条。
                          label: `${item.name || item.id}${item.id === model.activeEnvironmentId ? "（生效中）" : "（未生效）"}`
                        }))}
                        onChange={(value) => setSelectedEnvironmentId(value)}
                      />
                      <Button onClick={addEnvironment}>新增环境</Button>
                      <Button
                        danger
                        disabled={environmentList.length <= 1 || selectedEnvironment.id === model.activeEnvironmentId}
                        onClick={() => removeEnvironment(selectedEnvironment.id)}
                      >删除当前环境</Button>
                      <Button type="primary" onClick={applyEnvironmentToExecution}>应用到执行配置</Button>
                    </Space>
                    <Space wrap>
                      <Tag color="green">当前生效环境：{activeEnvironment.name || "未命名环境"}</Tag>
                      <Text type="secondary">{`${activeEnvironment.controllerScheme}://${activeEnvironment.controllerHost}:${activeEnvironment.controllerPort}`}</Text>
                      {selectedEnvironment.id === model.activeEnvironmentId ? (
                        <Text type="secondary">当前编辑的就是生效环境；修改后需点「应用到执行配置」才会更新执行配置。</Text>
                      ) : (
                        <Text type="warning">正在编辑非生效环境，修改不会影响执行配置；点「应用到执行配置」后才会生效。</Text>
                      )}
                    </Space>
                  </Stack>
                </Section>
                <Section
                  collapsible
                  storageKey="env-basic" title="基础信息">
                  <FieldGrid columns={3}>
                    <Field label="环境名称" required>
                      <Input value={selectedEnvironment.name} onChange={(e) => patchEnvironment({ name: e.target.value })} />
                    </Field>
                    <Field label="控制层地址" required span={2} hint="协议 + IP/域名 + 端口，三者共同决定控制面接入点">
                      <Space.Compact style={{ width: "100%" }}>
                        <Select
                          style={{ width: 96 }}
                          value={selectedEnvironment.controllerScheme}
                          options={[{ label: "HTTPS", value: "https" }, { label: "HTTP", value: "http" }]}
                          onChange={(v) => patchEnvironment({ controllerScheme: v })}
                        />
                        <Input
                          style={{ flex: 1 }}
                          placeholder="控制层 IP 或域名"
                          value={selectedEnvironment.controllerHost}
                          onChange={(e) => patchEnvironment({ controllerHost: e.target.value })}
                        />
                        <InputNumber
                          style={{ width: 110 }}
                          prefix="端口"
                          min={1}
                          max={65535}
                          value={selectedEnvironment.controllerPort}
                          onChange={(v) => patchEnvironment({ controllerPort: Number(v) || 0 })}
                        />
                      </Space.Compact>
                    </Field>
                    <Field label="日志拉取频率" hint="远程执行时 Agent 日志/结果的轮询间隔">
                      <InputNumber
                        min={1}
                        addonAfter="秒"
                        value={model.run.remotePullSec}
                        onChange={(v) => patchModel({ ...model, run: { ...model.run, remotePullSec: Number(v) || 5 } })}
                      />
                    </Field>
                    <Field label="管理平台端口" hint="铺底数据「取测试环境地址」使用控制器主机 + 该端口">
                      <InputNumber
                        min={1}
                        max={65535}
                        value={selectedEnvironment.adminPort || 65443}
                        onChange={(v) => patchEnvironment({ adminPort: Number(v) || 65443 })}
                      />
                    </Field>
                    <Field label="TLS 校验" hint="控制层使用自签名证书时勾选">
                      <Checkbox checked={selectedEnvironment.tlsInsecure} onChange={(e) => patchEnvironment({ tlsInsecure: e.target.checked })}>跳过 TLS 校验</Checkbox>
                    </Field>
                  </FieldGrid>
                </Section>
                <Section
                  collapsible
                  storageKey="env-csv"
                  title="账号与数据（CSV）"
                  description="上传的 CSV 会同时用于接口调试和压测；只填路径时，页面无法预览，压测启动才由 Agent 读取。"
                  extra={
                    <Space>
                      <Button onClick={() => csvInputRef.current?.click()}>上传 CSV</Button>
                      {getEffectiveCsvInput().content ? <Button onClick={() => clearUploadedCsvCache(true)}>改用路径读取</Button> : null}
                    </Space>
                  }
                >
                  <Stack gap="md">
                    <FieldGrid columns={2} minColumnWidth={320}>
                      <Field
                        label="CSV 路径 / 已上传文件"
                        span={2}
                        hint={getEffectiveCsvInput().content
                          ? `当前使用已上传内容：${getEffectiveCsvInput().name || "CSV"}，调试和压测都会优先使用该内容`
                          : selectedEnvironment.csvPath
                            ? "当前使用执行端路径读取，调试和压测启动时会读取该路径文件"
                            : "尚未配置 CSV"}
                      >
                        <Input
                          value={getEffectiveCsvInput().content ? getEffectiveCsvInput().name : selectedEnvironment.csvPath}
                          placeholder="例如 /data/accounts.csv"
                          onChange={(e) => updateEnvironmentCsvPath(e.target.value)}
                        />
                      </Field>
                    </FieldGrid>
                    <input ref={csvInputRef} type="file" accept=".csv,text/csv" style={{ display: "none" }} onChange={(e) => readCsvForRemote(e.target.files?.[0])} />
                    <Section bordered={false} title="字段体检">
                      <Stack gap="sm">
                        <Toolbar dense>
                          <Tag color={csvInspection.mode === "content" ? "green" : csvInspection.mode === "preview" ? "cyan" : "blue"}>
                            {csvInspection.mode === "content" ? "上传内容" : csvInspection.mode === "preview" ? "路径预览" : "路径模式"}
                          </Tag>
                          <Text type="secondary">期望字段：</Text>
                          <Text>{csvInspection.required.length ? csvInspection.required.join("、") : "当前场景未发现必须 CSV 字段"}</Text>
                          {csvInspection.mode !== "path" ? <Text type="secondary">数据行：<Text strong>{csvInspection.rowCount}</Text></Text> : null}
                        </Toolbar>
                        {csvInspection.mode === "path" ? (
                          <Alert type="info" showIcon message={csvInspection.previewError ? `已配置 CSV 路径，但本机预览失败：${csvInspection.previewError}` : "仅配置了 CSV 路径，页面无法读取执行端文件内容；压测启动时会在 Agent 上读取。团队协作时建议优先上传 CSV，便于调试与字段体检。"} />
                        ) : csvInspection.missing.length ? (
                          <Alert type="error" showIcon message={`缺失字段：${csvInspection.missing.join("、")}`} description="这些字段被当前控制层场景引用，缺失后调试或压测大概率出现空变量。" />
                        ) : csvInspection.emptyInFirstRow.length ? (
                          <Alert type="warning" showIcon message={`首行样本存在空字段：${csvInspection.emptyInFirstRow.join("、")}`} description="字段存在但第一条调试数据为空，接口调试通常只请求第一条数据，请先修正样本。" />
                        ) : csvInspection.mode === "preview" ? (
                          <Alert type="success" showIcon message="已从本机 CSV 路径读取字段预览；远程 Agent 执行仍以配置路径读取完整 CSV。" />
                        ) : (
                          <Alert type="success" showIcon message="CSV 字段满足当前控制层场景调试和压测要求。" />
                        )}
                      </Stack>
                    </Section>
                  </Stack>
                </Section>
                <ActionBar
                  sticky
                  note={`执行配置当前使用：${activeEnvironment.name || "未命名环境"}（${activeEnvironment.controllerScheme}://${activeEnvironment.controllerHost}:${activeEnvironment.controllerPort}）；切换或修改环境后需点上方「应用到执行配置」才会生效`}
                  secondary={
                    <>
                      <Button type="link" onClick={() => setView("seed")}>下一步：铺底数据</Button>
                      <Button type="link" onClick={() => { setView("run"); setRunDomain("env"); }}>跳到终端管理</Button>
                    </>
                  }
                />
              </Stack>
            </Card>
          )}
{view === "monitoring" && (
            <Card className="monitoring-page" bordered={false} title="资源监控">
              <Stack gap="md">
                <Section
                  collapsible
                  storageKey="monitoring-runtime"
                  title={<SectionTitle title="监控运行参数" help="启用后，各专项可选择本次要观察的被测服务节点。系统自动选择合格的在线 Agent 负责 Prometheus 查询和 Categraf 数据接收，并随压测自动开始、停止和归档监控数据。" />}
                  extra={<Switch checked={model.monitoring.enabled} onChange={(enabled) => patchModel({ ...model, monitoring: { ...model.monitoring, enabled } })} />}
                >
                  {model.monitoring.enabled ? (
                    <FieldGrid columns={3}>
                      <Field label="监控协调 Agent">
                        <Select
                          style={{ width: "100%" }}
                          value={model.monitoring.coordinatorAgentId || undefined}
                          placeholder="自动选择在线 Agent"
                          options={agents.filter((agent) => agent.status === "online").map((agent) => ({ value: agent.id, label: `${agentDisplayName(agent)} (${agent.host})` }))}
                          onChange={(coordinatorAgentId) => patchModel({ ...model, monitoring: { ...model.monitoring, coordinatorAgentId } })}
                        />
                      </Field>
                      <Field label="采样间隔" help={<HelpTip title="每轮资源采集之间的间隔。" />}>
                        <InputNumber addonAfter="秒" min={5} max={120} value={model.monitoring.intervalSec} onChange={(value) => patchModel({ ...model, monitoring: { ...model.monitoring, intervalSec: Number(value) || 10 } })} />
                      </Field>
                      <Field label="开始延迟" help={<HelpTip title="压测开始后延迟多久启动采集。" />}>
                        <InputNumber addonAfter="秒" min={0} max={3600} value={model.monitoring.startDelaySec} onChange={(value) => patchModel({ ...model, monitoring: { ...model.monitoring, startDelaySec: Math.max(0, Number(value) || 0) } })} />
                      </Field>
                      <Field label="采集端参与发压" hint="默认关闭：承担 Categraf 采集的 Agent 不进入发压候选池。开启后可用被测端机器一起分压，但它同时采集+发压会互相抢 CPU/网卡，产出的资源曲线属于混合负载，不能与纯发压数据直接横比。">
                        <Space>
                          <Switch checked={Boolean(model.monitoring.allowCollectorAsLoadAgent)} onChange={(allowCollectorAsLoadAgent) => patchModel({ ...model, monitoring: { ...model.monitoring, allowCollectorAsLoadAgent } })} />
                          <Text type={model.monitoring.allowCollectorAsLoadAgent ? "warning" : "secondary"}>{model.monitoring.allowCollectorAsLoadAgent ? "已允许（混合负载）" : "已隔离（推荐）"}</Text>
                        </Space>
                      </Field>
                      <Field label="失败策略" hint="勾选后监控异常不会中断压测任务">
                        <Checkbox checked={model.monitoring.continueOnFailure} onChange={(event) => patchModel({ ...model, monitoring: { ...model.monitoring, continueOnFailure: event.target.checked } })}>监控失败仍继续压测</Checkbox>
                      </Field>
                    </FieldGrid>
                  ) : (
                    <Text type="secondary">启用后配置运行参数和被测服务节点；压测任务会按本专项选择的服务节点自动采集。</Text>
                  )}
                </Section>
                {model.monitoring.enabled ? (
                <>
                <Section
                  collapsible
                  storageKey="monitoring-nodes"
                  title={<SectionTitle title="被测服务节点" help="Prometheus 节点填写查询地址和标签，可由同一个系统自动选择的 Agent 查询多个集群；Categraf 节点只需选择部署在目标机器上的 Agent，回传地址、安装目录和清理由系统管理。" />}
                  extra={
                    <>
                      <Select
                        size="small"
                        value={model.monitoring.source === "categraf" ? "categraf" : "prometheus"}
                        style={{ width: 190 }}
                        options={[{ label: "新增节点：Prometheus", value: "prometheus" }, { label: "新增节点：Categraf", value: "categraf" }]}
                        onChange={(source) => patchModel({ ...model, monitoring: { ...model.monitoring, source: source as MonitoringSource } })}
                      />
                      <Button size="small" onClick={() => patchModel({ ...model, monitoring: { ...model.monitoring, nodes: [...model.monitoring.nodes, { node_id: `node-${model.monitoring.nodes.length + 1}`, display_name: "", source: model.monitoring.source === "categraf" ? "categraf" : "prometheus", categraf_agent_id: "", selector: "", prometheus_url: "", prometheus_bearer_token: "", prometheus_insecure_tls: false, label_name: "", label_value: "" }] } })}>添加节点</Button>
                      <Button size="small" type="primary" loading={monitoringLoading} onClick={verifyMonitoringConfiguration}>验证配置并采样</Button>
                    </>
                  }
                >
                  <Table {...dataTable({ scrollX: 900, sticky: false, emptyText: "请添加被测服务节点，并为每行选择 Prometheus 或 Categraf。" })} rowKey={(_, index) => index ?? 0} dataSource={model.monitoring.nodes} columns={[
                    { title: "节点", width: 260, render: (_, node: MonitoringNodeConfig, index: number) => <Stack gap="xs"><Input size="small" value={node.node_id} onChange={(event) => { const nodes = [...model.monitoring.nodes]; nodes[index] = { ...node, node_id: event.target.value }; patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} /><Input size="small" allowClear placeholder={monitoringNodeSource(node, model.monitoring.source) === "categraf" ? "展示名，留空跟随采集端" : "展示名（可选）"} value={node.display_name} onChange={(event) => { const nodes = [...model.monitoring.nodes]; nodes[index] = { ...node, display_name: event.target.value }; patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} /></Stack> },
                    { title: "采集方式", width: 132, render: (_, node: MonitoringNodeConfig, index: number) => <Select size="small" style={{ width: "100%" }} value={monitoringNodeSource(node, model.monitoring.source)} options={[{ label: "Prometheus", value: "prometheus" }, { label: "Categraf", value: "categraf" }]} onChange={(source) => { const nodes = [...model.monitoring.nodes]; nodes[index] = { ...node, source }; patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} /> },
                    {
                      title: "采集配置",
                      render: (_, node: MonitoringNodeConfig, index: number) => {
                        const patchNode = (next: Partial<MonitoringNodeConfig>) => {
                          const nodes = [...model.monitoring.nodes];
                          nodes[index] = { ...node, ...next };
                          patchModel({ ...model, monitoring: { ...model.monitoring, nodes } });
                        };
                        if (monitoringNodeSource(node, model.monitoring.source) === "categraf") {
                          return (
                            <Stack gap="xs">
                              <Select size="small" allowClear showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder="选择部署在被测机上的采集端" value={node.categraf_agent_id || undefined} options={[...(node.categraf_agent_id && !agents.some((item) => item.id === node.categraf_agent_id) ? [{ value: node.categraf_agent_id, label: node.categraf_agent_id + "（已不存在，请重选）" }] : []), ...agents.filter(agentCanCollect).map((agent) => ({ value: agent.id, label: agentCategrafOptionLabel(agent) + "（" + agentHostName(agent) + "）" }))]} onChange={(categraf_agent_id) => { const nodes = [...model.monitoring.nodes]; nodes[index] = bindCategrafNodeToAgent(node, categraf_agent_id, agents); patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} />
                              <Text type="secondary" style={{ fontSize: 12 }}>被测端地址：{node.categraf_agent_id ? (() => { const agent = agents.find((item) => item.id === node.categraf_agent_id); return agent ? agentHostName(agent) : "所选采集端不可见"; })() : "选择采集端后自动带出"}</Text>
                            </Stack>
                          );
                        }
                        return (
                          <div style={{ display: "grid", gridTemplateColumns: "minmax(200px, 1fr) minmax(200px, 1fr)", gap: 8 }}>
                            <Input size="small" placeholder="Prometheus 地址 http://host:9090" value={node.prometheus_url} onChange={(event) => patchNode({ prometheus_url: event.target.value })} />
                            <Input size="small" placeholder={'标签选择器 instance="10.0.0.10:9100"'} value={node.selector} onChange={(event) => patchNode({ selector: event.target.value })} />
                            <Space.Compact style={{ width: "100%" }}>
                              <Input size="small" placeholder="标签键 instance" value={node.label_name} onChange={(event) => patchNode({ label_name: event.target.value })} />
                              <Input size="small" placeholder="标签值" value={node.label_value} onChange={(event) => patchNode({ label_value: event.target.value })} />
                            </Space.Compact>
                            <Space size={8} wrap>
                              <Input.Password size="small" style={{ width: 170 }} placeholder="Bearer Token（可选）" value={node.prometheus_bearer_token} onChange={(event) => patchNode({ prometheus_bearer_token: event.target.value })} />
                              <Checkbox checked={Boolean(node.prometheus_insecure_tls)} onChange={(event) => patchNode({ prometheus_insecure_tls: event.target.checked })}>跳过 TLS 校验</Checkbox>
                            </Space>
                          </div>
                        );
                      }
                    },
                    actionCol({ title: "操作", width: 84, render: (_: unknown, __: unknown, index: number) => <Button danger size="small" onClick={() => patchModel({ ...model, monitoring: { ...model.monitoring, nodes: model.monitoring.nodes.filter((_, itemIndex) => itemIndex !== index) } })}>删除</Button> })
                  ]} />
                </Section>
                <Section
                  collapsible
                  storageKey="monitoring-network" title={<SectionTitle title="网络容量基线" help="配置被测节点单向网卡容量后，验收报告会分别计算 RX/TX 利用率；达到 90% 才触发资源红线。未配置容量时只展示带宽曲线，不猜测是否打满。" />}>
                  <Table
                    size="small"
                    pagination={false}
                    rowKey="node_id"
                    dataSource={model.monitoring.nodes}
                    columns={[
                      { title: "节点", dataIndex: "display_name", render: (_: unknown, node: MonitoringNodeConfig) => monitoringNodeDisplayName(node, agents) },
                      { title: "网卡名称", width: 220, render: (_: unknown, node: MonitoringNodeConfig, index: number) => <Input size="small" placeholder="如 eth0" value={node.network_interface} onChange={(event) => { const nodes = [...model.monitoring.nodes]; nodes[index] = { ...node, network_interface: event.target.value }; patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} /> },
                      { title: "单向容量（Mbps）", width: 220, render: (_: unknown, node: MonitoringNodeConfig, index: number) => <InputNumber size="small" min={1} max={1000000} style={{ width: "100%" }} placeholder="如 1000" value={node.network_capacity_mbps} onChange={(value) => { const nodes = [...model.monitoring.nodes]; nodes[index] = { ...node, network_capacity_mbps: value == null ? undefined : Number(value) }; patchModel({ ...model, monitoring: { ...model.monitoring, nodes } }); }} /> }
                    ]}
                  />
                </Section>
                </>
                ) : null}
                <Section
                  className="monitoring-validation-card"
                  title={<SectionTitle title="配置验证" help="验证只检查当前配置并采集样本，不会写入压测结果。正式压测时系统会按专项选择的服务节点重新启动监控。" />}
                >
                  <Alert showIcon type={monitoringVerification.status === "success" ? "success" : monitoringVerification.status === "failed" ? "error" : "info"} message={monitoringVerification.status === "checking" ? "正在验证资源监控" : "资源监控验证结果"} description={monitoringVerification.detail + (monitoringVerification.checkedAt ? `（${new Date(monitoringVerification.checkedAt).toLocaleString()}）` : "")} />
                </Section>
                <Section
                  collapsible
                  storageKey="monitoring-tasks"
                  title={<SectionTitle title="监控任务" help="这里读取在线 Agent 上实际存在的监控运行，用于发现压测中断、GUI 刷新或归档失败后遗留的任务。" />}
                  extra={
                    <Space>
                      {monitoringRunId && !monitoringRunsLoading && !monitoringRuns.some((run) => run.monitor_run_id === monitoringRunId) ? <Button icon={<ClearOutlined />} onClick={initializeMonitoringLocalState}>初始化本地状态</Button> : null}
                      <Button icon={<ReloadOutlined />} loading={monitoringRunsLoading} onClick={() => refreshMonitoringRuns()}>刷新任务</Button>
                    </Space>
                  }
                >
                  {monitoringRunsError ? <Alert type="warning" showIcon message="监控任务列表查询不完整" description={monitoringRunsError} style={{ marginBottom: 12 }} /> : null}
                  <Table
                    {...dataTable({
                      scrollX: 900,
                      sticky: false,
                      emptyText: (
                        <EmptyGuide
                          icon={<MonitorOutlined />}
                          title="在线 Agent 上没有监控任务"
                          reason="监控任务由压测启动时自动下发到协调 Agent。若刚跑完任务仍为空，先确认 Agent 在线，再点「刷新任务」；任务中断或归档失败时也会在这里残留记录。"
                          actions={<Button onClick={() => refreshMonitoringRuns()} loading={monitoringRunsLoading}>刷新任务</Button>}
                          preview={[
                            { label: "监控任务", hint: "运行 ID、采集来源与所属专项" },
                            { label: "覆盖度", hint: "已上报节点 / 预期节点" },
                            { label: "异常", hint: "中断原因与最后样本时间" }
                          ]}
                        />
                      )
                    })}
                    rowKey={(record: MonitoringRunEntry) => `${record.coordinator_agent_id}:${record.monitor_run_id}`}
                    loading={monitoringRunsLoading}
                    dataSource={monitoringRuns}
                    columns={[
                      { title: "监控任务", width: 240, render: (_: unknown, record: MonitoringRunEntry) => <Stack gap="xs"><Text code ellipsis>{record.monitor_run_id}</Text><Space size={6} wrap><Tag>{record.source}</Tag><Text type="secondary" style={{ fontSize: 12 }}>专项 {record.test_run_id || "-"}</Text></Space></Stack> },
                      { title: "协调 Agent", dataIndex: "coordinator_agent_name", width: 124, ellipsis: true },
                      { title: "状态", dataIndex: "state", width: 92, render: (value: string) => monitoringStateTag(value) },
                      { title: "覆盖", width: 64, render: (_: unknown, record: MonitoringRunEntry) => `${record.coverage?.reporting || 0}/${record.coverage?.expected || 0}` },
                      { title: "时间", width: 168, render: (_: unknown, record: MonitoringRunEntry) => <Stack gap="xs"><Text style={{ fontSize: 12 }}>开始 {record.started_at ? new Date(record.started_at).toLocaleString() : "-"}</Text><Text type="secondary" style={{ fontSize: 12 }}>样本 {record.last_sample_at ? new Date(record.last_sample_at).toLocaleString() : "-"}</Text></Stack> },
                      { title: "异常", dataIndex: "error", width: 86, render: (value: string) => value ? <Tooltip title={value}><Text type="danger" ellipsis style={{ maxWidth: 76 }}>{value}</Text></Tooltip> : <Text type="secondary">-</Text> },
                      {
                        title: "操作",
                        fixed: "right" as const,
                        width: 126,
                        render: (_: unknown, record: MonitoringRunEntry) => {
                          const local = monitoringRuntimeRef.current.runs.some((run) => run.runId === record.monitor_run_id && run.agentBaseUrl === record.coordinator_base_url);
                          return <Space size={4}>
                            {!isMonitoringTerminalState(record.state) ? <Button danger size="small" icon={<StopOutlined />} loading={monitoringRunsLoading} onClick={() => stopMonitoringTask(record)}>停止</Button> : null}
                            {local && isMonitoringTerminalState(record.state) ? <Button size="small" icon={<ClearOutlined />} onClick={() => clearMonitoringLocalState(record)}>清理</Button> : null}
                          </Space>;
                        }
                      }
                    ]}
                  />
                </Section>
              </Stack>
            </Card>
          )}
{view === "interfaces" && (
            <Card bordered={false} title="接口库">
              <Stack gap="md">
                <Alert
                  type="info"
                  showIcon
                  message={`当前调试环境：${activeEnvironment.name} · 控制层 ${environmentController} · 账号数据 ${activeEnvironment.csvPath || model.run.csvPath || "未配置"}`}
                  description="接口编辑页的调试默认使用当前测试环境 CSV 的第一条账号数据，请求一次；场景步骤调试会按上游依赖执行到当前步骤。切换项目或服务地址时，请先到「测试环境」中修改。"
                  action={<Button size="small" onClick={() => setView("environment")}>去测试环境</Button>}
                />
                <Toolbar extra={<Text type="secondary">共 {model.templates.length} 个接口</Text>}>
                  <Button type="primary" onClick={createInterfaceTemplate}>新增接口</Button>
                  <Button onClick={() => jmxInputRef.current?.click()}>从 JMX 导入</Button>
                  <Dropdown
                    menu={{
                      items: [
                        {
                          key: "export",
                          label: "导出接口库 JSON",
                          onClick: () => downloadText("interfaces.json", JSON.stringify(model.templates, null, 2), "application/json")
                        },
                        {
                          key: "import",
                          label: "导入接口库 JSON",
                          onClick: () => {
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
                          }
                        }
                      ]
                    }}
                  >
                    <Button>接口库文件</Button>
                  </Dropdown>
                  <input ref={jmxInputRef} type="file" accept=".jmx,.xml" style={{ display: "none" }} onChange={(e) => readJmx(e.target.files?.[0])} />
                </Toolbar>
                <Table
                  {...dataTable({ emptyText: "接口库为空，可新增接口或从 JMX 导入" })}
                  rowKey="id"
                  dataSource={model.templates}
                  columns={[
                    nameCol({ title: "名称", dataIndex: "name", width: 260 }),
                    tagCol({ title: "方法", dataIndex: "method", width: 90 }),
                    nameCol({ title: "路径", dataIndex: "path" }),
                    nameCol({ title: "提取变量", render: (_: unknown, row: InterfaceTemplate) => row.extractors.map((x) => x.key).join("、") || "-" }),
                    actionCol({
                      title: "操作",
                      width: 90,
                      render: (_: unknown, row: InterfaceTemplate) => (
                        <Button size="small" onClick={() => { setEditingTemplate(row); setTemplateModalOpen(true); setDebugResult(null); }}>编辑</Button>
                      )
                    })
                  ]}
                />
              </Stack>
            </Card>
          )}
{view === "scenario" && (
            <Card bordered={false} title="场景调试">
              <Stack gap="md">
                <Alert
                  type="info"
                  showIcon
                  message={`当前调试环境：${activeEnvironment.name}，控制层 ${environmentController}`}
                  description="场景调试会按当前场景顺序执行上游接口，自动提取 preTicket、token 等变量，再执行当前步骤。调试账号来自测试环境配置的 CSV 或性能测试中已上传的 CSV。"
                />
                <Section
                  title="场景"
                  description="切换、重命名或新建场景；场景是一组按顺序执行的接口步骤。"
                  extra={
                    <Space size={8}>
                      <Button onClick={() => createScenario("")}>创建场景</Button>
                      <Button onClick={() => downloadText(`${activeScenario?.name || "scenario"}.json`, JSON.stringify(activeScenario, null, 2), "application/json")}>导出场景</Button>
                    </Space>
                  }
                >
                  <FieldGrid columns={3}>
                    <Field label="当前场景">
                      <Select style={{ width: "100%" }} value={model.activeScenarioId} options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))} onChange={(v) => patchModel({ ...model, activeScenarioId: v })} />
                    </Field>
                    <Field label="场景名称">
                      <Input value={activeScenario?.name || ""} onChange={(e) => activeScenario && patchScenario({ ...activeScenario, name: e.target.value })} />
                    </Field>
                    <Field label="新场景名称" hint="填写后点击右上角「创建场景」">
                      <Input placeholder="新场景" value={newScenarioName} onChange={(e) => setNewScenarioName(e.target.value)} />
                    </Field>
                  </FieldGrid>
                </Section>
                <Section
                  collapsible
                  storageKey="scenario-steps" title="场景步骤" description="从接口库挑选接口追加为步骤，再逐条配置参数、变量绑定与执行顺序。">
                  <Stack gap="sm">
                    <Toolbar extra={<Button type="primary" disabled={!newStepTemplateId} onClick={addStepToScenario}>添加到当前场景</Button>}>
                      <Select style={{ width: 460 }} showSearch optionFilterProp="label" placeholder="从接口库选择接口" value={newStepTemplateId || undefined} options={model.templates.map((t) => ({ label: `${t.name} ${t.method} ${t.path}`, value: t.id }))} onChange={setNewStepTemplateId} />
                    </Toolbar>
                    <Table
                      {...dataTable<ScenarioStep>({ scrollX: 1080, emptyText: "当前场景暂无步骤，请先从接口库添加" })}
                      rowKey="alias"
                      dataSource={activeScenario?.steps || []}
                      columns={[
                        nameCol({ title: "接口别名", dataIndex: "alias", width: 180 }),
                        nameCol({ title: "模板 ID", dataIndex: "templateId", width: 180 }),
                        nameCol({ title: "依赖", width: 160, render: (_: unknown, row: ScenarioStep) => row.dependsOn.join(", ") || <Text type="secondary">-</Text> }),
                        { title: "变量绑定", render: (_: unknown, row: ScenarioStep) => row.variableBindings.length ? row.variableBindings.map((x) => <Tag color="blue" key={`${x.from}-${x.to}`}>{`${x.to} <= ${x.from}`}</Tag>) : <Text type="secondary">无</Text> },
                        tagCol({
                          title: "配置状态",
                          width: 150,
                          render: (_: unknown, row: ScenarioStep, index: number) => {
                            const analysis = getStepConfigAnalysis(row, index);
                            const color = analysis.status === "success" ? "green" : analysis.status === "error" ? "red" : "blue";
                            return <Tag color={color}>{analysis.label}</Tag>;
                          }
                        }),
                        actionCol({
                          title: "操作",
                          width: 200,
                          render: (_: unknown, step: ScenarioStep, index: number) => (
                            <Space size={4}>
                              <Button size="small" type="primary" onClick={() => openStepConfig(index)}>配置</Button>
                              <Button size="small" loading={debugLoading} onClick={() => {
                                const tpl = model.templates.find(t => t.id === step.templateId);
                                if (tpl) {
                                  debugTemplate(tpl, activeScenario, index);
                                }
                              }}>调试</Button>
                              <Dropdown
                                menu={{
                                  items: [
                                    { key: "up", label: "上移一位", disabled: index === 0, onClick: () => activeScenario && index > 0 && patchScenario({ ...activeScenario, steps: move(activeScenario.steps, index, index - 1) }) },
                                    { key: "down", label: "下移一位", disabled: index >= ((activeScenario?.steps.length || 0) - 1), onClick: () => activeScenario && index < (activeScenario.steps.length - 1) && patchScenario({ ...activeScenario, steps: move(activeScenario.steps, index, index + 1) }) },
                                    { type: "divider" as const },
                                    { key: "remove", label: "删除该步骤", danger: true, onClick: () => removeStep(index) }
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
                  </Stack>
                </Section>
                <Section
                  collapsible
                  storageKey="scenario-vars" title="变量流视图" description="按执行顺序展示每一步消费与产出的变量，用于定位缺失或未绑定的上下游依赖。">
                  <Stack gap="sm">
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
                    <Table
                      {...dataTable({ scrollX: 1280, emptyText: "当前场景暂无步骤" })}
                      rowKey="key"
                      dataSource={variableFlowRows}
                      columns={[
                        numCol({ title: "顺序", dataIndex: "order", width: 70 }),
                        nameCol({ title: "步骤", dataIndex: "alias", width: 180 }),
                        nameCol({ title: "接口", dataIndex: "template", width: 220 }),
                        {
                          title: "消费变量",
                          render: (_: unknown, row: any) => row.consumeSources?.length ? row.consumeSources.map((item: { name: string; source: string }) => (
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
                          render: (_: unknown, row: any) => row.produces.length ? row.produces.map((item: string) => <Tag color="green" key={item}>{item}</Tag>) : <Text type="secondary">无</Text>
                        },
                        {
                          title: "绑定关系",
                          render: (_: unknown, row: any) => row.bindings.length ? row.bindings.map((item: { from: string; to: string }) => <Tag color="blue" key={`${item.from}-${item.to}`}>{`${item.to} <= ${item.from}`}</Tag>) : <Text type="secondary">无</Text>
                        },
                        tagCol({
                          title: "状态",
                          width: 170,
                          render: (_: unknown, row: any) => {
                            const color = row.analysis.status === "success" ? "green" : row.analysis.status === "error" ? "red" : "orange";
                            return <Tag color={color}>{row.analysis.label}</Tag>;
                          }
                        })
                      ]}
                    />
                  </Stack>
                </Section>
              </Stack>
            </Card>
          )}
    </>
  );
}
