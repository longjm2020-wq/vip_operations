import { z } from "zod";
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
import { audit, command, fail, parse, type Context } from "../../core.js";
import { clearProviderQuotaCooldown } from "../../ai-quota-cooldown.js";
import { aiFetch } from "../../ai-metering.js";
import { requireAIConfiguration } from "../analytics/ai.js";
import {
  decryptSecret,
  encryptSecret,
  encryptionReady,
} from "../analytics/secrets.js";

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
export const bailianChatReady = (s?: Row) =>
  Boolean(
    encryptionReady() &&
    s?.enabled &&
    s.api_key_encrypted &&
    s.verified_at &&
    /^ws-[a-z0-9]{8,64}$/.test(s.workspace_id),
  );
export async function bailianChatConnection() {
  const s = await one(
    db,
    "SELECT * FROM public.bailian_chat_settings WHERE id=1",
  );
  if (!bailianChatReady(s))
    fail("AI_NOT_READY", "请管理员先启用并验证百炼聊天连接", 503);
  return s!;
}
const schema = z
  .object({
    version: z.number().int().nonnegative(),
    enabled: z.boolean(),
    workspaceId: z
      .string()
      .trim()
      .regex(/^ws-[a-z0-9]{8,64}$/),
    apiKey: z
      .union([
        z.literal(""),
        z
          .string()
          .trim()
          .min(20)
          .max(512)
          .regex(/^sk-[A-Za-z0-9._-]+$/),
      ])
      .optional(),
    useSavedQwenConnection: z.boolean().default(false),
    clearKey: z.boolean().default(false),
  })
  .strict();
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
  try {
    const row = await one(
      db,
      "SELECT * FROM public.bailian_chat_settings WHERE id=1",
    );
    return catalogModelsFromRow(row);
  } catch {
    return catalogModelsFromRow(undefined);
  }
}
export async function readBailianChat(c: Context) {
  requireAIConfiguration(c);
  return view(
    (await one(db, "SELECT * FROM public.bailian_chat_settings WHERE id=1"))!,
  );
}
export async function saveBailianChat(c: Context, input: unknown) {
  requireAIConfiguration(c);
  const b = parse(schema, input);
  if (
    [Boolean(b.apiKey), b.useSavedQwenConnection, b.clearKey].filter(Boolean)
      .length > 1
  )
    fail("BAILIAN_KEY_INVALID", "填写、复用或清除密钥只能选择一种", 400);
  return command(c, "bailian-chat.settings", b, async (tx) => {
    const old = (await one(
      tx,
      "SELECT * FROM public.bailian_chat_settings WHERE id=1 FOR UPDATE",
    ))!;
    if (old.version !== b.version)
      fail("VERSION_CONFLICT", "连接已被更新，请刷新后重试", 409);
    let key = b.apiKey;
    if (b.useSavedQwenConnection) {
      const qwen = await one(
        tx,
        "SELECT qwen_workspace_id,qwen_api_key_encrypted FROM public.assistant_realtime_settings WHERE id=1",
      );
      if (
        !qwen?.qwen_api_key_encrypted ||
        qwen.qwen_workspace_id !== b.workspaceId
      )
        fail(
          "BAILIAN_REUSE_UNAVAILABLE",
          "已保存的百炼连接不可复用，请刷新并核对业务空间",
          409,
        );
      key = decryptSecret(qwen.qwen_api_key_encrypted);
    }
    if (key?.startsWith("sk-or-"))
      fail("BAILIAN_KEY_INVALID", "请使用百炼 API Key", 400);
    const encrypted = b.clearKey
      ? null
      : key
        ? encryptSecret(key)
        : old.api_key_encrypted;
    if (b.enabled && !encrypted)
      fail("BAILIAN_KEY_MISSING", "请先保存百炼 API Key", 400);
    const saved = (await one(
      tx,
      `UPDATE public.bailian_chat_settings SET enabled=$1,workspace_id=$2,api_key_encrypted=$3,
      verified_at=NULL,verified_models='{}'::jsonb,error_note='',last_test_at=NULL,version=version+1,updated_by=$4::bigint,updated_at=now() WHERE id=1 RETURNING *`,
      b.enabled && !b.clearKey,
      b.workspaceId,
      encrypted,
      c.actor.id,
    ))!;
    await audit(
      tx,
      c,
      "BAILIAN_CHAT_SETTINGS",
      "bailian_chat_settings",
      1,
      {
        enabled: old.enabled,
        workspaceId: old.workspace_id,
        configured: !!old.api_key_encrypted,
      },
      {
        enabled: saved.enabled,
        workspaceId: saved.workspace_id,
        configured: !!saved.api_key_encrypted,
      },
    );
    return view(saved, tx);
  }).then((result) => {
    clearProviderQuotaCooldown("bailian");
    return result;
  });
}
/** 同步当前百炼北京业务空间下可用的聊天模型目录 */
export async function syncBailianChatModels(
  c: Context,
): Promise<BailianChatStatus> {
  requireAIConfiguration(c);
  const s = await one(
    db,
    "SELECT * FROM public.bailian_chat_settings WHERE id=1",
  );
  if (
    !encryptionReady() ||
    !s?.enabled ||
    !s.api_key_encrypted ||
    !/^ws-[a-z0-9]{8,64}$/.test(s.workspace_id)
  ) {
    fail(
      "BAILIAN_NOT_READY",
      "请先启用并保存百炼北京业务空间 ID 与 API Key",
      409,
    );
  }
  const signal = AbortSignal.timeout(20000);
  const response = await fetch(bailianModelsEndpoint(s.workspace_id), {
    redirect: "error",
    signal,
    headers: {
      Authorization: "Bearer " + decryptSecret(s.api_key_encrypted),
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    fail(
      "BAILIAN_CATALOG_FAILED",
      `同步百炼模型目录失败（HTTP ${response.status}），请核对业务空间与密钥权限`,
      502,
    );
  }
  const payload = await response.json();
  const models = normalizeBailianChatCatalog(payload);
  if (!models.length) {
    fail(
      "BAILIAN_CATALOG_INVALID",
      "百炼业务空间未返回可用的聊天模型目录",
      502,
    );
  }
  const saved = await one(
    db,
    `UPDATE public.bailian_chat_settings
     SET model_catalog=$2::jsonb,catalog_at=now(),error_note=''
     WHERE id=1 AND enabled AND version=$1 RETURNING *`,
    s.version,
    JSON.stringify(models),
  );
  if (!saved) {
    fail("VERSION_CONFLICT", "百炼连接已被修改，请刷新后重试同步", 409);
  }
  return view(saved);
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
  s: Row,
  body: Row,
  signal: AbortSignal,
  targetModel: string = bailianChatModel,
) {
  return aiFetch("assistant_chat", bailianChatEndpoint(s.workspace_id), {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      Authorization: "Bearer " + decryptSecret(s.api_key_encrypted),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(bailianChatBody(body, targetModel)),
  });
}
async function probe(s: Row, body: Row, targetModel: string) {
  const response = await postBailianChat(
    s,
    body,
    AbortSignal.timeout(60000),
    targetModel,
  );
  if (!response.ok) {
    await response.body?.cancel();
    fail(
      "BAILIAN_CHAT_TEST_FAILED",
      `百炼聊天验证失败（HTTP ${response.status}），请核对模型授权与额度`,
      502,
    );
  }
  const payload = await response.json();
  if (
    payload.model !== targetModel ||
    !payload.id ||
    !payload.choices?.[0]?.message ||
    payload.choices[0].message.refusal
  )
    fail(
      "BAILIAN_CHAT_TEST_FAILED",
      "百炼未返回指定型号的有效响应，未标记接通",
      502,
    );
  return payload.choices[0];
}
const testInputSchema = z
  .object({
    model: z.string().trim().min(1).max(120).optional(),
  })
  .strict()
  .optional();

export async function testBailianChat(c: Context, input?: unknown) {
  requireAIConfiguration(c);
  const parsed = input === undefined ? undefined : parse(testInputSchema, input);
  const explicitModel = parsed?.model;
  const targetModel = explicitModel || bailianChatModel;
  const isExplicitOther = Boolean(
    explicitModel && explicitModel !== bailianChatModel,
  );
  if (isExplicitOther) {
    const current = await one(
      db,
      "SELECT * FROM public.bailian_chat_settings WHERE id=1",
    );
    const catalogList = catalogModelsFromRow(current);
    if (!catalogList.some((m) => m.model === targetModel && m.available)) {
      fail("BAILIAN_MODEL_UNAVAILABLE", "请选择百炼目录中的聊天模型", 400);
    }
  }
  const cooldownSql = isExplicitOther
    ? "interval '2 seconds'"
    : "interval '1 minute'";
  const s = await one(
    db,
    `UPDATE public.bailian_chat_settings SET last_test_at=now() WHERE id=1 AND enabled
    AND api_key_encrypted IS NOT NULL AND (last_test_at IS NULL OR last_test_at<now()-${cooldownSql}) RETURNING *`,
  );
  if (!s)
    fail(
      "BAILIAN_CHAT_TEST_BUSY",
      isExplicitOther
        ? "请稍候再验证，未重复提交"
        : "请先保存并启用连接；重复验证至少间隔一分钟",
      409,
    );
  try {
    const catalogItem = catalogModelsFromRow(s).find(
      (m) => m.model === targetModel,
    );
    const useVision = catalogItem
      ? catalogItem.vision
      : targetModel === bailianChatModel;
    // A fixed synthetic image tests vision without sending business or personal data.
    const image =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAlklEQVRoge2SwQkAMBCD3H9pu0M/chBwACMBPA65gRtAXtFdiLuQG7gB5BXdhbgLuYEbQF7RXYi7kBu4AeQV3YW4C7mBG0Be0V2Iu5AbuAHkFd2FuAu5gRtAXtFdiLuQG7gB5BXdhbgLuYEbQF7RXYi7kBu4AeQV3YW4C7mBG0Be0V2Iu5AbuAHkFd2FuAu5gRtAXvGfB8f88OLUsm3FAAAAAElFTkSuQmCC";
    const first = await probe(
      s,
      {
        max_tokens: 128,
        messages: [
          {
            role: "user",
            content: useVision
              ? [
                  {
                    type: "text",
                    text: "Identify the solid image color. Call connection_probe with color blue, red or other. This is a connection test.",
                  },
                  { type: "image_url", image_url: { url: image } },
                ]
              : "Identify the test signal. Call connection_probe with color blue, red or other. This is a connection test.",
          },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "connection_probe",
              description: "Report the color of the test image",
              parameters: {
                type: "object",
                properties: {
                  color: { type: "string", enum: ["blue", "red", "other"] },
                },
                required: ["color"],
                additionalProperties: false,
              },
            },
          },
        ],
        tool_choice: { type: "function", function: { name: "connection_probe" } },
      },
      targetModel,
    );
    const calls = first.message.tool_calls;
    if (
      first.finish_reason !== "tool_calls" ||
      calls?.length !== 1 ||
      !calls[0].id ||
      calls[0].function?.name !== "connection_probe" ||
      (useVision && JSON.parse(calls[0].function.arguments).color !== "blue")
    )
      throw Error("视觉或工具调用验证未通过");
    const second = await probe(
      s,
      {
        max_tokens: 128,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              'Return a JSON object with only {"ok":true} after the test tool reports success.',
          },
          { role: "user", content: "Test the tool result and JSON response." },
          { role: "assistant", content: null, tool_calls: calls },
          {
            role: "tool",
            tool_call_id: calls[0].id,
            content: '{"success":true}',
          },
        ],
      },
      targetModel,
    );
    if (
      second.finish_reason !== "stop" ||
      JSON.parse(second.message.content).ok !== true
    )
      throw Error("JSON 回复验证未通过");
    const saved = await one(
      db,
      `UPDATE public.bailian_chat_settings
       SET verified_at=now(),
           verified_models=jsonb_set(COALESCE(verified_models,'{}'::jsonb), ARRAY[$2::text], to_jsonb(now()::text)),
           error_note=''
       WHERE id=1 AND version=$1 RETURNING *`,
      s.version,
      targetModel,
    );
    if (!saved)
      fail("VERSION_CONFLICT", "验证期间连接已更新，请重新验证当前连接", 409);
    return view(saved);
  } catch (error) {
    const note =
      "验证失败，请核对北京业务空间、对应型号权限与额度后重试。";
    await db.$executeRawUnsafe(
      isExplicitOther
        ? `UPDATE public.bailian_chat_settings
           SET verified_models=COALESCE(verified_models,'{}'::jsonb)-$3::text, error_note=$2
           WHERE id=1 AND version=$1`
        : `UPDATE public.bailian_chat_settings
           SET verified_at=NULL, verified_models=COALESCE(verified_models,'{}'::jsonb)-$3::text, error_note=$2
           WHERE id=1 AND version=$1`,
      s.version,
      note,
      targetModel,
    );
    if (error && typeof error === "object" && "getStatus" in error) throw error;
    fail("BAILIAN_CHAT_TEST_FAILED", note, 502);
  }
}
