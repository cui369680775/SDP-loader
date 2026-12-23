export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface InterfaceTemplate {
  id: string;
  name: string;
  method: HttpMethod;
  path: string;
  headers: Record<string, string>;
  bodyTemplate: string;
  extractors: Array<{ key: string; jsonPath: string }>;
}

export interface ScenarioStep {
  templateId: string;
  alias: string;
  dependsOn: string[];
  variableBindings: Array<{ from: string; to: string }>;
}

export interface ScenarioModel {
  id: string;
  name: string;
  steps: ScenarioStep[];
  flow?: RealBusinessFlowNode;
}

export type WireGuardKeyStrategy = "static" | "per_user" | "per_worker";
import type { LoadModel, LegacyLoadModel, LoadStage, UnifiedLoadPlan } from "./loadModel";
import type { MonitoringConfig } from "./monitoringTypes";
import type { WorkloadPlan } from "./workloadPlan";

// Legacy values remain readable for persisted configurations only. New writes use LoadModel.
export type LoadProfile = LoadModel | LegacyLoadModel;
export type ScenarioExecutionMode = "sequence" | "weighted_parallel";

export interface ThreeStagePhaseConfig {
  key: "warmup" | "steady" | "cooldown";
  name: string;
  concurrency: number;
  scenarioIds?: string[];
}

export interface RunConfig {
  host: string;
  port: number;
  publicKey: string;
  wireGuardKeyStrategy: WireGuardKeyStrategy;
  wireGuardPeerPublicKey: string;
  wireGuardEndpoint: string;
  csvPath: string;
  durationSec: number;
  concurrency: number;
  loadProfile: LoadProfile;
  scenarioExecutionMode?: ScenarioExecutionMode;
  warmupSec: number;
  steadySec: number;
  cooldownSec: number;
  threeStagePhases?: ThreeStagePhaseConfig[];
  stages?: LoadStage[];
  loadPlan?: UnifiedLoadPlan;
  stepStartConcurrency: number;
  stepMaxConcurrency: number;
  stepSize: number;
  stepDurationSec: number;
  timeoutSec: number;
  mode: "reuse_connection" | "new_connection";
  insecure: boolean;
  precheckEnabled: boolean;
  precheckTarget: number;
  precheckConcurrency: number;
  accessPolicyRps: number;
  /** 每个物理账号可派生的独立逻辑身份数；1 表示不复用账号。 */
  identityCloneLimit?: number;
  globalRps?: number;
  loginRps?: number;
  logoutRps?: number;
  refreshRps?: number;
  transientRetryAttempts?: number;
  transientRetryBackoffMs?: number;
  clientGuardMaxHeapMb?: number;
  clientGuardMaxGoroutines?: number;
  perWorkerTransport?: boolean;
  autoStopEnabled: boolean;
  maxErrorRatePercent: number;
  maxP95Ms: number;
  minSamplesForAutoStop: number;
  remoteEnabled: boolean;
  remoteUrl: string;
  remotePullSec: number;
  selectedAgentIds?: string[];
  agentWeights?: Record<string, number>;
  agentTokens?: Record<string, string>;
}

export interface TestEnvironmentConfig {
  /** 稳定标识；旧配置没有该字段，加载时会自动补齐。 */
  id?: string;
  name: string;
  controllerHost: string;
  controllerPort: number;
  /** 管理平台端口；铺底数据「取测试环境地址」按控制器主机 + 该端口拼接。 */
  adminPort: number;
  controllerScheme: "http" | "https";
  businessBaseUrl: string;
  gatewayHost: string;
  gatewayPort: number;
  csvPath: string;
  defaultUsername: string;
  defaultPassword: string;
  tlsInsecure: boolean;
  remoteEnabled: boolean;
  remotePullSec: number;
  variables: Record<string, string>;
}

