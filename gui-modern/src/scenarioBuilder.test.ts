import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "./defaults_jmx";
import { buildBusinessInterfaceDebugScenarioContent, buildControlInterfaceDebugSteps, buildDebugScenarioContent, CONTROL_DEBUG_FALLBACK_CSV, buildScenarioContent, controlScenarioFreshProduces, effectiveBusinessScenarioSteps, effectiveControlScenarioSteps } from "./scenarioBuilder";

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

  it("carries advanced pacing and identity knobs into scenario content", () => {
    const scenario = { id: "advanced-knobs", name: "高级参数", steps: [] };
    const model = {
      ...DEFAULT_MODEL,
      scenarios: [scenario],
      activeScenarioId: scenario.id,
      run: {
        ...DEFAULT_MODEL.run,
        identityCloneLimit: 3,
        globalRps: 120,
        loginRps: 30,
        transientRetryAttempts: 2,
        transientRetryBackoffMs: 150,
        clientGuardMaxHeapMb: 2048,
        perWorkerTransport: true
      }
    };

    const payload = JSON.parse(buildScenarioContent(model as any, [scenario.id], { [scenario.id]: true }));

    expect(payload.identityCloneLimit).toBe(3);
    expect(payload.globalRps).toBe(120);
    expect(payload.loginRps).toBe(30);
    expect(payload.transientRetryAttempts).toBe(2);
    expect(payload.transientRetryBackoff).toBe("150ms");
    expect(payload.clientGuardMaxHeapMb).toBe(2048);
    expect(payload.perWorkerTransport).toBe(true);
  });

  it("compiles interface actions from a flow-only control scenario", () => {
    const scenario = {
      id: "flow-only",
      name: "仅流程控制场景",
      steps: [],
      flow: {
        id: "flow-only-root", name: "流程", kind: "sequence" as const, enabled: true, scope: "user" as const,
        children: [{ id: "flow-only-action", name: "认证", kind: "action" as const, enabled: true, scope: "user" as const, action: { interface_id: "authInfo" } }]
      }
    };
    const model = { ...DEFAULT_MODEL, scenarios: [scenario], activeScenarioId: scenario.id };

    const payload = JSON.parse(buildScenarioContent(model, [scenario.id], { [scenario.id]: true }));

    expect(payload.scenarios[0].steps).toEqual([{
      interface: "authInfo",
      alias: "认证",
      dependsOn: [],
      variableBindings: []
    }]);
  });

  it("uses flow actions instead of stale legacy control steps", () => {
    const scenario = {
      id: "flow-authoritative",
      name: "流程优先",
      steps: [{ templateId: "old", alias: "旧步骤", dependsOn: [], variableBindings: [] }],
      flow: {
        id: "flow-authoritative-root", name: "流程", kind: "sequence" as const, enabled: true, scope: "user" as const,
        children: [{ id: "flow-authoritative-action", name: "新接口", kind: "action" as const, enabled: true, scope: "user" as const, action: { interface_id: "new" } }]
      }
    };

    expect(effectiveControlScenarioSteps(scenario).map((step) => step.templateId)).toEqual(["new"]);
  });

  it("derives business variable-flow steps from nested flow actions", () => {
    const scenario = {
      id: "business-flow",
      name: "业务流程",
      mode: "sequence" as const,
      weight: 100,
      steps: [{ interface_id: "stale", enabled: true }],
      flow: {
        id: "business-flow-root", name: "流程", kind: "sequence" as const, enabled: true, scope: "user" as const,
        children: [{
          id: "business-flow-loop", name: "循环", kind: "loop" as const, enabled: true, scope: "user" as const,
          loop: { count: 2 },
          children: [{ id: "business-flow-action", name: "接口", kind: "action" as const, enabled: true, scope: "user" as const, action: { interface_id: "new" } }]
        }]
      }
    };

    expect(effectiveBusinessScenarioSteps(scenario).map((step) => step.interface_id)).toEqual(["new"]);
  });
});

