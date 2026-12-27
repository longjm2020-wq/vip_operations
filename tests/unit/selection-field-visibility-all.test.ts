import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";
import type { Row, Tx } from "../../packages/database/src/index.js";
import { selectionLayoutSchema, type SelectionField } from "../../packages/contracts/src/selection-layout.js";
import { defaultProtection } from "../../packages/contracts/src/selection-protection.js";
import { defaultVipTagPriceLimitConfig } from "../../packages/contracts/src/selection-vip-tag-price-limit.js";
import { archiveChoiceColumns } from "../../packages/contracts/src/product-archive-table.js";
import { pruneSelectionLayoutDraft } from "../../apps/web/src/selection-layout-storage.js";
import { selectionLayoutHistorySecurityChanged } from "../../apps/web/src/selection-layout-history.js";

const fixture = vi.hoisted(() => ({
  registry: [] as Row[],
  sharedFields: [] as Row[],
  sharedLayout: null as Row | null,
  personalLayouts: [] as Row[],
  projectTables: [] as Row[],
  productFields: [] as Row[],
  settings: null as Row | null,
  writes: [] as string[],
}));

vi.mock("../../packages/database/src/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/database/src/index.js")>();
  const query = async (sql: string, values: unknown[]) => {
    if (sql.includes("pg_advisory_xact_lock") || sql.includes("FROM idempotency_records")) return [];
    if (sql.includes("FROM style_selection_protection")) {
      return [{ settings: fixture.settings || defaultProtection, revision: 1 }];
    }
    if (sql.includes("FROM public.selection_field_registry")) {
      return structuredClone(
        fixture.registry.filter(
          (row) =>
            row.workspace_key === values[0] &&
            (!sql.includes("field_key=$2") || row.field_key === values[1]),
        ),
      );
    }
    if (sql.includes("FROM public.selection_shared_fields")) {
      const found = fixture.sharedFields.find((row) => row.workspace_key === values[0]);
      return found ? [structuredClone(found)] : [];
    }
    if (sql.includes("FROM public.selection_shared_layouts")) {
      return fixture.sharedLayout && fixture.sharedLayout.workspace_key === values[0]
        ? [structuredClone(fixture.sharedLayout)]
        : [];
    }
    if (sql.includes("FROM public.selection_layout_preferences")) {
      return structuredClone(
        fixture.personalLayouts.filter(
          (row) => row.user_id === values[0] && row.workspace_key === values[1],
        ),
      );
    }
    if (sql.includes("FROM public.project_tables")) {
      return structuredClone(fixture.projectTables.filter((row) => String(row.id) === String(values[0])));
    }
    if (sql.includes("FROM public.product_fields")) {
      return structuredClone(fixture.productFields);
    }
    if (sql.startsWith("INSERT INTO public.selection_field_registry")) {
      const row = {
        workspace_key: values[0],
        table_id: values[1],
        field_key: values[2],
        owner_id: null as string | null,
        visibility: String(values[3]),
        definition: JSON.parse(String(values[4])),
        revision: 1,
      };
      fixture.registry.push(row);
      fixture.writes.push(`insert:${row.field_key}:${row.visibility}`);
      return [structuredClone(row)];
    }
    if (sql.startsWith("UPDATE public.selection_field_registry")) {
      const row = fixture.registry.find(
        (item) => item.workspace_key === values[0] && item.field_key === values[1],
      )!;
      if (sql.includes("SET visibility")) {
        row.visibility = String(values[2]);
        if (sql.includes("definition=")) {
          row.definition = JSON.parse(String(values[3]));
        }
      } else {
        row.definition = JSON.parse(String(values[2]));
      }
      row.revision++;
      fixture.writes.push(`update:${row.field_key}:${row.visibility}`);
      return [structuredClone(row)];
    }
    if (sql.startsWith("INSERT INTO public.selection_shared_fields")) {
      const fields = JSON.parse(String(values[2]));
      const existing = fixture.sharedFields.find((row) => row.workspace_key === values[0]);
      if (existing) {
        existing.fields = fields;
        existing.revision++;
      } else {
        fixture.sharedFields.push({ workspace_key: values[0], table_id: values[1], fields, revision: 1 });
      }
      return [{ revision: 1 }];
    }
    if (sql.startsWith("UPDATE public.selection_shared_layouts")) {
      if (fixture.sharedLayout && fixture.sharedLayout.workspace_key === values[0]) {
        fixture.sharedLayout.preferences = JSON.parse(String(values[1]));
        fixture.sharedLayout.revision++;
      }
      return [{ revision: 1 }];
    }
    if (sql.startsWith("SELECT 1 FROM style_selections")) return [];
    if (sql.startsWith("INSERT INTO audit_logs") || sql.startsWith("INSERT INTO idempotency_records")) {
      return [{ id: "1" }];
    }
    throw new Error(`Unexpected all-field-visibility fixture query: ${sql}`);
  };
  const tx = { $queryRawUnsafe: (sql: string, ...values: unknown[]) => query(sql, values) } as unknown as Tx;
  return {
    ...original,
    db: {
      $queryRawUnsafe: (sql: string, ...values: unknown[]) => query(sql, values),
      $transaction: async <T>(work: (tx: Tx) => Promise<T>) => {
        const snapshot = structuredClone(fixture);
        try {
          return await work(tx);
        } catch (error) {
          Object.assign(fixture, snapshot);
          throw error;
        }
      },
    },
  };
});

