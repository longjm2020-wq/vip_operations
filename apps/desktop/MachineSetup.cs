// Windows client only. No host setup verb is exposed to the web bridge.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Management;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace XutiDesktop {
// Only fixed feature identifiers can become elevated DISM arguments.
sealed class HyperVCheck {
    const string All="Microsoft-Hyper-V-All", Platform="Microsoft-Hyper-V", Client="Microsoft-Hyper-V-Management-Clients";
    public readonly string Label, Guidance, Features;
    HyperVCheck(string label,string guidance,string features=null){
        Label=label;Guidance=guidance;Features=features;
    }
    public static readonly HyperVCheck Checking=new HyperVCheck("检测中","正在读取这台电脑的 Windows 功能清单…");
    public static readonly HyperVCheck Installed=new HyperVCheck("已安装","点击「刷新 Hyper-V」，选择虚拟机并连接。在来宾系统中单独启动小序并配对。");
    public static readonly HyperVCheck Missing=new HyperVCheck("系统未提供","Windows 未提供 Hyper-V 主机组件，仅影响虚拟机。使用本机 AI 桌面无需安装 Hyper-V。");
    public static readonly HyperVCheck Unknown=new HyperVCheck("暂时无法确认","未能确认 Windows 功能清单，请点「重新检测环境」。若仍无法确认，请让管理员检查 Windows 功能。");
    public static readonly HyperVCheck Partial=new HyperVCheck("组件不完整","未找到完整的 Hyper-V 服务和连接工具。若刚安装过，请先按系统提示重启，否则请管理员检查 Windows 功能。");
    public static readonly HyperVCheck Restart=new HyperVCheck("等待重启","系统要求重启。请保存工作后手动重启电脑，再重新检测。");
    static readonly HyperVCheck Available=new HyperVCheck("可安装","仅在需要运行虚拟机时，才需安装 Hyper-V。安装不会创建虚拟机。","/FeatureName:"+All);
    static readonly HyperVCheck Host=new HyperVCheck("可安装",Available.Guidance,"/FeatureName:"+Platform);
    static readonly HyperVCheck Both=new HyperVCheck("可安装",Available.Guidance,"/FeatureName:"+Platform+" /FeatureName:"+Client);
    static readonly HyperVCheck Tools=new HyperVCheck("可补装连接工具","Hyper-V 主机已安装，可补装虚拟机连接工具。","/FeatureName:"+Client);

