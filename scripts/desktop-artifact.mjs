import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
export const root = path.resolve(import.meta.dirname, "..");
export const extensionFiles = [
  "README.txt",
  "manifest.json",
  "background-page.js",
  "background.js",
  "bridge-frame.js",
  "bridge-host.js",
  "popup.html",
  "popup.js",
  "rules.json",
  "icons/icon-16.png",
  "icons/icon-48.png",
  "icons/icon-128.png",
];
export const skillBundleFiles = [
  "create-xuti-ecommerce-images/SKILL.md",
  "create-xuti-ecommerce-images/agents/openai.yaml",
  "create-xuti-ecommerce-images/references/v8.3-master-control.md",
  "fashion-stylist/SKILL.md",
  "fashion-stylist/assets/outfit-brief.template.yaml",
  "fashion-stylist/assets/user-profile.template.json",
  "fashion-stylist/assets/wardrobe-item.template.json",
  "fashion-stylist/references/01-taxonomy-and-ontology.md",
  "fashion-stylist/references/02-color-and-body-rules.md",
  "fashion-stylist/references/03-ecommerce-brand-playbook.md",
  "fashion-stylist/references/04-xiaohongshu-visual-playbook.md",
  "fashion-stylist/references/05-personal-wardrobe-playbook.md",
];
export const sourceFiles = [
  "apps/desktop/XutiDesktop.cs",
  "apps/desktop/PortableSkillsSetup.cs",
  ...skillBundleFiles.map((file) => "apps/desktop/skills/" + file),
  "apps/desktop/DesktopCopilotEngine.cs",
  "apps/desktop/DesktopLivePerception.cs",
  "apps/desktop/DesktopOfflineAsr.cs",
  "apps/desktop/DesktopSkillCache.cs",
  "apps/desktop/DesktopLocalPlanner.cs",
  "apps/desktop/SkydiveHud.cs",
  "apps/desktop/SubscriptionEngines.cs",
  "apps/desktop/SubscriptionSessions.cs",
  "apps/desktop/IndependentBrowser.cs",
  "apps/desktop/MachineSetup.cs",
  "apps/desktop/XutiSetup.cs",
  "apps/desktop/IsolatedWindows.cs",
  "apps/desktop/ChildWorkspace.cs",
  ...extensionFiles.map((file) => "apps/browser-extension/" + file),
  "apps/desktop/启动子会话接单.cmd",
  "apps/desktop/启动虚拟机接单.cmd",
  "apps/desktop/DesktopExplorer.cs",
  "apps/desktop/ExplorerCopy.cs",
  "apps/desktop/FolderCreation.cs",
  "apps/desktop/FolderAttachment.cs",
  "apps/desktop/FilePlanRunner.cs",
  "apps/desktop/LocalMediaIndex.cs",
  "apps/desktop/LocalDetailStudio.cs",
  "apps/desktop/LocalPythonRunner.cs",
  "apps/desktop/scripts/retouch_batch.py",
  "apps/desktop/scripts/video_edit_batch.py",
  "apps/desktop/scripts/silent_data_batch.py",
  "apps/desktop/scripts/detail_compose_local.py",
  "apps/desktop/scripts/face_lock_local.py",
  "apps/desktop/WeCom.cs",
  "apps/desktop/CompetitorCollector.cs",
  "apps/desktop/SplashOverlay.cs",
  "apps/desktop/DesktopUpdater.cs",
  "apps/desktop/LocalSessionHub.cs",
  "apps/desktop/ChromeDevToolsBridge.cs",
  "apps/desktop/DesktopShell.cs",
  "apps/desktop/xuti-icon.png",
  "apps/desktop/app.manifest",
  "apps/desktop/启动小序.cmd",
  "apps/desktop/README.txt",
  "apps/desktop/version.json",
  "scripts/build-desktop.mjs",
  "scripts/desktop-artifact.mjs",
];
export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
export async function desktopSourceHashes() {
  return Object.fromEntries(
    await Promise.all(
      sourceFiles.map(async (file) => {
        const fullPath = path.join(root, file);
        const content = file.endsWith(".png")
          ? await fs.readFile(fullPath)
          : (await fs.readFile(fullPath, "utf8")).replace(/\r\n/g, "\n");
        return [file, sha256(content)];
      }),
    ),
  );
}
export async function verifyDesktopArtifact() {
  const release = path.join(root, "apps/desktop/release");
  const manifest = JSON.parse(
    await fs.readFile(path.join(release, "manifest.json"), "utf8"),
  );
  const config = JSON.parse(
    await fs.readFile(path.join(root, "apps/desktop/version.json"), "utf8"),
  );
  if (manifest.version !== config.version || manifest.platform !== "win-x64")
    throw new Error(
      "Desktop release metadata does not match the Windows client",
    );
  const actual = await desktopSourceHashes();
  for (const file of sourceFiles)
    if (manifest.sources[file] !== actual[file])
      throw new Error(
        `Desktop source changed: ${file}. Run pnpm build:desktop on Windows and commit the release bundle.`,
      );
  const bytes = await fs.readFile(
    path.join(release, "xuti-desktop-win-x64.zip"),
  );
  if (sha256(bytes) !== manifest.sha256)
    throw new Error("Desktop release checksum mismatch");
  const setup = await fs.readFile(path.join(release, "xuti-setup.exe"));
  if (sha256(setup) !== manifest.setupSha256)
    throw new Error("Desktop setup checksum mismatch");
  return { bytes, manifest, setup };
}
