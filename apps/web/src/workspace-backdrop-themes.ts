/** 工作台动态背景配置与按账号持久化。 */

export type WorkspaceBackdropThemeId =
  "ripple" | "lattice" | "horizon" | "pulse";

export type WorkspaceBackdropTheme = {
  id: WorkspaceBackdropThemeId;
  label: string;
  description: string;
  src: string;
  /** 背景渲染模式：dynamic 为实时交互动效画布，image 为静态底图。 */
  kind?: "dynamic" | "image";
  /** 常驻微透透明度（深黑背景上极克制微透，鼠标聚光仍高亮点亮）。 */
  ambientAlpha: number;
};

export const WORKSPACE_BACKDROP_STORAGE_KEY = "xuti.workspace.backdrop.v2";
export const WORKSPACE_BACKDROP_EVENT = "xuti:workspace-backdrop-change";
/** 所有账号的初始默认界面背景为「蓝移脉冲」（pulse）。 */
export const DEFAULT_WORKSPACE_BACKDROP_ID: WorkspaceBackdropThemeId =
  "pulse";
/** 当前登录账号作用域（null 表示未登录/访客态），确保每个账号独立保存且初始默认均为蓝移脉冲。 */
let activeBackdropAccountId: string | null = null;

function normalizeAccountId(
  accountId: string | null | undefined,
): string | null {
  const trimmed = typeof accountId === "string" ? accountId.trim() : "";
  return trimmed ? trimmed : null;
}

function backdropStorageKey(
  accountId: string | null = activeBackdropAccountId,
): string {
  const normalized = normalizeAccountId(accountId);
  return normalized
    ? `${WORKSPACE_BACKDROP_STORAGE_KEY}:u:${normalized}`
    : `${WORKSPACE_BACKDROP_STORAGE_KEY}:guest`;
}

/** 绑定当前登录账号的工作台背景存储作用域，并广播当前账号对应的背景配置。 */
export function setWorkspaceBackdropAccount(
  accountId: string | null | undefined,
): WorkspaceBackdropThemeId {
  const nextAccount = normalizeAccountId(accountId);
  const changed = nextAccount !== activeBackdropAccountId;
  activeBackdropAccountId = nextAccount;
  const resolved = readWorkspaceBackdropId();
  if (changed) {
    broadcastBackdropChange(resolved);
  }
  return resolved;
}

/** 内置工作台背景方案（深海波纹 / 量子神经织网 / 事件视界 / 蓝移脉冲 均支持动态交互）。 */
export const WORKSPACE_BACKDROP_THEMES: ReadonlyArray<WorkspaceBackdropTheme> =
  [
    {
      id: "ripple",
      label: "深海波纹",
      description: "青绿与暖金光丝缓缓流动，随鼠标划过和点击的波纹起伏",
      src: "/brand/workspace-ripple-tide.webp",
      kind: "dynamic",
      ambientAlpha: 0.09,
    },
    {
      id: "lattice",
      label: "量子神经织网",
      description: "深渊青蓝光丝、流光突触与随鼠标吸附跃动的量子网络",
      src: "/brand/workspace-lattice-reveal.jpg",
      kind: "dynamic",
      ambientAlpha: 0.075,
    },
    {
      id: "horizon",
      label: "事件视界",
      description:
        "实时 3D 炽蓝电浆黑洞、锋利光子环与引力透镜视差，点击触发吸积耀斑",
      src: "/brand/workspace-horizon-reveal.jpg",
      kind: "dynamic",
      ambientAlpha: 0.068,
    },
    {
      id: "pulse",
      label: "蓝移脉冲",
      description: "冰青、星蓝与紫罗兰色光点随指针舒展，轻点激起一圈流光",
      src: "/brand/workspace-pulse.webp",
      kind: "dynamic",
      ambientAlpha: 0.08,
    },
  ];

function broadcastBackdropChange(id: WorkspaceBackdropThemeId) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<WorkspaceBackdropThemeId>(WORKSPACE_BACKDROP_EVENT, {
      detail: id,
    }),
  );
}

/** 第四个选项沿用原账号选择，已停用的上传背景及未知值回到默认主题。 */
export function getWorkspaceBackdropTheme(
  raw: unknown,
): WorkspaceBackdropTheme {
  const id = raw === "amber" ? "pulse" : raw;
  return (
    WORKSPACE_BACKDROP_THEMES.find((theme) => theme.id === id) ??
    WORKSPACE_BACKDROP_THEMES.find(
      (theme) => theme.id === DEFAULT_WORKSPACE_BACKDROP_ID,
    )!
  );
}

export function resolveWorkspaceBackdropId(
  raw: unknown,
): WorkspaceBackdropThemeId {
  return getWorkspaceBackdropTheme(raw).id;
}

/** 从本地存储读取当前账号选中的工作台背景 ID（首次/未设置时默认蓝移脉冲）。 */
export function readWorkspaceBackdropId(): WorkspaceBackdropThemeId {
  if (typeof window === "undefined") return DEFAULT_WORKSPACE_BACKDROP_ID;
  try {
    return resolveWorkspaceBackdropId(
      window.localStorage.getItem(backdropStorageKey()),
    );
  } catch {
    return DEFAULT_WORKSPACE_BACKDROP_ID;
  }
}

/** 保存当前账号的工作台背景 ID 并向当前页面即时广播。 */
export function writeWorkspaceBackdropId(
  id: WorkspaceBackdropThemeId,
): WorkspaceBackdropThemeId {
  const resolved = resolveWorkspaceBackdropId(id);
  if (typeof window === "undefined") return resolved;
  try {
    window.localStorage.setItem(backdropStorageKey(), resolved);
  } catch {
    // 忽略受限存储写入异常，仍通过内存事件即时生效
  }
  broadcastBackdropChange(resolved);
  return resolved;
}

/** 订阅工作台背景切换事件（同时兼容同页即时切换、账号切换与跨标签页 storage 同步）。 */
export function subscribeWorkspaceBackdrop(
  listener: (id: WorkspaceBackdropThemeId) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = (event: Event) => {
    const custom = event as CustomEvent<WorkspaceBackdropThemeId>;
    listener(resolveWorkspaceBackdropId(custom.detail));
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === backdropStorageKey() || event.key === null) {
      listener(readWorkspaceBackdropId());
    }
  };
  window.addEventListener(WORKSPACE_BACKDROP_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(WORKSPACE_BACKDROP_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}
