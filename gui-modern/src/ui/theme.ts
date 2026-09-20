import type { ThemeConfig } from "antd";

/**
 * 全局设计令牌。页面里不要再写死字号/颜色/间距，一律引用这里，
 * 或使用 styles.css 中同名的 CSS 变量（--ui-*）。
 */
export const UI = {
  // 字号阶梯：只有这 5 档，页面不再出现 11/13/18 之类的一次性字号
  fontCaption: 12,
  fontBody: 13,
  fontStrong: 14,
  fontTitle: 16,
  fontMetric: 22,

  // 间距阶梯（4 的倍数）
  spaceXs: 4,
  spaceSm: 8,
  spaceMd: 12,
  spaceLg: 16,
  spaceXl: 24,

  // 圆角
  radiusSm: 4,
  radiusMd: 6,
  radiusLg: 8,

  // 控件高度
  controlHeight: 30,
  controlHeightSm: 24,

  // 语义色板：与 antd 主色保持同一体系，避免出现 #1760a8 / #1677ff 两套蓝
  colorBrand: "#1677ff",
  colorBrandStrong: "#0958d9",
  colorSuccess: "#52c41a",
  colorWarning: "#faad14",
  colorError: "#ff4d4f",
  colorInfo: "#1677ff",

  // 中性色阶
  textPrimary: "#1d2939",
  textSecondary: "#5b6779",
  textTertiary: "#8a96a8",
  border: "#e3e9f1",
  borderStrong: "#d3dce8",
  surface: "#ffffff",
  surfaceMuted: "#f7f9fc",
  surfaceSunken: "#f2f5f9",
  surfaceBrand: "#eff6ff",
} as const;

/** 字体族：中英文数字统一，数字使用等宽字形便于表格纵向比对 */
export const UI_FONT_FAMILY =
  '"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", system-ui, -apple-system, sans-serif';

export const antdTheme: ThemeConfig = {
  token: {
    fontFamily: UI_FONT_FAMILY,
    fontSize: UI.fontBody,
    fontSizeSM: UI.fontCaption,
    fontSizeLG: UI.fontStrong,
    fontSizeHeading4: UI.fontTitle,
    fontSizeHeading5: UI.fontStrong,
    lineHeight: 1.5715,

    colorPrimary: UI.colorBrand,
    colorSuccess: UI.colorSuccess,
    colorWarning: UI.colorWarning,
    colorError: UI.colorError,
    colorInfo: UI.colorInfo,

    colorText: UI.textPrimary,
    colorTextSecondary: UI.textSecondary,
    colorTextTertiary: UI.textTertiary,
    colorBorder: UI.borderStrong,
    colorBorderSecondary: UI.border,
    colorBgLayout: UI.surfaceSunken,
    colorBgContainer: UI.surface,

    borderRadius: UI.radiusMd,
    borderRadiusLG: UI.radiusLg,
    borderRadiusSM: UI.radiusSm,

    controlHeight: UI.controlHeight,
    controlHeightSM: UI.controlHeightSm,

    // 收敛阴影，避免每张卡片都自带一层投影造成视觉噪声
    boxShadowTertiary: "0 1px 2px rgba(16, 24, 40, 0.04)",
    wireframe: false,
  },
  components: {
    Card: {
      headerFontSize: UI.fontStrong,
      headerFontSizeSM: UI.fontBody,
      headerHeight: 40,
      headerHeightSM: 34,
      bodyPadding: UI.spaceLg,
      bodyPaddingSM: UI.spaceMd,
      paddingLG: UI.spaceLg,
      colorBorderSecondary: UI.border,
    },
    Table: {
      headerBg: UI.surfaceMuted,
      headerColor: UI.textPrimary,
      headerSplitColor: UI.border,
      borderColor: UI.border,
      rowHoverBg: UI.surfaceBrand,
      cellPaddingBlock: 8,
      cellPaddingInline: 10,
      cellPaddingBlockSM: 6,
      cellPaddingInlineSM: 8,
      cellFontSize: UI.fontBody,
      cellFontSizeSM: UI.fontCaption,
      footerBg: UI.surfaceMuted,
    },
    Menu: {
      itemHeight: 34,
      itemMarginInline: 8,
      itemBorderRadius: UI.radiusMd,
      subMenuItemBg: "transparent",
      itemSelectedBg: UI.surfaceBrand,
      itemSelectedColor: UI.colorBrandStrong,
      iconSize: 14,
      collapsedIconSize: 14,
      fontSize: UI.fontBody,
    },
    Steps: {
      fontSize: UI.fontCaption,
      iconSize: 24,
      iconFontSize: UI.fontCaption,
      titleLineHeight: 20,
    },
    Alert: {
      defaultPadding: `${UI.spaceSm}px ${UI.spaceMd}px`,
      withDescriptionPadding: `${UI.spaceMd}px ${UI.spaceMd}px`,
      fontSize: UI.fontBody,
    },
    Tag: {
      defaultBg: UI.surfaceMuted,
      defaultColor: UI.textSecondary,
    },
    Button: {
      controlHeight: 32,
      controlHeightSM: 24,
      controlHeightLG: 40,
      paddingInline: 14,
      paddingInlineSM: 8,
      paddingInlineLG: 20,
      fontWeight: 500,
      primaryShadow: "0 1px 2px rgba(22, 119, 255, 0.15)",
    },
    Segmented: {
      trackBg: UI.surfaceSunken,
      itemSelectedBg: UI.surface,
      itemSelectedColor: UI.colorBrandStrong,
      itemHoverColor: UI.colorBrand,
      fontSize: UI.fontBody,
    },
    Collapse: {
      headerPadding: `${UI.spaceSm}px ${UI.spaceMd}px`,
      contentPadding: `${UI.spaceMd}px`,
      headerBg: UI.surfaceMuted,
    },
    Tabs: {
      horizontalItemPadding: `${UI.spaceSm}px 0`,
      horizontalItemGutter: UI.spaceXl,
      titleFontSize: UI.fontBody,
    },
    Input: {
      controlHeight: 32,
      controlHeightSM: 24,
      controlHeightLG: 40,
      paddingInline: 10,
    },
    InputNumber: {
      controlHeight: 32,
      controlHeightSM: 24,
      controlHeightLG: 40,
      paddingInline: 10,
    },
    Select: {
      controlHeight: 32,
      controlHeightSM: 24,
      controlHeightLG: 40,
      optionFontSize: UI.fontBody,
    },
    Descriptions: {
      labelBg: UI.surfaceMuted,
      titleMarginBottom: UI.spaceSm,
      itemPaddingBottom: UI.spaceSm,
      contentColor: UI.textPrimary,
      labelColor: UI.textSecondary,
    },
    Modal: { titleFontSize: UI.fontTitle },
    Tooltip: { fontSize: UI.fontCaption },
    Badge: { fontSize: UI.fontCaption },
  },
};
