import { useEffect } from "react";

/** 通知全站自定义/悬停受控下拉面板立即收起的全局事件名。 */
export const DISMISS_ALL_DROPDOWNS_EVENT = "xuti:dismiss-all-dropdowns";

/** 全站可见下拉展开面板选择器（不含 Tooltip、Modal 与 Drawer）。 */
const OPEN_DROPDOWN_SELECTORS = [
  ".ant-dropdown:not(.ant-dropdown-hidden)",
  ".ant-popover:not(.ant-popover-hidden)",
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden)",
  ".ant-picker-dropdown:not(.ant-picker-dropdown-hidden)",
  ".ant-cascader-dropdown:not(.ant-cascader-dropdown-hidden)",
  ".ant-tree-select-dropdown:not(.ant-tree-select-dropdown-hidden)",
  ".assistant-mention-popover",
  "[data-dropdown-panel='true']",
].join(", ");

/** 当前处于展开状态的触发元素选择器，点击它们本身由各自触发器处理开关，避免重复开关。 */
const ACTIVE_TRIGGER_SELECTORS = [
  "[aria-expanded='true']",
  ".ant-dropdown-open",
  ".ant-popover-open",
  ".ant-select-open",
  ".ant-picker-focused",
  ".ant-table-filter-trigger.active",
].join(", ");

/** 正在播放离场收起动画的面板不再视为滞留开启态。 */
const LEAVING_CLASS_RE = /-(?:leave|leave-active|hidden)\b/;

function isPanelStillOpen(panel: HTMLElement): boolean {
  if (!panel.isConnected) return false;
  if (LEAVING_CLASS_RE.test(panel.className)) return false;
  const style = window.getComputedStyle(panel);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const rect = panel.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

const syntheticEvents = new WeakSet<Event>();

/**
 * 全站统一下拉展开面板外部点击收起兜底监听：
 * 在捕获阶段感知点击面板外空白位置的动作；若底层元素阻止了冒泡或面板为 hover 触发，
 * 自动唤醒标准关闭流程，配合全局 CSS 实现「原位中心缩小收起」。
 */
export function useGlobalDropdownOutsideDismiss() {
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (syntheticEvents.has(event)) return;
      // 忽略右键点击（右键用于唤起上下文菜单）
      if (event.button === 2) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;

      const openPanels = Array.from(
        document.querySelectorAll<HTMLElement>(OPEN_DROPDOWN_SELECTORS),
      ).filter(isPanelStillOpen);
      if (!openPanels.length) return;

      // 点击落在任意当前展开的下拉面板内部（含嵌套 Popover/Select/DatePicker）不干预。
      if (target.closest(OPEN_DROPDOWN_SELECTORS)) return;
      // 点击落在当前已展开的触发控件上，交由组件自身切换逻辑处理。
      if (target.closest(ACTIVE_TRIGGER_SELECTORS)) return;

      // 先通知自定义及悬停受控下拉面板立即收起。
      window.dispatchEvent(new CustomEvent(DISMISS_ALL_DROPDOWNS_EVENT));

      // 等待同轮正常冒泡完成后复查：只有被 stopPropagation 拦截而滞留的面板才做兜底关闭。
      window.setTimeout(() => {
        const lingering = openPanels.filter(isPanelStillOpen);
        if (!lingering.length) return;

        // 若焦点仍停留在 Select / DatePicker 等下拉输入框内，先失焦使其触发正常收起。
        const active = document.activeElement as HTMLElement | null;
        if (
          active &&
          active !== document.body &&
          active.closest(".ant-select, .ant-picker, .ant-cascader")
        ) {
          active.blur();
        }

        // 在 document.body 派发标准 mousedown 唤醒 @rc-component/trigger 的外部点击关闭逻辑。
        const syntheticMouseDown = new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          view: window,
        });
        syntheticEvents.add(syntheticMouseDown);
        document.body.dispatchEvent(syntheticMouseDown);

        // 若仍有自定义受控浮层滞留，补发一次 Esc 触发键盘关闭（仅在无 Modal/Drawer 遮挡时）。
        window.setTimeout(() => {
          const stillLingering = lingering.filter(isPanelStillOpen);
          if (!stillLingering.length) return;
          if (
            document.querySelector(
              ".ant-modal-wrap:not([style*='display: none']), .ant-drawer-open",
            )
          ) {
            return;
          }
          const esc = new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            bubbles: true,
            cancelable: true,
          });
          syntheticEvents.add(esc);
          document.dispatchEvent(esc);
        }, 0);
      }, 0);
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
}
