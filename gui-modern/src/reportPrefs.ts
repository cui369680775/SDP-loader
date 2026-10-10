// 报告生成的轻量偏好（当前只有并发生成章节数）：放在 localStorage 而不是
// LLM 配置里——它属于"这次生成怎么跑"，与端点/密钥无关。

const KEY = "quic-loader-report-prefs-v1";

function defaultStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadReportConcurrency(store: Storage | null = defaultStorage()): number {
  if (!store) return 2;
  try {
    const value = Number(store.getItem(KEY));
    if (Number.isFinite(value) && value >= 1 && value <= 4) return Math.round(value);
  } catch {
    /* 读取失败用默认值 */
  }
  return 2;
}

export function saveReportConcurrency(value: number, store: Storage | null = defaultStorage()): void {
  if (!store) return;
  const numeric = Number(value);
  // 不能用 `Number(value) || 2`：0 会被当成"没填"落到 2，越过下限夹取。
  const clamped = Math.min(4, Math.max(1, Math.round(Number.isFinite(numeric) ? numeric : 2)));
  try {
    store.setItem(KEY, String(clamped));
  } catch {
    /* 存储不可用时保持内存态即可 */
  }
}
