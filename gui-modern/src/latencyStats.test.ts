import { describe, expect, it } from "vitest";
import { latencyStatsFromHistogram, percentileFromHistogram } from "./latencyStats";

describe("percentileFromHistogram", () => {
  it("returns infinity when the requested rank is in the overflow bucket", () => {
    const histogram = { unit: "ms" as const, buckets: [{ le: 100, count: 5 }], overflowCount: 1 };

    expect(percentileFromHistogram(histogram, 0.5)).toBe(60);
    expect(percentileFromHistogram(histogram, 0.95)).toBe(Number.POSITIVE_INFINITY);
  });

  it("keeps overflow visible in max and sample count", () => {
    const histogram = { unit: "ms" as const, buckets: [], overflowCount: 2 };

    expect(latencyStatsFromHistogram("all_timed_samples", histogram)).toMatchObject({
      samples: 2,
      maxMs: Number.POSITIVE_INFINITY,
      p99Ms: Number.POSITIVE_INFINITY
    });
  });

  it("interpolates percentiles within buckets linearly", () => {
    const histogram = {
      unit: "ms" as const,
      buckets: [
        { le: 1000, count: 90 },
        { le: 2500, count: 10 }
      ],
      overflowCount: 0
    };

    const stats = latencyStatsFromHistogram("successful_samples", histogram);
    // 100 samples, p95 rank is 95 -> falls into (1000, 2500] with (95-90)/10 = 0.5 -> 1750
    expect(stats.p95Ms).toBe(1750);
  });
});
