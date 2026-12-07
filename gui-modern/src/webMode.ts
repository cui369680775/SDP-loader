// Web 模式识别与 Manager 地址解析。
//
// Manager 自己托管前端时会往 index.html 注入
// <meta name="sdp-web-runtime" content="manager">。桌面壳（Tauri）和
// `npm run dev` 都没有这个标记，继续使用本机 60443 的默认地址。
const MARKER = 'meta[name="sdp-web-runtime"]';
const LOOPBACK_DEFAULT = "http://127.0.0.1:60443";
// 旧版本默认端口。桌面版升级后模型里仍是这个值，必须迁移到新默认，
// 否则页面会去找一个已经没人监听的端口。
const LEGACY_MANAGER_PORT = "18081";

let cachedWebMode: boolean | null = null;

export function isWebMode(): boolean {
  if (cachedWebMode === null) {
    cachedWebMode = typeof document !== "undefined" && Boolean(document.querySelector(MARKER));
  }
  return cachedWebMode;
}

/** 仅供测试使用：模块级缓存会把前一个用例的结果带进下一个用例。 */
export function resetWebModeCacheForTests(): void {
  cachedWebMode = null;
}

function webOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) return window.location.origin;
  return LOOPBACK_DEFAULT;
}

function isLegacyLoopback(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    return loopback && parsed.port === LEGACY_MANAGER_PORT;
  } catch {
    return false;
  }
}

/** 新建配置时应使用的 Manager 地址。 */
export function defaultManagerBase(): string {
  return isWebMode() ? webOrigin() : LOOPBACK_DEFAULT;
}

/**
 * 把已保存的模型里的 Manager 地址解析成当前可用的地址。
 *
 * 操作者自己的电脑，因此在 Web 模式下只把“这个默认值”替换成页面源站，用户手工
 * Web 模式下页面由 Manager 自己托管，Manager 就是页面源站。此时任何保存下来的
 * 地址都必须忽略：写死 127.0.0.1 会指向操作者自己的电脑，写死上一次访问用过的
 * IP/主机名则会在换地址访问时变成跨域请求（Web 模式已关闭通配 CORS）。
 * 桌面模式下原样返回用户填写的地址。
 */
export function resolveManagerBase(configured?: string): string {
  if (isWebMode()) return webOrigin();
  const raw = String(configured ?? "").trim().replace(/\/+$/, "");
  if (!raw) return defaultManagerBase();
  if (isLegacyLoopback(raw)) return defaultManagerBase();
  return raw;
}
