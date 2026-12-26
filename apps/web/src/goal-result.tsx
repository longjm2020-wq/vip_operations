import { useContext, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CodeOutlined,
  DownloadOutlined,
  ExpandOutlined,
  EyeOutlined,
  FileExcelOutlined,
} from "@ant-design/icons";
import type { AgentFile } from "../../../packages/contracts/src/assistant-agent";
import type { TeamArtifact } from "../../../packages/contracts/src/assistant-team";
import { agentContentUrl } from "./assistant-agent-panel";
import {
  analyzeAgentArtifact,
  buildAgentArtifactFrame,
  buildStandaloneSafeHtml,
  canPreviewAgentArtifact,
  maxAgentArtifactPreviewBytes,
} from "./assistant-artifact-document";
import { AssistantHubContext } from "./assistant-hub-context";
import { AgentFileBridgeButtons } from "./workspace-file-bridge";
import { useUser } from "./shared";
import { chartNumber, type GoalSheet } from "./goal-chart";

async function readSheets(file: AgentFile, signal: AbortSignal) {
  const res = await fetch(agentContentUrl(file.id), {
    credentials: "include",
    signal,
  });
  if (!res.ok) throw Error("文件暂时无法读取");
  const data = await res.arrayBuffer();
  if (!data.byteLength || data.byteLength > 3 * 1024 * 1024) return [];
  signal.throwIfAborted();
  return new Promise<GoalSheet[]>((resolve, reject) => {
    const worker = new Worker(
      new URL("./goal-sheet.worker.ts", import.meta.url),
      { type: "module" },
    );
    const stop = () => {
      worker.terminate();
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      stop();
      reject(Error("无法生成预览"));
    };
    const timer = setTimeout(cancel, 10000);
    signal.addEventListener("abort", cancel);
    worker.onerror = cancel;
    worker.onmessage = (event: MessageEvent<GoalSheet[]>) => {
      stop();
      resolve(event.data);
    };
    worker.postMessage(data, [data]);
  });
}

function Series({ sheet }: { sheet: GoalSheet }) {
  const [metric, setMetric] = useState(sheet.metrics[0]);
  const [label, setLabel] = useState(sheet.label);
  const [hover, setHover] = useState<number>();
  if (metric == null)
    return (
      <div className="gw-excerpt">
        {sheet.rows.slice(0, 6).map((r, i) => (
          <div key={i}>
            <strong>{r[0]}</strong> {r.slice(1).filter(Boolean).join(" · ")}
          </div>
        ))}
      </div>
    );
  const points = sheet.rows.flatMap((r, i) => {
    const value = chartNumber(r[metric]);
    return value == null
      ? []
      : [{ label: r[label] || "条目 " + (i + 1), value, display: r[metric] }];
  });
  const high = Math.max(0, ...points.map((p) => p.value));
  const low = Math.min(0, ...points.map((p) => p.value));
  const span = high - low || 1;
  const base = (100 * high) / span;
  const current = hover != null && points[hover] ? hover : points.length - 1;
  const active = points[current];
  return (
    <>
      <div className="gw-axes">
        <select
          aria-label="横轴标签"
          value={label}
          onChange={(e) => setLabel(+e.target.value)}
        >
          {sheet.headers.map((h, i) => (
            <option value={i} key={i}>
              {h}
            </option>
          ))}
        </select>
        <select
          aria-label="图表指标"
          value={metric}
          onChange={(e) => {
            setMetric(+e.target.value);
            setHover(undefined);
          }}
        >
          {sheet.metrics.map((i) => (
            <option value={i} key={i}>
              {sheet.headers[i]}
            </option>
          ))}
        </select>
      </div>
      <div className="gw-readout">
        <span>{active.label}</span>
        <b>{active.display}</b>
      </div>
      <div className="gw-plot-scroll">
        <div className="gw-bars" style={{ minWidth: points.length * 6 }}>
          <i style={{ top: base + "%" }} />
          {points.map((p, i) => (
            <button
              key={i}
              type="button"
              aria-label={
                p.label + " · " + sheet.headers[metric] + " " + p.display
              }
              title={p.label + " · " + p.display}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onClick={() => setHover(i)}
              aria-pressed={current === i}
            >
              <span
                style={{
                  top: base - (100 * Math.max(p.value, 0)) / span + "%",
                  height: (Math.abs(p.value) * 100) / span + "%",
                }}
                data-negative={p.value < 0}
              />
            </button>
          ))}
        </div>
      </div>
      <div className="gw-axis-labels">
        <span>{points[0].label}</span>
        <span>{points.length} 个数值</span>
        <span>{points.at(-1)?.label}</span>
      </div>
    </>
  );
}

