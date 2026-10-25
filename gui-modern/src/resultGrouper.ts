import type { ResultRow, ScenarioModel } from "./types";
import { aggregateResultRows } from "./resultParser";
import { effectiveControlScenarioSteps } from "./scenarioBuilder";

export type LayeredResultRow = ResultRow & {
  level: "overall" | "scenario" | "interface";
  scenarioId?: string;
  scenarioName?: string;
  parentLabel?: string;
  /**
   * summary 里没有场景维度（只按 step 汇总），却配置了多个场景时置 true：
   * 此时接口行只能挂在单一分组下，否则同一批样本会被复制到每个场景。
   */
  scenarioDimensionUnavailable?: boolean;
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

  /**
   * summary 的 steps 只有「按接口聚合」一个维度，没有 scenario 字段。当我们配置了
   * 多个场景、而它们的步骤又指向同一批接口时，无法判断这些样本属于哪个场景。
   * 这种情况下按场景拆分必然是把同一批样本复制若干份（场景 A 9518 + 场景 B 9518），
   * 所以只保留一层接口明细，并标记维度不可用，让页面如实说明。
   */
  const claims = new Map<string, Set<string>>();
  // 按场景步骤顺序记录首次认领顺序：summary 的 steps 是 map，Go 侧按 key 排序输出，
  // 直接遍历会得到 authInfo/login/mfa/accessPolicy 这种字母序，链路顺序就丢了。
  const claimOrder: string[] = [];
  for (const scenario of selectedScenarios) {
    for (const step of effectiveControlScenarioSteps(scenario)) {
      const row = matchStepRow(step.alias, step.templateId, rows);
      if (!row) continue;
      const owners = claims.get(row.key) || new Set<string>();
      owners.add(scenario.id);
      claims.set(row.key, owners);
      if (!claimOrder.includes(row.key)) claimOrder.push(row.key);
    }
  }
  const scenarioDimensionUnavailable = [...claims.values()].some((owners) => owners.size > 1);

  if (scenarioDimensionUnavailable) {
    const rowByKey = new Map(rows.map((row) => [row.key, row] as const));
    const coveredRows = claimOrder
      .map((key) => rowByKey.get(key))
      .filter((row): row is ResultRow => Boolean(row));
    if (coveredRows.length) {
      const groupId = "interface-only";
      const groupName = "接口明细（summary 无场景维度）";
      out.push({
        ...aggregateResultRows(`scenario:${groupId}`, groupName, coveredRows),
        level: "scenario",
        scenarioId: groupId,
        scenarioName: groupName,
        scenarioDimensionUnavailable: true
      });
      out.push(...coveredRows.map((row) => ({
        ...row,
        key: `${groupId}:${row.key}`,
        level: "interface" as const,
        scenarioId: groupId,
        scenarioName: groupName,
        parentLabel: groupName,
        scenarioDimensionUnavailable: true
      })));
      coveredRows.forEach((row) => usedStepKeys.add(row.key));
    }
  }

  for (const scenario of scenarioDimensionUnavailable ? [] : selectedScenarios) {
    const interfaceRows: LayeredResultRow[] = [];
    const steps = effectiveControlScenarioSteps(scenario);
    for (const step of steps) {
      const row = matchStepRow(step.alias, step.templateId, rows);
      if (!row) continue;
      // 一条 summary 行只能归属一个场景：多场景共用同一步骤时，先匹配到的场景拿走，
      // 后面的场景不再重复计数。否则「场景 A 9518 + 场景 B 9518」会把总量翻倍。
      if (usedStepKeys.has(row.key)) continue;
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
