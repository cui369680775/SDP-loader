import { describe, expect, it } from "vitest";
import type { RealBusinessScenario, RealBusinessScenarioStep } from "./types";
import { compileRealBusinessJourneySteps, deriveRealBusinessJourney, journeyModeFor, realBusinessJourneyFor } from "./realBusinessJourney";

function step(action: RealBusinessScenarioStep["action"], patch: Partial<RealBusinessScenarioStep> = {}): RealBusinessScenarioStep {
  return {
    id: `step-${action}`,
    type: action === "business_access" ? "business" : action === "wait_ready" ? "client" : "control",
    action,
    name: action,
    enabled: true,
    failurePolicy: "continue",
    config: {},
    ...patch
  };
}

function scenario(steps: RealBusinessScenarioStep[]): RealBusinessScenario {
  return { id: "journey-a", name: "登录访问", description: "", enabled: true, steps };
}

describe("real business journey", () => {
  it("derives functional groups from legacy steps", () => {
    const result = deriveRealBusinessJourney(scenario([
      step("login", { config: { controlScenarioId: "control-login" }, assetRef: { kind: "control_scenario", id: "control-login" } }),
      step("create_client"),
      step("wait_ready", { schedule: { waitTimeoutSec: 18 } }),
      step("business_access", { runMode: "interval", config: { businessScenarioIds: ["business-main"] }, assetRef: { kind: "business_scenario", id: "business-main" } }),
      step("refresh_token", { schedule: { intervalSec: 120 } }),
      step("logout")
    ]));

    expect(result.controlScenarioId).toBe("control-login");
    expect(result.client).toEqual({ enabled: true, readyTimeoutSec: 18 });
    expect(result.business).toMatchObject({ enabled: true, scenarioId: "business-main", mode: "interval", intervalSec: 30 });
    expect(result.onlineMaintenance.refreshTokenEnabled).toBe(true);
    expect(result.onlineMaintenance.refreshTokenIntervalSec).toBe(120);
    expect(result.logoutEnabled).toBe(true);
  });

  it("compiles maintenance and cleanup as separate lifecycle actions", () => {
    const source = scenario([]);
    const journey = realBusinessJourneyFor({
      ...source,
      journey: {
        schemaVersion: 1,
        controlScenarioId: "control-login",
        client: { enabled: true, readyTimeoutSec: 25 },
        business: { enabled: true, scenarioId: "business-main", mode: "continuous", intervalSec: 30 },
        onlineMaintenance: { refreshTokenEnabled: true, refreshTokenIntervalSec: 90, appListEnabled: false, appListIntervalSec: 60 },
        logoutEnabled: true
      }
    });
    const compiled = compileRealBusinessJourneySteps(source, journey);

    expect(compiled.map((item) => item.action)).toEqual(["login", "create_client", "wait_ready", "business_access", "refresh_token", "logout"]);
    expect(compiled.find((item) => item.action === "business_access")?.runMode).toBe("continuous");
    expect(compiled.find((item) => item.action === "refresh_token")?.schedule?.intervalSec).toBe(90);
    expect(compiled.find((item) => item.action === "logout")?.runMode).toBe("on_exit");
    expect(journeyModeFor(journey)).toBe("long_lived");
  });

  it("keeps a simple journey authoritative over stale legacy flow data", () => {
    const current = scenario([step("logout")]);
    const journey = realBusinessJourneyFor({
      ...current,
      journey: {
        schemaVersion: 1,
        controlScenarioId: "control-login",
        client: { enabled: false, readyTimeoutSec: 30 },
        business: { enabled: false, scenarioId: "", mode: "once", intervalSec: 30 },
        onlineMaintenance: { refreshTokenEnabled: false, refreshTokenIntervalSec: 300, appListEnabled: false, appListIntervalSec: 60 },
        logoutEnabled: false
      }
    });
    expect(journey.controlScenarioId).toBe("control-login");
    expect(compileRealBusinessJourneySteps({ ...current, id: "journey-b" }, journey).map((item) => item.action)).toEqual(["login"]);
  });
});