export interface SeedDataConfig {
  enabled: boolean;
  executionMode: "local" | "agent";
  agentId: string;
  adminBaseUrl: string;
  authMode: "password" | "token";
  adminUsername: string;
  adminPassword: string;
  oauthBasic: string;
  loginRandomStr: string;
  loginCode: string;
  captchaToken: string;
  accessToken: string;
  cleanupBeforeCreate: boolean;
  cleanupDevices: boolean;
  createUserGroup: boolean;
  userGroupNamePrefix: string;
  deptId: string;
  userGroupId: string;
  userCount: number;
  usernamePrefix: string;
  userPassword: string;
  appCount: number;
  appNamePrefix: string;
  appTypes: Array<"l4" | "l7" | "l4_l7">;
  targetIp: string;
  targetDomain: string;
  targetPortStart: number;
  targetPortEnd: number;
  appCenterId: string;
  appLabelId: string;
  gatewayVip: string;
  appAccountUsername: string;
  appAccountPassword: string;
  bindAppAccount: boolean;
  authorizeApps: boolean;
  createToolApps: boolean;
  toolTargetIp: string;
  toolTargetIpMock: string;
  iperfAppPort: number;
  mockAppPort: number;
  authValidStart: string;
  authValidEnd: string;
}

export interface TunnelTestConfig {
  enabled: boolean;
  autoServerEnabled?: boolean;
  serverAgentId?: string;
  clientAgentIds?: string[];
  protocol: "tcp" | "udp";
  server: string;
  port: number;
  additionalServerPorts?: number[];
  durationSec: number;
  parallel: number;
  bandwidth: string;
  reverse: boolean;
  customArgs?: string;
  namespace?: string;
  authOverrideEnabled?: boolean;
  controllerHost?: string;
  controllerPort?: number;
  username?: string;
  password?: string;
}

export interface BusinessInterface {
  id: string;
  name: string;
  kind: "http" | "download" | "upload";
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  cookies?: Record<string, string>;
  body: string;
  content_type?: "json" | "form-urlencoded" | "text" | "none";
  timeoutSec?: number;
  validation?: {
    status_codes?: number[];
    contains?: string[];
    json_equals?: Record<string, string>;
  };
  audit?: boolean;
  audit_target_type?: "allowed" | "blocked";
  audit_expected?: string;
  extractors?: Array<{ name: string; from: "json" | "header" | "body"; path: string }>;
  upload?: {
    field_name?: string;
    file_path?: string;
    file_name?: string;
  };
  download?: {
    save_body?: boolean;
  };
}

export interface BusinessScenarioStep {
  interface_id: string;
  weight?: number;
  think_ms?: number;
  enabled?: boolean;
}

export interface BusinessScenario {
  id: string;
  name: string;
  mode: "sequence" | "weighted_random";
  weight: number;
  think_ms?: number;
  disabled?: boolean;
  steps: BusinessScenarioStep[];
  flow?: RealBusinessFlowNode;
}

export interface BusinessTestConfig {
  enabled: boolean;
  concurrency: number;
  durationSec: number;
  rps: number;
  loadProfile: LoadProfile;
  scenarioExecutionMode?: ScenarioExecutionMode;
  warmupSec: number;
  steadySec: number;
  cooldownSec: number;
  threeStagePhases?: ThreeStagePhaseConfig[];
  stages?: LoadStage[];
  loadPlan?: UnifiedLoadPlan;
  stepStartConcurrency: number;
  stepMaxConcurrency: number;
  stepSize: number;
  stepDurationSec: number;
  timeoutSec: number;
  insecureTLS: boolean;
  keepAlive: boolean;
  connectionMode?: "request" | "hold_open";
  failureSampleLimit: number;
  autoStopEnabled: boolean;
  maxErrorRatePercent: number;
  maxP95Ms: number;
  mockServerPort?: number;
  mockServerAgentId?: string;
  acceptancePoolSize?: number;
  acceptanceParticipantCount?: number;
  minSamplesForAutoStop: number;
  wireguardInterface: string;
  contextPath: string;
  contextContent?: string;
  contextUpdatedAt?: string;
  autoStartAfterControl?: boolean;
  selectedScenarioIds?: string[];
  scenarioOrder?: string[];
  interfaces: BusinessInterface[];
  scenarios: BusinessScenario[];
}

