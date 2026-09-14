import { describe, expect, it } from "vitest";
import invalidAgentJobs from "../../testdata/result-fixtures/invalid-agent-jobs-v1.json";
import multiAgentSummaries from "../../testdata/result-fixtures/multi-agent-summaries-v1.json";
import partialFailureSummary from "../../testdata/result-fixtures/partial-failure-summary-v1.json";
import singleAgentSummary from "../../testdata/result-fixtures/single-agent-summary-v1.json";
import { businessAgentRows } from "./businessResult";
import { buildJsonReport } from "./reportExport";
import { mergeSummaries, parseSummaryObject } from "./resultParser";

describe("legacy result fixtures", () => {
  it("parses the single-agent summary without changing totals", () => {
    const rows = parseSummaryObject(singleAgentSummary);

    expect(rows.map((row) => row.label)).toEqual(["overall", "login", "access_policy"]);
    expect(rows[0]).toMatchObject({ samples: 300, success: 297, fail: 3, tps: 25, errorRate: 1 });
  });

  it("merges multi-agent summaries with additive traffic and failures", () => {
    const merged = mergeSummaries(multiAgentSummaries);

    expect(merged).toMatchObject({
      total_steps: 400,
      successful_steps: 394,
      failed_steps: 6,
      overall_rps: 38
    });
    expect(merged.steps.login).toMatchObject({ count: 200, success: 197, fail: 3, rps: 19 });
  });

  it("preserves partial-failure evidence in parsed rows and JSON reports", () => {
    const rows = parseSummaryObject(partialFailureSummary);
    const report = JSON.parse(buildJsonReport([], [], {
      generatedAt: "2026-08-04T04:20:00Z",
      status: "completed_with_failures",
      summary: partialFailureSummary
    }));

    expect(rows[0]).toMatchObject({ samples: 120, success: 90, fail: 30, errorRate: 25 });
    expect(partialFailureSummary.failure_samples[0].error_type).toBe("timeout");
    expect(report.meta).toMatchObject({
      generatedAt: "2026-08-04T04:20:00Z",
      status: "completed_with_failures",
      summary: partialFailureSummary
    });
  });

  it("keeps an invalid Agent visible instead of treating it as an empty success", () => {
    const rows = businessAgentRows(invalidAgentJobs);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      agentId: "agent-201",
      status: "failed",
      concurrency: 500,
      total: 0,
      success: 0,
      fail: 0,
      error: "agent health check failed: connection refused"
    });
  });
});
