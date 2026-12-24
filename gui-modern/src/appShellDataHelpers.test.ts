import { describe, expect, it } from "vitest";
import { advanceWireGuardContextEnd, agentUpdateConfirmed, allocateTunnelServerPorts, allocateWireGuardParticipants, buildCsvDemandWindows, buildCsvJobWindows, buildCsvRowWindows, buildStreamingOnboardingCsv, countCsvDataRows, extractWireGuardAuthorizedApps, isWireGuardContextUsable, normalizeWireGuardContextContentInput, pickWireGuardStreamingScenarioId, planWireGuardPoolAllocation, resolvePoolTargetClients, resolvePoolTopUpPlan, resolveTrackedAgent, resolveWireGuardPoolStartMode, resolveWireGuardStartMode, validateEnvironmentForApply, wireGuardPoolUsableClients } from "./appShellDataHelpers";
import type { Agent } from "./managerClient";
import type { ScenarioModel, ScenarioStep } from "./types";

const MAX_AGE_MS = 20 * 60 * 1000;

describe("wireguard usable pool capacity", () => {
  it("does not let creation ready counts override current unhealthy rows", () => {
    expect(wireGuardPoolUsableClients({ jobId:"pool", plannedClients:2, summary:{ready_clients:2} }, [{key:"pool-a",ready:false},{key:"pool-b",ready:true}])).toBe(1);
  });
  it("replenishes only the unavailable share while retaining occupied identities", () => {
    const plan = planWireGuardPoolAllocation({ targetClients:960, agents:[{id:"a",weight:50},{id:"b",weight:50}], pools:[{agentId:"a",jobId:"pa",clients:480,usableClients:479,contextEnd:480},{agentId:"b",jobId:"pb",clients:480,usableClients:480,contextEnd:960}] });
    expect(plan[0]).toMatchObject({missingClients:1,poolTargetClients:481,csvStartRow:960,contextEnd:961});
    expect(plan[1].missingClients).toBe(0);
  });
});

describe("allocateTunnelServerPorts", () => {
  it("counts data rows without the header or blank lines", () => {
    expect(countCsvDataRows("username,age\n\ntest1,1\ntest2,2\n")).toBe(2);
    expect(countCsvDataRows("")).toBe(0);
  });
  it("splits the pool into disjoint 0-based inclusive windows", () => {
    const windows = buildCsvRowWindows(50, [34, 33, 33]);
    expect(windows).toEqual([
      { startRow: 0, endRow: 16, rowCount: 17 },
      { startRow: 17, endRow: 33, rowCount: 17 },
      { startRow: 34, endRow: 49, rowCount: 16 }
    ]);
    for (let index = 1; index < windows.length; index += 1) {
      expect(windows[index].startRow).toBe(windows[index - 1].endRow + 1);
    }
  });
  it("returns no window when the pool size is unknown", () => {
    expect(buildCsvRowWindows(0, [50, 50])).toEqual([]);
    expect(buildCsvRowWindows(50, [])).toEqual([]);
  });
  it("slices only the rows each target will lease, from the head of the pool", () => {
    // 30000 行的池只切出峰值并发真正需要的 12 行，避免后置 Agent 被分到
    // 池尾不存在的账号（旧实现会给出 20101-30000）。
    const windows = buildCsvDemandWindows(30000, [4, 4, 4]);
    expect(windows).toEqual([
      { startRow: 0, endRow: 3, rowCount: 4 },
      { startRow: 4, endRow: 7, rowCount: 4 },
      { startRow: 8, endRow: 11, rowCount: 4 }
    ]);
    expect(windows[2].endRow).toBeLessThan(20000);
  });
  it("falls back to a proportional split when the pool cannot cover total demand", () => {
    expect(buildCsvDemandWindows(9, [4, 4, 4])).toEqual(buildCsvRowWindows(9, [4, 4, 4]));
    expect(buildCsvDemandWindows(0, [4, 4])).toEqual([]);
    expect(buildCsvDemandWindows(100, [])).toEqual([]);
  });
  it("keeps the whole pool for a single job and splits disjoint windows per job otherwise", () => {
    // 单任务沿用整池窗口。
    expect(buildCsvJobWindows(30000, [200])).toEqual([{ startRow: 0, endRow: 29999, rowCount: 30000 }]);
    // 同一 Agent 上启用两个场景（各 100 并发）时，两个 loader 进程必须拿到
    // 互不重叠的窗口，否则都从 test1 开始租号、同号重复登录报「登录过期」。
    const twoScenarios = buildCsvJobWindows(30000, [100, 100]);
    expect(twoScenarios).toEqual([
      { startRow: 0, endRow: 99, rowCount: 100 },
      { startRow: 100, endRow: 199, rowCount: 100 }
    ]);
    // 多场景 × 多 Agent：按实际任务峰值并发顺序从池头部切窗，彼此不重叠。
    const mixed = buildCsvJobWindows(20000, [40, 40, 60, 60]);
    expect(mixed).toEqual([
      { startRow: 0, endRow: 39, rowCount: 40 },
      { startRow: 40, endRow: 79, rowCount: 40 },
      { startRow: 80, endRow: 139, rowCount: 60 },
      { startRow: 140, endRow: 199, rowCount: 60 }
    ]);
    for (let index = 1; index < mixed.length; index += 1) {
      expect(mixed[index].startRow).toBe(mixed[index - 1].endRow + 1);
    }
  });
  it("falls back to the proportional split for multiple jobs when the pool is too small", () => {
    expect(buildCsvJobWindows(9, [6, 6])).toEqual(buildCsvRowWindows(9, [6, 6]));
    expect(buildCsvJobWindows(0, [6, 6])).toEqual([]);
    expect(buildCsvJobWindows(100, [])).toEqual([]);
  });
});

