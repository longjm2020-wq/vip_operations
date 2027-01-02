// .NET Framework 4.8 / C# 5 — 小序自研实况副驾置顶悬浮胶囊（XUTI 暗夜静谧玻璃设计规范）
// 特性：独立 STA UI 线程、DWM 原生抗锯齿圆角（Win10 平滑回退）、不抢焦点、WDA_EXCLUDEFROMCAPTURE 对截屏隐身、
// 随时「看屏问」+ 屏幕激光指点、随时插话纠偏（steer）、模式秒切、语音播报开关、高危确认/字幕轻槽与首页歌词主从接力。
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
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

/// <summary>对齐 XUTI 工作台 theme.css 的暗夜墨黑中性阶梯与语义令牌。</summary>
static class HudTheme {
    // 表面阶梯（Graphite / Dark Ink Neutral Ramp）
    public static readonly Color BgTop = Color.FromArgb(18, 21, 28);
    public static readonly Color BgBottom = Color.FromArgb(12, 14, 19);
    public static readonly Color Surface = Color.FromArgb(23, 26, 34);
    public static readonly Color SurfaceHover = Color.FromArgb(32, 37, 48);
    public static readonly Color SurfaceActive = Color.FromArgb(40, 46, 60);
    public static readonly Color AlertSurface = Color.FromArgb(20, 24, 33);
    public static readonly Color WarnSurface = Color.FromArgb(36, 27, 15);

    // 静谧发丝描边
    public static readonly Color Hairline = Color.FromArgb(24, 255, 255, 255);
    public static readonly Color HairlineStrong = Color.FromArgb(42, 255, 255, 255);
    public static readonly Color TopHighlight = Color.FromArgb(18, 255, 255, 255);

    // 三级文字角色
    public static readonly Color TextPrimary = Color.FromArgb(242, 245, 251);
    public static readonly Color TextSecondary = Color.FromArgb(152, 164, 184);
    public static readonly Color TextMuted = Color.FromArgb(110, 122, 144);

    // 单一品牌强调色（#2F70E3 / #4E8DF5）
    public static readonly Color Accent = Color.FromArgb(78, 141, 245);
    public static readonly Color AccentFill = Color.FromArgb(47, 112, 227);
    public static readonly Color AccentFillHover = Color.FromArgb(62, 126, 240);
    public static readonly Color AccentFillActive = Color.FromArgb(35, 92, 198);
    public static readonly Color AccentSoftBg = Color.FromArgb(23, 36, 62);
    public static readonly Color AccentSoftHover = Color.FromArgb(30, 47, 80);
    public static readonly Color AccentSoftBorder = Color.FromArgb(78, 78, 141, 245);
    public static readonly Color AccentSoftText = Color.FromArgb(148, 190, 252);

    // 克制语义色（仅用于状态光点与停止/高危确认）
    public static readonly Color SemanticGreen = Color.FromArgb(78, 226, 162);
    public static readonly Color SemanticAmber = Color.FromArgb(255, 206, 100);
    public static readonly Color SemanticDanger = Color.FromArgb(255, 140, 156);

    public static readonly Color DangerSoftBg = Color.FromArgb(42, 22, 30);
    public static readonly Color DangerSoftHover = Color.FromArgb(56, 28, 39);
    public static readonly Color DangerSoftBorder = Color.FromArgb(76, 255, 140, 156);

    public static readonly Color WarnSoftBg = Color.FromArgb(54, 39, 18);
    public static readonly Color WarnSoftHover = Color.FromArgb(68, 49, 22);
    public static readonly Color WarnSoftBorder = Color.FromArgb(88, 255, 206, 100);

    public static GraphicsPath RoundRect(RectangleF rect, float radius) {
        var path = new GraphicsPath();
        if (radius <= 0.5f || rect.Width <= 1f || rect.Height <= 1f) {
            path.AddRectangle(rect);
            return path;
        }
        float d = Math.Min(radius * 2f, Math.Min(rect.Width, rect.Height));
        path.AddArc(rect.X, rect.Y, d, d, 180f, 90f);
        path.AddArc(rect.Right - d, rect.Y, d, d, 270f, 90f);
        path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0f, 90f);
        path.AddArc(rect.X, rect.Bottom - d, d, d, 90f, 90f);
        path.CloseFigure();
        return path;
    }

    public static bool TryApplyNativeRoundCorners(IntPtr hWnd) {
        try {
            int pref = 2; // DWMWCP_ROUND
            int hr = DwmSetWindowAttribute(hWnd, 33, ref pref, sizeof(int));
            return hr == 0;
        } catch {
            return false;
        }
    }

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
}

enum HudButtonVariant {
    Ghost,
    Subtle,
    Tinted,
    Primary,
    DangerSoft,
    WarningSoft
}

/// <summary>自绘抗锯齿圆角按钮（消除原生 WinForms 直角尖框与裁区锯齿）。</summary>
sealed class HudPillControl : Control {
    HudButtonVariant variant = HudButtonVariant.Ghost;
    int cornerRadius = 8;
    bool hovered;
    bool pressed;

    public HudButtonVariant Variant {
        get { return variant; }
        set {
            if (variant != value) {
                variant = value;
                Invalidate();
            }
        }
    }

    public int CornerRadius {
        get { return cornerRadius; }
        set {
            cornerRadius = Math.Max(4, value);
            Invalidate();
        }
    }

