// Windows client only. No host setup verb is exposed to the web bridge.
using System;
using System.Diagnostics;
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
    public static bool HyperVInstalled() {
        using(var key=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\vmms"))
            return key!=null && File.Exists(Path.Combine(Environment.SystemDirectory,"vmconnect.exe"));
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
    public static int ConfigureOptional(bool child){
        if(child?ChildEnabled():HyperVInstalled())return 0;
        var command=child?new ProcessStartInfo(Application.ExecutablePath,"--enable-child-session"):
            new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"dism.exe"),
                "/Online /Enable-Feature /FeatureName:Microsoft-Hyper-V-All /All /Quiet /NoRestart");
        // Called only after a local user click and confirmation. Respect UAC and system policy.
        command.UseShellExecute=true;command.Verb="runas";
        command.WorkingDirectory=Environment.SystemDirectory;
        command.WindowStyle=ProcessWindowStyle.Hidden;
        using(var p=Process.Start(command)){
            if(!p.WaitForExit(1200000))throw new TimeoutException("系统仍在处理，请稍后重新检测。");
            return p.ExitCode;
        }
    }
    public static int Report(){
        Console.WriteLine("WebView2: "+(WebAvailable()?WebVersion():"missing"));
        Console.WriteLine("ChildSession: "+ChildEnabled()+"; HyperV: "+HyperVInstalled());
        Console.WriteLine("Python ready: "+LocalPythonRunner.IsEnvReady);
        return 0;
    }
    public static int SelfTest() {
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
