import { describe, expect, it } from "vitest";
import { aggregateTunnelTransfer, buildTunnelSampleRows, normalizeTunnelSummary, parseIperf3ClientLogSamples, parseServerOutputIntervals, type TunnelSummary } from "./tunnelResult";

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

const REAL_CLIENT_LOG = [
  `{"event":"interval","data":{"sum":{"start":0,"end":1.001083,"seconds":1.0010830163955688,"bytes":93752320,"bits_per_second":750020795.23615372,"packets":73243,"omitted":false,"sender":true}}}`,
  `{"event":"interval","data":{"sum":{"start":1.001083,"end":2.001072,"seconds":0.9999889731407165,"bytes":93751040,"bits_per_second":750011315.1785872,"packets":73243,"omitted":false,"sender":true}}}`,
  JSON.stringify({
    event: "server_output_text",
    data: [
      "Accepted connection from 192.168.91.201, port 38508",
      "[  5] local 192.168.91.243 port 10022 connected to 192.168.91.201 port 59918",
      "[ ID] Interval           Transfer     Bitrate         Jitter    Lost/Total Datagrams",
      "[  5]   0.00-1.00   sec  91.1 MBytes  750 Mbits/sec  0.011 ms  185/73243 (0.253%)  ",
      "[  5]   1.00-2.00   sec  91.1 MBytes  750 Mbits/sec  0.013 ms  200/73243 (0.273%)  ",
      "[  5]   2.00-2.00   sec  1.25 KBytes  2.87 Kbits/sec  0.013 ms  0/1 (0%)  ",
      "- - - - - - - - - - - - - - - - - - - - - - - - -",
      "[ ID] Interval           Transfer     Bitrate         Jitter    Lost/Total Datagrams",
      "[  5]   0.00-2.00   sec  182 MBytes  750 Mbits/sec  0.012 ms  385/146486 (0.263%)  receiver"
    ].join("\n")
  }),
  `{"event":"end","data":{"sum_sent":{"bits_per_second":750000000},"sum_received":{"bits_per_second":746752031.76,"jitter_ms":0.011721058501657965,"lost_packets":18583,"packets":4394551,"lost_percent":0.42286458844145852}}}`
].join("\n");

describe("parseServerOutputIntervals", () => {
  it("maps receiver console lines by interval and normalizes bitrate units", () => {
    const stats = parseServerOutputIntervals([
      "[ ID] Interval           Transfer     Bitrate         Jitter    Lost/Total Datagrams",
      "[  5]   0.00-1.00   sec  91.1 MBytes  750 Mbits/sec  0.011 ms  185/73243 (0.253%)  ",
      "[  5]   1.00-2.00   sec  40.3 MBytes  4.03 Gbits/sec  0.013 ms  200/73243 (0.273%)  ",
      "[  5]   2.00-3.00   sec  1.25 KBytes  9.99 Kbits/sec  0.014 ms  1/10 (10%)  ",
      "[SUM]   3.00-4.00   sec  100 MBytes  200 Mbits/sec  0.020 ms  3/200 (1.5%)  ",
      "[  5]   3.00-4.00   sec  50 MBytes  100 Mbits/sec  0.021 ms  1/100 (1%)  ",
      "- - - - - - - - - - - - - - - - - - - - - - - - -",
      "[  5]   0.00-4.00   sec  182 MBytes  750 Mbits/sec  0.012 ms  385/146486 (0.263%)  receiver",
      "[ ID] Interval           Transfer     Bitrate         Jitter    Lost/Total Datagrams"
    ].join("\n"));

    expect(stats.size).toBe(4);
    expect(stats.get("0.00-1.00")).toMatchObject({ jitterMs: 0.011, lostPackets: 185, packets: 73243, lossPercent: 0.253, receivedMbps: 750 });
    expect(stats.get("1.00-2.00")?.receivedMbps).toBeCloseTo(4030, 6);
    expect(stats.get("2.00-3.00")?.receivedMbps).toBeCloseTo(0.00999, 6);
    // 多流场景以 [SUM] 汇总行为准；receiver 总结行与零长尾行不落入任何整秒区间。
    expect(stats.get("3.00-4.00")).toMatchObject({ lostPackets: 3, packets: 200, jitterMs: 0.02 });
    expect(stats.has("0.00-4.00")).toBe(false);
  });

  it("returns an empty map for non-UDP console text", () => {
    expect(parseServerOutputIntervals("[  5]   0.00-1.00   sec  1.19 MBytes  9.99 Mbits/sec  123 Retr").size).toBe(0);
    expect(parseServerOutputIntervals("").size).toBe(0);
  });
});

describe("parseIperf3ClientLogSamples with server_output_text", () => {
  it("fills per-interval receiver loss, jitter and receive rate from the server console", () => {
    const samples = parseIperf3ClientLogSamples(REAL_CLIENT_LOG, FINAL_SUMMARY);

    expect(samples).toHaveLength(2);
    // 发送侧仍来自客户端 interval。
    expect(samples[0].sentMbps).toBeCloseTo(750.021, 3);
    expect(samples[1].sentMbps).toBeCloseTo(750.011, 3);
    // 接收侧逐秒数据来自服务端回传，而不是镜像发送速率。
    expect(samples[0].receivedMbps).toBe(750);
    expect(samples[0].jitterMs).toBe(0.011);
    expect(samples[0].lostPackets).toBe(185);
    expect(samples[0].packets).toBe(73243);
    expect(samples[0].lossPercent).toBe(0.253);
    expect(samples[1].jitterMs).toBe(0.013);
    expect(samples[1].lossPercent).toBe(0.273);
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
