import { describe, expect, it } from "vitest";
import { createAgentDocument } from "../../apps/api/src/modules/workspace/agent-documents.js";
import {
  canPreviewAgentArtifact,
  classifyArtifactPreviewKind,
  extractInlineVisualArtifacts,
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
});
