// .NET Framework 4.8 / C# 5 桌面副驾底层引擎
// 融合 GitHub 开源项目核心精华（严格遵循 C# 5 语法与零提权安全边界）：
// 1. Set-of-Mark 可交互控件结构化标注与图像哈希帧差检测（OmniParser / Skydive）
// 2. 全屏鼠标穿透透明引导浮层（Freefall / Dive Makeup）
// 3. Windows UIA 无鼠标后台执行器（Microsoft UFO2 / Windows-MCP）
// 4. Esc 双按 1 秒急停检测与物理鼠标拖拽死区守卫（Freefall / DeskDive）
// 5. 全局语音看屏唤醒热键 Ctrl+Shift+Space（回退 Ctrl+Alt+Space）
// 6. 受控本地 stdio MCP 桥接服务 --mcp-stdio（DeskDive / Windows-MCP）
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

namespace XutiDesktop {

/// <summary>单个可见交互控件的 Set-of-Mark 结构化快照。</summary>
sealed class SomElementSnapshot {
    public int Id;
    public string Role;
    public string Name;
    public int X;
    public int Y;
    public int W;
    public int H;
    public Rectangle ScreenBounds;
    public List<string> Patterns;
    public bool Enabled;
    public AutomationElement Element;

    public Dictionary<string, object> ToPayload() {
        var dict = new Dictionary<string, object>();
        dict["id"] = Id;
        dict["role"] = Role ?? "Control";
        dict["name"] = Name ?? "";
        dict["x"] = X;
        dict["y"] = Y;
        dict["w"] = W;
        dict["h"] = H;
        dict["patterns"] = Patterns != null ? Patterns.ToArray() : new string[0];
        dict["enabled"] = Enabled;
        return dict;
    }

    public Point CenterScreen() {
        return new Point(
            ScreenBounds.Left + ScreenBounds.Width / 2,
            ScreenBounds.Top + ScreenBounds.Height / 2);
    }
}

/// <summary>Set-of-Mark 控件收集、截图编号绘制与帧差哈希计算。</summary>
static class SomCollector {
    static readonly HashSet<ControlType> InteractiveTypes = new HashSet<ControlType> {
        ControlType.Button,
        ControlType.Edit,
        ControlType.MenuItem,
        ControlType.TabItem,
        ControlType.Hyperlink,
        ControlType.ListItem,
        ControlType.TreeItem,
        ControlType.CheckBox,
        ControlType.RadioButton,
        ControlType.ComboBox,
        ControlType.DataItem,
        ControlType.Document,
        ControlType.Slider,
        ControlType.SplitButton
    };

    static readonly Regex SensitiveName = new Regex(
        "密码|验证码|密钥|授权码|付款|支付|删除|发送|转账|下单|安装|登录|password|passcode|api.?key|secret|credential|sign.?in|log.?in|payment|purchase|delete|send|checkout|install",
        RegexOptions.IgnoreCase);

    static string Cut(string text, int max) {
        if (String.IsNullOrEmpty(text)) return "";
        string clean = text.Replace("\r", " ").Replace("\n", " ").Trim();
        return clean.Length > max ? clean.Substring(0, max) : clean;
    }

    static string RoleName(ControlType ct) {
        if (ct == null) return "Control";
        string prog = ct.ProgrammaticName ?? "Control";
        int idx = prog.LastIndexOf('.');
        return idx >= 0 && idx < prog.Length - 1 ? prog.Substring(idx + 1) : prog;
    }

    static int Clamp(int v, int min, int max) {
        if (v < min) return min;
        if (v > max) return max;
        return v;
    }

    // Fetch properties with each TreeWalker call instead of making one
    // cross-process round trip per property and pattern. Retain live elements
    // for independent validation immediately before an action.
    static CacheRequest ObservationCache() {
        var request=new CacheRequest { TreeScope=TreeScope.Element, AutomationElementMode=AutomationElementMode.Full };
        foreach(var property in new[] {
            AutomationElement.IsPasswordProperty, AutomationElement.IsOffscreenProperty,
            AutomationElement.ControlTypeProperty, AutomationElement.BoundingRectangleProperty,
            AutomationElement.NameProperty, AutomationElement.IsEnabledProperty,
            AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsValuePatternAvailableProperty,
            AutomationElement.IsTogglePatternAvailableProperty, AutomationElement.IsSelectionItemPatternAvailableProperty,
            AutomationElement.IsExpandCollapsePatternAvailableProperty, AutomationElement.IsScrollPatternAvailableProperty
        })request.Add(property);
        return request;
    }
    static List<string> CollectPatterns(AutomationElement el) {
        var list = new List<string>();
        if (Object.Equals(el.GetCachedPropertyValue(AutomationElement.IsInvokePatternAvailableProperty),true)) list.Add("invoke");
        if (Object.Equals(el.GetCachedPropertyValue(AutomationElement.IsValuePatternAvailableProperty),true)) list.Add("value");
        if (Object.Equals(el.GetCachedPropertyValue(AutomationElement.IsTogglePatternAvailableProperty),true)) list.Add("toggle");
        if (Object.Equals(el.GetCachedPropertyValue(AutomationElement.IsSelectionItemPatternAvailableProperty),true)) list.Add("select");
        if (Object.Equals(el.GetCachedPropertyValue(AutomationElement.IsExpandCollapsePatternAvailableProperty),true)) list.Add("expand");
        if (Object.Equals(el.GetCachedPropertyValue(AutomationElement.IsScrollPatternAvailableProperty),true)) list.Add("scroll");
        return list;
    }

    internal const int DefaultCollectBudgetMs = 1000;
    internal const int FastSlowTreeBudgetMs = 260;
    const int SlowWindowTtlMs = 60000;
    const string BudgetTruncatedHint = "[部分控件读取已达限时，已保留当前画面与已识别控件，请直接结合画面坐标操作]";
    static readonly object slowCacheLock = new object();
    static readonly Dictionary<string, long> slowWindowDeadlines = new Dictionary<string, long>(StringComparer.Ordinal);

    /// <summary>判断 UIA 控件遍历是否仍有剩余时间预算。</summary>
    internal static bool HasCollectBudgetRemaining(long elapsedMs, int maxDurationMs) {
        return maxDurationMs <= 0 || elapsedMs < maxDurationMs;
    }

    /// <summary>判断是否应将指定窗口标记为慢控件树（已截断且非 Document 真实交互控件 <= 1）。</summary>
    internal static bool ShouldMarkSlowWindow(bool truncated, int interactiveCount) {
        return truncated && interactiveCount <= 1;
    }

    /// <summary>解析窗口当前应使用的 UIA 遍历预算，命中慢窗口缓存时直接走 260ms 快路径。</summary>
    internal static int ResolveCollectBudgetMs(string windowKey, long nowMs) {
        if (String.IsNullOrEmpty(windowKey)) return DefaultCollectBudgetMs;
        lock (slowCacheLock) {
            long deadline;
            if (slowWindowDeadlines.TryGetValue(windowKey, out deadline)) {
                if (nowMs < deadline) return FastSlowTreeBudgetMs;
                slowWindowDeadlines.Remove(windowKey);
            }
        }
        return DefaultCollectBudgetMs;
    }

    /// <summary>记录单次窗口控件采集结果以动态维护慢控件树缓存。</summary>
    internal static void RecordCollectOutcome(string windowKey, bool truncated, int interactiveCount, long nowMs) {
        if (String.IsNullOrEmpty(windowKey)) return;
        lock (slowCacheLock) {
            if (ShouldMarkSlowWindow(truncated, interactiveCount)) {
                if (slowWindowDeadlines.Count >= 32) {
                    var expired = new List<string>();
                    foreach (var pair in slowWindowDeadlines) {
                        if (nowMs >= pair.Value) expired.Add(pair.Key);
                    }
                    foreach (string k in expired) slowWindowDeadlines.Remove(k);
                    if (slowWindowDeadlines.Count >= 32) slowWindowDeadlines.Clear();
                }
                slowWindowDeadlines[windowKey] = nowMs + SlowWindowTtlMs;
            } else if (!truncated) {
                slowWindowDeadlines.Remove(windowKey);
            }
        }
    }

