import { db, one, rows } from "../../../../../packages/database/src/index.js";
import {
  assistantPluginSettingsInputSchema,
  defaultPluginSettings,
  normalizePluginHooks,
  PLUGIN_SKILL_DOCUMENTS,
  preferredBrowserSurfaceValues,
  type AssistantPluginCenterState,
  type AssistantPluginSettings,
  type PreferredBrowserSurface,
} from "../../../../../packages/contracts/src/assistant-plugins.js";
import { parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";

function toPreferredSurface(value: unknown): PreferredBrowserSurface {
  const s = String(value || "auto");
  return (preferredBrowserSurfaceValues as readonly string[]).includes(s)
    ? (s as PreferredBrowserSurface)
    : "auto";
}

function normalizeAllowedApps(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed.slice(0, 80));
    if (out.length >= 40) break;
  }
  return out;
}

/** 读取当前用户的插件策略配置；未配置或表未初始化时安全回退至默认策略 */
export async function readAssistantPluginSettings(
  c: Context,
): Promise<AssistantPluginSettings> {
  try {
    const row = await one(
      db,
      `SELECT computer_use_enabled, allowed_apps, confirm_sensitive_actions, allow_occluded_capture,
              browser_enabled, preferred_browser_surface, prefer_api_over_browser, strict_explicit_browser, hooks
         FROM public.personal_assistant_plugin_settings
        WHERE user_id = $1::bigint`,
      c.actor.id,
    );
    if (!row) return defaultPluginSettings();
    return {
      computerUseEnabled: Boolean(row.computer_use_enabled),
      allowedApps: normalizeAllowedApps(row.allowed_apps),
      confirmSensitiveActions: Boolean(row.confirm_sensitive_actions),
      allowOccludedCapture: Boolean(row.allow_occluded_capture),
      browserEnabled: Boolean(row.browser_enabled),
      preferredBrowserSurface: toPreferredSurface(
        row.preferred_browser_surface,
      ),
      preferApiOverBrowser: Boolean(row.prefer_api_over_browser),
      strictExplicitBrowser: Boolean(row.strict_explicit_browser),
      hooks: normalizePluginHooks(row.hooks),
    };
  } catch {
    return defaultPluginSettings();
  }
}

/** 查询工作台「插件中心」完整状态（含 Computer Use 已配对设备实时状态与技能文档） */
export async function getAssistantPluginCenterState(
  c: Context,
): Promise<AssistantPluginCenterState> {
  requireAssistant(c);
  const [settings, deviceRows] = await Promise.all([
    readAssistantPluginSettings(c),
    rows(
      db,
      `SELECT id::text AS id, name, platform, client_version,
              (last_seen_at > now() - interval '25 seconds' AND revoked_at IS NULL AND expires_at > now()) AS online,
              (authorization_id IS NOT NULL) AS cross_window_authorized
         FROM public.assistant_desktop_devices
        WHERE user_id = $1::bigint AND revoked_at IS NULL
        ORDER BY last_seen_at DESC NULLS LAST, created_at DESC
        LIMIT 12`,
      c.actor.id,
    ).catch(() => []),
  ]);

  const devices = deviceRows.map((d) => ({
    id: String(d.id),
    name: String(d.name || "未命名电脑"),
    platform: String(d.platform || "windows"),
    online: Boolean(d.online),
    crossWindowAuthorized: Boolean(d.cross_window_authorized),
    version: String(d.client_version || ""),
  }));

  return {
    settings,
    skills: PLUGIN_SKILL_DOCUMENTS,
    computerUseRuntime: {
      onlineDeviceCount: devices.filter((d) => d.online).length,
      authorizedDeviceCount: devices.filter((d) => d.crossWindowAuthorized)
        .length,
      devices,
    },
  };
}

/** 持久化保存当前用户的 Computer Use / Browser 插件配置与生命周期钩子 */
export async function saveAssistantPluginSettings(
  c: Context,
  input: unknown,
): Promise<AssistantPluginCenterState> {
  requireAssistant(c);
  const parsed = parse(assistantPluginSettingsInputSchema, input);
  const normalizedAllowedApps = normalizeAllowedApps(parsed.allowedApps);
  const normalizedHooks = normalizePluginHooks(parsed.hooks);
  await db.$executeRawUnsafe(
    `INSERT INTO public.personal_assistant_plugin_settings (
        user_id, computer_use_enabled, allowed_apps, confirm_sensitive_actions, allow_occluded_capture,
        browser_enabled, preferred_browser_surface, prefer_api_over_browser, strict_explicit_browser, hooks, updated_at
      ) VALUES ($1::bigint, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10::jsonb, now())
      ON CONFLICT (user_id) DO UPDATE SET
        computer_use_enabled = EXCLUDED.computer_use_enabled,
        allowed_apps = EXCLUDED.allowed_apps,
        confirm_sensitive_actions = EXCLUDED.confirm_sensitive_actions,
        allow_occluded_capture = EXCLUDED.allow_occluded_capture,
        browser_enabled = EXCLUDED.browser_enabled,
        preferred_browser_surface = EXCLUDED.preferred_browser_surface,
        prefer_api_over_browser = EXCLUDED.prefer_api_over_browser,
        strict_explicit_browser = EXCLUDED.strict_explicit_browser,
        hooks = EXCLUDED.hooks,
        updated_at = now()`,
    c.actor.id,
    parsed.computerUseEnabled,
    JSON.stringify(normalizedAllowedApps),
    parsed.confirmSensitiveActions,
    parsed.allowOccludedCapture,
    parsed.browserEnabled,
    parsed.preferredBrowserSurface,
    parsed.preferApiOverBrowser,
    parsed.strictExplicitBrowser,
    JSON.stringify(normalizedHooks),
  );
  return getAssistantPluginCenterState(c);
}
