import { describe, expect, it } from "vitest";
import {
  assertSafePublicHttpsUrl,
  extractReadableHtml,
  isPrivateOrReservedIp,
} from "../../apps/api/src/modules/workspace/assistant-url-context.js";
import { runCodeInterpreter } from "../../apps/api/src/modules/workspace/assistant-code-interpreter.js";
import {
  consumeChatCompletionStream,
  extractIncrementalAssistantText,
} from "../../apps/api/src/modules/workspace/assistant-stream.js";
import { assistantToolDefinitions } from "../../apps/api/src/modules/workspace/assistant-tools.js";
import { assistantToolStepTitle } from "../../apps/api/src/modules/workspace/assistant-trace.js";

describe("小序智能工作台补齐能力：流式输出、URL 上下文、代码解释器与文件检索", () => {
  it("流式 JSON 增量解码器隐藏外层 JSON 壳并准确实时输出正文", () => {
    expect(extractIncrementalAssistantText('{"text": "第一行\\n第二行\\"引号\\"')).toBe(
      '第一行\n第二行"引号"',
    );
    expect(extractIncrementalAssistantText('{"text": "已完成", "schedules": []}')).toBe(
      "已完成",
    );
    expect(extractIncrementalAssistantText("普通 Markdown 正文")).toBe(
      "普通 Markdown 正文",
    );
  });

  it("consumeChatCompletionStream 完整聚合 SSE 文本、思考内容、工具调用与用量", async () => {
    const sseChunks = [
      'data: {"id":"cmpl-1","model":"gpt-6.2-sol","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"先核算数据"}}]}\n\n',
      'data: {"id":"cmpl-1","model":"gpt-6.2-sol","choices":[{"index":0,"delta":{"content":"{\\"text\\":\\"总计"}}]}\n\n',
      'data: {"id":"cmpl-1","model":"gpt-6.2-sol","choices":[{"index":0,"delta":{"content":" 1280 元\\",\\"schedules\\":[],\\"tools\\":[]}"}}]}\n\n',
      'data: {"id":"cmpl-1","model":"gpt-6.2-sol","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":35,"total_tokens":155}}\n\n',
      "data: [DONE]\n\n",
    ];
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of sseChunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    });
    const fakeResponse = new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const updates: { streamedText?: string; reasoning?: string }[] = [];
    const payload = await consumeChatCompletionStream(fakeResponse, 100_000, (delta) => {
      updates.push(delta);
    });
    expect(payload.id).toBe("cmpl-1");
    expect(payload.model).toBe("gpt-6.2-sol");
    expect(payload.usage?.total_tokens).toBe(155);
    expect(payload.choices[0].finish_reason).toBe("stop");
    expect(payload.choices[0].message.reasoning_content).toBe("先核算数据");
    expect(payload.choices[0].message.content).toContain("总计 1280 元");
    expect(updates.at(-1)?.streamedText).toBe("总计 1280 元");
    expect(updates.at(-1)?.reasoning).toBe("先核算数据");
  });

  it("URL 上下文严格拦截私网/本地/非 HTTPS 链接，并精准提取 HTML 标题与正文", async () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.20")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);

    await expect(assertSafePublicHttpsUrl("http://example.com")).rejects.toThrow(/HTTPS/);
    await expect(assertSafePublicHttpsUrl("https://localhost/admin")).rejects.toThrow(/本地|内网/);
    await expect(assertSafePublicHttpsUrl("https://192.168.1.1/secret")).rejects.toThrow(/私网|保留/);
    await expect(assertSafePublicHttpsUrl("https://user:pass@example.com")).rejects.toThrow(/凭据/);

    const extracted = extractReadableHtml(
      `<html><head><title>2026 春装趋势 &amp; 复盘</title><style>body{color:red}</style></head>
       <body><nav>导航栏</nav><main><h1>核心结论</h1><p>针织开衫同比增长 32%。</p><script>alert(1)</script></main><footer>版权</footer></body></html>`,
    );
    expect(extracted.title).toBe("2026 春装趋势 & 复盘");
    expect(extracted.content).toContain("核心结论");
    expect(extracted.content).toContain("针织开衫同比增长 32%");
    expect(extracted.content).not.toContain("alert(1)");
    expect(extracted.content).not.toContain("导航栏");
  });

  it("代码解释器精准执行 CSV 与财务统计，同时严防逃逸与死循环", () => {
    const csv = "款号,销售额,成本\nA01,1200,720\nA02,800,440\n";
    const okRun = runCodeInterpreter({
      dataJson: csv,
      code: `
        const rows = helpers.parseCsv(DATA);
        const totalSales = helpers.sum(rows.map(r => Number(r['销售额'])));
        const totalCost = helpers.sum(rows.map(r => Number(r['成本'])));
        const marginPct = helpers.pct(totalSales - totalCost, totalSales);
        console.log('款数:', rows.length);
        return { totalSales, totalCost, profit: totalSales - totalCost, marginPct };
      `,
    });
    expect(okRun.ok).toBe(true);
    expect(okRun.result).toEqual({
      totalSales: 2000,
      totalCost: 1160,
      profit: 840,
      marginPct: 42,
    });
    expect(okRun.stdout).toContain("款数: 2");

    // 拦截系统调用与原型链逃逸
    const escapeAttempt = runCodeInterpreter({
      code: "return process.env;",
    });
    expect(escapeAttempt.ok).toBe(false);
    expect(escapeAttempt.error).toContain("已拦截");

    const ctorAttempt = runCodeInterpreter({
      code: "return ({}).constructor.constructor('return 1')();",
    });
    expect(ctorAttempt.ok).toBe(false);
  });

  it("小序工具箱完整注册 URL 上下文、代码解释器与文件检索工具及中文名称", () => {
    const tools = assistantToolDefinitions({
      actor: {
        id: "1",
        permissions: ["analytics.read", "analytics.manage", "inventory.read", "project.read"],
      },
    } as never);
    const names = tools.map((t) => t.function.name);
    expect(names).toContain("fetch_url_context");
    expect(names).toContain("run_code_interpreter");
    expect(names).toContain("search_workspace_files");
    expect(assistantToolStepTitle("fetch_url_context")).toContain("URL");
    expect(assistantToolStepTitle("run_code_interpreter")).toContain("代码解释器");
    expect(assistantToolStepTitle("search_workspace_files")).toContain("文件");
  });
});