    /// <summary>按需在控件摘要末尾追加限时截断提示，并严格限制总长度。</summary>
    internal static string AppendBudgetHint(string plain, bool truncated, int maxChars) {
        string text = plain ?? "";
        if (!truncated) return text.Length > maxChars ? text.Substring(0, maxChars) : text;
        string suffix = (text.Length > 0 && !text.EndsWith("\n", StringComparison.Ordinal) ? "\n" : "") + BudgetTruncatedHint;
        if (maxChars <= suffix.Length) return BudgetTruncatedHint.Substring(0, Math.Max(0, maxChars));
        if (text.Length + suffix.Length > maxChars) text = text.Substring(0, maxChars - suffix.Length);
        return text + suffix;
    }

    /// <summary>收集窗口内可见非密码的可交互控件并归一化到 0..1000 坐标系。</summary>
    public static List<SomElementSnapshot> Collect(IntPtr targetHandle, Rectangle captureBounds, int maxElements, out string controls) {
        bool truncated;
        int interactiveCount;
        return CollectCore(targetHandle, captureBounds, maxElements, DefaultCollectBudgetMs, out controls, out truncated, out interactiveCount);
    }

    /// <summary>按窗口键自适应选择 UIA 遍历预算并在完成后更新慢控件树缓存。</summary>
    public static List<SomElementSnapshot> Collect(IntPtr targetHandle, Rectangle captureBounds, int maxElements, string windowKey, out string controls) {
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        int budgetMs = ResolveCollectBudgetMs(windowKey, nowMs);
        bool truncated;
        int interactiveCount;
        var list = CollectCore(targetHandle, captureBounds, maxElements, budgetMs, out controls, out truncated, out interactiveCount);
        RecordCollectOutcome(windowKey, truncated, interactiveCount, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        return list;
    }

    /// <summary>在指定时间预算内收集窗口内可见非密码的可交互控件，超限后保留已采集结果与画面。</summary>
    internal static List<SomElementSnapshot> Collect(IntPtr targetHandle, Rectangle captureBounds, int maxElements, int maxDurationMs, out string controls) {
        bool truncated;
        int interactiveCount;
        return CollectCore(targetHandle, captureBounds, maxElements, maxDurationMs, out controls, out truncated, out interactiveCount);
    }

    static List<SomElementSnapshot> CollectCore(IntPtr targetHandle, Rectangle captureBounds, int maxElements, int maxDurationMs, out string controls, out bool truncated, out int interactiveCount) {
        var result = new List<SomElementSnapshot>();
        var plain = new StringBuilder();
        controls = "";
        truncated = false;
        interactiveCount = 0;
        if (targetHandle == IntPtr.Zero || captureBounds.Width < 16 || captureBounds.Height < 16)
            throw new Native.InputNotSent("窗口的辅助功能控件未就绪，请核对后继续。");
        if (maxElements < 1) maxElements = 1;
        if (maxElements > 120) maxElements = 120;

        var cache = ObservationCache();
        AutomationElement root;
        using(cache.Activate())root=AutomationElement.FromHandle(targetHandle);
        if (root == null) throw new Native.InputNotSent("窗口的辅助功能控件未就绪，请核对后继续。");

        var walker = TreeWalker.ControlViewWalker;
        var queue = new Queue<AutomationElement>();
        queue.Enqueue(root);
        var budget = Stopwatch.StartNew();
        int visited = 0;

        while (queue.Count > 0 && visited < 220) {
            if (!HasCollectBudgetRemaining(budget.ElapsedMilliseconds, maxDurationMs)) {
                truncated = true;
                break;
            }
            visited++;
            AutomationElement el = queue.Dequeue();
            try {
                var snapshot=el.Cached;
                if (snapshot.IsPassword) {
                    throw new Exception("窗口包含密码输入，请自行处理后再继续");
                }
                bool offscreen = snapshot.IsOffscreen;
                ControlType ct = snapshot.ControlType;
                if (!offscreen) {
                    var rect = snapshot.BoundingRectangle;
                    string name=Cut(snapshot.Name,140);
                    if(!rect.IsEmpty && rect.Left>=captureBounds.Left && rect.Top>=captureBounds.Top &&
                        rect.Right<=captureBounds.Right && rect.Bottom<=captureBounds.Bottom && plain.Length<7500) {
                        plain.AppendLine(Cut((ct==null?"Control":ct.ProgrammaticName)+": "+name,180));
                    }
                    if (result.Count<maxElements && ct!=null && InteractiveTypes.Contains(ct) &&
                        !rect.IsEmpty && rect.Width>=6 && rect.Height>=6) {
                        int left = Math.Max(captureBounds.Left, (int)Math.Round(rect.Left));
                        int top = Math.Max(captureBounds.Top, (int)Math.Round(rect.Top));
                        int right = Math.Min(captureBounds.Right, (int)Math.Round(rect.Right));
                        int bottom = Math.Min(captureBounds.Bottom, (int)Math.Round(rect.Bottom));
                        if (right - left >= 6 && bottom - top >= 6) {
                            int nx = Clamp((int)Math.Round((left - captureBounds.Left) * 1000.0 / captureBounds.Width), 0, 1000);
                            int ny = Clamp((int)Math.Round((top - captureBounds.Top) * 1000.0 / captureBounds.Height), 0, 1000);
                            int nw = Clamp((int)Math.Round((right - left) * 1000.0 / captureBounds.Width), 1, 1000 - nx);
                            int nh = Clamp((int)Math.Round((bottom - top) * 1000.0 / captureBounds.Height), 1, 1000 - ny);
                            var patterns = CollectPatterns(el);
                            bool enabled = snapshot.IsEnabled;
                            if (name.Length > 0 || patterns.Count > 0) {
                                string roleText = Cut(RoleName(ct), 48);
                                if (!String.Equals(roleText, "Document", StringComparison.OrdinalIgnoreCase)) {
                                    interactiveCount++;
                                }
                                result.Add(new SomElementSnapshot {
                                    Id = result.Count + 1,
                                    Role = roleText,
                                    Name = name,
                                    X = nx,
                                    Y = ny,
                                    W = nw,
                                    H = nh,
                                    ScreenBounds = Rectangle.FromLTRB(left, top, right, bottom),
                                    Patterns = patterns,
                                    Enabled = enabled,
                                    Element = el
                                });
                            }
                        }
                    }
                }
                if (!HasCollectBudgetRemaining(budget.ElapsedMilliseconds, maxDurationMs)) {
                    truncated = true;
                    break;
                }
                AutomationElement child = walker.GetFirstChild(el,cache);
                int sib = 0;
                while (child != null && sib++ < 40 && queue.Count < 260) {
                    queue.Enqueue(child);
                    if (!HasCollectBudgetRemaining(budget.ElapsedMilliseconds, maxDurationMs)) {
                        truncated = true;
                        break;
                    }
                    child = walker.GetNextSibling(child,cache);
                }
                if (truncated) break;
            } catch (ElementNotAvailableException) {
                // 仅根节点失效才需要整窗重扫；动态卸载的子节点直接跳过避免反复超时
                if (visited == 1) {
                    throw new Native.ObservationChanged("窗口控件正在变化，请重新观察后继续。");
                }
            }
        }
        controls = AppendBudgetHint(plain.ToString(), truncated, 7500);
        return result;
    }

    public static string FormatSummary(List<SomElementSnapshot> elements, int maxChars) {
        if (elements == null || elements.Count == 0) return "";
        var sb = new StringBuilder();
        foreach (var el in elements) {
            string pat = el.Patterns != null && el.Patterns.Count > 0 ? String.Join(",", el.Patterns.ToArray()) : "";
            string line = "[#" + el.Id + "] " + el.Role + ": " + el.Name +
                " @(" + el.X + "," + el.Y + "," + el.W + "," + el.H + ")" +
                (pat.Length > 0 ? " [" + pat + "]" : "");
            if (sb.Length + line.Length + 2 > maxChars) break;
            sb.AppendLine(line);
        }
        return sb.ToString();
    }

    public static bool IsSensitiveName(string name) {
        return !String.IsNullOrEmpty(name) && SensitiveName.IsMatch(name);
    }

    /// <summary>在发送给视觉模型的截图副本上绘制高对比度 Set-of-Mark 控件边界与编号徽章。</summary>
    public static void DrawSomAnnotations(Bitmap target, List<SomElementSnapshot> elements) {
        if (target == null || elements == null || elements.Count == 0) return;
        int w = target.Width;
        int h = target.Height;
        using (var g = Graphics.FromImage(target))
        using (var font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Bold))
        using (var borderPen = new Pen(Color.FromArgb(200, 14, 165, 233), 1.5f))
        using (var badgeBrush = new SolidBrush(Color.FromArgb(230, 2, 132, 199)))
        using (var textBrush = new SolidBrush(Color.White)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int drawCount = Math.Min(elements.Count, 80);
            for (int i = 0; i < drawCount; i++) {
                var el = elements[i];
                int px = Clamp((int)Math.Round(el.X * w / 1000.0), 0, Math.Max(0, w - 2));
                int py = Clamp((int)Math.Round(el.Y * h / 1000.0), 0, Math.Max(0, h - 2));
                int pw = Clamp((int)Math.Round(el.W * w / 1000.0), 4, Math.Max(4, w - px));
                int ph = Clamp((int)Math.Round(el.H * h / 1000.0), 4, Math.Max(4, h - py));
                if (pw < 10 || ph < 10) continue;
                g.DrawRectangle(borderPen, px, py, pw, ph);
                string tag = el.Id.ToString();
                SizeF sz = g.MeasureString(tag, font);
                int bw = Math.Max(14, (int)Math.Ceiling(sz.Width) + 2);
                int bh = Math.Max(13, (int)Math.Ceiling(sz.Height));
                int bx = px;
                int by = py >= bh ? py - bh : py;
                if (bx + bw > w) bx = Math.Max(0, w - bw);
                g.FillRectangle(badgeBrush, bx, by, bw, bh);
                g.DrawString(tag, font, textBrush, bx + 1, by);
            }
        }
    }

