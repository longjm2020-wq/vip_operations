/** 工作台科幻暗调底图主题配置、自定义上传压缩与本地持久化同步工具。 */

export type WorkspaceBackdropThemeId =
  | "ripple"
  | "lattice"
  | "horizon"
  | "amber"
  | "custom";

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
export const WORKSPACE_CUSTOM_BACKDROP_STORAGE_KEY =
  "xuti.workspace.backdrop.custom.v2";
export const WORKSPACE_BACKDROP_EVENT = "xuti:workspace-backdrop-change";
/** 所有账号的初始默认界面背景为「量子神经织网」（lattice）。 */
export const DEFAULT_WORKSPACE_BACKDROP_ID: WorkspaceBackdropThemeId = "lattice";
const CUSTOM_BACKDROP_AMBIENT_ALPHA = 0.08;
const MAX_CUSTOM_BACKDROP_DATA_URL_LEN = 1_800_000;

/** 当前登录账号作用域（null 表示未登录/访客态），确保每个账号独立保存且初始默认均为量子神经织网。 */
let activeBackdropAccountId: string | null = null;

function normalizeAccountId(accountId: string | null | undefined): string | null {
  const trimmed = typeof accountId === "string" ? accountId.trim() : "";
  return trimmed ? trimmed : null;
}

function backdropStorageKey(accountId: string | null = activeBackdropAccountId): string {
  const normalized = normalizeAccountId(accountId);
  return normalized
    ? `${WORKSPACE_BACKDROP_STORAGE_KEY}:u:${normalized}`
    : `${WORKSPACE_BACKDROP_STORAGE_KEY}:guest`;
}

function customBackdropStorageKey(accountId: string | null = activeBackdropAccountId): string {
  const normalized = normalizeAccountId(accountId);
  return normalized
    ? `${WORKSPACE_CUSTOM_BACKDROP_STORAGE_KEY}:u:${normalized}`
    : `${WORKSPACE_CUSTOM_BACKDROP_STORAGE_KEY}:guest`;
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

/** 内置工作台背景方案（深海波纹 / 量子神经织网 / 事件视界 / 琥珀光庭 均支持动态交互）。 */
export const WORKSPACE_BACKDROP_THEMES: ReadonlyArray<WorkspaceBackdropTheme> = [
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
    description: "旋转银蓝吸积盘、弯曲时空网格与鼠标引力透镜涟漪",
    src: "/brand/workspace-horizon-reveal.jpg",
    kind: "dynamic",
    ambientAlpha: 0.068,
  },
  {
    id: "amber",
    label: "琥珀光庭",
    description: "香槟金与冰蓝弧光在玻璃边缘交汇，轻点泛起柔光，暗色下星河随指针闪动",
    src: "/brand/workspace-amber.webp?v=6",
    kind: "dynamic",
    ambientAlpha: 0.08,
  },
];

const BUILTIN_THEME_MAP = new Map<
  Exclude<WorkspaceBackdropThemeId, "custom">,
  WorkspaceBackdropTheme
>(
  WORKSPACE_BACKDROP_THEMES.map((item) => [
    item.id as Exclude<WorkspaceBackdropThemeId, "custom">,
    item,
  ]),
);

function isValidImageDataUrl(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(raw)
  );
}

function broadcastBackdropChange(id: WorkspaceBackdropThemeId) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<WorkspaceBackdropThemeId>(WORKSPACE_BACKDROP_EVENT, {
      detail: id,
    }),
  );
}

