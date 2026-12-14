using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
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
    public static EventWaitHandle ParentLink(){
        uint session;
        if(!WTSGetChildSessionId(out session)||session==UInt32.MaxValue||session==(uint)Process.GetCurrentProcess().SessionId)return null;
        return new EventWaitHandle(true,EventResetMode.ManualReset,Link(session));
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
    public void ConnectLocal(){
        object raw=GetOcx();
        var ext=(IChildSettings)raw;
        object yes=true;
        ext.SetProperty("ConnectToChildSession",ref yes);
        dynamic client=raw;
        client.Server="localhost";
        client.DesktopWidth=1280;client.DesktopHeight=800;
        dynamic policy=client.AdvancedSettings7;
        policy.RedirectClipboard=false;
        policy.RedirectDrives=false;
        policy.RedirectPrinters=false;
        policy.RedirectSmartCards=false;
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
    Form session;
    bool refreshing, preparing, detecting;
    string mode="panel";
    HyperVCheck vm=HyperVCheck.Checking;
    readonly Button install, refresh, connect, check;
    readonly Label environment=new Label {Dock=DockStyle.Bottom,Height=78,Padding=new Padding(14,10,14,8),BackColor=Color.FromArgb(240,245,251)};
    void ShowState(){
        bool ready=vm==HyperVCheck.Installed;
        install.Visible=vm.Features!=null && !IsolatedWindows.Child && !IsolatedWindows.Guest;
        refresh.Visible=machines.Visible=connect.Visible=ready;
        if(!ready)machines.Items.Clear();
        check.Enabled=install.Enabled=refresh.Enabled=!preparing && !detecting && !refreshing;
        connect.Enabled=check.Enabled && machines.SelectedIndex>=0;
        try {
            environment.Text="网页环境  "+(String.IsNullOrEmpty(MachineSetup.WebVersion())?"待配置":"已就绪")+"     ·     修图与剪辑  "+
                (LocalPythonRunner.IsEnvInstalling?"配置中":LocalPythonRunner.IsEnvReady?"已就绪":"连接后自动准备")+
                "\r\n可选功能     Windows 子会话  "+(MachineSetup.ChildEnabled()?"已启用":"未启用")+
                "     ·     Hyper-V  "+vm.Label;
        }catch{environment.Text="部分系统状态暂时不可用。Hyper-V  "+vm.Label;}
    }
    async Task Detect(){
        if(detecting || preparing || refreshing)return;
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
            if(child && MachineSetup.ChildEnabled()){OpenChild();return;}
            string action=child?"启用 Windows 子会话。该功能会更改本机设置，子会话共享当前账户的文件权限。":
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
                status.Text="Windows 未能启用子会话，请管理员核对系统支持和设备策略。仍可使用独立浏览器和后台文件操作。";return;
            }
            status.Text="子会话已启用。";
            if(authorized())OpenChild();
        }catch(System.ComponentModel.Win32Exception e){
            if(!IsDisposed)status.Text=e.NativeErrorCode==1223?"已取消系统授权，可稍后重试。":"Windows 未能配置组件（"+e.NativeErrorCode+"）。";
        }catch(Exception e){if(!IsDisposed)status.Text="环境配置未完成。"+e.Message;}
        finally{preparing=false;if(!IsDisposed)ShowState();}
    }
    public void StopJob(){
        if(job!=null)job.Cancel();
        if(session!=null&&!session.IsDisposed)session.Close();
    }
    public WorkspaceTools(Func<bool> canUse,Action showBrowser) {
        authorized=canUse;
        Text="小序 · 独立工作空间";Size=new Size(760,440);MinimumSize=new Size(660,440);
        StartPosition=FormStartPosition.CenterParent;Font=new Font("Microsoft YaHei UI",10);
        BackColor=Color.White;ForeColor=Color.FromArgb(52,69,93);
        var titleFont=new Font(Font.FontFamily,12,FontStyle.Bold);
        var heading=new Label{Dock=DockStyle.Top,Height=45,Padding=new Padding(20,15,0,0),Font=titleFont,Text="后台工作"};
        var message=new Label{Dock=DockStyle.Top,Height=28,Padding=new Padding(21,3,0,0),
            Text="浏览网页、创建文本文件和生成清单都不需要开启子会话或安装 Hyper-V。"};
        var advanced=new Label{Dock=DockStyle.Top,Height=44,Padding=new Padding(20,13,0,0),Font=titleFont,Text="独立桌面（可选）"};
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
        add(daily,"选择目录并生成清单",async()=>await Inventory());
        daily.Controls.Add(cancel);
        cancel.Click+=(s,e)=>{if(job!=null)job.Cancel();};
        check=add(actions,"重新检测环境",async()=>await Detect());
        check.BackColor=Color.FromArgb(39,87,190);check.ForeColor=Color.White;
        add(actions,"打开安装目录",()=>Process.Start(new ProcessStartInfo(Application.StartupPath){UseShellExecute=true}));
        add(options,"连接 Windows 子会话",async()=>await Configure(true));
        install=add(options,"安装 Hyper-V 组件",async()=>await Configure(false));
        refresh=add(options,"刷新 Hyper-V",async()=>await RefreshVM());
        options.Controls.Add(machines);
        connect=add(options,"连接虚拟机",()=>{
            if(authorized())IsolatedWindows.ConnectVM(machines.SelectedItem as string);
            else status.Text="请先连接本机并记住授权。";
        });
        Controls.Add(status);Controls.Add(options);Controls.Add(advanced);
        Controls.Add(new Panel{Dock=DockStyle.Top,Height=1,BackColor=Color.FromArgb(225,231,241)});
        Controls.Add(daily);Controls.Add(message);Controls.Add(heading);Controls.Add(footer);
        Disposed+=(s,e)=>titleFont.Dispose();
        ShowState();
        Shown+=async(s,e)=>await Detect();
        FormClosed+=(s,e)=>{StopJob();if(session!=null&&!session.IsDisposed)session.Close();};
        Hint("panel");
    }
    public void Hint(string requested){
        mode=requested;
        if(job!=null || preparing || refreshing)return;
        status.Text=mode=="inventory"?"请选择本机普通文件夹。清单包含第一层文件名、字节数和 SHA-256，只保存到本机。":
          mode=="child"?"请点「连接 Windows 子会话」。待标题显示子会话已识别，在子会话内运行「启动子会话接单.cmd」并单独配对授权。":
          vm.Guidance;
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
    void OpenChild(){
        bool enabled;
        if(!authorized()||IsolatedWindows.Child||IsolatedWindows.Guest)throw new InvalidOperationException("请从已授权的主机发起连接。");
        if(!IsolatedWindows.WTSIsChildSessionsEnabled(out enabled)||!enabled)
            throw new InvalidOperationException("Windows 子会话未启用或不受支持。请由管理员配置后再试。");
        if(session!=null&&!session.IsDisposed){session.Activate();return;}
        var display=new ChildDisplay();
        var form=new Form{Text="小序 · Windows 子会话 · 在此单独打开小序并连接",ClientSize=new Size(1280,840),AutoScroll=true};
        var viewOnly=new CheckBox{Dock=DockStyle.Top,Height=40,Text="仅查看，禁止向此窗口转发键鼠（完成配对后勾选）"};
        viewOnly.CheckedChanged+=(s,e)=>display.Enabled=!viewOnly.Checked;
        form.Controls.Add(display);form.Controls.Add(viewOnly);
        EventWaitHandle link=null;
        var bridge=new System.Windows.Forms.Timer { Interval=800 };
        bridge.Tick+=(s,e)=>{
            if(link==null) {
                try {
                    link=IsolatedWindows.ParentLink();
                    if(link!=null) {link.Set();form.Text="子会话已识别 · 在窗口中运行「启动子会话接单.cmd」";}
                } catch { form.Text="无法核对会话，请重新连接"; }
            }
        };
        form.FormClosing+=(s,e)=>{
            bridge.Dispose();if(link!=null){link.Reset();link.Dispose();}
            try{display.End();}catch(InvalidOperationException){}catch(System.Runtime.InteropServices.InvalidComObjectException){}
        };
        session=form;
        try{ form.Show();display.ConnectLocal();bridge.Start(); }
        catch{form.Close();throw new InvalidOperationException("本机子会话连接失败，请检查系统策略及远程桌面组件。");}
    }
    async Task Inventory(){
        if(job!=null || !authorized()){status.Text="请确认已授权且没有正在生成的清单。";return;}
        using(var folder=new FolderBrowserDialog{ShowNewFolderButton=false,Description="选择要生成清单的本机目录，不含子文件夹"})
        using(var save=new SaveFileDialog{FileName="文件清单-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+".csv",Filter="CSV 表格|*.csv",AddExtension=true}) {
            if(folder.ShowDialog(this)!=DialogResult.OK || save.ShowDialog(this)!=DialogResult.OK || !authorized())return;
            string root=folder.SelectedPath,path=save.FileName;
            var token=new CancellationTokenSource(); job=token;cancel.Visible=cancel.Enabled=true;
            try{
                status.Text="正在后台核对文件内容…";
                int n=await Task.Run(()=>FileInventory.Write(root,path,token.Token));
                if(!IsDisposed)status.Text="已生成 "+n+" 条清单记录。文件保存在 "+path;
            } catch(OperationCanceledException){if(!IsDisposed)status.Text="已停止，未发布清单。";}
            catch(Exception e){if(!IsDisposed)status.Text="生成失败 · "+e.Message;}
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
            File.WriteAllBytes(sample,new byte[0]);
            if(Write(root,target,CancellationToken.None)!=1||!File.ReadAllText(target).Contains("E3B0C44298FC1C14"))throw new Exception("Inventory failed");
            bool blocked=false;try{Write(root,target,CancellationToken.None);}catch(IOException){blocked=true;}
            if(!blocked)throw new Exception("Inventory overwrote existing target");
        } finally { File.Delete(sample);File.Delete(target);Directory.Delete(root); }
    }
}
}
