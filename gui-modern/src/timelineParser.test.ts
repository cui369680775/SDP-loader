import { describe, expect, it } from "vitest";
import { parseControlTimelineCsv, mergeControlTrendSeries, controlTrendLooksComplete } from "./timelineParser";

describe("parseControlTimelineCsv", () => {
  it("parses timeline csv with default 5s bucket", () => {
    const csv = [
      "at,scenario,step,action,success,latency_ms",
      "2026-09-02T09:20:00.100Z,sc1,step1,login,true,15",
      "2026-09-02T09:20:01.200Z,sc1,step1,login,true,25",
      "2026-09-02T09:20:05.100Z,sc1,step1,login,true,20",
      "2026-09-02T09:20:06.200Z,sc1,step1,login,true,30"
    ].join("\n");

    const points = parseControlTimelineCsv(csv, 5);
    expect(points.length).toBe(2);
    expect(points[0].samples).toBe(2);
    expect(points[0].tps).toBe(0.4); // 2 / 5s
    expect(points[0].avgMs).toBe(20);
    expect(points[0].p95).toBe(25);
  });

  it("handles custom bucketSec dynamically (e.g. 2s, 10s)", () => {
    const csv = [
      "at,scenario,step,action,success,latency_ms",
      "2026-09-02T09:20:00.000Z,sc1,step1,login,true,10",
      "2026-09-02T09:20:01.000Z,sc1,step1,login,true,10",
      "2026-09-02T09:20:02.000Z,sc1,step1,login,true,10",
      "2026-09-02T09:20:03.000Z,sc1,step1,login,true,10"
    ].join("\n");

    // 2s buckets -> 2 points
    const points2s = parseControlTimelineCsv(csv, 2);
    expect(points2s.length).toBe(2);
    expect(points2s[0].samples).toBe(2);
    expect(points2s[0].tps).toBe(1); // 2 / 2s

    // 10s buckets -> 1 point
    const points10s = parseControlTimelineCsv(csv, 10);
    expect(points10s.length).toBe(1);
    expect(points10s[0].samples).toBe(4);
    expect(points10s[0].tps).toBe(0.4); // 4 / 10s
  });

  it("prunes tail drain artifact bucket when samples are depleted and span is truncated", () => {
    // 3 normal 5s buckets with 50 samples each at 15ms latency
    const lines = ["at,scenario,step,action,success,latency_ms"];
    const baseTime = new Date("2026-09-02T09:20:00.000Z").getTime();

    // Bucket 1: 0~4.9s
    for (let i = 0; i < 50; i++) {
      lines.push(`${new Date(baseTime + (i * 90)).toISOString()},sc1,step1,login,true,15`);
    }
    // Bucket 2: 5~9.9s
    for (let i = 0; i < 50; i++) {
      lines.push(`${new Date(baseTime + 5000 + (i * 90)).toISOString()},sc1,step1,login,true,15`);
    }
    // Bucket 3: 10~14.9s
    for (let i = 0; i < 50; i++) {
      lines.push(`${new Date(baseTime + 10000 + (i * 90)).toISOString()},sc1,step1,login,true,15`);
    }
    // Bucket 4 (tail drain artifact): at 15.1s, only 2 slow stranded requests with high latency
    lines.push(`${new Date(baseTime + 15100).toISOString()},sc1,step1,login,true,500`);
    lines.push(`${new Date(baseTime + 15200).toISOString()},sc1,step1,login,true,600`);

    const points = parseControlTimelineCsv(lines.join("\n"), 5);
    // Tail artifact should be pruned
    expect(points.length).toBe(3);
    expect(points[points.length - 1].avgMs).toBe(15);
    expect(points[points.length - 1].p95).toBe(15);
  });

  it("prunes high-concurrency tail drain artifact bucket even when sample count exceeds 20", () => {
    const lines = ["at,scenario,step,action,success,latency_ms"];
    const baseTime = new Date("2026-09-02T09:20:00.000Z").getTime();

    // 3 normal 5s buckets with 1000 samples each
    for (let b = 0; b < 3; b++) {
      for (let i = 0; i < 1000; i++) {
        lines.push(`${new Date(baseTime + (b * 5000) + (i * 4)).toISOString()},sc1,step1,login,true,10`);
      }
    }
    // Tail bucket at 15.1s with 128 stranded samples (e.g. timeouts)
    for (let i = 0; i < 128; i++) {
      lines.push(`${new Date(baseTime + 15000 + (i * 15)).toISOString()},sc1,step1,login,true,30000`);
    }

    const points = parseControlTimelineCsv(lines.join("\n"), 5);
    expect(points.length).toBe(3);
    expect(points[points.length - 1].p95).toBe(10);
  });
});

