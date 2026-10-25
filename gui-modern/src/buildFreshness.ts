// 构建产物过期检测。
//
// 背景：gui-modern 曾长期跑一份 10/19 的 dist，而 src 里的端口迁移早已修好。
// 结果是"代码正确、单测通过，但页面依旧执行旧逻辑"，排查成本极高。
// 这里只做一件事：把当前运行的产物构建时间与源码最近修改时间比对，
// 落后就明确告诉用户"你看到的是旧代码"，而不是让问题以别的形式暴露。

declare const __SDP_GUI_BUILT_AT__: string | undefined;

export type BuildFreshness = {
  /** 当前运行产物的构建时间（ISO）；开发模式下为页面加载时间。 */
  builtAt: string;
  /** true 表示源码比产物新，页面展示的可能不是最新逻辑。 */
  stale: boolean;
  /** 面向用户的说明；stale 为 false 时为空。 */
  message: string;
};

/** build-info.json 的结构，字段与 scripts/build_desktop.ps1 生成的一致。 */
export type BuildInfoLike = {
  generated_at?: string;
  source_hash?: string;
  build_id?: string;
  git_commit?: string;
};

/**
 * 从 build-info.json 推出"这份产物何时构建"。
 * 开发模式（vite dev）不产出该文件，返回 null，由调用方跳过判定。
 */
export function builtAtFromBuildInfo(info: BuildInfoLike | null): string | null {
  const generatedAt = String(info?.generated_at || "").trim();
  if (!generatedAt) return null;
  return Number.isFinite(Date.parse(generatedAt)) ? generatedAt : null;
}

function resolveBuiltAt(now: Date): string {
  // vite define 会在 build 时替换成字面量；dev 下同样存在，值为启动时间。
  if (typeof __SDP_GUI_BUILT_AT__ === "string" && __SDP_GUI_BUILT_AT__) {
    return __SDP_GUI_BUILT_AT__;
  }
  return now.toISOString();
}

/**
 * @param sourceModifiedAt 源码目录的最近修改时间（由构建脚本/接口提供）。
 *                        传 null 表示无从比较，此时不判定过期。
 */
export function evaluateBuildFreshness(sourceModifiedAt: string | null, now: Date = new Date()): BuildFreshness {
  const builtAt = resolveBuiltAt(now);
  const builtTime = Date.parse(builtAt);
  if (!sourceModifiedAt || !Number.isFinite(builtTime)) {
    return { builtAt, stale: false, message: "" };
  }
  const sourceTime = Date.parse(sourceModifiedAt);
  if (!Number.isFinite(sourceTime)) {
    return { builtAt, stale: false, message: "" };
  }
  // 构建与源码修改天然有几秒抖动，小于 60 秒的差值视为同步。
  const stale = sourceTime - builtTime > 60_000;
  return {
    builtAt,
    stale,
    message: stale
      ? `当前页面产物构建于 ${builtAt}，源码最后修改于 ${sourceModifiedAt}，页面可能仍在执行旧逻辑。请重新构建（npm run build）或确认 dev server 已热更新后再执行验收。`
      : ""
  };
}
