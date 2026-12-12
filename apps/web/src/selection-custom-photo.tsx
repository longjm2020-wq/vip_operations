import { CopyableCode } from "./copyable-code";
import {useRef,useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Alert,App,Button,Image,Popconfirm,Select,Space,Spin} from "antd";
import { useSelectionWorkspace } from "./selection-workspace";
import {useCan,useUser} from "./shared";
import {editableSelectionCell,readableSelectionCell} from "./selection-protection";
import {prepareUpload,readUpload} from "./upload-file";
import {defaultImageConfig,fieldImages} from "./selection-field-types";
const transientStatuses = new Set([408, 429, 502, 503, 504]);
type CustomPendingPhoto = { id: string; color: string; file: File; url?: string; error?: string };
async function retryIdempotent<T>(work: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try { return await work(); }
    catch (error) {
      const status = (error as { status?: number })?.status;
      if ((status && !transientStatuses.has(status)) || attempt >= maxRetries) throw error;
      attempt++;
      await new Promise((resolve) => window.setTimeout(resolve, attempt === 1 ? 600 : 1500));
    }
  }
}
export function SelectionCustomPhoto(){
  const { api, queryClient } = useSelectionWorkspace();
  const { message } = App.useApp();

 const params=new URLSearchParams(location.search),id=params.get("id") || "",field=params.get("field") || "",name=params.get("fieldName") || "图片";
 let config={...defaultImageConfig};try{const input=JSON.parse(params.get("fieldConfig") || "{}");config={autoplay:input.autoplay!==false,colors:input.colors!==false,links:input.links!==false,upload:input.upload!==false,mobile:input.mobile!==false,max:Math.min(30,Math.max(1,Number(input.max) || 30))};}catch{}
 const user=useUser(); const canRead=useCan("selection.read"),canEdit=useCan("selection.manage");
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[color,setColor]=useState(""),[failed,setFailed]=useState<CustomPendingPhoto[]>([]);const camera=useRef<HTMLInputElement>(null),album=useRef<HTMLInputElement>(null),lock=useRef(false),queue=useRef<CustomPendingPhoto[]>([]);
 const data=useQuery({queryKey:["custom-photo",id,field],enabled:canRead && /^\d+$/.test(id),queryFn:()=>api("/style-selections/"+id),refetchInterval:busy?false:10000});
 const row=data.data?.data,images=fieldImages(row?.extraFields?.[field]),colors=String(row?.color || "").split("/").filter(Boolean);
 const run=async(action:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setError("");try{await action();}catch(error){setError((error as Error).message);}finally{await data.refetch();lock.current=false;setBusy(false);}};
 /** 顺序排队上传并支持幂等键自动重试，防止网络抖动或并发回调丢图 */
 const runTasks = async (tasks: CustomPendingPhoto[]) => {
  if (!tasks.length) return;
  const retryIds = new Set(tasks.map((task) => task.id));
  setFailed((previous) => previous.filter((task) => !retryIds.has(task.id)));
  queue.current.push(...tasks);
  if (lock.current) return;
  lock.current = true; setBusy(true); setError("");
  let succeeded = 0;
  const errors: CustomPendingPhoto[] = [];
  try {
    while (queue.current.length) {
      const task = queue.current.shift()!;
      try {
        if (!task.url) {
          task.file = await prepareUpload(task.file);
          const dataUrl = await readUpload(task.file);
          const uploaded = await retryIdempotent(() => api("/style-selections/images", "POST", { data: dataUrl }, task.id + "-upload"));
          task.url = uploaded.data.url;
        }
        const attached = await retryIdempotent(() => api(`/style-selections/${id}/photos`, "POST", { action: "add", field, image: { id: task.id, url: task.url, color: task.color } }, task.id + "-attach"));
        if (attached?.data?.id) queryClient.setQueryData(["custom-photo", id, field], { data: attached.data });
        succeeded++;
      } catch (err) {
        errors.push({ ...task, error: (err as Error).message || "上传失败，请重试" });
      }
    }
    if (errors.length) {
      setFailed((previous) => [...previous, ...errors]);
      setError(`${errors.length} 张图片上传失败：${errors[0].error}`);
      message.error(`${errors.length} 张图片上传失败，请点击重试`);
    }
    if (succeeded > 0) message.success(`已上传 ${succeeded} 张图片`);
    await data.refetch();
  } finally {
    lock.current = false; setBusy(false);
  }
 };
 const upload=(files:File[])=>{
  if(!files.length)return;
  if(!canEdit || !row || !editableSelectionCell(row,field) || !config.mobile){setError("当前字段不允许手机上传");return;}
  if(config.colors && !color){setError("请选择颜色");return;}
  if(images.length+queue.current.length+files.length>config.max){setError(`最多 ${config.max} 张图片`);return;}
  void runTasks(files.map((file)=>({id:crypto.randomUUID(),color:config.colors?color:"",file})));
 };
 if(!canRead)return <Alert type="error" title="需要选款登记查看权限"/>;
 if(!row)return <div className="mobile-photos">{data.error?<Alert type="error" title="无法读取本款图片，请重新扫码"/>:<Spin/>}</div>;
 return <main className="mobile-photos"><h2>{name} · 手机拍图</h2><p>序缇款号：<CopyableCode value={row.xutiStyleNo} label="序缇款号" fallback="未填写" />　供应商款号：<CopyableCode value={row.supplierStyleNo} label="供应商款号" fallback="未填写" /></p>{!readableSelectionCell(row,field) && <Alert type="info" title="图片内容受保护"/>}{String(row.claimedBy)===String(user.id) && <Button disabled={busy} onClick={()=>void run(async()=>{await api(`/style-selections/${id}/claim`,"POST",{action:"release"});})}>完成填表 / 释放</Button>}{error && <Alert type="error" showIcon title={error}/>}{!!failed.length && <div style={{marginBlock:10}}><Button type="primary" disabled={busy} onClick={()=>void runTasks(failed)}>重试失败图片（{failed.length}）</Button></div>}<p>已上传 {images.length} / {config.max} 张</p>{config.colors && <Select aria-label="拍图颜色" style={{width:"100%"}} value={color || undefined} placeholder="选择颜色" options={colors.map(value=>({value,label:value}))} onChange={setColor}/>}<div style={{display:"flex",flexWrap:"wrap",gap:10,marginBlock:12}}>{images.map(image=><div key={image.id} style={{width:120}}><Image src={image.url} width={120}/><p>{image.color}</p>{canEdit && editableSelectionCell(row,field) && <Popconfirm title="删除此图片？" onConfirm={()=>run(async()=>{await api(`/style-selections/${id}/photos`,"POST",{action:"remove",field,imageId:image.id});})}><Button disabled={busy}>删除</Button></Popconfirm>}</div>)}</div><Space wrap><Button disabled={!canEdit || !editableSelectionCell(row,field) || busy || !config.mobile} onClick={()=>camera.current?.click()}>拍照上传</Button>{config.upload && <Button disabled={!canEdit || !editableSelectionCell(row,field) || busy} onClick={()=>album.current?.click()}>相册选择</Button>}</Space><p>照片自动压缩至500KB以下，保存到本款的「{name}」字段。</p><input hidden ref={camera} type="file" capture="environment" accept="image/jpeg,image/png,image/webp" onChange={event=>{const files=Array.from(event.target.files || []);event.target.value="";upload(files);}}/><input hidden ref={album} multiple type="file" accept="image/jpeg,image/png,image/webp" onChange={event=>{const files=Array.from(event.target.files || []);event.target.value="";upload(files);}}/></main>;
}
