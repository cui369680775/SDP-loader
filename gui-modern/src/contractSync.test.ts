import { describe, expect, it } from "vitest";
import { syncContractEnvironments, toContractEnvironments } from "./contractSync";
import type { TestEnvironmentConfig } from "./types";

function environment(overrides: Partial<TestEnvironmentConfig>): TestEnvironmentConfig {
  return {
    id: "",
    name: "",
    controllerHost: "",
    controllerPort: 60001,
    adminPort: 8080,
    controllerScheme: "https",
    businessBaseUrl: "",
    gatewayHost: "",
    gatewayPort: 0,
    csvPath: "",
    defaultUsername: "",
    defaultPassword: "",
    tlsInsecure: false,
    remoteEnabled: false,
    remotePullSec: 30,
    variables: {},
    ...overrides
  };
}

describe("toContractEnvironments", () => {
  it("maps the configured test environment to the contract shape", () => {
    const result = toContractEnvironments([
      environment({ id: "env-243", name: "243", controllerHost: "192.168.91.243", controllerPort: 60001 })
    ]);
    expect(result).toEqual([
      { id: "env-243", host: "192.168.91.243", port: 60001, wg_endpoint: "192.168.91.243:60002" }
    ]);
  });

  it("skips drafts without a host instead of sending an empty target", () => {
    const result = toContractEnvironments([environment({ id: "draft", name: "新测试环境 1" })]);
    expect(result).toEqual([]);
  });

  it("falls back to the default port and the name as id", () => {
    const result = toContractEnvironments([
      environment({ name: "uat", controllerHost: "192.0.2.10", controllerPort: 0 })
    ]);
    expect(result[0]).toEqual({ id: "uat", host: "192.0.2.10", port: 60001, wg_endpoint: "192.0.2.10:60002" });
  });

  it("deduplicates the same test environment", () => {
    const row = environment({ id: "same", controllerHost: "192.0.2.10" });
    expect(toContractEnvironments([row, { ...row }])).toHaveLength(1);
  });
});

describe("syncContractEnvironments", () => {
  it("retries while the Manager is still starting", async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls < 3) throw new Error("connection refused");
      return { ok: true } as Response;
    }) as typeof fetch;
    try {
      const ok = await syncContractEnvironments("http://127.0.0.1:18081", [
        { id: "243", host: "192.0.2.243", port: 60001, wg_endpoint: "192.0.2.243:60002" }
      ], { attempts: 4, retryDelayMs: 0 });
      expect(ok).toBe(true);
      expect(calls).toBe(3);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("does not call the Manager without an environment", async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return { ok: true } as Response; }) as typeof fetch;
    try {
      expect(await syncContractEnvironments("http://127.0.0.1:18081", [])).toBe(false);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });
});
