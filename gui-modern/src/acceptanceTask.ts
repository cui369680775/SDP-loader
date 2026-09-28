export type TunnelAcceptancePhase = "idle" | "starting" | "running" | "done" | "failed" | "stopped";

export type AcceptanceState = "not_measured" | "running" | "pass" | "fail" | "inconclusive";
export type CapacityAcceptanceMetric = "online_users" | "concurrent_connections" | "new_connections";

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

export function evaluateCapacityAcceptance(input: {
  metric: CapacityAcceptanceMetric;
  target: number;
  phase: string;
  readyClients?: number;
  healthRows?: number;
  capacity?: any;
}): CapacityAcceptanceResult {
  const capacity = input.capacity || {};
  if (input.metric === "online_users") {
    return terminalCapacityState({
      target: input.target,
      actual: finiteNumber(input.readyClients),
      phase: input.phase,
      unit: "users",
      measured: Number(input.healthRows || 0) > 0,
      valid: true,
      validExplanation: "客户端池任务结束，但没有取得 WireGuard 客户端就绪明细，无法判断。",
      passExplanation: "已就绪的 WireGuard 隧道客户端达到任务目标。",
      failExplanation: "已就绪的 WireGuard 隧道客户端低于任务目标。"
    });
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
  return terminalCapacityState({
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
  });
}

export type CapacityBannerVerdict = "pass" | "fail" | "none";

// 在线用户验收横幅裁决：fail 优先于 pass，避免 stage 与 capacityResult
// 不一致时横幅用"达标 PASS"压过失败结论；任务执行中（busy）不采信
// capacityResult，防止上一轮业务结果或建池期快照提前给出终态结论。
export function capacityBannerVerdict(input: {
  stage?: string;
  busy?: boolean;
  resultState?: AcceptanceState | null;
}): CapacityBannerVerdict {
  const state = input.busy ? undefined : (input.resultState ?? undefined);
  if (input.stage === "failed" || state === "fail") return "fail";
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

export function nextTunnelPeakProbe(input: {
  currentTargetMbps: number;
  currentState: TunnelAcceptanceResult["state"];
  previousPassedMbps?: number;
  upperFailedMbps?: number;
  ceilingMbps: number;
  resolutionMbps: number;
}): TunnelPeakProbeDecision {
  const current = Math.max(1, Number(input.currentTargetMbps));
  const ceiling = Math.max(current, Number(input.ceilingMbps));
  const resolution = Math.max(1, Math.floor(Number(input.resolutionMbps)));

  if (input.currentState === "inconclusive" || input.currentState === "not_measured") {
    return { state: "inconclusive", verifiedMbps: input.previousPassedMbps, explanation: "本档任务没有形成可靠结果，峰值探测已停止。" };
  }
  if (input.currentState !== "pass" && input.currentState !== "fail") {
    return { state: "inconclusive", verifiedMbps: input.previousPassedMbps, explanation: "当前档任务尚未形成终态结果。" };
  }
  if (input.currentState === "pass") {
    const upperFailed = input.upperFailedMbps;
    if (upperFailed !== undefined) {
      if (upperFailed - current <= resolution) {
        return { state: "complete", verifiedMbps: current, explanation: `已收敛至 ${resolution} Mbps 分辨率。` };
      }
      const nextTargetMbps = Math.min(
        upperFailed - resolution,
        Math.max(current + resolution, roundToResolution((current + upperFailed) / 2, resolution))
      );
      return { state: "continue", nextTargetMbps, verifiedMbps: current, explanation: "本档达标，继续在已知边界内收敛。" };
    }
    if (current >= ceiling) {
      return { state: "complete", verifiedMbps: current, explanation: "已达到设置的探测上限；实际峰值可能更高。" };
    }
    const increment = Math.max(resolution, current * 0.25);
    const nextTargetMbps = Math.min(ceiling, Math.max(current + resolution, roundToResolution(current + increment, resolution)));
    return { state: "continue", nextTargetMbps, verifiedMbps: current, explanation: "本档达标，继续提升目标吞吐。" };
  }

  const previousPassed = input.previousPassedMbps;
  if (previousPassed === undefined) {
    return { state: "complete", explanation: "起始档未达到目标，未取得可验证的峰值。" };
  }
  const upperFailed = Math.min(current, input.upperFailedMbps ?? current);
  if (upperFailed - previousPassed <= resolution) {
    return { state: "complete", verifiedMbps: previousPassed, explanation: `已收敛至 ${resolution} Mbps 分辨率。` };
  }
  const nextTargetMbps = Math.min(upperFailed - resolution, Math.max(previousPassed + resolution, roundToResolution((previousPassed + upperFailed) / 2, resolution)));
  return { state: "continue", nextTargetMbps, verifiedMbps: previousPassed, explanation: "本档未达标，缩小范围继续收敛。" };
}
