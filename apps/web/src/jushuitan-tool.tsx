import { CopyableCode, productCodeLabel } from "./copyable-code";
import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Collapse, Input, Select, Space, Table, Tag } from "antd";
import { DeleteOutlined, DownloadOutlined, PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { useSelectionWorkspace } from "./selection-workspace";
import { loadJushuitanMappings, loadJushuitanSources } from "./jushuitan-data";
import {
  buildJushuitanProducts, defaultJushuitanCustomParams, defaultJushuitanSupplierColor,
  formatJushuitanCustomSizeLabel, jushuitanGarmentKind, jushuitanHeaders, resolveJushuitanSizeParams,
  type JushuitanCustomParam, type JushuitanCustomSpec, type JushuitanKind,
  type JushuitanOverride, type JushuitanOverrides, type JushuitanResult, type JushuitanSource,
} from "./jushuitan-products";
import { downloadJushuitanWorkbook } from "./jushuitan-workbook";

const MAX_CUSTOM_PARAMS = 8;
const DEFAULT_PARAM_NAMES = ["长", "宽", "高"];
const cloneParams = (params?: readonly JushuitanCustomParam[]): JushuitanCustomParam[] =>
  params?.length ? params.map(item => ({ name: item.name, value: item.value })) : defaultJushuitanCustomParams();
const nextParamName = (existing: readonly JushuitanCustomParam[]) =>
  DEFAULT_PARAM_NAMES.find(name => !existing.some(item => item.name.trim() === name)) || "";
const ensureCustomSpec = (spec?: JushuitanCustomSpec): JushuitanCustomSpec => ({
  separator: spec?.separator === "*" ? "*" : "×",
  unit: spec?.unit === undefined ? "cm" : spec.unit,
  params: spec?.params?.length ? cloneParams(spec.params) : defaultJushuitanCustomParams(),
  perSize: Boolean(spec?.perSize),
  sizeParams: spec?.sizeParams
    ? Object.fromEntries(Object.entries(spec.sizeParams).map(([key, list]) => [key, cloneParams(list)]))
    : undefined,
});

export function JushuitanTool({ getSelectedIds }: { getSelectedIds: () => Promise<string[]> }) {
  const { api, archiveReferences } = useSelectionWorkspace();
  const { message } = App.useApp();
  const selected = useRef(getSelectedIds);
  selected.current = getSelectedIds;
  const active = useRef(true), lock = useRef(false);
  const [ids, setIds] = useState<string[]>([]);
  const [sources, setSources] = useState<JushuitanSource[]>([]);
  const [overrides, setOverrides] = useState<JushuitanOverrides>({});
  const [result, setResult] = useState<JushuitanResult | null>(null);
  // 开启「仅看需处理款」时固定当时的款式 ID 快照，编辑期间卡片保持暂留不消失、不丢焦点
  const [filteredIds, setFilteredIds] = useState<string[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const run = async (label: string, work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(label); setError("");
    try { await work(); }
    catch (e) { if (active.current) { setError((e as Error).message); setResult(null); } }
    finally { lock.current = false; if (active.current) setBusy(""); }
  };
  const read = () => run("正在读取选中款号…", async () => {
    setResult(null); setSources([]); setIds([]); setOverrides({}); setFilteredIds(null);
    const nextIds = await selected.current();
    const fresh = await loadJushuitanSources(nextIds, api, archiveReferences);
    if (active.current) { setIds(nextIds); setSources(fresh); }
  });
  useEffect(() => {
    active.current = true;
    void read();
    return () => { active.current = false; };
  }, []);
  const calculate = async () => {
    const [fresh, mappings] = await Promise.all([loadJushuitanSources(ids, api, archiveReferences), loadJushuitanMappings()]);
    const generated = buildJushuitanProducts(fresh, mappings, overrides);
    if (active.current) setSources(fresh);
    return generated;
  };
  const generate = () => run("正在生成建档资料…", async () => {
    const generated = await calculate();
    if (active.current) setResult(generated);
  });
  const download = () => run("正在核验并导出…", async () => {
    if (!result || result.issues.some(issue => issue.severity === "error")) return;
    const verified = await calculate();
    if (JSON.stringify(verified) !== JSON.stringify(result)) {
      throw Error("表格资料、查看权限或颜色尺码映射已变化，请核对后重新生成");
    }
    if (!active.current) return;
    await downloadJushuitanWorkbook(verified.rows);
    if (active.current) message.success(`已导出 ${verified.styleCount} 款、${verified.rows.length} 条商品资料`);
  });
  const update = (id: string, value: JushuitanOverride) => {
    setOverrides(current => ({ ...current, [id]: { ...current[id], ...value } }));
    setResult(null); setError("");
  };
  const changeKind = (id: string, kind: JushuitanKind) => {
    setOverrides(current => {
      const existing = current[id];
      return {
        ...current,
        [id]: {
          ...existing,
          kind,
          ...(kind === "custom" ? { customSpec: ensureCustomSpec(existing?.customSpec) } : {}),
        },
      };
    });
    setResult(null); setError("");
  };
  const patchCustomSpec = (id: string, updater: (spec: JushuitanCustomSpec) => JushuitanCustomSpec) => {
    setOverrides(current => {
      const existing = current[id];
      const nextSpec = updater(ensureCustomSpec(existing?.customSpec));
      return { ...current, [id]: { ...existing, kind: "custom", customSpec: nextSpec } };
    });
    setResult(null); setError("");
  };
  const issues = result?.issues || sources.flatMap(source => source.issues);
  const errors = issues.filter(issue => issue.severity === "error");
  const warnings = issues.filter(issue => issue.severity === "warning");
  const errorRowIds = new Set(errors.map(issue => issue.rowId));
  const getEffectiveKind = (source: JushuitanSource) =>
    overrides[source.id]?.kind || jushuitanGarmentKind(source.values.category);
  const hasMissingCustomSpec = (source: JushuitanSource) => {
    if (getEffectiveKind(source) !== "custom") return false;
    const spec = overrides[source.id]?.customSpec;
    if (spec?.perSize && source.sizes.length > 1) {
      return source.sizes.some(size =>
        !formatJushuitanCustomSizeLabel(
          resolveJushuitanSizeParams(spec.sizeParams, size),
          { separator: spec.separator, unit: spec.unit },
        ),
      );
    }
    return !formatJushuitanCustomSizeLabel(spec?.params, { separator: spec?.separator, unit: spec?.unit });
  };
  const needsAttention = (source: JushuitanSource) => {
    if (!getEffectiveKind(source)) return true;
    if (hasMissingCustomSpec(source)) return true;
    if (source.supplierColors.length && source.colors.some(color => {
      const mapped = overrides[source.id]?.supplierColors?.[color] ?? defaultJushuitanSupplierColor(source, color);
      return !mapped || !source.supplierColors.includes(mapped);
    })) return true;
    return errorRowIds.has(source.id);
  };
  const attentionCount = sources.filter(needsAttention).length;
  const pinnedIds = filteredIds !== null ? new Set(filteredIds) : null;
  const visibleSources = pinnedIds
    ? sources.filter(source => pinnedIds.has(source.id) || needsAttention(source))
    : sources;
  const preview = result && !errors.length ? result.rows : [];
  const renderParamRows = (
    source: JushuitanSource,
    params: JushuitanCustomParam[],
    spec: JushuitanCustomSpec,
    scopeLabel: string,
    onChangeParams: (next: JushuitanCustomParam[]) => void,
  ) => {
    const labelText = formatJushuitanCustomSizeLabel(params, { separator: spec.separator, unit: spec.unit });
    return <div className="jushuitan-custom-group" key={scopeLabel}>
      {scopeLabel !== "整款" && <div className="jushuitan-custom-group-head">
        <strong>尺码 {scopeLabel}</strong>
        <span className={`jushuitan-custom-preview${labelText ? "" : " is-empty"}`}>
          {labelText ? `号型预览：${labelText}` : "请填写尺寸数值"}
        </span>
      </div>}
      <div className="jushuitan-custom-rows">
        {params.map((item, index) => <div className="jushuitan-custom-row" key={index}>
          <Input
            size="small"
            className="jushuitan-param-name"
            aria-label={`${source.values.style || source.id} ${scopeLabel} 参数${index + 1}名称`}
            placeholder={DEFAULT_PARAM_NAMES[index] || "参数名"}
            disabled={!!busy}
            value={item.name}
            maxLength={12}
            onChange={event => onChangeParams(params.map((row, i) => i === index ? { ...row, name: event.target.value } : row))}
          />
          <Input
            size="small"
            className="jushuitan-param-value"
            aria-label={`${source.values.style || source.id} ${scopeLabel} 参数${index + 1}数值`}
            placeholder="数值，如 180"
            disabled={!!busy}
            value={item.value}
            maxLength={24}
            onChange={event => onChangeParams(params.map((row, i) => i === index ? { ...row, value: event.target.value } : row))}
          />
          <Button
            size="small"
            type="text"
            aria-label={`删除${source.values.style || source.id} ${scopeLabel} 参数${index + 1}`}
            icon={<DeleteOutlined aria-hidden />}
            disabled={!!busy || params.length <= 1}
            onClick={() => onChangeParams(params.filter((_, i) => i !== index))}
          />
        </div>)}
        {params.length < MAX_CUSTOM_PARAMS && <Button
          size="small"
          type="dashed"
          icon={<PlusOutlined aria-hidden />}
          disabled={!!busy}
          onClick={() => onChangeParams([...params, { name: nextParamName(params), value: "" }])}
        >添加参数</Button>}
      </div>
    </div>;
  };
  return <div className="jushuitan-tool">
    <p className="jushuitan-intro">按标准颜色 × 尺码展开商品，生成与建档模板一致的 38 列资料。先核对颜色对应及号型，再生成并下载 Excel。</p>
    <Space wrap>
      <Tag>{sources.length ? `已选 ${sources.length} 款` : "尚未读取款号"}</Tag>
      <Button aria-label="重新读取选中款号" icon={<ReloadOutlined aria-hidden />} disabled={!!busy} onClick={() => void read()}>重新读取选中款号</Button>
      <Button type="primary" disabled={!sources.length || !!busy} onClick={() => void generate()}>生成建档资料</Button>
      <Button aria-label="下载 Excel" icon={<DownloadOutlined aria-hidden />} disabled={!preview.length || !!busy} onClick={() => void download()}>下载 Excel</Button>
    </Space>
    {busy && <div role="status" className="jushuitan-status">{busy}</div>}
    {error && <Alert type="error" showIcon title={error} />}
    {!!sources.length && <Collapse defaultActiveKey={["options"]} items={[{
      key: "options", label: "颜色对应与号型规则",
      children: <>
        <div className="jushuitan-options-bar">
          <p className="jushuitan-note">两列颜色数量相同时按现有顺序对应，可在此调整；非上/下装可选择「自定义参数」填写多个尺寸（如长×宽cm）。调整仅用于本次文件。</p>
          {sources.length > 1 && (attentionCount > 0 || filteredIds !== null) && <Checkbox
            checked={filteredIds !== null}
            onChange={event => setFilteredIds(event.target.checked ? sources.filter(needsAttention).map(source => source.id) : null)}
          >{attentionCount > 0 ? `仅看需处理款（待处理 ${attentionCount}）` : "仅看需处理款（已全部填妥）"}</Checkbox>}
        </div>
        <div className="jushuitan-options">
          {visibleSources.map(source => {
            const styleLabel = source.values.style || `所选记录 ${source.id}`;
            const effectiveKind = getEffectiveKind(source);
            const customSpec = ensureCustomSpec(overrides[source.id]?.customSpec);
            const usePerSize = Boolean(customSpec.perSize && source.sizes.length > 1);
            const sharedPreview = formatJushuitanCustomSizeLabel(customSpec.params, { separator: customSpec.separator, unit: customSpec.unit });
            const missingSize = !effectiveKind || hasMissingCustomSpec(source);
            return <section className="jushuitan-style" key={source.id}>
              <div className="jushuitan-style-title">
                <strong>{styleLabel}</strong>
                <span>{source.values.category || "未填写三级类目"}</span>
                {missingSize
                  ? <Tag color="warning">待设置号型</Tag>
                  : (pinnedIds?.has(source.id) && !needsAttention(source) ? <Tag color="success">已填妥</Tag> : null)}
                <Select
                  aria-label={`${source.values.style || source.id}号型规则`}
                  placeholder="选择号型规则" disabled={!!busy}
                  value={effectiveKind}
                  options={[
                    { value: "upper", label: "上装（含连衣裙）" },
                    { value: "lower", label: "下装（裙 / 裤）" },
                    { value: "custom", label: "自定义参数（非上/下装）" },
                  ]}
                  onChange={kind => changeKind(source.id, kind)}
                />
              </div>
              {effectiveKind === "custom" && <div className="jushuitan-custom-panel">
                <div className="jushuitan-custom-toolbar">
                  <label>
                    <span>分隔符</span>
                    <Select
                      size="small"
                      aria-label={`${styleLabel}号型分隔符`}
                      disabled={!!busy}
                      value={customSpec.separator}
                      options={[{ value: "×", label: "×" }, { value: "*", label: "*" }]}
                      onChange={separator => patchCustomSpec(source.id, spec => ({ ...spec, separator }))}
                    />
                  </label>
                  <label>
                    <span>单位</span>
                    <Input
                      size="small"
                      className="jushuitan-unit-input"
                      aria-label={`${styleLabel}号型单位`}
                      placeholder="留空不加"
                      disabled={!!busy}
                      maxLength={8}
                      value={customSpec.unit}
                      onChange={event => patchCustomSpec(source.id, spec => ({ ...spec, unit: event.target.value }))}
                    />
                  </label>
                  {source.sizes.length > 1 && <Checkbox
                    disabled={!!busy}
                    checked={usePerSize}
                    onChange={event => patchCustomSpec(source.id, spec => {
                      const nextPerSize = event.target.checked;
                      const nextSizeParams = { ...(spec.sizeParams || {}) };
                      if (nextPerSize) {
                        for (const size of source.sizes) {
                          if (!nextSizeParams[size]?.length) nextSizeParams[size] = cloneParams(spec.params);
                        }
                      }
                      return { ...spec, perSize: nextPerSize, sizeParams: nextSizeParams };
                    })}
                  >按尺码分别填写</Checkbox>}
                  {!usePerSize && <span className={`jushuitan-custom-preview${sharedPreview ? "" : " is-empty"}`}>
                    {sharedPreview ? `号型预览：${sharedPreview}` : "请填写尺寸数值"}
                  </span>}
                </div>
                {usePerSize
                  ? source.sizes.map(size => {
                    const sizeRows = customSpec.sizeParams?.[size]?.length
                      ? customSpec.sizeParams[size]
                      : cloneParams(customSpec.params);
                    return renderParamRows(source, sizeRows, customSpec, size, next =>
                      patchCustomSpec(source.id, spec => ({
                        ...spec,
                        perSize: true,
                        sizeParams: { ...(spec.sizeParams || {}), [size]: next },
                      })),
                    );
                  })
                  : renderParamRows(source, customSpec.params || defaultJushuitanCustomParams(), customSpec, "整款", next =>
                    patchCustomSpec(source.id, spec => ({ ...spec, params: next })),
                  )}
              </div>}
              <div className="jushuitan-colors">
                {source.colors.map(color => <label key={color}>
                  <span>{color} →</span>
                  <Select aria-label={`${source.values.style || source.id} ${color}供应商颜色`} disabled={!!busy || !source.supplierColors.length}
                    placeholder={source.supplierColors.length ? "选择供应商颜色" : "供应商颜色留空"}
                    value={(overrides[source.id]?.supplierColors?.[color] ?? defaultJushuitanSupplierColor(source, color)) || undefined}
                    options={source.supplierColors.map(value => ({ value, label: value }))}
                    onChange={value => update(source.id, { supplierColors: { ...overrides[source.id]?.supplierColors, [color]: value } })}
                  />
                </label>)}
              </div>
            </section>;
          })}
        </div>
      </>,
    }]} />}
    {!!errors.length && <Alert type="error" showIcon title={`有 ${errors.length} 项需要处理，暂不能导出`} description={
      <ul className="jushuitan-issues">{errors.map((issue, index) => <li key={index}>{issue.style}：{issue.message}</li>)}</ul>
    } />}
    {!!warnings.length && <Collapse items={[{
      key: "warnings", label: `${warnings.length} 项字段留空提示（可展开核对）`,
      children: <ul className="jushuitan-issues">{warnings.map((issue, index) => <li key={index}>{issue.style}：{issue.message}</li>)}</ul>,
    }]} />}
    {!!preview.length && <>
      <strong className="jushuitan-result" role="status">已生成 {result!.styleCount} 款、{preview.length} 条商品资料</strong>
      <Table
        size="small" bordered rowKey="key" dataSource={preview.map((values, index) => ({ key: index, values }))}
        columns={jushuitanHeaders.map((header, index) => ({
          title: header, key: String(index), width: [2, 35].includes(index) ? 300 : index === 1 ? 260 : 170,
          fixed: index < 2 ? "left" as const : undefined,
          render: (_: unknown, row: { values: (string | number)[] }) => <span className="jushuitan-value">{productCodeLabel(header) ? <CopyableCode value={row.values[index]} label={header} /> : row.values[index] === "" ? "—" : row.values[index]}</span>,
        }))}
        scroll={{ x: 7040, y: 420 }} pagination={{ pageSize: 20, showSizeChanger: false, showTotal: total => `共 ${total} 条` }}
      />
    </>}
    <p className="jushuitan-note">下载文件用于聚水潭导入；当前表格及库存不会改动。图片、国标码等模板未指定取值的列保留为空。</p>
  </div>;
}
