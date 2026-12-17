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
static class SubscriptionEngines {
    const string Codex="codex", Google="antigravity";
    const string PackageHash="f46df8a75169eb560dc97aad9d1d70dd25a485a92327d876e22920607ea4f440";
    const string CodexHash="6eec5fe53d543a96e588e4c21810824b31154770dea9dac1ad2c1d9c8a177c42";
    const string GoogleHash="46ee993d922181586014b1a216a3463fd7fab42e6d13403bd3a6211472284ba4ecf61bb6c7d26aa3fa1c5f885a2fcfb1e5c27e6886800a86a5ca782d3881d130";
    const string CodexUrl="https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-win32-x64.tgz";
    const string GoogleUrl="https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-6289397793030144/windows-x64/cli_windows_x64.exe";
    static readonly string Root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Xuti","SubscriptionEngines");
    static readonly object Sync=new object();
    static readonly string[] Engines={Codex,Google};
    static readonly Dictionary<string,string> states=new Dictionary<string,string>();
    static readonly Dictionary<string,CancellationTokenSource> jobs=new Dictionary<string,CancellationTokenSource>();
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
        using(var stream=File.OpenRead(file))
        using(HashAlgorithm hash=expected.Length==128?(HashAlgorithm)SHA512.Create():SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==expected;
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
    static void Install(string engine,string path,Action<string> fetch) {
        string digest=engine==Codex?CodexHash:GoogleHash;
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        string temp=path+".partial", package=path+".tgz";
        try {
            if(Verified(path,digest))return;
            if(engine==Codex){fetch(package);Extract(package,temp);}
            else fetch(temp);
            if(!Verified(temp,digest))throw new InvalidDataException();
            if(File.Exists(path))File.Replace(temp,path,null);
            else File.Move(temp,path);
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
                try{Install(engine,Binary(engine),file=>Download(engine,file));}
                catch{state="安装失败";}
                lock(Sync)states[engine]=state;
            });
        }
    }
    static string State(string engine){lock(Sync){string s;return states.TryGetValue(engine,out s)?s:"待检查";}}
    public static void StopAll(){lock(Sync)foreach(var job in jobs.Values)job.Cancel();}
    static bool Identifier(string s){Guid id;return Guid.TryParseExact(s,"D",out id) && s==id.ToString();}
    static string OwnerRoot(string owner){
        if(!Regex.IsMatch(owner,@"\A[1-9][0-9]{0,19}\z"))throw Error("请重新登录小序。");
        return Path.Combine(Root,"profiles",owner);
    }
    public static void Validate(Dictionary<string,object> d,string action,string source,string current) {
        var fields=new List<string>{"channel","id","action","owner"};
        string path=new Uri(source).AbsolutePath;
        if((path!="/my-workspace"&&path!="/settings/ai")||new Uri(current).AbsolutePath!=path||!Identifier(S(d,"id")))throw Error("请在工作台打开订阅账号。");
        OwnerRoot(S(d,"owner"));
        switch(action){
            case "engine-list":case "engine-retry":break;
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
                if(path!="/my-workspace"||String.IsNullOrWhiteSpace(S(d,"prompt"))||S(d,"prompt").Length>16000||S(d,"prompt").Contains("\0"))throw Error("仅支持工作台内最多 16000 字的文字对话。");
                fields.Add("prompt");
                goto case "engine-login";
            case "engine-login":case "engine-check":case "engine-logout":case "engine-remove":case "engine-stop":
                if(!Identifier(S(d,"profile")))throw Error("账号无效");
                fields.Add("profile");break;
            default:throw Error("不支持的操作");
        }
        if(d.Count!=fields.Count||d.Any(pair=>!fields.Contains(pair.Key)||!(pair.Value is string)))throw Error("请求字段无效");
    }

    const string Endpoint=ShellPolicy.Origin+"/api/v1/my-workspace/assistant/subscriptions/";
    static HttpClient Client(string cookie){
        var handler=new HttpClientHandler{AllowAutoRedirect=false};
        handler.CookieContainer.Add(new Uri(Endpoint),new Cookie("session",cookie,"/"));
        return new HttpClient(handler){Timeout=TimeSpan.FromSeconds(20)};
    }
    public static async Task<object> Execute(Dictionary<string,object> d,string cookie,Func<bool> current) {
        string action=S(d,"action"), owner=S(d,"owner"), profile=S(d,"profile");
        bool chat=action=="engine-chat";
        string dir=OwnerRoot(owner), home=Path.Combine(dir,profile);
        using(var client=Client(cookie)){
            if(action=="engine-stop"){
                lock(Sync){CancellationTokenSource stop;if(jobs.TryGetValue(home,out stop))stop.Cancel();}
                return new{ok=true};
            }
            var identity=await client.GetAsync(Endpoint+"owner"+(chat?"?run=1":""));
            if(!identity.IsSuccessStatusCode)throw Error("请检查登录、助理权限和使用限额。");
            var actor=Sub(D(Json().DeserializeObject(await identity.Content.ReadAsStringAsync())),"data");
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
            var cancel=new CancellationTokenSource();
            lock(Sync){
                if(jobs.ContainsKey(home))throw Error("这个账号有正在进行的操作。");
                jobs.Add(home,cancel);
            }
            try {
                if(action=="engine-rename"){File.WriteAllText(Path.Combine(home,"label"),S(d,"label").Trim());return new{ok=true};}
                if(action=="engine-remove"){
                    if(Read(home,"status")!="已退出"&&File.Exists(Path.Combine(home,"bound")))throw Error("请先退出官方账号。");
                    Directory.Delete(home,true);return new{ok=true};
                }
                if(State(engine)!="就绪")throw Error("请等待环境就绪，安装失败时可重试。");
                var reply=await Task.Run(()=>Run(engine,home,action,S(d,"prompt"),cancel.Token));
                bool recorded=true;
                if(chat&&reply.started){
                    try{
                        client.DefaultRequestHeaders.Add("X-CSRF-Token",S(actor,"csrf"));
                        client.DefaultRequestHeaders.Add("Origin",ShellPolicy.Origin);
                        var body=Json().Serialize(new{run=S(d,"id"),engine,success=reply.ok,input=reply.input,output=reply.output,total=reply.total,cached=reply.cached});
                        using(var result=await client.PostAsync(Endpoint+"usage",new StringContent(body,Utf8,"application/json")))recorded=result.IsSuccessStatusCode;
                    }catch{recorded=false;}
                }
                if(!current())throw Error("工作台已关闭");
                return new{success=reply.ok,text=reply.text,recorded,reply.input,reply.output,reply.total};
            } finally {lock(Sync)jobs.Remove(home);cancel.Dispose();}
        }
    }
    static string Read(string home,string key){
        string path=Path.Combine(home,key);
        return File.Exists(path)?File.ReadAllText(path):"";
    }
    static object Snapshot(string dir){
        lock(Sync){
            return new{
                runtimes=Engines.Select(e=>new{engine=e,state=State(e),version=Version(e)}).ToArray(),
                accounts=Directory.GetDirectories(dir).Where(p=>Identifier(Path.GetFileName(p))&&Engines.Contains(Read(p,"engine"))).Select(p=>new{
                    profile=Path.GetFileName(p),engine=Read(p,"engine"),label=Read(p,"label"),status=Read(p,"status"),busy=jobs.ContainsKey(p)
                }).ToArray()
            };
        }
    }
    class Result{
        public bool ok,started;
        public string text="";
        public int? input,output,total,cached;
    }
    static int? Tokens(Dictionary<string,object> d,string name){
        object v;if(!d.TryGetValue(name,out v)||!(v is int)||(int)v<0)return null;
        return (int)v;
    }
    static void Parse(Result r,string engine,string output){
        foreach(string line in output.Split('\n')){
            if(!line.TrimStart().StartsWith("{"))continue;
            Dictionary<string,object> item;
            try{item=D(Json().DeserializeObject(line));}catch{continue;}
            Dictionary<string,object> usage;
            if(engine==Codex){
                string kind=S(item,"type");
                if(kind=="item.completed"&&S(Sub(item,"item"),"type")=="agent_message")r.text=S(Sub(item,"item"),"text");
                if(kind!="turn.completed")continue;
                usage=Sub(item,"usage");r.ok=true;
            }else{
                if(S(item,"event")!="result")continue;
                var result=Sub(item,"result");r.text=S(result,"response");
                r.ok=S(result,"status")=="SUCCESS";usage=Sub(result,"usage");
            }
            r.input=Tokens(usage,"input_tokens");r.output=Tokens(usage,"output_tokens");
            r.cached=Tokens(usage,engine==Codex?"cached_input_tokens":"cache_read_tokens");
            r.total=Tokens(usage,"total_tokens")??(engine==Codex?r.input+r.output:null);
        }
        r.ok=r.ok&&!String.IsNullOrWhiteSpace(r.text)&&r.text.Length<=128000;
    }

    static ProcessStartInfo StartInfo(string engine,string home,string op){
        bool codex=engine==Codex, interactive=op=="login";
        string data=Path.Combine(home,"data"), work=Path.Combine(home,"chat");
        Directory.CreateDirectory(data);Directory.CreateDirectory(work);
        var p=new ProcessStartInfo(Binary(engine)){
            WorkingDirectory=work,UseShellExecute=false,CreateNoWindow=!interactive,
            RedirectStandardInput=!interactive,RedirectStandardOutput=!interactive,RedirectStandardError=!interactive
        };
        if(!interactive){p.StandardOutputEncoding=Utf8;p.StandardErrorEncoding=Utf8;}
        foreach(string k in p.EnvironmentVariables.Keys.Cast<string>().ToArray())
            if(Regex.IsMatch(k,"^(AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_|CLOUDSDK_|OPENAI_|CODEX_|CHATGPT_|AZURE_OPENAI_|GITHUB_TOKEN|GH_TOKEN|NODE_OPTIONS)",RegexOptions.IgnoreCase))p.EnvironmentVariables.Remove(k);
        if(codex){
            p.EnvironmentVariables["CODEX_HOME"]=data;
            File.WriteAllText(Path.Combine(data,"config.toml"),"cli_auth_credentials_store = \"file\"\nforced_login_method = \"chatgpt\"\nweb_search = \"disabled\"\n",Utf8);
            p.Arguments=op=="status"?"login status":op=="chat"?
                "exec --json --sandbox read-only --disable shell_tool --disable unified_exec --skip-git-repo-check --ephemeral -":op;
        }else{
            p.EnvironmentVariables["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"]="true";
            p.EnvironmentVariables["AGY_CLI_DISABLE_AUTO_UPDATE"]="true";
            string settings=Path.Combine(home,"permissions.json");
            File.WriteAllText(settings,Json().Serialize(new{permissions=new{deny=new[]{"command(*)","read_file(*)","write_file(*)","mcp(*)","read_url(*)","execute_url(*)","download_url(*)"}}}),Utf8);
            p.Arguments="--gemini_dir \""+data+"\" "+(op=="status"?"login --status":op=="chat"?
                "--settings \""+settings+"\" --disable-slash-commands --no-server --mode plan --input-format stream-json --output-format stream-json":op);
        }
        return p;
    }
    static int Invoke(ProcessStartInfo info,string input,CancellationToken token,out string output){
        output="";
        token.ThrowIfCancellationRequested();
        using(var process=new Process{StartInfo=info}){
            process.Start();
            using(token.Register(()=>{try{if(!process.HasExited)process.Kill();}catch{}})){
                if(!info.RedirectStandardOutput){process.WaitForExit();return process.ExitCode;}
                var stdout=process.StandardOutput.ReadToEndAsync();
                var stderr=process.StandardError.ReadToEndAsync();
                try{
                    if(input!=null){
                        byte[] bytes=Utf8.GetBytes(input+"\n");
                        process.StandardInput.BaseStream.Write(bytes,0,bytes.Length);
                    }
                    process.StandardInput.Close();
                }catch(IOException){}
                process.WaitForExit();
                if(!Task.WaitAll(new Task[]{stdout,stderr},5000))throw Error("引擎未正常退出，请重新检测。");
                output=stdout.Result+(input==null?"\n"+stderr.Result:"");
                token.ThrowIfCancellationRequested();
                return process.ExitCode;
            }
        }
    }
    static bool SignedIn(string engine,string home,CancellationToken token){
        string status;
        int code=Invoke(StartInfo(engine,home,"status"),null,token,out status);
        if(code==1&&Regex.IsMatch(status,"not (signed|logged) in",RegexOptions.IgnoreCase))return false;
        if(code!=0||Regex.IsMatch(status,@"api[ _-]?key|pay.as.you.go|application default credentials",RegexOptions.IgnoreCase)||
            (engine==Codex&&!status.Contains("Logged in using ChatGPT")))throw Error("无法确认订阅登录，请检查官方账号。");
        return true;
    }
    static Result Run(string engine,string home,string action,string prompt,CancellationToken token){
        var r=new Result();
        using(var timer=CancellationTokenSource.CreateLinkedTokenSource(token)){
            timer.CancelAfter(TimeSpan.FromMinutes(action=="engine-check"?1:10));
            try{
                var ct=timer.Token;
                if(!Verified(Binary(engine),engine==Codex?CodexHash:GoogleHash)){
                    lock(Sync)states[engine]="安装失败";
                    throw Error("引擎校验失败，请修复后重试。");
                }
                string status=Path.Combine(home,"status"), unused;
                bool signed=SignedIn(engine,home,ct);
                if(signed&&!File.Exists(Path.Combine(home,"bound")))throw Error("检测到未绑定的已有登录，已阻止使用。请重新添加独立账号。");
                if(action=="engine-login"&&!signed){
                    File.WriteAllText(Path.Combine(home,"bound"),"1");
                    Invoke(StartInfo(engine,home,"login"),null,ct,out unused);
                    signed=SignedIn(engine,home,ct);
                }
                if(action=="engine-logout"&&signed){
                    Invoke(StartInfo(engine,home,"logout"),null,ct,out unused);
                    signed=SignedIn(engine,home,ct);
                }
                if(!signed)File.WriteAllText(status,"已退出");
                else if(Read(home,"status")!="对话已验证")File.WriteAllText(status,"已登录");
                if(action!="engine-chat"){
                    r.ok=action=="engine-logout"?!signed:signed;
                    r.text=signed?"已登录":action=="engine-logout"?"已退出":"未登录，请完成官方授权。";
                    if(!r.ok&&signed)r.text="退出失败，请重试。";
                    return r;
                }
                if(!signed)throw Error("当前账号需要重新登录。");
                string output;
                var info=StartInfo(engine,home,"chat");
                string input=engine==Codex?prompt:Json().Serialize(new{@event="user",message=new{content=prompt}});
                r.started=true;
                int exit=Invoke(info,input,ct,out output);
                Parse(r,engine,output);
                r.ok=r.ok&&exit==0;
                if(!r.ok)r.text="未收到完整回复。请检查登录、网络和官方额度。未切换其他账号或 API。";
                File.WriteAllText(status,r.ok?"对话已验证":"上次对话失败");
            }catch(InvalidOperationException e){r.ok=false;r.text=e.Message;}
            catch{r.ok=false;r.text="引擎未能完成操作，请检查网络并重新检测。";}
            if(timer.IsCancellationRequested){r.ok=false;r.text=token.IsCancellationRequested?"操作已停止":"等待超时，请重试。";}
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
            foreach(string key in new[]{"owner","profile","args"}){
                var bad=new Dictionary<string,object>(d);bad[key]="../x";
                try{ShellPolicy.Message(origin,origin,Json().Serialize(bad));return 1;}catch{}
            }
            var r=new Result();Parse(r,Codex,"{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"你好\"}}\n{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":3,\"output_tokens\":4}}");
            if(!r.ok||r.text!="你好"||r.total!=7)return 1;
            r=new Result();Parse(r,Google,"{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"ok\"}}");
            if(!r.ok||r.total!=null)return 1;
            string exe=Path.Combine(root,"fake.exe");
            File.WriteAllText(exe+".partial","partial");
            try{Install(Google,exe,f=>File.WriteAllText(f,"tamper"));return 1;}catch(InvalidDataException){}
            if(File.Exists(exe)||File.Exists(exe+".partial"))return 1;
            Console.WriteLine("Subscription profiles, input validation, receipts and interrupted install passed.");
            return 0;
        }finally{if(Directory.Exists(root))Directory.Delete(root,true);}
    }
}
}
