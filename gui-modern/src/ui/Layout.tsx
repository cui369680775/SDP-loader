import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";

/**
 * 页面布局原语。目标是把「标签 + 控件」「筛选条」「指标卡」「操作按钮」
 * 这四类反复出现的结构收敛到固定实现，避免每处各写一套 Space + 写死宽度。
 */

type Span = 1 | 2 | 3 | 4;

/** 一个字段：标签在上、控件在下，标签宽度由栅格统一，因此天然纵向对齐 */
export function Field({
  label,
  help,
  hint,
  required,
  span = 1,
  children,
}: {
  label: ReactNode;
  /** 标签右侧的说明（问号提示等） */
  help?: ReactNode;
  /** 控件下方的补充说明 */
  hint?: ReactNode;
  required?: boolean;
  span?: Span;
  children: ReactNode;
}) {
  return (
    <div className={`ui-field ui-field-span-${span}`}>
      <label className="ui-field-label">
        {required ? <span className="ui-field-required">*</span> : null}
        <span className="ui-field-label-text">{label}</span>
        {help}
      </label>
      <div className="ui-field-control">{children}</div>
      {hint ? <div className="ui-field-hint">{hint}</div> : null}
    </div>
  );
}

/**
 * 字段栅格：等宽列，控件自动填满列宽。
 * 用它替代 `<Space wrap>` + `style={{ width: 280 }}`，窗口缩放时列数变化但左边界始终对齐。
 */
export function FieldGrid({
  columns = 3,
  minColumnWidth = 240,
  children,
  style,
}: {
  columns?: number;
  minColumnWidth?: number;
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div
      className="ui-field-grid"
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(${minColumnWidth}px, 1fr))`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** 筛选/查询工具条：左侧筛选控件，右侧操作，视觉上与数据区分离 */
export function Toolbar({
  children,
  extra,
  dense,
}: {
  children: ReactNode;
  extra?: ReactNode;
  dense?: boolean;
}) {
  return (
    <div className={dense ? "ui-toolbar ui-toolbar-dense" : "ui-toolbar"}>
      <div className="ui-toolbar-main">{children}</div>
      {extra ? <div className="ui-toolbar-extra">{extra}</div> : null}
    </div>
  );
}

/** 指标卡：统一「标题 - 数值 - 单位/脚注」三段结构与字号 */
export function MetricTile({
  label,
  value,
  suffix,
  footnote,
  tone = "default",
}: {
  label: ReactNode;
  value: ReactNode;
  suffix?: ReactNode;
  footnote?: ReactNode;
  tone?: "default" | "success" | "warning" | "error" | "brand";
}) {
  return (
    <div className={`ui-metric ui-metric-${tone}`}>
      <div className="ui-metric-label">{label}</div>
      {/* 数值是单行 ellipsis，长文本要靠 title 才能看全。 */}
      <div className="ui-metric-value" title={typeof value === "string" || typeof value === "number" ? String(value) : undefined}>
        {value}
        {suffix ? <span className="ui-metric-suffix">{suffix}</span> : null}
      </div>
      {footnote ? <div className="ui-metric-footnote">{footnote}</div> : null}
    </div>
  );
}

/** 指标卡栅格：按最小宽度自动折行，不再写死 repeat(6, 120px) 造成挤压 */
export function MetricGrid({
  children,
  minTileWidth = 150,
  className,
  style,
}: {
  children: ReactNode;
  minTileWidth?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      className={className ? `ui-metric-grid ${className}` : "ui-metric-grid"}
      style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${minTileWidth}px, 1fr))`, ...style }}
    >
      {children}
    </div>
  );
}

/**
 * 等宽自动折行栅格：并排展示图表或说明卡，窗口变窄时自动堆叠。
 * 用它替代散落各处的 `style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))" }}`。
 */
