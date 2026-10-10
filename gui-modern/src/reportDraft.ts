import type { SectionState } from "./reportBlocks";

// 模板化报告逐节生成耗时很长，程序被关掉/崩溃时 React 状态会全部丢失。
// 每完成一节就把章节状态落到 localStorage，重新上传同一份模板时自动恢复。

const KEY = "quic-loader-report-draft-v1";
const MAX_DRAFTS = 3;

export type ReportDraft = {
  signature: string;
  fileName: string;
  recordIds: string[];
  /** 生成时使用的模型名：换模型后恢复旧草稿会得到半新半旧的内容。 */
  model?: string;
  /** 落盘时间，由 saveReportDraft 填写。 */
  savedAt?: number;
  states: Record<string, SectionState>;
};

type DraftStore = Record<string, ReportDraft>;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 模板身份：文件名 + 字节数 + 内容散列，换一份模板不会误恢复旧草稿。 */
export function reportDraftSignature(fileName: string, bytes: Uint8Array): string {
  let hash = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    hash = (Math.imul(hash, 31) + bytes[index]) >>> 0;
  }
  return `${fileName}|${bytes.length}|${hash.toString(16)}`;
}

function readAll(store: Storage): DraftStore {
  try {
    const raw = store.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as DraftStore) : {};
  } catch {
    return {};
  }
}

export function loadReportDraft(signature: string, store: Storage | null = storage()): ReportDraft | null {
  if (!store) return null;
  const draft = readAll(store)[signature];
  return draft && typeof draft === "object" && draft.states ? draft : null;
}

/** 落盘一份草稿；localStorage 满时先退回到只保留当前草稿，仍失败则返回 false。 */
export function saveReportDraft(draft: ReportDraft, store: Storage | null = storage()): boolean {
  if (!store) return false;
  const all = readAll(store);
  all[draft.signature] = { ...draft, savedAt: Date.now() };
  const kept: DraftStore = {};
  for (const item of Object.values(all).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0)).slice(0, MAX_DRAFTS)) {
    kept[item.signature] = item;
  }
  const current = kept[draft.signature];
  try {
    store.setItem(KEY, JSON.stringify(kept));
    return true;
  } catch {
    try {
      store.setItem(KEY, JSON.stringify({ [draft.signature]: current }));
      return true;
    } catch {
      return false;
    }
  }
}

export function clearReportDraft(signature: string, store: Storage | null = storage()): void {
  if (!store) return;
  const all = readAll(store);
  if (!all[signature]) return;
  delete all[signature];
  try {
    store.setItem(KEY, JSON.stringify(all));
  } catch {
    /* 草稿清理失败不影响主流程 */
  }
}
