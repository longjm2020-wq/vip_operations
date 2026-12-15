// Only the signed-in Windows user, this installation and the active WTS child may exchange setup messages.
// The bridge never carries a login, device token, grant, command line, program path or Windows session ID.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

namespace XutiDesktop {
static class ChildWorker {
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint process);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint process);

    static readonly int Here=Process.GetCurrentProcess().SessionId;
    static string PipeName(int child){return "Xuti.Child.Setup."+WindowsIdentity.GetCurrent().User.Value+"."+child;}
    static bool SameClient(PipeStream pipe,int expected,bool server){
        uint pid;
        if(!(server?GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid):GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid)))return false;
        using(var process=Process.GetProcessById((int)pid)){
            int session=process.SessionId;
            return session>0 && session!=Here && (expected==0||session==expected) &&
                String.Equals(process.MainModule.FileName,Application.ExecutablePath,StringComparison.OrdinalIgnoreCase);
        }
    }
    public static void Validate(Dictionary<string,object> data,string action){
        Guid id;
        bool pair=action=="workspace-child-pair", specific=action=="workspace-child-allow" || action=="workspace-child-check";
        if(!pair && !specific && action!="workspace-child-start")throw Invalid();
        if(data.Keys.Any(k=>!new[]{"channel","action","id","run","host"}.Contains(k) && !(pair&&k=="code") && !(specific&&k=="deviceId")) ||
            !Guid.TryParseExact(AssistantForm.S(data,"host"),"D",out id) ||
            (specific&&!Guid.TryParseExact(AssistantForm.S(data,"deviceId"),"D",out id)) ||
            (pair&&!Regex.IsMatch(AssistantForm.S(data,"code"),@"\A[a-f0-9]{32}\z")))throw Invalid();
    }
    static InvalidOperationException Invalid(){return new InvalidOperationException("独立桌面请求无效，请重新连接。");}
    static async Task<string> ReadLine(Stream pipe){
        var buffer=new byte[1];
        var text=new StringBuilder();
        while(text.Length<=80 && await pipe.ReadAsync(buffer,0,1)==1){
            if(buffer[0]==10)return text.ToString();
            if(buffer[0]<32 || buffer[0]>126)throw Invalid();
            text.Append((char)buffer[0]);
        }
        throw Invalid();
    }
    static Task Send(Stream pipe,string value){
        var bytes=Encoding.ASCII.GetBytes(value+"\n");
        return pipe.WriteAsync(bytes,0,bytes.Length);
    }
    static async Task<string> Handle(AssistantForm form,string command){
        if(!IsolatedWindows.Child || !IsolatedWindows.Alive || !form.EngineReady)return "not-ready";
        if(command=="status"){
            await form.RefreshStatus();
        }else if(Regex.IsMatch(command,@"\Apair [0-9a-f]{32}\z")){
            if(form.Connected)return "changed";
            await form.PairCode(command.Substring(5));
        }else{
            Guid id;
            if(command.Length!=42 || !Guid.TryParseExact(command.Substring(6),"D",out id) || command.Substring(6)!=form.DeviceId)return "changed";
            if(command.StartsWith("allow ",StringComparison.Ordinal)){
                await form.RequestAuthorization(command.Substring(6));
                if(!form.Authorized)return "declined";
            }else if(command.StartsWith("check ",StringComparison.Ordinal)){
                await form.RefreshStatus();
                form.AcceptChild(command.Substring(6));
            }
            else return "changed";
        }
        if(!IsolatedWindows.Alive || !form.EngineReady)return "not-ready";
        return !form.Connected?"unpaired":(form.Authorized?"ready ":"paired ")+form.DeviceId;
    }
    // One client at a time. Keep the native approval dialog on the child UI thread.
    public static async Task Listen(AssistantForm form){
        var acl=new PipeSecurity();
        acl.SetAccessRuleProtection(true,false);
        acl.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
        while(!form.IsDisposed && IsolatedWindows.Alive){
            try{
                using(var pipe=new NamedPipeServerStream(PipeName(Here),PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,512,512,acl)){
                    await pipe.WaitForConnectionAsync();
                    using(var cancel=new CancellationTokenSource(120000))
                    using(cancel.Token.Register(()=>pipe.Dispose())){
                        if(!SameClient(pipe,0,false))continue;
                        var command=await ReadLine(pipe);
                        string result;
                        try{result=await Handle(form,command);}
                        catch{result="failed";}
                        await Send(pipe,result);
                        // Wait for acknowledgement before tearing down the pipe.
                        await ReadLine(pipe);
                    }
                }
            }catch(Exception){}
            if(!form.IsDisposed)await Task.Delay(100);
        }
    }
    public static async Task<string> Contact(int child,string command,CancellationToken lifetime){
        using(var pipe=new NamedPipeClientStream(".",PipeName(child),PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Identification))
        using(var cancel=CancellationTokenSource.CreateLinkedTokenSource(lifetime)){
            cancel.CancelAfter(command.StartsWith("allow ")?110000:20000);
            using(cancel.Token.Register(()=>pipe.Dispose())){
                await Task.Run(()=>pipe.Connect(250));
                if(!SameClient(pipe,child,true) || child!=IsolatedWindows.ChildId())throw Invalid();
                await Send(pipe,command);
                var response=await ReadLine(pipe);
                await Send(pipe,"ok");
                return response;
            }
        }
    }

    // Windows supports targeting an interactive session with RunEx. No triggers,
    // passwords, highest privileges or startup entries, and no caller-supplied arguments.
    public static void Launch(int child,CancellationToken stop){
        if(child<=0 || Here==child || IsolatedWindows.Child || IsolatedWindows.Guest || IsolatedWindows.ChildId()!=child)throw Invalid();
        string name="Xuti-Child-"+Guid.NewGuid().ToString("N");
        dynamic scheduler=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service",true));
        scheduler.Connect();
        dynamic folder=scheduler.GetFolder("\\");
        dynamic def=scheduler.NewTask(0);
        var user=WindowsIdentity.GetCurrent().Name;
        def.RegistrationInfo.Description="小序 · 仅此次连接，在本机 Windows 子会话启动接单窗口";
        def.Principal.UserId=user;
        def.Principal.LogonType=3; // interactive token
        def.Principal.RunLevel=0;
        def.Settings.AllowDemandStart=true;
        def.Settings.DisallowStartIfOnBatteries=false;
        def.Settings.StopIfGoingOnBatteries=false;
        def.Settings.ExecutionTimeLimit="PT0S";
        dynamic exe=def.Actions.Create(0);
        exe.Path=Application.ExecutablePath;
        exe.Arguments="--child-worker";
        exe.WorkingDirectory=Application.StartupPath;
        stop.ThrowIfCancellationRequested();
        dynamic task=folder.RegisterTaskDefinition(name,def,2,user,null,3,null);
        try{
            if(IsolatedWindows.ChildId()!=child)throw Invalid();
            stop.ThrowIfCancellationRequested();
            dynamic running=task.RunEx(null,4,child,user);
            for(int i=0;i<80 && !stop.IsCancellationRequested;i++){
                if(HasWorker(child))return;
                Thread.Sleep(125);
            }
        }finally{folder.DeleteTask(name,0);}
    }
    public static bool HasWorker(int target){
        bool found=false;
        foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Application.ExecutablePath)))using(p){
            try{if(p.SessionId==target && String.Equals(p.MainModule.FileName,Application.ExecutablePath,StringComparison.OrdinalIgnoreCase))found=true;}
            catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
        }
        return found;
    }
    public static void SelfTest(){
        string host=Guid.NewGuid().ToString(),id=Guid.NewGuid().ToString();
        var data=new Dictionary<string,object>{{"host",host}};
        Validate(data,"workspace-child-start");
        data["deviceId"]=id;
        Validate(data,"workspace-child-allow");
        Validate(data,"workspace-child-check");
        foreach(string bad in new[]{"workspace-child-pair","workspace-child-start","workspace-child-exec"}){
            try{Validate(data,bad);throw new Exception("Unsafe child operation accepted");}catch(InvalidOperationException){}
        }
        data.Remove("deviceId");data["code"]=new string('a',32);
        Validate(data,"workspace-child-pair");
        foreach(var key in new[]{"path","command","session","token"}){
            data[key]="invalid";
            try{Validate(data,"workspace-child-pair");throw new Exception("Unexpected child parameters");}catch(InvalidOperationException){}
            data.Remove(key);
        }
        try{Launch(Here,CancellationToken.None);throw new Exception("Parent launch allowed");}catch(InvalidOperationException){}
        Console.WriteLine("Child setup: fixed actions, strict fields and main session rejection passed.");
    }
}

