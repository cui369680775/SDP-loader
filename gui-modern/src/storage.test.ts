import { describe, expect, it } from "vitest";
import legacyConfig from "../../testdata/workload/legacy-config-v1.json";
import { DEFAULT_MODEL } from "./defaults_jmx";
import { loadModel, saveModel, serializePersistedModel } from "./storage";

describe("serializePersistedModel", () => {
  it("does not retain transient run data", () => {
    const persisted = serializePersistedModel({ ...DEFAULT_MODEL, run: { ...DEFAULT_MODEL.run, executionLog: "large execution output" } } as any);

    expect(persisted.run).not.toHaveProperty("executionLog");
  });

  it("does not persist Prometheus bearer tokens", () => {
    const persisted = serializePersistedModel({
      ...DEFAULT_MODEL,
      monitoring: {
        ...DEFAULT_MODEL.monitoring,
        prometheusBearerToken: "legacy-secret",
        nodes: [{ node_id: "app-01", source: "prometheus", prometheus_url: "https://prometheus.example", prometheus_bearer_token: "node-secret" }]
      }
    } as any);

    expect(persisted.monitoring.prometheusBearerToken).toBe("");
    expect(persisted.monitoring.nodes[0].prometheus_bearer_token).toBe("");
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

  it("loads the frozen legacy workload fields without dropping their values", () => {
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: () => JSON.stringify(legacyConfig) }
    });

    const model = loadModel();

    expect(model.realBusiness).toMatchObject({ totalConcurrency: 100, rampUpSec: 60, steadySec: 300 });
    expect(model.mixedScenario).toMatchObject({ onlineUsers: 100, activeUsers: 50, refreshIntervalSec: 20 });
    expect(model.wireguardClientSim).toMatchObject({ clientCount: 1000, executionClientCount: 200, businessIntervalSec: 30 });
    expect(model.workloadPlan).toMatchObject({
      kind: "active",
      population: { target_online_users: 100, ramp_up_sec: 60, hold_sec: 300 },
      behaviors: [{ active_users: 50, mode: "interval", interval_sec: 30, flow_ref: "real-online-business" }]
    });
    expect(model.workloadMigrationWarnings).toHaveLength(2);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
  });
});
