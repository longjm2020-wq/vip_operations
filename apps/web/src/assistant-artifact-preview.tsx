import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { App, Button, Spin, Tabs, Tag } from "antd";
import {
  AppstoreOutlined,
  CloseOutlined,
  CodeOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExportOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FileZipOutlined,
  FolderOutlined,
  GlobalOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SoundOutlined,
  ToolOutlined,
  VideoCameraOutlined,
  WarningOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from "@ant-design/icons";
import type { AgentFile } from "../../../packages/contracts/src/assistant-agent";
import { api } from "./api";
import { agentContentUrl } from "./assistant-agent-panel";
import {
  analyzeAgentArtifact,
  artifactPreviewKindLabels,
  buildAgentArtifactFrame,
  buildStandaloneSafeHtml,
  classifyArtifactPreviewKind,
  maxAgentArtifactPreviewBytes,
  type ArtifactPreviewKind,
} from "./assistant-artifact-document";
import "./assistant-artifact-preview.css";

const sizeError = "文件超过在线源码预览大小限制，可直接下载原文件。";
const requestTimeoutMs = 20_000;

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function kindIcon(kind: ArtifactPreviewKind) {
  switch (kind) {
    case "html":
    case "svg":
      return <CodeOutlined aria-hidden />;
    case "image":
      return <FileImageOutlined aria-hidden />;
    case "video":
      return <VideoCameraOutlined aria-hidden />;
    case "audio":
      return <SoundOutlined aria-hidden />;
    case "pdf":
      return <FilePdfOutlined aria-hidden />;
    case "spreadsheet":
      return <FileExcelOutlined aria-hidden />;
    case "document":
      return <FileTextOutlined aria-hidden />;
    case "archive":
      return <FileZipOutlined aria-hidden />;
    case "software":
      return <AppstoreOutlined aria-hidden />;
    default:
      return <FileOutlined aria-hidden />;
  }
}

async function loadMarkupArtifact(url: string, mime: string, signal: AbortSignal) {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  if (!response.ok || !response.body) throw Error("无法读取文件，请重试。");
  if (
    Number(response.headers.get("content-length")) >
    maxAgentArtifactPreviewBytes
  ) {
    await response.body.cancel().catch(() => undefined);
    throw Error(sizeError);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let source = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxAgentArtifactPreviewBytes) throw Error(sizeError);
      source += decoder.decode(value, { stream: true });
    }
    return analyzeAgentArtifact(source + decoder.decode(), mime);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function animatedSvgRoots(document: Document) {
  return Array.from(
    Document.prototype.querySelectorAll.call(document, "svg:not(svg svg)"),
  ).filter(
    (svg): svg is SVGSVGElement =>
      svg.namespaceURI === "http://www.w3.org/2000/svg" &&
      Boolean(
        svg.querySelector("animate, animateMotion, animateTransform, set"),
      ),
  );
}

type SandboxRuntimeError = {
  kind: string;
  message: string;
  lineno?: number;
  colno?: number;
  stack?: string;
};

type SandboxHealthSummary = {
  stage: string;
  hasCanvas: boolean;
  canvasCount: number;
  allCanvasesBlank: boolean;
  errorCount: number;
  canvases: Array<{
    width: number;
    height: number;
    dominantRatio: number;
    uniqueColorBuckets: number;
    isBlankSuspected: boolean;
  }>;
};

function ArtifactFrame({
  name,
  html,
  sandboxMode,
  bridgeToken,
  reloadKey,
  onRequestRepair,
}: {
  name: string;
  html: string;
  sandboxMode: "interactive" | "static";
  bridgeToken: string;
  reloadKey: number;
  onRequestRepair?: (prompt: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const suspended = useRef<{
    css: Animation[];
    svg: SVGSVGElement[];
  } | null>(null);
  const [hasAnimation, setHasAnimation] = useState(false);
  const [paused, setPaused] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState<
    "starting" | "ready" | "error" | "blank_suspected"
  >(sandboxMode === "interactive" ? "starting" : "ready");
  const [runtimeErrors, setRuntimeErrors] = useState<SandboxRuntimeError[]>([]);
  const [healthSummary, setHealthSummary] = useState<SandboxHealthSummary>();

  useEffect(() => {
    if (sandboxMode !== "interactive") {
      setRuntimeStatus("ready");
      setRuntimeErrors([]);
      setHealthSummary(undefined);
      return;
    }
    setRuntimeStatus("starting");
    setRuntimeErrors([]);
    setHealthSummary(undefined);

    let connected = false;
    const timeoutId = window.setTimeout(() => {
      if (!connected) {
        setRuntimeStatus((prev) => (prev === "starting" ? "ready" : prev));
      }
    }, 2500);

    const handleMessage = (event: MessageEvent) => {
      // 核心安全边界：仅接收当前预览 iframe 实例且携带精确会话令牌的消息
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const data = event.data as
        | {
            channel?: string;
            token?: string;
            type?: string;
            payload?: unknown;
          }
        | undefined;
      if (
        !data ||
        data.channel !== "xuti-artifact-sandbox" ||
        data.token !== bridgeToken
      ) {
        return;
      }

      if (data.type === "BRIDGE_READY") {
        connected = true;
        window.clearTimeout(timeoutId);
        setRuntimeStatus((prev) => (prev === "starting" ? "ready" : prev));
      } else if (data.type === "RUNTIME_ERROR") {
        connected = true;
        window.clearTimeout(timeoutId);
        const err = (data.payload || {}) as SandboxRuntimeError;
        setRuntimeErrors((prev) =>
          prev.length >= 10
            ? prev
            : [
                ...prev,
                {
                  kind: String(err.kind || "runtime_error"),
                  message: String(err.message || "脚本运行异常"),
                  lineno: err.lineno,
                  colno: err.colno,
                  stack: err.stack,
                },
              ],
        );
        setRuntimeStatus("error");
      } else if (data.type === "HEALTH_PROBE") {
        connected = true;
        window.clearTimeout(timeoutId);
        const summary = data.payload as SandboxHealthSummary;
        setHealthSummary(summary);
        setRuntimeStatus((prev) => {
          if (prev === "error") return prev;
          if (summary.stage === "settled" && summary.allCanvasesBlank) {
            return "blank_suspected";
          }
          return "ready";
        });
      } else if (data.type === "CANVAS_BLANK_SUSPECTED") {
        connected = true;
        window.clearTimeout(timeoutId);
        const summary = data.payload as SandboxHealthSummary;
        setHealthSummary(summary);
        setRuntimeStatus((prev) => (prev === "error" ? prev : "blank_suspected"));
      }
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.clearTimeout(timeoutId);
      window.removeEventListener("message", handleMessage);
    };
  }, [sandboxMode, bridgeToken, reloadKey]);

  function focusInteractiveFrame() {
    if (!frame.current?.contentWindow) return;
    frame.current.focus();
    if (sandboxMode === "interactive") {
      frame.current.contentWindow.postMessage(
        {
          channel: "xuti-artifact-host",
          token: bridgeToken,
          type: "FOCUS_SANDBOX",
        },
        "*",
      );
    }
  }

  function triggerAutoRepair() {
    if (!onRequestRepair) return;
    const errorLines = runtimeErrors.slice(0, 3).map((item, idx) => {
      const loc = item.lineno ? `（第 ${item.lineno} 行）` : "";
      return `${idx + 1}. [${item.kind}] ${item.message}${loc}`;
    });
    const canvasInfo = healthSummary?.canvases?.[0]
      ? `画布探测：${healthSummary.canvases[0].width}x${healthSummary.canvases[0].height}，主色占比 ${(healthSummary.canvases[0].dominantRatio * 100).toFixed(1)}%，有效色彩桶 ${healthSummary.canvases[0].uniqueColorBuckets} 个。`
      : "";
    const reason =
      runtimeStatus === "blank_suspected"
        ? `右侧沙箱预览探测到「${name}」的画布呈空白/纯色无画面状态。${canvasInfo}`
        : `右侧沙箱预览运行「${name}」时捕获到脚本异常：\n${errorLines.join("\n")}`;
    const prompt = `${reason}\n请彻底修复代码并重新调用 create_document（format="html"）交付完整、首帧有生动画面、零外部依赖、零运行报错且可立即交互游玩的新版本。`;
    onRequestRepair(prompt);
  }

  function toggleMotion() {
    if (sandboxMode !== "static") return;
    if (suspended.current) {
      suspended.current.css.forEach((animation) => animation.play());
      suspended.current.svg.forEach((svg) => svg.unpauseAnimations());
      suspended.current = null;
      setPaused(false);
      return;
    }

    const document = frame.current?.contentDocument;
    if (!document) return;
    const css = Document.prototype.getAnimations
      .call(document)
      .filter((animation) => animation.playState === "running");
    const svg = animatedSvgRoots(document).filter(
      (element) => !element.animationsPaused(),
    );
    css.forEach((animation) => animation.pause());
    svg.forEach((element) => element.pauseAnimations());
    suspended.current = { css, svg };
    setPaused(true);
  }

  const showDiagnosticBanner =
    sandboxMode === "interactive" &&
    (runtimeStatus === "error" || runtimeStatus === "blank_suspected");

  return (
    <>
      {showDiagnosticBanner && (
        <div className="assistant-artifact-diagnostic" role="alert">
          <div className="assistant-artifact-diagnostic-text">
            <WarningOutlined />
            <span>
              {runtimeStatus === "error"
                ? `捕获到 ${runtimeErrors.length} 条运行异常：${runtimeErrors[0]?.message || "脚本执行失败"}`
                : "探测到画布疑似空白或纯色无画面，建议重新生成修复。"}
            </span>
          </div>
          {onRequestRepair && (
            <Button
              size="small"
              type="primary"
              danger
              icon={<ToolOutlined />}
              onClick={triggerAutoRepair}
            >
              让小序修复
            </Button>
          )}
        </div>
      )}
      <iframe
        key={`${sandboxMode}-${bridgeToken}-${reloadKey}`}
        ref={frame}
        className="assistant-artifact-frame"
        // 交互模式采用不透明源强隔离（allow-scripts 严禁叠加 allow-same-origin），静态模式禁用脚本
        sandbox={
          sandboxMode === "interactive"
            ? "allow-scripts allow-pointer-lock allow-forms allow-modals"
            : "allow-same-origin"
        }
        allow={sandboxMode === "interactive" ? "autoplay" : undefined}
        referrerPolicy="no-referrer"
        title={`${name} 的预览`}
        srcDoc={html}
        onLoad={() => {
          if (sandboxMode === "static") {
            const doc = frame.current?.contentDocument;
            setHasAnimation(
              Boolean(
                doc &&
                  (Document.prototype.getAnimations.call(doc).length ||
                    animatedSvgRoots(doc).length),
              ),
            );
          } else {
            setHasAnimation(false);
          }
        }}
      />
      <div className="assistant-artifact-footer">
        <small role={sandboxMode === "interactive" ? "status" : undefined}>
          {sandboxMode === "static"
            ? "安全沙箱渲染，仅使用文件内资源。"
            : runtimeStatus === "ready"
              ? healthSummary?.hasCanvas && !healthSummary.allCanvasesBlank
                ? "交互在独立安全沙箱中运行（零外网隔离 · 首帧画面已核验）。"
                : "交互在独立安全沙箱中安全运行（零外网隔离）。"
              : runtimeStatus === "error"
                ? "检测到运行异常，可点击上方按钮让小序自动修复或查看源码。"
                : runtimeStatus === "blank_suspected"
                  ? "画布疑似无画面输出，可点击上方按钮让小序修复。"
                  : "正在启动独立交互沙箱…"}
        </small>
        <div className="assistant-artifact-footer-actions">
          {sandboxMode === "interactive" && (
            <Button
              size="small"
              type="text"
              onClick={focusInteractiveFrame}
              title="让游戏画布获取键盘焦点"
            >
              聚焦按键
            </Button>
          )}
          {hasAnimation && sandboxMode === "static" && (
            <Button
              size="small"
              type="text"
              icon={paused ? <PlayCircleOutlined /> : <PauseOutlined />}
              onClick={toggleMotion}
            >
              {paused ? "继续动画" : "暂停动画"}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

type StructuredPreviewPayload =
  | {
      kind: "spreadsheet";
      sha256: string;
      sheets: { name: string; rows: string[][] }[];
    }
  | {
      kind: "archive";
      sha256: string;
      totalEntries: number;
      entries: { path: string; dir: boolean; date: string | null }[];
    }
  | {
      kind: "document";
      sha256: string;
      text: string;
      truncated?: boolean;
    }
  | {
      kind: "binary";
      sha256: string;
    };

export type ArtifactInlineSource = {
  kind: "html" | "svg";
  code: string;
};

type PreviewProps = {
  file: AgentFile;
  inlineSource?: ArtifactInlineSource;
  onClose: () => void;
  onSwitchToBrowser?: () => void;
  onRequestRepair?: (repairPrompt: string) => void;
  collapseTools?: ReactNode;
};

type ArtifactState =
  | { status: "ready"; artifact: ReturnType<typeof analyzeAgentArtifact> }
  | { status: "error"; message: string };

/**
 * 工作台右侧全格式交付物预览面板：
 * 覆盖 HTML/SVG 成品页、图片、视频、音频、PDF、Excel/CSV 表格、Word/PPT/文本、压缩包目录树及软件安装包校验预览。
 */
export function AssistantArtifactPreview({
  file,
  inlineSource,
  onClose,
  onSwitchToBrowser,
  onRequestRepair,
  collapseTools,
}: PreviewProps) {
  const { message } = App.useApp();
  const isInline = Boolean(inlineSource);
  const kind = inlineSource
    ? inlineSource.kind
    : classifyArtifactPreviewKind(file);
  const isMarkup = kind === "html" || kind === "svg";
  const needsBackendPreview =
    !isInline &&
    (kind === "spreadsheet" ||
      kind === "document" ||
      kind === "archive" ||
      kind === "software" ||
      kind === "binary");

  const contentUrl = isInline ? "" : agentContentUrl(file.id);
  const inlineBlobUrl = useMemo(() => {
    if (!inlineSource) return "";
    const blob = new Blob([inlineSource.code], {
      type:
        inlineSource.kind === "svg"
          ? "image/svg+xml;charset=utf-8"
          : "text/html;charset=utf-8",
    });
    return URL.createObjectURL(blob);
  }, [inlineSource]);

  useEffect(() => {
    return () => {
      if (inlineBlobUrl) URL.revokeObjectURL(inlineBlobUrl);
    };
  }, [inlineBlobUrl]);

  const downloadUrl = isInline ? inlineBlobUrl : contentUrl;
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const [attempt, setAttempt] = useState(0);
  const [frameReloadKey, setFrameReloadKey] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [markupState, setMarkupState] = useState<ArtifactState>();
  const [structuredState, setStructuredState] = useState<
    | { status: "loading" }
    | { status: "ready"; data: StructuredPreviewPayload }
    | { status: "error"; message: string }
  >();

  // HTML / SVG 源码载入
  useEffect(() => {
    if (!isMarkup) return;
    if (inlineSource) {
      setMarkupState({
        status: "ready",
        artifact: analyzeAgentArtifact(
          inlineSource.code,
          inlineSource.kind === "svg" ? "image/svg+xml" : "text/html",
        ),
      });
      return;
    }
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      request.abort();
      setMarkupState({ status: "error", message: "读取文件超时，请重试。" });
    }, requestTimeoutMs);
    void loadMarkupArtifact(contentUrl, file.mime, request.signal)
      .then(
        (artifact) => {
          if (!request.signal.aborted) {
            setMarkupState({ status: "ready", artifact });
          }
        },
        (error: unknown) => {
          if (!request.signal.aborted) {
            setMarkupState({
              status: "error",
              message:
                error instanceof Error && error.message === sizeError
                  ? sizeError
                  : "无法读取文件，请重试。",
            });
          }
        },
      )
      .finally(() => window.clearTimeout(timer));
    return () => {
      window.clearTimeout(timer);
      request.abort();
    };
  }, [isMarkup, inlineSource, contentUrl, file.mime, attempt]);

  // 文档 / 电子表格 / 压缩包 / 软件安装包通过只读预览接口加载结构化数据
  useEffect(() => {
    if (!needsBackendPreview) return;
    let active = true;
    setStructuredState({ status: "loading" });
    void api(`/my-workspace/assistant/files/${encodeURIComponent(file.id)}/preview`)
      .then(
        (res) => {
          if (active && res?.data) {
            setStructuredState({
              status: "ready",
              data: res.data as StructuredPreviewPayload,
            });
          }
        },
        (err: unknown) => {
          if (active) {
            setStructuredState({
              status: "error",
              message:
                err instanceof Error ? err.message : "无法读取文件预览信息。",
            });
          }
        },
      );
    return () => {
      active = false;
    };
  }, [needsBackendPreview, file.id, attempt]);

  const artifact =
    markupState?.status === "ready" ? markupState.artifact : undefined;
  const markupFrame = useMemo(
    () => (artifact ? buildAgentArtifactFrame(artifact) : undefined),
    [artifact],
  );

  const copyText = async (text: string, label = "内容") => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(`已复制${label}`);
    } catch {
      message.error("复制失败，请手动选中复制");
    }
  };

  const openStandaloneWindow = () => {
    if (!artifact) return;
    const safeHtml =
      artifact.kind === "svg"
        ? buildStandaloneSafeHtml(
            `<!doctype html><html><head><title>${file.name}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;}svg{max-width:100vw;max-height:100vh;}</style></head><body>${artifact.code}</body></html>`,
          )
        : buildStandaloneSafeHtml(artifact.code);
    const blob = new Blob([safeHtml], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, "_blank", "noopener,noreferrer");
    if (!win) {
      message.warning("浏览器拦截了新窗口弹出，请允许弹窗或下载原文件打开");
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <section
      className="assistant-artifact-preview"
      aria-label={`右侧交付物预览：${file.name}`}
    >
      <header className="assistant-artifact-toolbar">
        <div className="assistant-artifact-file-title">
          {kindIcon(kind)}
          <h3 title={file.name}>{file.name}</h3>
          <Tag className="assistant-artifact-kind-tag">
            {artifactPreviewKindLabels[kind]}
          </Tag>
        </div>
        <div className="assistant-artifact-actions">
          {onSwitchToBrowser && (
            <Button
              size="small"
              type="text"
              icon={<GlobalOutlined />}
              title="切回内置浏览器"
              onClick={onSwitchToBrowser}
            >
              浏览器
            </Button>
          )}
          {isMarkup && artifact && (
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined />}
              title="复制源代码"
              onClick={() => void copyText(artifact.code, "源代码")}
            />
          )}
          {downloadUrl && (
            <Button
              size="small"
              type="text"
              href={downloadUrl}
              download={file.name}
              icon={<DownloadOutlined />}
              aria-label="下载原文件"
              title="下载原文件"
            />
          )}
          <Button
            size="small"
            type="text"
            icon={<CloseOutlined />}
            aria-label="关闭预览"
            title="关闭预览"
            onClick={onClose}
          />
          {collapseTools}
        </div>
      </header>

      {/* 1. HTML / SVG 成品渲染与源码切换 */}
      {isMarkup && (
        <>
          {markupFrame && (
            <div
              className="assistant-artifact-modes"
              role="group"
              aria-label="文件查看方式"
            >
              <Button
                size="small"
                type={mode === "preview" ? "primary" : "text"}
                onClick={() => setMode("preview")}
              >
                效果预览
              </Button>
              <Button
                size="small"
                type={mode === "source" ? "primary" : "text"}
                onClick={() => setMode("source")}
              >
                查看源码
              </Button>
              {mode === "preview" && markupFrame.mode === "interactive" && (
                <>
                  <Button
                    size="small"
                    type="text"
                    icon={<ReloadOutlined />}
                    title="重载沙箱"
                    onClick={() => setFrameReloadKey((n) => n + 1)}
                  >
                    重载
                  </Button>
                  <Button
                    size="small"
                    type="text"
                    icon={<ExportOutlined />}
                    title="在独立安全新窗口中大屏运行"
                    onClick={openStandaloneWindow}
                  >
                    新窗口运行
                  </Button>
                </>
              )}
              <span className="assistant-artifact-size-hint">
                {formatBytes(file.size)}
              </span>
            </div>
          )}
          {!markupState ? (
            <div className="assistant-artifact-status" role="status">
              <Spin size="small" />
              <span>正在载入可视化预览…</span>
            </div>
          ) : markupState.status === "error" ? (
            <div className="assistant-artifact-status" role="alert">
              <span>{markupState.message}</span>
              <Button size="small" onClick={() => setAttempt((n) => n + 1)}>
                重试
              </Button>
            </div>
          ) : mode === "preview" && markupFrame ? (
            <ArtifactFrame
              name={file.name}
              html={markupFrame.html}
              sandboxMode={markupFrame.mode}
              bridgeToken={markupFrame.bridgeToken}
              reloadKey={frameReloadKey}
              onRequestRepair={onRequestRepair}
            />
          ) : (
            <pre className="assistant-artifact-code" tabIndex={0}>
              <code>{artifact?.code}</code>
            </pre>
          )}
        </>
      )}

      {/* 2. 图片高清预览与缩放 */}
      {kind === "image" && (
        <>
          <div className="assistant-artifact-modes">
            <Button
              size="small"
              type="text"
              icon={<ZoomOutOutlined />}
              onClick={() => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))}
            >
              缩小
            </Button>
            <Button size="small" type="text" onClick={() => setZoom(1)}>
              {Math.round(zoom * 100)}%
            </Button>
            <Button
              size="small"
              type="text"
              icon={<ZoomInOutlined />}
              onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
            >
              放大
            </Button>
            <span className="assistant-artifact-size-hint">
              {formatBytes(file.size)}
            </span>
          </div>
          <div className="assistant-artifact-media-stage">
            <img
              src={contentUrl}
              alt={file.name}
              className="assistant-artifact-image"
              style={{ transform: `scale(${zoom})` }}
            />
          </div>
          <div className="assistant-artifact-footer">
            <small>{file.note || "高清图片原件预览，可随时缩放或下载。"}</small>
          </div>
        </>
      )}

      {/* 3. 视频播放器 */}
      {kind === "video" && (
        <>
          <div className="assistant-artifact-media-stage">
            <video
              src={contentUrl}
              controls
              playsInline
              preload="metadata"
              className="assistant-artifact-video"
              aria-label={file.name}
            />
          </div>
          <div className="assistant-artifact-footer">
            <small>
              {file.duration
                ? `时长约 ${Math.round(file.duration)} 秒 · `
                : ""}
              {formatBytes(file.size)}
            </small>
          </div>
        </>
      )}

      {/* 4. 音频播放器 */}
      {kind === "audio" && (
        <div className="assistant-artifact-audio-stage">
          <div className="assistant-artifact-audio-card">
            <div className="assistant-artifact-audio-icon">
              <SoundOutlined />
            </div>
            <strong className="assistant-artifact-audio-title">{file.name}</strong>
            <small className="assistant-artifact-audio-meta">
              {file.duration
                ? `时长约 ${Math.round(file.duration)} 秒 · `
                : ""}
              {formatBytes(file.size)} · {file.mime}
            </small>
            <audio
              src={contentUrl}
              controls
              preload="metadata"
              className="assistant-artifact-audio-player"
              aria-label={file.name}
            />
          </div>
        </div>
      )}

      {/* 5. PDF 内嵌阅读 */}
      {kind === "pdf" && (
        <>
          <div className="assistant-artifact-modes">
            <Button
              size="small"
              type="text"
              icon={<ExportOutlined />}
              href={contentUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              新窗口打开 PDF
            </Button>
            <span className="assistant-artifact-size-hint">
              {formatBytes(file.size)}
            </span>
          </div>
          <iframe
            src={contentUrl}
            title={file.name}
            className="assistant-artifact-frame"
          />
          <div className="assistant-artifact-footer">
            <small>{file.note || "PDF 原文档在线阅读。"}</small>
          </div>
        </>
      )}

      {/* 6. 电子表格 / 文档 / 压缩包 / 软件安装包结构化预览 */}
      {needsBackendPreview && (
        <>
          {!structuredState || structuredState.status === "loading" ? (
            <div className="assistant-artifact-status" role="status">
              <Spin size="small" />
              <span>正在解析文件内容…</span>
            </div>
          ) : structuredState.status === "error" ? (
            <div className="assistant-artifact-status" role="alert">
              <span>{structuredState.message}</span>
              <Button size="small" onClick={() => setAttempt((n) => n + 1)}>
                重试
              </Button>
            </div>
          ) : structuredState.data.kind === "spreadsheet" ? (
            <div className="assistant-artifact-sheet-wrap">
              <Tabs
                size="small"
                className="assistant-artifact-sheet-tabs"
                items={structuredState.data.sheets.map((sheet, idx) => ({
                  key: `${idx}-${sheet.name}`,
                  label: sheet.name,
                  children: (
                    <div className="assistant-artifact-table-scroll">
                      {sheet.rows.length ? (
                        <table className="assistant-artifact-table">
                          <thead>
                            <tr>
                              {sheet.rows[0].map((cell, cIdx) => (
                                <th key={cIdx}>{cell || `列 ${cIdx + 1}`}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {sheet.rows.slice(1).map((row, rIdx) => (
                              <tr key={rIdx}>
                                {sheet.rows[0].map((_, cIdx) => (
                                  <td key={cIdx}>{row[cIdx] ?? ""}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <div className="assistant-artifact-empty">工作表为空</div>
                      )}
                    </div>
                  ),
                }))}
              />
              <div className="assistant-artifact-footer">
                <small>
                  展示每个工作表前 200 行 · {formatBytes(file.size)}
                </small>
              </div>
            </div>
          ) : structuredState.data.kind === "archive" ? (
            <div className="assistant-artifact-archive-wrap">
              <div className="assistant-artifact-info-bar">
                <span>
                  <FileZipOutlined /> 共 {structuredState.data.totalEntries} 项
                  {structuredState.data.totalEntries > 300 ? "（展示前 300 项）" : ""}
                </span>
                <span>{formatBytes(file.size)}</span>
              </div>
              <div className="assistant-artifact-archive-list">
                {structuredState.data.entries.length ? (
                  structuredState.data.entries.map((entry) => (
                    <div
                      key={entry.path}
                      className="assistant-artifact-archive-row"
                    >
                      {entry.dir ? <FolderOutlined /> : <FileOutlined />}
                      <span className="assistant-artifact-archive-path">
                        {entry.path}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="assistant-artifact-empty">
                    该压缩格式暂不支持在线展开目录，请点击右上角下载本地解压查看。
                  </div>
                )}
              </div>
              <div className="assistant-artifact-footer">
                <small title={structuredState.data.sha256}>
                  SHA-256: {structuredState.data.sha256.slice(0, 16)}…
                </small>
                <Button
                  size="small"
                  type="text"
                  icon={<CopyOutlined />}
                  onClick={() =>
                    void copyText(structuredState.data.sha256, "SHA-256 校验值")
                  }
                >
                  复制校验值
                </Button>
              </div>
            </div>
          ) : structuredState.data.kind === "document" ? (
            <>
              <div className="assistant-artifact-modes">
                <Button
                  size="small"
                  type="text"
                  icon={<CopyOutlined />}
                  onClick={() =>
                    void copyText(
                      structuredState.data.kind === "document"
                        ? structuredState.data.text
                        : "",
                      "文档正文",
                    )
                  }
                >
                  复制正文
                </Button>
                <span className="assistant-artifact-size-hint">
                  {formatBytes(file.size)}
                </span>
              </div>
              <div className="assistant-artifact-doc-body" tabIndex={0}>
                {structuredState.data.text || "该文档未提取到纯文本正文，请下载原文件查看。"}
              </div>
              <div className="assistant-artifact-footer">
                <small>
                  {structuredState.data.truncated
                    ? "已展示前 100,000 字，完整排版请下载原文件。"
                    : file.note || "文档正文在线预览。"}
                </small>
              </div>
            </>
          ) : (
            /* 软件安装包 / 二进制安全交付校验卡 */
            <div className="assistant-artifact-binary-stage">
              <div className="assistant-artifact-binary-card">
                <div className="assistant-artifact-binary-icon">
                  {kindIcon(kind)}
                </div>
                <strong>{file.name}</strong>
                <div className="assistant-artifact-binary-grid">
                  <span>文件类型</span>
                  <span>
                    {artifactPreviewKindLabels[kind]}（{file.mime}）
                  </span>
                  <span>文件大小</span>
                  <span>{formatBytes(file.size)}</span>
                  <span>SHA-256 校验</span>
                  <span className="assistant-artifact-hash">
                    {structuredState.data.sha256}
                  </span>
                </div>
                <div className="assistant-artifact-binary-safe">
                  <SafetyCertificateOutlined />{" "}
                  为确保本机安全，软件与可执行安装包不在浏览器内自动运行；核对校验值无误后可点击下方下载。
                </div>
                <div className="assistant-artifact-binary-actions">
                  <Button
                    type="primary"
                    icon={<DownloadOutlined />}
                    href={downloadUrl}
                    download={file.name}
                  >
                    下载到本地
                  </Button>
                  <Button
                    icon={<CopyOutlined />}
                    onClick={() =>
                      void copyText(structuredState.data.sha256, "SHA-256 校验值")
                    }
                  >
                    复制校验值
                  </Button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
