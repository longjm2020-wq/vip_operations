import { afterEach, describe, expect, it, vi } from "vitest";
import {
  downloadFileViaBlobWithProgress,
  extractDownloadFileName,
  formatDownloadBytes,
  type DownloadProgressInfo,
} from "../../apps/web/src/aigc/detail-studio/download-utils.js";

describe("详情页流式下载与进度工具", () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, "document", {
      value: originalDocument,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  function installDomMocks() {
    const clicked: Array<{ href: string; download: string }> = [];
    const fakeAnchor = {
      href: "",
      download: "",
      style: { display: "" },
      click() {
        clicked.push({ href: this.href, download: this.download });
      },
      remove() {},
    };
    Object.defineProperty(globalThis, "document", {
      value: {
        createElement: () => fakeAnchor,
        body: { appendChild: () => {} },
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: { setTimeout: globalThis.setTimeout.bind(globalThis) },
      configurable: true,
      writable: true,
    });
    const revokeSpy = vi.fn();
    URL.createObjectURL = vi.fn(() => "blob:http://localhost/test-zip");
    URL.revokeObjectURL = revokeSpy;
    return { clicked, revokeSpy };
  }

  it("extractDownloadFileName 支持 UTF-8 中文编码、普通 filename、非法字符清理与回退名", () => {
    expect(
      extractDownloadFileName(
        "attachment; filename*=UTF-8''%E5%A4%A9%E7%8C%AB%E5%88%87%E7%89%87%E5%8C%85.zip",
        "fallback.zip",
      ),
    ).toBe("天猫切片包.zip");
    expect(
      extractDownloadFileName('attachment; filename="a/b:c*?.zip"', "fallback.zip"),
    ).toBe("a_b_c_.zip");
    expect(extractDownloadFileName(null, "fallback.zip")).toBe("fallback.zip");
    expect(extractDownloadFileName("attachment;", "fallback.zip")).toBe("fallback.zip");
  });

  it("formatDownloadBytes 正确格式化 B / KB / MB / GB", () => {
    expect(formatDownloadBytes(0)).toBe("0 B");
    expect(formatDownloadBytes(512)).toBe("512 B");
    expect(formatDownloadBytes(1536)).toBe("1.5 KB");
    expect(formatDownloadBytes(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(formatDownloadBytes(1.25 * 1024 * 1024 * 1024)).toBe("1.25 GB");
  });

  it("downloadFileViaBlobWithProgress 按顺序上报 waiting → downloading → saving 并保留 blobUrl", async () => {
    const { clicked, revokeSpy } = installDomMocks();
    const chunk1 = new Uint8Array([1, 2, 3, 4]);
    const chunk2 = new Uint8Array([5, 6, 7, 8, 9, 10]);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk1);
        controller.enqueue(chunk2);
        controller.close();
      },
    });
    globalThis.fetch = vi.fn(async () => {
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-length": "10",
          "content-disposition": "attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95%E5%8C%85.zip",
        },
      });
    }) as typeof fetch;

    const events: DownloadProgressInfo[] = [];
    const result = await downloadFileViaBlobWithProgress(
      "/api/v1/aigc/detail-projects/1/export-zip?platform=taobao",
      "fallback.zip",
      {
        keepBlobUrl: true,
        onProgress: (info) => events.push(info),
      },
    );

    expect(result.fileName).toBe("测试包.zip");
    expect(result.sizeBytes).toBe(10);
    expect(result.blobUrl).toBe("blob:http://localhost/test-zip");
    expect(clicked).toEqual([
      { href: "blob:http://localhost/test-zip", download: "测试包.zip" },
    ]);
    expect(revokeSpy).not.toHaveBeenCalled();
    expect(events[0]?.phase).toBe("waiting");
    expect(events.some((e) => e.phase === "downloading")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({
      phase: "saving",
      loadedBytes: 10,
      totalBytes: 10,
      percent: 100,
      fileName: "测试包.zip",
    });
  });

  it("AbortSignal 已取消时抛出 AbortError", async () => {
    installDomMocks();
    const controller = new AbortController();
    controller.abort();
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new Uint8Array([1, 2]));
        ctrl.close();
      },
    });
    globalThis.fetch = vi.fn(async () => new Response(stream, { status: 200 })) as typeof fetch;

    await expect(
      downloadFileViaBlobWithProgress("/api/test.zip", "test.zip", {
        signal: controller.signal,
      }),
    ).rejects.toThrow(/取消|abort/i);
  });
});
