import { aiFetch } from "../../ai-metering.js";
import { randomUUID } from "node:crypto";
import { HttpException } from "@nestjs/common";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
} from "../../../../../packages/database/src/index.js";
import {
  audioJobSchema,
  documentJobSchema,
  imageJobSchema,
  videoJobSchema,
  videoGenerationSchema,
  type AgentJob,
} from "../../../../../packages/contracts/src/assistant-agent.js";
import {
  bailianSpeechModel,
  bailianSystemSpeechVoices,
} from "../../../../../packages/contracts/src/assistant-voice.js";
import { assistantPublicText } from "../../../../../packages/contracts/src/ai-presentation.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";
import {
  agentFileView,
  openAgentImage,
  ownedAgentFiles,
  saveAgentFile,
  inspectAgentUpload,
} from "./agent-files.js";
import { resolveImageModel } from "./agent-models.js";
import { createAgentDocument } from "./agent-documents.js";
import { validateHtmlArtifactQuality } from "./html-artifact-quality.js";
import {
  concatMp3Buffers,
  editVideo,
  extractVideoReferenceFrames,
  muxVideoWithAudio,
} from "./agent-media.js";
import {
  getBailianVoiceConnection,
  synthesizeBailianSystemSpeech,
} from "../aigc/bailian-voice-provider.js";
import { buildCharacterFaceLockDirective } from "../aigc/digital-human-characters.js";
import { decryptSecret, encryptionReady } from "../analytics/secrets.js";
import sharp from "sharp";
import * as teamVideo from "./team-video.js";
import {
  isQuotaOrAccessExhausted,
  markProviderQuotaExhausted,
} from "../../ai-quota-cooldown.js";
import { assertPublicRelayHost, normalizeRelayBaseUrl } from "./smart-models.js";
import {
  agentaiBaseUrl,
  agentaiReady,
  readAgentAiConnection,
} from "./agentai-connection.js";

/**
 * 统一角色库参考图锁脸重排与提示词注入：
 * - 只要传入的参考图中包含角色库视图（metadata.kind === "character" 或 characterViewSlot），
 *   自动将面部特写（face）排在首位（<IMAGE_1>），其余角色视图紧随其后，再接其他参考图；
 * - 并自动在 prompt 前部追加显式 <IMAGE_1> 角色库人脸锁定硬约束指令。
 */
export function applyCharacterFaceLockToMediaInputs<T extends Record<string, any>>(
  files: readonly T[],
  prompt: string,
): { files: T[]; prompt: string; locked: boolean; characterName?: string } {
  if (!files.length) return { files: [...files], prompt, locked: false };
  const readMeta = (f: T) =>
    f.metadata && typeof f.metadata === "object"
      ? (f.metadata as Record<string, unknown>)
      : {};
  const isCharFile = (f: T) => {
    const meta = readMeta(f);
    return meta.kind === "character" || Boolean(meta.characterViewSlot);
  };
  const isFaceFile = (f: T) => readMeta(f).characterViewSlot === "face";

  const charFiles = files.filter(isCharFile);
  if (!charFiles.length) return { files: [...files], prompt, locked: false };

  const faceFiles = charFiles.filter(isFaceFile);
  const otherCharFiles = charFiles.filter((f) => !isFaceFile(f));
  const nonCharFiles = files.filter((f) => !isCharFile(f));
  const ordered = [...faceFiles, ...otherCharFiles, ...nonCharFiles];

  const primaryMeta = readMeta(ordered[0]);
  const charName =
    (typeof primaryMeta.characterName === "string" &&
      primaryMeta.characterName.trim()) ||
    undefined;
  const extraRefLabels = ordered
    .slice(1, faceFiles.length + otherCharFiles.length)
    .map((_, idx) => `<IMAGE_${idx + 2}>`);
  const directive = buildCharacterFaceLockDirective({
    name: charName,
    faceRefLabel: "<IMAGE_1>",
    extraRefLabels,
  });
  const nextPrompt = prompt.includes("STRICT IDENTITY & FACE LOCK")
    ? prompt
    : `${directive}\n${prompt}`;
  return { files: ordered, prompt: nextPrompt, locked: true, characterName: charName };
}

/** 将长篇语音稿按段落与标点切分为适合单次语音合成的自然短句片段 */
export function splitSpeechText(text: string, maxChars = 420): string[] {
  const limit = Math.max(60, Math.min(800, Math.floor(maxChars)));
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];
  if (cleaned.length <= limit) return [cleaned];

  const chunks: string[] = [];
  const paragraphs = cleaned
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const para of paragraphs) {
    if (para.length <= limit) {
      const last = chunks.at(-1);
      if (last && last.length + 1 + para.length <= limit) {
        chunks[chunks.length - 1] = `${last}\n${para}`;
      } else {
        chunks.push(para);
      }
      continue;
    }
    const sentences = para
      .split(/(?<=[。！？!?；;])/u)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const sentence of sentences) {
      if (sentence.length <= limit) {
        const last = chunks.at(-1);
        if (last && last.length + sentence.length <= limit) {
          chunks[chunks.length - 1] = `${last}${sentence}`;
        } else {
          chunks.push(sentence);
        }
        continue;
      }
      const clauses = sentence
        .split(/(?<=[，,、])/u)
        .map((c) => c.trim())
        .filter(Boolean);
      for (const clause of clauses) {
        if (clause.length <= limit) {
          const last = chunks.at(-1);
          if (last && last.length + clause.length <= limit) {
            chunks[chunks.length - 1] = `${last}${clause}`;
          } else {
            chunks.push(clause);
          }
        } else {
          for (let offset = 0; offset < clause.length; offset += limit) {
            chunks.push(clause.slice(offset, offset + limit));
          }
        }
      }
    }
  }
  return chunks.filter(Boolean);
}

