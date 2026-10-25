export type MonitoringSource = "prometheus" | "categraf" | "mixed";
export type MonitoringNodeSource = "prometheus" | "categraf";
export type MonitoringState = "disabled" | "validating" | "ready" | "collecting" | "finalizing" | "completed" | "partial" | "failed";

export interface MonitoringNodeConfig {
  node_id: string;
  display_name?: string;
  network_interface?: string;
  network_capacity_mbps?: number;
  /** Per-service-node collection mode. Older configurations inherit MonitoringConfig.source. */
  source?: MonitoringNodeSource;
  /** Agent where Categraf is deployed when this node uses Categraf Remote Write. */
  categraf_agent_id?: string;
  selector?: string;
  prometheus_url?: string;
  /** Optional per-Prometheus-endpoint authentication. Kept in memory only. */
  prometheus_bearer_token?: string;
  prometheus_insecure_tls?: boolean;
  label_name?: string;
  label_value?: string;
}

export interface MonitoringConfig {
  enabled: boolean;
  source: MonitoringSource;
  coordinatorAgentId: string;
  intervalSec: number;
  startDelaySec: number;
  baselineSec: number;
  tailSec: number;
  continueOnFailure: boolean;
  prometheusUrl: string;
  prometheusBearerToken?: string;
  prometheusInsecureTLS: boolean;
  categrafReceiverUrl: string;
  categrafTargetAgentIds: string[];
  categrafInstallDir: string;
  categrafCleanupOnStop: boolean;
  /** 允许把承担 Categraf 采集的 Agent 同时用作发压端（被测端机器同时发压/采集会互相干扰，默认关闭）。 */
  allowCollectorAsLoadAgent?: boolean;
  /** Service nodes selected for the next workload run. Empty means no run-time monitoring target is selected. */
  selectedNodeIds: string[];
  nodes: MonitoringNodeConfig[];
}

export interface MonitoringPoint { at: string; value: number | null; }
export interface MonitoringSeries { node_id: string; metric: string; unit: string; points: MonitoringPoint[]; }
export interface MonitoringGap { node_id?: string; metric?: string; at: string; reason: string; }
export interface MonitoringAlert { node_id: string; metric: string; threshold: number; value: number; at: string; }

export interface MonitoringSnapshot {
  monitor_run_id: string;
  test_run_id?: string;
  state: MonitoringState;
  source: MonitoringSource;
  interval_sec: number;
  started_at: string;
  finished_at?: string;
  last_sample_at?: string;
  coverage: { expected: number; reporting: number };
  nodes: MonitoringNodeConfig[];
  series: MonitoringSeries[];
  gaps: MonitoringGap[];
  alerts: MonitoringAlert[];
  error?: string;
  cursor?: string;
  /**
   * Set by the Agent when at least one series in this response was capped to
   * the newest 720 points (see monitoringSnapshotMaxPointsPerSeries). Diagnostic
   * only: the GUI folds each response into what it already holds, so a capped
   * first pull still renders normally and history keeps filling in through
   * incremental polls. The run's complete raw samples live on the Agent in
   * resource_summary.json.
   */
  truncated?: boolean;
}

export const DEFAULT_MONITORING_CONFIG: MonitoringConfig = {
  enabled: false,
  source: "prometheus",
  coordinatorAgentId: "",
  intervalSec: 10,
  startDelaySec: 0,
  baselineSec: 30,
  tailSec: 30,
  continueOnFailure: false,
  prometheusUrl: "",
  prometheusBearerToken: "",
  prometheusInsecureTLS: false,
  categrafReceiverUrl: "",
  categrafTargetAgentIds: [],
  categrafInstallDir: "",
  categrafCleanupOnStop: true,
  allowCollectorAsLoadAgent: false,
  selectedNodeIds: [],
  nodes: []
};
