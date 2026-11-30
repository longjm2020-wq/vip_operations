import { bailianChatModel } from "../../../packages/contracts/src/bailian-chat.js";
import { z } from "zod";
import {
  qwenDictationModel,
  qwenSpeechModel,
} from "../../../packages/contracts/src/assistant-voice.js";
import { db, one, rows } from "../../../packages/database/src/index.js";
import {
  aiFeatures,
  type AiFeatureUsage,
  type AiManagement,
  type AiManagementRow,
} from "../../../packages/contracts/src/ai-management.js";
import {
  realtimeModel,
  qwenRealtimeModel,
} from "../../../packages/contracts/src/assistant-realtime.js";
import { aigcModelManagement } from "../../../packages/aigc-engine/model-management.mjs";
import {
  audit,
  command,
  fail,
  parse,
  requirePermission,
  type Context,
} from "./core.js";
import { requireAIConfiguration } from "./modules/analytics/ai.js";
import { encryptionReady } from "./modules/analytics/secrets.js";
import {
  agentModelCandidates,
  type AgentInternalModel,
} from "./modules/workspace/agent-models.js";
import { engineConfig } from "./modules/aigc/config.js";
import { getBailianVoiceConnection } from "./modules/aigc/bailian-voice-provider.js";
import { bailianCommerceVoiceModels } from "../../../packages/contracts/src/bailian-commerce-voice.js";
import {
  agentaiReady,
  readAgentAiConnection,
} from "./modules/workspace/agentai-connection.js";
import { listRelayStations } from "./modules/workspace/smart-models.js";

const agentaiFeatures = new Set(["assistant_chat", "assistant_employee"]);
const historicalFeatures = [
  { id: "assistant_team", name: "网站智能体团队" },
  { id: "mastra_team", name: "Mastra 智能体团队" },
  { id: "deerflow_team", name: "DeerFlow 智能体团队" },
  { id: "director_storyboard", name: "导演创作与分镜" },
  { id: "director_reference", name: "导演参考片拆解" },
];
const agentaiSource = "AgentAI · https://agentai.token6688.com/v1";

const iso = (value: unknown) =>
  value ? new Date(String(value)).toISOString() : null;
const numeric = (value: unknown) =>
  value === null || value === undefined ? null : Number(value);
export const emptyAiUsage = (): AiFeatureUsage => ({
  requests: 0,
  succeeded: 0,
  failed: 0,
  unknown: 0,
  inputTokens: null,
  inputCharacters: null,
  inputVideoSeconds: null,
  outputVideoSeconds: null,
  billableImages: null,
  outputTokens: null,
  totalTokens: null,
  amounts: [],
  firstRecordedAt: null,
  lastSuccessAt: null,
  lastModel: null,
  lastError: null,
});
export function supportsFeature(kind: string, model: AgentInternalModel) {
  if (model.provider === "bailian" && kind !== "chat") return false;
  if (model.provider === "agentai" || model.provider === "relay")
    return (
      kind === "chat" ||
      (kind === "team" &&
        model.structured &&
        model.parameters.includes("tools"))
    );
  return (
    (!(
      kind === "chat" ||
      kind === "vision" ||
      kind === "vision_structured" ||
      kind === "aigc_compile"
    ) ||
      model.vision) &&
    (!(kind === "structured" || kind === "vision_structured") ||
      model.structured) &&
    (kind !== "team" || model.parameters.includes("tools"))
  );
}
const capability = (model: AgentInternalModel) =>
  [
    "文字",
    model.vision && "图片输入",
    model.pdf && "PDF",
    model.structured && "结构化输出",
    model.parameters.includes("tools") && "工具调用",
    model.reasoningEffort === "none" && "快速模式",
  ]
    .filter(Boolean)
    .join(" · ");

