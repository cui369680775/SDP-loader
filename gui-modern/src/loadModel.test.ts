import { describe, expect, it } from "vitest";
import { effectivePlanScenarioIds, equalScenarioAssignments, planDurationSec, stageScenarioAssignments } from "./loadModel";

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
