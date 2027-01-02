import {
  desktopLaunchableApps,
  type DesktopLaunchableApp,
} from "../../../packages/contracts/src/assistant-desktop.js";
import { assistantWebsiteUrl } from "../../../packages/contracts/src/assistant-web-command.js";
import { localCollectorUrl } from "../../../packages/contracts/src/competitor-local.js";

export type DesktopClientState = {
  version: string;
  connected: boolean;
  deviceId: string;
  authorized?: boolean;
  engineReady?: boolean;
  engineError?: string;
  stopShortcut?: string;
};
type WebViewBridge = {
  postMessage: (message: unknown) => void;
  addEventListener: (
    event: "message",
    handler: (event: MessageEvent) => void,
  ) => void;
  removeEventListener: (
    event: "message",
    handler: (event: MessageEvent) => void,
  ) => void;
};
export type EmbeddedBrowserCommand =
  | "back"
  | "forward"
  | "reload"
  | "new-tab"
  | "close-tab"
  | "popout";

declare global {
  interface Window {
    xutiDesktop?: Readonly<{
      version: string;
      localBrowser?: true;
      embeddedBrowser?: true;
      embeddedBrowserChromeless?: true;
      nativeUpdates?: true;
      smoothUpdates?: true;
      independentWork?: true;
      autoChild?: boolean;
      smartApps?: boolean;
      subscriptionEngines?: true;
      subscriptionStreaming?: true;
      subscriptionOptions?: true;
      subscriptionQuota?: true;
      subscriptionModels?: true;
      subscriptionGlobal?: true;
      antigravityVision?: true;
      antigravitySearch?: true;
      localDesktopVision?: true;
      mediaControls?: true;
      skillCache?: true;
      liveOcr?: true;
      localOfflineAsr?: true;
      liveStreamBridge?: true;
      liveQuickLaunch?: true;
      wakeTaskPoll?: true;
      liveFrameOcrToggle?: true;
      liveDirectControl?: true;
      livePrecisionAssist?: true;
      liveFrameBinding?: true;
      dynamicWindowTracking?: true;
      employeeAgents?: true;
      localSessionHub?: true;
      localMediaIndex?: true;
      localDetailStudio?: true;
      localFaceLock?: true;
      localFolderPicker?: true;
      competitorCollector?: true;
      desktopCopilot?: true;
      skydiveHud?: true;
      skydiveLiveHud?: true;
      guideOverlay?: true;
      voiceHotkey?: true;
      mcpBridge?: true;
      chromeDevTools?: true;
      titleBarUpdate?: true;
      fileSystemPermission?: true;
    }>;
    chrome?: { webview?: WebViewBridge };
  }
}

export function isDesktopClient() {
  return (
    typeof window !== "undefined" &&
    !!window.xutiDesktop?.version &&
    !!window.chrome?.webview
  );
}

export function canOpenLocalBrowser() {
  return isDesktopClient() && window.xutiDesktop?.localBrowser === true;
}

export function canEmbedLocalBrowser() {
  return isDesktopClient() && window.xutiDesktop?.embeddedBrowser === true;
}

export function canEmbedChromelessBrowser() {
  return (
    canEmbedLocalBrowser() &&
    window.xutiDesktop?.embeddedBrowserChromeless === true
  );
}

export function canPickLocalFolder() {
  return isDesktopClient() && window.xutiDesktop?.localFolderPicker === true;
}

export function canCollectCompetitorLocally() {
  return isDesktopClient() && window.xutiDesktop?.competitorCollector === true;
}

export function canUseLocalSessionHub() {
  return isDesktopClient() && window.xutiDesktop?.localSessionHub === true;
}

export function canUseLocalDetailStudio() {
  return isDesktopClient() && window.xutiDesktop?.localDetailStudio === true;
}

/** 当前桌面端是否支持 0 Token 本机 DirectML GPU 物理锁脸。 */
export function canUseLocalFaceLock() {
  return isDesktopClient() && window.xutiDesktop?.localFaceLock === true;
}

/** 当前环境是否支持本地目录读写（普通浏览器放行，XUTI 桌面端需 v1.20.7+ 放行 FileReadWrite 权限）。 */
export function canUseLocalDirectoryWrite() {
  return !isDesktopClient() || window.xutiDesktop?.fileSystemPermission === true;
}

export type DetailLocalRole =
  | "front"
  | "back"
  | "side"
  | "detail"
  | "model"
  | "scene"
  | "brand";

export type DetailLocalFileItem = {
  id: string;
  name: string;
  relativePath: string;
  suggestedRole: DetailLocalRole;
  bytes: number;
  modifiedAt: string;
};

export type DetailLocalFolderSession = {
  sessionId: string;
  folderName: string;
  total: number;
  truncated: boolean;
  items: DetailLocalFileItem[];
};

export type DetailLocalComposeModuleResult = {
  moduleId: string;
  name: string;
  previewUrl: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
};

export type DetailLocalComposeResult = {
  localOutputDir: string;
  previewHtmlPath: string;
  platform: string;
  platformLabel: string;
  fileCount: number;
  durationSec: number;
  modules: DetailLocalComposeModuleResult[];
};

export type DetailLocalFaceSwapRawResult = {
  url: string;
  name: string;
  mime: string;
  bytes: number;
  provider: string;
  enhanced: boolean;
  beforeScore: number;
  afterScore: number;
  beforeCosine: number | null;
  afterCosine: number | null;
  durationMs: number;
};

export type DetailLocalFaceSwapResult = Omit<DetailLocalFaceSwapRawResult, "url"> & {
  blob: Blob;
};

function requireDetailLocalBridge() {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLocalDetailStudio() || !bridge) {
    throw new Error("请更新至最新版 XUTI Windows 桌面端（v1.19.4+）后使用本机免上传功能");
  }
  return bridge;
}

/** 打开原生目录选择器并扫描本机详情页素材文件夹（0 上传）。 */
export function openDetailLocalFolder(
  signal?: AbortSignal,
): Promise<DetailLocalFolderSession | null> {
  const bridge = requireDetailLocalBridge();
  return requestDesktopBridge<DetailLocalFolderSession | null>(
    bridge,
    { action: "detail-local-open" },
    {
      timeout: 120000,
      timeoutMessage: "选择本机素材文件夹超时，请重试",
      failureMessage: "未能打开本机素材文件夹",
      valid: (v): v is DetailLocalFolderSession | null =>
        v === null ||
        (typeof v === "object" &&
          v !== null &&
          typeof (v as DetailLocalFolderSession).sessionId === "string" &&
          Array.isArray((v as DetailLocalFolderSession).items)),
    },
    signal,
  );
}

/** 释放当前页面持有的本机详情页文件夹授权会话。 */
export function clearDetailLocalSessions(): Promise<{ ok: boolean }> {
  if (!canUseLocalDetailStudio() || !window.chrome?.webview) {
    return Promise.resolve({ ok: true });
  }
  return requestDesktopBridge<{ ok: boolean }>(
    window.chrome.webview,
    { action: "detail-local-clear" },
    {
      timeout: 10000,
      timeoutMessage: "释放本机会话超时",
      failureMessage: "释放本机会话失败",
      valid: (v): v is { ok: boolean } => typeof v === "object" && v !== null,
    },
  );
}

/** 加载本机详情页图片的轻量缩略图（返回同源 Blob ObjectURL，注意调用方释放）。 */
export async function loadDetailLocalThumb(
  sessionId: string,
  fileId: string,
  signal?: AbortSignal,
): Promise<string> {
  const bridge = requireDetailLocalBridge();
  const delivery = await requestDesktopBridge<DesktopMediaDelivery>(
    bridge,
    { action: "detail-local-thumb", sessionId, fileId },
    {
      timeout: 60000,
      timeoutMessage: "读取本机缩略图超时",
      failureMessage: "读取本机缩略图失败",
      valid: (v): v is DesktopMediaDelivery =>
        validMediaDelivery(v as DesktopMediaDelivery, localMediaPreviewBytes),
    },
    signal,
  );
  const blob = await readDesktopDelivery(delivery, signal);
  return URL.createObjectURL(blob);
}

/** 在本机将大体积原片无损缩放至 ≤maxDim px JPEG（供云端 AI 生图按需轻传）。 */
export async function prepareDetailLocalAiFile(
  sessionId: string,
  fileId: string,
  maxDim = 1600,
  signal?: AbortSignal,
): Promise<File> {
  const bridge = requireDetailLocalBridge();
  const delivery = await requestDesktopBridge<DesktopMediaDelivery>(
    bridge,
    { action: "detail-local-ai-file", sessionId, fileId, maxDim },
    {
      timeout: 90000,
      timeoutMessage: "压缩本机参考图超时",
      failureMessage: "压缩本机参考图失败",
      valid: (v): v is DesktopMediaDelivery =>
        validMediaDelivery(v as DesktopMediaDelivery, localMediaBytes),
    },
    signal,
  );
  const blob = await readDesktopDelivery(delivery, signal);
  return new File([blob], delivery.name, { type: delivery.mime });
}

