// WireGuard client-specialty planning: how many clients land on each Agent, and
// how long the business sub-run is expected to take.
//
// Both were useMemo bodies inside useAppShellJmxV5ExecutionController, where
// they could only be checked by reading. They are pure (inputs in, numbers
// out), and both have a failure mode that is expensive to discover late:
//
//   allocation  — a wrong split means one Agent takes 100 clients while the
//                 other idles, and the "capacity" figure measures the slowest
//                 laptop instead of the environment.
//   duration    — an underestimated duration makes the UI declare a timeout on
//                 a run that is still working, which reads as a product failure.
//
// Neither function writes state or calls fetch, so they are tested directly.

import { splitConcurrency, splitConcurrencyExactly } from "./runJob";

/** The subset of an Agent this module needs. */
export type WireGuardPlanAgent = {
  id: string;
  status?: string;
  name?: string;
  host?: string;
  base_url?: string;
};

export type WireGuardClientAllocation = {
  key: string;
  agent: WireGuardPlanAgent;
  label: string;
  /** The weight actually used: custom weights when they are valid, else 1 each. */
  weight: number;
  clientCount: number;
  /** Zero-based index of this Agent's first client in the global context. */
  contextStart: number;
  /** Zero-based index of its last client. */
  contextEnd: number;
  /** Human form of the same range, one-based: "1-50". */
  contextRange: string;
};

export type WireGuardClientPlanInput<A extends WireGuardPlanAgent = WireGuardPlanAgent> = {
  agents: A[];
  /** Configured client total; clamped to at least 1. */
  clientCount: number;
  /** Operator-entered percentages, keyed by agent id. */
  weights: Record<string, number>;
  // Generic over the caller's Agent type so a full Agent (with agent_port,
  // last_seen, ...) is accepted without widening anything here.
  labelFor: (agent: A) => string;
  /** Clamps a percentage into 0..100. */
  clampPercent: (value: number) => number;
};

/**
 * Split the client total across the online selected Agents.
 *
 * Custom weights are used only when they are *all* positive and sum to exactly
 * 100. Anything else (one blank field, a 99, a 120) falls back to an even
 * split: honouring a half-filled weight table silently gives an Agent zero
 * clients, which looks like "this Agent cannot take clients" rather than
 * "the weights are incomplete".
 *
 * Agents beyond the client count are dropped before allocation, so 3 Agents
 * with 2 clients produces two single-client entries rather than one Agent with
 * 2 clients and two with 0.
 */
export function planWireGuardClients<A extends WireGuardPlanAgent = WireGuardPlanAgent>(
  input: WireGuardClientPlanInput<A>
): Array<WireGuardClientAllocation & { agent: A }> {
  const online = (input.agents || []).filter((agent) => agent.status === "online");
  const clientTotal = Math.max(1, Number(input.clientCount || 1));
  // One client per Agent at most: an Agent cannot hold a fractional client, and
  // keeping empty Agents in the list would create zero-count rows.
  const active = online.slice(0, Math.max(1, clientTotal));
  const targetWeights = active.map((agent) => input.clampPercent(input.weights[agent.id] || 0));
  const totalWeight = targetWeights.reduce((sum, weight) => sum + weight, 0);
  const validCustomWeights = totalWeight === 100 && targetWeights.every((weight) => weight > 0);
  const effectiveWeights = validCustomWeights ? targetWeights : active.map(() => 1);
  const allocations = splitConcurrency(clientTotal, effectiveWeights);

  let offset = 0;
  const rows: Array<WireGuardClientAllocation & { agent: A }> = [];
  active.forEach((agent, index) => {
    const count = allocations[index] || 0;
    if (count <= 0) return;
    const start = offset;
    offset += count;
    rows.push({
      key: agent.id,
      agent,
      label: input.labelFor(agent),
      weight: effectiveWeights[index],
      clientCount: count,
      contextStart: start,
      contextEnd: start + count - 1,
      contextRange: `${start + 1}-${start + count}`
    });
  });
  return rows;
}

export type WireGuardBusinessPlanSecInput = {
  runMode: string | undefined;
  loadDurationSec: number | undefined;
  probeTimeoutSec: number | undefined;
  businessTimeoutSec: number | undefined;
  validationRounds: number;
  intervalSec: number;
  /** Concurrency actually executed by the client business run. */
  executionCount: number;
  parallelism: number;
  /** Per-Agent client counts from planWireGuardClients. */
  agentClientCounts: number[];
};

/**
 * Expected wall-clock seconds for the client-business sub-run.
 *
 * Validation mode is not "N rounds x interval": each round waits up to the
 * probe timeout, so one client costs
 *   (rounds - 1) * interval + timeout
 * and an Agent with more clients than its parallelism needs several such
 * batches. The maximum across Agents is the run's duration, because the Agents
 * run in parallel — summing them would overstate it by the Agent count.
 */
export function wireGuardBusinessPlanSec(input: WireGuardBusinessPlanSecInput): number {
  const mode = input.runMode || "validation";
  if (mode === "load") {
    // Load mode is wall-clock by definition; 5s is the floor so the UI never
    // shows a plan that finishes before the first sample.
    return Math.max(5, Number(input.loadDurationSec || 60));
  }
  const timeoutSec = Math.max(1, Number(input.probeTimeoutSec || input.businessTimeoutSec || 3));
  const perClientSec = Math.max(timeoutSec, (input.validationRounds - 1) * input.intervalSec + timeoutSec);
  const capacities = (input.agentClientCounts || []).map((count) => Math.max(1, Number(count) || 1));
  const allocations = capacities.length
    ? splitConcurrencyExactly(input.executionCount, capacities)
    : [input.executionCount];
  const parallelism = Math.max(1, Number(input.parallelism || 1));
  const longestNodeSec = allocations.reduce((longest, clients) => (
    Math.max(longest, Math.ceil(Math.max(0, clients) / parallelism) * perClientSec)
  ), 0);
  return Math.max(perClientSec, longestNodeSec);
}
