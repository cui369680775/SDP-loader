import { useMemo } from "react";
import type { BuildInfoLike } from "./buildFreshness";

// 只做提示，不拦截操作：压测可能正在跑，横幅弹窗会打断现场。
// 判据来自 build-info.json 的 generated_at，源码修改时间由 `__SDP_GUI_SOURCE_MODIFIED_AT__`
// 在 dev/build 时注入；两者都缺失时不判定，避免误报。
declare const __SDP_GUI_SOURCE_MODIFIED_AT__: string | undefined;

export function BuildFreshnessBanner({ buildInfo }: { buildInfo: BuildInfoLike | null }) {
  const stale = useMemo(() => {
    const generatedAt = String(buildInfo?.generated_at || "").trim();
    const sourceModifiedAt =
      typeof __SDP_GUI_SOURCE_MODIFIED_AT__ === "string" ? __SDP_GUI_SOURCE_MODIFIED_AT__.trim() : "";
    if (!generatedAt || !sourceModifiedAt) return null;
    const builtTime = Date.parse(generatedAt);
    const sourceTime = Date.parse(sourceModifiedAt);
    if (!Number.isFinite(builtTime) || !Number.isFinite(sourceTime)) return null;
    // 小于 60 秒视为构建抖动，不提示。
    if (sourceTime - builtTime <= 60_000) return null;
    return { generatedAt, sourceModifiedAt };
  }, [buildInfo]);

  if (!stale) return null;

  return (
    <div className="build-freshness-banner" role="status">
      <strong>页面可能是旧构建</strong>
      <span>
        产物构建于 {stale.generatedAt}，源码更新于 {stale.sourceModifiedAt}。
        若刚才修改过前端逻辑却看不到效果，请执行 <code>npm run build</code> 后重新加载，或确认 dev server 已热更新。
      </span>
    </div>
  );
}
