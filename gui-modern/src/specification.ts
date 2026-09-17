export type SpecificationProfileId = "sdp-1000" | "sdp-5000";
export type SpecificationState = "pass" | "fail" | "inconclusive" | "not_measured";
export type SpecificationConnectionMode = "request" | "hold_open";

export type SpecificationProfile = {
  id: SpecificationProfileId;
  name: string;
  onlineUsers: number;
  encryptedTrafficMinMbps: number;
  encryptedTrafficPressureMbps?: number;
  concurrentConnections: number;
  newConnectionsPerSec: number;
};

export type SpecificationConfig = {
  enabled: boolean;
  profileId: SpecificationProfileId;
  requireHoldOpen: boolean;
  minStableSec: number;
};

export type SpecificationEvidence = {
  source?: string;
  onlineUsers?: number;
  onlineStableSec?: number;
  encryptedTxMbps?: number;
  encryptedRxMbps?: number;
  maxBusinessConnections?: number;
  newConnectionsPerSecPeak?: number;
  newConnectionsPerSecAverage?: number;
  connectionMode?: SpecificationConnectionMode;
  connectionRateBasis?: string;
};

export type SpecificationMetricId = "online_users" | "encrypted_traffic" | "concurrent_connections" | "new_connections_per_sec";

export type SpecificationMetricResult = {
  id: SpecificationMetricId;
  metric: string;
  productLayer: string;
  specialty: string;
  target: number;
  targetText: string;
  actual?: number;
  actualText: string;
  pressureTarget?: number;
  pressureText?: string;
  pressureState?: SpecificationState;
  state: SpecificationState;
  source: string;
  explanation: string;
  limitation: string;
};

export type SpecificationAssessment = {
  enabled: boolean;
  profile: SpecificationProfile;
  state: SpecificationState;
  complianceRate: number | null;
  passedCount: number;
  failedCount: number;
  inconclusiveCount: number;
  notMeasuredCount: number;
  rows: SpecificationMetricResult[];
};

export const SPECIFICATION_PROFILES: Record<SpecificationProfileId, SpecificationProfile> = {
  "sdp-1000": {
    id: "sdp-1000",
    name: "规格一 · 1000 最大在线用户",
    onlineUsers: 1000,
    encryptedTrafficMinMbps: 600,
    concurrentConnections: 50000,
    newConnectionsPerSec: 780
  },
  "sdp-5000": {
    id: "sdp-5000",
    name: "规格二 · 5000 最大在线用户",
    onlineUsers: 5000,
    encryptedTrafficMinMbps: 800,
    encryptedTrafficPressureMbps: 2200,
    concurrentConnections: 100000,
    newConnectionsPerSec: 780
  }
};

export const DEFAULT_SPECIFICATION_CONFIG: SpecificationConfig = {
  enabled: true,
  profileId: "sdp-1000",
  requireHoldOpen: true,
  minStableSec: 60
};

export const SPECIFICATION_STATE_LABELS: Record<SpecificationState, string> = {
  pass: "达标",
  fail: "未达标",
  inconclusive: "无法判断",
  not_measured: "未测"
};

export function specificationProfile(id: SpecificationProfileId | string | undefined): SpecificationProfile {
  return SPECIFICATION_PROFILES[id === "sdp-5000" ? "sdp-5000" : "sdp-1000"];
}

function finiteNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function hasNumber(value: unknown): value is number {
  return finiteNumber(value) !== undefined;
}

function fixed(value: number | undefined, digits = 2): string {
  return value === undefined ? "-" : Number(value.toFixed(digits)).toString();
}

function stateForValue(actual: number | undefined, target: number): SpecificationState {
  if (actual === undefined) return "not_measured";
  return actual >= target ? "pass" : "fail";
}

function emptyAssessment(config: SpecificationConfig, profile: SpecificationProfile): SpecificationAssessment {
  return {
    enabled: config.enabled,
    profile,
    state: "not_measured",
    complianceRate: null,
    passedCount: 0,
    failedCount: 0,
    inconclusiveCount: 0,
    notMeasuredCount: 0,
    rows: []
  };
}

