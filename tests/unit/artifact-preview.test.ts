import { describe, expect, it } from "vitest";
import { createAgentDocument } from "../../apps/api/src/modules/workspace/agent-documents.js";
import { validateHtmlArtifactQuality } from "../../apps/api/src/modules/workspace/html-artifact-quality.js";
import { resolveAssistantMaxTokens } from "../../apps/api/src/modules/workspace/assistant-model.js";
import {
  analyzeAgentArtifact,
  buildAgentArtifactFrame,
  buildStandaloneSafeHtml,
  canPreviewAgentArtifact,
  classifyArtifactPreviewKind,
  extractInlineVisualArtifacts,
  interactiveArtifactSandboxCsp,
} from "../../apps/web/src/assistant-artifact-document.js";

describe("HTML 交付与右侧全格式交付物预览面板", () => {
  it("createAgentDocument 支持直接交付独立 HTML 页面及 sections 自动排版 HTML 报告", async () => {
    const customHtml = await createAgentDocument({
      title: "2026 春装趋势看板",
      format: "html",
      htmlContent:
        "<!DOCTYPE html><html><head><title>趋势</title></head><body><h1>春装趋势</h1></body></html>",
      sections: [],
    });
    expect(customHtml.mime).toBe("text/html");
    expect(customHtml.content.toString("utf8")).toContain("<h1>春装趋势</h1>");

    const fromSections = await createAgentDocument({
      title: "经营复盘 <测试>",
      format: "html",
      sections: [
        {
          heading: "核心结论",
          text: "针织品类增长显著",
          rows: [
            ["款号", "销售额"],
            ["A001", 12800],
          ],
        },
      ],
    });
    const htmlStr = fromSections.content.toString("utf8");
    expect(fromSections.mime).toBe("text/html");
    expect(htmlStr).toContain("经营复盘 &lt;测试&gt;");
    expect(htmlStr).toContain("<th>款号</th>");
    expect(htmlStr).toContain("<td>12800</td>");
  });

  it("classifyArtifactPreviewKind 精准覆盖 HTML/SVG/文档/表格/图片/视频/音频/压缩包/软件", () => {
    const cases: Array<[string, string, string]> = [
      ["report.html", "text/html", "html"],
      ["icon.svg", "image/svg+xml", "svg"],
      ["photo.png", "image/png", "image"],
      ["clip.mp4", "video/mp4", "video"],
      ["voice.mp3", "audio/mpeg", "audio"],
      ["spec.pdf", "application/pdf", "pdf"],
      ["sales.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "spreadsheet"],
      ["data.csv", "text/csv", "spreadsheet"],
      ["plan.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document"],
      ["bundle.zip", "application/zip", "archive"],
      ["xuti-setup.exe", "application/vnd.microsoft.portable-executable", "software"],
    ];
    for (const [name, mime, expected] of cases) {
      expect(classifyArtifactPreviewKind({ name, mime })).toBe(expected);
      expect(
        canPreviewAgentArtifact({
          id: "00000000-0000-4000-8000-000000000001",
          name,
          mime,
          size: 1024,
          source: "generated",
          createdAt: new Date().toISOString(),
        }),
      ).toBe(true);
    }
  });

  it("extractInlineVisualArtifacts 自动收纳回复中的大段 HTML / SVG 代码块，避免对话刷屏", () => {
    const htmlBody = [
      "<!DOCTYPE html>",
      "<html lang=\"zh-CN\"><head><title>国际新闻简报</title></head>",
      "<body><div class=\"card\"><h3>中国高质量发展为世界创造新空间</h3><p>这里是详细报道正文内容，长度足以触发自动交付卡收纳。</p></div></body></html>",
    ].join("\n");
    const reply = `这是为你整理的网页版简报：\n\n\`\`\`html\n${htmlBody}\n\`\`\`\n\n如需 Word 版本请告诉我。`;

    const extracted = extractInlineVisualArtifacts("msg-1", reply);
    expect(extracted.artifacts).toHaveLength(1);
    expect(extracted.artifacts[0].kind).toBe("html");
    expect(extracted.artifacts[0].title).toBe("国际新闻简报.html");
    expect(extracted.artifacts[0].code).toContain("<!DOCTYPE html>");
    expect(extracted.cleanText).toContain("这是为你整理的网页版简报");
    expect(extracted.cleanText).toContain("如需 Word 版本请告诉我");
    expect(extracted.cleanText).not.toContain("<div class=\"card\">");
  });

  it("buildAgentArtifactFrame 为含 Canvas/脚本的交互网页保留 canvas、剥离外链并注入零外网 CSP 与 Runtime Bridge", () => {
    const rawHtml = `<!doctype html><html><head>
      <title>超级玛丽测试</title>
      <meta http-equiv="refresh" content="0;url=https://evil.invalid/">
      <script src="https://cdn.invalid/hack.js"></script>
      <link rel="stylesheet" href="https://cdn.invalid/app.css">
    </head><body>
      <canvas id="game" width="960" height="540"></canvas>
      <img src="https://tracker.invalid/pixel.png" alt="tracker">
      <iframe src="https://evil.invalid/frame"></iframe>
      <script>
        const ctx = document.getElementById("game").getContext("2d");
        ctx.fillStyle = "#5c94fc";
        ctx.fillRect(0, 0, 960, 540);
      </script>
    </body></html>`;

    const analysis = analyzeAgentArtifact(rawHtml, "text/html");
    const frame = buildAgentArtifactFrame(analysis);
    expect(frame).toBeDefined();
    expect(frame!.mode).toBe("interactive");
    expect(frame!.bridgeToken.length).toBeGreaterThan(8);
    expect(frame!.html).toContain('<canvas id="game" width="960" height="540"></canvas>');
    expect(frame!.html).toContain(interactiveArtifactSandboxCsp);
    expect(frame!.html).toContain('data-xuti-sandbox-bridge="true"');
    // 所有外链与危险标签均应被安全剥离
    expect(frame!.html).not.toContain("https://cdn.invalid");
    expect(frame!.html).not.toContain("https://tracker.invalid");
    expect(frame!.html).not.toContain("https://evil.invalid");
    expect(frame!.html).not.toMatch(/<iframe\b/i);

    const standalone = buildStandaloneSafeHtml(rawHtml);
    expect(standalone).toContain(interactiveArtifactSandboxCsp);
    expect(standalone).not.toContain("data-xuti-sandbox-bridge");
    expect(standalone).not.toContain("https://cdn.invalid");
  });

  it("buildAgentArtifactFrame 对纯静态 SVG 保持 static 无脚本模式", () => {
    const svg = '<svg viewBox="0 0 120 80"><rect width="120" height="80" fill="#3b82f6"/></svg>';
    const analysis = analyzeAgentArtifact(svg, "image/svg+xml");
    const frame = buildAgentArtifactFrame(analysis);
    expect(frame).toBeDefined();
    expect(frame!.mode).toBe("static");
    expect(frame!.bridgeToken).toBe("");
    expect(frame!.html).toContain("script-src 'none'");
  });

  it("validateHtmlArtifactQuality 精准拦截语法错、外链、空壳 Canvas、敷衍话术，并放行完整互动游戏与常规报告", () => {
    // 1. 常规非游戏 HTML 报告应放行
    const simpleReport = validateHtmlArtifactQuality({
      title: "2026 春装趋势看板",
      html: "<!doctype html><html><body><h1>春装趋势</h1><p>针织增长显著</p></body></html>",
    });
    expect(simpleReport.passed).toBe(true);

    // 2. 语法错误 + 外链脚本 + 敷衍话术 + 空壳 Canvas 必须拦截
    const broken = validateHtmlArtifactQuality({
      title: "超级玛丽小游戏",
      html: `<!doctype html><html><body>
        <canvas id="c" width="800" height="450"></canvas>
        <script src="https://cdn.example.com/phaser.min.js"></script>
        <p>如果预览没显示游戏画面，请下载 HTML 文件到本地打开。</p>
        <script>function broken( { // ...其余省略</script>
      </body></html>`,
    });
    expect(broken.passed).toBe(false);
    const codes = broken.issues.map((i) => i.code);
    expect(codes).toContain("JS_SYNTAX_ERROR");
    expect(codes).toContain("EXTERNAL_DEPENDENCY");
    expect(codes).toContain("LAZY_PLACEHOLDER");
    expect(codes).toContain("LAZY_DISCLAIMER");
    expect(codes).toContain("CANVAS_WITHOUT_RENDER");
    expect(codes).toContain("GAME_TOO_MINIMAL");
    expect(broken.repairMessage).toContain("HTML 产物未通过质量验收");

    // 3. 完整单文件 Canvas 游戏（零外链、语法合法、含绘制与主循环、内容充实）应通过
    const paddingLevelData = JSON.stringify(Array.from({ length: 120 }, (_, i) => ({ x: i * 40, y: 400, kind: i % 3 })));
    const goodGame = validateHtmlArtifactQuality({
      title: "超级像素马里奥",
      html: `<!doctype html><html><head><title>超级像素马里奥</title></head><body>
        <canvas id="game" width="960" height="540"></canvas>
        <script>
          const level = ${paddingLevelData};
          const canvas = document.getElementById("game");
          const ctx = canvas.getContext("2d");
          let px = 40;
          window.addEventListener("keydown", (e) => { if (e.code === "ArrowRight") px += 10; });
          function render() {
            ctx.fillStyle = "#5c94fc";
            ctx.fillRect(0, 0, 960, 540);
            ctx.fillStyle = "#ef4444";
            ctx.fillRect(px, 360, 32, 40);
            requestAnimationFrame(render);
          }
          render();
        </script>
      </body></html>`,
    });
    expect(goodGame.passed).toBe(true);
    expect(goodGame.isInteractiveGame).toBe(true);

    // 4. 验证网页小游戏场景获得充裕输出 Token 上限，避免被 8192/2048 截断
    const tokenPlan = resolveAssistantMaxTokens("制作一个可马上玩的网页版超级玛丽游戏");
    expect(tokenPlan.maxTokens).toBe(16384);
  });
});