describe("allocateTunnelServerPorts", () => {
  it("maps every selected agent to its own receiver port", () => {
    expect(allocateTunnelServerPorts(10022, [10023, 10024], 3)).toEqual([10022, 10023, 10024]);
    expect(allocateTunnelServerPorts(10022, undefined, 1)).toEqual([10022]);
  });
  it("rejects duplicate, invalid, or insufficient receiver ports", () => {
    expect(() => allocateTunnelServerPorts(10022, undefined, 2)).toThrow("独立");
    expect(() => allocateTunnelServerPorts(10022, [10022], 2)).toThrow("重复");
    expect(() => allocateTunnelServerPorts(10022, [65536], 2)).toThrow("1-65535");
  });
});

describe("allocateWireGuardParticipants", () => {
  const pool = (agentId: string, count: number, ready = count) => ({ agentId, jobId: agentId, plannedClients: count, summary: { created_clients: count, ready_clients: ready } });
  it("uses configured shares despite a larger reusable pool on one agent", () => {
    expect(allocateWireGuardParticipants(600, [pool("a", 480), pool("b", 300)], ["a", "b"], { a: 50, b: 50 })).toEqual([300, 300]);
  });
  it("supports arbitrary agents, exact rounding, multiple pools, and removed agents", () => {
    const jobs = [pool("a", 200), pool("a", 100), pool("b", 200), pool("c", 300), pool("removed", 900)];
    expect(allocateWireGuardParticipants(501, jobs, ["a", "b", "c"], { a: 50, b: 30, c: 20 })).toEqual([167, 84, 150, 100, 0]);
  });
  it("rejects a missing or unready participating agent even when aggregate capacity is enough", () => {
    expect(() => allocateWireGuardParticipants(600, [pool("a", 900), pool("b", 300, 0)], ["a", "b"], {})).toThrow("Agent b");
    expect(() => allocateWireGuardParticipants(600, [pool("a", 900)], ["a", "b"], {})).toThrow("Agent b");
  });
  it("does not execute an agent whose exact allocation is zero", () => {
    expect(allocateWireGuardParticipants(1, [pool("a", 10), pool("b", 10)], ["a", "b"], {})).toEqual([1, 0]);
  });
});

const scenarioStep = (templateId: string): ScenarioStep => ({ templateId, alias: templateId, dependsOn: [], variableBindings: [] });
const scenario = (id: string, ...templateIds: string[]): ScenarioModel => ({ id, name: id, steps: templateIds.map(scenarioStep) });

