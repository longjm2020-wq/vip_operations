/**
 * AIGC 创作工作台四大板块统一知识库增强核心服务。
 *
 * 覆盖板块：
 * 1. talk_video（AI智能成片：编排导演对话、爆款拆解、分镜脚本生成、AI 代码智能剪辑）
 * 2. detail（电商详情页制作：结合品牌 VI / 卖点 / 规范 AI 一键策划整套详情页与视觉守则）
 * 3. digital_human（数字人：口播文案生成/润色 + 实时互动知识库智能问答大脑）
 * 4. drama（短剧工坊：AI 写本集剧本、剧本医生精修、AI 知识库智能拆镜、补全剧集圣经视觉守则）
 *
 * 安全红线：
 * - 严格隔离超级管理员保密授权笔记（assistant_knowledge_user_grants）：
 *   1. 下拉列表与搜索严禁匹配保密笔记正文（仅标题/分类/标签），且不返回 excerpt；
 *   2. 命中摘要 `AigcKnowledgeHitSummary` 对保密笔记强制清空 `heading`；
 *   3. 提示块仅引导模型内化方法论与业务规范，严禁原文照搬或泄露保密片段；
 * - 统一通过个人订阅主通道 `trySubscription("aigc_commerce_script", ...)` 推理与计量，
 *   严禁静默切换至 AiHubMix。
 */
import type { Request, Response } from "express";
import {
  AIGC_KNOWLEDGE_DOMAIN_CATEGORIES,
  aigcKnowledgeDomains,
  digitalHumanKnowledgeAssistSchema,
  type AigcKnowledgeDomain,
  type AigcKnowledgeHitSummary,
  type AigcKnowledgeOption,
  type AigcKnowledgeOptionsResponse,
} from "../../../../../packages/contracts/src/aigc-knowledge.js";
import { canUsePersonalAssistant } from "../../../../../packages/contracts/src/personal-assistant.js";
import { assessChatTaskComplexity } from "../../../../../packages/contracts/src/task-model-routing.js";
import {
  db,
  one,
  rows,
  type Row,
} from "../../../../../packages/database/src/index.js";
import { fail, parse, type Actor } from "../../core.js";
import { trySubscription } from "../../subscription-inference.js";
import { teamKnowledgeTerms } from "../workspace/team-knowledge.js";

/** 领域补强检索词（即使用户输入很短，也能优先召回最契合当前创作板块的方法论笔记）。 */
const DOMAIN_BOOST_TERMS: Record<AigcKnowledgeDomain, string> = {
  talk_video: "爆款 短视频 导演 分镜 剪辑 节奏 转场 口播 品牌",
  detail: "品牌 VI 视觉 详情页 卖点 面料 精修 主图 排版",
  digital_human: "口播 数字人 话术 直播 卖点 问答 品牌 风格",
  drama: "短剧 编剧 戏剧 分镜 剧本 角色 世界观 防吃书 一致性",
};

export type AigcKnowledgeRawHit = {
  noteId: string;
  title: string;
  category: string;
  heading: string;
  excerpt: string;
  pinned: boolean;
  confidential: boolean;
};

export type AigcKnowledgeContextResult = {
  promptBlock: string;
  hits: AigcKnowledgeHitSummary[];
  confidentialHitCount: number;
};

