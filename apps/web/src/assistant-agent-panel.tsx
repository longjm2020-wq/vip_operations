import {
  useCallback,
  useContext,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  App,
  Button,
  Dropdown,
  Empty,
  Image,
  Popconfirm,
  Progress,
  Space,
  Tag,
  Tooltip,
  Alert,
} from "antd";
import {
  PlusOutlined,
  FolderOpenOutlined,
  DatabaseOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileOutlined,
  DeleteOutlined,
  LinkOutlined,
  ExportOutlined,
  DownOutlined,
  UpOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { api, csrf } from "./api";
import { useUser } from "./shared";
import type {
  AgentFile,
  AgentJob,
} from "../../../packages/contracts/src/assistant-agent";
import type { AssistantMessage } from "../../../packages/contracts/src/personal-assistant";
import { assistantPublicText } from "../../../packages/contracts/src/ai-presentation";
import { AssistantHubContext } from "./assistant-hub-context";
import { canPreviewAgentArtifact } from "./assistant-artifact-document";
import {
  AgentFileBridgeButtons,
  WorkspaceLibraryPickerModal,
} from "./workspace-file-bridge";
import "./assistant-agent.css";

export type AgentOptions = {
  attachments: AgentFile[];
};
export const agentContentUrl = (id: string) =>
  `/api/v1/my-workspace/assistant/files/${encodeURIComponent(id)}/content`;
const MiB = 1024 * 1024;
const sizeLabel = (size: number) =>
  size < MiB
    ? `${Math.ceil(size / 1024)} KB`
    : `${(size / MiB).toFixed(1)} MB`;

const ALLOWED_UPLOAD_EXT_RE =
  /\.(png|jpe?g|webp|gif|svg|pdf|txt|srt|md|csv|json|html?|docx|xlsx|pptx|mp4|mov|webm|wav|mp3|m4a|zip|rar|7z|tar|gz)$/i;

/** 前端大图上传前自动高质量等比缩放（仅针对 >4MB 图片，长边限制 2400px，大幅缩短多张单反原图上传时间） */
async function prepareUploadFile(file: File): Promise<File> {
  const lower = file.name.toLowerCase();
  const isImage =
    /^image\/(jpeg|png|webp)$/.test(file.type) ||
    /\.(jpe?g|png|webp)$/i.test(lower);
  if (!isImage || file.size <= 4 * MiB || typeof document === "undefined") {
    return file;
  }
  try {
    let width = 0;
    let height = 0;
    let drawSource: CanvasImageSource | null = null;
    let cleanup: (() => void) | undefined;

    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      drawSource = bitmap;
      cleanup = () => bitmap.close();
    } else {
      const url = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new window.Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("image decode failed"));
        el.src = url;
      });
      width = img.naturalWidth;
      height = img.naturalHeight;
      drawSource = img;
      cleanup = () => URL.revokeObjectURL(url);
    }

    try {
      const maxEdge = 2400;
      const scale = Math.min(1, maxEdge / Math.max(width, height, 1));
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx || !drawSource) return file;
      ctx.drawImage(drawSource, 0, 0, targetW, targetH);

      const isJpeg = file.type === "image/jpeg" || /\.jpe?g$/i.test(lower);
      const outputMime = isJpeg ? "image/jpeg" : "image/jpeg";
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, outputMime, 0.92),
      );
      if (!blob || blob.size >= file.size) return file;
      const nextName = isJpeg
        ? file.name
        : file.name.replace(/\.[^.]+$/, ".jpg");
      return new File([blob], nextName, {
        type: outputMime,
        lastModified: file.lastModified,
      });
    } finally {
      cleanup?.();
    }
  } catch {
    return file;
  }
}

