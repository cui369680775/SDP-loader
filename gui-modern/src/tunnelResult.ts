import { isTerminalJobStatus } from "./runJob";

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
   * 仅在 iperf3 真正上报接收侧速率时有值（`end` 汇总的 sum_received，或
   * `--get-server-output` 回传的服务端逐秒行）。把发送速率复制过来会让
   * 「平均接收 == 平均发送」这种伪数据进结论，所以未测得时保持 undefined，
   * 由界面显示「-」。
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
  /** 客户端 interval 的 sum.start/end（秒）；用于把服务端 console 的接收侧行按区间对上。 */
  intervalStart?: number;
  intervalEnd?: number;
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
    partial: Boolean(input.partial),
    intervalStart: optionalNumber(input.interval_start),
    intervalEnd: optionalNumber(input.interval_end)
  };
}

function mbpsFromBits(bitsPerSecond: unknown): number {
  return numberValue(bitsPerSecond) / 1_000_000;
}

/**
 * 服务端控制台的接收侧每秒行（由 `--get-server-output` 回传到
 * `server_output_text` 事件）。客户端自己的 interval 只有发送侧 sum，
 * 丢包率/Jitter/接收速率必须从这里取才是真实接收侧数据。
 */
export interface ServerIntervalStats {
  startSec: number;
  endSec: number;
  jitterMs?: number;
  lostPackets?: number;
  packets?: number;
  lossPercent?: number;
  receivedMbps?: number;
}

// [  5]   0.00-1.00   sec  1.19 MBytes  9.99 Mbits/sec  0.004 ms  0/977 (0%)
const SERVER_RECEIVER_LINE = /^\[\s*([^\]]*?)\s*\]\s+([\d.]+)-([\d.]+)\s+sec\s+\S+\s+\S+\s+([\d.]+)\s*([KMG]?)bits\/sec\s+([\d.]+)\s+ms\s+(\d+)\/(\d+)\s+\(([\d.]+)%\)/;

function serverIntervalKey(startSec: number, endSec: number): string {
  return `${startSec.toFixed(2)}-${endSec.toFixed(2)}`;
}

function stripJobLogPrefix(line: string): string {
  return line.replace(/^\[(?:OUT|ERR)\]\s?/, "");
}

function bitrateScale(unit: string): number {
  return unit === "K" ? 0.001 : unit === "G" ? 1000 : unit === "T" ? 1_000_000 : 1;
}

// TCP 的服务端区间行只有速率（`[  5]   0.00-1.01   sec   826 MBytes  6.83 Gbits/sec`）。
// 必须锚到行尾，否则会把客户端控制台里 `... 123 Retr` 的发送侧行误当成接收侧。
const SERVER_RATE_LINE = /^\[\s*([^\]]*?)\s*\]\s+([\d.]+)-([\d.]+)\s+sec\s+\S+\s+\S+\s+([\d.]+)\s*([KMG]?)bits\/sec\s*$/;
// iperf3 -s 每轮测试之间会重打分隔线与监听横幅，只有横幅之后的行属于当前这一轮：
// 峰值探测会连跑多轮，上一轮遗留的同边界区间行不能被当成当前数据。
const SERVER_TEST_BANNER = /^Server listening on\b/;
// 两侧区间边界取整时偶尔差 0.01 秒（发送侧与接收侧各自计时），留一点容差避免
// 实时曲线出现空洞；超过这个量级就不是同一区间了。
const SERVER_INTERVAL_TOLERANCE_SEC = 0.06;

function finiteNumber(value: string): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * 解析 iperf3 服务端 console（`--get-server-output` 回传的 `server_output_text`，
 * 或 Agent 任务日志里的服务端 stdout）中的接收侧区间行，按出现顺序返回，同一区间
 * 只保留一条（多流时以 [SUM] 汇总行为准）；零长度尾行与 receiver/sender 汇总行
 * 会被忽略。
 *
 * 这是压测过程中接收速率、丢包率与 Jitter 的唯一来源：客户端自己的 interval
 * 只有发送侧 sum，而服务端回传要等测试结束才到。
 */
