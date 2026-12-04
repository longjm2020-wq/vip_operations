import {
  db,
  one,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  bailianChatModel,
  type BailianChatCatalogModel,
  type BailianChatStatus,
} from "../../../../../packages/contracts/src/bailian-chat.js";
import { fail, type Context } from "../../core.js";
import { requireAIConfiguration } from "../analytics/ai.js";
import { encryptionReady } from "../analytics/secrets.js";

const safeModelIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,119}$/;
const nonChatModelPattern =
  /(?:^|[-_/])(embedding|rerank|tts|asr|cosyvoice|paraformer|sambert|whisper|wanx|wan2|flux|minimax-h3|video|image-edit|t2i|i2v|ocr)(?:$|[-_/0-9.])/i;
const visionChatPattern =
  /deepseek-v4\.1|vl|vision|omni|qvq|qwen3\.8-omni/i;

export function bailianChatEndpoint(workspace: string) {
  if (!/^ws-[a-z0-9]{8,64}$/.test(workspace))
    fail(
      "BAILIAN_WORKSPACE_INVALID",
      "请填写百炼北京业务空间 ID（ws- 开头）",
      400,
    );
  return `https://${workspace}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
}
export function bailianModelsEndpoint(workspace: string) {
  if (!/^ws-[a-z0-9]{8,64}$/.test(workspace))
    fail(
      "BAILIAN_WORKSPACE_INVALID",
      "请填写百炼北京业务空间 ID（ws- 开头）",
      400,
    );
  return `https://${workspace}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models`;
}
const BAILIAN_CHAT_DISABLED_MSG =
  "阿里云百炼聊天模型已停用，百炼/百炼北京仅接入实时语音与复刻配音模型";

export const bailianChatReady = (_s?: Row) => false;
export async function bailianChatConnection(): Promise<Row> {
  fail("BAILIAN_CHAT_DISABLED", BAILIAN_CHAT_DISABLED_MSG, 409);
  throw new Error("unreachable");
}
async function savedQwen(connection: Tx = db) {
  return one(
    connection,
    "SELECT qwen_workspace_id,qwen_api_key_encrypted FROM public.assistant_realtime_settings WHERE id=1",
  );
}

const cleanLabel = (v: unknown, max = 100) =>
  typeof v === "string"
    ? v.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max)
    : "";

/** 清洗并筛选百炼兼容接口返回的聊天模型目录 */
export function normalizeBailianChatCatalog(
  payload: unknown,
): Array<Omit<BailianChatCatalogModel, "verifiedAt">> {
  const list = (payload as { data?: unknown })?.data;
  if (!Array.isArray(list) || list.length > 3000) {
    fail("BAILIAN_CATALOG_INVALID", "百炼模型目录格式无效", 502);
  }
  const seen = new Set<string>();
  const models: Array<Omit<BailianChatCatalogModel, "verifiedAt">> = [];
  for (const item of list) {
    const rawId = typeof (item as Row)?.id === "string" ? String((item as Row).id).trim() : "";
    if (
      !rawId ||
      rawId.includes("://") ||
      rawId.includes("..") ||
      !safeModelIdPattern.test(rawId) ||
      nonChatModelPattern.test(rawId) ||
      seen.has(rawId)
    ) {
      continue;
    }
    seen.add(rawId);
    const display =
      rawId === bailianChatModel
        ? "DeepSeek V4.1 Flash"
        : cleanLabel((item as Row).name || (item as Row).display_name) || rawId;
    models.push({
      model: rawId,
      name: display,
      vision: visionChatPattern.test(rawId),
      available: true,
    });
  }
  return models;
}

