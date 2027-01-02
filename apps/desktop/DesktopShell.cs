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
using Microsoft.Win32;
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
    /// <summary>识别受信任同源下仅用于触发文件下载的附件直链，避免污染 pendingUrl 或触发页面状态清理。</summary>
    public static bool IsDownloadOnlyUrl(string value) {
        if(!Trusted(value))return false;
        Uri uri;
        if(!Uri.TryCreate(value,UriKind.Absolute,out uri))return false;
        string path=(uri.AbsolutePath??"").ToLowerInvariant();
        if(path.StartsWith("/downloads/",StringComparison.Ordinal) &&
            (path.EndsWith(".exe",StringComparison.Ordinal)||path.EndsWith(".zip",StringComparison.Ordinal)||
             path.EndsWith(".msi",StringComparison.Ordinal)||path.EndsWith(".dmg",StringComparison.Ordinal)))return true;
        if(path.EndsWith("/export-psd",StringComparison.Ordinal)||
            path.EndsWith("/export-zip",StringComparison.Ordinal)||
            path.EndsWith("/jianying-draft",StringComparison.Ordinal)||
            path.EndsWith("/ae-script",StringComparison.Ordinal))return true;
        string query=uri.Query??"";
        if(Regex.IsMatch(query,@"(^|[?&])download=(1|true)($|&)",RegexOptions.IgnoreCase))return true;
        return false;
    }
    /// <summary>判断 WebView2 NavigationCompleted 失败是否需要弹出全屏断连遮罩，屏蔽附件下载引起的中止事件。</summary>
    public static bool ShouldShowNavigationError(bool isSuccess,CoreWebView2WebErrorStatus errorStatus,bool hasLoadedPage,bool recentDownload,bool isDownloadNavigation) {
        if(isSuccess)return false;
        bool abortedOrCanceled = errorStatus==CoreWebView2WebErrorStatus.ConnectionAborted ||
            errorStatus==CoreWebView2WebErrorStatus.OperationCanceled ||
            errorStatus==CoreWebView2WebErrorStatus.Unknown;
        if((isDownloadNavigation||recentDownload)&&abortedOrCanceled)return false;
        if(hasLoadedPage && errorStatus==CoreWebView2WebErrorStatus.OperationCanceled)return false;
        return true;
    }
    public static Dictionary<string,object> Message(string source,string current,string raw) {
        if(!Trusted(source)||!Trusted(current)||raw==null||raw.Length>5000000) throw new Exception("不支持的客户端请求");
        var parser=new JavaScriptSerializer { MaxJsonLength=5000000, RecursionLimit=16 };
        var d=AssistantForm.D(parser.DeserializeObject(raw));
        string channel=AssistantForm.S(d,"channel"), action=AssistantForm.S(d,"action");
        if(raw.Length>262144 && (channel!="xuti-desktop"||(action!="engine-chat"&&action!="detail-local-compose"&&action!="local-asr-transcribe")))throw new Exception("请求过长");
        if(action=="local-asr-transcribe" && raw.Length>2200000) throw new Exception("录音请求过长");
        if(channel=="xuti-desktop" && action.StartsWith("engine-",StringComparison.Ordinal)){
            SubscriptionEngines.Validate(d,action,source,current);return d;
        }
        if(channel=="xuti-desktop" && action.StartsWith("chrome-devtools-",StringComparison.Ordinal)){
            if(raw.Length>32768)throw new Exception("请求过长");
            ChromeDevToolsBridge.Validate(d,action,source,current);return d;
        }
        bool localSession=action.StartsWith("local-session-",StringComparison.Ordinal)||action=="local-jst-export"||action=="local-compass-download";
        if(channel=="xuti-desktop" && action.StartsWith("workspace-",StringComparison.Ordinal)){
            if(raw.Length>8192 || new Uri(source).AbsolutePath!="/my-workspace" ||
                new Uri(current).AbsolutePath!="/my-workspace")throw new InvalidOperationException("请从我的工作台使用独立任务。");
            IndependentBrowser.Validate(d,action);return d;
        }
        if(channel=="xuti-desktop" && action.StartsWith("detail-local-",StringComparison.Ordinal)) {
            LocalDetailStudio.ValidateAction(d,action,source,current);
            return d;
        }
        if(action!="local-jst-export" && action!="local-asr-transcribe" && raw.Length>4096) throw new Exception("不支持的客户端请求");
        bool localMedia=new[]{"media-index-open","media-index-page","media-index-preview","media-index-file","media-index-excerpt"}.Contains(action);
        bool embedded=new[]{"embedded-browser-sync","embedded-browser-navigate","embedded-browser-hide"}.Contains(action);
        bool competitorCollect=action.StartsWith("competitor-collect-",StringComparison.Ordinal);
        if(channel!="xuti-desktop"||(!localSession&&!localMedia&&!embedded&&!competitorCollect&&!new[]{"status","pair","authorize","show-tasks","open-local-browser","pick-local-folder","theme","copilot-guide-preview","copilot-guide-clear","copilot-capture-context","copilot-hud-show","copilot-hud-hide","copilot-hud-live-state","live-perception-status","live-stream-frame","live-guide-highlight","live-launch-app","live-desktop-action","wake-task-poll","local-asr-status","local-asr-transcribe"}.Contains(action))) throw new Exception("不支持的客户端请求");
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
                if(d.Keys.Any(k=>!new[]{"channel","action","id","visible","x","y","width","height","url","chromeless","tabKey"}.Contains(k))) throw new Exception("请求无效");
                if(!d.ContainsKey("visible")||!(d["visible"] is bool)) throw new Exception("显示状态无效");
                bool vis=(bool)d["visible"];
                if(vis) {
                    foreach(string coord in new[]{"x","y","width","height"}) {
                        if(!d.ContainsKey(coord)||!IsFiniteNumber(d[coord])) throw new Exception("区域坐标无效");
                    }
                    double x=Convert.ToDouble(d["x"]), y=Convert.ToDouble(d["y"]), w=Convert.ToDouble(d["width"]), h=Convert.ToDouble(d["height"]);
                    if(x<-4096||x>8192||y<-4096||y>8192||w<100||w>8192||h<100||h>8192) throw new Exception("内嵌区域尺寸超出范围");
                }
                if(d.ContainsKey("chromeless") && !(d["chromeless"] is bool)) throw new Exception("视口模式参数无效");
                if(d.ContainsKey("tabKey") && (!(d["tabKey"] is string) || !Regex.IsMatch((string)d["tabKey"], @"^[a-zA-Z0-9_-]{1,64}$"))) throw new Exception("标签标识无效");
                if(d.ContainsKey("url") && (!(d["url"] is string) || !WebAddress((string)d["url"]))) throw new Exception("仅支持 HTTPS 网页地址。");
                return d;
            }
            if(d.Keys.Any(k=>!new[]{"channel","action","id","url","command","tabKey"}.Contains(k))) throw new Exception("请求无效");
            if(!d.ContainsKey("url") && !d.ContainsKey("command")) throw new Exception("导航请求无效");
            if(d.ContainsKey("tabKey") && (!(d["tabKey"] is string) || !Regex.IsMatch((string)d["tabKey"], @"^[a-zA-Z0-9_-]{1,64}$"))) throw new Exception("标签标识无效");
            if(d.ContainsKey("url") && (!(d["url"] is string) || !WebAddress((string)d["url"]))) throw new Exception("仅支持 HTTPS 网页地址。");
            if(d.ContainsKey("command") && !new[]{"back","forward","reload","new-tab","close-tab","popout"}.Contains(AssistantForm.S(d,"command"))) throw new Exception("不支持的浏览器指令");
            return d;
        }
        if((action=="live-desktop-action" || action=="live-guide-highlight") && d.ContainsKey("frameId")) {
            Guid captured;
            if(!Guid.TryParse(AssistantForm.S(d,"frameId"),out captured))throw new Exception("画面编号无效");
        }
        if(action=="theme") {
            if(d.Keys.Any(k=>!new[]{"channel","action","value"}.Contains(k))||!new[]{"light","dark"}.Contains(AssistantForm.S(d,"value"))) throw new Exception("主题无效");
        } else if(action=="live-stream-frame") {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id","maxWidth","maxBytes","includeOcr","drawGrid"}.Contains(k))) throw new Exception("请求无效");
            if(d.ContainsKey("maxWidth") && (!IsFiniteNumber(d["maxWidth"]) || Convert.ToDouble(d["maxWidth"])<320 || Convert.ToDouble(d["maxWidth"])>1280)) throw new Exception("帧宽度参数无效");
            if(d.ContainsKey("maxBytes") && (!IsFiniteNumber(d["maxBytes"]) || Convert.ToDouble(d["maxBytes"])<12000 || Convert.ToDouble(d["maxBytes"])>120000)) throw new Exception("帧体积参数无效");
            if(d.ContainsKey("includeOcr") && !(d["includeOcr"] is bool)) throw new Exception("OCR 开关参数无效");
            if(d.ContainsKey("drawGrid") && !(d["drawGrid"] is bool)) throw new Exception("网格开关参数无效");
        } else if(action=="live-launch-app") {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id","app"}.Contains(k))) throw new Exception("请求无效");
            if(!Native.IsWhitelistApp(AssistantForm.S(d,"app"))) throw new Exception("不允许自动启动非白名单应用");
        } else if(action=="live-desktop-action") {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id","kind","x","y","button","text","pressEnter","key","direction","amount","description","targetText","frameId"}.Contains(k))) throw new Exception("请求无效");
            string kind=AssistantForm.S(d,"kind");
            if(d.ContainsKey("description") && (!(d["description"] is string) || ((string)d["description"]).Length>160)) throw new Exception("操作说明无效");
            if(d.ContainsKey("targetText") && (!(d["targetText"] is string) || ((string)d["targetText"]).Length>80)) throw new Exception("目标文字参数无效");
            if(kind=="click") {
                if(d.Keys.Any(k=>new[]{"text","key","direction","amount","pressEnter"}.Contains(k))) throw new Exception("点击参数无效");
                foreach(string coord in new[]{"x","y"}) {
                    if(!d.ContainsKey(coord)||!IsFiniteNumber(d[coord])||Convert.ToDouble(d[coord])<0||Convert.ToDouble(d[coord])>1000) throw new Exception("点击坐标无效");
                }
                if(d.ContainsKey("button") && (!(d["button"] is string) || !new[]{"left","right","double"}.Contains((string)d["button"]))) throw new Exception("点击类型无效");
            } else if(kind=="type") {
                if(d.Keys.Any(k=>new[]{"button","key","direction","amount"}.Contains(k))) throw new Exception("输入参数无效");
                if(!d.ContainsKey("text") || !(d["text"] is string) || !Native.IsSafeLiveText((string)d["text"])) throw new Exception("输入内容不安全或无效");
                bool hasX=d.ContainsKey("x"), hasY=d.ContainsKey("y");
                if(hasX!=hasY) throw new Exception("输入坐标须成对提供");
                if(hasX && hasY) {
                    foreach(string coord in new[]{"x","y"}) {
                        if(!IsFiniteNumber(d[coord])||Convert.ToDouble(d[coord])<0||Convert.ToDouble(d[coord])>1000) throw new Exception("输入坐标无效");
                    }
                }
                if(d.ContainsKey("pressEnter") && !(d["pressEnter"] is bool)) throw new Exception("回车参数无效");
            } else if(kind=="key") {
                if(d.Keys.Any(k=>new[]{"x","y","button","text","pressEnter","direction","amount","targetText"}.Contains(k))) throw new Exception("按键参数无效");
                if(!d.ContainsKey("key") || !(d["key"] is string) || !Native.IsLiveSafeKey((string)d["key"])) throw new Exception("不允许发送非白名单快捷键");
            } else if(kind=="scroll") {
                if(d.Keys.Any(k=>new[]{"button","text","pressEnter","key","targetText"}.Contains(k))) throw new Exception("滚动参数无效");
                foreach(string coord in new[]{"x","y"}) {
                    if(!d.ContainsKey(coord)||!IsFiniteNumber(d[coord])||Convert.ToDouble(d[coord])<0||Convert.ToDouble(d[coord])>1000) throw new Exception("滚动坐标无效");
                }
                if(!d.ContainsKey("direction") || !(d["direction"] is string) || !new[]{"up","down"}.Contains((string)d["direction"])) throw new Exception("滚动方向无效");
                if(d.ContainsKey("amount") && (!IsFiniteNumber(d["amount"])||Convert.ToDouble(d["amount"])<1||Convert.ToDouble(d["amount"])>6)) throw new Exception("滚动格数无效");
            } else {
                throw new Exception("不支持的实况直接操作类型");
            }
        } else if(action=="wake-task-poll" || action=="local-asr-status") {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id"}.Contains(k))) throw new Exception("请求无效");
        } else if(action=="local-asr-transcribe") {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id","audio","screenHints"}.Contains(k))) throw new Exception("请求无效");
            if(!d.ContainsKey("audio") || !(d["audio"] is string)) throw new Exception("录音参数无效");
            string audioB64 = (string)d["audio"];
            if(audioB64.Length < 64 || audioB64.Length > 2100000 || !Regex.IsMatch(audioB64, @"^[A-Za-z0-9+/]+={0,2}$")) throw new Exception("录音编码格式无效");
            if(d.ContainsKey("screenHints")) {
                var arr = d["screenHints"] as System.Collections.IEnumerable;
                if(arr == null || d["screenHints"] is string) throw new Exception("屏幕词表参数无效");
                int cnt = 0;
                foreach(object item in arr) {
                    cnt++;
                    if(cnt > 64 || !(item is string) || ((string)item).Length > 40) throw new Exception("屏幕词表项无效");
                }
            }
        } else if(action=="live-guide-highlight") {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id","x","y","w","h","label","stepHint","frameId"}.Contains(k))) throw new Exception("请求无效");
            foreach(string coord in new[]{"x","y"}) {
                if(!d.ContainsKey(coord)||!IsFiniteNumber(d[coord])||Convert.ToDouble(d[coord])<0||Convert.ToDouble(d[coord])>1000) throw new Exception("引导坐标无效");
            }
            if(d.ContainsKey("w") && (!IsFiniteNumber(d["w"]) || Convert.ToDouble(d["w"])<10 || Convert.ToDouble(d["w"])>1000)) throw new Exception("引导宽度无效");
            if(d.ContainsKey("h") && (!IsFiniteNumber(d["h"]) || Convert.ToDouble(d["h"])<10 || Convert.ToDouble(d["h"])>1000)) throw new Exception("引导高度无效");
            if(!d.ContainsKey("label") || !(d["label"] is string) || ((string)d["label"]).Trim().Length<1 || ((string)d["label"]).Length>160) throw new Exception("引导标题无效");
            if(d.ContainsKey("stepHint") && (!(d["stepHint"] is string) || ((string)d["stepHint"]).Length>240)) throw new Exception("引导提示无效");
        } else if(action=="copilot-hud-live-state") {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id","active","phase","windowTitle","caption","minimizeHost"}.Contains(k))) throw new Exception("请求无效");
            if(!d.ContainsKey("active") || !(d["active"] is bool)) throw new Exception("实况状态无效");
            if(d.ContainsKey("minimizeHost") && !(d["minimizeHost"] is bool)) throw new Exception("最小化参数无效");
            if(d.ContainsKey("phase") && (!(d["phase"] is string) || ((string)d["phase"]).Length>32)) throw new Exception("实况阶段无效");
            if(d.ContainsKey("windowTitle") && (!(d["windowTitle"] is string) || ((string)d["windowTitle"]).Length>200)) throw new Exception("窗口标题无效");
            if(d.ContainsKey("caption") && (!(d["caption"] is string) || ((string)d["caption"]).Length>500)) throw new Exception("字幕内容无效");
        } else {
            Guid id;
            if(!Guid.TryParse(AssistantForm.S(d,"id"),out id)||d.Keys.Any(k=>!new[]{"channel","action","id","code","deviceId","url"}.Contains(k))) throw new Exception("请求无效");
            if(action=="pair"&&!Regex.IsMatch(AssistantForm.S(d,"code"),"^[a-f0-9]{32}$")) throw new Exception("配对码无效");
            if(action!="pair"&&d.ContainsKey("code")) throw new Exception("请求无效");
            if(action=="authorize"&&!Guid.TryParse(AssistantForm.S(d,"deviceId"),out id)) throw new Exception("设备无效");
            if(action!="authorize"&&d.ContainsKey("deviceId")) throw new Exception("请求无效");
            if(action=="pick-local-folder"&&d.Keys.Any(k=>!new[]{"channel","action","id"}.Contains(k))) throw new Exception("请求无效");
            if((action=="copilot-guide-preview"||action=="copilot-guide-clear"||action=="copilot-capture-context"||action=="copilot-hud-show"||action=="copilot-hud-hide"||action=="live-perception-status")&&d.Keys.Any(k=>!new[]{"channel","action","id"}.Contains(k))) throw new Exception("请求无效");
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
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="embedded-browser-sync",id=Guid.NewGuid().ToString(),visible=true,x=100,y=100,width=640,height=480,chromeless=true,tabKey="ext-tab-1",url="https://www.baidu.com/"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="embedded-browser-navigate",id=Guid.NewGuid().ToString(),command="close-tab",tabKey="ext-tab-1"}));
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="embedded-browser-sync",id=Guid.NewGuid().ToString(),visible=true,x=100,y=100,width=640,height=480,tabKey="../bad"}),j.Serialize(new{channel="xuti-desktop",action="embedded-browser-sync",id=Guid.NewGuid().ToString(),visible=true,x=100,y=100,width=640,height=480,chromeless="yes"})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid chromeless embedded request accepted");
            }
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="pick-local-folder",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="copilot-guide-preview",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="copilot-guide-clear",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="copilot-capture-context",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="copilot-hud-show",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="copilot-hud-hide",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="copilot-hud-live-state",id=Guid.NewGuid().ToString(),active=true,phase="listening",windowTitle="Excel",caption="正在看当前窗口",minimizeHost=true}));
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="copilot-hud-live-state",id=Guid.NewGuid().ToString()}),j.Serialize(new{channel="xuti-desktop",action="copilot-hud-live-state",id=Guid.NewGuid().ToString(),active="yes"}),j.Serialize(new{channel="xuti-desktop",action="copilot-hud-live-state",id=Guid.NewGuid().ToString(),active=true,extra="bad"})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid copilot-hud-live-state request accepted");
            }
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-perception-status",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-stream-frame",id=Guid.NewGuid().ToString(),maxWidth=960,maxBytes=44000}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-stream-frame",id=Guid.NewGuid().ToString(),maxWidth=960,maxBytes=44000,includeOcr=false,drawGrid=true}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-launch-app",id=Guid.NewGuid().ToString(),app="wechat"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="wake-task-poll",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="local-asr-status",id=Guid.NewGuid().ToString()}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="local-asr-transcribe",id=Guid.NewGuid().ToString(),audio=new string('A',128),screenHints=new[]{"导出报表","保存"}}));
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="local-asr-transcribe",id=Guid.NewGuid().ToString(),audio="bad!base64"}),j.Serialize(new{channel="xuti-desktop",action="local-asr-status",id=Guid.NewGuid().ToString(),extra=1})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid local-asr request accepted");
            }
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-guide-highlight",id=Guid.NewGuid().ToString(),x=200,y=300,w=120,h=48,label="搜索框",stepHint="点击这里输入歌名"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="click",x=500,y=300,button="left",targetText="确定",description="点击按钮"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="type",text="你好",x=400,y=200,pressEnter=false,targetText="搜索框",description="输入文字"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="key",key="CTRL_A",description="全选"}));
            Message(Origin,Origin,j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="scroll",x=500,y=500,direction="down",amount=3,description="向下滚动"}));
            foreach(string bad in new[]{
                j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="click",x=1200,y=300,description="越界"}),
                j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="key",key="WIN_R",description="危险键"}),
                j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="key",key="COPY",description="非实况键"}),
                j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="key",key="CTRL_A",targetText="禁止",description="key含targetText"}),
                j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="scroll",x=500,y=500,direction="down",targetText="禁止",description="scroll含targetText"}),
                j.Serialize(new{channel="xuti-desktop",action="live-stream-frame",id=Guid.NewGuid().ToString(),drawGrid="yes"}),
                j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="type",text="powershell -enc a",description="命令"}),
                j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="type",text="hello",x=100,description="缺y"}),
                j.Serialize(new{channel="xuti-desktop",action="live-desktop-action",id=Guid.NewGuid().ToString(),kind="click",x=100,y=100,extra="bad"})
            }) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid live-desktop-action request accepted");
            }
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="live-stream-frame",id=Guid.NewGuid().ToString(),maxBytes=999999}),j.Serialize(new{channel="xuti-desktop",action="live-stream-frame",id=Guid.NewGuid().ToString(),includeOcr="yes"}),j.Serialize(new{channel="xuti-desktop",action="live-launch-app",id=Guid.NewGuid().ToString(),app="powershell"}),j.Serialize(new{channel="xuti-desktop",action="live-launch-app",id=Guid.NewGuid().ToString(),app="cmd"}),j.Serialize(new{channel="xuti-desktop",action="wake-task-poll",id=Guid.NewGuid().ToString(),extra="bad"}),j.Serialize(new{channel="xuti-desktop",action="live-guide-highlight",id=Guid.NewGuid().ToString(),x=1200,y=300,label="越界"})}) {
                bool rejected=false;try{Message(Origin,Origin,bad);}catch{rejected=true;}if(!rejected)throw new Exception("Invalid live stream bridge request accepted");
            }
            foreach(string bad in new[]{j.Serialize(new{channel="xuti-desktop",action="pick-local-folder",id=Guid.NewGuid().ToString(),url="https://example.com/"}),j.Serialize(new{channel="xuti-desktop",action="copilot-guide-preview",id=Guid.NewGuid().ToString(),url="https://example.com/"}),j.Serialize(new{channel="xuti-desktop",action="copilot-hud-show",id=Guid.NewGuid().ToString(),url="https://example.com/"})}) {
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
            if(!BrowserWindow.AllowWorkspaceFileReadWrite(Origin+"/products",CoreWebView2PermissionKind.FileReadWrite,true))throw new Exception("Trusted workspace FileReadWrite should be allowed");
            if(BrowserWindow.AllowWorkspaceFileReadWrite(Origin+"/products",CoreWebView2PermissionKind.FileReadWrite,false))throw new Exception("Embedded browser FileReadWrite must be denied");
            if(BrowserWindow.AllowWorkspaceFileReadWrite("https://example.com/",CoreWebView2PermissionKind.FileReadWrite,true))throw new Exception("Untrusted origin FileReadWrite must be denied");
            if(BrowserWindow.AllowWorkspaceFileReadWrite(Origin+"/products",CoreWebView2PermissionKind.Microphone,true))throw new Exception("Microphone must not auto-allow");
            if(BrowserWindow.AllowWorkspaceFileReadWrite(Origin+"/products",CoreWebView2PermissionKind.ClipboardRead,true))throw new Exception("ClipboardRead must not auto-allow");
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
            LocalDetailStudio.SelfTest();
            CompetitorCollector.SelfTest();
            // 校验附件下载直链识别与导航错误过滤策略
            if(!IsDownloadOnlyUrl(Origin+"/api/v1/aigc/detail-projects/p1/export-psd?moduleId=DP-01"))throw new Exception("export-psd should be download-only");
            if(!IsDownloadOnlyUrl(Origin+"/api/v1/aigc/detail-projects/p1/export-zip?platform=original"))throw new Exception("export-zip should be download-only");
            if(!IsDownloadOnlyUrl(Origin+"/api/v1/aigc/drama/series/s1/episodes/e1/jianying-draft?download=1"))throw new Exception("jianying-draft should be download-only");
            if(!IsDownloadOnlyUrl(Origin+"/api/v1/aigc/talk/d1/ae-script?download=1"))throw new Exception("ae-script should be download-only");
            if(!IsDownloadOnlyUrl(Origin+"/downloads/xuti-setup.exe"))throw new Exception("setup download should be download-only");
            if(!IsDownloadOnlyUrl(Origin+"/api/v1/aigc/assets/a1?download=true"))throw new Exception("download=true should be download-only");
            if(IsDownloadOnlyUrl(Origin+"/my-workspace"))throw new Exception("workspace route must not be download-only");
            if(IsDownloadOnlyUrl(Origin+"/aigc?kind=detail&project=p1"))throw new Exception("detail studio route must not be download-only");
            if(IsDownloadOnlyUrl("https://evil.test/api/v1/aigc/detail-projects/p1/export-psd"))throw new Exception("untrusted origin must not be download-only");
            if(ShouldShowNavigationError(true,CoreWebView2WebErrorStatus.ConnectionAborted,true,true,true))throw new Exception("success must not show error");
            if(ShouldShowNavigationError(false,CoreWebView2WebErrorStatus.ConnectionAborted,true,false,true))throw new Exception("download nav abort must not show error");
            if(ShouldShowNavigationError(false,CoreWebView2WebErrorStatus.OperationCanceled,true,true,false))throw new Exception("recent download cancel must not show error");
            if(ShouldShowNavigationError(false,CoreWebView2WebErrorStatus.Unknown,true,true,false))throw new Exception("recent download unknown abort must not show error");
            if(ShouldShowNavigationError(false,CoreWebView2WebErrorStatus.OperationCanceled,true,false,false))throw new Exception("loaded page operation canceled must not show error");
            if(!ShouldShowNavigationError(false,CoreWebView2WebErrorStatus.CannotConnect,true,true,true))throw new Exception("CannotConnect must show error");
            if(!ShouldShowNavigationError(false,CoreWebView2WebErrorStatus.Disconnected,true,true,true))throw new Exception("Disconnected must show error");
            if(!ShouldShowNavigationError(false,CoreWebView2WebErrorStatus.HostNameNotResolved,true,false,false))throw new Exception("HostNameNotResolved must show error");
            if(!ShouldShowNavigationError(false,CoreWebView2WebErrorStatus.Timeout,false,false,false))throw new Exception("Timeout must show error");
            SplashOverlay.SelfTest();
            DesktopUpdater.SelfTest();
            LocalSessionHub.SelfTest();
            IndependentBrowser.SelfTest();
            FileInventory.SelfTest();
            EmbeddedBrowserHost.SelfTest();
            ChromeDevToolsBridge.SelfTest();
            var rectNormal=DesktopShell.ComputeClientBoundsForNcCalcSize(100,100,1440,1000,false,8,8);
            if(rectNormal.Left!=100 || rectNormal.Top!=100 || rectNormal.Right!=1440 || rectNormal.Bottom!=1000)throw new Exception("Normal window should remove left/right/bottom non-client borders");
            var rectMax=DesktopShell.ComputeClientBoundsForNcCalcSize(-8,-8,1928,1088,true,8,8);
            if(rectMax.Left!=0 || rectMax.Top!=0 || rectMax.Right!=1920 || rectMax.Bottom!=1080)throw new Exception("Maximized window should inset frame margins evenly");
            if(DesktopShell.HitTestResizeBorder(new Point(2,500),new Size(1200,900),false)!=10)throw new Exception("Left border hit test failed");
            if(DesktopShell.HitTestResizeBorder(new Point(600,898),new Size(1200,900),false)!=15)throw new Exception("Bottom border hit test failed");
            if(DesktopShell.HitTestResizeBorder(new Point(600,2),new Size(1200,900),false)!=12)throw new Exception("Top border hit test failed");
            if(DesktopShell.HitTestResizeBorder(new Point(2,2),new Size(1200,900),false)!=13)throw new Exception("Top-left corner hit test failed");
            if(DesktopShell.HitTestResizeBorder(new Point(1198,2),new Size(1200,900),false)!=14)throw new Exception("Top-right corner hit test failed");
            if(DesktopShell.HitTestResizeBorder(new Point(2,2),new Size(1200,900),true)!=0)throw new Exception("Maximized window should not hit resize border");
            if(!DesktopShell.ShouldHideToTrayOnClose(true,false,CloseReason.UserClosing))throw new Exception("Main window user close should hide to tray");
            if(DesktopShell.ShouldHideToTrayOnClose(false,false,CloseReason.UserClosing))throw new Exception("Child/guest session must not hide to tray");
            if(DesktopShell.ShouldHideToTrayOnClose(true,true,CloseReason.UserClosing))throw new Exception("Explicit exit or update should close directly");
            if(DesktopShell.ShouldHideToTrayOnClose(true,false,CloseReason.WindowsShutDown))throw new Exception("Windows shutdown must not be blocked by tray");
            if(DesktopShell.ShouldHideToTrayOnClose(true,false,CloseReason.ApplicationExitCall))throw new Exception("ApplicationExitCall must not be blocked by tray");
            if(!DesktopShell.WebViewBackgroundArguments.Contains("--disable-background-timer-throttling") ||
               !DesktopShell.WebViewBackgroundArguments.Contains("--disable-renderer-backgrounding"))throw new Exception("WebView2 background throttling flags missing");
            using(var probe=new TitleBarStrip(new Form())) {
                using(var bmp=probe.RenderSurface(1200,34)) {
                    if(bmp.Width!=1200 || bmp.Height!=34)throw new Exception("Invalid title bar surface");
                    var px=bmp.GetPixel(600,10);
                    if(px.A!=255)throw new Exception("Expected opaque title bar surface to prevent native caption button bleed-through");
                }
                if(!TitleBarStrip.ShouldPassThroughNcHitTest(new Point(600,17),1200,34,false))throw new Exception("Blank title bar area should pass through to native HTCAPTION drag");
                if(!TitleBarStrip.ShouldPassThroughNcHitTest(new Point(600,2),1200,34,false))throw new Exception("Top resize edge in normal state should pass through to parent window");
                if(TitleBarStrip.ShouldPassThroughNcHitTest(new Point(1180,17),1200,34,false))throw new Exception("Close button area should be handled by TitleBarStrip");
                if(TitleBarStrip.ShouldPassThroughNcHitTest(new Point(1199,0),1200,34,true))throw new Exception("Maximized top-right corner should hit close button directly");
                if(TitleBarStrip.ShouldPassThroughNcHitTest(new Point(20,17),1200,34,false))throw new Exception("Menu button area should be handled by TitleBarStrip");
                probe.SetUpdateState("1.20.5",true,false,100);
                var badge=probe.UpdateBadgeRect(1200,34);
                if(badge.IsEmpty || badge.Width<90)throw new Exception("Expected visible update badge in TitleBarStrip");
                if(probe.ShouldPassThroughClientPoint(new Point(badge.Left+badge.Width/2,badge.Top+badge.Height/2),1200,34,false))throw new Exception("Update badge area must be clickable and not pass through to drag");
                using(var bmpWithBadge=probe.RenderSurface(1200,34)) {
                    if(bmpWithBadge.Width!=1200 || bmpWithBadge.Height!=34)throw new Exception("Invalid title bar surface with update badge");
                }
                if(!TitleBarStrip.ShouldDismissMenuOnMouseMessage(0x0201) ||
                   !TitleBarStrip.ShouldDismissMenuOnMouseMessage(0x0204) ||
                   !TitleBarStrip.ShouldDismissMenuOnMouseMessage(0x0207) ||
                   !TitleBarStrip.ShouldDismissMenuOnMouseMessage(0x020B))throw new Exception("Mouse button down messages should dismiss quick menu");
                if(TitleBarStrip.ShouldDismissMenuOnMouseMessage(0x0200) ||
                   TitleBarStrip.ShouldDismissMenuOnMouseMessage(0x0202) ||
                   TitleBarStrip.ShouldDismissMenuOnMouseMessage(0x020A))throw new Exception("Non-button-down mouse messages must not dismiss quick menu");
                var menuBounds=new[]{ new Rectangle(10,40,216,240), new Rectangle(226,46,160,80) };
                if(!TitleBarStrip.IsPointInsideMenuBounds(new Point(80,100),menuBounds))throw new Exception("Point inside root menu must keep menu open");
                if(!TitleBarStrip.IsPointInsideMenuBounds(new Point(280,80),menuBounds))throw new Exception("Point inside open submenu must keep menu open");
                if(TitleBarStrip.IsPointInsideMenuBounds(new Point(500,300),menuBounds))throw new Exception("Point inside workspace outside menu must dismiss menu");
                if(TitleBarStrip.IsPointInsideMenuBounds(new Point(600,17),menuBounds))throw new Exception("Point inside title bar outside menu must dismiss menu");
                if(TitleBarStrip.IsPointInsideMenuBounds(new Point(10,40),new Rectangle[0]) ||
                   TitleBarStrip.IsPointInsideMenuBounds(new Point(10,40),null))throw new Exception("Empty menu bounds must not match");
                probe.CloseMenu();
                if(probe.IsMenuOpen)throw new Exception("Menu should remain closed after CloseMenu");
            }
            Console.WriteLine("Desktop origin, navigation, bridge and release validation: passed");return 0;
        } catch(Exception e){Console.WriteLine(e.Message);return 1;}
    }
}

