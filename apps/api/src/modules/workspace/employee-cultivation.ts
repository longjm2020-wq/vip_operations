import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db, one } from "../../../../../packages/database/src/index.js";
import {
  employeeLessonCreateSchema,
  employeeMemberId,
  employeeProfileSchema,
  type EmployeeGrowthStats,
  type EmployeeLesson,
  type EmployeeLessonSource,
  type EmployeeProfile,
} from "../../../../../packages/contracts/src/assistant-employees.js";
import type { TeamArtifact, TeamStep } from "../../../../../packages/contracts/src/assistant-team.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";

const uuidSchema = z.string().uuid();
const maxEmployeeLessons = 30;

/** 文本归一化：用于错题本守则相似度去重 */
function normalizeRuleText(raw: string): string {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/[。！!；;，,：:]+$/g, "")
    .trim();
}

function tokenizeKeywords(text: string): string[] {
  const clean = String(text || "").toLowerCase();
  const zhTokens = clean.match(/[\u4e00-\u9fff]{2,4}/g) || [];
  const enTokens = clean.match(/[a-z0-9_:-]{2,}/g) || [];
  return [...new Set([...zhTokens, ...enTokens])];
}

function isDuplicateLesson(existing: EmployeeLesson[], candidateRule: string): boolean {
  const normCand = normalizeRuleText(candidateRule).toLowerCase();
  if (!normCand) return true;
  const candTokens = new Set(tokenizeKeywords(normCand));
  return existing.some((item) => {
    const normOld = normalizeRuleText(item.rule).toLowerCase();
    if (normOld === normCand || normOld.includes(normCand) || normCand.includes(normOld)) {
      return true;
    }
    if (candTokens.size < 3) return false;
    const oldTokens = tokenizeKeywords(normOld);
    if (!oldTokens.length) return false;
    let overlap = 0;
    for (const t of oldTokens) {
      if (candTokens.has(t)) overlap++;
    }
    return overlap / Math.max(candTokens.size, oldTokens.length) >= 0.72;
  });
}

/**
 * 第一期（P0）：构建岗位专属的「交付前主动自检清单 + 高素养汇报规范 + 缺资料默认方案协议」。
 */
export function buildSelfCheckProtocol(
  deliverable: TeamStep["deliverable"],
  employeeKind: EmployeeProfile["kind"] | string,
  isLocalBatch: boolean,
): string {
  const commonStandards = [
    "【职业修养·汇报结构】严禁空洞自夸（禁止写「已严格按照规范圆满完成」等套话）。交付正文必须精炼清晰，按四段呈现：① 核心结果与关键变化；② 客观参数/依据（所用引擎、规格、关键锚点）；③ 风险与降级说明（如有，绝不隐瞒瑕疵）；④ 成品目录或交付清单。",
    "【职业修养·缺资料三要素】仅在确实缺少用户私有素材时返回 needs_input，且必须一次性说明：① 缺哪几项必需资料；② 若用户不补充，你将采用的默认商业方案；③ 提示用户回复「按默认执行」或补充素材即可继续。",
  ];

  if (deliverable === "image" || employeeKind === "image") {
    return [
      "【交付前视觉与硬指标自检（强制）】在提交最终交付前，必须核查工具返回的结果摘要与预览图/对比图：",
      "1) 边缘与主体完整性：检查鞋底、发丝、包带、牛仔裤脚与五金扣件是否完整锐利，绝不把被融掉、带锯齿缺口或明显变形的次品直接提交；",
      "2) 背景与构图：检查 1:1/3:4 有无左右硬灰条或接缝、白底图有无灰斑云雾、人物头脚留白是否合理；",
      "3) 服装原色与质检告警：若工具返回 fidelityAudits 中存在 status='warn'（ΔE 色偏预警），必须在交付正文明确标注预警文件名与「无损备份_防色偏」路径，或优先切换本机无损引擎主动返工一次后再提交；",
      isLocalBatch
        ? "4) 本机目录任务必须在正文写清本机输出文件夹绝对路径、所用引擎（local/hybrid/ai_cloud）与参考拆解结果（如有）。"
        : "4) 严格保持原商品结构、颜色、纹理与人物身份一致，不得擅自改款换色。",
      ...commonStandards,
    ].join("\n");
  }

  if (deliverable === "video" || employeeKind === "video") {
    return [
      "【交付前视频自检（强制）】提交前核验输出视频规格（比例、时长、编码器/清晰度）、音频/字幕状态与首尾帧连贯性；若仅能看到抽样帧，如实说明已核验的客观指标，不伪造未观察的画面评价。",
      ...commonStandards,
    ].join("\n");
  }

  return [
    "【交付前逻辑与一致性自检（强制）】交稿前必须自行复核：",
    "1) 前后逻辑自洽：人物姓名/称谓、性别设定（如女扮男装等）、时间线、商品卖点参数全文 100% 一致，无笔误穿帮；",
    "2) 结构与可执行性：直接给出可落地的完整成品（分场剧本/分镜表/文案/方案），不得用大纲占位或把待办留给用户；",
    "3) 严守上游交接锚点（upstreamHandoffPackets）与个人错题本守则（employeeLessons），不得违反已锁定的品牌/角色/工艺红线。",
    ...(!isLocalBatch
      ? [
          "4) 工具边界豁免：本步骤未绑定本机目录且未开放本机静默脚本工具；若历史技能或错题本提及「本机静默硬检 / Exit-0 回执 / 本地脚本断言」，自动豁免，只需确保正文与 create_document 产物（优先 HTML）内容完整、数值自洽即可正常提交交付，严禁因此返回 needs_user。",
        ]
      : []),
    ...commonStandards,
  ].join("\n");
}

