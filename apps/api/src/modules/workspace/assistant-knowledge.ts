import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  classifyKnowledgeNote,
  defaultKnowledgeCategory,
  knowledgeSaveSchema,
  knowledgeUserGrantsUpdateSchema,
  normalizeKnowledgeCategory,
  normalizeKnowledgeTags,
  type KnowledgeDirectory,
  type KnowledgeHit,
  type KnowledgeNote,
  type KnowledgeNoteSummary,
  type KnowledgeOverview,
  type KnowledgeRevision,
  type KnowledgeShareUser,
} from "../../../../../packages/contracts/src/assistant-knowledge.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";
import { teamKnowledgeTerms } from "./team-knowledge.js";
import {
  indexKnowledgeMarkdown,
  resolveKnowledgeLinks,
} from "./knowledge-markdown.js";

const noteIdSchema = z.string().uuid();
const versionSchema = z.number().int().positive().max(2147483647);
const grants = `ARRAY(SELECT g.employee_id FROM public.assistant_knowledge_grants g
  JOIN public.personal_assistant_employees e ON (e.user_id,e.id)=(g.user_id,g.employee_id) AND NOT e.archived
  WHERE g.user_id=n.user_id AND g.note_id=n.id ORDER BY g.employee_id) AS employee_ids`;
const sharedUsersSelect = `ARRAY(SELECT ug.grantee_user_id::text FROM public.assistant_knowledge_user_grants ug
  WHERE ug.owner_user_id=n.user_id AND ug.note_id=n.id ORDER BY ug.grantee_user_id) AS shared_user_ids`;
const missing = () => fail("NOT_FOUND", "笔记或版本不存在", 404);
const changed = () =>
  fail("VERSION_CONFLICT", "笔记已在其他页面更新或删除，请重新载入后核对", 409);
const confidentialDenied = () =>
  fail(
    "CONFIDENTIAL_SHARED_NOTE",
    "该笔记为超级管理员保密授权，仅允许您的 AI 员工在执行任务时检索引用，详情不可查看",
    403,
  );

function isSuperAdmin(c: Context): boolean {
  return Boolean(c.actor.roleCodes?.includes("SUPER_ADMIN"));
}

async function hasUserGrantsTable(conn: Tx | typeof db = db): Promise<boolean> {
  const row = await one(
    conn,
    "SELECT to_regclass('public.assistant_knowledge_user_grants') IS NOT NULL AS ok",
  );
  return row?.ok === true;
}

function summary(
  row: Row,
  options?: { includeSharedUsers?: boolean },
): KnowledgeNoteSummary {
  const category =
    typeof row.category === "string" && row.category.trim()
      ? row.category.trim()
      : defaultKnowledgeCategory;
  const tags = Array.isArray(row.tags)
    ? row.tags.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : [];
  const isSharedReadOnly = row.shared_read_only === true;
  const base: KnowledgeNoteSummary = {
    id: row.id,
    title: row.title,
    version: row.version,
    updatedAt: new Date(row.updated_at).toISOString(),
    employeeIds: isSharedReadOnly
      ? []
      : Array.isArray(row.employee_ids)
        ? row.employee_ids
        : [],
    category,
    tags: tags.length ? tags : [category],
    tagsLocked: row.tags_locked === true,
  };
  if (isSharedReadOnly) {
    base.sharedReadOnly = true;
    base.ownerName =
      typeof row.owner_name === "string" && row.owner_name.trim()
        ? row.owner_name.trim()
        : "超级管理员";
  } else if (options?.includeSharedUsers && Array.isArray(row.shared_user_ids)) {
    base.sharedUserIds = row.shared_user_ids.map(String);
  }
  return base;
}

/** 计算保存时应落库的分类与标签：未锁定手动标签时始终按标题与正文自动归类。 */
function resolveSavedClassification(input: {
  title: string;
  content: string;
  category?: string;
  tags?: string[];
  tagsLocked?: boolean;
}) {
  const auto = classifyKnowledgeNote(input.title, input.content);
  if (!input.tagsLocked) {
    return {
      category: auto.category,
      tags: auto.tags,
      tagsLocked: false,
    };
  }
  const manualCategory = normalizeKnowledgeCategory(input.category);
  const manualTags = normalizeKnowledgeTags(input.tags ?? []);
  const category = manualCategory || auto.category;
  const tags = manualTags.length ? manualTags : auto.tags;
  return { category, tags, tagsLocked: true };
}

/** 为历史存量未分类的笔记自动补齐分类与标签并回写数据库，确保老笔记与新笔记体验完全一致。 */
async function backfillMissingClassifications(userId: string) {
  const pending = await rows(
    db,
    `SELECT n.id, n.title, r.content
     FROM public.assistant_knowledge_notes n
     JOIN public.assistant_knowledge_revisions r
       ON (r.user_id, r.note_id, r.version) = (n.user_id, n.id, n.version)
     WHERE n.user_id=$1::bigint
       AND (coalesce(btrim(n.category), '') = '' OR coalesce(array_length(n.tags, 1), 0) = 0)`,
    userId,
  );
  if (!pending.length) return;
  for (const item of pending) {
    const classified = classifyKnowledgeNote(item.title, item.content);
    await db.$queryRawUnsafe(
      `UPDATE public.assistant_knowledge_notes
       SET category=$3, tags=$4::text[]
       WHERE user_id=$1::bigint AND id=$2::uuid
         AND (coalesce(btrim(category), '') = '' OR coalesce(array_length(tags, 1), 0) = 0)`,
      userId,
      item.id,
      classified.category,
      classified.tags,
    );
  }
}

