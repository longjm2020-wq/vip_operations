import { CopyCodeButton, productCodeLabel } from "./copyable-code";
import { SelectionMigration } from "./selection-migration";
import { ArchiveReferenceCell, archiveReferenceKey } from "./selection-archive-fields";
import { PageSearch, PageSearchInput } from "./page-search";
import { SelectionImageSearch } from "./selection-image-search";
import { SelectionTitleAi, type SelectionTitleAiRow } from "./selection-title-ai";
import { SelectionStandardsAi } from "./selection-standards-ai";
import { standardsFieldKind } from "../../../packages/contracts/src/selection-standards-ai.js";
import { selectionTitleTargetEligible, type SelectionTitleAIMode } from "../../../packages/contracts/src/selection-title-ai.js";
import {SelectionFieldManager,SelectionFieldInput} from "./selection-field-manager";
import { SelectionProtectionControl, editableSelectionCell, readableSelectionCell } from "./selection-protection";
import { SelectionOrganization } from "./selection-organization";
import { SelectionFixedOrder } from "./selection-fixed-order";
import { SelectionColumnGroupManager, SelectionColumnGroupTabs, selectionColumnGroupsKey, storedSelectionColumnGroups } from "./selection-column-groups";
import { restrictSelectionReadonlyLayout } from "./selection-layout-storage";
import { SelectionLayoutLoading, SelectionLayoutStatus, useSelectionLayoutPreferences, type SelectionLayoutController } from "./selection-layout-preferences";
import { migrateSelectionLayout } from "./selection-layout-storage";
import { selectionDefaultLayoutSort } from "../../../packages/contracts/src/selection-layout";
import { parseFieldTypeCatalog } from "./selection-type-catalog";
import { SelectionColumnWidthModal } from "./selection-column-width";
import { SelectionTextDetail } from "./selection-text-detail";
import { SelectionTextLengthStatus } from "./selection-text-length";
import { fieldTextLengthError } from "../../../packages/contracts/src/selection-field-validation";
import { selectionImageColorValues } from "../../../packages/contracts/src/selection-image-colors";
import { standardImageColors, type StandardImageColors } from "./selection-image-color-cleanup-plan";
import { SelectionImageColorCleanup } from "./selection-image-color-cleanup";
import { useSelectionDrag } from "./selection-drag";
import { reorderSelectionItems } from "./selection-reorder";
import { columnPinMenuEntries, dragColumnSelection, nextColumnSelection } from "./table-column-selection";
import { parseSelectionSearch,matchesSelectionSearch } from "./selection-style-search";
import {resetFieldTypes,fieldValueError,fieldImages,defaultImageConfig,systemField,type SelectionField} from "./selection-field-types";
import { selectionSystemPlaceholder, selectionSystemValue } from "./selection-system-fields";
import { hasSelectionCreationTimeDraft, selectionCreationTimeComparable, selectionCreationTimeError, selectionCreationTimeForSave, selectionCreationTimeValue, withSelectionCreationTime } from "./selection-creation-time";
import { useSelectionRowWindow } from "./selection-row-window";
import { selectionRowNumbers } from "./selection-row-number";
import { SelectionStatistics } from "./selection-statistics";
import { useSelectionTableHistory } from "./selection-table-history";
import { SelectionOperationHints } from "./table-operation-hints";
import { TableFindReplace, type TableFindCell, type TableFindChange, type TableFindOptions } from "./table-find-replace";
import { selectionReplacementError, selectionReplacementValue } from "./selection-find-replace";
import { queryClient as rootQueryClient } from "./api";
import { SelectionCollaborators, collaboratorColor } from "./selection-collaborators";
import { SelectionCollections } from "./selection-collections";
import { CollectionStockEditor } from "./selection-collection-stock";
import { SelectionPhotoQr } from "./selection-photo-qr";
import { SelectionToolbox } from "./selection-toolbox";
import { SelectionFilterPanel } from "./selection-filter-panel";
import { shouldAdoptSharedView } from "./selection-shared-view";
import type { SelectionView } from "../../../packages/contracts/src/selection-view";
import type { CollectionStock } from "../../../packages/contracts/src/selection-collection";
import { selectionImageLinks } from "./selection-image-links";
import { SelectionSafeImage } from "./selection-safe-image";
import { copySelectionImage, copySelectionImageAddress, downloadSelectionImage } from "./selection-image-actions";
import { copySelectionRangeImage } from "./selection-range-image";
import { buildSelectionRangeImageTable, selectionRangeHeaderText } from "./selection-range-image-model";
import { SelectionImagePreview, selectionImageContextItems as imageContextItems } from "./selection-image-preview";
import { choiceDisplayText, choiceClipboardText } from "./selection-choice-display";
import { joinChoiceValues, splitChoiceValues, isEncodedChoiceValue } from "./selection-field-types";
import { SelectionChoiceCell } from "./selection-choice-tags";
import { SelectionInlineTags } from "./selection-inline-tags";
import { parseSelectionClipboard, planSelectionPaste } from "./selection-clipboard";
import { officeClipboardHtml, type OfficeClipboardCell } from "./selection-office-clipboard";
import { SelectionOfficeCopy, type OfficeCopyRequest } from "./selection-office-copy";
import { selectionClipboardImages, selectionTextPasteTarget } from "./selection-image-clipboard";
import { duplicateStyleCounts, selectionStyleKey } from "./selection-duplicates";
import { SelectionFormatModal, type FormatPatch } from "./selection-format-modal";
import { formatSelectionValue } from "../../../packages/contracts/src/selection-format";
import { memo, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, App, Button, Card, Checkbox, Empty, Input, Modal, Pagination, Popover, Dropdown, Select, Space, Spin, Tooltip } from "antd";
import { UndoOutlined, RedoOutlined, BulbOutlined, ClearOutlined, ColumnWidthOutlined, CopyOutlined, ExpandAltOutlined, CompressOutlined, EditOutlined, LockOutlined, BgColorsOutlined, FontColorsOutlined, VerticalAlignTopOutlined, VerticalAlignMiddleOutlined, VerticalAlignBottomOutlined, AlignLeftOutlined, AlignCenterOutlined, AlignRightOutlined, DeleteOutlined, FilterOutlined, LinkOutlined, PictureOutlined, PlusOutlined, PushpinFilled, PushpinOutlined, SettingOutlined, UnorderedListOutlined, UploadOutlined } from "@ant-design/icons";
import { useSelectionWorkspace } from "./selection-workspace";
import { prepareUpload, readUpload } from "./upload-file";
import { QueryState, Row, useCan, useUser } from "./shared";
import { PermissionAccessNotice } from "./permission-access-notice";
import { Link } from "react-router-dom";
import { applyDeferredSelectionNormalizations, collectDeferredSelectionNormalization, mergeSelectionRemote, mergeSelectionSave, normalizeSelection, selectionDelta, SelectionSaveAttempts, type DeferredSelectionNormalization } from "./selection-autosave";
import { useSelectionRealtime } from "./selection-realtime";
import { fetchSelectionRows, SelectionTransfer } from "./selection-transfer";
import { activeSelectionFilterKeys, matchesSelectionFilters, normalizeSelectionFilter, sortSelectionRows, selectionAllCells, clearSelectionCells, type SelectionFilters } from "./selection-filters";
import { retainSelectionResults, type RetainedSelectionResults } from "./selection-retained-results";
import { selectionSizes as sizes, sortSelectionSizes } from "../../../packages/contracts/src/selection-sizes";
import { selectionLastRow } from "../../../packages/contracts/src/selection-trailing-row";
import { selectionInitialColumnWidth } from "../../../packages/contracts/src/selection-layout";
import { selectionCreatedTimeGroupLabel, type SelectionCreatedTimeGroupUnit } from "../../../packages/contracts/src/selection-created-time";
import "./style-selections.css";

const colorOptions = [
  { value: "NONE", label: "无填色", color: "#ffffff" }, { value: "ORANGE", label: "橙色", color: "#fff1e7" },
  { value: "YELLOW", label: "黄色", color: "#fff8cf" }, { value: "GREEN", label: "绿色", color: "#eef9e8" },
  { value: "BLUE", label: "蓝色", color: "#edf5ff" }, { value: "PINK", label: "粉色", color: "#fff0f3" },
];
const textColorOptions = [
  { value: "", label: "默认颜色" }, { value: "#262626", label: "黑色" },
  { value: "#cf1322", label: "红色" }, { value: "#d46b08", label: "橙色" },
  { value: "#ad8b00", label: "金色" }, { value: "#389e0d", label: "绿色" },
  { value: "#0958d9", label: "蓝色" }, { value: "#531dab", label: "紫色" },
  { value: "#c41d7f", label: "粉色" }, { value: "#595959", label: "灰色" },
];
type SelectionImage = { id: string; url: string; color: string; colorFieldKey?: string };
type ImagePasteHandler = (event: ClipboardEvent<HTMLElement>) => void;
type ImagePasteHandlers = { current: Map<string, ImagePasteHandler> };
type Column = SelectionField;
const baseColumns: Column[] = [
  { key: "registrationBatch", label: "创建时间", width: selectionInitialColumnWidth, type: "createdTime", timeDisplay: "datetime" }, { key: "images", label: "图片", width: selectionInitialColumnWidth },
  { key: "labelImages", label: "洗唛/吊牌图", width: selectionInitialColumnWidth },
  { key: "xutiStyleNo", label: "序缇款号", width: selectionInitialColumnWidth }, { key: "supplierStyleNo", label: "供应商款号", width: selectionInitialColumnWidth },
  { key: "supplierCode", label: "供应商编码", width: selectionInitialColumnWidth }, { key: "color", label: "颜色", width: selectionInitialColumnWidth },
  { key: "sizeRange", label: "尺码范围", width: selectionInitialColumnWidth }, { key: "material", label: "材质", width: selectionInitialColumnWidth },
  { key: "supplyPriceExclTax", label: "供货价（不含税）", width: selectionInitialColumnWidth }, { key: "vipPrice", label: "唯品价", width: selectionInitialColumnWidth },
  { key: "livePrice", label: "直播价", width: selectionInitialColumnWidth }, { key: "tagPrice", label: "吊牌价", width: selectionInitialColumnWidth },
];
const baseKeys = baseColumns.map((column) => column.key);
const imageKeys = new Set(["images", "labelImages"]);
const collectionColumns: Column[] = [{key:"sellingPoints",label:"产品卖点/简介",width:selectionInitialColumnWidth},{key:"reorderDays",label:"翻单周期（天）",width:selectionInitialColumnWidth},{key:"collectionInventory",label:"库存数",width:selectionInitialColumnWidth}];
const collectionKeys = new Set(collectionColumns.map(column => column.key));
const moneyKeys = new Set(["supplyPriceExclTax", "vipPrice", "livePrice", "tagPrice"]);
const clean = (value: unknown) => (value === "" || value === undefined ? null : value);
const splitTags = (value: unknown) => [...new Set(String(value ?? "").split("/").map((item) => item.trim()).filter(Boolean))];
const joinTags = (value: string[]) => [...new Set(value.map((item) => item.trim()).filter(Boolean))].join("/");
const comparable = (value: unknown) => value && typeof value === "object" ? JSON.stringify(value) : String(clean(value) ?? "");
const cellId = (rowKey: string, columnKey: string) => `${rowKey}::${columnKey}`;
/** 左侧勾选与行号合并后的固定首列宽度（px） */
const ROW_GUTTER_WIDTH = 54;
const pageSizes = [20, 50, 100, 200, 500, 1000, 5000];
const pageSizeKey = "style-selection-page-size-v1";
const imageVisibilityCallbacks = new WeakMap<Element, (visible: boolean) => void>();
let imageVisibilityObserver: IntersectionObserver | null = null;
function observeImageVisibility(element: Element, callback: (visible: boolean) => void) {
  if (typeof IntersectionObserver === "undefined") { callback(true); return () => {}; }
  imageVisibilityObserver ||= new IntersectionObserver(entries => entries.forEach(entry => imageVisibilityCallbacks.get(entry.target)?.(entry.isIntersecting)));
  imageVisibilityCallbacks.set(element, callback);
  imageVisibilityObserver.observe(element);
  return () => { imageVisibilityObserver?.unobserve(element); imageVisibilityCallbacks.delete(element); };
}
const customColumnsKey = "style-selection-custom-columns-v1";
const storedColumns = (storageKey: (key:string)=>string) => {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(customColumnsKey)) || "[]");
    return Array.isArray(value) ? value.filter((column): column is Column => column?.custom && typeof column.key === "string" && typeof column.label === "string") : [];
  } catch { return []; }
};
const columnLabelsKey = "style-selection-column-labels-v1";
const initialColumns = (storageKey: (key:string)=>string,blankLayout=false,legacy=true,emptyLayout=false): Column[] => {
  if (!legacy) return emptyLayout ? [] : blankLayout ? [{key:"custom:text",label:"文本",width:selectionInitialColumnWidth,custom:true,type:"text"}] : resetFieldTypes([...baseColumns,...collectionColumns]);
  let config:Record<string,Partial<Column>>={};
  try{const value=JSON.parse(localStorage.getItem(storageKey("selection-field-config-v1")) || "{}");if(value && typeof value==="object" && !Array.isArray(value))config=value;}catch{}
  let labels: Record<string, string> = {};
  try { labels = JSON.parse(localStorage.getItem(storageKey(columnLabelsKey)) || "{}") || {}; } catch {}
  const custom=storedColumns(storageKey);
  let initialized: string | null = null;
  try { initialized=localStorage.getItem(storageKey("selection-field-types-initialized-v2")); } catch {}
  const defaults:Column[]=emptyLayout ? custom : blankLayout ? (initialized ? custom : [{key:"custom:text",label:"文本",width:selectionInitialColumnWidth,custom:true,type:"text"}]) : [...baseColumns,...collectionColumns,...custom];
  const fields = defaults.map(column => ({ ...column, ...config[column.key],key:column.key,custom:column.custom,label: typeof labels[column.key] === "string" && labels[column.key].trim() ? labels[column.key].trim().slice(0, 40) : column.label })).sort((a,b)=>{const keys=Object.keys(config);const rank=(key:string)=>keys.includes(key)?keys.indexOf(key):keys.length;return rank(a.key)-rank(b.key);});
  if(blankLayout)return fields;
  return initialized ? fields : resetFieldTypes(fields);
};
const rowImages = (row: Row): SelectionImage[] => Array.isArray(row.images) ? row.images : [];
const rowLabelImages = (row: Row): SelectionImage[] => Array.isArray(row.labelImages) ? row.labelImages : [];
const selectionValueAt = (row: Row, column: Column, references?: Record<string, Row[]>) => systemField(column)?selectionSystemValue(row,column,references):column.key === "collectionInventory" ? (row.collectionInventory || []).reduce((sum:number,item:Row)=>sum+Number(item.available || 0)+Number(item.production || 0),0) : column.custom ? row.extraFields?.[column.key] ?? "" : row[column.key];
const editableCreationTime = (column: Column) => column.key === "registrationBatch" && !column.custom;
const readonlySystemField = (column: Column) => systemField(column) && !editableCreationTime(column);
const withValue = (row: Row, column: Column, value: unknown) => {
  if (readonlySystemField(column) || collectionKeys.has(column.key) || !editableSelectionCell(row,column.key)) return row;
  if (editableCreationTime(column)) return withSelectionCreationTime(row, value);
  const normalized = (column.type || column.fallbackType) === "multiple" && !fieldValueError(column,value) ? joinChoiceValues(splitChoiceValues(column,value)) : value;
  return column.custom ? { ...row, extraFields: { ...(row.extraFields || {}), [column.key]: String(normalized ?? "") } }
    : { ...row, [column.key]: column.key === "sizeRange" ? sortSelectionSizes(normalized) : normalized };
};
const sameRow = (a: Row, b: Row) =>
  selectionCreationTimeComparable(a) === selectionCreationTimeComparable(b) &&
  baseKeys.every((key) => comparable(a[key]) === comparable(b[key])) &&
  comparable(a.cellNumberFormats) === comparable(b.cellNumberFormats) && comparable(a.cellTextColors) === comparable(b.cellTextColors) && comparable(a.cellVerticalAlignments) === comparable(b.cellVerticalAlignments) && comparable(a.cellAlignments) === comparable(b.cellAlignments) && comparable(a.extraFields) === comparable(b.extraFields) && comparable(a.cellColors) === comparable(b.cellColors) &&
  Number(a.sortOrder || 0) === Number(b.sortOrder || 0);

function SizeEditor({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  const [customOpen, setCustomOpen] = useState(false);
  const [customValue, setCustomValue] = useState("");
  const addCustom = () => {
    if (disabled || !customValue.trim()) return;
    onChange(sortSelectionSizes([value, customValue].filter(Boolean).join("/")));
    setCustomValue(""); setCustomOpen(false);
  };
  return <div className="selection-size-editor"><Select aria-label="编辑尺码范围" virtual={false} mode="tags" maxTagCount="responsive" value={splitTags(value)} disabled={disabled} tokenSeparators={["/"]} placeholder="选择尺码或选择其他补充" options={[...sizes.map(value => ({ value, label: value })), { value: "__custom_size__", label: "其他" }]} onChange={values => {
    if (values.includes("__custom_size__")) { setCustomOpen(true); return; }
    onChange(sortSelectionSizes(joinTags(values)));
  }} />{customOpen && <Space.Compact><Input autoFocus aria-label="补充尺码" value={customValue} disabled={disabled} placeholder="输入尺码，按回车添加" onChange={event => setCustomValue(event.target.value)} onPressEnter={addCustom} /><Button disabled={disabled || !customValue.trim()} onClick={addCustom}>添加</Button><Button onClick={() => { setCustomOpen(false); setCustomValue(""); }}>取消</Button></Space.Compact>}</div>;
}

function ImageCell({ images, colors, linkedColors, standardColors, disabled, onChange, mobileId, labelImages = false,field, previewing, onPreview, pasteKey, pasteHandlers }: {field?:Column; mobileId?: string; images: SelectionImage[]; colors: string[]; linkedColors?: Record<string, string[]>; standardColors?: StandardImageColors; disabled: boolean; onChange: (images: SelectionImage[]) => void; labelImages?: boolean; previewing: boolean; onPreview: (index: number) => void; pasteKey: string; pasteHandlers: ImagePasteHandlers }) {
  const { api } = useSelectionWorkspace();

  const { message } = App.useApp();
  const config={...defaultImageConfig,colors:!labelImages,...field?.imageConfig};
  const [url, setUrl] = useState("");
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
  const imageError = (url: string) => setFailedImages(current => new Set([...current, url]));
  const imageLoaded = (url: string) => setFailedImages(current => {
    if (!current.has(url)) return current;
    const next = new Set(current);
    next.delete(url);
    return next;
  });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [allOpen, setAllOpen] = useState(false);
  const [imageIndex, setImageIndex] = useState(0);
  const [carouselPaused, setCarouselPaused] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [hasBeenVisible, setHasBeenVisible] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const thumbnailPress = useRef<{ id: string; x: number; y: number } | null>(null);
  const currentImageIndex = Math.min(imageIndex, Math.max(0, images.length - 1));
  useEffect(() => summaryRef.current ? observeImageVisibility(summaryRef.current, visible => { setOnScreen(visible); if (visible) setHasBeenVisible(true); }) : undefined, [images.length > 0]);
  useEffect(() => {
    if (!config.autoplay || images.length < 2 || !onScreen || allOpen || previewing || carouselPaused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setImageIndex(index => (index + 1) % images.length), 4000);
    return () => window.clearInterval(timer);
  }, [config.autoplay, images.length, onScreen, allOpen, previewing, carouselPaused]);
  const uploadInput = useRef<HTMLInputElement>(null);
  const latestImages = useRef(images);
  latestImages.current = images;
  const add = (next: SelectionImage[]) => {
    if(latestImages.current.length+next.length>config.max){message.error(`最多 ${config.max} 张图片`);return;}
    latestImages.current = [...latestImages.current, ...next];
    onChange(latestImages.current);
  };
  const addUrl = () => {
    if(!config.links)return;
    const value = url.trim();
    if (!value) return;
    if (!selectionImageLinks(value).length) return message.error("请输入以 http:// 或 https:// 开头的图片网址");
    add([{ id: crypto.randomUUID(), url: value, color: !config.colors ? "" : colors[0] || "" }]); setUrl(""); setLinkOpen(false);
  };
  const addFiles = async (files: File[]) => {
    if (disabled || !config.upload || !files.length || busyRef.current) return;
    if(latestImages.current.length+files.length>config.max)return void message.error(`最多 ${config.max} 张图片`);
    busyRef.current = true;
    setBusy(true);
    const next: SelectionImage[] = [];
    try {
      for (let file of files) { file = await prepareUpload(file); const uploaded = await api("/style-selections/images", "POST", { data: await readUpload(file) }); next.push({ id: crypto.randomUUID(), url: uploaded.data.url, color: !config.colors ? "" : colors[0] || "" }); }
    } catch (error) { message.error((error as Error).message); } finally { if (next.length) add(next); busyRef.current = false; setBusy(false); }
  };
  const paste = (event: ClipboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || disabled || selectionTextPasteTarget(event.target)) return;
    const files = selectionClipboardImages(event.clipboardData);
    if (files.length) { event.preventDefault(); event.stopPropagation(); void addFiles(files); return; }
    const text = event.clipboardData.getData("text/plain");
    if (!text.trim()) return;
    event.preventDefault(); event.stopPropagation();
    if(!config.links)return;
    const links = selectionImageLinks(text);
    if (!links.length) { message.warning("请粘贴完整的 http(s) 图片链接，多张图片每行一个链接"); return; }
    add(links.map(url => ({ id: crypto.randomUUID(), url, color: !config.colors ? "" : colors[0] || "" })));

  };
  const latestPaste = useRef(paste);
  latestPaste.current = paste;
  useEffect(() => {
    const handler: ImagePasteHandler = event => latestPaste.current(event);
    pasteHandlers.current.set(pasteKey, handler);
    return () => {
      if (pasteHandlers.current.get(pasteKey) === handler) pasteHandlers.current.delete(pasteKey);
    };
  }, [pasteHandlers, pasteKey]);
  const editor = <div className="selection-images selection-image-editor" tabIndex={disabled ? -1 : 0} aria-label="图片，支持粘贴" onPaste={paste}>
    <div className="selection-image-list">{images.map((image, index) => <div className="selection-image-item" key={image.id}>
      <i className="selection-image-badge">{index + 1}/{images.length}</i>
      <SelectionSafeImage loading="lazy" src={image.url} onError={() => imageError(image.url)} onLoadSuccess={() => imageLoaded(image.url)} alt={failedImages.has(image.url) ? "无效图片，链接无法加载" : labelImages ? "洗唛/吊牌图" : image.color || "款式图片"} width="100%" height="100%" onClick={event => { event.stopPropagation(); setAllOpen(false); onPreview(index); }} />
      {image.color && <span className="selection-image-color">{image.color}</span>}
      {!disabled && <Button className="selection-image-remove" type="text" size="small" aria-label="移除图片" icon={<DeleteOutlined />} onClick={() => onChange(images.filter((item) => item.id !== image.id))} />}
      {config.colors && <Select className="selection-image-color-select" size="small" aria-label={image.colorFieldKey ? "图片标准颜色" : "图片供应商颜色"} disabled={disabled || !!image.colorFieldKey && !linkedColors?.[image.colorFieldKey]} allowClear value={image.color || undefined} placeholder={image.colorFieldKey ? "标准颜色" : "命名颜色"} options={(image.colorFieldKey ? linkedColors?.[image.colorFieldKey] || [] : colors).map((color) => ({ value: color, label: color }))} onChange={(color) => onChange(images.map((item) => item.id === image.id ? { ...item, color: color || "" } : item))} />}
    </div>)}</div>
    {!disabled && <div className="selection-image-adders">
      {config.mobile && <SelectionPhotoQr rowId={mobileId} disabled={!mobileId} labelImages={labelImages} field={field?.custom?field:undefined} />}
      {config.links && <Popover trigger="click" open={linkOpen} onOpenChange={setLinkOpen} title="添加图片链接" content={<Space.Compact className="selection-image-url"><Input size="small" aria-label="图片网址" value={url} placeholder="粘贴图片网址" onChange={(event) => setUrl(event.target.value)} onPressEnter={addUrl} /><Button size="small" onClick={addUrl}>添加</Button></Space.Compact>}>
        <Button className="selection-mini-tag" size="small" icon={<LinkOutlined />}>链接</Button>
      </Popover>}
      {config.upload && <Tooltip title="上传或在单元格粘贴图片；每张压缩至 500 KB 以下，支持多选">
        <Button className="selection-mini-tag" size="small" icon={<UploadOutlined />} loading={busy} onClick={() => uploadInput.current?.click()}>上传</Button>
      </Tooltip>}
      <input ref={uploadInput} hidden type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(event) => { const files = Array.from(event.target.files || []); event.currentTarget.value = ""; void addFiles(files); }} />
    </div>}
  </div>;
  const gallery = allOpen && <Modal title={`${labelImages ? "洗唛/吊牌图" : "全部图片"} · ${images.length} 张`} open={allOpen} onCancel={() => setAllOpen(false)} footer={null} width={560}>
    {field?.key === "images" && <SelectionImageColorCleanup images={images} basis={standardColors} disabled={disabled || busy} onChange={onChange} />}
    <div className="selection-image-gallery">{editor}{!images.length && <Empty description="暂无图片，可添加链接、上传或粘贴图片" />}</div></Modal>;
  const all = <><Button className="selection-mini-tag" size="small" onClick={() => setAllOpen(true)}>全部</Button>{gallery}</>;
  if (!images.length) return <div className="selection-image-empty" tabIndex={0} aria-label={`${labelImages ? "洗唛/吊牌图" : "图片"}，支持粘贴链接或图片`} onPaste={paste}><button className="selection-image-placeholder" type="button" disabled={disabled} onClick={() => setAllOpen(true)}>+ 图片</button>{gallery}</div>;
  const thumbnail = images[currentImageIndex];
  const thumbnailFailed = failedImages.has(thumbnail.url);
  return <div ref={summaryRef} className="selection-image-summary" data-selection-image-url={thumbnail.url} data-selection-image-index={currentImageIndex + 1} tabIndex={0} aria-label="图片轮播，点击图片放大，或按回车键" onMouseEnter={() => setCarouselPaused(true)} onMouseLeave={() => setCarouselPaused(false)} onFocus={() => setCarouselPaused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setCarouselPaused(false); }} onPaste={paste} onKeyDown={event => { if (event.target === event.currentTarget && ["Enter", " "].includes(event.key)) { event.preventDefault(); event.stopPropagation(); onPreview(currentImageIndex); } }}>
    <div className="selection-image-slide">{hasBeenVisible && <SelectionSafeImage loading="lazy" src={thumbnail.url} onError={() => imageError(thumbnail.url)} onLoadSuccess={() => imageLoaded(thumbnail.url)} alt={thumbnailFailed ? "无效图片，链接无法加载" : labelImages ? "洗唛/吊牌图" : thumbnail.color || "款式图片"} width="100%" height="100%" draggable={false}
      onMouseDown={event => {
        // The enclosing cell updates the selection on this same mousedown.
        const canPreview = event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        thumbnailPress.current = canPreview ? { id: thumbnail.id, x: event.clientX, y: event.clientY } : null;
      }}
      onMouseMove={event => {
        const press = thumbnailPress.current;
        if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 4) thumbnailPress.current = null;
      }}
      onMouseLeave={() => { thumbnailPress.current = null; }}
      onClick={event => {
        event.stopPropagation();
        const press = thumbnailPress.current;
        thumbnailPress.current = null;
        const touch = "pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch";
        if (touch || event.detail === 0 || press?.id === thumbnail.id) onPreview(currentImageIndex);
      }}
      onDoubleClick={event => event.stopPropagation()}
    />}
      <i className="selection-image-badge">{currentImageIndex + 1}/{images.length}</i>
      {images[currentImageIndex].color && <span className="selection-slide-color">{images[currentImageIndex].color}</span>}
      {images.length > 1 && <div className="selection-carousel-controls"><button type="button" aria-label="上一张图片" onClick={() => setImageIndex((currentImageIndex + images.length - 1) % images.length)}>‹</button><button type="button" aria-label="下一张图片" onClick={() => setImageIndex((currentImageIndex + 1) % images.length)}>›</button></div>}
      <div className="selection-image-actions">{all}</div>
    </div>
  </div>;
}

