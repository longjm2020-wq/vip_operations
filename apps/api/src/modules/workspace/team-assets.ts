import sharp from "sharp";
import { createHash } from "node:crypto";
import { db, type Row } from "../../../../../packages/database/src/index.js";
import { ownedAgentFiles } from "./agent-files.js";
import type { Context } from "../../core.js";

export type Inspection = {
  version: 1; digest: string; width: number; height: number;
  rgb: number[]; brightness: number; contrast: number;
};

export async function inspectPixels(data: Buffer): Promise<Inspection> {
  const image = sharp(data, { limitInputPixels: 64000000, failOn: "error" }).rotate();
  const meta = await image.metadata();
  const swapped = (meta.orientation ?? 1) >= 5;
  const pixels = await image.flatten({ background: "#ffffff" }).resize(48,48,{fit:"fill"})
    .toColourspace("srgb").removeAlpha().raw().toBuffer();
  const rgb = [0,0,0];
  let sum = 0, square = 0;
  for (let i=0; i<pixels.length; i+=3) {
    const value = (pixels[i]*299 + pixels[i+1]*587 + pixels[i+2]*114)/1000;
    sum += value;
    square += value*value;
    for (let c=0;c<3;c++) rgb[c] += pixels[i+c];
  }
  const count = pixels.length/3;
  return {
    version: 1, digest: createHash("sha256").update(data).digest("hex"),
    width: swapped ? meta.height : meta.width, height: swapped ? meta.width : meta.height,
    brightness: Math.round(sum/count), contrast: Math.round(Math.sqrt(Math.max(0,square/count-(sum/count)**2))),
    rgb: rgb.map((channel) => Math.round(channel/count)),
  };
}

export function inspectWarnings(result: Inspection, source?: Inspection) {
  const warnings: string[] = [];
  if (result.contrast < 4) warnings.push("疑似纯色或空白");
  if (result.brightness < 24 || result.brightness > 244) warnings.push("整体亮度极端");
  if (Math.min(result.width,result.height) < 512) warnings.push("短边小于512像素");
  if (source?.digest === result.digest) warnings.push("输出与原图完全相同");
  if (source && source.rgb.some((v,i) => Math.abs(v-result.rgb[i]) > 55))
    warnings.push("整体色彩变化大，请对照服装主体");
  return warnings;
}

// Immutable, account-owned file IDs. Only small numeric measurements are cached.
// Never reuse a file or its measurements without rechecking ownership.
export function assetInspector(c: Context) {
  const inRun = new Map<string,Promise<Inspection>>();
  async function read(id: string) {
    const [meta] = await ownedAgentFiles(c,[id]);
    if (!meta.mime.startsWith("image/")) throw new Error("需要图片");
    const cached = meta.metadata?.teamInspection;
    if (cached?.version === 1 && cached.digest && cached.rgb?.length === 3) return cached as Inspection;
    const [source] = await ownedAgentFiles(c,[id],true);
    const result = await inspectPixels(Buffer.from(source.content));
    await db.$executeRawUnsafe(
      "UPDATE public.personal_assistant_files SET metadata=coalesce(metadata,'{}'::jsonb) || jsonb_build_object('teamInspection',$3::jsonb) WHERE user_id=$1::bigint AND id=$2::uuid",
      c.actor.id,id,JSON.stringify(result),
    ).catch(() => undefined);
    return result;
  }
  const inspect = (id: string) => {
    const entry = inRun.get(id) ?? read(id);
    inRun.set(id,entry);
    return entry;
  };
  return {
    inspect,
    async report(ids: string[]) {
      const files = await ownedAgentFiles(c,ids);
      const seen = new Map<string,string>();
      const lines = ["图片检查报告（整体色彩统计仅作筛查，不能证明商品原色一致）"];
      for (const file of files) {
        const item = await inspect(file.id);
        const duplicate = seen.get(item.digest);
        const flags = inspectWarnings(item);
        if (duplicate) flags.push("与 " + duplicate + " 重复");
        seen.set(item.digest,file.name);
        lines.push([file.name,item.width+"×"+item.height, file.size+" 字节",
          "平均 RGB " + item.rgb.join("/"), "亮度 " + item.brightness + "/255", flags.join("、") || "未见明显异常"].join(" · "));
      }
      return lines.join("\n");
    },
    async groups(ids: string[]) {
      const files = await ownedAgentFiles(c,ids);
      const groups: string[] = [];
      const labels = new Map<string,number>();
      for (const file of files) {
        const key = groupKey(file);
        labels.set(key,(labels.get(key) ?? 0)+1);
      }
      for (const file of files) {
        const item = await inspect(file.id);
        const shape = item.width > item.height*1.2 ? "横" : item.height > item.width*1.2 ? "竖" : "方";
        const name = groupKey(file);
        // Do not infer SKU from a camera sequence. Use a repeated filename prefix and broad image properties.
        const label = (labels.get(name) ?? 0)>1 ? name : "";
        const tone = item.brightness<75 ? "暗" : item.brightness>185 ? "亮" : "中";
        groups.push([label,shape,tone].join("-"));
      }
      return groups;
    },
  };
}
function groupKey(file: Row) {
  return file.name.replace(/\.[^.]+$/u,"").replace(/[-_ ](?:正面|背面|侧面|细节|主图|front|back|\d{1,3})$/iu,"").toLowerCase();
}
