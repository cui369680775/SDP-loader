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
}

export type WireGuardKeyStrategy = "static" | "per_user" | "per_worker";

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
  timeoutSec: number;
  mode: "reuse_connection" | "new_connection";
  insecure: boolean;
  precheckEnabled: boolean;
  precheckTarget: number;
  precheckConcurrency: number;
  accessPolicyRps: number;
  remoteEnabled: boolean;
  remoteUrl: string;
  remotePullSec: number;
  selectedAgentIds?: string[];
  agentWeights?: Record<string, number>;
  agentTokens?: Record<string, string>;
}

export interface TestEnvironmentConfig {
  name: string;
  controllerHost: string;
  controllerPort: number;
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

export interface TunnelTestConfig {
  enabled: boolean;
  autoServerEnabled?: boolean;
  serverAgentId?: string;
  protocol: "tcp" | "udp";
  server: string;
  port: number;
  durationSec: number;
  parallel: number;
  bandwidth: string;
  reverse: boolean;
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
  timeoutSec?: number;
  validation?: {
    status_codes?: number[];
    contains?: string[];
    json_equals?: Record<string, string>;
  };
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
}

export interface BusinessTestConfig {
  enabled: boolean;
  concurrency: number;
  durationSec: number;
  rps: number;
  timeoutSec: number;
  insecureTLS: boolean;
  keepAlive: boolean;
  failureSampleLimit: number;
  wireguardInterface: string;
  contextPath: string;
  contextContent?: string;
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

export interface WireGuardClientSimConfig {
  enabled: boolean;
  mode: "existing_tunnel" | "bind_ip_pool" | "namespace_validation" | "managed_namespace";
  clientCount: number;
  namespacePrefix: string;
  sourceIpPool: string;
  wireguardInterfacePrefix: string;
  businessProbeUrl: string;
  cleanupPolicy: "always" | "on_success" | "manual";
  notes: string;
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
}

export interface AppModel {
  language: "zh" | "en";
  goal: string;
  environment: TestEnvironmentConfig;
  templates: InterfaceTemplate[];
  scenarios: ScenarioModel[];
  activeScenarioId: string;
  run: RunConfig;
  tunnel: TunnelTestConfig;
  business: BusinessTestConfig;
  composite: CompositeScenarioConfig;
  wireguardClientSim: WireGuardClientSimConfig;
}
