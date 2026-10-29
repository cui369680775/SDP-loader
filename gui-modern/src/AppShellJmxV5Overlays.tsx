import { useEffect, useMemo, useState, type ReactNode } from "react";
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
import { effectiveControlScenarioSteps } from "./scenarioBuilder";

export function AppShellJmxV5Overlays() {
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
  } = useAppShellJmxV5Context();
  const [businessDebugVariableIds, setBusinessDebugVariableIds] = useState<string[]>([]);
  const [controlDebugScenarioId, setControlDebugScenarioId] = useState("");
  const [controlDebugStepIndices, setControlDebugStepIndices] = useState<number[]>([]);
  const [controlDebugVariableKeys, setControlDebugVariableKeys] = useState<string[]>([]);

  useEffect(() => {
    setBusinessDebugVariableIds([]);
  }, [businessDebugTarget?.id]);

  useEffect(() => {
    const scenario = model.scenarios.find((item) => (
      item.id === controlDebugScenarioId
      && controlDebugTarget
      && effectiveControlScenarioSteps(item).some((step) => step.templateId === controlDebugTarget.id)
    )) || model.scenarios.find((item) => (
      controlDebugTarget
      && effectiveControlScenarioSteps(item).some((step) => step.templateId === controlDebugTarget.id)
    ));
    setControlDebugScenarioId(scenario?.id || "");
    setControlDebugStepIndices([]);
    setControlDebugVariableKeys([]);
  }, [controlDebugTarget?.id, model.scenarios]);

  const businessDebugVariableOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: Array<{ label: string; value: string; interfaceId: string; variable: string }> = [];
    businessDebugContextOptions.forEach((contextOption) => {
      const iface = model.business.interfaces.find((item) => item.id === contextOption.value);
      if (!iface) return;
      (iface?.extractors || []).forEach((extractor) => {
        const value = `${iface.id}:${extractor.name}`;
        if (!extractor.name || seen.has(value)) return;
        seen.add(value);
        options.push({ label: `${extractor.name}（来自：${iface.name}）`, value, interfaceId: iface.id, variable: extractor.name });
      });
    });
    return options;
  }, [businessDebugContextOptions, model.business.interfaces]);

  const controlDebugContextScenarios = useMemo(() => (
    controlDebugTarget
      ? model.scenarios.filter((item) => effectiveControlScenarioSteps(item).some((step) => step.templateId === controlDebugTarget.id))
      : []
  ), [controlDebugTarget, model.scenarios]);
  const controlDebugContextScenario = controlDebugContextScenarios.find((item) => item.id === controlDebugScenarioId)
    || controlDebugContextScenarios[0]
    || null;
  const controlDebugContextSteps = controlDebugContextScenario ? effectiveControlScenarioSteps(controlDebugContextScenario) : [];
  const controlDebugTargetIndex = controlDebugTarget
    ? controlDebugContextSteps.map((step) => step.templateId).lastIndexOf(controlDebugTarget.id)
    : -1;
  const controlDebugUpstreamOptions = controlDebugContextSteps.slice(0, Math.max(0, controlDebugTargetIndex)).map((step, stepIndex) => {
    const iface = model.templates.find((item) => item.id === step.templateId);
    const variables = (iface?.extractors || []).map((extractor) => extractor.key).filter(Boolean);
    return {
      label: `${step.alias}｜${iface?.name || step.templateId}${variables.length ? `｜产出 ${variables.join(", ")}` : ""}`,
      value: stepIndex
    };
  });
  const controlDebugVariableOptions = controlDebugContextSteps.slice(0, Math.max(0, controlDebugTargetIndex)).flatMap((step, stepIndex) => {
    const iface = model.templates.find((item) => item.id === step.templateId);
    return (iface?.extractors || []).map((extractor) => ({
      label: `${extractor.key}（来自：${step.alias}）`,
      value: `${stepIndex}:${extractor.key}`
    }));
  });

  const updateBusinessDebugContextIds = (nextIds: string[]) => {
    const currentIds = new Set(businessDebugContextIds);
    const normalizedIds = [...new Set(nextIds.filter((id) => businessDebugContextOptions.some((item) => item.value === id)))];
    const addedIds = new Set(normalizedIds.filter((id) => !currentIds.has(id)));
    const removedIds = new Set(businessDebugContextIds.filter((id) => !normalizedIds.includes(id)));
    const optionByValue = new Map(businessDebugVariableOptions.map((item) => [item.value, item]));
    const nextVariableIds = businessDebugVariableIds
      .filter((value) => !removedIds.has(optionByValue.get(value)?.interfaceId || ""))
      .concat(businessDebugVariableOptions.filter((item) => addedIds.has(item.interfaceId)).map((item) => item.value));
    setBusinessDebugContextIds(normalizedIds);
    setBusinessDebugVariableIds([...new Set(nextVariableIds)]);
  };

  const sendBusinessDebugRequest = () => {
    if (!businessDebugTarget) return;
    const optionByValue = new Map(businessDebugVariableOptions.map((item) => [item.value, item]));
    const dependencyVariables = businessDebugVariableIds.flatMap((value) => {
      const option = optionByValue.get(value);
      return option ? [{ interfaceId: option.interfaceId, variable: option.variable }] : [];
    });
    const variableInterfaceIds = dependencyVariables.map((item) => item.interfaceId);
    const contextIds = [...businessDebugContextIds, ...variableInterfaceIds].filter((id, index, all) => all.indexOf(id) === index);
    debugBusinessInterface(businessDebugTarget, contextIds, dependencyVariables);
  };

  const sendControlDebugRequest = () => {
    if (!controlDebugTarget || !controlDebugContextScenario || controlDebugTargetIndex < 0) {
      if (controlDebugTarget) debugTemplate(controlDebugTarget);
      return;
    }
    const dependencyVariables = controlDebugVariableKeys.map((value) => {
      const separatorIndex = value.indexOf(":");
      return {
        stepIndex: Number(value.slice(0, separatorIndex)),
        variable: value.slice(separatorIndex + 1)
      };
    }).filter((item) => item.variable);
    const selectedIndices = controlDebugVariableKeys
      .map((value) => Number(value.slice(0, value.indexOf(":"))))
      .filter((value) => Number.isInteger(value))
      .concat(controlDebugStepIndices);
    debugTemplate(controlDebugTarget, controlDebugContextScenario, controlDebugTargetIndex, {
      upstreamStepIndices: [...new Set(selectedIndices)],
      dependencyVariables
    });
  };
  return (
    <>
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
            actionOptions={(scenario.steps.length ? scenario.steps.map((step) => step.templateId) : model.templates.map((template) => template.id)).map((templateId) => {
              const template = model.templates.find((item) => item.id === templateId);
              return { value: templateId, label: `${template?.name || templateId} (${templateId})` };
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
            actionOptions={(scenario.steps.length ? scenario.steps.map((step) => step.interface_id) : model.business.interfaces.map((item) => item.id)).map((interfaceId) => {
              const iface = model.business.interfaces.find((item) => item.id === interfaceId);
              return { value: interfaceId, label: `${iface?.name || interfaceId} (${interfaceId})` };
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
              <Space direction="vertical" style={{ width: "100%" }} size={8}>
                <Select
                  value={editingBusinessInterface.content_type || "none"}
                  style={{ width: 340 }}
                  options={BUSINESS_CONTENT_TYPE_OPTIONS as unknown as Array<{ label: string; value: string }>}
                  onChange={(content_type: BusinessInterface["content_type"]) => setEditingBusinessInterface({
                    ...editingBusinessInterface,
                    content_type,
                    headers: businessHeadersForContentType(editingBusinessInterface.headers || {}, content_type)
                  })}
                />
                <Input.TextArea
                  rows={8}
                  placeholder={editingBusinessInterface.content_type === "form-urlencoded" ? "key=value&key2=${value}" : undefined}
                  value={editingBusinessInterface.body || ""}
                  onChange={(e) => setEditingBusinessInterface({ ...editingBusinessInterface, body: e.target.value })}
                />
              </Space>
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
        styles={{ body: { maxHeight: "72vh", overflowY: "auto" } }}
      >
        {businessDebugTarget ? (
          <Space direction="vertical" style={{ width: "100%", marginBottom: 12 }} size={8}>
            <Alert
              type="info"
              showIcon
              message={`调试接口: ${businessDebugTarget.name}`}
              description={`${businessDebugTarget.method} ${businessDebugTarget.url || "未配置URL"}；当前接口始终是最终目标。可选执行上文关联接口，把提取变量传递给当前接口；不选择时仍保持单接口调试。`}
            />
            {businessDebugContextOptions.length ? (
              <Card size="small" title="上文关联接口（可选）" extra={<Text type="secondary">按业务场景顺序执行</Text>}>
                <Checkbox.Group
                  style={{ display: "flex", flexDirection: "column", gap: 8 }}
                  options={businessDebugContextOptions}
                  value={businessDebugContextIds}
                  onChange={(ids) => updateBusinessDebugContextIds(ids as string[])}
                />
                <Text type="secondary">只勾选当前接口需要的上游接口；上游接口提取的业务变量会写入本次调试上下文。</Text>
              </Card>
            ) : <Text type="secondary">未发现包含该接口的上游步骤，可直接调试当前接口。</Text>}
            {businessDebugVariableOptions.length ? (
              <Card size="small" title="依赖变量（可选）">
                <Select
                  mode="multiple"
                  allowClear
                  style={{ width: "100%" }}
                  placeholder="选择需要由上游接口提取并传入当前接口的变量"
                  value={businessDebugVariableIds}
                  options={businessDebugVariableOptions}
                  onChange={(value) => {
                    const selectedVariables = value as string[];
                    const optionByValue = new Map(businessDebugVariableOptions.map((item) => [item.value, item]));
                    const producerIds = selectedVariables
                      .map((item) => optionByValue.get(item)?.interfaceId)
                      .filter(Boolean) as string[];
                    setBusinessDebugVariableIds(selectedVariables);
                    setBusinessDebugContextIds([...new Set([...businessDebugContextIds, ...producerIds])]);
                  }}
                />
                <Text type="secondary">选择变量后会自动包含产出该变量的上游接口。</Text>
              </Card>
            ) : null}
            <Space wrap>
              <Button type="primary" loading={businessDebugLoading} onClick={sendBusinessDebugRequest}>发送调试请求</Button>
              <Text type="secondary">调试完成后会在本页展示请求、响应、提取变量和业务变量快照。</Text>
            </Space>
          </Space>
        ) : null}
        {businessDebugResult && (() => {
          const data = typeof businessDebugResult.data === "object" && businessDebugResult.data ? businessDebugResult.data : { raw: businessDebugResult.data };
          const steps = Array.isArray(data.steps) ? data.steps : [];
          const debugFailed = businessDebugResult.status >= 400 || data.success === false;
          const failedStepLines = steps
            .filter((step: any) => step?.success === false)
            .map((step: any) => `${step.interface || step.interface_id}: ${step.error_msg || step.error_type || "请求失败"}`);
          return (
            <Space direction="vertical" style={{ width: "100%" }} size={12}>
              <Alert
                type={debugFailed ? "error" : "success"}
                showIcon
                message={`状态: ${debugFailed ? "failed" : "done"} | 用户: ${data.user || "-"} | 时间: ${businessDebugResult.time}`}
                description={
                  <div>
                    <div>任务ID: {data.job_id || "-"}</div>
                    <div>任务状态: {data.status || (data.success === false ? "failed" : "done")}</div>
                    <div>调试接口: {data.debug_interface_id || "-"}</div>
                    <div>调试场景: {data.debug_scenario_id || "-"}</div>
                    <div>最终业务变量: {data.final_business_vars ? Object.keys(data.final_business_vars).join(", ") || "-" : "-"}</div>
                    {data.error ? <div>失败原因: {data.error}</div> : null}
                  </div>
                }
              />
              {failedStepLines.length ? (
                <Alert
                  type="error"
                  showIcon
                  message={`${failedStepLines.length} 个接口失败`}
                  description={failedStepLines.join("；")}
                />
              ) : null}
              {data.context ? (
                <Card size="small" title="变量上下文快照">
                  <AutoGrid minWidth={260}>
                    <Card size="small" title="业务层变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context.business || data.final_business_vars || {})}</pre>
                    </Card>
                  </AutoGrid>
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
        styles={{ body: { maxHeight: "72vh", overflowY: "auto" } }}
      >
        {controlDebugTarget ? (
          <Space direction="vertical" style={{ width: "100%", marginBottom: 12 }} size={8}>
            <Alert
              type="info"
              showIcon
              message={`调试接口: ${controlDebugTarget.name}`}
              description={`${controlDebugTarget.method} ${controlDebugTarget.path || "未配置路径"}；当前接口始终是最终目标。未选择上游时保持单接口调试。`}
            />
            {controlDebugContextScenarios.length ? (
              <Space direction="vertical" size={8} style={{ width: "100%" }}>
                {controlDebugContextScenarios.length > 1 ? (
                  <Select
                    style={{ width: "100%" }}
                    placeholder="选择依赖配置所在的控制层场景"
                    value={controlDebugContextScenario?.id}
                    options={controlDebugContextScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))}
                    onChange={(value) => {
                      setControlDebugScenarioId(value);
                      setControlDebugStepIndices([]);
                      setControlDebugVariableKeys([]);
                    }}
                  />
                ) : null}
                {controlDebugUpstreamOptions.length ? (
                  <Card size="small" title="上游接口（可选）" extra={<Text type="secondary">按所选场景顺序执行</Text>}>
                    <Checkbox.Group
                      style={{ display: "flex", flexDirection: "column", gap: 8 }}
                      options={controlDebugUpstreamOptions}
                      value={controlDebugStepIndices}
                      onChange={(value) => setControlDebugStepIndices(value as number[])}
                    />
                  </Card>
                ) : <Text type="secondary">当前场景中该接口前没有可执行的上游接口。</Text>}
                {controlDebugVariableOptions.length ? (
                  <Card size="small" title="依赖变量（可选）">
                    <Select
                      mode="multiple"
                      allowClear
                      style={{ width: "100%" }}
                      placeholder="选择需要由上游接口提取并传入当前接口的变量"
                      value={controlDebugVariableKeys}
                      options={controlDebugVariableOptions}
                      onChange={(value) => {
                        const selectedVariables = value as string[];
                        const producerIndices = selectedVariables
                          .map((item) => Number(item.slice(0, item.indexOf(":"))))
                          .filter((item) => Number.isInteger(item));
                        setControlDebugVariableKeys(selectedVariables);
                        setControlDebugStepIndices([...new Set([...controlDebugStepIndices, ...producerIndices])]);
                      }}
                    />
                    <Text type="secondary">选择变量后会自动包含产出该变量的接口及其传递依赖。</Text>
                  </Card>
                ) : null}
              </Space>
            ) : <Text type="secondary">未发现包含该接口的场景，可直接调试当前接口。</Text>}
            <Space wrap>
              <Button type="primary" loading={debugLoading} onClick={sendControlDebugRequest}>发送调试请求</Button>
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
                    {data.summary ? <div>结果: {data.summary}</div> : null}
                    {data.start?.job_id ? <div>任务号: {data.start.job_id}{data.timed_out ? "（仍在执行，可在 Agent 任务列表继续查看）" : ""}</div> : null}
                  </div>
                }
              />
              {Array.isArray(data.failed_steps) && data.failed_steps.length ? (
                <Alert
                  type="error"
                  showIcon
                  message={`${data.failed_steps.length} 个步骤失败`}
                  description={data.failed_steps.map((item: { alias: string; error: string }) => `${item.alias}: ${item.error}`).join("；")}
                />
              ) : null}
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
                  <AutoGrid minWidth={260}>
                    <Card size="small" title="CSV变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context?.csv || data.csv_vars || {})}</pre>
                    </Card>
                    <Card size="small" title="控制层变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context?.control || data.final_control_vars || data.final_vars || {})}</pre>
                    </Card>
                  </AutoGrid>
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
    </>
  );
}
