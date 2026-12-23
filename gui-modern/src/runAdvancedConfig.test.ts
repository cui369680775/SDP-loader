import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "./defaults_jmx";
import { controlRunAdvancedPayload, controlRunAdvancedScenarioFields, DEFAULT_RUN_ADVANCED, normalizedRunAdvanced } from "./runAdvancedConfig";

describe("runAdvancedConfig", () => {
  it("exposes safe defaults that preserve legacy behaviour", () => {
    expect(DEFAULT_MODEL.run.identityCloneLimit).toBe(1);
    expect(DEFAULT_MODEL.run.globalRps).toBe(0);
    expect(DEFAULT_MODEL.run.transientRetryAttempts).toBe(0);
    expect(DEFAULT_MODEL.run.perWorkerTransport).toBe(false);
    expect(DEFAULT_RUN_ADVANCED.transientRetryBackoffMs).toBe(250);
  });

  it("maps advanced knobs to the Agent start payload", () => {
    const payload = controlRunAdvancedPayload({
      identityCloneLimit: 4,
      globalRps: 200,
      loginRps: 20,
      logoutRps: 10,
      refreshRps: 15,
      transientRetryAttempts: 2,
      transientRetryBackoffMs: 150,
      clientGuardMaxHeapMb: 2048,
      clientGuardMaxGoroutines: 50000,
      perWorkerTransport: true
    });
    expect(payload).toEqual({
      identity_clone_limit: 4,
      global_rps: 200,
      login_rps: 20,
      logout_rps: 10,
      refresh_rps: 15,
      transient_retry_attempts: 2,
      transient_retry_backoff: "150ms",
      client_guard_max_heap_mb: 2048,
      client_guard_max_goroutines: 50000,
      per_worker_transport: true
    });
  });

  it("maps advanced knobs to scenario.generated.json camelCase fields", () => {
    const fields = controlRunAdvancedScenarioFields({ identityCloneLimit: 2, globalRps: 50 });
    expect(fields.identityCloneLimit).toBe(2);
    expect(fields.globalRps).toBe(50);
    expect(fields.loginRps).toBe(0);
    expect(fields.transientRetryBackoff).toBe("250ms");
    expect(fields.perWorkerTransport).toBe(false);
  });

  it("clamps invalid values to safe defaults", () => {
    const normalized = normalizedRunAdvanced({
      identityCloneLimit: -3,
      globalRps: -1,
      transientRetryAttempts: Number.NaN,
      transientRetryBackoffMs: -5,
      perWorkerTransport: 1 as unknown as boolean
    });
    expect(normalized.identityCloneLimit).toBe(1);
    expect(normalized.globalRps).toBe(0);
    expect(normalized.transientRetryAttempts).toBe(0);
    expect(normalized.transientRetryBackoffMs).toBe(0);
    expect(normalized.perWorkerTransport).toBe(true);
  });
});
