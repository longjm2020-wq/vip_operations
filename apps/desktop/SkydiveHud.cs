// .NET Framework 4.8 / C# 5 — 小序自研实况副驾置顶悬浮胶囊
// 特性：独立 STA UI 线程、无边框暗夜圆角、不抢焦点、WDA_EXCLUDEFROMCAPTURE 对截屏隐身、
// 随时「看屏问」+ 屏幕激光指点、随时插话纠偏（steer）、模式秒切、语音播报开关、高危确认/答疑双态底栏。
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace XutiDesktop {

/// <summary>悬浮伴随条状态快照。</summary>
sealed class SkydiveHudState {
    public string TaskId = "";
    public string Status = "";
    public string ExecutionMode = "drive";
    public string Stage = "";
    public string Instruction = "";
    public int Step = 0;
    public string WindowTitle = "";
    public int SteerCount = 0;
}

/// <summary>无边框置顶小序实况副驾悬浮胶囊窗体。</summary>
sealed class SkydiveHudForm : Form {
    const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
    const int WM_NCLBUTTONDOWN = 0x00A1;
    const int HTCAPTION = 0x0002;
    const int BaseHeight = 96;
    const int AlertHeight = 140;
    const int HudWidth = 584;

    [DllImport("user32.dll")]
    static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    [DllImport("user32.dll")]
    static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);

    [DllImport("gdi32.dll")]
    static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int widthEllipse, int heightEllipse);

    [DllImport("user32.dll")]
    static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageW(IntPtr hWnd, int msg, IntPtr wParam, string lParam);

    readonly System.Windows.Forms.Timer pulseTimer;
    readonly Label stageLabel;
    readonly Label metaLabel;
    readonly Button modeButton;
    readonly Button speakButton;
    readonly Button pauseButton;
    readonly Button stopButton;
    readonly Button closeButton;
    readonly TextBox steerInput;
    readonly Button peekButton;
    readonly Button sendButton;
    readonly Button voiceButton;
    readonly Panel alertBar;
    readonly Label alertLabel;
    readonly Button alertResumeBtn;
    readonly Button alertGuideBtn;
    readonly Button alertStopBtn;
    readonly Button alertClearBtn;

    SkydiveHudState currentState = new SkydiveHudState();
    bool pulseUp = true;
    int pulseAlpha = 140;
    bool speakEnabled = false;
    string lastSpokenStage = "";
    string lastSpokenStatus = "";
    string answerBanner = "";
    bool liveActive = false;
    string livePhase = "idle";
    string liveWindowTitle = "";
    string liveCaption = "";

    Action<string> onSteer;
    Action<string> onPeekAsk;
    Action<string> onSetMode;
    Action<string> onControl;
    Action onVoice;
    Action<string> onSpeak;

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams {
        get {
            CreateParams cp = base.CreateParams;
            // WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
            cp.ExStyle |= 0x00000008 | 0x00000080 | 0x08000000;
            return cp;
        }
    }

    public SkydiveHudForm() {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        BackColor = Color.FromArgb(11, 18, 36);
        ForeColor = Color.FromArgb(241, 245, 249);
        Width = HudWidth;
        Height = BaseHeight;
        Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular);

        Rectangle area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1280, 720);
        Left = area.Left + (area.Width - HudWidth) / 2;
        Top = Math.Max(area.Top + 16, area.Bottom - BaseHeight - 28);

        stageLabel = new Label {
            Left = 34,
            Top = 10,
            Width = 252,
            Height = 20,
            AutoEllipsis = true,
            ForeColor = Color.FromArgb(248, 250, 252),
            BackColor = Color.Transparent,
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
            Text = "小序实况副驾就绪"
        };
        metaLabel = new Label {
            Left = 34,
            Top = 30,
            Width = 252,
            Height = 16,
            AutoEllipsis = true,
            ForeColor = Color.FromArgb(148, 163, 184),
            BackColor = Color.Transparent,
            Font = new Font("Microsoft YaHei UI", 8f, FontStyle.Regular),
            Text = "看屏问、插话纠偏或按 Ctrl+Shift+Space 说话"
        };

        modeButton = MakePillButton(294, 14, 54, 24, "驾驶", Color.FromArgb(30, 58, 138), Color.FromArgb(191, 219, 254));
        modeButton.Click += delegate {
            string next = SkydiveHud.NextMode(currentState.ExecutionMode);
            if (onSetMode != null) onSetMode(next);
        };

        speakButton = MakePillButton(354, 14, 50, 24, "静音", Color.FromArgb(30, 41, 59), Color.FromArgb(203, 213, 225));
        speakButton.Click += delegate {
            speakEnabled = !speakEnabled;
            speakButton.Text = speakEnabled ? "播报" : "静音";
            speakButton.BackColor = speakEnabled ? Color.FromArgb(14, 116, 144) : Color.FromArgb(30, 41, 59);
            speakButton.ForeColor = speakEnabled ? Color.White : Color.FromArgb(203, 213, 225);
        };

        pauseButton = MakePillButton(410, 14, 50, 24, "暂停", Color.FromArgb(30, 41, 59), Color.FromArgb(226, 232, 240));
        pauseButton.Click += delegate {
            string st = currentState.Status;
            string cmd = (st == "PAUSED" || st == "NEEDS_USER") ? "resume" : "pause";
            if (onControl != null) onControl(cmd);
        };

        stopButton = MakePillButton(466, 14, 72, 24, "退出 Esc", Color.FromArgb(127, 29, 29), Color.FromArgb(254, 202, 202));
        stopButton.Click += delegate {
            if (onControl != null) onControl("stop");
        };

        closeButton = MakePillButton(544, 14, 26, 24, "×", Color.FromArgb(30, 41, 59), Color.FromArgb(148, 163, 184));
        closeButton.Click += delegate {
            Hide();
        };

        steerInput = new TextBox {
            Left = 14,
            Top = 54,
            Width = 340,
            Height = 28,
            BorderStyle = BorderStyle.FixedSingle,
            BackColor = Color.FromArgb(18, 28, 52),
            ForeColor = Color.FromArgb(248, 250, 252),
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular)
        };
        steerInput.KeyDown += delegate(object sender, KeyEventArgs e) {
            if (e.KeyCode == Keys.Enter) {
                e.SuppressKeyPress = true;
                SubmitSteer();
            } else if (e.KeyCode == Keys.Escape) {
                e.SuppressKeyPress = true;
                steerInput.Text = "";
                ActiveControl = null;
            }
        };

        peekButton = MakePillButton(362, 53, 66, 28, "看屏问", Color.FromArgb(14, 116, 144), Color.White);
        peekButton.Click += delegate { SubmitPeekAsk(); };

        sendButton = MakePillButton(434, 53, 64, 28, "纠偏", Color.FromArgb(37, 99, 235), Color.White);
        sendButton.Click += delegate { SubmitSteer(); };

        voiceButton = MakePillButton(504, 53, 66, 28, "实况语音", Color.FromArgb(15, 118, 110), Color.White);
        voiceButton.Click += delegate {
            if (onVoice != null) onVoice();
        };

        alertBar = new Panel {
            Left = 12,
            Top = 90,
            Width = HudWidth - 24,
            Height = 40,
            BackColor = Color.FromArgb(69, 26, 3),
            Visible = false
        };
        alertLabel = new Label {
            Left = 10,
            Top = 4,
            Width = HudWidth - 24 - 280,
            Height = 32,
            AutoEllipsis = true,
            ForeColor = Color.FromArgb(253, 230, 138),
            BackColor = Color.Transparent,
            Font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Bold),
            Text = "需确认或人工处理"
        };
        alertResumeBtn = MakePillButton(284, 8, 100, 24, "已处理 · 继续", Color.FromArgb(180, 83, 9), Color.White);
        alertResumeBtn.Click += delegate { if (onControl != null) onControl("resume"); };
        alertGuideBtn = MakePillButton(390, 8, 96, 24, "切画圈引导", Color.FromArgb(6, 95, 70), Color.White);
        alertGuideBtn.Click += delegate { if (onSetMode != null) onSetMode("guide"); };
        alertStopBtn = MakePillButton(492, 8, 60, 24, "停止", Color.FromArgb(153, 27, 27), Color.White);
        alertStopBtn.Click += delegate { if (onControl != null) onControl("stop"); };
        alertClearBtn = MakePillButton(470, 8, 82, 24, "清除标注", Color.FromArgb(30, 64, 175), Color.White);
        alertClearBtn.Visible = false;
        alertClearBtn.Click += delegate {
            answerBanner = "";
            liveCaption = "";
            DesktopGuideOverlay.Clear();
            RefreshAlertBar();
        };

        alertBar.Controls.Add(alertLabel);
        alertBar.Controls.Add(alertResumeBtn);
        alertBar.Controls.Add(alertGuideBtn);
        alertBar.Controls.Add(alertStopBtn);
        alertBar.Controls.Add(alertClearBtn);

        Controls.Add(stageLabel);
        Controls.Add(metaLabel);
        Controls.Add(modeButton);
        Controls.Add(speakButton);
        Controls.Add(pauseButton);
        Controls.Add(stopButton);
        Controls.Add(closeButton);
        Controls.Add(steerInput);
        Controls.Add(peekButton);
        Controls.Add(sendButton);
        Controls.Add(voiceButton);
        Controls.Add(alertBar);

        MouseDown += StartDrag;
        stageLabel.MouseDown += StartDrag;
        metaLabel.MouseDown += StartDrag;

        pulseTimer = new System.Windows.Forms.Timer { Interval = 80 };
        pulseTimer.Tick += delegate {
            if (!Visible) return;
            if (pulseUp) {
                pulseAlpha += 12;
                if (pulseAlpha >= 250) { pulseAlpha = 250; pulseUp = false; }
            } else {
                pulseAlpha -= 12;
                if (pulseAlpha <= 90) { pulseAlpha = 90; pulseUp = true; }
            }
            Invalidate(new Rectangle(10, 12, 24, 24));
        };
    }

    static Button MakePillButton(int left, int top, int width, int height, string text, Color back, Color fore) {
        var btn = new Button {
            Left = left,
            Top = top,
            Width = width,
            Height = height,
            Text = text,
            FlatStyle = FlatStyle.Flat,
            BackColor = back,
            ForeColor = fore,
            Cursor = Cursors.Hand,
            TabStop = false,
            Font = new Font("Microsoft YaHei UI", 8.2f, FontStyle.Bold)
        };
        btn.FlatAppearance.BorderSize = 0;
        return btn;
    }

    void StartDrag(object sender, MouseEventArgs e) {
        if (e.Button == MouseButtons.Left) {
            ReleaseCapture();
            SendMessage(Handle, WM_NCLBUTTONDOWN, HTCAPTION, 0);
        }
    }

    void SubmitSteer() {
        string cleaned = SkydiveHud.NormalizeSteerText(steerInput.Text);
        if (cleaned.Length == 0) return;
        answerBanner = "";
        steerInput.Text = "";
        ActiveControl = null;
        if (onSteer != null) onSteer(cleaned);
    }

    void SubmitPeekAsk() {
        string cleaned = SkydiveHud.NormalizeSteerText(steerInput.Text);
        if (cleaned.Length == 0) cleaned = "看看当前屏幕，我下一步最应该点哪里？";
        else steerInput.Text = "";
        ActiveControl = null;
        DisplayAnswer("正在看屏分析当前窗口…");
        if (onPeekAsk != null) onPeekAsk(cleaned);
    }

    public void BindHandlers(
        Action<string> steerHandler,
        Action<string> peekAskHandler,
        Action<string> modeHandler,
        Action<string> controlHandler,
        Action voiceHandler,
        Action<string> speakHandler
    ) {
        onSteer = steerHandler;
        onPeekAsk = peekAskHandler;
        onSetMode = modeHandler;
        onControl = controlHandler;
        onVoice = voiceHandler;
        onSpeak = speakHandler;
    }

    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        ApplyRoundRegion();
        try { SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE); } catch { }
        try { SendMessageW(steerInput.Handle, 0x1501, new IntPtr(1), "输入问题点「看屏问」，或 Enter 实时纠偏 / 派单"); } catch { }
    }

    void ApplyRoundRegion() {
        try {
            IntPtr rgn = CreateRoundRectRgn(0, 0, Width + 1, Height + 1, 18, 18);
            if (rgn != IntPtr.Zero) SetWindowRgn(Handle, rgn, true);
        } catch { }
    }

    public void FocusSteerInput() {
        try {
            if (!Visible) Show();
            Activate();
            steerInput.Focus();
        } catch { }
    }

    public void DisplayAnswer(string text) {
        answerBanner = SkydiveHud.NormalizeSteerText(text);
        if (!Visible) Show();
        RefreshAlertBar();
        if (speakEnabled && onSpeak != null && answerBanner.Length > 0 && !answerBanner.StartsWith("正在看屏", StringComparison.Ordinal)) {
            string toSpeak = answerBanner.Length > 80 ? answerBanner.Substring(0, 80) : answerBanner;
            onSpeak(toSpeak);
        }
    }

    public void ApplyLiveState(bool active, string phase, string windowTitle, string caption) {
        liveActive = active;
        livePhase = String.IsNullOrEmpty(phase) ? (active ? "listening" : "idle") : phase;
        liveWindowTitle = windowTitle ?? "";
        if (caption != null) {
            liveCaption = SkydiveHud.NormalizeSteerText(caption);
        } else if (!active) {
            liveCaption = "";
        }

        if (liveActive) {
            bool connecting = String.Equals(livePhase, "connecting", StringComparison.OrdinalIgnoreCase);
            voiceButton.Text = connecting ? "连接中" : "结束实况";
            voiceButton.BackColor = connecting ? Color.FromArgb(180, 83, 9) : Color.FromArgb(185, 28, 28);
            voiceButton.ForeColor = Color.White;
            if (!Visible) Show();
            if (!pulseTimer.Enabled) pulseTimer.Start();
        } else {
            voiceButton.Text = "实况语音";
            voiceButton.BackColor = Color.FromArgb(15, 118, 110);
            voiceButton.ForeColor = Color.White;
        }

        ApplyState(currentState, false);
        Invalidate(new Rectangle(10, 12, 24, 24));
    }

    void RefreshAlertBar() {
        string st = currentState.Status ?? "";
        bool hasTask = currentState.TaskId != null && currentState.TaskId.Length > 0;
        bool needsAlert = hasTask && st == "NEEDS_USER";
        string displayText = answerBanner.Length > 0 ? answerBanner : (liveActive ? liveCaption : "");
        bool hasAnswer = displayText.Length > 0;

        if (needsAlert) {
            alertBar.Visible = true;
            alertBar.BackColor = Color.FromArgb(69, 26, 3);
            alertLabel.ForeColor = Color.FromArgb(253, 230, 138);
            alertLabel.Width = HudWidth - 24 - 280;
            alertLabel.Text = String.IsNullOrEmpty(currentState.Stage) ? "检测到需确认步骤，请处理后继续" : currentState.Stage;
            alertResumeBtn.Visible = true;
            alertGuideBtn.Visible = true;
            alertStopBtn.Visible = true;
            alertClearBtn.Visible = false;
        } else if (hasAnswer) {
            alertBar.Visible = true;
            alertBar.BackColor = Color.FromArgb(14, 34, 62);
            alertLabel.ForeColor = Color.FromArgb(186, 230, 253);
            alertLabel.Width = HudWidth - 24 - 102;
            alertLabel.Text = displayText;
            alertResumeBtn.Visible = false;
            alertGuideBtn.Visible = false;
            alertStopBtn.Visible = false;
            alertClearBtn.Visible = true;
        } else {
            alertBar.Visible = false;
        }

        int targetH = (needsAlert || hasAnswer) ? AlertHeight : BaseHeight;
        if (Height != targetH) {
            Height = targetH;
            ApplyRoundRegion();
        }
    }

    public void ApplyState(SkydiveHudState state, bool autoReveal) {
        currentState = state ?? new SkydiveHudState();
        string st = currentState.Status ?? "";
        bool hasTask = currentState.TaskId != null && currentState.TaskId.Length > 0;
        bool active = hasTask && (st == "WAITING" || st == "RUNNING" || st == "PAUSED" || st == "NEEDS_USER");

        string stageText = currentState.Stage ?? "";
        if (!active && liveActive) {
            stageText = SkydiveHud.LiveStageLabel(true, livePhase);
        } else if (stageText.Length == 0) {
            if (!hasTask) stageText = "小序实况副驾就绪";
            else if (st == "DONE") stageText = "任务已完成";
            else if (st == "CANCELED") stageText = "任务已停止";
            else if (st == "FAILED") stageText = "任务未完成";
            else stageText = "等待执行…";
        }
        stageLabel.Text = stageText;

        string winLabel = (!active && liveActive && liveWindowTitle.Length > 0) ? liveWindowTitle : (currentState.WindowTitle ?? "");
        if (winLabel.Length > 18) winLabel = winLabel.Substring(0, 18) + "…";
        string meta;
        if (!active && liveActive) {
            meta = (winLabel.Length > 0 ? "正在看：" + winLabel : "正在监听麦克风与当前窗口") + " · 随时插话或点结束";
        } else if (hasTask) {
            meta = String.Format("第 {0} 步", currentState.Step) + (winLabel.Length > 0 ? " · " + winLabel : "") + (currentState.SteerCount > 0 ? String.Format(" · 已纠偏 {0}", currentState.SteerCount) : "");
        } else {
            meta = "看屏问、插话纠偏或按 Ctrl+Shift+Space 说话";
        }
        metaLabel.Text = meta;

        modeButton.Text = SkydiveHud.ModeLabel(currentState.ExecutionMode);
        pauseButton.Text = (st == "PAUSED" || st == "NEEDS_USER") ? "继续" : "暂停";
        pauseButton.Enabled = active;
        stopButton.Enabled = active;

        if (active && st == "RUNNING") {
            // 新任务开始执行时不再遮挡高危提示
        }
        RefreshAlertBar();

        if (autoReveal && active && !Visible) {
            Show();
        }
        if (Visible && !pulseTimer.Enabled) pulseTimer.Start();

        if (speakEnabled && onSpeak != null && !liveActive) {
            string toSpeak = SkydiveHud.BuildSpeakText(st, stageText, ref lastSpokenStatus, ref lastSpokenStage);
            if (toSpeak.Length > 0) onSpeak(toSpeak);
        }
    }

    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var borderPen = new Pen(Color.FromArgb(140, 56, 189, 248), 1.5f)) {
            g.DrawRectangle(borderPen, 0, 0, Width - 1, Height - 1);
        }
        Color dotColor;
        string st = currentState.Status ?? "";
        bool hasTask = currentState.TaskId != null && currentState.TaskId.Length > 0;
        bool activeTask = hasTask && (st == "WAITING" || st == "RUNNING" || st == "PAUSED" || st == "NEEDS_USER");
        if (activeTask && st == "RUNNING") dotColor = Color.FromArgb(pulseAlpha, 56, 189, 248);
        else if (activeTask && st == "WAITING") dotColor = Color.FromArgb(pulseAlpha, 96, 165, 250);
        else if (activeTask && (st == "NEEDS_USER" || st == "PAUSED")) dotColor = Color.FromArgb(245, 158, 11);
        else if (liveActive) {
            if (String.Equals(livePhase, "speaking", StringComparison.OrdinalIgnoreCase)) dotColor = Color.FromArgb(pulseAlpha, 56, 189, 248);
            else if (String.Equals(livePhase, "connecting", StringComparison.OrdinalIgnoreCase)) dotColor = Color.FromArgb(pulseAlpha, 245, 158, 11);
            else dotColor = Color.FromArgb(pulseAlpha, 16, 185, 129);
        }
        else if (st == "DONE") dotColor = Color.FromArgb(34, 197, 94);
        else if (st == "FAILED" || st == "CANCELED") dotColor = Color.FromArgb(239, 68, 68);
        else dotColor = Color.FromArgb(148, 163, 184);

        using (var dotBrush = new SolidBrush(dotColor)) {
            g.FillEllipse(dotBrush, 14, 16, 12, 12);
        }
    }

    protected override void OnVisibleChanged(EventArgs e) {
        base.OnVisibleChanged(e);
        if (Visible) pulseTimer.Start();
        else pulseTimer.Stop();
    }

    protected override void Dispose(bool disposing) {
        if (disposing) {
            pulseTimer.Stop();
            pulseTimer.Dispose();
        }
        base.Dispose(disposing);
    }
}

