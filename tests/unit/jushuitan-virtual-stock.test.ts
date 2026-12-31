import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import ExcelJS from "exceljs";
import * as XLSX from "xlsx";
import { PGlite } from "@electric-sql/pglite";
import {
  JUSHUITAN_CLEAR_RESERVED_REMINDER,
  calculateJushuitanVirtualStock,
  normalizeStandardStyleCode,
  normalizeVipStyleCode,
  selectVipJushuitanSources,
  unwrapJushuitanVirtualStockPreviewResponse,
} from "../../packages/contracts/src/jushuitan-virtual-stock.js";
import {
  previewJushuitanVirtualStock,
  exportJushuitanVirtualStockWorkbook,
} from "../../apps/api/src/modules/inventory/virtual-stock-export.js";
import { publishLocalJushuitan } from "../../apps/api/src/modules/inventory/jushuitan.js";
import type { Actor, Context } from "../../apps/api/src/core.js";

import type { Tx } from "../../packages/database/src/index.js";
const fixture = vi.hoisted(() => ({ db: null as PGlite | null }));
vi.mock("../../packages/database/src/index.js", async (original) => {
  const exports =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (connection: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await connection.query(sql, args)).rows,
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await connection.query(sql, args)).affectedRows || 0,
  });
  return {
    ...exports,
    db: {
      $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
        (await fixture.db!.query(sql, args)).rows,
      $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
        (await fixture.db!.query(sql, args)).affectedRows || 0,
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

const actor: Actor = {
  id: "7",
  username: "admin",
  displayName: "测试管理员",
  roleCodes: ["SUPER_ADMIN"],
  permissions: ["inventory.read", "inventory.adjust"],
};
const ctx = (): Context => ({
  actor,
  requestId: crypto.randomUUID(),
  key: crypto.randomUUID(),
});

it("严格遵循合并在仓可用库存与唯品款号隔离口径计算各类熔断增补分支", () => {
  expect(normalizeVipStyleCode("XFW19-31391L")).toBe("XFW19X31391L");
  expect(normalizeStandardStyleCode("XFW19X31391L")).toBe("XFW19-31391L");

  // 分支 1：熔断值=2，初始=1 & 唯品实际=0 => 2 - 0 = 2
  // 合并总库存：唯品(0) + 标准/别名(1) = 1，唯品实际=0 -> 初始=1 -> 增补为 2
  const boostFromZero = calculateJushuitanVirtualStock({
    skuCode: "XFA21X31318L0101",
    styleNo: "XFA21X31318L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 1,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 0,
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFA21X31318L0101",
        targetCode: "XFA21X31318L0101",
        styleCode: "XFA21X31318L",
        physicalQty: 0,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
      {
        sourceSku: "XFA21-31318L0101",
        targetCode: "XFA21X31318L0101",
        styleCode: "XFA21-31318L",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
    ],
  });
  expect(boostFromZero).toMatchObject({
    exportSkuCode: "XFA21X31318L0101",
    mergedAvailableQty: 1,
    standardPhysicalQty: 0,
    initialVirtualQty: 1,
    adjustedVirtualQty: 2,
    exportVirtualQty: 2,
    status: "BOOST_TO_THRESHOLD",
    changed: true,
  });

  // 分支 2：熔断值=2，初始=0 & 标准实际=1 => 2 - 1 = 1
  const boostFromOne = calculateJushuitanVirtualStock({
    skuCode: "XFA21X31318L0102",
    styleNo: "XFA21X31318L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 1,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 0,
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFA21X31318L0102",
        targetCode: "XFA21X31318L0102",
        styleCode: "XFA21X31318L",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
    ],
  });
  expect(boostFromOne).toMatchObject({
    initialVirtualQty: 0,
    adjustedVirtualQty: 1,
    exportVirtualQty: 1,
    status: "BOOST_TO_THRESHOLD",
    changed: true,
  });

  // 分支 3：初始 < 0，且唯品款号（实际+进货+销退-订单占有）< 熔断值 2 => 置为 0
  // 唯品净可用 = 1 + 0 + 0 - 1 = 0；标准净可用 = 0 + 0 + 0 - 1 = -1（封底为 0，不倒扣唯品）
  const resetToZero = calculateJushuitanVirtualStock({
    skuCode: "XFA21X31318L0103",
    styleNo: "XFA21X31318L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 1,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 2,
      virtualQty: 5,
    },
    sources: [
      {
        sourceSku: "XFA21X31318L0103",
        targetCode: "XFA21X31318L0103",
        styleCode: "XFA21X31318L",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 1, // 唯品净可用 = 1 - 1 = 0 < 2
        virtualQty: 5,
      },
      {
        sourceSku: "XFA21-31318L0103",
        targetCode: "XFA21X31318L0103",
        styleCode: "XFA21-31318L",
        physicalQty: 0,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 1, // 标准净可用 = -1，封底为 0 不倒扣唯品
        virtualQty: 0,
      },
    ],
  });
  expect(resetToZero).toMatchObject({
    mergedAvailableQty: 0,
    standardNetAvailableQty: 0,
    initialVirtualQty: -1,
    adjustedVirtualQty: 0,
    exportVirtualQty: 0,
    status: "RESET_TO_ZERO",
    changed: true,
  });

  // 分支 4：初始 < 0，且唯品款号（实际+进货+销退-订单占有）>= 熔断值 2 => 保留初始原值 + 强提醒
  const clearReserved = calculateJushuitanVirtualStock({
    skuCode: "XFA21X31318L0104",
    styleNo: "XFA21X31318L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 3,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 1, // 合并总可用 = 2
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFA21X31318L0104",
        targetCode: "XFA21X31318L0104",
        styleCode: "XFA21X31318L",
        physicalQty: 3, // 初始 = 2 - 3 = -1 < 0
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 1, // 标准净可用 = 3 - 1 = 2 >= 2
        virtualQty: 0,
      },
    ],
  });
  expect(clearReserved).toMatchObject({
    mergedAvailableQty: 2,
    standardNetAvailableQty: 2,
    initialVirtualQty: -1,
    adjustedVirtualQty: null,
    exportVirtualQty: -1,
    status: "CLEAR_RESERVED_FIRST",
    reminder: JUSHUITAN_CLEAR_RESERVED_REMINDER,
    changed: true,
  });

  // 分支 5：其他条件（例如初始=2、实际=1 -> 合计 3 >= 熔断值 2）=> 不增补，按初始值
  const keepInitial = calculateJushuitanVirtualStock({
    skuCode: "XFA21X31318L0105",
    styleNo: "XFA21X31318L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 3,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 0,
      virtualQty: 2,
    },
    sources: [
      {
        sourceSku: "XFA21X31318L0105",
        targetCode: "XFA21X31318L0105",
        styleCode: "XFA21X31318L",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 2,
      },
      {
        sourceSku: "XFA21-31318L0105",
        targetCode: "XFA21X31318L0105",
        styleCode: "XFA21-31318L",
        physicalQty: 2,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
    ],
  });
  expect(keepInitial).toMatchObject({
    initialVirtualQty: 2,
    adjustedVirtualQty: null,
    exportVirtualQty: 2,
    status: "KEEP_INITIAL",
    changed: false,
  });

  // 分支 6：自定义熔断值=3，初始=1 & 实际=1 => 3 - 1 = 2
  const customThreshold = calculateJushuitanVirtualStock({
    skuCode: "XFA21X31318L0106",
    styleNo: "XFA21X31318L",
    threshold: 3,
    merged: {
      matched: true,
      physicalQty: 2,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 0,
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFA21X31318L0106",
        targetCode: "XFA21X31318L0106",
        styleCode: "XFA21X31318L",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
      {
        sourceSku: "XFA21-31318L0106",
        targetCode: "XFA21X31318L0106",
        styleCode: "XFA21-31318L",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
    ],
  });
  expect(customThreshold).toMatchObject({
    initialVirtualQty: 1,
    adjustedVirtualQty: 2,
    exportVirtualQty: 2,
    status: "BOOST_TO_THRESHOLD",
  });

  // 分支 7：旧快照无 styleCode 兜底按主商品编码匹配
  const legacy = selectVipJushuitanSources(
    { skuCode: "XFA21X31318L0101", barcode: "BAR1", styleNo: "XFA21X31318L" },
    [
      {
        sourceSku: "XFA21X31318L0101",
        targetCode: "XFA21X31318L0101",
        styleCode: "",
        physicalQty: 0,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
      {
        sourceSku: "XFA21-31318L0101",
        targetCode: "XFA21X31318L0101",
        styleCode: "",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
    ],
  );
  expect(legacy.usedLegacyFallback).toBe(true);
  expect(legacy.vipSources).toHaveLength(1);
  expect(legacy.vipSources[0].sourceSku).toBe("XFA21X31318L0101");
});

it("标准款号订单占有仅扣减自身库存，净可用最低按 0 计，不倒扣唯品款号库存", () => {
  // 1. 截图第 3 行燕麦色：唯品实际=2、进/退/占=0/0/0，标准款号占有=1 => 合并可用=2，初始=0，不误报清零订单占有
  const oatRow = calculateJushuitanVirtualStock({
    skuCode: "XFW19X31391L055010",
    styleNo: "XFW19X31391L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 2,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 1,
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFW19X31391L055010",
        targetCode: "XFW19X31391L055010",
        styleCode: "XFW19X31391L",
        physicalQty: 2,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
      {
        sourceSku: "XFW19-31391L055010",
        targetCode: "XFW19X31391L055010",
        styleCode: "XFW19-31391L",
        physicalQty: 0,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 1,
        virtualQty: 0,
      },
    ],
  });
  expect(oatRow).toMatchObject({
    mergedAvailableQty: 2,
    initialVirtualQty: 0,
    adjustedVirtualQty: null,
    exportVirtualQty: 0,
    status: "KEEP_INITIAL",
  });

  // 2. 截图第 1 行白色：唯品=0/0/0/0，标准占有=1 => 合并可用=0，初始=0，按初始值 0
  const whiteRow = calculateJushuitanVirtualStock({
    skuCode: "XFW19X31391L002010",
    styleNo: "XFW19X31391L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 0,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 1,
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFW19X31391L002010",
        targetCode: "XFW19X31391L002010",
        styleCode: "XFW19X31391L",
        physicalQty: 0,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
      {
        sourceSku: "XFW19-31391L002010",
        targetCode: "XFW19X31391L002010",
        styleCode: "XFW19-31391L",
        physicalQty: 0,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 1,
        virtualQty: 0,
      },
    ],
  });
  expect(whiteRow).toMatchObject({
    mergedAvailableQty: 0,
    initialVirtualQty: 0,
    exportVirtualQty: 0,
    status: "KEEP_INITIAL",
  });

  // 3. 标准款号有正余量：唯品净可用=1，标准 2-1=+1 => 合并可用=2，初始=1
  const positiveStandard = calculateJushuitanVirtualStock({
    skuCode: "XFW19X31391L029010",
    styleNo: "XFW19X31391L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 3,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 1,
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFW19X31391L029010",
        targetCode: "XFW19X31391L029010",
        styleCode: "XFW19X31391L",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
      {
        sourceSku: "XFW19-31391L029010",
        targetCode: "XFW19X31391L029010",
        styleCode: "XFW19-31391L",
        physicalQty: 2,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 1,
        virtualQty: 0,
      },
    ],
  });
  expect(positiveStandard).toMatchObject({
    mergedAvailableQty: 2,
    initialVirtualQty: 1,
    exportVirtualQty: 1,
    status: "KEEP_INITIAL",
  });

  // 4. 唯品自身有订单占有且标准有负占有：唯品 3-1=2，标准 0-2=-2（封底为 0）=> 合并可用=2，初始=-1，仍提示清零占有
  const vipOwnReserved = calculateJushuitanVirtualStock({
    skuCode: "XFW19X31391L099010",
    styleNo: "XFW19X31391L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 3,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: 3,
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFW19X31391L099010",
        targetCode: "XFW19X31391L099010",
        styleCode: "XFW19X31391L",
        physicalQty: 3,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 1,
        virtualQty: 0,
      },
      {
        sourceSku: "XFW19-31391L099010",
        targetCode: "XFW19X31391L099010",
        styleCode: "XFW19-31391L",
        physicalQty: 0,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 2,
        virtualQty: 0,
      },
    ],
  });
  expect(vipOwnReserved).toMatchObject({
    mergedAvailableQty: 2,
    initialVirtualQty: -1,
    exportVirtualQty: -1,
    status: "CLEAR_RESERVED_FIRST",
  });

  // 5. 还原截图场景：唯品来源实际=1/进退占=0/虚拟=1，标准款号来源数量全为空白（聚水潭无仓库记录）=> 自动补 0
  const screenshotBlankStandard = calculateJushuitanVirtualStock({
    skuCode: "XFW60X31997L009004",
    styleNo: "XFW60X31997L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: null,
      incomingQty: null,
      returnQty: null,
      reservedQty: null,
      virtualQty: null,
    },
    sources: [
      {
        sourceSku: "XFW60X31997L009004",
        targetCode: "XFW60X31997L009004",
        styleCode: "XFW60X31997L",
        physicalQty: 1,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 1,
      },
      {
        sourceSku: "XFW60-31997L009004",
        targetCode: "XFW60X31997L009004",
        styleCode: "XFW60-31997L",
        physicalQty: null,
        incomingQty: null,
        returnQty: null,
        reservedQty: null,
        virtualQty: null,
      },
    ],
  });
  expect(screenshotBlankStandard).toMatchObject({
    mergedAvailableQty: 1,
    standardPhysicalQty: 1,
    standardIncomingQty: 0,
    standardReturnQty: 0,
    standardReservedQty: 0,
    currentVirtualQty: 1,
    initialVirtualQty: 0,
    adjustedVirtualQty: 1,
    exportVirtualQty: 1,
    status: "BOOST_TO_THRESHOLD",
    changed: false,
  });

  // 6. 非唯品来源存在部分未知数量字段时，空白项自动按 0 计
  const partialNullNonVip = calculateJushuitanVirtualStock({
    skuCode: "XFW19X31391L088010",
    styleNo: "XFW19X31391L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: 2,
      incomingQty: 0,
      returnQty: 0,
      reservedQty: null,
      virtualQty: 0,
    },
    sources: [
      {
        sourceSku: "XFW19X31391L088010",
        targetCode: "XFW19X31391L088010",
        styleCode: "XFW19X31391L",
        physicalQty: 2,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
      {
        sourceSku: "XFW19-31391L088010",
        targetCode: "XFW19X31391L088010",
        styleCode: "XFW19-31391L",
        physicalQty: 0,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: null,
        virtualQty: 0,
      },
    ],
  });
  expect(partialNullNonVip).toMatchObject({
    mergedAvailableQty: 2,
    initialVirtualQty: 0,
    exportVirtualQty: 0,
    status: "KEEP_INITIAL",
  });

  // 7. 唯品来源数量全为空白（建档无仓库记录），标准款号来源实际=3 => 唯品补 0
  const blankVipWithStandardStock = calculateJushuitanVirtualStock({
    skuCode: "XFW19X31391L077010",
    styleNo: "XFW19X31391L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: null,
      incomingQty: null,
      returnQty: null,
      reservedQty: null,
      virtualQty: null,
    },
    sources: [
      {
        sourceSku: "XFW19X31391L077010",
        targetCode: "XFW19X31391L077010",
        styleCode: "XFW19X31391L",
        physicalQty: null,
        incomingQty: null,
        returnQty: null,
        reservedQty: null,
        virtualQty: null,
      },
      {
        sourceSku: "XFW19-31391L077010",
        targetCode: "XFW19X31391L077010",
        styleCode: "XFW19-31391L",
        physicalQty: 3,
        incomingQty: 0,
        returnQty: 0,
        reservedQty: 0,
        virtualQty: 0,
      },
    ],
  });
  expect(blankVipWithStandardStock).toMatchObject({
    standardPhysicalQty: 0,
    standardIncomingQty: 0,
    standardReturnQty: 0,
    standardReservedQty: 0,
    currentVirtualQty: null,
    mergedAvailableQty: 3,
    initialVirtualQty: 3,
    exportVirtualQty: 3,
    status: "KEEP_INITIAL",
  });

  // 8. 唯品来源与标准来源均全为空白 => 自动补 0
  const bothBlankSources = calculateJushuitanVirtualStock({
    skuCode: "XFW19X31391L066010",
    styleNo: "XFW19X31391L",
    threshold: 2,
    merged: {
      matched: true,
      physicalQty: null,
      incomingQty: null,
      returnQty: null,
      reservedQty: null,
      virtualQty: null,
    },
    sources: [
      {
        sourceSku: "XFW19X31391L066010",
        targetCode: "XFW19X31391L066010",
        styleCode: "XFW19X31391L",
        physicalQty: null,
        incomingQty: null,
        returnQty: null,
        reservedQty: null,
        virtualQty: null,
      },
      {
        sourceSku: "XFW19-31391L066010",
        targetCode: "XFW19X31391L066010",
        styleCode: "XFW19-31391L",
        physicalQty: null,
        incomingQty: null,
        returnQty: null,
        reservedQty: null,
        virtualQty: null,
      },
    ],
  });
  expect(bothBlankSources).toMatchObject({
    standardPhysicalQty: 0,
    currentVirtualQty: null,
    mergedAvailableQty: 0,
    initialVirtualQty: 0,
    exportVirtualQty: 0,
    status: "KEEP_INITIAL",
  });

  // 9. 聚水潭完全未匹配 => 仍保持 UNMATCHED 与 mergedAvailableQty: null
  const unmatched = calculateJushuitanVirtualStock({
    skuCode: "XFW19X31391L055999",
    styleNo: "XFW19X31391L",
    threshold: 2,
    merged: {
      matched: false,
      physicalQty: null,
      incomingQty: null,
      returnQty: null,
      reservedQty: null,
      virtualQty: null,
    },
    sources: [],
  });
  expect(unmatched).toMatchObject({
    mergedAvailableQty: null,
    standardPhysicalQty: null,
    initialVirtualQty: null,
    exportVirtualQty: null,
    status: "UNMATCHED",
  });
});

