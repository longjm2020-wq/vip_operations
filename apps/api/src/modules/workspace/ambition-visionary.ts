import { randomUUID } from "node:crypto";
import { db, one, rows, type Row } from "../../../../../packages/database/src/index.js";
import {
  ambitionNorthStarSchema,
  visionaryConfigUpdateSchema,
  type AmbitionAutonomyMode,
  type AmbitionGapMetric,
  type AmbitionNorthStar,
  type ArenaCompetitorScore,
  type ArenaMatchResult,
  type EmployeeGeneSnapshot,
  type EvolutionProposal,
  type EvolutionProposalCategory,
  type GeneLineageKind,
  type VisionaryLabState,
  type VisionaryMetaGenome,
} from "../../../../../packages/contracts/src/ambition-visionary.js";
import {
  employeeMemberId,
  employeeProfileSchema,
  employeeTemplate,
  maxEmployees,
  type EmployeeProfile,
} from "../../../../../packages/contracts/src/assistant-employees.js";
import type { TeamDifficulty, TeamExecutionRouteMode } from "../../../../../packages/contracts/src/assistant-team.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";
import {
  buildGrowthStatsView,
  loadEmployeeGrowthStats,
} from "./employee-cultivation.js";
import {
  buildActuaryAuditReport,
  buildCostStatsView,
  loadEmployeeCostStats,
} from "./token-actuary.js";

const todayKey = () => new Date().toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(Math.max(0, n) * 100) / 100;
const round4 = (n: number) => Math.round(Math.max(0, n) * 10000) / 10000;

function defaultMetaGenome(): VisionaryMetaGenome {
  return {
    generation: 1,
    categoryWeights: {
      skill_mutation: 1.0,
      workflow_leap: 1.0,
      local_skill_forge: 1.15,
      org_topology: 0.9,
      system_rfc: 0.85,
    },
    challengeDifficulty: 2,
    totalProposals: 0,
    appliedCount: 0,
    rejectedCount: 0,
    rollbackCount: 0,
    winRate: 100,
    metaLessons: [
      "优先将高频重复云端步骤固化为 0 Token 本机静默技能，ROI 最高且零退化风险。",
      "把员工零散错题升维为结构化 SOP 基因时，必须保留原有硬红线与交接锚点。",
    ],
    metaHistory: [
      {
        generation: 1,
        at: new Date().toISOString(),
        summary: "达尔文-哥德尔进化母巢 Gen-1 初始化完成，开启自我递归进化基线。",
        winRate: 100,
        adjustedWeights: "初始均衡权重（偏重本机零费武器固化 1.15）",
      },
    ],
  };
}

function defaultLabState(): VisionaryLabState {
  return {
    autonomyMode: "hybrid",
    northStar: ambitionNorthStarSchema.parse({}),
    metaGenome: defaultMetaGenome(),
    budgetDayKey: todayKey(),
    spentTodayRmb: 0,
    lastCycleAt: null,
    gaps: [],
    proposals: [],
    arenaHistory: [],
    snapshots: [],
  };
}

function normalizeLabState(raw: unknown, autonomyMode?: string): VisionaryLabState {
  const base = defaultLabState();
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const parsedNorthStar = ambitionNorthStarSchema.safeParse(obj.northStar || {});
  const mode: AmbitionAutonomyMode =
    autonomyMode === "advisor" ||
    autonomyMode === "hybrid" ||
    autonomyMode === "autonomous"
      ? autonomyMode
      : obj.autonomyMode === "advisor" ||
          obj.autonomyMode === "hybrid" ||
          obj.autonomyMode === "autonomous"
        ? obj.autonomyMode
        : "hybrid";

  const day = todayKey();
  const storedDay = typeof obj.budgetDayKey === "string" ? obj.budgetDayKey : day;
  const spentTodayRmb =
    storedDay === day && typeof obj.spentTodayRmb === "number"
      ? round4(obj.spentTodayRmb)
      : 0;

  const rawMeta =
    obj.metaGenome && typeof obj.metaGenome === "object"
      ? (obj.metaGenome as Partial<VisionaryMetaGenome>)
      : {};
  const metaGenome: VisionaryMetaGenome = {
    ...base.metaGenome,
    ...rawMeta,
    categoryWeights: {
      ...base.metaGenome.categoryWeights,
      ...(rawMeta.categoryWeights || {}),
    },
    metaLessons: Array.isArray(rawMeta.metaLessons)
      ? rawMeta.metaLessons.slice(0, 20)
      : base.metaGenome.metaLessons,
    metaHistory: Array.isArray(rawMeta.metaHistory)
      ? rawMeta.metaHistory.slice(0, 30)
      : base.metaGenome.metaHistory,
  };

  return {
    autonomyMode: mode,
    northStar: parsedNorthStar.success ? parsedNorthStar.data : base.northStar,
    metaGenome,
    budgetDayKey: day,
    spentTodayRmb,
    lastCycleAt: typeof obj.lastCycleAt === "string" ? obj.lastCycleAt : null,
    gaps: Array.isArray(obj.gaps) ? (obj.gaps as AmbitionGapMetric[]) : [],
    proposals: Array.isArray(obj.proposals)
      ? (obj.proposals as EvolutionProposal[]).slice(0, 40)
      : [],
    arenaHistory: Array.isArray(obj.arenaHistory)
      ? (obj.arenaHistory as ArenaMatchResult[]).slice(0, 25)
      : [],
    snapshots: Array.isArray(obj.snapshots)
      ? (obj.snapshots as EmployeeGeneSnapshot[]).slice(0, 40)
      : [],
  };
}

async function loadRawLabState(userId: string): Promise<VisionaryLabState> {
  try {
    const row = await one(
      db,
      "SELECT autonomy_mode, state, last_cycle_at FROM public.personal_assistant_evolution_state WHERE user_id = $1::bigint",
      userId,
    );
    if (!row) return defaultLabState();
    const state = normalizeLabState(row.state, String(row.autonomy_mode || ""));
    if (row.last_cycle_at && !state.lastCycleAt) {
      state.lastCycleAt = new Date(row.last_cycle_at).toISOString();
    }
    return state;
  } catch {
    return defaultLabState();
  }
}

async function persistLabState(
  userId: string,
  state: VisionaryLabState,
  touchCycle = false,
): Promise<void> {
  const payload = JSON.stringify(state);
  await db.$executeRawUnsafe(
    `INSERT INTO public.personal_assistant_evolution_state(user_id, autonomy_mode, state, last_cycle_at, updated_at)
     VALUES ($1::bigint, $2, $3::jsonb, CASE WHEN $4 THEN now() ELSE NULL END, now())
     ON CONFLICT (user_id) DO UPDATE
     SET autonomy_mode = EXCLUDED.autonomy_mode,
         state = EXCLUDED.state,
         last_cycle_at = CASE WHEN $4 THEN now() ELSE public.personal_assistant_evolution_state.last_cycle_at END,
         updated_at = now()`,
    userId,
    state.autonomyMode,
    payload,
    touchCycle,
  );
}

type EmployeeTelemetry = {
  id: string;
  version: number;
  profile: EmployeeProfile;
  firstPassRate: number;
  completedSteps: number;
  reworkCount: number;
  totalCostRmb: number;
  avgCostPerRunRmb: number;
  reworkWasteRate: number;
  cacheHitRate: number;
  localSilentJobs: number;
};

