// .NET Framework 4.8 / C# 5 strict syntax. Managed local Python setup and whitelisted batch runner.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace XutiDesktop {
static class LocalPythonRunner {
    static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false, true);
    static readonly HashSet<string> ForbiddenRootDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "windows", "program files", "program files (x86)", "programdata", "system volume information", "$recycle.bin"
    };
    static readonly object EnvLock = new object();
    static Dictionary<string, object> cachedEnvState;
    static int envSyncInProgress;

    public static string RuntimeRoot {
        get {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                IsolatedWindows.PathName,
                "runtime"
            );
        }
    }

    static string EnvStateFile {
        get { return Path.Combine(RuntimeRoot, "env-state.json"); }
    }

    public static string ResolveScriptPath(string scriptKind) {
        string fileName;
        if (scriptKind == "retouch_batch") fileName = "retouch_batch.py";
        else if (scriptKind == "video_edit_batch") fileName = "video_edit_batch.py";
        else if (scriptKind == "silent_data_batch") fileName = "silent_data_batch.py";
        else if (scriptKind == "detail_compose_local") fileName = "detail_compose_local.py";
        else if (scriptKind == "face_lock_local") fileName = "face_lock_local.py";
        else throw new InvalidOperationException("不支持的本机脚本类型：" + scriptKind);

        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string path = Path.Combine(baseDir, "scripts", fileName);
        if (!File.Exists(path)) {
            throw new FileNotFoundException("桌面端缺少受控脚本文件，请重新安装最新版桌面端：" + path);
        }
        return path;
    }

    public static string ValidateLocalDir(string raw) {
        if (string.IsNullOrWhiteSpace(raw)) {
            throw new InvalidOperationException("请提供本机文件夹路径。");
        }
        string cleaned = raw.Trim().Trim('"', '\'').TrimEnd('\\');
        if (cleaned.Length < 3 || cleaned.Length > 240) {
            throw new InvalidOperationException("本机文件夹路径长度无效。");
        }
        if (cleaned.StartsWith("\\\\")) {
            throw new InvalidOperationException("暂不支持 UNC 网络共享路径，请选择本机磁盘文件夹。");
        }
        if (!Regex.IsMatch(cleaned, @"^[A-Za-z]:\\")) {
            throw new InvalidOperationException("请填写完整的 Windows 本地盘符路径，例如 D:\\Desktop\\修图测试。");
        }
        string rest = cleaned.Substring(3);
        if (rest.IndexOfAny(new[] { '<', '>', ':', '"', '|', '?', '*' }) >= 0) {
            throw new InvalidOperationException("本机路径包含非法字符。");
        }
        string[] segments = rest.Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries);
        if (segments.Length == 0) {
            throw new InvalidOperationException("请指定盘符内的具体文件夹，勿直接指定整个磁盘根目录。");
        }
        foreach (string seg in segments) {
            if (seg == "." || seg == "..") {
                throw new InvalidOperationException("本机路径不允许包含上级目录跳转。");
            }
        }
        if (ForbiddenRootDirs.Contains(segments[0])) {
            throw new InvalidOperationException("为保障系统安全，禁止读写系统或程序目录：" + segments[0]);
        }

        string fullPath = Path.GetFullPath(cleaned);
        string root = Path.GetPathRoot(fullPath);
        DriveInfo drive = new DriveInfo(root);
        if (drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable && drive.DriveType != DriveType.Ram) {
            throw new InvalidOperationException("请选择本机固定或可移动磁盘中的普通文件夹。");
        }
        for (string probe = fullPath; !string.IsNullOrEmpty(probe); probe = Path.GetDirectoryName(probe)) {
            if (Directory.Exists(probe)) {
                FileAttributes attrs = File.GetAttributes(probe);
                if ((attrs & (FileAttributes.ReparsePoint | FileAttributes.Offline)) != 0) {
                    throw new InvalidOperationException("暂不操作符号链接或云端按需目录，请使用本机实体文件夹。");
                }
            }
        }
        return fullPath;
    }

    public static string ValidateGrantedLocalDir(string rawTarget, string rawGrantRoot) {
        string target = ValidateLocalDir(rawTarget);
        string grantRoot = ValidateLocalDir(rawGrantRoot);
        string targetWithSlash = target.TrimEnd('\\') + "\\";
        string grantWithSlash = grantRoot.TrimEnd('\\') + "\\";
        if (!targetWithSlash.StartsWith(grantWithSlash, StringComparison.OrdinalIgnoreCase)) {
            throw new UnauthorizedAccessException("目标文件夹超出已授权工作目录范围：" + target);
        }
        return target;
    }

    public static Dictionary<string, object> CurrentEnvSnapshot() {
        lock (EnvLock) {
            int cores = Math.Max(1, Environment.ProcessorCount);
            if (cachedEnvState != null) {
                var copy = new Dictionary<string, object>(cachedEnvState);
                copy["cpuCores"] = cores;
                copy["multiChannelReady"] = true;
                copy["desktopVersion"] = ShellPolicy.Version;
                return copy;
            }
            try {
                if (File.Exists(EnvStateFile)) {
                    var json = new JavaScriptSerializer { MaxJsonLength = 65536 };
                    var parsed = json.DeserializeObject(File.ReadAllText(EnvStateFile, Utf8NoBom)) as Dictionary<string, object>;
                    if (parsed != null) {
                        bool isReady = parsed.ContainsKey("ready") && object.Equals(parsed["ready"], true);
                        string py = FindExistingIsolatedPython();
                        if (isReady && !string.IsNullOrEmpty(py) &&
                            parsed.ContainsKey("desktopVersion") && object.Equals(parsed["desktopVersion"],ShellPolicy.Version) &&
                            parsed.ContainsKey("ffmpegReady") && object.Equals(parsed["ffmpegReady"],true)) {
                            parsed["cpuCores"] = cores;
                            parsed["multiChannelReady"] = true;
                            parsed["desktopVersion"] = ShellPolicy.Version;
                            cachedEnvState = parsed;
                            return new Dictionary<string, object>(cachedEnvState);
                        }
                    }
                }
            } catch {
                // Ignore corrupted cache and fall back to quick check
            }
            string isolatedPy = FindExistingIsolatedPython();
            if (!string.IsNullOrEmpty(isolatedPy)) {
                return new Dictionary<string, object> {
                    { "ready", false },
                    { "status", "uninitialized" },
                    { "cpuCores", cores },
                    { "multiChannelReady", true },
                    { "desktopVersion", ShellPolicy.Version },
                    { "stage", "检测到局部运行时，首次任务将自动校验组件" }
                };
            }
            return new Dictionary<string, object> {
                { "ready", false },
                { "status", "uninitialized" },
                { "cpuCores", cores },
                { "multiChannelReady", true },
                { "desktopVersion", ShellPolicy.Version },
                { "stage", "换新电脑或首次执行时会自动配置独立 Python 修图/剪辑环境" }
            };
        }
    }

    static void UpdateEnvSnapshot(bool ready, string status, string stage, string pythonVersion, bool ffmpegReady, string error, string hwEncoder = null) {
        var next = new Dictionary<string, object> {
            { "ready", ready },
            { "status", status },
            { "stage", string.IsNullOrEmpty(stage) ? "" : (stage.Length > 220 ? stage.Substring(0, 220) : stage) },
            { "ffmpegReady", ffmpegReady },
            { "cpuCores", Math.Max(1, Environment.ProcessorCount) },
            { "multiChannelReady", true },
            { "desktopVersion", ShellPolicy.Version },
            { "updatedAt", DateTime.UtcNow.ToString("o") }
        };
        if (!string.IsNullOrEmpty(pythonVersion)) {
            next["pythonVersion"] = pythonVersion;
        }
        if (!string.IsNullOrEmpty(hwEncoder)) {
            next["hwEncoder"] = hwEncoder;
        }
        if (ready) {
            next["packages"] = new[] { "numpy", "opencv-python-headless", "Pillow", "imageio-ffmpeg", "onnxruntime" };
        }
        if (!string.IsNullOrEmpty(error)) {
            next["error"] = error.Length > 360 ? error.Substring(0, 360) : error;
        }
        lock (EnvLock) {
            cachedEnvState = next;
            try {
                Directory.CreateDirectory(RuntimeRoot);
                var json = new JavaScriptSerializer { MaxJsonLength = 65536 };
                File.WriteAllText(EnvStateFile, json.Serialize(next), Utf8NoBom);
            } catch {
                // Best effort persistence
            }
        }
    }

    public static bool IsEnvInstalling {
        get { return Interlocked.CompareExchange(ref envSyncInProgress, 0, 0) == 1; }
    }

    public static bool IsEnvReady {
        get {
            var snap = CurrentEnvSnapshot();
            return snap != null && snap.ContainsKey("ready") && object.Equals(snap["ready"], true);
        }
    }

    static string VenvPythonPath {
        get { return Path.Combine(RuntimeRoot, "venv", "Scripts", "python.exe"); }
    }

    static string EmbedPythonPath {
        get { return Path.Combine(RuntimeRoot, "python", "python.exe"); }
    }

    static string RmbgModelPath {
        get { return Path.Combine(RuntimeRoot, "models", "rmbg-1.4.onnx"); }
    }

    static string RmbgFp16ModelPath {
        get { return Path.Combine(RuntimeRoot, "models", "rmbg-1.4-fp16.onnx"); }
    }

    static string FaceModelPath {
        get { return Path.Combine(RuntimeRoot, "models", "yunet-face.onnx"); }
    }

    static string HwFfmpegPath {
        get { return Path.Combine(RuntimeRoot, "ffmpeg-hw", "ffmpeg.exe"); }
    }

    static bool IsFileAtLeast(string path, long minBytes) {
        try {
            if (!File.Exists(path)) return false;
            return new FileInfo(path).Length >= minBytes;
        } catch {
            return false;
        }
    }

    static bool IsSegmentationModelReady() {
        return IsFileAtLeast(RmbgModelPath, 10L * 1024L * 1024L)
            || IsFileAtLeast(RmbgFp16ModelPath, 30L * 1024L * 1024L);
    }

    static bool IsAllVisionModelsReady() {
        return IsFileAtLeast(RmbgModelPath, 10L * 1024L * 1024L)
            && IsFileAtLeast(RmbgFp16ModelPath, 30L * 1024L * 1024L)
            && IsFileAtLeast(FaceModelPath, 100L * 1024L);
    }

    static async Task EnsureSegmentationModelAsync(Action<int, string> onProgress, CancellationToken ct) {
        string modelDir = Path.GetDirectoryName(RmbgModelPath);
        if (!string.IsNullOrEmpty(modelDir)) Directory.CreateDirectory(modelDir);

        if (!IsFileAtLeast(RmbgFp16ModelPath, 30L * 1024L * 1024L)) {
            try {
                if (onProgress != null) {
                    try { onProgress(82, "正在配置 GPU 加速版商业精修模型 (RMBG-1.4 FP16, ~84MB)..."); } catch {}
                }
                await DownloadFileWithFallbackAsync(
                    new[] {
                        "https://modelscope.cn/models/AI-ModelScope/RMBG-1.4/resolve/master/onnx/model_fp16.onnx",
                        "https://hf-mirror.com/briaai/RMBG-1.4/resolve/main/onnx/model_fp16.onnx"
                    },
                    RmbgFp16ModelPath,
                    ct
                ).ConfigureAwait(false);
            } catch {}
        }

        if (!IsFileAtLeast(RmbgModelPath, 10L * 1024L * 1024L)) {
            try {
                if (onProgress != null) {
                    try { onProgress(88, "正在配置 CPU 兜底商业精修模型 (RMBG-1.4 INT8, ~42MB)..."); } catch {}
                }
                await DownloadFileWithFallbackAsync(
                    new[] {
                        "https://modelscope.cn/models/AI-ModelScope/RMBG-1.4/resolve/master/onnx/model_quantized.onnx",
                        "https://hf-mirror.com/briaai/RMBG-1.4/resolve/main/onnx/model_quantized.onnx"
                    },
                    RmbgModelPath,
                    ct
                ).ConfigureAwait(false);
            } catch {}
        }

        if (!IsFileAtLeast(FaceModelPath, 100L * 1024L)) {
            try {
                if (onProgress != null) {
                    try { onProgress(92, "正在配置轻量化人脸关键点精修模型 (YuNet, 227KB)..."); } catch {}
                }
                await DownloadFileWithFallbackAsync(
                    new[] {
                        "https://hf-mirror.com/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
                        "https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"
                    },
                    FaceModelPath,
                    ct
                ).ConfigureAwait(false);
            } catch {}
        }
    }

    static string FindExistingIsolatedPython() {
        if (File.Exists(VenvPythonPath)) return VenvPythonPath;
        if (File.Exists(EmbedPythonPath)) return EmbedPythonPath;
        return null;
    }

    static string ProbePythonPackages(string pythonExe, out string versionOut, out string hwEncoderOut, out bool needsCompatHwFfmpeg) {
        versionOut = "";
        hwEncoderOut = "libx264";
        needsCompatHwFfmpeg = false;
        if (string.IsNullOrEmpty(pythonExe) || !File.Exists(pythonExe)) return "未找到 Python 可执行文件";
        try {
            Directory.CreateDirectory(RuntimeRoot);
            string probeScript = Path.Combine(RuntimeRoot, "_probe_env.py");
            string hwPathLiteral = HwFfmpegPath.Replace("\\", "\\\\");
            string code = string.Join("\n", new[] {
                "import os, sys, subprocess",
                "import numpy, cv2, PIL, imageio_ffmpeg, onnxruntime",
                "exes = []",
                "hw_exe = r'" + hwPathLiteral + "'",
                "if os.path.isfile(hw_exe): exes.append(hw_exe)",
                "img_exe = imageio_ffmpeg.get_ffmpeg_exe()",
                "assert os.path.isfile(img_exe), 'ffmpeg executable missing'",
                "if img_exe not in exes: exes.append(img_exe)",
                "enc = 'libx264'",
                "nvenc_api_mismatch = False",
                "cands = [",
                "    ('h264_nvenc', ['-c:v', 'h264_nvenc', '-preset', 'fast', '-qp', '21']),",
                "    ('h264_qsv', ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '21']),",
                "    ('h264_amf', ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '21', '-qp_p', '21']),",
                "]",
                "for exe in exes:",
                "    try:",
                "        listed = subprocess.run([exe, '-hide_banner', '-encoders'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors='ignore', timeout=8).stdout or ''",
                "        for name, args in cands:",
                "            if name in listed:",
                "                try:",
                "                    r = subprocess.run([exe, '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:r=30:d=0.1', '-frames:v', '1', '-pix_fmt', 'yuv420p'] + args + ['-f', 'null', '-'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors='ignore', timeout=4)",
                "                    if r.returncode == 0:",
                "                        enc = name",
                "                        break",
                "                    if name == 'h264_nvenc' and 'nvenc API version' in (r.stderr or ''):",
                "                        nvenc_api_mismatch = True",
                "                except Exception:",
                "                    pass",
                "        if enc != 'libx264':",
                "            break",
                "    except Exception:",
                "        pass",
                "need_compat = '1' if (enc == 'libx264' and nvenc_api_mismatch and not os.path.isfile(hw_exe)) else '0'",
                "print('OK|' + sys.version.split()[0] + '|' + enc + '|' + need_compat)"
            }) + "\n";
            File.WriteAllText(probeScript, code, Utf8NoBom);
            var res = RunProcessSync(pythonExe, new[] { probeScript }, null, 30000);
            if (res.ExitCode != 0) {
                return string.IsNullOrWhiteSpace(res.Stderr) ? "依赖检查失败" : res.Stderr.Trim();
            }
            string stdout = (res.Stdout ?? "").Trim();
            string lastLine = stdout.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries).LastOrDefault() ?? "";
            if (!lastLine.StartsWith("OK|")) return "环境响应异常";
            string[] parts = lastLine.Split('|');
            versionOut = parts.Length > 1 ? parts[1].Trim() : "";
            if (parts.Length > 2 && !string.IsNullOrEmpty(parts[2].Trim())) {
                hwEncoderOut = parts[2].Trim();
            }
            if (parts.Length > 3 && parts[3].Trim() == "1") {
                needsCompatHwFfmpeg = true;
            }
            return null;
        } catch (Exception ex) {
            return ex.Message;
        }
    }

    static async Task EnsureCompatHwFfmpegAsync(Action<int, string> onProgress, CancellationToken ct) {
        if (File.Exists(HwFfmpegPath)) return;
        string hwDir = Path.GetDirectoryName(HwFfmpegPath);
        if (string.IsNullOrEmpty(hwDir)) return;
        try {
            Directory.CreateDirectory(hwDir);
            if (onProgress != null) {
                try { onProgress(93, "检测到 NVIDIA 驱动与内置 FFmpeg NVENC API 版本不匹配，正在配置硬件兼容版 FFmpeg..."); } catch {}
            }
            string zipPath = Path.Combine(hwDir, "ffmpeg-compat.zip");
            await DownloadFileWithFallbackAsync(
                new[] {
                    "https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1/win32-x64.zip",
                    "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-win32-x64.gz"
                },
                zipPath,
                ct
            ).ConfigureAwait(false);
            if (File.Exists(zipPath)) {
                try {
                    string extractDir = Path.Combine(hwDir, "_tmp_extract");
                    if (Directory.Exists(extractDir)) Directory.Delete(extractDir, true);
                    ZipFile.ExtractToDirectory(zipPath, extractDir);
                    string foundExe = Directory.GetFiles(extractDir, "ffmpeg*.exe", SearchOption.AllDirectories).FirstOrDefault();
                    if (!string.IsNullOrEmpty(foundExe) && File.Exists(foundExe)) {
                        if (File.Exists(HwFfmpegPath)) File.Delete(HwFfmpegPath);
                        File.Move(foundExe, HwFfmpegPath);
                    }
                    Directory.Delete(extractDir, true);
                } catch {}
                try { File.Delete(zipPath); } catch {}
            }
        } catch {
            // 兼容版 FFmpeg 配置失败不阻断流程，自动平滑降级 CPU 多核
        }
    }

    static string FindSystemPython3() {
        var candidates = new List<string>();
        string localPrograms = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Python");
        if (Directory.Exists(localPrograms)) {
            foreach (string dir in Directory.GetDirectories(localPrograms, "Python3*").OrderByDescending(d => d)) {
                string exe = Path.Combine(dir, "python.exe");
                if (File.Exists(exe)) candidates.Add(exe);
            }
        }
        // Avoid Windows Store execution aliases on machines with no working interpreter.
        string launcher = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "py.exe");
        if (File.Exists(launcher)) candidates.Add(launcher);

        foreach (string candidate in candidates) {
            try {
                string[] args = candidate == launcher
                    ? new[] { "-3", "-c", "import sys; sys.maxsize > 2**32 or sys.exit(1); print(sys.version_info[0], sys.version_info[1], sys.executable, sep='|')" }
                    : new[] { "-c", "import sys; sys.maxsize > 2**32 or sys.exit(1); print(sys.version_info[0], sys.version_info[1], sys.executable, sep='|')" };
                var res = RunProcessSync(candidate, args, null, 8000);
                if (res.ExitCode != 0) continue;
                string line = (res.Stdout ?? "").Trim().Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries).LastOrDefault();
                if (string.IsNullOrEmpty(line)) continue;
                string[] parts = line.Split('|');
                int major, minor;
                if (parts.Length >= 3 && int.TryParse(parts[0], out major) && int.TryParse(parts[1], out minor)) {
                    if (major == 3 && minor >= 10 && minor <= 12 && File.Exists(parts[2].Trim())) {
                        return parts[2].Trim();
                    }
                }
            } catch {
                // Continue scanning next candidate
            }
        }
        return null;
    }

    static async Task DownloadFileWithFallbackAsync(string[] urls, string targetFile, CancellationToken ct, string expectedHash=null) {
        Exception lastErr = null;
        using (var client = new HttpClient { Timeout = TimeSpan.FromMinutes(3) }) {
            client.DefaultRequestHeaders.UserAgent.ParseAdd("XutiDesktopAssistant/1.6");
            foreach (string url in urls) {
                try {
                    using (var resp = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false)) {
                        if (!resp.IsSuccessStatusCode) {
                            lastErr = new IOException("HTTP " + (int)resp.StatusCode + " @ " + url);
                            continue;
                        }
                        string tmp = targetFile + ".downloading";
                        using (var src = await resp.Content.ReadAsStreamAsync().ConfigureAwait(false))
                        using (var dst = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None, 65536, true)) {
                            await src.CopyToAsync(dst, 65536, ct).ConfigureAwait(false);
                        }
                        if(expectedHash!=null){
                            string actual;
                            using(var stream=File.OpenRead(tmp))
                            using(var digest=System.Security.Cryptography.SHA256.Create())
                                actual=BitConverter.ToString(digest.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
                            if(actual!=expectedHash){File.Delete(tmp);throw new InvalidDataException("运行组件校验失败。");}
                        }
                        if (File.Exists(targetFile)) File.Delete(targetFile);
                        File.Move(tmp, targetFile);
                        return;
                    }
                } catch (Exception ex) {
                    if (ct.IsCancellationRequested) throw;
                    lastErr = ex;
                }
            }
        }
        throw new IOException("自动下载 Python 运行时失败：" + (lastErr != null ? lastErr.Message : "网络不可达"));
    }

    const string PipWheel="pip-26.3.1-py3-none-any.whl";
    static void ConfigureEmbedPthFile(string embedDir) {
        string[] pthFiles = Directory.GetFiles(embedDir, "python*._pth");
        foreach (string pth in pthFiles) {
            string text = File.ReadAllText(pth, Encoding.UTF8);
            text = text.Replace("#import site", "import site");
            if (text.IndexOf("Lib\\site-packages", StringComparison.OrdinalIgnoreCase) < 0) {
                text = "Lib\\site-packages\r\n" + text;
            }
            if (text.IndexOf("import site", StringComparison.OrdinalIgnoreCase) < 0) {
                text = text.TrimEnd() + "\r\nimport site\r\n";
            }
            if(File.Exists(Path.Combine(embedDir,PipWheel)) && !text.Contains(PipWheel))
                text=PipWheel+"\r\n"+text;
            File.WriteAllText(pth, text, Utf8NoBom);
        }
        Directory.CreateDirectory(Path.Combine(embedDir, "Lib", "site-packages"));
    }

    static async Task InstallPackagesWithMirrorsAsync(string pythonExe, Action<int, string> onProgress, CancellationToken ct) {
        string[][] mirrorOrders = new[] {
            new[] { "-i", "https://mirrors.aliyun.com/pypi/simple/" },
            new[] { "-i", "https://pypi.tuna.tsinghua.edu.cn/simple" },
            new string[0]
        };
        string[] dmlPackages = new[] { "numpy", "opencv-python-headless", "Pillow", "imageio-ffmpeg", "onnxruntime-directml==1.20.1" };
        string[] cpuPackages = new[] { "numpy", "opencv-python-headless", "Pillow", "imageio-ffmpeg", "onnxruntime==1.20.1" };
        string lastErr = "";

        for (int i = 0; i < mirrorOrders.Length; i++) {
            ct.ThrowIfCancellationRequested();
            string label = i == 0 ? "阿里云镜像" : i == 1 ? "清华镜像" : "官方 PyPI 源";
            onProgress(50 + i * 10, "正在通过" + label + "安装 GPU 加速商业精修与剪辑组件 (DirectML / OpenCV / FFmpeg)...");
            var args = new List<string> { "-m", "pip", "install", "--no-warn-script-location", "--prefer-binary", "--disable-pip-version-check" };
            args.AddRange(mirrorOrders[i]);
            args.AddRange(dmlPackages);
            var res = await RunProcessAsync(pythonExe, args.ToArray(), null, null, ct, 600000).ConfigureAwait(false);
            if (res.ExitCode == 0) {
                return;
            }
            // 若 DirectML 包在少数系统不兼容，回退纯 CPU 稳定版 onnxruntime==1.20.1
            var fallbackArgs = new List<string> { "-m", "pip", "install", "--no-warn-script-location", "--prefer-binary", "--disable-pip-version-check" };
            fallbackArgs.AddRange(mirrorOrders[i]);
            fallbackArgs.AddRange(cpuPackages);
            var resFallback = await RunProcessAsync(pythonExe, fallbackArgs.ToArray(), null, null, ct, 600000).ConfigureAwait(false);
            if (resFallback.ExitCode == 0) {
                return;
            }
            lastErr = string.IsNullOrWhiteSpace(resFallback.Stderr) ? resFallback.Stdout : resFallback.Stderr;
        }
        throw new InvalidOperationException("安装 Python 图像处理组件失败：" + (lastErr ?? "").Trim());
    }

    public static Task<string> EnsureEnvironmentAsync(Action<int, string> onProgress, CancellationToken ct) {
        // 强制在后台线程池执行环境探测与包安装，彻底脱离 WinForms UI SynchronizationContext 防止死锁
        return Task.Run(async () => {
            Action<int, string> report = (pct, msg) => {
                UpdateEnvSnapshot(false, "installing", msg, null, false, null);
                if (onProgress != null) {
                    try { onProgress(pct, msg); } catch {}
                }
            };

            if (Interlocked.CompareExchange(ref envSyncInProgress, 1, 0) != 0) {
                for (int wait = 0; wait < 240; wait++) {
                    ct.ThrowIfCancellationRequested();
                    await Task.Delay(1000, ct).ConfigureAwait(false);
                    if (Interlocked.CompareExchange(ref envSyncInProgress, 0, 0) == 0) break;
                }
                string readyPy = FindExistingIsolatedPython();
                string verReady;
                string encReady;
                bool needCompatReady;
                if (!string.IsNullOrEmpty(readyPy) && ProbePythonPackages(readyPy, out verReady, out encReady, out needCompatReady) == null) {
                    UpdateEnvSnapshot(true, "ready", "本机 Python 修图/剪辑环境已就绪", verReady, true, null, encReady);
                    return readyPy;
                }
                throw new InvalidOperationException("正在配置本机 Python 环境，请稍后再试。");
            }

            try {
                Directory.CreateDirectory(RuntimeRoot);
                string existing = FindExistingIsolatedPython();
                string ver;
                string encExisting;
                bool needCompatExisting;
                if (!string.IsNullOrEmpty(existing) && ProbePythonPackages(existing, out ver, out encExisting, out needCompatExisting) == null) {
                    if (needCompatExisting) {
                        await EnsureCompatHwFfmpegAsync(report, ct).ConfigureAwait(false);
                        ProbePythonPackages(existing, out ver, out encExisting, out needCompatExisting);
                    }
                    if (!IsAllVisionModelsReady()) {
                        await EnsureSegmentationModelAsync(report, ct).ConfigureAwait(false);
                    }
                    UpdateEnvSnapshot(true, "ready", "本机 GPU 加速 AI 商业精修与剪辑环境已就绪", ver, true, null, encExisting);
                    if (onProgress != null) {
                        try { onProgress(100, "本机 GPU 加速 AI 商业精修与剪辑环境校验通过"); } catch {}
                    }
                    return existing;
                }

                report(10, "首次使用或新电脑检测中：查找本地 Python 或准备便携版运行时...");
                string targetPy = null;
                string sysPy = FindSystemPython3();
                if (!string.IsNullOrEmpty(sysPy)) {
                    string venvDir = Path.Combine(RuntimeRoot, "venv");
                    report(25, "已找到系统 Python，正在创建独立隔离运行环境...");
                    var venvRes = await RunProcessAsync(sysPy, new[] { "-m", "venv", venvDir }, null, null, ct, 120000).ConfigureAwait(false);
                    if (venvRes.ExitCode == 0 && File.Exists(VenvPythonPath)) {
                        targetPy = VenvPythonPath;
                    }
                }

                if (string.IsNullOrEmpty(targetPy)) {
                    string embedDir = Path.Combine(RuntimeRoot, "python");
                    if (!File.Exists(EmbedPythonPath)) {
                        report(20, "正在自动准备便携版 Python 3.12 运行时...");
                        string zipFile = Path.Combine(RuntimeRoot, "python-embed.zip");
                        await DownloadFileWithFallbackAsync(new[] {
                            "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip",
                            "https://registry.npmmirror.com/-/binary/python/3.12.10/python-3.12.10-embed-amd64.zip"
                        }, zipFile,ct,"4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3").ConfigureAwait(false);
                        string staging=embedDir+".preparing-"+Guid.NewGuid().ToString("N");
                        try {
                            ZipFile.ExtractToDirectory(zipFile,staging);
                            ConfigureEmbedPthFile(staging);
                            if(!File.Exists(Path.Combine(staging,"python.exe")))throw new InvalidDataException("Python 文件不完整。");
                            if(Directory.Exists(embedDir))Directory.Move(embedDir,embedDir+".old-"+Guid.NewGuid().ToString("N"));
                            Directory.Move(staging,embedDir);
                        } finally {
                            if(Directory.Exists(staging))Directory.Delete(staging,true);
                            try {File.Delete(zipFile);}catch(IOException){}
                        }
                    }
                    var pipCheck = await RunProcessAsync(EmbedPythonPath, new[] { "-m", "pip", "--version" }, null, null, ct, 15000).ConfigureAwait(false);
                    if (pipCheck.ExitCode != 0) {
                        report(35, "正在校验并配置 pip...");
                        await DownloadFileWithFallbackAsync(new[]{
                            "https://files.pythonhosted.org/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/"+PipWheel,
                            "https://mirrors.aliyun.com/pypi/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/"+PipWheel
                        },Path.Combine(embedDir,PipWheel),ct,"5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb").ConfigureAwait(false);
                        ConfigureEmbedPthFile(embedDir);
                        var verify=await RunProcessAsync(EmbedPythonPath,new[]{"-m","pip","--version"},null,null,ct,15000).ConfigureAwait(false);
                        if(verify.ExitCode!=0)throw new InvalidOperationException("本机 pip 校验失败，请重新配置。");
                    }
                    targetPy = EmbedPythonPath;
                }

                await InstallPackagesWithMirrorsAsync(targetPy, report, ct).ConfigureAwait(false);
                await EnsureSegmentationModelAsync(report, ct).ConfigureAwait(false);

                report(94, "正在核验 OpenCV / ONNX AI / Pillow / FFmpeg 模块与硬件编码器...");
                string hwEnc;
                bool needCompatAfter;
                string probeErr = ProbePythonPackages(targetPy, out ver, out hwEnc, out needCompatAfter);
                if (probeErr != null) {
                    throw new InvalidOperationException("环境安装后校验未通过：" + probeErr);
                }
                if (needCompatAfter) {
                    await EnsureCompatHwFfmpegAsync(report, ct).ConfigureAwait(false);
                    ProbePythonPackages(targetPy, out ver, out hwEnc, out needCompatAfter);
                }

                UpdateEnvSnapshot(true, "ready", "本机 AI 商业精修与剪辑环境已就绪", ver, true, null, hwEnc);
                if (onProgress != null) {
                    try { onProgress(100, "本机 AI 商业精修与剪辑环境已就绪"); } catch {}
                }
                return targetPy;
            } catch (Exception ex) {
                UpdateEnvSnapshot(false, "error", "环境自动配置失败", null, false, ex.Message);
                throw;
            } finally {
                Interlocked.Exchange(ref envSyncInProgress, 0);
            }
        }, ct);
    }

    public static Task RunJobAsync(
        Dictionary<string, object> job,
        Func<string, string, int, Task<bool>> reportProgressAsync,
        Func<Dictionary<string, object>, Task> uploadPreviewAsync,
        Func<bool, string, Dictionary<string, object>, string, Task> completeAsync,
        CancellationToken ct,
        Func<string, string, CancellationToken, Task<bool>> downloadJobAssetAsync = null
    ) {
        // 全程在后台线程池运行，绝不阻塞 WinForms UI 主线程或同步等待 HTTP 进度上报
        return Task.Run(async () => {
            string scriptKind = AssistantForm.S(job, "scriptKind");
            string title = AssistantForm.S(job, "title");
            var rawParams = AssistantForm.D(job.ContainsKey("params") ? job["params"] : null);
            string tempDir = Path.Combine(Path.GetTempPath(), "xuti-py-job-" + Guid.NewGuid().ToString("N"));
            string localOutputDir = "";
            bool completedOk = false;
            Dictionary<string, object> summaryOut = new Dictionary<string, object>();
            string failureMessage = "";
            int canceledFlag = 0;
            long lastProgressReportTick = 0;
            int progressInFlight = 0;

            Action<string, string, int, bool> fireProgress = (st, msg, pct, force) => {
                long nowMs = Environment.TickCount & int.MaxValue;
                if (!force && (nowMs - Interlocked.Read(ref lastProgressReportTick) < 550 || Interlocked.CompareExchange(ref progressInFlight, 1, 0) != 0)) {
                    return;
                }
                if (force) {
                    Interlocked.Exchange(ref progressInFlight, 1);
                }
                Interlocked.Exchange(ref lastProgressReportTick, nowMs);
                Task.Run(async () => {
                    try {
                        string safeStage = string.IsNullOrWhiteSpace(msg) ? "本机处理中" : msg.Replace("\r", " ").Replace("\n", " ").Trim();
                        if (safeStage.Length > 220) safeStage = safeStage.Substring(0, 220);
                        bool c = await reportProgressAsync(st, safeStage, pct).ConfigureAwait(false);
                        if (c) Interlocked.Exchange(ref canceledFlag, 1);
                    } catch {
                    } finally {
                        Interlocked.Exchange(ref progressInFlight, 0);
                    }
                });
            };

            try {
                string workspaceGrantRoot = AssistantForm.S(job, "workspaceGrantRoot");
                string inputDir = !string.IsNullOrWhiteSpace(workspaceGrantRoot)
                    ? ValidateGrantedLocalDir(AssistantForm.S(rawParams, "inputDir"), workspaceGrantRoot)
                    : ValidateLocalDir(AssistantForm.S(rawParams, "inputDir"));
                if (!Directory.Exists(inputDir)) {
                    throw new DirectoryNotFoundException("本机找不到指定文件夹：" + inputDir);
                }
                rawParams["inputDir"] = inputDir;
                string scriptPath = ResolveScriptPath(scriptKind);

                string pythonExe = await EnsureEnvironmentAsync((pct, stage) => {
                    fireProgress("PREPARING_ENV", stage, Math.Min(25, Math.Max(2, pct / 4)), true);
                }, ct).ConfigureAwait(false);

                if (await reportProgressAsync("RUNNING", "正在启动本机极速引擎：" + title, 10).ConfigureAwait(false)) {
                    throw new OperationCanceledException("任务已在网页端停止");
                }

                string previewDir = Path.Combine(tempDir, "previews");
                Directory.CreateDirectory(previewDir);
                string manifestPath = Path.Combine(tempDir, "manifest.json");
                string configPath = Path.Combine(tempDir, "config.json");

                var serializer = new JavaScriptSerializer { MaxJsonLength = 4000000 };
                string referenceImagePath = "";
                if (rawParams.ContainsKey("referenceImageBase64")) {
                    string refB64 = AssistantForm.S(rawParams, "referenceImageBase64");
                    string refOrigName = AssistantForm.S(rawParams, "referenceImageName");
                    rawParams.Remove("referenceImageBase64");
                    if (!string.IsNullOrWhiteSpace(refB64)) {
                        try {
                            byte[] refBytes = Convert.FromBase64String(refB64);
                            string safeRefName = string.IsNullOrWhiteSpace(refOrigName)
                                ? "reference_guide.jpg"
                                : Regex.Replace(Path.GetFileName(refOrigName), @"[^\w\u4e00-\u9fff\.\-]+", "_");
                            if (safeRefName.Length > 80) safeRefName = safeRefName.Substring(0, 80);
                            if (!safeRefName.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase)
                                && !safeRefName.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase)
                                && !safeRefName.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
                                && !safeRefName.EndsWith(".webp", StringComparison.OrdinalIgnoreCase)) {
                                safeRefName = safeRefName + ".jpg";
                            }
                            string refLocalFile = Path.Combine(tempDir, safeRefName);
                            File.WriteAllBytes(refLocalFile, refBytes);
                            referenceImagePath = refLocalFile;
                        } catch {
                            referenceImagePath = "";
                        }
                    }
                }
                if (string.IsNullOrEmpty(referenceImagePath) && rawParams.ContainsKey("referenceImage")) {
                    string rawRefImg = AssistantForm.S(rawParams, "referenceImage").Trim().Trim('"', '\'');
                    if (Regex.IsMatch(rawRefImg, @"^[A-Za-z]:\\")) {
                        string refParent = Path.GetDirectoryName(rawRefImg);
                        if (!string.IsNullOrEmpty(refParent)) {
                            ValidateLocalDir(refParent);
                        }
                    }
                }

                var aiRefinedMap = new Dictionary<string, string>();
                if (rawParams.ContainsKey("aiRefinedAssets")) {
                    var assetsRaw = rawParams["aiRefinedAssets"] as object[];
                    rawParams.Remove("aiRefinedAssets");
                    if (assetsRaw != null && assetsRaw.Length > 0 && downloadJobAssetAsync != null) {
                        string refinedDir = Path.Combine(tempDir, "ai_refined");
                        Directory.CreateDirectory(refinedDir);
                        int dlDone = 0;
                        int dlTotal = assetsRaw.Length;
                        fireProgress("RUNNING", "正在流式拉回云端 AI 深度精修成品 (0/" + dlTotal + ")...", 12, true);
                        using (var dlSem = new SemaphoreSlim(4, 4)) {
                            var dlTasks = new List<Task>();
                            var mapLock = new object();
                            for (int aiIdx = 0; aiIdx < assetsRaw.Length; aiIdx++) {
                                var item = AssistantForm.D(assetsRaw[aiIdx]);
                                string srcName = AssistantForm.S(item, "sourceName");
                                string fileId = AssistantForm.S(item, "fileId");
                                if (string.IsNullOrEmpty(srcName) || string.IsNullOrEmpty(fileId)) continue;
                                int capturedIdx = aiIdx;
                                dlTasks.Add(Task.Run(async () => {
                                    await dlSem.WaitAsync(ct).ConfigureAwait(false);
                                    try {
                                        string localTarget = Path.Combine(refinedDir, "ai_" + (capturedIdx + 1).ToString("D2") + ".jpg");
                                        bool dlOk = await downloadJobAssetAsync(fileId, localTarget, ct).ConfigureAwait(false);
                                        if (dlOk && File.Exists(localTarget)) {
                                            lock (mapLock) {
                                                aiRefinedMap[srcName] = localTarget;
                                            }
                                        }
                                        int cur = Interlocked.Increment(ref dlDone);
                                        fireProgress("RUNNING", "已拉回云端 AI 深度精修成品 (" + cur + "/" + dlTotal + ")", 12 + (cur * 12 / Math.Max(1, dlTotal)), cur == dlTotal);
                                    } finally {
                                        dlSem.Release();
                                    }
                                }, ct));
                            }
                            await Task.WhenAll(dlTasks.ToArray()).ConfigureAwait(false);
                        }
                    }
                }

                var configObj = new Dictionary<string, object> {
                    { "jobId", AssistantForm.S(job, "id") },
                    { "previewDir", previewDir },
                    { "manifestPath", manifestPath },
                    { "params", rawParams }
                };
                if (aiRefinedMap.Count > 0) {
                    configObj["aiRefinedMap"] = aiRefinedMap;
                }
                if (!string.IsNullOrEmpty(referenceImagePath)) {
                    configObj["referenceImagePath"] = referenceImagePath;
                }
                if (IsFileAtLeast(RmbgFp16ModelPath, 30L * 1024L * 1024L)) {
                    configObj["gpuModelPath"] = RmbgFp16ModelPath;
                }
                if (IsFileAtLeast(RmbgModelPath, 10L * 1024L * 1024L)) {
                    configObj["modelPath"] = RmbgModelPath;
                }
                if (IsFileAtLeast(FaceModelPath, 100L * 1024L)) {
                    configObj["faceModelPath"] = FaceModelPath;
                }
                if (File.Exists(HwFfmpegPath)) {
                    configObj["ffmpegPath"] = HwFfmpegPath;
                }
                File.WriteAllText(configPath, serializer.Serialize(configObj), Utf8NoBom);

                var procRes = await RunProcessAsync(
                    pythonExe,
                    new[] { "-u", scriptPath, "--config", configPath },
                    inputDir,
                    line => {
                        if (line.StartsWith("PROGRESS ")) {
                            string rest = line.Substring(9).Trim();
                            int spaceIdx = rest.IndexOf(' ');
                            int pct = 20;
                            string stage = rest;
                            if (spaceIdx > 0) {
                                int parsedPct;
                                if (int.TryParse(rest.Substring(0, spaceIdx), out parsedPct)) {
                                    pct = Math.Max(5, Math.Min(95, parsedPct));
                                    stage = rest.Substring(spaceIdx + 1).Trim();
                                }
                            }
                            fireProgress("RUNNING", stage, pct, pct >= 94);
                        }
                        return Interlocked.CompareExchange(ref canceledFlag, 0, 0) == 0;
                    },
                    ct,
                    2700000
                ).ConfigureAwait(false);

                if (Interlocked.CompareExchange(ref canceledFlag, 0, 0) == 1 || ct.IsCancellationRequested) {
                    throw new OperationCanceledException("任务已在网页端停止");
                }
                if (procRes.ExitCode != 0 || !File.Exists(manifestPath)) {
                    string errMsg = string.IsNullOrWhiteSpace(procRes.Stderr) ? procRes.Stdout : procRes.Stderr;
                    throw new InvalidOperationException("本机脚本执行未完成：" + (string.IsNullOrWhiteSpace(errMsg) ? "未知错误" : errMsg.Trim()));
                }

                var manifest = AssistantForm.D(serializer.DeserializeObject(File.ReadAllText(manifestPath, Utf8NoBom)));
                localOutputDir = AssistantForm.S(manifest, "localOutputDir");
                var previews = manifest.ContainsKey("previews") ? manifest["previews"] as object[] : null;

                if (previews != null && previews.Length > 0) {
                    if (await reportProgressAsync("UPLOADING_PREVIEWS", "正在并发回传 " + previews.Length + " 张压缩预览图至网页", 96).ConfigureAwait(false)) {
                        throw new OperationCanceledException("任务已在网页端停止");
                    }
                    // 4 路并发高速上传压缩预览图，避免单张串行跨网往返延迟
                    using (var sem = new SemaphoreSlim(4, 4)) {
                        var uploadTasks = new List<Task>();
                        for (int i = 0; i < previews.Length; i++) {
                            ct.ThrowIfCancellationRequested();
                            var p = AssistantForm.D(previews[i]);
                            string prevPath = AssistantForm.S(p, "previewPath");
                            if (!File.Exists(prevPath)) continue;
                            byte[] bytes = File.ReadAllBytes(prevPath);
                            var uploadPayload = new Dictionary<string, object> {
                                { "fileName", AssistantForm.S(p, "fileName") },
                                { "mime", "image/jpeg" },
                                { "base64", Convert.ToBase64String(bytes) },
                                { "originalName", AssistantForm.S(p, "originalName") },
                            };
                            if (p.ContainsKey("width")) uploadPayload["width"] = Convert.ToInt32(p["width"]);
                            if (p.ContainsKey("height")) uploadPayload["height"] = Convert.ToInt32(p["height"]);
                            if (p.ContainsKey("originalBytes")) uploadPayload["originalBytes"] = Convert.ToInt64(p["originalBytes"]);
                            uploadTasks.Add(Task.Run(async () => {
                                await sem.WaitAsync(ct).ConfigureAwait(false);
                                try {
                                    await uploadPreviewAsync(uploadPayload).ConfigureAwait(false);
                                } finally {
                                    sem.Release();
                                }
                            }, ct));
                        }
                        await Task.WhenAll(uploadTasks.ToArray()).ConfigureAwait(false);
                    }
                }

                summaryOut = new Dictionary<string, object> {
                    { "sourceCount", manifest.ContainsKey("sourceCount") ? manifest["sourceCount"] : 0 },
                    { "outputCount", manifest.ContainsKey("outputCount") ? manifest["outputCount"] : 0 },
                    { "durationSec", manifest.ContainsKey("durationSec") ? manifest["durationSec"] : 0 },
                    { "note", AssistantForm.S(manifest, "note") },
                    { "outputs", manifest.ContainsKey("outputs") ? manifest["outputs"] : new object[0] }
                };
                if (manifest.ContainsKey("parallelWorkers")) summaryOut["parallelWorkers"] = manifest["parallelWorkers"];
                if (manifest.ContainsKey("avgMsPerImage")) summaryOut["avgMsPerImage"] = manifest["avgMsPerImage"];
                if (manifest.ContainsKey("videoEncoder")) summaryOut["videoEncoder"] = manifest["videoEncoder"];
                if (manifest.ContainsKey("hardwareAccelerated")) summaryOut["hardwareAccelerated"] = manifest["hardwareAccelerated"];
                if (manifest.ContainsKey("editMode")) summaryOut["editMode"] = manifest["editMode"];
                if (manifest.ContainsKey("hdrMode")) summaryOut["hdrMode"] = manifest["hdrMode"];
                if (manifest.ContainsKey("editPlanSummary")) summaryOut["editPlanSummary"] = manifest["editPlanSummary"];
                if (manifest.ContainsKey("mediaInventory")) summaryOut["mediaInventory"] = manifest["mediaInventory"];
                if (manifest.ContainsKey("referenceAnalysis")) summaryOut["referenceAnalysis"] = manifest["referenceAnalysis"];
                if (manifest.ContainsKey("aiStage")) summaryOut["aiStage"] = manifest["aiStage"];
                if (manifest.ContainsKey("aiPreparedSources")) summaryOut["aiPreparedSources"] = manifest["aiPreparedSources"];
                if (manifest.ContainsKey("aiPreparedReference")) summaryOut["aiPreparedReference"] = manifest["aiPreparedReference"];
                if (manifest.ContainsKey("aiCloudRefinedCount")) summaryOut["aiCloudRefinedCount"] = manifest["aiCloudRefinedCount"];
                if (manifest.ContainsKey("totalDetectedCount")) summaryOut["totalDetectedCount"] = manifest["totalDetectedCount"];
                if (manifest.ContainsKey("inferenceBackend")) summaryOut["inferenceBackend"] = manifest["inferenceBackend"];
                if (manifest.ContainsKey("faceRefinementEnabled")) summaryOut["faceRefinementEnabled"] = manifest["faceRefinementEnabled"];
                if (manifest.ContainsKey("seriesLockEnabled")) summaryOut["seriesLockEnabled"] = manifest["seriesLockEnabled"];
                if (manifest.ContainsKey("channelPreset")) summaryOut["channelPreset"] = manifest["channelPreset"];
                if (manifest.ContainsKey("beforeAfterPath")) summaryOut["beforeAfterPath"] = manifest["beforeAfterPath"];
                if (manifest.ContainsKey("fidelityAudits")) summaryOut["fidelityAudits"] = manifest["fidelityAudits"];
                completedOk = true;
            } catch (OperationCanceledException) {
                failureMessage = "本机任务已取消";
            } catch (Exception ex) {
                failureMessage = ex.Message;
            } finally {
                try {
                    if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
                } catch {}
            }
            string safeOutputDir = (localOutputDir ?? "").Trim();
            if (safeOutputDir.Length > 250) safeOutputDir = safeOutputDir.Substring(0, 250);
            string safeError = (failureMessage ?? "").Replace("\r", " ").Replace("\n", " ").Trim();
            if (safeError.Length > 460) safeError = safeError.Substring(0, 460);
            bool completeReported = false;
            try {
                await completeAsync(completedOk, safeOutputDir, summaryOut, safeError).ConfigureAwait(false);
                completeReported = true;
            } catch {}
            if (!completeReported) {
                // 若因网络抖动或附加字段异常导致回执失败，用最简错误载荷兜底重传一次，避免网页端长期空等超时
                try {
                    await completeAsync(
                        false,
                        "",
                        new Dictionary<string, object>(),
                        string.IsNullOrEmpty(safeError) ? "本机脚本执行回执上报失败，请重试" : safeError.Substring(0, Math.Min(safeError.Length, 240))
                    ).ConfigureAwait(false);
                } catch {}
            }
        });
    }

    sealed class ProcessResult {
        public int ExitCode;
        public string Stdout;
        public string Stderr;
    }

    static string QuoteArg(string arg) {
        if (string.IsNullOrEmpty(arg)) return "\"\"";
        if (arg.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return arg;
        return "\"" + arg.Replace("\"", "\\\"") + "\"";
    }

    static string JoinArgs(string[] args) {
        return string.Join(" ", args.Select(QuoteArg).ToArray());
    }

    static ProcessResult RunProcessSync(string fileName, string[] args, string workingDir, int timeoutMs) {
        return RunProcessAsync(fileName, args, workingDir, null, CancellationToken.None, timeoutMs).GetAwaiter().GetResult();
    }

    [StructLayout(LayoutKind.Sequential)]
    struct LASTINPUTINFO {
        public uint cbSize;
        public uint dwTime;
    }

    [DllImport("user32.dll")]
    static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    /** 检测用户最近一次物理键鼠输入距今毫秒数，用于实现前台人机零冲突自动让路。 */
    static uint GetUserIdleMs() {
        try {
            var info = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
            if (!GetLastInputInfo(ref info)) return 60000;
            uint nowTick = unchecked((uint)Environment.TickCount);
            return unchecked(nowTick - info.dwTime);
        } catch {
            return 60000;
        }
    }

    static void AdjustProcessPriorityForUser(Process proc) {
        try {
            if (proc == null || proc.HasExited) return;
            uint idleMs = GetUserIdleMs();
            // 用户近 15 秒内在前台操作时自动降为 BelowNormal 绝不卡顿；空闲超过 20 秒恢复 Normal 满血跑
            ProcessPriorityClass desired = idleMs < 15000 ? ProcessPriorityClass.BelowNormal : ProcessPriorityClass.Normal;
            if (proc.PriorityClass != desired) {
                proc.PriorityClass = desired;
            }
        } catch {
            // 进程可能刚退出，忽略
        }
    }

    public static async Task<Dictionary<string, object>> RunDetailComposeLocalAsync(
        string inputDir,
        Dictionary<string, object> configBody,
        Action<int, string> onProgress,
        CancellationToken ct
    ) {
        string validatedDir = ValidateLocalDir(inputDir);
        string scriptPath = ResolveScriptPath("detail_compose_local");
        string pythonExe = await EnsureEnvironmentAsync(onProgress, ct).ConfigureAwait(false);
        string tempDir = Path.Combine(Path.GetTempPath(), "xuti-detail-compose-" + Guid.NewGuid().ToString("N"));
        string previewDir = Path.Combine(tempDir, "previews");
        string configPath = Path.Combine(tempDir, "config.json");
        string manifestPath = Path.Combine(tempDir, "manifest.json");
        Directory.CreateDirectory(previewDir);

        var serializer = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
        configBody["inputDir"] = validatedDir;
        configBody["previewDir"] = previewDir;
        configBody["manifestPath"] = manifestPath;
        File.WriteAllText(configPath, serializer.Serialize(configBody), Utf8NoBom);

        var procRes = await RunProcessAsync(
            pythonExe,
            new[] { "-u", scriptPath, "--config", configPath },
            validatedDir,
            line => {
                if (line.StartsWith("PROGRESS ")) {
                    string rest = line.Substring(9).Trim();
                    int sp = rest.IndexOf(' ');
                    int pct = 20;
                    string stage = rest;
                    if (sp > 0) {
                        int parsed;
                        if (int.TryParse(rest.Substring(0, sp), out parsed)) {
                            pct = Math.Max(0, Math.Min(100, parsed));
                            stage = rest.Substring(sp + 1).Trim();
                        }
                    }
                    if (onProgress != null) {
                        try { onProgress(pct, stage); } catch {}
                    }
                }
                return !ct.IsCancellationRequested;
            },
            ct,
            300000
        ).ConfigureAwait(false);

        if (procRes.ExitCode != 0 || !File.Exists(manifestPath)) {
            string errMsg = string.IsNullOrWhiteSpace(procRes.Stderr) ? procRes.Stdout : procRes.Stderr;
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true); } catch {}
            throw new InvalidOperationException("本机详情页排版未完成：" + (string.IsNullOrWhiteSpace(errMsg) ? "未知错误" : errMsg.Trim()));
        }

        var manifest = AssistantForm.D(serializer.DeserializeObject(File.ReadAllText(manifestPath, Utf8NoBom)));
        manifest["_tempDir"] = tempDir;
        return manifest;
    }

    public static async Task<Dictionary<string, object>> RunFaceLockLocalAsync(
        string sourcePath,
        string targetPath,
        string outputPath,
        bool enhance,
        Action<int, string> onProgress,
        CancellationToken ct
    ) {
        string scriptPath = ResolveScriptPath("face_lock_local");
        string pythonExe = await EnsureEnvironmentAsync(onProgress, ct).ConfigureAwait(false);
        string modelDir = Path.Combine(RuntimeRoot, "models");
        Directory.CreateDirectory(modelDir);
        string manifestPath = Path.Combine(Path.GetDirectoryName(outputPath) ?? Path.GetTempPath(), "face-lock-manifest.json");
        var args = new List<string> {
            "-u",
            scriptPath,
            "--mode", "swap",
            "--source", sourcePath,
            "--target", targetPath,
            "--output", outputPath,
            "--model-dir", modelDir,
            "--manifest", manifestPath
        };
        if (!enhance) args.Add("--no-enhance");

        var procRes = await RunProcessAsync(
            pythonExe,
            args.ToArray(),
            Path.GetDirectoryName(outputPath),
            line => {
                if (line.StartsWith("PROGRESS ")) {
                    string rest = line.Substring(9).Trim();
                    int sp = rest.IndexOf(' ');
                    int pct = 20;
                    string stage = rest;
                    if (sp > 0) {
                        int parsed;
                        if (int.TryParse(rest.Substring(0, sp), out parsed)) {
                            pct = Math.Max(0, Math.Min(100, parsed));
                            stage = rest.Substring(sp + 1).Trim();
                        }
                    }
                    if (onProgress != null) {
                        try { onProgress(pct, stage); } catch {}
                    }
                }
                return !ct.IsCancellationRequested;
            },
            ct,
            300000
        ).ConfigureAwait(false);

        if (procRes.ExitCode != 0 || !File.Exists(outputPath) || !File.Exists(manifestPath)) {
            string errMsg = string.IsNullOrWhiteSpace(procRes.Stderr) ? procRes.Stdout : procRes.Stderr;
            throw new InvalidOperationException("本机物理锁脸未完成：" + (string.IsNullOrWhiteSpace(errMsg) ? "未知错误" : errMsg.Trim()));
        }

        var serializer = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        return AssistantForm.D(serializer.DeserializeObject(File.ReadAllText(manifestPath, Utf8NoBom)));
    }

    static Task<ProcessResult> RunProcessAsync(
        string fileName,
        string[] args,
        string workingDir,
        Func<string, bool> onStdoutLine,
        CancellationToken ct,
        int timeoutMs
    ) {
        return Task.Run(() => {
            var psi = new ProcessStartInfo {
                FileName = fileName,
                Arguments = JoinArgs(args),
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
            psi.EnvironmentVariables["PYTHONUTF8"] = "1";
            if (!string.IsNullOrEmpty(workingDir) && Directory.Exists(workingDir)) {
                psi.WorkingDirectory = workingDir;
            }

            using (var job = FilePlanRunner.WorkerJob())
            using (var proc = Process.Start(psi)) {
                if (proc == null) throw new IOException("无法启动本机进程：" + fileName);
                try {
                    FilePlanRunner.AssignProcessToJobObject(job, proc.Handle);
                } catch {
                    // Best-effort job assignment; process may already exit immediately on fast probes
                }
                AdjustProcessPriorityForUser(proc);
                var stdoutBuf = new StringBuilder();
                var stderrBuf = new StringBuilder();
                var outDone = new ManualResetEventSlim(false);
                var errDone = new ManualResetEventSlim(false);
                proc.OutputDataReceived += (s, e) => {
                    if (e.Data == null) { outDone.Set(); return; }
                    stdoutBuf.AppendLine(e.Data);
                    if (onStdoutLine != null) {
                        bool keepGoing = onStdoutLine(e.Data);
                        if (!keepGoing) {
                            try { proc.Kill(); } catch {}
                        }
                    }
                };
                proc.ErrorDataReceived += (s, e) => {
                    if (e.Data == null) { errDone.Set(); return; }
                    stderrBuf.AppendLine(e.Data);
                };
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();

                var sw = Stopwatch.StartNew();
                long lastPriorityTick = 0;
                while (!proc.WaitForExit(200)) {
                    if (ct.IsCancellationRequested) {
                        try { proc.Kill(); } catch {}
                        throw new OperationCanceledException(ct);
                    }
                    if (sw.ElapsedMilliseconds - lastPriorityTick >= 3000) {
                        lastPriorityTick = sw.ElapsedMilliseconds;
                        AdjustProcessPriorityForUser(proc);
                    }
                    if (sw.ElapsedMilliseconds > timeoutMs) {
                        try { proc.Kill(); } catch {}
                        throw new TimeoutException("本机 Python 脚本执行超时");
                    }
                }
                outDone.Wait(2000);
                errDone.Wait(2000);
                return new ProcessResult {
                    ExitCode = proc.ExitCode,
                    Stdout = stdoutBuf.ToString(),
                    Stderr = stderrBuf.ToString(),
                };
            }
        });
    }

    public static int SelfTest() {
        string[] blocked = new[] {
            @"C:\Windows\System32",
            @"C:\Program Files\Python",
            @"\\server\share\photos",
            @"D:\Desktop\..\Windows",
            @"D:\",
            ""
        };
        foreach (string bad in blocked) {
            bool rejected = false;
            try { ValidateLocalDir(bad); } catch { rejected = true; }
            if (!rejected) throw new Exception("LocalPythonRunner accepted blocked path: " + bad);
        }

        string tempSample = Path.Combine(Path.GetTempPath(), "xuti-py-selftest-" + Guid.NewGuid().ToString("N"));
        string tempSibling = tempSample + "_secret";
        string tempSub = Path.Combine(tempSample, "sub");
        Directory.CreateDirectory(tempSub);
        Directory.CreateDirectory(tempSibling);
        try {
            string okPath = ValidateLocalDir(tempSample + "\\");
            if (!string.Equals(okPath, tempSample, StringComparison.OrdinalIgnoreCase)) {
                throw new Exception("LocalPythonRunner altered valid local directory: " + okPath);
            }
            ValidateGrantedLocalDir(tempSample, tempSample);
            ValidateGrantedLocalDir(tempSub, tempSample);
            foreach (string escaped in new[] { tempSibling, tempSample + @"\..\" + Path.GetFileName(tempSibling) }) {
                bool rejected = false;
                try { ValidateGrantedLocalDir(escaped, tempSample); } catch { rejected = true; }
                if (!rejected) throw new Exception("ValidateGrantedLocalDir accepted escaped path: " + escaped);
            }
        } finally {
            try { Directory.Delete(tempSample, true); } catch {}
            try { Directory.Delete(tempSibling, true); } catch {}
        }

        string retouchScript = ResolveScriptPath("retouch_batch");
        string videoScript = ResolveScriptPath("video_edit_batch");
        string silentScript = ResolveScriptPath("silent_data_batch");
        string detailScript = ResolveScriptPath("detail_compose_local");
        string faceLockScript = ResolveScriptPath("face_lock_local");
        if (!File.Exists(retouchScript) || !File.Exists(videoScript) || !File.Exists(silentScript) || !File.Exists(detailScript) || !File.Exists(faceLockScript)) {
            throw new Exception("Missing packaged Python runner scripts");
        }
        return 0;
    }

    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    class VistaFileOpenDialogCom {}

    [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileOpenDialogCom {
        [PreserveSig] int Show([In] IntPtr parent);
        void SetFileTypes(uint cFileTypes, [In] IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise([In, MarshalAs(UnmanagedType.Interface)] object pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder([In, MarshalAs(UnmanagedType.Interface)] IShellItemCom psi);
        void SetFolder([In, MarshalAs(UnmanagedType.Interface)] IShellItemCom psi);
        void GetFolder([MarshalAs(UnmanagedType.Interface)] out IShellItemCom ppsi);
        void GetCurrentSelection([MarshalAs(UnmanagedType.Interface)] out IShellItemCom ppsi);
        void SetFileName([In, MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([In, MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([In, MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([In, MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult([MarshalAs(UnmanagedType.Interface)] out IShellItemCom ppsi);
        void AddPlace([In, MarshalAs(UnmanagedType.Interface)] IShellItemCom psi, int fdap);
        void SetDefaultExtension([In, MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close([MarshalAs(UnmanagedType.Error)] int hr);
        void SetClientGuid([In] ref Guid guid);
        void ClearClientData();
        void SetFilter([MarshalAs(UnmanagedType.Interface)] IntPtr pFilter);
        void GetResults([MarshalAs(UnmanagedType.Interface)] out IntPtr ppenum);
        void GetSelectedItems([MarshalAs(UnmanagedType.Interface)] out IntPtr ppsai);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItemCom {
        void BindToHandler(IntPtr pbc, [In] ref Guid bhid, [In] ref Guid riid, out IntPtr ppv);
        void GetParent([MarshalAs(UnmanagedType.Interface)] out IShellItemCom ppsi);
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare([In, MarshalAs(UnmanagedType.Interface)] IShellItemCom psi, uint hint, out int piOrder);
    }

    public static bool PickLocalFolderDialog(IWin32Window owner, string title, out string selectedPath) {
        selectedPath = "";
        Form topOwner = null;
        IWin32Window effectiveOwner = owner;
        try {
            if (effectiveOwner == null) {
                var screen = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(100, 100, 800, 600);
                topOwner = new Form {
                    TopMost = true,
                    ShowInTaskbar = false,
                    FormBorderStyle = FormBorderStyle.FixedToolWindow,
                    StartPosition = FormStartPosition.Manual,
                    Opacity = 0.01,
                    Size = new Size(1, 1),
                    Location = new Point(screen.Left + screen.Width / 2, screen.Top + screen.Height / 2)
                };
                topOwner.Show();
                topOwner.Activate();
                effectiveOwner = topOwner;
            }

            string rawPicked = null;
            bool handledByModern = false;
            IFileOpenDialogCom dialog = null;
            try {
                dialog = (IFileOpenDialogCom)(new VistaFileOpenDialogCom());
                uint options;
                dialog.GetOptions(out options);
                // FOS_PICKFOLDERS(0x20) | FOS_FORCEFILESYSTEM(0x40) | FOS_PATHMUSTEXIST(0x800) | FOS_DONTADDTORECENT(0x2000000)
                dialog.SetOptions(options | 0x20u | 0x40u | 0x800u | 0x2000000u);
                if (!string.IsNullOrEmpty(title)) {
                    dialog.SetTitle(title);
                }
                dialog.SetOkButtonLabel("选择此素材文件夹");
                int hr = dialog.Show(effectiveOwner != null ? effectiveOwner.Handle : IntPtr.Zero);
                const int ERROR_CANCELLED = unchecked((int)0x800704C7);
                if (hr == ERROR_CANCELLED) {
                    return false;
                }
                if (hr == 0) {
                    IShellItemCom item;
                    dialog.GetResult(out item);
                    if (item != null) {
                        try {
                            string fsPath;
                            item.GetDisplayName(0x80058000u, out fsPath);
                            rawPicked = fsPath;
                            handledByModern = true;
                        } finally {
                            Marshal.ReleaseComObject(item);
                        }
                    }
                }
            } catch {
                handledByModern = false;
            } finally {
                if (dialog != null) {
                    try { Marshal.ReleaseComObject(dialog); } catch {}
                }
            }

            if (!handledByModern) {
                using (var fallback = new FolderBrowserDialog {
                    Description = string.IsNullOrEmpty(title) ? "选择需要本机极速处理的原片或视频文件夹" : title,
                    ShowNewFolderButton = false
                }) {
                    if (fallback.ShowDialog(effectiveOwner) != DialogResult.OK) {
                        return false;
                    }
                    rawPicked = fallback.SelectedPath;
                }
            }

            if (string.IsNullOrWhiteSpace(rawPicked)) {
                return false;
            }
            selectedPath = ValidateLocalDir(rawPicked);
            return true;
        } finally {
            if (topOwner != null) {
                try { topOwner.Close(); topOwner.Dispose(); } catch {}
            }
        }
    }
}
}
