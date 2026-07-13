function stageRows(plan) {
  if (plan?.model === "fixed") {
    return [{
      id: "fixed",
      name: "固定并发",
      targetConcurrency: Math.max(0, Math.floor(Number(plan.targetConcurrency) || 0)),
      transitionSec: Math.max(0, Number(plan.rampUpSec) || 0),
      holdSec: Math.max(0, Number(plan.holdSec) || 0)
    }];
  }
  return Array.isArray(plan?.stages) ? plan.stages.map((stage, index) => ({
    id: String(stage?.id || `stage-${index + 1}`),
    name: String(stage?.name || `阶段 ${index + 1}`),
    targetConcurrency: Math.max(0, Math.floor(Number(stage?.targetConcurrency) || 0)),
    transitionSec: Math.max(0, Number(stage?.transitionSec) || 0),
    holdSec: Math.max(0, Number(stage?.holdSec) || 0)
  })) : [];
}

function splitExact(total, weights) {
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  const safeWeights = weights.map((weight) => Math.max(0, Number(weight) || 0));
  const sum = safeWeights.reduce((acc, weight) => acc + weight, 0);
  const normalized = sum > 0 ? safeWeights : safeWeights.map(() => 1);
  const normalizedSum = normalized.reduce((acc, weight) => acc + weight, 0);
  const raw = normalized.map((weight) => safeTotal * weight / normalizedSum);
  const result = raw.map((value) => Math.floor(value));
  let remainder = safeTotal - result.reduce((acc, value) => acc + value, 0);
  raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index)
    .forEach(({ index }) => {
      if (remainder > 0) {
        result[index] += 1;
        remainder -= 1;
      }
    });
  return result;
}

export function partitionPlanForAgents(plan, agents) {
  const orderedAgents = (Array.isArray(agents) ? agents : [])
    .filter((agent) => String(agent?.agentId || "").trim())
    .map((agent) => ({ ...agent, agentId: String(agent.agentId).trim() }))
    .sort((left, right) => String(left.label || left.agentId).localeCompare(String(right.label || right.agentId)) || left.agentId.localeCompare(right.agentId));
  if (!orderedAgents.length) return [];

  const stages = stageRows(plan);
  const weights = orderedAgents.map((agent) => Number(agent.weight) || 0);
  const localStages = orderedAgents.map(() => []);
  for (const stage of stages) {
    const split = splitExact(stage.targetConcurrency, weights);
    orderedAgents.forEach((_, index) => {
      localStages[index].push({ ...stage, targetConcurrency: split[index] });
    });
  }

  const peaks = localStages.map((items) => items.reduce((peak, stage) => Math.max(peak, stage.targetConcurrency), 0));
  let cursor = 0;
  return orderedAgents.map((agent, index) => {
    const capacity = peaks[index];
    const start = cursor;
    const end = capacity > 0 ? cursor + capacity - 1 : cursor - 1;
    cursor += capacity;
    return {
      agentId: agent.agentId,
      label: agent.label || agent.agentId,
      weight: weights[index],
      stages: localStages[index],
      peakConcurrency: capacity,
      csvStartRow: start,
      csvEndRow: end,
      globalPlan: plan
    };
  });
}
