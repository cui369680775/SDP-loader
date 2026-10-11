import { describe, expect, it } from "vitest";
import { buildStreamingOnboardingCsv, isWireGuardContextUsable, normalizeWireGuardContextContentInput, pickWireGuardStreamingScenarioId, resolvePoolTopUpPlan, resolveTrackedAgent, resolveWireGuardPoolStartMode, resolveWireGuardStartMode, validateEnvironmentForApply } from "./appShellDataHelpers";
import type { Agent } from "./managerClient";
import type { ScenarioModel, ScenarioStep } from "./types";

const MAX_AGE_MS = 20 * 60 * 1000;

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

	it("rebuilds when the pool has no ready client left", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 500, readyClients: 0, targetClients: 800 })).toEqual({ mode: "rebuild", existingClients: 500, missingClients: 800 });
	});

	it("rebuilds when reuse is unchecked", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: false, poolJobCount: 1, existingClients: 500, readyClients: 500, targetClients: 800 })).toEqual({ mode: "rebuild", existingClients: 500, missingClients: 800 });
	});

	it("tops up even when some pool clients are not ready, as long as one is alive", () => {
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 500, readyClients: 420, targetClients: 500 })).toEqual({ mode: "reuse", existingClients: 500, missingClients: 0 });
		expect(resolvePoolTopUpPlan({ reuseExistingPool: true, poolJobCount: 1, existingClients: 500, readyClients: 420, targetClients: 600 })).toEqual({ mode: "topup", existingClients: 500, missingClients: 100 });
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
