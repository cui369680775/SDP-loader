// Web 模式登录态。桌面模式不调用这些接口（服务端也没有注册）。
import { isWebMode } from "./webMode";

export type WebSession = { required: boolean; authenticated: boolean; user?: string };

// The gate resolves this before the app mounts, so pages rendered afterwards
// can hide account actions in a -web-no-auth deployment.
let loginRequired: boolean | null = null;

export function setWebLoginRequired(required: boolean): void {
  loginRequired = required;
}

export function isWebLoginRequired(): boolean {
  return loginRequired === true;
}

function apiPath(path: string): string {
  return `${window.location.origin.replace(/\/+$/, "")}${path}`;
}

export async function fetchWebSession(): Promise<WebSession> {
  if (!isWebMode()) return { required: false, authenticated: true };
  try {
    const resp = await fetch(apiPath("/api/web/session"), { cache: "no-store", credentials: "same-origin" });
    if (!resp.ok) return { required: false, authenticated: true };
    const data = await resp.json();
    return {
      required: Boolean(data?.required),
      authenticated: Boolean(data?.authenticated),
      user: typeof data?.user === "string" ? data.user : undefined
    };
  } catch {
    // Manager 不可达时让主界面自己报错，不要卡在登录页。
    return { required: false, authenticated: true };
  }
}

export async function loginWeb(user: string, secret: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const resp = await fetch(apiPath("/api/web/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ user, secret })
    });
    if (resp.ok) return { ok: true };
    let message = "";
    try {
      const data = await resp.json();
      message = String(data?.error || "");
    } catch {
      // 非 JSON 响应（例如代理返回的 502 页面）走下面的兜底文案。
    }
    return { ok: false, error: message || `登录失败（HTTP ${resp.status}）` };
  } catch {
    return { ok: false, error: "无法连接 Manager，请确认服务已启动" };
  }
}

export async function changeWebSecret(currentSecret: string, newSecret: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const resp = await fetch(apiPath("/api/web/change-secret"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ current_secret: currentSecret, new_secret: newSecret })
    });
    if (resp.ok) return { ok: true };
    let message = "";
    try {
      const data = await resp.json();
      message = String(data?.error || "");
    } catch {
      // 非 JSON 响应走兜底文案。
    }
    return { ok: false, error: message || `修改失败（HTTP ${resp.status}）` };
  } catch {
    return { ok: false, error: "无法连接 Manager，请确认服务已启动" };
  }
}

export async function logoutWeb(): Promise<void> {
  try {
    await fetch(apiPath("/api/web/logout"), { method: "POST", credentials: "same-origin" });
  } catch {
    // 网络失败也继续刷新页面：重新加载后登录闸门会重新判断。
  }
}
