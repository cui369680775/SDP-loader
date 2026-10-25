import type { ControlFailureSample } from "./ControlResultView";

/**
 * summary.failure_samples 去重合并。
 *
 * 合并键必须包含步骤：不同接口完全可能返回相同的 HTTP 状态码与错误信息
 * （典型是连接被重置后的 "unexpected eof"）。只按「状态码 + 错误类型 +
 * 错误信息」合并时，两个步骤会被并成一行，但报文只保留了其中一条，
 * 于是行上标着「authInfo、login」，展开看到的却是另一个接口的 url。
 *
 * 同一步骤内的重复样本仍然合并，「样本命中」即合并条数。
 */
export function mergeControlFailureSamples(raw: unknown): ControlFailureSample[] {
  const samples = Array.isArray(raw) ? raw : [];
  const grouped = new Map<string, ControlFailureSample>();
  samples.forEach((item: any, index: number) => {
    const statusCode = Number(item?.status_code || 0);
    const errorType = String(item?.error_type || "-");
    const errorMsg = String(item?.error_msg || "-");
    const step = String(item?.step || "-");
    const key = `${step}\u0000${statusCode}\u0000${errorType}\u0000${errorMsg}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.sampleCount += 1;
      return;
    }
    grouped.set(key, {
      key: `control-failure-${index}`,
      at: item?.at || "",
      user: item?.user || "",
      step,
      statusCode,
      errorType,
      errorMsg,
      request: item?.request || "",
      response: item?.response || "",
      sampleCount: 1
    });
  });
  return [...grouped.values()].sort(
    (a, b) => b.sampleCount - a.sampleCount || a.errorType.localeCompare(b.errorType)
  );
}
