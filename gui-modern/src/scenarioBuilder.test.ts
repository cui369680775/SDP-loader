import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "./defaults_jmx";
import { buildScenarioContent } from "./scenarioBuilder";

describe("buildScenarioContent", () => {
  it("includes a control scenario flow when configured", () => {
    const scenario = {
      id: "control-flow",
      name: "控制流程",
      steps: [{ templateId: "authInfo", alias: "auth", dependsOn: [], variableBindings: [] }],
      flow: {
        id: "control-flow-root", name: "控制流程", kind: "sequence" as const, enabled: true, scope: "user" as const,
        children: [{ id: "control-flow-action", name: "认证", kind: "action" as const, enabled: true, scope: "user" as const, action: { interface_id: "authInfo" } }]
      }
    };
    const model = { ...DEFAULT_MODEL, scenarios: [scenario], activeScenarioId: scenario.id };

    const payload = JSON.parse(buildScenarioContent(model, [scenario.id], { [scenario.id]: true }));

    expect(payload.scenarios[0].flow).toEqual(scenario.flow);
  });
});
