import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
  readVisionaryLabState,
  rejectEvolutionProposal,
  rollbackGeneSnapshot,
  runAmbitionDreamCycle,
  runGodelMetaEvolution,
  runSelfPlayArena,
  selectEmployeeLineageOverlay,
  updateVisionaryConfig,
} from "../../apps/api/src/modules/workspace/ambition-visionary.js";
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

  afterAll(async () => {
    await f.db?.close();
  });

  it("全闭环：野心发散与双裁判博弈 -> 竞技场盲测觉醒三血统 -> 退化自动熔断回滚 -> 哥德尔元递归自进化", async () => {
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
    expect(configured.northStar.targetFirstPassRate).toBe(96);
    expect(configured.gaps.length).toBeGreaterThanOrEqual(4);

    // 2. 唤醒野心发散 + 双裁判博弈（混合自治下低风险高分软基因自动安全晋级）
    const dream = await runAmbitionDreamCycle("1", { allowAutoApply: true });
    expect(dream.newProposals.length).toBeGreaterThanOrEqual(3);
    expect(dream.autoAppliedIds.length).toBeGreaterThanOrEqual(1);
    expect(dream.state.spentTodayRmb).toBeGreaterThan(0);

    // 验证战略新岗位提案可一键批准孵化
    const orgProposal = dream.state.proposals.find(
      (p) => p.category === "org_topology" && p.status === "PENDING",
    );
    expect(orgProposal).toBeDefined();
    const afterOrg = await applyEvolutionProposal(owner("1"), orgProposal!.id);
    expect(
      afterOrg.proposals.find((p) => p.id === orgProposal!.id)?.status,
    ).toBe("APPLIED");
    const empCount = await f.db!.query(
      "SELECT count(*)::int AS n FROM public.personal_assistant_employees WHERE user_id = 1 AND NOT archived",
    );
    expect(Number((empCount.rows[0] as { n: number }).n)).toBeGreaterThanOrEqual(
      2,
    );

    // 驳回 RFC 提案记录负反馈
    const rfcProposal = afterOrg.proposals.find(
      (p) => p.category === "system_rfc" && p.status === "PENDING",
    );
    if (rfcProposal) {
      const afterRej = await rejectEvolutionProposal(owner("1"), rfcProposal.id);
      expect(afterRej.metaGenome.rejectedCount).toBeGreaterThanOrEqual(1);
    }

    // 3. 开启红蓝对抗自我对弈竞技场：杂交冠军晋级 + MAP-Elites 三血统觉醒
    const arena = await runSelfPlayArena("1", retoucherId);
    expect(arena.match.competitors).toHaveLength(5);
    expect(arena.match.promoted).toBe(true);
    expect(arena.match.scoreGain).toBeGreaterThanOrEqual(3);

    // 校验数据库中员工已写入 MAP-Elites 三血统，且可按难度动态召唤
    const empRow = await f.db!.query(
      "SELECT profile FROM public.personal_assistant_employees WHERE id = $1::uuid",
      [retoucherId],
    );
    const updatedProfile = employeeProfileSchema.parse(
      (empRow.rows[0] as { profile: unknown }).profile,
    );
    expect(updatedProfile.generation).toBeGreaterThanOrEqual(2);
    expect(updatedProfile.geneLineages.speed?.promptOverlay).toContain("极速");
    expect(updatedProfile.geneLineages.quality?.promptOverlay).toContain("旗舰");
    const fastPick = selectEmployeeLineageOverlay(
      updatedProfile,
      "simple",
      "local_silent",
    );
    expect(fastPick?.lineage).toBe("speed");
    const flagshipPick = selectEmployeeLineageOverlay(
      updatedProfile,
      "complex",
      "cloud_tiered",
    );
    expect(flagshipPick?.lineage).toBe("quality");

    // 4. 生产灰度退化自动熔断：模拟新基因连续 2 场返工失败，触发自动秒回滚！
    const memberId = employeeMemberId(retoucherId);
    const h1 = await evaluatePostEvolutionHealth("1", [
      { memberId, hadReworkOrFail: true },
    ]);
    expect(h1.autoRolledBack).toHaveLength(0);
    const h2 = await evaluatePostEvolutionHealth("1", [
      { memberId, hadReworkOrFail: true },
    ]);
    expect(h2.autoRolledBack).toHaveLength(1);

    const afterAutoRollback = await readVisionaryLabState(owner("1"));
    expect(afterAutoRollback.metaGenome.rollbackCount).toBeGreaterThanOrEqual(1);
    expect(
      afterAutoRollback.metaGenome.metaLessons.some((m) =>
        m.includes("反模式元记忆"),
      ),
    ).toBe(true);

    // 5. 哥德尔元递归自进化：幻想家升级 Visionary Gen-1 -> Gen-2
    const metaAfter = await runGodelMetaEvolution("1");
    expect(metaAfter.metaGenome.generation).toBe(2);
    expect(metaAfter.metaGenome.metaHistory.length).toBeGreaterThanOrEqual(2);

    // 手动再跑一次竞技场并验证手动时光机回滚
    const arena2 = await runSelfPlayArena("1", retoucherId);
    const activeSnap = arena2.state.snapshots.find(
      (s) => s.employeeId === retoucherId && s.status === "ACTIVE",
    );
    expect(activeSnap).toBeDefined();
    const afterManualRb = await rollbackGeneSnapshot("1", activeSnap!.id);
    expect(
      afterManualRb.snapshots.find((s) => s.id === activeSnap!.id)?.status,
    ).toBe("ROLLED_BACK");
  });
});
