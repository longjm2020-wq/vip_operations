/**
 * AI 员工创作资产库检索与参考图桥接模块：
 * 将已授权给指定 AI 员工的「数字人角色库（多角度视图 + 克隆音色）」与「服饰库 / 道具库 / 场景库」
 * 自动按相关性检索，并将其参考图幂等桥接为 personal_assistant_files 标准 fileId，
 * 供 generate_image / generate_video 等工具直接通过 referenceIds 引用。
 */

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { db, one, rows, type Row } from "../../../../../packages/database/src/index.js";
import type { Context } from "../../core.js";
import { objectStorageReady } from "../aigc/persistence.js";
import { saveAgentFile } from "./agent-files.js";
import { teamKnowledgeTerms } from "./team-knowledge.js";

export type GrantedCharacterRef = {
  id: string;
  name: string;
  persona: string;
  voiceName: string;
  views: {
    face?: string;
    front?: string;
    back?: string;
    side?: string;
  };
};

export type GrantedCreativeAssetRef = {
  id: string;
  kind: "garment" | "prop" | "scene";
  kindLabel: string;
  name: string;
  description: string;
  tags: string[];
  fileId?: string;
};

export type GrantedVoiceRef = {
  id: string;
  name: string;
  model: string;
  status: string;
};

export type EmployeeCreativeAssetsBundle = {
  characters: GrantedCharacterRef[];
  voices: GrantedVoiceRef[];
  assets: GrantedCreativeAssetRef[];
  referenceFileIds: string[];
};

const kindLabels: Record<"garment" | "prop" | "scene", string> = {
  garment: "服饰库",
  prop: "道具库",
  scene: "场景库",
};

let sharedS3: S3Client | undefined;
function getS3Client(): S3Client | undefined {
  if (!objectStorageReady()) return undefined;
  if (!sharedS3) {
    sharedS3 = new S3Client({
      endpoint: process.env.AWS_ENDPOINT_URL,
      region: process.env.AWS_DEFAULT_REGION || "auto",
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
      },
      maxAttempts: 2,
    });
  }
  return sharedS3;
}

function isMissingTableError(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | undefined;
  return (
    err?.code === "42P01" ||
    /does not exist/i.test(String(err?.message || ""))
  );
}

/** 按关键词相关性对授权资产进行轻量排序（始终保留已授权资产供兜底引用）。 */
function scoreTextMatch(terms: readonly string[], haystack: string): number {
  if (!terms.length) return 0;
  const lower = haystack.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (lower.includes(term)) score += Math.min(term.length, 4);
  }
  return score;
}

/** 从 aigc_blobs（兼容 PostgreSQL 二进制与 S3/R2 对象存储）读取参考图字节。 */
async function readAigcBlobBuffer(assetId: string): Promise<Buffer | null> {
  const blob = await one(
    db,
    "SELECT object_key, content FROM public.aigc_blobs WHERE id=$1",
    assetId,
  );
  if (!blob) return null;
  if (blob.content) {
    return Buffer.isBuffer(blob.content)
      ? blob.content
      : Buffer.from(blob.content as Uint8Array);
  }
  if (typeof blob.object_key === "string" && blob.object_key) {
    const s3 = getS3Client();
    if (!s3) return null;
    const response = await s3.send(
      new GetObjectCommand({
        Bucket: process.env.AWS_S3_BUCKET_NAME!,
        Key: blob.object_key,
      }),
      { abortSignal: AbortSignal.timeout(30_000) },
    );
    if (!response.Body) return null;
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }
  return null;
}

/**
 * 将 AIGC 参考图（角色视图 / 服饰 / 道具 / 场景）幂等桥接为 personal_assistant_files 标准文件，
 * 返回可供 generate_image / generate_video 直接使用的 fileId。
 */
