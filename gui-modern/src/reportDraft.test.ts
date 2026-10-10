import { describe, expect, it } from "vitest";
import { clearReportDraft, loadReportDraft, reportDraftSignature, saveReportDraft } from "./reportDraft";
import type { SectionState } from "./reportBlocks";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    }
  } as Storage;
}

const doneState: SectionState = { status: "done", recordIds: ["r1"], mode: "replace" };

describe("报告草稿", () => {
  it("同一份模板签名稳定，内容变了签名就变", () => {
    const a = reportDraftSignature("报告模板.docx", new Uint8Array([1, 2, 3]));
    const b = reportDraftSignature("报告模板.docx", new Uint8Array([1, 2, 3]));
    const c = reportDraftSignature("报告模板.docx", new Uint8Array([1, 2, 4]));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("保存后可按签名恢复章节状态", () => {
    const store = memoryStorage();
    const signature = reportDraftSignature("t.docx", new Uint8Array([9]));
    saveReportDraft({ signature, fileName: "t.docx", recordIds: ["r1"], states: { "3.1": doneState } }, store);
    const restored = loadReportDraft(signature, store);
    expect(restored?.states["3.1"].status).toBe("done");
    expect(restored?.recordIds).toEqual(["r1"]);
    expect(loadReportDraft("other", store)).toBeNull();
  });

  it("清除后不再残留草稿", () => {
    const store = memoryStorage();
    const signature = reportDraftSignature("t.docx", new Uint8Array([7]));
    saveReportDraft({ signature, fileName: "t.docx", recordIds: [], states: {} }, store);
    clearReportDraft(signature, store);
    expect(loadReportDraft(signature, store)).toBeNull();
  });

  it("写入失败（配额满）不抛异常", () => {
    const store = memoryStorage();
    store.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    const signature = reportDraftSignature("t.docx", new Uint8Array([1]));
    expect(saveReportDraft({ signature, fileName: "t.docx", recordIds: [], states: {} }, store)).toBe(false);
  });
});