    // Win32_OptionalFeature.InstallState: 1 enabled, 2 disabled, 3 absent, 4 unknown.
    static HyperVCheck Evaluate(bool service,bool client,Dictionary<string,uint> inventory){
        if(service && client)return Installed;
        if(inventory==null || inventory.Count==0)return Unknown;
        uint all,platform,tools;
        inventory.TryGetValue(All,out all);
        inventory.TryGetValue(Platform,out platform);
        inventory.TryGetValue(Client,out tools);
        if(service && !client && tools==2)return Tools;
        if(all==2)return Available;
        if(platform==2 && (client || tools==2))return client?Host:Both;
        if(all==4 || platform==4 || tools==4)return Unknown;
        if(service || all==1 || platform==1 || platform==2)return Partial;
        return Missing;
    }
    // A restart requested by DISM must not cause another install or premature VM connection.
    static volatile bool restartRequired;
    public static HyperVCheck Probe(){
        if(restartRequired)return Restart;
        try {
            bool service;
            using(var key=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\vmms"))
                service=key!=null;
            bool client=File.Exists(Path.Combine(Environment.SystemDirectory,"vmconnect.exe"));
            if(service && client)return Installed;
            var inventory=new Dictionary<string,uint>(StringComparer.OrdinalIgnoreCase);
            using(var query=new ManagementObjectSearcher("SELECT Name, InstallState FROM Win32_OptionalFeature")){
                query.Options.Timeout=TimeSpan.FromSeconds(8);
                using(var rows=query.Get()){
                    foreach(ManagementObject row in rows)using(row){
                        var name=row["Name"] as string;
                        if(!String.IsNullOrEmpty(name))inventory[name]=Convert.ToUInt32(row["InstallState"] ?? 4u);
                    }
                }
            }
            return Evaluate(service,client,inventory);
        }catch(ManagementException){return Unknown;}
        catch(COMException){return Unknown;}
        catch(UnauthorizedAccessException){return Unknown;}
        catch(System.Security.SecurityException){return Unknown;}
        catch(TimeoutException){return Unknown;}
    }
    public static string Error(int code){
        uint hr=unchecked((uint)code);
        string detail="（0x"+hr.ToString("X8")+"）";
        switch(hr){
            case 0x800F080C:return "Windows 不识别所需的 Hyper-V 组件"+detail+"。请管理员核对系统组件，无需反复安装。";
            case 0x800F081F:case 0x80070002:case 2:return "Windows 找不到所需的组件文件"+detail+"。请管理员检查系统映像或修复来源。";
            case 0x800F0954:case 0x800F0906:return "Windows 无法取得组件文件"+detail+"。请检查网络和单位的更新策略。";
            case 5:case 740:case 0x80070005:return "系统没有授予所需的管理员权限"+detail+"。";
            case 1223:return "已取消系统授权，可稍后重试。";
            default:return "Windows 未能完成 Hyper-V 安装"+detail+"。请管理员检查 DISM 日志。";
        }
    }
    public ProcessStartInfo Installer(){
        if(Features==null)throw new InvalidOperationException(Guidance);
        return new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"dism.exe"),
            "/Online /Enable-Feature "+Features+" /All /Quiet /NoRestart");
    }
    public static void RecordExit(int code){if(code==3010)restartRequired=true;}
    public static void SelfTest(){
        var data=new Dictionary<string,uint>{{"NetFx3",1}};
        if(Evaluate(false,false,null)!=Unknown || Evaluate(false,false,new Dictionary<string,uint>())!=Unknown ||
           Evaluate(false,false,data)!=Missing || Evaluate(true,true,null)!=Installed)throw new Exception("Inventory detection failed");
        data[Client]=2;
        if(Evaluate(false,false,data)!=Missing || Evaluate(true,false,data)!=Tools)throw new Exception("VM tools detection failed");
        data[Platform]=2;
        if(Evaluate(false,false,data)!=Both || Evaluate(false,true,data)!=Host)throw new Exception("Platform fallback failed");
        data[All]=2;
        if(Evaluate(false,false,data)!=Available || !Available.Installer().Arguments.Contains("/NoRestart"))throw new Exception("Full feature detection failed");
        data[All]=1;data[Platform]=1;
        if(Evaluate(false,false,data)!=Partial)throw new Exception("Partial install not detected");
        data[All]=4;data[Platform]=3;
        if(Evaluate(false,false,data)!=Unknown)throw new Exception("Unknown status not detected");
        foreach(var state in new[]{Missing,Unknown,Partial,Installed,Restart,Checking}){
            try{state.Installer();throw new Exception("Unexpected elevation allowed");}catch(InvalidOperationException){}
        }
        if(!Error(-2146498548).Contains("0x800F080C") || !Error(1223).Contains("取消"))throw new Exception("DISM errors not translated");
        Console.WriteLine("Hyper-V: missing, unknown, tools, platform fallback, partial install and elevation guards passed.");
    }
}

static class MachineSetup {
    const string SetupHash="aa0d34bc63ae42c4f6164c2ee6ecfdf573004a2d073234ef23394a8d8ada2577";
    const string SetupFile="MicrosoftEdgeWebview2Setup.exe";
    [DllImport("wtsapi32.dll",SetLastError=true)]
    static extern bool WTSEnableChildSessions(bool enabled);

    public static string WebVersion() {
        try { return CoreWebView2Environment.GetAvailableBrowserVersionString() ?? ""; }
        catch(WebView2RuntimeNotFoundException) { return ""; }
    }
    static bool WebAvailable(){return WebVersion().Length>0;}
    public static bool ChildEnabled() {
        try {bool enabled;return IsolatedWindows.WTSIsChildSessionsEnabled(out enabled) && enabled;}
        catch (EntryPointNotFoundException) { return false; }
    }