export interface CompositeScenarioConfig {
  enabled: boolean;
  profile: "login_storm" | "steady_online" | "mixed_lifecycle";
  virtualUsers: number;
  rampUpSec: number;
  durationSec: number;
  newUsersPerSec: number;
  tokenRefreshSec: number;
  heartbeatSec: number;
  appListRefreshSec: number;
  businessRpsPerUser: number;
  reconnectPercent: number;
  includeBusinessTraffic: boolean;
  includeTunnelMetrics: boolean;
  controlLifecycle: Array<{
    id: string;
    name: string;
    scenarioId: string;
    durationSec: number;
    concurrencyPercent: number;
    accessPolicyRps: number;
    enabled: boolean;
  }>;
  notes: string;
}

export type MixedJourneyType = "login_tunnel" | "login_business" | "login_business_logout";

export type RealBusinessActionType = "control" | "client" | "business" | "wait" | "cleanup" | "custom" | "system";
export type RealBusinessStepType = RealBusinessActionType;
export type RealBusinessLifecyclePhase = "init" | "online" | "business" | "cleanup";
export type RealBusinessRunMode = "once" | "wait_until" | "interval" | "continuous" | "on_exit" | "delay";
export type RealBusinessJourneyMode = "long_lived" | "transactional" | "hybrid";
export type RealBusinessBusinessMode = "once" | "continuous" | "interval";
export type RealBusinessFailurePolicy = "stop_user" | "continue" | "mark_failed_continue" | "retry_then_stop" | "retry_then_continue";
export type RealBusinessRetryBackoff = "fixed" | "linear" | "exponential";
export type RealBusinessLoadProfile = LoadModel | LegacyLoadModel;
export type RealBusinessMixMode = "fixed_concurrency" | "weighted" | "sequence" | "mixed";
export type RealBusinessUserState = "pending" | "initializing" | "ready" | "online" | "business_running" | "cleanup" | "done" | "failed";
export type RealBusinessObservationMode = "formal" | "sampled" | "debug";

export type RealBusinessStepAction =
  | "login"
  | "access_policy"
  | "app_list"
  | "refresh_token"
  | "logout"
  | "device_report"
  | "create_client"
  | "wait_ready"
  | "business_access"
  | "wait"
  | "cleanup_client"
  | "custom";

export interface RealBusinessJourneyConfig {
  schemaVersion: 1;
  controlScenarioId: string;
  client: {
    enabled: boolean;
    readyTimeoutSec: number;
  };
  business: {
    enabled: boolean;
    scenarioId: string;
    mode: RealBusinessBusinessMode;
    intervalSec: number;
  };
  onlineMaintenance: {
    refreshTokenEnabled: boolean;
    refreshTokenIntervalSec: number;
    appListEnabled: boolean;
    appListIntervalSec: number;
  };
  logoutEnabled: boolean;
}

export interface RealBusinessActionSchedule {
  intervalSec?: number;
  durationSec?: number;
  delaySec?: number;
  maxTimes?: number;
  waitTimeoutSec?: number;
  stopWhen?: "stage_end" | "journey_end" | "user_failed" | "manual";
}

export interface RealBusinessRetryPolicy {
  maxRetries: number;
  backoff: RealBusinessRetryBackoff;
  intervalSec: number;
}

export interface RealBusinessVariableBinding {
  from: string;
  to: string;
}

