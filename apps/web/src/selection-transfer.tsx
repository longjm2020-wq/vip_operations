import { Table } from "./code-table";
import { useMemo, useRef, useState } from "react";
import { Alert, App, Button, Dropdown, Input, Modal, Radio, Space, Tag, Tooltip, Upload } from "antd";
import { ArrowLeftOutlined, ArrowRightOutlined, CloseOutlined, DownOutlined, DownloadOutlined, InboxOutlined, PlusOutlined, SettingOutlined, UploadOutlined } from "@ant-design/icons";
import { useSelectionWorkspace } from "./selection-workspace";
import { downloadSelectionWorkbook, parseSelectionWorkbook } from "./selection-workbook";
import { formatSelectionImportError } from "./selection-import-diagnostics";
import { downloadVisibleSelectionWorkbook, visibleSelectionWorkbookFields } from "./selection-visible-workbook";
import { selectionLayoutSnapshotSchema, type SelectionField } from "../../../packages/contracts/src/selection-layout.js";
import {
  defaultSelectionImportTemplateLabels,
  isDefaultSelectionImportTemplateLabels,
  normalizeSelectionImportTemplateLabels,
  selectionImportHeader,
  selectionImportLimits,
  selectionImportReadonlyFieldTypes,
  selectionImportTemplateFieldBuiltinKey,
  selectionImportTemplateFields,
  selectionImportTemplateIdentity,
} from "../../../packages/contracts/src/selection-import-template.js";
import { prepareUpload, readUpload } from "./upload-file";
import type { Row } from "./shared";

export { fetchSelectionRows } from "./selection-data";
import { fetchSelectionRows } from "./selection-data";
const importFileLimitMb = selectionImportLimits.maxFileBytes / (1024 * 1024);

type ExistingStrategy = "OVERWRITE" | "SKIP";
type ImportPreviewRow = {
  values: Row;
  id?: string;
  expectedUpdatedAt?: string;
  operation: "CREATE" | "UPDATE" | "SKIP";
  changedFields: string[];
};
type ImportPlan = {
  rows: ImportPreviewRow[];
  fields: { header: string; key: string; label: string; type: string; isNew: boolean }[];
  fieldRevision: string;
  layoutRevision: number;
  created: number;
  updated: number;
  skipped: number;
};
function isImportPlan(value: unknown): value is ImportPlan {
  if (!value || typeof value !== "object") return false;
  const plan = value as Partial<ImportPlan>;
  return Array.isArray(plan.rows) && plan.rows.every(row => row && typeof row === "object" &&
    row.values && typeof row.values === "object" && !Array.isArray(row.values) && typeof row.values.xutiStyleNo === "string" && !!row.values.xutiStyleNo.trim() &&
    ["CREATE", "UPDATE", "SKIP"].includes(row.operation) && Array.isArray(row.changedFields) && row.changedFields.every(field => typeof field === "string")) &&
    Array.isArray(plan.fields) && plan.fields.every(field => field && typeof field === "object" &&
      [field.header, field.key, field.label, field.type].every(text => typeof text === "string" && !!text) && typeof field.isNew === "boolean") &&
    typeof plan.fieldRevision === "string" && /^[a-f0-9]{32}$/.test(plan.fieldRevision) &&
    [plan.layoutRevision, plan.created, plan.updated, plan.skipped].every(count => typeof count === "number" && Number.isInteger(count) && count >= 0);
}

