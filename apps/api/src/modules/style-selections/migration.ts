import {
  camel,
  db,
  json,
  one,
  rows,
  update,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  selectionScope,
  selectionSchema,
} from "../../../../../packages/database/src/selection-scope.js";
import {
  archiveSelectionPermissions,
  tableSelectionPermissions,
} from "../../../../../packages/contracts/src/table-permissions.js";
import {
  migrationPreviewSchema,
  migrationCommitSchema,
  migrationBatchReleaseSchema,
  selectionBaseFields,
} from "../../../../../packages/contracts/src/selection-migration.js";
import {
  selectionLayoutSchema,
  selectionInitialColumnWidth,
  type SelectionField,
  mergeSelectionFields,
  applySelectionSharedLayout,
  selectionSharedLayoutSchema,
} from "../../../../../packages/contracts/src/selection-layout.js";
import { canonicalizeLayout, hasPrivateField, readFieldRegistry, registerArchiveFields, registerTransferredFields } from "./field-registry.js";
import { sharedFields, shareTransferredFields } from "./shared-fields.js";
import {
  archiveChoiceColumns,
  archiveTableFields,
} from "../../../../../packages/contracts/src/product-archive-table.js";
import { fieldValueError, supportsSlashChoices } from "../../../../../packages/contracts/src/selection-field-validation.js";
import { migrateChoiceValue } from "./migration-choice-values.js";
import { imageColorField, linkedColorChanged, unchangedColorImage } from "./image-colors.js";
import { selectionImageColorValues } from "../../../../../packages/contracts/src/selection-image-colors.js";
import {
  audit,
  canonical,
  command,
  fail,
  hash,
  parse,
  requirePermission,
  type Context,
} from "../../core.js";
import { libraryAdmin, readableSql, tableAccess } from "../projects/library.js";
import { archiveWorkspace } from "./archive.js";
import * as protection from "./protection.js";
import { persist, styleSelectionInput } from "./service.js";
import { z } from "zod";

const keyOfScope = () => selectionScope.getStore() || "default";
const namespace = (key: string) =>
  key === "default" ? "public" : selectionSchema(key);
const readonlyTypes = new Set([
  "creator",
  "modifier",
  "createdTime",
  "modifiedTime",
  "autonumber",
  "vipTagPriceLimit",
]);
const choiceTypes = new Set(["single", "multiple", "tags"]);
const isChoice = (field: SelectionField) =>
  choiceTypes.has(field.type || field.fallbackType || "text");