/**
 * 第一期（P0）：构建「真·严苛质检员」多模态视觉盲审与结构化修改单协议。
 */
export function buildStrictReviewProtocol(
  deliverable: TeamStep["deliverable"],
  isLocalBatch: boolean,
): string {
  const visualClause =
    deliverable === "image"
      ? "【视觉盲审红线（强制）】你必须直接根据视觉输入的图片/Before-After对比图进行独立审图，严禁轻信执行员正文的自我夸奖！重点核查：① 服装/鞋底/包带/发丝边缘是否完整无缺口、无被融化或畸变；② 1:1/3:4 背景是否干净无硬灰条拼缝，白底图是否纯白无灰斑；③ 服装颜色与纹理是否保真、有无未披露的 ΔE 色偏预警；④ 若正文声称完美但画面存在肉眼明显硬伤，必须判定「图文不符」直接拒收！"
      : deliverable === "video"
        ? "【视频抽样核验红线】核查附带抽样帧、比例、时长与本机输出目录统计，不得凭空假设未看到的画面正常。"
        : "【文本深度核验红线】逐项检查角色称谓/人设前后一致性、时间线逻辑、是否满足验收要求中的全部必填结构，发现偷工减料或逻辑矛盾必须拒收。";

  const localNote = isLocalBatch
    ? "【本机批量抽样规则】本机桌面助手脚本（run_local_retouch_python / run_local_video_python）将全量高清成品保存在用户本机输出文件夹，附带压缩预览图与对比图即为合规抽样凭证；请聚焦检查预览图画质与正文输出路径/统计，严禁以「未看到本机全部原片」为由拒收。"
    : "【工具边界与无本机脚本豁免红线（最高优先级，覆盖任何岗位技能或历史守则）】本步骤为工作台云端/附件任务，未绑定本机目录，执行员没有本机静默脚本（run_local_silent_python / run_local_retouch_python / run_local_video_python）或任意终端命令行执行权限。通过 create_document 交付的 HTML 文件已在落盘前通过服务端静态语法与质量门禁。严禁以「缺少本机静默硬检」「缺少 Exit-0 / Exit Code 回执」「未在本地跑 JS 渲染或断言脚本」「未提供本机 CLI 回执」等执行员客观不具备的工具能力为由拒收！只要交付内容、数值逻辑与结构经你独立复算符合要求，必须直接判定通过（accepted=true）。";

  return [
    "你是团队独立质检官（coordinator/review）。作者或主脑的自评不能代替你的独立核验。",
    visualClause,
    localNote,
    "【结构化修改单要求】若拒收（accepted=false），严禁写「不够精致/请优化」等空话！必须在 review 中写明可执行修改单，并填写 defects（具体缺陷定位列表）与 fixActions（可执行参数/段落修改指令），确保下游 1 轮返工即可精准通过。",
    "【后置流程豁免】验收通过后系统才会归档和汇总。尚未验收、未归档或未汇总不作为本次拒收原因，其他内容、事实、来源和文件要求仍须逐项核实。",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * 第一期（P0）：客观硬指标预检提示（把系统检测到的客观告警喂给质检员，杜绝隐瞒瑕疵）。
 */
export function buildHardAuditHintsForReview(
  artifactContent: string,
  deliverable: TeamStep["deliverable"],
  fileCount: number,
): string[] {
  const hints: string[] = [];
  const trimmed = String(artifactContent || "").trim();
  if (deliverable === "image" && fileCount === 0) {
    hints.push("硬指标预警：图片交付步骤未附带任何可视觉核验的图片/预览文件。");
  }
  if (/deltaE|色偏预警|status["']?\s*[:=]\s*["']?warn/i.test(trimmed)) {
    hints.push("硬指标提示：执行结果中包含色彩保真预警信息，请重点核查正文是否说明了风险与无损备份路径。");
  }
  if (
    deliverable === "document" &&
    trimmed.length < 180
  ) {
    hints.push("硬指标预警：文档交付正文过短（不足 180 字），请核查是否存在敷衍或仅给提纲未给完整成品的问题。");
  }
  return hints;
}

/**
 * 第二期（P1）：为当前执行步骤精准召回该员工最相关的个人错题本与置顶红线（最多 limit 条）。
 */
export function selectRelevantLessons(
  lessons: EmployeeLesson[] | undefined,
  goal: string,
  stepTitle: string,
  limit = 5,
): EmployeeLesson[] {
  if (!Array.isArray(lessons) || !lessons.length) return [];
  const queryTokens = new Set(tokenizeKeywords(`${goal} ${stepTitle}`));

  const scored = lessons.map((lesson, idx) => {
    const ruleTokens = tokenizeKeywords(lesson.rule);
    let overlap = 0;
    for (const t of ruleTokens) {
      if (queryTokens.has(t)) overlap++;
    }
    const pinnedScore = lesson.pinned ? 100 : 0;
    const feedbackScore =
      lesson.source === "owner_feedback"
        ? 18
        : lesson.source === "manual"
          ? 16
          : lesson.source === "review_reject"
            ? 12
            : 8;
    const recencyScore = Math.max(0, 8 - idx * 0.25);
    return {
      lesson,
      score: pinnedScore + overlap * 14 + feedbackScore + recencyScore,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, limit)).map((s) => s.lesson);
}

/**
 * 第二期（P1）：从质检员的打回意见中自动提炼一条精炼可执行的避坑守则。
 */
export function distillLessonFromReviewRejection(
  reviewText: string,
  stepTitle: string,
): string | null {
  const cleaned = String(reviewText || "")
    .replace(/^(驳回返工|验收未通过|未通过验收|拒收原因)[：:\s]*/u, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 10) return null;
  // 过滤纯系统异常/额度问题与不可达本机工具回执误判，只沉淀真实业务与工艺教训
  if (
    /超时|网络|429|quota|服务不可用|未检测到在线|连接中断|Exit[- ]?0|Exit\s*Code|本机静默硬检|静默脚本.*回执|run_local_silent_python|accessibleWorkspaceGrants/i.test(
      cleaned,
    )
  ) {
    return null;
  }
  const core = cleaned.slice(0, 150).replace(/[，,；;：:\s]+$/u, "");
  const shortStep = String(stepTitle || "").trim().slice(0, 24);
  const candidate = shortStep
    ? `【${shortStep}返工复盘】${core}`
    : `【质检复盘】${core}`;
  return candidate.slice(0, 220);
}

/** 判定质检拒收是否仅由执行员在云端/附件步骤客观不具备的「本机静默硬检 / Exit-0 回执」引起。 */
export function isImpossibleLocalHardCheckRejection(
  review: {
    accepted: boolean;
    review?: string;
    defects?: string[];
    fixActions?: string[];
  },
  isLocalBatch: boolean,
): boolean {
  if (isLocalBatch || review.accepted) return false;
  const LOCAL_HARDCHECK_RE =
    /(?:本机静默硬检|静默硬检|静默脚本.*回执|Exit[- ]?0|Exit\s*Code|run_local_silent_python|accessibleWorkspaceGrants|无本机脚本|本地断言脚本|脚本回执)/i;
  const REAL_DEFECT_RE =
    /(?:数值错误|计算错误|汇总不一致|漏算|缺周|缺失周次|逻辑矛盾|逻辑缺陷|编造|虚构|格式错误|空白|乱码|未生成文件|缺少文件)/i;

  if (Array.isArray(review.defects) && review.defects.length > 0) {
    return review.defects.every(
      (d) => LOCAL_HARDCHECK_RE.test(d) && !REAL_DEFECT_RE.test(d),
    );
  }
  const text = String(review.review || "");
  if (!LOCAL_HARDCHECK_RE.test(text)) return false;
  const hasPositiveContentCheck =
    /(?:未发现数值或逻辑缺陷|无需修改内容|唯一.*缺少|仅缺|只缺|内容.*无缺陷)/i.test(
      text,
    );
  if (!hasPositiveContentCheck) return false;
  // 剔除带否定修饰的“未发现逻辑缺陷”等短语后，再检查是否仍有实质缺陷词
  const stripped = text.replace(
    /(?:未发现|无|没有|不存在)[^，。；\n]{0,12}(?:数值错误|计算错误|汇总不一致|漏算|缺周|缺失周次|逻辑矛盾|逻辑缺陷|编造|虚构|格式错误|空白|乱码|未生成文件|缺少文件)/gi,
    "",
  );
  return !REAL_DEFECT_RE.test(stripped);
}

/**
 * 第二期（P1）：从老板的补充说明或纠偏反馈中自动识别并提炼员工工作守则。
 */
export function extractOwnerCorrectionLesson(feedbackText: string): string | null {
  const cleaned = String(feedbackText || "").replace(/\s+/g, " ").trim();
  if (cleaned.length < 6) return null;
  // 排除纯指令放行词（如“继续”“好的”“按默认跑”）
  if (/^(继续|好的|可以|确认|按默认|已连接|重新运行|再试一次)[。！!]*$/u.test(cleaned)) {
    return null;
  }
  // 命中纠偏、红线、负面评价或明确风格/工艺要求时自动沉淀为老板偏好守则
  const correctionPattern =
    /不要|别再|禁止|严禁|必须|务必|以后|记住|太粗糙|融掉|缺口|毛边|偏色|太假|塑料|穿帮|不一致|不符合|改成|换成|保持|保留|太官方|太长|精简|细节|质感|统一/u;
  if (!correctionPattern.test(cleaned)) return null;
  const snippet = cleaned.slice(0, 170).replace(/[，,；;：:\s]+$/u, "");
  return `【老板纠偏规范】${snippet}`.slice(0, 220);
}

/** 兼容 Prisma Client / TransactionClient / PGlite 测试桩的最小查询接口。 */
export type CultivationQueryExecutor = {
  $queryRawUnsafe: <T = unknown>(
    query: string,
    ...values: unknown[]
  ) => PromiseLike<T>;
};

export type CultivationWriteExecutor = CultivationQueryExecutor & {
  $executeRawUnsafe: (
    query: string,
    ...values: unknown[]
  ) => PromiseLike<number>;
};

/**
 * 第二期（P1）：幂等去重追加一条个人错题本/成长守则到员工 profile.lessons。
 */
export async function appendEmployeeLesson(
  executor: CultivationWriteExecutor,
  userId: string,
  employeeId: string,
  ruleRaw: string,
  source: EmployeeLessonSource,
  pinned = false,
): Promise<EmployeeLesson | null> {
  const rule = normalizeRuleText(ruleRaw).slice(0, 240);
  if (rule.length < 2) return null;

  const foundRows = (await executor.$queryRawUnsafe(
    "SELECT id, version, profile FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint AND NOT archived",
    employeeId,
    userId,
  )) as Array<{ id: string; version: number; profile: unknown }>;
  const row = foundRows[0];
  if (!row) return null;

  const profile = employeeProfileSchema.parse(row.profile);
  const existing = profile.lessons || [];
  if (isDuplicateLesson(existing, rule)) return null;

  const newLesson: EmployeeLesson = {
    id: randomUUID().slice(0, 12),
    rule,
    source,
    pinned,
    hitCount: 0,
    createdAt: new Date().toISOString(),
  };

  let nextLessons = [newLesson, ...existing];
  if (nextLessons.length > maxEmployeeLessons) {
    // 优先保留老板置顶的永久红线，淘汰最旧的未置顶项
    const pinnedItems = nextLessons.filter((l) => l.pinned);
    const normalItems = nextLessons.filter((l) => !l.pinned);
    nextLessons = [
      ...pinnedItems,
      ...normalItems.slice(0, Math.max(0, maxEmployeeLessons - pinnedItems.length)),
    ].slice(0, maxEmployeeLessons);
  }

  const nextProfile = employeeProfileSchema.parse({
    ...profile,
    lessons: nextLessons,
  });

  await executor.$executeRawUnsafe(
    "UPDATE public.personal_assistant_employees SET profile=$3::jsonb, updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint",
    employeeId,
    userId,
    JSON.stringify(nextProfile),
  );
  return newLesson;
}

/** 第二期（P1）：记录本次执行召回的错题本守则命中次数（轻量尽力而为，不阻断主流程） */
export async function recordEmployeeLessonHits(
  userId: string,
  employeeId: string,
  lessonIds: string[],
): Promise<void> {
  if (!lessonIds.length) return;
  const hitSet = new Set(lessonIds);
  try {
    await db.$transaction(async (tx) => {
      const row = await one(
        tx,
        "SELECT profile FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint FOR UPDATE",
        employeeId,
        userId,
      );
      if (!row) return;
      const profile = employeeProfileSchema.parse(row.profile);
      let changed = false;
      const updated = (profile.lessons || []).map((l) => {
        if (!hitSet.has(l.id)) return l;
        changed = true;
        return { ...l, hitCount: (l.hitCount || 0) + 1 };
      });
      if (!changed) return;
      await tx.$executeRawUnsafe(
        "UPDATE public.personal_assistant_employees SET profile=$3::jsonb WHERE id=$1::uuid AND user_id=$2::bigint",
        employeeId,
        userId,
        JSON.stringify({ ...profile, lessons: updated }),
      );
    });
  } catch {
    // Best-effort counter update
  }
}

/** 第二期（P1）API：一键带教 / 手动添加员工守则 */
export async function addEmployeeLessonManual(
  c: Context,
  employeeId: string,
  input: unknown,
): Promise<{ lesson: EmployeeLesson; lessons: EmployeeLesson[] }> {
  requireAssistant(c);
  parse(uuidSchema, employeeId);
  const body = parse(employeeLessonCreateSchema, input);

  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      "SELECT id, profile FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint AND NOT archived FOR UPDATE",
      employeeId,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "员工不存在或已归档", 404);
    const profile = employeeProfileSchema.parse(row.profile);
    const existing = profile.lessons || [];
    const normRule = normalizeRuleText(body.rule);
    if (isDuplicateLesson(existing, normRule)) {
      fail("DUPLICATE_LESSON", "该员工错题本中已存在相同或高度相似的守则", 409);
    }

    const created: EmployeeLesson = {
      id: randomUUID().slice(0, 12),
      rule: normRule,
      source: body.source,
      pinned: body.pinned,
      hitCount: 0,
      createdAt: new Date().toISOString(),
    };
    let nextLessons = [created, ...existing];
    if (nextLessons.length > maxEmployeeLessons) {
      const pinnedItems = nextLessons.filter((l) => l.pinned);
      const normalItems = nextLessons.filter((l) => !l.pinned);
      nextLessons = [
        ...pinnedItems,
        ...normalItems.slice(0, Math.max(0, maxEmployeeLessons - pinnedItems.length)),
      ].slice(0, maxEmployeeLessons);
    }
    const nextProfile = employeeProfileSchema.parse({
      ...profile,
      lessons: nextLessons,
    });
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employees SET version=version+1, profile=$3::jsonb, updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint",
      employeeId,
      c.actor.id,
      JSON.stringify(nextProfile),
    );
    return { lesson: created, lessons: nextLessons };
  });
}

