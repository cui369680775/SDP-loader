// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { defaultManagerBase, isWebMode, resetWebModeCacheForTests, resolveManagerBase } from "./webMode";

function setMarker(present: boolean) {
  document.head.querySelectorAll('meta[name="sdp-web-runtime"]').forEach((node) => node.remove());
  if (present) {
    const meta = document.createElement("meta");
    meta.name = "sdp-web-runtime";
    meta.content = "manager";
    document.head.appendChild(meta);
  }
  resetWebModeCacheForTests();
}

afterEach(() => setMarker(false));

describe("web 模式地址解析", () => {
  it("没有注入标记时保持桌面默认地址", () => {
    setMarker(false);
    expect(isWebMode()).toBe(false);
    expect(defaultManagerBase()).toBe("http://127.0.0.1:60443");
    expect(resolveManagerBase("")).toBe("http://127.0.0.1:60443");
  });

  it("Manager 托管页面时使用同源地址", () => {
    setMarker(true);
    expect(isWebMode()).toBe(true);
    expect(defaultManagerBase()).toBe(window.location.origin);
    expect(resolveManagerBase("")).toBe(window.location.origin);
  });

  it("Web 模式下始终使用页面源站，忽略模型里保存的地址", () => {
    setMarker(true);
    expect(resolveManagerBase("http://127.0.0.1:60443/")).toBe(window.location.origin);
    expect(resolveManagerBase("http://localhost:60443")).toBe(window.location.origin);
    expect(resolveManagerBase("http://10.0.0.9:60443")).toBe(window.location.origin);
  });

  it("桌面模式下不改写回环地址", () => {
    setMarker(false);
    expect(resolveManagerBase("http://127.0.0.1:60443")).toBe("http://127.0.0.1:60443");
  });

  it("桌面模式把旧版 18081 默认地址迁移到新端口", () => {
    setMarker(false);
    expect(resolveManagerBase("http://127.0.0.1:18081")).toBe("http://127.0.0.1:60443");
    expect(resolveManagerBase("http://localhost:18081/")).toBe("http://127.0.0.1:60443");
    expect(resolveManagerBase("http://10.0.0.9:18081")).toBe("http://10.0.0.9:18081");
  });
});