static class DesktopRelease {
    public const string FeedUrl = ShellPolicy.Origin + "/downloads/xuti-desktop-release.json";
    public const string DownloadUrl = ShellPolicy.Origin + "/downloads/xuti-desktop.zip";
    public const string SetupDownloadUrl = ShellPolicy.Origin + "/downloads/xuti-setup.exe";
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

/// <summary>冷靛微透圆角玻璃风格多级下拉快捷菜单渲染器（适配 Win10/Win11 双端圆角与暗夜星幕）。</summary>
sealed class QuickMenuRenderer : ToolStripProfessionalRenderer {
    bool dark;
    public QuickMenuRenderer(bool isDark) { dark=isDark; RoundedEdges=false; }
    public void SetDark(bool isDark) { dark=isDark; }
    internal static GraphicsPath RoundedRect(Rectangle bounds,int radius) {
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
        var rect=e.AffectedBounds;
        if(rect.Width<=0 || rect.Height<=0)return;
        Color topBg=dark?Color.FromArgb(16,24,42):Color.FromArgb(250,251,254);
        Color bottomBg=dark?Color.FromArgb(11,17,31):Color.FromArgb(242,245,252);
        using(var b=new LinearGradientBrush(rect,topBg,bottomBg,LinearGradientMode.Vertical)) {
            e.Graphics.FillRectangle(b,rect);
        }
        if(dark && rect.Width>24) {
            // 顶部极细折射高光线，还原玻璃面板上缘质感
            using(var hl=new Pen(Color.FromArgb(26,255,255,255),1f)) {
                e.Graphics.DrawLine(hl,10,1,rect.Width-11,1);
            }
        }
    }
    protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) {
        e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
        Color border=dark?Color.FromArgb(52,186,214,255):Color.FromArgb(214,222,238);
        var rect=new Rectangle(0,0,Math.Max(1,e.AffectedBounds.Width-1),Math.Max(1,e.AffectedBounds.Height-1));
        using(var path=RoundedRect(rect,10))
        using(var p=new Pen(border,1f)) e.Graphics.DrawPath(p,path);
    }
    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e) {
        if(!e.Item.Enabled)return;
        if(e.Item.Selected || e.Item.Pressed) {
            e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
            Color hover=dark?Color.FromArgb(52,78,141,245):Color.FromArgb(232,240,254);
            Color edge=dark?Color.FromArgb(78,78,141,245):Color.FromArgb(180,206,252);
            var rect=new Rectangle(6,2,Math.Max(1,e.Item.Bounds.Width-12),Math.Max(1,e.Item.Bounds.Height-4));
            using(var path=RoundedRect(rect,7)) {
                using(var b=new SolidBrush(hover)) e.Graphics.FillPath(b,path);
                using(var p=new Pen(edge,1f)) e.Graphics.DrawPath(p,path);
            }
        }
    }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        if(!e.Item.Enabled) {
            e.TextColor=dark?Color.FromArgb(130,146,174):Color.FromArgb(122,132,148);
        } else if(e.Item.Selected || e.Item.Pressed) {
            e.TextColor=dark?Color.FromArgb(255,255,255):Color.FromArgb(20,54,132);
        } else {
            e.TextColor=dark?Color.FromArgb(237,242,255):Color.FromArgb(31,35,41);
        }
        base.OnRenderItemText(e);
    }
    protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e) {
        Color line=dark?Color.FromArgb(26,255,255,255):Color.FromArgb(230,234,242);
        int y=e.Item.Height/2;
        using(var p=new Pen(line,1f)) e.Graphics.DrawLine(p,12,y,e.Item.Width-12,y);
    }
    protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e) {
        e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
        bool active=e.Item.Enabled && (e.Item.Selected || e.Item.Pressed);
        Color c=dark?(active?Color.FromArgb(117,168,250):Color.FromArgb(148,164,192)):Color.FromArgb(134,144,156);
        int cx=e.ArrowRectangle.Left+e.ArrowRectangle.Width/2;
        int cy=e.ArrowRectangle.Top+e.ArrowRectangle.Height/2;
        using(var p=new Pen(c,1.35f){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round}) {
            e.Graphics.DrawLines(p,new[]{new Point(cx-2,cy-4),new Point(cx+2,cy),new Point(cx-2,cy+4)});
        }
    }
}