describeOrPglite();

function describeOrPglite() {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY,status text DEFAULT 'ACTIVE');
      INSERT INTO users(id) VALUES(7);
      CREATE TABLE roles(id bigint PRIMARY KEY,code text);
      INSERT INTO roles VALUES(1,'SUPER_ADMIN');
      CREATE TABLE user_roles(user_id bigint,role_id bigint);
      INSERT INTO user_roles VALUES(7,1);
      CREATE TABLE products(id bigint PRIMARY KEY,style_no text UNIQUE,name text,default_supplier_id bigint,category_id bigint);
      INSERT INTO products VALUES(1,'XFA21X31318L','测试真丝裙',NULL,NULL);
      CREATE TABLE skus(id bigint PRIMARY KEY,product_id bigint DEFAULT 1,sku_code text UNIQUE,barcode text,color_name text,size_name text,status text DEFAULT 'ACTIVE');
      INSERT INTO skus(id,product_id,sku_code,barcode,color_name,size_name) VALUES
        (1,1,'XFA21X31318L0101',NULL,'白色','S'),
        (2,1,'XFA21X31318L0102',NULL,'白色','M'),
        (3,1,'XFA21X31318L0103',NULL,'白色','L'),
        (4,1,'XFA21X31318L0104',NULL,'白色','XL'),
        (5,1,'XFA21X31318L0105',NULL,'咖色','L');
      CREATE TABLE inventory_sku_references(sku_id bigint UNIQUE,article_no text DEFAULT '');
      CREATE TABLE inventory_replenishment_policies(user_id bigint PRIMARY KEY,policy jsonb NOT NULL,revision int NOT NULL DEFAULT 1);
      CREATE TABLE compass_imports(id uuid PRIMARY KEY,dimension text,status text,end_date date);
      CREATE TABLE compass_active_imports(dimension text PRIMARY KEY,import_id uuid);
      CREATE TABLE compass_barcode_history_records(barcode text,business_date date);
      CREATE TABLE vop_catalog(namespace text,external_key text,barcode text,style_no text,product_name text,cooperation_no text,warehouse text,source_updated_at timestamptz,synced_at timestamptz);
      CREATE TABLE vop_listing_states(namespace text,barcode_key text,state text,result_code text,last_changed_at timestamptz,last_change_type text,time_warning text,checked_at timestamptz,last_error text);
      CREATE TABLE idempotency_records(actor_id bigint,operation text,idempotency_key text,request_hash text,response_status int,response_body jsonb);
      CREATE TABLE audit_logs(actor_id bigint,actor_label text,action text,entity_type text,entity_id bigint,request_id text,before_data jsonb,after_data jsonb,reason text);
    `);
    for (const file of [
      "072_jushuitan_inventory.sql",
      "073_jushuitan_browser_inventory.sql",
      "074_jushuitan_login_input.sql",
      "076_jushuitan_unknown_quantities.sql",
      "160_jushuitan_unmatched_sources.sql",
      "175_jushuitan_sources_style_code.sql",
    ]) {
      await fixture.db.exec(
        await readFile("packages/database/migrations/" + file, "utf8"),
      );
    }
  }, 30000);

  beforeEach(async () => {
    await fixture.db!.exec(`
      DELETE FROM jushuitan_inventory_settings;
      TRUNCATE jushuitan_inventory_runs CASCADE;
      INSERT INTO jushuitan_inventory_settings(id,warehouse_name) VALUES(1,'序缇杭州总仓');
    `);
  });

  afterAll(async () => {
    await fixture.db?.close();
  });

  it("持久化 style_code 并完成预览筛选统计与双 Sheet Excel 导出", async () => {
    const wbIn = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wbIn,
      XLSX.utils.aoa_to_sheet([
        [
          "款式编码",
          "商品编码",
          "其它属性5",
          "颜色及规格",
          "实际库存数",
          "订单占有数",
          "销退仓库存",
          "进货仓库存",
          "虚拟库存数",
          "采购在途数",
          "调拨在途数",
        ],
        ["XFA21X31318L", "XFA21X31318L0101", "", "白色;S", 0, 0, 0, 0, 0, 0, 0],
        ["XFA21-31318L", "XFA21-31318L0101", "XFA21X31318L0101", "白色;S", 1, 0, 0, 0, 0, 0, 0],
        ["XFA21X31318L", "XFA21X31318L0102", "", "白色;M", 1, 0, 0, 0, 0, 0, 0],
        ["XFA21X31318L", "XFA21X31318L0103", "", "白色;L", 1, 1, 0, 0, 5, 0, 0],
        ["XFA21-31318L", "XFA21-31318L0103", "XFA21X31318L0103", "白色;L", 0, 1, 0, 0, 0, 0, 0],
        ["XFA21X31318L", "XFA21X31318L0104", "", "白色;XL", 3, 1, 0, 0, 0, 0, 0],
        ["XFA21X31318L", "XFA21X31318L0105", "", "咖色;L", 1, 0, 0, 0, 1, 0, 0],
        ["XFA21-31318L", "XFA21-31318L0105", "XFA21X31318L0105", "咖色;L", "", "", "", "", "", "", ""],
      ]),
      "库存",
    );
    const bytes = XLSX.write(wbIn, { type: "buffer", bookType: "xlsx" }) as Buffer;
    await publishLocalJushuitan(ctx(), {
      triggerType: "MANUAL",
      files: [
        {
          fileName: "测试库存.xlsx",
          base64: bytes.toString("base64"),
          expectedCount: 8,
        },
      ],
    });

    const sourceStyles = (
      await fixture.db!.query(
        "SELECT source_sku, style_code FROM jushuitan_inventory_sources ORDER BY source_sku",
      )
    ).rows;
    expect(sourceStyles).toContainEqual({
      source_sku: "XFA21-31318L0101",
      style_code: "XFA21-31318L",
    });

    const preview = await previewJushuitanVirtualStock(actor, {
      threshold: 2,
      filter: "all",
    });
    // 验证 Envelope 顶层展开响应与外层 { data } 封装响应均能正确解包，异常数组形态显式报错
    const unwrappedFlat = unwrapJushuitanVirtualStockPreviewResponse<
      typeof preview
    >({
      ...preview,
      requestId: "req-1",
    });
    expect(unwrappedFlat.summary).toEqual(preview.summary);
    expect(unwrappedFlat.snapshot).toEqual(preview.snapshot);
    expect(unwrappedFlat.total).toBe(preview.total);
    expect(unwrappedFlat.data).toEqual(preview.data);

    const unwrappedNested = unwrapJushuitanVirtualStockPreviewResponse<
      typeof preview
    >({
      data: preview,
      requestId: "req-2",
    });
    expect(unwrappedNested.summary).toEqual(preview.summary);
    expect(unwrappedNested.data).toEqual(preview.data);

    expect(() =>
      unwrapJushuitanVirtualStockPreviewResponse(preview.data),
    ).toThrow("虚拟库存预览数据格式异常，请刷新重试");
    expect(() =>
      unwrapJushuitanVirtualStockPreviewResponse({
        data: [],
        total: 0,
        requestId: "req-3",
      }),
    ).toThrow("虚拟库存预览数据格式异常，请刷新重试");

    expect(preview.summary).toMatchObject({
      total: 5,
      boostToThreshold: 3,
      resetToZero: 1,
      warning: 1,
      boosted: 4,
      actionable: 5,
      unavailable: 0,
      usedLegacyFallback: false,
    });
    expect(
      preview.data.find((r) => r.exportSkuCode === "XFA21X31318L0101")
        ?.exportVirtualQty,
    ).toBe(2);
    expect(
      preview.data.find((r) => r.exportSkuCode === "XFA21X31318L0102")
        ?.exportVirtualQty,
    ).toBe(1);
    expect(
      preview.data.find((r) => r.exportSkuCode === "XFA21X31318L0103")
        ?.exportVirtualQty,
    ).toBe(0);
    expect(
      preview.data.find((r) => r.exportSkuCode === "XFA21X31318L0104"),
    ).toMatchObject({
      exportVirtualQty: -1,
      status: "CLEAR_RESERVED_FIRST",
      reminder: JUSHUITAN_CLEAR_RESERVED_REMINDER,
    });
    expect(
      preview.data.find((r) => r.exportSkuCode === "XFA21X31318L0105"),
    ).toMatchObject({
      mergedAvailableQty: 1,
      standardPhysicalQty: 1,
      currentVirtualQty: 1,
      initialVirtualQty: 0,
      adjustedVirtualQty: 1,
      exportVirtualQty: 1,
      status: "BOOST_TO_THRESHOLD",
      changed: false,
    });

    const warningsOnly = await previewJushuitanVirtualStock(actor, {
      threshold: 2,
      filter: "warning",
    });
    expect(warningsOnly.total).toBe(1);
    expect(warningsOnly.data[0].exportSkuCode).toBe("XFA21X31318L0104");

    const exported = await exportJushuitanVirtualStockWorkbook(actor, {
      threshold: 2,
      filter: "all",
    });
    expect(exported.fileName).toMatch(
      /^聚水潭虚拟库存导出_熔断2_\d{4}-\d{2}-\d{2}\.xlsx$/,
    );
    expect(exported.totalCount).toBe(5);
    expect(exported.warningCount).toBe(1);

    const wbOut = new ExcelJS.Workbook();
    await wbOut.xlsx.load(exported.buffer as unknown as ArrayBuffer);
    expect(wbOut.worksheets.map((s) => s.name)).toEqual([
      "虚拟库存导出（导入前删核验列）",
      "导入前核验说明",
    ]);
    const main = wbOut.worksheets[0];
    expect(main.getRow(1).values).toEqual([
      undefined,
      "商品编码",
      "虚拟库存数",
      "初始虚拟库存数",
      "增补操作后的虚拟库存数",
      "操作提醒",
      "计算状态",
      "款号",
      "颜色",
      "尺码",
      "在仓可用库存（合并）",
      "唯品款号实际库存数",
      "唯品款号进货仓库存",
      "唯品款号销退仓库存",
      "唯品款号订单占有数",
      "聚水潭当前虚拟库存数",
    ]);
    expect(main.getRow(5).getCell(1).value).toBe("XFA21X31318L0104");
    expect(main.getRow(5).getCell(2).value).toBe(-1);
    expect(main.getRow(5).getCell(3).value).toBe(-1);
    expect(main.getRow(5).getCell(4).value).toBeNull();
    expect(main.getRow(5).getCell(5).value).toBe(
      JUSHUITAN_CLEAR_RESERVED_REMINDER,
    );
    expect(main.getRow(6).getCell(1).value).toBe("XFA21X31318L0105");
    expect(main.getRow(6).getCell(2).value).toBe(1);
    expect(main.getRow(6).getCell(3).value).toBe(0);
    expect(main.getRow(6).getCell(4).value).toBe(1);
    expect(main.getRow(6).getCell(10).value).toBe(1);
    const guide = wbOut.worksheets[1];
    expect(String(guide.getRow(2).getCell(2).value)).toContain(
      "初始虚拟库存数",
    );
    expect(String(guide.getRow(2).getCell(2).value)).toContain(
      "增补操作后的虚拟库存数",
    );
  });
}
