export type TunnelAcceptancePhase = "idle" | "starting" | "running" | "done" | "failed" | "stopped";

export type AcceptanceState = "not_measured" | "running" | "pass" | "fail" | "inconclusive";
export type CapacityAcceptanceMetric = "online_users" | "concurrent_connections" | "new_connections";

// Offered load must exceed the guarantee line; otherwise timer jitter alone
// makes a healthy receiver fail while the generator is capped at that line.
export function newConnectionOfferCps(target: number): number {
  return Math.ceil(Math.max(1, Number(target) || 1) * 1.25);
}

export function isReusableWireGuardPool(pool: { alive_clients?: unknown; ready_clients?: unknown; expired?: boolean; namespace_prefix?: unknown }): boolean {
  return !pool.expired && Number(pool.alive_clients || 0) > 0 && Number(pool.ready_clients || 0) > 0 && Boolean(String(pool.namespace_prefix || "").trim());
}

export function isUnreadyWireGuardPool(pool: { alive_clients?: unknown; ready_clients?: unknown; expired?: boolean; clients_job_id?: unknown }): boolean {
  return !pool.expired && Number(pool.alive_clients || 0) > 0 && Number(pool.ready_clients || 0) <= 0 && Boolean(String(pool.clients_job_id || "").trim());
}

/** A dead or unready pool can leave a stale gateway peer/address mapping. */
export function isStaleWireGuardPool(pool: { alive_clients?: unknown; ready_clients?: unknown; expired?: boolean; clients_job_id?: unknown }): boolean {
  return Boolean(String(pool.clients_job_id || "").trim()) && (Boolean(pool.expired) || Number(pool.alive_clients || 0) <= 0 || Number(pool.ready_clients || 0) <= 0);
}

export function readyWireGuardNamespace(status: unknown): string | undefined {
  if (!status || typeof status !== "object") return undefined;
  const healthClients = (status as { summary?: { health_clients?: unknown } }).summary?.health_clients;
  if (!Array.isArray(healthClients)) return undefined;
  const readyClient = healthClients.find((client) => {
    if (!client || typeof client !== "object") return false;
    const row = client as { ready?: unknown; namespace?: unknown };
    return row.ready === true && Boolean(String(row.namespace || "").trim());
  }) as { namespace?: unknown } | undefined;
  return readyClient ? String(readyClient.namespace).trim() : undefined;
}

export function wireGuardNamespaceFromStatus(status: unknown): string | undefined {
  if (!status || typeof status !== "object") return undefined;
  const healthClients = (status as { summary?: { health_clients?: unknown } }).summary?.health_clients;
  if (!Array.isArray(healthClients)) return undefined;
  const client = healthClients.find((row) => {
    if (!row || typeof row !== "object") return false;
    const item = row as { namespace?: unknown; namespace_exists?: unknown; interface_exists?: unknown; peer_configured?: unknown };
    return Boolean(String(item.namespace || "").trim()) && item.namespace_exists !== false && item.interface_exists !== false && item.peer_configured !== false;
  }) as { namespace?: unknown } | undefined;
  return client ? String(client.namespace).trim() : undefined;
}

export function hasUdpReceiverProof(clientLog: unknown): boolean {
  if (typeof clientLog !== "string") return false;
  for (const line of clientLog.split(/\r?\n/).reverse()) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as { event?: string; data?: { sum_received?: { bits_per_second?: unknown; packets?: unknown } } };
      if (event.event !== "end" || !event.data?.sum_received) continue;
      return Number(event.data.sum_received.bits_per_second) > 0 && Number(event.data.sum_received.packets) > 0;
    } catch {
      continue;
    }
  }
  return false;
}

export function tunnelServerStatusMatchesPort(status: unknown, port: number, bindAddress = ""): boolean {
  if (!status || typeof status !== "object" || !Number.isInteger(port) || port <= 0) return false;
  const value = status as { status?: unknown; command?: unknown };
  if (String(value.status || "").toLowerCase() !== "running" || typeof value.command !== "string") return false;
  if (bindAddress.trim()) {
    const binding = value.command.match(/(?:^|\s)(?:-B|--bind)(?:=|\s+)([^\s]+)(?=\s|$)/);
    if (binding?.[1] !== bindAddress.trim()) return false;
  }
  const matches = value.command.matchAll(/(?:^|\s)(?:-p|--port)(?:=|\s+)(\d+)(?=\s|$)/g);
  for (const match of matches) {
    if (Number(match[1]) === port) return true;
  }
  return false;
}

