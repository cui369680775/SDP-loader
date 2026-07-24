import { describe, expect, it } from "vitest";
import { effectiveRealBusinessSteps } from "./flowModel";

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
});
