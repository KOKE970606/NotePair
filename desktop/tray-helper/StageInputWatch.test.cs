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

    static readonly IntPtr instance = GetModuleHandle(null);
    static IntPtr Window(IntPtr parent, string cls)
    {
        bool top = parent == IntPtr.Zero;
        IntPtr h = CreateWindowEx(top ? 0x08080080 : 0, cls, "", top ? 0x80000000u : 0x40000000u,
            top ? -32000 : 0, top ? -32000 : 0, 8, 8, parent, IntPtr.Zero, instance, IntPtr.Zero);
        if (h == IntPtr.Zero || (top && !SetLayeredWindowAttributes(h, 0, 0, 2))) throw new Exception("无法创建透明替身");
        ShowWindow(h, 4);
        return h;
    }

    static void Pump(IntPtr expected)
    {
        var clock = Stopwatch.StartNew();
        do
        {
            Application.DoEvents();
            if (expected != IntPtr.Zero && IsWindowVisible(expected)) return;
            Thread.Sleep(5);
        } while (clock.ElapsedMilliseconds < (expected == IntPtr.Zero ? 120 : 2000));
        if (expected != IntPtr.Zero) throw new Exception("输入子窗未恢复");
    }

    [STAThread]
    static int Main()
    {
        try
        {
            var cls = new WindowClass { name = InputClass, instance = instance, proc = GetProcAddress(GetModuleHandle("user32.dll"), "DefWindowProcW") };
            if (cls.proc == IntPtr.Zero || RegisterClass(ref cls) == 0) throw new Exception("无法注册测试子窗");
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
            DestroyWindow(stage);
            DestroyWindow(other);
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
}
