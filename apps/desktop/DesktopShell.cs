using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace XutiDesktop {
static partial class ShellPolicy {
    public const string Origin = "https://vip-web-production.up.railway.app";
    public const string SetupPath = "/my-workspace?assistant=desktop&connect=1";
    public static bool Trusted(string value) {
        Uri uri;
        return Uri.TryCreate(value,UriKind.Absolute,out uri) && uri.Scheme=="https" &&
            uri.Host==new Uri(Origin).Host && uri.Port==443 && uri.UserInfo.Length==0;
    }
    public static bool WebAddress(string value) {
        Uri uri;
        return value!=null && value.Length<=4096 && !value.Any(Char.IsControl) &&
            Uri.TryCreate(value,UriKind.Absolute,out uri) && uri.Scheme=="https" &&
            uri.Host.Length>0 && uri.UserInfo.Length==0;
    }
    public static bool IsFiniteNumber(object value) {
        if(value is int || value is long || value is double || value is float || value is decimal) {
            double num=Convert.ToDouble(value);
            return !Double.IsNaN(num) && !Double.IsInfinity(num);
        }
        return false;
    }
    public static Dictionary<string,object> Message(string source,string current,string raw) {
        if(!Trusted(source)||!Trusted(current)||raw==null||raw.Length>262144) throw new Exception("不支持的客户端请求");
        var parser=new JavaScriptSerializer { MaxJsonLength=262144, RecursionLimit=16 };
        var d=AssistantForm.D(parser.DeserializeObject(raw));
        string channel=AssistantForm.S(d,"channel"), action=AssistantForm.S(d,"action");
        bool localSession=action.StartsWith("local-session-",StringComparison.Ordinal)||action=="local-jst-export"||action=="local-compass-download";
        if(channel=="xuti-desktop" && action.StartsWith("workspace-",StringComparison.Ordinal)){
            if(raw.Length>8192 || new Uri(source).AbsolutePath!="/my-workspace" ||
                new Uri(current).AbsolutePath!="/my-workspace")throw new InvalidOperationException("请从我的工作台使用独立任务。");
            IndependentBrowser.Validate(d,action);return d;
        }
        if(action!="local-jst-export" && raw.Length>4096) throw new Exception("不支持的客户端请求");
        bool localMedia=new[]{"media-index-open","media-index-page","media-index-preview","media-index-file","media-index-excerpt"}.Contains(action);
        bool embedded=new[]{"embedded-browser-sync","embedded-browser-navigate","embedded-browser-hide"}.Contains(action);
        bool competitorCollect=action.StartsWith("competitor-collect-",StringComparison.Ordinal);
        if(channel!="xuti-desktop"||(!localSession&&!localMedia&&!embedded&&!competitorCollect&&!new[]{"status","pair","authorize","show-tasks","open-local-browser","pick-local-folder","theme"}.Contains(action))) throw new Exception("不支持的客户端请求");
        if(localSession) {
            LocalSessionPolicy.ValidateMessage(d,action,source,current);
            return d;
        }
        if(competitorCollect) {
            CompetitorCollector.ValidateMessage(d,action,source,current);
            return d;
        }
        if(localMedia) {
            Guid mediaRequest;
            if(!Guid.TryParseExact(AssistantForm.S(d,"id"),"D",out mediaRequest))throw new Exception("请求无效");
            LocalMediaIndex.ValidateAction(d,action,source,current);
            return d;
        }
        if(embedded) {
            Guid reqId;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out reqId)) throw new Exception("请求无效");
            if(action=="embedded-browser-hide") {
                if(d.Keys.Any(k=>!new[]{"channel","action","id"}.Contains(k))) throw new Exception("请求无效");
                return d;
            }
            if(action=="embedded-browser-sync") {
                if(d.Keys.Any(k=>!new[]{"channel","action","id","visible","x","y","width","height","url"}.Contains(k))) throw new Exception("请求无效");
                if(!d.ContainsKey("visible")||!(d["visible"] is bool)) throw new Exception("显示状态无效");
                bool vis=(bool)d["visible"];
                if(vis) {
                    foreach(string coord in new[]{"x","y","width","height"}) {
                        if(!d.ContainsKey(coord)||!IsFiniteNumber(d[coord])) throw new Exception("区域坐标无效");
                    }
                    double x=Convert.ToDouble(d["x"]), y=Convert.ToDouble(d["y"]), w=Convert.ToDouble(d["width"]), h=Convert.ToDouble(d["height"]);
                    if(x<-4096||x>8192||y<-4096||y>8192||w<100||w>8192||h<100||h>8192) throw new Exception("内嵌区域尺寸超出范围");
                }
                if(d.ContainsKey("url") && (!(d["url"] is string) || !WebAddress((string)d["url"]))) throw new Exception("仅支持 HTTPS 网页地址。");
                return d;
            }
            if(d.Keys.Any(k=>!new[]{"channel","action","id","url","command"}.Contains(k))) throw new Exception("请求无效");
            if(!d.ContainsKey("url") && !d.ContainsKey("command")) throw new Exception("导航请求无效");
            if(d.ContainsKey("url") && (!(d["url"] is string) || !WebAddress((string)d["url"]))) throw new Exception("仅支持 HTTPS 网页地址。");
            if(d.ContainsKey("command") && !new[]{"back","forward","reload","new-tab","popout"}.Contains(AssistantForm.S(d,"command"))) throw new Exception("不支持的浏览器指令");
            return d;
        }
        if(action=="theme") {
            if(d.Keys.Any(k=>!new[]{"channel","action","value"}.Contains(k))||!new[]{"light","dark"}.Contains(AssistantForm.S(d,"value"))) throw new Exception("主题无效");
        } else {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id","code","deviceId","url"}.Contains(k))) throw new Exception("请求无效");
            if(action=="pair"&&!Regex.IsMatch(AssistantForm.S(d,"code"),"^[a-f0-9]{32}$")) throw new Exception("配对码无效");
            if(action!="pair"&&d.ContainsKey("code")) throw new Exception("请求无效");
            if(action=="authorize"&&!Guid.TryParse(AssistantForm.S(d,"deviceId"),out id)) throw new Exception("设备无效");
            if(action!="authorize"&&d.ContainsKey("deviceId")) throw new Exception("请求无效");
            if(action=="pick-local-folder"&&d.Keys.Any(k=>!new[]{"channel","action","id"}.Contains(k))) throw new Exception("请求无效");
            if(d.ContainsKey("url")&&(action!="open-local-browser"||!(d["url"] is string)||!WebAddress((string)d["url"]))) throw new Exception("仅支持 HTTPS 网页地址。");
        }
        return d;
    }
    public static int SelfTest() {
        try {
            if(!Trusted(Origin+"/my-workspace")||!WebAddress("https://www.erp321.com/epaas"))throw new Exception("Expected valid origin");
            foreach(string uri in new[]{"http://vip-web-production.up.railway.app","https://vip-web-production.up.railway.app.evil.test","https://vip-web-production.up.railway.app:444","https://evil@vip-web-production.up.railway.app","file:///C:/private","javascript:alert(1)"})if(Trusted(uri))throw new Exception("Invalid origin accepted");
            foreach(string uri in new[]{"file:///C:/private","javascript:alert(1)","data:text/html,hello","http://localhost/","https://a:b@example.com"})if(WebAddress(uri))throw new Exception("Invalid navigation accepted");
            var j=new JavaScriptSerializer();
            string valid=j.Serialize(new{channel="xuti-desktop",action="status",id=Guid.NewGuid().ToString()});
            Message(Origin,Origin,valid);
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="authorize",id=Guid.NewGuid().ToString(),deviceId=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="open-local-browser",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="open-local-browser",id=Guid.NewGuid().ToString(),url="https://example.com/"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="pick-local-folder",id=Guid.NewGuid().ToString()}));
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="pick-local-folder",id=Guid.NewGuid().ToString(),url="https://example.com/"})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid folder picker request accepted");
            }
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="open-local-browser",id=Guid.NewGuid().ToString(),url="file:///C:/private"}),j.Serialize(new{channel="xuti-desktop",action="status",id=Guid.NewGuid().ToString(),url="https://example.com/"})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid local browser request accepted");
            }
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="authorize",id=Guid.NewGuid().ToString()}),j.Serialize(new{channel="xuti-desktop",action="authorize",id=Guid.NewGuid().ToString(),deviceId="wrong"}),j.Serialize(new{channel="xuti-desktop",action="status",id=Guid.NewGuid().ToString(),deviceId=Guid.NewGuid().ToString()})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid authorization request accepted");
            }
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="shell",id=Guid.NewGuid().ToString()}),j.Serialize(new{channel="xuti-desktop",action="pair",id=Guid.NewGuid().ToString(),code="bad"}),j.Serialize(new{channel="xuti-desktop",action="status",id=Guid.NewGuid().ToString(),token="private"})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid bridge message accepted");
            }
            bool denied=false;try{Message("https://example.com",Origin,valid);}catch{denied=true;}if(!denied)throw new Exception("External page bridge accepted");
            DesktopRelease.SelfTest();
            var media=j.Serialize(new{channel="xuti-desktop",action="media-index-open",id=Guid.NewGuid().ToString()});
            Message(Origin+"/aigc",Origin+"/aigc?view=video",media);
            denied=false;try{Message(Origin+"/aigc",Origin+"/my-workspace",media);}catch{denied=true;}
            if(!denied)throw new Exception("Local media bridge escaped AIGC.");
            var rawPath=j.Serialize(new{channel="xuti-desktop",action="media-index-open",id=Guid.NewGuid().ToString(),path="C:\\private"});
            denied=false;try{Message(Origin+"/aigc",Origin+"/aigc",rawPath);}catch{denied=true;}
            if(!denied)throw new Exception("Local media accepted a raw path.");
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="embedded-browser-sync",id=Guid.NewGuid().ToString(),visible=true,x=120,y=80,width=640,height=480,url="https://example.com/"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="embedded-browser-navigate",id=Guid.NewGuid().ToString(),command="new-tab"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="embedded-browser-hide",id=Guid.NewGuid().ToString()}));
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="embedded-browser-sync",id=Guid.NewGuid().ToString(),visible=true,x=0,y=0,width=10,height=10}),j.Serialize(new{channel="xuti-desktop",action="embedded-browser-navigate",id=Guid.NewGuid().ToString(),url="file:///C:/a"}),j.Serialize(new{channel="xuti-desktop",action="embedded-browser-navigate",id=Guid.NewGuid().ToString(),command="eval"})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid embedded browser message accepted");
            }
            string compOrigin=Origin+"/analytics/competitors", compRunId=Guid.NewGuid().ToString("D");
            Message(compOrigin,compOrigin,j.Serialize(new{channel="xuti-desktop",action="competitor-collect-ping",id=Guid.NewGuid().ToString("D"),runId=compRunId}));
            Message(compOrigin,compOrigin,j.Serialize(new{channel="xuti-desktop",action="competitor-collect-navigate",id=Guid.NewGuid().ToString("D"),runId=compRunId,url="https://detail.vip.com/detail-1-2.html"}));
            Message(Origin+"/products",Origin+"/products",j.Serialize(new{channel="xuti-desktop",action="competitor-collect-release",id=Guid.NewGuid().ToString("D"),runId=compRunId}));
            foreach(string bad in new[]{
                j.Serialize(new{channel="xuti-desktop",action="competitor-collect-ping",id=Guid.NewGuid().ToString("D"),runId=compRunId}),
                j.Serialize(new{channel="xuti-desktop",action="competitor-collect-navigate",id=Guid.NewGuid().ToString("D"),runId=compRunId,url="https://evil.test/"})
            }) {
                bool rejected=false;try{Message(Origin+"/my-workspace",Origin+"/my-workspace",bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid competitor collector message accepted");
            }
            LocalMediaIndex.SelfTest();
            CompetitorCollector.SelfTest();
            SplashOverlay.SelfTest();
            DesktopUpdater.SelfTest();
            LocalSessionHub.SelfTest();
            IndependentBrowser.SelfTest();
            FileInventory.SelfTest();
            var rectNormal=DesktopShell.ComputeClientBoundsForNcCalcSize(100,100,1440,1000,false,8,8);
            if(rectNormal.Left!=100 || rectNormal.Top!=100 || rectNormal.Right!=1440 || rectNormal.Bottom!=1000)throw new Exception("Normal window should remove left/right/bottom non-client borders");
            var rectMax=DesktopShell.ComputeClientBoundsForNcCalcSize(-8,-8,1928,1088,true,8,8);
            if(rectMax.Left!=0 || rectMax.Top!=0 || rectMax.Right!=1920 || rectMax.Bottom!=1080)throw new Exception("Maximized window should inset frame margins evenly");
            if(DesktopShell.HitTestResizeBorder(new Point(2,500),new Size(1200,900),false)!=10)throw new Exception("Left border hit test failed");
            if(DesktopShell.HitTestResizeBorder(new Point(600,898),new Size(1200,900),false)!=15)throw new Exception("Bottom border hit test failed");
            using(var probe=new TitleBarStrip(new Form())) {
                using(var bmp=probe.RenderArgbSurface(1200,34)) {
                    if(bmp.Width!=1200 || bmp.Height!=34)throw new Exception("Invalid title bar glass surface");
                    var px=bmp.GetPixel(600,10);
                    if(px.A<=0 || px.A>=255)throw new Exception("Expected translucent alpha on title bar surface");
                }
            }
            Console.WriteLine("Desktop origin, navigation, bridge and release validation: passed");return 0;
        } catch(Exception e){Console.WriteLine(e.Message);return 1;}
    }
}

static class DesktopRelease {
    public const string FeedUrl = ShellPolicy.Origin + "/downloads/xuti-desktop-release.json";
    public const string DownloadUrl = ShellPolicy.Origin + "/downloads/xuti-desktop.zip";
    const int MaxFeedBytes = 4096;

    public static HttpClient CreateClient() {
        return new HttpClient(new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false }) {
            Timeout=TimeSpan.FromSeconds(10), MaxResponseContentBufferSize=MaxFeedBytes
        };
    }
    public static async Task<Version> ReadLatestAsync(HttpClient client,CancellationToken cancellation) {
        using(var request=new HttpRequestMessage(HttpMethod.Get,FeedUrl)) {
            request.Headers.CacheControl=new System.Net.Http.Headers.CacheControlHeaderValue { NoCache=true };
            using(var response=await client.SendAsync(request,HttpCompletionOption.ResponseContentRead,cancellation).ConfigureAwait(false)) {
                if(response.StatusCode!=HttpStatusCode.OK || response.Content==null)return null;
                var bytes=await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                if(bytes.Length>MaxFeedBytes)return null;
                return ParseFeed(System.Text.Encoding.UTF8.GetString(bytes));
            }
        }
    }
    static Version ParseFeed(string body) {
        try {
            var data=new JavaScriptSerializer { MaxJsonLength=MaxFeedBytes, RecursionLimit=8 }.DeserializeObject(body) as Dictionary<string,object>;
            object field;
            if(data==null || !data.TryGetValue("version",out field))return null;
            string text=field as string;
            Version version;
            if(text==null || !Regex.IsMatch(text,@"\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z") || !Version.TryParse(text,out version))return null;
            return version;
        } catch(ArgumentException) { return null; } catch(InvalidOperationException) { return null; }
    }
    public static void SelfTest() {
        var actual=ParseFeed("{\"version\":\"1.10.0\",\"url\":\"https://example.com/ignored\"}");
        if(actual==null || actual.CompareTo(new Version(1,9,99))<=0)throw new Exception("Invalid desktop release ordering");
        foreach(string invalid in new[]{"{}","[]","<html>","{\"version\":1}","{\"version\":\"1.2\"}","{\"version\":\"01.2.3\"}","{\"version\":\"1.2.3-beta\"}","{\"version\":\"1.2.3.4\"}"})
            if(ParseFeed(invalid)!=null)throw new Exception("Malformed desktop release accepted");
    }
}