    public HudPillControl() {
        SetStyle(
            ControlStyles.AllPaintingInWmPaint |
            ControlStyles.OptimizedDoubleBuffer |
            ControlStyles.ResizeRedraw |
            ControlStyles.SupportsTransparentBackColor |
            ControlStyles.UserPaint,
            true
        );
        SetStyle(ControlStyles.Selectable, false);
        BackColor = Color.Transparent;
        Cursor = Cursors.Hand;
        TabStop = false;
        Font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Regular);
    }

    protected override void OnTextChanged(EventArgs e) {
        base.OnTextChanged(e);
        Invalidate();
    }

    protected override void OnEnabledChanged(EventArgs e) {
        base.OnEnabledChanged(e);
        Cursor = Enabled ? Cursors.Hand : Cursors.Default;
        Invalidate();
    }

    protected override void OnMouseEnter(EventArgs e) {
        base.OnMouseEnter(e);
        hovered = true;
        Invalidate();
    }

    protected override void OnMouseLeave(EventArgs e) {
        base.OnMouseLeave(e);
        hovered = false;
        pressed = false;
        Invalidate();
    }

    protected override void OnMouseDown(MouseEventArgs e) {
        base.OnMouseDown(e);
        if (e.Button == MouseButtons.Left && Enabled) {
            pressed = true;
            Invalidate();
        }
    }

    protected override void OnMouseUp(MouseEventArgs e) {
        bool wasPressed = pressed;
        pressed = false;
        Invalidate();
        base.OnMouseUp(e);
        if (wasPressed && e.Button == MouseButtons.Left && Enabled && ClientRectangle.Contains(e.Location)) {
            base.OnClick(EventArgs.Empty);
        }
    }

    protected override void OnClick(EventArgs e) {
        // 由 OnMouseUp 在控件边界内精确触发一次，避免双击/拖出误触
    }

    public void PerformProgrammaticClick() {
        if (Enabled) base.OnClick(EventArgs.Empty);
    }

    protected override void OnPaint(PaintEventArgs e) {
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

        Color fill = Color.Transparent;
        Color border = Color.Transparent;
        Color fg = HudTheme.TextSecondary;
        bool topShine = false;

        switch (variant) {
            case HudButtonVariant.Ghost:
                fill = pressed ? HudTheme.SurfaceActive : (hovered ? HudTheme.SurfaceHover : Color.Transparent);
                border = hovered ? HudTheme.HairlineStrong : Color.Transparent;
                fg = hovered ? HudTheme.TextPrimary : HudTheme.TextSecondary;
                break;
            case HudButtonVariant.Subtle:
                fill = pressed ? HudTheme.SurfaceActive : (hovered ? HudTheme.SurfaceHover : HudTheme.Surface);
                border = hovered ? HudTheme.HairlineStrong : HudTheme.Hairline;
                fg = hovered ? HudTheme.TextPrimary : Color.FromArgb(208, 217, 232);
                break;
            case HudButtonVariant.Tinted:
                fill = pressed ? HudTheme.AccentSoftBg : (hovered ? HudTheme.AccentSoftHover : HudTheme.AccentSoftBg);
                border = HudTheme.AccentSoftBorder;
                fg = HudTheme.AccentSoftText;
                break;
            case HudButtonVariant.Primary:
                fill = pressed ? HudTheme.AccentFillActive : (hovered ? HudTheme.AccentFillHover : HudTheme.AccentFill);
                border = Color.FromArgb(50, 255, 255, 255);
                fg = Color.White;
                topShine = true;
                break;
            case HudButtonVariant.DangerSoft:
                fill = pressed ? HudTheme.DangerSoftBg : (hovered ? HudTheme.DangerSoftHover : HudTheme.DangerSoftBg);
                border = HudTheme.DangerSoftBorder;
                fg = HudTheme.SemanticDanger;
                break;
            case HudButtonVariant.WarningSoft:
                fill = pressed ? HudTheme.WarnSoftBg : (hovered ? HudTheme.WarnSoftHover : HudTheme.WarnSoftBg);
                border = HudTheme.WarnSoftBorder;
                fg = HudTheme.SemanticAmber;
                break;
        }

        if (!Enabled) {
            fill = Color.FromArgb(16, 255, 255, 255);
            border = Color.FromArgb(14, 255, 255, 255);
            fg = Color.FromArgb(95, 110, 122, 144);
            topShine = false;
        }

        RectangleF box = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
        using (GraphicsPath path = HudTheme.RoundRect(box, cornerRadius)) {
            if (fill.A > 0) {
                using (var br = new SolidBrush(fill)) {
                    g.FillPath(br, path);
                }
            }
            if (topShine) {
                using (var penShine = new Pen(Color.FromArgb(38, 255, 255, 255), 1f)) {
                    g.DrawLine(penShine, cornerRadius, 1.2f, Width - cornerRadius, 1.2f);
                }
            }
            if (border.A > 0) {
                using (var pen = new Pen(border, 1f)) {
                    g.DrawPath(pen, path);
                }
            }
        }

        TextRenderer.DrawText(
            g,
            Text ?? "",
            Font,
            new Rectangle(0, 0, Width, Height),
            fg,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding
        );
    }
}

