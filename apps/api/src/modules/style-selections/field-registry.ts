import { z } from "zod";
import { camel, rows, one, type Tx, type Row } from "../../../../../packages/database/src/index.js";
import { selectionScope } from "../../../../../packages/database/src/selection-scope.js";
import { selectionFieldSchema, selectionLayoutSchema, projectSelectionSharedLayout, type SelectionField, type SelectionLayout } from "../../../../../packages/contracts/src/selection-layout.js";
import { selectionBaseFields } from "../../../../../packages/contracts/src/selection-migration.js";
import { archiveTableFields } from "../../../../../packages/contracts/src/product-archive-table.js";
import { audit, command, fail, parse, canonical, type Context } from "../../core.js";
import { assertPersistedTextLimit } from "./text-limits.js";
import { selectionFields } from "../../../../../packages/contracts/src/selection-protection.js";

const workspaceKey = () => selectionScope.getStore() || "default";
const superAdmin = (c: Context) => !!c.actor.roleCodes?.includes("SUPER_ADMIN");
export function hasPrivateField(registry: Row[], key: string) {
  return registry.some(row => row.field_key === key && row.visibility === "PRIVATE");
}
export async function readFieldRegistry(tx: Tx, workspace = workspaceKey()): Promise<Row[]> {
  return rows(tx, "SELECT * FROM public.selection_field_registry WHERE workspace_key=$1 ORDER BY field_key", workspace);
}
export function registeredField(row: Row): SelectionField {
  return selectionFieldSchema.parse({ ...row.definition, ...(row.owner_id ? { ownerId: String(row.owner_id) } : {}), visibility: row.visibility, fieldRevision: row.revision });
}
function definition(field: SelectionField): SelectionField {
  const { ownerId: _owner, visibility: _scope, fieldRevision: _revision, ...value } = field;
  return value;
}
function semantic(field: SelectionField) {
  const { width: _width, ...value } = definition(field);
  return canonical(value);
}
const priceLimitField = (field: SelectionField) => (field.type || field.fallbackType) === "vipTagPriceLimit";
/** Resolve references against owned changes and canonical definitions, never forged snapshots. */
function validatePriceLimitSources(c: Context, fields: SelectionField[], registry: Row[], allowUnownedChanges = false) {
  const definitions = new Map(registry.map(row => [row.field_key, registeredField(row)]));
  for (const field of fields) {
    const saved = definitions.get(field.key);
    const isCustom = field.key.startsWith("custom:");
    if (
      !saved ||
      superAdmin(c) ||
      (!!saved.ownerId && saved.ownerId === c.actor.id) ||
      (allowUnownedChanges && !saved.ownerId && saved.visibility !== "PRIVATE" && c.actor.permissions.includes("selection.manage"))
    ) {
      definitions.set(field.key, {
        ...field,
        ...(saved ? (saved.ownerId ? { ownerId: saved.ownerId } : {}) : isCustom ? { ownerId: c.actor.id } : {}),
        visibility: saved?.visibility || (isCustom ? "PRIVATE" : "PUBLIC"),
      });
    }
  }
  for (const field of definitions.values()) {
    if (!priceLimitField(field) || field.deleted) continue;
    if (!field.key.startsWith("custom:") || field.key.startsWith("custom:product:"))
      fail("VALIDATION_ERROR", "唯品吊牌限价须使用新建自定义字段，不能替换商品固定字段", 400);
    const sourceKey = field.vipTagPriceLimitConfig?.sourceKey;
    const source = sourceKey ? definitions.get(sourceKey) : undefined;
    // Built-in fields do not necessarily have a registry row. Their default
    // business type is text; customized definitions above retain their type.
    const builtin = !!sourceKey && ["xutiStyleNo", "supplierStyleNo", "supplierCode", "color", "sizeRange", "material", "sellingPoints"].includes(sourceKey);
    if (!sourceKey || sourceKey === field.key || !source && !builtin || source?.deleted ||
      source && !["text", "single"].includes(source.type || source.fallbackType || "text"))
      fail("VALIDATION_ERROR", "吊牌限价的三级类目来源不存在、已删除或类型不支持；请先调整关联字段", 400);
    if (source?.visibility === "PRIVATE" && !superAdmin(c) && source.ownerId !== c.actor.id && field.ownerId === c.actor.id)
      fail("FORBIDDEN", "吊牌限价的三级类目来源不可访问，请重新选择来源字段", 403);
    if (field.visibility === "PUBLIC" && source?.visibility === "PRIVATE")
      fail("VALIDATION_ERROR", "公开的吊牌限价字段不能关联私有来源，请先公开三级类目来源字段", 400);
    if (source?.visibility === "PRIVATE" && field.ownerId !== source.ownerId && !superAdmin(c))
      fail("VALIDATION_ERROR", "三级类目来源仍被自动限价字段引用，当前修改会使其不可访问；请先调整关联字段", 400);
  }
}
async function assertUnusedFieldKey(tx:Tx,key:string) {
  const orphan = await one(tx,`SELECT 1 FROM style_selections WHERE extra_fields ? $1 OR
    cell_colors ? $1 OR cell_alignments ? $1 OR cell_vertical_alignments ? $1 OR
    cell_text_colors ? $1 OR cell_number_formats ? $1 LIMIT 1`,key);
  if (orphan) fail("VALIDATION_ERROR","字段标识不可使用，请重新添加字段或选择其他目标字段",400);
}
export async function registerArchiveFields(tx: Tx, _c: Context, fields: SelectionField[], workspace = workspaceKey()) {
  for (const field of fields.filter(field => field.key.startsWith("custom:product:")))
    await rows(tx, `INSERT INTO public.selection_field_registry(workspace_key,table_id,field_key,visibility,definition)
      VALUES($1,$2::bigint,$3,'PUBLIC',$4::jsonb) ON CONFLICT(workspace_key,field_key) DO NOTHING`,
      workspace, workspace === "default" ? null : workspace, field.key, JSON.stringify(definition(field)));
}
/** Resolve the latest display definition of a built-in field in the current workspace. */
async function resolveBuiltinDefinition(tx: Tx, c: Context, workspace: string, key: string): Promise<SelectionField | undefined> {
  const match = (list: unknown): SelectionField | undefined => {
    if (!Array.isArray(list)) return undefined;
    const found = list.find(item => item && typeof item === "object" && (item as Row).key === key);
    if (!found) return undefined;
    const parsed = selectionFieldSchema.safeParse(found);
    return parsed.success ? parsed.data : undefined;
  };
  const sharedLayout = await one(tx, "SELECT preferences FROM public.selection_shared_layouts WHERE workspace_key=$1", workspace);
  const fromSharedLayout = match(sharedLayout?.preferences?.columns);
  if (fromSharedLayout) return fromSharedLayout;
  const sharedFieldRow = await one(tx, "SELECT fields FROM public.selection_shared_fields WHERE workspace_key=$1", workspace);
  const fromSharedFields = match(sharedFieldRow?.fields);
  if (fromSharedFields) return fromSharedFields;
  const personal = await one(tx, "SELECT preferences FROM public.selection_layout_preferences WHERE user_id=$1::bigint AND workspace_key=$2", c.actor.id, workspace);
  const fromPersonal = match(personal?.preferences?.columns);
  if (fromPersonal) return fromPersonal;
  if (workspace === "default") return selectionBaseFields.find(item => item.key === key);
  const table = await one(tx, "SELECT system_key,initial_layout FROM public.project_tables WHERE id=$1::bigint", workspace);
  if (table?.system_key === "PRODUCT_ARCHIVE" && table.initial_layout !== "empty") {
    const productFields = camel(await rows(tx, "SELECT * FROM public.product_fields WHERE active ORDER BY created_at,id"));
    return archiveTableFields(productFields).find(item => item.key === key);
  }
  if (table?.initial_layout === "selection") return selectionBaseFields.find(item => item.key === key);
  return undefined;
}
/** Block withdrawing a field while an active price-limit column depends on it. */
function assertPriceLimitAllowsPrivate(c: Context, key: string, ownerId: string | null, registry: Row[]) {
  const blocked = registry.some(item => {
    if (item.definition?.deleted || !priceLimitField(item.definition) || item.definition?.vipTagPriceLimitConfig?.sourceKey !== key) return false;
    if (item.visibility === "PUBLIC") return true;
    return ownerId ? String(item.owner_id) !== ownerId : String(item.owner_id) !== c.actor.id;
  });
  if (blocked)
    fail("VALIDATION_ERROR", "此字段仍被吊牌限价字段引用，设为私有会使来源不可访问；请先调整关联限价字段的范围、删除或更换来源", 400);
}
/** Definitions and references are filtered together; even a group name can reveal a private field. */
export async function canonicalizeLayout(tx: Tx, c: Context, preferences: SelectionLayout, workspace = workspaceKey()): Promise<SelectionLayout> {
  const registry = await readFieldRegistry(tx, workspace), byKey = new Map(registry.map(row => [row.field_key, row]));
  const visible = (row: Row) => superAdmin(c) || row.visibility === "PUBLIC" || (!!row.owner_id && String(row.owner_id) === c.actor.id);
  let columns = preferences.columns.flatMap<SelectionField>(field => {
    if (!field.key.startsWith("custom:")) {
      const row = byKey.get(field.key);
      if (row && !visible(row)) return [];
      if (row && row.visibility === "PRIVATE") return [{ ...registeredField(row), width: field.width }];
      const { textConfig: _clientLimit, ...value } = definition(field);
      const savedLimit = row?.definition?.textConfig;
      return [{
        ...value,
        ...(savedLimit ? { textConfig: savedLimit } : {}),
        ...(row?.owner_id ? { ownerId: String(row.owner_id) } : {}),
        visibility: "PUBLIC" as const,
        ...(row ? { fieldRevision: row.revision } : {}),
      }];
    }
    const row = byKey.get(field.key);
    return row && visible(row) ? [{ ...registeredField(row), width: field.width }] : [];
  });
  const present = new Set(columns.map(field => field.key));
  for (const row of registry)
    if (visible(row) && !present.has(row.field_key) && (row.field_key.startsWith("custom:") || row.visibility === "PRIVATE"))
      columns.push(registeredField(row));
  // Historical invalid references must never disclose another user's private
  // field key through an otherwise public computed definition.
  columns = columns.flatMap(field => {
    const sourceKey = field.vipTagPriceLimitConfig?.sourceKey;
    if (!sourceKey) return [field];
    const sourceRow = byKey.get(sourceKey);
    const accessible = sourceKey.startsWith("custom:") ? !!sourceRow && visible(sourceRow) : !sourceRow || visible(sourceRow);
    if (accessible) return [field];
    // A dormant config may be kept for switching types back. Its previous
    // source identifier is still private even while the field is ordinary.
    return priceLimitField(field) ? [] : [{ ...field, vipTagPriceLimitConfig: undefined }];
  });
  const keys = new Set(columns.map(field => field.key)), permitted = (key: string) => key.startsWith("custom:") ? keys.has(key) : !byKey.get(key) || visible(byKey.get(key)!);
  const createdTimePermitted = permitted("registrationBatch");
  const columnGroups = preferences.columnGroups.filter(group => group.columnKeys.every(permitted));
  return selectionLayoutSchema.parse({ ...preferences, columns,
    hiddenColumns: preferences.hiddenColumns.filter(permitted), fixedColumns: preferences.fixedColumns.filter(permitted), columnGroups,
    columnGroupId: columnGroups.some(group => group.id === preferences.columnGroupId) ? preferences.columnGroupId : "",
    organization: { groups: preferences.organization.groups.filter(permitted), sorts: preferences.organization.sorts.filter(permitted) },
    columnFilters: Object.fromEntries(Object.entries(preferences.columnFilters).filter(([key]) => permitted(key))),
    columnSort: preferences.columnSort && permitted(preferences.columnSort.key) ? preferences.columnSort : null,
    groupBy: (preferences.groupBy.startsWith("field:") && !permitted(preferences.groupBy.slice(6))) || (preferences.groupBy.startsWith("createdTime:") && !createdTimePermitted) ? "none" : preferences.groupBy,
    sort: (preferences.sort.startsWith("field:") && !permitted(preferences.sort.slice(6))) || (!createdTimePermitted && ["registrationBatch", "createdAt"].includes(preferences.sort)) ? "sortOrder" : preferences.sort,
    migrationConfig: preferences.migrationConfig ? { ...preferences.migrationConfig,
      mappings: preferences.migrationConfig.mappings.filter(mapping=>permitted(mapping.source)),
      ignoredSources: preferences.migrationConfig.ignoredSources.filter(permitted) } : null,
  });
}
async function storeDefinition(tx: Tx, workspace: string, row: Row, field: SelectionField) {
  await assertPersistedTextLimit(tx, field, registeredField(row));
  await rows(tx, `UPDATE public.selection_field_registry SET definition=$3::jsonb,revision=revision+1,updated_at=now()
    WHERE workspace_key=$1 AND field_key=$2`, workspace, row.field_key, JSON.stringify(definition(field)));
  if (row.visibility === "PUBLIC") await updatePublishedField(tx, workspace, { ...field, ownerId: row.owner_id ? String(row.owner_id) : undefined, visibility: "PUBLIC", fieldRevision: row.revision + 1 });
}
/** Register new fields as private regardless of client-supplied ownership or scope. */
export async function reconcilePersonalFields(tx: Tx, c: Context, preferences: SelectionLayout): Promise<SelectionLayout> {
  const workspace = workspaceKey(), rowsBefore = await readFieldRegistry(tx, workspace), registry = new Map(rowsBefore.map(row => [row.field_key, row]));
  validatePriceLimitSources(c, preferences.columns, rowsBefore);
  for (const field of preferences.columns.filter(field => field.key.startsWith("custom:"))) {
    const row = registry.get(field.key);
    if (!row) {
      if (!/^custom:[a-zA-Z0-9:-]+$/.test(field.key) || field.key.startsWith("custom:product:")) fail("VALIDATION_ERROR", "新增字段标识无效", 400);
      // Unknown historical values have no trustworthy owner. Creating a field
      // with their key must not silently assign those values to the requester.
      await assertUnusedFieldKey(tx,field.key);
      await rows(tx, `INSERT INTO public.selection_field_registry(workspace_key,table_id,field_key,owner_id,visibility,definition)
        VALUES($1,$2::bigint,$3,$4::bigint,'PRIVATE',$5::jsonb)`, workspace, workspace === "default" ? null : workspace, field.key, c.actor.id, JSON.stringify(definition(field)));
      await audit(tx, c, "CREATE", "selection-field", null, null, { fieldKey:field.key, label: field.label, visibility: "PRIVATE" });
    } else if ((superAdmin(c) || (!!row.owner_id && String(row.owner_id) === c.actor.id)) && semantic(field) !== semantic(registeredField(row))) {
      if (field.fieldRevision !== row.revision) fail("CONFLICT", "字段已被更新，请重新读取后编辑", 409);
      await storeDefinition(tx, workspace, row, field);
    }
  }
  for (const field of preferences.columns.filter(field => !field.key.startsWith("custom:"))) {
    const row = registry.get(field.key);
    if (!row || row.visibility !== "PRIVATE") continue;
    if ((superAdmin(c) || (!!row.owner_id && String(row.owner_id) === c.actor.id)) && semantic(field) !== semantic(registeredField(row))) {
      if (field.fieldRevision !== row.revision) fail("CONFLICT", "字段已被更新，请重新读取后编辑", 409);
      await storeDefinition(tx, workspace, row, field);
    }
  }
  return canonicalizeLayout(tx, c, preferences, workspace);
}
export async function validateSharedFieldChanges(tx: Tx, c: Context, fields: SelectionField[]) {
  const workspace = workspaceKey(), registryBefore = new Map((await readFieldRegistry(tx, workspace)).map(row => [row.field_key, row]));
  for (const field of fields.filter(field => !field.key.startsWith("custom:"))) {
    const row = registryBefore.get(field.key);
    if (row?.visibility === "PRIVATE") fail("FORBIDDEN", "私有字段不能写入公开布局", 403);
  }
  await reconcileBuiltinTextFields(tx, fields);
  const registry = new Map((await readFieldRegistry(tx, workspace)).map(row => [row.field_key, row]));
  validatePriceLimitSources(c, fields, [...registry.values()], true);
  for (const field of fields.filter(field => field.key.startsWith("custom:"))) {
    const row = registry.get(field.key);
    if (!row || row.visibility !== "PUBLIC") fail("FORBIDDEN", "私有字段不能写入公开布局", 403);
    if (semantic(field) === semantic(registeredField(row))) continue;
    if (row.owner_id && String(row.owner_id) !== c.actor.id && !superAdmin(c)) fail("FORBIDDEN", "仅创建者或超级管理员可以修改此字段设置", 403);
    if (!row.owner_id && !c.actor.permissions.includes("selection.manage")) fail("FORBIDDEN", "没有修改公共字段的权限", 403);
    if (field.fieldRevision !== row.revision) fail("CONFLICT", "字段已被更新，请重新读取后编辑", 409);
    await storeDefinition(tx, workspace, row, field);
  }
}
/** Built-in limits are shared rules; no personal layout or forged owner can change them. */
export async function reconcileBuiltinTextFields(tx: Tx, fields: SelectionField[], workspace = workspaceKey(), onlyNew = false) {
  const registry = new Map((await readFieldRegistry(tx, workspace)).map(row => [row.field_key, row]));
  for (const field of fields.filter(field => !field.key.startsWith("custom:"))) {
    const row = registry.get(field.key);
    if (row?.visibility === "PRIVATE") continue;
    if (onlyNew && row) continue;
    if (!field.textConfig && !row) continue;
    if (!selectionFields.includes(field.key)) fail("VALIDATION_ERROR", "文本限制字段无效，请重新读取表格", 400);
    const previous = row ? registeredField(row) : undefined;
    await assertPersistedTextLimit(tx, field, previous);
    // The whole snapshot records effective type for validation while its label,
    // width and other display settings keep using the existing shared layout.
    if (row) {
      if (semantic(field) !== semantic(previous!))
        await rows(tx, "UPDATE public.selection_field_registry SET definition=$3::jsonb,revision=revision+1,updated_at=now() WHERE workspace_key=$1 AND field_key=$2", workspace, field.key, JSON.stringify(definition(field)));
    } else {
      await rows(tx, `INSERT INTO public.selection_field_registry(workspace_key,table_id,field_key,visibility,definition)
        VALUES($1,$2::bigint,$3,'PUBLIC',$4::jsonb)`, workspace, workspace === "default" ? null : workspace, field.key, JSON.stringify(definition(field)));
    }
  }
}
async function updatePublishedField(tx: Tx, workspace: string, field: SelectionField) {
  const before = await one(tx, "SELECT fields FROM public.selection_shared_fields WHERE workspace_key=$1 FOR UPDATE", workspace);
  const previous = selectionLayoutSchema.parse({ columns: before?.fields || [] }).columns;
  const fields = previous.filter(item => item.key !== field.key);
  if (field.visibility === "PUBLIC") fields.push(field);
  await rows(tx, `INSERT INTO public.selection_shared_fields(workspace_key,table_id,fields) VALUES($1,$2::bigint,$3::jsonb)
    ON CONFLICT(workspace_key) DO UPDATE SET fields=EXCLUDED.fields,revision=selection_shared_fields.revision+1,updated_at=now()`, workspace, workspace === "default" ? null : workspace, JSON.stringify(fields));
  const layout = await one(tx, "SELECT preferences FROM public.selection_shared_layouts WHERE workspace_key=$1 FOR UPDATE", workspace);
  if (!layout) return;
  const preferences = selectionLayoutSchema.parse(layout.preferences), index = preferences.columns.findIndex(item => item.key === field.key);
  if (field.visibility === "PUBLIC") {
    if (index < 0) preferences.columns.push(field);
    else preferences.columns[index] = { ...field, width: preferences.columns[index].width };
  } else preferences.columns = preferences.columns.filter(item => item.key !== field.key);
  // Private group names and all their references must disappear from the public template.
  preferences.columnGroups = preferences.columnGroups.filter(group => !group.columnKeys.includes(field.key) || field.visibility === "PUBLIC");
  const projected = projectSelectionSharedLayout(preferences);
  await rows(tx, "UPDATE public.selection_shared_layouts SET preferences=$2::jsonb,revision=revision+1,updated_at=now() WHERE workspace_key=$1", workspace, JSON.stringify(projected));
}
export async function setFieldVisibility(c: Context, key: string, input: unknown) {
  const body = parse(z.object({ public: z.boolean(), revision: z.number().int().min(0) }).strict(), input), workspace = workspaceKey();
  return command(c, "selection.field-visibility", { key, ...body }, async tx => {
    await rows(tx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text", `selection-layout-shared:${workspace}`);
    const row = await one(tx, "SELECT * FROM public.selection_field_registry WHERE workspace_key=$1 AND field_key=$2 FOR UPDATE", workspace, key);
    const builtin = !key.startsWith("custom:") && selectionFields.includes(key);
    const visibility = body.public ? "PUBLIC" : "PRIVATE";
    if (!row) {
      if (!builtin || !superAdmin(c)) fail("FORBIDDEN", "仅创建者或超级管理员可以管理字段公开范围", 403);
      if (body.revision !== 0) fail("CONFLICT", "字段已被更新，请重新读取", 409);
      const currentDefinition = await resolveBuiltinDefinition(tx, c, workspace, key);
      if (!currentDefinition || currentDefinition.deleted) fail("NOT_FOUND", "字段不存在或已删除，请重新读取", 404);
      if (visibility === "PUBLIC") return selectionFieldSchema.parse({ ...definition(currentDefinition), visibility: "PUBLIC" });
      assertPriceLimitAllowsPrivate(c, key, null, await readFieldRegistry(tx, workspace));
      const inserted = await one(tx, `INSERT INTO public.selection_field_registry(workspace_key,table_id,field_key,owner_id,visibility,definition)
        VALUES($1,$2::bigint,$3,NULL,$4,$5::jsonb) RETURNING *`, workspace, workspace === "default" ? null : workspace, key, visibility, JSON.stringify(definition(currentDefinition)));
      const field = registeredField(inserted!);
      await updatePublishedField(tx, workspace, field);
      await audit(tx, c, "VISIBILITY", "selection-field", null, { fieldKey: key, visibility: "PUBLIC" }, { fieldKey: key, visibility });
      return field;
    }
    if ((!row.owner_id || String(row.owner_id) !== c.actor.id) && !superAdmin(c)) fail("FORBIDDEN", "仅创建者或超级管理员可以管理字段公开范围", 403);
    if (row.revision !== body.revision) fail("CONFLICT", "字段已被更新，请重新读取", 409);
    if (row.visibility === visibility) return registeredField(row);
    const registry = await readFieldRegistry(tx, workspace);
    let nextDefinition: SelectionField | undefined;
    if (visibility === "PRIVATE") {
      assertPriceLimitAllowsPrivate(c, key, row.owner_id ? String(row.owner_id) : null, registry);
      if (builtin && row.visibility === "PUBLIC") {
        const latest = await resolveBuiltinDefinition(tx, c, workspace, key);
        if (latest) {
          const savedLimit = row.definition?.textConfig;
          nextDefinition = definition({ ...latest, ...(savedLimit ? { textConfig: savedLimit } : {}) });
        }
      }
    }
    if (visibility === "PUBLIC")
      validatePriceLimitSources(c, [{ ...registeredField(row), visibility }], registry.map(item => item.field_key === key ? { ...item, visibility } : item));
    const after = nextDefinition
      ? await one(tx, "UPDATE public.selection_field_registry SET visibility=$3,definition=$4::jsonb,revision=revision+1,updated_at=now() WHERE workspace_key=$1 AND field_key=$2 RETURNING *", workspace, key, visibility, JSON.stringify(nextDefinition))
      : await one(tx, "UPDATE public.selection_field_registry SET visibility=$3,revision=revision+1,updated_at=now() WHERE workspace_key=$1 AND field_key=$2 RETURNING *", workspace, key, visibility);
    const field = registeredField(after!);
    await updatePublishedField(tx, workspace, field);
    await audit(tx, c, "VISIBILITY", "selection-field", null, { fieldKey: key, visibility: row.visibility }, { fieldKey: key, visibility });
    return field;
  });
}
/** Called only for a validated transfer, in the destination transaction before row writes. */
export async function registerTransferredFields(tx: Tx, c: Context, workspace: string, fields: SelectionField[]) {
  await rows(tx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text", `selection-layout-shared:${workspace}`);
  await reconcileBuiltinTextFields(tx, fields, workspace, true);
  validatePriceLimitSources(c, fields, await readFieldRegistry(tx, workspace), true);
  for (const field of fields.filter(field => field.key.startsWith("custom:"))) {
    const row = await one(tx, "SELECT * FROM public.selection_field_registry WHERE workspace_key=$1 AND field_key=$2 FOR UPDATE", workspace, field.key);
    if (!row) {
      await assertUnusedFieldKey(tx,field.key);
      const visibility = field.visibility === "PRIVATE" ? "PRIVATE" : "PUBLIC";
      const saved = await one(tx, `INSERT INTO public.selection_field_registry(workspace_key,table_id,field_key,owner_id,visibility,definition)
        VALUES($1,$2::bigint,$3,$4::bigint,$5,$6::jsonb) RETURNING *`, workspace, workspace === "default" ? null : workspace, field.key, c.actor.id, visibility, JSON.stringify(definition(field)));
      if (visibility === "PUBLIC") await updatePublishedField(tx, workspace, registeredField(saved!));
    } else if (semantic(field) !== semantic(registeredField(row))) {
      if (row.owner_id && String(row.owner_id) !== c.actor.id && !superAdmin(c)) fail("FORBIDDEN", "目标字段选项只能由创建者或超级管理员修改", 403);
      await storeDefinition(tx, workspace, row, field);
    }
  }
  for (const field of fields.filter(field => !field.key.startsWith("custom:") && field.visibility === "PRIVATE")) {
    if (!selectionFields.includes(field.key)) continue;
    const row = await one(tx, "SELECT * FROM public.selection_field_registry WHERE workspace_key=$1 AND field_key=$2 FOR UPDATE", workspace, field.key);
    if (!row) {
      await rows(tx, `INSERT INTO public.selection_field_registry(workspace_key,table_id,field_key,owner_id,visibility,definition)
        VALUES($1,$2::bigint,$3,NULL,'PRIVATE',$4::jsonb)`, workspace, workspace === "default" ? null : workspace, field.key, JSON.stringify(definition(field)));
    }
  }
}
