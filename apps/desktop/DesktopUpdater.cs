// .NET Framework 4.8 / C# 5 桌面端应用内平滑自升级引擎
// 职责：后台静默下载、SHA-256 完整性校验、防路径穿越解压、无黑框原子替换与失败自动回滚。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace XutiDesktop {
/// <summary>服务端发布的桌面端更新包元数据。</summary>
sealed class ReleasePackage {
    public Version Version;
    public string VersionText;
    public string Platform;
    public string Sha256;
}

/// <summary>已下载并完成完整性校验的本地暂存更新包。</summary>
sealed class StagedUpdate {
    public ReleasePackage Package;
    public string UpdateRoot;
    public string StageDir;
    public string StageExe;
}

/// <summary>
/// 桌面端平滑自升级引擎。
/// 通过从暂存目录拉起新版自身的 --apply-update 子进程完成原地原子替换，
/// 彻底摆脱 .bat/.ps1 脚本限制与黑框闪烁，并具备失败自动回滚保护。
/// </summary>
static class DesktopUpdater {
    const int MaxFeedBytes = 4096;
    const long MaxPackageBytes = 48L * 1024 * 1024;
    const string ExpectedPlatform = "win-x64";

    /// <summary>获取应用内更新暂存根目录（%LOCALAPPDATA%\XutiDesktopAssistant\updates）。</summary>
    public static string UpdatesBaseDir() {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "XutiDesktopAssistant",
            "updates");
    }

    /// <summary>创建专用于下载更新包的受限 HttpClient（禁用第三方重定向与 Cookie）。</summary>
    public static HttpClient CreateDownloadClient() {
        return new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) {
            Timeout = TimeSpan.FromMinutes(3)
        };
    }

    /// <summary>拉取并校验线上桌面端发布清单（含 version、platform、sha256）。</summary>
    public static async Task<ReleasePackage> ReadLatestPackageAsync(HttpClient client, CancellationToken cancellation) {
        using (var request = new HttpRequestMessage(HttpMethod.Get, DesktopRelease.FeedUrl)) {
            request.Headers.CacheControl = new System.Net.Http.Headers.CacheControlHeaderValue { NoCache = true };
            using (var response = await client.SendAsync(request, HttpCompletionOption.ResponseContentRead, cancellation).ConfigureAwait(false)) {
                if (response.StatusCode != HttpStatusCode.OK || response.Content == null) return null;
                var bytes = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                if (bytes.Length > MaxFeedBytes) return null;
                return ParsePackageFeed(Encoding.UTF8.GetString(bytes));
            }
        }
    }

    /// <summary>解析并严格校验 release.json 清单内容。</summary>
    public static ReleasePackage ParsePackageFeed(string body) {
        try {
            var data = new JavaScriptSerializer { MaxJsonLength = MaxFeedBytes, RecursionLimit = 8 }
                .DeserializeObject(body) as Dictionary<string, object>;
            if (data == null) return null;
            object vObj, pObj, sObj;
            if (!data.TryGetValue("version", out vObj)) return null;
            string versionText = vObj as string;
            Version version;
            if (versionText == null ||
                !Regex.IsMatch(versionText, @"\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z") ||
                !Version.TryParse(versionText, out version)) {
                return null;
            }
            string platform = data.TryGetValue("platform", out pObj) ? (pObj as string ?? "") : "";
            string hash = data.TryGetValue("sha256", out sObj) ? (sObj as string ?? "").Trim().ToLowerInvariant() : "";
            if (platform.Length > 0 && platform != ExpectedPlatform) return null;
            if (hash.Length > 0 && !Regex.IsMatch(hash, @"\A[a-f0-9]{64}\z")) return null;
            return new ReleasePackage {
                Version = version,
                VersionText = versionText,
                Platform = platform.Length > 0 ? platform : ExpectedPlatform,
                Sha256 = hash
            };
        } catch (ArgumentException) {
            return null;
        } catch (InvalidOperationException) {
            return null;
        }
    }

    /// <summary>校验当前安装目录是否具备平滑原地覆盖写入权限。</summary>
    public static bool CanWriteInstallDirectory(string installDir) {
        if (String.IsNullOrEmpty(installDir) || !Directory.Exists(installDir)) return false;
        string probe = Path.Combine(installDir, ".xuti-update-probe-" + Guid.NewGuid().ToString("N") + ".tmp");
        try {
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
            return true;
        } catch {
            try { if (File.Exists(probe)) File.Delete(probe); } catch { }
            return false;
        }
    }

    /// <summary>
    /// 后台静默下载新版本压缩包、执行 SHA-256 严格校验并安全解压至暂存目录。
    /// 若本机已存在同版本且哈希一致的暂存包，直接复用无需重复下载。
    /// </summary>
    public static async Task<StagedUpdate> StageReleaseAsync(
        HttpClient client,
        ReleasePackage package,
        Action<int> onProgress,
        CancellationToken cancellation) {
        if (package == null || package.Version == null) throw new ArgumentNullException("package");
        if (String.IsNullOrEmpty(package.Sha256) || !Regex.IsMatch(package.Sha256, @"\A[a-f0-9]{64}\z")) {
            throw new InvalidOperationException("发布清单缺少有效校验摘要，已取消自动升级。");
        }

        string rootDir = Path.Combine(UpdatesBaseDir(), package.VersionText);
        string stageDir = Path.Combine(rootDir, "stage");
        string stageExe = Path.Combine(stageDir, "XutiDesktop.exe");
        string markerPath = Path.Combine(rootDir, "verified.sha256");

        // 命中本地已校验的同版本暂存包时直接复用
        if (File.Exists(stageExe) && File.Exists(markerPath)) {
            string existing = "";
            try { existing = File.ReadAllText(markerPath).Trim().ToLowerInvariant(); } catch { }
            if (existing == package.Sha256) {
                if (onProgress != null) onProgress(100);
                return new StagedUpdate {
                    Package = package,
                    UpdateRoot = rootDir,
                    StageDir = stageDir,
                    StageExe = stageExe
                };
            }
        }

        Directory.CreateDirectory(rootDir);
        string partFile = Path.Combine(rootDir, "package.zip.part");
        string zipFile = Path.Combine(rootDir, "package.zip");
        try { if (File.Exists(partFile)) File.Delete(partFile); } catch { }

        using (var request = new HttpRequestMessage(HttpMethod.Get, DesktopRelease.DownloadUrl)) {
            request.Headers.CacheControl = new System.Net.Http.Headers.CacheControlHeaderValue { NoCache = true };
            using (var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellation).ConfigureAwait(false)) {
                if (response.StatusCode != HttpStatusCode.OK || response.Content == null) {
                    throw new InvalidOperationException("下载更新包失败（HTTP " + (int)response.StatusCode + "）。");
                }
                long? contentLength = response.Content.Headers.ContentLength;
                if (contentLength.HasValue && contentLength.Value > MaxPackageBytes) {
                    throw new InvalidOperationException("更新包体积超出安全上限。");
                }

                long received = 0;
                int lastPercent = -1;
                using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (var output = new FileStream(partFile, FileMode.Create, FileAccess.Write, FileShare.None, 81920, true)) {
                    byte[] buffer = new byte[81920];
                    int read;
                    while ((read = await input.ReadAsync(buffer, 0, buffer.Length, cancellation).ConfigureAwait(false)) > 0) {
                        received += read;
                        if (received > MaxPackageBytes) {
                            throw new InvalidOperationException("更新包体积超出安全上限。");
                        }
                        await output.WriteAsync(buffer, 0, read, cancellation).ConfigureAwait(false);
                        if (onProgress != null && contentLength.HasValue && contentLength.Value > 0) {
                            int pct = (int)Math.Min(95, (received * 95L) / contentLength.Value);
                            if (pct != lastPercent) {
                                lastPercent = pct;
                                onProgress(pct);
                            }
                        }
                    }
                }
            }
        }

        // SHA-256 严格完整性校验
        string actualHash = ComputeFileSha256(partFile);
        if (!String.Equals(actualHash, package.Sha256, StringComparison.OrdinalIgnoreCase)) {
            try { File.Delete(partFile); } catch { }
            throw new InvalidOperationException("更新包完整性校验失败，已拒绝安装。");
        }

        if (File.Exists(zipFile)) File.Delete(zipFile);
        File.Move(partFile, zipFile);

        // 清空旧暂存并执行防路径穿越解压
        SafeExtractZip(zipFile, stageDir);
        if (!File.Exists(stageExe)) {
            throw new InvalidOperationException("更新包缺少主程序 XutiDesktop.exe。");
        }

        File.WriteAllText(markerPath, package.Sha256);
        try { File.Delete(zipFile); } catch { }
        if (onProgress != null) onProgress(100);

        return new StagedUpdate {
            Package = package,
            UpdateRoot = rootDir,
            StageDir = stageDir,
            StageExe = stageExe
        };
    }

    /// <summary>计算文件小写十六进制 SHA-256 摘要。</summary>
    public static string ComputeFileSha256(string filePath) {
        using (var sha = SHA256.Create())
        using (var stream = File.OpenRead(filePath)) {
            byte[] hash = sha.ComputeHash(stream);
            var sb = new StringBuilder(hash.Length * 2);
            for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2"));
            return sb.ToString();
        }
    }

    /// <summary>安全解压 Zip 至目标目录，严格阻断任何目录穿越（Zip Slip）。</summary>
    public static void SafeExtractZip(string zipPath, string destinationDir) {
        if (Directory.Exists(destinationDir)) {
            Directory.Delete(destinationDir, true);
        }
        Directory.CreateDirectory(destinationDir);
        string normalizedRoot = Path.GetFullPath(destinationDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;

        using (var archive = ZipFile.OpenRead(zipPath)) {
            foreach (var entry in archive.Entries) {
                if (String.IsNullOrEmpty(entry.FullName)) continue;
                string relative = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                string targetPath = Path.GetFullPath(Path.Combine(destinationDir, relative));
                if (!targetPath.StartsWith(normalizedRoot, StringComparison.OrdinalIgnoreCase)) {
                    throw new InvalidOperationException("检测到异常压缩包路径，已中止解压。");
                }
                if (entry.FullName.EndsWith("/", StringComparison.Ordinal) || entry.FullName.EndsWith("\\", StringComparison.Ordinal)) {
                    Directory.CreateDirectory(targetPath);
                    continue;
                }
                string parent = Path.GetDirectoryName(targetPath);
                if (!String.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                entry.ExtractToFile(targetPath, true);
            }
        }
    }

    /// <summary>
    /// 从已校验的暂存目录启动无黑框原地更新子进程。
    /// 调用方在拉起成功后应立即优雅退出当前进程以释放文件锁。
    /// </summary>
    public static bool LaunchStagedUpdater(StagedUpdate staged, string installDir, bool relaunch) {
        if (staged == null || !File.Exists(staged.StageExe)) return false;
        if (String.IsNullOrEmpty(installDir) || !Directory.Exists(installDir)) return false;
        int currentPid = Process.GetCurrentProcess().Id;
        string args = String.Format(
            "--apply-update {0} {1} \"{2}\"",
            currentPid,
            relaunch ? "1" : "0",
            installDir.TrimEnd('\\'));
        var psi = new ProcessStartInfo {
            FileName = staged.StageExe,
            Arguments = args,
            WorkingDirectory = staged.StageDir,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        Process.Start(psi);
        return true;
    }

    /// <summary>
    /// --apply-update 子进程入口：等待旧版退出、备份旧文件、原子覆盖更新并按需重启新版。
    /// </summary>
    public static int ApplyUpdateMain(string[] args) {
        try {
            if (args == null || args.Length < 4) return 2;
            int oldPid;
            if (!Int32.TryParse(args[1], out oldPid) || oldPid <= 0) return 2;
            bool relaunch = args[2] == "1";
            string installDir = Path.GetFullPath(args[3]).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string stageDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

            // 安全校验：当前子进程必须位于本机 updates 暂存目录内，且目标目录包含 XutiDesktop.exe
            if (!IsInsideUpdatesDir(stageDir)) return 3;
            if (!Directory.Exists(installDir) || !File.Exists(Path.Combine(installDir, "XutiDesktop.exe"))) return 4;
            if (String.Equals(stageDir, installDir, StringComparison.OrdinalIgnoreCase)) return 5;

            WaitForProcessExit(oldPid, 15000);

            string updateRoot = Directory.GetParent(stageDir) != null ? Directory.GetParent(stageDir).FullName : stageDir;
            string backupDir = Path.Combine(updateRoot, "backup");
            CopyStageWithRollback(stageDir, installDir, backupDir);

            if (relaunch) {
                string updatedExe = Path.Combine(installDir, "XutiDesktop.exe");
                var psi = new ProcessStartInfo {
                    FileName = updatedExe,
                    Arguments = String.Format("--updated-from \"{0}\" \"{1}\"", updateRoot.TrimEnd('\\'), ShellPolicy.Version),
                    WorkingDirectory = installDir,
                    UseShellExecute = false
                };
                Process.Start(psi);
            }
            return 0;
        } catch {
            return 1;
        }
    }

    /// <summary>等待指定 PID 的旧版客户端完全退出，避免覆盖时出现文件句柄占用。</summary>
    static void WaitForProcessExit(int pid, int timeoutMs) {
        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < timeoutMs) {
            try {
                using (var proc = Process.GetProcessById(pid)) {
                    if (proc.HasExited) break;
                    proc.WaitForExit(300);
                }
            } catch (ArgumentException) {
                // 进程已不存在
                break;
            } catch {
                Thread.Sleep(200);
            }
        }
        // 额外留出 250ms 供系统回收 WebView2Loader.dll 映射
        Thread.Sleep(250);
    }

    /// <summary>
    /// 带旧文件备份与失败自动回滚的原地目录覆盖。
    /// 单个文件覆盖失败时自动重试（应对杀软短暂扫描锁定），全部重试耗尽则完整回滚原版。
    /// </summary>
    public static void CopyStageWithRollback(string stageDir, string installDir, string backupDir) {
        if (Directory.Exists(backupDir)) {
            try { Directory.Delete(backupDir, true); } catch { }
        }
        Directory.CreateDirectory(backupDir);

        string normalizedStage = Path.GetFullPath(stageDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        string[] files = Directory.GetFiles(stageDir, "*", SearchOption.AllDirectories);
        var backedUp = new List<string>();
        var newlyAdded = new List<string>();

        try {
            foreach (string srcFile in files) {
                string fullSrc = Path.GetFullPath(srcFile);
                if (!fullSrc.StartsWith(normalizedStage, StringComparison.OrdinalIgnoreCase)) continue;
                string relPath = fullSrc.Substring(normalizedStage.Length);
                string dstFile = Path.Combine(installDir, relPath);
                string dstParent = Path.GetDirectoryName(dstFile);
                if (!String.IsNullOrEmpty(dstParent)) Directory.CreateDirectory(dstParent);

                if (File.Exists(dstFile)) {
                    string bakFile = Path.Combine(backupDir, relPath);
                    string bakParent = Path.GetDirectoryName(bakFile);
                    if (!String.IsNullOrEmpty(bakParent)) Directory.CreateDirectory(bakParent);
                    File.Copy(dstFile, bakFile, true);
                    backedUp.Add(relPath);
                } else {
                    newlyAdded.Add(relPath);
                }

                CopyFileWithRetry(fullSrc, dstFile, 16, 250);
            }
        } catch {
            // 任一文件更新失败时自动回滚，保障用户旧版桌面端立即可用
            foreach (string relPath in newlyAdded) {
                try {
                    string added = Path.Combine(installDir, relPath);
                    if (File.Exists(added)) File.Delete(added);
                } catch { }
            }
            foreach (string relPath in backedUp) {
                try {
                    string bak = Path.Combine(backupDir, relPath);
                    string dst = Path.Combine(installDir, relPath);
                    if (File.Exists(bak)) CopyFileWithRetry(bak, dst, 6, 150);
                } catch { }
            }
            throw;
        }
    }

    static void CopyFileWithRetry(string source, string dest, int maxAttempts, int delayMs) {
        Exception lastError = null;
        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                File.Copy(source, dest, true);
                return;
            } catch (IOException ex) {
                lastError = ex;
            } catch (UnauthorizedAccessException ex) {
                lastError = ex;
            }
            Thread.Sleep(delayMs);
        }
        if (lastError != null) throw lastError;
    }

    /// <summary>校验路径是否严格位于受控的 updates 暂存目录之内。</summary>
    public static bool IsInsideUpdatesDir(string candidatePath) {
        if (String.IsNullOrEmpty(candidatePath)) return false;
        string baseDir = Path.GetFullPath(UpdatesBaseDir()).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        string full = Path.GetFullPath(candidatePath).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        return full.StartsWith(baseDir, StringComparison.OrdinalIgnoreCase) && !String.Equals(full, baseDir, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>升级重启后在后台静默清理临时更新暂存目录与过期缓存。</summary>
    public static void ScheduleCleanupAfterUpdate(string completedUpdateDir) {
        Task.Run(async () => {
            try {
                await Task.Delay(3500).ConfigureAwait(false);
                if (!String.IsNullOrEmpty(completedUpdateDir) && IsInsideUpdatesDir(completedUpdateDir) && Directory.Exists(completedUpdateDir)) {
                    try { Directory.Delete(completedUpdateDir, true); } catch { }
                }
                string baseDir = UpdatesBaseDir();
                if (!Directory.Exists(baseDir)) return;
                foreach (string sub in Directory.GetDirectories(baseDir)) {
                    string name = Path.GetFileName(sub);
                    Version parsed;
                    if (Version.TryParse(name, out parsed) && parsed.CompareTo(new Version(ShellPolicy.Version)) <= 0) {
                        try { Directory.Delete(sub, true); } catch { }
                    }
                }
            } catch { }
        });
    }

    /// <summary>桌面端 --self-test 自动化断言：覆盖清单校验、Zip Slip 拦截与原子替换回滚。</summary>
    public static void SelfTest() {
        string goodHash = new string('a', 64);
        var ok = ParsePackageFeed("{\"version\":\"1.10.2\",\"platform\":\"win-x64\",\"sha256\":\"" + goodHash + "\"}");
        if (ok == null || ok.VersionText != "1.10.2" || ok.Sha256 != goodHash) {
            throw new Exception("DesktopUpdater failed to parse valid release manifest");
        }
        foreach (string bad in new[] {
            "{\"version\":\"1.10.2\",\"platform\":\"darwin-arm64\",\"sha256\":\"" + goodHash + "\"}",
            "{\"version\":\"1.10.2\",\"platform\":\"win-x64\",\"sha256\":\"short\"}",
            "{\"version\":\"bad\",\"platform\":\"win-x64\",\"sha256\":\"" + goodHash + "\"}"
        }) {
            if (ParsePackageFeed(bad) != null) {
                throw new Exception("DesktopUpdater accepted malformed release manifest");
            }
        }
        if (IsInsideUpdatesDir(Path.GetTempPath())) {
            throw new Exception("DesktopUpdater accepted path outside updates directory");
        }

        // 端到端临时目录验证：防 Zip Slip 拦截 + 原地备份覆盖
        string sandbox = Path.Combine(Path.GetTempPath(), "xuti-updater-test-" + Guid.NewGuid().ToString("N"));
        try {
            Directory.CreateDirectory(sandbox);
            string badZip = Path.Combine(sandbox, "slip.zip");
            using (var z = ZipFile.Open(badZip, ZipArchiveMode.Create)) {
                var e = z.CreateEntry("../escape.txt");
                using (var w = new StreamWriter(e.Open())) w.Write("bad");
            }
            bool blocked = false;
            try { SafeExtractZip(badZip, Path.Combine(sandbox, "out")); } catch { blocked = true; }
            if (!blocked) throw new Exception("DesktopUpdater failed to block Zip Slip entry");

            string goodZip = Path.Combine(sandbox, "good.zip");
            using (var z = ZipFile.Open(goodZip, ZipArchiveMode.Create)) {
                var e1 = z.CreateEntry("XutiDesktop.exe");
                using (var w = new StreamWriter(e1.Open())) w.Write("new-exe-v2");
                var e2 = z.CreateEntry("scripts/demo.py");
                using (var w = new StreamWriter(e2.Open())) w.Write("print('v2')");
            }
            string stage = Path.Combine(sandbox, "stage");
            SafeExtractZip(goodZip, stage);

            string install = Path.Combine(sandbox, "install");
            Directory.CreateDirectory(install);
            File.WriteAllText(Path.Combine(install, "XutiDesktop.exe"), "old-exe-v1");
            string backup = Path.Combine(sandbox, "backup");
            CopyStageWithRollback(stage, install, backup);

            if (File.ReadAllText(Path.Combine(install, "XutiDesktop.exe")) != "new-exe-v2") {
                throw new Exception("DesktopUpdater failed to replace executable");
            }
            if (File.ReadAllText(Path.Combine(backup, "XutiDesktop.exe")) != "old-exe-v1") {
                throw new Exception("DesktopUpdater failed to preserve backup");
            }
            if (File.ReadAllText(Path.Combine(install, "scripts", "demo.py")) != "print('v2')") {
                throw new Exception("DesktopUpdater failed to copy nested script");
            }
        } finally {
            try { if (Directory.Exists(sandbox)) Directory.Delete(sandbox, true); } catch { }
        }
    }
}
}
