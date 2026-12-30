import { afterEach, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import {
  parseJushuitanExport,
  mergeJstExports,
  jstTargetIndex,
  jstStyleQueryGroups,
  assertJstStyleScope,
  type JstTarget,
} from "../../apps/api/src/integrations/jushuitan/export-file.js";
import {
  decryptJstState,
  encryptJstState,
  jstOnlyState,
} from "../../apps/worker/src/jushuitan-browser-state.js";
import {
  isJushuitanOrigin,
  isJushuitanLoginFrame,
} from "../../packages/contracts/src/jushuitan-inventory.js";
const headers = [
  "商品编码",
  "其它属性5",
  "颜色及规格",
  "实际库存数",
  "订单占有数",
  "销退仓库存",
  "进货仓库存",
  "采购在途数",
  "调拨在途数",
  "可用数",
  "虚拟库存数",
];
function file(data: unknown[][], change?: (s: XLSX.WorkSheet) => void) {
  const s = XLSX.utils.aoa_to_sheet([headers, ...data]);
  change?.(s);
  const b = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(b, s, "库存");
  return XLSX.write(b, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
const target: JstTarget = {
  sku_code: "0000123456789012345678",
  barcode: null,
  color_name: "粉色",
  size_name: "L",
};
const row = (code = target.sku_code, mapped = "", qty = 5) => [
  code,
  mapped,
  "粉色;L",
  qty,
  0,
  0,
  0,
  0,
  0,
  qty,
  12,
];

// Real ERP exports use ZIP64 entry sizes even for small sheets.
function zip64Entries(bytes: Buffer, oversized = false) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const start = bytes.readUInt32LE(end + 16),
    count = bytes.readUInt16LE(end + 10),
    entries: Buffer[] = [];
  let at = start;
  for (let i = 0; i < count; i++) {
    const name = bytes.readUInt16LE(at + 28),
      extra = bytes.readUInt16LE(at + 30),
      comment = bytes.readUInt16LE(at + 32);
    const head = Buffer.from(bytes.subarray(at, at + 46 + name + extra));
    const field = Buffer.alloc(12);
    field.writeUInt16LE(1, 0);
    field.writeUInt16LE(8, 2);
    field.writeBigUInt64LE(
      BigInt(oversized ? 200 * 1024 * 1024 : bytes.readUInt32LE(at + 24)),
      4,
    );
    head.writeUInt32LE(0xffffffff, 24);
    head.writeUInt16LE(extra + 12, 30);
    entries.push(
      head,
      field,
      bytes.subarray(at + 46 + name + extra, at + 46 + name + extra + comment),
    );
    at += 46 + name + extra + comment;
  }
  const directory = Buffer.concat(entries),
    footer = Buffer.from(bytes.subarray(end));
  footer.writeUInt32LE(directory.length, 12);
  return Buffer.concat([bytes.subarray(0, start), directory, footer]);
}
afterEach(() => vi.unstubAllEnvs());
it("allows only embedded official QR login endpoints and never stores their sessions", () => {
  const parent = "https://www.erp321.com/login.aspx";
  expect(
    isJushuitanLoginFrame(
      "https://open.weixin.qq.com/connect/qrconnect",
      parent,
    ),
  ).toBe(true);
  expect(
    isJushuitanLoginFrame("https://login.dingtalk.com/oauth2/auth", parent),
  ).toBe(true);
  expect(
    isJushuitanLoginFrame(
      "https://oapi.dingtalk.com/connect/oauth2/sns_authorize",
      parent,
    ),
  ).toBe(true);
  for (const url of [
    "http://open.weixin.qq.com/connect/qrconnect",
    "https://open.weixin.qq.com.attacker.test/connect/qrconnect",
    "https://open.weixin.qq.com:444/connect/qrconnect",
    "https://open.weixin.qq.com/unrelated",
  ])
    expect(isJushuitanLoginFrame(url, parent)).toBe(false);
  expect(
    isJushuitanLoginFrame("https://open.weixin.qq.com/connect/qrconnect", ""),
  ).toBe(false);
  expect(
    isJushuitanLoginFrame(
      "https://open.weixin.qq.com/connect/qrconnect",
      "https://attacker.test",
    ),
  ).toBe(false);
  expect(
    jstOnlyState({
      cookies: [
        {
          name: "qr",
          value: "not-retained",
          domain: "open.weixin.qq.com",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
        },
      ],
      origins: [],
      sessionStorage: [],
    }).cookies,
  ).toHaveLength(0);
});
it("reads exact integer quantities from decimal text and grouped numbers without rounding", () => {
  const r = row();
  r[3] = "1,234.0000";
  r[4] = "+10.00";
  r[5] = "-1.000";
  expect(parseJushuitanExport(file([r]), 1).records[0]).toMatchObject({
    physical_qty: 1234,
    reserved_qty: 10,
    return_qty: -1,
  });
  for (const invalid of [
    "1.5",
    "1,23",
    "",
    "9007199254740992.0",
    "1e2",
    "--",
  ]) {
    const bad = row();
    bad[3] = invalid;
    expect(() => parseJushuitanExport(file([bad]), 1)).toThrow(/实际库存数/);
  }
  expect(() =>
    parseJushuitanExport(
      file([row()], (sheet) => {
        sheet.D2 = { t: "e", v: 0 };
      }),
      1,
    ),
  ).toThrow(/错误单元格/);
});

it("keeps long identifiers, ignores removed availability column, and safely parses optional virtual stock", () => {
  const r = row();
  r[9] = -1;
  const parsed = parseJushuitanExport(file([r]), 1).records[0];
  expect(parsed).toMatchObject({
    sku_code: target.sku_code,
    physical_qty: 5,
    virtual_qty: 12,
  });
  expect(parsed).not.toHaveProperty("available_qty");
  // 缺少「可用数」与「虚拟库存数」列时向后兼容，virtual_qty 保持 null
  expect(
    parseJushuitanExport(
      file([r], (sheet) => {
        delete sheet.J1;
        delete sheet.K1;
      }),
      1,
    ).records[0],
  ).toMatchObject({
    sku_code: target.sku_code,
    physical_qty: 5,
    virtual_qty: null,
  });
  // 「可用数」仍被完全忽略，即使报错也不阻断；「虚拟库存数」留空保持 null，公式或错误单元格则明确报错
  expect(
    parseJushuitanExport(
      file([r], (sheet) => {
        sheet.J2 = { t: "e", v: 0 };
        sheet.K2 = { t: "s", v: "" };
      }),
      1,
    ).records[0],
  ).toMatchObject({
    sku_code: target.sku_code,
    physical_qty: 5,
    virtual_qty: null,
  });
  const neg = row();
  neg[10] = -3;
  expect(parseJushuitanExport(file([neg]), 1).records[0].virtual_qty).toBe(-3);
  expect(
    mergeJstExports(
      [
        parseJushuitanExport(file([r]), 1),
        parseJushuitanExport(file([row("alias-v", target.sku_code, 3)]), 1),
      ],
      [target],
    ).records[0].virtual_qty,
  ).toBe(24);
  expect(() =>
    parseJushuitanExport(
      file([r], (sheet) => {
        sheet.K2 = { t: "n", f: "1/0", v: 0 };
      }),
      1,
    ),
  ).toThrow(/虚拟库存数含公式/);
  expect(() =>
    parseJushuitanExport(
      file([r], (sheet) => {
        sheet.K2 = { t: "e", v: 0 };
      }),
      1,
    ),
  ).toThrow(/虚拟库存数为错误单元格/);
});
it("preserves an entirely blank quantity block as unknown through matching and summation", () => {
  const blank = row().map((value, index) => (index < 3 ? value : null));
  const unknown = parseJushuitanExport(file([blank]), 1);
  expect(unknown.records[0]).toMatchObject({
    physical_qty: null,
    return_qty: null,
  });
  const known = parseJushuitanExport(
    file([row("alias", target.sku_code, 10)]),
    1,
  );
  for (const reports of [
    [unknown, known],
    [known, unknown],
  ]) {
    const result = mergeJstExports(reports, [target]);
    expect(result.records[0]).toMatchObject({
      physical_qty: null,
      return_qty: null,
    });
    expect(result.sources).toHaveLength(2);
  }
  expect(mergeJstExports([unknown, unknown], [target]).sources).toHaveLength(1);
  const partial = [...blank];
  partial[3] = 0;
  expect(() => parseJushuitanExport(file([partial]), 1)).toThrow(
    /订单占有数为空白/,
  );
  expect(() =>
    parseJushuitanExport(
      file([blank], (s) => {
        s.D2 = { t: "n", f: "1-1", v: 0 };
      }),
      1,
    ),
  ).toThrow(/含公式/);
});
it("reads bounded ZIP64 exports and rejects excessive expanded size", () => {
  expect(
    parseJushuitanExport(zip64Entries(file([row()])), 1).records[0]
      .physical_qty,
  ).toBe(5);
  expect(() =>
    parseJushuitanExport(zip64Entries(file([row()]), true), 1),
  ).toThrow("超过100MB");
});
it("queries both style formats while preserving leading X and deduplicating styles", () => {
  const groups = jstStyleQueryGroups([
    { ...target, style_no: "XFA16X31196L" },
    { ...target, style_no: "XFA16-31196L" },
    { ...target, style_no: "H49XJMX16579" },
    { ...target, style_no: "PLAIN" },
  ]);
  expect(groups?.map((group) => group.label)).toEqual(["唯品款号", "标准款号"]);
  expect(groups?.map((group) => group.codes)).toEqual([
    ["XFA16X31196L", "H49XJMX16579", "PLAIN"],
    ["XFA16-31196L", "H49-JM-16579"],
  ]);
  expect(jstStyleQueryGroups([target])).toBeNull();
  expect(() => jstStyleQueryGroups([{ ...target, style_no: "A,B" }])).toThrow(
    "款号",
  );
});
it("requires exact exported style scope and excludes unknown SKUs only in a style export", () => {
  const report = parseJushuitanExport(
    file([row(), row("EXTRA")], (sheet) => {
      XLSX.utils.sheet_add_aoa(
        sheet,
        [["款式编码"], ["XFA16X31196L"], ["XFA16X31196L"]],
        { origin: "L1" },
      );
    }),
    2,
  );
  expect(() =>
    assertJstStyleScope(report, new Set(["XFA16X31196L"])),
  ).not.toThrow();
  expect(() => assertJstStyleScope(report, new Set(["XFA16-31196L"]))).toThrow(
    "范围外",
  );
  expect(() =>
    assertJstStyleScope(
      parseJushuitanExport(file([row()]), 1),
      new Set(["XFA16X31196L"]),
    ),
  ).toThrow("缺少款式编码");
  expect(() => mergeJstExports([report], [target])).toThrow("范围外");
  const merged = mergeJstExports([report, report], [target], {
    allowUnmatched: true,
  });
  expect(merged.exportedCount).toBe(2);
  expect(merged.sources).toHaveLength(1);
  expect(merged.unmatchedSources).toHaveLength(1);
  expect(merged.unmatchedSources[0].sku_code).toBe("EXTRA");
  expect(merged.records[0].physical_qty).toBe(5);
});
it("sums explicit identifier mappings and counts a source only once across both queries", () => {
  const direct = parseJushuitanExport(file([row()]), 1),
    alias = parseJushuitanExport(
      file([row("XFA16-31196L-粉色-L", target.sku_code, 10)]),
      1,
    );
  const result = mergeJstExports([direct, alias, direct], [target]);
  expect(result.records[0]).toMatchObject({
    physical_qty: 15,
    return_qty: 0,
  });
  expect(result.sources).toHaveLength(2);
});
it.each(["浅绿色;L", "绿色;大码", ""])(
  "uses explicit identifiers even when supplier descriptions differ or are missing: %s",
  (description) => {
    const mapped = row("supplier-alias", target.sku_code, 10);
    mapped[2] = description;
    const result = mergeJstExports(
      [parseJushuitanExport(file([row(), mapped]), 2)],
      [target],
    );
    expect(result.records[0].physical_qty).toBe(15);
    expect(result.sources[1]).toMatchObject({
      target_code: target.sku_code,
      color_size: description,
    });
  },
);
it("does not merge samples, guessed style aliases or conflicting identifiers", () => {
  expect(() =>
    mergeJstExports([parseJushuitanExport(file([row("sample")]), 1)], [target]),
  ).toThrow("范围外");
  expect(() =>
    mergeJstExports(
      [parseJushuitanExport(file([row(target.sku_code, "OTHER")]), 1)],
      [target, { ...target, sku_code: "OTHER" }],
    ),
  ).toThrow("指向不同");
  expect(() =>
    jstTargetIndex([
      target,
      { ...target, sku_code: "OTHER", barcode: target.sku_code },
    ]),
  ).toThrow("多个商品");
});
it("rejects changed cross-batch stock, duplicate rows and incomplete downloads", () => {
  const a = parseJushuitanExport(file([row()]), 1),
    b = parseJushuitanExport(file([row(target.sku_code, "", 6)]), 1);
  expect(() => mergeJstExports([a, b], [target])).toThrow("发生变化");
  expect(() => parseJushuitanExport(file([row(), row()]), 2)).toThrow(
    "重复商品编码",
  );
  expect(() => parseJushuitanExport(file([row()]), 2)).toThrow("数量不一致");
  const lenient = parseJushuitanExport(file([row()]), 2, {
    allowCountMismatch: true,
  });
  expect(lenient.records).toHaveLength(1);
  expect(lenient.countMismatch).toEqual({ expected: 2, actual: 1 });
  expect(() =>
    parseJushuitanExport(Buffer.from("not an Excel file"), 1),
  ).toThrow("不是可读取");
  expect(() => parseJushuitanExport(Buffer.from([1]), 1)).toThrow("为空或超过");
});
it("rejects precision loss, formulas and missing stock columns", () => {
  const numeric = row();
  numeric[0] = 123456789012345678;
  expect(() => parseJushuitanExport(file([numeric]), 1)).toThrow("精度");
  expect(() =>
    parseJushuitanExport(
      file([row()], (s) => {
        s.D2.f = "SUM(1,4)";
      }),
      1,
    ),
  ).toThrow("含公式");
  expect(() =>
    parseJushuitanExport(
      file([row()], (s) => {
        s.I1.v = "无关列";
      }),
      1,
    ),
  ).toThrow("需包含");
});
it("filters foreign storage and binds encrypted sessions to purpose and owner", () => {
  vi.stubEnv("COMPASS_MAIL_KEY", "12".repeat(32));
  const state = {
    cookies: [
      {
        name: "session",
        value: "private-token",
        domain: ".erp321.com",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      },
      {
        name: "foreign",
        value: "foreign-secret",
        domain: "erp321.com.attacker.test",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      },
    ],
    origins: [
      {
        origin: "https://src.erp321.com",
        localStorage: [{ name: "auth", value: "private-storage" }],
      },
      { origin: "https://attacker.test", localStorage: [] },
    ],
    sessionStorage: [],
  };
  expect(jstOnlyState(state).cookies).toHaveLength(1);
  const encrypted = encryptJstState(state, "7");
  expect(encrypted).not.toContain("private");
  expect(decryptJstState(encrypted, "7").origins).toHaveLength(1);
  expect(() => decryptJstState(encrypted, "8")).toThrow("会话不可用");
  expect(() => decryptJstState(encrypted.slice(1), "7")).toThrow();
  expect(isJushuitanOrigin("https://erp321.com.attacker.test")).toBe(false);
  expect(isJushuitanOrigin("http://www.erp321.com")).toBe(false);
  expect(isJushuitanOrigin("https://www.erp321.com:444")).toBe(false);
});

it("preserves large ERP state entries within a bounded encrypted session", () => {
  vi.stubEnv("COMPASS_MAIL_KEY", "12".repeat(32));
  const value = "配置".repeat(300_000);
  const state = {
    cookies: [],
    origins: [
      {
        origin: "https://www.erp321.com",
        localStorage: [{ name: "fixture-erp-state", value }],
      },
    ],
    sessionStorage: [],
  };
  const encrypted = encryptJstState(state, "7");
  expect(decryptJstState(encrypted, "7").origins[0].localStorage[0].value).toBe(
    value,
  );
  expect(() =>
    encryptJstState(
      {
        ...state,
        origins: [
          {
            ...state.origins[0],
            localStorage: Array.from({ length: 5 }, (_, index) => ({
              name: `fixture-${index}`,
              value,
            })),
          },
        ],
      },
      "7",
    ),
  ).toThrow("超过8MB");
});
