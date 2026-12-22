import { resolveFeatureModel, type AgentInternalModel } from "../workspace/agent-models.js";
import {
  extractJsonObject,
  extractMessageText,
  isCompleteFinishReason,
  isRefusalFinishReason,
  isTruncatedFinishReason,
} from "../../ai-chat-response.js";
import { checkFeatureChatReady, executeChatWithQuotaFallback, hasAnyReadyChatChannel, matchesRoutedModel } from "../../ai-quota-router.js";
import { parseJsonContent } from "../../ai-quota-cooldown.js";
import { subscriptionOnline } from "../../subscription-inference.js";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db, rows, type Row, type Tx } from "../../../../../packages/database/src/index.js";
import { selectionScope } from "../../../../../packages/database/src/selection-scope.js";
import { selectionFieldSchema, type SelectionField } from "../../../../../packages/contracts/src/selection-layout.js";
import { splitChoiceValues } from "../../../../../packages/contracts/src/selection-field-validation.js";
import { SELECTION_AI_TITLE_MAX_BATCH_SIZE, selectionTitleAIApplySchema, selectionTitleAIGenerateSchema, selectionTitleAIModeSchema, selectionTitleAIStrictnessSchema, selectionTitleTargetEligible, selectionTitleWordingIssue, type SelectionTitleAIPreview, type SelectionTitleAIStatus, type SelectionTitleAIRow, type SelectionTitleAISkippedRow, type SelectionTitleAIStrictness } from "../../../../../packages/contracts/src/selection-title-ai.js";
import { command, fail, parse, requirePermission, type Context } from "../../core.js";
import { encryptionReady } from "../analytics/secrets.js";
import * as protection from "./protection.js";
import { persist } from "./service.js";
import { isArchive } from "./archive.js";
import { titleImageData } from "./title-ai-images.js";
import { isLowQualityTemplateTitle, padFlexibleLongTitle, productTitleSystemPrompt, titleFieldLimitIssue, titleKind, titleLimit, titleValueAdvisories, titleValueIssue } from "./title-ai-validation.js";
import { inferTitleName, normalizeTitleName, replaceTitleName, titleNameIssue, titleStartsWithName } from "../../../../../packages/contracts/src/selection-title-names.js";
import { readTitleNames, titleNameConflict, titleNameOwner, titleSeries } from "./title-ai-names.js";