export async function bridgeAigcAssetToAgentFile(
  c: Context,
  aigcAssetId: string,
  displayName: string,
  meta: {
    kind: string;
    label: string;
    characterId?: string;
    characterName?: string;
    characterViewSlot?: "face" | "front" | "back" | "side";
  },
): Promise<string | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(aigcAssetId)) return undefined;
  const existing = await one(
    db,
    `SELECT id, metadata FROM public.personal_assistant_files
     WHERE user_id=$1::bigint AND metadata->>'aigcAssetId'=$2
     ORDER BY created_at DESC LIMIT 1`,
    c.actor.id,
    aigcAssetId,
  );
  if (existing?.id) {
    // 兼容历史桥接记录：若缺少角色锁脸槽位元数据则原地补齐
    const existingMeta = (existing.metadata || {}) as Record<string, unknown>;
    if (meta.characterViewSlot && !existingMeta.characterViewSlot) {
      await db
        .$executeRawUnsafe(
          `UPDATE public.personal_assistant_files
           SET metadata = COALESCE(metadata, '{}'::jsonb) || $3::jsonb
           WHERE id=$1::uuid AND user_id=$2::bigint`,
          String(existing.id),
          c.actor.id,
          JSON.stringify({
            ...(meta.characterId ? { characterId: meta.characterId } : {}),
            ...(meta.characterName ? { characterName: meta.characterName } : {}),
            characterViewSlot: meta.characterViewSlot,
          }),
        )
        .catch(() => {});
    }
    return String(existing.id);
  }

  const buffer = await readAigcBlobBuffer(aigcAssetId);
  if (!buffer || !buffer.length) return undefined;

  const saved = await saveAgentFile(
    c,
    `${displayName}.png`,
    "image/png",
    buffer,
    "upload",
    "",
    {
      creativeAssetBridge: true,
      aigcAssetId,
      kind: meta.kind,
      label: meta.label,
      ...(meta.characterId ? { characterId: meta.characterId } : {}),
      ...(meta.characterName ? { characterName: meta.characterName } : {}),
      ...(meta.characterViewSlot ? { characterViewSlot: meta.characterViewSlot } : {}),
    },
  );
  return saved.id;
}

