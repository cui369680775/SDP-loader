// Pure planning for the client-pool business sub-run.
//
// startWireGuardClientsBusiness() does four things at once: decide which pools
// may take part, decide the offer rate for a capacity run, split clients across
// pools, and guard that the business targets are actually reachable. All four
// are arithmetic on numbers the page already has, and all four have produced
// real operator-visible mistakes:
//
//   - offer rate: a "new connections" run asks for 1.25x the target so the
//     measured rate can reach it; using the target directly reports a capacity
//     that the environment can never hit. A "concurrent connections" run is the
//     opposite: each namespace is its own process, so the dial rate has to be
//     divided by the client count or the accept queue saturates and every
//     dial times out.
//   - duration: capacity runs use their own duration, steady runs use the
//     configured load duration, and neither may go below 5s or the sampler
//     reports on an empty window.
//   - split: the sum of per-pool clients must equal the requested total, and a
//     pool that rounds to zero must not be dispatched at all.
//   - host coverage: a target that is neither in the context allowIps nor in
//     the pool's observed routes will be black-holed by the tunnel; failing
//     before dispatch beats reading "0 successful requests" afterwards.
//
// Everything here is input -> output. The network calls, logging and React
// state stay in the controller.

import { newConnectionOfferCps } from "./acceptanceTask";
import { allocateWireGuardParticipants } from "./appShellDataHelpers";
import { splitConcurrencyExactly } from "./runJob";

export type BusinessClientJobLike = {
  agentId: string;
  jobId: string;
  status?: string;
  label?: string;
  plannedClients?: number;
  summary?: { created_clients?: number; ready_clients?: number; [key: string]: unknown };
  poolSnapshot?: { alive_clients?: number; [key: string]: unknown };
};

export type BusinessPoolSelection<J extends BusinessClientJobLike> = {
  /** Jobs that may receive clients, with ready_clients filled from live health. */
  jobs: J[];
  alivePoolClients: number;
  availableClientCount: number;
  requestedClientCount: number;
};

export type BusinessPoolSelectionResult<J extends BusinessClientJobLike> =
  | ({ ok: true } & BusinessPoolSelection<J>)
  | { ok: false; error: string };

/**
 * Pick the pools that may take part and check the request against them.
 *
 * A pool qualifies when it finished creating, or when its asset still reports
 * alive clients. For a capacity run only the pools on the selected Agents take
 * part; a steady run uses every pool it can see.
 */
export function selectClientBusinessPools<J extends BusinessClientJobLike>(input: {
  jobs: J[];
  healthRows: Array<{ key: string; ready?: boolean }>;
  /** Only applied for capacity runs. */
  capacity: boolean;
  selectedAgentIds: string[];
  /** capacity.clientCount, or the configured execution count when absent. */
  requestedByCapacity?: number;
  configuredClientCount: number;
  /** Injected so the caller keeps a single implementation of the ready rule. */
  usableClients: (job: J, healthRows: Array<{ key: string; ready?: boolean }>) => number | undefined;
}): BusinessPoolSelectionResult<J> {
  const healthRows = input.healthRows || [];
  const jobs = (input.jobs || [])
    .filter((job) => !input.capacity || (input.selectedAgentIds || []).includes(job.agentId))
    .filter((job) => job.status === "done" || Number(job.poolSnapshot?.alive_clients || 0) > 0)
    .map((job) => ({
      ...job,
      summary: {
        ...job.summary,
        ready_clients: input.usableClients(job, healthRows) ?? 0
      }
    }));
  if (!jobs.length) {
    return { ok: false, error: "请先创建完成客户端专项池" };
  }
  const alivePoolClients = jobs.reduce((sum, job) => sum + Math.max(
    Number(job.poolSnapshot?.alive_clients || 0),
    Number(job.summary?.created_clients || 0),
    Number(job.plannedClients || 0)
  ), 0);
  const readyRows = healthRows.filter((row) => row.ready).length;
  // A capacity run must stay inside the pool that is actually alive; a steady
  // run may also count ready tunnels, because it can keep a client online.
  const availableClientCount = input.capacity
    ? alivePoolClients
    : Math.max(1, readyRows, alivePoolClients);
  const requestedClientCount = Math.max(1, Number(input.requestedByCapacity || input.configuredClientCount));
  if (requestedClientCount > availableClientCount) {
    return {
      ok: false,
      error: `执行客户端数 ${requestedClientCount} 超过客户端池可用数量 ${availableClientCount}，请扩大客户端池或降低执行客户端数。`
    };
  }
  return { ok: true, jobs, alivePoolClients, availableClientCount, requestedClientCount };
}

export type CapacityOfferRpsInput = {
  metric?: string;
  targetRps?: number;
  dialRps?: number;
  clientCount: number;
  loadTargetRps?: number;
};

/**
 * The rate to *offer* from the whole pool for the current capacity metric.
 *
 * - new_connections: 1.25x the target, so the measured rate can reach it.
 * - concurrent_connections: dialRps spread evenly over the namespaces, because
 *   rps is per-process and a burst hits the target's accept queue at once.
 * - otherwise: the configured steady-state rate.
 */
export function capacityOfferRps(input: CapacityOfferRpsInput): number {
  if (input.metric === "new_connections") {
    return newConnectionOfferCps(Number(input.targetRps || 0));
  }
  if (input.metric === "concurrent_connections") {
    const clients = Number(input.clientCount || 0);
    return clients > 0 ? Math.max(0, Number(input.dialRps || 0)) / clients : 0;
  }
  return Number(input.loadTargetRps || 0);
}

/**
 * Duration of one business stage. 5s is the floor for both paths: a shorter
 * window leaves the sampler with nothing to report.
 */
