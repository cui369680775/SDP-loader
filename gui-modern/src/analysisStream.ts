export type AnalysisStreamProgress = { stage: string; chars: number };

export async function readAnalysisStream<T>(
  response: Response,
  onProgress?: (progress: AnalysisStreamProgress) => void
): Promise<T> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (response.headers.get("content-type")?.includes("application/json")) {
    const text = await response.text();
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(text.slice(0, 300) || "服务器未返回有效 JSON");
    }
    if (parsed?.error) throw new Error(String(parsed.error));
    return parsed as T;
  }
  if (!response.body) throw new Error("当前浏览器不支持流式响应");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: T | undefined;
  let streamError = "";
  const consume = (frame: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return;
    const parsed = JSON.parse(data.join("\n"));
    if (event === "progress") onProgress?.({ stage: String(parsed.stage || ""), chars: Number(parsed.chars || 0) });
    else if (event === "result") result = parsed as T;
    else if (event === "error") streamError = String(parsed.error || "流式请求失败");
  };
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() || "";
    frames.forEach(consume);
    if (done) break;
  }
  if (buffer.trim()) consume(buffer);
  if (streamError) throw new Error(streamError);
  if (result === undefined) throw new Error("流式连接已结束，但未收到经过校验的结果");
  return result;
}
