import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";

const fixture = vi.hoisted(() => ({ db: null as PGlite | null }));
vi.mock("../../packages/database/src/index.js", () => {
  type Query = Pick<PGlite, "query">;
  function adapter(query: Query) {
    return {
      $queryRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await query.query(sql, values)).rows,
      $executeRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await query.query(sql, values)).affectedRows,
    };
  }
  const rows = (
    connection: ReturnType<typeof adapter>,
    sql: string,
    ...values: unknown[]
  ) => connection.$queryRawUnsafe(sql, ...values);
  return {
    db: {
      $queryRawUnsafe: (sql: string, ...values: unknown[]) =>
        adapter(fixture.db!).$queryRawUnsafe(sql, ...values),
      $transaction: (
        fn: (tx: ReturnType<typeof adapter>) => Promise<unknown>,
      ) => fixture.db!.transaction((tx) => fn(adapter(tx))),
    },
    rows,
    one: async (
      tx: ReturnType<typeof adapter>,
      sql: string,
      ...values: unknown[]
    ) => (await rows(tx, sql, ...values))[0],
  };
});

import {
  knowledgeOverview,
  listKnowledge,
  listKnowledgeShareUsers,
  readKnowledgeNote,
  readKnowledgeRevision,
  saveKnowledge,
  deleteKnowledge,
  employeeKnowledgeStillCurrent,
  isKnowledgeHitRelevant,
  searchEmployeeKnowledge,
  searchUserKnowledge,
  updateKnowledgeUserGrants,
} from "../../apps/api/src/modules/workspace/assistant-knowledge.js";
import {
  classifyKnowledgeNote,
  knowledgeContentLimit,
} from "../../packages/contracts/src/assistant-knowledge.js";
import { indexKnowledgeMarkdown } from "../../apps/api/src/modules/workspace/knowledge-markdown.js";

const owner = (id: string, roleCodes?: string[]): Context => ({
  actor: {
    id,
    username: "testing-" + id,
    displayName: id === "1" ? "超级管理员" : "站内测试账号",
    permissions: ["product.read", "product.update"],
    ...(roleCodes ? { roleCodes } : {}),
  },
  requestId: randomUUID(),
});
const first = owner("1"),
  superFirst = owner("1", ["SUPER_ADMIN"]),
  other = owner("2");
const employee = randomUUID(),
  anotherEmployee = randomUUID(),
  foreignEmployee = randomUUID();
const note = (title: string, content: string, employeeIds: string[] = []) => ({
  id: randomUUID(),
  title,
  content,
  version: 0,
  employeeIds,
});

beforeAll(async () => {
  fixture.db = new PGlite();
  await fixture.db.exec(`CREATE TABLE public.users(
      id bigint PRIMARY KEY,
      username text NOT NULL,
      display_name text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'ACTIVE'
    );
    CREATE TABLE public.personal_assistant_employees(
      id uuid PRIMARY KEY,user_id bigint REFERENCES public.users(id),archived boolean DEFAULT false,UNIQUE (id,user_id));
    INSERT INTO public.users(id, username, display_name, status) VALUES
      (1, 'superadmin', '超级管理员', 'ACTIVE'),
      (2, 'partner', '站内测试账号', 'ACTIVE')`);
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/110_assistant_knowledge.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/112_assistant_knowledge_content_limit.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/141_assistant_knowledge_tags.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/146_assistant_knowledge_user_grants.sql",
      "utf8",
    ),
  );
  await fixture.db.query(
    "INSERT INTO public.personal_assistant_employees(id,user_id) VALUES($1,1),($2,1),($3,2)",
    [employee, anotherEmployee, foreignEmployee],
  );
}, 30000);
beforeEach(async () => {
  await fixture.db!.exec(
    "TRUNCATE public.assistant_knowledge_notes CASCADE; UPDATE public.personal_assistant_employees SET archived=false",
  );
});
afterAll(async () => {
  await fixture.db?.close();
});