/** 在 Windows 桌面端纯本机执行电商详情页精修、排版、数据卡渲染与平台切片导出。 */
export async function runDetailLocalCompose(
  payload: {
    sessionId: string;
    platform: string;
    theme: string;
    autoRetouch: boolean;
    project: Record<string, unknown>;
    modules: Array<Record<string, unknown>>;
  },
  onProgress?: (info: { percent: number; stage: string }) => void,
  signal?: AbortSignal,
): Promise<{
  result: DetailLocalComposeResult;
  previewObjectUrls: Record<string, string>;
}> {
  const bridge = requireDetailLocalBridge();
  const handleProgress = (event: MessageEvent) => {
    const value = event.data;
    if (
      !value ||
      value.channel !== "xuti-desktop" ||
      value.eventType !== "detail-local-progress"
    ) {
      return;
    }
    onProgress?.({
      percent: typeof value.percent === "number" ? value.percent : 0,
      stage: typeof value.stage === "string" ? value.stage : "",
    });
  };
  if (onProgress) bridge.addEventListener("message", handleProgress);
  try {
    const result = await requestDesktopBridge<DetailLocalComposeResult>(
      bridge,
      { action: "detail-local-compose", ...payload },
      {
        timeout: 300000,
        timeoutMessage: "本机精修排版超时，请检查素材数量或重试",
        failureMessage: "本机精修排版失败",
        valid: (v): v is DetailLocalComposeResult =>
          typeof v === "object" &&
          v !== null &&
          typeof (v as DetailLocalComposeResult).localOutputDir === "string" &&
          Array.isArray((v as DetailLocalComposeResult).modules),
      },
      signal,
    );
    // 将同源一次性预览路由全部转为内存 Blob ObjectURL 供长图预演
    const previewObjectUrls: Record<string, string> = {};
    for (const mod of result.modules) {
      try {
        const blob = await readDesktopDelivery(
          {
            url: mod.previewUrl,
            name: `${mod.moduleId}.jpg`,
            mime: mod.mime,
            bytes: mod.bytes,
          },
          signal,
        );
        previewObjectUrls[mod.moduleId] = URL.createObjectURL(blob);
      } catch {
        // 单张预览读取失败不阻塞本机成品目录打开
      }
    }
    return { result, previewObjectUrls };
  } finally {
    if (onProgress) bridge.removeEventListener("message", handleProgress);
  }
}

/** 打开本次会话由桌面端生成的详情页成品文件夹或 preview.html。 */
export function openDetailLocalOutput(
  outputDir: string,
  openPreview = false,
): Promise<{ ok: boolean }> {
  const bridge = requireDetailLocalBridge();
  return requestDesktopBridge<{ ok: boolean }>(
    bridge,
    { action: "detail-local-open-output", outputDir, openPreview },
    {
      timeout: 15000,
      timeoutMessage: "打开本机成品目录超时",
      failureMessage: "未能打开本机成品目录",
      valid: (v): v is { ok: boolean } => typeof v === "object" && v !== null,
    },
  );
}

/** 在 Windows 桌面端通过 DirectML GPU/CPU 执行 0 Token 物理级锁脸（仅融合五官）。 */
export async function runDetailLocalFaceSwap(
  payload: {
    sourceAssetId: string;
    targetAssetId: string;
    enhance?: boolean;
  },
  onProgress?: (info: { percent: number; stage: string }) => void,
  signal?: AbortSignal,
): Promise<DetailLocalFaceSwapResult> {
  const bridge = typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLocalFaceLock() || !bridge) {
    throw new Error("请更新至小序 Windows 桌面端 v1.21.2+ 以启用本机 GPU 物理锁脸");
  }
  const handleProgress = (event: MessageEvent) => {
    const value = event.data;
    if (
      !value ||
      value.channel !== "xuti-desktop" ||
      value.eventType !== "detail-local-progress"
    ) {
      return;
    }
    onProgress?.({
      percent: typeof value.percent === "number" ? value.percent : 0,
      stage: typeof value.stage === "string" ? value.stage : "",
    });
  };
  if (onProgress) bridge.addEventListener("message", handleProgress);
  try {
    const raw = await requestDesktopBridge<DetailLocalFaceSwapRawResult>(
      bridge,
      { action: "detail-local-face-swap", ...payload },
      {
        timeout: 300000,
        timeoutMessage: "本机物理锁脸执行超时，请重试或改用云端兜底",
        failureMessage: "本机物理锁脸失败",
        valid: (v): v is DetailLocalFaceSwapRawResult =>
          typeof v === "object" &&
          v !== null &&
          typeof (v as DetailLocalFaceSwapRawResult).url === "string" &&
          typeof (v as DetailLocalFaceSwapRawResult).afterScore === "number",
      },
      signal,
    );
    const blob = await readDesktopDelivery(
      {
        url: raw.url,
        name: raw.name || "face-locked.png",
        mime: raw.mime || "image/png",
        bytes: raw.bytes,
      },
      signal,
    );
    return {
      blob,
      name: raw.name,
      mime: raw.mime,
      bytes: raw.bytes,
      provider: raw.provider,
      enhanced: raw.enhanced,
      beforeScore: raw.beforeScore,
      afterScore: raw.afterScore,
      beforeCosine: raw.beforeCosine,
      afterCosine: raw.afterCosine,
      durationMs: raw.durationMs,
    };
  } finally {
    if (onProgress) bridge.removeEventListener("message", handleProgress);
  }
}

export type LocalSessionPlatform = "jushuitan" | "compass" | "competitor";

export type LocalPlatformSessionState = {
  platform: LocalSessionPlatform;
  status: "UNCHECKED" | "READY" | "LOGIN_REQUIRED";
  keepaliveEnabled: boolean;
  lastVerifiedAt: string;
  lastKeepaliveAt: string;
  nextKeepaliveAt: string;
  note: string;
};

export type LocalSessionsStatusResponse = {
  profileMode: string;
  sessions: Record<LocalSessionPlatform, LocalPlatformSessionState>;
};

export type LocalJstBatchMeta = {
  initialBatchLimit?: number;
  effectiveMaxBatchCount?: number;
  effectiveMaxBatchChars?: number;
  totalExecutedBatches?: number;
  exportedBatches?: number;
  emptyConfirmedBatches?: number;
  splitCount?: number;
  requestedStyleCount?: number;
};

export type LocalJstExportResponse = {
  status: "OK" | "LOGIN_REQUIRED" | "NEEDS_USER";
  note?: string;
  files?: { fileName: string; base64: string; expectedCount?: number }[];
  batchMeta?: LocalJstBatchMeta;
  session?: LocalPlatformSessionState;
};

export type LocalCompassDownloadResponse = {
  status: "OK" | "LOGIN_REQUIRED" | "VERIFICATION_REQUIRED" | "NEEDS_USER";
  note?: string;
  reports?: {
    dimension: "style" | "article" | "barcode";
    fileName: string;
    base64: string;
  }[];
  session?: LocalPlatformSessionState;
};

/** 查询桌面端三大平台（聚水潭 / 魔方罗盘 / 竞品）本机持久化会话及低频保活状态。 */
export function getLocalSessionsStatus(): Promise<LocalSessionsStatusResponse> {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLocalSessionHub() || !bridge) {
    return Promise.reject(
      new Error("请更新至最新版 XUTI 桌面端（v1.10.0+）以启用本机持久会话"),
    );
  }
  return requestDesktopBridge<LocalSessionsStatusResponse>(
    bridge,
    { action: "local-session-status" },
    {
      timeout: 10000,
      timeoutMessage: "读取本机会话状态超时",
      failureMessage: "无法读取本机会话状态",
      valid: (v) => typeof v === "object" && v !== null && "sessions" in v,
    },
  );
}

/** 打开桌面端指定平台的本机 WebView2 登录/检查窗口（持久化保存 Cookie/IndexedDB）。 */
export function openLocalSessionWindow(
  platform: LocalSessionPlatform,
): Promise<LocalPlatformSessionState> {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLocalSessionHub() || !bridge) {
    return Promise.reject(
      new Error("请在 XUTI 桌面端（v1.10.0+）中打开本机会话窗口"),
    );
  }
  return requestDesktopBridge<LocalPlatformSessionState>(
    bridge,
    { action: "local-session-open", platform },
    {
      timeout: 35000,
      timeoutMessage: "打开本机平台窗口超时",
      failureMessage: "无法打开本机平台窗口",
      valid: (v) => typeof v === "object" && v !== null,
    },
  );
}

