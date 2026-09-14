import { describe, expect, it } from "vitest";
import { buildResultNodes, buildResultSeries } from "./resultTree";

describe("result tree normalization", () => {
  it("builds an overall node from step summaries", () => {
    const nodes = buildResultNodes({
      steps: {
        login: { count: 4, success: 3, fail: 1, avg_ms: 12 }
      }
    });

    expect(nodes.map((node) => node.name)).toEqual(["总体", "login"]);
    expect(nodes[0].samples).toBe(4);
    expect(nodes[0].successRate).toBe(0.75);
  });

  it("normalizes legacy trend field names", () => {
    expect(buildResultSeries([{ elapsed_sec: "2", rps: "3.5", error_rate: "0.1" }], 10)).toEqual({
      intervalSec: 10,
      points: [{ at: "", elapsedSec: 2, activeConcurrency: 0, tps: 3.5, successTps: 0, failTps: 0, avgMs: 0, p95Ms: 0, p99Ms: 0, errorRate: 0.1 }]
    });
  });
});