export function AutoGrid({
  children,
  minWidth = 360,
}: {
  children: ReactNode;
  minWidth?: number;
}) {
  return (
    <div
      className="ui-auto-grid"
      style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${minWidth}px, 1fr))` }}
    >
      {children}
    </div>
  );
}

/**
 * 操作条：主操作靠左成组，次要/跳转操作靠右，中间自动留白。
 * 解决「9 个同权重按钮平铺一排」看不出主次的问题。
 */
export function ActionBar({
  primary,
  secondary,
  note,
  sticky,
}: {
  primary?: ReactNode;
  secondary?: ReactNode;
  note?: ReactNode;
  sticky?: boolean;
}) {
  // sticky 底栏悬浮在滚动内容之上，最后一段内容会被它压住滚不出来。
  // 这里在底栏之后补一个等高的占位块（只在 sticky 时），把滚动区间撑够，
  // 让最后一行能停在栏上方而不是藏在栏后面。
  if (!sticky) {
    return (
      <div className="ui-action-bar">
        <div className="ui-action-bar-primary">{primary}</div>
        {note ? <div className="ui-action-bar-note">{note}</div> : null}
        {secondary ? <div className="ui-action-bar-secondary">{secondary}</div> : null}
      </div>
    );
  }
  return (
    <>
      <div className="ui-action-bar ui-action-bar-sticky">
        <div className="ui-action-bar-primary">{primary}</div>
        {note ? <div className="ui-action-bar-note">{note}</div> : null}
        {secondary ? <div className="ui-action-bar-secondary">{secondary}</div> : null}
      </div>
      <div className="ui-action-bar-spacer" aria-hidden="true" />
    </>
  );
}

/** 读折叠状态：没有记录时用默认值，存储不可用时也不报错 */
export function readCollapsedState(storageKey: string | undefined, fallback: boolean): boolean {
  if (!storageKey) return fallback;
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch {
    // 隐私模式/禁用存储：按默认值处理，不影响页面
  }
  return fallback;
}

/** 写折叠状态：存不下就算了，折叠本身仍然生效 */
export function writeCollapsedState(storageKey: string | undefined, collapsed: boolean): void {
  if (!storageKey) return;
  try {
    window.localStorage.setItem(storageKey, collapsed ? "1" : "0");
  } catch {
    // 忽略配额/隐私模式错误
  }
}

/**
 * 页面内分区：统一标题字号与上下间距，替代深层嵌套 Card。
 *
 * collapsible 让分区可收敛：配置类页面条目多，展开时一屏放不下，滚动找
 * 字段很容易看串行。折叠状态记在 localStorage，按 storageKey 区分，
 * 刷新后保持操作者上次的取舍；默认展开，不改变既有页面的行为。
 */
export function Section({
  title,
  description,
  extra,
  children,
  bordered = true,
  className,
  id,
  collapsible = false,
  defaultCollapsed = false,
  storageKey,
}: {
  title?: ReactNode;
  description?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  bordered?: boolean;
  /** 需要外部定位/滚动约束时补充的类名，正常情况下不用传 */
  className?: string;
  /** 页内锚点，供「跳到某个分区」的按钮 scrollIntoView 使用 */
  id?: string;
  /** 标题可点击收起/展开；只对有标题的分区生效 */
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  /** 记住折叠状态的键；不传则只在本次会话内生效 */
  storageKey?: string;
}) {
  const canCollapse = collapsible && Boolean(title || extra);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (!canCollapse) return false;
    if (!storageKey) return defaultCollapsed;
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored === "1") return true;
      if (stored === "0") return false;
    } catch {
      // 隐私模式/禁用存储时按默认值处理，不影响页面
    }
    return defaultCollapsed;
  });

  const toggle = () => {
    if (!canCollapse) return;
    setCollapsed((previous) => {
      const next = !previous;
      if (storageKey) {
        try {
          window.localStorage.setItem(storageKey, next ? "1" : "0");
        } catch {
          // 存不下就算了，折叠仍然生效
        }
      }
      return next;
    });
  };

  const classes = ["ui-section"];
  if (!bordered) classes.push("ui-section-plain");
  if (canCollapse) classes.push("ui-section-collapsible");
  if (canCollapse && collapsed) classes.push("ui-section-collapsed");
  if (className) classes.push(className);
  return (
    <section className={classes.join(" ")} id={id}>
      {title || extra ? (
        <header className="ui-section-head">
          <div className="ui-section-heading">
            <h3 className="ui-section-title">
              {canCollapse ? (
                <button
                  type="button"
                  className="ui-section-toggle"
                  aria-expanded={!collapsed}
                  onClick={toggle}
                >
                  <span className="ui-section-caret" aria-hidden="true" />
                  <span>{title}</span>
                </button>
              ) : (
                title
              )}
            </h3>
            {description ? <p className="ui-section-desc">{description}</p> : null}
          </div>
          {extra ? <div className="ui-section-extra">{extra}</div> : null}
        </header>
      ) : null}
      {collapsed ? null : <div className="ui-section-body">{children}</div>}
    </section>
  );
}

/** 竖向堆叠，间距取自令牌 */
export function Stack({
  gap = "md",
  children,
  style,
}: {
  gap?: "xs" | "sm" | "md" | "lg";
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div className={`ui-stack ui-stack-${gap}`} style={style}>
      {children}
    </div>
  );
}

/** 键值对说明列表，替代散落的 `<Text>xxx: {v}</Text>` */
export function KeyValueList({
  items,
  columns = 2,
}: {
  items: Array<{ label: ReactNode; value: ReactNode; key?: string }>;
  columns?: number;
}) {
  return (
    <dl
      className="ui-kv"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(200px, 1fr))` }}
    >
      {items.map((item, index) => (
        <div className="ui-kv-item" key={item.key ?? index}>
          <dt className="ui-kv-label">{item.label}</dt>
          <dd className="ui-kv-value">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
