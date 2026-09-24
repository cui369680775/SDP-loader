import { describe, expect, it } from "vitest";
import { normalizeWireGuardContextContentInput, resolveWireGuardStartMode } from "./appShellDataHelpers";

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