// These callbacks bind a row/field identity and use state updaters. Selection changes
// do not change their behavior or require rebuilding image controls in every cell.
const MemoImageCell = memo(ImageCell, (before, after) => before.field === after.field && before.mobileId === after.mobileId && before.disabled === after.disabled && before.labelImages === after.labelImages && before.previewing === after.previewing && before.pasteKey === after.pasteKey && before.pasteHandlers === after.pasteHandlers && comparable(before.images) === comparable(after.images) && comparable(before.colors) === comparable(after.colors) && comparable(before.linkedColors) === comparable(after.linkedColors) && comparable(before.standardColors) === comparable(after.standardColors));
const ReadOnlyStockCell = memo(({ inventory }: { inventory: CollectionStock[] }) => <CollectionStockEditor readOnly inventory={inventory} onChange={()=>{}}/>, (before, after) => comparable(before.inventory) === comparable(after.inventory));
// Cache row output by its data and local visual state. Event handlers read the
// live interaction ref below so skipped rows still act on the current selection.
const CachedSelectionRow = memo(({ render }: { dependencies: unknown[]; render: () => React.ReactNode }) => render(), (before, after) => before.dependencies.length === after.dependencies.length && before.dependencies.every((value, index) => Object.is(value, after.dependencies[index])));
const cellsByRow = (cells: Set<string>) => {
  const grouped = new Map<string, string[]>();
  for (const id of cells) { const [row, column] = id.split("::"); const values = grouped.get(row) || []; values.push(column); grouped.set(row, values); }
  return new Map([...grouped].map(([key, values]) => [key, JSON.stringify(values.sort())]));
};

export function StyleSelectionsPage() {
  const { tableId } = useSelectionWorkspace(), user = useUser();
  const canRead = useCan("selection.read");
  if (!tableId && !canRead) {
    return (
      <PermissionAccessNotice
        title="选款登记"
        description="进行选款资料登记、字段配置与团队协作。"
        permissionLabel="选款登记查看权限"
        backTo="/operations?platform=vip"
        backLabel="返回运营中心"
      />
    );
  }
  return <StyleSelectionsLayout key={`${user.id}:${tableId || "default"}`} />;
}

function StyleSelectionsLayout() {
  const { storageKey, blankLayout, emptyLayout, defaultColumns, archive } = useSelectionWorkspace(), user = useUser();
  const layout = useSelectionLayoutPreferences(legacy => {
    const read = (key: string, fallback: unknown) => { try { return legacy ? JSON.parse(localStorage.getItem(storageKey(key)) || "null") ?? fallback : fallback; } catch { return fallback; } };
    const strings = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter((key): key is string => typeof key === "string"))] : [];
    const pageSize = Number(read(pageSizeKey, 20));
    return migrateSelectionLayout(defaultColumns || initialColumns(storageKey,blankLayout,legacy,emptyLayout), {
      ...selectionDefaultLayoutSort(archive),
      hiddenColumns: strings(read("selection-hidden-fields-v1", [])),
      fixedColumns: strings(read("selection-fixed-columns-v1", [])),
      columnGroups: legacy ? storedSelectionColumnGroups(storageKey(selectionColumnGroupsKey)) : [],
      typeCatalog: legacy ? parseFieldTypeCatalog(JSON.stringify(read("selection-type-catalog-v1", {}))) : { disabled: [], custom: [] },
      organization: read(`selection-organization-v1:${user.id}`, { groups: [], sorts: [] }),
      pageSize: pageSizes.includes(pageSize) ? pageSize : 20,
    });
  });
  if (!layout.preferences) return <SelectionLayoutLoading layout={layout} />;
  return <StyleSelectionsTable layout={layout} />;
}

