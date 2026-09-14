import { describe, expect, it } from "vitest";
import { latencyStatsFromHistogram, percentileFromHistogram } from "./latencyStats";

describe("percentileFromHistogram", () => {
  it("returns infinity when the requested rank is in the overflow bucket", () => {
    const histogram = { unit: "ms" as const, buckets: [{ le: 100, count: 5 }], overflowCount: 1 };

    expect(percentileFromHistogram(histogram, 0.5)).toBe(100);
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
});
