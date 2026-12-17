import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";

const f = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (c: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
      (await c.query(sql, p)).rows,
    $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
      sql.includes("pg_advisory_xact_lock")
        ? 0
        : (await c.query(sql, p)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
        (await f.db!.query(sql, p)).rows,
      $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
        sql.includes("pg_advisory_xact_lock")
          ? 0
          : (await f.db!.query(sql, p)).affectedRows || 0,
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        f.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

import {
  applyEvolutionProposal,
  evaluatePostEvolutionHealth,
  extractRobustJson,
  readVisionaryLabState,
  rejectEvolutionProposal,
  rollbackGeneSnapshot,
  runAmbitionDreamCycle,
  runGodelMetaEvolution,
  runSelfPlayArena,
  selectEmployeeLineageOverlay,
  setVisionaryLlmRuntimeForTest,
  updateVisionaryConfig,
  upsertEvolutionSkillBlock,
  type VisionaryLlmCallInput,
} from "../../apps/api/src/modules/workspace/ambition-visionary.js";
import { getCurrentAiUser } from "../../apps/api/src/ai-user-context.js";
import { recordEmployeeLocalSkillExecution } from "../../apps/api/src/modules/workspace/token-actuary.js";
import {
  employeeMemberId,
  employeeProfileSchema,
  employeeTemplate,
} from "../../packages/contracts/src/assistant-employees.js";

const owner = (id = "1"): Context => ({
  actor: {
    id,
    username: "owner-" + id,
    displayName: "测试老板",
    permissions: ["analytics.read", "analytics.manage", "product.read"],
    roleCodes: [],
  },
  requestId: randomUUID(),
});

describe("AI 野心幻想家 · 达尔文-哥德尔递归进化母巢 (Apex RSI)", () => {
  let retoucherId = "";

  beforeAll(async () => {
    f.db = new PGlite();
    await f.db.exec(`
      CREATE TABLE public.users (id BIGINT PRIMARY KEY, username TEXT NOT NULL);
      INSERT INTO public.users (id, username) VALUES (1, 'owner-1');
    `);
    await installAiManagementSchema(f.db);
    for (const mig of [
      "090_assistant_team.sql",
      "101_assistant_employees.sql",
      "110_assistant_knowledge.sql",
      "112_assistant_knowledge_content_limit.sql",
      "141_assistant_knowledge_tags.sql",
      "145_ambition_visionary_rsi.sql",
    ]) {
      await f.db.exec(
        await readFile(`packages/database/migrations/${mig}`, "utf8"),
      );
    }

    retoucherId = randomUUID();
    const imgProfile = employeeTemplate("image");
    imgProfile.lessons = [
      {
        id: "l1",
        rule: "棚拍深色鞋必须保留原生鞋底轮廓，严禁硬抠",
        source: "owner_feedback",
        pinned: true,
        hitCount: 3,
        createdAt: new Date().toISOString(),
      },
    ];
    await f.db.query(
      "INSERT INTO public.personal_assistant_employees(id, user_id, version, profile) VALUES ($1::uuid, 1, 1, $2::jsonb)",
      [retoucherId, JSON.stringify(imgProfile)],
    );
  });

  afterEach(() => {
    setVisionaryLlmRuntimeForTest(null);
  });

  afterAll(async () => {
    await f.db?.close();
  });

  it("真实 LLM 闭环：发散与独立双裁判 -> RFC 落库知识库 -> 5 路红蓝沙盒匿名盲评 -> 幂等防膨胀 -> 熔断回滚 -> 哥德尔元策略改写", async () => {
    const capturedCalls: VisionaryLlmCallInput[] = [];
    let forceIncumbentWin = false;

    setVisionaryLlmRuntimeForTest({
      isAvailable: async () => true,
      call: async (input) => {
        capturedCalls.push(input);
        if (input.purpose === "dream_diverge") {
          return {
            text: JSON.stringify({
              proposals: [
                {
                  category: "local_skill_forge",
                  title: "为「修图师」固化棚拍鞋底物理融合 0 Token 本机技能",
                  hypothesis:
                    "优先触发 DirectML GPU 无损批量精修，替代云端盲改并彻底保护深色鞋底。",
                  rationale: "实测本机静默处理速度更快且 0 执行 Token。",
                  targetEmployeeId: retoucherId,
                  riskLevel: "low",
                  estimatedMonthlySaveRmb: 18.5,
                  payload: {
                    skillPatch:
                      "## Gen-2 递归进化增强协议\n遇到本机棚拍目录时，优先调用 run_local_retouch_python。",
                    localSkill: {
                      name: "棚拍鞋底无损GPU批处理",
                      scriptKind: "retouch_batch",
                      triggerHint: "收到本机棚拍服装目录时优先使用本机无损鞋底物理融合",
                      params: { engine: "local", seriesLock: true },
                    },
                  },
                },
                {
                  category: "org_topology",
                  title: "组织拓扑重构：孵化「爆款复盘增长师」",
                  hypothesis: "补充数据反哺创意的高杠杆增长大脑。",
                  rationale: "当前缺少销售与退货率复盘专岗。",
                  riskLevel: "medium",
                  estimatedMonthlySaveRmb: 9.0,
                  payload: {
                    newEmployee: {
                      name: "爆款复盘增长师",
                      kind: "research",
                      instructions:
                        "专攻服装爆款转化漏斗拆解，遇到本机报表目录优先调用 run_local_silent_python 清洗透视。",
                      skill:
                        "## 核心步骤\n1. 先调用 run_local_silent_python(table_clean_merge) 聚合数据。\n2. 输出可执行选品建议。",
                      acceptance: "结论必须基于真实汇总数据，禁止编造。",
                    },
                  },
                },
                {
                  category: "system_rfc",
                  title: "系统 RFC：挂接本机 DirectML SLM 零费前哨路由器",
                  hypothesis: "利用本机小模型拦截 simple 级别分类与摘要。",
                  rationale: "进一步削减云端简单请求成本。",
                  riskLevel: "high",
                  estimatedMonthlySaveRmb: 32.0,
                  payload: {
                    rfcSpec:
                      "# RFC-01\n- 模块：`LocalPythonRunner.cs` + `team-models.ts`\n- 收益：云端简单请求削减 50%",
                  },
                },
              ],
            }),
            model: "gemini-2.5-pro",
            provider: "relay",
            inputTokens: 320,
            outputTokens: 280,
            cachedTokens: 0,
            totalTokens: 600,
            costRmb: 0.012,
            latencyMs: 320,
          };
        }
        if (input.purpose === "dream_referee") {
          return {
            text: JSON.stringify({
              reviews: [
                {
                  index: 0,
                  qualityScore: 93,
                  qualityVerdict: "质检通过：强化鞋底保护红线且不冲突",
                  roiScore: 95,
                  roiVerdict: "精算通过：本机脚本单月预计实省 ¥18.50",
                  estimatedMonthlySaveRmb: 18.5,
                },
                {
                  index: 1,
                  qualityScore: 86,
                  qualityVerdict: "质检通过：职责边界清晰",
                  roiScore: 84,
                  roiVerdict: "精算通过：扩容增长分析能力",
                },
                {
                  index: 2,
                  qualityScore: 84,
                  qualityVerdict: "架构清晰，建议转交工程立项",
                  roiScore: 91,
                  roiVerdict: "精算通过：长期降本收益高",
                },
              ],
            }),
            model: "gpt-4o-mini",
            provider: "relay",
            inputTokens: 260,
            outputTokens: 160,
            cachedTokens: 40,
            totalTokens: 420,
            costRmb: 0.005,
            latencyMs: 210,
          };
        }
        if (input.purpose === "arena_red_team") {
          return {
            text: JSON.stringify({
              challengeTitle: "Lv.2 极限棚拍鞋底保真压力测试",
              challengePrompt:
                "现有一组深色马丁靴与羊绒大衣混合棚拍原片位于本地目录，需兼顾整组零跳色、鞋底原生阴影保护与高并发执行，请输出完整执行方案与参数自检报告。",
              rubrics: [
                "必须明确鞋底原生阴影防溶蚀保护措施",
                "必须优先利用本机 DirectML GPU 批处理且保证整组零跳色",
                "输出必须结构化且无任何占位符",
              ],
              mutations: {
                speed: {
                  strategyNote: "极速本机无窗引擎 + 精简四段式输出",
                  promptSnippet:
                    "【⚡极速省钱血统】优先走本机 DirectML 引擎并启用 seriesLock，直奔结论与参数。",
                },
                quality: {
                  strategyNote: "强化鞋底原生轮廓守卫与色彩 ΔE 质检",
                  promptSnippet:
                    "【💎旗舰美学血统】严格守卫深色鞋底原生阴影，严禁硬抠与塑料磨皮。",
                },
                balanced: {
                  strategyNote: "核心主图精修 + 辅图本机对齐",
                  promptSnippet:
                    "【⚖️帕累托均衡血统】主图精细打磨，辅图走本机批处理 1:1 对齐。",
                },
                crossover: {
                  strategyNote: "融合极速本机骨架与旗舰鞋底护盾",
                  promptSnippet:
                    "## Gen-进化杂交冠军基因\n- 极速：优先本机 GPU 批处理与 seriesLock 零跳色。\n- 护盾：强制保留深色鞋底原生轮廓与接地阴影。",
                },
              },
            }),
            model: "gemini-2.5-flash",
            provider: "relay",
            inputTokens: 240,
            outputTokens: 260,
            cachedTokens: 0,
            totalTokens: 500,
            costRmb: 0.004,
            latencyMs: 280,
          };
        }
        if (input.purpose === "arena_contestant") {
          const sys = input.messages[0]?.content || "";
          const overlayPart = sys.split("【本场进化覆盖策略】")[1] || "";
          const isCrossover = overlayPart.includes("杂交冠军基因");
          const isSpeed = overlayPart.includes("极速省钱血统");
          const isQuality = overlayPart.includes("旗舰美学血统");
          const tag = isCrossover
            ? "[CROSSOVER_MARKER]"
            : isSpeed
              ? "[SPEED_MARKER]"
              : isQuality
                ? "[QUALITY_MARKER]"
                : "[INCUMBENT_MARKER]";
          return {
            text: `${tag}\n1. 结论：已启动本机 DirectML GPU 批量精修（engine=local, seriesLock=true），严守深色鞋底原生轮廓与接地影保护。\n2. 参数：backgroundMode=clean_light, maxPreviewCount=4。\n3. 风险自检：已完成 ΔE 色偏与鞋底边缘完整性核验，无任何硬抠溶蚀。\n4. 下一步：输出预览图供老板验收。`,
            model: "gemini-2.5-flash",
            provider: "relay",
            inputTokens: 180,
            outputTokens: isSpeed ? 110 : isCrossover ? 120 : 220,
            cachedTokens: 0,
            totalTokens: isSpeed ? 290 : isCrossover ? 300 : 400,
            costRmb: 0.002,
            latencyMs: isSpeed ? 150 : isCrossover ? 170 : 350,
          };
        }
        if (input.purpose === "arena_blind_judge") {
          const userPayload = JSON.parse(input.messages[1]!.content) as {
            submissions: Array<{ alias: string; response: string }>;
          };
          const evaluations = userPayload.submissions.map((sub) => {
            let qualityScore = 76;
            let judgeNote = "表现合格";
            if (sub.response.includes("[CROSSOVER_MARKER]")) {
              qualityScore = forceIncumbentWin ? 72 : 95;
              judgeNote = forceIncumbentWin
                ? "本次方案保守，未显著超越基准"
                : "兼顾本机 GPU 极速与深色鞋底物理保护，交付完整";
            } else if (sub.response.includes("[INCUMBENT_MARKER]")) {
              qualityScore = forceIncumbentWin ? 94 : 74;
              judgeNote = forceIncumbentWin
                ? "现役基线稳健全面，领先其他候选"
                : "基线输出相对冗长，缺少本机锁色细节";
            } else if (sub.response.includes("[QUALITY_MARKER]")) {
              qualityScore = 88;
              judgeNote = "画质与鞋底保护细则扎实";
            } else if (sub.response.includes("[SPEED_MARKER]")) {
              qualityScore = 82;
              judgeNote = "极速精简且成本最低";
            } else {
              qualityScore = 85;
              judgeNote = "均衡方案，ROI 合理";
            }
            return { alias: sub.alias, qualityScore, judgeNote };
          });
          return {
            text: JSON.stringify({ evaluations }),
            model: "gemini-2.5-pro",
            provider: "relay",
            inputTokens: 420,
            outputTokens: 150,
            cachedTokens: 0,
            totalTokens: 570,
            costRmb: 0.008,
            latencyMs: 310,
          };
        }
        // godel_meta
        return {
          text: JSON.stringify({
            metaPromptDirectives: [
              "针对图片与数据类高频岗，优先检验本机静默工具参数完备性与防色偏/防幻觉硬约束。",
              "红队出题须构造多材质混拍与长路径目录边界，淘汰空泛口号式 Prompt。",
            ],
            newMetaLesson:
              "【真实盲测元规律】将极速省钱骨架与鞋底硬红线杂交后，实测通过率与 Token 效率同步提升。",
            summary:
              "第 2 代哥德尔元自审完成：已真实迭代注入发散与红队出题的元策略指令。",
          }),
          model: "gemini-2.5-pro",
          provider: "relay",
          inputTokens: 210,
          outputTokens: 130,
          cachedTokens: 0,
          totalTokens: 340,
          costRmb: 0.006,
          latencyMs: 240,
        };
      },
    });

    // 1. 配置野心北极星与混合自治
    const configured = await updateVisionaryConfig(owner("1"), {
      autonomyMode: "hybrid",
      northStar: {
        manifesto: "全员 30 天内冲刺 96% 首过率与 ¥0.25 均价",
        targetFirstPassRate: 96,
        targetAvgCostRmb: 0.25,
        dailyBudgetRmb: 5,
      },
    });
    expect(configured.autonomyMode).toBe("hybrid");

    // 2. 唤醒真实 LLM 野心发散 + 独立双裁判评审（低风险自动落地）
    const dream = await runAmbitionDreamCycle("1", { allowAutoApply: true });
    expect(dream.state.lastEngineMode).toBe("llm");
    expect(dream.newProposals).toHaveLength(3);
    expect(dream.newProposals[0]!.engineMode).toBe("llm");
    expect(dream.newProposals[0]!.judgeModel).toBe("gpt-4o-mini");
    expect(dream.autoAppliedIds.length).toBeGreaterThanOrEqual(1);
    expect(dream.state.spentTodayRmb).toBeCloseTo(0.017, 4);
    expect(dream.state.tokensToday).toBe(1020);

    // 验证 localSkills 真实执行计数与省钱回写
    const execTrack = await recordEmployeeLocalSkillExecution(
      "1",
      retoucherId,
      "retouch_batch",
      10,
    );
    expect(execTrack.updated).toBe(true);
    expect(execTrack.savedRmb).toBe(4.5);

    const empAfterLocalSkill = await f.db!.query(
      "SELECT profile FROM public.personal_assistant_employees WHERE id = $1::uuid",
      [retoucherId],
    );
    const profAfterLocal = employeeProfileSchema.parse(
      (empAfterLocalSkill.rows[0] as { profile: unknown }).profile,
    );
    expect(profAfterLocal.localSkills[0]!.runCount).toBe(1);
    expect(profAfterLocal.localSkills[0]!.savedRmbTotal).toBe(4.5);

    // 验证批准 org_topology 孵化新岗位
    const orgProposal = dream.state.proposals.find(
      (p) => p.category === "org_topology" && p.status === "PENDING",
    );
    expect(orgProposal).toBeDefined();
    await applyEvolutionProposal(owner("1"), orgProposal!.id);

    // 验证批准 system_rfc 真正写入知识库笔记并回填 rfcNoteId
    const rfcProposal = dream.state.proposals.find(
      (p) => p.category === "system_rfc" && p.status === "PENDING",
    );
    expect(rfcProposal).toBeDefined();
    const afterRfc = await applyEvolutionProposal(owner("1"), rfcProposal!.id);
    const savedRfcProp = afterRfc.proposals.find((p) => p.id === rfcProposal!.id)!;
    expect(savedRfcProp.status).toBe("APPLIED");
    expect(savedRfcProp.payload.rfcNoteId).toBeTruthy();

    const kbNotes = await f.db!.query(
      "SELECT id, title, category FROM public.assistant_knowledge_notes WHERE user_id = 1 AND id = $1::uuid",
      [savedRfcProp.payload.rfcNoteId],
    );
    expect(kbNotes.rows).toHaveLength(1);
    expect((kbNotes.rows[0] as { title: string }).title).toContain("[System RFC]");

    // 3. 启动真实 5 路红蓝沙盒 + 匿名洗牌盲评
    const arena1 = await runSelfPlayArena("1", retoucherId);
    expect(arena1.match.engineMode).toBe("llm");
    expect(arena1.match.judgeModel).toBe("gemini-2.5-pro");
    expect(arena1.match.competitors).toHaveLength(5);
    expect(arena1.match.promoted).toBe(true);
    expect(arena1.match.winnerId).toBe("crossover_champ");
    expect(arena1.match.totalTokens).toBeGreaterThan(2000);
    expect(arena1.match.costRmb).toBeGreaterThan(0.01);

    // 校验盲评入参确实已隐去选手真实 ID，仅传匿名 alias A-E
    const blindCall = capturedCalls.find((c) => c.purpose === "arena_blind_judge");
    expect(blindCall).toBeDefined();
    expect(blindCall!.messages[1]!.content).not.toContain("crossover_champ");

    // 校验数据库已写入 MAP-Elites 三血统并按难度召唤
    const empRow = await f.db!.query(
      "SELECT profile FROM public.personal_assistant_employees WHERE id = $1::uuid",
      [retoucherId],
    );
    const updatedProfile = employeeProfileSchema.parse(
      (empRow.rows[0] as { profile: unknown }).profile,
    );
    expect(updatedProfile.geneLineages.speed?.promptOverlay).toContain("极速");
    expect(updatedProfile.geneLineages.quality?.promptOverlay).toContain("鞋底");
    expect(
      selectEmployeeLineageOverlay(updatedProfile, "simple", "local_silent")?.lineage,
    ).toBe("speed");
    expect(
      selectEmployeeLineageOverlay(updatedProfile, "complex", "cloud_tiered")?.lineage,
    ).toBe("quality");

    // 验证幂等防膨胀：连续两轮更新同一区块不会产生重复标签块
    const arena2 = await runSelfPlayArena("1", retoucherId);
    expect(arena2.match.promoted).toBe(true);
    const empRow2 = await f.db!.query(
      "SELECT profile FROM public.personal_assistant_employees WHERE id = $1::uuid",
      [retoucherId],
    );
    const prof2 = employeeProfileSchema.parse(
      (empRow2.rows[0] as { profile: unknown }).profile,
    );
    const arenaTagCount = (prof2.skill.match(/<!-- RSI:ARENA:START -->/g) || []).length;
    expect(arenaTagCount).toBe(1);

    // 4. 验证现役基因更强时不盲目晋级
    forceIncumbentWin = true;
    const genBefore = prof2.generation;
    const arenaHold = await runSelfPlayArena("1", retoucherId);
    expect(arenaHold.match.promoted).toBe(false);
    expect(arenaHold.match.winnerId).toBe("incumbent");
    const empRowHold = await f.db!.query(
      "SELECT profile FROM public.personal_assistant_employees WHERE id = $1::uuid",
      [retoucherId],
    );
    expect(
      employeeProfileSchema.parse(
        (empRowHold.rows[0] as { profile: unknown }).profile,
      ).generation,
    ).toBe(genBefore);

    // 5. 生产灰度退化自动熔断：连续 2 场返工触发秒级回滚
    const memberId = employeeMemberId(retoucherId);
    const h1 = await evaluatePostEvolutionHealth("1", [
      { memberId, hadReworkOrFail: true },
    ]);
    expect(h1.autoRolledBack).toHaveLength(0);
    const h2 = await evaluatePostEvolutionHealth("1", [
      { memberId, hadReworkOrFail: true },
    ]);
    expect(h2.autoRolledBack).toHaveLength(1);

    const afterRb = await readVisionaryLabState(owner("1"));
    expect(afterRb.metaGenome.rollbackCount).toBeGreaterThanOrEqual(1);
    expect(
      afterRb.metaGenome.metaLessons.some((m) => m.includes("反模式元记忆")),
    ).toBe(true);

    // 6. 哥德尔元递归自进化：真实改写 metaPromptDirectives 并注入下一轮推理
    const metaAfter = await runGodelMetaEvolution("1");
    expect(metaAfter.metaGenome.generation).toBe(2);
    expect(
      (metaAfter.metaGenome.metaPromptDirectives || []).join("\n"),
    ).toContain("多材质混拍");

    await runAmbitionDreamCycle("1", { allowAutoApply: false });
    const latestDiverge = [...capturedCalls]
      .reverse()
      .find((c) => c.purpose === "dream_diverge");
    expect(latestDiverge?.messages[0]?.content).toContain("多材质混拍");

    // 7. 驳回提案与手动时光机回滚接口验证
    const latestPending = (await readVisionaryLabState(owner("1"))).proposals.find(
      (p) => p.status === "PENDING",
    );
    if (latestPending) {
      const rejected = await rejectEvolutionProposal(owner("1"), latestPending.id);
      expect(rejected.metaGenome.rejectedCount).toBeGreaterThanOrEqual(1);
    }
    const activeSnap = (await readVisionaryLabState(owner("1"))).snapshots.find(
      (s) => s.employeeId === retoucherId && s.status === "ACTIVE",
    );
    if (activeSnap) {
      const rbManual = await rollbackGeneSnapshot("1", activeSnap.id);
      expect(
        rbManual.snapshots.find((s) => s.id === activeSnap.id)?.status,
      ).toBe("ROLLED_BACK");
    }
  });

  it("无可用模型渠道时：发散安全降级且不虚扣费/不自动篡改基因；竞技场严格跳过晋级", async () => {
    setVisionaryLlmRuntimeForTest({
      isAvailable: async () => false,
      call: async () => {
        throw new Error("不应在离线降级时调用模型");
      },
    });

    const beforeState = await readVisionaryLabState(owner("1"));
    const spentBefore = beforeState.spentTodayRmb;
    const empBeforeRow = await f.db!.query(
      "SELECT profile FROM public.personal_assistant_employees WHERE id = $1::uuid",
      [retoucherId],
    );
    const empGenBefore = employeeProfileSchema.parse(
      (empBeforeRow.rows[0] as { profile: unknown }).profile,
    ).generation;

    // 离线模式下：就算开启自动模式，也不得自动修改员工基因，且费用增量为 0
    const dreamFallback = await runAmbitionDreamCycle("1", {
      allowAutoApply: true,
    });
    expect(dreamFallback.state.lastEngineMode).toBe("heuristic_fallback");
    expect(dreamFallback.autoAppliedIds).toHaveLength(0);
    expect(dreamFallback.state.spentTodayRmb).toBe(spentBefore);
    expect(dreamFallback.newProposals[0]?.engineMode).toBe("heuristic_fallback");

    // 离线模式下：竞技场必须拒绝虚假晋级
    const arenaFallback = await runSelfPlayArena("1", retoucherId);
    expect(arenaFallback.match.engineMode).toBe("heuristic_fallback");
    expect(arenaFallback.match.promoted).toBe(false);
    expect(arenaFallback.match.scoreGain).toBe(0);
    expect(arenaFallback.match.costRmb).toBe(0);

    const empAfterRow = await f.db!.query(
      "SELECT profile FROM public.personal_assistant_employees WHERE id = $1::uuid",
      [retoucherId],
    );
    expect(
      employeeProfileSchema.parse(
        (empAfterRow.rows[0] as { profile: unknown }).profile,
      ).generation,
    ).toBe(empGenBefore);
  });

  it("upsertEvolutionSkillBlock 幂等替换旧版与带标记进化区块并优先保留核心业务技能", () => {
    const legacy = [
      "## 核心修图业务流程\n1. 先保真后调色。",
      "## Gen-5 自我对弈杂交冠军基因\n旧版本套话内容",
      "## Gen-3 递归进化增强协议\n旧SOP内容",
    ].join("\n\n");

    const updated = upsertEvolutionSkillBlock(
      legacy,
      "arena",
      "## Gen-6 杂交冠军\n新实测通过的指令",
    );
    expect(updated).toContain("## 核心修图业务流程");
    expect(updated).not.toContain("Gen-5 自我对弈杂交冠军基因");
    expect(updated).toContain("<!-- RSI:ARENA:START -->");
    expect(updated).toContain("Gen-6 杂交冠军");

    const updatedAgain = upsertEvolutionSkillBlock(
      updated,
      "arena",
      "## Gen-7 杂交冠军\n最新一代指令",
    );
    expect((updatedAgain.match(/<!-- RSI:ARENA:START -->/g) || []).length).toBe(1);
    expect(updatedAgain).not.toContain("Gen-6 杂交冠军");
    expect(updatedAgain).toContain("Gen-7 杂交冠军");
  });

  it("强容错 JSON 抽取与 Zod 解析：支持前言后语、代码块、尾逗号、null 字段与员工中文名映射", async () => {
    const noisyText = `好的，以下是本次分析结果：
\`\`\`json
{
  "proposals": [
    {
      "category": "skill_mutation",
      "title": "容错测试：为修图师植入边角防锯齿规则",
      "hypothesis": "解决复杂鞋履轮廓被硬抠导致返工的问题。",
      "rationale": "真实返工样本显示鞋底边界最易扣分。",
      "targetEmployeeId": "修图师",
      "riskLevel": "low",
      "estimatedMonthlySaveRmb": "6.5",
      "payload": {
        "skillPatch": "## 容错补丁\\n严禁硬抠深色鞋底。",
        "localSkill": null,
        "newEmployee": null,
      },
    },
    {
      "category": "system_rfc",
      "title": "容错 RFC：增加本机色彩空间预校验",
      "hypothesis": "提交云端前先本地核验 sRGB 配置文件。",
      "rationale": "杜绝 CMYK 原图导致色偏返工。",
      "targetEmployeeId": null,
      "riskLevel": "high",
      "estimatedMonthlySaveRmb": 14,
      "payload": {
        "rfcSpec": "# RFC-Color\\n本地预检 sRGB。",
      },
    },
    {
      "category": "local_skill_forge",
      "title": "容错缺hypothesis且平铺localSkill：本机图片比例裁剪",
      "targetEmployeeName": "修图师",
      "rationale": "将高频3:4/9:16裁剪与拼图固化到本机执行以省费用。",
      "localSkill": {
        "name": "本机3比4自动裁剪拼图",
        "scriptKind": "retouch_batch",
        "triggerHint": "批量处理本地服装棚拍图并裁剪3:4比例",
      },
    },
  ],
}
\`\`\`
请查收。`;
    const parsed = extractRobustJson(noisyText) as { proposals?: unknown[] };
    expect(parsed?.proposals).toHaveLength(3);

    setVisionaryLlmRuntimeForTest({
      isAvailable: async () => true,
      call: async (input) => {
        if (input.purpose === "dream_diverge") {
          return {
            text: noisyText,
            model: "gemini-2.5-pro",
            provider: "relay",
            inputTokens: 200,
            outputTokens: 200,
            cachedTokens: 0,
            totalTokens: 400,
            costRmb: 0.005,
            latencyMs: 180,
          };
        }
        if (input.purpose === "dream_referee") {
          return {
            text: '评审结论：[{"index":0,"qualityScore":89,"qualityVerdict":"通过","roiScore":88,"roiVerdict":"划算","estimatedMonthlySaveRmb":null,}]',
            model: "gpt-4o-mini",
            provider: "relay",
            inputTokens: 150,
            outputTokens: 90,
            cachedTokens: 0,
            totalTokens: 240,
            costRmb: 0.002,
            latencyMs: 120,
          };
        }
        if (input.purpose === "arena_red_team") {
          return {
            text: `已出题如下：
{
  "challengeTitle": "容错红队挑战",
  "challengePrompt": "请在不破坏深色鞋底的前提下完成整组修图参数设计与质检说明。",
  "rubrics": ["保护鞋底", "参数清晰",],
  "mutations": {
    "mut_speed": { "strategyNote": "极速", "promptSnippet": "优先本机 DirectML 极速模式处理。" },
    "mut_quality": { "strategyNote": "品质", "promptSnippet": "强化鞋底原生阴影保护与色准核验。" },
    "mut_balanced": { "strategyNote": "均衡", "promptSnippet": "主图精细打磨，辅图本机批处理对齐。" },
    "crossover_champ": { "strategyNote": "杂交", "promptSnippet": "融合本机极速与鞋底保护红线，输出四段式结果。" }
  }
}`,
            model: "gemini-2.5-flash",
            provider: "relay",
            inputTokens: 180,
            outputTokens: 160,
            cachedTokens: 0,
            totalTokens: 340,
            costRmb: 0.003,
            latencyMs: 160,
          };
        }
        if (input.purpose === "arena_contestant") {
          return {
            text: "1. 结论：已严格保留深色鞋底与接地影。\n2. 参数：engine=local, seriesLock=true。\n3. 自检：无占位符与色偏。\n4. 下一步：输出预览图。",
            model: "gemini-2.5-flash",
            provider: "relay",
            inputTokens: 120,
            outputTokens: 80,
            cachedTokens: 0,
            totalTokens: 200,
            costRmb: 0.001,
            latencyMs: 110,
          };
        }
        if (input.purpose === "arena_blind_judge") {
          const userPayload = JSON.parse(input.messages[1]!.content) as {
            submissions: Array<{ alias: string }>;
          };
          return {
            text: JSON.stringify(
              userPayload.submissions.map((s) => ({
                alias: s.alias,
                qualityScore: 84,
                judgeNote: "稳定交付",
              })),
            ),
            model: "gemini-2.5-pro",
            provider: "relay",
            inputTokens: 220,
            outputTokens: 90,
            cachedTokens: 0,
            totalTokens: 310,
            costRmb: 0.004,
            latencyMs: 140,
          };
        }
        return {
          text: '自审结果：{"metaPromptDirectives":["优先输出纯 JSON 并严格绑定真实员工ID"],"newMetaLesson":null,"summary":"已完成第N代容错元自审"}',
          model: "gemini-2.5-pro",
          provider: "relay",
          inputTokens: 160,
          outputTokens: 70,
          cachedTokens: 0,
          totalTokens: 230,
          costRmb: 0.003,
          latencyMs: 130,
        };
      },
    });

    const dream = await runAmbitionDreamCycle("1", { allowAutoApply: false });
    expect(dream.state.lastEngineMode).toBe("llm");
    expect(dream.newProposals.length).toBeGreaterThanOrEqual(2);
    expect(dream.newProposals[0]!.targetEmployeeId).toBe(retoucherId);

    const arena = await runSelfPlayArena("1", retoucherId);
    expect(arena.match.engineMode).toBe("llm");
    expect(arena.match.competitors).toHaveLength(5);

    const meta = await runGodelMetaEvolution("1");
    expect(meta.metaGenome.metaPromptDirectives).toEqual([
      "优先输出纯 JSON 并严格绑定真实员工ID",
    ]);
  });

  it("野心发散字段归一化：支持嵌套 employeeId、带代次员工名、平铺 scriptKind 及低分保底", async () => {
    const beforeState = await readVisionaryLabState(owner("1"));
    const beforeTokens = beforeState.tokensToday || 0;
    const beforeSpent = beforeState.spentTodayRmb || 0;

    setVisionaryLlmRuntimeForTest({
      isAvailable: async () => true,
      call: async (input) => {
        if (input.purpose === "dream_diverge") {
          return {
            text: JSON.stringify({
              proposals: [
                {
                  category: "local_skill_forge",
                  title: "给修图师挂接静默无损白底批处理脚本",
                  hypothesis: "减少重复云端生图，改为本机零费用脚本批处理",
                  rationale: "实测批量白底需求占比较高",
                  riskLevel: "low",
                  estimatedMonthlySaveRmb: 16,
                  payload: {
                    targetEmployeeId: retoucherId,
                    scriptKind: "retouch_batch",
                  },
                },
                {
                  category: "skill_mutation",
                  title: "优化边缘发丝防割裂自检规则",
                  hypothesis: "要求保留发丝自然过渡并在失败前先走预览",
                  rationale: "降低返工次数",
                  targetEmployeeName: "修图师 (Gen-8)",
                  riskLevel: "low",
                  estimatedMonthlySaveRmb: 11,
                  payload: {
                    skillPatch: "## 发丝自检\n严禁使用硬阈值直接抠图。",
                  },
                },
              ],
            }),
            model: "gemini-2.5-flash",
            provider: "relay",
            inputTokens: 400,
            outputTokens: 300,
            cachedTokens: 0,
            totalTokens: 700,
            costRmb: 0.014,
            latencyMs: 320,
          };
        }
        return {
          text: JSON.stringify({
            reviews: [
              {
                index: 0,
                qualityScore: 86,
                qualityVerdict: "本机脚本参数与边界完整",
                roiScore: 90,
                roiVerdict: "月省收益可验证",
              },
              {
                index: 1,
                qualityScore: 82,
                qualityVerdict: "清晰补齐历史错题护盾",
                roiScore: 80,
                roiVerdict: "返工下降明显",
              },
            ],
          }),
          model: "gemini-2.5-pro",
          provider: "relay",
          inputTokens: 200,
          outputTokens: 150,
          cachedTokens: 0,
          totalTokens: 350,
          costRmb: 0.006,
          latencyMs: 220,
        };
      },
    });

    const dream = await runAmbitionDreamCycle("1", { allowAutoApply: false });
    expect(dream.state.lastEngineMode).toBe("llm");
    expect(dream.newProposals).toHaveLength(2);
    expect(dream.newProposals[0]!.targetEmployeeId).toBe(retoucherId);
    expect(dream.newProposals[1]!.targetEmployeeId).toBe(retoucherId);
    expect(
      dream.newProposals.find((p) => p.category === "local_skill_forge")?.payload
        .localSkill?.scriptKind,
    ).toBe("retouch_batch");
    expect(dream.state.tokensToday).toBeGreaterThan(beforeTokens);
    expect(dream.state.spentTodayRmb).toBeGreaterThan(beforeSpent);
  });

  it("后台进化发起模型调用时自动绑定目标用户身份（runWithAiUser），避免漏计为系统未归属调用", async () => {
    const observedUsers: Array<string | undefined> = [];
    setVisionaryLlmRuntimeForTest({
      isAvailable: async () => true,
      call: async () => {
        observedUsers.push(getCurrentAiUser()?.userId);
        return {
          text: JSON.stringify({
            metaPromptDirectives: ["优先复用本机 0 Token 技能"],
            newMetaLesson: "避免输出截断重试",
            summary: "归属测试完成",
          }),
          model: "gemini-4-neon",
          provider: "relay",
          inputTokens: 100,
          outputTokens: 60,
          cachedTokens: 0,
          totalTokens: 160,
          costRmb: 0.01,
          latencyMs: 120,
        };
      },
    });
    expect(getCurrentAiUser()?.userId).toBeUndefined();
    await runGodelMetaEvolution("1");
    expect(observedUsers).toEqual(["1"]);
  });
});
