import type { ResultRow } from "./types";

export type SummaryFile = {
  total_steps: number;
  successful_steps: number;
  failed_steps: number;
  overall_rps: number;
  overall_p95_ms: number;
  overall_p99_ms: number;
  steps: Record<string, { count: number; success: number; fail: number; rps: number; p95_ms: number; p99_ms: number }>;
  per_step_errors?: Record<string, Record<string, number>>;
  per_step_error_msgs?: Record<string, Record<string, number>>;
  error_type_counter?: Record<string, number>;
  error_msg_counter?: Record<string, number>;
  target_duration_sec?: number;
};

export function parseSummaryObject(summary: any): ResultRow[] {
  if (!summary || typeof summary !== "object") return [];
  const rows: ResultRow[] = [
    {
      key: "overall",
      label: "overall",
      samples: Number(summary.total_steps || 0),
      success: Number(summary.successful_steps || 0),
      fail: Number(summary.failed_steps || 0),
      avgMs: Number(summary.overall_p50_ms || 0),
      minMs: 0,
      maxMs: 0,
      stddev: 0,
      errorRate: 0,
      tps: Number(Number(summary.overall_rps || 0).toFixed(2)),
      p95: Number(summary.overall_p95_ms || 0),
      p99: Number(summary.overall_p99_ms || 0)
    }
  ];
  const steps = summary.steps || {};
  for (const [name, value] of Object.entries(steps)) {
    const v = value as Record<string, any>;
    rows.push({
      key: name,
      label: name,
      samples: Number(v.count || 0),
      success: Number(v.success || 0),
      fail: Number(v.fail || 0),
      avgMs: Number(v.p50_ms || 0),
      minMs: 0,
      maxMs: 0,
      stddev: 0,
      errorRate: 0,
      tps: Number(Number(v.rps || 0).toFixed(2)),
      p95: Number(v.p95_ms || 0),
      p99: Number(v.p99_ms || 0)
    });
  }
  return rows;
}

export function mergeSummaries(summaries: any[]): any {
  const valid = summaries.filter((item) => item && typeof item === "object");
  if (!valid.length) return null;
  const merged: any = {
    total_steps: 0,
    successful_steps: 0,
    failed_steps: 0,
    overall_rps: 0,
    overall_p50_ms: 0,
    overall_p95_ms: 0,
    overall_p99_ms: 0,
    steps: {},
    per_step_errors: {},
    per_step_error_msgs: {},
    error_type_counter: {},
    error_msg_counter: {}
  };
  for (const summary of valid) {
    merged.total_steps += Number(summary.total_steps || 0);
    merged.successful_steps += Number(summary.successful_steps || 0);
    merged.failed_steps += Number(summary.failed_steps || 0);
    merged.overall_rps += Number(summary.overall_rps || 0);
    merged.overall_p95_ms = Math.max(merged.overall_p95_ms, Number(summary.overall_p95_ms || 0));
    merged.overall_p99_ms = Math.max(merged.overall_p99_ms, Number(summary.overall_p99_ms || 0));
    for (const [name, value] of Object.entries(summary.steps || {})) {
      const v = value as Record<string, any>;
      const target = merged.steps[name] || { count: 0, success: 0, fail: 0, rps: 0, p95_ms: 0, p99_ms: 0 };
      target.count += Number(v.count || 0);
      target.success += Number(v.success || 0);
      target.fail += Number(v.fail || 0);
      target.rps += Number(v.rps || 0);
      target.p95_ms = Math.max(target.p95_ms, Number(v.p95_ms || 0));
      target.p99_ms = Math.max(target.p99_ms, Number(v.p99_ms || 0));
      merged.steps[name] = target;
    }
    for (const [step, m] of Object.entries(summary.per_step_errors || {})) {
      merged.per_step_errors[step] = merged.per_step_errors[step] || {};
      for (const [k, n] of Object.entries(m as Record<string, number>)) {
        merged.per_step_errors[step][k] = (merged.per_step_errors[step][k] || 0) + Number(n || 0);
      }
    }
    for (const [step, m] of Object.entries(summary.per_step_error_msgs || {})) {
      merged.per_step_error_msgs[step] = merged.per_step_error_msgs[step] || {};
      for (const [k, n] of Object.entries(m as Record<string, number>)) {
        merged.per_step_error_msgs[step][k] = (merged.per_step_error_msgs[step][k] || 0) + Number(n || 0);
      }
    }
  }
  return merged;
}
