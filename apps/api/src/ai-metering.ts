import { z } from "zod";
import { randomUUID } from "node:crypto";
import { db, one } from "../../../packages/database/src/index.js";
import { isCompatibleModelId } from "./ai-chat-response.js";
import {
  aiFeatures,
  type AiFeatureId,
} from "../../../packages/contracts/src/ai-management.js";
import { agentAiChatError } from "./agentai-chat-error.js";
import { agentAiChatReceiptId } from "./agentai-receipt.js";
import { FAL_LIP_SYNC_MODEL } from "../../../packages/aigc-engine/vendor/cloud/fal-lip-sync.mjs";
import { getCurrentAiUser, normalizeAiUserId } from "./ai-user-context.js";
import { assertUserAiQuota } from "./ai-user-quota.js";

const validFeatures = new Set<string>(aiFeatures.map((feature) => feature.id));
const number = (value: unknown): number | null =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1e15
    ? value
    : null;
const text = (value: unknown, limit = 200) =>
  typeof value === "string" ? value.slice(0, limit) : null;
type Receipt = {
  inputVideoSeconds: number | null;
  outputVideoSeconds: number | null;
  billableImages: number | null;
  voiceOperations: number | null;
  acceptedVoiceOperation: boolean;
  completedVideoTask: boolean;
  characters: number | null;
  input: number | null;
  output: number | null;
  cached: number | null;
  total: number | null;
  amount: number | null;
  unit: string | null;
  credits: number | null;
  creditUnit: string | null;
  model: string | null;
  requestId: string | null;
  failed: boolean;
  pending: boolean;
};
export function providerUsage(
  payload: unknown,
  source: string,
  feature?: AiFeatureId,
): Receipt {
  const data =
    payload && typeof payload === "object"
      ? (payload as Record<string, any>)
      : {};
  const response =
    data.response && typeof data.response === "object"
      ? data.response
      : data.data && typeof data.data === "object"
        ? { ...data, ...data.data }
        : data;
  const usage =
    response.usage && typeof response.usage === "object" ? response.usage : {};
  const input = number(usage.prompt_tokens ?? usage.input_tokens),
    output = number(usage.completion_tokens ?? usage.output_tokens),
    cached = number(
      usage.prompt_tokens_details?.cached_tokens ??
        usage.input_tokens_details?.cached_tokens ??
        usage.cache_read_input_tokens ??
        usage.cached_content_token_count ??
        usage.cached_tokens,
    );
  const microUsd = number(response.actual_cost_micro_usd);
  const agentAiRmb =
    source === "agentai.token6688.com" && usage.cost_currency === "CNY"
      ? number(usage.cost_rmb)
      : null;
  const rawCost = usage.cost ?? usage.total_cost;
  const amount =
    agentAiRmb !== null
      ? agentAiRmb
      : microUsd !== null
        ? microUsd / 1_000_000
        : number(typeof rawCost === "string" && /^\d+(?:\.\d+)?$/.test(rawCost.trim())
            ? Number(rawCost) : rawCost);
  const currency = text(usage.currency ?? usage.cost_currency, 12)?.toUpperCase();
  const unit =
    amount === null
      ? null
      : agentAiRmb !== null
        ? "CNY"
        : microUsd !== null
          ? "USD"
          : source === "openrouter.ai"
            ? "OpenRouter credits"
            : currency && /^[A-Z]{3}$/.test(currency)
              ? currency
              : null;
  const credits = number(usage.credits ?? usage.points);
  const bailian = /^(?:ws|llm)-[a-z0-9]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(
    source,
  );
  const task =
    bailian && response.output && typeof response.output === "object"
      ? response.output
      : {};
  const taskId = text(task.task_id);
  const taskState = text(task.task_status);
  const voiceEnrollment =
    bailian && feature === "commerce_bailian_voice_enrollment";
  const voiceSynthesis =
    bailian &&
    (feature === "commerce_bailian_speech" || feature === "voice_audio");
  const voiceCount = voiceEnrollment ? number(usage.count) : null;
  const voiceOutput = text(task.voice_id, 128);
  let audioHost: string | undefined;
  if (voiceSynthesis && typeof task.audio?.url === "string") {
    try {
      const url = new URL(task.audio.url);
      if (
        ["https:", "http:"].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.port
      )
        audioHost = url.hostname;
    } catch {
      /* invalid receipt media address */
    }
  }
  return {
    inputVideoSeconds: bailian ? number(usage.input_seconds) : null,
    outputVideoSeconds: bailian
      ? number(usage.output_seconds)
      : source === "queue.fal.run" && response.model === FAL_LIP_SYNC_MODEL
        ? number(response.duration)
        : null,
    billableImages: bailian ? number(usage.image_count) : null,
    voiceOperations:
      voiceCount !== null && Number.isInteger(voiceCount) && voiceCount <= 1e9
        ? voiceCount
        : null,
    acceptedVoiceOperation:
      typeof response.request_id === "string" &&
      !!response.request_id &&
      ((voiceEnrollment &&
        !!voiceOutput &&
        /^[A-Za-z0-9_.-]+$/.test(voiceOutput)) ||
        (voiceSynthesis &&
          task.finish_reason === "stop" &&
          audioHost === "dashscope-result-bj.oss-cn-beijing.aliyuncs.com")),
    completedVideoTask: Boolean(
      taskId &&
      taskState === "SUCCEEDED" &&
      typeof task.video_url === "string" &&
      task.video_url.startsWith("https://"),
    ),
    characters: number(usage.characters),
    input,
    output,
    cached:
      cached !== null && input !== null ? Math.min(cached, input) : cached,
    total:
      number(usage.total_tokens) ??
      (input !== null && output !== null ? input + output : null),
    amount: unit ? amount : null,
    unit,
    credits,
    creditUnit: credits === null ? null : `${source}:credits`,
    model: text(response.model),
    requestId: text(
      taskId ??
        // AgentAI clone responses use id for the new voice and task_id for
        // the billed asynchronous task; later receipts must join that task.
        (source === "agentai.token6688.com" ? response.task_id : null) ??
        response.id ??
        response.request_id ??
        response.task_id ??
        response.taskId,
    ),
    failed:
      !!response.error ||
      ["FAILED", "CANCELED", "UNKNOWN"].includes(taskState || "") ||
      (source.endsWith(".maas.aliyuncs.com") &&
        (Boolean(response.code) ||
          Number(response.status_code || 200) >= 400)) ||
      response.status === "failed" ||
      response.state === "failed" ||
      (typeof response.code === "number" && ![0, 200].includes(response.code)),
    pending:
      ["PENDING", "RUNNING"].includes(taskState || "") ||
      [
        "pending",
        "queued",
        "running",
        "processing",
        "downloading",
        "in_progress",
        "created",
        "submitted",
      ].includes(response.status || response.state),
  };
}