describe("isWireGuardContextUsable", () => {
	const nowMs = Date.parse("2026-09-25T10:00:00.000Z");
	const contextRows = (count: number) => Array.from({ length: count }, (_, index) => JSON.stringify({ username: `user_${index + 1}` })).join("\n");

	it("requires cached context content", () => {
		expect(isWireGuardContextUsable({ content: "", requiredRows: 1, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(false);
		expect(isWireGuardContextUsable({ content: "  \n\t ", requiredRows: 1, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(false);
		expect(isWireGuardContextUsable({ content: undefined, requiredRows: 1, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(false);
	});

	it("requires enough rows for the requested clients", () => {
		expect(isWireGuardContextUsable({ content: contextRows(1), updatedAt: "2026-09-25T09:55:00.000Z", requiredRows: 1, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(true);
		expect(isWireGuardContextUsable({ content: contextRows(1), updatedAt: "2026-09-25T09:55:00.000Z", requiredRows: 50, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(false);
	});

	it("rejects missing, stale or clock-skewed timestamps", () => {
		expect(isWireGuardContextUsable({ content: contextRows(1), requiredRows: 1, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(false);
		expect(isWireGuardContextUsable({ content: contextRows(1), updatedAt: "not-a-date", requiredRows: 1, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(false);
		expect(isWireGuardContextUsable({ content: contextRows(1), updatedAt: "2026-09-25T09:30:00.000Z", requiredRows: 1, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(false);
		expect(isWireGuardContextUsable({ content: contextRows(1), updatedAt: "2026-09-25T10:05:00.000Z", requiredRows: 1, maxAgeMs: MAX_AGE_MS, nowMs })).toBe(false);
	});

	// 不传 maxAgeMs 时不再按固定时间窗判废：上下文带 refreshToken 与
	// accessPolicy 密钥材料，客户端持续在线续存即证明凭据仍然可用。
	it("keeps an old context usable when no freshness window is given", () => {
		const ancient = "2020-01-01T00:00:00.000Z";
		expect(isWireGuardContextUsable({ content: contextRows(3), updatedAt: ancient, requiredRows: 3, nowMs })).toBe(true);
	});
});

describe("resolveWireGuardPoolStartMode", () => {
	it("prefers the cached context while it is usable", () => {
		expect(resolveWireGuardPoolStartMode({ contextUsable: true, streamingScenarioId: "scenario-1" })).toBe("context");
		expect(resolveWireGuardPoolStartMode({ contextUsable: true })).toBe("context");
	});

	it("falls back to streaming onboarding when the cache cannot start the pool", () => {
		expect(resolveWireGuardPoolStartMode({ contextUsable: false, streamingScenarioId: "scenario-1" })).toBe("streaming");
		expect(resolveWireGuardPoolStartMode({ contextUsable: false, streamingScenarioId: "  scenario-1  " })).toBe("streaming");
	});

	it("blocks only when neither context nor scenario exists", () => {
		expect(resolveWireGuardPoolStartMode({ contextUsable: false })).toBe("blocked");
		expect(resolveWireGuardPoolStartMode({ contextUsable: false, streamingScenarioId: "   " })).toBe("blocked");
	});
});

describe("resolveWireGuardStartMode", () => {
	it("keeps forceEnable-only callers on the context path", () => {
		expect(resolveWireGuardStartMode({ scenarioId: "", scenarioContent: "" })).toEqual({
			explicitScenarioId: "",
			explicitScenarioContent: "",
			wantsStreaming: false
		});
		expect(resolveWireGuardStartMode()).toEqual({
			explicitScenarioId: "",
			explicitScenarioContent: "",
			wantsStreaming: false
		});
	});

	it("opts into streaming only when a scenario is requested", () => {
		expect(resolveWireGuardStartMode({ scenarioId: " control-login " }).wantsStreaming).toBe(true);
		expect(resolveWireGuardStartMode({ scenarioContent: "  {\"host\":\"1.2.3.4\"}  " }).wantsStreaming).toBe(true);
		expect(resolveWireGuardStartMode({ scenarioId: "  ", scenarioContent: "\n" }).wantsStreaming).toBe(false);
	});
});

describe("normalizeWireGuardContextContentInput", () => {
	it("treats whitespace-only context as missing", () => {
		expect(normalizeWireGuardContextContentInput(undefined)).toBe("");
		expect(normalizeWireGuardContextContentInput(null)).toBe("");
		expect(normalizeWireGuardContextContentInput("")).toBe("");
		expect(normalizeWireGuardContextContentInput("   \n\t  ")).toBe("");
		expect(normalizeWireGuardContextContentInput("{\"username\":\"alice\"}\n")).toBe("{\"username\":\"alice\"}\n");
	});
});

describe("pickWireGuardStreamingScenarioId", () => {
	it("blocks streaming when the key strategy is not per_user", () => {
		expect(pickWireGuardStreamingScenarioId({ scenarios: [scenario("s1", "accessPolicy")], keyStrategy: "static" })).toBe("");
		expect(pickWireGuardStreamingScenarioId({ scenarios: [scenario("s1", "accessPolicy")], keyStrategy: "per_worker" })).toBe("");
	});

	it("prefers the configured context scenario while it has accessPolicy", () => {
		expect(pickWireGuardStreamingScenarioId({
			scenarios: [scenario("s1", "login", "accessPolicy"), scenario("s2", "accessPolicy")],
			preferredId: "s2"
		})).toBe("s2");
		expect(pickWireGuardStreamingScenarioId({ scenarios: [scenario("s1", "accessPolicy")] })).toBe("s1");
	});

	it("skips a configured scenario without accessPolicy", () => {
		expect(pickWireGuardStreamingScenarioId({
			scenarios: [scenario("s1", "login"), scenario("s2", "accessPolicy")],
			preferredId: "s1"
		})).toBe("s2");
		expect(pickWireGuardStreamingScenarioId({
			scenarios: [scenario("s1", "login"), scenario("s2", "login")],
			preferredId: "s1"
		})).toBe("");
	});

	it("returns empty when no scenario offers accessPolicy", () => {
		expect(pickWireGuardStreamingScenarioId({ scenarios: [] })).toBe("");
		expect(pickWireGuardStreamingScenarioId({ scenarios: [scenario("s1", "login"), scenario("s2")] })).toBe("");
	});
});

// 更新轮询跟不住换了身份的 Agent 时，版本确认永远不成立，GUI 必然报满 3 分钟超时。
describe("resolveTrackedAgent", () => {
	const agent = (overrides: Partial<Agent>): Agent => ({
		id: "agt-1",
		agent_port: 18080,
		base_url: "reverse://agt-1",
		status: "online",
		last_seen: "2026-09-29T18:44:22+08:00",
		host: "10.0.0.7",
		display_name: "load-201",
		version: "0.6.6",
		...overrides
	});

	it("prefers the exact id or base_url match", () => {
		const target = agent({});
		expect(resolveTrackedAgent(target, [agent({ version: "0.6.7" })])).toMatchObject({ id: "agt-1", version: "0.6.7" });
		// id 与 base_url 同时换了身份时，落到同机同名的唯一候选上。
		expect(resolveTrackedAgent(target, [agent({ id: "agt-2", base_url: "http://10.0.0.7:18080" })])).toMatchObject({ id: "agt-2" });
	});

	it("tracks the reinstalled identity when the old record is gone", () => {
		const target = agent({});
		const reinstalled = agent({ id: "agt-2", base_url: "reverse://agt-2", version: "0.6.7" });
		expect(resolveTrackedAgent(target, [reinstalled])).toMatchObject({ id: "agt-2" });
	});

	it("prefers the online sibling when the stale record is still listed", () => {
		const target = agent({});
		const stale = agent({ status: "offline", version: "0.6.6" });
		const reinstalled = agent({ id: "agt-2", base_url: "reverse://agt-2", version: "0.6.7" });
		expect(resolveTrackedAgent(target, [stale, reinstalled])).toMatchObject({ id: "agt-2" });
		// 两个在线候选同机同名时无法区分，回到精确匹配，避免把别的节点当成本次更新。
		expect(resolveTrackedAgent(target, [stale, reinstalled, agent({ id: "agt-3", base_url: "reverse://agt-3", status: "online" })])).toMatchObject({ id: "agt-1" });
	});

	// 反向 Agent 的 base_url 是 reverse://<id>，换 id 必然换 base_url；两个字段不同步
	// 的记录在 Manager 里不会存在，留着旧 base_url 会被精确匹配直接命中，测不出猜错的路径。
	it("refuses to guess without a unique host and name", () => {
		expect(resolveTrackedAgent(agent({}), [agent({ id: "agt-2", base_url: "reverse://agt-2", display_name: "load-202" })])).toBeUndefined();
		expect(resolveTrackedAgent(agent({ host: "" }), [agent({ id: "agt-2", base_url: "reverse://agt-2" })])).toBeUndefined();
	});
});

describe("resolvePoolTargetClients", () => {
	it("keeps the pool size when it already covers the participants", () => {
		expect(resolvePoolTargetClients({ poolSize: 600, participantClients: 300 })).toBe(600);
	});

	it("grows the pool to the participant count when participants exceed the pool", () => {
		// 参与隧道用户数 600 > 客户端池 300：不能把参与数压回 300（目标就跑不起来了），
		// 必须把池扩容到 600，再由这 600 个隧道客户端执行任务。
		expect(resolvePoolTargetClients({ poolSize: 300, participantClients: 600 })).toBe(600);
	});

	it("treats equal pool size and participants as a plain reuse", () => {
		expect(resolvePoolTargetClients({ poolSize: 300, participantClients: 300 })).toBe(300);
	});

	it("falls back to at least one client for missing or invalid inputs", () => {
		expect(resolvePoolTargetClients({})).toBe(1);
		expect(resolvePoolTargetClients({ poolSize: 0, participantClients: 0 })).toBe(1);
		expect(resolvePoolTargetClients({ poolSize: Number.NaN, participantClients: 10 })).toBe(10);
	});

	it("floors fractional inputs instead of creating a fractional client", () => {
		expect(resolvePoolTargetClients({ poolSize: 300.9, participantClients: 300.2 })).toBe(300);
	});

	it("tops up only the difference when a live pool is smaller than the enlarged target", () => {
		// 端到端：池 300、参与 600 → 目标 600 → 复用开关打开时只补 300 个差额。
		const target = resolvePoolTargetClients({ poolSize: 300, participantClients: 600 });
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 300, readyClients: 300, targetClients: target }))
			.toEqual({ mode: "topup", existingClients: 300, missingClients: 300 });
	});
});

describe("multi-Agent pool allocation", () => {
  it("adds a newly selected Agent without rebuilding the existing pool", () => {
    const plan = planWireGuardPoolAllocation({ targetClients: 960, agents: [{ id: "201" }, { id: "202" }], pools: [{ agentId: "201", jobId: "old", clients: 480, contextEnd: 480 }] });
    expect(plan[0]).toMatchObject({ jobId: "old", missingClients: 0, requestedClients: 480 });
    expect(plan[1]).toMatchObject({ jobId: undefined, missingClients: 480, csvStartRow: 480, contextEnd: 960 });
  });
  it("reserves disjoint global CSV ranges across Agents and later top-ups", () => {
    const pools = [{ agentId: "a", jobId: "pa", clients: 300, contextEnd: 300 }, { agentId: "b", jobId: "pb", clients: 300, contextEnd: 600 }];
    const plan = planWireGuardPoolAllocation({ targetClients: 800, agents: [{ id: "a" }, { id: "b" }], pools });
    expect(plan.map((p) => [p.missingClients, p.csvStartRow, p.contextEnd])).toEqual([[100, 600, 700], [100, 700, 800]]);
    const next = planWireGuardPoolAllocation({ targetClients: 1000, agents: [{ id: "a" }, { id: "b" }], pools: plan.map((p) => ({ agentId: p.agentId, jobId: p.jobId!, clients: p.poolTargetClients, contextEnd: p.contextEnd })) });
    expect(next.map((p) => [p.csvStartRow, p.contextEnd])).toEqual([[800, 900], [900, 1000]]);
  });
  it("handles weights, rounding, removed Agents, and surplus reusable clients", () => {
    const plan = planWireGuardPoolAllocation({ targetClients: 301, agents: [{ id: "a", weight: 70 }, { id: "b", weight: 30 }], pools: [{ agentId: "a", jobId: "pa", clients: 300, contextEnd: 300 }, { agentId: "removed", jobId: "pr", clients: 50, contextEnd: 900 }] });
    expect(plan.map((p) => p.requestedClients)).toEqual([211, 90]);
    expect(plan.map((p) => p.missingClients)).toEqual([0, 90]);
    expect(plan[1].csvStartRow).toBe(900);
  });
  it("does not create extra clients for zero allocations", () => {
    const plan = planWireGuardPoolAllocation({ targetClients: 1, agents: [{ id: "a" }, { id: "b" }, { id: "c" }], pools: [] });
    expect(plan.map((p) => p.requestedClients)).toEqual([1, 0, 0]);
    expect(plan.reduce((sum, p) => sum + p.missingClients, 0)).toBe(1);
  });
});

describe("resolvePoolTopUpPlan", () => {
	it("reuses a pool that already covers the target without touching it", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 500, readyClients: 500, targetClients: 500 })).toEqual({ mode: "reuse", existingClients: 500, missingClients: 0 });
	});

	it("tops up only the difference when the live pool is smaller than the target", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 500, readyClients: 500, targetClients: 800 })).toEqual({ mode: "topup", existingClients: 500, missingClients: 300 });
	});

	it("rebuilds when there is no pool at all", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 0, existingClients: 0, readyClients: 0, targetClients: 500 })).toEqual({ mode: "rebuild", existingClients: 0, missingClients: 500 });
	});

	it("reuses or tops up an alive pool while ready evidence is temporarily zero", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 300, readyClients: 0, targetClients: 300 })).toEqual({ mode: "reuse", existingClients: 300, missingClients: 0 });
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 300, readyClients: 0, targetClients: 600 })).toEqual({ mode: "topup", existingClients: 300, missingClients: 300 });
	});

	it("rebuilds only when there is no alive pool job", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 0, existingClients: 300, readyClients: 0, targetClients: 300 })).toEqual({ mode: "rebuild", existingClients: 300, missingClients: 300 });
	});

	it("rebuilds when reuse is unchecked", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: false, poolJobCount: 1, existingClients: 500, readyClients: 500, targetClients: 800 })).toEqual({ mode: "rebuild", existingClients: 500, missingClients: 800 });
	});

	it("tops up even when some pool clients are not ready, as long as one is alive", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 500, readyClients: 420, targetClients: 500 })).toEqual({ mode: "reuse", existingClients: 500, missingClients: 0 });
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 500, readyClients: 420, targetClients: 600 })).toEqual({ mode: "topup", existingClients: 500, missingClients: 100 });
	});
});

