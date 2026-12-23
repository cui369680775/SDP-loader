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

  it("adds the fixed stability login/logout cycle to older stored models", () => {
    const originalStorage = globalThis.localStorage;
    const oldRealBusiness = {
      ...DEFAULT_MODEL.realBusiness,
      scenarios: DEFAULT_MODEL.realBusiness.scenarios.filter((scenario) => scenario.id !== "real-login-logout-cycle")
    };
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: () => JSON.stringify({ ...DEFAULT_MODEL, realBusiness: oldRealBusiness }) }
    });

    const model = loadModel();
    expect(model.realBusiness.scenarios.some((scenario) => scenario.id === "real-login-logout-cycle")).toBe(true);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
  });

  describe("legacy shared port migration", () => {
    const withStored = (tunnel: Record<string, unknown>, business?: Record<string, unknown>) => {
      const originalStorage = globalThis.localStorage;
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem: () => JSON.stringify({ ...DEFAULT_MODEL, tunnel: { ...DEFAULT_MODEL.tunnel, ...tunnel }, business: business ? { ...DEFAULT_MODEL.business, ...business } : undefined })
        }
      });
      return () => Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });
    };

    it("moves the shared 5201 default apart so throughput and new-connection tasks stop colliding", () => {
      const restore = withStored({ port: 5201 }, { mockServerPort: undefined } as any);
      const model = loadModel();
      restore();

      expect(model.tunnel.port).toBe(10021);
      expect(model.business.mockServerPort).toBe(10022);
      expect(model.tunnel.port).not.toBe(model.business.mockServerPort);
    });

    it("keeps a user chosen iperf port untouched", () => {
      const restore = withStored({ port: 5301 });
      const model = loadModel();
      restore();

      expect(model.tunnel.port).toBe(5301);
      expect(model.business.mockServerPort).toBe(10022);
    });

    it("migrates the reversed 10022/10027 generation back onto the 10021/10022 contract", () => {
      const restore = withStored({ port: 10022 }, { mockServerPort: 10027 });
      const model = loadModel();
      restore();

      expect(model.tunnel.port).toBe(10021);
      expect(model.business.mockServerPort).toBe(10022);
    });

    it("migrates the 10020/10021 generation and its seed app ports", () => {
      const originalStorage = globalThis.localStorage;
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem: () => JSON.stringify({
            ...DEFAULT_MODEL,
            tunnel: { ...DEFAULT_MODEL.tunnel, port: 10020 },
            business: { ...DEFAULT_MODEL.business, mockServerPort: 10021 },
            seedData: { ...DEFAULT_MODEL.seedData, iperfAppPort: 10020, mockAppPort: 10021 }
          })
        }
      });
      const model = loadModel();
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalStorage });

      expect(model.tunnel.port).toBe(10021);
      expect(model.business.mockServerPort).toBe(10022);
      expect(model.seedData.iperfAppPort).toBe(10021);
      expect(model.seedData.mockAppPort).toBe(10022);
    });

    it("leaves a custom port pair untouched so operators keep control", () => {
      const restore = withStored({ port: 10023 }, { mockServerPort: 10024 });
      const model = loadModel();
      restore();

      expect(model.tunnel.port).toBe(10023);
      expect(model.business.mockServerPort).toBe(10024);
    });

    it("stops rewriting once the config already carries a dedicated mock port", () => {
      const restore = withStored({ port: 5201 }, { mockServerPort: 5201 });
      const model = loadModel();
      restore();

      expect(model.tunnel.port).toBe(5201);
      expect(model.business.mockServerPort).toBe(5201);
    });
  });
});