/// <summary>线程安全的小序实况副驾悬浮胶囊调度器。</summary>
static class SkydiveHud {
    static readonly object sync = new object();
    static Thread uiThread;
    static SkydiveHudForm hudForm;
    static readonly ManualResetEvent ready = new ManualResetEvent(false);
    static volatile IntPtr cachedHandle = IntPtr.Zero;
    static volatile bool cachedVisible = false;
    static volatile bool cachedLiveActive = false;
    static Rectangle cachedBounds = Rectangle.Empty;

    static Action<string> savedSteer;
    static Action<string> savedPeekAsk;
    static Action<string> savedMode;
    static Action<string> savedControl;
    static Action savedVoice;
    static Action<string> savedSpeak;

    static void RefreshBoundsCache() {
        try {
            if (hudForm != null && !hudForm.IsDisposed && hudForm.IsHandleCreated) {
                cachedHandle = hudForm.Handle;
                cachedVisible = hudForm.Visible;
                cachedBounds = hudForm.Visible ? hudForm.Bounds : Rectangle.Empty;
            } else {
                cachedVisible = false;
                cachedBounds = Rectangle.Empty;
            }
        } catch { }
    }

    static void EnsureStarted() {
        lock (sync) {
            if (uiThread != null && uiThread.IsAlive && hudForm != null && !hudForm.IsDisposed) return;
            ready.Reset();
            uiThread = new Thread(delegate() {
                try {
                    Application.EnableVisualStyles();
                    hudForm = new SkydiveHudForm();
                    hudForm.BindHandlers(savedSteer, savedPeekAsk, savedMode, savedControl, savedVoice, savedSpeak);
                    hudForm.LocationChanged += delegate { RefreshBoundsCache(); };
                    hudForm.SizeChanged += delegate { RefreshBoundsCache(); };
                    hudForm.VisibleChanged += delegate { RefreshBoundsCache(); };
                    IntPtr h = hudForm.Handle;
                    cachedHandle = h;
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

    public static void SetHandlers(
        Action<string> onSteer,
        Action<string> onPeekAsk,
        Action<string> onSetMode,
        Action<string> onControl,
        Action onVoice,
        Action<string> onSpeak
    ) {
        savedSteer = onSteer;
        savedPeekAsk = onPeekAsk;
        savedMode = onSetMode;
        savedControl = onControl;
        savedVoice = onVoice;
        savedSpeak = onSpeak;
        if (hudForm != null && hudForm.IsHandleCreated && !hudForm.IsDisposed) {
            try {
                hudForm.BeginInvoke(new Action(delegate() {
                    hudForm.BindHandlers(onSteer, onPeekAsk, onSetMode, onControl, onVoice, onSpeak);
                }));
            } catch { }
        }
    }

    public static void Show(bool focusInput) {
        try {
            EnsureStarted();
            if (hudForm != null && hudForm.IsHandleCreated && !hudForm.IsDisposed) {
                hudForm.BeginInvoke(new Action(delegate() {
                    if (focusInput) hudForm.FocusSteerInput();
                    else hudForm.Show();
                    RefreshBoundsCache();
                }));
            }
        } catch { }
    }

    public static void Hide() {
        try {
            if (hudForm != null && hudForm.IsHandleCreated && !hudForm.IsDisposed) {
                hudForm.BeginInvoke(new Action(delegate() {
                    hudForm.Hide();
                    RefreshBoundsCache();
                }));
            }
        } catch { }
    }

    public static void ShowAnswer(string answerText) {
        try {
            EnsureStarted();
            if (hudForm != null && hudForm.IsHandleCreated && !hudForm.IsDisposed) {
                hudForm.BeginInvoke(new Action(delegate() {
                    hudForm.DisplayAnswer(answerText);
                    RefreshBoundsCache();
                }));
            }
        } catch { }
    }

    public static void Update(SkydiveHudState state, bool autoReveal) {
        try {
            if (autoReveal) EnsureStarted();
            if (hudForm != null && hudForm.IsHandleCreated && !hudForm.IsDisposed) {
                hudForm.BeginInvoke(new Action(delegate() {
                    hudForm.ApplyState(state, autoReveal);
                    RefreshBoundsCache();
                }));
            }
        } catch { }
    }

    public static bool IsVisible() {
        return cachedVisible;
    }

    public static bool IsLiveActive() {
        return cachedLiveActive;
    }

    public static void SetLiveState(bool active, string phase, string windowTitle, string caption) {
        cachedLiveActive = active;
        try {
            if (active) EnsureStarted();
            if (hudForm != null && hudForm.IsHandleCreated && !hudForm.IsDisposed) {
                hudForm.BeginInvoke(new Action(delegate() {
                    hudForm.ApplyLiveState(active, phase, windowTitle, caption);
                    RefreshBoundsCache();
                }));
            }
        } catch { }
    }

    public static string LiveStageLabel(bool active, string phase) {
        if (!active) return "小序实况副驾就绪";
        string p = (phase ?? "").Trim().ToLowerInvariant();
        if (p == "connecting") return "实况副驾 · 正在连接…";
        if (p == "speaking") return "实况副驾 · 小序正在回答";
        if (p == "thinking") return "实况副驾 · 正在思考…";
        if (p == "error") return "实况副驾 · 连接异常";
        return "实况副驾 · 正在听你说话";
    }

    public static bool IsHudWindow(IntPtr hwnd) {
        return hwnd != IntPtr.Zero && cachedHandle != IntPtr.Zero && hwnd == cachedHandle;
    }

    public static bool ContainsScreenPoint(Point pt) {
        if (!cachedVisible) return false;
        Rectangle b = cachedBounds;
        return !b.IsEmpty && Rectangle.Inflate(b, 8, 8).Contains(pt);
    }

    public static void Shutdown() {
        try {
            if (hudForm != null && hudForm.IsHandleCreated && !hudForm.IsDisposed) {
                hudForm.BeginInvoke(new Action(delegate() {
                    try {
                        hudForm.Close();
                        hudForm.Dispose();
                        Application.ExitThread();
                    } catch { }
                }));
            }
        } catch { }
        cachedVisible = false;
        cachedLiveActive = false;
        cachedBounds = Rectangle.Empty;
        cachedHandle = IntPtr.Zero;
    }

    public static string NextMode(string current) {
        if (current == "drive") return "background";
        if (current == "background") return "guide";
        if (current == "guide") return "dry_run";
        return "drive";
    }

    public static string ModeLabel(string mode) {
        if (mode == "background") return "后台";
        if (mode == "guide") return "引导";
        if (mode == "dry_run") return "预演";
        return "驾驶";
    }

    public static string NormalizeSteerText(string raw) {
        if (String.IsNullOrEmpty(raw)) return "";
        string stripped = Regex.Replace(raw, @"[\x00-\x1F\x7F]+", " ");
        string collapsed = Regex.Replace(stripped, @"\s+", " ").Trim();
        if (collapsed.Length > 500) collapsed = collapsed.Substring(0, 500);
        return collapsed;
    }

    public static string BuildSpeakText(string status, string stage, ref string lastStatus, ref string lastStage) {
        string s = (status ?? "").Trim();
        string text = (stage ?? "").Trim();
        if (text.Length == 0) return "";
        if (s == lastStatus && text == lastStage) return "";
        lastStatus = s;
        lastStage = text;
        if (text.Length > 60) text = text.Substring(0, 60);
        return text;
    }

    public static int SelfTest() {
        try {
            if (NextMode("drive") != "background" || NextMode("background") != "guide" || NextMode("guide") != "dry_run" || NextMode("dry_run") != "drive") {
                throw new Exception("SkydiveHud.NextMode cycle mismatch");
            }
            if (ModeLabel("drive") != "驾驶" || ModeLabel("background") != "后台" || ModeLabel("guide") != "引导" || ModeLabel("dry_run") != "预演") {
                throw new Exception("SkydiveHud.ModeLabel mismatch");
            }
            if (NormalizeSteerText("  请\t改为\n  点右侧  ") != "请 改为 点右侧") {
                throw new Exception("SkydiveHud.NormalizeSteerText mismatch");
            }
            string ls = "";
            string lt = "";
            if (BuildSpeakText("RUNNING", "点击导出按钮", ref ls, ref lt) != "点击导出按钮") {
                throw new Exception("SkydiveHud.BuildSpeakText first emission mismatch");
            }
            if (BuildSpeakText("RUNNING", "点击导出按钮", ref ls, ref lt) != "") {
                throw new Exception("SkydiveHud.BuildSpeakText dedupe failed");
            }
            if (BuildSpeakText("NEEDS_USER", "请亲自确认付款", ref ls, ref lt) != "请亲自确认付款") {
                throw new Exception("SkydiveHud.BuildSpeakText transition emission mismatch");
            }
            string runMainText = AiAutomationBanner.BuildBannerText(false, false);
            string runChildText = AiAutomationBanner.BuildBannerText(false, true);
            string takeoverMainText = AiAutomationBanner.BuildBannerText(true, false);
            string takeoverChildText = AiAutomationBanner.BuildBannerText(true, true);
            if (!runMainText.Contains("AI 桌面正在操作您的桌面") || !runMainText.Contains("按 Esc 键退出 AI 桌面操作")) {
                throw new Exception("AiAutomationBanner running main text mismatch");
            }
            if (!runChildText.Contains("AI 桌面正在操作您的桌面") || !runChildText.Contains("按 Esc 键退出 AI 桌面操作")) {
                throw new Exception("AiAutomationBanner running child text mismatch");
            }
            if (!takeoverMainText.Contains("人工接管") || !takeoverMainText.Contains("Esc") ||
                !takeoverChildText.Contains("人工接管") || !takeoverChildText.Contains("Esc")) {
                throw new Exception("AiAutomationBanner takeover text mismatch");
            }
            if (LiveStageLabel(false, "listening") != "小序实况副驾就绪" ||
                LiveStageLabel(true, "connecting") != "实况副驾 · 正在连接…" ||
                LiveStageLabel(true, "speaking") != "实况副驾 · 小序正在回答" ||
                LiveStageLabel(true, "thinking") != "实况副驾 · 正在思考…" ||
                LiveStageLabel(true, "listening") != "实况副驾 · 正在听你说话") {
                throw new Exception("SkydiveHud.LiveStageLabel mismatch");
            }
            Console.WriteLine("Xuti live copilot HUD self-test: passed (mode cycle, steer normalize, speak dedupe, live state, top banner)");
            return 0;
        } catch (Exception ex) {
            Console.WriteLine(ex.Message);
            return 1;
        }
    }
}

/// <summary>主屏顶部正中置顶的 AI 桌面运行状态条：不抢焦点、对截屏隐身、支持显式人工接管与 Esc 退出提示。</summary>
sealed class AiAutomationBannerForm : Form {
    const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
    const int BannerHeight = 40;
    const int BannerWidth = 612;

    [DllImport("user32.dll")]
    static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    [DllImport("gdi32.dll")]
    static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int widthEllipse, int heightEllipse);

    [DllImport("user32.dll")]
    static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);

    readonly System.Windows.Forms.Timer pulseTimer;
    readonly Label statusLabel;
    readonly Button takeoverButton;
    readonly Button resumeButton;
    readonly Button exitButton;

    Action onTakeover;
    Action onResume;
    Action onExit;
    bool takenOver;
    bool childSession;
    bool pulseUp = true;
    int pulseAlpha = 180;

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams {
        get {
            CreateParams cp = base.CreateParams;
            // WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
            cp.ExStyle |= 0x00000008 | 0x00000080 | 0x08000000;
            return cp;
        }
    }

    public AiAutomationBannerForm() {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        BackColor = Color.FromArgb(11, 18, 36);
        ForeColor = Color.FromArgb(248, 250, 252);
        Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold);

        Rectangle area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1280, 720);
        Width = Math.Min(BannerWidth, Math.Max(360, area.Width - 24));
        Height = BannerHeight;
        RepositionTopCenter();

        statusLabel = new Label {
            Left = 32,
            Top = 8,
            Width = Width - 140,
            Height = 24,
            TextAlign = ContentAlignment.MiddleLeft,
            AutoEllipsis = true,
            ForeColor = Color.FromArgb(248, 250, 252),
            BackColor = Color.Transparent,
            Font = new Font("Microsoft YaHei UI", 9.2f, FontStyle.Bold),
            Text = AiAutomationBanner.BuildBannerText(false, false)
        };

        takeoverButton = MakePillButton(Width - 96, 7, 82, 26, "人工接管", Color.FromArgb(37, 99, 235), Color.White);
        takeoverButton.Click += delegate { if (onTakeover != null) onTakeover(); };

        resumeButton = MakePillButton(Width - 154, 7, 78, 26, "交回 AI", Color.FromArgb(13, 148, 136), Color.White);
        resumeButton.Visible = false;
        resumeButton.Click += delegate { if (onResume != null) onResume(); };

        exitButton = MakePillButton(Width - 70, 7, 56, 26, "退出", Color.FromArgb(153, 27, 27), Color.FromArgb(254, 226, 226));
        exitButton.Visible = false;
        exitButton.Click += delegate { if (onExit != null) onExit(); };

        Controls.Add(statusLabel);
        Controls.Add(takeoverButton);
        Controls.Add(resumeButton);
        Controls.Add(exitButton);

        pulseTimer = new System.Windows.Forms.Timer { Interval = 90 };
        pulseTimer.Tick += delegate {
            if (!Visible) return;
            if (pulseUp) {
                pulseAlpha += 14;
                if (pulseAlpha >= 255) { pulseAlpha = 255; pulseUp = false; }
            } else {
                pulseAlpha -= 14;
                if (pulseAlpha <= 115) { pulseAlpha = 115; pulseUp = true; }
            }
            Invalidate(new Rectangle(0, 0, 32, Height));
        };
    }

    static Button MakePillButton(int left, int top, int width, int height, string text, Color bg, Color fg) {
        var btn = new Button {
            Left = left,
            Top = top,
            Width = width,
            Height = height,
            Text = text,
            FlatStyle = FlatStyle.Flat,
            BackColor = bg,
            ForeColor = fg,
            Cursor = Cursors.Hand,
            TabStop = false,
            Font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Bold)
        };
        btn.FlatAppearance.BorderSize = 0;
        btn.HandleCreated += delegate {
            try {
                IntPtr rgn = CreateRoundRectRgn(0, 0, btn.Width, btn.Height, 12, 12);
                SetWindowRgn(btn.Handle, rgn, true);
            } catch { }
        };
        return btn;
    }

