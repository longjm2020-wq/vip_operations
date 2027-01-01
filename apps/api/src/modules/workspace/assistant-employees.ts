import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import { canonical, fail, hash, parse, type Context } from "../../core.js";
import {
  employeeMemberId,
  isRetouchPreset,
  employeeInspectionGoal,
  employeeBatchPrefix,
  supportsSampleRetouch,
  employeeProfileSchema,
  employeeSaveSchema,
  employeeTaskContinueSchema,
  employeeTaskCreateSchema,
  employeeTaskSupplementSchema,
  maxEmployees,
  maxEmployeesPerTask,
  maxOpenEmployeeTasks,
  recentClosedEmployeeTasks,
  type Employee,
  type EmployeeCatalog,
  type EmployeeDirectory,
  type EmployeeReviewMode,
  type EmployeeTask,
  type EmployeeTaskContext,
  type EmployeeProfile,
} from "../../../../../packages/contracts/src/assistant-employees.js";
import {
  defaultTaskGroupName,
  defaultTeamSettings,
  type TeamMember,
  type TeamSettings,
  type TeamStep,
} from "../../../../../packages/contracts/src/assistant-team.js";
import { requireAssistant } from "./assistant-memory.js";
import { attachGoalRound, assertGoalResumable, type GoalDispatch } from "./goal-budget.js";
import { agentFileView, ownedAgentFiles } from "./agent-files.js";
import {
  cancelTeamRun,
  readTeamRun,
  runView,
  teamServiceReady,
} from "./assistant-team.js";
import { readTeamModelCatalog } from "./team-models.js";
import { publicTeamVideoCatalog } from "./team-video.js";
import {
  provisionMissingEmployeesForGoal,
  shouldEscalateDirectTaskToTeam,
} from "./employee-auto-recruit.js";
import {
  appendEmployeeLesson,
  buildGrowthStatsView,
  extractOwnerCorrectionLesson,
  loadEmployeeGrowthStats,
} from "./employee-cultivation.js";
import {
  buildCostStatsView,
  loadEmployeeCostStats,
} from "./token-actuary.js";

const uuid = z.string().uuid();
const active = "('QUEUED','PLANNING','RUNNING','REVIEWING')";
function employeeInputStatus(row: Row) {
  if (
    row.status !== "NEEDS_USER" ||
    row.state?.phase !== "awaiting_input" ||
    !row.state.inputRequestId
  )
    return {};
  return row.model_calls < row.max_model_calls
    ? { inputRequestId: row.state.inputRequestId as string }
    : { stage: "本单调用次数已达上限，核对结果后可另行交办" };
}

async function requireQueueSpace(tx: Tx, userId: string) {
  const count = await one(
    tx,
    `SELECT count(*)::int AS n FROM public.personal_assistant_employee_tasks t JOIN public.personal_assistant_team_runs r ON r.id=t.run_id
    WHERE t.user_id=$1::bigint AND r.status IN ${active}`,
    userId,
  );
  if (count!.n >= maxOpenEmployeeTasks)
    fail(
      "EMPLOYEE_QUEUE_FULL",
      `已有${maxOpenEmployeeTasks}个未结束员工任务，请先完成或停止部分任务`,
      409,
    );
}
const profileView = (
  row: Row,
  growthMap?: Awaited<ReturnType<typeof loadEmployeeGrowthStats>>,
  costMap?: Awaited<ReturnType<typeof loadEmployeeCostStats>>,
): Employee => {
  const parsed = employeeProfileSchema.parse(row.profile);
  return {
    ...parsed,
    id: row.id,
    version: row.version,
    archived: row.archived,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    activeTasks: Number(row.active_tasks || 0),
    queuedTasks: Number(row.queued_tasks || 0),
    growthStats: buildGrowthStatsView(
      row.id,
      parsed.lessons?.length || 0,
      growthMap,
    ),
    costStats: buildCostStatsView(row.id, costMap || new Map()),
  };
};
async function employeeTaskCounts(tx: Tx, userId: string) {
  const counts = await rows(
    tx,
    `SELECT member.id,
      count(*) FILTER (WHERE r.status<>'QUEUED')::int AS active_tasks,
      count(*) FILTER (WHERE r.status='QUEUED')::int AS queued_tasks
    FROM public.personal_assistant_employee_tasks t
    JOIN public.personal_assistant_team_runs r ON r.id=t.run_id AND r.user_id=t.user_id
    CROSS JOIN LATERAL unnest(t.employee_ids) AS member(id)
    WHERE t.user_id=$1::bigint AND r.status IN ${active}
    GROUP BY member.id`,
    userId,
  );
  return new Map(counts.map((row) => [row.id as string, row]));
}

export async function listEmployees(c: Context): Promise<EmployeeDirectory> {
  requireAssistant(c);
  const [found, counts, growthMap, costMap] = await Promise.all([
    rows(
      db,
      "SELECT * FROM public.personal_assistant_employees WHERE user_id=$1::bigint ORDER BY created_at,id",
      c.actor.id,
    ),
    employeeTaskCounts(db, c.actor.id),
    loadEmployeeGrowthStats(db, c.actor.id),
    loadEmployeeCostStats(db, c.actor.id, 30),
  ]);
  return {
    employees: found.map((row) =>
      profileView({ ...row, ...counts.get(row.id) }, growthMap, costMap),
    ),
    maxEmployees,
  };
}

const dispatchKindPatterns: Record<
  Exclude<EmployeeProfile["kind"], "review" | "custom">,
  RegExp
> = {
  image:
    /修图|精修|抠图|白底|主图|详情图|去褶|调色|换背景|美化|p图|生图|出图|海报|视觉|摄影|这组图|商品图|照片|原图|封面|配图|分镜图|关键帧|渲染|制图|设计|构图|排版|image|photo|retouch/i,
  video:
    /视频|剪辑|剪片|混剪|成片|短视频|短片|宣传片|广告片|大片|演示片|产品片|片子|动画|动态|分镜|运镜|转场|口播|配音|字幕|9:16|16:9|画面|\d+\s*秒|tvc|promo|mv|vlog|reel|film|movie|video|clip|ffmpeg/i,
  writing:
    /文案|策划|创意|企划|宣传|推广|标题|卖点|种草|小红书|抖音文案|话术|方案|总结|报告|稿件|剧本|脚本|台词|旁白|解说|大纲|提纲|规划|推文|描述|详情文案|编写|撰写|创作|故事|article|copy|write|script|plan/i,
  research:
    /调研|竞品|趋势|资料|行业|对比|情报|热点|分析|数据|市场|研究|复盘|盘点|洞察|拆解|评测|评估|search|research/i,
};

const customRoleSuffixRe = /(?:师|员|官|助手|专员|专家|总监|经理|顾问|管家)$/u;
const customInstructionStopWords = new Set([
  "工作",
  "负责",
  "协助",
  "处理",
  "完成",
  "进行",
  "用户",
  "任务",
  "内容",
  "支持",
  "提供",
  "可以",
  "需要",
  "按照",
  "要求",
  "标准",
  "质量",
  "生成",
  "输出",
  "文件",
  "图片",
  "视频",
  "文案",
  "资料",
  "信息",
  "产品",
  "功能",
  "过程",
  "执行",
  "视觉",
  "规范",
  "手册",
  "技能",
  "制作",
  "批量",
  "素材",
  "验收",
  "电商",
  "服装",
  "本机",
  "目录",
  "商品",
  "细节",
  "保真",
  "预览",
  "品牌",
  "优化",
  "方案",
  "设计",
  "创作",
  "拍摄",
  "画面",
  "效果",
  "风格",
  "专业",
  "管理",
]);