    /// <summary>计算 8x8 灰度差异哈希（16 位十六进制），用于毫秒级帧差检测。</summary>
    public static string ComputeFrameHash(Bitmap target) {
        if (target == null) return "";
        using (var small = new Bitmap(9, 8)) {
            using (var g = Graphics.FromImage(small)) {
                g.InterpolationMode = InterpolationMode.Bilinear;
                g.DrawImage(target, new Rectangle(0, 0, 9, 8));
            }
            ulong hash = 0UL;
            int bit = 0;
            for (int y = 0; y < 8; y++) {
                for (int x = 0; x < 8; x++) {
                    Color c1 = small.GetPixel(x, y);
                    Color c2 = small.GetPixel(x + 1, y);
                    int l1 = c1.R * 299 + c1.G * 587 + c1.B * 114;
                    int l2 = c2.R * 299 + c2.G * 587 + c2.B * 114;
                    if (l1 > l2) hash |= (1UL << bit);
                    bit++;
                }
            }
            return hash.ToString("x16");
        }
    }

    /// <summary>判断两帧哈希是否变化（汉明距离大于阈值判定画面有实质变更）。</summary>
    public static bool HasFrameChanged(string prevHash, string currHash, int threshold) {
        if (String.IsNullOrEmpty(prevHash) || String.IsNullOrEmpty(currHash) || prevHash.Length != 16 || currHash.Length != 16) return true;
        ulong a, b;
        if (!ulong.TryParse(prevHash, System.Globalization.NumberStyles.HexNumber, null, out a)) return true;
        if (!ulong.TryParse(currHash, System.Globalization.NumberStyles.HexNumber, null, out b)) return true;
        ulong diff = a ^ b;
        int dist = 0;
        while (diff != 0) {
            diff &= diff - 1;
            dist++;
        }
        return dist > threshold;
    }
}

/// <summary>Freefall 风格的双按 Esc（1 秒内连续两次）毫秒级急停检测器。</summary>
sealed class EscDoubleTapDetector {
    readonly int windowMs;
    long lastTapMs;

    public EscDoubleTapDetector(int maxIntervalMs) {
        windowMs = maxIntervalMs > 200 ? maxIntervalMs : 1000;
    }

    public bool RegisterEscDown(long utcMs) {
        if (lastTapMs > 0 && utcMs >= lastTapMs && (utcMs - lastTapMs) <= windowMs) {
            lastTapMs = 0;
            return true;
        }
        lastTapMs = utcMs;
        return false;
    }

    public void Reset() {
        lastTapMs = 0;
    }
}

/// <summary>DeskDive 风格的物理鼠标拖拽死区急停守卫。</summary>
sealed class MouseDeadbandGuard {
    readonly int thresholdPx;
    bool armed;
    int anchorX;
    int anchorY;

    public MouseDeadbandGuard(int deadbandPx) {
        thresholdPx = deadbandPx > 20 ? deadbandPx : 90;
    }

    public void Arm(int x, int y) {
        anchorX = x;
        anchorY = y;
        armed = true;
    }

    public void Disarm() {
        armed = false;
    }

    public bool CheckExceeded(int x, int y) {
        if (!armed) return false;
        long dx = (long)x - anchorX;
        long dy = (long)y - anchorY;
        if (dx * dx + dy * dy >= (long)thresholdPx * thresholdPx) {
            armed = false;
            return true;
        }
        return false;
    }
}

/// <summary>Microsoft UFO2 风格的 Windows UIA 无鼠标后台控件执行器。</summary>
static class BackgroundUiaExecutor {
    static readonly Regex DangerousType = new Regex(
        "javascript:|data:text/html|(?im)^\\s*(powershell|pwsh|cmd(?:\\.exe)?|bash|wscript|cscript|mshta|curl|wget)(?:\\s|$)");

    static void GuardSensitive(AutomationElement el) {
        for (int i = 0; el != null && i < 5; i++) {
            try {
                if (el.Current.IsPassword) throw new Exception("密码输入需要你亲自处理");
                ControlType ct = el.Current.ControlType;
                if ((ct == ControlType.Button || ct == ControlType.MenuItem || ct == ControlType.Hyperlink || ct == ControlType.Edit) &&
                    SomCollector.IsSensitiveName(el.Current.Name)) {
                    throw new Exception("此敏感控件需要你亲自处理");
                }
                el = TreeWalker.ControlViewWalker.GetParent(el);
            } catch (Exception ex) {
                if (ex.Message.Contains("亲自处理")) throw;
                break;
            }
        }
    }