/** Only this documented provider uses these billing headers; absent is unknown. */
export function withProviderBillingHeaders(
  payload: unknown,
  source: string,
  headers: Headers,
) {
  if (
    source !== "agentai.token6688.com" ||
    !payload ||
    typeof payload !== "object"
  )
    return payload;
  const value = payload as Record<string, any>;
  const parsed = (name: string) => {
    const raw = headers.get(name);
    return raw !== null && /^\d+(?:\.\d+)?$/.test(raw.trim())
      ? number(Number(raw))
      : null;
  };
  const rmb = parsed("X-TokenGo-Cost-RMB");
  const microUsd = parsed("X-TokenGo-Cost-Micro-USD");
  return {
    ...value,
    ...(microUsd !== null && value.actual_cost_micro_usd === undefined
      ? { actual_cost_micro_usd: microUsd }
      : {}),
    ...(rmb !== null
      ? {
          usage: {
            cost_rmb: rmb,
            cost_currency: "CNY",
            ...(value.usage || {}),
          },
        }
      : {}),
  };
}

async function finish(
  id: string,
  source: string,
  requestedModel: string,
  payload?: unknown,
  chatReceiptId?: string,
  chatErrorCode?: string,
  feature?: AiFeatureId,
) {
  const value = providerUsage(payload, source, feature);
  const requestId = chatReceiptId ?? value.requestId;
  const previous = requestId
    ? await one(
        db,
        "SELECT id,model FROM public.ai_model_usage WHERE source=$1 AND provider_request_id=$2 AND id<>$3::uuid",
        source,
        requestId,
        id,
      )
    : undefined;
  if (previous) {
    // One provider receipt is billed once, including later asynchronous results.
    await finish(
      String(previous.id),
      source,
      previous.model,
      payload,
      chatReceiptId,
      chatErrorCode,
      feature,
    );
    await db.$queryRawUnsafe(
      "UPDATE public.ai_model_usage SET completed_at=now() WHERE id=$1::uuid",
      id,
    );
    return;
  }
  // Successful HTTP alone does not establish that a selected model ran.
  const confirmed =
    value.acceptedVoiceOperation ||
    (!value.pending &&
      value.completedVideoTask &&
      requestedModel === "MiniMax/MiniMax-H3") ||
    (!value.pending &&
      value.model &&
      (!requestedModel ||
        isCompatibleModelId(
          requestedModel,
          value.model,
          source === "api.runware.ai" ? "runware" : undefined,
        )));
  const updateSql = `UPDATE public.ai_model_usage SET status=$2,response_model=$3,
    input_tokens=COALESCE($4,input_tokens),output_tokens=COALESCE($5,output_tokens),total_tokens=COALESCE($6,total_tokens),amount=COALESCE($7,amount),amount_unit=COALESCE($8,amount_unit),credits=COALESCE($9,credits),credit_unit=COALESCE($10,credit_unit),
    provider_request_id=COALESCE($11,provider_request_id),input_characters=COALESCE($12,input_characters),
    input_video_seconds=COALESCE($13,input_video_seconds),output_video_seconds=COALESCE($14,output_video_seconds),billable_images=COALESCE($15,billable_images),
    error_code=CASE WHEN $2='failed' THEN COALESCE($16,error_code,'PROVIDER_ERROR') ELSE NULL END,
    voice_operations=COALESCE($17,voice_operations),cached_tokens=COALESCE($18,cached_tokens),completed_at=now() WHERE id=$1::uuid`;
  const baseParams = [
    id,
    value.failed || chatErrorCode
      ? "failed"
      : confirmed
        ? "success"
        : "responded",
    value.model,
    value.input,
    value.output,
    value.total,
    value.amount,
    value.unit,
    value.credits,
    value.creditUnit,
    requestId,
    value.characters,
    value.inputVideoSeconds,
    value.outputVideoSeconds,
    value.billableImages,
    chatErrorCode ?? null,
    value.voiceOperations,
  ];
  try {
    await db.$queryRawUnsafe(updateSql, ...baseParams, value.cached);
  } catch {
    await db.$queryRawUnsafe(
      `UPDATE public.ai_model_usage SET status=$2,response_model=$3,
      input_tokens=COALESCE($4,input_tokens),output_tokens=COALESCE($5,output_tokens),total_tokens=COALESCE($6,total_tokens),amount=COALESCE($7,amount),amount_unit=COALESCE($8,amount_unit),credits=COALESCE($9,credits),credit_unit=COALESCE($10,credit_unit),
      provider_request_id=COALESCE($11,provider_request_id),input_characters=COALESCE($12,input_characters),
      input_video_seconds=COALESCE($13,input_video_seconds),output_video_seconds=COALESCE($14,output_video_seconds),billable_images=COALESCE($15,billable_images),
      error_code=CASE WHEN $2='failed' THEN COALESCE($16,error_code,'PROVIDER_ERROR') ELSE NULL END,
      voice_operations=COALESCE($17,voice_operations),completed_at=now() WHERE id=$1::uuid`,
      ...baseParams,
    );
  }
}