type ProductField = Row & Parameters<typeof archiveTableFields>[0][number];
async function inWorkspace<T>(
  tx: Tx,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const original = keyOfScope();
  await tx.$executeRawUnsafe(
    `SET LOCAL search_path TO "${namespace(key)}",public`,
  );
  try {
    return await selectionScope.run(key === "default" ? "" : key, fn);
  } finally {
    await tx.$executeRawUnsafe(
      `SET LOCAL search_path TO "${namespace(original)}",public`,
    );
  }
}
async function workspace(tx: Tx, c: Context, key: string, edit = true) {
  if (key === "default") {
    requirePermission(c.actor, edit ? "selection.manage" : "selection.read");
    return { context: c, name: "选款登记", archive: false };
  }
  const table = await tableAccess(tx, c.actor, key),
    archive = table.system_key === "PRODUCT_ARCHIVE";
  requirePermission(
    c.actor,
    archive
      ? edit
        ? "product.update"
        : "product.read"
      : edit
        ? "project.read"
        : "project.read",
  );
  if (edit && !table.can_edit) fail("FORBIDDEN","仅获批准编辑的成员可以跨表传送",403);
  const permissions = (archive ? archiveSelectionPermissions : tableSelectionPermissions)(c.actor.permissions);
  return {
    context: {
      ...c,
      actor: {
        ...c.actor,
        selectionWorkspaceScoped:true,
        permissions: [...permissions.filter(permission=>!["selection.manage","selection.protect"].includes(permission)),...(table.can_edit?["selection.manage"]:[]),...(table.can_manage?["selection.protect"]:[])],
      },
    },
    name: table.name,
    archive,
  };
}
async function layout(tx: Tx, c: Context, key: string, archive: boolean) {
  const stored = await one(
    tx,
    "SELECT preferences,revision FROM public.selection_layout_preferences WHERE user_id=$1::bigint AND workspace_key=$2",
    c.actor.id,
    key,
  );
  let defaults: SelectionField[] = [],
    canonical: SelectionField[] = [],
    productFields: ProductField[] = [];
  if (archive) {
    productFields = camel(
      await rows(
        tx,
        "SELECT *,updated_at::text AS option_version FROM public.product_fields WHERE active ORDER BY created_at,id",
      ),
    );
    canonical = archiveTableFields(productFields);
    const initial = (
      await one(
        tx,
        "SELECT initial_layout FROM public.project_tables WHERE id=$1::bigint",
        key,
      )
    )?.initial_layout;
    defaults = initial === "empty" ? [] : canonical;
  } else if (key === "default") defaults = selectionBaseFields;
  else {
    const initial = (
      await one(
        tx,
        "SELECT initial_layout FROM public.project_tables WHERE id=$1::bigint",
        key,
      )
    )?.initial_layout;
    if (initial === "selection") defaults = selectionBaseFields;
    else if (initial === "blank")
      defaults = [
        {
          key: "custom:text",
          label: "文本",
          width: selectionInitialColumnWidth,
          custom: true,
          type: "text",
        },
      ];
  }
  const preferences = selectionLayoutSchema.parse(
    stored?.preferences || { columns: defaults },
  );
  const shared = await sharedFields(tx, key);
  preferences.columns = mergeSelectionFields(
    preferences.columns,
    shared.fields,
  );
  if (archive) await registerArchiveFields(tx,c,canonical.filter(field=>preferences.columns.some(item=>item.key===field.key)),key);
  const template = await one(tx,"SELECT preferences,revision FROM public.selection_shared_layouts WHERE workspace_key=$1",key);
  const normalized = await canonicalizeLayout(tx,c,preferences,key);
  const projected = template ? await canonicalizeLayout(tx,c,applySelectionSharedLayout(normalized,selectionSharedLayoutSchema.parse(template.preferences)),key) : normalized;
  const skipCreatedTime = archive ? hasPrivateField(await readFieldRegistry(tx, key), "registrationBatch") : false;
  return {
    preferences: archive
      ? {
          ...projected,
          columns: archiveChoiceColumns(projected.columns, canonical, { skipCreatedTime }),
        }
      : projected,
    revision: stored?.revision || 0,
    sharedRevision: `${shared.revision}:${template?.revision || 0}`,
    productFields,
  };
}
export async function targets(c: Context) {
  const source = keyOfScope();
  return db.$transaction(
    async (tx) => {
      await workspace(tx, c, source);
      const result: Row[] = [];
      if (
        c.actor.permissions.includes("selection.manage") &&
        source !== "default"
      )
        result.push({ key: "default", name: "选款登记", archive: false });
      if (
        c.actor.permissions.includes("product.read") &&
        c.actor.permissions.includes("product.update")
      ) {
        const table = await archiveWorkspace(tx, c);
        if (String(table.id) !== source)
          result.push({
            key: String(table.id),
            name: "商品档案",
            archive: true,
          });
      }
      if (c.actor.permissions.includes("project.read")) {
        const tables = await rows(
          tx,
          `SELECT t.id,t.name FROM public.project_tables t WHERE t.system_key IS NULL AND t.deleted_at IS NULL AND ${readableSql("table", "t")} ORDER BY t.id DESC`,
          libraryAdmin(c.actor),
          c.actor.id,
        );
        for (const table of tables) if (String(table.id)!==source && (await tableAccess(tx,c.actor,String(table.id))).can_edit)
          result.push({key:String(table.id),name:table.name,archive:false});
      }
      for (const target of result)
        target.fields = (
          await layout(tx, c, target.key, target.archive)
        ).preferences.columns.filter((field) => !field.deleted);
      return result;
    },
    { timeout: 30000 },
  );
}
type Input = z.infer<typeof migrationPreviewSchema>;
function sourceTransferPermissionFields(policy: protection.Policy, c: Context, row: Row) {
  const fields = protection.rowFields(row);
  if (!c.actor.roleCodes?.includes("SUPER_ADMIN")) return fields;
  const registered = new Set(policy.registeredFieldKeys || []);
  const referenced = new Set([...policy.settings.regions, ...policy.settings.autoHideRegions].flatMap(region => region.columnKeys));
  // Old imports/layout resets may leave values or formatting for fields whose
  // registry no longer exists. These bytes remain inaccessible and are never
  // candidates for transfer. They must not block the administrator's row lock;
  // registered fields and every explicit protection reference still undergo
  // the ordinary checks, including the row's migration lock.
  return fields.filter(key => !key.startsWith("custom:") || registered.has(key) || referenced.has(key));
}
async function buildPlan(tx: Tx, c: Context, body: Input, lock = false) {
  const sourceKey = keyOfScope();
  if (sourceKey === body.target)
    fail("VALIDATION_ERROR", "请选择另一张目标表", 400);
  const source = await workspace(tx, c, sourceKey),
    target = await workspace(tx, c, body.target);
  const sourceRows = await rows(
    tx,
    "SELECT * FROM style_selections WHERE id=ANY($1::bigint[]) ORDER BY id" +
      (lock ? " FOR UPDATE" : ""),
    body.rowIds,
  );
  if (sourceRows.length !== body.rowIds.length)
    fail("EDIT_CONFLICT", "部分原行已删除，请刷新后重新选择", 409);
  const sourcePolicy = await protection.policy(tx, lock);
  for (const row of sourceRows)
    protection.assertFields(
      sourcePolicy,
      source.context,
      row,
      sourceTransferPermissionFields(sourcePolicy, source.context, row),
    );
  const sourceLayout = await layout(tx,c,sourceKey,source.archive);
  const sourceDefinitions = new Map(sourceLayout.preferences.columns.map(field=>[field.key,field]));
  const fields = body.fields.map(field=> {
    const saved = sourceDefinitions.get(field.key);
    if (!saved) fail("FORBIDDEN","原表字段不可查看或尚未保存",403);
    return saved;
  }).filter(
    (field) =>
      !field.deleted &&
      !readonlyTypes.has(field.type || field.fallbackType || "") &&
      !["sellingPoints", "reorderDays", "collectionInventory"].includes(
        field.key,
      ),
  );
  const baseKeys = new Set(selectionBaseFields.map((field) => field.key));
  if (
    fields.some((field) =>
      field.custom
        ? !field.key.startsWith("custom:")
        : !baseKeys.has(field.key),
    )
  )
    fail("VALIDATION_ERROR", "原表字段标识无效，请刷新字段设置", 400);
  if (new Set(fields.map((field) => field.key)).size !== fields.length)
    fail("VALIDATION_ERROR", "原表字段重复", 400);
  const sourceFields = new Map(fields.map((field) => [field.key, field]));
  return inWorkspace(tx, body.target, async () => {
    if (lock) {
      await rows(tx,"SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text",`selection-layout-shared:${body.target}`);
      await tx.$executeRawUnsafe(
        "LOCK TABLE style_selections IN SHARE ROW EXCLUSIVE MODE",
      );
      await rows(
        tx,
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text",
        `selection-layout:${c.actor.id}:${body.target}`,
      );
    }
    const targetLayout = await layout(tx, c, body.target, target.archive),
      columns = [...targetLayout.preferences.columns];
    const targetFields = new Map(
      columns
        .filter((field) => !field.deleted)
        .map((field) => [field.key, field]),
    );
    const mappings = [...body.mappings],
      ignored = new Set(body.ignoredSources);
    for (const mapping of mappings) {
      if (
        !sourceFields.has(mapping.source) ||
        !targetFields.has(mapping.target) ||
        ignored.has(mapping.source) ||
        readonlyTypes.has(
          targetFields.get(mapping.target)!.type ||
            targetFields.get(mapping.target)!.fallbackType ||
            "",
        )
      )
        fail("VALIDATION_ERROR", "字段对应关系已失效，请重新配置", 400);
    }
    const sourceMapped = new Set(mappings.map((item) => item.source));
    if (sourceMapped.size !== mappings.length)
      fail("VALIDATION_ERROR", "同一原字段不能重复传送", 400);
    if (body.copyMissingFields)
      for (const field of fields) {
        if (sourceMapped.has(field.key) || ignored.has(field.key)) continue;
        const reserved = new Set([
          ...selectionBaseFields.map((field) => field.key),
        ]);
        const copiedKey =
          !targetFields.has(field.key) &&
          !columns.some((column) => column.key === field.key) &&
          (field.custom || reserved.has(field.key))
            ? field.key
            : "custom:transfer:" +
              hash(sourceKey + ":" + field.key).slice(0, 24);
        if (
          targetFields.has(copiedKey) ||
          columns.some((column) => column.key === copiedKey)
        )
          fail(
            "VALIDATION_ERROR",
            `字段「${field.label}」已存在，请配置对应关系`,
            400,
          );
        const copied = {
          ...field,
          width: selectionInitialColumnWidth,
          key: copiedKey,
          custom: copiedKey.startsWith("custom:") || undefined,
        };
        columns.push(copied);
        targetFields.set(copiedKey, copied);
        mappings.push({ source: field.key, target: copiedKey });
      }
    if (!mappings.length)
      fail("VALIDATION_ERROR", "请至少配置一个传送字段", 400);
    // 记录私有源字段写入公开目标字段的变更清单，用于预览确认与摘要校验；原表字段保持私有不变
    const privateToPublicChanges: {
      sourceKey: string;
      sourceLabel: string;
      targetKey: string;
      targetLabel: string;
    }[] = [];
    for (const mapping of mappings) {
      const from = sourceFields.get(mapping.source)!,
        to = targetFields.get(mapping.target)!;
      if (from.visibility === "PRIVATE" && to.visibility !== "PRIVATE") {
        privateToPublicChanges.push({
          sourceKey: from.key,
          sourceLabel: from.label,
          targetKey: to.key,
          targetLabel: to.label,
        });
      }
    }
    const optionChanges: {
      key: string;
      label: string;
      addedOptions: string[];
      shared?: boolean;
    }[] = [];
    const productFields = new Map(
        targetLayout.productFields.map((field) => [
          "custom:product:" + field.id,
          field,
        ]),
      ),
      productOptionChanges: { before: Row; options: string[] }[] = [];
    for (const mapping of mappings) {
      const from = sourceFields.get(mapping.source)!,
        to = targetFields.get(mapping.target)!,
        productField = productFields.get(to.key);
      if (
        !isChoice(from) ||
        !isChoice(to) ||
        (productField && productField.type !== "select")
      )
        continue;
      const addedOptions = [...new Set(from.options || [])].filter(
        (option) => !to.options?.includes(option),
      );
      if (addedOptions.some(option => option.includes("/")) &&
        ((to.type || to.fallbackType) === "tags" || !supportsSlashChoices(to)))
        fail("VALIDATION_ERROR", `字段「${to.label}」不能接收名称含 / 的选项，请选择单选或多选自建字段`, 400);
      if (!addedOptions.length) continue;
      if (to.ownerId && to.ownerId !== c.actor.id && !c.actor.roleCodes?.includes("SUPER_ADMIN"))
        fail("FORBIDDEN",`目标字段「${to.label}」的选项只能由创建者修改`,403);
      const options = [...(to.options || []), ...addedOptions];
      const limit = productField ? 50 : 100;
      if (options.length > limit)
        fail(
          "VALIDATION_ERROR",
          `字段「${to.label}」合并后超过${limit}个选项，请精简字段选项后重新预览`,
          400,
        );
      const optionColors: Record<string, string> = Object.assign(
        Object.create(null),
        to.optionColors,
      );
      for (const option of addedOptions)
        if (
          Object.hasOwn(from.optionColors || {}, option) &&
          !Object.hasOwn(optionColors, option)
        )
          optionColors[option] = from.optionColors![option];
      const merged = {
        ...to,
        options,
        ...(Object.keys(optionColors).length ? { optionColors } : {}),
      };
      columns[columns.findIndex((field) => field.key === to.key)] = merged;
      targetFields.set(to.key, merged);
      optionChanges.push({
        key: to.key,
        label: to.label,
        addedOptions,
        ...(productField ? { shared: true } : {}),
      });
      if (productField)
        productOptionChanges.push({ before: productField, options });
    }
    const targetPolicy = await protection.policy(tx, lock),
      plan: Row[] = [],
      used = new Set<string>();
    const newFields = columns.filter(field=>field.custom && !targetLayout.preferences.columns.some(existing=>existing.key===field.key));
    const privateNewFields = columns.filter(field=>field.visibility === "PRIVATE" && !targetLayout.preferences.columns.some(existing=>existing.key===field.key));
    targetPolicy.registeredFieldKeys = [...new Set([...(targetPolicy.registeredFieldKeys || []),...newFields.map(field=>field.key)])];
    targetPolicy.privateFieldOwners = { ...targetPolicy.privateFieldOwners,...Object.fromEntries(privateNewFields.map(field=>[field.key,field.key.startsWith("custom:") ? c.actor.id : ""])) };
    for (const raw of sourceRows) {
      const row = camel(raw),
        values: Row = {},
        extras: Row = {};
      for (const mapping of mappings) {
        protection.assertFields(
          sourcePolicy,
          source.context,
          raw,
          [mapping.source],
          false,
        );
        const from = sourceFields.get(mapping.source)!,
          to = targetFields.get(mapping.target)!;
        let value = from.custom
          ? (row.extraFields?.[from.key] ?? "")
          : row[from.key];
        // PostgreSQL DATE is decoded as an ISO timestamp by camel(), while
        // sheets and the date validator use the original calendar date.
        if (!from.custom && from.key === "registrationBatch" && value)
          value = String(value).slice(0, 10);
        const sourceIssue =
          isChoice(from) ? fieldValueError(from, value) : null;
        if (sourceIssue)
          fail(
            "VALIDATION_ERROR",
            `款号「${row.xutiStyleNo || row.id}」→「${from.label}」：原字段${sourceIssue}，请先修正后传送`,
            400,
          );
        if (isChoice(from)) {
          const converted = migrateChoiceValue(from, to, value);
          if (converted.issue)
            fail("VALIDATION_ERROR", `款号「${row.xutiStyleNo || row.id}」→「${to.label}」：${converted.issue}`, 400);
          value = converted.value;
        }
        const fromImage =
            (from.type || from.fallbackType) === "image" ||
            ["images", "labelImages"].includes(from.key),
          toImage =
            (to.type || to.fallbackType) === "image" ||
            ["images", "labelImages"].includes(to.key);
        if (fromImage !== toImage)
          fail(
            "VALIDATION_ERROR",
            `图片字段「${from.label}」只能对应图片字段`,
            400,
          );
        if (fromImage && from.custom) {
          try {
            value = JSON.parse(value || "[]");
          } catch {
            fail("VALIDATION_ERROR", `图片字段「${from.label}」内容无效`, 400);
          }
        }
        if (fromImage) {
          if (!Array.isArray(value || [])) fail("VALIDATION_ERROR", `图片字段「${from.label}」内容无效`, 400);
          value = (value || []).map((photo: Row) => {
            const { colorFieldKey: link, ...image } = photo;
            if (link) {
              if (sourceLayout.preferences.hiddenColumns.includes(link) || !protection.fieldVisible(sourcePolicy, source.context.actor, link) || protection.access(sourcePolicy, source.context.actor, raw, link) === "deny")
                fail("REGION_FORBIDDEN", "图片关联的标准颜色字段不可访问，请核对字段权限和显示设置", 403);
              if (!imageColorField(sourceLayout.preferences.columns, raw, link))
                fail("VALIDATION_ERROR", "原图片关联的标准颜色字段不存在、已删除或类型不支持，请核对后重新预览", 400);
              if (!to.custom && to.key === "images") {
                const basisMapping = mappings.find(mapping => mapping.source === link);
                if (!basisMapping || !targetFields.get(basisMapping.target)?.custom)
                  fail("VALIDATION_ERROR", `图片字段「${to.label}」关联标准颜色，请同时配置标准颜色的目标字段后重新预览`, 400);
                return { ...image, color: photo.color || "", colorFieldKey: basisMapping.target };
              }
            }
            // Label images have no colors; custom image labels have no linked
            // standard-color basis and must not retain another workspace's key.
            return { ...image, color: !to.custom && to.key === "labelImages" ? "" : photo.color || "" };
          });
        }
        let issue = fieldValueError(
          to,
          fromImage ? JSON.stringify(value || []) : value,
        );
        const productField = productFields.get(to.key);
        if (!issue && productField?.type === "select")
          issue = fieldValueError(
            {
              ...to,
              type: "single",
              options:
                productOptionChanges.find(
                  (change) => change.before.id === productField.id,
                )?.options || productField.options,
            },
            value,
          );
        if (issue)
          fail(
            "VALIDATION_ERROR",
            `款号「${row.xutiStyleNo || row.id}」→「${to.label}」：${issue}`,
            400,
          );
        if (to.custom)
          extras[to.key] = fromImage
            ? JSON.stringify(value || [])
            : String(value ?? "");
        else values[to.key] = value ?? null;
      }
      if (Object.keys(extras).length) values.extraFields = extras;
      if (target.archive && !String(values.xutiStyleNo || "").trim())
        fail("VALIDATION_ERROR", "传送至商品档案必须对应并填写款号", 400);
      const parsed = parse<Row>(styleSelectionInput.partial(), values);
      // Partial Zod defaults must never clear columns the user did not map.
      const patch = Object.fromEntries(
        Object.entries(parsed).filter(([key]) => Object.hasOwn(values, key)),
      );
      let before =
        row.migrationTargetWorkspace === body.target && row.migrationTargetRowId
          ? await one(
              tx,
              "SELECT * FROM style_selections WHERE id=$1::bigint",
              row.migrationTargetRowId,
            )
          : undefined;
      const style = String(patch.xutiStyleNo || "").trim();
      if (!before && style)
        before = await one(
          tx,
          "SELECT * FROM style_selections WHERE btrim(xuti_style_no)=$1",
          style,
        );
      const identity = before
        ? "row:" + before.id
        : style
          ? "style:" + style
          : "source:" + row.id;
      if (used.has(identity))
        fail(
          "VALIDATION_ERROR",
          "多条原行对应同一目标款号，请分批核对传送",
          400,
        );
      used.add(identity);
      await protection.assertWrite(
        tx,
        target.context,
        before || null,
        patch,
        targetPolicy,
        false,
      );
      for (const image of (patch.images ?? before?.images ?? []) as Row[]) {
        const key = image.colorFieldKey;
        if (!key || unchangedColorImage(before || null, image) && !linkedColorChanged(before || null, patch, key)) continue;
        const targetRow = before || { created_by: c.actor.id };
        if (targetLayout.preferences.hiddenColumns.includes(key) || !protection.fieldVisible(targetPolicy, target.context.actor, key) || protection.access(targetPolicy, target.context.actor, targetRow, key) === "deny")
          fail("REGION_FORBIDDEN", "目标图片关联的标准颜色字段不可访问，请核对字段权限和显示设置", 403);
        const basis = imageColorField(columns, before || null, key);
        if (!basis) fail("VALIDATION_ERROR", "目标图片需要关联可用的标准颜色字段，请核对对应关系后重新预览", 400);
        const colorValue = Object.hasOwn(patch.extraFields || {}, key) ? patch.extraFields[key] : before?.extra_fields?.[key];
        if (image.color && !selectionImageColorValues(basis, colorValue).includes(image.color))
          fail("VALIDATION_ERROR", "目标图片颜色必须来自对应的标准颜色字段，请核对资料及对应关系后重新预览", 400);
      }
      if (target.archive)
        requirePermission(
          c.actor,
          before?.product_id ? "product.update" : "product.create",
        );
      plan.push({
        sourceId: row.id,
        sourceVersion: row.version,
        sourceUpdatedAt: row.updatedAt,
        destinationId: before ? String(before.id) : null,
        destinationUpdatedAt: before
          ? new Date(before.updated_at).toISOString()
          : null,
        values: patch,
        style: style || "未填款号",
      });
    }
    const preferences = selectionLayoutSchema.parse({
      ...targetLayout.preferences,
      columns,
    });
    const token = hash(
      canonical({
        sourceKey,
        targetKey: body.target,
        sourcePolicy: [sourcePolicy.revision,sourcePolicy.fieldRevision],
        targetPolicy: [targetPolicy.revision,targetPolicy.fieldRevision],
        plan,
        preferences,
        layoutRevision: targetLayout.revision,
        sharedRevision: targetLayout.sharedRevision,
        productFields: targetLayout.productFields
          .filter((field) =>
            mappings.some(
              (mapping) => mapping.target === "custom:product:" + field.id,
            ),
          )
          .map((field) => ({
            id: field.id,
            type: field.type,
            options: field.options,
            version: field.optionVersion,
          })),
        privateToPublicChanges,
        actorId: c.actor.id,
      }),
    );
    return {
      token,
      plan,
      preferences,
      transferredFields: preferences.columns.filter((field) =>
        mappings.some((mapping) => mapping.target === field.key),
      ),
      layoutRevision: targetLayout.revision,
      sourceKey,
      source,
      target,
      addedFields: columns.length - targetLayout.preferences.columns.length,
      optionChanges,
      productOptionChanges,
      privateToPublicChanges,
    };
  });
}
export async function preview(c: Context, input: unknown) {
  const body = parse(migrationPreviewSchema, input);
  return db.$transaction(
    async (tx) => {
      const plan = await buildPlan(tx, c, body);
      return {
        token: plan.token,
        created: plan.plan.filter((row) => !row.destinationId).length,
        updated: plan.plan.filter((row) => row.destinationId).length,
        addedFields: plan.addedFields,
        optionChanges: plan.optionChanges,
        privateToPublicChanges: plan.privateToPublicChanges,
        targetName: plan.target.name,
        rows: plan.plan.map((row) => ({
          sourceId: row.sourceId,
          style: row.style,
          action: row.destinationId ? "更新" : "新增",
        })),
      };
    },
    { isolationLevel: "RepeatableRead", timeout: 30000 },
  );
}
async function copyImages(
  tx: Tx,
  source: string,
  target: string,
  patch: Row,
  fields: SelectionField[],
) {
  const copied = new Map<string, string>();
  const copy = async (photos: Row[]) => {
    const result = [];
    for (const photo of photos) {
      let path: string;
      try {
        const url = new URL(photo.url, process.env.APP_ORIGIN);
        path =
          url.origin === new URL(process.env.APP_ORIGIN!).origin
            ? url.pathname
            : "";
        if (
          path &&
          url.searchParams.get("tableId") !==
            (source === "default" ? null : source)
        )
          fail("INVALID_IMAGE_SCOPE", "原图片所属表格不匹配", 400);
      } catch (error) {
        if (error instanceof TypeError)
          fail("VALIDATION_ERROR", "图片网址无效", 400);
        throw error;
      }
      const match =
        /^\/api\/v1\/style-selections\/images\/([a-f0-9-]{36})$/i.exec(path);
      if (!match) {
        result.push(photo);
        continue;
      }
      let url = copied.get(match[1]);
      if (!url) {
        const inserted = await one(
          tx,
          `INSERT INTO "${namespace(target)}".style_selection_images(id,content_type,content,created_by,storage_key,byte_size,sha256,storage_verified_at)
          SELECT id,content_type,content,created_by,storage_key,byte_size,sha256,storage_verified_at FROM "${namespace(source)}".style_selection_images WHERE id=$1::uuid
          ON CONFLICT(id) DO UPDATE SET id=EXCLUDED.id RETURNING id`,
          match[1],
        );
        if (!inserted)
          fail("NOT_FOUND", "原图片已不存在，本次未传送任何行", 404);
        url = path + (target === "default" ? "" : "?tableId=" + target);
        copied.set(match[1], url);
      }
      result.push({ ...photo, url });
    }
    return result;
  };
  for (const key of ["images", "labelImages"])
    if (patch[key]) patch[key] = await copy(patch[key]);
  for (const field of fields.filter(
    (field) => field.custom && (field.type || field.fallbackType) === "image",
  ))
    if (patch.extraFields?.[field.key])
      patch.extraFields[field.key] = JSON.stringify(
        await copy(JSON.parse(patch.extraFields[field.key])),
      );
}
export async function commit(c: Context, input: unknown) {
  const body = parse(migrationCommitSchema, input),
    sourceKey = keyOfScope();
  // Re-authorize even when returning an earlier successful idempotent result.
  await workspace(db, c, sourceKey);
  await workspace(db, c, body.target);
  return command(c, "selection.cross-table-transfer", body, async (tx) => {
    await rows(tx, "SELECT pg_advisory_xact_lock(91002)::text");
    const plan = await buildPlan(tx, c, body, true);
    if (plan.token !== body.token)
      fail(
        "EDIT_CONFLICT",
        "原行、目标表或字段设置在预览后发生变化，请重新预览；整批未传送",
        409,
      );
    const moved: Row[] = [];
    for (const change of plan.productOptionChanges) {
      const after = await one(
        tx,
        "UPDATE public.product_fields SET options=$2::jsonb,updated_at=now() WHERE id=$1 AND active AND type='select' AND options=$3::jsonb AND updated_at=$4::timestamptz RETURNING *",
        change.before.id,
        JSON.stringify(change.options),
        JSON.stringify(change.before.options),
        change.before.optionVersion,
      );
      if (!after)
        fail(
          "EDIT_CONFLICT",
          "商品字段选项已变化，请重新预览；整批未传送",
          409,
        );
      await audit(
        tx,
        c,
        "PRODUCT_FIELD_OPTIONS_TRANSFER",
        "product_field",
        null,
        change.before,
        after,
      );
    }
    await inWorkspace(tx, body.target, async () => {
      await registerTransferredFields(tx,plan.target.context,body.target,plan.transferredFields);
      for (const item of plan.plan) {
        await copyImages(
          tx,
          sourceKey,
          body.target,
          item.values,
          plan.preferences.columns,
        );
        const destination = await persist(
          tx,
          plan.target.context,
          {
            ...item.values,
            ...(item.destinationId
              ? { expectedUpdatedAt: item.destinationUpdatedAt }
              : {}),
          },
          item.destinationId || undefined,
        );
        moved.push({
          sourceId: item.sourceId,
          destinationId: String(destination.id),
        });
      }
      await rows(
        tx,
        `INSERT INTO public.selection_layout_preferences(user_id,workspace_key,table_id,preferences) VALUES($1::bigint,$2,$3::bigint,$4::jsonb)
        ON CONFLICT(user_id,workspace_key) DO UPDATE SET preferences=EXCLUDED.preferences,revision=selection_layout_preferences.revision+1,updated_at=now()`,
        c.actor.id,
        body.target,
        body.target === "default" ? null : body.target,
        JSON.stringify(plan.preferences),
      );
      await shareTransferredFields(
        tx,
        body.target,
        plan.transferredFields.filter(field=>field.visibility !== "PRIVATE"),
        c.actor.id,
      );
    });
    for (const item of moved) {
      const before = await one(
        tx,
        "SELECT * FROM style_selections WHERE id=$1::bigint",
        item.sourceId,
      );
      const after = await update(tx, "style_selections", item.sourceId, {
        migrationLocked: true,
        migrationTargetWorkspace: body.target,
        migrationTargetRowId: item.destinationId,
        migratedAt: new Date().toISOString(),
        updatedBy: c.actor.id,
        version: before!.version + 1,
      });
      await audit(
        tx,
        plan.source.context,
        "CROSS_TABLE_TRANSFER",
        "style-selection",
        item.sourceId,
        before,
        after,
      );
    }
    return {
      count: moved.length,
      targetName: plan.target.name,
      target: body.target,
      created: plan.plan.filter((row) => !row.destinationId).length,
      updated: plan.plan.filter((row) => row.destinationId).length,
    };
  });
}
export async function release(c: Context, value: string, input: unknown) {
  const body = parse(
    z.object({ expectedUpdatedAt: z.iso.datetime() }).strict(),
    input,
  );
  const source = await workspace(db, c, keyOfScope());
  return command(c, "selection.release-transfer/" + value, body, async (tx) => {
    await rows(tx, "SELECT pg_advisory_xact_lock(91002)::text");
    const before = await one(
      tx,
      "SELECT * FROM style_selections WHERE id=$1::bigint FOR UPDATE",
      value,
    );
    if (!before) fail("NOT_FOUND", "原行已不存在", 404);
    const policy = await protection.policy(tx, true);
    // Restoring a transfer lock is a management action. Historical deleted
    // fields must not prevent the super-administrator from restoring the row.
    if (!source.context.actor.roleCodes?.includes("SUPER_ADMIN"))
      protection.assertFields(
        policy,
        source.context,
        { ...before, migration_locked: false },
        protection.rowFields(before),
      );
    if (new Date(before.updated_at).toISOString() !== body.expectedUpdatedAt)
      fail("EDIT_CONFLICT", "原行已更新，请刷新后重试", 409);
    const after = await update(tx, "style_selections", value, {
      migrationLocked: false,
      version: before.version + 1,
      updatedBy: c.actor.id,
    });
    await audit(
      tx,
      source.context,
      "RELEASE_TRANSFER",
      "style-selection",
      value,
      before,
      after,
    );
    return protection.project(
      await protection.policy(tx),
      source.context.actor,
      after,
    );
  });
}

