/** 小序悬浮形象显示开关的本地持久化与跨标签页实时同步工具。 */

export const XUTI_COMPANION_VISIBLE_STORAGE_KEY = "xuti.companion.visible.v1";
export const XUTI_COMPANION_VISIBLE_EVENT = "xuti:companion-visible-change";

function parseCompanionVisible(raw: unknown): boolean {
  if (raw === false || raw === "false" || raw === "0") return false;
  return true;
}

/** 读取当前账号在本地保存的小序悬浮形象开关状态（默认开启）。 */
export function readCompanionVisible(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return parseCompanionVisible(
      window.localStorage.getItem(XUTI_COMPANION_VISIBLE_STORAGE_KEY),
    );
  } catch {
    return true;
  }
}

/** 更新小序悬浮形象开关并向当前页广播变化事件。 */
export function writeCompanionVisible(visible: boolean): boolean {
  const next = Boolean(visible);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(
        XUTI_COMPANION_VISIBLE_STORAGE_KEY,
        next ? "true" : "false",
      );
    } catch {
      // 忽略隐私模式或配额导致的存储失败，仍通知当前页面立即生效
    }
    window.dispatchEvent(
      new CustomEvent<boolean>(XUTI_COMPANION_VISIBLE_EVENT, { detail: next }),
    );
  }
  return next;
}

/** 订阅小序悬浮形象显隐状态变化（支持同页切换与多标签页同步）。 */
export function subscribeCompanionVisible(
  listener: (visible: boolean) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = (event: Event) => {
    const detail = (event as CustomEvent<boolean>).detail;
    listener(typeof detail === "boolean" ? detail : readCompanionVisible());
  };
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === XUTI_COMPANION_VISIBLE_STORAGE_KEY
    ) {
      listener(readCompanionVisible());
    }
  };
  window.addEventListener(XUTI_COMPANION_VISIBLE_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(XUTI_COMPANION_VISIBLE_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}
