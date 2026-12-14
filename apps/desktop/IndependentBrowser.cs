using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace XutiDesktop {
sealed class IndependentBrowser : Form {
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly Button handoff = new Button { Dock=DockStyle.Top, Height=38, Text="后台浏览中 · 点击这里接手并结束自动操作" };
    readonly Timer watchdog = new Timer { Interval=1000 };
    readonly Func<bool> authorized;
    string run, origin, script, revision;
    bool ready, busy;
    long generation;
    DateTime expires;
    protected override bool ShowWithoutActivation { get { return true; } }
    public IndependentBrowser(Func<bool> check) {
        authorized=check;
        Text="小序 · 独立浏览器";
        Size=new Size(1120,760);
        Controls.Add(view); Controls.Add(handoff);
        handoff.Click+=(s,e)=>Stop(false);
        watchdog.Tick+=(s,e)=>{if(run!=null && (!authorized() || DateTime.UtcNow>expires)) Stop(false);};
        FormClosed+=(s,e)=>{ Stop(false); watchdog.Dispose(); };
        using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("Xuti.Background.js"))
        using(var reader=new StreamReader(stream)) script=reader.ReadToEnd();
    }
    public static void Validate(Dictionary<string,object> d,string action) {
        Guid id;
        string[] verbs={"workspace-tools","workspace-open","workspace-stop","workspace-takeover","workspace-inspect","workspace-act"};
        bool child=action.StartsWith("workspace-child-",StringComparison.Ordinal);
        if((!child&&!verbs.Contains(action)) || !Guid.TryParseExact(AssistantForm.S(d,"id"),"D",out id) ||
           !Guid.TryParseExact(AssistantForm.S(d,"run"),"D",out id)) throw Invalid();
        if(child){ChildWorker.Validate(d,action);return;}
        string[] extra=action=="workspace-tools"?new[]{"tool"}:action=="workspace-open"?new[]{"url"}:
            action=="workspace-act"?new[]{"step","revision"}:new string[0];
        if(d.Keys.Any(k=>!new[]{"id","run","channel","action"}.Contains(k)&&!extra.Contains(k)))throw Invalid();
        if(action=="workspace-tools"&&!new[]{"panel","child","vm","inventory"}.Contains(AssistantForm.S(d,"tool")))throw Invalid();
        if(action=="workspace-open") {
            string url=AssistantForm.S(d,"url");
            if(!ShellPolicy.WebAddress(url)||ShellPolicy.Trusted(url)||url.Length>2048||new Uri(url).Port!=443)throw Invalid();
        }
        if(action=="workspace-act") {
            uint rev;
            if(!UInt32.TryParse(AssistantForm.S(d,"revision"),out rev))throw Invalid();
            var a=AssistantForm.D(d.ContainsKey("step")?d["step"]:null);
            string kind=AssistantForm.S(a,"kind");
            if(!new[]{"click","scroll","type"}.Contains(kind) ||
                a.Keys.Any(k=>!new[]{"kind","selector","reason","text","submit","deltaY"}.Contains(k)))throw Invalid();
            if(kind=="scroll") {
                if(!a.ContainsKey("deltaY")||!(a["deltaY"] is int)||(int)a["deltaY"] < -1600||(int)a["deltaY"]>1600)throw Invalid();
            } else if(!System.Text.RegularExpressions.Regex.IsMatch(AssistantForm.S(a,"selector"),@"^ref-[0-9]{1,2}$"))throw Invalid();
            if(kind=="type" && (AssistantForm.S(a,"text").Length<1 || AssistantForm.S(a,"text").Length>500 ||
                !a.ContainsKey("submit")||!(a["submit"] is bool)))throw Invalid();
        }
    }
    static InvalidOperationException Invalid() {return new InvalidOperationException("独立浏览器请求无效或已过期。");}
    public void Stop(bool activate) {
        run=null; revision=null; generation++; watchdog.Stop();
        if(!IsDisposed) {
            handoff.Text="人工控制中 · 自动操作已结束";
            view.Enabled=true;
            if(activate) { Show(); WindowState=FormWindowState.Normal; Activate(); }
        }
    }
    bool Live(string id) {
        return !IsDisposed && run==id && authorized() && DateTime.UtcNow<=expires;
    }
    async Task Start(Form owner,string id,string url) {
        if(!authorized()||run!=null)throw new InvalidOperationException("请核对本机授权，或先结束现有独立任务。");
        long startVersion=generation;
        string site=new Uri(url).GetLeftPart(UriPartial.Authority);
        if(MessageBox.Show(owner,"本次仅在 "+site+" 后台浏览，页面文字与控件摘要将发给工作台模型。允许吗？",
            "独立浏览授权",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)
            throw new InvalidOperationException("本次后台浏览未授权。");
        if(!authorized()||IsDisposed||generation!=startVersion)throw Invalid();
        await OpenApproved(id, url, Path.Combine(IsolatedWindows.DirectoryPath,"IndependentProfile"), null);
    }
    async Task OpenApproved(string id, string url, string profile, string testFolder) {
        string site=new Uri(url).GetLeftPart(UriPartial.Authority);
        run=id; origin=site; expires=DateTime.UtcNow.AddMinutes(10); ready=false;
        try {
            handoff.Text="自动浏览 "+site+" · 点击接手";
            // Create native handles without displaying a window above the user's apps.
            // The user can open the preview or explicitly take over from the workspace.
            if(Visible)Hide();
            if(Handle==IntPtr.Zero || view.Handle==IntPtr.Zero)throw Invalid();
            view.Enabled=false;
            watchdog.Start();
            if(view.CoreWebView2==null) {
                var env=await CoreWebView2Environment.CreateAsync(null,profile);
                if(!Live(id))throw Invalid();
                await view.EnsureCoreWebView2Async(env);
                var core=view.CoreWebView2;
                if(testFolder!=null)core.SetVirtualHostNameToFolderMapping("independent.test",testFolder,CoreWebView2HostResourceAccessKind.DenyCors);
                core.Settings.IsWebMessageEnabled=false;
                core.Settings.AreHostObjectsAllowed=false;
                core.Settings.AreDevToolsEnabled=false;
                core.Settings.IsPasswordAutosaveEnabled=false;
                core.Settings.IsGeneralAutofillEnabled=false;
                core.Settings.AreDefaultScriptDialogsEnabled=false;
                core.PermissionRequested+=(s,e)=>{e.State=CoreWebView2PermissionState.Deny; e.SavesInProfile=false;};
                core.NewWindowRequested+=(s,e)=>{e.Handled=true;};
                core.DownloadStarting+=(s,e)=>{e.Cancel=true;};
                core.NavigationStarting+=(s,e)=>{
                    ready=false; generation++; revision=null;
                    if(!ShellPolicy.WebAddress(e.Uri) || (run!=null && new Uri(e.Uri).GetLeftPart(UriPartial.Authority)!=origin)) {
                        e.Cancel=true; Stop(false);
                    }
                };
                core.NavigationCompleted+=(s,e)=>{ready=e.IsSuccess;};
                core.ProcessFailed+=(s,e)=>Stop(false);
            }
            if(!Live(id))throw Invalid();
            view.CoreWebView2.Navigate(url);
        } catch {Stop(false);throw;}
    }
    // A new isolated world keeps page code out of the control logic. No remote debugging port.
    async Task<Dictionary<string,object>> Call(string method,object payload) {
        var raw=await view.CoreWebView2.CallDevToolsProtocolMethodAsync(method,json.Serialize(payload));
        return AssistantForm.D(json.DeserializeObject(raw));
    }
    public async Task<object> Execute(Form owner, string action,Dictionary<string,object> d) {
        string id=AssistantForm.S(d,"run");
        if(action=="workspace-stop"||action=="workspace-takeover") {
            if(run==id)Stop(action=="workspace-takeover");
            return new {ok=true};
        }
        if(busy)throw new InvalidOperationException("独立浏览器忙，请稍后重试。");
        busy=true;
        try {
            if(action=="workspace-open") {await Start(owner,id,AssistantForm.S(d,"url"));return new {ok=true};}
            if(!Live(id))throw Invalid();
            bool inspect=action=="workspace-inspect";
            if(!ready) { if(inspect)return new {ok=false,loading=true};throw Invalid(); }
            if(!inspect && (revision==null||revision!=AssistantForm.S(d,"revision")))throw Invalid();
            string prior=revision;revision=null;
            long observed=generation;
            var frames=await Call("Page.getFrameTree",new {});
            var frame=AssistantForm.D(AssistantForm.D(frames["frameTree"])["frame"]);
            var world=await Call("Page.createIsolatedWorld",new {frameId=frame["id"],worldName="xuti.task"});
            if(!Live(id)||observed!=generation||!ready)throw Invalid();
            var packet=new {op=inspect?"inspect":"act",origin,revision=prior,action=inspect?null:d["step"]};
            string expression="(function(){"+script+"\nreturn xutiBackgroundPage("+json.Serialize(packet)+");})()";
            var value=await Call("Runtime.evaluate",new {expression,contextId=world["executionContextId"],returnByValue=true});
            if(!Live(id)||value.ContainsKey("exceptionDetails"))throw Invalid();
            var result=AssistantForm.D(AssistantForm.D(value["result"])["value"]);
            if(inspect && observed!=generation)throw Invalid();
            if(inspect)revision=AssistantForm.S(result,"revision");
            return result;
        } finally {busy=false;}
    }
    // Local fixture only. Never load the operator's profile, move the physical mouse or call the model.
    public static int TestWebView() {
        int status=1;
        Application.EnableVisualStyles();
        string temp=Path.Combine(Path.GetTempPath(),"xuti-browser-test-"+Guid.NewGuid().ToString("N"));
        string site=Directory.CreateDirectory(Path.Combine(temp,"fixture")).FullName;
        File.WriteAllText(Path.Combine(site,"index.html"),
            "<!doctype html><meta charset=utf-8><input type=search placeholder=search><button onclick=\"document.title='clicked'\">Next</button>");
        using(var context=new ApplicationContext())
        using(var form=new IndependentBrowser(()=>true)){
            EventHandler start=null;
            start=async (s,e)=>{
                Application.Idle-=start;
                try {
                    string id=Guid.NewGuid().ToString("D");
                    await form.OpenApproved(id,"https://independent.test/index.html",Path.Combine(temp,"profile"),site);
                    for(int i=0;!form.ready && i<100;i++)await Task.Delay(100);
                    if(!form.ready || form.Visible)throw new Exception("Local page did not load in a hidden WebView");
                    var request=new Dictionary<string,object>{{"run",id},{"id",Guid.NewGuid().ToString()}};
                    for(int i=0;i<2;i++) {
                        var frame=AssistantForm.D(await form.Execute(null,"workspace-inspect",request));
                        if(!Object.Equals(frame["ok"],true))throw new Exception("Observation failed");
                        request["revision"]=frame["revision"];
                        request["step"]=new Dictionary<string,object>{{"kind",i==0?"type":"click"},{"selector","ref-"+i},{"text","样品-123"},{"submit",false}};
                        Validate(request,"workspace-act");
                        var result=AssistantForm.D(await form.Execute(null,"workspace-act",request));
                        if(!Object.Equals(result["ok"],true))throw new Exception("Action failed: "+AssistantForm.S(result,"error"));
                        bool rejected=false;
                        try {await form.Execute(null,"workspace-act",request);}catch(InvalidOperationException){rejected=true;}
                        if(!rejected)throw new Exception("Repeated action accepted");
                        request.Remove("revision");request.Remove("step");
                    }
                    string actual=await form.view.CoreWebView2.ExecuteScriptAsync("document.title==='clicked' && document.querySelector('input').value==='样品-123'");
                    if(actual!="true")throw new Exception("Unexpected DOM result");
                    form.Stop(false);
                    if(form.Live(id))throw new Exception("Stop failed");
                    Console.WriteLine("Independent hidden WebView2: typed, clicked, verified, rejected replay and stopped.");
                    status=0;
                }catch(Exception problem){Console.Error.WriteLine(problem);}
                finally {form.Close();context.ExitThread();}
            };
            Application.Idle+=start;
            Application.Run(context);
        }
        return status;
    }
    public static void SelfTest() {
        ChildWorker.SelfTest();
        var d=new Dictionary<string,object> {{"id",Guid.NewGuid().ToString()},{"run",Guid.NewGuid().ToString()},{"url","https://example.org/"}};
        Validate(d,"workspace-open");
        foreach(var bad in new[]{"file:///C:/","javascript:alert(1)","https://a:b@example.org/",ShellPolicy.Origin}) {
            d["url"]=bad;bool denied=false;
            try{Validate(d,"workspace-open");}catch(InvalidOperationException){denied=true;}
            if(!denied)throw new Exception("Workspace URL policy");
        }
        if(Assembly.GetExecutingAssembly().GetManifestResourceStream("Xuti.Background.js")==null)throw new Exception("Missing workspace driver");
    }
}
}