describe("advanceWireGuardContextEnd", () => {
	it("advances the offset by the rows the top-up consumed", () => {
		expect(advanceWireGuardContextEnd({ currentContextEnd: 300, addedClients: 300 })).toBe(600);
	});

	it("takes the Agent cursor when it advanced further than the local estimate", () => {
		// 扩容中途有客户端建失败时，请求差额会虚高；Agent 的 context_end 才是
		// 真正被消耗掉的行数，必须盖掉本地乐观推进值。
		expect(advanceWireGuardContextEnd({ currentContextEnd: 300, addedClients: 100, agentContextEnd: 540 })).toBe(540);
	});

	it("never rewinds when the Agent metadata is a stale pre-top-up snapshot", () => {
		expect(advanceWireGuardContextEnd({ currentContextEnd: 300, addedClients: 300, agentContextEnd: 300 })).toBe(600);
		expect(advanceWireGuardContextEnd({ currentContextEnd: 600, addedClients: 300, agentContextEnd: 600 })).toBe(900);
	});

	it("keeps the offset when nothing was added and no metadata is available", () => {
		expect(advanceWireGuardContextEnd({ currentContextEnd: 300, addedClients: 0 })).toBe(300);
	});

	it("never rewinds the offset when metadata is missing or malformed", () => {
		expect(advanceWireGuardContextEnd({ currentContextEnd: 300, addedClients: 0, agentContextEnd: 0 })).toBe(300);
		expect(advanceWireGuardContextEnd({ currentContextEnd: 300, addedClients: 0, agentContextEnd: Number.NaN })).toBe(300);
	});

	it("treats negative and fractional inputs as zero/normalized", () => {
		expect(advanceWireGuardContextEnd({ currentContextEnd: -5, addedClients: -2 })).toBe(0);
		expect(advanceWireGuardContextEnd({ currentContextEnd: 10.9, addedClients: 2.4 })).toBe(12);
	});
});

