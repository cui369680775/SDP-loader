// Thin wrappers over the desktop shell's license commands.
//
// Manager and Agent refuse to start without a valid license, so these helpers
// deliberately never go through the Manager API: the shell is the only
// component that still runs at that moment.

import {
  appendLicenseRecord,
  evaluateLicense,
  type LicenseEvaluation
} from "./licenseStatus";

type LicenseFileResp = { path: string; content: string | null };

/** True when running inside the Tauri desktop shell rather than a browser. */
export function isDesktopShell(): boolean {
  return typeof window !== "undefined" && !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
  return tauriInvoke<T>(command, args);
}

/** Reads license.dat; null when the shell cannot see a file at all. */
export async function readLicenseFile(): Promise<LicenseFileResp | null> {
  if (!isDesktopShell()) return null;
  try {
    return await invoke<LicenseFileResp>("read_license_file");
  } catch {
    return null;
  }
}

/**
 * The Manager's last "license check failed" line written at or after `sinceMs`.
 * It is how the shell learns about refusals that the payload alone cannot
 * explain, such as a forged signature or a backwards clock. Callers pass the
 * moment they started the service so a refusal logged by an earlier attempt
 * cannot trigger a false alarm.
 */
export async function readLicenseStartupFailure(sinceMs = 0): Promise<string> {
  if (!isDesktopShell()) return "";
  try {
    const value = await invoke<string>("read_license_startup_failure", { sinceMs });
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** Writes the license atomically and returns its path. */
export async function importLicenseFile(content: string): Promise<string> {
  return invoke<string>("import_license", { content });
}

export type ImportOutcome = {
  ok: boolean;
  /** Fatal, user-facing reason when the file must not be written. */
  error?: string;
  /** Non-fatal note, e.g. the license only becomes valid later. */
  warning?: string;
  path?: string;
  incoming: LicenseEvaluation;
};

/**
 * Validates a picked file before it is written, then records the import.
 * Shared by the License page and the startup gate so both enforce the same
 * rules: a file that is not a license, or one already expired, never reaches
 * disk and cannot replace a working license.
 */
export async function importLicenseFromText(raw: string): Promise<ImportOutcome> {
  const incoming = evaluateLicense(raw, new Date());
  if (incoming.state === "missing" || incoming.state === "malformed") {
    return { ok: false, error: incoming.reason, incoming };
  }
  if (incoming.state === "expired") {
    return {
      ok: false,
      error: `所选许可证已于 ${incoming.payload?.not_after ?? "到期日"} 过期，请获取新的许可证后再导入`,
      incoming
    };
  }
  const path = await importLicenseFile(raw);
  appendLicenseRecord({
    at: new Date().toISOString(),
    license_id: incoming.payload?.license_id ?? "-",
    customer: incoming.payload?.customer ?? "-",
    not_after: incoming.payload?.not_after ?? "-",
    path
  });
  return {
    ok: true,
    path,
    incoming,
    warning:
      incoming.state === "not_yet_valid"
        ? `该许可证要到 ${incoming.payload?.not_before ?? "生效日"} 才生效，生效前服务仍会拒绝启动`
        : undefined
  };
}

export async function restartLocalServices(): Promise<void> {
  await invoke("restart_local_services");
}

/**
 * Evaluates what is on disk, optionally combining it with the Manager's
 * refusal message. Returns null when the shell is unavailable, which callers
 * treat as "nothing to enforce here".
 */
export async function probeLicense(startupFailure = ""): Promise<LicenseEvaluation | null> {
  const file = await readLicenseFile();
  if (!file) return null;
  return evaluateLicense(file.content, new Date(), startupFailure);
}
