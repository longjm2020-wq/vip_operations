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
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern IntPtr OpenProcess(uint desiredAccess,bool inheritHandle,uint processId);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(IntPtr hProcess,uint flags,StringBuilder exeName,ref uint size);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool CloseHandle(IntPtr hObject);
    [DllImport("wtsapi32.dll",SetLastError=true)]
    static extern bool WTSQuerySessionInformation(IntPtr hServer,int sessionId,int infoClass,out IntPtr buffer,out uint bytesReturned);
    [DllImport("wtsapi32.dll",SetLastError=true)]
    static extern void WTSFreeMemory(IntPtr memory);

    const uint ProcessQueryLimitedInformation=0x1000;
    const int WtsConnectState=8;
    static readonly int Here=Process.GetCurrentProcess().SessionId;
    static string PipeName(int child){return "Xuti.Child.Setup."+WindowsIdentity.GetCurrent().User.Value+"."+child;}

    /// <summary>安全读取跨会话进程可执行文件完整路径，规避不同权限下访问 MainModule 失败的问题。</summary>
    static string GetProcessImagePath(int pid){
        IntPtr handle=OpenProcess(ProcessQueryLimitedInformation,false,(uint)pid);
        if(handle!=IntPtr.Zero){
            try{
                uint size=1024;
                var buffer=new StringBuilder((int)size);
                if(QueryFullProcessImageName(handle,0,buffer,ref size))return buffer.ToString();
            }finally{
                CloseHandle(handle);
            }
        }
        try{
            using(var process=Process.GetProcessById(pid))return process.MainModule.FileName;
        }catch{
            return "";
        }
    }

    static bool IsCurrentProcessElevated(){
        try{
            var identity=WindowsIdentity.GetCurrent();
            return identity!=null && new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }catch{
            return false;
        }
    }

    /// <summary>检查目标 Windows 子会话是否处于 WTSActive 就绪态（查询失败时不阻断）。</summary>
    internal static bool IsSessionActive(int sessionId){
        IntPtr buffer=IntPtr.Zero;
        uint bytes=0;
        try{
            if(!WTSQuerySessionInformation(IntPtr.Zero,sessionId,WtsConnectState,out buffer,out bytes) || buffer==IntPtr.Zero || bytes<4)return true;
            return Marshal.ReadInt32(buffer)==0; // WTSActive
        }catch{
            return true;
        }finally{
            if(buffer!=IntPtr.Zero)WTSFreeMemory(buffer);
        }
    }

    static bool SameClient(PipeStream pipe,int expected,bool server){
        uint pid;
        if(!(server?GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid):GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid)))return false;
        using(var process=Process.GetProcessById((int)pid)){
            int session=process.SessionId;
            string imagePath=GetProcessImagePath((int)pid);
            return session>0 && session!=Here && (expected==0||session==expected) &&
                imagePath.Length>0 &&
                String.Equals(imagePath,Application.ExecutablePath,StringComparison.OrdinalIgnoreCase);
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
        if(command=="state"){
            return form.GetAutomationPipeState();
        }
        if(command=="takeover"){
            await form.RequestManualTakeoverAsync("已切换为人工接管 AI 桌面");
            return form.GetAutomationPipeState();
        }
        if(command=="resume"){
            await form.ResumeFromTakeoverAsync("已交回 AI 桌面自动运行");
            return form.GetAutomationPipeState();
        }
        if(command=="stop"){
            await form.ExitAutomationByEscAsync();
            return "idle";
        }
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
    // passwords or startup entries, and no caller-supplied arguments.
    public static void Launch(int child,CancellationToken stop){
        string diag;
        Launch(child,stop,out diag);
    }
    internal static void Launch(int child,CancellationToken stop,out string diagnostic){
        diagnostic="";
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
        def.Principal.RunLevel=IsCurrentProcessElevated()?1:0;
        def.Settings.AllowDemandStart=true;
        def.Settings.DisallowStartIfOnBatteries=false;
        def.Settings.StopIfGoingOnBatteries=false;
        def.Settings.ExecutionTimeLimit="PT0S";
        def.Settings.MultipleInstances=0;
        dynamic exe=def.Actions.Create(0);
        exe.Path=Application.ExecutablePath;
        exe.Arguments="--child-worker";
        exe.WorkingDirectory=Application.StartupPath;
        stop.ThrowIfCancellationRequested();
        dynamic task=folder.RegisterTaskDefinition(name,def,6,user,null,3,null);
        try{
            if(IsolatedWindows.ChildId()!=child)throw Invalid();
            stop.ThrowIfCancellationRequested();
            Exception runErr=null;
            try{
                dynamic running=task.RunEx(null,4,child,null);
            }catch(Exception ex1){
                runErr=ex1;
                try{
                    dynamic running=task.RunEx(null,4,child,user);
                    runErr=null;
                }catch(Exception ex2){
                    runErr=ex2;
                }
            }
            if(runErr!=null){
                diagnostic=runErr.GetType().Name+" 0x"+unchecked((uint)runErr.HResult).ToString("X8");
                throw runErr;
            }
            for(int i=0;i<80 && !stop.IsCancellationRequested;i++){
                if(HasWorker(child))return;
                Thread.Sleep(125);
            }
            diagnostic="WAIT_WORKER_TIMEOUT";
        }finally{
            try{folder.DeleteTask(name,0);}catch{}
        }
    }
    public static bool HasWorker(int target){
        bool found=false;
        foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Application.ExecutablePath)))using(p){
            try{
                if(p.SessionId!=target)continue;
                string imagePath=GetProcessImagePath(p.Id);
                if(imagePath.Length>0 && String.Equals(imagePath,Application.ExecutablePath,StringComparison.OrdinalIgnoreCase))found=true;
            }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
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
        foreach(string bad in new[]{"workspace-child-pair","workspace-child-start","workspace-child-exec","workspace-child-takeover"}){
            try{Validate(data,bad);throw new Exception("Unsafe child operation accepted");}catch(InvalidOperationException){}
        }
        if(ChildWorkspace.ShouldEnableDisplayInput(false,false))throw new Exception("Display input must stay locked during AI automation");
        if(!ChildWorkspace.ShouldEnableDisplayInput(true,false))throw new Exception("Display input must unlock during manual takeover");
        if(!ChildWorkspace.ShouldEnableDisplayInput(false,true))throw new Exception("Display input must unlock for native allow dialog");
        if(!ChildWorkspace.IsTransientPipeError(new TimeoutException(),true,false) ||
            !ChildWorkspace.IsTransientPipeError(new IOException(),true,false) ||
            !ChildWorkspace.IsTransientPipeError(new ObjectDisposedException("pipe"),true,false) ||
            ChildWorkspace.IsTransientPipeError(new IOException(),false,false) ||
            ChildWorkspace.IsTransientPipeError(new TimeoutException(),true,true) ||
            ChildWorkspace.IsTransientPipeError(new InvalidOperationException(),true,false))
            throw new Exception("Transient pipe error classification mismatch");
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
    readonly Panel controlBar=new Panel{Dock=DockStyle.Top,Height=42,BackColor=Color.FromArgb(15,23,42),Padding=new Padding(10,6,10,6)};
    readonly Label modeLabel=new Label{Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleLeft,ForeColor=Color.FromArgb(226,232,240),Font=new Font("Microsoft YaHei UI",9.2f,FontStyle.Bold)};
    readonly Button takeoverButton=new Button{Dock=DockStyle.Right,Width=146,FlatStyle=FlatStyle.Flat,BackColor=Color.FromArgb(37,99,235),ForeColor=Color.White,Cursor=Cursors.Hand,Margin=new Padding(8,0,0,0)};
    readonly Button exitButton=new Button{Dock=DockStyle.Right,Width=142,FlatStyle=FlatStyle.Flat,BackColor=Color.FromArgb(153,27,27),ForeColor=Color.White,Cursor=Cursors.Hand,Text="退出 AI 操作 (Esc)",Enabled=false};
    readonly Label hint=new Label{Dock=DockStyle.Top,Height=34,Padding=new Padding(10,7,10,0),BackColor=Color.FromArgb(23,33,56),ForeColor=Color.FromArgb(203,213,225)};
    readonly CancellationTokenSource lifetime=new CancellationTokenSource();
    readonly System.Windows.Forms.Timer monitor=new System.Windows.Forms.Timer{Interval=600};
    readonly Func<bool> authorized;
    EventWaitHandle link;
    int child;
    int monitorTicks;
    bool busy;
    bool statePolling;
    bool manualTakeover;
    bool awaitingAllowDialog;
    string childAutomationState="idle";
    string run="",paired="";
    DateTime deadline;

    public bool IsAutomationRunning { get { return childAutomationState=="running"; } }
    public bool IsManualTakeover { get { return manualTakeover || childAutomationState=="takeover"; } }
    public bool HasActiveAutomation { get { return IsAutomationRunning || IsManualTakeover; } }
    public event Action AutomationStateChanged;

    internal static bool ShouldEnableDisplayInput(bool isManualTakeover,bool isAwaitingAllowDialog){
        return isManualTakeover || isAwaitingAllowDialog;
    }

    public ChildWorkspace(Func<bool> authorized){
        this.authorized=authorized;
        Text="小序 · AI 桌面";Font=new Font("Microsoft YaHei UI",10);
        ClientSize=new Size(1280,876);AutoScroll=true;
        takeoverButton.FlatAppearance.BorderSize=0;
        exitButton.FlatAppearance.BorderSize=0;
        takeoverButton.Click+=async(s,e)=>{
            if(manualTakeover) await ReturnToAiAsync();
            else await EnterManualTakeoverAsync();
        };
        exitButton.Click+=async(s,e)=>await StopChildAutomationAsync();
        var spacer=new Panel{Dock=DockStyle.Right,Width=8,BackColor=Color.Transparent};
        controlBar.Controls.Add(modeLabel);
        controlBar.Controls.Add(exitButton);
        controlBar.Controls.Add(spacer);
        controlBar.Controls.Add(takeoverButton);
        Controls.Add(display);Controls.Add(controlBar);Controls.Add(hint);
        SyncInputLock();
        monitor.Tick+=(s,e)=>{
            if(!authorized() || (link!=null&&!Connected())){Close();return;}
            monitorTicks++;
            if(monitorTicks%2==0 && !busy && !statePolling && Connected()){
                var ignored=PollChildAutomationStateAsync();
            }
        };
    }

    void SyncInputLock(){
        bool allowInput=ShouldEnableDisplayInput(manualTakeover,awaitingAllowDialog);
        display.Enabled=allowInput;
        if(manualTakeover){
            modeLabel.Text="人工接管中 · 主屏键鼠已解锁，可直接操作下方 AI 桌面";
            modeLabel.ForeColor=Color.FromArgb(253,230,138);
            takeoverButton.Text="交回 AI 自动运行";
            takeoverButton.BackColor=Color.FromArgb(13,148,136);
        }else if(awaitingAllowDialog){
            modeLabel.Text="请确认首次操作授权 · 授权完成后将自动锁定键鼠隔离";
            modeLabel.ForeColor=Color.FromArgb(191,219,254);
            takeoverButton.Text="人工接管 AI 桌面";
            takeoverButton.BackColor=Color.FromArgb(37,99,235);
        }else{
            modeLabel.Text=childAutomationState=="running"
                ?"AI 自动运行中 · 已隔离主屏键鼠（按 Esc 退出）"
                :"AI 桌面待命 · 已隔离主屏键鼠，主屏操作不会中断 AI";
            modeLabel.ForeColor=Color.FromArgb(186,230,253);
            takeoverButton.Text="人工接管 AI 桌面";
            takeoverButton.BackColor=Color.FromArgb(37,99,235);
        }
        exitButton.Enabled=HasActiveAutomation;
    }

    void ApplyChildState(string nextState){
        if(nextState!="running" && nextState!="takeover" && nextState!="idle")return;
        bool changed=childAutomationState!=nextState;
        childAutomationState=nextState;
        if(!IsDisposed)SyncInputLock();
        if(changed && AutomationStateChanged!=null)AutomationStateChanged();
    }

    async Task PollChildAutomationStateAsync(){
        statePolling=true;
        try{
            string res=await ChildWorker.Contact(child,"state",lifetime.Token);
            if(!IsDisposed && Connected())ApplyChildState(res);
        }catch{}
        finally{statePolling=false;}
    }

    public async Task EnterManualTakeoverAsync(){
        if(IsDisposed)return;
        manualTakeover=true;
        SyncInputLock();
        Activate();
        if(Connected()){
            try{
                string res=await ChildWorker.Contact(child,"takeover",lifetime.Token);
                if(!IsDisposed)ApplyChildState(res);
            }catch{
                hint.Text="已解锁 AI 桌面键鼠，可手动操作。";
            }
        }
        if(AutomationStateChanged!=null)AutomationStateChanged();
    }

    public async Task ReturnToAiAsync(){
        if(IsDisposed)return;
        manualTakeover=false;
        SyncInputLock();
        if(Connected()){
            try{
                string res=await ChildWorker.Contact(child,"resume",lifetime.Token);
                if(!IsDisposed)ApplyChildState(res);
            }catch{
                hint.Text="已锁定主屏键鼠隔离。";
            }
        }
        if(AutomationStateChanged!=null)AutomationStateChanged();
    }

    public async Task StopChildAutomationAsync(){
        if(IsDisposed)return;
        manualTakeover=false;
        SyncInputLock();
        if(Connected()){
            try{
                await ChildWorker.Contact(child,"stop",lifetime.Token);
            }catch{}
        }
        ApplyChildState("idle");
        hint.Text="已退出 AI 桌面当前操作。";
        if(AutomationStateChanged!=null)AutomationStateChanged();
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
        childAutomationState="idle";
        manualTakeover=false;
        if(AutomationStateChanged!=null)AutomationStateChanged();
        base.OnFormClosing(e);
    }
    protected override void Dispose(bool disposing){
        if(disposing){monitor.Dispose();lifetime.Dispose();}
        base.Dispose(disposing);
    }
    /// <summary>判断子会话管道探测异常是否属于可重试的瞬态错误。</summary>
    internal static bool IsTransientPipeError(Exception ex,bool connected,bool cancelled){
        return connected && !cancelled && (ex is TimeoutException || ex is IOException || ex is ObjectDisposedException);
    }
    static InvalidOperationException Changed(){
        return new InvalidOperationException("AI 桌面连接已变化，未向主桌面派单。请重新连接。");
    }
    async Task StartSession(){
        if(link!=null && Connected())return;
        if(IsDisposed || !authorized())throw Changed();
        // 窗口仍可见但底层连接已断开时，先清理残留同步句柄与连接状态再重连
        if(Visible){
            if(link!=null){link.Reset();link.Dispose();link=null;}
            display.End();
        }
        hint.Text="正在连接 AI 桌面…";
        try{
            if(!Visible)Show();
            display.Enabled=false;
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
            SyncInputLock();
        }catch{
            if(!IsDisposed)Close();
            throw;
        }
    }
    async Task<string> StartWorker(){
        await StartSession();
        hint.Text="AI 桌面已连接，正在准备工作环境…";
        var token=lifetime.Token;
        var activeWaitUntil=DateTime.UtcNow.AddSeconds(6);
        while(Connected() && DateTime.UtcNow<activeWaitUntil){
            if(ChildWorker.IsSessionActive(child))break;
            await Task.Delay(300,token);
        }
        int launchAttempts=0;
        DateTime nextLaunchAt=DateTime.MinValue;
        string lastLaunchError="";
        var until=DateTime.UtcNow.AddSeconds(28);
        while(Connected() && DateTime.UtcNow<until){
            try{return await ChildWorker.Contact(child,"status",token);}
            catch(Exception ex){
                if(!IsTransientPipeError(ex,Connected(),token.IsCancellationRequested))throw;
            }
            if(launchAttempts<3 && DateTime.UtcNow>=nextLaunchAt && !ChildWorker.HasWorker(child)){
                launchAttempts++;
                try{
                    string diag="";
                    await Task.Run(()=>ChildWorker.Launch(child,token,out diag));
                    if(diag.Length>0)lastLaunchError=diag;
                }catch(Exception ex){
                    if(!Connected())throw Changed();
                    lastLaunchError=ex.GetType().Name+" 0x"+unchecked((uint)ex.HResult).ToString("X8");
                }
                nextLaunchAt=DateTime.UtcNow.AddMilliseconds(1500);
            }
            await Task.Delay(300,token);
        }
        if(!Connected())throw Changed();
        string detail=lastLaunchError.Length>0?("（"+lastLaunchError+"）"):"";
        throw new InvalidOperationException("AI 桌面未能自动启动小序"+detail+"。请重新连接，或点击上方「人工接管 AI 桌面」后手动启动。");
    }
    public async Task<object> Execute(string action,Dictionary<string,object> data){
        if(busy)throw new InvalidOperationException("正在连接 AI 桌面，请稍候。");
        if(!authorized() || IsolatedWindows.Child || IsolatedWindows.Guest)throw Changed();
        busy=true;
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
                    awaitingAllowDialog=true;SyncInputLock();Activate();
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
            awaitingAllowDialog=false;
            SyncInputLock();
            hint.Text=action=="workspace-child-check"?"AI 桌面已授权。请回工作台查看任务，关闭此窗口会断开连接。":
                ready?"正在核对本机和工作台账号…":"已连接，请确认操作授权。";
            return new{deviceId=paired,authorized=ready};
        }catch(Exception e){
            run="";
            InvalidOperationException problem=e as InvalidOperationException;
            if(problem==null){
                problem=(!Connected() || !authorized() || IsDisposed)
                    ? Changed()
                    : new InvalidOperationException("AI 桌面连接异常（"+e.GetType().Name+"），未向主桌面派单。请重试。");
            }
            if(!IsDisposed){
                awaitingAllowDialog=false;
                SyncInputLock();
                hint.Text=problem.Message;
            }
            throw problem;
        }finally{busy=false;}
    }
}
}