sealed class ChildWorkspace : Form {
    readonly ChildDisplay display=new ChildDisplay();
    readonly CheckBox viewOnly=new CheckBox{Dock=DockStyle.Top,Height=34,Text="仅查看，不向 AI 桌面转发键鼠",Checked=true};
    readonly Label hint=new Label{Dock=DockStyle.Top,Height=34,Padding=new Padding(8,6,0,0)};
    readonly CancellationTokenSource lifetime=new CancellationTokenSource();
    readonly System.Windows.Forms.Timer monitor=new System.Windows.Forms.Timer{Interval=600};
    readonly Func<bool> authorized;
    EventWaitHandle link;
    int child;
    bool busy;
    string run="",paired="";
    DateTime deadline;
    public ChildWorkspace(Func<bool> authorized){
        this.authorized=authorized;
        Text="小序 · AI 桌面";Font=new Font("Microsoft YaHei UI",10);
        ClientSize=new Size(1280,868);AutoScroll=true;
        Controls.Add(display);Controls.Add(viewOnly);Controls.Add(hint);
        viewOnly.CheckedChanged+=(s,e)=>display.Enabled=!viewOnly.Checked;
        monitor.Tick+=(s,e)=>{
            if(!authorized() || (link!=null&&!Connected()))Close();
        };
    }
    protected override bool ShowWithoutActivation {get{return true;}}
    bool Connected(){
        return !IsDisposed && !lifetime.IsCancellationRequested && child>0 && child==IsolatedWindows.ChildId() && display.Connected;
    }
    protected override void OnFormClosing(FormClosingEventArgs e){
        monitor.Stop();
        lifetime.Cancel();
        if(link!=null){link.Reset();link.Dispose();link=null;}
        display.End();
        base.OnFormClosing(e);
    }
    protected override void Dispose(bool disposing){
        if(disposing){monitor.Dispose();lifetime.Dispose();}
        base.Dispose(disposing);
    }
    static InvalidOperationException Changed(){
        return new InvalidOperationException("AI 桌面连接已变化，未向主桌面派单。请重新连接。");
    }
    async Task StartSession(){
        if(link!=null && Connected())return;
        if(Visible)throw Changed();
        hint.Text="正在连接 AI 桌面…";
        try{
            Show();display.Enabled=false;
            try{display.ConnectLocal();}
            catch(Exception ex){
                throw new InvalidOperationException("AI 桌面未能建立本地子会话连接（0x"+unchecked((uint)ex.HResult).ToString("X8")+"）。请确认系统远程桌面服务运行正常后重试。");
            }
            var until=DateTime.UtcNow.AddSeconds(32);
            while(DateTime.UtcNow<until){
                if(IsDisposed || !authorized())throw Changed();
                child=IsolatedWindows.ChildId();
                if(child>0 && display.Connected)break;
                await Task.Delay(300);
            }
            if(!Connected())throw new InvalidOperationException("AI 桌面未能连接。请重试，仍无法连接时请联系管理员检查远程桌面设置。");
            link=IsolatedWindows.ParentLink(child);
            link.Set();monitor.Start();
            display.Enabled=!viewOnly.Checked;
        }catch{
            if(!IsDisposed)Close();
            throw;
        }
    }
    bool manualStartup;
    async Task<string> StartWorker(){
        await StartSession();
        hint.Text="AI 桌面已连接，正在准备工作环境…";
        var token=lifetime.Token;
        bool attempted=false;
        var until=DateTime.UtcNow.AddSeconds(24);
        while(Connected() && DateTime.UtcNow<until){
            try{return await ChildWorker.Contact(child,"status",token);}
            catch(TimeoutException){}
            if(!attempted && !ChildWorker.HasWorker(child)){
                attempted=true;
                try{await Task.Run(()=>ChildWorker.Launch(child,token));}
                catch(Exception){if(!Connected())throw Changed();break;}
            }
            await Task.Delay(300,token);
        }
        if(!Connected())throw Changed();
        manualStartup=true;
        throw new InvalidOperationException("AI 桌面未能自动启动小序。请重新连接，仍无法启动时请查看帮助中的手动启动步骤。");
    }
    public async Task<object> Execute(string action,Dictionary<string,object> data){
        if(busy)throw new InvalidOperationException("正在连接 AI 桌面，请稍候。");
        if(!authorized() || IsolatedWindows.Child || IsolatedWindows.Guest)throw Changed();
        busy=true;manualStartup=false;
        try{
            string ticket=AssistantForm.S(data,"run"),device=AssistantForm.S(data,"deviceId");
            string response;
            if(action=="workspace-child-start"){
                run=ticket;paired="";deadline=DateTime.UtcNow.AddMinutes(3);
                response=await StartWorker();
            }else{
                if(ticket!=run || !Connected() || DateTime.UtcNow>deadline)throw Changed();
                string message;
                if(action=="workspace-child-pair" && paired==""){
                    hint.Text="正在连接你的工作台…";
                    message="pair "+AssistantForm.S(data,"code");
                }else if(action=="workspace-child-allow" && paired==device && device!=""){
                    viewOnly.Checked=false;Activate();
                    hint.Text="请在下方核对账号并确认 AI 桌面的操作授权。";
                    message="allow "+device;
                }else if(action=="workspace-child-check" && paired==device && device!=""){
                    message="check "+device;
                }else throw Changed();
                response=await ChildWorker.Contact(child,message,lifetime.Token);
            }
            if(!Connected() || !authorized())throw Changed();
            if(response=="declined")throw new InvalidOperationException("未授权 AI 桌面，任务未提交。");
            if(response=="failed")throw new InvalidOperationException("AI 桌面暂时无法连接工作台，请检查网络后重试。");
            if(response=="not-ready")throw new InvalidOperationException("AI 桌面正在准备，请稍后重试。");
            if(response=="unpaired" && action=="workspace-child-start"){
                hint.Text="正在等待工作台连接…";
                return new{deviceId="",authorized=false};
            }
            var state=response.Split(' ');
            Guid id;
            if(state.Length!=2 || !Guid.TryParseExact(state[1],"D",out id) || (state[0]!="ready" && state[0]!="paired") ||
                (paired!="" && paired!=state[1]))throw Changed();
            paired=state[1];
            bool ready=state[0]=="ready";
            if(action=="workspace-child-check"){
                run="";
                if(!ready)throw Changed();
            }
            viewOnly.Checked=true;
            hint.Text=action=="workspace-child-check"?"AI 桌面已授权。请回工作台查看任务，关闭此窗口会断开连接。":
                ready?"正在核对本机和工作台账号…":"已连接，请确认操作授权。";
            return new{deviceId=paired,authorized=ready};
        }catch(Exception e){
            run="";
            var problem=e as InvalidOperationException ?? Changed();
            if(!IsDisposed){
                viewOnly.Checked=!manualStartup;
                hint.Text=problem.Message;
            }
            throw problem;
        }finally{busy=false;}
    }
}
}