/** Trusted server-side terminal receipts only, never browser-provided bills. */
export async function recordAiReceipt(
  feature: AiFeatureId,
  source: string,
  model: string,
  payload: unknown,
) {
  if (!validFeatures.has(feature)) throw Error("Unknown AI feature");
  const receipt = providerUsage(payload, source, feature);
  if (!receipt.requestId) return;
  const userId = normalizeAiUserId(getCurrentAiUser()?.userId) ?? null;
  let row = await one(
    db,
    "SELECT id FROM public.ai_model_usage WHERE source=$1 AND provider_request_id=$2",
    source,
    receipt.requestId,
  );
  if (!row) {
    row = { id: randomUUID() };
    try {
      await db.$queryRawUnsafe(
        "INSERT INTO public.ai_model_usage(id,feature_id,source,model,status,user_id) VALUES($1::uuid,$2,$3,$4,'responded',$5::bigint)",
        row.id,
        feature,
        source,
        model,
        userId,
      );
    } catch {
      await db.$queryRawUnsafe(
        "INSERT INTO public.ai_model_usage(id,feature_id,source,model,status) VALUES($1::uuid,$2,$3,$4,'responded')",
        row.id,
        feature,
        source,
        model,
      );
    }
  } else if (userId) {
    await db
      .$queryRawUnsafe(
        "UPDATE public.ai_model_usage SET user_id=COALESCE(user_id,$2::bigint) WHERE id=$1::uuid",
        row.id,
        userId,
      )
      .catch(() => {});
  }
  await finish(
    String(row.id),
    source,
    model,
    payload,
    undefined,
    undefined,
    feature,
  );
}

