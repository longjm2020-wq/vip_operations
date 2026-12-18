import { theme, type ThemeConfig } from "antd";
import type { ThemeMode } from "../../../packages/contracts/src/appearance.js";

export const appThemes: Record<ThemeMode, ThemeConfig> = Object.fromEntries(
  (["dark", "light"] as const).map((mode) => {
    const dark = mode === "dark";
    const primary = "#2F70E3";
    const accent = dark ? "#4E8DF5" : "#2F70E3";
    const accentHover = dark ? "#75A8FA" : "#245DC4";
    return [
      mode,
      {
        algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: primary,
          colorPrimaryHover: dark ? "#3B7CF0" : "#245DC4",
          colorPrimaryActive: dark ? "#2560CC" : "#1D4CA6",
          colorInfo: accent,
          colorLink: accent,
          colorLinkHover: accentHover,
          colorLinkActive: dark ? "#2F70E3" : "#1D4CA6",
          colorInfoBg: dark ? "rgba(47, 112, 227, 0.18)" : "rgba(47, 112, 227, 0.1)",
          colorInfoBorder: dark ? "#2F70E3" : "#8FB6F8",
          colorSuccess: dark ? "#4ee2a2" : "#347449",
          colorSuccessBg: dark ? "#123b31" : "#eff8ef",
          colorSuccessBorder: dark ? "#267d61" : "#bad9c4",
          colorWarning: dark ? "#ffce64" : "#906417",
          colorWarningBg: dark ? "#403019" : "#fff8df",
          colorWarningBorder: dark ? "#8b6830" : "#e5d4a8",
          colorError: dark ? "#ff8c9c" : "#bc3930",
          colorErrorBg: dark ? "#481f31" : "#fff0ed",
          colorErrorBorder: dark ? "#a24863" : "#edc2ba",
          colorBgLayout: dark ? "#0b0c0f" : "#f7f8fc",
          colorBgContainer: dark ? "#17181d" : "#ffffff",
          colorBgElevated: dark ? "#292c35" : "#ffffff",
          colorText: dark ? "#f4f7ff" : "#272c3d",
          colorTextSecondary: dark ? "#9aa7bd" : "#626b80",
          colorTextPlaceholder: dark ? "#6e7b91" : "#788297",
          colorBorder: dark ? "#2a2e38" : "#e2e6f0",
          colorBorderSecondary: dark ? "#1f222a" : "#eef0f6",
          colorPrimaryBg: dark ? "rgba(47, 112, 227, 0.2)" : "rgba(47, 112, 227, 0.1)",
          colorPrimaryBgHover: dark ? "rgba(47, 112, 227, 0.3)" : "rgba(47, 112, 227, 0.16)",
          colorPrimaryBorder: dark ? "#2F70E3" : "#8FB6F8",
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
            headerBg: dark ? "rgba(14, 20, 34, 0.24)" : "rgba(244, 247, 253, 0.78)",
            headerColor: dark ? "#9aa7bd" : "#52607c",
            headerSortActiveBg: dark ? "rgba(47, 112, 227, 0.16)" : "rgba(47, 112, 227, 0.09)",
            headerSortHoverBg: dark ? "rgba(255, 255, 255, 0.06)" : "rgba(47, 112, 227, 0.06)",
            bodySortBg: "transparent",
            rowHoverBg: dark ? "rgba(255, 255, 255, 0.045)" : "rgba(47, 112, 227, 0.045)",
            rowSelectedBg: dark ? "rgba(47, 112, 227, 0.18)" : "rgba(47, 112, 227, 0.09)",
            rowSelectedHoverBg: dark ? "rgba(47, 112, 227, 0.28)" : "rgba(47, 112, 227, 0.15)",
            cellPaddingBlock: 8,
            cellPaddingBlockMD: 8,
            cellPaddingBlockSM: 6,
            cellPaddingInline: 12,
            cellFontSize: 13,
          },
          Select: {
            colorBgContainer: dark ? "rgba(14, 20, 34, 0.18)" : "rgba(255, 255, 255, 0.72)",
            colorBorder: dark ? "rgba(255, 255, 255, 0.11)" : "rgba(30, 42, 74, 0.14)",
          },
          Input: {
            colorBgContainer: dark ? "rgba(14, 20, 34, 0.18)" : "rgba(255, 255, 255, 0.72)",
            colorBorder: dark ? "rgba(255, 255, 255, 0.11)" : "rgba(30, 42, 74, 0.14)",
            activeBg: dark ? "rgba(20, 30, 50, 0.28)" : "rgba(255, 255, 255, 0.92)",
            hoverBg: dark ? "rgba(20, 30, 50, 0.22)" : "rgba(255, 255, 255, 0.84)",
          },
          Checkbox: {
            colorBgContainer: dark ? "rgba(186, 210, 255, 0.055)" : "rgba(255, 255, 255, 0.66)",
            colorBorder: dark ? "rgba(186, 210, 255, 0.26)" : "rgba(30, 42, 74, 0.24)",
            borderRadiusSM: 5,
          },
          Radio: {
            colorBgContainer: dark ? "rgba(186, 210, 255, 0.05)" : "rgba(255, 255, 255, 0.64)",
            colorBorder: dark ? "rgba(186, 210, 255, 0.26)" : "rgba(30, 42, 74, 0.24)",
          },
          Button: {
            controlHeight: 32,
            borderRadius: 8,
            primaryShadow: "none",
            primaryColor: "#ffffff",
            defaultBg: dark ? "rgba(14, 20, 34, 0.18)" : "rgba(255, 255, 255, 0.74)",
            defaultBorderColor: dark ? "rgba(255, 255, 255, 0.12)" : "rgba(30, 42, 74, 0.14)",
            defaultHoverBg: dark ? "rgba(24, 34, 56, 0.34)" : "rgba(255, 255, 255, 0.92)",
            defaultHoverBorderColor: dark ? "rgba(78, 141, 245, 0.45)" : "#2F70E3",
            defaultActiveBg: dark ? "rgba(47, 112, 227, 0.2)" : "rgba(47, 112, 227, 0.1)",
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
            itemSelectedBg: dark ? "rgba(47, 112, 227, 0.22)" : "rgba(47, 112, 227, 0.11)",
            darkItemColor: dark ? "#9aa7bd" : "#626b80",
            darkItemSelectedColor: accent,
            darkItemSelectedBg: dark ? "rgba(47, 112, 227, 0.22)" : "rgba(47, 112, 227, 0.11)",
            darkItemHoverColor: dark ? "#f4f7ff" : "#272c3d",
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
      } satisfies ThemeConfig,
    ];
  }),
) as Record<ThemeMode, ThemeConfig>;