    // SoM identifiers belong to the captured observation. Re-check the live element
    // before dispatch and never use old coordinates after an attempted UIA action.
    internal static bool MatchesLiveSnapshot(SomElementSnapshot item,string name,string role,System.Windows.Rect bounds) {
        if(item==null || !item.Enabled || name!=item.Name || role!=item.Role || bounds.IsEmpty)return false;
        Point center=item.CenterScreen();
        return bounds.Contains(new System.Windows.Point(center.X,center.Y));
    }
    static void ValidateLiveElement(SomElementSnapshot item, Action check) {
        check();
        if(item==null || item.Element==null || !item.Enabled)
            throw new Native.InputNotSent("控件已失效，请重新观察当前窗口。");
        try {
            var current = item.Element.Current;
            if(current.IsOffscreen || !current.IsEnabled || current.IsPassword)
                throw new Native.InputNotSent("控件已隐藏、禁用或需要亲自处理，请重新观察。");
            string name=(current.Name ?? "").Replace("\r"," ").Replace("\n"," ").Trim();
            if(name.Length>140)name=name.Substring(0,140);
            string role=current.ControlType==null?"Control":current.ControlType.ProgrammaticName;
            int lastDot=role.LastIndexOf('.');
            if(lastDot>=0)role=role.Substring(lastDot+1);
            var bounds=current.BoundingRectangle;
            if(!MatchesLiveSnapshot(item,name,role,bounds))
                throw new Native.InputNotSent("控件名称、类型或位置已变化，请重新观察。");
        } catch(ElementNotAvailableException) {
            throw new Native.InputNotSent("控件已失效，请重新观察当前窗口。");
        }
        GuardSensitive(item.Element);
        check();
    }

    public static bool TryInvokeElement(SomElementSnapshot item, string button, Action check) {
        if (item == null || item.Element == null) return false;
        ValidateLiveElement(item,check);
        if(button=="right" || button=="double")return false;
        object pat;
        Action invoke=null;
        // Only pattern discovery can return unsupported. Once invoked, an exception
        // is uncertain and must never cause a second input by coordinate fallback.
        if (item.Element.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) {
            var pattern=(InvokePattern)pat;
            invoke=()=>pattern.Invoke();
        } else if (item.Element.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) {
            var pattern=(TogglePattern)pat;
            invoke=()=>pattern.Toggle();
        } else if (item.Element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) {
            var pattern=(SelectionItemPattern)pat;
            invoke=()=>pattern.Select();
        } else if (item.Element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) {
            var pattern=(ExpandCollapsePattern)pat;
            invoke=()=> {
                if(pattern.Current.ExpandCollapseState==ExpandCollapseState.Collapsed)pattern.Expand();
                else pattern.Collapse();
            };
        }
        if(invoke==null)return false;
        ValidateLiveElement(item,check);
        invoke();
        return true;
    }

    public static bool TrySetElementText(SomElementSnapshot item, string text, bool clearFirst, Action check) {
        if (item == null || item.Element == null || String.IsNullOrEmpty(text)) return false;
        if (text.Length > 3000 || DangerousType.IsMatch(text))
            throw new Exception("此输入内容需要你亲自处理");
        ValidateLiveElement(item,check);
        object pat;
        if (!item.Element.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) return false;
        var value=(ValuePattern)pat;
        if (value.Current.IsReadOnly) return false;
        string nextValue=clearFirst?text:(value.Current.Value??"")+text;
        ValidateLiveElement(item,check);
        value.SetValue(nextValue);
        return true;
    }

}

/// <summary>Dive Makeup / Freefall 风格的全屏鼠标穿透透明引导浮层窗体。</summary>
sealed class GuideOverlayForm : Form {
    const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;

