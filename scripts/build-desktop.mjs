import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import JSZip from "jszip";
import sharp from "sharp";
import {
  root,
  sha256,
  sourceFiles,
  extensionFiles,
  skillBundleFiles,
  desktopSourceHashes,
} from "./desktop-artifact.mjs";

if (process.platform !== "win32")
  throw new Error(
    "Build the Windows client on Windows; web builds use the verified release bundle.",
  );
const config = JSON.parse(
  await fs.readFile(path.join(root, "apps/desktop/version.json"), "utf8"),
);
const buildRoot = path.join(root, ".local/desktop-client-build");
const build = path.join(buildRoot, `run-${Date.now()}`);
await fs.mkdir(build, { recursive: true });
if (
  !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(config.version) ||
  config.version.split(".").some((n) => Number(n) > 65534)
)
  throw new Error("Expected a three-part Windows desktop release version");
const versionSource = path.join(build, "ReleaseVersion.cs");
await fs.writeFile(
  versionSource,
  [
    `[assembly: System.Reflection.AssemblyFileVersion("${config.version}.0")]`,
    `[assembly: System.Reflection.AssemblyInformationalVersion("${config.version}")]`,
    `namespace XutiDesktop { static partial class ShellPolicy { public const string Version = "${config.version}"; } }`,
  ].join("\n") + "\n",
);
const sdkFile = path.join(buildRoot, "webview2.nupkg");
let sdk;
try {
  sdk = await fs.readFile(sdkFile);
} catch {
  /* Download once; verify before extraction. */
}
if (!sdk || sha256(sdk) !== config.sdkSha256) {
  const response = await fetch(
    `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${config.sdk}/microsoft.web.webview2.${config.sdk}.nupkg`,
    { signal: AbortSignal.timeout(90000) },
  );
  if (!response.ok)
    throw new Error(`WebView2 SDK download failed: ${response.status}`);
  sdk = Buffer.from(await response.arrayBuffer());
  if (sha256(sdk) !== config.sdkSha256)
    throw new Error("WebView2 SDK checksum mismatch");
  await fs.writeFile(sdkFile, sdk);
}
// Ship Microsoft's signed Evergreen bootstrapper inside the client for machines
// without WebView2. Review both the publisher and pinned digest before rotating.
const bootstrapPath = path.join(buildRoot, "MicrosoftEdgeWebview2Setup.exe");
const setupSource = await fs.readFile(
  path.join(root, "apps/desktop/MachineSetup.cs"),
  "utf8",
);
const expected = setupSource.match(
  /const string SetupHash="([0-9a-f]{64})"/,
)?.[1];
if (!expected) throw new Error("Missing Evergreen digest");
let bootstrap = await fs.readFile(bootstrapPath).catch(() => null);
if (!bootstrap || sha256(bootstrap) !== expected) {
  const response = await fetch(
    "https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/6bc1cc9e-830a-4e02-b84e-12837808139d/MicrosoftEdgeWebview2Setup.exe",
    { redirect: "error", signal: AbortSignal.timeout(90000) },
  );
  if (!response.ok) throw new Error("Evergreen download failed");
  bootstrap = Buffer.from(await response.arrayBuffer());
  if (sha256(bootstrap) !== expected)
    throw new Error("Evergreen checksum mismatch");
  await fs.writeFile(bootstrapPath, bootstrap);
}
const archive = await JSZip.loadAsync(sdk);
const libraries = [
  "lib/net462/Microsoft.Web.WebView2.Core.dll",
  "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
  "runtimes/win-x64/native/WebView2Loader.dll",
  "LICENSE.txt",
];
for (const name of libraries)
  await fs.writeFile(
    path.join(build, path.basename(name)),
    await archive.file(name).async("nodebuffer"),
  );