/**
 * 批量撤回跨表传送锁定（整批原子执行）：
 * 仅解除所选原行的跨表传送锁定并恢复编辑，保留目标表记录不变。
 * 任一行不存在、未处于传送锁定、无编辑权限或发生并发修改冲突时，整批回滚且不写入审计日志。
 */
export async function releaseBatch(c: Context, input: unknown) {
  const body = parse(migrationBatchReleaseSchema, input);
  const sourceKey = keyOfScope();
  // 即使命中已有幂等记录，仍重新校验当前工作区的编辑权限
  const source = await workspace(db, c, sourceKey);
  return command(
    c,
    "selection.release-transfer-batch",
    body,
    async (tx) => {
      await rows(tx, "SELECT pg_advisory_xact_lock(91002)::text");
      const ids = body.rows.map((item) => item.id);
      const beforeRows = await rows(
        tx,
        "SELECT * FROM style_selections WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE",
        ids,
      );
      const byId = new Map(beforeRows.map((row) => [String(row.id), row]));
      const policy = await protection.policy(tx, true);
      const isSuperAdmin = !!source.context.actor.roleCodes?.includes("SUPER_ADMIN");
      for (const item of body.rows) {
        const before = byId.get(item.id);
        if (!before)
          fail("EDIT_CONFLICT", "部分原行已不存在，请刷新后重试；本次未撤回任何行", 409);
        if (!before.migration_locked)
          fail("VALIDATION_ERROR", "所选行包含未跨表传送的行，请重新选择；本次未撤回任何行", 400);
        // 超级管理员执行管理恢复时不受他人认领、保护区域或历史已删字段残留阻挡；普通编辑者沿用完整字段权限校验
        if (!isSuperAdmin)
          protection.assertFields(
            policy,
            source.context,
            { ...before, migration_locked: false },
            protection.rowFields(before),
          );
        if (new Date(before.updated_at).toISOString() !== item.expectedUpdatedAt)
          fail("EDIT_CONFLICT", "部分原行已更新，请刷新后重试；本次未撤回任何行", 409);
      }
      const updatedRows = await rows(
        tx,
        `UPDATE style_selections
         SET migration_locked=false,version=version+1,updated_by=$2::bigint,updated_at=now()
         WHERE id=ANY($1::bigint[])
         RETURNING *`,
        ids,
        c.actor.id,
      );
      const afterById = new Map(updatedRows.map((row) => [String(row.id), row]));
      const auditEntries = ids.map((rowId) => ({
        id: rowId,
        before: byId.get(rowId)!,
        after: afterById.get(rowId)!,
      }));
      await rows(
        tx,
        `INSERT INTO public.audit_logs(actor_id,actor_label,action,entity_type,entity_id,request_id,before_data,after_data,selection_table_id)
         SELECT $1::bigint,$2,'RELEASE_TRANSFER','style-selection',entry.id::bigint,$3,entry.before,entry.after,$4::bigint
         FROM jsonb_to_recordset($5::jsonb) AS entry(id text,before jsonb,after jsonb)`,
        c.actor.id,
        c.actor.displayName,
        c.requestId,
        selectionScope.getStore() || null,
        JSON.stringify(json(auditEntries)),
      );
      return {
        count: updatedRows.length,
        rowIds: ids,
      };
    },
    { timeout: 120000 },
  );
}