    [DllImport("user32.dll")]
    static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    Rectangle highlightRect;
    string badgeText = "";
    string titleText = "";
    string hintText = "";
    string tone = "guide";
    string bannerText = "";
    Point cursorEffectPoint = Point.Empty;
    string cursorEffectKind = "";
    string cursorEffectLabel = "";
    readonly Stopwatch cursorEffectClock = new Stopwatch();
    Rectangle cursorEffectArea = Rectangle.Empty;
    int cursorEffectDurationMs = 420;
    System.Windows.Forms.Timer hideTimer;
    readonly System.Windows.Forms.Timer pulseTimer;
    readonly Stopwatch pulseClock=new Stopwatch();
    Rectangle pulseArea;

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams {
        get {
            CreateParams cp = base.CreateParams;
            // WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
            cp.ExStyle |= 0x00080000 | 0x00000020 | 0x00000008 | 0x08000000 | 0x00000080;
            return cp;
        }
    }

    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        // 避免点击波纹、瞄准环与引导框进入 PrintWindow/截屏画面干扰视觉识别
        try { SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE); } catch { }
    }

    public GuideOverlayForm() {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        BackColor = Color.Magenta;
        TransparencyKey = Color.Magenta;
        Bounds = SystemInformation.VirtualScreen;
        pulseTimer=new System.Windows.Forms.Timer { Interval=16 };
        pulseTimer.Tick += (s,e) => {
            bool hasPulse = !highlightRect.IsEmpty && pulseClock.ElapsedMilliseconds < 550;
            bool hasCursor = !cursorEffectPoint.IsEmpty && cursorEffectClock.ElapsedMilliseconds < cursorEffectDurationMs;
            if (!Visible) {
                pulseTimer.Stop();
                return;
            }
            if (hasPulse) {
                Invalidate(pulseArea);
            }
            if (!cursorEffectPoint.IsEmpty) {
                if (hasCursor) {
                    Invalidate(cursorEffectArea);
                } else {
                    Rectangle oldArea = cursorEffectArea;
                    cursorEffectPoint = Point.Empty;
                    cursorEffectKind = "";
                    cursorEffectLabel = "";
                    cursorEffectClock.Reset();
                    cursorEffectArea = Rectangle.Empty;
                    if (!oldArea.IsEmpty) Invalidate(oldArea);
                }
            }
            if (!hasPulse && !hasCursor) {
                pulseTimer.Stop();
                if (!highlightRect.IsEmpty) Invalidate(pulseArea);
                if (highlightRect.IsEmpty && String.IsNullOrEmpty(bannerText)) {
                    Hide();
                }
            }
        };
        hideTimer = new System.Windows.Forms.Timer();
        hideTimer.Tick += (s, e) => {
            hideTimer.Stop();
            ClearVisuals();
            Hide();
        };
    }

    void ClearCursorEffect() {
        cursorEffectPoint = Point.Empty;
        cursorEffectKind = "";
        cursorEffectLabel = "";
        cursorEffectClock.Reset();
        cursorEffectArea = Rectangle.Empty;
    }

    void ClearVisuals() {
        pulseTimer.Stop();
        pulseClock.Reset();
        highlightRect = Rectangle.Empty;
        badgeText = "";
        titleText = "";
        hintText = "";
        bannerText = "";
        ClearCursorEffect();
    }

    static string TrimCursorLabel(string label) {
        if (String.IsNullOrWhiteSpace(label)) return "";
        string clean = label.Replace("\r", " ").Replace("\n", " ").Trim();
        return clean.Length > 16 ? clean.Substring(0, 16) + "…" : clean;
    }

    /// <summary>在鼠标移动期间显示目标瞄准环。</summary>
    public void ShowCursorTarget(Point screenPoint, string button, string label) {
        Bounds = SystemInformation.VirtualScreen;
        var vs = SystemInformation.VirtualScreen;
        Rectangle oldArea = cursorEffectArea;
        cursorEffectPoint = new Point(screenPoint.X - vs.Left, screenPoint.Y - vs.Top);
        cursorEffectKind = "target";
        cursorEffectLabel = TrimCursorLabel(label);
        cursorEffectDurationMs = 600;
        cursorEffectArea = new Rectangle(cursorEffectPoint.X - 50, cursorEffectPoint.Y - 50, 290, 110);
        cursorEffectClock.Restart();
        if (!oldArea.IsEmpty) Invalidate(oldArea);
        Invalidate(cursorEffectArea);
        if (!Visible) Show();
        pulseTimer.Start();
    }

    /// <summary>在真实点击或滚动落点显示扩散水波纹与轻量标签。</summary>
    public void ShowClickRipple(Point screenPoint, string button, string label) {
        Bounds = SystemInformation.VirtualScreen;
        var vs = SystemInformation.VirtualScreen;
        Rectangle oldArea = cursorEffectArea;
        string normalized = String.IsNullOrEmpty(button) ? "left" : button.Trim().ToLowerInvariant();
        if (normalized != "double" && normalized != "right" && normalized != "scroll") normalized = "left";
        cursorEffectPoint = new Point(screenPoint.X - vs.Left, screenPoint.Y - vs.Top);
        cursorEffectKind = normalized;
        cursorEffectLabel = TrimCursorLabel(label);
        cursorEffectDurationMs = normalized == "double" ? 460 : (cursorEffectLabel.Length > 0 ? 460 : 360);
        cursorEffectArea = new Rectangle(cursorEffectPoint.X - 60, cursorEffectPoint.Y - 60, 320, 125);
        // 翻转标签时扩大左上方重绘包围盒，防止残留像素
        if (cursorEffectPoint.X + 220 > Width) {
            cursorEffectArea = Rectangle.Union(cursorEffectArea, new Rectangle(Math.Max(0, cursorEffectPoint.X - 240), Math.Max(0, cursorEffectPoint.Y - 60), 300, 125));
        }
        if (cursorEffectPoint.Y + 56 > Height) {
            cursorEffectArea = Rectangle.Union(cursorEffectArea, new Rectangle(Math.Max(0, cursorEffectPoint.X - 240), Math.Max(0, cursorEffectPoint.Y - 64), 480, 125));
        }
        cursorEffectClock.Restart();
        if (!oldArea.IsEmpty) Invalidate(oldArea);
        Invalidate(cursorEffectArea);
        if (!Visible) Show();
        pulseTimer.Start();
    }

    public void ShowBox(Rectangle screenRect, string badge, string label, string stepHint, string visualTone, int autoHideMs) {
        Bounds = SystemInformation.VirtualScreen;
        var vs = SystemInformation.VirtualScreen;
        highlightRect = new Rectangle(screenRect.Left - vs.Left, screenRect.Top - vs.Top, Math.Max(20, screenRect.Width), Math.Max(20, screenRect.Height));
        badgeText = badge ?? "";
        titleText = label ?? "";
        hintText = stepHint ?? "";
        tone = String.IsNullOrEmpty(visualTone) ? "guide" : visualTone;
        bannerText = "";
        pulseArea=Rectangle.Inflate(highlightRect,22,22);
        pulseClock.Restart();
        Invalidate();
        if (!Visible) Show();
        pulseTimer.Start();
        hideTimer.Stop();
        hideTimer.Interval = Math.Max(250, Math.Min(60000, autoHideMs));
        hideTimer.Start();
    }

    public void ShowBanner(string text, int autoHideMs) {
        Bounds = SystemInformation.VirtualScreen;
        ClearVisuals();
        bannerText = text ?? "";
        Invalidate();
        if (!Visible) Show();
        hideTimer.Stop();
        hideTimer.Interval = Math.Max(400, Math.Min(15000, autoHideMs));
        hideTimer.Start();
    }

    public void Dismiss() {
        hideTimer.Stop();
        ClearVisuals();
        if (Visible) Hide();
    }

    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;

        if (!highlightRect.IsEmpty) {
            Color primary = tone == "dry_run"
                ? Color.FromArgb(245, 158, 11)
                : tone == "halo"
                    ? Color.FromArgb(56, 189, 248)
                    : Color.FromArgb(16, 185, 129);
            Color cardBg = Color.FromArgb(15, 23, 42);
            var padded = Rectangle.Inflate(highlightRect, 5, 5);
            double progress=Math.Min(1.0,pulseClock.ElapsedMilliseconds/550.0);
            if(progress<1.0) {
                float expansion=(float)(4+12*progress);
                var halo=RectangleF.Inflate(padded,expansion,expansion);
                using(var pulsePen=new Pen(Color.FromArgb((int)(140*(1-progress)),primary),2f))
                    DrawRoundedBorder(g,pulsePen,halo,12);
            }
            using (var outerPen = new Pen(primary, tone == "halo" ? 3f : 3.5f)) {
                DrawRoundedBorder(g,outerPen,padded,8);
            }
            if (tone != "halo") {
                using (var badgeFont = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold))
                using (var titleFont = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold))
                using (var hintFont = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular))
                using (var primaryBrush = new SolidBrush(primary))
                using (var bgBrush = new SolidBrush(cardBg))
                using (var whiteBrush = new SolidBrush(Color.White))
                using (var mutedBrush = new SolidBrush(Color.FromArgb(203, 213, 225))) {
                    string head = (String.IsNullOrEmpty(badgeText) ? "" : ("[" + badgeText + "] ")) + titleText;
                    int cardW = Math.Max(220, Math.Min(420, (int)Math.Ceiling(g.MeasureString(head, titleFont).Width) + 32));
                    int cardH = String.IsNullOrEmpty(hintText) ? 38 : 64;
                    int cx = Math.Max(12, Math.Min(Width - cardW - 12, padded.Left));
                    int cy = padded.Bottom + 10;
                    if (cy + cardH > Height - 20) cy = Math.Max(12, padded.Top - cardH - 10);
                    var cardRect = new Rectangle(cx, cy, cardW, cardH);
                    g.FillRectangle(bgBrush, cardRect);
                    using (var border = new Pen(primary, 2f)) {
                        g.DrawRectangle(border, cardRect);
                    }
                    g.FillRectangle(primaryBrush, cx, cy, 5, cardH);
                    g.DrawString(head, titleFont, whiteBrush, new RectangleF(cx + 12, cy + 8, cardW - 20, 24));
                    if (!String.IsNullOrEmpty(hintText)) {
                        g.DrawString(hintText, hintFont, mutedBrush, new RectangleF(cx + 12, cy + 34, cardW - 20, 24));
                    }
                }
            }
        }

        if (!String.IsNullOrEmpty(bannerText)) {
            var screen = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, Width, Height);
            var vs = SystemInformation.VirtualScreen;
            int bw = Math.Min(560, Math.Max(280, bannerText.Length * 14 + 48));
            int bx = (screen.Left - vs.Left) + (screen.Width - bw) / 2;
            int by = (screen.Top - vs.Top) + 28;
            var rect = new Rectangle(bx, by, bw, 44);
            using (var bgBrush = new SolidBrush(Color.FromArgb(15, 23, 42)))
            using (var borderPen = new Pen(Color.FromArgb(56, 189, 248), 2f))
            using (var textBrush = new SolidBrush(Color.White))
            using (var font = new Font("Microsoft YaHei UI", 10.5f, FontStyle.Bold)) {
                g.FillRectangle(bgBrush, rect);
                g.DrawRectangle(borderPen, rect);
                var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
                g.DrawString(bannerText, font, textBrush, rect, sf);
            }
        }

        if (!cursorEffectPoint.IsEmpty) {
            PaintCursorEffect(g);
        }
    }

    /// <summary>绘制不透明实色瞄准环与点击水波纹，避免 TransparencyKey 产生紫边。</summary>
    void PaintCursorEffect(Graphics g) {
        long elapsed = cursorEffectClock.ElapsedMilliseconds;
        int cx = cursorEffectPoint.X;
        int cy = cursorEffectPoint.Y;
        Color ringColor;
        if (cursorEffectKind == "double") ringColor = Color.FromArgb(34, 211, 238);
        else if (cursorEffectKind == "right") ringColor = Color.FromArgb(245, 158, 11);
        else if (cursorEffectKind == "scroll") ringColor = Color.FromArgb(129, 140, 248);
        else ringColor = Color.FromArgb(56, 189, 248);

        if (cursorEffectKind == "target") {
            float r = 15f;
            using (var pen = new Pen(ringColor, 2.2f)) {
                g.DrawEllipse(pen, cx - r, cy - r, r * 2f, r * 2f);
            }
            using (var dotBrush = new SolidBrush(ringColor)) {
                g.FillEllipse(dotBrush, cx - 3f, cy - 3f, 6f, 6f);
            }
            return;
        }

        double p1 = Math.Max(0.0, Math.Min(1.0, elapsed / 360.0));
        if (p1 < 1.0) {
            float r1 = (float)(7.0 + 29.0 * p1);
            float w1 = (float)(3.6 - 2.7 * p1);
            using (var pen1 = new Pen(ringColor, w1)) {
                g.DrawEllipse(pen1, cx - r1, cy - r1, r1 * 2f, r1 * 2f);
            }
            float dotR = (float)(5.0 - 3.0 * p1);
            using (var dotBrush = new SolidBrush(ringColor)) {
                g.FillEllipse(dotBrush, cx - dotR, cy - dotR, dotR * 2f, dotR * 2f);
            }
        }
        if (cursorEffectKind == "double" && elapsed >= 95) {
            double p2 = Math.Max(0.0, Math.Min(1.0, (elapsed - 95) / 360.0));
            if (p2 < 1.0) {
                float r2 = (float)(7.0 + 29.0 * p2);
                float w2 = (float)(3.4 - 2.5 * p2);
                using (var pen2 = new Pen(ringColor, w2)) {
                    g.DrawEllipse(pen2, cx - r2, cy - r2, r2 * 2f, r2 * 2f);
                }
            }
        }
        if (!String.IsNullOrEmpty(cursorEffectLabel) && elapsed < 460) {
            using (var font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Bold))
            using (var bgBrush = new SolidBrush(Color.FromArgb(15, 23, 42)))
            using (var borderPen = new Pen(ringColor, 1.5f))
            using (var textBrush = new SolidBrush(Color.White)) {
                SizeF sz = g.MeasureString(cursorEffectLabel, font);
                int lw = (int)Math.Ceiling(sz.Width) + 16;
                int lh = Math.Max(24, (int)Math.Ceiling(sz.Height) + 8);
                int lx = cx + 18;
                int ly = cy + 18;
                if (lx + lw > Width - 8) lx = Math.Max(8, cx - 18 - lw);
                if (ly + lh > Height - 8) ly = Math.Max(8, cy - 18 - lh);
                var pill = new Rectangle(lx, ly, lw, lh);
                g.FillRectangle(bgBrush, pill);
                DrawRoundedBorder(g, borderPen, pill, 6);
                g.DrawString(cursorEffectLabel, font, textBrush, lx + 8, ly + (lh - sz.Height) / 2f);
            }
        }
    }

    static void DrawRoundedBorder(Graphics g,Pen pen,RectangleF rect,float radius) {
        float d=Math.Min(radius*2,Math.Min(rect.Width,rect.Height));
        if(d<=0)return;
        using(var path=new GraphicsPath()) {
            path.AddArc(rect.Left,rect.Top,d,d,180,90);
            path.AddArc(rect.Right-d,rect.Top,d,d,270,90);
            path.AddArc(rect.Right-d,rect.Bottom-d,d,d,0,90);
            path.AddArc(rect.Left,rect.Bottom-d,d,d,90,90);
            path.CloseFigure();
            g.DrawPath(pen,path);
        }
    }
    protected override void Dispose(bool disposing) {
        if(disposing) pulseTimer.Dispose();
        if (disposing && hideTimer != null) {
            hideTimer.Dispose();
            hideTimer = null;
        }
        base.Dispose(disposing);
    }
}

