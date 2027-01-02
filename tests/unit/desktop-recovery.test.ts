import { describe, expect, it } from "vitest";
import { desktopRecovery } from "../../apps/api/src/modules/workspace/desktop-recovery.js";
import type {
  DesktopAction,
  DesktopSomElement,
} from "../../packages/contracts/src/assistant-desktop.js";
const base = {
  taskId: "task",
  step: 0,
  application: "Editor",
  windowId: "A",
  frameHash: "abc0000000000000",
  history: [],
};
const button: DesktopSomElement = {
  id: 3,
  name: "查看详情",
  role: "Button",
  x: 20,
  y: 100,
  w: 80,
  h: 40,
  patterns: [],
};
const click: DesktopAction = {
  kind: "click",
  button: "left",
  x: 30,
  y: 120,
  description: "查看",
};
const edit: DesktopAction = {
  kind: "type",
  text: "蓝色样衣",
  description: "输入",
};
const done: DesktopAction = { kind: "done", description: "完成" };
const enter: DesktopAction = { kind: "key", key: "ENTER", description: "查询" };
function previous(action: DesktopAction) {
  const { observation } = desktopRecovery(base)!.review(action, [button]);
  return {
    ...base,
    step: 1,
    history: [{ step: 1, action: action.kind, result: "ok", observation }],
  };
}
describe("电脑任务重新观察", () => {
  it("同目标的坐标与控件编号可以交叉识别，按钮文案变化时保留新方案", () => {
    const context = previous(click);
    const next: DesktopAction = {
      kind: "click_element",
      button: "left",
      elementId: 4,
      description: "换编号重试",
    };
    const review = desktopRecovery(context)!.review;
    expect(review(next, [{ ...button, id: 4 }]).action.kind).toBe("wait");
    expect(review(next, [{ ...button, id: 4, name: "返回" }]).action.kind).toBe(
      "click_element",
    );
    expect(review({ ...click, x: 900 }, [button]).action.kind).toBe("click");
    expect(JSON.stringify(context.history)).not.toContain(button.name);
  });
  it("已提交输入后，阻止整批重复提交及单独重按回车，不把原文附到回执", () => {
    const context = previous({
      kind: "type_element",
      elementId: 2,
      text: "蓝色样衣",
      description: "输入",
      submit: true,
    });
    expect(JSON.stringify(context.history)).not.toContain("蓝色样衣");
    const review = desktopRecovery(context)!.review;
    expect(
      review({ kind: "batch", steps: [click, edit], description: "重试" }, [])
        .action.kind,
    ).toBe("wait");
    expect(review(enter, []).action.kind).toBe("wait");
    expect(review(done, []).action).toEqual(done);
  });
  it("窗口变化、任务恢复或纠偏会清空本轮比较，画面细微变化可采信本机帧差", () => {
    const context = previous(edit);
    for (const part of [
      { windowId: "B" },
      { application: "New" },
      { taskId: "2" },
      { startedAt: "later" },
      { steeringAt: "new" },
      { step: 4 },
      { frameHash: "0123456789abcdef" },
    ]) {
      expect(
        desktopRecovery({ ...context, ...part })!.review(edit, []).action.kind,
      ).toBe("type");
    }
    const blink = {
      ...context,
      frameHash: "abc0000000000001",
      frameChanged: false,
    };
    const wait = desktopRecovery(blink)!.review(edit, []);
    expect(wait.action.kind).toBe("wait");
    const next = desktopRecovery({
      ...blink,
      step: 2,
      frameChanged: true,
      history: [
        ...blink.history,
        {
          step: 2,
          result: "ok",
          action: "wait",
          observation: wait.observation,
        },
      ],
    })!;
    expect(next.needsVision).toBe(true);
    expect(next.review(edit, []).action.kind).toBe("wait");
  });
  it("没有可信帧或成功回执时不启用重复判断，不把接管或敏感弹窗变成输入", () => {
    for (const frameHash of ["", undefined, "unknown"])
      expect(desktopRecovery({ ...base, frameHash })).toBeUndefined();
    for (const description of [
      "请登录",
      "页面正在加载，请输入验证码",
      "允许授权",
      "付款确认",
      "未知弹窗",
    ]) {
      expect(
        desktopRecovery(base)!.review({ kind: "handoff", description }, [])
          .action.kind,
      ).toBe("handoff");
    }
    const context = previous(edit);
    for (const result of ["blocked", "uncertain"]) {
      const recovery = desktopRecovery({
        ...context,
        history: [{ ...context.history[0], result }],
      })!;
      expect(recovery.hint).toBeUndefined();
    }
  });
});
