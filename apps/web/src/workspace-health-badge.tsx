import { useEffect, useState } from "react";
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
import { probeSkydiveCompanion } from "./skydive-companion-client";
import { SUBSCRIPTION_ONLINE_EVENT } from "./subscription-stream";

const STATUS_META: Record<
  WorkspaceHealthStatus,
  { color: string; dot: string; label: string }
> = {
  healthy: { color: "#22c55e", dot: "#22c55e", label: "就绪" },
  degraded: { color: "#f59e0b", dot: "#f59e0b", label: "待关注" },
  offline: { color: "#ef4444", dot: "#ef4444", label: "离线" },
};

/** 比较两个三段式语义版本号，a < b 返回负数。 */
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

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
  // 可选探测本机 Skydive 实况伴侣；仅在弹窗内温和展示，绝不影响顶栏总灯状态。
  const companion = useQuery({
    queryKey: ["skydive-companion-health"],
    queryFn: () => probeSkydiveCompanion(1200),
    refetchInterval: 3 * 60 * 1000,
    staleTime: 60 * 1000,
    retry: false,
  });

  useEffect(() => {
    const onSubscriptionOnline = () => {
      void health.refetch();
    };
    window.addEventListener(SUBSCRIPTION_ONLINE_EVENT, onSubscriptionOnline);
    return () => {
      window.removeEventListener(
        SUBSCRIPTION_ONLINE_EVENT,
        onSubscriptionOnline,
      );
    };
  }, [health.refetch]);

  if (health.isError && !health.data) return null;
  const report = health.data;
  const localDesktopVersion =
    typeof window !== "undefined" ? window.xutiDesktop?.version?.trim() || "" : "";
  const desktopNeedsUpdate = Boolean(
    localDesktopVersion &&
      report?.latestDesktopVersion &&
      /^\d+\.\d+\.\d+$/.test(localDesktopVersion) &&
      compareVersions(localDesktopVersion, report.latestDesktopVersion) < 0,
  );
  const displayItems = (report?.items || []).map((item) =>
    item.key === "desktop" && desktopNeedsUpdate && report?.latestDesktopVersion
      ? {
          ...item,
          status:
            item.status === "offline"
              ? ("offline" as const)
              : ("degraded" as const),
          summary: `当前客户端 v${localDesktopVersion} 落后于最新 v${report.latestDesktopVersion}，建议升级以启用完整能力`,
          actionLabel: "去升级",
          actionHref: "/my-workspace?assistant=desktop",
        }
      : item,
  );
  const issueCount = displayItems.filter((i) => i.status !== "healthy").length;
  const overall: WorkspaceHealthStatus = displayItems.some(
    (i) => i.status === "offline",
  )
    ? "offline"
    : displayItems.some((i) => i.status === "degraded")
      ? "degraded"
      : report?.overall ?? "degraded";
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
          icon={<ReloadOutlined spin={health.isFetching || companion.isFetching} />}
          onClick={() => {
            void health.refetch();
            void companion.refetch();
          }}
          style={{ color: "#93c5fd" }}
        >
          重新体检
        </Button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {displayItems.map((item) => {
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
        <div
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
              {companion.data ? (
                <CheckCircleFilled style={{ color: "#22c55e" }} />
              ) : (
                <ExclamationCircleFilled style={{ color: "#64748b" }} />
              )}
              本机 Skydive 实况伴侣（可选）
            </span>
            <Tag
              color={companion.data ? "success" : "default"}
              style={{ margin: 0, fontSize: 11, lineHeight: "16px" }}
            >
              {companion.data ? "已就绪" : "未启动"}
            </Tag>
          </div>
          <div style={{ fontSize: 11.5, color: "#cbd5e1", lineHeight: 1.45 }}>
            {companion.data
              ? `本机 v${companion.data.version} 已连通（127.0.0.1:17890），支持悬浮条语音/看屏与后台采集`
              : "未检测到本机 Skydive 伴侣（可选，不影响工作台其他功能）"}
          </div>
          {companion.data && (
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button
                size="small"
                type="link"
                style={{ padding: 0, height: 20, fontSize: 11.5 }}
                onClick={() => {
                  setOpen(false);
                  navigate("/my-workspace?assistant=desktop");
                }}
              >
                去使用 <RightOutlined style={{ fontSize: 10 }} />
              </Button>
            </div>
          )}
        </div>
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
          gap: 5,
          height: 26,
          padding: "0 9px",
          borderRadius: 999,
          background: "rgba(15, 23, 42, 0.85)",
          border: "1px solid rgba(148, 163, 184, 0.24)",
          color: "#e2e8f0",
          fontSize: 12,
          cursor: "pointer",
          whiteSpace: "nowrap",
          flexShrink: 0,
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
              ? "就绪"
              : `${meta.label}(${issueCount})`
            : "体检"}
        </span>
      </button>
    </Popover>
  );
}
