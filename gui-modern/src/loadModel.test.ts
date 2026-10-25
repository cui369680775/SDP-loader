import { describe, expect, it } from "vitest";
import { effectivePlanScenarioIds, equalScenarioAssignments, planDurationSec, resolveStaircaseCursor, stageScenarioAssignments } from "./loadModel";

describe("stageScenarioAssignments", () => {
  it("assigns a complete percentage across default scenarios", () => {
    expect(equalScenarioAssignments(["a", "b", "c"]))
      .toEqual([{ scenarioId: "a", weight: 33 }, { scenarioId: "b", weight: 33 }, { scenarioId: "c", weight: 34 }]);
  });

  it("migrates the legacy weight-one default to percentages", () => {
    expect(stageScenarioAssignments({ scenarioAssignments: [{ scenarioId: "a", weight: 1 }] }))
      .toEqual([{ scenarioId: "a", weight: 100 }]);
  });

  it("includes every staircase transition and hold in the planned duration", () => {
    expect(planDurationSec({
      model: "staircase",
      stages: [
        { id: "stage-1", name: "阶段 1", targetConcurrency: 10, transitionSec: 30, holdSec: 60 },
        { id: "stage-2", name: "阶段 2", targetConcurrency: 30, transitionSec: 30, holdSec: 60 },
        { id: "stage-3", name: "阶段 3", targetConcurrency: 60, transitionSec: 30, holdSec: 60 },
        { id: "stage-4", name: "阶段 4", targetConcurrency: 100, transitionSec: 30, holdSec: 60 }
      ]
    })).toBe(360);
  });

  it("uses stage scenarios as the effective staircase selection", () => {
    expect(effectivePlanScenarioIds({
      model: "staircase",
      stages: [
        { id: "stage-1", name: "阶段 1", targetConcurrency: 10, transitionSec: 0, holdSec: 10, scenarioIds: ["a"] },
        { id: "stage-2", name: "阶段 2", targetConcurrency: 20, transitionSec: 0, holdSec: 10, scenarioAssignments: [{ scenarioId: "b", weight: 100 }] }
      ]
    }, ["legacy"])).toEqual(["a", "b"]);
  });
});

const staircase = [
  { id: "stage-1", name: "阶段 1", durationSec: 90, concurrency: 50 },
  { id: "stage-2", name: "阶段 2", durationSec: 90, concurrency: 100 }
];

describe("resolveStaircaseCursor", () => {
  it("stays on the running stage while total elapsed is inside the plan", () => {
    expect(resolveStaircaseCursor(staircase, 120, false)).toEqual({
      stage: staircase[1], elapsedSec: 30, plannedSec: 180
    });
  });

  it("never rolls back to stage 1 after a completed run overshoots the plan", () => {
    // 计划 90s 的单阶段实际跑了 112s：旧实现 112 >= 90 会回卷到阶段 1 并显示“已耗时 22s”。
    const single = [{ id: "stage-1", name: "阶段 1", durationSec: 90, concurrency: 50 }];
    const cursor = resolveStaircaseCursor(single, 112, false);
    expect(cursor.stage.id).toBe("stage-1");
    // 保留真实耗时，便于页面呈现“计划 90s / 实际 112s”；关键是不能再回卷成 22s。
    expect(cursor.elapsedSec).toBe(112);
    expect(cursor.elapsedSec).not.toBe(22);
  });

  it("pins to the last stage but keeps real elapsed when the task reached a terminal state", () => {
    const cursor = resolveStaircaseCursor(staircase, 185, true);
    expect(cursor.stage.id).toBe("stage-2");
    expect(cursor.elapsedSec).toBe(185);
    expect(cursor.plannedSec).toBe(180);
  });

  it("treats terminal completed status the same as done", () => {
    // completed/succeeded 也必须算终态，否则页面会重进阶段 1 再跑一轮。
    const single = [{ id: "stage-1", name: "阶段 1", durationSec: 90, concurrency: 50 }];
    expect(resolveStaircaseCursor(single, 112, true)).toEqual({
      stage: single[0], elapsedSec: 112, plannedSec: 90
    });
  });
});
