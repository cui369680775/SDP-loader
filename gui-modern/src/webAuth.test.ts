// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { changeWebSecret, fetchWebSession, loginWeb } from "./webAuth";
import { resetWebModeCacheForTests } from "./webMode";

function setWebMarker(present: boolean) {
  document.head.querySelectorAll('meta[name="sdp-web-runtime"]').forEach((node) => node.remove());
  if (present) {
    const meta = document.createElement("meta");
    meta.name = "sdp-web-runtime";
    meta.content = "manager";
    document.head.appendChild(meta);
  }
  resetWebModeCacheForTests();
}

afterEach(() => {
  vi.unstubAllGlobals();
  setWebMarker(false);
});

describe("web 登录接口", () => {
  it("桌面模式不请求会话接口", async () => {
    setWebMarker(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchWebSession()).resolves.toEqual({ required: false, authenticated: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("解析未登录会话", async () => {
    setWebMarker(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ required: true, authenticated: false }) }))
    );
    await expect(fetchWebSession()).resolves.toEqual({ required: true, authenticated: false });
  });

  it("登录失败时返回服务端文案", async () => {
    setWebMarker(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ error: "密码错误" }) }))
    );
    await expect(loginWeb("admin", "bad")).resolves.toEqual({ ok: false, error: "密码错误" });
  });

  it("修改密码走 change-secret 接口", async () => {
    setWebMarker(true);
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(changeWebSecret("old-secret", "new-secret")).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/web/change-secret"),
      expect.objectContaining({ method: "POST" })
    );
  });
});