/** 在桌面端本机 WebView2 持久目录中执行一次登录态核验与保活续期。 */
export function checkLocalSession(
  platform: LocalSessionPlatform,
): Promise<LocalPlatformSessionState> {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLocalSessionHub() || !bridge) {
    return Promise.reject(
      new Error("请在 XUTI 桌面端（v1.10.0+）中核验本机会话"),
    );
  }
  return requestDesktopBridge<LocalPlatformSessionState>(
    bridge,
    { action: "local-session-check", platform },
    {
      timeout: 35000,
      timeoutMessage: "本机会话核验超时",
      failureMessage: "本机会话核验失败",
      valid: (v) => typeof v === "object" && v !== null,
    },
  );
}

/** 开启或关闭指定平台的桌面端后台低频保活续期（28~42 分钟随机间隔）。 */
export function toggleLocalSessionKeepalive(
  platform: LocalSessionPlatform,
  enabled: boolean,
): Promise<LocalPlatformSessionState> {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLocalSessionHub() || !bridge) {
    return Promise.reject(
      new Error("请在 XUTI 桌面端（v1.10.0+）中设置后台保活"),
    );
  }
  return requestDesktopBridge<LocalPlatformSessionState>(
    bridge,
    { action: "local-session-keepalive-toggle", platform, enabled },
    {
      timeout: 10000,
      timeoutMessage: "切换后台保活开关超时",
      failureMessage: "切换后台保活开关失败",
      valid: (v) => typeof v === "object" && v !== null,
    },
  );
}

/** 通过桌面端本机 WebView2 自动导出聚水潭库存原始表格并返回文件字节（支持实时进度推送）。 */
export function runLocalJushuitanExport(
  payload: {
    company: string;
    warehouse: string;
    styleGroups: string[][];
  },
  onProgress?: (info: {
    stage: string;
    percent: number;
    exportedCount: number;
  }) => void,
): Promise<LocalJstExportResponse> {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLocalSessionHub() || !bridge) {
    return Promise.reject(
      new Error("请更新至 XUTI 桌面端 v1.10.0+ 后执行本机聚水潭同步"),
    );
  }
  const handleProgress = (event: MessageEvent) => {
    const value = event.data;
    if (
      !value ||
      value.channel !== "xuti-desktop" ||
      value.eventType !== "local-jst-progress"
    ) {
      return;
    }
    onProgress?.({
      stage: typeof value.stage === "string" ? value.stage : "",
      percent: typeof value.percent === "number" ? value.percent : 0,
      exportedCount:
        typeof value.exportedCount === "number" ? value.exportedCount : 0,
    });
  };
  if (onProgress) bridge.addEventListener("message", handleProgress);
  return requestDesktopBridge<LocalJstExportResponse>(
    bridge,
    { action: "local-jst-export", ...payload },
    {
      timeout: 600000,
      timeoutMessage: "本机聚水潭导出超时，请检查本机聚水潭窗口状态",
      failureMessage: "本机聚水潭导出失败",
      valid: (v) => typeof v === "object" && v !== null && "status" in v,
    },
  ).finally(() => {
    if (onProgress) bridge.removeEventListener("message", handleProgress);
  });
}

/** 通过桌面端本机 WebView2 自动下载魔方罗盘近 30 天官方报表并返回文件字节。 */
export function runLocalCompassDownload(
  dimensions: ("style" | "article" | "barcode")[],
): Promise<LocalCompassDownloadResponse> {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLocalSessionHub() || !bridge) {
    return Promise.reject(
      new Error("请更新至 XUTI 桌面端 v1.10.0+ 后执行本机魔方罗盘更新"),
    );
  }
  return requestDesktopBridge<LocalCompassDownloadResponse>(
    bridge,
    { action: "local-compass-download", dimensions },
    {
      timeout: 300000,
      timeoutMessage: "本机魔方罗盘下载超时，请检查本机罗盘窗口状态",
      failureMessage: "本机魔方罗盘下载失败",
      valid: (v) => typeof v === "object" && v !== null && "status" in v,
    },
  );
}

const DESKTOP_COLLECTOR_UUID_RE =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** 通过小序桌面端内置本地 WebView2 浏览器执行竞品只读采集指令。 */
export function desktopCompetitorCollectorRequest(
  cmd: "PING" | "NAVIGATE" | "READ" | "FOCUS" | "RELEASE",
  runId: string,
  url?: string,
  signal?: AbortSignal,
): Promise<any> {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canCollectCompetitorLocally() || !bridge) {
    return Promise.reject(
      new Error("请更新至最新版小序桌面端以使用内置本地浏览器采集"),
    );
  }
  if (!DESKTOP_COLLECTOR_UUID_RE.test(runId)) {
    return Promise.reject(new Error("任务无效"));
  }
  let normalizedUrl: string | undefined;
  if (cmd === "NAVIGATE") {
    const safe = localCollectorUrl(url);
    if (!safe) {
      return Promise.reject(
        new Error("只支持指定品牌销量第一页和唯品会商品详情页"),
      );
    }
    normalizedUrl = safe;
  }
  const action = `competitor-collect-${cmd.toLowerCase()}`;
  return requestDesktopBridge<any>(
    bridge,
    {
      action,
      runId,
      ...(normalizedUrl ? { url: normalizedUrl } : {}),
    },
    {
      timeout: cmd === "NAVIGATE" ? 30000 : 15000,
      timeoutMessage: "内置本地浏览器采集响应超时，请重试",
      failureMessage: "内置本地浏览器采集执行失败",
      valid: (value) => typeof value === "object" && value !== null,
    },
    signal,
  );
}

export function openLocalBrowser(url?: string) {
  return desktopClientRequest("open-local-browser", url);
}

function validEmbeddedBound(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

/** 同步桌面客户端原生 WebView2 内嵌浏览器的可见性、屏幕矩形与初始网址。 */
export function syncEmbeddedBrowser(
  payload: {
    visible: boolean;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    url?: string;
    chromeless?: boolean;
    tabKey?: string;
  },
  signal?: AbortSignal,
) {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canEmbedLocalBrowser() || !bridge) {
    return Promise.reject(new Error("请更新小序桌面端后使用内嵌原生浏览器"));
  }
  const url = payload.url?.trim()
    ? assistantWebsiteUrl(payload.url.trim())
    : undefined;
  if (payload.url?.trim() && !url) {
    return Promise.reject(new Error("请输入不含账号和密码的 HTTPS 网址"));
  }
  const tabKey = payload.tabKey?.trim();
  if (tabKey && !/^[a-zA-Z0-9_-]{1,64}$/.test(tabKey)) {
    return Promise.reject(new Error("内嵌浏览器标签标识无效"));
  }
  if (
    payload.visible &&
    (!validEmbeddedBound(payload.x, -4096, 8192) ||
      !validEmbeddedBound(payload.y, -4096, 8192) ||
      !validEmbeddedBound(payload.width, 100, 8192) ||
      !validEmbeddedBound(payload.height, 100, 8192))
  ) {
    return Promise.reject(new Error("内嵌浏览器显示区域尺寸无效"));
  }
  return requestDesktopBridge<DesktopClientState>(
    bridge,
    {
      action: "embedded-browser-sync",
      visible: payload.visible,
      ...(payload.visible
        ? {
            x: Math.round(payload.x!),
            y: Math.round(payload.y!),
            width: Math.round(payload.width!),
            height: Math.round(payload.height!),
          }
        : {}),
      ...(url ? { url } : {}),
      ...(payload.chromeless !== undefined
        ? { chromeless: payload.chromeless }
        : {}),
      ...(tabKey ? { tabKey } : {}),
    },
    {
      timeout: 15000,
      timeoutMessage: "同步原生浏览器视图超时，请重试",
      failureMessage: "同步原生浏览器视图失败",
      valid: (value) => typeof value === "object" && value !== null,
    },
    signal,
  );
}

