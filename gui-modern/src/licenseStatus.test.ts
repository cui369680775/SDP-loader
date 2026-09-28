import { describe, it, expect } from "vitest";
import {
  appendLicenseRecord,
  cleanStartupFailure,
  decodeLicensePayload,
  evaluateLicense,
  isLicenseBlocking,
  listLicenseRecords,
  parseLicenseDate,
  type LicensePayload
} from "./licenseStatus";

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function envelope(claims: LicensePayload, signature = "c2lnbmF0dXJl"): string {
  return JSON.stringify({ v: 1, payload: toBase64Url(JSON.stringify(claims)), signature });
}

const validClaims: LicensePayload = {
  v: 1,
  license_id: "lic-20260928-ABCDEF",
  customer: "测试客户",
  issued_at: "2026-09-28",
  not_before: "2026-09-28",
  not_after: "2027-09-28"
};

describe("decodeLicensePayload", () => {
  it("decodes the envelope body without checking the signature", () => {
    const payload = decodeLicensePayload(envelope(validClaims));
    expect(payload?.license_id).toBe("lic-20260928-ABCDEF");
    expect(payload?.customer).toBe("测试客户");
  });

  it("returns null for content that is not a license", () => {
    expect(decodeLicensePayload("not json")).toBeNull();
    expect(decodeLicensePayload(JSON.stringify({ hello: "world" }))).toBeNull();
    expect(decodeLicensePayload(JSON.stringify({ payload: "" }))).toBeNull();
    expect(decodeLicensePayload(JSON.stringify({ payload: "!!!not base64!!!" }))).toBeNull();
    expect(decodeLicensePayload(JSON.stringify({ payload: toBase64Url("not an object") }))).toBeNull();
  });
});

describe("parseLicenseDate", () => {
  it("parses calendar dates as local midnight", () => {
    const parsed = parseLicenseDate("2026-09-28");
    expect(parsed).not.toBeNull();
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(8);
    expect(parsed?.getDate()).toBe(28);
  });

  it("rejects malformed and impossible dates", () => {
    expect(parseLicenseDate("2026/09/28")).toBeNull();
    expect(parseLicenseDate("2026-13-01")).toBeNull();
    expect(parseLicenseDate("")).toBeNull();
    expect(parseLicenseDate(undefined)).toBeNull();
  });
});

describe("evaluateLicense", () => {
  it("reports a missing file as blocking", () => {
    const result = evaluateLicense(null, new Date());
    expect(result.state).toBe("missing");
    expect(result.payload).toBeNull();
    expect(isLicenseBlocking(result.state)).toBe(true);
  });

  it("reports content that is not a license as malformed", () => {
    expect(evaluateLicense("garbage", new Date()).state).toBe("malformed");
    expect(evaluateLicense(envelope({ license_id: "x" }), new Date()).state).toBe("malformed");
    expect(evaluateLicense(JSON.stringify({ payload: toBase64Url("{}") }), new Date()).state).toBe(
      "malformed"
    );
  });

  it("accepts a license inside its window", () => {
    const result = evaluateLicense(envelope(validClaims), new Date(2026, 8, 28, 9, 30));
    expect(result.state).toBe("valid");
    expect(result.reason).toBe("");
    expect(isLicenseBlocking(result.state)).toBe(false);
    expect(result.validFrom).toBe("2026-09-28");
    expect(result.validUntil).toBe("2027-09-28");
  });

  it("still accepts the license on its final day", () => {
    const result = evaluateLicense(envelope(validClaims), new Date(2027, 8, 28, 23, 30));
    expect(result.state).toBe("valid");
    expect(result.daysRemaining).toBe(0);
  });

  it("expires the day after not_after", () => {
    const result = evaluateLicense(envelope(validClaims), new Date(2027, 8, 29, 0, 5));
    expect(result.state).toBe("expired");
    expect(result.reason).toContain("2027-09-28");
    expect(isLicenseBlocking(result.state)).toBe(true);
    expect(result.daysRemaining).toBe(0);
  });

  it("reports a future license as not yet valid", () => {
    const result = evaluateLicense(envelope(validClaims), new Date(2026, 8, 27, 12, 0));
    expect(result.state).toBe("not_yet_valid");
    expect(result.reason).toContain("2026-09-28");
    expect(isLicenseBlocking(result.state)).toBe(true);
  });

  it("counts remaining days inside the window", () => {
    const result = evaluateLicense(envelope(validClaims), new Date(2026, 8, 28, 0, 0));
    expect(result.daysRemaining).toBe(366);
  });

  it("marks a date-valid license invalid when the service refused on signature", () => {
    const result = evaluateLicense(
      envelope(validClaims),
      new Date(2026, 8, 28, 10, 0),
      "2026/09/28 20:58:39 license check failed: license signature is invalid"
    );
    expect(result.state).toBe("invalid_signature");
    expect(result.reason).toContain("签名校验未通过");
    expect(isLicenseBlocking(result.state)).toBe(true);
  });

  it("keeps expiry as the reason when both expiry and a startup failure exist", () => {
    const result = evaluateLicense(
      envelope(validClaims),
      new Date(2027, 9, 1, 10, 0),
      "2026/09/28 license check failed: license has expired"
    );
    expect(result.state).toBe("expired");
  });

  it("reports a clock rollback refusal using the service's own wording", () => {
    const result = evaluateLicense(
      envelope(validClaims),
      new Date(2026, 8, 28, 10, 0),
      "2026/09/28 21:02:08 license check failed: system clock moved backwards beyond tolerance"
    );
    expect(result.state).toBe("rejected");
    expect(result.reason).toContain("system clock moved backwards");
    expect(isLicenseBlocking(result.state)).toBe(true);
  });

  it("strips the timestamp and prefix from a manager log line", () => {
    expect(
      cleanStartupFailure("2026/09/28 20:58:39 license check failed: license signature is invalid")
    ).toBe("license signature is invalid");
    expect(cleanStartupFailure("  license check failed: license has expired  ")).toBe(
      "license has expired"
    );
  });
});

describe("license records", () => {
  it("records an import and keeps the newest first", () => {
    const record = {
      at: "2026-09-28T21:00:00+08:00",
      license_id: "lic-20260928-ABCDEF",
      customer: "测试客户",
      not_after: "2027-09-28",
      path: "C:\\ProgramData\\sdp-perf-agent\\license.dat"
    };
    const stored = appendLicenseRecord(record);
    expect(stored[0]).toEqual(record);
    expect(Array.isArray(listLicenseRecords())).toBe(true);
  });
});