export async function knowledgeOverview(
  c: Context,
): Promise<KnowledgeOverview> {
  requireAssistant(c);
  const canShare = await hasUserGrantsTable(db);
  const recent = canShare
    ? await rows(
        db,
        `WITH combined AS (
          SELECT n.id, n.title, n.updated_at, false AS shared_read_only
          FROM public.assistant_knowledge_notes n
          WHERE n.user_id=$1::bigint
          UNION ALL
          SELECT n.id, n.title, n.updated_at, true AS shared_read_only
          FROM public.assistant_knowledge_user_grants ug
          JOIN public.assistant_knowledge_notes n
            ON (n.user_id, n.id) = (ug.owner_user_id, ug.note_id)
          WHERE ug.grantee_user_id=$1::bigint
        )
        SELECT id, title, shared_read_only, count(*) OVER () AS total
        FROM combined
        ORDER BY updated_at DESC, id LIMIT 3`,
        c.actor.id,
      )
    : await rows(
        db,
        `SELECT id, title, false AS shared_read_only, count(*) OVER () AS total
         FROM public.assistant_knowledge_notes WHERE user_id=$1::bigint
         ORDER BY updated_at DESC, id LIMIT 3`,
        c.actor.id,
      );
  return {
    total: Number(recent[0]?.total ?? 0),
    recent: recent.map(({ id, title, shared_read_only }) => ({
      id,
      title,
      ...(shared_read_only === true ? { sharedReadOnly: true } : {}),
    })),
  };
}

export async function listKnowledge(
  c: Context,
  q?: string,
): Promise<KnowledgeDirectory> {
  requireAssistant(c);
  await backfillMissingClassifications(c.actor.id);
  const query = parse(
    z
      .string()
      .trim()
      .max(200)
      .refine((s) => !s.includes("\0")),
    q ?? "",
  );
  const superAdmin = isSuperAdmin(c);
  const canShare = await hasUserGrantsTable(db);
  const match = query
    ? `(position(lower($2) in lower(n.title))>0
      OR position(lower($2) in lower(n.category))>0
      OR EXISTS (SELECT 1 FROM unnest(n.tags) t WHERE position(lower($2) in lower(t))>0)
      OR EXISTS (
        SELECT 1 FROM public.assistant_knowledge_revisions r WHERE r.user_id=n.user_id
          AND r.note_id=n.id AND r.version=n.version AND position(lower($2) in lower(r.content))>0))`
    : "true";
  const records = await rows(
    db,
    `SELECT n.id,n.title,n.version,n.updated_at,n.wiki_titles,n.category,n.tags,n.tags_locked,${grants},
       ${canShare && superAdmin ? sharedUsersSelect : "ARRAY[]::text[] AS shared_user_ids"},
       false AS shared_read_only,
       ${match} AS matched
     FROM public.assistant_knowledge_notes n WHERE n.user_id=$1::bigint ORDER BY n.updated_at DESC,n.id`,
    c.actor.id,
    ...(query ? [query] : []),
  );

  // 跨账号被授权笔记：仅匹配标题/分类/标签（严禁匹配正文防止侧信道探测正文内容）
  let sharedRecords: Row[] = [];
  if (canShare) {
    const metaMatch = query
      ? `(position(lower($2) in lower(n.title))>0
        OR position(lower($2) in lower(n.category))>0
        OR EXISTS (SELECT 1 FROM unnest(n.tags) t WHERE position(lower($2) in lower(t))>0))`
      : "true";
    sharedRecords = await rows(
      db,
      `SELECT n.id,n.title,n.version,n.updated_at,n.category,n.tags,n.tags_locked,
         ARRAY[]::uuid[] AS employee_ids,
         true AS shared_read_only,
         coalesce(nullif(to_jsonb(u)->>'display_name',''), nullif(to_jsonb(u)->>'username',''), '超级管理员') AS owner_name,
         ${metaMatch} AS matched
       FROM public.assistant_knowledge_user_grants ug
       JOIN public.assistant_knowledge_notes n
         ON (n.user_id, n.id) = (ug.owner_user_id, ug.note_id)
       JOIN public.users u ON u.id = ug.owner_user_id
       WHERE ug.grantee_user_id=$1::bigint
       ORDER BY n.updated_at DESC, n.id`,
      c.actor.id,
      ...(query ? [query] : []),
    );
  }

  const ownedNotes = records
    .filter((row) => row.matched)
    .map((row) =>
      summary(row, { includeSharedUsers: canShare && superAdmin }),
    );
  const sharedNotes = sharedRecords
    .filter((row) => row.matched)
    .map((row) => summary(row));
  const notes = [...ownedNotes, ...sharedNotes].sort(
    (a, b) =>
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() ||
      a.id.localeCompare(b.id),
  );
  const ownedVisible = new Set(ownedNotes.map((note) => note.id));
  const links = resolveKnowledgeLinks(
    records.map((r) => ({
      id: r.id,
      title: r.title,
      wiki_titles: r.wiki_titles,
    })),
  ).filter(
    ({ sourceId, targetId }) =>
      ownedVisible.has(sourceId) && ownedVisible.has(targetId),
  );
  return { notes, links };
}