/** 在桌面客户端内嵌原生 WebView2 浏览器中执行导航或控制指令。 */
export function navigateEmbeddedBrowser(
  payload: {
    url?: string;
    command?: EmbeddedBrowserCommand;
    tabKey?: string;
  },
  signal?: AbortSignal,
) {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canEmbedLocalBrowser() || !bridge) {
    return Promise.reject(new Error("请更新小序桌面端后使用内嵌原生浏览器"));
  }
  const url = payload.url?.trim()
    ? assistantWebsiteUrl(payload.url.trim())
    : undefined;
  if (payload.url?.trim() && !url) {
    return Promise.reject(new Error("请输入不含账号和密码的 HTTPS 网址"));
  }
  const tabKey = payload.tabKey?.trim();
  if (tabKey && !/^[a-zA-Z0-9_-]{1,64}$/.test(tabKey)) {
    return Promise.reject(new Error("内嵌浏览器标签标识无效"));
  }
  if (!url && !payload.command) {
    return Promise.reject(new Error("请提供网址或导航指令"));
  }
  return requestDesktopBridge<DesktopClientState>(
    bridge,
    {
      action: "embedded-browser-navigate",
      ...(url ? { url } : {}),
      ...(payload.command ? { command: payload.command } : {}),
      ...(tabKey ? { tabKey } : {}),
    },
    {
      timeout: 15000,
      timeoutMessage: "原生浏览器导航超时，请重试",
      failureMessage: "原生浏览器导航失败",
      valid: (value) => typeof value === "object" && value !== null,
    },
    signal,
  );
}

/** 隐藏桌面客户端内嵌原生 WebView2 浏览器面板。 */
export function hideEmbeddedBrowser(signal?: AbortSignal) {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canEmbedLocalBrowser() || !bridge) {
    return Promise.resolve();
  }
  return requestDesktopBridge<DesktopClientState>(
    bridge,
    { action: "embedded-browser-hide" },
    {
      timeout: 8000,
      timeoutMessage: "隐藏原生浏览器超时",
      failureMessage: "隐藏原生浏览器失败",
      valid: (value) => typeof value === "object" && value !== null,
    },
    signal,
  );
}

/** Opens native controls/consent. It cannot grant permission or execute input itself. */
export function desktopClientRequest(
  action: "status" | "pair" | "authorize" | "show-tasks" | "open-local-browser",
  argument?: string,
  signal?: AbortSignal,
) {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!isDesktopClient() || !bridge)
    return Promise.reject(new Error("请在小序桌面端中使用此功能"));
  const openingBrowser = action === "open-local-browser";
  const browserAddress = openingBrowser ? argument?.trim() : undefined;
  const browserUrl = browserAddress
    ? assistantWebsiteUrl(browserAddress)
    : undefined;
  if (openingBrowser && !canOpenLocalBrowser())
    return Promise.reject(new Error("请更新小序桌面端后打开本地浏览器"));
  if (browserAddress && !browserUrl)
    return Promise.reject(new Error("请输入不含账号和密码的 HTTPS 网址"));
  if (action === "pair" && !/^[a-f0-9]{32}$/.test(argument || ""))
    return Promise.reject(new Error("配对码无效，请重新连接"));
  if (
    action === "authorize" &&
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(argument || "")
  )
    return Promise.reject(new Error("设备无效，请重新连接"));
  return requestDesktopBridge<DesktopClientState>(
    bridge,
    {
      action,
      ...(action === "pair" ? { code: argument } : {}),
      ...(action === "authorize" ? { deviceId: argument } : {}),
      ...(browserUrl ? { url: browserUrl } : {}),
    },
    {
      timeout: openingBrowser ? 15000 : 120000,
      timeoutMessage: openingBrowser
        ? "打开本地浏览器超时，请重试"
        : "本机连接超时，请在「我的电脑」中检查状态",
      failureMessage: openingBrowser ? "本地浏览器打开失败" : "本机连接失败",
      valid: (value) =>
        typeof value?.version === "string" &&
        typeof value.connected === "boolean" &&
        typeof value.deviceId === "string" &&
        (value.authorized === undefined ||
          typeof value.authorized === "boolean") &&
        (value.engineReady === undefined ||
          typeof value.engineReady === "boolean") &&
        (value.engineError === undefined ||
          typeof value.engineError === "string") &&
        (value.stopShortcut === undefined ||
          typeof value.stopShortcut === "string") &&
        (action !== "authorize" ||
          (typeof value.authorized === "boolean" &&
            value.connected &&
            value.deviceId === argument)),
    },
    signal,
  );
}

export function requestDesktopBridge<T>(
  bridge: WebViewBridge,
  request: Record<string, unknown>,
  options: {
    timeout: number;
    timeoutMessage: string;
    failureMessage: string;
    valid: (value: T) => boolean;
    onProgress?: (phase: string, text: string) => void;
  },
  signal?: AbortSignal,
) {
  return new Promise<T>((resolve, reject) => {
    const id = crypto.randomUUID();
    const clean = () => {
      clearTimeout(timer);
      bridge.removeEventListener("message", receive);
      window.removeEventListener("pagehide", leave);
      signal?.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      clean();
      reject(signal?.reason);
    };
    const leave = () => {
      clean();
      reject(new Error("页面已切换，请重新连接"));
    };
    const receive = (event: MessageEvent) => {
      const value = event.data;
      if (!value || value.channel !== "xuti-desktop" || value.id !== id) return;
      if (value.eventType) {
        if (value.eventType === "engine-progress" && typeof value.phase === "string" && typeof value.text === "string")
          options.onProgress?.(value.phase, value.text);
        return;
      }
      clean();
      if (!value.ok)
        return reject(
          new Error(
            typeof value.error === "string"
              ? value.error
              : options.failureMessage,
          ),
        );
      if (!options.valid(value.data))
        return reject(new Error("客户端返回无效，请更新客户端"));
      resolve(value.data);
    };
    const timer = setTimeout(() => {
      clean();
      reject(new Error(options.timeoutMessage));
    }, options.timeout);
    bridge.addEventListener("message", receive);
    window.addEventListener("pagehide", leave, { once: true });
    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      bridge.postMessage({
        ...request,
        channel: "xuti-desktop",
        id,
      });
    } catch {
      clean();
      reject(new Error("无法连接桌面客户端，请重新打开小序"));
    }
  });
}

export type DesktopMediaAsset = {
  id: string;
  name: string;
  relativePath: string;
  kind: "image" | "video" | "audio";
  bytes: number;
  modifiedAt: string;
};

export type DesktopMediaIndexPage = {
  indexId: string;
  folderName: string;
  total: number;
  skipped: number;
  truncated: boolean;
  items: DesktopMediaAsset[];
};

type DesktopMediaDelivery = {
  url: string;
  name: string;
  mime: string;
  bytes: number;
};

const mediaId = /^[a-f0-9]{32}$/u;
const localMediaBytes = 100 * 1024 * 1024;
const localMediaPreviewBytes = 8 * 1024 * 1024;
export const desktopMediaPageSize = 50;

export function canIndexLocalMedia() {
  return isDesktopClient() && window.xutiDesktop?.localMediaIndex === true;
}

function validMediaPage(data: DesktopMediaIndexPage) {
  return (
    !!data &&
    typeof data.indexId === "string" &&
    mediaId.test(data.indexId) &&
    typeof data.folderName === "string" &&
    Number.isSafeInteger(data.total) &&
    data.total >= 0 &&
    Number.isSafeInteger(data.skipped) &&
    data.skipped >= 0 &&
    typeof data.truncated === "boolean" &&
    Array.isArray(data.items) &&
    data.items.length <= desktopMediaPageSize &&
    data.items.every(
      (asset) =>
        asset &&
        typeof asset.id === "string" &&
        mediaId.test(asset.id) &&
        typeof asset.name === "string" &&
        typeof asset.relativePath === "string" &&
        ["image", "video", "audio"].includes(asset.kind) &&
        Number.isSafeInteger(asset.bytes) &&
        asset.bytes > 0 &&
        typeof asset.modifiedAt === "string",
    )
  );
}

function validMediaDelivery(data: DesktopMediaDelivery, cap: number) {
  return (
    !!data &&
    typeof data.url === "string" &&
    /^\/__xuti-local-media\/[a-f0-9]{32}$/u.test(data.url) &&
    typeof data.name === "string" &&
    typeof data.mime === "string" &&
    /^(?:image|audio|video)\/[a-z\d.+-]+$/iu.test(data.mime) &&
    Number.isSafeInteger(data.bytes) &&
    data.bytes > 0 &&
    data.bytes <= cap
  );
}

function requestDesktopMedia<T>(
  request: Record<string, unknown>,
  valid: (value: T) => boolean,
  signal?: AbortSignal,
) {
  const bridge = canIndexLocalMedia() ? window.chrome?.webview : undefined;
  if (!bridge)
    return Promise.reject(
      new Error("请更新小序 Windows 客户端后使用本机素材索引"),
    );
  return requestDesktopBridge<T>(
    bridge,
    request,
    {
      timeout: 120000,
      timeoutMessage: "本机素材处理超时，请缩小目录范围或重试",
      failureMessage: "本机素材处理失败",
      valid,
    },
    signal,
  );
}

export function openLocalMediaIndex(signal?: AbortSignal) {
  return requestDesktopMedia<DesktopMediaIndexPage | null>(
    { action: "media-index-open" },
    (data) => data === null || validMediaPage(data),
    signal,
  );
}

