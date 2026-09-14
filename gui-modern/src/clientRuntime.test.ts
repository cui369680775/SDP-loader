import { describe, expect, it } from "vitest";
import { wireGuardObserveIntervals } from "./clientRuntime";

describe("wireGuardObserveIntervals", () => {
  it("keeps token refresh independent from result polling", () => {
    expect(wireGuardObserveIntervals(20, 5)).toEqual({
      refreshIntervalSec: 20,
      pollIntervalSec: 5,
      healthIntervalSec: 5
    });
  });

  it("uses the 20 second token refresh default", () => {
    expect(wireGuardObserveIntervals(undefined, 2).refreshIntervalSec).toBe(20);
  });
});