/** 零 Token 本地预筛：按任务描述、点名与附件 MIME 精准挑选必需员工，取消无关岗位默认陪跑，并按质检模式决定是否入群质检员。 */
export function selectDispatchEmployeesForGoal(
  eligible: Row[],
  goal: string,
  attachmentMimes: string[],
  counts: Map<string, Row>,
  options?: { reviewMode?: EmployeeReviewMode },
): Row[] {
  const reviewMode: EmployeeReviewMode = options?.reviewMode ?? "strict";
  if (reviewMode === "strict" && eligible.length <= 4) return eligible;
  const load = (id: string) => {
    const count = counts.get(id);
    return count ? count.active_tasks + count.queued_tasks : 0;
  };
  const lowerGoal = String(goal || "").toLowerCase();
  const hasImageAttachment = attachmentMimes.some((m) => m.startsWith("image/"));
  const hasVideoAttachment = attachmentMimes.some((m) => m.startsWith("video/"));
  const hasDocAttachment = attachmentMimes.some(
    (m) => !m.startsWith("image/") && !m.startsWith("video/"),
  );

  const reviewers = eligible
    .filter((row) => row.profile.kind === "review")
    .sort(
      (a, b) =>
        load(a.id) - load(b.id) ||
        (b.profile.priority ?? 5) - (a.profile.priority ?? 5),
    );
  const workers = eligible.filter((row) => row.profile.kind !== "review");

  const scoredWorkers = workers
    .map((row) => {
      const profile = row.profile as EmployeeProfile;
      let score = 0;
      const lowerName = profile.name.trim().toLowerCase();
      if (lowerName && lowerGoal.includes(lowerName)) {
        score += 40;
      }
      if (profile.kind === "image") {
        if (dispatchKindPatterns.image.test(goal)) score += 22;
        if (hasImageAttachment) score += 10;
      } else if (profile.kind === "video") {
        if (dispatchKindPatterns.video.test(goal)) score += 22;
        if (hasVideoAttachment) score += 26;
      } else if (profile.kind === "writing") {
        if (dispatchKindPatterns.writing.test(goal)) score += 22;
        if (hasDocAttachment) score += 10;
      } else if (profile.kind === "research") {
        if (dispatchKindPatterns.research.test(goal)) score += 22;
        if (hasDocAttachment) score += 10;
      } else {
        const stem = lowerName.replace(customRoleSuffixRe, "");
        if (stem.length >= 2 && lowerGoal.includes(stem)) {
          score += 30;
        }
        const hanChunks =
          String(profile.instructions || "").match(/\p{Script=Han}{2,}/gu) ||
          [];
        const twoCharWords = new Set<string>();
        for (const chunk of hanChunks) {
          for (let i = 0; i <= chunk.length - 2; i += 1) {
            const word = chunk.slice(i, i + 2);
            if (!customInstructionStopWords.has(word)) {
              twoCharWords.add(word);
            }
          }
        }
        let overlap = 0;
        for (const w of twoCharWords) {
          if (goal.includes(w)) overlap += 8;
        }
        // 至少命中 2 个非停用双字词才计分，避免单个泛词误拉无关 custom 岗位
        if (overlap >= 16) {
          score += Math.min(24, overlap);
        }
      }
      return { row, score, load: load(row.id) };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.load - b.load ||
        (b.row.profile.priority ?? 5) - (a.row.profile.priority ?? 5),
    );

  const workerLimit = Math.max(
    1,
    maxEmployeesPerTask - (reviewers.length ? 1 : 0),
  );
  const coreWorkerKinds: EmployeeProfile["kind"][] = [
    "image",
    "video",
    "writing",
    "research",
  ];
  const coreFallbackWorkers = coreWorkerKinds
    .map((kind) =>
      [...scoredWorkers]
        .filter((item) => item.row.profile.kind === kind)
        .sort(
          (a, b) =>
            a.load - b.load ||
            (b.row.profile.priority ?? 5) - (a.row.profile.priority ?? 5),
        )[0],
    )
    .filter((item): item is (typeof scoredWorkers)[number] => Boolean(item));

  const matchedWorkers = scoredWorkers.filter((item) => item.score > 0);
  const explicitNamed = matchedWorkers.filter((item) => item.score >= 40);
  const strongMatched = matchedWorkers.filter((item) => item.score >= 22);
  const autoWorkerCap = Math.min(workerLimit, 3);
  const picked = new Map<string, (typeof scoredWorkers)[number]>();
  const addItem = (
    item: (typeof scoredWorkers)[number],
    cap = workerLimit,
  ) => {
    if (picked.size < cap && !picked.has(item.row.id)) {
      picked.set(item.row.id, item);
    }
  };
  for (const item of explicitNamed) addItem(item);
  if (strongMatched.length > 0) {
    // 明确命中具体工种时只拉相关岗位（默认最多 3 名，显式点名不截断），不再强塞无关核心岗位陪跑
    const targetedCap = Math.max(explicitNamed.length, autoWorkerCap);
    for (const item of strongMatched) {
      const kind = item.row.profile.kind as EmployeeProfile["kind"];
      if (
        kind !== "custom" &&
        [...picked.values()].some((p) => p.row.profile.kind === kind)
      ) {
        continue;
      }
      addItem(item, targetedCap);
    }
    if (hasImageAttachment && picked.size < targetedCap) {
      const matchedImage = matchedWorkers.find(
        (m) => m.row.profile.kind === "image",
      );
      if (matchedImage) addItem(matchedImage, targetedCap);
    }
  } else {
    // 仅当极端口语模糊需求未命中任何明确工种词时，才保底核心职能交由规划模型定编
    for (const fallback of coreFallbackWorkers) {
      const kind = fallback.row.profile.kind;
      if (![...picked.values()].some((p) => p.row.profile.kind === kind)) {
        const bestMatchedForKind = matchedWorkers.find(
          (m) => m.row.profile.kind === kind,
        );
        addItem(bestMatchedForKind || fallback);
      }
    }
    for (const item of matchedWorkers) addItem(item);
  }
  // Making the finished film requires both visual and video tools, even when
  // writing roles scored highest. Script-only requests stay with their authors.
  if (/(?:制作|拍摄|拍一|出一).{0,32}(?:短剧|微电影)|(?:短剧|微电影).{0,16}(?:成片|拍摄制作)/u.test(goal) &&
      !/(?:只写|仅写|不要制作|不需要拍摄|仅需剧本|只要剧本|脚本即可)/u.test(goal)) {
    for (const role of [/编剧|剧本/, /导演/]) {
      const expert = scoredWorkers.find(({ row }) => role.test(row.profile.name));
      if (expert) addItem(expert);
    }
    for (const item of coreFallbackWorkers) {
      if (["image", "video"].includes(item.row.profile.kind) &&
          ![...picked.values()].some((p) => p.row.profile.kind === item.row.profile.kind)) addItem(item);
    }
  }
  if (!picked.size) {
    for (const item of scoredWorkers.slice(0, autoWorkerCap)) {
      addItem(item, autoWorkerCap);
    }
  }
  const chosenWorkers = [...picked.values()].map((item) => item.row);

  const explicitReview = reviewers.length > 0 && /质检|验收|审核/i.test(goal);
  const result =
    (reviewMode === "strict" || explicitReview) && reviewers.length
      ? [reviewers[0], ...chosenWorkers]
      : chosenWorkers;
  return result.slice(0, maxEmployeesPerTask);
}

async function automaticDispatchCandidates(
  tx: Tx,
  userId: string,
  eligible: Row[],
  goal: string,
  attachmentMimes: string[],
  options?: { reviewMode?: EmployeeReviewMode },
) {
  const counts = await employeeTaskCounts(tx, userId);
  return selectDispatchEmployeesForGoal(
    eligible,
    goal,
    attachmentMimes,
    counts,
    options,
  );
}
export async function employeeCatalog(c: Context): Promise<EmployeeCatalog> {
  requireAssistant(c);
  const showChannel = Boolean(c.actor.roleCodes?.includes("SUPER_ADMIN"));
  const [catalog, ready, videoModels] = await Promise.all([
    readTeamModelCatalog({ showChannel, includeAiHubMix: showChannel }),
    teamServiceReady(),
    publicTeamVideoCatalog(c),
  ]);
  return {
    ...catalog,
    ready,
    videoModels,
    notice: ready
      ? "型号来自已配置目录；固定型号不会自动更换。实际可用性以连接验证和本次调用回执为准。"
      : "请先在 AI 模型管理中启用并验证共享创作服务。",
  };
}
async function validateModels(c: Context, profile: EmployeeProfile) {
  const catalog = await employeeCatalog(c);
  for (const [policy, models] of [
    [profile.workModel, catalog.models],
    [profile.imageModel, catalog.imageModels],
    [profile.videoModel, catalog.videoModels || []],
  ] as const) {
    if (policy.modelIds.some((id) => !models.some((model) => model.id === id)))
      fail(
        "EMPLOYEE_MODEL_UNAVAILABLE",
        "所选型号当前不在可用目录中，请刷新模型列表后核对",
        409,
      );
  }
}
export async function saveEmployee(
  c: Context,
  input: unknown,
): Promise<Employee> {
  requireAssistant(c);
  const body = parse(employeeSaveSchema, input);
  await validateModels(c, body.profile);
  const saved = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "assistant-employees:" + c.actor.id,
    );
    const previous = await one(
      tx,
      "SELECT user_id::text,version,archived FROM public.personal_assistant_employees WHERE id=$1::uuid FOR UPDATE",
      body.id,
    );
    if (previous && previous.user_id !== c.actor.id)
      fail("NOT_FOUND", "员工不存在", 404);
    if ((previous?.version || 0) !== body.version)
      fail(
        "VERSION_CONFLICT",
        "员工资料已在其他页面更新，请重新载入后核对",
        409,
      );
    if (!previous) {
      const count = await one(
        tx,
        "SELECT count(*)::int AS n FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND NOT archived",
        c.actor.id,
      );
      if (count!.n >= maxEmployees)
        fail(
          "EMPLOYEE_LIMIT",
          `最多保留${maxEmployees}位在职员工，请先归档暂不用的员工`,
          409,
        );
    }
    return one(
      tx,
      `INSERT INTO public.personal_assistant_employees(id,user_id,profile) VALUES($1::uuid,$2::bigint,$3::jsonb)
      ON CONFLICT(id) DO UPDATE SET profile=EXCLUDED.profile,version=personal_assistant_employees.version+1,updated_at=now() RETURNING *`,
      body.id,
      c.actor.id,
      JSON.stringify(body.profile),
    );
  });
  return profileView(saved!);
}
export async function archiveEmployee(c: Context, id: string, input: unknown) {
  requireAssistant(c);
  parse(uuid, id);
  const body = parse(
    z
      .object({ version: z.number().int().positive(), archived: z.boolean() })
      .strict(),
    input,
  );
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "assistant-employees:" + c.actor.id,
    );
    const employee = await one(
      tx,
      "SELECT * FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint FOR UPDATE",
      id,
      c.actor.id,
    );
    if (!employee) fail("NOT_FOUND", "员工不存在", 404);
    if (employee.version !== body.version)
      fail("VERSION_CONFLICT", "员工资料已变化，请刷新后核对", 409);
    if (body.archived) {
      const busy = await one(
        tx,
        `SELECT t.run_id FROM public.personal_assistant_employee_tasks t JOIN public.personal_assistant_team_runs r ON r.id=t.run_id
        WHERE t.user_id=$1::bigint AND $2::uuid=ANY(t.employee_ids) AND r.status IN ${active} LIMIT 1`,
        c.actor.id,
        id,
      );
      if (busy)
        fail(
          "EMPLOYEE_BUSY",
          "请先完成或停止该员工尚未结束的任务，再归档",
          409,
        );
    } else {
      const count = await one(
        tx,
        "SELECT count(*)::int AS n FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND NOT archived AND id<>$2::uuid",
        c.actor.id,
        id,
      );
      if (count!.n >= maxEmployees)
        fail("EMPLOYEE_LIMIT", `在职员工已达到${maxEmployees}位`, 409);
    }
    const saved = await one(
      tx,
      "UPDATE public.personal_assistant_employees SET archived=$3,version=version+1,updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint RETURNING *",
      id,
      c.actor.id,
      body.archived,
    );
    return profileView(saved!);
  });
}

