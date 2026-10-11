import { describe, expect, it } from "vitest";
import { shouldOverrideContextAccount } from "./appShellDataHelpers";

describe("shouldOverrideContextAccount", () => {
  it("路径模式不做覆盖（GUI 无内容不代表账号缺失）", () => {
    expect(shouldOverrideContextAccount({ effectiveUsername: "test1", content: "", path: "/opt/quic-remote/remote-jobs/csv-cache/users_500.csv" })).toBe(false);
  });
  it("上传模式且内容不含该账号时覆盖", () => {
    expect(shouldOverrideContextAccount({ effectiveUsername: "test9", content: "username,password\nu1,p\n", path: "" })).toBe(true);
  });
  it("上传模式且内容含该账号时不覆盖", () => {
    expect(shouldOverrideContextAccount({ effectiveUsername: "u1", content: "username,password\nu1,p\n", path: "" })).toBe(false);
  });
  it("无用户名时不覆盖", () => {
    expect(shouldOverrideContextAccount({ effectiveUsername: "", content: "", path: "" })).toBe(false);
  });
});