it("applies the assistant permission, owner scope, employee grants and live revocation", async () => {
  const request = note("库存规范", "# 贴标要求\n库存蓝标要用丝线。", [
    employee,
  ]);
  const saved = await saveKnowledge(first, request);
  expect(saved.version).toBe(1);
  expect(await searchEmployeeKnowledge("1", employee, "库存蓝标")).toEqual([
    {
      noteId: request.id,
      title: request.title,
      version: 1,
      heading: "贴标要求",
      excerpt: "库存蓝标要用丝线。",
    },
  ]);
  expect(
    await searchEmployeeKnowledge("1", anotherEmployee, "库存蓝标"),
  ).toEqual([]);
  expect(await searchEmployeeKnowledge("2", employee, "库存蓝标")).toEqual([]);
  expect((await listKnowledge(other)).notes).toEqual([]);
  await expect(readKnowledgeNote(other, saved.id)).rejects.toMatchObject({
    status: 404,
  });
  await expect(
    readKnowledgeRevision(other, saved.id, "1"),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    deleteKnowledge(other, saved.id, { version: 1 }),
  ).rejects.toThrow();
  await expect(
    listKnowledge({ ...first, actor: { ...first.actor, permissions: [] } }),
  ).rejects.toThrow();
  await expect(
    saveKnowledge(first, {
      ...request,
      version: 1,
      employeeIds: [foreignEmployee],
    }),
  ).rejects.toMatchObject({
    status: 400,
    response: { error: { code: "INVALID_EMPLOYEES" } },
  });
  expect((await readKnowledgeNote(first, request.id)).version).toBe(1);
  await fixture.db!.query(
    "UPDATE public.personal_assistant_employees SET archived=true WHERE id=$1",
    [employee],
  );
  expect(await searchEmployeeKnowledge("1", employee, "库存蓝标")).toEqual([]);
  await fixture.db!.query(
    "UPDATE public.personal_assistant_employees SET archived=false WHERE id=$1",
    [employee],
  );
  await saveKnowledge(first, { ...request, version: 1, employeeIds: [] });
  expect(await searchEmployeeKnowledge("1", employee, "库存蓝标")).toEqual([]);
});

it("counts only the owner's notes and returns at most three current titles ordered by update", async () => {
  const denied = { ...first, actor: { ...first.actor, permissions: [] } };
  await expect(knowledgeOverview(denied)).rejects.toMatchObject({
    status: 403,
  });
  await expect(knowledgeOverview(first)).resolves.toEqual({
    total: 0,
    recent: [],
  });
  const drafts = ["春", "夏", "秋", "冬"].map((title) => note(title, "正文"));
  for (const draft of drafts) await saveKnowledge(first, draft);
  await saveKnowledge(other, note("其他账号", "其他内容"));
  for (const [index, draft] of drafts.entries())
    await fixture.db!.query(
      "UPDATE public.assistant_knowledge_notes SET updated_at=$1 WHERE user_id=1 AND id=$2",
      [new Date(Date.UTC(2025, 0, index + 1)), draft.id],
    );
  const edited = await saveKnowledge(first, {
    ...drafts[0],
    version: 1,
    title: "春季",
  });
  await expect(knowledgeOverview(first)).resolves.toEqual({
    total: 4,
    recent: [edited, drafts[3], drafts[2]].map(({ id, title }) => ({
      id,
      title,
    })),
  });
});

