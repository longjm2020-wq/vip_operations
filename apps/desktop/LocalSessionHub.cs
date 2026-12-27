// .NET Framework 4.8 / C# 5 桌面端本机 WebView2 持久会话中心与低频保活引擎
// 职责：统一承载聚水潭、唯品会魔方罗盘与唯品会竞品三大平台的本机持久化登录、
// 后台随机低频保活续期、WebView2 静默下载拦截与受控页面自动化同步，彻底摆脱云端会话。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace XutiDesktop {
/// <summary>单个平台的本机持久化会话状态元数据（不含任何明文 Cookie）。</summary>
sealed class LocalPlatformSession {
    public string Platform;
    public string Status;
    public bool KeepaliveEnabled;
    public string LastVerifiedAt;
    public string LastKeepaliveAt;
    public string NextKeepaliveAt;
    public string Note;
}

/// <summary>桌面端本机会话中心策略与校验规则。</summary>
static class LocalSessionPolicy {
    public static readonly string[] Platforms = new[] { "jushuitan", "compass", "competitor" };
    public const int MinKeepaliveMinutes = 28;
    public const int MaxKeepaliveMinutes = 42;
    public const long MaxDownloadBytes = 40L * 1024 * 1024;

    public static bool IsValidPlatform(string platform) {
        return !String.IsNullOrEmpty(platform) && Platforms.Contains(platform);
    }

    public static string EntryUrl(string platform) {
        if (platform == "jushuitan") return "https://www.erp321.com/epaas";
        if (platform == "compass") return "https://vis.vip.com/index.php";
        if (platform == "competitor") return "https://category.vip.com/";
        throw new InvalidOperationException("不支持的平台标识");
    }

    public static string DisplayName(string platform) {
        if (platform == "jushuitan") return "聚水潭 ERP";
        if (platform == "compass") return "唯品会魔方罗盘";
        if (platform == "competitor") return "唯品会竞品采集";
        return platform ?? "";
    }

    /// <summary>校验页面跳转地址是否属于对应平台的官方域白名单。</summary>
    public static bool IsAllowedPlatformUrl(string platform, string url) {
        if (String.IsNullOrEmpty(url)) return false;
        if (url == "about:blank") return true;
        Uri u;
        if (!Uri.TryCreate(url, UriKind.Absolute, out u) || u.Scheme != "https" || u.UserInfo.Length > 0) return false;
        string host = (u.Host ?? "").ToLowerInvariant();
        if (platform == "jushuitan") {
            return host == "erp321.com" || host.EndsWith(".erp321.com") ||
                host == "jushuitan.com" || host.EndsWith(".jushuitan.com") ||
                host.EndsWith(".dingtalk.com") || host.EndsWith(".alicdn.com") ||
                host.EndsWith(".qq.com") || host.EndsWith(".weixin.qq.com");
        }
        if (platform == "compass" || platform == "competitor") {
            return host == "vip.com" || host.EndsWith(".vip.com") || host.EndsWith(".vipstatic.com");
        }
        return false;
    }

    /// <summary>校验从工作台网页发来的本机会话与自动化同步桥接请求。</summary>
    public static void ValidateMessage(Dictionary<string, object> d, string action, string source, string current) {
        if (!ShellPolicy.Trusted(source) || !ShellPolicy.Trusted(current)) {
            throw new Exception("不支持的客户端请求");
        }
        Guid reqId;
        if (!Guid.TryParseExact(AssistantForm.S(d, "id"), "D", out reqId)) {
            throw new Exception("请求无效");
        }
        if (action == "local-session-status") {
            if (d.Keys.Any(k => !new[] { "channel", "action", "id" }.Contains(k))) throw new Exception("请求无效");
            return;
        }
        if (action == "local-session-open" || action == "local-session-check") {
            if (d.Keys.Any(k => !new[] { "channel", "action", "id", "platform" }.Contains(k))) throw new Exception("请求无效");
            if (!IsValidPlatform(AssistantForm.S(d, "platform"))) throw new Exception("不支持的平台");
            return;
        }
        if (action == "local-session-keepalive-toggle") {
            if (d.Keys.Any(k => !new[] { "channel", "action", "id", "platform", "enabled" }.Contains(k))) throw new Exception("请求无效");
            if (!IsValidPlatform(AssistantForm.S(d, "platform"))) throw new Exception("不支持的平台");
            if (!d.ContainsKey("enabled") || !(d["enabled"] is bool)) throw new Exception("保活开关参数无效");
            return;
        }
        if (action == "local-jst-export") {
            if (d.Keys.Any(k => !new[] { "channel", "action", "id", "company", "warehouse", "styleGroups" }.Contains(k))) throw new Exception("请求无效");
            if (String.IsNullOrWhiteSpace(AssistantForm.S(d, "company")) || String.IsNullOrWhiteSpace(AssistantForm.S(d, "warehouse"))) {
                throw new Exception("缺少公司或仓库核验参数");
            }
            if (!d.ContainsKey("styleGroups") || !(d["styleGroups"] is object[])) throw new Exception("缺少款号查询分组");
            return;
        }
        if (action == "local-compass-download") {
            if (d.Keys.Any(k => !new[] { "channel", "action", "id", "dimensions" }.Contains(k))) throw new Exception("请求无效");
            if (!d.ContainsKey("dimensions") || !(d["dimensions"] is object[])) throw new Exception("缺少报表维度参数");
            var dims = (object[])d["dimensions"];
            if (dims.Length == 0 || dims.Length > 3) throw new Exception("报表维度数量无效");
            foreach (object item in dims) {
                string dim = Convert.ToString(item);
                if (dim != "style" && dim != "article" && dim != "barcode") throw new Exception("不支持的罗盘维度");
            }
            return;
        }
        throw new Exception("不支持的本机会话操作");
    }

    /// <summary>生成带随机抖动的下次低频保活间隔（28~42 分钟），避免机械访问触发平台风控。</summary>
    public static int NextKeepaliveMinutes(Random rng) {
        return rng.Next(MinKeepaliveMinutes, MaxKeepaliveMinutes + 1);
    }
}

/// <summary>
/// 承载单个平台（聚水潭 / 魔方罗盘 / 唯品会）的本机 WebView2 窗口。
/// 共享 LocalBrowserProfile 持久目录，支持前台原生登录交互与后台静默下载拦截。
/// </summary>
sealed class LocalPlatformWindow : Form {
    readonly string platform;
    readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(14, 18, 28) };
    readonly Panel topBar = new Panel { Dock = DockStyle.Top, Height = 38, Padding = new Padding(10, 6, 10, 6) };
    readonly Label hintLabel = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, Font = new Font("Microsoft YaHei UI", 9f) };
    readonly Button reloadBtn;
    readonly CoreWebView2Environment env;
    readonly TaskCompletionSource<bool> readyTcs = new TaskCompletionSource<bool>();
    readonly string downloadDir;
    readonly List<CoreWebView2Frame> childFrames = new List<CoreWebView2Frame>();

    TaskCompletionSource<CapturedDownload> downloadWaiter;
    volatile bool trackSearchHttpErrors;
    volatile int searchHttpErrorStatus;
    volatile int searchHttpErrorCount;
    bool pageLoaded;
    bool initialized;

    public sealed class CapturedDownload {
        public string FileName;
        public string FilePath;
        public byte[] Bytes;
    }

    public sealed class FrameEvalHit {
        /// <summary>null 表示主文档，非 null 表示命中的子 CoreWebView2Frame（支持跨域 iframe）。</summary>
        public CoreWebView2Frame Frame;
        public string RawJson;
    }

    public bool IsPageLoaded { get { return pageLoaded; } }
    public string CurrentUrl { get { return web.CoreWebView2 != null ? (web.CoreWebView2.Source ?? "") : ""; } }

    public LocalPlatformWindow(CoreWebView2Environment environment, string platformName, bool darkTheme) {
        platform = platformName;
        env = environment;
        downloadDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            IsolatedWindows.PathName,
            "local-sync-downloads",
            platformName);

        Text = LocalSessionPolicy.DisplayName(platformName) + " · 本机会话窗口";
        Width = 1280;
        Height = 860;
        MinimumSize = new Size(860, 560);
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Microsoft YaHei UI", 9.5f);
        AutoScaleMode = AutoScaleMode.Dpi;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        hintLabel.Text = "本机持久化会话窗口（登录态仅保存在本机，关闭窗口不会退出登录）";
        reloadBtn = new Button {
            Text = "刷新页面",
            Dock = DockStyle.Right,
            Width = 84,
            FlatStyle = FlatStyle.Flat,
            Cursor = Cursors.Hand
        };
        reloadBtn.FlatAppearance.BorderSize = 1;
        reloadBtn.Click += (s, e) => { if (web.CoreWebView2 != null) web.CoreWebView2.Reload(); };

        topBar.Controls.Add(hintLabel);
        topBar.Controls.Add(reloadBtn);
        Controls.Add(web);
        Controls.Add(topBar);
        ApplyTheme(darkTheme);

        // 用户手动点右上角关闭时改为隐藏而非销毁，保持后台复用与低开销
        FormClosing += (s, e) => {
            if (e.CloseReason == CloseReason.UserClosing) {
                e.Cancel = true;
                Hide();
            }
        };
    }

    public void ApplyTheme(bool dark) {
        topBar.BackColor = dark ? Color.FromArgb(16, 22, 36) : Color.FromArgb(241, 245, 252);
        hintLabel.ForeColor = dark ? Color.FromArgb(186, 230, 253) : Color.FromArgb(51, 65, 85);
        reloadBtn.BackColor = dark ? Color.FromArgb(26, 36, 58) : Color.White;
        reloadBtn.ForeColor = dark ? Color.FromArgb(224, 242, 254) : Color.FromArgb(30, 41, 59);
        reloadBtn.FlatAppearance.BorderColor = dark ? Color.FromArgb(56, 86, 130) : Color.FromArgb(203, 213, 225);
    }

    public async Task EnsureInitializedAsync() {
        if (initialized) {
            await readyTcs.Task;
            return;
        }
        initialized = true;
        if (!IsHandleCreated) {
            IntPtr ignored = Handle;
        }
        // 确保尚未 Show() 的隐藏窗口也具备 1440x900 完整视口尺寸，避免聚水潭表格折行或按钮折叠
        SuspendLayout();
        int layoutW = Math.Max(ClientSize.Width, 1440);
        int layoutH = Math.Max(ClientSize.Height, 900);
        topBar.Bounds = new Rectangle(0, 0, layoutW, topBar.Height);
        web.Bounds = new Rectangle(0, topBar.Height, layoutW, Math.Max(layoutH - topBar.Height, 840));
        ResumeLayout(true);
        PerformLayout();
        try {
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.FrameCreated += (s, e) => {
                var child = e.Frame;
                if (child == null) return;
                childFrames.Add(child);
                child.Destroyed += (fs, fe) => {
                    childFrames.Remove(child);
                };
            };
            core.NavigationStarting += (s, e) => {
                if (!LocalSessionPolicy.IsAllowedPlatformUrl(platform, e.Uri)) {
                    e.Cancel = true;
                    return;
                }
                pageLoaded = false;
            };
            core.NavigationCompleted += (s, e) => {
                pageLoaded = e.IsSuccess;
            };
            core.NewWindowRequested += (s, e) => {
                if (LocalSessionPolicy.IsAllowedPlatformUrl(platform, e.Uri)) {
                    e.Handled = true;
                    core.Navigate(e.Uri);
                } else {
                    e.Handled = true;
                }
            };
            core.PermissionRequested += (s, e) => {
                // 放行官方白名单域名的连续多文件自动下载权限，防止第 2、3 张报表下载被 Chromium 静默拦截
                if (e.PermissionKind == CoreWebView2PermissionKind.MultipleAutomaticDownloads &&
                    LocalSessionPolicy.IsAllowedPlatformUrl(platform, e.Uri)) {
                    e.State = CoreWebView2PermissionState.Allow;
                    e.Handled = true;
                }
            };
            core.DownloadStarting += OnDownloadStarting;
            core.WebResourceResponseReceived += (s, e) => {
                if (!trackSearchHttpErrors || e == null || e.Response == null || e.Request == null) return;
                int statusCode = e.Response.StatusCode;
                if (statusCode < 400) return;
                string reqUri = e.Request.Uri ?? "";
                if (!LocalSessionPolicy.IsAllowedPlatformUrl("jushuitan", reqUri)) return;
                string cleanPath = reqUri;
                int qIdx = cleanPath.IndexOf('?');
                if (qIdx >= 0) cleanPath = cleanPath.Substring(0, qIdx);
                int hIdx = cleanPath.IndexOf('#');
                if (hIdx >= 0) cleanPath = cleanPath.Substring(0, hIdx);
                string lowerPath = cleanPath.ToLowerInvariant();
                if (lowerPath.EndsWith(".png") || lowerPath.EndsWith(".jpg") || lowerPath.EndsWith(".jpeg") ||
                    lowerPath.EndsWith(".gif") || lowerPath.EndsWith(".svg") || lowerPath.EndsWith(".ico") ||
                    lowerPath.EndsWith(".css") || lowerPath.EndsWith(".js") || lowerPath.EndsWith(".woff") ||
                    lowerPath.EndsWith(".woff2") || lowerPath.EndsWith(".ttf") || lowerPath.EndsWith(".map")) {
                    return;
                }
                int prevCount = searchHttpErrorCount;
                searchHttpErrorCount = prevCount + 1;
                searchHttpErrorStatus = statusCode;
            };
            readyTcs.TrySetResult(true);
        } catch (Exception ex) {
            initialized = false;
            readyTcs.TrySetException(ex);
            throw;
        }
    }

    void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e) {
        var waiter = downloadWaiter;
        if (waiter == null) {
            // 用户手动操作窗口内下载时保留普通另存为对话框
            BrowserWindow.Download(this, e);
            return;
        }

        // 自动化同步期间静默拦截下载文件，不弹另存为框
        if (waiter.Task.IsCompleted) {
            e.Cancel = true;
            e.Handled = true;
            return;
        }
        Directory.CreateDirectory(downloadDir);
        string rawName = Path.GetFileName(e.ResultFilePath ?? "");
        if (String.IsNullOrWhiteSpace(rawName)) rawName = platform + "-" + DateTime.Now.ToString("yyyyMMddHHmmss") + ".xlsx";
        string safeName = Regex.Replace(rawName, @"[^\w\.\-\u4e00-\u9fa5\(\)（）]", "_");
        string targetPath = Path.Combine(downloadDir, Guid.NewGuid().ToString("N") + "_" + safeName);

        e.Cancel = false;
        e.ResultFilePath = targetPath;
        e.Handled = true;

        var op = e.DownloadOperation;
        Action checkDownloadState = () => {
            if (op.State == CoreWebView2DownloadState.Completed) {
                try {
                    var fi = new FileInfo(targetPath);
                    if (!fi.Exists || fi.Length == 0 || fi.Length > LocalSessionPolicy.MaxDownloadBytes) {
                        waiter.TrySetException(new InvalidOperationException("下载文件为空或超出 40MB 上限"));
                        return;
                    }
                    byte[] bytes = File.ReadAllBytes(targetPath);
                    try { File.Delete(targetPath); } catch { }
                    waiter.TrySetResult(new CapturedDownload {
                        FileName = rawName,
                        FilePath = targetPath,
                        Bytes = bytes
                    });
                } catch (Exception ex) {
                    waiter.TrySetException(ex);
                }
            } else if (op.State == CoreWebView2DownloadState.Interrupted) {
                try { if (File.Exists(targetPath)) File.Delete(targetPath); } catch { }
                waiter.TrySetException(new InvalidOperationException("平台报表下载被中断，请重试"));
            }
        };
        op.StateChanged += (s, args) => checkDownloadState();
        // 若极小文件在事件订阅前已完成，立即收口避免永久等待
        checkDownloadState();
    }

    public void SetHint(string tip) {
        if (!String.IsNullOrEmpty(tip) && !IsDisposed) hintLabel.Text = tip;
    }

    public void HideSilently() {
        if (!IsDisposed && Visible) Hide();
    }

    public void BringToForeground(string tip) {
        if (!String.IsNullOrEmpty(tip)) hintLabel.Text = tip;
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        BringToFront();
        Activate();
    }

    public async Task ReloadAndWaitAsync(int timeoutMs) {
        await EnsureInitializedAsync();
        pageLoaded = false;
        var navTcs = new TaskCompletionSource<bool>();
        EventHandler<CoreWebView2NavigationCompletedEventArgs> handler = null;
        handler = (s, e) => {
            web.CoreWebView2.NavigationCompleted -= handler;
            navTcs.TrySetResult(e.IsSuccess);
        };
        web.CoreWebView2.NavigationCompleted += handler;
        web.CoreWebView2.Reload();
        var finished = await Task.WhenAny(navTcs.Task, Task.Delay(timeoutMs));
        web.CoreWebView2.NavigationCompleted -= handler;
        if (finished != navTcs.Task) {
            throw new InvalidOperationException("页面刷新超时，请检查本机网络后重试");
        }
        await Task.Delay(1200);
    }

    public async Task NavigateAndWaitAsync(string url, int timeoutMs) {
        await EnsureInitializedAsync();
        pageLoaded = false;
        var navTcs = new TaskCompletionSource<bool>();
        EventHandler<CoreWebView2NavigationCompletedEventArgs> handler = null;
        handler = (s, e) => {
            web.CoreWebView2.NavigationCompleted -= handler;
            navTcs.TrySetResult(e.IsSuccess);
        };
        web.CoreWebView2.NavigationCompleted += handler;
        web.CoreWebView2.Navigate(url);
        var finished = await Task.WhenAny(navTcs.Task, Task.Delay(timeoutMs));
        web.CoreWebView2.NavigationCompleted -= handler;
        if (finished != navTcs.Task) {
            throw new InvalidOperationException("页面加载超时，请检查本机网络后重试");
        }
        // 等待前端 SPA 首屏脚本渲染稳定
        await Task.Delay(1200);
    }

    public async Task<string> EvalAsync(string script) {
        await EnsureInitializedAsync();
        try { if (web.CoreWebView2.IsSuspended) web.CoreWebView2.Resume(); } catch { }
        return await web.CoreWebView2.ExecuteScriptAsync(script);
    }

    public async Task<string> EvalInFrameAsync(CoreWebView2Frame frame, string script) {
        await EnsureInitializedAsync();
        try { if (web.CoreWebView2.IsSuspended) web.CoreWebView2.Resume(); } catch { }
        if (frame == null) {
            return await web.CoreWebView2.ExecuteScriptAsync(script);
        }
        try {
            if (frame.IsDestroyed() != 0) return "null";
            return await frame.ExecuteScriptAsync(script);
        } catch {
            return "null";
        }
    }

    /// <summary>在主文档及所有存活子 Frame（含跨域 iframe）中执行脚本并收集结果。</summary>
    public async Task<List<FrameEvalHit>> EvalInAllFramesAsync(string script) {
        await EnsureInitializedAsync();
        try { if (web.CoreWebView2.IsSuspended) web.CoreWebView2.Resume(); } catch { }
        var results = new List<FrameEvalHit>();
        try {
            string mainRaw = await web.CoreWebView2.ExecuteScriptAsync(script);
            results.Add(new FrameEvalHit { Frame = null, RawJson = mainRaw });
        } catch { }

        var snapshot = childFrames.ToArray();
        foreach (var child in snapshot) {
            if (child == null) continue;
            try {
                if (child.IsDestroyed() != 0) {
                    childFrames.Remove(child);
                    continue;
                }
                string subRaw = await child.ExecuteScriptAsync(script);
                results.Add(new FrameEvalHit { Frame = child, RawJson = subRaw });
            } catch { }
        }
        return results;
    }

    public Task<CapturedDownload> BeginDownloadCapture() {
        var tcs = new TaskCompletionSource<CapturedDownload>();
        downloadWaiter = tcs;
        return tcs.Task;
    }

    public void EndDownloadCapture() {
        downloadWaiter = null;
    }

    /// <summary>开启搜索期间的无侵入 HTTP 4xx/5xx 状态码计数监听（绝不读取请求头、Cookie 或响应体）。</summary>
    public void BeginSearchHttpErrorWatch() {
        searchHttpErrorStatus = 0;
        searchHttpErrorCount = 0;
        trackSearchHttpErrors = true;
    }

    /// <summary>结束搜索期间的 HTTP 异常监听，返回最近一次异常状态码与累计异常次数。</summary>
    public int EndSearchHttpErrorWatch(out int count) {
        trackSearchHttpErrors = false;
        count = searchHttpErrorCount;
        return searchHttpErrorStatus;
    }

    protected override void Dispose(bool disposing) {
        if (disposing) {
            downloadWaiter = null;
            web.Dispose();
        }
        base.Dispose(disposing);
    }
}

