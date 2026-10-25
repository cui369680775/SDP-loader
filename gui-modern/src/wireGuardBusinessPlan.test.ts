import { describe, expect, it } from "vitest";
import { businessHostCoverage, capacityOfferRps, clientBusinessJobDurationSec, clientBusinessStageDurationSec, clientBusinessStageName, clientBusinessStageWatchdogMs, observedBusinessRouteHosts, planClientBusinessStage, selectClientBusinessPools, type BusinessClientJobLike } from "./wireGuardBusinessPlan";

const pool = (jobId: string, over: Partial<BusinessClientJobLike> = {}): BusinessClientJobLike => ({
  agentId: `agent-${jobId}`,
  jobId,
  status: "done",
  label: `池${jobId}`,
  plannedClients: 100,
  summary: { created_clients: 100, ready_clients: 100 },
  ...over
});

const usable = (job: BusinessClientJobLike, rows: Array<{ key: string; ready?: boolean }>) => {
  const mine = rows.filter((row) => row.key.startsWith(`${job.jobId}-`));
  const count = Math.max(Number(job.summary?.created_clients || 0), Number(job.plannedClients || 0));
  if (mine.length === count && count > 0) return mine.filter((row) => row.ready).length;
  return typeof job.summary?.ready_clients === "number" ? job.summary.ready_clients : undefined;
};

