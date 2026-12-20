import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Modal,
  Select,
  Space,
  Tag,
} from "antd";
import {
  DownloadOutlined,
  ExpandOutlined,
  LoadingOutlined,
  PlayCircleOutlined,
  SendOutlined,
  ThunderboltOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { studioApi } from "../api";
import type { WorkflowView } from "./types";

const basePath = "/commerce-video/workflows";

/**
 * 预演与深度灰模联动面板：
 * - 默认直调云端内置 Depth Anything V2（免密钥、0元无限次），支持单镜或批量直接生成灰模视频；
 * - 若已配置 RunningHub API Key，可在引擎下拉中按需切换 RunningHub 通道；
 * - 外部 CozyClay 三维预演默认折叠为选配，彻底消除未启动外部服务时的 404 白框；
 * - 保留手动上传灰模 / 首帧 / .cclayproject 工程文件的兼容入口。
 */
export function CozyClayPrevisPanel({
  workflow,
  cozyclayBaseUrl,
  depthConfigured = true,
  runninghubDepthConfigured = false,
  depthEngine = "内置 Depth Anything V2（免密钥 · 0元）",
  disabled,
  onUpdated,
  onPreviewGreybox,
  onSkip,
  onStartProduce,
}: {
  workflow: WorkflowView;
  cozyclayBaseUrl: string;
  depthConfigured?: boolean;
  runninghubDepthConfigured?: boolean;
  depthEngine?: string;
  disabled: boolean;
  onUpdated: (wf: WorkflowView) => void;
  onPreviewGreybox?: (shotId: string) => void;
  onSkip: () => void;
  onStartProduce: () => void;
}) {
  const { message } = App.useApp();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [showExternalCozyClay, setShowExternalCozyClay] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [uploading, setUploading] = useState("");
  const [triggeringDepth, setTriggeringDepth] = useState("");
  const [selectedEngine, setSelectedEngine] = useState<"builtin" | "runninghub">("builtin");
  const [authorized, setAuthorized] = useState(
    Boolean(workflow.cozyclayState?.authorized),
  );

  const depthJob = workflow.cozyclayState?.depthJob;
  const depthRunning = depthJob?.status === "running";

  const safeOrigin = (() => {
    try {
      return cozyclayBaseUrl ? new URL(cozyclayBaseUrl).origin : "";
    } catch {
      return "";
    }
  })();

  // 监听来自内嵌 CozyClay iframe 的工程导出回传消息
  useEffect(() => {
    if (!safeOrigin || (!showExternalCozyClay && !fullscreen)) return;
    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== safeOrigin) return;
      const data = event.data as Record<string, any> | undefined;
      if (!data || data.type !== "COZYCLAY_EXPORT_PROJECT" || !data.project) return;
      try {
        const blob = new Blob([JSON.stringify(data.project, null, 2)], {
          type: "application/json",
        });
        const form = new FormData();
        form.set("slot", "cozyclayProject");
        form.set("file", blob, "cozyclay-previs.cclayproject");
        const res = await studioApi(
          `${basePath}/${encodeURIComponent(workflow.id)}/assets`,
          "POST",
          form,
        );
        onUpdated(res.workflow);
        message.success("已接收 CozyClay 回传的预演工程");
      } catch (err) {
        message.error((err as Error).message || "接收 CozyClay 工程失败");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [safeOrigin, showExternalCozyClay, fullscreen, workflow.id, onUpdated, message]);

  const activeEngine: "builtin" | "runninghub" =
    runninghubDepthConfigured && selectedEngine === "runninghub"
      ? "runninghub"
      : "builtin";

  const generateDepthGreybox = async (shotIds?: string[]) => {
    const key = shotIds?.length ? shotIds.join(",") : "all";
    setTriggeringDepth(key);
    try {
      const updated = (await studioApi(
        `${basePath}/${encodeURIComponent(workflow.id)}/previs/depth-greybox`,
        "POST",
        shotIds?.length ? { shotIds, engine: activeEngine } : { engine: activeEngine },
      )) as WorkflowView;
      onUpdated(updated);
      message.success(
        shotIds?.length
          ? `已提交 ${shotIds.length} 个分镜的深度灰模生成任务`
          : "已提交全部分镜的深度灰模批量生成任务",
      );
    } catch (err) {
      message.error((err as Error).message || "提交深度灰模生成失败");
    } finally {
      setTriggeringDepth("");
    }
  };

  const exportProject = async (pushToIframe: boolean) => {
    setExporting(true);
    try {
      const project = await studioApi(
        `${basePath}/${encodeURIComponent(workflow.id)}/cozyclay/export`,
        "GET",
      );
      if (pushToIframe && iframeRef.current?.contentWindow && safeOrigin) {
        iframeRef.current.contentWindow.postMessage(
          { type: "XUTI_LOAD_COZYCLAY_PROJECT", project },
          safeOrigin,
        );
        message.success("已将分镜预演工程推送至内嵌 CozyClay");
      } else {
        const blob = new Blob([JSON.stringify(project, null, 2)], {
          type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `xuti-previs-${workflow.id.slice(0, 8)}.cclayproject`;
        a.click();
        URL.revokeObjectURL(url);
        message.success("已导出 CozyClay v5 工程文件");
      }
    } catch (err) {
      message.error((err as Error).message || "导出 CozyClay 工程失败");
    } finally {
      setExporting(false);
    }
  };

  const uploadFile = async (
    slot: "cozyclayProject" | "greybox" | "firstFrame" | "lastFrame",
    file: File,
    shotId?: string,
  ) => {
    setUploading(`${slot}:${shotId || ""}`);
    try {
      const form = new FormData();
      form.set("slot", slot);
      if (shotId) form.set("shotId", shotId);
      form.set("file", file);
      const res = await studioApi(
        `${basePath}/${encodeURIComponent(workflow.id)}/assets`,
        "POST",
        form,
        { readTimeoutMs: 90_000 },
      );
      onUpdated(res.workflow);
      message.success("预演素材已导入并绑定");
    } catch (err) {
      message.error((err as Error).message || "上传预演素材失败");
    } finally {
      setUploading("");
    }
  };

  const bindCozyClayShot = async (shotId: string, cozyclayShotId: string) => {
    try {
      const nextShots = workflow.shots.map((s) =>
        s.id === shotId ? { ...s, cozyclayShotId } : s,
      );
      const updated = await studioApi(
        `${basePath}/${encodeURIComponent(workflow.id)}`,
        "PATCH",
        { shots: nextShots },
      );
      onUpdated(updated);
    } catch (err) {
      message.error((err as Error).message || "绑定镜头失败");
    }
  };

  const importedShots = workflow.cozyclayState?.importedShots || [];

  const renderIframe = (height: string) =>
    cozyclayBaseUrl ? (
      <div className="wf-cozyclay-frame-wrap wf-cozyclay-frame-dark">
        <iframe
          ref={iframeRef}
          title="CozyClay 三维预演工作台"
          src={cozyclayBaseUrl}
          style={{
            width: "100%",
            height,
            border: "1px solid var(--app-glass-border)",
            borderRadius: 8,
            background: "#0d1322",
          }}
          allow="clipboard-read; clipboard-write"
        />
      </div>
    ) : (
      <Alert
        type="info"
        showIcon
        title="尚未配置独立部署的 CozyClay Web 地址"
        description="管理员可在「AIGC 创作空间 → 服务设置」填写独立部署地址；日常可直接使用上方深度视频工具一键生成灰模。"
      />
    );

  return (
    <div className="wf-panel">
      {/* 主控区：默认免密钥直调云端内置 Depth Anything V2 深度引擎生成灰模 */}
      <div className="wf-depth-hero">
        <div className="wf-depth-hero-head">
          <div className="wf-depth-hero-title">
            <strong>深度灰模视频预演</strong>
            {depthConfigured ? (
              <Tag color="success">{depthEngine}</Tag>
            ) : (
              <Tag color="warning">深度引擎暂不可用</Tag>
            )}
            {runninghubDepthConfigured && (
              <Select
                size="small"
                style={{ width: 220 }}
                value={activeEngine}
                disabled={disabled || depthRunning}
                options={[
                  { value: "builtin", label: "内置 Depth Anything V2（免密钥）" },
                  { value: "runninghub", label: "RunningHub · Video-Depth-Anything" },
                ]}
                onChange={(val) => setSelectedEngine(val)}
              />
            )}
          </div>
          <Button
            size="small"
            type="primary"
            icon={depthRunning || triggeringDepth === "all" ? <LoadingOutlined /> : <ThunderboltOutlined />}
            loading={triggeringDepth === "all"}
            disabled={disabled || depthRunning || !depthConfigured || !workflow.shots.length}
            onClick={() => void generateDepthGreybox()}
          >
            {depthRunning ? "灰模生成中…" : "一键批量生成全部灰模视频"}
          </Button>
        </div>
        <p className="wf-depth-hero-desc">
          {activeEngine === "runninghub"
            ? "自动读取各分镜首帧图 / 参考原片片段 / 已有分镜视频，通过 RunningHub 深度推理输出灰模视频并绑定到分镜。"
            : "自动读取各分镜首帧图 / 参考原片片段 / 已有分镜视频，使用云端内置 Depth Anything V2 免密钥直接生成灰模视频并绑定到分镜（0 元无限次，无需配置 RunningHub）。"}
        </p>
        {depthJob && (
          <Alert
            type={
              depthJob.status === "failed"
                ? "error"
                : depthJob.status === "completed"
                  ? "success"
                  : "info"
            }
            showIcon
            title={
              depthJob.message ||
              `深度灰模进度：${depthJob.completedCount}/${depthJob.totalCount}`
            }
          />
        )}
      </div>

      {/* 分镜灰模直调与预览列表 */}
      <div className="wf-shot-binding-list">
        {workflow.shots.map((shot) => {
          const isThisShotRunning =
            depthRunning && Boolean(depthJob?.targetShotIds?.includes(shot.id));
          return (
            <div key={shot.id} className="wf-shot-binding-row">
              <div className="wf-shot-binding-meta">
                <strong>
                  {shot.id} · {shot.title || "未命名分镜"}
                </strong>
                <span className="wf-muted">{shot.camera || shot.action}</span>
                {shot.error && (
                  <span className="wf-shot-error-text" title={shot.error}>
                    {shot.error}
                  </span>
                )}
              </div>
              <Space wrap size={6}>
                <Button
                  size="small"
                  type={shot.greyboxAssetId ? "default" : "primary"}
                  ghost={!shot.greyboxAssetId}
                  icon={isThisShotRunning ? <LoadingOutlined /> : <ThunderboltOutlined />}
                  loading={triggeringDepth === shot.id}
                  disabled={disabled || depthRunning || !depthConfigured}
                  onClick={() => void generateDepthGreybox([shot.id])}
                >
                  {shot.greyboxAssetId ? "重新生成灰模" : "直接生成灰模"}
                </Button>
                {shot.greyboxAssetId && (
                  <Tag
                    color="success"
                    style={{ cursor: onPreviewGreybox ? "pointer" : "default", marginInlineEnd: 0 }}
                    onClick={() => onPreviewGreybox?.(shot.id)}
                  >
                    <PlayCircleOutlined /> 已生成灰模 · 预览
                  </Tag>
                )}
                {shot.firstFrameAssetId && <Tag color="cyan" style={{ marginInlineEnd: 0 }}>已绑首帧</Tag>}
                {importedShots.length > 0 && (
                  <Select
                    size="small"
                    style={{ width: 170 }}
                    placeholder="绑定 CozyClay 镜头"
                    value={shot.cozyclayShotId}
                    disabled={disabled}
                    options={importedShots.map((item) => ({
                      value: item.id,
                      label: `${item.name} (${item.startFrame}-${item.endFrame}帧)`,
                    }))}
                    onChange={(val) => void bindCozyClayShot(shot.id, val)}
                  />
                )}
                <label className="wf-file-btn wf-file-btn-sm">
                  上传灰模
                  <input
                    type="file"
                    accept=".mp4,.mov"
                    disabled={disabled || Boolean(uploading)}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void uploadFile("greybox", f, shot.id);
                    }}
                  />
                </label>
                <label className="wf-file-btn wf-file-btn-sm">
                  首帧
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={disabled || Boolean(uploading)}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void uploadFile("firstFrame", f, shot.id);
                    }}
                  />
                </label>
              </Space>
            </div>
          );
        })}
      </div>

      {/* 外部 CozyClay 三维预演（选配，默认折叠，杜绝 404 大白框干扰） */}
      <div className="wf-cozyclay-optional-box">
        <div className="wf-cozyclay-optional-head">
          <div>
            <strong>CozyClay 三维预演（选配）</strong>
            <span className="wf-muted">如外部三维服务未启动可保持折叠，直接使用上方深度灰模</span>
          </div>
          <Space wrap size={6}>
            <Button
              size="small"
              onClick={() => setShowExternalCozyClay((prev) => !prev)}
            >
              {showExternalCozyClay ? "收起画布" : "展开画布"}
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              loading={exporting}
              disabled={disabled}
              onClick={() => void exportProject(false)}
            >
              导出 .cclayproject
            </Button>
            {cozyclayBaseUrl && (
              <>
                <Button
                  size="small"
                  icon={<SendOutlined />}
                  loading={exporting}
                  disabled={disabled || !showExternalCozyClay}
                  onClick={() => void exportProject(true)}
                >
                  推送工程
                </Button>
                <Button
                  size="small"
                  icon={<ExpandOutlined />}
                  onClick={() => setFullscreen(true)}
                >
                  全屏预演
                </Button>
              </>
            )}
          </Space>
        </div>

        {showExternalCozyClay && (
          <div style={{ marginTop: 10 }}>
            {renderIframe("420px")}
            <div className="wf-cozyclay-upload-bar" style={{ marginTop: 8 }}>
              <label className="wf-file-btn wf-file-btn-sm">
                <UploadOutlined /> 导入预演后的 .cclayproject
                <input
                  type="file"
                  accept=".cclayproject,.json"
                  disabled={disabled || Boolean(uploading)}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void uploadFile("cozyclayProject", f);
                  }}
                />
              </label>
              {workflow.cozyclayState?.importedProjectName && (
                <Tag color="success">
                  已导入工程：{workflow.cozyclayState.importedProjectName}（
                  {importedShots.length} 镜）
                </Tag>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="wf-footer-bar">
        <Checkbox
          checked={authorized}
          onChange={async (e) => {
            const val = e.target.checked;
            setAuthorized(val);
            try {
              const updated = await studioApi(
                `${basePath}/${encodeURIComponent(workflow.id)}`,
                "PATCH",
                { cozyclayState: { authorized: val } },
              );
              onUpdated(updated);
            } catch {
              // 忽略授权状态保存失败
            }
          }}
        >
          我确认已绑定素材或灰模均为自有/授权内容，并同意进入视频生成阶段
        </Checkbox>
        <Space>
          <Button disabled={disabled} onClick={onSkip}>
            跳过预演直接生成
          </Button>
          <Button
            type="primary"
            disabled={disabled}
            onClick={onStartProduce}
          >
            确认预演并生成分镜视频
          </Button>
        </Space>
      </div>

      <Modal
        open={fullscreen}
        title="CozyClay 三维预演（全屏工作台）"
        width="94vw"
        style={{ top: 20 }}
        footer={null}
        destroyOnHidden
        onCancel={() => setFullscreen(false)}
      >
        {renderIframe("78vh")}
      </Modal>
    </div>
  );
}
