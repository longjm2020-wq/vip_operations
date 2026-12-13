import { test, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import JSZip from "jszip";

const release = "apps/desktop/release/";
const manifest = JSON.parse(readFileSync(release + "manifest.json", "utf8"));
const exe = readFileSync(release + "xuti-setup.exe");
const archive = readFileSync(release + "xuti-desktop-win-x64.zip");
const sha = (file: Buffer) => createHash("sha256").update(file).digest("hex");

test("the single-file setup contains the exact verified desktop release", () => {
  expect(exe.subarray(0, 2).toString()).toBe("MZ");
  expect(sha(exe)).toBe(manifest.setupSha256);
  expect(sha(archive)).toBe(manifest.sha256);
  expect(exe.includes(archive)).toBe(true);
  expect(exe.includes(Buffer.from(manifest.sha256, "utf16le"))).toBe(true);
});

test("a clean install ships native libraries, worker launchers and the complete browser extension", async () => {
  const zip = await JSZip.loadAsync(archive, { checkCRC32: true });
  for (const required of [
    "XutiDesktop.exe",
    "WebView2Loader.dll",
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "启动子会话接单.cmd",
    "启动虚拟机接单.cmd",
    "scripts/retouch_batch.py",
    "scripts/video_edit_batch.py",
    "scripts/silent_data_batch.py",
  ])
    expect(zip.file(required), required).toBeTruthy();
  for (const file of Object.keys(manifest.sources).filter((f) =>
    f.startsWith("apps/browser-extension/"),
  )) {
    const data = await zip
      .file(file.slice("apps/".length))
      ?.async("nodebuffer");
    expect(data?.equals(readFileSync(file)), file).toBe(true);
  }
  expect(
    Object.keys(zip.files).some((f) =>
      /connection\.bin|env-state\.json|WebProfile|Cookies|\.env$/i.test(f),
    ),
  ).toBe(false);
});