/** 根据文件扩展名或 MIME 类型解析音频文件标准后缀 */
function resolveAudioExt(name: string, mime: string): ".mp3" | ".wav" | ".m4a" {
  const lower = name.toLowerCase();
  if (lower.endsWith(".wav") || mime === "audio/wav") return ".wav";
  if (lower.endsWith(".m4a") || mime === "audio/mp4" || mime === "audio/x-m4a")
    return ".m4a";
  return ".mp3";
}

/** 读取指定对话历史已完成任务产出的文件元信息，用于支持对话内多模态素材直接串联 */
export async function listConversationJobFiles(
  c: Context,
  jobIds: string[],
): Promise<
  Array<{ id: string; name: string; mime: string; duration?: number }>
> {
  const validJobIds = [...new Set(jobIds)].filter((id) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  );
  if (!validJobIds.length) return [];
  const jobRows = await rows(
    db,
    "SELECT output_ids FROM public.personal_assistant_jobs WHERE user_id=$1::bigint AND id=ANY($2::uuid[]) AND status='DONE'",
    c.actor.id,
    validJobIds,
  );
  const fileIds = [
    ...new Set(
      jobRows.flatMap((j) =>
        Array.isArray(j.output_ids) ? (j.output_ids as string[]) : [],
      ),
    ),
  ];
  if (!fileIds.length) return [];
  const fileRows = await rows(
    db,
    "SELECT id,name,mime,metadata FROM public.personal_assistant_files WHERE user_id=$1::bigint AND id=ANY($2::uuid[]) ORDER BY created_at DESC LIMIT 30",
    c.actor.id,
    fileIds,
  );
  return fileRows.map((f) => ({
    id: String(f.id),
    name: String(f.name),
    mime: String(f.mime),
    ...(typeof f.metadata?.duration === "number"
      ? { duration: f.metadata.duration }
      : {}),
  }));
}