import { db } from "../../packages/database/src/index.js";
import {
  canonicalizeLayout,
  setFieldVisibility,
} from "../../apps/api/src/modules/style-selections/field-registry.js";
import {
  assertWrite,
  policy,
  project,
} from "../../apps/api/src/modules/style-selections/protection.js";

const superAdmin: Context = {
  actor: {
    id: "1",
    username: "root",
    displayName: "超级管理员",
    permissions: ["selection.read", "selection.manage"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: "req-super",
  key: "key-super",
};
const editor: Context = {
  actor: {
    id: "2",
    username: "editor",
    displayName: "编辑员",
    permissions: ["selection.read", "selection.manage"],
    roleCodes: [],
  },
  requestId: "req-editor",
  key: "key-editor",
};
const ordinaryAdmin: Context = {
  actor: {
    id: "3",
    username: "admin",
    displayName: "普通管理员",
    permissions: ["selection.read", "selection.manage"],
    roleCodes: ["ADMIN"],
  },
  requestId: "req-admin",
  key: "key-admin",
};

const supplierField: SelectionField = {
  key: "supplierCode",
  label: "供应商编码",
  width: 120,
  type: "text",
};
const createdField: SelectionField = {
  key: "registrationBatch",
  label: "创建时间",
  width: 140,
  type: "createdTime",
  timeDisplay: "datetime",
};

beforeEach(() => {
  fixture.registry = [];
  fixture.sharedFields = [{ workspace_key: "default", table_id: null, fields: [supplierField], revision: 1 }];
  fixture.sharedLayout = {
    workspace_key: "default",
    table_id: null,
    preferences: selectionLayoutSchema.parse({
      columns: [createdField, supplierField, { key: "xutiStyleNo", label: "序缇款号", width: 120, type: "text" }],
      columnGroups: [{ id: "g1", name: "基础", columnKeys: ["supplierCode"] }],
      fixedColumns: ["supplierCode"],
    }),
    revision: 1,
  };
  fixture.personalLayouts = [];
  fixture.projectTables = [];
  fixture.productFields = [];
  fixture.settings = null;
  fixture.writes = [];
});

describe("all-field public/private visibility toggle", () => {
  it("allows SUPER_ADMIN to withdraw an unregistered built-in field with revision 0 and rejects stale revisions", async () => {
    const withdrawn = await setFieldVisibility({ ...superAdmin, key: "hide-supplier" }, "supplierCode", {
      public: false,
      revision: 0,
    });
    expect(withdrawn).toMatchObject({ key: "supplierCode", visibility: "PRIVATE", fieldRevision: 1 });
    expect(withdrawn.ownerId).toBeUndefined();
    expect(fixture.registry[0]).toMatchObject({
      field_key: "supplierCode",
      owner_id: null,
      visibility: "PRIVATE",
      revision: 1,
    });
    expect(fixture.sharedFields[0].fields).toEqual([]);
    expect(fixture.sharedLayout!.preferences.columns.some((c: SelectionField) => c.key === "supplierCode")).toBe(false);
    expect(fixture.sharedLayout!.preferences.columnGroups).toEqual([]);

    await expect(
      setFieldVisibility({ ...superAdmin, key: "stale-supplier" }, "supplierCode", {
        public: true,
        revision: 0,
      }),
    ).rejects.toMatchObject({ status: 409, response: { error: { code: "CONFLICT" } } });

    const republished = await setFieldVisibility({ ...superAdmin, key: "show-supplier" }, "supplierCode", {
      public: true,
      revision: 1,
    });
    expect(republished).toMatchObject({ key: "supplierCode", visibility: "PUBLIC", fieldRevision: 2 });
  });

  it("blocks non-SUPER_ADMIN accounts from toggling unowned built-in or product archive bridge fields", async () => {
    fixture.registry = [
      {
        workspace_key: "default",
        field_key: "custom:product:brandId",
        owner_id: null,
        visibility: "PUBLIC",
        definition: { key: "custom:product:brandId", label: "品牌", width: 100, custom: true, type: "text" },
        revision: 1,
      },
    ];
    for (const actor of [editor, ordinaryAdmin]) {
      await expect(
        setFieldVisibility({ ...actor, key: `${actor.actor.id}-builtin` }, "supplierCode", { public: false, revision: 0 }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        setFieldVisibility({ ...actor, key: `${actor.actor.id}-product` }, "custom:product:brandId", { public: false, revision: 1 }),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(fixture.writes).toEqual([]);
  });

  it("removes private built-in fields and references for ordinary users while keeping them for SUPER_ADMIN", async () => {
    fixture.registry = [
      {
        workspace_key: "default",
        field_key: "supplierCode",
        owner_id: null,
        visibility: "PRIVATE",
        definition: supplierField,
        revision: 1,
      },
    ];
    const personal = selectionLayoutSchema.parse({
      columns: [supplierField, { key: "xutiStyleNo", label: "序缇款号", width: 120, type: "text" }],
      hiddenColumns: ["supplierCode"],
      fixedColumns: ["supplierCode"],
      columnGroups: [{ id: "sup", name: "供应商", columnKeys: ["supplierCode"] }],
      columnGroupId: "sup",
      organization: { groups: ["supplierCode"], sorts: ["supplierCode"] },
      columnFilters: { supplierCode: { mode: "contains", value: "S" } },
      columnSort: { key: "supplierCode", direction: "asc" },
      groupBy: "field:supplierCode",
      sort: "field:supplierCode",
    });

    const hiddenLayout = await canonicalizeLayout(db, editor, personal);
    expect(hiddenLayout.columns.map((c) => c.key)).toEqual(["xutiStyleNo"]);
    expect(hiddenLayout.hiddenColumns).toEqual([]);
    expect(hiddenLayout.fixedColumns).toEqual([]);
    expect(hiddenLayout.columnGroups).toEqual([]);
    expect(hiddenLayout.columnGroupId).toBe("");
    expect(hiddenLayout.organization).toEqual({ groups: [], sorts: [] });
    expect(hiddenLayout.columnFilters).toEqual({});
    expect(hiddenLayout.columnSort).toBeNull();
    expect(hiddenLayout.groupBy).toBe("none");
    expect(hiddenLayout.sort).toBe("sortOrder");

    const superLayout = await canonicalizeLayout(db, superAdmin, selectionLayoutSchema.parse({ columns: [] }));
    expect(superLayout.columns).toMatchObject([{ key: "supplierCode", visibility: "PRIVATE", fieldRevision: 1 }]);
  });

  it("clears created-time group/sort and skips re-adding registrationBatch when it is private", async () => {
    fixture.registry = [
      {
        workspace_key: "default",
        field_key: "registrationBatch",
        owner_id: null,
        visibility: "PRIVATE",
        definition: createdField,
        revision: 1,
      },
    ];
    const personal = selectionLayoutSchema.parse({
      columns: [createdField, { key: "xutiStyleNo", label: "序缇款号", width: 120, type: "text" }],
      groupBy: "createdTime:day",
      sort: "registrationBatch",
    });
    const editorLayout = await canonicalizeLayout(db, editor, personal);
    expect(editorLayout.columns.map((c) => c.key)).toEqual(["xutiStyleNo"]);
    expect(editorLayout.groupBy).toBe("none");
    expect(editorLayout.sort).toBe("sortOrder");

    const preserved = archiveChoiceColumns(
      [{ key: "xutiStyleNo", label: "序缇款号", width: 120, type: "text" }],
      [createdField, { key: "xutiStyleNo", label: "序缇款号", width: 120, type: "text" }],
      { skipCreatedTime: true },
    );
    expect(preserved.some((c) => c.key === "registrationBatch")).toBe(false);
  });

  it("redacts private built-in values on read and allows creating blank rows while blocking explicit writes", async () => {
    fixture.registry = [
      {
        workspace_key: "default",
        field_key: "supplierCode",
        owner_id: null,
        visibility: "PRIVATE",
        definition: supplierField,
        revision: 1,
      },
    ];
    const current = await policy(db);
    const rawRow = {
      id: "10",
      created_by: "2",
      xuti_style_no: "ST-1",
      supplier_code: "SECRET-SUP",
      cell_colors: { supplierCode: "BLUE", xutiStyleNo: "GREEN" },
    };
    const projectedForEditor = project(current, editor.actor, rawRow);
    expect(Object.hasOwn(projectedForEditor, "supplierCode")).toBe(false);
    expect(projectedForEditor.cellColors?.supplierCode).toBeUndefined();
    expect(projectedForEditor.cellAccess.supplierCode).toBeUndefined();
    expect(projectedForEditor.xutiStyleNo).toBe("ST-1");

    const projectedForSuper = project(current, superAdmin.actor, rawRow);
    expect(projectedForSuper.supplierCode).toBe("SECRET-SUP");

    await expect(assertWrite(db, editor, null, { xutiStyleNo: "NEW-1" }, current)).resolves.toBeTruthy();
    await expect(assertWrite(db, editor, null, { supplierCode: "FORGED" }, current)).rejects.toMatchObject({
      status: 403,
      response: { error: { code: "REGION_FORBIDDEN" } },
    });
  });

  it("blocks withdrawing a built-in or product source field referenced by an active public price-limit column", async () => {
    fixture.registry = [
      {
        workspace_key: "default",
        field_key: "material",
        owner_id: null,
        visibility: "PUBLIC",
        definition: { key: "material", label: "成分", width: 120, type: "text" },
        revision: 1,
      },
      {
        workspace_key: "default",
        field_key: "custom:limit",
        owner_id: "2",
        visibility: "PUBLIC",
        definition: {
          key: "custom:limit",
          label: "吊牌限价",
          custom: true,
          type: "vipTagPriceLimit",
          width: 120,
          vipTagPriceLimitConfig: defaultVipTagPriceLimitConfig("material"),
        },
        revision: 1,
      },
    ];
    await expect(
      setFieldVisibility({ ...superAdmin, key: "hide-material" }, "material", { public: false, revision: 1 }),
    ).rejects.toMatchObject({ status: 400, response: { error: { code: "VALIDATION_ERROR" } } });

    fixture.registry.push({
      workspace_key: "default",
      field_key: "custom:product:categoryId",
      owner_id: null,
      visibility: "PUBLIC",
      definition: { key: "custom:product:categoryId", label: "三级分类", width: 120, custom: true, type: "text" },
      revision: 1,
    });
    fixture.registry[1].definition.vipTagPriceLimitConfig = defaultVipTagPriceLimitConfig("custom:product:categoryId");
    await expect(
      setFieldVisibility({ ...superAdmin, key: "hide-cat" }, "custom:product:categoryId", { public: false, revision: 1 }),
    ).rejects.toMatchObject({ status: 400, response: { error: { code: "VALIDATION_ERROR" } } });
  });

  it("prunes revoked unowned fields in client drafts and detects history security changes", () => {
    const local = selectionLayoutSchema.parse({
      columns: [
        { key: "xutiStyleNo", label: "序缇款号", width: 120, type: "text" },
        { key: "supplierCode", label: "供应商编码", width: 120, type: "text", visibility: "PUBLIC" },
      ],
      fixedColumns: ["supplierCode"],
    });
    const remote = selectionLayoutSchema.parse({
      columns: [{ key: "xutiStyleNo", label: "序缇款号", width: 120, type: "text" }],
    });
    const prunedEditor = pruneSelectionLayoutDraft(local, remote, "2", false);
    expect(prunedEditor.columns.map((c) => c.key)).toEqual(["xutiStyleNo"]);
    expect(prunedEditor.fixedColumns).toEqual([]);
    expect(selectionLayoutHistorySecurityChanged(local, remote)).toBe(true);

    const privateLocal = selectionLayoutSchema.parse({
      columns: [{ key: "supplierCode", label: "供应商编码", width: 120, type: "text", visibility: "PRIVATE" }],
    });
    expect(pruneSelectionLayoutDraft(privateLocal, privateLocal, "2", false).columns).toEqual([]);
    expect(pruneSelectionLayoutDraft(privateLocal, privateLocal, "1", true).columns).toHaveLength(1);
  });
});
