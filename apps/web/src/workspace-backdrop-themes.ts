/** 工作台科幻暗调底图主题配置与本地持久化同步工具。 */

export type WorkspaceBackdropThemeId =
  | "lattice"
  | "horizon"
  | "silicon"
  | "cyber-heritage";

export type WorkspaceBackdropTheme = {
  id: WorkspaceBackdropThemeId;
  label: string;
  description: string;
  src: string;
  /** 常驻微透透明度（深黑背景上极克制微透，鼠标聚光仍高亮点亮）。 */
  ambientAlpha: number;
};

export const WORKSPACE_BACKDROP_STORAGE_KEY = "xuti.workspace.backdrop.v1";
export const WORKSPACE_BACKDROP_EVENT = "xuti:workspace-backdrop-change";
export const DEFAULT_WORKSPACE_BACKDROP_ID: WorkspaceBackdropThemeId = "lattice";

/** 全部可选工作台背景方案（量子神经织网 / 事件视界 / 硅基晶圆 / 赛博非遗）。 */
export const WORKSPACE_BACKDROP_THEMES: ReadonlyArray<WorkspaceBackdropTheme> = [
  {
    id: "lattice",
    label: "量子神经织网",
    description: "深渊青蓝光丝与量子微粒脉络",
    src: "/brand/workspace-lattice-reveal.jpg",
    ambientAlpha: 0.075,
  },
  {
    id: "horizon",
    label: "事件视界",
    description: "银蓝黑洞吸积盘与引力透镜光环",
    src: "/brand/workspace-horizon-reveal.jpg",
    ambientAlpha: 0.068,
  },
  {
    id: "silicon",
    label: "硅基晶圆",
    description: "纳米蚀刻光子芯片与冰蓝光波导",
    src: "/brand/workspace-silicon-reveal.jpg",
    ambientAlpha: 0.082,
  },
  {
    id: "cyber-heritage",
    label: "赛博非遗",
    description: "黑漆青玉浑天仪环与掐丝螺钿祥云",
    src: "/brand/workspace-cyber-heritage-reveal.jpg",
    ambientAlpha: 0.078,
  },
];

const THEME_MAP = new Map<WorkspaceBackdropThemeId, WorkspaceBackdropTheme>(
  WORKSPACE_BACKDROP_THEMES.map((item) => [item.id, item]),
);

/** 校验并规范化底图主题 ID，旧值或异常值自动回退到默认方案。 */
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

/** 从本地存储读取用户当前选中的工作台背景 ID。 */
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

/** 保存并向当前页面即时广播新的工作台背景 ID。 */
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

/** 订阅工作台背景切换事件（同时兼容同页即时切换与跨标签页 storage 同步）。 */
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
