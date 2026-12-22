import { z } from "zod";

export const dramaAspectRatios = ["9:16", "16:9", "3:4", "1:1"] as const;
export type DramaAspectRatio = (typeof dramaAspectRatios)[number];

export const dramaSeriesStatuses = ["draft", "in_production", "completed"] as const;
export type DramaSeriesStatus = (typeof dramaSeriesStatuses)[number];

export const dramaEpisodeStatuses = [
  "draft",
  "reviewing",
  "producing",
  "completed",
] as const;
export type DramaEpisodeStatus = (typeof dramaEpisodeStatuses)[number];

export const dramaShotStatuses = [
  "pending",
  "ready",
  "producing",
  "completed",
  "failed",
] as const;
export type DramaShotStatus = (typeof dramaShotStatuses)[number];

/** 剧集圣经中的锁定角色卡 */
export const dramaBibleCharacterSchema = z
  .object({
    id: z.string().min(1).max(80),
    characterId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(40),
    role: z.string().trim().max(40).default("主演"),
    costumeState: z.string().trim().max(120).default(""),
    voiceName: z.string().trim().max(60).default(""),
    avatarUrl: z.string().max(500).optional(),
  })
  .strict();
export type DramaBibleCharacter = z.infer<typeof dramaBibleCharacterSchema>;

/** 剧集圣经中的固定场景卡 */
export const dramaBibleSceneSchema = z
  .object({
    id: z.string().min(1).max(80),
    assetId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(60),
    lighting: z.string().trim().max(120).default(""),
    imageUrl: z.string().max(500).optional(),
  })
  .strict();
export type DramaBibleScene = z.infer<typeof dramaBibleSceneSchema>;

/** 剧集圣经（跨集共享角色、场景、道具与视觉守则） */
export const dramaBibleSchema = z
  .object({
    characters: z.array(dramaBibleCharacterSchema).max(20).default([]),
    scenes: z.array(dramaBibleSceneSchema).max(20).default([]),
    props: z.array(z.string().trim().max(60)).max(30).default([]),
    styleRules: z.string().trim().max(800).default(""),
    knowledgeEnabled: z.boolean().default(true),
    knowledgeNoteIds: z.array(z.string().uuid()).max(12).default([]),
  })
  .strict();
export type DramaBible = z.infer<typeof dramaBibleSchema>;

/** 单个短剧分镜条目 */
export const dramaShotSchema = z
  .object({
    id: z.string().regex(/^[\w-]{1,64}$/),
    order: z.number().int().min(1).max(120),
    title: z.string().trim().max(80).default(""),
    speaker: z.string().trim().max(40).default(""),
    characterId: z.string().uuid().optional(),
    dialogue: z.string().trim().max(400).default(""),
    camera: z.string().trim().max(240).default(""),
    action: z.string().trim().max(400).default(""),
    scene: z.string().trim().max(120).default(""),
    durationSec: z.number().min(2).max(20).default(4),
    approved: z.boolean().default(false),
    firstFrameAssetId: z.string().max(120).optional(),
    lastFrameAssetId: z.string().max(120).optional(),
    tailCarryFromShotId: z.string().max(64).optional(),
    clipAssetId: z.string().max(120).optional(),
    audioAssetId: z.string().max(120).optional(),
    status: z.enum(dramaShotStatuses).default("pending"),
    note: z.string().trim().max(200).optional(),
  })
  .strict();
export type DramaShot = z.infer<typeof dramaShotSchema>;

export const createDramaSeriesSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    genre: z.string().trim().max(40).default("都市情感"),
    aspectRatio: z.enum(dramaAspectRatios).default("9:16"),
    visualStyle: z.string().trim().max(60).default("电影写实"),
    logline: z.string().trim().max(500).default(""),
    bible: dramaBibleSchema.optional(),
  })
  .strict();

export const updateDramaSeriesSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    genre: z.string().trim().max(40).optional(),
    aspectRatio: z.enum(dramaAspectRatios).optional(),
    visualStyle: z.string().trim().max(60).optional(),
    logline: z.string().trim().max(500).optional(),
    bible: dramaBibleSchema.optional(),
    status: z.enum(dramaSeriesStatuses).optional(),
  })
  .strict();

