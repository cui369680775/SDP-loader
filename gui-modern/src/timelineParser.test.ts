import { describe, expect, it } from "vitest";
import { parseControlTimelineCsv, mergeControlTrendSeries } from "./timelineParser";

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
    expect(points[0].concurrency).toBe(40);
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
});
