using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Web.Script.Serialization;

namespace XutiDesktop {
// Private, versioned installs. No PATH, shell command, script or credential supplied by WebView.
static partial class SubscriptionEngines {
    const string Codex="codex", Google="antigravity";
    const string PackageHash="f46df8a75169eb560dc97aad9d1d70dd25a485a92327d876e22920607ea4f440";
    const string CodexHash="6eec5fe53d543a96e588e4c21810824b31154770dea9dac1ad2c1d9c8a177c42";
    const string GoogleHash="46ee993d922181586014b1a216a3463fd7fab42e6d13403bd3a6211472284ba4ecf61bb6c7d26aa3fa1c5f885a2fcfb1e5c27e6886800a86a5ca782d3881d130";
    const string CodexUrl="https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-win32-x64.tgz";
    const string GoogleUrl="https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/windows-x64/cli_windows_x64.exe";
    static readonly string Root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Xuti","SubscriptionEngines");
    static readonly object Sync=new object();
    static readonly string[] Engines={Codex,Google};
    static readonly string[] EffortOrder={"none","minimal","low","medium","high","xhigh","max"};
    static readonly string[] AllowedEfforts={"","none","minimal","low","medium","high","xhigh","max"};
    static bool ValidModelId(string value){return Regex.IsMatch(value,@"\A[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}\z");}
    static readonly Dictionary<string,string> states=new Dictionary<string,string>();
    static readonly Dictionary<string,CancellationTokenSource> jobs=new Dictionary<string,CancellationTokenSource>();
    // Control operations (login, logout, removal) stay exclusive. Agent keys
    // are scoped to one user/profile and never identify an ordinary chat.
    sealed class AgentJob {
        public string Home,Engine;
        public CancellationTokenSource Stop;
    }
    static readonly Dictionary<string,AgentJob> agents=new Dictionary<string,AgentJob>();
    static bool HasAgents(string home){return agents.Values.Any(j=>j.Home==home);}
    static bool ReserveAgent(string home,string engine,string id,CancellationTokenSource stop){
        string key=Path.Combine(home,id);
        if(jobs.ContainsKey(home)||agents.ContainsKey(key)||!Engines.Contains(engine)||
           agents.Values.Count(j=>j.Engine==engine)>=2)return false;
        agents.Add(key,new AgentJob{Home=home,Engine=engine,Stop=stop});
        return true;
    }
    static void CancelAgent(string home,string id){
        AgentJob job;
        if(agents.TryGetValue(Path.Combine(home,id),out job))job.Stop.Cancel();
    }
    static readonly UTF8Encoding Utf8=new UTF8Encoding(false);
    static string Version(string engine){return engine==Codex?"0.178.0":"1.6.0";}
    static string Binary(string engine){return Path.Combine(Root,"bin",engine,Version(engine),engine==Codex?"codex.exe":"agy.exe");}
    static JavaScriptSerializer Json(){return new JavaScriptSerializer{MaxJsonLength=2097152,RecursionLimit=48};}
    static string S(Dictionary<string,object> d,string key){return AssistantForm.S(d,key);}
    static Dictionary<string,object> D(object v){return AssistantForm.D(v);}
    static Dictionary<string,object> Sub(Dictionary<string,object> d,string k){object o;return d.TryGetValue(k,out o)?D(o):D(null);}
    static InvalidOperationException Error(string text){return new InvalidOperationException(text);}
    static bool Verified(string file,string expected) {
        if(!File.Exists(file))return false;
        using(var stream=OpenBinary(file))return Checksum(stream,expected);
    }
    static FileStream OpenBinary(string path){
        return new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read,262144,FileOptions.SequentialScan);
    }
    static bool Checksum(FileStream stream,string expected){
        using(HashAlgorithm hash=expected.Length==128?(HashAlgorithm)new SHA512Cng():new SHA256Cng())
            return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==expected;
    }
    // Hold the verified binary open without write/delete sharing. A redirected
    // parent directory must still resolve to the same volume and file index.
    static readonly Dictionary<string,FileStream> pins=new Dictionary<string,FileStream>();
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct FileInfoNative {
        public uint attributes,createdLo,createdHi,accessLo,accessHi,writeLo,writeHi,volume,sizeHi,sizeLo,links,indexHi,indexLo;
    }
    [System.Runtime.InteropServices.DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle,out FileInfoNative info);
    static bool SameFile(FileStream a,FileStream b){
        FileInfoNative first,second;
        return GetFileInformationByHandle(a.SafeFileHandle,out first)&&GetFileInformationByHandle(b.SafeFileHandle,out second)
            &&first.volume==second.volume&&first.indexHi==second.indexHi&&first.indexLo==second.indexLo;
    }
    static bool Pinned(string engine){
        lock(Sync){
            FileStream pin;
            if(!pins.TryGetValue(engine,out pin))return false;
            try{using(var candidate=OpenBinary(Binary(engine)))if(SameFile(pin,candidate))return true;}catch{}
            pins.Remove(engine);pin.Dispose();states[engine]="安装失败";return false;
        }
    }
    // Parse only regular executable entries from the digest-pinned npm tarball.
    static void CopyBytes(Stream src,Stream dest,long length) {
        byte[] b=new byte[81920];
        while(length>0) {
            int n=src.Read(b,0,(int)Math.Min(length,b.Length));
            if(n<=0)throw new EndOfStreamException();
            if(dest!=null)dest.Write(b,0,n);
            length-=n;
        }
    }
    static void Extract(string archive,string output) {
        if(!Verified(archive,PackageHash))throw new InvalidDataException();
        using(var f=File.OpenRead(archive))
        using(var z=new GZipStream(f,CompressionMode.Decompress)){
            for(int i=0;i<256;i++) {
                var header=new byte[512];
                using(var m=new MemoryStream(header))CopyBytes(z,m,512);
                string name=Encoding.ASCII.GetString(header,0,100).TrimEnd('\0');
                if(name=="")break;
                long size=Convert.ToInt64(Encoding.ASCII.GetString(header,124,12).Trim('\0',' '),8);
                if(name=="package/vendor/x86_64-pc-windows-msvc/bin/codex.exe") {
                    using(var dst=File.Create(output))CopyBytes(z,dst,size);
                    return;
                }
                CopyBytes(z,null,((size+511)/512)*512);
            }
        }
        throw new InvalidDataException();
    }
    static void Install(string engine,string path,Action<string> fetch,bool pin=false) {
        string digest=engine==Codex?CodexHash:GoogleHash;
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        string temp=path+".partial", package=path+".tgz";
        try {
            if(File.Exists(path)){
                var stream=OpenBinary(path);
                try{
                    if(Checksum(stream,digest)){
                        if(pin){lock(Sync)pins.Add(engine,stream);stream=null;}
                        return;
                    }
                }finally{if(stream!=null)stream.Dispose();}
            }
            if(engine==Codex){fetch(package);Extract(package,temp);}
            else fetch(temp);
            if(!Verified(temp,digest))throw new InvalidDataException();
            if(File.Exists(path))File.Replace(temp,path,null);
            else File.Move(temp,path);
            if(pin){
                var installed=OpenBinary(path);
                try{
                    if(!Checksum(installed,digest))throw new InvalidDataException();
                    lock(Sync)pins.Add(engine,installed);
                    installed=null;
                }finally{if(installed!=null)installed.Dispose();}
            }
        } finally {
            foreach(string f in new[]{temp,package})try{File.Delete(f);}catch{}
        }
    }
    static void Download(string engine,string dest) {
        long size=engine==Codex?169649929:322088240;
        var req=(HttpWebRequest)WebRequest.Create(engine==Codex?CodexUrl:GoogleUrl);
        req.AllowAutoRedirect=false;req.Timeout=600000;req.ReadWriteTimeout=600000;
        using(var resp=(HttpWebResponse)req.GetResponse())
        using(var src=resp.GetResponseStream())
        using(var file=File.Create(dest)){
            if(resp.StatusCode!=HttpStatusCode.OK)throw new InvalidDataException();
            byte[] buffer=new byte[131072];int n;
            while((n=src.Read(buffer,0,buffer.Length))>0){
                file.Write(buffer,0,n);
                if(file.Length>size)throw new InvalidDataException();
                lock(Sync) states[engine]="正在下载 "+(100*file.Length/size)+"%";
            }
            if(file.Length!=size)throw new InvalidDataException();
        }
        lock(Sync)states[engine]="正在校验";
    }
    public static void Warmup(bool retry) {
        foreach(string engine in Engines)lock(Sync){
            string current;
            if(states.TryGetValue(engine,out current)&&(!retry||current!="安装失败"))continue;
            states[engine]="正在检查";
            Task.Run(()=>{
                string state="就绪";
                try{Install(engine,Binary(engine),file=>Download(engine,file),true);}
                catch{state="安装失败";}
                lock(Sync)states[engine]=state;
            });
        }
    }
    static string State(string engine){lock(Sync){string s;return states.TryGetValue(engine,out s)?s:"待检查";}}
    public static void StopAll(){
        ClearLocalRouteSnapshot();
        lock(Sync){
            foreach(var job in jobs.Values)job.Cancel();
            foreach(var job in agents.Values)job.Stop.Cancel();
            foreach(var read in quotaReads.Values)read.Cancel();
            foreach(var read in modelReads.Values)read.Cancel();
            foreach(var session in idle.Values)session.Dispose();
            idle.Clear();
        }
    }

