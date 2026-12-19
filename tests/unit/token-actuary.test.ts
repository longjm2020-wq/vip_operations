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
  addEmployeeLocalSkill,
  buildActuaryAuditReport,
  buildActuaryPlanningProtocol,
  buildCacheFriendlySystemPrompt,
  compressOldToolMessages,
  createEmptyTokenLedger,
  deleteEmployeeLocalSkill,
  evaluateTaskRoutingPlan,
  estimateModelCostRmb,
  extractUsageSample,
  formatActuaryReceipt,
  loadEmployeeCostStats,
  recordLedgerLocalSilentSaving,
  recordLedgerUsage,
  resolveCascadeDifficulty,
  runZeroTokenCodeReferee,
} from "../../apps/api/src/modules/workspace/token-actuary.js";
import {
  executeTeamRun,
  normalizeLocalScriptToolArgs,
} from "../../apps/api/src/modules/workspace/team-executor.js";
import {
  employeeMemberId,
  employeeTemplate,
} from "../../packages/contracts/src/assistant-employees.js";
import { defaultTeamSettings } from "../../packages/contracts/src/assistant-team.js";

it("uses Astra and Sol tier prices, separates writes and distinguishes absent cache telemetry", () => {
  const model = "gpt-6.2-astra";
  expect(estimateModelCostRmb(model, 100000, 10000)).toBe(8.7);
  expect(estimateModelCostRmb(model, 300000, 10000)).toBe(39.15);
  expect(estimateModelCostRmb("gpt-6.2-sol", 100000, 10000)).toBe(2.175);
  const sample = (usage: object) => extractUsageSample({ usage }, model, "relay");
  const tokens = { prompt_tokens: 100000, completion_tokens: 10000 };
  const priced = sample({ ...tokens, prompt_tokens_details: { cached_tokens: 40000, cache_write_tokens: 20000 } })!;
  expect(priced.costRmb).toBe(6.786);
  expect(sample({ total_tokens: 800 })).toBeNull();
  expect(sample({ ...tokens, cost: 12, currency: "EUR" })?.exactCost).toBe(false);
  expect(sample({ ...tokens, cost: 12 })?.exactCost).toBe(false);
  const paid = sample({ ...tokens, total_cost: "1.29", cost_currency: "USD" })!;
  expect(paid.costRmb).toBe(9.3525);
  const ledger = createEmptyTokenLedger({ budgetLimitRmb: 20 });
  for (const item of [paid,priced]) recordLedgerUsage(ledger,item,{purpose:"execute"});
  expect(ledger.reportedCache).toEqual({calls:1,input:100000,read:40000});
  expect(ledger.receipts).toMatchObject({calls:1,usd:1.29,estimates:1,estimatedRmb:6.786});
  expect(sample({cost_rmb:0})).toMatchObject({costRmb:0,exactCost:true});
});

it("budgets eligible AiHubMix writes conservatively only when unreported, never as actual charges", () => {
  const quote = (details: object, hub=true, extra={}) => extractUsageSample({usage:{
    prompt_tokens: 5000, completion_tokens: 500, prompt_tokens_details:details,...extra,
  }}, "gpt-6.2-astra","relay",hub)!;
  expect(quote({cached_tokens:1000})).toMatchObject({
    estimatedWrites:true, exactCost:false, costRmb:0.4379,
  });
  expect(quote({cached_tokens:1000,cache_write_tokens:0})).toMatchObject({
    estimatedWrites:false,costRmb:0.3799,
  });
  expect(quote({cached_tokens:1000},false).costRmb).toBe(0.3799);
  expect(quote({},true,{cost:0.05,currency:"USD"})).toMatchObject({
    exactCost:true,estimatedWrites:false,costRmb:0.3625,
  });
});

it("prices gpt-6.3-astra, gemini-helium, and gemini-decision-2 accurately", () => {
  expect(estimateModelCostRmb("gpt-6.3-astra", 100000, 10000)).toBe(8.7);
  expect(estimateModelCostRmb("gpt-6.3-astra", 300000, 10000)).toBe(39.15);
  const astra63Write = extractUsageSample(
    {
      usage: {
        prompt_tokens: 5000,
        completion_tokens: 500,
        prompt_tokens_details: { cached_tokens: 1000 },
      },
    },
    "gpt-6.3-astra",
    "relay",
    true,
  )!;
  expect(astra63Write).toMatchObject({
    estimatedWrites: true,
    exactCost: false,
    costRmb: 0.4379,
  });
  // gemini-helium: $1.65/M in, $0.0825/M cached, $8.25/M out -> 100k in (40k cached) + 10k out
  // usd = (60k * 1.65 + 40k * 0.0825 + 10k * 8.25) / 1e6 = 0.099 + 0.0033 + 0.0825 = 0.1848 -> * 7.25 = 1.3398
  expect(estimateModelCostRmb("gemini-helium", 100000, 10000, 40000)).toBe(
    1.3398,
  );
  // gemini-decision-2: $0.10/M input, 0 output -> 100k in = $0.01 * 7.25 = 0.0725
  expect(estimateModelCostRmb("gemini-decision-2", 100000, 0)).toBe(0.0725);
});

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