describe("trend concurrency source", () => {
  it("prefers measured online over per-tick target when runtime snapshots carry it", () => {
    const csv = [
      "at,scenario,step,action,success,latency_ms",
      "2026-09-02T09:20:00.100Z,sc1,step1,login,true,10",
      "2026-09-02T09:20:01.200Z,sc1,step1,login,true,12"
    ].join("\n");
    const points = parseControlTimelineCsv(csv, 5, {
      load_stages: [{ name: "压测", duration_sec: 60, concurrency: 100 }],
      runtime_timeline: [
        { At: "2026-09-02T09:20:00.000Z", Target: 100, Online: 40 },
        { At: "2026-09-02T09:20:01.000Z", Target: 100, Online: 42 }
      ]
    });
    expect(points.length).toBeGreaterThan(0);
    // 并发取该 5s 桶结束时刻（09:20:04.999）之前最近的 runtime 快照：
    // 桶内 09:20:01 的 Online 已升到 42，不再取桶首的 40。
    expect(points[0].concurrency).toBe(42);
  });

  it("falls back to the per-tick target when snapshots predate the online field", () => {
    const csv = [
      "at,scenario,step,action,success,latency_ms",
      "2026-09-02T09:20:00.100Z,sc1,step1,login,true,10"
    ].join("\n");
    const points = parseControlTimelineCsv(csv, 5, {
      load_stages: [{ name: "压测", duration_sec: 60, concurrency: 100 }],
      runtime_timeline: [{ At: "2026-09-02T09:20:00.000Z", Target: 100 }]
    });
    expect(points.length).toBeGreaterThan(0);
    expect(points[0].concurrency).toBe(100);
  });
});

