// Web 模式下把测试配置镜像到 Manager 主机。
//
// 桌面版只存 localStorage，天然按机器隔离；Linux Web 部署里浏览器可能每天
// 换一台，于是同一份 JSON 再写一份到 <work-dir>/web-model.json。部署是单用户，
// 因此不需要冲突合并，后写覆盖先写。
import { defaultManagerBase, isWebMode } from "./webMode";

const SAVE_DEBOUNCE_MS = 800;
const HYDRATE_TIMEOUT_MS = 3000;

let pending: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;

function modelURL(): string {
  return `${defaultManagerBase().replace(/\/+$/, "")}/api/web/model`;
}

/** 记下最新一份配置，静默 800ms 后写回服务端。 */
export function queueWebModelSave(serialized: string): void {
  if (!isWebMode()) return;
  pending = serialized;
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flushWebModelSave();
  }, SAVE_DEBOUNCE_MS);
}

export async function flushWebModelSave(): Promise<void> {
  if (!isWebMode() || flushing || pending === null) return;
  const body = pending;
  flushing = true;
  try {
    const resp = await fetch(modelURL(), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    if (pending === body) pending = null;
  } catch (error) {
    // 服务端不可达时浏览器副本仍在，刷新页面后还能继续用；下一次改动会重试。
    console.warn("Web 配置保存失败（本浏览器副本已保留）", error);
  } finally {
    flushing = false;
  }
}

/**
 * 启动时先用服务端配置覆盖 localStorage，随后 loadModel() 照常读取。
 * 服务端还没有配置、请求失败或超时都直接忽略，退回浏览器缓存。
 */
export async function hydrateWebModel(storageKey: string): Promise<void> {
  if (!isWebMode()) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HYDRATE_TIMEOUT_MS);
  try {
    const resp = await fetch(modelURL(), { cache: "no-store", signal: controller.signal });
    if (!resp.ok) return;
    const raw = await resp.text();
    if (!raw.trim() || raw.trim() === "null") return;
    JSON.parse(raw);
    localStorage.setItem(storageKey, raw);
  } catch (error) {
    console.warn("读取服务端配置失败，继续使用本浏览器缓存", error);
  } finally {
    clearTimeout(timeout);
  }
}

/** 关闭页面前把尚未写回的改动发出去。 */
export function installWebModelFlushOnUnload(): void {
  if (!isWebMode() || typeof window === "undefined") return;
  window.addEventListener("beforeunload", () => {
    if (pending === null) return;
    try {
      void fetch(modelURL(), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: pending,
        keepalive: true
      });
    } catch {
      // beforeunload 里没有可用的恢复手段，浏览器副本仍然保留。
    }
  });
}