const common = {
  title: { type: "string", description: "简短的文件/任务名称" },
};
export const agentToolDefinitions = [
  {
    type: "function",
    function: {
      name: "create_document",
      description:
        "按用户要求创建或根据附件内容整理可预览和下载的文件（支持 html 独立互动网页/网页小游戏/可视化报告，以及 docx/xlsx/pptx/md/txt/csv）。当用户要求生成 HTML 页面、网页小游戏、信息图、可视化简报或网页成品时，请直接调用本工具（format 选 html 并把完整零外链单文件 HTML 源码写入 htmlContent，或写入 sections 自动排版），右侧安全沙箱原生支持 Canvas、键盘/触屏事件与 Web Audio 音效（零外网隔离），对话正文只总结玩法或核心要点并提示点击右侧预览，无需在聊天正文输出大段 HTML 代码，也禁止输出“无画面请下载打开”等免责话术。若本工具返回 HTML 质量验收错误，请立即修复源码后重新调用本工具提交。",
      parameters: {
        type: "object",
        properties: {
          ...common,
          format: {
            type: "string",
            enum: ["html", "docx", "xlsx", "pptx", "md", "txt", "csv"],
          },
          htmlContent: {
            type: "string",
            description:
              "当 format 为 html 时可选传入完整独立的零外链单文件 HTML 源码（含内联 CSS/JS；网页游戏需具备首帧完整画面、程序化像素/精细绘图、状态机与 Web Audio 音效）；留空时由 sections 自动排版渲染为网页报告",
          },
          sections: {
            type: "array",
            items: {
              type: "object",
              properties: {
                heading: { type: "string" },
                text: { type: "string" },
                rows: {
                  type: "array",
                  items: {
                    type: "array",
                    items: { type: ["string", "number", "boolean", "null"] },
                  },
                },
              },
              required: ["heading", "text", "rows"],
              additionalProperties: false,
            },
          },
        },
        required: ["title", "format", "sections"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_image",
      description:
        "根据用户明确要求生图或参考图片编辑，使用界面选择的图像创作服务，每次一张。原始图片保持不变。仅能引用本次/历史对话的附件ID，返回后台任务。",
      parameters: {
        type: "object",
        properties: {
          ...common,
          prompt: { type: "string" },
          referenceIds: { type: "array", items: { type: "string" } },
          aspectRatio: {
            type: "string",
            enum: [
              "1:1",
              "16:9",
              "9:16",
              "4:3",
              "3:4",
              "3:2",
              "2:3",
              "4:5",
              "5:4",
              "21:9",
            ],
          },
          resolution: {
            type: "string",
            description: "可选分辨率档位，如 1K / 2K / 4K",
          },
        },
        required: ["title", "prompt", "referenceIds", "aspectRatio"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_video",
      description:
        "全模态 AI 视频生成工具：支持纯文本生视频、单图/多图参考生视频、基于已上传参考视频抽帧生视频（videoReferenceId），并可将已上传或刚生成的音频文件（audioFileId）自动合轨配音成片，单段最长 30 秒。未提供参考图时系统会自动绘制高契合度分镜首帧再生成真实 MP4 视频。返回后台任务 ID，完成后即可在右侧播放与下载。",
      parameters: {
        type: "object",
        properties: {
          ...common,
          prompt: {
            type: "string",
            description: "视频画面、主体动作、运镜与光影风格描述",
          },
          referenceIds: {
            type: "array",
            items: { type: "string" },
            description: "可选参考图片素材 ID 列表（0~8 张）；纯文生视频时传空数组 []",
          },
          videoReferenceId: {
            type: "string",
            description: "可选参考视频素材 ID，系统将抽取关键帧引导新视频画面风格",
          },
          audioFileId: {
            type: "string",
            description:
              "可选配音或背景音乐文件 ID（支持已上传音频或刚用 generate_audio 生成的 MP3），视频成片后自动合轨",
          },
          audioMixMode: {
            type: "string",
            enum: ["replace", "mix"],
            description: "配音合轨模式：replace 替换原声（默认），mix 保留原声并叠加配音",
          },
          duration: {
            type: "integer",
            minimum: 1,
            maximum: 30,
            description: "成片时长（秒），常用 5 / 8 / 10 / 15",
          },
          aspectRatio: {
            type: "string",
            enum: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "3:2", "2:3"],
          },
          resolution: {
            type: "string",
            description: "可选输出清晰度，如 480p / 720p / 1080p",
          },
        },
        required: ["title", "prompt", "duration", "aspectRatio"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_video",
      description:
        "真实剪辑已上传视频：按 clips 顺序裁切和拼接，可 0.5~2 倍速、静音、调整画幅（等比缩放留边），并支持传入 audioFileId 为成片替换或叠加配音/背景音乐，成片最长 10 分钟。时间以秒为单位。返回后台任务，成功才可播放和下载 MP4。",
      parameters: {
        type: "object",
        properties: {
          ...common,
          clips: {
            type: "array",
            items: {
              type: "object",
              properties: {
                fileId: { type: "string" },
                start: { type: "number" },
                end: { type: "number" },
                speed: { type: "number" },
              },
              required: ["fileId", "start", "end", "speed"],
              additionalProperties: false,
            },
          },
          aspectRatio: {
            type: "string",
            enum: ["original", "16:9", "9:16", "1:1"],
          },
          mute: { type: "boolean" },
          audioFileId: {
            type: "string",
            description: "可选配音或背景音轨文件 ID，剪辑完成后自动合轨进成片",
          },
          audioMixMode: {
            type: "string",
            enum: ["replace", "mix"],
            description: "合轨方式：replace 替换原声（默认），mix 与原声混合",
          },
        },
        required: ["title", "clips", "aspectRatio", "mute"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_audio",
      description:
        "多模态音频输出工具：将播报稿、口播文案、有声摘要、播客脚本或语音回复合成为真实可播放、可下载的 MP3 音频文件（最长 4000 字，自动智能分段拼接）。适用于用户要求输出音频文件、生成配音/旁白/语音播报，或需要文本与音频同步交付的场景；生成的 MP3 还可作为后续 generate_video 或 edit_video 的配音音轨。返回后台任务 ID，完成后即可直接播放、右侧预览和下载。",
      parameters: {
        type: "object",
        properties: {
          ...common,
          text: {
            type: "string",
            description: "需要合成为语音 MP3 的完整口播/旁白/回复文本（1~4000 字）",
          },
          voice: {
            type: "string",
            enum: ["longanhuan", "longanyang", "longhuhu_v3", "longpaopao_v3"],
            description:
              "可选音色：longanhuan（知性女声）、longanyang（沉稳男声）、longhuhu_v3（亲切女声）、longpaopao_v3（活力童声）；留空默认使用系统语音设置音色",
          },
        },
        required: ["title", "text"],
        additionalProperties: false,
      },
    },
  },
];
export async function queueAgentJob(
  c: Context,
  name: string,
  args: string,
  requestId: string,
  callId: string,
  allowedIds: string[],
  imageRef?: string,
  videoRef?: string,
  teamLease?: string,
) {
  requireAssistant(c);
  if (args.length > 200000)
    fail("TOOL_INVALID", "任务内容过大，请分段处理", 400);
  let value: unknown;
  try {
    value = JSON.parse(args);
  } catch {
    fail("TOOL_INVALID", "任务参数无效", 400);
  }
  const kind =
    name === "create_document"
      ? "document"
      : name === "generate_image"
        ? "image"
        : name === "edit_video" || name === "generate_video"
          ? "video"
          : name === "generate_audio"
            ? "audio"
            : null;
  if (!kind) fail("TOOL_INVALID", "工具不可用", 400);
  const parsed =
    kind === "document"
      ? parse(documentJobSchema, value)
      : kind === "image"
        ? parse(imageJobSchema, value)
        : kind === "audio"
          ? parse(audioJobSchema, value)
          : name === "generate_video"
            ? parse(videoGenerationSchema, value)
            : parse(videoJobSchema, value);
  const body: Row = { ...parsed };
  body.title = assistantPublicText(body.title);
  // HTML 交付物在入队前先过静态语法与互动完整性门禁，不通过则立刻打回给模型在当前轮自动修复
  if (
    kind === "document" &&
    body.format === "html" &&
    typeof body.htmlContent === "string" &&
    body.htmlContent.trim()
  ) {
    const quality = validateHtmlArtifactQuality({
      title: String(body.title || ""),
      html: body.htmlContent,
    });
    if (!quality.passed) {
      fail("HTML_QUALITY_REJECTED", quality.repairMessage, 400);
    }
  }
  const refs: string[] = [
    ...new Set(
      kind === "image"
        ? (body.referenceIds as string[])
        : name === "generate_video"
          ? [
              ...(body.referenceIds as string[]),
              ...(body.videoReferenceId ? [String(body.videoReferenceId)] : []),
              ...(body.audioFileId ? [String(body.audioFileId)] : []),
            ]
          : kind === "video"
            ? [
                ...(body.clips as Row[]).map((clip) => String(clip.fileId)),
                ...(body.audioFileId ? [String(body.audioFileId)] : []),
              ]
            : [],
    ),
  ];
  if (refs.some((id) => !allowedIds.includes(id)))
    fail("FILE_SCOPE", "请先将所需素材附加到本次对话", 400);
  const files = refs.length ? await ownedAgentFiles(c, refs) : [];
  if (kind === "image") {
    if (files.some((f) => !f.mime.startsWith("image/")))
      fail("FILE_TYPE", "参考素材必须为图片", 400);
    const model = await resolveImageModel(imageRef);
    if (!model.aspects.includes(body.aspectRatio))
      fail(
        "IMAGE_ASPECT",
        "所选图像能力不支持此画幅，可用比例：" +
          model.aspects.filter((v) => v !== "auto").join("、"),
        400,
      );
    if (refs.length && !model.reference)
      fail("IMAGE_REFERENCE", "所选图像能力不支持参考图，请重新选择", 400);
    body.model = model.actual;
  }
  if (kind === "audio") {
    const voiceConn =
      (await getBailianVoiceConnection("configured").catch(() => undefined)) ||
      (await getBailianVoiceConnection("saved").catch(() => undefined));
    if (!voiceConn)
      fail(
        "VOICE_UNAVAILABLE",
        "语音输出服务尚未配置，请联系管理员在百炼语音设置中完成配置后使用",
        400,
      );
    if (!body.voice) {
      const savedVoice = await one(
        db,
        "SELECT voice FROM public.assistant_voice_settings WHERE id=1",
      ).catch(() => undefined);
      const preferred = String(savedVoice?.voice || "");
      body.voice = (bailianSystemSpeechVoices as readonly string[]).includes(
        preferred,
      )
        ? preferred
        : bailianSystemSpeechVoices[0];
    }
    body.model = bailianSpeechModel;
  }
  if (name === "generate_video") {
    const imageRefIds: string[] = Array.isArray(body.referenceIds)
      ? body.referenceIds
      : [];
    for (const refId of imageRefIds) {
      const file = files.find((f) => f.id === refId);
      if (!file?.mime.startsWith("image/"))
        fail("FILE_TYPE", "视频生成参考图素材必须为图片", 400);
    }
    if (body.videoReferenceId) {
      const videoFile = files.find((f) => f.id === body.videoReferenceId);
      if (!videoFile?.mime.startsWith("video/"))
        fail("FILE_TYPE", "参考视频素材必须为视频文件", 400);
    }
    if (body.audioFileId) {
      const audioFile = files.find((f) => f.id === body.audioFileId);
      if (!audioFile?.mime.startsWith("audio/"))
        fail("FILE_TYPE", "视频配音素材必须为音频文件（MP3 / WAV / M4A）", 400);
    }
    const allowAutoStoryboard =
      !teamLease || imageRefIds.length === 0 || Boolean(body.videoReferenceId);
    const selected = await teamVideo.resolveTeamVideoModel(
      c,
      videoRef,
      body as {
        duration: number;
        aspectRatio: string;
        referenceIds: string[];
        resolution?: string;
      },
      { allowAutoStoryboard },
    );
    const plannedFromInputs =
      imageRefIds.length + (body.videoReferenceId ? 2 : 0);
    if (plannedFromInputs < selected.info.minImages) {
      const imgModel = await resolveImageModel(imageRef);
      body.storyboardImageModel = imgModel.actual;
    }
    body.minRequiredImages = selected.info.minImages;
    if (typeof teamVideo.preflightTeamVideoArgs === "function") {
      await teamVideo.preflightTeamVideoArgs(
        c,
        selected,
        body as {
          prompt: string;
          duration: number;
          aspectRatio: string;
          referenceIds: string[];
        },
        {
          plannedReferenceCount: Math.max(
            plannedFromInputs,
            selected.info.minImages,
          ),
        },
      );
    }
    body.generation = true;
    body.videoSelection = selected.selection;
    body.model = selected.info.model;
  }
  if (kind === "video" && name !== "generate_video") {
    for (const clip of body.clips) {
      const file = files.find((f) => f.id === clip.fileId);
      if (
        !file?.mime.startsWith("video/") ||
        clip.end > Number(file.metadata?.duration) + 0.1
      )
        fail("VIDEO_RANGE", "素材类型或裁切时间无效，请核对视频时长", 400);
    }
    if (body.audioFileId) {
      const audioFile = files.find((f) => f.id === body.audioFileId);
      if (!audioFile?.mime.startsWith("audio/"))
        fail("FILE_TYPE", "视频配音素材必须为音频文件（MP3 / WAV / M4A）", 400);
    }
  }
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "assistant-jobs:" + c.actor.id,
    );
    if (teamLease) {
      const parent = await one(
        tx,
        "SELECT id FROM public.personal_assistant_team_runs WHERE id=$1::uuid AND user_id=$2::bigint AND lease_id=$3::uuid AND status IN ('PLANNING','RUNNING','REVIEWING') FOR UPDATE",
        requestId,
        c.actor.id,
        teamLease,
      );
      if (!parent)
        fail("TEAM_STOPPED", "团队任务已停止，未提交新的创作任务", 409);
    }
    const previous = await one(
      tx,
      "SELECT id,status FROM public.personal_assistant_jobs WHERE user_id=$1::bigint AND request_id=$2::uuid AND call_id=$3",
      c.actor.id,
      requestId,
      callId,
    );
    if (previous)
      return { id: previous.id, status: previous.status, title: body.title };
    const active = await one(
      tx,
      "SELECT count(*)::int AS n FROM public.personal_assistant_jobs WHERE user_id=$1::bigint AND status IN ('QUEUED','RUNNING')",
      c.actor.id,
    );
    if (active!.n >= 24)
      fail(
        "JOBS_BUSY",
        "已有24个文件任务在排队或处理中，请等待完成后继续",
        409,
      );
    const id = randomUUID();
    await tx.$executeRawUnsafe(
      "INSERT INTO public.personal_assistant_jobs(id,user_id,request_id,call_id,kind,title,input,model) VALUES($1::uuid,$2::bigint,$3::uuid,$4,$5,$6,$7::jsonb,$8)",
      id,
      c.actor.id,
      requestId,
      callId,
      kind,
      body.title,
      JSON.stringify(body),
      body.model || null,
    );
    return {
      id,
      status: "QUEUED",
      title: body.title,
      note: "已加入后台任务，尚未完成。结果显示在任务与文件，不要声称已生成成功。",
    };
  });
}
export async function listAgentJobs(c: Context): Promise<AgentJob[]> {
  requireAssistant(c);
  const jobs = await rows(
    db,
    "SELECT id,request_id,kind,title,status,stage,progress,output_ids,error_note,created_at,updated_at FROM public.personal_assistant_jobs WHERE user_id=$1::bigint ORDER BY created_at DESC LIMIT 60",
    c.actor.id,
  );
  const ids = jobs.flatMap((j) => j.output_ids);
  const files = ids.length
    ? await rows(
        db,
        "SELECT id,name,mime,size,source,metadata,created_at FROM public.personal_assistant_files WHERE user_id=$1::bigint AND id=ANY($2::uuid[])",
        c.actor.id,
        ids,
      )
    : [];
  return jobs.map((j) => ({
    id: j.id,
    requestId: j.request_id,
    kind: j.kind,
    title: assistantPublicText(j.title),
    status: j.status,
    stage: assistantPublicText(j.stage),
    progress: j.progress,
    error: assistantPublicText(j.error_note),
    files: files.filter((f) => j.output_ids.includes(f.id)).map(agentFileView),
    createdAt: new Date(j.created_at).toISOString(),
    updatedAt: new Date(j.updated_at).toISOString(),
  }));
}
export async function cancelAgentJob(c: Context, id: string) {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  const row = await one(
    db,
    "UPDATE public.personal_assistant_jobs SET status='CANCELED',stage='已取消',updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint AND status='QUEUED' RETURNING id",
    id,
    c.actor.id,
  );
  if (!row) fail("JOB_STATE", "任务已开始或结束，无法取消排队", 409);
  return { canceled: true };
}
function scrubAgentSecretText(text: string) {
  return text
    .replace(/Bearer\s+\S+/gi, "Bearer [已隐藏]")
    .replace(/sk-[A-Za-z0-9._-]+/gi, "[密钥已隐藏]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[链接已隐藏]");
}
const safeBusinessErrorPrefix =
  /^(HTML|媒体|视频|音频|语音|配音|合轨|分镜|裁切|成片|图像|文档|任务|个人|所选|尚未配置|AgentAI|三宝|百炼|xAI|供应商|远端|请先|请配置|参考|当前模型|MiniMax|Grok|Kling|Seedance|Vidu|Hailuo|Veo|Sora)/;
const safeBusinessErrorHint = /(提示词超过|不支持|参考图须为|HTTP \d{3})/;
export const safeAgentError = (e: unknown) => {
  if (e instanceof HttpException) {
    const raw = String((e.getResponse() as Row).error?.message || "");
    const maxLen = raw.startsWith("HTML 产物未通过质量验收") ? 460 : 220;
    return assistantPublicText(
      scrubAgentSecretText(raw).slice(0, maxLen) || "任务服务暂不可用",
    );
  }
  if (e instanceof Error) {
    const cleaned = scrubAgentSecretText(e.message).trim();
    const looksLikeInternal =
      /(?:\bat\s+\S+\(|\b(?:SELECT|INSERT|UPDATE|DELETE|FROM|WHERE)\b|ECONNREFUSED|ENOTFOUND|stack)/i.test(
        cleaned,
      );
    if (
      cleaned &&
      !looksLikeInternal &&
      (safeBusinessErrorPrefix.test(cleaned) ||
        safeBusinessErrorHint.test(cleaned))
    ) {
      return assistantPublicText(cleaned.slice(0, 220));
    }
  }
  return assistantPublicText("任务处理失败，请检查素材与参数后重新发起；未自动重试");
};

/** 复用已配置的图像模型（AgentAI 主通道 + 中转站降级通道）渲染单张 PNG 图像 */
async function renderAgentImageBuffer(
  params: {
    model: string;
    prompt: string;
    aspectRatio: string;
    resolution?: string;
    referenceBuffers: Buffer[];
  },
  progress: (n: number, stage: string) => Promise<void>,
  signal: AbortSignal,
  stageLabel = "图像渲染中",
): Promise<Buffer> {
  const agentai = await readAgentAiConnection();
  const hasAgentai = agentaiReady(agentai);
  let rawImageBuffer: Buffer | undefined;
  let agentaiFailedMsg = "";
  let tryRelayFallback = !hasAgentai;

  if (hasAgentai && agentai?.api_key_encrypted) {
    const apiKey = decryptSecret(String(agentai.api_key_encrypted));
    const uploadedUrls: string[] = [];
    for (const refBuf of params.referenceBuffers) {
      const resized = openAgentImage(refBuf).resize({
        width: 1800,
        height: 1800,
        fit: "inside",
        withoutEnlargement: true,
      });
      const meta = await resized.metadata().catch(() => undefined);
      const keepPng = Boolean(meta?.hasAlpha);
      const uploadBuf = keepPng
        ? await resized.png().toBuffer()
        : await resized.jpeg({ quality: 92 }).toBuffer();
      const form = new FormData();
      form.set(
        "file",
        new Blob([new Uint8Array(uploadBuf)], {
          type: keepPng ? "image/png" : "image/jpeg",
        }),
        keepPng ? "reference.png" : "reference.jpg",
      );
      const upResp = await fetch(new URL("/v1/files", agentaiBaseUrl), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });
      if (!upResp.ok) {
        throw Error(`AgentAI 参考图上传失败 HTTP ${upResp.status}`);
      }
      const upJson = (await upResp.json()) as { url?: unknown };
      const parsedUrl =
        typeof upJson.url === "string" ? new URL(upJson.url) : null;
      if (!parsedUrl || parsedUrl.protocol !== "https:") {
        throw Error("AgentAI 参考图返回了无效链接");
      }
      uploadedUrls.push(parsedUrl.toString());
    }

    const mode =
      uploadedUrls.length === 0
        ? "text-to-image"
        : uploadedUrls.length === 1
          ? "image-edit"
          : "multi-reference";
    const invokeAgentAiImage = (useMode: string) =>
      aiFetch(
        "assistant_image",
        new URL("/api/v1/model-runtime/invoke", agentaiBaseUrl).toString(),
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "X-Schedule-Strategy": "balanced",
          },
          body: JSON.stringify({
            model_id: params.model,
            modality: "image",
            client_request_id: randomUUID(),
            params: {
              prompt: params.prompt,
              aspect_ratio: params.aspectRatio,
              ...(params.resolution ? { resolution: params.resolution } : {}),
              count: 1,
              output_format: "png",
              mode: useMode,
              ...(uploadedUrls.length ? { images: uploadedUrls } : {}),
            },
          }),
        },
      );
    let effectiveMode = mode;
    let invokeResp = await invokeAgentAiImage(effectiveMode);
    if (
      !invokeResp.ok &&
      (invokeResp.status === 400 || invokeResp.status === 422) &&
      effectiveMode === "multi-reference"
    ) {
      void invokeResp.body?.cancel().catch(() => {});
      effectiveMode = "image-edit";
      invokeResp = await invokeAgentAiImage(effectiveMode);
    }
    if (!invokeResp.ok) {
      const errText = (await invokeResp.text().catch(() => "")).slice(0, 2048);
      console.warn("agent_image_invoke_failed", {
        model: params.model,
        mode: effectiveMode,
        status: invokeResp.status,
        err: errText.slice(0, 300),
      });
      if (isQuotaOrAccessExhausted(invokeResp.status, errText)) {
        markProviderQuotaExhausted(
          "agentai",
          `AgentAI 图像创作受限（HTTP ${invokeResp.status}）`,
        );
        tryRelayFallback = true;
      }
      agentaiFailedMsg = `AgentAI 图像服务返回 HTTP ${invokeResp.status}，请检查余额或稍后重试`;
    } else {
      const invokeJson = (await invokeResp.json()) as {
        task_id?: unknown;
        error?: unknown;
        code?: unknown;
      };
      if (typeof invokeJson.task_id !== "string" || !invokeJson.task_id) {
        throw Error("AgentAI 图像任务提交未返回任务编号");
      }
      const deadline = Date.now() + 300000;
      let outputUrl = "";
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        const pollResp = await fetch(
          new URL(
            `/v1/tasks/${encodeURIComponent(invokeJson.task_id)}`,
            agentaiBaseUrl,
          ),
          {
            method: "GET",
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
            headers: { Authorization: `Bearer ${apiKey}` },
          },
        );
        if (!pollResp.ok) {
          throw Error(`AgentAI 图像任务查询失败 HTTP ${pollResp.status}`);
        }
        const pollJson = (await pollResp.json()) as {
          is_final?: unknown;
          status?: unknown;
          output_url?: unknown;
        };
        if (pollJson.is_final === true) {
          if (
            pollJson.status !== "completed" ||
            typeof pollJson.output_url !== "string"
          ) {
            throw Error("AgentAI 图像生成失败，未返回有效图片");
          }
          const parsedOut = new URL(pollJson.output_url);
          if (parsedOut.protocol !== "https:") {
            throw Error("AgentAI 图像输出地址协议无效");
          }
          outputUrl = parsedOut.toString();
          break;
        }
        await progress(55, stageLabel);
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason || new Error("任务已取消"));
          };
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          }, 2000);
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
      if (!outputUrl) throw Error("AgentAI 图像生成超时");
      const imgResp = await fetch(outputUrl, {
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
      });
      if (!imgResp.ok || !imgResp.body) {
        throw Error(`下载 AgentAI 生成图片失败 HTTP ${imgResp.status}`);
      }
      const reader = imgResp.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const r = await reader.read();
        if (r.done) break;
        size += r.value.length;
        if (size > 40 * 1024 * 1024) {
          await reader.cancel();
          throw Error("图像返回文件过大");
        }
        chunks.push(r.value);
      }
      rawImageBuffer = Buffer.concat(chunks);
    }
  }

  if (!rawImageBuffer && tryRelayFallback && encryptionReady()) {
    const stations = await rows(
      db,
      "SELECT id::text AS id, base_url, api_key_encrypted, models_snapshot FROM public.ai_relay_stations WHERE enabled AND api_key_encrypted IS NOT NULL",
    ).catch(() => []);
    for (const st of stations) {
      const catalog = Array.isArray(st.models_snapshot)
        ? (st.models_snapshot as Row[])
        : [];
      const imgModel = catalog.find(
        (m) => m.category === "image" && m.available !== false,
      );
      if (!imgModel?.model) continue;
      try {
        const baseUrl = normalizeRelayBaseUrl(String(st.base_url));
        await assertPublicRelayHost(baseUrl);
        const relayResp = await aiFetch(
          "assistant_image",
          `${baseUrl}/images/generations`,
          {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]),
            headers: {
              Authorization:
                "Bearer " + decryptSecret(String(st.api_key_encrypted)),
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: String(imgModel.model),
              prompt: params.prompt,
              n: 1,
              response_format: "b64_json",
            }),
          },
        );
        if (!relayResp.ok) {
          await relayResp.body?.cancel();
          continue;
        }
        const relayJson = (await relayResp.json()) as Row;
        if (typeof relayJson?.data?.[0]?.b64_json === "string") {
          rawImageBuffer = Buffer.from(relayJson.data[0].b64_json, "base64");
          break;
        }
      } catch {
        continue;
      }
    }
  }

  if (!rawImageBuffer) {
    throw Error(
      agentaiFailedMsg ||
        (hasAgentai
          ? "图像服务没有返回图片，未采用结果"
          : "AgentAI 图像服务未启用或未验证，且暂无可用算力中转站图像模型"),
    );
  }
  return sharp(rawImageBuffer, {
    limitInputPixels: 40000000,
  })
    .png()
    .toBuffer();
}

