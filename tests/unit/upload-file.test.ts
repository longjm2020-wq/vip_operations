import { afterEach, describe, expect, it, vi } from "vitest";
import { gunzipSync } from "node:zlib";
import { randomFillSync } from "node:crypto";
import { prepareUpload } from "../../apps/web/src/upload-file.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("preserves small documents and losslessly compresses large documents", async () => {
  const small = new File(["hello"], "notes.txt", { type: "text/plain" });
  expect(await prepareUpload(small)).toBe(small);
  const bytes = new Uint8Array(50 * 1024 * 1024).fill(65);
  const result = await prepareUpload(
    new File([bytes], "report.txt", { type: "text/plain" }),
  );
  expect(result.name).toBe("report.txt.gz");
  expect(result.size).toBeLessThan(50 * 1024 * 1024);
  expect(
    Buffer.compare(
      gunzipSync(Buffer.from(await result.arrayBuffer())),
      Buffer.from(bytes),
    ),
  ).toBe(0);
});

it("rejects incompressible documents instead of truncating them", async () => {
  const bytes = randomFillSync(new Uint8Array(50 * 1024 * 1024));
  await expect(
    prepareUpload(
      new File([bytes], "archive.pdf", { type: "application/pdf" }),
    ),
  ).rejects.toThrow("拆分");
}, 15000);

describe("prepareUpload mobile photo compatibility", () => {
  it("normalizes empty MIME and image/jpg files so small photos keep valid image MIME", async () => {
    const emptyMimePhoto = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "IMG_0001.JPG", {
      type: "",
    });
    const preparedEmpty = await prepareUpload(emptyMimePhoto);
    expect(preparedEmpty.type).toBe("image/jpeg");
    expect(preparedEmpty.name).toBe("IMG_0001.jpg");

    const nonStandardJpg = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "camera.jpg", {
      type: "image/jpg",
    });
    const preparedJpg = await prepareUpload(nonStandardJpg);
    expect(preparedJpg.type).toBe("image/jpeg");
  });

  it("falls back from webp to jpeg when mobile canvas.toBlob silently returns PNG", async () => {
    const largeBytes = new Uint8Array(600 * 1024);
    const largePhoto = new File([largeBytes], "iphone-photo.jpg", { type: "image/jpeg" });
    const toBlobCalls: string[] = [];
    const fillRect = vi.fn();
    const clearRect = vi.fn();
    const drawImage = vi.fn();
    const close = vi.fn();

    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 4032, height: 3024, close })),
    );
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillStyle: "", fillRect, clearRect, drawImage }),
        toBlob: (callback: (blob: Blob | null) => void, mime: string) => {
          toBlobCalls.push(mime);
          if (mime === "image/webp") {
            // 模拟 iOS Safari/微信不支持 WebP 编码而静默回退无损 PNG（超 500 KB）
            callback(new Blob([new Uint8Array(900 * 1024)], { type: "image/png" }));
            return;
          }
          callback(new Blob([new Uint8Array(180 * 1024)], { type: "image/jpeg" }));
        },
      })),
    });

    const compressed = await prepareUpload(largePhoto);
    expect(toBlobCalls).toEqual(["image/webp", "image/jpeg"]);
    expect(compressed.type).toBe("image/jpeg");
    expect(compressed.name).toBe("iphone-photo.jpg");
    expect(compressed.size).toBe(180 * 1024);
    expect(fillRect).toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("falls back to HTMLImageElement when createImageBitmap throws on mobile browsers", async () => {
    const largePhoto = new File([new Uint8Array(600 * 1024)], "android.JPG", { type: "" });
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new Error("decode failed"); }));
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:mock-photo"),
      revokeObjectURL,
    });
    vi.stubGlobal(
      "Image",
      class MockImage {
        naturalWidth = 2000;
        naturalHeight = 1500;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillStyle: "", fillRect: vi.fn(), clearRect: vi.fn(), drawImage: vi.fn() }),
        toBlob: (callback: (blob: Blob | null) => void) => {
          callback(new Blob([new Uint8Array(120 * 1024)], { type: "image/webp" }));
        },
      })),
    });

    const compressed = await prepareUpload(largePhoto);
    expect(compressed.type).toBe("image/webp");
    expect(compressed.size).toBe(120 * 1024);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-photo");
  });
});
