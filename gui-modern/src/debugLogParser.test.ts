import { describe, expect, it } from "vitest";

import { parseDebugLogs } from "./debugLogParser";

const logs = [
  "[debug] start user=test1 steps=2",
  '[debug] request step=authInfo (authInfo) method=POST path=/controller/authn/authInfo body={"userId":"test1"}',
  "[debug] step=authInfo (authInfo) fail status=200 err=business code 1112B0201: msg=会话已失效",
  '[debug] request step=login_10 method=POST path=/controller/authn/login body={"preTicket":"abc"}',
  "[debug] step=login_10 ok status=200 code=0 msg=OK",
  '[debug] response step=login_10 body={"code":"0","data":{"token":"t1"}}',
  "[debug] extract token=t1"
].join("\n");

describe("parseDebugLogs", () => {
  it("keeps aliases that contain spaces", () => {
    const detail = parseDebugLogs(logs).get("authInfo (authInfo)");
    expect(detail?.request).toBe('{"userId":"test1"}');
    expect(detail?.state).toBe("fail");
    expect(detail?.error).toContain("1112B0201");
  });

  it("parses ok, response and extract lines", () => {
    const detail = parseDebugLogs(logs).get("login_10");
    expect(detail?.state).toBe("ok");
    expect(detail?.summary).toBe("HTTP 200 | code=0 | msg=OK");
    expect(detail?.response).toBe('{"code":"0","data":{"token":"t1"}}');
    expect(detail?.extracts).toEqual(["token=t1"]);
  });
});
