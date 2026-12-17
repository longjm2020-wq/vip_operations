import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Spin } from "antd";
import { useSearchParams } from "react-router-dom";
import { api } from "./api";
import { VipMonitoringBanner } from "./vip-monitoring-banner";
import { PageSearch, PageSearchInput } from "./page-search";
import { PermissionAccessNotice } from "./permission-access-notice";
import { ProductOperatingDecisions } from "./product-operating-decisions";
import { filterOperatingDecisionSourceRows } from "./product-operating-decision-filters";
import { normalizeSelection } from "./selection-autosave";
import { choiceDisplayText } from "./selection-choice-display";
import { systemField, type SelectionField } from "./selection-field-types";
import type { SelectionFilters } from "./selection-filters";
import { SelectionImagePreview } from "./selection-image-preview";
import { SelectionImageSearch } from "./selection-image-search";
import { readableSelectionCell } from "./selection-protection";
import { useSelectionRealtime } from "./selection-realtime";
import { matchesSelectionSearch, parseSelectionSearch } from "./selection-style-search";
import { selectionSystemValue } from "./selection-system-fields";
import { fetchSelectionRows } from "./selection-transfer";
import { SelectionWorkspace, useSelectionWorkspace } from "./selection-workspace";
import { QueryState, useCan, useUser, type Row } from "./shared";
import {
  selectionDefaultLayoutSort,
  type SelectionField as ContractSelectionField,
} from "../../../packages/contracts/src/selection-layout";
import type { SelectionView } from "../../../packages/contracts/src/selection-view";

type SelectionImage = {
  id: string;
  url: string;
  color: string;
  colorFieldKey?: string;
};

type ArchiveLayoutResponse = {
  preferences?: {
    columns?: ContractSelectionField[];
    hiddenColumns?: string[];
    sort?: string;
    direction?: "asc" | "desc";
  } | null;
  sharedPreferences?: {
    columns?: ContractSelectionField[];
  } | null;
};

const rowImages = (row: Row): SelectionImage[] =>
  Array.isArray(row.images) ? row.images : [];

const selectionValueAt = (
  row: Row,
  column: SelectionField,
  references?: Record<string, Row[]>,
) =>
  systemField(column)
    ? selectionSystemValue(row, column, references)
    : column.key === "collectionInventory"
      ? (row.collectionInventory || []).reduce(
          (sum: number, item: Row) =>
            sum + Number(item.available || 0) + Number(item.production || 0),
          0,
        )
      : column.custom
        ? (row.extraFields?.[column.key] ?? "")
        : row[column.key];

type SelectionSnapshot = {
  data: Row[];
  total: number;
  revision?: string;
  tokens?: Record<string, string>;
};

/** 从同表工作区缓存中查找任意已加载的带 token 商品快照，实现商品档案与经营决策零重复全量拉取。 */
function findReusableSelectionSnapshot(
  client: ReturnType<typeof useSelectionWorkspace>["queryClient"],
  preferredQueryString: string,
): SelectionSnapshot | undefined {
  const exact = client.getQueryData<SelectionSnapshot>([
    "style-selections",
    preferredQueryString,
  ]);
  if (exact?.data) return exact;
  const all = client.getQueriesData<SelectionSnapshot>({
    queryKey: ["style-selections"],
  });
  let best: SelectionSnapshot | undefined;
  for (const [, value] of all) {
    if (!value?.data) continue;
    if (!best || (value.tokens && !best.tokens) || value.data.length > best.data.length) {
      best = value;
    }
  }
  return best;
}