export function loadLocalMediaIndex(
  indexId: string,
  offset: number,
  search = "",
  signal?: AbortSignal,
) {
  return requestDesktopMedia<DesktopMediaIndexPage>(
    {
      action: "media-index-page",
      indexId,
      offset,
      search: search.trim().slice(0, 128),
    },
    validMediaPage,
    signal,
  );
}

async function readDesktopDelivery(
  delivery: DesktopMediaDelivery,
  signal?: AbortSignal,
) {
  // This opaque same-origin route is intercepted by the workspace WebView.
  const response = await fetch(delivery.url, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal,
  });
  if (
    !response.ok ||
    response.headers.get("content-type") !== delivery.mime ||
    Number(response.headers.get("content-length")) !== delivery.bytes
  )
    throw new Error("本机素材已失效，请重新选用");
  const blob = await response.blob();
  if (blob.size !== delivery.bytes)
    throw new Error("本机素材读取不完整，请重试");
  return blob;
}

export async function previewLocalMedia(
  indexId: string,
  assetId: string,
  startSeconds = 0,
  signal?: AbortSignal,
) {
  const delivery = await requestDesktopMedia<DesktopMediaDelivery>(
    {
      action: "media-index-preview",
      indexId,
      assetId,
      startSeconds: Math.floor(startSeconds),
    },
    (data) => validMediaDelivery(data, localMediaPreviewBytes),
    signal,
  );
  const blob = await readDesktopDelivery(delivery, signal);
  return { url: URL.createObjectURL(blob), mime: delivery.mime };
}

async function selectLocalMediaFile(
  request: Record<string, unknown>,
  maxBytes: number,
  signal?: AbortSignal,
) {
  const cap = Math.min(Math.floor(maxBytes), localMediaBytes);
  if (!Number.isSafeInteger(cap) || cap <= 0)
    throw new Error("文件上传大小限制无效");
  const delivery = await requestDesktopMedia<DesktopMediaDelivery | null>(
    { ...request, maxBytes: cap },
    (data) => data === null || validMediaDelivery(data, cap),
    signal,
  );
  if (delivery === null) return null;
  return new File(
    [await readDesktopDelivery(delivery, signal)],
    delivery.name,
    { type: delivery.mime },
  );
}

export function readLocalMediaFile(
  indexId: string,
  assetId: string,
  maxBytes: number,
  signal?: AbortSignal,
) {
  return selectLocalMediaFile(
    { action: "media-index-file", indexId, assetId },
    maxBytes,
    signal,
  );
}

export function prepareLocalMediaExcerpt(
  indexId: string,
  assetId: string,
  startSeconds: number,
  maxBytes: number,
  signal?: AbortSignal,
) {
  return selectLocalMediaFile(
    {
      action: "media-index-excerpt",
      indexId,
      assetId,
      startSeconds: Math.floor(startSeconds),
    },
    maxBytes,
    signal,
  );
}

export type PickedLocalFolderResult = {
  canceled: boolean;
  path: string;
};

/** 在小序桌面端 WebView2 窗口内直调原生文件夹选择器（零网络延迟）。 */
export function pickLocalFolderViaBridge(
  signal?: AbortSignal,
): Promise<PickedLocalFolderResult> {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canPickLocalFolder() || !bridge) {
    return Promise.reject(
      new Error("请更新至最新版小序桌面端（1.5.2+）以一键选择本机文件夹"),
    );
  }
  return requestDesktopBridge<PickedLocalFolderResult>(
    bridge,
    { action: "pick-local-folder" },
    {
      timeout: 120000,
      timeoutMessage: "选择本机文件夹超时，请重试",
      failureMessage: "未能打开本机文件夹选择器",
      valid: (val): val is PickedLocalFolderResult =>
        typeof val === "object" &&
        val !== null &&
        typeof (val as PickedLocalFolderResult).canceled === "boolean" &&
        typeof (val as PickedLocalFolderResult).path === "string",
    },
    signal,
  );
}

/** 双通道选择本机文件夹：桌面端窗口内走原生桥接，外部浏览器走已连接在线桌面端远程置顶弹窗。 */
export async function pickDesktopLocalFolder(options: {
  apiCall: (
    path: string,
    method?: "GET" | "POST",
  ) => Promise<{ data: unknown }>;
  deviceId?: string;
  signal?: AbortSignal;
}): Promise<PickedLocalFolderResult> {
  if (canPickLocalFolder()) {
    return pickLocalFolderViaBridge(options.signal);
  }
  if (!options.deviceId) {
    throw new Error("未检测到在线的小序 Windows 桌面端");
  }
  const startResp = await options.apiCall(
    `/my-workspace/assistant/desktop/devices/${options.deviceId}/pick-folder`,
    "POST",
  );
  const requestId = (startResp.data as { requestId?: string } | undefined)
    ?.requestId;
  if (!requestId) {
    throw new Error("发起本机文件夹选择请求失败");
  }

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (options.signal?.aborted) {
      throw new Error("已取消选择文件夹");
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 700));
    const pollResp = await options.apiCall(
      `/my-workspace/assistant/desktop/devices/${options.deviceId}/pick-folder/${requestId}`,
      "GET",
    );
    const state = pollResp.data as
      | { status?: string; path?: string; error?: string }
      | undefined;
    if (!state?.status || state.status === "PENDING" || state.status === "OPENING") {
      continue;
    }
    if (state.status === "CANCELED") {
      return { canceled: true, path: "" };
    }
    if (state.status === "DONE" && state.path) {
      return { canceled: false, path: state.path };
    }
    throw new Error(state.error || "选择本机文件夹未完成");
  }
  throw new Error("等待桌面窗口选择文件夹超时，请确认桌面弹窗未被遮挡");
}