/** Server-generated snapshots, never a caller-supplied prompt or permission grant. */
export function employeeTeamSettings(
  context: EmployeeTaskContext,
): TeamSettings {
  const defaults = defaultTeamSettings();
  const review =
    context.origin === "dispatch"
      ? context.employees.find((e) => e.profile.kind === "review")
      : undefined;
  const asMember = (
    e: EmployeeTaskContext["employees"][number],
    coordinator = false,
  ): TeamMember => ({
    id: employeeMemberId(e.id),
    name: e.profile.name,
    role: coordinator
      ? "coordinator"
      : (
          {
            image: "designer",
            video: "video",
            writing: "writer",
            research: "researcher",
            review: "custom",
            custom: "custom",
          } as const
        )[e.profile.kind],
    instructions: e.profile.instructions,
    skill: e.profile.skill,
    enabled: true,
    modelMode: e.profile.workModel.mode === "fixed" ? "fixed" : "auto",
    modelId:
      e.profile.workModel.mode === "fixed"
        ? e.profile.workModel.modelIds[0]
        : undefined,
    imageModelId: e.profile.imageModel.modelIds[0],
    videoModelId: e.profile.videoModel.modelIds[0],
  });
  const members = defaults.members
    .filter((m) =>
      ["orchestrator", "coordinator", "librarian"].includes(m.role),
    )
    .map((m) =>
      m.role === "coordinator" && review ? asMember(review, true) : m,
    );
  members.push(
    ...context.employees
      .filter((e) => e.id !== review?.id)
      .map((e) => asMember(e)),
  );
  return {
    ...defaults,
    engine: "native",
    members,
    maxSteps: Math.min(
      12,
      context.origin === "direct"
        ? context.employees[0].profile.maxSteps
        : Math.max(4, context.employees.length * 2),
    ),
    maxRevisions: Math.max(
      ...context.employees.map((e) => e.profile.maxRevisions),
    ),
    concurrency: context.origin === "direct" ? 1 : 4,
  };
}
async function taskMetadata(c: Context, id: string) {
  parse(uuid, id);
  const row = await one(
    db,
    "SELECT * FROM public.personal_assistant_employee_tasks WHERE run_id=$1::uuid AND user_id=$2::bigint",
    id,
    c.actor.id,
  );
  if (!row) fail("NOT_FOUND", "员工任务不存在", 404);
  return row;
}
export async function readEmployeeTask(
  c: Context,
  id: string,
): Promise<EmployeeTask> {
  requireAssistant(c);
  const meta = await taskMetadata(c, id);
  const run = await readTeamRun(c, id, "employee");
  const mediaJobs = await rows(
    db,
    "SELECT id,title,kind,model,status,stage FROM public.personal_assistant_jobs WHERE request_id=$1::uuid AND user_id=$2::bigint ORDER BY created_at LIMIT 72",
    id,
    c.actor.id,
  );
  const stored = await one(
    db,
    "SELECT input,state,status FROM public.personal_assistant_team_runs WHERE id=$1::uuid AND user_id=$2::bigint",
    id,
    c.actor.id,
  );
  const files = await rows(
    db,
    "SELECT id,name,mime,size,source,metadata,created_at FROM public.personal_assistant_files WHERE user_id=$1::bigint AND id=ANY($2::uuid[])",
    c.actor.id,
    stored!.input.attachmentIds || [],
  );
  const profiles: EmployeeTask["profiles"] =
    stored!.input.employeeContext.employees;
  const recruitedIds = new Set<string>(
    Array.isArray(stored!.input.employeeContext?.recruitedEmployeeIds)
      ? stored!.input.employeeContext.recruitedEmployeeIds.map(String)
      : [],
  );
  const recruitedEmployees = profiles
    .filter((p) => recruitedIds.has(p.id))
    .map((p) => ({
      id: p.id,
      name: p.profile.name,
      kind: p.profile.kind,
    }));
  return {
    ...run,
    ...employeeInputStatus({ ...meta, ...stored }),
    mediaJobs: mediaJobs.map((job) => ({
      id: job.id,
      title: job.title,
      kind: job.kind,
      model: job.model,
      status: job.status,
      stage: job.stage,
    })),
    origin: meta.origin,
    employeeId: meta.employee_id || undefined,
    employeeIds: meta.employee_ids,
    paused: meta.paused,
    modelCalls: meta.model_calls,
    maxModelCalls: meta.max_model_calls,
    profiles,
    ...(recruitedEmployees.length ? { recruitedEmployees } : {}),
    attachments: files.map(agentFileView),
  };
}
export async function rateEmployeeDelivery(c: Context, id: string, raw: unknown) {
  requireAssistant(c);
  parse(uuid, id);
  const { rating } = parse(z.object({rating: z.enum(["accept", "reject"])}).strict(), raw);
  const changed = await one(db, `UPDATE public.personal_assistant_team_runs r
    SET state=jsonb_set(jsonb_set(state,'{rating}',to_jsonb($3::text)),
      '{dispatchInfo,rating}',to_jsonb($3::text))
    WHERE id=$1::uuid AND user_id=$2::bigint AND status='DONE' AND state ? 'dispatchInfo'
      AND EXISTS(SELECT 1 FROM public.personal_assistant_employee_tasks t WHERE t.user_id=r.user_id AND t.run_id=r.id)
    RETURNING id`, id, c.actor.id, rating);
  if (!changed) fail("NOT_FOUND", "未找到可反馈的本人已完成员工任务", 404);
  return { id, rating };
}