    void ApplyChromeAndExcludeCapture() {
        try {
            SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE);
        } catch { }
        try {
            IntPtr rgn = CreateRoundRectRgn(0, 0, Width, Height, 18, 18);
            SetWindowRgn(Handle, rgn, true);
        } catch { }
    }

    void RepositionTopCenter() {
        Rectangle area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1280, 720);
        int targetW = Math.Min(BannerWidth, Math.Max(360, area.Width - 24));
        if (Width != targetW) {
            Width = targetW;
            if (takeoverButton != null) takeoverButton.Left = Width - 96;
            if (resumeButton != null) resumeButton.Left = Width - 154;
            if (exitButton != null) exitButton.Left = Width - 70;
            if (statusLabel != null) statusLabel.Width = takenOver ? Math.Max(120, Width - 198) : Math.Max(120, Width - 140);
            ApplyChromeAndExcludeCapture();
        }
        Left = area.Left + (area.Width - Width) / 2;
        Top = area.Top + 10;
    }

    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        ApplyChromeAndExcludeCapture();
    }

    protected override void OnShown(EventArgs e) {
        base.OnShown(e);
        ApplyChromeAndExcludeCapture();
    }

    public void BindHandlers(Action takeover, Action resume, Action exit) {
        onTakeover = takeover;
        onResume = resume;
        onExit = exit;
    }

    public void ApplyState(bool visible, bool isTakenOver, bool isChildSession) {
        takenOver = isTakenOver;
        childSession = isChildSession;
        statusLabel.Text = AiAutomationBanner.BuildBannerText(takenOver, childSession);
        takeoverButton.Visible = !takenOver;
        resumeButton.Visible = takenOver;
        exitButton.Visible = takenOver;
        statusLabel.Width = takenOver ? Math.Max(120, Width - 198) : Math.Max(120, Width - 140);
        if (visible) {
            RepositionTopCenter();
            if (!Visible) Show();
            ApplyChromeAndExcludeCapture();
            if (!pulseTimer.Enabled) pulseTimer.Start();
            Invalidate();
        } else {
            pulseTimer.Stop();
            if (Visible) Hide();
        }
    }

    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        Color accent = takenOver ? Color.FromArgb(245, 158, 11) : Color.FromArgb(56, 189, 248);
        using (var bg = new LinearGradientBrush(new Rectangle(0, 0, Width, Height),
            Color.FromArgb(14, 24, 48), Color.FromArgb(9, 15, 32), LinearGradientMode.Horizontal)) {
            g.FillRectangle(bg, 0, 0, Width, Height);
        }
        using (var borderPen = new Pen(Color.FromArgb(takenOver ? 170 : 140, accent), 1.5f))
        using (var path = new GraphicsPath()) {
            int d = 18;
            path.AddArc(1, 1, d, d, 180, 90);
            path.AddArc(Width - d - 2, 1, d, d, 270, 90);
            path.AddArc(Width - d - 2, Height - d - 2, d, d, 0, 90);
            path.AddArc(1, Height - d - 2, d, d, 90, 90);
            path.CloseFigure();
            g.DrawPath(borderPen, path);
        }
        using (var haloBrush = new SolidBrush(Color.FromArgb(Math.Max(30, pulseAlpha / 3), accent))) {
            g.FillEllipse(haloBrush, 10, 12, 16, 16);
        }
        using (var dotBrush = new SolidBrush(Color.FromArgb(pulseAlpha, accent))) {
            g.FillEllipse(dotBrush, 13, 15, 10, 10);
        }
    }

    protected override void Dispose(bool disposing) {
        if (disposing) {
            pulseTimer.Stop();
            pulseTimer.Dispose();
        }
        base.Dispose(disposing);
    }
}

