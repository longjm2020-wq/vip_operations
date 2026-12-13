/**
 * 小序缺岗自动建人与资源授权引擎：
 * 1. 入队毫秒级识别（0 Token）：当用户下达短剧创作、影视宣传片或跨岗位复合任务时，
 *    自动检测当前在职 AI 员工团队是否缺少「编剧」「导演」等关键专业职能或基础执行/质检岗位，缺则当场新建入列；
 * 2. 规划期通用动态招募（LLM 结构化输出）：支持小序主智能体在 PLANNING 阶段针对任意长尾领域缺口动态新建专业职能员工；
 * 3. 智能资源打通：新建员工落库时自动按岗位职能关联匹配的公司知识库技能笔记，并继承团队已开放引用的共享创作资产。
 */

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import {
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  employeeProfileSchema,
  employeeTemplate,
  maxEmployees,
  type EmployeeProfile,
} from "../../../../../packages/contracts/src/assistant-employees.js";
import { teamMemberSkillPromptLimit } from "../../../../../packages/contracts/src/assistant-team.js";
import { employeeSkillDocumentId } from "./employee-skills.js";

/** 规划师在 PLANNING 阶段声明动态新建的缺失职能员工定义（全必填字段以兼容 strict JSON Schema）。 */
export const plannedNewEmployeeSchema = z
  .object({
    tempId: z.string().trim().min(1).max(60),
    name: z.string().trim().min(2).max(20),
    kind: z.enum(["writing", "video", "image", "research", "custom"]),
    instructions: z.string().trim().min(6).max(800),
    skill: z.string().trim().max(2400),
    acceptance: z.string().trim().max(600),
  })
  .strict();

export type PlannedNewEmployee = z.infer<typeof plannedNewEmployeeSchema>;

export type RecruitedEmployeeSummary = {
  id: string;
  version: number;
  profile: EmployeeProfile;
};

type RoleBlueprint = {
  key: string;
  name: string;
  kind: EmployeeProfile["kind"];
  color: EmployeeProfile["color"];
  /** 触发该专业岗位的任务语义正则 */
  triggerRe: RegExp;
  /** 判断现有在职员工是否已覆盖该专业职能（名称或职责关键词） */
  coveredByNameRe: RegExp;
  coveredByInstructionRe?: RegExp;
  instructions: string;
  skill: string;
  acceptance: string;
  knowledgeCategoryHints: string[];
  knowledgeKeywordRe: RegExp;
};