/// <summary>
/// 桌面端本机 WebView2 持久会话中心与低频保活调度器。
/// </summary>
sealed class LocalSessionHub : IDisposable {
    readonly Func<Task<CoreWebView2Environment>> ensureEnv;
    readonly Func<bool> isDarkTheme;
    readonly Func<bool> isExiting;
    readonly Control uiInvoker;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };
    readonly Random rng = new Random();
    readonly string stateFilePath;
    readonly Dictionary<string, LocalPlatformSession> sessions = new Dictionary<string, LocalPlatformSession>(StringComparer.Ordinal);
    readonly Dictionary<string, LocalPlatformWindow> windows = new Dictionary<string, LocalPlatformWindow>(StringComparer.Ordinal);
    readonly Timer keepaliveTimer = new Timer { Interval = 60 * 1000 };
    readonly Timer compassLoginWatchTimer = new Timer { Interval = 1500 };
    readonly Timer jstLoginWatchTimer = new Timer { Interval = 1500 };

    bool keepaliveBusy;
    bool syncBusy;
    bool compassLoginWatchBusy;
    bool compassAutoHidePending;
    bool jstLoginWatchBusy;
    bool jstAutoHidePending;
    bool disposed;

    public LocalSessionHub(
        Control uiThreadControl,
        Func<Task<CoreWebView2Environment>> ensureLocalEnvironment,
        Func<bool> getDarkTheme,
        Func<bool> getExiting) {
        uiInvoker = uiThreadControl;
        ensureEnv = ensureLocalEnvironment;
        isDarkTheme = getDarkTheme;
        isExiting = getExiting;
        stateFilePath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            IsolatedWindows.PathName,
            "local-sessions.json");

        LoadState();
        keepaliveTimer.Tick += async (s, e) => await RunDueKeepalivesAsync();
        compassLoginWatchTimer.Tick += async (s, e) => await PollCompassLoginCompletedAsync();
        jstLoginWatchTimer.Tick += async (s, e) => await PollJstLoginCompletedAsync();
    }

    void StartCompassLoginWatch() {
        if (disposed) return;
        compassAutoHidePending = true;
        if (!compassLoginWatchTimer.Enabled) compassLoginWatchTimer.Start();
    }

    void StopCompassLoginWatch() {
        compassAutoHidePending = false;
        if (compassLoginWatchTimer.Enabled) compassLoginWatchTimer.Stop();
    }

    void StartJstLoginWatch() {
        if (disposed) return;
        jstAutoHidePending = true;
        if (!jstLoginWatchTimer.Enabled) jstLoginWatchTimer.Start();
    }

    void StopJstLoginWatch() {
        jstAutoHidePending = false;
        if (jstLoginWatchTimer.Enabled) jstLoginWatchTimer.Stop();
    }

    /// <summary>聚水潭登录弹窗等待期间轮询登录态，一旦进入 ERP 主界面立即标记就绪并自动隐藏窗口。</summary>
    async Task PollJstLoginCompletedAsync() {
        if (disposed || isExiting() || jstLoginWatchBusy || syncBusy || !jstAutoHidePending) return;
        LocalPlatformWindow win;
        if (!windows.TryGetValue("jushuitan", out win) || win == null || win.IsDisposed) {
            StopJstLoginWatch();
            return;
        }
        jstLoginWatchBusy = true;
        try {
            var probe = await ProbePlatformLoginAsync(win, "jushuitan");
            if (probe.Ready) {
                StopJstLoginWatch();
                string nowIso = DateTime.UtcNow.ToString("o");
                var s = sessions["jushuitan"];
                s.Status = "READY";
                s.LastVerifiedAt = nowIso;
                s.LastKeepaliveAt = nowIso;
                s.Note = "本机聚水潭会话有效，后续同步将在后台静默自动切仓并执行";
                ScheduleNextKeepalive(s);
                SaveState();
                win.HideSilently();
            } else if (!win.Visible) {
                StopJstLoginWatch();
            }
        } catch {
        } finally {
            jstLoginWatchBusy = false;
        }
    }

    /// <summary>魔方罗盘弹窗等待扫码/验证期间轮询登录态，一旦登录成功立即标记就绪并自动收起窗口。</summary>
    async Task PollCompassLoginCompletedAsync() {
        if (disposed || isExiting() || compassLoginWatchBusy || syncBusy || !compassAutoHidePending) return;
        LocalPlatformWindow win;
        if (!windows.TryGetValue("compass", out win) || win == null || win.IsDisposed) {
            StopCompassLoginWatch();
            return;
        }
        compassLoginWatchBusy = true;
        try {
            var probe = await ProbePlatformLoginAsync(win, "compass");
            if (probe.Ready) {
                StopCompassLoginWatch();
                string nowIso = DateTime.UtcNow.ToString("o");
                var s = sessions["compass"];
                s.Status = "READY";
                s.LastVerifiedAt = nowIso;
                s.LastKeepaliveAt = nowIso;
                s.Note = "本机魔方罗盘会话有效，后续更新后台静默执行";
                ScheduleNextKeepalive(s);
                SaveState();
                win.HideSilently();
            } else if (!win.Visible) {
                // 用户手动关闭了扫码窗口且尚未完成登录，停止前台监听
                StopCompassLoginWatch();
            }
        } catch {
        } finally {
            compassLoginWatchBusy = false;
        }
    }

    /// <summary>启动后台低频保活轮询（仅检查是否到达各平台的随机保活时间点）。</summary>
    public void StartKeepaliveScheduler() {
        if (disposed) return;
        if (!keepaliveTimer.Enabled) keepaliveTimer.Start();
    }

    public void ApplyTheme(bool dark) {
        foreach (var win in windows.Values) {
            if (win != null && !win.IsDisposed) win.ApplyTheme(dark);
        }
    }

    void LoadState() {
        foreach (string p in LocalSessionPolicy.Platforms) {
            sessions[p] = new LocalPlatformSession {
                Platform = p,
                Status = "UNCHECKED",
                KeepaliveEnabled = true,
                LastVerifiedAt = "",
                LastKeepaliveAt = "",
                NextKeepaliveAt = "",
                Note = "尚未核验本机会话"
            };
        }
        try {
            if (!File.Exists(stateFilePath)) return;
            var raw = json.DeserializeObject(File.ReadAllText(stateFilePath, Encoding.UTF8)) as Dictionary<string, object>;
            if (raw == null) return;
            foreach (string p in LocalSessionPolicy.Platforms) {
                object entryObj;
                if (!raw.TryGetValue(p, out entryObj)) continue;
                var d = entryObj as Dictionary<string, object>;
                if (d == null) continue;
                var s = sessions[p];
                string st = AssistantForm.S(d, "status");
                if (st == "READY" || st == "LOGIN_REQUIRED" || st == "UNCHECKED") s.Status = st;
                if (d.ContainsKey("keepaliveEnabled") && d["keepaliveEnabled"] is bool) s.KeepaliveEnabled = (bool)d["keepaliveEnabled"];
                s.LastVerifiedAt = AssistantForm.S(d, "lastVerifiedAt");
                s.LastKeepaliveAt = AssistantForm.S(d, "lastKeepaliveAt");
                s.NextKeepaliveAt = AssistantForm.S(d, "nextKeepaliveAt");
                s.Note = AssistantForm.S(d, "note");
                if (s.Status == "READY" && s.KeepaliveEnabled && String.IsNullOrEmpty(s.NextKeepaliveAt)) {
                    ScheduleNextKeepalive(s);
                }
            }
        } catch { }
    }

    void SaveState() {
        try {
            string dir = Path.GetDirectoryName(stateFilePath);
            if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            var map = new Dictionary<string, object>();
            foreach (var kv in sessions) {
                map[kv.Key] = SessionDto(kv.Value);
            }
            string temp = stateFilePath + ".tmp";
            File.WriteAllText(temp, json.Serialize(map), Encoding.UTF8);
            if (File.Exists(stateFilePath)) File.Replace(temp, stateFilePath, null);
            else File.Move(temp, stateFilePath);
        } catch { }
    }

    static Dictionary<string, object> SessionDto(LocalPlatformSession s) {
        return new Dictionary<string, object> {
            { "platform", s.Platform },
            { "status", s.Status },
            { "keepaliveEnabled", s.KeepaliveEnabled },
            { "lastVerifiedAt", s.LastVerifiedAt ?? "" },
            { "lastKeepaliveAt", s.LastKeepaliveAt ?? "" },
            { "nextKeepaliveAt", s.NextKeepaliveAt ?? "" },
            { "note", s.Note ?? "" }
        };
    }

    void ScheduleNextKeepalive(LocalPlatformSession s) {
        if (!s.KeepaliveEnabled || s.Status != "READY") {
            s.NextKeepaliveAt = "";
            return;
        }
        int minutes = LocalSessionPolicy.NextKeepaliveMinutes(rng);
        s.NextKeepaliveAt = DateTime.UtcNow.AddMinutes(minutes).ToString("o");
    }

    /// <summary>返回三大平台本机会话及保活状态总览。</summary>
    public object GetAllStatuses() {
        var result = new Dictionary<string, object>();
        foreach (var kv in sessions) {
            result[kv.Key] = SessionDto(kv.Value);
        }
        return new {
            profileMode = "LOCAL_WEBVIEW2",
            sessions = result
        };
    }

    async Task<LocalPlatformWindow> GetOrCreateWindowAsync(string platform) {
        LocalPlatformWindow win;
        if (windows.TryGetValue(platform, out win) && win != null && !win.IsDisposed) {
            await win.EnsureInitializedAsync();
            return win;
        }
        var env = await ensureEnv();
        win = new LocalPlatformWindow(env, platform, isDarkTheme());
        windows[platform] = win;
        await win.EnsureInitializedAsync();
        return win;
    }

    /// <summary>打开指定平台的本机原生 WebView2 登录/检查窗口。</summary>
    public async Task<object> OpenLoginWindowAsync(string platform) {
        var win = await GetOrCreateWindowAsync(platform);
        string tip = platform == "compass"
            ? "请在本机窗口完成唯品会魔方罗盘扫码登录，登录成功后窗口将自动收起，后续更新无需再弹窗。"
            : platform == "jushuitan"
                ? "请在本机窗口完成聚水潭 ERP 登录，登录成功后窗口将自动收起，后续切换仓库与导出会在后台静默执行。"
                : "请在本机窗口中完成 " + LocalSessionPolicy.DisplayName(platform) + " 登录或验证，登录态会自动持久保存在本机。";
        win.BringToForeground(tip);
        string cur = win.CurrentUrl;
        if (String.IsNullOrEmpty(cur) || cur == "about:blank" || !LocalSessionPolicy.IsAllowedPlatformUrl(platform, cur)) {
            await win.NavigateAndWaitAsync(LocalSessionPolicy.EntryUrl(platform), 30000);
        }
        if (platform == "compass") {
            var probe = await ProbePlatformLoginAsync(win, "compass");
            if (!probe.Ready) {
                StartCompassLoginWatch();
            } else {
                // 已登录状态下用户主动打开查看窗口，仅刷新会话状态而不强制自动关闭
                StopCompassLoginWatch();
                string nowIso = DateTime.UtcNow.ToString("o");
                var s = sessions["compass"];
                s.Status = "READY";
                s.LastVerifiedAt = nowIso;
                s.LastKeepaliveAt = nowIso;
                s.Note = probe.Note;
                ScheduleNextKeepalive(s);
                SaveState();
                win.SetHint("本机魔方罗盘已登录（可随时关闭本窗口，后续数据更新会在后台静默执行）");
            }
        } else if (platform == "jushuitan") {
            var probe = await ProbeJstSettledAsync(win, 3000);
            if (!probe.Ready) {
                StartJstLoginWatch();
            } else {
                // 已登录状态下用户主动点开窗口：刷新 READY 状态并自动收起或允许查看，这里先刷新状态并提示可关闭
                StopJstLoginWatch();
                string nowIso = DateTime.UtcNow.ToString("o");
                var s = sessions["jushuitan"];
                s.Status = "READY";
                s.LastVerifiedAt = nowIso;
                s.LastKeepaliveAt = nowIso;
                s.Note = probe.Note;
                ScheduleNextKeepalive(s);
                SaveState();
                win.SetHint("本机聚水潭已登录（可随时关闭本窗口，后续同步将自动隐藏并在后台静默切仓与导出）");
            }
        }
        return SessionDto(sessions[platform]);
    }

    /// <summary>开启或关闭指定平台的后台低频保活续期。</summary>
    public object ToggleKeepalive(string platform, bool enabled) {
        var s = sessions[platform];
        s.KeepaliveEnabled = enabled;
        if (enabled && s.Status == "READY") ScheduleNextKeepalive(s);
        else s.NextKeepaliveAt = "";
        SaveState();
        return SessionDto(s);
    }

    /// <summary>在本机持久 WebView2 中执行一次登录态检测与保活续期。</summary>
    public async Task<object> CheckAndKeepaliveAsync(string platform, bool silent) {
        var s = sessions[platform];
        var win = await GetOrCreateWindowAsync(platform);
        try {
            string entry = LocalSessionPolicy.EntryUrl(platform);
            string cur = win.CurrentUrl ?? "";
            bool compassAlreadyInside = platform == "compass" &&
                cur.IndexOf("compass.vip.com", StringComparison.OrdinalIgnoreCase) >= 0 &&
                cur.IndexOf("passport.vip.com", StringComparison.OrdinalIgnoreCase) < 0 &&
                cur.IndexOf("/login", StringComparison.OrdinalIgnoreCase) < 0;
            bool jstAlreadyInside = platform == "jushuitan" &&
                LocalSessionPolicy.IsAllowedPlatformUrl("jushuitan", cur) &&
                cur.IndexOf("/login", StringComparison.OrdinalIgnoreCase) < 0 &&
                cur.IndexOf("passport", StringComparison.OrdinalIgnoreCase) < 0 &&
                cur != "about:blank";
            if (compassAlreadyInside || jstAlreadyInside) {
                // 已停留在平台业务页时轻刷当前页保活，避免退回外层入口页
                await win.ReloadAndWaitAsync(25000);
            } else {
                await win.NavigateAndWaitAsync(entry, 25000);
            }
            var probe = platform == "compass"
                ? await ProbeCompassSettledAsync(win, 4000)
                : platform == "jushuitan"
                    ? await ProbeJstSettledAsync(win, 4000)
                    : await ProbePlatformLoginAsync(win, platform);
            string nowIso = DateTime.UtcNow.ToString("o");
            if (probe.Ready) {
                s.Status = "READY";
                s.LastVerifiedAt = nowIso;
                s.LastKeepaliveAt = nowIso;
                s.Note = probe.Note;
                ScheduleNextKeepalive(s);
                if (platform == "compass" && compassAutoHidePending) {
                    StopCompassLoginWatch();
                    win.HideSilently();
                } else if (platform == "jushuitan" && (jstAutoHidePending || silent)) {
                    StopJstLoginWatch();
                    win.HideSilently();
                }
            } else {
                s.Status = "LOGIN_REQUIRED";
                s.NextKeepaliveAt = "";
                s.Note = probe.Note;
            }
            SaveState();
            return SessionDto(s);
        } catch (Exception ex) {
            s.Note = "本机会话检测未完成：" + ex.Message;
            SaveState();
            return SessionDto(s);
        }
    }

    sealed class LoginProbeResult {
        public bool Ready;
        public bool VerificationRequired;
        public string Note;
    }

    async Task<LoginProbeResult> ProbePlatformLoginAsync(LocalPlatformWindow win, string platform) {
        string url = (win.CurrentUrl ?? "").ToLowerInvariant();
        if (platform == "jushuitan") {
            var hits = await win.EvalInAllFramesAsync(@"(() => {
                const href = location.href || '';
                const host = (location.hostname || '').toLowerCase();
                const text = (document.body && document.body.innerText ? document.body.innerText : '').replace(/\s+/g, '');
                const isLogin = /login|passport|signin/i.test(href) ||
                    (text.includes('密码登录') && (text.includes('扫码登录') || text.includes('忘记密码')));
                const isErpHost = host === 'erp321.com' || host.endsWith('.erp321.com') || host === 'jushuitan.com' || host.endsWith('.jushuitan.com');
                const hasErp = isErpHost && !isLogin && (
                    text.includes('聚水潭首页') ||
                    text.includes('商品库存') ||
                    text.includes('实际库存数') ||
                    text.includes('序缇') ||
                    text.includes('序堤') ||
                    (text.includes('订单') && text.includes('商品') && text.includes('仓库'))
                );
                return JSON.stringify({ isLogin, hasErp, href });
            })()");
            bool anyLogin = false;
            bool anyErp = false;
            foreach (var hit in hits) {
                var d = ParseEvalJson(hit.RawJson);
                if (d == null) continue;
                if (Object.Equals(d.ContainsKey("isLogin") ? d["isLogin"] : false, true)) anyLogin = true;
                if (Object.Equals(d.ContainsKey("hasErp") ? d["hasErp"] : false, true)) anyErp = true;
            }
            if (anyErp && !anyLogin) {
                return new LoginProbeResult { Ready = true, Note = "本机聚水潭会话有效，后续同步后台静默执行" };
            }
            return new LoginProbeResult { Ready = false, Note = "请在桌面端本机聚水潭窗口完成登录" };
        }

        if (platform == "compass") {
            if (url.Contains("passport.vip.com") || url.Contains("/login") || url.Contains("/newlogin")) {
                return new LoginProbeResult { Ready = false, Note = "请在桌面端本机罗盘窗口扫码登录" };
            }
            string raw = await win.EvalAsync(@"(() => {
                const text = (document.body && document.body.innerText ? document.body.innerText : '').replace(/\s+/g, '');
                const challenge = /请完成(?:安全)?验证|完成安全验证|滑动.{0,12}验证|拖动.{0,20}(?:拼图|滑块)|人机验证|机器人验证/.test(text);
                const iframes = Array.from(document.querySelectorAll('iframe'));
                const loginIframe = iframes.some((f) => {
                    const src = (f.getAttribute('src') || f.src || '').toLowerCase();
                    if (!/passport\.vip\.com|\/login|\/newlogin/.test(src)) return false;
                    const cs = window.getComputedStyle(f);
                    return cs && cs.display !== 'none' && cs.visibility !== 'hidden';
                });
                const loginPage = loginIframe || /passport\.vip\.com|\/login|\/newlogin/i.test(location.href) || (text.includes('扫码登录') && (text.includes('账号登录') || text.includes('唯品会') || text.includes('二维码')));
                const ok = !challenge && !loginPage && (/vis\.vip\.com|compass\.vip\.com/i.test(location.hostname)) && text.length > 30;
                return JSON.stringify({ challenge, loginPage, ok });
            })()");
            var d = ParseEvalJson(raw);
            bool challenge = d != null && Object.Equals(d.ContainsKey("challenge") ? d["challenge"] : false, true);
            bool ok = d != null && Object.Equals(d.ContainsKey("ok") ? d["ok"] : false, true);
            if (challenge) {
                return new LoginProbeResult { Ready = false, VerificationRequired = true, Note = "罗盘触发安全验证，请在本机窗口完成验证" };
            }
            if (ok) {
                return new LoginProbeResult { Ready = true, Note = "本机魔方罗盘会话有效，后续更新后台静默执行" };
            }
            return new LoginProbeResult { Ready = false, Note = "请在桌面端本机罗盘窗口扫码登录" };
        }

        // competitor (唯品会前台)
        if (url.Contains("passport.vip.com")) {
            return new LoginProbeResult { Ready = false, Note = "请在本机唯品会窗口完成登录后继续采集" };
        }
        return new LoginProbeResult { Ready = true, Note = "本机唯品会持久化会话正常，已开启后台低频保活" };
    }

    Dictionary<string, object> ParseEvalJson(string raw) {
        if (String.IsNullOrWhiteSpace(raw) || raw == "null") return null;
        try {
            object first = json.DeserializeObject(raw);
            string inner = first as string;
            if (!String.IsNullOrEmpty(inner)) {
                return json.DeserializeObject(inner) as Dictionary<string, object>;
            }
            return first as Dictionary<string, object>;
        } catch {
            return null;
        }
    }

    /// <summary>后台低频定时保活主循环（不抢焦点、不在同步进行时干扰）。</summary>
    async Task RunDueKeepalivesAsync() {
        if (disposed || keepaliveBusy || syncBusy || isExiting()) return;
        DateTime now = DateTime.UtcNow;
        var duePlatforms = new List<string>();
        foreach (var kv in sessions) {
            var s = kv.Value;
            if (!s.KeepaliveEnabled || s.Status != "READY") continue;
            DateTime nextAt;
            if (String.IsNullOrEmpty(s.NextKeepaliveAt) || !DateTime.TryParse(s.NextKeepaliveAt, null, System.Globalization.DateTimeStyles.RoundtripKind, out nextAt) || nextAt <= now) {
                duePlatforms.Add(s.Platform);
            }
        }
        if (duePlatforms.Count == 0) return;

        keepaliveBusy = true;
        try {
            foreach (string platform in duePlatforms) {
                if (disposed || syncBusy || isExiting()) break;
                // 若该平台窗口当前正显示在前台供用户操作，跳过本次静默刷新以免打断用户
                LocalPlatformWindow existing;
                if (windows.TryGetValue(platform, out existing) && existing != null && !existing.IsDisposed && existing.Visible) {
                    ScheduleNextKeepalive(sessions[platform]);
                    SaveState();
                    continue;
                }
                await CheckAndKeepaliveAsync(platform, true);
                await Task.Delay(2500);
            }
        } catch {
        } finally {
            keepaliveBusy = false;
        }
    }

    /// <summary>等待聚水潭 ERP 短暂的跳转或 SPA 渲染稳定后再判定登录状态，避免已登录会话误弹窗。</summary>
    async Task<LoginProbeResult> ProbeJstSettledAsync(LocalPlatformWindow win, int maxWaitMs) {
        var sw = Stopwatch.StartNew();
        LoginProbeResult last = await ProbePlatformLoginAsync(win, "jushuitan");
        while (!last.Ready && sw.ElapsedMilliseconds < maxWaitMs) {
            await Task.Delay(350);
            last = await ProbePlatformLoginAsync(win, "jushuitan");
        }
        return last;
    }

    sealed class JstSearchWaitResult {
        public int RowCount;
        public string ErrorText;
        public bool ObservedChange;
        public int NetHttpError;
    }

    sealed class JstBatchItem {
        public List<string> Codes;
        public int SplitDepth;
        public string GroupLabel;
        public int RetryCount;
    }

    sealed class JstSearchAttemptResult {
        public bool Ok;
        public bool Truncated;
        public int ActualLen;
        public int ExpectedLen;
        public string Note;
        public int RowCount;
        public string ErrorText;
        public int HttpErrorStatus;
        public int HttpErrorCount;
    }

    /// <summary>按最大款数与最大逗号拼接字符数切分款号批次，避免超过输入框或后端查询上限。</summary>
    static List<JstBatchItem> SplitCodesIntoBatches(List<string> codes, int maxCount, int maxChars, int splitDepth, string groupLabel = "") {
        var result = new List<JstBatchItem>();
        if (codes == null || codes.Count == 0) return result;
        int safeCount = Math.Max(1, maxCount);
        int safeChars = Math.Max(1, maxChars);
        var cur = new List<string>();
        int curLen = 0;
        foreach (string code in codes) {
            if (String.IsNullOrEmpty(code)) continue;
            int addLen = code.Length + (cur.Count > 0 ? 1 : 0);
            if (cur.Count > 0 && (cur.Count >= safeCount || curLen + addLen > safeChars)) {
                result.Add(new JstBatchItem { Codes = cur, SplitDepth = splitDepth, GroupLabel = groupLabel, RetryCount = 0 });
                cur = new List<string>();
                curLen = 0;
                addLen = code.Length;
            }
            cur.Add(code);
            curLen += addLen;
        }
        if (cur.Count > 0) result.Add(new JstBatchItem { Codes = cur, SplitDepth = splitDepth, GroupLabel = groupLabel, RetryCount = 0 });
        return result;
    }

    /// <summary>从指定区间均匀抽样代表款号，用于大批量返回 0 条时的真零校验探针。</summary>
    static List<string> SampleProbeCodes(List<string> codes, int maxCount, int startIndex, int endIndexExclusive) {
        var sampled = new List<string>();
        int lo = Math.Max(0, startIndex);
        int hi = Math.Min(codes.Count, endIndexExclusive);
        int span = hi - lo;
        if (span <= 0 || maxCount <= 0) return sampled;
        if (span <= maxCount) {
            for (int i = lo; i < hi; i++) sampled.Add(codes[i]);
            return sampled;
        }
        for (int k = 0; k < maxCount; k++) {
            int pos = lo + (int)((long)k * (span - 1) / Math.Max(1, maxCount - 1));
            sampled.Add(codes[pos]);
        }
        return sampled;
    }

    /// <summary>等待指定库存 Frame 的查询加载完成，严格依据在途 XHR/fetch 请求计数与加载动画判定，彻底避免跨境延迟下提前误读 0 条。</summary>
    async Task<JstSearchWaitResult> WaitJstLoadingDoneAsync(LocalPlatformWindow win, CoreWebView2Frame invFrame, int maxWaitMs, int beforeCount, int maxExpected, string beforeFirstRow = "") {
        var sw = Stopwatch.StartNew();
        int lastCount = beforeCount;
        bool sawSpin = false;
        bool sawNetwork = false;
        bool countChanged = false;
        bool rowChanged = false;
        string errorText = "";
        int netHttpError = 0;
        bool expectChange = beforeCount >= 0 || !String.IsNullOrEmpty(beforeFirstRow);
        bool beforeWasEmpty = beforeCount == 0 && String.IsNullOrEmpty(beforeFirstRow);
        await Task.Delay(320);
        while (sw.ElapsedMilliseconds < maxWaitMs) {
            string raw = await win.EvalInFrameAsync(invFrame, BuildJstLoadingStateScript());
            var d = ParseEvalJson(raw);
            bool spinning = d != null && Object.Equals(d.ContainsKey("spinning") ? d["spinning"] : false, true);
            int searchPending = 0;
            int reqObserved = 0;
            long idleMs = 0;
            if (d != null) {
                if (d.ContainsKey("searchPending") && d["searchPending"] != null) {
                    try { searchPending = Convert.ToInt32(d["searchPending"]); } catch { }
                }
                if (d.ContainsKey("reqObserved") && d["reqObserved"] != null) {
                    try { reqObserved = Convert.ToInt32(d["reqObserved"]); } catch { }
                }
                if (d.ContainsKey("idleMs") && d["idleMs"] != null) {
                    try { idleMs = Convert.ToInt64(d["idleMs"]); } catch { }
                }
                if (d.ContainsKey("netHttpError") && d["netHttpError"] != null) {
                    try {
                        int nErr = Convert.ToInt32(d["netHttpError"]);
                        if (nErr >= 400 && netHttpError == 0) netHttpError = nErr;
                    } catch { }
                }
                string errNow = AssistantForm.S(d, "errorText");
                if (!String.IsNullOrEmpty(errNow) && String.IsNullOrEmpty(errorText)) {
                    errorText = errNow;
                }
            }
            if (spinning) sawSpin = true;
            if (reqObserved > 0) sawNetwork = true;
            if (d != null && d.ContainsKey("count") && d["count"] != null) {
                try {
                    int c = Convert.ToInt32(d["count"]);
                    if (c >= 0) {
                        if (beforeCount >= 0 && c != beforeCount) countChanged = true;
                        lastCount = c;
                    }
                } catch { }
            }
            string firstRow = d != null ? AssistantForm.S(d, "firstRow") : "";
            if (!String.IsNullOrEmpty(beforeFirstRow) && !String.IsNullOrEmpty(firstRow) && firstRow != beforeFirstRow) {
                rowChanged = true;
            }

            // 硬规则 1：只要存在可见 loading 或本次搜索发起的在途 XHR/fetch 未结束，绝不退出
            if (spinning || searchPending > 0) {
                await Task.Delay(250);
                continue;
            }

            // 硬规则 2：已观测到搜索请求且全部完成，按命中条数快速稳态收口（0 条额外拉长静默复核）
            if (reqObserved > 0) {
                long requiredIdle = lastCount == 0 ? 1800 : 750;
                if (idleMs >= requiredIdle) {
                    int stableCount = lastCount;
                    int confirmRounds = lastCount == 0 ? 2 : 1;
                    int confirmDelay = lastCount == 0 ? 400 : 300;
                    bool restarted = false;
                    for (int check = 0; check < confirmRounds; check++) {
                        await Task.Delay(confirmDelay);
                        string raw2 = await win.EvalInFrameAsync(invFrame, BuildJstLoadingStateScript());
                        var d2 = ParseEvalJson(raw2);
                        bool spinning2 = d2 != null && Object.Equals(d2.ContainsKey("spinning") ? d2["spinning"] : false, true);
                        int pending2 = 0;
                        int reqObs2 = reqObserved;
                        int c2 = stableCount;
                        if (d2 != null) {
                            if (d2.ContainsKey("searchPending") && d2["searchPending"] != null) {
                                try { pending2 = Convert.ToInt32(d2["searchPending"]); } catch { }
                            }
                            if (d2.ContainsKey("reqObserved") && d2["reqObserved"] != null) {
                                try { reqObs2 = Convert.ToInt32(d2["reqObserved"]); } catch { }
                            }
                            if (d2.ContainsKey("netHttpError") && d2["netHttpError"] != null) {
                                try {
                                    int nErr2 = Convert.ToInt32(d2["netHttpError"]);
                                    if (nErr2 >= 400 && netHttpError == 0) netHttpError = nErr2;
                                } catch { }
                            }
                            string errNow2 = AssistantForm.S(d2, "errorText");
                            if (!String.IsNullOrEmpty(errNow2) && String.IsNullOrEmpty(errorText)) {
                                errorText = errNow2;
                            }
                            if (d2.ContainsKey("count") && d2["count"] != null) {
                                try {
                                    int parsed = Convert.ToInt32(d2["count"]);
                                    if (parsed >= 0) c2 = parsed;
                                } catch { }
                            }
                        }
                        if (spinning2 || pending2 > 0 || reqObs2 != reqObserved || c2 != stableCount) {
                            lastCount = c2;
                            if (beforeCount >= 0 && c2 != beforeCount) countChanged = true;
                            if (spinning2) sawSpin = true;
                            if (reqObs2 > 0) sawNetwork = true;
                            restarted = true;
                            break;
                        }
                    }
                    if (!restarted) {
                        return new JstSearchWaitResult {
                            RowCount = stableCount,
                            ErrorText = errorText,
                            ObservedChange = true,
                            NetHttpError = netHttpError
                        };
                    }
                }
                await Task.Delay(250);
                continue;
            }

            // 硬规则 3：未观测到网络请求的兜底路径（例如本地缓存或重置未触发 XHR）
            if (sawSpin || countChanged || rowChanged) {
                if (lastCount == 0 && sw.ElapsedMilliseconds < 3500) {
                    await Task.Delay(250);
                    continue;
                }
                int stableCount = lastCount;
                int confirmDelay = lastCount == 0 ? 400 : 320;
                bool restartedSpin = false;
                for (int check = 0; check < 2; check++) {
                    await Task.Delay(confirmDelay);
                    string raw2 = await win.EvalInFrameAsync(invFrame, BuildJstLoadingStateScript());
                    var d2 = ParseEvalJson(raw2);
                    bool spinning2 = d2 != null && Object.Equals(d2.ContainsKey("spinning") ? d2["spinning"] : false, true);
                    int pending2 = 0;
                    int reqObs2 = 0;
                    int c2 = stableCount;
                    if (d2 != null) {
                        if (d2.ContainsKey("searchPending") && d2["searchPending"] != null) {
                            try { pending2 = Convert.ToInt32(d2["searchPending"]); } catch { }
                        }
                        if (d2.ContainsKey("reqObserved") && d2["reqObserved"] != null) {
                            try { reqObs2 = Convert.ToInt32(d2["reqObserved"]); } catch { }
                        }
                        if (d2.ContainsKey("netHttpError") && d2["netHttpError"] != null) {
                            try {
                                int nErr2 = Convert.ToInt32(d2["netHttpError"]);
                                if (nErr2 >= 400 && netHttpError == 0) netHttpError = nErr2;
                            } catch { }
                        }
                        string errNow2 = AssistantForm.S(d2, "errorText");
                        if (!String.IsNullOrEmpty(errNow2) && String.IsNullOrEmpty(errorText)) {
                            errorText = errNow2;
                        }
                        if (d2.ContainsKey("count") && d2["count"] != null) {
                            try {
                                int parsed = Convert.ToInt32(d2["count"]);
                                if (parsed >= 0) c2 = parsed;
                            } catch { }
                        }
                    }
                    if (spinning2 || pending2 > 0 || reqObs2 > 0 || c2 != stableCount) {
                        lastCount = c2;
                        if (beforeCount >= 0 && c2 != beforeCount) countChanged = true;
                        sawSpin = true;
                        if (reqObs2 > 0) sawNetwork = true;
                        restartedSpin = true;
                        break;
                    }
                }
                if (!restartedSpin) {
                    return new JstSearchWaitResult {
                        RowCount = stableCount,
                        ErrorText = errorText,
                        ObservedChange = true,
                        NetHttpError = netHttpError
                    };
                }
            } else {
                // 已有非空结果且尚未看到变化时保持 8s~10.5s 宽限期，前次为空表时缩短至 3.5s~5s
                int settleFloor = beforeWasEmpty ? 3500 : (expectChange ? 8000 : 2800);
                int settleCeil = beforeWasEmpty ? 5000 : (expectChange ? 10500 : 4800);
                if (sw.ElapsedMilliseconds >= settleFloor) {
                    if ((lastCount >= 0 && lastCount <= maxExpected) || sw.ElapsedMilliseconds >= settleCeil) {
                        return new JstSearchWaitResult {
                            RowCount = lastCount,
                            ErrorText = errorText,
                            ObservedChange = false,
                            NetHttpError = netHttpError
                        };
                    }
                }
            }
            await Task.Delay(250);
        }
        return new JstSearchWaitResult {
            RowCount = lastCount,
            ErrorText = errorText,
            ObservedChange = sawSpin || sawNetwork || countChanged || rowChanged,
            NetHttpError = netHttpError
        };
    }

    /// <summary>执行单次聚水潭款号填写、截断校验、搜索触发、报错提示与 HTTP 异常监测。</summary>
    async Task<JstSearchAttemptResult> ExecuteJstSearchOnceAsync(LocalPlatformWindow win, CoreWebView2Frame invFrame, string queryText, int maxExpectedRows) {
        await win.EvalInFrameAsync(invFrame, BuildJstCleanupOverlaysScript());
        string fillRaw = await win.EvalInFrameAsync(invFrame, BuildJstFillStyleCodesScript(queryText));
        var fillRes = ParseEvalJson(fillRaw);
        if (fillRes == null || !Object.Equals(fillRes.ContainsKey("ok") ? fillRes["ok"] : false, true)) {
            return new JstSearchAttemptResult {
                Ok = false,
                ExpectedLen = queryText.Length,
                Note = fillRes != null ? AssistantForm.S(fillRes, "note") : "未能定位聚水潭「商品库存」款式编码输入框",
                RowCount = -1
            };
        }
        int beforeCount = -1;
        if (fillRes.ContainsKey("beforeCount") && fillRes["beforeCount"] != null) {
            try { beforeCount = Convert.ToInt32(fillRes["beforeCount"]); } catch { }
        }
        string beforeFirstRow = AssistantForm.S(fillRes, "beforeFirstRow");
        await Task.Delay(queryText.Length > 4000 ? 320 : 220);

        int httpErrStatus = 0;
        int httpErrCount = 0;
        bool watchActive = false;
        try {
            win.BeginSearchHttpErrorWatch();
            watchActive = true;
            string clickRaw = await win.EvalInFrameAsync(invFrame, BuildJstVerifyAndClickSearchScript(queryText));
            var clickRes = ParseEvalJson(clickRaw);
            if (clickRes == null || !Object.Equals(clickRes.ContainsKey("ok") ? clickRes["ok"] : false, true)) {
                httpErrStatus = win.EndSearchHttpErrorWatch(out httpErrCount);
                watchActive = false;
                bool isTruncated = clickRes != null && Object.Equals(clickRes.ContainsKey("truncated") ? clickRes["truncated"] : false, true);
                int actualLen = 0;
                if (clickRes != null && clickRes.ContainsKey("actualLen") && clickRes["actualLen"] != null) {
                    try { actualLen = Convert.ToInt32(clickRes["actualLen"]); } catch { }
                }
                return new JstSearchAttemptResult {
                    Ok = false,
                    Truncated = isTruncated,
                    ActualLen = actualLen,
                    ExpectedLen = queryText.Length,
                    Note = clickRes != null ? AssistantForm.S(clickRes, "note") : "未能触发聚水潭「商品库存」搜索按钮",
                    RowCount = -1,
                    HttpErrorStatus = httpErrStatus,
                    HttpErrorCount = httpErrCount
                };
            }

            var waitRes = await WaitJstLoadingDoneAsync(win, invFrame, 45000, beforeCount, maxExpectedRows, beforeFirstRow);
            httpErrStatus = win.EndSearchHttpErrorWatch(out httpErrCount);
            watchActive = false;
            if (httpErrStatus == 0 && waitRes.NetHttpError >= 400) {
                httpErrStatus = waitRes.NetHttpError;
            }
            return new JstSearchAttemptResult {
                Ok = true,
                ExpectedLen = queryText.Length,
                ActualLen = queryText.Length,
                RowCount = waitRes.RowCount,
                ErrorText = waitRes.ErrorText ?? "",
                HttpErrorStatus = httpErrStatus,
                HttpErrorCount = httpErrCount
            };
        } finally {
            if (watchActive) {
                int ignoredCount;
                win.EndSearchHttpErrorWatch(out ignoredCount);
            }
        }
    }

    /// <summary>
    /// 聚水潭本机 WebView2 跨 Frame 极速静默自动导出：
    /// 1. 后台核验登录态；仅未登录时弹出窗口并挂载自动收起监听；已登录立即隐藏窗口全程静默执行；
    /// 2. 通过 CoreWebView2Frame 原生穿透跨域 iframe，极速关闭新手气泡、打开「商品库存」、自动点击左侧货主仓储切换「序缇杭州总仓」；
    /// 3. 仅在存在残留筛选条件时重置，按款号组直打目标库存 Frame 切换「精确匹配」搜索并触发「导出 → 导出库存」，静默回传文件。
    /// </summary>
    public async Task<object> RunLocalJushuitanExportAsync(string company, string warehouse, object[] rawGroups, Action<string, int, int> onProgress = null) {
        if (syncBusy) throw new InvalidOperationException("另一项本机同步任务正在运行，请等待完成后重试");
        syncBusy = true;
        Action<string, int, int> emit = (st, pct, expCnt) => {
            if (onProgress != null) {
                try { onProgress(st, pct, expCnt); } catch { }
            }
        };
        try {
            var groups = new List<List<string>>();
            foreach (object gObj in rawGroups) {
                var arr = gObj as object[];
                if (arr == null || arr.Length == 0) continue;
                var list = new List<string>();
                foreach (object item in arr) {
                    string code = Convert.ToString(item ?? "").Trim();
                    if (code.Length > 0) list.Add(code);
                }
                if (list.Count > 0) groups.Add(list);
            }
            if (groups.Count == 0) throw new InvalidOperationException("网站尚无可查询的商品款号");

            emit("核验本机聚水潭登录态", 10, 0);
            var win = await GetOrCreateWindowAsync("jushuitan");
            string cur = win.CurrentUrl;
            if (String.IsNullOrEmpty(cur) || cur == "about:blank" || !LocalSessionPolicy.IsAllowedPlatformUrl("jushuitan", cur)) {
                await win.NavigateAndWaitAsync(LocalSessionPolicy.EntryUrl("jushuitan"), 30000);
            }

            var probe = await ProbeJstSettledAsync(win, 3000);
            if (!probe.Ready) {
                sessions["jushuitan"].Status = "LOGIN_REQUIRED";
                sessions["jushuitan"].Note = probe.Note;
                SaveState();
                win.BringToForeground("请先完成聚水潭登录，登录成功后窗口将自动隐藏并在后台静默切换「" + warehouse + "」完成同步。");
                StartJstLoginWatch();
                return new { status = "LOGIN_REQUIRED", note = "请先在弹出的本机聚水潭窗口完成登录，完成后窗口会自动隐藏并静默继续同步" };
            }

            // 已确认登录：立刻隐藏聚水潭面板，后续跨 Frame 切仓、进商品库存与导出全程后台静默执行
            StopJstLoginWatch();
            win.HideSilently();

            emit("打开「商品库存」并切换「" + warehouse + "」", 20, 0);
            // 跨 Frame 极速状态机：每轮并发扫描主文档 + 全部跨域子 Frame，精准命中即刻推进
            var clickedNavKeys = new HashSet<string>(StringComparer.Ordinal);
            CoreWebView2Frame invFrame = null;
            bool invHasResidualFilters = false;
            bool readyToExport = false;
            string prepFailStatus = "NEEDS_USER";
            string prepNote = "后台未能自动进入聚水潭「商品库存」并确认「" + warehouse + "」，请稍后重试";
            string inspectScript = BuildJstFrameInspectScript(company, warehouse);

            for (int attempt = 0; attempt < 28; attempt++) {
                var hits = await win.EvalInAllFramesAsync(inspectScript);
                bool anyLogin = false;
                bool anyCompany = false;
                bool anyWarehouseConfirmed = false;
                bool invFound = false;
                CoreWebView2Frame foundInvFrame = null;
                bool foundResidual = false;

                CoreWebView2Frame tourFrame = null;
                CoreWebView2Frame pickerItemFrame = null;
                bool pickerAmbiguous = false;
                CoreWebView2Frame companyTriggerFrame = null;
                CoreWebView2Frame topTabFrame = null;
                CoreWebView2Frame entryFrame = null;
                CoreWebView2Frame goodsMenuFrame = null;
                bool hasTourFrame = false;
                bool hasPickerFrame = false;
                bool hasTriggerFrame = false;
                bool hasTopTab = false;
                bool hasEntry = false;
                bool hasGoodsMenu = false;

                foreach (var hit in hits) {
                    var d = ParseEvalJson(hit.RawJson);
                    if (d == null) continue;
                    Func<string, bool> B = (k) => Object.Equals(d.ContainsKey(k) ? d[k] : false, true);
                    if (B("isLogin")) anyLogin = true;
                    if (B("hasCompany")) anyCompany = true;
                    if (B("hasWarehouseConfirmed")) anyWarehouseConfirmed = true;
                    if (B("isInventoryReady") && !invFound) {
                        invFound = true;
                        foundInvFrame = hit.Frame;
                        foundResidual = B("hasResidualFilters");
                    }
                    if (B("hasTour") && !hasTourFrame) { hasTourFrame = true; tourFrame = hit.Frame; }
                    if (B("pickerAmbiguous")) pickerAmbiguous = true;
                    if (B("hasWarehousePickerItem") && !hasPickerFrame) { hasPickerFrame = true; pickerItemFrame = hit.Frame; }
                    if (B("hasLeftCompanyTrigger") && !hasTriggerFrame) { hasTriggerFrame = true; companyTriggerFrame = hit.Frame; }
                    if (B("hasTopInventoryTab") && !hasTopTab) { hasTopTab = true; topTabFrame = hit.Frame; }
                    if (B("hasInventoryEntry") && !hasEntry) { hasEntry = true; entryFrame = hit.Frame; }
                    if (B("hasGoodsMenu") && !hasGoodsMenu) { hasGoodsMenu = true; goodsMenuFrame = hit.Frame; }
                }

                if (anyLogin && !anyCompany && !invFound) {
                    prepFailStatus = "LOGIN_REQUIRED";
                    prepNote = "本机聚水潭登录态已失效，请重新登录后自动继续同步";
                    break;
                }

                if (hasTourFrame) {
                    await win.EvalInFrameAsync(tourFrame, BuildJstFrameActionScript("dismiss_tour", company, warehouse));
                    await Task.Delay(250);
                    continue;
                }

                // 1) 若已定位到「商品库存」且当前仓库已确认为目标仓，立即开始导出（零多余等待）
                if (invFound && anyWarehouseConfirmed) {
                    invFrame = foundInvFrame;
                    invHasResidualFilters = foundResidual;
                    readyToExport = true;
                    break;
                }

                // 2) 优先完成自动切仓：如果货主选择浮层已展开且含目标仓库，立刻点击切换
                if (hasPickerFrame) {
                    await win.EvalInFrameAsync(pickerItemFrame, BuildJstFrameActionScript("click_warehouse_item", company, warehouse));
                    await Task.Delay(750);
                    continue;
                }
                if (pickerAmbiguous) {
                    prepFailStatus = "NEEDS_USER";
                    prepNote = "聚水潭货主仓储列表中「" + warehouse + "」选项不唯一，请检查仓库配置";
                    break;
                }

                // 3) 尚未打开「商品库存」页：按 顶部Tab -> 首页/菜单入口 -> 左侧商品菜单 顺序点击
                if (!invFound) {
                    if (hasTopTab && !clickedNavKeys.Contains("top_tab")) {
                        clickedNavKeys.Add("top_tab");
                        await win.EvalInFrameAsync(topTabFrame, BuildJstFrameActionScript("click_top_tab", company, warehouse));
                        await Task.Delay(450);
                        continue;
                    }
                    if (hasEntry && !clickedNavKeys.Contains("entry")) {
                        clickedNavKeys.Add("entry");
                        await win.EvalInFrameAsync(entryFrame, BuildJstFrameActionScript("click_entry", company, warehouse));
                        await Task.Delay(450);
                        continue;
                    }
                    if (hasGoodsMenu && !clickedNavKeys.Contains("goods_menu")) {
                        clickedNavKeys.Add("goods_menu");
                        await win.EvalInFrameAsync(goodsMenuFrame, BuildJstFrameActionScript("click_goods_menu", company, warehouse));
                        await Task.Delay(400);
                        continue;
                    }
                    // 若第 8 轮仍未进入库存页，允许重新点击一次顶部 Tab 兜底
                    if (attempt == 8 && hasTopTab) {
                        await win.EvalInFrameAsync(topTabFrame, BuildJstFrameActionScript("click_top_tab", company, warehouse));
                    }
                    await Task.Delay(400);
                    continue;
                }

                // 4) 已进入「商品库存」但尚未切换到目标仓库：自动点击左侧竖排货主仓储入口展开选择器
                if (!anyWarehouseConfirmed && hasTriggerFrame) {
                    await win.EvalInFrameAsync(companyTriggerFrame, BuildJstFrameActionScript("click_company_trigger", company, warehouse));
                    await Task.Delay(350);
                    continue;
                }

                await Task.Delay(400);
            }

            if (!readyToExport) {
                if (prepFailStatus == "LOGIN_REQUIRED") {
                    sessions["jushuitan"].Status = "LOGIN_REQUIRED";
                    sessions["jushuitan"].Note = prepNote;
                    SaveState();
                    win.BringToForeground(prepNote);
                    StartJstLoginWatch();
                    return new { status = "LOGIN_REQUIRED", note = prepNote };
                }
                win.HideSilently();
                return new { status = "NEEDS_USER", note = prepNote };
            }

            // 仅在检测到存在旧筛选条件残留时才重置一次，避免白等整仓 99000+ 条记录重刷
            if (invHasResidualFilters) {
                emit("清理历史筛选条件", 28, 0);
                string resetRaw = await win.EvalInFrameAsync(invFrame, BuildJstResetScript());
                var resetRes = ParseEvalJson(resetRaw);
                if (resetRes != null && Object.Equals(resetRes.ContainsKey("clicked") ? resetRes["clicked"] : false, true)) {
                    await WaitJstLoadingDoneAsync(win, invFrame, 20000, -1, 200000);
                }
            }

            // 幂等安装无侵入在途 XHR/fetch 请求计数监听器（仅统计在途与状态码，绝不读取请求头/Cookie/内容）
            await win.EvalInFrameAsync(invFrame, BuildJstInstallNetMonitorScript());

            // 对齐聚水潭官方「精」精确查找上限（最多 5000 个），默认按 4500 款 / 60000 字符直出两批（标准款号 + 连字符款号）
            int activeMaxCount = 4500;
            int activeMaxChars = 60000;
            try {
                string capRaw = await win.EvalInFrameAsync(invFrame, BuildJstInspectInputCapacityScript());
                var capRes = ParseEvalJson(capRaw);
                if (capRes != null && Object.Equals(capRes.ContainsKey("ok") ? capRes["ok"] : false, true)) {
                    int declaredMaxCount = 0;
                    int declaredMaxLen = 0;
                    if (capRes.ContainsKey("maxCount") && capRes["maxCount"] != null) {
                        try { declaredMaxCount = Convert.ToInt32(capRes["maxCount"]); } catch { }
                    }
                    if (capRes.ContainsKey("maxLength") && capRes["maxLength"] != null) {
                        try { declaredMaxLen = Convert.ToInt32(capRes["maxLength"]); } catch { }
                    }
                    if (declaredMaxCount > 0) {
                        activeMaxCount = Math.Min(activeMaxCount, Math.Max(20, declaredMaxCount));
                    }
                    if (declaredMaxLen > 0) {
                        activeMaxChars = Math.Min(activeMaxChars, Math.Max(200, (int)(declaredMaxLen * 0.9)));
                    }
                }
            } catch { }
            int initialBatchLimit = activeMaxCount;

            var queue = new LinkedList<JstBatchItem>();
            int totalRequestedStyles = 0;
            for (int gIdx = 0; gIdx < groups.Count; gIdx++) {
                var grp = groups[gIdx];
                string gLabel = groups.Count == 2
                    ? (gIdx == 0 ? "标准款号" : "连字符款号")
                    : ("第" + (gIdx + 1) + "组");
                totalRequestedStyles += grp.Count;
                var initialBatches = SplitCodesIntoBatches(grp, activeMaxCount, activeMaxChars, 0, gLabel);
                foreach (var bi in initialBatches) {
                    queue.AddLast(bi);
                }
            }

            // 动态队列执行：常规 2 批直出 2 张表合并；仅在物理截断、重试仍报错或探针实锤假 0 时才局部二分兜底
            var exportedFiles = new List<object>();
            int totalExportedRows = 0;
            int processedStyles = 0;
            int executedBatches = 0;
            int exportedBatchCount = 0;
            int emptyConfirmedBatches = 0;
            int splitEvents = 0;
            int consecutiveLimitErrors = 0;
            int maxPctReached = 32;
            const int MaxSplitEvents = 48;
            const int MaxTotalExports = 90;
            const int ProbeMinBatchSize = 40;
            string cleanupScript = BuildJstCleanupOverlaysScript();

            while (queue.Count > 0) {
                var item = queue.First.Value;
                queue.RemoveFirst();
                var batchCodes = item.Codes;
                if (batchCodes == null || batchCodes.Count == 0) continue;

                string queryText = String.Join(",", batchCodes.ToArray());
                // 若此前已因物理截断或连续超限报错收紧批量上限，出队时先按最新阈值前置重切再查
                if (batchCodes.Count > 1 && (batchCodes.Count > activeMaxCount || queryText.Length > activeMaxChars)) {
                    var reSplit = SplitCodesIntoBatches(batchCodes, activeMaxCount, activeMaxChars, item.SplitDepth + 1, item.GroupLabel);
                    if (reSplit.Count > 1) {
                        for (int r = reSplit.Count - 1; r >= 0; r--) {
                            queue.AddFirst(reSplit[r]);
                        }
                        continue;
                    }
                }

                int totalBatchEstimate = executedBatches + queue.Count + 1;
                string batchTag = (String.IsNullOrEmpty(item.GroupLabel) ? "" : item.GroupLabel + " ") + "第 " + (executedBatches + 1) + "/" + totalBatchEstimate + " 批";
                int basePct = Math.Max(maxPctReached, 32 + (int)Math.Round(52.0 * processedStyles / Math.Max(1, totalRequestedStyles)));
                if (basePct > 84) basePct = 84;
                maxPctReached = basePct;
                int midPct = Math.Min(86, basePct + 1);
                int endPct = Math.Min(89, basePct + 2);
                int maxExpectedRows = Math.Max(batchCodes.Count * 200, 5000);
                if (maxExpectedRows > 80000) maxExpectedRows = 80000;

                // 1) 关闭视角气泡并强制将「款式编码」切换为蓝底「精」（精确匹配），最多验证 4 轮，绝不带着「模」盲搜
                emit("切换「款式编码」精确匹配（" + batchTag + "）", basePct, totalExportedRows);
                bool exactConfirmed = false;
                string exactDiag = "";
                for (int eTry = 0; eTry < 4; eTry++) {
                    string modeRaw = await win.EvalInFrameAsync(invFrame, BuildJstSwitchExactModeScript(eTry >= 1));
                    var modeRes = ParseEvalJson(modeRaw);
                    bool isExactNow = modeRes != null && Object.Equals(modeRes.ContainsKey("isExact") ? modeRes["isExact"] : false, true);
                    bool clickedNow = modeRes != null && Object.Equals(modeRes.ContainsKey("switched") ? modeRes["switched"] : false, true);
                    exactDiag = modeRes != null ? AssistantForm.S(modeRes, "diag") : "";
                    if (isExactNow) {
                        exactConfirmed = true;
                        break;
                    }
                    await Task.Delay(clickedNow ? 240 : 180);
                }
                if (!exactConfirmed) {
                    win.HideSilently();
                    return new {
                        status = "NEEDS_USER",
                        note = "未能将聚水潭「款式编码」切换为精确匹配（当前仍为模糊匹配" + (String.IsNullOrEmpty(exactDiag) ? "" : "：" + exactDiag) + "），已中止避免空查，请重试"
                    };
                }

                // 2) 写入款号文本并严格校验未截断，点击搜索并等待在途请求完成与报错监测
                emit("精确查询款号（" + batchTag + "，共 " + batchCodes.Count + " 款）", midPct, totalExportedRows);
                executedBatches++;
                JstSearchAttemptResult searchRes = null;
                for (int sTry = 0; sTry < 2; sTry++) {
                    searchRes = await ExecuteJstSearchOnceAsync(win, invFrame, queryText, maxExpectedRows);
                    if (!searchRes.Ok || searchRes.Truncated) break;
                    if (!String.IsNullOrEmpty(searchRes.ErrorText) || searchRes.HttpErrorStatus >= 400) break;
                    if (searchRes.RowCount > maxExpectedRows && sTry == 0) {
                        await Task.Delay(350);
                        continue;
                    }
                    break;
                }

                // 情况 A：输入框物理截断 -> 全局收紧上限并二分拆批，绝不带截断款号盲查
                if (searchRes.Truncated) {
                    if (batchCodes.Count > 1 && splitEvents < MaxSplitEvents) {
                        int mid = Math.Max(1, batchCodes.Count / 2);
                        activeMaxCount = Math.Min(activeMaxCount, mid);
                        if (searchRes.ActualLen > 0) {
                            activeMaxChars = Math.Min(activeMaxChars, Math.Max(200, (int)(searchRes.ActualLen * 0.85)));
                        }
                        var left = batchCodes.GetRange(0, mid);
                        var right = batchCodes.GetRange(mid, batchCodes.Count - mid);
                        queue.AddFirst(new JstBatchItem { Codes = right, SplitDepth = item.SplitDepth + 1, GroupLabel = item.GroupLabel, RetryCount = 0 });
                        queue.AddFirst(new JstBatchItem { Codes = left, SplitDepth = item.SplitDepth + 1, GroupLabel = item.GroupLabel, RetryCount = 0 });
                        splitEvents++;
                        emit("检测到聚水潭输入框截断，自动拆小为每批 ≤" + activeMaxCount + " 款重试", midPct, totalExportedRows);
                        continue;
                    }
                    win.HideSilently();
                    return new {
                        status = "NEEDS_USER",
                        note = String.IsNullOrEmpty(searchRes.Note) ? "聚水潭款式编码输入框发生截断，已中止避免漏导数据" : searchRes.Note
                    };
                }

                if (!searchRes.Ok) {
                    win.HideSilently();
                    return new { status = "NEEDS_USER", note = searchRes.Note };
                }

                // 情况 B：显式错误 Toast 或 HTTP 4xx/5xx -> 先原地重试 1 次防网络抖动；仍异常才局部二分（连续 2 次才收紧全局）
                if (!String.IsNullOrEmpty(searchRes.ErrorText) || searchRes.HttpErrorStatus >= 400) {
                    string errReason = !String.IsNullOrEmpty(searchRes.ErrorText)
                        ? searchRes.ErrorText
                        : ("HTTP " + searchRes.HttpErrorStatus);
                    if (item.RetryCount == 0) {
                        emit("聚水潭查询瞬时异常（" + errReason + "），正在原地重试 " + batchTag, midPct, totalExportedRows);
                        await Task.Delay(800);
                        queue.AddFirst(new JstBatchItem { Codes = batchCodes, SplitDepth = item.SplitDepth, GroupLabel = item.GroupLabel, RetryCount = 1 });
                        continue;
                    }
                    if (batchCodes.Count > 10 && splitEvents < MaxSplitEvents) {
                        consecutiveLimitErrors++;
                        int mid = Math.Max(1, batchCodes.Count / 2);
                        if (consecutiveLimitErrors >= 2) {
                            activeMaxCount = Math.Min(activeMaxCount, mid);
                            activeMaxChars = Math.Min(activeMaxChars, Math.Max(300, queryText.Length / 2));
                        }
                        var left = batchCodes.GetRange(0, mid);
                        var right = batchCodes.GetRange(mid, batchCodes.Count - mid);
                        queue.AddFirst(new JstBatchItem { Codes = right, SplitDepth = item.SplitDepth + 1, GroupLabel = item.GroupLabel, RetryCount = 0 });
                        queue.AddFirst(new JstBatchItem { Codes = left, SplitDepth = item.SplitDepth + 1, GroupLabel = item.GroupLabel, RetryCount = 0 });
                        splitEvents++;
                        emit("聚水潭单批查询受限（" + errReason + "），仅对当前批二分重试（" + mid + " 款/批）", midPct, totalExportedRows);
                        continue;
                    }
                    win.HideSilently();
                    return new {
                        status = "NEEDS_USER",
                        note = "聚水潭查询返回异常（" + errReason + "），已中止避免不完整导出覆盖现有库存，请稍后重试"
                    };
                }

                int rowCount = searchRes.RowCount;

                // 情况 C：返回 0 条且无显式错误 -> 大批先跑「子集真零校验探针」；实锤假 0 时先原地重试 1 次，仍假 0 才局部二分
                if (rowCount == 0) {
                    if (batchCodes.Count > ProbeMinBatchSize && splitEvents < MaxSplitEvents) {
                        emit("核验 " + batchTag + " 是否为真实无库存（子集探针复验）", midPct, totalExportedRows);
                        int probeSize = Math.Min(40, Math.Max(10, batchCodes.Count / 2));
                        var probeCodes = SampleProbeCodes(batchCodes, probeSize, 0, batchCodes.Count);
                        int probeMaxExpected = Math.Max(probeCodes.Count * 200, 5000);
                        var probeRes = await ExecuteJstSearchOnceAsync(win, invFrame, String.Join(",", probeCodes.ToArray()), probeMaxExpected);
                        bool suspectSilentDrop = !probeRes.Ok || probeRes.Truncated ||
                            !String.IsNullOrEmpty(probeRes.ErrorText) || probeRes.HttpErrorStatus >= 400 ||
                            probeRes.RowCount != 0;

                        if (!suspectSilentDrop && exportedBatchCount == 0 && batchCodes.Count >= 120) {
                            // 至今整轮仍无任何导出，再从未抽样区间补抽最多 20 款二次确认
                            int secondStart = batchCodes.Count / 2;
                            var probeCodes2 = SampleProbeCodes(batchCodes, Math.Min(20, batchCodes.Count - secondStart), secondStart, batchCodes.Count);
                            if (probeCodes2.Count > 0) {
                                int probeMaxExpected2 = Math.Max(probeCodes2.Count * 200, 5000);
                                var probeRes2 = await ExecuteJstSearchOnceAsync(win, invFrame, String.Join(",", probeCodes2.ToArray()), probeMaxExpected2);
                                suspectSilentDrop = !probeRes2.Ok || probeRes2.Truncated ||
                                    !String.IsNullOrEmpty(probeRes2.ErrorText) || probeRes2.HttpErrorStatus >= 400 ||
                                    probeRes2.RowCount != 0;
                            }
                        }

                        if (suspectSilentDrop) {
                            if (item.RetryCount == 0) {
                                emit("检测到 " + batchTag + " 返回空结果异常，正在原地重试完整批次", midPct, totalExportedRows);
                                await Task.Delay(800);
                                queue.AddFirst(new JstBatchItem { Codes = batchCodes, SplitDepth = item.SplitDepth, GroupLabel = item.GroupLabel, RetryCount = 1 });
                                continue;
                            }
                            consecutiveLimitErrors++;
                            int mid = Math.Max(1, batchCodes.Count / 2);
                            if (consecutiveLimitErrors >= 2) {
                                activeMaxCount = Math.Min(activeMaxCount, Math.Max(20, mid));
                                activeMaxChars = Math.Min(activeMaxChars, Math.Max(400, queryText.Length / 2));
                            }
                            var left = batchCodes.GetRange(0, mid);
                            var right = batchCodes.GetRange(mid, batchCodes.Count - mid);
                            queue.AddFirst(new JstBatchItem { Codes = right, SplitDepth = item.SplitDepth + 1, GroupLabel = item.GroupLabel, RetryCount = 0 });
                            queue.AddFirst(new JstBatchItem { Codes = left, SplitDepth = item.SplitDepth + 1, GroupLabel = item.GroupLabel, RetryCount = 0 });
                            splitEvents++;
                            emit("检测到聚水潭当前批次返回空结果异常，仅对当前批二分重查（" + mid + " 款/批）", midPct, totalExportedRows);
                            continue;
                        }
                    }

                    processedStyles += batchCodes.Count;
                    emptyConfirmedBatches++;
                    emit(batchTag + "经确认在「" + warehouse + "」无匹配库存，继续下一批", endPct, totalExportedRows);
                    continue;
                }

                // 情况 D：未读取到有效条数或仍显示整仓条数，严禁盲导或跳过
                if (rowCount < 0) {
                    win.HideSilently();
                    return new {
                        status = "NEEDS_USER",
                        note = "未能读取聚水潭查询结果条数（" + batchTag + "），已中止避免不完整导出，请稍后重试"
                    };
                }
                if (rowCount > maxExpectedRows) {
                    win.HideSilently();
                    return new {
                        status = "NEEDS_USER",
                        note = "聚水潭款号精确筛选未生效（当前仍显示 " + rowCount + " 条整仓数据），已中止导出以防超时，请点击「立即同步」重试"
                    };
                }

                // 情况 E：正常命中，重置连续超限计数并执行导出
                consecutiveLimitErrors = 0;
                if (exportedFiles.Count >= MaxTotalExports) {
                    win.HideSilently();
                    return new {
                        status = "NEEDS_USER",
                        note = "聚水潭分批导出份数超过安全上限（" + MaxTotalExports + " 份），已中止同步，请检查聚水潭查询限制后重试"
                    };
                }

                emit("导出库存表（" + batchTag + "，" + rowCount + " 条）", endPct, totalExportedRows);
                var dlTask = win.BeginDownloadCapture();
                try {
                    // 3) 分阶段安全触发展开「导出 → 导出库存」菜单：
                    //    - 先检测是否已展开「导出库存」（避免重复点「导出」反而把菜单关掉）
                    //    - 清理非敏感提示气泡/通知关闭按钮，再依次按 click -> hover -> split_arrow 纯净模式触发（不混发 hover+click 互相抵消）
                    //    - 若按钮处于 loading/disabled，自动等待恢复可用；扫描全 Frame（含跨域/顶层 Portal）防止漏查
                    string menuScript = BuildJstClickExportMenuScript();
                    bool clickedExportMenu = false;
                    string lastExportDiag = "";

                    Func<Task<bool>> tryClickExportMenuAsync = async () => {
                        if (dlTask.IsCompleted) return true;
                        string mRaw = await win.EvalInFrameAsync(invFrame, menuScript);
                        var mRes = ParseEvalJson(mRaw);
                        if (mRes != null && Object.Equals(mRes.ContainsKey("clicked") ? mRes["clicked"] : false, true)) {
                            return true;
                        }
                        if (mRes != null) {
                            string diag = AssistantForm.S(mRes, "diag");
                            if (!String.IsNullOrEmpty(diag)) lastExportDiag = diag;
                        }
                        var allHits = await win.EvalInAllFramesAsync(menuScript);
                        foreach (var hit in allHits) {
                            if (dlTask.IsCompleted) return true;
                            var hRes = ParseEvalJson(hit.RawJson);
                            if (hRes != null && Object.Equals(hRes.ContainsKey("clicked") ? hRes["clicked"] : false, true)) {
                                return true;
                            }
                            if (hRes != null) {
                                string diag = AssistantForm.S(hRes, "diag");
                                if (!String.IsNullOrEmpty(diag) && String.IsNullOrEmpty(lastExportDiag)) lastExportDiag = diag;
                            }
                        }
                        return dlTask.IsCompleted;
                    };

                    // 先快速检查菜单是否已经展开
                    if (await tryClickExportMenuAsync()) {
                        clickedExportMenu = true;
                    }

                    string[] triggerModes = new[] { "click", "hover", "split_arrow" };
                    for (int round = 0; round < 2 && !clickedExportMenu && !dlTask.IsCompleted; round++) {
                        // 清理非敏感通知气泡与残留焦点的旧下拉层（严守安全红线，绝不点击任何确认/授权弹窗）
                        await win.EvalInFrameAsync(invFrame, cleanupScript);
                        if (round > 0) {
                            await win.EvalInFrameAsync(null, cleanupScript);
                            await Task.Delay(500);
                        }

                        // 若「导出」按钮刚导完上一批仍在 loading/disabled，最多等待 6 秒恢复可用
                        bool exportBtnFound = false;
                        string btnMissingNote = "未找到聚水潭「导出」按钮，请确认当前账号拥有库存导出权限";
                        for (int waitBusy = 0; waitBusy < 12 && !dlTask.IsCompleted; waitBusy++) {
                            string probeRaw = await win.EvalInFrameAsync(invFrame, BuildJstClickExportScript("probe"));
                            var probeRes = ParseEvalJson(probeRaw);
                            if (probeRes == null || !Object.Equals(probeRes.ContainsKey("ok") ? probeRes["ok"] : false, true)) {
                                if (probeRes != null && !String.IsNullOrEmpty(AssistantForm.S(probeRes, "note"))) {
                                    btnMissingNote = AssistantForm.S(probeRes, "note");
                                }
                                await Task.Delay(250);
                                continue;
                            }
                            exportBtnFound = true;
                            bool isBusy = Object.Equals(probeRes.ContainsKey("busy") ? probeRes["busy"] : false, true);
                            if (!isBusy) break;
                            lastExportDiag = "导出按钮正在处理中";
                            await Task.Delay(500);
                        }
                        if (!exportBtnFound && round == 1) {
                            win.HideSilently();
                            return new { status = "NEEDS_USER", note = btnMissingNote };
                        }

                        foreach (string mode in triggerModes) {
                            if (clickedExportMenu || dlTask.IsCompleted) break;
                            string expRaw = await win.EvalInFrameAsync(invFrame, BuildJstClickExportScript(mode));
                            var expRes = ParseEvalJson(expRaw);
                            if (expRes == null || !Object.Equals(expRes.ContainsKey("ok") ? expRes["ok"] : false, true)) {
                                if (expRes != null && !String.IsNullOrEmpty(AssistantForm.S(expRes, "diag"))) {
                                    lastExportDiag = AssistantForm.S(expRes, "diag");
                                }
                                continue;
                            }
                            if (Object.Equals(expRes.ContainsKey("skipped") ? expRes["skipped"] : false, true)) {
                                continue;
                            }
                            // 给下拉浮层留足渲染时间，轮询检测「导出库存」菜单项
                            for (int poll = 0; poll < 6 && !dlTask.IsCompleted; poll++) {
                                await Task.Delay(poll == 0 ? 220 : 180);
                                if (await tryClickExportMenuAsync()) {
                                    clickedExportMenu = true;
                                    break;
                                }
                            }
                        }
                    }

                    if (!clickedExportMenu && !dlTask.IsCompleted) {
                        win.HideSilently();
                        string detailSuffix = String.IsNullOrEmpty(lastExportDiag) ? "" : "（" + lastExportDiag + "）";
                        return new {
                            status = "NEEDS_USER",
                            note = "未能展开聚水潭「导出 → 导出库存」菜单" + detailSuffix + "，请打开本机聚水潭窗口确认无弹窗遮挡或导出权限后重试"
                        };
                    }

                    var done = await Task.WhenAny(dlTask, Task.Delay(150000));
                    if (done != dlTask) {
                        win.HideSilently();
                        return new {
                            status = "NEEDS_USER",
                            note = "等待聚水潭导出文件超时（当前查询 " + rowCount + " 条，超过 150 秒未返回文件），请检查账号导出权限或稍后重试"
                        };
                    }
                    var file = await dlTask;
                    // 下载完成后复核页面当前条数，防止导出触发瞬间页面刚刷新完造成 expectedCount 滞后于上一批
                    int effectiveRowCount = rowCount;
                    try {
                        string postRaw = await win.EvalInFrameAsync(invFrame, BuildJstLoadingStateScript());
                        var postRes = ParseEvalJson(postRaw);
                        bool postSpinning = postRes != null && Object.Equals(postRes.ContainsKey("spinning") ? postRes["spinning"] : false, true);
                        if (!postSpinning && postRes != null && postRes.ContainsKey("count") && postRes["count"] != null) {
                            int postCount = Convert.ToInt32(postRes["count"]);
                            if (postCount > 0 && postCount <= maxExpectedRows) {
                                effectiveRowCount = postCount;
                            }
                        }
                    } catch { }
                    if (effectiveRowCount > 0) {
                        totalExportedRows += effectiveRowCount;
                        exportedFiles.Add(new {
                            fileName = file.FileName,
                            base64 = Convert.ToBase64String(file.Bytes),
                            expectedCount = effectiveRowCount
                        });
                    } else {
                        exportedFiles.Add(new {
                            fileName = file.FileName,
                            base64 = Convert.ToBase64String(file.Bytes)
                        });
                    }
                    exportedBatchCount++;
                    processedStyles += batchCodes.Count;
                    emit("已捕获 " + batchTag + " 表格（累计 " + totalExportedRows + " 条）", endPct, totalExportedRows);
                    // 若仍有后续批次，先清理本次导出可能遗留的下拉浮层/提示通知并短暂喘息，防止干扰下一批点击「导出」
                    if (queue.Count > 0) {
                        await win.EvalInFrameAsync(invFrame, cleanupScript);
                        await Task.Delay(450);
                    }
                } finally {
                    win.EndDownloadCapture();
                }
            }

            if (exportedFiles.Count == 0) {
                win.HideSilently();
                return new { status = "NEEDS_USER", note = "本次查询的款号在「" + warehouse + "」均未匹配到库存记录，未导出文件" };
            }

            string nowIso = DateTime.UtcNow.ToString("o");
            sessions["jushuitan"].Status = "READY";
            sessions["jushuitan"].LastVerifiedAt = nowIso;
            sessions["jushuitan"].LastKeepaliveAt = nowIso;
            sessions["jushuitan"].Note = "本机聚水潭已在后台静默切仓并同步完成，已自动续期";
            ScheduleNextKeepalive(sessions["jushuitan"]);
            SaveState();
            win.HideSilently();

            return new {
                status = "OK",
                files = exportedFiles,
                batchMeta = new {
                    initialBatchLimit = initialBatchLimit,
                    effectiveMaxBatchCount = activeMaxCount,
                    effectiveMaxBatchChars = activeMaxChars,
                    totalExecutedBatches = executedBatches,
                    exportedBatches = exportedBatchCount,
                    emptyConfirmedBatches = emptyConfirmedBatches,
                    splitCount = splitEvents,
                    requestedStyleCount = totalRequestedStyles
                },
                session = SessionDto(sessions["jushuitan"])
            };
        } finally {
            syncBusy = false;
        }
    }

    /// <summary>等待魔方罗盘短暂的 SSO 跳转或 SPA 首屏渲染稳定后再判定登录状态，避免已登录会话误弹窗。</summary>
    async Task<LoginProbeResult> ProbeCompassSettledAsync(LocalPlatformWindow win, int maxWaitMs) {
        var sw = Stopwatch.StartNew();
        LoginProbeResult last = await ProbePlatformLoginAsync(win, "compass");
        while (!last.Ready && !last.VerificationRequired && sw.ElapsedMilliseconds < maxWaitMs) {
            await Task.Delay(900);
            last = await ProbePlatformLoginAsync(win, "compass");
        }
        return last;
    }

    /// <summary>
    /// 唯品会魔方罗盘本机 WebView2 自动下载三张近 30 天报表：
    /// 1. 后台核验本机罗盘登录态；仅在未登录或触发安全验证时弹出窗口，并在扫码完成后自动收起；
    /// 2. 已登录状态下全程在后台静默导航（关闭普通公告/提醒 → 魔方罗盘 → 自助工具 → 自助报表/下载中心），绝不再弹窗；
    /// 3. 点击下载并通过 DownloadStarting 静默捕获 Excel/CSV 字节回传前端导入。
    /// </summary>
    public async Task<object> RunLocalCompassDownloadAsync(object[] rawDims) {
        if (syncBusy) throw new InvalidOperationException("另一项本机同步任务正在运行，请等待完成后重试");
        syncBusy = true;
        try {
            var dims = new List<string>();
            foreach (object dObj in rawDims) {
                string dim = Convert.ToString(dObj ?? "");
                if (dim == "style" || dim == "article" || dim == "barcode") dims.Add(dim);
            }

            var win = await GetOrCreateWindowAsync("compass");
            string cur = win.CurrentUrl;
            if (String.IsNullOrEmpty(cur) || cur == "about:blank" || !LocalSessionPolicy.IsAllowedPlatformUrl("compass", cur)) {
                await win.NavigateAndWaitAsync(LocalSessionPolicy.EntryUrl("compass"), 30000);
            }

            var probe = await ProbeCompassSettledAsync(win, 5000);
            if (!probe.Ready) {
                sessions["compass"].Status = "LOGIN_REQUIRED";
                sessions["compass"].Note = probe.Note;
                SaveState();
                win.BringToForeground(probe.VerificationRequired
                    ? "唯品会罗盘触发了安全验证，请在本机窗口完成验证，完成后窗口将自动收起。"
                    : "请在本机窗口扫码登录唯品会魔方罗盘，登录成功后窗口将自动收起，后续更新无需再弹窗。");
                StartCompassLoginWatch();
                return new {
                    status = probe.VerificationRequired ? "VERIFICATION_REQUIRED" : "LOGIN_REQUIRED",
                    note = probe.Note
                };
            }

            // 已确认登录：收起窗口并在后台静默完成后续导航与下载，绝不再弹窗打扰
            StopCompassLoginWatch();
            win.HideSilently();

            // 多轮后台静默导航：自动关闭普通公告/提醒、进入魔方罗盘自助报表目录并等待异步表格渲染
            var clickedKeys = new HashSet<string>(StringComparer.Ordinal);
            string navState = "UNKNOWN";
            string navNote = "未能自动定位魔方罗盘近30天自助报表，请稍后重试或点击「打开本机魔方罗盘窗口」检查页面状态";
            for (int attempt = 0; attempt < 14; attempt++) {
                string navRaw = await win.EvalAsync(BuildCompassLocateCatalogScript(clickedKeys));
                var navRes = ParseEvalJson(navRaw);
                navState = navRes != null ? AssistantForm.S(navRes, "status") : "UNKNOWN";
                string candidateNote = navRes != null ? AssistantForm.S(navRes, "note") : "";
                if (!String.IsNullOrEmpty(candidateNote)) navNote = candidateNote;

                if (navState == "READY") break;
                if (navState == "LOGIN_REQUIRED" || navState == "VERIFICATION_REQUIRED") break;
                if (navState == "NAVIGATED") {
                    string key = navRes != null ? AssistantForm.S(navRes, "clickedKey") : "";
                    if (!String.IsNullOrEmpty(key)) clickedKeys.Add(key);
                    await Task.Delay(2000);
                    continue;
                }
                if (navState == "DISMISSED_NOTICE") {
                    await Task.Delay(700);
                    continue;
                }
                if (navState == "WAITING_NOTICE" || navState == "LOADING") {
                    await Task.Delay(1200);
                    continue;
                }
                await Task.Delay(1000);
            }

            if (navState != "READY") {
                if (navState == "LOGIN_REQUIRED" || navState == "VERIFICATION_REQUIRED") {
                    sessions["compass"].Status = "LOGIN_REQUIRED";
                    sessions["compass"].Note = navNote;
                    SaveState();
                    win.BringToForeground(navNote);
                    StartCompassLoginWatch();
                    return new {
                        status = navState,
                        note = navNote
                    };
                }
                // 已登录但后台暂未定位到三张报表：不弹窗打扰，直接返回清晰提示供用户查看
                return new {
                    status = "NEEDS_USER",
                    note = navNote
                };
            }

            var reports = new List<object>();
            foreach (string dim in dims) {
                var captured = await DownloadSingleCompassReportSilentlyAsync(win, dim);
                if (!captured.Ok) {
                    if (captured.Status == "LOGIN_REQUIRED" || captured.Status == "VERIFICATION_REQUIRED") {
                        sessions["compass"].Status = "LOGIN_REQUIRED";
                        sessions["compass"].Note = captured.Note;
                        SaveState();
                        win.BringToForeground(captured.Note);
                        StartCompassLoginWatch();
                    }
                    return new {
                        status = captured.Status,
                        note = captured.Note
                    };
                }
                reports.Add(new {
                    dimension = dim,
                    fileName = captured.File.FileName,
                    base64 = Convert.ToBase64String(captured.File.Bytes)
                });
                await Task.Delay(500);
            }

            string nowIso = DateTime.UtcNow.ToString("o");
            sessions["compass"].Status = "READY";
            sessions["compass"].LastVerifiedAt = nowIso;
            sessions["compass"].LastKeepaliveAt = nowIso;
            sessions["compass"].Note = "本机罗盘报表已在后台静默下载完成并自动续期";
            ScheduleNextKeepalive(sessions["compass"]);
            SaveState();
            win.HideSilently();

            return new {
                status = "OK",
                reports = reports,
                session = SessionDto(sessions["compass"])
            };
        } finally {
            syncBusy = false;
        }
    }

    sealed class CompassSingleDownloadResult {
        public bool Ok;
        public string Status;
        public string Note;
        public LocalPlatformWindow.CapturedDownload File;
    }

    /// <summary>在后台静默下载单个维度的近 30 天报表，兼容“我的报表直接下载”与“提交至下载中心后再下载”两种模式。</summary>
    async Task<CompassSingleDownloadResult> DownloadSingleCompassReportSilentlyAsync(LocalPlatformWindow win, string dim) {
        string kw = dim == "style" ? "款号" : (dim == "article" ? "货号" : "条码");
        var dlTask = win.BeginDownloadCapture();
        try {
            string clickRaw = await win.EvalAsync(BuildCompassDownloadDimScript(dim));
            var clickRes = ParseEvalJson(clickRaw);
            if (clickRes == null || !Object.Equals(clickRes.ContainsKey("ok") ? clickRes["ok"] : false, true)) {
                // 若当前停留在「下载中心」或「自助报表」子页未找到按钮，尝试在后台切换回另一子菜单重试一次
                string altRaw = await win.EvalAsync(BuildCompassSwitchSubMenuScript());
                var altRes = ParseEvalJson(altRaw);
                if (altRes != null && Object.Equals(altRes.ContainsKey("switched") ? altRes["switched"] : false, true)) {
                    await Task.Delay(2000);
                    clickRaw = await win.EvalAsync(BuildCompassDownloadDimScript(dim));
                    clickRes = ParseEvalJson(clickRaw);
                }
            }
            if (clickRes == null || !Object.Equals(clickRes.ContainsKey("ok") ? clickRes["ok"] : false, true)) {
                var recheck = await ProbePlatformLoginAsync(win, "compass");
                if (!recheck.Ready) {
                    return new CompassSingleDownloadResult {
                        Ok = false,
                        Status = recheck.VerificationRequired ? "VERIFICATION_REQUIRED" : "LOGIN_REQUIRED",
                        Note = recheck.Note
                    };
                }
                string errNote = clickRes != null ? AssistantForm.S(clickRes, "note") : ("未在罗盘后台找到「按" + kw + "（近30天）」的下载按钮");
                return new CompassSingleDownloadResult { Ok = false, Status = "NEEDS_USER", Note = errNote };
            }

            // 优先等待直接触发文件下载（最多 18 秒）
            var firstWait = await Task.WhenAny(dlTask, Task.Delay(18000));
            if (firstWait == dlTask) {
                var directFile = await dlTask;
                return new CompassSingleDownloadResult { Ok = true, Status = "OK", File = directFile };
            }

            // 若首次点击未触发下载（例如平台刚完成上一份下载仍在冷却），先检查确认框/下载中心或重点击一次
            string switchRaw = await win.EvalAsync(BuildCompassFallbackDownloadCenterScript(dim));
            var switchRes = ParseEvalJson(switchRaw);
            string switchAction = switchRes != null ? AssistantForm.S(switchRes, "action") : "";
            if (switchAction == "SWITCHED_DOWNLOAD_CENTER") {
                await Task.Delay(2200);
                await win.EvalAsync(BuildCompassDownloadDimScript(dim));
            } else if (switchAction == "NONE") {
                await Task.Delay(1500);
                await win.EvalAsync(BuildCompassDownloadDimScript(dim));
            }

            var secondWait = await Task.WhenAny(dlTask, Task.Delay(55000));
            if (secondWait != dlTask) {
                var recheck = await ProbePlatformLoginAsync(win, "compass");
                if (!recheck.Ready) {
                    return new CompassSingleDownloadResult {
                        Ok = false,
                        Status = recheck.VerificationRequired ? "VERIFICATION_REQUIRED" : "LOGIN_REQUIRED",
                        Note = recheck.Note
                    };
                }
                return new CompassSingleDownloadResult {
                    Ok = false,
                    Status = "NEEDS_USER",
                    Note = "等待「按" + kw + "（近30天）」报表下载超时，请稍后重试或检查该报表是否已生成"
                };
            }

            var file = await dlTask;
            return new CompassSingleDownloadResult { Ok = true, Status = "OK", File = file };
        } finally {
            win.EndDownloadCapture();
        }
    }

    static string BuildJstFrameInspectScript(string company, string warehouse) {
        var ser = new JavaScriptSerializer();
        string cJson = ser.Serialize(company);
        string wJson = ser.Serialize(warehouse);
        return @"(() => {
            const company = " + cJson + @";
            const warehouse = " + wJson + @";
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const normName = (s) => compact(s).replace(/序堤/g, '序缇');
            const targetCompany = normName(company);
            const targetWarehouse = normName(warehouse);
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const href = location.href || '';
            const rawBody = document.body ? (document.body.innerText || '') : '';
            const bodyCompact = compact(rawBody);
            const bodyNorm = normName(rawBody);

            const isLogin = /login|passport|signin/i.test(href) || (bodyCompact.includes('密码登录') && bodyCompact.includes('扫码登录'));
            const hasCompany = bodyNorm.includes(targetCompany);
            const hasTour = (bodyCompact.includes('点击Logo图标，可快速搜索菜单！') && bodyCompact.includes('知道了')) ||
                (bodyCompact.includes('当前是库存视角') && bodyCompact.includes('我知道了')) ||
                (bodyCompact.includes('在此处配置各视角的筛选项和列配置') && bodyCompact.includes('我知道了'));

            const hasExport = Array.from(document.querySelectorAll('button,a,[role=""button""]')).some((el) => isVisible(el) && /^导\s*出/.test((el.innerText || '').trim()));
            const isInventoryReady = (/\/stockInventoryManagement(?:\/|\?|$)/i.test(href) || (bodyCompact.includes('实际库存数') && bodyCompact.includes('商品编码'))) && hasExport;

            const hasResidualFilters = isInventoryReady && Array.from(document.querySelectorAll('#i_id,#sku_id,#supplier_sku_id,#supplier_i_id,.select-input-container input[placeholder=""请输入""]')).some((el) => Boolean(el && typeof el.value === 'string' && el.value.trim().length > 0));

            const pickerOverlaySelector = 'table,[role=""table""],[role=""grid""],[role=""option""],[role=""listbox""],[role=""menu""],[role=""dialog""],.goods-drawer,.ant-drawer,.goods-modal,.ant-modal,.goods-select-dropdown,.ant-select-dropdown,.goods-popover,.ant-popover';
            const isLeftVerticalScope = (el) => {
                if (!isVisible(el)) return false;
                const r = el.getBoundingClientRect();
                return r.left < 220 && r.width <= 150 && r.height > r.width && !el.closest(pickerOverlaySelector);
            };
            const hasWarehouseConfirmed = Array.from(document.querySelectorAll('*')).some((el) => normName(el.textContent) === targetWarehouse && isLeftVerticalScope(el));

            const rawPicker = Array.from(document.querySelectorAll('a,button,li,span,div,[role=""option""],[role=""menuitem""]')).filter((el) =>
                isVisible(el) && normName(el.innerText) === targetWarehouse && !el.closest('table,[role=""table""],[role=""grid""]') && !isLeftVerticalScope(el)
            );
            const pickerLeaves = rawPicker.filter((el) => !rawPicker.some((other) => other !== el && el.contains(other)));
            const overlayLeaves = pickerLeaves.filter((el) => Boolean(el.closest(pickerOverlaySelector)));
            const hasWarehousePickerItem = pickerLeaves.length === 1 || overlayLeaves.length === 1;
            const pickerAmbiguous = pickerLeaves.length > 1 && overlayLeaves.length !== 1;

            const hasLeftCompanyTrigger = !hasWarehouseConfirmed && Array.from(document.querySelectorAll('*')).some((el) => normName(el.textContent) === targetCompany && isLeftVerticalScope(el));

            const hasTopInventoryTab = Array.from(document.querySelectorAll('[role=""tab""],.ant-tabs-tab,.el-tabs__item,[class*=""tab""] span,[class*=""tab""] a,[class*=""tab""] div')).some((el) => {
                if (!isVisible(el) || compact(el.innerText) !== '商品库存') return false;
                return el.getBoundingClientRect().top < 140;
            });
            const hasInventoryEntry = Array.from(document.querySelectorAll('a,button,[role=""menuitem""],li,span,div')).some((el) => isVisible(el) && compact(el.innerText) === '商品库存');
            const hasGoodsMenu = Array.from(document.querySelectorAll('a,button,[role=""menuitem""],li,span,div')).some((el) => isVisible(el) && compact(el.innerText) === '商品' && el.getBoundingClientRect().left < 120);

            return JSON.stringify({
                isLogin,
                hasCompany,
                hasTour,
                isInventoryReady,
                hasResidualFilters,
                hasWarehouseConfirmed,
                hasWarehousePickerItem,
                pickerAmbiguous,
                hasLeftCompanyTrigger,
                hasTopInventoryTab,
                hasInventoryEntry,
                hasGoodsMenu
            });
        })()";
    }

    static string BuildJstFrameActionScript(string actionName, string company, string warehouse) {
        var ser = new JavaScriptSerializer();
        string aJson = ser.Serialize(actionName);
        string cJson = ser.Serialize(company);
        string wJson = ser.Serialize(warehouse);
        return @"(() => {
            const action = " + aJson + @";
            const company = " + cJson + @";
            const warehouse = " + wJson + @";
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const normName = (s) => compact(s).replace(/序堤/g, '序缇');
            const targetCompany = normName(company);
            const targetWarehouse = normName(warehouse);
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const pickLeaf = (list) => list.find((el) => !list.some((other) => other !== el && el.contains(other))) || list[0] || null;
            const pickerOverlaySelector = 'table,[role=""table""],[role=""grid""],[role=""option""],[role=""listbox""],[role=""menu""],[role=""dialog""],.goods-drawer,.ant-drawer,.goods-modal,.ant-modal,.goods-select-dropdown,.ant-select-dropdown,.goods-popover,.ant-popover';
            const isLeftVerticalScope = (el) => {
                if (!isVisible(el)) return false;
                const r = el.getBoundingClientRect();
                return r.left < 220 && r.width <= 150 && r.height > r.width && !el.closest(pickerOverlaySelector);
            };

            if (action === 'dismiss_tour') {
                const body = compact(document.body ? document.body.innerText : '');
                const pairs = [
                    ['点击Logo图标，可快速搜索菜单！', '知道了'],
                    ['当前是库存视角', '我知道了'],
                    ['在此处配置各视角的筛选项和列配置', '我知道了']
                ];
                for (const [tip, btn] of pairs) {
                    if (!body.includes(compact(tip))) continue;
                    const hits = Array.from(document.querySelectorAll('button,a,span,div')).filter((el) => isVisible(el) && compact(el.innerText) === compact(btn));
                    const hit = pickLeaf(hits);
                    if (hit) { hit.click(); return JSON.stringify({ ok: true }); }
                }
                return JSON.stringify({ ok: false });
            }
            if (action === 'click_top_tab') {
                const list = Array.from(document.querySelectorAll('[role=""tab""],.ant-tabs-tab,.el-tabs__item,[class*=""tab""] span,[class*=""tab""] a,[class*=""tab""] div')).filter((el) => isVisible(el) && compact(el.innerText) === '商品库存' && el.getBoundingClientRect().top < 140);
                const el = pickLeaf(list);
                if (el) { el.click(); return JSON.stringify({ ok: true }); }
                return JSON.stringify({ ok: false });
            }
            if (action === 'click_entry') {
                const list = Array.from(document.querySelectorAll('a,button,[role=""menuitem""],li,span,div')).filter((el) => isVisible(el) && compact(el.innerText) === '商品库存');
                const el = pickLeaf(list);
                if (el) { el.click(); return JSON.stringify({ ok: true }); }
                return JSON.stringify({ ok: false });
            }
            if (action === 'click_goods_menu') {
                const list = Array.from(document.querySelectorAll('a,button,[role=""menuitem""],li,span,div')).filter((el) => isVisible(el) && compact(el.innerText) === '商品' && el.getBoundingClientRect().left < 120);
                const el = pickLeaf(list);
                if (el) { el.click(); return JSON.stringify({ ok: true }); }
                return JSON.stringify({ ok: false });
            }
            if (action === 'click_company_trigger') {
                const list = Array.from(document.querySelectorAll('*')).filter((el) => normName(el.textContent) === targetCompany && isLeftVerticalScope(el));
                const el = pickLeaf(list);
                if (el) { el.click(); return JSON.stringify({ ok: true }); }
                return JSON.stringify({ ok: false });
            }
            if (action === 'click_warehouse_item') {
                const raw = Array.from(document.querySelectorAll('a,button,li,span,div,[role=""option""],[role=""menuitem""]')).filter((el) =>
                    isVisible(el) && normName(el.innerText) === targetWarehouse && !el.closest('table,[role=""table""],[role=""grid""]') && !isLeftVerticalScope(el)
                );
                const leaves = raw.filter((el) => !raw.some((other) => other !== el && el.contains(other)));
                const overlay = leaves.filter((el) => Boolean(el.closest(pickerOverlaySelector)));
                const target = overlay.length === 1 ? overlay[0] : (leaves.length === 1 ? leaves[0] : null);
                if (target) { target.click(); return JSON.stringify({ ok: true }); }
                return JSON.stringify({ ok: false });
            }
            return JSON.stringify({ ok: false });
        })()";
    }

    static string BuildJstResetScript() {
        return @"(() => {
            const isVisible = (el) => {
                if (!el) return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const resetBtn = Array.from(document.querySelectorAll('button')).find((b) => isVisible(b) && /^重\s*置$/.test((b.innerText || '').trim()));
            if (resetBtn) {
                resetBtn.click();
                return JSON.stringify({ clicked: true });
            }
            return JSON.stringify({ clicked: false });
        })()";
    }

    /// <summary>在库存 Frame 内幂等安装无侵入在途 fetch/XHR 请求计数监听器（严禁读取 URL 参数、请求头、Cookie 或响应内容）。</summary>
    static string BuildJstInstallNetMonitorScript() {
        return @"(() => {
            if (window.__xutiJstNetMonitor && window.__xutiJstNetMonitor.installed) {
                return JSON.stringify({ ok: true, already: true });
            }
            const mon = {
                installed: true,
                inFlight: [],
                totalStarted: 0,
                lastActivity: Date.now(),
                searchStartMs: 0,
                searchStartSeq: 0,
                lastHttpError: 0,
                markSearchStart: function() {
                    this.searchStartMs = Date.now();
                    this.searchStartSeq = this.totalStarted;
                    this.lastHttpError = 0;
                }
            };
            const begin = () => {
                const now = Date.now();
                if (mon.inFlight.length > 64) {
                    mon.inFlight = mon.inFlight.filter((t) => t && (now - t.startedAt) < 45000);
                }
                const tok = { startedAt: now };
                mon.inFlight.push(tok);
                mon.totalStarted++;
                mon.lastActivity = now;
                return tok;
            };
            const end = (tok, status) => {
                const idx = mon.inFlight.indexOf(tok);
                if (idx >= 0) mon.inFlight.splice(idx, 1);
                mon.lastActivity = Date.now();
                if (typeof status === 'number' && status >= 400) {
                    mon.lastHttpError = status;
                }
            };
            if (typeof window.fetch === 'function') {
                const origFetch = window.fetch;
                window.fetch = function() {
                    const tok = begin();
                    let p;
                    try {
                        p = origFetch.apply(this, arguments);
                    } catch (err) {
                        end(tok, 0);
                        throw err;
                    }
                    if (!p || typeof p.then !== 'function') {
                        end(tok, 0);
                        return p;
                    }
                    return p.then(
                        (res) => {
                            end(tok, res && typeof res.status === 'number' ? res.status : 0);
                            return res;
                        },
                        (err) => {
                            end(tok, 0);
                            throw err;
                        }
                    );
                };
            }
            if (typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype) {
                const proto = XMLHttpRequest.prototype;
                const origOpen = proto.open;
                const origSend = proto.send;
                if (typeof origOpen === 'function' && typeof origSend === 'function') {
                    proto.open = function() {
                        return origOpen.apply(this, arguments);
                    };
                    proto.send = function() {
                        const xhr = this;
                        const tok = begin();
                        let finished = false;
                        const finish = () => {
                            if (finished) return;
                            finished = true;
                            const st = typeof xhr.status === 'number' ? xhr.status : 0;
                            end(tok, st);
                        };
                        try {
                            xhr.addEventListener('loadend', finish);
                            xhr.addEventListener('error', finish);
                            xhr.addEventListener('abort', finish);
                            xhr.addEventListener('timeout', finish);
                        } catch {}
                        try {
                            return origSend.apply(this, arguments);
                        } catch (err) {
                            finish();
                            throw err;
                        }
                    };
                }
            }
            window.__xutiJstNetMonitor = mon;
            return JSON.stringify({ ok: true, already: false });
        })()";
    }

    static string BuildJstLoadingStateScript() {
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const spinSel = '.goods-spin-spinning,.ant-spin-spinning,.el-loading-mask,[class*=""spin-spinning""],[class*=""loading-mask""],[aria-busy=""true""]';
            const spinning = Array.from(document.querySelectorAll(spinSel)).some(isVisible);
            let count = -1;
            const body = compact(document.body ? document.body.innerText : '');
            const matches = Array.from(body.matchAll(/共([\d,]+)条/g));
            if (matches.length === 1) {
                const n = Number(matches[0][1].replace(/,/g, ''));
                if (Number.isFinite(n)) count = n;
            }
            let firstRow = '';
            const rowEl = Array.from(document.querySelectorAll('tbody tr')).find((tr) => {
                if (!isVisible(tr)) return false;
                const txt = compact(tr.innerText || '');
                return txt.length > 0 && !/暂无数据/.test(txt);
            });
            if (rowEl) firstRow = compact(rowEl.innerText || '').slice(0, 80);
            let errorText = '';
            const errRe = /(最多|超过|上限|超限|过长|失败|异常|错误|繁忙|频繁|超时|限制|拒绝|无法|无效|请稍后|网络)/;
            const errSel = '.ant-message-error,.ant-message-warning,.goods-message-error,.goods-message-warning,.ant-notification-notice-error,.ant-notification-notice-warning,.goods-notification-notice-error,.goods-notification-notice-warning,.el-message--error,.el-message--warning,.ant-alert-error,.goods-alert-error';
            const errNodes = Array.from(document.querySelectorAll(errSel)).filter(isVisible);
            for (const node of errNodes) {
                const txt = compact(node.innerText || '');
                if (txt && errRe.test(txt)) {
                    errorText = txt.slice(0, 120);
                    break;
                }
            }
            let searchPending = 0;
            let reqObserved = 0;
            let idleMs = 0;
            let netHttpError = 0;
            const mon = window.__xutiJstNetMonitor;
            if (mon && mon.installed) {
                const now = Date.now();
                mon.inFlight = mon.inFlight.filter((t) => t && (now - t.startedAt) < 45000);
                searchPending = mon.inFlight.filter((t) => t.startedAt >= mon.searchStartMs).length;
                reqObserved = Math.max(0, mon.totalStarted - mon.searchStartSeq);
                idleMs = Math.max(0, now - mon.lastActivity);
                netHttpError = mon.lastHttpError || 0;
            }
            return JSON.stringify({ spinning, count, firstRow, errorText, searchPending, reqObserved, idleMs, netHttpError });
        })()";
    }

    /// <summary>探测聚水潭「款式编码」输入框声明的最大字符长度与数量上限提示。</summary>
    static string BuildJstInspectInputCapacityScript() {
        return @"(() => {
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            let target = document.querySelector('#i_id');
            if (!target || !isVisible(target)) {
                const inputs = Array.from(document.querySelectorAll('input,textarea')).filter((el) => isVisible(el) && !el.disabled && !el.readOnly);
                target = inputs.find((el) => /款式编码/.test(el.placeholder || el.getAttribute('aria-label') || ''));
            }
            if (!target) {
                return JSON.stringify({ ok: false, maxLength: 0, maxCount: 0 });
            }
            const rawMaxLen = Number(target.maxLength);
            const maxLength = (Number.isFinite(rawMaxLen) && rawMaxLen > 0) ? Math.floor(rawMaxLen) : 0;
            const wrapper = target.closest('.goods-input-affix-wrapper,.ant-input-affix-wrapper,.goods-input-group-wrapper,.ant-input-group-wrapper') || target.parentElement;
            const hint = [
                target.getAttribute('title') || '',
                target.getAttribute('placeholder') || '',
                wrapper ? (wrapper.innerText || '') : ''
            ].join(' ');
            const m = hint.match(/(?:最多|不超过|上限)\s*(\d+)\s*(?:个|条|款)/);
            const maxCount = m ? (Number(m[1]) || 0) : 0;
            return JSON.stringify({ ok: true, maxLength, maxCount });
        })()";
    }

    static string BuildJstSwitchExactModeScript(bool alsoClickParent) {
        return @"(() => {
            const alsoClickParent = " + (alsoClickParent ? "true" : "false") + @";
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const pickLeaf = (list) => list.find((el) => !list.some((other) => other !== el && el.contains(other))) || list[0] || null;
            const fireClick = (el) => {
                if (!el) return;
                ['pointerdown', 'mousedown', 'mouseup'].forEach((ev) => {
                    try { el.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, view: window })); } catch {}
                });
                el.click();
            };

            // 顺手关闭视角配置新手引导气泡，避免遮挡工具栏或下拉菜单
            const body = compact(document.body ? document.body.innerText : '');
            for (const [tip, btn] of [['当前是库存视角', '我知道了'], ['在此处配置各视角的筛选项和列配置', '我知道了']]) {
                if (body.includes(compact(tip))) {
                    const hits = Array.from(document.querySelectorAll('button,a,span,div')).filter((el) => isVisible(el) && compact(el.innerText) === compact(btn));
                    const hit = pickLeaf(hits);
                    if (hit) hit.click();
                }
            }

            let target = document.querySelector('#i_id');
            if (!target || !isVisible(target)) {
                const inputs = Array.from(document.querySelectorAll('input,textarea')).filter((el) => isVisible(el) && !el.disabled && !el.readOnly);
                target = inputs.find((el) => /款式编码/.test(el.placeholder || el.getAttribute('aria-label') || ''));
            }
            if (!target) {
                return JSON.stringify({ isExact: false, switched: false, diag: '未找到款式编码输入框' });
            }

            const tr = target.getBoundingClientRect();
            const trCy = (tr.top + tr.bottom) / 2;
            const wrapper = target.closest('.goods-input-affix-wrapper,.ant-input-affix-wrapper,.goods-input-group-wrapper,.ant-input-group-wrapper') || target.parentElement;
            const scope = wrapper || document;
            const allNodes = Array.from(scope.querySelectorAll('button,[role=""button""],span,div,i,a')).filter(isVisible);
            const isLeftPrefix = (el) => {
                const r = el.getBoundingClientRect();
                const cy = (r.top + r.bottom) / 2;
                return r.right <= tr.left + 32 && r.left >= tr.left - 95 && Math.abs(cy - trCy) < 36 && r.width <= 64 && r.height <= 42;
            };
            const labelOf = (el) => ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).trim();

            const exactByAttr = allNodes.find((el) => /匹配方式[：:]\s*精确匹配|精确匹配.*模糊匹配|^精确匹配/.test(labelOf(el)));
            const fuzzyByAttr = allNodes.find((el) => /匹配方式[：:]\s*模糊匹配|模糊匹配.*精确匹配|^模糊匹配/.test(labelOf(el)));
            const exactByText = pickLeaf(allNodes.filter((el) => isLeftPrefix(el) && compact(el.innerText) === '精'));
            const fuzzyByText = pickLeaf(allNodes.filter((el) => isLeftPrefix(el) && compact(el.innerText) === '模'));

            let pageExact = exactByText;
            let pageFuzzy = fuzzyByText;
            if (!exactByAttr && !fuzzyByAttr && !pageExact && !pageFuzzy) {
                const near = Array.from(document.querySelectorAll('button,[role=""button""],span,div')).filter((el) => isVisible(el) && isLeftPrefix(el));
                pageExact = pickLeaf(near.filter((el) => compact(el.innerText) === '精'));
                pageFuzzy = pickLeaf(near.filter((el) => compact(el.innerText) === '模'));
            }

            const hasExact = Boolean(exactByAttr || pageExact);
            const fuzzyTarget = fuzzyByAttr || pageFuzzy;
            if (hasExact && !fuzzyTarget) {
                return JSON.stringify({ isExact: true, switched: false, diag: '精' });
            }

            if (fuzzyTarget) {
                const clickable = fuzzyTarget.closest('button,[role=""button""]') || fuzzyTarget;
                fireClick(clickable);
                if (alsoClickParent && clickable.parentElement && clickable.parentElement !== wrapper) {
                    fireClick(clickable.parentElement);
                }
                return JSON.stringify({ isExact: false, switched: true, diag: '模' });
            }

            return JSON.stringify({ isExact: false, switched: false, diag: '未找到模/精切换按钮' });
        })()";
    }

    static string BuildJstFillStyleCodesScript(string queryCodes) {
        var ser = new JavaScriptSerializer();
        string qJson = ser.Serialize(queryCodes);
        return @"(() => {
            const queryText = " + qJson + @";
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const setReactValue = (el, val) => {
                el.focus();
                const prev = el.value;
                const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                const desc = Object.getOwnPropertyDescriptor(proto, 'value');
                if (desc && desc.set) desc.set.call(el, val); else el.value = val;
                if (el._valueTracker) {
                    try { el._valueTracker.setValue(prev === val ? (val ? '' : ' ') : prev); } catch {}
                }
                try {
                    el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: val, inputType: 'insertText' }));
                } catch {
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                }
                el.dispatchEvent(new Event('change', { bubbles: true }));
                if (el.value !== val) {
                    try {
                        el.focus();
                        el.select();
                        document.execCommand('insertText', false, val);
                    } catch {}
                }
            };
            let target = document.querySelector('#i_id');
            if (target && isVisible(target)) {
                ['#sku_id', '#supplier_sku_id', '#supplier_i_id', '.select-input-container input[placeholder=""请输入""]'].forEach((sel) => {
                    const other = document.querySelector(sel);
                    if (other && other.value) setReactValue(other, '');
                });
            } else {
                const inputs = Array.from(document.querySelectorAll('input,textarea')).filter((el) => isVisible(el) && !el.disabled && !el.readOnly);
                target = inputs.find((el) => /款式编码/.test(el.placeholder || el.getAttribute('aria-label') || ''));
            }
            if (!target) {
                return JSON.stringify({ ok: false, note: '未定位到聚水潭「商品库存」款式编码输入框，请稍后重试' });
            }
            let beforeCount = -1;
            const body = compact(document.body ? document.body.innerText : '');
            const matches = Array.from(body.matchAll(/共([\d,]+)条/g));
            if (matches.length === 1) {
                const n = Number(matches[0][1].replace(/,/g, ''));
                if (Number.isFinite(n)) beforeCount = n;
            }
            let beforeFirstRow = '';
            const rowEl = Array.from(document.querySelectorAll('tbody tr')).find((tr) => {
                if (!isVisible(tr)) return false;
                const txt = compact(tr.innerText || '');
                return txt.length > 0 && !/暂无数据/.test(txt);
            });
            if (rowEl) beforeFirstRow = compact(rowEl.innerText || '').slice(0, 80);
            setReactValue(target, queryText);
            return JSON.stringify({ ok: true, valueLen: (target.value || '').length, beforeCount, beforeFirstRow });
        })()";
    }

    static string BuildJstVerifyAndClickSearchScript(string queryCodes) {
        var ser = new JavaScriptSerializer();
        string qJson = ser.Serialize(queryCodes);
        return @"(() => {
            const queryText = " + qJson + @";
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            let target = document.querySelector('#i_id');
            if (!target || !isVisible(target)) {
                const inputs = Array.from(document.querySelectorAll('input,textarea')).filter((el) => isVisible(el) && !el.disabled && !el.readOnly);
                target = inputs.find((el) => /款式编码/.test(el.placeholder || el.getAttribute('aria-label') || ''));
            }
            if (!target) {
                return JSON.stringify({ ok: false, note: '款式编码输入框丢失，请重试' });
            }
            if ((target.value || '').trim() !== queryText) {
                try {
                    target.focus();
                    target.select();
                    document.execCommand('insertText', false, queryText);
                } catch {}
            }
            const actual = (target.value || '').trim();
            if (!actual) {
                return JSON.stringify({ ok: false, truncated: false, actualLen: 0, expectedLen: queryText.length, note: '聚水潭款式编码筛选框未能写入款号，请稍后重试' });
            }
            if (actual !== queryText) {
                return JSON.stringify({
                    ok: false,
                    truncated: true,
                    actualLen: actual.length,
                    expectedLen: queryText.length,
                    note: '聚水潭款式编码输入框发生截断（期望 ' + queryText.length + ' 字符，实际 ' + actual.length + ' 字符）'
                });
            }
            const tr = target.getBoundingClientRect();
            const trCy = (tr.top + tr.bottom) / 2;
            const wrapper = target.closest('.goods-input-affix-wrapper,.ant-input-affix-wrapper,.goods-input-group-wrapper,.ant-input-group-wrapper') || target.parentElement;
            const prefixNodes = Array.from((wrapper || document).querySelectorAll('button,[role=""button""],span,div,i,a')).filter((el) => {
                if (!isVisible(el)) return false;
                const r = el.getBoundingClientRect();
                const cy = (r.top + r.bottom) / 2;
                return r.right <= tr.left + 32 && r.left >= tr.left - 95 && Math.abs(cy - trCy) < 36 && r.width <= 64 && r.height <= 42;
            });
            const hasFuzzyVisible = prefixNodes.some((el) => (el.innerText || '').replace(/\s+/g, '') === '模');
            if (hasFuzzyVisible) {
                return JSON.stringify({ ok: false, note: '款式编码仍处于模糊匹配模式，请重试' });
            }
            const headerCheck = document.querySelector('thead input[type=""checkbox""]');
            if (headerCheck && headerCheck.checked) headerCheck.click();
            const searchBtn = Array.from(document.querySelectorAll('button')).find((b) => isVisible(b) && /^搜\s*索$/.test((b.innerText || '').trim()));
            if (!searchBtn) return JSON.stringify({ ok: false, note: '未在聚水潭商品库存页找到「搜索」按钮' });
            if (window.__xutiJstNetMonitor && typeof window.__xutiJstNetMonitor.markSearchStart === 'function') {
                window.__xutiJstNetMonitor.markSearchStart();
            }
            searchBtn.click();
            return JSON.stringify({ ok: true, valueLen: (target.value || '').length });
        })()";
    }

    /// <summary>安全清理聚水潭页面非敏感提示通知、引导气泡与残留旧下拉焦点，严禁触碰任何协议/确认/授权弹窗。</summary>
    static string BuildJstCleanupOverlaysScript() {
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const pickLeaf = (list) => list.find((el) => !list.some((other) => other !== el && el.contains(other))) || list[0] || null;
            // 1. 轻发 Escape 收起残留旧下拉浮层
            try {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
            } catch {}
            // 2. 关闭非敏感新手引导气泡
            const body = compact(document.body ? document.body.innerText : '');
            for (const [tip, btn] of [
                ['点击Logo图标，可快速搜索菜单！', '知道了'],
                ['当前是库存视角', '我知道了'],
                ['在此处配置各视角的筛选项和列配置', '我知道了']
            ]) {
                if (!body.includes(compact(tip))) continue;
                const hits = Array.from(document.querySelectorAll('button,a,span,div')).filter((el) => isVisible(el) && compact(el.innerText) === compact(btn));
                const hit = pickLeaf(hits);
                if (hit) try { hit.click(); } catch {}
            }
            // 3. 关闭右上角纯提示性 Toast / Notification（避免遮挡工具栏「导出」按钮或引入「导出记录」干扰链接）
            const closeIcons = Array.from(document.querySelectorAll(
                '.ant-notification-notice-close,.goods-notification-notice-close,.ant-message-notice .anticon-close,.goods-message-notice .anticon-close'
            )).filter(isVisible);
            closeIcons.forEach((btn) => { try { btn.click(); } catch {} });
            return JSON.stringify({ ok: true, closedNotifications: closeIcons.length });
        })()";
    }

    /// <summary>
    /// 精准定位聚水潭「商品库存」工具栏的「导出」主按钮并按指定纯净模式触发（probe / click / hover / split_arrow）。
    /// 严格排除弹窗/通知内的「导出记录」「导出中心」「导出任务」等干扰按钮，并杜绝 hover+click 同帧互相抵消。
    /// </summary>
    static string BuildJstClickExportScript(string mode = "click") {
        var ser = new JavaScriptSerializer();
        string modeJson = ser.Serialize(mode ?? "click");
        return @"(() => {
            const mode = " + modeJson + @";
            const compact = (s) => (s || '').replace(/[\uE000-\uF8FF\s]+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const ignoreRe = /导出记录|导出中心|导出日志|导出任务|导出设置|导出模板|导出历史|导出进度|查看导出|导入/;
            const overlaySel = '.ant-modal,.goods-modal,.ant-notification,.goods-notification,.ant-message,.goods-message,.ant-dropdown,.goods-dropdown';
            const collect = (selector) => Array.from(document.querySelectorAll(selector)).filter((el) => {
                if (!isVisible(el)) return false;
                if (el.closest(overlaySel)) return false;
                const t = compact(el.innerText);
                if (!t || !t.startsWith('导出') || ignoreRe.test(t) || t.length > 8) return false;
                return true;
            });
            const score = (el) => {
                const t = compact(el.innerText);
                let s = 0;
                if (t === '导出') s += 100;
                else if (t === '导出库存') s += 90;
                else s += 40;
                if (el.tagName === 'BUTTON') s += 30;
                const cls = String(el.className || '');
                const parentCls = String((el.parentElement && el.parentElement.className) || '');
                if (/dropdown-trigger|popover/i.test(cls) || /dropdown-trigger|btn-group/i.test(parentCls) || el.getAttribute('aria-haspopup')) s += 25;
                if (el.querySelector('svg,.anticon-down,.goods-icon-down,[class*=""down""]')) s += 15;
                const r = el.getBoundingClientRect();
                // 工具栏按钮通常位于主内容区顶部或中部，避开最左导航窄栏
                if (r.left > 80) s += 10;
                return s;
            };
            let candidates = collect('button,[role=""button""]');
            if (!candidates.length) candidates = collect('a');
            candidates.sort((a, b) => score(b) - score(a));
            const exportBtn = candidates[0] || null;
            if (!exportBtn) {
                return JSON.stringify({ ok: false, note: '未找到聚水潭「导出」按钮，请确认当前账号拥有库存导出权限', diag: '未找到工具栏导出按钮' });
            }
            const label = compact(exportBtn.innerText);
            const cls = String(exportBtn.className || '');
            const busy = Boolean(exportBtn.disabled || exportBtn.getAttribute('aria-disabled') === 'true' || /loading/i.test(cls));
            if (mode === 'probe') {
                return JSON.stringify({ ok: true, busy, label });
            }
            if (busy) {
                return JSON.stringify({ ok: true, busy: true, skipped: true, label });
            }
            try { exportBtn.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}

            if (mode === 'click') {
                try { exportBtn.focus(); } catch {}
                exportBtn.click();
                return JSON.stringify({ ok: true, mode, label });
            }
            if (mode === 'hover') {
                const trigger = exportBtn.closest('.ant-dropdown-trigger,.goods-dropdown-trigger,[aria-haspopup]') || exportBtn;
                const targets = trigger !== exportBtn ? [exportBtn, trigger] : [exportBtn];
                for (const t of targets) {
                    ['pointerover', 'mouseover', 'pointerenter', 'mouseenter'].forEach((ev) => {
                        try {
                            const Ctor = ev.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
                            t.dispatchEvent(new Ctor(ev, { bubbles: ev.endsWith('over'), cancelable: true, view: window }));
                        } catch {}
                    });
                }
                return JSON.stringify({ ok: true, mode, label });
            }
            if (mode === 'split_arrow') {
                const group = exportBtn.closest('.ant-btn-group,.goods-btn-group,.ant-space-compact,.goods-space-compact');
                let arrow = null;
                if (group) {
                    const groupBtns = Array.from(group.querySelectorAll('button,[role=""button""]')).filter(isVisible);
                    arrow = groupBtns.find((b) => b !== exportBtn && !b.disabled) || null;
                }
                const wrapperTrigger = !arrow ? exportBtn.closest('.ant-dropdown-trigger,.goods-dropdown-trigger') : null;
                const hit = arrow || (wrapperTrigger && wrapperTrigger !== exportBtn ? wrapperTrigger : null);
                if (!hit) {
                    return JSON.stringify({ ok: true, mode, skipped: true, label });
                }
                ['mousedown', 'mouseup'].forEach((ev) => {
                    try { hit.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true, view: window })); } catch {}
                });
                hit.click();
                return JSON.stringify({ ok: true, mode, label, usedSplitArrow: Boolean(arrow) });
            }
            exportBtn.click();
            return JSON.stringify({ ok: true, mode, label });
        })()";
    }

    static string BuildJstClickExportMenuScript() {
        return @"(() => {
            const compact = (s) => (s || '').replace(/[\uE000-\uF8FF\s]+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const pickLeaf = (list) => list.find((el) => !list.some((other) => other !== el && el.contains(other))) || list[0] || null;
            const menuOverlaySel = '.ant-dropdown,.goods-dropdown,.ant-popover,.goods-popover,[role=""menu""],[role=""listbox""],.el-dropdown-menu';
            const badMenuRe = /模板|记录|日志|历史|设置|中心|进度/;

            const allNodes = Array.from(document.querySelectorAll('li,a,button,span,div,[role=""menuitem""]')).filter(isVisible);
            const exactAll = allNodes.filter((el) => compact(el.innerText) === '导出库存');
            const exactInOverlay = exactAll.filter((el) => Boolean(el.closest(menuOverlaySel)));
            let target = pickLeaf(exactInOverlay) || pickLeaf(exactAll);

            if (!target) {
                const fuzzyInOverlay = allNodes.filter((el) => {
                    if (!el.closest(menuOverlaySel)) return false;
                    const t = compact(el.innerText);
                    return t.length <= 12 && /^导出.*库存/.test(t) && !badMenuRe.test(t);
                });
                target = pickLeaf(fuzzyInOverlay);
            }

            if (target) {
                const clickable = target.closest('[role=""menuitem""],li,button,a') || target;
                ['pointerdown', 'mousedown', 'mouseup'].forEach((ev) => {
                    try {
                        const Ctor = ev.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
                        clickable.dispatchEvent(new Ctor(ev, { bubbles: true, cancelable: true, view: window }));
                    } catch {}
                });
                clickable.click();
                return JSON.stringify({ clicked: true, label: compact(target.innerText) });
            }

            // 收集轻量诊断（可见弹窗或当前展开菜单项文本），方便定位被遮挡或权限变更情况
            let diag = '';
            const visibleModals = Array.from(document.querySelectorAll('.ant-modal-content,.goods-modal-content,[role=""dialog""]')).filter(isVisible);
            if (visibleModals.length) {
                const modalText = compact(visibleModals[0].innerText).slice(0, 36);
                if (modalText) diag = '检测到页面弹窗：' + modalText;
            } else {
                const overlayMenus = Array.from(document.querySelectorAll(menuOverlaySel)).filter(isVisible);
                const visibleItems = [];
                overlayMenus.forEach((box) => {
                    box.querySelectorAll('li,[role=""menuitem""],button,a').forEach((it) => {
                        if (!isVisible(it)) return;
                        const t = compact(it.innerText);
                        if (t && t.length <= 16 && visibleItems.indexOf(t) < 0 && visibleItems.length < 6) visibleItems.push(t);
                    });
                });
                if (visibleItems.length) diag = '当前菜单仅见：' + visibleItems.join('、');
            }
            return JSON.stringify({ clicked: false, diag });
        })()";
    }

    string BuildCompassLocateCatalogScript(HashSet<string> clickedKeys) {
        string clickedJson = json.Serialize(clickedKeys.ToArray());
        return @"(() => {
            const clicked = new Set(" + clickedJson + @");
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const cleanLabel = (s) => (s || '').replace(/[\uE000-\uF8FF\s]/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                if (el.offsetParent !== null) return true;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const docs = [document];
            document.querySelectorAll('iframe').forEach((f) => { try { if (f.contentDocument) docs.push(f.contentDocument); } catch {} });

            // 1. 登录态与人机验证检测
            const loginIframe = Array.from(document.querySelectorAll('iframe')).some((f) => {
                const src = (f.getAttribute('src') || f.src || '').toLowerCase();
                return /passport\.vip\.com|\/login|\/newlogin/.test(src) && isVisible(f);
            });
            const allRawText = docs.map((d) => (d.body ? d.body.innerText : '')).join('\n');
            const allCompact = compact(allRawText);
            if (/请完成(?:安全)?验证|完成安全验证|滑动.{0,12}验证|拖动.{0,20}(?:拼图|滑块)|人机验证|机器人验证/.test(allCompact)) {
                return JSON.stringify({ status: 'VERIFICATION_REQUIRED', note: '唯品会罗盘触发了安全验证，请在本机窗口完成后自动继续' });
            }
            if (loginIframe || /passport\.vip\.com|\/login|\/newlogin/i.test(location.href) || (allCompact.includes('扫码登录') && (allCompact.includes('账号登录') || allCompact.includes('二维码')))) {
                return JSON.stringify({ status: 'LOGIN_REQUIRED', note: '本机魔方罗盘登录态已失效，请重新扫码登录' });
            }

            // 2. 自动处理普通公告或「重要提醒」（严守协议、授权、支付与人工验证边界）
            const sensitiveRe = /协议|条款|隐私|授权|同意|承诺|签约|签署|签订|接受|免责声明|责任|验证码|安全验证|人机验证|支付|付款|订购|购买|费用|收费|开通/;
            for (const d of docs) {
                const forceDialogs = Array.from(d.querySelectorAll('.vis-notice-force-read-dialog .el-dialog')).filter(isVisible);
                for (const dlg of forceDialogs) {
                    const txt = compact(dlg.innerText || '');
                    if (!/本页面有\d+条关联的公告/.test(txt)) continue;
                    if (sensitiveRe.test(txt) || dlg.querySelector('input,textarea,select,[contenteditable=""true""]')) {
                        return JSON.stringify({ status: 'VERIFICATION_REQUIRED', note: '供应商公告需本人确认，请在本机窗口处理后继续' });
                    }
                    const closeBtn = Array.from(dlg.querySelectorAll('button')).find((b) => cleanLabel(b.innerText) === '关闭' && isVisible(b));
                    if (!closeBtn || closeBtn.disabled || closeBtn.getAttribute('aria-disabled') === 'true' || closeBtn.classList.contains('is-disabled')) {
                        return JSON.stringify({ status: 'WAITING_NOTICE', note: '正在等待供应商普通公告阅读倒计时完成…' });
                    }
                    closeBtn.click();
                    return JSON.stringify({ status: 'DISMISSED_NOTICE', note: '已关闭普通公告，正在进入魔方罗盘自助报表…' });
                }
                const dialogs = Array.from(d.querySelectorAll('[role=""dialog""],[role=""alertdialog""],.ant-modal,.el-dialog,.modal-dialog')).filter(isVisible);
                for (const dlg of dialogs) {
                    const txt = compact(dlg.innerText || '');
                    if (!txt.includes('重要提醒')) continue;
                    const ackBtn = Array.from(dlg.querySelectorAll('button')).find((b) => /^(?:已知晓|已知悉)$/.test(cleanLabel(b.innerText)) && isVisible(b));
                    if (!ackBtn) continue;
                    const restock = txt.includes('用户授权抢货/订阅提醒待补货提醒') && txt.includes('断货商品数') && txt.includes('授权待补货商品数') && txt.includes('订阅待补货商品数');
                    const checked = restock ? txt.split('用户授权抢货/订阅提醒待补货提醒').join('').split('授权待补货商品数').join('') : txt;
                    const editableSel = restock ? 'input:not([readonly]):not([disabled]),textarea:not([readonly]):not([disabled]),select:not([disabled]),[contenteditable=""true""]' : 'input,textarea,select,[contenteditable=""true""]';
                    if (txt.length > 4000 || sensitiveRe.test(checked) || dlg.querySelector(editableSel)) {
                        return JSON.stringify({ status: 'VERIFICATION_REQUIRED', note: '罗盘重要提醒需本人确认，请在本机窗口处理后继续' });
                    }
                    ackBtn.click();
                    return JSON.stringify({ status: 'DISMISSED_NOTICE', note: '已确认普通提醒，正在进入魔方罗盘自助报表…' });
                }
            }

            // 3. 合并去空白后的正文与 [title] 属性，兼容窄列折行（如 按条码（近3\n0天））与省略号悬浮提示
            const titlesCompact = docs.map((d) => Array.from(d.querySelectorAll('[title]')).map((el) => compact(el.getAttribute('title') || '')).join('|')).join('|');
            const haystack = allCompact + '|' + titlesCompact;
            const hasCatalog = /按款号[（(]?近30天/.test(haystack) && /按货号[（(]?近30天/.test(haystack) && /按条码[（(]?近30天/.test(haystack);
            if (hasCatalog) return JSON.stringify({ status: 'READY' });

            // 4. 按优先级导航至自助报表目录，并跳过当前 URL 已点击过的菜单项防止死循环
            const priorityLabels = ['自助报表', '魔方罗盘', '罗盘', '自助工具', '下载中心'];
            const currentUrl = location.href || '';
            for (const label of priorityLabels) {
                const key = currentUrl + '|' + label;
                if (clicked.has(key)) continue;
                for (const d of docs) {
                    const candidates = Array.from(d.querySelectorAll('a,button,[role=""menuitem""],[role=""link""],li,span,div')).filter((el) => {
                        if (!isVisible(el)) return false;
                        return cleanLabel(el.innerText) === label;
                    });
                    // 优先选择最内层精确匹配的叶子节点
                    const leaf = candidates.find((el) => !candidates.some((other) => other !== el && el.contains(other))) || candidates[0];
                    if (leaf) {
                        if (leaf.scrollIntoView) leaf.scrollIntoView({ block: 'center' });
                        leaf.click();
                        return JSON.stringify({ status: 'NAVIGATED', clickedKey: key, note: '正在后台进入魔方罗盘「' + label + '」…' });
                    }
                }
            }
            if (/compass\.vip\.com/i.test(location.hostname) || allCompact.includes('自助报表') || allCompact.includes('下载中心')) {
                return JSON.stringify({ status: 'LOADING', note: '正在后台等待魔方罗盘自助报表列表加载…' });
            }
            return JSON.stringify({ status: 'NEEDS_USER', note: '暂未在后台定位到魔方罗盘近30天三张自助报表，请稍后重试或点击「打开本机魔方罗盘窗口」核对页面状态' });
        })()";
    }

    static string BuildCompassDownloadDimScript(string dim) {
        string kw = dim == "style" ? "款号" : (dim == "article" ? "货号" : "条码");
        string other1 = dim == "style" ? "货号" : "款号";
        string other2 = dim == "barcode" ? "货号" : "条码";
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                if (el.offsetParent !== null) return true;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const isDisabled = (el) => !!(el.disabled || el.getAttribute('aria-disabled') === 'true' || (el.className && /is-disabled|disabled/i.test(String(el.className))) || (el.closest && el.closest('[disabled],[aria-disabled=""true""],.is-disabled')));
            const re = new RegExp('按" + kw + @"[（(]?近30天');
            const otherRe1 = new RegExp('按" + other1 + @"[（(]?近30天');
            const otherRe2 = new RegExp('按" + other2 + @"[（(]?近30天');
            const dlRe = /^(?:立即)?下载(?:报表|文件|Excel|EXCEL)?$/;
            const docs = [document];
            document.querySelectorAll('iframe').forEach((f) => { try { if (f.contentDocument) docs.push(f.contentDocument); } catch {} });
            for (const d of docs) {
                const rawRows = Array.from(d.querySelectorAll('tr,[role=""row""],.el-table__row,.ant-table-row,li')).filter(isVisible);
                for (const row of rawRows) {
                    const rowCompact = compact(row.innerText || '');
                    const titlesCompact = Array.from(row.querySelectorAll('[title]')).map((n) => compact(n.getAttribute('title') || '')).join('|');
                    const combined = rowCompact + '|' + titlesCompact;
                    if (!re.test(combined)) continue;
                    if (otherRe1.test(combined) || otherRe2.test(combined)) continue;
                    const controls = Array.from(row.querySelectorAll('a,button,[role=""button""],span')).filter((el) => isVisible(el) && !isDisabled(el) && dlRe.test(compact(el.innerText || '')));
                    const dl = controls.find((el) => !controls.some((other) => other !== el && el.contains(other))) || controls[0];
                    if (dl) {
                        if (dl.scrollIntoView) dl.scrollIntoView({ block: 'center' });
                        dl.click();
                        return JSON.stringify({ ok: true });
                    }
                }
            }
            return JSON.stringify({ ok: false, note: '未在魔方罗盘后台找到「按" + kw + @"（近30天）」的可用下载按钮，请确认该报表已生成' });
        })()";
    }

    static string BuildCompassFallbackDownloadCenterScript(string dim) {
        string kw = dim == "style" ? "款号" : (dim == "article" ? "货号" : "条码");
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const cleanLabel = (s) => (s || '').replace(/[\uE000-\uF8FF\s]/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                if (el.offsetParent !== null) return true;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const re = new RegExp('按" + kw + @"[（(]?近30天');
            const docs = [document];
            document.querySelectorAll('iframe').forEach((f) => { try { if (f.contentDocument) docs.push(f.contentDocument); } catch {} });
            // 若弹出了含当前报表名称的普通确认弹窗，点击确认
            for (const d of docs) {
                const dialogs = Array.from(d.querySelectorAll('[role=""dialog""],.el-dialog,.ant-modal')).filter(isVisible);
                for (const dlg of dialogs) {
                    const txt = compact(dlg.innerText || '');
                    if (!re.test(txt)) continue;
                    const confirmBtn = Array.from(dlg.querySelectorAll('button')).find((b) => /^(?:确认|确定|立即下载|生成报表)$/.test(cleanLabel(b.innerText)) && isVisible(b) && !b.disabled);
                    if (confirmBtn) {
                        confirmBtn.click();
                        return JSON.stringify({ action: 'CONFIRMED_DIALOG' });
                    }
                }
            }
            // 否则切换到左侧「下载中心」查找已生成的下载任务
            for (const d of docs) {
                const items = Array.from(d.querySelectorAll('a,button,[role=""menuitem""],[role=""link""],li,span,div')).filter((el) => isVisible(el) && cleanLabel(el.innerText) === '下载中心');
                const leaf = items.find((el) => !items.some((other) => other !== el && el.contains(other))) || items[0];
                if (leaf) {
                    leaf.click();
                    return JSON.stringify({ action: 'SWITCHED_DOWNLOAD_CENTER' });
                }
            }
            return JSON.stringify({ action: 'NONE' });
        })()";
    }

    static string BuildCompassSwitchSubMenuScript() {
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const cleanLabel = (s) => (s || '').replace(/[\uE000-\uF8FF\s]/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                if (el.offsetParent !== null) return true;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const docs = [document];
            document.querySelectorAll('iframe').forEach((f) => { try { if (f.contentDocument) docs.push(f.contentDocument); } catch {} });
            const allText = compact(docs.map((d) => (d.body ? d.body.innerText : '')).join('\n'));
            const targetLabel = allText.includes('我的报表') ? '下载中心' : '自助报表';
            for (const d of docs) {
                const items = Array.from(d.querySelectorAll('a,button,[role=""menuitem""],[role=""link""],li,span,div')).filter((el) => isVisible(el) && cleanLabel(el.innerText) === targetLabel);
                const leaf = items.find((el) => !items.some((other) => other !== el && el.contains(other))) || items[0];
                if (leaf) {
                    leaf.click();
                    return JSON.stringify({ switched: true, target: targetLabel });
                }
            }
            return JSON.stringify({ switched: false });
        })()";
    }

    public void Dispose() {
        if (disposed) return;
        disposed = true;
        keepaliveTimer.Stop();
        keepaliveTimer.Dispose();
        compassLoginWatchTimer.Stop();
        compassLoginWatchTimer.Dispose();
        jstLoginWatchTimer.Stop();
        jstLoginWatchTimer.Dispose();
        foreach (var win in windows.Values.ToArray()) {
            try { if (win != null && !win.IsDisposed) win.Dispose(); } catch { }
        }
        windows.Clear();
    }

    /// <summary>桌面端 --self-test 自动化断言：校验白名单、保活抖动区间与协议校验。</summary>
    public static void SelfTest() {
        foreach (string p in LocalSessionPolicy.Platforms) {
            if (!LocalSessionPolicy.IsValidPlatform(p)) throw new Exception("Platform validation failed: " + p);
            if (!LocalSessionPolicy.IsAllowedPlatformUrl(p, LocalSessionPolicy.EntryUrl(p))) {
                throw new Exception("Platform entry URL rejected: " + p);
            }
            if (LocalSessionPolicy.IsAllowedPlatformUrl(p, "https://evil.test/")) {
                throw new Exception("Untrusted platform URL accepted: " + p);
            }
        }
        var rng = new Random(42);
        for (int i = 0; i < 30; i++) {
            int mins = LocalSessionPolicy.NextKeepaliveMinutes(rng);
            if (mins < LocalSessionPolicy.MinKeepaliveMinutes || mins > LocalSessionPolicy.MaxKeepaliveMinutes) {
                throw new Exception("Keepalive jitter out of range");
            }
        }
        var j = new JavaScriptSerializer();
        var okStatus = AssistantForm.D(j.DeserializeObject(j.Serialize(new { channel = "xuti-desktop", action = "local-session-status", id = Guid.NewGuid().ToString("D") })));
        LocalSessionPolicy.ValidateMessage(okStatus, "local-session-status", ShellPolicy.Origin, ShellPolicy.Origin);
        var okToggle = AssistantForm.D(j.DeserializeObject(j.Serialize(new { channel = "xuti-desktop", action = "local-session-keepalive-toggle", id = Guid.NewGuid().ToString("D"), platform = "compass", enabled = true })));
        LocalSessionPolicy.ValidateMessage(okToggle, "local-session-keepalive-toggle", ShellPolicy.Origin, ShellPolicy.Origin);
        bool rejected = false;
        try {
            var bad = AssistantForm.D(j.DeserializeObject(j.Serialize(new { channel = "xuti-desktop", action = "local-session-open", id = Guid.NewGuid().ToString("D"), platform = "unknown" })));
            LocalSessionPolicy.ValidateMessage(bad, "local-session-open", ShellPolicy.Origin, ShellPolicy.Origin);
        } catch { rejected = true; }
        if (!rejected) throw new Exception("Invalid local session platform accepted");
        string wrappedSample = Regex.Replace("按条码（近3\r\n0天）按货号（近3\n0天）按款号（近30天）", @"\s+", "");
        if (!Regex.IsMatch(wrappedSample, @"按款号[（(]?近30天") ||
            !Regex.IsMatch(wrappedSample, @"按货号[（(]?近30天") ||
            !Regex.IsMatch(wrappedSample, @"按条码[（(]?近30天")) {
            throw new Exception("Wrapped compass report name matching failed");
        }
        string dlScript = BuildCompassDownloadDimScript("barcode");
        if (dlScript.IndexOf("按条码", StringComparison.Ordinal) < 0) {
            throw new Exception("Compass download script missing target dimension");
        }
        string exportClickScript = BuildJstClickExportScript("click");
        string exportHoverScript = BuildJstClickExportScript("hover");
        string exportSplitScript = BuildJstClickExportScript("split_arrow");
        if (exportClickScript.IndexOf("导出记录", StringComparison.Ordinal) < 0 ||
            exportHoverScript.IndexOf("pointerover", StringComparison.Ordinal) < 0 ||
            exportSplitScript.IndexOf("ant-btn-group", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan export button scripts invalid");
        }
        string cleanupScript = BuildJstCleanupOverlaysScript();
        if (cleanupScript.IndexOf("Escape", StringComparison.Ordinal) < 0 ||
            cleanupScript.IndexOf("notification-notice-close", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan cleanup overlays script invalid");
        }
        string exportMenuScript = BuildJstClickExportMenuScript();
        if (exportMenuScript.IndexOf("导出库存", StringComparison.Ordinal) < 0 ||
            exportMenuScript.IndexOf("当前菜单仅见", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan export menu script missing 导出库存 target");
        }
        string resetScript = BuildJstResetScript();
        if (resetScript.IndexOf("重", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan reset script invalid");
        }
        string frameInspect = BuildJstFrameInspectScript("杭州序缇文化传媒有限公司", "序缇杭州总仓");
        if (frameInspect.IndexOf("stockInventoryManagement", StringComparison.Ordinal) < 0 ||
            frameInspect.IndexOf("hasResidualFilters", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan frame inspect script invalid");
        }
        string frameAction = BuildJstFrameActionScript("open_inventory", "杭州序缇文化传媒有限公司", "序缇杭州总仓");
        if (frameAction.IndexOf("商品库存", StringComparison.Ordinal) < 0 ||
            frameAction.IndexOf("在此处配置各视角的筛选项和列配置", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan frame action script invalid");
        }
        string fillScript = BuildJstFillStyleCodesScript("XFW28X31990L");
        if (fillScript.IndexOf("_valueTracker", StringComparison.Ordinal) < 0 ||
            fillScript.IndexOf("beforeFirstRow", StringComparison.Ordinal) < 0 ||
            fillScript.IndexOf("XFW28X31990L", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan React fill script invalid");
        }
        string netMonScript = BuildJstInstallNetMonitorScript();
        if (netMonScript.IndexOf("__xutiJstNetMonitor", StringComparison.Ordinal) < 0 ||
            netMonScript.IndexOf("markSearchStart", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan net monitor script invalid");
        }
        string loadingScript = BuildJstLoadingStateScript();
        if (loadingScript.IndexOf("firstRow", StringComparison.Ordinal) < 0 ||
            loadingScript.IndexOf("errorText", StringComparison.Ordinal) < 0 ||
            loadingScript.IndexOf("searchPending", StringComparison.Ordinal) < 0 ||
            loadingScript.IndexOf("reqObserved", StringComparison.Ordinal) < 0 ||
            loadingScript.IndexOf("idleMs", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan loading state script missing required fields");
        }
        string capScript = BuildJstInspectInputCapacityScript();
        if (capScript.IndexOf("maxLength", StringComparison.Ordinal) < 0 ||
            capScript.IndexOf("maxCount", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan capacity script missing maxLength or maxCount");
        }
        string verifySearch = BuildJstVerifyAndClickSearchScript("XFW28X31990L");
        if (verifySearch.IndexOf("execCommand", StringComparison.Ordinal) < 0 ||
            verifySearch.IndexOf("truncated", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan verify search script invalid");
        }
        string exactSwitch = BuildJstSwitchExactModeScript(false);
        if (exactSwitch.IndexOf("isExact", StringComparison.Ordinal) < 0 ||
            exactSwitch.IndexOf("模", StringComparison.Ordinal) < 0 ||
            exactSwitch.IndexOf("精", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan exact mode switch script invalid");
        }
    }
}
}
