import { describe, expect, it } from "vitest";
import { hasRealBusinessResult, realBusinessActionHasEvidence, realBusinessScenarioMetrics, visibleRealBusinessUserStates } from "./realBusinessResult";

describe("real business result presentation", () => {
  it("removes user states that have no reported users", () => {
    expect(visibleRealBusinessUserStates({ pending: 0, initializing: 0, ready: 8, done: 2, failed: 0 })).toEqual([
      { key: "ready", name: "Ready", value: 8 },
      { key: "done", name: "完成", value: 2 }
    ]);
  });

  it("only treats action rows with actual receipts as evidence", () => {
    expect(realBusinessActionHasEvidence({ success: 0, fail: 0, skipped: 0 })).toBe(false);
    expect(realBusinessActionHasEvidence({ skipped: 1, reason: "条件分支未命中" })).toBe(true);
    expect(realBusinessActionHasEvidence({ reason: "缺少变量", missing_vars: ["token"] })).toBe(true);
  });

  it("recognizes scenario receipts even when stage aggregation is absent", () => {
    expect(hasRealBusinessResult({ kind: "mixed_journey_multi_scenario", stages: {}, scenario_results: [{ scenario_id: "online" }] })).toBe(true);
  });

  it("groups actual scenario receipts instead of the generic journey metric", () => {
    const rows = realBusinessScenarioMetrics({
      elapsed_sec: 10,
      metric_model: { journey_metrics: [{ journey_id: "mixed", name: "真实业务场景", completed: 3 }] },
      scenario_results: [
        { scenario_id: "browse", scenario_name: "浏览应用", completed_users: 1, failed_users: 0, business: { total_requests: 2, avg_ms: 20, p95_ms: 30 } },
        { scenario_id: "browse", scenario_name: "浏览应用", completed_users: 1, failed_users: 0, business: { total_requests: 2, avg_ms: 40, p95_ms: 50 } },
        { scenario_id: "download", scenario_name: "文件下载", completed_users: 0, failed_users: 1 }
      ]
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ scenarioId: "browse", scenarioName: "浏览应用", completed: 2, failed: 0, scenarioTps: 0.2, avgMs: 30, p95Ms: 50 });
    expect(rows[1]).toMatchObject({ scenarioId: "download", completed: 0, failed: 1 });
  });

  it("merges same-name receipts when the backend omits scenario IDs", () => {
    const rows = realBusinessScenarioMetrics({
      elapsed_sec: 10,
      scenario_results: [
        { scenario_name: "浏览应用", completed_users: 1, failed_users: 0 },
        { scenario_name: "浏览应用", completed_users: 2, failed_users: 1 }
      ]
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scenarioId: "浏览应用", completed: 3, failed: 1 });
  });
});
