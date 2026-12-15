import { describe, expect, it } from "vitest";
import { resolveAssistantMaxTokens } from "../../apps/api/src/modules/workspace/assistant-model.js";
import { assistantAnswerSchema } from "../../packages/contracts/src/personal-assistant.js";

describe("小序长回复输出上限与无缝续写", () => {
  it("常规对话默认提升至 8192，代码/SVG/方案类请求提升至 12288", () => {
    expect(resolveAssistantMaxTokens("今天北京天气怎么样")).toEqual({
      maxTokens: 8192,
      isContinuation: false,
    });
    expect(resolveAssistantMaxTokens("帮我画一个完整的 SVG 流程图代码")).toEqual({
      maxTokens: 12288,
      isContinuation: false,
    });
  });

  it("识别「继续补充」及前序截断后的续写请求并分配 12288 输出额度", () => {
    expect(resolveAssistantMaxTokens("继续补充")).toEqual({
      maxTokens: 12288,
      isContinuation: true,
    });
    expect(
      resolveAssistantMaxTokens(
        "把剩下的补全一下",
        "前面内容……\n\n（注：本次回复较长已达单次输出上限，如需继续可回复“继续补充”。）",
      ),
    ).toEqual({
      maxTokens: 12288,
      isContinuation: true,
    });
  });

  it("深度推理模式分配 16384 输出额度，且回复契约允许超长正文", () => {
    expect(resolveAssistantMaxTokens("继续补充", "", true)).toEqual({
      maxTokens: 16384,
      isContinuation: true,
    });
    const parsed = assistantAnswerSchema.safeParse({
      text: "x".repeat(24000),
      schedules: [],
      tools: [],
    });
    expect(parsed.success).toBe(true);
  });
});