export function SelectionTransfer({ canEdit, blocked, selectedRows, filteredRows, columns, tableColumns, importTemplateColumns, onImportTemplateColumnsChange, ensureLayoutSaved, query, onImported }: {
  canEdit: boolean;
  blocked: boolean;
  selectedRows: Row[];
  filteredRows?: Row[];
  columns: SelectionField[];
  tableColumns?: SelectionField[];
  importTemplateColumns?: string[] | null;
  onImportTemplateColumnsChange?: (columns: string[] | null) => void;
  ensureLayoutSaved: () => Promise<boolean>;
  query: string;
  onImported: () => void | Promise<void>;
}) {
  const { api, title, archiveReferences } = useSelectionWorkspace();
  const { message } = App.useApp();
  const loadLock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [records, setRecords] = useState<Row[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [existingStrategy, setExistingStrategy] = useState<ExistingStrategy | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [customFieldName, setCustomFieldName] = useState("");
  const [configError, setConfigError] = useState("");
  const [localTemplateColumns, setLocalTemplateColumns] = useState<string[] | null>(null);
  const key = useRef("");

  const effectiveTemplateSource = onImportTemplateColumnsChange ? importTemplateColumns : localTemplateColumns;
  const templateLabels = useMemo(
    () => normalizeSelectionImportTemplateLabels(effectiveTemplateSource),
    [effectiveTemplateSource],
  );
  const isDefaultTemplate = useMemo(
    () => isDefaultSelectionImportTemplateLabels(templateLabels),
    [templateLabels],
  );
  const templateIdentities = useMemo(
    () => new Set(templateLabels.map(selectionImportTemplateIdentity)),
    [templateLabels],
  );
  const sourceTableColumns = useMemo(
    () => (tableColumns || columns).filter(field => !field.deleted),
    [tableColumns, columns],
  );
  const readonlyTableLabels = useMemo(() => {
    const labels = new Set<string>();
    for (const field of sourceTableColumns) {
      const fieldType = field.type || field.fallbackType || "text";
      if (selectionImportReadonlyFieldTypes.has(fieldType)) labels.add(field.label.trim());
    }
    return labels;
  }, [sourceTableColumns]);
  const importableTableColumns = useMemo(
    () => sourceTableColumns.filter(field => !selectionImportReadonlyFieldTypes.has(field.type || field.fallbackType || "text")),
    [sourceTableColumns],
  );
  const tableAliasByBuiltinKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const field of importableTableColumns) {
      const builtinKey = selectionImportTemplateFieldBuiltinKey(field.key);
      if (!builtinKey) continue;
      const defaultDef = selectionImportTemplateFields.find(item => item.builtinKey === builtinKey);
      if (defaultDef && field.label.trim() !== defaultDef.label) {
        map.set(builtinKey, field.label.trim());
      }
    }
    return map;
  }, [importableTableColumns]);
  const missingDefaultLabels = useMemo(
    () => defaultSelectionImportTemplateLabels.filter(label => !templateIdentities.has(selectionImportTemplateIdentity(label))),
    [templateIdentities],
  );
  const extraTableFields = useMemo(() => {
    const seen = new Set<string>();
    const list: { key: string; label: string }[] = [];
    for (const field of importableTableColumns) {
      if (selectionImportTemplateFieldBuiltinKey(field.key)) continue;
      const label = field.label.trim();
      if (!label || label.length > 40) continue;
      const identity = selectionImportTemplateIdentity(label);
      if (templateIdentities.has(identity) || seen.has(identity)) continue;
      seen.add(identity);
      list.push({ key: field.key, label });
    }
    return list;
  }, [importableTableColumns, templateIdentities]);

  const applyTemplateLabels = (next: string[]) => {
    const normalized = normalizeSelectionImportTemplateLabels(next);
    const payload = isDefaultSelectionImportTemplateLabels(normalized) ? null : normalized;
    if (onImportTemplateColumnsChange) onImportTemplateColumnsChange(payload);
    else setLocalTemplateColumns(payload);
    setConfigError("");
  };
  const removeTemplateLabel = (label: string) => {
    if (selectionImportTemplateIdentity(label) === "builtin:xutiStyleNo") return;
    applyTemplateLabels(templateLabels.filter(item => item !== label));
  };
  const moveTemplateLabel = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= templateLabels.length) return;
    const next = [...templateLabels];
    [next[index], next[target]] = [next[target], next[index]];
    applyTemplateLabels(next);
  };
  const addTemplateLabel = (label: string) => {
    const trimmed = label.trim();
    if (!trimmed) { setConfigError("请输入字段名称"); return false; }
    if (trimmed.length > 40) { setConfigError("字段名称最多 40 个字符"); return false; }
    if (templateLabels.length >= selectionImportLimits.maxColumns) {
      setConfigError(`模板最多支持 ${selectionImportLimits.maxColumns} 个字段`);
      return false;
    }
    const identity = selectionImportTemplateIdentity(trimmed);
    if (templateIdentities.has(identity)) {
      const existing = templateLabels.find(item => selectionImportTemplateIdentity(item) === identity);
      setConfigError(existing && existing !== trimmed ? `与模板中「${existing}」表示同一字段` : `字段「${trimmed}」已在模板中`);
      return false;
    }
    if (readonlyTableLabels.has(trimmed)) {
      setConfigError(`「${trimmed}」为系统只读字段，不能加入导入模板`);
      return false;
    }
    const matchedDef = selectionImportHeader(trimmed);
    const aliasOwner = [...tableAliasByBuiltinKey.entries()].find(([, alias]) => alias === trimmed);
    if (!matchedDef && aliasOwner) {
      const ownerDef = selectionImportTemplateFields.find(item => item.builtinKey === aliasOwner[0]);
      if (ownerDef && templateIdentities.has(`builtin:${aliasOwner[0]}`)) {
        setConfigError(`「${trimmed}」在本表对应默认字段「${ownerDef.label}」，无需重复添加`);
        return false;
      }
    }
    applyTemplateLabels([...templateLabels, matchedDef?.builtinKey ? matchedDef.label : trimmed]);
    return true;
  };
  const addCustomTemplateField = () => {
    if (addTemplateLabel(customFieldName)) setCustomFieldName("");
  };
  const matchTableTemplateFields = () => {
    const labels: string[] = [];
    for (const field of importableTableColumns) {
      const builtinKey = selectionImportTemplateFieldBuiltinKey(field.key);
      if (builtinKey) {
        const def = selectionImportTemplateFields.find(item => item.builtinKey === builtinKey);
        if (def) labels.push(def.label);
      } else {
        labels.push(field.label.trim());
      }
    }
    applyTemplateLabels(labels);
  };
  const download = async (template: boolean) => {
    if (busy || loadLock.current) return;
    loadLock.current = true;
    setBusy(true); setError(""); setResult("");
    try {
      if (template) { await downloadSelectionWorkbook([], true, templateLabels); return; }
      if (!(await ensureLayoutSaved())) throw Error("请先处理未保存或冲突的字段设置，再导出");
      const records = [...selectedRows];
      if (!records.length) {
        records.push(...(filteredRows ?? (await fetchSelectionRows(query,undefined,undefined,undefined,api)).data));
      }
      const [freshRows, layout] = await Promise.all([
        fetchSelectionRows("",undefined,undefined,undefined,api),
        api("/style-selections/layout-preferences?shared=true"),
      ]);
      const preferences = selectionLayoutSnapshotSchema.parse(layout.data).preferences;
      const exportColumns = visibleSelectionWorkbookFields(columns, preferences);
      const fresh = new Map(freshRows.data.map((row:Row) => [String(row.id),row]));
      for (let index=0;index<records.length;index++) {
        const row = fresh.get(String(records[index].id));
        if (!row) throw Error("导出范围已变化，请刷新后重新选择");
        records[index] = row;
      }
      await downloadVisibleSelectionWorkbook(records, exportColumns, title, { archiveReferences });
    } catch (e) { if (template) setError((e as Error).message); else message.error((e as Error).message); }
    finally { loadLock.current = false; setBusy(false); }
  };
  const preview = async (source: Row[], strategy: ExistingStrategy) => {
    if (!(await ensureLayoutSaved())) throw Error("请先处理未保存或冲突的字段设置，再导入");
    // Keep the parsed rows for policy changes and retries. Uploaded images are
    // replaced in this cache, so changing the policy does not upload them again.
    const uploaded = new Map<string, string>();
    for (const row of source) for (const image of [...(row.images || []), ...(row.labelImages || [])]) {
        if (!image.url.startsWith("data:image/")) continue;
        const original = image.url;
        const cached = uploaded.get(original);
        if (cached) { image.url = cached; continue; }
        const [header, base64] = image.url.split(","), mime = header.slice(5, header.indexOf(";"));
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        const file = await prepareUpload(new File([bytes], "import-image." + mime.split("/")[1], { type: mime }));
        image.url = (await api("/style-selections/images", "POST", { data: await readUpload(file) })).data.url;
        uploaded.set(original, image.url);
    }
    let response: unknown;
    try { response = (await api("/style-selections/import/preview", "POST", { rows: source, existingStrategy: strategy })).data; }
    catch (error) { throw Error(formatSelectionImportError(error, source)); }
    if (!isImportPlan(response)) throw Error("导入服务正在更新，请刷新后重新预览");
    setPlan(response);
    key.current = crypto.randomUUID();
  };
  const load = async (file: File) => {
    if (!canEdit || blocked || busy || loadLock.current) return;
    loadLock.current = true;
    setOpen(true); setBusy(true); setError(""); setResult(""); setPlan(null); setRecords(null); setFileName("");
    try {
      if (!/\.xlsx$/i.test(file.name) || file.size > selectionImportLimits.maxFileBytes) throw Error(`请选择不超过 ${importFileLimitMb} MB 的 .xlsx 文件`);
      const parsed = await parseSelectionWorkbook(await file.arrayBuffer());
      setRecords(parsed); setFileName(file.name);
      if (existingStrategy) await preview(parsed, existingStrategy);
    } catch (e) { setError((e as Error).message); }
    finally { loadLock.current = false; setBusy(false); }
  };
  const refreshPreview = async (strategy: ExistingStrategy) => {
    if (!canEdit || blocked || busy || loadLock.current) return;
    setExistingStrategy(strategy); setPlan(null); setError(""); setResult("");
    if (!records) return;
    loadLock.current = true; setBusy(true);
    try { await preview(records, strategy); }
    catch (e) { setError((e as Error).message); }
    finally { loadLock.current = false; setBusy(false); }
  };
  const commit = async () => {
    if (!plan || !existingStrategy || !canEdit || blocked || busy || loadLock.current) return;
    loadLock.current = true;
    setBusy(true); setError("");
    try {
      if (!(await ensureLayoutSaved())) throw Error("请先处理未保存或冲突的字段设置，再导入");
      const response = await api("/style-selections/import", "POST", { rows: plan.rows, existingStrategy, fields: plan.fields, fieldRevision: plan.fieldRevision, layoutRevision: plan.layoutRevision }, key.current);
      setResult(`导入完成：新增 ${response.data.created} 款，覆盖更新 ${response.data.updated} 款，不覆盖 ${response.data.skipped ?? 0} 款`);
      setPlan(null); setRecords(null); setFileName("");
      try { await onImported(); }
      catch { message.warning("资料已导入，表格刷新失败，请刷新页面查看最新字段和资料"); }
    } catch (e) { setError(formatSelectionImportError(e, records)); }
    finally { loadLock.current = false; setBusy(false); }
  };
  const closeImport = () => { if (busy || loadLock.current) return; setOpen(false); setPlan(null); setRecords(null); setFileName(""); setExistingStrategy(null); setConfigOpen(false); setCustomFieldName(""); setConfigError(""); };
  const openImport = () => { if (busy || loadLock.current) return; setPlan(null); setRecords(null); setFileName(""); setExistingStrategy(null); setError(""); setResult(""); setConfigError(""); setCustomFieldName(""); setOpen(true); };
  return <><Space size={8}>
    <Dropdown trigger={["click"]} disabled={busy} menu={{ items: [{ key: "excel", label: "从 Excel 导入商品" }], onClick: openImport }}><Button aria-label="导入" disabled={busy} icon={<DownloadOutlined />}>导入 <DownOutlined /></Button></Dropdown>
    <Tooltip title={blocked ? "请先处理未保存的修改" : selectedRows.length ? `导出勾选的 ${selectedRows.length} 款` : "导出当前筛选下的全部款式"}><Dropdown trigger={["click"]} disabled={busy || blocked} menu={{ items: [{ key: "excel", label: "导出 Excel" }], onClick: () => { void download(false); } }}><Button aria-label="导出" disabled={busy || blocked} icon={<UploadOutlined />}>导出 <DownOutlined /></Button></Dropdown></Tooltip>
  </Space>
    <Modal title="从 Excel 导入商品" width={960} open={open} maskClosable={!busy} closable={!busy} keyboard={!busy} onCancel={closeImport} footer={<Space><Button disabled={busy} onClick={closeImport}>关闭</Button>{plan && <Button type="primary" loading={busy} disabled={!canEdit || blocked} onClick={() => void commit()}>确认导入</Button>}</Space>}>
      <div className="selection-import-guide">
        <span>{isDefaultTemplate ? "模板包含24个默认字段。序缇款号必填，可只导入款号和任意单列或多列资料；创建时间支持日期及日期时间，覆盖时更新本次填写的值。未提供的字段和空白值保留原值。" : `当前模板已配置 ${templateLabels.length} 个字段（含必填「序缇款号」）。可只导入款号和任意单列或多列资料；未提供的字段和空白值保留原值。`}</span>
        <div className="selection-import-guide-actions">
          <Button icon={<SettingOutlined />} disabled={busy} aria-expanded={configOpen} onClick={() => { setConfigOpen(value => !value); setConfigError(""); }}>{configOpen ? "收起字段配置" : isDefaultTemplate ? "配置模板字段" : `配置模板字段（${templateLabels.length}）`}</Button>
          <Button icon={<DownloadOutlined />} disabled={busy} onClick={() => void download(true)}>下载模板</Button>
        </div>
      </div>
      {configOpen && <section className="selection-import-template-panel" aria-label="导入模板字段配置">
        <div className="selection-import-template-head">
          <Space size={8} wrap>
            <strong>模板字段配置</strong>
            <Tag>{`共 ${templateLabels.length} 列`}</Tag>
            {!isDefaultTemplate && <Tag color="blue">已自定义</Tag>}
          </Space>
          <Space size={8} wrap>
            {importableTableColumns.length > 0 && <Button size="small" disabled={busy} onClick={matchTableTemplateFields}>匹配本表字段</Button>}
            <Button size="small" disabled={busy || isDefaultTemplate} onClick={() => applyTemplateLabels([...defaultSelectionImportTemplateLabels])}>恢复默认</Button>
          </Space>
        </div>
        <div className="selection-import-template-section">
          <div className="selection-import-template-label"><span>当前模板字段（按导出顺序，序缇款号必填）</span></div>
          <div className="selection-import-template-chips">
            {templateLabels.map((label, index) => {
              const builtinKey = selectionImportHeader(label)?.builtinKey;
              const isRequired = builtinKey === "xutiStyleNo";
              const alias = builtinKey ? tableAliasByBuiltinKey.get(builtinKey) : undefined;
              return <span key={label} className={`selection-import-chip${isRequired ? " is-required" : ""}`}>
                <span className="selection-import-chip-order">{index + 1}</span>
                <span className="selection-import-chip-name">{label}</span>
                {alias && <span className="selection-import-chip-alias">{alias}</span>}
                {isRequired && <span className="selection-import-chip-badge">必填</span>}
                <button type="button" className="selection-import-chip-btn" aria-label={`左移模板字段${label}`} disabled={busy || index === 0} onClick={() => moveTemplateLabel(index, -1)}><ArrowLeftOutlined /></button>
                <button type="button" className="selection-import-chip-btn" aria-label={`右移模板字段${label}`} disabled={busy || index === templateLabels.length - 1} onClick={() => moveTemplateLabel(index, 1)}><ArrowRightOutlined /></button>
                {!isRequired && <button type="button" className="selection-import-chip-btn is-remove" aria-label={`移除模板字段${label}`} disabled={busy} onClick={() => removeTemplateLabel(label)}><CloseOutlined /></button>}
              </span>;
            })}
          </div>
        </div>
        {missingDefaultLabels.length > 0 && <div className="selection-import-template-section">
          <div className="selection-import-template-label">
            <span>从默认字段补充（点击加入）</span>
            <Button type="link" size="small" disabled={busy} onClick={() => applyTemplateLabels([...templateLabels, ...missingDefaultLabels])}>补齐全部默认字段</Button>
          </div>
          <div className="selection-import-template-chips">
            {missingDefaultLabels.map(label => <button key={label} type="button" className="selection-import-chip is-candidate" aria-label={`添加模板字段${label}`} disabled={busy} onClick={() => { void addTemplateLabel(label); }}><PlusOutlined /><span>{label}</span></button>)}
          </div>
        </div>}
        {extraTableFields.length > 0 && <div className="selection-import-template-section">
          <div className="selection-import-template-label">
            <span>从本表已有字段新增（点击加入）</span>
            <Button type="link" size="small" disabled={busy} onClick={() => applyTemplateLabels([...templateLabels, ...extraTableFields.map(field => field.label)])}>全部加入</Button>
          </div>
          <div className="selection-import-template-chips">
            {extraTableFields.map(field => <button key={field.key} type="button" className="selection-import-chip is-candidate" aria-label={`添加模板字段${field.label}`} disabled={busy} onClick={() => { void addTemplateLabel(field.label); }}><PlusOutlined /><span>{field.label}</span></button>)}
          </div>
        </div>}
        <div className="selection-import-template-section">
          <div className="selection-import-template-label"><span>新增自定义字段</span></div>
          <div className="selection-import-template-add">
            <Input aria-label="新增模板字段名称" maxLength={40} placeholder="输入自定义字段名称（1~40字），按 Enter 添加" value={customFieldName} disabled={busy} onChange={event => { setCustomFieldName(event.target.value); if (configError) setConfigError(""); }} onPressEnter={addCustomTemplateField} />
            <Button icon={<PlusOutlined />} disabled={busy} onClick={addCustomTemplateField}>添加字段</Button>
          </div>
          {configError && <p className="selection-import-template-error" role="alert">{configError}</p>}
          <p className="selection-import-template-hint">配置按当前账号和表格自动保存；下载的模板将严格按上方字段与顺序生成，不含图片的模板会自动省略对应图片明细工作表。</p>
        </div>
      </section>}
      <div className="selection-import-strategy">
        <strong>相同序缇款号的处理方式</strong>
        <Radio.Group value={existingStrategy} disabled={!canEdit || blocked || busy} onChange={event => void refreshPreview(event.target.value as ExistingStrategy)}>
          <Radio value="SKIP">不覆盖，保留已有款全部资料</Radio>
          <Radio value="OVERWRITE">覆盖，仅更新本次填写的字段</Radio>
        </Radio.Group>
        <p>请选择一种方式后预览，新款均会新增。新表头导入为默认字段之后的自定义字段，初始仅本人可见，确认导入时才创建。</p>
      </div>
      <Upload.Dragger className="selection-import-upload" accept=".xlsx" multiple={false} showUploadList={false} disabled={!canEdit || busy || blocked} beforeUpload={file => { void load(file); return false; }}>
        <p className="ant-upload-drag-icon"><InboxOutlined /></p>
        <p className="ant-upload-text">点击或拖拽 Excel 文件到这里上传</p>
        <p className="ant-upload-hint">仅支持 .xlsx 文件，不超过 {importFileLimitMb} MB，每次最多 {selectionImportLimits.maxRows} 款</p>
      </Upload.Dragger>
      {(!canEdit || blocked) && <p>{!canEdit ? "当前账号仅可下载模板，导入资料需要编辑权限。" : "请先处理表格中未保存的修改，再上传文件。"}</p>}
      {busy && !plan && <p>正在处理表格资料…</p>}
      {records && <div className="selection-import-file"><span>已读取：{fileName} · {records.length} 款</span>{existingStrategy ? <Button size="small" disabled={busy || blocked || !canEdit} onClick={() => void refreshPreview(existingStrategy)}>重新预览</Button> : <span>请选择已有款处理方式以生成预览。</span>}</div>}
      {error && <Alert type="error" showIcon title={error} />}
      {result && <Alert type="success" showIcon title={result} />}
      {plan && <><p>新增 {plan.created} 款，覆盖更新 {plan.updated} 款，不覆盖 {plan.skipped} 款。覆盖时填写图片或洗唛/吊牌图会分别替换对应图片；空白保留原值。确认后整批写入，任一冲突则整批不写入。</p>
        {plan.fields.some(field => field.isNew) && <Alert type="info" showIcon title="确认导入时新增自定义字段" description={<><span>排在模板默认字段之后，初始仅本人可见：</span>{plan.fields.filter(field => field.isNew).map(field => <Tag key={field.key}>{field.label}</Tag>)}</>} />}
        <Table size="small" rowKey={row => row.values.xutiStyleNo} dataSource={plan.rows} pagination={{ pageSize: 8 }} columns={[{ title: "序缇款号", render: (_, row) => row.values.xutiStyleNo }, { title: "操作", render: (_, row) => row.operation === "CREATE" ? "新增" : row.operation === "UPDATE" ? "覆盖更新" : "不覆盖" }, { title: "本次写入字段", render: (_, row) => row.operation === "SKIP" ? "保留已有款全部资料" : (row.operation === "CREATE" ? ["序缇款号", ...row.changedFields] : row.changedFields).join("、") || "内容与现值相同" }]} />
      </>}
    </Modal></>;
}