const iconSource = path.join(root, "apps/desktop/xuti-icon.png");
const iconSizes = [256, 64, 48, 32, 16];
const iconFrames = await Promise.all(
  iconSizes.map(async (size) => ({
    size,
    data: await sharp(iconSource)
      .resize(size, size, { fit: "contain", kernel: sharp.kernel.lanczos3 })
      .png({ compressionLevel: 9 })
      .toBuffer(),
  })),
);
const iconHeader = Buffer.alloc(6 + iconFrames.length * 16);
iconHeader.writeUInt16LE(1, 2);
iconHeader.writeUInt16LE(iconFrames.length, 4);
let iconOffset = iconHeader.length;
iconFrames.forEach((frame, index) => {
  const entry = 6 + index * 16;
  iconHeader.writeUInt8(frame.size === 256 ? 0 : frame.size, entry);
  iconHeader.writeUInt8(frame.size === 256 ? 0 : frame.size, entry + 1);
  iconHeader.writeUInt16LE(1, entry + 4);
  iconHeader.writeUInt16LE(32, entry + 6);
  iconHeader.writeUInt32LE(frame.data.length, entry + 8);
  iconHeader.writeUInt32LE(iconOffset, entry + 12);
  iconOffset += frame.data.length;
});
await fs.writeFile(
  path.join(build, "xuti.ico"),
  Buffer.concat([iconHeader, ...iconFrames.map((f) => f.data)]),
);
const framework = path.join(
  process.env.WINDIR || "C:/Windows",
  "Microsoft.NET/Framework64/v4.0.30319",
);
const exe = path.join(build, "XutiDesktop.exe");
const args = [
  "/nologo",
  "/target:winexe",
  "/platform:x64",
  "/optimize+",
  "/resource:" +
    path.join(root, "apps/browser-extension/background-page.js") +
    ",Xuti.Background.js",
  "/resource:" + bootstrapPath + ",Xuti.Evergreen",
  "/utf8output",
  `/win32manifest:${path.join(root, "apps/desktop/app.manifest")}`,
  `/win32icon:${path.join(build, "xuti.ico")}`,
  `/out:${exe}`,
  ...[
    "System.Net.Http.dll",
    "System.Web.Extensions.dll",
    "System.Security.dll",
    "System.Drawing.dll",
    "System.Management.dll",
    "Microsoft.CSharp.dll",
    "System.Windows.Forms.dll",
    "System.IO.Compression.dll",
    "System.IO.Compression.FileSystem.dll",
    ...[
      "WindowsBase.dll",
      "UIAutomationClient.dll",
      "UIAutomationTypes.dll",
    ].map((n) => path.join(framework, "WPF", n)),
    path.join(build, "Microsoft.Web.WebView2.Core.dll"),
    path.join(build, "Microsoft.Web.WebView2.WinForms.dll"),
  ].map((n) => `/reference:${n}`),
  path.join(root, "apps/desktop/XutiDesktop.cs"),
  path.join(root, "apps/desktop/PortableSkillsSetup.cs"),
  path.join(root, "apps/desktop/DesktopCopilotEngine.cs"),
  path.join(root, "apps/desktop/DesktopLivePerception.cs"),
  path.join(root, "apps/desktop/DesktopOfflineAsr.cs"),
  path.join(root, "apps/desktop/DesktopSkillCache.cs"),
  path.join(root, "apps/desktop/DesktopLocalPlanner.cs"),
  path.join(root, "apps/desktop/SkydiveHud.cs"),
  path.join(root, "apps/desktop/SubscriptionEngines.cs"),
  path.join(root, "apps/desktop/SubscriptionSessions.cs"),
  path.join(root, "apps/desktop/IndependentBrowser.cs"),
  path.join(root, "apps/desktop/MachineSetup.cs"),
  path.join(root, "apps/desktop/IsolatedWindows.cs"),
  path.join(root, "apps/desktop/ChildWorkspace.cs"),
  path.join(root, "apps/desktop/DesktopExplorer.cs"),
  path.join(root, "apps/desktop/ExplorerCopy.cs"),
  path.join(root, "apps/desktop/FolderCreation.cs"),
  path.join(root, "apps/desktop/FolderAttachment.cs"),
  path.join(root, "apps/desktop/FilePlanRunner.cs"),
  path.join(root, "apps/desktop/LocalMediaIndex.cs"),
  path.join(root, "apps/desktop/LocalDetailStudio.cs"),
  path.join(root, "apps/desktop/LocalPythonRunner.cs"),
  path.join(root, "apps/desktop/WeCom.cs"),
  path.join(root, "apps/desktop/CompetitorCollector.cs"),
  path.join(root, "apps/desktop/SplashOverlay.cs"),
  path.join(root, "apps/desktop/DesktopUpdater.cs"),
  path.join(root, "apps/desktop/LocalSessionHub.cs"),
  path.join(root, "apps/desktop/ChromeDevToolsBridge.cs"),
  path.join(root, "apps/desktop/DesktopShell.cs"),
  versionSource,
];
const result = spawnSync(path.join(framework, "csc.exe"), args, {
  stdio: "inherit",
  windowsHide: true,
});
if (result.error || result.status !== 0)
  throw new Error("Desktop compilation failed");
await fs.mkdir(path.join(build, "scripts"), { recursive: true });
for (const pyName of [
  "retouch_batch.py",
  "video_edit_batch.py",
  "silent_data_batch.py",
  "detail_compose_local.py",
  "face_lock_local.py",
]) {
  await fs.copyFile(
    path.join(root, "apps/desktop/scripts", pyName),
    path.join(build, "scripts", pyName),
  );
}
for (const skillFile of skillBundleFiles) {
  const destSkillPath = path.join(build, "skills", skillFile);
  await fs.mkdir(path.dirname(destSkillPath), { recursive: true });
  await fs.copyFile(
    path.join(root, "apps/desktop/skills", skillFile),
    destSkillPath,
  );
}
const test = spawnSync(exe, ["--self-test"], {
  stdio: "inherit",
  windowsHide: true,
});
if (test.error || test.status !== 0)
  throw new Error("Desktop self-test failed");
const sources = await desktopSourceHashes();
const zip = new JSZip();
const add = (name, bytes) =>
  zip.file(name, bytes, { date: new Date("2026-11-03T00:00:00Z") });
