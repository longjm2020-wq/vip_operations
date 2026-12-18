import { theme, type ThemeConfig } from "antd";

const primary = "#2F70E3";
const accent = "#4E8DF5";
const accentHover = "#75A8FA";

/** 全站统一暗色主题配置（仅保留暗色模式）。 */
export const darkTheme: ThemeConfig = {
  algorithm: theme.darkAlgorithm,
  token: {
    colorPrimary: primary,
    colorPrimaryHover: "#3B7CF0",
    colorPrimaryActive: "#2560CC",
    colorInfo: accent,
    colorLink: accent,
    colorLinkHover: accentHover,
    colorLinkActive: "#2F70E3",
    colorInfoBg: "rgba(47, 112, 227, 0.18)",
    colorInfoBorder: "#2F70E3",
    colorSuccess: "#4ee2a2",
    colorSuccessBg: "#123b31",
    colorSuccessBorder: "#267d61",
    colorWarning: "#ffce64",
    colorWarningBg: "#403019",
    colorWarningBorder: "#8b6830",
    colorError: "#ff8c9c",
    colorErrorBg: "#481f31",
    colorErrorBorder: "#a24863",
    colorBgLayout: "#0b0c0f",
    colorBgContainer: "#17181d",
    colorBgElevated: "#292c35",
    colorText: "#f4f7ff",
    colorTextSecondary: "#9aa7bd",
    colorTextPlaceholder: "#6e7b91",
    colorBorder: "#2a2e38",
    colorBorderSecondary: "#1f222a",
    colorPrimaryBg: "rgba(47, 112, 227, 0.2)",
    colorPrimaryBgHover: "rgba(47, 112, 227, 0.3)",
    colorPrimaryBorder: "#2F70E3",
    focusOutline: false,
    lineWidthFocus: 0,
    colorTextLightSolid: "#ffffff",
    borderRadius: 8,
    borderRadiusLG: 12,
    borderRadiusSM: 6,
    controlHeight: 32,
    fontFamily:
      'Inter, "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  components: {
    Table: {
      headerBg: "rgba(14, 20, 34, 0.24)",
      headerColor: "#9aa7bd",
      headerSortActiveBg: "rgba(47, 112, 227, 0.16)",
      headerSortHoverBg: "rgba(255, 255, 255, 0.06)",
      bodySortBg: "transparent",
      rowHoverBg: "rgba(255, 255, 255, 0.045)",
      rowSelectedBg: "rgba(47, 112, 227, 0.18)",
      rowSelectedHoverBg: "rgba(47, 112, 227, 0.28)",
      cellPaddingBlock: 8,
      cellPaddingBlockMD: 8,
      cellPaddingBlockSM: 6,
      cellPaddingInline: 12,
      cellFontSize: 13,
    },
    Select: {
      colorBgContainer: "rgba(14, 20, 34, 0.18)",
      colorBorder: "rgba(255, 255, 255, 0.11)",
    },
    Input: {
      colorBgContainer: "rgba(14, 20, 34, 0.18)",
      colorBorder: "rgba(255, 255, 255, 0.11)",
      activeBg: "rgba(20, 30, 50, 0.28)",
      hoverBg: "rgba(20, 30, 50, 0.22)",
    },
    Checkbox: {
      colorBgContainer: "rgba(186, 210, 255, 0.055)",
      colorBorder: "rgba(186, 210, 255, 0.26)",
      borderRadiusSM: 5,
    },
    Radio: {
      colorBgContainer: "rgba(186, 210, 255, 0.05)",
      colorBorder: "rgba(186, 210, 255, 0.26)",
    },
    Button: {
      controlHeight: 32,
      borderRadius: 8,
      primaryShadow: "none",
      primaryColor: "#ffffff",
      defaultBg: "rgba(14, 20, 34, 0.18)",
      defaultBorderColor: "rgba(255, 255, 255, 0.12)",
      defaultHoverBg: "rgba(24, 34, 56, 0.34)",
      defaultHoverBorderColor: "rgba(78, 141, 245, 0.45)",
      defaultActiveBg: "rgba(47, 112, 227, 0.2)",
    },
    Card: {
      bodyPadding: 16,
      headerPadding: 16,
      headerHeight: 44,
      borderRadiusLG: 12,
    },
    Form: { itemMarginBottom: 16, verticalLabelPadding: "0 0 4px" },
    Menu: {
      itemHeight: 36,
      itemMarginBlock: 2,
      itemBorderRadius: 8,
      darkItemBg: "transparent",
      darkSubMenuItemBg: "transparent",
      itemSelectedColor: accent,
      itemSelectedBg: "rgba(47, 112, 227, 0.22)",
      darkItemColor: "#9aa7bd",
      darkItemSelectedColor: accent,
      darkItemSelectedBg: "rgba(47, 112, 227, 0.22)",
      darkItemHoverColor: "#f4f7ff",
    },
    Segmented: {
      borderRadius: 8,
      borderRadiusSM: 6,
    },
    Tag: {
      borderRadiusSM: 6,
    },
    Tooltip: { colorTextLightSolid: "#ffffff" },
  },
};

export const appThemes = {
  dark: darkTheme,
} as const;