static class ShellStyle {
    public static Button Button(string text,Action click) {
        var b=new Button{Text=text,AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,FlatStyle=FlatStyle.Flat,Padding=new Padding(12,7,12,7),Margin=new Padding(3,0,3,0),Cursor=Cursors.Hand};
        b.FlatAppearance.BorderSize=0;b.Click+=(s,e)=>click();return b;
    }
    public static void Apply(Control c,bool dark) {
        c.BackColor=dark?Color.FromArgb(25,27,34):Color.FromArgb(248,249,253);
        c.ForeColor=dark?Color.FromArgb(224,229,247):Color.FromArgb(40,48,72);
        if(c is TextBox || c is ComboBox) c.BackColor=dark?Color.FromArgb(35,39,50):Color.White;
        if(c is Button){var b=(Button)c;b.FlatStyle=FlatStyle.Flat;b.FlatAppearance.BorderColor=dark?Color.FromArgb(60,66,92):Color.FromArgb(221,225,244);}
        foreach(Control child in c.Controls) if(!(child is WebView2) && !(child is SplashOverlay) && !(child is TitleBarStrip)) Apply(child,dark);
    }
}

/// <summary>现代圆角卡片风格多级下拉快捷菜单渲染器（自适应亮/暗双主题）。</summary>
sealed class QuickMenuRenderer : ToolStripProfessionalRenderer {
    bool dark;
    public QuickMenuRenderer(bool isDark) { dark=isDark; RoundedEdges=false; }
    public void SetDark(bool isDark) { dark=isDark; }
    static GraphicsPath RoundedRect(Rectangle bounds,int radius) {
        int d=radius*2;
        var path=new GraphicsPath();
        path.AddArc(bounds.X,bounds.Y,d,d,180,90);
        path.AddArc(bounds.Right-d,bounds.Y,d,d,270,90);
        path.AddArc(bounds.Right-d,bounds.Bottom-d,d,d,0,90);
        path.AddArc(bounds.X,bounds.Bottom-d,d,d,90,90);
        path.CloseFigure();
        return path;
    }
    protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) {
        Color bg=dark?Color.FromArgb(22,25,34):Color.FromArgb(250,251,254);
        using(var b=new SolidBrush(bg)) e.Graphics.FillRectangle(b,e.AffectedBounds);
    }
    protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) {
        Color border=dark?Color.FromArgb(56,64,84):Color.FromArgb(222,228,240);
        var rect=new Rectangle(0,0,e.AffectedBounds.Width-1,e.AffectedBounds.Height-1);
        using(var p=new Pen(border,1f)) e.Graphics.DrawRectangle(p,rect);
    }
    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e) {
        if(!e.Item.Enabled)return;
        if(e.Item.Selected || e.Item.Pressed) {
            e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
            Color hover=dark?Color.FromArgb(46,54,74):Color.FromArgb(238,242,250);
            var rect=new Rectangle(6,2,Math.Max(1,e.Item.Bounds.Width-12),Math.Max(1,e.Item.Bounds.Height-4));
            using(var path=RoundedRect(rect,6))
            using(var b=new SolidBrush(hover)) e.Graphics.FillPath(b,path);
        }
    }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        if(!e.Item.Enabled) {
            e.TextColor=dark?Color.FromArgb(132,142,164):Color.FromArgb(122,132,148);
        } else {
            e.TextColor=dark?Color.FromArgb(238,242,252):Color.FromArgb(31,35,41);
        }
        base.OnRenderItemText(e);
    }
    protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e) {
        Color line=dark?Color.FromArgb(46,52,68):Color.FromArgb(234,237,242);
        int y=e.Item.Height/2;
        using(var p=new Pen(line,1f)) e.Graphics.DrawLine(p,10,y,e.Item.Width-10,y);
    }
    protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e) {
        e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
        Color c=dark?Color.FromArgb(156,166,186):Color.FromArgb(134,144,156);
        int cx=e.ArrowRectangle.Left+e.ArrowRectangle.Width/2;
        int cy=e.ArrowRectangle.Top+e.ArrowRectangle.Height/2;
        using(var p=new Pen(c,1.35f){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round}) {
            e.Graphics.DrawLines(p,new[]{new Point(cx-2,cy-4),new Point(cx+2,cy),new Point(cx-2,cy+4)});
        }
    }
}

