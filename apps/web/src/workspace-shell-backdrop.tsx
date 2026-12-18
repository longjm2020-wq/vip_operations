import { useEffect, useState } from "react";
import { isDesktopClient } from "./desktop-client";
import {
  getWorkspaceBackdropTheme,
  readWorkspaceBackdropId,
  subscribeWorkspaceBackdrop,
  type WorkspaceBackdropTheme,
} from "./workspace-backdrop-themes";
import { WorkspacePulseBackdrop } from "./workspace-pulse-backdrop";
import { WorkspaceHorizonBackdrop } from "./workspace-horizon-backdrop";
import { WorkspaceLatticeBackdrop } from "./workspace-lattice-backdrop";
import { WorkspaceRippleBackdrop } from "./workspace-ripple-backdrop";

/**
 * 「我的工作台」全视口底层背景画布：
 * 固定铺满整个视口（延伸至左侧导航栏与顶栏下方），实时响应用户切换
 * 「深海波纹 / 量子神经织网 / 事件视界 / 蓝移脉冲」，为磨砂玻璃侧栏与顶栏提供连续真实的底层光影。
 */
export function WorkspaceShellBackdrop() {
  const [theme, setTheme] = useState<WorkspaceBackdropTheme>(() =>
    getWorkspaceBackdropTheme(readWorkspaceBackdropId()),
  );

  useEffect(() => {
    const sync = (nextId?: string) => {
      const id = nextId ?? readWorkspaceBackdropId();
      const next = getWorkspaceBackdropTheme(id);
      setTheme((prev) =>
        prev.id === next.id && prev.src === next.src ? prev : next,
      );
    };
    sync();
    return subscribeWorkspaceBackdrop((nextId) => sync(nextId));
  }, []);

  return <WorkspaceBackdrop theme={theme} />;
}

/** 只渲染传入的背景，登录页与工作台分别管理选择。 */
export function WorkspaceBackdrop({ theme }: { theme: WorkspaceBackdropTheme }) {
  const escapedSrc = theme.src.replace(/["\\]/g, "\\$&");

  return (
    <div
      className="workspace-future-backdrop"
      data-desktop={isDesktopClient() || undefined}
      data-backdrop-id={theme.id}
      data-backdrop-kind={theme.kind ?? "image"}
      aria-hidden="true"
    >
      {theme.id !== "ripple" && theme.id !== "pulse" ? (
        <div
          className="workspace-future-backdrop-image"
          style={{ backgroundImage: `url("${escapedSrc}")` }}
        />
      ) : null}
      {theme.id === "pulse" ? <WorkspacePulseBackdrop /> : null}
      {theme.id === "ripple" ? <WorkspaceRippleBackdrop /> : null}
      {theme.id === "lattice" ? <WorkspaceLatticeBackdrop /> : null}
      {theme.id === "horizon" ? <WorkspaceHorizonBackdrop /> : null}
      <div className="workspace-future-backdrop-scrim" />
    </div>
  );
}
