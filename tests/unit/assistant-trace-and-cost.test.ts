import { describe, expect, it, beforeEach } from "vitest";
import {
  assistantToolStepTitle,
  clearLiveAssistantProgress,
  extractModelReasoning,
  readLiveAssistantProgress,
  sanitizeExecutionTrace,
  setLiveAssistantProgress,
} from "../../apps/api/src/modules/workspace/assistant-trace.js";

describe("assistant execution trace and reasoning sanitization", () => {
  beforeEach(() => {
    clearLiveAssistantProgress("user-101");
  });

  it("maps internal tool names to readable Chinese step titles", () => {
    expect(assistantToolStepTitle("query_compass_analytics")).toBe(
      "查询经营分析销售与趋势数据",
    );
    expect(assistantToolStepTitle("generate_image")).toBe("提交画面生成任务");
    expect(assistantToolStepTitle("unknown_custom_tool")).toBe(
      "执行工作台业务工具查询",
    );
  });

  it("extracts only public string reasoning and never exposes encrypted reasoning_details", () => {
    expect(
      extractModelReasoning({
        reasoning_details: [{ type: "reasoning.encrypted", text: "secret-block" }],
      }),
    ).toBe("");

    const cleaned = extractModelReasoning({
      reasoning_content: "先核对 9.jpg 参考图尺寸，调用 Runware 接口生成分镜。",
    });
    expect(cleaned).not.toMatch(/Runware/i);
    expect(cleaned).toContain("先核对 9.jpg 参考图尺寸");
  });

  it("tracks live turn progress per user and clears cleanly on finish", () => {
    expect(readLiveAssistantProgress("user-101")).toEqual({ active: false });

    const started = Date.now() - 1500;
    setLiveAssistantProgress("user-101", {
      startedAtMs: started,
      focus: "正在调用工具核查库存数据",
      steps: [
        { title: "解析对话意图与上下文", status: "done", durationMs: 120 },
        { title: "查询聚水潭库存快照", status: "in_progress" },
      ],
    });

    const live = readLiveAssistantProgress("user-101");
    expect(live.active).toBe(true);
    expect(live.focus).toBe("正在调用工具核查库存数据");
    expect(live.elapsedMs).toBeGreaterThanOrEqual(1400);
    expect(live.steps).toHaveLength(2);

    const sanitized = sanitizeExecutionTrace({
      summary: "已完成 2 步推理与工具执行",
      durationMs: 2450,
      steps: live.steps!,
    });
    expect(sanitized.durationMs).toBe(2450);
    expect(sanitized.steps[0].status).toBe("done");

    clearLiveAssistantProgress("user-101");
    expect(readLiveAssistantProgress("user-101")).toEqual({ active: false });
  });
});
