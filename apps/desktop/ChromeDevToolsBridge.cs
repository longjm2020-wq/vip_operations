// .NET Framework 4.8 / C# 5 strict syntax.
// Automatic per-user portable provisioning and controlled stdio bridge for official chrome-devtools-mcp.
// Zero hardcoded workstation paths, zero global PATH/npm dependencies, zero filePath exposure to WebView2.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace XutiDesktop {
static class ChromeDevToolsBridge {
    const string NodeVersion = "v24.24.0";
    const string NodeZipRoot = "node-v24.24.0-win-x64/";
    const string NodeZipSha256 = "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc";
    static readonly string[] NodeUrls = {
        "https://npmmirror.com/mirrors/node/v24.24.0/node-v24.24.0-win-x64.zip",
        "https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip"
    };

    const string McpVersion = "1.17.0";
    const string McpTgzSha512 = "6a4e348a9dd0e61a7d538e43b5ae2728cd6b986d4f84a3bae89a10bd1d6309d7ea2bc9bf1d63f11215c2f4b653e1555e9c052436391f9d80a3ae2b17e77ac73e";
    static readonly string[] McpUrls = {
        "https://registry.npmmirror.com/chrome-devtools-mcp/-/chrome-devtools-mcp-1.17.0.tgz",
        "https://registry.npmjs.org/chrome-devtools-mcp/-/chrome-devtools-mcp-1.17.0.tgz"
    };
    const string McpEntryRelative = @"out\Default\gen\src\bin\chrome-devtools-mcp.js";
    const string McpMainRelative = @"out\Default\gen\src\bin\chrome-devtools-mcp-main.js";

    const string ModeStandalone = "standalone";
    const string ModeAutoConnect = "autoconnect";

