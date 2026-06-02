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