/// <summary>线程安全的主屏顶部正中 AI 自动化运行状态条调度器（独立 STA 线程）。</summary>
static class AiAutomationBanner {
    static readonly object sync = new object();
    static Thread uiThread;
    static AiAutomationBannerForm bannerForm;
    static readonly ManualResetEvent ready = new ManualResetEvent(false);

    static volatile bool cachedVisible;
    static volatile IntPtr cachedHandle;
    static Rectangle cachedBounds = Rectangle.Empty;

    static Action savedTakeover;
    static Action savedResume;
    static Action savedExit;

    public static string BuildBannerText(bool takenOver, bool childSession) {
        if (takenOver) {
            return childSession
                ? "已人工接管 AI 桌面 · 已暂停（按 Esc 退出）"
                : "已人工接管 · AI 桌面已暂停（按 Esc 退出）";
        }
        return "AI 桌面正在操作您的桌面，按 Esc 键退出 AI 桌面操作";
    }

    static void RefreshBoundsCache() {
        try {
            if (bannerForm == null || bannerForm.IsDisposed || !bannerForm.IsHandleCreated) {
                cachedVisible = false;
                cachedBounds = Rectangle.Empty;
                cachedHandle = IntPtr.Zero;
                return;
            }
            cachedHandle = bannerForm.Handle;
            cachedVisible = bannerForm.Visible;
            cachedBounds = cachedVisible ? bannerForm.Bounds : Rectangle.Empty;
        } catch {
            cachedVisible = false;
            cachedBounds = Rectangle.Empty;
        }
    }