    public sealed class LocalRouteEntry {
        public string Profile;
        public string Engine;
        public string Model;
        public string Effort;
    }
    public sealed class LocalVisionResult {
        public bool Ok;
        public string Text;
        public string Engine;
        public string Model;
        public int? InputTokens;
        public int? OutputTokens;
        public int? TotalTokens;
        public int? CachedTokens;
    }
    static string localRouteOwner="";
    static bool localRouteEnabled;
    static List<LocalRouteEntry> localRouteEntries=new List<LocalRouteEntry>();

    /// <summary>清空本机直连视觉路由快照（登出或停止时调用，严防跨账号串号）。</summary>
    public static void ClearLocalRouteSnapshot() {
        lock(Sync) {
            localRouteOwner="";
            localRouteEnabled=false;
            localRouteEntries=new List<LocalRouteEntry>();
        }
    }
    /// <summary>解析并校验来自同进程 WebView2 推送的本机订阅直连视觉路由快照。</summary>
    public static void ApplyLocalRouteMessage(Dictionary<string,object> d) {
        string owner=S(d,"owner");
        OwnerRoot(owner);
        bool enabled=S(d,"enabled")=="true";
        string rawRoutes=S(d,"routes");
        var parsed=new List<LocalRouteEntry>();
        if(enabled && !String.IsNullOrEmpty(rawRoutes)) {
            var arr=Json().DeserializeObject(rawRoutes) as object[];
            if(arr==null || arr.Length>16)throw Error("本机路由参数无效。");
            for(int i=0;i<arr.Length;i++) {
                var item=arr[i] as Dictionary<string,object>;
                if(item==null)continue;
                string profile=S(item,"profile"), engine=S(item,"engine"), model=S(item,"model"), effort=S(item,"effort");
                if(!Identifier(profile)||!Engines.Contains(engine))continue;
                if(model!=""&&!ValidModelId(model))continue;
                if(String.IsNullOrEmpty(effort)||!AllowedEfforts.Contains(effort))effort="low";
                parsed.Add(new LocalRouteEntry{Profile=profile,Engine=engine,Model=model,Effort=effort});
            }
        }
        lock(Sync) {
            localRouteOwner=owner;
            localRouteEnabled=enabled && parsed.Count>0;
            localRouteEntries=parsed;
        }
    }
    /// <summary>判断当前进程内是否存在已就绪的本机订阅直连视觉路由。</summary>
    public static bool HasReadyLocalVisionRoute() {
        if(IsolatedWindows.Child||IsolatedWindows.Guest)return false;
        lock(Sync) {
            return localRouteEnabled && localRouteOwner.Length>0 && localRouteEntries.Count>0;
        }
    }
    /// <summary>在同进程内存中直接调用本机空闲热引擎完成单轮识屏规划，绝不抢占正在进行的主聊天槽位。</summary>
    public static async Task<LocalVisionResult> TryRunLocalDesktopVisionAsync(string prompt,string question,string base64Jpeg,CancellationToken ct) {
        if(IsolatedWindows.Child||IsolatedWindows.Guest)return null;
        if(String.IsNullOrEmpty(prompt)||String.IsNullOrEmpty(base64Jpeg)||!ValidImage(base64Jpeg,true))return null;
        string owner;
        List<LocalRouteEntry> candidates;
        lock(Sync) {
            if(!localRouteEnabled||localRouteOwner.Length==0||localRouteEntries.Count==0)return null;
            owner=localRouteOwner;
            candidates=new List<LocalRouteEntry>(localRouteEntries);
        }
        string ownerDir;
        try { ownerDir=OwnerRoot(owner); } catch { return null; }
        int tried=0;
        for(int i=0;i<candidates.Count && tried<2;i++) {
            if(ct.IsCancellationRequested)return null;
            var route=candidates[i];
            if(!Pinned(route.Engine))continue;
            string home=Path.Combine(ownerDir,route.Profile);
            if(!File.Exists(Path.Combine(home,"bound")))continue;
            var localCts=CancellationTokenSource.CreateLinkedTokenSource(ct);
            localCts.CancelAfter(TimeSpan.FromSeconds(38));
            bool reserved=false;
            lock(Sync) {
                // 主聊天或员工任务正在使用该账号时直接跳过，绝不阻塞或打断主对话
                if(!jobs.ContainsKey(home) && !HasAgents(home)) {
                    jobs.Add(home,localCts);
                    reserved=true;
                }
            }
            if(!reserved) { localCts.Dispose(); continue; }
            tried++;
            try {
                var req=new Dictionary<string,object> {
                    {"prompt",prompt},
                    {"previous",""},
                    {"question",question ?? prompt},
                    {"effort",String.IsNullOrEmpty(route.Effort)?"low":route.Effort},
                    {"format","json"},
                    {"search","off"},
                    {"images",base64Jpeg},
                    {"material",""},
                    {"model",route.Model ?? ""}
                };
                var res=await Task.Run(()=>Run(route.Engine,home,"engine-chat",req,(p,t)=>{},localCts.Token)).ConfigureAwait(false);
                if(res!=null && res.ok && !String.IsNullOrWhiteSpace(res.text)) {
                    return new LocalVisionResult {
                        Ok=true,
                        Text=res.text,
                        Engine=route.Engine,
                        Model=String.IsNullOrEmpty(route.Model)?(route.Engine==Codex?"codex-default":"antigravity-default"):route.Model,
                        InputTokens=res.input,
                        OutputTokens=res.output,
                        TotalTokens=res.total,
                        CachedTokens=res.cached
                    };
                }
            } catch {
                // 本机直连异常时平滑回退至下一候选或云端视觉通道
            } finally {
                lock(Sync) {
                    CancellationTokenSource currentJob;
                    if(jobs.TryGetValue(home,out currentJob) && currentJob==localCts) jobs.Remove(home);
                }
                localCts.Dispose();
            }
        }
        return null;
    }
    /// <summary>在同进程内存中直接调用本机空闲热引擎完成纯文本免截图规划（更快、零图片上传）。</summary>
    public static async Task<LocalVisionResult> TryRunLocalDesktopTextAsync(string prompt,string question,CancellationToken ct) {
        if(IsolatedWindows.Child||IsolatedWindows.Guest)return null;
        if(String.IsNullOrEmpty(prompt))return null;
        string owner;
        List<LocalRouteEntry> candidates;
        lock(Sync) {
            if(!localRouteEnabled||localRouteOwner.Length==0||localRouteEntries.Count==0)return null;
            owner=localRouteOwner;
            candidates=new List<LocalRouteEntry>(localRouteEntries);
        }
        string ownerDir;
        try { ownerDir=OwnerRoot(owner); } catch { return null; }
        int tried=0;
        for(int i=0;i<candidates.Count && tried<2;i++) {
            if(ct.IsCancellationRequested)return null;
            var route=candidates[i];
            if(!Pinned(route.Engine))continue;
            string home=Path.Combine(ownerDir,route.Profile);
            if(!File.Exists(Path.Combine(home,"bound")))continue;
            var localCts=CancellationTokenSource.CreateLinkedTokenSource(ct);
            localCts.CancelAfter(TimeSpan.FromSeconds(22));
            bool reserved=false;
            lock(Sync) {
                if(!jobs.ContainsKey(home) && !HasAgents(home)) {
                    jobs.Add(home,localCts);
                    reserved=true;
                }
            }
            if(!reserved) { localCts.Dispose(); continue; }
            tried++;
            try {
                var req=new Dictionary<string,object> {
                    {"prompt",prompt},
                    {"previous",""},
                    {"question",question ?? prompt},
                    {"effort",String.IsNullOrEmpty(route.Effort)?"low":route.Effort},
                    {"format","json"},
                    {"search","off"},
                    {"images",""},
                    {"material",""},
                    {"model",route.Model ?? ""}
                };
                var res=await Task.Run(()=>Run(route.Engine,home,"engine-chat",req,(p,t)=>{},localCts.Token)).ConfigureAwait(false);
                if(res!=null && res.ok && !String.IsNullOrWhiteSpace(res.text)) {
                    return new LocalVisionResult {
                        Ok=true,
                        Text=res.text,
                        Engine=route.Engine,
                        Model=String.IsNullOrEmpty(route.Model)?(route.Engine==Codex?"codex-default":"antigravity-default"):route.Model,
                        InputTokens=res.input,
                        OutputTokens=res.output,
                        TotalTokens=res.total,
                        CachedTokens=res.cached
                    };
                }
            } catch {
                // 本机纯文本异常时平滑回退至视觉规划
            } finally {
                lock(Sync) {
                    CancellationTokenSource currentJob;
                    if(jobs.TryGetValue(home,out currentJob) && currentJob==localCts) jobs.Remove(home);
                }
                localCts.Dispose();
            }
        }
        return null;
    }
    static bool Identifier(string s){Guid id;return Guid.TryParseExact(s,"D",out id) && s==id.ToString();}
    static string OwnerRoot(string owner){
        if(!Regex.IsMatch(owner,@"\A[1-9][0-9]{0,19}\z"))throw Error("请重新登录小序。");
        return Path.Combine(Root,"profiles",owner);
    }
    public static bool AllowedAppPath(string path) {
        if(String.IsNullOrEmpty(path)||!path.StartsWith("/",StringComparison.Ordinal)||path.Length>256||
           path.Contains("..")||path.Contains("\\")||path.Any(Char.IsControl))return false;
        if(path=="/login"||path.StartsWith("/login/",StringComparison.Ordinal)||
           path=="/public"||path.StartsWith("/public/",StringComparison.Ordinal)||
           path=="/share"||path.StartsWith("/share/",StringComparison.Ordinal)||
           path.StartsWith(LocalMediaIndex.Route,StringComparison.Ordinal))return false;
        return true;
    }
    public static bool IsManageAction(string action) {
        return action=="engine-add"||action=="engine-rename"||action=="engine-login"||action=="engine-logout"||action=="engine-remove";
    }
    static bool AllowedManagePath(string path) {
        return path=="/my-workspace"||path=="/settings/ai"||path=="/aigc";
    }
    public static void Validate(Dictionary<string,object> d,string action,string source,string current) {
        var fields=new List<string>{"channel","id","action","owner"};
        string path=new Uri(source).AbsolutePath, curPath=new Uri(current).AbsolutePath;
        if(!AllowedAppPath(path)||!AllowedAppPath(curPath)||curPath!=path||!Identifier(S(d,"id")))throw Error("请在工作台打开订阅账号。");
        if(IsManageAction(action)&&!AllowedManagePath(path))throw Error("请在工作台或模型管理中管理订阅账号。");
        OwnerRoot(S(d,"owner"));
        if(d.ContainsKey("agentJob")){
            if(!Identifier(S(d,"agentJob"))||
               (action!="engine-stop"&&(action!="engine-chat"||S(d,"format")!="text"||S(d,"previous")!="")))
                throw Error("员工会话参数无效。");
            fields.Add("agentJob");
        }
        switch(action){
            case "engine-list":case "engine-retry":break;
            case "engine-local-route":
                string en=S(d,"enabled");
                if(en!="true"&&en!="false")throw Error("本机路由状态无效");
                if(S(d,"routes").Length>16384)throw Error("本机路由列表过长");
                fields.Add("enabled");fields.Add("routes");break;
            case "engine-add":case "engine-rename":
                string label=S(d,"label").Trim();
                if(label.Length<1||label.Length>32||label.Any(Char.IsControl))throw Error("请输入 1 到 32 字的账号备注。");
                fields.Add("label");
                if(action=="engine-add"){
                    if(!Engines.Contains(S(d,"engine")))throw Error("无效引擎");
                    fields.Add("engine");break;
                }
                goto case "engine-login";
            case "engine-chat":
                if(String.IsNullOrWhiteSpace(S(d,"prompt"))||S(d,"prompt").Length>16000||S(d,"prompt").Contains("\0"))throw Error("仅支持工作台内最多 16000 字的文字对话。");
                fields.Add("prompt");
                if(d.ContainsKey("previous")){
                    var last=S(d,"previous");var question=S(d,"question");
                    if((last!=""&&!Identifier(last))||String.IsNullOrWhiteSpace(question)||question.Length>12000||
                       !S(d,"prompt").EndsWith(question,StringComparison.Ordinal))throw Error("对话参数无效。");
                    fields.Add("previous");fields.Add("question");
                    if(d.ContainsKey("format")){
                        fields.AddRange(new[]{"effort","format","search","images","material"});
                        if(!AllowedEfforts.Contains(S(d,"effort"))||
                           !new[]{"text","json","image"}.Contains(S(d,"format"))||
                           !new[]{"off","live"}.Contains(S(d,"search"))||
                           S(d,"material").Length>48000||S(d,"material").Contains("\0"))
                            throw Error("不支持的能力设置或资料过长。");
                        if(d.ContainsKey("model")){
                            fields.Add("model");
                            string modelId=S(d,"model");
                            if(modelId!=""&&!ValidModelId(modelId))throw Error("不支持的模型型号。");
                        }
                        string images=S(d,"images");
                        if(images!=""&&(images.Length>4000000||images.Split('|').Length>3||
                            images.Split('|').Any(image=>!ValidImage(image,true))))throw Error("图片无效或过大。");
                    }
                }
                goto case "engine-login";
            case "engine-quota":case "engine-models":case "engine-login":case "engine-check":case "engine-logout":case "engine-remove":case "engine-stop":case "engine-release":
                if(!Identifier(S(d,"profile")))throw Error("账号无效");
                fields.Add("profile");break;
            default:throw Error("不支持的操作");
        }
        if(d.Count!=fields.Count||d.Any(pair=>!fields.Contains(pair.Key)||!(pair.Value is string)))throw Error("请求字段无效");
    }

