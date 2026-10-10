import { describe, expect, it } from "vitest";
import { aggregateTunnelTransfer, applyServerConsoleToSummary, buildTunnelSampleRows, matchServerInterval, mergeTunnelSampleRows, normalizeTunnelSummary, parseIperf3ClientLogSamples, parseServerOutputIntervalList, parseServerOutputIntervals, type ServerIntervalStats, type TunnelSummary } from "./tunnelResult";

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

  it("expands streaming intervals of a running job so the chart draws points while sampling", () => {
    const rows = buildTunnelSampleRows(
      { ...job, status: "running" },
      { ...FINAL_SUMMARY, partial: true, receivedMbps: undefined },
      { sampledAt: "2026-08-17T10:44:00.000Z", terminal: false }
    );

    // 运行中也要划点：只返回逐秒区间行，累计行会把吞吐画成爬升折线。
    expect(rows.map((row) => row.key)).toEqual(["job-1-interval-0", "job-1-interval-1"]);
    expect(rows.every((row) => row.final === false)).toBe(true);
    expect(rows[0].sampledAt).toBe("2026-08-17T10:43:37.000Z");
  });

  it("fills running-interval receive rate, loss and jitter from the polled server console", () => {
    const serverConsole = parseServerOutputIntervalList([
      "[ ID] Interval           Transfer     Bitrate         Jitter    Lost/Total Datagrams",
      "[  5]   0.00-1.00   sec  91.1 MBytes  750 Mbits/sec  0.011 ms  185/73243 (0.253%)  ",
      "[  5]   1.00-2.00   sec  91.1 MBytes  750 Mbits/sec  0.013 ms  200/73243 (0.273%)  "
    ].join("\n"));
    const rows = buildTunnelSampleRows(
      { ...job, status: "running" },
      { ...FINAL_SUMMARY, partial: true, receivedMbps: undefined },
      { sampledAt: "2026-08-17T10:44:00.000Z", terminal: false, serverIntervals: serverConsole }
    );

    // 运行中客户端 interval 只有发送侧；接收速率/丢包/Jitter 必须由轮询到的
    // 服务端 console 逐秒补齐，否则丢包率与抖动图在采样期间全空。
    expect(rows[0].receivedMbps).toBe(750);
    expect(rows[0].lossPercent).toBe(0.253);
    expect(rows[0].jitterMs).toBe(0.011);
    expect(rows[1].receivedMbps).toBe(750);
    expect(rows[1].lossPercent).toBe(0.273);
  });

  it("does not mark a stopped job without a final iperf3 summary as final", () => {
    const rows = buildTunnelSampleRows(
      { ...job, status: "stopped" },
      { ...FINAL_SUMMARY, partial: true },
      { sampledAt: "2026-08-17T10:44:00.000Z", terminal: true }
    );

    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.final === false)).toBe(true);
    expect(rows[rows.length - 1].key).toBe("job-1-2026-08-17T10:44:00.000Z");
  });
});

