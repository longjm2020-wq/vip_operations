using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace XutiDesktop {
static class IsolatedWindows {
    [DllImport("wtsapi32.dll",SetLastError=true)]
    internal static extern bool WTSIsChildSessionsEnabled(out bool enabled);
    [DllImport("wtsapi32.dll",SetLastError=true)]
    static extern bool WTSGetChildSessionId(out uint session);
    public static bool Child { get; private set; }
    static string Link(uint session) {
        return @"Global\XutiChild-" + System.Security.Principal.WindowsIdentity.GetCurrent().User.Value + "-" + session;
    }
    // Only the parent keeps a handle between checks. A crash must invalidate the link.
    static bool ParentAlive() {
        try {
            using(var signal=EventWaitHandle.OpenExisting(Link((uint)Process.GetCurrentProcess().SessionId),
                System.Security.AccessControl.EventWaitHandleRights.Synchronize))return signal.WaitOne(0);
        } catch(WaitHandleCannotBeOpenedException) {return false;}
          catch(UnauthorizedAccessException) {return false;}
    }
    public static bool Alive {get{return !Child || ParentAlive();}}
    public static int ChildId(){
        uint session;
        if(!WTSGetChildSessionId(out session)||session==0||session>Int32.MaxValue||session==(uint)Process.GetCurrentProcess().SessionId)return 0;
        return (int)session;
    }
    public static EventWaitHandle ParentLink(int session){
        if(session<=0 || session!=ChildId())throw new InvalidOperationException("请重新核对 AI 桌面连接。");
        string name=Link((uint)session);
        var security=new EventWaitHandleSecurity();
        security.AddAccessRule(new EventWaitHandleAccessRule(WindowsIdentity.GetCurrent().User,EventWaitHandleRights.FullControl,AccessControlType.Allow));
        bool createdNew;
        var handle=new EventWaitHandle(true,EventResetMode.ManualReset,name,out createdNew,security);
        if(!createdNew)handle.Set();
        return handle;
    }
    public static bool Guest { get; private set; }
    public static bool Configure(string[] args) {
        Child=ParentAlive();
        if(args.Length==1 && args[0]=="--child-worker" && !Child){
            MessageBox.Show("请在主工作台连接的子会话中运行，并等主机确认会话编号后重试。");return false;
        }
        if(args.Length!=1 || args[0]!="--vm-worker")return Alive;
        var model=Registry.GetValue(@"HKEY_LOCAL_MACHINE\HARDWARE\DESCRIPTION\System\BIOS","SystemProductName","") as string;
        if(Child || !String.Equals(model,"Virtual Machine",StringComparison.OrdinalIgnoreCase)) {
            MessageBox.Show("仅允许在 Hyper-V 来宾系统中启动虚拟机接单模式。");return false;
        }
        Guest=true;return true;
    }
    public static string PathName {get{return Child?"XutiDesktopChild":Guest?"XutiDesktopVM":"XutiDesktopAssistant";}}
    public static string DirectoryPath {get{return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),PathName);}}
    public static string DeviceName {get{return (Child?"AI子会话 · ":Guest?"AI虚拟机 · ":"")+Environment.MachineName;}}
    public static bool ValidVM(string name) {
        return !String.IsNullOrWhiteSpace(name) && Regex.IsMatch(name,@"\A[\p{L}\p{N}][\p{L}\p{N} _.-]{0,79}\z");
    }
    public static List<string> Machines(){
        var names=new List<string>();
        using(var query=new ManagementObjectSearcher(@"root\virtualization\v2",
            "SELECT ElementName FROM Msvm_ComputerSystem WHERE Caption = 'Virtual Machine'"))
        using(var results=query.Get()){
            foreach(ManagementObject vm in results)using(vm) {
                string name=vm["ElementName"] as string;
                if(ValidVM(name))names.Add(name);
            }
        }
        return names;
    }
    public static void ConnectVM(string name){
        if(!ValidVM(name)||!Machines().Contains(name))throw new InvalidOperationException("虚拟机清单已变化，请刷新。");
        string client=Path.Combine(Environment.SystemDirectory,"vmconnect.exe");
        if(!File.Exists(client))throw new InvalidOperationException("请先安装 Hyper-V 管理工具。");
        Process.Start(new ProcessStartInfo(client,"localhost \""+name+"\""){UseShellExecute=false});
    }
}

