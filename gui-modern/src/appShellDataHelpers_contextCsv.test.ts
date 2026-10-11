import { describe, expect, it } from "vitest";
import { resolveWireGuardContextCsvInput } from "./appShellDataHelpers";

describe("resolveWireGuardContextCsvInput", () => {
  it("路径模式按路径下发，不内联合成 CSV，也不借用设备 CSV 名", () => {
    const r = resolveWireGuardContextCsvInput({
      content: "",
      path: "/opt/quic-remote/remote-jobs/csv-cache/users_500.csv",
      displayName: "users_500.csv",
      target: 5,
      fallbackUser: "test1",
      fallbackPass: "Trusfort@20151010",
    });
    expect(r.source).toBe("path");
    expect(r.content).toBe("");
    expect(r.path).toBe("/opt/quic-remote/remote-jobs/csv-cache/users_500.csv");
    expect(r.displayName).toBe("users_500.csv");
  });
  it("既无内容又无路径时才用默认账号兜底，且使用独立名字", () => {
    const r = resolveWireGuardContextCsvInput({
      content: "",
      path: "",
      displayName: "users_500.csv",
      target: 3,
      fallbackUser: "u1",
      fallbackPass: "p1",
    });
    expect(r.source).toBe("fallback");
    expect(r.displayName).toBe("auto_user.csv");
    expect(r.content.split(/\r?\n/).filter(Boolean)).toHaveLength(4);
    expect(r.content).toContain("u1,p1,dev_1");
  });
  it("上传模式行数不足时补齐 devId 到 target", () => {
    const r = resolveWireGuardContextCsvInput({
      content: "username,password\nu1,p\n",
      path: "",
      displayName: "accounts.csv",
      target: 4,
      fallbackUser: "u",
      fallbackPass: "p",
    });
    expect(r.source).toBe("uploaded");
    expect(r.rows).toBe(4);
    expect(r.content).toContain("u1,p,dev_4");
  });
  it("override 优先且使用 acceptance 名字", () => {
    const r = resolveWireGuardContextCsvInput({
      overrideCsv: "username,password\na,b\n",
      content: "",
      path: "/x.csv",
      displayName: "users_500.csv",
      target: 2,
      fallbackUser: "u",
      fallbackPass: "p",
    });
    expect(r.source).toBe("uploaded");
    expect(r.displayName).toBe("acceptance_account.csv");
    expect(r.path).toBe("");
  });
});
