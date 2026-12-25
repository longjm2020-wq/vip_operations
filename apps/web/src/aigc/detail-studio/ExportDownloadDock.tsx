import { Button, Progress, Tag } from "antd";
import {
  CheckCircleFilled,
  CloseCircleFilled,
  CloseOutlined,
  DownloadOutlined,
  LoadingOutlined,
  MinusOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import {
  cancelExportDownload,
  clearFinishedExportDownloads,
  resaveExportDownload,
  removeExportDownload,
  setExportDockMinimized,
  useExportDownloads,
  type ExportDownloadTask,
} from "./export-download-manager";

function renderStatusTag(task: ExportDownloadTask) {
  switch (task.status) {
    case "preparing":
      return <Tag color="processing" style={{ margin: 0, fontSize: 11 }}>准备中</Tag>;
    case "packing":
      return <Tag color="processing" style={{ margin: 0, fontSize: 11 }}>打包中</Tag>;
    case "downloading":
      return <Tag color="cyan" style={{ margin: 0, fontSize: 11 }}>下载中</Tag>;
    case "done":
      return <Tag color="success" style={{ margin: 0, fontSize: 11 }}>已完成</Tag>;
    case "cancelled":
      return <Tag style={{ margin: 0, fontSize: 11 }}>已取消</Tag>;
    default:
      return <Tag color="error" style={{ margin: 0, fontSize: 11 }}>失败</Tag>;
  }
}

/**
 * 详情页切片包 / PSD 后台静默下载悬浮进度面板：
 * 支持展开查看实时字节进度、取消、再次保存，或一键收起为右下角胶囊不打断创作。
 */
export function ExportDownloadDock() {
  const { tasks, minimized, activeCount, aggregatePercent } =
    useExportDownloads();

  if (tasks.length === 0) return null;

  const hasFinished = tasks.some(
    (t) =>
      t.status === "done" || t.status === "error" || t.status === "cancelled",
  );

  if (minimized) {
    return (
      <button
        type="button"
        onClick={() => setExportDockMinimized(false)}
        aria-label="展开导出下载进度"
        style={{
          position: "fixed",
          right: 20,
          bottom: 20,
          zIndex: 1200,
          display: "inline-flex",
          flexDirection: "column",
          gap: 5,
          minWidth: 186,
          padding: "9px 14px 7px",
          borderRadius: 999,
          background: "rgba(12, 18, 32, 0.94)",
          border: "1px solid rgba(56, 189, 248, 0.35)",
          backdropFilter: "blur(12px)",
          boxShadow: "0 12px 32px rgba(2, 6, 23, 0.55)",
          color: "#f1f5f9",
          fontSize: 12.5,
          cursor: "pointer",
        }}
      >
        <span
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            width: "100%",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {activeCount > 0 ? (
              <LoadingOutlined style={{ color: "#38bdf8" }} />
            ) : (
              <CheckCircleFilled style={{ color: "#22c55e" }} />
            )}
            <span>
              {activeCount > 0
                ? `后台下载中 · ${aggregatePercent}%`
                : `导出已完成 (${tasks.length})`}
            </span>
          </span>
          {activeCount > 1 && (
            <span style={{ fontSize: 11, color: "#93c5fd" }}>
              {activeCount} 项
            </span>
          )}
        </span>
        <span
          style={{
            width: "100%",
            height: 3,
            borderRadius: 999,
            background: "rgba(148, 163, 184, 0.22)",
            overflow: "hidden",
          }}
        >
          <span
            style={{
              display: "block",
              height: "100%",
              width: `${activeCount > 0 ? aggregatePercent : 100}%`,
              background: "linear-gradient(90deg, #38bdf8, #6366f1)",
              transition: "width 0.25s ease",
            }}
          />
        </span>
      </button>
    );
  }

  return (
    <div
      role="region"
      aria-label="导出下载任务"
      style={{
        position: "fixed",
        right: 20,
        bottom: 20,
        zIndex: 1200,
        width: 356,
        maxWidth: "calc(100vw - 32px)",
        borderRadius: 12,
        background: "rgba(12, 18, 32, 0.94)",
        border: "1px solid rgba(148, 163, 184, 0.24)",
        backdropFilter: "blur(12px)",
        boxShadow: "0 16px 40px rgba(2, 6, 23, 0.55)",
        color: "#e2e8f0",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "10px 12px",
          borderBottom: "1px solid rgba(148, 163, 184, 0.16)",
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600 }}>
          <DownloadOutlined style={{ color: "#38bdf8" }} />
          <span>导出下载任务</span>
          <Tag
            color={activeCount > 0 ? "blue" : "default"}
            style={{ margin: 0, fontSize: 11, lineHeight: "16px" }}
          >
            {activeCount > 0 ? `进行中 ${activeCount}` : `${tasks.length}`}
          </Tag>
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          {hasFinished && (
            <Button
              size="small"
              type="text"
              style={{ color: "#94a3b8", fontSize: 11.5, padding: "0 6px" }}
              onClick={() => clearFinishedExportDownloads()}
            >
              清空已完成
            </Button>
          )}
          <Button
            size="small"
            type="text"
            icon={<MinusOutlined />}
            title="收起至后台静默下载"
            style={{ color: "#cbd5e1", fontSize: 11.5, padding: "0 6px" }}
            onClick={() => setExportDockMinimized(true)}
          >
            后台静默
          </Button>
        </div>
      </div>

      <div
        style={{
          maxHeight: 320,
          overflowY: "auto",
          padding: "10px 12px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        {tasks.map((task) => {
          const isRunning =
            task.status === "preparing" ||
            task.status === "packing" ||
            task.status === "downloading";
          const progressStatus =
            task.status === "done"
              ? "success"
              : task.status === "error"
                ? "exception"
                : isRunning
                  ? "active"
                  : "normal";

          return (
            <div
              key={task.id}
              style={{
                padding: "9px 10px",
                borderRadius: 9,
                background: "rgba(30, 41, 59, 0.72)",
                border: "1px solid rgba(148, 163, 184, 0.14)",
                display: "flex",
                flexDirection: "column",
                gap: 5,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <div
                  style={{
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "#f1f5f9",
                  }}
                >
                  {task.status === "done" && (
                    <CheckCircleFilled
                      style={{ color: "#22c55e", marginRight: 5 }}
                    />
                  )}
                  {task.status === "error" && (
                    <CloseCircleFilled
                      style={{ color: "#ef4444", marginRight: 5 }}
                    />
                  )}
                  {task.title}
                </div>
                {renderStatusTag(task)}
              </div>

              <div
                style={{
                  fontSize: 11,
                  color: "#94a3b8",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {task.projectName}
              </div>

              <Progress
                percent={task.percent}
                status={progressStatus}
                size="small"
                strokeColor={{ from: "#38bdf8", to: "#6366f1" }}
                railColor="rgba(148, 163, 184, 0.18)"
                style={{ margin: 0 }}
              />

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  fontSize: 11.5,
                  color: task.status === "error" ? "#fca5a5" : "#cbd5e1",
                }}
              >
                <span
                  style={{
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={task.stageText}
                >
                  {task.stageText}
                </span>
                <span style={{ flexShrink: 0, display: "inline-flex", gap: 4 }}>
                  {isRunning && (
                    <Button
                      size="small"
                      type="link"
                      danger
                      style={{ padding: 0, height: 18, fontSize: 11.5 }}
                      onClick={() => cancelExportDownload(task.id)}
                    >
                      取消
                    </Button>
                  )}
                  {task.status === "done" && task.blobUrl && (
                    <Button
                      size="small"
                      type="link"
                      icon={<SaveOutlined />}
                      style={{ padding: 0, height: 18, fontSize: 11.5 }}
                      onClick={() => resaveExportDownload(task.id)}
                    >
                      再次保存
                    </Button>
                  )}
                  {!isRunning && (
                    <Button
                      size="small"
                      type="text"
                      icon={<CloseOutlined style={{ fontSize: 10 }} />}
                      aria-label="关闭任务"
                      style={{
                        color: "#94a3b8",
                        padding: "0 2px",
                        height: 18,
                        width: 18,
                        minWidth: 18,
                      }}
                      onClick={() => removeExportDownload(task.id)}
                    />
                  )}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