/// <summary>桌面端自定义一体化顶栏：完全不透明双缓冲绘制杜绝原生三键重影，空白区透传原生 WM_NCHITTEST 实现零延迟系统拖拽与四边缩放。</summary>
sealed class TitleBarStrip : Panel {
    const int DwmwaWindowCornerPreference=33;
    const int DwmwaBorderColor=34;
    const int DwmwcpRound=2;
    const int WmNcHitTest=0x0084;
    const int WhMouseLl=14;
    const int WmLButtonDown=0x0201;
    const int WmRButtonDown=0x0204;
    const int WmMButtonDown=0x0207;
    const int WmXButtonDown=0x020B;
    delegate IntPtr MouseHookProc(int nCode,IntPtr wParam,IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)]
    struct MenuPoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    struct MenuRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct MenuMouseHook { public MenuPoint Pt; public uint MouseData, Flags, Time; public IntPtr Extra; }
    static readonly IntPtr HtTransparent=new IntPtr(-1);
    static readonly IntPtr HtClient=new IntPtr(1);
    [DllImport("dwmapi.dll",ExactSpelling=true)]
    static extern int DwmSetWindowAttribute(IntPtr hwnd,int attribute,ref int value,int size);
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern IntPtr SetWindowsHookEx(int idHook,MouseHookProc lpfn,IntPtr hMod,uint dwThreadId);
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern IntPtr CallNextHookEx(IntPtr hhk,int nCode,IntPtr wParam,IntPtr lParam);
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern bool GetWindowRect(IntPtr hWnd,out MenuRect rect);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
    static extern IntPtr GetModuleHandle(string lpModuleName);

    readonly Form owner;
    readonly QuickMenuRenderer menuRenderer;
    readonly ContextMenuStrip quickMenu;
    readonly ToolStripMenuItem checkUpdateItem;
    readonly ToolStripMenuItem versionItem;
    readonly MouseHookProc outsideClickHookProc;
    IntPtr outsideClickHook=IntPtr.Zero;
    bool dark=true;
    bool maximized;
    int hoverZone=-1; // 0=menu, 1=min, 2=max, 3=close, 4=updateBadge
    int pressedZone=-1;
    bool menuOpen;
    long lastMenuClosedTicks;
    string updateBadgeText="";
    bool updateBadgeReady;
    bool hasAvailableUpdate;

    public event Action NewChatRequested;
    public event Action NewProjectRequested;
    public event Action<string> ManualRequested;
    public event Action CheckUpdateRequested;
    public event Action UpgradeRequested;
    public event Action ExitRequested;

    public TitleBarStrip(Form host) {
        owner=host;
        Dock=DockStyle.Top;
        Height=34;
        DoubleBuffered=true;
        SetStyle(ControlStyles.AllPaintingInWmPaint|ControlStyles.UserPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);

        outsideClickHookProc=OnOutsideClickMouseHook;
        menuRenderer=new QuickMenuRenderer(true);
        quickMenu=CreateStyledMenu();
        quickMenu.Opening+=(s,e)=>{menuOpen=true;Invalidate();};
        quickMenu.Opened+=(s,e)=>{InstallOutsideClickHook();};
        quickMenu.Closed+=(s,e)=>{UninstallOutsideClickHook();menuOpen=false;lastMenuClosedTicks=DateTime.UtcNow.Ticks;Invalidate();};
        if(owner!=null) {
            owner.Deactivate+=OnOwnerDismissMenu;
            owner.Move+=OnOwnerDismissMenu;
            owner.ResizeBegin+=OnOwnerDismissMenu;
        }

        var fileItem=CreateItem("文件",null,188);
        var fileSub=CreateDropDown();
        fileSub.Items.Add(CreateItem("新建会话",()=>{if(NewChatRequested!=null)NewChatRequested();},160));
        fileSub.Items.Add(CreateItem("创建项目",()=>{if(NewProjectRequested!=null)NewProjectRequested();},160));
        fileItem.DropDown=fileSub;

        var manualItem=CreateItem("使用手册",()=>{if(ManualRequested!=null)ManualRequested("/help");},188);

        versionItem=CreateItem("版本 "+ShellPolicy.Version,null,188);
        versionItem.Enabled=false;

        checkUpdateItem=CreateItem("检查更新",()=>{
            if(hasAvailableUpdate && UpgradeRequested!=null) UpgradeRequested();
            else if(CheckUpdateRequested!=null) CheckUpdateRequested();
        },216);

        quickMenu.Items.Add(fileItem);
        quickMenu.Items.Add(manualItem);
        quickMenu.Items.Add(new ToolStripSeparator{Margin=new Padding(0,4,0,4)});
        quickMenu.Items.Add(versionItem);
        quickMenu.Items.Add(checkUpdateItem);
        quickMenu.Items.Add(new ToolStripSeparator{Margin=new Padding(0,4,0,4)});
        quickMenu.Items.Add(CreateItem("退出小序工作台",()=>{if(ExitRequested!=null)ExitRequested();},216));

        ApplyTheme(true);
    }

    ContextMenuStrip CreateStyledMenu() {
        var menu=new ContextMenuStrip {
            ShowImageMargin=false,
            ShowCheckMargin=false,
            DropShadowEnabled=true,
            Opacity=0.90,
            BackColor=Color.FromArgb(14,21,36),
            Renderer=menuRenderer,
            Padding=new Padding(0,6,0,6),
            Font=new Font("Microsoft YaHei UI",9.5f),
            AutoSize=true,
            MinimumSize=new Size(188,0)
        };
        menu.HandleCreated+=(s,e)=>ApplyMenuGlassChrome(menu);
        menu.SizeChanged+=(s,e)=>ApplyMenuGlassChrome(menu);
        return menu;
    }

    ToolStripDropDownMenu CreateDropDown() {
        var sub=new ToolStripDropDownMenu {
            ShowImageMargin=false,
            ShowCheckMargin=false,
            DropShadowEnabled=true,
            Opacity=0.90,
            BackColor=Color.FromArgb(14,21,36),
            Renderer=menuRenderer,
            Padding=new Padding(0,6,0,6),
            Font=new Font("Microsoft YaHei UI",9.5f),
            AutoSize=true,
            MinimumSize=new Size(160,0)
        };
        sub.HandleCreated+=(s,e)=>ApplyMenuGlassChrome(sub);
        sub.SizeChanged+=(s,e)=>ApplyMenuGlassChrome(sub);
        return sub;
    }

    /// <summary>为快捷菜单启用 Win11 原生硬件圆角与冷靛边框，Win10 自动回退为平滑圆角 Region。</summary>
    static void ApplyMenuGlassChrome(ToolStripDropDown menu) {
        if(menu==null || !menu.IsHandleCreated)return;
        bool nativeRounded=false;
        try {
            int pref=DwmwcpRound;
            if(DwmSetWindowAttribute(menu.Handle,DwmwaWindowCornerPreference,ref pref,sizeof(int))==0) {
                nativeRounded=true;
                // DWMWA_BORDER_COLOR 使用 COLORREF (0x00BBGGRR)，对应冷靛描边 #28384A
                int borderColor=0x004A3828;
                DwmSetWindowAttribute(menu.Handle,DwmwaBorderColor,ref borderColor,sizeof(int));
            }
        } catch {}
        if(nativeRounded) {
            if(menu.Region!=null) {
                var prev=menu.Region;
                menu.Region=null;
                prev.Dispose();
            }
        } else if(menu.Width>20 && menu.Height>20) {
            var oldRegion=menu.Region;
            using(var path=QuickMenuRenderer.RoundedRect(new Rectangle(0,0,menu.Width,menu.Height),10)) {
                menu.Region=new Region(path);
            }
            if(oldRegion!=null) oldRegion.Dispose();
        }
    }

    static ToolStripMenuItem CreateItem(string text,Action onClick,int width) {
        var item=new ToolStripMenuItem(text) {
            AutoSize=false,
            Height=34,
            Width=width,
            Padding=new Padding(10,0,10,0),
            TextAlign=ContentAlignment.MiddleLeft
        };
        if(onClick!=null) item.Click+=(s,e)=>onClick();
        return item;
    }

    public void ApplyTheme(bool isDark) {
        dark=isDark;
        BackColor=dark?Color.FromArgb(12,16,26):Color.FromArgb(244,247,252);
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
        if(hasAvailableUpdate)return;
        checkUpdateItem.Text=checking?"正在检查更新…":"检查更新";
        checkUpdateItem.Enabled=!checking;
    }

    public void SetUpdateState(string version,bool ready,bool preparing,int percent) {
        if(!String.IsNullOrEmpty(version)) {
            hasAvailableUpdate=true;
            if(ready) {
                updateBadgeText="↑ 升级 v"+version;
                updateBadgeReady=true;
                checkUpdateItem.Text="立即升级至 v"+version+"（已就绪）";
                checkUpdateItem.Enabled=true;
            } else if(preparing) {
                updateBadgeText=percent>0?"准备 v"+version+" ("+percent+"%)":"准备 v"+version+"…";
                updateBadgeReady=false;
                checkUpdateItem.Text="正在准备 v"+version+"…";
                checkUpdateItem.Enabled=false;
            } else {
                updateBadgeText="发现 v"+version;
                updateBadgeReady=true;
                checkUpdateItem.Text="立即升级至 v"+version;
                checkUpdateItem.Enabled=true;
            }
        } else {
            hasAvailableUpdate=false;
            updateBadgeText="";
            updateBadgeReady=false;
            checkUpdateItem.Text="检查更新";
            checkUpdateItem.Enabled=true;
        }
        Invalidate();
    }

    internal Rectangle UpdateBadgeRect(int width,int height) {
        if(String.IsNullOrEmpty(updateBadgeText))return Rectangle.Empty;
        float s=ScaleForHeight(height);
        int y=Math.Max(4,(int)Math.Round(5f*s));
        int h=Math.Max(22,height-y*2);
        int badgeW=Math.Min(210,Math.Max(104,(int)Math.Round((updateBadgeText.Length*9.5f+26f)*s)));
        int left=MinRect(width,height).Left-badgeW-8;
        if(left<=MenuButtonRect(height).Right+12)return Rectangle.Empty;
        return new Rectangle(left,y,badgeW,h);
    }

    int HitZoneForInstance(Point pt,int width,int height) {
        if(!String.IsNullOrEmpty(updateBadgeText) && UpdateBadgeRect(width,height).Contains(pt))return 4;
        return HitZone(pt,width,height);
    }

    internal bool ShouldPassThroughClientPoint(Point pt,int width,int height,bool isMaximized) {
        if(HitZoneForInstance(pt,width,height)==4)return false;
        return ShouldPassThroughNcHitTest(pt,width,height,isMaximized);
    }

    internal static float ScaleForHeight(int height) {
        return Math.Max(1f,height/34f);
    }

    static int ButtonWidthForHeight(int height) {
        return Math.Max(42,(int)Math.Round(46f*ScaleForHeight(height)));
    }

    static Rectangle MenuButtonRect(int height) {
        float s=ScaleForHeight(height);
        int x=Math.Max(4,(int)Math.Round(6f*s));
        int y=Math.Max(2,(int)Math.Round(3f*s));
        int w=Math.Max(32,(int)Math.Round(36f*s));
        return new Rectangle(x,y,w,Math.Max(20,height-y*2));
    }
    static Rectangle CloseRect(int width,int height) { int bw=ButtonWidthForHeight(height); return new Rectangle(width-bw,0,bw,height); }
    static Rectangle MaxRect(int width,int height) { int bw=ButtonWidthForHeight(height); return new Rectangle(width-bw*2,0,bw,height); }
    static Rectangle MinRect(int width,int height) { int bw=ButtonWidthForHeight(height); return new Rectangle(width-bw*3,0,bw,height); }

    static int HitZone(Point pt,int width,int height) {
        if(MenuButtonRect(height).Contains(pt))return 0;
        if(MinRect(width,height).Contains(pt))return 1;
        if(MaxRect(width,height).Contains(pt))return 2;
        if(CloseRect(width,height).Contains(pt))return 3;
        return -1;
    }

    /// <summary>判定标题栏上的光标是否应透传给父窗口以触发原生 HTCAPTION 拖动或边框缩放。</summary>
    internal static bool ShouldPassThroughNcHitTest(Point pt,int width,int height,bool isMaximized) {
        if(!isMaximized) {
            const int topGrip=5;
            const int sideGrip=6;
            if(pt.Y<=topGrip || pt.X<=sideGrip || pt.X>=width-sideGrip) return true;
        }
        return HitZone(pt,width,height)<0;
    }

    protected override void WndProc(ref Message m) {
        if(m.Msg==WmNcHitTest) {
            long lp=m.LParam.ToInt64();
            Point pt=PointToClient(new Point(unchecked((short)(lp&0xFFFF)),unchecked((short)((lp>>16)&0xFFFF))));
            bool isMax=maximized || (owner!=null && owner.WindowState==FormWindowState.Maximized);
            if(ShouldPassThroughClientPoint(pt,ClientSize.Width,ClientSize.Height,isMax)) {
                m.Result=HtTransparent;
                return;
            }
            m.Result=HtClient;
            return;
        }
        base.WndProc(ref m);
    }

    protected override void OnMouseMove(MouseEventArgs e) {
        base.OnMouseMove(e);
        int z=HitZoneForInstance(e.Location,ClientSize.Width,ClientSize.Height);
        if(z!=hoverZone) {
            hoverZone=z;
            Cursor=(z==0 || (z==4 && updateBadgeReady))?Cursors.Hand:Cursors.Default;
            Invalidate();
        }
    }

    protected override void OnMouseLeave(EventArgs e) {
        base.OnMouseLeave(e);
        if(hoverZone!=-1 || pressedZone!=-1) {
            hoverZone=-1;
            pressedZone=-1;
            Cursor=Cursors.Default;
            Invalidate();
        }
    }

    protected override void OnMouseCaptureChanged(EventArgs e) {
        base.OnMouseCaptureChanged(e);
        if(pressedZone!=-1) {
            pressedZone=-1;
            Invalidate();
        }
    }

    protected override void OnMouseDown(MouseEventArgs e) {
        base.OnMouseDown(e);
        if(e.Button!=MouseButtons.Left)return;
        int z=HitZoneForInstance(e.Location,ClientSize.Width,ClientSize.Height);
        if(z==0) {
            if(menuOpen) { CloseMenu(); return; }
            if(DateTime.UtcNow.Ticks-lastMenuClosedTicks<TimeSpan.TicksPerMillisecond*220)return;
            var r=MenuButtonRect(ClientSize.Height);
            quickMenu.Show(this,new Point(r.Left,Height+2));
            return;
        }
        if(z==1 || z==2 || z==3 || (z==4 && updateBadgeReady)) {
            pressedZone=z;
            Invalidate();
        }
    }

    protected override void OnMouseUp(MouseEventArgs e) {
        base.OnMouseUp(e);
        if(e.Button!=MouseButtons.Left)return;
        int down=pressedZone;
        pressedZone=-1;
        if(down!=-1) Invalidate();
        int z=HitZoneForInstance(e.Location,ClientSize.Width,ClientSize.Height);
        if(down!=z)return;
        if(z==1) owner.WindowState=FormWindowState.Minimized;
        else if(z==2) owner.WindowState=owner.WindowState==FormWindowState.Maximized?FormWindowState.Normal:FormWindowState.Maximized;
        else if(z==3) owner.Close();
        else if(z==4 && updateBadgeReady && UpgradeRequested!=null) UpgradeRequested();
    }

    protected override void OnPaintBackground(PaintEventArgs e) {
        // 由 OnPaint 在双缓冲中一次性完整绘制，避免背景擦除闪烁
    }

    void PaintSurface(Graphics g,int w,int h) {
        float scale=ScaleForHeight(h);
        var fullRect=new Rectangle(0,0,w,h);
        Color topBg=dark?Color.FromArgb(255,14,19,31):Color.FromArgb(255,246,248,253);
        Color bottomBg=dark?Color.FromArgb(255,10,14,24):Color.FromArgb(255,241,244,251);
        using(var bg=new LinearGradientBrush(fullRect,topBg,bottomBg,LinearGradientMode.Vertical)) {
            g.FillRectangle(bg,fullRect);
        }

        Color fg=dark?Color.FromArgb(255,226,233,246):Color.FromArgb(255,36,44,62);
        Color hoverBg=dark?Color.FromArgb(30,255,255,255):Color.FromArgb(18,24,36,68);
        Color pressBg=dark?Color.FromArgb(46,255,255,255):Color.FromArgb(30,24,36,68);
        Color closeHoverBg=Color.FromArgb(255,196,43,28);
        Color closePressBg=Color.FromArgb(255,176,34,22);

        // 左上角快捷菜单图标（≡）采用冷靛微透圆角胶囊，与下拉菜单风格统一
        var mr=MenuButtonRect(h);
        if(hoverZone==0 || menuOpen) {
            g.SmoothingMode=SmoothingMode.AntiAlias;
            int radius=Math.Max(6,(int)Math.Round(7f*scale));
            Color btnBg=dark?(menuOpen?Color.FromArgb(42,78,141,245):Color.FromArgb(24,186,214,255)):(menuOpen?pressBg:hoverBg);
            using(var path=QuickMenuRenderer.RoundedRect(mr,radius)) {
                using(var hb=new SolidBrush(btnBg)) g.FillPath(hb,path);
                if(dark && menuOpen) {
                    using(var bp=new Pen(Color.FromArgb(88,78,141,245),1f)) g.DrawPath(bp,path);
                }
            }
        }
        int mx=mr.X+mr.Width/2, my=mr.Y+mr.Height/2;
        int lineHalf=Math.Max(5,(int)Math.Round(7f*scale));
        int lineGap=Math.Max(3,(int)Math.Round(4f*scale));
        g.SmoothingMode=SmoothingMode.AntiAlias;
        using(var p=new Pen(fg,Math.Max(1.2f,1.4f*scale)){StartCap=LineCap.Round,EndCap=LineCap.Round}) {
            g.DrawLine(p,mx-lineHalf,my-lineGap,mx+lineHalf,my-lineGap);
            g.DrawLine(p,mx-lineHalf,my,mx+lineHalf,my);
            g.DrawLine(p,mx-lineHalf,my+lineGap,mx+lineHalf,my+lineGap);
        }
        if(hasAvailableUpdate) {
            int dotSize=Math.Max(6,(int)Math.Round(6f*scale));
            using(var dotBrush=new SolidBrush(Color.FromArgb(255,56,189,248))) {
                g.FillEllipse(dotBrush,mr.Right-dotSize-2,mr.Top+2,dotSize,dotSize);
            }
        }
        // 顶栏右侧一键升级胶囊（物理区域独立于 WebView2，绝不会被遮挡）
        var badgeRect=UpdateBadgeRect(w,h);
        if(!badgeRect.IsEmpty) {
            g.SmoothingMode=SmoothingMode.AntiAlias;
            int badgeRadius=Math.Max(8,badgeRect.Height/2);
            using(var badgePath=QuickMenuRenderer.RoundedRect(badgeRect,badgeRadius)) {
                if(updateBadgeReady) {
                    Color c1=hoverZone==4?Color.FromArgb(255,59,130,246):Color.FromArgb(255,37,99,235);
                    Color c2=hoverZone==4?Color.FromArgb(255,56,189,248):Color.FromArgb(255,14,165,233);
                    using(var bg=new LinearGradientBrush(badgeRect,c1,c2,LinearGradientMode.Horizontal)) {
                        g.FillPath(bg,badgePath);
                    }
                    using(var bp=new Pen(Color.FromArgb(140,186,230,253),1f)) {
                        g.DrawPath(bp,badgePath);
                    }
                } else {
                    using(var bg=new SolidBrush(dark?Color.FromArgb(90,30,58,138):Color.FromArgb(40,37,99,235))) {
                        g.FillPath(bg,badgePath);
                    }
                    using(var bp=new Pen(Color.FromArgb(120,56,189,248),1f)) {
                        g.DrawPath(bp,badgePath);
                    }
                }
            }
            using(var badgeFont=new Font("Microsoft YaHei UI",8.5f,FontStyle.Bold))
            using(var textBrush=new SolidBrush(updateBadgeReady?Color.White:(dark?Color.FromArgb(224,242,254):Color.FromArgb(29,78,216))))
            using(var sf=new StringFormat{Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center,Trimming=StringTrimming.EllipsisCharacter,FormatFlags=StringFormatFlags.NoWrap}) {
                g.DrawString(updateBadgeText,badgeFont,textBrush,badgeRect,sf);
            }
        }

        // 右侧最小化（像素对齐避免发虚）
        var minR=MinRect(w,h);
        if(hoverZone==1 || pressedZone==1) {
            using(var hb=new SolidBrush(pressedZone==1?pressBg:hoverBg)) g.FillRectangle(hb,minR);
        }
        int iconHalf=Math.Max(4,(int)Math.Round(5f*scale));
        float stroke=Math.Max(1f,(float)Math.Round(1f*scale));
        g.SmoothingMode=SmoothingMode.Default;
        using(var p=new Pen(fg,stroke)) {
            int cx=minR.X+minR.Width/2, cy=minR.Y+minR.Height/2;
            g.DrawLine(p,cx-iconHalf,cy,cx+iconHalf,cy);
        }

        // 右侧最大化/还原
        var maxR=MaxRect(w,h);
        if(hoverZone==2 || pressedZone==2) {
            using(var hb=new SolidBrush(pressedZone==2?pressBg:hoverBg)) g.FillRectangle(hb,maxR);
        }
        using(var p=new Pen(fg,stroke)) {
            int cx=maxR.X+maxR.Width/2, cy=maxR.Y+maxR.Height/2;
            int box=iconHalf*2;
            if(maximized) {
                int inner=Math.Max(6,box-2);
                int off=Math.Max(2,(int)Math.Round(2f*scale));
                g.DrawRectangle(p,cx-iconHalf,cy-iconHalf+off,inner,inner);
                g.DrawLine(p,cx-iconHalf+off,cy-iconHalf,cx-iconHalf+off+inner,cy-iconHalf);
                g.DrawLine(p,cx-iconHalf+off+inner,cy-iconHalf,cx-iconHalf+off+inner,cy-iconHalf+inner);
            } else {
                g.DrawRectangle(p,cx-iconHalf,cy-iconHalf,box,box);
            }
        }

        // 右侧关闭
        var clsR=CloseRect(w,h);
        bool clsHot=hoverZone==3 || pressedZone==3;
        if(clsHot) {
            using(var hb=new SolidBrush(pressedZone==3?closePressBg:closeHoverBg)) g.FillRectangle(hb,clsR);
        }
        g.SmoothingMode=SmoothingMode.AntiAlias;
        using(var p=new Pen(clsHot?Color.White:fg,Math.Max(1.1f,1.15f*scale))) {
            int cx=clsR.X+clsR.Width/2, cy=clsR.Y+clsR.Height/2;
            g.DrawLine(p,cx-iconHalf,cy-iconHalf,cx+iconHalf,cy+iconHalf);
            g.DrawLine(p,cx+iconHalf,cy-iconHalf,cx-iconHalf,cy+iconHalf);
        }
    }

    internal Bitmap RenderSurface(int width,int height) {
        int w=Math.Max(1,width), h=Math.Max(1,height);
        var bmp=new Bitmap(w,h,System.Drawing.Imaging.PixelFormat.Format32bppArgb);
        using(var g=Graphics.FromImage(bmp)) {
            PaintSurface(g,w,h);
        }
        return bmp;
    }

    protected override void OnPaint(PaintEventArgs e) {
        int w=ClientSize.Width, h=ClientSize.Height;
        if(w<=0 || h<=0)return;
        PaintSurface(e.Graphics,w,h);
    }

    public bool IsMenuOpen { get { return menuOpen; } }

    /// <summary>主动收起左上角快捷菜单并卸载外部点击监听钩子。</summary>
    public void CloseMenu() {
        UninstallOutsideClickHook();
        if(quickMenu!=null && !quickMenu.IsDisposed && (menuOpen || quickMenu.Visible)) {
            lastMenuClosedTicks=DateTime.UtcNow.Ticks;
            quickMenu.Close(ToolStripDropDownCloseReason.AppClicked);
        }
    }

    /// <summary>当点击位置位于主菜单及其已展开子菜单之外时收起快捷菜单。</summary>
    public void DismissMenuIfOutside(Point screenPt) {
        if(!menuOpen)return;
        if(!IsPointInsideMenuBounds(screenPt,CollectOpenMenuBounds())) {
            CloseMenu();
        }
    }

    /// <summary>判断鼠标消息是否属于应触发快捷菜单收起的按下事件。</summary>
    internal static bool ShouldDismissMenuOnMouseMessage(int msg) {
        return msg==WmLButtonDown || msg==WmRButtonDown || msg==WmMButtonDown || msg==WmXButtonDown;
    }

    /// <summary>判断屏幕坐标是否落在任意当前可见菜单面板范围内。</summary>
    internal static bool IsPointInsideMenuBounds(Point screenPt,IEnumerable<Rectangle> openMenuBounds) {
        if(openMenuBounds==null)return false;
        foreach(var rect in openMenuBounds) {
            if(!rect.IsEmpty && rect.Contains(screenPt))return true;
        }
        return false;
    }

    List<Rectangle> CollectOpenMenuBounds() {
        var bounds=new List<Rectangle>();
        CollectVisibleDropDownBounds(quickMenu,bounds);
        return bounds;
    }

    static void CollectVisibleDropDownBounds(ToolStripDropDown dropDown,List<Rectangle> bounds) {
        if(dropDown==null || dropDown.IsDisposed || !dropDown.Visible)return;
        MenuRect mr;
        if(dropDown.IsHandleCreated && GetWindowRect(dropDown.Handle,out mr) && mr.Right>mr.Left && mr.Bottom>mr.Top) {
            bounds.Add(Rectangle.FromLTRB(mr.Left,mr.Top,mr.Right,mr.Bottom));
        } else if(!dropDown.Bounds.IsEmpty) {
            bounds.Add(dropDown.Bounds);
        }
        for(int i=0;i<dropDown.Items.Count;i++) {
            var ddItem=dropDown.Items[i] as ToolStripDropDownItem;
            if(ddItem!=null && ddItem.HasDropDownItems && ddItem.DropDown!=null && ddItem.DropDown.Visible) {
                CollectVisibleDropDownBounds(ddItem.DropDown,bounds);
            }
        }
    }

    void InstallOutsideClickHook() {
        if(outsideClickHook!=IntPtr.Zero)return;
        try {
            outsideClickHook=SetWindowsHookEx(WhMouseLl,outsideClickHookProc,GetModuleHandle(null),0);
        } catch {
            outsideClickHook=IntPtr.Zero;
        }
    }

    void UninstallOutsideClickHook() {
        if(outsideClickHook==IntPtr.Zero)return;
        var handle=outsideClickHook;
        outsideClickHook=IntPtr.Zero;
        try { UnhookWindowsHookEx(handle); } catch {}
    }

    IntPtr OnOutsideClickMouseHook(int nCode,IntPtr wParam,IntPtr lParam) {
        if(nCode>=0 && menuOpen && ShouldDismissMenuOnMouseMessage(wParam.ToInt32())) {
            try {
                var info=(MenuMouseHook)Marshal.PtrToStructure(lParam,typeof(MenuMouseHook));
                // 仅检测跨进程 WebView2 或菜单外点击并异步收起，绝不拦截或吞掉原始鼠标事件
                if(!IsPointInsideMenuBounds(new Point(info.Pt.X,info.Pt.Y),CollectOpenMenuBounds())) {
                    lastMenuClosedTicks=DateTime.UtcNow.Ticks;
                    if(IsHandleCreated && !IsDisposed) {
                        BeginInvoke(new Action(CloseMenu));
                    }
                }
            } catch {}
        }
        return CallNextHookEx(outsideClickHook,nCode,wParam,lParam);
    }

    void OnOwnerDismissMenu(object sender,EventArgs e) {
        if(menuOpen) CloseMenu();
    }

    protected override void Dispose(bool disposing) {
        if(disposing) {
            UninstallOutsideClickHook();
            if(owner!=null) {
                owner.Deactivate-=OnOwnerDismissMenu;
                owner.Move-=OnOwnerDismissMenu;
                owner.ResizeBegin-=OnOwnerDismissMenu;
            }
            quickMenu.Dispose();
        }
        base.Dispose(disposing);
    }
}