    static bool Valid(Stream stream) {
        using(var sha=SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==SetupHash;
    }
    static Stream Resource(){
        return Assembly.GetExecutingAssembly().GetManifestResourceStream("Xuti.Evergreen");
    }
    static int RunInstaller(){
        string dir=Path.Combine(Path.GetTempPath(),"XutiWebView-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        string path=Path.Combine(dir,SetupFile);
        bool created=false;
        try {
            using(var input=Resource())
            using(var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                created=true;
                input.CopyTo(output);
            }
            // Keep the verified image locked against writes until the process exits.
            using(var locked=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read)){
                if(!Valid(locked))throw new InvalidDataException("WebView2 安装文件校验失败，请重新下载小序。");
                using(var p=Process.Start(new ProcessStartInfo(path,"/silent /install"){
                    WorkingDirectory=dir,UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden
                })){
                    if(!p.WaitForExit(300000))throw new TimeoutException("WebView2 仍在安装中，请检查网络，稍后重试。");
                    return p.ExitCode;
                }
            }
        } finally {
            try { if(created)File.Delete(path); Directory.Delete(dir); } catch(IOException){}catch(UnauthorizedAccessException){}
        }
    }
    // No persisted ready flag. A replaced PC, missing runtime or interrupted setup is re-probed.
    internal static bool Prepare(Func<bool> ready,Func<int> install) {
        if(ready())return false;
        int code=install();
        if(!ready())throw new InvalidOperationException("WebView2 自动配置未完成（"+code+"）。请检查网络与系统安装策略，再点重试。");
        return true;
    }
    public static Task EnsureWebAsync(){
        return Task.Run(()=>{
            using(var gate=new Mutex(false,@"Local\XutiWebRuntimeSetup")){
                bool owned=false;
                try {
                    try{owned=gate.WaitOne(TimeSpan.FromMinutes(6));}catch(AbandonedMutexException){owned=true;}
                    if(!owned)throw new TimeoutException("正在准备网页环境，请稍后重试。");
                    Prepare(WebAvailable,RunInstaller);
                } finally {if(owned)gate.ReleaseMutex();}
            }
        });
    }
    public static int EnableChild(){
        if(ChildEnabled())return 0;
        return WTSEnableChildSessions(true) && ChildEnabled()?0:1;
    }
    public static int ConfigureOptional(bool child,HyperVCheck approved){
        ProcessStartInfo command;
        if(child){
            if(ChildEnabled())return 0;
            command=new ProcessStartInfo(Application.ExecutablePath,"--enable-child-session");
        }else{
            var current=HyperVCheck.Probe();
            if(current==HyperVCheck.Installed)return 0;
            if(current!=approved)throw new InvalidOperationException("本机组件状态有变化，请重新检测后再试。");
            command=current.Installer();
        }
        // Called only after a local user click and confirmation. Respect UAC and system policy.
        command.UseShellExecute=true;command.Verb="runas";
        command.WorkingDirectory=Environment.SystemDirectory;
        command.WindowStyle=ProcessWindowStyle.Hidden;
        using(var p=Process.Start(command)){
            if(!p.WaitForExit(1200000))throw new TimeoutException("系统仍在处理，请稍后重新检测。");
            if(!child)HyperVCheck.RecordExit(p.ExitCode);
            return p.ExitCode;
        }
    }
    public static int Report(){
        Console.WriteLine("WebView2: "+(WebAvailable()?WebVersion():"missing"));
        var vm=HyperVCheck.Probe();
        Console.WriteLine("ChildSession: "+ChildEnabled()+"; HyperV: "+(vm==HyperVCheck.Installed));
        Console.WriteLine("Hyper-V: "+vm.Label+" / install offered: "+(vm.Features!=null));
        Console.WriteLine("Python ready: "+LocalPythonRunner.IsEnvReady);
        Console.WriteLine(ChromeDevToolsBridge.EnvironmentSummary());
        Console.WriteLine("PortableSkills: "+PortableSkillsSetup.ReportLine());
        return 0;
    }
    public static int SelfTest() {
        HyperVCheck.SelfTest();
        using(var s=Resource())if(s==null||!Valid(s))throw new Exception("Evergreen bootstrapper mismatch");
        using(var s=new MemoryStream(new byte[]{1,2}))if(Valid(s))throw new Exception("Unverified bootstrapper accepted");
        int installs=0;bool ready=false;
        Func<int> install=()=>{installs++;ready=true;return 0;};
        if(!Prepare(()=>ready,install)||Prepare(()=>ready,install)||installs!=1)throw new Exception("Provisioning is not idempotent");
        ready=false;
        bool failed=false;
        try{Prepare(()=>ready,()=>0);}catch(InvalidOperationException){failed=true;}
        if(!failed||!Prepare(()=>ready,install)||installs!=2)throw new Exception("Provisioning retry failed");
        Console.WriteLine("Runtime provisioning: hash, missing, ready, failed install and repair passed (no system changes).");
        return 0;
    }
}
}