function Workbook({ file }: { file: AgentFile }) {
  const user = useUser();
  const book = useQuery({
    queryKey: ["goal-workbook", user.id, file.id],
    queryFn: ({ signal }) => readSheets(file, signal),
    staleTime: 300000,
    gcTime: 60000,
  });
  const [tab, setTab] = useState("");
  const sheets = book.data ?? [];
  const sheet =
    sheets.find((s) => s.name === tab) ??
    sheets.find((s) => s.metrics.length) ??
    sheets[0];
  if (book.isLoading) return <p>正在读取工作表…</p>;
  if (!sheet)
    return (
      <p>
        暂无可绘制的数据，请下载原件核对。
        {book.error && (
          <button className="gw-link" onClick={() => void book.refetch()}>
            重试
          </button>
        )}
      </p>
    );
  return (
    <div className="gw-workbook">
      <select
        aria-label="查看工作表"
        value={sheet.name}
        onChange={(e) => setTab(e.target.value)}
      >
        {sheets.map((s) => (
          <option key={s.name} value={s.name}>
            {s.name}
          </option>
        ))}
      </select>
      <Series key={sheet.name} sheet={sheet} />
      <small>按表内顺序预览 · 前 12 张表，每表前 300 行、40 列</small>
    </div>
  );
}

async function readHtmlArtifact(file: AgentFile, signal: AbortSignal) {
  if (file.size <= 0 || file.size > maxAgentArtifactPreviewBytes) {
    throw Error("文件超过在线预览大小限制，请直接下载查看");
  }
  const res = await fetch(agentContentUrl(file.id), {
    credentials: "include",
    signal,
  });
  if (!res.ok) throw Error("HTML 文件暂时无法读取");
  const rawText = await res.text();
  if (!rawText.trim()) throw Error("HTML 文件内容为空");
  const artifact = analyzeAgentArtifact(file.name, rawText);
  return {
    artifact,
    frame: buildAgentArtifactFrame(artifact),
  };
}