describe("interface library debug payloads", () => {
  it("builds a business debug scenario containing only the selected interface", () => {
    const iface = {
      id: "login",
      name: "登录",
      kind: "http" as const,
      method: "POST" as const,
      url: "https://example.test/login",
      headers: {},
      cookies: {},
      body: "",
      timeoutSec: 10,
      validation: { status_codes: [200] },
      extractors: [],
      download: { save_body: false },
      upload: {}
    };

    const payload = JSON.parse(buildBusinessInterfaceDebugScenarioContent(iface));

    expect(payload.interfaces).toEqual([iface]);
    expect(payload.scenarios[0].steps).toEqual([{ interface_id: "login", enabled: true }]);
  });

  it("builds an ordered business debug chain when upstream interfaces are selected", () => {
    const iface = {
      id: "base",
      name: "基础接口",
      kind: "http" as const,
      method: "GET" as const,
      url: "https://example.test/base",
      headers: {},
      cookies: {},
      body: "",
      timeoutSec: 10,
      validation: { status_codes: [200] },
      extractors: [],
      download: { save_body: false },
      upload: {}
    };
    const login = { ...iface, id: "login", name: "登录" };
    const profile = { ...iface, id: "profile", name: "个人信息" };
    const payload = JSON.parse(buildBusinessInterfaceDebugScenarioContent(profile, [login]));
    expect(payload.interfaces.map((item: { id: string }) => item.id)).toEqual(["login", "profile"]);
    expect(payload.scenarios[0].steps.map((item: { interface_id: string }) => item.interface_id)).toEqual(["login", "profile"]);
  });

  it("limits upstream business extraction to selected dependency variables", () => {
    const login = {
      id: "login",
      name: "登录",
      kind: "http" as const,
      method: "POST" as const,
      url: "https://example.test/login",
      headers: {},
      body: "",
      extractors: [
        { name: "token", from: "json" as const, path: "$.data.token" },
        { name: "debugOnly", from: "json" as const, path: "$.data.debugOnly" }
      ]
    };
    const profile = {
      ...login,
      id: "profile",
      name: "个人信息",
      url: "https://example.test/profile",
      extractors: []
    };

    const payload = JSON.parse(buildBusinessInterfaceDebugScenarioContent(profile, [login], [{ interfaceId: "login", variable: "token" }]));

    expect(payload.interfaces[0].extractors).toEqual([{ name: "token", from: "json", path: "$.data.token" }]);
  });

  it("adds transitive control dependencies for selected upstream interfaces and variables", () => {
    const scenario = {
      id: "control-debug-chain",
      name: "控制调试链路",
      steps: [
        { templateId: "authInfo", alias: "auth", dependsOn: [], variableBindings: [] },
        { templateId: "mfa", alias: "mfa", dependsOn: ["auth"], variableBindings: [{ from: "auth.requestId", to: "requestId" }] },
        { templateId: "login", alias: "login", dependsOn: ["mfa"], variableBindings: [{ from: "mfa.token", to: "token" }] },
        { templateId: "profile", alias: "profile", dependsOn: ["login"], variableBindings: [{ from: "login.sessionId", to: "sessionId" }] }
      ]
    };

    const steps = buildControlInterfaceDebugSteps(
      scenario,
      3,
      { upstreamStepIndices: [2], dependencyVariables: [{ stepIndex: 2, variable: "sessionId" }] },
      () => []
    );

    expect(steps.map((step) => step.alias)).toEqual(["auth", "mfa", "login", "profile"]);
    expect(steps.at(-1)?.variableBindings).toContainEqual({ from: "login.sessionId", to: "sessionId" });
  });

  it("keeps control dependency debugging as a single interface when nothing is selected", () => {
    const scenario = {
      id: "control-debug-single",
      name: "控制调试单接口",
      steps: [
        { templateId: "authInfo", alias: "auth", dependsOn: [], variableBindings: [] },
        { templateId: "profile", alias: "profile", dependsOn: ["auth"], variableBindings: [{ from: "auth.token", to: "token" }] }
      ]
    };

    const steps = buildControlInterfaceDebugSteps(
      scenario,
      1,
      { upstreamStepIndices: [], dependencyVariables: [] },
      () => []
    );

    expect(steps).toEqual([{ templateId: "profile", alias: "profile", dependsOn: ["auth"], variableBindings: [{ from: "auth.token", to: "token" }] }]);
  });

  it("supports a one-step control debug scenario with anonymous fallback CSV", () => {
    const step = { templateId: "health", alias: "health_debug", dependsOn: [], variableBindings: [] };
    const model = {
      ...DEFAULT_MODEL,
      templates: [{ id: "health", name: "健康检查", method: "GET" as const, path: "/health", bodyTemplate: "", extractors: [] }]
    };

    const payload = JSON.parse(buildDebugScenarioContent(model, [step], "debug_health"));

    expect(payload.scenarios[0].steps).toHaveLength(1);
    expect(payload.scenarios[0].steps[0].interface).toBe("health");
    expect(CONTROL_DEBUG_FALLBACK_CSV).toBe("username\nanonymous-debug\n");
  });
});

describe("controlScenarioFreshProduces", () => {
  const templates = [
    { id: "authInfo", extractors: [] },
    { id: "mfa", extractors: [{ key: "preTicket", jsonPath: "$.data.preTicket" }] },
    { id: "login", extractors: [{ key: "token", jsonPath: "$.data.token" }] },
    { id: "accessPolicy", extractors: [{ key: "policy", jsonPath: "$.data.policy" }] },
    { id: "refreshToken", extractors: [{ key: "token", jsonPath: "$.data.token" }, { key: "refreshResult", jsonPath: "$.code" }] },
  ];
  const chain = [
    { templateId: "authInfo", alias: "authInfo", dependsOn: [], variableBindings: [] },
    { templateId: "mfa", alias: "mfa", dependsOn: ["authInfo"], variableBindings: [] },
    { templateId: "login", alias: "login", dependsOn: ["mfa"], variableBindings: [{ from: "mfa.preTicket", to: "preTicket" }] },
    { templateId: "accessPolicy", alias: "accessPolicy", dependsOn: ["login"], variableBindings: [{ from: "login.token", to: "token" }] },
    { templateId: "refreshToken", alias: "refreshToken", dependsOn: ["login"], variableBindings: [{ from: "login.token", to: "token" }] },
  ];

  it("does not count a token that refreshToken only renews", () => {
    // token comes from login; refreshToken re-extracts it, which is a renewal,
    // not an additional output. Only refreshResult is genuinely new here.
    expect(controlScenarioFreshProduces(chain, templates)).toEqual(["preTicket", "token", "policy", "refreshResult"]);
  });

  it("keeps every extractor when no step reuses upstream values", () => {
    const plain = chain.slice(0, 2);
    expect(controlScenarioFreshProduces(plain, templates)).toEqual(["preTicket"]);
  });
});