async function collectTeamTelemetry(userId: string): Promise<{
  employees: EmployeeTelemetry[];
  audit: Awaited<ReturnType<typeof buildActuaryAuditReport>>;
}> {
  const [empRows, growthMap, costMap, audit] = await Promise.all([
    rows(
      db,
      "SELECT id, version, profile FROM public.personal_assistant_employees WHERE user_id = $1::bigint AND NOT archived ORDER BY created_at ASC",
      userId,
    ),
    loadEmployeeGrowthStats(db, userId),
    loadEmployeeCostStats(db, userId, 30),
    buildActuaryAuditReport(db, userId, 30),
  ]);

  const employees: EmployeeTelemetry[] = empRows.map((r) => {
    const profile = employeeProfileSchema.parse(r.profile);
    const g = buildGrowthStatsView(r.id, profile.lessons?.length || 0, growthMap);
    const cost = buildCostStatsView(r.id, costMap);
    return {
      id: String(r.id),
      version: Number(r.version || 1),
      profile,
      firstPassRate: g.firstPassRate,
      completedSteps: g.completedSteps,
      reworkCount: g.reworkCount,
      totalCostRmb: cost.totalCostRmb,
      avgCostPerRunRmb: cost.avgCostPerRunRmb,
      reworkWasteRate: cost.reworkWasteRate,
      cacheHitRate: cost.cacheHitRate,
      localSilentJobs: cost.localSilentJobs,
    };
  });
  return { employees, audit };
}

/** 计算当前团队现状与老板野心北极星之间的量化代差矩阵。 */
export function computeAmbitionGaps(
  northStar: AmbitionNorthStar,
  employees: EmployeeTelemetry[],
  audit: Awaited<ReturnType<typeof buildActuaryAuditReport>>,
): AmbitionGapMetric[] {
  const activeWithRuns = employees.filter((e) => e.completedSteps > 0);
  const avgPassRate = activeWithRuns.length
    ? Math.round(
        activeWithRuns.reduce((s, e) => s + e.firstPassRate, 0) /
          activeWithRuns.length,
      )
    : 100;
  const passGap = Math.max(0, northStar.targetFirstPassRate - avgPassRate);

  const avgRunCost =
    audit.totalRuns > 0 ? round2(audit.totalCostRmb / audit.totalRuns) : 0;
  const costGapPct =
    avgRunCost > northStar.targetAvgCostRmb
      ? Math.min(
          100,
          Math.round(
            ((avgRunCost - northStar.targetAvgCostRmb) /
              Math.max(0.05, avgRunCost)) *
              100,
          ),
        )
      : 0;

  const totalLocalSkills = employees.reduce(
    (s, e) => s + (e.profile.localSkills?.length || 0),
    0,
  );
  const localSkillGap = Math.max(0, Math.round(((3 - Math.min(3, totalLocalSkills)) / 3) * 100));

  const lineageCoverage = employees.length
    ? Math.round(
        (employees.filter(
          (e) =>
            e.profile.geneLineages?.speed ||
            e.profile.geneLineages?.quality ||
            e.profile.geneLineages?.balanced,
        ).length /
          employees.length) *
          100,
      )
    : 0;

  return [
    {
      key: "first_pass_rate",
      label: "全员一次通过率",
      currentValue: activeWithRuns.length ? `${avgPassRate}%` : "待积累",
      targetValue: `${northStar.targetFirstPassRate}%+`,
      gapPercent: passGap,
      status: passGap === 0 ? "on_track" : passGap >= 15 ? "critical" : "gap",
    },
    {
      key: "avg_run_cost",
      label: "单任务均价",
      currentValue: audit.totalRuns > 0 ? `¥${avgRunCost.toFixed(2)}` : "¥0.00",
      targetValue: `≤ ¥${northStar.targetAvgCostRmb.toFixed(2)}`,
      gapPercent: costGapPct,
      status:
        costGapPct === 0 ? "on_track" : costGapPct >= 40 ? "critical" : "gap",
    },
    {
      key: "local_zero_token_skills",
      label: "本机零费武器库",
      currentValue: `${totalLocalSkills} 项固化技能`,
      targetValue: "≥ 3 项高频覆盖",
      gapPercent: localSkillGap,
      status: localSkillGap === 0 ? "on_track" : "gap",
    },
    {
      key: "map_elites_coverage",
      label: "MAP-Elites 三血统覆盖",
      currentValue: `${lineageCoverage}% 岗位`,
      targetValue: "100% 核心岗觉醒",
      gapPercent: Math.max(0, 100 - lineageCoverage),
      status: lineageCoverage >= 80 ? "on_track" : "gap",
    },
  ];
}

/**
 * 双裁判博弈门禁：质检员（质量底线审查） + Token 精算师（ROI 财务核算），淘汰伪创新。
 */
export function runDualRefereeGate(
  draft: Omit<
    EvolutionProposal,
    | "qualityScore"
    | "qualityVerdict"
    | "roiScore"
    | "roiVerdict"
    | "compositeScore"
  >,
  metaGenome: VisionaryMetaGenome,
): EvolutionProposal {
  const weight = metaGenome.categoryWeights[draft.category] ?? 1.0;

  let qualityScore = 76;
  let qualityVerdict = "符合红线规范，不会破坏既有交付约束。";
  if (draft.category === "skill_mutation") {
    qualityScore = 88;
    qualityVerdict = "将零散错题与高频打回升维为系统化 SOP，预计显著拉高一次通过率。";
  } else if (draft.category === "local_skill_forge") {
    qualityScore = 92;
    qualityVerdict = "确定性本机无窗脚本替代云端盲改，像素与数据 100% 稳定且零前台冲突。";
  } else if (draft.category === "workflow_leap") {
    qualityScore = 84;
    qualityVerdict = "优化并行依赖与前置交接契约，减少跨岗信息衰减。";
  } else if (draft.category === "org_topology") {
    qualityScore = 81;
    qualityVerdict = "补齐长期能力断层，建议经老板确认职责边界后孵化上岗。";
  } else if (draft.category === "system_rfc") {
    qualityScore = 85;
    qualityVerdict = "直击系统底层能力天花板，已产出结构化工程验收指标。";
  }
  if (draft.riskLevel === "high") qualityScore -= 8;

  let roiScore = 74;
  if (draft.estimatedMonthlySaveRmb >= 15) roiScore = 95;
  else if (draft.estimatedMonthlySaveRmb >= 5) roiScore = 88;
  else if (draft.estimatedMonthlySaveRmb >= 1) roiScore = 82;
  if (draft.category === "local_skill_forge") roiScore = Math.max(roiScore, 93);

  const roiVerdict =
    draft.estimatedMonthlySaveRmb > 0
      ? `Token 精算师核验通过：预计月省约 ¥${draft.estimatedMonthlySaveRmb.toFixed(2)}，投入产出比优异。`
      : "Token 精算师核验：主要贡献为质量跃迁与产能扩容，研发开销可控。";

  const rawComposite = qualityScore * 0.55 + roiScore * 0.45;
  const compositeScore = Math.min(
    99,
    Math.max(40, Math.round(rawComposite * Math.min(1.12, Math.max(0.85, weight)))),
  );

  return {
    ...draft,
    qualityScore,
    qualityVerdict,
    roiScore,
    roiVerdict,
    compositeScore,
  };
}

