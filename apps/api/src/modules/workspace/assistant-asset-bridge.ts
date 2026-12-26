/**
 * 工作台跨库流转桥接服务：
 * 1. 从创作资产库（服饰/道具/场景/数字人角色）引入参考图为标准 AgentFile；
 * 2. 将文本/文档/HTML 交付物一键沉淀为公司知识库笔记；
 * 3. 将 JPG/PNG/WebP 图片交付物一键存入创作资产库（复用 AIGC Studio 存储与对象存储）。
 */

import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { z } from "zod";
import { db, one, rows } from "../../../../../packages/database/src/index.js";
import type { AgentFile } from "../../../../../packages/contracts/src/assistant-agent.js";
import {
  knowledgeContentLimit,
  knowledgeTitleLimit,
  knowledgeCategoryLimit,
  knowledgeMaxTags,
  knowledgeTagLimit,
} from "../../../../../packages/contracts/src/assistant-knowledge.js";
import { creativeAssetKinds } from "../../../../../packages/contracts/src/commerce-talk-workflow.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";
import { agentFileView, ownedAgentFiles } from "./agent-files.js";
import { saveKnowledge } from "./assistant-knowledge.js";
import { bridgeAigcAssetToAgentFile } from "./assistant-creative-assets.js";
import { getActiveAigcStudio } from "../aigc/service.js";
import { createCreativeAssetFromBuffer } from "../aigc/creative-assets.js";

const importCreativeAssetSchema = z
  .object({
    sourceType: z.enum(["creative_asset", "character"]),
    sourceId: z.string().uuid(),
    slot: z.enum(["face", "front", "back", "side"]).optional(),
  })
  .strict();

const saveToKnowledgeSchema = z
  .object({
    title: z.string().trim().min(1).max(knowledgeTitleLimit).optional(),
    category: z.string().trim().max(knowledgeCategoryLimit).optional(),
    tags: z
      .array(z.string().trim().min(1).max(knowledgeTagLimit))
      .max(knowledgeMaxTags)
      .optional(),
    employeeIds: z.array(z.string().uuid()).max(100).optional(),
  })
  .strict();

const saveToCreativeAssetSchema = z
  .object({
    kind: z.enum(creativeAssetKinds),
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(600).optional(),
    tags: z.array(z.string().trim().min(1).max(24)).max(8).optional(),
    employeeIds: z.array(z.string().uuid()).max(100).optional(),
  })
  .strict();

const kindLabels: Record<string, string> = {
  garment: "服饰库",
  prop: "道具库",
  scene: "场景库",
};

const plainTextExtensions = new Set([
  ".md",
  ".txt",
  ".csv",
  ".json",
  ".srt",
  ".tsv",
  ".xml",
  ".yaml",
  ".yml",
]);

const htmlExtensions = new Set([".html", ".htm"]);

const binaryRejectExtensions = new Set([
  ".zip",
  ".rar",
  ".7z",
  ".tar",
  ".gz",
  ".exe",
  ".msi",
  ".dmg",
  ".bin",
]);

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x110000
        ? String.fromCodePoint(n)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const n = Number.parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n < 0x110000
        ? String.fromCodePoint(n)
        : "";
    });
}

