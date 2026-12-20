/**
 * 一键商业产线工作流模板（Phase 2-D）：
 * 融合「工作区目录授权」与「AI 员工多 Agent 并行协作」，
 * 让运营人员无需编写复杂指令即可一键发起新品上新、商业精修质检与短视频矩阵量产。
 */
import { z } from "zod";
import { isValidLocalWindowsDir } from "../../../../../packages/contracts/src/desktop-local-script.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";
import { createDispatchedEmployeeTaskGroup } from "./assistant-employees.js";

export type CommercialPipelineId =
  | "new_arrival_full"
  | "retouch_and_qa"
  | "video_matrix_batch";

export interface CommercialPipelineSpec {
  id: CommercialPipelineId;
  title: string;
  tagline: string;
  requiresLocalDir: boolean;
  deliverables: string[];
  recommendedRoles: string[];
  efficiencyHint: string;
}

export const commercialPipelineRegistry: readonly CommercialPipelineSpec[] = [
  {
    id: "new_arrival_full",
    title: "新品上新全套资产",
    tagline: "输入款号或素材目录，多员工并行产出修图、详情策划与投流脚本",
    requiresLocalDir: false,
    deliverables: [
      "商业精修主图与渠道规格图",
      "电商详情页结构化卖点文案与参数表",
      "3 条差异化短视频分镜与口播台词",
    ],
    recommendedRoles: ["修图师", "文案师", "视频师", "质检员"],
    efficiencyHint: "预计提速 3~4 倍",
  },
  {
    id: "retouch_and_qa",
    title: "商业批量精修与质检",
    tagline: "基于本机目录三引擎批量精修（支持 RAW/TIFF 与纹理防改款护栏）",
    requiresLocalDir: true,
    deliverables: [
      "渠道标准规格精修图（保留原片）",
      "原片 vs 精修左右对比验收图",
      "色差 ΔE 与构图质检报告",
    ],
    recommendedRoles: ["修图师", "质检员"],
    efficiencyHint: "本机 GPU 零费用",
  },
  {
    id: "video_matrix_batch",
    title: "爆款短视频矩阵量产",
    tagline: "侦察本机素材后方案驱动混剪 1080P 成片，并同步输出剪映草稿",
    requiresLocalDir: true,
    deliverables: [
      "多条 1080P 差异化混剪成片",
      "智能短句字幕、转场与 BPM 卡点配乐",
      "剪映专业版可编辑草稿目录",
    ],
    recommendedRoles: ["视频师", "剪辑师", "质检员"],
    efficiencyHint: "硬件编码加速",
  },
];

const CHANNEL_LABELS: Record<string, string> = {
  taobao: "淘宝/天猫（详情 750px，主图 800×800）",
  vipshop: "唯品会（详情 790px，主图 3:4）",
  douyin: "抖音电商（竖屏 9:16 1080P）",
  xiaohongshu: "小红书（3:4 高清图文 1242×1656）",
};

const launchSchema = z
  .object({
    pipelineId: z.enum(["new_arrival_full", "retouch_and_qa", "video_matrix_batch"]),
    styleNo: z.string().trim().max(80).optional(),
    localDir: z.string().trim().max(400).optional(),
    channelPreset: z
      .enum(["taobao", "vipshop", "douyin", "xiaohongshu"])
      .default("taobao"),
    outputs: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
    note: z.string().trim().max(600).optional(),
  })
  .strict();

/** 校验并一键启动指定商业产线（自动建群并交由 AI 员工并行推进） */
export async function launchCommercialPipeline(c: Context, rawInput: unknown) {
  requireAssistant(c);
  const input = parse(launchSchema, rawInput);
  const spec = commercialPipelineRegistry.find((p) => p.id === input.pipelineId);
  if (!spec) fail("NOT_FOUND", "未找到指定商业产线模板", 404);

  const localDir = input.localDir?.trim() || "";
  if (spec.requiresLocalDir && !localDir) {
    fail("LOCAL_DIR_REQUIRED", "该产线需要指定已授权的本机 Windows 素材目录", 400);
  }
  if (localDir && !isValidLocalWindowsDir(localDir)) {
    fail("LOCAL_DIR_INVALID", "本机目录路径格式无效，请选择已授权的 Windows 文件夹", 400);
  }

  const channelLabel = CHANNEL_LABELS[input.channelPreset] || CHANNEL_LABELS.taobao;
  const outputLines = (input.outputs.length ? input.outputs : spec.deliverables)
    .map((item, idx) => `${idx + 1}. ${item}`)
    .join("\n");

  const goalParts = [
    `【一键商业产线】${spec.title}`,
    input.styleNo ? `目标款号：${input.styleNo}` : "",
    localDir ? `本机授权素材目录：${localDir}` : "",
    `目标投放渠道规范：${channelLabel}`,
    `交付清单：\n${outputLines}`,
    input.pipelineId === "retouch_and_qa"
      ? "执行要求：调用本机修图脚本（开启纹理防改款护栏 preserveTextureGuard 与前后对比图），完成后整理色差 ΔE 与待人工复核清单；严禁覆盖原始文件。"
      : input.pipelineId === "video_matrix_batch"
        ? "执行要求：先以 probe_only 侦察目录内真实素材清单，再制定方案并调用 plan_driven 输出 1080P 差异化混剪成片及剪映草稿目录；汇总每条成片亮点与本地路径。"
        : "执行要求：请按岗位分工并行推进（如指定款号请优先查询商品档案与罗盘数据），涉及本机素材目录时直接调用本机脚本后台无窗处理，最后经质检员汇总验收清单。",
    input.note ? `补充要求：${input.note}` : "",
  ].filter(Boolean);

  const groupName = input.styleNo
    ? `${input.styleNo} · ${spec.title}`.slice(0, 20)
    : spec.title.slice(0, 20);

  const task = await createDispatchedEmployeeTaskGroup(c, {
    goal: goalParts.join("\n"),
    groupName,
  });

  return {
    taskId: task.id,
    groupName: task.groupName || groupName,
    status: task.status,
    pipelineId: spec.id,
    pipelineTitle: spec.title,
    deliverables: input.outputs.length ? input.outputs : spec.deliverables,
  };
}