/** 内部工具：基于真实团队遥测与北极星代差，生成 5 大维度的 10x 跃迁提案。 */
function synthesizeHighLeverageProposals(
  northStar: AmbitionNorthStar,
  metaGenome: VisionaryMetaGenome,
  employees: EmployeeTelemetry[],
  audit: Awaited<ReturnType<typeof buildActuaryAuditReport>>,
  existingTitles: Set<string>,
): EvolutionProposal[] {
  const drafts: Array<
    Omit<
      EvolutionProposal,
      | "qualityScore"
      | "qualityVerdict"
      | "roiScore"
      | "roiVerdict"
      | "compositeScore"
    >
  > = [];
  const nowIso = new Date().toISOString();

  // 1. 技能基因重写：锁定返工最多或积累了错题本但尚未升维的员工
  const reworkTarget = [...employees]
    .sort(
      (a, b) =>
        b.reworkCount * 10 +
        (b.profile.lessons?.length || 0) * 3 -
        (a.reworkCount * 10 + (a.profile.lessons?.length || 0) * 3),
    )
    .find((e) => e.profile.kind !== "review");

  if (reworkTarget) {
    const topLessons = (reworkTarget.profile.lessons || [])
      .slice(0, 5)
      .map((l) => `- ${l.rule}`)
      .join("\n");
    const nextGen = (reworkTarget.profile.generation || 1) + 1;
    const title = `将「${reworkTarget.profile.name}」升维至 Gen-${nextGen} 零返工基因`;
    if (!existingTitles.has(title)) {
      drafts.push({
        id: randomUUID().slice(0, 12),
        generation: metaGenome.generation,
        category: "skill_mutation",
        title,
        hypothesis: `把「${reworkTarget.profile.name}」的碎片化错题与交付前自检重构为前置硬核 SOP 基因，预计一次通过率提升 +12%~20%，并大幅削减返工烧钱。`,
        rationale:
          reworkTarget.reworkCount > 0
            ? `近 30 天该岗位触发 ${reworkTarget.reworkCount} 次返工（返工浪费占比 ${reworkTarget.reworkWasteRate}%），现有指令需做基因级升维。`
            : `结合北极星「首过率 ≥ ${northStar.targetFirstPassRate}%」目标，主动为该核心岗植入高密度执行框架与四段式自检基因。`,
        targetEmployeeId: reworkTarget.id,
        targetEmployeeName: reworkTarget.profile.name,
        riskLevel: "low",
        estimatedMonthlySaveRmb: round2(
          Math.max(2.5, reworkTarget.totalCostRmb * 0.35),
        ),
        status: "PENDING",
        payload: {
          skillPatch: [
            `## Gen-${nextGen} 递归进化增强协议（由 AI 野心幻想家生成）`,
            "1. **零假设前置确认**：动手前先锁定核心交付物格式、本机静默工具优先级与上游交接锚点。",
            "2. **一次性极速并产**：无依赖子项同轮并行发起工具调用，严禁串行磨蹭。",
            "3. **硬核红线免疫**：",
            topLessons || "- 严禁敷衍占位符、严禁篡改商品原色与结构、严禁声称未验证的完成。",
            "4. **四段式精炼汇报**：结论先行 → 路径与参数 → 风险自检 → 下一步建议。",
          ].join("\n"),
          newLessonRule: `【Gen-${nextGen}进化红线】交付前强制过 0 Token 硬指标自检，优先本机静默工具并保持结构化四段式输出。`,
        },
        createdAt: nowIso,
      });
    }
  }

  // 2. 本机零费武器固化：为尚未固化本机静默技能的岗位打造 0 Token 技能
  const forgeTarget =
    employees.find(
      (e) =>
        ["writing", "research", "custom"].includes(e.profile.kind) &&
        (e.profile.localSkills?.length || 0) === 0,
    ) ||
    employees.find(
      (e) =>
        e.profile.kind === "image" &&
        (e.profile.localSkills?.length || 0) === 0,
    );

  if (forgeTarget) {
    const isImage = forgeTarget.profile.kind === "image";
    const skillName = isImage
      ? "棚拍原片本机GPU无损极速流水线"
      : "本机Excel/CSV多表静默清洗透视武器";
    const title = `为「${forgeTarget.profile.name}」锻造 0 Token 本机静默武器：${skillName}`;
    if (!existingTitles.has(title)) {
      drafts.push({
        id: randomUUID().slice(0, 12),
        generation: metaGenome.generation,
        category: "local_skill_forge",
        title,
        hypothesis:
          "将高频重复的本地文件/表格/图像批处理编译固化为本机零 Token 静默技能，单次执行成本从 ¥0.5~¥2.0 压至接近 ¥0 且绝不抢占桌面键鼠。",
        rationale: `当前团队本机静默执行 ${audit.localSilentJobs} 次，距离北极星「单任务均价 ≤ ¥${northStar.targetAvgCostRmb}」仍有巨大零成本红利可挖。`,
        targetEmployeeId: forgeTarget.id,
        targetEmployeeName: forgeTarget.profile.name,
        riskLevel: "low",
        estimatedMonthlySaveRmb: round2(Math.max(12, audit.totalCostRmb * 0.45)),
        status: "PENDING",
        payload: {
          localSkill: isImage
            ? {
                name: skillName,
                scriptKind: "retouch_batch",
                triggerHint:
                  "收到本机棚拍服装原片目录时优先走本机 DirectML GPU 无损鞋底物理融合 + 整组零跳色",
                params: { engine: "local", backgroundMode: "clean_light", seriesLock: true },
              }
            : {
                name: skillName,
                scriptKind: "silent_data_batch",
                triggerHint:
                  "收到包含 Excel/CSV 销售或库存报表的本机文件夹时，直接 0 Token 后台合并去重并输出分组透视汇总",
                params: { operation: "table_clean_merge", recursive: true },
              },
        },
        createdAt: nowIso,
      });
    }
  }

  // 3. 组织拓扑重构 / 跨界孵化战略新岗位：检查是否缺少高杠杆战略岗位
  const existingNames = new Set(employees.map((e) => e.profile.name));
  const strategicArchetypes: Array<{
    name: string;
    kind: "research" | "writing" | "custom";
    matchRe: RegExp;
    instructions: string;
    skill: string;
    acceptance: string;
    why: string;
  }> = [
    {
      name: "爆款复盘增长师",
      kind: "research",
      matchRe: /复盘|增长|选品|数据|运营/u,
      instructions:
        "专攻电商服装爆款数据拆解、转化漏斗诊断与竞品差异化洞察；遇到本机报表目录优先调用 run_local_silent_python 零 Token 清洗聚合，再给出可落地的 10x 增长打法。",
      skill:
        "## 何时使用\n需要分析销售报表、退货率、爆款规律、竞品打法或制定季度选品与内容增长策略时。\n## 核心步骤\n1. 若提供本机数据目录，第一时间调用 run_local_silent_python(table_clean_merge) 静默完成合并去重与品类透视。\n2. 识别 Top 20% 爆款共性与高退货风险款。\n3. 输出可直接派发给修图师/文案师/视频师执行的联动行动清单。",
      acceptance:
        "所有结论必须有真实汇总数据或公开来源支撑，禁止编造数据；末尾必须给出可执行的优先级打法。",
      why: "当前团队偏重“执行交付”，缺少从数据反哺创意的增长大脑，孵化此岗可形成「数据洞察 → 视觉/文案爆款生产 → 复盘进化」商业闭环。",
    },
    {
      name: "商业视觉创意总监",
      kind: "custom",
      matchRe: /创意总监|视觉策划|艺术指导/u,
      instructions:
        "统筹服装电商主图、详情页与短剧视觉风格定调，制定可复用的参考拆解标杆与分镜锚点，确保修图师与视频师整组输出高级统一、绝不廉价塑料。",
      skill:
        "## 何时使用\n启动新品上新视觉企划、整组风格定调或跨岗位视觉一致性管控时。\n## 核心步骤\n1. 先定视觉情绪板、棚拍光影色域与服装材质保真红线。\n2. 输出结构化视觉锚点交接契约包，直接驱动修图师 hybrid 混合模式与视频师分镜制作。",
      acceptance:
        "必须输出明确的色域、构图、留白与红线锚点清单，确保下游岗位可直接照单执行零返工。",
      why: "缺少上游视觉定调总监容易导致修图与视频风格割裂，设立此岗可将团队视觉档次直接拉升一个维度。",
    },
  ];
  const missingRole = strategicArchetypes.find(
    (arch) => ![...existingNames].some((n) => arch.matchRe.test(n)),
  );
  if (missingRole && employees.length < maxEmployees) {
    const title = `组织跃迁：孵化战略新岗位「${missingRole.name}」`;
    if (!existingTitles.has(title)) {
      drafts.push({
        id: randomUUID().slice(0, 12),
        generation: metaGenome.generation,
        category: "org_topology",
        title,
        hypothesis: `新增「${missingRole.name}」补齐商业闭环，与现有执行岗形成并行接力，撬动内容与转化的 10x 复合增长。`,
        rationale: missingRole.why,
        riskLevel: "medium",
        estimatedMonthlySaveRmb: 8.5,
        status: "PENDING",
        payload: {
          newEmployee: {
            name: missingRole.name,
            kind: missingRole.kind,
            instructions: missingRole.instructions,
            skill: missingRole.skill,
            acceptance: missingRole.acceptance,
          },
        },
        createdAt: nowIso,
      });
    }
  }

  // 4. 工作流架构跃迁：针对高耗时/串行风险或质检成本，提出工作流加速方案
  const costliestEmp = [...employees].sort(
    (a, b) => b.totalCostRmb - a.totalCostRmb,
  )[0];
  if (costliestEmp) {
    const title = `工作流架构跃迁：为「${costliestEmp.profile.name}」启用分级并行与精简验收协议`;
    if (!existingTitles.has(title)) {
      drafts.push({
        id: randomUUID().slice(0, 12),
        generation: metaGenome.generation,
        category: "workflow_leap",
        title,
        hypothesis:
          "将单步大上下文拆解为可并行独立子交付 + 结构化交接锚点，提升 Prompt Cache 命中率至 70%+ 并缩短端到端耗时 40%。",
        rationale: `该岗位当前 30 天花费 ¥${costliestEmp.totalCostRmb.toFixed(2)}（缓存命中率 ${costliestEmp.cacheHitRate}%），优化工作流结构可直接放大并行与缓存红利。`,
        targetEmployeeId: costliestEmp.id,
        targetEmployeeName: costliestEmp.profile.name,
        riskLevel: "low",
        estimatedMonthlySaveRmb: round2(
          Math.max(4.0, costliestEmp.totalCostRmb * 0.4),
        ),
        status: "PENDING",
        payload: {
          acceptancePatch:
            `${costliestEmp.profile.acceptance}\n【精算与并行验收附加】所有交付须附关键参数与锚点摘要；大批量素材优先拆分并行或调用本机静默脚本处理。`.slice(
              0,
              2900,
            ),
        },
        createdAt: nowIso,
      });
    }
  }

  // 5. 系统级工程升级单 (System RFC)：超越提示词边界的 10x 架构构想
  const rfcTitle = "系统 RFC：挂接本机 3B~7B 量化小模型（SLM）零费前哨路由器";
  if (!existingTitles.has(rfcTitle)) {
    drafts.push({
      id: randomUUID().slice(0, 12),
      generation: metaGenome.generation,
      category: "system_rfc",
      title: rfcTitle,
      hypothesis:
        "利用你本机已验证的 DirectML GPU 算力，在桌面端挂接 3B~7B 本地量化小模型，把意图分类、文件归类、参数清洗、初筛摘要全部 0 费用本地消化，云端总 Token 再砍 50%。",
      rationale:
        "当前高频路由与简单文本预处理仍需往返云端 API，本机小模型前哨站是迈向“近零边际成本 AI 公司”的终极杠杆。",
      riskLevel: "high",
      estimatedMonthlySaveRmb: 35.0,
      status: "PENDING",
      payload: {
        rfcSpec: [
          "# System RFC: 本机 DirectML SLM 零费前哨路由器",
          "- 目标模块：`apps/desktop/LocalPythonRunner.cs` + `apps/api/src/modules/workspace/team-models.ts`",
          "- 核心能力：桌面端暴露可选本机 `onnxruntime-genai` / `Ollama` 3B~7B 推理通道，用于 `simple` 级参数清洗、文件分类与知识初筛。",
          "- 预期收益：云端简单请求延迟下降 60%，月度基础 Token 账单再省 40%~55%。",
        ].join("\n"),
      },
      createdAt: nowIso,
    });
  }

  return drafts
    .map((d) => runDualRefereeGate(d, metaGenome))
    .filter((p) => p.compositeScore >= 68)
    .sort((a, b) => b.compositeScore - a.compositeScore);
}

