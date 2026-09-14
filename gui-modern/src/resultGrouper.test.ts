import { describe, expect, it } from "vitest";
import { buildScenarioInterfaceResultTree } from "./resultGrouper";
import type { ResultRow, ScenarioModel } from "./types";

const row = (key: string, label: string, samples = 2): ResultRow => ({
  key,
  label,
  samples,
  success: samples,
  fail: 0,
  avgMs: 10,
  minMs: 5,
  maxMs: 15,
  stddev: 1,
  errorRate: 0,
  tps: 1,
  p95: 15,
  p99: 15
});

describe("scenario result grouping", () => {
  it("keeps selected scenario and interface levels in a tree", () => {
    const scenarios: ScenarioModel[] = [{ id: "s1", name: "登录流程", steps: [{ templateId: "login", alias: "登录", dependsOn: [], variableBindings: [] }] }];
    const tree = buildScenarioInterfaceResultTree([row("r1", "登录")], scenarios, ["s1"], { s1: true });

    expect(tree).toHaveLength(1);
    expect(tree[0].scenarioId).toBe("s1");
    expect(tree[0].children?.map((child) => child.label)).toEqual(["登录"]);
  });

  it("places rows not represented by enabled scenarios in an unmatched group", () => {
    const scenarios: ScenarioModel[] = [{ id: "s1", name: "登录流程", steps: [] }];
    const tree = buildScenarioInterfaceResultTree([row("r1", "其他接口")], scenarios, ["s1"], { s1: true });

    expect(tree[0].scenarioId).toBe("unmatched");
    expect(tree[0].children?.[0].label).toBe("其他接口");
  });
});
