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

  it("supports flow-tree based scenarios without explicit scenario.steps", () => {
    const scenarios: ScenarioModel[] = [
      {
        id: "s1",
        name: "登录流程",
        steps: [],
        flow: {
          id: "root",
          name: "开始",
          kind: "sequence",
          enabled: true,
          children: [
            {
              id: "node1",
              name: "登录节点",
              kind: "action",
              enabled: true,
              action: {
                interface_id: "login"
              }
            }
          ]
        }
      } as any
    ];
    const tree = buildScenarioInterfaceResultTree([row("r1", "登录节点")], scenarios, ["s1"], { s1: true });

    expect(tree).toHaveLength(1);
    expect(tree[0].scenarioId).toBe("s1");
    expect(tree[0].scenarioName).toBe("登录流程");
    expect(tree[0].children?.[0].label).toBe("登录节点");
  });

  it("does not clone the same summary rows into several scenarios", () => {
    // summary 只有按接口聚合的数据，没有场景维度。若照旧按场景展开，
    // 同一批 9518 条样本会被复制到每个场景，总量翻倍且每行数字完全相同。
    const scenarios: ScenarioModel[] = [
      { id: "s1", name: "完整登录链路", steps: [{ templateId: "login", alias: "登录", dependsOn: [], variableBindings: [] }] },
      { id: "s2", name: "完整登录链路（含登出）", steps: [{ templateId: "login", alias: "登录", dependsOn: [], variableBindings: [] }] }
    ];
    const tree = buildScenarioInterfaceResultTree([row("r1", "登录", 9518)], scenarios, ["s1", "s2"], { s1: true, s2: true });

    expect(tree).toHaveLength(1);
    expect(tree[0].scenarioDimensionUnavailable).toBe(true);
    expect(tree[0].samples).toBe(9518);
    expect(tree[0].children).toHaveLength(1);
  });

  it("still groups per scenario when each scenario has its own steps", () => {
    const scenarios: ScenarioModel[] = [
      { id: "s1", name: "登录", steps: [{ templateId: "login", alias: "登录", dependsOn: [], variableBindings: [] }] },
      { id: "s2", name: "登出", steps: [{ templateId: "logout", alias: "登出", dependsOn: [], variableBindings: [] }] }
    ];
    const tree = buildScenarioInterfaceResultTree(
      [row("r1", "登录"), row("r2", "登出")],
      scenarios,
      ["s1", "s2"],
      { s1: true, s2: true }
    );

    expect(tree.map((node) => node.scenarioId)).toEqual(["s1", "s2"]);
    expect(tree[0].scenarioDimensionUnavailable).toBeFalsy();
  });
});
