import { describe, expect, it } from "vitest";
import type { BusinessInterface, BusinessScenario } from "./types";
import { computeBusinessScenarioVariableFlow } from "./BusinessScenarioVariableFlowView";

const interfaces: BusinessInterface[] = [
  {
    id: "login",
    name: "登录",
    kind: "http",
    method: "POST",
    url: "https://example.test/login/${username}",
    headers: { Authorization: "Bearer ${token}" },
    body: "",
    extractors: [{ name: "token", from: "json", path: "$.token" }]
  },
  {
    id: "apps",
    name: "应用列表",
    kind: "http",
    method: "GET",
    url: "https://example.test/apps",
    headers: {},
    body: "${token}",
    extractors: []
  }
];

describe("business scenario variable flow", () => {
  it("computes input and output variables for the selected scenario", () => {
    const scenario: BusinessScenario = {
      id: "scenario",
      name: "登录并拉取应用",
      mode: "sequence",
      weight: 100,
      steps: [
        { interface_id: "login", enabled: true },
        { interface_id: "apps", enabled: true },
        { interface_id: "login", enabled: false }
      ]
    };

    const flow = computeBusinessScenarioVariableFlow(scenario, interfaces);

    expect(flow.steps).toHaveLength(2);
    expect(flow.steps[0].consumes).toEqual(["username", "token"]);
    expect(flow.steps[0].produces).toEqual(["token"]);
    expect(flow.steps[1].consumes).toEqual(["token"]);
    expect(flow.consumes).toEqual(["username", "token"]);
    expect(flow.produces).toEqual(["token"]);
  });

  it("uses the flow tree actions when the legacy step list is stale", () => {
    const scenario: BusinessScenario = {
      id: "flow-scenario",
      name: "流程树场景",
      mode: "sequence",
      weight: 100,
      steps: [{ interface_id: "login", enabled: true }],
      flow: {
        id: "root",
        name: "流程",
        kind: "sequence",
        enabled: true,
        scope: "user",
        children: [{
          id: "apps-action",
          name: "应用列表",
          kind: "action",
          enabled: true,
          scope: "user",
          action: { interface_id: "apps" }
        }]
      }
    };

    const flow = computeBusinessScenarioVariableFlow(scenario, interfaces);

    expect(flow.steps.map((step) => step.interfaceId)).toEqual(["apps"]);
    expect(flow.consumes).toEqual(["token"]);
    expect(flow.produces).toEqual([]);
  });
});
