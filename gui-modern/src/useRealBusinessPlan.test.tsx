// @vitest-environment jsdom
// Tests for the plan derivation lifted out of the execution controller.
//
// These run the hook directly instead of mounting the 5900-line controller:
// the point of the extraction was to make this logic testable on its own, and a
// test that still needs the whole shell would not prove that.
//
// The cases mirror the failures this logic can produce in the field:
//   - a staircase preview that shows one row per STAGE instead of per scenario
//   - a plan whose preview claims N users while the start guard sees a different
//     peak, so the two disagree about what will run
//   - a scenario deselected in the behaviour plan still showing up in the report
//   - an "empty" plan that starts a run with no executable steps

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useRealBusinessPlan, type RealBusinessPlanDerivation, type RealBusinessPlanDerivationInput } from "./useRealBusinessPlan";
import { DEFAULT_MODEL } from "./defaults_jmx";
import type { AppModel, RealBusinessScenario } from "./types";
import type { WorkloadPlan } from "./workloadPlan";
import type { Agent } from "./managerClient";

function scenario(id: string, name: string, enabled = true, steps: RealBusinessScenario["steps"] = []): RealBusinessScenario {
  return { id, name, enabled, steps } as RealBusinessScenario;
}

function workloadPlan(overrides: Partial<WorkloadPlan> = {}): WorkloadPlan {
  return {
    schema_version: "sdp-workload/v1",
    id: "plan",
    name: "plan",
    kind: "online",
    inputs: { user_data_ref: "" },
    population: { target_online_users: 100, ramp_up_sec: 10, hold_sec: 60 },
    behaviors: [],
    agent_policy: { allocation: "auto" },
    acceptance_policy: { min_online_ratio: 0.95, min_stable_sec: 5, max_error_rate: 0.01 },
    ...overrides
  };
}

function modelWith(patch: (model: AppModel) => AppModel): AppModel {
  return patch(structuredClone(DEFAULT_MODEL) as AppModel);
}

function baseInput(model: AppModel, extra: Partial<RealBusinessPlanDerivationInput> = {}): RealBusinessPlanDerivationInput {
  return {
    model,
    assignmentRows: [],
    enabledScenarios: model.realBusiness.scenarios.filter((item) => item.enabled),
    workloadPlan: workloadPlan(),
    loadMode: "fixed",
    allocationMode: "concurrency",
    // A staircase-shaped plan is the only shape planDurationSec can walk; the
    // fixed shape has no stages array, so passing {} would fail inside the
    // shared helper rather than in the code under test.
    unifiedLoadPlan: {
      model: "staircase",
      stages: [{ id: "st1", name: "阶段1", target_concurrency: 10, transition_sec: 0, hold_sec: 60 }]
    } as RealBusinessPlanDerivationInput["unifiedLoadPlan"],
    selectedAgents: [],
    agentWeights: {},
    agentDisplayName: (agent: Agent) => agent.name || agent.id,
    clampPercent: (value: number) => Math.max(0, Math.min(100, Math.round(Number(value) || 0))),
    ...extra
  };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(input: RealBusinessPlanDerivationInput): () => RealBusinessPlanDerivation {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  let latest: RealBusinessPlanDerivation | null = null;
  function Probe() {
    latest = useRealBusinessPlan(input);
    return null;
  }
  act(() => {
    root!.render(<Probe />);
  });
  return () => {
    if (!latest) throw new Error("hook never rendered");
    return latest;
  };
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
});