describe("mergeTunnelSampleRows", () => {
  const row = (key: string, extra: Record<string, unknown> = {}) => ({
    key,
    sampledAt: "2026-08-17T10:44:00.000Z",
    final: false,
    status: "running",
    jobId: "job-1",
    ...extra
  } as any);

  it("replaces rows of a running job instead of duplicating them every poll", () => {
    const existing = [row("job-1-2026-08-17T10:43:00.000Z"), row("job-1-interval-0", { sentMbps: 100 })];
    const next = [row("job-1-interval-0", { sentMbps: 120 }), row("job-1-interval-1", { sentMbps: 130 })];

    const merged = mergeTunnelSampleRows(existing, next);

    // 累计行被逐秒行顶掉，interval-0 按 key 幂等替换，不会出现两条 interval-0。
    expect(merged.map((item) => item.key)).toEqual(["job-1-interval-0", "job-1-interval-1"]);
    expect(merged[0].sentMbps).toBe(120);
  });

  it("keeps a growing running trend across polls", () => {
    const existing = [row("job-1-interval-0"), row("job-1-interval-1")];
    const next = [row("job-1-interval-0"), row("job-1-interval-1"), row("job-1-interval-2")];

    expect(mergeTunnelSampleRows(existing, next).map((item) => item.key)).toEqual([
      "job-1-interval-0",
      "job-1-interval-1",
      "job-1-interval-2"
    ]);
  });

  it("lets the terminal expansion take over the whole job", () => {
    const existing = [row("job-1-interval-0"), row("job-1-interval-1")];
    const next = [
      row("job-1-interval-0", { status: "done" }),
      row("job-1-interval-1", { status: "done" }),
      row("job-1-final", { status: "done", final: true })
    ];

    expect(mergeTunnelSampleRows(existing, next).map((item) => item.key)).toEqual([
      "job-1-interval-0",
      "job-1-interval-1",
      "job-1-final"
    ]);
  });

  it("does not touch rows of other jobs", () => {
    const existing = [row("job-2-interval-0", { jobId: "job-2" })];
    const next = [row("job-1-interval-0"), row("job-1-interval-1")];

    expect(mergeTunnelSampleRows(existing, next).map((item) => item.key)).toEqual([
      "job-2-interval-0",
      "job-1-interval-0",
      "job-1-interval-1"
    ]);
  });
});

describe("parseServerOutputIntervalList", () => {
  it("reads the Agent job log (prefixed) and only keeps the current test section", () => {
    const console = [
      "[OUT] -----------------------------------------------------------",
      "[OUT] Server listening on 5201 (test #1)",
      "[OUT] [  5]   0.00-1.00   sec  1.19 MBytes  9.99 Mbits/sec  0.010 ms  1/977 (0.1%)",
      "[OUT] [  5]   0.00-1.00   sec  1.19 MBytes  9.99 Mbits/sec  0.010 ms  1/977 (0.1%)  receiver",
      "[OUT] -----------------------------------------------------------",
      "[OUT] Server listening on 5201 (test #2)",
      "[OUT] [ ID] Interval           Transfer     Bitrate         Jitter    Lost/Total Datagrams",
      "[OUT] [  5]   0.00-1.01   sec  1.16 MBytes  9.61 Mbits/sec  0.028 ms  0/948 (0%)",
      "[OUT] [  5]   1.01-2.02   sec  1.18 MBytes  9.86 Mbits/sec  0.042 ms  0/970 (0%)"
    ].join("\n");

    const list = parseServerOutputIntervalList(console);

    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ startSec: 0, endSec: 1.01, receivedMbps: 9.61, jitterMs: 0.028, lostPackets: 0, packets: 948, lossPercent: 0 });
    expect(list[1]).toMatchObject({ startSec: 1.01, endSec: 2.02, receivedMbps: 9.86, jitterMs: 0.042 });
  });

  it("takes TCP receiver lines as rate-only and ignores sender lines with Retr", () => {
    const list = parseServerOutputIntervalList([
      "[  5]   0.00-1.01   sec   826 MBytes  6.83 Gbits/sec",
      "[  5]   1.01-2.01   sec   757 MBytes  6.37 Gbits/sec  123 Retr",
      "[  5]   0.00-2.01   sec  1.56 GBytes  6.60 Gbits/sec  receiver"
    ].join("\n"));

    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ startSec: 0, endSec: 1.01, receivedMbps: 6830 });
    expect(list[0].jitterMs).toBeUndefined();
    expect(list[0].lossPercent).toBeUndefined();
  });

  it("keeps the [SUM] row when a multi-stream interval prints per-stream lines too", () => {
    const list = parseServerOutputIntervalList([
      "[  5]   0.00-1.00   sec  50.0 MBytes  400 Mbits/sec  0.010 ms  1/100 (1%)",
      "[  6]   0.00-1.00   sec  50.0 MBytes  400 Mbits/sec  0.030 ms  3/100 (3%)",
      "[SUM]   0.00-1.00   sec   100 MBytes  800 Mbits/sec  0.020 ms  4/200 (2%)"
    ].join("\n"));

    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ lossPercent: 2, packets: 200, lostPackets: 4, jitterMs: 0.02 });
  });

  it("returns an empty list for empty input", () => {
    expect(parseServerOutputIntervalList("")).toEqual([]);
  });
});