describe("buildStreamingOnboardingCsv", () => {
	it("leaves a csv untouched when it already has enough users", () => {
		const csv = "username,password\nu1,p\nu2,p\n";
		expect(buildStreamingOnboardingCsv(csv, 2)).toBe(csv);
	});

	it("cycles users and suffixes devId deterministically so a top-up row matches the creation row", () => {
		const padded = buildStreamingOnboardingCsv("username,password\nu1,p\n", 3);
		const lines = padded.trim().split(/\r?\n/);
		expect(lines[0]).toBe("username,password,devId");
		expect(lines.slice(1)).toEqual(["u1,p,dev_1", "u1,p,dev_2", "u1,p,dev_3"]);
		// Row N of a bigger pad is the same user as row N of a smaller pad.
		expect(buildStreamingOnboardingCsv("username,password\nu1,p\n", 5).trim().split(/\r?\n/)[3]).toBe(lines[3]);
	});

	it("suffixes an existing devId column instead of adding one", () => {
		const padded = buildStreamingOnboardingCsv("username,password,devId\nu1,p,dev-1\n", 2);
		expect(padded.trim().split(/\r?\n/)).toEqual(["username,password,devId", "u1,p,dev-1_1", "u1,p,dev-1_2"]);
	});
});


describe("validateEnvironmentForApply", () => {
  const base = { name: "默认测试环境", controllerHost: "192.168.91.243", controllerPort: 60001 };

  it("环境完整时通过", () => {
    expect(validateEnvironmentForApply(base)).toBe("");
  });

  it("名称为空时拒绝", () => {
    expect(validateEnvironmentForApply({ ...base, name: "  " })).toContain("环境名称");
  });

  it("控制层地址为空时拒绝", () => {
    expect(validateEnvironmentForApply({ ...base, controllerHost: "" })).toContain("控制层地址");
  });

  it("端口越界/非法时拒绝（70000 这类值以前能一路写进执行配置）", () => {
    expect(validateEnvironmentForApply({ ...base, controllerPort: 70000 })).toContain("1-65535");
    expect(validateEnvironmentForApply({ ...base, controllerPort: 0 })).toContain("1-65535");
    expect(validateEnvironmentForApply({ ...base, controllerPort: Number.NaN })).toContain("1-65535");
  });

  it("边界端口合法", () => {
    expect(validateEnvironmentForApply({ ...base, controllerPort: 1 })).toBe("");
    expect(validateEnvironmentForApply({ ...base, controllerPort: 65535 })).toBe("");
  });
});

