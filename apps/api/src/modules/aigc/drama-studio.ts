/**
 * 短剧工业化生产中台后端服务（Phase 3-B）：
 * - 剧集圣经（跨集共享锁定角色、音色、场景、道具与视觉守则）
 * - 分集管理（自动顺延集号 + 跨集衔接备忘继承）
 * - 剧本一键拆镜 + 审片看板批量锁定 + 成本估算
 * - 镜头间高清尾帧提取与接力（FFmpeg -sseof 精准抽尾帧 PNG 写入下镜首帧）
 * - 一键导出剪映专业版草稿 ZIP 或桥接送入 AI 智能成片工作流渲染
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request, Response } from "express";
import JSZip from "jszip";
import type { Studio } from "../../../../../packages/aigc-engine/index.mjs";
import {
  batchApproveShotsSchema,
  carryTailFrameSchema,
  chatAigcHandoffSchema,
  createDramaEpisodeSchema,
  createDramaProjectToolSchema,
  createDramaSeriesSchema,
  dramaBibleSchema,
  dramaShotSchema,
  estimateDramaEpisodeMetrics,
  parseDramaScriptToShots,
  splitDramaShotsSchema,
  updateDramaEpisodeSchema,
  updateDramaSeriesSchema,
  type DramaAspectRatio,
  type DramaBible,
  type DramaEpisodeStatus,
  type DramaEpisodeView,
  type DramaSeriesStatus,
  type DramaSeriesView,
  type DramaShot,
} from "../../../../../packages/contracts/src/drama-studio.js";
import type { WorkflowShot } from "../../../../../packages/contracts/src/commerce-talk-workflow.js";
import {
  db,
  one,
  rows,
  type Row,
} from "../../../../../packages/database/src/index.js";
import { fail, parse, requirePermission, type Actor } from "../../core.js";
import { runMedia } from "../workspace/agent-media.js";
import { buildJianyingDraftFiles } from "../workspace/workflow-post-edit.js";
import {
  dramaKnowledgeAssistSchema,
} from "../../../../../packages/contracts/src/aigc-knowledge.js";
import {
  callAigcKnowledgeLlm,
  parseLooseJsonObject,
  resolveAigcKnowledgeContext,
} from "./aigc-knowledge.js";
import { listCreativeAssets } from "./creative-assets.js";
import { listDigitalHumanCharacters } from "./digital-human-characters.js";

/** 从真实 MP4 视频中精准抽取尾帧 PNG，用于短剧跨镜头无缝尾帧接力 */
export async function extractVideoTailFrame(videoBuffer: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "xuti-drama-tail-"));
  try {
    const inPath = join(dir, "clip.mp4");
    const outPath = join(dir, "tail.png");
    await writeFile(inPath, videoBuffer);
    await runMedia(
      [
        "-y",
        "-sseof",
        "-0.15",
        "-i",
        inPath,
        "-frames:v",
        "1",
        "-update",
        "1",
        outPath,
      ],
      undefined,
      45_000,
    );
    return await readFile(outPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function normalizeBible(raw: unknown): DramaBible {
  const parsed = dramaBibleSchema.safeParse(raw || {});
  return parsed.success
    ? parsed.data
    : {
        characters: [],
        scenes: [],
        props: [],
        styleRules: "",
        knowledgeEnabled: true,
        knowledgeNoteIds: [],
      };
}

function normalizeShots(raw: unknown): DramaShot[] {
  if (!Array.isArray(raw)) return [];
  const out: DramaShot[] = [];
  for (const item of raw) {
    const parsed = dramaShotSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function episodeView(row: Row): DramaEpisodeView {
  const shots = normalizeShots(row.shots);
  const metrics = estimateDramaEpisodeMetrics(shots);
  return {
    id: String(row.id),
    seriesId: String(row.series_id),
    episodeNo: Number(row.episode_no),
    title: String(row.title),
    synopsis: String(row.synopsis || ""),
    scriptText: String(row.script_text || ""),
    continuityNotes: String(row.continuity_notes || ""),
    ...(row.workflow_id ? { workflowId: String(row.workflow_id) } : {}),
    shots,
    status: (row.status as DramaEpisodeStatus) || "draft",
    ...(row.output_asset_id ? { outputAssetId: String(row.output_asset_id) } : {}),
    estimatedCostCny: metrics.estimatedCostCny,
    metrics,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function seriesView(
  row: Row,
  episodes?: DramaEpisodeView[],
  counts?: { episodeCount: number; totalShotCount: number },
): DramaSeriesView {
  return {
    id: String(row.id),
    title: String(row.title),
    genre: String(row.genre || "都市情感"),
    aspectRatio: (row.aspect_ratio as DramaAspectRatio) || "9:16",
    visualStyle: String(row.visual_style || "电影写实"),
    logline: String(row.logline || ""),
    bible: normalizeBible(row.bible),
    status: (row.status as DramaSeriesStatus) || "draft",
    episodeCount: counts?.episodeCount ?? episodes?.length ?? 0,
    totalShotCount:
      counts?.totalShotCount ??
      (episodes || []).reduce((sum, ep) => sum + ep.shots.length, 0),
    ...(episodes ? { episodes } : {}),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function ownedSeries(actor: Actor, seriesId: string): Promise<Row> {
  const row = await one(
    db,
    "SELECT * FROM public.drama_series WHERE id=$1::uuid AND user_id=$2::bigint",
    seriesId,
    actor.id,
  );
  if (!row) fail("NOT_FOUND", "找不到该短剧剧集", 404);
  return row;
}

async function ownedEpisode(
  actor: Actor,
  seriesId: string,
  episodeId: string,
): Promise<Row> {
  const row = await one(
    db,
    "SELECT * FROM public.drama_episodes WHERE id=$1::uuid AND series_id=$2::uuid AND user_id=$3::bigint",
    episodeId,
    seriesId,
    actor.id,
  );
  if (!row) fail("NOT_FOUND", "找不到该短剧分集", 404);
  return row;
}

function toWorkflowShots(
  shots: readonly DramaShot[],
  bible?: DramaBible,
): WorkflowShot[] {
  const bibleCharMap = new Map<string, string>();
  for (const ch of bible?.characters || []) {
    if (ch.name?.trim() && ch.characterId) {
      bibleCharMap.set(ch.name.trim(), ch.characterId);
    }
  }
  return shots.slice(0, 24).map((shot, idx) => {
    const resolvedCharId =
      shot.characterId ||
      (shot.speaker?.trim() ? bibleCharMap.get(shot.speaker.trim()) : undefined);
    return {
      id: shot.id,
      order: idx + 1,
      title: shot.title || `第 ${idx + 1} 镜`,
      type: resolvedCharId ? "talking_head" : "broll_video",
      caption: (shot.dialogue || shot.action || "").slice(0, 180),
      camera: shot.camera || "",
      action: shot.action || "",
      props: "",
      scene: shot.scene || "",
      characterNames: shot.speaker ? [shot.speaker] : [],
      ...(resolvedCharId ? { characterId: resolvedCharId } : {}),
      durationSec: Math.max(2, Math.min(30, Math.round(shot.durationSec || 4))),
      storyboardPrompt: [shot.scene, shot.camera, shot.action].filter(Boolean).join("，"),
      ...(shot.firstFrameAssetId ? { firstFrameAssetId: shot.firstFrameAssetId } : {}),
      ...(shot.lastFrameAssetId ? { lastFrameAssetId: shot.lastFrameAssetId } : {}),
      ...(shot.clipAssetId ? { clipAssetId: shot.clipAssetId } : {}),
      status: "pending",
    };
  });
}

/**
 * 供小序主对话直连调用的短剧工坊批量建剧服务：
 * 创建剧集圣经、逐集按目标时长（如 60~90 秒）拆出多镜头分镜表，
 * 并默认自动为第 1 集建立智能成片工作流以便锁角逐镜渲染与整集拼接。
 */
export async function createDramaProjectWithEpisodes(
  actor: Actor,
  rawInput: unknown,
): Promise<{
  seriesId: string;
  title: string;
  dramaHref: string;
  firstWorkflowId?: string;
  firstWorkflowHref?: string;
  episodes: Array<{
    id: string;
    episodeNo: number;
    title: string;
    shotCount: number;
    totalDurationSec: number;
    estimatedCostCny: number;
    workflowHref?: string;
  }>;
  totalShotCount: number;
  totalDurationSec: number;
  totalEstimatedCostCny: number;
}> {
  const input = parse(createDramaProjectToolSchema, rawInput);
  const seriesId = randomUUID();
    const bible: DramaBible = {
      characters: input.characters.map((ch, idx) => ({
        id: `char-${idx + 1}`,
        name: ch.name,
        role: ch.role || "主演",
        costumeState: ch.costumeState || "",
        voiceName: ch.voiceName || "",
      })),
      scenes: input.scenes.map((sc, idx) => ({
        id: `scene-${idx + 1}`,
        name: sc.name,
        lighting: sc.lighting || "",
      })),
      props: [],
      styleRules: input.styleRules || "",
      knowledgeEnabled: true,
      knowledgeNoteIds: [],
    };

  await db.$executeRawUnsafe(
    `INSERT INTO public.drama_series (id,user_id,title,genre,aspect_ratio,visual_style,logline,bible,status)
     VALUES ($1::uuid,$2::bigint,$3,$4,$5,$6,$7,$8::jsonb,'in_production')`,
    seriesId,
    actor.id,
    input.title,
    input.genre,
    input.aspectRatio,
    input.visualStyle,
    input.logline,
    JSON.stringify(bible),
  );

  const createdEpisodes: Array<{
    id: string;
    episodeNo: number;
    title: string;
    shotCount: number;
    totalDurationSec: number;
    estimatedCostCny: number;
    workflowHref?: string;
  }> = [];
  let firstWorkflowId: string | undefined;
  let firstWorkflowHref: string | undefined;
  let totalShotCount = 0;
  let totalDurationSec = 0;
  let totalEstimatedCostCny = 0;

  for (let i = 0; i < input.episodes.length; i++) {
    const ep = input.episodes[i];
    const episodeNo = i + 1;
    const episodeId = randomUUID();
    const targetShotCount = Math.max(
      6,
      Math.min(18, Math.round(ep.targetDurationSec / 7)),
    );
    const shots = parseDramaScriptToShots(
      ep.scriptText,
      bible,
      targetShotCount,
      ep.targetDurationSec,
    );
    const metrics = estimateDramaEpisodeMetrics(shots);

    let wfId: string | undefined;
    let wfHref: string | undefined;
    if (i === 0 && input.autoCreateWorkflow && shots.length > 0) {
      wfId = randomUUID();
      const wfShots = toWorkflowShots(shots, bible);
      const characterLibraryIds = bible.characters
        .map((c) => c.characterId)
        .filter((cid): cid is string => Boolean(cid))
        .slice(0, 6);
      const faceLockNote = characterLibraryIds.length
        ? "全剧严格锁定角色库引用人物面部五官与骨相，跨镜严禁换脸。"
        : "";
      const assetsConfig = {
        aspectRatio: input.aspectRatio,
        renderQuality: "1080p",
        targetDurationSec: Math.max(
          5,
          Math.min(
            300,
            Math.round(
              shots.reduce((sum, sh) => sum + (sh.durationSec || 4), 0),
            ),
          ),
        ),
        creativeBrief: `${input.genre}短剧《${input.title}》第${episodeNo}集：${input.visualStyle}。${bible.styleRules || ""}${faceLockNote}`
          .trim()
          .slice(0, 1800),
        characterLibraryIds,
      };
      await db.$executeRawUnsafe(
        `INSERT INTO public.commerce_talk_workflows
           (id, user_id, title, run_mode, stage, source_platform, assets_config, shots)
         VALUES ($1::uuid, $2::bigint, $3, 'assisted', 'review_script', 'manual', $4::jsonb, $5::jsonb)`,
        wfId,
        actor.id,
        `${input.title} · 第${episodeNo}集`.slice(0, 80),
        JSON.stringify(assetsConfig),
        JSON.stringify(wfShots),
      );
      wfHref = `/aigc?view=talk-video&mode=workflow&workflow=${encodeURIComponent(wfId)}`;
      firstWorkflowId = wfId;
      firstWorkflowHref = wfHref;
    }

    await db.$executeRawUnsafe(
      `INSERT INTO public.drama_episodes
         (id,series_id,user_id,episode_no,title,synopsis,script_text,continuity_notes,shots,status,estimated_cost_cny,workflow_id)
       VALUES ($1::uuid,$2::uuid,$3::bigint,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::uuid)`,
      episodeId,
      seriesId,
      actor.id,
      episodeNo,
      ep.title,
      ep.synopsis || "",
      ep.scriptText,
      "",
      JSON.stringify(shots),
      wfId ? "producing" : "reviewing",
      metrics.estimatedCostCny,
      wfId ?? null,
    );

    totalShotCount += metrics.shotCount;
    totalDurationSec += metrics.totalDurationSec;
    totalEstimatedCostCny += metrics.estimatedCostCny;
    createdEpisodes.push({
      id: episodeId,
      episodeNo,
      title: ep.title,
      shotCount: metrics.shotCount,
      totalDurationSec: metrics.totalDurationSec,
      estimatedCostCny: metrics.estimatedCostCny,
      ...(wfHref ? { workflowHref: wfHref } : {}),
    });
  }

  return {
    seriesId,
    title: input.title,
    dramaHref: `/aigc?view=drama&series=${encodeURIComponent(seriesId)}&tab=board`,
    ...(firstWorkflowId ? { firstWorkflowId } : {}),
    ...(firstWorkflowHref ? { firstWorkflowHref } : {}),
    episodes: createdEpisodes,
    totalShotCount,
    totalDurationSec: Number(totalDurationSec.toFixed(1)),
    totalEstimatedCostCny: Number(totalEstimatedCostCny.toFixed(2)),
  };
}

/** 拦截处理 `/api/v1/aigc/drama/*` 全部短剧工坊接口 */
export async function handleDramaStudio(
  studio: Studio,
  actor: Actor,
  suffix: string,
  req: Request,
  res: Response,
  readJson: () => Promise<unknown>,
): Promise<boolean> {
  if (!suffix.startsWith("/drama/")) return false;

  if (suffix === "/drama/assets-catalog" && req.method === "GET") {
    const [characters, assets] = await Promise.all([
      listDigitalHumanCharacters(actor).catch(() => []),
      listCreativeAssets(actor).catch(() => []),
    ]);
    res.json({
      characters,
      scenes: assets.filter((a) => a.kind === "scene"),
      props: assets.filter((a) => a.kind === "prop"),
    });
    return true;
  }

  /** 主对话结构化分镜脚本一键落库至 AI 智能成片工作流或短剧工坊 */
  if (suffix === "/drama/handoff" && req.method === "POST") {
    const input = parse(chatAigcHandoffSchema, await readJson());

    if (input.target === "workflow") {
      requirePermission(actor, "product.read");
      const targetShotCount = input.targetDurationSec
        ? Math.max(4, Math.min(18, Math.round(input.targetDurationSec / 7)))
        : 10;
      const shots = parseDramaScriptToShots(
        input.scriptText,
        { styleRules: input.creativeBrief },
        targetShotCount,
        input.targetDurationSec,
      );
      if (!shots.length) {
        fail(
          "SCRIPT_EMPTY",
          "未能从该内容中提取出有效分镜，请补充画面或台词描述",
          400,
        );
      }
      const wfId = randomUUID();
      const wfShots = toWorkflowShots(shots);
      const totalDurationSec = Math.max(
        5,
        Math.min(
          300,
          Math.round(shots.reduce((sum, sh) => sum + (sh.durationSec || 4), 0)),
        ),
      );
      const assetsConfig = {
        aspectRatio: input.aspectRatio,
        renderQuality: "1080p",
        targetDurationSec: totalDurationSec,
        creativeBrief: (
          input.creativeBrief ||
          `${input.genre}《${input.title}》：${input.visualStyle}`
        ).slice(0, 1800),
      };
      await db.$executeRawUnsafe(
        `INSERT INTO public.commerce_talk_workflows
           (id, user_id, title, run_mode, stage, source_platform, source_meta, assets_config, shots)
         VALUES ($1::uuid, $2::bigint, $3, 'assisted', 'review_script', 'manual', $4::jsonb, $5::jsonb, $6::jsonb)`,
        wfId,
        actor.id,
        input.title.slice(0, 80),
        JSON.stringify({
          intentType: "script",
          intentSummary: "由小序主对话分镜脚本一键同步导入",
        }),
        JSON.stringify(assetsConfig),
        JSON.stringify(wfShots),
      );
      res.status(201).json({
        target: "workflow",
        workflowId: wfId,
        title: input.title,
        shotCount: wfShots.length,
        totalDurationSec,
        href: `/aigc?view=talk-video&mode=workflow&workflow=${encodeURIComponent(wfId)}&tab=shots`,
      });
      return true;
    }

    const episodeList = input.episodes?.length
      ? input.episodes.map((ep) => ({
          title: ep.title,
          synopsis: input.creativeBrief.slice(0, 200),
          scriptText: ep.scriptText,
          targetDurationSec: ep.targetDurationSec ?? 60,
        }))
      : [
          {
            title: "第 1 集",
            synopsis: input.creativeBrief.slice(0, 200),
            scriptText: input.scriptText,
            targetDurationSec: input.targetDurationSec ?? 60,
          },
        ];

    const ignoredSpeakers = new Set([
      "",
      "旁白",
      "配音",
      "口播",
      "画外音",
      "画面",
      "字幕",
      "VO",
    ]);
    const characterNames = new Set<string>();
    const sceneNames = new Set<string>();
    for (const ep of episodeList) {
      const previewShots = parseDramaScriptToShots(
        ep.scriptText,
        {},
        12,
        ep.targetDurationSec,
      );
      for (const sh of previewShots) {
        const sp = sh.speaker.trim();
        if (sp && !ignoredSpeakers.has(sp) && characterNames.size < 8) {
          characterNames.add(sp.slice(0, 40));
        }
        const sc = sh.scene.trim();
        if (sc && sc !== "室内主景" && sceneNames.size < 8) {
          sceneNames.add(sc.slice(0, 60));
        }
      }
    }

    const created = await createDramaProjectWithEpisodes(actor, {
      title: input.title,
      genre: input.genre,
      aspectRatio: input.aspectRatio,
      visualStyle: input.visualStyle,
      logline: input.creativeBrief.slice(0, 480),
      styleRules: input.creativeBrief.slice(0, 780),
      characters: [...characterNames].map((name) => ({
        name,
        role: "主演",
        costumeState: "",
        voiceName: "",
      })),
      scenes: [...sceneNames].map((name) => ({
        name,
        lighting: "",
      })),
      episodes: episodeList,
      autoCreateWorkflow: false,
    });

    res.status(201).json({
      target: "drama",
      seriesId: created.seriesId,
      title: created.title,
      episodeCount: created.episodes.length,
      shotCount: created.totalShotCount,
      totalDurationSec: created.totalDurationSec,
      href: created.dramaHref,
    });
    return true;
  }

  if (suffix === "/drama/series" && req.method === "GET") {
    const seriesRows = await rows(
      db,
      "SELECT * FROM public.drama_series WHERE user_id=$1::bigint ORDER BY updated_at DESC LIMIT 50",
      actor.id,
    );
    const epRows = seriesRows.length
      ? await rows(
          db,
          "SELECT series_id, jsonb_array_length(COALESCE(shots, '[]'::jsonb))::int AS shot_count FROM public.drama_episodes WHERE user_id=$1::bigint AND series_id=ANY($2::uuid[])",
          actor.id,
          seriesRows.map((s) => String(s.id)),
        )
      : [];
    const statMap = new Map<string, { episodeCount: number; totalShotCount: number }>();
    for (const ep of epRows) {
      const sid = String(ep.series_id);
      const cur = statMap.get(sid) || { episodeCount: 0, totalShotCount: 0 };
      cur.episodeCount++;
      cur.totalShotCount += Number(ep.shot_count || 0);
      statMap.set(sid, cur);
    }
    res.json(seriesRows.map((s) => seriesView(s, undefined, statMap.get(String(s.id)))));
    return true;
  }

  if (suffix === "/drama/series" && req.method === "POST") {
    const input = parse(createDramaSeriesSchema, await readJson());
    const seriesId = randomUUID();
    const epId = randomUUID();
    const bible = input.bible || { characters: [], scenes: [], props: [], styleRules: "" };
    const created = await one(
      db,
      `INSERT INTO public.drama_series (id,user_id,title,genre,aspect_ratio,visual_style,logline,bible)
       VALUES ($1::uuid,$2::bigint,$3,$4,$5,$6,$7,$8::jsonb) RETURNING *`,
      seriesId,
      actor.id,
      input.title,
      input.genre,
      input.aspectRatio,
      input.visualStyle,
      input.logline,
      JSON.stringify(bible),
    );
    const firstEp = await one(
      db,
      `INSERT INTO public.drama_episodes (id,series_id,user_id,episode_no,title,synopsis,script_text,continuity_notes)
       VALUES ($1::uuid,$2::uuid,$3::bigint,1,'第 1 集','','','') RETURNING *`,
      epId,
      seriesId,
      actor.id,
    );
    res.status(201).json(seriesView(created!, [episodeView(firstEp!)]));
    return true;
  }

  const seriesMatch = /^\/drama\/series\/([0-9a-f-]{36})$/i.exec(suffix);
  if (seriesMatch) {
    const seriesId = seriesMatch[1];
    if (req.method === "GET") {
      const sRow = await ownedSeries(actor, seriesId);
      const epRows = await rows(
        db,
        "SELECT * FROM public.drama_episodes WHERE series_id=$1::uuid AND user_id=$2::bigint ORDER BY episode_no ASC",
        seriesId,
        actor.id,
      );
      res.json(seriesView(sRow, epRows.map(episodeView)));
      return true;
    }
    if (req.method === "PATCH") {
      const cur = await ownedSeries(actor, seriesId);
      const input = parse(updateDramaSeriesSchema, await readJson());
      const updated = await one(
        db,
        `UPDATE public.drama_series
         SET title=$3, genre=$4, aspect_ratio=$5, visual_style=$6, logline=$7, bible=$8::jsonb, status=$9, updated_at=now()
         WHERE id=$1::uuid AND user_id=$2::bigint RETURNING *`,
        seriesId,
        actor.id,
        input.title ?? cur.title,
        input.genre ?? cur.genre,
        input.aspectRatio ?? cur.aspect_ratio,
        input.visualStyle ?? cur.visual_style,
        input.logline ?? cur.logline,
        JSON.stringify(input.bible ?? normalizeBible(cur.bible)),
        input.status ?? cur.status,
      );
      const epRows = await rows(
        db,
        "SELECT * FROM public.drama_episodes WHERE series_id=$1::uuid AND user_id=$2::bigint ORDER BY episode_no ASC",
        seriesId,
        actor.id,
      );
      res.json(seriesView(updated!, epRows.map(episodeView)));
      return true;
    }
    if (req.method === "DELETE") {
      await ownedSeries(actor, seriesId);
      await db.$executeRawUnsafe(
        "DELETE FROM public.drama_series WHERE id=$1::uuid AND user_id=$2::bigint",
        seriesId,
        actor.id,
      );
      res.json({ ok: true });
      return true;
    }
  }

  const createEpMatch = /^\/drama\/series\/([0-9a-f-]{36})\/episodes$/i.exec(suffix);
  if (createEpMatch && req.method === "POST") {
    const seriesId = createEpMatch[1];
    await ownedSeries(actor, seriesId);
    const input = parse(createDramaEpisodeSchema, await readJson());
    const lastEp = await one(
      db,
      "SELECT episode_no, continuity_notes FROM public.drama_episodes WHERE series_id=$1::uuid AND user_id=$2::bigint ORDER BY episode_no DESC LIMIT 1",
      seriesId,
      actor.id,
    );
    const nextNo = Number(lastEp?.episode_no || 0) + 1;
    const inheritedNotes =
      input.continuityNotes !== undefined
        ? input.continuityNotes
        : String(lastEp?.continuity_notes || "");
    const created = await one(
      db,
      `INSERT INTO public.drama_episodes (id,series_id,user_id,episode_no,title,synopsis,script_text,continuity_notes)
       VALUES ($1::uuid,$2::uuid,$3::bigint,$4,$5,$6,$7,$8) RETURNING *`,
      randomUUID(),
      seriesId,
      actor.id,
      nextNo,
      input.title || `第 ${nextNo} 集`,
      input.synopsis,
      input.scriptText,
      inheritedNotes,
    );
    res.status(201).json(episodeView(created!));
    return true;
  }

  const epMatch =
    /^\/drama\/series\/([0-9a-f-]{36})\/episodes\/([0-9a-f-]{36})(?:\/(split-shots|batch-approve|carry-tail|jianying-draft|to-workflow|knowledge-assist))?$/i.exec(
      suffix,
    );
  if (!epMatch) return false;

  const [, seriesId, episodeId, action] = epMatch;
  const sRow = await ownedSeries(actor, seriesId);
  const epRow = await ownedEpisode(actor, seriesId, episodeId);

  if (!action && req.method === "PATCH") {
    const input = parse(updateDramaEpisodeSchema, await readJson());
    const nextShots = input.shots ?? normalizeShots(epRow.shots);
    const metrics = estimateDramaEpisodeMetrics(nextShots);
    const updated = await one(
      db,
      `UPDATE public.drama_episodes
       SET title=$4, synopsis=$5, script_text=$6, continuity_notes=$7, shots=$8::jsonb,
           status=$9, estimated_cost_cny=$10, updated_at=now()
       WHERE id=$1::uuid AND series_id=$2::uuid AND user_id=$3::bigint RETURNING *`,
      episodeId,
      seriesId,
      actor.id,
      input.title ?? epRow.title,
      input.synopsis ?? epRow.synopsis,
      input.scriptText ?? epRow.script_text,
      input.continuityNotes ?? epRow.continuity_notes,
      JSON.stringify(nextShots),
      input.status ?? epRow.status,
      metrics.estimatedCostCny,
    );
    res.json(episodeView(updated!));
    return true;
  }

  if (action === "split-shots" && req.method === "POST") {
    const input = parse(splitDramaShotsSchema, await readJson());
    const scriptText = input.scriptText ?? String(epRow.script_text || "");
    if (!scriptText.trim()) {
      fail("SCRIPT_REQUIRED", "请先填写本集剧本内容", 400);
    }
    const bible = normalizeBible(sRow.bible);
    const shots = parseDramaScriptToShots(scriptText, bible, input.targetShotCount);
    if (!shots.length) {
      fail("SCRIPT_EMPTY", "未能从剧本识别出有效镜头，请按「角色：台词」分行填写", 400);
    }
    const metrics = estimateDramaEpisodeMetrics(shots);
    const updated = await one(
      db,
      `UPDATE public.drama_episodes
       SET script_text=$4, shots=$5::jsonb, status='reviewing', estimated_cost_cny=$6, updated_at=now()
       WHERE id=$1::uuid AND series_id=$2::uuid AND user_id=$3::bigint RETURNING *`,
      episodeId,
      seriesId,
      actor.id,
      scriptText,
      JSON.stringify(shots),
      metrics.estimatedCostCny,
    );
    res.json(episodeView(updated!));
    return true;
  }

  if (action === "batch-approve" && req.method === "POST") {
    const input = parse(batchApproveShotsSchema, await readJson());
    const shots = normalizeShots(epRow.shots);
    const idSet = input.shotIds?.length ? new Set(input.shotIds) : null;
    const nextShots = shots.map((shot) =>
      !idSet || idSet.has(shot.id) ? { ...shot, approved: input.approved } : shot,
    );
    const metrics = estimateDramaEpisodeMetrics(nextShots);
    const allLocked = nextShots.length > 0 && metrics.approvedCount === nextShots.length;
    const nextStatus: DramaEpisodeStatus = allLocked ? "producing" : "reviewing";
    const updated = await one(
      db,
      `UPDATE public.drama_episodes
       SET shots=$4::jsonb, status=$5, estimated_cost_cny=$6, updated_at=now()
       WHERE id=$1::uuid AND series_id=$2::uuid AND user_id=$3::bigint RETURNING *`,
      episodeId,
      seriesId,
      actor.id,
      JSON.stringify(nextShots),
      nextStatus,
      metrics.estimatedCostCny,
    );
    res.json(episodeView(updated!));
    return true;
  }

  if (action === "carry-tail" && req.method === "POST") {
    const input = parse(carryTailFrameSchema, await readJson());
    const shots = normalizeShots(epRow.shots);
    const fromIdx = shots.findIndex((s) => s.id === input.fromShotId);
    const toIdx = shots.findIndex((s) => s.id === input.toShotId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
      fail("SHOT_INVALID", "请选择两个不同的有效分镜建立尾帧接力", 400);
    }
    const fromShot = shots[fromIdx];
    const toShot = shots[toIdx];
    let frameAssetId: string | undefined;
    let mode: "extracted_video_tail" | "reused_frame" | "linked_pending" = "linked_pending";

    if (
      fromShot.clipAssetId &&
      studio.store.data.assets[fromShot.clipAssetId]?.ownerId === actor.id
    ) {
      const read = await studio.store.readAsset(fromShot.clipAssetId);
      const tailPng = await extractVideoTailFrame(read.buffer);
      const saved = await studio.store.putAsset({
        buffer: tailPng,
        name: `${fromShot.id}-tail.png`,
        kind: "output",
        mime: "image/png",
        ownerId: actor.id,
        source: "drama-tail-frame",
      });
      frameAssetId = saved.path;
      mode = "extracted_video_tail";
    } else if (
      fromShot.lastFrameAssetId &&
      studio.store.data.assets[fromShot.lastFrameAssetId]?.ownerId === actor.id
    ) {
      frameAssetId = fromShot.lastFrameAssetId;
      mode = "reused_frame";
    } else if (
      fromShot.firstFrameAssetId &&
      studio.store.data.assets[fromShot.firstFrameAssetId]?.ownerId === actor.id
    ) {
      frameAssetId = fromShot.firstFrameAssetId;
      mode = "reused_frame";
    }

    const nextShots = shots.map((s) => {
      if (s.id === fromShot.id && frameAssetId) {
        return { ...s, lastFrameAssetId: frameAssetId };
      }
      if (s.id === toShot.id) {
        return {
          ...s,
          tailCarryFromShotId: fromShot.id,
          ...(frameAssetId ? { firstFrameAssetId: frameAssetId } : {}),
        };
      }
      return s;
    });
    const updated = await one(
      db,
      `UPDATE public.drama_episodes
       SET shots=$4::jsonb, updated_at=now()
       WHERE id=$1::uuid AND series_id=$2::uuid AND user_id=$3::bigint RETURNING *`,
      episodeId,
      seriesId,
      actor.id,
      JSON.stringify(nextShots),
    );
    res.json({
      episode: episodeView(updated!),
      mode,
      message:
        mode === "extracted_video_tail"
          ? "已从前镜视频精准抽取高清尾帧并绑定至下镜首帧"
          : mode === "reused_frame"
            ? "已将前镜参考帧接力至下镜首帧"
            : "已建立接力标记，生成前镜视频后自动提取尾帧",
    });
    return true;
  }

  if (action === "jianying-draft" && req.method === "GET") {
    const shots = normalizeShots(epRow.shots);
    const wfShots = toWorkflowShots(shots);
    const draft = buildJianyingDraftFiles({
      id: String(epRow.id),
      title: `${sRow.title}_第${epRow.episode_no}集`,
      aspectRatio: String(sRow.aspect_ratio || "9:16"),
      shots: wfShots,
    });
    const zip = new JSZip();
    zip.file("draft_content.json", draft.draftContentJson);
    zip.file("draft_meta_info.json", draft.draftMetaInfoJson);
    zip.file("导入剪映说明.txt", draft.readmeText);
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    res.setHeader("Content-Type", "application/zip");
    if (req.query.download === "1") {
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="xuti-drama-ep${epRow.episode_no}-${String(epRow.id).slice(0, 8)}.zip"`,
      );
    }
    res.setHeader("Content-Length", String(buffer.byteLength));
    res.end(buffer);
    return true;
  }

  if (action === "knowledge-assist" && req.method === "POST") {
    const input = parse(dramaKnowledgeAssistSchema, await readJson());
    const bible = normalizeBible(sRow.bible);
    const knowledgeEnabled = input.knowledgeEnabled ?? bible.knowledgeEnabled ?? true;
    const knowledgeNoteIds = input.knowledgeNoteIds?.length
      ? input.knowledgeNoteIds
      : bible.knowledgeNoteIds || [];
    const kbQuery = [
      String(sRow.title || ""),
      String(sRow.genre || ""),
      String(sRow.visual_style || ""),
      String(sRow.logline || ""),
      bible.styleRules || "",
      String(epRow.title || ""),
      String(epRow.synopsis || ""),
      String(epRow.continuity_notes || ""),
      input.prompt,
      String(epRow.script_text || "").slice(0, 600),
    ]
      .filter(Boolean)
      .join(" ");
    const kb = await resolveAigcKnowledgeContext(actor, {
      domain: "drama",
      query: kbQuery,
      enabled: knowledgeEnabled,
      pinnedNoteIds: knowledgeNoteIds,
      limit: 6,
    });

    const contextHeader = JSON.stringify({
      剧名: sRow.title,
      题材: sRow.genre,
      画幅比例: sRow.aspect_ratio,
      视觉风格: sRow.visual_style,
      全剧梗概: sRow.logline || "",
      视觉守则: bible.styleRules || "",
      锁定角色: bible.characters.map((c) => ({
        name: c.name,
        role: c.role,
        costumeState: c.costumeState,
      })),
      固定场景: bible.scenes.map((sc) => ({
        name: sc.name,
        lighting: sc.lighting,
      })),
      固定道具: bible.props,
      当前集号: epRow.episode_no,
      当前集标题: epRow.title,
      本集梗概: epRow.synopsis || "",
      跨集衔接备忘: epRow.continuity_notes || "",
    });

    if (input.action === "write_script" || input.action === "polish_script") {
      const isWrite = input.action === "write_script";
      if (!isWrite && !String(epRow.script_text || "").trim()) {
        fail("SCRIPT_REQUIRED", "请先填写本集剧本内容，再使用剧本医生精修", 400);
      }
      const systemPrompt = [
        isWrite
          ? "你是金牌微短剧总编剧，擅长黄金 3 秒开场强钩子、密集爽点反转与结尾悬念卡点。"
          : "你是资深微短剧剧本医生，擅长砍水词、强化冲突节奏、消除人设 OOC 与防吃书矛盾，并遵守过审安全底线。",
        `请严格输出合法 JSON：{"scriptText":"完整分场剧本（严格按【场景名 · 日/夜】\\n角色名：（简短动作）台词 换行输出）","synopsis":"一句话本集梗概(<=160字)","continuityNotes":"留给下一集的衔接备忘(<=300字)","doctorNotes":["精修/创作亮点1","亮点2"],"summary":"一句话总结"}。`,
        `目标时长约 ${input.targetDurationSec} 秒，对白短促利落适合竖屏短视频演绎。`,
        kb.promptBlock ? `\n${kb.promptBlock}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const userContent = isWrite
        ? `剧集设定：${contextHeader}\n\n用户创作指令：${input.prompt || "按剧集设定与跨集备忘续写紧凑抓人的本集完整剧本，开场即冲突，结尾留强悬念"}`
        : `剧集设定：${contextHeader}\n\n原剧本：\n${String(epRow.script_text || "").slice(0, 12000)}\n\n精修要求：${input.prompt || "砍掉拖沓寒暄，强化开场钩子、人物张力与末尾反转卡点，修复前后逻辑与吃书隐患"}`;

      const llm = await callAigcKnowledgeLlm(actor, {
        systemPrompt,
        userContent,
        jsonMode: true,
        complexityText: input.prompt || String(epRow.script_text || "").slice(0, 800),
      });
      const raw = parseLooseJsonObject(llm.content);
      const nextScript = String(raw.scriptText || "").trim().slice(0, 15000);
      if (!nextScript) {
        fail("AI_RESPONSE_INVALID", "模型未返回有效剧本正文，请重试", 502);
      }
      const nextSynopsis = String(raw.synopsis || epRow.synopsis || "").trim().slice(0, 500);
      const nextContinuity = String(
        raw.continuityNotes || epRow.continuity_notes || "",
      )
        .trim()
        .slice(0, 600);
      const doctorNotes = Array.isArray(raw.doctorNotes)
        ? raw.doctorNotes.map((x) => String(x).trim().slice(0, 160)).filter(Boolean).slice(0, 6)
        : [];
      const updated = await one(
        db,
        `UPDATE public.drama_episodes
         SET script_text=$4, synopsis=$5, continuity_notes=$6, updated_at=now()
         WHERE id=$1::uuid AND series_id=$2::uuid AND user_id=$3::bigint RETURNING *`,
        episodeId,
        seriesId,
        actor.id,
        nextScript,
        nextSynopsis,
        nextContinuity,
      );
      res.json({
        episode: episodeView(updated!),
        knowledgeHits: kb.hits,
        confidentialHitCount: kb.confidentialHitCount,
        modelUsed: llm.modelUsed,
        doctorNotes,
        summary: String(
          raw.summary || (isWrite ? "已结合知识库生成本集完整剧本" : "已完成剧本医生精修"),
        ).slice(0, 200),
      });
      return true;
    }

    if (input.action === "smart_split") {
      const scriptText = String(epRow.script_text || "").trim();
      if (!scriptText) {
        fail("SCRIPT_REQUIRED", "请先填写本集剧本内容，再执行 AI 知识库拆镜", 400);
      }
      const systemPrompt = [
        "你是电影级短剧分镜导演。请结合剧集圣经、本集剧本与知识库拆镜规范，拆分出跨镜头一致、景别富于变化的专业分镜表。",
        `目标拆分镜数：${input.targetShotCount} 镜（严格控制在 3~24 镜）。`,
        '严格输出合法 JSON：{"summary":"一句话拆镜思路","shots":[{"title":"镜号小标题","speaker":"发言角色名(无则留空)","dialogue":"口播/台词(<=200字)","camera":"景别与运镜描述","action":"人物动作与情绪表演","scene":"所属场景名","durationSec":4,"note":"导演/衔接提示"}]}。',
        "第 1 镜须突出黄金 3 秒钩子，最后 1 镜须强化悬念卡点。",
        kb.promptBlock ? `\n${kb.promptBlock}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const userContent = `剧集设定：${contextHeader}\n\n本集剧本：\n${scriptText.slice(0, 12000)}\n\n额外导演指令：${input.prompt || "注重正反打节奏、景别递进与跨镜头服装光影一致性"}`;
      const llm = await callAigcKnowledgeLlm(actor, {
        systemPrompt,
        userContent,
        jsonMode: true,
        complexityText: scriptText.slice(0, 1000),
      });
      const raw = parseLooseJsonObject(llm.content);
      const rawShots = Array.isArray(raw.shots) ? raw.shots : [];
      const charMap = new Map(
        bible.characters
          .filter((c) => c.characterId)
          .map((c) => [c.name.trim(), c.characterId!]),
      );
      const builtShots: DramaShot[] = [];
      for (let i = 0; i < Math.min(24, rawShots.length); i++) {
        const s = (rawShots[i] || {}) as Record<string, unknown>;
        const speaker = String(s.speaker || "").trim().slice(0, 40);
        const matchedCharId = charMap.get(speaker);
        const candidate = {
          id: `S${String(i + 1).padStart(2, "0")}`,
          order: i + 1,
          title: String(s.title || `第 ${i + 1} 镜`).trim().slice(0, 80),
          speaker,
          ...(matchedCharId ? { characterId: matchedCharId } : {}),
          dialogue: String(s.dialogue || "").trim().slice(0, 400),
          camera: String(s.camera || "中景").trim().slice(0, 240),
          action: String(s.action || "").trim().slice(0, 400),
          scene: String(s.scene || "").trim().slice(0, 120),
          durationSec: Math.max(2, Math.min(20, Math.round(Number(s.durationSec) || 4))),
          approved: false,
          status: "pending" as const,
          ...(s.note ? { note: String(s.note).trim().slice(0, 200) } : {}),
        };
        const checked = dramaShotSchema.safeParse(candidate);
        if (checked.success) builtShots.push(checked.data);
      }
      if (!builtShots.length) {
        fail("AI_RESPONSE_INVALID", "未能从模型响应中解析出有效分镜，请重试", 502);
      }
      const metrics = estimateDramaEpisodeMetrics(builtShots);
      const updated = await one(
        db,
        `UPDATE public.drama_episodes
         SET shots=$4::jsonb, status='reviewing', estimated_cost_cny=$5, updated_at=now()
         WHERE id=$1::uuid AND series_id=$2::uuid AND user_id=$3::bigint RETURNING *`,
        episodeId,
        seriesId,
        actor.id,
        JSON.stringify(builtShots),
        metrics.estimatedCostCny,
      );
      res.json({
        episode: episodeView(updated!),
        knowledgeHits: kb.hits,
        confidentialHitCount: kb.confidentialHitCount,
        modelUsed: llm.modelUsed,
        summary: String(raw.summary || `已结合知识库智能拆出 ${builtShots.length} 镜`).slice(0, 200),
      });
      return true;
    }

    // enrich_bible：结合知识库补全剧集圣经视觉守则与防吃书设定
    const systemPrompt = [
      "你是短剧总策划与美术指导。请结合剧集现状与知识库规范，输出凝练可执行的跨集视觉守则与防吃书设定（<=760字）。",
      '严格输出合法 JSON：{"styleRules":"视觉影调、机位语言、服化道一致性与防吃书硬性守则","summary":"一句话总结"}。',
      kb.promptBlock ? `\n${kb.promptBlock}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const llm = await callAigcKnowledgeLlm(actor, {
      systemPrompt,
      userContent: `剧集信息：${contextHeader}\n\n补充要求：${input.prompt || "强化人物服化道连贯性、影调统一与跨集状态防吃书守则"}`,
      jsonMode: true,
      complexityText: String(sRow.title || "") + input.prompt,
    });
    const raw = parseLooseJsonObject(llm.content);
    const nextRules = String(raw.styleRules || "").trim().slice(0, 800);
    if (!nextRules) {
      fail("AI_RESPONSE_INVALID", "模型未返回有效视觉守则，请重试", 502);
    }
    const nextBible: DramaBible = {
      ...bible,
      styleRules: nextRules,
      knowledgeEnabled,
      knowledgeNoteIds,
    };
    const updatedSeriesRow = await one(
      db,
      `UPDATE public.drama_series
       SET bible=$3::jsonb, updated_at=now()
       WHERE id=$1::uuid AND user_id=$2::bigint RETURNING *`,
      seriesId,
      actor.id,
      JSON.stringify(nextBible),
    );
    const epRows = await rows(
      db,
      "SELECT * FROM public.drama_episodes WHERE series_id=$1::uuid AND user_id=$2::bigint ORDER BY episode_no ASC",
      seriesId,
      actor.id,
    );
    res.json({
      series: seriesView(updatedSeriesRow!, epRows.map(episodeView)),
      episode: episodeView(epRow),
      knowledgeHits: kb.hits,
      confidentialHitCount: kb.confidentialHitCount,
      modelUsed: llm.modelUsed,
      summary: String(raw.summary || "已结合知识库完善剧集视觉守则与防吃书设定").slice(0, 200),
    });
    return true;
  }

  if (action === "to-workflow" && req.method === "POST") {
    const shots = normalizeShots(epRow.shots);
    if (!shots.length) {
      fail("SHOTS_REQUIRED", "请先拆分分镜后再送入智能成片渲染", 400);
    }
    const wfId = randomUUID();
    const bible = normalizeBible(sRow.bible);
    const wfShots = toWorkflowShots(shots, bible);
    const characterLibraryIds = bible.characters
      .map((c) => c.characterId)
      .filter((id): id is string => Boolean(id))
      .slice(0, 6);
    const faceLockNote = characterLibraryIds.length
      ? "全剧严格锁定角色库引用人物面部五官与骨相，跨镜严禁换脸。"
      : "";
    const assetsConfig = {
      aspectRatio: String(sRow.aspect_ratio || "9:16"),
      renderQuality: "1080p",
      targetDurationSec: Math.max(
        5,
        Math.min(300, Math.round(shots.reduce((s, sh) => s + (sh.durationSec || 4), 0))),
      ),
      creativeBrief: `${sRow.genre}短剧《${sRow.title}》第${epRow.episode_no}集：${sRow.visual_style}。${epRow.continuity_notes || ""} ${bible.styleRules || ""} ${faceLockNote}`.trim().slice(0, 1800),
      characterLibraryIds,
      knowledgeEnabled: bible.knowledgeEnabled ?? true,
      knowledgeNoteIds: bible.knowledgeNoteIds || [],
    };
    await db.$executeRawUnsafe(
      `INSERT INTO public.commerce_talk_workflows
         (id, user_id, title, run_mode, stage, source_platform, assets_config, shots)
       VALUES ($1::uuid, $2::bigint, $3, 'assisted', 'review_script', 'manual', $4::jsonb, $5::jsonb)`,
      wfId,
      actor.id,
      `${sRow.title} · 第${epRow.episode_no}集`.slice(0, 80),
      JSON.stringify(assetsConfig),
      JSON.stringify(wfShots),
    );
    await db.$executeRawUnsafe(
      "UPDATE public.drama_episodes SET workflow_id=$4::uuid, status='producing', updated_at=now() WHERE id=$1::uuid AND series_id=$2::uuid AND user_id=$3::bigint",
      episodeId,
      seriesId,
      actor.id,
      wfId,
    );
    res.status(201).json({
      workflowId: wfId,
      href: `/aigc?view=talk-video&mode=workflow&workflow=${encodeURIComponent(wfId)}`,
    });
    return true;
  }

  return false;
}