describe("matchServerInterval", () => {
  const list: ServerIntervalStats[] = [
    { startSec: 0, endSec: 1, receivedMbps: 9.6, jitterMs: 0.02, lossPercent: 0, packets: 948, lostPackets: 0 },
    { startSec: 1, endSec: 2, receivedMbps: 9.8, jitterMs: 0.03, lossPercent: 0.1, packets: 970, lostPackets: 1 }
  ];

  it("matches the client interval by exact key", () => {
    expect(matchServerInterval(list, 0, 1)?.receivedMbps).toBe(9.6);
    expect(matchServerInterval(list, 1, 2)?.lossPercent).toBe(0.1);
  });

  it("tolerates the 0.01s rounding difference between send and receive timing", () => {
    expect(matchServerInterval(list, 0.02, 1.02)?.receivedMbps).toBe(9.6);
  });

  it("returns the newest entry when the client reported no bounds", () => {
    expect(matchServerInterval(list)?.receivedMbps).toBe(9.8);
    expect(matchServerInterval(list, undefined, undefined)?.receivedMbps).toBe(9.8);
  });

  it("returns nothing when the interval is outside the console", () => {
    expect(matchServerInterval(list, 10, 11)).toBeUndefined();
    expect(matchServerInterval([], 0, 1)).toBeUndefined();
  });
});

describe("applyServerConsoleToSummary", () => {
  const console: ServerIntervalStats[] = [
    { startSec: 0, endSec: 1.01, receivedMbps: 9.61, jitterMs: 0.028, lossPercent: 0, packets: 948, lostPackets: 0 }
  ];
  const partial = (): TunnelSummary => ({
    kind: "tunnel_iperf3",
    protocol: "udp",
    agent: "243",
    server: "10.0.0.1",
    port: 5201,
    durationSec: 30,
    sentMbps: 9.86,
    partial: true,
    intervalStart: 0,
    intervalEnd: 1.01
  });

  it("fills receive rate, loss and jitter the client interval cannot report", () => {
    const summary = applyServerConsoleToSummary(partial(), console, 0, 1.01);

    expect(summary.receivedMbps).toBe(9.61);
    expect(summary.jitterMs).toBe(0.028);
    expect(summary.lossPercent).toBe(0);
    expect(summary.lostPackets).toBe(0);
    expect(summary.packets).toBe(948);
  });

  it("never overwrites what the client already reported", () => {
    const summary: TunnelSummary = {
      ...partial(),
      receivedMbps: 100,
      jitterMs: 9,
      lossPercent: 0.5,
      lostPackets: 7,
      packets: 10
    };

    expect(applyServerConsoleToSummary(summary, console, 0, 1.01)).toMatchObject({
      receivedMbps: 100,
      jitterMs: 9,
      lossPercent: 0.5,
      lostPackets: 7,
      packets: 10
    });
  });

  it("leaves the summary untouched when the console has no matching interval", () => {
    const summary = applyServerConsoleToSummary(partial(), console, 10, 11);

    expect(summary.receivedMbps).toBeUndefined();
    expect(summary.lossPercent).toBeUndefined();
    expect(summary.jitterMs).toBeUndefined();
  });

  it("stays a no-op without console data", () => {
    const summary = applyServerConsoleToSummary(partial(), [], 0, 1.01);

    expect(summary.receivedMbps).toBeUndefined();
    expect(summary.sentMbps).toBe(9.86);
  });
});
