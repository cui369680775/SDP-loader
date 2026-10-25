import { describe, expect, it } from "vitest";
import { clampPercent } from "./runJob";
import { semanticVersionAtLeast } from "./version";
import { assertWireGuardAgentsVersion, planWireGuardStartSplit, resolveWireGuardStartTargets, type WireGuardPreflightAgent, type WireGuardSplitInput, type WireGuardTargetInput, type WireGuardVersionInput } from "./wireGuardClientPreflight";

const agent = (id: string, over: Partial<WireGuardPreflightAgent> = {}): WireGuardPreflightAgent => ({
  id,
  status: "online",
  namespace_mode: true,
  version: "0.6.11",
  base_url: `http://10.0.0.${id}/agent`,
  ...over
});

const targetInput = (over: Partial<WireGuardTargetInput> = {}): WireGuardTargetInput => ({
  enabled: true,
  remoteEnabled: true,
  selectedAgentIds: [],
  fallbackAgentIds: [],
  agents: [],
  labelFor: (a) => a.name || a.host || a.id,
  ...over
});

const splitInput = (over: Partial<WireGuardSplitInput> = {}): WireGuardSplitInput => ({
  targets: [],
  clientCount: 100,
  overrideStart: false,
  weights: {},
  clampPercent,
  labelFor: (a) => a.name || a.host || a.id,
  ...over
});

const versionInput = (over: Partial<WireGuardVersionInput> = {}): WireGuardVersionInput => ({
  targets: [],
  streaming: false,
  expectedAgentVersion: "0.6.11",
  versionAtLeast: semanticVersionAtLeast,
  labelFor: (a) => a.name || a.host || a.id,
  ...over
});

