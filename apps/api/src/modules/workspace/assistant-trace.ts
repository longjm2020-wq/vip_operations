import { assistantPublicText } from "../../../../../packages/contracts/src/ai-presentation.js";
import type {
  AssistantExecutionTrace,
  AssistantTraceStep,
} from "../../../../../packages/contracts/src/personal-assistant.js";
import type { Row } from "../../../../../packages/database/src/index.js";

export type LiveAssistantProgress = {
  active: boolean;
  startedAt?: string;
  elapsedMs?: number;
  focus?: string;
  reasoning?: string;
  steps?: AssistantTraceStep[];
};

type ActiveEntry = {
  startedAtMs: number;
  focus: string;
  reasoning: string;
  steps: AssistantTraceStep[];
};

const activeTraces = new Map<string, ActiveEntry>();

const TOOL_LABELS: Record<string, string> = {
  query_compass_analytics: "查询经营分析销售与趋势数据",
  query_jushuitan_inventory: "查询聚水潭库存快照",
  query_projects: "核查项目协作列表与进度",
  query_project_detail: "读取项目详情与协作记录",
  query_assistant_activity: "读取近期任务与日程反馈",
  query_activity: "读取近期任务与日程反馈",
  prepare_sync: "准备数据同步确认卡片",
  create_employee_task_group: "自动组建 AI 员工任务执行群",
  search_web: "联网检索 GitHub 与公开网页",
  search_long_term_memory: "检索个人长久记忆库、知识库与历史对话",
  save_long_term_memory: "写入个人长久记忆库",
  propose_memory: "整理个人工作偏好记忆草稿",
  create_document: "提交办公文档生成任务",
  generate_image: "提交画面生成任务",
  edit_video: "提交视频剪辑处理任务",
  generate_video: "提交视频生成任务",
};

/** 将内部工具函数名转换为对用户友好的中文步骤名称 */
export function assistantToolStepTitle(toolName: string): string {
  return TOOL_LABELS[toolName] || "执行工作台业务工具查询";
}

function redactTraceText(value: string): string {
  return assistantPublicText(value)
    .replace(
      /(?:google|anthropic|openai|deepseek):[\w.@-]+/gi,
      "智能服务",
    )
    .replace(/\bRunware\b/gi, "智能服务");
}

/** 对外输出的推理轨迹统一执行公开文本脱敏，屏蔽内部模型标识与网关地址 */
export function sanitizeExecutionTrace(
  trace: AssistantExecutionTrace,
): AssistantExecutionTrace {
  const reasoning = trace.reasoning
    ? redactTraceText(trace.reasoning).trim().slice(0, 1000)
    : "";
  return {
    summary: redactTraceText(trace.summary).trim() || "已完成推理与执行",
    ...(trace.focus ? { focus: redactTraceText(trace.focus).trim() } : {}),
    durationMs: Math.max(0, Math.round(trace.durationMs)),
    ...(reasoning ? { reasoning } : {}),
    steps: trace.steps.slice(0, 12).map((step) => ({
      title: redactTraceText(step.title).trim(),
      ...(step.detail
        ? { detail: redactTraceText(step.detail).trim().slice(0, 200) }
        : {}),
      status: step.status,
      ...(typeof step.durationMs === "number"
        ? { durationMs: Math.max(0, Math.round(step.durationMs)) }
        : {}),
    })),
  };
}

/** 提取上游模型响应中已附带的公开思考文本（不暴露 reasoning_details 内部上下文块） */
export function extractModelReasoning(message: Row | undefined): string {
  if (!message || typeof message !== "object") return "";
  const raw =
    typeof message.reasoning_content === "string" && message.reasoning_content.trim()
      ? message.reasoning_content.trim()
      : typeof message.reasoning === "string" && message.reasoning.trim()
        ? message.reasoning.trim()
        : "";
  if (!raw) return "";
  return redactTraceText(raw).trim().slice(0, 800);
}

/** 初始化或覆盖某位用户当前对话轮次的实时执行进度 */
export function setLiveAssistantProgress(
  userId: string,
  state: {
    startedAtMs: number;
    focus: string;
    reasoning?: string;
    steps: AssistantTraceStep[];
  },
) {
  if (activeTraces.size >= 200 && !activeTraces.has(userId)) {
    const oldest = activeTraces.keys().next().value;
    if (oldest !== undefined) activeTraces.delete(oldest);
  }
  activeTraces.set(userId, {
    startedAtMs: state.startedAtMs,
    focus: assistantPublicText(state.focus).trim(),
    reasoning: state.reasoning
      ? assistantPublicText(state.reasoning).trim().slice(0, 900)
      : "",
    steps: state.steps.map((s) => ({ ...s })),
  });
}

/** 清理某位用户已结束的实时进度 */
export function clearLiveAssistantProgress(userId: string) {
  activeTraces.delete(userId);
}

/** 读取某位用户当前正在执行的实时推理步骤进度 */
export function readLiveAssistantProgress(userId: string): LiveAssistantProgress {
  const entry = activeTraces.get(userId);
  if (!entry) return { active: false };
  // 超过 3 分钟未结束视为已过期自动回收
  if (Date.now() - entry.startedAtMs > 180_000) {
    activeTraces.delete(userId);
    return { active: false };
  }
  return {
    active: true,
    startedAt: new Date(entry.startedAtMs).toISOString(),
    elapsedMs: Math.max(0, Date.now() - entry.startedAtMs),
    focus: entry.focus,
    ...(entry.reasoning ? { reasoning: entry.reasoning } : {}),
    steps: entry.steps.map((s) => ({
      title: assistantPublicText(s.title).trim(),
      ...(s.detail ? { detail: assistantPublicText(s.detail).trim() } : {}),
      status: s.status,
      ...(typeof s.durationMs === "number" ? { durationMs: s.durationMs } : {}),
    })),
  };
}
