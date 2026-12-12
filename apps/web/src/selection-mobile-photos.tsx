import { CopyableCode, CopyCodeButton } from "./copyable-code";
import {SelectionCustomPhoto} from "./selection-custom-photo";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Alert, App, Button, Empty, Form, Image, Input, Modal, Popconfirm, Select, Spin, Tag } from "antd";
import { CameraOutlined, DeleteOutlined, EditOutlined, PlusOutlined, UploadOutlined } from "@ant-design/icons";
import { PhotoColorEditor } from "./selection-photo-color-editor";
import { MobilePhotoResultPreview } from "./mobile-photo-result-preview";
import { SelectionImageSearch } from "./selection-image-search";
import { useSelectionWorkspace } from "./selection-workspace";
import { useCan, useUser, type Row } from "./shared";
import { editableSelectionCell, readableSelectionCell } from "./selection-protection";
import { prepareUpload, readUpload } from "./upload-file";
import { invalidSelectionImage } from "./selection-image-links";
import "./selection-mobile-photos.css";
const colorsOf = (row?: Row) => [...new Set(String(row?.color || "").split("/").map(value => value.trim()).filter(Boolean))];
const photoSearchPageSize = 20;
const captureTargetStorageKey = "selection-mobile-photo-capture-target-v1";
const transientUploadStatuses = new Set([408, 429, 502, 503, 504]);
type PhotoField = "images" | "labelImages";
type CaptureTarget = { rowId: string; styleLabel: string; field: PhotoField; color: string };
type PendingPhoto = { id: string; rowId: string; styleLabel: string; field: PhotoField; color: string; file: File; url?: string; error?: string };

/** 针对携带确定性 Idempotency-Key 的手机拍图请求执行弱网/瞬时 5xx 自动退避重试，避免网络抖动丢图 */
async function withIdempotentRetry<T>(work: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await work();
    } catch (error) {
      const status = (error as { status?: number })?.status;
      const transient = !status || transientUploadStatuses.has(status);
      if (!transient || attempt >= maxRetries) throw error;
      attempt++;
      await new Promise((resolve) => window.setTimeout(resolve, attempt === 1 ? 600 : 1500));
    }
  }
}

function saveCaptureTarget(target: CaptureTarget | null) {
  try {
    if (target) sessionStorage.setItem(captureTargetStorageKey, JSON.stringify(target));
    else sessionStorage.removeItem(captureTargetStorageKey);
  } catch { /* 隐私模式或存储不可用时忽略 */ }
}

