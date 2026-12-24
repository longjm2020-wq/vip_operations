// .NET Framework 4.8 / C# 5 strict syntax.
// Local folder direct-link for AIGC detail page studio: zero-upload browsing, thumbnails,
// on-demand resized reference delivery for cloud AI, and local offline compose execution.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace XutiDesktop {
static class LocalDetailStudio {
    const int MaxFiles = 200;
    const long MaxSourceBytes = 100L * 1024L * 1024L;
    static readonly string[] OutputDirPrefixes = new[] {
        "详情页成品_", "小序精修_", "小序剪辑_", "精修成品_", "无损备份_"
    };
    static readonly HashSet<string> ImageExts = new HashSet<string>(new[] {
        ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff",
        ".cr2", ".cr3", ".arw", ".nef", ".dng", ".orf", ".rw2"
    }, StringComparer.OrdinalIgnoreCase);
    static readonly HashSet<string> GdiExts = new HashSet<string>(new[] {
        ".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff"
    }, StringComparer.OrdinalIgnoreCase);
    static readonly HashSet<string> AllowedActions = new HashSet<string>(new[] {
        "detail-local-open",
        "detail-local-thumb",
        "detail-local-ai-file",
        "detail-local-compose",
        "detail-local-face-swap",
        "detail-local-open-output",
        "detail-local-clear"
    }, StringComparer.Ordinal);

    public static string ValidateAssetId(string raw) {
        string cleaned = (raw ?? "").Trim();
        if (!Regex.IsMatch(cleaned, @"\A[a-zA-Z0-9._-]{8,96}\z")) {
            throw new InvalidOperationException("图片资产编号格式无效。");
        }
        return cleaned;
    }

    internal sealed class DetailLocalEntry {
        public string Id;
        public string Name;
        public string FullPath;
        public string Relative;
        public string Extension;
        public string SuggestedRole;
        public long Bytes;
        public DateTime Modified;

        public object ToClient() {
            return new {
                id = Id,
                name = Name,
                relativePath = Relative,
                suggestedRole = SuggestedRole,
                bytes = Bytes,
                modifiedAt = Modified.ToString("o")
            };
        }
    }

    internal sealed class DetailFolderSession {
        public string SessionId;
        public string FolderName;
        public string RootPath;
        public List<DetailLocalEntry> Entries = new List<DetailLocalEntry>();
        public Dictionary<string, DetailLocalEntry> Lookup = new Dictionary<string, DetailLocalEntry>(StringComparer.Ordinal);
        public bool Truncated;
    }

    static readonly object Sync = new object();
    static readonly Dictionary<string, DetailFolderSession> Sessions = new Dictionary<string, DetailFolderSession>(StringComparer.Ordinal);
    static readonly HashSet<string> GrantedOutputs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    public static string SuggestRole(string relativePath) {
        string text = (relativePath ?? "").Replace('\\', '/').ToLowerInvariant();
        if (text.Contains("背面") || text.Contains("后幅") || text.Contains("back") || text.Contains("rear") || text.Contains("背")) {
            return "back";
        }
        if (text.Contains("侧面") || text.Contains("side") || text.Contains("profile") || text.Contains("侧")) {
            return "side";
        }
        if (text.Contains("细节") || text.Contains("特写") || text.Contains("面料") || text.Contains("吊牌") ||
            text.Contains("辅料") || text.Contains("领口") || text.Contains("袖口") ||
            text.Contains("detail") || text.Contains("closeup") || text.Contains("macro") ||
            text.Contains("texture") || text.Contains("fabric")) {
            return "detail";
        }
        if (text.Contains("场景") || text.Contains("背景") || text.Contains("棚景") || text.Contains("氛围") ||
            text.Contains("scene") || text.Contains("background") || text.Contains("studio") ||
            Regex.IsMatch(text, @"(^|[/_.\-\s])bg([/_.\-\s]|$)")) {
            return "scene";
        }
        if (text.Contains("logo") || text.Contains("品牌") || text.Contains("brand") || text.Contains("商标")) {
            return "brand";
        }
        if (text.Contains("模特") || text.Contains("真人") || text.Contains("上身") || text.Contains("穿搭") ||
            text.Contains("人像") || text.Contains("model") || text.Contains("look") || text.Contains("person")) {
            return "model";
        }
        return "front";
    }