export const createDramaEpisodeSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    synopsis: z.string().trim().max(500).default(""),
    scriptText: z.string().trim().max(15000).default(""),
    continuityNotes: z.string().trim().max(600).optional(),
  })
  .strict();

export const updateDramaEpisodeSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    synopsis: z.string().trim().max(500).optional(),
    scriptText: z.string().trim().max(15000).optional(),
    continuityNotes: z.string().trim().max(600).optional(),
    shots: z.array(dramaShotSchema).max(60).optional(),
    status: z.enum(dramaEpisodeStatuses).optional(),
  })
  .strict();

export const splitDramaShotsSchema = z
  .object({
    scriptText: z.string().trim().min(10).max(15000).optional(),
    targetShotCount: z.number().int().min(3).max(24).default(8),
    knowledgeEnabled: z.boolean().optional(),
    knowledgeNoteIds: z.array(z.string().uuid()).max(12).optional(),
  })
  .strict();

export const carryTailFrameSchema = z
  .object({
    fromShotId: z.string().regex(/^[\w-]{1,64}$/),
    toShotId: z.string().regex(/^[\w-]{1,64}$/),
  })
  .strict();

export const batchApproveShotsSchema = z
  .object({
    shotIds: z.array(z.string().regex(/^[\w-]{1,64}$/)).max(60).optional(),
    approved: z.boolean(),
  })
  .strict();

export interface DramaEpisodeView {
  id: string;
  seriesId: string;
  episodeNo: number;
  title: string;
  synopsis: string;
  scriptText: string;
  continuityNotes: string;
  workflowId?: string;
  shots: DramaShot[];
  status: DramaEpisodeStatus;
  outputAssetId?: string;
  estimatedCostCny: number;
  metrics: {
    shotCount: number;
    approvedCount: number;
    totalDurationSec: number;
    estimatedCostCny: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface DramaSeriesView {
  id: string;
  title: string;
  genre: string;
  aspectRatio: DramaAspectRatio;
  visualStyle: string;
  logline: string;
  bible: DramaBible;
  status: DramaSeriesStatus;
  episodeCount: number;
  totalShotCount: number;
  episodes?: DramaEpisodeView[];
  createdAt: string;
  updatedAt: string;
}

/** 核算单集分镜数量、审片锁定数、总时长与参考估算成本（保留 2 位小数） */
export function estimateDramaEpisodeMetrics(shots: readonly DramaShot[]): {
  shotCount: number;
  approvedCount: number;
  totalDurationSec: number;
  estimatedCostCny: number;
} {
  let approvedCount = 0;
  let totalDurationSec = 0;
  let cost = 0;
  for (const shot of shots) {
    if (shot.approved) approvedCount++;
    const dur = Math.max(2, Number(shot.durationSec) || 4);
    totalDurationSec += dur;
    // 参考估算：首帧定妆约 ¥0.30/镜 + 视频生成约 ¥0.55/秒 + 语音配音约 ¥0.05/镜
    cost += 0.35 + dur * 0.55;
  }
  return {
    shotCount: shots.length,
    approvedCount,
    totalDurationSec: Number(totalDurationSec.toFixed(1)),
    estimatedCostCny: Number(cost.toFixed(2)),
  };
}

export const createDramaProjectToolSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    genre: z.string().trim().max(40).default("都市情感"),
    aspectRatio: z.enum(dramaAspectRatios).default("9:16"),
    visualStyle: z.string().trim().max(60).default("电影写实"),
    logline: z.string().trim().max(500).default(""),
    styleRules: z.string().trim().max(800).default(""),
    characters: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(40),
            role: z.string().trim().max(40).default("主演"),
            costumeState: z.string().trim().max(120).default(""),
            voiceName: z.string().trim().max(60).default(""),
          })
          .strict(),
      )
      .max(20)
      .default([]),
    scenes: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(60),
            lighting: z.string().trim().max(120).default(""),
          })
          .strict(),
      )
      .max(20)
      .default([]),
    episodes: z
      .array(
        z
          .object({
            title: z.string().trim().min(1).max(80),
            synopsis: z.string().trim().max(500).default(""),
            scriptText: z.string().trim().min(10).max(15000),
            targetDurationSec: z.number().min(20).max(180).default(75),
          })
          .strict(),
      )
      .min(1)
      .max(6),
    autoCreateWorkflow: z.boolean().default(true),
  })
  .strict();
