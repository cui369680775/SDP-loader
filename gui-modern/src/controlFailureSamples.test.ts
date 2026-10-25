import { describe, expect, it } from "vitest";
import { mergeControlFailureSamples } from "./controlFailureSamples";

const sample = (step: string, errorType: string, errorMsg: string, request = "") => ({
  at: "2026-10-11T07:44:53+08:00",
  user: "test1",
  step,
  status_code: 200,
  error_type: errorType,
  error_msg: errorMsg,
  request,
  response: "{}"
});

describe("mergeControlFailureSamples", () => {
  it("同一步骤的重复样本合并并累计命中数", () => {
    const rows = mergeControlFailureSamples([
      sample("accessPolicy", "timeout", "deadline exceeded"),
      sample("accessPolicy", "timeout", "deadline exceeded"),
      sample("accessPolicy", "timeout", "deadline exceeded")
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].sampleCount).toBe(3);
    expect(rows[0].step).toBe("accessPolicy");
  });

  it("不同步骤即使错误信息完全相同也不合并", () => {
    // 两个接口都可能返回 "unexpected eof"，合并后报文只留一条，
    // 行上却标两个接口名，读起来自相矛盾。
    const rows = mergeControlFailureSamples([
      sample("authInfo", "other", "unexpected eof", '{"url":"https://h/controller/strategy/authInfo"}'),
      sample("login", "other", "unexpected eof", '{"url":"https://h/controller/strategy/login"}')
    ]);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.step))).toEqual(new Set(["authInfo", "login"]));
    // 每行的报文必须属于自己那一行
    rows.forEach((row) => {
      expect(row.request).toContain(`/${row.step}`);
    });
  });

  it("按命中数降序，同数时按错误类型排序", () => {
    const rows = mergeControlFailureSamples([
      sample("mfa", "timeout", "a"),
      sample("mfa", "timeout", "a"),
      sample("login", "biz_1112b0201", "b")
    ]);
    expect(rows.map((row) => row.step)).toEqual(["mfa", "login"]);
  });

  it("非数组输入返回空列表", () => {
    expect(mergeControlFailureSamples(undefined)).toEqual([]);
    expect(mergeControlFailureSamples({})).toEqual([]);
  });
});
