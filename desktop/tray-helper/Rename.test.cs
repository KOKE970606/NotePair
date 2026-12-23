// 只在测试给出的临时目录里真实改名，不碰用户桌面和收纳关系。
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class RenameTest
{
    static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException("桌面项目改名约定不符");
    }

    static string IndexOf(string path)
    {
        uint volume;
        string index = TrayHelper.ReadRenameIndex(path, out volume);
        Require(!string.IsNullOrEmpty(index) && index != "0");
        return index;
    }

    static string Rename(string path, string name, out string next)
    {
        string index = IndexOf(path);
        string error = TrayHelper.RenameDiskItem(path, name, index, out next);
        if (error == null)
        {
            Require(index == IndexOf(next));
            // Windows 默认忽略大小写，File.Exists 无法证明盘上的名字确实改了。
            Require(Array.IndexOf(Directory.GetFileSystemEntries(Path.GetDirectoryName(path)), next) >= 0);
        }
        return error;
    }

    static void VerifyShortcut(string dir)
    {
        string target = Path.Combine(dir, "目标.txt");
        string shortcut = Path.Combine(dir, "指向.lnk");
        File.WriteAllText(target, "目标原文");
        string targetIndex = IndexOf(target);
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        try
        {
            dynamic link = shell.CreateShortcut(shortcut);
            try { link.TargetPath = target; link.Save(); }
            finally { Marshal.FinalReleaseComObject(link); }
            string original = Convert.ToBase64String(File.ReadAllBytes(shortcut));
            string next;
            Require(Rename(shortcut, "指向新.lnk", out next) == null);
            Require(!File.Exists(shortcut));
            Require(original == Convert.ToBase64String(File.ReadAllBytes(next)));
            dynamic renamed = shell.CreateShortcut(next);
            try { Require(string.Equals((string)renamed.TargetPath, target, StringComparison.OrdinalIgnoreCase)); }
            finally { Marshal.FinalReleaseComObject(renamed); }
            Require(IndexOf(target) == targetIndex && File.ReadAllText(target) == "目标原文");
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    static void VerifyCollision(string dir)
    {
        string[] paths = { Path.Combine(dir, "先.txt"), Path.Combine(dir, "后.txt") };
        string[] errors = new string[2];
        var workers = new Thread[2];
        using (var start = new Barrier(2))
        {
            for (int i = 0; i < workers.Length; i++)
            {
                int slot = i;
                File.WriteAllText(paths[slot], paths[slot]);
                string index = IndexOf(paths[slot]);
                workers[i] = new Thread(() => {
                    string next;
                    start.SignalAndWait();
                    errors[slot] = TrayHelper.RenameDiskItem(paths[slot], "争用.txt", index, out next);
                });
            }
            foreach (Thread worker in workers) worker.Start();
            foreach (Thread worker in workers) worker.Join();
        }
        int winner = errors[0] == null ? 0 : 1;
        int loser = 1 - winner;
        Require(errors[winner] == null && errors[loser] == "exists");
        Require(!File.Exists(paths[winner]) && File.ReadAllText(Path.Combine(dir, "争用.txt")) == paths[winner]);
        Require(File.ReadAllText(paths[loser]) == paths[loser]);
    }

    public static void Verify(string dir)
    {
        // 连越界输入的上一级也在测试进程分配的临时目录内。
        dir = Directory.CreateDirectory(Path.Combine(dir, "rename")).FullName;
        Require(TrayHelper.RenameNameError("") == "empty");
        Require(TrayHelper.RenameNameError(".") == "dot");
        Require(TrayHelper.RenameNameError("..") == "dot");
        Require(TrayHelper.RenameNameError("a/b") == "char");
        Require(TrayHelper.RenameNameError("a:b") == "char");
        Require(TrayHelper.RenameNameError("CON") == "reserved");
        Require(TrayHelper.RenameNameError("com1.txt") == "reserved");
        Require(TrayHelper.RenameNameError("LPT².草稿.txt") == "reserved");
        Require(TrayHelper.RenameNameError("NUL .txt") == "reserved");
        Require(TrayHelper.RenameNameError("CONOUT$.txt") == "reserved");
        Require(TrayHelper.RenameNameError("\uD83D.txt") == "char");
        Require(TrayHelper.RenameNameError("🐻.txt") == null);
        Require(TrayHelper.RenameNameError("尾点.") == "trail");
        Require(TrayHelper.RenameNameError("尾空 ") == "trail");
        Require(TrayHelper.RenameNameError(new string('a', 256)) == "long");
        Require(TrayHelper.RenameNameError("海边 笔记.txt") == null);

        string file = Path.Combine(dir, "海边.txt");
        File.WriteAllText(file, "原文");
        string next;
        Require(TrayHelper.RenameDiskItem(file + ":stream", "湖边.txt", IndexOf(file), out next) == "bad path");
        Require(Rename(file, "..\\越界.txt", out next) == "char");
        Require(Rename(file, new string('x', 255), out next) == "long");
        foreach (string invalid in new[] { null, "", "0", "0" + IndexOf(file), "+1", "18446744073709551616" })
            Require(TrayHelper.RenameDiskItem(file, "湖边.txt", invalid, out next) == "stale");
        Require(Rename(file, "湖边.txt", out next) == null);
        Require(File.ReadAllText(next) == "原文");
        Require(!File.Exists(file));

        string dotted = Path.Combine(dir, "归档.2026.草稿.txt");
        File.WriteAllText(dotted, "多点");
        Require(Rename(dotted, "归档.2026.定稿.txt", out next) == null);
        Require(File.ReadAllText(next) == "多点");

        string folder = Path.Combine(dir, "旧夹.点");
        Directory.CreateDirectory(folder);
        File.WriteAllText(Path.Combine(folder, "内.txt"), "夹内");
        Require(Rename(folder, "新夹.点", out next) == null);
        Require(File.ReadAllText(Path.Combine(next, "内.txt")) == "夹内");

        string noExt = Path.Combine(dir, "README");
        File.WriteAllText(noExt, "说明");
        Require(Rename(noExt, "ReadMe", out next) == null);
        Require(File.ReadAllText(next) == "说明");

        string mixed = Path.Combine(dir, "CaseName.txt");
        File.WriteAllText(mixed, "大小写");
        Require(Rename(mixed, "casename.txt", out next) == null);
        Require(File.Exists(next));
        Require(File.ReadAllText(next) == "大小写");

        string keep = Path.Combine(dir, "保留.txt");
        string clash = Path.Combine(dir, "冲突.txt");
        File.WriteAllText(keep, "甲");
        File.WriteAllText(clash, "乙");
        Require(Rename(keep, "冲突.txt", out next) == "exists");
        Require(File.ReadAllText(keep) == "甲");
        Require(File.ReadAllText(clash) == "乙");
        VerifyCollision(dir);

        string locked = Path.Combine(dir, "占用.txt");
        File.WriteAllText(locked, "锁");
        string lockedIndex = IndexOf(locked);
        using (var hold = new FileStream(locked, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            Require(TrayHelper.RenameDiskItem(locked, "占用后.txt", lockedIndex, out next) == "busy");
            hold.Position = 0;
            Require(new StreamReader(hold).ReadToEnd() == "锁");
        }

        string gone = Path.Combine(dir, "将换.txt");
        File.WriteAllText(gone, "旧");
        string oldIndex = IndexOf(gone);
        string moved = Path.Combine(dir, "另存旧件.txt");
        File.Move(gone, moved);
        File.WriteAllText(gone, "新替换");
        Require(IndexOf(gone) != oldIndex);
        Require(TrayHelper.RenameDiskItem(gone, "换后.txt", oldIndex, out next) == "stale");
        Require(!File.Exists(Path.Combine(dir, "换后.txt")));
        Require(File.ReadAllText(gone) == "新替换" && File.ReadAllText(moved) == "旧");

        VerifyShortcut(dir);

        string frozen = Path.Combine(dir, "只读.txt");
        File.WriteAllText(frozen, "只读原文");
        File.SetAttributes(frozen, FileAttributes.ReadOnly);
        string frozenError = Rename(frozen, "只读后.txt", out next);
        Require(frozenError == null || frozenError == "denied");
        string frozenNow = frozenError == null ? next : frozen;
        Require(File.Exists(frozenNow));
        File.SetAttributes(frozenNow, FileAttributes.Normal);
        Require(File.ReadAllText(frozenNow) == "只读原文");
        if (frozenError != null) Require(!File.Exists(Path.Combine(dir, "只读后.txt")));
    }
}