/** 检索明确授权给指定 AI 员工的数字人角色与服饰/道具/场景素材，并按需桥接参考图 fileId。 */
export async function resolveEmployeeCreativeAssets(
  c: Context,
  employeeId: string,
  query: string,
  options?: {
    limitCharacters?: number;
    limitAssets?: number;
    bridgeFiles?: boolean;
  },
): Promise<EmployeeCreativeAssetsBundle> {
  const limitCharacters = Math.max(1, Math.min(6, options?.limitCharacters ?? 4));
  const limitAssets = Math.max(1, Math.min(12, options?.limitAssets ?? 8));
  const bridgeFiles = options?.bridgeFiles !== false;
  const terms = teamKnowledgeTerms(query);

  let charRows: Row[] = [];
  let voiceRows: Row[] = [];
  let assetRows: Row[] = [];
  try {
    charRows = await rows(
      db,
      `SELECT ch.id, ch.name, ch.persona, ch.voice_name,
              ch.face_asset_id, ch.front_asset_id, ch.back_asset_id, ch.side_asset_id,
              ch.updated_at
       FROM public.digital_human_character_grants g
       JOIN public.personal_assistant_employees e
         ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
       JOIN public.digital_human_characters ch
         ON ch.id = g.character_id AND ch.user_id = g.user_id
       WHERE g.user_id=$1::bigint AND g.employee_id=$2::uuid
       ORDER BY ch.updated_at DESC
       LIMIT 20`,
      c.actor.id,
      employeeId,
    );
    assetRows = await rows(
      db,
      `SELECT a.id, a.kind, a.name, a.description, a.tags, a.image_asset_id, a.updated_at
       FROM public.aigc_creative_asset_grants g
       JOIN public.personal_assistant_employees e
         ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
       JOIN public.aigc_creative_assets a
         ON a.id = g.asset_id AND a.user_id = g.user_id
       WHERE g.user_id=$1::bigint AND g.employee_id=$2::uuid
       ORDER BY a.updated_at DESC
       LIMIT 40`,
      c.actor.id,
      employeeId,
    );
  } catch (error) {
    if (isMissingTableError(error)) {
      return { characters: [], voices: [], assets: [], referenceFileIds: [] };
    }
    throw error;
  }

  try {
    voiceRows = await rows(
      db,
      `SELECT v.id, v.name, v.model, v.status, v.created_at
       FROM public.commerce_bailian_voice_grants g
       JOIN public.personal_assistant_employees e
         ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
       JOIN public.commerce_bailian_voices v
         ON v.id = g.voice_id AND v.user_id = g.user_id
            AND v.deleted_at IS NULL AND v.deleting_at IS NULL
       WHERE g.user_id=$1::bigint AND g.employee_id=$2::uuid
       ORDER BY v.created_at DESC
       LIMIT 20`,
      c.actor.id,
      employeeId,
    );
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }

  const rankedChars = [...charRows]
    .map((row) => ({
      row,
      score: scoreTextMatch(
        terms,
        `${row.name || ""} ${row.persona || ""} ${row.voice_name || ""} 角色 模特 数字人`,
      ),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limitCharacters)
    .map((item) => item.row);

  const rankedAssets = [...assetRows]
    .map((row) => ({
      row,
      score: scoreTextMatch(
        terms,
        `${row.name || ""} ${row.description || ""} ${Array.isArray(row.tags) ? row.tags.join(" ") : ""} ${kindLabels[row.kind as "garment" | "prop" | "scene"] || ""}`,
      ),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limitAssets)
    .map((item) => item.row);

  const referenceFileIds: string[] = [];
  const characters: GrantedCharacterRef[] = [];

  for (const ch of rankedChars) {
    const views: GrantedCharacterRef["views"] = {};
    if (bridgeFiles) {
      const slots: Array<{ key: keyof GrantedCharacterRef["views"]; col: string; label: string }> = [
        { key: "face", col: "face_asset_id", label: "面部特写" },
        { key: "front", col: "front_asset_id", label: "正面视图" },
        { key: "back", col: "back_asset_id", label: "背面视图" },
        { key: "side", col: "side_asset_id", label: "侧面视图" },
      ];
      for (const slot of slots) {
        const assetId = ch[slot.col] as string | null;
        if (!assetId) continue;
        try {
          const fid = await bridgeAigcAssetToAgentFile(
            c,
            assetId,
            `${String(ch.name)}-${slot.label}`,
            {
              kind: "character",
              label: `${String(ch.name)}·${slot.label}`,
              characterId: String(ch.id),
              characterName: String(ch.name),
              characterViewSlot: slot.key,
            },
          );
          if (fid) {
            views[slot.key] = fid;
            referenceFileIds.push(fid);
          }
        } catch {
          // 单张视图暂不可用时不阻断其余视图与任务执行
        }
      }
    }
    characters.push({
      id: String(ch.id),
      name: String(ch.name),
      persona: String(ch.persona || ""),
      voiceName: String(ch.voice_name || ""),
      views,
    });
  }

  const assets: GrantedCreativeAssetRef[] = [];
  for (const row of rankedAssets) {
    const kind = row.kind as "garment" | "prop" | "scene";
    let fileId: string | undefined;
    if (bridgeFiles && typeof row.image_asset_id === "string" && row.image_asset_id) {
      try {
        fileId = await bridgeAigcAssetToAgentFile(
          c,
          row.image_asset_id,
          `${kindLabels[kind]}-${String(row.name)}`,
          { kind, label: String(row.name) },
        );
        if (fileId) referenceFileIds.push(fileId);
      } catch {
        // 单张素材参考图暂不可用时不阻断文本描述注入
      }
    }
    assets.push({
      id: String(row.id),
      kind,
      kindLabel: kindLabels[kind],
      name: String(row.name),
      description: String(row.description || ""),
      tags: Array.isArray(row.tags) ? row.tags : [],
      ...(fileId ? { fileId } : {}),
    });
  }

  const voices: GrantedVoiceRef[] = [...voiceRows]
    .map((row) => ({
      row,
      score: scoreTextMatch(
        terms,
        `${row.name || ""} ${row.model || ""} 音色 音频 配音 口播 声音`,
      ),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ row }) => ({
      id: String(row.id),
      name: String(row.name),
      model: String(row.model || ""),
      status: String(row.status || "ready"),
    }));

  return {
    characters,
    voices,
    assets,
    referenceFileIds: [...new Set(referenceFileIds)],
  };
}

/**
 * 解析用户在任务发送前于输入框主动从「创作资产库」点选的形象、音色、服饰、道具与场景，
 * 严格按当前账号隔离校验，并按需将参考图幂等桥接为 personal_assistant_files 标准 fileId。
 */
export async function resolveExplicitCreativeAssets(
  c: Context,
  selection: {
    characterIds?: readonly string[];
    voiceIds?: readonly string[];
    assetIds?: readonly string[];
  },
  options?: { bridgeFiles?: boolean },
): Promise<EmployeeCreativeAssetsBundle> {
  const bridgeFiles = options?.bridgeFiles !== false;
  const charIds = [
    ...new Set(
      (selection.characterIds || []).filter((id) => /^[0-9a-f-]{36}$/i.test(id)),
    ),
  ].slice(0, 6);
  const voiceIds = [
    ...new Set(
      (selection.voiceIds || []).filter((id) => /^[0-9a-f-]{36}$/i.test(id)),
    ),
  ].slice(0, 4);
  const assetIds = [
    ...new Set(
      (selection.assetIds || []).filter((id) => /^[0-9a-f-]{36}$/i.test(id)),
    ),
  ].slice(0, 12);

  if (!charIds.length && !voiceIds.length && !assetIds.length) {
    return { characters: [], voices: [], assets: [], referenceFileIds: [] };
  }

  let charRows: Row[] = [];
  let voiceRows: Row[] = [];
  let assetRows: Row[] = [];

  if (charIds.length) {
    try {
      charRows = await rows(
        db,
        `SELECT id, name, persona, voice_name,
                face_asset_id, front_asset_id, back_asset_id, side_asset_id
         FROM public.digital_human_characters
         WHERE user_id=$1::bigint AND id=ANY($2::uuid[])`,
        c.actor.id,
        charIds,
      );
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
    }
  }

  if (voiceIds.length) {
    try {
      voiceRows = await rows(
        db,
        `SELECT id, name, model, status
         FROM public.commerce_bailian_voices
         WHERE user_id=$1::bigint AND id=ANY($2::uuid[])
           AND deleted_at IS NULL AND deleting_at IS NULL`,
        c.actor.id,
        voiceIds,
      );
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
    }
  }

  if (assetIds.length) {
    try {
      assetRows = await rows(
        db,
        `SELECT id, kind, name, description, tags, image_asset_id
         FROM public.aigc_creative_assets
         WHERE user_id=$1::bigint AND id=ANY($2::uuid[])`,
        c.actor.id,
        assetIds,
      );
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
    }
  }

  const referenceFileIds: string[] = [];
  const characters: GrantedCharacterRef[] = [];
  for (const ch of charRows) {
    const views: GrantedCharacterRef["views"] = {};
    if (bridgeFiles) {
      const slots: Array<{
        key: keyof GrantedCharacterRef["views"];
        col: string;
        label: string;
      }> = [
        { key: "face", col: "face_asset_id", label: "面部特写" },
        { key: "front", col: "front_asset_id", label: "正面视图" },
        { key: "back", col: "back_asset_id", label: "背面视图" },
        { key: "side", col: "side_asset_id", label: "侧面视图" },
      ];
      for (const slot of slots) {
        const assetId = ch[slot.col] as string | null;
        if (!assetId) continue;
        try {
          const fid = await bridgeAigcAssetToAgentFile(
            c,
            assetId,
            `${String(ch.name)}-${slot.label}`,
            {
              kind: "character",
              label: `${String(ch.name)}·${slot.label}`,
              characterId: String(ch.id),
              characterName: String(ch.name),
              characterViewSlot: slot.key,
            },
          );
          if (fid) {
            views[slot.key] = fid;
            referenceFileIds.push(fid);
          }
        } catch {
          // 单张视图暂不可用时不阻断其余视图
        }
      }
    }
    characters.push({
      id: String(ch.id),
      name: String(ch.name),
      persona: String(ch.persona || ""),
      voiceName: String(ch.voice_name || ""),
      views,
    });
  }

  const voices: GrantedVoiceRef[] = voiceRows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    model: String(row.model || ""),
    status: String(row.status || "ready"),
  }));

  const assets: GrantedCreativeAssetRef[] = [];
  for (const row of assetRows) {
    const kind = row.kind as "garment" | "prop" | "scene";
    let fileId: string | undefined;
    if (
      bridgeFiles &&
      typeof row.image_asset_id === "string" &&
      row.image_asset_id
    ) {
      try {
        fileId = await bridgeAigcAssetToAgentFile(
          c,
          row.image_asset_id,
          `${kindLabels[kind]}-${String(row.name)}`,
          { kind, label: String(row.name) },
        );
        if (fileId) referenceFileIds.push(fileId);
      } catch {
        // 单张素材参考图暂不可用时不阻断文本描述注入
      }
    }
    assets.push({
      id: String(row.id),
      kind,
      kindLabel: kindLabels[kind],
      name: String(row.name),
      description: String(row.description || ""),
      tags: Array.isArray(row.tags) ? row.tags : [],
      ...(fileId ? { fileId } : {}),
    });
  }

  return {
    characters,
    voices,
    assets,
    referenceFileIds: [...new Set(referenceFileIds)],
  };
}

/** 合并用户显式点选资产（置顶优先）与员工默认授权资产，自动按 id 去重。 */
export function mergeCreativeAssetBundles(
  primary: EmployeeCreativeAssetsBundle,
  secondary: EmployeeCreativeAssetsBundle,
): EmployeeCreativeAssetsBundle {
  const dedupeById = <T extends { id: string }>(a: T[], b: T[]): T[] => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const item of [...a, ...b]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
    return out;
  };
  return {
    characters: dedupeById(primary.characters, secondary.characters),
    voices: dedupeById(primary.voices, secondary.voices),
    assets: dedupeById(primary.assets, secondary.assets),
    referenceFileIds: [
      ...new Set([...primary.referenceFileIds, ...secondary.referenceFileIds]),
    ],
  };
}