export async function listEmployeeTasks(
  c: Context,
  employeeId?: string,
): Promise<EmployeeTask[]> {
  requireAssistant(c);
  if (employeeId) parse(uuid, employeeId);
  const list = await rows(
    db,
    `WITH owned AS NOT MATERIALIZED (
      SELECT r.id,r.status,r.created_at
      FROM public.personal_assistant_employee_tasks t
      JOIN public.personal_assistant_team_runs r ON r.id=t.run_id AND r.user_id=t.user_id
      WHERE t.user_id=$1::bigint AND ($2::uuid IS NULL OR $2::uuid=ANY(t.employee_ids))
    ), visible AS (
      SELECT id FROM owned WHERE status IN ${active}
      UNION ALL
      (SELECT id FROM owned WHERE status NOT IN ${active} ORDER BY created_at DESC,id DESC LIMIT ${recentClosedEmployeeTasks})
    )
    SELECT r.id,r.status,r.stage,r.summary,r.error_note,r.created_at,r.updated_at,
      jsonb_build_object('engine',r.input->'engine','goal',r.input->'goal','attachmentIds',r.input->'attachmentIds',
        'settings',jsonb_build_object('members','[]'::jsonb)) AS input,
      jsonb_build_object('phase',r.state->'phase','inputRequestId',r.state->'inputRequestId','tokenLedger',r.state->'tokenLedger','dispatchInfo',(r.state->'dispatchInfo') - 'facts') AS state,
      r.state->>'groupName' AS group_name,
      r.state->'activeEmployeeIds' AS active_employee_ids,
      CASE WHEN jsonb_typeof(r.state->'groupMessages')='array' AND jsonb_array_length(r.state->'groupMessages')>0
        THEN r.state->'groupMessages'->-1 ELSE NULL END AS latest_group_message,
      step_counts.total AS step_count,step_counts.completed AS completed_steps,
      t.employee_id,t.employee_ids,t.origin,t.paused,t.model_calls,t.max_model_calls,
      (SELECT jsonb_agg(jsonb_build_object('id',snapshot->'id','version',snapshot->'version',
          'profile',jsonb_build_object('name',snapshot->'profile'->'name','kind',snapshot->'profile'->'kind')) ORDER BY position)
        FROM jsonb_array_elements(r.input->'employeeContext'->'employees') WITH ORDINALITY AS employees(snapshot,position)) AS profiles,
      r.input->'employeeContext'->'recruitedEmployeeIds' AS recruited_employee_ids,
      ARRAY(SELECT DISTINCT jsonb_array_elements_text(a.file_ids) FROM public.personal_assistant_team_artifacts a
        WHERE a.run_id=r.id AND a.user_id=t.user_id AND a.status='ACCEPTED') AS result_file_ids
    FROM visible v JOIN public.personal_assistant_team_runs r ON r.id=v.id
    JOIN public.personal_assistant_employee_tasks t ON t.run_id=r.id AND t.user_id=r.user_id
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS total,count(*) FILTER (WHERE step->>'status'='DONE')::int AS completed
      FROM jsonb_array_elements(COALESCE(r.state->'steps','[]'::jsonb)) AS steps(step)
    ) AS step_counts
    ORDER BY r.created_at DESC,r.id DESC`,
    c.actor.id,
    employeeId || null,
  );
  const ids = [
    ...new Set(
      list.flatMap(
        (row) =>
          [...row.input.attachmentIds, ...row.result_file_ids] as string[],
      ),
    ),
  ];
  const files = ids.length
    ? await rows(
        db,
        "SELECT id,name,mime,size,source,metadata,created_at FROM public.personal_assistant_files WHERE user_id=$1::bigint AND id=ANY($2::uuid[])",
        c.actor.id,
        ids,
      )
    : [];
  const fileById = new Map(files.map((file) => [file.id, agentFileView(file)]));
  const selectFiles = (ids: string[]) =>
    ids.flatMap((id) => {
      const file = fileById.get(id);
      return file ? [file] : [];
    });
  return list.map((row) => {
    const profiles: EmployeeTask["profiles"] = Array.isArray(row.profiles)
      ? row.profiles
      : [];
    const recruitedIds = new Set<string>(
      Array.isArray(row.recruited_employee_ids)
        ? row.recruited_employee_ids.map(String)
        : [],
    );
    const recruitedEmployees = profiles
      .filter((p) => recruitedIds.has(p.id))
      .map((p) => ({
        id: p.id,
        name: p.profile.name,
        kind: p.profile.kind,
      }));
    return {
      ...runView(row, []),
      ...employeeInputStatus(row),
      summaryOnly: true,
      stepCount: row.step_count,
      completedSteps: row.completed_steps,
      origin: row.origin,
      employeeId: row.employee_id || undefined,
      employeeIds: row.employee_ids,
      paused: row.paused,
      modelCalls: row.model_calls,
      maxModelCalls: row.max_model_calls,
      attachments: selectFiles(row.input.attachmentIds),
      resultFiles: selectFiles(row.result_file_ids),
      profiles,
      ...(recruitedEmployees.length ? { recruitedEmployees } : {}),
      ...(row.group_name ? { groupName: String(row.group_name) } : {}),
      ...(Array.isArray(row.active_employee_ids)
        ? { activeEmployeeIds: row.active_employee_ids.map(String) }
        : {}),
      ...(row.latest_group_message &&
      typeof row.latest_group_message === "object"
        ? { latestGroupMessage: row.latest_group_message }
        : {}),
    };
  });
}
/** 合并保底优先成员（如刚自动新建的岗位、用户点名员工）与自动预筛成员，保留质检员且去重截断。 */
function mergePriorityAndAutoCandidates(
  priorityRows: Row[],
  autoRows: Row[],
): Row[] {
  const seen = new Set<string>();
  const out: Row[] = [];
  const push = (row?: Row) => {
    if (!row) return;
    const id = String(row.id);
    if (seen.has(id) || out.length >= maxEmployeesPerTask) return;
    seen.add(id);
    out.push(row);
  };
  const reviewer =
    autoRows.find((r) => r.profile?.kind === "review") ||
    priorityRows.find((r) => r.profile?.kind === "review");
  if (reviewer) push(reviewer);
  for (const r of priorityRows) {
    if (r.profile?.kind !== "review") push(r);
  }
  for (const r of autoRows) {
    push(r);
  }
  return out;
}