/** 将选中的本机文件夹绝对路径无损写入或替换进派单描述框，保留用户已有任务要求。 */
export function injectPickedLocalFolder(
  currentText: string,
  folderPath: string,
  emptyTemplate?: (dir: string) => string,
): string {
  const cleanedPath = folderPath.trim();
  if (!cleanedPath) return currentText;
  const trimmed = currentText.trim();
  if (!trimmed) {
    return emptyTemplate ? emptyTemplate(cleanedPath) : `${cleanedPath} `;
  }
  const existingWinPathRe = /[A-Za-z]:\\[^\n"'，。；,;）)]+/u;
  if (existingWinPathRe.test(currentText)) {
    return currentText.replace(existingWinPathRe, cleanedPath);
  }
  return `${trimmed}\n本机素材文件夹：${cleanedPath}`;
}

/** 格式化本机多核 CPU 与显卡硬件编码加速标签。 */
export function formatLocalAccelSummary(env?: {
  cpuCores?: number;
  hwEncoder?: string;
}): string {
  if (!env) return "本机多核/GPU 加速";
  const parts: string[] = [];
  if (typeof env.cpuCores === "number" && env.cpuCores > 1) {
    parts.push(`${Math.min(8, env.cpuCores)} 核并行修图`);
  }
  const enc = (env.hwEncoder || "").toLowerCase();
  if (enc === "h264_nvenc") parts.push("NVIDIA NVENC 显卡加速剪辑");
  else if (enc === "h264_qsv") parts.push("Intel QSV 硬件加速剪辑");
  else if (enc === "h264_amf") parts.push("AMD AMF 显卡加速剪辑");
  return parts.length ? parts.join(" · ") : "本机多核并行与硬件加速";
}

export type DesktopCopilotScreenContext = {
  hasWindow: boolean;
  app: string;
  title: string;
  elementCount: number;
  summary: string;
};

export function canUseDesktopCopilot() {
  return isDesktopClient() && window.xutiDesktop?.desktopCopilot === true;
}

export function canUseSkydiveHud() {
  return isDesktopClient() && window.xutiDesktop?.skydiveHud === true;
}

export function canUseSkydiveLiveHud() {
  return isDesktopClient() && window.xutiDesktop?.skydiveLiveHud === true;
}

/** 同步实况副驾实时语音/看屏状态至桌面端悬浮胶囊（旧客户端平滑回退至唤出悬浮条）。 */
export function syncSkydiveHudLiveState(payload: {
  active: boolean;
  phase?: string;
  windowTitle?: string;
  caption?: string;
  minimizeHost?: boolean;
  lyricsOnHome?: boolean;
}) {
  const bridge = window.chrome?.webview;
  if (!canUseSkydiveLiveHud() || !bridge) {
    if (payload.active && canUseSkydiveHud()) {
      return showSkydiveHud();
    }
    return Promise.resolve({ shown: false });
  }
  const lyricsOnHome =
    payload.lyricsOnHome ??
    (typeof document !== "undefined" &&
      document.querySelector('[data-home-live-lyrics="active"]') !== null);
  return requestDesktopBridge<{ shown?: boolean; liveActive?: boolean }>(
    bridge,
    {
      action: "copilot-hud-live-state",
      active: payload.active,
      ...(payload.phase ? { phase: payload.phase.slice(0, 32) } : {}),
      ...(payload.windowTitle !== undefined
        ? { windowTitle: payload.windowTitle.slice(0, 200) }
        : {}),
      ...(payload.caption !== undefined
        ? { caption: payload.caption.slice(0, 500) }
        : {}),
      ...(payload.minimizeHost !== undefined
        ? { minimizeHost: payload.minimizeHost }
        : {}),
      ...(lyricsOnHome ? { lyricsOnHome: true } : {}),
    },
    {
      timeout: 5000,
      timeoutMessage: "同步实况悬浮胶囊状态超时",
      failureMessage: "同步实况悬浮胶囊状态失败",
      valid: (v): v is { shown?: boolean; liveActive?: boolean } =>
        typeof v === "object" && v !== null,
    },
  );
}

/** 唤出并聚焦小序自研实况副驾置顶悬浮胶囊。 */
export function showSkydiveHud() {
  const bridge = window.chrome?.webview;
  if (!canUseSkydiveHud() || !bridge) {
    throw new Error("请更新至小序 Windows 桌面端 v1.21.0+ 后使用实况悬浮胶囊");
  }
  return requestDesktopBridge<{ shown?: boolean }>(
    bridge,
    { action: "copilot-hud-show" },
    {
      timeout: 5000,
      timeoutMessage: "打开实况悬浮胶囊超时",
      failureMessage: "打开实况悬浮胶囊失败",
      valid: (v): v is { shown?: boolean } => typeof v === "object" && v !== null,
    },
  );
}

/** 隐藏小序自研实况副驾悬浮胶囊。 */
export function hideSkydiveHud() {
  const bridge = window.chrome?.webview;
  if (!canUseSkydiveHud() || !bridge) return Promise.resolve({ hidden: true });
  return requestDesktopBridge<{ hidden?: boolean }>(
    bridge,
    { action: "copilot-hud-hide" },
    {
      timeout: 5000,
      timeoutMessage: "隐藏实况悬浮胶囊超时",
      failureMessage: "隐藏实况悬浮胶囊失败",
      valid: (v): v is { hidden?: boolean } => typeof v === "object" && v !== null,
    },
  );
}

export type SkydiveHudEvent = {
  kind: "voice" | "speak" | "new-task" | "answer";
  text?: string;
};

/** 监听来自桌面端实况悬浮胶囊的语音唤醒、播报、看屏答复同步与派单事件。 */
export function subscribeSkydiveHudEvent(handler: (ev: SkydiveHudEvent) => void) {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!bridge) return () => {};
  const listener = (event: MessageEvent) => {
    const raw = event.data as
      | {
          channel?: string;
          eventType?: string;
          kind?: string;
          text?: string;
        }
      | undefined;
    if (
      raw?.channel === "xuti-desktop" &&
      raw.eventType === "copilot-hud-event" &&
      (raw.kind === "voice" ||
        raw.kind === "speak" ||
        raw.kind === "new-task" ||
        raw.kind === "answer")
    ) {
      handler({ kind: raw.kind, text: raw.text });
    }
  };
  bridge.addEventListener("message", listener);
  return () => bridge.removeEventListener("message", listener);
}

/** 在当前屏幕弹出 3.5 秒鼠标穿透透明引导框预览（零键鼠输入）。 */
export function previewDesktopGuideOverlay(signal?: AbortSignal) {
  const bridge = window.chrome?.webview;
  if (!canUseDesktopCopilot() || !bridge) {
    throw new Error("请更新至小序 Windows 桌面端 v1.20.0+ 后体验透明引导浮层");
  }
  return requestDesktopBridge<{ shown?: boolean }>(
    bridge,
    { action: "copilot-guide-preview" },
    {
      timeout: 8000,
      timeoutMessage: "预览透明引导浮层超时",
      failureMessage: "预览透明引导浮层失败",
      valid: (v): v is { shown?: boolean } => typeof v === "object" && v !== null,
    },
    signal,
  );
}

/** 立即清除桌面上的透明引导浮层。 */
export function clearDesktopGuideOverlay() {
  const bridge = window.chrome?.webview;
  if (!canUseDesktopCopilot() || !bridge) return Promise.resolve({ cleared: true });
  return requestDesktopBridge<{ cleared?: boolean }>(
    bridge,
    { action: "copilot-guide-clear" },
    {
      timeout: 5000,
      timeoutMessage: "清除引导浮层超时",
      failureMessage: "清除引导浮层失败",
      valid: (v): v is { cleared?: boolean } => typeof v === "object" && v !== null,
    },
  );
}

/** 抓取当前外部窗口的脱敏上下文与 SoM 控件摘要。 */
export function captureDesktopCopilotContext(signal?: AbortSignal) {
  const bridge = window.chrome?.webview;
  if (!canUseDesktopCopilot() || !bridge) {
    throw new Error("请更新至小序 Windows 桌面端 v1.20.0+ 后使用屏幕上下文采集");
  }
  return requestDesktopBridge<DesktopCopilotScreenContext>(
    bridge,
    { action: "copilot-capture-context" },
    {
      timeout: 10000,
      timeoutMessage: "采集屏幕上下文超时",
      failureMessage: "采集屏幕上下文失败",
      valid: (v): v is DesktopCopilotScreenContext =>
        typeof v === "object" && v !== null && "hasWindow" in v,
    },
    signal,
  );
}

/** 监听桌面端全局语音看屏唤醒热键（Ctrl+Shift+Space）推送事件。 */
export function subscribeDesktopCopilotVoiceTrigger(
  handler: (payload: {
    shortcut?: string;
    inHud?: boolean;
    screenContext?: DesktopCopilotScreenContext;
  }) => void,
) {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!bridge) return () => {};
  const listener = (event: MessageEvent) => {
    const raw = event.data as
      | {
          channel?: string;
          eventType?: string;
          shortcut?: string;
          inHud?: boolean;
          screenContext?: DesktopCopilotScreenContext;
        }
      | undefined;
    if (
      raw?.channel === "xuti-desktop" &&
      raw.eventType === "copilot-voice-trigger"
    ) {
      handler({
        shortcut: raw.shortcut,
        inHud: Boolean(raw.inHud),
        screenContext: raw.screenContext,
      });
    }
  };
  bridge.addEventListener("message", listener);
  return () => bridge.removeEventListener("message", listener);
}

export type ChromeDevToolsMode = "standalone" | "autoconnect";

export type ChromeDevToolsStatus = {
  state: "idle" | "preparing" | "ready" | "error";
  stage: string;
  progress: number;
  error: string;
  ready: boolean;
  mode: ChromeDevToolsMode;
  mcpVersion: string;
  nodeVersion: string;
  chromeInstalled: boolean;
  chromeVersion: string;
  supportsAutoConnect: boolean;
};

export type ChromeDevToolsContentItem =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };

export type ChromeDevToolsCallResult = {
  isError: boolean;
  content: ChromeDevToolsContentItem[];
  mode: ChromeDevToolsMode;
};

/** 当前是否运行在内置官方 chrome-devtools-mcp 自动免配置引擎的桌面端（v1.22.9+）。 */
export function canUseChromeDevTools() {
  return isDesktopClient() && window.xutiDesktop?.chromeDevTools === true;
}

function requireChromeDevToolsBridge() {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseChromeDevTools() || !bridge) {
    throw new Error("请更新至小序 Windows 桌面端 v1.22.9+ 后使用原版 Chrome 眼睛与手");
  }
  return bridge;
}

function isValidChromeStatus(v: unknown): v is ChromeDevToolsStatus {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as ChromeDevToolsStatus).state === "string" &&
    typeof (v as ChromeDevToolsStatus).mode === "string"
  );
}

/** 读取本机原版 Chrome 与 MCP 引擎自动配置状态。 */
export function getChromeDevToolsStatus(signal?: AbortSignal) {
  const bridge = requireChromeDevToolsBridge();
  return requestDesktopBridge<ChromeDevToolsStatus>(
    bridge,
    { action: "chrome-devtools-status" },
    {
      timeout: 10000,
      timeoutMessage: "读取原版 Chrome 状态超时",
      failureMessage: "未能读取原版 Chrome 状态",
      valid: isValidChromeStatus,
    },
    signal,
  );
}

