import test from "node:test";
import assert from "node:assert/strict";
import { partitionPlanForAgents } from "../src/loadPlanCore.mjs";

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
