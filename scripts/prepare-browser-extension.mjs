import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";

const root = path.resolve(import.meta.dirname, "..");
const sourceDir = path.join(root, "apps/browser-extension");
const downloadsDir = path.join(root, "apps/web/public/downloads");
const archiveName = "xuti-browser-extension.zip";
const releaseName = "xuti-browser-extension-release.json";
const fixedDate = new Date("2026-12-04T00:00:00Z");

const REQUIRED_FILES = [
  "manifest.json",
  "rules.json",
  "background.js",
  "bridge-host.js",
  "background-page.js",
  "bridge-frame.js",
  "popup.html",
  "popup.js",
  "README.txt",
  "icons/icon-16.png",
  "icons/icon-48.png",
  "icons/icon-128.png",
];

const EXCLUDED_FILES = new Set([
  "STORE_SUBMISSION.md",
  "README.md",
  "content-xuti.js",
  "options.html",
  "options.js",
]);

async function collectFiles(dir, base = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(full, base)));
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).replace(/\\/g, "/");
      if (!EXCLUDED_FILES.has(rel)) {
        results.push(rel);
      }
    }
  }
  return results.sort();
}

/** 将 Chrome/Edge 扩展源码目录确定性打包到 web 下载目录。 */
export async function prepareBrowserExtension() {
  const manifestRaw = await fs.readFile(
    path.join(sourceDir, "manifest.json"),
    "utf8",
  );
  const manifest = JSON.parse(manifestRaw);
  if (
    manifest.manifest_version !== 3 ||
    typeof manifest.version !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(manifest.version)
  ) {
    throw new Error("Invalid browser extension manifest.json");
  }

  const files = await collectFiles(sourceDir);
  for (const required of REQUIRED_FILES) {
    if (!files.includes(required)) {
      throw new Error(`Missing required browser extension file: ${required}`);
    }
  }

  const zip = new JSZip();
  for (const relPath of files) {
    const bytes = await fs.readFile(path.join(sourceDir, relPath));
    zip.file(relPath, bytes, { date: fixedDate });
  }

  const archiveBytes = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
  });
  const sha256 = createHash("sha256").update(archiveBytes).digest("hex");

  await fs.mkdir(downloadsDir, { recursive: true });
  await fs.writeFile(path.join(downloadsDir, archiveName), archiveBytes);
  await fs.writeFile(
    path.join(downloadsDir, releaseName),
    JSON.stringify({ version: manifest.version, sha256, files }, null, 2) + "\n",
  );
  console.log(`Prepared XUTI browser extension ${manifest.version} download`);
  return { version: manifest.version, sha256, files };
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  await prepareBrowserExtension();
}