for (const name of [
  "XutiDesktop.exe",
  ...libraries.filter((n) => n.endsWith(".dll")).map((n) => path.basename(n)),
])
  add(name, await fs.readFile(path.join(build, name)));
for (const pyName of [
  "retouch_batch.py",
  "video_edit_batch.py",
  "silent_data_batch.py",
  "detail_compose_local.py",
  "face_lock_local.py",
])
  add(
    "scripts/" + pyName,
    await fs.readFile(path.join(root, "apps/desktop/scripts", pyName)),
  );
add(
  "licenses/Microsoft.Web.WebView2.txt",
  await fs.readFile(path.join(build, "LICENSE.txt")),
);
add(
  "启动小序.cmd",
  (
    await fs.readFile(path.join(root, "apps/desktop/启动小序.cmd"), "utf8")
  ).replace(/\r?\n/g, "\r\n"),
);
for (const cmd of ["启动子会话接单.cmd", "启动虚拟机接单.cmd"])
  add(
    cmd,
    (await fs.readFile(path.join(root, "apps/desktop", cmd), "utf8")).replace(
      /\r?\n/g,
      "\r\n",
    ),
  );
add(
  "source/background-page.js",
  await fs.readFile(
    path.join(root, "apps/browser-extension/background-page.js"),
  ),
);
for (const file of extensionFiles) {
  add(
    "browser-extension/" + file,
    await fs.readFile(path.join(root, "apps/browser-extension", file)),
  );
}
for (const skillFile of skillBundleFiles) {
  add(
    "skills/" + skillFile,
    (
      await fs.readFile(
        path.join(root, "apps/desktop/skills", skillFile),
        "utf8",
      )
    ).replace(/\r\n/g, "\n"),
  );
}
const readmeText = await fs.readFile(
  path.join(root, "apps/desktop/README.txt"),
  "utf8",
);
if (!readmeText.startsWith(`小序桌面端 ${config.version} `))
  throw new Error(
    `apps/desktop/README.txt header version must match apps/desktop/version.json (${config.version})`,
  );
add("使用说明.txt", readmeText);
add("source/ReleaseVersion.cs", await fs.readFile(versionSource));
for (const file of sourceFiles.filter(
  (n) =>
    n.startsWith("apps/desktop/") &&
    !n.startsWith("apps/desktop/skills/") &&
    !n.endsWith(".cmd"),
))
  add(
    "source/" + path.basename(file),
    file.endsWith(".png")
      ? await fs.readFile(path.join(root, file))
      : (await fs.readFile(path.join(root, file), "utf8")).replace(
          /\r\n/g,
          "\n",
        ),
  );
const bytes = await zip.generateAsync({
  type: "nodebuffer",
  compression: "DEFLATE",
  compressionOptions: { level: 9 },
});
const packageFile = path.join(build, "Xuti.Client.zip");
const payloadSource = path.join(build, "SetupPayload.cs");
const installer = path.join(build, "XutiSetup.exe");
await fs.writeFile(packageFile, bytes);
await fs.writeFile(
  payloadSource,
  'namespace XutiDesktop { static class Payload { public const string Sha256="' +
    sha256(bytes) +
    '"; } }',
);
const built = spawnSync(
  path.join(framework, "csc.exe"),
  [
    "/nologo",
    "/target:winexe",
    "/platform:x64",
    "/optimize+",
    "/utf8output",
    "/win32manifest:" + path.join(root, "apps/desktop/app.manifest"),
    "/win32icon:" + path.join(build, "xuti.ico"),
    "/reference:System.IO.Compression.dll",
    "/reference:System.IO.Compression.FileSystem.dll",
    "/reference:System.Windows.Forms.dll",
    "/reference:Microsoft.CSharp.dll",
    "/resource:" + packageFile + ",Xuti.Client.zip",
    "/out:" + installer,
    path.join(root, "apps/desktop/XutiSetup.cs"),
    payloadSource,
    versionSource,
  ],
  { stdio: "inherit", windowsHide: true },
);
if (built.error || built.status !== 0)
  throw new Error("Setup compilation failed");
const installed = spawnSync(installer, ["--self-test"], {
  stdio: "inherit",
  windowsHide: true,
  timeout: 60000,
});
if (installed.error || installed.status !== 0)
  throw new Error("Setup self-test failed");
const setupBytes = await fs.readFile(installer);
const release = path.join(root, "apps/desktop/release");
await fs.mkdir(release, { recursive: true });
await fs.writeFile(path.join(release, "xuti-desktop-win-x64.zip"), bytes);
await fs.writeFile(path.join(release, "xuti-setup.exe"), setupBytes);
await fs.writeFile(
  path.join(release, "manifest.json"),
  JSON.stringify(
    {
      version: config.version,
      platform: "win-x64",
      sha256: sha256(bytes),
      setupSha256: sha256(setupBytes),
      sources,
    },
    null,
    2,
  ) + "\n",
);
console.log(
  `Windows desktop ${config.version}: ${bytes.length} bytes, compiled and self-tested.`,
);
await fs.writeFile(
  path.join(buildRoot, "latest.json"),
  JSON.stringify({ executable: exe }),
);
console.log(`Executable: ${exe}`);
