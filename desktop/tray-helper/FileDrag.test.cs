// 独立 STA 测试。按接收应用读 OLE 的方式检查 CF_HDROP，不创建窗口、写剪贴板或实际投放。
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Windows.Forms;

static class FileDragTest
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern uint DragQueryFile(IntPtr handle, uint index, StringBuilder name, int length);
    [DllImport("ole32.dll")] static extern void ReleaseStgMedium(ref STGMEDIUM medium);

    static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException("文件拖放约定不符");
    }

    static void Receive(string file)
    {
        var data = (System.Runtime.InteropServices.ComTypes.IDataObject)TrayHelper.FileOffer(file);
        // 确保小助手交给 Shell 的对象能保留跟手图所需的原生私有格式。
        Require(Marshal.IsComObject(data));
        var format = new FORMATETC {
            cfFormat = 15, dwAspect = DVASPECT.DVASPECT_CONTENT, lindex = -1, tymed = TYMED.TYMED_HGLOBAL
        };
        Require(data.QueryGetData(ref format) == 0);
        STGMEDIUM medium;
        data.GetData(ref format, out medium);
        try
        {
            Require(DragQueryFile(medium.unionmember, uint.MaxValue, null, 0) == 1);
            var path = new StringBuilder(1024);
            Require(DragQueryFile(medium.unionmember, 0, path, path.Capacity) > 0);
            Require(path.ToString() == file);
        }
        finally { ReleaseStgMedium(ref medium); }
    }

    static void Reject(Action action)
    {
        try { action(); }
        catch (InvalidOperationException) { return; }
        throw new InvalidOperationException("错误枚举被当作完整桌面");
    }

    static void Listing()
    {
        Require(TrayHelper.CompleteListing(() => TrayHelper.CheckedCount(0, 0), i => null).Count == 0);
        Reject(() => TrayHelper.CheckedCount(-1, 0));
        Reject(() => TrayHelper.CheckedCount(1, 0));
        Reject(() => TrayHelper.CheckedCount(0, -1));
        Reject(() => TrayHelper.CheckedCount(0, 2001));
        Func<int, TrayHelper.DeskItem> read = i => new TrayHelper.DeskItem { key = "k" + i, parse = "p" + i };
        Require(TrayHelper.CompleteListing(() => 2, read).Count == 2);
        Reject(() => TrayHelper.CompleteListing(() => 2, i => i == 0 ? read(i) : null));
        Reject(() => TrayHelper.CompleteListing(() => 2, i => read(0)));
        Reject(() => TrayHelper.CompleteListing(() => 1, i => new TrayHelper.DeskItem()));
        int count = 0;
        Reject(() => TrayHelper.CompleteListing(() => count++, read));
    }

    static void NativeSource()
    {
        int replies = 0;
        Action<bool> reply = copied => { Require(!copied); replies++; };
        var old = new TrayHelper.FileDragSource(() => true, h => true, reply);
        var next = new TrayHelper.FileDragSource(() => true, h => true, reply);
        var last = new TrayHelper.FileDragSource(() => true, h => true, reply);
        // 不启动拖动和窗口，仅在本线程查询 COM 接口并模拟 OLE 的决策序列。
        IntPtr iface = Marshal.GetComInterfaceForObject(old, typeof(IFileDropSource));
        Require(iface != IntPtr.Zero);
        var iid = typeof(IFileDropSourceNotify).GUID;
        IntPtr notify;
        Require(Marshal.QueryInterface(iface, ref iid, out notify) == 0);
        Marshal.Release(notify);
        Marshal.Release(iface);
        Require(TrayHelper.ValidDropHit(null, "SysDragImage", true, true, true));
        Require(TrayHelper.ValidDropHit(null, "DragImage", true, true, true));
        Require(!TrayHelper.ValidDropHit(null, "SysDragImage", false, true, true));
        Require(!TrayHelper.ValidDropHit(null, "DragImage", true, false, true));
        Require(!TrayHelper.ValidDropHit(null, "tooltips_class32", true, true, true));
        Require(!TrayHelper.ValidDropHit("desktop", "WorkerW", true, true, true));
        Require(TrayHelper.ValidDropHit("external", "CabinetWClass", false, false, true));
        Require(!TrayHelper.ValidDropHit("external", "CabinetWClass", true, false, true));
        Require(!TrayHelper.ValidDropHit("external", "Chrome_WidgetWin_1", true, true, false));
        Require(TrayHelper.ValidDropHit("external", "Chrome_WidgetWin_1", true, true, true));
        Require(TrayHelper.ValidDropHit(null, "SysDragImage", true, true, false));
        Require(TrayHelper.FileDragSource.MousePosition(new System.Drawing.Point(-340, -42)).Value.ToInt32() ==
            ((-42 << 16) | (-340 & 0xffff)));
        Require(!TrayHelper.FileDragSource.MousePosition(null).HasValue);
        Require(!TrayHelper.FileDragSource.MousePosition(new System.Drawing.Point(33000, 23)).HasValue);
        Require(old.Acquire() && !next.Acquire());
        Require(old.GiveFeedback(1) == 0x40102);
        Require(TrayHelper.FileDragSource.Copied(0x40100, DragDropEffects.Copy));
        Require(TrayHelper.FileDragSource.Copied(0x40100, DragDropEffects.Copy | DragDropEffects.Scroll));
        Require(!TrayHelper.FileDragSource.Copied(0x40101, DragDropEffects.Copy));
        Require(!TrayHelper.FileDragSource.Copied(0x40100, DragDropEffects.Move | DragDropEffects.Copy));
        Require(!TrayHelper.FileDragSource.Copied(0x40100, DragDropEffects.Link));
        Require(!TrayHelper.FileDragSource.Copied(0x40100, DragDropEffects.None));
        Require(old.Decide(false, 1, true, false) == 0);
        old.Poll(16000, true, false);
        Require(replies == 1 && next.Acquire());
        Require(old.Decide(false, 0, false, true) == 0x40101);
        old.Complete(true);
        Require(!last.Acquire() && replies == 1);
        Require(next.Decide(false, 1, true, true) == 0);
        Require(next.Decide(false, 0, false, false) == 0x40101);
        Require(next.Decide(false, 0, false, true) == 0x40101);
        next.Complete(false);
        Require(last.Acquire());
        last.Poll(40, false, false);
        last.Poll(80, true, false);
        Require(last.Decide(false, 1, true, true) == 0x40101 && replies == 3);
        var drop = new TrayHelper.FileDragSource(() => true, h => true, reply);
        Require(drop.Acquire());
        // 源窗口的按下不在新线程队列里，首帧不应永久取消。
        Require(drop.Decide(false, 0, true, true) == 0);
        Require(drop.Decide(false, 1 | 4, true, true) == 0);
        Require(drop.Decide(false, 1, false, true) == 0);
        Require(drop.Decide(false, 4, false, true) == 0x40100);
        Require(drop.Decide(false, 0, false, true) == 0x40101);
        drop.Poll(16000, false, false);
        Require(replies == 4);
        var detached = new TrayHelper.FileDragSource(() => false, h => true, reply);
        Require(detached.QueryContinueDrag(false, 0) == 0x40101);
        Require(detached.Decide(false, 3, true, true) == 0x40101);
    }

    [STAThread]
    static int Main(string[] args)
    {
        try {
            if (args.Length > 1) return IsolatedDrop.Run(args);
            Verify(args);
            RecycleBinTest.Verify();
            RenameTest.Verify(args[0]);
            return 0;
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
    }

    static void Verify(string[] args)
    {
        Listing();
        NativeSource();
        Require(TrayHelper.RootTarget("WorkerW", 0) == "desktop");
        Require(TrayHelper.RootTarget("Progman", 0x08000000) == "desktop");
        Require(TrayHelper.RootTarget("CabinetWClass", 0) == "external");
        Require(TrayHelper.RootTarget("Chrome_WidgetWin_1", 0) == "external");
        Require(TrayHelper.RootTarget("Floating", 0x08000000) == null);
        Require(TrayHelper.RootTarget("Floating", 0x20) == null);
        foreach (string cls in new[] { "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "NotifyIconOverflowWindow",
            "tooltips_class32", "#32768", "TaskListThumbnailWnd", "SysDragImage", "SysShadow" })
            Require(TrayHelper.RootTarget(cls, 0) == null);
        Require(TrayHelper.AllowedFileEffect == DragDropEffects.Copy);
        Require(TrayHelper.IsDesktopHost("Progman") && TrayHelper.IsDesktopHost("WorkerW"));
        Require(!TrayHelper.IsDesktopHost("CabinetWClass") && !TrayHelper.IsDesktopHost("ChatWindow"));
        Require(TrayHelper.CanStartDrag(50, true, true));
        Require(!TrayHelper.CanStartDrag(50, false, true) && !TrayHelper.CanStartDrag(50, true, false));
        Require(!TrayHelper.CanStartDrag(251, true, true) && !TrayHelper.CanStartDrag(-1, true, true));
        Require(TrayHelper.GuardDrop(DragAction.Drop, false, true) == DragAction.Drop);
        Require(TrayHelper.GuardDrop(DragAction.Drop, false, false) == DragAction.Cancel);
        Require(TrayHelper.GuardDrop(DragAction.Drop, true, true) == DragAction.Cancel);
        Require(TrayHelper.GuardDrop(DragAction.Cancel, false, true) == DragAction.Cancel);
        Require(TrayHelper.GuardDrop(DragAction.Continue, false, false) == DragAction.Continue);
        // 计时器先看见松手，正常的 OLE Drop 随后到达。接收方耗时不再受源端时限影响。
        var normal = new TrayHelper.FileDragGuard();
        Require(!normal.Cancel(200, false, false));
        Require(normal.Next(DragAction.Drop, 250, false, false, true) == DragAction.Drop);
        Require(!normal.Cancel(130000, true, true));
        var release = new TrayHelper.FileDragGuard();
        Require(!release.Cancel(200, false, false) && !release.Cancel(699, false, false));
        Require(release.Cancel(700, false, false));
        Require(release.Next(DragAction.Drop, 710, false, false, true) == DragAction.Cancel);
        var again = new TrayHelper.FileDragGuard();
        Require(!again.Cancel(200, false, false) && again.Cancel(260, true, false));
        Require(again.Next(DragAction.Drop, 300, false, false, true) == DragAction.Cancel);
        var escape = new TrayHelper.FileDragGuard();
        Require(escape.Cancel(5, true, true));
        Require(escape.Next(DragAction.Drop, 10, false, false, true) == DragAction.Cancel);
        var timeout = new TrayHelper.FileDragGuard();
        Require(!timeout.Cancel(15999, true, false) && timeout.Cancel(16000, true, false));
        Require(timeout.Next(DragAction.Drop, 16001, false, false, true) == DragAction.Cancel);
        Require(TrayHelper.FileOffer(args[0]) == null);
        foreach (string name in new[] { "今日 文件.png", "便签 快捷方式.lnk" })
        {
            string path = Path.Combine(args[0], name);
            Require(TrayHelper.FileOffer(path) == null);
            File.WriteAllText(path, "原始内容");
            Receive(path);
            Require(File.ReadAllText(path) == "原始内容");
        }
    }
}
