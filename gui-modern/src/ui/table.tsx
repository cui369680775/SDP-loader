import type { ReactNode } from "react";
import type { TableProps } from "antd/es/table";

/**
 * 表格展示规范。原先 79 处列定义没有一处设置 align，
 * 导致 P95 / QPS / 吞吐等数值列全部左对齐、位数不齐、纵向无法比对。
 *
 * 这些辅助函数保留传入对象的字面量类型再叠加规范字段，
 * 因此可以直接用在任意 `columns={[...]}` 里而不需要标注行类型。
 */

/** 数值列：右对齐 + 等宽数字 */
export function numCol<C extends object>(column: C) {
  return { align: "right" as const, className: "ui-col-num", ...column };
}

/** 状态/标签列：居中并给定宽度，避免标签在宽列里孤零零贴左 */
export function tagCol<C extends object>(column: C) {
  return { align: "center" as const, width: 110, ...column };
}

/** 操作列：固定在右侧、居中 */
export function actionCol<C extends object>(column: C) {
  return { align: "center" as const, fixed: "right" as const, ...column };
}

/** 名称列：溢出省略并带 title 提示，避免长 ID 撑破表格 */
export function nameCol<C extends object>(column: C) {
  return { ellipsis: { showTitle: true }, ...column };
}

/**
 * 页面滚动容器。页面主体是 `.tree-content > .ant-card > .ant-card-body`（overflow: auto），
 * 而 antd 的粘性表头默认监听 window，滚动内层容器时不会触发，等于没生效。
 * 这里把容器显式交给 antd；取不到时退回 window，行为与默认一致。
 */
function pageScrollContainer(): HTMLElement | Window {
  return document.querySelector<HTMLElement>(".tree-content > .ant-card > .ant-card-body") ?? window;
}

/**
 * 表格默认属性：统一密度、粘性表头、边框与空态。
 * 用法：`<Table {...dataTable()} columns={...} />`，需要覆盖时照常继续传 props。
 */
export function dataTable<T = any>(options?: {
  scrollX?: number | string;
  scrollY?: number | string;
  sticky?: boolean;
  emptyText?: ReactNode;
}): Partial<TableProps<T>> {
  const scroll =
    options?.scrollX || options?.scrollY
      ? { x: options?.scrollX, y: options?.scrollY }
      : undefined;
  return {
    size: "small",
    bordered: false,
    pagination: false,
    sticky: options?.sticky === false ? false : { getContainer: pageScrollContainer },
    className: "ui-table",
    ...(scroll ? { scroll } : {}),
    ...(options?.emptyText ? { locale: { emptyText: options.emptyText } } : {}),
  };
}
