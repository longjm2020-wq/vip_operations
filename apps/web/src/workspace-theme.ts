import { theme, type ThemeConfig } from "antd";
import type { ThemeMode } from "../../../packages/contracts/src/appearance";

export const appThemes: Record<ThemeMode, ThemeConfig> = Object.fromEntries(
  (["dark", "light"] as const).map((mode) => {
    const dark = mode === "dark";
    const accent = dark ? "#8fa9ff" : "#435ee5";
    const accentHover = dark ? "#b8c8ff" : "#344bca";
    return [
      mode,
      {
        algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: accent,
          colorPrimaryHover: accentHover,
          colorPrimaryActive: dark ? "#7c9aff" : "#2f46bd",
          colorInfo: accent,
          colorLink: accent,
          colorLinkHover: accentHover,
          colorLinkActive: dark ? "#7c9aff" : "#2f46bd",
          colorInfoBg: dark ? "#24355f" : "#eff2ff",
          colorInfoBorder: dark ? "#6079c5" : "#c4cef9",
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
          colorPrimaryBg: dark ? "#24355f" : "#eff2ff",
          colorPrimaryBgHover: dark ? "#293d6b" : "#e2e8ff",
          colorPrimaryBorder: dark ? "#6079c5" : "#c4cef9",
          colorTextLightSolid: dark ? "#0c1528" : "#ffffff",
          borderRadius: 8,
          borderRadiusLG: 12,
          borderRadiusSM: 6,
          controlHeight: 32,
          fontFamily:
            'Inter, "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
        },
        components: {
          Table: {
            headerBg: dark ? "#14161c" : "#f5f7fa",
            headerColor: dark ? "#9aa7bd" : "#52607c",
            rowHoverBg: dark ? "#1d2029" : "#f5f7fa",
            rowSelectedBg: dark ? "#24355f" : "#eff2ff",
            rowSelectedHoverBg: dark ? "#293d6b" : "#e2e8ff",
            cellPaddingBlock: 8,
            cellPaddingBlockMD: 8,
            cellPaddingBlockSM: 6,
            cellPaddingInline: 12,
            cellFontSize: 13,
          },
          Button: {
            controlHeight: 32,
            borderRadius: 8,
            primaryShadow: "none",
            primaryColor: "#ffffff",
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
            itemSelectedBg: dark ? "#24355f" : "#eff2ff",
            darkItemColor: dark ? "#9aa7bd" : "#626b80",
            darkItemSelectedColor: accent,
            darkItemSelectedBg: dark ? "#24355f" : "#eff2ff",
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