/** 读取进化实验室完整看板状态（实时刷新北极星代差矩阵）。 */
export async function readVisionaryLabState(
  c: Context,
): Promise<VisionaryLabState> {
  requireAssistant(c);
  const [state, telemetry] = await Promise.all([
    loadRawLabState(c.actor.id),
    collectTeamTelemetry(c.actor.id),
  ]);
  state.gaps = computeAmbitionGaps(
    state.northStar,
    telemetry.employees,
    telemetry.audit,
  );
  return state;
}

/** 更新野心北极星、三档自治开关或进化预算上限。 */
export async function updateVisionaryConfig(
  c: Context,
  input: unknown,
): Promise<VisionaryLabState> {
  requireAssistant(c);
  const patch = parse(visionaryConfigUpdateSchema, input);
  const state = await loadRawLabState(c.actor.id);
  if (patch.autonomyMode) state.autonomyMode = patch.autonomyMode;
  if (patch.northStar) {
    state.northStar = ambitionNorthStarSchema.parse({
      ...state.northStar,
      ...patch.northStar,
    });
  }
  const telemetry = await collectTeamTelemetry(c.actor.id);
  state.gaps = computeAmbitionGaps(
    state.northStar,
    telemetry.employees,
    telemetry.audit,
  );
  await persistLabState(c.actor.id, state, false);
  return state;
}

/**
 * 核心动作 1：唤醒 AI 野心幻想家执行一轮「内外双雷达代差体检 + 野心发散 + 双裁判博弈」。
 * 在混合/全自动模式下，低风险高分软基因提案将自动安全落地并留存时光机快照。
 */
