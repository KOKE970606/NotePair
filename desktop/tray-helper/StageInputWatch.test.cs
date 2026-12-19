// 仅由 tray-helper.test.cjs 编译。自建透明替身，不挂接桌面，不发送鼠标事件。
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class StageInputTest
{
    const string InputClass = "Chrome_RenderWidgetHostHWND";
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WindowClass
    {
        public uint style;
        public IntPtr proc;
        public int classExtra, windowExtra;
        public IntPtr instance, icon, cursor, brush, menu;
        public string name;
    }
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true)] static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClass(ref WindowClass cls);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string text, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int index, int value);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);

    static readonly IntPtr instance = GetModuleHandle(null);
    static IntPtr Window(IntPtr parent, string cls, bool show = true)
    {
        bool top = parent == IntPtr.Zero;
        IntPtr h = CreateWindowEx(top ? 0x08080080 : 0, cls, "", top ? 0x80000000u : 0x40000000u,
            top ? -32000 : 0, top ? -32000 : 0, 8, 8, parent, IntPtr.Zero, instance, IntPtr.Zero);
        if (h == IntPtr.Zero || (top && !SetLayeredWindowAttributes(h, 0, 0, 2))) throw new Exception("无法创建透明替身");
        if (show) ShowWindow(h, 4);
        return h;
    }

    static void Pump(IntPtr expected, int delay = 120)
    {
        var clock = Stopwatch.StartNew();
        do
        {
            Application.DoEvents();
            if (expected != IntPtr.Zero && IsWindowVisible(expected)) return;
            Thread.Sleep(5);
        } while (clock.ElapsedMilliseconds < (expected == IntPtr.Zero ? delay : 2500));
        if (expected != IntPtr.Zero) throw new Exception("输入子窗未恢复");
    }

    [STAThread]
    static int Main()
    {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        try
        {
            var cls = new WindowClass { name = InputClass, instance = instance, proc = GetProcAddress(GetModuleHandle("user32.dll"), "DefWindowProcW") };
            if (cls.proc == IntPtr.Zero || RegisterClass(ref cls) == 0) throw new Exception("无法注册测试子窗");
            cls.name = "SHELLDLL_DefView";
            if (RegisterClass(ref cls) == 0) throw new Exception("无法注册桌面视图替身");
            var stage = Window(IntPtr.Zero, "Static");
            var other = Window(IntPtr.Zero, "Static");
            var input = Window(stage, InputClass);
            var sibling = Window(stage, "Static");
            var unrelated = Window(other, InputClass);
            using (new TrayHelper.StageInputWatch(stage))
            {
                ShowWindow(unrelated, 0);
                ShowWindow(sibling, 0);
                for (int i = 0; i < 3; ++i)
                {
                    ShowWindow(input, 0);
                    if (IsWindowVisible(input) || !IsWindowVisible(stage)) throw new Exception("未能单独隐藏输入子窗");
                    Pump(input);
                }
                if (IsWindowVisible(unrelated) || IsWindowVisible(sibling)) throw new Exception("误显示了无关窗口");
                ShowWindow(stage, 0);
                ShowWindow(input, 0);
                Pump(IntPtr.Zero);
                if ((GetWindowLong(input, -16) & 0x10000000) != 0 || IsWindowVisible(stage)) throw new Exception("父窗隐藏期间误恢复");
                ShowWindow(stage, 4);
                Pump(input);
                DestroyWindow(input);
                input = Window(stage, InputClass);
                ShowWindow(input, 0);
                Pump(input);
            }
            ShowWindow(input, 0);
            Pump(IntPtr.Zero);
            if (IsWindowVisible(input)) throw new Exception("已解绑仍恢复");
            // 小助手线程卡在其他工作时，显隐通知与窗口计时器都不再分发。替身窗本身继续响应。
            using (var ready = new ManualResetEvent(false))
            using (var release = new ManualResetEvent(false))
            {
                var watcher = new Thread(delegate()
                {
                    using (new TrayHelper.StageInputWatch(stage))
                    {
                        ready.Set();
                        release.WaitOne(10000);
                    }
                });
                watcher.Start();
                try
                {
                    if (!ready.WaitOne(2000)) throw new Exception("监听没有启动");
                    Pump(input);
                    // 模拟下载完成后桌面再排一次图标，第一次恢复附近和已稳定后分别再隐藏一次。
                    ShowWindow(input, 0);
                    Pump(input);
                    Pump(IntPtr.Zero, 1150);
                    SetWindowLong(input, -16, GetWindowLong(input, -16) & ~0x10000000);
                    if (IsWindowVisible(input)) throw new Exception("未模拟出再次隐藏");
                    Pump(input);
                }
                finally { release.Set(); watcher.Join(); }
            }
            DestroyWindow(stage);
            DestroyWindow(other);

            // 全部窗口都留在透明替身下。父窗没有显隐事件，桌面视图也能单独抢到舞台前面。
            var host = Window(IntPtr.Zero, "Static");
            var view = Window(host, "SHELLDLL_DefView");
            stage = Window(host, "Static");
            input = Window(stage, InputClass);
            var foreground = GetForegroundWindow();
            using (new TrayHelper.StageInputWatch(stage, host))
            {
                Pump(IntPtr.Zero);
                SetWindowLong(input, -16, GetWindowLong(input, -16) & ~0x10000000);
                if (IsWindowVisible(input)) throw new Exception("没有清除可见位");
                SetWindowPos(view, IntPtr.Zero, 0, 0, 0, 0, 0x13);
                if (GetWindow(host, 5) != view) throw new Exception("未能模拟桌面视图盖住舞台");
                Pump(IntPtr.Zero, 1500);
                bool missing = !IsWindowVisible(input), behind = GetWindow(host, 5) != stage;
                if (missing || behind) throw new Exception("无显隐通知后仍隐藏=" + missing + "，仍被桌面视图挡住=" + behind);
                DestroyWindow(input);
                input = Window(stage, InputClass, false);
                Pump(input);
                var popup = Window(host, "Static");
                SetWindowPos(popup, IntPtr.Zero, 0, 0, 0, 0, 0x13);
                Pump(IntPtr.Zero, 1300);
                if (GetWindow(host, 5) != popup) throw new Exception("舞台遮挡了无关窗口");
                if (GetForegroundWindow() == host && foreground != host) throw new Exception("修复抢走焦点");
                ShowWindow(host, 0);
                ShowWindow(input, 0);
                Pump(IntPtr.Zero, 1300);
                if ((GetWindowLong(input, -16) & 0x10000000) != 0) throw new Exception("宿主隐藏时不应干预");
                ShowWindow(host, 4);
                Pump(input);
            }
            ShowWindow(input, 0);
            SetWindowPos(view, IntPtr.Zero, 0, 0, 0, 0, 0x13);
            Pump(IntPtr.Zero, 1300);
            if (IsWindowVisible(input) || GetWindow(host, 5) != view) throw new Exception("解除后仍触发修复");
            DestroyWindow(host);
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
}