const scopeKey = () => selectionScope.getStore() || "default";
const blank = (value: unknown) => !String(value ?? "").trim();
const cell = (row: Row, key: string) => key.startsWith("custom:") ? row.extraFields?.[key] : row[key];
/** 个人订阅主通道单次最多携带 3 张图片，按每 3 款拆分视觉子批确保 100% 逐款看图且零串款。 */
const SUBSCRIPTION_VISION_SUBBATCH_SIZE = 3;
const SUBSCRIPTION_VISION_CONCURRENCY = 2;
const CATEGORY_MATCH_TERMS = [
  "羽绒服", "羊毛衫", "羊绒衫", "连衣裙", "半身裙", "半截裙", "休闲裤", "阔腿裤", "皮草", "皮衣",
  "外套", "大衣", "马甲", "马夹", "衬衫", "上衣", "背心", "开衫", "卫衣", "毛衣", "T恤", "裙", "裤",
] as const;
const activeByCaller = new Map<string, number>();
let activeRequests = 0;
export async function titleAIStatus(c: Context): Promise<SelectionTitleAIStatus> {
  requirePermission(c.actor, "selection.manage");
  const status = await checkFeatureChatReady("product_titles");
  return status.ready ? { ready: true, message: "AI 商品标题已就绪" } : { ready: false, message: status.message };
}
type SignedRow = { id: string; expectedUpdatedAt: string; keys: string[]; fingerprint: string; visual: boolean; poeticName?: string };
const planSchema = z.object({ actor: z.string(), scope: z.string(), mode: selectionTitleAIModeSchema.optional(), strictness: selectionTitleAIStrictnessSchema.optional(), expires: z.number(), nonce: z.string().uuid(), policy: z.string(), rows: z.array(z.object({ id: z.string(), expectedUpdatedAt: z.string(), keys: z.array(z.string()).max(2), fingerprint: z.string(), visual: z.boolean(), poeticName: z.string().max(4).optional() }).strict()).max(SELECTION_AI_TITLE_MAX_BATCH_SIZE) }).strict();
type Plan = z.infer<typeof planSchema>;
function signingKey() {
  if (!encryptionReady()) fail("AI_NOT_READY", "AI 凭据加密尚未配置，请联系管理员", 503);
  return Buffer.from(process.env.COMPASS_MAIL_KEY!, "hex");
}
export function signTitlePlan(plan: Plan) {
  const encoded = Buffer.from(JSON.stringify(plan)).toString("base64url");
  return encoded + "." + createHmac("sha256", signingKey()).update("selection-title-v1:" + encoded).digest("base64url");
}
export function readTitlePlan(token: string, c: Context): Plan {
  const pieces = token.split(".");
  if (pieces.length !== 2 || !/^[A-Za-z0-9_-]+$/u.test(pieces[0]) || !/^[A-Za-z0-9_-]{43}$/u.test(pieces[1])) fail("AI_PLAN_INVALID", "标题预览无效，请重新生成", 400);
  const expected = createHmac("sha256", signingKey()).update("selection-title-v1:" + pieces[0]).digest();
  const supplied = Buffer.from(pieces[1], "base64url");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) fail("AI_PLAN_INVALID", "标题预览无效，请重新生成", 400);
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(pieces[0], "base64url").toString("utf8")); } catch { fail("AI_PLAN_INVALID", "标题预览无效，请重新生成", 400); }
  const result = planSchema.safeParse(parsed);
  if (!result.success || result.data.actor !== c.actor.id || result.data.scope !== scopeKey()) fail("AI_PLAN_INVALID", "标题预览不属于当前用户或表格，请重新生成", 403);
  if (result.data.expires <= Date.now() || result.data.expires > Date.now() + 31 * 60_000) fail("AI_PLAN_EXPIRED", "标题预览已过期，请重新生成", 409);
  return result.data;
}
const policyFingerprint = (p: protection.Policy, c: Context) => protection.digest([p.settings, p.revision, p.fieldRevision, c.actor.id, c.actor.permissions, c.actor.roleCodes]);
function fieldDefinitions(registry: Row[]) {
  return registry.flatMap(row => { const parsed = selectionFieldSchema.safeParse(row.definition); return parsed.success ? [parsed.data] : []; });
}
function targetDefinitions(fields: SelectionField[], keys: string[], policy: protection.Policy, c: Context) {
  return keys.map(key => {
    const field = fields.find(field => field.key === key);
    if (!field || field.deleted || (field.type || field.fallbackType || "text") !== "text" || !titleKind(field) || !protection.fieldVisible(policy, c.actor, key))
      fail("AI_TITLE_FIELD", "请选择可编辑的长标题或短标题文本字段", 403);
    if (fields.filter(other => !other.deleted && other.label === field.label && protection.fieldVisible(policy, c.actor, other.key)).length !== 1)
      fail("AI_TITLE_FIELD", "存在同名标题字段，请先在字段管理中明确字段名称", 400);
    return field;
  });
}
const descriptorLabels = /^(?:三级类目|三级分类|品类|商品类目|成分|材质|季节|适用季节|适穿季节|风格|款式|款式风格|领型|袖型|袖长|图案|工艺|面料|主面料|配料|设计元素|产品卖点|商品卖点|功能|标准颜色|长标题|短标题)$/u;
function sourceFacts(projected: Row, fields: SelectionField[]) {
  const material = String(projected.material || ""), details: Record<string, string> = {};
  if (material) details.成分 = material;
  for (const field of fields) {
    if (field.deleted || !["text", "tags", "single", "multiple"].includes(field.type || field.fallbackType || "text") ||
      !descriptorLabels.test(field.label) || projected.cellAccess?.[field.key] === "deny") continue;
    const raw = cell(projected, field.key); if (blank(raw)) continue;
    const value = (field.type === "single" || field.type === "multiple") ? splitChoiceValues(field, raw).join("、") : String(raw);
    if (value.length <= 2000) details[field.label] = value;
  }
  const composition = [material, ...Object.entries(details).filter(([label]) => /面料|配料|成分|材质/u.test(label)).map(([label, value]) => label + "：" + value)].filter(Boolean).join("\n");
  const descriptive = Object.entries(details).filter(([label]) => !/^(长标题|短标题|标准颜色)$/u.test(label));
  return { material: composition, details, facts: descriptive.map(([label, value]) => label + "：" + value).join("\n") };
}
type Snapshot = { policy: protection.Policy; fields: SelectionField[]; targets: SelectionField[]; raw: Row[]; projected: Row[]; digest: string };
async function snapshot(c: Context, rowIds: string[], targetKeys: string[], tx?: Tx, lock = false): Promise<Snapshot> {
  const read = async (connection: Tx) => {
    const policy = lock ? await protection.writeLocks(connection, c) : await protection.policy(connection);
    const fields = fieldDefinitions(await rows(connection, "SELECT definition FROM public.selection_field_registry WHERE workspace_key=$1 ORDER BY field_key", scopeKey()));
    const targets = targetDefinitions(fields, targetKeys, policy, c);
    const raw = await rows(connection, "SELECT * FROM style_selections WHERE id=ANY($1::bigint[]) ORDER BY id" + (lock ? " FOR UPDATE" : ""), rowIds);
    if (raw.length !== rowIds.length) fail("AI_SOURCE_CHANGED", "选中记录不存在或已删除，请刷新后重试", 409);
    const projected = raw.map(row => protection.project(policy, c.actor, row));
    const categoryKey = "custom:product:categoryId";
    const categoryIds = [...new Set(projected.map(row => cell(row, categoryKey)).filter(value => /^[1-9]\d{0,18}$/u.test(String(value || ""))))];
    if (categoryIds.length) {
      const categories = new Map((await rows(connection, "SELECT id,name FROM public.categories WHERE id=ANY($1::bigint[])", categoryIds)).map(row => [String(row.id), row.name]));
      for (const row of projected) if (!blank(cell(row, categoryKey))) row.extraFields = { ...row.extraFields, [categoryKey]: categories.get(String(cell(row, categoryKey))) || "" };
    }
    return { policy, fields, targets, raw, projected, digest: policyFingerprint(policy, c) };
  };
  return tx ? read(tx) : db.$transaction(read, { isolationLevel: "RepeatableRead" });
}
const sourceFingerprint = (row: Row, fields: SelectionField[]) => protection.digest([String(row.updatedAt), sourceFacts(row, fields), row.images || [], titleSeries(row, fields)]);
const candidateIdentity = z.object({ id: z.string() });
const candidateSchema = candidateIdentity.extend({
  titles: z.array(z.object({ key: z.string(), value: z.string().trim().min(1).max(2000) }).strict()).max(2),
  poeticName: z.string().trim().max(4).optional(), nameAlternatives: z.array(z.string().trim().max(4)).max(4).optional(),
  evidence: z.array(z.string().max(300)).max(6), warnings: z.array(z.string().max(300)).max(6),
}).strict();
const candidateBatchSchema = z.object({ rows: z.array(z.unknown()) }).strict();
export function parseTitleAIResponse(content: unknown, expected: { id: string; keys: string[] }[]) {
  const envelope = candidateBatchSchema.safeParse(content);
  if (!envelope.success) fail("AI_RESPONSE_INVALID", "AI 返回的标题批次格式无效，未采用此批结果", 502);
  const matching = new Map<string, unknown[]>(expected.map(({ id }) => [id, []]));
  for (const raw of envelope.data.rows) {
    const identity = candidateIdentity.safeParse(raw);
    if (identity.success) matching.get(identity.data.id)?.push(raw);
  }
  const candidates: z.infer<typeof candidateSchema>[] = [], skippedRows: SelectionTitleAISkippedRow[] = [];
  for (const { id, keys } of expected) {
    const rows = matching.get(id)!;
    if (rows.length !== 1) {
      skippedRows.push({ id, reason: rows.length ? "AI 重复返回了本款候选" : "AI 未返回本款候选" });
      continue;
    }
    const parsed = candidateSchema.safeParse(rows[0]);
    if (!parsed.success) {
      skippedRows.push({ id, reason: "AI 返回的标题候选格式不完整" });
      continue;
    }
    const row = parsed.data;
    if (!row.titles.length) {
      skippedRows.push({ id: row.id, reason: row.warnings.map(warning => warning.trim()).find(Boolean) || "AI 未返回可用标题" });
      continue;
    }
    if (row.titles.length !== keys.length || new Set(row.titles.map(title => title.key)).size !== row.titles.length ||
      row.titles.some(title => !keys.includes(title.key))) {
      skippedRows.push({ id: row.id, reason: "AI 返回的标题字段缺失、重复或超出本次范围" });
      continue;
    }
    candidates.push(row);
  }
  return { candidates, skippedRows };
}
function extractTitleBatchPayload(text: string): { rows: unknown[] } | null {
  const parsed = extractJsonObject(text) ?? parseJsonContent(text);
  if (!parsed) return null;
  if (Array.isArray(parsed)) {
    return { rows: parsed };
  }
  if (typeof parsed === "object") {
    const obj = parsed as Row;
    if (Array.isArray(obj.rows)) {
      return { rows: obj.rows };
    }
    for (const key of ["items", "results", "candidates", "data"] as const) {
      const candidate = obj[key];
      if (
        Array.isArray(candidate) &&
        candidate.length > 0 &&
        candidate[0] &&
        typeof candidate[0] === "object" &&
        !Array.isArray(candidate[0]) &&
        "id" in (candidate[0] as Row)
      ) {
        return { rows: candidate };
      }
    }
  }
  return null;
}