async function isConfidentialSharedNoteForUser(
  userId: string,
  noteId: string,
): Promise<boolean> {
  if (!(await hasUserGrantsTable(db))) return false;
  const hit = await one(
    db,
    `SELECT 1 FROM public.assistant_knowledge_user_grants
     WHERE grantee_user_id=$1::bigint AND note_id=$2::uuid LIMIT 1`,
    userId,
    noteId,
  );
  return Boolean(hit);
}

async function currentNote(
  tx: Tx,
  userId: string,
  id: string,
  options?: { includeSharedUsers?: boolean; checkConfidential?: boolean },
): Promise<KnowledgeNote> {
  const includeShared =
    Boolean(options?.includeSharedUsers) && (await hasUserGrantsTable(tx));
  const row = await one(
    tx,
    `SELECT n.id,n.title,n.version,n.updated_at,n.category,n.tags,n.tags_locked,r.content,${grants},
      ${includeShared ? sharedUsersSelect : "ARRAY[]::text[] AS shared_user_ids"}
    FROM public.assistant_knowledge_notes n JOIN public.assistant_knowledge_revisions r
      ON (r.user_id,r.note_id,r.version)=(n.user_id,n.id,n.version)
    WHERE n.user_id=$1::bigint AND n.id=$2::uuid`,
    userId,
    id,
  );
  if (!row) {
    if (
      options?.checkConfidential &&
      (await isConfidentialSharedNoteForUser(userId, id))
    ) {
      return confidentialDenied();
    }
    return missing();
  }
  if (
    !row.category?.trim() ||
    !Array.isArray(row.tags) ||
    row.tags.length === 0
  ) {
    const classified = classifyKnowledgeNote(row.title, row.content);
    row.category = classified.category;
    row.tags = classified.tags;
    await tx.$queryRawUnsafe(
      `UPDATE public.assistant_knowledge_notes
       SET category=$3, tags=$4::text[]
       WHERE user_id=$1::bigint AND id=$2::uuid`,
      userId,
      id,
      classified.category,
      classified.tags,
    );
  }
  return {
    ...summary(row, { includeSharedUsers: includeShared }),
    content: row.content,
  };
}

export function readKnowledgeNote(c: Context, id: string) {
  requireAssistant(c);
  return currentNote(db, c.actor.id, parse(noteIdSchema, id), {
    includeSharedUsers: isSuperAdmin(c),
    checkConfidential: true,
  });
}

