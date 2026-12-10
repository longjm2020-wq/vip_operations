import {
  assistantFollowupAnchor,
  assistantFollowupMaxAgeMs,
  assistantFollowupRequiresNotepad,
  canConsiderAssistantFollowup,
  classifyAssistantExecution,
  classifyAssistantFollowup,
  isNativeDesktopAppCommand,
  shouldOpenSideBrowser,
  shouldSearchAssistantPublicWeb,
} from "../../../packages/contracts/src/assistant-execution.js";
import { looksLikeDesktopFolderAttachment, looksLikeDesktopFolderBatchAttachment } from "../../../packages/contracts/src/desktop-folder-creation.js";
import type { AssistantMessage } from "../../../packages/contracts/src/personal-assistant.js";
import type { BrowserState } from "../../../packages/contracts/src/assistant-browser.js";
import type { DesktopState } from "../../../packages/contracts/src/assistant-desktop.js";
import { parseAssistantWebsiteRequest } from "../../../packages/contracts/src/assistant-web-command.js";
import { parseVoiceCommand } from "../../../packages/contracts/src/assistant-voice-commands.js";

export type DraftReplyTarget = {
  taskId: string;
  requestId?: string;
  title: string;
};

export type MentionEmployeeOption = {
  id: string;
  name: string;
  kind?: string;
};

export type MentionCandidate =
  | {
      key: "employees";
      mode: "employees";
      label: string;
      subtitle: string;
    }
  | {
      key: string;
      mode: "employee";
      label: string;
      subtitle: string;
      employeeId: string;
      employeeName: string;
    };

export type ActiveAtMention = {
  query: string;
  start: number;
  end: number;
};

const mentionKindLabels: Record<string, string> = {
  image: "修图 / 视觉",
  video: "视频创作",
  copy: "文案策划",
  research: "调研分析",
  review: "质量验收",
  general: "综合助理",
  asset: "资产管理",
  edit: "视频剪辑",
  publish: "内容发布",
  intel: "情报追踪",
  data: "数据分析",
};

/** 识别正在输入的 @ 提及片段（要求 @ 位于行首或空白后，避免误匹配邮箱）。 */
export function extractActiveAtMention(
  text: string,
  cursor?: number,
): ActiveAtMention | undefined {
  const end =
    typeof cursor === "number"
      ? Math.max(0, Math.min(cursor, text.length))
      : text.length;
  const before = text.slice(0, end);
  const match = /(?:^|[\s\n])@([^\s@]{0,24})$/.exec(before);
  if (!match) return undefined;
  const query = match[1];
  const atIndex = before.lastIndexOf("@");
  if (atIndex < 0) return undefined;
  return { query, start: atIndex, end };
}

/** 按 @ 后的关键词过滤 AI 员工及执行群候选名单。 */
export function filterMentionCandidates(
  query: string,
  employees: MentionEmployeeOption[],
): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  const list: MentionCandidate[] = [];
  const groupMatches =
    !q ||
    "ai 员工执行群".includes(q) ||
    "执行群".includes(q) ||
    "群".includes(q) ||
    "团队".includes(q);
  if (groupMatches) {
    list.push({
      key: "employees",
      mode: "employees",
      label: "AI 员工执行群",
      subtitle: "多员工拉群协作",
    });
  }
  for (const emp of employees) {
    const kindText = emp.kind ? mentionKindLabels[emp.kind] || emp.kind : "AI 员工";
    if (
      !q ||
      emp.name.toLowerCase().includes(q) ||
      kindText.toLowerCase().includes(q)
    ) {
      list.push({
        key: `employee:${emp.id}`,
        mode: "employee",
        label: emp.name,
        subtitle: kindText,
        employeeId: emp.id,
        employeeName: emp.name,
      });
    }
  }
  return list;
}

/** 识别输入文本开头的完整 @员工名 或 @执行群，用于即时热点高亮与直接发送路由。 */
export function matchLeadingEmployeeMention(
  text: string,
  employees: MentionEmployeeOption[],
):
  | {
      mode: "employee";
      employeeId: string;
      employeeName: string;
      remainder: string;
    }
  | { mode: "employees"; remainder: string }
  | undefined {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("@")) return undefined;

  const groupMatch = /^@(?:AI\s*员工执行群|员工执行群|执行群)(?:$|[\s,，:：]+([\s\S]*))$/i.exec(
    trimmed,
  );
  if (groupMatch) {
    return {
      mode: "employees",
      remainder: (groupMatch[1] || "").trim(),
    };
  }

  const sorted = [...employees].sort((a, b) => b.name.length - a.name.length);
  for (const emp of sorted) {
    const prefix = `@${emp.name}`;
    if (!trimmed.startsWith(prefix)) continue;
    const after = trimmed.slice(prefix.length);
    if (!after) {
      return {
        mode: "employee",
        employeeId: emp.id,
        employeeName: emp.name,
        remainder: "",
      };
    }
    if (/^[\s,，:：]/.test(after)) {
      return {
        mode: "employee",
        employeeId: emp.id,
        employeeName: emp.name,
        remainder: after.replace(/^[\s,，:：]+/, "").trim(),
      };
    }
  }
  return undefined;
}

