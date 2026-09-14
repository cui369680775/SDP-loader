import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "./defaults_jmx";
import { effectiveRealBusinessSteps, REAL_BUSINESS_INITIAL_VARS } from "./flowModel";

describe("effectiveRealBusinessSteps", () => {
  it("uses enabled actions from the flow instead of legacy steps", () => {
    const steps = effectiveRealBusinessSteps({
      id: "online", name: "在线保持", description: "", enabled: true, steps: [{ id: "legacy", type: "control", action: "logout", name: "旧步骤", enabled: true, failurePolicy: "continue", config: {} }],
      flow: {
        id: "root", name: "流程", kind: "sequence", enabled: true, children: [
          { id: "login", name: "登录", kind: "action", enabled: true, action: { id: "login-action", type: "control", action: "login", name: "登录", enabled: true, failurePolicy: "stop_user", config: {} } },
          { id: "off", name: "禁用", kind: "action", enabled: false, action: { id: "off-action", type: "control", action: "refresh_token", name: "刷新", enabled: true, failurePolicy: "continue", config: {} } }
        ]
      }
    });
    expect(steps.map((step) => step.action)).toEqual(["login"]);
  });

  it("does not fall back to legacy steps after an empty flow is created", () => {
    const steps = effectiveRealBusinessSteps({
      id: "empty-flow", name: "空流程", description: "", enabled: true,
      steps: [{ id: "legacy", type: "control", action: "logout", name: "旧步骤", enabled: true, failurePolicy: "continue", config: {} }],
      flow: { id: "root", name: "空流程", kind: "sequence", enabled: true, children: [] }
    });

    expect(steps).toEqual([]);
  });

  it("keeps the advanced flow authoritative when a legacy journey is also present", () => {
    const steps = effectiveRealBusinessSteps({
      id: "flow-and-journey", name: "流程优先", description: "", enabled: true,
      steps: [],
      journey: {
        schemaVersion: 1,
        controlScenarioId: "journey-control",
        client: { enabled: false, readyTimeoutSec: 30 },
        business: { enabled: false, scenarioId: "", mode: "once", intervalSec: 0 },
        onlineMaintenance: { refreshTokenEnabled: false, refreshTokenIntervalSec: 20, appListEnabled: false, appListIntervalSec: 60 },
        logoutEnabled: true
      },
      flow: {
        id: "root", name: "流程", kind: "sequence", enabled: true, children: [
          { id: "flow-action", name: "流程退出", kind: "action", enabled: true, action: { id: "flow-action", type: "cleanup", action: "logout", name: "流程退出", enabled: true, failurePolicy: "continue", config: {} } }
        ]
      }
    });

    expect(steps.map((step) => step.action)).toEqual(["logout"]);
  });

  it("accepts the default login flow's external inputs", () => {
    const scenario = DEFAULT_MODEL.realBusiness.scenarios.find((item) => item.name === "登录后访问应用并退出");
    const login = effectiveRealBusinessSteps(scenario)[0];
    const initialVars = new Set(REAL_BUSINESS_INITIAL_VARS);

    expect(login.inputVars?.filter((name) => !initialVars.has(name as typeof REAL_BUSINESS_INITIAL_VARS[number]))).toEqual([]);
  });
});