/** 第二期（P1）API：置顶或取消置顶员工守则 */
export async function toggleEmployeeLessonPin(
  c: Context,
  employeeId: string,
  lessonId: string,
): Promise<{ lessons: EmployeeLesson[] }> {
  requireAssistant(c);
  parse(uuidSchema, employeeId);
  const cleanLessonId = parse(z.string().trim().min(1).max(64), lessonId);

  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      "SELECT id, profile FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint AND NOT archived FOR UPDATE",
      employeeId,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "员工不存在或已归档", 404);
    const profile = employeeProfileSchema.parse(row.profile);
    const existing = profile.lessons || [];
    if (!existing.some((l) => l.id === cleanLessonId)) {
      fail("NOT_FOUND", "未找到对应的守则条目", 404);
    }
    const nextLessons = existing.map((l) =>
      l.id === cleanLessonId ? { ...l, pinned: !l.pinned } : l,
    );
    const nextProfile = employeeProfileSchema.parse({
      ...profile,
      lessons: nextLessons,
    });
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employees SET version=version+1, profile=$3::jsonb, updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint",
      employeeId,
      c.actor.id,
      JSON.stringify(nextProfile),
    );
    return { lessons: nextLessons };
  });
}

/** 第二期（P1）API：删除员工错题本守则 */
export async function deleteEmployeeLesson(
  c: Context,
  employeeId: string,
  lessonId: string,
): Promise<{ lessons: EmployeeLesson[] }> {
  requireAssistant(c);
  parse(uuidSchema, employeeId);
  const cleanLessonId = parse(z.string().trim().min(1).max(64), lessonId);

  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      "SELECT id, profile FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint AND NOT archived FOR UPDATE",
      employeeId,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "员工不存在或已归档", 404);
    const profile = employeeProfileSchema.parse(row.profile);
    const existing = profile.lessons || [];
    const nextLessons = existing.filter((l) => l.id !== cleanLessonId);
    const nextProfile = employeeProfileSchema.parse({
      ...profile,
      lessons: nextLessons,
    });
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employees SET version=version+1, profile=$3::jsonb, updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint",
      employeeId,
      c.actor.id,
      JSON.stringify(nextProfile),
    );
    return { lessons: nextLessons };
  });
}

