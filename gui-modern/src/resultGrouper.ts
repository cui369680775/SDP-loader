import type { ResultRow, ScenarioModel } from "./types";
import { aggregateResultRows } from "./resultParser";
import { effectiveControlScenarioSteps } from "./scenarioBuilder";

export type LayeredResultRow = ResultRow & {
  level: "overall" | "scenario" | "interface";
  scenarioId?: string;
  scenarioName?: string;
  parentLabel?: string;
  children?: LayeredResultRow[];
};

function matchStepRow(stepAlias: string, templateId: string, rows: ResultRow[]): ResultRow | null {
  const norm = (s: string) => s.trim().toLowerCase();
  return (
    rows.find((row) => row.label === stepAlias) ||
    rows.find((row) => row.label === templateId) ||
    rows.find((row) => row.key === stepAlias) ||
    rows.find((row) => row.key === templateId) ||
    rows.find((row) => norm(row.label) === norm(stepAlias)) ||
    rows.find((row) => norm(row.label) === norm(templateId)) ||
    null
  );
}

export function buildLayeredResultRows(rows: ResultRow[], scenarios: ScenarioModel[], scenarioOrder: string[], enabled: Record<string, boolean>): LayeredResultRow[] {
  if (!rows.length) return [];
  const selectedIds = scenarioOrder.filter((id) => enabled[id]);
  const selectedScenarios = (selectedIds.length ? selectedIds : scenarios.map((s) => s.id))
    .map((id) => scenarios.find((scenario) => scenario.id === id))
    .filter((item): item is ScenarioModel => Boolean(item));

  const out: LayeredResultRow[] = [];
  const usedStepKeys = new Set<string>();

  for (const scenario of selectedScenarios) {
    const interfaceRows: LayeredResultRow[] = [];
    const steps = effectiveControlScenarioSteps(scenario);
    for (const step of steps) {
      const row = matchStepRow(step.alias, step.templateId, rows);
      if (!row) continue;
      usedStepKeys.add(row.key);
      interfaceRows.push({
        ...row,
        key: `${scenario.id}:${step.alias || step.templateId}`,
        label: step.alias || step.templateId,
        level: "interface",
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        parentLabel: scenario.name
      });
    }
    if (!interfaceRows.length) continue;
    out.push({
      ...aggregateResultRows(`scenario:${scenario.id}`, scenario.name, interfaceRows),
      level: "scenario",
      scenarioId: scenario.id,
      scenarioName: scenario.name
    });
    out.push(...interfaceRows);
  }

  const unmatched = rows.filter((row) => row.label !== "overall" && !usedStepKeys.has(row.key));
  if (unmatched.length) {
    out.push({
      ...aggregateResultRows("scenario:unmatched", "未匹配场景", unmatched),
      level: "scenario",
      scenarioId: "unmatched",
      scenarioName: "未匹配场景"
    });
    out.push(...unmatched.map((row) => ({
      ...row,
      key: `unmatched:${row.key}`,
      level: "interface" as const,
      scenarioId: "unmatched",
      scenarioName: "未匹配场景",
      parentLabel: "未匹配场景"
    })));
  }

  const childRows = out.filter((row) => row.level === "scenario");
  const fallbackOverall = rows.find((row) => row.label === "overall") || rows[0];
  const overall = fallbackOverall && fallbackOverall.label === "overall" && fallbackOverall.samples > 0
    ? fallbackOverall
    : (childRows.length ? aggregateResultRows("overall", "总体汇总", childRows) : fallbackOverall);
  return overall ? [{ ...overall, level: "overall", label: "总体汇总" }, ...out] : out;
}

export function buildScenarioInterfaceResultTree(rows: ResultRow[], scenarios: ScenarioModel[], scenarioOrder: string[], enabled: Record<string, boolean>): LayeredResultRow[] {
  const flattened = buildLayeredResultRows(rows, scenarios, scenarioOrder, enabled);
  const tree: LayeredResultRow[] = [];
  let current: LayeredResultRow | undefined;
  for (const row of flattened) {
    if (row.level === "overall") continue;
    if (row.level === "scenario") {
      current = { ...row, children: [] };
      tree.push(current);
    } else if (current) {
      current.children?.push(row);
    }
  }
  return tree;
}