/// <summary>线程安全的透明引导浮层静态调度器（独立 STA UI 线程，绝不阻塞主窗体或自动化钩子）。</summary>
static class DesktopGuideOverlay {
    static readonly object sync = new object();
    static Thread uiThread;
    static GuideOverlayForm overlayForm;
    static readonly ManualResetEvent ready = new ManualResetEvent(false);

    static void EnsureStarted() {
        lock (sync) {
            if (uiThread != null && uiThread.IsAlive && overlayForm != null && !overlayForm.IsDisposed) return;
            ready.Reset();
            uiThread = new Thread(delegate() {
                try {
                    Application.EnableVisualStyles();
                    overlayForm = new GuideOverlayForm();
                    IntPtr h = overlayForm.Handle;
                    if (h != IntPtr.Zero) ready.Set();
                    Application.Run();
                } catch {
                    ready.Set();
                }
            });
            uiThread.IsBackground = true;
            uiThread.SetApartmentState(ApartmentState.STA);
            uiThread.Start();
            ready.WaitOne(1500);
        }
    }

    public static void ShowHighlight(Rectangle screenRect, string badge, string label, string stepHint, string tone, int autoHideMs) {
        try {
            EnsureStarted();
            if (overlayForm != null && overlayForm.IsHandleCreated && !overlayForm.IsDisposed) {
                overlayForm.BeginInvoke(new Action(delegate() {
                    overlayForm.ShowBox(screenRect, badge, label, stepHint, tone, autoHideMs);
                }));
            }
        } catch { }
    }

    public static void ShowVoiceBanner(string windowTitle, int autoHideMs) {
        try {
            EnsureStarted();
            if (overlayForm != null && overlayForm.IsHandleCreated && !overlayForm.IsDisposed) {
                string msg = "小序语音看屏已锁定：" + (String.IsNullOrEmpty(windowTitle) ? "当前桌面" : windowTitle);
                if (msg.Length > 42) msg = msg.Substring(0, 42) + "…";
                overlayForm.BeginInvoke(new Action(delegate() {
                    overlayForm.ShowBanner(msg, autoHideMs);
                }));
            }
        } catch { }
    }

    /// <summary>线程安全地显示鼠标移动目标瞄准环（对截屏隐身）。</summary>
    public static void ShowCursorTarget(Point screenPoint, string button, string label) {
        try {
            EnsureStarted();
            if (overlayForm != null && overlayForm.IsHandleCreated && !overlayForm.IsDisposed) {
                overlayForm.BeginInvoke(new Action(delegate() {
                    overlayForm.ShowCursorTarget(screenPoint, button, label);
                }));
            }
        } catch { }
    }

    /// <summary>线程安全地显示点击或滚动扩散水波纹（对截屏隐身）。</summary>
    public static void ShowClickRipple(Point screenPoint, string button, string label) {
        try {
            EnsureStarted();
            if (overlayForm != null && overlayForm.IsHandleCreated && !overlayForm.IsDisposed) {
                overlayForm.BeginInvoke(new Action(delegate() {
                    overlayForm.ShowClickRipple(screenPoint, button, label);
                }));
            }
        } catch { }
    }

    public static void Clear() {
        try {
            if (overlayForm != null && overlayForm.IsHandleCreated && !overlayForm.IsDisposed) {
                overlayForm.BeginInvoke(new Action(delegate() {
                    overlayForm.Dismiss();
                }));
            }
        } catch { }
    }
}

/// <summary>全局语音看屏唤醒热键（优先 Ctrl+Shift+Space，占用时回退 Ctrl+Alt+Space）。</summary>
sealed class VoiceCopilotHotKey : NativeWindow, IDisposable {
    const int Id = 2;
    readonly Action onTrigger;
    public readonly string Shortcut;

    public VoiceCopilotHotKey(Action trigger) {
        onTrigger = trigger;
        CreateHandle(new CreateParams { Parent = new IntPtr(-3), Caption = "XutiVoiceCopilotHotKey" });
        if (Native.RegisterHotKey(Handle, Id, 6, 0x20)) {
            Shortcut = "Ctrl+Shift+Space";
        } else if (Native.RegisterHotKey(Handle, Id, 3, 0x20)) {
            Shortcut = "Ctrl+Alt+Space";
        } else {
            Shortcut = "";
        }
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x312 && m.WParam.ToInt32() == Id && onTrigger != null) {
            onTrigger();
        }
        base.WndProc(ref m);
    }

    public void Dispose() {
        if (Handle != IntPtr.Zero) {
            if (Shortcut.Length > 0) Native.UnregisterHotKey(Handle, Id);
            DestroyHandle();
        }
    }
}