    static bool IsOutputDirectory(string dirPath) {
        string name = Path.GetFileName(dirPath.TrimEnd('\\'));
        if (name.StartsWith(".", StringComparison.Ordinal)) return true;
        for (int i = 0; i < OutputDirPrefixes.Length; i++) {
            if (name.StartsWith(OutputDirPrefixes[i], StringComparison.OrdinalIgnoreCase)) return true;
        }
        try {
            if (File.Exists(Path.Combine(dirPath, ".xuti_output"))) return true;
        } catch {}
        return false;
    }

    public static object OpenFolder(IWin32Window owner) {
        string picked;
        if (!LocalPythonRunner.PickLocalFolderDialog(owner, "选择详情页本机素材文件夹（0 上传直连，支持精修排版与切片）", out picked)) {
            return null;
        }
        string root = LocalPythonRunner.ValidateLocalDir(picked);
        string prefix = root.TrimEnd('\\') + "\\";
        string folderName = Path.GetFileName(root.TrimEnd('\\'));
        if (string.IsNullOrEmpty(folderName)) folderName = root;

        var session = new DetailFolderSession {
            SessionId = Guid.NewGuid().ToString("N"),
            FolderName = folderName,
            RootPath = root
        };

        // 扫描根目录与 1 层子目录（跳过输出目录与链接/云占位文件）
        var dirsToScan = new List<string> { root };
        try {
            string[] subDirs = Directory.GetDirectories(root);
            Array.Sort(subDirs, StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < subDirs.Length; i++) {
                string sub = subDirs[i];
                try {
                    FileAttributes attrs = File.GetAttributes(sub);
                    if ((attrs & (FileAttributes.ReparsePoint | FileAttributes.Offline | FileAttributes.Hidden | FileAttributes.System)) != 0) continue;
                    if (IsOutputDirectory(sub)) continue;
                    dirsToScan.Add(sub);
                } catch {}
            }
        } catch {}

        for (int d = 0; d < dirsToScan.Count && !session.Truncated; d++) {
            string[] files;
            try {
                files = Directory.GetFiles(dirsToScan[d]);
            } catch {
                continue;
            }
            Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < files.Length; i++) {
                if (session.Entries.Count >= MaxFiles) {
                    session.Truncated = true;
                    break;
                }
                string filePath = files[i];
                try {
                    string full = Path.GetFullPath(filePath);
                    if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                    FileAttributes attrs = File.GetAttributes(full);
                    if ((attrs & (FileAttributes.ReparsePoint | FileAttributes.Offline | FileAttributes.Hidden | FileAttributes.System)) != 0) continue;
                    string ext = Path.GetExtension(full);
                    if (!ImageExts.Contains(ext)) continue;
                    var info = new FileInfo(full);
                    if (info.Length <= 0 || info.Length > MaxSourceBytes) continue;
                    string rel = full.Substring(prefix.Length);
                    var entry = new DetailLocalEntry {
                        Id = Guid.NewGuid().ToString("N"),
                        Name = Path.GetFileName(full),
                        FullPath = full,
                        Relative = rel,
                        Extension = ext,
                        SuggestedRole = SuggestRole(rel),
                        Bytes = info.Length,
                        Modified = info.LastWriteTimeUtc
                    };
                    session.Entries.Add(entry);
                    session.Lookup[entry.Id] = entry;
                } catch {}
            }
        }

