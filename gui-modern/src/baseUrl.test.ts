import { describe, expect, it } from "vitest";
import { baseUrlLooksWrong, normalizeBaseUrl } from "./AIAssessmentView";

// 这组用例直接来自现场填错的方式：把 console 里的完整 endpoint 整段粘进来，
// 或者连 query 一起复制。服务端现在也会归一，但输入框自己先纠正一次，
// 用户才不用"保存—测试—看 404"来回试。
describe("Base URL 输入归一", () => {
  it("去掉尾部斜杠和空白", () => {
    expect(normalizeBaseUrl("  https://api.deepseek.com/v1/  ")).toBe("https://api.deepseek.com/v1");
  });

  it("剥掉误粘贴的 endpoint 后缀", () => {
    expect(normalizeBaseUrl("https://api.deepseek.com/v1/chat/completions")).toBe("https://api.deepseek.com/v1");
    expect(normalizeBaseUrl("https://api.deepseek.com/v1/models")).toBe("https://api.deepseek.com/v1");
  });

  it("去掉 query 与 fragment", () => {
    expect(normalizeBaseUrl("https://gw.example.com/v1?tenant=a")).toBe("https://gw.example.com/v1");
    expect(normalizeBaseUrl("https://gw.example.com/v1#top")).toBe("https://gw.example.com/v1");
  });

  it("空值保持为空", () => {
    expect(normalizeBaseUrl("")).toBe("");
    expect(normalizeBaseUrl("   ")).toBe("");
  });

  it("正常地址不报警告", () => {
    expect(baseUrlLooksWrong("https://api.deepseek.com/v1")).toBe(false);
    expect(baseUrlLooksWrong("")).toBe(false);
  });

  it("带后缀或 query 时给出警告", () => {
    expect(baseUrlLooksWrong("https://api.deepseek.com/v1/chat/completions")).toBe(true);
    expect(baseUrlLooksWrong("https://gw.example.com/v1?tenant=a")).toBe(true);
  });
});
