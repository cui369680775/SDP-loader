import type { RealBusinessFlowNode, RealBusinessScenario, RealBusinessScenarioStep } from "./types";
import { compileRealBusinessJourneySteps } from "./realBusinessJourney";

// Variables supplied by the test environment, CSV, or control-plane setup
// before a real-business flow starts executing.
export const REAL_BUSINESS_INITIAL_VARS = [
  "csvRow",
  "csv.username",
  "csv.password",
  "username",
  "password",
  "devId",
  "pubkey",
  "PublicKey",
  "ipPrivate",
  "ipPublic",
  "agentVersion"
] as const;

function isRealBusinessAction(action: RealBusinessFlowNode["action"]): action is RealBusinessScenarioStep {
  return Boolean(action && typeof action === "object" && "action" in action && typeof (action as RealBusinessScenarioStep).action === "string");
}

// A flow is the authoritative journey when present. Legacy steps remain only
// for persisted scenarios that have not been migrated to a flow yet.
export function flowActions(root: RealBusinessFlowNode | undefined): RealBusinessScenarioStep[] {
  if (!root) return [];
  const actions: RealBusinessScenarioStep[] = [];
  const visit = (node: RealBusinessFlowNode) => {
    if (node.enabled === false) return;
    if (node.kind === "action" && isRealBusinessAction(node.action) && node.action.enabled !== false) {
      actions.push(node.action);
    }
    (node.children || []).forEach(visit);
    (node.elseChildren || []).forEach(visit);
    (node.branches || []).forEach((branch) => branch.children.forEach(visit));
  };
  visit(root);
  return actions;
}

export function effectiveRealBusinessSteps(scenario: RealBusinessScenario | null | undefined): RealBusinessScenarioStep[] {
  if (!scenario) return [];
  if (scenario.flow) return flowActions(scenario.flow);
  if (scenario.journey) return compileRealBusinessJourneySteps(scenario, scenario.journey);
  return (scenario.steps || []).filter((step) => step.enabled !== false);
}