static class WindowCaption {
    const int ImmersiveDarkMode=20, LegacyImmersiveDarkMode=19, CaptionColor=35, TextColor=36;
    const int WindowCornerPreference=33, CornerRound=2;
    const int InvalidArgument=unchecked((int)0x80070057), DefaultColor=-1;
    const int WtaNonClient=1;
    const uint WtncaNoDrawCaption=0x00000001, WtncaNoDrawIcon=0x00000002;
    [StructLayout(LayoutKind.Sequential)]
    struct WtaOptions { public uint Flags, Mask; }
    [StructLayout(LayoutKind.Sequential)]
    struct DwmMargins { public int Left, Right, Top, Bottom; }
    [DllImport("uxtheme.dll",ExactSpelling=true)]
    static extern int SetWindowThemeAttribute(IntPtr hwnd,int attribute,ref WtaOptions options,int size);
    [DllImport("dwmapi.dll",ExactSpelling=true)]
    static extern int DwmSetWindowAttribute(IntPtr hwnd,int attribute,ref int value,int size);
    [DllImport("dwmapi.dll",ExactSpelling=true)]
    static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd,ref DwmMargins margins);

    /// <summary>配置无黑框窗口的 DWM 圆角（Win11）与 1px 投影阴影帧；不启用 Win10 下会导致拖拽严重卡顿的 AcrylicBlurBehind。</summary>
    public static void ConfigureFramelessChrome(IntPtr hwnd) {
        try {
            int roundPref=CornerRound;
            DwmSetWindowAttribute(hwnd,WindowCornerPreference,ref roundPref,sizeof(int));
            // 仅保留顶部 1px 玻璃帧用于维持 DWM 窗口阴影；顶栏本身以完全不透明绘制，避免透出系统原生三键
            var margins=new DwmMargins { Left=0, Right=0, Top=1, Bottom=0 };
            DwmExtendFrameIntoClientArea(hwnd,ref margins);
        } catch {}
    }

    /// <summary>隐藏窗口标题栏左上角图标与标题文字，同时保留任务栏标题、图标及系统窗口能力。</summary>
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
            DwmSetWindowAttribute(hwnd,CaptionColor,ref background,sizeof(int));
            DwmSetWindowAttribute(hwnd,TextColor,ref foreground,sizeof(int));
        } catch(DllNotFoundException) {} catch(EntryPointNotFoundException) {}
    }
}

sealed class DesktopShell : Form {
    internal const string WebViewBackgroundArguments =
        "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

    /// <summary>判断是否将关闭窗口操作转为收起到任务栏系统托盘后台运行。</summary>
    internal static bool ShouldHideToTrayOnClose(bool trayEnabled,bool allowExit,CloseReason reason) {
        if(!trayEnabled || allowExit)return false;
        return reason==CloseReason.UserClosing;
    }

    bool TrayEnabled { get { return !IsolatedWindows.Child && !IsolatedWindows.Guest; } }
    NotifyIcon trayIcon;
    ContextMenuStrip trayMenu;
    ToolStripMenuItem trayUpdateItem;
    EventWaitHandle wakeHandle;
    RegisteredWaitHandle wakeRegistration;
    bool allowExit;
    bool hiddenToTray;
    bool wasMaximizedBeforeHide;
    bool trayHintShown;
    bool powerEventsSubscribed;