/** 读取当前账号已保存的自定义背景 DataURL（不存在或损坏时返回 null）。 */
export function readCustomWorkspaceBackdrop(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(customBackdropStorageKey());
    return isValidImageDataUrl(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** 校验并规范化底图主题 ID；若选中自定义但无图或为旧版 ID，自动回退默认方案。 */
export function resolveWorkspaceBackdropId(
  raw: unknown,
  hasCustomBackdrop = Boolean(readCustomWorkspaceBackdrop()),
): WorkspaceBackdropThemeId {
  if (raw === "custom") {
    return hasCustomBackdrop ? "custom" : DEFAULT_WORKSPACE_BACKDROP_ID;
  }
  if (
    typeof raw === "string" &&
    BUILTIN_THEME_MAP.has(raw as Exclude<WorkspaceBackdropThemeId, "custom">)
  ) {
    return raw as WorkspaceBackdropThemeId;
  }
  return DEFAULT_WORKSPACE_BACKDROP_ID;
}

/** 按主题 ID 获取完整底图配置（含自定义背景动态 DataURL）。 */
export function getWorkspaceBackdropTheme(
  id: unknown,
  customSrc: string | null = readCustomWorkspaceBackdrop(),
): WorkspaceBackdropTheme {
  const resolved = resolveWorkspaceBackdropId(id, Boolean(customSrc));
  if (resolved === "custom" && customSrc) {
    return {
      id: "custom",
      label: "自定义背景",
      description: "已上传的本地个性化工作台背景",
      src: customSrc,
      kind: "image",
      ambientAlpha: CUSTOM_BACKDROP_AMBIENT_ALPHA,
    };
  }
  return BUILTIN_THEME_MAP.get(
    resolved as Exclude<WorkspaceBackdropThemeId, "custom">,
  )!;
}

/** 从本地存储读取当前账号选中的工作台背景 ID（首次/未设置时默认量子神经织网）。 */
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

/**
 * 将用户选择的本地图片按高清宽屏比例压缩为 DataURL，并保存激活为自定义工作台背景。
 */
export async function saveCustomWorkspaceBackdropFile(
  file: File,
): Promise<{ id: WorkspaceBackdropThemeId; src: string }> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("请选择 JPG、PNG 或 WebP 格式的图片");
  }
  if (file.size > 20 * 1024 * 1024) {
    throw new Error("图片不能超过 20 MB，请换一张再试");
  }
  const bitmap = await createImageBitmap(file);
  try {
    const encodeAt = (maxSide: number, quality: number): string => {
      const ratio = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const targetW = Math.max(1, Math.round(bitmap.width * ratio));
      const targetH = Math.max(1, Math.round(bitmap.height * ratio));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("当前浏览器不支持图片处理");
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      const webp = canvas.toDataURL("image/webp", quality);
      if (webp.startsWith("data:image/webp")) return webp;
      return canvas.toDataURL("image/jpeg", quality);
    };

    let dataUrl = encodeAt(1920, 0.86);
    if (dataUrl.length > MAX_CUSTOM_BACKDROP_DATA_URL_LEN) {
      dataUrl = encodeAt(1600, 0.78);
    }
    if (dataUrl.length > MAX_CUSTOM_BACKDROP_DATA_URL_LEN) {
      dataUrl = encodeAt(1280, 0.72);
    }
    if (!isValidImageDataUrl(dataUrl)) {
      throw new Error("图片处理失败，请换一张图片重试");
    }
    try {
      window.localStorage.setItem(customBackdropStorageKey(), dataUrl);
      window.localStorage.setItem(backdropStorageKey(), "custom");
    } catch {
      throw new Error("浏览器本地存储空间不足，请选择分辨率小一点的图片");
    }
    broadcastBackdropChange("custom");
    return { id: "custom", src: dataUrl };
  } finally {
    bitmap.close();
  }
}

/** 清除当前账号已上传的自定义背景，若当前正在使用则自动切回默认方案（量子神经织网）。 */
export function clearCustomWorkspaceBackdrop(): WorkspaceBackdropThemeId {
  if (typeof window === "undefined") return DEFAULT_WORKSPACE_BACKDROP_ID;
  try {
    window.localStorage.removeItem(customBackdropStorageKey());
  } catch {
    // ignore
  }
  const current = readWorkspaceBackdropId();
  const next = current === "custom" ? DEFAULT_WORKSPACE_BACKDROP_ID : current;
  try {
    window.localStorage.setItem(backdropStorageKey(), next);
  } catch {
    // ignore
  }
  broadcastBackdropChange(next);
  return next;
}

/** 订阅工作台背景切换事件（同时兼容同页即时切换、账号切换、自定义重新上传与跨标签页 storage 同步）。 */
export function subscribeWorkspaceBackdrop(
  listener: (id: WorkspaceBackdropThemeId) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = (event: Event) => {
    const custom = event as CustomEvent<WorkspaceBackdropThemeId>;
    listener(resolveWorkspaceBackdropId(custom.detail));
  };
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === backdropStorageKey() ||
      event.key === customBackdropStorageKey()
    ) {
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