describe("extractWireGuardAuthorizedApps", () => {
	// 真实 accessPolicy 上下文里的 appList 是 Go map 渲染串，不是 JSON。
	const contextLine = (appList: string) => JSON.stringify({
		user: "test1",
		control: { appList, allowed_ips: "192.168.91.243/32,192.168.91.203/32" }
	});

	it("pulls host:port pairs out of the Go map rendering", () => {
		const content = contextLine(
			"map[list:[map[names:203 openType:0 params:[http://192.168.91.203:10022/]] map[names:\u6027\u80fd\u538b\u6d4b openType:2 params:[http://192.153.0.33:17083/ http://10.255.255.1:17083/]]] total:2]"
		);
		const apps = extractWireGuardAuthorizedApps(content);
		expect(apps.map((app) => `${app.host}:${app.port}`)).toEqual([
			"192.168.91.203:10022",
			"192.153.0.33:17083",
			"10.255.255.1:17083"
		]);
		expect(apps[0].name).toBe("203");
	});

	it("keeps AllowedIPs hosts that were never published as apps out of the list", () => {
		const content = contextLine("map[list:[map[names:203 openType:0 params:[http://192.168.91.203:10022/]]] total:1]");
		const apps = extractWireGuardAuthorizedApps(content);
		expect(apps.some((app) => app.host === "192.168.91.243")).toBe(false);
		expect(apps.some((app) => app.host === "192.168.91.243" && app.port === 10021)).toBe(false);
	});

	it("returns nothing for empty or malformed context", () => {
		expect(extractWireGuardAuthorizedApps("")).toEqual([]);
		expect(extractWireGuardAuthorizedApps("not json")).toEqual([]);
		expect(extractWireGuardAuthorizedApps(JSON.stringify({ control: {} }))).toEqual([]);
	});
});

describe("agentUpdateConfirmed", () => {
  it("does not confirm a same-version Agent with an old bundle revision", () => {
    expect(agentUpdateConfirmed({ status: "online", version: "0.6.10", bundle_revision: "old-build" }, "0.6.10", "new-build")).toBe(false);
    expect(agentUpdateConfirmed({ status: "online", version: "0.6.10", bundle_revision: "new-build" }, "0.6.10", "new-build")).toBe(true);
  });

  it("requires a live Agent, the expected version, and a known expected revision", () => {
    expect(agentUpdateConfirmed({ status: "online", version: "0.6.9", bundle_revision: "new-build" }, "0.6.10", "new-build")).toBe(false);
    expect(agentUpdateConfirmed({ status: "offline", version: "0.6.10", bundle_revision: "new-build" }, "0.6.10", "new-build")).toBe(false);
    expect(agentUpdateConfirmed({ status: "online", version: "0.6.10", bundle_revision: "old-build" }, "0.6.10", "")).toBe(false);
    expect(agentUpdateConfirmed(undefined, "0.6.10", "new-build")).toBe(false);
  });
});
