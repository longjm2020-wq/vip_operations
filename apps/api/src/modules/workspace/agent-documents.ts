import {
  Document,
  Packer,
  Paragraph,
  HeadingLevel,
  Table,
  TableRow,
  TableCell,
  TextRun,
  WidthType,
} from "docx";
import { createRequire } from "node:module";
import ExcelJS from "exceljs";
import type { z } from "zod";
import { documentJobSchema } from "../../../../../packages/contracts/src/assistant-agent.js";
const PptxGenJS = createRequire(import.meta.url)(
  "pptxgenjs",
) as typeof import("pptxgenjs").default;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function createAgentDocument(
  input: z.infer<typeof documentJobSchema>,
) {
  const data = documentJobSchema.parse(input);
  const flat = () =>
    data.sections
      .map((s) =>
        [
          s.heading,
          s.text,
          ...s.rows.map((row) => row.map((v) => v ?? "").join("\t")),
        ]
          .filter(Boolean)
          .join("\n"),
      )
      .join("\n\n");
  if (data.format === "html") {
    const rawHtml = data.htmlContent?.trim();
    if (rawHtml) {
      const hasRoot = /<!doctype\s+html|<html[\s>]/i.test(rawHtml);
      const docHtml = hasRoot
        ? rawHtml
        : `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(data.title)}</title></head><body>${rawHtml}</body></html>`;
      return {
        content: Buffer.from(docHtml, "utf8"),
        mime: "text/html",
      };
    }
    const tocItems = data.sections
      .map((sec, idx) =>
        sec.heading
          ? `<a href="#sec-${idx + 1}">${String(idx + 1).padStart(2, "0")} ${escapeHtml(sec.heading)}</a>`
          : "",
      )
      .filter(Boolean)
      .join("");
    const hasTable = data.sections.some((sec) => sec.rows.length > 0);
    const sectionHtml = data.sections
      .map((sec, idx) => {
        const heading = sec.heading
          ? `<h2><span class="badge">${String(idx + 1).padStart(2, "0")}</span>${escapeHtml(sec.heading)}</h2>`
          : "";
        const paragraphs = sec.text
          ? sec.text
              .split(/\r?\n/)
              .filter((line) => line.trim())
              .map((line) => `<p>${escapeHtml(line)}</p>`)
              .join("")
          : "";
        const table = sec.rows.length
          ? `<div class="table-wrap"><table class="filterable-table"><thead><tr>${sec.rows[0]
              .map((c) => `<th>${escapeHtml(String(c ?? ""))}</th>`)
              .join("")}</tr></thead><tbody>${sec.rows
              .slice(1)
              .map(
                (row) =>
                  `<tr>${row
                    .map((c) => `<td>${escapeHtml(String(c ?? ""))}</td>`)
                    .join("")}</tr>`,
              )
              .join("")}</tbody></table></div>`
          : "";
        return `<section id="sec-${idx + 1}" class="card">${heading}${paragraphs}${table}</section>`;
      })
      .join("");
    const rendered = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(data.title)}</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b0d14;
    --surface: #121622;
    --raised: #1a2030;
    --border: rgba(255, 255, 255, 0.08);
    --text: #eef1f7;
    --muted: #9aa6bc;
    --accent: #4e8df5;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif; background: var(--bg); color: var(--text); line-height: 1.6; padding: 24px 20px 56px; font-variant-numeric: tabular-nums; }
  .wrap { max-width: 1200px; margin: 0 auto; display: grid; gap: 16px; }
  header { padding: 20px 24px; border-radius: 14px; background: var(--surface); border: 1px solid var(--border); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
  header h1 { margin: 0; font-size: 20px; font-weight: 600; color: var(--text); letter-spacing: -0.01em; }
  .search-wrap { display: flex; align-items: center; gap: 8px; }
  .search-input { height: 34px; width: 240px; max-width: 100%; padding: 0 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.14); background: var(--raised); color: var(--text); font-size: 13px; outline: none; }
  .search-input:focus { border-color: var(--accent); }
  .search-count { font-size: 12px; color: var(--muted); white-space: nowrap; }
  .toc { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 16px; border-radius: 12px; background: var(--surface); border: 1px solid var(--border); }
  .toc a { font-size: 12px; color: var(--muted); text-decoration: none; padding: 4px 10px; border-radius: 6px; background: rgba(255,255,255,0.03); border: 1px solid var(--border); }
  .toc a:hover { color: var(--text); border-color: var(--accent); }
  .card { padding: 20px 24px; border-radius: 12px; background: var(--surface); border: 1px solid var(--border); scroll-margin-top: 16px; }
  .card h2 { margin: 0 0 12px; font-size: 16px; font-weight: 600; display: flex; align-items: center; gap: 8px; color: var(--text); }
  .badge { font-size: 11px; font-weight: 500; padding: 2px 7px; border-radius: 6px; background: rgba(78,141,245,0.18); color: #8ab6fb; }
  p { margin: 8px 0; color: var(--muted); font-size: 14px; }
  .table-wrap { overflow: auto; max-height: 70vh; margin-top: 12px; border: 1px solid var(--border); border-radius: 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { padding: 9px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
  th { position: sticky; top: 0; z-index: 1; background: var(--raised); color: var(--text); font-weight: 600; white-space: nowrap; }
  tbody tr:hover { background: rgba(78,141,245,0.08); }
  tbody tr:last-child td { border-bottom: 0; }
  tr.is-hidden { display: none; }
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>${escapeHtml(data.title)}</h1>
      ${hasTable ? `<div class="search-wrap"><input id="table-filter" class="search-input" type="search" placeholder="筛选表格关键词…" aria-label="筛选表格关键词" /><span id="table-filter-count" class="search-count"></span></div>` : ""}
    </header>
    ${tocItems ? `<nav class="toc" aria-label="目录">${tocItems}</nav>` : ""}
    ${sectionHtml}
  </div>
  ${hasTable ? `<script>
  (function(){
    var input=document.getElementById('table-filter');
    var count=document.getElementById('table-filter-count');
    var rows=[].slice.call(document.querySelectorAll('.filterable-table tbody tr'));
    function update(){
      var q=(input.value||'').trim().toLowerCase();
      var shown=0;
      for(var i=0;i<rows.length;i++){
        var hit=!q||rows[i].textContent.toLowerCase().indexOf(q)!==-1;
        rows[i].classList.toggle('is-hidden',!hit);
        if(hit)shown++;
      }
      count.textContent=q?(shown+' / '+rows.length+' 行'):('共 '+rows.length+' 行');
    }
    input.addEventListener('input',update);
    update();
  })();
  </script>` : ""}
</body>
</html>`;
    return {
      content: Buffer.from(rendered, "utf8"),
      mime: "text/html",
    };
  }
  if (data.format === "docx") {
    const paragraphs: (Paragraph | Table)[] = [
      new Paragraph({ text: data.title, heading: HeadingLevel.TITLE }),
    ];
    for (const section of data.sections) {
      if (section.heading)
        paragraphs.push(
          new Paragraph({
            text: section.heading,
            heading: HeadingLevel.HEADING_1,
          }),
        );
      for (const line of section.text.split("\n"))
        paragraphs.push(
          new Paragraph({
            children: [new TextRun(line)],
            spacing: { after: 140 },
          }),
        );
      if (section.rows.length)
        paragraphs.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: section.rows.map(
              (row) =>
                new TableRow({
                  children: row.map(
                    (v) =>
                      new TableCell({
                        children: [new Paragraph(String(v ?? ""))],
                      }),
                  ),
                }),
            ),
          }),
        );
    }
    const doc = new Document({
      creator: "XUTI 小序",
      title: data.title,
      styles: {
        default: { document: { run: { font: "Microsoft YaHei", size: 22 } } },
      },
      sections: [{ children: paragraphs }],
    });
    return {
      content: await Packer.toBuffer(doc),
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  }
  if (data.format === "xlsx") {
    const book = new ExcelJS.Workbook();
    book.creator = "XUTI 小序";
    data.sections.forEach((section, i) => {
      const name =
        (section.heading || `工作表${i + 1}`)
          .replace(/[\\/*?:[\]]/g, " ")
          .slice(0, 24) + ` ${i + 1}`;
      const sheet = book.addWorksheet(name);
      if (section.text) {
        sheet.addRow([section.text]);
        sheet.getRow(1).alignment = { wrapText: true };
      }
      for (const row of section.rows) sheet.addRow(row);
      sheet.views = [{ state: "frozen", ySplit: 1 }];
      sheet.columns.forEach((col) => {
        col.width = 24;
      });
      sheet.getRow(section.text ? 2 : 1).font = {
        bold: true,
        color: { argb: "FF435EE5" },
      };
      // All values are literal cells; supplied strings are never executed as formulas.
    });
    return {
      content: Buffer.from(await book.xlsx.writeBuffer()),
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
  }
  if (data.format === "pptx") {
    const slides = new PptxGenJS();
    slides.layout = "LAYOUT_WIDE";
    slides.author = "XUTI 小序";
    slides.subject = data.title;
    slides.title = data.title;
    for (const section of data.sections) {
      const pages = section.text.match(/[\s\S]{1,700}/g) || [""];
      for (let p = 0; p < pages.length; p++) {
        const slide = slides.addSlide();
        slide.background = { color: "F6F7FC" };
        slide.addText(section.heading || data.title, {
          x: 0.65,
          y: 0.45,
          w: 12,
          h: 0.7,
          fontFace: "Microsoft YaHei",
          fontSize: 28,
          bold: true,
          color: "435EE5",
          breakLine: false,
        });
        slide.addText(pages[p], {
          x: 0.7,
          y: 1.4,
          w: 11.9,
          h: 4.9,
          fontFace: "Microsoft YaHei",
          fontSize: 20,
          color: "25304A",
          valign: "top",
          fit: "shrink",
          breakLine: false,
        });
      }
      if (section.rows.length)
        for (let i = 0; i < section.rows.length; i += 14) {
          const slide = slides.addSlide();
          slide.addText(section.heading || data.title, {
            x: 0.6,
            y: 0.3,
            w: 12,
            h: 0.7,
            fontSize: 26,
            bold: true,
            color: "435EE5",
          });
          slide.addTable(
            section.rows
              .slice(i, i + 14)
              .map((row) => row.map((v) => ({ text: String(v ?? "") }))),
            {
              x: 0.6,
              y: 1.2,
              w: 12,
              fontFace: "Microsoft YaHei",
              fontSize: 12,
              color: "25304A",
              border: { color: "D7DCF0", pt: 1 },
              fill: { color: "F6F7FC" },
              autoPage: true,
              autoPageRepeatHeader: true,
            },
          );
        }
    }
    return {
      content: Buffer.from(
        (await slides.write({ outputType: "nodebuffer" })) as ArrayBuffer,
      ),
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    };
  }
  const text =
    data.format === "csv"
      ? "\ufeff" +
        data.sections
          .flatMap((s) => s.rows)
          .map((row) =>
            row
              .map((v) => {
                let value = String(v ?? "");
                if (/^[=+@\-\t\r]/.test(value)) value = "'" + value;
                return '"' + value.replace(/"/g, '""') + '"';
              })
              .join(","),
          )
          .join("\r\n")
      : flat();
  return {
    content: Buffer.from(text || data.title, "utf8"),
    mime:
      data.format === "csv"
        ? "text/csv"
        : data.format === "md"
          ? "text/markdown"
          : "text/plain",
  };
}
