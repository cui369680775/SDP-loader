import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Renders assistant markdown without pulling in a renderer dependency. */
export type Block =
  | { kind: "code"; lang: string; text: string }
  | { kind: "text"; text: string };

/** Offsets of inline code and fenced blocks, computed once per render. */
export function splitCodeBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.split("\n");
  let buffer: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const match = /^\s*```([\w+-]*)\s*$/.exec(line);
    if (match) {
      if (fence === null) {
        if (buffer.length > 0) blocks.push({ kind: "text", text: buffer.join("\n") });
        buffer = [];
        fence = match[1] || "text";
      } else {
        blocks.push({ kind: "code", lang: fence, text: buffer.join("\n") });
        buffer = [];
        fence = null;
      }
      continue;
    }
    buffer.push(line);
  }
  if (fence !== null) {
    // An unterminated fence is still code: the reply is streaming and the
    // closing marker may simply not have arrived yet.
    blocks.push({ kind: "code", lang: fence, text: buffer.join("\n") });
  } else if (buffer.length > 0) {
    blocks.push({ kind: "text", text: buffer.join("\n") });
  }
  return blocks;
}

/**
 * Splits a long reply into a summary and the remainder so the transcript stays
 * scannable. The cut is chosen at a paragraph boundary, never mid-sentence: a
 * "show more" that splits a number from its unit is worse than not collapsing.
 */
export function clipReply(text: string, limit: number): { head: string; tail: string; clipped: boolean } {
  if (limit <= 0 || text.length <= limit) return { head: text, tail: "", clipped: false };
  const window = text.slice(0, limit);
  const boundary = Math.max(
    window.lastIndexOf("\n\n"),
    window.lastIndexOf("\n"),
    window.lastIndexOf("。"),
    window.lastIndexOf("；")
  );
  const cut = boundary > limit * 0.5 ? boundary + 1 : limit;
  return { head: text.slice(0, cut), tail: text.slice(cut), clipped: true };
}

/** The compact title shown for a collapsed reply. */
export function replyTitle(text: string): string {
  const firstLine = text.split("\n").find((line) => line.trim() !== "") || "";
  const clean = firstLine.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim();
  return clean.length > 60 ? clean.slice(0, 60) + "…" : clean;
}

export type SkillInfo = {
  name: string;
  title: string;
  description: string;
  tools?: string[];
  source?: string;
};

export type SessionInfo = {
  id: string;
  title: string;
  updated: string;
  skill?: string;
  messages: number;
};

export type FactInfo = {
  date: string;
  env: string;
  metric: string;
  value: number;
  unit?: string;
  run_id?: string;
  note?: string;
};

/** Footprint of <work-dir>/agent-memory/attachments, reported by the sweeper. */
export type AttachmentStats = {
  dir: string;
  files: number;
  bytes: number;
  referenced: number;
  orphan_files: number;
  orphan_bytes: number;
  max_bytes: number;
  max_age_hours: number;
  grace_minutes: number;
  last_sweep_at?: string;
  last_sweep_deleted?: number;
  last_sweep_bytes?: number;
};

/** Tunables owned by the Manager; the GUI edits and displays them. */
export type AssistantSettings = {
  step_budget_confirm: number;
  step_budget_autonomous: number;
  attachment_max_age_days: number;
  attachment_max_megabytes: number;
  /** Hide the per-step narration in the bubble (switch on = hidden). */
  hide_thinking: boolean;
  /** Hide the tool-call trace card entirely. */
  hide_tool_calls: boolean;
  /** How much prose the model may produce. Server normalises unknown values. */
  reply_style?: string;
  /** Free-form addition to the system prompt; empty means "none". */
  reply_instruction?: string;
  updated_at?: string;
};

export type ReplyStyleOption = { value: string; label: string };

/**
 * The styles the server accepts. The list is duplicated here only for the
 * select's options; the server remains the authority and falls back to
 * "concise" for anything it does not know.
 */
export const REPLY_STYLE_OPTIONS: ReplyStyleOption[] = [
  { value: "concise", label: "结论优先（默认）" },
  { value: "detailed", label: "详细论证" },
  { value: "verbatim", label: "只给结论，不复述过程" }
];

/** Settings fields that the drawer can edit, as sent to the server. */
export type AssistantSettingsPatch = {
  step_budget_confirm?: number;
  step_budget_autonomous?: number;
  attachment_max_age_days?: number;
  attachment_max_megabytes?: number;
  hide_thinking?: boolean;
  hide_tool_calls?: boolean;
  reply_style?: string;
  reply_instruction?: string;
};

export type AssistantSettingLimits = {
  step_budget_min: number;
  step_budget_max: number;
  retain_days_min: number;
  retain_days_max: number;
  retain_megabytes_min: number;
  retain_megabytes_max: number;
};

// One superseded settings version, as listed by /settings/history. The shape
// carries only the four tunables plus the timestamp: this file is rendered on
// screen, so it must never gain fields that could hold a credential.
export type AssistantSettingsHistoryEntry = {
  replaced_at: string;
  settings: AssistantSettings;
};

export type Attachment = { id: string; kind: "image" | "text"; name: string; mime: string; dataUrl: string; text?: string };

export type AssistantActivity = {
  id: string;
  label: string;
  summary: string;
  status: "running" | "done" | "error";
  detail?: string;
};

export type ChatMessage = {
  role: "user" | "assistant";
  text: string;
  images?: string[];
  attachments?: { name: string; kind: string }[];
  /** Server-reported tool steps for this reply, rendered as a checklist. */
  steps?: string[];
  compacted?: boolean;
  /**
   * True while tokens are still arriving. The bubble renders a caret and skips
   * the "expanded" trimming so a growing answer does not jump around.
   */
  streaming?: boolean;
  /** Tool labels seen during this reply, in order, while it is still running. */
  liveTools?: string[];
  /** Visible execution trace, produced from tool_start/tool SSE events. */
  activities?: AssistantActivity[];
  /** Streamed model reasoning; empty when the provider exposes none. */
  reasoning?: string;
  /** Which step of the loop produced the current text ("2/18"). */
  liveStep?: string;
};

export type SkillDraft = {
  name: string;
  title: string;
  description: string;
  system_hint: string;
  tools: string[];
  output_contract: string;
};

export const SKILL_STORAGE_KEY = "ai-diagnostics-skill";
export const AUTONOMOUS_STORAGE_KEY = "ai-diagnostics-autonomous";
export const SIDEBAR_STORAGE_KEY = "ai-diagnostics-sidebar";

export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_TEXT_RUNES = 60000;

/** Reads a browser File into the wire shape. Never sends raw bytes as base64. */
export async function readAttachment(file: File): Promise<Attachment | { error: string }> {
  const name = file.name || "未命名";
  const type = (file.type || "").toLowerCase();
  if (type.startsWith("image/")) {
    if (file.size > MAX_IMAGE_BYTES) {
      return { error: `${name}：图片超过 ${Math.floor(MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限` };
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取失败"));
      reader.readAsDataURL(file);
    }).catch(() => "");
    if (!dataUrl) return { error: `${name}：读取失败` };
    return { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, kind: "image", name, mime: type, dataUrl };
  }
  const text = await file.text().catch(() => "");
  if (!text) return { error: `${name}：不是文本文件，或内容为空` };
  if (text.length > MAX_TEXT_RUNES) {
    return { error: `${name}：文本超过 ${MAX_TEXT_RUNES} 字符，请截取后发送` };
  }
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind: "text",
    name,
    mime: type || "text/plain",
    dataUrl: "",
    text
  };
}

export function toWireAttachments(items: Attachment[]) {
  return items.map((item) =>
    item.kind === "image"
      ? { kind: "image" as const, name: item.name, mime: item.mime, data_url: item.dataUrl }
      : { kind: "text" as const, name: item.name, mime: item.mime, text: item.text || "" }
  );
}

/** True when the composer has something worth sending. */
export function canSend(draft: string, attachments: Attachment[], busy: boolean): boolean {
  return !busy && (draft.trim() !== "" || attachments.length > 0);
}

export function useStickyScroll(ref: React.RefObject<HTMLDivElement | null>, deps: unknown[]) {
  const pinned = useRef(true);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const onScroll = () => {
      pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    };
    node.addEventListener("scroll", onScroll);
    return () => node.removeEventListener("scroll", onScroll);
  }, [ref]);
  useEffect(() => {
    const node = ref.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Groups consecutive messages for the compact "n 条" summary. */
export function transcriptStats(messages: ChatMessage[]) {
  const users = messages.filter((item) => item.role === "user").length;
  const chars = messages.reduce((sum, item) => sum + item.text.length, 0);
  return { users, chars };
}

export function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return date.toLocaleString();
}

export { useCallback, useEffect, useMemo, useRef, useState };