export function runningTunnelServerJobIds(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const jobs = (payload as { jobs?: unknown }).jobs;
  if (!Array.isArray(jobs)) return [];
  return jobs.flatMap((job) => {
    if (!job || typeof job !== "object") return [];
    const row = job as { job_id?: unknown; status?: unknown };
    const jobId = String(row.job_id || "").trim();
    return jobId.startsWith("tunnel-server-") && String(row.status || "").toLowerCase() === "running" ? [jobId] : [];
  });
}

export type CapacityAcceptanceResult = {
  state: AcceptanceState;
  target: number;
  actual?: number;
  unit: "users" | "connections" | "connections/s";
  explanation: string;
};

export type TunnelAcceptanceRow = {
  jobId?: string;
  sentMbps?: unknown;
  receivedMbps?: unknown;
  status?: unknown;
  final?: boolean;
  error?: unknown;
};

export type TunnelAcceptanceResult = {
	state: AcceptanceState;
  targetMbps: number;
  actualMbps?: number;
  txMbps?: number;
  rxMbps?: number;
  measurement?: "delivered" | "offered";
  explanation: string;
};

export type TunnelPeakProbeDecision = {
  state: "continue" | "complete" | "inconclusive";
  nextTargetMbps?: number;
  verifiedMbps?: number;
  explanation: string;
};