/** 触发重试自动下载并配置便携 Node.js 与 chrome-devtools-mcp。 */
export function retryChromeDevToolsSetup(signal?: AbortSignal) {
  const bridge = requireChromeDevToolsBridge();
  return requestDesktopBridge<ChromeDevToolsStatus>(
    bridge,
    { action: "chrome-devtools-retry" },
    {
      timeout: 15000,
      timeoutMessage: "发起原版 Chrome 自动配置超时",
      failureMessage: "未能重试自动配置",
      valid: isValidChromeStatus,
    },
    signal,
  );
}

/** 切换原版 Chrome 运行模式（standalone 独立干净 / autoconnect 直连日常 Chrome）。 */
export function setChromeDevToolsMode(
  mode: ChromeDevToolsMode,
  signal?: AbortSignal,
) {
  const bridge = requireChromeDevToolsBridge();
  return requestDesktopBridge<ChromeDevToolsStatus>(
    bridge,
    { action: "chrome-devtools-mode", mode },
    {
      timeout: 15000,
      timeoutMessage: "切换 Chrome 连接模式超时",
      failureMessage: "切换 Chrome 连接模式失败",
      valid: isValidChromeStatus,
    },
    signal,
  );
}

/** 重置并断开当前持久化的原版 Chrome MCP 会话。 */
export function resetChromeDevToolsSession(signal?: AbortSignal) {
  const bridge = requireChromeDevToolsBridge();
  return requestDesktopBridge<ChromeDevToolsStatus>(
    bridge,
    { action: "chrome-devtools-reset" },
    {
      timeout: 15000,
      timeoutMessage: "重置原版 Chrome 会话超时",
      failureMessage: "重置原版 Chrome 会话失败",
      valid: isValidChromeStatus,
    },
    signal,
  );
}

/** 调用桌面端白名单内的官方 chrome-devtools-mcp 工具。 */
export function callChromeDevToolsTool(
  tool: string,
  args: Record<string, unknown> = {},
  timeoutMs = 75000,
  signal?: AbortSignal,
) {
  const bridge = requireChromeDevToolsBridge();
  return requestDesktopBridge<ChromeDevToolsCallResult>(
    bridge,
    { action: "chrome-devtools-call", tool, args },
    {
      timeout: timeoutMs,
      timeoutMessage: `原版 Chrome 执行 ${tool} 超时，请稍后重试`,
      failureMessage: `原版 Chrome 执行 ${tool} 失败`,
      valid: (v): v is ChromeDevToolsCallResult =>
        typeof v === "object" &&
        v !== null &&
        Array.isArray((v as ChromeDevToolsCallResult).content),
    },
    signal,
  );
}

export type LivePerceptionStatus = {
  ocrReady: boolean;
  languageTag: string;
  dynamicWindowTracking: boolean;
  liveStreamBridge: boolean;
};

export type LiveStreamOcrToken = {
  id: number;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type LiveStreamFrame = {
  frameId?: string;
  hasWindow: boolean;
  busy?: boolean;
  app?: string;
  title?: string;
  width?: number;
  height?: number;
  jpegBase64?: string;
  byteLength?: number;
  somCount?: number;
  ocrTokens?: LiveStreamOcrToken[];
};

/** 当前桌面端是否支持本机实时 OCR + 1 FPS 帧流桥接（v1.24.0+）。 */
export function canUseLiveStreamBridge() {
  return isDesktopClient() && window.xutiDesktop?.liveStreamBridge === true;
}

/** 当前桌面端是否支持本机 L0 秒开白名单应用（v1.24.5+）。 */
export function canUseLiveQuickLaunch() {
  return isDesktopClient() && window.xutiDesktop?.liveQuickLaunch === true;
}

/** 当前桌面端是否支持任务创建后零轮询即时唤醒（v1.24.5+）。 */
export function canWakeDesktopTaskPoll() {
  return isDesktopClient() && window.xutiDesktop?.wakeTaskPoll === true;
}

/** 当前桌面端是否支持实况抓帧 includeOcr 开关（v1.24.5+，避免向旧版发送未知键）。 */
export function canToggleLiveFrameOcr() {
  return isDesktopClient() && window.xutiDesktop?.liveFrameOcrToggle === true;
}

/** 当前桌面端是否支持实况副驾直接操控（点击/输入/按键/滚动，v1.24.6+）。 */
export function canUseLiveDirectControl() {
  return isDesktopClient() && window.xutiDesktop?.liveDirectControl === true;
}

/** 当前桌面端是否支持实况坐标刻度网格、OCR+UIA targetText 精准吸附及物理效果核验（v1.24.7+）。 */
export function canUseLivePrecisionAssist() {
  return isDesktopClient() && window.xutiDesktop?.livePrecisionAssist === true;
}

export type LocalOfflineAsrStatus = {
  supported: boolean;
  engine: string;
  ready: boolean;
  loaded?: boolean;
  modelCached: boolean;
  downloading?: boolean;
  progressPercent?: number;
  error?: string;
};

export type LocalOfflineAsrResult = {
  text: string;
  rawText?: string;
  elapsedMs?: number;
  engine?: string;
};

/** 当前桌面端是否内置 SenseVoice-Small 本机离线高精度语音识别引擎（v1.25.2+）。 */
export function canUseLocalOfflineAsr() {
  return isDesktopClient() && window.xutiDesktop?.localOfflineAsr === true;
}

/** 查询本机离线高精度语音识别引擎缓存与加载状态。 */
export function getLocalOfflineAsrStatus(signal?: AbortSignal) {
  const bridge = window.chrome?.webview;
  if (!canUseLocalOfflineAsr() || !bridge) {
    throw new Error("当前环境未启用本机离线语音识别桥接");
  }
  return requestDesktopBridge<LocalOfflineAsrStatus>(
    bridge,
    { action: "local-asr-status" },
    {
      timeout: 6000,
      timeoutMessage: "读取本机离线语音状态超时",
      failureMessage: "读取本机离线语音状态失败",
      valid: (v): v is LocalOfflineAsrStatus =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as LocalOfflineAsrStatus).ready === "boolean",
    },
    signal,
  );
}

/** 调用本机 SenseVoice-Small INT8 离线识别 WAV 语音，并结合屏幕可见 OCR 按钮词表纠偏。 */
export function transcribeLocalOfflineAsr(
  audioBase64: string,
  screenHints?: string[],
  signal?: AbortSignal,
) {
  const bridge = window.chrome?.webview;
  if (!canUseLocalOfflineAsr() || !bridge) {
    throw new Error("当前环境未启用本机离线语音识别桥接");
  }
  const cleanHints = Array.isArray(screenHints)
    ? screenHints
        .map((h) => h.trim())
        .filter((h) => h.length >= 2 && h.length <= 24)
        .slice(0, 48)
    : undefined;
  return requestDesktopBridge<LocalOfflineAsrResult>(
    bridge,
    {
      action: "local-asr-transcribe",
      audio: audioBase64,
      ...(cleanHints && cleanHints.length > 0 ? { screenHints: cleanHints } : {}),
    },
    {
      // 首次自动下载约 230MB 模型预留充裕超时；模型已缓存时通常 150~400ms 返回
      timeout: 240_000,
      timeoutMessage: "本机离线语音识别超时，请重试",
      failureMessage: "本机离线语音识别未完成",
      valid: (v): v is LocalOfflineAsrResult =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as LocalOfflineAsrResult).text === "string",
    },
    signal,
  );
}

export type LiveLaunchAppResult = {
  launched: boolean;
  executed?: boolean;
  pending?: boolean;
  switched?: boolean;
  verifiedWindow?: boolean;
  verifiedForeground?: boolean;
  windowTitle?: string;
  note?: string;
  app: string;
  label: string;
};

export type LiveDirectActionPayload =
  | {
      kind: "click";
      x: number;
      y: number;
      button?: "left" | "double" | "right";
      targetText?: string;
      description: string;
    }
  | {
      kind: "type";
      text: string;
      x?: number;
      y?: number;
      pressEnter?: boolean;
      targetText?: string;
      description: string;
    }
  | {
      kind: "key";
      key: string;
      description: string;
    }
  | {
      kind: "scroll";
      x: number;
      y: number;
      direction: "up" | "down";
      amount?: number;
      description: string;
    };

export type LiveDirectActionResult = {
  executed: boolean;
  actionSent?: boolean;
  effectVerified?: boolean;
  likelyMissed?: boolean;
  targetNotFound?: boolean;
  snapped?: boolean;
  matchedLabel?: string;
  matchSource?: string;
  hitControl?: string;
  visualDiffPercent?: number;
  localDiffPercent?: number;
  windowTitleChanged?: boolean;
  foregroundChanged?: boolean;
  focusChanged?: boolean;
  textValueVerified?: boolean;
  kind: LiveDirectActionPayload["kind"];
  app?: string;
  windowTitle?: string;
  verifiedForeground?: boolean;
  x?: number;
  y?: number;
  charCount?: number;
  enterSent?: boolean;
  enterBlockedForChat?: boolean;
  key?: string;
  note?: string;
};