/// <summary>无闪烁双缓冲圆角底栏容器。</summary>
sealed class HudAlertStrip : Panel {
    public Color FillColor = HudTheme.AlertSurface;
    public Color BorderColor = HudTheme.Hairline;
    public Color AccentBarColor = HudTheme.Accent;

    public HudAlertStrip() {
        SetStyle(
            ControlStyles.AllPaintingInWmPaint |
            ControlStyles.OptimizedDoubleBuffer |
            ControlStyles.ResizeRedraw |
            ControlStyles.SupportsTransparentBackColor |
            ControlStyles.UserPaint,
            true
        );
        BackColor = Color.Transparent;
    }

    protected override void OnPaint(PaintEventArgs e) {
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        RectangleF box = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
        using (GraphicsPath path = HudTheme.RoundRect(box, 8f)) {
            using (var br = new SolidBrush(FillColor)) {
                g.FillPath(br, path);
            }
            using (var pen = new Pen(BorderColor, 1f)) {
                g.DrawPath(pen, path);
            }
        }
        if (AccentBarColor.A > 0) {
            RectangleF bar = new RectangleF(7f, 8f, 2.6f, Math.Max(8f, Height - 16f));
            using (GraphicsPath barPath = HudTheme.RoundRect(bar, 1.3f))
            using (var barBrush = new SolidBrush(AccentBarColor)) {
                g.FillPath(barBrush, barPath);
            }
        }
    }
}

/// <summary>无边框置顶小序实况副驾悬浮胶囊窗体。</summary>
sealed class SkydiveHudForm : Form {
    const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
    const int WM_NCLBUTTONDOWN = 0x00A1;
    const int HTCAPTION = 0x0002;
    const int CollapsedHeight = 38;
    const int BaseHeight = 92;
    const int AlertOffset = 42;
    const int HudWidth = 540;
    const int OuterRadius = 16;

    static readonly Rectangle InputSlotRect = new Rectangle(14, 48, 250, 32);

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
    readonly HudPillControl modeButton;
    readonly HudPillControl speakButton;
    readonly HudPillControl pauseButton;
    readonly HudPillControl stopButton;
    readonly HudPillControl gearButton;
    readonly HudPillControl topVoiceStopBtn;
    readonly HudPillControl closeButton;
    readonly TextBox steerInput;
    readonly HudPillControl peekButton;
    readonly HudPillControl sendButton;
    readonly HudPillControl voiceButton;
    readonly HudAlertStrip alertBar;
    readonly Label alertLabel;
    readonly HudPillControl alertResumeBtn;
    readonly HudPillControl alertGuideBtn;
    readonly HudPillControl alertStopBtn;
    readonly HudPillControl alertClearBtn;

