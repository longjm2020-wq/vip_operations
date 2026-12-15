/**
 * 全站业务页面 ↔ 小序个人助理跨模块一键联动桥接：
 * 任意业务页面（经营分析、选款登记、库存明细、竞品分析、商品档案、项目协作、AIGC 中心等）
 * 调用 `askXiaoxuFromPage` 即可展开小序并带入当前业务页精准上下文草稿，实现全站无缝互通。
 */

export const XUTI_ASK_ASSISTANT_EVENT = "xuti:ask-assistant";

export interface AskXiaoxuPayload {
  /** 预填入小序输入框的业务问题或指令（例如「帮我 360° 穿透分析款号 XUTI-01 的销量、库存与采购情况」） */
  prompt: string;
  /** 是否同时聚焦输入框 */
  focus?: boolean;
}

/** 从全站任意业务页面一键唤醒小序并预填上下文指令 */
export function askXiaoxuFromPage(payload: AskXiaoxuPayload): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<AskXiaoxuPayload>(XUTI_ASK_ASSISTANT_EVENT, {
      detail: payload,
    }),
  );
}
