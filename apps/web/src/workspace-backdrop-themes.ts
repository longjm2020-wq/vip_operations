/** 待命页科幻暗调底图主题配置与本地持久化同步工具。 */

export type WorkspaceBackdropThemeId = "space" | "monolith" | "lattice" | "horizon";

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

/** 全部可选待命底图主题（保留经典宇航员，新增 3 套未来科技与神秘感方案）。 */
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
    id: "monolith",
    label: "黑曜石方尖碑",
    description: "暗雾悬浮巨碑与冷蓝裂隙光束",
    src: "/brand/workspace-monolith-reveal.jpg",
    fit: "cover",
    ambientAlpha: 0.068,
  },
  {
    id: "lattice",
    label: "量子神经织网",
    description: "深渊青蓝光丝与量子微粒脉络",
    src: "/brand/workspace-lattice-reveal.jpg",
    fit: "cover",
    ambientAlpha: 0.052,
  },
  {
    id: "horizon",
    label: "事件视界",
    description: "银蓝黑洞吸积盘与引力透镜光环",
    src: "/brand/workspace-horizon-reveal.jpg",
    fit: "cover",
    ambientAlpha: 0.048,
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
