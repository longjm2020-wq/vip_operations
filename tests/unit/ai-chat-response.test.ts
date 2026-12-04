import { describe, expect, it } from "vitest";
import {
  extractChatReceiptId,
  extractJsonObject,
  extractMessageText,
  isCompatibleModelId,
  isCompleteFinishReason,
  isRefusalFinishReason,
  isTruncatedFinishReason,
  matchesModelOrOmitted,
  recoverTruncatedAssistantText,
} from "../../apps/api/src/ai-chat-response.js";

describe("ai-chat-response 响应兼容与安全校验", () => {
  it("兼容 Runware 短横线与 AIR 别名，同时严格拦截跨型号或错配响应", () => {
    expect(
      isCompatibleModelId(
        "google-gemini-4-argon",
        "google:gemini@4-argon",
        "runware",
      ),
    ).toBe(true);
    expect(
      isCompatibleModelId(
        "google-gemini-4-argon",
        "google/gemini-4-argon",
        "runware",
      ),
    ).toBe(true);
    expect(
      isCompatibleModelId(
        "google-gemini-4-argon",
        "gemini-4-argon",
        "runware",
      ),
    ).toBe(true);
    expect(
      isCompatibleModelId(
        "google-gemini-4-argon",
        "models/gemini-4-argon-20261101",
        "runware",
      ),
    ).toBe(true);
    expect(
      isCompatibleModelId(
        "anthropic-claude-opus-5-5",
        "anthropic:claude@opus-5.5",
        "runware",
      ),
    ).toBe(true);
    expect(
      isCompatibleModelId(
        "deepseek/deepseek-v4.1-flash-1017",
        "deepseek/deepseek-v4.1-flash-20261017",
      ),
    ).toBe(true);

    // 严格拒绝跨型号、错版本与跨厂商冒充
    expect(
      isCompatibleModelId(
        "deepseek:v4.1@flash-1017",
        "deepseek:v4.1@wrong-version",
      ),
    ).toBe(false);
    expect(
      isCompatibleModelId(
        "google-gemini-4-argon",
        "google-gemini-4-carbon",
        "runware",
      ),
    ).toBe(false);
    expect(
      isCompatibleModelId(
        "google:gemini@4-carbon",
        "different-model",
        "runware",
      ),
    ).toBe(false);
    expect(
      isCompatibleModelId("openai/gpt-6.2-sol", "anthropic/claude-opus-5.5"),
    ).toBe(false);
  });

  it("仅允许 Runware 与中转站省略 model 字段，非空仍严格校验", () => {
    expect(
      matchesModelOrOmitted("google-gemini-4-argon", undefined, "runware"),
    ).toBe(true);
    expect(matchesModelOrOmitted("gpt-6.2", "", "relay")).toBe(true);
    expect(
      matchesModelOrOmitted("google-gemini-4-argon", undefined, "agentai"),
    ).toBe(false);
    expect(
      matchesModelOrOmitted(
        "google-gemini-4-argon",
        "different-model",
        "runware",
      ),
    ).toBe(false);
  });

  it("提取字符串与 content-parts 数组正文并过滤思考段落", () => {
    expect(extractMessageText({ content: "纯文本脚本" })).toBe("纯文本脚本");
    expect(
      extractMessageText({
        content: [
          { type: "thinking", text: "内部思考步骤" },
          { type: "text", text: "第一段；" },
          { type: "text", text: "第二段" },
        ],
      }),
    ).toBe("第一段；第二段");
    expect(extractMessageText({ content: [] })).toBeNull();
    expect(extractMessageText(null)).toBeNull();
  });

  it("准确识别完成、截断与拒答结束原因并提取请求 ID", () => {
    expect(isCompleteFinishReason("stop", true)).toBe(true);
    expect(isCompleteFinishReason("STOP", true)).toBe(true);
    expect(isCompleteFinishReason("end_turn", true)).toBe(true);
    expect(isCompleteFinishReason("", true)).toBe(true);
    expect(isCompleteFinishReason("", false)).toBe(false);
    expect(isCompleteFinishReason("length", true)).toBe(false);

    expect(isTruncatedFinishReason("length")).toBe(true);
    expect(isTruncatedFinishReason("MAX_TOKENS")).toBe(true);
    expect(isRefusalFinishReason("content_filter")).toBe(true);
    expect(isRefusalFinishReason("safety")).toBe(true);

    expect(
      extractChatReceiptId(
        {},
        new Headers({ "x-request-id": "req-from-header" }),
      ),
    ).toBe("req-from-header");
  });

  it("支持代码围栏 JSON 提取与 length 截断正文恢复", () => {
    expect(
      extractJsonObject('前缀说明\n```json\n{"text":"脚本正文","tools":[]}\n```'),
    ).toEqual({ text: "脚本正文", tools: [] });

    expect(
      recoverTruncatedAssistantText(
        '{"text":"第一幕：开场特写\\n第二幕：模特切换',
      ),
    ).toBe("第一幕：开场特写\n第二幕：模特切换");

    expect(recoverTruncatedAssistantText("## 分镜一：特写开场")).toBe(
      "## 分镜一：特写开场",
    );
  });
});