describe("mergeControlTrendSeries", () => {
  it("merges multiple agent trend series into combined timeline", () => {
    const s1 = [{ at: "2026-09-02T09:20:00.000Z", samples: 10, success: 10, fail: 0, tps: 2, avgMs: 20, p95: 25, p99: 30, concurrency: 5 }];
    const s2 = [{ at: "2026-09-02T09:20:00.000Z", samples: 10, success: 10, fail: 0, tps: 2, avgMs: 30, p95: 35, p99: 40, concurrency: 5 }];

    const merged = mergeControlTrendSeries([s1, s2]);
    expect(merged.length).toBe(1);
    expect(merged[0].samples).toBe(20);
    expect(merged[0].tps).toBe(4);
    expect(merged[0].concurrency).toBe(10);
    expect(merged[0].avgMs).toBe(25); // weighted avg
    expect(merged[0].p95).toBe(35); // max p95
  });

  it("sums concurrency when one Agent's clock is minutes behind the others", () => {
    const at = (iso: string, concurrency: number, offsetSec = 0) => ({
      at: iso,
      samples: 10,
      success: 10,
      fail: 0,
      tps: 2,
      avgMs: 20,
      p95: 25,
      p99: 30,
      concurrency
    });
    const skewed = [at("2026-12-18T04:35:59.000Z", 17), at("2026-12-18T04:36:00.000Z", 17)];
    const onTimeA = [at("2026-12-18T04:38:07.000Z", 16), at("2026-12-18T04:38:08.000Z", 16)];
    const onTimeB = [at("2026-12-18T04:38:07.000Z", 17), at("2026-12-18T04:38:08.000Z", 17)];

    const merged = mergeControlTrendSeries([skewed, onTimeA, onTimeB]);
    expect(merged.length).toBe(2);
    expect(merged.map((point) => point.concurrency)).toEqual([50, 50]);
    // The axis is anchored on the middle (on-time) Agents, not the skewed one.
    expect(merged[0].at).toBe("2026-12-18T04:38:07.000Z");
  });

  it("tolerates a one-second start offset between Agents", () => {
    const at = (iso: string, concurrency: number) => ({
      at: iso,
      samples: 10,
      success: 10,
      fail: 0,
      tps: 2,
      avgMs: 20,
      p95: 25,
      p99: 30,
      concurrency
    });
    const a = [at("2026-12-18T04:38:08.000Z", 17), at("2026-12-18T04:38:09.000Z", 17)];
    const b = [at("2026-12-18T04:38:09.000Z", 16), at("2026-12-18T04:38:10.000Z", 16)];
    const merged = mergeControlTrendSeries([a, b]);
    expect(merged.map((point) => point.concurrency)).toEqual([33, 33]);
  });

  it("keeps a staircase plan's per-stage concurrency when merging Agents", () => {
    const csvFor = (startIso: string, seconds: number) => {
      const lines = ["at,bucket_sec,phase,step,samples,success,fail,avg_ms,p95_ms,p99_ms,error_type,error_msg"];
      const start = new Date(startIso).getTime();
      for (let index = 0; index < seconds; index += 1) {
        lines.push(`${new Date(start + index * 1000).toISOString().replace(".000Z", "Z")},1,阶梯,,10,10,0,10.00,10.00,10.00,,`);
      }
      return lines.join("\n");
    };
    const summary = {
      load_stages: [
        { name: "阶段1", duration_sec: 10, concurrency: 10 },
        { name: "阶段2", duration_sec: 10, concurrency: 30 }
      ]
    };
    const agentA = parseControlTimelineCsv(csvFor("2026-12-18T05:00:00Z", 20), 1, summary);
    // Second Agent's clock is two minutes behind; the merge must still line up
    // by elapsed time and sum the stages.
    const agentB = parseControlTimelineCsv(csvFor("2026-12-18T04:58:00Z", 20), 1, summary);

    expect(agentA.map((point) => point.concurrency)).toEqual([...Array(10).fill(10), ...Array(10).fill(30)]);
    const merged = mergeControlTrendSeries([agentA, agentB]);
    expect(merged.length).toBe(20);
    expect(merged.slice(0, 10).map((point) => point.concurrency)).toEqual(Array(10).fill(20));
    expect(merged.slice(10, 20).map((point) => point.concurrency)).toEqual(Array(10).fill(60));
  });
});

