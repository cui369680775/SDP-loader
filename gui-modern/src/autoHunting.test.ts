import { describe, it, expect } from 'vitest';
import { evaluateHuntingStep, DEFAULT_HUNTING_GUARDRAILS } from './autoHunting';

describe('evaluateHuntingStep', () => {
  it('should step up when all metrics satisfy guardrails', () => {
    const decision = evaluateHuntingStep(
      {
        concurrency: 500,
        errorRate: 0.001,
        p95LatencyMs: 320,
        cpuUsagePercent: 45,
        memoryUsagePercent: 50,
      },
      DEFAULT_HUNTING_GUARDRAILS,
      100,
      20,
      400
    );

    expect(decision.action).toBe('step_up');
    expect(decision.nextConcurrency).toBe(600);
    expect(decision.isSafe).toBe(true);
    expect(decision.safeCapacityLimit).toBe(500);
  });

  it('should trip cliff and stop when step cannot be refined further', () => {
    const decision = evaluateHuntingStep(
      {
        concurrency: 1200,
        errorRate: 0.05,
        p95LatencyMs: 2200,
        cpuUsagePercent: 92,
        memoryUsagePercent: 75,
      },
      DEFAULT_HUNTING_GUARDRAILS,
      20,
      20,
      1000
    );

    expect(decision.action).toBe('trip_cliff');
    expect(decision.isSafe).toBe(false);
    expect(decision.safeCapacityLimit).toBe(1000);
    expect(decision.cliffPoint).toBe(1200);
    expect(decision.violatedReasons.length).toBeGreaterThan(0);
  });
});