/** 经营决策独立工作区主体：直接读取商品档案数据源，独立搜索、筛选、预览并编辑三端决策反馈。 */
function OperatingDecisionsWorkspace() {
  const { api: scopedApi, queryClient, tableId, defaultColumns, archiveReferences } =
    useSelectionWorkspace();
  const [params, setParams] = useSearchParams();
  const urlStyleNo = params.get("styleNo")?.trim() || "";
  const [accessLost, setAccessLost] = useState(false);
  const [searchText, setSearchText] = useState(urlStyleNo);
  const [imageSearchRowId, setImageSearchRowId] = useState<string | null>(null);
  const [decisionFilters, setDecisionFilters] = useState<SelectionFilters>({});
  const [decisionSort, setDecisionSort] = useState<SelectionView["sort"]>(null);
  const [imagePreview, setImagePreview] = useState<{
    rowKey: string;
    index: number;
  } | null>(null);

  useEffect(() => {
    if (urlStyleNo) {
      setImageSearchRowId(null);
      setSearchText(urlStyleNo);
    }
  }, [urlStyleNo]);

  const searchTerms = useMemo(
    () => parseSelectionSearch(searchText),
    [searchText],
  );

  // 只读拉取商品档案最新字段定义，不触发或覆盖任何商品档案布局设置。
  const layoutQuery = useQuery<ArchiveLayoutResponse>({
    queryKey: ["operating-decisions-archive-layout", tableId],
    queryFn: async ({ signal }) =>
      (
        await scopedApi(
          "/style-selections/layout-preferences?shared=true",
          "GET",
          undefined,
          undefined,
          { signal },
        )
      ).data ?? {},
    enabled: !accessLost,
    staleTime: 30000,
  });

  const connected = useSelectionRealtime(
    queryClient,
    tableId,
    () => setAccessLost(true),
    async () => {
      await layoutQuery.refetch();
    },
  );

  const defaultSort = selectionDefaultLayoutSort(true);
  const sort = layoutQuery.data?.preferences?.sort || defaultSort.sort;
  const direction =
    layoutQuery.data?.preferences?.direction || defaultSort.direction;
  const queryString = new URLSearchParams({
    page: "1",
    pageSize: "100",
    sort,
    direction,
  }).toString();

  // 若同工作区（如刚从商品档案切来）已有商品快照，直接复用其数据与 token 走增量同步，并避免冷加载因排序切换发两次全量请求。
  const reusableSnapshot = findReusableSelectionSnapshot(
    queryClient,
    queryString,
  );
  const layoutReady = !layoutQuery.isLoading || Boolean(layoutQuery.data);

  const data = useQuery({
    queryKey: ["style-selections", queryString],
    queryFn: ({ signal }) => {
      const previous = findReusableSelectionSnapshot(queryClient, queryString);
      return fetchSelectionRows(
        "",
        sort,
        direction,
        previous,
        scopedApi,
        signal,
      );
    },
    enabled: !accessLost && (layoutReady || Boolean(reusableSnapshot)),
    staleTime: 15000,
    placeholderData: (previousData) => previousData ?? reusableSnapshot,
    refetchInterval: connected ? 30000 : 10000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    const status = (data.error as { status?: number } | null)?.status || 0;
    if ([401, 403, 404, 410].includes(status)) setAccessLost(true);
  }, [data.error]);

  useEffect(() => {
    if (!accessLost) return;
    void queryClient.cancelQueries({ queryKey: ["style-selections"] });
    queryClient.removeQueries({ queryKey: ["style-selections"] });
  }, [accessLost, queryClient]);

  const columns = useMemo<SelectionField[]>(() => {
    const raw =
      layoutQuery.data?.preferences?.columns ??
      layoutQuery.data?.sharedPreferences?.columns ??
      defaultColumns ??
      [];
    return raw as SelectionField[];
  }, [
    defaultColumns,
    layoutQuery.data?.preferences?.columns,
    layoutQuery.data?.sharedPreferences?.columns,
  ]);

  const availableColumns = useMemo(
    () => columns.filter((column) => !column.deleted),
    [columns],
  );

  const rows = useMemo<Row[]>(() => {
    const incoming = (data.data?.data || []) as Row[];
    return incoming.map((raw) => {
      const normalized = normalizeSelection(raw);
      return {
        ...normalized,
        _key: String(normalized.id || ""),
      };
    });
  }, [data.data]);

  const systemColumns = useMemo(() => columns.filter(systemField), [columns]);
  const builtinSystemColumns = useMemo(
    () => systemColumns.filter((column) => !column.custom),
    [systemColumns],
  );
  const multipleChoiceColumns = useMemo(
    () =>
      columns.filter(
        (column) => (column.type || column.fallbackType) === "multiple",
      ),
    [columns],
  );

  const fieldViewRows = useMemo<Row[]>(() => {
    if (!rows.length) return [];
    const hasSystem = systemColumns.length > 0;
    const hasBuiltinSystem = builtinSystemColumns.length > 0;
    const hasMultiple = multipleChoiceColumns.length > 0;
    return rows.map((row) => {
      let systemValues: Record<string, unknown> | undefined;
      if (hasSystem) {
        systemValues = {};
        for (const column of systemColumns) {
          systemValues[column.key] = readableSelectionCell(row, column.key)
            ? selectionSystemValue(row, column, archiveReferences)
            : "";
        }
      }
      const next: Row = { ...row };
      if (hasBuiltinSystem && systemValues) {
        for (const column of builtinSystemColumns) {
          next[column.key] = systemValues[column.key];
        }
      }
      if (hasMultiple) {
        const choices: Record<string, string> = {};
        for (const column of multipleChoiceColumns) {
          choices[column.key] = readableSelectionCell(row, column.key)
            ? choiceDisplayText(
                column,
                selectionValueAt(row, column, archiveReferences),
              )
            : "";
        }
        next.selectionChoiceTexts = choices;
      } else {
        next.selectionChoiceTexts = {};
      }
      if (systemValues) {
        next.extraFields = { ...(row.extraFields || {}), ...systemValues };
      }
      return next;
    });
  }, [
    archiveReferences,
    builtinSystemColumns,
    multipleChoiceColumns,
    rows,
    systemColumns,
  ]);

  const decisionAllSourceRows = useMemo(
    () =>
      fieldViewRows.filter(
        (row) =>
          row.id &&
          String(row.xutiStyleNo || "").trim() &&
          readableSelectionCell(row, "xutiStyleNo"),
      ),
    [fieldViewRows],
  );

  const operatingDecisionRows = useMemo(() => {
    const originalRows = new Map(rows.map((row) => [row._key, row]));
    const hasImageField = availableColumns.some(
      (column) => column.key === "images",
    );
    const searchableKeys = availableColumns
      .filter((column) => column.custom && column.type !== "image")
      .map((column) => column.key);
    const matched = filterOperatingDecisionSourceRows(decisionAllSourceRows, {
      filters: decisionFilters,
      sort: decisionSort,
      columns,
      readableCell: readableSelectionCell,
      imageSearchRowId,
      searchTerms,
      matchesSearch: (row) =>
        matchesSelectionSearch(
          {
            ...row,
            extraFields: {
              ...(row.extraFields || {}),
              ...row.selectionChoiceTexts,
            },
          },
          searchTerms,
          searchableKeys,
        ),
    });
    return matched.map((viewRow) => {
      const row = originalRows.get(viewRow._key) ?? viewRow;
      return {
        rowId: String(row.id),
        rowKey: row._key,
        imageUrl:
          hasImageField &&
          readableSelectionCell(row, "images") &&
          !row.hiddenCells?.includes("images")
            ? rowImages(row)[0]?.url
            : undefined,
      };
    });
  }, [
    availableColumns,
    columns,
    decisionAllSourceRows,
    decisionFilters,
    decisionSort,
    imageSearchRowId,
    rows,
    searchTerms,
  ]);

  const previewRow = imagePreview
    ? rows.find((row) => row._key === imagePreview.rowKey)
    : undefined;
  const previewImages =
    previewRow &&
    readableSelectionCell(previewRow, "images") &&
    !previewRow.hiddenCells?.includes("images")
      ? rowImages(previewRow)
      : [];
  const previewName =
    previewRow?.xutiStyleNo &&
    readableSelectionCell(previewRow, "xutiStyleNo") &&
    !previewRow.hiddenCells?.includes("xutiStyleNo")
      ? `${previewRow.xutiStyleNo} 商品`
      : "商品";

  useEffect(() => {
    if (imagePreview && !previewImages.length) setImagePreview(null);
  }, [imagePreview, previewImages.length]);

  if (accessLost) {
    return (
      <Alert
        type="error"
        showIcon
        title="表格访问权限已失效，请重新登录或联系管理员"
      />
    );
  }

  return (
    <>
      {imagePreview && previewImages.length > 0 && (
        <SelectionImagePreview
          key={`decision-preview:${imagePreview.rowKey}`}
          images={previewImages}
          index={Math.min(imagePreview.index, previewImages.length - 1)}
          name={previewName}
          onTextCopied={() => {}}
          onIndexChange={(index) =>
            setImagePreview((current) =>
              current ? { ...current, index } : null,
            )
          }
          onClose={() => setImagePreview(null)}
        />
      )}
      <PageSearch>
        <PageSearchInput
          multiline
          aria-label="搜索经营决策商品"
          placeholder="搜索款号、供应商、颜色、材质…"
          allowClear
          value={searchText}
          onChange={(event) => {
            const nextValue = event.target.value;
            setImageSearchRowId(null);
            setSearchText(nextValue);
            if (!nextValue.trim() && params.has("styleNo")) {
              const nextParams = new URLSearchParams(params);
              nextParams.delete("styleNo");
              setParams(nextParams, { replace: true });
            }
          }}
          suffix={
            <SelectionImageSearch
              disabled={data.isLoading}
              onSelect={(row) => {
                setImageSearchRowId(String(row.id));
              }}
            />
          }
        />
      </PageSearch>
      <Card className="selection-card product-decisions-page-card">
        <VipMonitoringBanner compact />
        {imageSearchRowId !== null && (
          <Alert
            className="selection-image-search-location"
            type="info"
            title="图片查找：当前显示所选款式，清除后恢复原搜索与商品筛选。"
            action={
              <Button size="small" onClick={() => setImageSearchRowId(null)}>
                清除图片查找
              </Button>
            }
          />
        )}
        {data.isLoading && !data.data ? (
          <div className="product-decisions-page-loading" role="status">
            <Spin />
            <span>正在加载商品与经营决策数据…</span>
          </div>
        ) : !data.data && data.error ? (
          <div className="product-decisions-page-error">
            <QueryState
              error={data.error}
              reload={() => {
                void data.refetch();
              }}
            />
          </div>
        ) : (
          <ProductOperatingDecisions
            rows={operatingDecisionRows}
            blocked={data.isLoading || !!data.error}
            filterColumns={availableColumns}
            filterSourceRows={decisionAllSourceRows}
            archiveFilters={decisionFilters}
            archiveSort={decisionSort}
            archiveFiltersPaused={
              imageSearchRowId !== null || searchTerms.length > 0
            }
            onArchiveViewChange={(view) => {
              setDecisionFilters(view.filters);
              setDecisionSort(view.sort);
            }}
            onPreviewImage={(rowKey) => setImagePreview({ rowKey, index: 0 })}
          />
        )}
      </Card>
    </>
  );
}

