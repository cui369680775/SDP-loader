// Tests for WireGuard client-specialty planning.
//
// Both functions decide numbers an operator will read as "the environment's
// capacity", so a wrong split or a short duration estimate does not look like a
// bug — it looks like the product. That is why the rules are pinned here.

import { describe, expect, it } from "vitest";
import { planWireGuardClients, wireGuardBusinessPlanSec, type WireGuardPlanAgent } from "./wireGuardClientPlan";

const agent = (id: string, status = "online"): WireGuardPlanAgent => ({ id, status, name: id });
const label = (item: WireGuardPlanAgent) => item.name || item.id;
const clampPercent = (value: number) => Math.max(0, Math.min(100, Math.round(Number(value) || 0)));

function plan(overrides: Partial<Parameters<typeof planWireGuardClients>[0]> = {}) {
  return planWireGuardClients({
    agents: [agent("28"), agent("29"), agent("30")],
    clientCount: 300,
    weights: {},
    labelFor: label,
    clampPercent,
    ...overrides
  });
}

describe("planWireGuardClients", () => {
  it("没有有效权重时平均分配，余数从第一个开始补", () => {
    const rows = plan({ clientCount: 100 });
    expect(rows.map((row) => row.clientCount)).toEqual([34, 33, 33]);
  });

  it("权重合计为 100 且都为正时按权重分配", () => {
    const rows = plan({ clientCount: 100, weights: { "28": 50, "29": 30, "30": 20 } });
    expect(rows.map((row) => row.clientCount)).toEqual([50, 30, 20]);
  });

  it("权重合计不是 100 时回退平均分配（不能按半张表分配）", () => {
    // 60 + 0 + 0 would give two Agents nothing, which reads as "these Agents
    // cannot take clients" instead of "the weights are incomplete".
    const rows = plan({ clientCount: 100, weights: { "28": 60 } });
    expect(rows.map((row) => row.clientCount)).toEqual([34, 33, 33]);
  });

  it("有 0 权重的表不算有效，即使合计正好 100", () => {
    const rows = plan({ clientCount: 100, weights: { "28": 100, "29": 0, "30": 0 } });
    expect(rows.map((row) => row.clientCount)).toEqual([34, 33, 33]);
  });

  it("离线 Agent 不参与分配", () => {
    const rows = plan({ agents: [agent("28"), agent("29", "offline"), agent("30")], clientCount: 100 });
    expect(rows.map((row) => row.key)).toEqual(["28", "30"]);
    expect(rows.map((row) => row.clientCount)).toEqual([50, 50]);
  });

  it("客户端数少于 Agent 数时，多出的 Agent 不出现", () => {
    // 3 Agents, 2 clients: two Agents with one each, not one with two.
    const rows = plan({ clientCount: 2 });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.clientCount)).toEqual([1, 1]);
  });

  it("客户端总数下限是 1，不会产生 0 或负数", () => {
    expect(plan({ clientCount: 0 }).map((row) => row.clientCount)).toEqual([1]);
    expect(plan({ clientCount: -5 }).map((row) => row.clientCount)).toEqual([1]);
  });

  it("context 区间连续且不重叠，从 1 开始", () => {
    const rows = plan({ clientCount: 100 });
    expect(rows[0].contextRange).toBe("1-34");
    expect(rows[0].contextStart).toBe(0);
    expect(rows[0].contextEnd).toBe(33);
    expect(rows[1].contextRange).toBe("35-67");
    expect(rows[1].contextStart).toBe(34);
    expect(rows[2].contextRange).toBe("68-100");
    expect(rows[2].contextEnd).toBe(99);
    // No gap, no overlap: the last end + 1 equals the total.
    expect(rows[rows.length - 1].contextEnd + 1).toBe(100);
  });

  it("分配数之和等于客户端总数（不丢客户端）", () => {
    [1, 7, 99, 100, 101, 300, 1001].forEach((total) => {
      const rows = plan({ clientCount: total, weights: { "28": 33, "29": 33, "30": 34 } });
      const sum = rows.reduce((acc, row) => acc + row.clientCount, 0);
      expect(sum).toBe(total);
    });
  });

  it("没有在线 Agent 时返回空计划，而不是抛错", () => {
    const rows = plan({ agents: [agent("28", "offline")], clientCount: 100 });
    expect(rows).toEqual([]);
  });

  it("保留调用方传入的完整 Agent 对象（下游要用 host/base_url）", () => {
    const rich = { id: "28", status: "online", name: "节点28", host: "10.19.240.28", base_url: "http://10.19.240.28:18080" };
    const rows = planWireGuardClients({
      agents: [rich],
      clientCount: 10,
      weights: {},
      labelFor: label,
      clampPercent
    });
    expect(rows[0].agent.host).toBe("10.19.240.28");
    expect(rows[0].agent.base_url).toBe("http://10.19.240.28:18080");
  });

  it("label 由调用方决定，模块不自己拼名字", () => {
    const rows = planWireGuardClients({
      agents: [agent("28")],
      clientCount: 5,
      weights: {},
      labelFor: () => "自定义标签",
      clampPercent
    });
    expect(rows[0].label).toBe("自定义标签");
  });
});