export async function createEmployeeTask(
  c: Context,
  input: unknown,
  options?: {
    preferredEmployeeNames?: readonly string[];
    goalDispatch?: GoalDispatch;
  },
): Promise<EmployeeTask> {
  requireAssistant(c);
  const body = parse(employeeTaskCreateSchema, input),
    requestHash = hash(canonical(body));
  const previous = await one(
    db,
    `SELECT r.request_hash FROM public.personal_assistant_team_runs r
    JOIN public.personal_assistant_employee_tasks t ON t.run_id=r.id WHERE r.id=$1::uuid AND r.user_id=$2::bigint`,
    body.id,
    c.actor.id,
  );
  if (previous) {
    if (previous.request_hash !== requestHash)
      fail("IDEMPOTENCY_CONFLICT", "任务标识已用于其他内容", 409);
    return readEmployeeTask(c, body.id);
  }
  if (!(await teamServiceReady()))
    fail(
      "EMPLOYEE_UNAVAILABLE",
      "员工创作服务尚未启用或验证，请检查 AI 模型管理",
      409,
    );
  const ownedFiles = body.attachmentIds.length
    ? await ownedAgentFiles(c, body.attachmentIds)
    : [];
  const attachmentMimes = ownedFiles.map((f) => String(f.mime || ""));
  const inspection = body.goal === employeeInspectionGoal;
  const batch = body.goal.startsWith(employeeBatchPrefix);
  if ((inspection || batch) && (!body.employeeId || options?.goalDispatch))
    fail("INVALID_INPUT", "素材体检和逐项执行需要直接选择对应岗位员工", 400);
  if (inspection && (!attachmentMimes.length || !supportsSampleRetouch(body.creativeSpec) ||
      attachmentMimes.some(mime=>!mime.startsWith("image/"))))
    fail("INVALID_INPUT", "素材体检需上传图片，不支持混合附件或视频配置", 400);
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "assistant-employees:" + c.actor.id,
    );
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "assistant-team-run:" + body.id,
    );
    const exists = await one(
      tx,
      "SELECT user_id::text,request_hash FROM public.personal_assistant_team_runs WHERE id=$1::uuid",
      body.id,
    );
    if (exists) {
      if (exists.user_id !== c.actor.id || exists.request_hash !== requestHash)
        fail("IDEMPOTENCY_CONFLICT", "任务标识已被使用", 409);
      return;
    }

    let candidates: Row[] = [];
    let recruitedEmployeeIds: string[] = [];
    let effectiveOrigin: "direct" | "dispatch" = body.employeeId
      ? "direct"
      : "dispatch";
    const effectiveReviewMode: EmployeeReviewMode = options?.goalDispatch
      ? "strict"
      : (body.reviewMode ?? "strict");
    const shouldCarryHistory = body.carryHistory ?? true;

    if (body.employeeIds.length > 0 && !body.employeeId) {
      // 显式指定了固定协作成员 ID 列表：严格校验所选员工状态，不擅自塞入未选人员
      const found = await rows(
        tx,
        `SELECT * FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND NOT archived
         AND id=ANY($2::uuid[]) ORDER BY created_at,id`,
        c.actor.id,
        body.employeeIds,
      );
      if (found.length !== body.employeeIds.length)
        fail("NOT_FOUND", "所选员工不存在或已经归档", 404);
      const selected = found.filter(
        (row) => row.profile.allowDispatch && row.profile.accepting,
      );
      if (selected.length !== body.employeeIds.length)
        fail(
          "EMPLOYEE_DISPATCH_DISABLED",
          "所选员工已暂停接单或关闭主控调度，请重新选择",
          409,
        );
      await requireQueueSpace(tx, c.actor.id);
      candidates = selected;
    } else if (body.employeeId) {
      // 单员工空间入口：先校验目标员工存在，若任务属于明显跨职能复合工程（如编写制作短剧），自动扩编补岗升级拉群
      const targetFound = await rows(
        tx,
        "SELECT * FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND NOT archived AND id=$2::uuid",
        c.actor.id,
        body.employeeId,
      );
      if (!targetFound.length)
        fail("NOT_FOUND", "所选员工不存在或已经归档", 404);
      const targetRow = targetFound[0];
      const targetProfile = employeeProfileSchema.parse(targetRow.profile);
      await requireQueueSpace(tx, c.actor.id);

      const sampleRetouch = isRetouchPreset(body.goal) && targetProfile.kind === "image";
      if (sampleRetouch && (!supportsSampleRetouch(body.creativeSpec) || body.attachmentIds.length < 2 ||
          body.attachmentIds.length > targetProfile.maxSteps ||
          new Set(body.attachmentIds).size !== body.attachmentIds.length ||
          attachmentMimes.length !== body.attachmentIds.length ||
          attachmentMimes.some((mime) => !mime.startsWith("image/")))) {
        fail("INVALID_INPUT", "逐张精修需至少两张不同的图片，数量不能超过员工步骤上限，且不能混用视频配置或创作资产", 400);
      }
      if (inspection && targetProfile.kind !== "image")
        fail("INVALID_INPUT", "素材体检需要选择图片岗位", 400);
      if (!inspection && !batch && !sampleRetouch && shouldEscalateDirectTaskToTeam(targetProfile, body.goal)) {
        const allActive = await rows(
          tx,
          "SELECT * FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND NOT archived ORDER BY created_at,id",
          c.actor.id,
        );
        const provisioned = await provisionMissingEmployeesForGoal(
          tx,
          c.actor.id,
          allActive,
          body.goal,
          { ensureReviewer: effectiveReviewMode === "strict" },
        );
        recruitedEmployeeIds = provisioned.newlyCreatedRows.map((r) =>
          String(r.id),
        );
        const dispatchable = provisioned.allActiveRows.filter(
          (row) =>
            String(row.id) === body.employeeId ||
            (row.profile.allowDispatch && row.profile.accepting),
        );
        const autoPicked = await automaticDispatchCandidates(
          tx,
          c.actor.id,
          dispatchable,
          body.goal,
          attachmentMimes,
          { reviewMode: effectiveReviewMode },
        );
        candidates = mergePriorityAndAutoCandidates(
          [targetRow, ...provisioned.newlyCreatedRows],
          autoPicked,
        );
        if (candidates.length > 1) {
          effectiveOrigin = "dispatch";
        }
      } else {
        candidates = [targetRow];
      }
    } else {
      // 全自动团队派单（含主对话小序建群、执行群派单）：自动检测缺失职能并新建相关 AI 员工
      await requireQueueSpace(tx, c.actor.id);
      const allActive = await rows(
        tx,
        "SELECT * FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND NOT archived ORDER BY created_at,id",
        c.actor.id,
      );
      const provisioned = await provisionMissingEmployeesForGoal(
        tx,
        c.actor.id,
        allActive,
        body.goal,
        {
          ensureReviewer: effectiveReviewMode === "strict",
          ensureWriter:
            !!options?.goalDispatch &&
            /文案|标题|撰写|写作|脚本|卖点/.test(body.goal),
        },
      );
      recruitedEmployeeIds = provisioned.newlyCreatedRows.map((r) =>
        String(r.id),
      );
      const dispatchable = provisioned.allActiveRows.filter(
        (row) => row.profile.allowDispatch && row.profile.accepting,
      );
      if (!dispatchable.length)
        fail("EMPLOYEE_MISSING", "请先新建员工，并启用允许主控调度与接单", 409);

      const preferredNames = (options?.preferredEmployeeNames || [])
        .map((n) => n.trim().toLowerCase())
        .filter(Boolean);
      const preferredRows = preferredNames.length
        ? dispatchable.filter((row) =>
            preferredNames.some((wantedName) =>
              String(row.profile?.name || "")
                .toLowerCase()
                .includes(wantedName),
            ),
          )
        : [];
      const autoPicked = await automaticDispatchCandidates(
        tx,
        c.actor.id,
        dispatchable,
        body.goal,
        attachmentMimes,
        { reviewMode: effectiveReviewMode },
      );
      candidates = mergePriorityAndAutoCandidates(
        [...preferredRows, ...provisioned.newlyCreatedRows],
        autoPicked,
      );
    }

    const resolvedGroupName =
      body.groupName ||
      (effectiveOrigin === "dispatch"
        ? defaultTaskGroupName(body.goal)
        : undefined);
    const snapshots = candidates.map((row) => ({
      id: row.id,
      version: row.version,
      profile: employeeProfileSchema.parse(row.profile),
    }));
    const dispatch = options?.goalDispatch;
    const allowance = dispatch
      ? Math.min(
          dispatch.allowance,
          200,
          Math.max(...snapshots.map((e) => e.profile.taskBudgetRmb || 8)),
        )
      : 0;
    const employeeContext: EmployeeTaskContext = {
      ...(dispatch
        ? {
            goalId: dispatch.id,
            goalBudgetRmb: allowance,
            goalDeadline: dispatch.deadline,
            ...(dispatch.compass ? {goalCompass:true as const} : {}),
          }
        : {}),
      origin: effectiveOrigin,
      employeeId: body.employeeId,
      employees: snapshots,
      maxModelCalls: Math.min(
        120,
        effectiveOrigin === "direct"
          ? snapshots[0].profile.maxModelCalls
          : snapshots.reduce((n, e) => n + e.profile.maxModelCalls, 0),
      ),
      ...(body.creativeSpec ? { creativeSpec: body.creativeSpec } : {}),
      reviewMode: effectiveReviewMode,
      ...(body.carryHistory !== undefined
        ? { carryHistory: body.carryHistory }
        : {}),
      ...(recruitedEmployeeIds.length ? { recruitedEmployeeIds } : {}),
    };
    const settings = employeeTeamSettings(employeeContext);
    if (
      !settings.members.some(
        (m) =>
          m.enabled &&
          !["orchestrator", "coordinator", "librarian"].includes(m.role),
      )
    )
      fail(
        "EMPLOYEE_EXECUTOR_MISSING",
        "协作任务还需要一位执行员工；也可直接向质检员交办独立审核任务",
        409,
      );
    // Only carry the previous accepted round within this goal. Never carry private knowledge citations forward.
    const history =
      dispatch && dispatch.round > 1
        ? await rows(
            tx,
            `SELECT '上轮已验收进展，仅供参考' AS goal,r.summary
        FROM public.personal_assistant_goal_rounds a JOIN public.personal_assistant_team_runs r ON r.id=a.run_id
        WHERE a.user_id=$1::bigint AND a.goal_id=$2::uuid AND a.round_no=$3 AND r.status='DONE'
        AND NOT EXISTS(SELECT 1 FROM public.personal_assistant_team_artifacts t,
          LATERAL jsonb_array_elements(t.citations) AS source
          WHERE t.run_id=r.id AND source->>'url' LIKE '/my-workspace?assistant=knowledge&%')`,
            c.actor.id,
            dispatch.id,
            dispatch.round - 1,
          )
        : effectiveOrigin === "direct" && body.employeeId && shouldCarryHistory && !batch && !isRetouchPreset(body.goal) && body.goal !== employeeInspectionGoal
          ? await rows(
              tx,
              `SELECT r.input->>'goal' AS goal,r.summary FROM public.personal_assistant_employee_tasks t
      JOIN public.personal_assistant_team_runs r ON r.id=t.run_id WHERE t.user_id=$1::bigint AND t.employee_id=$2::uuid
      AND r.status='DONE' AND NOT EXISTS (
        SELECT 1 FROM public.personal_assistant_team_artifacts a,
          LATERAL jsonb_array_elements(a.citations) AS source
        WHERE a.run_id=r.id AND a.user_id=r.user_id AND source->>'url' LIKE '/my-workspace?assistant=knowledge&%'
      ) ORDER BY r.created_at DESC LIMIT 2`,
              c.actor.id,
              body.employeeId,
            )
          : [];
    const maxHistoryChars = dispatch && dispatch.round > 1 ? 1200 : 400;
    const conversationContext = history.length
      ? JSON.stringify(
          history.reverse().flatMap((row) => [
            { role: "user", text: String(row.goal).slice(0, maxHistoryChars) },
            {
              role: "assistant",
              text: String(row.summary).slice(0, maxHistoryChars),
            },
          ]),
        )
      : "";
    await tx.$executeRawUnsafe(
      "INSERT INTO public.personal_assistant_team_runs(id,user_id,request_hash,input,state,stage) VALUES($1::uuid,$2::bigint,$3,$4::jsonb,$5::jsonb,$6)",
      body.id,
      c.actor.id,
      requestHash,
      JSON.stringify({
        id: body.id,
        goal: body.goal,
        attachmentIds: body.attachmentIds,
        useKnowledge: false,
        engine: "native",
        settings,
        settingsVersion: 1,
        employeeContext,
        conversationContext,
        ...(resolvedGroupName ? { groupName: resolvedGroupName } : {}),
      }),
      JSON.stringify({
        plan: "",
        steps: [],
        members: settings.members,
        ...(resolvedGroupName ? { groupName: resolvedGroupName } : {}),
        groupMessages: [],
      }),
      recruitedEmployeeIds.length
        ? "已自动新建缺失岗位员工，准备调度"
        : "等待员工调度",
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO public.personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,priority,max_model_calls)
      VALUES($1::uuid,$2::bigint,$3::uuid,$4::uuid[],$5,$6,$7)`,
      body.id,
      c.actor.id,
      body.employeeId || null,
      snapshots.map((e) => e.id),
      employeeContext.origin,
      dispatch?.urgent
        ? 9
        : Math.max(...snapshots.map((e) => e.profile.priority)),
      employeeContext.maxModelCalls,
    );
    if (dispatch)
      await attachGoalRound(tx, c.actor.id, body.id, dispatch, allowance);
  });
  return readEmployeeTask(c, body.id);
}

/** 供小序主对话工具创建任务执行群：一体支持点名员工偏好 + 缺岗自动新建 + 全自动团队编组。 */
export async function createDispatchedEmployeeTaskGroup(
  c: Context,
  params: {
    goal: string;
    groupName?: string;
    preferredEmployeeNames?: string[];
    attachmentIds?: string[];
  },
): Promise<EmployeeTask> {
  return createEmployeeTask(
    c,
    {
      id: randomUUID(),
      goal: params.goal,
      ...(params.groupName ? { groupName: params.groupName } : {}),
      employeeIds: [],
      attachmentIds: (params.attachmentIds || []).slice(0, 6),
    },
    { preferredEmployeeNames: params.preferredEmployeeNames },
  );
}
export async function supplementEmployeeTask(
  c: Context,
  id: string,
  input: unknown,
) {
  requireAssistant(c);
  parse(uuid, id);
  const body = parse(employeeTaskSupplementSchema, input);
  const receipt = hash(canonical(body));
  await db.$transaction(async (tx) => {
    // Serialize with new assignments and employee archival as this run re-enters the queue.
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "assistant-employees:" + c.actor.id,
    );
    const run = await one(
      tx,
      `SELECT r.input,r.state,r.status,t.employee_ids,t.model_calls,t.max_model_calls
      FROM public.personal_assistant_team_runs r JOIN public.personal_assistant_employee_tasks t ON t.run_id=r.id AND t.user_id=r.user_id
      WHERE r.id=$1::uuid AND r.user_id=$2::bigint FOR UPDATE OF r,t`,
      id,
      c.actor.id,
    );
    if (!run) fail("NOT_FOUND", "员工任务不存在", 404);
    await assertGoalResumable(tx, c.actor.id, id, run.input.employeeContext?.goalId);
    const receipts = run.input.supplementReceipts || {};
    if (receipts[body.requestId] === receipt) return;
    if (employeeInputStatus(run).inputRequestId !== body.requestId)
      fail(
        "EMPLOYEE_INPUT_CHANGED",
        "这次补充请求已结束，请刷新查看任务的最新进度",
        409,
      );
    const steps: TeamStep[] = run.state.steps;
    if (
      steps.some(
        (s) =>
          s.status !== "DONE" &&
          (s.status !== "NEEDS_USER" ||
            !s.needsInput ||
            s.jobIds.length ||
            s.artifactIds.length),
      )
    )
      fail(
        "EMPLOYEE_TASK_ENDED",
        "任务已有需要核对的执行记录，请先查看进度与产物",
        409,
      );
    const archived = await one(
      tx,
      "SELECT id FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND id=ANY($2::uuid[]) AND archived LIMIT 1",
      c.actor.id,
      run.employee_ids,
    );
    if (archived)
      fail("EMPLOYEE_ARCHIVED", "参与任务的员工已归档，请先恢复员工", 409);
    await requireQueueSpace(tx, c.actor.id);
    const originalIds: string[] = run.input.attachmentIds;
    const attachmentIds = [...new Set([...originalIds, ...body.attachmentIds])];
    if (!body.text && attachmentIds.length === originalIds.length)
      fail("EMPLOYEE_INPUT_EMPTY", "请添加新的素材或填写补充说明", 400);
    if (attachmentIds.length > 6)
      fail("EMPLOYEE_FILES_LIMIT", "原任务与新素材合计最多六份", 400);
    const files = await rows(
      tx,
      "SELECT id FROM public.personal_assistant_files WHERE user_id=$1::bigint AND id=ANY($2::uuid[])",
      c.actor.id,
      attachmentIds,
    );
    if (files.length !== attachmentIds.length)
      fail("FILE_NOT_FOUND", "附件不存在或不属于当前账号", 404);
    const goal = body.text
      ? run.input.goal + "\n\n补充说明：" + body.text
      : run.input.goal;
    if (goal.length > 8000)
      fail(
        "EMPLOYEE_GOAL_LIMIT",
        "原任务与补充说明合计最多8000字，请缩短补充说明",
        400,
      );
    const prevMessages = Array.isArray(run.state?.groupMessages)
      ? run.state.groupMessages
      : [];
    const replyMsg = {
      id: hash(`user-reply:${id}:${body.requestId}`).slice(0, 32),
      at: new Date().toISOString(),
      kind: "user_reply",
      senderRole: "user",
      senderName: "你",
      text: body.text
        ? body.text
        : `补充了 ${body.attachmentIds.length} 份素材，请继续执行`,
      ...(body.attachmentIds.length ? { fileIds: body.attachmentIds } : {}),
    };
    const state = {
      ...run.state,
      inputRequestId: undefined,
      phase: steps.length ? "execute" : "plan",
      employeePaused: steps.length > 0,
      groupMessages: [...prevMessages, replyMsg].slice(-120),
      steps: steps.map((s) =>
        s.status === "DONE"
          ? s
          : {
              ...s,
              status: "PENDING",
              needsInput: undefined,
              error: undefined,
              attempts: 0,
            },
      ),
    };
    await tx.$executeRawUnsafe(
      `UPDATE public.personal_assistant_team_runs SET input=$3::jsonb,state=$4::jsonb,
      status='QUEUED',stage='已收到补充资料，等待员工',summary='',error_note='',lease_id=NULL,heartbeat_at=NULL,updated_at=now()
      WHERE id=$1::uuid AND user_id=$2::bigint`,
      id,
      c.actor.id,
      JSON.stringify({
        ...run.input,
        goal,
        attachmentIds,
        supplementReceipts: { ...receipts, [body.requestId]: receipt },
      }),
      JSON.stringify(state),
    );
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employee_tasks SET paused=false WHERE run_id=$1::uuid AND user_id=$2::bigint",
      id,
      c.actor.id,
    );
    // 第二期（P1）：若老板补充说明包含明确纠偏/工艺要求，自动提炼沉淀至对应主责员工错题本
    if (body.text) {
      const ownerLesson = extractOwnerCorrectionLesson(body.text);
      if (ownerLesson) {
        const pendingStep = steps.find((s) => s.status !== "DONE");
        const memberIdStr = String(pendingStep?.memberId || "");
        const targetEmpId = memberIdStr.startsWith("emp:")
          ? memberIdStr.slice(4)
          : Array.isArray(run.employee_ids) && run.employee_ids.length
            ? String(run.employee_ids[0])
            : "";
        if (targetEmpId) {
          await appendEmployeeLesson(
            tx,
            c.actor.id,
            targetEmpId,
            ownerLesson,
            "owner_feedback",
            false,
          );
        }
      }
    }
  });
  return readEmployeeTask(c, id);
}

export async function controlEmployeeTask(
  c: Context,
  id: string,
  input: unknown,
) {
  requireAssistant(c);
  const body = parse(
    z.object({ action: z.enum(["pause", "resume", "stop"]) }).strict(),
    input,
  );
  await taskMetadata(c, id);
  if (body.action === "resume") {
    const task = await one(db,
      "SELECT input#>>'{employeeContext,goalId}' AS goal_id FROM public.personal_assistant_team_runs WHERE id=$1::uuid AND user_id=$2::bigint",
      id, c.actor.id,
    );
    await assertGoalResumable(db, c.actor.id, id, task?.goal_id);
  }
  if (body.action === "stop") {
    await cancelTeamRun(c, id, "employee");
    return readEmployeeTask(c, id);
  }
  const changed = await one(
    db,
    `UPDATE public.personal_assistant_employee_tasks t SET paused=$3
    FROM public.personal_assistant_team_runs r WHERE r.id=t.run_id AND t.run_id=$1::uuid AND t.user_id=$2::bigint
    AND r.status IN ${active} RETURNING t.run_id`,
    id,
    c.actor.id,
    body.action === "pause",
  );
  if (!changed)
    fail(
      "EMPLOYEE_TASK_ENDED",
      "任务已结束或需要核对，不能直接重放；请核对已有结果后另行交办",
      409,
    );
  return readEmployeeTask(c, id);
}

/**
 * 断点继续推进（支持无附加资料一键续跑，或附带补充要求与素材续跑）：
 * 保留所有已通过独立验收的 DONE 步骤与 ACCEPTED 产物，仅将未完成步骤重置为 PENDING 重新入队执行。
 */
export async function continueEmployeeTask(
  c: Context,
  id: string,
  input: unknown,
): Promise<EmployeeTask> {
  requireAssistant(c);
  parse(uuid, id);
  const body = parse(employeeTaskContinueSchema, input ?? {});
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "assistant-employees:" + c.actor.id,
    );
    const run = await one(
      tx,
      `SELECT r.input,r.state,r.status,t.employee_ids,t.paused,t.model_calls,t.max_model_calls
       FROM public.personal_assistant_team_runs r
       JOIN public.personal_assistant_employee_tasks t ON t.run_id=r.id AND t.user_id=r.user_id
       WHERE r.id=$1::uuid AND r.user_id=$2::bigint FOR UPDATE OF r,t`,
      id,
      c.actor.id,
    );
    if (!run) fail("NOT_FOUND", "员工任务不存在", 404);
    await assertGoalResumable(tx, c.actor.id, id, run.input.employeeContext?.goalId);
    if (["QUEUED", "PLANNING", "RUNNING", "REVIEWING"].includes(run.status)) {
      if (run.paused) {
        await tx.$executeRawUnsafe(
          "UPDATE public.personal_assistant_employee_tasks SET paused=false WHERE run_id=$1::uuid AND user_id=$2::bigint",
          id,
          c.actor.id,
        );
      }
      return;
    }
    if (run.status === "DONE") {
      fail("EMPLOYEE_TASK_DONE", "该任务全部步骤已完成并通过验收，无需继续推进", 409);
    }

    const pendingMediaJob = await one(
      tx,
      "SELECT id FROM public.personal_assistant_jobs WHERE request_id=$1::uuid AND user_id=$2::bigint AND status IN ('QUEUED','RUNNING') LIMIT 1",
      id,
      c.actor.id,
    );
    if (pendingMediaJob) {
      fail(
        "EMPLOYEE_JOB_RUNNING",
        "当前仍有后台文件生成子任务正在处理中，请稍候刷新查看结果后再决定是否继续推进",
        409,
      );
    }

    const archived = await one(
      tx,
      "SELECT id FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND id=ANY($2::uuid[]) AND archived LIMIT 1",
      c.actor.id,
      run.employee_ids,
    );
    if (archived) {
      fail("EMPLOYEE_ARCHIVED", "参与任务的员工已归档，请先恢复员工", 409);
    }
    await requireQueueSpace(tx, c.actor.id);

    const originalIds: string[] = Array.isArray(run.input?.attachmentIds)
      ? run.input.attachmentIds
      : [];
    const attachmentIds = [...new Set([...originalIds, ...body.attachmentIds])];
    if (attachmentIds.length > 6) {
      fail("EMPLOYEE_FILES_LIMIT", "原任务与新增素材合计最多六份", 400);
    }
    if (attachmentIds.length > 0) {
      const files = await rows(
        tx,
        "SELECT id FROM public.personal_assistant_files WHERE user_id=$1::bigint AND id=ANY($2::uuid[])",
        c.actor.id,
        attachmentIds,
      );
      if (files.length !== attachmentIds.length) {
        fail("FILE_NOT_FOUND", "附件不存在或不属于当前账号", 404);
      }
    }

    const goal = body.text
      ? `${String(run.input.goal || "")}\n\n推进补充说明：${body.text}`
      : String(run.input.goal || "");
    if (goal.length > 8000) {
      fail(
        "EMPLOYEE_GOAL_LIMIT",
        "原任务与补充说明合计最多8000字，请缩短补充说明",
        400,
      );
    }

    // 清理未验收通过的残余草稿产物，确保未完成步骤重跑 attempt=1 时写入全新产物，同时完整保留 ACCEPTED 成果
    await tx.$executeRawUnsafe(
      "DELETE FROM public.personal_assistant_team_artifacts WHERE run_id=$1::uuid AND user_id=$2::bigint AND status<>'ACCEPTED'",
      id,
      c.actor.id,
    );

    const steps: TeamStep[] = Array.isArray(run.state?.steps)
      ? run.state.steps
      : [];
    const hasCheckpointSteps = steps.length > 0 && Boolean(run.state?.brief);
    const prevMessages = Array.isArray(run.state?.groupMessages)
      ? run.state.groupMessages
      : [];
    const replyMsg = {
      id: randomUUID(),
      at: new Date().toISOString(),
      kind: "user_reply",
      senderRole: "user",
      senderName: "你",
      text: body.text
        ? body.text
        : body.attachmentIds.length
          ? `补充了 ${body.attachmentIds.length} 份素材并继续推进未完成步骤`
          : "继续推进未完成步骤（保留已完成成果断点续跑）",
      ...(body.attachmentIds.length ? { fileIds: body.attachmentIds } : {}),
    };

    const nextState = {
      ...run.state,
      inputRequestId: undefined,
      phase: hasCheckpointSteps ? "execute" : "plan",
      employeePaused: hasCheckpointSteps,
      groupMessages: [...prevMessages, replyMsg].slice(-120),
      steps: steps.map((s) =>
        s.status === "DONE"
          ? s
          : {
              ...s,
              status: "PENDING",
              needsInput: undefined,
              error: undefined,
              review: undefined,
              attempts: 0,
              jobIds: [],
              artifactIds: [],
            },
      ),
    };

    const nextMaxCalls = Math.max(
      Number(run.max_model_calls || 40),
      Number(run.model_calls || 0) + 32,
    );

    // 恢复老任务时热同步对应在职员工的最新工作模型策略与首选引擎，避免修改员工配置后继续推进仍卡在旧快照上
    let nextInput = {
      ...run.input,
      goal,
      attachmentIds,
    };
    if (Array.isArray(run.employee_ids) && run.employee_ids.length > 0) {
      const latestEmployees = await rows(
        tx,
        "SELECT id::text AS id, profile FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND id=ANY($2::uuid[]) AND NOT archived",
        c.actor.id,
        run.employee_ids,
      );
      if (latestEmployees.length > 0) {
        const latestMap = new Map(
          latestEmployees.map((emp) => [String(emp.id), emp.profile as EmployeeProfile]),
        );
        const empCtx = run.input?.employeeContext;
        if (empCtx && Array.isArray(empCtx.employees)) {
          const syncedEmployees = empCtx.employees.map((entry: any) => {
            const latest = latestMap.get(String(entry.id));
            if (!latest) return entry;
            return {
              ...entry,
              profile: {
                ...entry.profile,
                workModel: latest.workModel,
                preferredEngine: latest.preferredEngine,
              },
            };
          });
          nextInput = {
            ...nextInput,
            employeeContext: {
              ...empCtx,
              employees: syncedEmployees,
            },
          };
        }
        const prevSettings = run.input?.settings;
        if (prevSettings && Array.isArray(prevSettings.members)) {
          const syncedMembers = prevSettings.members.map((m: any) => {
            const idStr = String(m?.id || "");
            if (!idStr.startsWith("emp:")) return m;
            const latest = latestMap.get(idStr.slice(4));
            if (!latest) return m;
            return {
              ...m,
              modelMode: latest.workModel.mode === "fixed" ? "fixed" : "auto",
              modelId:
                latest.workModel.mode === "fixed"
                  ? latest.workModel.modelIds[0]
                  : undefined,
            };
          });
          nextInput = {
            ...nextInput,
            settings: {
              ...prevSettings,
              members: syncedMembers,
            },
          };
        }
      }
    }

    await tx.$executeRawUnsafe(
      `UPDATE public.personal_assistant_team_runs
       SET input=$3::jsonb, state=$4::jsonb, status='QUEUED', stage='已恢复排队，继续推进未完成步骤',
           summary='', error_note='', lease_id=NULL, heartbeat_at=NULL, updated_at=now()
       WHERE id=$1::uuid AND user_id=$2::bigint`,
      id,
      c.actor.id,
      JSON.stringify(nextInput),
      JSON.stringify(nextState),
    );
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employee_tasks SET paused=false, max_model_calls=$3 WHERE run_id=$1::uuid AND user_id=$2::bigint",
      id,
      c.actor.id,
      nextMaxCalls,
    );
    if (body.text) {
      const ownerLesson = extractOwnerCorrectionLesson(body.text);
      if (ownerLesson) {
        const pendingStep = steps.find((s) => s.status !== "DONE");
        const memberIdStr = String(pendingStep?.memberId || "");
        const targetEmpId = memberIdStr.startsWith("emp:")
          ? memberIdStr.slice(4)
          : Array.isArray(run.employee_ids) && run.employee_ids.length
            ? String(run.employee_ids[0])
            : "";
        if (targetEmpId) {
          await appendEmployeeLesson(
            tx,
            c.actor.id,
            targetEmpId,
            ownerLesson,
            "owner_feedback",
            false,
          );
        }
      }
    }
  });
  return readEmployeeTask(c, id);
}


/** 永久删除当前用户的子任务执行群；若被目标表引用则仅删除执行群视图并取消运行，防止级联误删目标。 */
export async function deleteEmployeeTask(c: Context, id: string) {
  requireAssistant(c);
  parse(uuid, id);
  await db.$transaction(async (tx) => {
    const owned = await one(
      tx,
      `SELECT r.id, r.status
       FROM public.personal_assistant_employee_tasks t
       JOIN public.personal_assistant_team_runs r
         ON r.id=t.run_id AND r.user_id=t.user_id
       WHERE r.id=$1::uuid AND t.user_id=$2::bigint
       FOR UPDATE`,
      id,
      c.actor.id,
    );
    if (!owned) fail("NOT_FOUND", "该执行群不存在或已删除", 404);

    let linkedToGoal = false;
    try {
      const ref = await one(
        tx,
        `SELECT 1 AS hit FROM public.personal_assistant_goals
         WHERE user_id=$2::bigint AND active_run_id=$1::uuid
         UNION ALL
         SELECT 1 AS hit FROM public.personal_assistant_goal_rounds
         WHERE user_id=$2::bigint AND run_id=$1::uuid
         LIMIT 1`,
        id,
        c.actor.id,
      );
      linkedToGoal = Boolean(ref);
    } catch {
      // 未部署目标表的精简测试库或旧表结构中视作无目标引用
      linkedToGoal = false;
    }

    if (linkedToGoal) {
      await tx.$executeRawUnsafe(
        `UPDATE public.personal_assistant_team_runs
         SET status='CANCELED', stage='执行群已删除', lease_id=NULL, heartbeat_at=NULL, updated_at=now()
         WHERE id=$1::uuid AND user_id=$2::bigint AND status IN ${active}`,
        id,
        c.actor.id,
      );
      await tx.$executeRawUnsafe(
        "DELETE FROM public.personal_assistant_employee_tasks WHERE run_id=$1::uuid AND user_id=$2::bigint",
        id,
        c.actor.id,
      );
    } else {
      await tx.$executeRawUnsafe(
        "DELETE FROM public.personal_assistant_team_runs WHERE id=$1::uuid AND user_id=$2::bigint",
        id,
        c.actor.id,
      );
    }
  });
  return { deleted: true, id };
}