export type CreateDramaProjectToolInput = z.infer<
  typeof createDramaProjectToolSchema
>;

export const chatAigcHandoffSchema = z
  .object({
    target: z.enum(["workflow", "drama"]),
    title: z.string().trim().min(1).max(80),
    scriptText: z.string().trim().min(10).max(20000),
    aspectRatio: z.enum(dramaAspectRatios).default("9:16"),
    genre: z.string().trim().max(40).default("品牌短片"),
    visualStyle: z.string().trim().max(60).default("电影写实"),
    targetDurationSec: z.number().min(10).max(300).optional(),
    creativeBrief: z.string().trim().max(1800).default(""),
    episodes: z
      .array(
        z
          .object({
            title: z.string().trim().min(1).max(80),
            scriptText: z.string().trim().min(10).max(15000),
            targetDurationSec: z.number().min(10).max(180).optional(),
          })
          .strict(),
      )
      .max(6)
      .optional(),
  })
  .strict();
export type ChatAigcHandoffInput = z.infer<typeof chatAigcHandoffSchema>;

/** 将 MM:SS 时间码转换为秒数 */
function parseTimecodeSec(tc: string): number {
  const [m, s] = tc.split(":").map((part) => Number(part));
  if (!Number.isFinite(m) || !Number.isFinite(s) || m < 0 || s < 0 || s >= 60) {
    return NaN;
  }
  return m * 60 + s;
}

/**
 * 确定性中文短剧与品牌宣传片剧本拆镜器：
 * - 兼容【场景】/第X场/场景：以及标准分场头（`场 1 | 日 | 外 | ...`）；
 * - 兼容时间轴段头（`00:00-00:05 | 段标题`）及成对 `画面：` + `旁白：/口播：/台词：` + `音效：/BGM：`；
 * - 遇「拍摄与交付自检要点 / 如需继续推进」等非剧本尾注自动截断；
 * - 兼容 `△ / ▲ / •` 动作描述行与 `角色（画外音/动作）：台词`；
 * - 对 >12 秒的时间轴长段自动按句号/分号细拆为 2~3 个 4~10 秒可执行子镜；
 * - 若传入 `targetDurationSec`（如 60~90 秒），未带时间轴的分镜按内容长度权重合理分配时长。
 */
