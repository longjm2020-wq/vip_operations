import { describe, expect, it } from "vitest";
import {
  extractClipboardFiles,
  matchAccept,
} from "../../apps/web/src/aigc/clipboard-upload.js";

/** 构造模拟剪贴板 DataTransfer 对象 */
function makeClipboardData(options: {
  items?: Array<{ kind: string; file: File | null }>;
  files?: File[];
}): DataTransfer {
  const items = options.items || [];
  const files = options.files || [];
  return {
    items: Object.assign(
      items.map((it) => ({
        kind: it.kind,
        type: it.file?.type || "",
        getAsFile: () => it.file,
      })),
      { length: items.length },
    ),
    files: Object.assign([...files], { length: files.length }),
  } as unknown as DataTransfer;
}

describe("clipboard-upload 剪贴板粘贴提取与过滤", () => {
  it("matchAccept 正确支持扩展名、MIME 与通配符", () => {
    const jpg = new File([new Uint8Array([1, 2, 3])], "look.jpg", { type: "image/jpeg" });
    const pngAnon = new File([new Uint8Array([1, 2, 3])], "", { type: "image/png" });
    const mp4 = new File([new Uint8Array([1, 2, 3])], "clip.mp4", { type: "video/mp4" });
    const txt = new File([new Uint8Array([1, 2, 3])], "note.txt", { type: "text/plain" });

    expect(matchAccept(jpg, ".jpg,.jpeg,.png,.webp")).toBe(true);
    expect(matchAccept(jpg, ".jpeg")).toBe(true);
    expect(matchAccept(pngAnon, ".jpg,.png,.webp")).toBe(true);
    expect(matchAccept(mp4, ".jpg,.png,.webp")).toBe(false);
    expect(matchAccept(mp4, ".mp4,.mov,.webm")).toBe(true);
    expect(matchAccept(txt, "image/*")).toBe(false);
  });

  it("自动为截图无名/默认名 Blob 补齐唯一可读文件名并保留扩展名", () => {
    const shot = new File([new Uint8Array([10, 20, 30, 40])], "image.png", {
      type: "image/png",
    });
    const out = extractClipboardFiles(
      makeClipboardData({
        items: [{ kind: "file", file: shot }],
        files: [shot],
      }),
      ".jpg,.jpeg,.png,.webp",
    );
    expect(out).toHaveLength(1);
    expect(out[0].name).toMatch(/^pasted-\d+-1\.png$/);
    expect(out[0].type).toBe("image/png");
  });

  it("兼容 Windows 资源管理器多文件复制并自动过滤不支持的类型", () => {
    const a = new File([new Uint8Array([1, 2, 3])], "front.jpg", { type: "image/jpeg" });
    const b = new File([new Uint8Array([4, 5, 6])], "detail.webp", { type: "image/webp" });
    const c = new File([new Uint8Array([7, 8, 9])], "draft.pdf", { type: "application/pdf" });

    const out = extractClipboardFiles(
      makeClipboardData({
        items: [
          { kind: "file", file: a },
          { kind: "file", file: b },
          { kind: "file", file: c },
        ],
        files: [a, b, c],
      }),
      ".jpg,.jpeg,.png,.webp",
    );
    expect(out.map((f) => f.name)).toEqual(["front.jpg", "detail.webp"]);
  });

  it("空剪贴板或纯文本粘贴返回空数组", () => {
    expect(extractClipboardFiles(null, ".jpg,.png")).toEqual([]);
    expect(
      extractClipboardFiles(
        makeClipboardData({ items: [{ kind: "string", file: null }] }),
        ".jpg,.png",
      ),
    ).toEqual([]);
  });
});
