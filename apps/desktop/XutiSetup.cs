// Per-user bootstrap for a clean Windows PC. Accepts no download URL, install path or command.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace XutiDesktop {
static class XutiSetup {
    const string MainFile="XutiDesktop.exe";
    static string Digest(Stream stream){
        using(var sha=SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
    }
    static string Target(string root,string name){
        if(String.IsNullOrEmpty(name)||name.Contains(":")||name.Contains("\\")||Path.IsPathRooted(name)||
            name.Split('/').Any(p=>p==".."||p=="."))throw new InvalidDataException("无效的安装路径。");
        var path=Path.GetFullPath(Path.Combine(root,name));
        if(!path.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("安装目录越界。");
        return path;
    }
    static bool IsComplete(ZipArchive zip,string root){
        if(!File.Exists(Path.Combine(root,MainFile)))return false;
        foreach(var entry in zip.Entries){
            if(entry.FullName.EndsWith("/"))continue;
            string path=Target(root,entry.FullName);
            var file=new FileInfo(path);
            if(!file.Exists||(file.Attributes&FileAttributes.ReparsePoint)!=0||file.Length!=entry.Length)return false;
            using(var unpacked=file.OpenRead())
            using(var packed=entry.Open())if(Digest(unpacked)!=Digest(packed))return false;
        }
        return true;
    }
    static string Deploy(string root,Stream bundle){
        if(Digest(bundle)!=Payload.Sha256)throw new InvalidDataException("安装包校验失败，请从工作台重新下载。");
        bundle.Position=0;
        Directory.CreateDirectory(root);
        using(var zip=new ZipArchive(bundle,ZipArchiveMode.Read,true)){
            if(zip.GetEntry(MainFile)==null)throw new InvalidDataException("找不到客户端。");
            string dir=null;
            for(int i=0;i<100;i++){
                dir=Path.Combine(root,ShellPolicy.Version+(i==0?"":"-repair"+i));
                if(!Directory.Exists(dir))break;
                if((File.GetAttributes(dir)&FileAttributes.ReparsePoint)!=0)throw new IOException("安装位置为链接。");
                if(IsComplete(zip,dir))return dir;
                Version actual;
                var exe=Path.Combine(dir,MainFile);
                if(File.Exists(exe)&&Version.TryParse(FileVersionInfo.GetVersionInfo(exe).ProductVersion,out actual)&&actual>new Version(ShellPolicy.Version))
                    throw new IOException("此安装已更新，请从开始菜单启动新版小序。");
                dir=null;
            }
            if(dir==null)throw new IOException("请检查本机安装目录。");
            var temp=Path.Combine(root,".preparing-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(temp);
            try {
                foreach(var entry in zip.Entries){
                    if(entry.FullName.EndsWith("/"))continue;
                    string path=Target(temp,entry.FullName);
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    entry.ExtractToFile(path,false);
                }
                if(!IsComplete(zip,temp))throw new InvalidDataException("安装未完成，请检查磁盘空间。");
                Directory.Move(temp,dir);
            } finally {
                if(Directory.Exists(temp))Directory.Delete(temp,true);
            }
            return dir;
        }
    }
    static void WriteShortcut(string folder,string dir){
        if(String.IsNullOrEmpty(folder)||!Directory.Exists(folder))return;
        var link=Path.Combine(folder,"小序工作台.lnk");
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic shortcut=shell.CreateShortcut(link);
        if(File.Exists(link) && !String.Equals((string)shortcut.Description,"XUTI Desktop",StringComparison.Ordinal))return;
        var target=Path.Combine(dir,MainFile);
        shortcut.Description="XUTI Desktop";
        shortcut.TargetPath=target;
        shortcut.Arguments="";
        shortcut.WorkingDirectory=dir;
        shortcut.IconLocation=target+",0";
        shortcut.Save();
    }
    static void Shortcut(string dir){
        try{WriteShortcut(Environment.GetFolderPath(Environment.SpecialFolder.Programs),dir);}catch(Exception){/* 受限开始菜单，不影响主程序启动 */}
        try{WriteShortcut(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),dir);}catch(Exception){/* 受限桌面目录，不影响主程序启动 */}
    }
    static int SelfTest(Stream bundle){
        var temp=Path.Combine(Path.GetTempPath(),"小序换机测试-"+Guid.NewGuid().ToString("N"));
        try {
            string first=Deploy(temp,bundle);
            bundle.Position=0;
            if(Deploy(temp,bundle)!=first)throw new Exception("Repeated setup changed a valid install");
            var marker=Path.Combine(first,"使用说明.txt");
            File.WriteAllText(marker,"damaged");
            bundle.Position=0;
            string second=Deploy(temp,bundle);
            if(second==first||File.ReadAllText(marker)!="damaged"||!File.Exists(Path.Combine(second,MainFile)))
                throw new Exception("Repair modified the previous install");
            bool rejected=false;
            try{Deploy(temp,new MemoryStream(new byte[]{1}));}catch(InvalidDataException){rejected=true;}
            if(!rejected)throw new Exception("Accepted damaged bundle");
            rejected=false;
            try{Target(temp,"../escape");}catch(InvalidDataException){rejected=true;}
            if(!rejected)throw new Exception("Invalid extraction path");
            Console.WriteLine("Single file setup: clean PC, repeat, safe repair, tamper and path tests passed.");
            return 0;
        }finally{if(Directory.Exists(temp))Directory.Delete(temp,true);}
    }
    [STAThread] static int Main(string[] args){
        bool test=args.Length==1&&args[0]=="--self-test";
        bool installOnly=args.Length==1&&args[0]=="--install-only";
        try {
            using(var bundle=Assembly.GetExecutingAssembly().GetManifestResourceStream("Xuti.Client.zip")){
                if(test)return SelfTest(bundle);
                if(args.Length!=0 && !installOnly)return 2;
                if(Convert.ToInt32(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full","Release",0))<528040)
                    throw new InvalidOperationException("请通过 Windows 更新安装 .NET Framework 4.8 后再运行。");
                using(var gate=new Mutex(false,@"Local\XutiDesktopSetup")){
                    try{if(!gate.WaitOne(0))return installOnly?1618:0;}catch(AbandonedMutexException){}
                    try{
                        var root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","XutiDesktop");
                        var dir=Deploy(root,bundle);
                        try{Shortcut(dir);}catch(Exception){/* Restricted Start menu. The client can still run. */}
                        if(installOnly)return 0;
                        Mutex active;
                        if(Mutex.TryOpenExisting(@"Local\XutiDesktopAssistant",out active)){
                            active.Dispose();
                            MessageBox.Show("小序正在运行，本次未中断它。请退出旧版后从开始菜单打开小序工作台，或重新运行安装包。");
                            return 0;
                        }
                        Process.Start(new ProcessStartInfo(Path.Combine(dir,MainFile)){UseShellExecute=false,WorkingDirectory=dir});
                    }finally{gate.ReleaseMutex();}
                }
            }
            return 0;
        }catch(Exception e){
            if(test || installOnly)Console.Error.WriteLine(e);else MessageBox.Show("小序配置未完成。"+e.Message,"小序工作台");
            return 1;
        }
    }
}
}
