import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useState,
  type ReactNode,
} from "react";
import { Button, ConfigProvider, Tooltip } from "antd";
import { MoonOutlined, SunOutlined, ReloadOutlined } from "@ant-design/icons";
import zhCN from "antd/locale/zh_CN";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  appearanceSchema,
  type Appearance,
  type ThemeMode,
} from "../../../packages/contracts/src/appearance";
import { api, queryClient } from "./api";
import { setWorkspaceBackdropAccount } from "./workspace-backdrop-themes";
import { appThemes } from "./workspace-theme";
import "./theme.css";

const AppearanceContext = createContext({
  mode: "dark" as ThemeMode,
  locked: false,
  busy: false,
  error: "",
  toggle: () => {},
  retry: () => {},
  registerLightWorkspace: (_key: string) => () => {},
});
const storageKey = (accountId: string | null) =>
  `xuti:appearance:${accountId || "guest"}`;
function cachedMode(accountId: string | null): ThemeMode {
  try {
    return localStorage.getItem(storageKey(accountId)) === "light"
      ? "light"
      : "dark";
  } catch {
    return "dark";
  }
}
function cacheMode(accountId: string | null, mode: ThemeMode) {
  try {
    localStorage.setItem(storageKey(accountId), mode);
  } catch {
    /* The server remains authoritative when browser storage is unavailable. */
  }
}

// Keyed by authenticated account, never by route: changing theme preserves page drafts.
export function AppearanceProvider({
  accountId,
  forcedMode,
  children,
}: {
  accountId: string | null;
  forcedMode?: ThemeMode;
  children: ReactNode;
}) {
  const [localMode, setLocalMode] = useState(() => cachedMode(accountId));
  const [optimistic, setOptimistic] = useState<ThemeMode | null>(null);
  const [error, setError] = useState("");
  const [lightWorkspaces, setLightWorkspaces] = useState(
    () => new Set<string>(),
  );
  const registerLightWorkspace = useCallback((key: string) => {
    setLightWorkspaces((current) => new Set(current).add(key));
    return () =>
      setLightWorkspaces((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
  }, []);
  const queryKey = ["appearance", accountId];
  const preference = useQuery({
    queryKey,
    enabled: !!accountId && optimistic === null,
    queryFn: async ({ signal }) =>
      appearanceSchema.parse(
        (
          await api("/my-workspace/appearance", "GET", undefined, undefined, {
            signal,
          })
        ).data,
      ),
    refetchOnWindowFocus: "always",
    refetchInterval: 60_000,
  });
  const save = useMutation({
    mutationFn: async (input: Appearance) =>
      appearanceSchema.parse(
        (await api("/my-workspace/appearance", "POST", input)).data,
      ),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });
      setError("");
      setOptimistic(input.mode);
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey, saved);
      cacheMode(accountId, saved.mode);
    },
    onError: async (reason: Error & { status?: number }) => {
      setError(
        reason.status === 409
          ? "主题已在其他设备更新，请再次选择"
          : "主题保存未确认，已重新读取；请检查后重试",
      );
      // A lost response may have committed. Read the authoritative version before retrying.
      await preference.refetch();
    },
    onSettled: () => setOptimistic(null),
  });
  // Fixed-theme sections control presentation without overwriting the account's saved preference.
  const workspaceOpen = lightWorkspaces.size > 0;
  const mode = workspaceOpen
    ? "light"
    : forcedMode || optimistic || preference.data?.mode || localMode;
  const locked = !!forcedMode || workspaceOpen;
  useLayoutEffect(() => {
    setWorkspaceBackdropAccount(accountId);
  }, [accountId]);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
    const themeMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (themeMeta) {
      themeMeta.content = mode === "dark" ? "#0c0d11" : "#f4f7fc";
    }
  }, [mode]);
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
  useEffect(() => {
    if (preference.data) cacheMode(accountId, preference.data.mode);
  }, [accountId, preference.data]);
  useEffect(() => {
    const refresh = () => {
      if (accountId)
        void queryClient.invalidateQueries({
          queryKey: ["appearance", accountId],
        });
    };
    const sync = (event: StorageEvent) => {
      if (event.key !== storageKey(accountId)) return;
      if (accountId)
        void queryClient.invalidateQueries({
          queryKey: ["appearance", accountId],
        });
      else setLocalMode(cachedMode(null));
    };
    window.addEventListener("storage", sync);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", refresh);
    };
  }, [accountId]);
  const busy = save.isPending || (!!accountId && preference.isPending);
  const readError =
    accountId && preference.isError ? "主题设置读取失败，点击重试" : "";
  const retry = () => {
    setError("");
    void preference.refetch();
  };
  const toggle = () => {
    if (locked || busy) return;
    if (readError) return retry();
    const next = mode === "dark" ? "light" : "dark";
    if (accountId && preference.data)
      save.mutate({ mode: next, version: preference.data.version });
    else {
      setLocalMode(next);
      cacheMode(null, next);
    }
  };
  return (
    <AppearanceContext.Provider
      value={{
        mode,
        locked,
        busy,
        error: readError || error,
        toggle,
        retry,
        registerLightWorkspace,
      }}
    >
      <ConfigProvider
        button={{ autoInsertSpace: false }}
        locale={zhCN}
        theme={appThemes[mode]}
      >
        {children}
      </ConfigProvider>
    </AppearanceContext.Provider>
  );
}

// A drawer editor shares the app theme and restores its parent page when closed.
export function useLightWorkspace(open = true) {
  const key = useId();
  const { registerLightWorkspace } = useContext(AppearanceContext);
  useLayoutEffect(() => {
    if (open) return registerLightWorkspace(key);
  }, [key, open, registerLightWorkspace]);
}

/** 读取当前页面明暗主题状态与切换操作，供账号下拉面板等入口复用。 */
export function useAppearance() {
  return useContext(AppearanceContext);
}

export function ThemeToggle({ standalone = false }: { standalone?: boolean }) {
  const { mode, locked, busy, error, toggle, retry } =
    useContext(AppearanceContext);
  if (locked) return null;
  const label = mode === "dark" ? "切换为亮色主题" : "切换为暗色主题";
  return (
    <div
      className={`theme-control${standalone ? " theme-control-standalone" : ""}`}
    >
      <Tooltip title={busy ? "正在同步主题设置" : label}>
        <Button
          className="theme-toggle"
          aria-label={label}
          icon={mode === "dark" ? <SunOutlined /> : <MoonOutlined />}
          loading={busy}
          onClick={toggle}
        />
      </Tooltip>
      {error && (
        <div className="theme-error" role="alert">
          <span>{error}</span>
          <Button
            type="text"
            size="small"
            icon={<ReloadOutlined />}
            onClick={retry}
          >
            重新读取
          </Button>
        </div>
      )}
    </div>
  );
}