/// <summary>本机受控 stdio MCP 桥接服务（供 Codex / Claude Code / Antigravity 复用安全桌面底座）。</summary>
static class LocalMcpBridge {
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 4000000 };

    public static int RunStdioMain() {
        UTF8Encoding utf8 = new UTF8Encoding(false);
        using (Stream stdin = Console.OpenStandardInput())
        using (Stream stdout = Console.OpenStandardOutput())
        using (StreamReader reader = new StreamReader(stdin, utf8))
        using (StreamWriter writer = new StreamWriter(stdout, utf8)) {
            writer.AutoFlush = true;
            string line;
            while ((line = reader.ReadLine()) != null) {
                if (String.IsNullOrWhiteSpace(line)) continue;
                string reply = HandleJsonRpc(line);
                if (!String.IsNullOrEmpty(reply)) {
                    writer.WriteLine(reply);
                }
            }
        }
        return 0;
    }

    static string BuildResult(object id, object result) {
        var res = new Dictionary<string, object>();
        res["jsonrpc"] = "2.0";
        res["id"] = id;
        res["result"] = result;
        return json.Serialize(res);
    }

    static string BuildError(object id, int code, string message) {
        var err = new Dictionary<string, object>();
        err["code"] = code;
        err["message"] = message;
        var res = new Dictionary<string, object>();
        res["jsonrpc"] = "2.0";
        res["id"] = id;
        res["error"] = err;
        return json.Serialize(res);
    }

    static object[] ToolList() {
        return new object[] {
            new {
                name = "desktop_list_windows",
                description = "列出当前通过本地安全校验的可见 Windows 应用窗口（自动排除黑名单进程）",
                inputSchema = new { type = "object", properties = new { } }
            },
            new {
                name = "desktop_observe_window",
                description = "对指定窗口采集 Set-of-Mark 可交互控件边界框与帧哈希（不含密码框内容）",
                inputSchema = new {
                    type = "object",
                    properties = new {
                        pid = new { type = "integer", description = "目标进程 PID" }
                    },
                    required = new[] { "pid" }
                }
            },
            new {
                name = "desktop_guide_highlight",
                description = "在屏幕指定矩形区域弹出鼠标穿透透明画框引导提示（零键鼠输入）",
                inputSchema = new {
                    type = "object",
                    properties = new {
                        x = new { type = "integer" },
                        y = new { type = "integer" },
                        w = new { type = "integer" },
                        h = new { type = "integer" },
                        label = new { type = "string" },
                        stepHint = new { type = "string" }
                    },
                    required = new[] { "x", "y", "label" }
                }
            },
            new {
                name = "desktop_background_invoke",
                description = "通过 Windows UIA Pattern 在后台无鼠标触发指定安全控件",
                inputSchema = new {
                    type = "object",
                    properties = new {
                        pid = new { type = "integer" },
                        elementId = new { type = "integer" }
                    },
                    required = new[] { "pid", "elementId" }
                }
            }
        };
    }

    static object WrapToolText(object payload) {
        var content = new object[] {
            new { type = "text", text = json.Serialize(payload) }
        };
        return new { content = content };
    }

    /// <summary>纯 JSON-RPC 处理函数，供 stdio 主循环与离线 SelfTest 共用。</summary>
    public static string HandleJsonRpc(string rawJson) {
        Dictionary<string, object> req;
        try {
            req = json.DeserializeObject(rawJson) as Dictionary<string, object>;
        } catch {
            return BuildError(null, -32700, "JSON 解析失败");
        }
        if (req == null) return BuildError(null, -32600, "无效请求");
        object idObj = req.ContainsKey("id") ? req["id"] : null;
        string method = req.ContainsKey("method") ? Convert.ToString(req["method"]) : "";

        if (method == "notifications/initialized") return "";
        if (method == "ping") return BuildResult(idObj, new { });
        if (method == "initialize") {
            return BuildResult(idObj, new {
                protocolVersion = "2024-11-05",
                capabilities = new { tools = new { } },
                serverInfo = new { name = "xuti-desktop-copilot", version = "1.20.0" }
            });
        }
        if (method == "tools/list") {
            return BuildResult(idObj, new { tools = ToolList() });
        }
        if (method == "tools/call") {
            var p = req.ContainsKey("params") ? (req["params"] as Dictionary<string, object>) : null;
            string name = p != null && p.ContainsKey("name") ? Convert.ToString(p["name"]) : "";
            var args = p != null && p.ContainsKey("arguments") ? (p["arguments"] as Dictionary<string, object>) : new Dictionary<string, object>();
            if (args == null) args = new Dictionary<string, object>();

            if (name == "desktop_list_windows") {
                var list = Native.Windows(IntPtr.Zero).Take(30).Select(w => new {
                    id = w.Id, pid = w.Pid, app = w.App, title = w.Title
                }).ToArray();
                return BuildResult(idObj, WrapToolText(new { windows = list }));
            }
            if (name == "desktop_observe_window") {
                int pid = args.ContainsKey("pid") ? Convert.ToInt32(args["pid"]) : 0;
                var win = Native.Windows(IntPtr.Zero).FirstOrDefault(w => w.Pid == pid);
                if (win == null) return BuildError(idObj, -32602, "未找到匹配的安全应用窗口");
                var shot = Native.Capture(win, null, false, false);
                var items = shot.SomElements != null
                    ? shot.SomElements.Select(el => el.ToPayload()).ToArray()
                    : new Dictionary<string, object>[0];
                return BuildResult(idObj, WrapToolText(new {
                    pid = win.Pid, app = win.App, title = win.Title,
                    frameHash = shot.FrameHash ?? "", elements = items
                }));
            }
            if (name == "desktop_guide_highlight") {
                int x = args.ContainsKey("x") ? Convert.ToInt32(args["x"]) : 200;
                int y = args.ContainsKey("y") ? Convert.ToInt32(args["y"]) : 200;
                int w = args.ContainsKey("w") ? Math.Max(24, Convert.ToInt32(args["w"])) : 120;
                int h = args.ContainsKey("h") ? Math.Max(24, Convert.ToInt32(args["h"])) : 48;
                string label = args.ContainsKey("label") ? Convert.ToString(args["label"]) : "推荐操作位置";
                string stepHint = args.ContainsKey("stepHint") ? Convert.ToString(args["stepHint"]) : "请按提示手动操作";
                DesktopGuideOverlay.ShowHighlight(new Rectangle(x, y, w, h), "MCP", label, stepHint, "guide", 8000);
                return BuildResult(idObj, WrapToolText(new { ok = true, shown = true }));
            }
            if (name == "desktop_background_invoke") {
                int pid = args.ContainsKey("pid") ? Convert.ToInt32(args["pid"]) : 0;
                int elId = args.ContainsKey("elementId") ? Convert.ToInt32(args["elementId"]) : 0;
                var win = Native.Windows(IntPtr.Zero).FirstOrDefault(w => w.Pid == pid);
                if (win == null) return BuildError(idObj, -32602, "未找到匹配的安全应用窗口");
                var shot = Native.Capture(win, null, false, false);
                var target = shot.SomElements != null ? shot.SomElements.FirstOrDefault(el => el.Id == elId) : null;
                if (target == null) return BuildError(idObj, -32602, "未找到指定编号的控件");
                bool invoked = BackgroundUiaExecutor.TryInvokeElement(target, "left", delegate() {
                    Native.ValidateWindow(win, false);
                });
                return BuildResult(idObj, WrapToolText(new { ok = invoked, elementId = elId }));
            }
            return BuildError(idObj, -32601, "未注册的工具：" + name);
        }
        return BuildError(idObj, -32601, "不支持的方法：" + method);
    }
}

