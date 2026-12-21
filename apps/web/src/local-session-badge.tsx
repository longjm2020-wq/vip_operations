import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { App, Button, Space, Switch, Tag, Tooltip, Typography } from "antd";
import { DesktopOutlined, ReloadOutlined } from "@ant-design/icons";
import {
  canUseLocalSessionHub,
  checkLocalSession,
  getLocalSessionsStatus,
  isDesktopClient,
  openLocalSessionWindow,
  toggleLocalSessionKeepalive,
  type LocalPlatformSessionState,
  type LocalSessionPlatform,
} from "./desktop-client";
import { when } from "./shared";

const platformNames: Record<LocalSessionPlatform, string> = {
  jushuitan: "聚水潭",
  compass: "魔方罗盘",
  competitor: "唯品会",
};

/**
 * 桌面端本机 WebView2 持久化会话与后台低频保活状态控件。
 * 用于聚水潭同步、魔方罗盘与竞品分析，完全替代旧版云端会话登录入口。
 */
export function LocalSessionBadge({
  platform,
  compact = false,
  onUpdated,
  onStatusChange,
}: {
  platform: LocalSessionPlatform;
  compact?: boolean;
  onUpdated?: () => void;
  onStatusChange?: (status: LocalPlatformSessionState["status"] | undefined) => void;
}) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState("");
  const inDesktop = isDesktopClient();
  const supported = canUseLocalSessionHub();

  const statusQuery = useQuery({
    queryKey: ["local-session-hub-status"],
    queryFn: () => getLocalSessionsStatus(),
    enabled: supported,
    refetchInterval: (query) =>
      query.state.data?.sessions?.[platform]?.status === "READY" ? 30000 : 2500,
    retry: false,
  });

  const info = statusQuery.data?.sessions?.[platform];
  const label = platformNames[platform];

  useEffect(() => {
    onStatusChange?.(info?.status);
  }, [info?.status, onStatusChange]);

  if (!inDesktop) {
    return (
      <Space size={6} wrap>
        <Tag color="blue" icon={<DesktopOutlined />}>
          请使用 XUTI 桌面端本机持久会话
        </Tag>
        <Button size="small" type="link" href="/downloads/xuti-setup.exe" download="xuti-setup.exe">
          下载桌面端安装版
        </Button>
      </Space>
    );
  }

  if (!supported) {
    return (
      <Space size={6} wrap>
        <Tag color="warning">当前桌面端需升级至 v1.10.0+</Tag>
        <Button size="small" type="link" href="/downloads/xuti-setup.exe" download="xuti-setup.exe">
          下载新版安装版
        </Button>
      </Space>
    );
  }

  const stateTag =
    info?.status === "READY"
      ? { color: "success" as const, text: `本机${label}会话已保活` }
      : info?.status === "LOGIN_REQUIRED"
        ? { color: "warning" as const, text: `本机${label}需重新登录` }
        : { color: "default" as const, text: `本机${label}待核验` };

  const handleOpen = async () => {
    setBusy("open");
    try {
      await openLocalSessionWindow(platform);
      message.info(
        platform === "compass"
          ? "已打开本机魔方罗盘窗口，扫码登录后窗口将自动收起，后续更新无需再弹窗"
          : platform === "jushuitan"
            ? "已打开本机聚水潭窗口，登录成功后窗口将自动收起，后续同步将在后台静默自动切换仓库并执行"
            : `已打开本机${label}窗口，登录态将持久保存在本机`,
      );
      await statusQuery.refetch();
      onUpdated?.();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const handleCheck = async () => {
    setBusy("check");
    try {
      const next = await checkLocalSession(platform);
      await statusQuery.refetch();
      if (next.status === "READY") {
        message.success(`本机${label}会话有效，已完成保活续期`);
      } else {
        message.warning(next.note || `请点击「打开本机${label}窗口」完成登录`);
      }
      onUpdated?.();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const handleToggle = async (checked: boolean) => {
    setBusy("toggle");
    try {
      await toggleLocalSessionKeepalive(platform, checked);
      await statusQuery.refetch();
      message.success(
        checked
          ? `已开启${label}后台低频保活（约每 35 分钟随机静默续期）`
          : `已暂停${label}后台低频保活`,
      );
      onUpdated?.();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  if (compact) {
    return (
      <Space size={6} wrap>
        <Tooltip
          title={
            info?.lastKeepaliveAt
              ? `本机 WebView2 持久会话 · 最近保活：${when(info.lastKeepaliveAt)}`
              : info?.note || "本机 WebView2 持久化会话，支持后台低频保活续期"
          }
        >
          <Tag color={stateTag.color} icon={<DesktopOutlined />}>
            {stateTag.text}
          </Tag>
        </Tooltip>
        <Button
          size="small"
          type="link"
          loading={busy === "open"}
          onClick={() => void handleOpen()}
          style={{ paddingInline: 4 }}
        >
          本机登录窗口
        </Button>
        <Button
          size="small"
          type="link"
          icon={<ReloadOutlined />}
          loading={busy === "check"}
          onClick={() => void handleCheck()}
          style={{ paddingInline: 4 }}
        >
          核验续期
        </Button>
      </Space>
    );
  }

  return (
    <Space orientation="vertical" size={8} style={{ width: "100%" }}>
      <Space wrap align="center">
        <Tag color={stateTag.color} icon={<DesktopOutlined />}>
          {stateTag.text}
        </Tag>
        <Button
          size="small"
          loading={busy === "open"}
          onClick={() => void handleOpen()}
        >
          打开本机{label}窗口
        </Button>
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={busy === "check"}
          onClick={() => void handleCheck()}
        >
          立即核验并续期
        </Button>
        <Space size={6}>
          <Switch
            size="small"
            checked={info?.keepaliveEnabled ?? true}
            loading={busy === "toggle"}
            onChange={(checked) => void handleToggle(checked)}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            后台低频保活（28~42分钟随机续期）
          </Typography.Text>
        </Space>
      </Space>
      {info?.lastKeepaliveAt && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          最近保活：{when(info.lastKeepaliveAt)}
          {info.nextKeepaliveAt ? ` · 下次自动续期：${when(info.nextKeepaliveAt)}` : ""}
        </Typography.Text>
      )}
    </Space>
  );
}