/** 唯品会工作区独立「经营决策」一级页面，与商品档案、库存明细、经营分析同级。 */
export function ProductOperatingDecisionsPage() {
  const user = useUser();
  const canRead = useCan("product.read");
  const query = useQuery({
    queryKey: ["product-archive-table", user.id],
    queryFn: async () => (await api("/product-archive-table")).data,
    enabled: canRead,
    staleTime: 60000,
    refetchInterval: 60000,
  });

  if (!canRead) {
    return (
      <PermissionAccessNotice
        title="经营决策"
        description="按款汇总生产采购端、退供清仓端与罗盘销售数据，形成补货资格和销售状态结论。"
        permissionLabel="商品档案查看权限"
        backTo="/operations?platform=vip"
        backLabel="返回运营中心"
      />
    );
  }

  if (query.error) {
    return <QueryState error={query.error} reload={() => query.refetch()} />;
  }
  if (!query.data) return <Spin />;

  return (
    <SelectionWorkspace
      key={`${query.data.id}:${query.data.layoutGeneration || 0}`}
      tableId={query.data.id}
      title="经营决策"
      archive
      emptyLayout={query.data.initialLayout === "empty"}
      layoutGeneration={query.data.layoutGeneration}
      defaultColumns={query.data.fields}
      archiveReferences={query.data.references}
      canEdit={query.data.canEdit}
      canManage={query.data.canManage}
    >
      <OperatingDecisionsWorkspace />
    </SelectionWorkspace>
  );
}
