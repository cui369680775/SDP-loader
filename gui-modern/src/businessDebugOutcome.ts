export type BusinessDebugStepLike = {
  interface?: string;
  interface_id?: string;
  success?: boolean;
  error_msg?: string;
  error_type?: string;
};

export type BusinessDebugOutcome = {
  succeeded: boolean;
  failureReason: string;
  failedSteps: BusinessDebugStepLike[];
};

/**
 * Decides what a business interface debug run actually did.
 *
 * The Agent reports `status=done` for a debug run whose target request was
 * rejected, and a run that dies while loading the scenario file produces no
 * summary at all. Neither may be rendered as a green "done": the verdict has
 * to come from the job state plus the per-step results in summary.json.
 */
export function judgeBusinessDebugOutcome(input: {
  jobStatus?: string;
  jobError?: string;
  summary?: Record<string, any> | null;
}): BusinessDebugOutcome {
  const summary = input.summary && typeof input.summary === "object" ? input.summary : {};
  const steps = Array.isArray(summary.steps) ? (summary.steps as BusinessDebugStepLike[]) : [];
  const failedSteps = steps.filter((step) => step?.success === false);
  const jobFailed = input.jobStatus === "failed";
  const succeeded = !jobFailed && summary.success === true && failedSteps.length === 0;
  const failureReason = jobFailed
    ? (input.jobError || "执行端任务失败")
    : failedSteps.length
      ? failedSteps
        .map((step) => `${step.interface || step.interface_id || "接口"}: ${step.error_msg || step.error_type || "请求失败"}`)
        .join("；")
      : "";
  return { succeeded, failureReason, failedSteps };
}
