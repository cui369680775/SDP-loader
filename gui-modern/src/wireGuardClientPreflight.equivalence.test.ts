// Compare planWireGuardStartSplit against the inline original it replaced.
import { describe, expect, it } from "vitest";
import { clampPercent, splitConcurrency } from "./runJob";
import { planWireGuardStartSplit } from "./wireGuardClientPreflight";

type AgentLike = { id: string; status?: string; name?: string };

// The inline original, verbatim in behaviour:
//   activeTargets = targets.slice(0, max(1, clientCount))
//   targetWeights = activeTargets.map(clampPercent(weights[id] || 0))
//   totalWeight    = sum(targetWeights)          <-- over ACTIVE targets only
//   valid          = !override && totalWeight === 100 && every(w > 0)
//   weights used   = valid ? targetWeights : [1,1,...]
//   allocations    = splitConcurrency(clientCount, weights)
function oracle(input: {
  targets: AgentLike[];
  clientCount: number;
  override: boolean;
  weights: Record<string, number>;
}) {
  const clientCount = Math.max(1, Number(input.clientCount || 1));
  const active = input.targets.slice(0, Math.max(1, clientCount));
  const targetWeights = active.map((a) => clampPercent(input.weights[a.id] || 0));
  const totalWeight = targetWeights.reduce((s, w) => s + w, 0);
  const valid = !input.override && totalWeight === 100 && targetWeights.every((w) => w > 0);
  if (active.length > 1 && !input.override && !valid) {
    return { ok: false as const, error: "多 Agent 创建客户端池时，请在客户端池中配置分配比例，要求选中 Agent 权重均大于 0 且合计 100%" };
  }
  const effective = valid ? targetWeights : active.map(() => 1);
  const allocs = splitConcurrency(clientCount, effective);
  const plan = active
    .map((a, i) => ({ id: a.id, clients: allocs[i] || 0, weight: effective[i] }))
    .filter((r) => r.clients > 0);
  return { ok: true as const, plan, clientCount };
}

const agent = (id: string): AgentLike => ({ id, status: "online", name: id });

function rng(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 0x100000000; };
}

describe("planWireGuardStartSplit equivalence with the inline original", () => {
  it("matches on hand-picked edge cases", () => {
    // Third Agent carries leftover weight while only two take clients.
    const targets = [agent("a"), agent("b"), agent("c")];
    for (const [clientCount, weights] of [
      [2, { a: 60, b: 40, c: 20 }],
      [2, { a: 50, b: 50, c: 0 }],
      [3, { a: 60, b: 40, c: 20 }],
      [1, { a: 100 }],
      [5, { a: 70, b: 30 }]
    ] as Array<[number, Record<string, number>]>) {
      const expected = oracle({ targets, clientCount, override: false, weights });
      const actual = planWireGuardStartSplit({
        targets, clientCount, overrideStart: false, weights,
        weightTotal: Object.values(weights).reduce((s, w) => s + w, 0),
        clampPercent, labelFor: (a) => a.name || a.id
      });
      expect({ ok: actual.ok, error: actual.ok ? undefined : actual.error })
        .toEqual({ ok: expected.ok, error: expected.ok ? undefined : expected.error });
      if (expected.ok && actual.ok) {
        expect(actual.plan.map((r) => ({ id: r.agent.id, clients: r.clientCount })))
          .toEqual(expected.plan.map((r) => ({ id: r.id, clients: r.clients })));
      }
    }
  });

  it("matches the oracle across 400 randomized inputs", () => {
    for (let i = 0; i < 400; i++) {
      const random = rng(i + 1);
      const count = 1 + Math.floor(random() * 4);
      const targets = Array.from({ length: count }, (_, k) => agent(String.fromCharCode(97 + k)));
      const weights: Record<string, number> = {};
      for (const t of targets) weights[t.id] = Math.floor(random() * 101);
      const clientCount = 1 + Math.floor(random() * 6);
      const override = random() < 0.25;
      const weightTotal = Object.values(weights).reduce((s, w) => s + w, 0);

      const expected = oracle({ targets, clientCount, override, weights });
      const actual = planWireGuardStartSplit({
        targets, clientCount, overrideStart: override, weights, weightTotal, clampPercent,
        labelFor: (a) => a.name || a.id
      });
      if (expected.ok !== actual.ok) {
        throw new Error(`ok mismatch at ${i}: ${JSON.stringify({ targets: targets.map(t => t.id), clientCount, override, weights, expected, actual: actual.ok ? "ok" : actual.error })}`);
      }
      if (!expected.ok || !actual.ok) continue;
      expect(actual.plan.map((r) => [r.agent.id, r.clientCount]))
        .toEqual(expected.plan.map((r) => [r.id, r.clients]));
    }
  });
});
