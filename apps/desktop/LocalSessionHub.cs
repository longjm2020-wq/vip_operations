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

    TaskCompletionSource<CapturedDownload> downloadWaiter;
    bool pageLoaded;
    bool initialized;

    public sealed class CapturedDownload {
        public string FileName;
        public string FilePath;
        public byte[] Bytes;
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
        // 确保尚未 Show() 的隐藏窗口也具备完整布局尺寸，避免 WebView2 视口为 0 导致表格严重折行或菜单折叠
        SuspendLayout();
        int layoutW = Math.Max(ClientSize.Width, 1260);
        int layoutH = Math.Max(ClientSize.Height, 820);
        topBar.Bounds = new Rectangle(0, 0, layoutW, topBar.Height);
        web.Bounds = new Rectangle(0, topBar.Height, layoutW, Math.Max(layoutH - topBar.Height, 760));
        ResumeLayout(true);
        PerformLayout();
        try {
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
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
        return await web.CoreWebView2.ExecuteScriptAsync(script);
    }

    public Task<CapturedDownload> BeginDownloadCapture() {
        var tcs = new TaskCompletionSource<CapturedDownload>();
        downloadWaiter = tcs;
        return tcs.Task;
    }

    public void EndDownloadCapture() {
        downloadWaiter = null;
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
            string raw = await win.EvalAsync(@"(() => {
                const href = location.href || '';
                const collectDocs = (root, out, depth) => {
                    if (!root || depth > 4) return;
                    out.push(root);
                    try {
                        root.querySelectorAll('iframe').forEach((f) => {
                            try { if (f.contentDocument) collectDocs(f.contentDocument, out, depth + 1); } catch {}
                        });
                    } catch {}
                };
                const docs = [];
                collectDocs(document, docs, 0);
                const text = docs.map((d) => (d.body && d.body.innerText ? d.body.innerText : '')).join('\n').replace(/\s+/g, '');
                const hasLoginIframe = Array.from(document.querySelectorAll('iframe')).some((f) => {
                    const src = (f.getAttribute('src') || f.src || '').toLowerCase();
                    return /open\.weixin\.qq\.com|login\.dingtalk\.com|oapi\.dingtalk\.com|\/login|passport/.test(src);
                });
                const isLogin = /login|passport|signin/i.test(href) ||
                    (text.includes('密码登录') && (text.includes('扫码登录') || text.includes('忘记密码'))) ||
                    (hasLoginIframe && !text.includes('聚水潭首页') && !text.includes('商品库存'));
                const hasErp = /erp321\.com|jushuitan\.com/i.test(location.hostname) && !isLogin && (
                    text.includes('聚水潭首页') ||
                    text.includes('商品库存') ||
                    text.includes('杭州') ||
                    text.includes('序缇') ||
                    text.includes('序堤') ||
                    (text.includes('订单') && text.includes('商品') && text.includes('仓库'))
                );
                return JSON.stringify({ isLogin, hasErp, href });
            })()");
            var d = ParseEvalJson(raw);
            bool isLogin = d != null && Object.Equals(d.ContainsKey("isLogin") ? d["isLogin"] : false, true);
            bool hasErp = d != null && Object.Equals(d.ContainsKey("hasErp") ? d["hasErp"] : false, true);
            if (!isLogin && hasErp) {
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
            await Task.Delay(800);
            last = await ProbePlatformLoginAsync(win, "jushuitan");
        }
        return last;
    }

    /// <summary>等待聚水潭商品库存表格加载动画结束，并返回页面记录条数（未知时返回 -1）。</summary>
    async Task<int> WaitJstLoadingDoneAsync(LocalPlatformWindow win, int maxWaitMs) {
        var sw = Stopwatch.StartNew();
        int lastCount = -1;
        await Task.Delay(600);
        while (sw.ElapsedMilliseconds < maxWaitMs) {
            string raw = await win.EvalAsync(BuildJstLoadingStateScript());
            var d = ParseEvalJson(raw);
            bool spinning = d != null && Object.Equals(d.ContainsKey("spinning") ? d["spinning"] : false, true);
            if (d != null && d.ContainsKey("count") && d["count"] != null) {
                try { lastCount = Convert.ToInt32(d["count"]); } catch { }
            }
            if (!spinning && sw.ElapsedMilliseconds >= 1200) {
                return lastCount;
            }
            await Task.Delay(450);
        }
        return lastCount;
    }

    /// <summary>
    /// 聚水潭本机 WebView2 静默自动导出：
    /// 1. 后台核验登录态；仅未登录时弹出窗口并挂载自动收起监听；已登录立即隐藏窗口全程静默执行；
    /// 2. 后台多轮自动关闭新手提示、打开「商品库存」、通过左侧货主仓储切换器自动切换并核验「序缇杭州总仓」；
    /// 3. 重置一次筛选条件，按款号组自动切换「精确匹配」搜索并触发「导出 → 导出库存」，静默拦截原始文件回传。
    /// </summary>
    public async Task<object> RunLocalJushuitanExportAsync(string company, string warehouse, object[] rawGroups) {
        if (syncBusy) throw new InvalidOperationException("另一项本机同步任务正在运行，请等待完成后重试");
        syncBusy = true;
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

            var win = await GetOrCreateWindowAsync("jushuitan");
            string cur = win.CurrentUrl;
            if (String.IsNullOrEmpty(cur) || cur == "about:blank" || !LocalSessionPolicy.IsAllowedPlatformUrl("jushuitan", cur)) {
                await win.NavigateAndWaitAsync(LocalSessionPolicy.EntryUrl("jushuitan"), 30000);
            }

            var probe = await ProbeJstSettledAsync(win, 4500);
            if (!probe.Ready) {
                sessions["jushuitan"].Status = "LOGIN_REQUIRED";
                sessions["jushuitan"].Note = probe.Note;
                SaveState();
                win.BringToForeground("请先完成聚水潭登录，登录成功后窗口将自动隐藏并在后台静默切换「" + warehouse + "」完成同步。");
                StartJstLoginWatch();
                return new { status = "LOGIN_REQUIRED", note = "请先在弹出的本机聚水潭窗口完成登录，完成后窗口会自动隐藏并静默继续同步" };
            }

            // 已确认登录：立刻隐藏聚水潭面板，后续切仓、进商品库存与导出全程在后台静默执行
            StopJstLoginWatch();
            win.HideSilently();

            // 后台多轮状态机：自动关引导气泡 -> 打开「商品库存」 -> 自动切换并严格核验目标仓库
            var clickedKeys = new HashSet<string>(StringComparer.Ordinal);
            string prepStatus = "UNKNOWN";
            string prepNote = "后台未能自动进入聚水潭「商品库存」并确认「" + warehouse + "」，请稍后重试";
            for (int attempt = 0; attempt < 22; attempt++) {
                string prepRaw = await win.EvalAsync(BuildJstPrepareScopeScript(company, warehouse, clickedKeys));
                var prep = ParseEvalJson(prepRaw);
                prepStatus = prep != null ? AssistantForm.S(prep, "status") : "UNKNOWN";
                string candidateNote = prep != null ? AssistantForm.S(prep, "note") : "";
                if (!String.IsNullOrEmpty(candidateNote)) prepNote = candidateNote;

                if (prepStatus == "READY") break;
                if (prepStatus == "LOGIN_REQUIRED" || prepStatus == "WAREHOUSE_MISSING") break;
                if (prepStatus == "DISMISSED_TOUR") {
                    await Task.Delay(500);
                    continue;
                }
                if (prepStatus == "OPENED_PICKER") {
                    await Task.Delay(900);
                    continue;
                }
                if (prepStatus == "SWITCHED_WAREHOUSE") {
                    // 切仓后给聚水潭刷新视图留出充足稳定时间
                    await Task.Delay(2200);
                    continue;
                }
                if (prepStatus == "NAVIGATED") {
                    string key = prep != null ? AssistantForm.S(prep, "clickedKey") : "";
                    if (!String.IsNullOrEmpty(key)) clickedKeys.Add(key);
                    await Task.Delay(1600);
                    continue;
                }
                if (prepStatus == "LOADING") {
                    await Task.Delay(1100);
                    continue;
                }
                await Task.Delay(900);
            }

            if (prepStatus != "READY") {
                if (prepStatus == "LOGIN_REQUIRED") {
                    sessions["jushuitan"].Status = "LOGIN_REQUIRED";
                    sessions["jushuitan"].Note = prepNote;
                    SaveState();
                    win.BringToForeground(prepNote);
                    StartJstLoginWatch();
                    return new { status = "LOGIN_REQUIRED", note = prepNote };
                }
                // 已登录但后台暂未就绪：保持隐藏不打扰，返回清晰诊断提示供用户重试或核查权限
                win.HideSilently();
                return new { status = "NEEDS_USER", note = prepNote };
            }

            // 同步前重置一次历史筛选条件并等待表格稳定，避免残留旧筛选导致漏导
            string resetRaw = await win.EvalAsync(BuildJstResetScript());
            var resetRes = ParseEvalJson(resetRaw);
            if (resetRes != null && Object.Equals(resetRes.ContainsKey("clicked") ? resetRes["clicked"] : false, true)) {
                await WaitJstLoadingDoneAsync(win, 25000);
            }

            // 逐批精确匹配款号搜索并静默导出原始库存表格
            var exportedFiles = new List<object>();
            for (int idx = 0; idx < groups.Count; idx++) {
                string queryText = String.Join(",", groups[idx].ToArray());
                string searchRaw = await win.EvalAsync(BuildJstSearchScript(queryText));
                var searchRes = ParseEvalJson(searchRaw);
                if (searchRes == null || !Object.Equals(searchRes.ContainsKey("ok") ? searchRes["ok"] : false, true)) {
                    string errNote = searchRes != null ? AssistantForm.S(searchRes, "note") : "未能定位聚水潭「商品库存」款号筛选框";
                    win.HideSilently();
                    return new { status = "NEEDS_USER", note = errNote };
                }

                // 等待表格检索加载动画结束并读取命中条数
                int rowCount = await WaitJstLoadingDoneAsync(win, 45000);
                if (rowCount == 0) {
                    // 当前款号组在聚水潭中无匹配记录，直接跳过避免空导出超时
                    continue;
                }

                var dlTask = win.BeginDownloadCapture();
                try {
                    string expRaw = await win.EvalAsync(BuildJstClickExportScript());
                    var expRes = ParseEvalJson(expRaw);
                    if (expRes == null || !Object.Equals(expRes.ContainsKey("ok") ? expRes["ok"] : false, true)) {
                        string errNote = expRes != null ? AssistantForm.S(expRes, "note") : "未找到聚水潭「导出」按钮";
                        win.HideSilently();
                        return new { status = "NEEDS_USER", note = errNote };
                    }
                    // 若点击「导出」展开了含「导出库存」的二级菜单，自动点击确认下载
                    await Task.Delay(380);
                    if (!dlTask.IsCompleted) {
                        await win.EvalAsync(BuildJstClickExportMenuScript());
                    }

                    var done = await Task.WhenAny(dlTask, Task.Delay(65000));
                    if (done != dlTask) {
                        win.HideSilently();
                        return new { status = "NEEDS_USER", note = "等待聚水潭导出文件超时（65秒），请检查账号导出权限后重试" };
                    }
                    var file = await dlTask;
                    exportedFiles.Add(new {
                        fileName = file.FileName,
                        base64 = Convert.ToBase64String(file.Bytes)
                    });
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

    string BuildJstPrepareScopeScript(string company, string warehouse, HashSet<string> clickedKeys) {
        string cJson = json.Serialize(company);
        string wJson = json.Serialize(warehouse);
        string clickedJson = json.Serialize(clickedKeys.ToArray());
        return @"(() => {
            const company = " + cJson + @";
            const warehouse = " + wJson + @";
            const clicked = new Set(" + clickedJson + @");
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const normName = (s) => compact(s).replace(/序堤/g, '序缇');
            const targetCompany = normName(company);
            const targetWarehouse = normName(warehouse);
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const collectVisibleDocs = (root, out, depth) => {
                if (!root || depth > 4) return;
                out.push(root);
                try {
                    const frames = Array.from(root.querySelectorAll('iframe'));
                    for (const f of frames) {
                        if (!isVisible(f)) continue;
                        try {
                            if (f.contentDocument) collectVisibleDocs(f.contentDocument, out, depth + 1);
                        } catch {}
                    }
                } catch {}
            };
            const docs = [];
            collectVisibleDocs(document, docs, 0);
            const allText = docs.map((d) => normName(d.body ? d.body.innerText : '')).join('\n');

            // 1. 检测掉线回到登录页
            const href = location.href || '';
            if (/login|passport|signin/i.test(href) || (allText.includes('密码登录') && allText.includes('扫码登录'))) {
                return JSON.stringify({ status: 'LOGIN_REQUIRED', note: '本机聚水潭登录态已失效，请重新登录，完成后将自动隐藏并继续同步' });
            }

            // 2. 自动关闭聚水潭已知新手引导气泡，避免遮挡切仓与导出按钮
            const tours = [
                ['点击Logo图标，可快速搜索菜单！', '知道了'],
                ['当前是库存视角', '我知道了']
            ];
            for (const d of docs) {
                const body = compact(d.body ? d.body.innerText : '');
                for (const [tipText, btnText] of tours) {
                    if (!body.includes(compact(tipText))) continue;
                    const dismiss = Array.from(d.querySelectorAll('button,a,span,div')).find((el) => isVisible(el) && compact(el.innerText) === compact(btnText));
                    if (dismiss) {
                        dismiss.click();
                        return JSON.stringify({ status: 'DISMISSED_TOUR', note: '已自动关闭聚水潭新手提示…' });
                    }
                }
            }

            // 3. 核验目标公司（页面仍在渲染时返回 LOADING 等待）
            if (!allText.includes(targetCompany)) {
                if (allText.length < 40) {
                    return JSON.stringify({ status: 'LOADING', note: '正在等待聚水潭主界面渲染完成…' });
                }
                return JSON.stringify({ status: 'LOGIN_REQUIRED', note: '尚未确认「' + company + '」，请在本机聚水潭窗口登录并确认公司' });
            }

            // 4. 识别是否已打开可见的「商品库存」页
            const findInventoryDoc = () => {
                for (const d of docs) {
                    const url = (d.location && d.location.href ? d.location.href : '');
                    const txt = compact(d.body ? d.body.innerText : '');
                    const hasExport = Array.from(d.querySelectorAll('button,a,[role=""button""]')).some((el) => isVisible(el) && /^导\s*出/.test((el.innerText || '').trim()));
                    if ((/\/stockInventoryManagement(?:\/|\?|$)/i.test(url) || (txt.includes('实际库存数') && txt.includes('商品编码'))) && hasExport) {
                        return d;
                    }
                }
                return null;
            };
            const invDoc = findInventoryDoc();
            if (!invDoc) {
                // 优先点击顶部已开启的「商品库存」标签页（Tab），再点击首页快捷图标或菜单入口
                const findExactLeaf = (d, label, selector) => {
                    const items = Array.from(d.querySelectorAll(selector)).filter((el) => isVisible(el) && compact(el.innerText) === label);
                    return items.find((el) => !items.some((other) => other !== el && el.contains(other))) || items[0] || null;
                };
                for (const d of docs) {
                    const tabHit = findExactLeaf(d, '商品库存', '[role=""tab""],.ant-tabs-tab,.el-tabs__item,[class*=""tab""] span,[class*=""tab""] a,[class*=""tab""] div');
                    if (tabHit) {
                        const rect = tabHit.getBoundingClientRect();
                        if (rect.top < 140) {
                            const key = 'tab:商品库存';
                            if (!clicked.has(key)) {
                                tabHit.click();
                                return JSON.stringify({ status: 'NAVIGATED', clickedKey: key, note: '正在后台切换到聚水潭「商品库存」标签页…' });
                            }
                        }
                    }
                }
                for (const d of docs) {
                    const entry = findExactLeaf(d, '商品库存', 'a,button,[role=""menuitem""],li,span,div');
                    if (entry) {
                        const key = 'entry:商品库存';
                        if (!clicked.has(key)) {
                            entry.click();
                            return JSON.stringify({ status: 'NAVIGATED', clickedKey: key, note: '正在后台打开聚水潭「商品库存」页面…' });
                        }
                    }
                }
                // 若当前在首页且未暴露二级菜单，尝试点击左侧主导航「商品」展开子菜单
                for (const d of docs) {
                    const navGoods = Array.from(d.querySelectorAll('a,button,[role=""menuitem""],li,span,div')).filter((el) => {
                        if (!isVisible(el) || compact(el.innerText) !== '商品') return false;
                        const r = el.getBoundingClientRect();
                        return r.left < 120;
                    });
                    const leaf = navGoods.find((el) => !navGoods.some((other) => other !== el && el.contains(other))) || navGoods[0];
                    if (leaf && !clicked.has('nav:商品')) {
                        leaf.click();
                        return JSON.stringify({ status: 'NAVIGATED', clickedKey: 'nav:商品', note: '正在后台展开聚水潭「商品」菜单…' });
                    }
                }
                return JSON.stringify({ status: 'LOADING', note: '正在后台等待聚水潭「商品库存」页面加载完成…' });
            }

            // 5. 严格判断左侧竖排货主仓储栏当前是否已是目标仓库（排除表格、弹窗与下拉列表）
            const pickerOverlaySelector = 'table,[role=""table""],[role=""grid""],[role=""option""],[role=""listbox""],[role=""menu""],[role=""dialog""],.goods-drawer,.ant-drawer,.goods-modal,.ant-modal,.goods-select-dropdown,.ant-select-dropdown,.goods-popover,.ant-popover';
            const isLeftVerticalScope = (el) => {
                if (!isVisible(el)) return false;
                const r = el.getBoundingClientRect();
                return r.left < 220 && r.width <= 150 && r.height > r.width && !el.closest(pickerOverlaySelector);
            };
            const hasConfirmedWarehouse = () => {
                for (const d of docs) {
                    const nodes = Array.from(d.querySelectorAll('*')).filter((el) => normName(el.textContent) === targetWarehouse && isLeftVerticalScope(el));
                    if (nodes.length > 0) return true;
                }
                return false;
            };
            if (hasConfirmedWarehouse()) {
                return JSON.stringify({ status: 'READY' });
            }

            // 6. 检查是否已经弹出了货主仓储选择列表并包含唯一目标仓库，直接点击切换
            const pickerCandidates = [];
            for (const d of docs) {
                const els = Array.from(d.querySelectorAll('a,button,li,span,div,[role=""option""],[role=""menuitem""]')).filter((el) => {
                    if (!isVisible(el)) return false;
                    if (normName(el.innerText) !== targetWarehouse) return false;
                    if (el.closest('table,[role=""table""],[role=""grid""]')) return false;
                    if (isLeftVerticalScope(el)) return false;
                    return true;
                });
                const leaves = els.filter((el) => !els.some((other) => other !== el && el.contains(other)));
                for (const leaf of leaves) pickerCandidates.push(leaf);
            }
            if (pickerCandidates.length === 1) {
                pickerCandidates[0].click();
                return JSON.stringify({ status: 'SWITCHED_WAREHOUSE', note: '已自动选择「' + warehouse + '」，正在等待页面切换完成…' });
            }
            if (pickerCandidates.length > 1) {
                // 优先取弹窗/下拉浮层内的唯一匹配项
                const inOverlay = pickerCandidates.filter((el) => Boolean(el.closest(pickerOverlaySelector)));
                if (inOverlay.length === 1) {
                    inOverlay[0].click();
                    return JSON.stringify({ status: 'SWITCHED_WAREHOUSE', note: '已自动选择「' + warehouse + '」，正在等待页面切换完成…' });
                }
                return JSON.stringify({ status: 'WAREHOUSE_MISSING', note: '货主仓储列表中「' + warehouse + '」选项不唯一，请检查仓库名称配置' });
            }

            // 7. 尚未弹出仓库列表：自动点击左侧竖排公司名（货主仓储切换入口）展开列表
            for (const d of docs) {
                const companyTriggers = Array.from(d.querySelectorAll('*')).filter((el) => {
                    if (normName(el.textContent) !== targetCompany) return false;
                    return isLeftVerticalScope(el);
                });
                const leaf = companyTriggers.find((el) => !companyTriggers.some((other) => other !== el && el.contains(other))) || companyTriggers[0];
                if (leaf) {
                    leaf.click();
                    return JSON.stringify({ status: 'OPENED_PICKER', note: '正在后台展开左侧货主仓储列表以切换「' + warehouse + '」…' });
                }
            }

            return JSON.stringify({ status: 'LOADING', note: '正在后台定位左侧货主仓储切换入口以确认「' + warehouse + '」…' });
        })()";
    }

    static string BuildJstResetScript() {
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const docs = [];
            const collect = (root, depth) => {
                if (!root || depth > 4) return;
                docs.push(root);
                try { root.querySelectorAll('iframe').forEach((f) => { if (isVisible(f)) { try { if (f.contentDocument) collect(f.contentDocument, depth + 1); } catch {} } }); } catch {}
            };
            collect(document, 0);
            for (const d of docs) {
                const body = compact(d.body ? d.body.innerText : '');
                if (!body.includes('商品编码') || !body.includes('实际库存数')) continue;
                const resetBtn = Array.from(d.querySelectorAll('button')).find((b) => isVisible(b) && /^重\s*置$/.test((b.innerText || '').trim()));
                if (resetBtn) {
                    resetBtn.click();
                    return JSON.stringify({ clicked: true });
                }
            }
            return JSON.stringify({ clicked: false });
        })()";
    }

    static string BuildJstLoadingStateScript() {
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const docs = [];
            const collect = (root, depth) => {
                if (!root || depth > 4) return;
                docs.push(root);
                try { root.querySelectorAll('iframe').forEach((f) => { if (isVisible(f)) { try { if (f.contentDocument) collect(f.contentDocument, depth + 1); } catch {} } }); } catch {}
            };
            collect(document, 0);
            let spinning = false;
            let count = -1;
            for (const d of docs) {
                const body = compact(d.body ? d.body.innerText : '');
                if (!body.includes('商品编码') && !body.includes('实际库存数')) continue;
                if (Array.from(d.querySelectorAll('.goods-spin-spinning,.ant-spin-spinning,.el-loading-mask')).some(isVisible)) {
                    spinning = true;
                }
                const matches = Array.from(body.matchAll(/共([\d,]+)条/g));
                if (matches.length === 1) {
                    const n = Number(matches[0][1].replace(/,/g, ''));
                    if (Number.isFinite(n)) count = n;
                }
            }
            return JSON.stringify({ spinning, count });
        })()";
    }

    string BuildJstSearchScript(string queryCodes) {
        string qJson = json.Serialize(queryCodes);
        return @"(() => {
            const queryText = " + qJson + @";
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const docs = [];
            const collect = (root, depth) => {
                if (!root || depth > 4) return;
                docs.push(root);
                try { root.querySelectorAll('iframe').forEach((f) => { if (isVisible(f)) { try { if (f.contentDocument) collect(f.contentDocument, depth + 1); } catch {} } }); } catch {}
            };
            collect(document, 0);
            const setInputValue = (el, val) => {
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
                if (setter) setter.call(el, val); else el.value = val;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            for (const d of docs) {
                const body = compact(d.body ? d.body.innerText : '');
                if (!body.includes('商品编码') || !body.includes('实际库存数')) continue;
                // 优先精确定位款式编码输入框 #i_id，并自动将模糊匹配切换为精确匹配
                let target = d.querySelector('#i_id');
                if (target && isVisible(target)) {
                    const wrapper = target.closest('.goods-input-affix-wrapper');
                    if (wrapper) {
                        const fuzzyBtn = Array.from(wrapper.querySelectorAll('button,[role=""button""]')).find((b) =>
                            isVisible(b) && /模糊匹配/.test(b.getAttribute('aria-label') || b.getAttribute('title') || b.innerText || '')
                        );
                        if (fuzzyBtn) fuzzyBtn.click();
                    }
                    ['#sku_id', '#supplier_sku_id', '#supplier_i_id'].forEach((sel) => {
                        const other = d.querySelector(sel);
                        if (other && other.value) setInputValue(other, '');
                    });
                } else {
                    const inputs = Array.from(d.querySelectorAll('input,textarea')).filter((el) => isVisible(el) && !el.disabled && !el.readOnly);
                    target = inputs.find((el) => /款式编码|商品编码|款号|请输入/.test(el.placeholder || el.getAttribute('aria-label') || ''));
                }
                if (!target) continue;
                setInputValue(target, queryText);
                // 取消表头全选，避免仅导出局部勾选行
                const headerCheck = d.querySelector('thead input[type=""checkbox""]');
                if (headerCheck && headerCheck.checked) headerCheck.click();
                const searchBtn = Array.from(d.querySelectorAll('button')).find((b) => isVisible(b) && /^搜\s*索$/.test((b.innerText || '').trim()));
                if (!searchBtn) return JSON.stringify({ ok: false, note: '未在聚水潭商品库存页找到「搜索」按钮' });
                searchBtn.click();
                return JSON.stringify({ ok: true });
            }
            return JSON.stringify({ ok: false, note: '未定位到聚水潭「商品库存」款式编码输入框，请稍后重试' });
        })()";
    }

    static string BuildJstClickExportScript() {
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const docs = [];
            const collect = (root, depth) => {
                if (!root || depth > 4) return;
                docs.push(root);
                try { root.querySelectorAll('iframe').forEach((f) => { if (isVisible(f)) { try { if (f.contentDocument) collect(f.contentDocument, depth + 1); } catch {} } }); } catch {}
            };
            collect(document, 0);
            for (const d of docs) {
                const body = compact(d.body ? d.body.innerText : '');
                if (!body.includes('商品编码') && !body.includes('实际库存数')) continue;
                const btns = Array.from(d.querySelectorAll('button,a,[role=""button""]')).filter(isVisible);
                const exportBtn = btns.find((el) => /^导\s*出/.test((el.innerText || '').trim()));
                if (exportBtn) {
                    exportBtn.click();
                    return JSON.stringify({ ok: true });
                }
            }
            return JSON.stringify({ ok: false, note: '未找到聚水潭「导出」按钮，请确认当前账号拥有库存导出权限' });
        })()";
    }

    static string BuildJstClickExportMenuScript() {
        return @"(() => {
            const compact = (s) => (s || '').replace(/\s+/g, '');
            const isVisible = (el) => {
                if (!el) return false;
                const view = (el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
                const cs = view.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                return !!(r && r.width > 0 && r.height > 0);
            };
            const docs = [];
            const collect = (root, depth) => {
                if (!root || depth > 4) return;
                docs.push(root);
                try { root.querySelectorAll('iframe').forEach((f) => { if (isVisible(f)) { try { if (f.contentDocument) collect(f.contentDocument, depth + 1); } catch {} } }); } catch {}
            };
            collect(document, 0);
            for (const d of docs) {
                const items = Array.from(d.querySelectorAll('li,a,button,span,div,[role=""menuitem""]')).filter((el) => isVisible(el) && compact(el.innerText) === '导出库存');
                const leaf = items.find((el) => !items.some((other) => other !== el && el.contains(other))) || items[0];
                if (leaf) {
                    leaf.click();
                    return JSON.stringify({ clicked: true });
                }
            }
            return JSON.stringify({ clicked: false });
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
        string exportMenuScript = BuildJstClickExportMenuScript();
        if (exportMenuScript.IndexOf("导出库存", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan export menu script missing 导出库存 target");
        }
        string resetScript = BuildJstResetScript();
        if (resetScript.IndexOf("重", StringComparison.Ordinal) < 0) {
            throw new Exception("Jushuitan reset script invalid");
        }
    }
}
}
