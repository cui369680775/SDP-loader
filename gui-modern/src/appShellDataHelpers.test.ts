import { describe, expect, it } from "vitest";
import { isWireGuardContextUsable, normalizeWireGuardContextContentInput, resolveWireGuardPoolStartMode, resolveWireGuardStartMode } from "./appShellDataHelpers";

const MAX_AGE_MS = 20 * 60 * 1000;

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