export async function runAgentJob(
  c: Context,
  job: Row,
  progress: (n: number, stage: string) => Promise<void>,
  signal: AbortSignal,
) {
  requireAssistant(c);
  await progress(5, "准备素材");
  let content: Buffer, mime: string, name: string;
  if (job.kind === "document") {
    const input = parse(documentJobSchema, job.input);
    await progress(35, "整理文档内容");
    ({ content, mime } = await createAgentDocument(input));
    const extension = "." + input.format;
    name = input.title.toLowerCase().endsWith(extension)
      ? input.title
      : input.title + extension;
  } else if (job.kind === "audio") {
    const { model: _m, ...raw } = job.input;
    const input = parse(audioJobSchema, raw);
    const voiceConn =
      (await getBailianVoiceConnection("configured").catch(() => undefined)) ||
      (await getBailianVoiceConnection("saved").catch(() => undefined));
    if (!voiceConn) {
      throw Error("语音输出服务尚未配置，请先在百炼语音设置中完成配置");
    }
    const voice =
      input.voice &&
      (bailianSystemSpeechVoices as readonly string[]).includes(input.voice)
        ? input.voice
        : bailianSystemSpeechVoices[0];
    const chunks = splitSpeechText(input.text, 420);
    if (!chunks.length) throw Error("音频合成文本不能为空");
    const segments: Buffer[] = [];
    for (let i = 0; i < chunks.length; i++) {
      signal.throwIfAborted();
      const pct = Math.min(
        85,
        15 + Math.round(((i + 0.5) / chunks.length) * 70),
      );
      await progress(
        pct,
        chunks.length > 1
          ? `合成语音片段 ${i + 1}/${chunks.length}`
          : "语音音频合成中",
      );
      const res = await synthesizeBailianSystemSpeech(voiceConn, {
        voice,
        text: chunks[i],
        feature: "voice_audio",
      });
      segments.push(res.bytes);
    }
    await progress(90, "封装音频文件");
    content = await concatMp3Buffers(segments, signal);
    mime = "audio/mpeg";
    name = input.title.toLowerCase().endsWith(".mp3")
      ? input.title
      : input.title + ".mp3";
  } else if (job.kind === "video" && job.input.generation) {
    const extraReferenceBuffers: Buffer[] = [];
    const hasRemoteReceipt =
      typeof job.input.providerRequestId === "string" &&
      job.input.providerRequestId.length > 0;
    const rawRefIds: string[] = Array.isArray(job.input.referenceIds)
      ? (job.input.referenceIds as string[])
      : [];
    const videoReferenceId =
      typeof job.input.videoReferenceId === "string" &&
      job.input.videoReferenceId.trim()
        ? job.input.videoReferenceId.trim()
        : undefined;
    const audioFileId =
      typeof job.input.audioFileId === "string" && job.input.audioFileId.trim()
        ? job.input.audioFileId.trim()
        : undefined;
    const audioMixMode: "replace" | "mix" =
      job.input.audioMixMode === "mix" ? "mix" : "replace";
    const minNeeded = Number(job.input.minRequiredImages) || 0;

    const rawVideoRefFiles = rawRefIds.length
      ? await ownedAgentFiles(c, rawRefIds, true).catch(() => [])
      : [];
    const lockedVideoInputs = applyCharacterFaceLockToMediaInputs(
      rawVideoRefFiles,
      String(job.input.prompt || ""),
    );
    const effectiveJob: Row = lockedVideoInputs.locked
      ? {
          ...job,
          input: {
            ...job.input,
            referenceIds: lockedVideoInputs.files.map((f) => f.id),
            prompt: lockedVideoInputs.prompt,
          },
        }
      : job;

    if (
      !hasRemoteReceipt &&
      (videoReferenceId || (minNeeded > 0 && rawRefIds.length < minNeeded))
    ) {
      const {
        generation: _g,
        videoSelection: _vs,
        model: _m,
        providerRequestId: _pr,
        providerParameterMismatch: _pm,
        storyboardImageModel,
        minRequiredImages: _mri,
        ...rawVideoInput
      } = effectiveJob.input;
      const parsedVideoInput = parse(videoGenerationSchema, rawVideoInput);
      const effectiveMin = Math.max(1, minNeeded);
      if (parsedVideoInput.videoReferenceId) {
        await progress(8, "提取参考视频关键帧");
        const [videoRefFile] = await ownedAgentFiles(
          c,
          [parsedVideoInput.videoReferenceId],
          true,
        );
        if (videoRefFile?.mime.startsWith("video/")) {
          const desiredFrames = Math.max(
            1,
            Math.min(
              2,
              effectiveMin - parsedVideoInput.referenceIds.length || 2,
            ),
          );
          const frames = await extractVideoReferenceFrames(
            Buffer.from(videoRefFile.content),
            desiredFrames,
            signal,
          );
          extraReferenceBuffers.push(...frames);
        }
      }
      const existingCount =
        parsedVideoInput.referenceIds.length + extraReferenceBuffers.length;
      if (existingCount < effectiveMin) {
        const imageModel =
          typeof storyboardImageModel === "string" && storyboardImageModel
            ? storyboardImageModel
            : (await resolveImageModel()).actual;
        const seedBuffers: Buffer[] = [];
        if (parsedVideoInput.referenceIds.length) {
          const seedFiles = await ownedAgentFiles(
            c,
            parsedVideoInput.referenceIds,
            true,
          );
          for (const sf of seedFiles) {
            seedBuffers.push(Buffer.from(sf.content));
          }
        }
        seedBuffers.push(...extraReferenceBuffers);
        const missing = effectiveMin - existingCount;
        for (let i = 0; i < missing; i++) {
          signal.throwIfAborted();
          await progress(
            10 + i * 2,
            `绘制视频分镜参考图 ${i + 1}/${missing}`,
          );
          const refForBoard = seedBuffers.length ? [seedBuffers[0]] : [];
          const boardPrompt =
            refForBoard.length > 0
              ? lockedVideoInputs.locked
                ? `${buildCharacterFaceLockDirective({ name: lockedVideoInputs.characterName, faceRefLabel: "<IMAGE_1>" })}\n严格保持参考图主体人物面部五官与骨相、服装材质与环境光影一致，呈现以下视频分镜的连贯镜头视角：${parsedVideoInput.prompt}`
                : `严格保持参考图主体人物、服装材质与环境光影一致，呈现以下视频分镜的连贯镜头视角：${parsedVideoInput.prompt}`
              : `电影级高清实拍视频首帧分镜画面，构图完整、细节清晰、无文字水印：${parsedVideoInput.prompt}`;
          const boardBuf = await renderAgentImageBuffer(
            {
              model: imageModel,
              prompt: boardPrompt,
              aspectRatio: parsedVideoInput.aspectRatio,
              referenceBuffers: refForBoard,
            },
            async () => {},
            signal,
            "绘制视频分镜参考图",
          );
          seedBuffers.push(boardBuf);
          extraReferenceBuffers.push(boardBuf);
        }
      }
    }

    content = extraReferenceBuffers.length
      ? await teamVideo.generateTeamVideo(
          c,
          effectiveJob,
          progress,
          signal,
          extraReferenceBuffers,
        )
      : await teamVideo.generateTeamVideo(c, effectiveJob, progress, signal);
    if (audioFileId) {
      await progress(92, "合成视频配音音轨");
      const [audioFile] = await ownedAgentFiles(c, [audioFileId], true);
      if (!audioFile?.mime.startsWith("audio/")) {
        throw Error("视频配音文件不存在或不是音频格式");
      }
      content = await muxVideoWithAudio(
        content,
        Buffer.from(audioFile.content),
        resolveAudioExt(audioFile.name, audioFile.mime),
        audioMixMode,
        signal,
      );
    }
    mime = "video/mp4";
    const videoTitle = String(job.input.title || "生成视频");
    name = videoTitle.toLowerCase().endsWith(".mp4")
      ? videoTitle
      : videoTitle + ".mp4";
  } else if (job.kind === "video") {
    const input = parse(videoJobSchema, job.input);
    const clipIds = [...new Set(input.clips.map((v) => v.fileId))];
    const files = await ownedAgentFiles(c, clipIds, true);
    content = await editVideo(
      input,
      new Map(
        files.map((f) => [
          f.id,
          {
            content: Buffer.from(f.content),
            duration: f.metadata.duration,
            audio: !!f.metadata.audio,
          },
        ]),
      ),
      progress,
      signal,
    );
    if (input.audioFileId) {
      await progress(92, "合成视频配音音轨");
      const [audioFile] = await ownedAgentFiles(c, [input.audioFileId], true);
      if (!audioFile?.mime.startsWith("audio/")) {
        throw Error("视频配音文件不存在或不是音频格式");
      }
      content = await muxVideoWithAudio(
        content,
        Buffer.from(audioFile.content),
        resolveAudioExt(audioFile.name, audioFile.mime),
        input.audioMixMode,
        signal,
      );
    }
    mime = "video/mp4";
    name = input.title.toLowerCase().endsWith(".mp4")
      ? input.title
      : input.title + ".mp4";
  } else if (job.kind === "image") {
    const { model, ...raw } = job.input,
      input = parse(imageJobSchema, raw);
    const rawFiles = input.referenceIds.length
      ? await ownedAgentFiles(c, input.referenceIds, true)
      : [];
    const locked = applyCharacterFaceLockToMediaInputs(rawFiles, input.prompt);
    await progress(20, "图像创作中");
    content = await renderAgentImageBuffer(
      {
        model: String(model || ""),
        prompt: locked.prompt,
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        referenceBuffers: locked.files.map((f) => Buffer.from(f.content)),
      },
      progress,
      signal,
    );
    mime = "image/png";
    name = input.title.toLowerCase().endsWith(".png")
      ? input.title
      : input.title + ".png";
  } else throw Error("任务类型不受支持");
  signal.throwIfAborted();
  await progress(95, "保存处理结果");
  const inspection = await inspectAgentUpload(name, content, true);
  signal.throwIfAborted();
  await progress(98, "核验任务并归档文件");
  const file = await saveAgentFile(
    c,
    name,
    mime,
    content,
    "generated",
    inspection.text,
    { ...inspection.metadata, jobId: job.id },
    undefined,
    { id: job.id, leaseId: job.lease_id },
  );
  return [file.id];
}
