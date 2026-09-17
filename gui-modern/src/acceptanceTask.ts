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
  phase: TunnelAcceptancePhase | string;
  rows: TunnelAcceptanceRow[];
}): TunnelAcceptanceResult {
  const targetMbps = tunnelAcceptanceTarget(input.profileId);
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