export function parseServerOutputIntervalList(text: string): ServerIntervalStats[] {
  const lines = String(text || "").split(/\r?\n/);
  let sectionStart = 0;
  lines.forEach((raw, index) => {
    if (SERVER_TEST_BANNER.test(stripJobLogPrefix(raw).trim())) sectionStart = index + 1;
  });
  const orderedKeys: string[] = [];
  const byKey = new Map<string, ServerIntervalStats>();
  for (let i = sectionStart; i < lines.length; i++) {
    const parsed = parseServerIntervalLine(lines[i]);
    if (!parsed) continue;
    const key = serverIntervalKey(parsed.startSec, parsed.endSec);
    if (!byKey.has(key)) {
      orderedKeys.push(key);
      byKey.set(key, parsed.stats);
      continue;
    }
    if (parsed.stream.trim() === "SUM") byKey.set(key, parsed.stats);
  }
  return orderedKeys.map((key) => byKey.get(key)!);
}

export function parseServerOutputIntervals(text: string): Map<string, ServerIntervalStats> {
  return new Map(parseServerOutputIntervalList(text).map((stats) => [serverIntervalKey(stats.startSec, stats.endSec), stats]));
}

/**
 * 把服务端区间行对到某个客户端区间上。已知边界时精确匹配（同一 console 里可能
 * 残留上一轮测试的同边界行，所以从最新往回找）；边界未知（旧版 Agent 未上报
 * interval_start/end）时取最新一行——单客户端压测时最新行就是当前区间。
 */
export function matchServerInterval(list: ServerIntervalStats[], startSec?: number, endSec?: number): ServerIntervalStats | undefined {
  if (!list.length) return undefined;
  if (startSec === undefined || endSec === undefined || !Number.isFinite(startSec) || !Number.isFinite(endSec)) {
    return list[list.length - 1];
  }
  const wanted = serverIntervalKey(startSec, endSec);
  for (let i = list.length - 1; i >= 0; i--) {
    if (serverIntervalKey(list[i].startSec, list[i].endSec) === wanted) return list[i];
  }
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (Math.abs(item.startSec - startSec) <= SERVER_INTERVAL_TOLERANCE_SEC && Math.abs(item.endSec - endSec) <= SERVER_INTERVAL_TOLERANCE_SEC) {
      return item;
    }
  }
  return undefined;
}

/**
 * 用服务端 console 补齐一条还缺接收侧数据的摘要。幂等：已有值一律不动，终态汇总
 * 与 `--get-server-output` 的回传优先。
 */
export function applyServerConsoleToSummary(
  summary: TunnelSummary,
  serverIntervals: ServerIntervalStats[],
  startSec?: number,
  endSec?: number
): TunnelSummary {
  if (!serverIntervals.length) return summary;
  const needsReceive = summary.receivedMbps === undefined;
  const needsQuality = summary.lossPercent === undefined;
  if (!needsReceive && !needsQuality) return summary;
  const stats = matchServerInterval(serverIntervals, startSec, endSec);
  if (!stats) return summary;
  if (needsReceive && stats.receivedMbps !== undefined) summary.receivedMbps = stats.receivedMbps;
  if (needsQuality) {
    if (stats.lossPercent !== undefined) {
      summary.lossPercent = stats.lossPercent;
      summary.lostPackets = stats.lostPackets;
      summary.packets = stats.packets;
    }
    if (stats.jitterMs !== undefined) summary.jitterMs = stats.jitterMs;
  }
  return summary;
}

