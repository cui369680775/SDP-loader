import { describe, expect, it } from "vitest";
import { normalizeRuntimeFailureSamples } from "./runtimeFailureModel";

describe("normalizeRuntimeFailureSamples", () => {
  it("sorts newest first and caps the display window", () => {
    const rows = normalizeRuntimeFailureSamples([
      { at: "2026-12-16T10:00:00Z", scenario: "s1", interface: "old", error_msg: "old" },
      { at: "2026-12-16T10:02:00Z", scenario: "s1", interface: "new", error_msg: "new" },
      { at: "2026-12-16T10:01:00Z", scenario: "s1", interface: "mid", error_msg: "mid" }
    ], 2);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.identifier)).toEqual(["s1 / new", "s1 / mid"]);
    expect(rows[0].errorMsg).toBe("new");
  });

  it("maps control and business failure fields into one shape", () => {
    const [control, business] = normalizeRuntimeFailureSamples([
      {
        at: "2026-12-16T10:01:00Z",
        user: "u1",
        step: "authInfo",
        status_code: 500,
        error_type: "http",
        error_msg: "server error",
        request: "GET http://example.test/auth",
        response: "{\"error\":\"boom\"}"
      },
      {
        at: "2026-12-16T10:00:00Z",
        user: "u2",
        scenario: "访问应用",
        interface: "登录",
        error_msg: "missing token",
        missing_vars: ["token"]
      }
    ], 20);
    expect(control.identifier).toBe("authInfo");
    expect(control.requestUrl).toBe("http://example.test/auth");
    expect(control.statusCode).toBe(500);
    expect(business.identifier).toBe("访问应用 / 登录");
    expect(business.errorMsg).toBe("missing token");
    expect(business.missingVars).toEqual(["token"]);
  });
});