describe("parseControlTimelineCsv aggregated format", () => {
  it("parses bounded per-bucket rows written by the new loader", () => {
    const csv = [
      "at,bucket_sec,phase,step,samples,success,fail,avg_ms,p95_ms,p99_ms,error_type,error_msg",
      "2026-09-02T09:20:00Z,5,压测,,100,99,1,20.50,50.00,80.00,,",
      "2026-09-02T09:20:05Z,5,压测,,200,198,2,30.00,60.00,90.00,,"
    ].join("\n");
    const points = parseControlTimelineCsv(csv, 5, {
      load_stages: [{ name: "压测", duration_sec: 60, concurrency: 100 }],
      runtime_timeline: [{ At: "2026-09-02T09:20:00Z", Target: 100, Online: 80 }]
    });
    expect(points.length).toBe(2);
    expect(points[0].samples).toBe(100);
    expect(points[0].success).toBe(99);
    expect(points[0].fail).toBe(1);
    expect(points[0].tps).toBe(20);
    expect(points[0].avgMs).toBe(20.5);
    expect(points[0].p95).toBe(50);
    expect(points[0].p99).toBe(80);
    expect(points[0].concurrency).toBe(80);
    expect(points[1].samples).toBe(200);
  });

  it("keeps overall rows free of per-step rows and exposes the step breakdown for drill-down", () => {
    const csv = [
      "at,bucket_sec,phase,step,samples,success,fail,avg_ms,p95_ms,p99_ms,error_type,error_msg",
      "2026-12-24T07:36:55Z,5,固定负载,,11,11,0,585.82,3042.00,3042.00,,",
      "2026-12-24T07:36:55Z,5,固定负载,accessPolicy,2,2,0,3042.00,3042.00,3042.00,,",
      "2026-12-24T07:36:55Z,5,固定负载,deviceList,9,9,0,40.00,45.00,48.00,,",
      "2026-12-24T07:37:00Z,5,固定负载,,22,22,0,300.00,3042.00,3042.00,,"
    ].join("\n");
    const points = parseControlTimelineCsv(csv, 5, {
      load_stages: [{ name: "固定负载", duration_sec: 10, concurrency: 10 }]
    });
    expect(points.length).toBe(2);
    // 整体口径只累加 step 为空的行，不能被分步骤行重复计数。
    expect(points[0].samples).toBe(11);
    expect(points[0].avgMs).toBe(585.82);
    expect(points[0].p95).toBe(3042);
    expect(points[0].steps).toEqual([
      { step: "accessPolicy", samples: 2, success: 2, fail: 0, avgMs: 3042, p95: 3042, p99: 3042 },
      { step: "deviceList", samples: 9, success: 9, fail: 0, avgMs: 40, p95: 45, p99: 48 }
    ]);
    // 没有分步骤行的桶保持原样，不伪造空步骤明细。
    expect(points[1].samples).toBe(22);
    expect(points[1].steps).toBeUndefined();
  });

  it("merges per-step breakdowns across Agents by summing samples and keeping the worst percentile", () => {
    const header = "at,bucket_sec,phase,step,samples,success,fail,avg_ms,p95_ms,p99_ms,error_type,error_msg";
    const at = "2026-12-24T07:36:55Z";
    const agentA = parseControlTimelineCsv([
      header,
      `${at},5,固定负载,,3,3,0,1040.67,3042.00,3042.00,,`,
      `${at},5,固定负载,accessPolicy,1,1,0,3042.00,3042.00,3042.00,,`,
      `${at},5,固定负载,deviceList,2,2,0,40.00,45.00,45.00,,`
    ].join("\n"), 5);
    const agentB = parseControlTimelineCsv([
      header,
      `${at},5,固定负载,,3,3,0,2040.67,3050.00,3050.00,,`,
      `${at},5,固定负载,accessPolicy,1,1,0,3050.00,3050.00,3050.00,,`,
      `${at},5,固定负载,deviceList,2,2,0,50.00,55.00,55.00,,`
    ].join("\n"), 5);
    const merged = mergeControlTrendSeries([agentA, agentB]);
    expect(merged.length).toBe(1);
    expect(merged[0].samples).toBe(6);
    const accessPolicy = merged[0].steps?.find((item) => item.step === "accessPolicy");
    expect(accessPolicy).toMatchObject({ samples: 2, success: 2, avgMs: 3046, p95: 3050, p99: 3050 });
    const deviceList = merged[0].steps?.find((item) => item.step === "deviceList");
    expect(deviceList).toMatchObject({ samples: 4, avgMs: 45, p95: 55, p99: 55 });
  });

  it("re-buckets sparse 1s rows from three Agents into regular 5s windows with constant concurrency", () => {
    const header = "at,bucket_sec,phase,step,samples,success,fail,avg_ms,p95_ms,p99_ms,error_type,error_msg";
    const start = new Date("2026-12-24T06:42:00.000Z").getTime();
    // 每个 Agent 只写出「有完成样本」的秒：样本秒互不重合，模拟真实稀疏时间线。
    const agentCsv = (offsetSec: number, seconds: number[]) => {
      const lines = [header];
      for (const second of seconds) {
        const at = new Date(start + second * 1000).toISOString();
        lines.push(`${at},1,压测,,8,8,0,40.00,60.00,80.00,,`);
      }
      return lines.join("\n");
    };
    const runtimeFor = (online: number, target: number) => {
      const timeline = [];
      for (let second = 0; second < 60; second += 1) {
        timeline.push({ At: new Date(start + second * 1000).toISOString(), Target: target, Online: second === 0 ? 0 : online });
      }
      return timeline;
    };
    const summaryFor = (concurrency: number, online: number) => ({
      load_stages: [{ name: "压测", duration_sec: 60, concurrency }],
      runtime_timeline: runtimeFor(online, concurrency)
    });
    const local = parseControlTimelineCsv(agentCsv(0, [1, 2, 6, 7, 13, 21, 34, 47, 58]), 5, summaryFor(4, 4));
    const agentB = parseControlTimelineCsv(agentCsv(0, [0, 3, 8, 12, 19, 39, 52]), 5, summaryFor(3, 3));
    const agentC = parseControlTimelineCsv(agentCsv(0, [4, 9, 11, 17, 24, 44, 55]), 5, summaryFor(3, 3));

    // 0..55s 每 5s 一个点，空秒被补齐成规则时间轴。
    expect(local.map((point) => point.at)).toEqual(
      Array.from({ length: 12 }, (_, index) => new Date(start + index * 5000).toISOString())
    );
    // 没有样本的桶并发仍然是 4（而不是 0）。
    expect(local.map((point) => point.concurrency)).toEqual(Array(12).fill(4));
    const merged = mergeControlTrendSeries([local, agentB, agentC]);
    expect(merged).toHaveLength(12);
    expect(merged.map((point) => point.concurrency)).toEqual(Array(12).fill(10));
    // 规则 5s 间隔，不再被稀疏样本压缩成等距类别。
    const times = merged.map((point) => new Date(point.at).getTime());
    expect(times.slice(1).map((time, index) => time - times[index])).toEqual(Array(11).fill(5000));
    // 桶内 5 个 1s 子桶（local 1,2 + agentB 0,3 + agentC 4）= 40 样本 → TPS 8。
    expect(merged[0].samples).toBe(40);
    expect(merged[0].tps).toBe(8);
    expect(merged[0].latencyPercentilesHidden).toBe(false);
    // 空桶：samples=0、TPS=0、分位隐藏，但并发仍计入。
    const emptyBucket = merged.find((point) => point.samples === 0);
    expect(emptyBucket).toBeTruthy();
    expect(emptyBucket!.tps).toBe(0);
    expect(emptyBucket!.latencyPercentilesHidden).toBe(true);
    expect(emptyBucket!.concurrency).toBe(10);
  });
});

