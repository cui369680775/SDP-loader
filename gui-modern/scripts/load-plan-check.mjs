import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { partitionPlanForAgents, validateUnifiedLoadPlan, warmupSteadyCooldownPreset } from "../src/loadPlanCore.mjs";

test("rejects an empty staircase plan", () => {
  assert.throws(() => validateUnifiedLoadPlan({ model: "staircase", stages: [] }), /至少需要一个阶段/);
});

test("builds the named staircase preset as ordinary editable stages", () => {
  assert.deepEqual(warmupSteadyCooldownPreset(100), {
    model: "staircase",
    stages: [
      { id: "preset-1", name: "阶段 1", targetConcurrency: 10, transitionSec: 10, holdSec: 60 },
      { id: "preset-2", name: "阶段 2", targetConcurrency: 100, transitionSec: 30, holdSec: 300 },
      { id: "preset-3", name: "阶段 3", targetConcurrency: 10, transitionSec: 30, holdSec: 60 }
    ]
  });
});

test("partitions every staircase stage with exact weighted totals", () => {
  const plan = {
    model: "staircase",
    stages: [
      { id: "s1", name: "阶段 1", targetConcurrency: 10, transitionSec: 5, holdSec: 10 },
      { id: "s2", name: "阶段 2", targetConcurrency: 20, transitionSec: 5, holdSec: 10 }
    ]
  };
  const agents = [
    { agentId: "agent-b", label: "B", weight: 2 },
    { agentId: "agent-a", label: "A", weight: 1 }
  ];
  const partitions = partitionPlanForAgents(plan, agents);
  assert.deepEqual(partitions.map((item) => item.agentId), ["agent-a", "agent-b"]);
  assert.deepEqual(partitions.map((item) => item.stages.map((stage) => stage.targetConcurrency)), [[3, 7], [7, 13]]);
});

test("allocates disjoint CSV shard ranges using each agent peak", () => {
  const partitions = partitionPlanForAgents({ model: "fixed", targetConcurrency: 12, rampUpSec: 0, holdSec: 60 }, [
    { agentId: "a", label: "A", weight: 1 },
    { agentId: "b", label: "B", weight: 2 }
  ]);
  assert.deepEqual(partitions.map((item) => [item.csvStartRow, item.csvEndRow]), [[0, 3], [4, 11]]);
});

test("runtime stage previews do not retain legacy step-model branches", () => {
  const source = readFileSync(new URL("../src/AppShellJmxV5.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /loadProfile === "step"/);
  assert.doesNotMatch(source, /title="负载模型" style=\{\{ display: "none" \}\}/);
  assert.doesNotMatch(source, /title="业务负载模型" style=\{\{ display: "none" \}\}/);
});