/// <summary>桌面副驾引擎离线自检。</summary>
static class DesktopCopilotEngine {
    public static int SelfTest() {
        try {
            // 1. Esc 双按急停检测
            var esc = new EscDoubleTapDetector(1000);
            if (esc.RegisterEscDown(1000)) throw new Exception("Single Esc should not trigger emergency stop");
            if (!esc.RegisterEscDown(1700)) throw new Exception("Double Esc within 1000ms must trigger emergency stop");
            if (esc.RegisterEscDown(1800)) throw new Exception("Esc detector must reset after trigger");
            if (esc.RegisterEscDown(3200)) throw new Exception("Delayed second Esc must not trigger stop");

            // 2. 物理鼠标拖拽死区急停
            var deadband = new MouseDeadbandGuard(90);
            deadband.Arm(500, 500);
            if (deadband.CheckExceeded(540, 530)) throw new Exception("Small mouse jitter within deadband should not trip");
            if (!deadband.CheckExceeded(610, 500)) throw new Exception("Mouse drag >= 90px must trip deadband guard");
            if (deadband.CheckExceeded(900, 900)) throw new Exception("Disarmed deadband guard must not re-fire");

            // 3. 帧差哈希与 SoM 标注绘制
            using (var bmpA = new Bitmap(64, 64))
            using (var bmpB = new Bitmap(64, 64)) {
                using (var ga = Graphics.FromImage(bmpA)) {
                    ga.Clear(Color.White);
                    ga.FillRectangle(Brushes.Black, 0, 0, 32, 64);
                }
                using (var gb = Graphics.FromImage(bmpB)) {
                    gb.Clear(Color.White);
                    gb.FillRectangle(Brushes.Black, 32, 0, 32, 64);
                }
                string hA = SomCollector.ComputeFrameHash(bmpA);
                string hB = SomCollector.ComputeFrameHash(bmpB);
                if (hA.Length != 16 || hB.Length != 16) throw new Exception("Invalid frame hash length");
                if (SomCollector.HasFrameChanged(hA, hA, 2)) throw new Exception("Identical frames must not flag change");
                if (!SomCollector.HasFrameChanged(hA, hB, 2)) throw new Exception("Inverted frames must flag change");
                var sample = new List<SomElementSnapshot> {
                    new SomElementSnapshot { Id = 1, Role = "Button", Name = "确定", X = 100, Y = 100, W = 250, H = 200, Patterns = new List<string> { "invoke" }, Enabled = true }
                };
                SomCollector.DrawSomAnnotations(bmpA, sample);
                string summary = SomCollector.FormatSummary(sample, 400);
                if (!summary.Contains("[#1] Button: 确定")) throw new Exception("SoM summary formatting mismatch");
            }

            var observed=new SomElementSnapshot { Name="确定",Role="Button",Enabled=true,ScreenBounds=new Rectangle(100,100,80,30) };
            if(!BackgroundUiaExecutor.MatchesLiveSnapshot(observed,"确定","Button",new System.Windows.Rect(100,100,80,30)))
                throw new Exception("Valid UIA observation was rejected");
            if(BackgroundUiaExecutor.MatchesLiveSnapshot(observed,"取消","Button",new System.Windows.Rect(100,100,80,30)) ||
                BackgroundUiaExecutor.MatchesLiveSnapshot(observed,"确定","Edit",new System.Windows.Rect(100,100,80,30)) ||
                BackgroundUiaExecutor.MatchesLiveSnapshot(observed,"确定","Button",new System.Windows.Rect(300,300,80,30)))
                throw new Exception("Changed UIA target was accepted");

            // 3.1 慢控件树采集限时预算、提示追加与自适应快路径缓存校验
            if (!SomCollector.HasCollectBudgetRemaining(100, 1000) ||
                SomCollector.HasCollectBudgetRemaining(1000, 1000) ||
                SomCollector.HasCollectBudgetRemaining(1150, 1000) ||
                !SomCollector.HasCollectBudgetRemaining(5000, 0)) {
                throw new Exception("SoM collect budget check failed");
            }
            if (SomCollector.AppendBudgetHint("Button: 播放", false, 200) != "Button: 播放") {
                throw new Exception("Non-truncated controls text must remain unchanged");
            }
            string hinted = SomCollector.AppendBudgetHint("Button: 播放\n", true, 120);
            if (!hinted.Contains("Button: 播放") || !hinted.Contains("部分控件读取已达限时") || hinted.Length > 120) {
                throw new Exception("Truncated controls hint formatting failed");
            }
            string cacheKey = "selftest-win-" + Guid.NewGuid().ToString("N");
            if (SomCollector.ResolveCollectBudgetMs(cacheKey, 1000) != SomCollector.DefaultCollectBudgetMs) {
                throw new Exception("Unknown window must use default collect budget");
            }
            if (!SomCollector.ShouldMarkSlowWindow(true, 0) || !SomCollector.ShouldMarkSlowWindow(true, 1) ||
                SomCollector.ShouldMarkSlowWindow(true, 2) || SomCollector.ShouldMarkSlowWindow(false, 0)) {
                throw new Exception("Slow window classification mismatch");
            }
            SomCollector.RecordCollectOutcome(cacheKey, true, 0, 1000);
            if (SomCollector.ResolveCollectBudgetMs(cacheKey, 2000) != SomCollector.FastSlowTreeBudgetMs) {
                throw new Exception("Cached slow window must use fast budget");
            }
            if (SomCollector.ResolveCollectBudgetMs(cacheKey, 61001) != SomCollector.DefaultCollectBudgetMs) {
                throw new Exception("Expired slow window cache must revert to default budget");
            }
            SomCollector.RecordCollectOutcome(cacheKey, true, 0, 70000);
            SomCollector.RecordCollectOutcome(cacheKey, false, 5, 70100);
            if (SomCollector.ResolveCollectBudgetMs(cacheKey, 70200) != SomCollector.DefaultCollectBudgetMs) {
                throw new Exception("Healthy window must clear slow cache entry");
            }

            // 4. 敏感控件判定
            if (!SomCollector.IsSensitiveName("确认付款") || !SomCollector.IsSensitiveName("API Key")) throw new Exception("Sensitive control detection failed");
            if (SomCollector.IsSensitiveName("导出视频")) throw new Exception("Normal control wrongly flagged sensitive");

            // 5. 本地 MCP stdio JSON-RPC 协议自检
            string initRes = LocalMcpBridge.HandleJsonRpc("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{}}");
            if (!initRes.Contains("xuti-desktop-copilot") || !initRes.Contains("1.20.0")) throw new Exception("MCP initialize response mismatch");
            string listRes = LocalMcpBridge.HandleJsonRpc("{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}");
            if (!listRes.Contains("desktop_list_windows") || !listRes.Contains("desktop_guide_highlight") || !listRes.Contains("desktop_background_invoke")) {
                throw new Exception("MCP tools/list missing required desktop tools");
            }
            string notifRes = LocalMcpBridge.HandleJsonRpc("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}");
            if (notifRes.Length != 0) throw new Exception("MCP notification must not produce output");

            if (SkydiveHud.SelfTest() != 0) throw new Exception("Skydive HUD self-test failed");

            Console.WriteLine("Desktop copilot engine self-test: passed (SoM, overlay, Escx2, deadband, MCP stdio, Skydive HUD)");
            return 0;
        } catch (Exception ex) {
            Console.WriteLine(ex.Message);
            return 1;
        }
    }
}

}
