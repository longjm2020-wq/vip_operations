import { z } from "zod";
import { localSilentDataParamsSchema } from "./desktop-local-script.js";

export * from "./workspace-cli-registry.js";

export const workCommands = [
  ["employee list", "员工与接单状态", "员工", ""],
  ["task list", "任务队列", "任务", ""],
  ["task show", "任务详情和交付", "任务", "任务 ID"],
  ["task watch", "跟踪任务进度", "任务", "任务 ID"],
  ["goal list", "目标列表", "目标", ""],
  ["goal deliveries", "目标交付", "目标", "目标 ID"],
  ["knowledge search", "搜索知识库", "知识", "关键词"],
  ["knowledge show", "阅读笔记", "知识", "笔记 ID"],
  ["files inventory", "目录盘点与查重", "本机", ""],
  ["table merge", "合并 CSV / Excel", "本机", ""],
  ["files rename-copy", "复制并批量改名", "本机", "文件名前缀"],
  ["docs extract", "汇总文档正文", "本机", ""],
  ["video polish", "本机 GPU 视频精修与精剪", "本机", ""],
  ["desktop status", "桌面副驾状态与能力", "本机", ""],
  ["desktop guide", "屏幕画圈引导教学", "本机", "引导目标"],
  ["desktop run", "派发桌面副驾任务", "本机", "桌面指令"],
] as const;
export type WorkCommand = (typeof workCommands)[number][0];
export const batchCommands = {
  "files inventory": "folder_inventory",
  "table merge": "table_clean_merge",
  "files rename-copy": "batch_rename",
  "docs extract": "doc_extract_merge",
} as const;
export const batchRequest = z
  .object({
    command: z.enum([
      "files inventory",
      "table merge",
      "files rename-copy",
      "docs extract",
      "video polish",
    ]),
    deviceId: z.string().uuid(),
    requestId: z.string().uuid(),
    recursive: z.boolean().default(false),
    prefix: z
      .string()
      .trim()
      .max(40)
      .regex(/^[^<>:"/\\|?*\x00-\x1f]*$/)
      .default(""),
    dedupe: localSilentDataParamsSchema.shape.dedupeByColumns,
    group: localSilentDataParamsSchema.shape.groupByColumn,
    sum: localSilentDataParamsSchema.shape.sumColumns,
    maxSummaryChars: localSilentDataParamsSchema.shape.maxSummaryChars.default(2000),
  })
  .strict()
  .refine(
    (v) => v.command !== "files rename-copy" || !!v.prefix,
    "请填写文件名前缀",
  );

/** 提取命令行对应的规范已登记命令键，供界面区分参数编辑与命令切换。 */
export function workCommandKey(raw: string): WorkCommand | null {
  const parts = raw
    .trim()
    .replace(/^xuti\s+/i, "")
    .split(/\s+/);
  if (parts.length < 2 || !parts[0] || !parts[1]) return null;
  const candidate = parts[0] + " " + parts[1];
  const matched = workCommands.find(([cmd]) => cmd === candidate);
  return matched ? matched[0] : null;
}
export function parseWorkCommand(raw: string) {
  if (/[\r\n\0]/.test(raw)) throw Error("一次只能运行一条命令");
  const [noun, verb, ...args] = raw
    .trim()
    .replace(/^xuti\s+/i, "")
    .split(/\s+/);
  const item = workCommands.find(([cmd]) => cmd === noun + " " + verb);
  if (!item) throw Error("未登记的命令，请从命令库选择");
  const [command, title, category, hint] = item;
  const arg = args.join(" ").replace(/^"(.+)"$/, "$1");
  if (hint && !arg) throw Error("请填写" + hint);
  if (!hint && arg) throw Error("此命令无需附加参数");
  if (hint.endsWith(" ID") && !z.string().uuid().safeParse(arg).success)
    throw Error("请使用列表中的完整 " + hint);
  if (command === "knowledge search" && arg.length > 200)
    throw Error("关键词最多 200 字");
  const paths: Partial<Record<WorkCommand, string>> = {
    "employee list": "employees",
    "task list": "employees/tasks",
    "task show": "employees/tasks/" + arg,
    "task watch": "employees/tasks/" + arg,
    "goal list": "employees/goals",
    "goal deliveries": "employees/goals/" + arg + "/deliveries",
    "knowledge search": "knowledge?q=" + encodeURIComponent(arg),
    "knowledge show": "knowledge/" + arg,
    "desktop status": "desktop",
    "desktop guide": "desktop",
    "desktop run": "desktop",
  };
  const cloudDirect =
    command === "desktop status" ||
    command === "desktop guide" ||
    command === "desktop run";
  return { command, title, category, arg, path: paths[command], cloudDirect };
}
export function watchComplete(status: string) {
  return ["DONE", "NEEDS_USER", "FAILED", "CANCELED"].includes(status);
}

/** 开箱即用的快捷命令流水线模板（仅组合已登记的安全白名单命令）。 */
export interface PresetCliPipelineTemplate {
  id: string;
  title: string;
  summary: string;
  requiresLocalDir: boolean;
  steps: readonly { command: WorkCommand; label: string }[];
}

export const presetCliPipelines: readonly PresetCliPipelineTemplate[] = [
  {
    id: "daily_ops_inspection",
    title: "每日运营全局巡检",
    summary: "免本机目录，一键按序拉取员工接单状态、任务队列与目标清单并汇总为单份快照 JSON",
    requiresLocalDir: false,
    steps: [
      { command: "employee list", label: "盘点 AI 员工接单状态" },
      { command: "task list", label: "拉取任务队列与卡点" },
      { command: "goal list", label: "核对进行中目标列表" },
    ],
  },
  {
    id: "local_media_inventory_rename",
    title: "本机素材盘点 + 批量规范命名副本",
    summary: "仅写入独立副本子目录、原件零改动（需在下方选中已授权常驻目录后顺序执行）",
    requiresLocalDir: true,
    steps: [
      { command: "files inventory", label: "目录盘点与查重" },
      { command: "files rename-copy", label: "复制并批量添加前缀" },
    ],
  },
  {
    id: "local_table_docs_summary",
    title: "本机数据表汇总 + 文档正文提取",
    summary: "自动合并 CSV/Excel 并提取目录内文档正文摘要（建议提前授权常驻目录免重复弹窗）",
    requiresLocalDir: true,
    steps: [
      { command: "table merge", label: "合并表格与去重求和" },
      { command: "docs extract", label: "提取并汇总文档正文" },
    ],
  },
] as const;
