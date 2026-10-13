import { describe, expect, it } from "vitest";
import { formatUnknownError } from "./download";

describe("formatUnknownError", () => {
  it("keeps Tauri string rejections visible instead of hiding them behind an undefined message", () => {
    expect(formatUnknownError("保存窗口返回路径解码失败: invalid utf-8 sequence")).toBe(
      "保存窗口返回路径解码失败: invalid utf-8 sequence"
    );
  });

  it("formats Error and message-bearing values consistently", () => {
    expect(formatUnknownError(new Error("保存失败"))).toBe("保存失败");
    expect(formatUnknownError({ message: "命令失败" })).toBe("命令失败");
    expect(formatUnknownError(undefined)).toBe("未知错误");
  });
});