export interface RealBusinessScenarioStep {
  id: string;
  type: RealBusinessStepType;
  action: RealBusinessStepAction;
  name: string;
  enabled: boolean;
  phase?: RealBusinessLifecyclePhase;
  runMode?: RealBusinessRunMode;
  schedule?: RealBusinessActionSchedule;
  assetRef?: {
    kind: "control_interface" | "control_scenario" | "business_interface" | "business_scenario" | "client_action" | "system_action";
    id: string;
    name?: string;
  };
  inputVars?: string[];
  outputVars?: string[];
  variableBindings?: RealBusinessVariableBinding[];
  failurePolicy: RealBusinessFailurePolicy;
  retryPolicy?: RealBusinessRetryPolicy;
  config: {
    controlRefKind?: "interface" | "scenario";
    controlInterfaceId?: string;
    controlScenarioId?: string;
    businessRefKind?: "interface" | "scenario";
    businessInterfaceIds?: string[];
    businessScenarioIds?: string[];
    clientActionId?: string;
    durationSec?: number;
    intervalSec?: number;
    waitSec?: number;
  };
}

export type RealBusinessFlowNodeKind = "sequence" | "action" | "once" | "loop" | "random" | "condition" | "wait" | "cleanup";
export type RealBusinessFlowScope = "user" | "client" | "job";

export interface RealBusinessFlowLoop {
  count?: number;
  durationSec?: number;
  stopWhen?: "stage_end" | "journey_end" | "user_failed" | "manual";
  maxIterations?: number;
}

export interface RealBusinessFlowBranch {
  id: string;
  weight: number;
  children: RealBusinessFlowNode[];
}

export interface RealBusinessFlowNode {
  id: string;
  name: string;
  kind: RealBusinessFlowNodeKind;
  enabled: boolean;
  scope?: RealBusinessFlowScope;
  // Real-business nodes store a journey action; controller/business nodes reference an interface ID.
  action?: RealBusinessScenarioStep | { interface_id: string };
  loop?: RealBusinessFlowLoop;
  children?: RealBusinessFlowNode[];
  branches?: RealBusinessFlowBranch[];
  elseChildren?: RealBusinessFlowNode[];
  condition?: string;
  waitSec?: number;
}

export interface RealBusinessScenario {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  mode?: RealBusinessJourneyMode;
  steps: RealBusinessScenarioStep[];
  // New real-business scenarios use this compact journey model. flow/steps
  // remain readable for legacy configurations and are compiled at the edge.
  journey?: RealBusinessJourneyConfig;
  flow?: RealBusinessFlowNode;
}

export interface RealBusinessLoadAssignment {
  scenarioId: string;
  concurrency: number;
  weight: number;
  enabled: boolean;
}

export interface RealBusinessStage {
  id: string;
  name: string;
  durationSec: number;
  concurrency: number;
  assignments: RealBusinessLoadAssignment[];
}

export interface RealBusinessLoadPlan {
  profile: RealBusinessLoadProfile;
  mixMode: RealBusinessMixMode;
  totalConcurrency: number;
  rampUpSec: number;
  durationSec: number;
  stepStartConcurrency: number;
  stepMaxConcurrency: number;
  stepSize: number;
  stepDurationSec: number;
  stages: RealBusinessStage[];
  assignments: RealBusinessLoadAssignment[];
  refillTransactionalUsers: boolean;
  keepLongLivedUsers: boolean;
}

export interface RealBusinessMetricThresholds {
  minJourneySuccessRatePercent: number;
  minReadyRatePercent: number;
  minRefreshSuccessRatePercent: number;
  minBusinessSuccessRatePercent: number;
  maxActionP95Ms: number;
  maxBusinessP95Ms: number;
  maxErrorRatePercent: number;
}

export interface RealBusinessMetricModel {
  userStates: Record<RealBusinessUserState, number>;
  journeyMetrics: Array<{ journeyId: string; name: string; active: number; completed: number; failed: number; successRate: number; avgMs: number; p95Ms: number; p99Ms: number }>;
  actionMetrics: Array<{ actionId: string; name: string; type: RealBusinessActionType; samples: number; success: number; fail: number; rps: number; avgMs: number; p95Ms: number; p99Ms: number }>;
}

