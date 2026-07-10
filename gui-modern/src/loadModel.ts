export type LoadModel = "fixed" | "staged" | "capacity_search" | "spike" | "soak" | "mix";

export type LoadGoal =
  | { kind: "concurrency"; target: number; unit: "user" | "client" | "worker" | "journey" }
  | { kind: "bandwidth"; targetMbps?: number; protocol: "tcp" | "udp" };

export type LoadStage = {
  id: string;
  name: string;
  durationSec: number;
  target: LoadGoal;
};

export type TpsConstraint = {
  enabled: boolean;
  scope: "overall" | "scenario" | "interface" | "business_app" | "business_service";
  targetId?: string;
  targetTps: number;
};

export type TelemetryPolicy = {
  summaryIntervalSec: number;
  logTailIntervalSec: number;
  maxLogBytesPerPoll: number;
  maxLogBytesPerAgent: number;
  includeDebugLogs: boolean;
  includeTimelineSamples: boolean;
  adaptiveBackoff: boolean;
};

export const DEFAULT_TELEMETRY_POLICY: TelemetryPolicy = {
  summaryIntervalSec: 5,
  logTailIntervalSec: 10,
  maxLogBytesPerPoll: 64 * 1024,
  maxLogBytesPerAgent: 2 * 1024 * 1024,
  includeDebugLogs: false,
  includeTimelineSamples: false,
  adaptiveBackoff: true
};

export type AgentPlan = {
  mode: "local" | "single_agent" | "multi_agent";
  allocationMode: "weighted" | "absolute";
  agents: AgentAllocation[];
  failurePolicy: "fail_fast" | "continue_partial" | "rebalance";
  telemetry: TelemetryPolicy;
};

export type AgentAllocation = {
  agentId: string;
  weight?: number;
  absoluteTarget?: number;
  maxTarget?: number;
};

export type LatencyStats = {
  basis: "successful_samples" | "all_timed_samples";
  samples: number;
  avgMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
};

export type LatencyHistogram = {
  unit: "ms";
  buckets: Array<{ le: number; count: number }>;
  overflowCount: number;
};

export type ErrorStats = {
  timeout: number;
  connect: number;
  protocol: number;
  assertion: number;
  other: number;
};

export type ResultNodeLevel =
  | "overall"
  | "agent"
  | "stage"
  | "scenario"
  | "interface"
  | "business_app"
  | "business_service"
  | "client_pool"
  | "journey"
  | "action"
  | "link";

export type ResultDimensions = {
  agentId?: string;
  stageId?: string;
  scenarioId?: string;
  interfaceId?: string;
  businessAppId?: string;
  businessServiceId?: string;
};

export type ResultNode = {
  id: string;
  name: string;
  level: ResultNodeLevel;
  parentId?: string;
  samples: number;
  success: number;
  fail: number;
  actualTps?: number;
  successRate: number;
  latency: {
    success: LatencyStats;
    allTimed: LatencyStats;
  };
  latencyHistogram?: {
    success?: LatencyHistogram;
    allTimed?: LatencyHistogram;
  };
  errors: ErrorStats;
  dimensions: ResultDimensions;
  warnings?: string[];
};

export type ResultTrendPoint = {
  at: string;
  elapsedSec: number;
  activeConcurrency?: number;
  tps?: number;
  successTps?: number;
  failTps?: number;
  avgMs?: number;
  p95Ms?: number;
  p99Ms?: number;
  errorRate?: number;
};

export type ResultSeries = {
  intervalSec: number;
  points: ResultTrendPoint[];
};

