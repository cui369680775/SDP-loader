import { describe, expect, it } from "vitest";
import { semanticVersionAtLeast } from "./version";

describe("semanticVersionAtLeast", () => {
  it("ignores the fourth build component", () => {
    expect(semanticVersionAtLeast("0.6.0.99", "0.6.0.1")).toBe(true);
    expect(semanticVersionAtLeast("v0.6.0.1", "0.6.0")).toBe(true);
    expect(semanticVersionAtLeast("0.5.9.999", "0.6.0")).toBe(false);
  });
});