/** 按素材类型计算目标存储上限与允许自动压缩的原始上传上限。 */
function uploadLimits(file: File): {
  target: number;
  raw: number;
  overflowMessage: string;
} {
  const lower = file.name.toLowerCase();
  const isVideo =
    file.type.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(lower);
  if (isVideo) {
    return {
      target: 64 * MiB,
      raw: 200 * MiB,
      overflowMessage: "单个原视频最大支持200MB（超过64MB将自动压缩）",
    };
  }
  const isImage =
    file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(lower);
  if (isImage) {
    return {
      target: 20 * MiB,
      raw: 100 * MiB,
      overflowMessage: "单张原图最大支持100MB（超过20MB将自动无损优先压缩）",
    };
  }
  const isOffice = /\.(docx|xlsx|pptx)$/i.test(lower);
  if (isOffice) {
    return {
      target: 20 * MiB,
      raw: 60 * MiB,
      overflowMessage: "Office 文档原文件最大支持60MB（超过20MB将自动无损压缩）",
    };
  }
  return {
    target: 20 * MiB,
    raw: 20 * MiB,
    overflowMessage: "该类型文档最大支持20MB",
  };
}

export function useAgentAttachmentUpload(
  value: AgentOptions,
  change: (v: AgentOptions) => void,
) {
  const { message } = App.useApp();
  const inFlight = useRef(false);
  const [uploading, setUploading] = useState(false);
  const upload = async (chosen: File[]) => {
    if (!chosen.length || inFlight.current) return;
    if (chosen.length + value.attachments.length > 6) {
      message.warning("每次最多附加6个文件");
      return;
    }
    inFlight.current = true;
    setUploading(true);
    const uploaded = [...value.attachments];
    const progressKey = "agent-file-upload-compress";
    try {
      for (const rawFile of chosen) {
        const limits = uploadLimits(rawFile);
        if (rawFile.size > limits.raw) throw Error(limits.overflowMessage);
        const file = await prepareUploadFile(rawFile);
        const willCompress = file.size > limits.target;
        if (willCompress) {
          message.loading({
            key: progressKey,
            content: `正在上传并无损优先压缩 ${file.name}（${sizeLabel(file.size)}）…`,
            duration: 0,
          });
        }
        const form = new FormData();
        form.append("file", file);
        const res = await fetch("/api/v1/my-workspace/assistant/files", {
          method: "POST",
          credentials: "include",
          headers: {
            "X-CSRF-Token": csrf,
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: form,
        });
        const text = await res.text();
        let data: { data?: AgentFile; error?: { message?: string } } = {};
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = {};
        }
        if (willCompress) message.destroy(progressKey);
        if (!res.ok || !data.data)
          throw Error(data.error?.message || `上传失败（HTTP ${res.status}）`);
        uploaded.push(data.data);
        change({ ...value, attachments: [...uploaded] });
        if (willCompress && data.data.size < file.size) {
          message.success(
            `${data.data.name} 已自动压缩并上传（${sizeLabel(file.size)} → ${sizeLabel(data.data.size)}）`,
          );
        }
      }
    } catch (e) {
      message.destroy(progressKey);
      message.error((e as Error).message);
    } finally {
      inFlight.current = false;
      setUploading(false);
    }
  };
  const paste = (event: ClipboardEvent<HTMLElement>) => {
    const { files, items } = event.clipboardData;
    const chosen = files.length
      ? Array.from(files)
      : Array.from(items)
          .filter((item) => item.kind === "file")
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null);
    if (!chosen.length) return;
    event.preventDefault();
    void upload(chosen);
  };
  return { uploading, upload, paste };
}