        lock (Sync) {
            Sessions.Clear();
            Sessions[session.SessionId] = session;
        }
        return new {
            sessionId = session.SessionId,
            folderName = session.FolderName,
            total = session.Entries.Count,
            truncated = session.Truncated,
            items = session.Entries.Select(e => e.ToClient()).ToArray()
        };
    }

    public static void ClearSessions() {
        lock (Sync) {
            Sessions.Clear();
        }
    }

    static DetailFolderSession RequireSession(string sessionId) {
        lock (Sync) {
            DetailFolderSession session;
            if (!Sessions.TryGetValue(sessionId ?? "", out session)) {
                throw new InvalidOperationException("本机素材文件夹会话已失效，请重新选择文件夹。");
            }
            return session;
        }
    }

    static DetailLocalEntry RequireEntry(DetailFolderSession session, string fileId) {
        DetailLocalEntry entry;
        if (!session.Lookup.TryGetValue(fileId ?? "", out entry)) {
            throw new InvalidOperationException("指定的本机图片已失效，请重新选择文件夹。");
        }
        LocalPythonRunner.ValidateGrantedLocalDir(Path.GetDirectoryName(entry.FullPath), session.RootPath);
        if (!File.Exists(entry.FullPath)) {
            throw new FileNotFoundException("本机图片已被移动或删除：" + entry.Name);
        }
        return entry;
    }

    static ImageCodecInfo FindJpegEncoder() {
        ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
        for (int i = 0; i < codecs.Length; i++) {
            if (codecs[i].FormatID == ImageFormat.Jpeg.Guid) return codecs[i];
        }
        return null;
    }

    static byte[] EncodeResizedJpeg(string filePath, int maxDim, long quality) {
        using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read))
        using (var img = Image.FromStream(fs, false, false)) {
            int srcW = img.Width;
            int srcH = img.Height;
            if (srcW <= 0 || srcH <= 0) throw new InvalidOperationException("图片尺寸无效。");
            double scale = Math.Min(1.0, (double)maxDim / Math.Max(srcW, srcH));
            int dstW = Math.Max(1, (int)Math.Round(srcW * scale));
            int dstH = Math.Max(1, (int)Math.Round(srcH * scale));
            using (var bmp = new Bitmap(dstW, dstH))
            using (var g = Graphics.FromImage(bmp))
            using (var output = new MemoryStream()) {
                g.Clear(Color.White);
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(img, new Rectangle(0, 0, dstW, dstH));
                ImageCodecInfo codec = FindJpegEncoder();
                if (codec != null) {
                    using (var encParams = new EncoderParameters(1)) {
                        encParams.Param[0] = new EncoderParameter(Encoder.Quality, quality);
                        bmp.Save(output, codec, encParams);
                    }
                } else {
                    bmp.Save(output, ImageFormat.Jpeg);
                }
                return output.ToArray();
            }
        }
    }

    static byte[] EncodePlaceholderThumb(string label) {
        using (var bmp = new Bitmap(240, 240))
        using (var g = Graphics.FromImage(bmp))
        using (var font = new Font("Microsoft YaHei UI", 12, FontStyle.Regular))
        using (var brush = new SolidBrush(Color.FromArgb(200, 206, 220)))
        using (var output = new MemoryStream()) {
            g.Clear(Color.FromArgb(30, 34, 46));
            var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString(string.IsNullOrEmpty(label) ? "RAW/WebP" : label, font, brush, new RectangleF(12, 12, 216, 216), fmt);
            bmp.Save(output, ImageFormat.Jpeg);
            return output.ToArray();
        }
    }

    static string FindFfmpeg() {
        var candidates = new List<string> {
            Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tools", "ffmpeg.exe"),
            Path.Combine(LocalPythonRunner.RuntimeRoot, "ffmpeg-hw", "ffmpeg.exe")
        };
        string envPath = Environment.GetEnvironmentVariable("PATH") ?? "";
        string[] parts = envPath.Split(';');
        for (int i = 0; i < parts.Length; i++) {
            string p = parts[i].Trim().Trim('"');
            if (Regex.IsMatch(p, @"\A[A-Za-z]:[\\/]")) {
                candidates.Add(Path.Combine(p, "ffmpeg.exe"));
            }
        }
        for (int i = 0; i < candidates.Count; i++) {
            if (File.Exists(candidates[i])) return candidates[i];
        }
        return null;
    }

    static byte[] EncodeViaFfmpeg(string filePath, int maxDim) {
        string ffmpeg = FindFfmpeg();
        if (string.IsNullOrEmpty(ffmpeg)) {
            throw new InvalidOperationException("当前格式需要 FFmpeg 支持缩放转换，请先初始化本机环境或改用 JPG/PNG 原图。");
        }
        string tempOut = Path.Combine(Path.GetTempPath(), "xuti-detail-" + Guid.NewGuid().ToString("N") + ".jpg");
        string args = "-nostdin -hide_banner -loglevel error -y -i \"" + filePath +
            "\" -frames:v 1 -vf \"scale=" + maxDim + ":" + maxDim + ":force_original_aspect_ratio=decrease\" -q:v 4 \"" + tempOut + "\"";
        try {
            var psi = new ProcessStartInfo(ffmpeg, args) {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true,
                RedirectStandardOutput = true
            };
            using (var proc = Process.Start(psi)) {
                if (!proc.WaitForExit(30000)) {
                    try { proc.Kill(); } catch {}
                    throw new TimeoutException("本机图片转换超时。");
                }
                if (proc.ExitCode != 0 || !File.Exists(tempOut)) {
                    throw new InvalidOperationException("无法读取该图片格式，请确认文件未损坏。");
                }
            }
            return File.ReadAllBytes(tempOut);
        } finally {
            try { if (File.Exists(tempOut)) File.Delete(tempOut); } catch {}
        }
    }

    public static LocalMediaIndex.Delivery CreateThumbDelivery(string sessionId, string fileId) {
        var session = RequireSession(sessionId);
        var entry = RequireEntry(session, fileId);
        byte[] bytes;
        try {
            if (GdiExts.Contains(entry.Extension)) {
                bytes = EncodeResizedJpeg(entry.FullPath, 360, 78L);
            } else if (string.Equals(entry.Extension, ".webp", StringComparison.OrdinalIgnoreCase)) {
                try { bytes = EncodeViaFfmpeg(entry.FullPath, 360); }
                catch { bytes = EncodePlaceholderThumb("WEBP"); }
            } else {
                bytes = EncodePlaceholderThumb(entry.Extension.TrimStart('.').ToUpperInvariant());
            }
        } catch {
            bytes = EncodePlaceholderThumb("预览");
        }
        return new LocalMediaIndex.Delivery {
            Content = bytes,
            Name = Path.GetFileNameWithoutExtension(entry.Name) + "-thumb.jpg",
            Mime = "image/jpeg"
        };
    }

    public static LocalMediaIndex.Delivery CreateAiUploadDelivery(string sessionId, string fileId, int maxDim) {
        var session = RequireSession(sessionId);
        var entry = RequireEntry(session, fileId);
        int clamped = Math.Max(640, Math.Min(2048, maxDim));
        byte[] bytes;
        if (GdiExts.Contains(entry.Extension)) {
            bytes = EncodeResizedJpeg(entry.FullPath, clamped, 88L);
        } else {
            bytes = EncodeViaFfmpeg(entry.FullPath, clamped);
        }
        return new LocalMediaIndex.Delivery {
            Content = bytes,
            Name = Path.GetFileNameWithoutExtension(entry.Name) + ".jpg",
            Mime = "image/jpeg"
        };
    }

    public static Dictionary<string, object> BuildComposeConfig(
        Dictionary<string, object> data,
        out string inputDir
    ) {
        string sessionId = AssistantForm.S(data, "sessionId");
        var session = RequireSession(sessionId);
        inputDir = session.RootPath;

        var rawModules = data.ContainsKey("modules") ? data["modules"] as object[] : null;
        if (rawModules == null || rawModules.Length == 0) {
            throw new InvalidOperationException("请先策划或启用至少一个详情页模块。");
        }
        var safeModules = new List<object>();
        for (int i = 0; i < rawModules.Length; i++) {
            var m = AssistantForm.D(rawModules[i]);
            string localFileId = AssistantForm.S(m, "localFileId");
            if (!string.IsNullOrEmpty(localFileId)) {
                var entry = RequireEntry(session, localFileId);
                m["localRelativePath"] = entry.Relative;
            }
            m.Remove("localFileId");
            safeModules.Add(m);
        }

        var config = new Dictionary<string, object> {
            { "inputDir", session.RootPath },
            { "platform", AssistantForm.S(data, "platform") },
            { "theme", AssistantForm.S(data, "theme") },
            { "autoRetouch", !data.ContainsKey("autoRetouch") || object.Equals(data["autoRetouch"], true) },
            { "project", data.ContainsKey("project") ? data["project"] : new Dictionary<string, object>() },
            { "modules", safeModules.ToArray() }
        };
        return config;
    }

    public static void RegisterOutputDir(string outputDir) {
        if (string.IsNullOrWhiteSpace(outputDir)) return;
        try {
            string full = Path.GetFullPath(outputDir.Trim());
            lock (Sync) {
                GrantedOutputs.Add(full);
            }
        } catch {}
    }

    public static object OpenOutput(string outputDir, bool openPreviewHtml) {
        if (string.IsNullOrWhiteSpace(outputDir)) {
            throw new InvalidOperationException("输出目录路径为空。");
        }
        string full = Path.GetFullPath(outputDir.Trim());
        bool allowed;
        lock (Sync) {
            allowed = GrantedOutputs.Contains(full);
        }
        if (!allowed) {
            throw new UnauthorizedAccessException("仅允许打开本次会话由小序生成的详情页成品目录。");
        }
        if (!Directory.Exists(full)) {
            throw new DirectoryNotFoundException("成品目录不存在或已被移动。");
        }
        if (openPreviewHtml) {
            string previewHtml = Path.Combine(full, "preview.html");
            if (!File.Exists(previewHtml)) {
                throw new FileNotFoundException("未找到离线预览文件 preview.html。");
            }
            Process.Start(new ProcessStartInfo(previewHtml) { UseShellExecute = true });
        } else {
            Process.Start(new ProcessStartInfo("explorer.exe", "\"" + full + "\"") { UseShellExecute = true });
        }
        return new { ok = true };
    }

    public static void ValidateAction(Dictionary<string, object> data, string action, string source, string current) {
        if (!LocalMediaIndex.IsStudio(source) || !LocalMediaIndex.IsStudio(current)) {
            throw new InvalidOperationException("请在 AIGC 创作空间中使用本机详情页直连功能。");
        }
        if (!AllowedActions.Contains(action)) {
            throw new InvalidOperationException("不支持的本机详情页指令。");
        }
        Guid requestId;
        if (!Guid.TryParseExact(AssistantForm.S(data, "id"), "D", out requestId)) {
            throw new InvalidOperationException("请求编号无效。");
        }
        if (action == "detail-local-thumb" || action == "detail-local-ai-file") {
            if (!Regex.IsMatch(AssistantForm.S(data, "sessionId"), @"\A[a-f0-9]{32}\z")) {
                throw new InvalidOperationException("本机文件夹会话编号无效。");
            }
            if (!Regex.IsMatch(AssistantForm.S(data, "fileId"), @"\A[a-f0-9]{32}\z")) {
                throw new InvalidOperationException("本机图片编号无效。");
            }
        }
        if (action == "detail-local-compose") {
            if (!Regex.IsMatch(AssistantForm.S(data, "sessionId"), @"\A[a-f0-9]{32}\z")) {
                throw new InvalidOperationException("本机文件夹会话编号无效。");
            }
        }
    }

    public static void SelfTest() {
        if (SuggestRole("模特上身_01.jpg") != "model") throw new Exception("SuggestRole model failed");
        if (SuggestRole("平铺_背面.png") != "back") throw new Exception("SuggestRole back failed");
        if (SuggestRole("side_profile.jpg") != "side") throw new Exception("SuggestRole side failed");
        if (SuggestRole("领口细节特写.jpg") != "detail") throw new Exception("SuggestRole detail failed");
        if (SuggestRole("studio_scene.png") != "scene") throw new Exception("SuggestRole scene failed");
        if (SuggestRole("brand_logo.png") != "brand") throw new Exception("SuggestRole brand failed");
        if (SuggestRole("DSC0001.JPG") != "front") throw new Exception("SuggestRole default front failed");

        bool rejectedOutput = false;
        try { OpenOutput(@"C:\Windows\System32", false); }
        catch (UnauthorizedAccessException) { rejectedOutput = true; }
        if (!rejectedOutput) throw new Exception("OpenOutput allowed unauthorized path");

        bool rejectedOrigin = false;
        var sample = new Dictionary<string, object> {
            { "channel", "xuti-desktop" },
            { "action", "detail-local-open" },
            { "id", Guid.NewGuid().ToString("D") }
        };
        try {
            ValidateAction(sample, "detail-local-open", "https://example.com/aigc", "https://example.com/aigc");
        } catch {
            rejectedOrigin = true;
        }
        if (!rejectedOrigin) throw new Exception("ValidateAction allowed untrusted origin");
    }
}
}
