import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "./defaults_jmx";
import { saveModel, serializePersistedModel } from "./storage";

describe("serializePersistedModel", () => {
  it("does not retain transient run data", () => {
    const persisted = serializePersistedModel({ ...DEFAULT_MODEL, run: { ...DEFAULT_MODEL.run, executionLog: "large execution output" } } as any);

    expect(persisted.run).not.toHaveProperty("executionLog");
  });

  it("retries quota failures with a compact snapshot", () => {
    const writes: string[] = [];
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        setItem: (_key: string, value: string) => {
          writes.push(value);
          if (writes.length === 1) throw new DOMException("quota", "QuotaExceededError");
        }
      }
    });

    expect(() => saveModel(DEFAULT_MODEL)).not.toThrow();
    expect(writes).toHaveLength(2);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
  });
});
