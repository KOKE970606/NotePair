// 仅 node --test-name-pattern="模拟接收端" tray-helper.test.cjs --ole 执行。在私有桌面启动测试进程，
// 不切换桌面、不控制系统鼠标。真实 Shell 拖放，按键和光标命中使用替身。
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class IsolatedDrop
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Startup {
        public int size;
        public string reserved, desktop, title;
        public int x, y, w, h, cols, rows, fill, flags;
        public short show, count;
        public IntPtr data, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateDesktop(string name, IntPtr dev, IntPtr mode, uint flags, uint access, IntPtr sa);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr h, int kind, StringBuilder value, int size, out int bytes);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string exe, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, IntPtr env, string cwd, ref Startup start, out ProcessInfo info);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out int code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    static bool IsPrivate(string expected) {
        var name = new StringBuilder(128);
        int bytes;
        return expected.StartsWith("NotePairTest-") &&
            GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, name, 256, out bytes) &&
            name.ToString() == expected;
    }

    internal static int Run(string[] args) {
        if (args[1] != "--ole") return Receive(args[0], args[1]);
        string name = "NotePairTest-" + Guid.NewGuid().ToString("N");
        var desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x1ff, IntPtr.Zero);
        if (desktop == IntPtr.Zero) return 10;
        try {
            var start = new Startup { size = Marshal.SizeOf(typeof(Startup)), desktop = name };
            string exe = Application.ExecutablePath;
            var cmd = new StringBuilder("\"" + exe + "\" \"" + args[0] + "\" " + name);
            ProcessInfo child;
            if (!CreateProcess(exe, cmd, IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero,
                args[0], ref start, out child)) return 11;
            try {
                int code;
                return WaitForSingleObject(child.process, 15000) == 0 &&
                    GetExitCodeProcess(child.process, out code) ? code : 12;
            } finally { CloseHandle(child.thread); CloseHandle(child.process); }
        } finally { CloseDesktop(desktop); }
    }

    static volatile int mode, drops;
    static volatile bool entered, moved;
    static int Receive(string dir, string desktop) {
        if (!IsPrivate(desktop)) return 13;
        string file = Path.Combine(dir, "拖放样本.txt");
        File.WriteAllText(file, "sample");
        using (var window = new Form { StartPosition = FormStartPosition.Manual,
            FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false,
            Bounds = new Rectangle(40, 50, 560, 320), AllowDrop = true }) {
            var target = window.Handle;
            window.DragEnter += (s, e) => {
                if (e.AllowedEffect != DragDropEffects.Copy || !e.Data.GetDataPresent(DataFormats.FileDrop)) return;
                e.Effect = mode == 1 ? DragDropEffects.None : DragDropEffects.Copy;
                entered = true;
            };
            window.DragOver += (s, e) => {
                e.Effect = mode == 1 ? DragDropEffects.None : DragDropEffects.Copy;
                if (e.X == 184 && e.Y == 133) moved = true;
            };
            window.DragDrop += (s, e) => {
                var paths = (string[])e.Data.GetData(DataFormats.FileDrop);
                if (paths.Length == 1 && paths[0] == file && e.X == 184 && e.Y == 133) drops++;
                e.Effect = DragDropEffects.Copy;
            };
            int result = 14;
            var worker = new Thread(delegate() {
                if (!IsPrivate(desktop)) return;
                for (mode = 0; mode < 4; mode++) {
                    entered = moved = false;
                    bool copied = false;
                    var source = new TrayHelper.FileDragSource(() => true,
                        h => !entered ? h == IntPtr.Zero : mode != 3 && h == target,
                        ok => copied = ok, () => moved ? 0 : 1, () => mode == 2 && moved,
                        () => entered ? new Point(184, 133) : new Point(72, 78));
                    if (!source.Acquire()) return;
                    source.Watch();
                    source.Complete(source.Run(file, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
                    if (!entered || !moved || copied != (mode == 0) || drops != 1 ||
                        source.Outcome != new[] { "copy", "refused", "cancel", "cancel" }[mode]) {
                        result = 20 + mode;
                        return;
                    }
                }
                result = File.ReadAllText(file) == "sample" ? 0 : 24;
            }) { IsBackground = true };
            worker.SetApartmentState(ApartmentState.STA);
            var timer = new System.Windows.Forms.Timer { Interval = 50 };
            var clock = System.Diagnostics.Stopwatch.StartNew();
            timer.Tick += (s, e) => { if (!worker.IsAlive || clock.ElapsedMilliseconds > 10000) window.Close(); };
            window.Shown += (s, e) => { worker.Start(); timer.Start(); };
            Application.Run(window);
            timer.Dispose();
            return result;
        }
    }
}
