// 豆豆熊的键盘和鼠标计数小助手：只数次数，永远不记按的是哪个键。
//
// - 算一下：按下一个键（含 Alt 组合键）、按下鼠标左键或右键。
// - 不算：按住不放时系统自动连发的「按下」（内存里记着「这个键还按着」，松开前只算一次；
//   这个状态不落盘、不输出）；由软件模拟出来的按键和点击（远程控制、连点器）。
// - 输出：每 0.2 秒有新的就往标准输出写一行「键盘次数 鼠标次数」（这 0.2 秒里新增的）。
// - 豆豆熊退出、标准输入关掉时自己退出，不留钩子。
//
// 用 Windows 自带的 .NET 编译器编：scripts\build-keycount.ps1。
using System;
using System.Runtime.InteropServices;
using System.Threading;

static class KeyCount
{
    const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;
    const int WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_SYSKEYDOWN = 0x0104, WM_SYSKEYUP = 0x0105;
    const int WM_LBUTTONDOWN = 0x0201, WM_RBUTTONDOWN = 0x0204;
    const int LLKHF_INJECTED = 0x10, LLMHF_INJECTED = 0x01;

    [StructLayout(LayoutKind.Sequential)]
    struct KBDLLHOOKSTRUCT { public int vkCode, scanCode, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct MSLLHOOKSTRUCT { public int x, y, mouseData, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int x, y; }

    delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint thread, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    static readonly bool[] held = new bool[256];
    static int keys, clicks;
    static IntPtr keyHook, mouseHook;
    // 委托要一直留着，不然会被回收，钩子就断了。
    static readonly HookProc keyProc = OnKey, mouseProc = OnMouse;

    static IntPtr OnKey(int code, IntPtr wParam, IntPtr lParam)
    {
        if (code >= 0)
        {
            int message = wParam.ToInt32();
            var info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            int vk = info.vkCode & 0xff;
            if (message == WM_KEYDOWN || message == WM_SYSKEYDOWN)
            {
                if ((info.flags & LLKHF_INJECTED) == 0 && !held[vk]) Interlocked.Increment(ref keys);
                held[vk] = true;
            }
            else if (message == WM_KEYUP || message == WM_SYSKEYUP) held[vk] = false;
        }
        return CallNextHookEx(keyHook, code, wParam, lParam);
    }

    static IntPtr OnMouse(int code, IntPtr wParam, IntPtr lParam)
    {
        if (code >= 0)
        {
            int message = wParam.ToInt32();
            if (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN)
            {
                var info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                if ((info.flags & LLMHF_INJECTED) == 0) Interlocked.Increment(ref clicks);
            }
        }
        return CallNextHookEx(mouseHook, code, wParam, lParam);
    }

    static int Main()
    {
        IntPtr module = GetModuleHandle(null);
        keyHook = SetWindowsHookEx(WH_KEYBOARD_LL, keyProc, module, 0);
        mouseHook = SetWindowsHookEx(WH_MOUSE_LL, mouseProc, module, 0);
        if (keyHook == IntPtr.Zero || mouseHook == IntPtr.Zero)
        {
            Console.Out.WriteLine("fail");
            Console.Out.Flush();
            return 1;
        }
        Console.Out.WriteLine("ready");
        Console.Out.Flush();

        uint loop = GetCurrentThreadId();
        // 每 0.2 秒把新增的次数写出去。
        var flush = new Timer(_ =>
        {
            int k = Interlocked.Exchange(ref keys, 0), m = Interlocked.Exchange(ref clicks, 0);
            if (k == 0 && m == 0) return;
            try { Console.Out.WriteLine(k + " " + m); Console.Out.Flush(); }
            catch { PostThreadMessage(loop, 0x0012, IntPtr.Zero, IntPtr.Zero); }
        }, null, 200, 200);
        // 豆豆熊关掉标准输入（退出了）就结束消息循环。
        var watch = new Thread(() =>
        {
            try { while (Console.In.Read() >= 0) { } } catch { }
            PostThreadMessage(loop, 0x0012, IntPtr.Zero, IntPtr.Zero); // WM_QUIT
        });
        watch.IsBackground = true;
        watch.Start();

        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
        flush.Dispose();
        UnhookWindowsHookEx(keyHook);
        UnhookWindowsHookEx(mouseHook);
        return 0;
    }
}