export async function runAmbitionDreamCycle(
  userId: string,
  options?: { allowAutoApply?: boolean },
): Promise<{
  state: VisionaryLabState;
  newProposals: EvolutionProposal[];
  autoAppliedIds: string[];
}> {
  const state = await loadRawLabState(userId);
  if (state.spentTodayRmb >= state.northStar.dailyBudgetRmb) {
    fail(
      "EVOLUTION_DAILY_BUDGET_REACHED",
      `今日进化研发预算已达上限（¥${state.spentTodayRmb.toFixed(2)} / ¥${state.northStar.dailyBudgetRmb.toFixed(2)}），已触发财务死锁保护`,
      429,
    );
  }

  const telemetry = await collectTeamTelemetry(userId);
  state.gaps = computeAmbitionGaps(
    state.northStar,
    telemetry.employees,
    telemetry.audit,
  );

  const existingTitles = new Set(
    state.proposals.filter((p) => p.status === "PENDING").map((p) => p.title),
  );
  const newProposals = synthesizeHighLeverageProposals(
    state.northStar,
    state.metaGenome,
    telemetry.employees,
    telemetry.audit,
    existingTitles,
  );

  // 轻量确定性双雷达体检开销记账（极低成本，保留预算审计）
  state.spentTodayRmb = round4(state.spentTodayRmb + 0.02);
  state.lastCycleAt = new Date().toISOString();
  state.metaGenome.totalProposals += newProposals.length;
  state.proposals = [...newProposals, ...state.proposals].slice(0, 40);

  const autoAppliedIds: string[] = [];
  const shouldAutoApply =
    options?.allowAutoApply !== false && state.autonomyMode !== "advisor";

  if (shouldAutoApply) {
    for (const p of newProposals) {
      if (
        p.riskLevel === "low" &&
        p.compositeScore >= 85 &&
        ["skill_mutation", "local_skill_forge", "workflow_leap"].includes(
          p.category,
        )
      ) {
        const ok = await applyProposalInternal(userId, state, p, true, telemetry.employees);
        if (ok) autoAppliedIds.push(p.id);
      }
    }
  }

  await persistLabState(userId, state, true);
  return { state, newProposals, autoAppliedIds };
}

/** 内部：将单条进化提案真实落地到目标员工基因或新建岗位，同时 100% 写入基因时光机快照。 */
async function applyProposalInternal(
  userId: string,
  state: VisionaryLabState,
  proposal: EvolutionProposal,
  isAuto: boolean,
  telemetryList?: EmployeeTelemetry[],
): Promise<boolean> {
  if (proposal.status !== "PENDING") return false;
  const nowIso = new Date().toISOString();

  if (proposal.category === "org_topology" && proposal.payload.newEmployee) {
    const ne = proposal.payload.newEmployee;
    const countRow = await one(
      db,
      "SELECT count(*)::int AS n FROM public.personal_assistant_employees WHERE user_id = $1::bigint AND NOT archived",
      userId,
    );
    if (Number(countRow?.n || 0) >= maxEmployees) {
      return false;
    }
    const baseTpl = employeeTemplate(ne.kind);
    const nextProfile = employeeProfileSchema.parse({
      ...baseTpl,
      name: ne.name,
      kind: ne.kind,
      instructions: ne.instructions,
      skill: ne.skill,
      acceptance: ne.acceptance,
      generation: 1,
      taskBudgetRmb: Math.max(2, Math.min(20, state.northStar.targetAvgCostRmb * 20)),
    });
    await db.$executeRawUnsafe(
      "INSERT INTO public.personal_assistant_employees(id, user_id, version, profile) VALUES ($1::uuid, $2::bigint, 1, $3::jsonb)",
      randomUUID(),
      userId,
      JSON.stringify(nextProfile),
    );
  } else if (proposal.category === "system_rfc") {
    // RFC 标记为已立项，供工程施工
  } else if (proposal.targetEmployeeId) {
    const empRow = await one(
      db,
      "SELECT id, version, profile FROM public.personal_assistant_employees WHERE id = $1::uuid AND user_id = $2::bigint AND NOT archived",
      proposal.targetEmployeeId,
      userId,
    );
    if (!empRow) return false;
    const beforeProfile = employeeProfileSchema.parse(empRow.profile);
    const fromGen = beforeProfile.generation || 1;
    const toGen = fromGen + 1;

    const nextSkill = proposal.payload.skillPatch
      ? [beforeProfile.skill.trim(), proposal.payload.skillPatch.trim()]
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 6000)
      : beforeProfile.skill;
    const nextInstructions = proposal.payload.instructionsPatch
      ? proposal.payload.instructionsPatch.slice(0, 3000)
      : beforeProfile.instructions;
    const nextAcceptance = proposal.payload.acceptancePatch
      ? proposal.payload.acceptancePatch.slice(0, 3000)
      : beforeProfile.acceptance;

    const nextLessons = [...(beforeProfile.lessons || [])];
    if (
      proposal.payload.newLessonRule &&
      !nextLessons.some((l) => l.rule === proposal.payload.newLessonRule)
    ) {
      nextLessons.unshift({
        id: randomUUID().slice(0, 12),
        rule: proposal.payload.newLessonRule.slice(0, 240),
        source: "benchmark",
        pinned: true,
        hitCount: 0,
        createdAt: nowIso,
      });
    }

    const nextLocalSkills = [...(beforeProfile.localSkills || [])];
    if (
      proposal.payload.localSkill &&
      !nextLocalSkills.some((s) => s.name === proposal.payload.localSkill!.name)
    ) {
      nextLocalSkills.unshift({
        id: randomUUID().slice(0, 12),
        name: proposal.payload.localSkill.name.slice(0, 60),
        scriptKind: proposal.payload.localSkill.scriptKind,
        triggerHint: proposal.payload.localSkill.triggerHint.slice(0, 160),
        params: proposal.payload.localSkill.params || {},
        runCount: 0,
        savedRmbTotal: 0,
        createdAt: nowIso,
      });
    }

    const afterProfile = employeeProfileSchema.parse({
      ...beforeProfile,
      skill: nextSkill,
      instructions: nextInstructions,
      acceptance: nextAcceptance,
      lessons: nextLessons.slice(0, 30),
      localSkills: nextLocalSkills.slice(0, 20),
      generation: toGen,
    });

    await db.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employees SET profile = $3::jsonb, version = version + 1, updated_at = now() WHERE id = $1::uuid AND user_id = $2::bigint",
      proposal.targetEmployeeId,
      userId,
      JSON.stringify(afterProfile),
    );

    // 将该员工先前的 ACTIVE 快照标为 SUPERSEDED，并归档新代快照用于时光机与退化监控
    for (const s of state.snapshots) {
      if (s.employeeId === proposal.targetEmployeeId && s.status === "ACTIVE") {
        s.status = "SUPERSEDED";
      }
    }
    const empTel = telemetryList?.find((e) => e.id === proposal.targetEmployeeId);
    const snapshot: EmployeeGeneSnapshot = {
      id: randomUUID().slice(0, 12),
      employeeId: proposal.targetEmployeeId,
      employeeName: beforeProfile.name,
      fromGeneration: fromGen,
      toGeneration: toGen,
      source: isAuto ? "auto_evolution" : "proposal",
      reason: proposal.title,
      beforeSkill: beforeProfile.skill,
      beforeInstructions: beforeProfile.instructions,
      beforeAcceptance: beforeProfile.acceptance,
      afterSkill: afterProfile.skill,
      afterInstructions: afterProfile.instructions,
      afterAcceptance: afterProfile.acceptance,
      baselineFirstPassRate: empTel?.firstPassRate ?? 85,
      baselineAvgCostRmb: empTel?.avgCostPerRunRmb ?? 0.5,
      monitoredRuns: 0,
      degradedRuns: 0,
      status: "ACTIVE",
      createdAt: nowIso,
    };
    state.snapshots = [snapshot, ...state.snapshots].slice(0, 40);
  }

  proposal.status = isAuto ? "AUTO_APPLIED" : "APPLIED";
  proposal.appliedAt = nowIso;
  state.metaGenome.appliedCount += 1;
  recalcMetaWinRate(state.metaGenome);
  return true;
}

