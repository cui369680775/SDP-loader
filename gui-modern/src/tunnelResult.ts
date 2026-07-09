export type TunnelProtocol = "tcp" | "udp";

export interface TunnelSummary {
  kind: "tunnel_iperf3";
  protocol: TunnelProtocol;
  agent: string;
  server: string;
  port: number;
  durationSec: number;
  sentMbps: number;
  receivedMbps: number;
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
    receivedMbps: numberValue(input.received_mbps ?? input.receivedMbps),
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
  const receivedSource = input?.sum_received || sum;
  const sentMbps = mbpsFromBits(sentSource?.bits_per_second);
  const receivedMbps = mbpsFromBits(receivedSource?.bits_per_second);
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