export function evaluateSpecification(config: SpecificationConfig, evidence: SpecificationEvidence): SpecificationAssessment {
  const profile = specificationProfile(config.profileId);
  if (!config.enabled) return emptyAssessment(config, profile);
  const source = evidence.source || "当前任务结果";
  const minStableSec = Math.max(1, Number(config.minStableSec) || 1);
  const tx = finiteNumber(evidence.encryptedTxMbps);
  const rx = finiteNumber(evidence.encryptedRxMbps);
  const directionalTraffic = tx === undefined && rx === undefined ? undefined : Math.max(tx || 0, rx || 0);
  const rows: SpecificationMetricResult[] = [];

  const onlineUsers = finiteNumber(evidence.onlineUsers);
  const onlineStableSec = finiteNumber(evidence.onlineStableSec);
  let onlineState = stateForValue(onlineUsers, profile.onlineUsers);
  let onlineExplanation = onlineState === "pass" ? "在线有效峰值达到目标。" : onlineState === "fail" ? "在线有效峰值低于目标。" : "本轮没有在线用户证据。";
  let onlineLimitation = "需要登录/策略成功、隧道 Ready，并在稳定窗口内保持在线。";
  if (onlineUsers !== undefined && onlineStableSec === undefined) {
    onlineState = "inconclusive";
    onlineExplanation = "已取得在线峰值，但没有稳定窗口时长证据。";
  } else if (onlineUsers !== undefined && onlineStableSec !== undefined && onlineStableSec < minStableSec) {
    onlineState = "inconclusive";
    onlineExplanation = `稳定窗口 ${fixed(onlineStableSec)}s 小于要求的 ${minStableSec}s。`;
  }
  rows.push({
    id: "online_users",
    metric: "最大在线用户数",
    productLayer: "控制层 + WireGuard",
    specialty: "客户端专项 / 真实业务场景",
    target: profile.onlineUsers,
    targetText: `>= ${profile.onlineUsers} 用户`,
    actual: onlineUsers,
    actualText: onlineUsers === undefined ? "未测" : `${fixed(onlineUsers, 0)} 用户`,
    state: onlineState,
    source,
    explanation: onlineExplanation,
    limitation: onlineLimitation
  });

  const trafficState = stateForValue(directionalTraffic, profile.encryptedTrafficMinMbps);
  rows.push({
    id: "encrypted_traffic",
    metric: "最大加密流量",
    productLayer: "WireGuard 数据面",
    specialty: "网络链路专项 / 业务访问专项",
    target: profile.encryptedTrafficMinMbps,
    targetText: `>= ${profile.encryptedTrafficMinMbps} Mbps`,
    actual: directionalTraffic,
    actualText: directionalTraffic === undefined ? "未测" : `${fixed(directionalTraffic)} Mbps（TX ${fixed(tx)} / RX ${fixed(rx)}）`,
    pressureTarget: profile.encryptedTrafficPressureMbps,
    pressureText: profile.encryptedTrafficPressureMbps ? `压力线 >= ${profile.encryptedTrafficPressureMbps} Mbps` : undefined,
    pressureState: profile.encryptedTrafficPressureMbps ? stateForValue(directionalTraffic, profile.encryptedTrafficPressureMbps) : undefined,
    state: trafficState,
    source,
    explanation: trafficState === "pass" ? "WireGuard 接口至少一个方向的峰值达到保证线。" : trafficState === "fail" ? "WireGuard 接口方向峰值低于保证线。" : "没有可用的 WireGuard 或 iperf3 吞吐证据。",
    limitation: "TX/RX 按方向展示，不把两个方向相加；如需双向聚合吞吐，应补充明确的双向测试证据。"
  });

  const connectionValue = finiteNumber(evidence.maxBusinessConnections);
  let connectionState = stateForValue(connectionValue, profile.concurrentConnections);
  let connectionExplanation = connectionState === "pass" ? "观测到的业务连接峰值达到目标。" : connectionState === "fail" ? "观测到的业务连接峰值低于目标。" : "没有业务连接峰值证据。";
  let connectionLimitation = "必须确认连接是经 WireGuard 转发的业务 TCP/TLS 连接。";
  if (connectionValue !== undefined && config.requireHoldOpen && evidence.connectionMode !== "hold_open") {
    connectionState = "inconclusive";
    connectionExplanation = "已有请求连接数据，但本轮不是 hold_open，不能证明连接保持能力。";
    connectionLimitation = "请使用 hold_open 模式；HTTP 请求数或短连接累计数不能替代最大并发保持连接数。";
  }
  rows.push({
    id: "concurrent_connections",
    metric: "最大并发连接数",
    productLayer: "业务层 TCP/TLS",
    specialty: "业务访问专项 / 真实业务场景",
    target: profile.concurrentConnections,
    targetText: `>= ${profile.concurrentConnections} 个`,
    actual: connectionValue,
    actualText: connectionValue === undefined ? "未测" : `${fixed(connectionValue, 0)} 个`,
    state: connectionState,
    source,
    explanation: connectionExplanation,
    limitation: connectionLimitation
  });

  const peakRate = finiteNumber(evidence.newConnectionsPerSecPeak);
  const averageRate = finiteNumber(evidence.newConnectionsPerSecAverage);
  let rateState = stateForValue(peakRate, profile.newConnectionsPerSec);
  let rateExplanation = rateState === "pass" ? "一秒时间桶峰值达到目标。" : rateState === "fail" ? "一秒时间桶峰值低于目标。" : averageRate !== undefined ? "只有平均建连速率，缺少严格一秒时间桶峰值。" : "没有新建连接速率证据。";
  let rateLimitation = "不能用 HTTP 请求 TPS 替代 TCP/TLS 新建连接速率。";
  if (peakRate === undefined && averageRate !== undefined) {
    rateState = "inconclusive";
    rateLimitation = "请升级执行端后重新执行，以获得 successful Dial 的一秒时间桶峰值。";
  }
  rows.push({
    id: "new_connections_per_sec",
    metric: "新建会话/连接速率",
    productLayer: "控制层 QUIC 或业务层 TCP/TLS",
    specialty: "控制器专项或业务访问专项",
    target: profile.newConnectionsPerSec,
    targetText: `>= ${profile.newConnectionsPerSec} 个/s`,
    actual: peakRate,
    actualText: peakRate === undefined ? (averageRate === undefined ? "未测" : `平均 ${fixed(averageRate)} 个/s`) : `${fixed(peakRate)} 个/s（峰值）`,
    state: rateState,
    source,
    explanation: rateExplanation,
    limitation: rateLimitation
  });

  const passedCount = rows.filter((row) => row.state === "pass").length;
  const failedCount = rows.filter((row) => row.state === "fail").length;
  const inconclusiveCount = rows.filter((row) => row.state === "inconclusive").length;
  const notMeasuredCount = rows.filter((row) => row.state === "not_measured").length;
  const evaluated = passedCount + failedCount;
  return {
    enabled: true,
    profile,
    state: failedCount > 0 ? "fail" : inconclusiveCount > 0 ? "inconclusive" : notMeasuredCount > 0 ? "not_measured" : "pass",
    complianceRate: evaluated > 0 ? passedCount / evaluated * 100 : null,
    passedCount,
    failedCount,
    inconclusiveCount,
    notMeasuredCount,
    rows
  };
}