/** Stores normalized receipts, without prompts, media, credentials or raw response data. */
export async function aiFetch(
  feature: AiFeatureId,
  url: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  if (!validFeatures.has(feature))
    throw Error("AI feature must be registered before calling a model");
  const endpoint = new URL(url);
  const source = endpoint.hostname;
  const agentAiChat =
    source === "agentai.token6688.com" &&
    endpoint.pathname === "/v1/chat/completions";
  let model = "";
  if (typeof init.body === "string") {
    try {
      const body = JSON.parse(init.body);
      model =
        text(
          body.model ?? body.model_id ?? body.workflowId ?? body.session?.model,
        ) || "";
    } catch {
      /* multipart/non-JSON provider body */
    }
  } else if (init.body instanceof FormData) {
    model = text(init.body.get("model")) || "";
  }
  if (
    feature === "aigc_lip_sync" &&
    source === "queue.fal.run" &&
    endpoint.pathname === `/${FAL_LIP_SYNC_MODEL}`
  )
    model = FAL_LIP_SYNC_MODEL;
  const userId = normalizeAiUserId(getCurrentAiUser()?.userId) ?? null;
  // 发起真实上游调用前校验当前用户算力上限，超限时直接拦截不产生上游费用
  await assertUserAiQuota(userId ?? undefined);
  const id = randomUUID();
  try {
    await db.$queryRawUnsafe(
      "INSERT INTO public.ai_model_usage(id,feature_id,source,model,user_id) VALUES($1::uuid,$2,$3,$4,$5::bigint)",
      id,
      feature,
      source,
      model,
      userId,
    );
  } catch {
    await db.$queryRawUnsafe(
      "INSERT INTO public.ai_model_usage(id,feature_id,source,model) VALUES($1::uuid,$2,$3,$4)",
      id,
      feature,
      source,
      model,
    );
  }
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (cause) {
    await db
      .$queryRawUnsafe(
        "UPDATE public.ai_model_usage SET status='failed',error_code='NETWORK_OR_ABORT',completed_at=now() WHERE id=$1::uuid",
        id,
      )
      .catch(() => {});
    throw cause;
  }
  await db
    .$queryRawUnsafe(
      "UPDATE public.ai_model_usage SET status=$2,http_status=$3,error_code=$4,completed_at=now() WHERE id=$1::uuid",
      id,
      response.ok ? "responded" : "failed",
      response.status,
      response.ok ? null : `HTTP_${response.status}`,
    )
    .catch(() => {});
  if (!response.ok || !response.body) return response;
  const streaming = (response.headers.get("content-type") || "").includes(
    "text/event-stream",
  );
  let buffer = "",
    oversized = false,
    receipt: unknown,
    seen: Record<string, unknown> = {};
  const decoder = new TextDecoder();
  const observe = (data: string) => {
    for (const line of data.split(/\r?\n/)) {
      if (!line.startsWith("data:") || line.slice(5).trim() === "[DONE]")
        continue;
      try {
        const event = JSON.parse(line.slice(5));
        const value = event.response || event;
        if (value.model || value.id || value.request_id)
          seen = {
            ...seen,
            ...(value.model ? { model: value.model } : {}),
            ...(value.id ? { id: value.id } : {}),
            ...(value.request_id ? { request_id: value.request_id } : {}),
          };
        if (
          value.usage ||
          value.error ||
          value.status === "failed" ||
          (source.endsWith(".maas.aliyuncs.com") &&
            (value.code || Number(value.status_code || 200) >= 400))
        )
          receipt = {
            ...((receipt as object) || {}),
            ...seen,
            ...value,
            ...(value.usage
              ? { usage: { ...(receipt as any)?.usage, ...value.usage } }
              : {}),
          };
      } catch {
        /* Incomplete or non-JSON event; never infer usage. */
      }
    }
  };
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        if (oversized) return;
        buffer += decoder.decode(chunk, { stream: true });
        if (streaming) {
          const end = buffer.lastIndexOf("\n");
          if (end >= 0) {
            observe(buffer.slice(0, end));
            buffer = buffer.slice(end + 1);
          }
        }
        if (buffer.length > 2_000_000) {
          oversized = true;
          buffer = "";
        }
      },
      async flush() {
        if (!oversized) {
          buffer += decoder.decode();
          if (streaming) {
            observe(buffer);
            receipt ||= seen;
          } else {
            try {
              receipt = JSON.parse(buffer);
            } catch {
              /* Binary or unavailable receipt. */
            }
          }
        }
        const chatReceiptId =
          agentAiChat && !streaming && receipt && typeof receipt === "object"
            ? agentAiChatReceiptId(
                (receipt as { id?: unknown }).id,
                response.headers,
              )
            : undefined;
        // Accounting failure must not discard an already-paid, valid response.
        await finish(
          id,
          source,
          model,
          withProviderBillingHeaders(receipt, source, response.headers),
          chatReceiptId,
          agentAiChat ? agentAiChatError(receipt)?.code : undefined,
          feature,
        ).catch(() => {});
      },
    }),
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