export function parseDramaScriptToShots(
  scriptText: string,
  bible: Partial<DramaBible> = {},
  targetShotCount = 8,
  targetDurationSec?: number,
): DramaShot[] {
  const maxShots = Math.max(3, Math.min(24, Math.floor(targetShotCount)));
  const chars = bible.characters || [];
  const defaultScene = bible.scenes?.[0]?.name || "室内主景";
  const lines = String(scriptText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  type DraftUnit = {
    speaker: string;
    dialogue: string;
    action: string;
    scene: string;
    hintDurationSec?: number;
    hintTitle?: string;
    note?: string;
  };

  let currentScene = defaultScene;
  let pendingDurationSec: number | undefined;
  let pendingTitle = "";
  let canMergeDialogue = false;
  const draftUnits: DraftUnit[] = [];

  const nonScriptTailHeadingRe =
    /^(?:#{1,4}\s*)?(?:[一二三四五六七八九十\d]+[、.．]\s*)?(?:拍摄与交付|交付自检|自检要点|执行建议|拍摄要点|制作建议|预算与排期|注意事项)/u;
  const followUpTailRe =
    /^(?:如需继续推进|如果你需要|我可以为您|下一步建议|后续可为您)/u;
  const timecodeSegmentRe =
    /^(?:[•·\-*]\s*)?(?:\*\*)?(\d{1,2}:\d{2})\s*[-–—~至到]\s*(\d{1,2}:\d{2})(?:\*\*)?(?:\s*[|｜:：\-–—]\s*(.+))?$/u;
  const visualLineRe =
    /^(?:[-•·*]\s*)?(?:\*\*)?(?:画面|镜头|景别|运镜|视觉|动作)(?:\*\*)?\s*[:：]\s*(.+)$/u;
  const dialogueTagLineRe =
    /^(?:[-•·*]\s*)?(?:\*\*)?(旁白|配音|口播|画外音|台词|独白|字幕|VO)(?:\*\*)?\s*[:：]\s*(.+)$/iu;
  const audioCueLineRe =
    /^(?:[-•·*]\s*)?(?:\*\*)?(?:音效|BGM|音乐|配乐)(?:\*\*)?\s*[:：]\s*(.+)$/iu;

  const stripQuotes = (raw: string) =>
    raw.trim().replace(/^[“"「『]+|[”"」』]+$/gu, "").trim();

  for (const line of lines) {
    if (nonScriptTailHeadingRe.test(line) || followUpTailRe.test(line)) {
      break;
    }

    const tcMatch = timecodeSegmentRe.exec(line);
    if (tcMatch) {
      const startSec = parseTimecodeSec(tcMatch[1]);
      const endSec = parseTimecodeSec(tcMatch[2]);
      pendingDurationSec =
        Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec
          ? endSec - startSec
          : undefined;
      pendingTitle = (tcMatch[3] || "")
        .replace(/^\*\*|\*\*$/gu, "")
        .trim()
        .slice(0, 60);
      if (pendingTitle) {
        currentScene = pendingTitle;
      }
      canMergeDialogue = false;
      continue;
    }

    const visualMatch = visualLineRe.exec(line);
    if (visualMatch) {
      const body = visualMatch[1].trim();
      if (body) {
        draftUnits.push({
          speaker: "",
          dialogue: "",
          action: body.slice(0, 360),
          scene: currentScene,
          ...(pendingDurationSec ? { hintDurationSec: pendingDurationSec } : {}),
          ...(pendingTitle ? { hintTitle: pendingTitle } : {}),
        });
        pendingDurationSec = undefined;
        pendingTitle = "";
        canMergeDialogue = true;
      }
      continue;
    }

    const dialTagMatch = dialogueTagLineRe.exec(line);
    if (dialTagMatch) {
      const label = dialTagMatch[1].trim();
      const speakerLabel = /^VO$/i.test(label) ? "旁白" : label;
      const cleanDialogue = stripQuotes(dialTagMatch[2]);
      if (cleanDialogue) {
        const prev = draftUnits[draftUnits.length - 1];
        if (prev && canMergeDialogue && prev.scene === currentScene && !prev.dialogue) {
          prev.speaker = speakerLabel;
          prev.dialogue = cleanDialogue.slice(0, 360);
          canMergeDialogue = false;
        } else {
          draftUnits.push({
            speaker: speakerLabel,
            dialogue: cleanDialogue.slice(0, 360),
            action: `${speakerLabel}配合画面情绪自然演绎`,
            scene: currentScene,
            ...(pendingDurationSec ? { hintDurationSec: pendingDurationSec } : {}),
            ...(pendingTitle ? { hintTitle: pendingTitle } : {}),
          });
          pendingDurationSec = undefined;
          pendingTitle = "";
          canMergeDialogue = false;
        }
      }
      continue;
    }

    const audioMatch = audioCueLineRe.exec(line);
    if (audioMatch) {
      const cue = audioMatch[1].trim();
      const prev = draftUnits[draftUnits.length - 1];
      if (cue && prev) {
        const appended = prev.note ? `${prev.note}；音效：${cue}` : `音效：${cue}`;
        prev.note = appended.slice(0, 200);
      }
      continue;
    }

    const standardSceneMatch = /^场\s*\d+\s*[|｜]\s*(.+)$/u.exec(line);
    if (standardSceneMatch) {
      const parts = standardSceneMatch[1]
        .split(/[|｜]/)
        .map((p) => p.trim())
        .filter(Boolean);
      const pickedScene =
        parts.length >= 3
          ? parts.slice(0, 3).join(" · ")
          : parts.join(" · ");
      if (pickedScene) {
        currentScene = pickedScene.slice(0, 60);
      }
      canMergeDialogue = false;
      continue;
    }
    const sceneMatch = /^(?:【([^】]+)】|第[一二三四五六七八九十\d]+场[:：\s]*(.+)|场景[:：\s]*(.+))$/u.exec(
      line,
    );
    if (sceneMatch) {
      currentScene = (sceneMatch[1] || sceneMatch[2] || sceneMatch[3] || currentScene)
        .trim()
        .slice(0, 60);
      canMergeDialogue = false;
      continue;
    }
    const cleanedLine = line.replace(/^[△▲•]\s*/u, "").trim();
    if (!cleanedLine) continue;
    const isActionOnly = /^[△▲•]/u.test(line);
    const dialMatch =
      !isActionOnly &&
      /^([\u4e00-\u9fffA-Za-z0-9_]{1,12})\s*(?:（([^）]+)）|\(([^)]+)\))?\s*[:：](.+)$/u.exec(
        cleanedLine,
      );
    if (dialMatch) {
      const speaker = dialMatch[1].trim();
      const speakerState = (dialMatch[2] || dialMatch[3] || "").trim();
      const body = dialMatch[4].trim();
      const stageMatch = /^（([^）]+)）(.*)$|^(\([^)]+\))(.*)$/.exec(body);
      const inlineAction = stageMatch
        ? (stageMatch[1] || stageMatch[3] || "").replace(/[()]/g, "").trim()
        : "";
      const actionParts = [speakerState, inlineAction].filter(Boolean);
      const action = actionParts.length
        ? actionParts.join("，")
        : `${speaker}自然面向镜头表达情绪`;
      const dialogue = stageMatch
        ? (stageMatch[2] || stageMatch[4] || "").trim()
        : body;
      draftUnits.push({
        speaker,
        dialogue: dialogue.slice(0, 360),
        action: action.slice(0, 360),
        scene: currentScene,
        ...(pendingDurationSec ? { hintDurationSec: pendingDurationSec } : {}),
        ...(pendingTitle ? { hintTitle: pendingTitle } : {}),
      });
      pendingDurationSec = undefined;
      pendingTitle = "";
      canMergeDialogue = false;
    } else {
      draftUnits.push({
        speaker: "旁白",
        dialogue: "",
        action: cleanedLine.slice(0, 360),
        scene: currentScene,
        ...(pendingDurationSec ? { hintDurationSec: pendingDurationSec } : {}),
        ...(pendingTitle ? { hintTitle: pendingTitle } : {}),
      });
      pendingDurationSec = undefined;
      pendingTitle = "";
      canMergeDialogue = false;
    }
  }

  // 对时间轴超过 12 秒的长段落按分号/句号细拆为 2~3 个可执行子镜，适配视频模型单镜 4~10 秒上限
  const expandedUnits: DraftUnit[] = [];
  let usedExtra = 0;
  for (const unit of draftUnits) {
    const availableExtra = Math.max(0, maxShots - draftUnits.length - usedExtra);
    if (
      typeof unit.hintDurationSec === "number" &&
      unit.hintDurationSec > 12 &&
      availableExtra > 0
    ) {
      const desiredK = Math.min(
        3,
        Math.max(2, Math.round(unit.hintDurationSec / 9)),
      );
      const maxK = Math.min(desiredK, availableExtra + 1);
      const actionClauses = unit.action
        .split(/[；;。]/u)
        .map((part) => part.trim())
        .filter(Boolean);
      const k = actionClauses.length >= 2 ? Math.min(maxK, actionClauses.length) : 1;
      if (k >= 2) {
        const actionGroups: string[] = Array.from({ length: k }, () => "");
        actionClauses.forEach((clause, cIdx) => {
          const gIdx = Math.min(
            k - 1,
            Math.floor((cIdx * k) / actionClauses.length),
          );
          actionGroups[gIdx] = actionGroups[gIdx]
            ? `${actionGroups[gIdx]}；${clause}`
            : clause;
        });
        let dialogueClauses = unit.dialogue
          ? unit.dialogue
              .split(/(?<=[。！？；;])/u)
              .map((part) => part.trim())
              .filter(Boolean)
          : [];
        if (dialogueClauses.length === 1) {
          const commaParts = dialogueClauses[0]
            .split(/(?<=[，,])/u)
            .map((part) => part.trim())
            .filter(Boolean);
          if (commaParts.length >= 2) {
            dialogueClauses = commaParts;
          }
        }
        const subDur = Math.max(
          4,
          Math.min(10, Math.round(unit.hintDurationSec / k)),
        );
        for (let j = 0; j < k; j++) {
          let subDialogue = "";
          if (dialogueClauses.length === 1) {
            subDialogue = j === 0 ? dialogueClauses[0] : "";
          } else if (dialogueClauses.length > 1) {
            const picked = dialogueClauses.filter(
              (_, dIdx) =>
                Math.min(k - 1, Math.floor((dIdx * k) / dialogueClauses.length)) ===
                j,
            );
            subDialogue = picked.join("");
          }
          expandedUnits.push({
            speaker: unit.speaker,
            dialogue: subDialogue.slice(0, 360),
            action: actionGroups[j].slice(0, 360),
            scene: unit.scene,
            hintDurationSec: subDur,
            hintTitle: unit.hintTitle
              ? `${unit.hintTitle} · 镜头 ${j + 1}/${k}`.slice(0, 80)
              : undefined,
            note: j === 0 ? unit.note : undefined,
          });
        }
        usedExtra += k - 1;
        continue;
      }
    }
    expandedUnits.push(unit);
  }

  const trimmed = expandedUnits.slice(0, maxShots);
  if (!trimmed.length) return [];

  const weights = trimmed.map((unit) => {
    const len = Array.from(unit.dialogue || unit.action).length;
    return Math.max(8, Math.min(80, len));
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || trimmed.length;
  const clampedTarget =
    typeof targetDurationSec === "number" && Number.isFinite(targetDurationSec)
      ? Math.max(
          trimmed.length * 4,
          Math.min(trimmed.length * 10, targetDurationSec),
        )
      : undefined;

  return trimmed.map((unit, idx) => {
    const matched = chars.find(
      (c) =>
        unit.speaker &&
        (c.name === unit.speaker ||
          c.name.includes(unit.speaker) ||
          unit.speaker.includes(c.name)),
    );
    const isFirst = idx === 0;
    const isLast = idx === trimmed.length - 1 && trimmed.length >= 2;
    const camera = isFirst
      ? "特写快推 · 高张力开场"
      : isLast
        ? "中景缓推定格 · 悬念收尾"
        : idx % 2 === 1
          ? "近景正反打"
          : "中景跟拍";
    const textLen = Array.from(unit.dialogue || unit.action).length;
    const durationSec =
      typeof unit.hintDurationSec === "number" &&
      Number.isFinite(unit.hintDurationSec)
        ? Math.max(4, Math.min(10, Math.round(unit.hintDurationSec)))
        : clampedTarget
          ? Math.max(
              4,
              Math.min(
                10,
                Math.round((weights[idx] / totalWeight) * clampedTarget),
              ),
            )
          : Math.max(3, Math.min(8, Math.round(textLen / 5) || 4));
    const defaultNote = isFirst
      ? "开篇强冲突钩子"
      : isLast
        ? "结尾留悬念引导追更"
        : undefined;
    const mergedNote = unit.note
      ? unit.note.slice(0, 200)
      : defaultNote;

    return {
      id: `shot-${idx + 1}`,
      order: idx + 1,
      title: unit.hintTitle
        ? unit.hintTitle.slice(0, 80)
        : isFirst
          ? "黄金 3 秒钩子"
          : isLast
            ? "下集悬念卡点"
            : `${unit.speaker || "镜头"} · 第 ${idx + 1} 镜`,
      speaker: unit.speaker,
      ...(matched?.characterId ? { characterId: matched.characterId } : {}),
      dialogue: unit.dialogue,
      camera,
      action: unit.action,
      scene: unit.scene,
      durationSec,
      approved: false,
      status: "ready",
      ...(mergedNote ? { note: mergedNote } : {}),
    };
  });
}
