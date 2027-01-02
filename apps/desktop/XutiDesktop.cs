// .NET Framework 4.8 / C# 5. No listener, shell runner, clipboard reader or browser-profile access.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;
using System.Linq;

namespace XutiDesktop {
static class Program {
    internal const string WakeEventName = @"Local\XutiDesktopAssistantWake";
    internal static bool TryWakeExistingInstance() {
        try {
            System.Threading.EventWaitHandle existing;
            if (System.Threading.EventWaitHandle.TryOpenExisting(WakeEventName, out existing)) {
                using (existing) existing.Set();
                return true;
            }
        } catch {}
        return false;
    }
    [STAThread] static int Main(string[] args) {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        if(args.Length==1 && args[0]=="--environment-check")return MachineSetup.Report();
        if(args.Length==1 && args[0]=="--enable-child-session")return MachineSetup.EnableChild();
        if(args.Length==1 && args[0]=="--run-file-plan")return FilePlanRunner.ChildMain(false);
        if(args.Length==1 && args[0]=="--self-test-file-plan")return FilePlanRunner.ChildMain(true);
        if(args.Length==1 && args[0]=="--mcp-stdio")return LocalMcpBridge.RunStdioMain();
        if (args.Length >= 4 && args[0] == "--apply-update") return DesktopUpdater.ApplyUpdateMain(args);
        if (args.Length == 1 && args[0] == "--self-test") return Native.SelfTest() + ShellPolicy.SelfTest() + LocalPythonRunner.SelfTest() + AssistantForm.ConnectionSelfTest() + MachineSetup.SelfTest() + SubscriptionEngines.SelfTest() + DesktopCopilotEngine.SelfTest() + DesktopSkillCache.SelfTest() + DesktopLocalPlanner.SelfTest() + DesktopLivePerception.SelfTest() + DesktopOfflineAsr.SelfTest() + PortableSkillsSetup.SelfTest();
        if (args.Length == 1 && args[0] == "--runtime-check") return DesktopShell.CheckRuntime();
        if (args.Length == 1 && args[0]=="--self-test-independent-browser")return IndependentBrowser.TestWebView();
        if (args.Length == 1 && args[0]=="--self-test-chrome-devtools")return ChromeDevToolsBridge.LiveSelfTest();
        if (args.Length == 2 && args[0] == "--ui-preview") { Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false); return AssistantForm.Preview(args[1]); }
        if(!IsolatedWindows.Configure(args))return 1;
        string updatedFromDir = null, updatedVersion = null;
        if (args.Length >= 3 && args[0] == "--updated-from") { updatedFromDir = args[1]; updatedVersion = args[2]; }
        bool first;
        using (var mutex = new System.Threading.Mutex(true, "Local\\XutiDesktopAssistant", out first)) {
            if (!first) {
                if (!IsolatedWindows.Child && TryWakeExistingInstance()) return 0;
                MessageBox.Show("小序已经运行，请切换至已打开的窗口。");
                return 1;
            }
            Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
            using(var pulse=new System.Windows.Forms.Timer{Interval=500}) {
                pulse.Tick+=(s,e)=>{ if(!IsolatedWindows.Alive)Application.Exit(); };
                if(IsolatedWindows.Child)pulse.Start();
                if(IsolatedWindows.Child){
                    using(var worker=new AssistantForm()){
                        worker.Text="小序 · AI 桌面接单";
                        worker.Shown+=async(s,e)=>await ChildWorker.Listen(worker);
                        Application.Run(worker);
                    }
                }else Application.Run(new DesktopShell(updatedFromDir, updatedVersion));
            }
        }
        return 0;
    }
}
sealed class ApiFailure : Exception {
    public readonly int Status;
    public readonly string Code, RequestId, Diagnostic;
    public ApiFailure(int status, string text) : this(status,text,"CONNECTION_CHECK","") { }
    ApiFailure(int status,string text,string code,string requestId) : base(text+Details(status,code,requestId)) {
        Status=status;Code=code;RequestId=requestId;Diagnostic=Details(status,code,requestId);
    }
    static string Details(int status,string code,string requestId) {
        return "（诊断："+code+" / HTTP "+status+(requestId.Length>0?" / 请求 "+requestId:"")+"）";
    }
    static readonly Dictionary<string,string> Messages=new Dictionary<string,string> {
        {"UNAUTHENTICATED","本机连接已失效，请点击「操作本机」重新连接。"},
        {"DEVICE_REVOKED","电脑连接已断开或过期，请点击「操作本机」重新连接。"},
        {"PAIR_EXPIRED","配对码已失效，请在网站重新生成。"},
        {"DEVICE_LIMIT","最多连接5台电脑，请先断开不用的设备。"},
        {"DEVICE_OFFLINE","电脑暂时离线，请检查本机助手连接。"},
        {"DESKTOP_BUSY","这台电脑已有任务，请完成或停止后再发送。"},
        {"REQUEST_CONFLICT","任务标识已被使用，请刷新网站任务状态。"},
        {"VALIDATION_ERROR","电脑画面或操作参数校验失败，请更新桌面端后核对任务。"},
        {"WINDOW_CHANGED","操作窗口已变化，请在本机核对窗口后继续。"},
        {"AUTHORIZATION_CHANGED","跨窗口授权已变化，请在本机核对后继续。"},
        {"DESKTOP_PLANNING","当前窗口仍在分析，请稍后核对任务状态。"},
        {"AI_NOT_READY","智能服务尚未启用或验证，请管理员检查服务配置。"},
        {"VISION_REQUIRED","所选模型不支持识图，请在网站选择支持图片输入的模型。"},
        {"INVALID_IMAGE","窗口画面格式校验失败，请重新核对窗口后继续。"},
        {"DESKTOP_AI_ERROR","智能服务未返回有效操作，请核对服务状态后继续。"},
        {"DESKTOP_PROVIDER_BUDGET","智能服务已达到预算限制，请管理员检查额度后继续。"},
        {"DESKTOP_PROVIDER_CREDITS","智能服务余额不足，请管理员检查余额后继续。"},
        {"DESKTOP_PROVIDER_AUTH","智能服务凭据未通过验证，请管理员检查配置。"},
        {"DESKTOP_PROVIDER_PERMISSION","智能服务未允许调用所选模型，请管理员检查模型权限。"},
        {"DESKTOP_PROVIDER_POLICY","智能服务的调用规则阻止了本次请求，请核对任务与服务配置。"},
        {"DESKTOP_PROVIDER_PRIVACY","当前模型没有符合数据隐私要求的可用服务，请管理员核对模型与服务配置。"},
        {"DESKTOP_PROVIDER_REGION","智能服务当前区域不支持本次调用，请管理员检查配置。"},
        {"DESKTOP_PROVIDER_UNAVAILABLE","智能服务暂不可用，请稍后核对任务并继续。"},
        {"DESKTOP_PROVIDER_RATE_LIMIT","智能服务请求过于频繁，请稍后核对任务并继续。"},
        {"DESKTOP_PROVIDER_HTTP","智能服务未接受本次请求，请凭诊断编号检查服务状态。"},
        {"MODEL_UNAVAILABLE","所选模型当前不可用，请在网站刷新模型列表并重新选择。"},
        {"AI_MODEL_CAPABILITY","所选模型不支持电脑操作，请在网站重新选择已接通的识图模型。"},
        {"NOT_FOUND","电脑任务或连接不存在，请刷新网站任务状态。"},
        {"FORBIDDEN","当前操作未获允许，请核对账号权限和本机授权。"},
        {"INTERNAL_ERROR","网站处理未完成，请凭诊断编号检查服务状态。"},
        {"INVALID_RESPONSE","网站返回格式异常，请检查网站服务后重试。"}
    };
    public static ApiFailure FromResponse(int status,string code,string requestId,string message) {
        string text;
        if(!Messages.TryGetValue(code,out text)) {code="API_ERROR";text=status==429?"请求过于频繁，请稍后再试。":status>=500?"网站服务暂不可用，请稍后核对任务状态。":"电脑请求未完成，请核对网站任务状态。";}
        // Only a known application template may contribute a numeric provider status.
        // Arbitrary upstream messages, codes and response bodies are never displayed.
        if(code=="DESKTOP_AI_ERROR") {
            var match=Regex.Match(message??"","^智能服务暂不可用（HTTP ([1-5][0-9]{2})），任务已暂停$");
            if(match.Success)text="智能服务暂不可用（供应商 HTTP "+match.Groups[1].Value+"），请核对所选模型与服务状态。";
            else if(message=="操作指令格式无效")text="智能服务返回的操作指令格式无效，请核对模型后继续。";
            else if(message=="智能服务返回异常，任务已暂停")text="智能服务返回异常，任务已暂停，请核对模型后继续。";
        }
        Guid parsed;
        requestId=Guid.TryParseExact(requestId,"D",out parsed)?parsed.ToString():"";
        return new ApiFailure(status,text,code,requestId);
    }
}
sealed class WindowChoice {
    public string Id = Guid.NewGuid().ToString();
    public IntPtr Handle;
    public string Title, App;
    public int Pid;
    public long Started;
    public override string ToString() { return App + " · " + Title; }
}
sealed class Shot {
    public string ExplorerFolder;
    public string FileShortcut;
    public Native.PopupMenu Popup;
    public string Image, Controls;
    public int Width, Height;
    public Native.RECT Rect;
    public Rectangle InputBounds;
    public List<SomElementSnapshot> SomElements;
    public List<OcrToken> OcrTokens;
    public string OcrSummary;
    public string FrameHash;
}
sealed class AssistantForm : Form {
    const string Origin = "https://vip-web-production.up.railway.app";
    const string Base = Origin + "/api/v1/my-workspace/assistant/desktop/client/";
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 4000000 };
    readonly HttpClient http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = TimeSpan.FromSeconds(110) };
    readonly string folder = IsolatedWindows.DirectoryPath;
    readonly TextBox code = new TextBox { Width = 300, MaxLength = 32 };
    readonly Label connection = new Label { AutoSize = true, MaximumSize = new Size(580, 0) };
    readonly Label status = new Label { AutoSize = true, MaximumSize = new Size(580, 0), Text = "连接后等待网站发送任务。" };
    readonly Label instruction = new Label { AutoSize = true, MaximumSize = new Size(580, 0), Font = new Font("Microsoft YaHei UI", 11, FontStyle.Bold) };
    readonly ComboBox windows = new ComboBox { Width = 565, DropDownStyle = ComboBoxStyle.DropDownList };
    readonly Button allow = new Button { Text = "继续当前任务", AutoSize = true, Enabled = false, Visible = false };
    readonly Button manualAllow = new Button { Text = "允许本次任务", AutoSize = true, Enabled = false };
    readonly Button pause = new Button { Text = "暂停", AutoSize = true };
    readonly Button stop = new Button { Text = "停止", AutoSize = true };
    readonly Button authorization = new Button { Text = "授权跨窗口操作", AutoSize = true };
    readonly Label permission = new Label { AutoSize = true, MaximumSize = new Size(570, 0) };
    FlowLayoutPanel advancedPanel;
    readonly Timer timer = new Timer { Interval = 2000 };
    // One-shot continuation after an acknowledged step; heartbeat remains independent.
    readonly Timer nextStepTimer = new Timer { Interval = 20 };
    string nextStepTaskId="", nextStepConnection="";
    long nextStepEpoch;
    string token = "", owner = "", deviceId = "", taskId = "", approvedId = "", state = "";
    string authorizationId = "", activeAuthorizationId = "", autoAttemptedId = "";
    Native.WindowContinuation continuation;
    bool BoundTask { get { return task!=null && S(task,"previousTaskId").Length>0; } }
    void ForgetWindow() {
        if(continuation!=null)continuation.Dispose();
        continuation=null;
    }
    void RememberWindow(string id,WindowChoice window) {
        ForgetWindow();
        if(authorizationId.Length==0 || isolatedPreview)return;
        continuation=Native.WindowContinuation.Capture(id,authorizationId,window,BrowserOnly);
    }
    WindowChoice BoundWindow() {
        if(continuation==null || !continuation.Matches(S(task,"previousTaskId"),S(task,"boundWindowId"),authorizationId,BrowserOnly))
            throw new Exception("原窗口记录已失效，请重新指定要操作的窗口或网页。");
        continuation.Validate();
        return continuation.Window;
    }
    bool changingAuthorization;
    long permissionEpoch;
    public event Action Changed;
    public event Action IndependentStop;
    public event Action SetupRequested;
    public event Action WorkspaceRequested;
    public event Action SkydiveVoiceRequested;
    public event Action<string> SkydiveSpeakRequested;
    public event Action<string> SkydiveNewInstructionRequested;
    public bool HasActiveDesktopTask() {
        return taskId.Length > 0 && (state == "WAITING" || state == "RUNNING" || state == "PAUSED" || state == "NEEDS_USER");
    }
    // A restored child credential must match the current workbench account before polling.
    string confirmedChildDevice="";
    internal void AcceptChild(string id){
        if(!IsolatedWindows.Child || !IsolatedWindows.Alive || !Authorized || !EngineReady || id!=DeviceId)
            throw new InvalidOperationException("AI 桌面授权已变化。");
        confirmedChildDevice=id;
    }
    public bool Connected { get { return token.Length > 0; } }
    public bool Authorized { get { return Connected && authorizationId.Length > 0; } }
    public bool EngineReady { get { return !closing && inputHook!=null && stopKey!=null && timer.Enabled; } }
    public string EngineError { get; private set; }
    public string StopShortcut { get { return stopKey==null ? "" : stopKey.Shortcut; } }
    public bool CanShowReleaseNotice { get {
        if(working || allowing || pairing || changingAuthorization)return false;
        if(!Connected)return true;
        // A restored connection learns whether work is waiting from its first poll.
        return task!=null && (taskId.Length==0 || state=="DONE" || state=="FAILED" || state=="CANCELED" || state=="PAUSED" || state=="NEEDS_USER");
    } }
    public string DeviceId { get { return deviceId; } }
    bool started, pairing, isolatedPreview;
    WindowChoice selected;
    bool polling, working, armed, closing, allowing;
    bool liveDirectBusy;
    volatile bool liveDirectCancelRequested;
    bool manualPauseSent, manualPausePending;
    bool explicitTakeoverOnly = true;
    string followApp="";
    bool desktopOpenSent;
    bool manualTakeoverActive;
    bool serverFastDirectVision;
    readonly HashSet<string> usedSkillKeysInTask = new HashSet<string>(StringComparer.Ordinal);
    string pendingSkillKey = "", pendingSkillPrevHash = "";
    readonly HashSet<string> usedLiveKeysInTask = new HashSet<string>(StringComparer.Ordinal);
    string pendingLiveKey = "", pendingLivePrevHash = "";
    int consecutiveTextOnlySteps = 0;
    bool forceVisionNextStep = false;
    Dictionary<string, object> lastExecutedAction;
    string lastExecutedApp = "";
    bool lastStepOutcomeUncertainOrBlocked;
    bool TaskExplicitModel { get { return task != null && task.ContainsKey("explicitModel") && Object.Equals(task["explicitModel"], true); } }
    public Func<bool> ExternalAutomationActiveCheck;
    public event Action ExternalEscStopRequested;
    public event Action PlanSubmitted;
    public bool IsAutomationRunning {
        get { return !closing && taskId.Length > 0 && (state == "RUNNING" || (state == "WAITING" && (allowing || armed))); }
    }
    public bool IsManualTakeover {
        get { return !closing && manualTakeoverActive && taskId.Length > 0 && (state == "PAUSED" || state == "NEEDS_USER"); }
    }
    public string GetAutomationPipeState() {
        if (IsAutomationRunning) return "running";
        if (IsManualTakeover) return "takeover";
        return "idle";
    }
    bool observingForeground;
    DateTime foregroundInputAt;
    sealed class ForegroundInUse : Exception {}
    const string WaitingForForeground = "你可以继续使用电脑。原任务窗口回到前台并空闲后，小序会重新观察并继续。";
    long manualPauseVersion=-1;
    string manualPauseNote="", startFailureNote="", executingKind="";
    string nativeAttemptId="";
    string backgroundAttemptId="", previousVerificationId="";
    string desktopExplorerTaskId="";
    string wecomTaskId="";
    bool locatingWeCom;
    bool minimizedForTask;
    DateTime lastPhysicalInput;
    Native.ExplorerCopy fileCopy;
    string failureTaskId="", failureDiagnostic="";
    Action<Action> manualPauseDispatch;
    Func<WindowChoice> startWindowOverride;
    Func<string,Action,Task<WindowChoice>> notepadOverride;
    Func<Action,Action,Task<WindowChoice>> wecomOverride;
    Func<Dictionary<string,object>,Func<Task>,string,Task<int>> executeFolderBatch=Native.CreateDesktopFolders;
    Func<Dictionary<string,object>,string[],Func<Task>,System.Threading.CancellationToken,Native.FolderAttachment[],Task<int>> executeFileScript=(plan,steps,check,stop,sources)=>FilePlanRunner.Run(plan,steps,check,stop,null,sources);
    System.Threading.CancellationTokenSource folderPlanStop;
    bool localPythonSetupRunning, remoteFolderPicking, autoEnvWarmupTriggered;
    string lastPickFolderRequestId = "";
    readonly object localScriptPoolLock = new object();
    readonly Dictionary<string, System.Threading.CancellationTokenSource> activeLocalScripts = new Dictionary<string, System.Threading.CancellationTokenSource>();
    bool HasActiveLocalScripts {
        get {
            lock (localScriptPoolLock) { return activeLocalScripts.Count > 0; }
        }
    }
    int ActiveLocalScriptCount {
        get {
            lock (localScriptPoolLock) { return activeLocalScripts.Count; }
        }
    }
    long epoch;
    Dictionary<string, object> task;
    bool BrowserOnly { get { return task!=null&&task.ContainsKey("localBrowser")&&Object.Equals(task["localBrowser"],true); } }
    bool IsBackgroundCopy {get {return task!=null && S(task,"fileCopyMode")=="background";}}
    const string folderReceipt="file-copy-folder.bin";
    string ReadFolderReceipt() {return File.Exists(Path.Combine(folder,folderReceipt))?ReadProtected(folderReceipt):"";}
    string NativeAction { get { return task==null?"":S(task,"nativeAction"); } }
    bool IsFolderBatch {get {return Native.IsFolderBatchAction(NativeAction);}}
    readonly Dictionary<string, string> journal = new Dictionary<string, string>();
    Native.Hook inputHook;
    Native.StopKey stopKey;
    DateTime retryProtectionAt;

    public AssistantForm() {
        Text = "电脑任务"; Width = 650; Height = 590; MinimumSize = new Size(620, 510);
        StartPosition = FormStartPosition.CenterScreen; Font = new Font("Microsoft YaHei UI", 10);
        BackColor = Color.FromArgb(246, 247, 252);
        var layout = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoScroll = true, Padding = new Padding(20) };
        Controls.Add(layout);
        var title = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0, 0, 0, 12) };
        title.Controls.Add(new Label { Text = "本机操作", AutoSize = true, Font = new Font(Font.FontFamily, 17, FontStyle.Bold), Margin = new Padding(0, 0, 12, 0) });
        var back = new Button { Text = "返回工作台", AutoSize = true };
        back.Click += (s,e) => { if(WorkspaceRequested!=null) WorkspaceRequested(); };
        if(!IsolatedWindows.Child)title.Controls.Add(back);
        layout.Controls.Add(title);
        layout.Controls.Add(new Label { Text = IsolatedWindows.Child?"请在主工作台发送任务。首次连接时，请在这里确认 AI 桌面的操作权限。":"点击「操作本机」，首次允许并记住后，就可以在工作台直接说或输入任务。", AutoSize = true, MaximumSize = new Size(570, 0) });
        layout.Controls.Add(connection);
        layout.Controls.Add(permission);
        var setup = new Button { Text = "操作本机", AutoSize = true, Padding = new Padding(10, 5, 10, 5), Margin = new Padding(0, 10, 0, 10) };
        setup.Click += (s,e) => { if(SetupRequested!=null) SetupRequested(); };
        if(!IsolatedWindows.Child)layout.Controls.Add(setup);
        layout.Controls.Add(new Label { Text = "当前任务", AutoSize = true, Margin = new Padding(0, 18, 0, 5) });
        layout.Controls.Add(instruction); layout.Controls.Add(status);
        var controls = new FlowLayoutPanel { AutoSize = true };
        controls.Controls.Add(allow); controls.Controls.Add(pause); controls.Controls.Add(stop); layout.Controls.Add(controls);
        layout.Controls.Add(new Label { AutoSize = true, MaximumSize = new Size(570, 0), Margin = new Padding(0, 10, 0, 8), Text = "AI 桌面运行期间不会因主屏操作中断；如需手动处理请点击顶部「人工接管」，按 Esc 键可随时退出 AI 操作。" });
        var advancedToggle = new Button { Text = "高级设置 ▸", AutoSize = true, Margin = new Padding(0, 12, 0, 5) };
        var advanced = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false, Visible = false, MaximumSize = new Size(580, 0) };
        advancedPanel=advanced;
        advancedToggle.Click += (s,e) => { advanced.Visible = !advanced.Visible; advancedToggle.Text = advanced.Visible ? "收起高级设置 ▾" : "高级设置 ▸"; };
        layout.Controls.Add(advancedToggle); layout.Controls.Add(advanced);
        advanced.Controls.Add(new Label { Text = "连接其他浏览器：粘贴该账号生成的配对码", AutoSize = true, MaximumSize = new Size(570, 0) });
        var pairing = new FlowLayoutPanel { AutoSize = true };
        var pair = new Button { Text = "连接", AutoSize = true };
        var disconnect = new Button { Text = "断开本机", AutoSize = true };
        pairing.Controls.Add(code); pairing.Controls.Add(pair); pairing.Controls.Add(disconnect); advanced.Controls.Add(pairing);
        advanced.Controls.Add(authorization);
        advanced.Controls.Add(new Label { Text = "手动选择起始窗口（已记住允许时可自动选择）", AutoSize = true, Margin = new Padding(0, 18, 0, 5) });
        advanced.Controls.Add(windows);
        var buttons = new FlowLayoutPanel { AutoSize = true };
        var refresh = new Button { Text = "刷新窗口", AutoSize = true };
        buttons.Controls.Add(refresh); buttons.Controls.Add(manualAllow); advanced.Controls.Add(buttons);
        advanced.Controls.Add(new Label { AutoSize = true, MaximumSize = new Size(570, 0), Margin = new Padding(0, 14, 0, 0), Text = "手动允许时只操作选定窗口。记住允许后，新任务可自动选择已打开的普通应用和网页。允许在重启后保留，可随时撤销。\n\n操作画面、控件文字及窗口标题会交给智能服务处理，截图不保存。不要以管理员身份运行助手。" });
        pair.Click += async (s, e) => await Safe(async () => {
            pair.Enabled = false;
            try {
                await PairCode(code.Text.Trim());
            } finally { pair.Enabled = true; }
        });
        disconnect.Click += async (s,e) => await Safe(Disconnect);
        refresh.Click += (s,e) => { if (!armed) RefreshWindows(); };
        manualAllow.Click += async (s,e) => await Safe(AllowTask);
        allow.Click += async (s,e) => await Safe(async () => { if(!Authorized) throw new Exception("本机允许已撤销，请重新确认。"); await StartTask(true); });
        authorization.Click += async (s,e) => await Safe(ChangeAuthorization);
        pause.Click += async (s,e) => await Safe(async () => { LocalPause(); await Control("pause", "你已暂停操作"); });
        stop.Click += async (s,e) => await StopTask();
        timer.Tick += async (s,e) => {
            if(!EngineReady && DateTime.UtcNow>=retryProtectionAt) StartProtection();
            if(EngineReady && (!IsolatedWindows.Child ||
                (IsolatedWindows.Alive && Authorized && confirmedChildDevice==DeviceId)))await Poll();
        };
        nextStepTimer.Tick += async (s,e) => {
            if(!CanContinueStep(nextStepTaskId,nextStepConnection,nextStepEpoch)) { nextStepTimer.Stop(); return; }
            if(polling || working || allowing || changingAuthorization) return;
            nextStepTimer.Stop();
            // 常规连续步骤直接进入下一轮观察规划，省去多余的 /poll 网络往返
            if(selected != null && task != null && !IsFolderBatch && !IsBackgroundCopy &&
                D(task.ContainsKey("fileCopyVerification") ? task["fileCopyVerification"] : null).Count == 0) {
                working = true;
                RunStep(taskId, epoch);
                return;
            }
            await Poll();
        };
        Shown += (s,e) => { if(!isolatedPreview) StartEngine(); };
        FormClosing += (s,e) => Shutdown();
        SkydiveHud.SetHandlers(
            delegate(string note) {
                if (!closing && IsHandleCreated) BeginInvoke(new Action(async delegate() { await HandleHudSteer(note); }));
            },
            delegate(string question) {
                if (!closing && IsHandleCreated) BeginInvoke(new Action(async delegate() { await HandleHudPeekAsk(question); }));
            },
            delegate(string mode) {
                if (!closing && IsHandleCreated) BeginInvoke(new Action(async delegate() { await HandleHudSetMode(mode); }));
            },
            delegate(string cmd) {
                if (!closing && IsHandleCreated) BeginInvoke(new Action(async delegate() { await HandleHudControl(cmd); }));
            },
            delegate() {
                if (!closing && IsHandleCreated) BeginInvoke(new Action(delegate() {
                    if (SkydiveVoiceRequested != null) SkydiveVoiceRequested();
                }));
            },
            delegate(string speakText) {
                if (!closing && IsHandleCreated) BeginInvoke(new Action(delegate() {
                    if (SkydiveSpeakRequested != null) SkydiveSpeakRequested(speakText);
                }));
            }
        );
    }
    int ReadSteerCount(Dictionary<string, object> t) {
        if (t == null || !t.ContainsKey("copilotSummary")) return 0;
        var summary = D(t["copilotSummary"]);
        if (!summary.ContainsKey("steerNotes")) return 0;
        var arr = summary["steerNotes"] as System.Collections.IEnumerable;
        if (arr == null || summary["steerNotes"] is string) return 0;
        int count = 0;
        foreach (object item in arr) count++;
        return count;
    }
    void SyncSkydiveHud(bool autoReveal) {
        if (isolatedPreview || closing || !Visible || !IsHandleCreated) return;
        var hudState = new SkydiveHudState {
            TaskId = taskId ?? "",
            Status = state ?? "",
            ExecutionMode = (task != null && S(task, "executionMode").Length > 0) ? S(task, "executionMode") : "drive",
            Stage = (task != null && taskId.Length > 0) ? TaskStage(task) : "",
            Instruction = task != null ? S(task, "instruction") : "",
            Step = (task != null && task.ContainsKey("step")) ? Convert.ToInt32(task["step"]) : 0,
            WindowTitle = task != null ? S(task, "window") : "",
            SteerCount = ReadSteerCount(task)
        };
        bool shouldReveal = false;
        SkydiveHud.Update(hudState, shouldReveal);
        SkydiveHud.Hide();
    }
    async Task HandleHudSteer(string note) {
        if (String.IsNullOrEmpty(note) || closing) return;
        if (!HasActiveDesktopTask() || token.Length == 0) {
            if (SkydiveNewInstructionRequested != null) SkydiveNewInstructionRequested(note);
            return;
        }
        try {
            string id = taskId;
            var res = await Request("tasks/" + id + "/control", new { action = "steer", note = note, source = "hud" });
            if (closing || id != taskId) return;
            task = res;
            state = S(res, "status");
            status.Text = TaskStage(res);
            nextStepTimer.Stop();
            SyncSkydiveHud(false);
            ShowTaskControls();
            if (Changed != null) Changed();
            if (state == "RUNNING" && armed && !working) {
                working = true;
                RunStep(taskId, epoch);
            } else if (!polling) {
                await Poll();
            }
        } catch (Exception ex) {
            SkydiveHud.ShowAnswer("纠偏失败：" + FailureText(ex));
        }
    }
    async Task HandleHudPeekAsk(string question) {
        if (closing) return;
        if (token.Length == 0) {
            SkydiveHud.ShowAnswer("请先连接本机设备后再使用看屏问答。");
            return;
        }
        try {
            WindowChoice target = Native.LiveTargetWindow(Handle);
            if (target == null) target = selected;
            if (target == null) {
                SkydiveHud.ShowAnswer("未找到可查看的目标应用窗口，请先点一下要看的应用。");
                return;
            }
            var captured = await Native.ObserveWindow(target, null, false, false);
            var payload = new Dictionary<string, object> {
                { "question", question },
                { "image", captured.Image },
                { "width", captured.Width },
                { "height", captured.Height },
                { "window", target.Title ?? "" },
                { "application", target.App ?? "" },
                { "controls", captured.Controls ?? "" }
            };
            if (captured.SomElements != null && captured.SomElements.Count > 0) {
                payload["somElements"] = captured.SomElements.Select(el => el.ToPayload()).ToArray();
            }
            var res = await Request("live-ask", payload);
            string answer = S(res, "answer");
            if (answer.Length == 0) answer = "已完成看屏分析。";
            SkydiveHud.ShowAnswer(answer);
            if (res.ContainsKey("highlight")) {
                var hl = D(res["highlight"]);
                if (hl.Count > 0 && hl.ContainsKey("x") && hl.ContainsKey("y")) {
                    int hx = Convert.ToInt32(hl["x"]);
                    int hy = Convert.ToInt32(hl["y"]);
                    int hw = hl.ContainsKey("w") ? Math.Max(28, Convert.ToInt32(hl["w"])) : 120;
                    int hh = hl.ContainsKey("h") ? Math.Max(24, Convert.ToInt32(hl["h"])) : 48;
                    Rectangle ib = captured.InputBounds;
                    Rectangle rect = new Rectangle(
                        ib.Left + (int)Math.Round(hx * ib.Width / 1000.0),
                        ib.Top + (int)Math.Round(hy * ib.Height / 1000.0),
                        Math.Max(28, (int)Math.Round(hw * ib.Width / 1000.0)),
                        Math.Max(24, (int)Math.Round(hh * ib.Height / 1000.0))
                    );
                    if (hl.ContainsKey("elementId") && captured.SomElements != null) {
                        int eid = Convert.ToInt32(hl["elementId"]);
                        var match = captured.SomElements.FirstOrDefault(el => el.Id == eid);
                        if (match != null) rect = match.ScreenBounds;
                    }
                    string label = S(hl, "label");
                    if (label.Length == 0) label = "建议操作位置";
                    DesktopGuideOverlay.ShowHighlight(rect, "指点", label, S(hl, "stepHint"), "guide", 9000);
                }
            }
        } catch (Exception ex) {
            SkydiveHud.ShowAnswer("看屏失败：" + FailureText(ex));
        }
    }
    async Task HandleHudSetMode(string mode) {
        if (closing || !HasActiveDesktopTask() || token.Length == 0) return;
        try {
            string id = taskId;
            var res = await Request("tasks/" + id + "/control", new { action = "set_mode", executionMode = mode });
            if (closing || id != taskId) return;
            task = res;
            state = S(res, "status");
            status.Text = TaskStage(res);
            SyncSkydiveHud(false);
            ShowTaskControls();
            if (Changed != null) Changed();
        } catch (Exception ex) {
            SkydiveHud.ShowAnswer("切换模式失败：" + FailureText(ex));
        }
    }
    async Task HandleHudControl(string action) {
        if (closing) return;
        if (action == "stop") {
            await ExitAutomationByEscAsync();
            return;
        }
        if (action == "pause") {
            await RequestManualTakeoverAsync("你已从悬浮条暂停操作");
            return;
        }
        if (action == "resume") {
            await ResumeFromTakeoverAsync("你已从悬浮条继续操作");
        }
    }
    public void StartEngine() {
        if(started || closing) return;
        started=true;
        LoadSaved(); RefreshWindows();
        timer.Start();
        StartProtection();
    }
    string lastObservedFrameHash = "";
    string lastObservedTaskId = "";
    readonly MouseDeadbandGuard deadbandGuard = new MouseDeadbandGuard(90);
    readonly EscDoubleTapDetector escDoubleTap = new EscDoubleTapDetector(1000);
    void StartProtection() {
        if(closing || EngineReady) return;
        try {
            stopKey=new Native.StopKey(()=>{
                if(IndependentStop!=null)IndependentStop();
                LocalPause();
                BeginInvoke(new Action(async()=>await ExitAutomationByEscAsync()));
            });
            inputHook=new Native.Hook(null, () => {
                if (liveDirectBusy) {
                    liveDirectCancelRequested = true;
                }
                if (IsAutomationRunning || IsManualTakeover) {
                    LocalPause();
                    if (IsHandleCreated && !closing) {
                        BeginInvoke(new Action(async () => await ExitAutomationByEscAsync()));
                    }
                } else if (ExternalAutomationActiveCheck != null && ExternalAutomationActiveCheck()) {
                    if (IsHandleCreated && !closing) {
                        BeginInvoke(new Action(() => {
                            if (ExternalEscStopRequested != null) ExternalEscStopRequested();
                        }));
                    }
                }
            }, () => IsAutomationRunning || IsManualTakeover || liveDirectBusy || (ExternalAutomationActiveCheck != null && ExternalAutomationActiveCheck()));
            EngineError="";
            stop.Text="退出 (Esc / "+StopShortcut+")";
            status.Text=Connected?"正在接收电脑任务。":"连接后等待网站发送任务。";
        } catch(Exception ex) {
            ReleaseProtection();
            EngineError=ex.Message;
            retryProtectionAt=DateTime.UtcNow.AddSeconds(10);
            stop.Text="停止";
            status.Text=EngineError;
        }
        ShowConnection();
    }
    void ReleaseProtection() {
        if(inputHook!=null) { inputHook.Dispose(); inputHook=null; }
        if(stopKey!=null) { stopKey.Dispose(); stopKey=null; }
    }
    public async Task PairCode(string value) {
        if (pairing) throw new Exception("正在连接，请稍候。");
        if(IsolatedWindows.Child)confirmedChildDevice="";
        if (Connected) throw new Exception("本机已有连接。如需更换账号，请在电脑任务中先断开本机。");
        if (!Regex.IsMatch(value ?? "", "^[a-f0-9]{32}$")) throw new Exception("配对码格式不正确，请重新生成。");
        pairing = true;
        try {
            var data = await Request("pair", new { code = value, name = IsolatedWindows.DeviceName }, false);
            string nextToken = S(data,"token"), nextId = S(data,"deviceId"), nextOwner = S(data,"owner");
            Guid parsed;
            if (!Regex.IsMatch(nextToken,"^[a-f0-9]{64}$") || !Guid.TryParse(nextId,out parsed)) throw new Exception("连接返回无效。");
            SaveProtected("connection.bin",json.Serialize(new { token=nextToken, owner=nextOwner, deviceId=nextId, origin=Origin }));
        token=nextToken; owner=nextOwner; deviceId=nextId; authorizationId=""; permissionEpoch++;
            code.Clear(); ShowConnection();
        } finally { pairing=false; }
    }
    public async Task Disconnect() {
        ForgetWindow();
        bool hadGrant=authorizationId.Length>0;
        if(IndependentStop!=null)IndependentStop();
        LocalPause(); permissionEpoch++; authorizationId="";
        try {
            if(hadGrant && token.Length>0) await Request("authorization",new {enabled=false});
            if (taskId.Length > 0 && token.Length > 0) await Control("stop", "本机连接已断开");
        }
        finally {
            token=""; owner=""; deviceId=""; taskId=""; task=null; approvedId="";
            if (File.Exists(Path.Combine(folder,"connection.bin"))) File.Delete(Path.Combine(folder,"connection.bin"));
            ShowConnection(); status.Text="本机已断开。网站可撤销设备授权。";
        }
    }
    public async Task EndSession() {
        LocalPause();
        await Safe(async () => await Control("pause", "小序桌面端已退出，请重新打开并核对窗口后继续"));
    }
    public void Shutdown() {
        if(closing) return;
        closing=true; LocalPause(); timer.Stop();
        lock (localScriptPoolLock) {
            foreach (var kv in activeLocalScripts) {
                try { kv.Value.Cancel(); } catch {}
            }
        }
        ForgetWindow();
        ReleaseProtection();
        SkydiveHud.Shutdown();
    }
    protected override void Dispose(bool disposing) {
        if(disposing) { Shutdown(); timer.Dispose(); nextStepTimer.Dispose(); http.Dispose(); }
        base.Dispose(disposing);
    }
    void ShowConnection() {
        connection.Text = token.Length > 0 ? "已连接 · " + owner : "未连接本机";
        bool granted = authorizationId.Length > 0;
        permission.Text = granted ? (EngineReady ? "已记住本机授权，可在工作台直接发送电脑指令。" : "已记住本机授权，等待执行器就绪。") : "尚未允许自动操作；点击「操作本机」完成首次确认。";
        authorization.Text = granted ? "撤销本机操作授权" : "允许并记住本机操作";
        authorization.Enabled = Connected && !changingAuthorization;
        ShowTaskControls();
        if(Changed!=null) Changed();
    }
    void ShowTaskControls() {
        bool ready = EngineReady && task!=null && !working && !allowing && !changingAuthorization && new[]{"WAITING","PAUSED","NEEDS_USER"}.Contains(state);
        allow.Visible = Authorized && new[]{"PAUSED","NEEDS_USER"}.Contains(state);
        allow.Enabled = ready; manualAllow.Enabled = ready;
        manualAllow.Text = Authorized ? "从此窗口继续" : "允许本次任务";
    }
    void SaveConnection() {
        SaveProtected("connection.bin",json.Serialize(new { token, owner, deviceId, origin=Origin, authorizationId }));
    }
    void ClearExpiredConnection() {
        if(IndependentStop!=null)IndependentStop();
        ForgetWindow();
        LocalPause(); permissionEpoch++;
        token=""; owner=""; deviceId=""; authorizationId=""; activeAuthorizationId="";
        taskId=""; approvedId=""; state=""; task=null; autoAttemptedId=""; instruction.Text="";
        try { SaveConnection(); } catch { status.Text+=" 本机连接记录未能清理，请检查磁盘。"; }
        ShowConnection();
    }
    async Task<bool> ReconcileAuthorization(Dictionary<string,object> result) {
        if(changingAuthorization) return false;
        string remoteGrant=S(result,"authorizationId");
        if(authorizationId==remoteGrant) return true;
        changingAuthorization=true;
        try {
            if(IndependentStop!=null)IndependentStop();
            ForgetWindow();LocalPause(); authorizationId=""; SaveConnection(); ShowConnection();
            // Keep an old revoke serialized with consent so it cannot clear a new grant.
            // A server grant alone never elevates this local Windows user.
            if(remoteGrant.Length>0) { await Request("authorization",new {enabled=false}); return false; }
            return true;
        } finally { changingAuthorization=false; ShowConnection(); }
    }
    public async Task RefreshStatus() {
        if(token.Length==0 || closing || pairing || changingAuthorization) return;
        string connectionToken=token; long permissionVersion=permissionEpoch;
        try {
            var result=await Request("poll",new {statusOnly=true});
            if(token!=connectionToken || permissionVersion!=permissionEpoch || closing) return;
            await ReconcileAuthorization(result);
        } catch(ApiFailure e) {
            if(token!=connectionToken || permissionVersion!=permissionEpoch || closing) return;
            if(e.Status!=401 && e.Status!=403) throw;
            status.Text="本机连接已失效，请点击「操作本机」重新连接。";
            ClearExpiredConnection();
        } catch(HttpRequestException) {
            throw new ApiFailure(503,"暂时无法验证本机连接，原有连接已保留，请检查网络后重试。");
        } catch(TaskCanceledException) {
            throw new ApiFailure(503,"验证本机连接超时，原有连接已保留，请稍后重试。");
        }
    }
    public void TriggerImmediatePoll() {
        if (closing || !Connected || !EngineReady || polling || allowing || changingAuthorization) return;
        if (IsolatedWindows.Child && (!IsolatedWindows.Alive || !Authorized || confirmedChildDevice != DeviceId)) return;
        if (IsHandleCreated) {
            BeginInvoke(new Action(async delegate() {
                if (!closing && !polling && !allowing && !changingAuthorization) await Poll();
            }));
        }
    }
    public async Task<Dictionary<string, object>> LiveLaunchWhitelistAppAsync(string appKey) {
        if (closing || !Connected || !Authorized || !EngineReady) {
            throw new InvalidOperationException("请先在桌面端允许并记住本机操作授权后再秒开应用。");
        }
        if (!Native.IsWhitelistApp(appKey)) {
            throw new InvalidOperationException("不允许自动启动非白名单应用。");
        }
        return await Native.LiveLaunchAndVerifyWhitelistAppAsync(Handle, appKey);
    }
    public async Task<Dictionary<string, object>> ExecuteLiveDirectActionAsync(Dictionary<string, object> payload) {
        if (closing || !Connected || !Authorized || !EngineReady) {
            throw new InvalidOperationException("请先在桌面端开启「允许并记住本机操作」授权后再直接操控电脑。");
        }
        if (working) {
            throw new InvalidOperationException("当前有电脑任务正在执行，请等待完成或暂停后再操作。");
        }
        if (liveDirectBusy) {
            throw new InvalidOperationException("上一步直接操作尚未完成，请稍候。");
        }
        liveDirectBusy = true;
        liveDirectCancelRequested = false;
        try {
            return await Native.ExecuteLiveDirectActionAsync(Handle, payload, () => {
                if (closing || !Authorized || liveDirectCancelRequested) {
                    throw new InvalidOperationException("实况直接操作已被你中断。");
                }
            });
        } finally {
            liveDirectBusy = false;
            liveDirectCancelRequested = false;
        }
    }
    public async Task RequestAuthorization(string expectedDeviceId) {
        if(!Connected || deviceId!=expectedDeviceId) throw new Exception("本机连接已变化，请重新选择电脑。");
        if(changingAuthorization) throw new Exception("本机允许状态正在更新，请稍后再试。");
        // Repeated setup is idempotent; a web request can only open native consent, never revoke or silently grant.
        if(!Authorized) await ChangeAuthorization();
    }
    async Task ChangeAuthorization() {
        if (!Connected || changingAuthorization) return;
        bool enable = authorizationId.Length == 0;
        changingAuthorization=true; ShowConnection();
        string connectionToken=token;
        try {
            if (enable && !ConfirmAuthorization()) return;
            if(token!=connectionToken || !Connected || closing) return;
            ForgetWindow();permissionEpoch++; LocalPause();
            if (!enable) {
                if(IndependentStop!=null)IndependentStop();
                authorizationId="";
                // Always revoke remotely even if the local encrypted file cannot be written.
                Exception storageFailure=null;
                try { SaveConnection(); } catch(Exception e) { storageFailure=e; }
                Exception remoteFailure=null;
                try { await Request("authorization",new {enabled=false}); } catch(Exception e) { remoteFailure=e; }
                if(remoteFailure!=null) throw new Exception(storageFailure==null
                    ? "已在本机撤销，云端同步失败；联网后会重试，也可从网站撤销。"
                    : "本机已暂停，但撤销未能保存或同步；请在网站撤销授权后再重启客户端。");
                if(storageFailure!=null) throw new Exception("服务端已撤销授权，本机保存失败，请检查磁盘后重试。");
                status.Text="跨窗口授权已撤销，当前任务已暂停。";
            } else {
                var result=await Request("authorization",new {enabled=true});
                if(token!=connectionToken || closing) return;
                string grant=S(result,"authorizationId"); Guid parsed;
                if(!Guid.TryParse(grant,out parsed)) throw new Exception("授权返回无效，请更新网站和桌面端。");
                authorizationId=grant;
                bool saved=true;
                try { SaveConnection(); } catch { authorizationId=""; saved=false; }
                if(!saved) {
                    await Request("authorization",new {enabled=false});
                    throw new Exception("未能保存设备授权，请检查磁盘后重试。");
                }
                status.Text="已记住设备授权。你发送的新任务将自动开始，暂停的任务请点击继续。";
            }
        } finally { changingAuthorization=false; ShowConnection(); }
    }
    static Form AuthorizationDialog(string shortcut) {
        var dialog=new Form { Text="允许小序操作本机", Width=540, Height=290, StartPosition=FormStartPosition.CenterParent, FormBorderStyle=FormBorderStyle.FixedDialog, MaximizeBox=false, MinimizeBox=false, ShowInTaskbar=false, Font=new Font("Microsoft YaHei UI",10), AutoScaleMode=AutoScaleMode.Dpi };
            var text=new Label { Dock=DockStyle.Fill, Padding=new Padding(24,20,24,12), Text="按你的指令操作已打开的网页与应用，也可打开系统记事本。确认一次后记住本机。\n\n识屏操作会将画面、控件文字及窗口标题交给智能服务。登录、付款、发送和删除由你接手。\n\n随时可撤销；"+(String.IsNullOrEmpty(shortcut)?"可在电脑任务中点击停止。":shortcut+" 停止。") };
            var buttons=new FlowLayoutPanel { Dock=DockStyle.Bottom, Height=62, Padding=new Padding(18,10,18,10), FlowDirection=FlowDirection.RightToLeft };
            var accept=new Button { Text="允许并记住", Width=145, Height=36, DialogResult=DialogResult.Yes };
            var cancel=new Button { Text="取消", Width=100, Height=36, DialogResult=DialogResult.Cancel };
            buttons.Controls.Add(accept);buttons.Controls.Add(cancel);dialog.Controls.Add(text);dialog.Controls.Add(buttons);
            dialog.CancelButton=cancel;dialog.AcceptButton=cancel;dialog.ActiveControl=cancel;
        return dialog;
    }
    bool ConfirmAuthorization() {
        using(var dialog=AuthorizationDialog(StopShortcut)){
            if(IsolatedWindows.Child)dialog.Text="允许小序操作 AI 桌面 · "+owner;
            return dialog.ShowDialog(TopLevelControl ?? this)==DialogResult.Yes && IsolatedWindows.Alive;
        }
    }
    void SaveProtected(string name, string value) {
        Directory.CreateDirectory(folder);
        byte[] bytes = ProtectedData.Protect(Encoding.UTF8.GetBytes(value), null, DataProtectionScope.CurrentUser);
        string path = Path.Combine(folder, name), temp = path + ".tmp";
        File.WriteAllBytes(temp, bytes);
        if (File.Exists(path)) File.Replace(temp, path, null); else File.Move(temp, path);
    }
    string ReadProtected(string name) { return Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(Path.Combine(folder,name)), null, DataProtectionScope.CurrentUser)); }
    void LoadSaved() {
        try {
            var saved = D(json.DeserializeObject(ReadProtected("connection.bin")));
            if (S(saved,"origin") == Origin && Regex.IsMatch(S(saved,"token"),"^[a-f0-9]{64}$")) {
                token = S(saved,"token"); owner = S(saved,"owner"); deviceId=S(saved,"deviceId");
                Guid grant; if(Guid.TryParse(S(saved,"authorizationId"),out grant)) authorizationId=grant.ToString();
            }
        } catch { token = ""; }
        try { foreach(var pair in D(json.DeserializeObject(ReadProtected("commands.bin")))) journal[pair.Key] = Convert.ToString(pair.Value); } catch { }
    }
    void Record(string id, string outcome) {
        journal[id] = outcome;
        while(journal.Count > 256) journal.Remove(journal.Keys.First());
        SaveProtected("commands.bin", json.Serialize(journal));
    }
    async Task Safe(Func<Task> action) {
        try { await action(); } catch(Exception e) { status.Text = e.Message; }
    }
    async Task<Dictionary<string,object>> Request(string path, object payload, bool auth = true) {
        if (auth && token.Length == 0) throw new Exception("请先连接本机助手。");
        using(var req = new HttpRequestMessage(HttpMethod.Post, Base + path)) {
            if (auth) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            req.Content = new StringContent(json.Serialize(payload ?? new {}), Encoding.UTF8, "application/json");
            using(var response = await http.SendAsync(req)) {
                string body=await response.Content.ReadAsStringAsync();
                IEnumerable<string> ids;string requestId=response.Headers.TryGetValues("X-Request-Id",out ids)?ids.FirstOrDefault()??"":"";
                Dictionary<string,object> parsed;
                try { parsed=D(json.DeserializeObject(body)); }
                catch { throw ApiFailure.FromResponse((int)response.StatusCode,"INVALID_RESPONSE",requestId,""); }
                if(requestId.Length==0)requestId=S(parsed,"requestId");
                if (!response.IsSuccessStatusCode) {
                    var error = D(parsed.ContainsKey("error") ? parsed["error"] : null);
                    throw ApiFailure.FromResponse((int)response.StatusCode,S(error,"code"),requestId,S(error,"message"));
                }
                return D(parsed.ContainsKey("data") ? parsed["data"] : null);
            }
        }
    }
    string TaskStage(Dictionary<string,object> value) {
        string text=S(value,"stage");
        string state=S(value,"status");
        string prefix=state=="PAUSED"?"任务已暂停：":state=="NEEDS_USER"?"需要你接手：":"";
        if(prefix.Length>0 && taskId==failureTaskId && failureDiagnostic.Length>0 && !text.Contains(failureDiagnostic))text+=failureDiagnostic;
        return text.StartsWith(prefix,StringComparison.Ordinal)?text:prefix+text;
    }
    static string FailureText(Exception error) {
        if(error is HttpRequestException)return "网络连接中断，已停止本机输入；恢复后请核对任务并继续。";
        if(error is TaskCanceledException)return "网站请求超时，已停止本机输入；请核对任务状态后继续。";
        return error.Message.Substring(0,Math.Min(300,error.Message.Length));
    }
    async Task ReportStepFailure(string id,string connectionToken,long version,string commandId,Exception error) {
        if(!CurrentOperation(id,connectionToken,version))return;
        var api=error as ApiFailure;failureTaskId=id;failureDiagnostic=api==null?"":api.Diagnostic;
        string note=FailureText(error);status.Text=note;
        bool blocked=commandId.Length>0 && error is Native.InputNotSent;
        if(blocked) {
            try { Record(commandId,"blocked"); } catch { /* The previous uncertain record still prevents replay. */ }
        }
        if(commandId.Length>0)note=(blocked?"本步未发送输入。":"操作已中止，请核对窗口。")+note;
        note=note.Substring(0,Math.Min(300,note.Length));
        // The conditional handoff preserves a server/user pause or stop that won the race.
        var result=commandId.Length>0
            ? await Request("tasks/"+id+"/ack",new {commandId,outcome=blocked?"blocked":"uncertain",note})
            : await Request("tasks/"+id+"/control",new {action="handoff",startupFailure=true,note});
        if(!CurrentOperation(id,connectionToken,version))return;
        state=S(result,"status");task=result;status.Text=TaskStage(result);ShowTaskControls();
        if(state!="RUNNING") RestoreSelfAfterTask();
        SyncSkydiveHud(false);
        if(Changed!=null)Changed();
    }
    async Task Control(string action, string note) {
        if (taskId.Length == 0 || token.Length == 0) return;
        await Request("tasks/" + taskId + "/control", new { action, note });
    }
    void MinimizeSelfForTask() {
        if (isolatedPreview || closing || !Visible || WindowState == FormWindowState.Minimized) return;
        minimizedForTask = true;
        WindowState = FormWindowState.Minimized;
    }
    void RestoreSelfAfterTask() {
        if (isolatedPreview || closing || !minimizedForTask) return;
        minimizedForTask = false;
        if (WindowState == FormWindowState.Minimized) {
            if (IsolatedWindows.Child) WindowState = FormWindowState.Normal;
            else Native.ShowWindowAsync(Handle, 4); // SW_SHOWNOACTIVATE：恢复窗口但不抢占主桌面用户焦点
        }
    }
    void LocalPause() { nextStepTimer.Stop(); armed = false; followApp=""; desktopOpenSent=false; fileCopy=null; foregroundInputAt=DateTime.MinValue; observingForeground=false; deadbandGuard.Disarm(); escDoubleTap.Reset(); DesktopGuideOverlay.Clear(); epoch++; if(folderPlanStop!=null)folderPlanStop.Cancel(); }
    bool CurrentOperation(string id,string connectionToken,long version) {
        return !closing && id.Length>0 && id==taskId && token==connectionToken && version==epoch;
    }
    bool CanContinueStep(string id,string connectionToken,long version) {
        return CurrentOperation(id,connectionToken,version) && armed && state=="RUNNING" &&
            approvedId==id && activeAuthorizationId==authorizationId && !manualPausePending &&
            (!IsolatedWindows.Child || (IsolatedWindows.Alive && Authorized && confirmedChildDevice==DeviceId));
    }
    void QueueNextStep(string id,string connectionToken,long version) {
        if(!CanContinueStep(id,connectionToken,version)) return;
        nextStepTaskId=id;nextStepConnection=connectionToken;nextStepEpoch=version;
        nextStepTimer.Start();
    }
    bool ApplyStepReceipt(string id,string connectionToken,long version,Dictionary<string,object> receipt) {
        if(!CurrentOperation(id,connectionToken,version) || S(receipt,"id")!=id) return false;
        string nextState=S(receipt,"status");
        if(nextState.Length==0)return false;
        task=receipt;state=nextState;status.Text=TaskStage(receipt);
        followApp=S(receipt,"followApp");
        if(state!="RUNNING") { LocalPause(); RestoreSelfAfterTask(); }
        SyncSkydiveHud(false);
        return state=="RUNNING";
    }
    static int StepSettleMilliseconds(string mode) {
        if(mode=="guide")return 2400;
        if(mode=="dry_run")return 1600;
        return mode=="background"?130:180;
    }
    async Task WaitForFrameSettleAsync(WindowChoice target, string prevHash, string mode, string id, string connectionToken, long version) {
        int maxWait = StepSettleMilliseconds(mode);
        if (mode == "guide" || mode == "dry_run" || target == null || String.IsNullOrEmpty(prevHash)) {
            await Task.Delay(maxWait);
            return;
        }
        int elapsed = 0;
        while (elapsed < maxWait) {
            int slice = Math.Min(45, maxWait - elapsed);
            await Task.Delay(slice);
            elapsed += slice;
            if (!CurrentOperation(id, connectionToken, version) || !armed) return;
            if (elapsed >= 60) {
                try {
                    Rectangle b = Native.WindowCaptureBounds(target);
                    if (b.Width >= 32 && b.Height >= 32) {
                        using (var bmp = new Bitmap(9, 8))
                        using (var full = new Bitmap(b.Width, b.Height)) {
                            using (var gFull = Graphics.FromImage(full)) {
                                gFull.CopyFromScreen(b.Left, b.Top, 0, 0, b.Size);
                            }
                            using (var gSmall = Graphics.FromImage(bmp)) {
                                gSmall.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                                gSmall.DrawImage(full, new Rectangle(0, 0, 9, 8));
                            }
                            string nowHash = SomCollector.ComputeFrameHash(bmp);
                            if (SomCollector.HasFrameChanged(prevHash, nowHash, 2)) return;
                        }
                    }
                } catch { }
            }
        }
    }
    bool IsNonIntrusiveMode {
        get {
            string mode = task != null ? S(task, "executionMode") : "";
            return mode == "dry_run" || mode == "guide" || mode == "background";
        }
    }
    void TriggerExplicitPause(string note) {
        if (closing || manualPauseSent) return;
        manualPauseSent = true;
        manualPausePending = true;
        string id = taskId, connectionToken = token;
        manualPauseNote = note;
        if (allowing) startFailureNote = manualPauseNote;
        LocalPause();
        long version = epoch;
        manualPauseVersion = version;
        status.Text = note;
        Action send = async () => await Safe(async () => await ReportManualPause(id, connectionToken, version, note));
        if (manualPauseDispatch != null) manualPauseDispatch(send);
        else if (IsHandleCreated && !closing) BeginInvoke(send);
    }
    public async Task RequestManualTakeoverAsync(string note = null) {
        if (closing || taskId.Length == 0) return;
        manualTakeoverActive = true;
        RestoreSelfAfterTask();
        string msg = String.IsNullOrEmpty(note) ? "你已点击人工接管，当前由你控制桌面" : note;
        TriggerExplicitPause(msg);
        if (manualPauseDispatch == null && state == "RUNNING") {
            state = "PAUSED";
        }
        SyncSkydiveHud(false);
        ShowTaskControls();
        if (Changed != null) Changed();
        await Task.FromResult(0);
    }
    public async Task ResumeFromTakeoverAsync(string note = null) {
        manualTakeoverActive = false;
        if (closing || taskId.Length == 0) {
            if (Changed != null) Changed();
            return;
        }
        string msg = String.IsNullOrEmpty(note) ? "已交回 AI 桌面自动运行" : note;
        await Safe(async () => {
            await Control("resume", msg);
            if (!polling) await Poll();
        });
        SyncSkydiveHud(false);
        ShowTaskControls();
        if (Changed != null) Changed();
    }
    public async Task ExitAutomationByEscAsync() {
        manualTakeoverActive = false;
        if (closing) return;
        LocalPause();
        RestoreSelfAfterTask();
        if (taskId.Length > 0 && token.Length > 0) {
            await Safe(async () => {
                await Control("stop", "你已按 Esc 退出 AI 桌面操作");
                state = "CANCELED";
                status.Text = "已按 Esc 退出 AI 桌面操作";
            });
        }
        SyncSkydiveHud(false);
        ShowTaskControls();
        if (Changed != null) Changed();
    }
    void ManualInput(string reason) {
        lastPhysicalInput=DateTime.UtcNow;
        // 显式人工接管模式下：只要人工不主动点「人工接管」，主屏普通键鼠操作不再让路或中断 AI 自动运行
        if(explicitTakeoverOnly) return;
        if(locatingWeCom) return; // No desktop input is sent while locating. Check idle and the current claim before focusing.
        if(SkydiveHud.ContainsScreenPoint(Cursor.Position) || SkydiveHud.IsHudWindow(Native.ForegroundWindowHandle()) || AiAutomationBanner.ContainsScreenPoint(Cursor.Position) || AiAutomationBanner.IsBannerWindow(Native.ForegroundWindowHandle())) return;
        if(backgroundAttemptId.Length>0 || (fileCopy!=null && fileCopy.PasteIssued && working))return;
        if((!armed && !allowing) || closing || manualPauseSent) return;
        // 预演 / 画圈引导 / 后台无鼠标模式不独占用户键鼠，普通键鼠操作不触发自动暂停（Esc 与停止热键仍随时退出）
        if(IsNonIntrusiveMode) return;
        // 用户刚发完指令在小序桌面端窗口内轻滑滚轮浏览消息时（尚未真正发送键鼠动作），不误杀任务
        if(reason=="检测到你滚动鼠标" && String.IsNullOrEmpty(executingKind) && Native.IsSelfForeground()) return;
        if(CanYieldForeground && (!working || observingForeground)) {
            foregroundInputAt=DateTime.UtcNow;
            status.Text=WaitingForForeground;
            return;
        }
        string note=reason+(executingKind=="type" ? "；文字输入已暂停，请核对已输入部分后继续" : "，已暂停");
        TriggerExplicitPause(note);
    }
    async Task ReportManualPause(string id,string connectionToken,long version,string note) {
        try {
            if(!CurrentOperation(id,connectionToken,version)) return;
            var result=await Request("tasks/"+id+"/control",new {action="pause",note});
            if(!CurrentOperation(id,connectionToken,version)) return;
            state=S(result,"status");task=result;status.Text=TaskStage(result);ShowTaskControls();
            if(Changed!=null)Changed();
        } finally {
            if(manualPauseVersion==version)manualPausePending=false;
        }
    }
    async Task ReportStartFailure(string id,string connectionToken,long version,string note) {
        if(!CurrentOperation(id,connectionToken,version))return;
        var payload=new Dictionary<string,object>{{"action","handoff"},{"startupFailure",true},{"note",note.Substring(0,Math.Min(300,note.Length))}};
        if(nativeAttemptId.Length>0)payload["attemptId"]=nativeAttemptId;
        var result=await Request("tasks/"+id+"/control",payload);
        if(!CurrentOperation(id,connectionToken,version))return;
        // A failed claim which never reached the server performed no local action.
        if(nativeAttemptId.Length>0 && S(result,"status")=="WAITING")autoAttemptedId="";
        state=S(result,"status");task=result;status.Text=TaskStage(result);startFailureNote="";ShowTaskControls();
        if(state!="RUNNING") RestoreSelfAfterTask();
        if(Changed!=null)Changed();
    }
    async Task StopTask() { LocalPause(); RestoreSelfAfterTask(); await Safe(async () => { await Control("stop", "你已停止操作"); status.Text = "已停止"; }); }
    void RefreshWindows() {
        windows.Items.Clear();
        foreach(var item in Native.Windows(Handle)) {
            if(!BrowserOnly||Native.LocalBrowserWindows.ContainsKey(item.Handle))windows.Items.Add(item);
        }
        if (windows.Items.Count>0) windows.SelectedIndex = 0;
    }
    async Task AllowTask() { await StartTask(false); }
    bool CurrentStart(string id,string connectionToken,long version,string grant) {
        return CurrentOperation(id,connectionToken,version) && authorizationId==grant;
    }
    void CheckStart(string id,string connectionToken,long version,string grant) {
        if(!CurrentStart(id,connectionToken,version,grant)) throw new Exception("开始操作已取消，请核对任务后继续。");
    }
    async Task StartTask(bool automatic) {
        if(!EngineReady && !isolatedPreview) throw new Exception(EngineError??"本机执行器尚未就绪。");
        if (working || (polling && !automatic) || changingAuthorization || allowing || task == null || !new[]{"WAITING","PAUSED","NEEDS_USER"}.Contains(state)) throw new Exception("请等待当前状态更新后再试。");
        if(IsFolderBatch) {
            if(!Authorized || BrowserOnly || BoundTask)throw new Exception("桌面批量任务需要当前电脑已记住的本机操作授权。");
            if(state=="WAITING")await RunFolderCreation();
            else await Control("resume","继续原桌面批量任务");
            return;
        }
        if(IsBackgroundCopy && state=="WAITING") {await RunBackgroundCopy();return;}
        if(IsBackgroundCopy && state!="WAITING") {await Control("resume","继续原后台复制任务");return;}
        allowing=true;
        LocalPause(); long version=epoch;
        string id=taskId, grant=authorizationId, connectionToken=token;
        manualPauseSent=false;manualPausePending=false;manualPauseVersion=-1;manualPauseNote="";startFailureNote="";autoAttemptedId=id;
        failureTaskId="";failureDiagnostic="";nativeAttemptId="";
        Exception failure=null;
        try {
        string nativeAction=NativeAction;
        bool wecomTask=S(task,"startLocation")=="wecom";
        if(wecomTask || nativeAction.Length>0) {
            if(wecomTask) {
                if(BrowserOnly || BoundTask || nativeAction.Length>0 || grant.Length==0)
                    throw new Exception("请在原 Windows 电脑上记住操作授权，再继续企业微信任务。");
            } else if(Native.IsMediaNativeAction(nativeAction)) {
                if(BrowserOnly || grant.Length==0)
                    throw new Exception("请先在本机确认记住操作授权，再执行系统媒体控制。");
            } else if(BrowserOnly || grant.Length==0 || (nativeAction!="open_notepad" && nativeAction!="focus_notepad" && nativeAction!="type_notepad"))
                throw new Exception("请先在本机确认记住操作授权，再继续记事本任务。");
            if(state!="WAITING") {
                var resumed=await Request("tasks/"+id+"/control",new {action="resume"});
                CheckStart(id,connectionToken,version,grant);
                if(S(resumed,"status")!="WAITING")throw new Exception("任务状态已变化，请核对后继续。");
                // The server clears delivery on every resume. A real poll must
                // receive this attempt before the client may claim or execute it.
                task=resumed;state="WAITING";autoAttemptedId="";status.Text=TaskStage(resumed);
                ShowTaskControls();return;
            }
            if(wecomTask)await StartWeCom(id,connectionToken,version,grant);
            else if(Native.IsMediaNativeAction(nativeAction))await RunMediaControl(id,connectionToken,version,grant,nativeAction);
            else await RunNotepad(id,connectionToken,version,grant,nativeAction);
            return;
        }
        bool browserOnly=BrowserOnly;
        bool fileTask=task.ContainsKey("fileCopy") && task["fileCopy"]!=null;
        if(fileTask && (browserOnly || BoundTask || grant.Length==0))throw new Exception("文件快捷键需要已记住授权的本机资源管理器。");
        bool explorerTask=!fileTask && !browserOnly && !BoundTask && grant.Length>0 && S(task,"startLocation")=="desktopExplorer";
        desktopExplorerTaskId="";
        if(((automatic && explorerTask) || fileTask) && state!="WAITING") {
            var resumed=await Request("tasks/"+id+"/control",new {action="resume"});
            CheckStart(id,connectionToken,version,grant);
            if(S(resumed,"status")!="WAITING")throw new Exception("原任务状态已变化，请核对后继续。");
            task=resumed;state="WAITING";autoAttemptedId="";ShowTaskControls();return;
        }
        var copyTask=fileTask ? new Native.ExplorerCopy(D(task["fileCopy"]),S(task,"instruction"),id+":"+grant,
            ReadFolderReceipt,
            value=>SaveProtected(folderReceipt,value)) : null;
        if(copyTask!=null) {
            status.Text="正在核对复制来源和目标目录。";
            await copyTask.Open(Handle,()=>CheckStart(id,connectionToken,version,grant));
            selected=copyTask.SourceWindow;
        } else if(BoundTask) {
            selected=BoundWindow();
        } else if(browserOnly) {
            selected=automatic?Native.Windows(Handle).FirstOrDefault(w=>Native.LocalBrowserWindows.ContainsKey(w.Handle)):windows.SelectedItem as WindowChoice;
            Native.LocalBrowser(selected).ValidateLocalPage();
        } else if(automatic && explorerTask) {
            status.Text="正在核对资源管理器的桌面目录。";
            selected=await Native.OpenDesktopExplorer(Handle,()=>CheckStart(id,connectionToken,version,grant));
        } else {
            selected=startWindowOverride!=null?startWindowOverride():automatic?Native.InitialWindow(Native.Windows(Handle),S(task,"instruction")):windows.SelectedItem as WindowChoice;
        }
        if (selected == null) throw new Exception("请先打开要操作的应用，再刷新并选择窗口。");
        Native.ValidateWindow(selected, false);
        Native.RefreshTitle(selected);
        if(automatic) { status.Text="已收到电脑任务，即将按设备授权开始；"+StopShortcut+" 可停止。"; await Task.Delay(250); }
        CheckStart(id,connectionToken,version,grant);
        if(BoundTask)BoundWindow();
        if(automatic && explorerTask)await Native.CheckDesktopExplorerStart(selected);
        if(copyTask!=null)await copyTask.CheckStart(selected);
        CheckStart(id,connectionToken,version,grant);
        var payload=new Dictionary<string,object>{{"action","allow"},{"window",selected.Title},{"application",selected.App},{"windowId",selected.Id}};
        if(grant.Length>0) payload["authorizationId"]=grant;
        if(browserOnly)payload["localBrowser"]=true;
        var result=await Request("tasks/" + id + "/control",payload);
        CheckStart(id,connectionToken,version,grant);
        if(S(result,"status")!="RUNNING") throw new Exception("任务已暂停或停止，请刷新后核对。");
        approvedId = id; activeAuthorizationId=grant;
        if(copyTask!=null)await copyTask.PrepareAuthorizedDestination(Handle,()=>CheckStart(id,connectionToken,version,grant));
        CheckStart(id,connectionToken,version,grant);
        if(IsolatedWindows.Child || Native.IsDesktopWindow(selected)) {
            // 在 AI 桌面子会话或操作 Windows 桌面时，最小化接单窗口避免遮挡桌面图标或目标软件
            MinimizeSelfForTask();
            await Task.Delay(120);
            CheckStart(id,connectionToken,version,grant);
        }
        // Background UIA operates on the authorized window without stealing foreground focus.
        bool backgroundMode=S(task,"executionMode")=="background" && copyTask==null && !explorerTask;
        if(!backgroundMode) {
            if(!Native.IsForeground(selected) && !Native.SetForegroundWindow(selected.Handle)) throw new Exception("无法激活操作窗口，请手动切换后继续。");
            await Task.Delay(350);
        }
        CheckStart(id,connectionToken,version,grant);
        Native.ValidateWindow(selected, !backgroundMode);
        if(automatic && explorerTask)await Native.CheckDesktopExplorerStart(selected);
        if(copyTask!=null) {
            await copyTask.CheckStart(selected);
            await copyTask.SelectSourceFiles(()=>CheckStart(id,connectionToken,version,grant));
        }
        CheckStart(id,connectionToken,version,grant);
        if(explorerTask)desktopExplorerTaskId=id;
        fileCopy=copyTask;
        armed = true; epoch++; state="RUNNING"; allow.Enabled=false; manualAllow.Enabled=false;
        status.Text = backgroundMode ? "后台识屏与控件操作；可继续使用电脑。" : "正在操作；点击、滚轮或按键可接手，移动鼠标不会中断。";
        QueueNextStep(id,connectionToken,epoch);
        } catch(Exception ex) {
            // A user pause/stop, grant change or newer task owns its own outcome.
            if(!CurrentStart(id,connectionToken,version,grant))return;
            LocalPause();version=epoch;failure=ex;startFailureNote=ex.Message;
        }
        finally { locatingWeCom=false;allowing=false; }
        if(failure!=null) {
            await ReportStartFailure(id,connectionToken,version,startFailureNote);
        }
    }
    async Task RunMediaControl(string id,string connectionToken,long version,string grant,string nativeAction) {
        Action check=()=>CheckStart(id,connectionToken,version,grant);
        nativeAttemptId=Guid.NewGuid().ToString();
        var claim=await Request("tasks/"+id+"/control",new {action="start_media",authorizationId=grant,attemptId=nativeAttemptId});
        check();
        if(S(claim,"status")!="RUNNING")throw new Exception("任务状态或本机授权已变化，请核对后继续。");
        task=claim;state="RUNNING";status.Text=TaskStage(claim);
        string key="media-control:"+id;
        if(journal.ContainsKey(key))throw new Exception("此媒体控制任务已尝试发送，请勿重复执行。");
        check();
        Record(key,"requested");
        Native.SendMediaControl(nativeAction);
        Record(key,"ok");
        var result=await Request("tasks/"+id+"/control",new {action="complete_media",authorizationId=grant,attemptId=nativeAttemptId});
        check();
        state=S(result,"status");task=result;status.Text=TaskStage(result);ShowTaskControls();
        if(Changed!=null)Changed();
    }
    async Task RunNotepad(string id,string connectionToken,long version,string grant,string nativeAction) {
        Action check=()=>CheckStart(id,connectionToken,version,grant);
        nativeAttemptId=Guid.NewGuid().ToString();
        var claim=await Request("tasks/"+id+"/control",new {action="start_native",authorizationId=grant,attemptId=nativeAttemptId});
        check();
        if(S(claim,"status")!="RUNNING")throw new Exception("任务状态或本机授权已变化，请核对后继续。");
        task=claim;state="RUNNING";status.Text="正在定位系统记事本窗口。";
        WindowChoice target;
        if(nativeAction=="type_notepad") {
            target=BoundWindow();
            Native.SetForegroundWindow(target.Handle);
            for(int i=0;i<10 && !Native.IsForeground(target);i++){await Task.Delay(100);check();}
            check();BoundWindow();Native.ValidateWindow(target,true);
            string key="notepad-input:"+id;
            if(journal.ContainsKey(key))throw new Exception("此任务已尝试输入，请核对原文后重新下达指令。");
            string text=S(task,"nativeText");
            continuation.InsertNotepadText(text,()=>{check();Record(key,"requested");});
        } else target=notepadOverride!=null
            ? await notepadOverride(nativeAction,check)
            : await Native.FocusNotepad(Handle,nativeAction=="open_notepad",check,()=>{
                string key="notepad-launch:"+id;
                if(journal.ContainsKey(key))throw new Exception("本任务已尝试启动记事本。请打开其窗口后继续。");
                Record(key,"requested");
            });
        check();
        RememberWindow(id,target);
        var completion=new Dictionary<string,object>{{"action","complete_native"},{"authorizationId",grant},{"attemptId",nativeAttemptId},{"windowId",target.Id},{"window",target.Title},{"application","notepad"}};
        if(continuation!=null)completion["retainedWindow"]=true;
        var result=await Request("tasks/"+id+"/control",completion);
        check();
        state=S(result,"status");task=result;status.Text=TaskStage(result);ShowTaskControls();
        if(Changed!=null)Changed();
    }
    async Task StartWeCom(string id,string connectionToken,long version,string grant) {
        Action check=()=>CheckStart(id,connectionToken,version,grant);
        locatingWeCom=true;
        nativeAttemptId=Guid.NewGuid().ToString();
        var claimBody=new {action="start_wecom",authorizationId=grant,attemptId=nativeAttemptId};
        var claim=await Request("tasks/"+id+"/control",claimBody);
        check();
        if(S(claim,"status")!="RUNNING")throw new Exception("企业微信任务已停止或已撤销授权。");
        task=claim;state="RUNNING";status.Text="正在查找这台电脑上的企业微信。";
        Action beforeLaunch=()=>{
            check();
            string key="wecom-launch:"+id;
            if(journal.ContainsKey(key))throw new Exception("此任务已请求打开企业微信。请从托盘打开主窗口后继续。");
            Record(key,"requested");
        };
        var lastCheck=Stopwatch.StartNew();
        Func<bool,Task> checkLease=async force=>{
            check();
            if(force || lastCheck.ElapsedMilliseconds>=3000) {
                var current=await Request("tasks/"+id+"/control",claimBody);
                check();
                if(S(current,"status")!="RUNNING")throw new Exception("原企业微信定位任务已暂停或停止。");
                lastCheck.Restart();
            }
        };
        Func<Task> waitForIdle=async()=>{
            do {
                while(WaitingForWindow(true,lastPhysicalInput,DateTime.UtcNow)) {
                    status.Text="正在等你用完键鼠，再定位企业微信。";
                    await Task.Delay(250);await checkLease(false);
                }
                await checkLease(true);
            } while(WaitingForWindow(true,lastPhysicalInput,DateTime.UtcNow));
        };
        var target=wecomOverride!=null ? await wecomOverride(check,beforeLaunch) : await Native.FocusWeCom(check,beforeLaunch,waitForIdle,()=>checkLease(false));
        check();
        var result=await Request("tasks/"+id+"/control",new {action="ready_wecom",authorizationId=grant,attemptId=nativeAttemptId,windowId=target.Id,window="企业微信",application="WXWork"});
        check();state=S(result,"status");task=result;
        if(state=="RUNNING") {
            selected=target;approvedId=id;activeAuthorizationId=grant;wecomTaskId=id;
            foregroundInputAt=WaitingForWindow(true,lastPhysicalInput,DateTime.UtcNow)?lastPhysicalInput:DateTime.MinValue;
            armed=true;epoch++;allow.Enabled=false;manualAllow.Enabled=false;
        }
        status.Text=TaskStage(result);ShowTaskControls();if(Changed!=null)Changed();
    }
    async Task Poll() {
        if (polling || allowing || changingAuthorization || token.Length == 0 || closing) return;
        polling = true;
        string connectionToken=token; long permissionVersion=permissionEpoch, pollVersion=epoch;
        try {
            string retainedTaskId=continuation==null?null:continuation.RetainedTaskId(authorizationId);
            var result = await Request("poll", new { localBrowser=true, nativeActions=true, windowContinuations=true, desktopExplorer=true, fileCopyShortcuts=true, desktopFolderCopy=true, fileCopyVerification=true, backgroundFileCopy=true, folderCreation=true, folderNotes=true, folderBatchNotes=true, desktopEntries=true, folderAttachment=true, folderAttachments=true, wecomApp=true, localPythonWorker=true, localFolderPicker=true, copilotCapable=true, somCapable=true, guideOverlayCapable=true, mediaControls=true, localPythonEnv=LocalPythonRunner.CurrentEnvSnapshot(), retainedTaskId });
            if(token!=connectionToken || permissionVersion!=permissionEpoch || pollVersion!=epoch || closing) return;
            serverFastDirectVision = result.ContainsKey("fastDirectVision") && Object.Equals(result["fastDirectVision"], true);
            if(!await ReconcileAuthorization(result)) return;
            string pickFolderReqId = S(result, "pickFolderRequestId");
            if(pickFolderReqId.Length > 0 && !remoteFolderPicking && pickFolderReqId != lastPickFolderRequestId) {
                BeginRemoteFolderPick(pickFolderReqId, connectionToken);
            }
            if((result.ContainsKey("setupPythonRequested") && Object.Equals(result["setupPythonRequested"], true)) || (!autoEnvWarmupTriggered && !LocalPythonRunner.IsEnvReady)) {
                autoEnvWarmupTriggered = true;
                if(!localPythonSetupRunning && !HasActiveLocalScripts) {
                    BeginLocalPythonSetup();
                }
            }
            var polledScriptJob = D(result.ContainsKey("scriptJob") ? result["scriptJob"] : null);
            if(polledScriptJob.Count > 0 && authorizationId.Length > 0) {
                string nextJobId = S(polledScriptJob, "id");
                bool alreadyRunning = false;
                lock (localScriptPoolLock) {
                    alreadyRunning = activeLocalScripts.ContainsKey(nextJobId);
                }
                if(!alreadyRunning && nextJobId.Length > 0) {
                    BeginLocalScriptJob(polledScriptJob, connectionToken);
                }
            }
            task = D(result.ContainsKey("task") ? result["task"] : null);
            if (task.Count == 0) { taskId = ""; state = ""; manualTakeoverActive = false; allow.Enabled = false; LocalPause(); RestoreSelfAfterTask(); SyncSkydiveHud(false); if (!working && !HasActiveLocalScripts && !localPythonSetupRunning) status.Text = "暂无进行中的电脑任务；结果可在网站查看。"; return; }
            string id = S(task,"id"); state = S(task,"status");
            if (taskId != id) { LocalPause(); approvedId = ""; autoAttemptedId="";startFailureNote="";nativeAttemptId="";manualPauseSent=false;manualPausePending=false;manualTakeoverActive=false;usedSkillKeysInTask.Clear();pendingSkillKey="";pendingSkillPrevHash="";usedLiveKeysInTask.Clear();pendingLiveKey="";pendingLivePrevHash="";consecutiveTextOnlySteps=0;forceVisionNextStep=false;lastExecutedAction=null;lastExecutedApp="";lastStepOutcomeUncertainOrBlocked=false; if(BrowserOnly)RefreshWindows(); }
            if (state == "DONE" || state == "CANCELED" || state == "FAILED" || state == "RUNNING") { manualTakeoverActive = false; }
            taskId = id; instruction.Text = S(task,"instruction"); if(!manualPausePending || !new[]{"WAITING","RUNNING"}.Contains(state))status.Text = TaskStage(task);
            allow.Enabled = !working && new[]{"WAITING","PAUSED","NEEDS_USER"}.Contains(state);
            if (state != "RUNNING" && armed) { LocalPause(); RestoreSelfAfterTask(); }
            if (state=="PAUSED" || state=="NEEDS_USER" || state=="DONE" || state=="CANCELED") RestoreSelfAfterTask();
            SyncSkydiveHud(new[]{"WAITING","RUNNING","NEEDS_USER"}.Contains(state));
            if (state=="PAUSED" || state=="NEEDS_USER") { autoAttemptedId="";startFailureNote=""; }
            if(authorizationId.Length>0 && !manualPausePending && !working && !allowing) {
                if(IsFolderBatch && (state=="WAITING" || state=="RUNNING")) {
                    BeginFolderCreation();
                    return;
                }
                var verify=D(task.ContainsKey("fileCopyVerification")?task["fileCopyVerification"]:null);
                if(verify.Count>0 && (state=="NEEDS_USER" || state=="RUNNING")) {
                    if(previousVerificationId!=S(verify,"commandId"))BeginPasteVerification(verify);
                    return;
                }
                if(IsBackgroundCopy && (state=="RUNNING" || state=="WAITING")) {
                    BeginBackgroundCopy();
                    return;
                }
            }
            if(new[]{"WAITING","RUNNING"}.Contains(state) && autoAttemptedId==id && startFailureNote.Length>0 && !manualPausePending && !working) {
                // Retry only the failure report after a network loss, never desktop input.
                await ReportStartFailure(id,connectionToken,epoch,startFailureNote);return;
            }
            if (authorizationId.Length>0 && state=="WAITING" && autoAttemptedId!=id && !working) {
                autoAttemptedId=id;
                await StartTask(true);
                return;
            }
            if (state == "RUNNING" && !armed && !working && !manualPausePending) await Control("handoff", manualPauseNote.Length>0?manualPauseNote:"本机输入已暂停，请核对任务和窗口后继续");
            if (state == "RUNNING" && armed && !working) { nextStepTimer.Stop(); working = true; RunStep(taskId, epoch); }
        } catch(ApiFailure e) {
            if(token!=connectionToken || permissionVersion!=permissionEpoch || closing) return;
            LocalPause(); status.Text = e.Message;
            if (e.Status == 401 || e.Status == 403) {
                ClearExpiredConnection();
            }
        }
        catch(Exception e) {
            if(token!=connectionToken || permissionVersion!=permissionEpoch || closing) return;
            LocalPause(); status.Text = e is HttpRequestException || e is TaskCanceledException ? "网络连接中断，已停止本机输入。恢复后请核对任务并继续。" : e.Message;
        }
        finally { polling = false; if(!closing) { ShowTaskControls(); if(Changed!=null) Changed(); } }
    }
    bool CanYieldForeground { get { return !explicitTakeoverOnly && armed && !allowing && selected!=null && fileCopy==null && activeAuthorizationId.Length>0 && activeAuthorizationId==authorizationId; } }
    static bool WaitingForWindow(bool foreground,DateTime inputAt,DateTime now) {
        return !foreground || now-inputAt<TimeSpan.FromSeconds(3);
    }
    void Check(string id, long version, bool allowDesktopBackground = false) {
        CheckTaskActive(id,version);
        if(observingForeground && CanYieldForeground) {
            Native.ValidateWindow(selected,false,true);
            if(foregroundInputAt!=DateTime.MinValue || (!allowDesktopBackground && !Native.IsForeground(selected)))throw new ForegroundInUse();
        }
        Native.ValidateWindow(selected, !allowDesktopBackground);
        if(wecomTaskId==id)Native.CheckWeComWindow(selected);
        if(BoundTask)BoundWindow();
        if(BrowserOnly)Native.LocalBrowser(selected).ValidateLocalPage();
    }
    void CheckTaskActive(string id,long version) {
        if (!IsolatedWindows.Alive || !armed || id != approvedId || id != taskId || version != epoch || closing) throw new Exception("操作已暂停");
        if(activeAuthorizationId.Length>0 && activeAuthorizationId!=authorizationId) throw new Exception("跨窗口授权已撤销");
    }
    async Task<WindowChoice> AwaitLaunchedWindow(string app,string id,long version) {
        status.Text="正在等待「"+Native.WhitelistAppLabel(app)+"」就绪，随后自动继续";
        var elapsed=Stopwatch.StartNew();
        WindowChoice previous=null;
        while(elapsed.ElapsedMilliseconds<15000) {
            CheckTaskActive(id,version);
            var match=Native.LaunchCandidate(Native.Windows(Handle),selected,app,Native.IsForeground);
            // Ignore transient splash windows. Re-enumeration assigns new IDs, so
            // match the actual window and process instance across samples.
            if(match!=null && previous!=null && match.Handle==previous.Handle &&
               match.Pid==previous.Pid && match.Started==previous.Started) {
                Native.ValidateWindow(match,false);
                return match;
            }
            previous=match;
            await Task.Delay(300);
        }
        throw new Native.InputNotSent("未能确认「"+Native.WhitelistAppLabel(app)+"」的唯一操作窗口。请打开目标窗口后继续，不会重复启动应用。");
    }
    async Task ActivateTarget(WindowChoice target,string id,long version) {
        for(int i=0;i<10;i++) {
            CheckTaskActive(id,version);
            Native.ValidateWindow(target,false);
            if(Native.IsForeground(target))return;
            if(i==0 || i==5)Native.SetForegroundWindow(target.Handle);
            await Task.Delay(150);
        }
        CheckTaskActive(id,version);
        Native.ValidateWindow(target,true);
    }
    async void RunStep(string id, long version) {
        string commandId = "",connectionToken=token;
        Shot shot=null;
        Exception failure=null;
        bool advance=false;
        try {
        try {
            bool browserOnly=BrowserOnly;
            bool wecom=wecomTaskId==id;
            string executionMode = task != null ? S(task, "executionMode") : "";
            if (String.IsNullOrEmpty(executionMode)) executionMode = "drive";
            bool nonIntrusiveMode = executionMode == "dry_run" || executionMode == "guide" || executionMode == "background";
            bool crossWindow=!browserOnly&&!BoundTask&&!wecom&&activeAuthorizationId.Length>0;
            var copy=fileCopy;
            bool desktopLaunchedForeground=false;
            WindowChoice launchedForeground=null;
            // A launch receipt authorizes *looking for* the named app. Retain
            // the source binding until a separate switch_window permit arrives.
            WindowChoice follow=null;
            if(followApp.Length>0 && crossWindow && copy==null && (executionMode=="drive" || executionMode=="background")) {
                follow=await AwaitLaunchedWindow(followApp,id,version);
                CheckTaskActive(id,version);
                desktopLaunchedForeground=true;
            }
            observingForeground=CanYieldForeground && !nonIntrusiveMode;
            bool checkDesktopLaunch=desktopOpenSent && crossWindow && copy==null && !nonIntrusiveMode && Native.IsDesktopWindow(selected);
            if(follow==null && (observingForeground || checkDesktopLaunch)) {
                Native.ValidateWindow(selected,false,true);
                bool fgMatch=Native.IsForeground(selected);
                if(!fgMatch && crossWindow && copy==null && Native.IsDesktopWindow(selected) && foregroundInputAt==DateTime.MinValue) {
                    // 桌面双击打开新应用后，新应用会自动成为前台窗口；无人工输入时允许继续观察窗口列表以便通过 switch_window 切换
                    launchedForeground=Native.ForegroundCandidate(Handle);
                    if(launchedForeground!=null && launchedForeground.Handle!=selected.Handle) {
                        desktopLaunchedForeground=true;
                    }
                }
                if(observingForeground && !desktopLaunchedForeground && WaitingForWindow(fgMatch,foregroundInputAt,DateTime.UtcNow))throw new ForegroundInUse();
                foregroundInputAt=DateTime.MinValue;
            }
            // If only the workbench took focus between steps, restore the exact
            // authorized app before a fresh observation, never replay old input.
            if(!desktopLaunchedForeground && explicitTakeoverOnly && crossWindow && copy==null &&
                executionMode=="drive" && !Native.IsDesktopWindow(selected) && Native.IsSelfForeground())
                await ActivateTarget(selected,id,version);
            Check(id, version, desktopLaunchedForeground || nonIntrusiveMode);
            Native.RefreshTitle(selected);
            BrowserWindow localBrowser=browserOnly?Native.LocalBrowser(selected):null;
            long browserRevision=localBrowser==null?0:localBrowser.PageRevision;
            Action checkInput=()=>{
                Check(id,version,nonIntrusiveMode);
                if(localBrowser!=null&&browserRevision!=localBrowser.PageRevision)
                    throw new Exception("本地网页已切换，请核对当前页面再继续。");
            };
            Action checkObserve=()=>{
                Check(id,version,desktopLaunchedForeground || nonIntrusiveMode);
                if(localBrowser!=null&&browserRevision!=localBrowser.PageRevision)
                    throw new Exception("本地网页已切换，请核对当前页面再继续。");
            };
            Rectangle? contentBounds=localBrowser==null?(Rectangle?)null:localBrowser.ContentBounds();
            if(copy!=null)await copy.CheckLocation(selected);
            var available = follow!=null ? new List<WindowChoice>{selected,follow} :
                copy!=null ? copy.Windows(selected) : crossWindow ? Native.ObservationWindows(Handle,selected) : new List<WindowChoice>();
            WindowChoice observedForeground = desktopLaunchedForeground && launchedForeground!=null
                ? available.FirstOrDefault(w=>w.Handle==launchedForeground.Handle)
                : null;
            if(follow==null && desktopLaunchedForeground && observedForeground==null) {
                desktopLaunchedForeground=false;
                if(WaitingForWindow(Native.IsForeground(selected),foregroundInputAt,DateTime.UtcNow))throw new ForegroundInUse();
            }
            string explorerFolder=follow==null && crossWindow && desktopExplorerTaskId==id ? await Native.DesktopExplorerListLocation(selected) : null;
            checkObserve();
            shot = follow!=null ? new Shot() : await Native.ObserveWindow(selected,contentBounds,copy!=null,!desktopLaunchedForeground && !nonIntrusiveMode);
            checkObserve();
            if(copy!=null && shot.Popup!=null)throw new Native.InputNotSent("请关闭资源管理器中的菜单，核对文件列表后继续。");
            // 若上一步命中了 L1 技能缓存且本帧画面完全没有变化，立刻淘汰失效缓存并回退 L2 视觉规划
            if (!String.IsNullOrEmpty(pendingSkillKey) && follow == null && copy == null && !String.IsNullOrEmpty(shot.FrameHash)) {
                if (!SomCollector.HasFrameChanged(pendingSkillPrevHash, shot.FrameHash, 2)) {
                    DesktopSkillCache.Invalidate(pendingSkillKey);
                    forceVisionNextStep = true;
                }
                pendingSkillKey = "";
                pendingSkillPrevHash = "";
            }
            // 若上一步命中了实时 OCR+UIA 直达提案且画面完全没有变化，本轮强制走视觉兜底避免循环
            if (!String.IsNullOrEmpty(pendingLiveKey) && follow == null && copy == null && !String.IsNullOrEmpty(shot.FrameHash)) {
                if (!SomCollector.HasFrameChanged(pendingLivePrevHash, shot.FrameHash, 2)) {
                    forceVisionNextStep = true;
                }
                pendingLiveKey = "";
                pendingLivePrevHash = "";
            }
            string requestId=Guid.NewGuid().ToString();
            string usedLocalSkillKey = "";
            string usedLiveKey = "";
            string usedProposalSource = "";
            bool sentLocalProposal = false;
            bool sentCloudTextOnly = false;
            var observation=new Dictionary<string,object>{{"requestId",requestId},{"window",selected.Title},{"application",selected.App},{"windowId",selected.Id},{"executionMode",executionMode}};
            if(follow!=null) {
                observation.Remove("executionMode");
                observation["followWindowId"]=follow.Id;
            }
            else if(copy!=null)observation["fileCopy"]=true;
            else {
                if(!String.IsNullOrEmpty(shot.FrameHash)) {
                    bool changed = lastObservedTaskId != id || SomCollector.HasFrameChanged(lastObservedFrameHash, shot.FrameHash, 2);
                    lastObservedTaskId = id;
                    lastObservedFrameHash = shot.FrameHash;
                    observation["frameHash"] = shot.FrameHash;
                    observation["frameChanged"] = changed;
                }
                bool canLocalPropose = !browserOnly && !wecom && explorerFolder == null && !observingForeground && !TaskExplicitModel && !lastStepOutcomeUncertainOrBlocked;
                if(canLocalPropose && executionMode == "drive" && !Native.IsDesktopWindow(selected)) {
                    Dictionary<string, object> skillAction;
                    string hitSkillKey;
                    if(DesktopSkillCache.TryBuildSearchProposal(selected.App, shot.InputBounds, shot.SomElements, S(task, "instruction"), usedSkillKeysInTask, out skillAction, out hitSkillKey)) {
                        usedSkillKeysInTask.Add(hitSkillKey);
                        usedLocalSkillKey = hitSkillKey;
                        usedProposalSource = "local_skill_cache";
                        observation["localProposal"] = true;
                        observation["proposalSource"] = "local_skill_cache";
                        observation["skillKey"] = hitSkillKey;
                        observation["proposedAction"] = skillAction;
                        if(shot.SomElements != null && shot.SomElements.Count > 0) {
                            observation["somElements"] = shot.SomElements.Select(el => el.ToPayload()).ToArray();
                        }
                        if(shot.OcrTokens != null && shot.OcrTokens.Count > 0) {
                            observation["ocrElements"] = shot.OcrTokens.Select(tok => tok.ToPayload()).ToArray();
                        }
                        sentLocalProposal = true;
                        status.Text = "已命中本机技能缓存，极速核准执行…";
                    }
                }
                if(!sentLocalProposal && canLocalPropose && executionMode == "drive") {
                    Dictionary<string, object> liveAction;
                    string hitLiveKey;
                    string obsFgId = observedForeground != null ? observedForeground.Id : "";
                    if(DesktopLivePerception.TryBuildDirectActionProposal(S(task, "instruction"), selected, shot, available, obsFgId, crossWindow, usedLiveKeysInTask, out liveAction, out hitLiveKey)) {
                        usedLiveKeysInTask.Add(hitLiveKey);
                        usedLiveKey = hitLiveKey;
                        usedProposalSource = "local_live_perception";
                        observation["localProposal"] = true;
                        observation["proposalSource"] = "local_live_perception";
                        observation["liveKey"] = hitLiveKey;
                        observation["proposedAction"] = liveAction;
                        if(shot.SomElements != null && shot.SomElements.Count > 0) {
                            observation["somElements"] = shot.SomElements.Select(el => el.ToPayload()).ToArray();
                        }
                        if(shot.OcrTokens != null && shot.OcrTokens.Count > 0) {
                            observation["ocrElements"] = shot.OcrTokens.Select(tok => tok.ToPayload()).ToArray();
                        }
                        sentLocalProposal = true;
                        status.Text = "本机实时识别直达 · 极速执行…";
                    }
                }
                if(!sentLocalProposal && canLocalPropose && !serverFastDirectVision && SubscriptionEngines.HasReadyLocalVisionRoute()) {
                    object recentHistory = task != null && task.ContainsKey("recentSteps") ? task["recentSteps"] : null;
                    string obsFgId = observedForeground != null ? observedForeground.Id : "";
                    DesktopLocalPlanner.LocalPlanResult localPlan = null;
                    bool tryLocalText = !forceVisionNextStep && DesktopLivePerception.ShouldUseTextOnlyFastLane(shot, Native.IsDesktopWindow(selected), lastStepOutcomeUncertainOrBlocked, consecutiveTextOnlySteps);
                    if (tryLocalText) {
                        status.Text = "本机实时 OCR+UIA 纯文本规划 · 第 " + (task != null && task.ContainsKey("step") ? Convert.ToInt32(task["step"]) + 1 : 1) + " 步";
                        using(var localTextCts = new System.Threading.CancellationTokenSource(TimeSpan.FromSeconds(24))) {
                            localPlan = await DesktopLocalPlanner.TryPlanTextAsync(
                                S(task, "instruction"),
                                executionMode,
                                selected,
                                shot,
                                crossWindow,
                                available,
                                obsFgId,
                                recentHistory,
                                localTextCts.Token);
                            CheckTaskActive(id, version);
                        }
                    }
                    if (localPlan == null || localPlan.Action == null) {
                        status.Text = "本机直连识屏规划 · 第 " + (task != null && task.ContainsKey("step") ? Convert.ToInt32(task["step"]) + 1 : 1) + " 步";
                        using(var localPlanCts = new System.Threading.CancellationTokenSource(TimeSpan.FromSeconds(40))) {
                            localPlan = await DesktopLocalPlanner.TryPlanVisionAsync(
                                S(task, "instruction"),
                                executionMode,
                                selected,
                                shot,
                                crossWindow,
                                available,
                                obsFgId,
                                recentHistory,
                                localPlanCts.Token);
                            CheckTaskActive(id, version);
                        }
                    }
                    if(localPlan != null && localPlan.Action != null) {
                        usedProposalSource = "local_subscription";
                        observation["localProposal"] = true;
                        observation["proposalSource"] = "local_subscription";
                        observation["proposedAction"] = localPlan.Action;
                        if(!String.IsNullOrEmpty(localPlan.Engine)) observation["localEngine"] = localPlan.Engine;
                        if(!String.IsNullOrEmpty(localPlan.Model)) observation["localModel"] = localPlan.Model;
                        var usageDict = new Dictionary<string, object>();
                        if(localPlan.InputTokens.HasValue) usageDict["inputTokens"] = localPlan.InputTokens.Value;
                        if(localPlan.OutputTokens.HasValue) usageDict["outputTokens"] = localPlan.OutputTokens.Value;
                        if(localPlan.TotalTokens.HasValue) usageDict["totalTokens"] = localPlan.TotalTokens.Value;
                        if(localPlan.CachedTokens.HasValue) usageDict["cachedTokens"] = localPlan.CachedTokens.Value;
                        if(usageDict.Count > 0) observation["localUsage"] = usageDict;
                        if(shot.SomElements != null && shot.SomElements.Count > 0) {
                            observation["somElements"] = shot.SomElements.Select(el => el.ToPayload()).ToArray();
                        }
                        if(shot.OcrTokens != null && shot.OcrTokens.Count > 0) {
                            observation["ocrElements"] = shot.OcrTokens.Select(tok => tok.ToPayload()).ToArray();
                        }
                        sentLocalProposal = true;
                    }
                }
                if(!sentLocalProposal) {
                    bool useCloudTextOnly = canLocalPropose && !forceVisionNextStep &&
                        DesktopLivePerception.ShouldUseTextOnlyFastLane(shot, Native.IsDesktopWindow(selected), lastStepOutcomeUncertainOrBlocked, consecutiveTextOnlySteps);
                    if (useCloudTextOnly) {
                        observation["textOnly"] = true;
                        observation["controls"] = shot.Controls;
                        if(shot.SomElements != null && shot.SomElements.Count > 0) {
                            observation["somElements"] = shot.SomElements.Select(el => el.ToPayload()).ToArray();
                        }
                        if(shot.OcrTokens != null && shot.OcrTokens.Count > 0) {
                            observation["ocrElements"] = shot.OcrTokens.Select(tok => tok.ToPayload()).ToArray();
                        }
                        if(!observingForeground && !wecom && !browserOnly) {
                            observation["fastPermit"] = true;
                        }
                        sentCloudTextOnly = true;
                    } else {
                        observation["image"]=shot.Image;observation["width"]=shot.Width;
                        observation["height"]=shot.Height;observation["controls"]=shot.Controls;
                        if(shot.SomElements != null && shot.SomElements.Count > 0) {
                            observation["somElements"] = shot.SomElements.Select(el => el.ToPayload()).ToArray();
                            observation["somAnnotated"] = true;
                        }
                        if(shot.OcrTokens != null && shot.OcrTokens.Count > 0) {
                            observation["ocrElements"] = shot.OcrTokens.Select(tok => tok.ToPayload()).ToArray();
                        }
                        if(!observingForeground && !wecom && !browserOnly) {
                            observation["fastPermit"] = true;
                        }
                    }
                }
            }
            if(copy!=null && crossWindow && shot.Popup==null) {
                shot.FileShortcut=await copy.WaitForEvidence(selected,checkInput);
                if(shot.FileShortcut!=null)observation["fileShortcut"]=shot.FileShortcut;
            }
            if(!sentLocalProposal && explorerFolder!=null && shot.Popup==null && String.Equals(explorerFolder,await Native.DesktopExplorerListLocation(selected),StringComparison.OrdinalIgnoreCase)) {
                shot.ExplorerFolder=explorerFolder;
                observation["desktopExplorer"]=true;
            }
            checkObserve();
            if(browserOnly)observation["localBrowser"]=true;
            else if(crossWindow) {
                observation["windows"]=available.Select(w=>new {id=w.Id,title=w.Title,application=w.App}).ToArray();
                if(observedForeground!=null)observation["foregroundWindowId"]=observedForeground.Id;
            }
            if(!sentLocalProposal) {
                if (sentCloudTextOnly) {
                    status.Text="实时识别纯文本快车道 · 第 "+(task!=null && task.ContainsKey("step") ? Convert.ToInt32(task["step"])+1 : 1)+" 步";
                } else {
                    status.Text="正在分析当前窗口 · 第 "+(task!=null && task.ContainsKey("step") ? Convert.ToInt32(task["step"])+1 : 1)+" 步";
                }
                if(follow==null && copy==null && PlanSubmitted!=null) {
                    try { PlanSubmitted(); } catch { }
                }
            }
            var plan = await Request("tasks/" + id + "/plan", observation);
            CheckTaskActive(id,version);
            if(sentCloudTextOnly && plan.ContainsKey("needVision") && Object.Equals(plan["needVision"], true)) {
                // 纯文本快车道主动请求视觉确认：立即补发完整截图，对用户零感知无缝衔接
                forceVisionNextStep = true;
                sentCloudTextOnly = false;
                requestId = Guid.NewGuid().ToString();
                var visionObs = new Dictionary<string, object>(observation);
                visionObs.Remove("textOnly");
                visionObs["requestId"] = requestId;
                visionObs["image"] = shot.Image;
                visionObs["width"] = shot.Width;
                visionObs["height"] = shot.Height;
                visionObs["controls"] = shot.Controls;
                if(shot.SomElements != null && shot.SomElements.Count > 0) {
                    visionObs["somAnnotated"] = true;
                }
                if(explorerFolder!=null && shot.Popup==null && String.Equals(explorerFolder,await Native.DesktopExplorerListLocation(selected),StringComparison.OrdinalIgnoreCase)) {
                    shot.ExplorerFolder=explorerFolder;
                    visionObs["desktopExplorer"]=true;
                }
                status.Text="补充高清视觉核对 · 第 "+(task!=null && task.ContainsKey("step") ? Convert.ToInt32(task["step"])+1 : 1)+" 步";
                plan = await Request("tasks/" + id + "/plan", visionObs);
                CheckTaskActive(id,version);
            }
            var command = D(plan.ContainsKey("command") ? plan["command"] : null);
            if (command.Count == 0) {
                if(foregroundInputAt==DateTime.MinValue && Native.IsForeground(selected) && S(D(plan.ContainsKey("task")?plan["task"]:null),"status")=="DONE")RememberWindow(id,selected);
                var terminal=D(plan.ContainsKey("task")?plan["task"]:null);
                bool continuing=ApplyStepReceipt(id,connectionToken,version,terminal);
                if(CurrentOperation(id,connectionToken,version)) {
                    if(continuing)advance=true;
                    else { LocalPause(); RestoreSelfAfterTask(); }
                }
                return;
            }
            commandId = S(command,"id"); Guid parsed;
            if (!Guid.TryParse(commandId, out parsed)) throw new Exception("指令标识无效");
            string outcome;
            if (journal.TryGetValue(commandId, out outcome)) {
                // An uncertain input is handed back, never replayed, even after a restart or lost HTTP response.
                var recovered=await Ack(id,commandId,outcome=="ok"?"ok":outcome=="blocked"?"blocked":"uncertain", outcome=="ok"?"该步骤已执行，已恢复反馈":outcome=="blocked"?"本步未发送输入，请核对窗口后继续":"上次执行结果不确定，请核对窗口后继续");
                advance=ApplyStepReceipt(id,connectionToken,version,recovered) && outcome=="ok";
                if (outcome != "ok" && CurrentOperation(id,connectionToken,version)) { LocalPause(); RestoreSelfAfterTask(); }
                return;
            }
            var action = D(command.ContainsKey("action") ? command["action"] : null);
            string actionKind = S(action,"kind");
            if(follow!=null && (actionKind!="switch_window" || S(action,"windowId")!=follow.Id))
                throw new Native.InputNotSent("窗口切换指令与刚启动的应用不一致。");
            status.Text="正在执行 · "+S(action,"description");
            bool allowBackgroundAction = (desktopLaunchedForeground && (actionKind=="switch_window" || actionKind=="wait")) || nonIntrusiveMode || actionKind=="launch_app";
            if(observingForeground && S(command,"requestId")==requestId && (foregroundInputAt!=DateTime.MinValue || (!allowBackgroundAction && !Native.IsForeground(selected)))) {
                // No permit or input has been issued for this observation. Never replay its coordinates.
                await Request("tasks/"+id+"/yield-observation",new {requestId,commandId});
                throw new ForegroundInUse();
            }
            observingForeground=false;
            if(!allowBackgroundAction && !nonIntrusiveMode && !Native.IsForeground(selected)) {
                // 显式人工接管模式下，主屏短暂切窗不主动中断任务，执行输入前自动将目标窗口拉回前台
                Native.SetForegroundWindow(selected.Handle);
                await Task.Delay(120);
            }
            if(allowBackgroundAction) checkObserve(); else checkInput();
            if(S(command,"requestId")!=requestId) throw new Exception("待执行步骤来自旧画面，请核对窗口后继续");
            Native.ValidateAction(action);
            string wecomInput=S(command,"wecomInput");
            if(wecom)Native.CheckWeComAction(action,shot.Popup!=null,wecomInput);
            if(copy!=null)copy.VerifyOtherAction(action,selected);
            string key=actionKind=="key"?S(action,"key"):"";
            bool copyKey=key=="COPY" || key=="PASTE";
            var permitBody=new Dictionary<string,object>{{"commandId",commandId}};
            if(copyKey) {
                string expected=key=="COPY"?"copy":"paste";
                if(copy==null || shot.Popup!=null || shot.FileShortcut!=expected || await copy.WaitForEvidence(selected,checkInput)!=expected)
                    throw new Native.InputNotSent("本次文件快捷键未能核对来源选中项、目标或剪贴板，本步未发送。");
                checkInput();permitBody["fileShortcut"]=expected;
            }
            WindowChoice target=null;
            if(actionKind=="launch_app") {
                if(browserOnly || BoundTask || wecom) throw new Exception("当前任务范围不允许自动启动外部应用。");
                if(activeAuthorizationId.Length==0 && !nonIntrusiveMode) throw new Exception("尚未授权跨窗口操作。");
            }
            if(actionKind=="switch_window") {
                if(shot.Popup!=null)throw new Native.InputNotSent("弹出菜单打开时只能操作已核验的当前菜单。");
                if(browserOnly || BoundTask || wecom)throw new Exception("此任务只能操作已确认的窗口。");
                if(activeAuthorizationId.Length==0) throw new Exception("尚未授权跨窗口操作");
                target=Native.ResolveTarget(available,S(action,"windowId"),selected);
                Native.ValidateWindow(target,false);
            }
            Check(id,version,allowBackgroundAction);
            bool alreadyPermitted = command.ContainsKey("permitIssued") && Object.Equals(command["permitIssued"], true) && !copyKey && !wecom && !browserOnly;
            if (!alreadyPermitted) {
                var permit = await Request("tasks/" + id + "/permit",permitBody);
                if (!permit.ContainsKey("allowed") || !Convert.ToBoolean(permit["allowed"])) throw new Exception("步骤已过期或已暂停，请核对后继续");
            }
            Check(id, version, allowBackgroundAction);
            Record(commandId,"uncertain"); // Write-ahead record must succeed before any input.
            if(target!=null) {
                Check(id,version,allowBackgroundAction); Native.ValidateWindow(target,false);
                if(!nonIntrusiveMode)await ActivateTarget(target,id,version);
                selected=target;
                await Task.Delay(180);
                Check(id,version,nonIntrusiveMode);
                if(copy!=null)await copy.PrepareSwitchedWindow(target,()=>Check(id,version));
            } else if (actionKind == "launch_app") {
                string appKey = S(action, "app");
                string appLabel = Native.WhitelistAppLabel(appKey);
                if (executionMode == "guide" || executionMode == "dry_run") {
                    var hintBounds = shot.InputBounds;
                    int hx = hintBounds.Left + Math.Max(0, (hintBounds.Width - 380) / 2);
                    int hy = hintBounds.Top + 48;
                    DesktopGuideOverlay.ShowHighlight(
                        new Rectangle(hx, hy, Math.Min(380, Math.Max(220, hintBounds.Width - 40)), 74),
                        "预演：打开「" + appLabel + "」",
                        S(action, "description"),
                        "",
                        executionMode == "guide" ? "guide" : "dry_run",
                        executionMode == "guide" ? 3500 : 2200
                    );
                } else {
                    var existingWin = Native.FindRunningWhitelistWindow(available.Where(w=>!Native.IsDesktopWindow(w)), appKey);
                    if (existingWin == null) {
                        string resolvedTarget;
                        if (!Native.TryLaunchWhitelistApp(appKey, out resolvedTarget)) {
                            throw new Native.InputNotSent("未在本机找到可启动的「" + appLabel + "」，请先打开该应用后再试。");
                        }
                    }
                }
            } else {
                if(copy!=null)await copy.CheckLocation(selected);
                if(copy!=null && key=="PASTE")copy.PasteCommandId=commandId;
                executingKind=actionKind;
                if(!nonIntrusiveMode) {
                    var curPos = Cursor.Position;
                    deadbandGuard.Arm(curPos.X, curPos.Y);
                }
                try {
                    await Native.Execute(selected,shot,action,allowBackgroundAction?checkObserve:checkInput,localBrowser,copy,()=>CheckTaskActive(id,version),wecom,wecomInput,executionMode);
                } finally {
                    deadbandGuard.Disarm();
                }
            }
            Record(commandId,"ok");
            lastStepOutcomeUncertainOrBlocked = false;
            observingForeground=CanYieldForeground && !nonIntrusiveMode;
            var receipt=await Ack(id,commandId,"ok",S(action,"description"));
            advance=ApplyStepReceipt(id,connectionToken,version,receipt);
            if(advance && actionKind!="wait")
                desktopOpenSent=crossWindow && copy==null && executionMode=="drive" && Native.IsDesktopWindow(selected) &&
                    (((actionKind=="click" || actionKind=="click_element") && S(action,"button")=="double") || key=="ENTER");
            if(usedProposalSource == "local_skill_cache" && !String.IsNullOrEmpty(usedLocalSkillKey)) {
                pendingSkillKey = usedLocalSkillKey;
                pendingSkillPrevHash = shot != null ? (shot.FrameHash ?? "") : "";
            } else if(usedProposalSource == "local_live_perception" && !String.IsNullOrEmpty(usedLiveKey)) {
                pendingLiveKey = usedLiveKey;
                pendingLivePrevHash = shot != null ? (shot.FrameHash ?? "") : "";
            } else if(executionMode == "drive" && !browserOnly && !wecom && copy == null && !Native.IsDesktopWindow(selected) && actionKind != "switch_window" && actionKind != "launch_app") {
                DesktopSkillCache.ObserveActionSuccess(selected.App, shot.InputBounds, action, shot, lastExecutedAction, lastExecutedApp);
            }
            if(sentCloudTextOnly) {
                consecutiveTextOnlySteps++;
            } else {
                consecutiveTextOnlySteps = 0;
                forceVisionNextStep = false;
            }
            if(actionKind != "switch_window" && actionKind != "launch_app") {
                lastExecutedAction = action;
                lastExecutedApp = selected.App;
            }
            if(advance && followApp.Length==0 && actionKind!="switch_window") await WaitForFrameSettleAsync(selected, shot != null ? shot.FrameHash : "", executionMode, id, connectionToken, version);
        } catch(ForegroundInUse) {
            if(CurrentOperation(id,connectionToken,version))status.Text=WaitingForForeground;
            return;
        } catch(Exception e) {
            if(version!=epoch || taskId!=id || closing)return;
            lastStepOutcomeUncertainOrBlocked = true;
            if(!String.IsNullOrEmpty(pendingSkillKey)) { DesktopSkillCache.Invalidate(pendingSkillKey); pendingSkillKey = ""; pendingSkillPrevHash = ""; }
            string knownOutcome;
            bool wasVerified=commandId.Length>0 && journal.TryGetValue(commandId,out knownOutcome) && knownOutcome=="ok";
            LocalPause();RestoreSelfAfterTask();status.Text=FailureText(e);if(!wasVerified)failure=e;
        }
        if(failure!=null) {
            try { await ReportStepFailure(id,connectionToken,epoch,commandId,failure); } catch { /* Keep the original safe failure; never retry desktop input here. */ }
        }
        } finally {
            if(shot!=null && shot.Popup!=null)shot.Popup.Release();
            working=false;observingForeground=false;executingKind="";
            if(!closing) {
                ShowTaskControls();if(Changed!=null)Changed();
                if(advance) QueueNextStep(id,connectionToken,version);
            }
        }
    }
    async Task<Dictionary<string,object>> Ack(string id,string commandId,string outcome,string note) { return await Request("tasks/"+id+"/ack",new {commandId,outcome,note}); }
    async void BeginFolderCreation() { await Safe(RunFolderCreation); }
    async void BeginRemoteFolderPick(string requestId, string connectionToken) {
        if(remoteFolderPicking || closing || string.IsNullOrEmpty(requestId)) return;
        remoteFolderPicking = true;
        lastPickFolderRequestId = requestId;
        bool canceled = false;
        string pickedPath = "";
        string errText = "";
        try {
            UpdateLocalStatusText("请在弹出的窗口中选择需要本机极速处理的素材文件夹...");
            bool chosen = LocalPythonRunner.PickLocalFolderDialog(
                null,
                "选择本机原片或视频文件夹（原片留在本机零上传，极速修图/剪辑）",
                out pickedPath
            );
            canceled = !chosen;
        } catch(Exception ex) {
            errText = ex is InvalidOperationException ? ex.Message : FailureText(ex);
        }
        try {
            if(!closing && token == connectionToken) {
                await Request("pick-folder", new {
                    requestId = requestId,
                    canceled = canceled,
                    path = pickedPath ?? "",
                    error = errText ?? ""
                });
            }
            if(!closing && !HasActiveLocalScripts && !localPythonSetupRunning) {
                if(errText.Length > 0) UpdateLocalStatusText("选择文件夹未成功：" + errText);
                else if(!canceled && pickedPath.Length > 0) UpdateLocalStatusText("已选定本机素材目录：" + pickedPath);
                else UpdateLocalStatusText("已取消选择本机文件夹。");
            }
        } catch {
            // Best effort report back to web polling loop
        } finally {
            remoteFolderPicking = false;
        }
    }
    async void BeginLocalPythonSetup() {
        if(localPythonSetupRunning || closing) return;
        localPythonSetupRunning = true;
        try {
            status.Text = "正在自动配置本机 Python 修图/剪辑环境...";
            using(var cts = new System.Threading.CancellationTokenSource()) {
                await LocalPythonRunner.EnsureEnvironmentAsync((pct, stage) => {
                    if(!closing && !InvokeRequired) status.Text = stage + " (" + pct + "%)";
                    else if(!closing && IsHandleCreated) {
                        try { BeginInvoke(new Action(() => { if(!closing) status.Text = stage + " (" + pct + "%)"; })); } catch {}
                    }
                }, cts.Token);
            }
            if(!closing) status.Text = "本机 Python 修图/剪辑环境已就绪，随时可接收本机修图/剪辑任务。";
        } catch(Exception ex) {
            if(!closing) status.Text = "自动配置 Python 环境失败：" + FailureText(ex);
        } finally {
            localPythonSetupRunning = false;
            if(!closing && Changed != null) Changed();
        }
    }
    void UpdateLocalStatusText(string text) {
        if(closing) return;
        if(!InvokeRequired) {
            status.Text = text;
        } else if(IsHandleCreated) {
            try { BeginInvoke(new Action(() => { if(!closing) status.Text = text; })); } catch {}
        }
    }
    async void BeginLocalScriptJob(Dictionary<string,object> job, string connectionToken) {
        if(closing) return;
        string jobId = S(job, "id");
        string attemptId = S(job, "attemptId");
        if(jobId.Length == 0 || attemptId.Length == 0) return;
        var cts = new System.Threading.CancellationTokenSource();
        int runningCount = 0;
        lock (localScriptPoolLock) {
            if (activeLocalScripts.ContainsKey(jobId)) {
                cts.Dispose();
                return;
            }
            activeLocalScripts[jobId] = cts;
            runningCount = activeLocalScripts.Count;
        }
        Action ensureToken = () => {
            if(closing || token != connectionToken || authorizationId.Length == 0) {
                try { cts.Cancel(); } catch {}
                throw new OperationCanceledException("本机连接或授权状态已变化");
            }
        };
        try {
            string prefix = runningCount > 1 ? ("[并行" + runningCount + "] ") : "";
            UpdateLocalStatusText(prefix + "本机静默执行：" + S(job, "title"));
            await LocalPythonRunner.RunJobAsync(
                job,
                async (nextStatus, stage, progress) => {
                    ensureToken();
                    int curRunning = ActiveLocalScriptCount;
                    string pfx = curRunning > 1 ? ("[并行" + curRunning + "] ") : "";
                    UpdateLocalStatusText(pfx + stage + " (" + progress + "%)");
                    var res = await Request("script-jobs/" + jobId + "/progress", new { attemptId, status = nextStatus, stage, progress });
                    return res.ContainsKey("canceled") && Object.Equals(res["canceled"], true);
                },
                async previewPayload => {
                    ensureToken();
                    previewPayload["attemptId"] = attemptId;
                    await Request("script-jobs/" + jobId + "/preview", previewPayload);
                },
                async (ok, localOutputDir, summary, errorNote) => {
                    if(token != connectionToken) return;
                    await Request("script-jobs/" + jobId + "/complete", new { attemptId, ok, localOutputDir, summary, errorNote });
                    if(!closing) {
                        UpdateLocalStatusText(ok ? ("本机完成，成品已保存于：" + localOutputDir) : ("本机任务未完成：" + errorNote));
                    }
                },
                cts.Token,
                async (fileId, targetFile, dlCt) => {
                    ensureToken();
                    string url = Base + "script-jobs/" + jobId + "/assets/" + fileId;
                    using(var req = new HttpRequestMessage(HttpMethod.Get, url)) {
                        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", connectionToken);
                        using(var resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, dlCt).ConfigureAwait(false)) {
                            if(!resp.IsSuccessStatusCode) return false;
                            using(var srcStream = await resp.Content.ReadAsStreamAsync().ConfigureAwait(false))
                            using(var dstStream = new FileStream(targetFile, FileMode.Create, FileAccess.Write, FileShare.None, 65536, true)) {
                                await srcStream.CopyToAsync(dstStream, 65536, dlCt).ConfigureAwait(false);
                            }
                            return true;
                        }
                    }
                }
            );
        } catch(Exception ex) {
            if(!closing) UpdateLocalStatusText("本机 Python 执行中断：" + FailureText(ex));
        } finally {
            lock (localScriptPoolLock) {
                activeLocalScripts.Remove(jobId);
            }
            cts.Dispose();
            if(!closing && Changed != null) Changed();
        }
    }
    async Task DownloadTaskAttachment(Native.FolderAttachment attachment,string id,string attempt,string grant,string connectionToken,Func<Task> check,System.Threading.CancellationToken stop) {
        Guid taskGuid,attemptGuid,grantGuid;
        if(!Guid.TryParse(id,out taskGuid) || !Guid.TryParse(attempt,out attemptGuid) || !Guid.TryParse(grant,out grantGuid))
            throw new IOException("附件任务的授权编号无效。");
        string path=Base+"tasks/"+taskGuid+"/folder-attachment?attemptId="+attemptGuid+"&authorizationId="+grantGuid;
        if(attachment.Id!=null)path+="&fileId="+attachment.Id;
        using(var deadline=System.Threading.CancellationTokenSource.CreateLinkedTokenSource(stop))
        using(var request=new HttpRequestMessage(HttpMethod.Get,path)) {
            deadline.CancelAfter(TimeSpan.FromMinutes(3));request.Headers.Authorization=new AuthenticationHeaderValue("Bearer",connectionToken);
            using(var response=await http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,deadline.Token)) {
                if(!response.IsSuccessStatusCode)throw new IOException("无法读取本次任务授权的附件（HTTP "+(int)response.StatusCode+"）。");
                if(response.Content.Headers.ContentLength.HasValue && response.Content.Headers.ContentLength.Value!=attachment.Length)
                    throw new IOException("任务附件大小与授权回执不一致。");
                using(var stream=await response.Content.ReadAsStreamAsync())
                using(deadline.Token.Register(stream.Dispose)) {
                    var bytes=new byte[attachment.Length];int offset=0;
                    while(offset<bytes.Length) {
                        await check();
                        int read=await stream.ReadAsync(bytes,offset,Math.Min(131072,bytes.Length-offset),deadline.Token);
                        if(read==0)throw new IOException("附件传输中断，请重试。");
                        offset+=read;
                    }
                    if(await stream.ReadAsync(new byte[1],0,1,deadline.Token)!=0)throw new IOException("附件传输长度超出授权范围。");
                    await Task.Run(()=>attachment.SetContent(bytes),deadline.Token);
                }
            }
        }
    }
    async Task RunFolderCreation() {
        if(working || allowing || !Authorized || BrowserOnly || BoundTask || !IsFolderBatch)return;
        string expectedAction=NativeAction;
        string id=taskId,grant=authorizationId,connectionToken=token,attempt=S(task,"folderCreationAttemptId");
        long version=epoch;
        Guid parsed;
        if(!Guid.TryParse(attempt,out parsed))throw new Exception("未收到本次桌面批量任务的编号。");
        working=true;backgroundAttemptId=attempt;
        string route="tasks/"+id+"/folder-creation";
        Action check=()=>{
            CheckStart(id,connectionToken,version,grant);
            if(backgroundAttemptId!=attempt || NativeAction!=expectedAction || S(task,"folderCreationAttemptId")!=attempt || (state!="WAITING" && state!="RUNNING"))
                throw new OperationCanceledException("桌面批量任务已停止。");
        };
        Func<Task<Dictionary<string,object>>> claim=async()=>{
            check();
            var result=await Request(route,new {action="start",authorizationId=grant,attemptId=attempt});
            check();
            if(S(result,"id")!=id || S(result,"folderCreationAttemptId")!=attempt || S(result,"status")!="RUNNING" || S(result,"nativeAction")!=expectedAction)
                throw new OperationCanceledException("本次桌面批量任务授权已失效。");
            return result;
        };
        string handoff=null;
        try {
            try {
            var start=await claim();
            task=start;state="RUNNING";
            status.Text=Native.CopiesAttachments(expectedAction)?"正在后台分发聊天附件并核验各子目录中的副本，可以继续使用键鼠。":
                expectedAction==Native.CreateEntries?"正在用本机代码后台创建并核验桌面文件，可以继续使用键鼠。":
                expectedAction==Native.CreateFoldersWithNotes?"正在后台创建并核对子目录和同名文本文件，可以继续使用键鼠。":
                expectedAction==Native.CreateNotes?"正在各子目录中创建并核对同名文本文件，可以继续使用键鼠。":"正在后台创建并核对文件夹，可以继续使用键鼠。";
            var lease=Stopwatch.StartNew();
            var ui=Stopwatch.StartNew();
            Func<Task> checkpoint=async()=>{
                if(ui.ElapsedMilliseconds>=40) { await Task.Delay(1);ui.Restart(); }
                check();
                if(lease.ElapsedMilliseconds>=2000) {await claim();lease.Restart();}
            };
            string planKey=expectedAction==Native.CreateEntries?"desktopEntryPlan":"folderCreation";
            var plan=D(start.ContainsKey(planKey)?start[planKey]:null);
            int verified;
            string[] verifiedDigests=null;
            if(expectedAction==Native.CreateEntries || expectedAction==Native.CreateFoldersWithNotes || Native.CopiesAttachments(expectedAction)) {
                var steps=FilePlanRunner.ReadSteps(start.ContainsKey("folderSteps")?start["folderSteps"]:null);
                if(!steps.SequenceEqual(Native.FolderSteps(expectedAction)))throw new IOException("任务授权与文件执行脚本不一致。");
                folderPlanStop=new System.Threading.CancellationTokenSource();
                try {
                    Native.FolderAttachment[] sources=null;
                    if(expectedAction==Native.CopyAttachment)sources=new[]{new Native.FolderAttachment(D(start.ContainsKey("folderAttachment")?start["folderAttachment"]:null))};
                    else if(Native.CopiesAttachments(expectedAction))sources=Native.FolderAttachment.ReadList(start.ContainsKey("folderAttachments")?start["folderAttachments"]:null);
                    if(sources!=null)foreach(var attachment in sources) {
                        await DownloadTaskAttachment(attachment,id,attempt,grant,connectionToken,checkpoint,folderPlanStop.Token);
                        await checkpoint();
                    }
                    verified=await executeFileScript(plan,steps,checkpoint,folderPlanStop.Token,sources);
                    if(sources!=null)verifiedDigests=sources.Select(a=>a.Digest).ToArray();
                }
                finally {folderPlanStop.Dispose();folderPlanStop=null;}
            } else verified=await executeFolderBatch(plan,checkpoint,expectedAction);
            check();
            var completion=new Dictionary<string,object>{{"action","complete"},{"authorizationId",grant},{"attemptId",attempt},{"verifiedCount",verified}};
            if(expectedAction==Native.CopyAttachment)completion["sha256"]=verifiedDigests[0];
            else if(verifiedDigests!=null)completion["sha256s"]=verifiedDigests;
            var result=await Request(route,completion);
            if(CurrentStart(id,connectionToken,version,grant)) {task=result;state=S(result,"status");status.Text=TaskStage(result);}
        } catch(Exception error) {
            if(!CurrentStart(id,connectionToken,version,grant))return;
            status.Text=FailureText(error);
            if(!(error is HttpRequestException || error is OperationCanceledException || error is ApiFailure))handoff=status.Text;
            }
            if(handoff!=null) {
                var result=await Request("tasks/"+id+"/control",new {action="handoff",startupFailure=true,attemptId=attempt,note=handoff});
                if(CurrentStart(id,connectionToken,version,grant)){task=result;state=S(result,"status");status.Text=TaskStage(result);}
            }
        } finally {working=false;backgroundAttemptId="";if(!closing)ShowTaskControls();}
    }
    async void BeginBackgroundCopy() {await Safe(RunBackgroundCopy);}
    async Task RunBackgroundCopy() {
        if(working || allowing || authorizationId.Length==0 || !IsBackgroundCopy || BrowserOnly || BoundTask)return;
        string id=taskId,grant=authorizationId,connectionToken=token;
        long version=epoch;
        var seed=task;bool recovering=state=="RUNNING";
        var saved=D(seed.ContainsKey("backgroundCopyAttempt")?seed["backgroundCopyAttempt"]:null);
        string attempt=recovering?S(saved,"attemptId"):Guid.NewGuid().ToString();
        Guid parsed;if(!Guid.TryParse(attempt,out parsed))return;
        working=true;backgroundAttemptId=attempt;
        Action check=()=>{
            CheckStart(id,connectionToken,version,grant);
            if(backgroundAttemptId!=attempt || (state!="WAITING" && state!="RUNNING"))throw new OperationCanceledException("原后台任务已暂停或停止");
        };
        Func<string,string,Task<Dictionary<string,object>>> send=(action,note)=>Request("tasks/"+id+"/background-copy",new{action,authorizationId=grant,attemptId=attempt,note});
        string handoff=null;
        try {
        try {
            if(!recovering) {await send("start","后台复制已接单");check();state="RUNNING";}
            var spec=D(seed.ContainsKey("fileCopy")?seed["fileCopy"]:null);
            if(spec.Count==0)throw new Exception("缺少本次后台复制的文件范围。");
            status.Text="正在后台核对文件，电脑可以正常使用。";
            if(recovering) {
                if(!saved.ContainsKey("permitted") || !Object.Equals(saved["permitted"],true))throw new Exception("后台尝试已中断且未取得写入许可，请核对原任务。");
                var verified=Native.ExplorerCopy.ForBackgroundVerification(spec,S(seed,"instruction"),id+":"+grant,ReadFolderReceipt,attempt);
                await verified.VerifyPastedFiles(check);
            } else {
                var copy=new Native.ExplorerCopy(spec,S(seed,"instruction"),id+":"+grant,ReadFolderReceipt,value=>SaveProtected(folderReceipt,value));
                await send("permit","来源与目标已核对，申请一次后台写入");check();
                var last=Stopwatch.StartNew();
                Func<Task> lease=async()=>{
                    check();
                    if(last.ElapsedMilliseconds>=2200) {
                        await send("check","检查原后台任务授权");check();last.Restart();
                    }
                };
                status.Text="正在后台复制文件，电脑可以正常使用。";
                await copy.RunBackground(attempt,lease,check);
            }
            check();
            var done=await send("complete","后台复制已逐项核对文件内容和原目录。");
            if(CurrentStart(id,connectionToken,version,grant)) {
                task=done;state=S(done,"status");LocalPause();status.Text=TaskStage(done);
            }
        } catch(Exception e) {
            if(CurrentStart(id,connectionToken,version,grant) && (state=="WAITING" || state=="RUNNING")) {
                status.Text=FailureText(e);
                // A lost response may have committed the original attempt. Poll for it;
                // never write the files again on an uncertain network response.
                if(!(e is HttpRequestException) && !(e is TaskCanceledException) && !(e is ApiFailure)) {
                    handoff=FailureText(e);
                }
            }
        }
        if(handoff!=null) {try {await send("handoff",handoff);} catch {}}
        } finally {working=false;backgroundAttemptId="";if(!closing)ShowTaskControls();}
    }
    async void BeginPasteVerification(Dictionary<string,object> verify) {
        string id=taskId,grant=authorizationId,connectionToken=token,command=S(verify,"commandId");
        Guid parsed;
        if(grant!=S(verify,"authorizationId") || !Guid.TryParse(command,out parsed) || working || armed || allowing)return;
        long version=epoch;var seed=task;working=true;previousVerificationId=command;
        Action check=()=>{
            CheckStart(id,connectionToken,version,grant);
            var latest=D(task.ContainsKey("fileCopyVerification")?task["fileCopyVerification"]:null);
            if((state!="RUNNING" && state!="NEEDS_USER") || S(latest,"commandId")!=command ||
                S(latest,"authorizationId")!=grant)throw new OperationCanceledException("原任务已更改");
        };
        string outcome="uncertain",note="";
        try {
            try {
                check();string recorded;
                if(!journal.TryGetValue(command,out recorded) || (recorded!="ok" && recorded!="uncertain" && recorded!="blocked"))
                    throw new Exception("缺少原粘贴指令在本机的执行日志。");
                var spec=D(seed.ContainsKey("fileCopy")?seed["fileCopy"]:null);
                var local=Native.ExplorerCopy.ForVerification(spec,S(seed,"instruction"),id+":"+grant,ReadFolderReceipt,command);
                if(local.VerifiedUnsent) {
                    if(recorded=="ok")throw new Exception("原命令成功记录与未发键阶段不一致，请核对。");
                    outcome="blocked";note="原任务的粘贴尚未发出，已核验来源清单和该任务创建的空目录。";
                } else {
                    if(recorded=="blocked")throw new Exception("原命令日志与粘贴阶段不一致，请核对。");
                    await local.VerifyPastedFiles(check);outcome="ok";note="已还原原粘贴回执，源与目标内容逐项核验一致。";
                }
            } catch(Exception e) {note=FailureText(e);}
            check();
            var corrected=await Request("tasks/"+id+"/ack",new{commandId=command,outcome,fileCopyVerified=true,authorizationId=grant,note});
            if(CurrentStart(id,connectionToken,version,grant)) {
                task=corrected;state=S(task,"status");status.Text=TaskStage(task);
                autoAttemptedId="";LocalPause();
                if(outcome=="blocked" && state=="NEEDS_USER")previousVerificationId="";
            }
        } catch {previousVerificationId="";} // an interrupted read-only report can be retried
        finally {working=false;if(!closing)ShowTaskControls();}
    }
    // Self-tests use a hidden form, fake HTTP and a fresh temporary directory.
    // They never start the engine, load real credentials, install hooks or send desktop input.
    sealed class FakeHandler : HttpMessageHandler {
        public Func<HttpRequestMessage,HttpResponseMessage> Reply;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,System.Threading.CancellationToken cancellationToken) { return Task.FromResult(Reply(request)); }
    }
    AssistantForm(HttpMessageHandler handler,string isolatedFolder) : this() {
        http.Dispose(); http=new HttpClient(handler); folder=isolatedFolder; isolatedPreview=true;
    }
    static HttpResponseMessage TestResponse(int code,string body) { return new HttpResponseMessage((HttpStatusCode)code){Content=new StringContent(body,Encoding.UTF8,"application/json")}; }
    public static int ConnectionSelfTest() {
        string isolated=Path.Combine(Path.GetTempPath(),"xuti-connection-test-"+Guid.NewGuid().ToString("N"));
        try {
            var fake=new FakeHandler();
            using(var form=new AssistantForm(fake,isolated)) {
                Native.DesktopExplorerSelfTest(isolated);
                Native.ExplorerCopy.SelfTest(isolated);
                Native.FolderCreationSelfTest(isolated);
                Native.WeComSelfTest(isolated);
                Native.DesktopHostSelfTest();
                System.Threading.SynchronizationContext.SetSynchronizationContext(null);
                FilePlanRunner.SelfTest();
                Action seed=()=>{form.token=new string('a',64);form.owner="Isolated self-test";form.deviceId=Guid.NewGuid().ToString();form.authorizationId=Guid.NewGuid().ToString();};
                seed(); string grant=form.authorizationId;
                form.taskId=Guid.NewGuid().ToString();form.approvedId=form.taskId;form.activeAuthorizationId=grant;form.state="RUNNING";form.armed=true;
                long currentEpoch=form.epoch;
                if(!form.CanContinueStep(form.taskId,form.token,currentEpoch))throw new Exception("Acknowledged running step cannot continue");
                form.QueueNextStep(form.taskId,form.token,currentEpoch);
                if(!form.nextStepTimer.Enabled)throw new Exception("Acknowledged step was not scheduled immediately");
                var launchReceipt=new Dictionary<string,object>{{"id",form.taskId},{"status","RUNNING"},{"stage","Opening"},{"followApp","qishui"}};
                if(!form.ApplyStepReceipt(form.taskId,form.token,currentEpoch,launchReceipt) || form.followApp!="qishui" ||
                   !form.CanContinueStep(form.taskId,form.token,currentEpoch))
                    throw new Exception("Explicit takeover interrupted a permitted app launch");
                var terminalReceipt=new Dictionary<string,object>{{"id",form.taskId},{"status","DONE"},{"stage","Completed"}};
                if(form.ApplyStepReceipt(form.taskId,form.token,currentEpoch-1,terminalReceipt)||!form.armed)
                    throw new Exception("Stale receipt changed active task state");
                if(form.ApplyStepReceipt(form.taskId,form.token,currentEpoch,terminalReceipt)||form.armed||form.state!="DONE")
                    throw new Exception("Terminal receipt did not immediately stop continuation");
                if(form.followApp.Length!=0||form.nextStepTimer.Enabled||form.CanContinueStep(form.taskId,form.token,currentEpoch))throw new Exception("A stale continuation survived pause");
                form.taskId="";form.approvedId="";form.activeAuthorizationId="";form.state="";
                fake.Reply=req=>{var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));if(!req.RequestUri.AbsolutePath.EndsWith("/poll")||!Object.Equals(body["statusOnly"],true)||body.ContainsKey("localBrowser"))throw new Exception("Status refresh advertised a working engine");return TestResponse(200,"{\"data\":{\"authorizationId\":\""+grant+"\",\"task\":{\"status\":\"WAITING\"}}}");};
                form.RefreshStatus().GetAwaiter().GetResult();
                if(!form.Connected||!form.Authorized||form.taskId.Length>0||form.armed)throw new Exception("Status changed valid authorization or started execution");
                foreach(int code in new[]{401,403}) {
                    seed();fake.Reply=req=>TestResponse(code,"{\"error\":{\"message\":\"expired\"}}");
                    form.RefreshStatus().GetAwaiter().GetResult();
                    if(form.Connected||form.Authorized||form.deviceId.Length>0)throw new Exception("Expired credential retained");
                }
                seed();string retained=form.token;grant=form.authorizationId;
                fake.Reply=req=>{throw new HttpRequestException("isolated network failure");};
                bool network=false;try{form.RefreshStatus().GetAwaiter().GetResult();}catch(ApiFailure e){network=e.Status==503;}
                if(!network||form.token!=retained||form.authorizationId!=grant)throw new Exception("Network error erased saved authorization");
                seed();fake.Reply=req=>{form.token=new string('b',64);form.deviceId="new-device";form.permissionEpoch++;return TestResponse(401,"{}");};
                form.RefreshStatus().GetAwaiter().GetResult();
                if(form.token!=new string('b',64)||form.deviceId!="new-device")throw new Exception("Late status erased a newer connection");
                seed();fake.Reply=req=>TestResponse(200,"{\"data\":{\"authorizationId\":null}}");
                form.RefreshStatus().GetAwaiter().GetResult();
                if(!form.Connected||form.Authorized)throw new Exception("Remote revocation did not preserve unprivileged connection");
                seed();form.authorizationId="";int revocations=0;
                fake.Reply=req=>{if(req.RequestUri.AbsolutePath.EndsWith("/authorization")){revocations++;bool blocked=false;try{form.RequestAuthorization(form.deviceId).GetAwaiter().GetResult();}catch(Exception e){blocked=e.Message.Contains("状态正在更新");}if(!blocked)throw new Exception("New consent overlapped an in-flight old revoke");return TestResponse(200,"{\"data\":{}}");}return TestResponse(200,"{\"data\":{\"authorizationId\":\""+Guid.NewGuid().ToString()+"\"}}");};
                form.RefreshStatus().GetAwaiter().GetResult();
                if(form.Authorized||revocations!=1)throw new Exception("Status elevated an unconfirmed local grant");
                Action newTask=()=>{seed();form.taskId=Guid.NewGuid().ToString();form.task=new Dictionary<string,object>{{"id",form.taskId},{"status","WAITING"},{"stage","Waiting"}};form.state="WAITING";form.armed=false;form.allowing=false;form.working=false;form.manualPauseSent=false;form.manualPausePending=false;form.manualPauseVersion=-1;form.startFailureNote="";form.autoAttemptedId="";form.epoch++;};
                foreach(string batchAction in new[]{Native.CreateEntries,Native.CreateFolders,Native.CreateNotes,Native.CreateFoldersWithNotes,Native.CopyAttachment,Native.CopyAttachments,Native.CreateFoldersWithAttachments}) {
                newTask();
                string batchAttempt=Guid.NewGuid().ToString();
                form.task["nativeAction"]=batchAction;form.task["folderCreationAttemptId"]=batchAttempt;
                int batchRequests=0,batchExecutions=0,downloads=0;
                bool plural=batchAction==Native.CopyAttachments || batchAction==Native.CreateFoldersWithAttachments;
                var fixtures=new[]{
                    new{id=Guid.NewGuid().ToString(),name="test 文档.txt",bytes=3,sha256="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},
                    new{id=Guid.NewGuid().ToString(),name="second.txt",bytes=4,sha256="88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589"}
                };
                fake.Reply=req=>{
                    if(req.Method==HttpMethod.Get && Native.CopiesAttachments(batchAction) && batchRequests==1) {
                        if(!req.RequestUri.AbsolutePath.EndsWith("/"+form.taskId+"/folder-attachment") || !req.RequestUri.Query.Contains("attemptId="+batchAttempt) ||
                            !req.RequestUri.Query.Contains("authorizationId="+form.authorizationId) || req.Headers.Authorization.Parameter!=form.token)
                            throw new Exception("Attachment download was not bound to task, device and attempt");
                        if(plural && !req.RequestUri.Query.Contains("fileId="+fixtures[downloads].id))throw new Exception("Wrong file in attachment set");
                        if(!plural && req.RequestUri.Query.Contains("fileId="))throw new Exception("Legacy attachment was requested with fileId");
                        return new HttpResponseMessage(HttpStatusCode.OK){Content=new ByteArrayContent(Encoding.ASCII.GetBytes(downloads++==0?"abc":"abcd"))};
                    }
                    var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));
                    batchRequests++;
                    if(!req.RequestUri.AbsolutePath.EndsWith("/folder-creation") || S(body,"attemptId")!=batchAttempt || S(body,"authorizationId")!=form.authorizationId)
                        throw new Exception("Folder batch used the wrong authorization, attempt or endpoint");
                    if(batchRequests==1 && S(body,"action")=="start")
                        return TestResponse(200,form.json.Serialize(new{data=new{id=form.taskId,status="RUNNING",nativeAction=batchAction,folderCreationAttemptId=batchAttempt,folderSteps=Native.FolderSteps(batchAction),desktopEntryPlan=new{parentName="test",createParent=true,textFileNames=new[]{"A.txt","B.txt"}},folderCreation=new{parentName="test",folderNames=new[]{"A","B"}},folderAttachment=fixtures[0],folderAttachments=fixtures}}));
                    if(batchRequests==2 && S(body,"action")=="complete" && S(body,"verifiedCount")=="2" &&
                        (plural?((object[])body["sha256s"]).Cast<string>().SequenceEqual(fixtures.Select(f=>f.sha256)):!body.ContainsKey("sha256s")) &&
                        (batchAction==Native.CopyAttachment?S(body,"sha256")==fixtures[0].sha256:!body.ContainsKey("sha256")))
                        return TestResponse(200,"{\"data\":{\"status\":\"DONE\"}}");
                    throw new Exception("Unexpected folder batch request");
                };
                form.executeFolderBatch=async(plan,checkpoint,action)=>{
                    if(action!=batchAction)throw new Exception("Wrong folder operation");
                    batchExecutions++;
                    form.ManualInput(Native.MouseInputReason(0x0201,0));
                    form.ManualInput(Native.KeyInputReason(0x0100,0));
                    await checkpoint();
                    if(form.manualPausePending || S(plan,"parentName")!="test")throw new Exception("Background batch lost its plan or paused on foreground input");
                    return 2;
                };
                form.executeFileScript=(plan,steps,checkpoint,stop,sources)=>{
                    if(!steps.SequenceEqual(Native.FolderSteps(batchAction)) || (sources!=null)!=Native.CopiesAttachments(batchAction) ||
                        (sources!=null && (sources.Length!=(plural?2:1) || Encoding.ASCII.GetString(sources[0].Content)!="abc" ||
                            (plural && Encoding.ASCII.GetString(sources[1].Content)!="abcd"))))throw new Exception("Unexpected executable batch or attachment");
                    return form.executeFolderBatch(plan,checkpoint,batchAction);
                };
                form.StartTask(true).GetAwaiter().GetResult();
                if(batchExecutions!=1 || batchRequests!=2 || form.state!="DONE" || form.armed)throw new Exception("Background folder batch used foreground input or completed without verification");
                }
                newTask();int calls=0;string firstTask=form.taskId,firstToken=form.token;
                var queued=new List<Action>();form.manualPauseDispatch=queued.Add;form.allowing=true;form.executingKind="type";
                if(!form.explicitTakeoverOnly || form.CanYieldForeground)throw new Exception("Explicit takeover mode must be enabled by default without passive yielding");
                form.ManualInput(Native.KeyInputReason(0x0100,0));
                form.ManualInput(Native.MouseInputReason(0x0201,0));
                form.ManualInput(Native.MouseInputReason(0x020A,0));
                if(queued.Count!=0||form.manualPausePending||form.foregroundInputAt!=DateTime.MinValue)throw new Exception("Physical input must not auto-pause or yield AI automation in explicit takeover mode");
                form.TriggerExplicitPause("你已点击人工接管，当前由你控制桌面");
                long pauseVersion=form.manualPauseVersion;
                form.TriggerExplicitPause("duplicate takeover");
                if(queued.Count!=1||form.armed||!form.manualPauseNote.Contains("人工接管"))throw new Exception("Explicit manual takeover was not deduplicated");
                fake.Reply=req=>{calls++;if(!req.RequestUri.AbsolutePath.EndsWith("/"+firstTask+"/control"))throw new Exception("Pause targeted another task");return TestResponse(200,"{\"data\":{\"status\":\"PAUSED\",\"stage\":\"manual takeover\"}}");};
                form.ReportManualPause(firstTask,firstToken,pauseVersion,form.manualPauseNote).GetAwaiter().GetResult();
                if(calls!=1||form.state!="PAUSED"||form.manualPausePending)throw new Exception("Manual pause was not reported once");
                form.taskId=Guid.NewGuid().ToString();
                form.ReportManualPause(firstTask,firstToken,pauseVersion,"old task").GetAwaiter().GetResult();
                form.ReportManualPause(form.taskId,new string('b',64),form.epoch,"old token").GetAwaiter().GetResult();
                form.ReportManualPause(form.taskId,form.token,form.epoch-1,"old epoch").GetAwaiter().GetResult();
                if(calls!=1)throw new Exception("Stale pause reached the API");
                newTask();form.allowing=true;form.executingKind="";form.TriggerExplicitPause("你已点击人工接管");
                pauseVersion=form.manualPauseVersion;firstTask=form.taskId;firstToken=form.token;
                fake.Reply=req=>{form.LocalPause();throw new HttpRequestException("pause network failure");};
                try{form.ReportManualPause(firstTask,firstToken,pauseVersion,form.manualPauseNote).GetAwaiter().GetResult();}catch(HttpRequestException){}
                if(form.manualPausePending)throw new Exception("Failed pause retained a pending flag after epoch changed");
                newTask();form.armed=true;form.working=true;form.observingForeground=true;form.explicitTakeoverOnly=false;
                form.selected=new WindowChoice();form.activeAuthorizationId=form.authorizationId;
                int previousPauseCount=queued.Count;long activeEpoch=form.epoch;
                form.ManualInput(Native.KeyInputReason(0x0100,0));
                var inputAt=form.foregroundInputAt;
                if(inputAt==DateTime.MinValue || !form.armed || form.epoch!=activeEpoch || queued.Count!=previousPauseCount ||
                   !WaitingForWindow(true,inputAt,inputAt.AddSeconds(1)) || !WaitingForWindow(false,inputAt,inputAt.AddMinutes(1)) ||
                   WaitingForWindow(true,inputAt,inputAt.AddSeconds(4)))throw new Exception("User input during observation must yield until the original window is idle");
                form.LocalPause();form.selected=null;form.activeAuthorizationId="";form.explicitTakeoverOnly=true;
                if(form.foregroundInputAt!=DateTime.MinValue || form.CanYieldForeground)throw new Exception("Explicit pause retained an automatic continuation");
                newTask();int starts=0;form.startWindowOverride=()=>{starts++;return null;};calls=0;
                fake.Reply=req=>{calls++;var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));if(S(body,"action")!="handoff"||!body.ContainsKey("startupFailure")||!Convert.ToBoolean(body["startupFailure"]))throw new Exception("Startup failure was not marked");return TestResponse(200,"{\"data\":{\"status\":\"NEEDS_USER\",\"stage\":\"Open an application then continue\"}}");};
                form.StartTask(true).GetAwaiter().GetResult();
                if(calls!=1||starts!=1||form.state!="NEEDS_USER"||form.armed)throw new Exception("Pre-allow failure remained waiting");
                newTask();calls=0;form.startWindowOverride=()=>{form.LocalPause();form.state="PAUSED";return null;};
                form.StartTask(true).GetAwaiter().GetResult();
                if(calls!=0||form.state!="PAUSED")throw new Exception("Canceled startup overwrote a user pause");
                newTask();string newerTask=Guid.NewGuid().ToString();form.startWindowOverride=()=>{form.taskId=newerTask;return null;};
                form.StartTask(true).GetAwaiter().GetResult();
                if(calls!=0||form.taskId!=newerTask)throw new Exception("Old startup reported against a new task");
                foreach(bool locateOnly in new[]{true,false}) {
                    newTask();form.task["startLocation"]="wecom";var actions=new List<string>();
                    var target=new WindowChoice{Title="Private chat title",App="WXWork"};
                    form.wecomOverride=(check,beforeLaunch)=>{
                        check();actions.Add("foreground");beforeLaunch();return Task.FromResult(target);
                    };
                    fake.Reply=req=>{
                        var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));
                        string action=S(body,"action");actions.Add(action);
                        if(action=="ready_wecom" && (S(body,"windowId")!=target.Id || S(body,"application")!="WXWork" || S(body,"window")!="企业微信"))
                            throw new Exception("WeCom readiness must identify the window without a contact or chat title");
                        return TestResponse(200,"{\"data\":{\"status\":\""+(action=="ready_wecom" && locateOnly?"DONE":"RUNNING")+"\"}}");
                    };
                    form.StartTask(true).GetAwaiter().GetResult();
                    if(!actions.SequenceEqual(new[]{"start_wecom","foreground","ready_wecom"}) || form.armed==locateOnly ||
                        (!locateOnly && (form.wecomTaskId!=form.taskId || form.selected!=target)))
                        throw new Exception("WeCom startup must claim once, bind a verified target, and skip capture for locating only");
                }
                newTask();form.task["startLocation"]="wecom";form.authorizationId="";
                form.wecomOverride=(check,beforeLaunch)=>{throw new Exception("WeCom started without a remembered grant");};
                fake.Reply=req=>{
                    var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));
                    if(S(body,"action")!="handoff" || S(body,"note").Contains("without a remembered grant"))throw new Exception("Invalid unauthorised WeCom action");
                    return TestResponse(200,"{\"data\":{\"status\":\"NEEDS_USER\"}}");
                };
                form.StartTask(true).GetAwaiter().GetResult();
                form.wecomOverride=null;
                foreach(string nativeAction in new[]{"focus_notepad","open_notepad"}) {
                    newTask();form.task["nativeAction"]=nativeAction;
                    var events=new List<string>();string attempt=null;
                    var target=new WindowChoice{Title="Notepad test",App="notepad"};
                    form.notepadOverride=(operation,check)=>{
                        check();if(operation!=nativeAction)throw new Exception("Focus changed to launch");
                        events.Add("verified_foreground");return Task.FromResult(target);
                    };
                    fake.Reply=req=>{
                        var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));
                        string action=S(body,"action");events.Add(action);
                        if(!req.RequestUri.AbsolutePath.EndsWith("/tasks/"+form.taskId+"/control")||S(body,"authorizationId")!=form.authorizationId)throw new Exception("Native operation left the authorized device task");
                        if(action=="start_native") { attempt=S(body,"attemptId");Guid parsed;if(!Guid.TryParse(attempt,out parsed))throw new Exception("Missing native claim ID"); }
                        else if(action!="complete_native"||S(body,"attemptId")!=attempt||S(body,"windowId")!=target.Id||S(body,"application")!="notepad")throw new Exception("No confirmed notepad");
                        return TestResponse(200,form.json.Serialize(new{data=new{id=form.taskId,nativeAction,status=action=="start_native"?"RUNNING":"DONE"}}));
                    };
                    form.StartTask(true).GetAwaiter().GetResult();
                    if(form.state!="DONE"||form.armed||!events.SequenceEqual(new[]{"start_native","verified_foreground","complete_native"}))throw new Exception("Notepad task bypassed claim, verification or completion");
                }
                newTask();form.task["nativeAction"]="type_notepad";form.task["previousTaskId"]=Guid.NewGuid().ToString();calls=0;starts=0;
                form.notepadOverride=(operation,check)=>{starts++;return Task.FromResult(new WindowChoice());};
                fake.Reply=req=>{
                    calls++;var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));
                    if(calls==1 && S(body,"action")=="start_native")return TestResponse(200,form.json.Serialize(new{data=new{status="RUNNING",previousTaskId="previous",nativeAction="type_notepad",boundWindowId="source",nativeText="9999999"}}));
                    if(calls!=2 || S(body,"action")!="handoff")throw new Exception("Missing original document was not handed off");
                    return TestResponse(200,form.json.Serialize(new{data=new{status="NEEDS_USER"}}));
                };
                form.StartTask(true).GetAwaiter().GetResult();
                if(calls!=2||starts!=0||form.state!="NEEDS_USER")throw new Exception("Typing selected a substitute Notepad");
                newTask();form.task["nativeAction"]="focus_notepad";calls=0;
                form.notepadOverride=(operation,check)=>{throw new Exception("No eligible Notepad");};
                fake.Reply=req=>{
                    var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));calls++;
                    if(calls==2 && (S(body,"action")!="handoff"||S(body,"attemptId")!=form.nativeAttemptId||S(body,"note")!="No eligible Notepad"))throw new Exception("Missing native handoff");
                    return TestResponse(200,form.json.Serialize(new{data=new{status=calls==1?"RUNNING":"NEEDS_USER"}}));
                };
                form.StartTask(true).GetAwaiter().GetResult();
                if(calls!=2||form.state!="NEEDS_USER")throw new Exception("Missing Notepad reported success");
                newTask();form.task["nativeAction"]="open_notepad";calls=0;
                form.notepadOverride=(operation,check)=>{form.LocalPause();check();throw new Exception("Native action continued after takeover");};
                fake.Reply=req=>{calls++;return TestResponse(200,"{\"data\":{\"status\":\"RUNNING\"}}");};
                form.StartTask(true).GetAwaiter().GetResult();
                if(calls!=1||form.armed)throw new Exception("Interrupted native operation posted completion");
                newTask();form.task["nativeAction"]="open_notepad";form.authorizationId="";calls=0;starts=0;
                form.notepadOverride=(operation,check)=>{starts++;return Task.FromResult(new WindowChoice());};
                fake.Reply=req=>{calls++;var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));if(S(body,"action")!="handoff"||body.ContainsKey("attemptId"))throw new Exception("Unapproved Notepad claim attempted");return TestResponse(200,"{\"data\":{\"status\":\"NEEDS_USER\"}}");};
                form.StartTask(true).GetAwaiter().GetResult();
                if(calls!=1||starts!=0)throw new Exception("Unapproved native execution");
                newTask();form.task["nativeAction"]="focus_notepad";form.state="NEEDS_USER";calls=0;
                fake.Reply=req=>{calls++;var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));if(S(body,"action")!="resume")throw new Exception("A resumed task must be polled before claiming");return TestResponse(200,"{\"data\":{\"status\":\"WAITING\",\"nativeAction\":\"focus_notepad\"}}");};
                form.StartTask(true).GetAwaiter().GetResult();
                if(calls!=1||form.state!="WAITING"||form.autoAttemptedId.Length!=0)throw new Exception("Resume failed to wait for delivery");
                newTask();starts=0;int reports=0;form.startWindowOverride=()=>{starts++;return null;};
                fake.Reply=req=>{reports++;throw new HttpRequestException("failure report offline");};
                try{form.StartTask(true).GetAwaiter().GetResult();}catch(HttpRequestException){}
                if(form.startFailureNote.Length==0||form.armed)throw new Exception("Unreported startup failure was lost");
                fake.Reply=req=>{if(req.RequestUri.AbsolutePath.EndsWith("/poll"))return TestResponse(200,form.json.Serialize(new{data=new{authorizationId=form.authorizationId,task=new{id=form.taskId,status="WAITING",stage="Waiting"}}}));reports++;return TestResponse(200,"{\"data\":{\"status\":\"NEEDS_USER\",\"stage\":\"Open an application then continue\"}}");};
                form.Poll().GetAwaiter().GetResult();
                if(starts!=1||reports!=2||form.state!="NEEDS_USER")throw new Exception("Recovery retried input or left startup waiting");
                string diagnosticId=Guid.NewGuid().ToString(),secret="isolated-secret-must-not-appear";
                var providerError=ApiFailure.FromResponse(502,"DESKTOP_AI_ERROR",diagnosticId,"智能服务暂不可用（HTTP 403），任务已暂停");
                if(providerError.Status!=502||providerError.Code!="DESKTOP_AI_ERROR"||providerError.RequestId!=diagnosticId||!providerError.Message.Contains("供应商 HTTP 403"))throw new Exception("Structured provider diagnosis was lost");
                foreach(string untrusted in new[]{"UNKNOWN_"+secret,"MODEL_UNAVAILABLE","DESKTOP_PROVIDER_PERMISSION"}) {
                    var safe=ApiFailure.FromResponse(403,untrusted,secret,secret);
                    if(safe.Message.Contains(secret)||safe.RequestId.Length>0)throw new Exception("Untrusted response text leaked into diagnosis");
                }
                seed();fake.Reply=req=>TestResponse(502,form.json.Serialize(new{error=new{code="DESKTOP_AI_ERROR",message="智能服务暂不可用（HTTP 403），任务已暂停"},requestId=diagnosticId}));
                bool structured=false;try{form.Request("poll",new{}).GetAwaiter().GetResult();}catch(ApiFailure e){structured=e.Status==502&&e.Code=="DESKTOP_AI_ERROR"&&e.RequestId==diagnosticId;}
                if(!structured)throw new Exception("HTTP response error structure was discarded");
                fake.Reply=req=>{var response=TestResponse(503,"<html>"+secret+"</html>");response.Headers.Add("X-Request-Id",diagnosticId);return response;};
                bool malformed=false;try{form.Request("poll",new{}).GetAwaiter().GetResult();}catch(ApiFailure e){malformed=e.Status==503&&e.Code=="INVALID_RESPONSE"&&e.RequestId==diagnosticId&&!e.Message.Contains(secret);}
                if(!malformed)throw new Exception("Malformed response lost safe HTTP diagnosis");
                newTask();firstTask=form.taskId;firstToken=form.token;long failureVersion=form.epoch;calls=0;
                fake.Reply=req=>{calls++;var body=D(form.json.DeserializeObject(req.Content.ReadAsStringAsync().GetAwaiter().GetResult()));if(S(body,"action")!="handoff"||!body.ContainsKey("startupFailure")||!Convert.ToBoolean(body["startupFailure"])||!S(body,"note").Contains(diagnosticId))throw new Exception("Failure handoff lacked guarded diagnosis");return TestResponse(200,form.json.Serialize(new{data=new{id=firstTask,status="PAUSED",stage="智能服务暂不可用（HTTP 403），任务已暂停"}}));};
                form.ReportStepFailure(firstTask,firstToken,failureVersion,"",providerError).GetAwaiter().GetResult();
                if(calls!=1||form.state!="PAUSED"||!form.status.Text.Contains("HTTP 403")||!form.status.Text.Contains(diagnosticId)||!form.status.Text.StartsWith("任务已暂停："))throw new Exception("Server pause or task diagnosis was overwritten");
                fake.Reply=req=>TestResponse(200,form.json.Serialize(new{data=new{authorizationId=form.authorizationId,task=new{id=firstTask,status="PAUSED",stage="智能服务暂不可用（HTTP 403），任务已暂停"}}}));
                form.Poll().GetAwaiter().GetResult();
                if(!form.status.Text.Contains(diagnosticId)||form.status.Text.Contains("连接或智能服务异常"))throw new Exception("Polling erased the same-task diagnosis");
                form.taskId=Guid.NewGuid().ToString();
                form.ReportStepFailure(firstTask,firstToken,failureVersion,"",providerError).GetAwaiter().GetResult();
                if(calls!=1)throw new Exception("Old failure reached a newer task");
                newTask();firstTask=form.taskId;firstToken=form.token;failureVersion=form.epoch;
                fake.Reply=req=>{form.taskId=Guid.NewGuid().ToString();form.state="WAITING";return TestResponse(200,"{\"data\":{\"status\":\"PAUSED\",\"stage\":\"old failure\"}}");};
                form.ReportStepFailure(firstTask,firstToken,failureVersion,"",providerError).GetAwaiter().GetResult();
                if(form.state!="WAITING")throw new Exception("Late failure overwrote the new task");
                newTask();firstTask=form.taskId;firstToken=form.token;failureVersion=form.epoch;
                fake.Reply=req=>TestResponse(200,"{\"data\":{\"status\":\"CANCELED\",\"stage\":\"你已停止操作\"}}");
                form.ReportStepFailure(firstTask,firstToken,failureVersion,"",providerError).GetAwaiter().GetResult();
                if(form.state!="CANCELED"||form.status.Text!="你已停止操作")throw new Exception("Failure revived a stopped task");
            }
            Console.WriteLine("Desktop connection, startup and safe diagnosis validation: passed (fake HTTP, isolated credentials, no desktop input)");return 0;
        } catch(Exception ex){Console.WriteLine(ex.Message);return 1;}
        finally {
            foreach(string name in new[]{"connection.bin","connection.bin.tmp","commands.bin","commands.bin.tmp"}){string file=Path.Combine(isolated,name);if(File.Exists(file))File.Delete(file);}
            if(Directory.Exists(isolated))Directory.Delete(isolated);
        }
    }
    sealed class PreviewHost : Form { protected override bool ShowWithoutActivation { get { return true; } } }
    public static int Preview(string output) {
        try {
            Directory.CreateDirectory(output);
            Action<Form,string> draw=(control,name)=>{
                using(var host=new PreviewHost { ShowInTaskbar=false, FormBorderStyle=FormBorderStyle.None, StartPosition=FormStartPosition.Manual, Location=new Point(-32000,-32000), Size=control.Size, Opacity=0 }) {
                    control.TopLevel=false;control.Location=Point.Empty;host.Controls.Add(control);control.Show();host.Show();Application.DoEvents();control.PerformLayout();
                    using(var bitmap=new Bitmap(control.Width,control.Height)){control.DrawToBitmap(bitmap,new Rectangle(Point.Empty,bitmap.Size));bitmap.Save(Path.Combine(output,name),ImageFormat.Png);}
                    host.Hide();host.Controls.Remove(control);
                }
            };
            var fake=new FakeHandler { Reply=req=>{throw new Exception("Preview must not access the network");} };
            using(var form=new AssistantForm(fake,Path.Combine(output,"unused-test-profile"))) {
                form.token="";form.ShowConnection();draw(form,"desktop-main.png");
                form.advancedPanel.Visible=true;foreach(Control child in form.Controls[0].Controls)if(child is Button && child.Text=="高级设置 ▸")child.Text="收起高级设置 ▾";form.Height=850;draw(form,"desktop-advanced.png");
                form.authorizationId=Guid.NewGuid().ToString();form.token=new string('a',64);form.owner="隔离预览";form.task=new Dictionary<string,object>();form.state="PAUSED";form.status.Text="任务已暂停，核对窗口后可直接继续。";form.advancedPanel.Visible=false;foreach(Control child in form.Controls[0].Controls)if(child is Button && child.Text=="收起高级设置 ▾")child.Text="高级设置 ▸";form.Height=590;form.ShowConnection();draw(form,"desktop-paused.png");
            }
            using(var dialog=AuthorizationDialog("Ctrl+Alt+X")) draw(dialog,"desktop-consent.png");
            Console.WriteLine("Desktop isolated UI previews saved; no engine or connection loaded.");return 0;
        } catch(Exception ex){Console.WriteLine(ex.Message);return 1;}
    }
    public static Dictionary<string,object> D(object value) { return value as Dictionary<string,object> ?? new Dictionary<string,object>(); }
    public static string S(Dictionary<string,object> value, string key) { object v; return value.TryGetValue(key,out v) ? Convert.ToString(v) : ""; }
}

static partial class Native {
    // Only dedicated, unprivileged browser windows can be selected from this process.
    public static readonly System.Collections.Concurrent.ConcurrentDictionary<IntPtr,byte> BrowserWindows = new System.Collections.Concurrent.ConcurrentDictionary<IntPtr,byte>();
    public static readonly System.Collections.Concurrent.ConcurrentDictionary<IntPtr,BrowserWindow> LocalBrowserWindows = new System.Collections.Concurrent.ConcurrentDictionary<IntPtr,BrowserWindow>();
    public static BrowserWindow LocalBrowser(WindowChoice window) {
        BrowserWindow browser;
        if(window==null||!LocalBrowserWindows.TryGetValue(window.Handle,out browser))
            throw new Exception("请先从工作台右侧打开小序本地浏览器，再继续此任务。");
        return browser;
    }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left,Top,Right,Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X,Y; public POINT(int x,int y){X=x;Y=y;} }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION data; }
    [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSE mouse; [FieldOffset(0)] public KEY key; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSE { public int dx,dy; public uint mouseData,flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEY { public ushort vk,scan; public uint flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct MouseHook { public POINT point; public uint data,flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KeyHook { public uint vk,scan,flags,time; public UIntPtr extra; }
    delegate bool EnumProc(IntPtr h, IntPtr p);
    delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc,IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool SetProp(IntPtr h,string name,IntPtr value);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetProp(IntPtr h,string name);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr RemoveProp(IntPtr h,string name);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,EnumProc callback,IntPtr data);
    [StructLayout(LayoutKind.Sequential)] struct GuiThreadInfo {
        public int size,flags;
        public IntPtr active,focus,capture,menu,move,caret;
        public RECT caretRect;
    }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread,ref GuiThreadInfo information);
    [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW")] static extern IntPtr EditorQuery(IntPtr h,uint msg,IntPtr w,IntPtr l,uint flags,uint timeout,out IntPtr result);
    [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW",CharSet=CharSet.Unicode)] static extern IntPtr EditorRead(IntPtr h,uint msg,IntPtr w,StringBuilder text,uint flags,uint timeout,out IntPtr result);
    [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW",CharSet=CharSet.Unicode)] static extern IntPtr EditorInsert(IntPtr h,uint msg,IntPtr w,string text,uint flags,uint timeout,out IntPtr result);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int command);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int max);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder text,int max);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent,IntPtr childAfter,string className,string windowTitle);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder value,int bytes,out int needed);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    public static IntPtr ForegroundWindowHandle() { return GetForegroundWindow(); }
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
    [DllImport("user32.dll")] static extern uint SendInput(uint n,INPUT[] inputs,int size);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h,int id);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id,HookProc proc,IntPtr module,uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h,int code,IntPtr w,IntPtr l);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    static readonly HashSet<string> BlockedApps = new HashSet<string>(new[]{"cmd","powershell","pwsh","windowsterminal","conhost","openconsole","wsl","bash","mintty","regedit","mmc","taskmgr","credentialuibroker","consent","msiexec","mstsc","putty","keepass","keepassxc","1password","bitwarden","systemsettings","textinputhost","inputapp","tabtip","codex","codex-computer-use","chatgpt"},StringComparer.OrdinalIgnoreCase);
    static readonly Regex Sensitive = new Regex("密码|验证码|密钥|授权码|付款|支付|删除|发送|转账|下单|安装|登录|password|passcode|api.?key|secret|credential|sign.?in|log.?in|payment|purchase|delete|send|checkout|install",RegexOptions.IgnoreCase);
    static string Title(IntPtr h) { var b=new StringBuilder(1024); GetWindowText(h,b,b.Capacity); return b.ToString(); }
    static string Cut(string s,int n) { return s.Length>n?s.Substring(0,n):s; }
    static bool IsSystemNotepad(string path) {
        if(String.IsNullOrEmpty(path))return false;
        string windows=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        if(new[]{Path.Combine(Environment.SystemDirectory,"notepad.exe"),Path.Combine(windows,"notepad.exe"),Path.Combine(windows,"SysWOW64","notepad.exe")}.Contains(path,StringComparer.OrdinalIgnoreCase)) return true;
        string packages=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"WindowsApps")+Path.DirectorySeparatorChar;
        return path.StartsWith(packages,StringComparison.OrdinalIgnoreCase)
            && Regex.IsMatch(path.Substring(packages.Length),@"^Microsoft\.WindowsNotepad_[0-9.]+_(?:x64|x86|arm64|neutral)__8wekyb3d8bbwe\\(?:Notepad\\)?Notepad\.exe$",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    }
    static bool IsNotepadWindow(IntPtr h,Process process) {
        if(!String.Equals(process.ProcessName,"notepad",StringComparison.OrdinalIgnoreCase))return false;
        var name=new StringBuilder(128);
        return GetClassName(h,name,name.Capacity)>0 && String.Equals(name.ToString(),"Notepad",StringComparison.OrdinalIgnoreCase)
            && IsSystemNotepad(process.MainModule.FileName);
    }
    public static IEnumerable<WindowChoice> Windows(IntPtr own,bool notepadOnly=false,bool includeMinimized=false) {
        var result=new List<WindowChoice>();
        bool allowMin=notepadOnly||includeMinimized;
        EnumWindows((h,p)=>{
            try { bool minimized=IsIconic(h);if(h==own||!IsWindowVisible(h)||(!allowMin&&minimized))return true;
                string title=Title(h); if(String.IsNullOrWhiteSpace(title))return true;
                RECT rect; if(!minimized&&(!GetWindowRect(h,out rect)||rect.Right-rect.Left<100||rect.Bottom-rect.Top<100))return true;
                uint pid; GetWindowThreadProcessId(h,out pid); using(var process=Process.GetProcessById((int)pid)) {
                if(notepadOnly && !IsNotepadWindow(h,process))return true;
                if(BlockedApps.Contains(process.ProcessName)||(pid==Process.GetCurrentProcess().Id&&!BrowserWindows.ContainsKey(h)))return true;
                var choice=new WindowChoice{Handle=h,Title=Cut(title,200).Trim(),App=Cut(process.ProcessName,80).Trim(),Pid=(int)pid,Started=process.StartTime.ToUniversalTime().Ticks};
                ValidateWindow(choice,false,allowMin); result.Add(choice); }
            } catch { } return true;
        },IntPtr.Zero);
        return result;
    }
    public static void RefreshTitle(WindowChoice w) { w.Title=Cut(Title(w.Handle),200).Trim(); }
    static string WindowClass(IntPtr h) {
        if (h == IntPtr.Zero) return "";
        var b = new StringBuilder(128);
        return GetClassName(h, b, b.Capacity) > 0 ? b.ToString() : "";
    }
    /// <summary>判断句柄是否为 Windows 桌面主窗口（Progman / Program Manager）。</summary>
    public static bool IsDesktopHostWindow(IntPtr h) {
        return h != IntPtr.Zero && String.Equals(WindowClass(h), "Progman", StringComparison.OrdinalIgnoreCase);
    }
    /// <summary>判断已选窗口是否为 Windows 桌面（explorer 进程的 Progman）。</summary>
    public static bool IsDesktopWindow(WindowChoice w) {
        return w != null && String.Equals(w.App, "explorer", StringComparison.OrdinalIgnoreCase) &&
            (IsDesktopHostWindow(w.Handle) || String.Equals(w.Title, "Program Manager", StringComparison.OrdinalIgnoreCase));
    }
    /// <summary>解析实际承载桌面图标层（SHELLDLL_DefView）的同进程顶层宿主窗口（Progman 或 WorkerW）。</summary>
    public static IntPtr DesktopListHost(IntPtr progman, int pid) {
        if (progman == IntPtr.Zero) return IntPtr.Zero;
        if (FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero) return progman;
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, p) => {
            if (!IsWindowVisible(h)) return true;
            if (!String.Equals(WindowClass(h), "WorkerW", StringComparison.OrdinalIgnoreCase)) return true;
            uint wpid; GetWindowThreadProcessId(h, out wpid);
            if ((int)wpid != pid) return true;
            if (FindWindowEx(h, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero) {
                found = h;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found != IntPtr.Zero ? found : progman;
    }
    /// <summary>严格校验命中顶层句柄是否归属目标窗口；普通窗口要求精确相等，桌面窗口允许同进程承载图标层的 WorkerW。</summary>
    public static bool MatchesTargetWindow(IntPtr hitRoot, WindowChoice w) {
        if (w == null || hitRoot == IntPtr.Zero) return false;
        if (hitRoot == w.Handle) return true;
        if (!IsDesktopWindow(w) || !IsDesktopHostWindow(w.Handle)) return false;
        uint hitPid; GetWindowThreadProcessId(hitRoot, out hitPid);
        if ((int)hitPid != w.Pid) return false;
        return hitRoot == DesktopListHost(w.Handle, w.Pid);
    }
    public static bool IsForeground(WindowChoice w) {
        if (w == null) return false;
        return MatchesTargetWindow(GetForegroundWindow(), w);
    }
    /// <summary>判断当前系统前台窗口是否属于小序桌面端自身进程。</summary>
    public static bool IsSelfForeground() {
        try {
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;
            uint pid;
            GetWindowThreadProcessId(fg, out pid);
            return pid == (uint)Process.GetCurrentProcess().Id;
        } catch {
            return false;
        }
    }
    /// <summary>若当前系统前台为一个通过安全校验的普通应用窗口（非桌面、非黑名单、非自身控制窗），返回该窗口候选。</summary>
    public static WindowChoice ForegroundCandidate(IntPtr own) {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero || fg == own) return null;
        return Windows(own).FirstOrDefault(w => w.Handle == fg && !IsDesktopWindow(w));
    }
    /// <summary>为实况副驾锁定当前顶层目标外部窗口：优先真实前台窗口，否则按 Z 序回退最顶层非 HUD 外部应用窗口。</summary>
    public static WindowChoice LiveTargetWindow(IntPtr own) {
        WindowChoice fg = ForegroundCandidate(own);
        if (fg != null && !SkydiveHud.IsHudWindow(fg.Handle)) return fg;
        var list = Windows(own);
        WindowChoice topApp = list.FirstOrDefault(w => !SkydiveHud.IsHudWindow(w.Handle) && !IsDesktopWindow(w));
        if (topApp != null) return topApp;
        return list.FirstOrDefault(w => !SkydiveHud.IsHudWindow(w.Handle));
    }
    public static void DesktopHostSelfTest() {
        var desktop = new WindowChoice { Handle = new IntPtr(1001), Title = "Program Manager", App = "explorer", Pid = 42 };
        var music = new WindowChoice { Handle = new IntPtr(2002), Title = "汽水音乐", App = "SodaMusic", Pid = 88 };
        if (!IsDesktopWindow(desktop) || IsDesktopWindow(music)) throw new Exception("Desktop window classifier mismatch");
        var picked = InitialWindow(new[] { desktop, music });
        if (picked != music) throw new Exception("InitialWindow should prefer open application windows over desktop");
        var fallback = InitialWindow(new[] { desktop });
        if (fallback != desktop) throw new Exception("InitialWindow should fall back to desktop when no app is open");
        var notes = new WindowChoice { Handle = new IntPtr(3003), Title = "Document", App = "notepad", Pid = 89 };
        var otherMusic = new WindowChoice { Handle = new IntPtr(3004), Title = "汽水音乐", App = "SodaMusic", Pid = 90 };
        var candidates = new[] {desktop,notes,music,otherMusic};
        if(LaunchCandidate(new[]{desktop,notes,music},desktop,"qishui",w=>w==notes)!=music ||
           LaunchCandidate(candidates,desktop,"qishui",w=>w==notes)!=null ||
           LaunchCandidate(candidates,desktop,"qishui",w=>w==otherMusic)!=otherMusic ||
           LaunchCandidate(candidates,notes,"explorer",w=>true)!=null ||
           LaunchCandidate(candidates,desktop,"unknown",w=>true)!=null)
            throw new Exception("Launch transition must match the expected process and reject ambiguous windows");
        Console.WriteLine("Desktop launch transition: explicit target, foreground, ambiguity and wrong app checks passed.");
        if(InitialWindow(new[]{music,notes},"在我的电脑上打开记事本并输入测试")!=notes ||
            InitialWindow(new[]{music,notes},"输入「打开记事本」")!=music)
            throw new Exception("Computer Use selected an unrelated window");
        if (!MatchesTargetWindow(music.Handle, music) || MatchesTargetWindow(new IntPtr(3003), music))
            throw new Exception("Ordinary window target matching must stay exact");
    }

    // Windows destroys per-window properties with their HWND. A restarted process
    // or a new window reusing the same handle cannot inherit this in-memory receipt.
    public sealed class WindowContinuation : IDisposable {
        readonly string source,grant,marker="Xuti.Window."+Guid.NewGuid().ToString("N");
        readonly DateTime expires=DateTime.UtcNow.AddMinutes(10);
        readonly BrowserWindow browser;
        readonly long revision;
        readonly string documentTitle;
        IntPtr editor;
        byte[] documentDigest;
        int[] tabId;
        public readonly WindowChoice Window;
        WindowContinuation(string id,string authorization,WindowChoice window,bool localBrowser) {
            source=id;grant=authorization;Window=window;
            if(localBrowser){browser=LocalBrowser(window);browser.ValidateLocalPage();revision=browser.PageRevision;}
            documentTitle=Title(window.Handle).TrimStart('*');
        }
        static Exception Changed() { return new Exception("原窗口或文档已变化，请重新指定要操作的窗口或网页。"); }
        public bool Matches(string id,string windowId,string authorization,bool localBrowser) {
            return source==id && Window.Id==windowId && grant==authorization && grant.Length>0 &&
                localBrowser==(browser!=null) && DateTime.UtcNow<=expires;
        }
        public string RetainedTaskId(string authorization) {
            if(!Matches(source,Window.Id,authorization,browser!=null))return null;
            try {
                Validate();
                if(editor!=IntPtr.Zero)CheckOriginalText(ReadEditor());
                return source;
            } catch { return null; }
        }
        public static WindowContinuation Capture(string id,string authorization,WindowChoice window,bool localBrowser) {
            WindowContinuation binding=null;
            try {
                ValidateWindow(window,true);
                binding=new WindowContinuation(id,authorization,window,localBrowser);
                if(!SetProp(window.Handle,binding.marker,new IntPtr(1)))throw Changed();
                if(String.Equals(window.App,"notepad",StringComparison.OrdinalIgnoreCase)) {
                    using(var process=Process.GetProcessById(window.Pid))
                        if(!IsNotepadWindow(window.Handle,process))throw Changed();
                    var candidates=new List<IntPtr>();
                    EnumChildWindows(window.Handle,(h,p)=>{
                        var name=new StringBuilder(128);
                        if(IsWindowVisible(h) && GetClassName(h,name,name.Capacity)>0 &&
                            Regex.IsMatch(name.ToString(),@"^(?:Edit|RichEditD2DPT)$",RegexOptions.IgnoreCase))
                            candidates.Add(h);
                        return true;
                    },IntPtr.Zero);
                    if(candidates.Count!=1)throw Changed();
                    binding.editor=candidates[0];
                    if(!SetProp(binding.editor,binding.marker,new IntPtr(1)))throw Changed();
                    binding.tabId=binding.SelectedTab();
                    using(var sha=SHA256.Create())
                        binding.documentDigest=sha.ComputeHash(Encoding.Unicode.GetBytes(binding.ReadEditor()));
                }
                return binding;
            } catch { if(binding!=null)binding.Dispose();return null; }
        }
        public void Dispose() {
            if(GetProp(Window.Handle,marker)==new IntPtr(1))RemoveProp(Window.Handle,marker);
            if(editor!=IntPtr.Zero && GetProp(editor,marker)==new IntPtr(1))RemoveProp(editor,marker);
        }
        int[] SelectedTab() {
            var tabs=AutomationElement.FromHandle(Window.Handle).FindAll(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.TabItem));
            if(tabs.Count==0)return new int[0]; // Classic single-document Notepad.
            var selected=tabs.Cast<AutomationElement>().Where(t=>Object.Equals(t.GetCurrentPropertyValue(SelectionItemPattern.IsSelectedProperty),true)).ToArray();
            if(selected.Length!=1)throw Changed();
            return selected[0].GetRuntimeId();
        }
        public void Validate() {
            ValidateWindow(Window,false);
            if(GetProp(Window.Handle,marker)!=new IntPtr(1))throw Changed();
            if(browser!=null && browser.PageRevision!=revision)throw Changed();
            if(editor!=IntPtr.Zero && (GetProp(editor,marker)!=new IntPtr(1) || GetAncestor(editor,2)!=Window.Handle ||
                !IsWindowVisible(editor) || Title(Window.Handle).TrimStart('*')!=documentTitle || !tabId.SequenceEqual(SelectedTab())))
                throw Changed();
        }
        int Query(uint message) {
            IntPtr value;
            if(EditorQuery(editor,message,IntPtr.Zero,IntPtr.Zero,3,500,out value)==IntPtr.Zero)throw Changed();
            return unchecked((int)value.ToInt64());
        }
        string ReadEditor() {
            int size=Query(0x000E); // WM_GETTEXTLENGTH
            if(size<0 || size>32000)throw new Exception("原文过长，请在记事本中亲自核对。");
            var buffer=new StringBuilder(size+1);IntPtr read;
            if(EditorRead(editor,0x000D,new IntPtr(buffer.Capacity),buffer,3,500,out read)==IntPtr.Zero || read.ToInt32()!=size)
                throw Changed();
            return buffer.ToString();
        }
        void CheckOriginalText(string original) {
            using(var sha=SHA256.Create())
                if(!documentDigest.SequenceEqual(sha.ComputeHash(Encoding.Unicode.GetBytes(original))))throw Changed();
        }
        void InsertAndVerify(string text,string expected) {
            IntPtr result;
            if(EditorInsert(editor,0x00C2,new IntPtr(1),text,3,800,out result)==IntPtr.Zero || ReadEditor()!=expected)
                throw new Exception("输入结果尚未核验，请检查原文后再下达指令。");
        }
        public void InsertNotepadText(string text,Action beforeInput) {
            if(editor==IntPtr.Zero || text.Length<1 || text.Length>500 || Regex.IsMatch(text,@"[\p{Cc}\p{Cf}]"))throw Changed();
            ValidateAction(new Dictionary<string,object>{{"kind","type"},{"text",text}});
            Validate();ValidateWindow(Window,true);CheckInputDesktop();
            var info=new GuiThreadInfo{size=Marshal.SizeOf(typeof(GuiThreadInfo))};uint pid;
            uint thread=GetWindowThreadProcessId(Window.Handle,out pid);
            if(!GetGUIThreadInfo(thread,ref info)||info.focus!=editor)throw new Exception("请先核对原记事本的正文编辑区，再重新下达指令。");
            GuardElement(AutomationElement.FromHandle(editor));
            string original=ReadEditor();
            CheckOriginalText(original);
            int selection=Query(0x00B0); // EM_GETSEL, indices fit the bounded text.
            int caret=selection&0xffff,end=(int)((uint)selection>>16);
            if(caret!=end || caret>original.Length || original.Length+text.Length>32000)
                throw new Exception("请在原文中放置插入光标，缩短过长文档后重新下达指令。");
            string expected=original.Insert(caret,text);
            beforeInput();Validate();ValidateWindow(Window,true);
            if(Query(0x00B0)!=selection || !GetGUIThreadInfo(thread,ref info) || info.focus!=editor)throw Changed();
            // EM_REPLACESEL targets the tagged editor directly, even if another app gains focus.
            InsertAndVerify(text,expected);
            RefreshTitle(Window);
        }
        public static void EditorSelfTest() {
            // Only the hidden fixture's own edit control receives a window message.
            using(var form=new Form())
            using(var original=new TextBox())
            using(var other=new TextBox()) {
                form.Controls.AddRange(new Control[]{original,other});
                var target=new WindowChoice{Handle=form.Handle};
                using(var bound=new WindowContinuation("source","grant",target,false)) {
                    bound.editor=original.Handle;other.CreateControl();
                    if(!SetProp(target.Handle,bound.marker,new IntPtr(1)) || !SetProp(bound.editor,bound.marker,new IntPtr(1)))
                        throw new Exception("Window tagging failed");
                    if(!bound.Matches("source",target.Id,"grant",false) || bound.Matches("old",target.Id,"grant",false) ||
                        bound.Matches("source",target.Id,"new-grant",false) || bound.Matches("source",target.Id,"grant",true))
                        throw new Exception("Window receipt leaked between tasks or scopes");
                    original.Text="ABC";original.Select(1,0);
                    bound.InsertAndVerify("9999999","A9999999BC");
                    if(original.Text!="A9999999BC" || other.Text.Length!=0 || GetProp(other.Handle,bound.marker)!=IntPtr.Zero)
                        throw new Exception("Input reached the wrong fixture window");
                    original.Dispose();
                    if(GetProp(bound.editor,bound.marker)!=IntPtr.Zero)throw new Exception("A destroyed editor retained its receipt");
                }
            }
        }
    }
    public static WindowChoice InitialWindow(IEnumerable<WindowChoice> candidates,string instruction="") {
        var list=candidates.ToList();
        // Prefer an explicitly addressed running app over an unrelated foreground
        // window. Names inside text to be typed never select the target.
        var command=Regex.Replace(instruction??"", @"^(?:请|帮我|麻烦|小序|在我的电脑上?|在本机上?|[\s，,：:])+", "");
        var target=Regex.Match(command,@"^(?:打开|进入|切换到|启动|用|使用|在|操作|找到)\s*(?:已打开的)?(.+)");
        if(target.Success) {
            string name=target.Groups[1].Value;
            foreach(var pair in WhitelistAppSpecs) {
                if(!name.StartsWith(pair.Value[0],StringComparison.OrdinalIgnoreCase) &&
                    !Regex.IsMatch(name,"^"+Regex.Escape(pair.Key)+@"(?![a-zA-Z0-9_])",RegexOptions.IgnoreCase))continue;
                var match=FindRunningWhitelistWindow(list.Where(w=>!IsDesktopWindow(w)),pair.Key);
                if(match!=null)return match;
                break;
            }
        }
        var fg = list.FirstOrDefault(w => IsForeground(w) && !IsDesktopWindow(w));
        if (fg != null) return fg;
        var app = list.FirstOrDefault(w => !IsDesktopWindow(w));
        if (app != null) return app;
        return list.FirstOrDefault(w => IsForeground(w)) ?? list.FirstOrDefault();
    }
    static void CheckInputDesktop(string taskName="记事本任务") {
        IntPtr desktop=OpenInputDesktop(0,false,1); // DESKTOP_READOBJECTS
        try {
            var name=new StringBuilder(128); int needed;
            if(desktop==IntPtr.Zero || !GetUserObjectInformation(desktop,2,name,name.Capacity*2,out needed) || !String.Equals(name.ToString(),"Default",StringComparison.OrdinalIgnoreCase))
                throw new Exception("请解锁电脑并返回普通 Windows 桌面，再继续"+taskName+"。");
        } finally { if(desktop!=IntPtr.Zero)CloseDesktop(desktop); }
    }
    public static async Task<WindowChoice> FocusNotepad(IntPtr own,bool open,Action check,Action beforeLaunch) {
        check();CheckInputDesktop();
        Func<WindowChoice> find=()=>InitialWindow(Windows(own,true).OrderBy(w=>IsIconic(w.Handle)));
        var target=find();
        if(target==null) {
            if(!open)throw new Exception("没有找到已打开的系统记事本。请先打开记事本，再继续此任务。");
            check();beforeLaunch();
            // No user-supplied executable, arguments, file, or shell association.
            using(Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"notepad.exe")){UseShellExecute=false})) {}
            for(int i=0;i<40 && target==null;i++) {
                await Task.Delay(200);check();CheckInputDesktop();target=find();
            }
            if(target==null)throw new Exception("已请求启动记事本，尚未找到可操作窗口。请查看记事本后继续。");
        }
        check();ValidateWindow(target,false,true);
        if(IsIconic(target.Handle)) {
            ShowWindowAsync(target.Handle,9); // SW_RESTORE
            for(int i=0;i<10 && IsIconic(target.Handle);i++) { await Task.Delay(100);check(); }
        }
        check();CheckInputDesktop();ValidateWindow(target,false);
        if(GetForegroundWindow()!=target.Handle)SetForegroundWindow(target.Handle);
        for(int i=0;i<10 && GetForegroundWindow()!=target.Handle;i++) {
            await Task.Delay(100);check();
        }
        check();CheckInputDesktop();
        if(GetForegroundWindow()!=target.Handle)throw new Exception("Windows 未将记事本切换到前台。请点击任务栏中的记事本，再继续当前任务。");
        ValidateWindow(target,true);RefreshTitle(target);
        return target;
    }
    public static List<WindowChoice> ObservationWindows(IntPtr own,WindowChoice current) {
        var list=new List<WindowChoice>{current};
        list.AddRange(Windows(own).Where(w=>w.Handle!=current.Handle).Take(19));
        return list;
    }
    public static WindowChoice ResolveTarget(IEnumerable<WindowChoice> observed,string id,WindowChoice current) {
        var matches=observed.Where(w=>w.Id==id && w.Id!=current.Id).ToList();
        if(matches.Count!=1) throw new Exception("切换目标不在本次可用窗口中，请核对后继续。");
        return matches[0];
    }
    public static Rectangle WindowCaptureBounds(WindowChoice w) {
        ValidateWindow(w,false);
        RECT rect;
        if(!GetWindowRect(w.Handle,out rect)||rect.Right<=rect.Left||rect.Bottom<=rect.Top)
            throw new InputNotSent("无法核对当前窗口的位置。");
        return Rectangle.FromLTRB(rect.Left,rect.Top,rect.Right,rect.Bottom);
    }
    public static void ValidateWindow(WindowChoice w,bool foreground,bool allowMinimized=false) {
        if(w==null||!IsWindow(w.Handle)||!IsWindowVisible(w.Handle)||(!allowMinimized && IsIconic(w.Handle)))throw new Exception("窗口已关闭或最小化，请重新选择");
        uint pid; GetWindowThreadProcessId(w.Handle,out pid); var process=Process.GetProcessById((int)pid);
        if(pid!=w.Pid||process.StartTime.ToUniversalTime().Ticks!=w.Started||BlockedApps.Contains(process.ProcessName))throw new Exception("窗口应用已变化，请重新选择");
        if(pid==Process.GetCurrentProcess().Id&&!BrowserWindows.ContainsKey(w.Handle))throw new Exception("不能操作小序自身的控制界面");
        if(foreground&&!IsForeground(w))throw new Exception("当前窗口已切换，请核对后继续");
        if(Regex.IsMatch(Title(w.Handle),"Windows PowerShell|命令提示符|终端|管理员:|API.?Keys|密码管理",RegexOptions.IgnoreCase))throw new Exception("此窗口需要你亲自操作");
    }
    static string Controls(WindowChoice w,Rectangle? contentBounds,bool details=true) {
        IntPtr targetHandle = IsDesktopWindow(w) && IsDesktopHostWindow(w.Handle) ? DesktopListHost(w.Handle, w.Pid) : w.Handle;
        var root=AutomationElement.FromHandle(targetHandle) ?? AutomationElement.FromHandle(w.Handle); var walker=TreeWalker.ControlViewWalker;
        if(root==null)throw new InputNotSent("窗口的辅助功能控件未就绪，请核对后继续。");
        var queue=new Queue<AutomationElement>(); queue.Enqueue(root); var text=new StringBuilder(); int count=0;
        while(queue.Count>0&&count++<120) {
            var element=queue.Dequeue();
            if(element.Current.IsPassword)throw new Exception("窗口包含密码输入，请自行处理后再继续");
            if(details && !element.Current.IsOffscreen) {
                var bounds=element.Current.BoundingRectangle;
                bool inContent=!contentBounds.HasValue||(!bounds.IsEmpty&&
                    bounds.Left>=contentBounds.Value.Left&&bounds.Top>=contentBounds.Value.Top&&
                    bounds.Right<=contentBounds.Value.Right&&bounds.Bottom<=contentBounds.Value.Bottom);
                var type=element.Current.ControlType;
                if(inContent)text.AppendLine(Cut((type==null?"Control":type.ProgrammaticName)+": "+element.Current.Name,180));
            }
            var child=walker.GetFirstChild(element); int sibling=0;
            while(child!=null&&sibling++<30&&queue.Count<140){queue.Enqueue(child);child=walker.GetNextSibling(child);}
        }
        return Cut(text.ToString(),12000);
    }
    public sealed class InputNotSent : Exception {
        public InputNotSent(string reason):base(reason) {}
    }
    public sealed class ObservationChanged : Exception {
        public ObservationChanged(string reason):base(reason) {}
    }
    [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint thread,EnumProc callback,IntPtr data);
    [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr menu);
    [StructLayout(LayoutKind.Sequential)] struct MenuItemInfo {
        public uint size,mask,type,state,id; public IntPtr submenu,checkedImage,uncheckedImage,data,typeData; public uint chars;public IntPtr bitmap;
    }
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetMenuItemInfo(IntPtr menu,uint index,bool byPosition,ref MenuItemInfo item);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetMenuString(IntPtr menu,uint position,StringBuilder text,int capacity,uint flags);
    [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr owner,IntPtr menu,uint item,out RECT rect);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,uint relation);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [StructLayout(LayoutKind.Sequential)] struct MenuBarInfo {
        public int size; public RECT bounds; public IntPtr menu,submenuWindow; public uint focusFlags;
    }
    [DllImport("user32.dll")] static extern bool GetMenuBarInfo(IntPtr window,int objectId,int item,ref MenuBarInfo info);
    sealed class PhysicalCoordinates : IDisposable {
        readonly IntPtr previous;
        public PhysicalCoordinates() {
            try { previous=SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch(EntryPointNotFoundException) {}
            if(previous==IntPtr.Zero)throw new InputNotSent("无法核对弹出菜单的屏幕坐标，请亲自处理后继续。");
        }
        public void Dispose(){SetThreadDpiAwarenessContext(previous);}
    }
    static Rectangle Bounds(RECT r){return Rectangle.FromLTRB(r.Left,r.Top,r.Right,r.Bottom);}
    static GuiThreadInfo ThreadInfo(WindowChoice w,out uint thread) {
        uint pid;thread=GetWindowThreadProcessId(w.Handle,out pid);
        var info=new GuiThreadInfo{size=Marshal.SizeOf(typeof(GuiThreadInfo))};
        if(pid!=w.Pid || thread==0 || !GetGUIThreadInfo(thread,ref info))throw new InputNotSent("无法核对当前窗口的输入状态，请核对后继续。");
        return info;
    }
    static bool MenuOpen(GuiThreadInfo info){return (info.flags&0x1C)!=0;}
    static int AbsolutePixel(int point,int origin,int extent) {
        long offset=(long)point-origin;
        if(extent<=0 || offset<0 || offset>=extent)throw new InputNotSent("目标位置已离开屏幕，请核对后继续。");
        int normalized=(int)Math.Min(65535,(offset*65536+32768)/extent);
        if((long)normalized*extent/65536!=offset)throw new InputNotSent("无法精确定位目标像素，请核对屏幕后继续。");
        return normalized;
    }
    public sealed class PopupMenu {
        static readonly string markerName="Xuti.Popup."+Guid.NewGuid().ToString("N");
        static long generation;
        public IntPtr Window {get;private set;}
        public Rectangle BoundsOnScreen {get;private set;}
        IntPtr menu,menuOwner,marker;
        uint threadId;
        Item[] items;
        sealed class Item {
            public string text;public uint id,state,type;public IntPtr submenu;public Rectangle bounds;
            public bool Clickable { get {return text.Length>0 && (state&3)==0 && (type&0x904)==0 && !Sensitive.IsMatch(text.Replace("&",""));} }
            public bool Same(Item other){return id==other.id && type==other.type && state==other.state && submenu==other.submenu && text==other.text && bounds==other.bounds;}
        }
        static Item ReadItem(IntPtr menu,uint index) {
            RECT r;
            var info=new MenuItemInfo{size=(uint)Marshal.SizeOf(typeof(MenuItemInfo)),mask=0x107}; // type, state, id, submenu
            var caption=new StringBuilder(512);
            int n=GetMenuString(menu,index,caption,caption.Capacity,0x400);
            if(!GetMenuItemInfo(menu,index,true,ref info) || !GetMenuItemRect(IntPtr.Zero,menu,index,out r) || n>=caption.Capacity-1)
                throw Changed();
            return new Item{text=caption.ToString(),id=info.id,type=info.type,state=info.state&~0x80u,submenu=info.submenu,bounds=Bounds(r)};
        }
        static InputNotSent Changed(){return new InputNotSent("弹出菜单已变化，请核对当前菜单后继续。");}
        static bool OwnerMatches(IntPtr owner,WindowChoice w,uint thread) {
            uint pid;
            return owner!=IntPtr.Zero && GetWindowThreadProcessId(owner,out pid)==thread && pid==w.Pid &&
                (owner==w.Handle || GetAncestor(owner,2)==w.Handle);
        }
        static PopupMenu Current(WindowChoice w) {
            uint thread;var info=ThreadInfo(w,out thread);
            if(!MenuOpen(info) || !OwnerMatches(info.menu,w,thread))throw Changed();
            var found=new List<PopupMenu>();
            bool unsupported=false;
            EnumThreadWindows(thread,(h,unused)=>{
                if(!IsWindowVisible(h))return true;
                var name=new StringBuilder(32);
                if(GetClassName(h,name,name.Capacity)==0 || name.ToString()!="#32768")return true;
                uint pid;var bar=new MenuBarInfo{size=Marshal.SizeOf(typeof(MenuBarInfo))};RECT rect;
                if(GetWindowThreadProcessId(h,out pid)!=thread || pid!=w.Pid || !GetMenuBarInfo(h,-4,0,ref bar) ||
                    bar.menu==IntPtr.Zero || !GetWindowRect(h,out rect)){unsupported=true;return false;}
                found.Add(new PopupMenu{Window=h,menu=bar.menu,menuOwner=info.menu,threadId=thread,BoundsOnScreen=Bounds(rect)});
                return found.Count<=12;
            },IntPtr.Zero);
            if(unsupported || found.Count==0 || found.Count>12)throw Changed();
            // A standard cascading menu is a single chain of real HMENU submenus.
            // A second root (even in the same process/thread) makes the source ambiguous.
            var parents=new Dictionary<PopupMenu,PopupMenu>();
            foreach(var popup in found) {
                int count=GetMenuItemCount(popup.menu);
                if(count<1||count>128)throw Changed();
                popup.items=new Item[count];
                for(int i=0;i<count;i++) {
                    var item=ReadItem(popup.menu,(uint)i);popup.items[i]=item;
                    var child=found.FirstOrDefault(m=>m.menu==item.submenu);
                    if(child!=null){if(parents.ContainsKey(child))throw Changed();parents[child]=popup;}
                }
            }
            var leaves=found.Where(p=>!parents.ContainsValue(p)).ToList();
            if(leaves.Count!=1 || parents.Count!=found.Count-1)throw Changed();
            var visited=new HashSet<PopupMenu>();
            for(var node=leaves[0];node!=null;) {
                if(!visited.Add(node))throw Changed();
                PopupMenu parent;parents.TryGetValue(node,out parent);
                IntPtr owner=GetWindow(node.Window,4); // GW_OWNER may be absent on native tracking menus.
                if(owner!=IntPtr.Zero && !OwnerMatches(owner,w,thread) && (parent==null || owner!=parent.Window))throw Changed();
                node=parent;
            }
            if(visited.Count!=found.Count)throw Changed();
            return leaves[0];
        }
        public static PopupMenu Observe(WindowChoice w) {
            var popup=Current(w);
            popup.marker=new IntPtr(System.Threading.Interlocked.Increment(ref generation));
            if(!SetProp(popup.Window,markerName,popup.marker))throw Changed();
            return popup;
        }
        public void Release(){if(GetProp(Window,markerName)==marker)RemoveProp(Window,markerName);}
        public void Validate(WindowChoice w) {
            var live=Current(w);
            if(live.Window!=Window || live.menu!=menu || live.menuOwner!=menuOwner || live.threadId!=threadId ||
                live.BoundsOnScreen!=BoundsOnScreen || GetProp(Window,markerName)!=marker ||
                items.Length!=live.items.Length || !items.Zip(live.items,(a,b)=>a.Same(b)).All(s=>s))throw Changed();
        }
        public string ControlsText() {
            var list=new List<string>{"当前画面为目标窗口已展开的标准弹出菜单。只能左键单击可用项或等待。"};
            foreach(var item in items)if(item.text.Length>0)list.Add((item.Clickable?"菜单项 · ":"需接手 · ")+Cut(item.text,160));
            return Cut(String.Join("\n",list),12000);
        }
        void CheckPoint(int x,int y) {
            if(!BoundsOnScreen.Contains(x,y) || GetAncestor(WindowFromPoint(new POINT(x,y)),2)!=Window)
                throw new InputNotSent("菜单位置被其他窗口遮挡，请核对后继续。");
            var matches=items.Where(item=>item.bounds.Contains(x,y)).ToList();
            if(matches.Count!=1 || !matches[0].Clickable)throw new InputNotSent("此菜单项无法安全核验，请亲自处理后继续。");
        }
        public void Click(WindowChoice owner,int x,int y,Action check) {
            using(new PhysicalCoordinates()) {
                check();Validate(owner);CheckPoint(x,y);
                GuardElement(AutomationElement.FromPoint(new System.Windows.Point(x,y)));
                int left=GetSystemMetrics(76),top=GetSystemMetrics(77),width=GetSystemMetrics(78),height=GetSystemMetrics(79);
                if(width<2 || height<2 || !new Rectangle(left,top,width,height).Contains(x,y))throw Changed();
                var move=new INPUT{type=0,data=new UNION{mouse=new MOUSE{dx=AbsolutePixel(x,left,width),dy=AbsolutePixel(y,top,height),flags=0xC001}}};
                // Check owner, menu contents and actual topmost hit again after UIA, immediately before the single batch.
                check();Validate(owner);CheckPoint(x,y);Send(move,Mouse(2),Mouse(4));
            }
        }
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,uint flags,uint access,IntPtr security);
        [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll")] static extern bool SetThreadDesktop(IntPtr desktop);
        [DllImport("user32.dll")] static extern IntPtr CreatePopupMenu();
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool AppendMenu(IntPtr menu,uint flags,UIntPtr id,string label);
        [DllImport("user32.dll")] static extern bool DestroyMenu(IntPtr menu);
        [DllImport("user32.dll")] static extern bool TrackPopupMenuEx(IntPtr menu,uint flags,int x,int y,IntPtr owner,IntPtr parameters);
        [DllImport("user32.dll")] static extern bool EndMenu();
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessage(IntPtr window,uint message,IntPtr w,IntPtr l);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint exStyle,string windowClass,string name,uint style,int x,int y,int width,int height,IntPtr parent,IntPtr menu,IntPtr module,IntPtr data);
        [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
        delegate void MenuTestTimer(IntPtr window,uint message,UIntPtr timer,uint time);
        [DllImport("user32.dll")] static extern UIntPtr SetTimer(IntPtr window,UIntPtr id,uint interval,MenuTestTimer callback);
        [DllImport("user32.dll")] static extern bool KillTimer(IntPtr window,UIntPtr id);
        static void MustBlock(Action action) {
            try {action();}catch(InputNotSent){return;}
            throw new Exception("A stale, covered or unapproved popup target passed validation");
        }
        public static void SelfTest() {
            foreach(int width in new[]{1920,3840,5120})foreach(int x in new[]{0,1,width/2,width-1})
                if((long)AbsolutePixel(x-1920,-1920,width)*width/65536!=x)throw new Exception("Virtual screen coordinate changed the hit pixel");
            // This thread creates its own Windows desktop with no SWITCHDESKTOP right.
            // TrackPopupMenu runs its real menu loop there. The test never sends system input.
            IntPtr desktop=CreateDesktop("XutiMenuTest"+Guid.NewGuid().ToString("N"),IntPtr.Zero,IntPtr.Zero,0,0xFF,IntPtr.Zero);
            if(desktop==IntPtr.Zero)throw new Exception("Unable to create the isolated popup fixture");
            Exception failure=null;
            var test=new System.Threading.Thread(()=>{
                try {
                    if(!SetThreadDesktop(desktop))throw new Exception("Unable to bind isolated popup thread");
                    using(var coords=new PhysicalCoordinates())
                    using(var process=Process.GetCurrentProcess()) {
                        IntPtr window=CreateWindowEx(0,"STATIC","Fixture owner",0x90000000,20,20,360,300,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
                        IntPtr other=CreateWindowEx(0,"STATIC","Fixture other",0x80000000,0,0,100,100,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
                        var target=new WindowChoice{Handle=window,Pid=process.Id,Started=process.StartTime.ToUniversalTime().Ticks};
                        var unrelated=new WindowChoice{Handle=other,Pid=target.Pid,Started=target.Started};
                        PopupMenu popup=null;IntPtr trackingMenu=CreatePopupMenu();
                        try {
                            if(window==IntPtr.Zero || other==IntPtr.Zero || trackingMenu==IntPtr.Zero)throw new Exception("Cannot create fixture menu");
                            if(!AppendMenu(trackingMenu,0,new UIntPtr(11),"Fixture item") ||
                                !AppendMenu(trackingMenu,1,new UIntPtr(12),"Disabled item") ||
                                !AppendMenu(trackingMenu,0,new UIntPtr(13),"Delete"))throw new Exception("Cannot install fixture menu items");
                            using(var timeout=new System.Threading.Timer(_=>PostMessage(window,0x1F,IntPtr.Zero,IntPtr.Zero),null,4000,System.Threading.Timeout.Infinite)) {
                                MenuTestTimer tick=(h,message,id,time)=>{
                                    KillTimer(h,id);
                                    try {
                                        popup=Observe(target);popup.Validate(target);
                                        if(popup.Window==window || !popup.ControlsText().Contains("Fixture item"))throw new Exception("Menu observation captured the owner");
                                        var shot=CaptureSurface(popup.Window,null,popup.ControlsText(),popup);
                                        if(shot.InputBounds!=popup.BoundsOnScreen || shot.Width<100 || shot.Height<100 || String.IsNullOrEmpty(shot.Image))throw new Exception("Popup capture bounds mismatch");
                                        var r=popup.items[0].bounds;popup.CheckPoint(r.Left+r.Width/2,r.Top+r.Height/2);
                                        foreach(var item in popup.items.Skip(1))MustBlock(()=>popup.CheckPoint(item.bounds.Left+2,item.bounds.Top+2));
                                        using(var stream=new MemoryStream(Convert.FromBase64String(shot.Image)))
                                        using(var bitmap=new Bitmap(stream)){
                                            var colors=new HashSet<int>();
                                            for(int y=2;y<bitmap.Height && colors.Count<8;y+=2)for(int x=2;x<bitmap.Width && colors.Count<8;x+=2)
                                                colors.Add(bitmap.GetPixel(x,y).ToArgb());
                                            if(colors.Count<8)throw new Exception("Captured menu image was blank");
                                        }
                                        MustBlock(()=>popup.Validate(unrelated));
                                        MustBlock(()=>popup.CheckPoint(r.Left-1000,r.Top));
                                        IntPtr overlay=CreateWindowEx(0x08000008,"BUTTON","Fixture overlay",0x90000000,r.Left,r.Top,r.Width,r.Height,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
                                        if(overlay==IntPtr.Zero)throw new Exception("Cannot create isolated covering window");
                                        try {MustBlock(()=>popup.CheckPoint(r.Left+r.Width/2,r.Top+r.Height/2));}finally{DestroyWindow(overlay);}
                                    } catch(Exception ex){failure=ex;}finally{EndMenu();}
                                };
                                UIntPtr timer=SetTimer(window,new UIntPtr(1),100,tick);
                                if(timer==UIntPtr.Zero)throw new Exception("Cannot observe fixture menu");
                                try {TrackPopupMenuEx(trackingMenu,0x182,80,80,window,IntPtr.Zero);}
                                finally {KillTimer(window,timer);GC.KeepAlive(tick);}
                            }
                            if(failure!=null)return;
                            if(popup==null)throw new Exception("Fixture menu did not enter tracking mode");
                            MustBlock(()=>popup.Validate(target));
                        } finally {if(popup!=null)popup.Release();DestroyMenu(trackingMenu);DestroyWindow(other);DestroyWindow(window);}
                    }
                } catch(Exception ex){failure=ex;}
            });
            test.SetApartmentState(System.Threading.ApartmentState.MTA);test.IsBackground=true;
            try {test.Start();if(!test.Join(7000))throw new Exception("Isolated menu fixture timed out");}
            finally {CloseDesktop(desktop);}
            if(failure!=null)throw new Exception("Isolated popup fixture: "+failure.Message,failure);
        }
    }
    // UIA providers and PrintWindow can block in another process. A late read
    // owns its own slot until it returns and can never reach planning or input.
    static readonly HashSet<IntPtr> observingWindows = new HashSet<IntPtr>();
    internal static async Task<Shot> ReadWindowWithDeadline(IntPtr handle,Func<Shot> read,int timeoutMs) {
        lock(observingWindows) {
            if(observingWindows.Contains(handle))
                throw new InputNotSent("目标窗口仍在响应上次读取，请等待窗口恢复或重新打开该应用后继续。");
            if(observingWindows.Count>=3)
                throw new InputNotSent("多个窗口尚未响应，请关闭无响应的应用后继续。");
            observingWindows.Add(handle);
        }
        var pending = Task.Factory.StartNew(()=>{
            try { return read(); }
            finally { lock(observingWindows)observingWindows.Remove(handle); }
        },System.Threading.CancellationToken.None,TaskCreationOptions.LongRunning,TaskScheduler.Default);
        if(await Task.WhenAny(pending,Task.Delay(timeoutMs)).ConfigureAwait(false)==pending)
            return await pending.ConfigureAwait(false);
        DiscardLateObservation(pending);
        throw new InputNotSent("读取目标窗口超时，本步未发送输入。请等应用恢复或重新打开目标窗口，再点「继续当前任务」。");
    }
    static async void DiscardLateObservation(Task<Shot> pending) {
        try {
            var late=await pending.ConfigureAwait(false);
            if(late.Popup!=null)late.Popup.Release();
        } catch { /* The caller already reported this expired read. */ }
    }
    public static Task<Shot> ObserveWindow(WindowChoice window, Rectangle? bounds,bool fileCopy,bool foreground) {
        return ReadWindowWithDeadline(window.Handle,()=>{
            for (int attempt = 0; attempt < 3; attempt++) {
                try { return Capture(window,bounds,fileCopy,foreground,attempt == 2); }
                catch(ObservationChanged) {
                    if (attempt >= 2) throw;
                    System.Threading.Thread.Sleep(110);
                }
            }
            return Capture(window,bounds,fileCopy,foreground,true);
        },8500);
    }
    public static Shot Capture(WindowChoice w, Rectangle? contentBounds=null,bool fileCopy=false,bool requireForeground=true,bool allowGeometryDrift=false) {
        ValidateWindow(w,requireForeground);
        uint thread;
        if(requireForeground && MenuOpen(ThreadInfo(w,out thread))) {
            if(fileCopy)throw new InputNotSent("请关闭资源管理器中的菜单，核对文件列表后继续。");
            if(contentBounds.HasValue || BrowserWindows.ContainsKey(w.Handle))throw new Exception("网页出现系统菜单，请亲自处理后继续。");
            using(new PhysicalCoordinates()) {
                var popup=PopupMenu.Observe(w);
                try {
                    var shot=CaptureSurface(popup.Window,null,popup.ControlsText(),popup,false,"",allowGeometryDrift);
                    ValidateWindow(w,true);popup.Validate(w);return shot;
                } catch {popup.Release();throw;}
            }
        }
        if(fileCopy) {
            if(contentBounds.HasValue || !IsExplorerFolderWindow(w.Handle))throw new InputNotSent("文件复制需要已核对的资源管理器窗口。");
            Controls(w,null,false);
            RECT rect;
            if(!GetWindowRect(w.Handle,out rect))throw new InputNotSent("无法核对资源管理器窗口的位置。");
            ValidateWindow(w,true);
            return new Shot {Rect=rect};
        }
        IntPtr surfaceHandle = IsDesktopWindow(w) && IsDesktopHostWindow(w.Handle) ? DesktopListHost(w.Handle, w.Pid) : w.Handle;
        string windowKey = w.Handle.ToInt64() + ":" + w.Pid + ":" + w.Started;
        Shot captured;
        try { captured=CaptureSurface(surfaceHandle,contentBounds,"",null,true,windowKey,allowGeometryDrift); }
        catch(WindowCaptureUnavailable) {
            if(surfaceHandle==w.Handle)throw;
            captured=CaptureSurface(w.Handle,contentBounds,"",null,true,windowKey,allowGeometryDrift);
        }
        if(surfaceHandle != w.Handle) {
            RECT baseRect;
            if(GetWindowRect(w.Handle, out baseRect)) captured.Rect = baseRect;
        }
        ValidateWindow(w,requireForeground);
        return captured;
    }
    sealed class WindowCaptureUnavailable : Exception {
        public WindowCaptureUnavailable(string message):base(message) {}
    }
    static Shot CaptureSurface(IntPtr surface,Rectangle? contentBounds,string controls,PopupMenu popup,bool collectSom=false,string windowKey="",bool allowGeometryDrift=false) {
        RECT r;
        int minimum=popup==null?100:1;
        if(!GetWindowRect(surface,out r)||r.Right-r.Left<minimum||r.Bottom-r.Top<minimum)throw new Exception("窗口太小，请调整后继续");
        if((long)(r.Right-r.Left)*(r.Bottom-r.Top)>24000000)throw new Exception("窗口尺寸过大，请缩小后继续");
        var windowBounds=Rectangle.FromLTRB(r.Left,r.Top,r.Right,r.Bottom);
        var inputBounds=contentBounds??windowBounds;
        if(!windowBounds.Contains(inputBounds)) {
            if (!allowGeometryDrift) throw new Exception("网页区域已变化，请核对后继续。");
            inputBounds = ResolveLiveInputBounds(r, inputBounds, r, null);
        }
        List<SomElementSnapshot> som=null;
        if(collectSom) {
            string plain;
            som=SomCollector.Collect(surface,inputBounds,96,windowKey,out plain);
            controls=Cut(SomCollector.FormatSummary(som,4200)+"\n"+plain,10000);
            RECT latest;
            if(!GetWindowRect(surface,out latest)||latest.Left!=r.Left||latest.Top!=r.Top||latest.Right!=r.Right||latest.Bottom!=r.Bottom) {
                if(!allowGeometryDrift) throw new ObservationChanged("窗口位置已改变，请重新观察。");
                if(latest.Right-latest.Left>=minimum && latest.Bottom-latest.Top>=minimum && (long)(latest.Right-latest.Left)*(latest.Bottom-latest.Top)<=24000000) {
                    inputBounds = contentBounds.HasValue ? ResolveLiveInputBounds(r, inputBounds, latest, null) : Rectangle.FromLTRB(latest.Left, latest.Top, latest.Right, latest.Bottom);
                    r = latest;
                }
            }
        }
        using(var original=new Bitmap(r.Right-r.Left,r.Bottom-r.Top)) {
            using(var g=Graphics.FromImage(original)){IntPtr dc=g.GetHdc();try{if(!PrintWindow(surface,dc,2))throw new WindowCaptureUnavailable("此应用不支持窗口截取，请使用其他窗口");}finally{g.ReleaseHdc(dc);}}
            RECT capturedRect;
            if(!GetWindowRect(surface,out capturedRect)||capturedRect.Left!=r.Left||capturedRect.Top!=r.Top||capturedRect.Right!=r.Right||capturedRect.Bottom!=r.Bottom) {
                if(!allowGeometryDrift) throw new ObservationChanged("截取期间窗口位置已改变，请重新观察。");
                if(capturedRect.Right-capturedRect.Left>=minimum && capturedRect.Bottom-capturedRect.Top>=minimum && (long)(capturedRect.Right-capturedRect.Left)*(capturedRect.Bottom-capturedRect.Top)<=24000000) {
                    inputBounds = contentBounds.HasValue ? ResolveLiveInputBounds(r, inputBounds, capturedRect, null) : Rectangle.FromLTRB(capturedRect.Left, capturedRect.Top, capturedRect.Right, capturedRect.Bottom);
                    r = capturedRect;
                }
            }
            double maxDim = popup==null ? 1152.0 : 1400.0;
            double scale=Math.Min(popup==null?1:Math.Max(1,100.0/Math.Min(inputBounds.Width,inputBounds.Height)),maxDim/Math.Max(inputBounds.Width,inputBounds.Height));
            int width=(int)Math.Round(inputBounds.Width*scale),height=(int)Math.Round(inputBounds.Height*scale);
            if(width<100||height<100)throw new Exception("窗口比例过窄，请调整后继续");
            int cropLeft = Math.Max(0, Math.Min(original.Width - 1, inputBounds.Left - r.Left));
            int cropTop = Math.Max(0, Math.Min(original.Height - 1, inputBounds.Top - r.Top));
            int cropW = Math.Max(1, Math.Min(original.Width - cropLeft, inputBounds.Width));
            int cropH = Math.Max(1, Math.Min(original.Height - cropTop, inputBounds.Height));
            using(var resized=new Bitmap(width,height)) using(var stream=new MemoryStream()) {
                using(var g=Graphics.FromImage(resized))g.DrawImage(original,new Rectangle(0,0,width,height),new Rectangle(cropLeft,cropTop,cropW,cropH),GraphicsUnit.Pixel);
                string frameHash = SomCollector.ComputeFrameHash(resized);
                List<OcrToken> ocrTokens = null;
                string ocrSummary = "";
                if(collectSom && popup==null) {
                    // 在绘制 SoM 数字蓝框之前运行本机实时 OCR，避免编号干扰文字识别
                    DesktopLivePerception.EnrichFromBitmap(resized, inputBounds, som, out ocrTokens, out ocrSummary);
                    if(!String.IsNullOrEmpty(ocrSummary)) {
                        controls = Cut(controls + "\n" + ocrSummary, 12000);
                    }
                }
                if(som!=null && som.Count>0) SomCollector.DrawSomAnnotations(resized,som);
                var codec=ImageCodecInfo.GetImageEncoders().First(i=>i.MimeType=="image/jpeg");
                using(var quality=new EncoderParameters(1)){quality.Param[0]=new EncoderParameter(System.Drawing.Imaging.Encoder.Quality,74L);resized.Save(stream,codec,quality);}
                if(stream.Length>2000000)throw new Exception("窗口画面过大，请缩小窗口后继续");
                return new Shot{Image=Convert.ToBase64String(stream.ToArray()),Width=width,Height=height,Controls=controls,Rect=r,InputBounds=inputBounds,Popup=popup,FrameHash=frameHash,SomElements=som,OcrTokens=ocrTokens,OcrSummary=ocrSummary};
            }
        }
    }
    /// <summary>按当前窗口实时矩形动态重映射输入区域，解除窗口平移或缩放导致的硬中断。</summary>
    public static Rectangle ResolveLiveInputBounds(RECT capturedRect, Rectangle capturedInputBounds, RECT liveRect, Rectangle? liveBrowserBounds) {
        if (liveBrowserBounds.HasValue) {
            Rectangle lb = liveBrowserBounds.Value;
            if (lb.Width < 100 || lb.Height < 100) throw new InputNotSent("网页区域过小或不可操作，请调整后继续。");
            return lb;
        }
        Rectangle liveWin = Rectangle.FromLTRB(liveRect.Left, liveRect.Top, liveRect.Right, liveRect.Bottom);
        if (liveWin.Width < 100 || liveWin.Height < 100) {
            throw new InputNotSent("目标窗口已最小化或过小，请恢复后继续。");
        }
        Rectangle capWin = Rectangle.FromLTRB(capturedRect.Left, capturedRect.Top, capturedRect.Right, capturedRect.Bottom);
        if (capWin.Width < 1 || capWin.Height < 1 || capturedInputBounds == capWin) {
            return liveWin;
        }
        if (capWin.Width == liveWin.Width && capWin.Height == liveWin.Height) {
            int dx = liveWin.Left - capWin.Left;
            int dy = liveWin.Top - capWin.Top;
            Rectangle shifted = new Rectangle(capturedInputBounds.Left + dx, capturedInputBounds.Top + dy, capturedInputBounds.Width, capturedInputBounds.Height);
            Rectangle clipped = Rectangle.Intersect(liveWin, shifted);
            return clipped.Width >= 100 && clipped.Height >= 100 ? clipped : liveWin;
        }
        double relLeft = (capturedInputBounds.Left - capWin.Left) / (double)capWin.Width;
        double relTop = (capturedInputBounds.Top - capWin.Top) / (double)capWin.Height;
        double relW = capturedInputBounds.Width / (double)capWin.Width;
        double relH = capturedInputBounds.Height / (double)capWin.Height;
        int nl = liveWin.Left + (int)Math.Round(relLeft * liveWin.Width);
        int nt = liveWin.Top + (int)Math.Round(relTop * liveWin.Height);
        int nw = Math.Max(100, (int)Math.Round(relW * liveWin.Width));
        int nh = Math.Max(100, (int)Math.Round(relH * liveWin.Height));
        Rectangle mapped = Rectangle.Intersect(liveWin, new Rectangle(nl, nt, nw, nh));
        return mapped.Width >= 100 && mapped.Height >= 100 ? mapped : liveWin;
    }
    /// <summary>实时解析控件边界：优先读取 UIA 当前真实位置，失败时按归一化比例映射到 liveInputBounds。</summary>
    public static Rectangle ResolveLiveElementBounds(SomElementSnapshot matched, RECT capturedRect, Rectangle capturedInputBounds, Rectangle liveInputBounds) {
        if (matched == null) return Rectangle.Empty;
        if (matched.Element != null) {
            try {
                var liveRect = matched.Element.Current.BoundingRectangle;
                if (!liveRect.IsEmpty && !Double.IsInfinity(liveRect.Width) && !Double.IsInfinity(liveRect.Height) && liveRect.Width >= 4 && liveRect.Height >= 4) {
                    int rx = (int)Math.Round(liveRect.Left);
                    int ry = (int)Math.Round(liveRect.Top);
                    int rw = (int)Math.Round(liveRect.Width);
                    int rh = (int)Math.Round(liveRect.Height);
                    int cx = rx + rw / 2;
                    int cy = ry + rh / 2;
                    if (liveInputBounds.Contains(cx, cy)) {
                        return new Rectangle(rx, ry, rw, rh);
                    }
                }
            } catch { }
        }
        if (matched.W > 0 && matched.H > 0) {
            int fx = liveInputBounds.Left + (int)Math.Round(matched.X * liveInputBounds.Width / 1000.0);
            int fy = liveInputBounds.Top + (int)Math.Round(matched.Y * liveInputBounds.Height / 1000.0);
            int fw = Math.Max(8, (int)Math.Round(matched.W * liveInputBounds.Width / 1000.0));
            int fh = Math.Max(8, (int)Math.Round(matched.H * liveInputBounds.Height / 1000.0));
            return new Rectangle(fx, fy, fw, fh);
        }
        if (matched.ScreenBounds.Width >= 4 && matched.ScreenBounds.Height >= 4 && capturedInputBounds.Width >= 1 && capturedInputBounds.Height >= 1) {
            double rx = (matched.ScreenBounds.Left - capturedInputBounds.Left) / (double)capturedInputBounds.Width;
            double ry = (matched.ScreenBounds.Top - capturedInputBounds.Top) / (double)capturedInputBounds.Height;
            double rw = matched.ScreenBounds.Width / (double)capturedInputBounds.Width;
            double rh = matched.ScreenBounds.Height / (double)capturedInputBounds.Height;
            return new Rectangle(
                liveInputBounds.Left + (int)Math.Round(rx * liveInputBounds.Width),
                liveInputBounds.Top + (int)Math.Round(ry * liveInputBounds.Height),
                Math.Max(8, (int)Math.Round(rw * liveInputBounds.Width)),
                Math.Max(8, (int)Math.Round(rh * liveInputBounds.Height)));
        }
        return matched.ScreenBounds;
    }
    public static Point ResolveLiveElementCenter(SomElementSnapshot matched, RECT capturedRect, Rectangle capturedInputBounds, Rectangle liveInputBounds) {
        Rectangle bounds = ResolveLiveElementBounds(matched, capturedRect, capturedInputBounds, liveInputBounds);
        if (bounds.IsEmpty) return matched != null ? matched.CenterScreen() : new Point(liveInputBounds.Left + liveInputBounds.Width / 2, liveInputBounds.Top + liveInputBounds.Height / 2);
        return new Point(bounds.Left + bounds.Width / 2, bounds.Top + bounds.Height / 2);
    }
    static readonly object LiveFrameLock = new object();
    static IntPtr lastStreamedHandle = IntPtr.Zero;
    static long lastStreamedAtMs;
    static IntPtr lastClickHandle = IntPtr.Zero;
    static int lastClickNormX = -1;
    static int lastClickNormY = -1;
    static long lastClickAtMs;

    // All live coordinates originate at the visible part of the captured window.
    // The ring contains geometry only, never the screenshot or control text.
    sealed class LiveGeometry {
        public string Id;
        public IntPtr Handle, Surface;
        public int Pid;
        public Rectangle Raw, Visible;
        public long At;
        public bool Fits(IntPtr handle, int pid, IntPtr surface, Rectangle raw, Rectangle visible) {
            return Handle==handle && Pid==pid && Surface==surface && Raw.Size==raw.Size &&
                Visible.Size==visible.Size &&
                Visible.Left-Raw.Left==visible.Left-raw.Left && Visible.Top-Raw.Top==visible.Top-raw.Top;
        }
    }
    static readonly Queue<LiveGeometry> liveGeometry = new Queue<LiveGeometry>();
    static Point LivePixel(Rectangle bounds, int nx, int ny) {
        if(bounds.Width<1 || bounds.Height<1 || nx<0 || nx>1000 || ny<0 || ny>1000)
            throw new InputNotSent("画面坐标无效，请重新定位。");
        return new Point(bounds.Left+(int)Math.Round(nx*(bounds.Width-1)/1000.0),
                         bounds.Top+(int)Math.Round(ny*(bounds.Height-1)/1000.0));
    }
    static void VerifyLiveGeometry(string id, WindowChoice target, IntPtr surface, Rectangle raw, Rectangle visible) {
        if(String.IsNullOrEmpty(id)) return; // Older web clients do not have frame IDs.
        LiveGeometry frame;
        lock(LiveFrameLock) frame=liveGeometry.FirstOrDefault(f=>f.Id==id);
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if(frame==null || now-frame.At>10000 || !frame.Fits(target.Handle,target.Pid,surface,raw,visible))
            throw new InputNotSent("画面过期或窗口缩放、裁剪已变化，未操作，请按最新画面重新定位。");
    }
    public static Rectangle LiveGuideBounds(WindowChoice target,string frameId) {
        IntPtr surface;
        Rectangle raw, visible;
        if(!ResolveVisibleWindowSurface(target,out surface,out raw,out visible))
            throw new InputNotSent("没有可核对的目标窗口，未画框。");
        VerifyLiveGeometry(frameId,target,surface,raw,visible);
        return visible;
    }
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out POINT point);
    static Rectangle VerifyLiveLanding(WindowChoice target, IntPtr surface, Rectangle raw, Rectangle visible, int x, int y) {
        IntPtr actualSurface;
        Rectangle actualRaw, actualVisible;
        POINT pt;
        if(!ResolveVisibleWindowSurface(target,out actualSurface,out actualRaw,out actualVisible) ||
            surface!=actualSurface || raw!=actualRaw || visible!=actualVisible || !visible.Contains(x,y) ||
            !IsForeground(target) || !GetPhysicalCursorPos(out pt) || pt.X!=x || pt.Y!=y)
            throw new InputNotSent("窗口或鼠标位置已变化，落点未核实，请重新定位。");
        using(new PhysicalCoordinates()) {
            if(!MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(x,y)),2),target))
                throw new InputNotSent("目标位置被遮挡，请重新定位。");
            GuardPointElementSafe(x,y);
            return SystemInformation.VirtualScreen;
        }
    }

    static bool ResolveVisibleWindowSurface(WindowChoice w, out IntPtr surface, out Rectangle rawRect, out Rectangle visibleBounds) {
        using(new PhysicalCoordinates()) {
        surface = IntPtr.Zero;
        rawRect = Rectangle.Empty;
        visibleBounds = Rectangle.Empty;
        if (w == null) return false;
        surface = IsDesktopWindow(w) && IsDesktopHostWindow(w.Handle) ? DesktopListHost(w.Handle, w.Pid) : w.Handle;
        RECT r;
        if (!GetWindowRect(surface, out r) || r.Right - r.Left < 100 || r.Bottom - r.Top < 100) return false;
        if ((long)(r.Right - r.Left) * (r.Bottom - r.Top) > 24000000) return false;
        rawRect = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
        visibleBounds = Rectangle.Intersect(rawRect, SystemInformation.VirtualScreen);
        return visibleBounds.Width >= 100 && visibleBounds.Height >= 100;
        }
    }

    static Bitmap CaptureWindowVisibleBitmap(IntPtr surface, Rectangle rawRect, Rectangle visibleBounds) {
        using(new PhysicalCoordinates()) {
        Bitmap rawBmp = new Bitmap(rawRect.Width, rawRect.Height);
        try {
            using (var g = Graphics.FromImage(rawBmp)) {
                IntPtr dc = g.GetHdc();
                try {
                    if (!PrintWindow(surface, dc, 2)) {
                        g.ReleaseHdc(dc);
                        dc = IntPtr.Zero;
                        g.CopyFromScreen(rawRect.Left, rawRect.Top, 0, 0, rawRect.Size);
                    }
                } finally {
                    if (dc != IntPtr.Zero) g.ReleaseHdc(dc);
                }
            }
            if (visibleBounds == rawRect) {
                return rawBmp;
            }
            Bitmap cropped = new Bitmap(visibleBounds.Width, visibleBounds.Height);
            using (var gc = Graphics.FromImage(cropped)) {
                int sx = Math.Max(0, Math.Min(rawBmp.Width - 1, visibleBounds.Left - rawRect.Left));
                int sy = Math.Max(0, Math.Min(rawBmp.Height - 1, visibleBounds.Top - rawRect.Top));
                int sw = Math.Max(1, Math.Min(rawBmp.Width - sx, visibleBounds.Width));
                int sh = Math.Max(1, Math.Min(rawBmp.Height - sy, visibleBounds.Height));
                gc.DrawImage(rawBmp, new Rectangle(0, 0, visibleBounds.Width, visibleBounds.Height), new Rectangle(sx, sy, sw, sh), GraphicsUnit.Pixel);
            }
            rawBmp.Dispose();
            return cropped;
        } catch {
            rawBmp.Dispose();
            throw;
        }
        }
    }

    static void DrawLiveCoordinateGrid(Bitmap target, IntPtr windowHandle) {
        if (target == null || target.Width < 120 || target.Height < 120) return;
        int w = target.Width;
        int h = target.Height;
        IntPtr clickHwnd;
        int clickNx, clickNy;
        long clickMs;
        lock (LiveFrameLock) {
            clickHwnd = lastClickHandle;
            clickNx = lastClickNormX;
            clickNy = lastClickNormY;
            clickMs = lastClickAtMs;
        }
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using (var g = Graphics.FromImage(target))
        using (var gridPen = new Pen(Color.FromArgb(46, 56, 189, 248), 1f))
        using (var labelBg = new SolidBrush(Color.FromArgb(140, 15, 23, 42)))
        using (var labelFg = new SolidBrush(Color.FromArgb(225, 186, 230, 253)))
        using (var font = new Font("Consolas", 7.5f, FontStyle.Bold)) {
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            for (int tick = 100; tick <= 900; tick += 100) {
                int gx = (int)Math.Round(tick * (w - 1) / 1000.0);
                int gy = (int)Math.Round(tick * (h - 1) / 1000.0);
                g.DrawLine(gridPen, gx, 0, gx, h - 1);
                g.DrawLine(gridPen, 0, gy, w - 1, gy);
                string s = tick.ToString();
                SizeF sz = g.MeasureString(s, font);
                float tw = sz.Width;
                float th = sz.Height;
                float tx = Math.Max(2f, Math.Min(w - tw - 2f, gx - tw / 2f));
                g.FillRectangle(labelBg, tx - 1f, 1f, tw + 2f, th - 1f);
                g.DrawString(s, font, labelFg, tx, 1f);
                float ty = Math.Max(14f, Math.Min(h - th - 2f, gy - th / 2f));
                g.FillRectangle(labelBg, 1f, ty - 1f, tw + 2f, th - 1f);
                g.DrawString(s, font, labelFg, 1f, ty);
            }
            string corner = "X→Y↓";
            SizeF csz = g.MeasureString(corner, font);
            g.FillRectangle(labelBg, 1f, 1f, csz.Width + 2f, csz.Height - 1f);
            g.DrawString(corner, font, labelFg, 1f, 1f);
            if (clickHwnd == windowHandle && clickNx >= 0 && clickNy >= 0 && nowMs - clickMs <= 4500) {
                int cx = (int)Math.Round(clickNx * (w - 1) / 1000.0);
                int cy = (int)Math.Round(clickNy * (h - 1) / 1000.0);
                using (var redPen = new Pen(Color.FromArgb(225, 239, 68, 68), 2f))
                using (var redBg = new SolidBrush(Color.FromArgb(190, 127, 29, 29)))
                using (var whiteFg = new SolidBrush(Color.White)) {
                    g.DrawEllipse(redPen, cx - 9, cy - 9, 18, 18);
                    g.DrawLine(redPen, cx - 14, cy, cx + 14, cy);
                    g.DrawLine(redPen, cx, cy - 14, cx, cy + 14);
                    string mark = "上次(" + clickNx + "," + clickNy + ")";
                    SizeF msz = g.MeasureString(mark, font);
                    float mx = cx + 12f;
                    if (mx + msz.Width + 4f > w) mx = Math.Max(2f, cx - msz.Width - 14f);
                    float my = Math.Max(16f, Math.Min(h - msz.Height - 2f, cy - msz.Height / 2f));
                    g.FillRectangle(redBg, mx - 2f, my - 1f, msz.Width + 4f, msz.Height);
                    g.DrawString(mark, font, whiteFg, mx, my);
                }
            }
        }
    }

    /// <summary>采集单帧自适应体积 JPEG（供 WebView2 1 FPS 实时视频流推送，默认严格控制在 44KB 内；includeOcr=false 时跳过 OCR；drawGrid=true 时仅在内存 JPEG 副本绘制 0..1000 刻度网格与上次点击红十字）。</summary>
    public static string CaptureLiveFrameJpeg(WindowChoice w, int maxWidth, int maxBytes, out int width, out int height, out Rectangle bounds, out List<OcrToken> ocrTokens, out int somCount, bool includeOcr = true, bool drawGrid = false, string frameId = "") {
        width = 0;
        height = 0;
        bounds = Rectangle.Empty;
        ocrTokens = new List<OcrToken>();
        somCount = 0;
        IntPtr surface;
        Rectangle rawRect, visibleBounds;
        if (!ResolveVisibleWindowSurface(w, out surface, out rawRect, out visibleBounds)) return "";
        bounds = visibleBounds;
        int targetMaxBytes = Math.Max(12000, Math.Min(120000, maxBytes));
        int baseMaxW = Math.Max(320, Math.Min(1280, maxWidth));

        long capturedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using (var original = CaptureWindowVisibleBitmap(surface, rawRect, visibleBounds)) {
            if (includeOcr) {
                string ocrSummary;
                int ocrW = Math.Min(960, bounds.Width);
                double ocrScale = (double)ocrW / bounds.Width;
                int ocrH = Math.Max(100, (int)Math.Round(bounds.Height * ocrScale));
                using (var ocrBmp = new Bitmap(ocrW, ocrH)) {
                    using (var go = Graphics.FromImage(ocrBmp)) {
                        go.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                        go.DrawImage(original, new Rectangle(0, 0, ocrW, ocrH));
                    }
                    DesktopLivePerception.EnrichFromBitmap(ocrBmp, bounds, null, out ocrTokens, out ocrSummary);
                }
            }
            var codec = ImageCodecInfo.GetImageEncoders().First(i => i.MimeType == "image/jpeg");
            int[] widths = new int[] { baseMaxW, Math.Min(baseMaxW, 768), Math.Min(baseMaxW, 640), 480 };
            long[] qualities = new long[] { 64L, 52L, 42L, 34L };
            for (int i = 0; i < widths.Length; i++) {
                int cw = Math.Min(widths[i], bounds.Width);
                int ch = Math.Max(80, (int)Math.Round(bounds.Height * ((double)cw / bounds.Width)));
                using (var resized = new Bitmap(cw, ch))
                using (var ms = new MemoryStream()) {
                    using (var gr = Graphics.FromImage(resized)) {
                        gr.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                        gr.DrawImage(original, new Rectangle(0, 0, cw, ch));
                    }
                    if (drawGrid) {
                        DrawLiveCoordinateGrid(resized, w.Handle);
                    }
                    using (var ep = new EncoderParameters(1)) {
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, qualities[i]);
                        resized.Save(ms, codec, ep);
                    }
                    if (ms.Length <= targetMaxBytes || i == widths.Length - 1) {
                        width = cw;
                        height = ch;
                        lock (LiveFrameLock) {
                            lastStreamedHandle = w.Handle;
                            lastStreamedAtMs = capturedAt;
                            if(!String.IsNullOrEmpty(frameId)) {
                                while(liveGeometry.Count>=16)liveGeometry.Dequeue();
                                liveGeometry.Enqueue(new LiveGeometry{Id=frameId, Handle=w.Handle, Pid=w.Pid, Surface=surface, Raw=rawRect, Visible=visibleBounds, At=capturedAt});
                            }
                        }
                        return Convert.ToBase64String(ms.ToArray());
                    }
                }
            }
        }
        return "";
    }
    static string S(Dictionary<string,object> a,string k){return AssistantForm.S(a,k);}
    static int Number(Dictionary<string,object> a,string k,int min,int max) {object value;if(!a.TryGetValue(k,out value)||!(value is int)|| (int)value<min||(int)value>max)throw new Exception("操作坐标或数量无效");return (int)value;}
    static readonly Dictionary<string,ushort[]> Keys = new Dictionary<string,ushort[]> {
        {"COPY",new ushort[]{17,67}}, {"PASTE",new ushort[]{17,86}},
        {"CTRL_SHIFT_N",new ushort[]{17,16,78}},
        {"ENTER",new ushort[]{13}}, {"TAB",new ushort[]{9}}, {"SHIFT_TAB",new ushort[]{16,9}}, {"ESC",new ushort[]{27}}, {"BACKSPACE",new ushort[]{8}}, {"LEFT",new ushort[]{37}}, {"RIGHT",new ushort[]{39}}, {"UP",new ushort[]{38}}, {"DOWN",new ushort[]{40}}, {"HOME",new ushort[]{36}}, {"END",new ushort[]{35}}, {"PAGEUP",new ushort[]{33}}, {"PAGEDOWN",new ushort[]{34}}, {"CTRL_A",new ushort[]{17,65}}, {"CTRL_S",new ushort[]{17,83}}, {"CTRL_Z",new ushort[]{17,90}}
    };
    static readonly Dictionary<string,ushort> MediaKeys = new Dictionary<string,ushort>(StringComparer.Ordinal) {
        {"media_play_pause", 0xB3},
        {"media_next", 0xB0},
        {"media_prev", 0xB1},
        {"volume_mute", 0xAD},
        {"volume_up", 0xAF},
        {"volume_down", 0xAE}
    };
    /// <summary>判断是否为 L0 系统级零识屏媒体控制原生动作。</summary>
    public static bool IsMediaNativeAction(string action) {
        return !String.IsNullOrEmpty(action) && MediaKeys.ContainsKey(action);
    }
    /// <summary>通过标准 SendInput 虚拟媒体键执行系统级媒体或音量控制（0 截屏、不抢焦点）。</summary>
    public static void SendMediaControl(string nativeAction) {
        ushort vk;
        if (nativeAction == null || !MediaKeys.TryGetValue(nativeAction, out vk))
            throw new Exception("不支持的系统媒体控制动作");
        int repeat = (nativeAction == "volume_up" || nativeAction == "volume_down") ? 4 : 1;
        var inputs = new List<INPUT>();
        for (int i = 0; i < repeat; i++) {
            inputs.Add(K(vk, 0));
            inputs.Add(K(vk, 2));
        }
        Send(inputs.ToArray());
    }
    static readonly Dictionary<string,string[]> WhitelistAppSpecs = new Dictionary<string,string[]>(StringComparer.OrdinalIgnoreCase) {
        {"notepad", new[]{"记事本","notepad.exe","notepad"}},
        {"explorer", new[]{"文件资源管理器","explorer.exe","explorer"}},
        {"calc", new[]{"计算器","calc.exe","calc|calculator|calculatorapp|applicationframehost"}},
        {"mspaint", new[]{"画图","mspaint.exe","mspaint"}},
        {"excel", new[]{"Excel","excel.exe","excel"}},
        {"word", new[]{"Word","winword.exe","winword|word"}},
        {"powerpoint", new[]{"PowerPoint","powerpnt.exe","powerpnt|powerpoint"}},
        {"edge", new[]{"Microsoft Edge","msedge.exe","msedge"}},
        {"chrome", new[]{"Google Chrome","chrome.exe","chrome"}},
        {"wechat", new[]{"微信","WeChat.exe","wechat|weixin"}},
        {"wecom", new[]{"企业微信","WXWork.exe","wxwork"}},
        {"jianying", new[]{"剪映专业版","JianyingPro.exe","jianyingpro"}},
        {"qishui", new[]{"汽水音乐","SodaMusic.exe","sodamusic"}},
        {"cloudmusic", new[]{"网易云音乐","cloudmusic.exe","cloudmusic"}},
        {"qqmusic", new[]{"QQ 音乐","QQMusic.exe","qqmusic"}}
    };
    public static bool IsWhitelistApp(string appKey) {
        return !String.IsNullOrEmpty(appKey) && WhitelistAppSpecs.ContainsKey(appKey);
    }
    public static string WhitelistAppLabel(string appKey) {
        string[] spec;
        return appKey != null && WhitelistAppSpecs.TryGetValue(appKey, out spec) ? spec[0] : (appKey ?? "");
    }
    public static bool ActivateRunningWhitelistApp(IntPtr own, string appKey) {
        if (!IsWhitelistApp(appKey)) return false;
        var list = Windows(own, false, true);
        WindowChoice match = list.FirstOrDefault(w => !IsDesktopWindow(w) && MatchesApp(w, appKey));
        if (match == null) return false;
        if (IsIconic(match.Handle)) ShowWindowAsync(match.Handle, 9);
        SetForegroundWindow(match.Handle);
        return true;
    }
    /// <summary>实况副驾秒开白名单应用并真实校验窗口出现（未检测到窗口时绝不谎报 launched=true）。</summary>
    public static async Task<Dictionary<string, object>> LiveLaunchAndVerifyWhitelistAppAsync(IntPtr own, string appKey) {
        if (!IsWhitelistApp(appKey)) {
            throw new InvalidOperationException("不允许自动启动非白名单应用。");
        }
        string label = WhitelistAppLabel(appKey);
        WindowChoice match = Windows(own, false, true)
            .FirstOrDefault(w => !IsDesktopWindow(w) && MatchesApp(w, appKey));
        if (match != null) {
            if (IsIconic(match.Handle)) ShowWindowAsync(match.Handle, 9);
            SetForegroundWindow(match.Handle);
            for (int i = 0; i < 10; i++) {
                await Task.Delay(50);
                if (IsForeground(match)) break;
            }
            if (IsForeground(match) || (IsWindow(match.Handle) && IsWindowVisible(match.Handle) && !IsIconic(match.Handle))) {
                RefreshTitle(match);
                return new Dictionary<string, object> {
                    { "launched", true },
                    { "executed", true },
                    { "switched", true },
                    { "verifiedWindow", true },
                    { "verifiedForeground", IsForeground(match) },
                    { "windowTitle", match.Title ?? "" },
                    { "app", appKey },
                    { "label", label }
                };
            }
        }
        string resolvedTarget;
        if (!TryLaunchWhitelistApp(appKey, out resolvedTarget)) {
            throw new InvalidOperationException("未在本机找到可启动的「" + label + "」，请先手动打开一次。");
        }
        for (int elapsed = 0; elapsed < 2500; elapsed += 150) {
            await Task.Delay(150);
            WindowChoice found = Windows(own, false, true)
                .FirstOrDefault(w => !IsDesktopWindow(w) && MatchesApp(w, appKey));
            if (found != null) {
                if (IsIconic(found.Handle)) ShowWindowAsync(found.Handle, 9);
                SetForegroundWindow(found.Handle);
                await Task.Delay(120);
                RefreshTitle(found);
                return new Dictionary<string, object> {
                    { "launched", true },
                    { "executed", true },
                    { "switched", false },
                    { "verifiedWindow", true },
                    { "verifiedForeground", IsForeground(found) },
                    { "windowTitle", found.Title ?? "" },
                    { "app", appKey },
                    { "label", label }
                };
            }
        }
        return new Dictionary<string, object> {
            { "launched", false },
            { "executed", false },
            { "pending", true },
            { "switched", false },
            { "verifiedWindow", false },
            { "verifiedForeground", false },
            { "app", appKey },
            { "label", label },
            { "note", "已向系统发起启动「" + label + "」，但暂未检测到窗口弹出，请查看屏幕确认或点击任务栏图标。" }
        };
    }
    public static WindowChoice LaunchCandidate(IEnumerable<WindowChoice> windows,WindowChoice source,string appKey,Func<WindowChoice,bool> foreground) {
        var matching=windows.Where(w=>w.Handle!=source.Handle && !IsDesktopWindow(w) && MatchesApp(w,appKey)).ToList();
        return matching.Count==1?matching[0]:matching.FirstOrDefault(foreground);
    }
    static bool MatchesApp(WindowChoice window,string appKey) {
        string[] spec;
        if(window==null || String.IsNullOrEmpty(appKey) || !WhitelistAppSpecs.TryGetValue(appKey,out spec))return false;
        string proc = Regex.Replace(window.App??"", @"\.exe$", "", RegexOptions.IgnoreCase);
        if (!spec[2].Split('|').Contains(proc, StringComparer.OrdinalIgnoreCase)) return false;
        if (String.Equals(appKey, "calc", StringComparison.OrdinalIgnoreCase) &&
            String.Equals(proc, "applicationframehost", StringComparison.OrdinalIgnoreCase)) {
            string title = window.Title ?? "";
            return title.IndexOf("计算器", StringComparison.OrdinalIgnoreCase) >= 0 ||
                title.IndexOf("calculator", StringComparison.OrdinalIgnoreCase) >= 0;
        }
        return true;
    }
    public static WindowChoice FindRunningWhitelistWindow(IEnumerable<WindowChoice> list, string appKey) {
        string[] spec;
        if (list == null || appKey == null || !WhitelistAppSpecs.TryGetValue(appKey, out spec)) return null;
        return list.FirstOrDefault(w=>MatchesApp(w,appKey));
    }
    static string ResolveWhitelistAppPath(string appKey, string exeName) {
        string sysDir = Environment.GetFolderPath(Environment.SpecialFolder.System);
        string winDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        string[] systemCandidates = { Path.Combine(sysDir, exeName), Path.Combine(winDir, exeName) };
        foreach (var sc in systemCandidates) {
            if (File.Exists(sc)) return sc;
        }
        // 查询 Windows 标准 App Paths 注册表项（只读，不启动任何脚本）
        try {
            string regSub = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exeName;
            foreach (var root in new[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine }) {
                using (var key = root.OpenSubKey(regSub)) {
                    var val = key == null ? null : key.GetValue(null) as string;
                    if (!String.IsNullOrEmpty(val)) {
                        val = val.Trim().Trim('"');
                        if (File.Exists(val)) return val;
                    }
                }
            }
        } catch { /* 忽略注册表读取异常 */ }
        // 常见桌面应用安装目录探测（覆盖 C/D/E 等固定盘符常见目录）
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var progRoots = new List<string>();
        var driveRoots = new List<string>();
        if (!String.IsNullOrEmpty(pf)) progRoots.Add(pf);
        if (!String.IsNullOrEmpty(pf86)) progRoots.Add(pf86);
        try {
            foreach (DriveInfo drive in DriveInfo.GetDrives()) {
                if (drive.DriveType != DriveType.Fixed || !drive.IsReady) continue;
                string root = drive.RootDirectory.FullName;
                if (!driveRoots.Contains(root, StringComparer.OrdinalIgnoreCase)) driveRoots.Add(root);
                string dpf = Path.Combine(root, "Program Files");
                string dpf86 = Path.Combine(root, "Program Files (x86)");
                if (!progRoots.Contains(dpf, StringComparer.OrdinalIgnoreCase)) progRoots.Add(dpf);
                if (!progRoots.Contains(dpf86, StringComparer.OrdinalIgnoreCase)) progRoots.Add(dpf86);
            }
        } catch { /* 忽略盘符枚举异常 */ }
        var extra = new List<string>();
        if (appKey == "wechat") {
            foreach (string r in progRoots) {
                extra.Add(Path.Combine(r, "Tencent", "Weixin", "Weixin.exe"));
                extra.Add(Path.Combine(r, "Tencent", "WeChat", "WeChat.exe"));
            }
        } else if (appKey == "wecom") {
            foreach (string r in progRoots) extra.Add(Path.Combine(r, "WXWork", "WXWork.exe"));
            foreach (string d in driveRoots) extra.Add(Path.Combine(d, "WXWork", "WXWork.exe"));
        } else if (appKey == "jianying") {
            extra.Add(Path.Combine(local, "JianyingPro", "Apps", "JianyingPro.exe"));
            extra.Add(Path.Combine(local, "JianyingPro", "JianyingPro.exe"));
            foreach (string r in progRoots) {
                extra.Add(Path.Combine(r, "JianyingPro", "JianyingPro.exe"));
                extra.Add(Path.Combine(r, "JianyingPro", "Apps", "JianyingPro.exe"));
            }
            foreach (string d in driveRoots) {
                extra.Add(Path.Combine(d, "JianyingPro", "JianyingPro.exe"));
                extra.Add(Path.Combine(d, "JianyingPro", "Apps", "JianyingPro.exe"));
            }
        } else if (appKey == "qishui") {
            extra.Add(Path.Combine(local, "SodaMusic", "SodaMusic.exe"));
            foreach (string r in progRoots) extra.Add(Path.Combine(r, "SodaMusic", "SodaMusic.exe"));
            foreach (string d in driveRoots) extra.Add(Path.Combine(d, "SodaMusic", "SodaMusic.exe"));
        } else if (appKey == "cloudmusic") {
            foreach (string r in progRoots) extra.Add(Path.Combine(r, "NetEase", "CloudMusic", "cloudmusic.exe"));
            foreach (string d in driveRoots) extra.Add(Path.Combine(d, "CloudMusic", "cloudmusic.exe"));
        } else if (appKey == "qqmusic") {
            foreach (string r in progRoots) extra.Add(Path.Combine(r, "Tencent", "QQMusic", "QQMusic.exe"));
            foreach (string d in driveRoots) extra.Add(Path.Combine(d, "QQMusic", "QQMusic.exe"));
        } else if (appKey == "chrome") {
            foreach (string r in progRoots) extra.Add(Path.Combine(r, "Google", "Chrome", "Application", "chrome.exe"));
        } else if (appKey == "edge") {
            foreach (string r in progRoots) extra.Add(Path.Combine(r, "Microsoft", "Edge", "Application", "msedge.exe"));
        } else if (appKey == "excel" || appKey == "word" || appKey == "powerpoint") {
            foreach (string r in progRoots) {
                extra.Add(Path.Combine(r, "Microsoft Office", "root", "Office16", exeName));
                extra.Add(Path.Combine(r, "Microsoft Office", "Office16", exeName));
            }
        }
        foreach (var path in extra) {
            if (File.Exists(path)) return path;
        }
        return null;
    }
    public static bool TryLaunchWhitelistApp(string appKey, out string resolvedTarget) {
        resolvedTarget = null;
        string[] spec;
        if (appKey == null || !WhitelistAppSpecs.TryGetValue(appKey, out spec)) return false;
        string target = ResolveWhitelistAppPath(appKey, spec[1]);
        if (String.IsNullOrEmpty(target)) return false;
        resolvedTarget = target;
        Process.Start(new ProcessStartInfo { FileName = target, UseShellExecute = true });
        return true;
    }
    public static void ValidateAction(Dictionary<string,object> a) {
        string kind=S(a,"kind");
        if(kind=="launch_app") {
            string appKey=S(a,"app");
            if(String.IsNullOrEmpty(appKey) || !WhitelistAppSpecs.ContainsKey(appKey))
                throw new Exception("不允许自动启动非白名单应用");
            return;
        }
        if(kind=="click"||kind=="scroll"||kind=="guide_highlight"){Number(a,"x",0,1000);Number(a,"y",0,1000);}
        if(kind=="click"&&!new[]{"left","right","double"}.Contains(S(a,"button")))throw new Exception("点击类型无效");
        if(kind=="click_element") {
            Number(a,"elementId",1,120);
            if(!new[]{"left","right","double"}.Contains(S(a,"button")))throw new Exception("点击类型无效");
            if(a.ContainsKey("x")) Number(a,"x",0,1000);
            if(a.ContainsKey("y")) Number(a,"y",0,1000);
        }
        if(kind=="type_element") {
            Number(a,"elementId",1,120);
            string value=S(a,"text");
            if(value.Length<1||value.Length>3000||Regex.IsMatch(value,"javascript:|data:text/html|(?im)^\\s*(powershell|pwsh|cmd(?:\\.exe)?|bash|wscript|cscript|mshta|curl|wget)(?:\\s|$)"))throw new Exception("此输入需要你亲自操作");
            if(value.Any(c=>Char.IsControl(c)&&c!='\n'&&c!='\r'&&c!='\t'))throw new Exception("输入包含不支持的控制字符");
        }
        if(kind=="guide_highlight") {
            if(S(a,"label").Length<1||S(a,"label").Length>160)throw new Exception("引导标签无效");
            if(a.ContainsKey("w")) Number(a,"w",10,1000);
            if(a.ContainsKey("h")) Number(a,"h",10,1000);
        }
        if(kind=="batch") {
            object rawSteps;
            if(!a.TryGetValue("steps",out rawSteps) || !(rawSteps is object[]))throw new Exception("批处理步骤格式无效");
            var arr=(object[])rawSteps;
            if(arr.Length<1||arr.Length>4)throw new Exception("批处理步骤数量必须在 1 到 4 步之间");
            foreach(object item in arr) {
                var sub=AssistantForm.D(item);
                string subKind=S(sub,"kind");
                if(subKind=="batch"||subKind=="switch_window"||subKind=="guide_highlight")throw new Exception("批处理不支持嵌套或切窗步骤");
                ValidateAction(sub);
            }
            return;
        }
        if(kind=="scroll"){Number(a,"amount",1,6);if(!new[]{"up","down"}.Contains(S(a,"direction")))throw new Exception("滚动方向无效");}
        if(kind=="key"&&!Keys.ContainsKey(S(a,"key")))throw new Exception("此快捷键需要你亲自操作");
        Guid target;
        if(kind=="switch_window"&&!Guid.TryParse(S(a,"windowId"),out target))throw new Exception("窗口标识无效");
        if(kind=="type") {
            string value=S(a,"text");
            if(value.Length<1||value.Length>3000||Regex.IsMatch(value,"javascript:|data:text/html|(?im)^\\s*(powershell|pwsh|cmd(?:\\.exe)?|bash|wscript|cscript|mshta|curl|wget)(?:\\s|$)"))throw new Exception("此输入需要你亲自操作");
            if(value.Any(c=>Char.IsControl(c)&&c!='\n'&&c!='\r'&&c!='\t'))throw new Exception("输入包含不支持的控制字符");
        }
        if(!new[]{"click","click_element","scroll","key","type","type_element","wait","switch_window","guide_highlight","launch_app","batch"}.Contains(kind))throw new Exception("不支持的电脑操作");
    }
    sealed class SensitiveGuardException : Exception {
        public SensitiveGuardException(string message) : base(message) {}
    }
    static readonly HashSet<string> LiveSafeKeys = new HashSet<string>(new[]{
        "ENTER","TAB","SHIFT_TAB","ESC","BACKSPACE",
        "LEFT","RIGHT","UP","DOWN","HOME","END","PAGEUP","PAGEDOWN",
        "CTRL_A","CTRL_S","CTRL_Z"
    }, StringComparer.Ordinal);
    static readonly HashSet<string> ChatMessagingProcesses = new HashSet<string>(new[]{
        "wechat","weixin","wxwork","qq","dingtalk","feishu","lark","tim","telegram","slack","discord"
    }, StringComparer.OrdinalIgnoreCase);
    static readonly Regex DangerousLiveText = new Regex("javascript:|data:text/html|(?im)^\\s*(powershell|pwsh|cmd(?:\\.exe)?|bash|wscript|cscript|mshta|curl|wget)(?:\\s|$)", RegexOptions.CultureInvariant);
    /// <summary>校验是否为实况副驾允许直接发送的安全快捷键。</summary>
    public static bool IsLiveSafeKey(string key) {
        return !String.IsNullOrEmpty(key) && LiveSafeKeys.Contains(key) && Keys.ContainsKey(key);
    }
    /// <summary>识别即时通讯/聊天软件进程，禁止自动按回车发送消息。</summary>
    public static bool IsChatMessagingProcess(string app) {
        if (String.IsNullOrEmpty(app)) return false;
        string proc = Regex.Replace(app.Trim(), @"\.exe$", "", RegexOptions.IgnoreCase);
        return ChatMessagingProcesses.Contains(proc);
    }
    /// <summary>判断实况输入文本是否安全（长度、控制字符及脚本命令拦截）。</summary>
    public static bool IsSafeLiveText(string value) {
        if (String.IsNullOrEmpty(value) || value.Length > 3000) return false;
        if (DangerousLiveText.IsMatch(value)) return false;
        return !value.Any(c => Char.IsControl(c) && c != '\n' && c != '\r' && c != '\t');
    }
    static int LiveInt(Dictionary<string, object> a, string k, int min, int max) {
        object value;
        if (!a.TryGetValue(k, out value) || !ShellPolicy.IsFiniteNumber(value))
            throw new Exception("操作坐标或数量无效");
        int num = Convert.ToInt32(Math.Round(Convert.ToDouble(value)));
        if (num < min || num > max) throw new Exception("操作坐标或数量无效");
        return num;
    }
    static void GuardElement(AutomationElement element) {
        for(int i=0;element!=null&&i<5;i++,element=TreeWalker.ControlViewWalker.GetParent(element)) {
            if(element.Current.IsPassword)throw new SensitiveGuardException("密码输入需要你亲自处理");
            var type=element.Current.ControlType;
            if((type==ControlType.Button||type==ControlType.MenuItem||type==ControlType.Hyperlink||type==ControlType.Edit)&&Sensitive.IsMatch(element.Current.Name))throw new SensitiveGuardException("此步骤需要你亲自处理");
        }
    }
    /// <summary>检查坐标点控件是否敏感；仅忽略无障碍 COM 瞬态异常，绝不吞掉 SensitiveGuardException。</summary>
    static void GuardPointElementSafe(int x, int y) {
        AutomationElement el = null;
        try { el = AutomationElement.FromPoint(new System.Windows.Point(x, y)); }
        catch (COMException) { return; }
        catch (ElementNotAvailableException) { return; }
        if (el == null) return;
        try { GuardElement(el); }
        catch (SensitiveGuardException) { throw; }
        catch (ElementNotAvailableException) {}
        catch (COMException) {}
    }
    /// <summary>检查当前焦点控件是否敏感；仅忽略无障碍 COM 瞬态异常，绝不吞掉 SensitiveGuardException。</summary>
    static void GuardFocusedElementSafe() {
        AutomationElement el = null;
        try { el = AutomationElement.FocusedElement; }
        catch (COMException) { return; }
        catch (ElementNotAvailableException) { return; }
        if (el == null) return;
        try { GuardElement(el); }
        catch (SensitiveGuardException) { throw; }
        catch (ElementNotAvailableException) {}
        catch (COMException) {}
    }
    sealed class LiveTextCandidate {
        public string Text;
        public string NormText;
        public Rectangle Bounds;
        public int NormX;
        public int NormY;
        public bool IsInteractive;
        public bool IsEditable;
        public string Source;
    }

    sealed class LiveActionSnapshot {
        public byte[] FullGray;
        public byte[] LocalGray;
        public string WindowTitle;
        public IntPtr ForegroundHwnd;
        public string FocusSignature;
        public string FocusedValue;
        public string HitControlSummary;
    }

    /// <summary>归一化实况目标文字：去除空白及常见中英文引号/书名号/括号并转小写。</summary>
    internal static string NormalizeLiveMatchText(string text) {
        if (String.IsNullOrWhiteSpace(text)) return "";
        string cleaned = Regex.Replace(text, @"[\s""'“”‘’「」『』《》【】\[\]\(\)（）]+", "");
        return cleaned.ToLowerInvariant();
    }

    /// <summary>计算两帧灰度图超过像素差阈值的像素占比（0..100）。</summary>
    internal static double ComputeGrayDiffPercent(byte[] before, byte[] after, int pixelThreshold) {
        if (before == null || after == null || before.Length == 0 || before.Length != after.Length) return 0.0;
        int changed = 0;
        for (int i = 0; i < before.Length; i++) {
            if (Math.Abs(before[i] - after[i]) > pixelThreshold) changed++;
        }
        return changed * 100.0 / before.Length;
    }

    /// <summary>综合画面差异、局部差异、窗口标题、前台句柄、焦点变化及输入值变化判定操作是否真实生效。</summary>
    internal static bool EvaluateLiveActionEffect(string kind, double fullDiffPct, double localDiffPct, bool titleChanged, bool fgChanged, bool focusChanged, bool textValueVerified) {
        if (kind == "click") {
            return fullDiffPct >= 0.35 || localDiffPct >= 1.5 || titleChanged || fgChanged || focusChanged;
        }
        if (kind == "type") {
            return textValueVerified || fullDiffPct >= 0.15 || localDiffPct >= 0.8 || titleChanged || focusChanged;
        }
        return fullDiffPct >= 0.35 || titleChanged || fgChanged || focusChanged;
    }

    static bool IsEditableRoleName(string role) {
        if (String.IsNullOrEmpty(role)) return false;
        return String.Equals(role, "Edit", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "ComboBox", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "Document", StringComparison.OrdinalIgnoreCase);
    }

    static bool IsInteractiveRoleName(string role) {
        if (String.IsNullOrEmpty(role)) return false;
        return String.Equals(role, "Button", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "TabItem", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "MenuItem", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "Hyperlink", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "ListItem", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "CheckBox", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "RadioButton", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "TreeItem", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(role, "SplitButton", StringComparison.OrdinalIgnoreCase);
    }

    static int ClampInt(int val, int min, int max) {
        if (val < min) return min;
        if (val > max) return max;
        return val;
    }

    static int ToNormCoord(int px, int origin, int extent) {
        if (extent <= 1) return 500;
        return ClampInt((int)Math.Round((px - origin) * 1000.0 / Math.Max(1, extent - 1)), 0, 1000);
    }

    static void ResolveLiveTargetPoint(
        WindowChoice target,
        IntPtr surface,
        Rectangle rawRect,
        Rectangle visibleBounds,
        int estNx,
        int estNy,
        string targetText,
        bool preferEditable,
        out int resolvedPx,
        out int resolvedPy,
        out int resolvedNx,
        out int resolvedNy,
        out bool snapped,
        out string matchedLabel,
        out string matchSource,
        out bool targetNotFound) {
        resolvedNx = ClampInt(estNx, 0, 1000);
        resolvedNy = ClampInt(estNy, 0, 1000);
        Point estimate = LivePixel(visibleBounds,resolvedNx,resolvedNy);
        resolvedPx = estimate.X;
        resolvedPy = estimate.Y;
        snapped = false;
        matchedLabel = "";
        matchSource = "";
        targetNotFound = false;

        var uiaCandidates = new List<LiveTextCandidate>();
        try {
            string dummyControls;
            var som = SomCollector.Collect(surface, visibleBounds, 80, 350, out dummyControls);
            if (som != null) {
                for (int i = 0; i < som.Count; i++) {
                    var el = som[i];
                    if (el == null || !el.Enabled || el.ScreenBounds.Width < 4 || el.ScreenBounds.Height < 4) continue;
                    string name = el.Name ?? "";
                    if (SomCollector.IsSensitiveName(name) || Sensitive.IsMatch(name)) continue;
                    Rectangle inter = Rectangle.Intersect(el.ScreenBounds, visibleBounds);
                    if (inter.Width < 4 || inter.Height < 4 || inter.Height>Math.Max(100,visibleBounds.Height/4) ||
                        (inter.Width>visibleBounds.Width*0.65 && !IsEditableRoleName(el.Role))) continue;
                    int cx = inter.Left + inter.Width / 2;
                    int cy = inter.Top + inter.Height / 2;
                    uiaCandidates.Add(new LiveTextCandidate {
                        Text = name,
                        NormText = NormalizeLiveMatchText(name),
                        Bounds = inter,
                        NormX = ToNormCoord(cx, visibleBounds.Left, visibleBounds.Width),
                        NormY = ToNormCoord(cy, visibleBounds.Top, visibleBounds.Height),
                        IsInteractive = IsInteractiveRoleName(el.Role) || IsEditableRoleName(el.Role),
                        IsEditable = IsEditableRoleName(el.Role),
                        Source = "uia"
                    });
                }
            }
        } catch { }

        string needle = NormalizeLiveMatchText(targetText);
        if (needle.Length > 0) {
            LiveTextCandidate best = PickBestTextCandidate(uiaCandidates, needle, resolvedNx, resolvedNy, preferEditable, false);
            bool exactFound = best != null && best.NormText == needle;
            if (!exactFound) {
                try {
                    using (var visBmp = CaptureWindowVisibleBitmap(surface, rawRect, visibleBounds)) {
                        int ocrW = Math.Min(960, visibleBounds.Width);
                        double ocrScale = (double)ocrW / visibleBounds.Width;
                        int ocrH = Math.Max(100, (int)Math.Round(visibleBounds.Height * ocrScale));
                        using (var ocrBmp = new Bitmap(ocrW, ocrH)) {
                            using (var go = Graphics.FromImage(ocrBmp)) {
                                go.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                                go.DrawImage(visBmp, new Rectangle(0, 0, ocrW, ocrH));
                            }
                            List<OcrToken> tokens;
                            string ocrSummary;
                            DesktopLivePerception.EnrichFromBitmap(ocrBmp, visibleBounds, null, out tokens, out ocrSummary);
                            var ocrCandidates = new List<LiveTextCandidate>();
                            if (tokens != null) {
                                for (int i = 0; i < tokens.Count; i++) {
                                    var tk = tokens[i];
                                    if (tk == null || String.IsNullOrWhiteSpace(tk.Text)) continue;
                                    if (SomCollector.IsSensitiveName(tk.Text) || Sensitive.IsMatch(tk.Text)) continue;
                                    Rectangle inter = Rectangle.Intersect(tk.ScreenBounds, visibleBounds);
                                    if (inter.Width < 4 || inter.Height < 4) continue;
                                    int cx = inter.Left + inter.Width / 2;
                                    int cy = inter.Top + inter.Height / 2;
                                    ocrCandidates.Add(new LiveTextCandidate {
                                        Text = tk.Text,
                                        NormText = NormalizeLiveMatchText(tk.Text),
                                        Bounds = inter,
                                        NormX = ToNormCoord(cx, visibleBounds.Left, visibleBounds.Width),
                                        NormY = ToNormCoord(cy, visibleBounds.Top, visibleBounds.Height),
                                        IsInteractive = true,
                                        IsEditable = false,
                                        Source = "ocr"
                                    });
                                }
                            }
                            var combined = new List<LiveTextCandidate>(uiaCandidates);
                            combined.AddRange(ocrCandidates);
                            LiveTextCandidate ocrBest = PickBestTextCandidate(combined, needle, resolvedNx, resolvedNy, preferEditable, false);
                            best = ocrBest;
                        }
                    }
                } catch { }
            }
            if (best != null) {
                resolvedPx = ClampInt(best.Bounds.Left + best.Bounds.Width / 2, visibleBounds.Left + 1, visibleBounds.Right - 2);
                resolvedPy = ClampInt(best.Bounds.Top + best.Bounds.Height / 2, visibleBounds.Top + 1, visibleBounds.Bottom - 2);
                resolvedNx = ToNormCoord(resolvedPx, visibleBounds.Left, visibleBounds.Width);
                resolvedNy = ToNormCoord(resolvedPy, visibleBounds.Top, visibleBounds.Height);
                snapped = true;
                matchedLabel = best.Text;
                matchSource = best.Source;
                return;
            }
            targetNotFound = true;
            return;
        }

        // Do not pull an unlabeled point to a nearby button or the middle of
        // a full-page Document. These guesses displace already-correct clicks.
    }

    static LiveTextCandidate PickBestTextCandidate(List<LiveTextCandidate> list, string needle, int estNx, int estNy, bool preferEditable, bool exactOnly) {
        if (list == null || String.IsNullOrEmpty(needle)) return null;
        LiveTextCandidate best=null;
        double bestScore=Double.MaxValue;
        bool ambiguous=false;
        foreach(var c in list) {
            if (String.IsNullOrEmpty(c.NormText) || (preferEditable && c.Source=="uia" && !c.IsEditable)) continue;
            bool exact=c.NormText==needle;
            if(!exact && (exactOnly || needle.Length<2 || !c.NormText.Contains(needle) || c.NormText.Length>needle.Length+8)) continue;
            double distance=Math.Sqrt(Math.Pow(c.NormX-estNx,2)+Math.Pow(c.NormY-estNy,2));
            if(distance>(exact?115:52)) continue;
            double score=distance+(exact?0:35)+(c.Source=="uia"?0:4);
            if(best==null || score<bestScore-12) {
                best=c; bestScore=score; ambiguous=false;
            } else if(Math.Abs(score-bestScore)<=12) {
                // OCR and UIA often refer to the same text within one button.
                if(!best.Bounds.IntersectsWith(c.Bounds)) ambiguous=true;
                else if(score<bestScore) { best=c; bestScore=score; }
            }
        }
        return ambiguous?null:best;
    }

    static byte[] SampleGrayArray(Bitmap source, Rectangle crop, int tw, int th) {
        Rectangle safe = Rectangle.Intersect(crop, new Rectangle(0, 0, source.Width, source.Height));
        if (safe.Width < 1 || safe.Height < 1) return new byte[tw * th];
        using (var small = new Bitmap(tw, th)) {
            using (var g = Graphics.FromImage(small)) {
                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                g.DrawImage(source, new Rectangle(0, 0, tw, th), safe, GraphicsUnit.Pixel);
            }
            byte[] buf = new byte[tw * th];
            int idx = 0;
            for (int y = 0; y < th; y++) {
                for (int x = 0; x < tw; x++) {
                    Color c = small.GetPixel(x, y);
                    buf[idx++] = (byte)((c.R * 299 + c.G * 587 + c.B * 114) / 1000);
                }
            }
            return buf;
        }
    }

    static string ReadSafeFocusedSignature(out string focusedValue) {
        focusedValue = "";
        try {
            var el = AutomationElement.FocusedElement;
            if (el == null) return "";
            var cur = el.Current;
            string role = cur.ControlType != null ? cur.ControlType.ProgrammaticName.Replace("ControlType.", "") : "";
            string name = Cut(cur.Name ?? "", 40);
            if (!cur.IsPassword) {
                object patternObj;
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out patternObj)) {
                    var vp = patternObj as ValuePattern;
                    if (vp != null) {
                        string v = vp.Current.Value ?? "";
                        focusedValue = v.Length > 80 ? v.Substring(0, 80) : v;
                    }
                }
            }
            return role + "|" + name;
        } catch {
            return "";
        }
    }

    static string ReadHitControlSummary(int px, int py) {
        try {
            var el = AutomationElement.FromPoint(new System.Windows.Point(px, py));
            if (el == null) return "";
            var cur = el.Current;
            string role = cur.ControlType != null ? cur.ControlType.ProgrammaticName.Replace("ControlType.", "") : "Control";
            string name = Cut((cur.Name ?? "").Trim(), 30);
            return String.IsNullOrEmpty(name) ? role : role + ": " + name;
        } catch {
            return "";
        }
    }

    static LiveActionSnapshot CaptureLiveActionSnapshot(WindowChoice target, int px, int py, bool includeHitControl) {
        var snap = new LiveActionSnapshot {
            WindowTitle = Title(target.Handle),
            ForegroundHwnd = GetForegroundWindow(),
            FocusSignature = "",
            FocusedValue = "",
            HitControlSummary = includeHitControl ? ReadHitControlSummary(px, py) : ""
        };
        string fval;
        snap.FocusSignature = ReadSafeFocusedSignature(out fval);
        snap.FocusedValue = fval;
        try {
            IntPtr surface;
            Rectangle rawRect, visibleBounds;
            if (ResolveVisibleWindowSurface(target, out surface, out rawRect, out visibleBounds)) {
                using (var bmp = CaptureWindowVisibleBitmap(surface, rawRect, visibleBounds)) {
                    snap.FullGray = SampleGrayArray(bmp, new Rectangle(0, 0, bmp.Width, bmp.Height), 64, 36);
                    int lx = px - visibleBounds.Left - 80;
                    int ly = py - visibleBounds.Top - 80;
                    snap.LocalGray = SampleGrayArray(bmp, new Rectangle(lx, ly, 160, 160), 24, 24);
                }
            }
        } catch { }
        return snap;
    }

    static async Task EnsureLiveTargetForegroundOnceAsync(WindowChoice target, Action check) {
        if (IsForeground(target)) return;
        if (IsIconic(target.Handle)) ShowWindowAsync(target.Handle, 9);
        SetForegroundWindow(target.Handle);
        await Task.Delay(150);
        check();
        ValidateWindow(target, false);
    }

    static void ValidateLiveStreamWindowConsistency(WindowChoice target) {
        IntPtr prevHwnd;
        long prevAt;
        lock (LiveFrameLock) {
            prevHwnd = lastStreamedHandle;
            prevAt = lastStreamedAtMs;
        }
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (prevHwnd != IntPtr.Zero && nowMs - prevAt <= 5000 && prevHwnd != target.Handle) {
            if (IsWindow(prevHwnd) && IsWindowVisible(prevHwnd) && !IsIconic(prevHwnd)) {
                throw new InvalidOperationException("当前活动窗口已切换为「" + (String.IsNullOrEmpty(target.Title) ? target.App : target.Title) + "」，与刚才观察的画面不一致，请等待最新画面刷新后再操作。");
            }
        }
    }

    /// <summary>在严格保留安全守卫、防遮挡、OCR/UIA 精准吸附、聊天禁回车及操作前后物理效果核验的前提下，直接执行实况副驾单步操作。</summary>
    public static async Task<Dictionary<string, object>> ExecuteLiveDirectActionAsync(IntPtr own, Dictionary<string, object> payload, Action check) {
        check();
        CheckInputDesktop("实况操作");
        WindowChoice target = LiveTargetWindow(own);
        if (target == null) {
            throw new InvalidOperationException("当前没有可操作的目标外部窗口，请先打开或切到需要操作的软件。");
        }
        ValidateWindow(target, false);
        ValidateLiveStreamWindowConsistency(target);
        string kind = S(payload, "kind");
        string description = S(payload, "description");
        string targetText = payload.ContainsKey("targetText") ? S(payload, "targetText").Trim() : "";

        IntPtr surface;
        Rectangle rawRect, visibleBounds;
        if (!ResolveVisibleWindowSurface(target, out surface, out rawRect, out visibleBounds)) {
            throw new InvalidOperationException("目标窗口尺寸过小或不可用，无法执行实况操作。");
        }

        string frameId = S(payload,"frameId");
        VerifyLiveGeometry(frameId,target,surface,rawRect,visibleBounds);
        if (kind == "click" || kind == "scroll") {
            int estNx = LiveInt(payload, "x", 0, 1000);
            int estNy = LiveInt(payload, "y", 0, 1000);
            string button = payload.ContainsKey("button") ? S(payload, "button") : "left";
            string direction = payload.ContainsKey("direction") ? S(payload, "direction") : "down";
            int amount = payload.ContainsKey("amount") ? LiveInt(payload, "amount", 1, 6) : 3;
            if (kind == "click" && button != "left" && button != "right" && button != "double")
                throw new InvalidOperationException("点击类型无效。");
            if (kind == "scroll" && direction != "up" && direction != "down")
                throw new InvalidOperationException("滚动方向无效。");

            int px, py, resolvedNx, resolvedNy;
            bool snapped = false, targetNotFound = false;
            string matchedLabel = "", matchSource = "";
            if (kind == "click") {
                ResolveLiveTargetPoint(target, surface, rawRect, visibleBounds, estNx, estNy, targetText, false, out px, out py, out resolvedNx, out resolvedNy, out snapped, out matchedLabel, out matchSource, out targetNotFound);
                if (targetNotFound) {
                    return new Dictionary<string, object> {
                        { "executed", false },
                        { "actionSent", false },
                        { "effectVerified", false },
                        { "targetNotFound", true },
                        { "likelyMissed", true },
                        { "kind", "click" },
                        { "app", target.App ?? "" },
                        { "windowTitle", Title(target.Handle) },
                        { "note", "当前窗口画面中未找到「" + targetText + "」，未执行点击，请核对最新画面内容。" }
                    };
                }
            } else {
                resolvedNx = estNx;
                resolvedNy = estNy;
                Point p = LivePixel(visibleBounds,estNx,estNy); px=p.X; py=p.Y;
            }

            if (!IsForeground(target) || !MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(px, py)), 2), target)) {
                await EnsureLiveTargetForegroundOnceAsync(target, check);
                if (!ResolveVisibleWindowSurface(target, out surface, out rawRect, out visibleBounds)) {
                    throw new InvalidOperationException("目标窗口尺寸异常，无法完成操作。");
                }
                VerifyLiveGeometry(frameId,target,surface,rawRect,visibleBounds);
                Point p = LivePixel(visibleBounds,resolvedNx,resolvedNy); px=p.X; py=p.Y;
                if (!MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(px, py)), 2), target)) {
                    throw new InvalidOperationException("目标位置被其他窗口遮挡，未能完成操作，请先切到目标软件窗口。");
                }
            }

            GuardPointElementSafe(px, py);
            check();
            LiveActionSnapshot beforeSnap = CaptureLiveActionSnapshot(target, px, py, kind == "click");
            string visualEffect = kind == "scroll" ? "scroll" : button;
            DesktopGuideOverlay.ShowCursorTarget(new Point(px, py), visualEffect, description);
            await MoveCursorSmoothlyAsync(px, py, check);
            check();
            if (!MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(px, py)), 2), target)) {
                throw new InvalidOperationException("目标位置在操作前被其他窗口遮挡，已取消操作。");
            }
            var screen = VerifyLiveLanding(target,surface,rawRect,visibleBounds,px,py);
            var move = new INPUT { type = 0, data = new UNION { mouse = new MOUSE { dx = AbsolutePixel(px, screen.Left, screen.Width), dy = AbsolutePixel(py, screen.Top, screen.Height), flags = 0xC001 } } };
            DesktopGuideOverlay.ShowClickRipple(new Point(px, py), visualEffect, description);
            if (kind == "scroll") {
                Send(move, Mouse(0x0800, unchecked((uint)((direction == "up" ? 120 : -120) * amount))));
            } else {
                bool right = button == "right";
                Send(move, Mouse(right ? 0x0008u : 0x0002u), Mouse(right ? 0x0010u : 0x0004u));
                if (button == "double") {
                    await Task.Delay(80);
                    check();
                    if (!MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(px, py)), 2), target)) {
                        throw new InvalidOperationException("已发送第一次单击，但窗口随后被遮挡，请核对结果。");
                    }
                    VerifyLiveLanding(target,surface,rawRect,visibleBounds,px,py);
                    Send(move, Mouse(0x0002u), Mouse(0x0004u));
                }
                lock (LiveFrameLock) {
                    lastClickHandle = target.Handle;
                    lastClickNormX = resolvedNx;
                    lastClickNormY = resolvedNy;
                    lastClickAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                }
            }
            await Task.Delay(kind == "click" ? 300 : 220);
            check();
            LiveActionSnapshot afterSnap = CaptureLiveActionSnapshot(target, px, py, false);
            double fullDiffPct = ComputeGrayDiffPercent(beforeSnap.FullGray, afterSnap.FullGray, 12);
            double localDiffPct = ComputeGrayDiffPercent(beforeSnap.LocalGray, afterSnap.LocalGray, 12);
            bool titleChanged = !String.Equals(beforeSnap.WindowTitle, afterSnap.WindowTitle, StringComparison.Ordinal);
            bool fgChanged = beforeSnap.ForegroundHwnd != afterSnap.ForegroundHwnd;
            bool focusChanged = !String.Equals(beforeSnap.FocusSignature, afterSnap.FocusSignature, StringComparison.Ordinal);
            bool effectVerified = EvaluateLiveActionEffect(kind, fullDiffPct, localDiffPct, titleChanged, fgChanged, focusChanged, false);
            string missNote = kind == "click"
                ? "已发送点击但窗口画面、标题和焦点均无变化，很可能点偏到空白区域（命中：" + (String.IsNullOrEmpty(beforeSnap.HitControlSummary) ? "未知区域" : beforeSnap.HitControlSummary) + "），严禁汇报已完成！"
                : "已发送滚动但画面无变化，可能已到达顶部/底部或未命中可滚动区域，请如实告知用户！";
            return new Dictionary<string, object> {
                { "executed", effectVerified },
                { "actionSent", true },
                { "effectVerified", effectVerified },
                { "likelyMissed", !effectVerified },
                { "kind", kind },
                { "app", target.App ?? "" },
                { "windowTitle", afterSnap.WindowTitle },
                { "verifiedForeground", IsForeground(target) },
                { "x", resolvedNx },
                { "y", resolvedNy },
                { "snapped", snapped },
                { "matchedLabel", matchedLabel },
                { "matchSource", matchSource },
                { "hitControl", beforeSnap.HitControlSummary },
                { "visualDiffPercent", Math.Round(fullDiffPct, 2) },
                { "localDiffPercent", Math.Round(localDiffPct, 2) },
                { "windowTitleChanged", titleChanged },
                { "foregroundChanged", fgChanged },
                { "focusChanged", focusChanged },
                { "note", effectVerified ? "" : missNote }
            };
        }

        if (kind == "type") {
            string text = S(payload, "text");
            if (!IsSafeLiveText(text)) {
                throw new InvalidOperationException("此输入内容包含风险命令或不支持的字符，需要你亲自操作。");
            }
            bool hasX = payload.ContainsKey("x");
            bool hasY = payload.ContainsKey("y");
            if (hasX != hasY) {
                throw new InvalidOperationException("输入坐标 x 和 y 必须同时提供。");
            }
            int px = visibleBounds.Left + visibleBounds.Width / 2;
            int py = visibleBounds.Top + visibleBounds.Height / 2;
            int resolvedNx = 500, resolvedNy = 500;
            bool snapped = false;
            string matchedLabel = "", matchSource = "";
            bool hasFocusPoint = (hasX && hasY) || targetText.Length > 0;
            if (hasFocusPoint) {
                int estNx = hasX ? LiveInt(payload, "x", 0, 1000) : 500;
                int estNy = hasY ? LiveInt(payload, "y", 0, 1000) : 500;
                bool ignoredNotFound;
                ResolveLiveTargetPoint(target, surface, rawRect, visibleBounds, estNx, estNy, targetText, true, out px, out py, out resolvedNx, out resolvedNy, out snapped, out matchedLabel, out matchSource, out ignoredNotFound);
                if (ignoredNotFound || (!hasX && !snapped)) {
                    return new Dictionary<string,object>{{"executed",false},{"actionSent",false},{"kind","type"},{"targetNotFound",true},{"note","未能核实输入框，请按新画面定位。"}};
                }
            }
            LiveActionSnapshot beforeSnap = CaptureLiveActionSnapshot(target, px, py, hasFocusPoint);
            if (hasFocusPoint) {
                if (!IsForeground(target) || !MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(px, py)), 2), target)) {
                    await EnsureLiveTargetForegroundOnceAsync(target, check);
                    if (!ResolveVisibleWindowSurface(target, out surface, out rawRect, out visibleBounds)) {
                        throw new InvalidOperationException("目标窗口尺寸异常，未能聚焦输入框。");
                    }
                    VerifyLiveGeometry(frameId,target,surface,rawRect,visibleBounds);
                    Point p = LivePixel(visibleBounds,resolvedNx,resolvedNy); px=p.X; py=p.Y;
                    if (!MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(px, py)), 2), target)) {
                        throw new InvalidOperationException("输入框被其他窗口遮挡，未能聚焦输入。");
                    }
                }
                GuardPointElementSafe(px, py);
                check();
                DesktopGuideOverlay.ShowCursorTarget(new Point(px, py), "left", description);
                await MoveCursorSmoothlyAsync(px, py, check);
                check();
                if (!MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(px, py)), 2), target)) {
                    throw new InvalidOperationException("输入框被其他窗口遮挡，未能聚焦输入。");
                }
                var screen = VerifyLiveLanding(target,surface,rawRect,visibleBounds,px,py);
                var move = new INPUT { type = 0, data = new UNION { mouse = new MOUSE { dx = AbsolutePixel(px, screen.Left, screen.Width), dy = AbsolutePixel(py, screen.Top, screen.Height), flags = 0xC001 } } };
                DesktopGuideOverlay.ShowClickRipple(new Point(px, py), "left", description);
                Send(move, Mouse(0x0002u), Mouse(0x0004u));
                lock (LiveFrameLock) {
                    lastClickHandle = target.Handle;
                    lastClickNormX = resolvedNx;
                    lastClickNormY = resolvedNy;
                    lastClickAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                }
                await Task.Delay(100);
                check();
            } else {
                await EnsureLiveTargetForegroundOnceAsync(target, check);
                if (!IsForeground(target)) {
                    throw new InvalidOperationException("目标窗口未能切换到前台，未发送文字，请先点击目标窗口。");
                }
            }
            ValidateWindow(target, true);
            GuardFocusedElementSafe();
            check();
            for (int offset = 0; offset < text.Length;) {
                check();
                ValidateWindow(target, true);
                GuardFocusedElementSafe();
                int count = UnicodeChunkLength(text, offset);
                var inputs = new INPUT[count * 2];
                for (int j = 0; j < count; j++) {
                    char ch = text[offset + j];
                    inputs[j * 2] = new INPUT { type = 1, data = new UNION { key = new KEY { scan = ch, flags = 4 } } };
                    inputs[j * 2 + 1] = new INPUT { type = 1, data = new UNION { key = new KEY { scan = ch, flags = 6 } } };
                }
                check();
                Send(inputs);
                offset += count;
                await Task.Delay(2);
            }
            bool pressEnter = payload.ContainsKey("pressEnter") && payload["pressEnter"] is bool && (bool)payload["pressEnter"];
            bool isChat = IsChatMessagingProcess(target.App);
            bool enterBlockedForChat = false;
            bool enterSent = false;
            if (pressEnter) {
                if (isChat) {
                    enterBlockedForChat = true;
                } else {
                    await Task.Delay(40);
                    check();
                    ValidateWindow(target, true);
                    SendChord(Keys["ENTER"]);
                    enterSent = true;
                }
            }
            await Task.Delay(220);
            check();
            LiveActionSnapshot afterSnap = CaptureLiveActionSnapshot(target, px, py, false);
            string probePrefix = text.Length > 10 ? text.Substring(0, 10) : text;
            bool textValueVerified = !String.Equals(beforeSnap.FocusedValue, afterSnap.FocusedValue, StringComparison.Ordinal) &&
                (afterSnap.FocusedValue.Length > beforeSnap.FocusedValue.Length || afterSnap.FocusedValue.IndexOf(probePrefix, StringComparison.Ordinal) >= 0);
            double fullDiffPct = ComputeGrayDiffPercent(beforeSnap.FullGray, afterSnap.FullGray, 12);
            double localDiffPct = ComputeGrayDiffPercent(beforeSnap.LocalGray, afterSnap.LocalGray, 12);
            bool titleChanged = !String.Equals(beforeSnap.WindowTitle, afterSnap.WindowTitle, StringComparison.Ordinal);
            bool focusChanged = !String.Equals(beforeSnap.FocusSignature, afterSnap.FocusSignature, StringComparison.Ordinal);
            bool effectVerified = EvaluateLiveActionEffect("type", fullDiffPct, localDiffPct, titleChanged, false, focusChanged, textValueVerified);
            string note = "";
            if (!effectVerified) {
                note = "已发送文字输入但输入框值、画面和焦点均无变化，很可能未聚焦到输入框，严禁汇报已完成！";
            } else if (enterBlockedForChat) {
                note = "文字已输入，但聊天软件禁止自动按回车发送，请亲自确认发送。";
            }
            return new Dictionary<string, object> {
                { "executed", effectVerified },
                { "actionSent", true },
                { "effectVerified", effectVerified },
                { "likelyMissed", !effectVerified },
                { "textValueVerified", textValueVerified },
                { "kind", "type" },
                { "app", target.App ?? "" },
                { "windowTitle", afterSnap.WindowTitle },
                { "verifiedForeground", IsForeground(target) },
                { "x", resolvedNx },
                { "y", resolvedNy },
                { "snapped", snapped },
                { "matchedLabel", matchedLabel },
                { "matchSource", matchSource },
                { "hitControl", beforeSnap.HitControlSummary },
                { "charCount", text.Length },
                { "enterSent", enterSent },
                { "enterBlockedForChat", enterBlockedForChat },
                { "visualDiffPercent", Math.Round(fullDiffPct, 2) },
                { "localDiffPercent", Math.Round(localDiffPct, 2) },
                { "note", note }
            };
        }

        if (kind == "key") {
            string key = S(payload, "key");
            if (!IsLiveSafeKey(key)) {
                throw new InvalidOperationException("此快捷键不在实况副驾安全白名单内，需要你亲自操作。");
            }
            if (key == "ENTER" && IsChatMessagingProcess(target.App)) {
                throw new InvalidOperationException("聊天软件禁止自动按回车发送消息，请亲自按回车确认发送。");
            }
            await EnsureLiveTargetForegroundOnceAsync(target, check);
            ValidateWindow(target, true);
            GuardFocusedElementSafe();
            check();
            int cx = visibleBounds.Left + visibleBounds.Width / 2;
            int cy = visibleBounds.Top + visibleBounds.Height / 2;
            LiveActionSnapshot beforeSnap = CaptureLiveActionSnapshot(target, cx, cy, false);
            SendChord(Keys[key]);
            await Task.Delay(240);
            check();
            LiveActionSnapshot afterSnap = CaptureLiveActionSnapshot(target, cx, cy, false);
            double fullDiffPct = ComputeGrayDiffPercent(beforeSnap.FullGray, afterSnap.FullGray, 12);
            bool titleChanged = !String.Equals(beforeSnap.WindowTitle, afterSnap.WindowTitle, StringComparison.Ordinal);
            bool fgChanged = beforeSnap.ForegroundHwnd != afterSnap.ForegroundHwnd;
            bool focusChanged = !String.Equals(beforeSnap.FocusSignature, afterSnap.FocusSignature, StringComparison.Ordinal);
            bool effectVerified = EvaluateLiveActionEffect("key", fullDiffPct, 0.0, titleChanged, fgChanged, focusChanged, false);
            return new Dictionary<string, object> {
                { "executed", effectVerified },
                { "actionSent", true },
                { "effectVerified", effectVerified },
                { "likelyMissed", !effectVerified },
                { "kind", "key" },
                { "key", key },
                { "app", target.App ?? "" },
                { "windowTitle", afterSnap.WindowTitle },
                { "verifiedForeground", IsForeground(target) },
                { "visualDiffPercent", Math.Round(fullDiffPct, 2) },
                { "note", effectVerified ? "" : "已发送快捷键「" + key + "」但窗口画面和焦点均无变化，请核对是否生效！" }
            };
        }
        throw new InvalidOperationException("不支持的实况直接操作类型。");
    }
    static void Send(params INPUT[] input) { if(SendInput((uint)input.Length,input,Marshal.SizeOf(typeof(INPUT)))!=input.Length)throw new Exception("应用拒绝输入，请检查窗口权限并自行操作；不要提升助手权限"); }
    static INPUT K(ushort key,uint flags) { return new INPUT{type=1,data=new UNION{key=new KEY{vk=key,flags=flags}}}; }
    static INPUT Mouse(uint flags,uint data=0) { return new INPUT{type=0,data=new UNION{mouse=new MOUSE{flags=flags,mouseData=data}}}; }
    static int UnicodeChunkLength(string value,int offset) {
        int count=Math.Min(8,value.Length-offset);
        if(offset+count<value.Length && Char.IsHighSurrogate(value[offset+count-1]) &&
            Char.IsLowSurrogate(value[offset+count]))count--;
        return count;
    }
    static void SendChord(ushort[] keys) {
        var inputs=new List<INPUT>();
        foreach(var key in keys)inputs.Add(K(key,0));
        foreach(var key in keys.Reverse())inputs.Add(K(key,2));
        Send(inputs.ToArray());
    }
    public static Rectangle ResolveNormalizedRect(Rectangle bounds, int cx, int cy, int nw, int nh) {
        Point center=LivePixel(bounds,cx,cy);
        int px=center.X, py=center.Y;
        int pw = Math.Max(28, (int)Math.Round(nw * bounds.Width / 1000.0));
        int ph = Math.Max(24, (int)Math.Round(nh * bounds.Height / 1000.0));
        return new Rectangle(px - pw / 2, py - ph / 2, pw, ph);
    }
    static SomElementSnapshot FindSomElement(Shot shot, int elementId) {
        if (shot == null || shot.SomElements == null) return null;
        return shot.SomElements.FirstOrDefault(el => el.Id == elementId);
    }
    /// <summary>生成带 Ease-Out 缓动与轻微自然弧度的鼠标平滑移动轨迹。</summary>
    internal static List<Point> BuildSmoothCursorPath(Point start, Point end) {
        var path = new List<Point>();
        double dx = end.X - start.X;
        double dy = end.Y - start.Y;
        double dist = Math.Sqrt(dx * dx + dy * dy);
        if (dist < 12.0) {
            path.Add(end);
            return path;
        }
        int steps = Math.Max(7, Math.Min(14, 6 + (int)Math.Round(dist / 100.0)));
        double arc = Math.Min(16.0, dist * 0.035);
        double nx = -dy / dist;
        double ny = dx / dist;
        for (int i = 1; i <= steps; i++) {
            if (i == steps) {
                path.Add(end);
                break;
            }
            double t = (double)i / steps;
            double ease = 1.0 - Math.Pow(1.0 - t, 3);
            double bend = arc * Math.Sin(Math.PI * t);
            int px = (int)Math.Round(start.X + dx * ease + nx * bend);
            int py = (int)Math.Round(start.Y + dy * ease + ny * bend);
            path.Add(new Point(px, py));
        }
        return path;
    }
    /// <summary>按平滑轨迹实时移动物理光标（纯注入移动，不触发用户急停钩子）。</summary>
    static async Task MoveCursorSmoothlyAsync(int targetX, int targetY, Action check) {
        Point start;
        Rectangle screen;
        using(new PhysicalCoordinates()) {
            start=Cursor.Position;
            screen=SystemInformation.VirtualScreen;
        }
        var path = BuildSmoothCursorPath(start, new Point(targetX, targetY));
        for (int i = 0; i < path.Count; i++) {
            check();
            Point pt = path[i];
            Send(new INPUT {
                type = 0,
                data = new UNION {
                    mouse = new MOUSE {
                        dx = AbsolutePixel(pt.X, screen.Left, screen.Width),
                        dy = AbsolutePixel(pt.Y, screen.Top, screen.Height),
                        flags = 0xC001
                    }
                }
            });
            if (i + 1 < path.Count) await Task.Delay(13);
        }
    }
    public static async Task Execute(WindowChoice w,Shot shot,Dictionary<string,object> a,Action check,BrowserWindow localBrowser=null,ExplorerCopy copy=null,Action verifyTask=null,bool wecom=false,string wecomInput="",string executionMode="drive") {
        ValidateAction(a); check();
        if (String.IsNullOrEmpty(executionMode)) executionMode = "drive";
        string kind=S(a,"kind");
        if (kind == "batch") {
            var arr = (object[])a["steps"];
            for (int idx = 0; idx < arr.Length; idx++) {
                check();
                var sub = AssistantForm.D(arr[idx]);
                await Execute(w, shot, sub, check, localBrowser, copy, verifyTask, wecom, wecomInput, executionMode);
                if (idx + 1 < arr.Length) await Task.Delay(70);
            }
            return;
        }
        RECT liveRect;
        if (!GetWindowRect(w.Handle, out liveRect)) throw new InputNotSent("无法读取目标窗口位置，请核对后继续。");
        Rectangle liveInputBounds = ResolveLiveInputBounds(shot.Rect, shot.InputBounds, liveRect, localBrowser != null ? (Rectangle?)localBrowser.ContentBounds() : null);
        if (kind == "guide_highlight") {
            int elId = a.ContainsKey("elementId") ? Number(a, "elementId", 1, 120) : 0;
            var matched = elId > 0 ? FindSomElement(shot, elId) : null;
            Rectangle box = matched != null ? ResolveLiveElementBounds(matched, shot.Rect, shot.InputBounds, liveInputBounds) : Rectangle.Empty;
            if (box.Width < 8 || box.Height < 8) {
                int gx = Number(a, "x", 0, 1000);
                int gy = Number(a, "y", 0, 1000);
                int gw = a.ContainsKey("w") ? Number(a, "w", 10, 1000) : 72;
                int gh = a.ContainsKey("h") ? Number(a, "h", 10, 1000) : 48;
                box = ResolveNormalizedRect(liveInputBounds, gx, gy, gw, gh);
            }
            string badge = elId > 0 ? ("#" + elId) : "指引";
            DesktopGuideOverlay.ShowHighlight(box, badge, S(a, "label"), S(a, "stepHint"), executionMode == "dry_run" ? "dry_run" : "guide", 15000);
            return;
        }
        if (executionMode == "dry_run" || executionMode == "guide") {
            if (kind == "wait") { await Task.Delay(800); return; }
            string previewLabel = S(a, "description");
            if (String.IsNullOrEmpty(previewLabel)) previewLabel = "预演目标位置";
            string tone = executionMode == "dry_run" ? "dry_run" : "guide";
            int hideMs = executionMode == "dry_run" ? 2600 : 12000;
            if (kind == "click_element" || kind == "type_element") {
                var matched = FindSomElement(shot, Number(a, "elementId", 1, 120));
                if (matched != null) {
                    Rectangle liveBox = ResolveLiveElementBounds(matched, shot.Rect, shot.InputBounds, liveInputBounds);
                    DesktopGuideOverlay.ShowHighlight(liveBox, "#" + matched.Id, previewLabel, executionMode == "dry_run" ? "预演模式：不会触发真实键鼠输入" : "引导模式：请按高亮框手动操作", tone, hideMs);
                    return;
                }
            }
            if (kind == "click" || kind == "scroll") {
                var box = ResolveNormalizedRect(liveInputBounds, Number(a, "x", 0, 1000), Number(a, "y", 0, 1000), 64, 42);
                DesktopGuideOverlay.ShowHighlight(box, executionMode == "dry_run" ? "预演" : "指引", previewLabel, executionMode == "dry_run" ? "预演模式：不会触发真实键鼠输入" : "引导模式：请按高亮框手动操作", tone, hideMs);
                return;
            }
            DesktopGuideOverlay.ShowHighlight(new Rectangle(liveInputBounds.Left + 24, liveInputBounds.Top + 24, 240, 48), executionMode == "dry_run" ? "预演" : "指引", previewLabel, "当前步骤涉及键盘输入，请按提示手动操作", tone, hideMs);
            return;
        }
        if (kind == "click_element") {
            int elId = Number(a, "elementId", 1, 120);
            string btn = S(a, "button");
            var matched = FindSomElement(shot, elId);
            if (matched != null) {
                if (executionMode == "background") {
                    if (BackgroundUiaExecutor.TryInvokeElement(matched, btn, check)) {
                        Rectangle liveBox = ResolveLiveElementBounds(matched, shot.Rect, shot.InputBounds, liveInputBounds);
                        DesktopGuideOverlay.ShowHighlight(liveBox, "#" + elId, S(a, "description"), "", "halo", 450);
                        return;
                    }
                    throw new InputNotSent("后台无鼠标模式：控件 #" + elId + " 不支持 UIA 后台触发，请切换「画圈引导」或「全自动驾驶」。");
                }
                // 全自动驾驶模式下实时追踪目标控件位置并平滑移动点击，不受窗口平移或缩放影响
                var center = ResolveLiveElementCenter(matched, shot.Rect, shot.InputBounds, liveInputBounds);
                int nx = Math.Max(0, Math.Min(1000, (int)Math.Round((center.X - liveInputBounds.Left) * 1000.0 / Math.Max(1, liveInputBounds.Width - 1))));
                int ny = Math.Max(0, Math.Min(1000, (int)Math.Round((center.Y - liveInputBounds.Top) * 1000.0 / Math.Max(1, liveInputBounds.Height - 1))));
                var driveClick = new Dictionary<string, object> { { "kind", "click" }, { "x", nx }, { "y", ny }, { "button", btn }, { "description", S(a, "description") } };
                await Execute(w, shot, driveClick, check, localBrowser, copy, verifyTask, wecom, wecomInput, "drive");
                return;
            }
            if (executionMode == "background") {
                throw new InputNotSent("后台无鼠标模式：未找到控件 #" + elId + "，请重新观察当前窗口。");
            }
            if (a.ContainsKey("x") && a.ContainsKey("y")) {
                var coordFallback = new Dictionary<string, object> { { "kind", "click" }, { "x", Number(a, "x", 0, 1000) }, { "y", Number(a, "y", 0, 1000) }, { "button", btn }, { "description", S(a, "description") } };
                await Execute(w, shot, coordFallback, check, localBrowser, copy, verifyTask, wecom, wecomInput, "drive");
                return;
            }
            throw new InputNotSent("未找到控件 #" + elId + "，请重新观察当前窗口。");
        }
        if (kind == "type_element") {
            int elId = Number(a, "elementId", 1, 120);
            string text = S(a, "text");
            bool clearFirst = a.ContainsKey("clearFirst") && Object.Equals(a["clearFirst"], true);
            bool submit = a.ContainsKey("submit") && Object.Equals(a["submit"], true);
            var matched = FindSomElement(shot, elId);
            if (matched != null) {
                if (executionMode == "background") {
                    if (BackgroundUiaExecutor.TrySetElementText(matched, text, clearFirst, check)) {
                        Rectangle liveBox = ResolveLiveElementBounds(matched, shot.Rect, shot.InputBounds, liveInputBounds);
                        DesktopGuideOverlay.ShowHighlight(liveBox, "#" + elId, S(a, "description"), "", "halo", 450);
                        return;
                    }
                    throw new InputNotSent("后台无鼠标模式：输入框 #" + elId + " 不支持 UIA 后台写入，请切换「画圈引导」或「全自动驾驶」。");
                }
                var center = ResolveLiveElementCenter(matched, shot.Rect, shot.InputBounds, liveInputBounds);
                int nx = Math.Max(0, Math.Min(1000, (int)Math.Round((center.X - liveInputBounds.Left) * 1000.0 / Math.Max(1, liveInputBounds.Width - 1))));
                int ny = Math.Max(0, Math.Min(1000, (int)Math.Round((center.Y - liveInputBounds.Top) * 1000.0 / Math.Max(1, liveInputBounds.Height - 1))));
                await Execute(w, shot, new Dictionary<string, object> { { "kind", "click" }, { "x", nx }, { "y", ny }, { "button", "left" }, { "description", "聚焦输入框" } }, check, localBrowser, copy, verifyTask, wecom, wecomInput, "drive");
                await Task.Delay(80);
                if (clearFirst) {
                    check();
                    SendChord(Keys["CTRL_A"]);
                    await Task.Delay(40);
                }
                await Execute(w, shot, new Dictionary<string, object> { { "kind", "type" }, { "text", text }, { "description", S(a, "description") } }, check, localBrowser, copy, verifyTask, wecom, wecomInput, "drive");
                if (submit) {
                    await Task.Delay(80);
                    check();
                    SendChord(Keys["ENTER"]);
                }
                return;
            }
            throw new InputNotSent("未找到输入框 #" + elId + "，请重新观察当前窗口。");
        }
        if (executionMode == "background" && kind != "wait" && kind != "switch_window") {
            throw new InputNotSent("后台无鼠标模式仅支持 UIA 控件直接触发（click_element / type_element），不移动物理鼠标。");
        }
        if(wecom)CheckWeComAction(a,shot.Popup!=null,wecomInput);
        if(shot.Popup!=null) {
            string action=S(a,"kind");
            if(action=="wait") {await Task.Delay(800);return;}
            if(localBrowser!=null || action!="click" || S(a,"button")!="left")
                throw new InputNotSent("当前标准菜单只支持单击可核验的菜单项，请重新观察。");
            int menuX=shot.InputBounds.Left+(int)Math.Round(Number(a,"x",0,1000)*(shot.InputBounds.Width-1)/1000.0);
            int menuY=shot.InputBounds.Top+(int)Math.Round(Number(a,"y",0,1000)*(shot.InputBounds.Height-1)/1000.0);
            shot.Popup.Click(w,menuX,menuY,check);
            return;
        }
        uint thread;
        if(MenuOpen(ThreadInfo(w,out thread)))throw new InputNotSent("弹出菜单已变化，请核对当前菜单后继续。");
        string fileKey=S(a,"kind")=="key"?S(a,"key"):"";
        if(fileKey=="COPY" || fileKey=="PASTE") {
            if(copy==null || localBrowser!=null || shot.FileShortcut==null)throw new InputNotSent("此快捷键只在已核对的文件复制任务中开放。");
            try {GuardElement(AutomationElement.FocusedElement);}
            catch(Exception e) {throw new InputNotSent("资源管理器文件列表的焦点或敏感控件未通过核对。"+e.Message);}
            await copy.Execute(w,fileKey,shot.FileShortcut,check,verifyTask??check);
            return;
        }
        // 已解除窗口平移/缩放即中断的刚性限制：统一以 liveInputBounds 实时追踪最新窗口矩形，
        // 仍严格保留进程身份、WindowFromPoint 防遮挡与 GuardElement 敏感控件物理拦截。
        if(kind=="switch_window") throw new Exception("切换窗口必须经过本机设备授权和目标校验");
        if(kind=="wait"){await Task.Delay(800);return;}
        if(kind=="click"||kind=="scroll") {
            int x=liveInputBounds.Left+(int)Math.Round(Number(a,"x",0,1000)*(liveInputBounds.Width-1)/1000.0);
            int y=liveInputBounds.Top+(int)Math.Round(Number(a,"y",0,1000)*(liveInputBounds.Height-1)/1000.0);
            if(localBrowser!=null)localBrowser.ValidateLocalAction(kind,S(a,"button"),x,y);
            Action checkPoint=()=>{
                if(!MatchesTargetWindow(GetAncestor(WindowFromPoint(new POINT(x,y)),2),w))throw new InputNotSent("目标位置被其他窗口遮挡，请核对后继续。");
                uint activeThread;
                if(MenuOpen(ThreadInfo(w,out activeThread)))throw new InputNotSent("弹出菜单已变化，请核对当前菜单后继续。");
            };
            checkPoint();
            var pointElement=AutomationElement.FromPoint(new System.Windows.Point(x,y));
            GuardElement(pointElement); check();
            string visualEffect = kind == "scroll" ? "scroll" : S(a, "button");
            string visualLabel = S(a, "description");
            DesktopGuideOverlay.ShowCursorTarget(new Point(x, y), visualEffect, visualLabel);
            await MoveCursorSmoothlyAsync(x, y, check);
            // Move and act in one injected batch. A harmless physical move between
            // separate calls must not redirect the click or scroll to another control.
            var screen=SystemInformation.VirtualScreen;
            var move=new INPUT{type=0,data=new UNION{mouse=new MOUSE{dx=AbsolutePixel(x,screen.Left,screen.Width),dy=AbsolutePixel(y,screen.Top,screen.Height),flags=0xC001}}};
            check();checkPoint();
            if(wecom && kind=="click")CheckWeComControl(w,AutomationElement.FromPoint(new System.Windows.Point(x,y)),"");
            DesktopGuideOverlay.ShowClickRipple(new Point(x, y), visualEffect, visualLabel);
            if(kind=="scroll")Send(move,Mouse(0x0800,unchecked((uint)((S(a,"direction")=="up"?120:-120)*Number(a,"amount",1,6)))));
            else { bool right=S(a,"button")=="right";Send(move,Mouse(right?0x0008u:0x0002u),Mouse(right?0x0010u:0x0004u));if(S(a,"button")=="double"){await Task.Delay(80);check();try{checkPoint();}catch(InputNotSent e){throw new Exception("已发送第一次单击，请核对结果。"+e.Message);}Send(move,Mouse(2),Mouse(4));} }
            return;
        }
        if(localBrowser!=null)localBrowser.ValidateLocalAction(kind,S(a,"key"),0,0);
        GuardElement(AutomationElement.FocusedElement); check();
        if(kind=="key") {
            string key=S(a,"key");
            if(copy!=null)copy.VerifyOtherAction(a,w);
            if(S(a,"key")=="CTRL_SHIFT_N") {
                if(localBrowser!=null || shot.Popup!=null || shot.ExplorerFolder==null)throw new Exception("只能在已核验的桌面文件列表中新建文件夹。");
                await CheckNewFolderShortcut(w,shot.ExplorerFolder);
                check();
                if(!ExplorerListFocused(w))throw new Exception("桌面文件列表已失去焦点，请核对后继续。");
            }
            SendChord(Keys[key]);
        } else {
            // Small Unicode batches reduce per-character UIA calls and timers.
            // Verify the same focus and pause state before every batch.
            var editTarget=AutomationElement.FocusedElement;
            if(editTarget==null)throw new InputNotSent("未找到当前输入焦点，请重新观察。");
            if(wecom)CheckWeComControl(w,editTarget,wecomInput);
            string text=S(a,"text");
            for(int offset=0;offset<text.Length;) {
                if(localBrowser!=null)localBrowser.ValidateLocalAction(kind,"",0,0);
                check();
                var focused=AutomationElement.FocusedElement;
                GuardElement(focused);
                if(focused==null || !Automation.Compare(editTarget,focused))
                    throw new Exception("输入焦点已改变，请核对已输入的文字。");
                int count=UnicodeChunkLength(text,offset);
                var inputs=new INPUT[count*2];
                for(int j=0;j<count;j++) {
                    char ch=text[offset+j];
                    inputs[j*2]=new INPUT{type=1,data=new UNION{key=new KEY{scan=ch,flags=4}}};
                    inputs[j*2+1]=new INPUT{type=1,data=new UNION{key=new KEY{scan=ch,flags=6}}};
                }
                check();
                Send(inputs);
                offset+=count;
                await Task.Delay(2);
            }
        }
    }
    // A message-only top-level window owns the global shortcut for its full
    // lifetime, independent of the embedded task panel's HWND and visibility.
    public sealed class StopKey : NativeWindow,IDisposable {
        const int Id=1;
        readonly Action stop;
        public readonly string Shortcut;
        public StopKey(Action stop) {
            this.stop=stop;
            CreateHandle(new CreateParams{Parent=new IntPtr(-3),Caption="XutiDesktopStop"});
            try { Shortcut=SelectShortcut(modifiers=>RegisterHotKey(Handle,Id,modifiers,0x58)); }
            catch { DestroyHandle();throw; }
        }
        public static string SelectShortcut(Func<uint,bool> register) {
            if(register(3))return "Ctrl+Alt+X";
            if(register(7))return "Ctrl+Alt+Shift+X";
            throw new Exception("两个停止快捷键均被占用。请释放 Ctrl+Alt+X 或 Ctrl+Alt+Shift+X，客户端将自动恢复接单。");
        }
        protected override void WndProc(ref Message message) {
            if(message.Msg==0x312 && message.WParam.ToInt32()==Id)stop();
            base.WndProc(ref message);
        }
        public void Dispose() {
            if(Handle!=IntPtr.Zero) { UnregisterHotKey(Handle,Id);DestroyHandle(); }
        }
    }
    public static bool ShouldTriggerSingleEscStop(int message,uint flags,uint vk,bool automationActive) {
        if(!automationActive)return false;
        if((flags&0x12)!=0)return false; // 排除 SendInput / 低完整性注入按键，避免误停 AI 模拟按 Esc
        return (message==0x0100||message==0x0104) && vk==0x1B;
    }
    public sealed class Hook : IDisposable {
        readonly HookProc mouseProc,keyProc;readonly IntPtr mouse,key;
        public Hook(Action<string> pause) : this(pause, null, null, null, null) {}
        public Hook(Action<string> pause, Action emergencyStop, EscDoubleTapDetector escDetector, MouseDeadbandGuard deadband) : this(pause, emergencyStop, escDetector, deadband, null) {}
        public Hook(Action<string> pause, Action emergencyStop, Func<bool> isAutomationActiveForEsc) : this(pause, emergencyStop, null, null, isAutomationActiveForEsc) {}
        Hook(Action<string> pause, Action emergencyStop, EscDoubleTapDetector escDetector, MouseDeadbandGuard deadband, Func<bool> isAutomationActiveForEsc) {
            mouseProc=(n,w,l)=>{
                if(n>=0 && pause!=null){
                    var info=(MouseHook)Marshal.PtrToStructure(l,typeof(MouseHook));
                    int msg=w.ToInt32();
                    if((info.flags&3)==0 && msg==0x0200 && deadband!=null && !SkydiveHud.ContainsScreenPoint(new Point(info.point.X, info.point.Y)) && !SkydiveHud.IsHudWindow(ForegroundWindowHandle()) && !AiAutomationBanner.ContainsScreenPoint(new Point(info.point.X, info.point.Y)) && !AiAutomationBanner.IsBannerWindow(ForegroundWindowHandle()) && deadband.CheckExceeded(info.point.X, info.point.Y)) {
                        pause("检测到你大幅移动鼠标，已交还控制权");
                    } else {
                        string reason=MouseInputReason(msg,info.flags);
                        if(reason!=null)pause(reason);
                    }
                }
                return CallNextHookEx(IntPtr.Zero,n,w,l);
            };
            keyProc=(n,w,l)=>{
                if(n>=0){
                    var info=(KeyHook)Marshal.PtrToStructure(l,typeof(KeyHook));
                    int msg=w.ToInt32();
                    if(emergencyStop!=null) {
                        if(escDetector!=null) {
                            if((info.flags&0x12)==0 && (msg==0x0100||msg==0x0104) && info.vk==0x1B && escDetector.RegisterEscDown(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())) {
                                emergencyStop();
                                return CallNextHookEx(IntPtr.Zero,n,w,l);
                            }
                        } else if(ShouldTriggerSingleEscStop(msg,info.flags,info.vk,isAutomationActiveForEsc==null || isAutomationActiveForEsc())) {
                            emergencyStop();
                            return CallNextHookEx(IntPtr.Zero,n,w,l);
                        }
                    }
                    if(pause!=null) {
                        string reason=KeyInputReason(msg,info.flags);
                        if(reason!=null)pause(reason);
                    }
                }
                return CallNextHookEx(IntPtr.Zero,n,w,l);
            };
            mouse=SetWindowsHookEx(14,mouseProc,GetModuleHandle(null),0);key=SetWindowsHookEx(13,keyProc,GetModuleHandle(null),0);
            if(mouse==IntPtr.Zero||key==IntPtr.Zero){Dispose();throw new Exception("无法启用手动操作暂停保护，请重启本机助手。");}
        }
        public void Dispose(){if(mouse!=IntPtr.Zero)UnhookWindowsHookEx(mouse);if(key!=IntPtr.Zero)UnhookWindowsHookEx(key);}
    }
    public static string MouseInputReason(int message,uint flags) {
        if((flags&3)!=0)return null; // Injected or lower-integrity injected input.
        if(message==0x0201||message==0x0204||message==0x0207||message==0x020B)return "检测到你点击鼠标";
        if(message==0x020A||message==0x020E)return "检测到你滚动鼠标";
        return null; // Movement and button release do not constitute taking over.
    }
    public static string KeyInputReason(int message,uint flags) {
        if((flags&0x12)!=0)return null;
        return message==0x0100||message==0x0104 ? "检测到你按键" : null;
    }
    static void LiveCalibrationSelfTest() {
        // No interaction with the actual desktop: deterministic physical pixel fixtures.
        foreach(int scale in new[]{100,125,150,175,200}) {
            foreach(int left in new[]{-1920,0,400}) {
                var screen=new Rectangle(-1920,-200,5760,2360);
                var raw=new Rectangle(left-8,-208,1280*scale/100+16,720*scale/100+16);
                var vis=Rectangle.Intersect(raw,screen);
                foreach(int x in new[]{0,1,100,333,500,750,999,1000}) {
                    foreach(int y in new[]{0,20,500,999,1000}) {
                        var pt=LivePixel(vis,x,y);
                        var box=ResolveNormalizedRect(vis,x,y,40,40);
                        if(pt.X!=box.Left+box.Width/2 || pt.Y!=box.Top+box.Height/2 || !vis.Contains(pt))
                            throw new Exception("Live highlight/click misalignment");
                        if(Math.Abs(pt.X-(vis.Left+(vis.Width-1)*x/1000.0))>0.501 ||
                           Math.Abs(pt.Y-(vis.Top+(vis.Height-1)*y/1000.0))>0.501)
                            throw new Exception("Live mapping error");
                        if((long)AbsolutePixel(pt.X,screen.Left,screen.Width)*screen.Width/65536+screen.Left!=pt.X ||
                           (long)AbsolutePixel(pt.Y,screen.Top,screen.Height)*screen.Height/65536+screen.Top!=pt.Y)
                            throw new Exception("Virtual desktop precision error");
                    }
                }
            }
        }
        var handle=new IntPtr(1);
        var r=new Rectangle(0,0,1200,800);
        var moved=new Rectangle(-1350,50,1200,800);
        var frame=new LiveGeometry{Handle=handle,Surface=handle,Pid=42,Raw=r,Visible=r};
        if(!frame.Fits(handle,42,handle,moved,moved) || frame.Fits(handle,42,handle,moved,new Rectangle(-1300,50,1150,800)) ||
            frame.Fits(handle,42,handle,new Rectangle(0,0,960,640),new Rectangle(0,0,960,640)) ||
            frame.Fits(handle,43,handle,r,r))throw new Exception("Stale live coordinates");
        var first=new LiveTextCandidate{NormText="保存",NormX=100,NormY=200,Bounds=new Rectangle(80,180,40,40)};
        var other=new LiveTextCandidate{NormText="保存",NormX=200,NormY=200,Bounds=new Rectangle(180,180,40,40)};
        var candidates=new List<LiveTextCandidate>{first,other};
        if(PickBestTextCandidate(candidates,"保存",102,200,false,false)!=first ||
            PickBestTextCandidate(candidates,"保存",150,200,false,false)!=null ||
            PickBestTextCandidate(new List<LiveTextCandidate>{first},"保存",900,200,false,false)!=null)
            throw new Exception("Ambiguous or remote live match");
    }

    static void ObservationSelfTest() {
        var window=new IntPtr(-101);
        using(var release=new System.Threading.ManualResetEventSlim(false)) {
            try {
                try {
                    ReadWindowWithDeadline(window,()=>{release.Wait(3000);return new Shot();},50).GetAwaiter().GetResult();
                    throw new Exception("A late capture was accepted");
                } catch(InputNotSent) {}
                try {
                    ReadWindowWithDeadline(window,()=>new Shot(),500).GetAwaiter().GetResult();
                    throw new Exception("Duplicate capture started");
                } catch(InputNotSent) {}
                ReadWindowWithDeadline(new IntPtr(-102),()=>new Shot(),2000).GetAwaiter().GetResult();
            } finally {release.Set();}
            if(!System.Threading.SpinWait.SpinUntil(()=>{lock(observingWindows)return !observingWindows.Contains(window);},2000))
                throw new Exception("Timed out observation never released its slot");
            ReadWindowWithDeadline(window,()=>new Shot(),2000).GetAwaiter().GetResult();
        }
        Console.WriteLine("Window observation timeout, isolation and recovery passed.");
    }
    public static int SelfTest() {
        try {
            WindowContinuation.EditorSelfTest();
            PopupMenu.SelfTest();
            LiveCalibrationSelfTest();
            ObservationSelfTest();
            var modifiers=new List<uint>();
            if(StopKey.SelectShortcut(m=>{modifiers.Add(m);return m==7;})!="Ctrl+Alt+Shift+X"||!modifiers.SequenceEqual(new uint[]{3,7}))throw new Exception("Occupied shortcut did not select the registered fallback");
            if(StopKey.SelectShortcut(m=>m==3)!="Ctrl+Alt+X")throw new Exception("Primary stop shortcut mismatch");
            bool blocked=false;try{StopKey.SelectShortcut(m=>false);}catch{blocked=true;}if(!blocked)throw new Exception("Executor started without a stop shortcut");
            if(!IsSystemNotepad(Path.Combine(Environment.SystemDirectory,"notepad.exe"))||IsSystemNotepad(Path.Combine(Path.GetTempPath(),"notepad.exe")))throw new Exception("Notepad identity check failed");
            if(!IsMediaNativeAction("media_play_pause")||!IsMediaNativeAction("media_next")||!IsMediaNativeAction("volume_mute")||!IsMediaNativeAction("volume_up")||!IsMediaNativeAction("volume_down")||IsMediaNativeAction("powershell"))throw new Exception("Media native action whitelist check failed");
            if(!IsLiveSafeKey("ENTER")||!IsLiveSafeKey("CTRL_A")||IsLiveSafeKey("COPY")||IsLiveSafeKey("PASTE")||IsLiveSafeKey("CTRL_SHIFT_N")||IsLiveSafeKey("WIN_R"))throw new Exception("Live safe key whitelist check failed");
            if(!IsChatMessagingProcess("WeChat")||!IsChatMessagingProcess("Weixin.exe")||!IsChatMessagingProcess("WXWork")||IsChatMessagingProcess("notepad")||IsChatMessagingProcess("chrome"))throw new Exception("Chat messaging process classification failed");
            if(NormalizeLiveMatchText(" 「搜索框」 ")!="搜索框"||NormalizeLiveMatchText("  \"OK\"  ")!="ok")throw new Exception("Live match text normalization failed");
            if(Math.Abs(ComputeGrayDiffPercent(new byte[]{10,20,30,40},new byte[]{10,20,30,40},12)-0.0)>0.001)throw new Exception("Identical gray diff must be zero");
            if(Math.Abs(ComputeGrayDiffPercent(new byte[]{0,0,0,0},new byte[]{50,0,0,0},12)-25.0)>0.001)throw new Exception("Gray diff percentage mismatch");
            if(EvaluateLiveActionEffect("click",0.1,0.5,false,false,false,false))throw new Exception("Unchanged click must not verify");
            if(!EvaluateLiveActionEffect("click",0.1,1.6,false,false,false,false)||!EvaluateLiveActionEffect("click",0.0,0.0,false,false,true,false))throw new Exception("Changed click must verify");
            if(EvaluateLiveActionEffect("type",0.05,0.2,false,false,false,false))throw new Exception("Unchanged type must not verify");
            if(!EvaluateLiveActionEffect("type",0.0,0.0,false,false,false,true))throw new Exception("Value-verified type must verify");
            if(UnicodeChunkLength("1234567\U0001F6009",0)!=7 || UnicodeChunkLength("abcdefghijk",0)!=8 || UnicodeChunkLength("abcdefghijk",8)!=3)throw new Exception("Unicode input batch split a surrogate pair or exceeded its safe limit");
            foreach(int message in new[]{0x0200,0x0202,0x0205,0x0208,0x020C})if(MouseInputReason(message,0)!=null)throw new Exception("Mouse movement/release incorrectly took over");
            foreach(int message in new[]{0x0201,0x0204,0x0207,0x020B,0x020A,0x020E}) {
                if(MouseInputReason(message,0)==null)throw new Exception("Physical mouse press/wheel was ignored");
                if(MouseInputReason(message,1)!=null||MouseInputReason(message,2)!=null)throw new Exception("Injected mouse input took over");
            }
            foreach(int message in new[]{0x0101,0x0105})if(KeyInputReason(message,0)!=null)throw new Exception("Key release incorrectly took over");
            foreach(int message in new[]{0x0100,0x0104})if(KeyInputReason(message,0)==null||KeyInputReason(message,0x10)!=null||KeyInputReason(message,2)!=null)throw new Exception("Physical/injected key classification incorrect");
            if(!ShouldTriggerSingleEscStop(0x0100,0,0x1B,true))throw new Exception("Physical Esc during active automation must trigger exit");
            if(ShouldTriggerSingleEscStop(0x0100,0,0x1B,false))throw new Exception("Physical Esc while idle must not trigger exit");
            if(ShouldTriggerSingleEscStop(0x0100,0x10,0x1B,true))throw new Exception("Injected Esc must not stop AI automation");
            if(ShouldTriggerSingleEscStop(0x0100,0,0x41,true))throw new Exception("Non-Esc key must not trigger Esc exit");
            var j=new JavaScriptSerializer();Action<string> valid=s=>ValidateAction(AssistantForm.D(j.DeserializeObject(s)));
            valid("{\"kind\":\"type\",\"text\":\"整理成三项：你好\"}");
            valid("{\"kind\":\"click\",\"x\":500,\"y\":1000,\"button\":\"left\"}");
            valid("{\"kind\":\"key\",\"key\":\"CTRL_S\"}");
            valid("{\"kind\":\"launch_app\",\"app\":\"notepad\",\"description\":\"打开记事本\"}");
            valid("{\"kind\":\"launch_app\",\"app\":\"excel\",\"description\":\"打开 Excel\"}");
            var current=new WindowChoice(); var other=new WindowChoice();
            valid("{\"kind\":\"switch_window\",\"windowId\":\""+other.Id+"\"}");
            if(ResolveTarget(new[]{current,other},other.Id,current)!=other) throw new Exception("Window target mismatch");
            foreach(string id in new[]{current.Id,Guid.NewGuid().ToString()}) {
                bool rejected=false; try{ResolveTarget(new[]{current,other},id,current);}catch{rejected=true;}
                if(!rejected) throw new Exception("Unknown/current window accepted");
            }
            foreach(string input in new[]{"{\"kind\":\"switch_window\",\"windowId\":\"123\"}","{\"kind\":\"shell\"}","{\"kind\":\"launch_app\",\"app\":\"powershell\",\"description\":\"bad\"}","{\"kind\":\"launch_app\",\"app\":\"cmd\",\"description\":\"bad\"}","{\"kind\":\"key\",\"key\":\"WIN_R\"}","{\"kind\":\"type\",\"text\":\"powershell -enc ab\"}","{\"kind\":\"click\",\"x\":-1,\"y\":0,\"button\":\"left\"}"}) {
                bool rejected=false;try{valid(input);}catch{rejected=true;}if(!rejected)throw new Exception("Unexpected accepted action");
            }
            // 平滑鼠标移动轨迹校验（短距直达、长距缓出且终点精确）
            var shortPath = BuildSmoothCursorPath(new Point(100, 100), new Point(105, 104));
            if (shortPath.Count != 1 || shortPath[0] != new Point(105, 104))
                throw new Exception("Short cursor move must jump directly to endpoint");
            var longStart = new Point(100, 100);
            var longEnd = new Point(900, 500);
            var longPath = BuildSmoothCursorPath(longStart, longEnd);
            if (longPath.Count < 7 || longPath.Count > 14 || longPath[longPath.Count - 1] != longEnd)
                throw new Exception("Long cursor path length or endpoint mismatch");
            foreach (var pt in longPath) {
                if (pt.X < 80 || pt.X > 920 || pt.Y < 80 || pt.Y > 520)
                    throw new Exception("Cursor path drifted outside expected bounds");
            }
            double firstStep = Math.Sqrt(Math.Pow(longPath[0].X - longStart.X, 2) + Math.Pow(longPath[0].Y - longStart.Y, 2));
            double lastStep = Math.Sqrt(Math.Pow(longEnd.X - longPath[longPath.Count - 2].X, 2) + Math.Pow(longEnd.Y - longPath[longPath.Count - 2].Y, 2));
            if (firstStep <= lastStep)
                throw new Exception("Cursor path must follow ease-out deceleration");

            // 动态窗口追踪边界计算自检（纯平移、缩放、子区域裁剪、浏览器跟随与极小窗口拒绝）
            var capRect = new RECT { Left = 100, Top = 100, Right = 1100, Bottom = 800 };
            var shiftedRect = new RECT { Left = 300, Top = 250, Right = 1300, Bottom = 950 };
            var shiftedBounds = ResolveLiveInputBounds(capRect, new Rectangle(100, 100, 1000, 700), shiftedRect, null);
            if (shiftedBounds != new Rectangle(300, 250, 1000, 700)) throw new Exception("Live bounds translation mismatch");
            var resizedRect = new RECT { Left = 0, Top = 0, Right = 1920, Bottom = 1080 };
            var resizedBounds = ResolveLiveInputBounds(capRect, new Rectangle(100, 100, 1000, 700), resizedRect, null);
            if (resizedBounds != new Rectangle(0, 0, 1920, 1080)) throw new Exception("Live bounds resize mismatch");
            var subShifted = ResolveLiveInputBounds(capRect, new Rectangle(200, 200, 800, 500), shiftedRect, null);
            if (subShifted != new Rectangle(400, 350, 800, 500)) throw new Exception("Live sub-bounds translation mismatch");
            var subResized = ResolveLiveInputBounds(capRect, new Rectangle(200, 200, 800, 500), resizedRect, null);
            if (subResized.Width < 100 || subResized.Height < 100 || !new Rectangle(0, 0, 1920, 1080).Contains(subResized)) throw new Exception("Live sub-bounds resize clipping mismatch");
            var browserLive = ResolveLiveInputBounds(capRect, new Rectangle(100, 100, 1000, 700), shiftedRect, new Rectangle(50, 60, 900, 600));
            if (browserLive != new Rectangle(50, 60, 900, 600)) throw new Exception("Live browser bounds follow mismatch");
            bool tinyRejected = false;
            try { ResolveLiveInputBounds(capRect, new Rectangle(100, 100, 1000, 700), new RECT { Left = 0, Top = 0, Right = 40, Bottom = 40 }, null); } catch (InputNotSent) { tinyRejected = true; }
            if (!tinyRejected) throw new Exception("Tiny minimized window must be rejected");
            var normSom = new SomElementSnapshot { Id = 1, X = 500, Y = 200, W = 100, H = 50, ScreenBounds = new Rectangle(600, 240, 100, 35) };
            var liveElBox = ResolveLiveElementBounds(normSom, capRect, new Rectangle(100, 100, 1000, 700), resizedBounds);
            if (liveElBox.Left != 960 || liveElBox.Top != 216) throw new Exception("Live element normalized fallback mismatch");

            if(Marshal.SizeOf(typeof(INPUT))!=(IntPtr.Size==8?40:28))throw new Exception("Native input layout invalid");
            Console.WriteLine("Native action validation: passed (no desktop input performed)");return 0;
        } catch(Exception e){Console.WriteLine(e.Message);return 1;}
    }
}
}
