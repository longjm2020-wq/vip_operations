import { readFile } from "node:fs/promises";
import path from "node:path";
import { db, rows } from "../../../../../packages/database/src/index.js";
import type {
  WorkspaceHealthItem,
  WorkspaceHealthReport,
  WorkspaceHealthStatus,
} from "../../../../../packages/contracts/src/personal-assistant.js";
import { runWithAiUser } from "../../ai-user-context.js";
import type { Context } from "../../core.js";
import { subscriptionOnline } from "../../subscription-inference.js";
import { isAiHubMixBaseUrl } from "../../../../../packages/contracts/src/smart-models.js";
import { encryptionReady } from "../analytics/secrets.js";
import { requireAssistant } from "./assistant-memory.js";
import { readDictationStatus } from "./assistant-voice.js";

/** 读取服务端发布的最新 Windows 桌面端版本号（失败时返回空串不阻塞体检）。 */
async function readLatestDesktopReleaseVersion(): Promise<string> {
  const candidates = [
    path.resolve(process.cwd(), "public/downloads/xuti-desktop-release.json"),
    path.resolve(process.cwd(), "dist/web/downloads/xuti-desktop-release.json"),
  ];
  for (const filePath of candidates) {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as { version?: unknown };
      if (typeof parsed.version === "string" && /^\d+\.\d+\.\d+$/.test(parsed.version)) {
        return parsed.version;
      }
    } catch {
      /* 继续尝试下一个候选路径 */
    }
  }
  return "";
}

/**
 * 聚合个人工作台 4 项核心生命体征（纯只读、零外部付费调用）：
 * 1) 个人订阅主通道 2) 云端语音听写 3) 本机桌面助手 4) 算力中转站兜底。
 */
export async function readWorkspaceHealth(
  c: Context,
): Promise<WorkspaceHealthReport> {
  requireAssistant(c);
  return runWithAiUser(
    {
      userId: c.actor.id,
      username: c.actor.username,
      roleCodes: c.actor.roleCodes,
    },
    async () => {
      const [subOnline, dictation, relayList, desktopRowList, latestVersion] =
        await Promise.all([
          subscriptionOnline().catch(() => false),
          readDictationStatus(c).catch(() => ({
            ready: false,
            maxSeconds: 25,
            message: "听写状态检查失败",
          })),
          rows(
            db,
            "SELECT base_url FROM public.ai_relay_stations WHERE enabled AND api_key_encrypted IS NOT NULL",
          ).catch(() => []),
          rows(
            db,
            `SELECT name,
                    authorization_id IS NOT NULL AS authorized,
                    (last_seen_at > now() - interval '60 seconds') AS online,
                    coalesce(engine_seen_at > now() - interval '60 seconds', false) AS engine_ready
               FROM public.assistant_desktop_devices
              WHERE user_id=$1::bigint
                AND token_hash IS NOT NULL
                AND revoked_at IS NULL
                AND expires_at > now()
              ORDER BY last_seen_at DESC NULLS LAST`,
            c.actor.id,
          ).catch(() => []),
          readLatestDesktopReleaseVersion(),
        ]);

      const nonAiHubMixRelays = relayList.filter(
        (r) => !isAiHubMixBaseUrl(String(r.base_url || "")),
      ).length;
      const totalRelays = relayList.length;

      const onlineDesktops = desktopRowList.filter((d) => Boolean(d.online));
      const authorizedOnline = onlineDesktops.filter((d) =>
        Boolean(d.authorized),
      );
      const engineReadyOnline = onlineDesktops.filter((d) =>
        Boolean(d.engine_ready),
      );

      const isSuperAdmin = Boolean(c.actor.roleCodes?.includes("SUPER_ADMIN"));
      const items: WorkspaceHealthItem[] = [
        {
          key: "subscription",
          label: "个人订阅主通道",
          status: subOnline ? "healthy" : "offline",
          summary: subOnline
            ? `Codex / Antigravity 推理节点在线${onlineDesktops.length ? `（${onlineDesktops.length} 台设备活跃）` : ""}`
            : "当前离线，打开小序桌面端登录账号即可恢复零成本推理",
          ...(!subOnline
            ? {
                actionLabel: "去连接订阅",
                actionHref: "/my-workspace?assistant=engines",
              }
            : {}),
        },
        {
          key: "voice",
          label: "语音听写服务",
          status: dictation.ready ? "healthy" : "degraded",
          summary: dictation.ready
            ? dictation.message
            : "云端听写暂未就绪，已自动启用浏览器本地实时听写兜底",
          ...(!dictation.ready && isSuperAdmin
            ? {
                actionLabel: "配置云端听写",
                actionHref: "/settings/ai",
              }
            : {}),
        },
        {
          key: "desktop",
          label: "Windows 桌面助手",
          status:
            onlineDesktops.length === 0
              ? "offline"
              : authorizedOnline.length === 0
                ? "degraded"
                : "healthy",
          summary:
            onlineDesktops.length === 0
              ? "暂无在线桌面助手，本机文件处理与桌面副驾暂不可用"
              : authorizedOnline.length === 0
                ? `${onlineDesktops.length} 台在线，尚未授权跨窗口操控`
                : `${authorizedOnline.length} 台已授权就绪${engineReadyOnline.length > 0 ? " · 执行器在线" : ""}${latestVersion ? `（最新 v${latestVersion}）` : ""}`,
          ...(onlineDesktops.length === 0 || authorizedOnline.length === 0
            ? {
                actionLabel: "管理电脑",
                actionHref: "/my-workspace?assistant=desktop",
              }
            : {}),
        },
        {
          key: "relay",
          label: "算力中转站兜底",
          status: !encryptionReady()
            ? "offline"
            : nonAiHubMixRelays > 0 || subOnline
              ? "healthy"
              : "degraded",
          summary: !encryptionReady()
            ? "服务端凭据加密未配置，请联系管理员"
            : nonAiHubMixRelays > 0
              ? `已启用 ${nonAiHubMixRelays} 个常规中转站（含多模态/备用通道）`
              : subOnline
                ? `当前由个人订阅主通道承载，算力中转站按需启用${totalRelays > 0 ? `（已配 ${totalRelays} 个手动专用站）` : ""}`
                : totalRelays > 0
                  ? `已启用 ${totalRelays} 个手动专用中转站（仅显式绑定生效）`
                  : "未启用额外中转站；常规对话仍可由个人订阅主通道承载",
          ...(nonAiHubMixRelays === 0 && !subOnline && isSuperAdmin
            ? {
                actionLabel: "模型管理",
                actionHref: "/settings/ai",
              }
            : {}),
        },
      ];

      const hasOffline = items.some((i) => i.status === "offline");
      const hasDegraded = items.some((i) => i.status === "degraded");
      const overall: WorkspaceHealthStatus = hasOffline
        ? "offline"
        : hasDegraded
          ? "degraded"
          : "healthy";

      return {
        overall,
        checkedAt: new Date().toISOString(),
        ...(latestVersion ? { latestDesktopVersion: latestVersion } : {}),
        items,
      };
    },
  );
}