    static void EnsureStarted() {
        lock (sync) {
            if (uiThread != null && uiThread.IsAlive && bannerForm != null && !bannerForm.IsDisposed) return;
            ready.Reset();
            uiThread = new Thread(delegate() {
                try {
                    Application.EnableVisualStyles();
                    bannerForm = new AiAutomationBannerForm();
                    bannerForm.BindHandlers(savedTakeover, savedResume, savedExit);
                    IntPtr h = bannerForm.Handle;
                    cachedHandle = h;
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

    public static void SetHandlers(Action onTakeover, Action onResume, Action onExit) {
        savedTakeover = onTakeover;
        savedResume = onResume;
        savedExit = onExit;
        if (bannerForm != null && bannerForm.IsHandleCreated && !bannerForm.IsDisposed) {
            try {
                bannerForm.BeginInvoke(new Action(delegate() {
                    bannerForm.BindHandlers(onTakeover, onResume, onExit);
                }));
            } catch { }
        }
    }

    public static void UpdateState(bool visible, bool takenOver, bool childSession) {
        try {
            if (visible) EnsureStarted();
            if (bannerForm != null && bannerForm.IsHandleCreated && !bannerForm.IsDisposed) {
                bannerForm.BeginInvoke(new Action(delegate() {
                    bannerForm.ApplyState(visible, takenOver, childSession);
                    RefreshBoundsCache();
                }));
            } else if (!visible) {
                cachedVisible = false;
                cachedBounds = Rectangle.Empty;
            }
        } catch { }
    }

    public static void Hide() {
        UpdateState(false, false, false);
    }

    public static bool IsVisible() {
        return cachedVisible;
    }

    public static bool IsBannerWindow(IntPtr hwnd) {
        return hwnd != IntPtr.Zero && cachedHandle != IntPtr.Zero && hwnd == cachedHandle;
    }

    public static bool ContainsScreenPoint(Point pt) {
        if (!cachedVisible) return false;
        Rectangle b = cachedBounds;
        return !b.IsEmpty && Rectangle.Inflate(b, 8, 8).Contains(pt);
    }

    public static void Shutdown() {
        try {
            if (bannerForm != null && bannerForm.IsHandleCreated && !bannerForm.IsDisposed) {
                bannerForm.BeginInvoke(new Action(delegate() {
                    try {
                        bannerForm.Close();
                        bannerForm.Dispose();
                        Application.ExitThread();
                    } catch { }
                }));
            }
        } catch { }
        cachedVisible = false;
        cachedBounds = Rectangle.Empty;
        cachedHandle = IntPtr.Zero;
    }
}

}