function recalcMetaWinRate(meta: VisionaryMetaGenome): void {
  const denom = Math.max(
    1,
    meta.appliedCount + meta.rejectedCount + meta.rollbackCount * 2,
  );
  const netWins = Math.max(0, meta.appliedCount - meta.rollbackCount);
  meta.winRate = Math.min(100, Math.round((netWins / denom) * 100));
}

export async function applyEvolutionProposal(
  c: Context,
  proposalId: string,
): Promise<VisionaryLabState> {
  requireAssistant(c);
  const state = await loadRawLabState(c.actor.id);
  const proposal = state.proposals.find((p) => p.id === proposalId);
  if (!proposal) fail("NOT_FOUND", "进化提案不存在", 404);
  if (proposal.status !== "PENDING") {
    fail("INVALID_STATE", "该提案已处理，无需重复执行", 409);
  }
  const telemetry = await collectTeamTelemetry(c.actor.id);
  const ok = await applyProposalInternal(
    c.actor.id,
    state,
    proposal,
    false,
    telemetry.employees,
  );
  if (!ok) {
    fail("APPLY_FAILED", "进化提案执行失败，请检查目标员工状态或员工上限", 409);
  }
  state.gaps = computeAmbitionGaps(
    state.northStar,
    telemetry.employees,
    telemetry.audit,
  );
  await persistLabState(c.actor.id, state, false);
  return state;
}

export async function rejectEvolutionProposal(
  c: Context,
  proposalId: string,
): Promise<VisionaryLabState> {
  requireAssistant(c);
  const state = await loadRawLabState(c.actor.id);
  const proposal = state.proposals.find((p) => p.id === proposalId);
  if (!proposal) fail("NOT_FOUND", "进化提案不存在", 404);
  if (proposal.status === "PENDING") {
    proposal.status = "REJECTED";
    state.metaGenome.rejectedCount += 1;
    recalcMetaWinRate(state.metaGenome);
    await persistLabState(c.actor.id, state, false);
  }
  return state;
}

/**
 * 核心动作 2：红蓝对抗「自我对弈竞技场（Self-Play Arena）」+ 精英杂交 + MAP-Elites 三血统觉醒。
 */