export function AgentComposer({
  value,
  change,
  disabled,
  uploads,
  targetPicker,
  extraLeading,
  localFolders,
  actions,
  folderTriggerRef,
}: {
  value: AgentOptions;
  change: (v: AgentOptions) => void;
  disabled: boolean;
  uploads: ReturnType<typeof useAgentAttachmentUpload>;
  targetPicker?: ReactNode;
  extraLeading?: ReactNode;
  localFolders?: {pick:()=>void; inventory?:()=>void; loading:boolean};
  actions?: ReactNode;
  folderTriggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const { message } = App.useApp();
  const { uploading, upload } = uploads;
  const remainingSlots = Math.max(0, 6 - value.attachments.length);
  const pickFromFolder = (files: FileList | null) => {
    const valid = Array.from(files || [])
      .filter((f) => ALLOWED_UPLOAD_EXT_RE.test(f.name) && f.size > 0)
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    if (!valid.length) {
      message.warning("所选文件夹中未发现支持的图片或文档文件");
      return;
    }
    const capacity = Math.max(0, 6 - value.attachments.length);
    if (capacity <= 0) {
      message.warning("每次最多附加6个文件");
      return;
    }
    const sliced = valid.slice(0, capacity);
    if (valid.length > capacity) {
      message.info(
        `文件夹共含 ${valid.length} 个文件，已按文件名选取前 ${capacity} 个（每次最多 6 个）`,
      );
    }
    void upload(sliced);
  };
  return (
    <div className="agent-composer">
      <div className="agent-composer-tools">
        <div className="agent-composer-leading">
          <input
            ref={input}
            type="file"
            hidden
            multiple
            accept=".png,.jpg,.jpeg,.webp,.pdf,.txt,.srt,.md,.csv,.json,.html,.htm,.docx,.xlsx,.pptx,.mp4,.mov,.webm,.wav,.mp3,.m4a"
            onChange={(e) => {
              const chosen = Array.from(e.currentTarget.files || []);
              e.currentTarget.value = "";
              if (!disabled) void upload(chosen);
            }}
            aria-label="上传助理附件"
          />
          <input
            ref={folderInput}
            type="file"
            hidden
            multiple
            {...({ webkitdirectory: "" } as Record<string, string>)}
            onChange={(e) => {
              const chosen = e.currentTarget.files;
              if (!disabled) pickFromFolder(chosen);
              e.currentTarget.value = "";
            }}
            aria-label="从文件夹选择附件"
          />
          <Button
            size="small"
            type="text"
            shape="circle"
            icon={<PlusOutlined />}
            title="添加附件"
            aria-label="附件"
            loading={uploading}
            disabled={disabled || uploading}
            onClick={() => input.current?.click()}
          />
          {localFolders ? (
            <Dropdown trigger={["click"]} placement="topLeft" classNames={{root:"work-folder-menu"}}
              disabled={disabled || uploading || localFolders.loading}
              menu={{items:[
                {key:"local",label:"在本机处理图片或视频"},
                {key:"upload",label:"上传文件夹中的附件（最多 6 个）"},
                ...(localFolders.inventory?[{key:"list",label:"生成文件清单"}]:[]),
              ],onClick:({key})=>{
                if(key==="local")localFolders.pick();
                if(key==="upload")folderInput.current?.click();
                if(key==="list")localFolders.inventory?.();
              }}}>
              <Button size="small" type="text" shape="circle" icon={<FolderOpenOutlined/>}
                title="处理本机文件或上传附件" aria-label="文件夹" aria-haspopup="menu"
                loading={localFolders.loading} disabled={disabled || uploading}/>
            </Dropdown>
          ) : <Button
            ref={folderTriggerRef}
            size="small"
            type="text"
            shape="circle"
            icon={<FolderOpenOutlined />}
            title="选择文件夹上传至云端（最多6个文件，走云端大模型）"
            aria-label="选择文件夹上传"
            disabled={disabled || uploading}
            onClick={() => folderInput.current?.click()}
          />}
          <Button
            size="small"
            type="text"
            shape="circle"
            icon={<DatabaseOutlined />}
            title="从历史文件、交付成果或创作资产库选用"
            aria-label="从资料库选用"
            disabled={disabled || uploading || remainingSlots <= 0}
            onClick={() => setLibraryOpen(true)}
          />
          {extraLeading}
          {targetPicker}
        </div>
        <div className="agent-composer-trailing">{actions}</div>
      </div>
      {libraryOpen && (
        <WorkspaceLibraryPickerModal
          open={libraryOpen}
          maxCount={remainingSlots}
          existingIds={value.attachments.map((f) => f.id)}
          onClose={() => setLibraryOpen(false)}
          onSelect={(picked) => {
            const seen = new Set(value.attachments.map((f) => f.id));
            const merged = [...value.attachments];
            for (const f of picked) {
              if (!seen.has(f.id) && merged.length < 6) {
                seen.add(f.id);
                merged.push(f);
              }
            }
            change({ ...value, attachments: merged });
          }}
        />
      )}
      {!!value.attachments.length && (
        <div className="agent-attachments">
          {value.attachments.map((file) => (
            <Tooltip
              key={file.id}
              title={`${file.name} · ${sizeLabel(file.size)} ${file.note || ""}`}
            >
              <Tag
                closable={!disabled && !uploading}
                onClose={() =>
                  change({
                    ...value,
                    attachments: value.attachments.filter(
                      (f) => f.id !== file.id,
                    ),
                  })
                }
              >
                <FileOutlined /> {file.name}
              </Tag>
            </Tooltip>
          ))}
        </div>
      )}
    </div>
  );
}
export function AgentFileLink({
  file,
  preview = false,
}: {
  file: AgentFile;
  preview?: boolean;
}) {
  const hub = useContext(AssistantHubContext);
  const openPreview = hub?.previewArtifact;
  const previewVideo = useRef<HTMLVideoElement | null>(null);
  const attachPreview = useCallback((element: HTMLVideoElement | null) => {
    if (previewVideo.current && previewVideo.current !== element)
      previewVideo.current.pause();
    previewVideo.current = element;
  }, []);
  const url = agentContentUrl(file.id);
  return (
    <div className="agent-file-result">
      {preview && file.mime.startsWith("image/") && file.mime !== "image/svg+xml" && (
        <Image
          src={url}
          alt={file.name}
          className="agent-result-image"
          preview={false}
          style={{ cursor: openPreview ? "pointer" : undefined }}
          onClick={() => openPreview?.(file)}
        />
      )}
      {preview && file.mime.startsWith("video/") && (
        <video
          ref={attachPreview}
          src={url}
          controls
          preload="metadata"
          playsInline
          aria-label={file.name}
        />
      )}
      {preview && file.mime.startsWith("audio/") && (
        <audio
          src={url}
          controls
          preload="metadata"
          aria-label={file.name}
          style={{ width: "100%", maxWidth: 360, height: 36 }}
        />
      )}
      {openPreview && canPreviewAgentArtifact(file) ? (
        <Button
          size="small"
          type="link"
          icon={<EyeOutlined />}
          aria-label={"在右侧面板预览 " + file.name}
          onClick={() => openPreview(file)}
          style={{ paddingInline: 4 }}
        >
          {file.name} <small style={{ marginLeft: 4 }}>{sizeLabel(file.size)}</small>
        </Button>
      ) : (
        <a href={url} download={file.name}>
          <DownloadOutlined /> {file.name} <small>{sizeLabel(file.size)}</small>
        </a>
      )}
      <a
        href={url}
        download={file.name}
        aria-label={"下载 " + file.name}
        title="下载原文件"
      >
        <DownloadOutlined /> 下载
      </a>
    </div>
  );
}
export function AgentJobCard({
  job,
  refresh,
}: {
  job: AgentJob;
  refresh?: () => void;
}) {
  const { message } = App.useApp();
  const active = job.status === "QUEUED" || job.status === "RUNNING";
  return (
    <section className="agent-job" aria-label={`任务：${job.title}`}>
      <div className="agent-job-heading">
        <strong>{job.title}</strong>
        <Tag
          color={
            job.status === "DONE"
              ? "success"
              : job.status === "FAILED"
                ? "error"
                : "processing"
          }
        >
          {job.stage}
        </Tag>
      </div>
      {active && (
        <Progress percent={job.progress} size="small" status="active" />
      )}
      {job.error && <Alert type="error" showIcon title={job.error} />}
      {job.status === "QUEUED" && refresh && (
        <Button
          size="small"
          type="text"
          onClick={async () => {
            try {
              await api(
                `/my-workspace/assistant/jobs/${job.id}/cancel`,
                "POST",
                {},
              );
              refresh();
            } catch (e) {
              message.error((e as Error).message);
            }
          }}
        >
          取消排队
        </Button>
      )}
      {job.files.map((file) => (
        <AgentFileLink key={file.id} file={file} preview />
      ))}
      {job.status === "DONE" && !job.files.length && (
        <small>结果文件已删除。</small>
      )}
    </section>
  );
}
const INITIAL_CITATIONS_VISIBLE = 4;

function citationHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function AgentCitationsList({
  citations,
}: {
  citations: NonNullable<AssistantMessage["citations"]>;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasMore = citations.length > INITIAL_CITATIONS_VISIBLE;
  const visible = expanded
    ? citations
    : citations.slice(0, INITIAL_CITATIONS_VISIBLE);

  return (
    <section className="agent-citations" aria-label="参考来源列表">
      <div className="agent-citations-head">
        <span className="agent-citations-head-left">
          <LinkOutlined className="agent-citations-head-icon" aria-hidden />
          <small>参考来源</small>
          <span className="agent-citations-count" aria-hidden="true">
            {citations.length}
          </span>
        </span>
        {hasMore && (
          <button
            type="button"
            className="agent-citations-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? (
              <>
                收起 <UpOutlined aria-hidden />
              </>
            ) : (
              <>
                展开全部 {citations.length} 条 <DownOutlined aria-hidden />
              </>
            )}
          </button>
        )}
      </div>
      <div className="agent-citations-grid">
        {visible.map((c, idx) => {
          const title = assistantPublicText(c.title);
          const safeHref = /^https?:\/\//i.test(c.url) ? c.url : undefined;
          const host = safeHref ? citationHostname(safeHref) : "";
          return (
            <a
              key={`${c.url}-${idx}`}
              className="agent-citation-card"
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              title={title}
            >
              <span className="agent-citation-index" aria-hidden="true">
                {idx + 1}
              </span>
              <span className="agent-citation-body">
                <span className="agent-citation-title">{title}</span>
                {host && (
                  <span className="agent-citation-host" aria-hidden="true">
                    {host}
                  </span>
                )}
              </span>
              <ExportOutlined className="agent-citation-arrow" aria-hidden />
            </a>
          );
        })}
      </div>
    </section>
  );
}