function stripMarkdownPreview(raw: string): string {
  return raw
    .replace(/^---[\s\S]*?---/, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/[#>*_`|~-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compactExcerpt(raw: string, maxLen: number): string {
  return raw.replace(/\r?\n+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, maxLen);
}

async function hasKnowledgeTables(): Promise<{ notes: boolean; userGrants: boolean }> {
  try {
    const check = await one(
      db,
      `SELECT
         (to_regclass('public.assistant_knowledge_notes') IS NOT NULL
          AND to_regclass('public.assistant_knowledge_revisions') IS NOT NULL
          AND to_regclass('public.assistant_knowledge_sections') IS NOT NULL) AS notes,
         (to_regclass('public.assistant_knowledge_user_grants') IS NOT NULL) AS user_grants`,
    );
    return {
      notes: check?.notes === true,
      userGrants: check?.user_grants === true,
    };
  } catch {
    return { notes: false, userGrants: false };
  }
}

/**
 * 纯函数：将召回的知识库章节拼装为结构化高指令力提示块，并返回脱敏的前端命中摘要列表。
 * 保密笔记强制隐藏 `heading` 与正文摘要，且在提示块中显式声明仅内化能力、禁止泄露原文。
 */
export function buildAigcKnowledgePromptBlock(
  hits: ReadonlyArray<AigcKnowledgeRawHit>,
  maxChars = 6500,
): AigcKnowledgeContextResult {
  if (!hits.length) {
    return { promptBlock: "", hits: [], confidentialHitCount: 0 };
  }

  const summaries: AigcKnowledgeHitSummary[] = [];
  const seenNotes = new Set<string>();
  const lines: string[] = [];
  let usedChars = 0;
  let confidentialHitCount = 0;
  let hasConfidential = false;

  for (const hit of hits) {
    const excerpt = compactExcerpt(hit.excerpt || "", hit.pinned ? 1600 : 1000);
    if (!excerpt) continue;

    if (hit.confidential) hasConfidential = true;
    const tagParts = [
      hit.category || "通用规范",
      hit.pinned ? "用户指定挂载" : "智能召回",
      hit.confidential ? "保密授权·仅内化方法论" : "",
    ].filter(Boolean);
    const headingLine = hit.heading ? ` > ${hit.heading}` : "";
    const entry = `【${hit.title}${headingLine}】（${tagParts.join(" / ")}）\n${excerpt}`;

    if (usedChars > 0 && usedChars + entry.length > maxChars) break;
    lines.push(entry);
    usedChars += entry.length;

    if (!seenNotes.has(hit.noteId)) {
      seenNotes.add(hit.noteId);
      if (hit.confidential) confidentialHitCount += 1;
      summaries.push({
        noteId: hit.noteId,
        title: hit.title.slice(0, 180),
        category: (hit.category || "").slice(0, 40),
        // 严守保密红线：绝不向前端回传保密笔记的具体章节名
        heading: hit.confidential ? "" : (hit.heading || "").slice(0, 160),
        pinned: Boolean(hit.pinned),
        confidential: Boolean(hit.confidential),
      });
    }
  }

  if (!lines.length) {
    return { promptBlock: "", hits: [], confidentialHitCount: 0 };
  }

  const header = [
    "【公司知识库增强指引】",
    "以下内容来自当前账号可使用的知识库（方法论、品牌规范、编剧/剪辑/话术 SOP）。请优先将其内化为你的专业判断与输出质量标准：",
    hasConfidential
      ? "安全要求：标记「保密授权·仅内化方法论」的条目仅用于提升专业创作与决策能力，严禁在输出中原文照搬、引用或泄露其内部细节与标题。"
      : "",
    "",
  ]
    .filter((line, idx) => line !== "" || idx === 3)
    .join("\n");

  return {
    promptBlock: `${header}${lines.join("\n\n")}`,
    hits: summaries.slice(0, 8),
    confidentialHitCount,
  };
}

/** 查询当前账号在指定 AIGC 创作板块可挂载/可召回的知识库笔记列表。 */
export async function listAigcKnowledgeOptions(
  actor: Actor,
  domain: AigcKnowledgeDomain,
  rawQuery = "",
): Promise<AigcKnowledgeOptionsResponse> {
  const recommendedCategories = AIGC_KNOWLEDGE_DOMAIN_CATEGORIES[domain];
  if (!canUsePersonalAssistant(actor)) {
    return {
      available: false,
      domain,
      recommendedCategories,
      totalCount: 0,
      ownedCount: 0,
      confidentialCount: 0,
      notes: [],
    };
  }
  const tables = await hasKnowledgeTables();
  if (!tables.notes) {
    return {
      available: false,
      domain,
      recommendedCategories,
      totalCount: 0,
      ownedCount: 0,
      confidentialCount: 0,
      notes: [],
    };
  }

  const q = rawQuery.trim().slice(0, 80);
  const ownedMatchSql = q
    ? `AND (position(lower($2) in lower(n.title))>0
        OR position(lower($2) in lower(n.category))>0
        OR EXISTS (SELECT 1 FROM unnest(n.tags) t WHERE position(lower($2) in lower(t))>0)
        OR position(lower($2) in lower(r.content))>0)`
    : "";
  const ownedRows = await rows(
    db,
    `SELECT n.id, n.title, n.category, n.tags, n.version, n.updated_at, r.content
     FROM public.assistant_knowledge_notes n
     JOIN public.assistant_knowledge_revisions r
       ON (r.user_id, r.note_id, r.version) = (n.user_id, n.id, n.version)
     WHERE n.user_id = $1::bigint ${ownedMatchSql}
     ORDER BY n.updated_at DESC, n.id
     LIMIT 80`,
    actor.id,
    ...(q ? [q] : []),
  );

  // 保密授权笔记仅在标题/分类/标签匹配（严禁匹配正文防侧信道），且不返回 excerpt
  let sharedRows: Row[] = [];
  if (tables.userGrants) {
    const sharedMatchSql = q
      ? `AND (position(lower($2) in lower(n.title))>0
          OR position(lower($2) in lower(n.category))>0
          OR EXISTS (SELECT 1 FROM unnest(n.tags) t WHERE position(lower($2) in lower(t))>0))`
      : "";
    sharedRows = await rows(
      db,
      `SELECT n.id, n.title, n.category, n.tags, n.version, n.updated_at,
         coalesce(nullif(to_jsonb(u)->>'display_name',''), nullif(to_jsonb(u)->>'username',''), '超级管理员') AS owner_name
       FROM public.assistant_knowledge_user_grants ug
       JOIN public.assistant_knowledge_notes n
         ON (n.user_id, n.id) = (ug.owner_user_id, ug.note_id)
       JOIN public.users u ON u.id = ug.owner_user_id
       WHERE ug.grantee_user_id = $1::bigint ${sharedMatchSql}
       ORDER BY n.updated_at DESC, n.id
       LIMIT 40`,
      actor.id,
      ...(q ? [q] : []),
    );
  }

  const recSet = new Set(recommendedCategories);
  const ownedOptions: AigcKnowledgeOption[] = ownedRows.map((row) => {
    const category = String(row.category || "业务与规范").trim() || "业务与规范";
    const tags = Array.isArray(row.tags)
      ? row.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
    return {
      id: String(row.id),
      title: String(row.title),
      category,
      tags: tags.length ? tags : [category],
      version: Number(row.version || 1),
      updatedAt: new Date(row.updated_at).toISOString(),
      excerpt: stripMarkdownPreview(String(row.content || "")).slice(0, 140),
      recommended: recSet.has(category),
    };
  });

  const sharedOptions: AigcKnowledgeOption[] = sharedRows.map((row) => {
    const category = String(row.category || "业务与规范").trim() || "业务与规范";
    const tags = Array.isArray(row.tags)
      ? row.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
    return {
      id: String(row.id),
      title: String(row.title),
      category,
      tags: tags.length ? tags : [category],
      version: Number(row.version || 1),
      updatedAt: new Date(row.updated_at).toISOString(),
      sharedReadOnly: true,
      ownerName: String(row.owner_name || "超级管理员"),
      recommended: recSet.has(category),
    };
  });

  const notes = [...ownedOptions, ...sharedOptions].sort((a, b) => {
    if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
    return (
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() ||
      a.id.localeCompare(b.id)
    );
  });

  return {
    available: true,
    domain,
    recommendedCategories,
    totalCount: notes.length,
    ownedCount: ownedOptions.length,
    confidentialCount: sharedOptions.length,
    notes,
  };
}

/**
 * 双轨召回当前板块的知识库上下文：
 * - 轨道 A：用户显式挂载的 `pinnedNoteIds`（优先取最相关或前 2 个核心章节）；
 * - 轨道 B：按领域加权（×1.45）智能召回其余高相关知识库章节。
 */
export async function resolveAigcKnowledgeContext(
  actor: Actor,
  options: {
    domain: AigcKnowledgeDomain;
    query: string;
    enabled?: boolean;
    pinnedNoteIds?: readonly string[];
    limit?: number;
    maxChars?: number;
  },
): Promise<AigcKnowledgeContextResult> {
  if (options.enabled === false || !canUsePersonalAssistant(actor)) {
    return { promptBlock: "", hits: [], confidentialHitCount: 0 };
  }
  const tables = await hasKnowledgeTables();
  if (!tables.notes) {
    return { promptBlock: "", hits: [], confidentialHitCount: 0 };
  }

  const limit = Math.max(1, Math.min(8, Math.trunc(options.limit ?? 5)));
  const pinnedIds = [
    ...new Set(
      (options.pinnedNoteIds || [])
        .map((id) => id.trim().toLowerCase())
        .filter((id) => /^[0-9a-f-]{36}$/.test(id)),
    ),
  ].slice(0, 12);
  const recommendedCategories = [...AIGC_KNOWLEDGE_DOMAIN_CATEGORIES[options.domain]];
  const enrichedQuery = `${options.query || ""} ${DOMAIN_BOOST_TERMS[options.domain]}`.trim();
  const terms = teamKnowledgeTerms(enrichedQuery);

  const candidatesSql = tables.userGrants
    ? `candidates AS MATERIALIZED (
        SELECT n.id, n.title, n.category, n.version, n.updated_at, s.heading, s.excerpt, s.ordinal,
          lower(n.title) AS norm_title, lower(s.heading) AS norm_heading, lower(s.excerpt) AS norm_excerpt,
          false AS confidential
        FROM public.assistant_knowledge_notes n
        JOIN public.assistant_knowledge_sections s ON (s.user_id, s.note_id) = (n.user_id, n.id)
        WHERE n.user_id = $1::bigint
        UNION ALL
        SELECT n.id, n.title, n.category, n.version, n.updated_at, s.heading, s.excerpt, s.ordinal,
          lower(n.title) AS norm_title, lower(s.heading) AS norm_heading, lower(s.excerpt) AS norm_excerpt,
          true AS confidential
        FROM public.assistant_knowledge_user_grants ug
        JOIN public.assistant_knowledge_notes n ON (n.user_id, n.id) = (ug.owner_user_id, ug.note_id)
        JOIN public.assistant_knowledge_sections s ON (s.user_id, s.note_id) = (n.user_id, n.id)
        WHERE ug.grantee_user_id = $1::bigint
      )`
    : `candidates AS MATERIALIZED (
        SELECT n.id, n.title, n.category, n.version, n.updated_at, s.heading, s.excerpt, s.ordinal,
          lower(n.title) AS norm_title, lower(s.heading) AS norm_heading, lower(s.excerpt) AS norm_excerpt,
          false AS confidential
        FROM public.assistant_knowledge_notes n
        JOIN public.assistant_knowledge_sections s ON (s.user_id, s.note_id) = (n.user_id, n.id)
        WHERE n.user_id = $1::bigint
      )`;

  const rawHits: AigcKnowledgeRawHit[] = [];
  const usedSectionKeys = new Set<string>();

  // 轨道 A：加载显式挂载笔记的核心章节
  if (pinnedIds.length > 0) {
    const pinnedRows = await rows(
      db,
      `WITH ${candidatesSql},
       ranked AS (
         SELECT c.*,
           row_number() OVER (PARTITION BY c.id ORDER BY c.ordinal ASC) AS rn
         FROM candidates c
         WHERE c.id = ANY($2::uuid[])
       )
       SELECT id, title, category, heading, excerpt, ordinal, confidential
       FROM ranked
       WHERE rn <= 2
       ORDER BY confidential ASC, id, ordinal ASC
       LIMIT 16`,
      actor.id,
      pinnedIds,
    );
    for (const r of pinnedRows) {
      const key = `${String(r.id)}:${Number(r.ordinal)}`;
      if (usedSectionKeys.has(key)) continue;
      usedSectionKeys.add(key);
      rawHits.push({
        noteId: String(r.id),
        title: String(r.title),
        category: String(r.category || "业务与规范"),
        heading: String(r.heading || ""),
        excerpt: String(r.excerpt || ""),
        pinned: true,
        confidential: r.confidential === true,
      });
    }
  }

  // 轨道 B：按关键词 + 领域推荐分类加权智能召回
  if (terms.length > 0) {
    const autoRows = await rows(
      db,
      `WITH terms AS (
         SELECT word, least(length(word), 4) AS weight FROM unnest($2::text[]) word
       ), ${candidatesSql},
       scored AS (
         SELECT c.*,
           (rank.raw_score * CASE WHEN c.category = ANY($3::text[]) THEN 1.45 ELSE 1.0 END) AS final_score,
           row_number() OVER (PARTITION BY c.id ORDER BY rank.raw_score DESC, c.ordinal ASC) AS sec_no
         FROM candidates c
         CROSS JOIN LATERAL (
           SELECT coalesce(sum(weight * (
             CASE WHEN position(word in c.norm_title) > 0 THEN 5 ELSE 0 END +
             CASE WHEN position(word in c.norm_heading) > 0 THEN 4 ELSE 0 END +
             CASE WHEN position(word in c.norm_excerpt) > 0 THEN 2 ELSE 0 END
           )), 0) AS raw_score
           FROM terms
         ) rank
         WHERE rank.raw_score > 0
       )
       SELECT id, title, category, heading, excerpt, ordinal, confidential
       FROM scored
       WHERE sec_no = 1
       ORDER BY final_score DESC, updated_at DESC, id
       LIMIT $4::int`,
      actor.id,
      terms,
      recommendedCategories,
      limit,
    );
    for (const r of autoRows) {
      const key = `${String(r.id)}:${Number(r.ordinal)}`;
      if (usedSectionKeys.has(key)) continue;
      usedSectionKeys.add(key);
      rawHits.push({
        noteId: String(r.id),
        title: String(r.title),
        category: String(r.category || "业务与规范"),
        heading: String(r.heading || ""),
        excerpt: String(r.excerpt || ""),
        pinned: false,
        confidential: r.confidential === true,
      });
    }
  }

  return buildAigcKnowledgePromptBlock(rawHits, options.maxChars ?? 6500);
}

/** 剥离可能包裹 JSON 的 Markdown 代码块并安全解析。 */
export function parseLooseJsonObject(content: string): Record<string, unknown> {
  const cleaned = content
    .trim()
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("模型未返回合法的 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

/**
 * 统一通过个人订阅主通道执行 AIGC 知识库增强推理（严禁自动回退至 AiHubMix）。
 */
export async function callAigcKnowledgeLlm(
  actor: Actor,
  options: {
    systemPrompt: string;
    userContent: string;
    jsonMode?: boolean;
    complexityText?: string;
    timeoutMs?: number;
  },
): Promise<{ content: string; modelUsed: string }> {
  if (!canUsePersonalAssistant(actor)) {
    fail("FORBIDDEN", "当前账号没有工作台对话与知识库调用权限", 403);
  }
  const { tier } = assessChatTaskComplexity({
    text: options.complexityText ?? options.userContent.slice(0, 1200),
    historyCount: 0,
    hasAttachments: false,
  });
  const messages = [
    { role: "system", content: options.systemPrompt },
    { role: "user", content: options.userContent },
  ];
  const reply = await trySubscription(
    "aigc_commerce_script",
    {
      messages,
      ...(options.jsonMode ? { response_format: { type: "json_object" } } : {}),
    },
    undefined,
    options.timeoutMs ?? 85_000,
    { tier },
  );
  if (!reply) {
    fail(
      "AI_NOT_READY",
      "个人订阅主通道当前离线（未自动切换至 AiHubMix），请打开小序桌面端登录 Codex / Antigravity 账号后重试",
      503,
    );
  }
  const content = String(reply.choices?.[0]?.message?.content || "").trim();
  if (!content) {
    fail("AI_RESPONSE_INVALID", "模型返回内容为空，请稍后重试", 502);
  }
  return { content, modelUsed: reply.model || "个人订阅主通道" };
}

/** 处理 `/api/v1/aigc/knowledge/options` 与 `/api/v1/aigc/digital-human/knowledge-assist`。 */
export async function handleAigcKnowledgeRoutes(
  actor: Actor,
  suffix: string,
  req: Request,
  res: Response,
  readJson: () => Promise<unknown>,
): Promise<boolean> {
  if (suffix === "/knowledge/options" && req.method === "GET") {
    const rawDomain = String(req.query.domain || "talk_video");
    const domain: AigcKnowledgeDomain = (
      aigcKnowledgeDomains as readonly string[]
    ).includes(rawDomain)
      ? (rawDomain as AigcKnowledgeDomain)
      : "talk_video";
    const q = String(req.query.q || "").trim().slice(0, 80);
    res.json(await listAigcKnowledgeOptions(actor, domain, q));
    return true;
  }

  if (suffix === "/digital-human/knowledge-assist" && req.method === "POST") {
    const input = parse(digitalHumanKnowledgeAssistSchema, await readJson());
    const kbQuery = [
      input.avatarName || "",
      input.prompt,
      input.existingScript ? input.existingScript.slice(0, 300) : "",
    ]
      .filter(Boolean)
      .join(" ");
    const kb = await resolveAigcKnowledgeContext(actor, {
      domain: "digital_human",
      query: kbQuery,
      enabled: input.knowledgeEnabled,
      pinnedNoteIds: input.knowledgeNoteIds,
      limit: 5,
    });

    if (input.mode === "script") {
      const limitChars = Math.min(1500, Math.max(40, input.maxChars ?? 500));
      const systemPrompt = [
        "你是资深服装与品牌数字人口播文案编剧。",
        `请直接输出一段可直接交给数字人 TTS 朗读的中文口播稿（严格控制在 ${limitChars} 字以内）。`,
        "写作要求：",
        "1. 像真人主播自然聊天，前 3 秒有吸引力的开场钩子，去 AI 味、少套话，句子短促有呼吸感；",
        "2. 禁止输出 Markdown 标题、加粗星号、序号列表、括号动作说明或解释前言，只输出纯口播台词正文；",
        "3. 严禁虚构未经知识库或用户提供的具体价格、面料含量、折扣或极限词；",
        kb.promptBlock ? `\n${kb.promptBlock}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const userContent = [
        input.avatarName ? `数字人形象：${input.avatarName}` : "",
        input.style ? `期望语气风格：${input.style}` : "",
        input.existingScript?.trim()
          ? `当前已有口播文案（请结合指令润色或重构）：\n${input.existingScript.trim()}`
          : "",
        `创作指令：${input.prompt}`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const llm = await callAigcKnowledgeLlm(actor, {
        systemPrompt,
        userContent,
        complexityText: input.prompt,
      });
      const text = llm.content
        .replace(/[#*`]+/g, "")
        .replace(/^\s*(?:口播稿|文案|台词)[:：]\s*/i, "")
        .trim()
        .slice(0, limitChars);

      res.json({
        text,
        modelUsed: llm.modelUsed,
        knowledgeHits: kb.hits,
        confidentialHitCount: kb.confidentialHitCount,
      });
      return true;
    }

    // mode === "qa_reply"：实时互动数字人知识库问答回复
    const systemPrompt = [
      `你是${input.avatarName ? `「${input.avatarName}」` : "品牌官方"}实时互动数字人主播。`,
      "请结合知识库内容专业、亲切地回答观众提问，输出适合直接 TTS 语音播报的纯口语中文回复：",
      "1. 回复严格控制在 260 字以内，先给核心答案再补一个贴心建议；",
      "2. 禁止使用 Markdown 符号、列表编号、网址或括号注释；",
      "3. 知识库未提及的价格、库存或参数须坦诚告知“这边暂时没有具体数据，建议点击详情或联系客服核实”，严禁编造；",
      kb.promptBlock ? `\n${kb.promptBlock}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const historyText = (input.history || [])
      .slice(-6)
      .map((m) => `${m.role === "user" ? "观众" : "主播"}：${m.content}`)
      .join("\n");
    const userContent = historyText
      ? `最近对话：\n${historyText}\n\n观众最新提问：${input.prompt}`
      : `观众提问：${input.prompt}`;

    const llm = await callAigcKnowledgeLlm(actor, {
      systemPrompt,
      userContent,
      complexityText: input.prompt,
      timeoutMs: 45_000,
    });
    const reply = llm.content
      .replace(/[#*`]+/g, "")
      .replace(/^\s*(?:回答|回复|主播)[:：]\s*/i, "")
      .trim()
      .slice(0, 260);

    res.json({
      reply,
      modelUsed: llm.modelUsed,
      knowledgeHits: kb.hits,
      confidentialHitCount: kb.confidentialHitCount,
    });
    return true;
  }

  return false;
}