function StyleSelectionsTable({ layout }: { layout: SelectionLayoutController }) {
  const { api, queryClient, title, blankLayout, archive, archiveReferences, tableId } = useSelectionWorkspace();
  const valueAt = (row: Row, column: Column) => selectionValueAt(row, column, archiveReferences);
  const canCreateProduct = useCan("product.create");
  const canAdd = useCan("selection.manage") && (!archive || canCreateProduct);
  const [transferring,setTransferring] = useState(false);
  const [releasing,setReleasing] = useState<string | null>(null);

  const [accessLost,setAccessLost] = useState(false);
  const canEdit = useCan("selection.manage") && !accessLost;
  const user = useUser();
  const canConfigureAi = useCan("analytics.manage") && !!user.roleCodes?.includes("SUPER_ADMIN");
  const canAddField = useCan("selection.read") && !accessLost;
  const { message } = App.useApp();
  const addFieldRef=useRef<{add:()=>void}>(null);
  const { columns, fixedColumns, columnGroups, columnGroupId, searchText, columnFilters, columnSort, followShared, sharedFilterOptOutRevision, groupBy, sort, direction, rowHeight, pageSize, page } = layout.preferences!;
  const { setColumns, setVisible, setFixedColumns, setColumnGroups, setColumnGroupId, setSearchText, setColumnFilters, setColumnSort, setFollowShared, setGroupBy, setSort, setDirection, setRowHeight, setPageSize, setPage } = layout;
  const visible = useMemo(() => columns.filter(column => !column.deleted && !layout.preferences!.hiddenColumns.includes(column.key)).map(column => column.key), [columns, layout.preferences!.hiddenColumns]);
  const [columnTabVisit, setColumnTabVisit] = useState(0);
  const search="";
  const [imageSearchRowId, setImageSearchRowId] = useState<string | null>(null);
  const searchTerms=useMemo(()=>parseSelectionSearch(searchText),[searchText]);
  const [filterColumn, setFilterColumn] = useState<string | null>(null);
  const [filterSession, setFilterSession] = useState(0);
  const [filterRevision, setFilterRevision] = useState(0);
  const [filterRefresh, setFilterRefresh] = useState(0);
  const [retainedFilterRows, setRetainedFilterRows] = useState<RetainedSelectionResults | null>(null);
  const deferredNormalizations = useRef(new Map<string, DeferredSelectionNormalization>());
  const latestDetailTarget = useRef<{ rowKey: string; columnKey: string } | null>(null);
  const tableHistory = useSelectionTableHistory({
    scope: `${tableId}:${user.id}:${accessLost}:${canEdit}:${canAdd}`,
    layout, fields: [...baseKeys, ...columns.filter(column => !column.deleted).map(column => column.key), "sortOrder", "rowColor"],
    permission: (row, key, kind) => {
      if (!canEdit || !editableSelectionCell(row, key) || !readableSelectionCell(row, key)) return false;
      if (key === "sortOrder" || key === "rowColor") return columns.filter(column => !column.deleted).every(column => editableSelectionCell(row, column.key) && readableSelectionCell(row, column.key));
      const column = columns.find(column => column.key === key && !column.deleted);
      return !!column && !collectionKeys.has(key) && (kind === "format" || !readonlySystemField(column));
    },
    valueEqual: (key, a, b) => moneyKeys.has(key) && a !== "" && b !== "" && a != null && b != null && Number.isFinite(Number(a)) && Number(a) === Number(b)
      || ["xutiStyleNo", "supplierStyleNo", "supplierCode", "material", "custom:product:name"].includes(key) && String(a ?? "").trim() === String(b ?? "").trim(),
    blocked: () => saveLock.current || deleting || transferring || !!releasing || accessLost,
    canDelete: row => canEdit && !row.migrationLocked && columns.filter(column => !column.deleted).every(column => editableSelectionCell(row, column.key) && readableSelectionCell(row, column.key)),
    canAdd: () => canAdd && !accessLost,
    hasUncertainCreate: row => attempts.current.hasUncertainCreate(row),
    api, normalize: normalizeSelection,
    flush: async targetKeys => {
      await save(targetKeys);
      const targets = targetKeys ? tableHistory.getRows().filter(row => targetKeys.has(row._key)) : tableHistory.getRows();
      return targets.every(row => row.id && sameRow(row, original.current.get(row._key) || {}));
    },
    baseline: (row, key) => {
      attempts.current.clear(key);
      if (row) original.current.set(key, row); else original.current.delete(key);
    },
    changed: () => {
      // Keep the accepted structural result until a fresh read arrives. Replaying
      // the old cached list here would drop restored client keys before refetch.
      appliedSnapshot.current = snapshot;
      void queryClient.invalidateQueries({ queryKey: ["style-selections"] });
    },
    onApplied: affectedKeys => {
      deferredNormalizations.current.clear();
      setCopiedCells(new Set()); setCellTextEditing(false); setFocusedCell(null); setEditSession(null); setSelectedRows([]); setSelectedCells(new Set());
      setErrors(current => affectedKeys
        ? Object.fromEntries(Object.entries(current).filter(([key]) => !affectedKeys.has(key.slice(0, key.indexOf(":")))))
        : {});
    },
    notify: (text, error) => { if (error) message.error(text); else message.info(text); },
  });
  const { rows, setRows, setServerRows } = tableHistory;
  const [addCount, setAddCount] = useState(10);
  const [selectedRows, setSelectedRows] = useState<string[]>([]);
  const selectedRowKeys = useMemo(() => new Set(selectedRows), [selectedRows]);
  const [copiedCells, setCopiedCells] = useState<Set<string>>(new Set());
  const copiedSingleValue = useRef<string | null>(null);
  const [focusedCell, setFocusedCell] = useState<string | null>(null);
  const [formatTarget, setFormatTarget] = useState<{ ids: Set<string>; sample: unknown; initial: FormatPatch } | null>(null);
  const [cellTextEditing, setCellTextEditing] = useState(false);
  const [selectedCells, setSelectedCells] = useState<Set<string>>(new Set());
  const latestSelectedCells = useRef(selectedCells);
  latestSelectedCells.current = selectedCells;
  const [selectedColumnKeys, setSelectedColumnKeys] = useState<string[]>([]);
  const [rangeCopyBusy, setRangeCopyBusy] = useState(false);
  const rangeCopyLock = useRef(false);
  const [titleAi, setTitleAi] = useState<{ rows: SelectionTitleAiRow[]; keys: string[]; scope: string; mode: SelectionTitleAIMode } | null>(null);
  const [standardsAi, setStandardsAi] = useState<{ rows: SelectionTitleAiRow[]; scope: string } | null>(null);
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const [fixedOrderOpen, setFixedOrderOpen] = useState(false);
  const columnSelectionAnchor = useRef<string | null>(null);
  const [columnWidthTarget, setColumnWidthTarget] = useState<Column[] | null>(null);
  const [cellAnchor, setCellAnchor] = useState<{ rowKey: string; columnKey: string } | null>(null);
  const latestCellAnchor = useRef(cellAnchor);
  latestCellAnchor.current = cellAnchor;
  const [editSession, setEditSession] = useState<{ rowKey: string; columnKey: string; index: number; groupLabel: string; view: string; access: string } | null>(null);
  const [imagePreview, setImagePreview] = useState<{ rowKey: string; columnKey: string; index: number } | null>(null);
  const [textDetailOpen, setTextDetailOpen] = useState(false);
  const [textDetailTarget, setTextDetailTarget] = useState<{rowKey:string;columnKey:string} | null>(null);
  const contextImage = useRef<{ url: string; name: string } | null>(null);
  const [contextCell, setContextCell] = useState<{ rowKey: string; columnKey: string; x: number; y: number } | null>(null);
  // 仅用于 dragStart 判断是否正在框选，使用 ref 避免每次单击松手触发二次整表重渲染
  const selectingCells = useRef(false);
  const clearSelectedRows = () => setSelectedRows(current => current.length ? [] : current);
  const clearSelectedColumnKeys = () => setSelectedColumnKeys(current => current.length ? [] : current);
  const setSingleCellSelection = (rowKey: string, columnKey: string) => {
    const id = cellId(rowKey, columnKey);
    const prev = latestSelectedCells.current;
    if (prev.size === 1 && prev.has(id)) return;
    const next = new Set([id]);
    latestSelectedCells.current = next;
    setSelectedCells(next);
  };
  const setAnchorIfChanged = (rowKey: string, columnKey: string) => {
    const prev = latestCellAnchor.current;
    if (prev?.rowKey === rowKey && prev.columnKey === columnKey) return;
    const next = { rowKey, columnKey };
    latestCellAnchor.current = next;
    setCellAnchor(next);
  };
  // `base`/`toggled` mark a Ctrl/⌘ header drag that adds its range to the earlier column selection.
  const axisSelection = useRef<{ type: "row" | "column"; key: string; base?: string[]; toggled?: string[] } | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const imagePasteHandlers = useRef(new Map<string, ImagePasteHandler>());
  const findRoot = useRef<HTMLDivElement>(null);
  const [findTarget, setFindTarget] = useState<TableFindCell | null>(null);
  const dragCellAnchor = useRef<{ rowKey: string; columnKey: string } | null>(null);
  const rectangleFrame = useRef(0);
  const pendingRectangle = useRef<{ from: { rowKey: string; columnKey: string }; to: { rowKey: string; columnKey: string } } | null>(null);
  const rectangleBounds = useRef<{ lookup: unknown; signature: string } | null>(null);
  const nativeTextDragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    nativeTextDragCleanup.current?.();
    cancelAnimationFrame(rectangleFrame.current); pendingRectangle.current = null;
  }, []);
  const shiftDrag=useRef<{type:"row"|"column";key:string;keys:string[];clickFrom?:string;startX:number;startY:number;moved:boolean}|null>(null);
  const axisActions = useRef<(type: "row" | "column", from: string, to: string) => void>(() => {});
  const [shiftTarget,setShiftTarget]=useState<string|null>(null);
  const [draggedRow, setDraggedRow] = useState<string | null>(null);
  const [resizingColumn, setResizingColumn] = useState<{ key: string; startX: number; startWidth: number } | null>(null);
  const editingId = cellAnchor ? String(rows.find(row => row._key === cellAnchor.rowKey)?.id || "") || null : null;
  const editingColumn = editingId ? cellAnchor?.columnKey || null : null;
  const presenceWrites = useRef<Promise<unknown>>(Promise.resolve());
  const [saving, setSaving] = useState(false);
  const deleting: boolean = tableHistory.busy;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const attempts = useRef(new SelectionSaveAttempts());
  const saveLock = useRef(false);
  const [retryVersion, setRetryVersion] = useState(0);
  const original = useRef(new Map<string, Row>());
  const appliedSnapshot = useRef<Row[] | undefined>(undefined);
  const connected = useSelectionRealtime(queryClient, tableId, () => setAccessLost(true), layout.refresh);
  const queryString = new URLSearchParams({ page: "1", pageSize: "100", sort, direction }).toString();
  const loadedSortScope = useRef(queryString);
  const data = useQuery({ queryKey: ["style-selections", queryString], queryFn: ({signal}) => fetchSelectionRows(search, sort, direction, queryClient.getQueryData(["style-selections", queryString]), api, signal), enabled: !accessLost, refetchInterval: connected ? 30000 : 10000, refetchOnWindowFocus: true });
  const presence = useQuery({ queryKey: ["style-selection-presence"], queryFn: () => api("/style-selections/presence"), refetchInterval: 2000 });

  const collaborators = useMemo<Row[]>(() => (presence.data?.data || []).filter((person: Row) => String(person.userId) !== String(user.id || "")), [presence.data, user.id]);
  const observerSignatures = useMemo(() => {
    const byRow = new Map<string, Row[]>();
    for (const person of collaborators) if (person.editingId && person.editingColumn) byRow.set(String(person.editingId), [...(byRow.get(String(person.editingId)) || []), person]);
    return new Map([...byRow].map(([key, people]) => [key, JSON.stringify(people)]));
  }, [collaborators]);
  const remoteCells = new Map<string, Row[]>();
  for (const person of collaborators) if (person.editingId && person.editingColumn) {
    const key = cellId(String(person.editingId), person.editingColumn);
    remoteCells.set(key, [...(remoteCells.get(key) || []), person]);
  }
  const sharedView = useQuery({ queryKey: ["selection-shared-view"], queryFn: () => api("/style-selections/shared-view"), refetchInterval: 10000 });
  const sharedSnapshot = JSON.stringify(sharedView.data?.data);
  // A newly published shared view reaches everyone, including users who earlier switched to personal filters.
  useEffect(() => {
    const shared = sharedView.data?.data;
    if (filterColumn || !shared || !shouldAdoptSharedView(shared.revision || 0, followShared, sharedFilterOptOutRevision)) return;
    if (!followShared) setFollowShared(true);
    const removed=new Set(columns.filter(column=>column.deleted).map(column=>column.key));
    setColumnFilters(Object.fromEntries(Object.entries(shared.view.filters as SelectionFilters).filter(([key])=>!removed.has(key))));
    const nextSort=shared.view.sort;setColumnSort(nextSort && removed.has(nextSort.key)?null:nextSort);
  }, [sharedSnapshot, followShared, sharedFilterOptOutRevision, filterColumn, columns]);
  /** Switch to personal filters until a newer shared view is published. */
  const leaveSharedView = (revision = 0) => {
    layout.update("sharedFilterOptOutRevision", Math.max(revision, sharedView.data?.data?.revision || 0));
    setFollowShared(false);
  };
  // React Query retains the array identity when a snapshot is unchanged.
  // Avoid serializing every image and cell just to compare subsequent reads.
  const snapshot = data.data?.data;
  useEffect(() => {
    if ([401,403,404,410].includes((data.error as { status?:number } | null)?.status || 0)) setAccessLost(true);
  }, [data.error]);
  const activeEditingTextCell = (): { rowKey: string; columnKey: string } | null => {
    const active = document.activeElement;
    if (!(active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) || active.disabled || active.readOnly) return null;
    const cell = active.closest<HTMLElement>("td[data-selection-row][data-selection-column]");
    if (cell?.dataset.selectionRow && cell.dataset.selectionColumn) {
      return { rowKey: cell.dataset.selectionRow, columnKey: cell.dataset.selectionColumn };
    }
    if (active.closest(".selection-editor-bar")) return latestCellAnchor.current;
    if (active.closest("#selection-cell-detail")) return latestDetailTarget.current;
    return null;
  };
  const deferredCellValue = (row: Row, columnKey: string) =>
    columnKey.startsWith("custom:") ? row.extraFields?.[columnKey] : row[columnKey];
  const reconcileDeferredNormalizations = (forceAll = false) => {
    if (!deferredNormalizations.current.size) return;
    const active = forceAll ? null : activeEditingTextCell();
    const toApply = new Map<string, DeferredSelectionNormalization>();
    for (const [id, entry] of deferredNormalizations.current) {
      if (active && active.rowKey === entry.rowKey && active.columnKey === entry.columnKey) continue;
      deferredNormalizations.current.delete(id);
      const baseline = original.current.get(entry.rowKey);
      if (!baseline || !Object.is(deferredCellValue(baseline, entry.columnKey), entry.saved)) continue;
      toApply.set(id, entry);
    }
    if (!toApply.size) return;
    // 失焦后静默收敛已落库草稿为服务端规范化值，不记录撤销历史也不触发额外保存。
    setServerRows(current => {
      let changed = false;
      const next = current.map(row => {
        const updated = applyDeferredSelectionNormalizations(row, toApply);
        if (updated !== row) changed = true;
        return updated;
      });
      return changed ? next : current;
    });
  };
  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      // 延迟一个宏任务，避免焦点在单元格、编辑栏与详情浮层之间经 body 切换时误收敛。
      timer = window.setTimeout(() => { timer = undefined; reconcileDeferredNormalizations(false); }, 0);
    };
    document.addEventListener("focusout", schedule, true);
    window.addEventListener("blur", schedule);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("focusout", schedule, true);
      window.removeEventListener("blur", schedule);
    };
  }, []);
  useEffect(() => {
    if (!accessLost) return;
    deferredNormalizations.current.clear();
    void queryClient.cancelQueries({ queryKey:["style-selections"] });
    queryClient.removeQueries({ queryKey:["style-selections"] });
    tableHistory.clear(); setServerRows([]); original.current.clear(); setFocusedCell(null); setCellTextEditing(false);
  }, [accessLost,queryClient]);
  useEffect(() => {
    const stop = () => { selectingCells.current = false; axisSelection.current = null; dragCellAnchor.current = null; };
    window.addEventListener("mouseup", stop); window.addEventListener("blur", stop);
    return () => { window.removeEventListener("mouseup", stop); window.removeEventListener("blur", stop); };
  }, []);
  useEffect(() => {
    const move = (event: MouseEvent) => {
      if (!resizingColumn) return;
      setColumns((current) => current.map((column) => column.key === resizingColumn.key ? { ...column, width: Math.max(80, resizingColumn.startWidth + event.clientX - resizingColumn.startX) } : column));
    };
    const stop = () => setResizingColumn(null);
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", stop);
    return () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", stop); };
  }, [resizingColumn]);
  useEffect(() => {
    const publish = () => {
      const body = document.hidden ? { editingId: null, editingColumn: null } : { editingId, editingColumn };
      presenceWrites.current = presenceWrites.current.then(() => api("/style-selections/presence", "POST", body)).catch(() => undefined);
    };
    const debounce = window.setTimeout(publish, 200);
    const timer = window.setInterval(() => { if (!document.hidden) publish(); }, 12000);
    document.addEventListener("visibilitychange", publish);
    return () => { window.clearTimeout(debounce); window.clearInterval(timer); document.removeEventListener("visibilitychange", publish); };
  }, [editingId, editingColumn]);
  useEffect(() => () => {
    presenceWrites.current = presenceWrites.current.then(() => api("/style-selections/presence", "POST", { editingId: null, editingColumn: null })).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (accessLost || !data.data || saving || tableHistory.busy) return;
    const sortChanged=loadedSortScope.current !== queryString;
    // A cached ordering can contain values from before recent edits. Wait for its
    // fresh response before making that ordering the new retained filter scope.
    if (sortChanged && data.isFetching || !sortChanged && appliedSnapshot.current === snapshot) return;
    if (sortChanged) {
      loadedSortScope.current = queryString;
      setFilterRefresh(value=>value+1);
    }
    const byId=new Map(rows.filter(row=>row.id).map(row=>[String(row.id),row]));
    const rightsChanged=(data.data.data || []).some((incoming:Row)=>{const existing=byId.get(String(incoming.id));return existing && (existing.migrationLocked!==incoming.migrationLocked || existing.policyRevision!==incoming.policyRevision || existing.defaultCellAccess!==incoming.defaultCellAccess || existing.claimedBy!==incoming.claimedBy || comparable(existing.hiddenCells)!==comparable(incoming.hiddenCells) || JSON.stringify(existing.cellAccess)!==JSON.stringify(incoming.cellAccess));});
    if(rightsChanged){deferredNormalizations.current.clear();tableHistory.clear();setFocusedCell(null);setCellTextEditing(false);}
    const baselines = new Map<string,Row>();
    const conflicts:Record<string,string> = {};
    const next = (data.data.data || []).map((raw:Row) => {
      const incoming=normalizeSelection(raw), current=byId.get(String(incoming.id));
      const before=current && original.current.get(current._key);
      if(current && before && before.updatedAt===incoming.updatedAt && before.rowNumber===incoming.rowNumber && before.version===incoming.version && before.policyRevision===incoming.policyRevision && before.migrationLocked===incoming.migrationLocked && before.claimedBy===incoming.claimedBy && before.defaultCellAccess===incoming.defaultCellAccess && comparable(before.cellAccess)===comparable(incoming.cellAccess) && sameRow(before,incoming)){
        baselines.set(current._key,before);return current;
      }
      const merged=current && before ? mergeSelectionRemote(current,before,incoming) : {row:{...incoming,_key:current?._key || String(incoming.id)},conflicts:[]};
      baselines.set(merged.row._key,merged.conflicts.length ? before! : {...incoming,_key:merged.row._key});
      if(merged.conflicts.length){attempts.current.fail(merged.row._key,merged.row,409);for(const key of merged.conflicts)conflicts[`${merged.row._key}:${key}`]="此单元格已被其他用户修改，已保留本地输入；请复制后刷新核对再编辑";}
      return merged.row;
    });
    for(const row of rows.filter(row=>!row.id))next.push(row);
    for (const [id, entry] of deferredNormalizations.current) {
      const nextRow = next.find(item => item._key === entry.rowKey);
      const nextBaseline = baselines.get(entry.rowKey);
      if (!nextRow || !nextBaseline || !editableSelectionCell(nextRow, entry.columnKey) || deferredCellValue(nextRow, entry.columnKey) !== entry.raw || !Object.is(deferredCellValue(nextBaseline, entry.columnKey), entry.saved)) {
        deferredNormalizations.current.delete(id);
      }
    }
    setServerRows(next); setErrors(current=>({...Object.fromEntries(Object.entries(current).filter(([key])=>next.some(row=>key.startsWith(`${row._key}:`)))),...conflicts}));
    original.current = baselines; appliedSnapshot.current = snapshot;
  }, [data.data, data.isFetching, saving, snapshot, rows, accessLost, queryString, tableHistory.busy]);

  const availableColumns=useMemo(() => columns.filter(column=>!column.deleted), [columns]);
  const visibleColumns = useMemo(() => availableColumns.filter((column) => visible.includes(column.key)).map(column=>({...column,type:column.type || column.fallbackType})), [availableColumns, visible]);
  const pinnedColumns = useMemo(() => visibleColumns.filter(column => fixedColumns.includes(column.key)), [visibleColumns, fixedColumns]);
  const selectedColumnGroup = columnGroups.find(group => group.id === columnGroupId && group.columnKeys.some(key => visibleColumns.some(column => column.key === key)));
  const movableColumns = useMemo(() => visibleColumns.filter(column => !fixedColumns.includes(column.key)), [visibleColumns, fixedColumns]);
  const activeColumns = useMemo(() => [...pinnedColumns, ...(pinnedColumns.length && selectedColumnGroup ? [
    ...movableColumns.filter(column => selectedColumnGroup.columnKeys.includes(column.key)),
    ...movableColumns.filter(column => !selectedColumnGroup.columnKeys.includes(column.key)),
  ] : movableColumns)], [pinnedColumns, movableColumns, selectedColumnGroup]);
  useEffect(() => { if (columnGroupId && !selectedColumnGroup) setColumnGroupId(""); }, [columnGroupId, selectedColumnGroup?.id]);
  // Locate a group only when its visible fields or order changes. Width updates
  // (including shared saves) must not reset the user's current scroll position.
  const columnViewSignature = JSON.stringify([selectedColumnGroup?.id, selectedColumnGroup?.columnKeys, pinnedColumns.length, activeColumns.map(column => column.key)]);
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    const firstColumn = !pinnedColumns.length && selectedColumnGroup ? activeColumns.find(column => selectedColumnGroup.columnKeys.includes(column.key)) : undefined;
    const header = firstColumn ? sheet.querySelector<HTMLElement>(`th[data-selection-column="${CSS.escape(firstColumn.key)}"]`) : null;
    sheet.scrollTo({ left: header ? Math.max(0, sheet.scrollLeft + header.getBoundingClientRect().left - sheet.getBoundingClientRect().left - ROW_GUTTER_WIDTH) : 0, behavior: "auto" });
  }, [columnViewSignature, columnTabVisit]);
  const fixedOffsets = useMemo(() => {
    const offsets = new Map<string, number>(); let left = ROW_GUTTER_WIDTH;
    for (const column of activeColumns) if (fixedColumns.includes(column.key)) { offsets.set(column.key, left); left += column.width; }
    return offsets;
  }, [activeColumns, fixedColumns]);
  const lastFixedColumn = [...fixedOffsets.keys()].at(-1);
  const selectedFields = useMemo(() => {
    const keys = new Set(selectedColumnKeys);
    for (const id of selectedCells) keys.add(id.slice(id.indexOf("::") + 2));
    return activeColumns.filter(column => keys.has(column.key)).map(column => column.key);
  }, [selectedColumnKeys, selectedCells, activeColumns]);
  const columnActionKeys = (key: string) => selectedFields.includes(key) ? selectedFields : [key];
  const copyRangeImage = (columnKey: string, rowKey?: string) => {
    if (rangeCopyLock.current) return;
    const keys = columnActionKeys(columnKey);
    const chosen = !rowKey && !selectedFields.includes(columnKey)
      ? selectionAllCells(displayedRows, activeColumns.filter(column => keys.includes(column.key)))
      : selectedCells;
    const shownImages = new Map<string, { url: string; index?: number }>();
    sheetRef.current?.querySelectorAll<HTMLElement>("[data-selection-image-url]").forEach(summary => {
      const cell = summary.closest<HTMLElement>("td[data-selection-row][data-selection-column]");
      if (cell?.dataset.selectionRow && cell.dataset.selectionColumn && summary.dataset.selectionImageUrl)
        shownImages.set(cellId(cell.dataset.selectionRow, cell.dataset.selectionColumn), {
          url: summary.dataset.selectionImageUrl,
          index: Number(summary.dataset.selectionImageIndex),
        });
    });
    const renderedHeight = rowWindow.entries.find(entry => entry.kind === "row")?.height;
    const cssHeight = sheetRef.current
      ? Number.parseFloat(getComputedStyle(sheetRef.current).getPropertyValue("--selection-cell-height")) : 50;
    const table = buildSelectionRangeImageTable({
      rows: displayedRows, columns: activeColumns, selectedCells: chosen,
      headerKeys: keys, fallbackCell: rowKey ? { rowKey, columnKey } : undefined,
      rowHeight: renderedHeight || cssHeight || 50, archiveReferences, shownImages,
    });
    if (!table.columns.length) { message.warning("请先选择需要复制的单元格或表头"); return; }
    rangeCopyLock.current = true; setRangeCopyBusy(true);
    const progressKey = "selection-range-image-copy";
    message.loading({ key: progressKey, content: "正在生成选区图片…", duration: 0 });
    void copySelectionRangeImage(table).then(({ missingImages }) => {
      if (missingImages) message.warning({ key: progressKey, content: `图片已复制，${missingImages}张图片无法加载，已显示占位图`, duration: 5 });
      else message.success({ key: progressKey, content: "选区图片已复制" });
    }).catch(error => message.error({ key: progressKey, content: (error as Error).message || "选区图片复制失败，请重试" }))
      .finally(() => { rangeCopyLock.current = false; setRangeCopyBusy(false); });
  };
  const copyHeaders = (columnKey: string) => {
    if (rangeCopyLock.current) return;
    const text = selectionRangeHeaderText(activeColumns, columnActionKeys(columnKey));
    if (!text) return;
    if (!navigator.clipboard?.writeText) { message.error("当前浏览器不支持复制表头"); return; }
    rangeCopyLock.current = true; setRangeCopyBusy(true);
    void navigator.clipboard.writeText(text).then(() => message.success("表头已复制"))
      .catch(() => message.error("无法写入剪贴板，请允许浏览器访问剪贴板后重试"))
      .finally(() => { rangeCopyLock.current = false; setRangeCopyBusy(false); });
  };
  const columnMenuItems = (column: Column) => {
    const keys = columnActionKeys(column.key);
    return [
      { key: "copy-range-image", label: "复制选区为图片", icon: <PictureOutlined />, disabled: rangeCopyBusy },
      { key: "copy-headers", label: "复制表头", icon: <CopyOutlined />, disabled: rangeCopyBusy },
      { type: "divider" as const },
      ...columnPinMenuEntries(keys, [...fixedOffsets.keys()]).filter(entry => entry.key !== "unfix-all")
        .map(entry => ({
          ...entry,
          icon:
            entry.key === "unfix-selected" || entry.label.startsWith("取消固定") ? (
              <PushpinFilled />
            ) : (
              <PushpinOutlined />
            ),
        })),
      ...(fixedColumns.length ? [{ key: "unfix-all", label: "取消所有固定列", icon: <ClearOutlined /> }] : []),
      { type: "divider" as const },
      { key: "column-width", label: "设置列宽", icon: <ColumnWidthOutlined /> },
      ...(canEdit && ["长标题", "短标题"].includes(column.label) && (column.type || column.fallbackType || "text") === "text" ? [{ key: "ai-title", label: "AI 商品标题", icon: <BulbOutlined /> }] : []),
    ];
  };
  const handleColumnAction = (columnKey: string, action: string) => {
    const keys = columnActionKeys(columnKey);
    if (action === "copy-range-image") { copyRangeImage(columnKey); return; }
    if (action === "copy-headers") { copyHeaders(columnKey); return; }
    if (action === "ai-title") { void openTitleAi(keys, contextCell?.rowKey); return; }
    selectionDrag.stop(); setCopiedCells(new Set()); setContextCell(null);
    if (action === "column-width") { setColumnWidthTarget(activeColumns.filter(column => keys.includes(column.key))); return; }
    setSelectedColumnKeys([]); columnSelectionAnchor.current = null;
    setSelectedCells(cellAnchor ? new Set([cellId(cellAnchor.rowKey, cellAnchor.columnKey)]) : new Set());
    setFixedColumns(current => action === "unfix-all" ? [] : action === "fix-selected" ? [...new Set([...current, ...keys])] : action === "unfix-selected" ? current.filter(key => !keys.includes(key)) : current.includes(columnKey) ? current.filter(key => key !== columnKey) : [...current, columnKey]);
  };
  // This table holds the complete permission-projected snapshot before applying
  // personal filters. Duplicate counts can share it, including unsaved edits.
  const repeatedStyles = useMemo(() => duplicateStyleCounts(rows), [rows]);
  const colorSuggestions = useMemo(() => [...new Set(rows.flatMap((row) => splitTags(row.color)))], [rows]);
  const fieldViewRows=useMemo<Row[]>(()=>rows.map(row=>{
    const systemValues=Object.fromEntries(columns.filter(systemField).map(column=>[column.key,readableSelectionCell(row,column.key)?selectionSystemValue(row,column,archiveReferences):""]));
    // Query a derived view, keeping the saved legacy batch untouched in rows.
    // Built-in system columns are read from the top level by search/filter code.
    return {...row,...Object.fromEntries(columns.filter(column=>systemField(column) && !column.custom).map(column=>[column.key,systemValues[column.key]])),selectionChoiceTexts:Object.fromEntries(columns.filter(column=>(column.type || column.fallbackType)==="multiple").map(column=>[column.key,readableSelectionCell(row,column.key)?choiceDisplayText(column,valueAt(row,column)):""])),extraFields:{...(row.extraFields || {}),...systemValues}};
  }),[rows,columns,archiveReferences]);
  const editView = JSON.stringify([searchText,imageSearchRowId,columnFilters,columnSort,groupBy,sort,direction,page,pageSize,columnViewSignature,activeColumns.map(column=>[column.key,column.type,column.fallbackType])]);
  const editingRow = editSession ? rows.find(row=>row._key===editSession.rowKey) : undefined;
  const heldEdit = editSession && editSession.view===editView && canEdit && editingRow &&
    editSession.access===JSON.stringify([editingRow.cellAccess,editingRow.hiddenCells,editingRow.defaultCellAccess,editingRow.migrationLocked]) &&
    cellAnchor?.rowKey===editSession.rowKey && cellAnchor.columnKey===editSession.columnKey &&
    activeColumns.some(column=>column.key===editSession.columnKey && !readonlySystemField(column)) &&
    editableSelectionCell(editingRow,editSession.columnKey) && readableSelectionCell(editingRow,editSession.columnKey)
    ? editSession : null;
  useEffect(()=>{if(editSession && !heldEdit)setEditSession(null);},[editSession,heldEdit]);
  useEffect(()=>{
    if(!editSession)return;
    let blurTimer: number | undefined;
    const withinEditor=(target: EventTarget | null)=>{
      if(!(target instanceof Element))return false;
      if(target.closest(".selection-editor-bar, #selection-cell-detail"))return true;
      const cell=target.closest<HTMLElement>("td[data-selection-row][data-selection-column]");
      return cell?.dataset.selectionRow===editSession.rowKey && cell.dataset.selectionColumn===editSession.columnKey;
    };
    const leave=(event: Event)=>{if(!withinEditor(event.target))setEditSession(null);};
    const blur=(event: FocusEvent)=>{
      if(!withinEditor(event.target) || withinEditor(event.relatedTarget))return;
      if(event.relatedTarget){setEditSession(null);return;}
      // Focus can briefly move through body when switching to the detail portal.
      blurTimer=window.setTimeout(()=>{if(!withinEditor(document.activeElement))setEditSession(null);},0);
    };
    const escape=(event: KeyboardEvent)=>{if(event.key==="Escape" && !event.isComposing)setEditSession(null);};
    const windowBlur=()=>setEditSession(null);
    document.addEventListener("pointerdown",leave,true);
    document.addEventListener("focusin",leave,true);
    document.addEventListener("blur",blur,true);
    document.addEventListener("keydown",escape,true);
    window.addEventListener("blur",windowBlur);
    return ()=>{
      if(blurTimer!==undefined)window.clearTimeout(blurTimer);
      document.removeEventListener("pointerdown",leave,true);
      document.removeEventListener("focusin",leave,true);
      document.removeEventListener("blur",blur,true);
      document.removeEventListener("keydown",escape,true);
      window.removeEventListener("blur",windowBlur);
    };
  },[editSession]);
  const activeFilterKeys = useMemo(() => activeSelectionFilterKeys(fieldViewRows, columnFilters), [fieldViewRows, columnFilters]);
  const columnFiltersPaused = imageSearchRowId !== null || searchTerms.length > 0;
  const columnFilterButtonProps = (column: Column) => {
    const active = !columnFiltersPaused && activeFilterKeys.has(column.key);
    const saved = !!normalizeSelectionFilter(columnFilters[column.key]);
    return {
      "data-filter-active": active,
      title: `筛选${column.label}${saved && columnFiltersPaused ? "（已保存，搜索期间暂不应用）" : active ? "（已筛选）" : saved ? "（当前范围全选，保留已保存条件）" : ""}`,
      style: { color: active ? "var(--app-accent)" : undefined },
    };
  };
  const matchingRows = useMemo(() => {
    const originalRows=new Map(rows.map(row=>[row._key,row]));
    const searchableKeys=visibleColumns.filter(column=>column.custom && column.type!=="image").map(column=>column.key);
    return sortSelectionRows(fieldViewRows.filter(row => {
      if (imageSearchRowId !== null) return String(row.id) === imageSearchRowId && readableSelectionCell(row,"images");
      // Search the complete permission-projected table without changing saved column filters.
      if (searchTerms.length) return matchesSelectionSearch({...row,extraFields:{...(row.extraFields || {}),...row.selectionChoiceTexts}},searchTerms,searchableKeys);
      return Object.keys(columnFilters).every(key=>readableSelectionCell(row,key)) && matchesSelectionFilters(row, columnFilters);
    }), columnSort, columns).map(row=>originalRows.get(row._key)!);
  }, [rows, fieldViewRows, columnFilters, columnSort, searchTerms, imageSearchRowId, columns, visibleColumns]);
  const creationGroupUnit = groupBy === "batch" ? "day" : groupBy.startsWith("createdTime:") ? groupBy.slice(12) as SelectionCreatedTimeGroupUnit : null;
  const groupKey=creationGroupUnit?"registrationBatch":groupBy==="supplier"?"supplierCode":groupBy.slice(6);
  const groupColumn=columns.find(column=>column.key===groupKey);
  const groupLabel=(row:Row)=>!readableSelectionCell(row,groupKey)?"受保护内容":creationGroupUnit ? selectionCreatedTimeGroupLabel(row.createdAt,creationGroupUnit) || "未填写创建时间" : String(groupColumn?choiceDisplayText(groupColumn,valueAt(row,groupColumn)):row[groupKey] || "") || `未填写${groupColumn?.label || "字段"}`;
  const filterScope=imageSearchRowId===null && !searchTerms.length && Object.keys(columnFilters).length ? JSON.stringify([
    filterRefresh,searchText,columnFilters,columnSort,groupBy,sort,direction,
    followShared?sharedView.data?.data?.revision:0,
    [...availableColumns].sort((left,right)=>left.key.localeCompare(right.key)).map(column=>[column.key,column.type,column.fallbackType]),
  ]) : null;
  const retainedResults=useMemo(()=>retainSelectionResults(retainedFilterRows,filterScope,rows,matchingRows,row=>groupBy==="none"?"":groupLabel(row),row=>Object.keys(columnFilters).every(key=>readableSelectionCell(row,key))),[retainedFilterRows,filterScope,rows,matchingRows]);
  useEffect(()=>{if(retainedResults!==retainedFilterRows)setRetainedFilterRows(retainedResults);},[retainedResults,retainedFilterRows]);
  const retainedGroupLabels=useMemo(()=>new Map(retainedResults?.entries.map(entry=>[entry.key,entry.groupLabel]) || []),[retainedResults]);
  const filteredRows = useMemo(() => {
    if(retainedResults){const current=new Map(rows.map(row=>[row._key,row]));return retainedResults.entries.map(entry=>current.get(entry.key)!);}
    if(!heldEdit || !editingRow)return matchingRows;
    // Use the latest permission-projected row while keeping its editing position.
    // Autosave may clear dirty state before the user finishes typing.
    const retained=matchingRows.filter(row=>row._key!==heldEdit.rowKey);
    retained.splice(Math.min(heldEdit.index,retained.length),0,editingRow);
    return retained;
  }, [rows, matchingRows, retainedResults, heldEdit, editingRow]);
  const allGrouped = useMemo(() => {
    const label = (row: Row) => !readableSelectionCell(row, groupKey) ? "受保护内容" : retainedGroupLabels.get(row._key) ?? (heldEdit && heldEdit.rowKey===row._key ? heldEdit.groupLabel : groupLabel(row));
    if (groupBy === "none") return [{ label: "", rows: filteredRows }];
    const groups = new Map<string, { label: string; rows: Row[] }>();
    for (const row of filteredRows) {
      const key = label(row), target = groups.get(key);
      if (target) target.rows.push(row);
      else groups.set(key, { label: key, rows: [row] });
    }
    return [...groups.values()];
  }, [groupBy, filteredRows, columns, heldEdit, retainedGroupLabels]);
  const allDisplayedRows = useMemo(() => allGrouped.flatMap(group => group.rows), [allGrouped]);
  const retainedCount = useMemo(() => {
    const matching = new Set(matchingRows.map(row => row._key));
    return allDisplayedRows.filter(row => !matching.has(row._key)).length;
  }, [allDisplayedRows, matchingRows]);
  const pageCount = Math.max(1, Math.ceil(allDisplayedRows.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * pageSize;
  const displayedRows = useMemo(() => allDisplayedRows.slice(pageStart, pageStart + pageSize), [allDisplayedRows, pageStart, pageSize]);
  const pageRowKeys = useMemo(() => new Set(displayedRows.map(row => row._key)), [displayedRows]);
  const rowNumberByKey = useMemo(() => selectionRowNumbers(rows), [rows]);
  const grouped = useMemo(() => {
    return allGrouped.map(group => ({...group, rows: group.rows.filter(row => pageRowKeys.has(row._key))})).filter(group => group.rows.length);
  }, [allGrouped, pageRowKeys]);
  const rowWindow = useSelectionRowWindow(sheetRef, grouped, rowHeight, [cellAnchor?.rowKey, focusedCell?.split("::")[0], heldEdit?.rowKey, findTarget?.rowKey, imagePreview?.rowKey, contextCell?.rowKey, textDetailTarget?.rowKey, draggedRow]);
  useEffect(() => { if (!data.isLoading && data.data && (rows.length || !data.data.data?.length) && page > pageCount) setPage(pageCount); }, [page, pageCount, data.isLoading, data.data, rows.length, setPage]);
  useEffect(() => { deferredNormalizations.current.clear(); setCellAnchor(null); setFocusedCell(null); setCopiedCells(new Set()); setCellTextEditing(false); setSelectedColumnKeys([]); columnSelectionAnchor.current = null; }, [currentPage, pageSize]);
  useEffect(() => {
    const rowKeys = new Set(filteredRows.map(row => row._key));
    setSelectedRows(current => { const next = current.filter(key => rowKeys.has(key)); return next.length === current.length ? current : next; });
    setSelectedCells(current => { const next = new Set([...current].filter(id => { const [rowKey, columnKey] = id.split("::"); return pageRowKeys.has(rowKey) && visible.includes(columnKey); })); return next.size === current.size ? current : next; });
    setSelectedColumnKeys(current => { const next = current.filter(key => visible.includes(key)); return next.length === current.length ? current : next; });
    if (columnSelectionAnchor.current && !visible.includes(columnSelectionAnchor.current)) columnSelectionAnchor.current = null;
  }, [filteredRows, pageRowKeys, visible]);
  const dirtyRows = useMemo(() => new Set(rows.filter((row) => !row.id || !sameRow(applyDeferredSelectionNormalizations(row, deferredNormalizations.current), original.current.get(row._key) || {})).map(row => row._key)), [rows, saving]);
  const dirtyCount = dirtyRows.size;
  const registrationSelectedIds = async () => {
    const chosen = selectedRows.length ? selectedRowKeys
      : selectedColumnKeys.length ? new Set<string>()
      : new Set([...selectedCells].map(id => id.slice(0, id.indexOf("::"))));
    const records = filteredRows.filter(row => chosen.has(row._key));
    if (!records.length) throw Error("请关闭工具箱，勾选款式行或选中款号单元格后再打开");
    if (accessLost || saving || deleting || transferring || releasing || records.some(row => !row.id || dirtyRows.has(row._key)))
      throw Error("请先完成所选款式的保存，再生成建档资料");
    if (!(await layout.ensureSaved())) throw Error("请先处理未保存的字段设置，再生成建档资料");
    return records.map(row => String(row.id));
  };

  const titleFields = columns.filter(column => visible.includes(column.key) && !column.deleted && !systemField(column) && ["长标题", "短标题"].includes(column.label) && (column.type || column.fallbackType || "text") === "text");
  const standardsFields = columns.filter(column => !column.deleted && !systemField(column) && standardsFieldKind(column.label) && (column.type || column.fallbackType || "text") === "text");
  const openStandardsAi = async () => {
    if (!archive || !canEdit || dirtyCount || saving || deleting || transferring || releasing) { message.warning("请先完成表格保存，再适配标准"); return; }
    if (!(await layout.ensureSaved())) { message.error("请先保存字段设置，再适配标准"); return; }
    if (!standardsFields.length) { message.info("请先添加安全类别、执行标准文本字段"); return; }
    const chosen = selectedRows.length ? selectedRowKeys : !selectedColumnKeys.length && selectedCells.size ? new Set([...selectedCells].map(id => id.slice(0, id.indexOf("::")))) : null;
    const editable = (row: Row, key: string) => readableSelectionCell(row, key) && !(row.hiddenCells || []).includes(key) && editableSelectionCell(row, key);
    const selected = filteredRows.filter(row => row.id && String(row.xutiStyleNo || "").trim() && !row.migrationLocked && (!chosen || chosen.has(row._key)) && standardsFields.some(field => editable(row, field.key)));
    if (!selected.length) { message.info("此范围没有可编辑的安全类别或执行标准；请核对款号与权限"); return; }
    selectionDrag.stop(); setContextCell(null); setCellTextEditing(false); setFocusedCell(null);
    setStandardsAi({ rows: selected.map(row => ({ id: String(row.id), rowKey: row._key, xutiStyleNo: String(row.xutiStyleNo), values: Object.fromEntries(standardsFields.filter(field => editable(row, field.key)).map(field => [field.key, String(valueAt(row, field) ?? "")])) })), scope: chosen ? "选中款式" : "当前筛选结果（含其他页）" });
  };
  const openTitleAi = async (requestedKeys?: string[], contextRowKey?: string) => {
    if (!canEdit || dirtyCount || saving || deleting || transferring || releasing) { message.warning("请先完成表格保存，再生成标题"); return; }
    if (!(await layout.ensureSaved())) { message.error("请先保存字段设置，再生成标题"); return; }
    const selectedKeys = (requestedKeys || selectedFields).filter(key => titleFields.some(field => field.key === key));
    const keys = selectedKeys.length ? selectedKeys : titleFields.map(field => field.key);
    if (!keys.length) { message.warning("请先显示文本类型的长标题或短标题字段"); return; }
    const regionRows = new Set([...selectedCells].map(id => id.slice(0, id.indexOf("::"))));
    const titleCellSelected = [...selectedCells].some(id => keys.includes(id.slice(id.indexOf("::") + 2)));
    const chosenRows = selectedRows.length ? selectedRowKeys : !selectedColumnKeys.length && (selectedCells.size > 1 || titleCellSelected) ? regionRows : contextRowKey ? new Set([contextRowKey]) : null;
    const readableEditable = (row: Row, key: string) => readableSelectionCell(row, key) && !(row.hiddenCells || []).includes(key) && editableSelectionCell(row, key);
    const eligible = filteredRows.filter(row => row.id && String(row.xutiStyleNo || "").trim() && !row.migrationLocked && (!chosenRows || chosenRows.has(row._key)) && titleFields.some(field => readableEditable(row, field.key)));
    if (!eligible.length) { message.info("此范围没有可处理的标题；仅处理已保存、有款号且可编辑的标题单元格"); return; }
    const aiRows = eligible.map(row => ({ id: String(row.id), rowKey: row._key, xutiStyleNo: String(row.xutiStyleNo),
      values: Object.fromEntries(titleFields.filter(field => readableEditable(row, field.key)).map(field => [field.key, String(valueAt(row, field) ?? "")])) }));
    const hasTargets = (mode: SelectionTitleAIMode) => aiRows.some(row => titleFields.some(field => keys.includes(field.key) && Object.hasOwn(row.values, field.key) && selectionTitleTargetEligible(mode, field.label === "长标题" ? "long" : "short", row.values[field.key])));
    const mode: SelectionTitleAIMode = hasTargets("blank") ? "blank" : hasTargets("complete") ? "complete" : "improve";
    selectionDrag.stop(); setContextCell(null); setCellTextEditing(false); setFocusedCell(null);
    setTitleAi({ rows: aiRows, keys, mode, scope: chosenRows ? "选中范围" : "当前筛选结果（含其他页）" });
  };
  const refreshTitles = async () => {
    tableHistory.clear();
    appliedSnapshot.current = undefined;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["style-selections"] }),
      ...(archive ? [rootQueryClient.invalidateQueries({ queryKey: ["product-archive-table"] })] : []),
    ]);
  };

  const findReadable = (row: Row, key: string) => readableSelectionCell(row, key) && !(row.hiddenCells || []).includes(key) && (row.cellAccess?.[key] || row.defaultCellAccess) !== "deny";
  const findText = (row: Row, column: Column) => {
    const raw = String(valueAt(row, column) ?? ""), reference = archiveReferenceKey(column.key);
    if (archive && reference === "status") return ({ ACTIVE: "在用", STOPPED: "停用", ARCHIVED: "归档" } as Record<string, string>)[raw] || raw;
    if (archive && archiveReferences?.[reference]) return archiveReferences[reference].find(option => String(option.id) === raw)?.name || raw;
    return choiceDisplayText(column, valueAt(row, column));
  };
  const findReplaceable = (row: Row, column: Column) => canEdit && findReadable(row, column.key) && editableSelectionCell(row, column.key) && column.key !== "registrationBatch" && !systemField(column) && !imageKeys.has(column.key) && (column.type || column.fallbackType) !== "image" && !collectionKeys.has(column.key);
  const findCells = (): TableFindCell[] => allDisplayedRows.flatMap(row => activeColumns.flatMap(column => {
    if (!findReadable(row, column.key) || imageKeys.has(column.key) || (column.type || column.fallbackType) === "image") return [];
    return [{ id: cellId(row._key, column.key), rowKey: row._key, columnKey: column.key, rowLabel: `第 ${rowNumberByKey.get(row._key)} 行`, columnLabel: column.label, text: findText(row, column), replaceable: findReplaceable(row, column) }];
  }));
  // A column search covers the complete filtered result, including other pages.
  // Keep the table's page-local selection for copying and formatting unchanged.
  const selectedFindIds = useMemo(() => selectedColumnKeys.length
    ? new Set(allDisplayedRows.flatMap(row => activeColumns.filter(column => selectedColumnKeys.includes(column.key)).map(column => cellId(row._key, column.key))))
    : selectedRows.length
      ? new Set(allDisplayedRows.filter(row => selectedRowKeys.has(row._key)).flatMap(row => activeColumns.map(column => cellId(row._key, column.key))))
      : selectedCells, [selectedColumnKeys, allDisplayedRows, activeColumns, selectedRows, selectedRowKeys, selectedCells]);
  const activeFindPoint = focusedCell ? { rowKey: focusedCell.split("::")[0], columnKey: focusedCell.split("::")[1] } : cellAnchor;
  const activeFindRow = activeFindPoint ? allDisplayedRows.find(row => row._key === activeFindPoint.rowKey) : undefined;
  const activeFindColumn = activeFindPoint ? activeColumns.find(column => column.key === activeFindPoint.columnKey) : undefined;
  const activeFindId = activeFindRow && activeFindColumn && findReadable(activeFindRow, activeFindColumn.key) && !imageKeys.has(activeFindColumn.key) && (activeFindColumn.type || activeFindColumn.fallbackType) !== "image"
    ? cellId(activeFindRow._key, activeFindColumn.key) : null;
  const navigateFind = (cell: TableFindCell) => {
    const index = allDisplayedRows.findIndex(row => row._key === cell.rowKey);
    if (index < 0) return;
    setFindTarget(cell); setPage(Math.floor(index / pageSize) + 1);
  };
  useEffect(() => {
    if (!findTarget) return;
    const row = allDisplayedRows.find(row => row._key === findTarget.rowKey), column = activeColumns.find(column => column.key === findTarget.columnKey);
    if (!row || !column || !findReadable(row, column.key)) { setFindTarget(null); return; }
    if (!pageRowKeys.has(row._key)) return;
    const point = { rowKey: row._key, columnKey: column.key };
    setCellAnchor(point); setFocusedCell(null); setCellTextEditing(false); setSelectedCells(new Set([cellId(row._key, column.key)]));
    rowWindow.revealRow(row._key);
    const target = sheetRef.current?.querySelector<HTMLElement>(`td[data-selection-row="${CSS.escape(row._key)}"][data-selection-column="${CSS.escape(column.key)}"]`);
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (target && sheetRef.current && !fixedOffsets.has(column.key)) {
      const covered = sheetRef.current.getBoundingClientRect().left + ROW_GUTTER_WIDTH + pinnedColumns.reduce((total, field) => total + field.width, 0) - target.getBoundingClientRect().left;
      if (covered > 0) sheetRef.current.scrollLeft -= covered;
    }
    setFindTarget(null);
  }, [findTarget, currentPage, pageSize, displayedRows, activeColumns]);
  const replaceFind = (changes: TableFindChange[], options: TableFindOptions) => {
    if (!canEdit || saving || deleting || transferring || releasing) throw Error("表格正在保存或操作中，请稍后重试");
    const byKey = new Map(rows.map(row => [row._key, row])), touched = new Set<string>(), styleRows = new Set<string>();
    const errorAt = (change: TableFindChange, issue: string): never => { throw Error(`${change.rowLabel} · ${change.columnLabel}：${issue}；本次替换未应用`); };
    for (const change of changes) {
      const row = byKey.get(change.rowKey), column = activeColumns.find(column => column.key === change.columnKey);
      if (!row || !column || !findReplaceable(row, column)) errorAt(change, "内容已删除或编辑权限已变化");
      if (findText(row!, column!) !== change.text) errorAt(change, "内容已更新，请重新查找");
      let nextValue = change.after;
      const reference = archiveReferenceKey(column!.key);
      if (archive && (archiveReferences?.[reference] || reference === "status")) {
        const candidates = reference === "status" ? [{ id: "ACTIVE", name: "在用", status: "ACTIVE" }, { id: "STOPPED", name: "停用", status: "ACTIVE" }, { id: "ARCHIVED", name: "归档", status: "ACTIVE" }] : archiveReferences![reference];
        const found = candidates.filter(option => (option.name === nextValue || String(option.id) === nextValue) && option.status === "ACTIVE" && !("hasChildren" in option && option.hasChildren));
        if (!nextValue && !["categoryId", "status"].includes(reference)) nextValue = "";
        else if (found.length !== 1) errorAt(change, "替换结果须对应唯一可用的关联选项");
        else nextValue = String(found[0].id);
      } else {
        try { nextValue = selectionReplacementValue(column!, valueAt(row!, column!), options); }
        catch (error) { errorAt(change, (error as Error).message); }
      }
      const issue = selectionReplacementError(column!, nextValue, !!archive);
      if (issue) errorAt(change, issue);
      if (column!.key === "color") {
        if (!findReadable(row!, "images")) errorAt(change, "关联图片不可查看，请在颜色编辑器中核对后修改");
        const colors = new Set(splitTags(nextValue));
        if (rowImages(row!).some(image => !image.colorFieldKey && image.color && !colors.has(image.color))) errorAt(change, "替换后会使图片颜色关联失效，请通过颜色标签编辑器同步改名");
      }
      if (column!.key === "xutiStyleNo") styleRows.add(row!._key);
      byKey.set(row!._key, withValue(row!, column!, nextValue)); touched.add(row!._key);
    }
    const next = rows.map(row => byKey.get(row._key)!);
    for (const change of changes) {
      const row = byKey.get(change.rowKey)!;
      const linked = rowImages(row).filter(image => image.colorFieldKey === change.columnKey && image.color);
      if (!linked.length) continue;
      if (!findReadable(row, "images")) errorAt(change, "关联图片不可查看，请先核对图片后修改标准颜色");
      const field = columns.find(column => column.key === change.columnKey);
      const colors = selectionImageColorValues(field, row.extraFields?.[change.columnKey]);
      if (linked.some(image => !colors.includes(image.color))) errorAt(change, "替换后会使图片标准颜色关联失效，请先处理对应图片");
    }
    const duplicates = duplicateStyleCounts(next);
    for (const key of styleRows) if (duplicates.has(selectionStyleKey(byKey.get(key)?.xutiStyleNo))) throw Error("替换后的序缇款号与其他记录重复；本次替换未应用");
    setRows(next); setCopiedCells(new Set());
    setErrors(current => Object.fromEntries(Object.entries(current).filter(([key]) => !touched.has(key.slice(0, key.indexOf(":"))))));
    return changes.length;
  };

  const update = (key: string, column: Column, value: unknown) => {
    const row=rows.find(row=>row._key===key);
    if(!canEdit || !row || !editableSelectionCell(row,column.key) || !readableSelectionCell(row,column.key) || readonlySystemField(column) || collectionKeys.has(column.key))return;
    if((column.type || column.fallbackType || "text")==="text" && pageRowKeys.has(key) &&
      comparable(valueAt(row,column))!==comparable(value) && (!heldEdit || heldEdit.rowKey!==key || heldEdit.columnKey!==column.key)) {
      setEditSession({rowKey:key,columnKey:column.key,index:filteredRows.findIndex(row=>row._key===key),groupLabel:allGrouped.find(group=>group.rows.some(row=>row._key===key))?.label || "",view:editView,access:JSON.stringify([row.cellAccess,row.hiddenCells,row.defaultCellAccess,row.migrationLocked])});
    }
    setCopiedCells(new Set());
    const deferredId = cellId(key, column.key);
    const deferred = deferredNormalizations.current.get(deferredId);
    if (deferred && value !== deferred.raw) deferredNormalizations.current.delete(deferredId);
    setRows((current) => current.map((row) => row._key === key ? withValue(row, column, value) : row));
    setErrors((current) => { const next = { ...current }; delete next[`${key}:${column.key}`]; return next; });
  };
  const updateTags = (row: Row, column: Column, value: string, rename?: { from: string; to: string }) => {
    if (column.key !== "color" || !rename || rename.from === rename.to) { update(row._key, column, value); return; }
    const linked = rowImages(row).some(image => !image.colorFieldKey && image.color === rename.from);
    if (!readableSelectionCell(row, "images") || linked && !editableSelectionCell(row, "images")) return "关联图片受保护，请先取得图片编辑权限再修改颜色";
    setCopiedCells(new Set());
    setRows(current => current.map(item => item._key === row._key && editableSelectionCell(item, column.key) && (!linked || editableSelectionCell(item, "images")) ? { ...withValue(item, column, value), ...(linked ? { images: rowImages(item).map(image => !image.colorFieldKey && image.color === rename.from ? { ...image, color: rename.to } : image) } : {}) } : item));
    setErrors(current => { const next = { ...current }; delete next[`${row._key}:${column.key}`]; return next; });
  };
  const add = (count = 1) => {
    if (!canAdd) return;
    const nextOrder = Math.max(0, ...rows.map((row) => Number(row.sortOrder || 0))) + 1;
    const next = Array.from({ length: count }, (_, index) => ({ _key: crypto.randomUUID(), images: [], labelImages: [], cellColors: {}, extraFields: {}, sortOrder: nextOrder + index, rowColor: "NONE" }));
    setRows(current => [...current, ...next]); setSelectedRows(next.map(row => row._key));
  };
  const deleteRows = async () => {
    if (!canEdit || !selectedRows.length || deleting) return message.warning("请先勾选需要删除的行");
    try {
      const count = selectedRows.length;
      await tableHistory.deleteRows(selectedRowKeys);
      await queryClient.invalidateQueries({ queryKey: ["style-selections"] }); message.success(`已删除 ${count} 行`);
    } catch (error) { message.error((error as Error).message); }
  };
  const applyColor = (color: string) => {
    if (!canEdit || !selectedCells.size) return message.warning("请单击或拖动选择需要填色的单元格");
    setRows((current) => current.map((row) => {
      const matches = activeColumns.filter((column) => selectedCells.has(cellId(row._key, column.key)) && editableSelectionCell(row,column.key));
      if (!matches.length) return row;
      const cellColors = { ...(row.cellColors || {}) };
      for (const column of matches) { if (color === "NONE") delete cellColors[column.key]; else cellColors[column.key] = color; }
      return { ...row, cellColors };
    }));
  };
  const moveRow = (fromKey: string, toKey: string, keys = [fromKey]) => {
    if (!canEdit || saving || deleting || fromKey === toKey || keys.includes(toKey)) return;
    if (sort !== "sortOrder" || direction !== "asc" || columnSort || groupBy !== "none") return void message.info("请先切换到手动排序并取消分组，再拖动行");
    if(rows.some(row=>columns.some(column=>!editableSelectionCell(row,column.key))))return void message.warning("存在受保护或他人认领的行，不能调整行顺序");
    setCopiedCells(new Set()); setCellAnchor(null); setFocusedCell(null); setCellTextEditing(false);
    setRetainedFilterRows(current=>current?{...current,entries:reorderSelectionItems(current.entries,keys,fromKey,toKey,entry=>entry.key)}:current);
    setRows(current => { const next = reorderSelectionItems(current, keys, fromKey, toKey, row => row._key); return next === current ? current : next.map((item, index) => ({ ...item, sortOrder: index + 1 })); });
  };
  const moveColumn = (fromKey: string, toKey: string, keys?: string[]) => {
    if (fromKey === toKey || keys?.includes(toKey)) return;
    if (keys) {
      const region = (key: string) => fixedColumns.includes(key) ? "fixed" : pinnedColumns.length && selectedColumnGroup ? selectedColumnGroup.columnKeys.includes(key) ? "group" : "other" : "free";
      if (keys.some(key => region(key) !== region(toKey))) return void message.info("请在同一固定区域或字段分组内调整顺序；跨区域移动请先取消固定或切换全部字段");
    } else { setSelectedColumnKeys([]); columnSelectionAnchor.current = null; setSelectedCells(new Set()); }
    setCopiedCells(new Set()); setCellAnchor(null); setFocusedCell(null); setCellTextEditing(false);
    setColumns(current => reorderSelectionItems(current, keys || [fromKey], fromKey, toKey, column => column.key));
  };
  const reorderActions = useRef({ moveRow, moveColumn }); reorderActions.current = { moveRow, moveColumn };
  useEffect(()=>{
    const cancel=()=>{shiftDrag.current=null;setShiftTarget(null);};
    const move=(event:MouseEvent)=>{
      const drag=shiftDrag.current;
      if (!drag) return;
      if (!(event.buttons & 1)) return cancel();
      if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
      drag.moved = true;
      const target=event.target instanceof Element?event.target.closest<HTMLElement>("[data-reorder-axis]"):null;
      setShiftTarget(target?.dataset.reorderAxis === drag.type && target.dataset.reorderKey ? drag.type + ":" + target.dataset.reorderKey : null);
    };
    const drop=(event:MouseEvent)=>{
      const drag=shiftDrag.current;
      const target=event.target instanceof Element?event.target.closest<HTMLElement>("[data-reorder-axis]"):null;
      if(drag?.moved && target?.dataset.reorderAxis===drag.type && target.dataset.reorderKey){
        if(drag.type==="row")reorderActions.current.moveRow(drag.key,target.dataset.reorderKey,drag.keys);else reorderActions.current.moveColumn(drag.key,target.dataset.reorderKey,drag.keys);
      } else if (drag && !drag.moved && drag.clickFrom) {
        if (drag.type === "column") columnSelectionAnchor.current = drag.clickFrom;
        axisActions.current(drag.type, drag.clickFrom, drag.key);
      }
      cancel();
    };
    const escape=(event:KeyboardEvent)=>{if(event.key==="Escape")cancel();};
    window.addEventListener("mousemove",move);window.addEventListener("mouseup",drop);window.addEventListener("blur",cancel);window.addEventListener("keydown",escape);
    return()=>{window.removeEventListener("mousemove",move);window.removeEventListener("mouseup",drop);window.removeEventListener("blur",cancel);window.removeEventListener("keydown",escape);};
  },[]);
  const rectangleLookup = useMemo(() => ({ rows: new Map(displayedRows.map((row, index) => [row._key, index])), columns: new Map(activeColumns.map((column, index) => [column.key, index])) }), [displayedRows, activeColumns]);
  const flushRectangle = () => {
    cancelAnimationFrame(rectangleFrame.current); rectangleFrame.current = 0;
    const pending = pendingRectangle.current; pendingRectangle.current = null;
    if (!pending) return;
    const r1 = rectangleLookup.rows.get(pending.from.rowKey) ?? -1, r2 = rectangleLookup.rows.get(pending.to.rowKey) ?? -1;
    const c1 = rectangleLookup.columns.get(pending.from.columnKey) ?? -1, c2 = rectangleLookup.columns.get(pending.to.columnKey) ?? -1;
    if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return;
    const signature = [Math.min(r1, r2), Math.max(r1, r2), Math.min(c1, c2), Math.max(c1, c2)].join(":");
    if (rectangleBounds.current?.lookup === rectangleLookup && rectangleBounds.current.signature === signature) return;
    rectangleBounds.current = { lookup: rectangleLookup, signature };
    const next = new Set<string>();
    for (let row = Math.min(r1, r2); row <= Math.max(r1, r2); row++) for (let column = Math.min(c1, c2); column <= Math.max(c1, c2); column++) next.add(cellId(displayedRows[row]._key, activeColumns[column].key));
    setSelectedCells(next);
  };
  const flushRectangleRef = useRef(flushRectangle); flushRectangleRef.current = flushRectangle;
  const selectRectangle = (from: { rowKey: string; columnKey: string }, to: { rowKey: string; columnKey: string }) => {
    pendingRectangle.current = { from, to };
    if (!rectangleFrame.current) rectangleFrame.current = requestAnimationFrame(() => flushRectangleRef.current());
  };
  const selectAxis = (type: "row" | "column", from: string, to: string) => {
    const keys = type === "row" ? displayedRows.map(row => row._key) : activeColumns.map(column => column.key);
    const first = keys.indexOf(from), last = keys.indexOf(to);
    if (first < 0 || last < 0) return;
    const range = new Set(keys.slice(Math.min(first, last), Math.max(first, last) + 1));
    const chosenRows = type === "row" ? displayedRows.filter(row => range.has(row._key)) : displayedRows;
    const chosenColumns = type === "column" ? activeColumns.filter(column => range.has(column.key)) : activeColumns;
    const next = new Set(chosenRows.flatMap(row => chosenColumns.map(column => cellId(row._key, column.key))));
    setSelectedCells(current => current.size === next.size && [...next].every(id => current.has(id)) ? current : next);
    const columnKeys = type === "column" ? chosenColumns.map(column => column.key) : [];
    setSelectedColumnKeys(current => current.length === columnKeys.length && current.every((key, index) => key === columnKeys[index]) ? current : columnKeys);
    if (type === "row") columnSelectionAnchor.current = null;
    setSelectedRows(type === "row" ? chosenRows.map(row => row._key) : []);
    if (chosenRows.length && chosenColumns.length) setCellAnchor({ rowKey: chosenRows[0]._key, columnKey: chosenColumns[0].key });
  };
  axisActions.current = selectAxis;
  const selectColumns = (keys: readonly string[]) => {
    const chosenColumns = activeColumns.filter(column => keys.includes(column.key));
    const next = selectionAllCells(displayedRows, chosenColumns);
    setSelectedCells(current => current.size === next.size && [...next].every(id => current.has(id)) ? current : next);
    const columnKeys = chosenColumns.map(column => column.key);
    setSelectedColumnKeys(current => current.length === columnKeys.length && current.every((key, index) => key === columnKeys[index]) ? current : columnKeys);
    setSelectedRows([]);
    setCellAnchor(displayedRows.length && chosenColumns.length ? { rowKey: displayedRows[0]._key, columnKey: chosenColumns[0].key } : null);
  };
  const changeCheckedRows = (next: (current: string[]) => string[]) => {
    selectionDrag.stop();
    setSelectedColumnKeys([]); columnSelectionAnchor.current = null;
    setSelectedCells(new Set()); setCellAnchor(null); setFocusedCell(null); setCellTextEditing(false);
    setSelectedRows(next);
  };
  const dragAxis = (axis: { type: "row" | "column"; key: string; base?: string[]; toggled?: string[] }, key: string) => {
    if (axis.type === "column" && axis.base) selectColumns(key === axis.key ? axis.toggled || [] : dragColumnSelection(activeColumns.map(column => column.key), axis.base, axis.key, key, true));
    else selectAxis(axis.type, axis.key, key);
  };
  const selectionDrag = useSelectionDrag(sheetRef, element => {
    const reorder = shiftDrag.current;
    if (reorder) {
      const target = element.closest<HTMLElement>("[data-reorder-axis]");
      if (reorder.moved) setShiftTarget(target?.dataset.reorderAxis === reorder.type && target.dataset.reorderKey ? reorder.type + ":" + target.dataset.reorderKey : null);
      return;
    }
    const axis = axisSelection.current;
    if (axis) {
      const key = axis.type === "row" ? element.closest<HTMLElement>("tr[data-selection-row]")?.dataset.selectionRow : element.dataset.selectionColumn;
      if (key) dragAxis(axis, key);
    } else if (dragCellAnchor.current && element.dataset.selectionRow && element.dataset.selectionColumn) {
      selectRectangle(dragCellAnchor.current, { rowKey: element.dataset.selectionRow, columnKey: element.dataset.selectionColumn });
    }
  }, () => { flushRectangleRef.current(); selectingCells.current = false; axisSelection.current = null; dragCellAnchor.current = null; });
  const changeColumnGroup = (key: string) => {
    selectionDrag.stop(); setColumnGroupId(key); setColumnTabVisit(current => current + 1); setCopiedCells(new Set()); setSelectedCells(new Set());
    setCellAnchor(null); setFocusedCell(null); setCellTextEditing(false); setFilterColumn(null); setContextCell(null);
    setSelectedColumnKeys([]); columnSelectionAnchor.current = null;
  };
  const axisMouseDown = (event: React.MouseEvent<HTMLElement>, type: "row" | "column", key: string) => {
    nativeTextDragCleanup.current?.(); rectangleBounds.current = null;
    if (event.button === 2 && type === "column") {
      event.preventDefault();
      if (!selectedFields.includes(key)) { columnSelectionAnchor.current = key; selectAxis(type, key, key); }
      return;
    }
    if (event.button !== 0) return;
    event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); selectionDrag.stop();
    setCellTextEditing(false); selectingCells.current = false; setCellAnchor(null);
    if (type === "column" && (event.ctrlKey || event.metaKey)) {
      // Ctrl/⌘+click toggles one column, Ctrl/⌘+Shift adds a range, Ctrl/⌘+drag adds the dragged range.
      shiftDrag.current = null;
      const next = nextColumnSelection(activeColumns.map(column => column.key), { selected: selectedColumnKeys, anchor: columnSelectionAnchor.current }, key, { shift: event.shiftKey, toggle: true });
      columnSelectionAnchor.current = next.anchor; selectColumns(next.selected);
      if (event.shiftKey) { axisSelection.current = null; return; }
      axisSelection.current = { type, key, base: selectedColumnKeys, toggled: next.selected };
      selectionDrag.start(event, type);
      return;
    }
    const selected = type === "column" ? selectedColumnKeys : selectedRows;
    const groupDrag = selected.length > 1 && selected.includes(key);
    if(event.shiftKey || groupDrag){
      axisSelection.current=null;
      if(type==="row" && (!canEdit || saving || deleting))return;
      if(type==="row" && (sort!=="sortOrder" || direction!=="asc" || columnSort || groupBy!=="none")){message.info("请先切换到手动排序并取消分组，再拖动行");return;}
      const keys = selected.includes(key) ? [...selected] : [key];
      const clickFrom = type === "column" && event.shiftKey ? columnSelectionAnchor.current || key : groupDrag && !event.shiftKey ? key : undefined;
      shiftDrag.current={type,key,keys,clickFrom,startX:event.clientX,startY:event.clientY,moved:false};setShiftTarget(null);selectionDrag.start(event,type);return;
    }
    selectionDrag.start(event, type);
    if (type === "column") columnSelectionAnchor.current = key;
    axisSelection.current = { type, key }; selectAxis(type, key, key);
  };
  const axisMouseEnter = (type: "row" | "column", key: string) => {
    if(shiftDrag.current)return;
    const anchor = axisSelection.current;
    if (anchor?.type === type) dragAxis(anchor, key);
  };
  const nativeTextDrag = (event: React.MouseEvent<HTMLElement>, rowKey: string, columnKey: string, input: HTMLInputElement | HTMLTextAreaElement) => {
    nativeTextDragCleanup.current?.();
    const origin = event.currentTarget, startX = event.clientX, startY = event.clientY;
    const cancel = () => {
      nativeTextDragCleanup.current = null;
      window.removeEventListener("mousemove", move, true); window.removeEventListener("mouseup", cancel);
      window.removeEventListener("blur", cancel); window.removeEventListener("keydown", escape);
    };
    const move = (moveEvent: MouseEvent) => {
      if (!(moveEvent.buttons & 1)) { cancel(); return; }
      const bounds = origin.getBoundingClientRect();
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 6 ||
        moveEvent.clientX >= bounds.left - 4 && moveEvent.clientX <= bounds.right + 4 && moveEvent.clientY >= bounds.top - 4 && moveEvent.clientY <= bounds.bottom + 4) return;
      moveEvent.preventDefault(); cancel();
      if (input.selectionEnd !== null) { try { input.setSelectionRange(input.selectionEnd, input.selectionEnd); } catch {} }
      const point = { rowKey, columnKey };
      rectangleBounds.current = null;
      selectionDrag.start(moveEvent, "both", true);
      dragCellAnchor.current = point; axisSelection.current = null;
      clearSelectedRows(); clearSelectedColumnKeys(); columnSelectionAnchor.current = null;
      setCellTextEditing(false); setAnchorIfChanged(rowKey, columnKey); selectingCells.current = true; setSingleCellSelection(rowKey, columnKey);
    };
    const escape = (keyEvent: KeyboardEvent) => { if (keyEvent.key === "Escape") cancel(); };
    nativeTextDragCleanup.current = cancel;
    window.addEventListener("mousemove", move, true); window.addEventListener("mouseup", cancel);
    window.addEventListener("blur", cancel); window.addEventListener("keydown", escape);
  };
  const cellMouseDown = (event: React.MouseEvent<HTMLElement>, rowKey: string, columnKey: string) => {
    nativeTextDragCleanup.current?.(); rectangleBounds.current = null;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const textInput = target?.closest<HTMLInputElement | HTMLTextAreaElement>("input:not([type=checkbox]):not([type=date]), textarea");
    if (cellTextEditing && cellAnchor?.rowKey === rowKey && cellAnchor.columnKey === columnKey && textInput) { nativeTextDrag(event, rowKey, columnKey, textInput); return; }
    if (textInput && selectedCells.size === 1 && selectedCells.has(cellId(rowKey, columnKey)) && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      selectionDrag.stop(); dragCellAnchor.current = null; axisSelection.current = null;
      selectingCells.current = false; setCellTextEditing(true);
      nativeTextDrag(event, rowKey, columnKey, textInput);
      return; // Let the browser place the caret and drag-select text normally.
    }
    const control = target?.closest("button, a, .ant-select, input[type=checkbox], input[type=date]");
    if (!control) { event.preventDefault(); selectionDrag.start(event); }
    axisSelection.current = null; clearSelectedRows(); setCellTextEditing(false);
    clearSelectedColumnKeys(); columnSelectionAnchor.current = null;
    const point = { rowKey, columnKey };
    dragCellAnchor.current = control ? null : point;
    selectingCells.current = !control;
    setAnchorIfChanged(rowKey, columnKey);
    setSingleCellSelection(rowKey, columnKey);
    if (!control) (textInput || event.currentTarget.querySelector<HTMLElement>(".selection-formatted-value") || event.currentTarget).focus({ preventScroll: true });
  };
  const cellMouseEnter = (rowKey: string, columnKey: string) => { if (dragCellAnchor.current) selectRectangle(dragCellAnchor.current, { rowKey, columnKey }); };
  const selectFilledAxis = (vertical: boolean, towardEnd: boolean) => {
    const row = displayedRows.find(row => row._key === cellAnchor?.rowKey);
    const column = activeColumns.find(column => column.key === cellAnchor?.columnKey);
    if (!row || !column) return;
    // Extend the whole selected band, keeping the original anchor on the moving axis.
    const bandRowKeys = new Set([row._key]), bandColumnKeys = new Set([column.key]);
    for (const id of selectedCells) {
      const [rowKey, columnKey] = id.split("::");
      if (rectangleLookup.rows.has(rowKey) && rectangleLookup.columns.has(columnKey)) {
        bandRowKeys.add(rowKey); bandColumnKeys.add(columnKey);
      }
    }
    const bandRows = displayedRows.filter(row => bandRowKeys.has(row._key));
    const bandColumns = activeColumns.filter(column => bandColumnKeys.has(column.key));
    const hasContent = (row: Row, column: Column) => {
      if (!readableSelectionCell(row, column.key)) return false;
      if (column.key === "images") return rowImages(row).length > 0;
      if (column.key === "labelImages") return rowLabelImages(row).length > 0;
      if (column.custom && column.type === "image") return fieldImages(valueAt(row, column)).length > 0;
      if (column.key === "collectionInventory") return (row.collectionInventory || []).length > 0;
      return String(valueAt(row, column) ?? "").trim() !== "";
    };
    const start = vertical ? displayedRows.indexOf(row) : activeColumns.indexOf(column);
    const length = vertical ? displayedRows.length : activeColumns.length;
    let boundary = -1;
    for (let index = towardEnd ? length - 1 : 0; towardEnd ? index >= start : index <= start; index += towardEnd ? -1 : 1) {
      if (vertical ? bandColumns.some(column => hasContent(displayedRows[index], column))
        : bandRows.some(row => hasContent(row, activeColumns[index]))) { boundary = index; break; }
    }
    if (boundary < 0) return;
    const from = Math.min(start, boundary), to = Math.max(start, boundary) + 1;
    const chosenRows = vertical ? displayedRows.slice(from, to) : bandRows;
    const chosenColumns = vertical ? bandColumns : activeColumns.slice(from, to);
    const origin = { rowKey: row._key, columnKey: column.key };
    const end = { rowKey: vertical ? displayedRows[boundary]._key : row._key, columnKey: vertical ? column.key : activeColumns[boundary].key };
    const elementAt = (point: typeof origin) => sheetRef.current?.querySelector<HTMLElement>(`td[data-selection-row="${CSS.escape(point.rowKey)}"][data-selection-column="${CSS.escape(point.columnKey)}"]`);
    selectionDrag.stop();
    (elementAt(origin) || sheetRef.current?.querySelector<HTMLElement>("table"))?.focus({ preventScroll: true });
    clearSelectedColumnKeys(); columnSelectionAnchor.current = null;
    setAnchorIfChanged(origin.rowKey, origin.columnKey); setFocusedCell(null); setCellTextEditing(false); selectingCells.current = false;
    clearSelectedRows(); setCopiedCells(current => current.size ? new Set() : current); setSelectedCells(selectionAllCells(chosenRows, chosenColumns));
    rowWindow.revealRow(end.rowKey);
    elementAt(end)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const copyValue = (row: Row, column: Column) => {
    if(!readableSelectionCell(row,column.key))return "••••";
    const value = imageKeys.has(column.key) ? (column.key === "images" ? rowImages(row) : rowLabelImages(row)).map(image => image.url).join("; ") : column.custom && column.type === "image" ? fieldImages(valueAt(row,column)).map(image => image.url).join("; ") : column.key === "collectionInventory" ? (row.collectionInventory || []).reduce((sum:number,item:Row)=>sum+item.available+item.production,0) : valueAt(row,column);
    return choiceClipboardText(column,value);
  };
  const [officeCopyRequest, setOfficeCopyRequest] = useState<OfficeCopyRequest | null>(null);
  const copyCells = (event: ClipboardEvent<HTMLElement>, rowKey: string, columnKey: string) => {
    if (!event.currentTarget.contains(event.target as Node) || (cellTextEditing && selectedCells.size <= 1)) return;
    const selected = selectedCells.size ? selectedCells : new Set([cellId(rowKey, columnKey)]);
    const positions = [...selected].map((value) => { const [r, c] = value.split("::"); return { r: rowPositions.get(r) ?? -1, c: columnPositions.get(c) ?? -1 }; }).filter((item) => item.r >= 0 && item.c >= 0);
    if (!positions.length) {
      const text = selectionRangeHeaderText(activeColumns, selectedColumnKeys);
      if (text) { event.preventDefault(); event.clipboardData.setData("text/plain", text); }
      return;
    }
    const minRow = Math.min(...positions.map((item) => item.r)), maxRow = Math.max(...positions.map((item) => item.r)), minCol = Math.min(...positions.map((item) => item.c)), maxCol = Math.max(...positions.map((item) => item.c));
    // Ctrl/⌘ column selections are not contiguous: copy just the chosen columns side by side.
    const chosenRows = [...new Set(positions.map((item) => item.r))].sort((a, b) => a - b), chosenCols = [...new Set(positions.map((item) => item.c))].sort((a, b) => a - b);
    const product = chosenRows.length * chosenCols.length === positions.length;
    const rowIndexes = product ? chosenRows : Array.from({ length: maxRow - minRow + 1 }, (_, r) => minRow + r);
    const colIndexes = product ? chosenCols : Array.from({ length: maxCol - minCol + 1 }, (_, c) => minCol + c);
    const cells: OfficeClipboardCell[][] = rowIndexes.map(r => colIndexes.map(c => {
      const row = displayedRows[r], column = activeColumns[c];
      if (!selected.has(cellId(row._key, column.key))) return { text: "" };
      const text = copyValue(row, column);
      if (!readableSelectionCell(row, column.key)) return { text };
      const images = column.key === "images" ? rowImages(row) : column.key === "labelImages" ? rowLabelImages(row)
        : column.custom && column.type === "image" ? fieldImages(valueAt(row, column)) : [];
      const image = images[0];
      return { text, ...(image ? { image: { rowId: String(row.id || ""), columnKey: column.key, imageId: image.id },
        imageLabel: `${readableSelectionCell(row, "xutiStyleNo") && row.xutiStyleNo ? row.xutiStyleNo : `第 ${rowNumberByKey.get(row._key)} 行`} · ${column.label}` } : {}) };
    }));
    const text = positions.length === 1 ? cells[0][0].text
      : cells.map(row => row.map(({ text: value }) => {
        return /[\t\n\r"]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
      }).join("\t")).join("\n");
    event.preventDefault(); event.clipboardData.clearData();
    if (!cells.some(row => row.some(cell => cell.image))) {
      copiedSingleValue.current = positions.length === 1 ? text : null;
      event.clipboardData.setData("text/plain", text); setCopiedCells(new Set(selected));
      event.clipboardData.setData("text/html", officeClipboardHtml(cells));
      return;
    }
    // Never leave URL-only text available while pictures are still loading.
    event.clipboardData.setData("text/plain", ""); copiedSingleValue.current = null; setCopiedCells(new Set());
    setOfficeCopyRequest({ cells, headers: colIndexes.map(index => activeColumns[index].label), text, selected: new Set(selected) });
  };
  const pasteCells = (event: ClipboardEvent<HTMLTableCellElement>, rowKey: string, columnKey: string) => {
    if (!canEdit || event.defaultPrevented) return;
    const isImageColumn = (column: Column) => imageKeys.has(column.key) || (!!column.custom && column.type === "image");
    const imageColumn = activeColumns.find(column => column.key === columnKey);
    const hasClipboardImages = selectionClipboardImages(event.clipboardData).length > 0;
    const text = event.clipboardData.getData("text/plain");
    if (imageColumn && isImageColumn(imageColumn) && (hasClipboardImages || (!text.includes("\t") && selectedCells.size <= 1))) {
      if (!selectionTextPasteTarget(event.target)) imagePasteHandlers.current.get(cellId(rowKey, columnKey))?.(event);
      return;
    }
    const editingText = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
    if (!text && copiedSingleValue.current !== "") return;
    const copiedSingle = copiedSingleValue.current !== null && copiedSingleValue.current.replace(/\r/g, "") === text.replace(/\r/g, "");
    const matrix = copiedSingle ? [[text.replace(/\r\n?/g, "\n")]] : parseSelectionClipboard(text);
    const grid = matrix.length > 1 || matrix[0].length > 1;
    if (editingText && (cellTextEditing || (!grid && matrix[0][0] === text && selectedCells.size <= 1))) return;
    const rowStart = allDisplayedRows.findIndex((row) => row._key === rowKey), columnStart = activeColumns.findIndex((column) => column.key === columnKey);
    const rowIndexByKey = new Map(allDisplayedRows.map((row, index) => [row._key, index]));
    const selectedPositions = selectedCells.size > 1 && selectedCells.has(cellId(rowKey, columnKey))
      ? [...selectedCells].map((value) => {
          const sep = value.indexOf("::");
          const r = rowIndexByKey.get(value.slice(0, sep)) ?? -1;
          const c = columnPositions.get(value.slice(sep + 2)) ?? -1;
          return { rowIndex: r, colIndex: c };
        }).filter((item) => item.rowIndex >= 0 && item.colIndex >= 0)
      : [];
    const plan = planSelectionPaste({
      matrix,
      anchorRowIndex: rowStart,
      anchorColIndex: columnStart,
      selectedPositions,
      totalRowCount: allDisplayedRows.length,
      totalColCount: activeColumns.length,
    });
    const writableCells = plan.cells.filter((item) => {
      const column = activeColumns[item.colIndex];
      return !!column && !isImageColumn(column) && !collectionKeys.has(column.key);
    });
    if (!writableCells.length) return;
    event.preventDefault(); setCopiedCells(new Set()); copiedSingleValue.current = null;
    setRows((current) => {
      const nextOrder = Math.max(0, ...current.map(row => Number(row.sortOrder || 0))) + 1;
      const added = Array.from({ length: plan.appendRowCount }, (_, index) => ({ _key: crypto.randomUUID(), images: [], labelImages: [], cellColors: {}, extraFields: {}, sortOrder: nextOrder + index, rowColor: "NONE" }));
      const targets = [...allDisplayedRows, ...added];
      const updatesByRowKey = new Map<string, Array<{ column: Column; value: string }>>();
      for (const item of writableCells) {
        const targetRow = targets[item.rowIndex];
        const column = activeColumns[item.colIndex];
        if (!targetRow || !column) continue;
        const list = updatesByRowKey.get(targetRow._key) || [];
        list.push({ column, value: item.value });
        updatesByRowKey.set(targetRow._key, list);
      }
      return [...current, ...added].map(row => {
        const updates = updatesByRowKey.get(row._key);
        if (!updates) return row;
        let next = row;
        for (const { column, value } of updates) next = withValue(next, column, value);
        return next;
      });
    });
  };
  const save = async (onlyKeys?: Set<string>) => {
    if (!canEdit || saveLock.current) return;
    const allRows = tableHistory.getRows();
    const changed = allRows.filter((row) => (!onlyKeys || onlyKeys.has(row._key)) && attempts.current.eligible(row) && (!row.id || !sameRow(applyDeferredSelectionNormalizations(row, deferredNormalizations.current), original.current.get(row._key) || {})));
    if (!changed.length) return;
    const lastRow = canAdd ? selectionLastRow(allRows) : undefined;
    saveLock.current = true;
    setSaving(true);
    // A read started before this write must not replace the successful response.
    await queryClient.cancelQueries({ queryKey: ["style-selections"] });
    const failed: Record<string, string> = {};
    const savedRows: Record<string, { sent: Row; saved: Row }> = {};
    try {
      // A new private field must be registered before its first cell value is written.
      if (!(await layout.ensureSaved())) return;
      for (const row of changed) {
        const rowForSave = row.id ? applyDeferredSelectionNormalizations(row, deferredNormalizations.current) : row;
        let body: Row = Object.fromEntries(baseKeys.map((key) => [key, clean(rowForSave[key])]));
        body.registrationBatch = normalizeSelection(rowForSave).registrationBatch;
        body.images = rowImages(rowForSave); body.labelImages = rowLabelImages(rowForSave); body.cellColors = rowForSave.cellColors || {}; body.cellAlignments = rowForSave.cellAlignments || {}; body.cellVerticalAlignments = rowForSave.cellVerticalAlignments || {}; body.cellTextColors = rowForSave.cellTextColors || {}; body.cellNumberFormats = rowForSave.cellNumberFormats || {}; body.extraFields = rowForSave.extraFields || {}; body.sortOrder = Number(rowForSave.sortOrder || 0); body.rowColor = rowForSave.rowColor || "NONE";
        if (hasSelectionCreationTimeDraft(rowForSave)) body.createdAt = selectionCreationTimeForSave(rowForSave);
        if (row.id) body.expectedUpdatedAt = row.updatedAt;
        if(row.id)body=selectionDelta(body,original.current.get(row._key) || {});
        // Unsaved pasted rows participate too, so only the final row can append.
        if (row === lastRow) body.ensureTrailingBlank = true;
        const attempt = attempts.current.start(row, body);
        try {
          const creationIssue = selectionCreationTimeError(attempt.sent);
          if (creationIssue) throw Object.assign(new Error(creationIssue), { status: 400, details: { fieldErrors: { registrationBatch: [creationIssue] } } });
          for(const column of columns.filter(column=>!column.deleted && (column.type || column.fallbackType || column.textConfig) && !collectionKeys.has(column.key) && (column.custom?column.key in (attempt.body.extraFields || {}):column.key in attempt.body))){const issue=fieldValueError({...column,type:column.type || column.fallbackType},column.custom?attempt.body.extraFields?.[column.key]:imageKeys.has(column.key)?JSON.stringify(attempt.body[column.key] || []):attempt.body[column.key]);if(issue)throw Object.assign(new Error(column.label+"："+issue),{status:400});}
          for (const image of rowImages(attempt.sent)) {
            const key = image.colorFieldKey || "color";
            if (key === "protected") continue;
            const prior = rowImages(original.current.get(row._key) || {}).find(value => value.id === image.id);
            const unchanged = prior && prior.url === image.url && prior.color === image.color && prior.colorFieldKey === image.colorFieldKey;
            const basisChanged = image.colorFieldKey ? Object.hasOwn(attempt.body.extraFields || {}, key) : Object.hasOwn(attempt.body, "color");
            if (unchanged && !basisChanged) continue;
            if (!image.color || !readableSelectionCell(attempt.sent, key)) continue;
            const field = columns.find(column => column.key === key);
            const colors = key === "color" ? splitTags(attempt.sent.color) : selectionImageColorValues(field, attempt.sent.extraFields?.[key]);
            if (!colors.includes(image.color)) throw Object.assign(new Error(`图片颜色必须来自${image.colorFieldKey ? "标准颜色" : "供应商颜色"}字段`), { status: 400 });
          }
          for (const key of moneyKeys) if (attempt.body[key] && !/^\d+(\.\d{1,2})?$/.test(String(attempt.body[key]))) throw Object.assign(new Error("金额最多两位小数且不能为负数"), { status: 400 });
          const result = await api(attempt.sent.id ? `/style-selections/${attempt.sent.id}` : "/style-selections", attempt.sent.id ? "PATCH" : "POST", attempt.body, attempt.key);
          const saved: Row = { ...attempt.sent, ...normalizeSelection(result.data), _key: row._key };
          delete saved.creationTimeDraft;
          savedRows[row._key] = { sent: attempt.sent, saved };
          original.current.set(row._key, saved);
          attempts.current.succeed(row._key);
        } catch (error) {
          const fieldErrors = (error as { details?: { fieldErrors?: Record<string, string[]> } }).details?.fieldErrors;
          const knownFields = Object.entries(fieldErrors || {}).map(([field, messages]) => [field === "createdAt" ? "registrationBatch" : field, messages] as const).filter(([field, messages]) => baseKeys.includes(field) && messages.length);
          if (knownFields.length) for (const [field, messages] of knownFields) failed[`${row._key}:${field}`] = messages.join("；");
          else if ((error as Error).message.includes("序缇款号已存在")) failed[`${row._key}:xutiStyleNo`] = (error as Error).message;
          else failed[`${row._key}:save`] = (error as Error).message;
          attempts.current.fail(row._key, row, (error as { status?: number }).status);
        }
      }
      setErrors((current) => {
        const next = { ...current };
        for (const row of changed) for (const key of Object.keys(next)) if (key.startsWith(`${row._key}:`)) delete next[key];
        for (const [key, value] of Object.entries(failed)) next[key] = value;
        return next;
      });
      if (Object.keys(savedRows).length) {
        const activeCell = activeEditingTextCell();
        const activeRowKey = activeCell?.rowKey;
        const activeColKey = activeCell?.columnKey;
        const currentByKey = new Map(tableHistory.getRows().map(item => [item._key, item]));
        for (const [rowKey, entry] of Object.entries(savedRows)) {
          const currentRow = currentByKey.get(rowKey);
          const activeColumnKey = activeRowKey === rowKey ? activeColKey : null;
          if (currentRow && activeColumnKey) {
            const id = cellId(rowKey, activeColumnKey);
            const deferred = collectDeferredSelectionNormalization(rowKey, activeColumnKey, currentRow, entry.sent, entry.saved);
            if (deferred) deferredNormalizations.current.set(id, deferred);
            else deferredNormalizations.current.delete(id);
          }
        }
        setServerRows((current) => current.map((row) => savedRows[row._key]
          ? mergeSelectionSave(row, savedRows[row._key].sent, savedRows[row._key].saved, {
              activeColumnKey: activeRowKey === row._key ? activeColKey : null,
            })
          : row));
        // Ignore the old cached list until a new read completes.
        appliedSnapshot.current = snapshot;
        await queryClient.invalidateQueries({ queryKey: ["style-selections"] });
      }
    } finally { saveLock.current = false; setSaving(false); }
  };
  useEffect(() => {
    if (!canEdit || !dirtyCount || saving || deleting || tableHistory.busy) return;
    const timer = window.setTimeout(() => { void save(); }, 900);
    return () => window.clearTimeout(timer);
  }, [canEdit, dirtyCount, saving, deleting, rows, retryVersion, tableHistory.busy]);
  const rowPositions = useMemo(() => new Map(displayedRows.map((row, index) => [row._key, index])), [displayedRows]);
  const columnPositions = useMemo(() => new Map(activeColumns.map((column, index) => [column.key, index])), [activeColumns]);
  const rowGroups = useMemo(() => new Map(grouped.flatMap((group, index) => group.rows.map(row => [row._key, index] as const))), [grouped]);
  const selectedByRow = useMemo(() => cellsByRow(selectedCells), [selectedCells]);
  const copiedByRow = useMemo(() => cellsByRow(copiedCells), [copiedCells]);
  const errorSignatures = useMemo(() => {
    const grouped = new Map<string, [string, string][]>();
    for (const [key, error] of Object.entries(errors)) { const rowKey = key.slice(0, key.indexOf(":")); grouped.set(rowKey, [...(grouped.get(rowKey) || []), [key, error]]); }
    return new Map([...grouped].map(([key, values]) => [key, JSON.stringify(values)]));
  }, [errors]);
  const rowRenderDependencies = (row: Row) => {
    const index = rowPositions.get(row._key)!, previous = displayedRows[index - 1]?._key, next = displayedRows[index + 1]?._key;
    // 仅当前行自身存在选区/复制框时才关心上下邻行选区边界，避免单行点击连带重渲染相邻整行
    const rowSelected = selectedByRow.get(row._key);
    const rowCopied = copiedByRow.get(row._key);
    const releaseBlocked = row.migrationLocked && !!(saving || dirtyCount || transferring || releasing);
    const releaseLoading = row.migrationLocked && releasing === row._key;
    return [row, activeColumns, fixedOffsets, rowGroups.get(row._key), previous && rowGroups.get(previous), next && rowGroups.get(next), rowNumberByKey.get(row._key), index, selectedRowKeys.has(row._key), rowSelected, rowSelected ? previous && selectedByRow.get(previous) : undefined, rowSelected ? next && selectedByRow.get(next) : undefined, rowCopied, rowCopied ? previous && copiedByRow.get(previous) : undefined, rowCopied ? next && copiedByRow.get(next) : undefined, selectedCells.size === 1 && !!rowSelected, focusedCell?.startsWith(`${row._key}::`) ? focusedCell : null, errorSignatures.get(row._key), observerSignatures.get(String(row.id)), repeatedStyles.get(selectionStyleKey(row.xutiStyleNo)), imagePreview && imagePreview.rowKey === row._key ? imagePreview.columnKey : null, findTarget && findTarget.rowKey === row._key ? findTarget.columnKey : null, dirtyRows.has(row._key), shiftTarget === `row:${row._key}`, canEdit, blankLayout, releaseBlocked, releaseLoading, archive, archiveReferences];
  };
  const interactions = {
    mouseDown: (event: React.MouseEvent<HTMLElement>, rowKey: string, columnKey: string) => {
      if (event.button === 0) cellMouseDown(event, rowKey, columnKey);
      else if (event.button === 2) { event.preventDefault(); if (!latestSelectedCells.current.has(cellId(rowKey, columnKey))) { clearSelectedRows(); clearSelectedColumnKeys(); columnSelectionAnchor.current = null; setSingleCellSelection(rowKey, columnKey); setAnchorIfChanged(rowKey, columnKey); } }
    },
    focus: (rowKey: string, columnKey: string) => { setAnchorIfChanged(rowKey, columnKey); if (!latestSelectedCells.current.has(cellId(rowKey, columnKey))) { clearSelectedRows(); clearSelectedColumnKeys(); columnSelectionAnchor.current = null; setSingleCellSelection(rowKey, columnKey); } },
    mouseEnter: cellMouseEnter,
    paste: pasteCells,
    dragStart: (event: React.DragEvent) => { if (selectingCells.current || nativeTextDragCleanup.current) event.preventDefault(); },
    doubleClick: () => { selectionDrag.stop(); setCellTextEditing(true); },
    axisMouseDown, axisMouseEnter,
    update, updateTags,
    releaseRow: (row: Row) => releaseRow(row),
    dropRow: (rowKey: string) => { if (draggedRow) moveRow(draggedRow, rowKey); setDraggedRow(null); },
  };
  const liveInteractions = useRef(interactions); liveInteractions.current = interactions;
  const cellEdges = (set: Set<string>, rowKey: string, columnKey: string) => {
    if (!set.has(cellId(rowKey,columnKey))) return "";
    const r=rowPositions.get(rowKey) ?? -1, c=columnPositions.get(columnKey) ?? -1;
    const group=rowGroups.get(rowKey);
    const has=(ri:number,ci:number)=>!!displayedRows[ri] && !!activeColumns[ci] && rowGroups.get(displayedRows[ri]._key)===group && set.has(cellId(displayedRows[ri]._key,activeColumns[ci].key));
    return [!has(r-1,c)?"top":"",!has(r+1,c)?"bottom":"",!has(r,c-1)?"left":"",!has(r,c+1)?"right":""].filter(Boolean).join(" ");
  };
  const openCellFormat = (row: Row, column: Column) => {
      const ids = selectedCells.has(cellId(row._key, column.key)) ? new Set(selectedCells) : new Set([cellId(row._key, column.key)]);
      setFormatTarget({ ids, sample: valueAt(row, column), initial: ids.size === 1 ? Object.fromEntries(["cellNumberFormats", "cellAlignments", "cellVerticalAlignments", "cellColors", "cellTextColors"].map(key => [key, row[key]?.[column.key]])) : {} });
      selectingCells.current = false;
  };
  const contextRow = contextCell ? rows.find(row => row._key === contextCell.rowKey) : undefined;
  const contextColumn = contextCell ? activeColumns.find(column => column.key === contextCell.columnKey) : undefined;
  const contextHasImage = contextRow && contextColumn && readableSelectionCell(contextRow, contextColumn.key) && (contextColumn.key === "images" ? rowImages(contextRow).length : contextColumn.key === "labelImages" ? rowLabelImages(contextRow).length : contextColumn.custom && contextColumn.type === "image" ? fieldImages(valueAt(contextRow, contextColumn)).length : 0);
  const cellContextMenu = { "aria-label": `列操作：${contextColumn?.label || "单元格"}`, items: contextColumn && contextRow ? [...(contextHasImage ? [
      ...imageContextItems,
      { type: "divider" as const },
    ] : []), ...columnMenuItems(contextColumn), { type: "divider" as const }, { key: "format", label: "设置单元格格式", icon: <SettingOutlined />, disabled: !canEdit || !editableSelectionCell(contextRow, contextColumn.key) || systemField(contextColumn) || collectionKeys.has(contextColumn.key) }] : [], onClick: ({ key }: { key: string }) => {
      if (!contextRow || !contextColumn) return;
      setContextCell(null);
      if (key === "copy-range-image") { copyRangeImage(contextColumn.key, contextRow._key); return; }
      if (key === "copy-headers") { copyHeaders(contextColumn.key); return; }
      if (["fix-column", "fix-selected", "unfix-selected", "unfix-all", "column-width", "ai-title"].includes(key)) { handleColumnAction(contextColumn.key, key); return; }
      if (key === "format") { openCellFormat(contextRow, contextColumn); return; }
      const image = contextImage.current;
      if (!image) return message.error("未找到当前图片，请重新右键单元格");
      if (key === "copy-image") void copySelectionImage(image.url).then(() => message.success("图片已复制")).catch(() => message.error("无法复制图片；外部图片可能禁止跨域读取，可尝试复制图片地址"));
      if (key === "download-image") void downloadSelectionImage(image.url, image.name).then(() => message.success("图片已下载")).catch(() => message.error("无法下载图片；外部图片可能禁止跨域读取，可复制图片地址后打开保存"));
      if (key === "copy-image-url") void copySelectionImageAddress(image.url).then(() => message.success("图片地址已复制")).catch(() => message.error("无法复制图片地址"));
    } };
  const renderCell = (row: Row, column: Column) => {
    const observers = row.id ? remoteCells.get(cellId(String(row.id), column.key)) || [] : [];
    const observerNames = observers.map(person => person.displayName || "协作者").join("、");
    const disabled = !canEdit || !editableSelectionCell(row,column.key) || readonlySystemField(column) || collectionKeys.has(column.key), error = readableSelectionCell(row,column.key) && (editableCreationTime(column) ? selectionCreationTimeError(row) : fieldTextLengthError(column,valueAt(row,column))) || errors[`${row._key}:${column.key}`] || errors[`${row._key}:save`], selected = selectedCells.has(cellId(row._key, column.key));
    const duplicateCount = column.key === "xutiStyleNo" ? repeatedStyles.get(selectionStyleKey(row.xutiStyleNo)) || 0 : 0;
    const common = { "data-selection-row": row._key, "data-selection-column": column.key, "data-table-find-cell": cellId(row._key, column.key), "data-selection-edges": cellEdges(selectedCells,row._key,column.key), "data-copy-edges": cellEdges(copiedCells,row._key,column.key), "data-duplicate-count": duplicateCount || undefined, tabIndex: 0, onDoubleClick: () => liveInteractions.current.doubleClick(), onFocusCapture: (event: React.FocusEvent<HTMLElement>) => { if (!(event.target as HTMLElement).closest("[data-code-copy]")) liveInteractions.current.focus(row._key, column.key); }, className: `${productCodeLabel(column.label, column.key) && column.type !== "image" && readableSelectionCell(row,column.key) ? "selection-code-cell " : ""}${error ? "selection-cell-error " : ""}${duplicateCount ? "selection-cell-duplicate " : ""}${selected ? "selection-cell-active" : ""}${copiedCells.has(cellId(row._key, column.key)) ? " selection-cell-copied" : ""}`, title: error || (duplicateCount ? `序缇款号重复，共 ${duplicateCount} 行` : undefined), onMouseDown: (event: React.MouseEvent<HTMLElement>) => liveInteractions.current.mouseDown(event, row._key, column.key), onDragStart: (event: React.DragEvent) => liveInteractions.current.dragStart(event), onMouseEnter: () => liveInteractions.current.mouseEnter(row._key, column.key), onPaste: (event: ClipboardEvent<HTMLTableCellElement>) => liveInteractions.current.paste(event, row._key, column.key) };
    const fill = colorOptions.find(option => option.value !== "NONE" && option.value === (row.cellColors?.[column.key] || row.rowColor))?.color;
    const textColor = row.cellTextColors?.[column.key];
    const textRgb = /^#[0-9a-f]{6}$/i.test(textColor || "") ? [1,3,5].map(index => parseInt(textColor.slice(index,index+2),16)) : null;
    const textCanvas = textRgb ? (textRgb[0]*.299 + textRgb[1]*.587 + textRgb[2]*.114 > 160 ? "#24262d" : "#ffffff") : undefined;
    const imagePreviewProps = { previewing: imagePreview?.rowKey === row._key && imagePreview?.columnKey === column.key, onPreview: (index: number) => setImagePreview({ rowKey: row._key, columnKey: column.key, index }), pasteKey: cellId(row._key, column.key), pasteHandlers: imagePasteHandlers };
    const cell = (content: React.ReactNode) => <td key={column.key} {...common} onContextMenu={event => {
      event.preventDefault();
      const summary = event.currentTarget.querySelector<HTMLElement>("[data-selection-image-url]");
      contextImage.current = summary?.dataset.selectionImageUrl ? { url: summary.dataset.selectionImageUrl, name: `${row.xutiStyleNo || row.supplierStyleNo || "选款"}-${column.label}-${summary.dataset.selectionImageIndex || "1"}` } : null;
      setContextCell({ rowKey: row._key, columnKey: column.key, x: event.clientX, y: event.clientY });
    }} data-fixed-column={fixedOffsets.has(column.key) || undefined} data-fixed-last={lastFixedColumn === column.key || undefined} data-cell-access={row.cellAccess?.[column.key] || "edit"} data-vertical-align={row.cellVerticalAlignments?.[column.key] || "middle"} data-text-color={row.cellTextColors?.[column.key]} data-custom-fill={!!fill || undefined} style={{ left: fixedOffsets.get(column.key), color: row.cellTextColors?.[column.key], textAlign: row.cellAlignments?.[column.key] || "center", backgroundColor: fill || textCanvas }}><div className="selection-cell-content">{content}</div>{productCodeLabel(column.label, column.key) && column.type !== "image" && readableSelectionCell(row,column.key) && <CopyCodeButton value={valueAt(row,column)} label={column.label} />}{!!observers.length && <span className="selection-remote-cell" style={{ borderColor: collaboratorColor(String(observers[0].userId)) }} aria-label={`${observerNames}正在选中此单元格`}><span className="selection-remote-names" style={{ backgroundColor: collaboratorColor(String(observers[0].userId)) }}>{observerNames}</span></span>}</td>;
    if(!readableSelectionCell(row,column.key))return cell(<span className="selection-hidden-value" aria-label="受保护内容">••••</span>);
    if(archive && (archiveReferences?.[archiveReferenceKey(column.key)] || archiveReferenceKey(column.key)==="status"))return cell(<ArchiveReferenceCell columnKey={column.key} label={column.label} value={String(valueAt(row,column) || "")} disabled={disabled} onChange={value=>liveInteractions.current.update(row._key,column,value)}/>);
    if(editableCreationTime(column))return cell(<input className="selection-date-input" aria-label={column.label} title="北京时间，输入 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss；支持多行粘贴" placeholder="YYYY-MM-DD HH:mm:ss" readOnly={disabled} value={selectionCreationTimeValue(row, column.timeDisplay)} onChange={event => liveInteractions.current.update(row._key, column, event.target.value)} />);
    if(systemField(column))return cell(<span aria-label={column.label} title={(column.type || column.fallbackType)==="vipTagPriceLimit"?"按三级类目匹配限价；空白或未匹配时留空，不可手动编辑":(column.type || column.fallbackType)==="createdTime"?"选款布局首次填写图片、序缇款号或供应商款号后记录；仅添加空白行时不记录":"系统自动生成，不可手动编辑"}>{selectionSystemValue(row,column,archiveReferences) || selectionSystemPlaceholder(row,column)}</span>);
    if(column.custom && column.type==="image")return cell(<MemoImageCell {...imagePreviewProps} field={column} mobileId={row.id && !dirtyRows.has(row._key)?String(row.id):undefined} images={fieldImages(valueAt(row,column))} colors={splitTags(row.color)} disabled={disabled} onChange={images=>liveInteractions.current.update(row._key,column,JSON.stringify(images))}/>);
    if(column.type==="single" || column.type==="multiple")return cell(<SelectionChoiceCell field={column} value={String(valueAt(row,column) ?? "")} disabled={disabled} active={selected && selectedCells.size===1} alignment={row.cellAlignments?.[column.key]} verticalAlignment={row.cellVerticalAlignments?.[column.key]} onChange={value=>liveInteractions.current.update(row._key,column,value)}/>);
    if(column.type==="tags")return cell(<SelectionInlineTags field={column} value={String(valueAt(row,column) ?? "")} disabled={disabled} active={selected && selectedCells.size===1} onChange={(value,rename)=>liveInteractions.current.updateTags(row,column,value,rename)}/>);
    if(column.type && !imageKeys.has(column.key) && !collectionKeys.has(column.key))return cell(<SelectionFieldInput field={column} value={String(valueAt(row,column) ?? "")} disabled={disabled} onChange={value=>liveInteractions.current.update(row._key,column,value)}/>);
    if (column.key === "images") return cell(<MemoImageCell {...imagePreviewProps} field={column}
      mobileId={row.id && !dirtyRows.has(row._key) ? String(row.id) : undefined} images={rowImages(row)} colors={splitTags(row.color)}
      standardColors={standardImageColors(columns, key => !row.hiddenCells?.includes(key) && (!row.cellAccess ||
        (row.cellAccess[key] || row.defaultCellAccess) !== "deny" && (!key.startsWith("custom:") || Object.hasOwn(row.cellAccess, key))), field => valueAt(row, field))}
      linkedColors={Object.fromEntries([...new Set(rowImages(row).flatMap(image => image.colorFieldKey ? [image.colorFieldKey] : []))].filter(key => readableSelectionCell(row, key) && columns.some(field => field.key === key && !field.deleted)).map(key => [key, selectionImageColorValues(columns.find(field => field.key === key), row.extraFields?.[key])]))}
      disabled={disabled} onChange={(value) => liveInteractions.current.update(row._key, column, value)} />);
    if (column.key === "labelImages") return cell(<MemoImageCell {...imagePreviewProps} field={column} labelImages mobileId={row.id && !dirtyRows.has(row._key) ? String(row.id) : undefined} images={rowLabelImages(row)} colors={[]} disabled={disabled} onChange={(value) => liveInteractions.current.update(row._key, column, value)} />);
    if (column.key === "color" || column.key === "sizeRange") return cell(<SelectionInlineTags field={column} value={String(valueAt(row,column) ?? "")} disabled={disabled} active={selected && selectedCells.size===1} onChange={(value,rename)=>liveInteractions.current.updateTags(row,column,value,rename)}/>);
    const numberFormat = row.cellNumberFormats?.[column.key];
    const displayValue = String(valueAt(row, column) ?? "");
    if (numberFormat && !["general", "text"].includes(numberFormat.type) && focusedCell !== cellId(row._key, column.key)) return cell(<div className="selection-formatted-value" tabIndex={0} role="textbox" aria-label={column.label} aria-readonly={disabled} onFocus={() => { if (!disabled) setFocusedCell(cellId(row._key, column.key)); }}>{formatSelectionValue(displayValue, numberFormat) || (column.key === "registrationBatch" ? "+ 日期" : "")}</div>);
    const focusProps = { autoFocus: !!numberFormat && focusedCell === cellId(row._key, column.key), onFocus: () => setFocusedCell(cellId(row._key, column.key)), onBlur: () => setFocusedCell(null) };
    if (column.key === "collectionInventory") return cell(<ReadOnlyStockCell inventory={row.collectionInventory || []}/>);
    if (collectionKeys.has(column.key)) return cell(<span title="由产品信息收集表内部确认后更新">{row[column.key] ?? "—"}</span>);
    if (column.key === "registrationBatch") return cell(<input className="selection-date-input" aria-label="登记批次日期" title="输入日期 YYYY-MM-DD，也可在顶部编辑栏选择" placeholder="+ 日期" maxLength={10} readOnly={disabled} {...focusProps} value={displayValue} onChange={event => liveInteractions.current.update(row._key, column, event.target.value)} />);
    if (moneyKeys.has(column.key)) return cell(<div className="selection-money-input">{displayValue.trim() !== "" && (!numberFormat || numberFormat.type === "general") && <span>￥</span>}<input {...focusProps} aria-label={column.label} disabled={disabled} inputMode="decimal" value={displayValue} onChange={(event) => liveInteractions.current.update(row._key, column, event.target.value)} /></div>);
    return cell(<textarea {...focusProps} className="selection-text-input" aria-label={column.label} readOnly={disabled} value={displayValue} onChange={(event) => liveInteractions.current.update(row._key, column, event.target.value)} />);
  };
  const applyAlignment = (alignment: "left" | "center" | "right" | "top" | "middle" | "bottom", vertical = false) => {
    const field = vertical ? "cellVerticalAlignments" : "cellAlignments";
    if (!canEdit || !selectedCells.size) return;
    setRows(current => current.map(row => {
      const selected = activeColumns.filter(column => selectedCells.has(cellId(row._key, column.key)) && editableSelectionCell(row,column.key));
      return selected.length ? { ...row, [field]: { ...(row[field] || {}), ...Object.fromEntries(selected.map(column => [column.key, alignment])) } } : row;
    }));
  };
  const applyTextColor = (color: string) => {
    if (!canEdit || !selectedCells.size) return;
    setRows(current => current.map(row => {
      const selected = activeColumns.filter(column => selectedCells.has(cellId(row._key, column.key)) && editableSelectionCell(row,column.key));
      if (!selected.length) return row;
      const cellTextColors = { ...(row.cellTextColors || {}) };
      for (const column of selected) { if (color) cellTextColors[column.key] = color; else delete cellTextColors[column.key]; }
      return { ...row, cellTextColors };
    }));
  };
  const applyView = async (view: SelectionView, shared: boolean, revision = filterRevision) => {
    if (shared) {
      try {
        const result = await api("/style-selections/shared-view", "POST", { view, revision });
        queryClient.setQueryData(["selection-shared-view"], result);
      } catch (error) { void queryClient.invalidateQueries({ queryKey: ["selection-shared-view"] }); throw error; }
    }
    if (shared) setFollowShared(true); else leaveSharedView(revision);
    setColumnFilters(view.filters); setColumnSort(view.sort); setFilterColumn(null);
    setEditSession(null); setFilterRefresh(value=>value+1);
  };
  const resultCountLabel = (total: number) => !data.data ? data.isFetching ? "加载中…" : "尚未加载" : <span className="selection-result-count">
    <span>共 {total} 条</span>{retainedCount > 0 && <>
      <span title="资料修改后暂留原筛选行，方便连续填写；匹配数按当前完整资料计算。">（匹配 {total - retainedCount} 条，暂留 {retainedCount} 条）</span>
      {retainedResults && <Button type="link" size="small" disabled={saving || !!dirtyCount || deleting || tableHistory.busy} onClick={() => { setEditSession(null); setFilterColumn(null); setFilterRefresh(value => value + 1); }}>重新筛选</Button>}
    </>}
  </span>;
  const columnFilterEditor = (column: Column) => <SelectionFilterPanel key={`${column.key}:${filterSession}`} column={column} columns={columns} rows={fieldViewRows} view={{ filters: columnFilters, sort: columnSort }} paused={columnFiltersPaused} retainedCount={retainedCount} shared={followShared && (sharedView.data?.data?.revision || 0) > 0} canShare={canEdit && !!sharedView.data?.data && !sharedView.data.data.restricted} shareRestricted={!!sharedView.data?.data?.restricted} onCancel={() => setFilterColumn(null)} onApply={applyView} />;
  const editorRow = filteredRows.find((row) => row._key === cellAnchor?.rowKey);
  const editorColumn = activeColumns.find((column) => column.key === cellAnchor?.columnKey);
  const editorEnabled = !!editorRow && !!editorColumn && !imageKeys.has(editorColumn.key) && editorColumn.type!=="image";
  const editorCanEdit=canEdit && !!editorRow && !!editorColumn && !readonlySystemField(editorColumn) && editableSelectionCell(editorRow,editorColumn.key);
  const editorValue = editorEnabled ? readableSelectionCell(editorRow!,editorColumn!.key)?String(valueAt(editorRow!, editorColumn!) ?? ""):"••••" : "";
  const editorDetailEnabled = editorEnabled && readableSelectionCell(editorRow!, editorColumn!.key);
  const editorLabel = editorRow && editorColumn ? `${rowNumberByKey.get(editorRow._key)} · ${editorColumn.label}` : "单元格";
  // Opening a picture must not discard the text being compared with it.
  useEffect(() => {
    if (textDetailOpen && editorDetailEnabled && cellAnchor)
      setTextDetailTarget(current => current?.rowKey === cellAnchor.rowKey && current?.columnKey === cellAnchor.columnKey ? current : cellAnchor);
  }, [textDetailOpen, editorDetailEnabled, cellAnchor]);
  const detailTarget = editorDetailEnabled ? cellAnchor : editorRow && editorColumn && (imageKeys.has(editorColumn.key) || editorColumn.type === "image") ? textDetailTarget : null;
  latestDetailTarget.current = detailTarget;
  const detailRow = filteredRows.find(row => row._key === detailTarget?.rowKey);
  const detailColumn = activeColumns.find(column => column.key === detailTarget?.columnKey);
  const detailVisible = textDetailOpen && !!detailRow && !!detailColumn && readableSelectionCell(detailRow, detailColumn.key);
  const detailEditable = canEdit && !!detailRow && !!detailColumn && editableSelectionCell(detailRow,detailColumn.key) && !systemField(detailColumn) && (detailColumn.type || detailColumn.fallbackType || "text") === "text" && !["registrationBatch","color","sizeRange","supplyPriceExclTax","vipPrice","livePrice","tagPrice"].includes(detailColumn.key) && !collectionKeys.has(detailColumn.key) && !(archive && (archiveReferences?.[archiveReferenceKey(detailColumn.key)] || archiveReferenceKey(detailColumn.key) === "status"));
  const editCurrent = (value: string) => { if (canEdit && editorEnabled) update(editorRow!._key, editorColumn!, value); };
  const editorError = editorRow && editorColumn ? (editableCreationTime(editorColumn) ? selectionCreationTimeError(editorRow) : undefined) || errors[`${editorRow._key}:${editorColumn.key}`] || errors[`${editorRow._key}:save`] : undefined;
  const editorDuplicateCount = editorColumn?.key === "xutiStyleNo" ? repeatedStyles.get(selectionStyleKey(editorRow?.xutiStyleNo)) || 0 : 0;
  const previewRow = rows.find(row => row._key === imagePreview?.rowKey);
  const previewColumn = activeColumns.find(column => column.key === imagePreview?.columnKey);
  const previewImages = previewRow && previewColumn && readableSelectionCell(previewRow, previewColumn.key) && !previewRow.hiddenCells?.includes(previewColumn.key) ? previewColumn.key === "images" ? rowImages(previewRow) : previewColumn.key === "labelImages" ? rowLabelImages(previewRow) : fieldImages(valueAt(previewRow, previewColumn)) : [];
  const previewName = previewColumn?.label || "商品";
  useEffect(() => { if (imagePreview && !previewImages.length) setImagePreview(null); }, [imagePreview, previewImages.length]);
  const displayedRowByKey = useMemo(() => new Map(displayedRows.map(row => [row._key, row])), [displayedRows]);
  const activeColumnByKey = useMemo(() => new Map(activeColumns.map(column => [column.key, column])), [activeColumns]);
  const statisticsValues = useMemo(() => {
    if (!selectedCells.size) return [] as unknown[];
    const readCell = (row: Row, column: Column) => imageKeys.has(column.key)
      ? ((column.key === "images" ? rowImages(row) : rowLabelImages(row)).length ? "图片" : null)
      : column.custom && column.type === "image"
        ? (fieldImages(row.extraFields?.[column.key]).length ? "图片" : null)
        : valueAt(row, column);
    // 单选或小选区直接 O(k) 定位，避免每次点击遍历整页全部行列
    if (selectedCells.size <= 64) {
      const values: unknown[] = [];
      for (const id of selectedCells) {
        const sep = id.indexOf("::");
        const row = displayedRowByKey.get(id.slice(0, sep));
        const column = activeColumnByKey.get(id.slice(sep + 2));
        if (row && column) values.push(readCell(row, column));
      }
      return values;
    }
    return displayedRows.flatMap(row => activeColumns.filter(column => selectedCells.has(cellId(row._key, column.key))).map(column => readCell(row, column)));
  }, [selectedCells, displayedRowByKey, activeColumnByKey, displayedRows, activeColumns]);
  const editor = <div className="selection-editor-bar" data-table-find-editor={editorRow && editorColumn && findReadable(editorRow, editorColumn.key) ? cellId(editorRow._key, editorColumn.key) : undefined} role="group" aria-label="单元格编辑栏">
    <span className="selection-editor-label" title={editorColumn?.label}>{editorLabel}</span>
    {!!editorDuplicateCount && <span className="selection-duplicate-note" role="status">重复 {editorDuplicateCount} 行</span>}
    <div className="selection-editor-control">{archive && editorColumn && (archiveReferences?.[archiveReferenceKey(editorColumn.key)] || archiveReferenceKey(editorColumn.key)==="status") ? <ArchiveReferenceCell columnKey={editorColumn.key} label={editorColumn.label} value={editorValue} disabled={!editorCanEdit} onChange={editCurrent}/> : editorColumn && editableCreationTime(editorColumn) && editorRow ? <input aria-label={`编辑${editorColumn.label}`} value={selectionCreationTimeValue(editorRow, editorColumn.timeDisplay)} disabled={!editorCanEdit} placeholder="YYYY-MM-DD HH:mm:ss" onChange={event => editCurrent(event.target.value)} /> : editorColumn?.type && editorColumn.type!=="image" && !collectionKeys.has(editorColumn.key) ? <SelectionFieldInput field={editorColumn} compact value={editorValue} disabled={!editorCanEdit} onChange={editCurrent}/> : editorColumn?.custom && editorColumn.type==="image" ? <span>点击图片单元格管理图片</span> : editorColumn?.key === "registrationBatch" && editorRow ? <input aria-label="编辑登记批次" type="date" value={editorValue.slice(0, 10)} disabled={!editorCanEdit} onChange={(event) => editCurrent(event.target.value)} /> :
      editorColumn?.key === "sizeRange" && editorRow ? <SizeEditor key={editorRow._key} value={editorValue} disabled={!editorCanEdit} onChange={editCurrent} /> :
      editorColumn?.key === "color" && editorRow ? <Select aria-label={`编辑${editorColumn.label}`} mode="tags" maxTagCount="responsive" className="selection-editor-tags" value={splitTags(editorValue)} disabled={!editorCanEdit} tokenSeparators={["/"]} placeholder="输入后按 Enter 添加，多项用 / 分隔" options={colorSuggestions.map(value => ({ value, label: value }))} onChange={(value) => editCurrent(joinTags(value))} /> :
      <Input.TextArea aria-label="编辑当前单元格" rows={1} value={editorValue} disabled={!editorEnabled} readOnly={!editorCanEdit || !!editorColumn && collectionKeys.has(editorColumn.key)} placeholder={editorColumn && imageKeys.has(editorColumn.key) ? "图片请在单元格内上传或查看" : "点击单元格，在此编辑内容"} onChange={(event) => editCurrent(event.target.value)} />}</div>
    {editorColumn && <SelectionTextLengthStatus field={editorColumn} value={editorValue}/>}
    {editorError && <span className="selection-editor-error" title={editorError} role="status">{editorError}</span>}
    <Button className="selection-editor-expand" type="text" aria-label={detailVisible ? "收起单元格详情" : "展开单元格详情"} title={detailVisible ? "收起详情" : "展开详情"} aria-expanded={detailVisible} aria-controls="selection-cell-detail" disabled={!editorDetailEnabled && !detailVisible} icon={detailVisible ? <CompressOutlined/> : <ExpandAltOutlined/>} onClick={()=>setTextDetailOpen(current=>!current)}/>
    {detailVisible && <SelectionTextDetail field={detailColumn!} title={`${rowNumberByKey.get(detailRow!._key)} · ${detailColumn!.label}`} value={choiceDisplayText(detailColumn!,valueAt(detailRow!,detailColumn!))} editable={detailEditable} onChange={value=>{if(detailEditable)update(detailRow!._key,detailColumn!,value);}} onClose={()=>setTextDetailOpen(false)}/>}
  </div>;


  const releaseRow = async (row:Row) => {
    setReleasing(row._key);
    try {const saved=normalizeSelection((await api(`/style-selections/${row.id}/release-migration`,"POST",{expectedUpdatedAt:row.updatedAt})).data);const next={...saved,_key:row._key};original.current.set(row._key,next);tableHistory.clear();setServerRows(current=>current.map(item=>item._key===row._key?next:item));appliedSnapshot.current=undefined;void data.refetch();message.success("原行已恢复编辑，目标表记录仍保留");}
    catch(error){message.error((error as Error).message);void data.refetch();}finally{setReleasing(null);}
  };
  const applyFormat = (patch: FormatPatch) => {
    if (!canEdit || !formatTarget) return;
    setRows(current => current.map(row => {
      const targets = columns.filter(column => formatTarget.ids.has(cellId(row._key, column.key)) && editableSelectionCell(row,column.key));
      if (!targets.length) return row;
      const next = { ...row };
      for (const [field, value] of Object.entries(patch)) {
        next[field] = { ...(row[field] || {}) };
        for (const column of targets) {
          if (field === "cellNumberFormats" && ["images", "labelImages", "color", "sizeRange"].includes(column.key)) continue;
          if (value === "") delete next[field][column.key]; else next[field][column.key] = value;
        }
      }
      return next;
    }));
    setFormatTarget(null);
  };
  if(accessLost)return <Alert type="error" showIcon message="表格访问权限已失效，请重新登录或联系管理员" />;
  return <>{standardsAi && <SelectionStandardsAi rows={standardsAi.rows} fields={standardsFields} scope={standardsAi.scope} apiRequest={api} onClose={() => setStandardsAi(null)} onApplied={refreshTitles} />}{titleAi && <SelectionTitleAi open onClose={() => setTitleAi(null)} rows={titleAi.rows} fields={titleFields} initialFieldKeys={titleAi.keys} initialMode={titleAi.mode} scopeLabel={titleAi.scope} apiRequest={api} onApplied={refreshTitles} canConfigureAi={canConfigureAi} onConfigureAi={() => { window.location.assign("/settings/ai"); }} />}{columnWidthTarget && <SelectionColumnWidthModal columns={columnWidthTarget} onCancel={() => setColumnWidthTarget(null)} onApply={width => { const keys = new Set(columnWidthTarget.map(column => column.key)); setColumns(current => current.map(column => keys.has(column.key) ? { ...column, width } : column)); setColumnWidthTarget(null); }}/>} {imagePreview && previewImages.length > 0 && <SelectionImagePreview key={cellId(imagePreview.rowKey, imagePreview.columnKey)} images={previewImages} index={Math.min(imagePreview.index, previewImages.length - 1)} name={previewName} alongsideDetails={detailVisible} onTextCopied={text => { copiedSingleValue.current = text; setCopiedCells(new Set()); }} onIndexChange={index => setImagePreview(current => current ? { ...current, index } : null)} onClose={() => setImagePreview(null)} />}{formatTarget && <SelectionFormatModal count={formatTarget.ids.size} sample={formatTarget.sample} initial={formatTarget.initial} onCancel={() => setFormatTarget(null)} onApply={applyFormat} />}<PageSearch><PageSearchInput multiline aria-label="搜索选款" placeholder="搜索款号、供应商、颜色、材质…" allowClear value={searchText} onChange={event=>{setImageSearchRowId(null);setSearchText(event.target.value);}} suffix={<SelectionImageSearch disabled={!!dirtyCount || saving || deleting || transferring} onSelect={row=>{setImageSearchRowId(String(row.id));setPage(1);setCellAnchor(null);setFocusedCell(null);setCellTextEditing(false);setSelectedRows([]);setSelectedCells(new Set());}}/>} /></PageSearch>
    <Dropdown trigger={["contextMenu"]} rootClassName="xuti-context-menu" open={!!contextRow && !!contextColumn} onOpenChange={open => { if (!open) setContextCell(null); }} overlayStyle={{ zIndex: 1201 }} menu={cellContextMenu}><span aria-hidden="true" style={{ position: "fixed", left: contextCell?.x || 0, top: contextCell?.y || 0, width: 1, height: 1, pointerEvents: "none" }}/></Dropdown>
    <Card ref={findRoot} data-table-find-context className="selection-card" aria-busy={tableHistory.busy} onPointerDownCapture={event => { if (event.currentTarget.contains(event.target as Node) && tableHistory.busy) { event.preventDefault(); event.stopPropagation(); } }} onKeyDownCapture={event => {
      if (!event.currentTarget.contains(event.target as Node)) return;
      if (tableHistory.busy) { event.preventDefault(); event.stopPropagation(); return; }
      const target = event.target as HTMLElement;
      if (target.closest("[data-code-copy]")) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || target.closest("input:not([type=checkbox]),textarea,[contenteditable=true],.ant-select")) return;
      const key = event.key.toLowerCase();
      if (key === "z" || key === "y") { event.preventDefault(); event.stopPropagation(); void tableHistory.replay(key === "y" || event.shiftKey ? "redo" : "undo"); }
    }}><div className="selection-toolbar" aria-label={`${title || "选款登记"}表格工具栏`}><Space className="selection-toolbar-controls" wrap size={4}>
      <Space.Compact>
        <Tooltip title={`撤销，最多 10 步 · 当前 ${tableHistory.undoCount} 步（Ctrl+Z）`}><Button aria-label="撤销" disabled={!tableHistory.undoCount || saving || deleting || transferring || !!releasing || tableHistory.busy} icon={<UndoOutlined/>} onClick={() => void tableHistory.replay("undo")}/></Tooltip>
        <Tooltip title={`重做 · 当前 ${tableHistory.redoCount} 步（Ctrl+Y / Ctrl+Shift+Z）`}><Button aria-label="重做" disabled={!tableHistory.redoCount || saving || deleting || transferring || !!releasing || tableHistory.busy} icon={<RedoOutlined/>} onClick={() => void tableHistory.replay("redo")}/></Tooltip>
      </Space.Compact>
      <SelectionOfficeCopy request={officeCopyRequest} onClose={() => setOfficeCopyRequest(null)}
        onCopied={request => { setCopiedCells(request.selected); copiedSingleValue.current = request.selected.size === 1 ? request.text : null; }}
        prepare={async (images, signal) => {
          const result = await api("/style-selections/clipboard-images", "POST", { images }, undefined, { signal });
          return result.data.images;
        }} />
      {canEdit && <SelectionCollections open={collectionsOpen} onClose={() => setCollectionsOpen(false)} selectedRows={filteredRows.filter(row => selectedRowKeys.has(row._key))} blocked={!!dirtyCount || saving || deleting}/>}
      {canEdit && <SelectionPhotoQr />}
      <SelectionToolbox getSelectedIds={registrationSelectedIds} onStandardsAi={archive && canEdit ? () => void openStandardsAi() : undefined}
        onTitleAi={canEdit && titleFields.length > 0 ? () => void openTitleAi() : undefined} titleAiDisabled={!!dirtyCount || saving || deleting || transferring || !!releasing}
        onCollections={canEdit ? () => setCollectionsOpen(true) : undefined} />
      <TableFindReplace rootRef={findRoot} cells={findCells} selectedIds={selectedFindIds} activeId={activeFindId} blocked={saving || deleting || transferring || !!releasing} saveHint="修改将逐行自动保存，保存失败请修正后重试。" onNavigate={navigateFind} onReplace={replaceFind}/>
      <Button type="link" icon={<PlusOutlined />} disabled={!canAdd} onClick={() => add()}>添加一行</Button><Button type="link" danger icon={<DeleteOutlined />} disabled={!canEdit || !selectedRows.length || saving} loading={deleting} onClick={deleteRows}>删除行</Button>
      {archive && user.permissions.includes("aigc.use") && !accessLost && !dirtyCount && !saving && selectedRows.length === 1 &&
        rows.some((row) => String(row.id) === selectedRows[0] && row.xutiStyleNo) && (
          <Link className="ant-btn ant-btn-link" to={`/aigc?view=talk-video&product=${encodeURIComponent(selectedRows[0])}`}>用小序拍视频</Link>
        )}
      {canEdit && <SelectionMigration rows={filteredRows.filter(row=>selectedRowKeys.has(row._key))} fields={availableColumns} blocked={!!dirtyCount || saving || deleting || transferring || !!releasing} layout={layout} onBusy={setTransferring} onRefresh={()=>{appliedSnapshot.current=undefined;void data.refetch();}} onComplete={()=>{tableHistory.clear();setSelectedRows([]);appliedSnapshot.current=undefined;void data.refetch();}}/>}
      <SelectionFieldManager addFieldRef={addFieldRef} columns={columns} visible={visible} canEdit={canEdit} canAdd={canAddField} userId={String(user.id)} isSuperAdmin={user.roleCodes?.includes("SUPER_ADMIN")} onVisibilityChange={layout.setFieldVisibility} blocked={!!dirtyCount || saving || deleting} onDelete={key=>{setColumns(current=>current.map(column=>column.key===key?{...column,deleted:true}:column));setVisible(current=>current.filter(item=>item!==key));setColumnFilters(current=>Object.fromEntries(Object.entries(current).filter(([fieldKey])=>fieldKey!==key)));if(columnSort?.key===key)setColumnSort(null);if(groupBy===`field:${key}`)setGroupBy("none");setFilterColumn(null);setCellAnchor(null);setFocusedCell(null);setSelectedColumnKeys([]);columnSelectionAnchor.current=null;setSelectedCells(new Set());setCopiedCells(new Set());setCellTextEditing(false);setFormatTarget(null);}} catalog={layout.preferences!.typeCatalog} onCatalogChange={value => layout.update("typeCatalog", value)} onVisible={key=>setVisible(current=>current.includes(key)?current.filter(item=>item!==key):[...current,key])} onMove={moveColumn} onSave={field=>{const previous=columns.find(column=>column.key===field.key);if((previous?.type || previous?.fallbackType)==="multiple" && (field.type || field.fallbackType)!=="multiple" && rows.some(row=>isEncodedChoiceValue(valueAt(row,previous!)))){message.error("已有含 / 的多选内容，请先调整内容后再修改字段类型");return false;}if(imageKeys.has(field.key) && rows.some(row=>(row[field.key]?.length || 0)>(field.imageConfig?.max || 30))){message.error("已有图片超过新上限，请先移除部分图片");return false;}if((field.type || field.fallbackType || field.textConfig) && !systemField(field)){const issue=rows.map(row=>fieldValueError(field,imageKeys.has(field.key)?JSON.stringify(row[field.key] || []):valueAt(row,field))).find(Boolean);if(issue){message.error("现有内容与设置不兼容："+issue);return false;}}const exists=columns.some(column=>column.key===field.key);setColumns(current=>exists?current.map(column=>column.key===field.key?field:column):[...current,field]);if(!exists)setVisible(current=>[...current,field.key]);}}/>
      <SelectionColumnGroupManager columns={columns} visible={visible} groups={columnGroups} onSave={async groups => { if(layout.conflict)throw new Error("表格设置有并发冲突，请先核对云端设置；本次分组草稿已保留");if(!layout.canEditShared && restrictSelectionReadonlyLayout(layout.preferences!,{...layout.preferences!,columnGroups:groups},String(user.id),!!user.roleCodes?.includes("SUPER_ADMIN")).blocked)throw new Error("公开分组调序或修改需要表格编辑权限；本次分组草稿已保留");setColumnGroups(groups);if(layout.error)layout.retry();if(!(await layout.ensureSaved()))throw new Error("分组保存失败或存在设置冲突；本次草稿已保留，请重试或核对表格设置");changeColumnGroup(columnGroupId);return true; }}/>
      <SelectionProtectionControl rows={rows} columns={availableColumns} selectedCells={selectedCells} selectedRows={selectedRows} selectedColumnKeys={selectedColumnKeys} currentRow={editorRow} blocked={!!dirtyCount || saving || deleting} onRefresh={()=>{appliedSnapshot.current=undefined;void data.refetch();}}/>
      <SelectionOrganization columns={availableColumns} configured={layout.preferences!.organization} onConfigure={value => layout.update("organization", value)} group={groupBy} sort={columnSort?`field:${columnSort.key}:${columnSort.direction}`:`${sort}:${direction}`} onGroup={setGroupBy} onBuildFixedOrder={archive && canEdit ? ()=>{if(dirtyCount || saving || deleting){message.info("请先保存商品修改并处理错误，再建立固定排序");return;}setFixedOrderOpen(true);} : undefined} onSort={value=>{setFollowShared(false);if(value.startsWith("field:")){setColumnSort({key:value.slice(6,value.lastIndexOf(":")),direction:value.endsWith(":asc")?"asc":"desc"});return;}setColumnSort(null);const [nextSort,nextDirection]=value.split(":");setSort(nextSort);setDirection(nextDirection as "asc"|"desc");}}/>
      <Select className="selection-tool-select" popupMatchSelectWidth={false} value={rowHeight} suffixIcon={<UnorderedListOutlined />} options={[{ value: "compact", label: "紧凑行高" }, { value: "normal", label: "标准行高" }, { value: "loose", label: "宽松行高" }, { value: "extra", label: "超宽行高" }]} onChange={setRowHeight} />

    <Space.Compact>{([{ value: "left", label: "左对齐", icon: <AlignLeftOutlined /> }, { value: "center", label: "居中对齐", icon: <AlignCenterOutlined /> }, { value: "right", label: "右对齐", icon: <AlignRightOutlined /> }] as const).map(item => <Tooltip key={item.value} title={item.label}><Button aria-label={item.label} disabled={!canEdit || !selectedCells.size} icon={item.icon} onClick={() => applyAlignment(item.value)} /></Tooltip>)}</Space.Compact>
    <Dropdown trigger={["click"]} menu={{ selectable: true, selectedKeys: editorRow && editorColumn ? [editorRow.cellVerticalAlignments?.[editorColumn.key] || "middle"] : [], items: [{ key: "top", label: "顶端对齐", icon: <VerticalAlignTopOutlined /> }, { key: "middle", label: "垂直居中", icon: <VerticalAlignMiddleOutlined /> }, { key: "bottom", label: "底端对齐", icon: <VerticalAlignBottomOutlined /> }], onClick: ({ key }) => applyAlignment(key as "top" | "middle" | "bottom", true) }}><Button aria-label="垂直对齐" title="垂直对齐" disabled={!canEdit || !selectedCells.size} icon={<VerticalAlignMiddleOutlined />} /></Dropdown>
      <Popover trigger="click" content={<div className="selection-color-menu">{colorOptions.map((option) => <Button key={option.value} type="text" onClick={() => applyColor(option.value)}><span className="selection-color-dot" style={{ background: option.color }} />{option.label}</Button>)}</div>}><Button aria-label="填色" title="填色" disabled={!canEdit || !selectedCells.size} icon={<BgColorsOutlined />} /></Popover>
    <Dropdown trigger={["click"]} menu={{ selectable: true, selectedKeys: editorRow && editorColumn ? [editorRow.cellTextColors?.[editorColumn.key] || "default"] : [], items: textColorOptions.map(option => ({ key: option.value || "default", label: option.label, icon: <span className="selection-color-dot" style={{ background: option.value || "var(--app-text)" }} /> })), onClick: ({ key }) => applyTextColor(key === "default" ? "" : key) }}><Button aria-label="字体颜色" title="字体颜色" disabled={!canEdit || !selectedCells.size} icon={<FontColorsOutlined />} /></Dropdown>
    <SelectionLayoutStatus layout={layout} />
    <SelectionTransfer columns={activeColumns} tableColumns={visibleColumns} importTemplateColumns={layout.preferences!.importTemplateColumns} onImportTemplateColumnsChange={value => layout.update("importTemplateColumns", value)} ensureLayoutSaved={layout.ensureSaved} filteredRows={imageSearchRowId !== null || searchTerms.length || Object.keys(columnFilters).length || columnSort ? filteredRows : undefined} canEdit={canEdit} blocked={!!dirtyCount || saving || deleting} selectedRows={filteredRows.filter(row => selectedRowKeys.has(row._key))} query={search} onImported={async () => {
      tableHistory.clear();
      appliedSnapshot.current = undefined;
      await Promise.all([
        layout.refresh(),
        queryClient.invalidateQueries({ queryKey: ["style-selections"] }),
        ...(archive ? [rootQueryClient.invalidateQueries({ queryKey: ["product-archive-table"] })] : []),
      ]);
    }} />
    </Space>{!!Object.keys(errors).length && <span className="selection-record-count"><Tooltip title="修改尚未保存；悬停红色单元格查看原因，修正后重试"><Button type="text" size="small" danger disabled={saving} onClick={() => { attempts.current.retry(); setRetryVersion((value) => value + 1); }}>未保存 · 重试</Button></Tooltip></span>}<SelectionCollaborators people={collaborators} rows={rows} columns={availableColumns} loading={!presence.data && presence.isFetching} failed={!!presence.error} onRetry={() => { void presence.refetch(); }}/></div>
    {imageSearchRowId !== null && <Alert className="selection-image-search-location" type="info" title="图片查找：当前显示所选款式，清除后恢复原搜索与列筛选。" action={<Button size="small" onClick={()=>{setImageSearchRowId(null);setPage(1);}}>清除图片查找</Button>}/>}
    {archive && <SelectionFixedOrder open={fixedOrderOpen} onClose={()=>setFixedOrderOpen(false)} onApplied={async()=>{
      tableHistory.clear();
      leaveSharedView();setColumnSort(null);setGroupBy("none");setSort("sortOrder");setDirection("asc");setPage(1);
      setSelectedRows([]);setSelectedCells(new Set());setCellAnchor(null);setFocusedCell(null);
      appliedSnapshot.current=undefined;
      await queryClient.invalidateQueries({queryKey:["style-selections"]});
      if(!(await layout.ensureSaved()))throw Error("个人排序设置未保存，请刷新后选择手动排序");
    }}/>}
      <SelectionColumnGroupTabs groups={columnGroups} visibleKeys={visibleColumns.map(column => column.key)} activeKey={selectedColumnGroup?.id || ""} onChange={changeColumnGroup}/>
    {editor}
      {data.isLoading && <div className="selection-loading-status" role="status"><Spin size="small" /><span>正在加载表格资料…</span></div>}{!data.data && !!data.error && <div className="selection-loading-status" role="status">表格资料加载失败，请点击重试。</div>}<QueryState error={data.error || presence.error || sharedView.error} reload={() => { data.refetch(); presence.refetch(); sharedView.refetch(); }} /><div ref={sheetRef} aria-busy={data.isLoading || undefined} data-realtime-connected={connected ? "true" : "false"} data-windowed={rowWindow.enabled || undefined} className={`selection-sheet row-${rowHeight}${blankLayout?" selection-blank-sheet":""}`}><table aria-rowcount={displayedRows.length + 1} tabIndex={0} onCopy={event => {
        if (!displayedRows.length && selectedColumnKeys.length) {
          const text = selectionRangeHeaderText(activeColumns, selectedColumnKeys);
          if (text) { event.preventDefault(); event.clipboardData.setData("text/plain", text); }
          return;
        }
        const point = cellAnchor || (displayedRows[0] && activeColumns[0] ? {rowKey:displayedRows[0]._key,columnKey:activeColumns[0].key} : null);
        if (point) copyCells(event,point.rowKey,point.columnKey);
      }} onKeyDown={event => {
        if (!event.currentTarget.contains(event.target as Node) || event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          setCopiedCells(new Set()); setCellTextEditing(false);
          // Escape during a column/row reorder drag only cancels the drag and keeps the selection.
          if (selectedColumnKeys.length && !shiftDrag.current) { setSelectedColumnKeys([]); columnSelectionAnchor.current = null; setSelectedCells(new Set()); }
          return;
        }
        if (cellTextEditing && event.target instanceof HTMLElement && event.target.closest("input:not([type=checkbox]),textarea")) return;
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && !cellTextEditing && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key) && !(event.target as HTMLElement).closest("button, a, .ant-select, input[type=checkbox]")) {
          event.preventDefault(); event.stopPropagation();
          selectFilledAxis(["ArrowUp", "ArrowDown"].includes(event.key), ["ArrowDown", "ArrowRight"].includes(event.key));
          return;
        }
        if (event.key === "Delete" && (!cellTextEditing || selectedCells.size > 1)) {
          event.preventDefault();
          if (canEdit && selectedCells.size) { const editable=new Set([...selectedCells].filter(id=>!systemField(columns.find(column=>column.key===id.split("::")[1]) || {key:"",label:"",width:0})));setRows(current => clearSelectionCells(current, editable)); setCopiedCells(new Set()); }
          return;
        }
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) setCellTextEditing(true);
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && !event.altKey) {
          event.preventDefault(); event.stopPropagation();
          setSelectedRows(displayedRows.map(row => row._key));
          setSelectedCells(selectionAllCells(displayedRows, activeColumns)); setCellTextEditing(false); clearSelectedColumnKeys(); columnSelectionAnchor.current = null;
          selectingCells.current = false;
        }
      }} aria-label={`${title || "选款登记"}在线智能表格`} style={{ width: activeColumns.reduce((width, column) => width + column.width, blankLayout ? ROW_GUTTER_WIDTH + 52 : ROW_GUTTER_WIDTH) }}><colgroup><col style={{ width: ROW_GUTTER_WIDTH }} />{activeColumns.map((column) => <col key={column.key} style={{ width: column.width }} />)}{blankLayout && <col style={{width:52}}/>}</colgroup><thead><tr><th className="selection-index selection-row-gutter"><div className="selection-gutter-head"><Checkbox aria-label="选择全部可见行" checked={!!displayedRows.length && displayedRows.every(row => selectedRowKeys.has(row._key))} indeterminate={displayedRows.some(row => selectedRowKeys.has(row._key)) && !displayedRows.every(row => selectedRowKeys.has(row._key))} onChange={(event) => changeCheckedRows(current => event.target.checked ? [...new Set([...current, ...displayedRows.map(row => row._key)])] : current.filter(key => !pageRowKeys.has(key)))} /><span className="selection-gutter-hash" aria-hidden="true">#</span></div></th>{activeColumns.map((column) => <Dropdown key={column.key} trigger={["contextMenu"]} rootClassName="xuti-context-menu" overlayStyle={{ zIndex: 1201 }} menu={{ "aria-label": `列操作：${column.label}`, items: columnMenuItems(column), onClick: ({ key }) => handleColumnAction(column.key, key) }}><th data-selection-column={column.key} data-column-group-active={selectedColumnGroup?.columnKeys.includes(column.key) || undefined} data-reorder-axis="column" data-reorder-key={column.key} data-reorder-target={shiftTarget==="column:"+column.key || undefined} data-column-selected={selectedColumnKeys.includes(column.key) || undefined} aria-selected={selectedColumnKeys.includes(column.key)} title="单击或拖动选列，Shift 点选连续列，Ctrl（Mac 为 ⌘）点选跳选；拖动已选多列可整组调序，Shift 拖动也可调序" tabIndex={0} aria-label={`选择整列：${column.label}`} onMouseDown={event => axisMouseDown(event, "column", column.key)} onMouseEnter={() => axisMouseEnter("column", column.key)} data-fixed-column={fixedOffsets.has(column.key) || undefined} data-fixed-last={lastFixedColumn === column.key || undefined} style={{ width: column.width, minWidth: column.width, left: fixedOffsets.get(column.key) }}><span>{blankLayout && column.type==="text" && <i className="selection-field-kind" aria-hidden="true">A</i>}{fixedOffsets.has(column.key) && <PushpinOutlined className="selection-column-pin" />}{column.label}{columnSort?.key === column.key ? columnSort.direction === "asc" ? " ↑" : " ↓" : ""}</span><Popover destroyOnHidden arrow={false} placement="bottom" classNames={{ root: "selection-filter-popover" }} trigger="click" open={filterColumn === column.key} onOpenChange={open => { setFilterColumn(open ? column.key : null); if (open) { setFilterRevision(sharedView.data?.data?.revision || 0); setFilterSession(value => value + 1); } }} content={columnFilterEditor(column)}><Button className="selection-column-filter-button" type="text" size="small" aria-label={`筛选${column.label}`} data-filter-open={filterColumn === column.key || undefined} {...columnFilterButtonProps(column)} icon={<FilterOutlined />} onMouseDown={event => event.stopPropagation()} /></Popover><i className="selection-column-resize" aria-label={`调整 ${column.label} 列宽`} onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); setResizingColumn({ key: column.key, startX: event.clientX, startWidth: column.width }); }} /></th></Dropdown>)}{blankLayout && <th className="selection-add-field"><Button type="text" aria-label="添加字段" icon={<PlusOutlined/>} disabled={!canAddField} onClick={()=>addFieldRef.current?.add()}/></th>}</tr></thead><tbody>
        {!!data.data && !filteredRows.length && <tr><td colSpan={activeColumns.length + (blankLayout ? 2 : 1)} className="selection-placeholder"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={imageSearchRowId !== null ? "图片查找的款式已删除或查看权限已变化，请重新查找" : title ? "暂无数据，点击添加一行开始录入" : "暂无选款登记，点击添加一行开始录入"} /></td></tr>}
        {rowWindow.entries.map(entry => {
          if (entry.kind === "spacer") return <tr key={entry.key} className="selection-viewport-spacer" aria-hidden="true" role="presentation" style={{ height: entry.height }}><td colSpan={activeColumns.length + (blankLayout ? 2 : 1)} style={{ height: entry.height }}/></tr>;
          if (entry.kind === "group") return <tr key={entry.key} className="selection-group-row" role="presentation"><td colSpan={activeColumns.length + (blankLayout ? 2 : 1)}>{entry.label}<span>{entry.count} 条</span></td></tr>;
          const row = entry.row;
          return <CachedSelectionRow key={row._key} dependencies={rowRenderDependencies(row)} render={() => <tr key={row._key} data-selection-row={row._key} aria-rowindex={(rowPositions.get(row._key) || 0) + 2} className={row.migrationLocked ? "selection-transfer-locked" : undefined}><td data-reorder-axis="row" data-reorder-key={row._key} data-reorder-target={shiftTarget==="row:"+row._key || undefined} title="拖动已选多行可整组调序；Shift 拖动可调整行顺序" className={`selection-index selection-row-gutter selection-row-drag ${selectedRowKeys.has(row._key) ? "selection-axis-active" : ""}`} tabIndex={0} aria-label={`选择第${rowNumberByKey.get(row._key)}行`} onMouseDown={event => liveInteractions.current.axisMouseDown(event, "row", row._key)} onMouseEnter={() => liveInteractions.current.axisMouseEnter("row", row._key)} onDragOver={(event: DragEvent) => event.preventDefault()} onDrop={() => { liveInteractions.current.dropRow(row._key); }}><div className="selection-gutter-inner"><div className="selection-gutter-main"><span className="selection-row-checkbox" onMouseDown={event => event.stopPropagation()}><Checkbox aria-label={`选择 ${row.xutiStyleNo || "未填写序缇款号"}`} checked={selectedRowKeys.has(row._key)} onChange={(event) => changeCheckedRows((current) => event.target.checked ? [...current, row._key] : current.filter((key) => key !== row._key))} /></span><span className="selection-row-number">{rowNumberByKey.get(row._key)}</span></div><span className="selection-row-tools">{row.migrationLocked && <LockOutlined className="selection-transfer-indicator" aria-label="已跨表传送，原行已锁定" title="已跨表传送，原行已锁定" />}{row.migrationLocked && <Button type="text" size="small" icon={<EditOutlined/>} aria-label={`恢复编辑 ${row.xutiStyleNo || "此行"}`} title="释放原行编辑，目标表记录仍保留" disabled={!canEdit || saving || !!dirtyCount || transferring || !!releasing} loading={releasing===row._key} onMouseDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();void liveInteractions.current.releaseRow(row);}}/>}{archive && row.productId && <a className="selection-product-detail" href={`/products/${row.productId}`} title="查看商品详情及 SKU" onMouseDown={event=>event.stopPropagation()}>↗</a>}<span className="selection-row-reorder" title="拖动调整行顺序" draggable={!row.migrationLocked} onMouseDown={event => event.stopPropagation()} onDragStart={() => setDraggedRow(row._key)} onDragEnd={() => setDraggedRow(null)}>⋮⋮</span></span></div></td>{activeColumns.map((column) => renderCell(row, column))}{blankLayout && <td className="selection-add-field-space"/>}</tr>}/>;
        })}
      {blankLayout && <tr className="selection-add-record"><td className="selection-index selection-row-gutter"><Button type="text" aria-label="添加一行" icon={<PlusOutlined/>} disabled={!canAdd} onClick={()=>add()}/></td><td colSpan={activeColumns.length+1}/></tr>}</tbody></table>{blankLayout && rows.length===3 && activeColumns.length===1 && rows.every(row=>!valueAt(row,activeColumns[0])) && <div className="selection-blank-hint">点击单元格开始录入<br/>通过「＋」添加字段和行</div>}</div><div className="selection-bulk-add"><Select aria-label="批量添加行数" value={addCount} onChange={setAddCount} options={[10, 20, 50, 100, 200].map(value => ({ value, label: `${value} 行` }))} /><Button icon={<PlusOutlined />} disabled={!canAdd} onClick={() => add(addCount)}>添加 {addCount} 行</Button><SelectionOperationHints canEdit={canEdit}/><Pagination className="selection-pagination" current={currentPage} pageSize={pageSize} total={allDisplayedRows.length} pageSizeOptions={pageSizes} showSizeChanger showTotal={resultCountLabel} onChange={(nextPage, nextPageSize) => { if (nextPageSize !== pageSize) { setPageSize(nextPageSize); setPage(1); } else setPage(nextPage); }} /><SelectionStatistics values={statisticsValues} settings={layout.preferences!.statistics} onChange={value => layout.update("statistics", value)}/></div></Card></>;
}