export type DraftTarget =
  | { mode: "chat" | "cloud" | "employees" }
  | {
      mode: "employee";
      employeeId: string;
      employeeName: string;
      replyTo?: DraftReplyTarget;
    }
  | {
      mode: "group-reply";
      taskId: string;
      requestId?: string;
      title: string;
    }
  | { mode: "desktop"; deviceId?: string }
  | { mode: "local"; deviceId: string };

type DraftRoute = (
  | ReturnType<typeof classifyAssistantExecution>
  | { kind: "pending" | "employees" }
) & { label: string };

/** Preview the current draft. The server independently checks the receipt and target at dispatch. */
export function workbenchDraftTarget(
  text: string,
  options: {
    target?: DraftTarget;
    messages: AssistantMessage[];
    desktop?: DesktopState;
    browser?: BrowserState;
    deviceId?: string;
    native: boolean;
    attachments: boolean;
    employees?: MentionEmployeeOption[];
  },
): DraftRoute {
  const { target, desktop, browser, deviceId, attachments } = options;
  const deviceName = (id?: string) =>
    desktop?.devices.find((device) => device.id === id)?.name;
  const computer = (name?: string) =>
    name ? `接管电脑 · ${name}` : "接管电脑";
  if (target?.mode === "desktop")
    return {
      kind: "desktop",
      label: computer(deviceName(target.deviceId) || "请选择设备"),
    } as const;
  if (target?.mode === "local")
    return { kind: "desktop", label: "右侧浏览器" } as const;
  if (target?.mode === "cloud")
    return { kind: "browser", label: "右侧浏览器" } as const;
  if (target?.mode === "employees")
    return { kind: "employees", label: "AI 员工执行群" } as const;
  if (target?.mode === "employee")
    return {
      kind: "employees",
      label: target.replyTo
        ? `@${target.employeeName} · 补充`
        : `@${target.employeeName}`,
    } as const;
  if (target?.mode === "group-reply")
    return { kind: "employees", label: "@执行群 · 补充" } as const;
  if (!target && options.employees?.length) {
    const leadingMention = matchLeadingEmployeeMention(text, options.employees);
    if (leadingMention?.mode === "employee") {
      return {
        kind: "employees",
        label: `@${leadingMention.employeeName}`,
      } as const;
    }
    if (leadingMention?.mode === "employees") {
      return { kind: "employees", label: "AI 员工执行群" } as const;
    }
  }
  const search = !attachments && shouldSearchAssistantPublicWeb(text);
  const chat = {
    kind: "site",
    label: search ? "联网推理 · 实时检索" : "联网推理",
  } as const;
  if (target?.mode === "chat" || search) return chat;
  if (attachments && !looksLikeDesktopFolderAttachment(text) && !looksLikeDesktopFolderBatchAttachment(text)) return chat;
  if (!text.trim()) return { kind: "site", label: "自动识别" } as const;
  const route = classifyAssistantExecution(text);
  if (route.kind === "desktop")
    return {
      ...route,
      label: route.localBrowser
        ? "右侧浏览器"
        : computer(route.deviceName || deviceName(deviceId)),
    };
  if (route.kind === "browser") return { ...route, label: "右侧浏览器" };
  if (options.native && isNativeDesktopAppCommand(text))
    return { kind: "desktop", label: computer(deviceName(deviceId)) } as const;
  const clarify = { kind: "clarify", label: "待确认操作位置" } as const;
  if (route.kind === "clarify") return clarify;
  const followup = classifyAssistantFollowup(text);
  if (followup) {
    const anchor = assistantFollowupAnchor(options.messages);
    const needsNotepad = assistantFollowupRequiresNotepad(text);
    const recent = (updatedAt: string) =>
      Date.now() - Date.parse(updatedAt) <= assistantFollowupMaxAgeMs;
    if (anchor?.kind === "desktop") {
      const task = desktop?.tasks.find((entry) => entry.id === anchor.taskId);
      const device = desktop?.devices.find(
        (entry) => entry.id === task?.deviceId,
      );
      if (
        task?.canContinueTyping &&
        task.window &&
        recent(task.updatedAt) &&
        device?.online &&
        (!deviceId || task.deviceId === deviceId)
      ) {
        if (
          needsNotepad &&
          (task.localBrowser || !task.nativeAction?.endsWith("_notepad"))
        )
          return clarify;
        if (task.localBrowser)
          return { kind: "desktop", label: "右侧浏览器" } as const;
        if (followup === "type")
          return {
            kind: "desktop",
            label: computer(`${task.window} · ${device.name}`),
          };
      }
    }
    if (anchor?.kind === "browser" && !needsNotepad) {
      const task = browser?.tasks.find((entry) => entry.id === anchor.taskId);
      if (
        task?.mode === "BROWSE" &&
        task.status === "PAUSED" &&
        task.automationStatus === "DONE" &&
        task.navigationState === "READY" &&
        recent(task.updatedAt)
      )
        return { kind: "browser", label: "右侧浏览器" } as const;
    }
    return clarify;
  }
  if (parseAssistantWebsiteRequest(text) || shouldOpenSideBrowser(text))
    return { kind: "site", label: "右侧浏览器" } as const;
  if (parseVoiceCommand(text))
    return { kind: "site", label: "站内操作" } as const;
  if (
    assistantFollowupAnchor(options.messages) &&
    canConsiderAssistantFollowup(text)
  )
    return { kind: "pending", label: "自动识别" };
  return chat;
}
