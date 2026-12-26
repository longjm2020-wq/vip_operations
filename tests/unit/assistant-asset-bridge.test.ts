import { describe, expect, it } from "vitest";
import { extractKnowledgeTextFromAgentFile } from "../../apps/api/src/modules/workspace/assistant-asset-bridge.js";

function expectFailMessage(fn: () => unknown, pattern: RegExp, status: number) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeTruthy();
  const httpErr = caught as {
    getStatus?: () => number;
    getResponse?: () => { error?: { message?: string } };
  };
  expect(httpErr.getStatus?.()).toBe(status);
  const msg = String(httpErr.getResponse?.()?.error?.message || "");
  expect(msg).toMatch(pattern);
}

describe("extractKnowledgeTextFromAgentFile", () => {
  it("strips script/style blocks and extracts readable text from HTML reports", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>周度运营看板</title>
          <style>body { color: red; }</style>
          <script>console.log("secret-js-code")</script>
        </head>
        <body>
          <h1>2027 周度计划</h1>
          <p>目标 GMV &gt; 7200 万元 &amp; 保持毛利。</p>
          <ul>
            <li>W01 上新 12 款</li>
            <li>W02 复盘转化率</li>
          </ul>
        </body>
      </html>
    `;
    const result = extractKnowledgeTextFromAgentFile({
      name: "report.html",
      mime: "text/html",
      content: Buffer.from(html, "utf8"),
    });

    expect(result).toContain("来源文件：report.html");
    expect(result).toContain("# 2027 周度计划");
    expect(result).toContain("目标 GMV > 7200 万元 & 保持毛利。");
    expect(result).toContain("- W01 上新 12 款");
    expect(result).not.toContain("secret-js-code");
    expect(result).not.toContain("color: red");
  });

  it("reads Markdown content directly", () => {
    const md = "# 品牌规范\n\n保持极简克制表达。";
    const result = extractKnowledgeTextFromAgentFile({
      name: "brand.md",
      mime: "text/markdown",
      content: Buffer.from(md, "utf8"),
    });
    expect(result).toBe(md);
  });

  it("prefers pre-extracted text when available (e.g. docx/xlsx/pdf)", () => {
    const result = extractKnowledgeTextFromAgentFile({
      name: "summary.xlsx",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      extracted_text: "表头：周次 | 目标额\nW01 | 120万",
    });
    expect(result).toContain("表头：周次 | 目标额");
  });

  it("rejects pure image/video/archive files without extracted text", () => {
    expectFailMessage(
      () =>
        extractKnowledgeTextFromAgentFile({
          name: "photo.png",
          mime: "image/png",
          content: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        }),
      /存入创作资产库/,
      400,
    );

    expectFailMessage(
      () =>
        extractKnowledgeTextFromAgentFile({
          name: "clip.mp4",
          mime: "video/mp4",
          content: Buffer.from([0x00, 0x00, 0x00, 0x18]),
        }),
      /存入创作资产库/,
      400,
    );

    expectFailMessage(
      () =>
        extractKnowledgeTextFromAgentFile({
          name: "bundle.zip",
          mime: "application/zip",
          content: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        }),
      /存入创作资产库/,
      400,
    );
  });

  it("rejects empty text files", () => {
    expectFailMessage(
      () =>
        extractKnowledgeTextFromAgentFile({
          name: "empty.txt",
          mime: "text/plain",
          content: Buffer.from("   \n\t  ", "utf8"),
        }),
      /有效文本正文/,
      400,
    );
  });
});
