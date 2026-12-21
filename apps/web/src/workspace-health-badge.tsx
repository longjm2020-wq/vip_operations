import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Popover, Tag } from "antd";
import {
  CheckCircleFilled,
  CloseCircleFilled,
  ExclamationCircleFilled,
  ReloadOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { useNavigate } from "react-router-dom";
import type {
  WorkspaceHealthReport,
  WorkspaceHealthStatus,
} from "../../../packages/contracts/src/personal-assistant";
import { api } from "./api";

const STATUS_META: Record<
  WorkspaceHealthStatus,
  { color: string; dot: string; label: string }
> = {
  healthy: { color: "#22c55e", dot: "#22c55e", label: "全链路就绪" },
  degraded: { color: "#f59e0b", dot: "#f59e0b", label: "需关注" },
  offline: { color: "#ef4444", dot: "#ef4444", label: "离线/待处理" },
};

/**
 * 顶栏全局健康自检指示灯：每 3 分钟静默探测订阅、听写、桌面助手与中转站状态，
 * 点击弹出深色实底诊断卡并提供一键修复跳转。
 */
export function WorkspaceHealthBadge() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const health = useQuery<WorkspaceHealthReport>({
    queryKey: ["workspace-health-check"],
    queryFn: async () =>
      (await api("/my-workspace/assistant/health-check"))
        .data as WorkspaceHealthReport,
    refetchInterval: 3 * 60 * 1000,
    staleTime: 60 * 1000,
    retry: 1,
  });

  if (health.isError && !health.data) return null;
  const report = health.data;
  const overall: WorkspaceHealthStatus = report?.overall ?? "degraded";
  const issueCount = report
    ? report.items.filter((i) => i.status !== "healthy").length
    : 0;
  const meta = STATUS_META[overall];

  const content = (
    <div
      style={{
        width: 316,
        display: "flex",
        flexDirection: "column",
        gap: 10,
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
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: "#f1f5f9" }}>
            工作台全链路自检
          </div>
          <div style={{ fontSize: 11, color: "#94a3b8" }}>
            {report
              ? `更新于 ${new Date(report.checkedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`
              : "正在体检…"}
          </div>
        </div>
        <Button
          size="small"
          type="text"
          icon={<ReloadOutlined spin={health.isFetching} />}
          onClick={() => void health.refetch()}
          style={{ color: "#93c5fd" }}
        >
          重新体检
        </Button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {(report?.items || []).map((item) => {
          const im = STATUS_META[item.status];
          return (
            <div
              key={item.key}
              style={{
                padding: "8px 10px",
                borderRadius: 10,
                background: "rgba(30, 41, 59, 0.92)",
                border: "1px solid rgba(148, 163, 184, 0.16)",
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 12,
                    fontWeight: 600,
                    color: "#e2e8f0",
                  }}
                >
                  {item.status === "healthy" ? (
                    <CheckCircleFilled style={{ color: im.color }} />
                  ) : item.status === "degraded" ? (
                    <ExclamationCircleFilled style={{ color: im.color }} />
                  ) : (
                    <CloseCircleFilled style={{ color: im.color }} />
                  )}
                  {item.label}
                </span>
                <Tag
                  color={
                    item.status === "healthy"
                      ? "success"
                      : item.status === "degraded"
                        ? "warning"
                        : "error"
                  }
                  style={{ margin: 0, fontSize: 11, lineHeight: "16px" }}
                >
                  {item.status === "healthy"
                    ? "就绪"
                    : item.status === "degraded"
                      ? "提醒"
                      : "离线"}
                </Tag>
              </div>
              <div style={{ fontSize: 11.5, color: "#cbd5e1", lineHeight: 1.45 }}>
                {item.summary}
              </div>
              {item.actionHref && item.actionLabel && (
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <Button
                    size="small"
                    type="link"
                    style={{ padding: 0, height: 20, fontSize: 11.5 }}
                    onClick={() => {
                      setOpen(false);
                      navigate(item.actionHref!);
                    }}
                  >
                    {item.actionLabel} <RightOutlined style={{ fontSize: 10 }} />
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomRight"
      content={content}
      styles={{
        container: {
          background: "#0f172a",
          border: "1px solid rgba(148, 163, 184, 0.24)",
          boxShadow: "0 16px 40px rgba(2, 6, 23, 0.65)",
          borderRadius: 12,
          padding: 12,
        },
      }}
    >
      <button
        type="button"
        aria-label="工作台全链路健康自检"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          height: 28,
          padding: "0 10px",
          borderRadius: 999,
          background: "rgba(15, 23, 42, 0.85)",
          border: "1px solid rgba(148, 163, 184, 0.24)",
          color: "#e2e8f0",
          fontSize: 12,
          cursor: "pointer",
          whiteSpace: "nowrap",
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: "50%",
            background: meta.dot,
            boxShadow: `0 0 8px ${meta.dot}`,
            flexShrink: 0,
          }}
        />
        <span>
          {report
            ? issueCount === 0
              ? "全链路就绪"
              : `${meta.label}(${issueCount})`
            : "体检中"}
        </span>
      </button>
    </Popover>
  );
}