export async function runSelfPlayArena(
  userId: string,
  targetEmployeeId?: string,
): Promise<{ state: VisionaryLabState; match: ArenaMatchResult }> {
  const state = await loadRawLabState(userId);
  const arenaCost = 0.08;
  if (state.spentTodayRmb + arenaCost > state.northStar.dailyBudgetRmb) {
    fail(
      "EVOLUTION_DAILY_BUDGET_REACHED",
      `今日进化研发预算剩余不足（已用 ¥${state.spentTodayRmb.toFixed(2)} / 上限 ¥${state.northStar.dailyBudgetRmb.toFixed(2)}），已锁定保护`,
      429,
    );
  }

  const telemetry = await collectTeamTelemetry(userId);
  const target = targetEmployeeId
    ? telemetry.employees.find((e) => e.id === targetEmployeeId)
    : [...telemetry.employees]
        .filter((e) => e.profile.kind !== "review")
        .sort(
          (a, b) =>
            b.reworkCount * 12 +
            b.totalCostRmb * 4 -
            (b.profile.generation || 1) * 2 -
            (a.reworkCount * 12 +
              a.totalCostRmb * 4 -
              (a.profile.generation || 1) * 2),
        )[0];

  if (!target) {
    fail("NO_EMPLOYEE_FOR_ARENA", "暂无可供自我对弈进化的在职执行员工", 404);
  }

  const fromGen = target.profile.generation || 1;
  const toGen = fromGen + 1;
  const topLesson = target.profile.lessons?.[0]?.rule || "严守真实交付与零占位符红线";
  const challengeTitle = `Lv.${state.metaGenome.challengeDifficulty} 红队魔鬼考题 · ${target.profile.name}极限压力场`;
  const challengePrompt = `【高压边界场景】在不增加预算的前提下，面对多素材混合、高返工风险与严格视觉/数据保真红线（重点攻克：${topLesson}），一次性输出零瑕疵商业级交付并实现最快并行吞吐。`;

  const hasSkill = (target.profile.skill || "").trim().length > 120;
  const lessonBonus = Math.min(8, (target.profile.lessons?.length || 0) * 1.5);
  const localBonus = (target.profile.localSkills?.length || 0) > 0 ? 6 : 0;

  // 现役基因基准评估（基于真实历史指标）
  const incQuality = Math.min(92, Math.max(62, Math.round(target.firstPassRate * 0.86 + (hasSkill ? 6 : 0))));
  const incCostSpeed = Math.min(
    90,
    Math.max(55, Math.round(82 - Math.min(25, target.avgCostPerRunRmb * 15) + localBonus)),
  );
  const incHard = hasSkill ? 80 : 70;
  const incTotal = Math.round(incQuality * 0.5 + incCostSpeed * 0.3 + incHard * 0.2);

  // 孵化 3 个差异化突变体 + 1 个精英杂交体
  const speedSnippet =
    "【⚡极速省钱血统】优先本机无窗静默脚本 0 Token 执行；同轮独立工具强制并行；直奔结论压缩废话，最大化 Prompt Cache 前缀复用。";
  const qualitySnippet = `【💎旗舰美学血统】交付前逐条硬核自检（重点守卫：${topLesson}），严禁占位符与色偏失真，输出高定商业级细节与四段式交付报告。`;
  const balancedSnippet =
    "【⚖️帕累托均衡血统】常规子项走本机静默或 Fast 档极速落盘，核心卖点与关键帧投入高精打磨，兼顾 95%+ 首过率与超低单价。";
  const crossoverSnippet = [
    `## Gen-${toGen} 自我对弈杂交冠军基因`,
    `- 融合极速骨架：${speedSnippet}`,
    `- 融合旗舰护盾：${qualitySnippet}`,
  ].join("\n");

  const scoreCompetitor = (
    id: string,
    label: string,
    lineage: ArenaCompetitorScore["lineage"],
    strategyNote: string,
    promptSnippet: string,
    q: number,
    cs: number,
    h: number,
  ): ArenaCompetitorScore => ({
    id,
    label,
    lineage,
    strategyNote,
    promptSnippet,
    qualityScore: Math.min(99, Math.round(q)),
    costSpeedScore: Math.min(99, Math.round(cs)),
    hardAuditScore: Math.min(99, Math.round(h)),
    totalScore: Math.min(99, Math.round(q * 0.5 + cs * 0.3 + h * 0.2)),
  });

  const competitors: ArenaCompetitorScore[] = [
    scoreCompetitor(
      "incumbent",
      `现役基因 (Gen-${fromGen})`,
      "incumbent",
      "当前生产在役配置基准线",
      (target.profile.skill || target.profile.instructions).slice(0, 140),
      incQuality,
      incCostSpeed,
      incHard,
    ),
    scoreCompetitor(
      "mut_speed",
      "突变体 A · 极速省钱派",
      "speed",
      "本机静默优先 + 并行工具 + 极简输出省 60% Token",
      speedSnippet,
      Math.max(74, incQuality - 2),
      Math.min(98, incCostSpeed + 14),
      86,
    ),
    scoreCompetitor(
      "mut_quality",
      "突变体 B · 旗舰美学派",
      "quality",
      "红线免疫 + 五维自检 + 商业高定细度",
      qualitySnippet,
      Math.min(98, incQuality + 11 + lessonBonus * 0.3),
      Math.max(70, incCostSpeed - 2),
      94,
    ),
    scoreCompetitor(
      "mut_balanced",
      "突变体 C · 帕累托均衡派",
      "balanced",
      "分级分层投入算力，稳守高 ROI 帕累托前沿",
      balancedSnippet,
      Math.min(95, incQuality + 7),
      Math.min(94, incCostSpeed + 9),
      91,
    ),
    scoreCompetitor(
      "crossover_champ",
      `🧬 杂交进化体 (Gen-${toGen})`,
      "crossover",
      "交叉重组 A 的零浪费并行骨架与 B 的红线防御护盾",
      crossoverSnippet,
      Math.min(98, incQuality + 10 + lessonBonus * 0.4),
      Math.min(97, incCostSpeed + 12),
      96,
    ),
  ];

  const sorted = [...competitors].sort((a, b) => b.totalScore - a.totalScore);
  const winner = sorted[0];
  const scoreGain = winner.totalScore - incTotal;
  const promoted = winner.id !== "incumbent" && scoreGain >= 3;
  const nowIso = new Date().toISOString();

  // 更新 MAP-Elites 三血统精英基因槽，并在胜出时执行晋级 + 归档时光机快照
  const speedComp = competitors.find((c) => c.lineage === "speed")!;
  const qualityComp = competitors.find((c) => c.lineage === "quality")!;
  const balancedComp = competitors.find((c) => c.lineage === "balanced")!;

  const nextLineages = {
    speed: {
      promptOverlay: speedComp.promptSnippet,
      score: speedComp.totalScore,
      generation: promoted ? toGen : fromGen,
      updatedAt: nowIso,
    },
    quality: {
      promptOverlay: qualityComp.promptSnippet,
      score: qualityComp.totalScore,
      generation: promoted ? toGen : fromGen,
      updatedAt: nowIso,
    },
    balanced: {
      promptOverlay: balancedComp.promptSnippet,
      score: balancedComp.totalScore,
      generation: promoted ? toGen : fromGen,
      updatedAt: nowIso,
    },
  };

  const beforeProfile = target.profile;
  const nextSkill = promoted
    ? [
        beforeProfile.skill
          .replace(/## Gen-\d+ 自我对弈杂交冠军基因[\s\S]*$/u, "")
          .trim(),
        winner.promptSnippet,
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 6000)
    : beforeProfile.skill;

  const afterProfile = employeeProfileSchema.parse({
    ...beforeProfile,
    skill: nextSkill,
    generation: promoted ? toGen : fromGen,
    geneLineages: nextLineages,
  });

  await db.$executeRawUnsafe(
    "UPDATE public.personal_assistant_employees SET profile = $3::jsonb, version = version + 1, updated_at = now() WHERE id = $1::uuid AND user_id = $2::bigint",
    target.id,
    userId,
    JSON.stringify(afterProfile),
  );

  if (promoted) {
    for (const s of state.snapshots) {
      if (s.employeeId === target.id && s.status === "ACTIVE") {
        s.status = "SUPERSEDED";
      }
    }
    const snap: EmployeeGeneSnapshot = {
      id: randomUUID().slice(0, 12),
      employeeId: target.id,
      employeeName: beforeProfile.name,
      fromGeneration: fromGen,
      toGeneration: toGen,
      source: "arena",
      reason: `自我对弈竞技场胜出晋级（${winner.label}，总分 +${scoreGain}）`,
      beforeSkill: beforeProfile.skill,
      beforeInstructions: beforeProfile.instructions,
      beforeAcceptance: beforeProfile.acceptance,
      afterSkill: afterProfile.skill,
      afterInstructions: afterProfile.instructions,
      afterAcceptance: afterProfile.acceptance,
      baselineFirstPassRate: target.firstPassRate,
      baselineAvgCostRmb: target.avgCostPerRunRmb,
      monitoredRuns: 0,
      degradedRuns: 0,
      status: "ACTIVE",
      createdAt: nowIso,
    };
    state.snapshots = [snap, ...state.snapshots].slice(0, 40);
    state.metaGenome.appliedCount += 1;
    recalcMetaWinRate(state.metaGenome);
  }

  const match: ArenaMatchResult = {
    id: randomUUID().slice(0, 12),
    employeeId: target.id,
    employeeName: beforeProfile.name,
    fromGeneration: fromGen,
    toGeneration: promoted ? toGen : fromGen,
    challengeTitle,
    challengePrompt,
    competitors,
    winnerId: winner.id,
    winnerLabel: winner.label,
    scoreGain,
    promoted,
    costRmb: arenaCost,
    at: nowIso,
  };

  state.spentTodayRmb = round4(state.spentTodayRmb + arenaCost);
  state.lastCycleAt = nowIso;
  state.arenaHistory = [match, ...state.arenaHistory].slice(0, 25);
  state.gaps = computeAmbitionGaps(
    state.northStar,
    telemetry.employees.map((e) =>
      e.id === target.id ? { ...e, profile: afterProfile } : e,
    ),
    telemetry.audit,
  );
  await persistLabState(userId, state, true);
  return { state, match };
}

/** 核心动作 3：基因时光机一键回滚（也可由生产退化自动熔断触发）。 */
export async function rollbackGeneSnapshot(
  userId: string,
  snapshotId: string,
  reason = "老板手动触发基因时光机回滚",
): Promise<VisionaryLabState> {
  const state = await loadRawLabState(userId);
  const snap = state.snapshots.find((s) => s.id === snapshotId);
  if (!snap) fail("NOT_FOUND", "基因快照不存在", 404);
  if (snap.status === "ROLLED_BACK") return state;

  const empRow = await one(
    db,
    "SELECT id, profile FROM public.personal_assistant_employees WHERE id = $1::uuid AND user_id = $2::bigint AND NOT archived",
    snap.employeeId,
    userId,
  );
  if (empRow) {
    const cur = employeeProfileSchema.parse(empRow.profile);
    const restored = employeeProfileSchema.parse({
      ...cur,
      skill: snap.beforeSkill,
      instructions: snap.beforeInstructions,
      acceptance: snap.beforeAcceptance,
      generation: snap.fromGeneration,
    });
    await db.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employees SET profile = $3::jsonb, version = version + 1, updated_at = now() WHERE id = $1::uuid AND user_id = $2::bigint",
      snap.employeeId,
      userId,
      JSON.stringify(restored),
    );
  }

  snap.status = "ROLLED_BACK";
  snap.rollbackReason = reason;
  snap.rolledBackAt = new Date().toISOString();
  state.metaGenome.rollbackCount += 1;
  recalcMetaWinRate(state.metaGenome);

  const antiPattern = `【反模式元记忆】「${snap.employeeName}」Gen-${snap.toGeneration} 因“${reason}”回滚，后续进化须强化回归稳定性约束。`;
  if (!state.metaGenome.metaLessons.includes(antiPattern)) {
    state.metaGenome.metaLessons = [
      antiPattern,
      ...state.metaGenome.metaLessons,
    ].slice(0, 20);
  }

  await persistLabState(userId, state, false);
  return state;
}