it("retains cited versions, rejects stale writes/deletes and updates the current search sections", async () => {
  const draft = note("服装纤维", "## 旧材料\nwe use linen", [employee]);
  await saveKnowledge(first, draft);
  const next = { ...draft, version: 1, content: "## 新材料\nwe use cotton" };
  const writes = await Promise.allSettled([
    saveKnowledge(first, next),
    saveKnowledge(first, next),
  ]);
  expect(writes.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect((await readKnowledgeRevision(first, draft.id, "1")).content).toBe(
    draft.content,
  );
  expect((await readKnowledgeRevision(first, draft.id, "2")).content).toBe(
    next.content,
  );
  expect(await searchEmployeeKnowledge("1", employee, "linen")).toEqual([]);
  expect(await searchEmployeeKnowledge("1", employee, "cotton")).toMatchObject([
    { heading: "新材料", version: 2 },
  ]);
  await expect(
    deleteKnowledge(first, draft.id, { version: 1 }),
  ).rejects.toThrow();
  await deleteKnowledge(first, draft.id, { version: 2 });
  expect(await searchEmployeeKnowledge("1", employee, "cotton")).toEqual([]);
  await expect(readKnowledgeRevision(first, draft.id, "1")).rejects.toThrow();
});

it("revalidates only the exact cited revisions against the currently granted employee", async () => {
  const draft = note("标准", "材料棉和丝", [employee]);
  await saveKnowledge(first, draft);
  const refs = [{ noteId: draft.id, version: 1 }];
  expect(await employeeKnowledgeStillCurrent("1", employee, refs)).toBe(true);
  expect(await employeeKnowledgeStillCurrent("1", anotherEmployee, refs)).toBe(
    false,
  );
  expect(await employeeKnowledgeStillCurrent("2", employee, refs)).toBe(false);
  expect(
    await employeeKnowledgeStillCurrent("1", employee, [
      ...refs,
      { noteId: randomUUID(), version: 1 },
    ]),
  ).toBe(false);
  await saveKnowledge(first, { ...draft, version: 1, content: "改用麻" });
  expect(await employeeKnowledgeStillCurrent("1", employee, refs)).toBe(false);
  const latest = [{ noteId: draft.id, version: 2 }];
  expect(await employeeKnowledgeStillCurrent("1", employee, latest)).toBe(true);
  await fixture.db!.query(
    "UPDATE public.personal_assistant_employees SET archived=true WHERE id=$1",
    [employee],
  );
  expect(await employeeKnowledgeStillCurrent("1", employee, latest)).toBe(
    false,
  );
  expect(await employeeKnowledgeStillCurrent("1", employee, [])).toBe(true);
});

it("resolves real wikilinks in owner scope and keeps duplicate titles ambiguous in filtered views", async () => {
  const target = note("退货规范", "售后流程"),
    source = note("订单流程", "章节引用 [[退货规范#处理流程|售后流程]]。");
  await saveKnowledge(first, source);
  expect((await listKnowledge(first)).links).toEqual([]);
  await saveKnowledge(first, target);
  await saveKnowledge(other, note(target.title, "另一账号的同名资料"));
  expect((await listKnowledge(first, "售后流程")).links).toEqual([
    { sourceId: source.id, targetId: target.id },
  ]);
  expect((await listKnowledge(first, "%")).notes).toEqual([]);
  const duplicate = note(target.title, "其他规则");
  await saveKnowledge(first, duplicate);
  expect((await listKnowledge(first, "售后流程")).links).toEqual([]);
  await deleteKnowledge(first, duplicate.id, { version: 1 });
  expect((await listKnowledge(first)).links).toHaveLength(1);
  await saveKnowledge(first, { ...target, version: 1, title: "退货规则" });
  expect((await listKnowledge(first)).links).toEqual([]);
});

it("keeps excerpts bounded, skips example links, and preserves headings across code fences", () => {
  const body = [
    "# 标题",
    "~~~text",
    "# 示例",
    "[[非链接]]",
    "~~~",
    "[[真实笔记]]",
    "龙".repeat(1080),
  ].join("\n");
  const result = indexKnowledgeMarkdown(body);
  expect(result.wikiTitles).toEqual(["真实笔记"]);
  expect(result.sections).toHaveLength(2);
  for (const section of result.sections) {
    expect(section.heading).toBe("标题");
    expect(section.excerpt.length).toBeLessThanOrEqual(900);
  }
});

it("accepts long Markdown notes above 60000 characters up to knowledgeContentLimit", async () => {
  const longBody = `# 长文档规范\n${"棉质说明".repeat(30_000)}\n## 结尾要求\n末尾水洗标必须清晰。`;
  expect(longBody.length).toBeGreaterThan(120_000);
  const draft = note("长文档规范", longBody, [employee]);
  const saved = await saveKnowledge(first, draft);
  expect(saved.content.length).toBe(longBody.length);
  expect(await searchEmployeeKnowledge("1", employee, "水洗标")).toMatchObject([
    { noteId: draft.id, heading: "结尾要求" },
  ]);
  await expect(
    saveKnowledge(first, note("超限笔记", "a".repeat(knowledgeContentLimit + 1))),
  ).rejects.toThrow();
});

it("only retrieves topical sections, even when unrelated notes are authorized", async () => {
  for (const title of ["短剧拆解协议", "印前验收规范", "母带响度质检", "智能服务路由 RFC"]) {
    await saveKnowledge(first, note(title,
      "# 2027 计划\n12 月 15 日数据分析、目标拆解、实施计划与质量检查，每周监控进度。", [employee]));
  }
  const query = "把全年 7,200 万 GMV 拆到自然周，拆分到每周的实施计划并监控推进，2027 年 12 月 15 日";
  expect(await searchEmployeeKnowledge("1", employee, query)).toEqual([]);
  expect(await searchEmployeeKnowledge("1", employee, "处理一下这批素材")).toEqual([]);
  const sales = note("唯品会 GMV 口径",
    "# 自然周\n每周一开始\n## 库存\n上新批次\n## 无关章节\n联系人", [employee]);
  await saveKnowledge(first, sales);
  const hits = await searchEmployeeKnowledge("1", employee, query);
  expect(hits.map(h => h.heading)).toEqual(["自然周"]);
  expect(await searchEmployeeKnowledge("1", anotherEmployee, query)).toEqual([]);
  const photo = note("商品修图技能", "# 总览\n保留纹理", [employee]);
  await saveKnowledge(first, photo);
  expect(await searchEmployeeKnowledge("1", employee, "修这组图")).toMatchObject([{noteId:photo.id}]);
});

it("auto-classifies new notes, backfills legacy notes, supports tag search and optional manual lock", async () => {
  // 1. 验证跨领域笔记自动分类不受 [[双链]] 推荐关联阅读串扰
  const autoEdit = classifyKnowledgeNote(
    "非破坏性自动化精剪、达芬奇套底与母版响度质检技能_v1",
    "> 推荐关联阅读：[[商业级品牌视觉与 VI 规范执行技能_v1]]\n# 一、DaVinci Resolve 套底\n强制保留 Handle 余量帧与 EBU R128 -14 LUFS 响度校验。",
  );
  expect(autoEdit.category).toBe("后期与剪辑");
  expect(autoEdit.tags).toContain("达芬奇套底");
  expect(autoEdit.tags).toContain("响度质检");

  const autoDrama = classifyKnowledgeNote(
    "全品类短剧商业编剧、六大戏剧引擎与剧本医生技能_v1",
    "# 短剧编剧\n覆盖红果短剧黄金前三集、DTG 理论、剧本医生砍水精修。",
  );
  expect(autoDrama.category).toBe("剧本与内容");
  expect(autoDrama.tags).toContain("短剧编剧");

  // 2. 新建笔记时自动持久化分类与标签，并支持按分类/标签搜索
  const saved = await saveKnowledge(
    first,
    note(
      "电商商品与人像商业精修及 AI 重打光技能_v1",
      "# 高低频与中性灰精修\n结合 IC-Light 重打光统一服装质感。",
      [employee],
    ),
  );
  expect(saved.category).toBe("视觉与品牌");
  expect(saved.tags).toContain("商业精修");
  expect(saved.tags).toContain("AI重打光");
  expect(saved.tagsLocked).toBe(false);

  const byTag = await listKnowledge(first, "AI重打光");
  expect(byTag.notes.map((n) => n.id)).toEqual([saved.id]);

  // 3. 模拟历史存量笔记（category='' 且 tags='{}'），读取列表时自动回填并写回数据库
  await fixture.db!.query(
    "UPDATE public.assistant_knowledge_notes SET category='', tags='{}' WHERE id=$1",
    [saved.id],
  );
  const backfilled = await listKnowledge(first);
  expect(backfilled.notes[0].category).toBe("视觉与品牌");
  expect(backfilled.notes[0].tags).toContain("商业精修");

  // 4. 手动锁定自定义标签后，更新正文不会被覆盖；取消锁定后恢复自动重算
  const locked = await saveKnowledge(first, {
    id: saved.id,
    title: saved.title,
    content: saved.content,
    employeeIds: saved.employeeIds,
    version: 1,
    category: "运营与增长",
    tags: ["自定义精选", "主图规范"],
    tagsLocked: true,
  });
  expect(locked.category).toBe("运营与增长");
  expect(locked.tags).toEqual(["自定义精选", "主图规范"]);
  expect(locked.tagsLocked).toBe(true);

  const unlocked = await saveKnowledge(first, {
    id: locked.id,
    version: 2,
    title: "爆款网文短剧扫榜拆书与选题基因建模技能_v1",
    content: "# 扫榜拆书\n抓取番茄与红果榜单提炼黄金三章与选题基因。",
    employeeIds: [employee],
    tagsLocked: false,
  });
  expect(unlocked.category).toBe("剧本与内容");
  expect(unlocked.tags).toContain("扫榜拆书");
  expect(unlocked.tagsLocked).toBe(false);
});

it("超级管理员跨账号保密授权：被授权账号仅见列表元数据，详情不可查，但其 AI 员工可检索引用且可实时撤回", async () => {
  // 1. 非超管不可查询授权账号或向其他账号授权
  await expect(listKnowledgeShareUsers(other)).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    saveKnowledge(other, {
      ...note("普通账号越权测试", "# 正文\n普通正文", []),
      sharedUserIds: ["1"],
    }),
  ).rejects.toMatchObject({ status: 403 });

  // 2. 超管可见站内活跃账号列表并创建跨账号保密授权笔记
  const shareUsers = await listKnowledgeShareUsers(superFirst);
  expect(shareUsers.map((u) => u.id)).toEqual(["2"]);

  const secretBody = "核心商业配方：暗色羊绒大衣采用低温 0.12 阶调保护。";
  const created = await saveKnowledge(superFirst, {
    ...note(
      "超级保密服装精修规范",
      `# 商业保密规范\n${secretBody}`,
      [],
    ),
    sharedUserIds: ["2"],
  });
  expect(created.sharedUserIds).toEqual(["2"]);

  // 3. 被授权账号可在概览和列表中看到元数据（sharedReadOnly: true），但不能通过正文关键词侧信道搜索
  const ov = await knowledgeOverview(other);
  expect(ov.total).toBe(1);
  expect(ov.recent[0]).toMatchObject({
    id: created.id,
    title: "超级保密服装精修规范",
    sharedReadOnly: true,
  });

  const dirAll = await listKnowledge(other);
  expect(dirAll.notes).toHaveLength(1);
  expect(dirAll.notes[0]).toMatchObject({
    id: created.id,
    title: "超级保密服装精修规范",
    sharedReadOnly: true,
    ownerName: "超级管理员",
    employeeIds: [],
  });
  const byTitle = await listKnowledge(other, "服装精修");
  expect(byTitle.notes.map((n) => n.id)).toEqual([created.id]);
  const bySecretContent = await listKnowledge(other, "低温 0.12 阶调保护");
  expect(bySecretContent.notes).toEqual([]);

  // 4. 被授权账号读取详情与历史版本均被 403 CONFIDENTIAL_SHARED_NOTE 拦截
  await expect(readKnowledgeNote(other, created.id)).rejects.toMatchObject({
    status: 403,
    response: { error: { code: "CONFIDENTIAL_SHARED_NOTE" } },
  });
  await expect(
    readKnowledgeRevision(other, created.id, "1"),
  ).rejects.toMatchObject({
    status: 403,
    response: { error: { code: "CONFIDENTIAL_SHARED_NOTE" } },
  });

  // 5. 被授权账号的在职 AI 员工可内部检索与引用（带 confidential: true）
  const hits = await searchEmployeeKnowledge("2", foreignEmployee, "低温 0.12 阶调");
  expect(hits).toEqual([
    {
      noteId: created.id,
      title: "超级保密服装精修规范",
      version: 1,
      heading: "商业保密规范",
      excerpt: secretBody,
      confidential: true,
    },
  ]);
  expect(await searchEmployeeKnowledge("2", foreignEmployee, "年度 GMV 周计划")).toEqual([]);
  expect(
    await employeeKnowledgeStillCurrent("2", foreignEmployee, hits),
  ).toBe(true);

  // 6. 被授权账号下已归档员工不能检索
  await fixture.db!.query(
    "UPDATE public.personal_assistant_employees SET archived=true WHERE id=$1",
    [foreignEmployee],
  );
  expect(
    await searchEmployeeKnowledge("2", foreignEmployee, "低温 0.12 阶调"),
  ).toEqual([]);
  await fixture.db!.query(
    "UPDATE public.personal_assistant_employees SET archived=false WHERE id=$1",
    [foreignEmployee],
  );

  // 7. 超级管理员撤回授权后：列表消失、读详情变回 404、已检索版本立即失效
  const revoked = await updateKnowledgeUserGrants(superFirst, created.id, {
    userIds: [],
  });
  expect(revoked.sharedUserIds).toEqual([]);
  expect((await listKnowledge(other)).notes).toEqual([]);
  await expect(readKnowledgeNote(other, created.id)).rejects.toMatchObject({
    status: 404,
  });
  expect(
    await employeeKnowledgeStillCurrent("2", foreignEmployee, hits),
  ).toBe(false);
});

