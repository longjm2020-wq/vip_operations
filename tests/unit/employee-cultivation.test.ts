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
  addEmployeeLessonManual,
  appendEmployeeLesson,
  buildCoordinatorReworkDiagnosis,
  buildGrowthStatsView,
  buildHardAuditHintsForReview,
  buildSelfCheckProtocol,
  buildStrictReviewProtocol,
  deleteEmployeeLesson,
  distillLessonFromReviewRejection,
  extractHandoffPacket,
  extractOwnerCorrectionLesson,
  isImpossibleLocalHardCheckRejection,
  loadEmployeeGrowthStats,
  selectRelevantLessons,
  toggleEmployeeLessonPin,
} from "../../apps/api/src/modules/workspace/employee-cultivation.js";
import {
  employeeMemberId,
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

describe("AI 员工自我修养提升体系（第一期 + 第二期 + 第三期）", () => {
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
    ]) {
      await f.db.exec(
        await readFile(`packages/database/migrations/${mig}`, "utf8"),
      );
    }
  });

  afterAll(async () => {
    await f.db?.close();
  });

  it("第一期：生成岗位交付前主动自检清单、视觉盲审质检规范与硬指标预检告警", () => {
    const imgSelfCheck = buildSelfCheckProtocol("image", "image", true);
    expect(imgSelfCheck).toContain("鞋底");
    expect(imgSelfCheck).toContain("fidelityAudits");
    expect(imgSelfCheck).toContain("严禁空洞自夸");

    const docSelfCheck = buildSelfCheckProtocol("document", "writing", false);
    expect(docSelfCheck).toContain("称谓");
    expect(docSelfCheck).toContain("upstreamHandoffPackets");

    const imgReview = buildStrictReviewProtocol("image", true);
    expect(imgReview).toContain("视觉盲审");
    expect(imgReview).toContain("图文不符");
    expect(imgReview).toContain("结构化修改单");

    const hintsImg = buildHardAuditHintsForReview("已完成", "image", 0);
    expect(hintsImg.some((h) => h.includes("未附带任何可视觉核验"))).toBe(true);

    const hintsWarn = buildHardAuditHintsForReview(
      "结果摘要包含 deltaE 色偏预警 status: warn",
      "image",
      2,
    );
    expect(hintsWarn.some((h) => h.includes("色彩保真预警"))).toBe(true);
  });

  it("第二期：支持老板纠偏提取、质检驳回复盘提炼与置顶红线优先召回", () => {
    // 放行词不入错题本
    expect(extractOwnerCorrectionLesson("继续")).toBeNull();
    expect(extractOwnerCorrectionLesson("按默认")).toBeNull();
    // 明确纠偏精准提取
    const corr = extractOwnerCorrectionLesson(
      "鞋底被融掉了，以后棚拍深色鞋必须保留原生鞋底轮廓，不要硬抠！",
    );
    expect(corr).toContain("老板纠偏规范");
    expect(corr).toContain("鞋底");

    // 质检驳回自动提炼，过滤纯网络超时
    expect(distillLessonFromReviewRejection("请求超时 429 quota", "精修")).toBeNull();
    const rej = distillLessonFromReviewRejection(
      "驳回返工：1:1 主图左右存在硬灰条，请改用无缝棚拍延展",
      "批量精修",
    );
    expect(rej).toContain("批量精修返工复盘");
    expect(rej).toContain("硬灰条");

    // 召回排序：置顶红线优先 + 关键词高相关优先
    const recalled = selectRelevantLessons(
      [
        {
          id: "l1",
          rule: "短剧台词不要过于现代书面化",
          source: "manual",
          pinned: false,
          hitCount: 0,
          createdAt: "2026-12-07T00:00:00Z",
        },
        {
          id: "l2",
          rule: "棚拍精修必须启用无损鞋底物理光照融合，严禁硬切鞋底",
          source: "owner_feedback",
          pinned: false,
          hitCount: 0,
          createdAt: "2026-12-07T01:00:00Z",
        },
        {
          id: "l3",
          rule: "严禁篡改服装原色与品牌五金标识",
          source: "manual",
          pinned: true,
          hitCount: 2,
          createdAt: "2026-12-07T02:00:00Z",
        },
      ],
      "批量精修棚拍服装图，注意鞋底边缘",
      "棚拍图精修",
      2,
    );
    expect(recalled.map((l) => l.id)).toEqual(["l3", "l2"]);
  });

  it("第二期 + 第三期：员工错题本数据库 CRUD、去重、跨岗位交接契约与成长绩效聚合", async () => {
    const empId = randomUUID();
    const profile = employeeTemplate("image");
    await f.db!.query(
      "INSERT INTO public.personal_assistant_employees(id, user_id, version, profile) VALUES ($1::uuid, 1, 1, $2::jsonb)",
      [empId, JSON.stringify(profile)],
    );

    // 手动一键带教 + 置顶 + 重复拦截 + 自动追加 + 删除
    const added = await addEmployeeLessonManual(owner("1"), empId, {
      rule: "棚拍深色鞋必须走无损物理融合，严禁硬抠鞋底",
      pinned: true,
      source: "manual",
    });
    expect(added.lessons).toHaveLength(1);
    expect(added.lesson.pinned).toBe(true);

    // 重复守则自动去重忽略
    const dupAuto = await appendEmployeeLesson(
      {
        $queryRawUnsafe: async <T = unknown>(s: string, ...p: unknown[]) =>
          (await f.db!.query(s, p)).rows as unknown as T,
        $executeRawUnsafe: async (s: string, ...p: unknown[]) =>
          (await f.db!.query(s, p)).affectedRows || 0,
      },
      "1",
      empId,
      "棚拍深色鞋必须走无损物理融合，严禁硬抠鞋底！",
      "owner_feedback",
    );
    expect(dupAuto).toBeNull();

    // 取消置顶与删除
    const toggled = await toggleEmployeeLessonPin(
      owner("1"),
      empId,
      added.lesson.id,
    );
    expect(toggled.lessons[0].pinned).toBe(false);
    const removed = await deleteEmployeeLesson(
      owner("1"),
      empId,
      added.lesson.id,
    );
    expect(removed.lessons).toHaveLength(0);

    // 第三期：跨岗位交接契约包提取
    const pkt = extractHandoffPacket(
      {
        id: randomUUID(),
        runId: randomUUID(),
        stepId: "s1",
        memberId: employeeMemberId(empId),
        attempt: 1,
        title: "剧本人设与视觉规范",
        kind: "document",
        content:
          "角色设定：主角林晚女扮男装化名林公子。\n称谓红线：前3集未暴露身份前严禁称呼「此女」。\n输出目录：D:\\Desktop\\短剧素材",
        fileIds: [],
        files: [],
        citations: [],
        status: "ACCEPTED",
        review: "通过",
        tags: [],
        createdAt: new Date().toISOString(),
      },
      "编剧",
    );
    expect(pkt.producer).toBe("编剧");
    expect(pkt.keyAnchors.some((a) => a.includes("林晚"))).toBe(true);
    expect(pkt.keyAnchors.some((a) => a.includes("D:\\Desktop\\短剧素材"))).toBe(
      true,
    );

    // 第三期：小序返工诊断
    const diag = buildCoordinatorReworkDiagnosis(
      "本机批量精修",
      "修图师",
      "鞋底存在锯齿毛边",
      "image",
    );
    expect(diag).toContain("小序返工诊断");
    expect(diag).toContain("本机无损引擎");

    // 第三期：实时成长绩效聚合（2 次通过含 1 次首过，1 次返工）
    const runId = randomUUID();
    await f.db!.query(
      "INSERT INTO public.personal_assistant_team_runs(id, user_id, request_hash, status, input, state) VALUES ($1::uuid, 1, 'hash-1', 'DONE', '{}'::jsonb, '{}'::jsonb)",
      [runId],
    );
    const memberId = employeeMemberId(empId);
    for (const [stepId, attempt, status] of [
      ["st1", 1, "ACCEPTED"],
      ["st2", 1, "REJECTED"],
      ["st2", 2, "ACCEPTED"],
    ] as const) {
      await f.db!.query(
        "INSERT INTO public.personal_assistant_team_artifacts(id, user_id, run_id, step_id, member_id, attempt, title, kind, content, status) VALUES ($1::uuid, 1, $2::uuid, $3, $4, $5, 't', 'image', 'ok', $6)",
        [randomUUID(), runId, stepId, memberId, attempt, status],
      );
    }

    const statsMap = await loadEmployeeGrowthStats(
      {
        $queryRawUnsafe: async <T = unknown>(s: string, ...p: unknown[]) =>
          (await f.db!.query(s, p)).rows as unknown as T,
      },
      "1",
    );
    const view = buildGrowthStatsView(empId, 3, statsMap);
    expect(view.completedSteps).toBe(2);
    expect(view.firstPassCount).toBe(1);
    expect(view.reworkCount).toBe(1);
    expect(view.firstPassRate).toBe(50);
    expect(view.lessonsCount).toBe(3);
  });

  it("无本机目录步骤豁免本机静默硬检与 Exit-0 回执要求，不误放行真实缺陷", () => {
    const reviewProtocol = buildStrictReviewProtocol("document", false);
    expect(reviewProtocol).toContain("无本机脚本豁免");
    expect(reviewProtocol).toContain("Exit-0");

    const selfCheck = buildSelfCheckProtocol("document", "research", false);
    expect(selfCheck).toContain("工具边界豁免");
    expect(selfCheck).toContain("Exit-0");

    expect(
      distillLessonFromReviewRejection(
        "缺少本机静默硬检 Exit-0 回执，暂不通过",
        "拆解全年周度业绩目标",
      ),
    ).toBeNull();

    // 纯缺失 Exit-0 / 本机静默硬检拒收 -> true
    expect(
      isImpossibleLocalHardCheckRejection(
        {
          accepted: false,
          review: "内容部分我已独立复算，未发现数值或逻辑缺陷，唯一缺少本机静默硬检 Exit-0 回执。",
          defects: ["缺少本机静默硬检 Exit-0 回执"],
        },
        false,
      ),
    ).toBe(true);

    // 无 defects 字段但正文明确确认无内容缺陷仅缺 Exit-0 -> true
    expect(
      isImpossibleLocalHardCheckRejection(
        {
          accepted: false,
          review: "内容部分我已独立复算，目前未发现数值或逻辑缺陷，唯一需要解决的是缺少「本机静默硬检 Exit-0 回执」。",
        },
        false,
      ),
    ).toBe(true);

    // 含真实数值/逻辑缺陷 -> false
    expect(
      isImpossibleLocalHardCheckRejection(
        {
          accepted: false,
          review: "缺少本机静默硬检 Exit-0 回执，且第 12 周汇总不一致。",
          defects: ["缺少本机静默硬检 Exit-0 回执", "第 12 周汇总不一致"],
        },
        false,
      ),
    ).toBe(false);

    // 已绑定本机目录 -> false（不豁免）
    expect(
      isImpossibleLocalHardCheckRejection(
        {
          accepted: false,
          review: "缺少本机静默硬检 Exit-0 回执",
          defects: ["缺少本机静默硬检 Exit-0 回执"],
        },
        true,
      ),
    ).toBe(false);
  });
});
