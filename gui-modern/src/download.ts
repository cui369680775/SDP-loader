import { message } from "antd";

export function formatUnknownError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object" && "message" in error) {
    const value = (error as { message?: unknown }).message;
    if (typeof value === "string" && value.trim()) return value;
  }
  try {
    const fallback = String(error);
    return fallback && fallback !== "undefined" ? fallback : "未知错误";
  } catch {
    return "未知错误";
  }
}

function isTauriRuntime(): boolean {
  const w = window as any;
  return Boolean(
    w.__TAURI_INTERNALS__
    || w.__TAURI__
    || window.location.protocol === "tauri:"
    || window.location.hostname.endsWith("tauri.localhost")
  );
}

export async function downloadText(filename: string, content: string, mime: string): Promise<void> {
  if (isTauriRuntime()) {
    try {
      const mod = await import("@tauri-apps/api/core");
      const path = await mod.invoke<string | null>("save_download_file", { filename, content });
      if (path) message.success(`已保存：${path}`);
      return;
    } catch (error) {
      message.error(`导出失败: ${formatUnknownError(error)}`);
      return;
    }
  }
  triggerBrowserDownload(filename, new Blob([content], { type: mime }));
  message.success(`已触发浏览器下载：${filename}`);
}

/**
 * downloadBlob saves binary output (.docx) through the same save dialog as the
 * text exporters: `save_download_file` writes a String as UTF-8, which would
 * corrupt a zip, so binary goes over base64 to its own command.
 */
export async function downloadBlob(filename: string, blob: Blob): Promise<void> {
  if (isTauriRuntime()) {
    try {
      const mod = await import("@tauri-apps/api/core");
      const base64 = await blobToBase64(blob);
      const path = await mod.invoke<string | null>("save_download_file_base64", { filename, contentBase64: base64 });
      if (path) message.success(`已保存：${path}`);
      return;
    } catch (error) {
      message.error(`导出失败: ${formatUnknownError(error)}`);
      return;
    }
  }
  triggerBrowserDownload(filename, blob);
  message.success(`已触发浏览器下载：${filename}`);
}

function triggerBrowserDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  // 分块转换：一次性 String.fromCharCode.apply 在大文件上会撑爆调用栈。
  const CHUNK = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(offset, offset + CHUNK)) as unknown as number[]);
  }
  return btoa(binary);
}