export function AgentMessageResults({
  item,
  jobs,
}: {
  item: AssistantMessage;
  jobs: AgentJob[];
}) {
  return (
    <div className="agent-message-results">
      {item.attachments?.map((file) => (
        <AgentFileLink key={file.id} file={file} />
      ))}
      {jobs
        .filter((j) => item.jobIds?.includes(j.id))
        .map((job) => (
          <AgentJobCard key={job.id} job={job} />
        ))}
      {!!item.citations?.length && (
        <AgentCitationsList citations={item.citations} />
      )}
    </div>
  );
}
export function AgentTasksPanel({
  jobs,
  refresh,
  onAttach,
}: {
  jobs: AgentJob[];
  refresh: () => void;
  onAttach: (file: AgentFile) => void;
}) {
  const { message } = App.useApp();
  const user = useUser();
  const files = useQuery({
    queryKey: ["assistant-files", user.id],
    queryFn: async () =>
      (await api("/my-workspace/assistant/files")).data as AgentFile[],
    staleTime: 0,
  });
  return (
    <div className="agent-tasks">
      <div className="agent-job-heading">
        <strong>创作任务</strong>
        <Button
          size="small"
          onClick={() => {
            refresh();
            void files.refetch();
          }}
        >
          刷新
        </Button>
      </div>
      {!jobs.length && (
        <Empty
          description="上传素材，告诉小序要做什么"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
        />
      )}
      {jobs.map((job) => (
        <AgentJobCard key={job.id} job={job} refresh={refresh} />
      ))}
      <h3>我的文件</h3>
      <small>最近100个文件，仅自己可见。删除文件不影响业务资料。</small>
      {files.error && <Alert type="error" title={files.error.message} />}
      {files.data?.map((file) => (
        <div className="agent-library-file" key={file.id}>
          <AgentFileLink file={file} />
          <Space wrap size={4}>
            <Button size="small" onClick={() => onAttach(file)}>
              附加到对话
            </Button>
            <AgentFileBridgeButtons file={file} />
            <Popconfirm
              title="删除这个助理文件？"
              description="删除后无法再下载，业务资料不受影响。"
              onConfirm={async () => {
                try {
                  await api(
                    `/my-workspace/assistant/files/${file.id}/delete`,
                    "POST",
                    {},
                  );
                  await files.refetch();
                  refresh();
                } catch (e) {
                  message.error((e as Error).message);
                }
              }}
            >
              <Button
                size="small"
                type="text"
                icon={<DeleteOutlined />}
                aria-label={`删除文件 ${file.name}`}
              />
            </Popconfirm>
          </Space>
        </div>
      ))}
    </div>
  );
}