async function callTitleModel(selected: AgentInternalModel, products: Row[], examples: Row[], preferences: unknown, namingContext: unknown, strictness: SelectionTitleAIStrictness, signal?: AbortSignal) {
  const content: Row[] = [{ type: "text", text: JSON.stringify({ strictness, products: products.map(({ pictures: _pictures, ...product }) => product), styleExamples: examples, preferences, namingContext }) }];
  let imageOrder = 0;
  for (const product of products) for (const [index, image] of product.pictures.entries()) {
    content.push(
      {
        type: "text",
        text: `第 ${++imageOrder} 张附带图片对应商品 ID ${product.id}（款号 ${product.xutiStyleNo}，本款第 ${index + 1} 张图）：请严格按此图真实可见的领口（区分无领/圆领/小V领/立领/翻领/连帽）、门襟（区分按扣/单排扣/双排扣/盘扣/拉链/套头）与表面工艺（绗缝/暗花/提花/刺绣/滚边/毛领等）描述，严禁与其他款混看或臆造图中不存在的结构。`,
      },
      { type: "image_url", image_url: { url: image, detail: "low" } },
    );
  }
  const needsVision = products.some(product => Array.isArray(product.pictures) && product.pictures.length > 0);
  const routed = await executeChatWithQuotaFallback({
    feature: "product_titles",
    preferredModel: selected,
    needsVision,
    needsStructured: true,
    preferCostEffective: true,
    reasoningEffort: "low",
    maxTokens: Math.min(6400, Math.max(2400, products.length * 420)),
    timeoutMs: 85000,
    totalBudgetMs: 180000,
    maxAttempts: 4,
    tier: "standard",
    parallel: true,
    allowExplicitAiHubMix: Boolean(selected.explicitManualSelection),
    signal,
    messages: [{ role: "system", content: productTitleSystemPrompt }, { role: "user", content }],
    responseFormat: { type: "json_schema", json_schema: { name: "selection_product_titles", strict: true, schema: {
      type: "object", additionalProperties: false, required: ["rows"], properties: { rows: { type: "array", items: {
        type: "object", additionalProperties: false, required: ["id", "titles", "poeticName", "nameAlternatives", "evidence", "warnings"], properties: {
          poeticName: { type: "string" }, nameAlternatives: { type: "array", items: { type: "string" } },
          id: { type: "string" }, titles: { type: "array", items: { type: "object", additionalProperties: false, required: ["key", "value"], properties: { key: { type: "string" }, value: { type: "string" } } } },
          evidence: { type: "array", items: { type: "string" } }, warnings: { type: "array", items: { type: "string" } },
        },
      } } },
    } } },
    validateResponse: (payload, candidate) => {
      const choice = payload.choices?.[0];
      const text = extractMessageText(choice?.message);
      if (
        !matchesRoutedModel(candidate, payload.model) ||
        text === null ||
        choice?.message?.refusal ||
        isRefusalFinishReason(choice?.finish_reason)
      ) {
        return false;
      }
      const batch = extractTitleBatchPayload(text);
      if (!batch) return false;
      return isCompleteFinishReason(choice?.finish_reason, Boolean(text.trim())) ||
        (isTruncatedFinishReason(choice?.finish_reason) && batch.rows.length > 0);
    },
  });
  const choice = routed.payload.choices?.[0];
  const msgText = extractMessageText(choice?.message);
  const parsed = msgText !== null ? extractTitleBatchPayload(msgText) : null;
  if (
    !matchesRoutedModel(routed.candidate, routed.payload.model) ||
    msgText === null ||
    !parsed ||
    choice?.message?.refusal ||
    isRefusalFinishReason(choice?.finish_reason) ||
    (!isCompleteFinishReason(choice?.finish_reason, Boolean(msgText.trim())) &&
      !(isTruncatedFinishReason(choice?.finish_reason) && parsed.rows.length > 0))
  )
    fail("AI_RESPONSE_INVALID", "AI 标题结果未完整返回，请稍后重试", 502);
  return { data: parsed, modelId: routed.candidate.modelId, switchedFrom: routed.switchedFrom };
}

