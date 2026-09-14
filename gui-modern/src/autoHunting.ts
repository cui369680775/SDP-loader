export interface HuntingGuardrails {
  maxErrorRate: number;
  maxP95LatencyMs: number;
  maxCpuUsagePercent: number;
  maxMemoryUsagePercent: number;
}

export interface HuntingStepResult {
  concurrency: number;
  errorRate: number;
  p95LatencyMs: number;
  cpuUsagePercent: number;
  memoryUsagePercent: number;
}

export type HuntingDecisionAction = 'step_up' | 'converged' | 'trip_cliff';

export interface HuntingDecision {
  action: HuntingDecisionAction;
  nextConcurrency: number;
  isSafe: boolean;
  violatedReasons: string[];
  safeCapacityLimit?: number;
  cliffPoint?: number;
}

export const DEFAULT_HUNTING_GUARDRAILS: HuntingGuardrails = {
  maxErrorRate: 0.01,
  maxP95LatencyMs: 1500,
  maxCpuUsagePercent: 85,
  maxMemoryUsagePercent: 88,
};

export function evaluateHuntingStep(
  currentResult: HuntingStepResult,
  guardrails: HuntingGuardrails = DEFAULT_HUNTING_GUARDRAILS,
  stepSize: number = 100,
  minStepSize: number = 20,
  lastSafeConcurrency: number = 0
): HuntingDecision {
  const violated: string[] = [];

  if (currentResult.errorRate > guardrails.maxErrorRate) {
    violated.push('错误率超标 (' + (currentResult.errorRate * 100).toFixed(1) + '% > ' + (guardrails.maxErrorRate * 100).toFixed(1) + '%)');
  }
  if (currentResult.p95LatencyMs > guardrails.maxP95LatencyMs) {
    violated.push('P95 延迟突破安全阈值 (' + currentResult.p95LatencyMs.toFixed(0) + 'ms > ' + guardrails.maxP95LatencyMs + 'ms)');
  }
  if (currentResult.cpuUsagePercent > guardrails.maxCpuUsagePercent) {
    violated.push('CPU 使用率接近崩溃红线 (' + currentResult.cpuUsagePercent.toFixed(1) + '% > ' + guardrails.maxCpuUsagePercent + '%)');
  }
  if (currentResult.memoryUsagePercent > guardrails.maxMemoryUsagePercent) {
    violated.push('内存使用率触碰安全水位 (' + currentResult.memoryUsagePercent.toFixed(1) + '% > ' + guardrails.maxMemoryUsagePercent + '%)');
  }

  if (violated.length === 0) {
    return {
      action: 'step_up',
      nextConcurrency: currentResult.concurrency + stepSize,
      isSafe: true,
      violatedReasons: [],
      safeCapacityLimit: currentResult.concurrency,
    };
  }

  if (stepSize > minStepSize) {
    const refinedStep = Math.max(minStepSize, Math.floor(stepSize / 2));
    const nextTarget = Math.max(lastSafeConcurrency, currentResult.concurrency - refinedStep);
    return {
      action: 'step_up',
      nextConcurrency: nextTarget,
      isSafe: false,
      violatedReasons: violated,
      safeCapacityLimit: lastSafeConcurrency,
      cliffPoint: currentResult.concurrency,
    };
  }

  return {
    action: 'trip_cliff',
    nextConcurrency: lastSafeConcurrency,
    isSafe: false,
    violatedReasons: violated,
    safeCapacityLimit: lastSafeConcurrency,
    cliffPoint: currentResult.concurrency,
  };
}
