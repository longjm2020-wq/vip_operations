import { z } from "zod";
import { db, one, rows } from "../../../packages/database/src/index.js";
import {
  aiFeatures,
  subscriptionFeatures,
  type AiFeatureUsage,
  type AiManagement,
  type AiManagementRow,
  type AssistantPickerConfig,
  type AssistantPickerModelOption,
} from "../../../packages/contracts/src/ai-management.js";
import {
  ensureAssistantPickerTable,
  readAssistantModelPickerConfig,
} from "./assistant-model-picker-store.js";
import { safeConnectedModelRefs } from "./modules/workspace/model-fallback.js";
import {
  realtimeModel,
  qwenRealtimeModel,
} from "../../../packages/contracts/src/assistant-realtime.js";
import { bailianAsrModels, bailianSpeechModel } from "../../../packages/contracts/src/assistant-voice.js";
import { isCompatibleModelId } from "./ai-chat-response.js";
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
  defaultFeatureModel,
  type AgentInternalModel,
} from "./modules/workspace/agent-models.js";
import { engineConfig } from "./modules/aigc/config.js";
import { getBailianVoiceConnection } from "./modules/aigc/bailian-voice-provider.js";
import { bailianCommerceVoiceModels } from "../../../packages/contracts/src/bailian-commerce-voice.js";
import {
  agentaiReady,
  readAgentAiConnection,
} from "./modules/workspace/agentai-connection.js";
import {
  readRunwareConnection,
  runwareReady,
  runwareSource,
} from "./modules/workspace/runware-connection.js";
import { listRelayStations } from "./modules/workspace/smart-models.js";
import { isAiHubMixBaseUrl } from "../../../packages/contracts/src/smart-models.js";
import {
  AIHUBMIX_DECISIONS_ENDPOINT,
  GEMINI_DECISION_MODEL,
} from "./modules/workspace/decision-router.js";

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
  if (
    model.provider === "bailian" ||
    model.provider === "agentai" ||
    model.provider === "runware"
  )
    return false;
  return (
    (!(
      kind === "vision" ||
      kind === "vision_structured" ||
      kind === "aigc_compile"
    ) ||
      model.vision) &&
    (!(kind === "structured" || kind === "vision_structured") ||
      model.structured) &&
    (kind !== "team" ||
      (model.structured && model.parameters.includes("tools")))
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
    realtime,
    usageRows,
    amounts,
    latest,
    meta,
    config,
    state,
    agentai,
    runware,
    relayStations,
  ] = await Promise.all([
    rows(
      db,
      "SELECT feature_id,model_ref,revision,updated_at FROM public.ai_feature_models",
    ),
    agentModelCandidates(),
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
      SELECT feature_id,amount_unit AS unit,amount AS value,started_at,source FROM public.ai_model_usage WHERE amount IS NOT NULL
      UNION ALL SELECT feature_id,credit_unit AS unit,credits AS value,started_at,source FROM public.ai_model_usage WHERE credits IS NOT NULL AND COALESCE(credit_unit,'') NOT ILIKE '%openrouter%'
      ) values_by_unit
      WHERE ($1::int=0 OR started_at>=now()-($1::int*interval '1 day'))
        AND COALESCE(source,'') NOT IN ('openrouter.ai','api.runware.ai')
        AND COALESCE(unit,'') NOT ILIKE '%openrouter%'
        AND feature_id NOT IN ('assistant_team','mastra_team','deerflow_team','director_storyboard','director_reference','assistant_browser','agentai_speech','agentai_voice_clone')
      GROUP BY 1,unit`,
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
    readAgentAiConnection(),
    readRunwareConnection(),
    listRelayStations(),
  ]);
  const aigc = aigcModelManagement(config, state?.compiler);
  const [bailianVoice, savedBailianVoice] = await Promise.all([
    getBailianVoiceConnection("configured"),
    getBailianVoiceConnection("saved"),
  ]);
  const effectiveBailianVoice = bailianVoice || savedBailianVoice;
  const activeRelayStation = relayStations.find(
    (st) => st.enabled && st.apiKeyConfigured && encryptionReady(),
  );
  const hasReadyRelay = Boolean(activeRelayStation);
  const defaultChannelStatus: AiManagementRow["status"] = hasReadyRelay
    ? "configured"
    : "unconfigured";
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
      source: activeRelayStation
        ? `${activeRelayStation.name} · ${activeRelayStation.baseUrl}`
        : "AiHubMix / 算力中转站",
      status: defaultChannelStatus,
      statusText: hasReadyRelay
        ? activeRelayStation?.verifiedAt
          ? `${activeRelayStation.name} 已接通；按测速与调用回执验证`
          : `${activeRelayStation?.name || "算力中转站"} 密钥已保存，待测速验证`
        : "请前往 AiHubMix / 算力中转站配置密钥",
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
      const clone = feature.id === "agentai_voice_clone";
      const modelList = bailianCommerceVoiceModels.map((m) => m.id).join(" / ");
      row.mode = "aigc";
      row.model = clone ? `voice-enrollment（${modelList}）` : modelList;
      row.source = effectiveBailianVoice
        ? `百炼北京 · ${effectiveBailianVoice.workspaceId}.cn-beijing.maas.aliyuncs.com`
        : "阿里云百炼 · 华北 2（北京）";
      row.status = effectiveBailianVoice ? "configured" : "unconfigured";
      row.statusText = bailianVoice
        ? "百炼北京已接通；按调用回执验证"
        : savedBailianVoice
          ? "已配置百炼实时语音，可在 AIGC 一键复用"
          : "请配置百炼北京业务空间及密钥";
      const bailianLast = latest.find(
        (item) =>
          item.feature_id ===
            (clone
              ? "commerce_bailian_voice_enrollment"
              : "commerce_bailian_speech") || item.feature_id === feature.id,
      );
      if (
        bailianVoice &&
        bailianLast?.source ===
          bailianVoice.workspaceId + ".cn-beijing.maas.aliyuncs.com" &&
        new Date(bailianLast.completed_at).getTime() >=
          new Date(bailianVoice.updatedAt || 0).getTime()
      ) {
        if (bailianLast.status === "success") {
          row.status = "ready";
          row.statusText = clone
            ? "最近音色复刻请求已受理"
            : `最近成功返回音频 · ${bailianLast.model}`;
        } else if (bailianLast.status === "failed") {
          row.statusText = "最近请求失败；请检查业务空间的模型权限与额度";
        }
      }
      row.usageNote += clone
        ? " 已切换至百炼北京复刻音色服务；原 AgentAI 音频克隆历史用量保留查询。"
        : " 已切换至百炼北京复刻配音模型；原 AgentAI 语音合成历史用量保留查询。";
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
    if (feature.kind === "decision") {
      const aihubmixStation = relayStations.find(
        (st) => st.enabled && st.apiKeyConfigured && isAiHubMixBaseUrl(st.baseUrl),
      );
      row.mode = "fixed";
      row.model = `${GEMINI_DECISION_MODEL}（Decisions API · 0 输出 Token）`;
      row.source = aihubmixStation
        ? `${aihubmixStation.name} · ${AIHUBMIX_DECISIONS_ENDPOINT}`
        : `AiHubMix · ${AIHUBMIX_DECISIONS_ENDPOINT}`;
      const decisionVerifiedAt = aihubmixStation?.models.find(
        (m) => m.model === GEMINI_DECISION_MODEL,
      )?.verifiedAt;
      if (!aihubmixStation || !encryptionReady()) {
        row.status = "unconfigured";
        row.statusText = "请先在算力渠道启用并保存 AiHubMix 密钥";
      } else if (last?.status === "success") {
        row.status = "ready";
        row.statusText = "最近智能决策调用成功";
      } else if (decisionVerifiedAt) {
        row.status = "ready";
        row.statusText = "测速验证通过，已就绪";
      } else if (last?.status === "failed") {
        row.status = "configured";
        row.statusText = "已配置 AiHubMix；最近一次决策调用失败（自动回退静态路由）";
      } else {
        row.status = "configured";
        row.statusText = "已复用 AiHubMix 密钥；待实际决策调用验证";
      }
      row.usageNote +=
        " 仅在员工策略为自动匹配且系统选择按任务自动选型时触发；专用 Decisions 端点输出 0 Token，未返回费用保持未知。";
      return row;
    }
    if (feature.id === "assistant_subscription") {
      row.mode = "fixed";
      row.source = "本机官方 CLI · Codex / Antigravity";
      row.model = "主通道 · Codex / Antigravity（支持按账号选型与调强度）";
      row.status = "local";
      row.statusText = "在本机「订阅账号」管理登录、选型、额度与授权。1.19.0 起支持独立岗位会话（各引擎最多并行 2 路）；1.22.0 起 Codex 与 Antigravity 均支持识图与联网检索，并支持超级管理员将本机订阅账号受控授权给指定用户（需超管或常驻桌面端在线）";
      row.usageNote = "设备按轮上报 CLI 用量，连续会话按增量记录，未上报的 Token、图片或工具消耗保持未知。1.18.0 起可在本机只读查询官方额度，1.18.2 起支持按账号选择具体模型与扩展推理强度，查询不调用模型，余量不上传。不推算费用或余额。";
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
    if (feature.kind === "audio") {
      row.mode = "voice";
      row.model =
        bailianSpeechModel +
        "（朗读） + " +
        bailianAsrModels.join(" / ") +
        "（转写）";
      row.source = effectiveBailianVoice
        ? "百炼北京 · " +
          effectiveBailianVoice.workspaceId +
          ".cn-beijing.maas.aliyuncs.com"
        : "阿里云百炼北京";
      row.status = effectiveBailianVoice ? "configured" : "unconfigured";
      row.statusText = effectiveBailianVoice
        ? "百炼连接已配置；朗读与语音识别模型分别按实际调用验证"
        : "请配置百炼北京业务空间及语音密钥";
      if (last?.status === "failed" && effectiveBailianVoice)
        row.statusText = "最近语音调用失败；请检查对应模型的授权与用量";
      row.usageNote +=
        " ASR 与朗读沿用各自模型的实际供应商回执，权限拒绝后的备用调用同样计量。";
      return row;
    }
    if (feature.kind === "realtime") {
      row.mode = "voice";
      const s = realtime;
      const p = realtime?.provider || "openai";
      const prefix = p === "qwen" ? "qwen_" : p === "doubao" ? "doubao_" : "";
      const configured = s?.[prefix + "configured"] && encryptionReady();
      const verified = s?.[prefix + "verified_at"];
      row.model =
        p === "qwen"
          ? qwenRealtimeModel
          : p === "doubao"
            ? "豆包端到端实时语音 1.2.6.1"
            : realtimeModel;
      row.source =
        p === "qwen"
          ? "阿里云百炼 · 北京业务空间 / WebRTC"
          : p === "doubao"
            ? "火山引擎 · openspeech.bytedance.com"
            : "OpenAI · api.openai.com";
      row.status = !s?.enabled
        ? "disabled"
        : !configured
          ? "unconfigured"
          : verified &&
              (p !== "qwen" ||
                (s?.qwen_workspace_id && s?.qwen_free_only_confirmed))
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
      row.usageNote =
        "服务器可见的供应商回执才会计入。WebRTC 音频直连供应商，其 Token / 额度 / 费用请查供应商账单；本站未获得的账单为未知。";
      return row;
    }
    if (feature.group === "AIGC") {
      const a = aigc.find((item) => item.id === feature.id)!;
      row.model = a.model;
      row.source = a.source;
      row.choices = a.choices;
      row.selection =
        feature.id === "aigc_compile"
          ? binding?.model_ref || ""
          : binding?.model_ref || a.selection;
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
      if (feature.id === "aigc_commerce_script") {
        row.source = "本机个人订阅主通道 · Codex / Antigravity";
        row.model = "个人订阅主通道 · 智能路由（Codex / Antigravity）";
        row.status = "configured";
        row.statusText =
          "默认使用个人订阅主通道（不自动路由至 AiHubMix）";
      }
      if (feature.id === "aigc_compile") {
        const relayChoices = catalog.models
          .filter(
            (model) =>
              model.provider === "relay" &&
              supportsFeature("aigc_compile", model),
          )
          .map((model) => {
            const relayStation = relayStations.find(
              (st) => st.id === model.stationId,
            );
            const isHub = Boolean(
              model.aiHubMix ||
                (relayStation && isAiHubMixBaseUrl(relayStation.baseUrl)),
            );
            return {
              value: model.id,
              label: model.displayName || model.actual,
              source: relayStation
                ? `${relayStation.name} · ${relayStation.baseUrl}`
                : "算力中转站",
              boundary:
                capability(model) +
                (isHub ? " · 仅超级管理员手动指定，不参与自动路由" : ""),
              available: Boolean(
                relayStation?.enabled &&
                  relayStation.apiKeyConfigured &&
                  encryptionReady() &&
                  model.chatVerifiedAt,
              ),
            };
          });
        row.choices = [
          {
            value: "",
            label: "个人订阅主通道 · 智能路由（Codex / Antigravity）",
            source: "本机个人订阅主通道 · Codex / Antigravity",
            boundary:
              "默认根据任务难易程度与账号实时剩余额度，在已登录的 Codex / Antigravity 模型间自由路由切换；不自动路由至 AiHubMix",
            available: true,
          },
          ...relayChoices,
          ...row.choices.filter(
            (choice) =>
              !choice.value.startsWith("subscription|") &&
              !choice.value.startsWith("openrouter|") &&
              !choice.value.startsWith("bailian|") &&
              !choice.value.startsWith("agentai|") &&
              !choice.value.startsWith("runware|"),
          ),
        ];
        const selectedRelayCompile = row.selection
          ? catalog.models.find(
              (model) =>
                model.provider === "relay" &&
                model.id === row.selection &&
                supportsFeature("aigc_compile", model),
            )
          : undefined;
        if (!row.selection) {
          row.model = "个人订阅主通道 · 智能路由（Codex / Antigravity）";
          row.source =
            "本机个人订阅主通道 · Codex / Antigravity（按任务难度与剩余额度自由路由）";
          row.status = "configured";
          row.statusText =
            "默认使用个人订阅主通道（按难度与额度自由路由）；AiHubMix 仅在手动选择后启用，不参与路由";
        } else if (selectedRelayCompile) {
          const relayStation = relayStations.find(
            (st) => st.id === selectedRelayCompile.stationId,
          );
          row.model = selectedRelayCompile.actual;
          row.source = relayStation
            ? `${relayStation.name} · ${relayStation.baseUrl}`
            : "算力中转站";
          row.status =
            relayStation?.enabled &&
            relayStation.apiKeyConfigured &&
            encryptionReady()
              ? "configured"
              : "unconfigured";
          row.statusText = selectedRelayCompile.chatVerifiedAt
            ? "超级管理员手动指定 · 仅用此模型，不参与自动路由"
            : "超级管理员手动指定 · 中转站已配置，待测速验证";
        } else if (
          !row.choices.some((choice) => choice.value === row.selection)
        ) {
          row.status = "unavailable";
          row.statusText =
            "原模型已移除，请切回「个人订阅主通道 · 智能路由」或手动改选可用模型";
        }
      }
      row.usageNote +=
        feature.id === "aigc_video"
          ? " 记录供应商返回的输入/输出视频秒数与计费图片数；未返回金额保持未知。新任务支持 AgentAI 或三宝影像工坊过真人视频型号（百炼视频已停用），已提交任务保留原路由。"
          : " 新默认值在服务刷新后生效（约 10 秒）；项目明确选择和已提交任务保留原型号。";
      const selectedBoundary = row.choices.find(
        (choice) => choice.value === row.selection,
      )?.boundary;
      if (selectedBoundary) row.boundary += ` ${selectedBoundary}`;
    } else if (feature.kind === "image") {
      row.source = agentaiSource;
      row.status = !agentai?.enabled
        ? "disabled"
        : !agentai.api_key_encrypted || !encryptionReady()
          ? "unconfigured"
          : "configured";
      row.statusText = agentaiReady(agentai)
        ? "AgentAI 图像通道已接通；按调用回执验证"
        : "请前往 AgentAI 连接配置并验证密钥";
      row.choices = catalog.imageModels.map((model) => ({
        value: model.id,
        label: model.actual,
        source: agentaiSource,
        boundary: `${model.reference ? "支持参考图" : "仅文字生图"} · ${model.aspects.join(" / ")}`,
        available: agentaiReady(agentai),
      }));
      row.model =
        catalog.imageModels.find((model) =>
          row.selection ? model.id === row.selection : true,
        )?.actual || "所选图像型号暂不在 AgentAI 目录中";
      if (
        row.selection &&
        !row.choices.some((choice) => choice.value === row.selection)
      ) {
        row.status = "unavailable";
        row.statusText = "原图像渠道已移除，请改选 AgentAI 图像型号";
      }
      row.choices.unshift({
        value: "",
        label: "自动选择可用图像模型",
        source: agentaiSource,
        boundary: "按 AgentAI 目录自动选择默认图像模型",
        available: true,
      });
    } else {
      const isSubscriptionDefault = subscriptionFeatures.includes(feature.id);
      row.choices = catalog.models
        .filter(
          (model) =>
            supportsFeature(feature.kind, model) && model.provider === "relay",
        )
        .map((model) => {
          const relayStation = relayStations.find(
            (st) => st.id === model.stationId,
          );
          const isHub = Boolean(
            model.aiHubMix ||
              (relayStation && isAiHubMixBaseUrl(relayStation.baseUrl)),
          );
          return {
            value: model.id,
            label: model.displayName || model.actual,
            source: `${model.stationName || "算力中转站"} · ${relayStation?.baseUrl || ""}`,
            boundary:
              capability(model) +
              (isHub
                ? " · 仅超级管理员手动指定，不参与自动路由"
                : " · 算力中转站线路，需先测速验证"),
            available: Boolean(
              relayStation?.enabled &&
              relayStation.apiKeyConfigured &&
              encryptionReady() &&
              model.chatVerifiedAt,
            ),
          };
        });
      const automatic = feature.kind === "team";
      const followsChat = feature.id === "assistant_website";
      const selected = row.selection
        ? catalog.models.find((model) => model.id === row.selection)
        : defaultFeatureModel(catalog.models, feature.id);
      if (isSubscriptionDefault && !row.selection) {
        row.model = "个人订阅主通道 · 智能路由（Codex / Antigravity）";
        row.source =
          "本机个人订阅主通道 · Codex / Antigravity（按任务难度与剩余额度自由路由）";
        row.status = "configured";
        row.statusText =
          "默认使用个人订阅主通道（按难度与额度自由路由）；AiHubMix 仅在手动选择后启用，不参与路由";
      } else {
        row.model =
          !row.selection && automatic
            ? "按任务难度与输入能力自动选型"
            : !row.selection && followsChat
              ? "跟随本次对话模型"
              : selected?.actual || "所选模型暂不在目录中";
        const selectedRelayStation =
          selected?.provider === "relay"
            ? relayStations.find((st) => st.id === selected.stationId)
            : undefined;
        if (selected?.provider === "relay") {
          row.source = selectedRelayStation
            ? `${selectedRelayStation.name} · ${selectedRelayStation.baseUrl}`
            : "算力中转站";
          row.status = !selectedRelayStation?.enabled
            ? "disabled"
            : !selectedRelayStation.apiKeyConfigured || !encryptionReady()
              ? "unconfigured"
              : "configured";
          row.statusText = row.selection
            ? selectedRelayStation?.verifiedAt
              ? "超级管理员手动指定 · 仅用此模型，不参与自动路由"
              : "超级管理员手动指定 · 中转站尚未启用或测速验证"
            : selectedRelayStation?.verifiedAt
              ? "中转站已接通；按测速与调用回执验证"
              : "中转站尚未启用或测速验证";
        }
        if (automatic && !row.selection) {
          row.source = "按任务自动选型（不含 AiHubMix）";
        }
        if (!row.selection && followsChat) {
          row.source = "跟随本次对话模型";
          row.boundary += " 网站识别优先使用个人订阅主通道（Codex 联网检索）。";
        }
      }
      if (selected && row.selection)
        row.boundary += ` 当前型号：${capability(selected)}。`;
      row.choices.unshift(
        isSubscriptionDefault
          ? {
              value: "",
              label: "个人订阅主通道 · 智能路由（Codex / Antigravity）",
              source: "本机个人订阅主通道 · Codex / Antigravity",
              boundary:
                "默认根据任务难易程度与账号实时剩余额度，在已登录的 Codex / Antigravity 模型间自由路由切换；不自动路由至 AiHubMix",
              available: true,
            }
          : {
              value: "",
              label: automatic
                ? "按任务自动选型"
                : followsChat
                  ? "跟随本次对话"
                  : "系统默认",
              source: row.source,
              boundary: "使用此功能的默认路由规则（不自动路由至 AiHubMix）",
              available: true,
            },
      );
      if (
        row.selection &&
        (!selected ||
          !supportsFeature(feature.kind, selected) ||
          selected.provider !== "relay")
      ) {
        row.status = "unavailable";
        row.statusText = isSubscriptionDefault
          ? "原模型已移除，请切回「个人订阅主通道 · 智能路由」或手动改选可用模型"
          : "原渠道已移除或型号不满足功能能力，请改选可用模型";
      }
    }
    if (
      feature.id === "browser_dictation" &&
      !row.selection &&
      effectiveBailianVoice
    ) {
      row.model = bailianAsrModels.join(" / ");
      row.source = "阿里云百炼北京（已配置的语音连接）";
      row.status = "configured";
      row.statusText = "ASR 已配置，待实际识别验证";
      const credentials = [bailianVoice, savedBailianVoice].filter(Boolean);
      const matches = credentials.some(
        (credential) =>
          credential &&
          last?.source ===
            credential.workspaceId + ".cn-beijing.maas.aliyuncs.com" &&
          new Date(last.completed_at).getTime() >=
            new Date(credential.updatedAt || 0).getTime(),
      );
      if (matches && bailianAsrModels.some((model) => model === last?.model)) {
        if (last?.status === "success") {
          row.status = "ready";
          row.statusText = "最近语音识别成功";
        } else if (last?.status === "failed") {
          row.statusText = "最近语音识别失败；请检查 API Key 的 ASR 模型权限";
        }
      }
      if (row.choices[0]?.value === "") {
        row.choices[0] = {
          ...row.choices[0],
          label: "百炼语音识别（系统默认）",
          source: row.source,
          boundary: "模型授权拒绝时尝试已配置备用语音线路；AiHubMix 仅手动指定",
        };
      }
      return row;
    }
    const automatic =
      !row.selection &&
      (feature.kind === "team" || feature.id === "assistant_website");
    const usingImageAgentai = feature.kind === "image";
    const selectedModel = !usingImageAgentai
      ? row.selection
        ? catalog.models.find((model) => model.id === row.selection)
        : defaultFeatureModel(catalog.models, feature.id)
      : undefined;
    const usingRunware =
      !usingImageAgentai &&
      feature.group !== "AIGC" &&
      selectedModel?.provider === "runware";
    const selectedRelay =
      !usingImageAgentai &&
      feature.group !== "AIGC" &&
      selectedModel?.provider === "relay"
        ? relayStations.find((st) => st.id === selectedModel.stationId)
        : undefined;
    let relayHostname = "";
    try {
      if (selectedRelay?.baseUrl)
        relayHostname = new URL(selectedRelay.baseUrl).hostname;
    } catch {
      relayHostname = "";
    }
    const activeConnection = usingImageAgentai
      ? agentai
      : usingRunware
        ? runware
        : undefined;
    const matchingSource =
      feature.id === "aigc_lip_sync"
        ? last?.source === "queue.fal.run"
        : usingImageAgentai
          ? last?.source === "agentai.token6688.com"
          : usingRunware
            ? last?.source === runwareSource
            : selectedRelay
              ? Boolean(relayHostname && last?.source === relayHostname)
              : feature.group === "AIGC";
    const rwVerifiedMap =
      usingRunware &&
      runware?.verified_models &&
      typeof runware.verified_models === "object"
        ? (runware.verified_models as Record<string, { verifiedAt?: string }>)
        : {};
    const runwareModelVerifiedAt =
      usingRunware && rwVerifiedMap[row.model]?.verifiedAt
        ? new Date(rwVerifiedMap[row.model].verifiedAt!).getTime()
        : 0;
    const after = Math.max(
      new Date(binding?.updated_at || 0).getTime(),
      feature.group === "AIGC"
        ? new Date(config.aiConfigurationUpdatedAt || 0).getTime()
        : selectedRelay
          ? new Date(selectedRelay.catalogAt || 0).getTime()
          : new Date(activeConnection?.updated_at || 0).getTime(),
      usingRunware
        ? Math.max(
            new Date(runware?.catalog_at || 0).getTime(),
            runwareModelVerifiedAt,
          )
        : 0,
      ["aigc_compile", "aigc_commerce_script"].includes(feature.id)
        ? new Date(runware?.updated_at || 0).getTime()
        : 0,
    );
    const sameActiveModel =
      automatic ||
      isCompatibleModelId(
        row.model,
        last?.response_model || last?.model,
        usingRunware ? "runware" : undefined,
      );
    const sameRequestedModel =
      automatic ||
      isCompatibleModelId(
        row.model,
        last?.model,
        usingRunware ? "runware" : undefined,
      );
    if (
      row.status === "configured" &&
      (feature.group === "AIGC" ||
        (usingImageAgentai
          ? agentaiReady(agentai)
          : usingRunware
            ? runwareReady(runware)
            : selectedRelay
              ? Boolean(
                  selectedRelay.enabled &&
                  selectedRelay.apiKeyConfigured &&
                  encryptionReady(),
                )
              : false)) &&
      matchingSource &&
      last?.status === "success" &&
      new Date(last.completed_at).getTime() > after &&
      sameActiveModel
    ) {
      row.status = "ready";
      row.statusText = "最近调用成功";
    } else if (
      row.status === "configured" &&
      matchingSource &&
      last?.status === "failed" &&
      new Date(last.completed_at).getTime() > after &&
      sameRequestedModel
    ) {
      row.statusText = "最近调用失败；可检查连接与额度";
    } else if (
      row.status === "configured" &&
      matchingSource &&
      last?.status === "responded" &&
      new Date(last.completed_at).getTime() > after &&
      sameRequestedModel
    ) {
      row.statusText = "已收到响应，具体型号待核实";
    }
    return row;
  });
  for (const row of features) {
    if (!subscriptionFeatures.includes(row.id)) continue;
    if (row.id === "assistant_employee" && !row.selection) {
      row.status = "local";
      row.statusText = "按员工偏好、能力、额度与负载分配本机独立会话。是否在线以本人工作台为准，需实际交付验证";
    }
    if (row.id === "aigc_commerce_script") {
      row.status = "local";
      row.statusText = "编排导演共享工作台账号与模型偏好，连接以本机状态为准，需实际调用验证";
      row.usageNote =
        "订阅回执计入「小序多引擎 · 个人订阅」。本行统计所选中转站及工作流的服务端调用，未回传的用量与金额为未知。" +
        row.usageNote;
      continue;
    }
    row.boundary =
      "默认使用本机在线（或超级管理员授权且在线）的 Codex / Antigravity 个人订阅主通道，根据任务难易程度与各账号官方剩余额度在已登录模型中自由路由切换（桌面端 v1.22.0 起 Codex 与 Antigravity 均支持识图与联网检索）。AiHubMix 模型仅在超级管理员手动选择时启用，不参与任何自动路由或回退。" +
      row.boundary;
    if (!row.selection) {
      row.source = "本机个人订阅主通道 · Codex / Antigravity";
    }
    row.usageNote =
      "个人订阅 CLI 回执统一计入「小序多引擎 · 个人订阅」；本行仅统计超级管理员手动指定其他模型时的调用回执。" +
      row.usageNote;
  }
  return {
    features,
    historicalUsage: historicalFeatures
      .filter((feature) => latest.some((row) => row.feature_id === feature.id))
      .map((feature) => ({ ...feature, usage: usageFor(feature.id) })),
    days,
    generatedAt: new Date().toISOString(),
    recordingSince: iso(meta?.recording_since),
    catalogNotice:
      "管理目录用于配置，列出不代表已接通；聊天与功能菜单展示 Runware 强能力型号与已测速验证的算力中转站型号，图像与视频默认由 AgentAI 与三宝影像工坊提供。接通状态反映配置或最近一次验证，不保证后续可用。计费单位分别列示，未返回的费用及历史缺失记录显示未知。",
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

/** 批量将同一能力场景下的多个功能统一设置为同一模型（不支持或无权限项自动跳过并返回原因）。 */
export async function saveAiFeatureModelsBatch(c: Context, input: unknown) {
  requireAIConfiguration(c);
  const featureIdEnum = z.enum(
    aiFeatures.map((f) => f.id) as [
      (typeof aiFeatures)[number]["id"],
      ...(typeof aiFeatures)[number]["id"][],
    ],
  );
  const b = parse(
    z
      .object({
        features: z.array(featureIdEnum).min(1).max(30),
        model: z.string().max(300),
      })
      .strict(),
    input,
  );
  const overview = await aiModelManagement(c);
  const canAigc =
    c.actor.permissions.includes("aigc.use") &&
    c.actor.permissions.includes("aigc.manage");
  const updated: string[] = [];
  const skipped: { feature: string; reason: string }[] = [];
  const uniqueFeatures = [...new Set(b.features)];

  // 预筛选每个目标功能对应可用选项（兼容 aigc_compile 的 runware|<actual> 编码与标准 model.id）
  const targets: {
    feature: (typeof aiFeatures)[number]["id"];
    modelValue: string;
    label: string;
  }[] = [];
  for (const featureId of uniqueFeatures) {
    const row = overview.features.find((f) => f.id === featureId);
    if (!row || row.mode !== "select") {
      skipped.push({ feature: featureId, reason: "该功能不支持下拉选型" });
      continue;
    }
    if (row.group === "AIGC" && !canAigc) {
      skipped.push({ feature: featureId, reason: "缺少 AIGC 管理权限" });
      continue;
    }
    let matched = row.choices.find(
      (choice) => choice.value === b.model && choice.available,
    );
    if (!matched && b.model && featureId === "aigc_compile") {
      // 标准模型 ID（如 runware:google/gemini-4-carbon 或 actual）映射到 aigc_compile 的 runware|<actual>
      const suffix = b.model.replace(/^runware:/, "");
      matched = row.choices.find(
        (choice) =>
          choice.available &&
          (choice.value === `runware|${suffix}` ||
            choice.value.endsWith(`|${suffix}`) ||
            choice.label === b.model),
      );
    }
    if (!matched && b.model && featureId === "aigc_image") {
      // 兼容 assistant_image（agentai:<actual>）与 aigc_image（<actual> 或 label）的跨表映射
      const stripped = b.model.replace(/^agentai:/i, "").toLowerCase();
      matched = row.choices.find(
        (choice) =>
          choice.available &&
          (choice.value.toLowerCase() === stripped ||
            choice.value.replace(/^agentai:/i, "").toLowerCase() === stripped ||
            choice.label.toLowerCase().includes(stripped)),
      );
    }
    if (!matched) {
      skipped.push({
        feature: featureId,
        reason: "所选模型不满足该功能能力要求或线路未就绪",
      });
      continue;
    }
    targets.push({
      feature: featureId,
      modelValue: matched.value,
      label: matched.label,
    });
  }

  if (!targets.length) {
    fail(
      "AI_MODEL_UNAVAILABLE",
      "所选模型暂不适用于目标功能或对应线路尚未接通，请先检查连接配置",
      400,
    );
  }

  await command(c, "ai-management.model-batch", b, async (tx) => {
    for (const target of targets) {
      await tx.$executeRawUnsafe(
        "INSERT INTO public.ai_feature_models(feature_id,revision) VALUES($1,1) ON CONFLICT DO NOTHING",
        target.feature,
      );
      const old = (await one(
        tx,
        "SELECT model_ref FROM public.ai_feature_models WHERE feature_id=$1 FOR UPDATE",
        target.feature,
      ))!;
      await tx.$executeRawUnsafe(
        "UPDATE public.ai_feature_models SET model_ref=$2,revision=revision+1,updated_by=$3::bigint,updated_at=now() WHERE feature_id=$1",
        target.feature,
        target.modelValue,
        c.actor.id,
      );
      await audit(
        tx,
        c,
        "AI_FEATURE_MODEL",
        "ai_feature_models",
        null,
        { feature: target.feature, model: old.model_ref },
        {
          feature: target.feature,
          model: target.modelValue,
          label: target.label,
          batch: true,
        },
      );
      updated.push(target.feature);
    }
    return { updated, skipped };
  });

  return { updated, skipped };
}

/** 构造模型在配置面板中展示的所属渠道名称 */
function pickerChannelLabel(model: AgentInternalModel) {
  if (model.provider === "relay") {
    return model.stationName || "算力中转站";
  }
  if (model.provider === "runware") {
    return "Runware";
  }
  if (model.provider === "agentai") {
    return "AgentAI";
  }
  return model.provider || "其他渠道";
}

/** 读取超级管理员配置的工作台对话模型下拉列表及全部可选模型 */
export async function readAssistantPickerManagement(
  c: Context,
): Promise<AssistantPickerConfig> {
  requireAIConfiguration(c);
  const [stored, catalog] = await Promise.all([
    readAssistantModelPickerConfig(),
    agentModelCandidates(),
  ]);
  const connected = await safeConnectedModelRefs(catalog.models);
  const options: AssistantPickerModelOption[] = catalog.models
    .filter(
      (m) =>
        m.provider !== "bailian" &&
        m.provider !== "agentai" &&
        m.provider !== "runware" &&
        !m.id.startsWith("runware/"),
    )
    .map((m) => ({
      id: m.id,
      label: m.displayName || m.name,
      provider: m.provider || "relay",
      channelLabel: pickerChannelLabel(m),
      vision: Boolean(m.vision),
      available: connected.has(m.id),
    }));

  // 未显式配置时，预选当前默认展示的已接通多模态模型
  const defaultAllowed = options
    .filter((m) => m.available && m.vision)
    .map((m) => m.id);

  const sanitizedStoredAllowed = stored.allowedModels.filter(
    (id) => !id.startsWith("runware/") && !id.startsWith("runware|"),
  );

  return {
    configured: stored.configured && sanitizedStoredAllowed.length > 0,
    allowedModels:
      stored.configured && sanitizedStoredAllowed.length > 0
        ? sanitizedStoredAllowed
        : defaultAllowed,
    revision: stored.revision,
    updatedAt: stored.updatedAt,
    options,
  };
}

/** 超级管理员保存工作台对话可选模型列表（支持自定义顺序或恢复默认） */
export async function saveAssistantPickerManagement(
  c: Context,
  input: unknown,
): Promise<AssistantPickerConfig> {
  requireAIConfiguration(c);
  const b = parse(
    z
      .object({
        configured: z.boolean(),
        allowedModels: z
          .array(z.string().trim().min(1).max(200))
          .max(100)
          .default([]),
        revision: z.number().int().min(1).optional(),
      })
      .strict(),
    input,
  );
  const uniqueModels = [...new Set(b.allowedModels)].filter(
    (id) => !id.startsWith("runware/") && !id.startsWith("runware|"),
  );
  if (b.configured && !uniqueModels.length) {
    fail(
      "EMPTY_ASSISTANT_PICKER",
      "请至少勾选 1 个展示模型，或点击「恢复默认」",
      400,
    );
  }
  await command(c, "ai-management.assistant-picker", b, async (tx) => {
    await ensureAssistantPickerTable(tx);
    await tx.$executeRawUnsafe(
      "INSERT INTO public.assistant_chat_model_picker(id, configured, allowed_models, revision) VALUES(1, false, '[]'::jsonb, 1) ON CONFLICT (id) DO NOTHING",
    );
    const old = (await one(
      tx,
      "SELECT configured, allowed_models, revision FROM public.assistant_chat_model_picker WHERE id=1 FOR UPDATE",
    ))!;
    if (b.revision !== undefined && Number(old.revision) !== b.revision) {
      fail("CONFLICT", "工作台模型列表配置已被其他管理员更新，请刷新后重试", 409);
    }
    const nextModels = b.configured ? uniqueModels : [];
    await tx.$executeRawUnsafe(
      "UPDATE public.assistant_chat_model_picker SET configured=$1, allowed_models=$2::jsonb, revision=revision+1, updated_by=$3::bigint, updated_at=now() WHERE id=1",
      b.configured,
      JSON.stringify(nextModels),
      c.actor.id,
    );
    await audit(
      tx,
      c,
      "AI_ASSISTANT_PICKER",
      "assistant_chat_model_picker",
      null,
      {
        configured: Boolean(old.configured),
        allowedModels: Array.isArray(old.allowed_models)
          ? old.allowed_models
          : [],
      },
      {
        configured: b.configured,
        allowedModels: nextModels,
      },
    );
    return { configured: b.configured, allowedModels: nextModels };
  });
  return readAssistantPickerManagement(c);
}