export async function generateTitles(c: Context, input: unknown, signal?: AbortSignal): Promise<SelectionTitleAIPreview> {
  requirePermission(c.actor, "selection.manage");
  if (signal?.aborted) fail("REQUEST_ABORTED", "请求已取消", 499);
  const body = parse(selectionTitleAIGenerateSchema, input), caller = `${c.actor.id}:${scopeKey()}`;
  const strictness: SelectionTitleAIStrictness = body.strictness || "strict";
  const flexible = strictness === "flexible";
  const callerCount = activeByCaller.get(caller) ?? 0;
  if (callerCount >= 3 || activeRequests >= 6) fail("AI_BUSY", "AI 标题正在并发生成，请稍后重试", 429);
  // Reserve before the first await; allow up to 3 parallel batches per user and 6 globally.
  activeByCaller.set(caller, callerCount + 1); activeRequests++;
  try {
    const selected = await resolveFeatureModel("product_titles");
    if (!selected.explicitManualSelection && !(await hasAnyReadyChatChannel()))
      fail(
        "AI_NOT_READY",
        "个人订阅主通道当前离线（未自动切换至 AiHubMix），请打开小序桌面端登录 Codex / Antigravity 账号，或由超级管理员在「AI 模型管理」手动指定模型",
        503,
      );
    const initial = await snapshot(c, body.rowIds, body.targetKeys), products: Row[] = [], signedRows: SignedRow[] = [], skippedRows: SelectionTitleAISkippedRow[] = [];
    for (const row of initial.projected) {
      const id = String(row.id), raw = initial.raw.find(value => String(value.id) === id)!;
      if (blank(row.xutiStyleNo)) { skippedRows.push({ id, reason: "缺少可查看的款号" }); continue; }
      const targets = initial.targets.filter(field => selectionTitleTargetEligible(body.mode, titleKind(field)!, cell(row, field.key)) && protection.access(initial.policy, c.actor, raw, field.key) === "edit");
      if (!targets.length) { skippedRows.push({ id, reason: "没有符合本次处理方式的可编辑标题" }); continue; }
      for (const field of targets) {
        const issue = titleFieldLimitIssue(field, body.mode, strictness);
        if (issue) fail("AI_TITLE_LIMIT", `字段「${field.label}」：${issue}`, 400);
      }
      const source = sourceFacts(row, initial.fields), pictures: string[] = [];
      products.push({ id: String(row.id), xutiStyleNo: String(row.xutiStyleNo || ""), mode: body.mode, facts: source.details, pictures,
        targets: targets.map(field => ({ key: field.key, label: field.label, kind: titleKind(field), currentValue: String(cell(row, field.key) ?? ""), ...titleLimit(field, body.mode, strictness) })),
        inputWarnings: [],
      });
      signedRows.push({ id: String(row.id), expectedUpdatedAt: String(row.updatedAt), keys: targets.map(field => field.key), fingerprint: sourceFingerprint(row, initial.fields), visual: false });
    }
    // 个人订阅主通道在线时每款抓 1 张清晰主图（随后按每 3 款拆视觉子批并行调用）；
    // 云端多模态通道维持每款最多尝试 6 个链接、取最多 2 张图。
    const usesSubscriptionVisionSplit =
      !selected.explicitManualSelection &&
      (await subscriptionOnline().catch(() => false));
    const maxPicturesPerProduct = usesSubscriptionVisionSplit ? 1 : 2;
    const maxUrlAttempts = usesSubscriptionVisionSplit ? 3 : 6;
    const imageDeadline = Date.now() + Math.min(25_000, 8_000 + products.length * 800);
    let imageCursor = 0;
    // Batch-local only: no authorized pixels or stale permissions are cached
    // across requests. Repeated photo URLs need only one download/resize.
    const imageReads = new Map<string, Promise<string | null>>();
    const pictureData = (url: string) => {
      let pending = imageReads.get(url);
      if (!pending) {
        pending = titleImageData(c, url, { maxDimension: 768, quality: 78, timeoutMs: 6000 }).catch(() => null);
        imageReads.set(url, pending);
      }
      return pending;
    };
    const readPictures = async () => {
      while (imageCursor < products.length && !signal?.aborted) {
        const product = products[imageCursor++], row = initial.projected.find(row => String(row.id) === product.id)!;
        const urls = [...new Set<string>((Array.isArray(row.images) ? row.images : []).map((image: Row) => String(image.url || "")).filter(Boolean))];
        for (const url of urls.slice(0, maxUrlAttempts)) {
          if (signal?.aborted || Date.now() >= imageDeadline || product.pictures.length >= maxPicturesPerProduct) break;
          const data = await pictureData(url); if (data) product.pictures.push(data);
        }
        product.inputWarnings = product.pictures.length ? [] : [urls.length
          ? "商品已有图片，但本次未能读取；仅依据可查看的文字资料生成，请检查图片链接或稍后重试"
          : "没有可读取的商品图片，仅依据可查看的文字资料生成"];
        signedRows.find(value => value.id === product.id)!.visual = !!product.pictures.length;
      }
    };
    const batchCategoryTerms = new Set<string>();
    for (const product of products) {
      const details = (product.facts || {}) as Record<string, string>;
      for (const [label, value] of Object.entries(details)) {
        if (!/^(?:三级类目|三级分类|品类|商品类目)$/u.test(label) || !value) continue;
        for (const term of CATEGORY_MATCH_TERMS) {
          if (value.includes(term)) {
            batchCategoryTerms.add(term);
            if (term === "马夹") batchCategoryTerms.add("马甲");
            if (term === "马甲") batchCategoryTerms.add("马夹");
            if (term === "半截裙") batchCategoryTerms.add("半身裙");
          }
        }
      }
    }
    const readExamples = async (): Promise<Row[]> => {
      if (!products.length) return [];
      return db.$transaction(async tx => {
        const currentPolicy = await protection.policy(tx);
        if (policyFingerprint(currentPolicy, c) !== initial.digest) fail("AI_SOURCE_CHANGED", "生成前字段或权限已变化，请刷新后重新生成", 409);
        const sample = await rows(tx, "SELECT * FROM style_selections WHERE id<>ALL($1::bigint[]) ORDER BY updated_at DESC,id DESC LIMIT 300", body.rowIds);
        const longPool: { value: string; matched: boolean; order: number; suffix: string }[] = [];
        const shortPool: { value: string; matched: boolean; order: number; suffix: string }[] = [];
        const seenValues = new Set<string>();
        let order = 0;
        for (const raw of sample) {
          const row = protection.project(currentPolicy, c.actor, raw);
          for (const field of initial.fields) {
            const kind = titleKind(field);
            if (!kind || field.deleted || row.cellAccess?.[field.key] === "deny" || blank(cell(row, field.key))) continue;
            const value = String(cell(row, field.key)).trim().slice(0, 80);
            if (seenValues.has(value)) continue;
            // 仅接纳符合序缇规范且不含空洞套话模板的高质量历史标题，防止范例池自我污染
            if (selectionTitleWordingIssue(value) || isLowQualityTemplateTitle(value, kind)) continue;
            if (kind === "long") {
              const charLen = Array.from(value).length;
              if (charLen < 26 || !/^【[^【】]+】[^【】]+$/u.test(value)) continue;
            } else if (/[【】]/u.test(value)) {
              continue;
            }
            seenValues.add(value);
            const matched = batchCategoryTerms.size > 0 && [...batchCategoryTerms].some(term => value.includes(term));
            const suffix = kind === "long" ? Array.from(value).slice(-8).join("") : "";
            const entry = { value, matched, order: order++, suffix };
            if (kind === "long") longPool.push(entry);
            else shortPool.push(entry);
          }
        }
        const pickTop = (pool: { value: string; matched: boolean; order: number; suffix: string }[], kind: "long" | "short", limit: number): Row[] => {
          const sorted = [...pool].sort((a, b) => Number(b.matched) - Number(a.matched) || a.order - b.order);
          const picked: Row[] = [];
          const usedSuffixes = new Set<string>();
          for (const item of sorted) {
            if (kind === "long" && item.suffix && usedSuffixes.has(item.suffix)) continue;
            if (item.suffix) usedSuffixes.add(item.suffix);
            picked.push({ kind, value: item.value });
            if (picked.length >= limit) break;
          }
          return picked;
        };
        return [...pickTop(longPool, "long", 3), ...pickTop(shortPool, "short", 3)];
      }, { isolationLevel: "RepeatableRead" });
    };
    // Permission-projected examples and authorized image loading are independent.
    // Await both and retain the existing latest-source check before any paid call.
    const pictureWorkers = Math.min(6, Math.max(1, products.length));
    const prepared = await Promise.allSettled([readExamples(), Promise.all(Array.from({ length: pictureWorkers }, () => readPictures())),
      db.$transaction(tx => readTitleNames(tx, c, initial.fields, initial.policy, body.pendingNames), { isolationLevel: "RepeatableRead" })]);
    for (const outcome of prepared) if (outcome.status === "rejected") throw outcome.reason;
    const examples = (prepared[0] as PromiseFulfilledResult<Row[]>).value;
    const naming = (prepared[2] as PromiseFulfilledResult<Awaited<ReturnType<typeof readTitleNames>>>).value;
    for (const product of products) {
      const source = initial.projected.find(row => String(row.id) === product.id)!;
      const owner = titleNameOwner(source, initial.fields);
      product.naming = { series: owner.series, existingNames: owner.names,
        sameSeriesNames: owner.series ? [...new Set(naming.visible.filter(row => row.series === owner.series).flatMap(row => row.names))] : [] };
    }
    for (let index = products.length - 1; index >= 0; index--) {
      const product = products[index], source = initial.projected.find(row => String(row.id) === product.id)!;
      if (!sourceFacts(source, initial.fields).facts && !product.pictures.length && !(body.mode !== "blank" && product.targets.some((target: Row) => !blank(target.currentValue)))) {
        if (!flexible) {
          skippedRows.push({ id: product.id, reason: "缺少可用于生成的商品资料或图片" });
          products.splice(index, 1); signedRows.splice(index, 1);
        }
      }
    }
    const warnings = ["候选标题和款名需人工核对；系统未执行实时趋势、商标或侵权检索。"];
    const result: SelectionTitleAIRow[] = [];
    let activeModelId = selected.actual;
    if (products.length) {
      if (signal?.aborted) fail("REQUEST_ABORTED", "请求已取消", 499);
      const beforeProvider = await snapshot(c, body.rowIds, body.targetKeys);
      if (beforeProvider.digest !== initial.digest || signedRows.some(row => sourceFingerprint(beforeProvider.projected.find(value => String(value.id) === row.id)!, beforeProvider.fields) !== row.fingerprint))
        fail("AI_SOURCE_CHANGED", "生成前产品资料或权限已变化，请刷新后重新生成", 409);
      const subBatches: Row[][] = [];
      if (usesSubscriptionVisionSplit && products.length > SUBSCRIPTION_VISION_SUBBATCH_SIZE) {
        for (let offset = 0; offset < products.length; offset += SUBSCRIPTION_VISION_SUBBATCH_SIZE) {
          subBatches.push(products.slice(offset, offset + SUBSCRIPTION_VISION_SUBBATCH_SIZE));
        }
      } else {
        subBatches.push(products);
      }
      const generatedCandidates: z.infer<typeof candidateSchema>[] = [];
      if (subBatches.length === 1) {
        let response: unknown;
        try {
          const called = await callTitleModel(
            selected,
            subBatches[0],
            examples,
            body.preferences || { usePoeticName: true, instruction: "" },
            naming.context,
            strictness,
            signal,
          );
          response = called.data;
          activeModelId = called.modelId;
          if (called.switchedFrom) {
            warnings.push(`${called.switchedFrom.reason}，已自动切换到 ${called.modelId} 生成。`);
          }
        }
        catch (error) {
          if (signal?.aborted) fail("REQUEST_ABORTED", "请求已取消", 499);
          if ((error as { getStatus?: unknown }).getStatus) throw error;
          fail("AI_PROVIDER_ERROR", "AI 请求未完成，请检查网络或稍后重试；本次没有填入标题", 502);
        }
        const generated = parseTitleAIResponse(response, signedRows.map(row => ({ id: row.id, keys: row.keys })));
        generatedCandidates.push(...generated.candidates);
        skippedRows.push(...generated.skippedRows);
      } else {
        // 多视觉子批并发执行：每次请求最多 3 款、3 张图，保证 100% 逐款看图且部分失败不丢弃成功候选
        type SubBatchOutcome =
          | { ok: true; candidates: z.infer<typeof candidateSchema>[]; skippedRows: SelectionTitleAISkippedRow[]; modelId: string; switchedFrom?: { reason: string } }
          | { ok: false; error: unknown; ids: string[] };
        const outcomes = new Array<SubBatchOutcome>(subBatches.length);
        let subCursor = 0;
        const runSubBatch = async () => {
          while (subCursor < subBatches.length) {
            if (signal?.aborted) return;
            const index = subCursor++;
            const chunk = subBatches[index];
            const chunkIds = chunk.map(item => String(item.id));
            const chunkSigned = chunkIds.map(id => {
              const signed = signedRows.find(row => row.id === id)!;
              return { id: signed.id, keys: signed.keys };
            });
            try {
              const called = await callTitleModel(
                selected,
                chunk,
                examples,
                body.preferences || { usePoeticName: true, instruction: "" },
                naming.context,
                strictness,
                signal,
              );
              const parsed = parseTitleAIResponse(called.data, chunkSigned);
              outcomes[index] = { ok: true, candidates: parsed.candidates, skippedRows: parsed.skippedRows, modelId: called.modelId, switchedFrom: called.switchedFrom };
            } catch (error) {
              if (signal?.aborted) return;
              outcomes[index] = { ok: false, error, ids: chunkIds };
            }
          }
        };
        const workerCount = Math.min(SUBSCRIPTION_VISION_CONCURRENCY, subBatches.length);
        await Promise.all(Array.from({ length: workerCount }, () => runSubBatch()));
        if (signal?.aborted) fail("REQUEST_ABORTED", "请求已取消", 499);
        const succeeded = outcomes.filter((item): item is Extract<SubBatchOutcome, { ok: true }> => Boolean(item && item.ok));
        if (!succeeded.length) {
          const firstFailed = outcomes.find((item): item is Extract<SubBatchOutcome, { ok: false }> => Boolean(item && !item.ok));
          const error = firstFailed?.error;
          if ((error as { getStatus?: unknown } | undefined)?.getStatus) throw error;
          fail("AI_PROVIDER_ERROR", "AI 请求未完成，请检查网络或稍后重试；本次没有填入标题", 502);
        }
        activeModelId = succeeded[0].modelId;
        const switchNotices = new Set<string>();
        const candidateById = new Map<string, z.infer<typeof candidateSchema>>();
        const skippedById = new Map<string, SelectionTitleAISkippedRow>();
        for (const outcome of outcomes) {
          if (!outcome) continue;
          if (outcome.ok) {
            if (outcome.switchedFrom) {
              switchNotices.add(`${outcome.switchedFrom.reason}，已自动切换到 ${outcome.modelId} 生成。`);
            }
            for (const item of outcome.candidates) candidateById.set(item.id, item);
            for (const item of outcome.skippedRows) skippedById.set(item.id, item);
          } else {
            const errMsg = outcome.error instanceof Error && outcome.error.message && outcome.error.message !== "Http Exception"
              ? outcome.error.message
              : "该视觉子批生成失败，可点击重试跳过款式";
            for (const id of outcome.ids) skippedById.set(id, { id, reason: errMsg });
          }
        }
        warnings.push(...switchNotices);
        for (const product of products) {
          const id = String(product.id);
          const candidate = candidateById.get(id);
          if (candidate) generatedCandidates.push(candidate);
          else {
            const skipped = skippedById.get(id);
            if (skipped) skippedRows.push(skipped);
          }
        }
      }
      for (const candidate of generatedCandidates) {
        const source = initial.projected.find(row => String(row.id) === candidate.id)!, product = products.find(row => row.id === candidate.id)!;
        const facts = sourceFacts(source, initial.fields);
        const originalName = normalizeTitleName(candidate.poeticName || candidate.titles.map(title => inferTitleName(title.value)).find(Boolean) || "");
        const owner = titleNameOwner(source, initial.fields);
        let chosenName = "", chosenTitles: SelectionTitleAIRow["titles"] = [], issue = "";
        const extraWarnings: string[] = [];
        const alternatives = originalName ? [...new Set([originalName, ...(candidate.nameAlternatives || [])].map(normalizeTitleName).filter(Boolean))] : [""];
        const validateCandidateTitles = (name: string) => {
          const titles = candidate.titles.map(title => ({ ...title, value: name === originalName ? title.value : replaceTitleName(title.value, originalName, name) }));
          if (!flexible && name && titles.some(title => !titleStartsWithName(title.value, name))) {
            return { error: "长短标题须使用同一个款名，并放在卖点括号之后、描述之前", validated: [] as SelectionTitleAIRow["titles"], advisories: [] as string[] };
          }
          const validated: SelectionTitleAIRow["titles"] = [];
          const advisories = new Set<string>();
          for (const title of titles) {
            const field = initial.targets.find(field => field.key === title.key)!;
            const previousValue = String(cell(source, title.key) ?? "");
            let finalValue = title.value;
            let wordingIssue = titleValueIssue(field, finalValue, facts.material, facts.facts, !!product.pictures.length, { mode: body.mode, existingDescription: previousValue, strictness });
            if (wordingIssue && flexible && body.mode !== "complete" && titleKind(field) === "long") {
              const healed = padFlexibleLongTitle(field, finalValue, facts.material, facts.facts, !!product.pictures.length, { mode: body.mode, existingDescription: previousValue, strictness });
              if (healed.padded) {
                finalValue = healed.value;
                wordingIssue = titleValueIssue(field, finalValue, facts.material, facts.facts, !!product.pictures.length, { mode: body.mode, existingDescription: previousValue, strictness });
                advisories.add("长标题已自动补足通用电商词，保存前可微调");
              }
            }
            const duplicate = naming.records.some(other => other.id !== owner.id && !(owner.style && other.style === owner.style) && !(owner.series && other.series === owner.series) && other.titles.includes(finalValue));
            if (wordingIssue || (!flexible && duplicate)) {
              return { error: `${field.label}：${wordingIssue || "与现有标题完全重复"}`, validated: [] as SelectionTitleAIRow["titles"], advisories: [] as string[] };
            }
            if (flexible) {
              if (duplicate) advisories.add("存在完全相同的已有标题，建议微调后再保存");
              for (const note of titleValueAdvisories(field, finalValue, facts.material, facts.facts, !!product.pictures.length)) {
                advisories.add(note);
              }
            }
            validated.push({ key: title.key, label: field.label, kind: titleKind(field)!, value: finalValue, previousValue, ...titleLimit(field, body.mode, strictness) });
          }
          return { error: "", validated, advisories: [...advisories] };
        };
        for (const name of alternatives) {
          issue = titleNameIssue(name) || (name ? titleNameConflict(name, owner, naming.records) : "");
          if (issue) continue;
          const checked = validateCandidateTitles(name);
          if (checked.error) { issue = checked.error; continue; }
          chosenName = name; chosenTitles = checked.validated; extraWarnings.push(...checked.advisories); break;
        }
        // 灵活模式下：若仅因款名全部重名而卡住，仍保留原始候选与标题草稿，提示用户在输入框微调 2–4 字款名
        if (issue && flexible && !chosenTitles.length && originalName) {
          const fallbackNameCheck = validateCandidateTitles(originalName);
          if (!fallbackNameCheck.error) {
            const conflictReason = titleNameIssue(originalName) || titleNameConflict(originalName, owner, naming.records);
            chosenName = originalName;
            chosenTitles = fallbackNameCheck.validated;
            extraWarnings.push(conflictReason ? `${conflictReason}，请在上方款名框修改后再保存` : "款名需调整，请在上方款名框修改后再保存");
            extraWarnings.push(...fallbackNameCheck.advisories);
            issue = "";
          }
        }
        if (issue) {
          skippedRows.push({ id: candidate.id, reason: issue });
          continue;
        }
        if (chosenName) signedRows.find(row => row.id === candidate.id)!.poeticName = chosenName;
        naming.records.push({ ...owner, names: chosenName ? [chosenName] : [], titles: chosenTitles.map(title => title.value) });
        const rowWarnings = [...new Set([...product.inputWarnings, ...candidate.warnings, ...extraWarnings].map(item => item.trim()).filter(Boolean))];
        result.push({ id: candidate.id, xutiStyleNo: product.xutiStyleNo, expectedUpdatedAt: String(source.updatedAt),
          ...(chosenName ? { poeticName: chosenName, series: owner.series } : {}), titles: chosenTitles,
          evidence: [...(product.pictures.length ? [`已读取 ${product.pictures.length} 张商品图片作为生成依据`] : []), ...candidate.evidence], warnings: rowWarnings,
        });
      }
      const latest = await snapshot(c, body.rowIds, body.targetKeys);
      if (latest.digest !== initial.digest || signedRows.some(row => {
        const source = latest.projected.find(value => String(value.id) === row.id);
        return !source || sourceFingerprint(source, latest.fields) !== row.fingerprint;
      })) fail("AI_SOURCE_CHANGED", "生成期间产品资料或权限已变化，请刷新后重新生成", 409);
    }
    const expires = Date.now() + 30 * 60_000;
    const accepted = signedRows.filter(row => result.some(candidate => candidate.id === row.id && candidate.titles.length));
    return { planToken: signTitlePlan({ actor: c.actor.id, scope: scopeKey(), mode: body.mode, strictness, expires, nonce: randomUUID(), policy: initial.digest, rows: accepted }), expiresAt: new Date(expires).toISOString(), model: activeModelId, strictness, rows: result, warnings, skippedRows };
  } finally {
    const remaining = (activeByCaller.get(caller) ?? 1) - 1;
    if (remaining <= 0) activeByCaller.delete(caller);
    else activeByCaller.set(caller, remaining);
    activeRequests = Math.max(0, activeRequests - 1);
  }
}

