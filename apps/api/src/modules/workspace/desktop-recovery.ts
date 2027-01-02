import type {
  DesktopAction,
  DesktopSomElement,
} from "../../../../../packages/contracts/src/assistant-desktop.js";
import { hash } from "../../core.js";

// Persist only comparison keys alongside the existing, bounded command journal.
// Never retain an image, control text or a second copy of the user's input.
export type ObservationRecord = {
  scope: string;
  frame: string;
  effects: string[];
  similar?: boolean;
  reason?: "duplicate" | "loading";
};
type Receipt = {
  step: number;
  result: string;
  action: string;
  observation?: ObservationRecord;
};
type Context = {
  taskId: string;
  step: number;
  windowId: string;
  application: string;
  startedAt?: Date | string;
  steeringAt?: string;
  frameChanged?: boolean;
  frameHash?: string;
  history: Receipt[];
};
const loadingOnly =
  /^(?:当前)?(?:窗口|页面|应用|程序|界面|内容|列表|搜索结果|数据)?(?:正在|仍在|尚在)?(?:加载中?|启动中|刷新中|搜索中|未加载完成)(?:[，,。]?请稍候|[，,。]?请稍等)?[。.…]*$/u;

function effectKeys(
  action: DesktopAction,
  elements: DesktopSomElement[],
  scope: string,
) {
  const key = (...parts: unknown[]) => hash(JSON.stringify([scope, ...parts]));
  const buttonKey = (el: DesktopSomElement, button: string) =>
    key("element", el.role, el.name, el.x, el.y, button);
  const steps = action.kind === "batch" ? action.steps : [action];
  return steps.flatMap((step) => {
    switch (step.kind) {
      case "click_element": {
        const el = elements.find((e) => e.id === step.elementId);
        return el
          ? [
              buttonKey(el, step.button),
              key(
                "point",
                Math.round(el.x + el.w / 2),
                Math.round(el.y + el.h / 2),
                step.button,
              ),
            ]
          : [key("elementId", step.elementId, step.button)];
      }
      case "click": {
        const matches = elements.filter(
          (el) =>
            step.x >= el.x &&
            step.x < el.x + el.w &&
            step.y >= el.y &&
            step.y < el.y + el.h,
        );
        return [
          key("point", step.x, step.y, step.button),
          ...(matches.length === 1 ? [buttonKey(matches[0], step.button)] : []),
        ];
      }
      case "type":
      case "type_element":
        return [
          key("type", step.text),
          ...(step.kind === "type_element" && step.submit
            ? [key("enter")]
            : []),
        ];
      case "key":
        return step.key === "ENTER" ? [key("enter")] : [];
      case "launch_app":
        return [key("launch", step.app)];
      default:
        return [];
    }
  });
}

// The Windows frame comparison is coarse. It may suppress or delay input,
// but can never authorize a new input, confirm a task or dismiss a dialog.
export function desktopRecovery(context: Context) {
  if (
    !context.windowId ||
    !context.frameHash ||
    !/^[0-9a-f]{16}$/i.test(context.frameHash)
  )
    return;
  const scope = hash(
    JSON.stringify([
      context.taskId,
      context.windowId,
      context.application,
      context.startedAt,
      context.steeringAt,
    ]),
  );
  const frame = hash(scope + context.frameHash.toLowerCase());
  let waits = 0,
    duplicateWaits = 0;
  let previous: ObservationRecord | undefined;
  let unchanged = true;
  let nextFrame = frame;
  let similar = context.frameChanged === false;
  for (
    let i = context.history.length - 1, step = context.step;
    i >= 0;
    i--, step--
  ) {
    const row = context.history[i];
    const obs = row.observation;
    if (row.step !== step || row.result !== "ok" || obs?.scope !== scope) break;
    // Also honor the native low-difference signal (e.g. a blinking caret).
    unchanged &&= obs.frame === nextFrame || similar;
    nextFrame = obs.frame;
    similar = obs.similar === true;
    if (row.action !== "wait") {
      if (unchanged) previous = obs;
      break;
    }
    waits++;
    if (unchanged && obs.reason === "duplicate") duplicateWaits++;
  }
  const hint = duplicateWaits
    ? "同窗口画面未变化，已拦截重复输入。重新识别当前控件与结果，改用不同的可验证路径，不要再次提交相同输入或点击。"
    : waits
      ? "已等待" +
        waits +
        "次。重新核对加载状态、搜索结果和遮挡。已就绪则继续原任务；只可关闭明确可跳过的普通提示，不确定或涉及授权时交由用户处理。"
      : previous?.effects.length
        ? "上一动作已有执行回执，但画面指纹未变。核对控件、焦点和实际结果，不要盲目重试。"
        : undefined;
  function review(action: DesktopAction, elements: DesktopSomElement[]) {
    const effects = effectKeys(action, elements, scope);
    const observation: ObservationRecord = {
      scope,
      frame,
      effects,
      similar: context.frameChanged === false,
    };
    const duplicate = effects.some((k) => previous?.effects.includes(k));
    const loading =
      action.kind === "handoff" && loadingOnly.test(action.description.trim());
    if (!duplicate && !loading && action.kind !== "wait")
      return { action, observation };
    if (waits >= 3 || (duplicate && duplicateWaits >= 2)) {
      const paused: DesktopAction = {
        kind: "handoff",
        description: duplicate
          ? "重复操作已拦截，多次观察仍无法确认进展，请核对窗口或纠偏。"
          : "连续等待后界面仍未就绪，请核对加载状态或纠偏。",
      };
      return { action: paused, observation: undefined };
    }
    const wait: DesktopAction = {
      kind: "wait",
      description: duplicate
        ? "画面未变，已拦截重复操作，重新观察目标"
        : loading
          ? "等待界面加载，随后重新观察"
          : action.description,
    };
    return {
      action: wait,
      observation: {
        ...observation,
        effects: [],
        reason: duplicate ? ("duplicate" as const) : ("loading" as const),
      },
    };
  }
  return { hint, review, needsVision: duplicateWaits > 0 || waits >= 2 };
}
