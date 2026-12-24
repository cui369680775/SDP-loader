import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Input } from "antd";
import { EditOutlined } from "@ant-design/icons";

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
  // 列宽下限不能直接写 minmax(240px, 1fr)：容器比「列数 × 下限」还窄时
  // （验收页左栏在 1366 下只有 ~400px，而 2 列要求 480px），栅格会撑破卡片，
  // 输入框被挤到边界外。这里把下限再和「均分可用宽度」取小值，保证永远放得下。
  const trackMin = `min(${minColumnWidth}px, calc((100% - ${columns - 1} * var(--ui-space-lg)) / ${columns}))`;
  return (
    <div
      className="ui-field-grid"
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(${trackMin}, 1fr))`,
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

export type MetricStripItem = {
  label: ReactNode;
  value: ReactNode;
  suffix?: ReactNode;
  /** 读数下方的口径/来源脚注，一行省略 */
  hint?: ReactNode;
  tone?: "default" | "success" | "warning" | "error" | "brand";
  /** metric=等宽大号数字（默认）；text=状态类文字，用正文级字号避免长中文撑破列宽 */
  emphasis?: "metric" | "text";
};

/**
 * 读数带：把一组派生指标压成一条横向读数带，与 ControlResultView 的结论区同款。
 * 用于替代「目标 / 达成率 / 状态」这类互相重叠的等权磁贴墙：
 * 目标值、实测值与结论在同一行里从左到右读，未测得的值统一显示「—」。
 */
export function MetricStrip({ items, ariaLabel = "核心指标" }: { items: MetricStripItem[]; ariaLabel?: string }) {
  const toneClass = (tone: MetricStripItem["tone"]) =>
    tone === "error" ? " is-bad" : tone === "success" ? " is-good" : tone === "warning" ? " is-warn" : undefined;
  return (
    <div
      className="cr-strip"
      role="group"
      aria-label={ariaLabel}
      style={{ gridTemplateColumns: `repeat(${Math.max(1, items.length)}, minmax(0, 1fr))` }}
    >
      {items.map((item, index) => (
        <span className="cr-strip-item" key={index}>
          <em>{item.label}</em>
          <b className={[toneClass(item.tone), item.emphasis === "text" ? " is-text" : ""].filter(Boolean).join(" ") || undefined}>
            {item.value}
            {item.suffix ? <span className="cr-strip-suffix">{item.suffix}</span> : null}
          </b>
          {item.hint ? <i>{item.hint}</i> : null}
        </span>
      ))}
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

/**
 * 空状态引导：一条提示条回答不了「为什么空、我该点哪里、点完能看到什么」。
 * 这里把这三件事拆成固定三段——原因、可执行的下一步、该专项会产出的指标预览——
 * 让空页仍然是一个可操作的工作面，而不是一块 60% 高度的白板。
 *
 * 产出预览只在首次访问时默认展开，之后折叠为一行「跑完这里会出现：A · B · C」，
 * 避免每天使用的人每次都重读同样的四块占位卡片；点「展开预览」可随时看全。
 */
const EMPTY_GUIDE_PREVIEW_SEEN_KEY = "sdp-empty-guide-preview-seen";

function hasSeenEmptyGuidePreview(): boolean {
  try {
    return window.localStorage.getItem(EMPTY_GUIDE_PREVIEW_SEEN_KEY) === "1";
  } catch {
    // 存储不可用（隐私模式等）时不自动展开，保持折叠的一行摘要
    return true;
  }
}

export function EmptyGuide({
  icon,
  title,
  reason,
  actions,
  preview,
  extra,
  footnote,
}: {
  icon?: ReactNode;
  title: ReactNode;
  /** 为什么现在是空的：缺数据、没开启、任务类型不匹配，三者要区分开 */
  reason: ReactNode;
  /** 下一步入口，按推荐顺序排，第一个应当是主操作 */
  actions?: ReactNode;
  /** 这个专项跑完之后这里会出现什么 */
  preview?: Array<{ label: string; hint?: ReactNode }>;
  /** 补充工作面，例如最近同专项任务列表；用来把剩下的空白变成可点击的入口 */
  extra?: ReactNode;
  footnote?: ReactNode;
}) {
  const [previewExpanded, setPreviewExpanded] = useState<boolean>(() => !hasSeenEmptyGuidePreview());
  useEffect(() => {
    if (!previewExpanded) return;
    try {
      window.localStorage.setItem(EMPTY_GUIDE_PREVIEW_SEEN_KEY, "1");
    } catch {
      // 记不住就只在本次会话展开，不影响页面
    }
  }, [previewExpanded]);

  return (
    <div className="ui-empty-guide">
      <div className="ui-empty-guide-head">
        {icon ? <span className="ui-empty-guide-icon" aria-hidden="true">{icon}</span> : null}
        <div className="ui-empty-guide-copy">
          <div className="ui-empty-guide-title">{title}</div>
          <div className="ui-empty-guide-reason">{reason}</div>
        </div>
      </div>
      {actions ? <div className="ui-empty-guide-actions">{actions}</div> : null}
      {preview && preview.length ? (
        previewExpanded ? (
          <div className="ui-empty-guide-preview">
            <div className="ui-empty-guide-preview-head">
              <span className="ui-empty-guide-preview-label">跑完这里会出现</span>
              <button
                type="button"
                className="ui-empty-guide-preview-toggle"
                aria-expanded="true"
                onClick={() => setPreviewExpanded(false)}
              >
                收起预览
              </button>
            </div>
            <div className="ui-empty-guide-preview-grid">
              {preview.map((item, index) => (
                <div className="ui-empty-guide-preview-item" key={`${item.label}-${index}`}>
                  <span className="ui-empty-guide-preview-name">{item.label}</span>
                  {item.hint ? <span className="ui-empty-guide-preview-hint">{item.hint}</span> : null}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="ui-empty-guide-preview is-collapsed">
            <span className="ui-empty-guide-preview-label">跑完这里会出现</span>
            <span className="ui-empty-guide-preview-summary">{preview.map((item) => item.label).join(" · ")}</span>
            <button
              type="button"
              className="ui-empty-guide-preview-toggle"
              aria-expanded="false"
              onClick={() => setPreviewExpanded(true)}
            >
              展开预览
            </button>
          </div>
        )
      ) : null}
      {extra}
      {footnote ? <div className="ui-empty-guide-footnote">{footnote}</div> : null}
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

/**
 * 行内可编辑文本：默认只读，点「编辑」才进入输入态。
 *
 * 表格里的名称原本是常驻 Input，一屏十几行全是输入框，读者无法判断
 * 哪些是数据、哪些是可改字段。这里把「看」和「改」分开：只读态是普通
 * 文本，悬停才浮出笔形按钮；进入编辑后回车/失焦提交，Esc 取消，空值
 * 视为放弃修改，避免把名字改成空白导致后续引用找不到。
 */
export function InlineText({
  value,
  onSave,
  placeholder = "未命名",
  maxWidth,
  disabled,
}: {
  value: string;
  onSave: (next: string) => void;
  placeholder?: string;
  maxWidth?: number;
  disabled?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<any>(null);
  /** 失焦和回车可能连着触发两次提交，用这个标记保证只提交一次 */
  const settledRef = useRef(false);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  useEffect(() => {
    if (editing) inputRef.current?.focus?.({ cursor: "end" });
  }, [editing]);

  const start = () => {
    if (disabled) return;
    settledRef.current = false;
    setDraft(value);
    setEditing(true);
  };

  const commit = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    setEditing(false);
    const next = draft.trim();
    if (next && next !== value) onSave(next);
    else setDraft(value);
  };

  const cancel = () => {
    settledRef.current = true;
    setDraft(value);
    setEditing(false);
  };

  if (editing) {
    return (
      <Input
        ref={inputRef}
        size="small"
        value={draft}
        style={maxWidth ? { maxWidth } : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onPressEnter={commit}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          }
        }}
      />
    );
  }

  return (
    <span className="ui-inline-text" style={maxWidth ? { maxWidth } : undefined}>
      <span className={value ? "ui-inline-text-value" : "ui-inline-text-value ui-inline-text-empty"} title={value || placeholder}>
        {value || placeholder}
      </span>
      {disabled ? null : (
        <button type="button" className="ui-inline-text-edit" aria-label="编辑名称" title="编辑名称" onClick={start}>
          <EditOutlined />
        </button>
      )}
    </span>
  );
}

export type StepState = "done" | "current" | "pending";

/**
 * 步骤导航：长流程页面的「现在到哪一步」。
 *
 * 六段式表单页原本靠标题里的「1. / 2. / 3.」告诉读者进度，但步骤会因
 * 条件渲染跳号（没有结论时 5 整块消失），编号反而成了噪音。这里把进度
 * 提到页面顶部单独表达：谁做完了、谁卡住、谁还没轮到，一眼可见，并且
 * 每个步骤都可点击跳到对应分区。
 */
export function StepNav({
  steps,
  onSelect,
}: {
  steps: Array<{ key: string; label: string; state: StepState; hint?: ReactNode }>;
  onSelect?: (key: string) => void;
}) {
  return (
    <ol className="ui-step-nav">
      {steps.map((step, index) => (
        <li className={`ui-step-nav-item ui-step-nav-${step.state}`} key={step.key}>
          <button
            type="button"
            className="ui-step-nav-button"
            onClick={() => onSelect?.(step.key)}
            title={typeof step.hint === "string" ? step.hint : undefined}
          >
            <span className="ui-step-nav-index" aria-hidden="true">
              {step.state === "done" ? "✓" : index + 1}
            </span>
            <span className="ui-step-nav-copy">
              <span className="ui-step-nav-label">{step.label}</span>
              {step.hint ? <span className="ui-step-nav-hint">{step.hint}</span> : null}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}
