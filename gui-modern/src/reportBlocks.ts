// Shared contract for the template-driven report: section specs (parsed from
// the .docx skeleton), section results (from /api/analysis/report/section) and
// the pure helpers the panel needs (data-source mapping, caption numbering).

import type { DiagramEdge, DiagramNode } from "./reportDiagram";

export type ReportBlockType = "paragraph" | "table" | "figure" | "diagram";

export type ReportBlock = {
  type: ReportBlockType;
  text?: string;
  caption?: string;
  evidence_refs?: string[];
  block_id?: string;
  record_id?: string;
  headers?: string[];
  rows?: string[][];
  layers?: string[];
  nodes?: DiagramNode[];
  edges?: DiagramEdge[];
};

// A section as extracted from the template. `fixed` marks content the template
// owns outright (cover / TOC / glossary): it is never sent to the model.
export type ReportSectionSpec = {
  id: string;
  title: string;
  level: number;
  guidance?: string;
  fixed?: boolean;
};

export type BlockSpec = {
  id: string;
  kind: "table" | "figure" | "diagram";
  title: string;
  record_id?: string;
};

export type PriorSection = { id: string; title: string; digest: string };

export type ReportSectionResult = {
  section_id: string;
  blocks: ReportBlock[];
  data_quality: "complete" | "partial" | "missing";
  digest: string;
  block_catalog?: BlockSpec[];
  evidence_keys?: string[];
  omitted_sections?: string[];
  knowledge_docs?: string[];
  truncated?: boolean;
  warnings?: string[];
  record_ids?: string[];
  attempts?: number;
  analyzed_at?: string;
  /** 服务端实际消耗的 token，用于把"慢/贵"归因到具体章节。 */
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

export type SectionStatus = "pending" | "running" | "done" | "error";

export type SectionState = {
  status: SectionStatus;
  recordIds: string[];
  mode: "replace" | "keep" | "append";
  result?: ReportSectionResult;
  error?: string;
  /** 用户手工编辑后的块：存在时预览与导出都以它为准，result.blocks 保留 AI 原文。 */
  editedBlocks?: ReportBlock[];
};

// ---------------------------------------------------------- data mapping

const DOMAIN_HINTS: Array<{ domain: string; keywords: string[] }> = [
  { domain: "control", keywords: ["控制", "登录", "鉴权", "并发", "策略", "accesspolicy", "接口"] },
  { domain: "tunnel", keywords: ["隧道", "链路", "吞吐", "网络", "带宽", "iperf"] },
  { domain: "wireguard", keywords: ["客户端", "wireguard", "在线", "ready", "握手", "用户数"] },
  { domain: "business", keywords: ["业务", "请求", "rps", "长连接", "新建连接", "cps", "短连接"] },
  { domain: "composite", keywords: ["真实业务", "场景", "综合", "整链路"] }
];

/**
 * suggestRecordIdsForSection picks the records whose specialty matches the
 * section heading. Each specialty is scored by how many of its keywords hit
 * the heading (so 「业务长连接最大并发维持」 scores 业务+长连接 and beats the
 * bare 并发 match on 控制层); a tie or no match falls back to every selected
 * record, which is always safe because the operator can override per section.
 */
export function suggestRecordIdsForSection(section: ReportSectionSpec, records: Array<{ id: string; domain?: string }>): string[] {
  const title = `${section.title} ${section.id}`.toLowerCase();
  let best: { domain: string; score: number } | null = null;
  for (const hint of DOMAIN_HINTS) {
    const score = hint.keywords.reduce((total, keyword) => total + (title.includes(keyword.toLowerCase()) ? 1 : 0), 0);
    if (score > 0 && (!best || score > best.score)) best = { domain: hint.domain, score };
  }
  if (best) {
    const matched = records.filter((record) => (record.domain || "control") === best.domain);
    if (matched.length) return matched.map((record) => record.id);
  }
  return records.map((record) => record.id);
}

export function domainLabel(domain?: string): string {
  return ({ control: "控制层", business: "业务访问", wireguard: "客户端", tunnel: "网络链路", composite: "真实业务" } as Record<string, string>)[domain || ""] || domain || "未标记";
}

// ------------------------------------------------------ caption numbering

export type CaptionedSection = { section: ReportSectionSpec; blocks: ReportBlock[] };

/**
 * captionWithNumbers walks generated sections in document order and hands out
 * "图 5-1" / "表 5-1" style labels grouped by chapter, matching how the
 * template numbers its own headings ("5.1 xxx" → chapter 5). A caption the
 * model already numbered itself is left alone.
 *
 * The same list feeds the panel preview and the Word export, so what the
 * operator reviews is byte-for-byte what ships.
 */
export function captionWithNumbers(sections: ReportSectionSpec[], blocksBySection: Record<string, ReportBlock[]>): CaptionedSection[] {
  const counters = new Map<string, { figure: number; table: number }>();
  return sections
    .filter((section) => !section.fixed)
    .map((section) => {
      const chapter = chapterOf(section.id);
      const counter = counters.get(chapter) || { figure: 0, table: 0 };
      const blocks = (blocksBySection[section.id] || []).map((block) => {
        if (block.type !== "table" && block.type !== "figure" && block.type !== "diagram") return block;
        const caption = (block.caption || "").trim();
        const isTable = block.type === "table";
        // 模型自己编过号的不改写，但要把本章计数器推到它的序号：否则紧随其后
        // 的自动编号块会拿到同一个号，出现两个"图 5-1"。只认同一章的编号。
        if (/^(表|图)\s*\d/.test(caption)) {
          const matched = /^(表|图)\s*(\d+)[-–—](\d+)/.exec(caption);
          if (matched && matched[2] === chapter) {
            const seq = Number(matched[3]);
            if (Number.isFinite(seq)) {
              if (isTable) counter.table = Math.max(counter.table, seq);
              else counter.figure = Math.max(counter.figure, seq);
            }
          }
          return { ...block, caption };
        }
        if (isTable) counter.table += 1;
        else counter.figure += 1;
        const prefix = isTable ? `表 ${chapter}-${counter.table}` : `图 ${chapter}-${counter.figure}`;
        return { ...block, caption: caption ? `${prefix} ${caption}` : prefix };
      });
      counters.set(chapter, counter);
      return { section, blocks };
    });
}

// --------------------------------------------------------- block helpers

export function blocksOf(state?: SectionState): ReportBlock[] {
  return dedupeBlocks(state?.editedBlocks ?? state?.result?.blocks ?? []);
}

/**
 * dedupeBlocks 折叠一节内完全重复的块：表格/图按 block_id+record_id 去重，
 * 段落与框图按归一化文本（忽略空白差异）去重，首次出现的保留。后端也会做
 * 同样的折叠，这里再兜一层，保证预览与导出都不会复读。
 */
export function dedupeBlocks(blocks: ReportBlock[]): ReportBlock[] {
  const seen = new Set<string>();
  const out: ReportBlock[] = [];
  for (const block of blocks) {
    const key = dedupeKey(block);
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(block);
  }
  return out;
}

function dedupeKey(block: ReportBlock): string {
  if (block.type === "table" || block.type === "figure") {
    const id = (block.block_id || "").trim();
    return id ? `${block.type}:${id}:${(block.record_id || "").trim()}` : "";
  }
  if (block.type === "diagram") {
    return `diagram:${normalizeBlockText(block.text)}:${normalizeBlockText(block.caption)}`;
  }
  return `paragraph:${normalizeBlockText(block.text)}`;
}

function normalizeBlockText(text?: string): string {
  return (text || "").replace(/\s+/g, "").trim();
}

export function warningsOf(state?: SectionState): string[] {
  return state?.result?.warnings || [];
}

export function isGeneratable(section: ReportSectionSpec): boolean {
  return !section.fixed;
}

export function chapterOf(sectionId: string): string {
  return (sectionId.split(".")[0] || sectionId).trim();
}