const ROLE_BLUEPRINTS: readonly RoleBlueprint[] = [
  {
    key: "screenwriter",
    name: "编剧",
    kind: "writing",
    color: "rose",
    triggerRe:
      /短剧|微短剧|连续剧|网剧|剧集|漫剧|穿越.{0,12}(?:剧|故事|短片)|编剧|剧本|分集大纲|人物小传|影视脚本|剧情片|微电影/i,
    coveredByNameRe: /编剧|剧本/i,
    coveredByInstructionRe: /分集大纲|人物小传|短剧剧本|戏剧冲突/i,
    instructions:
      "负责短剧与影视内容的世界观架构、人物小传、分集剧情大纲与完整对白剧本创作；强化开篇黄金 3 秒强冲突钩子、身份反差爽点与跨集悬念卡点，严格维护人物性格、朝代礼制与道具状态一致性，输出可投拍标准剧本文件。",
    skill: [
      "## 何时使用",
      "当任务涉及短剧、剧情短片、微电影、人物小传、分集大纲或台词剧本编写时。",
      "",
      "## 步骤",
      "1. 提炼核心戏剧母题、主角人设反差（如现代职场思维碰撞古代制度）、核心爽点与受众情绪曲线。",
      "2. 建立《世界观与人物状态账本》（主角姓名、身份、外观服饰锚点、关键道具、时代背景禁忌），防止前后吃书。",
      "3. 编写分集或分场剧情大纲，确保每集前 3 秒抛出冲突钩子、中段反转升级、结尾留强悬念。",
      "4. 撰写完整标准剧本正文（含场次、日/夜/内外景、人物表、精细动作描写、潜台词对白与旁白音效提示），并调用 create_document 生成正式剧本文档。",
      "",
      "## 交付格式",
      "- 使用 create_document 交付完整 Markdown 剧本文档（含题材定位、人物小传与视觉锚点、分集大纲、完整分场台词剧本）。",
      "",
      "## 验收标准",
      "- 包含完整人物设定、故事大纲与可直接用于导演分镜的具体场次对白，无“待补充”占位符。",
      "- 人物动机、朝代/场景逻辑自洽，具备明确的视觉化动作细节。",
      "",
      "## 禁止事项",
      "- 不以几句笼统故事梗概代替正式剧本。",
      "- 不出现违背任务时代设定的低级穿帮台词（刻意设计的反差喜剧梗需明确标注）。",
    ].join("\n"),
    acceptance:
      "交付真实的剧本文件，包含完整人物小传（含固定外貌服饰特征）、分集/分场剧情架构及具体台词动作正文，冲突节奏清晰且无未填占位符。",
    knowledgeCategoryHints: ["剧本与内容"],
    knowledgeKeywordRe: /编剧|剧本|短剧|戏剧|故事|世界观|防吃书|拆书|脚本/i,
  },
  {
    key: "director",
    name: "导演",
    kind: "writing",
    color: "amber",
    triggerRe:
      /短剧|微短剧|连续剧|网剧|剧集|漫剧|穿越.{0,12}(?:剧|故事|短片)|微电影|剧情片|纪录片|电影级|TVC|导演|执导|镜头调度|视听语言|分镜执导/i,
    coveredByNameRe: /导演|执导/i,
    coveredByInstructionRe: /镜头调度|视听语言|导演阐述|跨镜头一致性/i,
    instructions:
      "负责影视短剧与商业短片的导演视听总控、美学基调设定、景别运镜设计、角色服化道跨镜头一致性锚定及可执行 AIGC 分镜脚本拆解；统筹编剧剧本向视觉画面与视频镜头的精准转化。",
    skill: [
      "## 何时使用",
      "当任务涉及短剧制作、宣传片/微电影统筹、导演视听阐述、专业分镜表拆解或跨镜头视觉一致性把控时。",
      "",
      "## 步骤",
      "1. 确立全片视听美学风格（色调光影、时代质感、画幅比例、镜头节奏与声音情绪基调）。",
      "2. 锁定核心角色、服饰、关键道具与主场景的视觉一致性锚点描述词，确保跨镜头不换脸、不变装。",
      "3. 将剧本逐场拆解为标准化《导演执行分镜脚本》（镜号、时长、景别、运镜方式、画面构图与人物动作提示词、台词/音效、首尾帧衔接说明）。",
      "4. 调用 create_document 输出完整导演视听方案与分镜总表，必要时配合视觉/视频工具核验关键镜头。",
      "",
      "## 交付格式",
      "- 使用 create_document 输出结构化《导演阐述与视听分镜执行总表》（含视觉锚点规范与逐镜参数表）。",
      "",
      "## 验收标准",
      "- 分镜表覆盖关键剧情节点，逐镜包含镜号、景别、运镜、时长、画面生成提示词与音画对位说明。",
      "- 角色外貌、朝代服化道与场景光影在各镜头间保持严格一致。",
      "",
      "## 禁止事项",
      "- 不输出缺乏景别、时长与具体画面动作的空泛文字。",
      "- 不擅自篡改剧本核心主线与角色核心设定。",
    ].join("\n"),
    acceptance:
      "交付真实的导演分镜文档，包含全片视听风格规范、角色与场景一致性锚点清单，以及含镜号/景别/运镜/时长/画面描述与台词对位的完整分镜表。",
    knowledgeCategoryHints: ["视频与导演"],
    knowledgeKeywordRe: /导演|分镜|镜头|一致性|视听|短视频策划|运镜|短剧/i,
  },
  {
    key: "storyboard_artist",
    name: "分镜画师",
    kind: "image",
    color: "blue",
    triggerRe: /分镜师|分镜画师|故事板师|概念原画师/i,
    coveredByNameRe: /分镜师|分镜画师|故事板|原画师/i,
    instructions:
      "根据剧本与导演分镜要求绘制角色定妆概念图、朝代场景设定图及关键帧故事板画面，保持人物面部、服饰形制与光影构图高度统一，输出真实图像文件。",
    skill: "",
    acceptance:
      "按分镜与设定要求调用生图工具输出真实可用的角色定妆图或关键帧分镜画面文件，视觉特征前后一致。",
    knowledgeCategoryHints: ["视觉与品牌", "视频与导演"],
    knowledgeKeywordRe: /分镜|视觉|构图|重打光|精修|一致性/i,
  },
  {
    key: "voice_director",
    name: "配音师",
    kind: "custom",
    color: "teal",
    triggerRe: /配音师|配音导演|音效师|声音设计|广播剧|有声剧/i,
    coveredByNameRe: /配音|音效|声音设计/i,
    instructions:
      "负责角色音色选型、台词情绪重音标注、旁白口播演绎方案及BGM音效卡点设计，结合已授权音频库音色输出完整配音与声音设计执行单。",
    skill: "",
    acceptance:
      "交付完整的角色音色匹配表、台词情绪气口标注及音乐音效时间轴方案文档。",
    knowledgeCategoryHints: ["后期与剪辑", "视频与导演"],
    knowledgeKeywordRe: /音频|声波|音乐卡点|配音|母版响度|花字/i,
  },
  {
    key: "video_editor",
    name: "剪辑师",
    kind: "video",
    color: "purple",
    triggerRe: /剪辑师|后期师|混剪师/i,
    coveredByNameRe: /剪辑|后期|混剪/i,
    instructions:
      "负责多镜头成片剪辑节奏把控、音乐鼓点卡点、字幕花字包装规范与多画幅交付处理，输出可播放视频或完整后期剪辑工程执行单。",
    skill: "",
    acceptance:
      "交付符合目标画幅与时长要求的视频文件或可核验的后期合成成果。",
    knowledgeCategoryHints: ["后期与剪辑"],
    knowledgeKeywordRe: /剪辑|套底|音乐卡点|剪映|达芬奇|多画幅|花字/i,
  },
];