export interface ReadyDiagnosticsSummary {
  mode: RealBusinessObservationMode;
  total_ok: number;
  total_fail: number;
  reason_top: Array<{ stage: string; reason: string; count: number }>;
  samples?: Array<Record<string, unknown>>;
  credibility: {
    level: "trusted" | "review" | "untrusted";
    primary_domain: string;
    reasons: string[];
  };
}

export interface RealBusinessScenarioMetric {
  scenarioId: string;
  scenarioName: string;
  scenarioTps: number;
  completed: number;
  success: number;
  failed: number;
  successRate: number;
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
}

export interface RealBusinessConfig {
  enabled: boolean;
  activeScenarioId: string;
  observationMode: RealBusinessObservationMode;
  loadMode: "fixed" | "weighted" | "staircase" | "staged";
  scenarioAllocationMode?: "concurrency" | "weight";
  totalConcurrency: number;
  rampUpSec: number;
  steadySec: number;
  timeoutSec: number;
  businessRpsMode: "total" | "per_user";
  businessRps: number;
  keepAlive: boolean;
  failureSampleLimit: number;
  readyPreflightUsers: number;
  cleanupPolicy: "always" | "on_success" | "manual";
  assignments: RealBusinessLoadAssignment[];
  stages: RealBusinessStage[];
  scenarios: RealBusinessScenario[];
  loadPlan?: RealBusinessLoadPlan;
  unifiedLoadPlan?: UnifiedLoadPlan;
  thresholds?: RealBusinessMetricThresholds;
  metricModel?: RealBusinessMetricModel;
}

export interface MixedScenarioConfig {
  enabled: boolean;
  onlineUsers?: number;
  activeUsers?: number;
  refreshIntervalSec?: number;
  journeyType: MixedJourneyType;
  concurrency: number;
  rampUpSec: number;
  steadySec: number;
  timeoutSec: number;
  selectedAgentIds: string[];
  agentWeights: Record<string, number>;
  maxClientsPerAgent: number;
  deviceReportEnabled: boolean;
  appListPollEnabled: boolean;
  appListPollIntervalSec: number;
  refreshTokenEnabled: boolean;
  refreshTokenIntervalSec: number;
  tunnelReadyMode: "config_only" | "handshake" | "business_probe";
  businessEnabled: boolean;
  businessScenarioIds: string[];
  businessRpsMode: "total" | "per_user";
  businessRps: number;
  businessDurationSec: number;
  keepAlive: boolean;
  failureSampleLimit: number;
  logoutEnabled: boolean;
  cleanupPolicy: "always" | "on_success" | "manual";
  autoStopEnabled: boolean;
  thresholds: {
    maxLoginErrorRate: number;
    maxPolicyErrorRate: number;
    maxTunnelErrorRate: number;
    maxBusinessErrorRate: number;
    maxRefreshErrorRate: number;
    maxLogoutErrorRate: number;
    maxLoginP95Ms: number;
    maxTunnelReadyP95Ms: number;
    maxBusinessP95Ms: number;
  };
}