function loadCaptureTarget(expectedRowId: string): CaptureTarget | null {
  try {
    const raw = sessionStorage.getItem(captureTargetStorageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CaptureTarget>;
    if (parsed.rowId === expectedRowId && (parsed.field === "images" || parsed.field === "labelImages")) {
      return {
        rowId: parsed.rowId,
        styleLabel: String(parsed.styleLabel || ""),
        field: parsed.field,
        color: String(parsed.color || ""),
      };
    }
  } catch { /* 忽略损坏缓存 */ }
  return null;
}
function PhotoMetadata({ row, onClose, onSaved }: { row?: Row; onClose: () => void; onSaved: (row: Row) => void }) {
  const { api } = useSelectionWorkspace();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);
  return <Modal className="mobile-photo-metadata" open title={row ? "补充款号与颜色" : "新增款式"} footer={null} onCancel={() => { if (!busy) onClose(); }} mask={{closable:!busy}} closable={!busy}>
    {error && <Alert type="error" title={error} style={{marginBottom:12}} />}
    <Form layout="vertical" initialValues={{ xutiStyleNo: row?.xutiStyleNo || "", supplierStyleNo: row?.supplierStyleNo || "", supplierCode: row?.supplierCode || "", colors: colorsOf(row) }} onFinish={async values => {
      if (busy) return;
      const colors = [...new Set((values.colors as string[]).flatMap(value => value.split("/")).map(value=>value.trim()).filter(Boolean))];
      if (!colors.length || colors.join("/").length > 100) { setError("请填写颜色，全部颜色合计不超过100个字符"); return; }
      const input = { xutiStyleNo: values.xutiStyleNo?.trim() || null, supplierStyleNo: values.supplierStyleNo?.trim() || null, supplierCode: values.supplierCode?.trim() || null, color: colors.join("/") };
      const body = { ...Object.fromEntries(Object.entries(input).filter(([key])=>!row || editableSelectionCell(row,key))), ...(row ? { expectedUpdatedAt: row.updatedAt } : {}) };
      const encoded = JSON.stringify(body);
      if (!attempt.current || attempt.current.body !== encoded) attempt.current = { body: encoded, key: crypto.randomUUID() };
      setBusy(true); setError("");
      try { const result = await api(`/style-selections${row ? "/"+row.id : ""}`, row ? "PATCH" : "POST", body, attempt.current.key); onSaved(result.data); }
      catch (error) { setError((error as Error).message); } finally { setBusy(false); }
    }}>
      <Form.Item name="xutiStyleNo" label="序缇款号" rules={[{max:64}]}><Input disabled={!!row && !editableSelectionCell(row,"xutiStyleNo")} maxLength={64} /></Form.Item>
      <Form.Item name="supplierStyleNo" label="供应商款号"><Input disabled={!!row && !editableSelectionCell(row,"supplierStyleNo")} maxLength={64} /></Form.Item>
      <Form.Item name="supplierCode" label="供应商编码"><Input disabled={!!row && !editableSelectionCell(row,"supplierCode")} maxLength={50} /></Form.Item>
      <Form.Item name="colors" label="颜色" rules={[{required:true,message:"请至少添加一种颜色"}]}><Select disabled={!!row && !editableSelectionCell(row,"color")} mode="tags" tokenSeparators={["/",";","；",","]} placeholder="输入颜色后回车，多个颜色用 / 分隔" /></Form.Item>
      <p className="mobile-photo-hint">已有图片的颜色需保留；改名可点击颜色标签旁的小铅笔。新增颜色后即可分别补拍，保存会同步到电脑端。</p>
      <Button block type="primary" htmlType="submit" loading={busy} size="large">保存并拍图</Button>
    </Form>
  </Modal>;
}
export function SelectionMobilePhotos(){return new URLSearchParams(location.search).get("field")?.startsWith("custom:")?<SelectionCustomPhoto/>:<StandardSelectionMobilePhotos/>;}
function StandardSelectionMobilePhotos() {
  const { api, queryClient } = useSelectionWorkspace();

  const user=useUser();
  const canRead = useCan("selection.read"), canEdit = useCan("selection.manage");
  const { message, modal } = App.useApp();
  const [params, setParams] = useSearchParams();
  const selectedId = params.get("id") || "";
  const missingStyleNo = params.get("missingStyleNo") === "true";
  const section = params.get("section");
  const [search, setSearch] = useState(params.get("q") || "");
  const [query, setQuery] = useState(search);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [showResults, setShowResults] = useState(!selectedId);
  const [edit, setEdit] = useState<"empty" | "current" | null>(null);
  const [colorEdit, setColorEdit] = useState<{ row: Row; color: string } | null>(null);
  const [emptyRow, setEmptyRow] = useState<Row | null>(null);
  const [color, setColor] = useState("");
  const [busy, setBusy] = useState(false);
  const uploadLock = useRef(false);
  const uploadQueue = useRef<PendingPhoto[]>([]);
  const [progress, setProgress] = useState("");
  const [failed, setFailed] = useState<PendingPhoto[]>([]);
  const captureTarget = useRef<CaptureTarget | null>(null);
  const camera = useRef<HTMLInputElement>(null), album = useRef<HTMLInputElement>(null);
  useEffect(() => { const timer = window.setTimeout(() => { if(search.trim()!==query){setQuery(search.trim());setPage(1);} }, 250); return () => clearTimeout(timer); }, [search,query]);
  const list = useQuery({ queryKey:["mobile-photo-list",query,page,missingStyleNo], enabled:canRead, queryFn:()=>api("/style-selections?"+new URLSearchParams({q:query,photoSearch:"true",sort:"sortOrder",direction:"asc",page:String(page),pageSize:String(photoSearchPageSize),...(missingStyleNo?{missingStyleNo:"true"}:{})})), refetchOnWindowFocus:!busy });
  const resultTotal = Number(list.data?.total || 0);
  const totalPages = Math.ceil(resultTotal / photoSearchPageSize);
  const lastPage = Math.max(1,totalPages);
  const paginationDisabled = busy || list.isFetching || !resultTotal;
  useEffect(() => { setPageInput(String(page)); }, [page]);
  useEffect(() => { if(list.data && !list.isFetching && page>lastPage)setPage(lastPage); }, [list.data,list.isFetching,page,lastPage]);
  const movePage = (nextPage:number) => { if(!paginationDisabled)setPage(Math.min(lastPage,Math.max(1,nextPage))); };
  const jumpPage = () => {
    if(paginationDisabled)return;
    const value=pageInput.trim(), target=Number(value);
    if(!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(target) || target>lastPage){message.info(`请输入 1 至 ${lastPage} 的整数页码`);return;}
    movePage(target);setPageInput(String(target));
  };
  const detail = useQuery({ queryKey:["mobile-photo-detail",selectedId], enabled:canRead && !!selectedId, queryFn:()=>api("/style-selections/"+selectedId), refetchInterval:busy || edit || colorEdit ? false : 10000, refetchOnWindowFocus:!busy && !edit && !colorEdit });
  const current: Row | undefined = detail.data?.data;
  const currentStyleLabel = current?.xutiStyleNo || current?.supplierStyleNo || (current?.id ? `记录 #${current.id}` : "");
  const colors = colorsOf(current);
  const currentRowFailed = current ? failed.filter(task => task.rowId === String(current.id)) : [];
  useEffect(() => { setColor(value => colors.includes(value) ? value : colors[0] || ""); }, [selectedId, current?.color]);
  useEffect(() => { if (!current || section !== "labels") return; const timer = window.setTimeout(() => document.getElementById("mobile-label-photos")?.scrollIntoView({block:"start"}), 100); return () => window.clearTimeout(timer); }, [current?.id, section]);
  // 上传中或存在未重试的失败图片时阻止误关页面，避免丢图
  useEffect(() => {
    if (!busy && !failed.length) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [busy, failed.length]);
  const applyChoose = (id: string) => { const next=new URLSearchParams(params);next.set("id",id);if(query)next.set("q",query);else next.delete("q");setParams(next); setShowResults(false); setEdit(null); setColorEdit(null); };
  const confirmLeaveWithFailed = (proceed: () => void) => {
    if (!currentRowFailed.length) { proceed(); return; }
    modal.confirm({
      title: "当前款式有图片未上传成功",
      content: `当前款式仍有 ${currentRowFailed.length} 张图片未确认上传成功，切换款式不会自动重传。建议先取消并点击页面顶部的「重试失败图片」。`,
      okText: "仍要切换",
      cancelText: "留下重试",
      onOk: proceed,
    });
  };
  const choose = (id: string) => {
    if (id !== selectedId && currentRowFailed.length) {
      confirmLeaveWithFailed(() => applyChoose(id));
      return;
    }
    applyChoose(id);
  };
  const toggleMissingStyleNo = () => { const next=new URLSearchParams(params);if(missingStyleNo)next.delete("missingStyleNo");else next.set("missingStyleNo","true");if(query)next.set("q",query);else next.delete("q");setPage(1);setParams(next); };
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({queryKey:["mobile-photo-detail"]}),queryClient.invalidateQueries({queryKey:["mobile-photo-list"]}),queryClient.invalidateQueries({queryKey:["style-selections"]})]); };
  const addStyle = async () => {
    if (!canEdit || busy) return;
    setBusy(true);
    try {
      const response = await api("/style-selections/photo-next-blank", "POST", {});
      const row: Row = response.data;
      queryClient.setQueryData(["mobile-photo-detail", String(row.id)], { data: row });
      applyChoose(String(row.id));
      setEmptyRow(row);
      setEdit("empty");
      void refresh();
    } catch (error) { message.error((error as Error).message); }
    finally { setBusy(false); }
  };
  /** 队列化顺序上传：并发触发拍照/选图时自动排入队列，绝不静默丢弃；上传与挂接均利用幂等键自动重试瞬时网络异常 */
  const runUploads = async (tasks: PendingPhoto[]) => {
    if (!canEdit || !tasks.length) return;
    const retryIds = new Set(tasks.map(task => task.id));
    setFailed(previous => previous.filter(task => !retryIds.has(task.id)));
    uploadQueue.current.push(...tasks);
    if (uploadLock.current) return;
    uploadLock.current = true;
    setBusy(true);
    let succeeded = 0;
    const errors: PendingPhoto[] = [];
    try {
      let processed = 0;
      while (uploadQueue.current.length) {
        const task = uploadQueue.current.shift()!;
        const total = processed + 1 + uploadQueue.current.length;
        setProgress(`正在上传 ${processed + 1}/${total} · ${task.field === "labelImages" ? "洗唛/吊牌图" : task.color}`);
        try {
          if (!task.url) {
            task.file = await prepareUpload(task.file);
            const dataUrl = await readUpload(task.file);
            const uploaded = await withIdempotentRetry(() =>
              api("/style-selections/images", "POST", { data: dataUrl }, task.id + "-upload"),
            );
            task.url = uploaded.data.url;
          }
          const attached = await withIdempotentRetry(() =>
            api(
              `/style-selections/${task.rowId}/photos`,
              "POST",
              { action: "add", field: task.field, image: { id: task.id, url: task.url, color: task.color } },
              task.id + "-attach",
            ),
          );
          // 立即用后端返回的最新记录更新详情缓存，避免弱网刷新延迟造成漏看
          if (attached?.data?.id) {
            queryClient.setQueryData(["mobile-photo-detail", String(attached.data.id)], { data: attached.data });
          }
          succeeded++;
        } catch (error) {
          errors.push({ ...task, error: (error as Error).message || "上传失败，请重试" });
        }
        processed++;
      }
      if (errors.length) {
        setFailed(previous => [...previous, ...errors]);
        message.error(`${errors.length} 张图片上传失败，请点击页面顶部「重试失败图片」`);
      }
      if (succeeded > 0) message.success(`已上传 ${succeeded} 张图片`);
      await refresh();
    } finally {
      uploadLock.current = false;
      setBusy(false);
      setProgress("");
    }
  };
  const armCapture = (field: PhotoField, targetColor: string, input: HTMLInputElement | null) => {
    if (!current) return;
    const target: CaptureTarget = {
      rowId: String(current.id),
      styleLabel: currentStyleLabel,
      field,
      color: targetColor,
    };
    captureTarget.current = target;
    saveCaptureTarget(target);
    input?.click();
  };
  const capture = (files: File[]) => {
    if (!files.length) return;
    let target = captureTarget.current || (selectedId ? loadCaptureTarget(selectedId) : null);
    if (!target && current && color && editableSelectionCell(current, "images")) {
      target = { rowId: String(current.id), styleLabel: currentStyleLabel, field: "images", color };
    }
    if (!target) {
      message.error("未能定位当前拍图款式，请重新点击拍照或相册选择");
      return;
    }
    void runUploads(
      files.map(file => ({
        id: crypto.randomUUID(),
        rowId: target!.rowId,
        styleLabel: target!.styleLabel,
        field: target!.field,
        color: target!.color,
        file,
      })),
    );
  };
  const removePhoto = async (id: string, field: PhotoField) => {
    if (!canEdit || busy || !current) return;
    setBusy(true);
    try {
      const removed = await api(`/style-selections/${current.id}/photos`,"POST",{action:"remove",field,imageId:id});
      if (removed?.data?.id) queryClient.setQueryData(["mobile-photo-detail", String(removed.data.id)], { data: removed.data });
      await refresh();
    }
    catch (error) { message.error((error as Error).message); } finally { setBusy(false); }
  };
  const runNext = async () => {
    if (!current || busy) return;
    setBusy(true);
    try {
      if(String(current.claimedBy)===String(user.id))await api(`/style-selections/${current.id}/claim`,"POST",{action:"release"});
      const response = await api(`/style-selections/${current.id}/photo-next?`+new URLSearchParams({q:query,...(missingStyleNo?{missingStyleNo:"true"}:{})}));
      if (response.data) applyChoose(String(response.data.id));
      else message.info("已到当前搜索及筛选范围的最后一款，可搜索其他款、取消筛选或新增款式");
    }
    catch(error) { message.error((error as Error).message); } finally { setBusy(false); }
  };
  const next = () => {
    if (!current || busy) return;
    confirmLeaveWithFailed(() => { void runNext(); });
  };
  if (!canRead) return <div className="mobile-photos"><Alert type="warning" title="当前账号没有选款登记查看权限" /><Link to="/">返回工作台</Link></div>;
  const photos: Row[] = (current?.images || []).filter((image:Row)=>image.color === color);
  const unassigned: Row[] = (current?.images || []).filter((image:Row)=>!image.color || !colors.includes(image.color));
  const labelPhotos: Row[] = current?.labelImages || [];
  const gallery = (items: Row[], field: PhotoField) => <Image.PreviewGroup><div className="mobile-photo-grid">{items.map(image=><div className="mobile-photo-item" key={image.id}><Image src={image.url} referrerPolicy="no-referrer" fallback={invalidSelectionImage} alt={field==="labelImages"?"洗唛/吊牌图":`${current?.xutiStyleNo || "款式"} ${image.color || "未标颜色"}`} />{field==="images" && <span>{image.color || "未标颜色"}</span>}{canEdit && current && editableSelectionCell(current,field) && <Popconfirm title="移除这张图片？" description={`会同步从电脑端该款${field==="labelImages"?"洗唛/吊牌图":"图片"}中移除。`} okText="移除" cancelText="取消" onConfirm={()=>removePhoto(image.id,field)}><Button danger size="small" disabled={busy} icon={<DeleteOutlined />} aria-label={field==="labelImages"?"删除洗唛/吊牌图":"删除图片"} /></Popconfirm>}</div>)}</div></Image.PreviewGroup>;
  return <div className="mobile-photos">
    <header className="mobile-photo-header"><div><strong>XUTI · 手机拍图</strong></div><Input.Search size="large" allowClear suffix={<SelectionImageSearch disabled={busy} onSelect={row=>choose(String(row.id))}/>} aria-label="搜索款号或供应商编码" placeholder="序缇款号 / 供应商款号 / 供应商编码" value={search} onChange={event=>{setSearch(event.target.value);setShowResults(true);}} onSearch={()=>{setQuery(search.trim());setShowResults(true);setPage(1);}} /><div className="mobile-photo-header-actions"><Button onClick={()=>setShowResults(value=>!value)}>{showResults?"收起搜索结果":"选择款式"}</Button>{canEdit && <Button icon={<PlusOutlined />} disabled={busy} onClick={()=>void addStyle()}>新增款式</Button>}</div></header>
    {busy && <Alert className="mobile-photo-progress" type="info" showIcon title={progress || "正在保存…"}/>}
    {!!failed.length && <section className="mobile-photo-failed" role="alert"><Alert type="error" showIcon title={`${failed.length} 张图片未确认上传成功`} description="请点击重试，系统会复用幂等键避免重复添加；切款或关闭页面前请先处理。"/><ul>{failed.map(task=><li key={task.id}>{task.styleLabel ? `${task.styleLabel} · ` : ""}{task.field==="labelImages"?"洗唛/吊牌图":task.color}：{task.error}</li>)}</ul><Button type="primary" disabled={busy} onClick={()=>void runUploads(failed)}>重试失败图片</Button></section>}
    {showResults && <section className="mobile-photo-results">{list.isLoading?<Spin/>:list.error?<Alert type="error" title={(list.error as Error).message} action={<Button onClick={()=>void list.refetch()}>重试</Button>}/>:<><div className="mobile-photo-results-summary"><p>共 {list.data?.total || 0} 款</p><Button type={missingStyleNo?"primary":"default"} aria-label="筛选序缇款号缺失" aria-pressed={missingStyleNo} disabled={busy} title="仅显示有内容且未填写序缇款号的记录，空白行不计入" onClick={toggleMissingStyleNo}>款号缺失（{list.data?.missingStyleNoCount ?? 0}）</Button></div>{(list.data?.data || []).map((row:Row)=><div key={row.id} className="mobile-photo-result"><button type="button" className="mobile-photo-result-select" onClick={()=>choose(String(row.id))}><strong>{row.xutiStyleNo || "未填写序缇款号"}</strong><span>供应商款号：{row.supplierStyleNo || "—"} · 编码：{row.supplierCode || "—"}</span><small>{row.color || "未填写颜色"} · {row.images?.length || 0} 张款式图 · {row.labelImages?.length || 0} 张洗唛/吊牌图</small></button><span><CopyCodeButton value={row.xutiStyleNo} label="序缇款号" /><CopyCodeButton value={row.supplierStyleNo} label="供应商款号" /></span><MobilePhotoResultPreview row={row}/></div>)}{!list.data?.total && <Empty description={missingStyleNo?"当前搜索范围内没有款号缺失的记录":"未找到款式，可新增款式后拍图"}/>}<nav className="mobile-photo-pagination" aria-label="搜索结果分页"><div className="mobile-photo-pagination-nav"><Button size="small" disabled={paginationDisabled || page===1} onClick={()=>movePage(1)}>首页</Button><Button size="small" disabled={paginationDisabled || page===1} onClick={()=>movePage(page-1)}>上一页</Button><div className="mobile-photo-page-count"><span>第 {page} 页</span><small>共 {totalPages} 页</small></div><Button size="small" disabled={paginationDisabled || page>=lastPage} onClick={()=>movePage(page+1)}>下一页</Button><Button size="small" disabled={paginationDisabled || page>=lastPage} onClick={()=>movePage(lastPage)}>尾页</Button></div><form className="mobile-photo-page-jump" onSubmit={event=>{event.preventDefault();jumpPage();}}><label htmlFor="mobile-photo-page-input">跳至</label><Input id="mobile-photo-page-input" aria-label="跳转页码" inputMode="numeric" autoComplete="off" size="small" disabled={paginationDisabled} value={pageInput} onChange={event=>setPageInput(event.target.value)}/><span>页</span><Button size="small" htmlType="submit" disabled={paginationDisabled}>跳转</Button></form></nav></>}</section>}
    {detail.isLoading && selectedId && <Spin/>}{detail.error && <Alert type="error" title={(detail.error as Error).message} action={<Button onClick={()=>void detail.refetch()}>重试</Button>}/>}
    {current && <main><section className="mobile-photo-style"><div><h1><CopyableCode value={current.xutiStyleNo || current.supplierStyleNo} label={current.xutiStyleNo ? "序缇款号" : "供应商款号"} fallback="未填写序缇款号" /></h1>{canEdit && <Button disabled={busy} onClick={()=>setEdit("current")}>编辑款号 / 颜色</Button>}</div><p>供应商款号：<CopyableCode value={current.supplierStyleNo} label="供应商款号" />　供应商编码：{current.supplierCode || "—"}</p><div className="mobile-photo-colors">{colors.map(value=>{
      const pending = failed.some(task => task.rowId === String(current.id) && task.field === "images" && task.color === value);
      return <span key={value} className={`mobile-photo-color${value===color?" is-selected":""}`}>
        <Button className="mobile-photo-color-select" aria-pressed={value===color} onClick={()=>setColor(value)}>{value} · {(current.images || []).filter((image:Row)=>image.color===value).length} 张</Button>
        {canEdit && editableSelectionCell(current,"color") && editableSelectionCell(current,"images") && <Button className="mobile-photo-color-edit" type="text" icon={<EditOutlined/>} aria-label={`修改颜色 ${value}`} title={pending?"该颜色有待重试图片，请先处理上传":"修改颜色名称"} disabled={busy || pending} onClick={()=>setColorEdit({row:current,color:value})}/>}
      </span>;
    })}</div>{(!colors.length) && <Alert type="info" title="先补充颜色，再按颜色拍图" action={canEdit?<Button onClick={()=>setEdit("current")}>补充资料</Button>:undefined}/>}</section>
      <section className="mobile-photo-current">{!readableSelectionCell(current,"images") && <Alert type="info" title="图片内容受保护"/>}<h2>当前拍图 {color && <Tag>{color}</Tag>} <small>{photos.length} 张</small></h2>{photos.length?gallery(photos,"images"):<Empty description={color?`还没有${color}的图片，请拍照补充`:"请选择或补充颜色"}/>}<div className="mobile-photo-capture"><Button type="primary" size="large" icon={<CameraOutlined/>} disabled={!canEdit || busy || !color || !editableSelectionCell(current,"images")} onClick={()=>armCapture("images", color, camera.current)}>拍照上传</Button><Button size="large" icon={<UploadOutlined/>} disabled={!canEdit || busy || !color || !editableSelectionCell(current,"images")} onClick={()=>armCapture("images", color, album.current)}>相册选择</Button></div><p className="mobile-photo-hint">每张自动压缩至 500 KB 以下，上传后电脑端自动同步。</p></section>
      <section id="mobile-label-photos"><h2>洗唛/吊牌图 <small>{labelPhotos.length} 张</small></h2>{labelPhotos.length?gallery(labelPhotos,"labelImages"):<Empty description="还没有洗唛/吊牌图，请拍照补充"/>}<div className="mobile-photo-capture"><Button type="primary" size="large" icon={<CameraOutlined/>} disabled={!canEdit || busy || !editableSelectionCell(current,"labelImages")} onClick={()=>armCapture("labelImages", "", camera.current)}>拍照上传</Button><Button size="large" icon={<UploadOutlined/>} disabled={!canEdit || busy || !editableSelectionCell(current,"labelImages")} onClick={()=>armCapture("labelImages", "", album.current)}>相册选择</Button></div><p className="mobile-photo-hint">洗唛/吊牌图不需要选择颜色，可连续拍摄或从相册多选；上传后与电脑端同字段同步。</p></section>
      {!!unassigned.length && <section><h2>未标颜色图片</h2>{gallery(unassigned,"images")}</section>}
      <footer className="mobile-photo-next"><Button block size="large" onClick={next} disabled={busy}>完成本款 · 下一款</Button></footer>
    </main>}
    <input hidden ref={camera} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={event=>{const files=Array.from(event.target.files || []);event.currentTarget.value="";capture(files);}}/><input hidden ref={album} type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={event=>{const files=Array.from(event.target.files || []);event.currentTarget.value="";capture(files);}}/>
    {edit && <PhotoMetadata key={edit+":"+(edit === "empty" ? emptyRow?.id : current?.id || "")} row={edit==="empty"?emptyRow || undefined:current} onClose={()=>setEdit(null)} onSaved={row=>{queryClient.setQueryData(["mobile-photo-detail",String(row.id)],{data:row});setEdit(null);applyChoose(String(row.id));void refresh();}}/>}
    {colorEdit && <PhotoColorEditor row={colorEdit.row} color={colorEdit.color} onClose={()=>{setColorEdit(null);void refresh();}} onSaved={(row,nextColor)=>{
      queryClient.setQueryData(["mobile-photo-detail",String(row.id)],{data:row});
      setColor(value=>value===colorEdit.color?nextColor:value);
      if(captureTarget.current?.rowId===String(row.id) && captureTarget.current.field==="images" && captureTarget.current.color===colorEdit.color){captureTarget.current={...captureTarget.current,color:nextColor};saveCaptureTarget(captureTarget.current);}
      setColorEdit(null);message.success("颜色名称已修改，图片及电脑端同步更新");void refresh();
    }}/>}
  </div>;
}