    static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
    static readonly HashSet<string> AllowedTools = new HashSet<string>(StringComparer.Ordinal) {
        "list_pages", "new_page", "navigate_page", "select_page", "close_page", "wait_for",
        "take_snapshot", "take_screenshot",
        "list_console_messages", "get_console_message",
        "list_network_requests", "get_network_request",
        "performance_start_trace", "performance_stop_trace", "performance_analyze_insight",
        "lighthouse_audit", "get_css_styles",
        "click", "fill", "fill_form", "hover", "press_key", "type_text", "handle_dialog",
        "resize_page", "emulate"
    };
    static readonly HashSet<string> ForbiddenArgKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "filePath", "filePaths"
    };
    static readonly string[] AllowedActions = {
        "chrome-devtools-status",
        "chrome-devtools-retry",
        "chrome-devtools-mode",
        "chrome-devtools-reset",
        "chrome-devtools-call"
    };

    static readonly object StateLock = new object();
    static readonly object SessionLock = new object();
    static string runtimeState = "idle";
    static string runtimeStage = "正在准备原版 Chrome 调试引擎…";
    static int runtimeProgress = 0;
    static string runtimeError = "";
    static int warmupInFlight = 0;

    static McpSession activeSession;
    static readonly System.Threading.Timer IdleSweepTimer = new System.Threading.Timer(OnIdleSweep, null, 60000, 60000);

    static string RootDir {
        get {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Xuti",
                "ChromeDevTools"
            );
        }
    }
    static string NodeExePath(string root) {
        return Path.Combine(root, "node", NodeVersion, "node.exe");
    }
    static string NodeReadyMarker(string root) {
        return Path.Combine(root, "node", NodeVersion, ".node-ready");
    }
    static string McpDir(string root) {
        return Path.Combine(root, "mcp", McpVersion);
    }
    static string McpEntryPath(string root) {
        return Path.Combine(McpDir(root), McpEntryRelative);
    }
    static string McpReadyMarker(string root) {
        return Path.Combine(McpDir(root), ".ready-" + McpVersion);
    }
    static string ProfileDir(string root) {
        return Path.Combine(root, "profile");
    }
    static string ModeFile(string root) {
        return Path.Combine(root, "mode.txt");
    }

    static JavaScriptSerializer NewSerializer() {
        return new JavaScriptSerializer { MaxJsonLength = 24000000, RecursionLimit = 64 };
    }

    static void SetStatus(string state, string stage, int progress, string error) {
        lock (StateLock) {
            runtimeState = state;
            runtimeStage = stage ?? "";
            runtimeProgress = progress < 0 ? 0 : (progress > 100 ? 100 : progress);
            runtimeError = error ?? "";
        }
    }

    static bool IsNodeReady(string root) {
        string exe = NodeExePath(root);
        string marker = NodeReadyMarker(root);
        try {
            if (!File.Exists(exe) || !File.Exists(marker)) return false;
            return new FileInfo(exe).Length > 20L * 1024L * 1024L;
        } catch {
            return false;
        }
    }

    static bool IsMcpReady(string root) {
        string entry = McpEntryPath(root);
        string mainFile = Path.Combine(McpDir(root), McpMainRelative);
        string marker = McpReadyMarker(root);
        try {
            if (!File.Exists(entry) || !File.Exists(mainFile) || !File.Exists(marker)) return false;
            return new FileInfo(entry).Length > 100L && new FileInfo(mainFile).Length > 1024L;
        } catch {
            return false;
        }
    }

    static bool IsRuntimeReady(string root) {
        return IsNodeReady(root) && IsMcpReady(root);
    }

    public static string GetMode() {
        try {
            string path = ModeFile(RootDir);
            if (File.Exists(path)) {
                string text = (File.ReadAllText(path, Utf8NoBom) ?? "").Trim().ToLowerInvariant();
                if (text == ModeAutoConnect) return ModeAutoConnect;
            }
        } catch {
        }
        return ModeStandalone;
    }

    public static void SetMode(string mode) {
        string normalized = (mode ?? "").Trim().ToLowerInvariant();
        if (normalized != ModeStandalone && normalized != ModeAutoConnect) {
            throw new InvalidOperationException("不支持的浏览器连接模式。");
        }
        string root = RootDir;
        Directory.CreateDirectory(root);
        File.WriteAllText(ModeFile(root), normalized, Utf8NoBom);
        StopAll();
    }

    public sealed class ChromeInfo {
        public bool Installed;
        public string Path;
        public string Version;
        public int Major;
        public bool SupportsAutoConnect;
    }

    static string NormalizeCandidatePath(string raw) {
        if (String.IsNullOrWhiteSpace(raw)) return "";
        string cleaned = raw.Trim().Trim('"');
        if (cleaned.Length == 0) return "";
        if (!cleaned.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return "";
        return cleaned;
    }

    static string ReadAppPath(RegistryKey hive) {
        try {
            using (RegistryKey key = hive.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe")) {
                if (key == null) return "";
                string value = key.GetValue(null) as string;
                return NormalizeCandidatePath(value);
            }
        } catch {
            return "";
        }
    }

    public static ChromeInfo DetectChrome() {
        var candidates = new List<string>();
        string regUser = ReadAppPath(Registry.CurrentUser);
        if (regUser.Length > 0) candidates.Add(regUser);
        string regMachine = ReadAppPath(Registry.LocalMachine);
        if (regMachine.Length > 0) candidates.Add(regMachine);

        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        if (!String.IsNullOrEmpty(pf)) candidates.Add(Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"));
        string pfx86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        if (!String.IsNullOrEmpty(pfx86)) candidates.Add(Path.Combine(pfx86, @"Google\Chrome\Application\chrome.exe"));
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (!String.IsNullOrEmpty(local)) candidates.Add(Path.Combine(local, @"Google\Chrome\Application\chrome.exe"));

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string candidate in candidates) {
            if (String.IsNullOrEmpty(candidate) || !seen.Add(candidate)) continue;
            try {
                if (!File.Exists(candidate)) continue;
                FileVersionInfo info = FileVersionInfo.GetVersionInfo(candidate);
                string version = (info.ProductVersion ?? info.FileVersion ?? "").Trim();
                int major = 0;
                Match m = Regex.Match(version, @"^(\d+)");
                if (m.Success) int.TryParse(m.Groups[1].Value, out major);
                return new ChromeInfo {
                    Installed = true,
                    Path = candidate,
                    Version = version,
                    Major = major,
                    SupportsAutoConnect = major >= 144
                };
            } catch {
            }
        }
        return new ChromeInfo { Installed = false, Path = "", Version = "", Major = 0, SupportsAutoConnect = false };
    }

    static string ComputeHashHex(string filePath, bool sha512) {
        using (HashAlgorithm algo = sha512 ? (HashAlgorithm)new SHA512Cng() : new SHA256Cng())
        using (FileStream fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 131072, FileOptions.SequentialScan)) {
            byte[] hash = algo.ComputeHash(fs);
            return BitConverter.ToString(hash).Replace("-", "").ToLowerInvariant();
        }
    }

    static void DownloadWithFallback(string[] urls, string targetFile, string expectedHash, bool sha512, int baseProgress, int spanProgress, string label) {
        Exception lastError = null;
        string tmp = targetFile + ".downloading";
        for (int i = 0; i < urls.Length; i++) {
            string url = urls[i];
            try {
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.AllowAutoRedirect = true;
                req.MaximumAutomaticRedirections = 5;
                req.UserAgent = "XutiDesktop/" + ShellPolicy.Version;
                req.Timeout = 180000;
                req.ReadWriteTimeout = 180000;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse()) {
                    if (resp.StatusCode != HttpStatusCode.OK) {
                        throw new IOException("HTTP " + (int)resp.StatusCode);
                    }
                    long total = resp.ContentLength;
                    int lastReported = -1;
                    using (Stream src = resp.GetResponseStream())
                    using (FileStream dst = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None, 131072)) {
                        byte[] buf = new byte[131072];
                        long written = 0;
                        int read;
                        while ((read = src.Read(buf, 0, buf.Length)) > 0) {
                            dst.Write(buf, 0, read);
                            written += read;
                            if (written > 150L * 1024L * 1024L) {
                                throw new InvalidDataException("下载文件超过预期大小限制。");
                            }
                            if (total > 0) {
                                int pct = (int)(100L * written / total);
                                if (pct != lastReported && (pct % 5 == 0 || pct == 100)) {
                                    lastReported = pct;
                                    SetStatus(
                                        "preparing",
                                        "正在自动配置原版 Chrome 引擎（" + label + " " + pct + "%）…",
                                        baseProgress + (spanProgress * pct / 100),
                                        ""
                                    );
                                }
                            }
                        }
                    }
                }
                SetStatus("preparing", "正在校验 " + label + " 完整性…", baseProgress + spanProgress, "");
                string actual = ComputeHashHex(tmp, sha512);
                if (!String.Equals(actual, expectedHash, StringComparison.OrdinalIgnoreCase)) {
                    try { File.Delete(tmp); } catch { }
                    throw new InvalidDataException(label + " 校验未通过，已自动丢弃异常文件。");
                }
                if (File.Exists(targetFile)) File.Delete(targetFile);
                File.Move(tmp, targetFile);
                return;
            } catch (Exception ex) {
                lastError = ex;
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
            }
        }
        throw new IOException("自动下载 " + label + " 失败，请检查网络连接后重试。（" + (lastError != null ? lastError.Message : "网络不可达") + "）");
    }

    static string SanitizeTarRelativePath(string rawEntryName) {
        if (String.IsNullOrEmpty(rawEntryName)) return "";
        string normalized = rawEntryName.Replace('\\', '/');
        while (normalized.StartsWith("./", StringComparison.Ordinal)) {
            normalized = normalized.Substring(2);
        }
        normalized = normalized.TrimStart('/');
        if (normalized.StartsWith("package/", StringComparison.Ordinal)) {
            normalized = normalized.Substring("package/".Length);
        }
        if (normalized.Length == 0 || normalized.EndsWith("/", StringComparison.Ordinal)) return "";
        if (normalized.Contains(":") || normalized.IndexOf('\0') >= 0) {
            throw new InvalidDataException("压缩包包含非法文件路径。");
        }
        string[] parts = normalized.Split('/');
        var clean = new List<string>();
        foreach (string part in parts) {
            if (part.Length == 0 || part == ".") continue;
            if (part == "..") throw new InvalidDataException("压缩包包含越界路径。");
            clean.Add(part);
        }
        if (clean.Count == 0) return "";
        return String.Join(Path.DirectorySeparatorChar.ToString(), clean.ToArray());
    }

    static void CopyExact(Stream src, Stream dst, long length) {
        byte[] buffer = new byte[65536];
        long remaining = length;
        while (remaining > 0) {
            int want = (int)Math.Min(remaining, buffer.Length);
            int n = src.Read(buffer, 0, want);
            if (n <= 0) throw new EndOfStreamException("压缩包提前结束。");
            if (dst != null) dst.Write(buffer, 0, n);
            remaining -= n;
        }
    }

    static int ReadExact(Stream src, byte[] buffer, int count) {
        int total = 0;
        while (total < count) {
            int n = src.Read(buffer, total, count - total);
            if (n <= 0) break;
            total += n;
        }
        return total;
    }

    static long ParseTarOctal(byte[] header, int offset, int length) {
        string s = Encoding.ASCII.GetString(header, offset, length).Trim('\0', ' ');
        if (s.Length == 0) return 0;
        return Convert.ToInt64(s, 8);
    }

    static string ReadTarAscii(byte[] header, int offset, int length) {
        int end = offset;
        int limit = offset + length;
        while (end < limit && header[end] != 0) end++;
        return Encoding.UTF8.GetString(header, offset, end - offset);
    }

    static string ParsePaxPath(byte[] data) {
        string text = Encoding.UTF8.GetString(data);
        int pos = 0;
        while (pos < text.Length) {
            int space = text.IndexOf(' ', pos);
            if (space <= pos) break;
            int len;
            if (!Int32.TryParse(text.Substring(pos, space - pos), out len) || len <= 0) break;
            int nextPos = pos + len;
            if (nextPos > text.Length) break;
            string record = text.Substring(space + 1, Math.Max(0, nextPos - space - 1)).TrimEnd('\n');
            if (record.StartsWith("path=", StringComparison.Ordinal)) {
                return record.Substring("path=".Length);
            }
            pos = nextPos;
        }
        return null;
    }

    // Safely extract regular files from a gzipped POSIX tar archive with USTAR/PAX/GNU long name support.
    static void ExtractTarGzSafe(Stream gzipStream, string targetDir) {
        string fullRoot = Path.GetFullPath(targetDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        Directory.CreateDirectory(targetDir);
        using (var gz = new GZipStream(gzipStream, CompressionMode.Decompress, true)) {
            byte[] header = new byte[512];
            string nextLongName = null;
            string nextPaxPath = null;
            while (true) {
                int got = ReadExact(gz, header, 512);
                if (got == 0) break;
                if (got < 512) throw new InvalidDataException("TAR 文件头不完整。");
                bool allZero = true;
                for (int i = 0; i < 512; i++) {
                    if (header[i] != 0) { allZero = false; break; }
                }
                if (allZero) break;

                long size = ParseTarOctal(header, 124, 12);
                char typeFlag = (char)header[156];
                long pad = (512 - (size % 512)) % 512;

                if (typeFlag == 'L') {
                    byte[] nameBytes = new byte[size];
                    using (var ms = new MemoryStream(nameBytes)) CopyExact(gz, ms, size);
                    if (pad > 0) CopyExact(gz, null, pad);
                    nextLongName = Encoding.UTF8.GetString(nameBytes).TrimEnd('\0', '\r', '\n');
                    continue;
                }
                if (typeFlag == 'x') {
                    byte[] paxBytes = new byte[size];
                    using (var ms = new MemoryStream(paxBytes)) CopyExact(gz, ms, size);
                    if (pad > 0) CopyExact(gz, null, pad);
                    string p = ParsePaxPath(paxBytes);
                    if (!String.IsNullOrEmpty(p)) nextPaxPath = p;
                    continue;
                }

                string rawName;
                if (!String.IsNullOrEmpty(nextPaxPath)) {
                    rawName = nextPaxPath;
                } else if (!String.IsNullOrEmpty(nextLongName)) {
                    rawName = nextLongName;
                } else {
                    string namePart = ReadTarAscii(header, 0, 100);
                    string prefixPart = ReadTarAscii(header, 345, 155);
                    rawName = prefixPart.Length > 0 ? (prefixPart + "/" + namePart) : namePart;
                }
                nextLongName = null;
                nextPaxPath = null;

                bool isRegular = (typeFlag == '\0' || typeFlag == '0');
                if (!isRegular) {
                    if (size > 0) CopyExact(gz, null, size);
                    if (pad > 0) CopyExact(gz, null, pad);
                    continue;
                }

                string relPath = SanitizeTarRelativePath(rawName);
                if (relPath.Length == 0) {
                    if (size > 0) CopyExact(gz, null, size);
                    if (pad > 0) CopyExact(gz, null, pad);
                    continue;
                }

                string destPath = Path.GetFullPath(Path.Combine(targetDir, relPath));
                if (!destPath.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)) {
                    throw new InvalidDataException("检测到非法解压目标路径。");
                }
                string parent = Path.GetDirectoryName(destPath);
                if (!String.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                using (var dst = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None)) {
                    if (size > 0) CopyExact(gz, dst, size);
                }
                if (pad > 0) CopyExact(gz, null, pad);
            }
        }
    }

    static bool PrepareCore(Func<bool> nodeReady, Action installNode, Func<bool> mcpReady, Action installMcp) {
        bool changed = false;
        if (!nodeReady()) {
            installNode();
            if (!nodeReady()) throw new InvalidOperationException("便携 Node.js 运行时配置未完成，请重试。");
            changed = true;
        }
        if (!mcpReady()) {
            installMcp();
            if (!mcpReady()) throw new InvalidOperationException("Chrome DevTools MCP 组件配置未完成，请重试。");
            changed = true;
        }
        return changed;
    }

    static void InstallNode(string root) {
        string targetDir = Path.Combine(root, "node", NodeVersion);
        string exePath = NodeExePath(root);
        string markerPath = NodeReadyMarker(root);
        Directory.CreateDirectory(targetDir);
        string zipPath = Path.Combine(root, "node-" + NodeVersion + ".zip");
        string partialExe = exePath + ".partial";
        try {
            DownloadWithFallback(NodeUrls, zipPath, NodeZipSha256, false, 5, 55, "便携运行时 Node.js");
            SetStatus("preparing", "正在展开便携运行时 Node.js…", 62, "");
            try { if (File.Exists(partialExe)) File.Delete(partialExe); } catch { }
            using (ZipArchive zip = ZipFile.OpenRead(zipPath)) {
                ZipArchiveEntry entry = zip.GetEntry(NodeZipRoot + "node.exe");
                if (entry == null) {
                    throw new InvalidDataException("Node.js 压缩包中未找到 node.exe。");
                }
                entry.ExtractToFile(partialExe, true);
            }
            if (File.Exists(exePath)) File.Delete(exePath);
            File.Move(partialExe, exePath);
            File.WriteAllText(markerPath, NodeVersion, Utf8NoBom);
        } finally {
            try { if (File.Exists(partialExe)) File.Delete(partialExe); } catch { }
            try { if (File.Exists(zipPath)) File.Delete(zipPath); } catch { }
        }
    }

    static void InstallMcp(string root) {
        string mcpBase = Path.Combine(root, "mcp");
        string targetDir = McpDir(root);
        string tgzPath = Path.Combine(root, "chrome-devtools-mcp-" + McpVersion + ".tgz");
        string tempDir = Path.Combine(mcpBase, ".tmp-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(mcpBase);
        try {
            DownloadWithFallback(McpUrls, tgzPath, McpTgzSha512, true, 65, 25, "原版 Chrome MCP 引擎");
            SetStatus("preparing", "正在部署原版 Chrome MCP 引擎…", 92, "");
            Directory.CreateDirectory(tempDir);
            using (FileStream fs = File.OpenRead(tgzPath)) {
                ExtractTarGzSafe(fs, tempDir);
            }
            string stagedEntry = Path.Combine(tempDir, McpEntryRelative);
            string stagedMain = Path.Combine(tempDir, McpMainRelative);
            if (!File.Exists(stagedEntry) || !File.Exists(stagedMain)) {
                throw new InvalidDataException("MCP 引擎包缺少启动入口文件。");
            }
            File.WriteAllText(Path.Combine(tempDir, ".ready-" + McpVersion), McpVersion, Utf8NoBom);
            if (Directory.Exists(targetDir)) {
                string oldDir = targetDir + ".old-" + Guid.NewGuid().ToString("N");
                Directory.Move(targetDir, oldDir);
                Directory.Move(tempDir, targetDir);
                try { Directory.Delete(oldDir, true); } catch { }
            } else {
                Directory.Move(tempDir, targetDir);
            }
        } finally {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true); } catch { }
            try { if (File.Exists(tgzPath)) File.Delete(tgzPath); } catch { }
        }
    }

    public static void EnsureReadySync(string root) {
        if (IsRuntimeReady(root)) {
            SetStatus("ready", "原版 Chrome 引擎已自动就绪", 100, "");
            return;
        }
        Directory.CreateDirectory(root);
        using (var gate = new Mutex(false, @"Local\XutiChromeDevToolsSetup")) {
            bool owned = false;
            try {
                try { owned = gate.WaitOne(TimeSpan.FromMinutes(6)); } catch (AbandonedMutexException) { owned = true; }
                if (!owned) throw new TimeoutException("另一个小序窗口正在配置 Chrome 引擎，请稍后重试。");
                SetStatus("preparing", "正在为本机自动配置原版 Chrome 引擎（免手工安装）…", 3, "");
                PrepareCore(
                    delegate { return IsNodeReady(root); },
                    delegate { InstallNode(root); },
                    delegate { return IsMcpReady(root); },
                    delegate { InstallMcp(root); }
                );
                SetStatus("ready", "原版 Chrome 引擎已自动就绪", 100, "");
            } finally {
                if (owned) gate.ReleaseMutex();
            }
        }
    }

    public static void Warmup(bool retry) {
        string root = RootDir;
        if (IsRuntimeReady(root)) {
            SetStatus("ready", "原版 Chrome 引擎已自动就绪", 100, "");
            return;
        }
        lock (StateLock) {
            if (!retry && runtimeState == "error") return;
            if (warmupInFlight == 1) return;
            warmupInFlight = 1;
            runtimeState = "preparing";
            runtimeStage = "正在为这台电脑自动准备原版 Chrome 引擎…";
            runtimeProgress = 2;
            runtimeError = "";
        }
        Task.Run(delegate {
            try {
                EnsureReadySync(root);
            } catch (Exception ex) {
                SetStatus("error", "原版 Chrome 引擎自动配置未完成", 0, TranslateFriendlyError(ex.Message));
            } finally {
                lock (StateLock) { warmupInFlight = 0; }
            }
        });
    }

    static string TranslateFriendlyError(string raw) {
        string text = (raw ?? "").Trim();
        if (text.Length == 0) return "连接原版 Chrome 失败，请稍后重试。";
        if (text.IndexOf("DevToolsActivePort", StringComparison.OrdinalIgnoreCase) >= 0 ||
            text.IndexOf("ECONNREFUSED", StringComparison.OrdinalIgnoreCase) >= 0 ||
            text.IndexOf("Could not connect", StringComparison.OrdinalIgnoreCase) >= 0 ||
            text.IndexOf("autoConnect", StringComparison.OrdinalIgnoreCase) >= 0) {
            return "无法连接到你正在运行的日常 Chrome：请先打开 Chrome，在地址栏访问 chrome://inspect/#remote-debugging 允许远程调试，并在顶部弹窗点击「允许」。";
        }
        if (text.IndexOf("ENOENT", StringComparison.OrdinalIgnoreCase) >= 0 &&
            text.IndexOf("chrome", StringComparison.OrdinalIgnoreCase) >= 0) {
            return "未检测到 Google Chrome 浏览器，请先安装原版 Chrome 后重试。";
        }
        if (text.IndexOf("Target closed", StringComparison.OrdinalIgnoreCase) >= 0) {
            return "Chrome 窗口已关闭或未能启动，请重试或点击「重置连接」。";
        }
        if (text.Length > 280) text = text.Substring(0, 280) + "…";
        return text;
    }

    public static Dictionary<string, object> GetStatusSnapshot() {
        string root = RootDir;
        ChromeInfo chrome = DetectChrome();
        bool readyNow = IsRuntimeReady(root);
        string state;
        string stage;
        int progress;
        string error;
        lock (StateLock) {
            if (readyNow && runtimeState != "preparing") {
                runtimeState = "ready";
                runtimeStage = "原版 Chrome 引擎已自动就绪";
                runtimeProgress = 100;
                runtimeError = "";
            }
            state = runtimeState;
            stage = runtimeStage;
            progress = runtimeProgress;
            error = runtimeError;
        }
        if (!readyNow && state == "idle") {
            stage = "首次使用将自动为本机下载并配置便携运行时（无需安装 Node.js）";
        }
        return new Dictionary<string, object> {
            { "state", state },
            { "stage", stage },
            { "progress", progress },
            { "error", error },
            { "ready", readyNow },
            { "mode", GetMode() },
            { "mcpVersion", McpVersion },
            { "nodeVersion", NodeVersion },
            { "chromeInstalled", chrome.Installed },
            { "chromeVersion", chrome.Version },
            { "supportsAutoConnect", chrome.SupportsAutoConnect }
        };
    }

    public static string EnvironmentSummary() {
        ChromeInfo chrome = DetectChrome();
        bool ready = IsRuntimeReady(RootDir);
        return "ChromeDevTools: " + (ready ? "ready" : "pending") +
            " (MCP " + McpVersion + ", mode=" + GetMode() +
            ", Chrome=" + (chrome.Installed ? chrome.Version : "missing") + ")";
    }

    sealed class McpSession : IDisposable {
        public readonly string Mode;
        readonly Process process;
        readonly StreamWriter stdin;
        readonly StreamReader stdout;
        readonly object ioLock = new object();
        readonly object stderrLock = new object();
        readonly List<string> stderrTail = new List<string>();
        int nextId = 1;
        DateTime lastUsedUtc = DateTime.UtcNow;
        bool disposed;

        public bool IsAlive {
            get {
                try { return !disposed && process != null && !process.HasExited; }
                catch { return false; }
            }
        }

        public bool IsIdleExpired {
            get { return (DateTime.UtcNow - lastUsedUtc).TotalMinutes >= 10; }
        }

        public McpSession(string root, string mode, ChromeInfo chrome) {
            Mode = mode;
            string nodeExe = NodeExePath(root);
            string entryJs = McpEntryPath(root);
            var argParts = new List<string>();
            argParts.Add(QuoteArg(entryJs));
            argParts.Add("--no-usage-statistics");
            if (mode == ModeAutoConnect) {
                if (!chrome.Installed || !chrome.SupportsAutoConnect) {
                    throw new InvalidOperationException("直连日常 Chrome 模式需要 Chrome 144 及以上版本，请升级 Chrome 或切换回「独立干净 Chrome」模式。");
                }
                argParts.Add("--autoConnect");
            } else {
                if (!chrome.Installed) {
                    throw new InvalidOperationException("未检测到原版 Google Chrome，请先安装 Google Chrome 后再试。");
                }
                string profile = ProfileDir(root);
                Directory.CreateDirectory(profile);
                argParts.Add("--userDataDir=" + QuoteArg(profile));
                argParts.Add("--executablePath=" + QuoteArg(chrome.Path));
            }

            var psi = new ProcessStartInfo {
                FileName = nodeExe,
                Arguments = String.Join(" ", argParts.ToArray()),
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
                StandardOutputEncoding = Utf8NoBom,
                StandardErrorEncoding = Utf8NoBom
            };
            psi.EnvironmentVariables["CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS"] = "1";
            psi.EnvironmentVariables["CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS"] = "1";

            process = new Process { StartInfo = psi };
            process.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) {
                if (String.IsNullOrWhiteSpace(e.Data)) return;
                lock (stderrLock) {
                    stderrTail.Add(e.Data.Trim());
                    while (stderrTail.Count > 20) stderrTail.RemoveAt(0);
                }
            };
            if (!process.Start()) {
                throw new InvalidOperationException("未能启动原版 Chrome MCP 进程。");
            }
            process.BeginErrorReadLine();
            stdin = new StreamWriter(process.StandardInput.BaseStream, Utf8NoBom) { AutoFlush = true, NewLine = "\n" };
            stdout = new StreamReader(process.StandardOutput.BaseStream, Utf8NoBom);

            Handshake();
        }

        static string QuoteArg(string val) {
            return "\"" + (val ?? "").Replace("\"", "\\\"") + "\"";
        }

        string RecentStderr() {
            lock (stderrLock) {
                if (stderrTail.Count == 0) return "";
                return String.Join(" | ", stderrTail.ToArray());
            }
        }

        void Handshake() {
            var initParams = new Dictionary<string, object> {
                { "protocolVersion", "2024-11-05" },
                { "capabilities", new Dictionary<string, object>() },
                { "clientInfo", new Dictionary<string, object> { { "name", "xuti-desktop" }, { "version", ShellPolicy.Version } } }
            };
            SendRequest("initialize", initParams, 20000);
            var notif = new Dictionary<string, object> {
                { "jsonrpc", "2.0" },
                { "method", "notifications/initialized" }
            };
            stdin.WriteLine(NewSerializer().Serialize(notif));
            lastUsedUtc = DateTime.UtcNow;
        }

        Dictionary<string, object> SendRequest(string method, object parameters, int timeoutMs) {
            lock (ioLock) {
                if (!IsAlive) {
                    throw new InvalidOperationException(TranslateFriendlyError("MCP 会话已退出：" + RecentStderr()));
                }
                int id = nextId++;
                var req = new Dictionary<string, object> {
                    { "jsonrpc", "2.0" },
                    { "id", id },
                    { "method", method },
                    { "params", parameters }
                };
                string payload = NewSerializer().Serialize(req);
                stdin.WriteLine(payload);

                DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
                JavaScriptSerializer serializer = NewSerializer();
                while (true) {
                    int remaining = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
                    if (remaining <= 0) {
                        throw new TimeoutException("操作原版 Chrome 超时，请稍后重试或点击「重置连接」。");
                    }
                    Task<string> readTask = stdout.ReadLineAsync();
                    if (!readTask.Wait(remaining)) {
                        throw new TimeoutException("操作原版 Chrome 超时，请稍后重试或点击「重置连接」。");
                    }
                    string line = readTask.Result;
                    if (line == null) {
                        throw new InvalidOperationException(TranslateFriendlyError("MCP 连接意外中断：" + RecentStderr()));
                    }
                    string trimmed = line.Trim();
                    if (!trimmed.StartsWith("{", StringComparison.Ordinal)) continue;
                    Dictionary<string, object> msg;
                    try {
                        msg = serializer.DeserializeObject(trimmed) as Dictionary<string, object>;
                    } catch {
                        continue;
                    }
                    if (msg == null || !msg.ContainsKey("id")) continue;
                    int respId;
                    if (!Int32.TryParse(Convert.ToString(msg["id"]), out respId) || respId != id) continue;
                    lastUsedUtc = DateTime.UtcNow;
                    if (msg.ContainsKey("error") && msg["error"] != null) {
                        Dictionary<string, object> errObj = msg["error"] as Dictionary<string, object>;
                        string errMsg = errObj != null ? AssistantForm.S(errObj, "message") : Convert.ToString(msg["error"]);
                        throw new InvalidOperationException(TranslateFriendlyError(errMsg));
                    }
                    Dictionary<string, object> res = msg.ContainsKey("result") ? msg["result"] as Dictionary<string, object> : null;
                    return res ?? new Dictionary<string, object>();
                }
            }
        }

        public Dictionary<string, object> CallTool(string toolName, Dictionary<string, object> args) {
            int timeoutMs = (toolName == "lighthouse_audit" || toolName == "performance_stop_trace" || toolName == "new_page" || toolName == "list_pages") ? 90000 : 60000;
            var callParams = new Dictionary<string, object> {
                { "name", toolName },
                { "arguments", args ?? new Dictionary<string, object>() }
            };
            return SendRequest("tools/call", callParams, timeoutMs);
        }

        public void Dispose() {
            if (disposed) return;
            disposed = true;
            try { if (stdin != null) stdin.Dispose(); } catch { }
            try {
                if (process != null) {
                    if (!process.HasExited) {
                        try { process.Kill(); } catch { }
                        try { process.WaitForExit(3000); } catch { }
                    }
                    process.Dispose();
                }
            } catch { }
        }
    }

    static void OnIdleSweep(object state) {
        lock (SessionLock) {
            if (activeSession != null && (!activeSession.IsAlive || activeSession.IsIdleExpired)) {
                try { activeSession.Dispose(); } catch { }
                activeSession = null;
            }
        }
    }

    public static void StopAll() {
        lock (SessionLock) {
            if (activeSession != null) {
                try { activeSession.Dispose(); } catch { }
                activeSession = null;
            }
        }
    }

    static McpSession GetOrCreateSession(string root, string mode) {
        lock (SessionLock) {
            if (activeSession != null && activeSession.IsAlive && activeSession.Mode == mode) {
                return activeSession;
            }
            if (activeSession != null) {
                try { activeSession.Dispose(); } catch { }
                activeSession = null;
            }
            ChromeInfo chrome = DetectChrome();
            activeSession = new McpSession(root, mode, chrome);
            return activeSession;
        }
    }

    static bool IsAllowedNavigationUrl(string raw) {
        Uri uri;
        if (String.IsNullOrWhiteSpace(raw) || raw.Length > 2048 || raw.Any(Char.IsControl)) return false;
        if (!Uri.TryCreate(raw, UriKind.Absolute, out uri)) return false;
        if (uri.UserInfo.Length > 0) return false;
        if (uri.Scheme == "https") return uri.Host.Length > 0;
        if (uri.Scheme == "http" && (uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase) || uri.Host == "127.0.0.1")) {
            return uri.Port > 0 && uri.Port <= 65535;
        }
        return false;
    }

    static void ValidateToolArgs(Dictionary<string, object> args) {
        if (args == null) return;
        foreach (string key in args.Keys) {
            if (ForbiddenArgKeys.Contains(key)) {
                throw new InvalidOperationException("安全策略禁止通过桥接传递本地文件路径参数。");
            }
            if (String.Equals(key, "url", StringComparison.OrdinalIgnoreCase)) {
                string u = args[key] as string;
                if (u == null || !IsAllowedNavigationUrl(u)) {
                    throw new InvalidOperationException("仅支持打开 HTTPS 网址或 localhost 本地开发地址。");
                }
            }
        }
    }

    public static void Validate(Dictionary<string, object> d, string action, string source, string current) {
        string srcPath = new Uri(source).AbsolutePath;
        string curPath = new Uri(current).AbsolutePath;
        if (!SubscriptionEngines.AllowedAppPath(srcPath) || !SubscriptionEngines.AllowedAppPath(curPath)) {
            throw new InvalidOperationException("请从受信任的工作台页面使用原版 Chrome 引擎。");
        }
        if (!AllowedActions.Contains(action)) {
            throw new InvalidOperationException("不支持的原版 Chrome 桥接操作。");
        }
        Guid id;
        if (!Guid.TryParseExact(AssistantForm.S(d, "id"), "D", out id)) {
            throw new InvalidOperationException("请求标识无效。");
        }
        if (action == "chrome-devtools-mode") {
            if (d.Keys.Any(k => k != "channel" && k != "action" && k != "id" && k != "mode")) {
                throw new InvalidOperationException("模式切换参数无效。");
            }
            string mode = AssistantForm.S(d, "mode");
            if (mode != ModeStandalone && mode != ModeAutoConnect) {
                throw new InvalidOperationException("模式仅支持 standalone 或 autoconnect。");
            }
            return;
        }
        if (action == "chrome-devtools-call") {
            if (d.Keys.Any(k => k != "channel" && k != "action" && k != "id" && k != "tool" && k != "args")) {
                throw new InvalidOperationException("工具调用字段无效。");
            }
            string tool = AssistantForm.S(d, "tool");
            if (!AllowedTools.Contains(tool)) {
                throw new InvalidOperationException("该 Chrome 工具不在安全白名单内：" + tool);
            }
            if (d.ContainsKey("args") && d["args"] != null) {
                Dictionary<string, object> args = d["args"] as Dictionary<string, object>;
                if (args == null) throw new InvalidOperationException("工具参数必须为对象。");
                ValidateToolArgs(args);
            }
            return;
        }
        if (d.Keys.Any(k => k != "channel" && k != "action" && k != "id")) {
            throw new InvalidOperationException("请求字段无效。");
        }
    }

    public static Task<object> ExecuteAsync(string action, Dictionary<string, object> d) {
        return Task.Run<object>(delegate {
            if (action == "chrome-devtools-status") {
                return GetStatusSnapshot();
            }
            if (action == "chrome-devtools-retry") {
                Warmup(true);
                return GetStatusSnapshot();
            }
            if (action == "chrome-devtools-mode") {
                SetMode(AssistantForm.S(d, "mode"));
                return GetStatusSnapshot();
            }
            if (action == "chrome-devtools-reset") {
                StopAll();
                return GetStatusSnapshot();
            }
            if (action == "chrome-devtools-call") {
                string root = RootDir;
                EnsureReadySync(root);
                string tool = AssistantForm.S(d, "tool");
                Dictionary<string, object> args = (d.ContainsKey("args") && d["args"] is Dictionary<string, object>)
                    ? (Dictionary<string, object>)d["args"]
                    : new Dictionary<string, object>();
                ValidateToolArgs(args);
                string mode = GetMode();
                try {
                    McpSession session = GetOrCreateSession(root, mode);
                    Dictionary<string, object> result = session.CallTool(tool, args);
                    return NormalizeToolResult(result, mode);
                } catch (Exception ex) {
                    // Clear dead session so the next attempt can reconnect cleanly.
                    lock (SessionLock) {
                        if (activeSession != null && !activeSession.IsAlive) {
                            try { activeSession.Dispose(); } catch { }
                            activeSession = null;
                        }
                    }
                    throw new InvalidOperationException(TranslateFriendlyError(ex.Message));
                }
            }
            throw new InvalidOperationException("不支持的原版 Chrome 操作。");
        });
    }

    static Dictionary<string, object> NormalizeToolResult(Dictionary<string, object> result, string mode) {
        bool isError = result != null && result.ContainsKey("isError") && Object.Equals(result["isError"], true);
        var content = new List<Dictionary<string, object>>();
        if (result != null && result.ContainsKey("content") && result["content"] is object[]) {
            object[] rawItems = (object[])result["content"];
            foreach (object rawItem in rawItems) {
                Dictionary<string, object> item = rawItem as Dictionary<string, object>;
                if (item == null) continue;
                string type = AssistantForm.S(item, "type");
                if (type == "text") {
                    string text = AssistantForm.S(item, "text");
                    if (isError) text = TranslateFriendlyError(text);
                    content.Add(new Dictionary<string, object> {
                        { "type", "text" },
                        { "text", text }
                    });
                } else if (type == "image") {
                    content.Add(new Dictionary<string, object> {
                        { "type", "image" },
                        { "mimeType", AssistantForm.S(item, "mimeType") },
                        { "data", AssistantForm.S(item, "data") }
                    });
                }
            }
        }
        return new Dictionary<string, object> {
            { "isError", isError },
            { "content", content.ToArray() },
            { "mode", mode }
        };
    }

    static void WriteTestTarEntry(MemoryStream tarStream, string name, char typeFlag, byte[] data) {
        byte[] header = new byte[512];
        byte[] nameBytes = Encoding.UTF8.GetBytes(name);
        Array.Copy(nameBytes, 0, header, 0, Math.Min(100, nameBytes.Length));
        byte[] sizeBytes = Encoding.ASCII.GetBytes(Convert.ToString(data.Length, 8).PadLeft(11, '0'));
        Array.Copy(sizeBytes, 0, header, 124, Math.Min(11, sizeBytes.Length));
        header[156] = (byte)typeFlag;
        byte[] magic = Encoding.ASCII.GetBytes("ustar\000");
        Array.Copy(magic, 0, header, 257, magic.Length);
        tarStream.Write(header, 0, 512);
        if (data.Length > 0) {
            tarStream.Write(data, 0, data.Length);
            int pad = (512 - (data.Length % 512)) % 512;
            if (pad > 0) tarStream.Write(new byte[pad], 0, pad);
        }
    }

    public static int SelfTest() {
        string origin = ShellPolicy.Origin + "/my-workspace";
        string id = Guid.NewGuid().ToString("D");

        // 1. Validate whitelist & security guards
        Validate(new Dictionary<string, object> {
            { "channel", "xuti-desktop" }, { "action", "chrome-devtools-status" }, { "id", id }
        }, "chrome-devtools-status", origin, origin);
        Validate(new Dictionary<string, object> {
            { "channel", "xuti-desktop" }, { "action", "chrome-devtools-call" }, { "id", id },
            { "tool", "new_page" }, { "args", new Dictionary<string, object> { { "url", "https://example.com/" } } }
        }, "chrome-devtools-call", origin, origin);
        Validate(new Dictionary<string, object> {
            { "channel", "xuti-desktop" }, { "action", "chrome-devtools-call" }, { "id", id },
            { "tool", "new_page" }, { "args", new Dictionary<string, object> { { "url", "http://localhost:5173/" } } }
        }, "chrome-devtools-call", origin, origin);

        var badCases = new[] {
            new Dictionary<string, object> {
                { "channel", "xuti-desktop" }, { "action", "chrome-devtools-call" }, { "id", id },
                { "tool", "evaluate_script" }, { "args", new Dictionary<string, object>() }
            },
            new Dictionary<string, object> {
                { "channel", "xuti-desktop" }, { "action", "chrome-devtools-call" }, { "id", id },
                { "tool", "take_screenshot" }, { "args", new Dictionary<string, object> { { "filePath", "C:\\x.png" } } }
            },
            new Dictionary<string, object> {
                { "channel", "xuti-desktop" }, { "action", "chrome-devtools-call" }, { "id", id },
                { "tool", "new_page" }, { "args", new Dictionary<string, object> { { "url", "file:///C:/secret.txt" } } }
            },
            new Dictionary<string, object> {
                { "channel", "xuti-desktop" }, { "action", "chrome-devtools-mode" }, { "id", id },
                { "mode", "invalid" }
            }
        };
        foreach (var bad in badCases) {
            bool rejected = false;
            try { Validate(bad, AssistantForm.S(bad, "action"), origin, origin); }
            catch (InvalidOperationException) { rejected = true; }
            if (!rejected) throw new Exception("ChromeDevToolsBridge accepted unsafe request.");
        }

        // 2. Test idempotent provisioning & retry recovery
        int nodeInstalls = 0; int mcpInstalls = 0;
        bool nodeOk = false; bool mcpOk = false;
        bool changed1 = PrepareCore(delegate { return nodeOk; }, delegate { nodeInstalls++; nodeOk = true; }, delegate { return mcpOk; }, delegate { mcpInstalls++; mcpOk = true; });
        bool changed2 = PrepareCore(delegate { return nodeOk; }, delegate { nodeInstalls++; }, delegate { return mcpOk; }, delegate { mcpInstalls++; });
        if (!changed1 || changed2 || nodeInstalls != 1 || mcpInstalls != 1) {
            throw new Exception("ChromeDevToolsBridge provisioning is not idempotent.");
        }
        mcpOk = false;
        bool retryThrew = false;
        try { PrepareCore(delegate { return nodeOk; }, delegate { }, delegate { return mcpOk; }, delegate { }); }
        catch (InvalidOperationException) { retryThrew = true; }
        if (!retryThrew) throw new Exception("ChromeDevToolsBridge failed to detect incomplete setup.");

        // 3. Test safe TAR.GZ extraction including GNU LongName and path traversal rejection
        string temp = Path.Combine(Path.GetTempPath(), "xuti-tar-test-" + Guid.NewGuid().ToString("N"));
        try {
            byte[] gzBytes;
            using (var rawTar = new MemoryStream()) {
                string longRel = "package/nested/" + new string('a', 110) + ".js";
                WriteTestTarEntry(rawTar, "././@LongLink", 'L', Encoding.UTF8.GetBytes(longRel + "\0"));
                WriteTestTarEntry(rawTar, "truncated", '0', Encoding.UTF8.GetBytes("console.log('ok');"));
                rawTar.Write(new byte[1024], 0, 1024);
                using (var gzBuf = new MemoryStream()) {
                    using (var gz = new GZipStream(gzBuf, CompressionMode.Compress, true)) {
                        byte[] arr = rawTar.ToArray();
                        gz.Write(arr, 0, arr.Length);
                    }
                    gzBytes = gzBuf.ToArray();
                }
            }
            using (var ms = new MemoryStream(gzBytes)) ExtractTarGzSafe(ms, temp);
            string expectedFile = Path.Combine(temp, "nested", new string('a', 110) + ".js");
            if (!File.Exists(expectedFile)) throw new Exception("GNU LongName extraction failed.");

            bool traversalBlocked = false;
            try { SanitizeTarRelativePath("package/../../evil.exe"); }
            catch (InvalidDataException) { traversalBlocked = true; }
            if (!traversalBlocked) throw new Exception("Path traversal was not blocked.");
        } finally {
            try { if (Directory.Exists(temp)) Directory.Delete(temp, true); } catch { }
        }

        Console.WriteLine("ChromeDevToolsBridge: validation, idempotent setup, long tar extraction and traversal guards passed.");
        return 0;
    }

    public static int LiveSelfTest() {
        string tempRoot = Path.Combine(Path.GetTempPath(), "xuti-cdt-live-" + Guid.NewGuid().ToString("N"));
        McpSession session = null;
        try {
            Console.WriteLine("Temp root: " + tempRoot);
            ChromeInfo chrome = DetectChrome();
            Console.WriteLine("Chrome detected: installed=" + chrome.Installed + " version=" + chrome.Version + " autoConnect=" + chrome.SupportsAutoConnect);
            if (!chrome.Installed) throw new Exception("Google Chrome not installed on this machine.");

            EnsureReadySync(tempRoot);
            Console.WriteLine("Portable Node + MCP provisioned and hash-verified.");

            session = new McpSession(tempRoot, ModeStandalone, chrome);
            Dictionary<string, object> pageRes = session.CallTool("new_page", new Dictionary<string, object> { { "url", "https://example.com/" } });
            Dictionary<string, object> normPage = NormalizeToolResult(pageRes, ModeStandalone);
            if (Object.Equals(normPage["isError"], true)) throw new Exception("new_page failed.");

            Dictionary<string, object> snapRes = session.CallTool("take_snapshot", new Dictionary<string, object> { { "pageId", 2 } });
            Dictionary<string, object> normSnap = NormalizeToolResult(snapRes, ModeStandalone);
            string snapText = "";
            foreach (Dictionary<string, object> item in (object[])normSnap["content"]) {
                if (AssistantForm.S(item, "type") == "text") snapText += AssistantForm.S(item, "text");
            }
            if (snapText.IndexOf("Example Domain", StringComparison.OrdinalIgnoreCase) < 0) {
                // Retry against pageId 1 if Chrome reused the initial page
                snapRes = session.CallTool("take_snapshot", new Dictionary<string, object> { { "pageId", 1 } });
                normSnap = NormalizeToolResult(snapRes, ModeStandalone);
                snapText = "";
                foreach (Dictionary<string, object> item in (object[])normSnap["content"]) {
                    if (AssistantForm.S(item, "type") == "text") snapText += AssistantForm.S(item, "text");
                }
                if (snapText.IndexOf("Example Domain", StringComparison.OrdinalIgnoreCase) < 0) {
                    throw new Exception("Snapshot missing Example Domain: " + snapText);
                }
            }
            int activePage = snapText.Length > 0 && !Object.Equals(normSnap["isError"], true) ? 2 : 1;

            Dictionary<string, object> shotRes = session.CallTool("take_screenshot", new Dictionary<string, object> {
                { "pageId", activePage }, { "format", "jpeg" }, { "quality", 80 }
            });
            Dictionary<string, object> normShot = NormalizeToolResult(shotRes, ModeStandalone);
            bool gotImage = false;
            foreach (Dictionary<string, object> item in (object[])normShot["content"]) {
                if (AssistantForm.S(item, "type") == "image" && AssistantForm.S(item, "data").Length > 500) {
                    gotImage = true;
                    break;
                }
            }
            if (!gotImage) {
                shotRes = session.CallTool("take_screenshot", new Dictionary<string, object> {
                    { "pageId", 1 }, { "format", "jpeg" }, { "quality", 80 }
                });
                normShot = NormalizeToolResult(shotRes, ModeStandalone);
                foreach (Dictionary<string, object> item in (object[])normShot["content"]) {
                    if (AssistantForm.S(item, "type") == "image" && AssistantForm.S(item, "data").Length > 500) {
                        gotImage = true;
                        break;
                    }
                }
            }
            if (!gotImage) throw new Exception("Screenshot image data missing.");

            Dictionary<string, object> consoleRes = session.CallTool("list_console_messages", new Dictionary<string, object> { { "pageId", activePage } });
            NormalizeToolResult(consoleRes, ModeStandalone);

            Console.WriteLine("LIVE CHROME DEVTOOLS SELF-TEST PASSED (provision + Chrome + snapshot + screenshot + console).");
            return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine("LIVE CHROME DEVTOOLS SELF-TEST FAILED: " + ex);
            return 1;
        } finally {
            if (session != null) {
                try { session.Dispose(); } catch { }
            }
            StopAll();
            Thread.Sleep(500);
            try { if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, true); } catch { }
        }
    }
}
}