function finiteNumber(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function holdOpenPeak(rawWindows: unknown): number | undefined {
  if (!Array.isArray(rawWindows)) return undefined;
  const events = new Map<number, number>();
  let validWindowCount = 0;
  rawWindows.forEach((rawWindow) => {
    if (!rawWindow || typeof rawWindow !== "object") return;
    const window = rawWindow as Record<string, unknown>;
    const started = finiteNumber(window.started_at_unix_ms);
    const ended = finiteNumber(window.ended_at_unix_ms);
    const connections = finiteNumber(window.connections);
    if (started === undefined || ended === undefined || connections === undefined || started <= 0 || ended <= started || connections <= 0) return;
    validWindowCount += 1;
    events.set(started, (events.get(started) || 0) + connections);
    events.set(ended, (events.get(ended) || 0) - connections);
  });
  if (!validWindowCount) return undefined;
  let active = 0;
  let peak = 0;
  [...events.keys()].sort((left, right) => left - right).forEach((at) => {
    active += events.get(at) || 0;
    peak = Math.max(peak, active);
  });
  return peak;
}

function successfulDialBuckets(capacity: any): Array<{ second: number; value: number }> {
  const rawBuckets = capacity?.new_business_connections_per_sec_buckets;
  if (!rawBuckets || typeof rawBuckets !== "object" || Array.isArray(rawBuckets)) return [];
  return Object.entries(rawBuckets)
    .map(([second, value]) => ({ second: Number(second), value: finiteNumber(value) }))
    .filter((item): item is { second: number; value: number } => Number.isFinite(item.second) && item.value !== undefined && item.value >= 0)
    .sort((left, right) => left.second - right.second);
}

// 一秒桶只记录"该秒有成功建连"，空秒不入图。因此仅取中位数会让两次孤立爆发
// 冒充稳态：桶 {1:1295, 500:1295} 的中位数是 1295/s，而窗口内真实平均只有
// 2590/500 ≈ 5.2/s。要形成验收结论，证据必须同时满足"样本足够"和"覆盖连续"。
export const minSteadyDialBuckets = 5;
export const minDialBucketCoverage = 0.5;

// RBAC 只放行 iperf3=10021、mock=10022 这一对端口，其它端口在回程会被 DROP，
// iperf3 表现为 "unable to receive cookie at server"，看起来像隧道故障。
// 这两个常量必须与 internal/contract 的 IperfPort/MockPort 一致。
export const CONTRACT_IPERF_PORT = 10021;
export const CONTRACT_MOCK_PORT = 10022;

// 吞吐压测（iperf3 -s）与新建连接验收（Mock 服务）跑在同一个 Agent 上，
// 两端口相同会让后启动的一方绑定失败，或让前者的存活探测误判后者已就绪。
export type AcceptanceServicePorts = {
  iperfPort: number;
  mockPort: number;
  conflict: boolean;
  /**
   * 端口是否落在 RBAC 契约上（10021/10022）。
   * 注意 conflict 只说明"两个端口不撞车"，不说明端口正确：
   * 10022/10027 既不冲突也都错，历史上正是这样放行的。
   */
  contractCompliant: boolean;
  /** 给界面直接展示的问题描述；合规时为空数组。 */
  problems: string[];
};

export function acceptanceServicePorts(tunnelPort: number, mockPort: number): AcceptanceServicePorts {
  const iperfPort = Number(tunnelPort) || 0;
  const activeMockPort = Number(mockPort) || 0;
  const problems: string[] = [];
  if (iperfPort > 0 && activeMockPort > 0) {
    if (iperfPort !== CONTRACT_IPERF_PORT) {
      problems.push(`iperf3 端口应为 ${CONTRACT_IPERF_PORT}（RBAC 仅放行 ${CONTRACT_IPERF_PORT}/${CONTRACT_MOCK_PORT}），当前为 ${iperfPort}`);
    }
    if (activeMockPort !== CONTRACT_MOCK_PORT) {
      problems.push(`Mock 端口应为 ${CONTRACT_MOCK_PORT}（RBAC 仅放行 ${CONTRACT_IPERF_PORT}/${CONTRACT_MOCK_PORT}），当前为 ${activeMockPort}`);
    }
  }
  return {
    iperfPort,
    mockPort: activeMockPort,
    conflict: iperfPort > 0 && iperfPort === activeMockPort,
    // 端口未填时不判定为合规，由调用方决定是"待填"还是"拒绝"。
    contractCompliant: problems.length === 0 && iperfPort > 0 && activeMockPort > 0,
    problems
  };
}

/**
 * 严格契约闸门：验收执行/CI/MCP 使用。
 * 与 acceptanceServicePorts 的区别是"必须给出明确答案"，端口未填也算不通过。
 */
export function assertAcceptanceServicePorts(tunnelPort: number, mockPort: number): AcceptanceServicePorts {
  const ports = acceptanceServicePorts(tunnelPort, mockPort);
  if (ports.iperfPort <= 0 || ports.mockPort <= 0) {
    return {
      ...ports,
      contractCompliant: false,
      problems: [...ports.problems, "iperf3 与 Mock 端口都必须填写后才能执行验收"]
    };
  }
  if (ports.conflict) {
    return {
      ...ports,
      contractCompliant: false,
      problems: [...ports.problems, `iperf3 与 Mock 不能使用同一端口 ${ports.iperfPort}`]
    };
  }
  return ports;
}

export type DialRateEvidence = {
  rate?: number;
  rejection?: string;
  bucketCount: number;
  coverage: number;
};

// 验收看稳态一秒桶，而不是启动瞬间的最高一秒。只有一两秒样本时，这一秒本身就是全部证据。
export function sustainedSuccessfulDialRate(buckets: Array<{ second: number; value: number }>): DialRateEvidence {
  if (!buckets.length) {
    return { rejection: "任务没有返回任何成功建连的一秒桶，无法判断。", bucketCount: 0, coverage: 0 };
  }
  const steady = buckets.length > 4 ? buckets.slice(1, -1) : buckets;
  if (steady.length < minSteadyDialBuckets) {
    return {
      rejection: `稳态一秒桶只有 ${steady.length} 个，少于 ${minSteadyDialBuckets} 个，不足以代表稳态新建速率。`,
      bucketCount: steady.length,
      coverage: 1
    };
  }
  const spanSeconds = steady[steady.length - 1].second - steady[0].second + 1;
  const coverage = spanSeconds > 0 ? steady.length / spanSeconds : 1;
  if (coverage < minDialBucketCoverage) {
    return {
      rejection: `成功建连只覆盖了 ${steady.length}/${spanSeconds} 秒（覆盖率 ${(coverage * 100).toFixed(0)}%），其余时段无建连，不能按稳态速率判定。`,
      bucketCount: steady.length,
      coverage
    };
  }
  const values = [...steady.map((item) => item.value)].sort((left, right) => left - right);
  return { rate: values[Math.floor((values.length - 1) / 2)], bucketCount: steady.length, coverage };
}

function terminalCapacityState(input: { target: number; actual?: number; phase: string; unit: CapacityAcceptanceResult["unit"]; measured: boolean; valid: boolean; validExplanation: string; passExplanation: string; failExplanation: string }): CapacityAcceptanceResult {
  const target = Math.max(1, Number(input.target) || 1);
  if (input.phase === "idle") return { state: "not_measured", target, unit: input.unit, explanation: "尚未执行该验收任务。" };
  if (["starting", "running", "stopping"].includes(input.phase)) return { state: "running", target, actual: input.actual, unit: input.unit, explanation: "正在执行，完成后输出验收结论。" };
  if (["failed", "stopped"].includes(input.phase)) return { state: "inconclusive", target, actual: input.actual, unit: input.unit, explanation: "任务未完整成功结束，不能据此形成验收结论。" };
  if (!input.measured || input.actual === undefined || !input.valid) return { state: "inconclusive", target, actual: input.actual, unit: input.unit, explanation: input.validExplanation };
  return input.actual >= target
    ? { state: "pass", target, actual: input.actual, unit: input.unit, explanation: input.passExplanation }
    : { state: "fail", target, actual: input.actual, unit: input.unit, explanation: input.failExplanation };
}

// ---- Agent 资源闸门 ----
// 隧道吞吐的"旋钮"（发送侧报价 Mbps）与"答案"（接收侧交付 Mbps）是分离的，
// 所以能安全地二分逼近峰值。其余三项验收的旋钮本身就是 Agent 的资源预算：
// 目标值一旦逼近 Agent 自己的容量上限，失败就无法归因给被测节点（AGENTS.md：
// Agent 资源耗尽不得算到 SDP 节点头上）。
//
// 参与压测的多个 Agent 容量是相加的（用户分散在各台机器上），所以门槛用
// suggested 之和而不是最小值——否则 N 台各报 2000 时任何 ≥2000 的目标都会被
// 闸住，真正的 fail 反而拿不到。/health 的容量用空请求算，headroom 就等于
// suggested，因此这里必须拿"本档目标 vs 建议容量之和"自行判定，不能只看 headroom。
//
// 闸门是"收紧"而非"放宽"：没有 Agent 快照时行为完全不变，已有测试里无快照的
// fail 仍然是 fail；也绝不把 pass 改写成别的状态。只有在 Agent 自证触顶时，
// 才把 fail 降级为 inconclusive。
export type AgentValiditySnapshot = {
  status?: string;
  suggested_max_online_users?: number;
  headroom_users?: number;
  requested_online_users?: number;
  reasons?: string[];
};

export type AgentResourceGate = {
  exhausted: boolean;
  suggested?: number;
  headroom?: number;
  reasons: string[];
  explanation: string;
};

export function agentResourceGate(
  snapshot?: AgentValiditySnapshot | AgentValiditySnapshot[] | null,
  target?: number,
  weights?: number[]
): AgentResourceGate {
  const snapshots = (Array.isArray(snapshot) ? snapshot : snapshot ? [snapshot] : [])
    .filter((item): item is AgentValiditySnapshot => Boolean(item));
  if (!snapshots.length) {
    return { exhausted: false, reasons: [], explanation: "" };
  }
  const suggestedValues = snapshots
    .map((item) => finiteNumber(item.suggested_max_online_users))
    .filter((value): value is number => value !== undefined);
  const headroomValues = snapshots
    .map((item) => finiteNumber(item.headroom_users))
    .filter((value): value is number => value !== undefined);
  const reasons = [...new Set(snapshots.flatMap((item) => (item.reasons || []).filter((line) => String(line).trim())))];
  // 多台参与机的容量相加；只统计报了建议容量的那些，缺字段的机器不冒充上限。
  const safeWeights = snapshots.map((_, index) => Math.max(0, Number(weights?.[index]) || 0));
  const weightTotal = safeWeights.reduce((sum, value) => sum + value, 0);
  const weightedLimits = snapshots.map((item, index) => {
    const limit = finiteNumber(item.suggested_max_online_users);
    const weight = weightTotal > 0 ? safeWeights[index] / weightTotal : 1 / snapshots.length;
    return limit !== undefined && weight > 0 ? Math.floor(limit / weight) : undefined;
  }).filter((value): value is number => value !== undefined);
  const suggested = weights && weightedLimits.length
    ? Math.min(...weightedLimits)
    : suggestedValues.length ? suggestedValues.reduce((sum, value) => sum + value, 0) : undefined;
  const headroom = suggested !== undefined && target !== undefined
    ? suggested - target
    : headroomValues.length ? Math.min(...headroomValues) : undefined;
  const invalid = snapshots.some((item) => item.status === "invalid");
  const atCeiling = headroom !== undefined && headroom <= 0;
  if (!invalid && !atCeiling) {
    return { exhausted: false, suggested, headroom, reasons, explanation: "" };
  }
  const facts: string[] = [];
  if (suggested !== undefined) facts.push(`参与 Agent 建议容量合计 ${suggested}`);
  if (headroom !== undefined) facts.push(`余量 ${headroom}`);
  if (target !== undefined) facts.push(`本档目标 ${target}`);
  const detail = facts.length ? `（${facts.join("，")}）` : "";
  return {
    exhausted: true,
    suggested,
    headroom,
    reasons,
    explanation: `Agent 侧已到资源上限${detail}，失败不能归因于被测节点${reasons.length ? `：${reasons.join("；")}` : "。"}`
  };
}

export function evaluateCapacityAcceptance(input: {
  metric: CapacityAcceptanceMetric;
  target: number;
  phase: string;
  readyClients?: number;
  healthRows?: number;
  capacity?: any;
  agentValidity?: AgentValiditySnapshot | AgentValiditySnapshot[] | null;
  clientCount?: number;
  // 稳态观测（保活 + refreshToken）没起来时，Token 续存与在线用户数都没有
  // 有效证据；此时即便客户端池 500/500 就绪也不能宣称达标。
  observationFailed?: boolean;
}): CapacityAcceptanceResult {
  // 建议容量是用户/命名空间口径：连接数与 CPS 目标不能直接去比，否则并发连接
  // 指标会被误判成 Agent 触顶。
  const gate = agentResourceGate(input.agentValidity, input.clientCount ?? input.target);
  const withGate = (result: CapacityAcceptanceResult): CapacityAcceptanceResult => {
    if (result.state !== "fail" || !gate.exhausted) return result;
    return {
      ...result,
      state: "inconclusive",
      explanation: `${result.explanation}。${gate.explanation}`
    };
  };

  const capacity = input.capacity || {};
  if (input.metric === "online_users") {
    return withGate(terminalCapacityState({
      target: input.target,
      actual: finiteNumber(input.readyClients),
      phase: input.phase,
      unit: "users",
      measured: Number(input.healthRows || 0) > 0,
      valid: !input.observationFailed,
      validExplanation: input.observationFailed
        ? "稳态在线观测未能启动（没有就绪的客户端池任务，或上一次观测仍在运行），Token 续存与在线用户数均无有效证据，本次验收无法判定（不代表被测节点未达标）。"
        : "客户端池任务结束，但没有取得 WireGuard 客户端就绪明细，无法判断。",
      passExplanation: "已就绪的 WireGuard 隧道客户端达到任务目标。",
      failExplanation: "已就绪的 WireGuard 隧道客户端低于任务目标。"
    }));
  }

  const isConnectionPeak = input.metric === "concurrent_connections";
  const heldPeak = isConnectionPeak ? holdOpenPeak(capacity.hold_open_connection_windows) : undefined;
  const dialBuckets = isConnectionPeak ? [] : successfulDialBuckets(capacity);
  const dialEvidence = isConnectionPeak ? { bucketCount: 0, coverage: 0 } : sustainedSuccessfulDialRate(dialBuckets);
  // A rejected dial-rate sample must not fall back to the startup peak: that
  // number is exactly what the acceptance rules forbid using as evidence.
  const actual = finiteNumber(isConnectionPeak
    ? heldPeak ?? capacity.max_business_tcp_tls_connections
    : dialEvidence.rate);
  const valid = isConnectionPeak
    ? capacity.connection_mode === "hold_open"
      && capacity.connection_peak_basis === "overlapping_hold_open_windows"
      && (heldPeak !== undefined || actual === 0)
    : capacity.connection_mode === "request"
      && capacity.connection_rate_basis === "successful_dials_one_second_bucket"
      && dialEvidence.rate !== undefined;
  return withGate(terminalCapacityState({
    target: input.target,
    actual,
    phase: input.phase,
    unit: isConnectionPeak ? "connections" : "connections/s",
    measured: actual !== undefined,
    valid,
    validExplanation: isConnectionPeak
      ? "任务没有返回同一观察时段的保持 TCP/TLS 连接证据，无法判断。"
      : dialEvidence.rejection || "任务没有声明按真实一秒桶汇总成功建连，无法判断。",
    passExplanation: isConnectionPeak ? "隧道内实际保持的 TCP/TLS 连接峰值达到任务目标。" : "稳态期间同一秒成功新建连接数达到任务目标，不以启动尖峰判定。",
    failExplanation: isConnectionPeak ? "隧道内实际保持的 TCP/TLS 连接峰值低于任务目标。" : "稳态期间同一秒成功新建连接数低于任务目标。启动瞬间的更高峰值不计入达标。"
  }));
}

export type CapacityBannerVerdict = "pass" | "fail" | "none";

// 在线用户验收横幅裁决：fail 优先于 pass，避免 stage 与 capacityResult
// 不一致时横幅用"达标 PASS"压过失败结论；任务执行中（busy）不采信
// capacityResult，防止上一轮业务结果或建池期快照提前给出终态结论。
// 结论为 inconclusive 时既不能报 pass 也不能报 fail——stage=complete 只说明
// 任务跑完了，不代表有足够证据，横幅必须停在"无法判定"。
export function capacityBannerVerdict(input: {
  stage?: string;
  busy?: boolean;
  resultState?: AcceptanceState | null;
}): CapacityBannerVerdict {
  const state = input.busy ? undefined : (input.resultState ?? undefined);
  if (input.stage === "failed" || state === "fail") return "fail";
  if (state === "inconclusive") return "none";
  if (input.stage === "complete" || state === "pass") return "pass";
  return "none";
}

function latestRows(rows: TunnelAcceptanceRow[]): TunnelAcceptanceRow[] {
  const byJob = new Map<string, TunnelAcceptanceRow>();
  rows.forEach((row, index) => {
    const key = String(row.jobId || `row-${index}`);
    const previous = byJob.get(key);
    if (!previous || row.final || !previous.final) byJob.set(key, row);
  });
  return [...byJob.values()];
}

export function evaluateTunnelAcceptance(input: {
  targetMbps: number;
  phase: TunnelAcceptancePhase | string;
  rows: TunnelAcceptanceRow[];
}): TunnelAcceptanceResult {
  const targetMbps = Math.max(1, Number(input.targetMbps) || 1);
  if (input.phase === "idle") {
    return { state: "not_measured", targetMbps, explanation: "尚未执行隧道吞吐验收。" };
  }

  const samples = latestRows(input.rows);
  const txMbps = samples.reduce((total, row) => total + (finiteNumber(row.sentMbps) || 0), 0);
  const rxValues = samples.map((row) => finiteNumber(row.receivedMbps)).filter((value): value is number => value !== undefined);
  const rxMbps = rxValues.length ? rxValues.reduce((total, value) => total + value, 0) : undefined;
  const hasAbnormalJob = samples.some((row) => (
    Boolean(String(row.error || "").trim())
    || ["failed", "stopped", "stopping"].includes(String(row.status || ""))
  ));

  if (input.phase === "starting" || input.phase === "running") {
    const hasDeliveredRate = rxMbps !== undefined;
    const observedMbps = hasDeliveredRate ? rxMbps : (txMbps || undefined);
    return {
      state: "running",
      targetMbps,
      actualMbps: observedMbps,
      txMbps: txMbps || undefined,
      rxMbps,
      measurement: hasDeliveredRate ? "delivered" : observedMbps === undefined ? undefined : "offered",
      explanation: hasDeliveredRate
        ? "正在稳定采样，当前展示接收侧汇总；完成后输出验收结论。"
        : "正在稳定采样，当前只有发送侧观测；完成后将以接收侧最终汇总判定。"
    };
  }

  const errorRow = samples.find((row) => Boolean(String(row.error || "").trim()));
  const errText = errorRow?.error ? String(errorRow.error) : "";

  if (!samples.length || rxMbps === undefined) {
    return {
      state: "inconclusive",
      targetMbps,
      txMbps: txMbps || undefined,
      rxMbps,
      explanation: errText ? `执行异常: ${errText}` : "任务结束但没有取得有效的 iperf3 吞吐汇总，无法判断。"
    };
  }
  if (["failed", "stopped", "stopping"].includes(input.phase) || hasAbnormalJob) {
    return {
      state: "inconclusive",
      targetMbps,
      actualMbps: rxMbps,
      txMbps,
      rxMbps,
      measurement: "delivered",
      explanation: errText ? `执行异常: ${errText}` : "任务未完整成功结束，当前吞吐数据不足以形成可靠验收结论。"
    };
  }
  // 部分任务没回传接收侧汇总时，不能只对有数据的任务求和就下结论——按
  // AGENTS 缺证据即 inconclusive，避免部分求和造成误判。
  if (rxValues.length < samples.length) {
    return {
      state: "inconclusive",
      targetMbps,
      actualMbps: rxMbps,
      txMbps,
      rxMbps,
      measurement: "delivered",
      explanation: `有 ${samples.length - rxValues.length} 个任务缺少接收侧汇总，证据不完整，无法形成验收结论。`
    };
  }
  if (rxMbps >= targetMbps) {
    return { state: "pass", targetMbps, actualMbps: rxMbps, txMbps, rxMbps, measurement: "delivered", explanation: "接收侧最终汇总达到规格保证线。" };
  }
  return { state: "fail", targetMbps, actualMbps: rxMbps, txMbps, rxMbps, measurement: "delivered", explanation: "接收侧最终汇总低于规格保证线。" };
}

export const UDP_OFFER_FACTOR = 1.25;

export function udpOfferMbps(targetMbps: number): number {
  return Math.ceil(Math.max(1, Number(targetMbps) || 1) * UDP_OFFER_FACTOR);
}

function roundToResolution(value: number, resolutionMbps: number): number {
  const resolution = Math.max(1, Math.floor(resolutionMbps));
  return Math.max(resolution, Math.round(value / resolution) * resolution);
}

// 吞吐与容量两项峰值探测共用同一个二分数值核心，避免两份实现各自漂移。
// 差别只在单位文案，以及容量侧多出的"Agent 触顶"出口：Agent 资源耗尽时探测
// 必须停机，而不是把这次档位当普通 fail 继续收敛。
type PeakProbeCoreInput = {
  current: number;
  currentState: TunnelAcceptanceResult["state"] | CapacityAcceptanceResult["state"];
  previousPassed?: number;
  upperFailed?: number;
  ceiling: number;
  resolution: number;
  unit: string;
  growthHint: string;
};

type PeakProbeCoreDecision = {
  state: "continue" | "complete" | "inconclusive";
  next?: number;
  verified?: number;
  explanation: string;
};

function nextNumericPeakProbe(input: PeakProbeCoreInput): PeakProbeCoreDecision {
  const current = Math.max(1, Number(input.current));
  const ceiling = Math.max(current, Number(input.ceiling));
  const resolution = Math.max(1, Math.floor(Number(input.resolution)));
  const converged = `已收敛至 ${resolution} ${input.unit} 分辨率。`;

  if (input.currentState === "inconclusive" || input.currentState === "not_measured") {
    return { state: "inconclusive", verified: input.previousPassed, explanation: "本档任务没有形成可靠结果，峰值探测已停止。" };
  }
  if (input.currentState !== "pass" && input.currentState !== "fail") {
    return { state: "inconclusive", verified: input.previousPassed, explanation: "当前档任务尚未形成终态结果。" };
  }
  if (input.currentState === "pass") {
    const upperFailed = input.upperFailed;
    if (upperFailed !== undefined) {
      if (upperFailed - current <= resolution) {
        return { state: "complete", verified: current, explanation: converged };
      }
      const next = Math.min(
        upperFailed - resolution,
        Math.max(current + resolution, roundToResolution((current + upperFailed) / 2, resolution))
      );
      return { state: "continue", next, verified: current, explanation: "本档达标，继续在已知边界内收敛。" };
    }
    if (current >= ceiling) {
      return { state: "complete", verified: current, explanation: "已达到设置的探测上限；实际峰值可能更高。" };
    }
    const increment = Math.max(resolution, current * 0.25);
    const next = Math.min(ceiling, Math.max(current + resolution, roundToResolution(current + increment, resolution)));
    return { state: "continue", next, verified: current, explanation: `本档达标，${input.growthHint}。` };
  }

  const previousPassed = input.previousPassed;
  if (previousPassed === undefined) {
    return { state: "complete", explanation: "起始档未达到目标，未取得可验证的峰值。" };
  }
  const upperFailed = Math.min(current, input.upperFailed ?? current);
  if (upperFailed - previousPassed <= resolution) {
    return { state: "complete", verified: previousPassed, explanation: converged };
  }
  const next = Math.min(upperFailed - resolution, Math.max(previousPassed + resolution, roundToResolution((previousPassed + upperFailed) / 2, resolution)));
  return { state: "continue", next, verified: previousPassed, explanation: "本档未达标，缩小范围继续收敛。" };
}

export function nextTunnelPeakProbe(input: {
  currentTargetMbps: number;
  currentState: TunnelAcceptanceResult["state"];
  previousPassedMbps?: number;
  upperFailedMbps?: number;
  ceilingMbps: number;
  resolutionMbps: number;
}): TunnelPeakProbeDecision {
  const decision = nextNumericPeakProbe({
    current: input.currentTargetMbps,
    currentState: input.currentState,
    previousPassed: input.previousPassedMbps,
    upperFailed: input.upperFailedMbps,
    ceiling: input.ceilingMbps,
    resolution: input.resolutionMbps,
    unit: "Mbps",
    growthHint: "继续提升目标吞吐"
  });
  return {
    state: decision.state,
    nextTargetMbps: decision.next,
    verifiedMbps: decision.verified,
    explanation: decision.explanation
  };
}

export type CapacityPeakProbeDecision = {
  state: "continue" | "complete" | "inconclusive" | "agent_limited";
  nextTarget?: number;
  verifiedPeak?: number;
  explanation: string;
};

export type PeakProbeBounds = {
  starting: number;
  ceiling: number;
  resolution: number;
};

export function resolvePeakProbeBounds(input: {
  starting: number;
  configuredCeiling?: number;
  resourceCeiling?: number;
  resolution?: number;
}): PeakProbeBounds {
  const starting = Math.max(1, finiteNumber(input.starting) ?? 1);
  const configured = finiteNumber(input.configuredCeiling);
  const resource = finiteNumber(input.resourceCeiling);
  const configuredCeiling = configured ?? resource ?? starting * 4;
  const ceiling = Math.max(1, Math.min(configuredCeiling, resource ?? Number.POSITIVE_INFINITY));
  const boundedStarting = Math.max(1, Math.min(starting, ceiling));
  const resolution = Math.max(1, Math.floor(finiteNumber(input.resolution) ?? Math.max(1, Math.round(starting / 50))));
  return { starting: boundedStarting, ceiling, resolution };
}

// 在线/最大连接/新建速率的峰值探测：与隧道同源的二分，但每一步的容量数据必须
// 各自独立结算，绝不能跨步合并 hold-open 窗口或建连桶——那样得到的是 AGENTS.md
// 禁止的"非重叠局部峰值"。Agent 触顶时停在已验证峰值上并报 agent_limited。
export function nextCapacityPeakProbe(input: {
  currentTarget: number;
  currentState: CapacityAcceptanceResult["state"];
  agentLimited?: boolean;
  agentExplanation?: string;
  previousPassed?: number;
  upperFailed?: number;
  ceiling: number;
  resolution: number;
}): CapacityPeakProbeDecision {
  if (input.agentLimited) {
    return {
      state: "agent_limited",
      verifiedPeak: input.previousPassed,
      explanation: `峰值探测已停止：${input.agentExplanation || "Agent 侧已达资源上限。"}`
    };
  }
  const decision = nextNumericPeakProbe({
    current: input.currentTarget,
    currentState: input.currentState,
    previousPassed: input.previousPassed,
    upperFailed: input.upperFailed,
    ceiling: input.ceiling,
    resolution: input.resolution,
    unit: "个",
    growthHint: "继续提升目标值"
  });
  return {
    state: decision.state,
    nextTarget: decision.next,
    verifiedPeak: decision.verified,
    explanation: decision.explanation
  };
}