export async function aiModelManagement(
  c: Context,
  input: unknown = {},
): Promise<AiManagement> {
  requireAIConfiguration(c);
  const { days } = parse(
    z.object({
      days: z.coerce
        .number()
        .refine((n) => [0, 1, 7, 30, 90].includes(n))
        .default(30),
    }),
    input,
  );
  const [
    bindings,
    catalog,
    shared,
    voice,
    realtime,
    usageRows,
    amounts,
    latest,
    meta,
    config,
    state,
    bailian,
    agentai,
    relayStations,
  ] = await Promise.all([
    rows(
      db,
      "SELECT feature_id,model_ref,revision,updated_at FROM public.ai_feature_models",
    ),
    agentModelCandidates(),
    one(
      db,
      "SELECT enabled,api_key_encrypted IS NOT NULL AS configured,verified_at,updated_at FROM public.compass_ai_settings WHERE id=1",
    ),
    one(
      db,
      `SELECT enabled,provider,model,api_key_encrypted IS NOT NULL AS configured,verified_at,updated_at,
      qwen_api_key_encrypted IS NOT NULL AS qwen_configured,qwen_verified_at,qwen_workspace_id
      FROM public.assistant_voice_settings WHERE id=1`,
    ),
    one(
      db,
      `SELECT enabled,provider,api_key_encrypted IS NOT NULL AS configured,verified_at,
      qwen_api_key_encrypted IS NOT NULL AS qwen_configured,qwen_verified_at,qwen_workspace_id,qwen_free_only_confirmed,
      doubao_api_key_encrypted IS NOT NULL AS doubao_configured,doubao_verified_at,updated_at FROM public.assistant_realtime_settings WHERE id=1`,
    ),
    rows(
      db,
      `SELECT feature_id,count(*)::int AS requests,count(*) FILTER(WHERE status='success')::int AS succeeded,
      count(*) FILTER(WHERE status='failed')::int AS failed,
      count(*) FILTER(WHERE total_tokens IS NULL AND input_tokens IS NULL AND output_tokens IS NULL AND input_characters IS NULL AND input_video_seconds IS NULL AND output_video_seconds IS NULL AND billable_images IS NULL AND voice_operations IS NULL AND amount IS NULL AND credits IS NULL)::int AS unknown,
      sum(input_tokens)::text AS input,sum(output_tokens)::text AS output,sum(total_tokens)::text AS total,sum(input_characters)::text AS characters,sum(input_video_seconds)::text AS video_input,sum(output_video_seconds)::text AS video_output,sum(billable_images)::text AS billable_images,sum(voice_operations)::text AS voice_operations,min(started_at) AS first
      FROM public.ai_model_usage WHERE $1::int=0 OR started_at>=now()-($1::int*interval '1 day') GROUP BY 1`,
      days,
    ),
    rows(
      db,
      `SELECT feature_id,unit,sum(value)::text AS amount FROM (
      SELECT feature_id,amount_unit AS unit,amount AS value,started_at FROM public.ai_model_usage WHERE amount IS NOT NULL
      UNION ALL SELECT feature_id,credit_unit AS unit,credits AS value,started_at FROM public.ai_model_usage WHERE credits IS NOT NULL
      ) values_by_unit WHERE $1::int=0 OR started_at>=now()-($1::int*interval '1 day') GROUP BY 1,unit`,
      days,
    ),
    rows(
      db,
      "SELECT DISTINCT ON(feature_id) feature_id,status,response_model,model,source,completed_at,error_code FROM public.ai_model_usage ORDER BY feature_id,started_at DESC",
    ),
    one(
      db,
      "SELECT recording_since FROM public.ai_model_management_meta WHERE id=1",
    ),
    engineConfig(),
    one(
      db,
      "SELECT document->'compileSettings' AS compiler FROM public.aigc_state WHERE id=1",
    ),
    one(
      db,
      "SELECT enabled,workspace_id,api_key_encrypted IS NOT NULL AS configured,verified_at,updated_at FROM public.bailian_chat_settings WHERE id=1",
    ),
    readAgentAiConnection(),
    listRelayStations(),
  ]);
  const aigc = aigcModelManagement(config, state?.compiler);
  const bailianVoice = await getBailianVoiceConnection();
  const readyKey = !!(
    shared?.enabled &&
    shared.configured &&
    shared.verified_at &&
    encryptionReady()
  );
  const sharedStatus = !shared?.enabled
    ? "disabled"
    : !shared.configured || !encryptionReady()
      ? "unconfigured"
      : "configured";
  const usageFor = (id: string): AiFeatureUsage => {
    const u = usageRows.find((row) => row.feature_id === id);
    const last = latest.find((row) => row.feature_id === id);
    return u
      ? {
          requests: u.requests,
          succeeded: u.succeeded,
          failed: u.failed,
          unknown: u.unknown,
          inputTokens: numeric(u.input),
          inputCharacters: numeric(u.characters),
          inputVideoSeconds: numeric(u.video_input),
          outputVideoSeconds: numeric(u.video_output),
          billableImages: numeric(u.billable_images),
          voiceOperations: numeric(u.voice_operations),
          outputTokens: numeric(u.output),
          totalTokens: numeric(u.total),
          amounts: amounts
            .filter((a) => a.feature_id === id)
            .map((a) => ({ unit: a.unit, amount: Number(a.amount) })),
          firstRecordedAt: iso(u.first),
          lastSuccessAt:
            last?.status === "success" ? iso(last.completed_at) : null,
          lastModel: last?.response_model || last?.model || null,
          lastError:
            last?.status === "failed"
              ? last.error_code || "PROVIDER_ERROR"
              : null,
        }
      : emptyAiUsage();
  };
  const features: AiManagementRow[] = aiFeatures.map((feature) => {
    const binding = bindings.find((row) => row.feature_id === feature.id);
    const last = latest.find((row) => row.feature_id === feature.id);
    const usage = usageFor(feature.id);
    const row: AiManagementRow = {
      ...feature,
      model: "",
      selection: binding?.model_ref || "",
      revision: binding?.revision || 0,
      source: "OpenRouter · https://openrouter.ai/api/v1",
      status: sharedStatus,
      statusText:
        sharedStatus === "disabled"
          ? "服务已关闭"
          : sharedStatus === "unconfigured"
            ? "密钥或加密未配置"
            : shared?.verified_at
              ? "密钥已验证；当前型号待调用验证"
              : "密钥已保存，待验证",
      choices: [],
      mode: "select",
      usage,
      usageNote:
        "供应商实际回执；未知用量不记为零。统计包含测试、重试与失败请求已返回的消耗，可能涉及多个历史型号。",
    };
    if (feature.kind === "team")
      row.usageNote +=
        " 员工独立交办与小序派单的文字调用计入此项。搜索、图片和视频在各自的功能项中统计。";
    if (
      feature.id === "agentai_speech" ||
      feature.id === "agentai_voice_clone"
    ) {
      row.mode = "agentai";
      row.source = agentaiSource;
      row.model =
        feature.id === "agentai_speech"
          ? "海螺语音 2.8 / 豆包语音合成 2.0（服装口播的克隆音色使用海螺 2.8）"
          : "海螺语音克隆 2.8";
      row.status = !agentai?.enabled
        ? "disabled"
        : !agentai.api_key_encrypted || !encryptionReady()
          ? "unconfigured"
          : "configured";
      row.statusText = agentaiReady(agentai)
        ? "目录已连接；等待实际制作验证"
        : "AgentAI 连接尚未启用或验证";
      if (
        agentaiReady(agentai) &&
        last?.source === "agentai.token6688.com" &&
        new Date(last.completed_at).getTime() >
          new Date(agentai?.updated_at || 0).getTime()
      ) {
        if (last.status === "success") {
          row.status = "ready";
          row.statusText = "最近任务成功";
        } else if (last.status === "failed")
          row.statusText = "最近任务失败；请核对任务详情";
      }
      row.usageNote +=
        " 合成输入字符单独记录；账号报价、备用渠道上界和冻结金额均不是实际费用。";
      return row;
    }
    if (feature.id === "commerce_bailian_voice_enrollment" || feature.id === "commerce_bailian_speech") {
      const enrollment = feature.id === "commerce_bailian_voice_enrollment";
      row.mode = "aigc";
      row.model = enrollment
        ? "voice-enrollment · 按创建时选定的模型绑定音色"
        : bailianCommerceVoiceModels.map((model) => model.id).join(" / ");
      row.source = bailianVoice
        ? `百炼北京 · ${bailianVoice.workspaceId}.cn-beijing.maas.aliyuncs.com`
        : "百炼 · 华北 2（北京）";
      row.status = bailianVoice ? "configured" : "unconfigured";
      row.statusText = bailianVoice ? "已配置；等待实际回执" : "请配置百炼北京业务空间及密钥";
      if (
        bailianVoice &&
        last?.source === bailianVoice.workspaceId + ".cn-beijing.maas.aliyuncs.com" &&
        new Date(last.completed_at).getTime() >= new Date(bailianVoice.updatedAt || 0).getTime()
      ) {
        if (last.status === "success") {
          row.status = "ready";
          row.statusText = enrollment ? "最近创建请求已受理" : `最近成功返回音频 · ${last.model}`;
        } else if (last.status === "failed") row.statusText = "最近请求失败；请检查业务空间的模型权限与额度";
      }
      row.usageNote += enrollment
        ? " 创建模型由主播设置选择。只统计供应商回执中的创建数量。"
        : " 合成模型由音色绑定。记录实际回传的字符数及费用，提交前估价不计入实际支出。";
      return row;
    }
    if (feature.kind === "fixed") {
      row.mode = "fixed";
      row.status = "local";
      row.model = "Tesseract.js 本地 OCR";
      row.source = "当前浏览器本地运行";
      row.statusText = "本地功能";
      row.usageNote = "不调用收费模型 API；本站 API 费用为 0。";
      return row;
    }
    if (feature.kind === "realtime" || feature.kind === "audio") {
      row.mode = "voice";
      const rt = feature.kind === "realtime";
      const s = rt ? realtime : voice;
      const p = rt
        ? realtime?.provider || "openai"
        : voice?.provider || "openrouter";
      const prefix = p === "qwen" ? "qwen_" : p === "doubao" ? "doubao_" : "";
      const configured = s?.[prefix + "configured"] && encryptionReady();
      const verified = s?.[prefix + "verified_at"];
      row.model = rt
        ? p === "qwen"
          ? qwenRealtimeModel
          : p === "doubao"
            ? "豆包端到端实时语音 1.2.6.1"
            : realtimeModel
        : p === "qwen"
          ? feature.id === "browser_dictation"
            ? qwenDictationModel
            : `识别：${qwenDictationModel}；朗读：${qwenSpeechModel}`
          : s?.model || "未配置";
      row.source = rt
        ? p === "qwen"
          ? "阿里云百炼 · 北京业务空间 / WebRTC"
          : p === "doubao"
            ? "火山引擎 · openspeech.bytedance.com"
            : "OpenAI · api.openai.com"
        : p === "qwen"
          ? "阿里云百炼 · 北京业务空间 / 音频识别与合成"
          : "OpenRouter · 独立音频密钥";
      row.status = !s?.enabled
        ? "disabled"
        : !configured
          ? "unconfigured"
          : verified &&
              (p !== "qwen" ||
                (s?.qwen_workspace_id &&
                  (!rt || s?.qwen_free_only_confirmed))) &&
              (rt || feature.id === "browser_dictation" || readyKey)
            ? "ready"
            : "configured";
      row.statusText =
        row.status === "ready"
          ? "连接已验证"
          : row.status === "disabled"
            ? "服务已关闭"
            : row.status === "unconfigured"
              ? "尚未配置密钥"
              : "已配置，待验证或关联服务未就绪";
      if (rt)
        row.usageNote =
          "服务器可见的供应商回执才会计入。WebRTC 音频直连供应商，其 Token / 额度 / 费用请查供应商账单；本站未获得的账单为未知。";
      else if (p === "qwen")
        row.usageNote +=
          " 千问识别记录 Token，朗读另外记录供应商返回的输入字符数；未返回的金额显示未知。";
      return row;
    }
    if (feature.group === "AIGC") {
      const a = aigc.find((item) => item.id === feature.id)!;
      row.model = a.model;
      row.source = a.source;
      row.choices = a.choices;
      row.selection = binding?.model_ref || a.selection;
      row.mode =
        a.choices.length || feature.id === "aigc_compile" ? "select" : "aigc";
      row.status = a.configured ? "configured" : "unconfigured";
      row.statusText = a.configured
        ? "已配置；等待实际调用验证"
        : "当前线路尚未配置密钥";
      if (feature.id === "aigc_lip_sync") {
        if (!a.configured) row.statusText = "fal 密钥或 HTTPS 素材服务未配置";
        row.usageNote += " 记录 fal 回执的成片秒数；刊例估价仅供提交前核对。";
      }
      if (feature.id === "aigc_compile")
        row.choices = [
          ...catalog.models
            .filter(
              (model) =>
                model.provider !== "bailian" &&
                model.provider !== "agentai" &&
                supportsFeature("aigc_compile", model) &&
                model.reasoningEffort !== "none",
            )
            .map((model) => ({
              value: `openrouter|${model.actual}`,
              label: model.displayName || model.actual,
              source: "OpenRouter · https://openrouter.ai/api/v1",
              boundary: capability(model),
              available: readyKey,
            })),
          ...row.choices,
        ];
      row.usageNote +=
        feature.id === "aigc_video"
          ? " 记录供应商返回的输入/输出视频秒数与计费图片数；未返回金额保持未知。新任务支持百炼 H3 或指定 AgentAI 视频型号，已提交任务保留原路由。"
          : " 新默认值在服务刷新后生效（约 10 秒）；项目明确选择和已提交任务保留原型号。";
      const selectedBoundary = row.choices.find(
        (choice) => choice.value === row.selection,
      )?.boundary;
      if (selectedBoundary) row.boundary += ` ${selectedBoundary}`;
    } else if (feature.kind === "image") {
      row.choices = catalog.imageModels.map((model) => ({
        value: model.id,
        label: model.actual,
        source: row.source,
        boundary: `${model.reference ? "支持参考图" : "仅文字生图"} · ${model.aspects.join(" / ")}`,
        available: true,
      }));
      row.model =
        catalog.imageModels.find((model) =>
          row.selection ? model.id === row.selection : true,
        )?.actual || "所选模型暂不在目录中";
      if (
        row.selection &&
        !row.choices.some((choice) => choice.value === row.selection)
      ) {
        row.status = "unavailable";
        row.statusText = "所选图像型号暂不可用";
      }
      row.choices.unshift({
        value: "",
        label: "自动选择可用图像模型",
        source: row.source,
        boundary: "按服务目录选择默认图像模型",
        available: true,
      });
    } else {
      row.choices = catalog.models
        .filter(
          (model) =>
            supportsFeature(feature.kind, model) &&
            (model.provider !== "agentai" || agentaiFeatures.has(feature.id)) &&
            (model.provider !== "relay" || agentaiFeatures.has(feature.id)) &&
            (model.provider !== "bailian" || feature.id === "assistant_chat"),
        )
        .map((model) => {
          const relayStation =
            model.provider === "relay"
              ? relayStations.find((st) => st.id === model.stationId)
              : undefined;
          return {
            value: model.id,
            label: model.displayName || model.actual,
            source:
              model.provider === "agentai"
                ? agentaiSource
                : model.provider === "relay"
                  ? `${model.stationName || "算力中转站"} · ${relayStation?.baseUrl || ""}`
                  : model.provider === "bailian"
                    ? "阿里云百炼 · 北京"
                    : row.source,
            boundary:
              capability(model) +
              (model.provider === "agentai"
                ? " · 小序聊天与 AI 员工，能力按型号分别验证"
                : "") +
              (model.provider === "relay"
                ? " · 算力中转站线路，需先在智选模型测速验证"
                : "") +
              (model.provider === "bailian" ? " · 网站内聊天 · JSON Object" : ""),
            available:
              model.provider === "agentai"
                ? agentaiReady(agentai) && Boolean(model.chatVerifiedAt)
                : model.provider === "relay"
                  ? Boolean(
                      relayStation?.enabled &&
                      relayStation.apiKeyConfigured &&
                      encryptionReady() &&
                      model.chatVerifiedAt,
                    )
                  : model.provider === "bailian"
                    ? Boolean(
                        bailian?.enabled &&
                        bailian.configured &&
                        encryptionReady(),
                      )
                    : true,
          };
        });
      const automatic = feature.kind === "team";
      const followsChat = feature.id === "assistant_website";
      const selected = catalog.models.find(
        (model) => model.id === (row.selection || catalog.defaultModel),
      );
      row.model =
        !row.selection && automatic
          ? "按任务难度与输入能力自动选型"
          : !row.selection && followsChat
            ? "跟随本次对话模型"
            : selected?.actual || "所选模型暂不在目录中";
      if (selected?.provider === "bailian" && feature.id === "assistant_chat") {
        row.source =
          "阿里云百炼 · " +
          (bailian?.workspace_id
            ? "https://" +
              bailian.workspace_id +
              ".cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
            : "北京业务空间未配置");
        row.status = !bailian?.enabled
          ? "disabled"
          : !bailian.configured || !encryptionReady()
            ? "unconfigured"
            : "configured";
        row.statusText =
          row.status === "disabled"
            ? "百炼聊天已关闭"
            : row.status === "unconfigured"
              ? "百炼密钥或加密未配置"
              : bailian?.verified_at
                ? "百炼聊天已验证；查看最近调用"
                : "百炼聊天待验证";
        row.boundary +=
          " 仅用于网站内聊天；JSON Object 回复由服务器校验，格式错误最多额外调用一次进行修复，不重复执行工具，用量按实际调用记录。搜索与网站识别使用独立的 OpenRouter 搜索服务。";
      }
      const hasAgentaiChoice = row.choices.some(
        (choice) => choice.source === agentaiSource && choice.available,
      );
      if (
        (selected?.provider === "agentai" && agentaiFeatures.has(feature.id)) ||
        (automatic && !row.selection && hasAgentaiChoice && !readyKey)
      ) {
        row.source = agentaiSource;
        row.status = !agentai?.enabled
          ? "disabled"
          : !agentai.api_key_encrypted || !encryptionReady()
            ? "unconfigured"
            : "configured";
        row.statusText = agentaiReady(agentai)
          ? "连接已验证；各型号能力以调用验证为准"
          : "AgentAI 连接尚未启用或验证";
      }
      const selectedRelayStation =
        selected?.provider === "relay"
          ? relayStations.find((st) => st.id === selected.stationId)
          : undefined;
      if (selected?.provider === "relay" && agentaiFeatures.has(feature.id)) {
        row.source = selectedRelayStation
          ? `${selectedRelayStation.name} · ${selectedRelayStation.baseUrl}`
          : "算力中转站";
        row.status = !selectedRelayStation?.enabled
          ? "disabled"
          : !selectedRelayStation.apiKeyConfigured || !encryptionReady()
            ? "unconfigured"
            : "configured";
        row.statusText = selectedRelayStation?.verifiedAt
          ? "中转站已接通；按测速与调用回执验证"
          : "中转站尚未启用或测速验证";
      }
      if (agentaiFeatures.has(feature.id))
        row.boundary +=
          " AgentAI 文字连接独立配置。普通聊天可使用已验证的文字型号，员工要求工具与严格结构化输出两项验证均通过。媒体按对应功能配置。公开搜索、浏览器和电脑识屏使用各自的 OpenRouter 连接。";
      if (automatic && !row.selection && hasAgentaiChoice && readyKey)
        row.source = "按任务选择已验证连接（OpenRouter / AgentAI）";
      if (!row.selection && followsChat) {
        row.source = "OpenRouter · https://openrouter.ai/api/v1";
        row.boundary +=
          " 百炼与 AgentAI 聊天使用本功能单独选择的 OpenRouter 型号；未设置时使用系统默认搜索型号。";
      }
      if (selected && row.selection)
        row.boundary += ` 当前型号：${capability(selected)}。`;
      row.choices.unshift({
        value: "",
        label: automatic
          ? "按任务自动选型"
          : followsChat
            ? "跟随本次对话"
            : "系统默认",
        source: row.source,
        boundary: "使用此功能的默认路由规则",
        available: true,
      });
      if (
        row.selection &&
        (!selected ||
          !supportsFeature(feature.kind, selected) ||
          ((selected.provider === "agentai" || selected.provider === "relay") &&
            !agentaiFeatures.has(feature.id)) ||
          (selected.provider === "bailian" && feature.id !== "assistant_chat"))
      ) {
        row.status = "unavailable";
        row.statusText = "型号下架或不满足功能能力，需重新选择";
      }
    }
    const usingBailianChat =
      feature.id === "assistant_chat" && row.model === bailianChatModel;
    const automatic =
      !row.selection &&
      (feature.kind === "team" || feature.id === "assistant_website");
    const selectedModel = catalog.models.find(
      (model) => model.id === (row.selection || catalog.defaultModel),
    );
    const usingAgentai =
      agentaiFeatures.has(feature.id) &&
      (selectedModel?.provider === "agentai" ||
        (automatic && last?.source === "agentai.token6688.com"));
    const selectedRelay =
      agentaiFeatures.has(feature.id) && selectedModel?.provider === "relay"
        ? relayStations.find((st) => st.id === selectedModel.stationId)
        : undefined;
    let relayHostname = "";
    try {
      if (selectedRelay?.baseUrl)
        relayHostname = new URL(selectedRelay.baseUrl).hostname;
    } catch {
      relayHostname = "";
    }
    const activeConnection = usingAgentai
      ? agentai
      : usingBailianChat
        ? bailian
        : shared;
    const matchingSource = feature.id === "aigc_lip_sync"
      ? last?.source === "queue.fal.run"
      : usingAgentai
      ? last?.source === "agentai.token6688.com"
      : selectedRelay
        ? Boolean(relayHostname && last?.source === relayHostname)
        : usingBailianChat
          ? last?.source ===
            bailian?.workspace_id + ".cn-beijing.maas.aliyuncs.com"
          : feature.group === "AIGC" || last?.source === "openrouter.ai";
    const after = Math.max(
      new Date(binding?.updated_at || 0).getTime(),
      feature.group === "AIGC"
        ? new Date(config.aiConfigurationUpdatedAt || 0).getTime()
        : selectedRelay
          ? new Date(selectedRelay.catalogAt || 0).getTime()
          : new Date(activeConnection?.updated_at || 0).getTime(),
      ["aigc_compile", "aigc_commerce_script"].includes(feature.id) && row.source.startsWith("OpenRouter")
        ? new Date(shared?.updated_at || 0).getTime()
        : 0,
    );
    if (
      row.status === "configured" &&
      (feature.group === "AIGC" ||
        (usingAgentai
          ? agentaiReady(agentai)
          : selectedRelay
            ? Boolean(
                selectedRelay.enabled &&
                selectedRelay.apiKeyConfigured &&
                encryptionReady(),
              )
            : usingBailianChat
              ? bailian?.verified_at &&
                bailian.configured &&
                bailian.enabled &&
                encryptionReady()
              : readyKey)) &&
      matchingSource &&
      last?.status === "success" &&
      new Date(last.completed_at).getTime() > after &&
      (automatic ||
        last.model === row.model ||
        last.response_model === row.model)
    ) {
      row.status = "ready";
      row.statusText = "最近调用成功";
    } else if (
      row.status === "configured" &&
      matchingSource &&
      last?.status === "failed" &&
      new Date(last.completed_at).getTime() > after
    ) {
      row.statusText = "最近调用失败；可检查连接与额度";
    } else if (
      row.status === "configured" &&
      matchingSource &&
      last?.status === "responded" &&
      new Date(last.completed_at).getTime() > after
    ) {
      row.statusText = "已收到响应，具体型号待核实";
    }
    return row;
  });
  return {
    features,
    historicalUsage: historicalFeatures
      .filter((feature) => latest.some((row) => row.feature_id === feature.id))
      .map((feature) => ({ ...feature, usage: usageFor(feature.id) })),
    days,
    generatedAt: new Date().toISOString(),
    recordingSince: iso(meta?.recording_since),
    catalogNotice:
      "管理目录用于配置，列出不代表已接通；聊天菜单仅显示当前共享连接最近调用成功的多模态型号。接通状态反映配置或最近一次验证，不保证后续可用。计费单位分别列示，未返回的费用及历史缺失记录显示未知。",
  };
}

