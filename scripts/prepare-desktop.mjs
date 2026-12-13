import fs from "node:fs/promises";
import path from "node:path";
import { root, verifyDesktopArtifact } from "./desktop-artifact.mjs";
import { prepareMacFinder } from "./mac-finder-artifact.mjs";
const { bytes, manifest, setup } = await verifyDesktopArtifact();
const destination = path.join(root, "apps/web/public/downloads");
await fs.mkdir(destination, { recursive: true });
await fs.writeFile(path.join(destination, "xuti-desktop.zip"), bytes);
await fs.writeFile(path.join(destination, "xuti-setup.exe"), setup);
const { version, platform, sha256 } = manifest;
await fs.writeFile(
  path.join(destination, "xuti-setup-release.json"),
  JSON.stringify({ version, platform, sha256: manifest.setupSha256 }) + "\n",
);
await fs.writeFile(
  path.join(destination, "xuti-desktop-release.json"),
  JSON.stringify({ version, platform, sha256 }) + "\n",
);
console.log(`Prepared verified Windows desktop ${manifest.version} download`);
await prepareMacFinder();
