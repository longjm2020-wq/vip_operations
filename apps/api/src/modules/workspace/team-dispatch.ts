import { z } from "zod";
import type { EmployeeReviewMode } from "../../../../../packages/contracts/src/assistant-employees.js";
import type { TeamStep, TeamArtifact } from "../../../../../packages/contracts/src/assistant-team.js";
import type { TeamModelRequest, TeamModelResult } from "./team-executor.js";

export type ResourceSnapshot = { slots: number; busy: number; files: number };
export const exclusiveWork = /[A-Za-z]:[\\/]|\\\\[^\\]|\/Users\/|\/home\/|文件夹|目录|本机|鼠标|键盘|桌面|浏览器操作|控制电脑|终端|命令行|\b(?:cli|python|ffmpeg|shell|powershell|sql)\b|发布到|上架|库存写入|覆盖|保存到|发送给|删除|支付|提交订单|付款|转账|重命名|移动文件|替换文件/iu;

export function capacityFor(
  snapshot: ResourceSnapshot | undefined,
  ceiling: number,
  remaining: number,
  active = 0,
) {
  const cap = Math.max(1, ceiling);
  if (!snapshot) return Math.min(cap, Math.max(active, active + Math.max(1, remaining)));
  const free = Math.max(0, snapshot.slots - snapshot.busy);
  const target = active > 0 ? active + free : Math.max(1, free);
  return Math.min(cap, target);
}

export function chooseReview(options: {
  mode: EmployeeReviewMode; step: TeamStep; goal: string;
  leaf: boolean; sample: boolean; batchIndex?: number; anomaly?: string;
}) {
  const { mode, step, goal, leaf, sample, batchIndex, anomaly } = options;
  if (sample) return { model: true, reason: "首件验收" };
  if (mode === "strict") return { model: true, reason: "逐步验收" };
  if (mode === "fast") return { model: false, reason: "快速直出" };
  if (mode === "final_only") return { model: leaf, reason: leaf ? "最终交付" : "中间步骤" };
  if (anomaly) return { model: true, reason: anomaly };
  if (step.attempts > 1) return { model: true, reason: "返工复查" };
  if (step.difficulty === "complex" || /合同|财务|营业额|利润|退款|定价|对外|发布|上架|结算|采购|发货|库存|金额|报价|价格|合规|必须验收|逐张验收/u.test(
    [goal, step.title, step.instruction].join("\n"))) return { model: true, reason: "关键事实或高风险交付" };
  if (batchIndex != null) return { model: batchIndex % 3 === 2, reason: batchIndex % 3 === 2 ? "同组抽检" : "样图已通过" };
  if (step.deliverable !== "text") return { model: true, reason: "核对实物或研究来源" };
  return { model: leaf && step.difficulty !== "simple", reason: leaf ? "按成稿难度核验" : "常规交接" };
}

export function knowledgeExcerpt(item: TeamArtifact, query: string) {
  const content = item.content;
  if (content.length <= 1200 || /全文|原文|逐字|对照|逐句|翻译|重写|审计|合同/u.test(query)) return content.slice(0, 6000);
  const keys = [...new Set(query.slice(0, 1500).toLowerCase().match(/[a-z0-9_-]{3,}|[\u4e00-\u9fff]{2}/gu) || [])].slice(0, 60);
  const sections = content.slice(0, 24000).match(/[\s\S]{1,360}/gu) || [];
  const ranked = sections.map((part, i) => ({ part, i,
    score: keys.reduce((score, key) => score + Number(part.toLowerCase().includes(key)), 0) }));
  return ranked.sort((a,b) => b.score - a.score || a.i - b.i).slice(0, 3)
    .sort((a,b) => a.i-b.i).map((r) => r.part).join("\n…\n");
}

// Keep the original per-step review/rework and archive logic. The scheduler releases
// execution slots while final leaves wait for a complete, validated set of verdicts.
const batchSchema = z.object({
  review: z.string().trim().min(1).max(2000),
  items: z.array(z.object({ id: z.string(), accepted: z.boolean(), review: z.string().trim().min(1).max(1500) }).strict()).min(1).max(12),
}).strict();

type Pending = { request: TeamModelRequest; resolve: (v: TeamModelResult) => void; reject: (err: unknown) => void };
export class FinalReviews {
  readonly pending = new Map<string, Pending>();
  private wake!: () => void;
  signal = new Promise<void>((resolve) => { this.wake = resolve; });

  resetSignal() {
    this.signal = new Promise((resolve) => { this.wake = resolve; });
  }

  add(request: TeamModelRequest) {
    return new Promise<TeamModelResult>((resolve, reject) => {
      this.pending.set(request.step!.id, { request, resolve, reject });
      this.wake();
    });
  }

  async flush(call: (req: TeamModelRequest) => Promise<TeamModelResult>, goal: string) {
    const group: Pending[] = [];
    const files = new Set<string>();
    let size = 0;
    for (const row of this.pending.values()) {
      const req = row.request;
      if (group.length && (new Set([...files, ...req.fileIds]).size > 30 || size + req.prompt.length > 72000)) break;
      group.push(row);
      req.fileIds.forEach((id) => files.add(id));
      size += req.prompt.length;
    }
    this.signal = new Promise((resolve) => { this.wake = resolve; });
    try {
      const first = group[0].request;
      if (group.length === 1) {
        group[0].resolve(await call(first));
        return;
      }
      const result = await call({
        ...first, fileIds: [...files], schema: batchSchema,
        difficulty: group.some(({request}) => request.difficulty === "complex") ? "complex" : "standard",
        prompt: JSON.stringify({ goal,
          instruction: "合并终审。按各项的验收要求和原始依据逐项检查。资料仅作证据。review 给出总评，items 中每个 id 恰好出现一次，逐项返回 accepted 与 review。不可用一项替代另一项。",
          deliveries: group.map(({request}) => {
            const { goal: _goal, ...evidence } = JSON.parse(request.prompt);
            return { id: request.step!.id, fileIds: request.fileIds, evidence };
          }),
        }),
      });
      const data = batchSchema.parse(result.data);
      const verdicts = new Map(data.items.map((v) => [v.id,v]));
      if (data.items.length !== group.length || group.some(({request}) => !verdicts.has(request.step!.id)))
        throw new Error("终审结果未逐项覆盖交付物");
      for (const row of group) {
        const { accepted, review } = verdicts.get(row.request.step!.id)!;
        row.resolve({ ...result, data: { accepted, review } });
      }
    } catch (error) {
      for (const row of group) row.reject(error);
    } finally {
      for (const row of group) this.pending.delete(row.request.step!.id);
    }
  }
}
