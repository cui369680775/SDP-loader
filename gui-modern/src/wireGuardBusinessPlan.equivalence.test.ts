import { describe, expect, it } from "vitest";
import { selectClientBusinessPools, type BusinessClientJobLike } from "./wireGuardBusinessPlan";

// The inline computation that selectClientBusinessPools replaced. Kept here as
// an oracle: if the refactor ever drifts from it, this comparison fails and
// shows the exact input.
const usable = (job: BusinessClientJobLike, rows: Array<{ key: string; ready?: boolean }>) => {
  const mine = rows.filter((row) => row.key.startsWith(`${job.jobId}-`));
  const count = Math.max(Number(job.summary?.created_clients || 0), Number(job.plannedClients || 0));
  if (mine.length === count && count > 0) return mine.filter((row) => row.ready).length;
  return typeof job.summary?.ready_clients === "number" ? job.summary.ready_clients : undefined;
};

function oracle(input: {
  jobs: BusinessClientJobLike[];
  rows: Array<{ key: string; ready?: boolean }>;
  capacity?: { clientCount?: number };
  selectedAgentIds: string[];
  clientExecutionCount: number;
}) {
  const capacity = input.capacity;
  const jobs = input.jobs
    .filter((job) => !capacity || input.selectedAgentIds.includes(job.agentId))
    .filter((job) => job.status === "done" || (job.poolSnapshot && Number(job.poolSnapshot.alive_clients || 0) > 0))
    .map((job) => ({ ...job, summary: { ...job.summary, ready_clients: usable(job, input.rows) ?? 0 } }));
  if (!jobs.length) return { ok: false as const, error: "请先创建完成客户端专项池" };
  const readyRows = input.rows.filter((row) => row.ready);
  const alivePoolClients = jobs.reduce((sum, job) => sum + Math.max(
    Number(job.poolSnapshot?.alive_clients || 0),
    Number(job.summary?.created_clients || 0),
    Number(job.plannedClients || 0)
  ), 0);
  const availableClientCount = capacity ? alivePoolClients : Math.max(1, readyRows.length, alivePoolClients);
  const requestedClientCount = Math.max(1, Number(capacity?.clientCount || input.clientExecutionCount));
  if (requestedClientCount > availableClientCount) {
    return { ok: false as const, error: `执行客户端数 ${requestedClientCount} 超过客户端池可用数量 ${availableClientCount}，请扩大客户端池或降低执行客户端数。` };
  }
  return { ok: true as const, jobs, alivePoolClients, availableClientCount, requestedClientCount };
}

// Deterministic PRNG so a failure is reproducible.
function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("selectClientBusinessPools equivalence with the inline original", () => {
  it("matches the oracle across 300 randomized inputs", () => {
    for (let iteration = 0; iteration < 300; iteration++) {
      const random = rng(iteration + 1);
      const poolCount = 1 + Math.floor(random() * 3);
      const jobs: BusinessClientJobLike[] = Array.from({ length: poolCount }, (_, i) => {
        const planned = Math.floor(random() * 200);
        const created = Math.floor(random() * 250);
        const alive = random() < 0.5 ? 0 : Math.floor(random() * 250);
        return {
          agentId: `agent-${i % 2}`,
          jobId: `job-${i}`,
          status: random() < 0.7 ? "done" : "running",
          plannedClients: planned,
          summary: { created_clients: created, ready_clients: Math.floor(random() * 200) },
          poolSnapshot: alive ? { alive_clients: alive } : undefined
        };
      });
      const rowCount = Math.floor(random() * 60);
      const rows = Array.from({ length: rowCount }, (_, i) => ({
        key: `job-${Math.floor(random() * poolCount)}-${i}`,
        ready: random() < 0.6
      }));
      const capacity = random() < 0.5 ? { clientCount: Math.floor(random() * 300) } : undefined;
      // Half the capacity cases must have more ready tunnels than alive clients,
      // because that is exactly where a capacity run stops counting tunnels.
      if (capacity && iteration % 2 === 0) {
        rows.length = 0;
        for (let i = 0; i < 50; i++) rows.push({ key: `job-${Math.floor(random() * poolCount)}-${i}`, ready: true });
      }
      const selectedAgentIds = random() < 0.5 ? ["agent-0"] : ["agent-0", "agent-1"];
      const clientExecutionCount = Math.floor(random() * 300);

      const input = { jobs, rows, capacity, selectedAgentIds, clientExecutionCount };

      let expected: any;
      try {
        expected = oracle(input);
      } catch (error) {
        expected = { ok: false as const, threw: (error as Error).message };
      }

      let actual: any;
      try {
        actual = selectClientBusinessPools({
          jobs,
          healthRows: rows,
          capacity: Boolean(capacity),
          selectedAgentIds,
          requestedByCapacity: capacity?.clientCount,
          configuredClientCount: clientExecutionCount,
          usableClients: usable
        });
      } catch (error) {
        actual = { ok: false as const, threw: (error as Error).message };
      }

      if (expected.ok !== actual.ok) {
        throw new Error(`ok mismatch at iteration ${iteration}: ${JSON.stringify({ input, expected, actual })}`);
      }
      if (!expected.ok && !actual.ok) {
        if (expected.error !== actual.error) {
          throw new Error(`error mismatch at iteration ${iteration}: ${JSON.stringify({ expected, actual })}`);
        }
        continue;
      }
      expect(actual.alivePoolClients).toBe(expected.alivePoolClients);
      expect(actual.availableClientCount).toBe(expected.availableClientCount);
      expect(actual.requestedClientCount).toBe(expected.requestedClientCount);
      expect(actual.jobs.map((job: BusinessClientJobLike) => [job.jobId, job.summary?.ready_clients]))
        .toEqual(expected.jobs.map((job: BusinessClientJobLike) => [job.jobId, job.summary?.ready_clients]));
    }
  });
});