/** 规划阶段摘要：汇总参与任务的 AI 员工已获授权的形象/音频/服饰/道具/场景清单，避免规划师误判缺少参考图。 */
export async function listTeamGrantedCreativeOverview(
  userId: string,
  employeeIds: readonly string[],
): Promise<{
  characters: Array<{ name: string; persona: string; voiceName: string; viewCount: number }>;
  voices: Array<{ name: string; model: string; status: string }>;
  assets: Array<{ kindLabel: string; name: string; description: string; hasImage: boolean }>;
}> {
  const unique = [...new Set(employeeIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  if (!unique.length) return { characters: [], voices: [], assets: [] };
  try {
    const charRows = await rows(
      db,
      `SELECT DISTINCT ch.id, ch.name, ch.persona, ch.voice_name,
              ch.face_asset_id, ch.front_asset_id, ch.back_asset_id, ch.side_asset_id
       FROM public.digital_human_character_grants g
       JOIN public.personal_assistant_employees e
         ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
       JOIN public.digital_human_characters ch
         ON ch.id = g.character_id AND ch.user_id = g.user_id
       WHERE g.user_id=$1::bigint AND g.employee_id=ANY($2::uuid[])
       LIMIT 16`,
      userId,
      unique,
    );
    const assetRows = await rows(
      db,
      `SELECT DISTINCT a.id, a.kind, a.name, a.description, a.image_asset_id
       FROM public.aigc_creative_asset_grants g
       JOIN public.personal_assistant_employees e
         ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
       JOIN public.aigc_creative_assets a
         ON a.id = g.asset_id AND a.user_id = g.user_id
       WHERE g.user_id=$1::bigint AND g.employee_id=ANY($2::uuid[])
       LIMIT 24`,
      userId,
      unique,
    );
    let voiceRows: Row[] = [];
    try {
      voiceRows = await rows(
        db,
        `SELECT DISTINCT v.id, v.name, v.model, v.status
         FROM public.commerce_bailian_voice_grants g
         JOIN public.personal_assistant_employees e
           ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
         JOIN public.commerce_bailian_voices v
           ON v.id = g.voice_id AND v.user_id = g.user_id
              AND v.deleted_at IS NULL AND v.deleting_at IS NULL
         WHERE g.user_id=$1::bigint AND g.employee_id=ANY($2::uuid[])
         LIMIT 16`,
        userId,
        unique,
      );
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
    }
    return {
      characters: charRows.map((ch) => ({
        name: String(ch.name),
        persona: String(ch.persona || ""),
        voiceName: String(ch.voice_name || ""),
        viewCount: [
          ch.face_asset_id,
          ch.front_asset_id,
          ch.back_asset_id,
          ch.side_asset_id,
        ].filter(Boolean).length,
      })),
      voices: voiceRows.map((v) => ({
        name: String(v.name),
        model: String(v.model || ""),
        status: String(v.status || "ready"),
      })),
      assets: assetRows.map((a) => ({
        kindLabel: kindLabels[a.kind as "garment" | "prop" | "scene"] || "素材",
        name: String(a.name),
        description: String(a.description || ""),
        hasImage: Boolean(a.image_asset_id),
      })),
    };
  } catch (error) {
    if (isMissingTableError(error)) return { characters: [], voices: [], assets: [] };
    throw error;
  }
}
