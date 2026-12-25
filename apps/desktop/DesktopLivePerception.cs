// .NET Framework 4.8 / C# 5 — 本机实时多模态屏幕感知引擎
// 能力：
// 1. Windows 原生 WinRT OCR（zh-Hans-CN 优先，纯 CPU 离线运行、零网络延迟、零图片 Token 费）
// 2. 与 UIA Set-of-Mark 控件树去重融合，输出紧凑结构化 ocrTokens 与摘要文本
// 3. 纯文本免截图快车道判定（ShouldUseTextOnlyFastLane）
// 4. 本机实时 OCR+UIA 直达提案（桌面秒切已运行应用 / 搜索框直达 4 步 batch / 唯一精确安全按钮直达）
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace XutiDesktop {

/// <summary>本机 OCR 识别出的单条可见文字及归一化边界框。</summary>
sealed class OcrToken {
    public int Id;
    public string Text;
    public int X;
    public int Y;
    public int W;
    public int H;
    public Rectangle ScreenBounds;

    public Dictionary<string, object> ToPayload() {
        var dict = new Dictionary<string, object>();
        dict["id"] = Id;
        dict["text"] = Text ?? "";
        dict["x"] = X;
        dict["y"] = Y;
        dict["w"] = W;
        dict["h"] = H;
        return dict;
    }

    public System.Drawing.Point CenterScreen() {
        return new System.Drawing.Point(
            ScreenBounds.Left + ScreenBounds.Width / 2,
            ScreenBounds.Top + ScreenBounds.Height / 2);
    }
}

/// <summary>零编译期 WinMD 依赖的运行时 Windows 原生 OCR 反射桥接层（兼容无 Windows SDK 环境）。</summary>
static class WinRtOcrBridge {
    static readonly object EngineLock = new object();
    static bool initialized;
    static bool available;
    static string activeLanguage = "";
    static object cachedEngine;
    static uint maxImageDim = 4096;
    static Type tWriter;
    static MethodInfo mCreateSoftBmp;
    static object bgraValue;
    static object premulValue;
    static MethodInfo mRecognizeAsync;
    static MethodInfo mAsTaskGeneric;

    public static bool IsAvailable(out string languageTag) {
        EnsureInitialized();
        languageTag = activeLanguage;
        return available;
    }

    static void EnsureInitialized() {
        lock (EngineLock) {
            if (initialized) return;
            initialized = true;
            try {
                Assembly rtAsm = Assembly.Load("System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089");
                Type tEngine = Type.GetType("Windows.Media.Ocr.OcrEngine, Windows.Media, ContentType=WindowsRuntime");
                Type tLang = Type.GetType("Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime");
                Type tOcrResult = Type.GetType("Windows.Media.Ocr.OcrResult, Windows.Media, ContentType=WindowsRuntime");
                Type tSoftBmp = Type.GetType("Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType=WindowsRuntime");
                Type tPixFmt = Type.GetType("Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics, ContentType=WindowsRuntime");
                Type tAlpha = Type.GetType("Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Graphics, ContentType=WindowsRuntime");
                tWriter = Type.GetType("Windows.Storage.Streams.DataWriter, Windows.Storage, ContentType=WindowsRuntime");
                Type tExt = rtAsm != null ? rtAsm.GetType("System.WindowsRuntimeSystemExtensions") : null;
                if (tEngine == null || tLang == null || tOcrResult == null || tSoftBmp == null || tPixFmt == null || tAlpha == null || tWriter == null || tExt == null) {
                    return;
                }

                foreach (MethodInfo m in tSoftBmp.GetMethods(BindingFlags.Public | BindingFlags.Static)) {
                    if (m.Name == "CreateCopyFromBuffer" && m.GetParameters().Length == 5) {
                        mCreateSoftBmp = m;
                        break;
                    }
                }
                if (mCreateSoftBmp == null) return;

                foreach (MethodInfo m in tExt.GetMethods(BindingFlags.Public | BindingFlags.Static)) {
                    if (m.Name == "AsTask" && m.IsGenericMethodDefinition && m.GetGenericArguments().Length == 1 && m.GetParameters().Length == 1) {
                        ParameterInfo p0 = m.GetParameters()[0];
                        if (p0.ParameterType.Name.StartsWith("IAsyncOperation", StringComparison.Ordinal)) {
                            mAsTaskGeneric = m.MakeGenericMethod(tOcrResult);
                            break;
                        }
                    }
                }
                if (mAsTaskGeneric == null) return;

                bgraValue = Enum.Parse(tPixFmt, "Bgra8");
                premulValue = Enum.Parse(tAlpha, "Premultiplied");
                mRecognizeAsync = tEngine.GetMethod("RecognizeAsync", new Type[] { tSoftBmp });
                if (mRecognizeAsync == null) return;

                PropertyInfo pMaxDim = tEngine.GetProperty("MaxImageDimension", BindingFlags.Public | BindingFlags.Static);
                if (pMaxDim != null) {
                    try { maxImageDim = Convert.ToUInt32(pMaxDim.GetValue(null, null)); } catch { }
                }

                // 优先使用简体中文语言包（zh-Hans-CN），否则回退用户配置语言
                object engine = null;
                PropertyInfo pLangs = tEngine.GetProperty("AvailableRecognizerLanguages", BindingFlags.Public | BindingFlags.Static);
                MethodInfo mFromLang = tEngine.GetMethod("TryCreateFromLanguage", new Type[] { tLang });
                if (pLangs != null && mFromLang != null) {
                    IEnumerable langs = pLangs.GetValue(null, null) as IEnumerable;
                    object preferred = null;
                    string preferredTag = "";
                    if (langs != null) {
                        foreach (object langObj in langs) {
                            if (langObj == null) continue;
                            PropertyInfo pTag = langObj.GetType().GetProperty("LanguageTag");
                            string tag = pTag != null ? (Convert.ToString(pTag.GetValue(langObj, null)) ?? "") : "";
                            if (String.Equals(tag, "zh-Hans-CN", StringComparison.OrdinalIgnoreCase)) {
                                preferred = langObj;
                                preferredTag = tag;
                                break;
                            }
                            if (preferred == null && tag.StartsWith("zh", StringComparison.OrdinalIgnoreCase)) {
                                preferred = langObj;
                                preferredTag = tag;
                            }
                        }
                    }
                    if (preferred != null) {
                        engine = mFromLang.Invoke(null, new object[] { preferred });
                        if (engine != null) activeLanguage = preferredTag;
                    }
                }
                if (engine == null) {
                    MethodInfo mFromProfile = tEngine.GetMethod("TryCreateFromUserProfileLanguages", Type.EmptyTypes);
                    if (mFromProfile != null) {
                        engine = mFromProfile.Invoke(null, null);
                        if (engine != null) {
                            PropertyInfo pRecLang = engine.GetType().GetProperty("RecognizerLanguage");
                            object recLang = pRecLang != null ? pRecLang.GetValue(engine, null) : null;
                            PropertyInfo pTag = recLang != null ? recLang.GetType().GetProperty("LanguageTag") : null;
                            activeLanguage = pTag != null ? (Convert.ToString(pTag.GetValue(recLang, null)) ?? "") : "";
                        }
                    }
                }
                cachedEngine = engine;
                available = engine != null;
            } catch {
                cachedEngine = null;
                available = false;
                activeLanguage = "";
            }
        }
    }

    /// <summary>从内存位图同步执行有超时保护的 Windows 原生 OCR 识别，并按间距智能拆词。</summary>
    public static List<OcrToken> Recognize(Bitmap bitmap, Rectangle inputBounds, int maxTokens, int timeoutMs) {
        var tokens = new List<OcrToken>();
        if (bitmap == null || bitmap.Width < 16 || bitmap.Height < 16 || maxTokens <= 0) return tokens;
        EnsureInitialized();
        if (!available || cachedEngine == null) return tokens;

        int w = bitmap.Width;
        int h = bitmap.Height;
        if (maxImageDim > 0 && (w > maxImageDim || h > maxImageDim)) return tokens;

        byte[] pixels;
        using (var argb = bitmap.PixelFormat == PixelFormat.Format32bppArgb
            ? null
            : new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
            Bitmap src = argb ?? bitmap;
            if (argb != null) {
                using (var g = Graphics.FromImage(argb)) {
                    g.DrawImageUnscaled(bitmap, 0, 0);
                }
            }
            var rect = new Rectangle(0, 0, w, h);
            BitmapData data = src.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try {
                int rowBytes = w * 4;
                pixels = new byte[rowBytes * h];
                int stride = data.Stride;
                if (stride == rowBytes) {
                    Marshal.Copy(data.Scan0, pixels, 0, pixels.Length);
                } else {
                    for (int y = 0; y < h; y++) {
                        IntPtr rowPtr = new IntPtr(data.Scan0.ToInt64() + (long)y * stride);
                        Marshal.Copy(rowPtr, pixels, y * rowBytes, rowBytes);
                    }
                }
            } finally {
                src.UnlockBits(data);
            }
        }

        IDisposable writerDisp = null;
        IDisposable softDisp = null;
        try {
            object writer = Activator.CreateInstance(tWriter);
            writerDisp = writer as IDisposable;
            MethodInfo mWriteBytes = tWriter.GetMethod("WriteBytes", new Type[] { typeof(byte[]) });
            MethodInfo mDetach = tWriter.GetMethod("DetachBuffer", Type.EmptyTypes);
            mWriteBytes.Invoke(writer, new object[] { pixels });
            object buffer = mDetach.Invoke(writer, null);
            object softBmp = mCreateSoftBmp.Invoke(null, new object[] { buffer, bgraValue, w, h, premulValue });
            softDisp = softBmp as IDisposable;

            object asyncOp = mRecognizeAsync.Invoke(cachedEngine, new object[] { softBmp });
            Task task = mAsTaskGeneric.Invoke(null, new object[] { asyncOp }) as Task;
            if (task == null || !task.Wait(Math.Max(200, timeoutMs))) {
                return tokens;
            }
            PropertyInfo pResult = task.GetType().GetProperty("Result");
            object ocrResult = pResult != null ? pResult.GetValue(task, null) : null;
            if (ocrResult == null) return tokens;

            PropertyInfo pLines = ocrResult.GetType().GetProperty("Lines");
            IEnumerable lines = pLines != null ? pLines.GetValue(ocrResult, null) as IEnumerable : null;
            if (lines == null) return tokens;

            int rawCount = 0;
            foreach (object line in lines) {
                if (line == null || rawCount >= maxTokens * 2) break;
                PropertyInfo pWords = line.GetType().GetProperty("Words");
                IEnumerable words = pWords != null ? pWords.GetValue(line, null) as IEnumerable : null;
                if (words == null) continue;

                // 按字间水平间隙拆分为独立短词块，兼顾中文按钮精准定位与词义完整
                var bufText = new StringBuilder();
                double minX = 0, minY = 0, maxX = 0, maxY = 0;
                double prevRight = -1, prevH = 0;
                bool hasGroup = false;

                foreach (object word in words) {
                    if (word == null) continue;
                    PropertyInfo pText = word.GetType().GetProperty("Text");
                    PropertyInfo pRect = word.GetType().GetProperty("BoundingRect");
                    string wt = pText != null ? (Convert.ToString(pText.GetValue(word, null)) ?? "").Trim() : "";
                    if (wt.Length == 0 || pRect == null) continue;
                    object rectObj = pRect.GetValue(word, null);
                    if (rectObj == null) continue;
                    Type rt = rectObj.GetType();
                    double rx = Convert.ToDouble(rt.GetProperty("X").GetValue(rectObj, null));
                    double ry = Convert.ToDouble(rt.GetProperty("Y").GetValue(rectObj, null));
                    double rw = Convert.ToDouble(rt.GetProperty("Width").GetValue(rectObj, null));
                    double rh = Convert.ToDouble(rt.GetProperty("Height").GetValue(rectObj, null));
                    if (rw <= 0 || rh <= 0) continue;

                    double gapThreshold = Math.Max(6.0, Math.Max(prevH, rh) * 0.35);
                    if (hasGroup && (rx - prevRight) > gapThreshold) {
                        AddToken(tokens, bufText.ToString(), minX, minY, maxX - minX, maxY - minY, w, h, inputBounds);
                        rawCount++;
                        bufText.Length = 0;
                        hasGroup = false;
                        if (rawCount >= maxTokens * 2) break;
                    }

                    if (!hasGroup) {
                        minX = rx;
                        minY = ry;
                        maxX = rx + rw;
                        maxY = ry + rh;
                        hasGroup = true;
                    } else {
                        if (rx < minX) minX = rx;
                        if (ry < minY) minY = ry;
                        if (rx + rw > maxX) maxX = rx + rw;
                        if (ry + rh > maxY) maxY = ry + rh;
                        if (bufText.Length > 0 && IsAsciiWordChar(bufText[bufText.Length - 1]) && IsAsciiWordChar(wt[0])) {
                            bufText.Append(' ');
                        }
                    }
                    bufText.Append(wt);
                    prevRight = rx + rw;
                    prevH = rh;
                }

                if (hasGroup && bufText.Length > 0 && rawCount < maxTokens * 2) {
                    AddToken(tokens, bufText.ToString(), minX, minY, maxX - minX, maxY - minY, w, h, inputBounds);
                    rawCount++;
                }
            }
        } catch {
            return tokens;
        } finally {
            if (softDisp != null) {
                try { softDisp.Dispose(); } catch { }
            }
            if (writerDisp != null) {
                try { writerDisp.Dispose(); } catch { }
            }
        }
        return tokens;
    }

    static bool IsAsciiWordChar(char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
    }

    static void AddToken(List<OcrToken> target, string rawText, double px, double py, double pw, double ph, int bmpW, int bmpH, Rectangle inputBounds) {
        string clean = rawText.Replace("\r", " ").Replace("\n", " ").Trim();
        if (clean.Length == 0) return;
        if (clean.Length > 120) clean = clean.Substring(0, 120);
        bool flagged;
        clean = DesktopLocalPlanner.SanitizeUntrustedScreenText(clean, 120, out flagged);
        if (clean.Length == 0 || SomCollector.IsSensitiveName(clean)) return;

        int nx = Clamp((int)Math.Round(px * 1000.0 / Math.Max(1, bmpW)), 0, 1000);
        int ny = Clamp((int)Math.Round(py * 1000.0 / Math.Max(1, bmpH)), 0, 1000);
        int nw = Clamp((int)Math.Round(pw * 1000.0 / Math.Max(1, bmpW)), 1, 1000 - nx);
        int nh = Clamp((int)Math.Round(ph * 1000.0 / Math.Max(1, bmpH)), 1, 1000 - ny);

        int sx = inputBounds.Left + (int)Math.Round(px * inputBounds.Width / Math.Max(1, bmpW));
        int sy = inputBounds.Top + (int)Math.Round(py * inputBounds.Height / Math.Max(1, bmpH));
        int sw = Math.Max(8, (int)Math.Round(pw * inputBounds.Width / Math.Max(1, bmpW)));
        int sh = Math.Max(8, (int)Math.Round(ph * inputBounds.Height / Math.Max(1, bmpH)));

        target.Add(new OcrToken {
            Text = clean,
            X = nx,
            Y = ny,
            W = nw,
            H = nh,
            ScreenBounds = new Rectangle(sx, sy, sw, sh)
        });
    }

    static int Clamp(int v, int min, int max) {
        if (v < min) return min;
        if (v > max) return max;
        return v;
    }
}

/// <summary>本机实时 OCR 感知融合、免截图纯文本快车道与零往返直达提案引擎。</summary>
static class DesktopLivePerception {
    static readonly Regex BlockedProcessPattern = new Regex(
        @"^(?:explorer|wxwork|wechat|weixin|cmd|powershell|pwsh|conhost|windowsterminal|regedit|taskmgr|mmc|keepass|1password|bitwarden|xutidesktop)$",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    static readonly Regex SensitiveInstructionPattern = new Regex(
        @"javascript:|data:text/html|(?im)\b(?:powershell|pwsh|cmd(?:\.exe)?|bash|wscript|cscript|mshta|curl|wget)\b|(?:密码|验证码|口令|密钥|转账|付款|支付|下单|购买|充值|删除|清空|卸载|格式化|发送给|发消息|登录|授权|安装|rm\s+-rf)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    static readonly Regex ClickIntentPattern = new Regex(
        @"^(?:请(?:你)?|帮我|麻烦)?\s*(?:点击|点一下|点开|按下|按一下|轻点|单击|双击)\s*[「“""《『【\[]?(?<target>[^」”""》』】\]，,。；;！!？?\r\n]{1,28})[」”""》』】\]]?(?:按钮|链接|图标|菜单|标签|选项|一下|吧)?[。.!！]?$",
        RegexOptions.Compiled);

    static readonly Regex SearchHintWord = new Regex(
        @"(?:搜索|搜一搜|搜一下|查找|search)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    static readonly string[][] AppMentionMap = new string[][] {
        new string[] { "qishui", "汽水音乐", "汽水", "sodamusic" },
        new string[] { "cloudmusic", "网易云音乐", "网易云", "cloudmusic" },
        new string[] { "qqmusic", "qq音乐", "qq 音乐", "qqmusic" },
        new string[] { "wechat", "微信", "wechat" },
        new string[] { "wecom", "企业微信", "wxwork" },
        new string[] { "notepad", "记事本", "notepad" },
        new string[] { "calc", "计算器", "calc" },
        new string[] { "mspaint", "画图", "mspaint" },
        new string[] { "excel", "excel", "表格" },
        new string[] { "word", "word" },
        new string[] { "powerpoint", "powerpoint", "ppt" },
        new string[] { "chrome", "chrome", "谷歌浏览器" },
        new string[] { "edge", "edge", "微软浏览器" },
        new string[] { "jianying", "剪映", "jianying" }
    };

    /// <summary>获取本机 Windows 原生 OCR 就绪状态与语言包标签。</summary>
    public static void GetStatus(out bool ocrReady, out string languageTag) {
        try {
            ocrReady = WinRtOcrBridge.IsAvailable(out languageTag);
        } catch {
            ocrReady = false;
            languageTag = "";
        }
    }

    /// <summary>在绘制 SoM 蓝框前对干净画面运行本机 OCR，并与 UIA 控件去重融合。</summary>
    public static void EnrichFromBitmap(
        Bitmap bitmap,
        Rectangle inputBounds,
        List<SomElementSnapshot> som,
        out List<OcrToken> tokens,
        out string ocrSummary) {
        tokens = new List<OcrToken>();
        ocrSummary = "";
        List<OcrToken> raw;
        try {
            raw = WinRtOcrBridge.Recognize(bitmap, inputBounds, 80, 1600);
        } catch {
            raw = new List<OcrToken>();
        }
        if (raw == null || raw.Count == 0) return;

        var filtered = new List<OcrToken>();
        for (int i = 0; i < raw.Count; i++) {
            var cand = raw[i];
            if (cand == null || String.IsNullOrWhiteSpace(cand.Text)) continue;
            if (IsDuplicateOfSom(cand, som)) continue;
            filtered.Add(cand);
        }

        filtered = filtered
            .OrderBy(t => t.Y / 24)
            .ThenBy(t => t.X)
            .Take(80)
            .ToList();

        for (int i = 0; i < filtered.Count; i++) {
            filtered[i].Id = i + 1;
        }
        tokens = filtered;
        ocrSummary = FormatOcrSummary(tokens, 2800);
    }

    static bool IsDuplicateOfSom(OcrToken token, List<SomElementSnapshot> som) {
        if (som == null || som.Count == 0) return false;
        string normToken = NormalizeText(token.Text);
        if (normToken.Length == 0) return false;
        int tx = token.X + token.W / 2;
        int ty = token.Y + token.H / 2;
        for (int i = 0; i < som.Count; i++) {
            var el = som[i];
            if (el == null || String.IsNullOrWhiteSpace(el.Name)) continue;
            string normEl = NormalizeText(el.Name);
            if (normEl.Length == 0) continue;
            if (!String.Equals(normEl, normToken, StringComparison.OrdinalIgnoreCase)) continue;
            if (tx >= el.X - 15 && tx <= el.X + el.W + 15 && ty >= el.Y - 15 && ty <= el.Y + el.H + 15) {
                return true;
            }
        }
        return false;
    }

    static string NormalizeText(string text) {
        if (String.IsNullOrWhiteSpace(text)) return "";
        return Regex.Replace(text.Trim(), @"\s+", "").ToLowerInvariant();
    }

    static string NormalizeProcess(string appName) {
        if (String.IsNullOrWhiteSpace(appName)) return "";
        string value = appName.Trim().ToLowerInvariant();
        if (value.EndsWith(".exe", StringComparison.Ordinal)) {
            value = value.Substring(0, value.Length - 4);
        }
        return Regex.Replace(value, @"[^a-z0-9_.-]", "");
    }

    /// <summary>格式化紧凑 OCR 摘要，供纯文本免图快车道和视觉辅助共同使用。</summary>
    public static string FormatOcrSummary(List<OcrToken> tokens, int maxChars) {
        if (tokens == null || tokens.Count == 0) return "";
        var sb = new StringBuilder();
        sb.Append("OCR文字：");
        for (int i = 0; i < tokens.Count; i++) {
            var t = tokens[i];
            if (t == null || String.IsNullOrWhiteSpace(t.Text)) continue;
            int cx = t.X + t.W / 2;
            int cy = t.Y + t.H / 2;
            string piece = " [T" + t.Id + "] \"" + t.Text.Replace("\"", "'") + "\" @(" + cx + "," + cy + ")";
            if (sb.Length + piece.Length > maxChars) break;
            sb.Append(piece);
        }
        return sb.Length > 6 ? sb.ToString() : "";
    }

    /// <summary>判断当前步骤是否可走免截图纯文本快车道（有充足 UIA/OCR 信号且非失败重试）。</summary>
    public static bool ShouldUseTextOnlyFastLane(
        Shot shot,
        bool isDesktopSurface,
        bool hasRecentFailure,
        int consecutiveTextSteps) {
        if (isDesktopSurface || hasRecentFailure || consecutiveTextSteps >= 3 || shot == null || shot.Popup != null) {
            return false;
        }
        int somCount = shot.SomElements != null ? shot.SomElements.Count : 0;
        int ocrCount = shot.OcrTokens != null ? shot.OcrTokens.Count : 0;
        return somCount >= 4 || ocrCount >= 6;
    }

    /// <summary>检测指令中是否明确提及受支持的白名单应用。</summary>
    static string DetectMentionedAppKey(string instruction) {
        if (String.IsNullOrWhiteSpace(instruction)) return "";
        string lower = instruction.ToLowerInvariant();
        for (int i = 0; i < AppMentionMap.Length; i++) {
            string[] row = AppMentionMap[i];
            for (int j = 1; j < row.Length; j++) {
                if (lower.Contains(row[j].ToLowerInvariant())) {
                    return row[0];
                }
            }
        }
        return "";
    }

    static bool MatchesWindowAppKey(WindowChoice win, string appKey) {
        if (win == null || String.IsNullOrEmpty(appKey)) return false;
        string proc = NormalizeProcess(win.App);
        if (appKey == "qishui") return proc == "sodamusic";
        if (appKey == "cloudmusic") return proc == "cloudmusic";
        if (appKey == "qqmusic") return proc == "qqmusic";
        if (appKey == "wechat") return proc == "wechat" || proc == "weixin";
        if (appKey == "wecom") return proc == "wxwork";
        if (appKey == "notepad") return proc == "notepad";
        if (appKey == "calc") return proc == "calc" || proc == "calculator";
        if (appKey == "mspaint") return proc == "mspaint";
        if (appKey == "excel") return proc == "excel";
        if (appKey == "word") return proc == "winword" || proc == "word";
        if (appKey == "powerpoint") return proc == "powerpnt" || proc == "powerpoint";
        if (appKey == "chrome") return proc == "chrome";
        if (appKey == "edge") return proc == "msedge";
        if (appKey == "jianying") return proc == "jianyingpro";
        return false;
    }

    static bool IsSafeTargetName(string text) {
        if (String.IsNullOrWhiteSpace(text)) return false;
        if (SomCollector.IsSensitiveName(text)) return false;
        if (SensitiveInstructionPattern.IsMatch(text)) return false;
        return true;
    }

    /// <summary>尝试基于本机实时 UIA + OCR 生成零中转、免大模型的直达动作提案。</summary>
    public static bool TryBuildDirectActionProposal(
        string instruction,
        WindowChoice selected,
        Shot shot,
        List<WindowChoice> availableWindows,
        string foregroundWindowId,
        bool canSwitchWindow,
        HashSet<string> usedLiveKeys,
        out Dictionary<string, object> action,
        out string liveKey) {
        action = null;
        liveKey = "";
        if (String.IsNullOrWhiteSpace(instruction) || selected == null) return false;
        string trimmed = instruction.Trim();
        if (trimmed.Length > 200 || SensitiveInstructionPattern.IsMatch(trimmed)) return false;

        // 场景 1：当前停留在 Windows 桌面且目标白名单应用已在窗口列表中打开 → 毫秒级直接 switch_window
        if (canSwitchWindow && Native.IsDesktopWindow(selected) && availableWindows != null && availableWindows.Count > 0) {
            string mentionedApp = DetectMentionedAppKey(trimmed);
            if (!String.IsNullOrEmpty(mentionedApp)) {
                var matches = availableWindows
                    .Where(w => w != null && w.Handle != selected.Handle && !Native.IsDesktopWindow(w) && MatchesWindowAppKey(w, mentionedApp))
                    .ToList();
                WindowChoice target = null;
                if (matches.Count == 1) {
                    target = matches[0];
                } else if (matches.Count > 1 && !String.IsNullOrEmpty(foregroundWindowId)) {
                    target = matches.FirstOrDefault(w => w.Id == foregroundWindowId);
                }
                if (target != null) {
                    string key = "switch:" + target.Id;
                    if (usedLiveKeys == null || !usedLiveKeys.Contains(key)) {
                        liveKey = key;
                        action = new Dictionary<string, object> {
                            { "kind", "switch_window" },
                            { "windowId", target.Id },
                            { "description", "切换到已打开的" + Native.WhitelistAppLabel(mentionedApp) }
                        };
                        return true;
                    }
                }
            }
            return false;
        }

        string proc = NormalizeProcess(selected.App);
        if (String.IsNullOrEmpty(proc) || BlockedProcessPattern.IsMatch(proc)) return false;
        if (shot == null || shot.Popup != null) return false;

        // 场景 2：非桌面窗口且包含搜索/播放意图 → 实时 UIA 或顶部 OCR 搜索框直达 4 步 batch
        string keyword;
        if (DesktopSkillCache.TryExtractSearchIntent(trimmed, selected.App, out keyword)) {
            string sKey = "live_search:" + proc + ":" + NormalizeText(keyword);
            if (usedLiveKeys == null || !usedLiveKeys.Contains(sKey)) {
                int targetX = -1;
                int targetY = -1;
                int elementId = 0;

                if (shot.SomElements != null) {
                    for (int i = 0; i < shot.SomElements.Count; i++) {
                        var el = shot.SomElements[i];
                        if (el == null || !el.Enabled || el.Y > 320) continue;
                        if (!IsSafeTargetName(el.Name)) continue;
                        bool isSearchRole = String.Equals(el.Role, "Edit", StringComparison.OrdinalIgnoreCase)
                            || String.Equals(el.Role, "ComboBox", StringComparison.OrdinalIgnoreCase);
                        bool hasSearchWord = SearchHintWord.IsMatch(el.Name ?? "");
                        if (hasSearchWord || (isSearchRole && el.Y <= 220)) {
                            elementId = el.Id;
                            targetX = el.X + el.W / 2;
                            targetY = el.Y + el.H / 2;
                            if (hasSearchWord) break;
                        }
                    }
                }

                if (targetX < 0 && shot.OcrTokens != null) {
                    for (int i = 0; i < shot.OcrTokens.Count; i++) {
                        var tok = shot.OcrTokens[i];
                        if (tok == null || tok.Y > 300) continue;
                        if (!IsSafeTargetName(tok.Text)) continue;
                        if (tok.Text.Length <= 24 && SearchHintWord.IsMatch(tok.Text)) {
                            targetX = tok.X + tok.W / 2;
                            targetY = tok.Y + tok.H / 2;
                            break;
                        }
                    }
                }

                if (targetX >= 0 && targetY >= 0) {
                    var clickStep = elementId > 0
                        ? new Dictionary<string, object> {
                            { "kind", "click_element" },
                            { "elementId", elementId },
                            { "button", "left" },
                            { "description", "点击搜索框" }
                        }
                        : new Dictionary<string, object> {
                            { "kind", "click" },
                            { "x", ClampNorm(targetX) },
                            { "y", ClampNorm(targetY) },
                            { "button", "left" },
                            { "description", "点击搜索框" }
                        };
                    var steps = new object[] {
                        clickStep,
                        new Dictionary<string, object> {
                            { "kind", "key" },
                            { "key", "CTRL_A" },
                            { "description", "清空原搜索词" }
                        },
                        new Dictionary<string, object> {
                            { "kind", "type" },
                            { "text", keyword },
                            { "description", "输入搜索关键词" }
                        },
                        new Dictionary<string, object> {
                            { "kind", "key" },
                            { "key", "ENTER" },
                            { "description", "提交搜索" }
                        }
                    };
                    var batch = new Dictionary<string, object> {
                        { "kind", "batch" },
                        { "steps", steps },
                        { "description", "搜索「" + (keyword.Length > 10 ? keyword.Substring(0, 10) : keyword) + "」" }
                    };
                    try {
                        Native.ValidateAction(batch);
                        liveKey = sKey;
                        action = batch;
                        return true;
                    } catch {
                        // 动作未通过本机校验时放弃直达
                    }
                }
            }
        }

        // 场景 3：明确的简短单步点击指令 → 唯一精确非敏感 UIA 控件或 OCR 文字直达
        var clickMatch = ClickIntentPattern.Match(trimmed);
        if (clickMatch.Success) {
            string rawTarget = clickMatch.Groups["target"].Value.Trim();
            string normTarget = NormalizeText(rawTarget);
            if (normTarget.Length >= 1 && IsSafeTargetName(rawTarget)) {
                string cKey = "live_click:" + proc + ":" + normTarget;
                if (usedLiveKeys == null || !usedLiveKeys.Contains(cKey)) {
                    var somMatches = shot.SomElements == null
                        ? new List<SomElementSnapshot>()
                        : shot.SomElements.Where(el => el != null && el.Enabled && IsSafeTargetName(el.Name) && NormalizeText(el.Name) == normTarget).ToList();
                    if (somMatches.Count == 1) {
                        var el = somMatches[0];
                        var act = new Dictionary<string, object> {
                            { "kind", "click_element" },
                            { "elementId", el.Id },
                            { "button", "left" },
                            { "description", "点击「" + (rawTarget.Length > 10 ? rawTarget.Substring(0, 10) : rawTarget) + "」" }
                        };
                        try {
                            Native.ValidateAction(act);
                            liveKey = cKey;
                            action = act;
                            return true;
                        } catch { }
                    } else if (somMatches.Count == 0 && shot.OcrTokens != null) {
                        var ocrMatches = shot.OcrTokens
                            .Where(t => t != null && IsSafeTargetName(t.Text) && NormalizeText(t.Text) == normTarget)
                            .ToList();
                        if (ocrMatches.Count == 1) {
                            var tok = ocrMatches[0];
                            var act = new Dictionary<string, object> {
                                { "kind", "click" },
                                { "x", ClampNorm(tok.X + tok.W / 2) },
                                { "y", ClampNorm(tok.Y + tok.H / 2) },
                                { "button", "left" },
                                { "description", "点击「" + (rawTarget.Length > 10 ? rawTarget.Substring(0, 10) : rawTarget) + "」" }
                            };
                            try {
                                Native.ValidateAction(act);
                                liveKey = cKey;
                                action = act;
                                return true;
                            } catch { }
                        }
                    }
                }
            }
        }

        return false;
    }

    static int ClampNorm(int v) {
        if (v < 0) return 0;
        if (v > 1000) return 1000;
        return v;
    }

    /// <summary>本机实时感知自检（包含真实 Windows OCR 中文识别测试与安全拦截验证）。</summary>
    public static int SelfTest() {
        try {
            bool ocrReady;
            string langTag;
            GetStatus(out ocrReady, out langTag);
            Console.WriteLine("Desktop live OCR status: ready=" + ocrReady + ", lang=" + langTag);

            if (ocrReady) {
                using (var bmp = new Bitmap(420, 120, PixelFormat.Format32bppArgb)) {
                    using (var g = Graphics.FromImage(bmp)) {
                        g.Clear(Color.White);
                        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                        using (var font = new Font("Microsoft YaHei UI", 24f, FontStyle.Regular))
                        using (var brush = new SolidBrush(Color.Black)) {
                            g.DrawString("搜索歌曲  播放  童话", font, brush, new PointF(20f, 34f));
                        }
                    }
                    List<OcrToken> tokens;
                    string summary;
                    EnrichFromBitmap(bmp, new Rectangle(100, 100, 420, 120), new List<SomElementSnapshot>(), out tokens, out summary);
                    string joined = String.Join(" ", tokens.Select(t => t.Text).ToArray());
                    if (tokens.Count == 0 || (!joined.Contains("搜索") && !joined.Contains("童话") && !joined.Contains("播放"))) {
                        throw new Exception("WinRT OCR failed to read Chinese sample text: [" + joined + "]");
                    }
                    foreach (var t in tokens) {
                        if (t.X < 0 || t.X > 1000 || t.Y < 0 || t.Y > 1000 || t.W <= 0 || t.H <= 0) {
                            throw new Exception("OCR token normalized bounds out of range");
                        }
                    }
                    Console.WriteLine("Desktop live OCR Chinese recognition passed: " + joined);
                }
            }

            // 场景 1：桌面秒切已运行应用
            var desk = new WindowChoice { Handle = new IntPtr(10), App = "explorer", Title = "Program Manager", Pid = 100 };
            var soda = new WindowChoice { Handle = new IntPtr(20), App = "SodaMusic", Title = "汽水音乐", Pid = 200 };
            Dictionary<string, object> proposal;
            string lkey;
            bool okSwitch = TryBuildDirectActionProposal(
                "打开汽水音乐，播放童话",
                desk,
                new Shot(),
                new List<WindowChoice> { desk, soda },
                soda.Id,
                true,
                new HashSet<string>(StringComparer.Ordinal),
                out proposal,
                out lkey);
            if (!okSwitch || AssistantForm.S(proposal, "kind") != "switch_window" || AssistantForm.S(proposal, "windowId") != soda.Id) {
                throw new Exception("Live perception desktop switch_window proposal failed");
            }

            // 场景 2：实时 OCR 搜索框直达 4 步 batch
            var ocrShot = new Shot {
                InputBounds = new Rectangle(0, 0, 1280, 720),
                OcrTokens = new List<OcrToken> {
                    new OcrToken { Id = 1, Text = "搜索歌曲", X = 300, Y = 40, W = 120, H = 36 },
                    new OcrToken { Id = 2, Text = "立即播放", X = 500, Y = 300, W = 100, H = 36 }
                },
                SomElements = new List<SomElementSnapshot>()
            };
            bool okSearch = TryBuildDirectActionProposal(
                "搜索童话",
                soda,
                ocrShot,
                new List<WindowChoice> { soda },
                soda.Id,
                true,
                new HashSet<string>(StringComparer.Ordinal),
                out proposal,
                out lkey);
            if (!okSearch || AssistantForm.S(proposal, "kind") != "batch") {
                throw new Exception("Live perception OCR search batch proposal failed");
            }

            // 场景 3：唯一精确安全按钮直达
            bool okClick = TryBuildDirectActionProposal(
                "点击立即播放",
                soda,
                ocrShot,
                new List<WindowChoice> { soda },
                soda.Id,
                true,
                new HashSet<string>(StringComparer.Ordinal),
                out proposal,
                out lkey);
            if (!okClick || AssistantForm.S(proposal, "kind") != "click") {
                throw new Exception("Live perception exact OCR click proposal failed");
            }

            // 安全拒绝：敏感词与黑名单进程必须 100% 拒绝
            if (TryBuildDirectActionProposal("点击确认付款", soda, ocrShot, new List<WindowChoice> { soda }, soda.Id, true, null, out proposal, out lkey)) {
                throw new Exception("Live perception failed to reject payment instruction");
            }
            if (TryBuildDirectActionProposal("输入密码123456", soda, ocrShot, new List<WindowChoice> { soda }, soda.Id, true, null, out proposal, out lkey)) {
                throw new Exception("Live perception failed to reject password instruction");
            }
            var wx = new WindowChoice { Handle = new IntPtr(30), App = "WXWork.exe", Title = "企业微信", Pid = 300 };
            if (TryBuildDirectActionProposal("点击立即播放", wx, ocrShot, new List<WindowChoice> { wx }, wx.Id, true, null, out proposal, out lkey)) {
                throw new Exception("Live perception failed to reject blocked process");
            }

            // 纯文本快车道判定验证
            var richShot = new Shot {
                OcrTokens = new List<OcrToken> {
                    new OcrToken { Id = 1, Text = "1" }, new OcrToken { Id = 2, Text = "2" },
                    new OcrToken { Id = 3, Text = "3" }, new OcrToken { Id = 4, Text = "4" },
                    new OcrToken { Id = 5, Text = "5" }, new OcrToken { Id = 6, Text = "6" }
                }
            };
            if (!ShouldUseTextOnlyFastLane(richShot, false, false, 0)) throw new Exception("Text-only fast lane should activate for rich OCR frame");
            if (ShouldUseTextOnlyFastLane(richShot, true, false, 0)) throw new Exception("Text-only fast lane must skip desktop surface");
            if (ShouldUseTextOnlyFastLane(richShot, false, true, 0)) throw new Exception("Text-only fast lane must skip after failure");
            if (ShouldUseTextOnlyFastLane(richShot, false, false, 3)) throw new Exception("Text-only fast lane must force vision after 3 steps");

            Console.WriteLine("Desktop live perception self-test: passed");
            return 0;
        } catch (Exception ex) {
            Console.WriteLine("Desktop live perception self-test failed: " + ex.Message);
            return 1;
        }
    }
}
}