function htmlToReadableText(rawHtml: string): string {
  const withoutBlocks = rawHtml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "");

  const withBreaks = withoutBlocks
    .replace(/<\s*(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/header|\/footer)\b[^>]*>/gi, "\n")
    .replace(/<\s*h([1-6])\b[^>]*>/gi, (_m, lvl) => `\n${"#".repeat(Number(lvl))} `)
    .replace(/<\s*li\b[^>]*>/gi, "\n- ")
    .replace(/<\s*(td|th)\b[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, "");

  return decodeHtmlEntities(withBreaks)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 从工作台文件记录中提取可沉淀进知识库的纯净正文。
 * 纯函数，便于单元测试覆盖 HTML/Markdown/提取文本/媒体拦截等场景。
 */
export function extractKnowledgeTextFromAgentFile(file: {
  name: string;
  mime: string;
  content?: Buffer | Uint8Array | null;
  extracted_text?: string | null;
}): string {
  const ext = extname(file.name || "").toLowerCase();
  const mime = String(file.mime || "").toLowerCase();
  const extracted = String(file.extracted_text || "").trim();

  const isMedia =
    mime.startsWith("image/") ||
    mime.startsWith("video/") ||
    mime.startsWith("audio/");
  const isBinaryArchive = binaryRejectExtensions.has(ext);

  if ((isMedia || isBinaryArchive) && !extracted) {
    fail(
      "UNSUPPORTED_KNOWLEDGE_FILE",
      "当前文件为非文本媒体或二进制文件，请改用「存入创作资产库」",
      400,
    );
  }

  let body = "";
  if (extracted) {
    body = extracted;
  } else if (htmlExtensions.has(ext) || mime.startsWith("text/html")) {
    const raw = file.content
      ? Buffer.from(file.content).toString("utf8")
      : "";
    const readable = htmlToReadableText(raw);
    body = readable ? `> 来源文件：${file.name}\n\n${readable}` : "";
  } else if (plainTextExtensions.has(ext) || mime.startsWith("text/")) {
    body = file.content
      ? Buffer.from(file.content).toString("utf8").replace(/\0/g, "").trim()
      : "";
  } else {
    fail(
      "UNSUPPORTED_KNOWLEDGE_FILE",
      "当前文件为非文本媒体或二进制文件，请改用「存入创作资产库」",
      400,
    );
  }

  const normalized = body.replace(/\0/g, "").trim();
  if (!normalized) {
    fail("EMPTY_KNOWLEDGE_TEXT", "未能从该文件中提取出有效文本正文", 400);
  }

  return normalized.length > knowledgeContentLimit
    ? `${normalized.slice(0, knowledgeContentLimit - 32)}\n\n（正文过长，已自动截断）`
    : normalized;
}

/**
 * 将创作资产库中的服饰/道具/场景素材或数字人角色视图幂等引入为 personal_assistant_files。
 */
export async function importCreativeAssetAsAgentFile(
  c: Context,
  rawInput: unknown,
): Promise<AgentFile> {
  requireAssistant(c);
  const input = parse(importCreativeAssetSchema, rawInput);

  let aigcAssetId: string | undefined;
  let displayName = "creative-asset";
  let meta: {
    kind: string;
    label: string;
    characterId?: string;
    characterName?: string;
    characterViewSlot?: "face" | "front" | "back" | "side";
  };

  if (input.sourceType === "creative_asset") {
    const row = await one(
      db,
      `SELECT id, kind, name, image_asset_id
       FROM public.aigc_creative_assets
       WHERE id=$1::uuid AND user_id=$2::bigint`,
      input.sourceId,
      c.actor.id,
    );
    if (!row) fail("CREATIVE_ASSET_NOT_FOUND", "找不到该创作素材", 404);
    if (!row.image_asset_id) {
      fail("ASSET_NO_IMAGE", "该创作素材尚未上传参考图", 400);
    }
    const kind = String(row.kind || "prop");
    aigcAssetId = String(row.image_asset_id);
    displayName = String(row.name || "创作素材").replace(/[\\/:*?"<>|]+/g, "_");
    meta = {
      kind,
      label: kindLabels[kind] || "创作资产库",
    };
  } else {
    const row = await one(
      db,
      `SELECT id, name, face_asset_id, front_asset_id, side_asset_id, back_asset_id
       FROM public.digital_human_characters
       WHERE id=$1::uuid AND user_id=$2::bigint`,
      input.sourceId,
      c.actor.id,
    );
    if (!row) fail("CHARACTER_NOT_FOUND", "找不到该数字人角色", 404);
    const slotOrder: Array<"face" | "front" | "side" | "back"> = input.slot
      ? [input.slot, "face", "front", "side", "back"]
      : ["face", "front", "side", "back"];
    const slotMap: Record<"face" | "front" | "side" | "back", unknown> = {
      face: row.face_asset_id,
      front: row.front_asset_id,
      side: row.side_asset_id,
      back: row.back_asset_id,
    };
    const chosenSlot = slotOrder.find(
      (s) => typeof slotMap[s] === "string" && String(slotMap[s]).length > 0,
    );
    if (!chosenSlot) {
      fail("ASSET_NO_IMAGE", "该数字人角色尚未上传可用视图", 400);
    }
    aigcAssetId = String(slotMap[chosenSlot]);
    const charName = String(row.name || "数字人角色").replace(/[\\/:*?"<>|]+/g, "_");
    displayName = `${charName}-${chosenSlot}`;
    meta = {
      kind: "character",
      label: "形象库",
      characterId: String(row.id),
      characterName: String(row.name || ""),
      characterViewSlot: chosenSlot,
    };
  }

  const fileId = await bridgeAigcAssetToAgentFile(
    c,
    aigcAssetId,
    displayName,
    meta,
  );
  if (!fileId) {
    fail("ASSET_BRIDGE_FAILED", "无法读取该创作素材的图像内容，请稍后重试", 502);
  }
  const [fileRow] = await ownedAgentFiles(c, [fileId], false);
  return agentFileView(fileRow);
}

/**
 * 将工作台中的文本/文档/HTML 文件一键沉淀为公司知识库笔记，并默认授权给当前用户在职 AI 员工。
 */
export async function saveAgentFileToKnowledge(
  c: Context,
  fileId: string,
  rawInput: unknown,
) {
  requireAssistant(c);
  const input = parse(saveToKnowledgeSchema, rawInput ?? {});
  const [fileRow] = await ownedAgentFiles(c, [fileId], true);
  const content = extractKnowledgeTextFromAgentFile({
    name: String(fileRow.name || ""),
    mime: String(fileRow.mime || ""),
    content: fileRow.content ? Buffer.from(fileRow.content) : null,
    extracted_text: fileRow.extracted_text
      ? String(fileRow.extracted_text)
      : null,
  });

  const baseName = String(fileRow.name || "交付成果")
    .replace(/\.[^.]+$/, "")
    .trim();
  const title = (input.title || baseName || "交付成果")
    .slice(0, knowledgeTitleLimit)
    .trim();

  let employeeIds = input.employeeIds;
  if (!employeeIds) {
    const activeEmployees = await rows(
      db,
      `SELECT id FROM public.personal_assistant_employees
       WHERE user_id=$1::bigint AND NOT archived
       ORDER BY created_at, id`,
      c.actor.id,
    );
    employeeIds = activeEmployees.map((r) => String(r.id));
  }

  const note = await saveKnowledge(c, {
    id: randomUUID(),
    version: 0,
    title,
    content,
    employeeIds,
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
  });

  return { note };
}

/**
 * 将工作台中的 JPG/PNG/WebP 图片文件一键存入创作资产库（复用 AIGC Studio 持久化存储）。
 */
export async function saveAgentFileToCreativeAsset(
  c: Context,
  fileId: string,
  rawInput: unknown,
) {
  requireAssistant(c);
  const input = parse(saveToCreativeAssetSchema, rawInput ?? {});
  const [fileRow] = await ownedAgentFiles(c, [fileId], true);

  const studio = getActiveAigcStudio();
  if (!studio) {
    fail("AIGC_STUDIO_UNAVAILABLE", "创作资产库存储服务暂未就绪，请稍后重试", 503);
  }

  const baseName = String(fileRow.name || "工作台素材")
    .replace(/\.[^.]+$/, "")
    .trim();
  const name = (input.name || baseName || "工作台素材").slice(0, 80).trim();
  const buffer = Buffer.from(fileRow.content);

  const { asset } = await createCreativeAssetFromBuffer(studio, c.actor, {
    kind: input.kind,
    name,
    description: input.description,
    tags: input.tags,
    employeeIds: input.employeeIds,
    buffer,
  });

  return { asset };
}
