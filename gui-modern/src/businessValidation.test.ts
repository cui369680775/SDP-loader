import { describe, expect, it } from "vitest";
import { validateBusinessConfiguration, validateBusinessInterfaceUrl } from "./businessValidation";

const baseInput = {
  interfaces: [{ id: "business-health", name: "业务健康检查", url: "https://10.0.0.10/" }],
  scenarios: [{ id: "business-default", name: "默认场景", steps: [{ interface_id: "business-health" }] }],
  selectedScenarioIds: ["business-default"]
};

describe("business configuration validation", () => {
  it("blocks placeholder URLs before interface debugging", () => {
    expect(validateBusinessInterfaceUrl(baseInput.interfaces[0])).toContain("仍使用示例地址");
    expect(validateBusinessInterfaceUrl({ ...baseInput.interfaces[0], url: "http://192.168.91.243:60001/api/203" })).toBeNull();
  });

  it("blocks the built-in placeholder URL before starting a run", () => {
    expect(validateBusinessConfiguration(baseInput)).toContain("仍使用示例地址");
  });

  it("accepts a selected scenario with a real HTTP endpoint", () => {
    expect(validateBusinessConfiguration({
      ...baseInput,
      interfaces: [{ ...baseInput.interfaces[0], url: "http://192.168.91.243:60001/api/203" }]
    })).toBeNull();
  });

  it("reports missing steps and missing interface references", () => {
    const realInterface = [{ ...baseInput.interfaces[0], url: "http://192.168.91.243:60001/api/203" }];
    expect(validateBusinessConfiguration({ ...baseInput, interfaces: realInterface, scenarios: [{ ...baseInput.scenarios[0], steps: [] }] })).toContain("没有可执行接口");
    expect(validateBusinessConfiguration({ ...baseInput, interfaces: realInterface, scenarios: [{ ...baseInput.scenarios[0], steps: [{ interface_id: "missing" }] }] })).toContain("不存在的接口");
  });
});
