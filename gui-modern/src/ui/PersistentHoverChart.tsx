import React, { useEffect, useRef, type CSSProperties } from "react";
import ReactECharts from "echarts-for-react";

export interface PersistentHoverChartProps {
  option: any;
  style?: CSSProperties;
  className?: string;
  notMerge?: boolean;
  lazyUpdate?: boolean;
  [key: string]: any;
}

/**
 * 悬停持久化图表组件：
 * 解决实时数据高频轮询刷新时，ECharts 因 setOption 导致鼠标悬停 Tooltip 自动闪退消失的问题。
 * 当用户鼠标悬停在图表内部时，即使数据和 option 发生变更，也会自动恢复触发当前坐标点的 Tooltip，
 * 确保用户鼠标放上去不消失。
 */
export const PersistentHoverChart = React.forwardRef<any, PersistentHoverChartProps>(function PersistentHoverChart(
  {
    option,
    style,
    className,
    notMerge = false,
    lazyUpdate = true,
    ...props
  },
  ref
) {
  const chartRef = useRef<any>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hoverPosRef = useRef<{ x: number; y: number } | null>(null);

  // 容器尺寸变化（折叠面板展开、侧栏收起、Tab 切换、缩放）时画布不会自动重算，
  // 旧宽度下排布的刻度会在新宽度里互相压盖；这里补一次 resize 触发重排。
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const inst = chartRef.current?.getEchartsInstance?.();
      if (inst && !inst.isDisposed?.()) {
        try {
          inst.resize();
        } catch {
          // 容器卸载过程中忽略
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  React.useImperativeHandle(ref, () => chartRef.current, []);

  useEffect(() => {
    if (!hoverPosRef.current) return;
    const inst = chartRef.current?.getEchartsInstance?.();
    if (!inst) return;
    const pos = hoverPosRef.current;

    const restoreTip = () => {
      if (hoverPosRef.current && inst && !inst.isDisposed?.()) {
        try {
          inst.dispatchAction({ type: "showTip", x: pos.x, y: pos.y });
        } catch {
          // 容错
        }
      }
    };

    const frameId = requestAnimationFrame(restoreTip);
    const timerId = setTimeout(restoreTip, 50);

    return () => {
      cancelAnimationFrame(frameId);
      clearTimeout(timerId);
    };
  }, [option]);

  const effectiveHeight = style?.height ?? (className ? undefined : 300);

  return (
    <div
      ref={containerRef}
      style={{ position: "relative", width: "100%", ...(effectiveHeight !== undefined ? { height: effectiveHeight } : {}), ...style }}
      className={className}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        hoverPosRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      }}
      onMouseLeave={() => {
        hoverPosRef.current = null;
      }}
    >
      <ReactECharts
        ref={chartRef}
        style={{ height: effectiveHeight || "100%", width: style?.width || "100%" }}
        option={option}
        notMerge={notMerge}
        lazyUpdate={lazyUpdate}
        {...props}
      />
    </div>
  );
});