export async function readKnowledgeRevision(
  c: Context,
  id: string,
  version: string,
): Promise<KnowledgeRevision> {
  requireAssistant(c);
  const noteId = parse(noteIdSchema, id);
  const parsedVersion = parse(versionSchema, Number(version));
  const row = await one(
    db,
    `SELECT note_id AS id,title,version,content,updated_at
    FROM public.assistant_knowledge_revisions WHERE user_id=$1::bigint AND note_id=$2::uuid AND version=$3::int`,
    c.actor.id,
    noteId,
    parsedVersion,
  );
  if (!row) {
    if (await isConfidentialSharedNoteForUser(c.actor.id, noteId)) {
      return confidentialDenied();
    }
    return missing();
  }
  return {
    id: row.id,
    title: row.title,
    version: row.version,
    content: row.content,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** 仅超级管理员可获取可用于跨账号授权知识库笔记的在职站内账号清单。 */
export async function listKnowledgeShareUsers(
  c: Context,
): Promise<KnowledgeShareUser[]> {
  requireAssistant(c);
  if (!isSuperAdmin(c)) {
    fail("FORBIDDEN", "仅超级管理员可查看可授权的站内账号", 403);
  }
  const userRows = await rows(
    db,
    `SELECT u.id::text AS id,
       coalesce(to_jsonb(u)->>'username', '') AS username,
       coalesce(nullif(to_jsonb(u)->>'display_name', ''), nullif(to_jsonb(u)->>'username', ''), '用户 ' || u.id::text) AS display_name
     FROM public.users u
     WHERE u.id <> $1::bigint
       AND coalesce(nullif(to_jsonb(u)->>'status', ''), 'ACTIVE') = 'ACTIVE'
     ORDER BY u.id ASC`,
    c.actor.id,
  );
  return userRows.map((r) => ({
    id: String(r.id),
    username: String(r.username || ""),
    displayName: String(r.display_name || r.username || r.id),
  }));
}

async function validateShareUserIds(
  tx: Tx,
  ownerId: string,
  rawUserIds: string[],
): Promise<string[]> {
  const uniqueIds = [
    ...new Set(
      rawUserIds
        .map((id) => String(id).trim())
        .filter((id) => /^\d+$/.test(id) && id !== ownerId),
    ),
  ];
  if (!uniqueIds.length) return [];
  const validRows = await rows(
    tx,
    `SELECT u.id::text AS id
     FROM public.users u
     WHERE u.id = ANY($1::bigint[])
       AND u.id <> $2::bigint
       AND coalesce(nullif(to_jsonb(u)->>'status', ''), 'ACTIVE') = 'ACTIVE'
     ORDER BY u.id`,
    uniqueIds,
    ownerId,
  );
  if (validRows.length !== uniqueIds.length) {
    fail("INVALID_USERS", "请选择有效的站内活跃账号", 400);
  }
  return uniqueIds;
}

async function replaceNoteUserGrants(
  tx: Tx,
  ownerId: string,
  noteId: string,
  grantedBy: string,
  userIds: string[],
): Promise<void> {
  await tx.$executeRawUnsafe(
    `DELETE FROM public.assistant_knowledge_user_grants
     WHERE owner_user_id=$1::bigint AND note_id=$2::uuid`,
    ownerId,
    noteId,
  );
  if (!userIds.length) return;
  await tx.$executeRawUnsafe(
    `INSERT INTO public.assistant_knowledge_user_grants(owner_user_id, note_id, grantee_user_id, granted_by)
     SELECT $1::bigint, $2::uuid, uid, $4::bigint
     FROM unnest($3::bigint[]) uid`,
    ownerId,
    noteId,
    userIds,
    grantedBy,
  );
}

/** 仅超级管理员可单独更新某条自有笔记的跨账号保密授权名单。 */
export async function updateKnowledgeUserGrants(
  c: Context,
  id: string,
  input: unknown,
): Promise<{ noteId: string; sharedUserIds: string[] }> {
  requireAssistant(c);
  if (!isSuperAdmin(c)) {
    fail("FORBIDDEN", "仅超级管理员可向其他账号授权知识库笔记", 403);
  }
  const noteId = parse(noteIdSchema, id);
  const { userIds } = parse(knowledgeUserGrantsUpdateSchema, input);
  if (!(await hasUserGrantsTable(db))) {
    fail("MIGRATION_REQUIRED", "跨账号授权功能尚未完成数据库迁移", 503);
  }
  return db.$transaction(async (tx) => {
    const owned = await one(
      tx,
      `SELECT id FROM public.assistant_knowledge_notes
       WHERE user_id=$1::bigint AND id=$2::uuid FOR SHARE`,
      c.actor.id,
      noteId,
    );
    if (!owned) return missing();
    const validIds = await validateShareUserIds(tx, c.actor.id, userIds);
    await replaceNoteUserGrants(tx, c.actor.id, noteId, c.actor.id, validIds);
    return { noteId, sharedUserIds: validIds };
  });
}

export async function saveKnowledge(
  c: Context,
  input: unknown,
): Promise<KnowledgeNote> {
  requireAssistant(c);
  const {
    id,
    title,
    version,
    content,
    employeeIds,
    category,
    tags,
    tagsLocked,
    sharedUserIds,
  } = parse(knowledgeSaveSchema, input);
  const superAdmin = isSuperAdmin(c);
  if (sharedUserIds !== undefined && !superAdmin && sharedUserIds.length > 0) {
    fail("FORBIDDEN", "仅超级管理员可向其他账号授权知识库笔记", 403);
  }
  const user = c.actor.id;
  const unique = [...new Set(employeeIds.map((id) => id.toLowerCase()))];
  const { sections, wikiTitles } = indexKnowledgeMarkdown(content);
  const classified = resolveSavedClassification({
    title,
    content,
    category,
    tags,
    tagsLocked,
  });
  return db.$transaction(async (tx) => {
    const head =
      version === 0
        ? await one(
            tx,
            `INSERT INTO public.assistant_knowledge_notes(user_id,id,title,version,wiki_titles,category,tags,tags_locked)
          VALUES($1::bigint,$2::uuid,$3,1,$4::text[],$5,$6::text[],$7::boolean) ON CONFLICT DO NOTHING RETURNING version`,
            user,
            id,
            title,
            wikiTitles,
            classified.category,
            classified.tags,
            classified.tagsLocked,
          )
        : await one(
            tx,
            `UPDATE public.assistant_knowledge_notes SET title=$3,wiki_titles=$4::text[],
          category=$6,tags=$7::text[],tags_locked=$8::boolean,
          version=version+1,updated_at=now() WHERE user_id=$1::bigint AND id=$2::uuid AND version=$5::int RETURNING version`,
            user,
            id,
            title,
            wikiTitles,
            version,
            classified.category,
            classified.tags,
            classified.tagsLocked,
          );
    if (!head) return changed();
    if (unique.length) {
      const valid = await rows(
        tx,
        `SELECT id FROM public.personal_assistant_employees
        WHERE user_id=$1::bigint AND id=ANY($2::uuid[]) AND NOT archived ORDER BY id FOR SHARE`,
        user,
        unique,
      );
      if (valid.length !== unique.length)
        fail("INVALID_EMPLOYEES", "请选择当前账号下的在职员工", 400);
    }
    await tx.$executeRawUnsafe(
      `INSERT INTO public.assistant_knowledge_revisions(user_id,note_id,version,title,content)
      VALUES($1::bigint,$2::uuid,$3::int,$4,$5)`,
      user,
      id,
      head.version,
      title,
      content,
    );
    await tx.$executeRawUnsafe(
      "DELETE FROM public.assistant_knowledge_grants WHERE user_id=$1::bigint AND note_id=$2::uuid",
      user,
      id,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO public.assistant_knowledge_grants(user_id,note_id,employee_id)
      SELECT $1::bigint,$2::uuid,e FROM unnest($3::uuid[]) e`,
      user,
      id,
      unique,
    );
    await tx.$executeRawUnsafe(
      "DELETE FROM public.assistant_knowledge_sections WHERE user_id=$1::bigint AND note_id=$2::uuid",
      user,
      id,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO public.assistant_knowledge_sections(user_id,note_id,ordinal,heading,excerpt)
      SELECT $1::bigint,$2::uuid,idx::int,part->>'heading',part->>'excerpt'
      FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS parts(part,idx)`,
      user,
      id,
      JSON.stringify(sections),
    );
    if (sharedUserIds !== undefined && superAdmin && (await hasUserGrantsTable(tx))) {
      const validUsers = await validateShareUserIds(tx, user, sharedUserIds);
      await replaceNoteUserGrants(tx, user, id, user, validUsers);
    }
    return currentNote(tx, user, id, { includeSharedUsers: superAdmin });
  });
}

export async function deleteKnowledge(c: Context, id: string, input: unknown) {
  requireAssistant(c);
  const { version } = parse(
    z.object({ version: versionSchema }).strict(),
    input,
  );
  const result = await one(
    db,
    `DELETE FROM public.assistant_knowledge_notes
    WHERE user_id=$1::bigint AND id=$2::uuid AND version=$3::int RETURNING id`,
    c.actor.id,
    parse(noteIdSchema, id),
    version,
  );
  if (!result) return changed();
  return { deleted: true };
}

// Keep the employee's authorization boundary separate from topical relevance.
// Split boilerplate before generating n-grams so adjacent fragments cannot form keywords.
export function employeeKnowledgeTerms(query: string) {
  const focus = query.slice(0, 8000)
    .replace(/修[这那一批些组张个下]{0,6}图/g, "修图")
    .replace(/验收标准|实际内容|实施计划|检查日期|数据分析|工作计划|交付物|交付|验收|核对|负责人|分析师|管理员|数据|分析|计划|执行|拆解|拆分|生成|整理|制作|目标|推进|监控|完成|需要|汇总|每周|每日|全年|每月|检查|依据|提供|资料|说明|输出|结果|要求|内容|报告|记录|合并|标准|规范|按照|根据|文件格式|附件|工作表|表格|文档|任务|实际|对应|包括|明确|确认|独立|步骤|通过|本轮|处理|更新|数量|注意|相关|参考|公司|本次|验证|质量|时间|问题|业务|实施|版本|标注|来源|清单|避免|不得|禁止|缺少|已有|进度|合理|使用|统计|基线|建立|支持|切换|节点|管理|建议|优先|单独|安排|进行|方案|方式|需求|真实|可用|信息|分工|产出|展示|完整|重要|必要|本期|保留|修改|正确|包含|跟踪|运营|策划|策略|优化|复盘|提升|效果|流程|体系|方法|模板|指标|转化|增长|推广|项目|团队|员工|渠道|用户|客户|品牌|市场|活动|规则|框架|逻辑|维度|机制|能力|技巧|指南|教程|技能|核心|重点|基础|通用|日常|整体|综合|全面|持续|阶段|周期|对比|评估|诊断|定位|方向|思路|结构|设计|打造|提炼/g, " ");
  return teamKnowledgeTerms(focus).filter(term =>
    !/^(?:[0-9_-]+|xlsx?|csv|pdf|html|docx?|pptx?|json|sop|https?|www|文件|产物|文字|素材|格式|文本|说明|需要)$/i.test(term));
}

const verticalDomainGuards: ReadonlyArray<{
  category: string;
  titlePattern: RegExp;
  queryPattern: RegExp;
}> = [
  {
    category: "视频与导演",
    titlePattern:
      /短视频|前\s*3\s*秒钩子|钩子|口播|分镜|导演|穿戴商品视频|视频拆解|运镜|跨镜头/i,
    queryPattern:
      /视频|短视频|脚本|口播|钩子|分镜|镜头|拍摄|导演|运镜|完播|剪辑|配音|播音|画面|成片|video|storyboard/i,
  },
  {
    category: "后期与剪辑",
    titlePattern:
      /精剪|达芬奇|davinci|套底|母版响度|母带响度|响度质检|剪映|卡点|多机位|调色/i,
    queryPattern:
      /剪辑|精剪|达芬奇|davinci|套底|响度|母带|母版|剪映|音轨|画幅|字幕|调色|音频|视频|成片|lufs|conform/i,
  },
  {
    category: "剧本与内容",
    titlePattern: /短剧|编剧|拆书|扫榜|网文|戏剧引擎|剧本医生|防吃书/i,
    queryPattern:
      /短剧|剧本|编剧|拆书|扫榜|网文|小说|戏剧|分集|剧情|脚本|选题|文案|口播|开场白/i,
  },
  {
    category: "视觉与品牌",
    titlePattern:
      /修图|精修|重打光|印前|cmyk|刀版|吊牌|拼版|vi\s*规范|品牌视觉/i,
    queryPattern:
      /修图|精修|打光|重打光|图片|主图|详情页|海报|视觉|设计|印前|印刷|吊牌|包装|cmyk|出血|刀版|拼版|色调|光影|阶调|质感|色彩|brand|vi|image|photo/i,
  },
];

function distinctMatchedTerms(terms: readonly string[], text: string): string[] {
  const matched: string[] = [];
  for (const term of [...terms].sort((a, b) => b.length - a.length)) {
    if (text.includes(term) && !matched.some((word) => word.includes(term))) {
      matched.push(term);
    }
  }
  return matched;
}

const isSpecificKnowledgeTerm = (word: string) =>
  word.length >= 3 || /^[a-z0-9][a-z0-9_-]{1,}$/i.test(word);

/**
 * 引用前核对知识库候选与当前任务是否高度匹配：
 * 1. 垂直专业域（视频/后期/剧本/视觉）强制要求任务出现对应领域信号，防止泛词跨领域误撞；
 * 2. 基于互不重叠的独立有效词核对命中强度，拦截长任务中仅凭单个 2 字泛词命中小标题的弱碰撞。
 */
export function isKnowledgeHitRelevant(
  query: string,
  candidate: {
    title: string;
    heading: string;
    excerpt: string;
    category?: string;
    tags?: string[];
  },
): boolean {
  const normalizedQuery = query
    .slice(0, 8000)
    .normalize("NFKC")
    .replace(/修[这那一批些组张个下]{0,6}图/g, "修图");
  const resolvedCategory =
    candidate.category && candidate.category.trim()
      ? candidate.category.trim()
      : classifyKnowledgeNote(candidate.title, candidate.excerpt).category;
  for (const guard of verticalDomainGuards) {
    const belongsToDomain =
      resolvedCategory === guard.category ||
      guard.titlePattern.test(candidate.title);
    if (belongsToDomain && !guard.queryPattern.test(normalizedQuery)) {
      return false;
    }
  }

  const terms = employeeKnowledgeTerms(normalizedQuery);
  if (!terms.length) return false;
  const titleText = [candidate.title, ...(candidate.tags ?? [])]
    .join("\n")
    .toLowerCase();
  const headingText = candidate.heading.toLowerCase();
  const bodyText = candidate.excerpt.toLowerCase();
  const combinedText = `${titleText}\n${headingText}\n${bodyText}`;

  const allMatches = distinctMatchedTerms(terms, combinedText);
  if (!allMatches.length) return false;

  const titleMatches = distinctMatchedTerms(terms, titleText);
  const headingMatches = distinctMatchedTerms(terms, headingText);
  const bodyMatches = distinctMatchedTerms(terms, bodyText);
  const shortQuery = terms.length <= 3;

  if (
    titleMatches.length >= 1 &&
    (titleMatches.some(isSpecificKnowledgeTerm) ||
      allMatches.length >= 2 ||
      headingMatches.length >= 1 ||
      bodyMatches.length >= 1 ||
      shortQuery)
  ) {
    return true;
  }
  if (
    headingMatches.length >= 1 &&
    (titleMatches.length >= 1 ||
      allMatches.length >= 2 ||
      (headingMatches.some(isSpecificKnowledgeTerm) &&
        (bodyMatches.length >= 1 || shortQuery)))
  ) {
    return true;
  }
  if (bodyMatches.length >= 2 || bodyMatches.some(isSpecificKnowledgeTerm)) {
    return true;
  }
  return false;
}

/** Only echo words from the request, never extra text from a private excerpt. */
export function knowledgeMatchLabel(query: string, hit: KnowledgeHit) {
  if (hit.confidential) return "";
  const searchable = [hit.title, hit.heading, hit.excerpt].join("\n").toLowerCase();
  const words: string[] = [];
  for (const term of employeeKnowledgeTerms(query).sort((a, b) => b.length - a.length)) {
    if (searchable.includes(term) && !words.some(word => word.includes(term))) words.push(term);
    if (words.length === 2) break;
  }
  return words.length ? " · 匹配「" + words.join("、") + "」" : "";
}

export async function searchEmployeeKnowledge(
  userId: string,
  employeeId: string,
  query: string,
  options?: { limit?: number },
): Promise<KnowledgeHit[]> {
  const limit = Math.max(1, Math.min(8, Math.trunc(options?.limit ?? 4)));
  const candidateLimit = Math.min(24, Math.max(limit * 4, 12));
  const terms = employeeKnowledgeTerms(query);
  if (!terms.length) return [];
  const canShare = await hasUserGrantsTable(db);
  const candidatesSql = canShare
    ? `candidates AS MATERIALIZED (
      SELECT n.id,n.title,n.version,n.updated_at,s.heading,s.excerpt,s.ordinal,
        COALESCE(n.category,'') AS category, COALESCE(n.tags,'{}'::text[]) AS tags,
        lower(n.title) AS normalized_title,lower(s.heading) AS normalized_heading,
        lower(s.excerpt) AS normalized_excerpt, false AS confidential
      FROM public.assistant_knowledge_grants g
      JOIN public.personal_assistant_employees e ON (e.user_id,e.id)=(g.user_id,g.employee_id) AND NOT e.archived
      JOIN public.assistant_knowledge_notes n ON (n.user_id,n.id)=(g.user_id,g.note_id)
      JOIN public.assistant_knowledge_sections s ON (s.user_id,s.note_id)=(n.user_id,n.id)
      WHERE g.user_id=$1::bigint AND g.employee_id=$2::uuid
      UNION ALL
      SELECT n.id,n.title,n.version,n.updated_at,s.heading,s.excerpt,s.ordinal,
        COALESCE(n.category,'') AS category, COALESCE(n.tags,'{}'::text[]) AS tags,
        lower(n.title) AS normalized_title,lower(s.heading) AS normalized_heading,
        lower(s.excerpt) AS normalized_excerpt, true AS confidential
      FROM public.assistant_knowledge_user_grants ug
      JOIN public.personal_assistant_employees e ON e.user_id=ug.grantee_user_id AND e.id=$2::uuid AND NOT e.archived
      JOIN public.assistant_knowledge_notes n ON (n.user_id,n.id)=(ug.owner_user_id,ug.note_id)
      JOIN public.assistant_knowledge_sections s ON (s.user_id,s.note_id)=(n.user_id,n.id)
      WHERE ug.grantee_user_id=$1::bigint
    )`
    : `candidates AS MATERIALIZED (
      SELECT n.id,n.title,n.version,n.updated_at,s.heading,s.excerpt,s.ordinal,
        COALESCE(n.category,'') AS category, COALESCE(n.tags,'{}'::text[]) AS tags,
        lower(n.title) AS normalized_title,lower(s.heading) AS normalized_heading,
        lower(s.excerpt) AS normalized_excerpt, false AS confidential
      FROM public.assistant_knowledge_grants g
      JOIN public.personal_assistant_employees e ON (e.user_id,e.id)=(g.user_id,g.employee_id) AND NOT e.archived
      JOIN public.assistant_knowledge_notes n ON (n.user_id,n.id)=(g.user_id,g.note_id)
      JOIN public.assistant_knowledge_sections s ON (s.user_id,s.note_id)=(n.user_id,n.id)
      WHERE g.user_id=$1::bigint AND g.employee_id=$2::uuid
    )`;
  // Normalize each allowed section once, even when a Chinese query has many overlapping terms.
  const found = await rows(
    db,
    `WITH terms AS (
      SELECT word,least(length(word),4) AS weight FROM unnest($3::text[]) word
    ), ${candidatesSql}, scored AS (
      SELECT c.*,rank.*,row_number() OVER (
        PARTITION BY c.id ORDER BY rank.score DESC,c.ordinal
      ) AS section_no
      FROM candidates c
      CROSS JOIN LATERAL (
        SELECT sum(weight * (5*in_title + 4*in_heading + 2*in_body)) AS score,
          max(in_heading) AS heading_hit, max(in_title) AS title_hit,
          max(weight*in_body) AS strongest, sum(in_body) AS body_hits
        FROM (
          SELECT weight,(position(word in c.normalized_title)>0)::int AS in_title,
            (position(word in c.normalized_heading)>0)::int AS in_heading,
            (position(word in c.normalized_excerpt)>0)::int AS in_body
          FROM terms
        ) matches
      ) rank
      WHERE rank.title_hit=1 OR rank.heading_hit=1 OR rank.strongest>=3 OR rank.body_hits>=2
    )
    SELECT id,title,version,heading,excerpt,category,tags,confidential FROM scored
    WHERE section_no=1 OR (section_no=2 AND (heading_hit=1 OR strongest>=3 OR body_hits>=2))
    ORDER BY score DESC,updated_at DESC,id,ordinal LIMIT $4::int`,
    userId, employeeId, terms, candidateLimit,
  );
  return found
    .filter((r) =>
      isKnowledgeHitRelevant(query, {
        title: r.title,
        heading: r.heading,
        excerpt: r.excerpt,
        category: typeof r.category === "string" ? r.category : "",
        tags: Array.isArray(r.tags) ? r.tags : [],
      }),
    )
    .slice(0, limit)
    .map((r) => ({
      noteId: r.id,
      title: r.title,
      version: r.version,
      heading: r.heading,
      excerpt: r.excerpt,
      ...(r.confidential === true ? { confidential: true } : {}),
    }));
}

/** Revalidate only the returned note revisions before reusing retrieved material. */
export async function employeeKnowledgeStillCurrent(
  userId: string,
  employeeId: string,
  hits: ReadonlyArray<Pick<KnowledgeHit, "noteId" | "version">>,
): Promise<boolean> {
  if (!hits.length) return true;
  const canShare = await hasUserGrantsTable(db);
  const checkSql = canShare
    ? `SELECT NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS hit("noteId" uuid,version integer)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.assistant_knowledge_grants g
        JOIN public.personal_assistant_employees e ON (e.user_id,e.id)=(g.user_id,g.employee_id) AND NOT e.archived
        JOIN public.assistant_knowledge_notes n ON (n.user_id,n.id)=(g.user_id,g.note_id)
        WHERE g.user_id=$1::bigint AND g.employee_id=$2::uuid AND n.id=hit."noteId" AND n.version=hit.version
      ) AND NOT EXISTS (
        SELECT 1 FROM public.assistant_knowledge_user_grants ug
        JOIN public.personal_assistant_employees e ON e.user_id=ug.grantee_user_id AND e.id=$2::uuid AND NOT e.archived
        JOIN public.assistant_knowledge_notes n ON (n.user_id,n.id)=(ug.owner_user_id,ug.note_id)
        WHERE ug.grantee_user_id=$1::bigint AND n.id=hit."noteId" AND n.version=hit.version
      )
    ) AS current`
    : `SELECT NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS hit("noteId" uuid,version integer)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.assistant_knowledge_grants g
        JOIN public.personal_assistant_employees e ON (e.user_id,e.id)=(g.user_id,g.employee_id) AND NOT e.archived
        JOIN public.assistant_knowledge_notes n ON (n.user_id,n.id)=(g.user_id,g.note_id)
        WHERE g.user_id=$1::bigint AND g.employee_id=$2::uuid AND n.id=hit."noteId" AND n.version=hit.version
      )
    ) AS current`;
  const result = await one(
    db,
    checkSql,
    userId,
    employeeId,
    JSON.stringify(hits.map(({ noteId, version }) => ({ noteId, version }))),
  );
  return result?.current === true;
}

/** 检索当前用户自身知识库及超级管理员保密授权给本账号的知识库章节，供小序主对话作为长久记忆库自动召回。 */
export async function searchUserKnowledge(
  userId: string,
  query: string,
  options?: { limit?: number },
): Promise<KnowledgeHit[]> {
  const hasNotes = await one(
    db,
    "SELECT to_regclass('public.assistant_knowledge_notes') IS NOT NULL AND to_regclass('public.assistant_knowledge_sections') IS NOT NULL AS ok",
  );
  if (hasNotes?.ok !== true) return [];
  const limit = Math.max(1, Math.min(8, Math.trunc(options?.limit ?? 5)));
  const candidateLimit = Math.min(24, Math.max(limit * 4, 12));
  const terms = employeeKnowledgeTerms(query);
  const canShare = await hasUserGrantsTable(db);
  const candidatesSql = canShare
    ? `candidates AS MATERIALIZED (
      SELECT n.id,n.title,n.version,n.updated_at,s.heading,s.excerpt,s.ordinal,
        COALESCE(n.category,'') AS category, COALESCE(n.tags,'{}'::text[]) AS tags,
        lower(n.title) AS normalized_title,lower(s.heading) AS normalized_heading,
        lower(s.excerpt) AS normalized_excerpt, false AS confidential
      FROM public.assistant_knowledge_notes n
      JOIN public.assistant_knowledge_sections s ON (s.user_id,s.note_id)=(n.user_id,n.id)
      WHERE n.user_id=$1::bigint
      UNION ALL
      SELECT n.id,n.title,n.version,n.updated_at,s.heading,s.excerpt,s.ordinal,
        COALESCE(n.category,'') AS category, COALESCE(n.tags,'{}'::text[]) AS tags,
        lower(n.title) AS normalized_title,lower(s.heading) AS normalized_heading,
        lower(s.excerpt) AS normalized_excerpt, true AS confidential
      FROM public.assistant_knowledge_user_grants ug
      JOIN public.assistant_knowledge_notes n ON (n.user_id,n.id)=(ug.owner_user_id,ug.note_id)
      JOIN public.assistant_knowledge_sections s ON (s.user_id,s.note_id)=(n.user_id,n.id)
      WHERE ug.grantee_user_id=$1::bigint
    )`
    : `candidates AS MATERIALIZED (
      SELECT n.id,n.title,n.version,n.updated_at,s.heading,s.excerpt,s.ordinal,
        COALESCE(n.category,'') AS category, COALESCE(n.tags,'{}'::text[]) AS tags,
        lower(n.title) AS normalized_title,lower(s.heading) AS normalized_heading,
        lower(s.excerpt) AS normalized_excerpt, false AS confidential
      FROM public.assistant_knowledge_notes n
      JOIN public.assistant_knowledge_sections s ON (s.user_id,s.note_id)=(n.user_id,n.id)
      WHERE n.user_id=$1::bigint
    )`;
  const found: Row[] = terms.length
    ? await rows(
        db,
        `WITH terms AS (
          SELECT word,least(length(word),4) AS weight FROM unnest($2::text[]) word
        ), ${candidatesSql}
        SELECT c.id,c.title,c.version,c.heading,c.excerpt,c.category,c.tags,c.confidential FROM candidates c
        CROSS JOIN LATERAL (SELECT sum(weight * (
            CASE WHEN position(word in c.normalized_title)>0 THEN 5 ELSE 0 END +
            CASE WHEN position(word in c.normalized_heading)>0 THEN 4 ELSE 0 END +
            CASE WHEN position(word in c.normalized_excerpt)>0 THEN 2 ELSE 0 END
          )) AS score FROM terms) rank
        WHERE rank.score>0 ORDER BY rank.score DESC,c.updated_at DESC,c.id,c.ordinal LIMIT $3::int`,
        userId,
        terms,
        candidateLimit,
      )
    : [];
  return found
    .filter((r) =>
      isKnowledgeHitRelevant(query, {
        title: r.title,
        heading: r.heading,
        excerpt: r.excerpt,
        category: typeof r.category === "string" ? r.category : "",
        tags: Array.isArray(r.tags) ? r.tags : [],
      }),
    )
    .slice(0, limit)
    .map((r) => ({
      noteId: r.id,
      title: r.title,
      version: r.version,
      heading: r.heading,
      excerpt: r.excerpt,
      ...(r.confidential === true ? { confidential: true } : {}),
    }));
}
