import { isWebMode } from "./webMode";

export const WEB_AUTH_LOST_EVENT = "sdp:web-auth-lost";

// Requests that legitimately answer 401 without meaning "your session is gone".
// Wrong credentials on the login page or on change-secret must not bounce the
// operator back to a blank login form.
const AUTH_PATHS = ["/api/web/login", "/api/web/session", "/api/web/logout", "/api/web/change-secret"];

type GuardedFetch = typeof fetch & { __sdpSessionGuard?: boolean };

/**
 * Web 模式下监听会话失效（12 小时过期、密码被改、服务重启后 key 变化）。
 *
 * Manager 的鉴权中间件返回 401 + login_required；Agent 自己也可能通过
 * /api/agent/proxy 返回 401（例如 Agent Token 错误），不能把那种 401 当成
 * 登录失效，否则会莫名把操作者踢回登录页。
 */
export function installWebSessionGuard(): void {
  if (!isWebMode() || typeof window === "undefined") return;
  const target = window as typeof window & { fetch: GuardedFetch };
  if (target.fetch.__sdpSessionGuard) return;
  const original = target.fetch.bind(window);
  const guarded: GuardedFetch = async (input, init) => {
    const response = await original(input, init);
    if (response.status !== 401) return response;
    const rawUrl = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    let path = rawUrl;
    try {
      path = new URL(rawUrl, window.location.origin).pathname;
    } catch {
      // keep the raw value
    }
    if (AUTH_PATHS.some((item) => path.startsWith(item))) return response;
    try {
      const data = (await response.clone().json()) as { login_required?: boolean };
      if (data?.login_required === true) {
        window.dispatchEvent(new Event(WEB_AUTH_LOST_EVENT));
      }
    } catch {
      // Non-JSON 401 is not ours.
    }
    return response;
  };
  guarded.__sdpSessionGuard = true;
  target.fetch = guarded;
}