describe("resolveWireGuardStartTargets", () => {
  it("rejects a disabled pool before anything else", () => {
    const result = resolveWireGuardStartTargets(targetInput({ enabled: false, remoteEnabled: false }));
    expect(result).toEqual({ ok: false, error: "请先启用 WireGuard 客户端验证配置" });
  });

  it("requires remote mode even when the pool is enabled", () => {
    const result = resolveWireGuardStartTargets(targetInput({ remoteEnabled: false }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("需要远程 Linux Agent");
  });

  it("reports a missing Agent selection before per-Agent readiness", () => {
    const offline = agent("a", { status: "offline", namespace_mode: false });
    const result = resolveWireGuardStartTargets(targetInput({ agents: [offline], selectedAgentIds: ["a"] }));
    expect(result.ok).toBe(false);
    // An offline Agent is not a target at all, so the message must be the
    // selection one, not a readiness wall.
    if (!result.ok) expect(result.error).toBe("WireGuard 客户端创建需要至少选择 1 个在线 Linux Agent");
  });

  it("names the Agent whose namespace mode is not ready and includes the Agent reason", () => {
    const broken = agent("a", { namespace_mode: false, capability_status: { wireguard_namespace: { error: "内核模块未加载" } } });
    const result = resolveWireGuardStartTargets(targetInput({ agents: [broken], selectedAgentIds: ["a"] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("a 多WG未就绪");
      expect(result.error).toContain("内核模块未加载");
    }
  });

  it("falls back to the generic readiness hint when the Agent gives no reason", () => {
    const broken = agent("a", { namespace_mode: false });
    const result = resolveWireGuardStartTargets(targetInput({ agents: [broken], selectedAgentIds: ["a"] }));
    if (!result.ok) expect(result.error).toContain("请在终端管理检测 WireGuard 命令、内核模块与权限");
  });

  it("collects every unready Agent into one message", () => {
    const result = resolveWireGuardStartTargets(targetInput({
      agents: [agent("a", { namespace_mode: false }), agent("b", { namespace_mode: false })],
      selectedAgentIds: ["a", "b"]
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("a 多WG未就绪");
      expect(result.error).toContain("b 多WG未就绪");
    }
  });

  it("ignores the selection when an explicit override list is given", () => {
    const result = resolveWireGuardStartTargets(targetInput({
      agents: [agent("a"), agent("b")],
      selectedAgentIds: ["a"],
      overrideAgentIds: ["b"]
    }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.targets.map((row) => row.id)).toEqual(["b"]);
  });

  it("uses the WireGuard selection before the run-level fallback", () => {
    const result = resolveWireGuardStartTargets(targetInput({
      agents: [agent("a"), agent("b")],
      selectedAgentIds: ["a"],
      fallbackAgentIds: ["b"]
    }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.targets.map((row) => row.id)).toEqual(["a"]);
  });

  it("falls back to the run-level selection when the panel selects nothing", () => {
    const result = resolveWireGuardStartTargets(targetInput({
      agents: [agent("a"), agent("b")],
      selectedAgentIds: [],
      fallbackAgentIds: ["b"]
    }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.targets.map((row) => row.id)).toEqual(["b"]);
  });
});

describe("planWireGuardStartSplit", () => {
  it("blocks a multi-Agent start whose weights do not add up to 100", () => {
    const result = planWireGuardStartSplit(splitInput({
      targets: [agent("a"), agent("b")],
      weights: { a: 50, b: 30 },
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("合计 100%");
  });

  it("blocks a multi-Agent start with a zero weight even when the total is 100", () => {
    const result = planWireGuardStartSplit(splitInput({
      targets: [agent("a"), agent("b"), agent("c")],
      weights: { a: 100, b: 0, c: 0 },
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("权重均大于 0");
  });

  it("lets an override start skip the weight guard and split evenly", () => {
    const result = planWireGuardStartSplit(splitInput({
      targets: [agent("a"), agent("b")],
      overrideStart: true,
      weights: { a: 90, b: 10 },
      clientCount: 100
    }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.map((row) => row.clientCount)).toEqual([50, 50]);
      expect(result.evenSplit).toBe(true);
    }
  });

  it("does not treat a single Agent as an even split", () => {
    const result = planWireGuardStartSplit(splitInput({ targets: [agent("a")], clientCount: 40 }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan).toHaveLength(1);
      expect(result.plan[0].clientCount).toBe(40);
      expect(result.evenSplit).toBe(false);
    }
  });

  it("honours a valid weight table and reports it as a weighted split", () => {
    const result = planWireGuardStartSplit(splitInput({
      targets: [agent("a"), agent("b")],
      weights: { a: 70, b: 30 },
      clientCount: 100
    }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.map((row) => row.clientCount)).toEqual([70, 30]);
      expect(result.evenSplit).toBe(false);
    }
  });

  it("drops Agents beyond the client count instead of emitting zero-count rows", () => {
    const result = planWireGuardStartSplit(splitInput({
      targets: [agent("a"), agent("b"), agent("c")],
      overrideStart: true,
      clientCount: 2
    }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.map((row) => row.agent.id)).toEqual(["a", "b"]);
      expect(result.plan.every((row) => row.clientCount === 1)).toBe(true);
      expect(result.activeTargets).toHaveLength(2);
    }
  });

  it("keeps every selected Agent when the client count exceeds the Agent count", () => {
    const result = planWireGuardStartSplit(splitInput({
      targets: [agent("a"), agent("b"), agent("c")],
      overrideStart: true,
      clientCount: 5
    }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.plan).toHaveLength(3);
  });

  it("clamps a zero or negative client count to 1", () => {
    for (const clientCount of [0, -5, Number.NaN]) {
      const result = planWireGuardStartSplit(splitInput({ targets: [agent("a")], clientCount }));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.clientCount).toBe(1);
        expect(result.plan[0].clientCount).toBe(1);
      }
    }
  });

  it("keeps the context ranges contiguous and starting at one", () => {
    const result = planWireGuardStartSplit(splitInput({
      targets: [agent("a"), agent("b"), agent("c")],
      overrideStart: true,
      clientCount: 100
    }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.map((row) => row.contextRange)).toEqual(["1-34", "35-67", "68-100"]);
      expect(result.plan.reduce((sum, row) => sum + row.clientCount, 0)).toBe(100);
    }
  });
});

describe("assertWireGuardAgentsVersion", () => {
  it("rejects an outdated Agent and names both versions", () => {
    const result = assertWireGuardAgentsVersion(versionInput({
      targets: [agent("a", { version: "0.6.9", name: "节点A" })],
      streaming: true
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("需要 Agent 0.6.11 及以上版本");
      expect(result.error).toContain("节点A=版本0.6.9");
    }
  });

  it("treats a missing version as outdated", () => {
    const result = assertWireGuardAgentsVersion(versionInput({
      targets: [agent("a", { version: undefined })],
      streaming: true
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("版本未知");
  });

  it("accepts an Agent at exactly the expected version", () => {
    const result = assertWireGuardAgentsVersion(versionInput({ targets: [agent("a")], streaming: true }));
    expect(result.ok).toBe(true);
  });

  it("does not check versions when the start is not streaming", () => {
    const result = assertWireGuardAgentsVersion(versionInput({
      targets: [agent("a", { version: "0.1.0" })],
      streaming: false
    }));
    expect(result.ok).toBe(true);
  });

  it("lists every outdated Agent in one message", () => {
    const result = assertWireGuardAgentsVersion(versionInput({
      targets: [agent("a", { version: "0.6.9" }), agent("b", { version: "0.5.0" })],
      streaming: true
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("a=版本0.6.9");
      expect(result.error).toContain("b=版本0.5.0");
    }
  });
});