    SkydiveHudState currentState = new SkydiveHudState();
    bool nativeRoundCorners;
    bool pulseUp = true;
    int pulseAlpha = 150;
    bool speakEnabled = false;
    bool gearExpanded = false;
    bool inputFocused = false;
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
    Action<string> onAnswerChanged;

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
        SetStyle(
            ControlStyles.AllPaintingInWmPaint |
            ControlStyles.OptimizedDoubleBuffer |
            ControlStyles.ResizeRedraw |
            ControlStyles.UserPaint,
            true
        );
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        BackColor = HudTheme.BgBottom;
        ForeColor = HudTheme.TextPrimary;
        Width = HudWidth;
        Height = CollapsedHeight;
        Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular);

        Rectangle area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1280, 720);
        Left = area.Left + (area.Width - HudWidth) / 2;
        Top = area.Top + 10;

        stageLabel = new Label {
            Left = 32,
            Top = 10,
            Width = 370,
            Height = 18,
            TextAlign = ContentAlignment.MiddleLeft,
            AutoEllipsis = true,
            ForeColor = HudTheme.TextPrimary,
            BackColor = Color.Transparent,
            Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold),
            Text = "小序实况副驾就绪"
        };
        metaLabel = new Label {
            Left = 32,
            Top = 27,
            Width = 370,
            Height = 15,
            AutoEllipsis = true,
            ForeColor = HudTheme.TextMuted,
            BackColor = Color.Transparent,
            Font = new Font("Microsoft YaHei UI", 7.8f, FontStyle.Regular),
            Visible = false,
            Text = ""
        };

        modeButton = MakePill(270, 48, 46, 32, "驾驶", HudButtonVariant.Tinted, 8, 8.2f, false);
        modeButton.Visible = false;
        modeButton.Click += delegate {
            string next = SkydiveHud.NextMode(currentState.ExecutionMode);
            if (onSetMode != null) onSetMode(next);
        };

        speakButton = MakePill(320, 48, 44, 32, "静音", HudButtonVariant.Subtle, 8, 8.2f, false);
        speakButton.Visible = false;
        speakButton.Click += delegate {
            speakEnabled = !speakEnabled;
            speakButton.Text = speakEnabled ? "播报" : "静音";
            speakButton.Variant = speakEnabled ? HudButtonVariant.Tinted : HudButtonVariant.Subtle;
        };

        pauseButton = MakePill(346, 7, 46, 24, "暂停", HudButtonVariant.Subtle, 6, 8f, false);
        pauseButton.Visible = false;
        pauseButton.Click += delegate {
            string st = currentState.Status;
            string cmd = (st == "PAUSED" || st == "NEEDS_USER") ? "resume" : "pause";
            if (onControl != null) onControl(cmd);
        };

        stopButton = MakePill(396, 7, 56, 24, "退出 Esc", HudButtonVariant.DangerSoft, 6, 8f, false);
        stopButton.Visible = false;
        stopButton.Click += delegate {
            if (onControl != null) onControl("stop");
        };

        topVoiceStopBtn = MakePill(412, 7, 56, 24, "结束", HudButtonVariant.DangerSoft, 6, 8f, false);
        topVoiceStopBtn.Visible = false;
        topVoiceStopBtn.Click += delegate {
            if (onVoice != null) onVoice();
        };

        gearButton = MakePill(472, 7, 26, 24, "⚙", HudButtonVariant.Ghost, 6, 9.5f, false);
        gearButton.Click += delegate {
            SetGearExpanded(!gearExpanded);
        };

        closeButton = MakePill(502, 7, 24, 24, "×", HudButtonVariant.Ghost, 6, 10f, false);
        closeButton.Click += delegate {
            Hide();
        };

        steerInput = new TextBox {
            Left = InputSlotRect.Left + 10,
            Top = InputSlotRect.Top + 7,
            Width = InputSlotRect.Width - 20,
            BorderStyle = BorderStyle.None,
            BackColor = HudTheme.Surface,
            ForeColor = HudTheme.TextPrimary,
            Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular)
        };
        steerInput.GotFocus += delegate {
            inputFocused = true;
            Invalidate(Rectangle.Inflate(InputSlotRect, 3, 3));
        };
        steerInput.LostFocus += delegate {
            inputFocused = false;
            Invalidate(Rectangle.Inflate(InputSlotRect, 3, 3));
        };
        steerInput.TextChanged += delegate {
            bool hasText = steerInput.Text != null && steerInput.Text.Trim().Length > 0;
            sendButton.Variant = hasText ? HudButtonVariant.Tinted : HudButtonVariant.Subtle;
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

        peekButton = MakePill(368, 48, 54, 32, "看屏问", HudButtonVariant.Subtle, 8, 8.2f, false);
        peekButton.Visible = false;
        peekButton.Click += delegate { SubmitPeekAsk(); };

        sendButton = MakePill(426, 48, 44, 32, "纠偏", HudButtonVariant.Subtle, 8, 8.2f, false);
        sendButton.Visible = false;
        sendButton.Click += delegate { SubmitSteer(); };

        voiceButton = MakePill(474, 48, 52, 32, "语音", HudButtonVariant.Primary, 8, 8.2f, true);
        voiceButton.Visible = false;
        voiceButton.Click += delegate {
            if (onVoice != null) onVoice();
        };

        steerInput.Visible = false;

        alertBar = new HudAlertStrip {
            Left = 14,
            Top = 42,
            Width = HudWidth - 28,
            Height = 34,
            Visible = false
        };
        alertLabel = new Label {
            Left = 16,
            Top = 5,
            Width = HudWidth - 28 - 84,
            Height = 24,
            TextAlign = ContentAlignment.MiddleLeft,
            AutoEllipsis = true,
            ForeColor = Color.FromArgb(216, 226, 243),
            BackColor = Color.Transparent,
            Font = new Font("Microsoft YaHei UI", 8.4f, FontStyle.Regular),
            Text = ""
        };
        alertResumeBtn = MakePill(258, 5, 92, 24, "已处理 · 继续", HudButtonVariant.WarningSoft, 6, 8f, true);
        alertResumeBtn.Click += delegate { if (onControl != null) onControl("resume"); };
        alertGuideBtn = MakePill(356, 5, 86, 24, "切画圈引导", HudButtonVariant.Subtle, 6, 8f, false);
        alertGuideBtn.Click += delegate { if (onSetMode != null) onSetMode("guide"); };
        alertStopBtn = MakePill(448, 5, 54, 24, "停止", HudButtonVariant.DangerSoft, 6, 8f, false);
        alertStopBtn.Click += delegate { if (onControl != null) onControl("stop"); };
        alertClearBtn = MakePill(442, 5, 62, 24, "清除标注", HudButtonVariant.Ghost, 6, 8f, false);
        alertClearBtn.Visible = false;
        alertClearBtn.Click += delegate {
            bool hadAnswer = answerBanner.Length > 0;
            answerBanner = "";
            liveCaption = "";
            DesktopGuideOverlay.Clear();
            RefreshAlertBar();
            if (hadAnswer && onAnswerChanged != null) onAnswerChanged("");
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
        Controls.Add(topVoiceStopBtn);
        Controls.Add(gearButton);
        Controls.Add(closeButton);
        Controls.Add(steerInput);
        Controls.Add(peekButton);
        Controls.Add(sendButton);
        Controls.Add(voiceButton);
        Controls.Add(alertBar);

        MouseDown += StartDrag;
        stageLabel.MouseDown += StartDrag;
        metaLabel.MouseDown += StartDrag;
        alertBar.MouseDown += StartDrag;
        alertLabel.MouseDown += StartDrag;

        pulseTimer = new System.Windows.Forms.Timer { Interval = 85 };
        pulseTimer.Tick += delegate {
            if (!Visible) return;
            if (pulseUp) {
                pulseAlpha += 10;
                if (pulseAlpha >= 245) { pulseAlpha = 245; pulseUp = false; }
            } else {
                pulseAlpha -= 10;
                if (pulseAlpha <= 105) { pulseAlpha = 105; pulseUp = true; }
            }
            Invalidate(new Rectangle(10, 10, 24, 28));
        };
    }

    static HudPillControl MakePill(
        int left,
        int top,
        int width,
        int height,
        string text,
        HudButtonVariant variant,
        int radius,
        float fontSize,
        bool bold
    ) {
        return new HudPillControl {
            Left = left,
            Top = top,
            Width = width,
            Height = height,
            Text = text,
            Variant = variant,
            CornerRadius = radius,
            Font = new Font("Microsoft YaHei UI", fontSize, bold ? FontStyle.Bold : FontStyle.Regular)
        };
    }

    void AlignInputVertically() {
        int prefH = steerInput.PreferredHeight;
        if (prefH > 10 && prefH < InputSlotRect.Height) {
            steerInput.Top = InputSlotRect.Top + (InputSlotRect.Height - prefH) / 2;
        }
    }

    void SetGearExpanded(bool expand) {
        if (gearExpanded == expand) return;
        gearExpanded = expand;
        gearButton.Variant = gearExpanded ? HudButtonVariant.Tinted : HudButtonVariant.Ghost;
        steerInput.Visible = gearExpanded;
        modeButton.Visible = gearExpanded;
        speakButton.Visible = gearExpanded;
        peekButton.Visible = gearExpanded;
        sendButton.Visible = gearExpanded;
        voiceButton.Visible = gearExpanded;
        metaLabel.Visible = gearExpanded;
        stageLabel.Top = gearExpanded ? 6 : 10;
        if (!gearExpanded) ActiveControl = null;
        RefreshAlertBar();
        Invalidate();
    }

    void LayoutTopToolbar(bool hasActiveTask) {
        closeButton.Left = 502;
        gearButton.Left = 472;
        if (hasActiveTask) {
            pauseButton.Visible = true;
            stopButton.Visible = true;
            topVoiceStopBtn.Visible = false;
            stopButton.Left = 412;
            pauseButton.Left = 362;
            stageLabel.Width = 324;
            metaLabel.Width = 324;
        } else if (liveActive) {
            pauseButton.Visible = false;
            stopButton.Visible = false;
            topVoiceStopBtn.Visible = true;
            topVoiceStopBtn.Left = 412;
            stageLabel.Width = 374;
            metaLabel.Width = 374;
        } else {
            pauseButton.Visible = false;
            stopButton.Visible = false;
            topVoiceStopBtn.Visible = false;
            stageLabel.Width = 434;
            metaLabel.Width = 434;
        }
    }

    void StartDrag(object sender, MouseEventArgs e) {
        if (e.Button == MouseButtons.Left) {
            if (InputSlotRect.Contains(e.Location) && sender == this) {
                steerInput.Focus();
                return;
            }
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
        Action<string> speakHandler,
        Action<string> answerChangedHandler
    ) {
        onSteer = steerHandler;
        onPeekAsk = peekAskHandler;
        onSetMode = modeHandler;
        onControl = controlHandler;
        onVoice = voiceHandler;
        onSpeak = speakHandler;
        onAnswerChanged = answerChangedHandler;
    }

    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        AlignInputVertically();
        nativeRoundCorners = HudTheme.TryApplyNativeRoundCorners(Handle);
        ApplyRoundRegion();
        try { SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE); } catch { }
        try { SendMessageW(steerInput.Handle, 0x1501, new IntPtr(1), "输入问题点「看屏问」，或按 Enter 派单 / 纠偏"); } catch { }
    }

    void ApplyRoundRegion() {
        if (nativeRoundCorners) return;
        try {
            IntPtr rgn = CreateRoundRectRgn(0, 0, Width + 1, Height + 1, OuterRadius * 2, OuterRadius * 2);
            if (rgn != IntPtr.Zero) SetWindowRgn(Handle, rgn, true);
        } catch { }
    }

    public void FocusSteerInput() {
        try {
            SetGearExpanded(true);
            if (!Visible) Show();
            Activate();
            steerInput.Focus();
        } catch { }
    }

    public void DisplayAnswer(string text) {
        answerBanner = SkydiveHud.NormalizeSteerText(text);
        if (!Visible) Show();
        RefreshAlertBar();
        bool isPendingHint = answerBanner.StartsWith("正在看屏", StringComparison.Ordinal);
        if (!isPendingHint && answerBanner.Length > 0 && onAnswerChanged != null) {
            onAnswerChanged(answerBanner);
        }
        if (speakEnabled && onSpeak != null && answerBanner.Length > 0 && !isPendingHint) {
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
            voiceButton.Text = connecting ? "连接…" : "结束";
            voiceButton.Variant = connecting ? HudButtonVariant.WarningSoft : HudButtonVariant.DangerSoft;
            topVoiceStopBtn.Text = connecting ? "连接…" : "结束";
            topVoiceStopBtn.Variant = connecting ? HudButtonVariant.WarningSoft : HudButtonVariant.DangerSoft;
            if (!pulseTimer.Enabled) pulseTimer.Start();
        } else {
            voiceButton.Text = "语音";
            voiceButton.Variant = HudButtonVariant.Primary;
            topVoiceStopBtn.Visible = false;
        }

        ApplyState(currentState, false);
        Invalidate(new Rectangle(10, 10, 24, 28));
    }

    void RefreshAlertBar() {
        string st = currentState.Status ?? "";
        bool hasTask = currentState.TaskId != null && currentState.TaskId.Length > 0;
        bool needsAlert = hasTask && st == "NEEDS_USER";
        string displayText = answerBanner.Length > 0 ? answerBanner : (liveActive ? liveCaption : "");
        bool hasAnswer = displayText.Length > 0;

        if (needsAlert) {
            alertBar.Visible = true;
            alertBar.FillColor = HudTheme.WarnSurface;
            alertBar.BorderColor = HudTheme.WarnSoftBorder;
            alertBar.AccentBarColor = HudTheme.SemanticAmber;
            alertLabel.ForeColor = HudTheme.SemanticAmber;
            alertLabel.Width = HudWidth - 28 - 266;
            alertLabel.Text = String.IsNullOrEmpty(currentState.Stage) ? "检测到需确认步骤，请亲自处理后继续" : currentState.Stage;
            alertResumeBtn.Visible = true;
            alertGuideBtn.Visible = true;
            alertStopBtn.Visible = true;
            alertClearBtn.Visible = false;
            alertBar.Invalidate();
        } else if (hasAnswer) {
            alertBar.Visible = true;
            alertBar.FillColor = HudTheme.AlertSurface;
            alertBar.BorderColor = HudTheme.Hairline;
            alertBar.AccentBarColor = HudTheme.Accent;
            alertLabel.ForeColor = Color.FromArgb(222, 231, 245);
            alertLabel.Width = HudWidth - 28 - 86;
            alertLabel.Text = displayText;
            alertResumeBtn.Visible = false;
            alertGuideBtn.Visible = false;
            alertStopBtn.Visible = false;
            alertClearBtn.Visible = true;
            alertBar.Invalidate();
        } else {
            alertBar.Visible = false;
        }

        int bodyH = gearExpanded ? BaseHeight : CollapsedHeight;
        alertBar.Top = gearExpanded ? 88 : 40;
        int targetH = (needsAlert || hasAnswer) ? (bodyH + AlertOffset) : bodyH;
        if (Height != targetH) {
            Height = targetH;
            ApplyRoundRegion();
            Invalidate();
        }
    }

    public void ApplyState(SkydiveHudState state, bool autoReveal) {
        currentState = state ?? new SkydiveHudState();
        string st = currentState.Status ?? "";
        bool hasTask = currentState.TaskId != null && currentState.TaskId.Length > 0;
        bool active = hasTask && (st == "WAITING" || st == "RUNNING" || st == "PAUSED" || st == "NEEDS_USER");

        LayoutTopToolbar(active);

        string stageText = currentState.Stage ?? "";
        if (!active && liveActive) {
            stageText = SkydiveHud.LiveStageLabel(true, livePhase) + (!gearExpanded && currentState != null && liveWindowTitle.Length > 0 ? " · " + (liveWindowTitle.Length > 14 ? liveWindowTitle.Substring(0, 14) + "…" : liveWindowTitle) : "");
        } else if (stageText.Length == 0) {
            if (!hasTask) stageText = "小序实况副驾就绪";
            else if (st == "DONE") stageText = "任务已完成";
            else if (st == "CANCELED") stageText = "任务已停止";
            else if (st == "FAILED") stageText = "任务未完成";
            else stageText = "等待执行…";
        }
        stageLabel.Text = stageText;

        int maxWinChars = active ? 16 : 26;
        string winLabel = (!active && liveActive && liveWindowTitle.Length > 0) ? liveWindowTitle : (currentState.WindowTitle ?? "");
        if (winLabel.Length > maxWinChars) winLabel = winLabel.Substring(0, maxWinChars) + "…";
        string meta;
        if (!active && liveActive) {
            meta = (winLabel.Length > 0 ? "正在看：" + winLabel : "实时监听麦克风与当前窗口") + " · 随时开口插话";
        } else if (hasTask) {
            meta = String.Format("第 {0} 步", currentState.Step) + (winLabel.Length > 0 ? " · " + winLabel : "") + (currentState.SteerCount > 0 ? String.Format(" · 已纠偏 {0}", currentState.SteerCount) : "");
        } else {
            meta = "看屏提问、插话纠偏，或按 Ctrl+Shift+Space 语音沟通";
        }
        metaLabel.Text = meta;

        modeButton.Text = SkydiveHud.ModeLabel(currentState.ExecutionMode);
        pauseButton.Text = (st == "PAUSED" || st == "NEEDS_USER") ? "继续" : "暂停";
        pauseButton.Enabled = active;
        stopButton.Enabled = active;

        RefreshAlertBar();
        Invalidate();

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

        // 1. 深空墨黑微阶梯底色
        using (var bg = new LinearGradientBrush(
            new Rectangle(0, 0, Width, Math.Max(1, Height)),
            HudTheme.BgTop,
            HudTheme.BgBottom,
            LinearGradientMode.Vertical
        )) {
            g.FillRectangle(bg, 0, 0, Width, Height);
        }

        // 2. 圆角输入槽表面与聚焦态描边（仅在点击小齿轮展开时绘制）
        if (gearExpanded) {
            RectangleF inputBox = new RectangleF(InputSlotRect.X + 0.5f, InputSlotRect.Y + 0.5f, InputSlotRect.Width - 1f, InputSlotRect.Height - 1f);
            using (GraphicsPath inputPath = HudTheme.RoundRect(inputBox, 8f)) {
                using (var inputFill = new SolidBrush(HudTheme.Surface)) {
                    g.FillPath(inputFill, inputPath);
                }
                Color slotBorder = inputFocused
                    ? Color.FromArgb(175, HudTheme.Accent)
                    : HudTheme.HairlineStrong;
                using (var inputPen = new Pen(slotBorder, 1f)) {
                    g.DrawPath(inputPen, inputPath);
                }
            }
        }

        // 3. 窗体静谧 1px 发丝内描边与顶部微高光
        string st = currentState.Status ?? "";
        bool hasTask = currentState.TaskId != null && currentState.TaskId.Length > 0;
        bool needsUser = hasTask && st == "NEEDS_USER";
        Color shellBorder = needsUser
            ? Color.FromArgb(115, HudTheme.SemanticAmber)
            : Color.FromArgb(28, 255, 255, 255);
        float shellRadius = nativeRoundCorners ? 8f : OuterRadius;
        RectangleF shellBox = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
        using (GraphicsPath shellPath = HudTheme.RoundRect(shellBox, shellRadius))
        using (var borderPen = new Pen(shellBorder, 1f)) {
            g.DrawPath(borderPen, shellPath);
        }
        using (var topShinePen = new Pen(HudTheme.TopHighlight, 1f)) {
            g.DrawLine(topShinePen, 16, 1, Width - 16, 1);
        }

        // 4. 左侧语义呼吸光点（8px 核心 + 16px 柔晕）
        Color dotBase;
        bool pulsing = false;
        bool activeTask = hasTask && (st == "WAITING" || st == "RUNNING" || st == "PAUSED" || st == "NEEDS_USER");
        if (activeTask && (st == "RUNNING" || st == "WAITING")) {
            dotBase = HudTheme.Accent;
            pulsing = true;
        } else if (activeTask && (st == "NEEDS_USER" || st == "PAUSED")) {
            dotBase = HudTheme.SemanticAmber;
        } else if (liveActive) {
            pulsing = true;
            if (String.Equals(livePhase, "speaking", StringComparison.OrdinalIgnoreCase)) dotBase = HudTheme.Accent;
            else if (String.Equals(livePhase, "connecting", StringComparison.OrdinalIgnoreCase) ||
                     String.Equals(livePhase, "thinking", StringComparison.OrdinalIgnoreCase)) dotBase = HudTheme.SemanticAmber;
            else dotBase = HudTheme.SemanticGreen;
        } else if (st == "DONE") {
            dotBase = HudTheme.SemanticGreen;
        } else if (st == "FAILED" || st == "CANCELED") {
            dotBase = HudTheme.SemanticDanger;
        } else {
            dotBase = HudTheme.TextMuted;
        }

        int coreAlpha = pulsing ? pulseAlpha : 220;
        int haloAlpha = pulsing ? Math.Max(18, pulseAlpha / 5) : 24;
        float dotTop = gearExpanded ? 18f : 15f;
        using (var haloBrush = new SolidBrush(Color.FromArgb(haloAlpha, dotBase))) {
            g.FillEllipse(haloBrush, 12f, dotTop - 4f, 16f, 16f);
        }
        using (var dotBrush = new SolidBrush(Color.FromArgb(coreAlpha, dotBase))) {
            g.FillEllipse(dotBrush, 16f, dotTop, 8f, 8f);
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

    /// <summary>当看屏问答产生新答复或用户点击清除标注时通知宿主同步至工作台首页歌词舞台。</summary>
    public static event Action<string> AnswerChanged;

    static void NotifyAnswerChanged(string text) {
        Action<string> handler = AnswerChanged;
        if (handler != null) {
            try { handler(text ?? ""); } catch { }
        }
    }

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
                    hudForm.BindHandlers(savedSteer, savedPeekAsk, savedMode, savedControl, savedVoice, savedSpeak, NotifyAnswerChanged);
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
                    hudForm.BindHandlers(onSteer, onPeekAsk, onSetMode, onControl, onVoice, onSpeak, NotifyAnswerChanged);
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

/// <summary>主屏顶部正中置顶的 AI 桌面运行状态条：对齐 XUTI 暗夜静谧规范，不抢焦点、对截屏隐身、支持人工接管与 Esc 退出提示。</summary>
sealed class AiAutomationBannerForm : Form {
    const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
    const int BannerHeight = 40;
    const int BannerWidth = 604;

    [DllImport("user32.dll")]
    static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    [DllImport("gdi32.dll")]
    static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int widthEllipse, int heightEllipse);

    [DllImport("user32.dll")]
    static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);

    readonly System.Windows.Forms.Timer pulseTimer;
    readonly Label statusLabel;
    readonly HudPillControl takeoverButton;
    readonly HudPillControl resumeButton;
    readonly HudPillControl exitButton;

    Action onTakeover;
    Action onResume;
    Action onExit;
    bool takenOver;
    bool childSession;
    bool nativeRoundCorners;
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
        SetStyle(
            ControlStyles.AllPaintingInWmPaint |
            ControlStyles.OptimizedDoubleBuffer |
            ControlStyles.ResizeRedraw |
            ControlStyles.UserPaint,
            true
        );
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        BackColor = HudTheme.BgBottom;
        ForeColor = HudTheme.TextPrimary;
        Font = new Font("Microsoft YaHei UI", 9.2f, FontStyle.Regular);

        Rectangle area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1280, 720);
        Width = Math.Min(BannerWidth, Math.Max(360, area.Width - 24));
        Height = BannerHeight;
        RepositionTopCenter();

        statusLabel = new Label {
            Left = 34,
            Top = 8,
            Width = Width - 140,
            Height = 24,
            TextAlign = ContentAlignment.MiddleLeft,
            AutoEllipsis = true,
            ForeColor = HudTheme.TextPrimary,
            BackColor = Color.Transparent,
            Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold),
            Text = AiAutomationBanner.BuildBannerText(false, false)
        };

        takeoverButton = new HudPillControl {
            Left = Width - 94,
            Top = 7,
            Width = 82,
            Height = 26,
            Text = "人工接管",
            Variant = HudButtonVariant.Primary,
            CornerRadius = 7,
            Font = new Font("Microsoft YaHei UI", 8.4f, FontStyle.Bold)
        };
        takeoverButton.Click += delegate { if (onTakeover != null) onTakeover(); };

        resumeButton = new HudPillControl {
            Left = Width - 152,
            Top = 7,
            Width = 78,
            Height = 26,
            Text = "交回 AI",
            Variant = HudButtonVariant.Tinted,
            CornerRadius = 7,
            Visible = false,
            Font = new Font("Microsoft YaHei UI", 8.4f, FontStyle.Bold)
        };
        resumeButton.Click += delegate { if (onResume != null) onResume(); };

        exitButton = new HudPillControl {
            Left = Width - 68,
            Top = 7,
            Width = 56,
            Height = 26,
            Text = "退出",
            Variant = HudButtonVariant.DangerSoft,
            CornerRadius = 7,
            Visible = false,
            Font = new Font("Microsoft YaHei UI", 8.4f, FontStyle.Regular)
        };
        exitButton.Click += delegate { if (onExit != null) onExit(); };

        Controls.Add(statusLabel);
        Controls.Add(takeoverButton);
        Controls.Add(resumeButton);
        Controls.Add(exitButton);

        pulseTimer = new System.Windows.Forms.Timer { Interval = 90 };
        pulseTimer.Tick += delegate {
            if (!Visible) return;
            if (pulseUp) {
                pulseAlpha += 12;
                if (pulseAlpha >= 250) { pulseAlpha = 250; pulseUp = false; }
            } else {
                pulseAlpha -= 12;
                if (pulseAlpha <= 115) { pulseAlpha = 115; pulseUp = true; }
            }
            Invalidate(new Rectangle(0, 0, 32, Height));
        };
    }

    void ApplyChromeAndExcludeCapture() {
        try {
            SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE);
        } catch { }
        if (!nativeRoundCorners) {
            nativeRoundCorners = HudTheme.TryApplyNativeRoundCorners(Handle);
        }
        if (!nativeRoundCorners) {
            try {
                IntPtr rgn = CreateRoundRectRgn(0, 0, Width + 1, Height + 1, 20, 20);
                if (rgn != IntPtr.Zero) SetWindowRgn(Handle, rgn, true);
            } catch { }
        }
    }

    void RepositionTopCenter() {
        Rectangle area = Screen.PrimaryScreen != null ? Screen.PrimaryScreen.WorkingArea : new Rectangle(0, 0, 1280, 720);
        int targetW = Math.Min(BannerWidth, Math.Max(360, area.Width - 24));
        if (Width != targetW) {
            Width = targetW;
            if (takeoverButton != null) takeoverButton.Left = Width - 94;
            if (resumeButton != null) resumeButton.Left = Width - 152;
            if (exitButton != null) exitButton.Left = Width - 68;
            if (statusLabel != null) statusLabel.Width = takenOver ? Math.Max(120, Width - 196) : Math.Max(120, Width - 138);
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
        statusLabel.Width = takenOver ? Math.Max(120, Width - 196) : Math.Max(120, Width - 138);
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
        Color accent = takenOver ? HudTheme.SemanticAmber : HudTheme.Accent;
        using (var bg = new LinearGradientBrush(
            new Rectangle(0, 0, Width, Math.Max(1, Height)),
            HudTheme.BgTop,
            HudTheme.BgBottom,
            LinearGradientMode.Vertical
        )) {
            g.FillRectangle(bg, 0, 0, Width, Height);
        }
        Color borderCol = takenOver ? Color.FromArgb(110, HudTheme.SemanticAmber) : Color.FromArgb(28, 255, 255, 255);
        float rad = nativeRoundCorners ? 8f : 10f;
        using (var borderPen = new Pen(borderCol, 1f))
        using (var path = HudTheme.RoundRect(new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f), rad)) {
            g.DrawPath(borderPen, path);
        }
        using (var haloBrush = new SolidBrush(Color.FromArgb(Math.Max(22, pulseAlpha / 4), accent))) {
            g.FillEllipse(haloBrush, 10f, 12f, 16f, 16f);
        }
        using (var dotBrush = new SolidBrush(Color.FromArgb(pulseAlpha, accent))) {
            g.FillEllipse(dotBrush, 14f, 16f, 8f, 8f);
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
