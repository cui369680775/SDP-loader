import { describe, expect, it } from "vitest";
import { evaluateBuildFreshness } from "./buildFreshness";

describe("evaluateBuildFreshness", () => {
  const now = new Date("2026-10-22T10:00:00.000Z");

  it("does not flag when the source is older than the bundle", () => {
    const result = evaluateBuildFreshness("2026-10-22T09:00:00.000Z", now);

    expect(result.stale).toBe(false);
    expect(result.message).toBe("");
  });

  it("does not flag small clock jitter under a minute", () => {
    const result = evaluateBuildFreshness("2026-10-22T10:00:30.000Z", now);

    expect(result.stale).toBe(false);
  });

  it("flags a source change newer than the bundle", () => {
    const result = evaluateBuildFreshness("2026-10-22T11:00:00.000Z", now);

    expect(result.stale).toBe(true);
    expect(result.message).toContain("npm run build");
  });

  it("stays silent when there is nothing to compare against", () => {
    const result = evaluateBuildFreshness(null, now);

    expect(result.stale).toBe(false);
    expect(result.message).toBe("");
  });

  it("stays silent on an unparsable timestamp instead of crying wolf", () => {
    const result = evaluateBuildFreshness("not-a-date", now);

    expect(result.stale).toBe(false);
  });
});