export async function applyTitles(c: Context, input: unknown) {
  requirePermission(c.actor, "selection.manage");
  const body = parse(selectionTitleAIApplySchema, input), plan = readTitlePlan(body.planToken, c);
  const mode = plan.mode || "blank";
  const strictness: SelectionTitleAIStrictness = plan.strictness || "strict";
  for (const row of body.rows) {
    const signed = plan.rows.find(value => value.id === row.id);
    if (!signed || row.titles.some(title => !signed.keys.includes(title.key))) fail("AI_PLAN_INVALID", "提交了预览之外的行或标题字段，请重新生成", 403);
  }
  const completed = await command(c, "style-selections/ai-titles/apply", body, async tx => {
    if (await isArchive(tx)) await rows(tx, "SELECT pg_advisory_xact_lock(91002)::text");
    await rows(tx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text", "selection-title-names:" + scopeKey());
    const targetKeys = [...new Set(body.rows.flatMap(row => row.titles.map(title => title.key)))];
    const current = await snapshot(c, body.rows.map(row => row.id), targetKeys, tx, true);
    if (current.digest !== plan.policy) fail("AI_SOURCE_CHANGED", "字段设置或权限已变化，请重新生成标题", 409);
    const naming = await readTitleNames(tx, c, current.fields, current.policy);
    // Check the proposed final batch, so replacing both sides does not compare
    // against names that this same atomic save is removing.
    naming.records = naming.records.filter(owner => !body.rows.some(change => change.id === owner.id));
    for (const change of body.rows) {
      const raw = current.raw.find(row => String(row.id) === change.id)!;
      const owner = titleNameOwner({ ...raw, extraFields: { ...(raw.extraFields ?? raw.extra_fields), ...Object.fromEntries(change.titles.map(title => [title.key, title.value])) } }, current.fields);
      const name = normalizeTitleName(change.poeticName ?? plan.rows.find(row => row.id === change.id)?.poeticName);
      if (name) owner.names = [...new Set([...owner.names, name])];
      naming.records.push(owner);
    }
    const patches: { id: string; extraFields: Row; expectedUpdatedAt: string }[] = [];
    for (const change of body.rows) {
      const source = current.projected.find(row => String(row.id) === change.id)!, raw = current.raw.find(row => String(row.id) === change.id)!;
      const signed = plan.rows.find(row => row.id === change.id)!;
      if (String(source.updatedAt) !== signed.expectedUpdatedAt || sourceFingerprint(source, current.fields) !== signed.fingerprint)
        fail("AI_SOURCE_CHANGED", "产品资料已被修改，请重新生成；本次没有写入任何标题", 409);
      protection.assertFields(current.policy, c, raw, change.titles.map(title => title.key));
      const facts = sourceFacts(source, current.fields), extraFields: Row = {};
      const name = normalizeTitleName(change.poeticName ?? signed.poeticName ?? change.titles.map(title => inferTitleName(title.value)).find(Boolean) ?? "");
      const owner = titleNameOwner(source, current.fields);
      const nameIssue = (signed.poeticName && !name ? "款名/别名须为 2–4 个汉字" : titleNameIssue(name)) || (name ? titleNameConflict(name, owner, naming.records) : "");
      if (nameIssue) fail("AI_TITLE_NAME_CONFLICT", nameIssue, 409);
      if (strictness !== "flexible" && name && change.titles.some(title => !titleStartsWithName(title.value, name))) fail("VALIDATION_ERROR", "请通过款名输入框统一修改名字，长短标题须使用相同款名", 400);
      for (const title of change.titles) {
        const field = current.targets.find(field => field.key === title.key)!;
        if (!selectionTitleTargetEligible(mode, titleKind(field)!, cell(source, title.key))) fail("AI_SOURCE_CHANGED", "目标标题已不符合本次处理方式，请重新生成；本次没有写入任何标题", 409);
        // Product images are authorized inputs to the signed preview. Do not fetch again while holding row locks.
        const issue = titleValueIssue(field, title.value, facts.material, facts.facts, signed.visual, { mode, existingDescription: String(cell(source, title.key) ?? ""), strictness });
        if (issue) fail("VALIDATION_ERROR", `字段「${field.label}」：${issue}`, 400);
        extraFields[title.key] = title.value;
      }
      const patch = { id: change.id, extraFields, expectedUpdatedAt: signed.expectedUpdatedAt };
      await protection.assertWrite(tx, c, raw, { extraFields }, current.policy, false);
      patches.push(patch);
    }
    for (const patch of patches) await persist(tx, c, { extraFields: patch.extraFields, expectedUpdatedAt: patch.expectedUpdatedAt }, patch.id);
    // Cache only identifiers, then project fresh results after the idempotent command.
    return { ids: patches.map(patch => patch.id), updatedCount: patches.length };
  });
  return { updatedCount: completed.updatedCount, ids: completed.ids };
}