it("blocks cross-domain false matches on generic words like 运营 while preserving exact topical hits", async () => {
  const shortVideoNote = note(
    "爆款短视频策划、前3秒钩子与去AI味脚本技能_v1",
    "# 4. 按运营目标反推脚本与钩子\n围绕运营目标拆解前3秒钩子与短视频脚本。",
    [employee],
  );
  const retouchNote = note(
    "电商商品与人像商业精修及 AI 重打光技能_v1",
    "# 运营复盘与效果提升\n通过商业精修和 AI 重打光提升成片质感。",
    [employee],
  );
  const editNote = note(
    "非破坏性自动化精剪、达芬奇套底与母版响度质检技能_v1",
    "# 4. 流程效率与复盘指标\n执行达芬奇套底与 EBU R128 响度质检。",
    [employee],
  );
  await saveKnowledge(first, shortVideoNote);
  await saveKnowledge(first, retouchNote);
  await saveKnowledge(first, editNote);

  const gmvQuery =
    "把全年 7,200 万元 GMV 拆解到自然周，输出 2027 年唯品业绩目标及运营规划周度监控基线";
  expect(await searchEmployeeKnowledge("1", employee, gmvQuery)).toEqual([]);
  expect(await searchUserKnowledge("1", gmvQuery)).toEqual([]);

  // 真实对口任务应正常精准召回
  expect(
    await searchEmployeeKnowledge(
      "1",
      employee,
      "策划一条女装爆款短视频脚本，设计前3秒钩子和口播结构",
    ),
  ).toMatchObject([{ noteId: shortVideoNote.id }]);
  expect(
    await searchEmployeeKnowledge(
      "1",
      employee,
      "批量做电商商品精修与 AI 重打光方案",
    ),
  ).toMatchObject([{ noteId: retouchNote.id }]);
  expect(
    await searchEmployeeKnowledge(
      "1",
      employee,
      "排查达芬奇套底与母版响度质检流程",
    ),
  ).toMatchObject([{ noteId: editNote.id }]);

  // 单泛词弱碰撞拦截与多独立词/主标题放行
  expect(
    isKnowledgeHitRelevant(
      "核对 2027 年女装春夏上新节奏及库存预警，整理周度异常记录表",
      {
        title: "通用协作手册",
        heading: "日常预警机制",
        excerpt: "按规定时间同步给对应人员。",
        category: "业务与规范",
      },
    ),
  ).toBe(false);
  expect(
    isKnowledgeHitRelevant("唯品会全年 GMV 自然周口径核对", {
      title: "唯品会 GMV 口径规范",
      heading: "自然周定义",
      excerpt: "每周一零点开始统计自然周 GMV。",
      category: "运营与增长",
    }),
  ).toBe(true);
});