function catalogModelsFromRow(s?: Row): BailianChatCatalogModel[] {
  const verifiedMap =
    s?.verified_models && typeof s.verified_models === "object"
      ? (s.verified_models as Record<string, unknown>)
      : {};
  const legacyVerifiedAt = s?.verified_at
    ? new Date(String(s.verified_at)).toISOString()
    : null;
  const rawList: Array<Partial<BailianChatCatalogModel>> =
    s?.catalog_at && Array.isArray(s.model_catalog) && s.model_catalog.length
      ? s.model_catalog
      : [];
  const result: BailianChatCatalogModel[] = [];
  const seen = new Set<string>();

  const pushEntry = (
    model: string,
    name: string,
    vision: boolean,
    available = true,
  ) => {
    if (!model || seen.has(model)) return;
    seen.add(model);
    const rawVerified = verifiedMap[model];
    const verifiedAt =
      typeof rawVerified === "string" && Number.isFinite(Date.parse(rawVerified))
        ? new Date(rawVerified).toISOString()
        : model === bailianChatModel
          ? legacyVerifiedAt
          : null;
    result.push({ model, name, vision, available, verifiedAt });
  };

  for (const item of rawList) {
    const model = typeof item?.model === "string" ? item.model.trim() : "";
    if (!model || !safeModelIdPattern.test(model)) continue;
    pushEntry(
      model,
      model === bailianChatModel
        ? "DeepSeek V4.1 Flash"
        : cleanLabel(item.name) || model,
      typeof item.vision === "boolean"
        ? item.vision
        : visionChatPattern.test(model),
      item.available !== false,
    );
  }
  if (!seen.has(bailianChatModel)) {
    result.unshift({
      model: bailianChatModel,
      name: "DeepSeek V4.1 Flash",
      vision: true,
      available: true,
      verifiedAt:
        typeof verifiedMap[bailianChatModel] === "string" &&
        Number.isFinite(Date.parse(String(verifiedMap[bailianChatModel])))
          ? new Date(String(verifiedMap[bailianChatModel])).toISOString()
          : legacyVerifiedAt,
    });
  }
  return result;
}

async function view(s: Row, connection: Tx = db): Promise<BailianChatStatus> {
  const reusable = await savedQwen(connection);
  return {
    enabled: s.enabled,
    workspaceId: s.workspace_id,
    model: bailianChatModel,
    endpoint: s.workspace_id ? bailianChatEndpoint(s.workspace_id) : "",
    apiKeyConfigured: Boolean(s.api_key_encrypted),
    encryptionReady: encryptionReady(),
    verifiedAt: s.verified_at ? new Date(s.verified_at).toISOString() : null,
    errorNote: s.error_note,
    version: s.version,
    reuseAvailable: Boolean(
      encryptionReady() &&
      reusable?.qwen_api_key_encrypted &&
      /^ws-[a-z0-9]{8,64}$/.test(reusable.qwen_workspace_id),
    ),
    reuseWorkspaceId: reusable?.qwen_workspace_id || "",
    catalogAt: s.catalog_at ? new Date(s.catalog_at).toISOString() : null,
    models: catalogModelsFromRow(s),
  };
}

export async function readBailianChatCatalogModels(): Promise<
  BailianChatCatalogModel[]
> {
  return [];
}
export async function readBailianChat(c: Context): Promise<BailianChatStatus> {
  requireAIConfiguration(c);
  const s = await one(db, "SELECT * FROM public.bailian_chat_settings WHERE id=1");
  const base = await view(s!, db);
  return {
    ...base,
    enabled: false,
    verifiedAt: null,
    errorNote: BAILIAN_CHAT_DISABLED_MSG,
    models: [],
  };
}
export async function saveBailianChat(
  c: Context,
  _input: unknown,
): Promise<BailianChatStatus> {
  requireAIConfiguration(c);
  fail("BAILIAN_CHAT_DISABLED", BAILIAN_CHAT_DISABLED_MSG, 409);
  throw new Error("unreachable");
}
/** 百炼聊天已停用：不再同步任何百炼聊天模型目录 */
export async function syncBailianChatModels(
  c: Context,
): Promise<BailianChatStatus> {
  requireAIConfiguration(c);
  fail("BAILIAN_CHAT_DISABLED", BAILIAN_CHAT_DISABLED_MSG, 409);
  throw new Error("unreachable");
}

/** Only provider-supported fields cross this boundary; OpenRouter directives never do. */
export function bailianChatBody(
  body: Row,
  targetModel: string = bailianChatModel,
) {
  const {
    provider: _provider,
    reasoning: _reasoning,
    plugins: _plugins,
    ...request
  } = body;
  return {
    ...request,
    model: targetModel,
    stream: false,
    enable_thinking: false,
    ...(request.response_format
      ? { response_format: { type: "json_object" } }
      : {}),
  };
}
export function postBailianChat(
  _s: Row,
  _body: Row,
  _signal: AbortSignal,
  _targetModel: string = bailianChatModel,
): Promise<Response> {
  fail("BAILIAN_CHAT_DISABLED", BAILIAN_CHAT_DISABLED_MSG, 409);
  throw new Error("unreachable");
}

export async function testBailianChat(
  c: Context,
  _input?: unknown,
): Promise<BailianChatStatus> {
  requireAIConfiguration(c);
  fail("BAILIAN_CHAT_DISABLED", BAILIAN_CHAT_DISABLED_MSG, 409);
  throw new Error("unreachable");
}
