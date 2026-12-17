import { Tooltip } from "antd";
import { InfoCircleOutlined } from "@ant-design/icons";
import {
  inventoryBarcodeStateSchema,
  inventoryStyleStateSchema,
  type InventoryBarcodeState,
  type InventoryStyleState,
  type InventoryListingCounts,
} from "../../../packages/contracts/src/inventory-summary";
import { inventoryListingLabel } from "./inventory-listing";

export function InventoryStatusCards({
  counts,
  barcodeState,
  styleState,
  loading,
  onBarcodeChange,
  onStyleChange,
}: {
  counts?: InventoryListingCounts;
  barcodeState?: InventoryBarcodeState;
  styleState?: InventoryStyleState;
  loading: boolean;
  onBarcodeChange: (state?: InventoryBarcodeState) => void;
  onStyleChange: (state?: InventoryStyleState) => void;
}) {
  const card = <T extends InventoryStyleState>(
    kind: "barcode" | "style",
    label: string,
    states: readonly T[],
    selected: T | undefined,
    onChange: (value?: T) => void,
  ) => {
    const values = counts?.[kind];
    const countsMap = values as Record<string, number> | undefined;
    const totalKnown = countsMap
      ? states.reduce((sum, s) => sum + Math.max(0, Number(countsMap[s] ?? 0)), 0)
      : 0;
    const listedCount = Number(countsMap?.LISTED ?? 0);
    const partialCount = Number(countsMap?.PARTIAL ?? 0);
    const unpublishedCount = Number(countsMap?.UNPUBLISHED ?? 0);
    const activeCount = kind === "style" ? listedCount + partialCount : listedCount;
    const activeRatio = totalKnown > 0 ? (activeCount / totalKnown) * 100 : 0;
    const listedPct = totalKnown > 0 ? (listedCount / totalKnown) * 100 : 0;
    const partialPct = totalKnown > 0 ? (partialCount / totalKnown) * 100 : 0;
    const unpublishedPct = totalKnown > 0 ? (unpublishedCount / totalKnown) * 100 : 0;

    return (
      <div
        className="inventory-status-card"
        role="group"
        aria-label={`${label}筛选`}
        aria-busy={loading}
      >
        <div className="inventory-status-card-row">
          <div className="inventory-status-card-heading">
            <strong>{label}</strong>
            <Tooltip
              title={
                <>
                  <div>
                    按当前搜索及罗盘匹配范围统计全部分页，
                    {kind === "barcode" ? "同款完整条码" : "款号"}
                    去重计数，不是库存件数。
                  </div>
                  <div>
                    卡片数量不随状态点击变化；两组可组合筛选，再次点击已选状态取消。
                  </div>
                  <div>
                    货号、款号汇总仅包含满足状态筛选的条码；款号状态仍按平台该款全部已采集条码判定。
                  </div>
                  {values && (
                    <div>
                      另有 {values.other.toLocaleString("zh-CN")} 个
                      {kind === "barcode" ? "条码" : "款号"}
                      未归入以上状态（如待更新、未匹配、查询失败或不存在）。
                    </div>
                  )}
                </>
              }
            >
              <InfoCircleOutlined tabIndex={0} aria-label={`${label}统计说明`} />
            </Tooltip>
          </div>
          <div className="inventory-status-card-options">
            {states.map((state) => {
              const count = countsMap?.[state];
              const display = count == null ? "—" : count.toLocaleString("zh-CN");
              return (
                <button
                  type="button"
                  key={state}
                  className={`inventory-status-choice inventory-status-${state.toLowerCase()}`}
                  aria-label={`${label}：${inventoryListingLabel(state)}（${display}）`}
                  aria-pressed={selected === state}
                  disabled={loading || (!values && selected !== state)}
                  onClick={() => onChange(selected === state ? undefined : state)}
                >
                  <span className="inventory-status-dot" aria-hidden="true" />
                  <span>{inventoryListingLabel(state)}</span>
                  <strong>{display}</strong>
                </button>
              );
            })}
          </div>
          {values && totalKnown > 0 && (
            <Tooltip
              title={
                kind === "style"
                  ? `上线 ${listedPct.toFixed(1)}% · 部分上线 ${partialPct.toFixed(1)}% · 未发布 ${unpublishedPct.toFixed(1)}%（合计 ${totalKnown.toLocaleString("zh-CN")} 款）`
                  : `上线 ${listedPct.toFixed(1)}% · 未发布 ${unpublishedPct.toFixed(1)}%（合计 ${totalKnown.toLocaleString("zh-CN")} 条码）`
              }
            >
              <div className="inventory-status-meter" aria-hidden="true">
                <div className="inventory-status-meter-head">
                  <span>{kind === "style" ? "在售占比" : "上线占比"}</span>
                  <strong>{activeRatio.toFixed(1)}%</strong>
                </div>
                <div className="inventory-status-meter-track">
                  {listedPct > 0 && (
                    <span
                      className="inventory-status-meter-seg is-listed"
                      style={{ width: `${Math.max(listedPct, 2)}%` }}
                    />
                  )}
                  {partialPct > 0 && (
                    <span
                      className="inventory-status-meter-seg is-partial"
                      style={{ width: `${Math.max(partialPct, 2)}%` }}
                    />
                  )}
                  {unpublishedPct > 0 && (
                    <span
                      className="inventory-status-meter-seg is-unpublished"
                      style={{ width: `${Math.max(unpublishedPct, 1.5)}%` }}
                    />
                  )}
                </div>
              </div>
            </Tooltip>
          )}
        </div>
      </div>
    );
  };
  return (
    <div className="inventory-status-cards">
      {card(
        "barcode",
        "条码状态",
        inventoryBarcodeStateSchema.options,
        barcodeState,
        onBarcodeChange,
      )}
      {card(
        "style",
        "款号状态",
        inventoryStyleStateSchema.options,
        styleState,
        onStyleChange,
      )}
    </div>
  );
}