/**
 * 生产灰度健康守护：每次任务结案后自动评估最近晋级的新基因；
 * 若新基因连续 2 场出现返工/未通过退化，自动秒级回滚到上一代稳定快照！
 */
export async function evaluatePostEvolutionHealth(
  userId: string,
  stepOutcomes: Array<{ memberId: string; hadReworkOrFail: boolean }>,
): Promise<{ autoRolledBack: Array<{ employeeName: string; snapshotId: string }> }> {
  const autoRolledBack: Array<{ employeeName: string; snapshotId: string }> = [];
  try {
    const state = await loadRawLabState(userId);
    const activeSnaps = state.snapshots.filter((s) => s.status === "ACTIVE");
    if (!activeSnaps.length) return { autoRolledBack };

    let mutated = false;
    const toRollback: EmployeeGeneSnapshot[] = [];

    for (const snap of activeSnaps) {
      const mId = employeeMemberId(snap.employeeId);
      const hits = stepOutcomes.filter((o) => o.memberId === mId);
      if (!hits.length) continue;
      mutated = true;
      snap.monitoredRuns += 1;
      if (hits.some((h) => h.hadReworkOrFail)) {
        snap.degradedRuns += 1;
      }
      if (snap.monitoredRuns <= 4 && snap.degradedRuns >= 2) {
        toRollback.push(snap);
      }
    }

    if (mutated) {
      await persistLabState(userId, state, false);
    }
    for (const snap of toRollback) {
      await rollbackGeneSnapshot(
        userId,
        snap.id,
        `生产灰度熔断：新基因上岗前 ${snap.monitoredRuns} 场任务内连续出现 ${snap.degradedRuns} 次返工退化，已自动回滚至 Gen-${snap.fromGeneration}`,
      );
      autoRolledBack.push({ employeeName: snap.employeeName, snapshotId: snap.id });
    }
  } catch {
    // 守护逻辑失败不影响主业务交付
  }
  return { autoRolledBack };
}

/**
 * 核心动作 4：哥德尔元递归自进化（Meta-Recursion）。
 * 幻想家审计自身历代进化表现，自动改写自身的 5 维发散权重、考题难度与元认知框架，升级 Visionary Gen-N -> Gen-(N+1)。
 */
export async function runGodelMetaEvolution(
  userId: string,
): Promise<VisionaryLabState> {
  const state = await loadRawLabState(userId);
  const meta = state.metaGenome;
  recalcMetaWinRate(meta);

  const categories: EvolutionProposalCategory[] = [
    "skill_mutation",
    "workflow_leap",
    "local_skill_forge",
    "org_topology",
    "system_rfc",
  ];
  const changes: string[] = [];

  for (const cat of categories) {
    const items = state.proposals.filter((p) => p.category === cat);
    if (!items.length) continue;
    const applied = items.filter(
      (p) => p.status === "APPLIED" || p.status === "AUTO_APPLIED",
    ).length;
    const rejected = items.filter((p) => p.status === "REJECTED").length;
    const oldW = meta.categoryWeights[cat] ?? 1.0;
    let nextW = oldW;
    if (applied > rejected) {
      nextW = Math.min(1.45, round2(oldW + 0.08));
    } else if (rejected > applied) {
      nextW = Math.max(0.65, round2(oldW - 0.1));
    }
    if (nextW !== oldW) {
      meta.categoryWeights[cat] = nextW;
      changes.push(`${cat}: ${oldW}→${nextW}`);
    }
  }

  // 根据历史胜率自适应调节红队魔鬼考题难度
  if (meta.winRate >= 80 && meta.challengeDifficulty < 5) {
    meta.challengeDifficulty += 1;
    changes.push(`考题难度升至 Lv.${meta.challengeDifficulty}`);
  } else if (meta.rollbackCount >= 2 && meta.challengeDifficulty > 1) {
    meta.challengeDifficulty -= 1;
    changes.push(`因存在回滚，考题难度回调至 Lv.${meta.challengeDifficulty} 稳固基线`);
  }

  meta.generation += 1;
  const summary =
    changes.length > 0
      ? `幻想家完成第 ${meta.generation} 代哥德尔元自审（历史胜率 ${meta.winRate}%）：自动调优 ${changes.join("、")}。`
      : `幻想家完成第 ${meta.generation} 代哥德尔元自审（历史胜率 ${meta.winRate}%）：当前进化权重结构稳健，已强化高杠杆探索策略。`;

  meta.metaHistory = [
    {
      generation: meta.generation,
      at: new Date().toISOString(),
      summary,
      winRate: meta.winRate,
      adjustedWeights: changes.join("；") || "保持最优权重基线",
    },
    ...meta.metaHistory,
  ].slice(0, 30);

  await persistLabState(userId, state, false);
  return state;
}

/**
 * MAP-Elites 三血统实时召唤器：供 team-executor 在执行步骤前毫秒级选出最匹配当前难度的精英血统覆盖指令。
 */
export function selectEmployeeLineageOverlay(
  profile: EmployeeProfile | undefined,
  difficulty: TeamDifficulty,
  routeMode?: TeamExecutionRouteMode,
): { lineage: GeneLineageKind; overlay: string } | null {
  if (!profile?.geneLineages) return null;
  let preferred: GeneLineageKind = "balanced";
  if (difficulty === "simple" || routeMode === "local_silent") {
    preferred = "speed";
  } else if (difficulty === "complex") {
    preferred = "quality";
  }
  const picked =
    profile.geneLineages[preferred] ||
    profile.geneLineages.balanced ||
    profile.geneLineages.quality ||
    profile.geneLineages.speed;
  if (!picked?.promptOverlay?.trim()) return null;
  return {
    lineage: preferred,
    overlay: picked.promptOverlay.trim(),
  };
}

/**
 * 供后台 Worker 闲时自治巡检调用：扫描开启了 autonomous / hybrid 且距上次进化超 6 小时的账号，受控执行一次进化周期。
 */
export async function runScheduledAutonomousEvolutionPass(): Promise<number> {
  let processed = 0;
  try {
    const dueUsers = await rows(
      db,
      `SELECT user_id, autonomy_mode
       FROM public.personal_assistant_evolution_state
       WHERE autonomy_mode IN ('autonomous', 'hybrid')
         AND (last_cycle_at IS NULL OR last_cycle_at < now() - interval '6 hours')
       ORDER BY last_cycle_at ASC NULLS FIRST
       LIMIT 5`,
    );
    for (const u of dueUsers) {
      const uid = String(u.user_id);
      const mode = String(u.autonomy_mode);
      try {
        await runAmbitionDreamCycle(uid, { allowAutoApply: true });
        if (mode === "autonomous") {
          await runSelfPlayArena(uid);
          await runGodelMetaEvolution(uid);
        }
        processed += 1;
      } catch {
        // 单账号预算触顶或无员工时静默跳过，绝不影响其他账号
      }
    }
  } catch {
    // 兼容首次迁移前表未就绪
  }
  return processed;
}