    const string Endpoint=ShellPolicy.Origin+"/api/v1/my-workspace/assistant/subscriptions/";
    // Pool TLS connections only. Session cookies and CSRF tokens belong to
    // each individual request, never to a shared handler or default headers.
    static readonly HttpClient transport=new HttpClient(new HttpClientHandler{
        AllowAutoRedirect=false,UseCookies=false
    }){Timeout=TimeSpan.FromSeconds(20)};
    static HttpRequestMessage Request(string cookie,string path,HttpMethod method){
        var request=new HttpRequestMessage(method,Endpoint+path);
        request.Headers.Add("Cookie","session="+cookie);
        return request;
    }
    public static async Task<object> Execute(Dictionary<string,object> d,string cookie,Func<bool> current,Action<string,string> progress) {
        string action=S(d,"action"), owner=S(d,"owner"), profile=S(d,"profile");
        bool chat=action=="engine-chat";
        string dir=OwnerRoot(owner), home=Path.Combine(dir,profile);
        string agent=S(d,"agentJob");
        using(var check=Request(cookie,"owner"+(chat?"?run=1":""),HttpMethod.Get)){
            if(action=="engine-stop"){
                lock(Sync){
                    if(agent!="")CancelAgent(home,agent);
                    else{CancellationTokenSource stop;if(jobs.TryGetValue(home,out stop))stop.Cancel();}
                }
                return new{ok=true};
            }
            if(action=="engine-release"){Release(home);return new{ok=true};}
            bool quota=action=="engine-quota";
            bool modelsOp=action=="engine-models";
            bool exclusive=profile!=""&&!quota&&!modelsOp;
            var cancel=new CancellationTokenSource();
            if(exclusive)lock(Sync){
                if(agent!=""){
                    if(!ReserveAgent(home,Read(home,"engine"),agent,cancel)){
                        cancel.Dispose();return new{busy=true,success=false,text="订阅账号正忙"};
                    }
                }else if(jobs.ContainsKey(home)||HasAgents(home)){
                    cancel.Dispose();throw Error("这个账号有正在进行的操作。");
                }else jobs.Add(home,cancel);
                CancellationTokenSource read;
                if(quotaReads.TryGetValue(home,out read))read.Cancel();
                CancellationTokenSource mread;
                if(modelReads.TryGetValue(home,out mread))mread.Cancel();
            }
            try {
            Dictionary<string,object> actor;
            using(var identity=await transport.SendAsync(check,cancel.Token)){
                if(!identity.IsSuccessStatusCode)throw Error("请检查登录、助理权限和使用限额。");
                actor=Sub(D(Json().DeserializeObject(await identity.Content.ReadAsStringAsync())),"data");
            }
            if(!current()||S(actor,"owner")!=owner)throw Error("工作台账号已变化，请刷新。");
            Directory.CreateDirectory(dir);
            if(action=="engine-list"||action=="engine-retry") {
                Warmup(action=="engine-retry");
                return Snapshot(dir);
            }
            if(action=="engine-add"){
                string id=Guid.NewGuid().ToString();
                home=Path.Combine(dir,id);Directory.CreateDirectory(home);
                File.WriteAllText(Path.Combine(home,"engine"),S(d,"engine"));
                File.WriteAllText(Path.Combine(home,"label"),S(d,"label").Trim());
                return new{profile=id};
            }
            string engine=Read(home,"engine");
            if(!Engines.Contains(engine))throw Error("账号已移除");
            if(quota){
                if(!File.Exists(Path.Combine(home,"bound"))||Read(home,"status")=="已退出")
                    throw Error("请先登录订阅账号。");
                lock(Sync){
                    if(jobs.ContainsKey(home)||HasAgents(home)||quotaReads.ContainsKey(home))throw Error("账号正忙，稍后刷新。");
                    quotaReads.Add(home,cancel);
                }
                try{
                    cancel.CancelAfter(25000);
                    var limits=await Task.Run(()=>ReadQuota(engine,home,cancel.Token));
                    if(!current()||cancel.IsCancellationRequested)throw Error("额度查询已暂停。");
                    return new{limits};
                }catch{throw Error("未能读取官方额度，请稍后刷新或检测登录。");}
                finally{lock(Sync)quotaReads.Remove(home);}
            }
            if(modelsOp){
                if(!File.Exists(Path.Combine(home,"bound"))||Read(home,"status")=="已退出")
                    throw Error("请先登录订阅账号。");
                if(State(engine)!="就绪")throw Error("请等待环境就绪，安装失败时可重试。");
                lock(Sync){
                    if(jobs.ContainsKey(home)||HasAgents(home)||modelReads.ContainsKey(home))throw Error("账号正忙，稍后刷新。");
                    modelReads.Add(home,cancel);
                }
                try{
                    cancel.CancelAfter(25000);
                    var models=await Task.Run(()=>ReadModels(engine,home,cancel.Token));
                    if(!current()||cancel.IsCancellationRequested)throw Error("模型查询已暂停。");
                    return new{models};
                }catch{throw Error("未能读取可用模型，请稍后刷新或检测登录。");}
                finally{lock(Sync)modelReads.Remove(home);}
            }
                if(chat&&engine!=Codex&&S(d,"format")=="image")
                    throw Error("此引擎未接入图片生成能力。");
                if(action=="engine-login"||action=="engine-logout"||action=="engine-remove")Release(home);
                if(action=="engine-rename"){File.WriteAllText(Path.Combine(home,"label"),S(d,"label").Trim());return new{ok=true};}
                if(action=="engine-remove"){
                    if(Read(home,"status")!="已退出"&&File.Exists(Path.Combine(home,"bound")))throw Error("请先退出官方账号。");
                    Directory.Delete(home,true);return new{ok=true};
                }
                if(State(engine)!="就绪")throw Error("请等待环境就绪，安装失败时可重试。");
                var reply=await Task.Run(()=>Run(engine,home,action,d,progress,cancel.Token));
                if(chat&&reply.ok)progress("complete",reply.text);
                bool recorded=true;
                if(chat&&reply.started){
                    try{
                        using(var post=Request(cookie,"usage",HttpMethod.Post)){
                            post.Headers.Add("X-CSRF-Token",S(actor,"csrf"));
                            post.Headers.Add("Origin",ShellPolicy.Origin);
                            string usedModel=S(d,"model");
                            var payload=new Dictionary<string,object>{
                                {"run",S(d,"id")},{"engine",engine},{"success",reply.ok},
                                {"input",reply.input},{"output",reply.output},{"total",reply.total},{"cached",reply.cached}
                            };
                            if(usedModel!="")payload["model"]=usedModel;
                            if(agent!="")payload["jobId"]=agent;
                            var body=Json().Serialize(payload);
                            post.Content=new StringContent(body,Utf8,"application/json");
                            using(var result=await transport.SendAsync(post))recorded=result.IsSuccessStatusCode;
                        }
                    }catch{recorded=false;}
                }
                if(!current())throw Error("工作台已关闭");
                return new{success=reply.ok,text=reply.text,recorded,reply.input,reply.output,reply.total,reply.cached,reply.reused,reply.context,reply.image,reply.searched,continuation=reply.ok&&chat?S(d,"id"):""};
            } catch(OperationCanceledException){throw Error(cancel.IsCancellationRequested?"操作已停止":"检查登录超时，请重试。");}
            finally {
                if(exclusive)lock(Sync){
                    if(agent!="")agents.Remove(Path.Combine(home,agent));
                    else jobs.Remove(home);
                }
                cancel.Dispose();
            }
        }
    }
    static string Read(string home,string key){
        string path=Path.Combine(home,key);
        lock(Sync)return File.Exists(path)?File.ReadAllText(path):"";
    }
    static object Snapshot(string dir){
        lock(Sync){
            return new{
                runtimes=Engines.Select(e=>new{engine=e,state=State(e),version=Version(e)}).ToArray(),
                accounts=Directory.GetDirectories(dir).Where(p=>Identifier(Path.GetFileName(p))&&Engines.Contains(Read(p,"engine"))).Select(p=>new{
                    profile=Path.GetFileName(p),engine=Read(p,"engine"),label=Read(p,"label"),status=Read(p,"status"),busy=jobs.ContainsKey(p)||HasAgents(p),agentBusy=HasAgents(p)
                }).ToArray()
            };
        }
    }
    // Only normalized windows leave the CLI process boundary. No account identity,
    // raw receipt, session tokens or credit redemption commands are exposed.
    static readonly Dictionary<string,CancellationTokenSource> quotaReads=new Dictionary<string,CancellationTokenSource>();
    static readonly Dictionary<string,CancellationTokenSource> modelReads=new Dictionary<string,CancellationTokenSource>();
    sealed class ModelOption {
        public string id,label,defaultEffort;
        public bool isDefault;
        public string[] efforts;
        public Dictionary<string,string> variants;
    }
    static string PickDefaultEffort(string preferred,string[] efforts){
        if(efforts.Length==0)return "";
        if(preferred!=""&&efforts.Contains(preferred))return preferred;
        foreach(string candidate in new[]{"medium","high","low"})
            if(efforts.Contains(candidate))return candidate;
        return efforts[0];
    }
    static List<ModelOption> CodexModels(Dictionary<string,object> result){
        var list=new List<ModelOption>();
        var seen=new HashSet<string>(StringComparer.Ordinal);
        foreach(var row in LimitRows(result,"data").Take(64)){
            if(row.ContainsKey("hidden")&&Equals(row["hidden"],true))continue;
            string id=S(row,"model");
            if(id=="")id=S(row,"id");
            if(!ValidModelId(id)||!seen.Add(id))continue;
            var effortSet=new HashSet<string>(StringComparer.Ordinal);
            foreach(var opt in LimitRows(row,"supportedReasoningEfforts")){
                string eff=S(opt,"reasoningEffort").ToLowerInvariant();
                if(EffortOrder.Contains(eff))effortSet.Add(eff);
            }
            string[] efforts=EffortOrder.Where(e=>effortSet.Contains(e)).ToArray();
            string defaultEffort=PickDefaultEffort(S(row,"defaultReasoningEffort").ToLowerInvariant(),efforts);
            bool isDefault=row.ContainsKey("isDefault")&&Equals(row["isDefault"],true);
            list.Add(new ModelOption{
                id=id,
                label=LimitLabel(S(row,"displayName"),id),
                defaultEffort=defaultEffort,
                isDefault=isDefault,
                efforts=efforts,
                variants=new Dictionary<string,string>()
            });
        }
        return list.OrderBy(m=>m.isDefault?0:1).ToList();
    }
    sealed class GoogleModelGroup {
        public string id,label;
        public HashSet<string> effortSet=new HashSet<string>(StringComparer.Ordinal);
        public Dictionary<string,string> variants=new Dictionary<string,string>(StringComparer.Ordinal);
    }
    static List<ModelOption> GoogleModels(string output){
        var groups=new Dictionary<string,GoogleModelGroup>(StringComparer.Ordinal);
        var order=new List<string>();
        foreach(string line in output.Split(new[]{'\r','\n'},StringSplitOptions.RemoveEmptyEntries)){
            var parts=line.Split('\t');
            string rawId=parts[0].Trim();
            if(!ValidModelId(rawId))continue;
            string rawLabel=parts.Length>1&&!String.IsNullOrWhiteSpace(parts[1])?parts[1].Trim():rawId;
            var m=Regex.Match(rawId,@"\A(.+)-(none|minimal|low|medium|high|xhigh|max)\z",RegexOptions.IgnoreCase);
            if(m.Success&&ValidModelId(m.Groups[1].Value)){
                string baseId=m.Groups[1].Value;
                string eff=m.Groups[2].Value.ToLowerInvariant();
                string cleanLabel=Regex.Replace(rawLabel,@"\s*\((None|Minimal|Low|Medium|High|XHigh|Max)\)\s*\z","",RegexOptions.IgnoreCase).Trim();
                GoogleModelGroup g;
                if(!groups.TryGetValue(baseId,out g)){
                    if(order.Count>=64)continue;
                    g=new GoogleModelGroup{id=baseId,label=LimitLabel(cleanLabel,baseId)};
                    groups[baseId]=g;
                    order.Add(baseId);
                }
                g.effortSet.Add(eff);
                g.variants[eff]=rawId;
            }else{
                if(groups.ContainsKey(rawId)||order.Count>=64)continue;
                groups[rawId]=new GoogleModelGroup{id=rawId,label=LimitLabel(rawLabel,rawId)};
                order.Add(rawId);
            }
        }
        var result=new List<ModelOption>();
        foreach(string id in order){
            var g=groups[id];
            string[] efforts=EffortOrder.Where(e=>g.effortSet.Contains(e)).ToArray();
            result.Add(new ModelOption{
                id=g.id,
                label=g.label,
                defaultEffort=PickDefaultEffort("",efforts),
                isDefault=false,
                efforts=efforts,
                variants=g.variants
            });
        }
        return result;
    }
    static List<ModelOption> ReadModels(string engine,string home,CancellationToken token){
        token.ThrowIfCancellationRequested();
        if(!Pinned(engine))throw Error("请先完成引擎校验。");
        var info=StartInfo(engine,home,"models");
        if(engine==Codex){
            using(var session=new LiveSession(engine,info))
            using(token.Register(session.Abort)){
                var rows=session.ReadModels(token);
                return CodexModels(new Dictionary<string,object>{{"data",rows.ToArray()}});
            }
        }
        string output;
        if(Invoke(info,token,out output,true)!=0)throw new InvalidDataException();
        return GoogleModels(output);
    }
    static bool ModelTests(string a,string b){
        if(!StartInfo(Google,b,"models").Arguments.EndsWith("models")||
            !StartInfo(Codex,a,"models").Arguments.StartsWith("app-server "))return false;
        var codexSample=new{data=new object[]{
            new{id="old-model",model="old-model",displayName="Old",hidden=true,isDefault=false,supportedReasoningEfforts=new object[0]},
            new{id="gpt-6.2-sol",model="gpt-6.2-sol",displayName="GPT-6.2-Sol",hidden=false,isDefault=false,defaultReasoningEffort="medium",
                supportedReasoningEfforts=new object[]{new{reasoningEffort="high"},new{reasoningEffort="low"},new{reasoningEffort="ultra"}}},
            new{id="gpt-6.3-astra",model="gpt-6.3-astra",displayName="GPT-6.3-Astra",hidden=false,isDefault=true,defaultReasoningEffort="low",accountId="secret",
                supportedReasoningEfforts=new object[]{new{reasoningEffort="xhigh"},new{reasoningEffort="low"},new{reasoningEffort="persistent"},new{reasoningEffort="medium"}}},
            new{id="--bad",model="--bad",displayName="Bad",hidden=false,isDefault=false,supportedReasoningEfforts=new object[0]}
        }};
        var parsedCodex=CodexModels(D(Json().DeserializeObject(Json().Serialize(codexSample))));
        if(parsedCodex.Count!=2||parsedCodex[0].id!="gpt-6.3-astra"||!parsedCodex[0].isDefault||
           parsedCodex[0].defaultEffort!="low"||String.Join(",",parsedCodex[0].efforts)!="low,medium,xhigh"||
           Json().Serialize(parsedCodex).Contains("secret"))return false;
        string agySample=
            "gemini-4-neon-high\tGemini Neon (High)\n"+
            "gemini-4-neon-xhigh\tGemini Neon (XHigh)\n"+
            "gemini-4-neon-low\tGemini Neon (Low)\n"+
            "gemini-4-neon-medium\tGemini Neon (Medium)\n"+
            "gemini-pro-orchestrator-neon\tOrchestrator (Neon)\n"+
            "--inject\tBad Model\n";
        var parsedGoogle=GoogleModels(agySample);
        if(parsedGoogle.Count!=2||parsedGoogle[0].id!="gemini-4-neon"||parsedGoogle[0].label!="Gemini Neon"||
           String.Join(",",parsedGoogle[0].efforts)!="low,medium,high,xhigh"||
           parsedGoogle[0].variants["xhigh"]!="gemini-4-neon-xhigh"||
           parsedGoogle[1].id!="gemini-pro-orchestrator-neon"||parsedGoogle[1].efforts.Length!=0)return false;
        string origin=ShellPolicy.Origin+"/my-workspace";
        var modelsReq=new Dictionary<string,object>{{"channel","xuti-desktop"},{"action","engine-models"},{"id",Guid.NewGuid().ToString()},{"owner","1"},{"profile",Guid.NewGuid().ToString()}};
        ShellPolicy.Message(origin,origin,Json().Serialize(modelsReq));
        var chatWithModel=new Dictionary<string,object>{
            {"channel","xuti-desktop"},{"action","engine-chat"},{"id",Guid.NewGuid().ToString()},{"owner","1"},{"profile",Guid.NewGuid().ToString()},
            {"prompt","你好"},{"previous",""},{"question","你好"},
            {"effort","xhigh"},{"format","text"},{"search","off"},{"images",""},{"material","inventory"},{"model","gemini-4-neon-xhigh"}
        };
        ShellPolicy.Message(origin,origin,Json().Serialize(chatWithModel));
        if(!ChatInfo(Google,b,chatWithModel).Arguments.Contains("--model gemini-4-neon-xhigh"))return false;
        foreach(string badModel in new[]{"--bad","../x","bad model","a;b"}){
            var bad=new Dictionary<string,object>(chatWithModel);bad["model"]=badModel;
            try{ShellPolicy.Message(origin,origin,Json().Serialize(bad));return false;}catch{}
        }
        var badEff=new Dictionary<string,object>(chatWithModel);badEff["effort"]="ultra";
        try{ShellPolicy.Message(origin,origin,Json().Serialize(badEff));return false;}catch{}
        string lines=Json().Serialize(new{id=1,result=new{}})+"\n"+
            Json().Serialize(new{id=2,result=new{data=new[]{new{id="m1",model="m1"}},nextCursor="p2"}})+"\n"+
            Json().Serialize(new{id=3,result=new{data=new[]{new{id="m2",model="m2"}},nextCursor=""}})+"\n";
        using(var buffer=new MemoryStream())
        using(var session=new LiveSession(true,new StringReader(lines),buffer)){
            var rows=session.ReadModels(CancellationToken.None);
            string sent=Utf8.GetString(buffer.ToArray());
            if(rows.Count!=2||!sent.Contains("model/list")||!sent.Contains("p2"))return false;
        }
        return true;
    }
    sealed class LimitWindow {
        public string group,window;
        public double? remaining;
        public long? reset;
    }
    static string LimitLabel(string value,string fallback){
        return Regex.IsMatch(value,@"\A[\p{L}\p{N} ._+()/&-]{1,55}\z")?value:fallback;
    }
    static double? LimitNumber(Dictionary<string,object> row,string key,double max){
        object value;
        if(!row.TryGetValue(key,out value)||!(value is int||value is long||value is double||value is decimal))return null;
        var n=Convert.ToDouble(value);
        return n>=0&&n<=max?(double?)n:null;
    }
    static List<LimitWindow> CodexLimits(Dictionary<string,object> result){
        var windows=new List<LimitWindow>();
        var buckets=Sub(result,"rateLimitsByLimitId");
        var main=Sub(result,"rateLimits");
        var mainKey=S(main,"limitId");
        if(main.Count>0&&!buckets.ContainsKey(mainKey==""?"codex":mainKey))buckets[mainKey==""?"codex":mainKey]=main;
        foreach(var pair in buckets.OrderBy(p=>p.Key=="codex"?0:1).Take(16)){
            var bucket=D(pair.Value);
            string group=pair.Key=="codex"?"Codex":LimitLabel(S(bucket,"limitName"),LimitLabel(pair.Key,"其他额度"));
            foreach(string key in new[]{"primary","secondary"}){
                var row=Sub(bucket,key);
                if(row.Count==0)continue;
                var used=LimitNumber(row,"usedPercent",100);
                int minutes=Tokens(row,"windowDurationMins")??0;
                var reset=LimitNumber(row,"resetsAt",253402300799);
                windows.Add(new LimitWindow{group=group,window=minutes==10080?"每周":minutes==1440?"每天":
                    minutes>0?(minutes%60==0?(minutes/60)+" 小时":minutes+" 分钟"):(key=="primary"?"主额度":"次额度"),
                    remaining=100-used,reset=reset>0?(long?)reset:null});
            }
        }
        return windows;
    }
    static IEnumerable<Dictionary<string,object>> LimitRows(Dictionary<string,object> row,string key){
        object value;
        if(!row.TryGetValue(key,out value)||!(value is System.Collections.IEnumerable)||value is string)yield break;
        foreach(var item in (System.Collections.IEnumerable)value)
            if(item is Dictionary<string,object>)yield return D(item);
    }
    static List<LimitWindow> GoogleLimits(Dictionary<string,object> result){
        var windows=new List<LimitWindow>();
        foreach(var group in LimitRows(Sub(Sub(result,"command"),"data"),"groups").Take(16)){
            string name=LimitLabel(S(group,"name"),"Antigravity");
            foreach(var row in LimitRows(group,"buckets").Take(8)){
                var window=S(row,"window");
                DateTimeOffset dt;
                long? reset=null;
                if(DateTimeOffset.TryParse(S(row,"reset_time"),System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.AssumeUniversal,out dt)&&dt.ToUnixTimeSeconds()>0)reset=dt.ToUnixTimeSeconds();
                windows.Add(new LimitWindow{group=name,
                    window=window=="weekly"?"每周":window=="5h"?"5 小时":window=="daily"?"每天":
                        LimitLabel(window,LimitLabel(S(row,"name"),"额度")),
                    remaining=LimitNumber(row,"remaining_fraction",1)*100,reset=reset});
            }
        }
        return windows;
    }
    static List<LimitWindow> ReadQuota(string engine,string home,CancellationToken token){
        token.ThrowIfCancellationRequested();
        if(!Pinned(engine))throw Error("请先完成引擎校验。");
        var info=StartInfo(engine,home,"quota");
        if(engine==Codex){
            using(var session=new LiveSession(engine,info))
            using(token.Register(session.Abort))
                return CodexLimits(session.ReadLimits(token));
        }
        string output;
        if(Invoke(info,token,out output,true)!=0)throw new InvalidDataException();
        return GoogleLimits(D(Json().DeserializeObject(output)));
    }
    static bool QuotaTests(string a,string b){
        if(!StartInfo(Google,b,"quota").Arguments.EndsWith("usage --json")||
            !StartInfo(Codex,a,"quota").Arguments.StartsWith("app-server "))return false;
        var bucket=new{limitId="codex",primary=new{usedPercent=19,windowDurationMins=300,resetsAt=1800000000},
            secondary=new{usedPercent=100,windowDurationMins=10080}};
        string lines=Json().Serialize(new{id=1,result=new{}})+"\n"+Json().Serialize(new{id=2,result=new{
            rateLimits=bucket,rateLimitsByLimitId=new{codex=bucket},accountId="private"}})+"\n";
        using(var buffer=new MemoryStream())
        using(var session=new LiveSession(true,new StringReader(lines),buffer)){
            var limits=CodexLimits(session.ReadLimits(CancellationToken.None));
            string sent=Utf8.GetString(buffer.ToArray());
            if(limits.Count!=2||limits[0].remaining!=81||limits[1].remaining!=0||limits[0].reset!=1800000000||
              !sent.Contains("account/rateLimits/read")||sent.Contains("thread/start")||Json().Serialize(limits).Contains("private"))return false;
        }
        var sample=new{command=new{data=new{groups=new[]{new{name="Gemini Models",buckets=new object[]{
            new{window="weekly",remaining_fraction=0.375,reset_time="2027-01-15T08:00:00Z"},
            new{window="5h",remaining_fraction=0},new{window="daily"},new{remaining_fraction=2}}}}}}};
        var rows=GoogleLimits(D(Json().DeserializeObject(Json().Serialize(sample))));
        return rows.Count==4&&rows[0].remaining==37.5&&rows[0].reset.HasValue&&rows[1].remaining==0&&
            !rows[1].reset.HasValue&&!rows[2].remaining.HasValue&&!rows[3].remaining.HasValue;
    }
    class Result{
        public bool ok,started,reused,searched;
        public string image="";
        public int? context;
        public string text="";
        public int? input,output,total,cached;
    }
    static int? Tokens(Dictionary<string,object> d,string name){
        object v;if(!d.TryGetValue(name,out v)||!(v is int)||(int)v<0)return null;
        return (int)v;
    }
    static void WriteShared(string path,string value,Encoding encoding=null){
        lock(Sync){
            if(!File.Exists(path)||File.ReadAllText(path)!=value)File.WriteAllText(path,value,encoding??Utf8);
        }
    }
    static ProcessStartInfo StartInfo(string engine,string home,string op){
        bool codex=engine==Codex, interactive=op=="login", readOnly=op=="quota"||op=="models";
        string data=Path.Combine(home,"data"), work=Path.Combine(home,"chat");
        Directory.CreateDirectory(data);Directory.CreateDirectory(work);
        try{PortableSkillsSetup.SyncEngineDataDir(engine,data);}catch{}
        var p=new ProcessStartInfo(Binary(engine)){
            WorkingDirectory=work,UseShellExecute=false,CreateNoWindow=!interactive,
            RedirectStandardInput=!interactive,RedirectStandardOutput=!interactive,RedirectStandardError=!interactive
        };
        if(!interactive){p.StandardOutputEncoding=Utf8;p.StandardErrorEncoding=Utf8;}
        foreach(string k in p.EnvironmentVariables.Keys.Cast<string>().ToArray())
            if(Regex.IsMatch(k,"^(AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_|CLOUDSDK_|OPENAI_|CODEX_|CHATGPT_|AZURE_OPENAI_|GITHUB_TOKEN|GH_TOKEN|NODE_OPTIONS)",RegexOptions.IgnoreCase))p.EnvironmentVariables.Remove(k);
        if(codex){
            p.EnvironmentVariables["CODEX_HOME"]=data;
            if(!readOnly)WriteShared(Path.Combine(data,"config.toml"),"cli_auth_credentials_store = \"file\"\nforced_login_method = \"chatgpt\"\nweb_search = \"disabled\"\n",Utf8);
            p.Arguments=op=="status"?"login status":(op=="chat"||readOnly)?
                "app-server --disable shell_tool --disable unified_exec --listen stdio://":op;
        }else{
            p.EnvironmentVariables["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"]="true";
            p.EnvironmentVariables["AGY_CLI_DISABLE_AUTO_UPDATE"]="true";
            string settings=Path.Combine(home,"permissions.json");
            if(!readOnly)WriteShared(settings,Json().Serialize(new{permissions=new{deny=new[]{"command(*)","read_file(*)","write_file(*)","mcp(*)","read_url(*)","execute_url(*)","download_url(*)"}}}),Utf8);
            p.Arguments="--gemini_dir \""+data+"\" "+(op=="quota"?"usage --json":op=="models"?"models":op=="status"?"login --status":op=="chat"?
                "--settings \""+settings+"\" --disable-slash-commands --no-server --mode plan --input-format stream-json --output-format stream-json":op);
        }
        return p;
    }
    static int Invoke(ProcessStartInfo info,CancellationToken token,out string output,bool stdoutOnly=false){
        output="";
        token.ThrowIfCancellationRequested();
        using(var process=new Process{StartInfo=info}){
            process.Start();
            using(token.Register(()=>{try{if(!process.HasExited)process.Kill();}catch{}})){
                if(!info.RedirectStandardOutput){process.WaitForExit();return process.ExitCode;}
                var stdout=process.StandardOutput.ReadToEndAsync();
                var stderr=process.StandardError.ReadToEndAsync();
                process.StandardInput.Close();
                process.WaitForExit();
                if(!Task.WaitAll(new Task[]{stdout,stderr},5000))throw Error("引擎未正常退出，请重新检测。");
                output=stdoutOnly?stdout.Result:stdout.Result+"\n"+stderr.Result;
                token.ThrowIfCancellationRequested();
                return process.ExitCode;
            }
        }
    }
    const long SignedInCacheTtlMs = 90000;
    static readonly Dictionary<string,long> signedInCache=new Dictionary<string,long>(StringComparer.Ordinal);
    static string SignedInCacheKey(string engine,string home){return engine+"\0"+home;}
    /// <summary>判断指定账号是否命中短期内存登录态缓存。</summary>
    internal static bool HasValidSignedInCache(string engine,string home,long nowMs){
        if(String.IsNullOrEmpty(engine)||String.IsNullOrEmpty(home))return false;
        lock(Sync){
            long deadline;
            string key=SignedInCacheKey(engine,home);
            if(signedInCache.TryGetValue(key,out deadline)){
                if(nowMs<deadline)return true;
                signedInCache.Remove(key);
            }
        }
        return false;
    }
    /// <summary>写入短期内存登录态缓存以跳过连续识屏中的重复登录检查子进程。</summary>
    internal static void MarkSignedInCache(string engine,string home,long nowMs){
        if(String.IsNullOrEmpty(engine)||String.IsNullOrEmpty(home))return;
        lock(Sync){
            if(signedInCache.Count>=32)signedInCache.Clear();
            signedInCache[SignedInCacheKey(engine,home)]=nowMs+SignedInCacheTtlMs;
        }
    }
    /// <summary>清理指定账号目录下的全部登录态缓存。</summary>
    internal static void ClearSignedInCache(string home){
        if(String.IsNullOrEmpty(home))return;
        lock(Sync){
            foreach(string engine in Engines)signedInCache.Remove(SignedInCacheKey(engine,home));
        }
    }
    static bool SignedIn(string engine,string home,CancellationToken token){
        string status;
        int code=Invoke(StartInfo(engine,home,"status"),token,out status);
        if(code==1&&Regex.IsMatch(status,"not (signed|logged) in",RegexOptions.IgnoreCase))return false;
        if(code!=0||Regex.IsMatch(status,@"api[ _-]?key|pay.as.you.go|application default credentials",RegexOptions.IgnoreCase)||
            (engine==Codex&&!status.Contains("Logged in using ChatGPT")))throw Error("无法确认订阅登录，请检查官方账号。");
        return true;
    }
    static Result Run(string engine,string home,string action,Dictionary<string,object> request,Action<string,string> progress,CancellationToken token){
        var r=new Result();
        string agent=S(request,"agentJob");
        using(var timer=CancellationTokenSource.CreateLinkedTokenSource(token)){
            timer.CancelAfter(TimeSpan.FromMinutes(action=="engine-check"?1:10));
            try{
                var ct=timer.Token;
                if(!Pinned(engine)){
                    Release(home);
                    lock(Sync)states[engine]="安装失败";
                    throw Error("引擎校验失败，请修复后重试。");
                }
                string status=Path.Combine(home,"status"), unused;
                bool isGoogleVision=engine==Google&&S(request,"images")!="";
                bool boundExists=File.Exists(Path.Combine(home,"bound"));
                if(action=="engine-chat"&&agent==""&&!isGoogleVision&&boundExists){
                    var warm=Take(home,S(request,"previous"));
                    if(warm!=null&&!warm.Matches(request)){warm.Dispose();warm=null;}
                    if(warm!=null){
                        r.reused=true;
                        Exchange(warm,r,home,request,progress,ct);
                        if(r.ok)MarkSignedInCache(engine,home,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                        else ClearSignedInCache(home);
                        WriteShared(status,r.ok?"对话已验证":"上次对话失败");
                        return r;
                    }
                    // 无上下文连续识屏复用热 Codex 进程（重置 thread 与计数，跳过子进程冷启动与握手）
                    if(engine==Codex&&S(request,"previous")==""){
                        var stateless=TakeStatelessCodex(home,request);
                        if(stateless!=null){
                            r.reused=false;
                            Exchange(stateless,r,home,request,progress,ct);
                            if(r.ok)MarkSignedInCache(engine,home,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                            else ClearSignedInCache(home);
                            WriteShared(status,r.ok?"对话已验证":"上次对话失败");
                            return r;
                        }
                    }
                }
                long authNow=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                bool signed;
                if(action=="engine-chat"&&boundExists&&HasValidSignedInCache(engine,home,authNow)){
                    signed=true;
                }else{
                    signed=SignedIn(engine,home,ct);
                    if(signed)MarkSignedInCache(engine,home,authNow);
                    else ClearSignedInCache(home);
                }
                if(!signed)Release(home);
                if(signed&&!File.Exists(Path.Combine(home,"bound")))throw Error("检测到未绑定的已有登录，已阻止使用。请重新添加独立账号。");
                if(action=="engine-login"&&!signed){
                    File.WriteAllText(Path.Combine(home,"bound"),"1");
                    Invoke(StartInfo(engine,home,"login"),ct,out unused);
                    signed=SignedIn(engine,home,ct);
                    if(signed)MarkSignedInCache(engine,home,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    else ClearSignedInCache(home);
                }
                if(action=="engine-logout"&&signed){
                    ClearSignedInCache(home);
                    Invoke(StartInfo(engine,home,"logout"),ct,out unused);
                    signed=SignedIn(engine,home,ct);
                    if(signed)MarkSignedInCache(engine,home,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                }
                if(!signed)WriteShared(status,"已退出");
                else if(Read(home,"status")!="对话已验证")WriteShared(status,"已登录");
                if(action!="engine-chat"){
                    r.ok=action=="engine-logout"?!signed:signed;
                    r.text=signed?"已登录":action=="engine-logout"?"已退出":"未登录，请完成官方授权。";
                    if(!r.ok&&signed)r.text="退出失败，请重试。";
                    return r;
                }
                if(!signed)throw Error("当前账号需要重新登录。");
                progress("starting","");
                string visionDir="";
                string[] visionFiles=new string[0];
                var info=ChatInfo(engine,home,request,out visionDir,out visionFiles);
                if(agent!=""&&visionDir==""){
                    info.WorkingDirectory=Path.Combine(home,"chat",agent);
                    Directory.CreateDirectory(info.WorkingDirectory);
                }
                try{
                    ct.ThrowIfCancellationRequested();
                    Exchange(new LiveSession(engine,info,request,visionFiles),r,home,request,progress,ct);
                }finally{
                    // Remove only the empty directory created for this work order, or the isolated vision dir.
                    if(visionDir!="")try{Directory.Delete(visionDir,true);}catch{}
                    else if(agent!="")try{Directory.Delete(info.WorkingDirectory,false);}catch{}
                }
                WriteShared(status,r.ok?"对话已验证":"上次对话失败");
            }catch(InvalidOperationException e){r.ok=false;r.text=e.Message;}
            catch(EndOfStreamException){r.ok=false;r.text="引擎连接已结束，草稿已保留。请重试，下一次发送将重建会话。";}
            catch{r.ok=false;r.text="引擎未能完成操作，请检查网络并重新检测。";}
            if(timer.IsCancellationRequested){r.ok=false;r.text=token.IsCancellationRequested?"操作已停止":"等待超时，请重试。";}
            if(action=="engine-chat"&&!r.ok){
                ClearSignedInCache(home);
                if(agent=="")Release(home);
                try{if(Read(home,"status")!="已退出")WriteShared(Path.Combine(home,"status"),"上次对话失败");}catch{}
            }
            return r;
        }
    }
    public static int SelfTest(){
        string root=Path.Combine(Path.GetTempPath(),"Xuti Test "+Guid.NewGuid());
        try{
            Directory.CreateDirectory(root);
            string a=Path.Combine(root,"a"),b=Path.Combine(root,"b");
            foreach(string engine in Engines){
                var left=StartInfo(engine,a,"chat");var right=StartInfo(engine,b,"chat");
                if(left.UseShellExecute||!left.RedirectStandardInput||!left.CreateNoWindow||
                   (engine==Codex?left.EnvironmentVariables["CODEX_HOME"]==right.EnvironmentVariables["CODEX_HOME"]:
                    left.Arguments==right.Arguments||left.EnvironmentVariables["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"]!="true"))return 1;
            }
            string origin=ShellPolicy.Origin+"/my-workspace";
            var d=new Dictionary<string,object>{{"channel","xuti-desktop"},{"action","engine-chat"},{"id",Guid.NewGuid().ToString()},{"owner","1"},{"profile",Guid.NewGuid().ToString()},{"prompt","你好"}};
            ShellPolicy.Message(origin,origin,Json().Serialize(d));
            foreach(string appPath in new[]{"/products","/style-selections","/aigc","/analytics/compass"}){
                string appOrigin=ShellPolicy.Origin+appPath;
                ShellPolicy.Message(appOrigin,appOrigin,Json().Serialize(d));
                var listReq=new Dictionary<string,object>{{"channel","xuti-desktop"},{"action","engine-list"},{"id",Guid.NewGuid().ToString()},{"owner","1"}};
                ShellPolicy.Message(appOrigin,appOrigin,Json().Serialize(listReq));
            }
            foreach(string blockedPath in new[]{"/login","/public/report","/share/x"}){
                string badOrigin=ShellPolicy.Origin+blockedPath;
                try{ShellPolicy.Message(badOrigin,badOrigin,Json().Serialize(d));return 1;}catch{}
            }
            var loginOnProducts=new Dictionary<string,object>{{"channel","xuti-desktop"},{"action","engine-login"},{"id",Guid.NewGuid().ToString()},{"owner","1"},{"profile",Guid.NewGuid().ToString()}};
            try{ShellPolicy.Message(ShellPolicy.Origin+"/products",ShellPolicy.Origin+"/products",Json().Serialize(loginOnProducts));return 1;}catch{}
            foreach(string key in new[]{"owner","profile","args"}){
                var bad=new Dictionary<string,object>(d);bad[key]="../x";
                try{ShellPolicy.Message(origin,origin,Json().Serialize(bad));return 1;}catch{}
            }
            if(!SessionTests(a,b)||!QuotaTests(a,b)||!ModelTests(a,b))return 1;
            using(var req=Request("abc","owner",HttpMethod.Get))
                if(req.Headers.GetValues("Cookie").Single()!="session=abc")return 1;
            d["previous"]="";d["question"]="你好";
            ShellPolicy.Message(origin,origin,Json().Serialize(d));
            var advanced=new Dictionary<string,object>(d){{"effort","high"},{"format","json"},{"search","off"},{"images",""},{"material","inventory"}};
            ShellPolicy.Message(origin,origin,Json().Serialize(advanced));
            var delegated=new Dictionary<string,object>(advanced);
            string first=Guid.NewGuid().ToString(),second=Guid.NewGuid().ToString();
            delegated["agentJob"]=first;delegated["format"]="text";
            ShellPolicy.Message(origin,origin,Json().Serialize(delegated));
            delegated["agentJob"]="../invalid";
            try{ShellPolicy.Message(origin,origin,Json().Serialize(delegated));return 1;}catch{}
            using(var one=new CancellationTokenSource())using(var two=new CancellationTokenSource()){
                lock(Sync){
                    if(!ReserveAgent(a,Codex,first,one)||ReserveAgent(a,Codex,first,two)||
                       !ReserveAgent(a,Codex,second,two)||ReserveAgent(b,Codex,first,two)||
                       !ReserveAgent(b,Google,first,two))return 1;
                    CancelAgent(a,first);
                    if(!one.IsCancellationRequested||two.IsCancellationRequested)return 1;
                    agents.Clear();
                    if(!ReserveAgent(a,Codex,first,two))return 1;
                    agents.Clear();
                }
            }
            var agy=ChatInfo(Google,b,advanced);
            if(!agy.Arguments.Contains("--effort high --json-schema")||!File.Exists(Path.Combine(b,"response-schema.json")))return 1;
            // 验证 Antigravity 联网权限隔离（allow read_url, deny command/read_file/write_file/mcp）
            var agySearchReq=new Dictionary<string,object>(advanced);
            agySearchReq["search"]="live"; agySearchReq["images"]=""; agySearchReq["format"]="text";
            string searchVisionDir; string[] searchVisionFiles;
            var agySearchInfo=ChatInfo(Google,b,agySearchReq,out searchVisionDir,out searchVisionFiles);
            string searchSettingsPath=Path.Combine(b,"permissions-search.json");
            if(searchVisionDir!=""||searchVisionFiles.Length!=0||!agySearchInfo.Arguments.Contains("--mode auto")||!agySearchInfo.Arguments.Contains("permissions-search.json")||!File.Exists(searchSettingsPath))return 1;
            string searchSettingsJson=File.ReadAllText(searchSettingsPath);
            if(!searchSettingsJson.Contains("\"read_url(*)\"")||!searchSettingsJson.Contains("\"read_file(*)\"")||!searchSettingsJson.Contains("\"command(*)\""))return 1;
            var searchSettingsObj=D(Json().DeserializeObject(searchSettingsJson));
            var searchPerms=Sub(searchSettingsObj,"permissions");
            if(!((object[])searchPerms["allow"]).Contains("read_url(*)")||!((object[])searchPerms["deny"]).Contains("read_file(*)")||!((object[])searchPerms["deny"]).Contains("command(*)"))return 1;
            // 验证 Antigravity 带图识图隔离目录与权限（allow read_file(visionDir), 绝不 deny read_file(*)）
            byte[] tinyJpeg=new byte[]{0xFF,0xD8,0xFF,0xE0,0x00,0x10,0x4A,0x46,0x49,0x46,0x00,0x01,0xFF,0xD9};
            string tinyJpegB64=Convert.ToBase64String(tinyJpeg);
            var agyVisionReq=new Dictionary<string,object>(advanced);
            agyVisionReq["search"]="live"; agyVisionReq["images"]=tinyJpegB64; agyVisionReq["format"]="text";
            ShellPolicy.Message(origin,origin,Json().Serialize(agyVisionReq));
            string vDir=""; string[] vFiles=new string[0];
            try{
                var agyVisionInfo=ChatInfo(Google,b,agyVisionReq,out vDir,out vFiles);
                if(vDir==""||!Directory.Exists(vDir)||vFiles.Length!=1||!File.Exists(Path.Combine(vDir,vFiles[0])))return 1;
                if(agyVisionInfo.WorkingDirectory!=vDir||!agyVisionInfo.Arguments.Contains("--mode auto"))return 1;
                string vSettingsPath=Path.Combine(vDir,"settings.json");
                if(!File.Exists(vSettingsPath)||!agyVisionInfo.Arguments.Contains(vSettingsPath))return 1;
                var vSettingsObj=D(Json().DeserializeObject(File.ReadAllText(vSettingsPath)));
                if(!Equals(vSettingsObj["allowNonWorkspaceAccess"],false))return 1;
                var vPerms=Sub(vSettingsObj,"permissions");
                var vAllow=(object[])vPerms["allow"];
                var vDeny=(object[])vPerms["deny"];
                string expectedAllow="read_file("+vDir.Replace('\\','/')+")";
                if(!vAllow.Contains(expectedAllow)||!vAllow.Contains("read_url(*)"))return 1;
                if(vDeny.Contains("read_file(*)")||!vDeny.Contains("command(*)")||!vDeny.Contains("write_file(*)")||!vDeny.Contains("mcp(*)"))return 1;
            }finally{
                if(vDir!=""&&Directory.Exists(vDir))Directory.Delete(vDir,true);
            }
            // 验证 Antigravity 带图不联网时 read_url(*) 被 deny
            var agyVisionNoSearchReq=new Dictionary<string,object>(advanced);
            agyVisionNoSearchReq["search"]="off"; agyVisionNoSearchReq["images"]=tinyJpegB64; agyVisionNoSearchReq["format"]="text";
            string vDir2=""; string[] vFiles2=new string[0];
            try{
                ChatInfo(Google,b,agyVisionNoSearchReq,out vDir2,out vFiles2);
                var vSettingsObj2=D(Json().DeserializeObject(File.ReadAllText(Path.Combine(vDir2,"settings.json"))));
                var vPerms2=Sub(vSettingsObj2,"permissions");
                if(!((object[])vPerms2["deny"]).Contains("read_url(*)")||((object[])vPerms2["deny"]).Contains("read_file(*)"))return 1;
            }finally{
                if(vDir2!=""&&Directory.Exists(vDir2))Directory.Delete(vDir2,true);
            }
            foreach(var k in new[]{"format","effort","images","search"}){
                var bad=new Dictionary<string,object>(advanced);bad[k]="--arbitrary";
                try{ShellPolicy.Message(origin,origin,Json().Serialize(bad));return 1;}catch{}
            }
            d["previous"]="../invalid";
            try{ShellPolicy.Message(origin,origin,Json().Serialize(d));return 1;}catch{}
            string exe=Path.Combine(root,"fake.exe");
            File.WriteAllText(exe,"verified");
            using(var original=OpenBinary(exe))using(var again=OpenBinary(exe)){
                if(!SameFile(original,again))return 1;
                try{File.WriteAllText(exe,"changed");return 1;}catch(IOException){}
            }
            File.Delete(exe);
            File.WriteAllText(exe+".partial","partial");
            try{Install(Google,exe,f=>File.WriteAllText(f,"tamper"));return 1;}catch(InvalidDataException){}
            if(File.Exists(exe)||File.Exists(exe+".partial"))return 1;
            if(HasValidSignedInCache(Codex,a,1000))return 1;
            MarkSignedInCache(Codex,a,1000);
            if(!HasValidSignedInCache(Codex,a,2000)||HasValidSignedInCache(Codex,a,91001))return 1;
            ClearSignedInCache(a);
            if(HasValidSignedInCache(Codex,a,2000))return 1;
            // 验证本机直连路由快照校验、启用与登出清空
            var routeReq=new Dictionary<string,object>{
                {"channel","xuti-desktop"},{"action","engine-local-route"},{"id",Guid.NewGuid().ToString()},{"owner","1"},
                {"enabled","true"},{"routes",Json().Serialize(new[]{new{profile=Guid.NewGuid().ToString(),engine=Codex,model="gpt-6.3-astra",effort="low"}})}
            };
            ShellPolicy.Message(origin,origin,Json().Serialize(routeReq));
            ApplyLocalRouteMessage(routeReq);
            if(!IsolatedWindows.Child&&!IsolatedWindows.Guest&&!HasReadyLocalVisionRoute())return 1;
            ClearLocalRouteSnapshot();
            if(HasReadyLocalVisionRoute())return 1;
            Console.WriteLine("Subscription profiles, input validation, receipts and interrupted install passed.");
            return 0;
        }finally{if(Directory.Exists(root))Directory.Delete(root,true);}
    }
}
}
