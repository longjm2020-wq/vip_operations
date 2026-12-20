import { describe, expect, it } from "vitest";
import {
  applyDesktopProgressToBuffer,
  extractSubscriptionStreamPreview,
  mergeOptimisticUserMessage,
} from "../../apps/web/src/subscription-stream.js";

describe("个人订阅本机流式解码与乐观消息合并 subscription-stream", () => {
  it("applyDesktopProgressToBuffer 按桌面端阶段正确更新原始缓冲", () => {
    let buf = "";
    buf = applyDesktopProgressToBuffer(buf, "starting", "");
    expect(buf).toBe("");
    buf = applyDesktopProgressToBuffer(buf, "thinking", "ignore");
    expect(buf).toBe("");
    buf = applyDesktopProgressToBuffer(buf, "replace", "第一");
    expect(buf).toBe("第一");
    buf = applyDesktopProgressToBuffer(buf, "append", "段正文");
    expect(buf).toBe("第一段正文");
    buf = applyDesktopProgressToBuffer(buf, "complete", "完整定稿");
    expect(buf).toBe("完整定稿");
  });

  it("extractSubscriptionStreamPreview 原样透出纯文本并逐字解码 JSON 包装", () => {
    expect(extractSubscriptionStreamPreview("# 标题\n正文内容")).toEqual({
      text: "# 标题\n正文内容",
      isToolCall: false,
    });

    // 半截 JSON 键尚未出现时返回空串，绝不闪出 {"te
    expect(extractSubscriptionStreamPreview('{"te')).toEqual({
      text: "",
      isToolCall: false,
    });

    // 增量解码转义换行、引号、斜杠、Unicode，并在尾部半截转义处安全停顿
    expect(
      extractSubscriptionStreamPreview('{"text":"你好\\n\\"世界\\"\\u4e2d\\'),
    ).toEqual({
      text: '你好\n"世界"中',
      isToolCall: false,
    });

    expect(
      extractSubscriptionStreamPreview(
        '{"text":"你好\\n\\"世界\\"\\u4e2d\\u6587\\/完成","extra":"不应露出"}',
      ),
    ).toEqual({
      text: '你好\n"世界"中文/完成',
      isToolCall: false,
    });

    // 支持 answer 键与 ```json 代码围栏
    expect(
      extractSubscriptionStreamPreview(
        '```json\n{"answer":"《东方有序》\\n第一幕"}',
      ),
    ).toEqual({
      text: "《东方有序》\n第一幕",
      isToolCall: false,
    });

    // 未闭合的围栏开头等待换行
    expect(extractSubscriptionStreamPreview("```json")).toEqual({
      text: "",
      isToolCall: false,
    });
  });

  it("extractSubscriptionStreamPreview 静默识别 tool_calls 不泄露原始 JSON", () => {
    expect(
      extractSubscriptionStreamPreview(
        '{"tool_calls":[{"name":"query_inventory","arguments":{}}]}',
      ),
    ).toEqual({
      text: "",
      isToolCall: true,
    });

    expect(
      extractSubscriptionStreamPreview('{"tool_calls":[{"name":"search"'),
    ).toEqual({
      text: "",
      isToolCall: true,
    });
  });

  it("mergeOptimisticUserMessage 支持 0ms 上屏与服务端落库无缝去重", () => {
    const base = [{ id: "m1", role: "assistant", text: "你好" }];
    const opt = {
      id: "req-1",
      requestId: "req-1",
      role: "user",
      text: "输出第一、二集视频脚本",
    };

    // 未落库时立即追加到末尾
    expect(mergeOptimisticUserMessage(base, opt)).toEqual([...base, opt]);

    // 服务端返回同 requestId 后自动去重
    const withSameId = [
      ...base,
      { id: "req-1", role: "user", text: "输出第一、二集视频脚本" },
    ];
    expect(mergeOptimisticUserMessage(withSameId, opt)).toEqual(withSameId);

    // 服务端返回不同 DB id 但最后 2 条同文本用户消息时同样去重
    const withSameText = [
      ...base,
      { id: "db-uuid-9", role: "user", text: "  输出第一、二集视频脚本  " },
    ];
    expect(mergeOptimisticUserMessage(withSameText, opt)).toEqual(withSameText);

    // 无乐观消息时返回原列表副本
    expect(mergeOptimisticUserMessage(base, null)).toEqual(base);
  });
});