function parseServerIntervalLine(rawLine: string): { stream: string; startSec: number; endSec: number; stats: ServerIntervalStats } | null {
  const line = stripJobLogPrefix(rawLine).trim();
  if (!line) return null;
  // 带 receiver/sender 标记的是全程总结行，不是逐秒区间。
  if (/\s(?:receiver|sender)$/.test(line)) return null;
  const receiver = SERVER_RECEIVER_LINE.exec(line);
  if (receiver) {
    const startSec = finiteNumber(receiver[2]);
    const endSec = finiteNumber(receiver[3]);
    const bitrate = finiteNumber(receiver[4]);
    if (startSec === undefined || endSec === undefined) return null;
    return {
      stream: receiver[1],
      startSec,
      endSec,
      stats: {
        startSec,
        endSec,
        receivedMbps: bitrate !== undefined ? bitrate * bitrateScale(receiver[5]) : undefined,
        jitterMs: finiteNumber(receiver[6]),
        lostPackets: finiteNumber(receiver[7]),
        packets: finiteNumber(receiver[8]),
        lossPercent: finiteNumber(receiver[9])
      }
    };
  }
  const rate = SERVER_RATE_LINE.exec(line);
  if (rate) {
    const startSec = finiteNumber(rate[2]);
    const endSec = finiteNumber(rate[3]);
    const bitrate = finiteNumber(rate[4]);
    if (startSec === undefined || endSec === undefined) return null;
    return {
      stream: rate[1],
      startSec,
      endSec,
      stats: { startSec, endSec, receivedMbps: bitrate !== undefined ? bitrate * bitrateScale(rate[5]) : undefined }
    };
  }
  return null;
}

