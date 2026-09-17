import { specificationProfile, type SpecificationProfileId } from "./specification";

export type TunnelAcceptancePhase = "idle" | "starting" | "running" | "done" | "failed" | "stopped";

export type TunnelAcceptanceRow = {
  jobId?: string;
  sentMbps?: unknown;
  receivedMbps?: unknown;
  status?: unknown;
  final?: boolean;
  error?: unknown;
};

export type TunnelAcceptanceResult = {
  state: "not_measured" | "running" | "pass" | "fail" | "inconclusive";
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

function latestRows(rows: TunnelAcceptanceRow[]): TunnelAcceptanceRow[] {
  const byJob = new Map<string, TunnelAcceptanceRow>();
  rows.forEach((row, index) => {
    const key = String(row.jobId || `row-${index}`);
    const previous = byJob.get(key);
    if (!previous || row.final || !previous.final) byJob.set(key, row);
  });
  return [...byJob.values()];
}

export function tunnelAcceptanceTarget(profileId: SpecificationProfileId): number {
  return specificationProfile(profileId).encryptedTrafficMinMbps;
}

export function evaluateTunnelAcceptance(input: {
  profileId: SpecificationProfileId;
  targetMbps?: number;
  phase: TunnelAcceptancePhase | string;
  rows: TunnelAcceptanceRow[];
}): TunnelAcceptanceResult {
  const targetMbps = Math.max(1, Number(input.targetMbps || tunnelAcceptanceTarget(input.profileId)));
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

  if (!samples.length || rxMbps === undefined) {
    return { state: "inconclusive", targetMbps, txMbps: txMbps || undefined, rxMbps, explanation: "任务结束但没有取得有效的 iperf3 吞吐汇总，无法判断。" };
  }
  if (["failed", "stopped", "stopping"].includes(input.phase) || hasAbnormalJob) {
    return { state: "inconclusive", targetMbps, actualMbps: rxMbps, txMbps, rxMbps, measurement: "delivered", explanation: "任务未完整成功结束，当前吞吐数据不足以形成可靠验收结论。" };
  }
  if (rxMbps >= targetMbps) {
    return { state: "pass", targetMbps, actualMbps: rxMbps, txMbps, rxMbps, measurement: "delivered", explanation: "接收侧最终汇总达到规格保证线。" };
  }
  return { state: "fail", targetMbps, actualMbps: rxMbps, txMbps, rxMbps, measurement: "delivered", explanation: "接收侧最终汇总低于规格保证线。" };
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