describe("wireGuardBusinessPlanSec", () => {
  const base = {
    runMode: "validation",
    loadDurationSec: 60,
    probeTimeoutSec: 3,
    businessTimeoutSec: 3,
    validationRounds: 3,
    intervalSec: 5,
    executionCount: 100,
    parallelism: 4,
    agentClientCounts: [50, 50]
  };

  it("load 模式按配置时长，最低 5 秒", () => {
    expect(wireGuardBusinessPlanSec({ ...base, runMode: "load", loadDurationSec: 120 })).toBe(120);
    expect(wireGuardBusinessPlanSec({ ...base, runMode: "load", loadDurationSec: 1 })).toBe(5);
    // 0 is treated as "not configured" and falls back to 60, matching the
    // original inline expression (Number(x || 60)); only a small NON-zero value
    // is floored at 5.
    expect(wireGuardBusinessPlanSec({ ...base, runMode: "load", loadDurationSec: 0 })).toBe(60);
    expect(wireGuardBusinessPlanSec({ ...base, runMode: "load", loadDurationSec: 3 })).toBe(5);
  });

  it("validation 模式按「轮次×间隔 + 超时」算单客户端耗时", () => {
    // (3-1)*5 + 3 = 13s per client batch.
    const seconds = wireGuardBusinessPlanSec({ ...base, agentClientCounts: [1], executionCount: 1 });
    expect(seconds).toBe(13);
  });

  it("取各 Agent 的最大耗时，而不是求和（Agent 并行）", () => {
    // Two Agents, 50 clients each, parallelism 4: ceil(50/4)=13 batches * 13s.
    const seconds = wireGuardBusinessPlanSec(base);
    expect(seconds).toBe(13 * 13);
  });

  it("客户端更多的那台 Agent 决定总时长", () => {
    const even = wireGuardBusinessPlanSec({ ...base, agentClientCounts: [50, 50] });
    const skewed = wireGuardBusinessPlanSec({ ...base, agentClientCounts: [90, 10] });
    expect(skewed).toBeGreaterThan(even);
  });

  it("并行度更高时总时长下降", () => {
    const slow = wireGuardBusinessPlanSec({ ...base, parallelism: 1 });
    const fast = wireGuardBusinessPlanSec({ ...base, parallelism: 10 });
    expect(fast).toBeLessThan(slow);
  });

  it("没有 Agent 计划时按单节点算，不会得到 0", () => {
    const seconds = wireGuardBusinessPlanSec({ ...base, agentClientCounts: [] });
    expect(seconds).toBeGreaterThanOrEqual(13);
  });

  it("探测超时缺失时回落到业务超时，再回落到 3 秒", () => {
    const withBusiness = wireGuardBusinessPlanSec({ ...base, probeTimeoutSec: 0, businessTimeoutSec: 9, validationRounds: 2, intervalSec: 1, agentClientCounts: [1], executionCount: 1 });
    // (2-1)*1 + 9 = 10: the interval is paid once, the timeout every round.
    expect(withBusiness).toBe(10);
    const withNothing = wireGuardBusinessPlanSec({ ...base, probeTimeoutSec: 0, businessTimeoutSec: 0, validationRounds: 2, intervalSec: 1, agentClientCounts: [1], executionCount: 1 });
    // (2-1)*1 + 3 = 4 with the built-in 3s fallback.
    expect(withNothing).toBe(4);
  });

  it("结果永远不小于单客户端耗时", () => {
    const seconds = wireGuardBusinessPlanSec({ ...base, agentClientCounts: [1], executionCount: 1, parallelism: 100 });
    expect(seconds).toBe(13);
  });

  it("并行度为 0 时按 1 处理，不会除零得到 Infinity", () => {
    const seconds = wireGuardBusinessPlanSec({ ...base, parallelism: 0, agentClientCounts: [50, 50] });
    expect(Number.isFinite(seconds)).toBe(true);
    expect(seconds).toBe(13 * 50);
  });

  it("轮次为 0 时不产生负数时长", () => {
    const seconds = wireGuardBusinessPlanSec({ ...base, validationRounds: 0, agentClientCounts: [1], executionCount: 1 });
    expect(seconds).toBeGreaterThan(0);
  });
});
