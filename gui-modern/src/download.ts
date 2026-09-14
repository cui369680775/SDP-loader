import { message } from "antd";

export async function downloadText(filename: string, content: string, mime: string): Promise<void> {
  const w = window as any;
  const isTauriRuntime = Boolean(
    w.__TAURI_INTERNALS__
      || w.__TAURI__
      || window.location.protocol === "tauri:"
      || window.location.hostname.endsWith("tauri.localhost")
  );
  if (isTauriRuntime) {
    try {
      const mod = await import("@tauri-apps/api/core");
      const path = await mod.invoke<string | null>("save_download_file", { filename, content });
      if (path) message.success(`已保存：${path}`);
      return;
    } catch (error) {
      message.error(`导出失败: ${(error as Error).message || "无法打开保存窗口"}`);
      return;
    }
  }
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  message.success(`已触发浏览器下载：${filename}`);
}