/// <summary>桌面端自定义磨砂透明顶栏：配合 DWM 玻璃扩展框架与 32 位预乘 Alpha DIB 合成实现真正亚克力透明顶栏。</summary>
sealed class TitleBarStrip : Panel {
    const int DwmwaWindowCornerPreference=33;
    const int DwmwcpRound=2;
    [DllImport("dwmapi.dll",ExactSpelling=true)]
    static extern int DwmSetWindowAttribute(IntPtr hwnd,int attribute,ref int value,int size);
    [DllImport("user32.dll",ExactSpelling=true)] static extern bool ReleaseCapture();
    [DllImport("user32.dll",EntryPoint="SendMessageW",ExactSpelling=true)] static extern IntPtr SendMessage(IntPtr hWnd,int msg,IntPtr wParam,IntPtr lParam);
    [DllImport("gdi32.dll",ExactSpelling=true)] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll",ExactSpelling=true)] static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll",ExactSpelling=true)] static extern IntPtr SelectObject(IntPtr hdc,IntPtr hgdiobj);
    [DllImport("gdi32.dll",ExactSpelling=true)] static extern bool DeleteObject(IntPtr hObject);
    [DllImport("gdi32.dll",ExactSpelling=true)] static extern bool BitBlt(IntPtr hdcDest,int xDest,int yDest,int wDest,int hDest,IntPtr hdcSrc,int xSrc,int ySrc,int rop);
    [DllImport("gdi32.dll",ExactSpelling=true)] static extern IntPtr CreateDIBSection(IntPtr hdc,ref BitmapInfo pbmi,uint usage,out IntPtr ppvBits,IntPtr hSection,uint offset);
    [StructLayout(LayoutKind.Sequential)]
    struct BitmapInfoHeader {
        public int biSize, biWidth, biHeight;
        public short biPlanes, biBitCount;
        public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct BitmapInfo {
        public BitmapInfoHeader bmiHeader;
        public int bmiColors;
    }
    const int SrcCopy=0x00CC0020;
    const int WmNclButtonDown=0x00A1;
    static readonly IntPtr HtCaption=new IntPtr(2);

    readonly Form owner;
    readonly QuickMenuRenderer menuRenderer;
    readonly ContextMenuStrip quickMenu;
    readonly ToolStripMenuItem checkUpdateItem;
    readonly ToolStripMenuItem versionItem;
    bool dark=true;
    bool maximized;
    int hoverZone=-1; // 0=menu, 1=min, 2=max, 3=close
    bool menuOpen;
    long lastMenuClosedTicks;

    public event Action NewChatRequested;
    public event Action NewProjectRequested;
    public event Action<string> ManualRequested;
    public event Action CheckUpdateRequested;

    public TitleBarStrip(Form host) {
        owner=host;
        Dock=DockStyle.Top;
        Height=34;
        DoubleBuffered=true;
        SetStyle(ControlStyles.AllPaintingInWmPaint|ControlStyles.UserPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);

        menuRenderer=new QuickMenuRenderer(true);
        quickMenu=CreateStyledMenu();
        quickMenu.Opening+=(s,e)=>{menuOpen=true;Invalidate();};
        quickMenu.Closed+=(s,e)=>{menuOpen=false;lastMenuClosedTicks=DateTime.UtcNow.Ticks;Invalidate();};

        var fileItem=CreateItem("文件",null);
        var fileSub=CreateDropDown();
        fileSub.Items.Add(CreateItem("新建会话",()=>{if(NewChatRequested!=null)NewChatRequested();}));
        fileSub.Items.Add(CreateItem("创建项目",()=>{if(NewProjectRequested!=null)NewProjectRequested();}));
        fileItem.DropDown=fileSub;

        var manualItem=CreateItem("使用手册",()=>{if(ManualRequested!=null)ManualRequested("/help");});

        versionItem=CreateItem("版本 "+ShellPolicy.Version,null);
        versionItem.Enabled=false;

        checkUpdateItem=CreateItem("检查更新",()=>{if(CheckUpdateRequested!=null)CheckUpdateRequested();});

        quickMenu.Items.Add(fileItem);
        quickMenu.Items.Add(manualItem);
        quickMenu.Items.Add(new ToolStripSeparator{Margin=new Padding(0,4,0,4)});
        quickMenu.Items.Add(versionItem);
        quickMenu.Items.Add(checkUpdateItem);

        ApplyTheme(true);
    }

    ContextMenuStrip CreateStyledMenu() {
        var menu=new ContextMenuStrip {
            ShowImageMargin=false,
            ShowCheckMargin=false,
            Renderer=menuRenderer,
            Padding=new Padding(0,6,0,6),
            Font=new Font("Microsoft YaHei UI",9.5f),
            AutoSize=true,
            MinimumSize=new Size(184,0)
        };
        menu.HandleCreated+=(s,e)=>ApplyRoundedCorner(menu.Handle);
        return menu;
    }

    ToolStripDropDownMenu CreateDropDown() {
        var sub=new ToolStripDropDownMenu {
            ShowImageMargin=false,
            ShowCheckMargin=false,
            Renderer=menuRenderer,
            Padding=new Padding(0,6,0,6),
            Font=new Font("Microsoft YaHei UI",9.5f),
            AutoSize=true,
            MinimumSize=new Size(164,0)
        };
        sub.HandleCreated+=(s,e)=>ApplyRoundedCorner(sub.Handle);
        return sub;
    }

    static void ApplyRoundedCorner(IntPtr hwnd) {
        try {
            int pref=DwmwcpRound;
            DwmSetWindowAttribute(hwnd,DwmwaWindowCornerPreference,ref pref,sizeof(int));
        } catch {}
    }

    static ToolStripMenuItem CreateItem(string text,Action onClick) {
        var item=new ToolStripMenuItem(text) {
            AutoSize=false,
            Height=34,
            Width=184,
            Padding=new Padding(10,0,10,0),
            TextAlign=ContentAlignment.MiddleLeft
        };
        if(onClick!=null) item.Click+=(s,e)=>onClick();
        return item;
    }

    public void ApplyTheme(bool isDark) {
        dark=isDark;
        BackColor=Color.Black;
        menuRenderer.SetDark(dark);
        quickMenu.Invalidate(true);
        Invalidate();
    }

    public void SyncWindowState(bool isMaximized) {
        if(maximized==isMaximized)return;
        maximized=isMaximized;
        Invalidate();
    }

    public void SetUpdateChecking(bool checking) {
        checkUpdateItem.Text=checking?"正在检查更新…":"检查更新";
        checkUpdateItem.Enabled=!checking;
    }

    Rectangle MenuButtonRect() { return new Rectangle(6,3,36,Math.Max(20,Height-6)); }
    Rectangle CloseRect() { return new Rectangle(Width-46,0,46,Height); }
    Rectangle MaxRect() { return new Rectangle(Width-92,0,46,Height); }
    Rectangle MinRect() { return new Rectangle(Width-138,0,46,Height); }

    int HitZone(Point pt) {
        if(MenuButtonRect().Contains(pt))return 0;
        if(MinRect().Contains(pt))return 1;
        if(MaxRect().Contains(pt))return 2;
        if(CloseRect().Contains(pt))return 3;
        return -1;
    }

    protected override void OnMouseMove(MouseEventArgs e) {
        base.OnMouseMove(e);
        int z=HitZone(e.Location);
        if(z!=hoverZone) {
            hoverZone=z;
            Cursor=z==0?Cursors.Hand:Cursors.Default;
            Invalidate();
        }
    }

    protected override void OnMouseLeave(EventArgs e) {
        base.OnMouseLeave(e);
        if(hoverZone!=-1) { hoverZone=-1; Cursor=Cursors.Default; Invalidate(); }
    }

    protected override void OnMouseDown(MouseEventArgs e) {
        base.OnMouseDown(e);
        if(e.Button!=MouseButtons.Left)return;
        int z=HitZone(e.Location);
        if(z==0) {
            if(menuOpen) { quickMenu.Close(); return; }
            if(DateTime.UtcNow.Ticks-lastMenuClosedTicks<TimeSpan.TicksPerMillisecond*220)return;
            var r=MenuButtonRect();
            quickMenu.Show(this,new Point(r.Left,Height+2));
            return;
        }
        if(z==1 || z==2 || z==3)return;
        if(e.Clicks==2) {
            owner.WindowState=owner.WindowState==FormWindowState.Maximized?FormWindowState.Normal:FormWindowState.Maximized;
            return;
        }
        ReleaseCapture();
        SendMessage(owner.Handle,WmNclButtonDown,HtCaption,IntPtr.Zero);
    }

    protected override void OnMouseUp(MouseEventArgs e) {
        base.OnMouseUp(e);
        if(e.Button!=MouseButtons.Left)return;
        int z=HitZone(e.Location);
        if(z==1) owner.WindowState=FormWindowState.Minimized;
        else if(z==2) owner.WindowState=owner.WindowState==FormWindowState.Maximized?FormWindowState.Normal:FormWindowState.Maximized;
        else if(z==3) owner.Close();
    }

    protected override void OnPaintBackground(PaintEventArgs e) {
        // 交由 OnPaint 中的 32 位 ARGB DIB 一次性写入，避免 GDI 不透明背景擦除破坏 DWM 磨砂透明度
    }

    internal Bitmap RenderArgbSurface(int width,int height) {
        int w=Math.Max(1,width), h=Math.Max(1,height);
        var bmp=new Bitmap(w,h,System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
        using(var g=Graphics.FromImage(bmp)) {
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.CompositingMode=CompositingMode.SourceCopy;
            // 带 Alpha 的半透明磨砂底色，由 DWM 玻璃帧与 Acrylic 背景合成透出桌面光影
            Color tint=dark?Color.FromArgb(124,12,14,20):Color.FromArgb(184,248,250,254);
            g.Clear(tint);
            g.CompositingMode=CompositingMode.SourceOver;

            Color borderLine=dark?Color.FromArgb(24,255,255,255):Color.FromArgb(26,30,42,74);
            using(var bp=new Pen(borderLine,1f)) g.DrawLine(bp,0,h-1,w,h-1);

            Color fg=dark?Color.FromArgb(255,230,236,248):Color.FromArgb(255,36,44,62);
            Color hoverBg=dark?Color.FromArgb(52,255,255,255):Color.FromArgb(26,30,42,74);
            Color closeHoverBg=Color.FromArgb(228,196,43,28);

            // 左上角快捷菜单图标（≡）
            var mr=new Rectangle(6,3,36,Math.Max(20,h-6));
            if(hoverZone==0 || menuOpen) {
                using(var path=new GraphicsPath()) {
                    int d=12;
                    path.AddArc(mr.X,mr.Y,d,d,180,90);
                    path.AddArc(mr.Right-d,mr.Y,d,d,270,90);
                    path.AddArc(mr.Right-d,mr.Bottom-d,d,d,0,90);
                    path.AddArc(mr.X,mr.Bottom-d,d,d,90,90);
                    path.CloseFigure();
                    using(var hb=new SolidBrush(hoverBg)) g.FillPath(hb,path);
                }
            }
            int mx=mr.X+mr.Width/2, my=mr.Y+mr.Height/2;
            using(var p=new Pen(fg,1.4f){StartCap=LineCap.Round,EndCap=LineCap.Round}) {
                g.DrawLine(p,mx-7,my-4,mx+7,my-4);
                g.DrawLine(p,mx-7,my,mx+7,my);
                g.DrawLine(p,mx-7,my+4,mx+7,my+4);
            }

            // 右侧最小化
            var minR=new Rectangle(w-138,0,46,h);
            if(hoverZone==1) using(var hb=new SolidBrush(hoverBg)) g.FillRectangle(hb,minR);
            using(var p=new Pen(fg,1.1f)) {
                int cx=minR.X+minR.Width/2, cy=minR.Y+minR.Height/2;
                g.DrawLine(p,cx-5,cy,cx+5,cy);
            }

            // 右侧最大化/还原
            var maxR=new Rectangle(w-92,0,46,h);
            if(hoverZone==2) using(var hb=new SolidBrush(hoverBg)) g.FillRectangle(hb,maxR);
            using(var p=new Pen(fg,1.1f)) {
                int cx=maxR.X+maxR.Width/2, cy=maxR.Y+maxR.Height/2;
                if(maximized) {
                    g.DrawRectangle(p,cx-5,cy-3,8,8);
                    g.DrawLine(p,cx-3,cy-5,cx+5,cy-5);
                    g.DrawLine(p,cx+5,cy-5,cx+5,cy+3);
                } else {
                    g.DrawRectangle(p,cx-5,cy-5,10,10);
                }
            }

            // 右侧关闭
            var clsR=new Rectangle(w-46,0,46,h);
            if(hoverZone==3) using(var hb=new SolidBrush(closeHoverBg)) g.FillRectangle(hb,clsR);
            using(var p=new Pen(hoverZone==3?Color.FromArgb(255,255,255,255):fg,1.2f)) {
                int cx=clsR.X+clsR.Width/2, cy=clsR.Y+clsR.Height/2;
                g.DrawLine(p,cx-5,cy-5,cx+5,cy+5);
                g.DrawLine(p,cx+5,cy-5,cx-5,cy+5);
            }
        }
        return bmp;
    }

    protected override void OnPaint(PaintEventArgs e) {
        int w=ClientSize.Width, h=ClientSize.Height;
        if(w<=0 || h<=0)return;
        using(var bmp=RenderArgbSurface(w,h)) {
            IntPtr targetDc=e.Graphics.GetHdc();
            try {
                IntPtr memDc=CreateCompatibleDC(targetDc);
                if(memDc!=IntPtr.Zero) {
                    try {
                        var bmi=new BitmapInfo {
                            bmiHeader=new BitmapInfoHeader {
                                biSize=Marshal.SizeOf(typeof(BitmapInfoHeader)),
                                biWidth=w,
                                biHeight=-h,
                                biPlanes=1,
                                biBitCount=32,
                                biCompression=0
                            }
                        };
                        IntPtr bits;
                        IntPtr dib=CreateDIBSection(targetDc,ref bmi,0,out bits,IntPtr.Zero,0);
                        if(dib!=IntPtr.Zero) {
                            IntPtr old=SelectObject(memDc,dib);
                            try {
                                var locked=bmp.LockBits(new Rectangle(0,0,w,h),System.Drawing.Imaging.ImageLockMode.ReadOnly,System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
                                try {
                                    byte[] row=new byte[w*4];
                                    for(int y=0;y<h;y++) {
                                        Marshal.Copy(IntPtr.Add(locked.Scan0,y*locked.Stride),row,0,row.Length);
                                        Marshal.Copy(row,0,IntPtr.Add(bits,y*w*4),row.Length);
                                    }
                                } finally {
                                    bmp.UnlockBits(locked);
                                }
                                BitBlt(targetDc,0,0,w,h,memDc,0,0,SrcCopy);
                            } finally {
                                SelectObject(memDc,old);
                                DeleteObject(dib);
                            }
                        }
                    } finally {
                        DeleteDC(memDc);
                    }
                }
            } finally {
                e.Graphics.ReleaseHdc(targetDc);
            }
        }
    }

    protected override void Dispose(bool disposing) {
        if(disposing) {
            quickMenu.Dispose();
        }
        base.Dispose(disposing);
    }
}

static class WindowCaption {
    const int ImmersiveDarkMode=20, LegacyImmersiveDarkMode=19, CaptionColor=35, TextColor=36, SystemBackdropType=38;
    const int BackdropTransientAcrylic=3;
    const int InvalidArgument=unchecked((int)0x80070057), DefaultColor=-1;
    const int WtaNonClient=1;
    const uint WtncaNoDrawCaption=0x00000001, WtncaNoDrawIcon=0x00000002;
    [StructLayout(LayoutKind.Sequential)]
    struct WtaOptions { public uint Flags, Mask; }
    [StructLayout(LayoutKind.Sequential)]
    struct DwmMargins { public int Left, Right, Top, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct AccentPolicy { public int AccentState, AccentFlags, GradientColor, AnimationId; }
    [StructLayout(LayoutKind.Sequential)]
    struct WindowCompositionAttribData { public int Attribute; public IntPtr Data; public int SizeOfData; }
    [DllImport("uxtheme.dll",ExactSpelling=true)]
    static extern int SetWindowThemeAttribute(IntPtr hwnd,int attribute,ref WtaOptions options,int size);
    [DllImport("dwmapi.dll",ExactSpelling=true)]
    static extern int DwmSetWindowAttribute(IntPtr hwnd,int attribute,ref int value,int size);
    [DllImport("dwmapi.dll",ExactSpelling=true)]
    static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd,ref DwmMargins margins);
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern int SetWindowCompositionAttribute(IntPtr hwnd,ref WindowCompositionAttribData data);
    [DllImport("user32.dll",ExactSpelling=true)] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll",ExactSpelling=true)] static extern IntPtr GetActiveWindow();
    [DllImport("user32.dll",ExactSpelling=true)] static extern IntPtr DefWindowProcW(IntPtr hwnd,int message,IntPtr wParam,IntPtr lParam);

    /// <summary>将顶部 34px 标题栏扩展为原生 DWM 亚克力磨砂透明玻璃帧（Win11 用 SystemBackdrop，Win10 自动回退 AccentPolicy）。</summary>
    public static void EnableTopGlassBackdrop(IntPtr hwnd,int topHeight,bool dark) {
        try {
            int roundPref=2; // DWMWCP_ROUND
            DwmSetWindowAttribute(hwnd,33,ref roundPref,sizeof(int));
            var margins=new DwmMargins { Left=0, Right=0, Top=Math.Max(0,topHeight), Bottom=0 };
            DwmExtendFrameIntoClientArea(hwnd,ref margins);
            int backdrop=BackdropTransientAcrylic;
            int hr=DwmSetWindowAttribute(hwnd,SystemBackdropType,ref backdrop,sizeof(int));
            if(hr!=0) {
                uint abgr=dark?0x9914100Eu:0xB8FEF8F6u;
                var accent=new AccentPolicy {
                    AccentState=4, // ACCENT_ENABLE_ACRYLICBLURBEHIND
                    AccentFlags=2,
                    GradientColor=unchecked((int)abgr),
                    AnimationId=0
                };
                int size=Marshal.SizeOf(accent);
                IntPtr ptr=Marshal.AllocHGlobal(size);
                try {
                    Marshal.StructureToPtr(accent,ptr,false);
                    var data=new WindowCompositionAttribData { Attribute=19, Data=ptr, SizeOfData=size };
                    SetWindowCompositionAttribute(hwnd,ref data);
                } finally {
                    Marshal.FreeHGlobal(ptr);
                }
            }
        } catch {}
    }

    /// <summary>隐藏窗口标题栏左上角图标与标题文字，同时保留任务栏标题、图标及系统窗口按钮。</summary>
    public static void HideTitleAndIcon(IntPtr hwnd) {
        try {
            uint mask=WtncaNoDrawCaption|WtncaNoDrawIcon;
            var opts=new WtaOptions { Flags=mask, Mask=mask };
            SetWindowThemeAttribute(hwnd,WtaNonClient,ref opts,Marshal.SizeOf(typeof(WtaOptions)));
        } catch(DllNotFoundException) {} catch(EntryPointNotFoundException) {}
    }

    // Query Windows directly: the .NET Framework HighContrast property caches its last result.
    [StructLayout(LayoutKind.Sequential)]
    struct HighContrastSettings { public int Size,Flags; public IntPtr DefaultScheme; }
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    static extern bool SystemParametersInfo(uint action,uint size,ref HighContrastSettings settings,uint flags);
    public static bool HighContrast() {
        var settings=new HighContrastSettings { Size=Marshal.SizeOf(typeof(HighContrastSettings)) };
        const uint GetHighContrast=0x0042;
        return !SystemParametersInfo(GetHighContrast,(uint)settings.Size,ref settings,0) || (settings.Flags&1)!=0;
    }
    public static void Apply(IntPtr hwnd,bool? dark) {
        int immersive=dark==true?1:0;
        // Match the website header and text. A null theme restores the user's system palette.
        int background=dark.HasValue?ColorTranslator.ToWin32(dark.Value?Color.FromArgb(18,19,23):Color.White):DefaultColor;
        int foreground=dark.HasValue?ColorTranslator.ToWin32(dark.Value?Color.FromArgb(244,247,255):Color.FromArgb(39,44,61)):DefaultColor;
        try {
            int applied=DwmSetWindowAttribute(hwnd,ImmersiveDarkMode,ref immersive,sizeof(int));
            if(applied==InvalidArgument)applied=DwmSetWindowAttribute(hwnd,LegacyImmersiveDarkMode,ref immersive,sizeof(int));
            // Windows 11 supports explicit caption colors even when the OS theme differs.
            int captionResult=DwmSetWindowAttribute(hwnd,CaptionColor,ref background,sizeof(int));
            DwmSetWindowAttribute(hwnd,TextColor,ref foreground,sizeof(int));
            if(applied>=0 && captionResult==InvalidArgument && IsWindowVisible(hwnd)) {
                // Windows 10 can keep drawing the previous caption until its active appearance changes.
                // Repaint the non-client frame and restore its appearance without changing focus.
                const int NonClientActivate=0x0086;
                bool active=GetActiveWindow()==hwnd;
                DefWindowProcW(hwnd,NonClientActivate,new IntPtr(active?0:1),IntPtr.Zero);
                DefWindowProcW(hwnd,NonClientActivate,new IntPtr(active?1:0),IntPtr.Zero);
            }
        } catch(DllNotFoundException) {} catch(EntryPointNotFoundException) {}
    }
}

sealed class DesktopShell : Form {
    readonly WebView2 workspace=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=Color.FromArgb(4,8,20)};
    readonly AssistantForm assistant=new AssistantForm{TopLevel=false,FormBorderStyle=FormBorderStyle.None,Dock=DockStyle.Fill};
    readonly Panel workPanel=new Panel{Dock=DockStyle.Fill,BackColor=Color.FromArgb(4,8,20)};
    readonly Panel taskPanel=new Panel{Dock=DockStyle.Fill,Visible=false,Padding=new Padding(30,12,30,12)};
    readonly FlowLayoutPanel updateNotice=new FlowLayoutPanel { AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,WrapContents=false,Padding=new Padding(8),BorderStyle=BorderStyle.FixedSingle,Visible=false,AccessibleName="桌面端更新" };
    readonly Label releaseLabel=new Label { AutoSize=true,Anchor=AnchorStyles.Left,Margin=new Padding(5,0,8,0) };
    readonly Button updateNowButton;
    readonly Button updateOnExitButton;
    readonly System.Windows.Forms.Timer updateTimer=new System.Windows.Forms.Timer { Interval=30*60*1000 };
    readonly CancellationTokenSource releaseLifetime=new CancellationTokenSource();
    readonly HttpClient releaseClient=DesktopRelease.CreateClient();
    readonly HttpClient updateDownloadClient=DesktopUpdater.CreateDownloadClient();
    readonly string reminderPath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),IsolatedWindows.PathName,"release-reminder.txt");
    readonly string updatedNoticeVersion;
    ReleasePackage availablePackage;
    StagedUpdate stagedUpdate;
    Version availableRelease,deferredRelease;
    long deferredUntil;
    bool reminderLoaded,checkingRelease,stagingUpdate,applyUpdateOnExit,relaunchAfterUpdate,releaseDisposed;
    readonly ToolTip actionError=new ToolTip();
    readonly SplashOverlay splash;
    readonly JavaScriptSerializer json=new JavaScriptSerializer { MaxJsonLength=64*1024*1024 };
    readonly LocalSessionHub localSessions;
    readonly List<BrowserWindow> browsers=new List<BrowserWindow>();
    readonly Dictionary<string,LocalMediaIndex.Delivery> mediaDeliveries=new Dictionary<string,LocalMediaIndex.Delivery>();
    readonly System.Windows.Forms.Timer mediaExpiry=new System.Windows.Forms.Timer { Interval=15000 };
    LocalMediaIndex mediaIndex;
    CancellationTokenSource mediaLifetime=new CancellationTokenSource();
    bool mediaBusy;
    CoreWebView2Environment environment;
    Task<CoreWebView2Environment> localBrowserEnvironment;
    BrowserWindow localBrowser;
    BrowserWindow competitorBrowser;
    string competitorRunId;
    string competitorExpectedUrl;
    long competitorNavigatedAtMs;
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern bool SetWindowPos(IntPtr hWnd,IntPtr hWndInsertAfter,int X,int Y,int cx,int cy,uint uFlags);
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern int GetSystemMetrics(int index);
    [StructLayout(LayoutKind.Sequential)]
    internal struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct NcCalcSizeParams { public NativeRect R0, R1, R2; public IntPtr LpPos; }
    const uint SwpNoSize=0x0001,SwpNoMove=0x0002,SwpNoActivate=0x0010;
    readonly TitleBarStrip titleBar;
    readonly EmbeddedBrowserHost embeddedBrowser=new EmbeddedBrowserHost();
    bool ready,initializing,exiting,closePending,dark;
    bool websiteThemeKnown;
    bool? appliedCaptionTheme;
    long navigation;
    string pendingUrl=ShellPolicy.Origin+"/my-workspace";

    public DesktopShell() : this(null, null) {}
    public DesktopShell(string updatedFromDir, string updatedVersion) {
        assistant.IndependentStop+=StopIndependent;
        Text=(IsolatedWindows.Child||IsolatedWindows.Guest)?IsolatedWindows.DeviceName:"XUTI DESKTOP";Width=1340;Height=900;MinimumSize=new Size(980,650);
        StartPosition=FormStartPosition.CenterScreen;Font=new Font("Microsoft YaHei UI",10);
        AutoScaleMode=AutoScaleMode.Dpi;
        updatedNoticeVersion=updatedVersion;
        if(!String.IsNullOrEmpty(updatedFromDir))DesktopUpdater.ScheduleCleanupAfterUpdate(updatedFromDir);
        workspace.KeyDown+=(s,e)=>{
            Action action=Shortcut(e.KeyData);if(action==null)return;
            e.Handled=true;e.SuppressKeyPress=true;BeginInvoke(action);
        };
        try{Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);}catch{}
        embeddedBrowser.PopoutRequested+=url=>OpenBrowser(url ?? ShellPolicy.Origin);
        embeddedBrowser.WindowActionRequested+=action=>{
            if(ready && !exiting && ShellPolicy.Trusted(workspace.CoreWebView2.Source) && (action=="toggle-fullscreen" || action=="close")) {
                var ignored=workspace.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new CustomEvent('xuti-embedded-action',{detail:'"+action+"'}));");
            }
        };
        embeddedBrowser.PageStateChanged+=(url,title,visible)=>{
            if(ready && !exiting && ShellPolicy.Trusted(workspace.CoreWebView2.Source)) {
                string payload=json.Serialize(new{source="desktop",open=visible,url=url??"",title=title??"",updatedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()});
                var ignored=workspace.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new CustomEvent('xuti-embedded-browser-state',{detail:"+payload+"}));");
            }
        };
        splash=new SplashOverlay(
            ()=>{if(ready){splash.ShowLoading("正在重新连接工作台…",45f,false);workspace.CoreWebView2.Navigate(pendingUrl);}else{var ignored=Initialize();}},
            ShowTasks,
            ()=>OpenSystem(ShellPolicy.Origin+"/my-workspace"),
            ()=>OpenSystem("https://developer.microsoft.com/microsoft-edge/webview2/")
        );
        localSessions=new LocalSessionHub(this,EnsureLocalEnvironmentAsync,()=>dark,()=>exiting);
        titleBar=new TitleBarStrip(this);
        titleBar.NewChatRequested+=()=>{var ignored=TriggerWorkspaceQuickActionAsync("new-chat","/my-workspace?newChat=1");};
        titleBar.NewProjectRequested+=()=>{var ignored=TriggerWorkspaceQuickActionAsync("new-project","/my-workspace?newProject=1");};
        titleBar.ManualRequested+=path=>ShowWorkspace(path);
        titleBar.CheckUpdateRequested+=()=>{var ignored=CheckForReleaseAsync(true);};
        workPanel.Controls.Add(embeddedBrowser);workPanel.Controls.Add(workspace);workPanel.Controls.Add(splash);
        embeddedBrowser.BringToFront();
        splash.ShowLoading(!String.IsNullOrEmpty(updatedNoticeVersion)?"已升级至 v"+updatedNoticeVersion+"…":"正在初始化桌面引擎…",12f,false);
        taskPanel.Controls.Add(assistant);
        Controls.Add(workPanel);Controls.Add(taskPanel);Controls.Add(titleBar);
        updateNowButton=ShellStyle.Button("立即升级",()=>{var ignored=TriggerSmoothUpdateAsync();});
        updateOnExitButton=ShellStyle.Button("退出时自动更新",ScheduleUpdateOnExit);
        updateNotice.Controls.Add(releaseLabel);
        updateNotice.Controls.Add(updateNowButton);
        updateNotice.Controls.Add(updateOnExitButton);
        updateNotice.Controls.Add(ShellStyle.Button("稍后",DeferRelease));
        Controls.Add(updateNotice);
        updateNotice.BringToFront();
        ClientSizeChanged+=(s,e)=>{PositionUpdateNotice();titleBar.SyncWindowState(WindowState==FormWindowState.Maximized);};
        updateNotice.SizeChanged+=(s,e)=>PositionUpdateNotice();
        assistant.Changed+=RefreshUpdateNotice;
        updateTimer.Tick+=async(s,e)=>await CheckForReleaseAsync(false);
        mediaExpiry.Tick+=(s,e)=>PurgeMediaDeliveries();
        assistant.SetupRequested+=()=>{var ignored=RequestSetup();};
        assistant.WorkspaceRequested+=()=>ShowWorkspace(null);
        Shown+=async(s,e)=>{assistant.Show();assistant.StartEngine();await Initialize();};
        Shown+=async(s,e)=>{updateTimer.Start();localSessions.StartKeepaliveScheduler();await CheckForReleaseAsync(false);};
        FormClosing+=async(s,e)=>{
            if(exiting)return;
            e.Cancel=true;if(closePending)return;closePending=true;
            updateTimer.Stop();releaseLifetime.Cancel();
            await Task.WhenAny(assistant.EndSession(),Task.Delay(3000));
            assistant.Shutdown();
            if(applyUpdateOnExit && stagedUpdate!=null) {
                try {
                    string installDir=Path.GetDirectoryName(Application.ExecutablePath);
                    DesktopUpdater.LaunchStagedUpdater(stagedUpdate,installDir,relaunchAfterUpdate);
                } catch {}
            }
            exiting=true;BeginInvoke(new Action(Close));
        };
        FormClosed+=(s,e)=>{StopIndependent();if(tools!=null)tools.Dispose();if(independent!=null)independent.Dispose();foreach(var b in browsers.ToArray())b.Close();localSessions.Dispose();embeddedBrowser.Dispose();ClearLocalMedia();mediaLifetime.Dispose();mediaExpiry.Dispose();splash.Dispose();assistant.Dispose();workspace.Dispose();};
        ShellStyle.Apply(this,false);
        BackColor=Color.FromArgb(4,8,20);
        workPanel.BackColor=Color.FromArgb(4,8,20);
    }
    public static int CheckRuntime() {
        try{Console.WriteLine("WebView2 runtime: "+CoreWebView2Environment.GetAvailableBrowserVersionString());return 0;}
        catch{Console.WriteLine("WebView2 runtime missing");return 1;}
    }
    protected override void Dispose(bool disposing) {
        if(disposing && !releaseDisposed) {
            releaseDisposed=true;
            updateTimer.Dispose();releaseLifetime.Cancel();releaseClient.Dispose();updateDownloadClient.Dispose();releaseLifetime.Dispose();
            actionError.Dispose();
        }
        base.Dispose(disposing);
    }
    async Task CheckForReleaseAsync(bool manual) {
        if(IsolatedWindows.Child||IsolatedWindows.Guest)return;
        if(checkingRelease || closePending || releaseDisposed)return;
        checkingRelease=true;
        if(manual) titleBar.SetUpdateChecking(true);
        try {
            if(manual) {
                deferredRelease=null;
                deferredUntil=0;
            }
            var cancellation=releaseLifetime.Token;
            var pkg=await Task.Run(()=>DesktopUpdater.ReadLatestPackageAsync(releaseClient,cancellation));
            if(!closePending && !releaseDisposed) {
                ApplyReleasePackage(pkg);
                if(manual) {
                    if(availablePackage!=null) {
                        ShowActionError("发现新版本 v"+availablePackage.VersionText+"，正在后台准备升级。");
                    } else {
                        ShowActionError("当前已是最新版本（v"+ShellPolicy.Version+"），无需更新。");
                    }
                }
            }
        } catch(HttpRequestException) {
            if(manual && !closePending && !releaseDisposed) ShowActionError("暂时无法连接更新服务，请检查网络后重试。");
        } catch(OperationCanceledException) { /* Timeout or shutdown. */ }
          catch(ObjectDisposedException) { /* The window closed during the request. */ }
        finally {
            checkingRelease=false;
            if(manual && !IsDisposed) titleBar.SetUpdateChecking(false);
        }
    }
    void ApplyReleasePackage(ReleasePackage pkg) {
        availablePackage=pkg!=null && pkg.Version.CompareTo(new Version(ShellPolicy.Version))>0 ? pkg : null;
        availableRelease=availablePackage!=null ? availablePackage.Version : null;
        if(availableRelease!=null && !reminderLoaded) {
            reminderLoaded=true;
            try {
                var file=new FileInfo(reminderPath);
                if(file.Exists && file.Length<=128) {
                    var parts=File.ReadAllText(reminderPath).Split(' ');
                    if(parts.Length==2 && Version.TryParse(parts[0],out deferredRelease))Int64.TryParse(parts[1],System.Globalization.NumberStyles.None,System.Globalization.CultureInfo.InvariantCulture,out deferredUntil);
                }
            } catch(IOException) {} catch(UnauthorizedAccessException) {} catch(System.Security.SecurityException) {}
        }
        if(availablePackage!=null) {
            bool deferred=availableRelease.Equals(deferredRelease) && DateTime.UtcNow.Ticks<deferredUntil;
            UpdateReleaseBannerText();
            // 发现新版本且具备校验摘要与写权限时，后台自动静默预下载并校验，无需手动下载安装包
            if(!deferred && !String.IsNullOrEmpty(availablePackage.Sha256) && DesktopUpdater.CanWriteInstallDirectory(Path.GetDirectoryName(Application.ExecutablePath))) {
                var ignored=PrestageUpdateAsync(availablePackage,false);
            }
        }
        RefreshUpdateNotice();
    }
    void UpdateReleaseBannerText() {
        if(availablePackage==null)return;
        if(stagedUpdate!=null && stagedUpdate.Package.Version.Equals(availablePackage.Version)) {
            releaseLabel.Text="新版 "+availablePackage.VersionText+" 已就绪";
            updateNowButton.Text="立即升级";
            updateNowButton.Enabled=true;
            updateOnExitButton.Visible=true;
        } else if(stagingUpdate) {
            releaseLabel.Text="正在后台静默准备新版 "+availablePackage.VersionText+"…";
            updateNowButton.Text="准备中…";
            updateNowButton.Enabled=false;
            updateOnExitButton.Visible=false;
        } else {
            releaseLabel.Text="桌面端 "+availablePackage.VersionText+" 已发布";
            bool canSelfUpdate=!String.IsNullOrEmpty(availablePackage.Sha256) && DesktopUpdater.CanWriteInstallDirectory(Path.GetDirectoryName(Application.ExecutablePath));
            updateNowButton.Text=canSelfUpdate?"立即升级":"下载新版";
            updateNowButton.Enabled=true;
            updateOnExitButton.Visible=false;
        }
    }
    async Task PrestageUpdateAsync(ReleasePackage pkg,bool applyImmediately) {
        if(stagingUpdate || pkg==null || closePending || releaseDisposed)return;
        if(stagedUpdate!=null && stagedUpdate.Package.Version.Equals(pkg.Version)) {
            if(applyImmediately)BeginSmoothRestartUpdate();
            return;
        }
        stagingUpdate=true;
        UpdateReleaseBannerText();
        RefreshUpdateNotice();
        try {
            var token=releaseLifetime.Token;
            Action<int> progress=pct=>{
                if(closePending || releaseDisposed || !IsHandleCreated)return;
                try {
                    BeginInvoke(new Action(()=>{
                        if(stagingUpdate && availablePackage!=null && availablePackage.Version.Equals(pkg.Version)) {
                            releaseLabel.Text="正在后台准备新版 "+pkg.VersionText+"（"+pct+"%）";
                            PositionUpdateNotice();
                        }
                    }));
                } catch {}
            };
            var staged=await Task.Run(()=>DesktopUpdater.StageReleaseAsync(updateDownloadClient,pkg,progress,token));
            if(closePending || releaseDisposed)return;
            stagedUpdate=staged;
            stagingUpdate=false;
            UpdateReleaseBannerText();
            RefreshUpdateNotice();
            if(applyImmediately)BeginSmoothRestartUpdate();
        } catch(OperationCanceledException) {
            stagingUpdate=false;
        } catch(Exception ex) {
            stagingUpdate=false;
            if(!closePending && !releaseDisposed) {
                UpdateReleaseBannerText();
                RefreshUpdateNotice();
                if(applyImmediately)ShowActionError("平滑升级准备失败："+ex.Message);
            }
        }
    }
    async Task TriggerSmoothUpdateAsync() {
        if(availablePackage==null || closePending || releaseDisposed)return;
        if(!assistant.CanShowReleaseNotice) {
            ShowActionError("当前有正在执行的电脑任务，请完成或暂停后再升级，或选择「退出时自动更新」。");
            return;
        }
        string installDir=Path.GetDirectoryName(Application.ExecutablePath);
        if(String.IsNullOrEmpty(availablePackage.Sha256) || !DesktopUpdater.CanWriteInstallDirectory(installDir)) {
            if(OpenSystem(DesktopRelease.DownloadUrl))DeferRelease();
            return;
        }
        if(stagedUpdate!=null && stagedUpdate.Package.Version.Equals(availablePackage.Version)) {
            BeginSmoothRestartUpdate();
            return;
        }
        await PrestageUpdateAsync(availablePackage,true);
    }
    void BeginSmoothRestartUpdate() {
        if(stagedUpdate==null || closePending || exiting)return;
        if(!assistant.CanShowReleaseNotice) {
            ShowActionError("当前有正在执行的电脑任务，请完成或暂停后再升级。");
            return;
        }
        applyUpdateOnExit=true;
        relaunchAfterUpdate=true;
        Close();
    }
    void ScheduleUpdateOnExit() {
        if(stagedUpdate==null)return;
        applyUpdateOnExit=true;
        relaunchAfterUpdate=false;
        updateNotice.Visible=false;
        ShowActionError("已安排退出时自动平滑升级至 v"+stagedUpdate.Package.VersionText+"，下次打开即生效。");
    }
    void RefreshUpdateNotice() {
        if(closePending || releaseDisposed)return;
        bool show=availableRelease!=null && !applyUpdateOnExit && assistant.CanShowReleaseNotice && !(availableRelease.Equals(deferredRelease) && DateTime.UtcNow.Ticks<deferredUntil);
        if(updateNotice.Visible==show)return;
        updateNotice.Visible=show;
        if(show){updateNotice.BringToFront();PositionUpdateNotice();}
    }
    void PositionUpdateNotice() {
        updateNotice.Location=new Point(Math.Max(0,ClientSize.Width-updateNotice.Width-16),Math.Max(0,ClientSize.Height-updateNotice.Height-16));
    }
    void DeferRelease() {
        if(availableRelease==null)return;
        deferredRelease=availableRelease;deferredUntil=DateTime.UtcNow.AddDays(1).Ticks;
        RefreshUpdateNotice();
        try {
            Directory.CreateDirectory(Path.GetDirectoryName(reminderPath));
            File.WriteAllText(reminderPath,deferredRelease+" "+deferredUntil.ToString(System.Globalization.CultureInfo.InvariantCulture));
        } catch(IOException) {} catch(UnauthorizedAccessException) {} catch(System.Security.SecurityException) {}
    }
    void ShowActionError(string text) {
        if(!exiting&&!IsDisposed&&Visible)actionError.Show(text,this,18,titleBar!=null?titleBar.Height+10:18,8000);
    }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        WindowCaption.HideTitleAndIcon(Handle);
        appliedCaptionTheme=null;
        UpdateCaptionTheme();
    }
    internal static NativeRect ComputeClientBoundsForNcCalcSize(int left,int top,int right,int bottom,bool maximized,int frameX,int frameY) {
        if(maximized) {
            return new NativeRect {
                Left=left+Math.Max(0,frameX),
                Top=top+Math.Max(0,frameY),
                Right=right-Math.Max(0,frameX),
                Bottom=bottom-Math.Max(0,frameY)
            };
        }
        return new NativeRect { Left=left, Top=top, Right=right, Bottom=bottom };
    }
    internal static int HitTestResizeBorder(Point clientPt,Size clientSize,bool maximized) {
        if(maximized)return 0;
        const int grip=6;
        bool onLeft=clientPt.X>=0 && clientPt.X<=grip;
        bool onRight=clientPt.X>=clientSize.Width-grip && clientPt.X<=clientSize.Width;
        bool onTop=clientPt.Y>=0 && clientPt.Y<=grip;
        bool onBottom=clientPt.Y>=clientSize.Height-grip && clientPt.Y<=clientSize.Height;
        if(onTop && onLeft)return 13; // HTTOPLEFT
        if(onTop && onRight)return 14; // HTTOPRIGHT
        if(onBottom && onLeft)return 16; // HTBOTTOMLEFT
        if(onBottom && onRight)return 17; // HTBOTTOMRIGHT
        if(onLeft)return 10; // HTLEFT
        if(onRight)return 11; // HTRIGHT
        if(onTop)return 12; // HTTOP
        if(onBottom)return 15; // HTBOTTOM
        return 0;
    }
    protected override void WndProc(ref Message message) {
        const int WmNcCalcSize=0x0083, WmNcHitTest=0x0084;
        const int SmCxFrame=32, SmCyFrame=33, SmCxPaddedBorder=92;
        if(message.Msg==WmNcCalcSize && message.WParam!=IntPtr.Zero) {
            var nc=(NcCalcSizeParams)Marshal.PtrToStructure(message.LParam,typeof(NcCalcSizeParams));
            NativeRect original=nc.R0;
            base.WndProc(ref message);
            nc=(NcCalcSizeParams)Marshal.PtrToStructure(message.LParam,typeof(NcCalcSizeParams));
            bool max=WindowState==FormWindowState.Maximized;
            int pad=Math.Max(0,GetSystemMetrics(SmCxPaddedBorder));
            int fx=Math.Max(0,GetSystemMetrics(SmCxFrame))+pad;
            int fy=Math.Max(0,GetSystemMetrics(SmCyFrame))+pad;
            nc.R0=ComputeClientBoundsForNcCalcSize(original.Left,original.Top,original.Right,original.Bottom,max,fx,fy);
            Marshal.StructureToPtr(nc,message.LParam,false);
            return;
        }
        base.WndProc(ref message);
        if(message.Msg==WmNcHitTest && WindowState==FormWindowState.Normal && message.Result==(IntPtr)1) {
            int lp=message.LParam.ToInt32();
            Point clientPt=PointToClient(new Point((short)(lp&0xFFFF),(short)((lp>>16)&0xFFFF)));
            int hit=HitTestResizeBorder(clientPt,ClientSize,false);
            if(hit!=0) {
                message.Result=(IntPtr)hit;
                return;
            }
        }
        const int SettingChange=0x001a, SystemColorChange=0x0015, ThemeChanged=0x031a;
        if(message.Msg==SettingChange || message.Msg==SystemColorChange || message.Msg==ThemeChanged)UpdateCaptionTheme();
    }
    void UpdateCaptionTheme() {
        if(!IsHandleCreated || Disposing || IsDisposed)return;
        // 网站主题尚未上报前，标题栏配合深海霓虹启动页采用暗色沉浸风格；网站上报后立即同步真实主题
        bool? requested=WindowCaption.HighContrast()? (bool?)null : (websiteThemeKnown ? dark : true);
        if(requested==appliedCaptionTheme)return;
        appliedCaptionTheme=requested;
        WindowCaption.Apply(Handle,requested);
        WindowCaption.HideTitleAndIcon(Handle);
        if(requested.HasValue && titleBar!=null) {
            WindowCaption.EnableTopGlassBackdrop(Handle,titleBar.Height,requested.Value);
        }
        if(titleBar!=null) titleBar.ApplyTheme(requested!=false);
    }
    void ApplyTheme(bool value) {
        if(websiteThemeKnown && dark==value)return;
        websiteThemeKnown=true;dark=value;
        UpdateCaptionTheme();
        ShellStyle.Apply(this,dark);
        if(titleBar!=null) titleBar.ApplyTheme(dark);
        workspace.DefaultBackgroundColor=dark?Color.FromArgb(17,18,23):Color.FromArgb(247,248,253);
        embeddedBrowser.Theme(dark);
        localSessions.ApplyTheme(dark);
        foreach(var b in browsers)b.Theme(dark);
    }
    ChildWorkspace childWorkspace;
    async Task RequestChild(){
        if(!CanWork()||!ready||!ShellPolicy.Trusted(workspace.CoreWebView2.Source))throw new InvalidOperationException("请登录工作台并连接本机。");
        string handled=await workspace.CoreWebView2.ExecuteScriptAsync("(() => window === window.top && location.pathname === '/my-workspace' && !window.dispatchEvent(new Event('xuti-child-setup',{cancelable:true})))()");
        if(handled!="true")throw new InvalidOperationException("请回「我的工作台」发送「打开AI桌面」。");
    }
    async Task<object> ChildCommand(string action,Dictionary<string,object> data,long version){
        string host=AssistantForm.S(data,"host");
        if(IsolatedWindows.Child||IsolatedWindows.Guest||!CanWork()||assistant.DeviceId!=host)
            throw new InvalidOperationException("请先在当前电脑连接并授权小序。");
        if(action=="workspace-child-start"){
            await assistant.RefreshStatus();
            if(!CanWork() || version!=navigation || assistant.DeviceId!=host)throw new InvalidOperationException("本机授权已变化。");
            if(!MachineSetup.ChildEnabled()){
                WorkPanel("child");
                throw new InvalidOperationException("请在弹出的窗口点「连接 AI 桌面」并确认授权。任务已保留，准备好后请重新发送。");
            }
            if(childWorkspace==null||childWorkspace.IsDisposed)
                childWorkspace=new ChildWorkspace(()=>CanWork() && version==navigation && assistant.DeviceId==host);
        }
        if(childWorkspace==null || childWorkspace.IsDisposed)throw new InvalidOperationException("AI 桌面已关闭，请重新连接。");
        return await childWorkspace.Execute(action,data);
    }
    WorkspaceTools tools;
    IndependentBrowser independent;
    bool CanWork(){return !exiting && assistant.EngineReady && assistant.Authorized && IsolatedWindows.Alive;}
    void StopIndependent(){
        if(childWorkspace!=null&&!childWorkspace.IsDisposed)childWorkspace.Close();
        if(independent!=null&&!independent.IsDisposed)independent.Stop(false);
        if(tools!=null&&!tools.IsDisposed)tools.StopJob();
    }
    void WorkPanel(string mode){
        if(tools==null||tools.IsDisposed)tools=new WorkspaceTools(CanWork,()=>{
            if(independent==null||independent.IsDisposed)throw new InvalidOperationException("请从工作台先发送后台浏览指令。");
            independent.Show();independent.WindowState=FormWindowState.Normal;independent.Activate();
        },RequestChild,()=>{ShowWorkspace(null);WindowState=FormWindowState.Normal;Activate();});
        tools.Hint(mode);tools.Show();tools.Activate();
    }
    void ShowTasks(){embeddedBrowser.HidePanel();taskPanel.Visible=true;workPanel.Visible=false;}
    Action Shortcut(Keys keyData) {
        if(keyData==(Keys.Control|Keys.D1))return ()=>ShowWorkspace(null);
        if(keyData==(Keys.Control|Keys.D2))return ShowLocalBrowser;
        if(keyData==(Keys.Control|Keys.D4))return ()=>WorkPanel("panel");
        if(keyData==(Keys.Control|Keys.D3))return ShowTasks;
        if(keyData==(Keys.Control|Keys.Shift|Keys.L))return ()=>{var ignored=RequestSetup();};
        if(keyData==Keys.F1)return ()=>ShowWorkspace("/help?chapter=39-assistant-desktop.md");
        if(keyData==Keys.F5||keyData==(Keys.Control|Keys.R))return ()=>{
            ShowWorkspace(null);if(ready)workspace.Reload();else{var ignored=Initialize();}
        };
        return null;
    }
    protected override bool ProcessCmdKey(ref Message msg,Keys keyData) {
        Action action=Shortcut(keyData);if(action!=null){action();return true;}
        return base.ProcessCmdKey(ref msg,keyData);
    }
    void ShowWorkspace(string path) {
        workPanel.Visible=true;taskPanel.Visible=false;
        if(path!=null){pendingUrl=ShellPolicy.Origin+path;if(ready)workspace.CoreWebView2.Navigate(pendingUrl);}
    }
    /// <summary>向工作台网页派发标题栏快捷动作（新建会话 / 创建项目），未接管时回退至对应安全路由。</summary>
    async Task TriggerWorkspaceQuickActionAsync(string action,string fallbackPath) {
        ShowWorkspace(null);
        if(ready && ShellPolicy.Trusted(workspace.CoreWebView2.Source)) {
            long version=navigation;
            try {
                string actionJson=json.Serialize(action);
                string handled=await workspace.CoreWebView2.ExecuteScriptAsync("(() => { if (window !== window.top || location.origin !== 'https://vip-web-production.up.railway.app') return false; return !window.dispatchEvent(new CustomEvent('xuti-desktop-quick-action', { cancelable: true, detail: { action: " + actionJson + " } })); })()");
                if(version!=navigation || exiting)return;
                if(handled=="true")return;
            } catch {}
        }
        ShowWorkspace(fallbackPath);
    }
    async Task RequestSetup() {
        ShowWorkspace(null);
        if(ready && ShellPolicy.Trusted(workspace.CoreWebView2.Source)) {
            long version=navigation;
            try {
                string handled=await workspace.CoreWebView2.ExecuteScriptAsync("(() => { if (window !== window.top || location.origin !== 'https://vip-web-production.up.railway.app') return false; return !window.dispatchEvent(new Event('xuti-desktop-setup', {cancelable:true})); })()");
                if(version!=navigation || exiting) return;
                if(handled=="true") return;
            } catch {
                ShowActionError("页面暂时无法响应，请稍后从「我的电脑」重试。");
                return;
            }
        }
        ShowWorkspace(ShellPolicy.SetupPath);
    }
    void ShowNotice(string text){splash.ShowError(text);}
    bool OpenSystem(string url) {
        if(!ShellPolicy.WebAddress(url))return false;
        try{Process.Start(new ProcessStartInfo(url){UseShellExecute=true});return true;}catch{ShowActionError("无法打开系统浏览器，请检查默认浏览器设置。");return false;}
    }
    void OpenBrowser(string url) {
        if(environment==null){ShowNotice("网页环境尚未准备好，请稍后重试。");return;}
        if(BrowserWindow.WindowCount>=8){MessageBox.Show(this,"请先关闭不需要的网页窗口，最多同时打开8个。","小序");return;}
        var window=new BrowserWindow(environment,url,dark);
        browsers.Add(window);window.FormClosed+=(s,e)=>browsers.Remove(window);window.Show();
    }
    async void ShowLocalBrowser() {
        try { await OpenLocalBrowser(null, navigation); }
        catch { ShowActionError("本地浏览器未能启动。请检查 WebView2 Runtime 后重试。"); }
    }
    async Task<CoreWebView2Environment> EnsureLocalEnvironmentAsync() {
        if(localBrowserEnvironment==null) {
            string profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),IsolatedWindows.PathName,"LocalBrowserProfile");
            localBrowserEnvironment=CoreWebView2Environment.CreateAsync(null,profile);
        }
        try { return await localBrowserEnvironment; }
        catch { localBrowserEnvironment=null;throw; }
    }
    async Task OpenLocalBrowser(string url,long version) {
        CoreWebView2Environment localEnvironment=await EnsureLocalEnvironmentAsync();
        if(exiting||version!=navigation)return;
        if(localBrowser==null||localBrowser.IsDisposed) {
            if(BrowserWindow.WindowCount>=8)throw new InvalidOperationException("请先关闭一个网页窗口。");
            var window=new BrowserWindow(localEnvironment,url,dark,true);
            localBrowser=window;browsers.Add(window);
            window.FormClosed+=(s,e)=>{browsers.Remove(window);if(localBrowser==window)localBrowser=null;};
            window.Show(this);
        } else {
            if(localBrowser.WindowState==FormWindowState.Minimized)localBrowser.WindowState=FormWindowState.Normal;
            if(url!=null)localBrowser.OpenAddress(url);
            localBrowser.Activate();
        }
        await localBrowser.EnsureReady();
    }
    async Task Initialize() {
        if(initializing||ready)return;initializing=true;splash.ShowLoading(!String.IsNullOrEmpty(updatedNoticeVersion)?"已平滑升级至 v"+updatedNoticeVersion+"…":"正在初始化桌面引擎…",18f,false);
        try {
            if(String.IsNullOrEmpty(MachineSetup.WebVersion())) {
                splash.UpdateStage("首次使用，正在自动安装 Microsoft WebView2…",26f);
                await MachineSetup.EnsureWebAsync();
                if(exiting || IsDisposed || closePending)return;
            }
            // Dedicated local browser profile. Never read or copy an existing browser's cookies.
            string profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),IsolatedWindows.PathName,"WebProfile");
            environment=await CoreWebView2Environment.CreateAsync(null,profile);
            splash.UpdateStage("正在准备网页运行环境…",46f);
            await workspace.EnsureCoreWebView2Async(environment);
            var core=workspace.CoreWebView2;
            core.Settings.AreHostObjectsAllowed=false;core.Settings.AreDevToolsEnabled=false;
            core.Settings.IsWebMessageEnabled=true;core.Settings.IsPasswordAutosaveEnabled=false;
            core.Settings.IsGeneralAutofillEnabled=false;
            core.NavigationStarting+=(s,e)=>{
                navigation++;
                StopIndependent();
                ClearLocalMedia();
                embeddedBrowser.HidePanel();
                competitorRunId=null;
                competitorExpectedUrl=null;
                if(!ShellPolicy.Trusted(e.Uri)){e.Cancel=true;if(e.IsUserInitiated&&ShellPolicy.WebAddress(e.Uri))OpenBrowser(e.Uri);return;}
                pendingUrl=e.Uri;
            };
            core.NavigationCompleted+=(s,e)=>{if(e.IsSuccess)splash.CompleteAndHide();else ShowNotice("暂时无法连接工作台。请检查网络，再点击「重新连接」。");};
            core.NewWindowRequested+=(s,e)=>{e.Handled=true;if(e.IsUserInitiated&&ShellPolicy.WebAddress(e.Uri))OpenBrowser(e.Uri);};
            core.PermissionRequested+=(s,e)=>BrowserWindow.Permission(this,e,true);
            core.DownloadStarting+=(s,e)=>BrowserWindow.Download(this,e);
            core.ProcessFailed+=(s,e)=>ShowNotice("网页进程已停止，请关闭并重新打开小序。需要暂停或停止电脑任务时，点击「打开电脑任务」。");
            core.WebMessageReceived+=OnMessage;
            core.SourceChanged+=(s,e)=>{if(!LocalMediaIndex.IsStudio(core.Source))ClearLocalMedia();};
            core.AddWebResourceRequestedFilter(ShellPolicy.Origin+LocalMediaIndex.Route+"*",CoreWebView2WebResourceContext.All,CoreWebView2WebResourceRequestSourceKinds.Document);
            core.WebResourceRequested+=OnLocalMediaResource;
            core.WebResourceResponseReceived+=async(s,e)=>{
                Uri u;if(!Uri.TryCreate(e.Request.Uri,UriKind.Absolute,out u)||!ShellPolicy.Trusted(e.Request.Uri))return;
                if((u.AbsolutePath=="/api/v1/auth/logout"&&e.Response.StatusCode<300)||(u.AbsolutePath=="/api/v1/auth/me"&&e.Response.StatusCode==401)) {
                    ClearLocalMedia();
                    try{await assistant.Disconnect();}catch{}
                }
            };
            // No native object, token, filesystem or execution API is injected into any page.
            await core.AddScriptToExecuteOnDocumentCreatedAsync(@"(() => {
                if (window !== window.top || location.origin !== 'https://vip-web-production.up.railway.app') return;
                Object.defineProperty(window, 'xutiDesktop', {value: Object.freeze({version:'" + ShellPolicy.Version + @"',localBrowser:true,embeddedBrowser:true,nativeUpdates:true,smoothUpdates:true,independentWork:true,smartApps:true,autoChild:" + (IsolatedWindows.Child||IsolatedWindows.Guest?"false":"true") + @",localSessionHub:true,localMediaIndex:true,localFolderPicker:true,competitorCollector:true}), writable:false});
                let lastTheme;
                const theme = () => {
                    const value=document.documentElement.dataset.theme;
                    if ((value==='light' || value==='dark') && value!==lastTheme) {
                        lastTheme=value;
                        window.chrome.webview.postMessage({channel:'xuti-desktop',action:'theme',value});
                    }
                };
                addEventListener('DOMContentLoaded', () => {new MutationObserver(theme).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});theme();});
            })();");
            ready=true;splash.UpdateStage("正在连接你的工作台…",72f);core.Navigate(pendingUrl);
        } catch(Exception problem) {
            if(!exiting && !IsDisposed && !closePending)ShowNotice(
                problem.Message.StartsWith("WebView2 ") ? problem.Message :
                "网页运行环境未就绪。请检查网络、磁盘空间和系统安装策略后重试，或从微软官网下载 WebView2。");
        }
        finally{initializing=false;}
    }
    async void OnMessage(object sender,CoreWebView2WebMessageReceivedEventArgs e) {
        long version=navigation;string id="";
        try {
            var data=ShellPolicy.Message(e.Source,workspace.CoreWebView2.Source,e.WebMessageAsJson);
            string action=AssistantForm.S(data,"action");id=AssistantForm.S(data,"id");
            if(action.StartsWith("workspace-",StringComparison.Ordinal)){
                object result;
                if(action.StartsWith("workspace-child-",StringComparison.Ordinal)){
                    result=await ChildCommand(action,data,version);
                }else if(action=="workspace-tools"){
                    WorkPanel(AssistantForm.S(data,"tool"));result=new {ok=true};
                } else {
                    if(independent==null||independent.IsDisposed){
                        if(action!="workspace-open")throw new InvalidOperationException("后台页已关闭。");
                        independent=new IndependentBrowser(CanWork);
                    }
                    result=await independent.Execute(this,action,data);
                }
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=result});return;
            }
            if(action=="theme"){ApplyTheme(AssistantForm.S(data,"value")=="dark");return;}
            if(action.StartsWith("media-index-",StringComparison.Ordinal)) {
                var mediaResult=await HandleLocalMedia(action,data);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=mediaResult});
                return;
            }
            if(action.StartsWith("competitor-collect-",StringComparison.Ordinal)) {
                var collectResult=await HandleCompetitorCollectAsync(action,data,version);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=collectResult});
                return;
            }
            if(action.StartsWith("local-session-",StringComparison.Ordinal)||action=="local-jst-export"||action=="local-compass-download") {
                var sessionResult=await HandleLocalSessionAsync(action,data,version,id);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=sessionResult});
                return;
            }
            if(action=="status") await assistant.RefreshStatus();
            if(action=="pair") {
                await assistant.PairCode(AssistantForm.S(data,"code"));
                if(version!=navigation){await assistant.Disconnect();return;}
            }
            if(action=="authorize") {
                await assistant.RequestAuthorization(AssistantForm.S(data,"deviceId"));
                if(version!=navigation){await assistant.Disconnect();return;}
            }
            if(action=="show-tasks")ShowTasks();
            if(action=="open-local-browser")await OpenLocalBrowser(data.ContainsKey("url")?(string)data["url"]:null,version);
            if(action=="pick-local-folder") {
                string pickedPath;
                bool chosen=LocalPythonRunner.PickLocalFolderDialog(this,"选择本机原片或视频文件夹（原片留在本机零上传，极速修图/剪辑）",out pickedPath);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{canceled=!chosen,path=chosen?pickedPath:""}});
                return;
            }
            if(action=="embedded-browser-hide") {
                embeddedBrowser.HidePanel();
            }
            if(action=="embedded-browser-sync") {
                bool vis=(bool)data["visible"];
                string targetUrl=data.ContainsKey("url")?(string)data["url"]:null;
                if(!vis) embeddedBrowser.HidePanel();
                else {
                    CoreWebView2Environment env=await EnsureLocalEnvironmentAsync();
                    if(version!=navigation||exiting)return;
                    int ex=Convert.ToInt32(Math.Round(Convert.ToDouble(data["x"])));
                    int ey=Convert.ToInt32(Math.Round(Convert.ToDouble(data["y"])));
                    int ew=Convert.ToInt32(Math.Round(Convert.ToDouble(data["width"])));
                    int eh=Convert.ToInt32(Math.Round(Convert.ToDouble(data["height"])));
                    await embeddedBrowser.SyncBoundsAsync(env,workPanel.ClientSize,ex,ey,ew,eh,targetUrl);
                }
            }
            if(action=="embedded-browser-navigate") {
                CoreWebView2Environment env=await EnsureLocalEnvironmentAsync();
                if(version!=navigation||exiting)return;
                string targetUrl=data.ContainsKey("url")?(string)data["url"]:null;
                string cmd=data.ContainsKey("command")?AssistantForm.S(data,"command"):null;
                await embeddedBrowser.NavigateAsync(env,targetUrl,cmd);
            }
            Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{version=ShellPolicy.Version,connected=assistant.Connected,deviceId=assistant.DeviceId,authorized=assistant.Authorized,engineReady=assistant.EngineReady,engineError=assistant.EngineError??"",stopShortcut=assistant.StopShortcut}});
        } catch(Exception ex) {
            if(id.Length>0)Reply(version,new{channel="xuti-desktop",id,ok=false,error=ex is ApiFailure||ex is InvalidOperationException?ex.Message:"客户端未能完成请求，请检查本机状态后重试。"});
        }
    }
    void Reply(long version,object value) {
        if(!exiting&&version==navigation&&ready&&ShellPolicy.Trusted(workspace.CoreWebView2.Source))workspace.CoreWebView2.PostWebMessageAsJson(json.Serialize(value));
    }

    async Task<object> HandleLocalSessionAsync(string action,Dictionary<string,object> data,long version,string requestId) {
        if(action=="local-session-status") return localSessions.GetAllStatuses();
        if(action=="local-session-open") return await localSessions.OpenLoginWindowAsync(AssistantForm.S(data,"platform"));
        if(action=="local-session-check") return await localSessions.CheckAndKeepaliveAsync(AssistantForm.S(data,"platform"),false);
        if(action=="local-session-keepalive-toggle") return localSessions.ToggleKeepalive(AssistantForm.S(data,"platform"),(bool)data["enabled"]);
        if(action=="local-jst-export") {
            Action<string,int,int> reportProgress = (stage, percent, exportedCount) => {
                try {
                    Reply(version, new {
                        channel = "xuti-desktop",
                        eventType = "local-jst-progress",
                        requestId = requestId,
                        stage = stage ?? "",
                        percent = percent,
                        exportedCount = exportedCount
                    });
                } catch { }
            };
            return await localSessions.RunLocalJushuitanExportAsync(AssistantForm.S(data,"company"),AssistantForm.S(data,"warehouse"),(object[])data["styleGroups"],reportProgress);
        }
        if(action=="local-compass-download") return await localSessions.RunLocalCompassDownloadAsync((object[])data["dimensions"]);
        throw new InvalidOperationException("不支持的本机会话指令");
    }

    async Task<object> HandleCompetitorCollectAsync(string action,Dictionary<string,object> data,long version) {
        string runId=AssistantForm.S(data,"runId");
        if(action=="competitor-collect-ping") {
            return new { version=ShellPolicy.Version, mode="desktop" };
        }
        if(action=="competitor-collect-release") {
            if(String.Equals(competitorRunId,runId,StringComparison.Ordinal)) {
                competitorRunId=null;
                competitorExpectedUrl=null;
            }
            return new {};
        }
        if(competitorRunId!=null && !String.Equals(competitorRunId,runId,StringComparison.Ordinal)) {
            throw new InvalidOperationException("旧任务尚未停止，请刷新页面后重新连接");
        }
        if(action=="competitor-collect-navigate") {
            string normalized=CompetitorCollector.NormalizeUrl(AssistantForm.S(data,"url"));
            if(normalized==null) throw new InvalidOperationException("只支持指定品牌销量第一页和唯品会商品详情页");
            long nowMs=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if(competitorRunId!=null && nowMs-competitorNavigatedAtMs<1800) {
                throw new InvalidOperationException("页面切换过快，请稍后继续");
            }
            CoreWebView2Environment localEnvironment=await EnsureLocalEnvironmentAsync();
            if(version!=navigation||exiting) throw new InvalidOperationException("页面已切换，请重新开始更新");
            if(competitorBrowser==null||competitorBrowser.IsDisposed) {
                if(BrowserWindow.WindowCount>=8) throw new InvalidOperationException("请先关闭一个网页窗口后再试。");
                var window=new BrowserWindow(localEnvironment,normalized,dark,false,true);
                competitorBrowser=window;
                browsers.Add(window);
                window.FormClosed+=(s,e)=>{
                    browsers.Remove(window);
                    if(competitorBrowser==window) competitorBrowser=null;
                };
                window.Show(this);
                if(IsHandleCreated && window.IsHandleCreated) {
                    SetWindowPos(window.Handle,Handle,0,0,0,0,SwpNoMove|SwpNoSize|SwpNoActivate);
                }
            } else {
                competitorBrowser.OpenAddress(normalized);
            }
            competitorRunId=runId;
            competitorExpectedUrl=normalized;
            competitorNavigatedAtMs=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            await competitorBrowser.EnsureReady();
            return new {};
        }
        if(!String.Equals(competitorRunId,runId,StringComparison.Ordinal) || competitorBrowser==null || competitorBrowser.IsDisposed) {
            throw new InvalidOperationException("本机任务已断开，请重新开始更新");
        }
        if(action=="competitor-collect-focus") {
            competitorBrowser.FocusWindow();
            return new {};
        }
        if(action=="competitor-collect-read") {
            string currentUrl=competitorBrowser.CurrentUrl ?? "";
            if(currentUrl.StartsWith("https://passport.vip.com/",StringComparison.OrdinalIgnoreCase)) {
                return new { status="LOGIN", note="请在唯品会页面扫码登录，完成后返回这里继续" };
            }
            if(!competitorBrowser.IsPageReady) {
                return new { status="WAIT", note="商品页面尚未就绪，请检查采集窗口" };
            }
            string raw=await competitorBrowser.ExecuteCollectorScriptAsync(CompetitorCollector.BuildReadScript(competitorExpectedUrl));
            if(String.IsNullOrWhiteSpace(raw)||raw=="null") {
                return new { status="WAIT", note="商品页面尚未就绪，请检查采集窗口" };
            }
            return json.DeserializeObject(raw);
        }
        throw new InvalidOperationException("操作不支持");
    }

    void ClearLocalMedia() {
        mediaLifetime.Cancel();mediaLifetime.Dispose();mediaLifetime=new CancellationTokenSource();mediaIndex=null;
        foreach(var item in mediaDeliveries.Values)item.Dispose();
        mediaDeliveries.Clear();mediaExpiry.Stop();
    }

    void PurgeMediaDeliveries() {
        foreach(string key in mediaDeliveries.Where(pair=>pair.Value.Expires<DateTime.UtcNow).Select(pair=>pair.Key).ToArray()) {
            mediaDeliveries[key].Dispose();mediaDeliveries.Remove(key);
        }
        if(mediaDeliveries.Count==0)mediaExpiry.Stop();
    }

    async Task<object> HandleLocalMedia(string action,Dictionary<string,object> data) {
        if(action=="media-index-page") {
            if(mediaIndex==null||!mediaIndex.Matches(AssistantForm.S(data,"indexId")))throw new InvalidOperationException("本机素材目录已关闭，请重新选择文件夹。");
            return mediaIndex.Page(LocalMediaIndex.Integer(data,"offset",0,20000),AssistantForm.S(data,"search"));
        }
        if(mediaBusy)throw new InvalidOperationException("本机正在处理上一项素材，请稍后再试。");
        mediaBusy=true;
        var cancel=mediaLifetime.Token;
        try {
            if(action=="media-index-open") {
                using(var picker=new FolderBrowserDialog { Description="选择 AIGC 素材文件夹。索引和预览留在本机。", ShowNewFolderButton=false }) {
                    if(picker.ShowDialog(this)!=DialogResult.OK)return null;
                    string selected=picker.SelectedPath;
                    cancel.ThrowIfCancellationRequested();
                    ClearLocalMedia();cancel=mediaLifetime.Token;
                    var scanned=await Task.Run(()=>LocalMediaIndex.Scan(selected,cancel),cancel);
                    cancel.ThrowIfCancellationRequested();mediaIndex=scanned;
                    return mediaIndex.Page(0,"");
                }
            }
            if(mediaIndex==null||!mediaIndex.Matches(AssistantForm.S(data,"indexId")))throw new InvalidOperationException("本机素材目录已关闭，请重新选择文件夹。");
            var entry=mediaIndex.Find(AssistantForm.S(data,"assetId"));
            bool original=action=="media-index-file", excerpt=action=="media-index-excerpt";
            int maxBytes=original||excerpt?LocalMediaIndex.Integer(data,"maxBytes",1,LocalMediaIndex.MaxFileBytes):LocalMediaIndex.MaxFileBytes;
            if(original&&entry.Bytes>maxBytes)throw new InvalidOperationException("该原片超过上传大小，请改用视频片段或选择更小的素材。");
            if((original||excerpt)&&MessageBox.Show(this,
                "将所选"+(excerpt?"视频片段":"文件")+"交给 AIGC 使用？\n\n"+entry.Name,
                "确认选用本机素材",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return null;
            int start=original?0:LocalMediaIndex.Integer(data,"startSeconds",0,86400);
            var delivery=await Task.Run(()=>original?LocalMediaIndex.Original(entry,maxBytes):LocalMediaIndex.Prepare(entry,start,excerpt,maxBytes,cancel),cancel);
            if(cancel.IsCancellationRequested){delivery.Dispose();cancel.ThrowIfCancellationRequested();}
            PurgeMediaDeliveries();
            if(mediaDeliveries.Count>=6){delivery.Dispose();throw new InvalidOperationException("本机已有待读取的预览或素材，请稍后再试。");}
            mediaDeliveries.Add(delivery.Token,delivery);mediaExpiry.Start();
            return new { url=LocalMediaIndex.Route+delivery.Token, name=delivery.Name, mime=delivery.Mime, bytes=delivery.Length };
        } finally {mediaBusy=false;}
    }

    void OnLocalMediaResource(object sender,CoreWebView2WebResourceRequestedEventArgs args) {
        Uri address;
        if(!ShellPolicy.Trusted(args.Request.Uri) || !Uri.TryCreate(args.Request.Uri,UriKind.Absolute,out address) ||
           !address.AbsolutePath.StartsWith(LocalMediaIndex.Route,StringComparison.Ordinal))return;
        string token=address.AbsolutePath.Substring(LocalMediaIndex.Route.Length);
        var core=workspace.CoreWebView2;
        PurgeMediaDeliveries();
        LocalMediaIndex.Delivery item;
        if(args.Request.Method!="GET" || address.Query.Length>0 || !LocalMediaIndex.IsStudio(core.Source) || !mediaDeliveries.TryGetValue(token,out item)) {
            args.Response=environment.CreateWebResourceResponse(new MemoryStream(),404,"Not Found","Cache-Control: no-store\r\n");return;
        }
        mediaDeliveries.Remove(token);
        using(item) {
            long size=item.Length;
            Stream stream=item.Take();
            try {
                args.Response=environment.CreateWebResourceResponse(stream,200,"OK","Content-Type: "+item.Mime+"\r\nContent-Length: "+size+"\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n");
            } catch{stream.Dispose();throw;}
        }
    }
}

sealed class BrowserWindow : Form {
    public static int WindowCount { get; private set; }
    readonly CoreWebView2Environment environment;
    readonly WebView2 web=new WebView2{Dock=DockStyle.Fill};
    readonly TextBox address=new TextBox{Width=660,Font=new Font("Microsoft YaHei UI",11),Margin=new Padding(6,8,6,0)};
    readonly Label progress=new Label{Dock=DockStyle.Bottom,Height=28,Padding=new Padding(12,5,0,0),Text="此网页窗口可在「电脑任务」中选择。"};
    readonly Label welcome=new Label{Dock=DockStyle.Fill,Padding=new Padding(60,90,40,0),Font=new Font("Microsoft YaHei UI",16),Text="在网页与工作之间，自由切换。\n\n在上方输入网址，打开聚水潭、罗盘或其他工作页面。\n\n登录由你完成；网页会话仅保存在这台电脑。"};
    readonly bool dedicatedLocal;
    readonly bool competitorCollector;
    public long PageRevision { get; private set; }
    bool pageReady;
    string initial;
    protected override bool ShowWithoutActivation { get { return competitorCollector; } }
    public string CurrentUrl { get { return !IsDisposed && web.CoreWebView2 != null ? (web.CoreWebView2.Source ?? "") : ""; } }
    public bool IsPageReady { get { return !IsDisposed && web.CoreWebView2 != null && pageReady; } }
    public BrowserWindow(CoreWebView2Environment env,string url,bool dark,bool dedicatedLocal=false,bool competitorCollector=false) {
        WindowCount++;
        this.dedicatedLocal=dedicatedLocal;
        this.competitorCollector=competitorCollector;
        environment=env;initial=url;Text=competitorCollector?"小序本地浏览器 · 竞品采集":(dedicatedLocal?"小序本地浏览器":"小序网页");Width=1180;Height=810;MinimumSize=new Size(900,600);StartPosition=FormStartPosition.CenterScreen;
        Font=new Font("Microsoft YaHei UI",10);
        web.KeyDown+=(s,e)=>{
            if(e.KeyData!=(Keys.Control|Keys.L))return;
            e.Handled=true;e.SuppressKeyPress=true;BeginInvoke(new Action(()=>{address.Focus();address.SelectAll();}));
        };
        try{Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);}catch{}
        var bar=new FlowLayoutPanel{Dock=DockStyle.Top,Height=58,Padding=new Padding(8,6,8,5),WrapContents=false};
        bar.Controls.Add(ShellStyle.Button("后退",()=>{if(web.CoreWebView2!=null&&web.CanGoBack)web.GoBack();}));
        bar.Controls.Add(ShellStyle.Button("前进",()=>{if(web.CoreWebView2!=null&&web.CanGoForward)web.GoForward();}));
        bar.Controls.Add(address);bar.Controls.Add(ShellStyle.Button("打开",Navigate));bar.Controls.Add(ShellStyle.Button("刷新",()=>{if(web.CoreWebView2!=null)web.Reload();}));
        bar.Resize+=(s,e)=>address.Width=Math.Max(300,bar.ClientSize.Width-360);
        address.KeyDown+=(s,e)=>{if(e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;Navigate();}};
        Controls.Add(web);Controls.Add(welcome);Controls.Add(progress);Controls.Add(bar);welcome.BringToFront();Theme(dark);
        Shown+=async(s,e)=>{
            try {
                await web.EnsureCoreWebView2Async(environment);var core=web.CoreWebView2;
                core.Settings.AreHostObjectsAllowed=false;core.Settings.IsWebMessageEnabled=false;core.Settings.AreDevToolsEnabled=false;
                core.Settings.IsPasswordAutosaveEnabled=false;core.Settings.IsGeneralAutofillEnabled=false;
                core.NavigationStarting+=(o,a)=>{PageRevision++;if(!ShellPolicy.WebAddress(a.Uri)&&a.Uri!="about:blank"){a.Cancel=true;progress.Text="仅支持 HTTPS 网页地址。";}else {pageReady=false;welcome.Visible=false;}};
                core.SourceChanged+=(o,a)=>{PageRevision++;if(ShellPolicy.WebAddress(core.Source))address.Text=core.Source;};
                core.DocumentTitleChanged+=(o,a)=>{Text=(competitorCollector?"小序本地浏览器 · 竞品采集 · ":(dedicatedLocal?"小序本地浏览器 · ":"小序网页 · "))+core.DocumentTitle;};
                core.NavigationCompleted+=(o,a)=>{pageReady=a.IsSuccess;progress.Text=a.IsSuccess?(competitorCollector?"竞品采集专用本地窗口；登录或验证完成后，请返回经营系统继续更新。":(dedicatedLocal?"可对小序说「在本地浏览器中…」；登录和敏感操作请亲自处理。":"在「电脑任务」允许此窗口，或记住跨窗口授权后，小序可以按任务操作网页。")):"网页加载失败，请检查地址或网络后重试。";};
                core.NewWindowRequested+=async(o,a)=>{
                    if(!a.IsUserInitiated||!ShellPolicy.WebAddress(a.Uri)||WindowCount>=8){a.Handled=true;return;}
                    using(var deferred=a.GetDeferral()) {
                        // Preserve window.opener for user-initiated login popups without exposing any bridge.
                        var child=new BrowserWindow(environment,null,dark);child.Show(this);
                        try{await child.EnsureReady();a.NewWindow=child.web.CoreWebView2;}catch{child.Close();}finally{a.Handled=true;}
                    }
                };
                core.PermissionRequested+=(o,a)=>Permission(this,a,false);
                core.DownloadStarting+=(o,a)=>Download(this,a);
                core.WindowCloseRequested+=(o,a)=>Close();
                Native.BrowserWindows.TryAdd(Handle,0);
                if(dedicatedLocal)Native.LocalBrowserWindows.TryAdd(Handle,this);
                if(initial!=null){address.Text=initial;Navigate();}
                else {welcome.Visible=true;welcome.BringToFront();address.Focus();}
            }catch{progress.Text="网页环境未能启动，请重启小序后再试。";}
        };
        FormClosed+=(s,e)=>{WindowCount--;byte ignored;BrowserWindow local;Native.LocalBrowserWindows.TryRemove(Handle,out local);Native.BrowserWindows.TryRemove(Handle,out ignored);web.Dispose();};
    }
    public async Task EnsureReady(){for(int i=0;i<100&&!IsDisposed;i++){if(web.CoreWebView2!=null)return;await Task.Delay(100);}throw new InvalidOperationException("本地网页启动超时，请重试。");}
    public void OpenAddress(string url) {
        if(!ShellPolicy.WebAddress(url))throw new InvalidOperationException("仅支持 HTTPS 网页地址。");
        pageReady=false;
        if(web.CoreWebView2==null)initial=url;
        else {address.Text=url;Navigate();}
    }
    public void FocusWindow() {
        if(IsDisposed) throw new InvalidOperationException("采集窗口已关闭，请重新开始更新");
        if(WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;
        BringToFront();
        Activate();
    }
    public async Task<string> ExecuteCollectorScriptAsync(string script) {
        if(IsDisposed||web.CoreWebView2==null) throw new InvalidOperationException("采集窗口尚未就绪");
        return await web.CoreWebView2.ExecuteScriptAsync(script);
    }
    public void ValidateLocalPage() {
        if(!dedicatedLocal||IsDisposed||web.CoreWebView2==null||!pageReady||!ShellPolicy.WebAddress(web.CoreWebView2.Source)||welcome.Visible)
            throw new Exception("请在小序本地浏览器打开要操作的 HTTPS 网页，再继续。");
    }
    public Rectangle ContentBounds() {
        ValidateLocalPage();
        return web.RectangleToScreen(web.ClientRectangle);
    }
    public void ValidateLocalAction(string kind,string detail,int x,int y) {
        ValidateLocalPage();
        if(kind=="click"||kind=="scroll") {
            if(!ContentBounds().Contains(x,y)||(kind=="click"&&detail!="left"))
                throw new Exception("本地浏览器任务只能在网页内容区点击或滚动。");
        } else if(kind!="wait"&&(!web.ContainsFocus||detail.StartsWith("CTRL_"))) {
            throw new Exception("请先在网页内容区定位输入框；浏览器工具栏和快捷键由你操作。");
        }
    }
    public void Theme(bool dark){ShellStyle.Apply(this,dark);web.DefaultBackgroundColor=dark?Color.FromArgb(17,18,23):Color.White;}
    protected override bool ProcessCmdKey(ref Message msg,Keys keyData) {
        if(keyData==(Keys.Control|Keys.L)){address.Focus();address.SelectAll();return true;}
        return base.ProcessCmdKey(ref msg,keyData);
    }
    void Navigate(){string value=address.Text.Trim();if(!value.Contains("://"))value="https://"+value;if(!ShellPolicy.WebAddress(value)){progress.Text="请输入完整的 HTTPS 网址。";return;}if(web.CoreWebView2!=null)web.CoreWebView2.Navigate(value);}
    public static void Permission(Form owner,CoreWebView2PermissionRequestedEventArgs e,bool workspace) {
        e.State=CoreWebView2PermissionState.Deny;e.SavesInProfile=false;
        if(!ShellPolicy.WebAddress(e.Uri)||(workspace&&!ShellPolicy.Trusted(e.Uri)))return;
        if(e.PermissionKind!=CoreWebView2PermissionKind.Microphone&&e.PermissionKind!=CoreWebView2PermissionKind.Camera)return;
        string kind=e.PermissionKind==CoreWebView2PermissionKind.Microphone?"麦克风":"摄像头";
        if(MessageBox.Show(owner,new Uri(e.Uri).Host+" 请求使用"+kind+"。是否允许本次使用？","网页权限",MessageBoxButtons.YesNo,MessageBoxIcon.Question)==DialogResult.Yes)e.State=CoreWebView2PermissionState.Allow;
    }
    public static void Download(Form owner,CoreWebView2DownloadStartingEventArgs e) {
        using(var deferred=e.GetDeferral())using(var dialog=new SaveFileDialog()) {
            string name=Path.GetFileName(e.ResultFilePath);if(String.IsNullOrWhiteSpace(name))name="download";
            dialog.FileName=name;dialog.Title="保存下载文件";dialog.OverwritePrompt=true;
            if(dialog.ShowDialog(owner)==DialogResult.OK){e.ResultFilePath=dialog.FileName;e.Handled=false;}
            else e.Cancel=true;
        }
    }
}

sealed class EmbeddedBrowserHost : Panel {
    sealed class EmbeddedTab {
        public WebView2 Web;
        public Panel Pill;
        public Button SelectBtn;
        public Button CloseBtn;
        public string Title;
        public string Url;
        public bool Ready;
        public bool Disposed;
    }

    public event Action<string> PopoutRequested;
    public event Action<string> WindowActionRequested;
    public event Action<string, string, bool> PageStateChanged;

    void NotifyPageState() {
        var handler = PageStateChanged;
        if(handler != null) {
            handler(activeTab != null ? (activeTab.Url ?? "") : "", activeTab != null ? (activeTab.Title ?? "") : "", Visible);
        }
    }

    readonly ToolTip tips = new ToolTip();
    readonly Panel chrome = new Panel { Dock = DockStyle.Top, Height = 73 };
    readonly Panel tabBar = new Panel { Dock = DockStyle.Top, Height = 36, Padding = new Padding(6, 5, 6, 3) };
    readonly Panel tabListHost = new Panel { Dock = DockStyle.Fill };
    readonly Panel windowCtrl = new Panel { Dock = DockStyle.Right, Width = 92 };
    readonly Panel navBar = new Panel { Dock = DockStyle.Top, Height = 36, Padding = new Padding(6, 4, 6, 5) };
    readonly Panel navLeft = new Panel { Dock = DockStyle.Left, Width = 92 };
    readonly Panel addressWrap = new Panel { Dock = DockStyle.Fill, Padding = new Padding(10, 5, 8, 4) };
    readonly Panel divider = new Panel { Dock = DockStyle.Bottom, Height = 1 };
    readonly Panel contentArea = new Panel { Dock = DockStyle.Fill };
    readonly TextBox addressBar = new TextBox { Dock = DockStyle.Fill, BorderStyle = BorderStyle.None, Margin = Padding.Empty, Font = new Font("Microsoft YaHei UI", 9.5f) };
    readonly Label hintLabel = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Microsoft YaHei UI", 11), Text = "原生 60fps 浏览器已就绪：在上方输入 HTTPS 网址，或点击「+」新建标签页" };
    readonly Button newTabBtn;
    readonly Button backBtn;
    readonly Button fwdBtn;
    readonly Button reloadBtn;
    readonly Button goBtn;
    readonly Button popoutBtn;
    readonly Button fullscreenBtn;
    readonly Button closePanelBtn;
    readonly List<EmbeddedTab> tabs = new List<EmbeddedTab>();
    CoreWebView2Environment environment;
    EmbeddedTab activeTab;
    bool darkTheme;

    static Button IconButton(string text, int x, int width, Action click) {
        var b = new Button {
            Text = text,
            Location = new Point(x, 0),
            Size = new Size(width, 26),
            FlatStyle = FlatStyle.Flat,
            TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Microsoft YaHei UI", 9.5f),
            Cursor = Cursors.Hand,
            TabStop = false,
            Margin = Padding.Empty,
            Padding = Padding.Empty
        };
        b.FlatAppearance.BorderSize = 0;
        b.Click += (s, e) => click();
        return b;
    }

    public EmbeddedBrowserHost() {
        Visible = false;
        BorderStyle = BorderStyle.None;

        newTabBtn = new Button {
            Text = "+",
            Size = new Size(26, 26),
            FlatStyle = FlatStyle.Flat,
            TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Microsoft YaHei UI", 10f),
            Cursor = Cursors.Hand,
            TabStop = false,
            Margin = Padding.Empty,
            Padding = Padding.Empty
        };
        newTabBtn.FlatAppearance.BorderSize = 0;
        newTabBtn.Click += (s, e) => {
            if(environment!=null) { var ignored = OpenTabAsync(environment, null); }
        };
        tips.SetToolTip(newTabBtn, "打开新标签页");
        tabListHost.Controls.Add(newTabBtn);
        tabListHost.Resize += (s, e) => LayoutTabs();

        popoutBtn = IconButton("\u2197", 2, 28, () => {
            string current = activeTab!=null && ShellPolicy.WebAddress(activeTab.Url) ? activeTab.Url : ShellPolicy.Origin;
            var handler = PopoutRequested;
            if(handler!=null) handler(current);
        });
        fullscreenBtn = IconButton("\u25a1", 32, 28, () => {
            var handler = WindowActionRequested;
            if(handler!=null) handler("toggle-fullscreen");
        });
        closePanelBtn = IconButton("\u00bb", 62, 28, () => {
            var handler = WindowActionRequested;
            if(handler!=null) handler("close");
        });
        tips.SetToolTip(popoutBtn, "弹出独立窗口");
        tips.SetToolTip(fullscreenBtn, "全屏查看 / 退出全屏");
        tips.SetToolTip(closePanelBtn, "收起浏览器面板");
        windowCtrl.Controls.Add(popoutBtn);
        windowCtrl.Controls.Add(fullscreenBtn);
        windowCtrl.Controls.Add(closePanelBtn);

        tabBar.Controls.Add(tabListHost);
        tabBar.Controls.Add(windowCtrl);

        backBtn = IconButton("\u2190", 0, 28, () => { if(activeTab!=null && activeTab.Web.CoreWebView2!=null && activeTab.Web.CanGoBack) activeTab.Web.GoBack(); });
        fwdBtn = IconButton("\u2192", 30, 28, () => { if(activeTab!=null && activeTab.Web.CoreWebView2!=null && activeTab.Web.CanGoForward) activeTab.Web.GoForward(); });
        reloadBtn = IconButton("\u21bb", 60, 28, () => { if(activeTab!=null && activeTab.Web.CoreWebView2!=null) activeTab.Web.Reload(); });
        tips.SetToolTip(backBtn, "后退");
        tips.SetToolTip(fwdBtn, "前进");
        tips.SetToolTip(reloadBtn, "刷新网页");
        navLeft.Controls.Add(backBtn);
        navLeft.Controls.Add(fwdBtn);
        navLeft.Controls.Add(reloadBtn);

        goBtn = IconButton("\u21b5", 0, 28, NavigateFromBar);
        goBtn.Dock = DockStyle.Right;
        goBtn.Width = 30;
        goBtn.Height = 27;
        tips.SetToolTip(goBtn, "打开网址");

        addressBar.KeyDown += (s, e) => {
            if(e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; NavigateFromBar(); }
        };
        addressWrap.Controls.Add(addressBar);

        navBar.Controls.Add(addressWrap);
        navBar.Controls.Add(goBtn);
        navBar.Controls.Add(navLeft);

        chrome.Controls.Add(divider);
        chrome.Controls.Add(navBar);
        chrome.Controls.Add(tabBar);
        contentArea.Controls.Add(hintLabel);
        Controls.Add(contentArea);
        Controls.Add(chrome);
        Theme(false);
        LayoutTabs();
    }

    void LayoutTabs() {
        int avail = Math.Max(40, tabListHost.ClientSize.Width);
        int count = tabs.Count;
        int pillWidth = count > 0 ? Math.Max(68, Math.Min(156, (avail - 32) / count - 4)) : 120;
        int x = 0;
        foreach(var tab in tabs) {
            tab.Pill.SetBounds(x, 0, pillWidth, 26);
            x += pillWidth + 4;
        }
        newTabBtn.Location = new Point(Math.Min(x, Math.Max(0, avail - 26)), 0);
    }

    public void Theme(bool dark) {
        darkTheme = dark;
        BackColor = dark ? Color.FromArgb(16, 18, 24) : Color.White;
        chrome.BackColor = dark ? Color.FromArgb(18, 21, 29) : Color.FromArgb(241, 244, 250);
        tabBar.BackColor = chrome.BackColor;
        tabListHost.BackColor = chrome.BackColor;
        windowCtrl.BackColor = chrome.BackColor;
        navBar.BackColor = chrome.BackColor;
        navLeft.BackColor = chrome.BackColor;
        divider.BackColor = dark ? Color.FromArgb(34, 39, 52) : Color.FromArgb(222, 227, 238);
        addressWrap.BackColor = dark ? Color.FromArgb(28, 32, 43) : Color.White;
        addressBar.BackColor = addressWrap.BackColor;
        addressBar.ForeColor = dark ? Color.FromArgb(232, 236, 248) : Color.FromArgb(32, 38, 56);
        contentArea.BackColor = dark ? Color.FromArgb(16, 18, 24) : Color.White;
        hintLabel.BackColor = contentArea.BackColor;
        hintLabel.ForeColor = dark ? Color.FromArgb(160, 170, 194) : Color.FromArgb(100, 108, 128);

        Color btnBg = chrome.BackColor;
        Color btnFg = dark ? Color.FromArgb(186, 194, 214) : Color.FromArgb(72, 80, 102);
        Color btnHover = dark ? Color.FromArgb(38, 44, 59) : Color.FromArgb(226, 231, 242);
        foreach(Button b in new[]{newTabBtn, backBtn, fwdBtn, reloadBtn, goBtn, popoutBtn, fullscreenBtn, closePanelBtn}) {
            b.BackColor = btnBg;
            b.ForeColor = btnFg;
            b.FlatAppearance.MouseOverBackColor = btnHover;
        }
        foreach(var tab in tabs) {
            tab.Web.DefaultBackgroundColor = dark ? Color.FromArgb(16, 18, 24) : Color.White;
            RefreshTabStyle(tab);
        }
    }

    void RefreshTabStyle(EmbeddedTab tab) {
        bool selected = tab == activeTab;
        if(darkTheme) {
            tab.Pill.BackColor = selected ? Color.FromArgb(38, 46, 66) : Color.FromArgb(24, 27, 37);
            tab.SelectBtn.BackColor = tab.Pill.BackColor;
            tab.SelectBtn.ForeColor = selected ? Color.White : Color.FromArgb(168, 176, 198);
            tab.SelectBtn.FlatAppearance.MouseOverBackColor = Color.FromArgb(46, 55, 78);
            tab.CloseBtn.BackColor = tab.Pill.BackColor;
            tab.CloseBtn.ForeColor = Color.FromArgb(148, 158, 180);
            tab.CloseBtn.FlatAppearance.MouseOverBackColor = Color.FromArgb(58, 66, 90);
        } else {
            tab.Pill.BackColor = selected ? Color.White : Color.FromArgb(228, 232, 242);
            tab.SelectBtn.BackColor = tab.Pill.BackColor;
            tab.SelectBtn.ForeColor = selected ? Color.FromArgb(25, 32, 48) : Color.FromArgb(90, 98, 120);
            tab.SelectBtn.FlatAppearance.MouseOverBackColor = Color.FromArgb(236, 240, 248);
            tab.CloseBtn.BackColor = tab.Pill.BackColor;
            tab.CloseBtn.ForeColor = Color.FromArgb(120, 128, 146);
            tab.CloseBtn.FlatAppearance.MouseOverBackColor = Color.FromArgb(215, 220, 234);
        }
    }

    public void HidePanel() {
        if(Visible) { Visible = false; NotifyPageState(); }
    }

    public async Task SyncBoundsAsync(CoreWebView2Environment env, Size hostSize, int x, int y, int width, int height, string url) {
        environment = env;
        int cx = Math.Max(0, x);
        int cy = Math.Max(0, y);
        int cw = Math.Max(100, Math.Min(width, Math.Max(100, hostSize.Width - cx)));
        int ch = Math.Max(100, Math.Min(height, Math.Max(100, hostSize.Height - cy)));
        Rectangle next = new Rectangle(cx, cy, cw, ch);
        if(Bounds != next) Bounds = next;
        if(!Visible) { Visible = true; BringToFront(); }
        LayoutTabs();
        if(tabs.Count == 0) {
            await OpenTabAsync(env, url);
        } else if(url != null && ShellPolicy.WebAddress(url)) {
            await NavigateActiveAsync(env, url);
        }
    }

    public async Task NavigateAsync(CoreWebView2Environment env, string url, string command) {
        environment = env;
        if(command == "popout") {
            string current = activeTab != null && ShellPolicy.WebAddress(activeTab.Url) ? activeTab.Url : ShellPolicy.Origin;
            var handler = PopoutRequested;
            if(handler != null) handler(current);
            return;
        }
        if(command == "new-tab") {
            await OpenTabAsync(env, url);
            return;
        }
        if(activeTab == null) {
            await OpenTabAsync(env, url);
            return;
        }
        if(url != null && ShellPolicy.WebAddress(url)) {
            await NavigateActiveAsync(env, url);
            return;
        }
        if(activeTab.Web.CoreWebView2 == null) return;
        if(command == "back" && activeTab.Web.CanGoBack) activeTab.Web.GoBack();
        else if(command == "forward" && activeTab.Web.CanGoForward) activeTab.Web.GoForward();
        else if(command == "reload") activeTab.Web.Reload();
    }

    void NavigateFromBar() {
        string value = addressBar.Text.Trim();
        if(value.Length == 0) return;
        if(!value.Contains("://")) value = "https://" + value;
        if(!ShellPolicy.WebAddress(value)) return;
        if(environment != null) {
            var ignored = NavigateAsync(environment, value, null);
        }
    }

    async Task OpenTabAsync(CoreWebView2Environment env, string initialUrl) {
        environment = env;
        if(tabs.Count >= 8) {
            if(initialUrl != null && ShellPolicy.WebAddress(initialUrl)) await NavigateActiveAsync(env, initialUrl);
            return;
        }
        var tab = new EmbeddedTab { Title = "新网页", Url = initialUrl ?? "" };
        tab.Web = new WebView2 { Dock = DockStyle.Fill, Visible = false, DefaultBackgroundColor = darkTheme ? Color.FromArgb(16, 18, 24) : Color.White };
        tab.Pill = new Panel { Height = 26, Width = 148, Margin = Padding.Empty };
        tab.SelectBtn = new Button { Text = "新网页", Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat, TextAlign = ContentAlignment.MiddleLeft, Padding = new Padding(8, 0, 0, 0), Font = new Font("Microsoft YaHei UI", 9f), Cursor = Cursors.Hand, TabStop = false };
        tab.SelectBtn.FlatAppearance.BorderSize = 0;
        tab.CloseBtn = new Button { Text = "\u00d7", Dock = DockStyle.Right, Width = 24, FlatStyle = FlatStyle.Flat, TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Microsoft YaHei UI", 9.5f), Cursor = Cursors.Hand, TabStop = false };
        tab.CloseBtn.FlatAppearance.BorderSize = 0;
        tab.SelectBtn.Click += (s, e) => ActivateTab(tab);
        tab.CloseBtn.Click += (s, e) => CloseTab(tab);
        tab.Pill.Controls.Add(tab.SelectBtn);
        tab.Pill.Controls.Add(tab.CloseBtn);

        tabs.Add(tab);
        tabListHost.Controls.Add(tab.Pill);
        contentArea.Controls.Add(tab.Web);
        LayoutTabs();
        ActivateTab(tab);

        try {
            await tab.Web.EnsureCoreWebView2Async(env);
            if(tab.Disposed || IsDisposed) return;
            var core = tab.Web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.NavigationStarting += (o, a) => {
                if(!ShellPolicy.WebAddress(a.Uri) && a.Uri != "about:blank") { a.Cancel = true; }
            };
            core.SourceChanged += (o, a) => {
                if(ShellPolicy.WebAddress(core.Source)) {
                    tab.Url = core.Source;
                    if(tab == activeTab && !addressBar.Focused) addressBar.Text = tab.Url;
                    if(tab == activeTab) NotifyPageState();
                }
            };
            core.DocumentTitleChanged += (o, a) => {
                string t = core.DocumentTitle ?? "";
                tab.Title = t.Length > 0 ? t : "网页";
                tab.SelectBtn.Text = tab.Title.Length > 10 ? tab.Title.Substring(0, 9) + "…" : tab.Title;
                if(tab == activeTab) NotifyPageState();
            };
            core.NavigationCompleted += (o, a) => {
                if(tab == activeTab) NotifyPageState();
            };
            core.NewWindowRequested += (o, a) => {
                a.Handled = true;
                if(a.IsUserInitiated && ShellPolicy.WebAddress(a.Uri)) {
                    var ignored = OpenTabAsync(env, a.Uri);
                }
            };
            Form owner = FindForm();
            core.PermissionRequested += (o, a) => { if(owner!=null) BrowserWindow.Permission(owner, a, false); else a.State = CoreWebView2PermissionState.Deny; };
            core.DownloadStarting += (o, a) => { if(owner!=null) BrowserWindow.Download(owner, a); else a.Cancel = true; };
            core.WindowCloseRequested += (o, a) => CloseTab(tab);
            tab.Ready = true;
            if(!String.IsNullOrEmpty(tab.Url) && ShellPolicy.WebAddress(tab.Url)) {
                core.Navigate(tab.Url);
            }
        } catch {
            tab.SelectBtn.Text = "启动失败";
        }
    }

    async Task NavigateActiveAsync(CoreWebView2Environment env, string url) {
        if(!ShellPolicy.WebAddress(url)) return;
        if(activeTab == null) {
            await OpenTabAsync(env, url);
            return;
        }
        activeTab.Url = url;
        addressBar.Text = url;
        if(activeTab.Ready && activeTab.Web.CoreWebView2 != null) {
            activeTab.Web.CoreWebView2.Navigate(url);
        }
    }

    void ActivateTab(EmbeddedTab target) {
        activeTab = target;
        hintLabel.Visible = target == null;
        foreach(var tab in tabs) {
            bool on = tab == target;
            tab.Web.Visible = on;
            if(on) tab.Web.BringToFront();
            RefreshTabStyle(tab);
        }
        if(target != null) {
            addressBar.Text = target.Url ?? "";
        } else {
            addressBar.Text = "";
        }
        NotifyPageState();
    }

    void CloseTab(EmbeddedTab target) {
        if(!tabs.Remove(target)) return;
        target.Disposed = true;
        tabListHost.Controls.Remove(target.Pill);
        contentArea.Controls.Remove(target.Web);
        target.Pill.Dispose();
        target.Web.Dispose();
        LayoutTabs();
        if(activeTab == target) {
            ActivateTab(tabs.Count > 0 ? tabs[tabs.Count - 1] : null);
        }
    }

    protected override void Dispose(bool disposing) {
        if(disposing) {
            tips.Dispose();
            foreach(var tab in tabs.ToArray()) {
                tab.Disposed = true;
                tab.Web.Dispose();
            }
            tabs.Clear();
        }
        base.Dispose(disposing);
    }
}
}