export interface WireGuardClientSimConfig {
  enabled: boolean;
  mode: "existing_tunnel" | "bind_ip_pool" | "namespace_validation" | "managed_namespace";
  clientCount: number;
  executionClientCount: number;
  /** By default every configured execution client sends business requests in each load phase. */
  businessFullCoverage?: boolean;
  businessExecutionMode?: "continuous" | "interval";
  businessIntervalSec?: number;
  businessDurationSec?: number;
  /** 单个客户端创建节点内，同时验证的客户端数量上限。 */
  businessClientParallelism?: number;
  tokenRefreshSec?: number;
	capacityEnabled?: boolean;
	capacityInitialClients?: number;
	capacityStepClients?: number;
	capacityHoldSec?: number;
	capacityMinReadyRate?: number;
	capacityMaxFailureRate?: number;
	weakNetworkEnabled?: boolean;
	weakNetworkRatio?: number;
	weakNetworkDelayMs?: number;
	weakNetworkJitterMs?: number;
	weakNetworkLossPercent?: number;
	weakNetworkRateKbps?: number;
  namespacePrefix: string;
  sourceIpPool: string;
  wireguardInterfacePrefix: string;
  businessProbeUrl: string;
  cleanupPolicy: "always" | "on_success" | "manual";
  notes: string;
  selectedAgentIds?: string[];
  agentWeights?: Record<string, number>;
  businessScenarioIds?: string[];
	/** Independent business-access configuration used only by the client pool. */
	clientBusiness?: BusinessTestConfig;
  /** 客户端业务执行模式：validation(连通性与策略验收) | load(真实多客户端压测) */
  businessRunMode?: "validation" | "load";
  /** 验收模式：正向放行探测 URL（期望访问成功，如 http://oa.internal/api/ping） */
  probeAllowedUrl?: string;
  /** 验收模式：反向阻断探测 URL（期望拦截/403/拒绝，如 http://forbidden.internal/） */
  probeBlockedUrl?: string;
  /** 验收模式：探测超时时间（秒，默认 3s） */
  probeTimeoutSec?: number;
  /** 压测模式：持续压测时长（秒，默认 60s） */
  loadDurationSec?: number;
  /** 压测模式：目标总 RPS（默认 0，即全速并发或按并发控制） */
  loadTargetRps?: number;
  /** 每个 namespace 在一次业务验证中执行的访问轮次。 */
  businessValidationRounds?: number;
  /** 客户端专项用于生成 WireGuard 上下文的控制器场景 ID。 */
  contextControlScenarioId?: string;
  /** 客户端池资产 TTL（小时）。到期后 Agent 后台自动回收，复用时续期。默认 2 小时。 */
  poolTTLHours?: number;
  /** Legacy persisted field. Client lifecycle execution no longer reads a load plan. */
  unifiedLoadPlan?: UnifiedLoadPlan;
}

export interface ResultRow {
  key: string;
  label: string;
  samples: number;
  success: number;
  fail: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  stddev: number;
  errorRate: number;
  tps: number;
  p95: number;
  p99: number;
  latencyPercentilesHidden?: boolean;
  // 步骤级成功样本直方图：聚合成场景/总体行时用直方图合并重算分位数，
  // 而不是对分位数做（数学上不成立的）加权平均。
  histogramSuccess?: import("./loadModel").LatencyHistogram;
}

export interface TrendPoint {
  at: string;
  phase?: string;
  concurrency?: number;
  samples: number;
  success: number;
  fail: number;
  tps: number;
  avgMs: number;
  p95: number;
  p99: number;
}

export interface AppModel {
  language: "zh" | "en";
  goal: string;
  seedData: SeedDataConfig;
  environment: TestEnvironmentConfig;
  /** 全部测试环境；environment 始终是当前生效的那一条。 */
  environments?: TestEnvironmentConfig[];
  activeEnvironmentId?: string;
  templates: InterfaceTemplate[];
  scenarios: ScenarioModel[];
  activeScenarioId: string;
  run: RunConfig;
  tunnel: TunnelTestConfig;
  business: BusinessTestConfig;
  composite: CompositeScenarioConfig;
  realBusiness: RealBusinessConfig;
  mixedScenario: MixedScenarioConfig;
  wireguardClientSim: WireGuardClientSimConfig;
  monitoring: MonitoringConfig;
  specification: import("./specification").SpecificationConfig;
  workloadPlan?: WorkloadPlan;
  workloadMigrationWarnings?: string[];
}

export type { AgentAllocation, AgentPlan, AgentPlanRequest, ErrorStats, LatencyHistogram, LatencyStats, LoadGoal, LoadModel, LoadStage, ResultDimensions, ResultNode, ResultNodeLevel, ResultSeries, TelemetryPolicy, TpsConstraint, UnifiedLoadPlan, UnifiedLoadStage } from './loadModel';
