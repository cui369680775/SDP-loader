import { describe, expect, it } from "vitest";
import { canSend, clipReply, readAttachment, replyTitle, splitCodeBlocks, toWireAttachments } from "./assistantChat";

describe("splitCodeBlocks", () => {
  it("separates fenced blocks from prose", () => {
    const blocks = splitCodeBlocks("结论如下：\n```json\n{\"a\":1}\n```\n以上。");
    expect(blocks.filter((b) => b.kind === "code")).toHaveLength(1);
    expect(blocks.filter((b) => b.kind === "text")).toHaveLength(2);
  });

  it("treats an unterminated fence as code", () => {
    const blocks = splitCodeBlocks("看这里\n```bash\nls -l");
    const code = blocks.find((b) => b.kind === "code");
    expect(code).toBeTruthy();
    expect(code && code.kind === "code" ? code.text : "").toBe("ls -l");
  });

  it("returns one text block when there is no fence", () => {
    const blocks = splitCodeBlocks("纯文本回复");
    expect(blocks).toEqual([{ kind: "text", text: "纯文本回复" }]);
  });
});

describe("clipReply", () => {
  it("keeps short text intact", () => {
    expect(clipReply("短回复", 100)).toEqual({ head: "短回复", tail: "", clipped: false });
  });

  it("cuts at a paragraph boundary, not mid-sentence", () => {
    const text = `${"A".repeat(60)}\n\n${"B".repeat(60)}`;
    const result = clipReply(text, 80);
    expect(result.clipped).toBe(true);
    expect(result.head.endsWith("\n\n")).toBe(true);
    expect(result.head + result.tail).toBe(text);
  });

  it("never loses characters", () => {
    const text = "x".repeat(500);
    const result = clipReply(text, 120);
    expect(result.head.length + result.tail.length).toBe(text.length);
  });
});

describe("replyTitle", () => {
  it("strips markdown markers from the first line", () => {
    expect(replyTitle("## 结论\n细节")).toBe("结论");
    expect(replyTitle("**重点**：103 正常")).toBe("重点：103 正常");
  });
});

describe("canSend", () => {
  it("allows attachment-only messages", () => {
    expect(canSend("", [{ id: "1", kind: "text", name: "a.log", mime: "text/plain", dataUrl: "", text: "x" }], false)).toBe(true);
  });

  it("blocks while busy", () => {
    expect(canSend("问题", [], true)).toBe(false);
  });

  it("blocks an empty composer", () => {
    expect(canSend("   ", [], false)).toBe(false);
  });
});

describe("toWireAttachments", () => {
  it("drops the local id and keeps the payload", () => {
    const wire = toWireAttachments([
      { id: "a", kind: "text", name: "u.csv", mime: "text/csv", dataUrl: "", text: "id,name" }
    ]);
    expect(wire).toEqual([{ kind: "text", name: "u.csv", mime: "text/csv", text: "id,name" }]);
  });
});

describe("readAttachment", () => {
  it("rejects an oversized image before reading it", async () => {
    const file = new File(["x"], "big.png", { type: "image/png" });
    Object.defineProperty(file, "size", { value: 10 * 1024 * 1024 });
    const result = await readAttachment(file);
    expect("error" in result).toBe(true);
  });
});