/** 通过本机受控白名单桥接直接打开或唤醒桌面应用并校验窗口（跳过云端队列与视觉模型）。 */
export function launchDesktopAppDirect(
  app: DesktopLaunchableApp,
  signal?: AbortSignal,
) {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLiveQuickLaunch() || !bridge) {
    return Promise.reject(new Error("当前桌面端版本不支持本机秒开应用"));
  }
  if (!desktopLaunchableApps.includes(app)) {
    return Promise.reject(new Error("不允许自动启动非白名单应用"));
  }
  return requestDesktopBridge<LiveLaunchAppResult>(
    bridge,
    { action: "live-launch-app", app },
    {
      timeout: 10000,
      timeoutMessage: "本机秒开应用超时",
      failureMessage: "未能在本机打开目标应用",
      valid: (v): v is LiveLaunchAppResult =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as LiveLaunchAppResult).launched === "boolean" &&
        typeof (v as LiveLaunchAppResult).label === "string",
    },
    signal,
  );
}

/** 通过本机受控直控桥接执行单步点击/输入/按键/滚动（严格保留安全守卫与聊天禁回车）。 */
export function executeLiveDesktopAction(
  payload: LiveDirectActionPayload & {frameId?:string},
  signal?: AbortSignal,
) {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLiveDirectControl() || !bridge) {
    return Promise.reject(new Error("请更新至小序桌面端 v1.24.6+ 后使用实况直接操控"));
  }
  const description = payload.description.trim().slice(0, 160);
  const hasPoint = payload.kind === "click" || payload.kind === "scroll" ||
    (payload.kind === "type" && (payload.x !== undefined || payload.y !== undefined));
  if (hasPoint && ![payload.x,payload.y].every(n=>typeof n==="number" && Number.isInteger(n) && n>=0 && n<=1000))
    return Promise.reject(new Error("坐标无效，请按最新画面重新定位。"));
  const precisionReady = canUseLivePrecisionAssist();
  let body: Record<string, unknown>;
  if (payload.kind === "click") {
    const cleanTarget = payload.targetText?.trim().slice(0, 80);
    body = {
      action: "live-desktop-action",
      kind: "click",
      x: Math.max(0, Math.min(1000, Math.round(payload.x))),
      y: Math.max(0, Math.min(1000, Math.round(payload.y))),
      button: payload.button || "left",
      ...(precisionReady && cleanTarget ? { targetText: cleanTarget } : {}),
      description,
    };
  } else if (payload.kind === "type") {
    const cleanTarget = payload.targetText?.trim().slice(0, 80);
    body = {
      action: "live-desktop-action",
      kind: "type",
      text: payload.text,
      ...(payload.x !== undefined && payload.y !== undefined
        ? {
            x: Math.max(0, Math.min(1000, Math.round(payload.x))),
            y: Math.max(0, Math.min(1000, Math.round(payload.y))),
          }
        : {}),
      ...(payload.pressEnter !== undefined
        ? { pressEnter: Boolean(payload.pressEnter) }
        : {}),
      ...(precisionReady && cleanTarget ? { targetText: cleanTarget } : {}),
      description,
    };
  } else if (payload.kind === "key") {
    body = {
      action: "live-desktop-action",
      kind: "key",
      key: payload.key,
      description,
    };
  } else {
    body = {
      action: "live-desktop-action",
      kind: "scroll",
      x: Math.max(0, Math.min(1000, Math.round(payload.x))),
      y: Math.max(0, Math.min(1000, Math.round(payload.y))),
      direction: payload.direction,
      amount: Math.max(1, Math.min(6, Math.round(payload.amount ?? 3))),
      description,
    };
  }
  if(window.xutiDesktop?.liveFrameBinding && (hasPoint || (payload.kind==="type" && payload.targetText))) {
    if(!payload.frameId) return Promise.reject(new Error("没有可核对的当前窗口画面，请刷新后重新定位。"));
    body.frameId = payload.frameId;
  }
  return requestDesktopBridge<LiveDirectActionResult>(
    bridge,
    body,
    {
      timeout: 15000,
      timeoutMessage: "实况直接操作超时",
      failureMessage: "未能执行实况直接操作",
      valid: (v): v is LiveDirectActionResult =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as LiveDirectActionResult).executed === "boolean" &&
        typeof (v as LiveDirectActionResult).kind === "string",
    },
    signal,
  );
}

/** 新任务入队后即时唤醒本机桌面端轮询（静默容错，旧版客户端直接跳过）。 */
export function wakeDesktopTaskPoll() {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canWakeDesktopTaskPoll() || !bridge) return;
  void requestDesktopBridge<{ woken: boolean }>(
    bridge,
    { action: "wake-task-poll" },
    {
      timeout: 3000,
      timeoutMessage: "唤醒本机任务轮询超时",
      failureMessage: "未能唤醒本机任务轮询",
      valid: (v): v is { woken: boolean } =>
        typeof v === "object" && v !== null && (v as { woken: boolean }).woken === true,
    },
  ).catch(() => {});
}

function requireLiveStreamBridge() {
  const bridge =
    typeof window !== "undefined" ? window.chrome?.webview : undefined;
  if (!canUseLiveStreamBridge() || !bridge) {
    throw new Error("请更新至小序 Windows 桌面端 v1.24.0+ 后使用本机实时感知与看屏帧流");
  }
  return bridge;
}

/** 读取本机 Windows 原生 OCR 就绪状态及语言包标签。 */
export function getLivePerceptionStatus(signal?: AbortSignal) {
  const bridge = requireLiveStreamBridge();
  return requestDesktopBridge<LivePerceptionStatus>(
    bridge,
    { action: "live-perception-status" },
    {
      timeout: 8000,
      timeoutMessage: "读取本机实时感知状态超时",
      failureMessage: "读取本机实时感知状态失败",
      valid: (v): v is LivePerceptionStatus =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as LivePerceptionStatus).ocrReady === "boolean",
    },
    signal,
  );
}

/** 抓取当前活动窗口一帧自适应体积 JPEG + 实时本机 OCR 文字块（includeOcr 仅在新版客户端生效）。 */
export function captureLiveStreamFrame(
  maxWidth = 960,
  maxBytes = 44000,
  signal?: AbortSignal,
  includeOcr?: boolean,
) {
  const bridge = requireLiveStreamBridge();
  const payload: Record<string, unknown> = {
    action: "live-stream-frame",
    maxWidth,
    maxBytes,
  };
  // 严格向后兼容：仅当桌面端显式声明支持 includeOcr 时才传递，避免旧版 v1.24.3/1.24.4 拒绝未知字段
  if (canToggleLiveFrameOcr() && typeof includeOcr === "boolean") {
    payload.includeOcr = includeOcr;
  }
  return requestDesktopBridge<LiveStreamFrame>(
    bridge,
    payload,
    {
      timeout: 8000,
      timeoutMessage: "读取实时窗口画面超时",
      failureMessage: "未能捕获实时窗口画面",
      valid: (v): v is LiveStreamFrame =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as LiveStreamFrame).hasWindow === "boolean",
    },
    signal,
  );
}

/** 在当前活动窗口上绘制透明穿透激光指点框（0..1000 归一化坐标，零键鼠操作）。 */
export function showLiveGuideHighlight(
  payload: {
    frameId?:string;
    x: number;
    y: number;
    w?: number;
    h?: number;
    label: string;
    stepHint?: string;
  },
  signal?: AbortSignal,
) {
  const bridge = requireLiveStreamBridge();
  return requestDesktopBridge<{ shown: boolean }>(
    bridge,
    {
      action: "live-guide-highlight",
      ...(payload.frameId && window.xutiDesktop?.liveFrameBinding ? {frameId:payload.frameId}:{}),
      x: Math.max(0, Math.min(1000, Math.round(payload.x))),
      y: Math.max(0, Math.min(1000, Math.round(payload.y))),
      ...(payload.w !== undefined
        ? { w: Math.max(10, Math.min(1000, Math.round(payload.w))) }
        : {}),
      ...(payload.h !== undefined
        ? { h: Math.max(10, Math.min(1000, Math.round(payload.h))) }
        : {}),
      label: payload.label.slice(0, 160),
      ...(payload.stepHint ? { stepHint: payload.stepHint.slice(0, 240) } : {}),
    },
    {
      timeout: 6000,
      timeoutMessage: "弹出实况激光指点框超时",
      failureMessage: "未能弹出实况激光指点框",
      valid: (v): v is { shown: boolean } =>
        typeof v === "object" && v !== null && (v as { shown: boolean }).shown === true,
    },
    signal,
  );
}