function normalizeInterval(input: any, protocol: TunnelProtocol, base: TunnelSummary, index: number, serverStats?: Map<string, ServerIntervalStats>, serverList?: ServerIntervalStats[]): TunnelLogSample | null {
  const sum = input?.sum || input?.sum_sent || input?.sum_received;
  if (!sum || typeof sum !== "object") return null;
  const startSec = numberValue(sum.start ?? input?.start);
  const endSec = numberValue(sum.end ?? input?.end);
  const sentSource = input?.sum_sent || sum;
  const receivedSource = input?.sum_received;
  const sentMbps = mbpsFromBits(sentSource?.bits_per_second);
  // 客户端 interval 只有一个方向的 `sum`；服务端回报的接收侧数据在
  // server_output_text 里，逐秒匹配到本区间时优先采用。
  const stats = serverStats?.get(serverIntervalKey(startSec, endSec))
    ?? (serverList?.length ? matchServerInterval(serverList, startSec, endSec) : undefined);
  const receivedMbps = stats?.receivedMbps ?? (receivedSource ? mbpsFromBits(receivedSource.bits_per_second) : undefined);
  const lostPackets = stats?.lostPackets ?? optionalNumber(sum.lost_packets);
  const packets = stats?.packets ?? optionalNumber(sum.packets);
  const lossPercent = stats?.lossPercent
    ?? optionalNumber(sum.lost_percent)
    ?? (lostPackets !== undefined && packets ? lostPackets / packets * 100 : undefined);
  return {
    ...base,
    sentMbps,
    receivedMbps,
    retransmits: optionalNumber(sum.retransmits),
    jitterMs: stats?.jitterMs ?? optionalNumber(sum.jitter_ms),
    lostPackets,
    packets,
    lossPercent,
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

export function parseIperf3ClientLogSamples(log: string, base: TunnelSummary, agent = base.agent, serverIntervals?: ServerIntervalStats[]): TunnelLogSample[] {
  const objects = jsonObjectsFromLog(log);
  const protocol = base.protocol;
  const intervals: any[] = [];
  const serverTexts: string[] = [];
  for (const obj of objects) {
    if (Array.isArray(obj?.intervals)) {
      intervals.push(...obj.intervals);
      continue;
    }
    if (obj?.event === "interval" && obj?.data) {
      intervals.push(obj.data);
      continue;
    }
    if (obj?.event === "server_output_text" && typeof obj?.data === "string") {
      serverTexts.push(obj.data);
      continue;
    }
    if (obj?.interval) {
      intervals.push(obj.interval);
    }
  }
  let serverStats: Map<string, ServerIntervalStats> | undefined;
  if (serverTexts.length) {
    serverStats = new Map();
    for (const text of serverTexts) {
      for (const [key, stats] of parseServerOutputIntervals(text)) serverStats.set(key, stats);
    }
  }
  // 运行中客户端日志里还没有 server_output_text 事件，接收侧数据来自轮询时的服务端
  // console；它作为容差回退来源附在文本解析出的区间之后。
  const serverList: ServerIntervalStats[] | undefined = serverIntervals?.length
    ? (serverStats ? [...serverStats.values(), ...serverIntervals] : serverIntervals)
    : undefined;
  return intervals
    .map((item, index) => normalizeInterval(item, protocol, { ...base, agent }, index, serverStats, serverList))
    .filter((item): item is TunnelLogSample => Boolean(item));
}

/**
 * 把一个 iperf3 任务的一次轮询结果展开成采样行。
 *
 * 只要留有 `--json-stream` 客户端日志（iperf3 每秒 forceflush 一次，Agent 执行中也
 * 能读到），就用日志里的 interval 还原秒级趋势：客户端 interval 只有发送侧数据，
 * 接收速率、TCP 重传、UDP 全程丢包/Jitter 存在于 iperf3 的 `end` 汇总里，UDP 每秒
 * 接收侧丢包/Jitter 在 `server_output_text` 事件（服务端控制台回传）。所以终态时
 * 最终汇总行必须与 interval 一起保留，否则总览卡片只能拿发送侧的 interval 平均值
 * 顶替，得出「平均接收 == 平均发送」「重传累计 0」这类错误结论。
 *
 * 运行中只返回 interval 行：累计行是逐轮询采样的累计值，画进曲线会变成一条爬升后
 * 走平的折线，真实的秒级波动反而被抹平。
 */
export function buildTunnelSampleRows(
  job: { jobId?: string; label: string; status: string; startedAt?: string; iperf3ClientLog?: string },
  summary: TunnelSummary,
  options: { sampledAt: string; terminal: boolean; serverIntervals?: ServerIntervalStats[] }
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
  if (!job.iperf3ClientLog) return [finalRow];
  const startedMs = job.startedAt ? new Date(job.startedAt).getTime() : Number.NaN;
  const intervalRows = parseIperf3ClientLogSamples(job.iperf3ClientLog, summary, job.label, options.serverIntervals).map((sample) => ({
    ...sample,
    key: `${identity}-interval-${sample.intervalIndex}`,
    sampledAt: Number.isFinite(startedMs)
      ? new Date(startedMs + Math.max(0, sample.endSec) * 1000).toISOString()
      : options.sampledAt,
    status: job.status,
    final: false,
    jobId: job.jobId
  } as TunnelSampleRecord));
  if (!intervalRows.length) return [finalRow];
  // 终态（含 stopped/partial 这种没有最终汇总的）保留汇总行，运行中只留逐秒行。
  return options.terminal ? [...intervalRows, finalRow] : intervalRows;
}

/**
 * 把本轮轮询展开出的采样行并进历史采样。
 *
 * 运行中每个任务每轮都会把整份 iperf3 interval 日志重新展开成固定 key 的逐秒行，
 * 直接追加会一轮一轮叠加出重复曲线；这里按 key 幂等替换：终态任务清掉历史行后由
 * 终态结果接管，运行中任务只保留本轮重新展开的行（顺带清掉日志出现前的累计行，
 * 否则吞吐图前半段仍是那条爬升折线）。
 */
export function mergeTunnelSampleRows(existing: TunnelSampleRecord[], next: TunnelSampleRecord[]): TunnelSampleRecord[] {
  if (!next.length) return existing;
  const jobIds = (rows: TunnelSampleRecord[]) => rows.map((row) => row.jobId).filter(Boolean) as string[];
  // 这两类任务的采样行是每轮从整份日志重新展开的，历史行必然是同一批数据的旧
  // 快照，留着只会叠加出重复曲线，所以本轮出现它们的任务历史整批作废重算。
  // 其余任务（日志还没出现的累计行）保持按key 追加的原有行为。
  const replacedJobIds = new Set(jobIds(next.filter((row) => isTerminalJobStatus(row.status) || row.key.includes("-interval-"))));
  const kept = existing.filter((item) => !replacedJobIds.has(item.jobId ?? ""));
  return [...kept, ...next].slice(-2000);
}
