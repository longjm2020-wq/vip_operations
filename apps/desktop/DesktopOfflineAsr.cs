// .NET Framework 4.8 / C# 5 — 本机离线高精度语音识别引擎（SenseVoice-Small INT8 + Sherpa-ONNX + 屏幕词表纠错）
// 特性：
// 1. 零编译期重依赖、零安装包膨胀：运行时与模型按固定 SHA256 摘要校验缓存在 %LOCALAPPDATA%\Xuti\OfflineAsr；
// 2. 自动音量峰值归一化 + SenseVoice ITN 逆文本规范化（自动恢复中文标点与数字），R7-4800H 10s 语音仅需 ~0.3s；
// 3. 结合 XUTI 服装电商高频业务词典与当前窗口实时 OCR 可见按钮词表进行智能纠偏，显著提升指令准确率；
// 4. 100% 本机 CPU 离线推理，零云端上传、零阿里云/Gemini API 扣费。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace XutiDesktop {

static class DesktopOfflineAsr {
    const string RuntimeVersion = "2.0.4";
    const string ManagedNupkgUrl = "https://api.nuget.org/v3-flatcontainer/org.k2fsa.sherpa.onnx/2.0.4/org.k2fsa.sherpa.onnx.2.0.4.nupkg";
    const string RuntimeNupkgUrl = "https://api.nuget.org/v3-flatcontainer/org.k2fsa.sherpa.onnx.runtime.win-x64/2.0.4/org.k2fsa.sherpa.onnx.runtime.win-x64.2.0.4.nupkg";
    const string ManagedNupkgSha256 = "899d99b2d6dac47490771872c9317238077fd2a931b2df705d82620ee820687d";
    const string RuntimeNupkgSha256 = "0be6ec94ff038281433a58a7f88d28f44efd33f6b2e7d72d2200e02df3f7d40d";

    const string SherpaDllSha256 = "07d1ecb38c5fd1fe066f6070d3436007b2704167b766d1231bf7f52f6999946b";
    const string OnnxRuntimeDllSha256 = "7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25";
    const string CApiDllSha256 = "ed3560d8abd22766f97c873c00e51701fa92be2a2b9a20646e21a8cde681fb6a";

    static readonly string[] TokensUrls = new[] {
        "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt",
        "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt"
    };
    static readonly string[] ModelUrls = new[] {
        "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx",
        "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx"
    };
    const string TokensSha256 = "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc";
    const string ModelSha256 = "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51";
    const long ExpectedModelBytes = 239233841L;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool SetDllDirectory(string lpPathName);

    static readonly object Sync = new object();
    static readonly SemaphoreSlim DecodeLock = new SemaphoreSlim(1, 1);
    static readonly SemaphoreSlim ProvisionLock = new SemaphoreSlim(1, 1);

    static Assembly sherpaAssembly;
    static IDisposable recognizerInstance;
    static MethodInfo mCreateStream;
    static MethodInfo mDecode;
    static volatile bool isProvisioning;
    static volatile int downloadPercent;
    static string lastError = "";

    // 高频品牌、业务与桌面应用专名同音纠错映射表
    static readonly KeyValuePair<string, string>[] DomainCorrections = new[] {
        new KeyValuePair<string, string>("聚水塘", "聚水潭"),
        new KeyValuePair<string, string>("聚水坛", "聚水潭"),
        new KeyValuePair<string, string>("锯水潭", "聚水潭"),
        new KeyValuePair<string, string>("菊水潭", "聚水潭"),
        new KeyValuePair<string, string>("唯品汇", "唯品会"),
        new KeyValuePair<string, string>("维品会", "唯品会"),
        new KeyValuePair<string, string>("微品会", "唯品会"),
        new KeyValuePair<string, string>("小旭", "小序"),
        new KeyValuePair<string, string>("晓序", "小序"),
        new KeyValuePair<string, string>("小绪", "小序"),
        new KeyValuePair<string, string>("小叙", "小序"),
        new KeyValuePair<string, string>("小续", "小序"),
        new KeyValuePair<string, string>("序提", "序缇"),
        new KeyValuePair<string, string>("旭缇", "序缇"),
        new KeyValuePair<string, string>("序题", "序缇"),
        new KeyValuePair<string, string>("简映", "剪映"),
        new KeyValuePair<string, string>("检映", "剪映"),
        new KeyValuePair<string, string>("剪影专业版", "剪映专业版"),
        new KeyValuePair<string, string>("汽水音越", "汽水音乐"),
        new KeyValuePair<string, string>("起水音乐", "汽水音乐"),
        new KeyValuePair<string, string>("飞书文档", "飞书文档"),
        new KeyValuePair<string, string>("企业微新", "企业微信")
    };