describe("mergeControlTrendSeries percentile visibility", () => {
  it("hides percentiles only when the combined bucket has fewer than 10 successes", () => {
    const point = (at: string, success: number, hidden: boolean, concurrency: number) => ({
      at,
      samples: success,
      success,
      fail: 0,
      tps: success / 5,
      avgMs: 20,
      // 解析器在小样本桶里仍算出分位值，只是标记隐藏不画到图上。
      p95: 3000,
      p99: 3100,
      concurrency,
      latencyPercentilesHidden: hidden
    });
    const agentA = [point("2026-12-24T06:42:00.000Z", 6, true, 4), point("2026-12-24T06:42:05.000Z", 0, true, 4)];
    const agentB = [point("2026-12-24T06:42:00.000Z", 6, true, 3), point("2026-12-24T06:42:05.000Z", 0, true, 3)];
    const merged = mergeControlTrendSeries([agentA, agentB]);
    expect(merged).toHaveLength(2);
    // 6 + 6 = 12 个成功样本，足够展示分位；不能因为单个 Agent 不足 10 就整桶隐藏。
    expect(merged[0].success).toBe(12);
    expect(merged[0].latencyPercentilesHidden).toBe(false);
    expect(merged[0].p95).toBe(3000);
    // 真正没有样本的桶仍然隐藏分位。
    expect(merged[1].success).toBe(0);
    expect(merged[1].latencyPercentilesHidden).toBe(true);
  });

  it("forward-fills a sparse Agent's concurrency instead of dropping it to zero", () => {
    const base = new Date("2026-12-24T06:42:00.000Z").getTime();
    const at = (sec: number) => new Date(base + sec * 1000).toISOString();
    const sparse = [
      { at: at(0), samples: 8, success: 8, fail: 0, tps: 1.6, avgMs: 20, p95: 30, p99: 40, concurrency: 4 },
      { at: at(5), samples: 8, success: 8, fail: 0, tps: 1.6, avgMs: 20, p95: 30, p99: 40, concurrency: 4 },
      // 中间 10s、15s 两个窗口缺失：旧逻辑会把这两个窗口的并发贡献记成 0。
      { at: at(20), samples: 8, success: 8, fail: 0, tps: 1.6, avgMs: 20, p95: 30, p99: 40, concurrency: 4 }
    ];
    const dense = [0, 5, 10, 15, 20].map((sec) => ({
      at: at(sec),
      samples: 9,
      success: 9,
      fail: 0,
      tps: 1.8,
      avgMs: 20,
      p95: 30,
      p99: 40,
      concurrency: 6
    }));
    const merged = mergeControlTrendSeries([sparse, dense]);
    expect(merged.map((point) => point.concurrency)).toEqual([10, 10, 10, 10, 10]);
    expect(merged.map((point) => point.samples)).toEqual([17, 17, 9, 9, 17]);
    expect(merged[2].latencyPercentilesHidden).toBe(true);
  });
});