describe("selectClientBusinessPools", () => {
  it("refuses to start without a finished pool", () => {
    const result = selectClientBusinessPools({
      jobs: [pool("a", { status: "running" })],
      healthRows: [],
      capacity: false,
      selectedAgentIds: [],
      configuredClientCount: 10,
      usableClients: usable
    });
    expect(result).toEqual({ ok: false, error: "请先创建完成客户端专项池" });
  });

  it("keeps a pool that is still creating when its asset reports alive clients", () => {
    const result = selectClientBusinessPools({
      jobs: [pool("a", { status: "running", poolSnapshot: { alive_clients: 100 } })],
      healthRows: [],
      capacity: false,
      selectedAgentIds: [],
      configuredClientCount: 10,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
  });

  it("drops pools on Agents that are not selected from a capacity run", () => {
    const jobs = [pool("a"), pool("b")];
    const result = selectClientBusinessPools({
      jobs,
      healthRows: [],
      capacity: true,
      selectedAgentIds: ["agent-a"],
      configuredClientCount: 10,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.jobs.map((job) => job.jobId)).toEqual(["a"]);
  });

  it("keeps every pool for a steady run even when Agents are deselected", () => {
    const result = selectClientBusinessPools({
      jobs: [pool("a"), pool("b")],
      healthRows: [],
      capacity: false,
      selectedAgentIds: ["agent-a"],
      configuredClientCount: 10,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.jobs).toHaveLength(2);
  });

  it("fills ready_clients from live health rows rather than the creation summary", () => {
    const rows = [
      { key: "a-001", ready: true },
      { key: "a-002", ready: false }
    ];
    const result = selectClientBusinessPools({
      jobs: [pool("a", { plannedClients: 2, summary: { created_clients: 2, ready_clients: 2 } })],
      healthRows: rows,
      capacity: false,
      selectedAgentIds: [],
      configuredClientCount: 1,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    // The creation summary said 2 ready; only one tunnel really is.
    if (result.ok) expect(result.jobs[0].summary?.ready_clients).toBe(1);
  });

  it("falls back to zero ready clients when the pool reports nothing", () => {
    const result = selectClientBusinessPools({
      jobs: [pool("a", { plannedClients: 0, summary: {} })],
      healthRows: [],
      capacity: false,
      selectedAgentIds: [],
      configuredClientCount: 1,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.jobs[0].summary?.ready_clients).toBe(0);
  });

  it("sums pool capacity from the largest of alive/created/planned", () => {
    const result = selectClientBusinessPools({
      jobs: [
        pool("a", { plannedClients: 50, summary: { created_clients: 80 }, poolSnapshot: { alive_clients: 70 } }),
        pool("b", { plannedClients: 30, summary: { created_clients: 30 } })
      ],
      healthRows: [],
      capacity: true,
      selectedAgentIds: ["agent-a", "agent-b"],
      configuredClientCount: 10,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      // 80 (created beats alive 70 and planned 50) + 30
      expect(result.alivePoolClients).toBe(110);
    }
  });

  it("counts ready tunnels as capacity for a steady run", () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ key: `a-${i}`, ready: true }));
    const result = selectClientBusinessPools({
      jobs: [pool("a", { plannedClients: 10, summary: { created_clients: 10 } })],
      healthRows: rows,
      capacity: false,
      selectedAgentIds: [],
      configuredClientCount: 10,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.availableClientCount).toBe(40);
  });

  it("does not let ready tunnels exceed a capacity run's alive pool", () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ key: `a-${i}`, ready: true }));
    const result = selectClientBusinessPools({
      jobs: [pool("a", { plannedClients: 10, summary: { created_clients: 10 } })],
      healthRows: rows,
      capacity: true,
      selectedAgentIds: ["agent-a"],
      configuredClientCount: 10,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.availableClientCount).toBe(10);
  });

  it("reports the requested/available pair when the request is too large", () => {
    const result = selectClientBusinessPools({
      jobs: [pool("a", { plannedClients: 10, summary: { created_clients: 10 } })],
      healthRows: [],
      capacity: true,
      selectedAgentIds: ["agent-a"],
      requestedByCapacity: 50,
      configuredClientCount: 10,
      usableClients: usable
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("执行客户端数 50 超过客户端池可用数量 10，请扩大客户端池或降低执行客户端数。");
  });

  it("prefers the capacity request over the configured execution count", () => {
    const result = selectClientBusinessPools({
      jobs: [pool("a")],
      healthRows: [],
      capacity: true,
      selectedAgentIds: ["agent-a"],
      requestedByCapacity: 40,
      configuredClientCount: 100,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.requestedClientCount).toBe(40);
  });

  it("clamps a zero request to one client", () => {
    const result = selectClientBusinessPools({
      jobs: [pool("a")],
      healthRows: [],
      capacity: false,
      selectedAgentIds: [],
      configuredClientCount: 0,
      usableClients: usable
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.requestedClientCount).toBe(1);
  });
});

describe("capacityOfferRps", () => {
  it("offers 1.25x the target for new connections", () => {
    expect(capacityOfferRps({ metric: "new_connections", targetRps: 200, clientCount: 10 })).toBe(250);
  });

  it("never offers less than 1.25x for a zero target", () => {
    expect(capacityOfferRps({ metric: "new_connections", targetRps: 0, clientCount: 10 })).toBe(2);
  });

  it("divides the dial rate across namespaces for concurrent connections", () => {
    expect(capacityOfferRps({ metric: "concurrent_connections", dialRps: 500, clientCount: 100 })).toBe(5);
  });

  it("returns zero dial rate when there are no clients", () => {
    expect(capacityOfferRps({ metric: "concurrent_connections", dialRps: 500, clientCount: 0 })).toBe(0);
  });

  it("uses the steady-state rate for a load run", () => {
    expect(capacityOfferRps({ metric: undefined, loadTargetRps: 42, clientCount: 10 })).toBe(42);
  });
});

describe("clientBusinessStageDurationSec", () => {
  it("uses the capacity duration when present", () => {
    expect(clientBusinessStageDurationSec({ capacity: { durationSec: 120 }, loadDurationSec: 60 })).toBe(120);
  });

  it("floors a capacity duration at 5s", () => {
    expect(clientBusinessStageDurationSec({ capacity: { durationSec: 2 } })).toBe(5);
    expect(clientBusinessStageDurationSec({ capacity: {} })).toBe(5);
  });

  it("defaults a steady run to 60s", () => {
    expect(clientBusinessStageDurationSec({})).toBe(60);
  });

  it("floors a steady run at 5s", () => {
    expect(clientBusinessStageDurationSec({ loadDurationSec: 1 })).toBe(5);
  });
});

describe("clientBusinessStageName", () => {
  it("names a capacity stage by its metric", () => {
    expect(clientBusinessStageName({ capacity: { metric: "concurrent_connections" }, mode: "load" })).toBe("最大并发连接验收");
    expect(clientBusinessStageName({ capacity: { metric: "new_connections" }, mode: "load" })).toBe("新建连接速率验收");
  });

  it("distinguishes validation from a steady load run", () => {
    expect(clientBusinessStageName({ mode: "validation" })).toBe("连通与策略验收");
    expect(clientBusinessStageName({ mode: "load" })).toBe("多客户端业务压测");
  });
});

describe("clientBusinessStageWatchdogMs", () => {
  it("adds three minutes of startup slack to the stage duration", () => {
    expect(clientBusinessStageWatchdogMs({ capacity: { durationSec: 100 } })).toBe(100_000 + 180_000);
    expect(clientBusinessStageWatchdogMs({ loadDurationSec: 60 })).toBe(60_000 + 180_000);
  });

  it("still gives the floor duration plus slack", () => {
    expect(clientBusinessStageWatchdogMs({ capacity: { durationSec: 1 } })).toBe(5_000 + 180_000);
  });
});

describe("planClientBusinessStage", () => {
  // Capacity splits are bounded by ready_clients, so the fixture has to carry
  // the capacity it claims: a pool of 300 cannot take 200 without 200 ready.
  const sized = (jobId: string, clients: number) => pool(jobId, {
    plannedClients: clients,
    summary: { created_clients: clients, ready_clients: clients }
  });
  // A weighted capacity split is bounded by each Agent's ready_clients, so the
  // capacity fixture has to be able to honour a 50/50 split of the request.
  const jobs = [sized("a", 100), sized("b", 300)];
  const capacityJobs = [sized("a", 200), sized("b", 200)];
  const weights = { "agent-a": 50, "agent-b": 50 };
  const agentIds = ["agent-a", "agent-b"];

  it("splits a steady run in proportion to pool size", () => {
    const plan = planClientBusinessStage({
      participatingClients: 400,
      jobs,
      selectedAgentIds: agentIds,
      weights,
      stageRps: 0
    });
    expect(plan.executable.map((item) => item.clients)).toEqual([100, 300]);
  });

  it("splits a capacity run by the configured weights", () => {
    const plan = planClientBusinessStage({
      capacity: { metric: "new_connections" },
      participatingClients: 400,
      jobs: capacityJobs,
      selectedAgentIds: agentIds,
      weights,
      stageRps: 500
    });
    expect(plan.executable.map((item) => item.clients)).toEqual([200, 200]);
  });

  it("drops a pool that rounds to zero clients", () => {
    const plan = planClientBusinessStage({
      participatingClients: 1,
      jobs,
      selectedAgentIds: agentIds,
      weights,
      stageRps: 0
    });
    expect(plan.executable.length).toBeGreaterThan(0);
    expect(plan.executable.every((item) => item.clients > 0)).toBe(true);
    expect(plan.executable.reduce((sum, item) => sum + item.clients, 0)).toBe(1);
  });

  it("divides the offer rate across participating clients for new connections", () => {
    const plan = planClientBusinessStage({
      capacity: { metric: "new_connections" },
      participatingClients: 400,
      jobs: capacityJobs,
      selectedAgentIds: agentIds,
      weights,
      stageRps: 400
    });
    expect(plan.rpsPerClient).toBe(1);
  });

  it("does not divide the rate for other metrics", () => {
    const plan = planClientBusinessStage({
      capacity: { metric: "concurrent_connections" },
      participatingClients: 400,
      jobs: capacityJobs,
      selectedAgentIds: agentIds,
      weights,
      stageRps: 12
    });
    expect(plan.rpsPerClient).toBe(12);
  });

  it("allocates held-open connections per pool for a concurrent run", () => {
    const plan = planClientBusinessStage({
      capacity: { metric: "concurrent_connections", totalConnections: 1000 },
      participatingClients: 400,
      jobs: capacityJobs,
      selectedAgentIds: agentIds,
      weights,
      stageRps: 0
    });
    expect(plan.connectionAllocations.reduce((sum, n) => sum + n, 0)).toBe(1000);
    expect(plan.connectionAllocations).toHaveLength(plan.executable.length);
  });

  it("returns no connection allocation for a new-connection run", () => {
    const plan = planClientBusinessStage({
      capacity: { metric: "new_connections", totalConnections: 1000 },
      participatingClients: 400,
      jobs: capacityJobs,
      selectedAgentIds: agentIds,
      weights,
      stageRps: 0
    });
    expect(plan.connectionAllocations).toEqual([]);
  });

  it("leaves connections unallocated when the total is zero", () => {
    const plan = planClientBusinessStage({
      capacity: { metric: "concurrent_connections", totalConnections: 0 },
      participatingClients: 400,
      jobs: capacityJobs,
      selectedAgentIds: agentIds,
      weights,
      stageRps: 0
    });
    expect(plan.connectionAllocations).toEqual([]);
  });

  it("stays inside the requested total even when weights are uneven", () => {
    const plan = planClientBusinessStage({
      capacity: { metric: "new_connections" },
      participatingClients: 301,
      jobs: [sized("a", 400), sized("b", 400), sized("c", 400)],
      selectedAgentIds: ["agent-a", "agent-b", "agent-c"],
      weights: { "agent-a": 50, "agent-b": 30, "agent-c": 20 },
      stageRps: 0
    });
    expect(plan.executable.reduce((sum, item) => sum + item.clients, 0)).toBe(301);
  });
});

describe("clientBusinessJobDurationSec", () => {
  it("uses the stage duration for a load run", () => {
    expect(clientBusinessJobDurationSec({ mode: "load", stageDurationSec: 60, clients: 100, parallelism: 4 })).toBe(60);
  });

  it("multiplies by batches for a validation run", () => {
    expect(clientBusinessJobDurationSec({ mode: "validation", stageDurationSec: 3, clients: 10, parallelism: 4 })).toBe(9);
  });

  it("treats zero parallelism as one", () => {
    expect(clientBusinessJobDurationSec({ mode: "validation", stageDurationSec: 3, clients: 3, parallelism: 0 })).toBe(9);
  });

  it("returns zero for a pool with no clients", () => {
    expect(clientBusinessJobDurationSec({ mode: "validation", stageDurationSec: 3, clients: 0, parallelism: 4 })).toBe(0);
  });
});

describe("observedBusinessRouteHosts", () => {
  it("merges allowIps and route table hosts", () => {
    const hosts = observedBusinessRouteHosts([
      { allowedIps: ["10.0.0.1", "10.0.0.2/32"], observedRoutes: ["10.0.0.1/32 dev wg0 scope link"] },
      { allowedIps: "10.0.0.3, 10.0.0.4/24", observedRoutes: ["10.0.0.5 dev wg1"] }
    ]);
    expect(hosts.sort()).toEqual(["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"]);
  });

  it("deduplicates hosts seen in both sources", () => {
    const hosts = observedBusinessRouteHosts([
      { allowedIps: ["10.0.0.1"], observedRoutes: ["10.0.0.1 dev wg0"] }
    ]);
    expect(hosts).toEqual(["10.0.0.1"]);
  });

  it("ignores blank entries", () => {
    expect(observedBusinessRouteHosts([{ allowedIps: "", observedRoutes: ["", "  "] }])).toEqual([]);
  });
});

describe("businessHostCoverage", () => {
  it("reports a target missing from allowIps", () => {
    const result = businessHostCoverage({
      targetHosts: ["10.0.0.1", "10.0.0.9"],
      allowedIps: ["10.0.0.1"],
      observedRouteHosts: []
    });
    expect(result.missingAllowed).toEqual(["10.0.0.9"]);
  });

  it("reports a target missing from the pool routes", () => {
    const result = businessHostCoverage({
      targetHosts: ["10.0.0.1", "10.0.0.9"],
      allowedIps: [],
      observedRouteHosts: ["10.0.0.1"]
    });
    expect(result.missingRouted).toEqual(["10.0.0.9"]);
  });

  it("skips the allowIps check when the context has no allowIps", () => {
    const result = businessHostCoverage({ targetHosts: ["10.0.0.9"], allowedIps: [], observedRouteHosts: [] });
    expect(result.missingAllowed).toEqual([]);
  });

  it("skips the route check when the pool reported no routes", () => {
    const result = businessHostCoverage({ targetHosts: ["10.0.0.9"], allowedIps: ["10.0.0.9"], observedRouteHosts: [] });
    expect(result.missingRouted).toEqual([]);
  });

  it("passes when every target is covered", () => {
    const result = businessHostCoverage({
      targetHosts: ["10.0.0.1"],
      allowedIps: ["10.0.0.1"],
      observedRouteHosts: ["10.0.0.1"]
    });
    expect(result).toEqual({ missingAllowed: [], missingRouted: [] });
  });
});