describe("Token 消耗精算师 × 静默优先 × 全链路真并行（加强版 + 终极版）", () => {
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

  it("精确采集实付/估算费用、缓存命中、返工归因、80%/100% 预算护栏与结案精算小票", () => {
    const sampleExact = extractUsageSample(
      {
        model: "gemini-2.5-flash",
        usage: {
          prompt_tokens: 10000,
          completion_tokens: 2000,
          total_tokens: 12000,
          prompt_tokens_details: { cached_tokens: 6000 },
          completion_tokens_details: { reasoning_tokens: 500 },
          cost_rmb: 0.42,
        },
      },
      "gemini-2.5-flash",
      "agentai",
    );
    expect(sampleExact).not.toBeNull();
    expect(sampleExact!.exactCost).toBe(true);
    expect(sampleExact!.costRmb).toBe(0.42);
    expect(sampleExact!.cachedTokens).toBe(6000);
    expect(sampleExact!.reasoningTokens).toBe(500);

    const ledger = createEmptyTokenLedger({
      budgetLimitRmb: 1.0,
      recommendedRoute: "hybrid",
      routeReason: "主图云端 + 辅图本机对齐",
    });

    const r1 = recordLedgerUsage(ledger, sampleExact!, {
      purpose: "execute",
      attempt: 1,
      memberId: "emp_1",
      memberName: "修图师",
    });
    expect(r1.hitBudgetWarning).toBe(false);
    expect(ledger.cacheHitRate).toBe(60);

    const sampleRework = extractUsageSample(
      {
        model: "gpt-5",
        usage: {
          prompt_tokens: 8000,
          completion_tokens: 2000,
          cost_rmb: 0.45,
        },
      },
      "gpt-5",
    )!;
    const r2 = recordLedgerUsage(ledger, sampleRework, {
      purpose: "execute",
      attempt: 2,
      memberId: "emp_1",
      memberName: "修图师",
    });
    expect(r2.hitBudgetWarning).toBe(true);
    expect(ledger.reworkCostRmb).toBe(0.45);
    expect(ledger.byPurpose.rework.calls).toBe(1);

    recordLedgerLocalSilentSaving(ledger, "retouch_batch", 6);
    expect(ledger.localSilentJobs).toBe(1);
    expect(ledger.estimatedSavedRmb).toBeGreaterThan(2.5);

    const receipt = formatActuaryReceipt(ledger);
    expect(receipt).toContain("Token 精算小票");
    expect(receipt).toContain("缓存命中");
    expect(receipt).toContain("本机静默执行 1 次");
  });

  it("加强版降本策略：三模路由、级联升档、0 Token 代码裁判、上下文折叠与 Prompt Cache 冻结", () => {
    const localRoute = evaluateTaskRoutingPlan(
      "把 D:\\Desktop\\销售报表 中的 Excel 合并去重并汇总",
      true,
      true,
    );
    expect(localRoute.recommendedRoute).toBe("local_silent");

    const hybridRoute = evaluateTaskRoutingPlan(
      "对 D:\\Desktop\\棚拍原片 做高端商业AI精修去碎发平重褶",
      true,
      true,
    );
    expect(hybridRoute.recommendedRoute).toBe("hybrid");

    // 级联升档：首轮本机调度步降档 simple，返工升档 complex
    const firstAttempt = resolveCascadeDifficulty({
      plannedDifficulty: "standard",
      attempt: 1,
      hasLocalScriptFastPath: true,
      deliverable: "image",
    });
    expect(firstAttempt.difficulty).toBe("simple");
    expect(firstAttempt.escalated).toBe(false);

    const reworkAttempt = resolveCascadeDifficulty({
      plannedDifficulty: "standard",
      attempt: 2,
      hasLocalScriptFastPath: true,
      deliverable: "image",
    });
    expect(reworkAttempt.difficulty).toBe("complex");
    expect(reworkAttempt.escalated).toBe(true);

    // 0 Token 代码裁判前置拦截
    const missingImg = runZeroTokenCodeReferee({
      deliverable: "image",
      content: "已经精修完成全部图片",
      files: [],
      stepTitle: "批量精修",
    });
    expect(missingImg.passed).toBe(false);

    const placeholderDoc = runZeroTokenCodeReferee({
      deliverable: "text",
      content: "这是一份总结，具体数据 [TODO] 稍后补充",
      files: [],
      stepTitle: "写总结",
    });
    expect(placeholderDoc.passed).toBe(false);

    // 多轮工具历史大结果折叠
    const msgs: Array<Record<string, unknown>> = [
      { role: "system", content: "sys" },
      {
        role: "tool",
        tool_call_id: "t1",
        content: JSON.stringify({
          status: "DONE",
          localOutputDir: "D:\\Out",
          hugeBlob: "x".repeat(4000),
        }),
      },
      { role: "tool", tool_call_id: "t2", content: JSON.stringify({ ok: true }) },
      { role: "tool", tool_call_id: "t3", content: JSON.stringify({ ok: true }) },
    ];
    const folded = compressOldToolMessages(msgs);
    expect(folded.foldedCount).toBe(1);
    expect(folded.savedChars).toBeGreaterThan(3000);
    expect(String(msgs[1].content)).toContain("_foldedByActuary");

    // 三层 Prompt Cache 冻结与静默工具参数清洗
    const frozen = buildCacheFriendlySystemPrompt(["STATIC"], ["TASK"], ["TAIL"]);
    expect(frozen).toBe("STATIC\n\nTASK\n\nTAIL");
    const planRules = buildActuaryPlanningProtocol(true, true, ["每日销售表合并"]);
    expect(planRules).toContain("能并行绝不串行");
    expect(planRules).toContain("每日销售表合并");

    const normalizedSilent = normalizeLocalScriptToolArgs(
      "silent_data_batch",
      {
        title: "销售合并",
        operation: "table_clean_merge",
        dedupeByColumns: "款号,店铺",
        sumColumns: ["销量", "销售额"],
        extraUnknownField: "should_be_stripped",
      },
      "D:\\Desktop\\报表",
    );
    expect(normalizedSilent.inputDir).toBe("D:\\Desktop\\报表");
    expect(normalizedSilent.dedupeByColumns).toEqual(["款号", "店铺"]);
    expect("extraUnknownField" in normalizedSilent).toBe(false);
  });

  it("DAG 事件驱动真并行池：stepA 完成后毫秒级拉起依赖它的 stepC，绝不干等慢步骤 stepB", async () => {
    const timeline: Array<{ stepId: string; event: string; at: number }> = [];
    const t0 = Date.now();
    const settings = defaultTeamSettings();
    settings.concurrency = 3;

    const runResult = await executeTeamRun(
      {
        id: randomUUID(),
        goal: "并行测试任务",
        attachmentIds: [],
        useKnowledge: false,
        settings,
        settingsVersion: 1,
      },
      {
        check: async () => {},
        save: async () => {},
        knowledge: async () => [],
        artifact: async () => {},
        call: async (req) => {
          req.onUsage?.({
            model: "gemini-2.5-flash",
            inputTokens: 1000,
            outputTokens: 300,
            reasoningTokens: 0,
            cachedTokens: 500,
            totalTokens: 1300,
            costRmb: 0.01,
            exactCost: true,
          });
          if (req.purpose === "plan") {
            return {
              data: {
                summary: "并行排期",
                steps: [
                  {
                    id: "step_a",
                    title: "快任务A",
                    memberId: "writing",
                    instruction: "快速完成A",
                    dependencies: [],
                    difficulty: "simple",
                    deliverable: "text",
                    acceptance: ["完成A"],
                  },
                  {
                    id: "step_b",
                    title: "慢任务B",
                    memberId: "research",
                    instruction: "耗时完成B",
                    dependencies: [],
                    difficulty: "standard",
                    deliverable: "text",
                    acceptance: ["完成B"],
                  },
                  {
                    id: "step_c",
                    title: "依赖A的任务C",
                    memberId: "writing",
                    instruction: "基于A继续完成C",
                    dependencies: ["step_a"],
                    difficulty: "simple",
                    deliverable: "text",
                    acceptance: ["完成C"],
                  },
                ],
                newEmployees: [],
              },
              model: "gemini-2.5-flash",
              modelId: "gemini-2.5-flash",
              routeReason: "fast",
              files: [],
              citations: [],
            };
          }
          if (req.purpose === "execute" && req.step) {
            timeline.push({
              stepId: req.step.id,
              event: "start",
              at: Date.now() - t0,
            });
            const delay = req.step.id === "step_b" ? 220 : 20;
            await new Promise((r) => setTimeout(r, delay));
            timeline.push({
              stepId: req.step.id,
              event: "end",
              at: Date.now() - t0,
            });
            return {
              data: {
                status: "completed",
                content: `已完成 ${req.step.title} 的真实交付结果，包含核心结论、参数与自检说明。`,
              },
              model: "gemini-2.5-flash",
              modelId: "gemini-2.5-flash",
              routeReason: "fast",
              files: [],
              citations: [],
            };
          }
          return {
            data: { accepted: true, review: "核验通过，质量合格。" },
            model: "gemini-2.5-flash",
            modelId: "gemini-2.5-flash",
            routeReason: "fast",
            files: [],
            citations: [],
          };
        },
      },
      new AbortController().signal,
    );

    expect(runResult.status).toBe("DONE");
    expect(runResult.state.tokenLedger).toBeDefined();
    expect(runResult.state.tokenLedger!.calls).toBeGreaterThanOrEqual(7);

    const stepCStart = timeline.find(
      (e) => e.stepId === "step_c" && e.event === "start",
    );
    const stepBEnd = timeline.find(
      (e) => e.stepId === "step_b" && e.event === "end",
    );
    expect(stepCStart).toBeDefined();
    expect(stepBEnd).toBeDefined();
    // 真并行铁证：step_c 必须在慢任务 step_b 结束前就已提前启动！
    expect(stepCStart!.at).toBeLessThan(stepBEnd!.at);
  });

  it("终极版：高频本机零 Token 技能 CRUD + 零迁移全局精算审计与单员工 ROI 聚合", async () => {
    const empId = randomUUID();
    const profile = employeeTemplate("writing");
    await f.db!.query(
      "INSERT INTO public.personal_assistant_employees(id, user_id, version, profile) VALUES ($1::uuid, 1, 1, $2::jsonb)",
      [empId, JSON.stringify(profile)],
    );

    const added = await addEmployeeLocalSkill(owner("1"), empId, {
      name: "每日销售表静默清洗汇总",
      scriptKind: "silent_data_batch",
      triggerHint: "收到销售报表文件夹时自动合并去重并按品类汇总",
      params: { operation: "table_clean_merge" },
    });
    expect(added.localSkills).toHaveLength(1);

    const deleted = await deleteEmployeeLocalSkill(
      owner("1"),
      empId,
      added.skill.id,
    );
    expect(deleted.localSkills).toHaveLength(0);

    // 写入带 tokenLedger 的历史任务验证零迁移全局审计与员工 ROI 聚合
    const ledger = createEmptyTokenLedger({ budgetLimitRmb: 10 });
    recordLedgerUsage(
      ledger,
      {
        model: "gpt-5",
        inputTokens: 12000,
        outputTokens: 3000,
        reasoningTokens: 800,
        cachedTokens: 6000,
        totalTokens: 15000,
        costRmb: 1.8,
        exactCost: true,
      },
      {
        purpose: "execute",
        attempt: 1,
        memberId: employeeMemberId(empId),
        memberName: "文案师",
      },
    );
    recordLedgerUsage(
      ledger,
      {
        model: "gpt-5",
        inputTokens: 6000,
        outputTokens: 1500,
        reasoningTokens: 400,
        cachedTokens: 3000,
        totalTokens: 7500,
        costRmb: 0.9,
        exactCost: true,
      },
      {
        purpose: "execute",
        attempt: 2,
        memberId: employeeMemberId(empId),
        memberName: "文案师",
      },
    );
    recordLedgerLocalSilentSaving(ledger, "silent_data_batch", 4);

    await f.db!.query(
      "INSERT INTO public.personal_assistant_team_runs(id, user_id, request_hash, status, input, state) VALUES ($1::uuid, 1, 'h-actuary', 'DONE', '{}'::jsonb, $2::jsonb)",
      [
        randomUUID(),
        JSON.stringify({ groupName: "月度复盘群", tokenLedger: ledger }),
      ],
    );

    const queryWrap = {
      $queryRawUnsafe: async <T = unknown>(s: string, ...p: unknown[]) =>
        (await f.db!.query(s, p)).rows as unknown as T,
    };
    const costMap = await loadEmployeeCostStats(queryWrap, "1", 30);
    const empCost = costMap.get(employeeMemberId(empId));
    expect(empCost).toBeDefined();
    expect(empCost!.totalCostRmb).toBe(2.7);
    expect(empCost!.reworkWasteRate).toBe(33);
    expect(empCost!.cacheHitRate).toBe(50);

    const audit = await buildActuaryAuditReport(queryWrap, "1", 30);
    expect(audit.totalRuns).toBe(1);
    expect(audit.totalCostRmb).toBe(2.7);
    expect(audit.reworkCostRmb).toBe(0.9);
    expect(audit.localSilentJobs).toBe(1);
    expect(audit.recommendations.some((r) => r.id === "reduce-rework")).toBe(
      true,
    );
  });
});