export async function saveAiFeatureModel(c: Context, input: unknown) {
  requireAIConfiguration(c);
  const b = parse(
    z
      .object({
        feature: z.enum(
          aiFeatures.map((f) => f.id) as [
            (typeof aiFeatures)[number]["id"],
            ...(typeof aiFeatures)[number]["id"][],
          ],
        ),
        model: z.string().max(300),
        revision: z.number().int().min(0),
      })
      .strict(),
    input,
  );
  const row = (await aiModelManagement(c)).features.find(
    (f) => f.id === b.feature,
  );
  if (!row)
    fail(
      "AI_FEATURE_UNAVAILABLE",
      "该功能当前不可用，请刷新模型管理后核对",
      409,
    );
  if (row.group === "AIGC") {
    requirePermission(c.actor, "aigc.use");
    requirePermission(c.actor, "aigc.manage");
  }
  const choice = row.choices.find((choice) => choice.value === b.model);
  if (row.mode !== "select" || !choice || !choice.available)
    fail(
      "AI_MODEL_UNAVAILABLE",
      "请选择满足功能能力、且已配置对应线路的模型",
      400,
    );
  return command(c, "ai-management.model", b, async (tx) => {
    await tx.$executeRawUnsafe(
      "INSERT INTO public.ai_feature_models(feature_id,revision) VALUES($1,1) ON CONFLICT DO NOTHING",
      b.feature,
    );
    const old = (await one(
      tx,
      "SELECT model_ref,revision FROM public.ai_feature_models WHERE feature_id=$1 FOR UPDATE",
      b.feature,
    ))!;
    // Revision 0 describes a never-configured row; compare against the read view
    // as well, so concurrent first writes cannot both succeed.
    if (
      b.revision !== row.revision ||
      old.revision !== (b.revision || 1) ||
      (b.revision === 0 && old.model_ref)
    )
      fail("VERSION_CONFLICT", "此功能的模型已被修改，请刷新后重试", 409);
    const saved = (await one(
      tx,
      "UPDATE public.ai_feature_models SET model_ref=$2,revision=revision+1,updated_by=$3::bigint,updated_at=now() WHERE feature_id=$1 RETURNING revision",
      b.feature,
      b.model,
      c.actor.id,
    ))!;
    await audit(
      tx,
      c,
      "AI_FEATURE_MODEL",
      "ai_feature_models",
      null,
      { feature: b.feature, model: old.model_ref },
      { feature: b.feature, model: b.model, label: choice.label },
    );
    return { feature: b.feature, model: b.model, revision: saved.revision };
  });
}