describe("controlTrendLooksComplete", () => {
  const start = new Date("2026-12-24T06:42:00.000Z").getTime();
  const regular = (count: number, stepSec: number, concurrency: number) =>
    Array.from({ length: count }, (_, index) => ({
      at: new Date(start + index * stepSec * 1000).toISOString(),
      samples: 20,
      success: 20,
      fail: 0,
      tps: 4,
      avgMs: 400,
      p95: 3050,
      p99: 3200,
      concurrency
    }));

  it("accepts a regular rebuilt trend with the fixed plan concurrency", () => {
    expect(controlTrendLooksComplete(regular(12, 5, 10), 60, 10)).toBe(true);
  });

  it("rejects the old sparse merge with compressed irregular axis", () => {
    const legacy = [0, 1, 3, 6, 9, 10].map((sec) => ({
      at: new Date(start + sec * 1000).toISOString(),
      samples: 12,
      success: 12,
      fail: 0,
      tps: 12,
      avgMs: 400,
      p95: 3100,
      p99: 3200,
      concurrency: 4
    }));
    expect(controlTrendLooksComplete(legacy, 60, 10)).toBe(false);
  });

  it("rejects a regular trend whose concurrency fluctuates below the fixed plan", () => {
    const drifting = regular(12, 5, 10).map((point, index) => ({ ...point, concurrency: [10, 6, 7, 4, 3, 10, 6, 7, 4, 3, 10, 10][index] }));
    expect(controlTrendLooksComplete(drifting, 60, 10)).toBe(false);
  });

  it("rejects a trend without measured concurrency and one that ends early", () => {
    const noConcurrency = regular(12, 5, 10).map(({ concurrency: _concurrency, ...rest }) => rest);
    expect(controlTrendLooksComplete(noConcurrency, 60, 10)).toBe(false);
    expect(controlTrendLooksComplete(regular(6, 5, 10), 60, 10)).toBe(false);
    expect(controlTrendLooksComplete([], 60, 10)).toBe(false);
  });
});
