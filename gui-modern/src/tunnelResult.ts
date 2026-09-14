export type TunnelProtocol = "tcp" | "udp";

export interface TunnelSummary {
  kind: "tunnel_iperf3";
  protocol: TunnelProtocol;
  agent: string;
  server: string;
  port: number;
  durationSec: number;
  sentMbps: number;
  /**
   * 仅在 iperf3 真正上报接收侧速率时有值。客户端的 interval 采样只有发送侧
   * `sum`，把它复制成接收速率会让「平均接收 == 平均发送」这种伪数据进结论，
   * 所以未测得时保持 undefined，由界面显示「-」。
   */
  receivedMbps?: number;
  retransmits?: number;
  jitterMs?: number;
  lostPackets?: number;
  packets?: number;
  lossPercent?: number;
  rawJsonPath?: string;
  error?: string;
  partial?: boolean;
}

export type TunnelLogSample = TunnelSummary & {
  intervalIndex: number;
  startSec: number;
  endSec: number;
};

export type TunnelSampleRecord = TunnelSummary & {
  key: string;
  sampledAt: string;
  status: string;
  final?: boolean;
  jobId?: string;
};

export type TunnelTransferTotals = { sentBytes: number; receivedBytes: number; receivedMeasured: boolean };

export function aggregateTunnelTransfer(rows: TunnelSummary[]): TunnelTransferTotals {
  return rows.reduce<TunnelTransferTotals>((totals, row) => {
    const durationSec = Math.max(0, numberValue(row.durationSec));
    totals.sentBytes += Math.max(0, numberValue(row.sentMbps)) * 1_000_000 / 8 * durationSec;
    if (optionalNumber(row.receivedMbps) !== undefined) {
      totals.receivedBytes += Math.max(0, numberValue(row.receivedMbps)) * 1_000_000 / 8 * durationSec;
      totals.receivedMeasured = true;
    }
    return totals;
  }, { sentBytes: 0, receivedBytes: 0, receivedMeasured: false });
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function numberValue(value: unknown): number {
  const n = optionalNumber(value);
  return n === undefined ? 0 : n;
}

export function normalizeTunnelSummary(input: any, agent = ""): TunnelSummary | null {
  if (!input || input.kind !== "tunnel_iperf3") return null;
  return {
    kind: "tunnel_iperf3",
    protocol: input.protocol === "udp" ? "udp" : "tcp",
    agent,
    server: String(input.server || ""),
    port: numberValue(input.port),
    durationSec: numberValue(input.duration_sec ?? input.durationSec),
    sentMbps: numberValue(input.sent_mbps ?? input.sentMbps),
    receivedMbps: optionalNumber(input.received_mbps ?? input.receivedMbps),
    retransmits: optionalNumber(input.retransmits),
    jitterMs: optionalNumber(input.jitter_ms ?? input.jitterMs),
    lostPackets: optionalNumber(input.lost_packets ?? input.lostPackets),
    packets: optionalNumber(input.packets),
    lossPercent: optionalNumber(input.loss_percent ?? input.lossPercent),
    rawJsonPath: input.raw_json_path ?? input.rawJsonPath,
    error: input.error,
    partial: Boolean(input.partial)
  };
}

function mbpsFromBits(bitsPerSecond: unknown): number {
  return numberValue(bitsPerSecond) / 1_000_000;
}

function normalizeInterval(input: any, protocol: TunnelProtocol, base: TunnelSummary, index: number): TunnelLogSample | null {
  const sum = input?.sum || input?.sum_sent || input?.sum_received;
  if (!sum || typeof sum !== "object") return null;
  const startSec = numberValue(sum.start ?? input?.start);
  const endSec = numberValue(sum.end ?? input?.end);
  const sentSource = input?.sum_sent || sum;
  const receivedSource = input?.sum_received;
  const sentMbps = mbpsFromBits(sentSource?.bits_per_second);
  // 客户端 interval 只有一个方向的 `sum`，没有服务端回报的接收速率。
  const receivedMbps = receivedSource ? mbpsFromBits(receivedSource.bits_per_second) : undefined;
  const lostPackets = optionalNumber(sum.lost_packets);
  const packets = optionalNumber(sum.packets);
  const lossPercent = optionalNumber(sum.lost_percent);
  return {
    ...base,
    sentMbps,
    receivedMbps,
    retransmits: optionalNumber(sum.retransmits),
    jitterMs: optionalNumber(sum.jitter_ms),
    lostPackets,
    packets,
    lossPercent: lossPercent ?? (lostPackets !== undefined && packets ? lostPackets / packets * 100 : undefined),
    protocol,
    durationSec: endSec > startSec ? endSec - startSec : base.durationSec,
    intervalIndex: index,
    startSec,
    endSec,
    partial: false
  };
}

function jsonObjectsFromLog(log: string): any[] {
  const trimmed = String(log || "").trim();
  if (!trimmed) return [];
  try {
    return [JSON.parse(trimmed)];
  } catch {
    // iperf3 --json-stream writes one JSON object per line; ignore plain stderr lines.
  }
  const out: any[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const item = line.trim();
    if (!item.startsWith("{")) continue;
    try {
      out.push(JSON.parse(item));
    } catch {
      // keep scanning later lines
    }
  }
  return out;
}

export function parseIperf3ClientLogSamples(log: string, base: TunnelSummary, agent = base.agent): TunnelLogSample[] {
  const objects = jsonObjectsFromLog(log);
  const protocol = base.protocol;
  const intervals: any[] = [];
  for (const obj of objects) {
    if (Array.isArray(obj?.intervals)) {
      intervals.push(...obj.intervals);
      continue;
    }
    if (obj?.event === "interval" && obj?.data) {
      intervals.push(obj.data);
      continue;
    }
    if (obj?.interval) {
      intervals.push(obj.interval);
    }
  }
  return intervals
    .map((item, index) => normalizeInterval(item, protocol, { ...base, agent }, index))
    .filter((item): item is TunnelLogSample => Boolean(item));
}

/**
 * 把一个 iperf3 任务的一次轮询结果展开成采样行。
 *
 * 终态任务如果留有 `--json-stream` 客户端日志，就用日志里的 interval 还原出秒级
 * 趋势；但 interval 只有发送侧数据，接收速率、TCP 重传、UDP 丢包/Jitter 只存在于
 * iperf3 的 `end` 汇总里。所以最终汇总行必须与 interval 一起保留，否则总览卡片
 * 只能拿发送侧的 interval 平均值顶替，得出「平均接收 == 平均发送」「重传累计 0」
 * 这类错误结论。
 */
export function buildTunnelSampleRows(
  job: { jobId?: string; label: string; status: string; startedAt?: string; iperf3ClientLog?: string },
  summary: TunnelSummary,
  options: { sampledAt: string; terminal: boolean }
): TunnelSampleRecord[] {
  const identity = job.jobId || job.label;
  const final = options.terminal && !summary.partial;
  const finalRow: TunnelSampleRecord = {
    ...summary,
    key: `${identity}-${final ? "final" : options.sampledAt}`,
    sampledAt: options.sampledAt,
    status: job.status,
    final,
    jobId: job.jobId
  };
  if (!final || !job.iperf3ClientLog) return [finalRow];
  const startedMs = job.startedAt ? new Date(job.startedAt).getTime() : Number.NaN;
  const intervalRows = parseIperf3ClientLogSamples(job.iperf3ClientLog, summary, job.label).map((sample) => ({
    ...sample,
    key: `${identity}-interval-${sample.intervalIndex}`,
    sampledAt: Number.isFinite(startedMs)
      ? new Date(startedMs + Math.max(0, sample.endSec) * 1000).toISOString()
      : options.sampledAt,
    status: job.status,
    final: false,
    jobId: job.jobId
  } as TunnelSampleRecord));
  return intervalRows.length ? [...intervalRows, finalRow] : [finalRow];
}
