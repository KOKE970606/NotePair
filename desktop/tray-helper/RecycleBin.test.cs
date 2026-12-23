// 用假时钟、内存文件和替身查询核对回收站，不枚举桌面、不访问系统回收站。
using System;
using System.IO;
using System.Collections.Generic;

static class RecycleBinTest
{
    static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException("回收站状态约定不符");
    }

    public static void Verify()
    {
        Require(TrayHelper.IsRecycleBinParse("::{645FF040-5081-101B-9F08-00AA002F954E}"));
        Require(TrayHelper.IsRecycleBinParse("::{645ff040-5081-101b-9f08-00aa002f954e}"));
        Require(!TrayHelper.IsRecycleBinParse("C:\\Desktop\\回收站"));
        Require(!TrayHelper.IsRecycleBinParse("C:\\Desktop\\Recycle Bin"));
        Require(!TrayHelper.IsRecycleBinParse("C:\\Desktop\\回收站.lnk"));
        Require(!TrayHelper.IsRecycleBinParse(@"C:\Desktop\{645FF040-5081-101B-9F08-00AA002F954E}.txt"));
        Require(!TrayHelper.IsRecycleBinParse(@"::{645FF040-5081-101B-9F08-00AA002F954E}\child"));
        Require(!TrayHelper.IsRecycleBinParse("::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"));
        Require(!TrayHelper.IsRecycleBinParse(""));
        Require(TrayHelper.RecycleBinEmptyFromCount(0, 0) == true);
        Require(TrayHelper.RecycleBinEmptyFromCount(0, 3) == false);
        Require(TrayHelper.RecycleBinEmptyFromCount(-1, 0) == null);
        Require(TrayHelper.RecycleBinEmptyFromCount(1, 0) == null);
        Require(TrayHelper.RecycleBinEmptyFromCount(0, -2) == null);
        string empty = TrayHelper.RecycleCacheFile("Q:\\cache", "abcd", true);
        string full = TrayHelper.RecycleCacheFile("Q:\\cache", "abcd", false);
        Require(empty.EndsWith("abcd-v2-empty.png", StringComparison.OrdinalIgnoreCase));
        Require(full.EndsWith("abcd-v2-full.png", StringComparison.OrdinalIgnoreCase));
        Require(!string.Equals(empty, full, StringComparison.OrdinalIgnoreCase));
        Require(Path.GetFileName(empty) != "回收站-v2.png");
        Cache(empty, full);
        Watch();
    }

    static void Cache(string empty, string full)
    {
        var icons = new TrayHelper.RecycleIcons();
        var files = new HashSet<string>();
        int writes = 0;
        bool fail = true;
        Func<bool?, string> get = state => icons.Get(@"Q:\cache", "abcd", state, files.Contains, (value, name) =>
        {
            if (value.HasValue && fail) return false;
            Require(files.Add(name));
            writes++;
            return true;
        });
        string cold = get(true);
        Require(cold == @"Q:\cache\abcd-v2.png" && get(null) == cold && writes == 1);
        fail = false;
        Require(get(true) == empty && get(null) == empty);
        fail = true;
        Require(get(false) == empty && !files.Contains(full));
        fail = false;
        Require(get(false) == full && get(null) == full);
        Require(get(false) == full && get(true) == empty && get(false) == full && writes == 3);
    }

    sealed class Tick : IDisposable
    {
        public Action fire;
        public int ms;
        public bool disposed;
        public void Dispose() { disposed = true; }
    }

    static void Watch()
    {
        int queries = 0, changes = 0;
        bool? state = true;
        Action during = null;
        Tick tick = null;
        var watch = new TrayHelper.RecycleWatch(delegate
        {
            queries++;
            if (during != null) during();
            return state;
        }, () => changes++, (fire, ms) =>
        {
            Require(tick == null || tick.disposed);
            return tick = new Tick { fire = fire, ms = ms };
        });
        watch.Listed(false);
        watch.Start();
        watch.Changed();
        Require(tick == null);
        watch.Listed(true);
        tick.fire();
        Require(queries == 1 && changes == 1 && watch.Empty == true);

        // 先通知后落地。1000 次通知合成两次查询，只有空满发生改变才通知主进程。
        for (int i = 0; i < 1000; i++) watch.Changed();
        Require(tick.ms == 180);
        tick.fire();
        Require(queries == 2 && changes == 1 && tick.ms == 850);
        state = false;
        tick.fire();
        Require(queries == 3 && changes == 2 && watch.Empty == false);
        watch.Changed();
        tick.fire();
        tick.fire();
        Require(queries == 5 && changes == 2 && tick.disposed);
        state = null;
        watch.Changed();
        tick.fire();
        Require(watch.Empty == false && changes == 2);
        state = true;
        tick.fire();
        Require(watch.Empty == true && changes == 3);

        // 注销后迟到的回调、运行中重挂，都不能覆盖后续查询或取消新计时器。
        watch.Changed();
        Tick old = tick;
        watch.Stop();
        watch.Start();
        old.fire();
        Require(old.disposed && !tick.disposed && queries == 7);
        state = false;
        during = delegate { watch.Stop(); watch.Start(); };
        tick.fire();
        Require(changes == 3 && queries == 8 && !tick.disposed);
        during = null;
        tick.fire();
        Require(changes == 4 && queries == 9 && watch.Empty == false);
        watch.Stop();
        watch.Changed();
        Require(tick.disposed);
    }
}
