/** 待命页航天/时尚暗调底图主题配置与本地持久化同步工具。 */

export type WorkspaceBackdropThemeId = "space" | "silk" | "orbit" | "atelier";

export type WorkspaceBackdropTheme = {
  id: WorkspaceBackdropThemeId;
  label: string;
  description: string;
  src: string;
  /**
   * 画面铺满模式：
   * - `astronaut-extend`: 保留原有宇航员左侧构图与右侧星环平滑延展算法；
   * - `cover`: 16:9 满幅居中覆盖裁剪，完整保持构图比例。
   */
  fit: "astronaut-extend" | "cover";
  /** 常驻微透透明度（深黑背景上极克制微透，鼠标聚光仍全亮揭示）。 */
  ambientAlpha: number;
};

export const WORKSPACE_BACKDROP_STORAGE_KEY = "xuti.workspace.backdrop.v1";
export const WORKSPACE_BACKDROP_EVENT = "xuti:workspace-backdrop-change";
export const DEFAULT_WORKSPACE_BACKDROP_ID: WorkspaceBackdropThemeId = "space";

/** 全部可选待命底图主题（含原宇航员与 3 套定制暗调方案）。 */
export const WORKSPACE_BACKDROP_THEMES: ReadonlyArray<WorkspaceBackdropTheme> = [
  {
    id: "space",
    label: "宇航员星环",
    description: "经典深空探索与土星光环",
    src: "/brand/workspace-space-reveal.png",
    fit: "astronaut-extend",
    ambientAlpha: 0.038,
  },
  {
    id: "silk",
    label: "暗夜丝绸",
    description: "暗银缎面光波与经纬秩序",
    src: "/brand/workspace-silk-reveal.jpg",
    fit: "cover",
    ambientAlpha: 0.068,
  },
  {
    id: "orbit",
    label: "深空星轨",
    description: "极简行星弧线与微尘星环",
    src: "/brand/workspace-orbit-reveal.jpg",
    fit: "cover",
    ambientAlpha: 0.075,
  },
  {
    id: "atelier",
    label: "立裁扫描",
    description: "暗调人台廓形与激光结构线",
    src: "/brand/workspace-atelier-reveal.jpg",
    fit: "cover",
    ambientAlpha: 0.085,
  },
];

const THEME_MAP = new Map<WorkspaceBackdropThemeId, WorkspaceBackdropTheme>(
  WORKSPACE_BACKDROP_THEMES.map((item) => [item.id, item]),
);

/** 校验并规范化底图主题 ID，异常值回退到默认方案。 */
export function resolveWorkspaceBackdropId(
  raw: unknown,
): WorkspaceBackdropThemeId {
  if (typeof raw === "string" && THEME_MAP.has(raw as WorkspaceBackdropThemeId)) {
    return raw as WorkspaceBackdropThemeId;
  }
  return DEFAULT_WORKSPACE_BACKDROP_ID;
}

/** 按主题 ID 获取完整底图配置。 */
export function getWorkspaceBackdropTheme(
  id: unknown,
): WorkspaceBackdropTheme {
  return THEME_MAP.get(resolveWorkspaceBackdropId(id))!;
}

/** 从本地存储读取用户当前选中的待命底图 ID。 */
export function readWorkspaceBackdropId(): WorkspaceBackdropThemeId {
  if (typeof window === "undefined") return DEFAULT_WORKSPACE_BACKDROP_ID;
  try {
    return resolveWorkspaceBackdropId(
      window.localStorage.getItem(WORKSPACE_BACKDROP_STORAGE_KEY),
    );
  } catch {
    return DEFAULT_WORKSPACE_BACKDROP_ID;
  }
}

/** 保存并向当前页面即时广播新的待命底图 ID。 */
export function writeWorkspaceBackdropId(
  id: WorkspaceBackdropThemeId,
): WorkspaceBackdropThemeId {
  const resolved = resolveWorkspaceBackdropId(id);
  if (typeof window === "undefined") return resolved;
  try {
    window.localStorage.setItem(WORKSPACE_BACKDROP_STORAGE_KEY, resolved);
  } catch {
    // 忽略无痕模式或受限存储写入异常，仍通过内存事件即时生效
  }
  window.dispatchEvent(
    new CustomEvent<WorkspaceBackdropThemeId>(WORKSPACE_BACKDROP_EVENT, {
      detail: resolved,
    }),
  );
  return resolved;
}

/** 订阅待命底图切换事件（同时兼容同页即时切换与跨标签页 storage 同步）。 */
export function subscribeWorkspaceBackdrop(
  listener: (id: WorkspaceBackdropThemeId) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = (event: Event) => {
    const custom = event as CustomEvent<WorkspaceBackdropThemeId>;
    listener(resolveWorkspaceBackdropId(custom.detail));
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === WORKSPACE_BACKDROP_STORAGE_KEY) {
      listener(resolveWorkspaceBackdropId(event.newValue));
    }
  };
  window.addEventListener(WORKSPACE_BACKDROP_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(WORKSPACE_BACKDROP_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}