const COLOR_CYCLE: readonly EmployeeProfile["color"][] = [
  "amber",
  "rose",
  "purple",
  "blue",
  "teal",
  "gray",
];

/** 归一化员工名称，去掉编号后缀与空白以便准确去重。 */
export function normalizeEmployeeRoleName(name: string): string {
  return String(name || "")
    .trim()
    .replace(/(?:[\s#-]*\d+|[（(]\d+[）)])$/u, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

/** 读取内置岗位 SKILL.md（若匹配），读取失败时静默降级为默认技能文本。 */
async function resolveBuiltInSkillText(
  profile: Pick<EmployeeProfile, "name" | "kind">,
): Promise<string> {
  const docId = employeeSkillDocumentId(profile);
  if (!docId) return "";
  try {
    const content = (
      await readFile(resolve("docs/employee-skills", docId, "SKILL.md"), "utf8")
    ).trim();
    if (content && content.length <= teamMemberSkillPromptLimit) {
      return content;
    }
  } catch {
    // 测试环境或精简目录无对应文件时忽略
  }
  return "";
}

/**
 * 判断单个员工空间下的任务是否属于明显超出该员工单人职能边界的「跨职能复合工程」
 * （例如在修图师空间下达“编写制作一部现代打工人穿越明朝的短剧”或“策划制作30秒产品宣传片”）。
 * 普通单人本职任务（如抠白底图、单图生视频、写商品文案）严格返回 false，保持 direct 模式不变。
 */
export function shouldEscalateDirectTaskToTeam(
  targetProfile: EmployeeProfile,
  goal: string,
): boolean {
  const text = String(goal || "");
  if (text.length < 6) return false;
  // 影视短剧/宣传片全流程制作：天然需要编剧 + 导演 + 视觉/视频多岗位协作
  const isMultiRoleProduction =
    /(?:编写|策划|创作|构思|制作|拍摄|出品).{0,16}(?:短剧|微短剧|连续剧|网剧|剧集|漫剧|微电影|宣传片|广告片|TVC|大片)/i.test(
      text,
    ) ||
    (/(?:短剧|微短剧|连续剧|网剧|穿越剧|宣传片|微电影)/i.test(text) &&
      /(?:制作|生成|拍摄|编写|剧本|分镜|全套|全流程|成片)/i.test(text));
  if (isMultiRoleProduction) return true;

  // 明确要求了当前单员工完全不具备的另一项核心媒体生成能力 + 策划编写复合动作
  const needsScript = /编剧|剧本|分集大纲|脚本策划|策划制作/i.test(text);
  const needsDirector = /导演|镜头调度|视听分镜/i.test(text);
  const needsVideo = /生成视频|制作.{0,10}(?:视频|宣传片|短片|广告片)|视频成片/i.test(
    text,
  );
  if (
    targetProfile.kind === "image" &&
    (needsVideo || needsDirector || (needsScript && /视频|短片|宣传片/i.test(text)))
  ) {
    return true;
  }
  if (
    targetProfile.kind === "writing" &&
    needsVideo &&
    needsDirector
  ) {
    return true;
  }
  return false;
}

/**
 * 根据岗位职能自动为新建员工授权匹配的公司知识库笔记，
 * 并同步继承当前账号下已向 AI 员工团队开放引用的共享创作资产（形象/音色/服饰/道具/场景）。
 * 使用 to_regclass 预检表存在性，确保在任意事务或轻量测试库中绝不触发 SQL 异常导致事务回滚。
 */
export async function autoGrantResourcesForNewEmployee(
  tx: Tx,
  userId: string,
  employeeId: string,
  profile: EmployeeProfile,
  hints?: {
    categories?: readonly string[];
    keywordRe?: RegExp;
  },
): Promise<void> {
  const tables = await one(
    tx,
    `SELECT
       to_regclass('public.assistant_knowledge_notes') IS NOT NULL AS has_notes,
       to_regclass('public.assistant_knowledge_grants') IS NOT NULL AS has_note_grants,
       to_regclass('public.digital_human_character_grants') IS NOT NULL AS has_char_grants,
       to_regclass('public.aigc_creative_asset_grants') IS NOT NULL AS has_asset_grants,
       to_regclass('public.commerce_bailian_voice_grants') IS NOT NULL AS has_voice_grants`,
  );
  if (!tables) return;

  if (tables.has_notes && tables.has_note_grants) {
    const notes = await rows(
      tx,
      "SELECT id, title, category, tags FROM public.assistant_knowledge_notes WHERE user_id=$1::bigint",
      userId,
    );
    if (notes.length > 0) {
      const defaultCategoryHints =
        hints?.categories ||
        (profile.kind === "writing"
          ? ["剧本与内容"]
          : profile.kind === "video"
            ? ["视频与导演", "后期与剪辑"]
            : profile.kind === "image"
              ? ["视觉与品牌"]
              : ["剧本与内容", "视频与导演", "视觉与品牌", "后期与剪辑"]);
      const roleTokens = [
        profile.name,
        ...String(profile.instructions || "").match(
          /编剧|剧本|短剧|导演|分镜|镜头|视频|剪辑|后期|修图|视觉|品牌|配音|音效|故事|世界观/gu,
        ) || [],
      ]
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);

      const matchedNoteIds = notes
        .filter((n) => {
          const cat = String(n.category || "");
          const tagStr = Array.isArray(n.tags) ? n.tags.join(" ") : "";
          const hay = `${String(n.title || "")} ${cat} ${tagStr}`;
          if (hints?.keywordRe && hints.keywordRe.test(hay)) return true;
          if (defaultCategoryHints.includes(cat)) return true;
          return roleTokens.some((tok) => hay.includes(tok));
        })
        .map((n) => String(n.id));

      for (const noteId of matchedNoteIds) {
        await tx.$executeRawUnsafe(
          `INSERT INTO public.assistant_knowledge_grants(user_id, note_id, employee_id)
           VALUES ($1::bigint, $2::uuid, $3::uuid)
           ON CONFLICT DO NOTHING`,
          userId,
          noteId,
          employeeId,
        );
      }
    }
  }

  // 非纯审核岗自动继承团队内已授权共享的创作资产（仅限已有 >=1 位在职员工获权使用的共享资产，严守私有未授权边界）
  if (profile.kind === "review") return;

  if (tables.has_char_grants) {
    await tx.$executeRawUnsafe(
      `INSERT INTO public.digital_human_character_grants(user_id, character_id, employee_id)
       SELECT DISTINCT g.user_id, g.character_id, $2::uuid
       FROM public.digital_human_character_grants g
       JOIN public.personal_assistant_employees e
         ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
       WHERE g.user_id = $1::bigint AND g.employee_id <> $2::uuid
       ON CONFLICT DO NOTHING`,
      userId,
      employeeId,
    );
  }
  if (tables.has_asset_grants) {
    await tx.$executeRawUnsafe(
      `INSERT INTO public.aigc_creative_asset_grants(user_id, asset_id, employee_id)
       SELECT DISTINCT g.user_id, g.asset_id, $2::uuid
       FROM public.aigc_creative_asset_grants g
       JOIN public.personal_assistant_employees e
         ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
       WHERE g.user_id = $1::bigint AND g.employee_id <> $2::uuid
       ON CONFLICT DO NOTHING`,
      userId,
      employeeId,
    );
  }
  if (tables.has_voice_grants) {
    await tx.$executeRawUnsafe(
      `INSERT INTO public.commerce_bailian_voice_grants(user_id, voice_id, employee_id)
       SELECT DISTINCT g.user_id, g.voice_id, $2::uuid
       FROM public.commerce_bailian_voice_grants g
       JOIN public.personal_assistant_employees e
         ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
       WHERE g.user_id = $1::bigint AND g.employee_id <> $2::uuid
       ON CONFLICT DO NOTHING`,
      userId,
      employeeId,
    );
  }
}

async function insertNewEmployeeRow(
  tx: Tx,
  userId: string,
  profile: EmployeeProfile,
  hints?: { categories?: readonly string[]; keywordRe?: RegExp },
): Promise<Row> {
  const id = randomUUID();
  const saved = await one(
    tx,
    `INSERT INTO public.personal_assistant_employees(id, user_id, profile)
     VALUES ($1::uuid, $2::bigint, $3::jsonb)
     RETURNING *`,
    id,
    userId,
    JSON.stringify(profile),
  );
  await autoGrantResourcesForNewEmployee(tx, userId, id, profile, hints);
  return saved!;
}

/**
 * 入队阶段（0 Token 毫秒级）：根据任务目标检测当前在职可调度员工中缺失的专业岗位（如短剧编剧、导演等）及必要基础执行/质检岗位，
 * 在当前事务内自动新建并落库，返回 `{ allActiveRows, newlyCreatedRows }`。
 */
export async function provisionMissingEmployeesForGoal(
  tx: Tx,
  userId: string,
  existingActiveRows: Row[],
  goal: string,
  options?: { ensureReviewer?: boolean; ensureWriter?: boolean },
): Promise<{
  allActiveRows: Row[];
  newlyCreatedRows: Row[];
}> {
  const currentRows = [...existingActiveRows];
  const newlyCreatedRows: Row[] = [];
  const remainingSlots = () => Math.max(0, maxEmployees - currentRows.length);

  const dispatchable = () =>
    currentRows.filter(
      (r) =>
        Boolean(r.profile?.allowDispatch ?? true) &&
        Boolean(r.profile?.accepting ?? true),
    );

  // 1. 检测高频专业岗位缺口（例如短剧/影视任务缺少「编剧」「导演」等）
  for (const bp of ROLE_BLUEPRINTS) {
    if (remainingSlots() <= 0) break;
    if (!bp.triggerRe.test(goal)) continue;
    const alreadyCovered = dispatchable().some((row) => {
      const name = String(row.profile?.name || "");
      const instructions = String(row.profile?.instructions || "");
      return (
        bp.coveredByNameRe.test(name) ||
        (bp.coveredByInstructionRe
          ? bp.coveredByInstructionRe.test(instructions)
          : false)
      );
    });
    if (alreadyCovered) continue;

    const builtInSkill = await resolveBuiltInSkillText({
      name: bp.name,
      kind: bp.kind,
    });
    const profile = employeeProfileSchema.parse({
      name: bp.name,
      kind: bp.kind,
      color: bp.color,
      instructions: bp.instructions,
      skill: (bp.skill || builtInSkill).slice(0, teamMemberSkillPromptLimit),
      acceptance: bp.acceptance,
      allowDispatch: true,
      accepting: true,
    });
    const created = await insertNewEmployeeRow(tx, userId, profile, {
      categories: bp.knowledgeCategoryHints,
      keywordRe: bp.knowledgeKeywordRe,
    });
    currentRows.push(created);
    newlyCreatedRows.push(created);
  }

  // 2. 检测任务必需的基础媒体执行岗位缺口（如制作短剧/视频却无任何视频师，或生图/角色定妆却无任何修图/视觉师）
  const needsVideoWorker =
    /短剧|微短剧|宣传片|广告片|成片|视频|短片|动画|TVC|微电影/i.test(goal);
  const needsImageWorker =
    /修图|生图|出图|海报|主图|定妆|角色设定图|概念图|短剧|微短剧|宣传片/i.test(
      goal,
    );
  const needsResearchWorker = /调研|竞品|考据|市场分析|行业报告/i.test(goal);

  const ensureBaseKind = async (kind: EmployeeProfile["kind"]) => {
    if (remainingSlots() <= 0) return;
    const hasKind = dispatchable().some((r) => r.profile?.kind === kind);
    if (hasKind) return;
    const base = employeeTemplate(kind);
    const skill = await resolveBuiltInSkillText(base);
    const profile = employeeProfileSchema.parse({
      ...base,
      ...(skill ? { skill } : {}),
    });
    const created = await insertNewEmployeeRow(tx, userId, profile);
    currentRows.push(created);
    newlyCreatedRows.push(created);
  };

  if (needsImageWorker) await ensureBaseKind("image");
  if (needsVideoWorker) await ensureBaseKind("video");
  if (needsResearchWorker) await ensureBaseKind("research");
  if (options?.ensureWriter) await ensureBaseKind("writing");

  // 3. 若经过上述检测仍无任何非审核执行员工（如空白新账号下达任意常规文本任务），自动补齐 1 位文案师或通用执行岗位
  const hasAnyExecutor = dispatchable().some(
    (r) => r.profile?.kind !== "review",
  );
  if (!hasAnyExecutor && remainingSlots() > 0) {
    await ensureBaseKind("writing");
  }

  // 4. 团队派单保底配备 1 位独立质检员（若尚无在职可调度质检员且名额允许）
  if (options?.ensureReviewer !== false && remainingSlots() > 0) {
    const hasReviewer = dispatchable().some(
      (r) => r.profile?.kind === "review",
    );
    if (!hasReviewer) {
      await ensureBaseKind("review");
    }
  }

  return {
    allActiveRows: currentRows,
    newlyCreatedRows,
  };
}

/**
 * 规划阶段（LLM 动态招募）：将主智能体在 plan.newEmployees 中声明的缺失职能员工去重落库，
 * 自动关联知识库与共享创作资产，并返回 tempId -> 真实员工快照映射及实际新建清单。
 */
export async function recruitPlannedEmployeesInTx(
  tx: Tx,
  userId: string,
  planned: readonly PlannedNewEmployee[],
): Promise<{
  byTempId: Map<string, RecruitedEmployeeSummary>;
  newlyCreated: RecruitedEmployeeSummary[];
}> {
  const byTempId = new Map<string, RecruitedEmployeeSummary>();
  const newlyCreated: RecruitedEmployeeSummary[] = [];
  if (!planned.length) return { byTempId, newlyCreated };

  await tx.$executeRawUnsafe(
    "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    "assistant-employees:" + userId,
  );

  const existingRows = await rows(
    tx,
    "SELECT * FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND NOT archived ORDER BY created_at, id",
    userId,
  );

  let activeCount = existingRows.length;
  let colorIdx = activeCount;

  for (const spec of planned) {
    const cleanName = spec.name
      .trim()
      .replace(/^@+/, "")
      .slice(0, 20);
    if (cleanName.length < 2) continue;
    const normTarget = normalizeEmployeeRoleName(cleanName);

    // 若账号内已有同名且可接单的在职员工，直接复用，避免重复创建同名冗余员工
    const matchedExisting = existingRows.find((r) => {
      const p = r.profile as EmployeeProfile | undefined;
      if (!p || !p.accepting) return false;
      return normalizeEmployeeRoleName(p.name) === normTarget;
    });

    if (matchedExisting) {
      const parsedProfile = employeeProfileSchema.parse(matchedExisting.profile);
      byTempId.set(spec.tempId, {
        id: String(matchedExisting.id),
        version: Number(matchedExisting.version || 1),
        profile: parsedProfile,
      });
      continue;
    }

    if (activeCount >= maxEmployees) {
      break;
    }

    const builtInSkill = await resolveBuiltInSkillText({
      name: cleanName,
      kind: spec.kind,
    });
    const color =
      spec.kind === "video"
        ? "purple"
        : spec.kind === "image"
          ? "blue"
          : spec.kind === "research"
            ? "teal"
            : COLOR_CYCLE[colorIdx++ % COLOR_CYCLE.length];

    const profile = employeeProfileSchema.parse({
      name: cleanName,
      kind: spec.kind,
      color,
      instructions: spec.instructions.trim().slice(0, 2000),
      skill: (spec.skill.trim() || builtInSkill).slice(
        0,
        teamMemberSkillPromptLimit,
      ),
      acceptance:
        spec.acceptance.trim().slice(0, 1000) ||
        "交付与任务要求一致；需要真实文件的环节必须提供实际生成的可打开文件，不以提纲或占位符代替成品。",
      allowDispatch: true,
      accepting: true,
    });

    const inserted = await insertNewEmployeeRow(tx, userId, profile);
    existingRows.push(inserted);
    activeCount += 1;

    const summary: RecruitedEmployeeSummary = {
      id: String(inserted.id),
      version: Number(inserted.version || 1),
      profile,
    };
    byTempId.set(spec.tempId, summary);
    newlyCreated.push(summary);
  }

  return { byTempId, newlyCreated };
}
