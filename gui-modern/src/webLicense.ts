import { isWebMode } from "./webMode";

export type WebLicenseStatus = {
  valid: boolean;
  error?: string;
  license_id?: string;
  customer?: string;
  not_after?: string;
  days_remaining?: number;
};

function apiPath(path: string): string {
  return `${window.location.origin.replace(/\/+$/, "")}${path}`;
}

export async function fetchWebLicense(): Promise<WebLicenseStatus> {
  if (!isWebMode()) return { valid: true };
  try {
    const resp = await fetch(apiPath("/api/web/license"), { cache: "no-store", credentials: "same-origin" });
    if (!resp.ok) return { valid: false, error: `读取许可证状态失败（HTTP ${resp.status}）` };
    return (await resp.json()) as WebLicenseStatus;
  } catch {
    return { valid: false, error: "无法连接 Manager" };
  }
}

export async function uploadWebLicense(content: string): Promise<{ ok: boolean; error?: string; status?: WebLicenseStatus }> {
  if (!isWebMode()) return { ok: false, error: "仅 Web 模式支持在页面导入许可证" };
  try {
    const resp = await fetch(apiPath("/api/web/license"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ content })
    });
    let data: unknown = null;
    try {
      data = await resp.json();
    } catch {
      // 非 JSON 响应走兜底文案。
    }
    if (!resp.ok) {
      const message = (data as { error?: string } | null)?.error;
      return { ok: false, error: message || `导入失败（HTTP ${resp.status}）` };
    }
    return { ok: true, status: data as WebLicenseStatus };
  } catch {
    return { ok: false, error: "无法连接 Manager" };
  }
}
