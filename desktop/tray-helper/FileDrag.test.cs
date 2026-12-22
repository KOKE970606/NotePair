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

    [STAThread]
    static void Main(string[] args)
    {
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
        Require(!timeout.Cancel(109999, true, false) && timeout.Cancel(110000, true, false));
        Require(timeout.Next(DragAction.Drop, 110001, false, false, true) == DragAction.Cancel);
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