function HtmlDeliveryPreview({ file }: { file: AgentFile }) {
  const user = useUser();
  const preview = useQuery({
    queryKey: ["goal-html-preview", user.id, file.id],
    queryFn: ({ signal }) => readHtmlArtifact(file, signal),
    staleTime: 300000,
    gcTime: 60000,
  });
  const openFullScreen = () => {
    if (!preview.data) return;
    const safeHtml = buildStandaloneSafeHtml(preview.data.artifact.code);
    const blob = new Blob([safeHtml], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, "_blank", "noopener,noreferrer");
    if (!win) {
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      a.click();
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  if (preview.isLoading) {
    return <p className="gw-html-status">正在加载 HTML 可视化预览…</p>;
  }
  if (!preview.data?.frame) {
    return (
      <p className="gw-html-status">
        HTML 在线预览加载失败，请下载原文件打开。
        <button className="gw-link" onClick={() => void preview.refetch()}>
          重试
        </button>
      </p>
    );
  }
  return (
    <div className="gw-html-preview">
      <div className="gw-html-preview-bar">
        <span className="gw-html-preview-name" title={file.name}>
          <CodeOutlined /> {file.name}
        </span>
        <button
          type="button"
          className="gw-html-fullscreen-btn"
          onClick={openFullScreen}
        >
          <ExpandOutlined /> 新窗口全屏
        </button>
      </div>
      <iframe
        className="gw-html-frame"
        title={file.name}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={preview.data.frame.html}
      />
    </div>
  );
}

export function GoalResult({ artifact }: { artifact: TeamArtifact }) {
  const hub = useContext(AssistantHubContext);
  const openPreview = hub?.previewArtifact;
  const [selected, setSelected] = useState("");
  const [selectedHtml, setSelectedHtml] = useState("");
  const files = artifact.files;
  const htmlFiles = files.filter(
    (f) =>
      (/\.html?$/i.test(f.name) || /^text\/html\b/i.test(f.mime)) &&
      f.size > 0 &&
      f.size <= maxAgentArtifactPreviewBytes,
  );
  const htmlFile =
    htmlFiles.find((f) => f.id === selectedHtml) ?? htmlFiles[0];
  const books = files.filter(
    (f) =>
      f.source === "generated" &&
      /\.xlsx$/i.test(f.name) &&
      f.size > 0 &&
      f.size <= 3 * 1024 * 1024,
  );
  const book = books.find((f) => f.id === selected) ?? books[0];
  const media = files.find((f) =>
    /^(image\/(png|jpeg|webp)|video\/|audio\/)/.test(f.mime),
  );
  return (
    <>
      <h3>{artifact.title}</h3>
      {htmlFiles.length > 1 && (
        <select
          aria-label="HTML 预览文件"
          value={htmlFile.id}
          onChange={(e) => setSelectedHtml(e.target.value)}
        >
          {htmlFiles.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      )}
      {!htmlFile && books.length > 1 && (
        <select
          aria-label="图表文件"
          value={book.id}
          onChange={(e) => setSelected(e.target.value)}
        >
          {books.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      )}
      {htmlFile ? (
        <HtmlDeliveryPreview file={htmlFile} key={htmlFile.id} />
      ) : book ? (
        <Workbook file={book} key={book.id} />
      ) : media?.mime.startsWith("image/") ? (
        <img alt={media.name} src={agentContentUrl(media.id)} />
      ) : media?.mime.startsWith("video/") ? (
        <video
          controls
          playsInline
          preload="metadata"
          src={agentContentUrl(media.id)}
        />
      ) : media?.mime.startsWith("audio/") ? (
        <audio controls preload="none" src={agentContentUrl(media.id)} />
      ) : null}
      {files.map((f) => (
        <div
          key={f.id}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 4,
            marginBottom: 4,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <a
              className="gw-file"
              href={agentContentUrl(f.id)}
              download={f.name}
              style={{ flex: "1 1 auto", minWidth: 0, marginBottom: 0 }}
            >
              {htmlFiles.includes(f) ? (
                <CodeOutlined />
              ) : books.includes(f) ? (
                <FileExcelOutlined />
              ) : (
                <DownloadOutlined />
              )}{" "}
              <span>{f.name}</span>
            </a>
            {openPreview && canPreviewAgentArtifact(f) && (
              <button
                type="button"
                className="gw-link"
                style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}
                onClick={() => openPreview(f)}
              >
                <EyeOutlined /> 大屏预览
              </button>
            )}
          </div>
          <AgentFileBridgeButtons
            file={f}
            goalFiles={files}
            goalHint={`基于《${artifact.title}》继续深化推进：`}
          />
        </div>
      ))}
      {artifact.content &&
        (htmlFile || book || media ? (
          <details>
            <summary>交付说明</summary>
            <p>{artifact.content}</p>
          </details>
        ) : (
          <p>{artifact.content}</p>
        ))}
      {artifact.review && (
        <details>
          <summary>验收意见</summary>
          <p>{artifact.review}</p>
        </details>
      )}
    </>
  );
}