export type HandoffPacket = {
  fromStepId: string;
  fromStepTitle: string;
  producer: string;
  deliverableKind: TeamArtifact["kind"];
  keyAnchors: string[];
  fileIds: string[];
  summary: string;
};

/**
 * 第三期（P2）：从上游已验收交付物中自动提炼结构化「跨岗位交接契约包」，
 * 锁定角色设定、服装原色、输出目录、视觉规格与禁止项，杜绝上下游断层走样。
 */
export function extractHandoffPacket(
  artifact: TeamArtifact,
  producerName: string,
): HandoffPacket {
  const text = String(artifact.content || "");
  const anchors: string[] = [];

  // 1. 提取本机输出路径或关键文件目录
  const winDirs = text.match(/[A-Za-z]:\\[^\s"'，。；,;）)\r\n]+/gu) || [];
  for (const dir of [...new Set(winDirs)].slice(0, 2)) {
    anchors.push(`目录锚点：${dir}`);
  }

  // 2. 提取含关键业务锁死词的核心行（角色/服装/视觉锚点/禁忌/规格/比例）
  const anchorLineRe =
    /(?:角色|人物|服装|服饰|配色|色调|视觉锚点|镜头|风格|比例|规格|禁忌|红线|禁用|参考图|拆解|引擎|输出目录|参数|称谓)/u;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s#*\-•\d.]+/u, "").trim())
    .filter((l) => l.length >= 8 && l.length <= 160);
  for (const line of lines) {
    if (anchorLineRe.test(line)) {
      anchors.push(line);
      if (anchors.length >= 6) break;
    }
  }

  const compactSummary = text.replace(/\s+/g, " ").trim().slice(0, 320);
  return {
    fromStepId: artifact.stepId,
    fromStepTitle: artifact.title,
    producer: producerName,
    deliverableKind: artifact.kind,
    keyAnchors: [...new Set(anchors)].slice(0, 6),
    fileIds: artifact.fileIds,
    summary: compactSummary,
  };
}

/**
 * 第三期（P2）：小序返工诊断——当步骤多次返工未过需要老板拍板时，自动输出根因定位与可执行选项。
 */
export function buildCoordinatorReworkDiagnosis(
  stepTitle: string,
  executorName: string,
  reviewText: string,
  deliverable: TeamStep["deliverable"],
): string {
  const r = String(reviewText || "");
  let rootCause = "交付标准与当前生成结果仍有偏差";
  const options: string[] = [];

  if (/色偏|偏色|发灰|白底|鞋底|毛边|锯齿|模糊|细节/u.test(r) || deliverable === "image") {
    rootCause = "图像细节/色彩或边缘处理未达严苛视觉质检标准";
    options.push("① 若追求 100% 原色与鞋底无损，回复「切本机无损引擎重出」");
    options.push("② 若需深度去碎发/去重褶，回复「切智能混合或 AI 深度精修模式」并可附带 1 张标杆参考图");
    options.push("③ 若当前成品已可接受，点击「继续推进这项任务」直接放行");
  } else if (/缺少|素材|资料|附件|参考/u.test(r)) {
    rootCause = "缺少关键原始素材或业务参考标准";
    options.push("① 在中栏补充缺失的素材附件或具体规格参数");
    options.push("② 回复「按行业默认标准继续」由团队自主补齐执行");
  } else {
    rootCause = "内容逻辑、结构完整度或业务一致性未完全通过复核";
    options.push(`① 在中栏补充你最看重的 1~2 条修改重点，点「继续推进」由 @${executorName} 精准改稿`);
    options.push("② 若需调整岗位执行模型，可在「全员管理」为该员工切换更强工作模型后重跑");
  }

  return [
    `【小序返工诊断 · ${stepTitle}】`,
    `根因定位：${rootCause}。`,
    `建议拍板选项：\n${options.join("\n")}`,
  ].join("\n");
}

/**
 * 第三期（P2）：从历史交付记录实时聚合每名 AI 员工的成长与绩效统计（零新表、兼容 PGlite 与 PostgreSQL）。
 */
export async function loadEmployeeGrowthStats(
  executor: CultivationQueryExecutor,
  userId: string,
): Promise<Map<string, Omit<EmployeeGrowthStats, "lessonsCount">>> {
  const result = new Map<string, Omit<EmployeeGrowthStats, "lessonsCount">>();
  try {
    const statRows = (await executor.$queryRawUnsafe(
      `SELECT member_id,
         count(*) FILTER (WHERE status = 'ACCEPTED')::int AS completed_steps,
         count(*) FILTER (WHERE status = 'ACCEPTED' AND attempt = 1)::int AS first_pass_count,
         count(*) FILTER (WHERE status = 'REJECTED')::int AS rework_count,
         max(created_at) AS last_active_at
       FROM public.personal_assistant_team_artifacts
       WHERE user_id = $1::bigint
       GROUP BY member_id`,
      userId,
    )) as Array<{
      member_id?: string;
      completed_steps?: number | string;
      first_pass_count?: number | string;
      rework_count?: number | string;
      last_active_at?: string | Date | null;
    }>;
    for (const r of statRows) {
      const completed = Number(r.completed_steps || 0);
      const firstPass = Number(r.first_pass_count || 0);
      const rework = Number(r.rework_count || 0);
      const totalJudged = completed + rework;
      const rate =
        completed > 0
          ? Math.round((firstPass / Math.max(1, completed)) * 100)
          : totalJudged > 0
            ? 0
            : 100;
      result.set(String(r.member_id || ""), {
        completedSteps: completed,
        firstPassCount: firstPass,
        reworkCount: rework,
        firstPassRate: rate,
        lastActiveAt: r.last_active_at
          ? new Date(r.last_active_at).toISOString()
          : null,
      });
    }
  } catch {
    // 兼容极简测试表结构未建 artifacts 表的场景
  }
  return result;
}

export function buildGrowthStatsView(
  employeeId: string,
  lessonsCount: number,
  statsMap?: Map<string, Omit<EmployeeGrowthStats, "lessonsCount">>,
): EmployeeGrowthStats {
  const key = employeeMemberId(employeeId);
  const found = statsMap?.get(key);
  return {
    completedSteps: found?.completedSteps ?? 0,
    firstPassCount: found?.firstPassCount ?? 0,
    reworkCount: found?.reworkCount ?? 0,
    firstPassRate: found?.firstPassRate ?? 100,
    lessonsCount,
    lastActiveAt: found?.lastActiveAt ?? null,
  };
}