    readonly WebView2 workspace=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=Color.FromArgb(4,8,20)};
    readonly AssistantForm assistant=new AssistantForm{TopLevel=false,FormBorderStyle=FormBorderStyle.None,Dock=DockStyle.Fill};
    readonly Panel workPanel=new Panel{Dock=DockStyle.Fill,BackColor=Color.FromArgb(4,8,20)};
    readonly Panel taskPanel=new Panel{Dock=DockStyle.Fill,Visible=false,Padding=new Padding(30,12,30,12)};
    readonly FlowLayoutPanel updateNotice=new FlowLayoutPanel { Dock=DockStyle.Bottom,FlowDirection=FlowDirection.LeftToRight,AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,MinimumSize=new Size(0,44),WrapContents=false,Padding=new Padding(16,8,16,8),BorderStyle=BorderStyle.None,Visible=false,AccessibleName="桌面端更新" };
    readonly Label releaseLabel=new Label { AutoSize=true,Anchor=AnchorStyles.Left,Margin=new Padding(5,0,8,0) };
    readonly Button updateNowButton;
    readonly Button updateOnExitButton;
    readonly System.Windows.Forms.Timer updateTimer=new System.Windows.Forms.Timer { Interval=5*60*1000 };
    readonly CancellationTokenSource releaseLifetime=new CancellationTokenSource();
    readonly HttpClient releaseClient=DesktopRelease.CreateClient();
    readonly HttpClient updateDownloadClient=DesktopUpdater.CreateDownloadClient();
    readonly string reminderPath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),IsolatedWindows.PathName,"release-reminder.txt");
    readonly string updatedNoticeVersion;
    ReleasePackage availablePackage;
    StagedUpdate stagedUpdate;
    Version availableRelease,deferredRelease;
    long deferredUntil;
    int stagingPercent;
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
    static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll",ExactSpelling=true)]
    static extern int GetSystemMetrics(int index);
    [StructLayout(LayoutKind.Sequential)]
    internal struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct NcCalcSizeParams { public NativeRect R0, R1, R2; public IntPtr LpPos; }
    const uint SwpNoSize=0x0001,SwpNoMove=0x0002,SwpNoZOrder=0x0004,SwpNoActivate=0x0010,SwpFrameChanged=0x0020;
    readonly TitleBarStrip titleBar;
    readonly EmbeddedBrowserHost embeddedBrowser=new EmbeddedBrowserHost();
    bool ready,initializing,exiting,closePending,dark;
    bool websiteThemeKnown;
    bool? appliedCaptionTheme;
    long navigation;
    bool hasLoadedWorkspace;
    ulong activeDownloadNavId;
    DateTime lastDownloadAtUtc=DateTime.MinValue;
    string pendingUrl=ShellPolicy.Origin+"/my-workspace";
    string lastLoadedUrl=ShellPolicy.Origin+"/my-workspace";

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
        workspace.Enter+=(s,e)=>{if(titleBar!=null && titleBar.IsMenuOpen)titleBar.CloseMenu();};
        embeddedBrowser.Enter+=(s,e)=>{if(titleBar!=null && titleBar.IsMenuOpen)titleBar.CloseMenu();};
        try{Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);}catch{}
        if(TrayEnabled) {
            InitializeTray();
            InitializeWakeListener();
            SubscribePowerEvents();
        }
        embeddedBrowser.PopoutRequested+=url=>OpenBrowser(url ?? ShellPolicy.Origin);
        embeddedBrowser.WindowActionRequested+=action=>{
            if(ready && !exiting && ShellPolicy.Trusted(workspace.CoreWebView2.Source) && (action=="toggle-fullscreen" || action=="close")) {
                var ignored=workspace.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new CustomEvent('xuti-embedded-action',{detail:'"+action+"'}));");
            }
        };
        embeddedBrowser.PageStateChanged+=(tabKey,url,title,visible)=>{
            if(ready && !exiting && ShellPolicy.Trusted(workspace.CoreWebView2.Source)) {
                string payload=json.Serialize(new{source="desktop",open=visible,tabKey=tabKey??"",url=url??"",title=title??"",updatedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()});
                var ignored=workspace.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new CustomEvent('xuti-embedded-browser-state',{detail:"+payload+"}));");
            }
        };
        embeddedBrowser.NewTabRequested+=url=>{
            if(ready && !exiting && ShellPolicy.Trusted(workspace.CoreWebView2.Source) && ShellPolicy.WebAddress(url)) {
                string payload=json.Serialize(new{url});
                var ignored=workspace.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new CustomEvent('xuti-embedded-new-tab',{detail:"+payload+"}));");
            }
        };
        splash=new SplashOverlay(
            ()=>{
                if(ready){
                    string target=(!String.IsNullOrEmpty(pendingUrl)&&!ShellPolicy.IsDownloadOnlyUrl(pendingUrl))?pendingUrl:lastLoadedUrl;
                    splash.ShowLoading("正在重新连接工作台…",45f,false);
                    workspace.CoreWebView2.Navigate(target);
                }else{var ignored=Initialize();}
            },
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
        titleBar.UpgradeRequested+=()=>{var ignored=TriggerSmoothUpdateAsync();};
        titleBar.ExitRequested+=RequestFullExit;
        workPanel.Controls.Add(embeddedBrowser);workPanel.Controls.Add(workspace);workPanel.Controls.Add(splash);
        embeddedBrowser.BringToFront();
        splash.ShowLoading(!String.IsNullOrEmpty(updatedNoticeVersion)?"已升级至 v"+updatedNoticeVersion+"…":"正在初始化桌面引擎…",12f,false);
        taskPanel.Controls.Add(assistant);
        updateNowButton=ShellStyle.Button("立即升级",()=>{var ignored=TriggerSmoothUpdateAsync();});
        updateOnExitButton=ShellStyle.Button("退出时自动更新",ScheduleUpdateOnExit);
        updateNotice.Controls.Add(releaseLabel);
        updateNotice.Controls.Add(updateNowButton);
        updateNotice.Controls.Add(updateOnExitButton);
        updateNotice.Controls.Add(ShellStyle.Button("稍后",DeferRelease));
        updateNotice.Paint+=(s,e)=>{
            using(var divider=new Pen(dark?Color.FromArgb(90,56,189,248):Color.FromArgb(221,225,244),1f)) {
                e.Graphics.DrawLine(divider,0,0,updateNotice.ClientSize.Width,0);
            }
        };
        // WinForms Dock 布局中，titleBar(Top) 与 updateNotice(Bottom) 必须位于 workPanel/taskPanel 之后，
        // 才能先行占据边缘空间并让 WebView2 收缩至中间，避免原生子窗口遮挡（Airspace）。
        Controls.Add(workPanel);Controls.Add(taskPanel);Controls.Add(updateNotice);Controls.Add(titleBar);
        ClientSizeChanged+=(s,e)=>{titleBar.SyncWindowState(IsHandleCreated?IsZoomed(Handle):WindowState==FormWindowState.Maximized);};
        Resize+=(s,e)=>{if(titleBar!=null)titleBar.SyncWindowState(IsHandleCreated?IsZoomed(Handle):WindowState==FormWindowState.Maximized);};
        assistant.Changed+=RefreshUpdateNotice;
        assistant.Changed+=RefreshAutomationBanner;
        assistant.ExternalAutomationActiveCheck=()=>childWorkspace!=null && !childWorkspace.IsDisposed && childWorkspace.HasActiveAutomation;
        assistant.ExternalEscStopRequested+=()=>{
            if(childWorkspace!=null && !childWorkspace.IsDisposed) {
                var ignored=childWorkspace.StopChildAutomationAsync();
            }
        };
        if(!IsolatedWindows.Child && !IsolatedWindows.Guest) {
            AiAutomationBanner.SetHandlers(
                ()=>{
                    if(!exiting && !IsDisposed && IsHandleCreated) BeginInvoke(new Action(async()=>{
                        if(assistant.IsAutomationRunning) await assistant.RequestManualTakeoverAsync();
                        else if(childWorkspace!=null && !childWorkspace.IsDisposed && childWorkspace.IsAutomationRunning) await childWorkspace.EnterManualTakeoverAsync();
                    }));
                },
                ()=>{
                    if(!exiting && !IsDisposed && IsHandleCreated) BeginInvoke(new Action(async()=>{
                        if(assistant.IsManualTakeover) await assistant.ResumeFromTakeoverAsync();
                        else if(childWorkspace!=null && !childWorkspace.IsDisposed && childWorkspace.IsManualTakeover) await childWorkspace.ReturnToAiAsync();
                    }));
                },
                ()=>{
                    if(!exiting && !IsDisposed && IsHandleCreated) BeginInvoke(new Action(async()=>{
                        if(assistant.IsAutomationRunning || assistant.IsManualTakeover) await assistant.ExitAutomationByEscAsync();
                        else if(childWorkspace!=null && !childWorkspace.IsDisposed && childWorkspace.HasActiveAutomation) await childWorkspace.StopChildAutomationAsync();
                    }));
                }
            );
        }
        updateTimer.Tick+=async(s,e)=>await CheckForReleaseAsync(false);
        mediaExpiry.Tick+=(s,e)=>PurgeMediaDeliveries();
        assistant.SetupRequested+=()=>{var ignored=RequestSetup();};
        assistant.WorkspaceRequested+=()=>ShowWorkspace(null);
        assistant.SkydiveVoiceRequested+=()=>Reply(navigation,new{channel="xuti-desktop",eventType="copilot-hud-event",kind="voice"});
        assistant.SkydiveSpeakRequested+=(speakText)=>Reply(navigation,new{channel="xuti-desktop",eventType="copilot-hud-event",kind="speak",text=speakText});
        assistant.SkydiveNewInstructionRequested+=(instr)=>Reply(navigation,new{channel="xuti-desktop",eventType="copilot-hud-event",kind="new-task",text=instr});
        SkydiveHud.AnswerChanged+=(ans)=>Reply(navigation,new{channel="xuti-desktop",eventType="copilot-hud-event",kind="answer",text=ans??""});
        assistant.PlanSubmitted+=WakeSubscriptionBridge;
        Shown+=async(s,e)=>{assistant.Show();assistant.StartEngine();StartVoiceCopilotHotKey();await Initialize();};
        Shown+=async(s,e)=>{updateTimer.Start();localSessions.StartKeepaliveScheduler();await CheckForReleaseAsync(false);};
        FormClosing+=async(s,e)=>{
            if(exiting)return;
            if(ShouldHideToTrayOnClose(TrayEnabled,allowExit,e.CloseReason)) {
                e.Cancel=true;
                HideToTray();
                return;
            }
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
        FormClosed+=(s,e)=>{CleanupTrayAndSystemHooks();if(voiceCopilotHotKey!=null){voiceCopilotHotKey.Dispose();voiceCopilotHotKey=null;}AiAutomationBanner.Shutdown();SkydiveHud.Shutdown();DesktopGuideOverlay.Clear();DesktopOfflineAsr.Shutdown();SubscriptionEngines.StopAll();ChromeDevToolsBridge.StopAll();StopIndependent();if(tools!=null)tools.Dispose();if(independent!=null)independent.Dispose();foreach(var b in browsers.ToArray())b.Close();localSessions.Dispose();embeddedBrowser.Dispose();ClearLocalMedia();mediaLifetime.Dispose();mediaExpiry.Dispose();splash.Dispose();assistant.Dispose();workspace.Dispose();};
        ShellStyle.Apply(this,false);
        BackColor=Color.FromArgb(4,8,20);
        workPanel.BackColor=Color.FromArgb(4,8,20);
    }
    public static int CheckRuntime() {
        try{Console.WriteLine("WebView2 runtime: "+CoreWebView2Environment.GetAvailableBrowserVersionString());return 0;}
        catch{Console.WriteLine("WebView2 runtime missing");return 1;}
    }
    void InitializeTray() {
        trayMenu=new ContextMenuStrip {
            ShowImageMargin=false,
            Font=new Font("Microsoft YaHei UI",9.5f)
        };
        var openItem=new ToolStripMenuItem("打开小序工作台");
        openItem.Font=new Font(trayMenu.Font,FontStyle.Bold);
        openItem.Click+=(s,e)=>RestoreFromTray();

        var newChatItem=new ToolStripMenuItem("新建会话");
        newChatItem.Click+=(s,e)=>{
            RestoreFromTray();
            var ignored=TriggerWorkspaceQuickActionAsync("new-chat","/my-workspace?newChat=1");
        };

        trayUpdateItem=new ToolStripMenuItem("检查更新");
        trayUpdateItem.Click+=(s,e)=>{
            RestoreFromTray();
            if(availablePackage!=null) { var ignored=TriggerSmoothUpdateAsync(); }
            else { var ignored=CheckForReleaseAsync(true); }
        };

        var exitItem=new ToolStripMenuItem("退出小序工作台");
        exitItem.Click+=(s,e)=>RequestFullExit();

        trayMenu.Items.Add(openItem);
        trayMenu.Items.Add(newChatItem);
        trayMenu.Items.Add(trayUpdateItem);
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add(exitItem);

        trayIcon=new NotifyIcon {
            Icon=Icon ?? SystemIcons.Application,
            Text="小序工作台",
            ContextMenuStrip=trayMenu,
            Visible=true
        };
        trayIcon.MouseClick+=(s,e)=>{ if(e.Button==MouseButtons.Left) RestoreFromTray(); };
        trayIcon.MouseDoubleClick+=(s,e)=>{ if(e.Button==MouseButtons.Left) RestoreFromTray(); };
    }

    void InitializeWakeListener() {
        try {
            wakeHandle=new EventWaitHandle(false,EventResetMode.AutoReset,Program.WakeEventName);
            wakeRegistration=ThreadPool.RegisterWaitForSingleObject(wakeHandle,OnWakeSignal,null,-1,false);
        } catch {}
    }

    void OnWakeSignal(object state,bool timedOut) {
        if(timedOut || exiting || IsDisposed || !IsHandleCreated)return;
        try { BeginInvoke(new Action(RestoreFromTray)); } catch {}
    }

    void SubscribePowerEvents() {
        if(powerEventsSubscribed)return;
        try {
            SystemEvents.PowerModeChanged+=OnPowerModeChanged;
            powerEventsSubscribed=true;
        } catch {}
    }

    void OnPowerModeChanged(object sender,PowerModeChangedEventArgs e) {
        if(e.Mode!=PowerModes.Resume || exiting || IsDisposed || !IsHandleCreated)return;
        try {
            BeginInvoke(new Action(()=>{
                if(ready && !exiting && workspace.CoreWebView2!=null && ShellPolicy.Trusted(workspace.CoreWebView2.Source)) {
                    var ignored=workspace.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new Event('online'));");
                }
            }));
        } catch {}
    }

    void HideToTray() {
        if(!TrayEnabled || exiting || closePending)return;
        wasMaximizedBeforeHide=(WindowState==FormWindowState.Maximized);
        hiddenToTray=true;
        ShowInTaskbar=false;
        Hide();
        if(!trayHintShown && trayIcon!=null) {
            trayHintShown=true;
            try {
                trayIcon.ShowBalloonTip(3000,"小序工作台","已收起到任务栏托盘，后台持续运行（点击图标恢复，右键可彻底退出）",ToolTipIcon.None);
            } catch {}
        }
    }

    void RestoreFromTray() {
        if(exiting || IsDisposed)return;
        bool wasHidden=hiddenToTray;
        hiddenToTray=false;
        ShowInTaskbar=true;
        if(wasHidden || !Visible) Show();
        if(WindowState==FormWindowState.Minimized) {
            WindowState=wasMaximizedBeforeHide?FormWindowState.Maximized:FormWindowState.Normal;
        } else if(wasMaximizedBeforeHide && WindowState!=FormWindowState.Maximized) {
            WindowState=FormWindowState.Maximized;
        }
        Activate();
        BringToFront();
        try {
            bool prevTop=TopMost;
            TopMost=true;
            TopMost=prevTop;
        } catch {}
        if(titleBar!=null) titleBar.SyncWindowState(IsHandleCreated?IsZoomed(Handle):WindowState==FormWindowState.Maximized);
    }

    void RequestFullExit() {
        if(exiting || closePending)return;
        allowExit=true;
        Close();
    }

    void CleanupTrayAndSystemHooks() {
        if(powerEventsSubscribed) {
            try { SystemEvents.PowerModeChanged-=OnPowerModeChanged; } catch {}
            powerEventsSubscribed=false;
        }
        if(wakeRegistration!=null) {
            try { wakeRegistration.Unregister(null); } catch {}
            wakeRegistration=null;
        }
        if(wakeHandle!=null) {
            try { wakeHandle.Dispose(); } catch {}
            wakeHandle=null;
        }
        if(trayIcon!=null) {
            try { trayIcon.Visible=false; trayIcon.Dispose(); } catch {}
            trayIcon=null;
        }
        if(trayMenu!=null) {
            try { trayMenu.Dispose(); } catch {}
            trayMenu=null;
        }
    }

    protected override void Dispose(bool disposing) {
        if(disposing && !releaseDisposed) {
            releaseDisposed=true;
            CleanupTrayAndSystemHooks();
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
                    if(availablePackage==null) {
                        MessageBox.Show(this,"当前已是最新版本（v"+ShellPolicy.Version+"），无需更新。","检查更新",MessageBoxButtons.OK,MessageBoxIcon.Information);
                    }
                }
            }
        } catch(HttpRequestException) {
            if(manual && !closePending && !releaseDisposed) MessageBox.Show(this,"暂时无法连接更新服务，请检查网络后重试。","检查更新",MessageBoxButtons.OK,MessageBoxIcon.Warning);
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
    void SyncTitleBarUpdateState() {
        if(trayUpdateItem!=null) {
            trayUpdateItem.Text=availablePackage!=null
                ?"立即升级 v"+availablePackage.VersionText
                :"检查更新";
        }
        if(titleBar==null || IsDisposed)return;
        if(availablePackage==null || applyUpdateOnExit) {
            titleBar.SetUpdateState("",false,false,0);
        } else if(stagedUpdate!=null && stagedUpdate.Package.Version.Equals(availablePackage.Version)) {
            titleBar.SetUpdateState(availablePackage.VersionText,true,false,100);
        } else if(stagingUpdate) {
            titleBar.SetUpdateState(availablePackage.VersionText,false,true,stagingPercent);
        } else {
            titleBar.SetUpdateState(availablePackage.VersionText,false,false,0);
        }
    }
    void UpdateReleaseBannerText() {
        if(availablePackage==null) {
            SyncTitleBarUpdateState();
            return;
        }
        if(stagedUpdate!=null && stagedUpdate.Package.Version.Equals(availablePackage.Version)) {
            releaseLabel.Text="新版 "+availablePackage.VersionText+" 已就绪";
            updateNowButton.Text="立即升级";
            updateNowButton.Enabled=true;
            updateOnExitButton.Visible=true;
        } else if(stagingUpdate) {
            releaseLabel.Text=stagingPercent>0
                ?"正在后台准备新版 "+availablePackage.VersionText+"（"+stagingPercent+"%）"
                :"正在后台静默准备新版 "+availablePackage.VersionText+"…";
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
        SyncTitleBarUpdateState();
    }
    async Task PrestageUpdateAsync(ReleasePackage pkg,bool applyImmediately) {
        if(stagingUpdate || pkg==null || closePending || releaseDisposed)return;
        if(stagedUpdate!=null && stagedUpdate.Package.Version.Equals(pkg.Version)) {
            if(applyImmediately)BeginSmoothRestartUpdate();
            return;
        }
        stagingUpdate=true;
        stagingPercent=0;
        UpdateReleaseBannerText();
        RefreshUpdateNotice();
        try {
            var token=releaseLifetime.Token;
            Action<int> progress=pct=>{
                if(closePending || releaseDisposed || !IsHandleCreated)return;
                try {
                    BeginInvoke(new Action(()=>{
                        if(stagingUpdate && availablePackage!=null && availablePackage.Version.Equals(pkg.Version)) {
                            stagingPercent=pct;
                            releaseLabel.Text="正在后台准备新版 "+pkg.VersionText+"（"+pct+"%）";
                            SyncTitleBarUpdateState();
                        }
                    }));
                } catch {}
            };
            var staged=await Task.Run(()=>DesktopUpdater.StageReleaseAsync(updateDownloadClient,pkg,progress,token));
            if(closePending || releaseDisposed)return;
            stagedUpdate=staged;
            stagingUpdate=false;
            stagingPercent=100;
            UpdateReleaseBannerText();
            RefreshUpdateNotice();
            if(applyImmediately)BeginSmoothRestartUpdate();
        } catch(OperationCanceledException) {
            stagingUpdate=false;
            stagingPercent=0;
        } catch(Exception ex) {
            stagingUpdate=false;
            stagingPercent=0;
            if(!closePending && !releaseDisposed) {
                UpdateReleaseBannerText();
                RefreshUpdateNotice();
                if(applyImmediately)MessageBox.Show(this,"平滑升级准备失败："+ex.Message,"更新提示",MessageBoxButtons.OK,MessageBoxIcon.Warning);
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
            if(OpenSystem(DesktopRelease.SetupDownloadUrl))DeferRelease();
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
        allowExit=true;
        Close();
    }
    void ScheduleUpdateOnExit() {
        if(stagedUpdate==null)return;
        applyUpdateOnExit=true;
        relaunchAfterUpdate=false;
        updateNotice.Visible=false;
        SyncTitleBarUpdateState();
        PerformLayout();
        ShowActionError("已安排退出时自动平滑升级至 v"+stagedUpdate.Package.VersionText+"，下次打开即生效。");
    }
    void RefreshUpdateNotice() {
        if(closePending || releaseDisposed)return;
        SyncTitleBarUpdateState();
        bool show=availableRelease!=null && !applyUpdateOnExit && assistant.CanShowReleaseNotice && !(availableRelease.Equals(deferredRelease) && DateTime.UtcNow.Ticks<deferredUntil);
        if(updateNotice.Visible==show)return;
        updateNotice.Visible=show;
        PerformLayout();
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
        WindowCaption.ConfigureFramelessChrome(Handle);
        appliedCaptionTheme=null;
        UpdateCaptionTheme();
        SetWindowPos(Handle,IntPtr.Zero,0,0,0,0,SwpNoMove|SwpNoSize|SwpNoZOrder|SwpNoActivate|SwpFrameChanged);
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
        const int WmNcCalcSize=0x0083, WmNcHitTest=0x0084, WmParentNotify=0x0210;
        const int SmCxFrame=32, SmCyFrame=33, SmCxPaddedBorder=92;
        if(message.Msg==WmParentNotify && titleBar!=null && titleBar.IsMenuOpen) {
            int childMsg=(int)(message.WParam.ToInt64()&0xFFFF);
            if(TitleBarStrip.ShouldDismissMenuOnMouseMessage(childMsg)) {
                titleBar.DismissMenuIfOutside(Cursor.Position);
            }
        }
        if(message.Msg==WmNcCalcSize && message.WParam!=IntPtr.Zero) {
            var nc=(NcCalcSizeParams)Marshal.PtrToStructure(message.LParam,typeof(NcCalcSizeParams));
            NativeRect original=nc.R0;
            bool max=IsZoomed(Handle);
            int pad=Math.Max(0,GetSystemMetrics(SmCxPaddedBorder));
            int fx=Math.Max(0,GetSystemMetrics(SmCxFrame))+pad;
            int fy=Math.Max(0,GetSystemMetrics(SmCyFrame))+pad;
            nc.R0=ComputeClientBoundsForNcCalcSize(original.Left,original.Top,original.Right,original.Bottom,max,fx,fy);
            Marshal.StructureToPtr(nc,message.LParam,false);
            message.Result=IntPtr.Zero;
            return;
        }
        base.WndProc(ref message);
        if(message.Msg==WmNcHitTest && message.Result==(IntPtr)1) {
            long lp=message.LParam.ToInt64();
            Point clientPt=PointToClient(new Point(unchecked((short)(lp&0xFFFF)),unchecked((short)((lp>>16)&0xFFFF))));
            bool zoomed=IsZoomed(Handle);
            if(!zoomed) {
                int hit=HitTestResizeBorder(clientPt,ClientSize,false);
                if(hit!=0) {
                    message.Result=(IntPtr)hit;
                    return;
                }
            }
            if(titleBar!=null && titleBar.Visible && titleBar.Bounds.Contains(clientPt)) {
                message.Result=(IntPtr)2; // HTCAPTION：由系统原生接管平滑拖动、双击最大化与 Aero Snap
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
        WindowCaption.ConfigureFramelessChrome(Handle);
        if(titleBar!=null) titleBar.ApplyTheme(requested!=false);
    }
    void ApplyTheme(bool value) {
        if(websiteThemeKnown && dark==value)return;
        websiteThemeKnown=true;dark=value;
        UpdateCaptionTheme();
        ShellStyle.Apply(this,dark);
        if(titleBar!=null) titleBar.ApplyTheme(dark);
        if(updateNotice!=null) updateNotice.Invalidate();
        workspace.DefaultBackgroundColor=dark?Color.FromArgb(17,18,23):Color.FromArgb(247,248,253);
        embeddedBrowser.Theme(dark);
        localSessions.ApplyTheme(dark);
        foreach(var b in browsers)b.Theme(dark);
    }
    void RefreshAutomationBanner() {
        if(exiting || IsDisposed || IsolatedWindows.Child || IsolatedWindows.Guest) {
            AiAutomationBanner.Hide();
            return;
        }
        if(assistant.IsAutomationRunning) {
            AiAutomationBanner.UpdateState(true,false,false);
        } else if(assistant.IsManualTakeover) {
            AiAutomationBanner.UpdateState(true,true,false);
        } else if(childWorkspace!=null && !childWorkspace.IsDisposed && childWorkspace.IsAutomationRunning) {
            AiAutomationBanner.UpdateState(true,false,true);
        } else if(childWorkspace!=null && !childWorkspace.IsDisposed && childWorkspace.IsManualTakeover) {
            AiAutomationBanner.UpdateState(true,true,true);
        } else {
            AiAutomationBanner.Hide();
        }
    }
    async void WakeSubscriptionBridge() {
        if(exiting || IsDisposed || !ready || workspace.CoreWebView2==null || !ShellPolicy.Trusted(workspace.CoreWebView2.Source))return;
        foreach(int delayMs in new[]{120,380}) {
            try {
                await Task.Delay(delayMs);
                if(exiting || IsDisposed || !ready || workspace.CoreWebView2==null || !ShellPolicy.Trusted(workspace.CoreWebView2.Source))return;
                await workspace.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new CustomEvent('xuti-subscription-wake'))");
            } catch { }
        }
    }
    ChildWorkspace childWorkspace;
    VoiceCopilotHotKey voiceCopilotHotKey;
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
            if(childWorkspace==null||childWorkspace.IsDisposed) {
                childWorkspace=new ChildWorkspace(()=>CanWork() && version==navigation && assistant.DeviceId==host);
                childWorkspace.AutomationStateChanged+=RefreshAutomationBanner;
                childWorkspace.FormClosed+=(s,e)=>RefreshAutomationBanner();
            }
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
            var envOptions=new CoreWebView2EnvironmentOptions(WebViewBackgroundArguments);
            environment=await CoreWebView2Environment.CreateAsync(null,profile,envOptions);
            splash.UpdateStage("正在准备网页运行环境…",46f);
            await workspace.EnsureCoreWebView2Async(environment);
            var core=workspace.CoreWebView2;
            core.Settings.AreHostObjectsAllowed=false;core.Settings.AreDevToolsEnabled=false;
            core.Settings.IsWebMessageEnabled=true;core.Settings.IsPasswordAutosaveEnabled=false;
            core.Settings.IsGeneralAutofillEnabled=false;
            core.NavigationStarting+=(s,e)=>{
                if(!ShellPolicy.Trusted(e.Uri)){e.Cancel=true;if(e.IsUserInitiated&&ShellPolicy.WebAddress(e.Uri))OpenBrowser(e.Uri);return;}
                // 附件下载导航不破坏当前页面状态，也不覆盖 pendingUrl
                if(ShellPolicy.IsDownloadOnlyUrl(e.Uri)){activeDownloadNavId=e.NavigationId;return;}
                activeDownloadNavId=0;
                navigation++;SubscriptionEngines.StopAll();ChromeDevToolsBridge.StopAll();
                StopIndependent();
                ClearLocalMedia();
                embeddedBrowser.HidePanel();
                competitorRunId=null;
                competitorExpectedUrl=null;
                pendingUrl=e.Uri;
            };
            core.NavigationCompleted+=(s,e)=>{
                if(e.IsSuccess){
                    hasLoadedWorkspace=true;
                    if(ShellPolicy.Trusted(core.Source)&&!ShellPolicy.IsDownloadOnlyUrl(core.Source)){
                        lastLoadedUrl=core.Source;
                        pendingUrl=core.Source;
                    }
                    splash.CompleteAndHide();
                    return;
                }
                bool isDownloadNav=e.NavigationId!=0 && e.NavigationId==activeDownloadNavId;
                if(isDownloadNav)activeDownloadNavId=0;
                bool recentDownload=(DateTime.UtcNow-lastDownloadAtUtc).TotalSeconds<=15;
                if(ShellPolicy.ShouldShowNavigationError(e.IsSuccess,e.WebErrorStatus,hasLoadedWorkspace,recentDownload,isDownloadNav)){
                    ShowNotice("暂时无法连接工作台。请检查网络，再点击「重新连接」。");
                }
            };
            core.NewWindowRequested+=(s,e)=>{e.Handled=true;if(e.IsUserInitiated&&ShellPolicy.WebAddress(e.Uri))OpenBrowser(e.Uri);};
            core.PermissionRequested+=(s,e)=>BrowserWindow.Permission(this,e,true);
            core.DownloadStarting+=(s,e)=>{
                lastDownloadAtUtc=DateTime.UtcNow;
                BrowserWindow.Download(this,e);
                lastDownloadAtUtc=DateTime.UtcNow;
            };
            core.ProcessFailed+=(s,e)=>ShowNotice("网页进程已停止，请关闭并重新打开小序。需要暂停或停止电脑任务时，点击「打开电脑任务」。");
            core.WebMessageReceived+=OnMessage;
            core.SourceChanged+=(s,e)=>{if(!LocalMediaIndex.IsStudio(core.Source))ClearLocalMedia();};
            core.AddWebResourceRequestedFilter(ShellPolicy.Origin+LocalMediaIndex.Route+"*",CoreWebView2WebResourceContext.All,CoreWebView2WebResourceRequestSourceKinds.Document);
            core.WebResourceRequested+=OnLocalMediaResource;
            core.WebResourceResponseReceived+=async(s,e)=>{
                Uri u;if(!Uri.TryCreate(e.Request.Uri,UriKind.Absolute,out u)||!ShellPolicy.Trusted(e.Request.Uri))return;
                if((u.AbsolutePath=="/api/v1/auth/logout"&&e.Response.StatusCode<300)||(u.AbsolutePath=="/api/v1/auth/me"&&e.Response.StatusCode==401)) {
                    ClearLocalMedia();
                    SubscriptionEngines.StopAll();ChromeDevToolsBridge.StopAll();
                    try{await assistant.Disconnect();}catch{}
                }
            };
            // No native object, token, filesystem or execution API is injected into any page.
            await core.AddScriptToExecuteOnDocumentCreatedAsync(@"(() => {
                if (window !== window.top || location.origin !== 'https://vip-web-production.up.railway.app') return;
                Object.defineProperty(window, 'xutiDesktop', {value: Object.freeze({version:'" + ShellPolicy.Version + @"',localBrowser:true,embeddedBrowser:true,embeddedBrowserChromeless:true,nativeUpdates:true,smoothUpdates:true,independentWork:true,smartApps:true,autoChild:" + (IsolatedWindows.Child||IsolatedWindows.Guest?"false":"true") + @",subscriptionEngines:true,subscriptionStreaming:true,subscriptionOptions:true,subscriptionQuota:true,subscriptionModels:true,subscriptionGlobal:true,antigravityVision:true,antigravitySearch:true,localDesktopVision:true,mediaControls:true,skillCache:true,liveOcr:true,localOfflineAsr:true,liveStreamBridge:true,liveQuickLaunch:true,wakeTaskPoll:true,liveFrameOcrToggle:true,liveDirectControl:true,livePrecisionAssist:true,liveFrameBinding:true,dynamicWindowTracking:true,employeeAgents:true,localSessionHub:true,localMediaIndex:true,localDetailStudio:true,localFaceLock:true,localFolderPicker:true,competitorCollector:true,desktopCopilot:true,skydiveHud:true,skydiveLiveHud:true,guideOverlay:true,voiceHotkey:true,mcpBridge:true,chromeDevTools:true,titleBarUpdate:true,fileSystemPermission:true,trayResident:true,portableSkills:true}), writable:false});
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
            if(!IsolatedWindows.Child&&!IsolatedWindows.Guest){SubscriptionEngines.Warmup(false);ChromeDevToolsBridge.Warmup(false);PortableSkillsSetup.Warmup();DesktopOfflineAsr.WarmUpInBackgroundIfCached();}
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
            if(action.StartsWith("chrome-devtools-",StringComparison.Ordinal)){
                if(IsolatedWindows.Child||IsolatedWindows.Guest)throw new InvalidOperationException("请使用主电脑桌面端。");
                var chromeResult=await ChromeDevToolsBridge.ExecuteAsync(action,data);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=chromeResult});return;
            }
            if(action.StartsWith("engine-",StringComparison.Ordinal)){
                if(action=="engine-local-route") {
                    if(!IsolatedWindows.Child&&!IsolatedWindows.Guest) SubscriptionEngines.ApplyLocalRouteMessage(data);
                    Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{synced=true}});
                    return;
                }
                if(IsolatedWindows.Child||IsolatedWindows.Guest)throw new InvalidOperationException("请使用主电脑桌面端。");
                string path=new Uri(e.Source).AbsolutePath;
                var cookies=await workspace.CoreWebView2.CookieManager.GetCookiesAsync(ShellPolicy.Origin+"/api/v1/my-workspace/assistant/subscriptions/owner");
                var session=cookies.FirstOrDefault(c=>c.Name=="session");
                if(session==null||version!=navigation||exiting)throw new InvalidOperationException("请重新登录小序。");
                string cookie=session.Value;
                bool lockPath=SubscriptionEngines.IsManageAction(action);
                Func<bool> current=()=>{
                    if(version!=navigation||exiting||!ShellPolicy.Trusted(workspace.CoreWebView2.Source))return false;
                    string curPath=new Uri(workspace.CoreWebView2.Source).AbsolutePath;
                    return lockPath?curPath==path:SubscriptionEngines.AllowedAppPath(curPath);
                };
                var ui=SynchronizationContext.Current;
                var result=await SubscriptionEngines.Execute(data,cookie,current,(phase,text)=>{
                    ui.Post(_=>{
                        if(current())Reply(version,new{channel="xuti-desktop",id,eventType="engine-progress",phase,text});
                    },null);
                });
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=result});return;
            }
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
            if(action.StartsWith("detail-local-",StringComparison.Ordinal)) {
                var detailResult=await HandleDetailLocalAsync(action,data,version,id);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=detailResult});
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
            if(action=="copilot-guide-preview") {
                var area=Screen.PrimaryScreen!=null?Screen.PrimaryScreen.WorkingArea:new Rectangle(0,0,1280,720);
                var box=new Rectangle(area.Left+area.Width/2-150,area.Top+area.Height/2-45,300,90);
                DesktopGuideOverlay.ShowHighlight(box,"指引","透明穿透引导层已就绪","鼠标可直接穿透此框继续操作下方软件","guide",3500);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{shown=true}});
                return;
            }
            if(action=="copilot-guide-clear") {
                DesktopGuideOverlay.Clear();
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{cleared=true}});
                return;
            }
            if(action=="copilot-capture-context") {
                var ctx=await CaptureCopilotContextAsync(Native.LiveTargetWindow(Handle));
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=ctx});
                return;
            }
            if(action=="copilot-hud-show") {
                SkydiveHud.Hide();
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{shown=false}});
                return;
            }
            if(action=="copilot-hud-hide") {
                SkydiveHud.Hide();
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{hidden=true}});
                return;
            }
            if(action=="copilot-hud-live-state") {
                bool liveActive=(bool)data["active"];
                string livePhase=data.ContainsKey("phase")?AssistantForm.S(data,"phase"):"";
                string liveWinTitle=data.ContainsKey("windowTitle")?AssistantForm.S(data,"windowTitle"):"";
                SkydiveHud.SetLiveState(liveActive,livePhase,liveWinTitle,"");
                SkydiveHud.Hide();
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{shown=false,liveActive=liveActive}});
                return;
            }
            if(action=="live-perception-status") {
                bool ocrReady;
                string langTag;
                DesktopLivePerception.GetStatus(out ocrReady, out langTag);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{ocrReady,languageTag=langTag??"",dynamicWindowTracking=true,liveStreamBridge=true,localOfflineAsr=true}});
                return;
            }
            if(action=="local-asr-status") {
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=DesktopOfflineAsr.GetStatusPayload()});
                return;
            }
            if(action=="local-asr-transcribe") {
                string audioB64 = AssistantForm.S(data, "audio");
                var hints = new List<string>();
                if(data.ContainsKey("screenHints") && data["screenHints"] is System.Collections.IEnumerable && !(data["screenHints"] is string)) {
                    foreach(object h in (System.Collections.IEnumerable)data["screenHints"]) {
                        if(h is string && !String.IsNullOrWhiteSpace((string)h)) hints.Add(((string)h).Trim());
                    }
                }
                var asrRes = await DesktopOfflineAsr.TranscribeWavBase64Async(audioB64, hints, CancellationToken.None);
                if(version!=navigation||exiting) return;
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=asrRes});
                return;
            }
            if(action=="live-launch-app") {
                var launched = await assistant.LiveLaunchWhitelistAppAsync(AssistantForm.S(data, "app"));
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=launched});
                return;
            }
            if(action=="live-desktop-action") {
                var actResult = await assistant.ExecuteLiveDirectActionAsync(data);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=actResult});
                return;
            }
            if(action=="wake-task-poll") {
                assistant.TriggerImmediatePoll();
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{woken=true}});
                return;
            }
            if(action=="live-stream-frame") {
                if(liveStreamFrameBusy) {
                    Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{busy=true,hasWindow=false}});
                    return;
                }
                int maxW = data.ContainsKey("maxWidth") ? Convert.ToInt32(Math.Round(Convert.ToDouble(data["maxWidth"]))) : 960;
                int maxB = data.ContainsKey("maxBytes") ? Convert.ToInt32(Math.Round(Convert.ToDouble(data["maxBytes"]))) : 44000;
                bool includeOcr = !data.ContainsKey("includeOcr") || (bool)data["includeOcr"];
                bool drawGrid = data.ContainsKey("drawGrid") ? (bool)data["drawGrid"] : !includeOcr;
                WindowChoice targetWin = Native.LiveTargetWindow(Handle);
                liveStreamFrameBusy = true;
                try {
                    var frameData = await Task.Run(()=> {
                        if(targetWin==null) return (object)new{hasWindow=false,busy=false};
                        int fw, fh, somCount;
                        Rectangle fbounds;
                        List<OcrToken> tokens;
                        string jpegB64 = Native.CaptureLiveFrameJpeg(targetWin, maxW, maxB, out fw, out fh, out fbounds, out tokens, out somCount, includeOcr, drawGrid, id);
                        if(String.IsNullOrEmpty(jpegB64)) return (object)new{hasWindow=false,busy=false};
                        return (object)new {
                            hasWindow = true,
                            frameId = id,
                            busy = false,
                            app = targetWin.App ?? "",
                            title = targetWin.Title ?? "",
                            width = fw,
                            height = fh,
                            jpegBase64 = jpegB64,
                            byteLength = (jpegB64.Length * 3) / 4,
                            somCount = somCount,
                            ocrTokens = tokens != null ? tokens.Select(t => t.ToPayload()).ToArray() : new object[0]
                        };
                    });
                    if(version!=navigation||exiting) return;
                    Reply(version,new{channel="xuti-desktop",id,ok=true,data=frameData});
                } finally {
                    liveStreamFrameBusy = false;
                }
                return;
            }
            if(action=="live-guide-highlight") {
                WindowChoice targetWin = Native.LiveTargetWindow(Handle);
                Rectangle baseBounds = Native.LiveGuideBounds(targetWin, AssistantForm.S(data,"frameId"));
                int hx = Convert.ToInt32(Math.Round(Convert.ToDouble(data["x"])));
                int hy = Convert.ToInt32(Math.Round(Convert.ToDouble(data["y"])));
                int hw = data.ContainsKey("w") ? Convert.ToInt32(Math.Round(Convert.ToDouble(data["w"]))) : 96;
                int hh = data.ContainsKey("h") ? Convert.ToInt32(Math.Round(Convert.ToDouble(data["h"]))) : 48;
                Rectangle box = Native.ResolveNormalizedRect(baseBounds, hx, hy, hw, hh);
                string label = AssistantForm.S(data, "label");
                string stepHint = AssistantForm.S(data, "stepHint");
                DesktopGuideOverlay.ShowHighlight(box, "实况指点", label, stepHint, "guide", 8000);
                Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{shown=true}});
                return;
            }
            if(action=="embedded-browser-hide") {
                embeddedBrowser.HidePanel();
            }
            if(action=="embedded-browser-sync") {
                bool vis=(bool)data["visible"];
                string targetUrl=data.ContainsKey("url")?(string)data["url"]:null;
                bool chromeless=data.ContainsKey("chromeless")&&(bool)data["chromeless"];
                string tabKey=data.ContainsKey("tabKey")?(string)data["tabKey"]:null;
                if(!vis) embeddedBrowser.HidePanel();
                else {
                    CoreWebView2Environment env=await EnsureLocalEnvironmentAsync();
                    if(version!=navigation||exiting)return;
                    int ex=Convert.ToInt32(Math.Round(Convert.ToDouble(data["x"])));
                    int ey=Convert.ToInt32(Math.Round(Convert.ToDouble(data["y"])));
                    int ew=Convert.ToInt32(Math.Round(Convert.ToDouble(data["width"])));
                    int eh=Convert.ToInt32(Math.Round(Convert.ToDouble(data["height"])));
                    await embeddedBrowser.SyncBoundsAsync(env,workPanel.ClientSize,ex,ey,ew,eh,targetUrl,chromeless,tabKey);
                }
            }
            if(action=="embedded-browser-navigate") {
                CoreWebView2Environment env=await EnsureLocalEnvironmentAsync();
                if(version!=navigation||exiting)return;
                string targetUrl=data.ContainsKey("url")?(string)data["url"]:null;
                string cmd=data.ContainsKey("command")?AssistantForm.S(data,"command"):null;
                string tabKey=data.ContainsKey("tabKey")?(string)data["tabKey"]:null;
                await embeddedBrowser.NavigateAsync(env,targetUrl,cmd,tabKey);
            }
            Reply(version,new{channel="xuti-desktop",id,ok=true,data=new{version=ShellPolicy.Version,connected=assistant.Connected,deviceId=assistant.DeviceId,authorized=assistant.Authorized,engineReady=assistant.EngineReady,engineError=assistant.EngineError??"",stopShortcut=assistant.StopShortcut}});
        } catch(Exception ex) {
            if(id.Length>0)Reply(version,new{channel="xuti-desktop",id,ok=false,error=ex is ApiFailure||ex is InvalidOperationException?ex.Message:"客户端未能完成请求，请检查本机状态后重试。"});
        }
    }
    Task<object> pendingCopilotContext;
    bool liveStreamFrameBusy;
    bool voiceCopilotPending;
    static object EmptyCopilotContext(WindowChoice win) {
        return new { hasWindow = win!=null, app = win==null?"":win.App??"", title = win==null?"":win.Title??"", elementCount = 0, summary = "" };
    }
    async Task<object> CaptureCopilotContextAsync(WindowChoice win) {
        if(win==null)return EmptyCopilotContext(null);
        // UI Automation providers can stall. Keep the workbench UI responsive and
        // avoid accumulating captures against a hung provider.
        if(pendingCopilotContext!=null && !pendingCopilotContext.IsCompleted)
            return EmptyCopilotContext(win);
        pendingCopilotContext=Task.Run<object>(() => {
            try {
                Rectangle bounds=Native.WindowCaptureBounds(win);
                string controls;
                var som=SomCollector.Collect(win.Handle,bounds,32,out controls);
                Native.ValidateWindow(win,false);
                return new { hasWindow=true, app=win.App??"", title=win.Title??"", elementCount=som.Count, summary=SomCollector.FormatSummary(som,1200) };
            } catch { return EmptyCopilotContext(null); }
        });
        var capture=pendingCopilotContext;
        if(await Task.WhenAny(capture,Task.Delay(1200))!=capture)
            return EmptyCopilotContext(win);
        return await capture;
    }
    void StartVoiceCopilotHotKey() {
        if (IsolatedWindows.Child || IsolatedWindows.Guest || voiceCopilotHotKey != null) return;
        try {
            voiceCopilotHotKey = new VoiceCopilotHotKey(async delegate() {
                if (exiting || IsDisposed || voiceCopilotPending) return;
                voiceCopilotPending=true;
                try {
                    var win = Native.LiveTargetWindow(Handle);
                    string title = win != null ? (win.App + " · " + win.Title) : "当前桌面";
                    DesktopGuideOverlay.ShowVoiceBanner(title, 2600);
                    var ctx=await CaptureCopilotContextAsync(win);
                    if (exiting || IsDisposed) return;
                    bool activeInHud = assistant.HasActiveDesktopTask() || SkydiveHud.IsLiveActive();
                    if (!activeInHud) {
                        ShowWorkspace(null);
                        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                        Activate();
                    }
                    Reply(navigation,new {
                        channel="xuti-desktop",
                        eventType="copilot-voice-trigger",
                        shortcut=voiceCopilotHotKey!=null?voiceCopilotHotKey.Shortcut:"",
                        inHud=activeInHud,
                        screenContext=ctx
                    });
                } catch { }
                finally { voiceCopilotPending=false; }
            });
        } catch { }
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
        LocalDetailStudio.ClearSessions();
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
            if(mediaDeliveries.Count>=64){delivery.Dispose();throw new InvalidOperationException("本机已有待读取的预览或素材，请稍后再试。");}
            mediaDeliveries.Add(delivery.Token,delivery);mediaExpiry.Start();
            return new { url=LocalMediaIndex.Route+delivery.Token, name=delivery.Name, mime=delivery.Mime, bytes=delivery.Length };
        } finally {mediaBusy=false;}
    }

    async Task<object> HandleDetailLocalAsync(string action,Dictionary<string,object> data,long version,string id) {
        if(action=="detail-local-clear") {
            LocalDetailStudio.ClearSessions();
            return new { ok=true };
        }
        if(action=="detail-local-open") {
            return LocalDetailStudio.OpenFolder(this);
        }
        if(action=="detail-local-open-output") {
            bool openPreview=data.ContainsKey("openPreview") && object.Equals(data["openPreview"],true);
            return LocalDetailStudio.OpenOutput(AssistantForm.S(data,"outputDir"),openPreview);
        }
        if(action=="detail-local-thumb" || action=="detail-local-ai-file") {
            string sessionId=AssistantForm.S(data,"sessionId");
            string fileId=AssistantForm.S(data,"fileId");
            bool isAi=action=="detail-local-ai-file";
            int maxDim=isAi && data.ContainsKey("maxDim") ? LocalMediaIndex.Integer(data,"maxDim",640,2048) : 1600;
            var delivery=await Task.Run(()=>isAi ? LocalDetailStudio.CreateAiUploadDelivery(sessionId,fileId,maxDim) : LocalDetailStudio.CreateThumbDelivery(sessionId,fileId));
            PurgeMediaDeliveries();
            if(mediaDeliveries.Count>=64){delivery.Dispose();throw new InvalidOperationException("本机预览队列已满，请稍后再试。");}
            mediaDeliveries.Add(delivery.Token,delivery);mediaExpiry.Start();
            return new { url=LocalMediaIndex.Route+delivery.Token, name=delivery.Name, mime=delivery.Mime, bytes=delivery.Length };
        }
        if(action=="detail-local-compose") {
            string inputDir;
            var configBody=LocalDetailStudio.BuildComposeConfig(data,out inputDir);
            var ui=SynchronizationContext.Current;
            var cancel=mediaLifetime.Token;
            var manifest=await LocalPythonRunner.RunDetailComposeLocalAsync(inputDir,configBody,(pct,stage)=>{
                if(ui!=null) {
                    ui.Post(_=>{
                        if(version==navigation && !exiting) {
                            Reply(version,new{channel="xuti-desktop",id,eventType="detail-local-progress",percent=pct,stage=stage});
                        }
                    },null);
                }
            },cancel);
            string tempDir=AssistantForm.S(manifest,"_tempDir");
            string outputDir=AssistantForm.S(manifest,"localOutputDir");
            LocalDetailStudio.RegisterOutputDir(outputDir);
            var clientModules=new List<object>();
            try {
                var rawMods=manifest.ContainsKey("modules") ? manifest["modules"] as object[] : null;
                if(rawMods!=null) {
                    for(int i=0;i<rawMods.Length;i++) {
                        var m=AssistantForm.D(rawMods[i]);
                        string prevPath=AssistantForm.S(m,"previewPath");
                        if(!string.IsNullOrEmpty(prevPath) && File.Exists(prevPath)) {
                            byte[] prevBytes=File.ReadAllBytes(prevPath);
                            var delivery=new LocalMediaIndex.Delivery {
                                Content=prevBytes,
                                Name=Path.GetFileName(prevPath),
                                Mime="image/jpeg"
                            };
                            PurgeMediaDeliveries();
                            if(mediaDeliveries.Count<64) {
                                mediaDeliveries.Add(delivery.Token,delivery);
                                mediaExpiry.Start();
                                clientModules.Add(new {
                                    moduleId=AssistantForm.S(m,"moduleId"),
                                    name=AssistantForm.S(m,"name"),
                                    previewUrl=LocalMediaIndex.Route+delivery.Token,
                                    mime="image/jpeg",
                                    bytes=delivery.Length,
                                    width=m.ContainsKey("width")?Convert.ToInt32(m["width"]):1200,
                                    height=m.ContainsKey("height")?Convert.ToInt32(m["height"]):1600
                                });
                            } else {
                                delivery.Dispose();
                            }
                        }
                    }
                }
            } finally {
                if(!string.IsNullOrEmpty(tempDir)) {
                    try { if(Directory.Exists(tempDir)) Directory.Delete(tempDir,true); } catch {}
                }
            }
            return new {
                localOutputDir=outputDir,
                previewHtmlPath=AssistantForm.S(manifest,"previewHtmlPath"),
                platform=AssistantForm.S(manifest,"platform"),
                platformLabel=AssistantForm.S(manifest,"platformLabel"),
                fileCount=manifest.ContainsKey("fileCount")?Convert.ToInt32(manifest["fileCount"]):0,
                durationSec=manifest.ContainsKey("durationSec")?Convert.ToDouble(manifest["durationSec"]):0,
                modules=clientModules.ToArray()
            };
        }
        if(action=="detail-local-face-swap") {
            string sourceId=LocalDetailStudio.ValidateAssetId(AssistantForm.S(data,"sourceAssetId"));
            string targetId=LocalDetailStudio.ValidateAssetId(AssistantForm.S(data,"targetAssetId"));
            bool enhance=!data.ContainsKey("enhance") || !object.Equals(data["enhance"],false);
            var cookies=await workspace.CoreWebView2.CookieManager.GetCookiesAsync(ShellPolicy.Origin+"/api/v1/aigc/assets");
            var sessionCookie=cookies.FirstOrDefault(c=>c.Name=="session");
            if(sessionCookie==null || string.IsNullOrEmpty(sessionCookie.Value)) {
                throw new InvalidOperationException("请先登录工作台后再执行本机物理锁脸。");
            }
            string tempDir=Path.Combine(Path.GetTempPath(),"xuti-face-lock-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tempDir);
            var ui=SynchronizationContext.Current;
            var cancel=mediaLifetime.Token;
            try {
                string srcPath=Path.Combine(tempDir,"source.bin");
                string tgtPath=Path.Combine(tempDir,"target.bin");
                string outPath=Path.Combine(tempDir,"output.png");
                using(var handler=new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false })
                using(var http=new HttpClient(handler) { Timeout=TimeSpan.FromSeconds(45) }) {
                    http.DefaultRequestHeaders.Add("Cookie","session="+sessionCookie.Value);
                    string[] pairIds=new[]{ sourceId, targetId };
                    string[] pairPaths=new[]{ srcPath, tgtPath };
                    for(int i=0;i<2;i++) {
                        string url=ShellPolicy.Origin+"/api/v1/aigc/assets/"+Uri.EscapeDataString(pairIds[i]);
                        using(var resp=await http.GetAsync(url,cancel).ConfigureAwait(false)) {
                            if(!resp.IsSuccessStatusCode) {
                                throw new InvalidOperationException("拉取原图失败（HTTP "+((int)resp.StatusCode)+"）。");
                            }
                            byte[] bytes=await resp.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                            if(bytes==null || bytes.Length==0 || bytes.Length>40*1024*1024) {
                                throw new InvalidOperationException("原图为空或超过 40MB 限制。");
                            }
                            File.WriteAllBytes(pairPaths[i],bytes);
                        }
                    }
                }
                var manifest=await LocalPythonRunner.RunFaceLockLocalAsync(srcPath,tgtPath,outPath,enhance,(pct,stage)=>{
                    if(ui!=null) {
                        ui.Post(_=>{
                            if(version==navigation && !exiting) {
                                Reply(version,new{channel="xuti-desktop",id,eventType="detail-local-progress",percent=pct,stage=stage});
                            }
                        },null);
                    }
                },cancel);
                byte[] outBytes=File.ReadAllBytes(outPath);
                var delivery=new LocalMediaIndex.Delivery {
                    Content=outBytes,
                    Name="face-locked.png",
                    Mime="image/png"
                };
                PurgeMediaDeliveries();
                if(mediaDeliveries.Count>=64){delivery.Dispose();throw new InvalidOperationException("本机输出队列已满，请稍后再试。");}
                mediaDeliveries.Add(delivery.Token,delivery);mediaExpiry.Start();
                return new {
                    url=LocalMediaIndex.Route+delivery.Token,
                    name=delivery.Name,
                    mime=delivery.Mime,
                    bytes=delivery.Length,
                    provider=AssistantForm.S(manifest,"provider"),
                    enhanced=manifest.ContainsKey("enhanced") && object.Equals(manifest["enhanced"],true),
                    beforeScore=manifest.ContainsKey("beforeScore")?Convert.ToInt32(manifest["beforeScore"]):0,
                    afterScore=manifest.ContainsKey("afterScore")?Convert.ToInt32(manifest["afterScore"]):0,
                    beforeCosine=manifest.ContainsKey("beforeCosine")&&manifest["beforeCosine"]!=null?Convert.ToDouble(manifest["beforeCosine"]):(double?)null,
                    afterCosine=manifest.ContainsKey("afterCosine")&&manifest["afterCosine"]!=null?Convert.ToDouble(manifest["afterCosine"]):(double?)null,
                    durationMs=manifest.ContainsKey("durationMs")?Convert.ToInt32(manifest["durationMs"]):0
                };
            } finally {
                try { if(Directory.Exists(tempDir)) Directory.Delete(tempDir,true); } catch {}
            }
        }
        throw new InvalidOperationException("操作不支持");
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
                core.NavigationCompleted+=(o,a)=>{
                    if(!a.IsSuccess && (a.WebErrorStatus==CoreWebView2WebErrorStatus.ConnectionAborted || a.WebErrorStatus==CoreWebView2WebErrorStatus.OperationCanceled))return;
                    pageReady=a.IsSuccess;
                    progress.Text=a.IsSuccess?(competitorCollector?"竞品采集专用本地窗口；登录或验证完成后，请返回经营系统继续更新。":(dedicatedLocal?"可对小序说「在本地浏览器中…」；登录和敏感操作请亲自处理。":"在「电脑任务」允许此窗口，或记住跨窗口授权后，小序可以按任务操作网页。")):"网页加载失败，请检查地址或网络后重试。";
                };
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
    public static bool AllowWorkspaceFileReadWrite(string uri,CoreWebView2PermissionKind kind,bool workspace) {
        return workspace && kind==CoreWebView2PermissionKind.FileReadWrite && ShellPolicy.Trusted(uri);
    }
    public static void Permission(Form owner,CoreWebView2PermissionRequestedEventArgs e,bool workspace) {
        e.State=CoreWebView2PermissionState.Deny;e.SavesInProfile=false;
        if(!ShellPolicy.WebAddress(e.Uri)||(workspace&&!ShellPolicy.Trusted(e.Uri)))return;
        if(AllowWorkspaceFileReadWrite(e.Uri,e.PermissionKind,workspace)) {
            e.State=CoreWebView2PermissionState.Allow;
            return;
        }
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
    const int EmSetCueBanner = 0x1501;
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, string lParam);

    sealed class RoundedBox : Panel {
        public int Radius = 8;
        public Color FillColor = Color.FromArgb(20, 25, 38);
        public Color StrokeColor = Color.FromArgb(40, 50, 74);
        public bool DrawStroke = true;

        public RoundedBox() {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.UserPaint, true);
        }

        protected override void OnPaint(PaintEventArgs e) {
            base.OnPaint(e);
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var rect = new Rectangle(0, 0, Math.Max(1, Width - 1), Math.Max(1, Height - 1));
            using(var path = CreateRoundedPath(rect, Radius)) {
                using(var brush = new SolidBrush(FillColor)) g.FillPath(brush, path);
                if(DrawStroke) {
                    using(var pen = new Pen(StrokeColor, 1f)) g.DrawPath(pen, path);
                }
            }
        }
    }

    static GraphicsPath CreateRoundedPath(Rectangle bounds, int radius) {
        int r = Math.Max(1, Math.Min(radius, Math.Min(bounds.Width, bounds.Height) / 2));
        int d = r * 2;
        var path = new GraphicsPath();
        path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
        path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
        path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
        path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    sealed class EmbeddedTab {
        public string Key;
        public WebView2 Web;
        public RoundedBox Pill;
        public Button SelectBtn;
        public Button CloseBtn;
        public string Title;
        public string Url;
        public bool IsHomePage;
        public bool AllowInlineHome;
        public bool Ready;
        public bool Disposed;
    }

    public event Action<string> PopoutRequested;
    public event Action<string> WindowActionRequested;
    public event Action<string, string, string, bool> PageStateChanged;
    public event Action<string> NewTabRequested;

    void NotifyPageState() {
        var handler = PageStateChanged;
        if(handler != null) {
            string reportKey = activeTab != null ? (activeTab.Key ?? "") : "";
            string reportUrl = activeTab != null && !activeTab.IsHomePage ? (activeTab.Url ?? "") : "";
            string reportTitle = activeTab != null ? (activeTab.Title ?? "") : "";
            handler(reportKey, reportUrl, reportTitle, Visible);
        }
    }

    readonly ToolTip tips = new ToolTip();
    readonly Panel leftBorder = new Panel { Dock = DockStyle.Left, Width = 1 };
    readonly Panel chrome = new Panel { Dock = DockStyle.Top, Height = 82 };
    readonly Panel tabBar = new Panel { Dock = DockStyle.Top, Height = 40, Padding = new Padding(10, 7, 8, 5) };
    readonly Panel tabListHost = new Panel { Dock = DockStyle.Fill };
    readonly Panel windowCtrl = new Panel { Dock = DockStyle.Right, Width = 96 };
    readonly Panel navBar = new Panel { Dock = DockStyle.Top, Height = 41, Padding = new Padding(10, 4, 10, 7) };
    readonly Panel navLeft = new Panel { Dock = DockStyle.Left, Width = 96 };
    readonly RoundedBox addressWrap = new RoundedBox { Dock = DockStyle.Fill, Radius = 9, Padding = new Padding(10, 5, 6, 4) };
    readonly Label addressIcon = new Label { Dock = DockStyle.Left, Width = 20, Text = "\u2315", TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Segoe UI Symbol", 10.5f), Margin = Padding.Empty };
    readonly Panel divider = new Panel { Dock = DockStyle.Bottom, Height = 1 };
    readonly Panel contentArea = new Panel { Dock = DockStyle.Fill };
    readonly TextBox addressBar = new TextBox { Dock = DockStyle.Fill, BorderStyle = BorderStyle.None, Margin = Padding.Empty, Font = new Font("Microsoft YaHei UI", 9.5f) };
    readonly Panel emptyStateHost = new Panel { Dock = DockStyle.Fill, Visible = false };
    readonly Label emptyTitleLabel = new Label { AutoSize = false, Height = 30, TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Microsoft YaHei UI", 12.5f, FontStyle.Bold), Text = "XUTI 智能浏览已就绪" };
    readonly Label emptySubLabel = new Label { AutoSize = false, Height = 24, TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Microsoft YaHei UI", 9.5f), Text = "点击下方按钮开启新网页，或在顶部地址栏直接输入关键词搜索" };
    readonly Button emptyNewTabBtn;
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
    bool addressFocused;
    bool chromelessMode;

    static Button IconButton(string text, int x, int width, Action click) {
        var b = new Button {
            Text = text,
            Location = new Point(x, 1),
            Size = new Size(width, 28),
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
        SetStyle(ControlStyles.OptimizedDoubleBuffer, true);

        newTabBtn = new Button {
            Text = "+",
            Size = new Size(28, 28),
            FlatStyle = FlatStyle.Flat,
            TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Microsoft YaHei UI", 11f),
            Cursor = Cursors.Hand,
            TabStop = false,
            Margin = Padding.Empty,
            Padding = Padding.Empty
        };
        newTabBtn.FlatAppearance.BorderSize = 0;
        newTabBtn.Click += (s, e) => {
            if(environment != null) { var ignored = OpenTabAsync(environment, null); }
        };
        tips.SetToolTip(newTabBtn, "打开新标签页");
        tabListHost.Controls.Add(newTabBtn);
        tabListHost.Resize += (s, e) => LayoutTabs();

        popoutBtn = IconButton("\u2197", 4, 28, () => {
            string current = activeTab != null && !activeTab.IsHomePage && ShellPolicy.WebAddress(activeTab.Url) ? activeTab.Url : ShellPolicy.Origin;
            var handler = PopoutRequested;
            if(handler != null) handler(current);
        });
        fullscreenBtn = IconButton("\u25a1", 34, 28, () => {
            var handler = WindowActionRequested;
            if(handler != null) handler("toggle-fullscreen");
        });
        closePanelBtn = IconButton("\u00bb", 64, 28, () => {
            var handler = WindowActionRequested;
            if(handler != null) handler("close");
        });
        tips.SetToolTip(popoutBtn, "弹出独立窗口");
        tips.SetToolTip(fullscreenBtn, "全屏查看 / 退出全屏");
        tips.SetToolTip(closePanelBtn, "收起浏览器面板");
        windowCtrl.Controls.Add(popoutBtn);
        windowCtrl.Controls.Add(fullscreenBtn);
        windowCtrl.Controls.Add(closePanelBtn);

        tabBar.Controls.Add(tabListHost);
        tabBar.Controls.Add(windowCtrl);

        backBtn = IconButton("\u2190", 0, 28, () => { if(activeTab != null && activeTab.Web.CoreWebView2 != null && activeTab.Web.CanGoBack) activeTab.Web.GoBack(); });
        fwdBtn = IconButton("\u2192", 31, 28, () => { if(activeTab != null && activeTab.Web.CoreWebView2 != null && activeTab.Web.CanGoForward) activeTab.Web.GoForward(); });
        reloadBtn = IconButton("\u21bb", 62, 28, () => {
            if(activeTab == null || activeTab.Web.CoreWebView2 == null) return;
            if(activeTab.IsHomePage) RenderHomePage(activeTab);
            else activeTab.Web.Reload();
        });
        tips.SetToolTip(backBtn, "后退");
        tips.SetToolTip(fwdBtn, "前进");
        tips.SetToolTip(reloadBtn, "刷新网页");
        navLeft.Controls.Add(backBtn);
        navLeft.Controls.Add(fwdBtn);
        navLeft.Controls.Add(reloadBtn);

        goBtn = IconButton("\u21b5", 0, 26, NavigateFromBar);
        goBtn.Dock = DockStyle.Right;
        goBtn.Width = 26;
        tips.SetToolTip(goBtn, "搜索或打开网址");

        addressBar.HandleCreated += (s, e) => ApplyAddressPlaceholder();
        addressBar.GotFocus += (s, e) => { addressFocused = true; RefreshAddressStyle(); };
        addressBar.LostFocus += (s, e) => { addressFocused = false; RefreshAddressStyle(); };
        addressBar.KeyDown += (s, e) => {
            if(e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; NavigateFromBar(); }
        };
        addressWrap.Controls.Add(addressBar);
        addressWrap.Controls.Add(addressIcon);
        addressWrap.Controls.Add(goBtn);

        navBar.Controls.Add(addressWrap);
        navBar.Controls.Add(navLeft);

        emptyNewTabBtn = new Button {
            Text = "+ 新建标签页",
            Size = new Size(138, 36),
            FlatStyle = FlatStyle.Flat,
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
            Cursor = Cursors.Hand,
            TabStop = false
        };
        emptyNewTabBtn.FlatAppearance.BorderSize = 0;
        emptyNewTabBtn.Click += (s, e) => {
            if(environment != null) { var ignored = OpenTabAsync(environment, null); }
        };
        emptyStateHost.Controls.Add(emptyTitleLabel);
        emptyStateHost.Controls.Add(emptySubLabel);
        emptyStateHost.Controls.Add(emptyNewTabBtn);
        emptyStateHost.Resize += (s, e) => LayoutEmptyState();

        chrome.Controls.Add(divider);
        chrome.Controls.Add(navBar);
        chrome.Controls.Add(tabBar);
        contentArea.Controls.Add(emptyStateHost);
        Controls.Add(contentArea);
        Controls.Add(chrome);
        Controls.Add(leftBorder);
        Theme(true);
        LayoutTabs();
        LayoutEmptyState();
    }

    void ApplyAddressPlaceholder() {
        try {
            if(addressBar.IsHandleCreated) {
                SendMessage(addressBar.Handle, EmSetCueBanner, (IntPtr)1, "搜索网页或输入网址，按 Enter 直达");
            }
        } catch { }
    }

    void LayoutEmptyState() {
        int w = Math.Max(220, emptyStateHost.ClientSize.Width);
        int h = Math.Max(160, emptyStateHost.ClientSize.Height);
        int centerY = Math.Max(32, (h - 110) / 2);
        emptyTitleLabel.SetBounds(24, centerY, w - 48, 30);
        emptySubLabel.SetBounds(24, centerY + 34, w - 48, 24);
        emptyNewTabBtn.Location = new Point((w - emptyNewTabBtn.Width) / 2, centerY + 72);
    }

    void LayoutTabs() {
        int avail = Math.Max(40, tabListHost.ClientSize.Width);
        int count = tabs.Count;
        int pillWidth = count > 0 ? Math.Max(78, Math.Min(164, (avail - 36) / count - 6)) : 128;
        int x = 0;
        foreach(var tab in tabs) {
            tab.Pill.SetBounds(x, 0, pillWidth, 28);
            x += pillWidth + 6;
        }
        newTabBtn.Location = new Point(Math.Min(x, Math.Max(0, avail - 28)), 0);
    }

    void RefreshAddressStyle() {
        Color fill = darkTheme
            ? (addressFocused ? Color.FromArgb(20, 26, 40) : Color.FromArgb(16, 20, 32))
            : Color.White;
        Color stroke = darkTheme
            ? (addressFocused ? Color.FromArgb(88, 126, 255) : Color.FromArgb(34, 43, 66))
            : (addressFocused ? Color.FromArgb(64, 108, 245) : Color.FromArgb(212, 220, 236));
        addressWrap.FillColor = fill;
        addressWrap.StrokeColor = stroke;
        addressWrap.BackColor = navBar.BackColor;
        addressBar.BackColor = fill;
        addressIcon.BackColor = fill;
        addressIcon.ForeColor = darkTheme
            ? (addressFocused ? Color.FromArgb(132, 162, 255) : Color.FromArgb(124, 138, 170))
            : (addressFocused ? Color.FromArgb(64, 108, 245) : Color.FromArgb(120, 132, 158));
        goBtn.BackColor = fill;
        goBtn.ForeColor = darkTheme ? Color.FromArgb(158, 172, 204) : Color.FromArgb(84, 96, 124);
        goBtn.FlatAppearance.MouseOverBackColor = darkTheme ? Color.FromArgb(32, 40, 62) : Color.FromArgb(234, 240, 252);
        addressWrap.Invalidate();
    }

    public void Theme(bool dark) {
        darkTheme = dark;
        Color bg = dark ? Color.FromArgb(8, 11, 19) : Color.FromArgb(245, 247, 252);
        Color chromeBg = dark ? Color.FromArgb(12, 16, 26) : Color.FromArgb(241, 244, 250);
        BackColor = bg;
        leftBorder.BackColor = dark ? Color.FromArgb(26, 34, 52) : Color.FromArgb(220, 226, 238);
        chrome.BackColor = chromeBg;
        tabBar.BackColor = chromeBg;
        tabListHost.BackColor = chromeBg;
        windowCtrl.BackColor = chromeBg;
        navBar.BackColor = chromeBg;
        navLeft.BackColor = chromeBg;
        divider.BackColor = dark ? Color.FromArgb(24, 31, 48) : Color.FromArgb(222, 228, 240);
        addressBar.ForeColor = dark ? Color.FromArgb(234, 240, 252) : Color.FromArgb(24, 32, 52);
        contentArea.BackColor = bg;
        emptyStateHost.BackColor = bg;
        emptyTitleLabel.BackColor = bg;
        emptyTitleLabel.ForeColor = dark ? Color.FromArgb(232, 238, 252) : Color.FromArgb(26, 34, 54);
        emptySubLabel.BackColor = bg;
        emptySubLabel.ForeColor = dark ? Color.FromArgb(146, 158, 186) : Color.FromArgb(100, 112, 138);
        emptyNewTabBtn.BackColor = dark ? Color.FromArgb(62, 102, 244) : Color.FromArgb(52, 94, 238);
        emptyNewTabBtn.ForeColor = Color.White;
        emptyNewTabBtn.FlatAppearance.MouseOverBackColor = dark ? Color.FromArgb(80, 118, 252) : Color.FromArgb(68, 110, 248);

        Color btnBg = chromeBg;
        Color btnFg = dark ? Color.FromArgb(172, 184, 210) : Color.FromArgb(72, 82, 108);
        Color btnHover = dark ? Color.FromArgb(28, 36, 54) : Color.FromArgb(226, 232, 244);
        foreach(Button b in new[]{newTabBtn, backBtn, fwdBtn, reloadBtn, popoutBtn, fullscreenBtn, closePanelBtn}) {
            b.BackColor = btnBg;
            b.ForeColor = btnFg;
            b.FlatAppearance.MouseOverBackColor = btnHover;
        }
        RefreshAddressStyle();
        foreach(var tab in tabs) {
            tab.Web.DefaultBackgroundColor = bg;
            RefreshTabStyle(tab);
            if(tab.IsHomePage && tab.Ready && tab.Web.CoreWebView2 != null) {
                SyncHomePageTheme(tab);
            }
        }
    }

    void RefreshTabStyle(EmbeddedTab tab) {
        bool selected = tab == activeTab;
        tab.Pill.BackColor = tabListHost.BackColor;
        if(darkTheme) {
            Color fill = selected ? Color.FromArgb(24, 32, 52) : Color.FromArgb(16, 21, 34);
            Color stroke = selected ? Color.FromArgb(52, 68, 106) : Color.FromArgb(26, 34, 52);
            tab.Pill.FillColor = fill;
            tab.Pill.StrokeColor = stroke;
            tab.SelectBtn.BackColor = fill;
            tab.SelectBtn.ForeColor = selected ? Color.FromArgb(242, 246, 255) : Color.FromArgb(150, 162, 190);
            tab.SelectBtn.FlatAppearance.MouseOverBackColor = selected ? Color.FromArgb(30, 40, 64) : Color.FromArgb(22, 29, 46);
            tab.CloseBtn.BackColor = fill;
            tab.CloseBtn.ForeColor = selected ? Color.FromArgb(164, 178, 208) : Color.FromArgb(116, 128, 156);
            tab.CloseBtn.FlatAppearance.MouseOverBackColor = Color.FromArgb(44, 54, 82);
        } else {
            Color fill = selected ? Color.White : Color.FromArgb(230, 235, 245);
            Color stroke = selected ? Color.FromArgb(208, 218, 238) : Color.FromArgb(218, 224, 238);
            tab.Pill.FillColor = fill;
            tab.Pill.StrokeColor = stroke;
            tab.SelectBtn.BackColor = fill;
            tab.SelectBtn.ForeColor = selected ? Color.FromArgb(22, 30, 50) : Color.FromArgb(88, 98, 122);
            tab.SelectBtn.FlatAppearance.MouseOverBackColor = selected ? Color.FromArgb(248, 250, 255) : Color.FromArgb(236, 240, 250);
            tab.CloseBtn.BackColor = fill;
            tab.CloseBtn.ForeColor = Color.FromArgb(124, 134, 156);
            tab.CloseBtn.FlatAppearance.MouseOverBackColor = Color.FromArgb(216, 224, 240);
        }
        tab.Pill.Invalidate();
    }

    public void HidePanel() {
        if(Visible) { Visible = false; NotifyPageState(); }
    }

    EmbeddedTab FindTabByKey(string key) {
        if(String.IsNullOrEmpty(key)) return null;
        foreach(var tab in tabs) {
            if(String.Equals(tab.Key, key, StringComparison.Ordinal)) return tab;
        }
        return null;
    }

    void ApplyChromeless(bool chromeless) {
        if(chromelessMode == chromeless) return;
        chromelessMode = chromeless;
        chrome.Visible = !chromeless;
        leftBorder.Visible = !chromeless;
    }

    public async Task SyncBoundsAsync(CoreWebView2Environment env, Size hostSize, int x, int y, int width, int height, string url, bool chromeless = false, string tabKey = null) {
        environment = env;
        ApplyChromeless(chromeless);
        int cx = Math.Max(0, x);
        int cy = Math.Max(0, y);
        int cw = Math.Max(100, Math.Min(width, Math.Max(100, hostSize.Width - cx)));
        int ch = Math.Max(100, Math.Min(height, Math.Max(100, hostSize.Height - cy)));
        Rectangle next = new Rectangle(cx, cy, cw, ch);
        if(Bounds != next) Bounds = next;
        if(!Visible) { Visible = true; BringToFront(); }
        if(!chromeless) {
            LayoutTabs();
            LayoutEmptyState();
        }
        if(!String.IsNullOrEmpty(tabKey)) {
            var existing = FindTabByKey(tabKey);
            if(existing != null) {
                if(activeTab != existing) ActivateTab(existing);
                if(url != null && ShellPolicy.WebAddress(url) && !String.Equals(existing.Url, url, StringComparison.Ordinal)) {
                    await NavigateTabAsync(existing, url);
                }
            } else {
                await OpenTabAsync(env, url, tabKey);
            }
            return;
        }
        if(tabs.Count == 0) {
            await OpenTabAsync(env, url, null);
        } else if(url != null && ShellPolicy.WebAddress(url)) {
            await NavigateActiveAsync(env, url);
        }
    }

    public async Task NavigateAsync(CoreWebView2Environment env, string url, string command, string tabKey = null) {
        environment = env;
        var targetTab = !String.IsNullOrEmpty(tabKey) ? FindTabByKey(tabKey) : activeTab;
        if(command == "close-tab") {
            if(targetTab != null) CloseTab(targetTab);
            return;
        }
        if(command == "popout") {
            string current = targetTab != null && !targetTab.IsHomePage && ShellPolicy.WebAddress(targetTab.Url) ? targetTab.Url : ShellPolicy.Origin;
            var handler = PopoutRequested;
            if(handler != null) handler(current);
            return;
        }
        if(command == "new-tab") {
            await OpenTabAsync(env, url, tabKey);
            return;
        }
        if(targetTab == null) {
            await OpenTabAsync(env, url, tabKey);
            return;
        }
        if(targetTab != activeTab) ActivateTab(targetTab);
        if(url != null && ShellPolicy.WebAddress(url)) {
            await NavigateTabAsync(targetTab, url);
            return;
        }
        if(targetTab.Web.CoreWebView2 == null) return;
        if(command == "back" && targetTab.Web.CanGoBack) targetTab.Web.GoBack();
        else if(command == "forward" && targetTab.Web.CanGoForward) targetTab.Web.GoForward();
        else if(command == "reload") {
            if(targetTab.IsHomePage) RenderHomePage(targetTab);
            else targetTab.Web.Reload();
        }
    }

    /// <summary>智能解析地址栏输入：合法 HTTPS 网址或域名直达，普通关键词自动通过百度检索，危险协议直接拦截。</summary>
    public static string ResolveNavigationInput(string rawInput) {
        if(rawInput == null) return null;
        string value = rawInput.Trim();
        if(value.Length == 0 || value.Length > 2048) return null;
        if(Regex.IsMatch(value, @"^(?:javascript|data|vbscript|file|blob|about):", RegexOptions.IgnoreCase)) return null;
        if(value.Contains("://")) {
            return ShellPolicy.WebAddress(value) ? value : null;
        }
        bool looksLikeHost = !value.Any(Char.IsWhiteSpace) && value.Contains(".") &&
            !value.StartsWith(".", StringComparison.Ordinal) &&
            !value.EndsWith(".", StringComparison.Ordinal) &&
            Regex.IsMatch(value, @"^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?::\d{1,5})?(?:[/?#].*)?$");
        if(looksLikeHost) {
            string candidate = "https://" + value;
            if(ShellPolicy.WebAddress(candidate)) return candidate;
        }
        string searchUrl = "https://www.baidu.com/s?wd=" + Uri.EscapeDataString(value);
        return ShellPolicy.WebAddress(searchUrl) ? searchUrl : null;
    }

    void NavigateFromBar() {
        string target = ResolveNavigationInput(addressBar.Text);
        if(String.IsNullOrEmpty(target)) return;
        if(environment != null) {
            var ignored = NavigateAsync(environment, target, null);
        }
    }

    void RenderHomePage(EmbeddedTab tab) {
        if(tab == null || tab.Disposed || tab.Web.CoreWebView2 == null) return;
        tab.IsHomePage = true;
        tab.AllowInlineHome = true;
        tab.Url = "";
        tab.Title = "新网页";
        tab.SelectBtn.Text = "新网页";
        if(tab == activeTab && !addressBar.Focused) addressBar.Text = "";
        try {
            tab.Web.CoreWebView2.NavigateToString(BuildNewTabHtml(darkTheme));
        } catch {
            tab.AllowInlineHome = false;
        }
        if(tab == activeTab) NotifyPageState();
    }

    void SyncHomePageTheme(EmbeddedTab tab) {
        try {
            string mode = darkTheme ? "dark" : "light";
            var ignored = tab.Web.CoreWebView2.ExecuteScriptAsync("document.documentElement.setAttribute('data-theme','" + mode + "');");
        } catch { }
    }

    /// <summary>生成与 XUTI 量子深空工作台视觉同源的 0ms 本地新网页起始页 HTML（支持深浅双主题与常用运营快捷入口）。</summary>
    public static string BuildNewTabHtml(bool dark) {
        string themeAttr = dark ? "dark" : "light";
        return @"<!doctype html>
<html lang=""zh-CN"" data-theme=""" + themeAttr + @""">
<head>
<meta charset=""utf-8"">
<meta name=""viewport"" content=""width=device-width,initial-scale=1"">
<title>新网页</title>
<style>
:root{
  --bg-1:#070a12;--bg-2:#0d1323;--dot:rgba(148,176,240,.11);
  --glow-1:rgba(70,114,255,.17);--glow-2:rgba(36,184,204,.11);
  --text:#edf2ff;--muted:rgba(164,178,210,.76);--soft:rgba(134,149,182,.56);
  --glass:rgba(17,23,38,.72);--glass-hover:rgba(24,33,54,.88);
  --border:rgba(144,168,226,.14);--border-strong:rgba(116,148,255,.46);
  --accent:#4f74ff;--accent-2:#6c8cff;--pill-bg:rgba(255,255,255,.045);
  --shadow:0 16px 40px rgba(0,0,0,.38);
}
html[data-theme=""light""]{
  --bg-1:#f6f8fd;--bg-2:#edf2fb;--dot:rgba(78,104,166,.12);
  --glow-1:rgba(79,116,255,.13);--glow-2:rgba(32,178,200,.10);
  --text:#172038;--muted:rgba(68,82,114,.76);--soft:rgba(104,118,148,.68);
  --glass:rgba(255,255,255,.84);--glass-hover:rgba(255,255,255,.98);
  --border:rgba(118,138,184,.22);--border-strong:rgba(68,108,246,.52);
  --accent:#3d65f2;--accent-2:#5b7ef8;--pill-bg:rgba(34,52,96,.05);
  --shadow:0 14px 34px rgba(32,54,108,.09);
}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;width:100%;overflow:hidden;font-family:""Microsoft YaHei UI"",""PingFang SC"",""Segoe UI"",system-ui,-apple-system,sans-serif;color:var(--text);background:var(--bg-1);user-select:none}
body{
  position:relative;display:flex;align-items:center;justify-content:center;
  background:
    radial-gradient(640px 380px at 16% 12%,var(--glow-1),transparent 65%),
    radial-gradient(560px 360px at 88% 86%,var(--glow-2),transparent 68%),
    linear-gradient(160deg,var(--bg-1) 0%,var(--bg-2) 100%);
}
body::before{
  content:"""";position:fixed;inset:0;pointer-events:none;
  background-image:radial-gradient(var(--dot) 1px,transparent 1px);
  background-size:28px 28px;
  mask-image:radial-gradient(ellipse 75% 70% at 50% 42%,#000 35%,transparent 100%);
  -webkit-mask-image:radial-gradient(ellipse 75% 70% at 50% 42%,#000 35%,transparent 100%);
}
.stage{
  position:relative;z-index:1;width:min(620px,calc(100% - 40px));
  max-height:100%;overflow-y:auto;scrollbar-width:none;
  display:flex;flex-direction:column;align-items:center;gap:24px;
  padding:28px 6px 42px;
}
.stage::-webkit-scrollbar{display:none}
.hero{display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center}
.brand-pill{
  display:inline-flex;align-items:center;gap:8px;padding:5px 13px;border-radius:999px;
  border:1px solid var(--border);background:var(--glass);backdrop-filter:blur(14px);
  font-size:11.5px;letter-spacing:.08em;color:var(--muted);
}
.brand-dot{
  width:7px;height:7px;border-radius:50%;background:linear-gradient(135deg,#5a84ff,#3ed3d8);
  box-shadow:0 0 10px rgba(90,132,255,.85);
}
.clock{
  font-size:clamp(38px,5.4vw,52px);font-weight:300;letter-spacing:.04em;line-height:1.08;
  font-variant-numeric:tabular-nums;color:var(--text);
}
.date-line{font-size:12.5px;color:var(--muted);letter-spacing:.04em}
.search-shell{
  width:100%;display:flex;align-items:center;gap:8px;padding:6px 7px 6px 16px;
  border-radius:999px;border:1px solid var(--border);background:var(--glass);
  backdrop-filter:blur(18px);box-shadow:var(--shadow);
  transition:border-color .18s ease,box-shadow .18s ease,background-color .18s ease;
}
.search-shell:focus-within{
  border-color:var(--border-strong);background:var(--glass-hover);
  box-shadow:var(--shadow),0 0 0 3px rgba(79,116,255,.16);
}
.search-ic{width:16px;height:16px;flex-shrink:0;color:var(--muted)}
.search-input{
  flex:1;min-width:0;border:0;outline:0;background:transparent;
  color:var(--text);font:inherit;font-size:13.5px;padding:8px 2px;
}
.search-input::placeholder{color:var(--soft)}
.engines{
  display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:999px;
  background:var(--pill-bg);border:1px solid var(--border);flex-shrink:0;
}
.eng-btn{
  border:0;background:transparent;color:var(--muted);font:inherit;font-size:11.5px;
  padding:4px 9px;border-radius:999px;cursor:pointer;transition:all .15s ease;
}
.eng-btn:hover{color:var(--text)}
.eng-btn.active{background:var(--accent);color:#fff;font-weight:600}
.go-btn{
  width:34px;height:34px;flex-shrink:0;border:0;border-radius:50%;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;
  background:var(--pill-bg);color:var(--muted);transition:all .16s ease;
}
.go-btn.ready{background:linear-gradient(135deg,var(--accent),var(--accent-2));color:#fff;box-shadow:0 6px 16px rgba(79,116,255,.35)}
.go-btn.ready:hover{transform:translateY(-1px);filter:brightness(1.06)}
.section{width:100%;display:flex;flex-direction:column;gap:12px}
.section-head{
  display:flex;align-items:center;justify-content:space-between;padding:0 4px;
  font-size:12px;font-weight:500;color:var(--muted);letter-spacing:.03em;
}
.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:11px}
@media(max-width:450px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.tile{
  position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:10px;
  padding:13px 13px 12px;border-radius:14px;border:1px solid var(--border);
  background:var(--glass);backdrop-filter:blur(14px);text-decoration:none;color:var(--text);
  transition:transform .16s ease,border-color .16s ease,background-color .16s ease,box-shadow .16s ease;
  overflow:hidden;
}
.tile::after{
  content:"""";position:absolute;inset:0 0 auto 0;height:1px;
  background:linear-gradient(90deg,transparent,rgba(255,255,255,.16),transparent);opacity:.5;
}
.tile:hover{
  transform:translateY(-2px);border-color:var(--border-strong);background:var(--glass-hover);
  box-shadow:0 10px 26px rgba(0,0,0,.22);
}
.badge{
  width:34px;height:34px;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;
  color:#fff;font-size:13px;font-weight:700;letter-spacing:-.02em;flex-shrink:0;
  box-shadow:0 6px 14px rgba(0,0,0,.22);
}
.t-vip{background:linear-gradient(135deg,#e43d8b,#9c35d6)}
.t-jst{background:linear-gradient(135deg,#2188f4,#1db8d6)}
.t-xhs{background:linear-gradient(135deg,#ff445a,#ff6f5c)}
.t-dy{background:linear-gradient(135deg,#25283a,#1b88ff)}
.t-tb{background:linear-gradient(135deg,#ff6c1e,#ff9b2f)}
.t-bd{background:linear-gradient(135deg,#3366ff,#5c8aff)}
.t-gg{background:linear-gradient(135deg,#25a86b,#3bc78b)}
.t-bg{background:linear-gradient(135deg,#4f56f1,#26b7d4)}
.tile-title{font-size:13px;font-weight:600;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.tile-sub{font-size:11px;color:var(--muted);line-height:1.25;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.hint{font-size:11.5px;color:var(--soft);text-align:center;letter-spacing:.02em;margin-top:2px}
</style>
</head>
<body>
<main class=""stage"">
  <header class=""hero"">
    <div class=""brand-pill""><span class=""brand-dot""></span><span>XUTI 序缇 · 智能浏览</span></div>
    <div id=""clock"" class=""clock"">--:--</div>
    <div id=""dateLine"" class=""date-line"">随时搜索全网资讯或直达业务站点</div>
  </header>
  <form id=""searchForm"" class=""search-shell"" autocomplete=""off"">
    <svg class=""search-ic"" viewBox=""0 0 24 24"" fill=""none"" stroke=""currentColor"" stroke-width=""2"" stroke-linecap=""round"" stroke-linejoin=""round""><circle cx=""11"" cy=""11"" r=""7""/><line x1=""20"" y1=""20"" x2=""16.65"" y2=""16.65""/></svg>
    <input id=""q"" class=""search-input"" type=""text"" placeholder=""搜索网页或输入网址，按 Enter 直达"" maxlength=""2048"" autofocus>
    <div class=""engines"" role=""group"" aria-label=""搜索引擎"">
      <button type=""button"" class=""eng-btn active"" data-engine=""baidu"">百度</button>
      <button type=""button"" class=""eng-btn"" data-engine=""google"">Google</button>
      <button type=""button"" class=""eng-btn"" data-engine=""bing"">Bing</button>
    </div>
    <button id=""goBtn"" type=""submit"" class=""go-btn"" aria-label=""开始搜索"">
      <svg width=""15"" height=""15"" viewBox=""0 0 24 24"" fill=""none"" stroke=""currentColor"" stroke-width=""2.4"" stroke-linecap=""round"" stroke-linejoin=""round""><line x1=""12"" y1=""19"" x2=""12"" y2=""5""/><polyline points=""5 12 12 5 19 12""/></svg>
    </button>
  </form>
  <section class=""section"">
    <div class=""section-head""><span>常用直达</span><span>点击即可在内嵌视口打开</span></div>
    <div class=""grid"">
      <a class=""tile"" href=""https://vis.vip.com/"">
        <span class=""badge t-vip"">唯</span>
        <div><div class=""tile-title"">唯品会商家</div><div class=""tile-sub"">VIS 运营后台</div></div>
      </a>
      <a class=""tile"" href=""https://www.erp321.com/"">
        <span class=""badge t-jst"">聚</span>
        <div><div class=""tile-title"">聚水潭 ERP</div><div class=""tile-sub"">库存与订单</div></div>
      </a>
      <a class=""tile"" href=""https://www.xiaohongshu.com/"">
        <span class=""badge t-xhs"">红</span>
        <div><div class=""tile-title"">小红书</div><div class=""tile-sub"">爆款与种草</div></div>
      </a>
      <a class=""tile"" href=""https://www.douyin.com/"">
        <span class=""badge t-dy"">抖</span>
        <div><div class=""tile-title"">抖音</div><div class=""tile-sub"">视频与趋势</div></div>
      </a>
      <a class=""tile"" href=""https://www.taobao.com/"">
        <span class=""badge t-tb"">淘</span>
        <div><div class=""tile-title"">淘宝天猫</div><div class=""tile-sub"">竞品与类目</div></div>
      </a>
      <a class=""tile"" href=""https://www.baidu.com/"">
        <span class=""badge t-bd"">百</span>
        <div><div class=""tile-title"">百度</div><div class=""tile-sub"">中文检索</div></div>
      </a>
      <a class=""tile"" href=""https://www.google.com/"">
        <span class=""badge t-gg"">G</span>
        <div><div class=""tile-title"">Google</div><div class=""tile-sub"">全球资讯</div></div>
      </a>
      <a class=""tile"" href=""https://cn.bing.com/"">
        <span class=""badge t-bg"">B</span>
        <div><div class=""tile-title"">Bing</div><div class=""tile-sub"">智能检索</div></div>
      </a>
    </div>
  </section>
  <div class=""hint"">快捷键 / 聚焦搜索 · 顶部地址栏同样支持关键词搜索与网址直达</div>
</main>
<script>
(function(){
  var engine='baidu';
  var engines={
    baidu:function(v){return 'https://www.baidu.com/s?wd='+encodeURIComponent(v);},
    google:function(v){return 'https://www.google.com/search?q='+encodeURIComponent(v);},
    bing:function(v){return 'https://cn.bing.com/search?q='+encodeURIComponent(v);}
  };
  var q=document.getElementById('q'),go=document.getElementById('goBtn'),form=document.getElementById('searchForm');
  var clock=document.getElementById('clock'),dateLine=document.getElementById('dateLine');
  var weeks=['星期日','星期一','星期二','星期三','星期四','星期五','星期六'];
  function tick(){
    var d=new Date();
    var hh=('0'+d.getHours()).slice(-2),mm=('0'+d.getMinutes()).slice(-2);
    clock.textContent=hh+':'+mm;
    dateLine.textContent=(d.getMonth()+1)+'月'+d.getDate()+'日 · '+weeks[d.getDay()];
  }
  tick(); setInterval(tick,15000);
  var btns=document.querySelectorAll('.eng-btn');
  for(var i=0;i<btns.length;i++){
    btns[i].addEventListener('click',function(){
      engine=this.getAttribute('data-engine')||'baidu';
      for(var j=0;j<btns.length;j++){btns[j].classList.toggle('active',btns[j]===this);}
      q.focus();
    });
  }
  function syncReady(){go.classList.toggle('ready',!!q.value.trim());}
  q.addEventListener('input',syncReady);
  document.addEventListener('keydown',function(e){
    if(e.key==='/' && document.activeElement!==q){e.preventDefault();q.focus();}
  });
  form.addEventListener('submit',function(e){
    e.preventDefault();
    var raw=q.value.trim();
    if(!raw)return;
    if(/^(?:javascript|data|vbscript|file|blob|about):/i.test(raw))return;
    var url='';
    if(/^https:\/\//i.test(raw)){url=raw;}
    else if(!/\s/.test(raw)&&/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?::\d{1,5})?(?:[/?#].*)?$/.test(raw)){url='https://'+raw;}
    else{url=(engines[engine]||engines.baidu)(raw);}
    window.location.href=url;
  });
})();
</script>
</body>
</html>";
    }

    public static void SelfTest() {
        if(ResolveNavigationInput("https://vis.vip.com/") != "https://vis.vip.com/")
            throw new Exception("Embedded browser should preserve valid HTTPS URLs");
        if(ResolveNavigationInput("vis.vip.com") != "https://vis.vip.com")
            throw new Exception("Embedded browser should upgrade bare hostnames to HTTPS");
        string search = ResolveNavigationInput("2026 女装趋势");
        if(search == null || !search.StartsWith("https://www.baidu.com/s?wd=", StringComparison.Ordinal) || !ShellPolicy.WebAddress(search))
            throw new Exception("Embedded browser should turn search queries into safe HTTPS search URLs");
        foreach(string bad in new[]{"", "   ", "javascript:alert(1)", "file:///C:/Windows/win.ini", "http://example.com"}) {
            if(ResolveNavigationInput(bad) != null)
                throw new Exception("Embedded browser accepted unsafe input: " + bad);
        }
        string darkHtml = BuildNewTabHtml(true), lightHtml = BuildNewTabHtml(false);
        if(!darkHtml.Contains("data-theme=\"dark\"") || !lightHtml.Contains("data-theme=\"light\"") || darkHtml.Contains("localStorage"))
            throw new Exception("Embedded browser new-tab HTML failed theme or sandbox check");
    }

    async Task OpenTabAsync(CoreWebView2Environment env, string initialUrl, string tabKey = null) {
        environment = env;
        if(tabs.Count >= 8) {
            if(initialUrl != null && ShellPolicy.WebAddress(initialUrl)) await NavigateActiveAsync(env, initialUrl);
            return;
        }
        bool hasInitialUrl = !String.IsNullOrEmpty(initialUrl) && ShellPolicy.WebAddress(initialUrl);
        var tab = new EmbeddedTab { Key = String.IsNullOrEmpty(tabKey) ? ("tab-" + Guid.NewGuid().ToString("N").Substring(0, 8)) : tabKey, Title = "新网页", Url = hasInitialUrl ? initialUrl : "", IsHomePage = !hasInitialUrl };
        tab.Web = new WebView2 { Dock = DockStyle.Fill, Visible = false, DefaultBackgroundColor = darkTheme ? Color.FromArgb(8, 11, 19) : Color.FromArgb(245, 247, 252) };
        tab.Pill = new RoundedBox { Height = 28, Width = 152, Radius = 8, Padding = new Padding(2, 1, 2, 1), Margin = Padding.Empty };
        tab.SelectBtn = new Button { Text = "新网页", Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat, TextAlign = ContentAlignment.MiddleLeft, Padding = new Padding(8, 0, 0, 0), Font = new Font("Microsoft YaHei UI", 8.8f), Cursor = Cursors.Hand, TabStop = false };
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
        if(!chromelessMode) LayoutTabs();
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
                bool inlineHome = tab.AllowInlineHome && a.Uri != null && a.Uri.StartsWith("data:text/html", StringComparison.OrdinalIgnoreCase);
                if(!ShellPolicy.WebAddress(a.Uri) && a.Uri != "about:blank" && !inlineHome) { a.Cancel = true; }
            };
            core.SourceChanged += (o, a) => {
                if(ShellPolicy.WebAddress(core.Source)) {
                    tab.AllowInlineHome = false;
                    tab.IsHomePage = false;
                    tab.Url = core.Source;
                    if(tab == activeTab && !addressBar.Focused) addressBar.Text = tab.Url;
                    if(tab == activeTab) NotifyPageState();
                } else if(core.Source == "about:blank" || (tab.IsHomePage && core.Source != null && core.Source.StartsWith("data:text/html", StringComparison.OrdinalIgnoreCase))) {
                    tab.IsHomePage = true;
                    tab.Url = "";
                    tab.Title = "新网页";
                    tab.SelectBtn.Text = "新网页";
                    if(tab == activeTab && !addressBar.Focused) addressBar.Text = "";
                    if(tab == activeTab) NotifyPageState();
                }
            };
            core.DocumentTitleChanged += (o, a) => {
                string t = core.DocumentTitle ?? "";
                tab.Title = tab.IsHomePage ? "新网页" : (t.Length > 0 ? t : "网页");
                tab.SelectBtn.Text = tab.Title.Length > 10 ? tab.Title.Substring(0, 9) + "…" : tab.Title;
                if(tab == activeTab) NotifyPageState();
            };
            core.NavigationCompleted += (o, a) => {
                tab.AllowInlineHome = false;
                if(tab.IsHomePage) SyncHomePageTheme(tab);
                if(tab == activeTab) NotifyPageState();
            };
            core.NewWindowRequested += (o, a) => {
                a.Handled = true;
                if(a.IsUserInitiated && ShellPolicy.WebAddress(a.Uri)) {
                    if(chromelessMode) {
                        var handler = NewTabRequested;
                        if(handler != null) handler(a.Uri);
                    } else {
                        var ignored = OpenTabAsync(env, a.Uri, null);
                    }
                }
            };
            Form owner = FindForm();
            core.PermissionRequested += (o, a) => { if(owner != null) BrowserWindow.Permission(owner, a, false); else a.State = CoreWebView2PermissionState.Deny; };
            core.DownloadStarting += (o, a) => { if(owner != null) BrowserWindow.Download(owner, a); else a.Cancel = true; };
            core.WindowCloseRequested += (o, a) => CloseTab(tab);
            tab.Ready = true;
            if(!String.IsNullOrEmpty(tab.Url) && ShellPolicy.WebAddress(tab.Url)) {
                tab.IsHomePage = false;
                core.Navigate(tab.Url);
            } else {
                RenderHomePage(tab);
            }
        } catch {
            tab.SelectBtn.Text = "启动失败";
        }
    }

    Task NavigateTabAsync(EmbeddedTab tab, string url) {
        if(tab == null || !ShellPolicy.WebAddress(url)) return Task.FromResult(0);
        tab.AllowInlineHome = false;
        tab.IsHomePage = false;
        tab.Url = url;
        if(tab == activeTab) addressBar.Text = url;
        if(tab.Ready && tab.Web.CoreWebView2 != null) {
            tab.Web.CoreWebView2.Navigate(url);
        }
        return Task.FromResult(0);
    }

    async Task NavigateActiveAsync(CoreWebView2Environment env, string url) {
        if(!ShellPolicy.WebAddress(url)) return;
        if(activeTab == null) {
            await OpenTabAsync(env, url, null);
            return;
        }
        await NavigateTabAsync(activeTab, url);
    }

    void ActivateTab(EmbeddedTab target) {
        activeTab = target;
        emptyStateHost.Visible = target == null;
        if(target == null) LayoutEmptyState();
        foreach(var tab in tabs) {
            bool on = tab == target;
            tab.Web.Visible = on;
            if(on) tab.Web.BringToFront();
            RefreshTabStyle(tab);
        }
        if(target != null) {
            addressBar.Text = target.IsHomePage ? "" : (target.Url ?? "");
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
