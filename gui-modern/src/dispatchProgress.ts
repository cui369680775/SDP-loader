import { useEffect, useState } from "react";

// 任务下发进度：反向隧道有效带宽只有几 MB/s，控制层/业务层专项会把整个 CSV
// 用户池 + 场景 JSON 内联进一次 /start 请求，几 MB 的包在公网链路上要下发十几秒。
// 这里按"当前正在下发"跟踪，UI 展示"正在下发 X · 7.5 MB · 已用 12s"，避免大包
// 下发时只有按钮 loading、没有可感知的进度反馈。

export type DispatchProgressSnapshot = {
  active: boolean;
  label: string;
  targetLabel: string;
  bytes: number;
  elapsedMs: number;
  concurrent: number;
};

// 小于此值直接忽略：健康检查/状态轮询都远小于它，不该弹进度卡。
const SLOW_DISPATCH_BYTES = 512 * 1024;

type Entry = {
  key: string;
  label: string;
  targetLabel: string;
  bytes: number;
  startedAt: number;
};

const entries = new Map<string, Entry>();
let latestKey = "";
let tickVersion = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function emit() {
  tickVersion += 1;
  listeners.forEach((listener) => listener());
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(() => {
    if (!entries.size) return;
    emit();
  }, 1000);
}

function clearTimerIfIdle() {
  if (timer && !entries.size) {
    clearInterval(timer);
    timer = null;
  }
}

// 返回一个 key，结束时用 endDispatchProgress(key) 结束；包太小返回空串，
// 表示这次下发不值得展示进度（健康检查、状态轮询）。
export function beginDispatchProgress(label: string, targetLabel: string, bytes: number) {
  if (bytes < SLOW_DISPATCH_BYTES) return "";
  const key = `${label}::${targetLabel}::${bytes}::${Math.random()}`;
  entries.set(key, { key, label, targetLabel, bytes, startedAt: Date.now() });
  latestKey = key;
  emit();
  ensureTimer();
  return key;
}

export function endDispatchProgress(key: string) {
  if (!key) return;
  if (entries.delete(key) && key === latestKey) {
    const remaining = [...entries.keys()];
    latestKey = remaining.length ? remaining[remaining.length - 1] : "";
  }
  emit();
  clearTimerIfIdle();
}

// 仅供单测清理模块级状态。
export function resetDispatchProgressForTest() {
  entries.clear();
  latestKey = "";
  clearTimerIfIdle();
  emit();
}

export function subscribeDispatchProgress(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDispatchProgressVersion() {
  return tickVersion;
}

export function getDispatchProgress(): DispatchProgressSnapshot {
  const latest = latestKey ? entries.get(latestKey) : undefined;
  if (!latest) {
    return { active: false, label: "", targetLabel: "", bytes: 0, elapsedMs: 0, concurrent: 0 };
  }
  return {
    active: true,
    label: latest.label,
    targetLabel: latest.targetLabel,
    bytes: latest.bytes,
    elapsedMs: Date.now() - latest.startedAt,
    concurrent: entries.size,
  };
}

export function useDispatchProgress(): DispatchProgressSnapshot {
  const [, force] = useState(0);
  useEffect(() => subscribeDispatchProgress(() => force((n) => n + 1)), []);
  return getDispatchProgress();
}

export function formatDispatchBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
