import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  type ReactNode,
} from "react";
import { ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { setWorkspaceBackdropAccount } from "./workspace-backdrop-themes";
import { darkTheme } from "./workspace-theme";
import "./theme.css";

const DARK_APPEARANCE = {
  mode: "dark" as const,
  locked: true,
};

const AppearanceContext = createContext(DARK_APPEARANCE);

/**
 * 全站外观提供者：统一锁定暗色主题，按账号同步工作台背景作用域，
 * 并维护纯键盘导航焦点提示模式。
 */
export function AppearanceProvider({
  accountId,
  children,
}: {
  accountId: string | null;
  children: ReactNode;
}) {
  useLayoutEffect(() => {
    setWorkspaceBackdropAccount(accountId);
  }, [accountId]);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.colorScheme = "dark";
    const themeMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (themeMeta) {
      themeMeta.content = "#0c0d11";
    }
  }, []);

  // 区分鼠标/触控点击与纯键盘 Tab 导航：避免点击、抽屉/弹窗关闭回焦或窗口切回时冒出蓝色外边框
  useEffect(() => {
    const root = document.documentElement;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
        root.dataset.focusMode = "keyboard";
      }
    };
    const clearKeyboardFocus = () => {
      if (root.dataset.focusMode) {
        delete root.dataset.focusMode;
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", clearKeyboardFocus, true);
    window.addEventListener("mousedown", clearKeyboardFocus, true);
    window.addEventListener("touchstart", clearKeyboardFocus, true);
    window.addEventListener("blur", clearKeyboardFocus);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", clearKeyboardFocus, true);
      window.removeEventListener("mousedown", clearKeyboardFocus, true);
      window.removeEventListener("touchstart", clearKeyboardFocus, true);
      window.removeEventListener("blur", clearKeyboardFocus);
    };
  }, []);

  return (
    <AppearanceContext.Provider value={DARK_APPEARANCE}>
      <ConfigProvider
        button={{ autoInsertSpace: false }}
        locale={zhCN}
        theme={darkTheme}
      >
        {children}
      </ConfigProvider>
    </AppearanceContext.Provider>
  );
}

/** 读取当前页面主题状态（全站固定暗色）。 */
export function useAppearance() {
  return useContext(AppearanceContext);
}