describe("useRealBusinessPlan", () => {
  it("阶梯计划按场景去重，而不是按阶段重复", () => {
    // The same scenario appears in two stages. The preview must show it once:
    // one row per scenario is what the operator is choosing between.
    const model = modelWith((m) => ({
      ...m,
      realBusiness: {
        ...m.realBusiness,
        stages: [
          { id: "s1", name: "阶段1", concurrency: 50, durationSec: 60, assignments: [{ scenarioId: "a", enabled: true, concurrency: 50, weight: 0 }] },
          { id: "s2", name: "阶段2", concurrency: 100, durationSec: 60, assignments: [{ scenarioId: "a", enabled: true, concurrency: 100, weight: 0 }] }
        ]
      }
    }));
    const input = baseInput(model, {
      loadMode: "staircase",
      assignmentRows: [{ scenarioId: "a", enabled: true, concurrency: 0, weight: 0 }]
    });
    const value = render(input)();
    expect(value.selectedScenarioRows).toHaveLength(1);
    expect(value.selectedScenarioRows[0].scenarioId).toBe("a");
    // First occurrence wins: 50, not the later 100.
    expect(value.selectedScenarioRows[0].concurrency).toBe(50);
  });

  it("阶梯计划没有阶段分配时回退到平铺列表", () => {
    const model = modelWith((m) => ({ ...m, realBusiness: { ...m.realBusiness, stages: [] } }));
    const input = baseInput(model, {
      loadMode: "staircase",
      assignmentRows: [{ scenarioId: "a", enabled: true, concurrency: 30, weight: 0 }]
    });
    expect(render(input)().selectedScenarioRows).toHaveLength(1);
  });

  it("固定模式下只保留启用且分配了并发或权重的行", () => {
    const model = modelWith((m) => ({ ...m, realBusiness: { ...m.realBusiness, stages: [] } }));
    const input = baseInput(model, {
      loadMode: "fixed",
      assignmentRows: [
        { scenarioId: "a", enabled: true, concurrency: 10, weight: 0 },
        { scenarioId: "b", enabled: true, concurrency: 0, weight: 0 },
        { scenarioId: "c", enabled: false, concurrency: 20, weight: 0 }
      ]
    });
    const rows = render(input)().selectedScenarioRows;
    expect(rows.map((row) => row.scenarioId)).toEqual(["a"]);
  });

  it("阶梯峰值取所有阶段的最大并发，不是总和", () => {
    const model = modelWith((m) => ({
      ...m,
      realBusiness: {
        ...m.realBusiness,
        totalConcurrency: 999,
        stages: [
          { id: "s1", name: "阶段1", concurrency: 50, durationSec: 60, assignments: [] },
          { id: "s2", name: "阶段2", concurrency: 200, durationSec: 60, assignments: [] }
        ]
      }
    }));
    expect(render(baseInput(model, { loadMode: "staircase" }))().peakConcurrency).toBe(200);
  });

  it("固定模式峰值取总并发，且不会小于 1", () => {
    const zero = modelWith((m) => ({ ...m, realBusiness: { ...m.realBusiness, totalConcurrency: 0 } }));
    expect(render(baseInput(zero, { loadMode: "fixed" }))().peakConcurrency).toBe(1);
    const fifty = modelWith((m) => ({ ...m, realBusiness: { ...m.realBusiness, totalConcurrency: 50 } }));
    expect(render(baseInput(fifty, { loadMode: "fixed" }))().peakConcurrency).toBe(50);
  });

  it("行为计划只保留被引用的场景", () => {
    // "b" is enabled but the behaviour plan references only "a". The report
    // preview must not claim "b" ran.
    const model = modelWith((m) => ({
      ...m,
      realBusiness: {
        ...m.realBusiness,
        scenarios: [scenario("a", "场景A"), scenario("b", "场景B")],
        stages: []
      }
    }));
    const input = baseInput(model, {
      loadMode: "fixed",
      assignmentRows: [
        { scenarioId: "a", enabled: true, concurrency: 60, weight: 0 },
        { scenarioId: "b", enabled: true, concurrency: 40, weight: 0 }
      ],
      workloadPlan: workloadPlan({
        kind: "custom",
        behaviors: [{ id: "bh", name: "行为", flow_ref: "a", mode: "continuous", active_users: 60 }]
      })
    });
    const value = render(input)();
    expect(value.selectedScenarios.map((item) => item.id)).toEqual(["a", "b"]);
    expect(value.workloadScenarios.map((item) => item.id)).toEqual(["a"]);
  });

  it("在线计划保留全部选中的场景", () => {
    const model = modelWith((m) => ({
      ...m,
      realBusiness: { ...m.realBusiness, scenarios: [scenario("a", "场景A"), scenario("b", "场景B")], stages: [] }
    }));
    const input = baseInput(model, {
      loadMode: "fixed",
      assignmentRows: [
        { scenarioId: "a", enabled: true, concurrency: 60, weight: 0 },
        { scenarioId: "b", enabled: true, concurrency: 40, weight: 0 }
      ],
      workloadPlan: workloadPlan({ kind: "online" })
    });
    expect(render(input)().workloadScenarios.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("计划摘要写清未分配到行为的在线用户", () => {
    // 100 online, 60 attached to a behaviour: the remaining 40 still stay
    // online, and saying so is what keeps the summary honest.
    const model = modelWith((m) => ({
      ...m,
      realBusiness: { ...m.realBusiness, scenarios: [scenario("a", "场景A")], stages: [] }
    }));
    const input = baseInput(model, {
      loadMode: "fixed",
      assignmentRows: [{ scenarioId: "a", enabled: true, concurrency: 60, weight: 0 }],
      workloadPlan: workloadPlan({
        kind: "custom",
        population: { target_online_users: 100, ramp_up_sec: 10, hold_sec: 60 },
        behaviors: [{ id: "bh", name: "行为", flow_ref: "a", mode: "continuous", active_users: 60 }]
      })
    });
    const summary = render(input)().planSummary;
    expect(summary.scenarioText).toContain("场景A(60人)");
    expect(summary.scenarioText).toContain("仅保持在线(40人)");
    expect(summary.modelText).toBe("固定用户规模");
  });

  it("本地运行时摘要写明本地Agent，远端时列出权重", () => {
    const model = modelWith((m) => ({ ...m, run: { ...m.run, remoteEnabled: false } }));
    expect(render(baseInput(model))().planSummary.agentText).toBe("本地Agent");

    const remote = modelWith((m) => ({ ...m, run: { ...m.run, remoteEnabled: true } }));
    const agent = { id: "a1", name: "节点A" } as Agent;
    const text = render(baseInput(remote, { selectedAgents: [agent], agentWeights: { a1: 70 } }))().planSummary.agentText;
    expect(text).toContain("节点A(70%)");
  });

  it("固定并发分配合计不等于总并发时报错", () => {
    const model = modelWith((m) => ({ ...m, realBusiness: { ...m.realBusiness, totalConcurrency: 100, stages: [] } }));
    const input = baseInput(model, {
      loadMode: "fixed",
      allocationMode: "concurrency",
      assignmentRows: [{ scenarioId: "a", enabled: true, concurrency: 60, weight: 0 }],
      enabledScenarios: [scenario("a", "场景A")]
    });
    const issues = render(input)().loadIssues;
    expect(issues.some((item) => item.includes("固定并发分配合计为 60"))).toBe(true);
  });

  it("权重合计不等于 100 时报错", () => {
    const model = modelWith((m) => ({ ...m, realBusiness: { ...m.realBusiness, totalConcurrency: 100, stages: [] } }));
    const input = baseInput(model, {
      loadMode: "fixed",
      allocationMode: "weight",
      assignmentRows: [{ scenarioId: "a", enabled: true, concurrency: 0, weight: 70 }],
      enabledScenarios: [scenario("a", "场景A")]
    });
    expect(render(input)().loadIssues.some((item) => item.includes("权重合计为 70%"))).toBe(true);
  });

  it("一个场景都没启用时报错", () => {
    const model = modelWith((m) => ({ ...m, realBusiness: { ...m.realBusiness, stages: [] } }));
    const input = baseInput(model, { enabledScenarios: [], assignmentRows: [] });
    expect(render(input)().loadIssues).toContain("至少启用一个业务场景");
  });

  it("没有可执行动作的场景会被拦下", () => {
    // An empty scenario passes every count check but starts a run that does
    // nothing, which reads as "the product failed" in the result.
    const model = modelWith((m) => ({
      ...m,
      realBusiness: { ...m.realBusiness, scenarios: [scenario("a", "空场景", true, [])], stages: [] }
    }));
    const input = baseInput(model, {
      loadMode: "fixed",
      assignmentRows: [{ scenarioId: "a", enabled: true, concurrency: 10, weight: 0 }],
      enabledScenarios: [scenario("a", "空场景", true, [])]
    });
    expect(render(input)().loadIssues.some((item) => item.includes("没有可执行动作"))).toBe(true);
  });

  it("阶梯阶段时长为 0 时报错", () => {
    const model = modelWith((m) => ({
      ...m,
      realBusiness: {
        ...m.realBusiness,
        stages: [{ id: "s1", name: "阶段1", concurrency: 10, durationSec: 0, assignments: [] }]
      }
    }));
    expect(render(baseInput(model, { loadMode: "staircase" }))().loadIssues.some((item) => item.includes("阶段时长必须大于 0"))).toBe(true);
  });
});
