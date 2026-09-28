// License payload decoding and state evaluation.
//
// The Go side (Manager/Agent) is the authority: it verifies the ed25519
// signature before serving anything. This module only reads what is already on
// disk so the shell can explain *why* a service refused to start while it is
// the one component still running.

export type LicenseState =
  | "missing"
  | "malformed"
  | "not_yet_valid"
  | "expired"
  | "invalid_signature"
  | "rejected"
  | "valid";

export type LicensePayload = {
  v?: number;
  license_id?: string;
  customer?: string;
  issued_at?: string;
  not_before?: string;
  not_after?: string;
};

export type LicenseEvaluation = {
  state: LicenseState;
  reason: string;
  payload: LicensePayload | null;
  daysRemaining: number;
  /** Whole-day validity window as displayed, "" when unavailable. */
  validFrom: string;
  validUntil: string;
};

export const LICENSE_LOG_KEY = "quic-loader.license-log.v1";

export type LicenseRecord = {
  at: string;
  license_id: string;
  customer: string;
  not_after: string;
  path: string;
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Parses YYYY-MM-DD as a local-midnight Date; JS date strings are UTC. */
export function parseLicenseDate(value: string | undefined): Date | null {
  const match = DATE_PATTERN.exec((value ?? "").trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

function base64UrlDecode(value: string): string {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Decodes the license envelope body without touching the signature, mirroring
 * Go's license.DecodePayload. Returns null when the file is not a license.
 */
export function decodeLicensePayload(raw: string): LicensePayload | null {
  let envelope: unknown;
  try {
    envelope = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!envelope || typeof envelope !== "object") return null;
  const payload = (envelope as { payload?: unknown }).payload;
  if (typeof payload !== "string" || !payload.trim()) return null;
  try {
    const body: unknown = JSON.parse(base64UrlDecode(payload));
    if (!body || typeof body !== "object") return null;
    return body as LicensePayload;
  } catch {
    return null;
  }
}

function stateForWindow(payload: LicensePayload, now: Date): LicenseEvaluation | null {
  const notBefore = parseLicenseDate(payload.not_before);
  const notAfter = parseLicenseDate(payload.not_after);
  if (!notBefore || !notAfter) return null;

  // Exclusive upper bound: the whole not_after day stays usable, matching Go.
  const end = new Date(notAfter.getFullYear(), notAfter.getMonth(), notAfter.getDate() + 1);
  const daysRemaining = Math.max(0, Math.floor((end.getTime() - now.getTime()) / DAY_MS));

  const base = {
    payload,
    validFrom: payload.not_before ?? "",
    validUntil: payload.not_after ?? "",
    daysRemaining,
  };
  if (now.getTime() < notBefore.getTime()) {
    return {
      ...base,
      state: "not_yet_valid",
      reason: `许可证尚未生效，生效日期 ${payload.not_before}`,
    };
  }
  if (now.getTime() >= end.getTime()) {
    return { ...base, state: "expired", reason: `许可证已于 ${payload.not_after} 到期` };
  }
  return { ...base, state: "valid", reason: "" };
}

/**
 * Combines what is on disk with whatever the Manager reported when it refused
 * to start. A date-valid license accompanied by a "license check failed" line
 * can only mean the signature did not verify.
 */
export function evaluateLicense(
  content: string | null,
  now: Date,
  startupFailure = ""
): LicenseEvaluation {
  if (content === null || !content.trim()) {
    return {
      state: "missing",
      reason: "未找到许可证文件，请导入 license.dat 重新授权",
      payload: null,
      daysRemaining: 0,
      validFrom: "",
      validUntil: "",
    };
  }
  const payload = decodeLicensePayload(content);
  if (!payload) {
    return {
      state: "malformed",
      reason: "许可证文件内容无法解析，请重新导入有效的 license.dat",
      payload: null,
      daysRemaining: 0,
      validFrom: "",
      validUntil: "",
    };
  }
  const evaluated = stateForWindow(payload, now);
  if (!evaluated) {
    return {
      state: "malformed",
      reason: "许可证缺少生效日期或到期日期，请重新导入有效的 license.dat",
      payload,
      daysRemaining: 0,
      validFrom: payload.not_before ?? "",
      validUntil: payload.not_after ?? "",
    };
  }
  if (startupFailure.trim() && evaluated.state === "valid") {
    const detail = cleanStartupFailure(startupFailure);
    // A signature refusal is the common case (dates edited by hand) and earns
    // a specific message; anything else (clock rollback, missing embedded key)
    // is reported with the service's own wording.
    if (/signature/i.test(detail)) {
      return {
        ...evaluated,
        state: "invalid_signature",
        reason: "许可证签名校验未通过，文件可能已被修改，请重新导入原始 license.dat"
      };
    }
    return {
      ...evaluated,
      state: "rejected",
      reason: detail ? `服务拒绝启动：${detail}` : "服务拒绝启动，请检查许可证与系统时间"
    };
  }
  return evaluated;
}

/** Strips the `2026/09/28 20:58:39 license check failed: ` prefix from a log line. */
export function cleanStartupFailure(line: string): string {
  return line
    .trim()
    .replace(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}\s*/, "")
    .replace(/^license check failed:\s*/, "");
}

/** True when the platform must refuse to start services. */
export function isLicenseBlocking(state: LicenseState): boolean {
  return state !== "valid";
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function listLicenseRecords(): LicenseRecord[] {
  const storage = safeLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(LICENSE_LOG_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is LicenseRecord => !!item && typeof item === "object");
  } catch {
    return [];
  }
}

/** Records one successful import, newest first, capped at 10 entries. */
export function appendLicenseRecord(record: LicenseRecord): LicenseRecord[] {
  const storage = safeLocalStorage();
  const next = [record, ...listLicenseRecords().filter((item) => item.at !== record.at)].slice(0, 10);
  if (storage) {
    try {
      storage.setItem(LICENSE_LOG_KEY, JSON.stringify(next));
    } catch {
      // Quota or privacy mode: the record simply is not persisted.
    }
  }
  return next;
}