// Device telemetry is intentionally separate from trusted financial receipts.
// Neither provider request ids, amounts, credits nor user ids are client inputs.
const desktopTokens = z.number().int().min(0).max(100_000_000).nullable();
export const desktopUsageSchema = z.object({
  run: z.string().uuid(),
  engine: z.enum(["codex", "antigravity"]),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}$/).optional(),
  jobId: z.string().uuid().optional(),
  success: z.boolean(),
  input: desktopTokens,
  output: desktopTokens,
  total: desktopTokens,
  cached: desktopTokens,
}).strict();
export async function recordDesktopUsage(
  owner: string,
  usage: z.infer<typeof desktopUsageSchema>,
) {
  // 委派任务仅通过服务端受信任的 (owner_id, job_id) 反查真实调用者，绝不采信客户端传入的 userId。
  let billedUserId = owner;
  if (usage.jobId) {
    const jobRow = await one(
      db,
      `SELECT caller_user_id::text AS caller_user_id
       FROM public.subscription_agent_jobs
       WHERE owner_id = $1::bigint AND job_id = $2::uuid`,
      owner,
      usage.jobId,
    ).catch(() => undefined);
    if (jobRow?.caller_user_id) {
      billedUserId = String(jobRow.caller_user_id);
    }
  }
  await db.$executeRawUnsafe(
    "INSERT INTO public.ai_model_usage(id,feature_id,source,model,user_id,provider_request_id,status,input_tokens,output_tokens,total_tokens,cached_tokens,error_code,completed_at) VALUES($1::uuid,'assistant_subscription',$2,$3,$4::bigint,$5,$6,$7,$8,$9,$10,$11,now()) ON CONFLICT DO NOTHING",
    randomUUID(), "desktop." + usage.engine, usage.engine + " · " + (usage.model || "官方默认"),
    billedUserId, billedUserId + "/" + usage.run, usage.success ? "success" : "failed",
    usage.input, usage.output, usage.total, usage.cached,
    usage.success ? null : "DESKTOP_INCOMPLETE",
  );
}
