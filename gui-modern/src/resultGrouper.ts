import type { ResultRow, ScenarioModel } from "./types";

export type LayeredResultRow = ResultRow & {
  level: "overall" | "scenario" | "interface";
  scenarioId?: string;
  scenarioName?: string;
  parentLabel?: string;
};

function emptyRow(key: string, label: string): ResultRow {
  return {
    key,
    label,
    samples: 0,
    success: 0,
    fail: 0,
    avgMs: 0,
    minMs: 0,
    maxMs: 0,
    stddev: 0,
    errorRate: 0,
    tps: 0,
    p95: 0,
    p99: 0
  };
}

function mergeRows(key: string, label: string, rows: ResultRow[]): ResultRow {
  const out = emptyRow(key, label);
  for (const row of rows) {
    out.samples += Number(row.samples || 0);
    out.success += Number(row.success || 0);
    out.fail += Number(row.fail || 0);
    out.tps += Number(row.tps || 0);
    out.p95 = Math.max(out.p95, Number(row.p95 || 0));
    out.p99 = Math.max(out.p99, Number(row.p99 || 0));
    out.avgMs = Math.max(out.avgMs, Number(row.avgMs || 0));
  }
  out.tps = Number(out.tps.toFixed(2));
  out.errorRate = out.samples > 0 ? Number(((out.fail / out.samples) * 100).toFixed(2)) : 0;
  return out;
}

function matchStepRow(stepAlias: string, templateId: string, rows: ResultRow[]): ResultRow | null {
  return rows.find((row) => row.label === stepAlias) || rows.find((row) => row.label === templateId) || null;
}

export function buildLayeredResultRows(rows: ResultRow[], scenarios: ScenarioModel[], scenarioOrder: string[], enabled: Record<string, boolean>): LayeredResultRow[] {
  if (!rows.length) return [];
  const overall = rows.find((row) => row.label === "overall") || mergeRows("overall", "overall", rows.filter((row) => row.label !== "overall"));
  const selectedIds = scenarioOrder.filter((id) => enabled[id]);
  const selectedScenarios = (selectedIds.length ? selectedIds : scenarios.map((s) => s.id))
    .map((id) => scenarios.find((scenario) => scenario.id === id))
    .filter((item): item is ScenarioModel => Boolean(item));

  const out: LayeredResultRow[] = [{ ...overall, level: "overall", label: "总体汇总" }];
  const usedStepKeys = new Set<string>();

  for (const scenario of selectedScenarios) {
    const interfaceRows: LayeredResultRow[] = [];
    for (const step of scenario.steps) {
      const row = matchStepRow(step.alias, step.templateId, rows);
      if (!row) continue;
      usedStepKeys.add(row.key);
      interfaceRows.push({
        ...row,
        key: `${scenario.id}:${step.alias}`,
        label: step.alias || step.templateId,
        level: "interface",
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        parentLabel: scenario.name
      });
    }
    if (!interfaceRows.length) continue;
    out.push({
      ...mergeRows(`scenario:${scenario.id}`, scenario.name, interfaceRows),
      level: "scenario",
      scenarioId: scenario.id,
      scenarioName: scenario.name
    });
    out.push(...interfaceRows);
  }

  const unmatched = rows.filter((row) => row.label !== "overall" && !usedStepKeys.has(row.key));
  if (unmatched.length) {
    out.push({
      ...mergeRows("scenario:unmatched", "未匹配场景", unmatched),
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

  return out;
}