export function clientBusinessStageDurationSec(input: {
  capacity?: { durationSec?: number };
  loadDurationSec?: number;
}): number {
  const configured = input.capacity
    ? Number(input.capacity.durationSec || 0)
    : Number(input.loadDurationSec || 60);
  return Math.max(5, configured);
}

/** Stage label, kept next to the duration because both branch on the same mode. */
export function clientBusinessStageName(input: {
  capacity?: { metric?: string };
  mode: string;
}): string {
  if (input.capacity) {
    return input.capacity.metric === "concurrent_connections"
      ? "最大并发连接验收"
      : "新建连接速率验收";
  }
  return input.mode === "validation" ? "连通与策略验收" : "多客户端业务压测";
}

/**
 * How long the phase poller waits for every namespace to reach a terminal
 * state before it converges on whatever samples it has. The extra 3 minutes
 * covers pool-side startup; without a bound the page sits on "connecting"
 * forever when an Agent loses its netns processes.
 */
export function clientBusinessStageWatchdogMs(input: {
  capacity?: { durationSec?: number };
  loadDurationSec?: number;
}): number {
  return clientBusinessStageDurationSec(input) * 1000 + 180000;
}

export type BusinessStagePlan<J extends BusinessClientJobLike = BusinessClientJobLike> = {
  participatingClients: number;
  executable: Array<{ job: J; clients: number }>;
  /** Held-open connections per executable pool; empty unless it is a capacity run. */
  connectionAllocations: number[];
  /** Per-process offer rate. */
  rpsPerClient: number;
};

/**
 * Split one stage's clients (and, for a concurrent-connection run, its
 * connections) across the pools that will actually be dispatched.
 *
 * Weighted capacity runs reuse the configured pool weights so the stage matches
 * what the pool was built for; steady runs split in proportion to pool size.
 * A pool that rounds to zero clients is dropped: dispatching it would start a
 * namespace business process with nothing to do.
 */
export function planClientBusinessStage<J extends BusinessClientJobLike = BusinessClientJobLike>(input: {
  capacity?: { metric?: string; totalConnections?: number };
  participatingClients: number;
  jobs: J[];
  selectedAgentIds: string[];
  weights: Record<string, number>;
  stageRps: number;
}): BusinessStagePlan<J> {
  const participatingClients = Math.max(0, Number(input.participatingClients || 0));
  const clientAllocations = input.capacity
    ? allocateWireGuardParticipants(
        participatingClients,
        input.jobs,
        input.selectedAgentIds || [],
        input.weights
      )
    : splitConcurrencyExactly(
        participatingClients,
        input.jobs.map((job) => Math.max(1, Number(job.summary?.created_clients || job.plannedClients || 1)))
      );
  const executable = input.jobs
    .map((job, index) => ({ job, clients: clientAllocations[index] || 0 }))
    .filter((item) => item.clients > 0);
  const connectionAllocations = input.capacity?.metric === "concurrent_connections" && input.capacity.totalConnections
    ? splitConcurrencyExactly(input.capacity.totalConnections, executable.map((item) => item.clients))
    : [];
  const rpsPerClient = input.capacity?.metric === "new_connections"
    ? input.stageRps / Math.max(1, participatingClients)
    : input.stageRps;
  return { participatingClients, executable, connectionAllocations, rpsPerClient };
}

/**
 * Wall-clock a pool's business job is expected to take. A load run is bounded
 * by the stage duration; a validation run finishes when every client has done
 * its rounds, so a pool with more clients than its parallelism needs several
 * batches.
 */
export function clientBusinessJobDurationSec(input: {
  mode: string;
  stageDurationSec: number;
  clients: number;
  parallelism: number;
}): number {
  if (input.mode === "load") return input.stageDurationSec;
  const parallelism = Math.max(1, Number(input.parallelism || 1));
  return Math.ceil(Math.max(0, Number(input.clients || 0)) / parallelism) * input.stageDurationSec;
}

/**
 * Hosts the pool has actually been told to route, taken from the namespace
 * health rows (allowIps plus the kernel routing table entries).
 */
export function observedBusinessRouteHosts(rows: Array<{
  allowedIps?: unknown;
  observedRoutes?: string[];
}>): string[] {
  const hosts = new Set<string>();
  for (const row of rows || []) {
    const allowed = Array.isArray(row.allowedIps)
      ? row.allowedIps
      : String(row.allowedIps || "").split(",");
    for (const item of allowed) {
      const host = String(item || "").trim().split("/")[0];
      if (host) hosts.add(host);
    }
    for (const route of row.observedRoutes || []) {
      const host = String(route || "").trim().split(/\s+/)[0].split("/")[0];
      if (host) hosts.add(host);
    }
  }
  return Array.from(hosts);
}

/**
 * Compare the business targets against what the tunnel will route.
 *
 * An empty known-set means "we have nothing to compare with" (no context yet,
 * or a pool that has not reported routes); charging every target as missing
 * there would block runs that are in fact fine, so those checks are skipped.
 */
export function businessHostCoverage(input: {
  targetHosts: string[];
  allowedIps: string[];
  observedRouteHosts: string[];
}): { missingAllowed: string[]; missingRouted: string[] } {
  const allowed = new Set((input.allowedIps || []).filter(Boolean));
  const routed = new Set((input.observedRouteHosts || []).filter(Boolean));
  const targets = input.targetHosts || [];
  return {
    missingAllowed: allowed.size ? targets.filter((host) => !allowed.has(host)) : [],
    missingRouted: routed.size ? targets.filter((host) => !routed.has(host)) : []
  };
}