[ComImport,Guid("302D8188-0052-4807-806A-362B628F9AC5"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IChildSettings {
    void SetProperty([MarshalAs(UnmanagedType.BStr)]string name,[In,MarshalAs(UnmanagedType.Struct)]ref object value);
    void GetProperty([MarshalAs(UnmanagedType.BStr)]string name,[Out,MarshalAs(UnmanagedType.Struct)]out object value);
}

sealed class ChildDisplay : AxHost {
    public ChildDisplay():base("A0C63C30-F08D-4AB4-907C-34905D770C7D") { Dock=DockStyle.Fill; }
    public bool Connected {get{try{dynamic client=GetOcx();return client!=null && client.Connected==1;}catch{return false;}}}
    internal void PrepareLocal(){
        if(!IsHandleCreated)CreateControl();
        object raw=GetOcx();
        var ext=(IChildSettings)raw;
        object yes=true;
        ext.SetProperty("ConnectToChildSession",ref yes);
        dynamic client=raw;
        client.Server="localhost";
        client.DesktopWidth=1280;client.DesktopHeight=800;
        dynamic policy=client.AdvancedSettings7;
        // Windows 10/11 本地子会话必须开启 CredSSP，否则 Connect() 会立即抛 E_INVALIDARG 导致窗口关闭
        policy.EnableCredSspSupport=true;
        policy.RedirectClipboard=false;
        policy.RedirectDrives=false;
        policy.RedirectPrinters=false;
        policy.RedirectSmartCards=false;
    }
    public void ConnectLocal(){
        PrepareLocal();
        dynamic client=GetOcx();
        client.Connect();
    }
    public void End(){try{dynamic client=GetOcx();if(client.Connected!=0)client.Disconnect();}catch(COMException){}}
}

sealed class WorkspaceTools : Form {
    readonly Label status=new Label{Dock=DockStyle.Fill,Padding=new Padding(22,6,22,8),AutoEllipsis=true};
    readonly ComboBox machines=new ComboBox{Width=190,Margin=new Padding(0,5,10,4),DropDownStyle=ComboBoxStyle.DropDownList};
    readonly Button cancel=new Button{Text="停止生成",Enabled=false,Visible=false,AutoSize=true};
    readonly Func<bool> authorized;
    CancellationTokenSource job;
    readonly Func<Task> openChild;
    readonly Label inventoryStatus=new Label{Dock=DockStyle.Top,AutoEllipsis=true,Height=43,Padding=new Padding(22,0,8,0),
        Text="「导出文件清单」将所选文件夹第一层的文件名、大小和校验值保存成表格，不改动原文件。"};
    bool refreshing, preparing, detecting;
    string mode="panel";
    HyperVCheck vm=HyperVCheck.Checking;
    readonly Button install, refresh, connect, check, settings, folder, childButton;
    readonly FlowLayoutPanel vmTools=new FlowLayoutPanel{Dock=DockStyle.Top,AutoSize=true,Padding=new Padding(22,2,10,4)};
    bool expanded;
    readonly Label environment=new Label {Dock=DockStyle.Bottom,Height=78,Padding=new Padding(14,10,14,8),BackColor=Color.FromArgb(240,245,251)};
    void ShowState(){
        bool ready=vm==HyperVCheck.Installed;
        settings.Text=expanded?"收起设置":"高级设置";
        settings.Enabled=!preparing && !refreshing;
        childButton.Enabled=!preparing;
        check.Visible=folder.Visible=expanded;
        install.Visible=expanded && vm.Features!=null && !IsolatedWindows.Child && !IsolatedWindows.Guest;
        refresh.Visible=machines.Visible=connect.Visible=expanded && ready;
        vmTools.Visible=expanded && (ready || vm.Features!=null);
        if(!ready)machines.Items.Clear();
        check.Enabled=install.Enabled=refresh.Enabled=!preparing && !detecting && !refreshing;
        connect.Enabled=check.Enabled && machines.SelectedIndex>=0;
        if(!expanded){
            environment.Text=authorized()?"本机已连接并授权。\r\n你可以在工作台查看进度或停止任务。":
                "需要操作电脑时，请先在工作台连接本机并授权。\r\n普通提问不需要授权。";
            return;
        }
        try {
            environment.Text="网页环境  "+(String.IsNullOrEmpty(MachineSetup.WebVersion())?"待配置":"已就绪")+"     ·     修图与剪辑  "+
                (LocalPythonRunner.IsEnvInstalling?"配置中":LocalPythonRunner.IsEnvReady?"已就绪":"连接后自动准备")+
                "\r\n可选功能     Windows 子会话  "+(MachineSetup.ChildEnabled()?"已启用":"未启用")+
                "     ·     Hyper-V  "+vm.Label;
        }catch{environment.Text="部分系统状态暂时不可用。Hyper-V  "+vm.Label;}
    }
    async Task Detect(){
        if(!expanded || detecting || preparing || refreshing)return;
        detecting=true;
        vm=HyperVCheck.Checking;
        ShowState();
        Hint(mode);
        try{vm=await Task.Run(()=>HyperVCheck.Probe());}
        catch{vm=HyperVCheck.Unknown;}
        finally{
            detecting=false;
            if(!IsDisposed){ShowState();Hint(mode);}
        }
    }
    async Task Configure(bool child){
        if(preparing)return;
        if(!authorized()||IsolatedWindows.Child||IsolatedWindows.Guest){status.Text="请从已授权的主机进行配置。";return;}
        if(!child && vm.Features==null){status.Text=vm.Guidance;return;}
        preparing=true;
        ShowState();
        try{
            if(child && MachineSetup.ChildEnabled()){await openChild();return;}
            string action=child?"为 AI 桌面启用 Windows 子会话。此操作会更改本机设置，两个桌面可以访问相同的文件。":
                "安装所需的 Hyper-V 组件。可能影响其他虚拟化软件，可能需要手动重启。不会创建虚拟机或安装来宾系统。";
            if(MessageBox.Show(this,action+"\n确认后 Windows 可能请求管理员许可，是否继续？","本机环境配置",
                MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            if(!authorized()){status.Text="本机授权已断开，请重新连接。";return;}
            status.Text="正在配置系统组件…可继续使用工作台，请勿关机。";
            int code=await Task.Run(()=>MachineSetup.ConfigureOptional(child,vm));
            if(IsDisposed)return;
            if(!child){
                vm=unchecked((uint)code)==0x800F080C?HyperVCheck.Missing:await Task.Run(()=>HyperVCheck.Probe());
                if(IsDisposed)return;
                if(code==3010){status.Text=HyperVCheck.Restart.Guidance;return;}
                if(code!=0){status.Text=HyperVCheck.Error(code);return;}
                if(vm!=HyperVCheck.Installed){status.Text="系统尚未确认安装完成。请按系统提示操作，再重新检测。";return;}
                status.Text="Hyper-V 组件已安装。";
                if(authorized())await RefreshVM();
                return;
            }
            if(code!=0 || !MachineSetup.ChildEnabled()){
                status.Text="暂时无法启用 AI 桌面，请联系管理员检查此电脑的设置。仍可在后台浏览网页和处理文件。";return;
            }
            status.Text="AI 桌面已启用，正在连接工作台…";
            if(authorized())await openChild();
        }catch(System.ComponentModel.Win32Exception e){
            if(!IsDisposed)status.Text=e.NativeErrorCode==1223?"已取消系统授权，可稍后重试。":"Windows 未能配置组件（"+e.NativeErrorCode+"）。";
        }catch(Exception e){if(!IsDisposed)status.Text="环境配置未完成。"+e.Message;}
        finally{preparing=false;if(!IsDisposed)ShowState();}
    }
    public void StopJob(){
        if(job!=null)job.Cancel();

    }
    public WorkspaceTools(Func<bool> canUse,Action showBrowser,Func<Task> connectChild,Action showWorkspace) {
        openChild=connectChild;
        authorized=canUse;
        Text="小序 · 独立工作空间";Size=new Size(790,500);MinimumSize=new Size(760,500);
        StartPosition=FormStartPosition.CenterParent;Font=new Font("Microsoft YaHei UI",10);
        BackColor=Color.White;ForeColor=Color.FromArgb(52,69,93);
        var titleFont=new Font(Font.FontFamily,12,FontStyle.Bold);
        var heading=new Label{Dock=DockStyle.Top,Height=45,Padding=new Padding(20,15,0,0),Font=titleFont,Text="后台工作"};
        var message=new Label{Dock=DockStyle.Top,Height=28,Padding=new Padding(21,3,0,0),
            Text="直接在工作台输入「在百度搜索服装」或「在桌面新建两个文本文件」，不占用鼠标和键盘。"};
        var advanced=new Label{Dock=DockStyle.Top,Height=44,Padding=new Padding(20,13,0,0),Font=titleFont,Text="让小序操作软件"};
        var daily=new FlowLayoutPanel{Dock=DockStyle.Top,AutoSize=true,Padding=new Padding(22,6,10,14)};
        var options=new FlowLayoutPanel{Dock=DockStyle.Top,AutoSize=true,Padding=new Padding(22,4,10,4)};
        var footer=new Panel{Dock=DockStyle.Bottom,Height=86,BackColor=environment.BackColor};
        var actions=new FlowLayoutPanel{Dock=DockStyle.Right,AutoSize=true,WrapContents=false,Padding=new Padding(0,20,12,0)};
        environment.Dock=DockStyle.Fill;environment.Padding=new Padding(22,18,0,4);
        footer.Controls.Add(environment);footer.Controls.Add(actions);
        Func<FlowLayoutPanel,string,Action,Button> add=(area,title,action)=>{
            var b=new Button{Text=title,AutoSize=true,FlatStyle=FlatStyle.Flat,BackColor=Color.White,
                Height=34,Padding=new Padding(6,1,6,1),Margin=new Padding(0,2,10,2),Cursor=Cursors.Hand};
            b.FlatAppearance.BorderColor=Color.FromArgb(194,207,226);
            b.Click+=(s,e)=>{try{action();}catch(Exception problem){status.Text=problem.Message;}};
            area.Controls.Add(b);
            return b;
        };
        add(daily,"查看独立浏览器",showBrowser);
        var export=add(daily,"导出文件清单",async()=>await Inventory());
        var help=new ToolTip();
        help.SetToolTip(export,"将所选文件夹第一层的文件名、大小和校验值保存为 CSV 表格。不会改动原文件。");
        Disposed+=(s,e)=>help.Dispose();
        daily.Controls.Add(cancel);
        cancel.Click+=(s,e)=>{if(job!=null)job.Cancel();};
        settings=add(actions,"高级设置",async()=>{
            expanded=!expanded;
            mode="panel";
            ShowState();Hint(mode);
            if(expanded)await Detect();
        });
        var back=add(actions,"回到工作台",()=>{showWorkspace();Hide();});
        back.BackColor=Color.FromArgb(39,87,190);back.ForeColor=Color.White;
        childButton=add(options,"连接 AI 桌面",async()=>await Configure(true));
        childButton.Visible=!IsolatedWindows.Child&&!IsolatedWindows.Guest;
        check=add(options,"重新检测环境",async()=>await Detect());
        folder=add(options,"打开安装目录",()=>Process.Start(new ProcessStartInfo(Application.StartupPath){UseShellExecute=true}));
        install=add(vmTools,"安装 Hyper-V 组件",async()=>await Configure(false));
        refresh=add(vmTools,"刷新 Hyper-V",async()=>await RefreshVM());
        vmTools.Controls.Add(machines);
        connect=add(vmTools,"连接虚拟机",()=>{
            if(authorized())IsolatedWindows.ConnectVM(machines.SelectedItem as string);
            else status.Text="请先连接本机并记住授权。";
        });
        Controls.Add(status);Controls.Add(vmTools);Controls.Add(options);Controls.Add(advanced);
        Controls.Add(new Panel{Dock=DockStyle.Top,Height=1,BackColor=Color.FromArgb(225,231,241)});
        Controls.Add(inventoryStatus);Controls.Add(daily);Controls.Add(message);Controls.Add(heading);Controls.Add(footer);
        Disposed+=(s,e)=>titleFont.Dispose();
        ShowState();
        Activated+=(s,e)=>ShowState();
        FormClosed+=(s,e)=>StopJob();
        Hint("panel");
    }
    public void Hint(string requested){
        mode=requested;
        if(preparing || refreshing)return;
        if(requested=="vm" && !expanded){
            expanded=true;
            var ignored=Detect();
            return;
        }
        status.Text=mode=="inventory"?"点「导出文件清单」，选择存放文件的文件夹，再选择表格的保存位置。":
          mode=="child"?"请点「连接 AI 桌面」，按提示授权。连接后回到工作台，重新发送刚才的任务。":
          expanded?vm.Guidance:
          "试试在工作台输入「打开记事本」。小序会在另一个桌面操作，你可以继续使用这台电脑。\r\n首次连接需要你授权。两个桌面可以访问相同的文件。";
    }
    async Task RefreshVM() {
        if(refreshing || vm!=HyperVCheck.Installed)return;
        refreshing=true;
        ShowState();
        try {
            if(!authorized())throw new InvalidOperationException();
            machines.Items.Clear();
            var names=await Task.Run(()=>IsolatedWindows.Machines());
            if(IsDisposed)return;
            machines.Items.AddRange(names.Cast<object>().ToArray());
            if(names.Count>0)machines.SelectedIndex=0;
            status.Text=names.Count>0?"选择虚拟机并连接，启动操作由你在控制台确认。":"未发现可用的 Hyper-V 虚拟机。";
        } catch {if(!IsDisposed)status.Text="无法列出虚拟机。请检查设备授权、Hyper-V 组件和当前用户管理权限。";}
        finally {refreshing=false;if(!IsDisposed)ShowState();}
    }
    async Task Inventory(){

        if(job!=null || !authorized()){inventoryStatus.Text="请确认已授权且没有正在导出的清单。";return;}
        inventoryStatus.Text="把文件名、大小和校验值保存为 CSV 表格，只统计第一层，不改动原文件。";
        using(var folder=new FolderBrowserDialog{ShowNewFolderButton=false,Description="选择存放文件的文件夹。只导出这一层文件的清单，不包含子文件夹。"})
        using(var save=new SaveFileDialog{FileName="文件清单-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+".csv",Filter="CSV 表格|*.csv",AddExtension=true}) {
            if(folder.ShowDialog(this)!=DialogResult.OK || save.ShowDialog(this)!=DialogResult.OK || !authorized())return;
            string root=folder.SelectedPath,path=save.FileName;
            var token=new CancellationTokenSource(); job=token;cancel.Visible=cancel.Enabled=true;
            try{
                inventoryStatus.Text="正在后台核对文件内容…";
                int n=await Task.Run(()=>FileInventory.Write(root,path,token.Token));
                if(!IsDisposed)inventoryStatus.Text=n==0?"这一层没有可导出的普通文件，未创建空表。请直接选择存放文件的子文件夹。":"已导出 "+n+" 个文件的清单，可用 Excel 打开。\r\n"+path;
            } catch(OperationCanceledException){if(!IsDisposed)inventoryStatus.Text="已停止，未发布清单。";}
            catch(Exception e){if(!IsDisposed)inventoryStatus.Text="生成失败 · "+e.Message;}
            finally{job=null;token.Dispose();if(!IsDisposed)cancel.Visible=cancel.Enabled=false;}
        }
    }
}

static class FileInventory {
    static void CheckPath(string dir){
        if(!Regex.IsMatch(dir,@"^[A-Za-z]:\\") || new DriveInfo(Path.GetPathRoot(dir)).DriveType!=DriveType.Fixed)
            throw new IOException("只支持本机固定磁盘。");
        for(var p=new DirectoryInfo(dir);p!=null;p=p.Parent)
            if(!p.Exists || (p.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("目录不存在或包含链接。");
    }
    static string Csv(string value) {
        if(Regex.IsMatch(value,@"^\s*[=+@\-]"))value="'"+value;
        return "\""+value.Replace("\"","\"\"")+"\"";
    }
    public static int Write(string root,string target,CancellationToken token){
        CheckPath(root);CheckPath(Path.GetDirectoryName(target));
        if(!String.Equals(Path.GetExtension(target),".csv",StringComparison.OrdinalIgnoreCase) ||
           Path.GetFileName(target).Contains(":") || File.Exists(target))throw new IOException("请使用新的 CSV 文件名。");
        var files=new DirectoryInfo(root).EnumerateFiles().Where(f=>(f.Attributes&
            (FileAttributes.ReparsePoint|FileAttributes.Hidden|FileAttributes.System))==0).Take(5001).ToArray();
        token.ThrowIfCancellationRequested();
        if(files.Length==0)return 0;
        if(files.Length>5000)throw new IOException("单次最多 5000 个文件。");
        string temp=target+"."+Guid.NewGuid().ToString("N")+".tmp";
        var buffer=new byte[1024*128];
        bool created=false;
        try{
            using(var output=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            using(var writer=new StreamWriter(output,new UTF8Encoding(true))){
                created=true;
                writer.WriteLine("文件名,字节数,SHA256");
                foreach(var file in files) {
                    token.ThrowIfCancellationRequested();
                    file.Refresh();
                    if((file.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("文件已变成链接。");
                    using(var hash=SHA256.Create())
                    using(var stream=file.Open(FileMode.Open,FileAccess.Read,FileShare.Read)){
                        int n;
                        while((n=stream.Read(buffer,0,buffer.Length))>0){
                            token.ThrowIfCancellationRequested();
                            hash.TransformBlock(buffer,0,n,buffer,0);
                        }
                        hash.TransformFinalBlock(buffer,0,0);
                        writer.WriteLine(Csv(file.Name)+","+stream.Length+","+BitConverter.ToString(hash.Hash).Replace("-",""));
                    }
                }
            }
            token.ThrowIfCancellationRequested();
            File.Move(temp,target);created=false;return files.Length;
        }finally{if(created && File.Exists(temp))File.Delete(temp);}
    }
    public static void SelfTest(){
        if(Csv("=1+1")!="\"'=1+1\"" || IsolatedWindows.ValidVM("bad\" x") || !IsolatedWindows.ValidVM("AI-01"))
            throw new Exception("Independent workspace input validation failed");
        var root=Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),Guid.NewGuid().ToString("N"))).FullName;
        var target=Path.Combine(root,"out.csv");var sample=Path.Combine(root,"=1.txt");
        try{
            var sub=Directory.CreateDirectory(Path.Combine(root,"nested"));
            File.WriteAllText(Path.Combine(sub.FullName,"inside.txt"),"sample");
            if(Write(root,target,CancellationToken.None)!=0 || File.Exists(target))throw new Exception("Empty inventory should not be published");
            File.WriteAllBytes(sample,new byte[0]);
            if(Write(root,target,CancellationToken.None)!=1||!File.ReadAllText(target).Contains("E3B0C44298FC1C14"))throw new Exception("Inventory failed");
            bool blocked=false;try{Write(root,target,CancellationToken.None);}catch(IOException){blocked=true;}
            if(!blocked)throw new Exception("Inventory overwrote existing target");
        } finally {
            File.Delete(sample);File.Delete(target);
            File.Delete(Path.Combine(root,"nested","inside.txt"));Directory.Delete(Path.Combine(root,"nested"));Directory.Delete(root);
        }
    }
}
}
