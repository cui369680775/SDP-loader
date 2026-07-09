import { message } from "antd";

export async function downloadText(filename: string, content: string, mime: string): Promise<void> {
  const w = window as any;
  if (w.__TAURI_INTERNALS__ || w.__TAURI__) {
    try {
      const mod = await import("@tauri-apps/api/core");
      const path = await mod.invoke<string>("write_download_file", { filename, content });
      message.success(`已导出：${path}`);
      return;
    } catch {
      // Fall back to browser download.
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