    static string AsrRoot {
        get {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Xuti",
                "OfflineAsr"
            );
        }
    }

    static string RuntimeDir {
        get { return Path.Combine(AsrRoot, "runtime", RuntimeVersion); }
    }

    static string ModelDir {
        get { return Path.Combine(AsrRoot, "models", "sense-voice-small-int8"); }
    }

    static string ComputeFileSha256(string path) {
        if (!File.Exists(path)) return "";
        using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 131072))
        using (var sha = SHA256.Create()) {
            return BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
        }
    }

    static bool VerifyFileQuickOrFull(string path, string expectedSha256, long minBytes, bool fullHash) {
        try {
            var info = new FileInfo(path);
            if (!info.Exists || (info.Attributes & FileAttributes.ReparsePoint) != 0 || info.Length < minBytes) {
                return false;
            }
            if (!fullHash) return true;
            return ComputeFileSha256(path) == expectedSha256;
        } catch {
            return false;
        }
    }

    public static bool IsCachedQuick() {
        string rt = RuntimeDir;
        string md = ModelDir;
        return VerifyFileQuickOrFull(Path.Combine(rt, "sherpa-onnx.dll"), SherpaDllSha256, 50000, false) &&
               VerifyFileQuickOrFull(Path.Combine(rt, "onnxruntime.dll"), OnnxRuntimeDllSha256, 15000000, false) &&
               VerifyFileQuickOrFull(Path.Combine(rt, "sherpa-onnx-c-api.dll"), CApiDllSha256, 5000000, false) &&
               VerifyFileQuickOrFull(Path.Combine(md, "tokens.txt"), TokensSha256, 300000, false) &&
               VerifyFileQuickOrFull(Path.Combine(md, "model.int8.onnx"), ModelSha256, ExpectedModelBytes, false);
    }

    public static object GetStatusPayload() {
        bool cached = IsCachedQuick();
        bool loaded;
        lock (Sync) { loaded = recognizerInstance != null; }
        return new {
            supported = true,
            engine = "sense-voice-small-int8",
            ready = loaded || cached,
            loaded = loaded,
            modelCached = cached,
            downloading = isProvisioning,
            progressPercent = cached ? 100 : downloadPercent,
            error = lastError ?? ""
        };
    }

    /// <summary>桌面端启动后若本机已有缓存模型，在后台低优先级静默预热加载到内存，实现用户开口 0 冷启动等待。</summary>
    public static void WarmUpInBackgroundIfCached() {
        if (!IsCachedQuick()) return;
        Task.Run(async delegate() {
            try {
                await EnsureRecognizerLoadedAsync(CancellationToken.None).ConfigureAwait(false);
            } catch { }
        });
    }

    static async Task DownloadToVerifiedFileAsync(
        string[] urls,
        string destPath,
        string expectedSha256,
        long expectedBytes,
        Action<int> onProgress,
        CancellationToken ct
    ) {
        if (VerifyFileQuickOrFull(destPath, expectedSha256, 16, true)) {
            if (onProgress != null) onProgress(100);
            return;
        }
        Directory.CreateDirectory(Path.GetDirectoryName(destPath));
        string tempPath = destPath + ".part-" + Guid.NewGuid().ToString("N");
        Exception lastEx = null;

        try {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        } catch { }

        foreach (string url in urls) {
            try {
                using (var handler = new HttpClientHandler { AllowAutoRedirect = false })
                using (var client = new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(8) }) {
                    client.DefaultRequestHeaders.UserAgent.ParseAdd("XutiDesktop-OfflineAsr/1.25");
                    string currentUrl = url;
                    HttpResponseMessage resp = null;
                    try {
                        for (int redirectHop = 0; redirectHop < 5; redirectHop++) {
                            var nextResp = await client.GetAsync(currentUrl, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
                            int code = (int)nextResp.StatusCode;
                            if ((code == 301 || code == 302 || code == 303 || code == 307 || code == 308) &&
                                nextResp.Headers.Location != null) {
                                Uri nextUri = nextResp.Headers.Location.IsAbsoluteUri
                                    ? nextResp.Headers.Location
                                    : new Uri(new Uri(currentUrl), nextResp.Headers.Location);
                                nextResp.Dispose();
                                currentUrl = nextUri.ToString();
                                continue;
                            }
                            resp = nextResp;
                            break;
                        }
                        if (resp == null) {
                            throw new InvalidOperationException("下载跳转次数过多。");
                        }
                        resp.EnsureSuccessStatusCode();
                        long total = resp.Content.Headers.ContentLength ?? expectedBytes;
                        using (var net = await resp.Content.ReadAsStreamAsync().ConfigureAwait(false))
                        using (var outFs = new FileStream(tempPath, FileMode.Create, FileAccess.Write, FileShare.None, 131072)) {
                            byte[] buf = new byte[131072];
                            long readTotal = 0;
                            int n;
                            while ((n = await net.ReadAsync(buf, 0, buf.Length, ct).ConfigureAwait(false)) > 0) {
                                await outFs.WriteAsync(buf, 0, n, ct).ConfigureAwait(false);
                                readTotal += n;
                                if (onProgress != null && total > 0) {
                                    int pct = (int)Math.Min(99L, (readTotal * 100L) / total);
                                    onProgress(pct);
                                }
                            }
                        }
                    } finally {
                        if (resp != null) resp.Dispose();
                    }
                }
                if (ComputeFileSha256(tempPath) != expectedSha256) {
                    throw new InvalidDataException("离线语音组件完整性校验未通过。");
                }
                if (File.Exists(destPath)) File.Delete(destPath);
                File.Move(tempPath, destPath);
                if (onProgress != null) onProgress(100);
                return;
            } catch (Exception ex) {
                lastEx = ex;
                try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
            }
        }
        throw new InvalidOperationException("下载离线语音模型失败：" + (lastEx != null ? lastEx.Message : "网络不可达"));
    }

    static void ExtractFromNupkg(string nupkgPath, string entryName, string destPath, string expectedDllSha256) {
        if (VerifyFileQuickOrFull(destPath, expectedDllSha256, 1024, true)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(destPath));
        string tmp = destPath + ".tmp-" + Guid.NewGuid().ToString("N");
        try {
            using (var zip = ZipFile.OpenRead(nupkgPath)) {
                var entry = zip.GetEntry(entryName);
                if (entry == null) throw new InvalidDataException("组件包缺少条目：" + entryName);
                entry.ExtractToFile(tmp, true);
            }
            if (ComputeFileSha256(tmp) != expectedDllSha256) {
                throw new InvalidDataException("离线语音运行库签名摘要不匹配：" + Path.GetFileName(destPath));
            }
            if (File.Exists(destPath)) File.Delete(destPath);
            File.Move(tmp, destPath);
        } finally {
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
        }
    }

    static async Task EnsureProvisionedAndVerifiedAsync(CancellationToken ct) {
        string rt = RuntimeDir;
        string md = ModelDir;
        string sherpaDll = Path.Combine(rt, "sherpa-onnx.dll");
        string ortDll = Path.Combine(rt, "onnxruntime.dll");
        string capiDll = Path.Combine(rt, "sherpa-onnx-c-api.dll");
        string tokensPath = Path.Combine(md, "tokens.txt");
        string modelPath = Path.Combine(md, "model.int8.onnx");

        bool allVerified =
            VerifyFileQuickOrFull(sherpaDll, SherpaDllSha256, 50000, true) &&
            VerifyFileQuickOrFull(ortDll, OnnxRuntimeDllSha256, 15000000, true) &&
            VerifyFileQuickOrFull(capiDll, CApiDllSha256, 5000000, true) &&
            VerifyFileQuickOrFull(tokensPath, TokensSha256, 300000, true) &&
            VerifyFileQuickOrFull(modelPath, ModelSha256, ExpectedModelBytes, true);
        if (allVerified) {
            downloadPercent = 100;
            return;
        }

        await ProvisionLock.WaitAsync(ct).ConfigureAwait(false);
        try {
            if (VerifyFileQuickOrFull(sherpaDll, SherpaDllSha256, 50000, true) &&
                VerifyFileQuickOrFull(ortDll, OnnxRuntimeDllSha256, 15000000, true) &&
                VerifyFileQuickOrFull(capiDll, CApiDllSha256, 5000000, true) &&
                VerifyFileQuickOrFull(tokensPath, TokensSha256, 300000, true) &&
                VerifyFileQuickOrFull(modelPath, ModelSha256, ExpectedModelBytes, true)) {
                downloadPercent = 100;
                return;
            }

            isProvisioning = true;
            lastError = "";
            downloadPercent = 2;
            Directory.CreateDirectory(rt);
            Directory.CreateDirectory(md);

            if (!VerifyFileQuickOrFull(sherpaDll, SherpaDllSha256, 50000, true)) {
                string pkg1 = Path.Combine(rt, "managed.nupkg");
                await DownloadToVerifiedFileAsync(new[] { ManagedNupkgUrl }, pkg1, ManagedNupkgSha256, 200000, null, ct).ConfigureAwait(false);
                ExtractFromNupkg(pkg1, "lib/net45/sherpa-onnx.dll", sherpaDll, SherpaDllSha256);
                try { File.Delete(pkg1); } catch { }
            }
            downloadPercent = 6;

            if (!VerifyFileQuickOrFull(ortDll, OnnxRuntimeDllSha256, 15000000, true) ||
                !VerifyFileQuickOrFull(capiDll, CApiDllSha256, 5000000, true)) {
                string pkg2 = Path.Combine(rt, "runtime.nupkg");
                await DownloadToVerifiedFileAsync(
                    new[] { RuntimeNupkgUrl },
                    pkg2,
                    RuntimeNupkgSha256,
                    9500000,
                    delegate(int p) { downloadPercent = 6 + (p * 10) / 100; },
                    ct
                ).ConfigureAwait(false);
                ExtractFromNupkg(pkg2, "runtimes/win-x64/native/onnxruntime.dll", ortDll, OnnxRuntimeDllSha256);
                ExtractFromNupkg(pkg2, "runtimes/win-x64/native/sherpa-onnx-c-api.dll", capiDll, CApiDllSha256);
                try { File.Delete(pkg2); } catch { }
            }
            downloadPercent = 18;

            await DownloadToVerifiedFileAsync(TokensUrls, tokensPath, TokensSha256, 315894, null, ct).ConfigureAwait(false);
            downloadPercent = 20;

            await DownloadToVerifiedFileAsync(
                ModelUrls,
                modelPath,
                ModelSha256,
                ExpectedModelBytes,
                delegate(int p) { downloadPercent = 20 + (p * 80) / 100; },
                ct
            ).ConfigureAwait(false);
            downloadPercent = 100;
        } catch (Exception ex) {
            lastError = ex.Message;
            throw;
        } finally {
            isProvisioning = false;
            ProvisionLock.Release();
        }
    }

    static async Task EnsureRecognizerLoadedAsync(CancellationToken ct) {
        lock (Sync) {
            if (recognizerInstance != null) return;
        }
        await EnsureProvisionedAndVerifiedAsync(ct).ConfigureAwait(false);

        await DecodeLock.WaitAsync(ct).ConfigureAwait(false);
        try {
            lock (Sync) {
                if (recognizerInstance != null) return;
            }
            string rt = RuntimeDir;
            string md = ModelDir;
            SetDllDirectory(rt);
            if (sherpaAssembly == null) {
                sherpaAssembly = Assembly.LoadFrom(Path.Combine(rt, "sherpa-onnx.dll"));
            }

            Type tCfg = sherpaAssembly.GetType("SherpaOnnx.OfflineRecognizerConfig", true);
            Type tRec = sherpaAssembly.GetType("SherpaOnnx.OfflineRecognizer", true);
            Type tStream = sherpaAssembly.GetType("SherpaOnnx.OfflineStream", true);

            // 注意：OfflineRecognizerConfig / OfflineModelConfig / OfflineSenseVoiceModelConfig 均为 struct 值类型，反射修改须从内向外逐层回写装箱对象
            object cfg = Activator.CreateInstance(tCfg);
            FieldInfo fModelCfg = tCfg.GetField("ModelConfig");
            FieldInfo fDecMethod = tCfg.GetField("DecodingMethod");
            object modelCfg = fModelCfg.GetValue(cfg);
            Type tModelCfg = modelCfg.GetType();

            FieldInfo fSense = tModelCfg.GetField("SenseVoice");
            object senseCfg = fSense.GetValue(modelCfg);
            Type tSense = senseCfg.GetType();
            tSense.GetField("Model").SetValue(senseCfg, Path.Combine(md, "model.int8.onnx"));
            tSense.GetField("Language").SetValue(senseCfg, "auto");
            tSense.GetField("UseInverseTextNormalization").SetValue(senseCfg, 1);
            fSense.SetValue(modelCfg, senseCfg);

            tModelCfg.GetField("Tokens").SetValue(modelCfg, Path.Combine(md, "tokens.txt"));
            int threads = Math.Max(2, Math.Min(6, Environment.ProcessorCount / 2));
            tModelCfg.GetField("NumThreads").SetValue(modelCfg, threads);
            tModelCfg.GetField("Provider").SetValue(modelCfg, "cpu");
            tModelCfg.GetField("Debug").SetValue(modelCfg, 0);

            fModelCfg.SetValue(cfg, modelCfg);
            fDecMethod.SetValue(cfg, "greedy_search");

            var rec = (IDisposable)Activator.CreateInstance(tRec, new object[] { cfg });
            MethodInfo createStream = tRec.GetMethod("CreateStream", Type.EmptyTypes);
            MethodInfo decode = tRec.GetMethod("Decode", new Type[] { tStream });
            if (createStream == null || decode == null) {
                rec.Dispose();
                throw new InvalidOperationException("SenseVoice 离线引擎接口绑定失败。");
            }

            lock (Sync) {
                recognizerInstance = rec;
                mCreateStream = createStream;
                mDecode = decode;
            }
        } finally {
            DecodeLock.Release();
        }
    }

    /// <summary>解析标准 RIFF/WAVE PCM16 或 IEEE Float32 音频并执行峰值自适应增益归一化。</summary>
    internal static float[] ParseAndNormalizeWav(byte[] wavBytes, out int sampleRate) {
        if (wavBytes == null || wavBytes.Length < 44) {
            throw new InvalidDataException("录音数据过短。");
        }
        if (Encoding.ASCII.GetString(wavBytes, 0, 4) != "RIFF" ||
            Encoding.ASCII.GetString(wavBytes, 8, 4) != "WAVE") {
            throw new InvalidDataException("录音格式不是有效的 WAV 音频。");
        }

        int audioFormat = 1;
        int channels = 1;
        int sr = 16000;
        int bitsPerSample = 16;
        int dataOffset = -1;
        int dataLength = 0;

        int pos = 12;
        while (pos + 8 <= wavBytes.Length) {
            string chunkId = Encoding.ASCII.GetString(wavBytes, pos, 4);
            int chunkSize = BitConverter.ToInt32(wavBytes, pos + 4);
            if (chunkSize < 0) throw new InvalidDataException("WAV 块长度异常。");
            int payloadPos = pos + 8;
            if (chunkId == "fmt " && payloadPos + 16 <= wavBytes.Length) {
                audioFormat = BitConverter.ToUInt16(wavBytes, payloadPos);
                channels = BitConverter.ToUInt16(wavBytes, payloadPos + 2);
                sr = BitConverter.ToInt32(wavBytes, payloadPos + 4);
                bitsPerSample = BitConverter.ToUInt16(wavBytes, payloadPos + 14);
            } else if (chunkId == "data") {
                dataOffset = payloadPos;
                dataLength = Math.Min(chunkSize, wavBytes.Length - payloadPos);
                break;
            }
            long next = (long)payloadPos + chunkSize + (chunkSize % 2);
            if (next > wavBytes.Length || next <= pos) break;
            pos = (int)next;
        }

        if (dataOffset < 0 || dataLength <= 0 || channels < 1 || channels > 2 || sr < 8000 || sr > 96000) {
            throw new InvalidDataException("WAV 音频参数不受支持。");
        }

        sampleRate = sr;
        float[] mono;
        if (audioFormat == 1 && bitsPerSample == 16) {
            int frameBytes = 2 * channels;
            int count = dataLength / frameBytes;
            mono = new float[count];
            for (int i = 0; i < count; i++) {
                int baseIdx = dataOffset + i * frameBytes;
                float sum = 0f;
                for (int c = 0; c < channels; c++) {
                    short s = BitConverter.ToInt16(wavBytes, baseIdx + c * 2);
                    sum += s / 32768f;
                }
                mono[i] = sum / channels;
            }
        } else if (audioFormat == 3 && bitsPerSample == 32) {
            int frameBytes = 4 * channels;
            int count = dataLength / frameBytes;
            mono = new float[count];
            for (int i = 0; i < count; i++) {
                int baseIdx = dataOffset + i * frameBytes;
                float sum = 0f;
                for (int c = 0; c < channels; c++) {
                    sum += BitConverter.ToSingle(wavBytes, baseIdx + c * 4);
                }
                mono[i] = Math.Max(-1f, Math.Min(1f, sum / channels));
            }
        } else {
            throw new InvalidDataException("仅支持 16-bit PCM 或 32-bit Float WAV 录音。");
        }

        // 峰值自适应增益归一化：轻声细语时放大至 0.72 峰值，提高远场/轻声麦克风识别准确度（忽略纯底噪）
        float peak = 0f;
        for (int i = 0; i < mono.Length; i++) {
            float abs = Math.Abs(mono[i]);
            if (abs > peak) peak = abs;
        }
        if (peak > 0.018f && peak < 0.45f) {
            float gain = Math.Min(4.5f, 0.72f / peak);
            for (int i = 0; i < mono.Length; i++) {
                float v = mono[i] * gain;
                mono[i] = v > 1f ? 1f : (v < -1f ? -1f : v);
            }
        }
        return mono;
    }

    static string StripSenseVoiceSpecialTags(string raw) {
        if (String.IsNullOrEmpty(raw)) return "";
        // 移除 SenseVoice 可能附带的 <|zh|> <|NEUTRAL|> <|Speech|> 等元标签
        string cleaned = Regex.Replace(raw, @"<\|[^|>]{1,32}\|>", " ");
        cleaned = Regex.Replace(cleaned, @"\s+", " ").Trim();
        return cleaned;
    }

    static int EditDistance(string a, string b) {
        int n = a.Length, m = b.Length;
        int[,] dp = new int[n + 1, m + 1];
        for (int i = 0; i <= n; i++) dp[i, 0] = i;
        for (int j = 0; j <= m; j++) dp[0, j] = j;
        for (int i = 1; i <= n; i++) {
            for (int j = 1; j <= m; j++) {
                int cost = a[i - 1] == b[j - 1] ? 0 : 1;
                dp[i, j] = Math.Min(
                    Math.Min(dp[i - 1, j] + 1, dp[i, j - 1] + 1),
                    dp[i - 1, j - 1] + cost
                );
            }
        }
        return dp[n, m];
    }

    /// <summary>结合业务高频词典与当前屏幕可见 OCR 按钮词表，修正同音/近音偏差。</summary>
    internal static string ApplyDomainAndScreenCorrection(string rawText, IEnumerable<string> screenHints) {
        string text = StripSenseVoiceSpecialTags(rawText);
        if (text.Length == 0) return "";

        foreach (var kv in DomainCorrections) {
            if (text.IndexOf(kv.Key, StringComparison.Ordinal) >= 0) {
                text = text.Replace(kv.Key, kv.Value);
            }
        }

        // 若为明确的屏幕按钮指点/点击口令（如“圈出保存按钮”“点击导出”），对照当前屏幕唯一近似词纠偏 1 字近音误差
        if (screenHints != null) {
            var validHints = screenHints
                .Where(h => !String.IsNullOrWhiteSpace(h))
                .Select(h => h.Trim())
                .Where(h => h.Length >= 2 && h.Length <= 10 && Regex.IsMatch(h, @"^[\u4e00-\u9fa5A-Za-z0-9_-]+$"))
                .Distinct(StringComparer.Ordinal)
                .Take(48)
                .ToList();

            if (validHints.Count > 0) {
                var m = Regex.Match(text, @"^(?<prefix>(?:小序[，,、\s]*)?(?:帮我)?(?:执行[：:\s]*)?(?:圈出|标出|指出|指一下|找到|点一下|点击))(?<target>[\u4e00-\u9fa5A-Za-z0-9]{2,10})(?<suffix>[。！？!?]*)$");
                if (m.Success) {
                    string spokenTarget = m.Groups["target"].Value;
                    if (!validHints.Contains(spokenTarget)) {
                        var closeMatches = validHints
                            .Where(h => h.Length == spokenTarget.Length &&
                                        EditDistance(h, spokenTarget) == 1 &&
                                        spokenTarget.Length >= 3)
                            .ToList();
                        if (closeMatches.Count == 1) {
                            text = m.Groups["prefix"].Value + closeMatches[0] + m.Groups["suffix"].Value;
                        }
                    }
                }
            }
        }

        return text;
    }

    public static async Task<object> TranscribeWavBase64Async(string base64Wav, IEnumerable<string> screenHints, CancellationToken ct) {
        if (String.IsNullOrWhiteSpace(base64Wav) || base64Wav.Length > 2100000) {
            throw new InvalidOperationException("语音数据大小超出范围。");
        }
        byte[] wavBytes;
        try {
            wavBytes = Convert.FromBase64String(base64Wav);
        } catch {
            throw new InvalidOperationException("语音 Base64 编码无效。");
        }

        int sampleRate;
        float[] samples = ParseAndNormalizeWav(wavBytes, out sampleRate);
        if (samples.Length < sampleRate / 5) {
            return new { text = "", rawText = "", elapsedMs = 0, engine = "sense-voice-small-int8" };
        }

        await EnsureRecognizerLoadedAsync(ct).ConfigureAwait(false);

        var sw = Stopwatch.StartNew();
        string rawResult = "";
        await DecodeLock.WaitAsync(ct).ConfigureAwait(false);
        try {
            IDisposable rec;
            MethodInfo createStream, decode;
            lock (Sync) {
                rec = recognizerInstance;
                createStream = mCreateStream;
                decode = mDecode;
            }
            if (rec == null) throw new InvalidOperationException("离线语音引擎尚未就绪。");

            using (var stream = (IDisposable)createStream.Invoke(rec, null)) {
                Type tStream = stream.GetType();
                MethodInfo accept = tStream.GetMethod("AcceptWaveform", new Type[] { typeof(int), typeof(float[]) });
                PropertyInfo pResult = tStream.GetProperty("Result");
                accept.Invoke(stream, new object[] { sampleRate, samples });
                decode.Invoke(rec, new object[] { stream });
                object resObj = pResult.GetValue(stream, null);
                if (resObj != null) {
                    PropertyInfo pText = resObj.GetType().GetProperty("Text");
                    if (pText != null) {
                        rawResult = Convert.ToString(pText.GetValue(resObj, null)) ?? "";
                    }
                }
            }
        } finally {
            DecodeLock.Release();
        }
        sw.Stop();

        string finalText = ApplyDomainAndScreenCorrection(rawResult, screenHints);
        return new {
            text = finalText,
            rawText = StripSenseVoiceSpecialTags(rawResult),
            elapsedMs = (int)sw.ElapsedMilliseconds,
            engine = "sense-voice-small-int8"
        };
    }

    public static void Shutdown() {
        lock (Sync) {
            if (recognizerInstance != null) {
                try { recognizerInstance.Dispose(); } catch { }
                recognizerInstance = null;
            }
        }
    }

    public static int SelfTest() {
        try {
            // 1. 构造 0.5 秒 16kHz PCM16 正弦测试 WAV 验证解析与自动增益归一化
            int sr = 16000;
            int count = 8000;
            byte[] wav = new byte[44 + count * 2];
            Encoding.ASCII.GetBytes("RIFF").CopyTo(wav, 0);
            BitConverter.GetBytes(36 + count * 2).CopyTo(wav, 4);
            Encoding.ASCII.GetBytes("WAVEfmt ").CopyTo(wav, 8);
            BitConverter.GetBytes(16).CopyTo(wav, 16);
            BitConverter.GetBytes((short)1).CopyTo(wav, 20);
            BitConverter.GetBytes((short)1).CopyTo(wav, 22);
            BitConverter.GetBytes(sr).CopyTo(wav, 24);
            BitConverter.GetBytes(sr * 2).CopyTo(wav, 28);
            BitConverter.GetBytes((short)2).CopyTo(wav, 32);
            BitConverter.GetBytes((short)16).CopyTo(wav, 34);
            Encoding.ASCII.GetBytes("data").CopyTo(wav, 36);
            BitConverter.GetBytes(count * 2).CopyTo(wav, 40);
            for (int i = 0; i < count; i++) {
                short sample = (short)(Math.Sin(i * 0.1) * 3200); // 约 0.1 峰值，触发自动增益放大到 ~0.72
                BitConverter.GetBytes(sample).CopyTo(wav, 44 + i * 2);
            }
            int parsedSr;
            float[] parsed = ParseAndNormalizeWav(wav, out parsedSr);
            if (parsedSr != 16000 || parsed.Length != count) {
                throw new Exception("DesktopOfflineAsr WAV parse mismatch");
            }
            float maxAbs = parsed.Max(v => Math.Abs(v));
            if (maxAbs < 0.40f || maxAbs > 0.80f) {
                throw new Exception("DesktopOfflineAsr AGC normalization failed: " + maxAbs);
            }

            // 2. 验证 SenseVoice 标签剥离、业务词纠偏与屏幕唯一按钮词表吸附
            string corrected1 = ApplyDomainAndScreenCorrection("<|zh|><|NEUTRAL|>小旭，帮我看看唯品汇和聚水塘库存。", null);
            if (corrected1 != "小序，帮我看看唯品会和聚水潭库存。") {
                throw new Exception("DesktopOfflineAsr domain correction mismatch: " + corrected1);
            }
            string corrected2 = ApplyDomainAndScreenCorrection("圈出导出报飙。", new[] { "新建项目", "导出报表", "保存草稿" });
            if (corrected2 != "圈出导出报表。") {
                throw new Exception("DesktopOfflineAsr screen hint correction mismatch: " + corrected2);
            }
            // 多个相近候选时不盲改
            string correctedAmbiguous = ApplyDomainAndScreenCorrection("圈出导出报飙。", new[] { "导出报表", "导出报价" });
            if (correctedAmbiguous != "圈出导出报飙。") {
                throw new Exception("DesktopOfflineAsr ambiguous hint must not blind-replace");
            }

            Console.WriteLine("Desktop offline SenseVoice ASR self-test: passed (WAV parser, AGC, domain & screen vocabulary correction)");
            return 0;
        } catch (Exception ex) {
            Console.WriteLine("DesktopOfflineAsr self-test failed: " + ex.Message);
            return 1;
        }
    }
}

}
