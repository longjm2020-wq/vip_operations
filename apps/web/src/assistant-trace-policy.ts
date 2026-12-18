import type { AssistantTraceStep } from "../../../packages/contracts/src/personal-assistant.js";

export type LiveProgressSnapshot = {
  active: boolean;
  elapsedMs?: number;
  focus?: string;
  reasoning?: string;
  streamedText?: string;
  steps?: AssistantTraceStep[];
};

const ROUTINE_TRACE_TITLES = [
  "解析对话意图与上下文",
  "解析对话意图与工作台上下文",
  "解析对话意图与上传附件素材",
  "智能算力分级",
  "分析问题并推理生成回复",
  "订阅推理完成",
  "本轮使用备用通道",
];

/** 判断单个轨迹步骤是否属于关键步骤或实际执行步骤（而非例行常规起手步骤） */
export function isKeyOrExecutingTraceStep(step: AssistantTraceStep): boolean {
  if (step.kind === "tool" || step.kind === "key") return true;
  if (step.kind === "routine") return false;
  const title = step.title.trim();
  if (!title) return false;
  const isRoutine = ROUTINE_TRACE_TITLES.some(
    (prefix) => title === prefix || title.startsWith(`${prefix} `),
  );
  if (isRoutine) return false;
  return step.status === "in_progress" || step.status === "done";
}

/**
 * 判断实时推理期间是否应自动弹出步骤面板：
 * - 普通对话默认收起，仅常态显示底部流光状态胶囊；
 * - 仅当进入关键步骤（工具调用、深度规划、结果综合、推理摘要）或正在执行非例行步骤时才自动弹出面板。
 */
export function shouldAutoExpandLiveTrace(params: {
  remote: LiveProgressSnapshot | null;
  isPublicSearch?: boolean;
  isTaskDispatch?: boolean;
}): boolean {
  const { remote, isPublicSearch, isTaskDispatch } = params;
  if (remote?.reasoning?.trim()) return true;
  if (remote?.steps?.length) {
    return remote.steps.some(isKeyOrExecutingTraceStep);
  }
  return Boolean(isPublicSearch || isTaskDispatch);
}
