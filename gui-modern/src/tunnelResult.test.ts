import { describe, expect, it } from "vitest";
import { aggregateTunnelTransfer, buildTunnelSampleRows, normalizeTunnelSummary, parseIperf3ClientLogSamples, type TunnelSummary } from "./tunnelResult";

const FINAL_SUMMARY: TunnelSummary = {
  kind: "tunnel_iperf3",
  protocol: "udp",
  agent: "agent-1",
  server: "192.168.91.202",
  port: 5201,
  durationSec: 60,
  sentMbps: 4029,
  receivedMbps: 3954,
  lostPackets: 381376,
  packets: 20592158,
  lossPercent: 1.852,
  jitterMs: 0.027
};

const CLIENT_LOG = [
  `{"event":"interval","data":{"sum":{"start":0,"end":1,"bits_per_second":4029000000,"packets":343202,"lost_packets":6356,"lost_percent":1.852,"jitter_ms":0.027}}}`,
  `{"event":"interval","data":{"sum":{"start":1,"end":2,"bits_per_second":4031000000,"packets":343370,"lost_packets":6360,"lost_percent":1.852,"jitter_ms":0.028}}}`,
  `{"event":"end","data":{"sum_sent":{"bits_per_second":4029000000},"sum_received":{"bits_per_second":3954000000}}}`
].join("\n");

describe("aggregateTunnelTransfer", () => {
  it("integrates Mbps interval samples into byte volume", () => {
    const rows = Array.from({ length: 60 }, () => ({
      kind: "tunnel_iperf3",
      protocol: "tcp",
      agent: "agent-1",
      server: "192.168.91.202",
      port: 5201,
      durationSec: 1,
      sentMbps: 8003,
      receivedMbps: 8003
    } satisfies TunnelSummary));

    expect(aggregateTunnelTransfer(rows)).toEqual({
      sentBytes: 60_022_500_000,
      receivedBytes: 60_022_500_000,
      receivedMeasured: true
    });
  });

  it("reports receive volume as unmeasured when iperf3 never returned a receive rate", () => {
    const rows: TunnelSummary[] = [{
      kind: "tunnel_iperf3",
      protocol: "udp",
      agent: "agent-1",
      server: "192.168.91.202",
      port: 5201,
      durationSec: 1,
      sentMbps: 4029
    }];

    expect(aggregateTunnelTransfer(rows)).toEqual({
      sentBytes: 503_625_000,
      receivedBytes: 0,
      receivedMeasured: false
    });
  });
});

describe("normalizeTunnelSummary", () => {
  it("leaves receivedMbps undefined when the Agent omits it", () => {
    const summary = normalizeTunnelSummary({
      kind: "tunnel_iperf3",
      protocol: "udp",
      server: "192.168.91.202",
      port: 5201,
      duration_sec: 60,
      sent_mbps: 4029,
      partial: true
    }, "agent-1");

    expect(summary?.sentMbps).toBe(4029);
    expect(summary?.receivedMbps).toBeUndefined();
  });
});

describe("parseIperf3ClientLogSamples", () => {
  it("does not mirror the send rate into receivedMbps", () => {
    const samples = parseIperf3ClientLogSamples(CLIENT_LOG, FINAL_SUMMARY);

    expect(samples).toHaveLength(2);
    expect(samples[0].sentMbps).toBe(4029);
    expect(samples[0].receivedMbps).toBeUndefined();
    expect(samples[0].lostPackets).toBe(6356);
    expect(samples[0].durationSec).toBe(1);
  });
});

describe("buildTunnelSampleRows", () => {
  const job = {
    jobId: "job-1",
    label: "agent-1",
    status: "done",
    startedAt: "2026-08-17T10:43:36.000Z",
    iperf3ClientLog: CLIENT_LOG
  };

  it("keeps the iperf3 final summary alongside the interval trend", () => {
    const rows = buildTunnelSampleRows(job, FINAL_SUMMARY, { sampledAt: "2026-08-17T10:44:38.000Z", terminal: true });

    expect(rows).toHaveLength(3);
    expect(rows.slice(0, 2).map((row) => row.final)).toEqual([false, false]);
    expect(rows.map((row) => row.key)).toEqual(["job-1-interval-0", "job-1-interval-1", "job-1-final"]);

    const finalRow = rows[rows.length - 1];
    expect(finalRow.final).toBe(true);
    // 最终汇总是唯一带服务端接收速率与真实丢包总数的行，必须保留。
    expect(finalRow.receivedMbps).toBe(3954);
    expect(finalRow.sentMbps).toBe(4029);
    expect(finalRow.packets).toBe(20592158);
    expect(finalRow.durationSec).toBe(60);
  });

  it("anchors interval samples to the job start time", () => {
    const rows = buildTunnelSampleRows(job, FINAL_SUMMARY, { sampledAt: "2026-08-17T10:44:38.000Z", terminal: true });

    expect(rows[0].sampledAt).toBe("2026-08-17T10:43:37.000Z");
    expect(rows[1].sampledAt).toBe("2026-08-17T10:43:38.000Z");
  });

  it("emits a single live row while the job is still running", () => {
    const rows = buildTunnelSampleRows(
      { ...job, status: "running", iperf3ClientLog: undefined },
      { ...FINAL_SUMMARY, partial: true, receivedMbps: undefined },
      { sampledAt: "2026-08-17T10:44:00.000Z", terminal: false }
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].final).toBe(false);
    expect(rows[0].key).toBe("job-1-2026-08-17T10:44:00.000Z");
  });

  it("does not mark a stopped job without a final iperf3 summary as final", () => {
    const rows = buildTunnelSampleRows(
      { ...job, status: "stopped" },
      { ...FINAL_SUMMARY, partial: true },
      { sampledAt: "2026-08-17T10:44:00.000Z", terminal: true }
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].final).toBe(false);
  });
});
