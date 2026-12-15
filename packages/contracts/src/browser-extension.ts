export const XUTI_EXTENSION_CHANNEL = "xuti-extension-host";
export const XUTI_EXTENSION_FRAME_PREFIX = "xuti-embed-tab:";
export const XUTI_EXTENSION_PROTOCOL_VERSION = 1;

export const XUTI_EXTENSION_CAPABILITIES = [
  "embed-frame",
  "frame-sync",
  "dom-automation-v1",
  "localhost-testing-v1",
  "surface-routing-v1",
  "competitor-collector-v1",
] as const;

export type BrowserExtensionCapability =
  (typeof XUTI_EXTENSION_CAPABILITIES)[number];

export type BrowserExtensionInfo = {
  version: string;
  protocolVersion: number;
  capabilities: string[];
  browserFamily?: "chrome" | "edge" | "brave" | "opera" | "vivaldi";
  tabId?: number;
};

export type BrowserExtensionFrameState = {
  frameKey: string;
  url: string;
  title: string;
  loading?: boolean;
  updatedAt: number;
};

export type BrowserExtensionFrameCommand = "back" | "forward" | "reload";

export type BrowserExtensionElementSummary = {
  index: number;
  selector: string;
  tag: string;
  role?: string;
  text: string;
  placeholder?: string;
  href?: string;
  type?: string;
  rect: { x: number; y: number; width: number; height: number };
};

export type BrowserExtensionAutomationInspectResult = {
  frameKey: string;
  url: string;
  title: string;
  viewport: { width: number; height: number; scrollX: number; scrollY: number };
  textExcerpt: string;
  elements: BrowserExtensionElementSummary[];
};

export type BrowserExtensionAutomationAction =
  | { kind: "click"; selector?: string; x?: number; y?: number }
  | {
      kind: "type";
      selector: string;
      text: string;
      clear?: boolean;
      submit?: boolean;
    }
  | { kind: "scroll"; selector?: string; deltaX?: number; deltaY?: number }
  | { kind: "press"; key: string; selector?: string }
  | { kind: "focus"; selector: string }
  | { kind: "waitForSelector"; selector: string; timeoutMs?: number };

export type BrowserExtensionAutomationActResult = {
  ok: boolean;
  frameKey: string;
  action: BrowserExtensionAutomationAction["kind"];
  url: string;
  title: string;
  detail?: string;
};

const FRAME_KEY_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** 构造供浏览器扩展识别的受管 iframe name 属性。 */
export function makeExtensionFrameName(frameKey: string): string {
  if (!FRAME_KEY_RE.test(frameKey)) {
    throw new Error("无效的扩展标签页标识");
  }
  return `${XUTI_EXTENSION_FRAME_PREFIX}${frameKey}`;
}

/** 从 iframe window.name 解析受管标签页标识，非受管帧返回 undefined。 */
export function parseExtensionFrameKey(frameName: string): string | undefined {
  if (
    typeof frameName !== "string" ||
    !frameName.startsWith(XUTI_EXTENSION_FRAME_PREFIX)
  ) {
    return undefined;
  }
  const frameKey = frameName.slice(XUTI_EXTENSION_FRAME_PREFIX.length);
  return FRAME_KEY_RE.test(frameKey) ? frameKey : undefined;
}

function validSelector(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= 512
  );
}

function validFiniteCoord(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= -100000 &&
    value <= 100000
  );
}

/** 校验来自工作台或后续 AI 自动化的扩展操作指令格式与边界。 */
export function isValidExtensionAutomationAction(
  value: unknown,
): value is BrowserExtensionAutomationAction {
  if (!value || typeof value !== "object") return false;
  const action = value as Record<string, unknown>;
  switch (action.kind) {
    case "click": {
      if (action.selector !== undefined) {
        return validSelector(action.selector);
      }
      return validFiniteCoord(action.x) && validFiniteCoord(action.y);
    }
    case "type":
      return (
        validSelector(action.selector) &&
        typeof action.text === "string" &&
        action.text.length <= 4000 &&
        (action.clear === undefined || typeof action.clear === "boolean") &&
        (action.submit === undefined || typeof action.submit === "boolean")
      );
    case "scroll":
      return (
        (action.selector === undefined || validSelector(action.selector)) &&
        (action.deltaX === undefined || validFiniteCoord(action.deltaX)) &&
        (action.deltaY === undefined || validFiniteCoord(action.deltaY))
      );
    case "press":
      return (
        typeof action.key === "string" &&
        action.key.length > 0 &&
        action.key.length <= 32 &&
        (action.selector === undefined || validSelector(action.selector))
      );
    case "focus":
      return validSelector(action.selector);
    case "waitForSelector":
      return (
        validSelector(action.selector) &&
        (action.timeoutMs === undefined ||
          (typeof action.timeoutMs === "number" &&
            Number.isFinite(action.timeoutMs) &&
            action.timeoutMs >= 100 &&
            action.timeoutMs <= 15000))
      );
    default:
      return false;
  }
}
