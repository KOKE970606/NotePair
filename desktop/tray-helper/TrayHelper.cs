// 手账熊的桌面收纳盒小助手。
//
// 只做这些事：读桌面图标、抽出带透明通道的图标、临时藏起或放回系统桌面图标、
// 把窗口挂到桌面那一层、用系统自己的方式打开和弹出右键菜单。
// 收纳本身不搬文件。外拖只向目标提供文件的复制操作，不改剪贴板；外部文件拖进盒子可建快捷方式。
// 不写注册表。退出或标准输入关掉时，只恢复本次藏过的图标。
//
// 图标和坐标走 IShellWindows → IFolderView。高清图走 SHGetImageList，不用 IShellItemImageFactory。
// 也不去读 explorer 的内存。x64 下 STRRET 必须是 272 字节。
//
// 用 Windows 自带的编译器编：scripts\build-tray-helper.ps1。
using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using Clipboard = System.Windows.Forms.Clipboard;
using Forms = System.Windows.Forms;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

[ComVisible(true), Guid("00000121-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileDropSource
{
    [PreserveSig] int QueryContinueDrag([MarshalAs(UnmanagedType.Bool)] bool escape, uint keys);
    [PreserveSig] int GiveFeedback(uint effect);
}

[ComVisible(true), Guid("0000012B-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileDropSourceNotify
{
    [PreserveSig] int DragEnterTarget(IntPtr hwnd);
    [PreserveSig] int DragLeaveTarget();
}

static class TrayHelper
{
    const int SWC_DESKTOP = 8;
    const int SWFO_NEEDDISPATCH = 1;
    const uint SVGIO_ALLVIEW = 2;
    const uint SHGFI_PIDL = 0x8;
    const uint SHGFI_SYSICONINDEX = 0x4000;
    const int SHIL_EXTRALARGE = 2;
    const int SHIL_JUMBO = 4;
    const int ILD_TRANSPARENT = 1;
    const int SW_HIDE = 0;
    const int SW_SHOWNOACTIVATE = 4;
    const int SW_SHOW = 5;
    const uint GA_PARENT = 1;
    const uint GA_ROOT = 2;
    const uint GW_CHILD = 5;
    const int GWLP_HWNDPARENT = -8;
    const int GWL_EXSTYLE = -20;
    const int GWL_STYLE = -16;
    const int WS_VISIBLE = 0x10000000;
    const int WS_EX_APPWINDOW = 0x00040000;
    const int WS_EX_TOOLWINDOW = 0x00000080;
    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOMOVE = 0x0002;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_FRAMECHANGED = 0x0020;
    const uint CMF_EXPLORE = 0x4;
    const uint TPM_RETURNCMD = 0x0100;
    const uint TPM_RIGHTBUTTON = 0x0002;
    const uint CMIC_MASK_UNICODE = 0x00004000;
    const uint CMIC_MASK_PTINVOKE = 0x20000000;
    const uint WM_CANCELMODE = 0x001F;
    const uint WM_APP = 0x8000;
    const uint WM_STDIN_EOF = 0x8001;
    const uint WM_SHELLCHANGE = 0x8002;
    const int GWLP_WNDPROC = -4;
    const int SHCNRF_ShellLevel = 0x0002;
    const int SHCNRF_NewDelivery = 0x8000;
    // 新建、删除、改名、更新项目和目录。只订阅回收站的命名空间。
    const int RecycleEvents = 0x1 | 0x2 | 0x4 | 0x8 | 0x10 | 0x1000 | 0x2000 | 0x20000;
    const int SIID_RECYCLER = 31;
    const int SIID_RECYCLERFULL = 32;
    const uint SHGSI_SYSICONINDEX = 0x4000;
    const string RecycleBinClsid = "645FF040-5081-101B-9F08-00AA002F954E";
    const uint DELETE = 0x00010000;
    const uint FILE_READ_ATTRIBUTES = 0x0080;
    const uint FILE_SHARE_READ_WRITE = 0x00000003;
    const uint FILE_SHARE_ALL = 0x00000007;
    const uint OPEN_EXISTING = 3;
    const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
    const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
    const int FileRenameInfo = 3;
    static readonly IntPtr InvalidHandle = new IntPtr(-1);
    const int WS_POPUP = unchecked((int)0x80000000);
    const int WS_EX_LAYERED = 0x00080000;
    const uint LWA_ALPHA = 2;
    const uint SEE_MASK_IDLIST = 0x00000004;
    const uint FO_DELETE = 0x0003;
    const ushort FOF_ALLOWUNDO = 0x0040;
    const ushort FOF_WANTNUKEWARNING = 0x4000;

    static readonly IntPtr HWND_TOP = IntPtr.Zero;
    static readonly IntPtr HWND_BOTTOM = new IntPtr(1);
    static readonly object gate = new object();
    static readonly Queue<string> inbox = new Queue<string>();
    static readonly Dictionary<long, AttachState> attached = new Dictionary<long, AttachState>();
    static StreamWriter stdout;
    static uint mainThread;
    static IntPtr menuHwnd;
    static bool hidDesktop;
    static int drainDepth;
    static volatile bool inContextMenu;
    static FileDragSource draggingFile;
    static IImageList jumboList;
    static IImageList extraList;
    static uint shellNotifyId;
    static IntPtr prevMenuProc;
    static NotifyProc menuProcKeep;
    static readonly RecycleWatch recycleWatch = new RecycleWatch(QueryRecycleEmpty,
        delegate { WriteRaw("{\"type\":\"shell-change\"}"); });
    static readonly RecycleIcons recycleIcons = new RecycleIcons();

    delegate IntPtr NotifyProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct SHQUERYRBINFO
    {
        public int cbSize;
        public long i64Size;
        public long i64NumItems;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHSTOCKICONINFO
    {
        public uint cbSize;
        public IntPtr hIcon;
        public int iSysImageIndex;
        public int iIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szPath;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SHChangeNotifyEntry
    {
        public IntPtr pidl;
        public bool recursive;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BY_HANDLE_FILE_INFORMATION
    {
        public uint dwFileAttributes;
        public uint ftCreationLow, ftCreationHigh, ftAccessLow, ftAccessHigh, ftWriteLow, ftWriteHigh;
        public uint dwVolumeSerialNumber;
        public uint nFileSizeHigh, nFileSizeLow, nNumberOfLinks, nFileIndexHigh, nFileIndexLow;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int x, y; }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHFILEOPSTRUCT
    {
        public IntPtr hwnd;
        public uint wFunc;
        public IntPtr pFrom;
        public IntPtr pTo;
        public ushort fFlags;
        [MarshalAs(UnmanagedType.Bool)] public bool fAnyOperationsAborted;
        public IntPtr hNameMappings;
        public IntPtr lpszProgressTitle;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam, lParam;
        public uint time;
        public int x, y;
    }

    // x64 上 uType 后面要对齐到 8，整个结构是 272。写成 264 会踩坏栈。
    [StructLayout(LayoutKind.Explicit, Size = 272)]
    struct STRRET
    {
        [FieldOffset(0)] public uint uType;
        [FieldOffset(8)] public IntPtr pOleStr;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHFILEINFO
    {
        public IntPtr hIcon;
        public int iIcon;
        public uint dwAttributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ICONINFO
    {
        public bool fIcon;
        public uint xHotspot;
        public uint yHotspot;
        public IntPtr hbmMask;
        public IntPtr hbmColor;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BITMAP
    {
        public int bmType;
        public int bmWidth;
        public int bmHeight;
        public int bmWidthBytes;
        public ushort bmPlanes;
        public ushort bmBitsPixel;
        public IntPtr bmBits;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BITMAPINFOHEADER
    {
        public uint biSize;
        public int biWidth;
        public int biHeight;
        public ushort biPlanes;
        public ushort biBitCount;
        public uint biCompression;
        public uint biSizeImage;
        public int biXPelsPerMeter;
        public int biYPelsPerMeter;
        public uint biClrUsed;
        public uint biClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BITMAPINFO
    {
        public BITMAPINFOHEADER bmiHeader;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHELLEXECUTEINFO
    {
        public int cbSize;
        public uint fMask;
        public IntPtr hwnd;
        public string lpVerb;
        public string lpFile;
        public string lpParameters;
        public string lpDirectory;
        public int nShow;
        public IntPtr hInstApp;
        public IntPtr lpIDList;
        public string lpClass;
        public IntPtr hkeyClass;
        public uint dwHotKey;
        public IntPtr hIcon;
        public IntPtr hProcess;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct CMINVOKECOMMANDINFOEX
    {
        public int cbSize;
        public uint fMask;
        public IntPtr hwnd;
        public IntPtr lpVerb;
        public IntPtr lpParameters;
        public IntPtr lpDirectory;
        public int nShow;
        public uint dwHotKey;
        public IntPtr hIcon;
        public IntPtr lpTitle;
        public IntPtr lpVerbW;
        public IntPtr lpParametersW;
        public IntPtr lpDirectoryW;
        public IntPtr lpTitleW;
        public int ptX;
        public int ptY;
    }

    class AttachState
    {
        public IntPtr prevParent;
        public IntPtr prevOwner;
        public int prevExStyle;
        public string mode;
        public StageInputWatch input;
    }

    internal class DeskItem
    {
        public string key, name, parse, icon;
        public int x, y;
        public bool virt;
    }

    [ComImport, Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39"), ClassInterface(ClassInterfaceType.None)]
    class ShellWindows { }

    [ComImport, Guid("85CB6900-4D95-11CF-960C-0080C7F4EE85"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    interface IShellWindows
    {
        int Count { get; }
        [return: MarshalAs(UnmanagedType.IDispatch)]
        object Item([In, Optional] object index);
        [return: MarshalAs(UnmanagedType.IUnknown)]
        object _NewEnum();
        void Register([In, MarshalAs(UnmanagedType.IDispatch)] object pid, int hwnd, int swClass, out int cookie);
        void RegisterPending(int threadId, [In] ref object loc, [In] ref object locRoot, int swClass, out int cookie);
        void Revoke(int cookie);
        void OnNavigate(int cookie, [In] ref object loc);
        void OnActivated(int cookie, bool active);
        [return: MarshalAs(UnmanagedType.IDispatch)]
        object FindWindowSW([In] ref object loc, [In] ref object locRoot, int swClass, out int hwnd, int options);
    }

    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IServiceProvider
    {
        [PreserveSig]
        int QueryService(ref Guid service, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellBrowser
    {
        [PreserveSig] int GetWindow(out IntPtr hwnd);
        [PreserveSig] int ContextSensitiveHelp(bool enter);
        [PreserveSig] int InsertMenusSB(IntPtr menu, IntPtr widths);
        [PreserveSig] int SetMenuSB(IntPtr menu, IntPtr ole, IntPtr active);
        [PreserveSig] int RemoveMenusSB(IntPtr menu);
        [PreserveSig] int SetStatusTextSB(IntPtr text);
        [PreserveSig] int EnableModelessSB(bool enable);
        [PreserveSig] int TranslateAcceleratorSB(IntPtr msg, ushort id);
        [PreserveSig] int BrowseObject(IntPtr pidl, uint flags);
        [PreserveSig] int GetViewStateStream(uint mode, IntPtr stream);
        [PreserveSig] int GetControlWindow(uint id, out IntPtr hwnd);
        [PreserveSig] int SendControlMsg(uint id, uint msg, IntPtr wParam, IntPtr lParam, IntPtr ret);
        [PreserveSig] int QueryActiveShellView([MarshalAs(UnmanagedType.Interface)] out IShellView view);
    }

    [ComImport, Guid("000214E3-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellView
    {
        [PreserveSig] int GetWindow(out IntPtr hwnd);
        [PreserveSig] int ContextSensitiveHelp(bool enter);
        [PreserveSig] int TranslateAccelerator(IntPtr msg);
        [PreserveSig] int EnableModeless(bool enable);
        [PreserveSig] int UIActivate(uint state);
        [PreserveSig] int Refresh();
        [PreserveSig] int CreateViewWindow(IShellView previous, IntPtr folderSettings, IShellBrowser browser, IntPtr rect, out IntPtr hwnd);
        [PreserveSig] int DestroyViewWindow();
        [PreserveSig] int GetCurrentInfo(IntPtr folderSettings);
        [PreserveSig] int AddPropertySheetPages(uint reserved, IntPtr callback, IntPtr param);
        [PreserveSig] int SaveViewState();
        [PreserveSig] int SelectItem(IntPtr pidl, uint flags);
        [PreserveSig] int GetItemObject(uint item, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport, Guid("CDE725B0-CCC9-4519-917E-325D72FAB4CE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFolderView
    {
        [PreserveSig] int GetCurrentViewMode(out uint mode);
        [PreserveSig] int SetCurrentViewMode(uint mode);
        [PreserveSig] int GetFolder(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        [PreserveSig] int Item(int index, out IntPtr pidl);
        [PreserveSig] int ItemCount(uint flags, out int count);
        [PreserveSig] int Items(uint flags, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        [PreserveSig] int GetSelectionMarkedItem(out int index);
        [PreserveSig] int GetFocusedItem(out int index);
        [PreserveSig] int GetItemPosition(IntPtr pidl, out POINT pt);
        [PreserveSig] int GetSpacing(ref POINT pt);
        [PreserveSig] int GetDefaultSpacing(ref POINT pt);
        [PreserveSig] int GetAutoArrange();
        [PreserveSig] int SelectItem(int index, uint flags);
        [PreserveSig] int SelectAndPositionItems(uint count, IntPtr pidls, IntPtr points, uint flags);
    }

    [ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellFolder
    {
        [PreserveSig] int ParseDisplayName(IntPtr hwnd, IntPtr bind, [MarshalAs(UnmanagedType.LPWStr)] string name, out uint eaten, out IntPtr pidl, ref uint attrs);
        [PreserveSig] int EnumObjects(IntPtr hwnd, uint flags, out IntPtr penum);
        [PreserveSig] int BindToObject(IntPtr pidl, IntPtr bind, ref Guid iid, out IntPtr ppv);
        [PreserveSig] int BindToStorage(IntPtr pidl, IntPtr bind, ref Guid iid, out IntPtr ppv);
        [PreserveSig] int CompareIDs(IntPtr param, IntPtr a, IntPtr b);
        [PreserveSig] int CreateViewObject(IntPtr hwnd, ref Guid iid, out IntPtr ppv);
        [PreserveSig] int GetAttributesOf(uint count, IntPtr pidls, ref uint attrs);
        [PreserveSig] int GetUIObjectOf(IntPtr hwnd, uint count, ref IntPtr pidl, ref Guid iid, IntPtr reserved, out IntPtr ppv);
        [PreserveSig] int GetDisplayNameOf(IntPtr pidl, uint flags, ref STRRET name);
        [PreserveSig] int SetNameOf(IntPtr hwnd, IntPtr pidl, [MarshalAs(UnmanagedType.LPWStr)] string name, uint flags, out IntPtr outPidl);
    }

    [ComImport, Guid("000214E4-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IContextMenu
    {
        [PreserveSig] int QueryContextMenu(IntPtr menu, uint index, uint first, uint last, uint flags);
        [PreserveSig] int InvokeCommand(ref CMINVOKECOMMANDINFOEX info);
        [PreserveSig] int GetCommandString(IntPtr cmd, uint type, IntPtr reserved, IntPtr name, uint max);
    }

    [ComImport, Guid("46EB5926-582E-4017-9FDF-E8998DAA0950"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IImageList
    {
        [PreserveSig] int Add(IntPtr image, IntPtr mask, ref int index);
        [PreserveSig] int ReplaceIcon(int index, IntPtr icon, ref int slot);
        [PreserveSig] int SetOverlayImage(int image, int overlay);
        [PreserveSig] int Replace(int index, IntPtr image, IntPtr mask);
        [PreserveSig] int AddMasked(IntPtr image, int mask, ref int index);
        [PreserveSig] int Draw(IntPtr paramsPtr);
        [PreserveSig] int Remove(int index);
        [PreserveSig] int GetIcon(int index, int flags, out IntPtr icon);
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    class CShellLink { }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkW
    {
        [PreserveSig] int GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cchMaxPath, IntPtr pfd, int fFlags);
        [PreserveSig] int GetIDList(out IntPtr ppidl);
        [PreserveSig] int SetIDList(IntPtr pidl);
        [PreserveSig] int GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
        [PreserveSig] int SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        [PreserveSig] int GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
        [PreserveSig] int SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        [PreserveSig] int GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
        [PreserveSig] int SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        [PreserveSig] int GetHotkey(out short pwHotkey);
        [PreserveSig] int SetHotkey(short wHotkey);
        [PreserveSig] int GetShowCmd(out int piShowCmd);
        [PreserveSig] int SetShowCmd(int iShowCmd);
        [PreserveSig] int GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cchIconPath, out int piIcon);
        [PreserveSig] int SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        [PreserveSig] int SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
        [PreserveSig] int Resolve(IntPtr hwnd, int fFlags);
        [PreserveSig] int SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    delegate bool EnumProc(IntPtr hwnd, IntPtr param);
    delegate void WinEventProc(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint thread, uint time);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "FindWindowW")]
    static extern IntPtr FindWindow(string cls, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "FindWindowExW")]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr param);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetClassNameW")]
    static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(POINT point);
    [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out POINT point);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetCapture();
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEventProc callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW", SetLastError = true)] static extern int SetWindowLong(IntPtr hwnd, int index, int value);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)] static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowEx(int exStyle, string cls, string name, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, IntPtr pid);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint attachTo, bool fAttach);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint key, byte alpha, uint flags);
    [DllImport("user32.dll")] static extern IntPtr CreatePopupMenu();
    [DllImport("user32.dll")] static extern bool DestroyMenu(IntPtr menu);
    [DllImport("user32.dll")] static extern int TrackPopupMenuEx(IntPtr menu, uint flags, int x, int y, IntPtr hwnd, IntPtr paramsPtr);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool PeekMessage(out MSG msg, IntPtr hwnd, uint min, uint max, uint remove);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG msg);
    [DllImport("user32.dll", EntryPoint = "PostMessageW")]
    static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint thread, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern void PostQuitMessage(int code);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
    [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
    [DllImport("gdi32.dll")] static extern int GetDIBits(IntPtr hdc, IntPtr bmp, uint start, uint lines, byte[] bits, ref BITMAPINFO info, uint usage);
    [DllImport("gdi32.dll")] static extern int GetObject(IntPtr obj, int size, out BITMAP bmp);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetFileInformationByHandle(IntPtr handle, out BY_HANDLE_FILE_INFORMATION info);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetFileInformationByHandle(IntPtr handle, int cls, IntPtr info, uint size);
    [DllImport("kernel32.dll")] static extern void SetLastError(uint error);
    [DllImport("shell32.dll")] static extern int SHGetFolderLocation(IntPtr hwnd, int csidl, IntPtr token, uint reserved, out IntPtr pidl);
    [DllImport("shell32.dll")] static extern int SHCreateDataObject(IntPtr folder, uint count, IntPtr children,
        IDataObject inner, ref Guid iid, out IDataObject result);
    [DllImport("shell32.dll")] static extern int SHDoDragDrop(IntPtr hwnd, IDataObject data, IFileDropSource source,
        Forms.DragDropEffects effects, out Forms.DragDropEffects result);
    [DllImport("ole32.dll")] static extern void ReleaseStgMedium(ref STGMEDIUM medium);
    [DllImport("shell32.dll")] static extern IntPtr ILCombine(IntPtr abs, IntPtr rel);
    [DllImport("shell32.dll")] static extern void ILFree(IntPtr pidl);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHParseDisplayName(string name, IntPtr bind, out IntPtr pidl, uint attrsIn, out uint attrsOut);
    [DllImport("shell32.dll")] static extern int SHBindToParent(IntPtr pidl, ref Guid iid, out IntPtr folder, out IntPtr child);
    [DllImport("shell32.dll", EntryPoint = "SHGetFileInfoW", CharSet = CharSet.Unicode)]
    static extern IntPtr SHGetFileInfoPidl(IntPtr pidl, uint attrs, ref SHFILEINFO info, uint cb, uint flags);
    [DllImport("shell32.dll", EntryPoint = "SHGetFileInfoW", CharSet = CharSet.Unicode)]
    static extern IntPtr SHGetFileInfoPath(string path, uint attrs, ref SHFILEINFO info, uint cb, uint flags);
    [DllImport("shell32.dll")] static extern int SHGetImageList(int list, ref Guid iid, out IImageList ppv);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHQueryRecycleBinW(string root, ref SHQUERYRBINFO info);
    [DllImport("shell32.dll")] static extern int SHGetStockIconInfo(int siid, uint flags, ref SHSTOCKICONINFO info);
    [DllImport("shell32.dll")] static extern uint SHChangeNotifyRegister(IntPtr hwnd, int sources, int events, uint msg, int entries, ref SHChangeNotifyEntry entry);
    [DllImport("shell32.dll")] static extern bool SHChangeNotifyDeregister(uint id);
    [DllImport("shell32.dll")] static extern IntPtr SHChangeNotification_Lock(IntPtr change, uint pid, out IntPtr items, out int events);
    [DllImport("shell32.dll")] static extern bool SHChangeNotification_Unlock(IntPtr handle);
    [DllImport("shell32.dll")] static extern bool ILIsEqual(IntPtr a, IntPtr b);
    [DllImport("shell32.dll")] static extern int SHGetKnownFolderIDList(ref Guid folder, uint flags, IntPtr token, out IntPtr pidl);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CallWindowProc(IntPtr prev, IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetDoubleClickTime();
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ShellExecuteEx(ref SHELLEXECUTEINFO info);
    [DllImport("shell32.dll", EntryPoint = "SHFileOperationW", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref SHFILEOPSTRUCT lpFileOp);
    [DllImport("shlwapi.dll", EntryPoint = "StrRetToBufW", CharSet = CharSet.Unicode)]
    static extern int StrRetToBuf(ref STRRET str, IntPtr pidl, StringBuilder buf, uint chars);

    [STAThread]
    static int Main()
    {
        stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        stdout.AutoFlush = true;
        AppDomain.CurrentDomain.ProcessExit += delegate { RestoreDesktopIcons(); };
        AppDomain.CurrentDomain.UnhandledException += delegate { RestoreDesktopIcons(); };
        try { SetProcessDPIAware(); } catch { }
        mainThread = GetCurrentThreadId();
        MSG warm;
        PeekMessage(out warm, IntPtr.Zero, 0, 0, 0);
        menuHwnd = CreateWindowEx(WS_EX_TOOLWINDOW | WS_EX_LAYERED, "Static", "DouBearTrayHelper", WS_POPUP, -32000, -32000, 1, 1, IntPtr.Zero, IntPtr.Zero, GetModuleHandle(null), IntPtr.Zero);
        if (menuHwnd != IntPtr.Zero) SetLayeredWindowAttributes(menuHwnd, 0, 0, LWA_ALPHA);
        HookMenuWindow();
        var reader = new Thread(ReadStdin);
        reader.IsBackground = true;
        reader.Start();
        WriteRaw("{\"type\":\"ready\"}");
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            if (msg.message == WM_APP) Drain();
            else if (msg.message == WM_STDIN_EOF)
            {
                Cleanup();
                PostQuitMessage(0);
            }
            else
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }
        }
        Cleanup();
        if (menuHwnd != IntPtr.Zero) DestroyWindow(menuHwnd);
        return 0;
    }

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    static void ReadStdin()
    {
        try
        {
            var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            string line;
            while ((line = reader.ReadLine()) != null)
            {
                lock (inbox) inbox.Enqueue(line);
                if (inContextMenu && menuHwnd != IntPtr.Zero && line.Contains("\"cmd\":\"quit\""))
                    PostMessage(menuHwnd, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                PostThreadMessage(mainThread, WM_APP, IntPtr.Zero, IntPtr.Zero);
            }
        }
        catch { }
        if (inContextMenu && menuHwnd != IntPtr.Zero)
            PostMessage(menuHwnd, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
        PostThreadMessage(mainThread, WM_STDIN_EOF, IntPtr.Zero, IntPtr.Zero);
    }

    static void Drain()
    {
        if (drainDepth > 0) return;
        drainDepth++;
        try
        {
            while (true)
            {
                string line;
                lock (inbox)
                {
                    if (inbox.Count == 0) break;
                    line = inbox.Dequeue();
                }
                Handle(line);
            }
        }
        finally { drainDepth--; }
    }

    static void Cleanup()
    {
        StopShellWatch();
        RestoreDesktopIcons();
        DetachAll();
    }

    static void RestoreDesktopIcons()
    {
        lock (gate)
        {
            if (!hidDesktop) return;
            IntPtr host;
            IntPtr list;
            FindDesktop(out host, out list);
            if (list == IntPtr.Zero) return;
            ShowWindow(list, SW_SHOW);
            if ((GetWindowLong(list, GWL_STYLE) & WS_VISIBLE) != 0) hidDesktop = false;
        }
    }

    static void FindDesktop(out IntPtr host, out IntPtr list)
    {
        host = IntPtr.Zero;
        list = IntPtr.Zero;
        IntPtr defView = IntPtr.Zero;
        IntPtr progman = FindWindow("Progman", null);
        if (progman != IntPtr.Zero)
        {
            defView = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
            if (defView != IntPtr.Zero) host = progman;
        }
        if (defView == IntPtr.Zero)
        {
            IntPtr foundHost = IntPtr.Zero;
            IntPtr foundDef = IntPtr.Zero;
            EnumWindows(delegate(IntPtr hwnd, IntPtr param)
            {
                var name = new StringBuilder(256);
                if (GetClassName(hwnd, name, name.Capacity) == 0) return true;
                if (name.ToString() != "WorkerW") return true;
                IntPtr child = FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null);
                if (child == IntPtr.Zero) return true;
                foundHost = hwnd;
                foundDef = child;
                return false;
            }, IntPtr.Zero);
            host = foundHost;
            defView = foundDef;
        }
        if (defView == IntPtr.Zero) return;
        list = FindWindowEx(defView, IntPtr.Zero, "SysListView32", "FolderView");
        if (list == IntPtr.Zero) list = FindWindowEx(defView, IntPtr.Zero, "SysListView32", null);
    }

    static bool PrimaryDown()
    {
        // GetAsyncKeyState 看物理按钮，照顾左右键互换的桌面。
        return GetAsyncKeyState(GetSystemMetrics(23) == 0 ? 1 : 2) < 0;
    }

    // 和 WM_MOUSEMOVE 使用同一套逻辑按键。只读物理状态，不向系统模拟按下或松开。
    static int DragButtons()
    {
        bool swapped = GetSystemMetrics(23) != 0;
        return (GetAsyncKeyState(swapped ? 2 : 1) < 0 ? 1 : 0) |
            (GetAsyncKeyState(swapped ? 1 : 2) < 0 ? 2 : 0) |
            (GetAsyncKeyState(16) < 0 ? 4 : 0) | (GetAsyncKeyState(17) < 0 ? 8 : 0) |
            (GetAsyncKeyState(4) < 0 ? 16 : 0) | (GetAsyncKeyState(5) < 0 ? 32 : 0) |
            (GetAsyncKeyState(6) < 0 ? 64 : 0);
    }

    // 舞台挂在 Explorer 下，也有没能挂接时的独立窗口模式。不能用进程名判断：
    // 文件资源管理器窗口同样属于 Explorer，却可以接收拖入。
    static string DragTarget(IntPtr stage, POINT point)
    {
        if (stage == IntPtr.Zero || !IsWindowVisible(stage)) return null;
        lock (gate) if (!attached.ContainsKey(stage.ToInt64())) return null;
        return WindowTarget(stage, WindowFromPhysicalPoint(point));
    }

    static string WindowTarget(IntPtr stage, IntPtr hit)
    {
        if (hit == IntPtr.Zero || hit == GetDesktopWindow() || !IsWindowVisible(hit)) return null;
        var name = new StringBuilder(256);
        for (int depth = 0; depth < 32; depth++)
        {
            if (hit == stage) return "desktop";
            if (GetClassName(hit, name, name.Capacity) == 0) return null;
            string cls = name.ToString();
            if (IsTransientWindow(cls)) return null;
            IntPtr parent = GetAncestor(hit, GA_PARENT);
            if (parent == IntPtr.Zero) return null;
            if (parent == GetDesktopWindow()) return RootTarget(cls, GetWindowLong(hit, GWL_EXSTYLE));
            hit = parent;
        }
        return null;
    }

    internal static bool IsDesktopHost(string root)
    {
        return root == "WorkerW" || root == "Progman";
    }

    // 只认 Explorer 桌面宿主。不把文件管理器里的 SHELLDLL_DefView 当成桌面。
    static bool IsTransientWindow(string cls)
    {
        switch (cls)
        {
            case "Shell_TrayWnd": case "Shell_SecondaryTrayWnd": case "TrayNotifyWnd":
            case "NotifyIconOverflowWindow": case "TopLevelWindowForOverflowXamlIsland":
            case "TaskListThumbnailWnd": case "tooltips_class32": case "#32768":
            case "SysShadow": case "SysDragImage": case "DragImage": case "OleMainThreadWndClass":
                return true;
            default: return false;
        }
    }

    internal static string RootTarget(string cls, int style)
    {
        if (IsDesktopHost(cls)) return "desktop";
        const int transient = 0x08000000 | 0x20; // WS_EX_NOACTIVATE 或 WS_EX_TRANSPARENT
        if (string.IsNullOrEmpty(cls) || IsTransientWindow(cls) || (style & transient) != 0) return null;
        return "external";
    }

    internal static bool ValidDropHit(string hit, string cls, bool notified, bool targetContainsCursor, bool sameRoot)
    {
        // Shell 跟手图偶尔挡住物理命中。仅在 OLE 仍指向光标下的真实应用时忽略这层图。
        bool image = cls == "SysDragImage" || cls == "DragImage";
        if (hit == "desktop") return false;
        if (hit == "external") return !notified || (targetContainsCursor && sameRoot);
        return image && notified && targetContainsCursor;
    }

    static bool OverApplication(IntPtr stage, IntPtr notified)
    {
        POINT point;
        if (!GetPhysicalCursorPos(out point)) return false;
        IntPtr hit = WindowFromPhysicalPoint(point);
        string target = WindowTarget(stage, hit);
        if (notified == IntPtr.Zero) return target == "external";
        var cls = new StringBuilder(256);
        if (hit == IntPtr.Zero || GetClassName(hit, cls, cls.Capacity) == 0) return false;
        // 两者使用同一 STA 的 DPI 坐标系，不能用物理像素直接比虚拟化窗口矩形。
        RECT rect;
        POINT pos;
        bool inside = WindowTarget(stage, notified) == "external" &&
            GetWindowRect(notified, out rect) && GetCursorPos(out pos) &&
            pos.x >= rect.Left && pos.x < rect.Right && pos.y >= rect.Top && pos.y < rect.Bottom;
        // 叠放的两个窗口都能包住落点。不能把文件交给已被挡住的上一个目标。
        IntPtr root = GetAncestor(hit, GA_ROOT);
        return ValidDropHit(target, cls.ToString(), true, inside,
            root != IntPtr.Zero && root == GetAncestor(notified, GA_ROOT));
    }

    // 把 CF_HDROP 交给原生数据对象，Shell 可用 SetData 存放跟手图等私有格式。
    // 不用目标解析快捷方式，不写剪贴板。若系统不支持该对象，仍能传路径。
    internal static IDataObject FileOffer(string file)
    {
        if (!File.Exists(file) || !Path.IsPathRooted(file)) return null;
        var files = new Forms.DataObject();
        files.SetFileDropList(new StringCollection { file });
        var fallback = (IDataObject)files;
        var format = new FORMATETC {
            cfFormat = 15, dwAspect = DVASPECT.DVASPECT_CONTENT, lindex = -1, tymed = TYMED.TYMED_HGLOBAL
        };
        var iid = typeof(IDataObject).GUID;
        IDataObject native;
        if (SHCreateDataObject(IntPtr.Zero, 0, IntPtr.Zero, null, ref iid, out native) != 0 || native == null)
            return fallback;
        STGMEDIUM medium;
        fallback.GetData(ref format, out medium);
        // 原生对象要求接管 STGMEDIUM，只有 SetData 失败时仍由我们释放。
        bool transferred = false;
        try
        {
            native.SetData(ref format, ref medium, true);
            transferred = true;
            return native.QueryGetData(ref format) == 0 ? native : fallback;
        }
        catch (COMException) { return fallback; }
        catch (NotImplementedException) { return fallback; }
        finally { if (!transferred) ReleaseStgMedium(ref medium); }
    }

    internal const Forms.DragDropEffects AllowedFileEffect = Forms.DragDropEffects.Copy;

    internal static bool CanStartDrag(long age, bool held, bool overApp)
    {
        return age >= 0 && age <= 250 && held && overApp;
    }

    internal static Forms.DragAction GuardDrop(Forms.DragAction action, bool escape, bool overApp)
    {
        if (escape || (action == Forms.DragAction.Drop && !overApp)) return Forms.DragAction.Cancel;
        return action;
    }

    internal const int FileDragLimit = 16000;
    // 松手留给 OLE 半秒处理。重新按下不能拿来补投。由 FileDragSource 串行访问。
    internal sealed class FileDragGuard
    {
        long releasedAt = -1;
        bool cancelled;
        bool handedOff;

        internal bool Cancel(long elapsed, bool held, bool escape)
        {
            if (handedOff) return false;
            if (!held && releasedAt < 0) releasedAt = elapsed;
            if (escape || elapsed >= FileDragLimit || (releasedAt >= 0 && (held || elapsed - releasedAt >= 500)))
                cancelled = true;
            return cancelled;
        }

        internal Forms.DragAction Next(Forms.DragAction action, long elapsed, bool held, bool escape, bool overApp)
        {
            if (handedOff || Cancel(elapsed, held, escape)) return Forms.DragAction.Cancel;
            var next = GuardDrop(action, escape, overApp && !held);
            if (next == Forms.DragAction.Drop) handedOff = true;
            if (next == Forms.DragAction.Cancel) cancelled = true;
            return next;
        }
    }

    // STA 等待其他进程时本线程的 Timer 也可能停住。用独立计时器结束过期请求。
    // 每次手势只持有自己的资格。旧 STA 迟到不能投放、解锁下一次或重复回复。
    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    internal sealed class FileDragSource : IFileDropSource, IFileDropSourceNotify
    {
        internal const int Drop = 0x40100, Cancel = 0x40101, DefaultCursors = 0x40102;
        const int OtherButtons = 2 | 16 | 32 | 64;
        readonly FileDragGuard guard = new FileDragGuard();
        readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
        readonly Func<bool> alive;
        readonly Func<IntPtr, bool> overApp;
        IntPtr targetWindow;
        readonly Action<bool> reply;
        Timer watchdog;
        volatile bool ended;
        uint oleThread;
        long lastQuery;
        readonly Func<int> buttons;
        readonly Func<bool> escaped;
        readonly Func<Point?> position;
        internal volatile string Outcome = "start";

        internal FileDragSource(Func<bool> alive, Func<IntPtr, bool> overApp, Action<bool> reply,
            Func<int> buttons = null, Func<bool> escaped = null, Func<Point?> position = null)
        {
            this.alive = alive;
            this.overApp = overApp;
            this.reply = reply;
            this.buttons = buttons ?? DragButtons;
            this.escaped = escaped ?? (() => GetAsyncKeyState(27) < 0);
            this.position = position ?? CursorPoint;
        }

        static Point? CursorPoint()
        {
            POINT pt;
            if (!GetCursorPos(out pt)) return null;
            return new Point(pt.x, pt.y);
        }

        // OLE 直接读取线程消息的坐标。保留左右副屏的负数，超出 WM_MOUSEMOVE 范围时不伪造落点。
        internal static IntPtr? MousePosition(Point? point)
        {
            if (!point.HasValue) return null;
            var p = point.Value;
            if (p.X < short.MinValue || p.X > short.MaxValue || p.Y < short.MinValue || p.Y > short.MaxValue) return null;
            return new IntPtr((p.X & 0xffff) | (p.Y << 16));
        }

        internal bool Acquire()
        {
            return Interlocked.CompareExchange(ref draggingFile, this, null) == null;
        }

        internal void Complete(bool copied)
        {
            lock (guard)
            {
                if (ended) return;
                ended = true;
            }
            if (watchdog != null) watchdog.Dispose();
            if (Interlocked.CompareExchange(ref draggingFile, null, this) == this) reply(copied);
        }

        internal void Poll(long elapsed, bool held, bool abort, int state = 0)
        {
            lock (guard)
            {
                if (ended) return;
                bool stop = elapsed >= FileDragLimit || guard.Cancel(elapsed, held, abort);
                if (stop) Outcome = abort ? "cancel" : "timeout";
                // 后台 STA 可能一直收不到鼠标消息，连 OLE 的首次询问都不会发生。
                // 仅唤醒本次助手线程自己的拖放循环。目标和落点仍由系统在当前光标下选择。
                if (oleThread != 0 && (stop || elapsed - lastQuery >= 16))
                {
                    var point = MousePosition(position());
                    if (point.HasValue || stop)
                        PostThreadMessage(oleThread, 0x0200, new IntPtr(state), point.GetValueOrDefault());
                }
                if (!stop) return;
            }
            Complete(false);
        }

        internal void Watch()
        {
            watchdog = new Timer(delegate
            {
                int state = buttons();
                Poll(clock.ElapsedMilliseconds, (state & 1) != 0, !alive() || escaped() || (state & OtherButtons) != 0, state);
            }, null, 16, 20);
        }

        internal int Decide(bool escape, uint keys, bool held, bool target)
        {
            lock (guard)
            {
                if (ended) return Cancel;
                // 新 STA 不一定收到源窗口的按下。两边都已松开才有资格投放。
                var action = !held && (keys & 1) == 0 ? Forms.DragAction.Drop : Forms.DragAction.Continue;
                bool anotherButton = (keys & OtherButtons) != 0;
                var next = guard.Next(action, clock.ElapsedMilliseconds, held, escape || anotherButton, target);
                if (next == Forms.DragAction.Cancel) Outcome = "cancel";
                if (next == Forms.DragAction.Drop) Outcome = "refused";
                return next == Forms.DragAction.Drop ? Drop : next == Forms.DragAction.Cancel ? Cancel : 0;
            }
        }

        public int QueryContinueDrag(bool escape, uint keys)
        {
            if (ended) return Cancel;
            lock (guard) lastQuery = clock.ElapsedMilliseconds;
            if (escape || !alive() || escaped()) return Decide(true, keys, false, false);
            int physical = buttons();
            bool held = (physical & 1) != 0;
            bool target = !held && (keys & 1) == 0 && overApp(targetWindow);
            return Decide((physical & OtherButtons) != 0, keys, held, target);
        }

        public int GiveFeedback(uint effect) { return DefaultCursors; }
        public int DragEnterTarget(IntPtr hwnd) { targetWindow = hwnd; return 0; }
        public int DragLeaveTarget() { targetWindow = IntPtr.Zero; return 0; }

        internal static bool Copied(int hr, Forms.DragDropEffects effect)
        {
            // 取消时输出参数没有定义。Scroll 只提示滚动，不能把 Move/Link 当成复制成功。
            return hr == Drop && (effect & ~Forms.DragDropEffects.Scroll) == AllowedFileEffect;
        }

        internal bool Run(string file, long at)
        {
            Forms.Application.OleRequired();
            var data = FileOffer(file);
            if (data == null || ended || !alive()) return false;
            if (!overApp(IntPtr.Zero) || escaped()) { Outcome = "cancel"; return false; }
            // 只在本次 STA 的消息循环里放开它自己的捕获，不跨线程夺取鼠标。
            using (var release = new Forms.Timer { Interval = 50 })
            {
                release.Tick += delegate
                {
                    if (!ended) return;
                    var capture = GetCapture();
                    if (capture != IntPtr.Zero && GetWindowThreadProcessId(capture, IntPtr.Zero) == GetCurrentThreadId())
                        ReleaseCapture();
                };
                release.Start();
                if (ended || !CanStartDrag(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - at, (buttons() & 1) != 0, true)) return false;
                // 由 Shell 提供系统跟手图和复制/禁止反馈，不创建抢焦点的预览窗口。
                Forms.DragDropEffects result;
                lock (guard) { if (ended) return false; oleThread = GetCurrentThreadId(); }
                try
                {
                    int hr = SHDoDragDrop(IntPtr.Zero, data, this, AllowedFileEffect, out result);
                    if (!Copied(hr, result)) return false;
                    Outcome = "copy";
                    return true;
                }
                finally { lock (guard) oleThread = 0; }
            }
        }
    }

    static void DragFile(int id, IntPtr stage, string file, long at)
    {
        AttachState owner;
        lock (gate) attached.TryGetValue(stage.ToInt64(), out owner);
        if (owner == null) { ReplyFail(id, "not attached"); return; }
        FileDragSource source = null;
        source = new FileDragSource(delegate
        {
            AttachState current;
            lock (gate) return attached.TryGetValue(stage.ToInt64(), out current) && current == owner && IsWindowVisible(stage);
        }, delegate(IntPtr hwnd) { return OverApplication(stage, hwnd); }, delegate(bool copied)
        {
            try { ReplyOk(id, "\"copied\":" + (copied ? "true" : "false") +
                ",\"outcome\":\"" + (copied ? "copy" : source.Outcome) + "\""); }
            catch (IOException) { }
        });
        if (!source.Acquire()) { ReplyFail(id, "busy"); return; }
        try
        {
            var worker = new Thread(delegate()
            {
                bool copied = false;
                try { copied = source.Run(file, at); }
                catch (Exception ex) { Log(ex.GetType().Name); }
                finally { source.Complete(copied); }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.STA);
            source.Watch();
            worker.Start();
        }
        catch { source.Complete(false); }
    }

    static void Handle(string line)
    {
        JVal root = JVal.Parse(line);
        if (root == null || root.kind != JVal.KObj) return;
        int id = root.Int("id", 0);
        try { Dispatch(id, root.Str("cmd"), root); }
        catch (Exception ex)
        {
            Log(ex.ToString());
            ReplyFail(id, "exception");
        }
    }

    static void Dispatch(int id, string cmd, JVal root)
    {
        if (cmd == "ping") { ReplyOk(id, null); return; }
        if (cmd == "dragTarget")
        {
            var stage = HwndOf(root, "hwnd");
            POINT point;
            if (root.Get("x") != null && root.Get("y") != null)
                point = new POINT { x = root.Int("x", 0), y = root.Int("y", 0) };
            else if (!PrimaryDown() || !GetPhysicalCursorPos(out point)) { ReplyFail(id, "released"); return; }
            ReplyOk(id, "\"target\":" + Js(DragTarget(stage, point)));
            return;
        }
        if (cmd == "dragFile")
        {
            long at;
            if (!long.TryParse(root.Str("at"), out at)) { ReplyFail(id, "expired"); return; }
            DragFile(id, HwndOf(root, "hwnd"), root.Str("parsePath"), at);
            return;
        }
        if (cmd == "quit")
        {
            Cleanup();
            ReplyOk(id, null);
            PostQuitMessage(0);
            return;
        }
        if (cmd == "list")
        {
            List<DeskItem> items = ListItems(root.Str("cacheDir"));
            ReplyOk(id, ItemsJson(items, true) + ",\"doubleClickMs\":" + GetDoubleClickTime().ToString(CultureInfo.InvariantCulture));
            return;
        }
        if (cmd == "setDesktopVisible")
        {
            SetDesktopVisible(id, root.Bool("visible"));
            return;
        }
        if (cmd == "attachDesktopLayer")
        {
            Attach(HwndOf(root, "hwnd"), id, root.Int("x", 0), root.Int("y", 0), root.Int("width", 0), root.Int("height", 0));
            return;
        }
        if (cmd == "detachDesktopLayer")
        {
            Detach(HwndOf(root, "hwnd"), id, true);
            return;
        }
        if (cmd == "ensureStageVisible")
        {
            EnsureStageVisible(HwndOf(root, "hwnd"), id);
            return;
        }
        if (cmd == "copyFiles")
        {
            // 主线程为 STA。系统文件列表保留 .lnk 自身，资源管理器可直接粘贴。
            StringCollection files = new StringCollection();
            foreach (string file in root.Strings("paths"))
            {
                if (!File.Exists(file) && !Directory.Exists(file)) { ReplyFail(id, "missing"); return; }
                files.Add(file);
            }
            if (files.Count == 0) { ReplyFail(id, "empty"); return; }
            Clipboard.SetFileDropList(files);
            ReplyOk(id, null);
            return;
        }
        if (cmd == "clipboardFiles")
        {
            // 仅读文件列表。剪贴板里即使是剪切项目，盒内也只创建副本。
            var names = new List<string>();
            foreach (string file in Clipboard.GetFileDropList()) names.Add(Js(file));
            ReplyOk(id, "\"paths\":[" + string.Join(",", names.ToArray()) + "]");
            return;
        }
        if (cmd == "recycleItem")
        {
            RecycleItem(id, root.Str("parsePath"));
            return;
        }
        if (cmd == "renameItem")
        {
            JVal expected = root.Get("expectedIno");
            if (expected == null || expected.kind != JVal.KStr) { ReplyFail(id, "stale"); return; }
            RenameItem(id, root.Str("parsePath"), root.Str("newName"), expected.s, root.Str("cacheDir"));
            return;
        }
        if (cmd == "createShortcut")
        {
            CreateShortcut(id, root.Str("targetPath"), root.Str("desktopDir"));
            return;
        }
        if (cmd == "launch")
        {
            Launch(id, root.Str("parsePath"));
            return;
        }
        if (cmd == "contextMenu")
        {
            ContextMenu(id, root.Str("parsePath"), root.Int("x", 0), root.Int("y", 0));
            return;
        }
        if (cmd == "resolvePaths")
        {
            List<DeskItem> items = ResolvePaths(root.Strings("paths"), root.Str("cacheDir"));
            ReplyOk(id, ItemsJson(items, false));
            return;
        }
        ReplyFail(id, "unknown");
    }

    static void SetDesktopVisible(int id, bool visible)
    {
        IntPtr host;
        IntPtr list;
        FindDesktop(out host, out list);
        bool found = list != IntPtr.Zero;
        bool wasVisible = false;
        bool nowVisible = false;
        if (found)
        {
            lock (gate)
            {
                wasVisible = ShowWindow(list, visible ? SW_SHOW : SW_HIDE);
                nowVisible = (GetWindowLong(list, GWL_STYLE) & WS_VISIBLE) != 0;
                if (nowVisible) hidDesktop = false;
                else if (!visible && wasVisible) hidDesktop = true;
            }
        }
        ReplyOk(id, "\"found\":" + (found ? "true" : "false") + ",\"visible\":" + (nowVisible ? "true" : "false")
            + ",\"wasVisible\":" + (wasVisible ? "true" : "false"));
    }

    // 只有桌面视图排到舞台前面时才把舞台插回它前面，不越过其他窗口。
    // 只处理成功挂在宿主下面的舞台，绝不把顶层备用窗口提到普通应用上方。
    static bool RestoreDesktopOrder(IntPtr stage, IntPtr host)
    {
        const uint GW_HWNDPREV = 3, SWP_ASYNCWINDOWPOS = 0x4000;
        if (host == IntPtr.Zero || GetAncestor(stage, GA_PARENT) != host || GetWindow(host, GW_CHILD) == stage ||
            !IsWindowVisible(stage)) return false;
        IntPtr view = FindWindowEx(host, IntPtr.Zero, "SHELLDLL_DefView", null);
        if (view == IntPtr.Zero || !IsWindowVisible(view) ||
            FindWindowEx(host, stage, "SHELLDLL_DefView", null) == view) return false;
        IntPtr above = GetWindow(view, GW_HWNDPREV);
        if (above == stage || GetAncestor(stage, GA_PARENT) != host) return false;
        return SetWindowPos(stage, above, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    }

    // 显隐通知负责立即恢复。直接改可见位、换入隐藏的新子窗和桌面视图换层都可能没有通知。
    // 在独立线程低频核对，避免显隐通知和复核一起卡在外壳的消息循环中。正常时不改窗、不查鼠标。
    internal sealed class StageInputWatch : IDisposable
    {
        const uint EVENT_OBJECT_SHOW = 0x8002, EVENT_OBJECT_HIDE = 0x8003;
        readonly IntPtr stage, host;
        readonly uint owner, ownerThread;
        readonly WinEventProc callback;
        readonly System.Threading.Timer timer;
        readonly object checkGate = new object();
        IntPtr hook;
        bool disposed;
        string lastIssue;

        internal StageInputWatch(IntPtr hwnd, IntPtr desktopHost = default(IntPtr))
        {
            stage = hwnd;
            host = desktopHost;
            callback = OnVisibility;
            ownerThread = GetWindowThreadProcessId(hwnd, out owner);
            // 进程和线程为零会扩大到整个桌面，句柄失效时不能订阅。
            if (owner == 0 || ownerThread == 0) return;
            hook = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_HIDE, IntPtr.Zero, callback, owner, ownerThread, 0);
            if (hook == IntPtr.Zero) Log("收纳盒输入子窗显隐通知不可用");
            timer = new System.Threading.Timer(delegate { Check(false); }, null, 1000, 1000);
        }

        void OnVisibility(IntPtr source, uint kind, IntPtr hwnd, int objectId, int childId, uint thread, uint time)
        {
            if (source != hook || hook == IntPtr.Zero || hwnd == IntPtr.Zero || objectId != 0 || childId != 0) return;
            // 父窗重新显示，或它自己的输入子窗被隐藏。忽略工具窗、其他舞台和已销毁的旧子窗。
            bool shown = kind == EVENT_OBJECT_SHOW && hwnd == stage;
            bool hidden = kind == EVENT_OBJECT_HIDE && GetAncestor(hwnd, GA_PARENT) == stage;
            if (shown || (hidden && hwnd == HiddenInput(stage))) Check(true);
        }

        void Check(bool fromEvent)
        {
            // 显隐通知可能与定时复核同时到达。解绑后，排队中的回调也不能改窗。
            if (!Monitor.TryEnter(checkGate)) return;
            try { CheckLocked(fromEvent); }
            finally { Monitor.Exit(checkGate); }
        }

        void CheckLocked(bool fromEvent)
        {
            uint pid;
            if (disposed || GetWindowThreadProcessId(stage, out pid) != ownerThread || pid != owner ||
                !IsWindowVisible(stage) || (host != IntPtr.Zero && GetAncestor(stage, GA_PARENT) != host)) return;
            IntPtr input = FindWindowEx(stage, IntPtr.Zero, "Chrome_RenderWidgetHostHWND", null);
            bool hidden = input != IntPtr.Zero && (GetWindowLong(input, GWL_STYLE) & WS_VISIBLE) == 0;
            if (hidden && GetWindowThreadProcessId(input, out pid) != 0 && pid == owner)
                ShowWindowAsync(input, SW_SHOWNOACTIVATE);
            bool behind = RestoreDesktopOrder(stage, host);
            string issue = hidden && behind ? "both" : behind ? "order" : hidden ? (fromEvent ? "hide" : "hidden")
                : input == IntPtr.Zero ? "missing" : null;
            if (issue == lastIssue) return;
            lastIssue = issue;
            // 退出时主进程可能已经关掉管道，不能让诊断打断解绑和原生图标恢复。
            if (stdout == null) return;
            try { WriteRaw("{\"type\":\"stage-input\",\"state\":" + Js(issue ?? "ready") + "}"); }
            catch (IOException) { }
        }

        public void Dispose()
        {
            lock (checkGate) disposed = true;
            if (timer != null) timer.Dispose();
            IntPtr previous = hook;
            hook = IntPtr.Zero;
            if (previous != IntPtr.Zero) UnhookWinEvent(previous);
        }
    }

    static IntPtr HiddenInput(IntPtr hwnd)
    {
        IntPtr legacy = FindWindowEx(hwnd, IntPtr.Zero, "Chrome_RenderWidgetHostHWND", null);
        return legacy != IntPtr.Zero && (GetWindowLong(legacy, GWL_STYLE) & WS_VISIBLE) == 0 ? legacy : IntPtr.Zero;
    }

    static bool EnsureLegacyChildVisible(IntPtr hwnd)
    {
        if (!IsWindowVisible(hwnd)) return false;
        IntPtr legacy = HiddenInput(hwnd);
        uint parentPid, childPid;
        if (legacy == IntPtr.Zero || GetWindowThreadProcessId(hwnd, out parentPid) == 0 ||
            GetWindowThreadProcessId(legacy, out childPid) == 0 || childPid != parentPid) return false;
        return ShowWindowAsync(legacy, SW_SHOWNOACTIVATE);
    }

    static void EnsureStageVisible(IntPtr hwnd, int id)
    {
        if (hwnd == IntPtr.Zero) { ReplyFail(id, "bad hwnd"); return; }
        bool legacyRestored = EnsureLegacyChildVisible(hwnd);
        IntPtr host;
        IntPtr list;
        FindDesktop(out host, out list);
        bool zRestored = RestoreDesktopOrder(hwnd, host);
        IntPtr input = FindWindowEx(hwnd, IntPtr.Zero, "Chrome_RenderWidgetHostHWND", null);
        uint parentPid, childPid;
        bool inputVisible = input != IntPtr.Zero && IsWindowVisible(input) &&
            GetWindowThreadProcessId(hwnd, out parentPid) != 0 && GetWindowThreadProcessId(input, out childPid) != 0 &&
            parentPid == childPid && GetAncestor(input, GA_PARENT) == hwnd;
        bool hostMismatch = host != IntPtr.Zero && GetAncestor(hwnd, GA_PARENT) != host;
        bool desktopVisible = list != IntPtr.Zero && (GetWindowLong(list, GWL_STYLE) & WS_VISIBLE) != 0;
        ReplyOk(id, "\"inputVisible\":" + (inputVisible ? "true" : "false")
            + ",\"legacyRestored\":" + (legacyRestored ? "true" : "false")
            + ",\"zRestored\":" + (zRestored ? "true" : "false")
            + ",\"hostMismatch\":" + (hostMismatch ? "true" : "false")
            + ",\"desktopVisible\":" + (desktopVisible ? "true" : "false"));
    }

    static void Attach(IntPtr hwnd, int id, int x, int y, int width, int height)
    {
        if (hwnd == IntPtr.Zero) { ReplyFail(id, "bad hwnd"); return; }
        IntPtr host;
        IntPtr list;
        FindDesktop(out host, out list);
        if (host == IntPtr.Zero) { ReplyFail(id, "desktop host not found"); return; }
        long key = hwnd.ToInt64();
        AttachState existing = null;
        lock (gate)
        {
            attached.TryGetValue(key, out existing);
        }
        // 已在当前桌面宿主下就只刷新相对位置和 Z 序，避免反复拆挂透明窗干扰输入和桌面合成。
        // 无 WS_CHILD 位的挂接窗口需要用 GetAncestor(GA_PARENT) 查真实宿主。
        if (existing != null && existing.mode == "setparent" && GetAncestor(hwnd, GA_PARENT) == host)
        {
            if (width > 0 && height > 0)
            {
                int cx = x;
                int cy = y;
                RECT hostRect;
                if (GetWindowRect(host, out hostRect))
                {
                    cx = x - hostRect.Left;
                    cy = y - hostRect.Top;
                }
                SetWindowPos(hwnd, HWND_TOP, cx, cy, width, height, SWP_NOACTIVATE);
            }
            else
            {
                SetWindowPos(hwnd, HWND_TOP, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
            }
            EnsureLegacyChildVisible(hwnd);
            StartShellWatch();
            ReplyOk(id, "\"mode\":\"setparent\",\"reused\":true,\"hostHwnd\":" + Js(host.ToInt64().ToString(CultureInfo.InvariantCulture)));
            return;
        }
        lock (gate)
        {
            if (attached.ContainsKey(key)) Detach(hwnd, id, false);
        }
        var state = new AttachState();
        state.prevExStyle = GetWindowLong(hwnd, GWL_EXSTYLE);
        SetLastError(0);
        IntPtr prev = SetParent(hwnd, host);
        int err = Marshal.GetLastWin32Error();
        if (prev != IntPtr.Zero || err == 0)
        {
            state.mode = "setparent";
            state.prevParent = prev;
            // Progman/WorkerW 铺满全部显示器。先按虚拟桌面相对宿主坐标展开宽高，绕开顶层窗单屏尺寸上限；
            // HWND_TOP 只在这个宿主里面浮到 SHELLDLL_DefView 之上，仍然低于所有普通应用窗口。
            if (width > 0 && height > 0)
            {
                int cx = x;
                int cy = y;
                RECT hostRect;
                if (GetWindowRect(host, out hostRect))
                {
                    cx = x - hostRect.Left;
                    cy = y - hostRect.Top;
                }
                SetWindowPos(hwnd, HWND_TOP, cx, cy, width, height, SWP_NOACTIVATE);
            }
            else
            {
                SetWindowPos(hwnd, HWND_TOP, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
            }
            state.input = new StageInputWatch(hwnd, host);
            lock (gate) attached[key] = state;
            EnsureLegacyChildVisible(hwnd);
            StartShellWatch();
            ReplyOk(id, "\"mode\":\"setparent\",\"hostHwnd\":" + Js(host.ToInt64().ToString(CultureInfo.InvariantCulture)));
            return;
        }
        state.prevOwner = GetWindowLongPtr(hwnd, GWLP_HWNDPARENT);
        SetWindowLongPtr(hwnd, GWLP_HWNDPARENT, host);
        int cleared = (state.prevExStyle & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW;
        SetWindowLong(hwnd, GWL_EXSTYLE, cleared);
        SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_FRAMECHANGED);
        state.mode = "hwndparent";
        state.input = new StageInputWatch(hwnd);
        lock (gate) attached[key] = state;
        EnsureLegacyChildVisible(hwnd);
        StartShellWatch();
        ReplyOk(id, "\"mode\":\"hwndparent\",\"hostHwnd\":" + Js(host.ToInt64().ToString(CultureInfo.InvariantCulture)));
    }

    static void Detach(IntPtr hwnd, int id, bool reply)
    {
        long key = hwnd.ToInt64();
        AttachState state;
        lock (gate)
        {
            if (!attached.TryGetValue(key, out state))
            {
                if (reply) ReplyFail(id, "not attached");
                return;
            }
            attached.Remove(key);
        }
        if (state.input != null) state.input.Dispose();
        bool any;
        lock (gate) any = attached.Count > 0;
        if (!any) StopShellWatch();
        try
        {
            if (state.mode == "setparent") SetParent(hwnd, state.prevParent);
            else
            {
                SetWindowLongPtr(hwnd, GWLP_HWNDPARENT, state.prevOwner);
                SetWindowLong(hwnd, GWL_EXSTYLE, state.prevExStyle);
            }
            SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
        }
        catch (Exception ex) { Log(ex.Message); }
        if (reply) ReplyOk(id, null);
    }

    static void DetachAll()
    {
        List<long> keys;
        lock (gate) keys = new List<long>(attached.Keys);
        for (int i = 0; i < keys.Count; i++) Detach(new IntPtr(keys[i]), 0, false);
    }

    static void Launch(int id, string parsePath)
    {
        if (string.IsNullOrEmpty(parsePath)) { ReplyFail(id, "bad path"); return; }
        IntPtr pidl = IntPtr.Zero;
        try
        {
            var info = new SHELLEXECUTEINFO();
            info.cbSize = Marshal.SizeOf(typeof(SHELLEXECUTEINFO));
            // null 走系统默认动词，和资源管理器双击一样。写死 open 会让一部分 UWP 和特殊快捷方式失败。
            info.lpVerb = null;
            info.nShow = 1;
            info.hwnd = menuHwnd;
            if (IsVirtual(parsePath))
            {
                // ::{CLSID} 塞进 lpFile 会被当成找不到的文件。要交给 Shell 的是 PIDL。
                uint attrs;
                int hr = SHParseDisplayName(parsePath, IntPtr.Zero, out pidl, 0, out attrs);
                if (hr < 0 || pidl == IntPtr.Zero) { ReplyFail(id, "parse"); return; }
                info.fMask = SEE_MASK_IDLIST;
                info.lpIDList = pidl;
            }
            else info.lpFile = parsePath;
            if (!ShellExecuteEx(ref info))
            {
                ReplyFail(id, "shell " + Marshal.GetLastWin32Error().ToString(CultureInfo.InvariantCulture));
                return;
            }
            ReplyOk(id, null);
        }
        finally
        {
            if (pidl != IntPtr.Zero) ILFree(pidl);
        }
    }

    internal static string RenameNameError(string name)
    {
        if (string.IsNullOrEmpty(name)) return "empty";
        if (name == "." || name == "..") return "dot";
        if (name.Length > 255) return "long";
        if (name[name.Length - 1] == '.' || name[name.Length - 1] == ' ') return "trail";
        for (int i = 0; i < name.Length; i++)
        {
            char c = name[i];
            if (c < 32 || "<>:\"/\\|?*".IndexOf(c) >= 0) return "char";
            if (char.IsSurrogate(c))
            {
                if (!char.IsSurrogatePair(name, i)) return "char";
                i++;
            }
        }
        string stem = name;
        int dot = name.IndexOf('.');
        if (dot >= 0) stem = name.Substring(0, dot);
        string upper = stem.TrimEnd(' ').ToUpperInvariant();
        if (upper == "CON" || upper == "PRN" || upper == "AUX" || upper == "NUL" || upper == "CONIN$" || upper == "CONOUT$") return "reserved";
        if (upper.Length == 4 && (upper.StartsWith("COM") || upper.StartsWith("LPT")) && "123456789¹²³".IndexOf(upper[3]) >= 0)
            return "reserved";
        return null;
    }

    static string FileIndex(BY_HANDLE_FILE_INFORMATION info)
    {
        ulong index = ((ulong)info.nFileIndexHigh << 32) | info.nFileIndexLow;
        return index.ToString(CultureInfo.InvariantCulture);
    }

    internal static string ReadRenameIndex(string path, out uint volume)
    {
        volume = 0;
        IntPtr check = CreateFile(path, FILE_READ_ATTRIBUTES, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (check == InvalidHandle || check == IntPtr.Zero) return null;
        try
        {
            BY_HANDLE_FILE_INFORMATION info;
            if (!GetFileInformationByHandle(check, out info) || (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) return null;
            volume = info.dwVolumeSerialNumber;
            return FileIndex(info);
        }
        finally { CloseHandle(check); }
    }

    static string RenameError(int err)
    {
        if (err == 2 || err == 3) return "missing";
        if (err == 5) return "denied";
        if (err == 32 || err == 33) return "busy";
        if (err == 80 || err == 183) return "exists";
        return "rename " + err.ToString(CultureInfo.InvariantCulture);
    }

    static string ApplyRename(IntPtr handle, string dest)
    {
        byte[] name = Encoding.Unicode.GetBytes(dest);
        int size = 20 + name.Length + 2;
        IntPtr buf = Marshal.AllocHGlobal(size);
        try
        {
            for (int i = 0; i < size; i++) Marshal.WriteByte(buf, i, 0);
            Marshal.WriteInt32(buf, 16, name.Length);
            Marshal.Copy(name, 0, new IntPtr(buf.ToInt64() + 20), name.Length);
            // x64 的 ReplaceIfExists、RootDirectory 均保留零。即使目标刚出现，也不允许覆盖。
            if (!SetFileInformationByHandle(handle, FileRenameInfo, buf, (uint)size))
                return RenameError(Marshal.GetLastWin32Error());
            return null;
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    internal static string RenameDiskItem(string parsePath, string newName, string expectedIno, out string nextPath)
    {
        nextPath = "";
        if (!IsDiskPath(parsePath) || parsePath[2] != '\\' || parsePath.IndexOf(':', 2) >= 0
            || parsePath.IndexOf('\0') >= 0 || parsePath.EndsWith("\\", StringComparison.Ordinal)) return "bad path";
        try { if (Path.GetFullPath(parsePath) != parsePath) return "bad path"; }
        catch (PathTooLongException) { return "long"; }
        catch (ArgumentException) { return "bad path"; }
        string error = RenameNameError(newName);
        if (error != null) return error;
        string dir = Path.GetDirectoryName(parsePath);
        if (string.IsNullOrEmpty(dir)) return "bad path";
        nextPath = Path.Combine(dir, newName);
        if (nextPath.Length > 259) return "long";
        // 不共享删除权，核对到改名、复查期间都保留同一个源句柄，不跟随重解析点。
        IntPtr handle = CreateFile(parsePath, DELETE | FILE_READ_ATTRIBUTES, FILE_SHARE_READ_WRITE, IntPtr.Zero, OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (handle == InvalidHandle || handle == IntPtr.Zero) return RenameError(Marshal.GetLastWin32Error());
        try
        {
            BY_HANDLE_FILE_INFORMATION before;
            if (!GetFileInformationByHandle(handle, out before)) return "uncertain";
            if ((before.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) return "reparse";
            // Node 传入 bigint 的十进制原文，直接比较可避免舍入或宽松解析。
            if (expectedIno == "0" || FileIndex(before) != expectedIno) return "stale";
            // 只改大小写也只发一次。不支持时保留原名，不经临时文件中转。
            error = ApplyRename(handle, nextPath);
            if (error != null) return error;
            uint volume;
            if (ReadRenameIndex(nextPath, out volume) != expectedIno || volume != before.dwVolumeSerialNumber) return "uncertain";
            return null;
        }
        finally { CloseHandle(handle); }
    }

    static void RenameItem(int id, string parsePath, string newName, string expectedIno, string cacheDir)
    {
        string nextPath;
        string error = RenameDiskItem(parsePath, newName, expectedIno, out nextPath);
        if (error != null) { ReplyFail(id, error); return; }
        List<DeskItem> items = ResolvePaths(new List<string> { nextPath }, cacheDir);
        if (items.Count != 1) { ReplyFail(id, "resolve"); return; }
        DeskItem item = items[0];
        ReplyOk(id, "\"item\":{\"key\":" + Js(item.key) + ",\"name\":" + Js(item.name) + ",\"parsePath\":" + Js(item.parse)
            + ",\"isVirtual\":false,\"iconPath\":" + Js(item.icon ?? "") + "}");
    }

    static void RecycleItem(int id, string parsePath)
    {
        if (string.IsNullOrEmpty(parsePath) || IsVirtual(parsePath) || !IsDiskPath(parsePath))
        {
            ReplyFail(id, "bad path");
            return;
        }
        if (!File.Exists(parsePath) && !Directory.Exists(parsePath))
        {
            ReplyFail(id, "missing");
            return;
        }
        IntPtr fromPtr = IntPtr.Zero;
        try
        {
            fromPtr = Marshal.StringToHGlobalUni(parsePath + "\0\0");
            var op = new SHFILEOPSTRUCT();
            op.hwnd = menuHwnd;
            op.wFunc = FO_DELETE;
            op.pFrom = fromPtr;
            op.pTo = IntPtr.Zero;
            // 优先回收，保留系统确认、无法回收时的警告和错误提示。
            op.fFlags = FOF_ALLOWUNDO | FOF_WANTNUKEWARNING;
            int res = SHFileOperation(ref op);
            if (res != 0 || op.fAnyOperationsAborted)
            {
                ReplyFail(id, "recycle " + res.ToString(CultureInfo.InvariantCulture));
                return;
            }
            ReplyOk(id, null);
        }
        finally
        {
            if (fromPtr != IntPtr.Zero) Marshal.FreeHGlobal(fromPtr);
        }
    }

    static string SanitizeShortcutName(string raw)
    {
        string text = raw ?? "";
        foreach (char c in Path.GetInvalidFileNameChars()) text = text.Replace(c, '_');
        text = text.Trim().TrimEnd('.');
        return string.IsNullOrEmpty(text) ? "快捷方式" : text;
    }

    static void CreateShortcut(int id, string targetPath, string desktopDir)
    {
        if (string.IsNullOrEmpty(targetPath) || string.IsNullOrEmpty(desktopDir) || !Directory.Exists(desktopDir))
        {
            ReplyFail(id, "bad arg");
            return;
        }
        bool isDir = Directory.Exists(targetPath);
        if (!isDir && !File.Exists(targetPath))
        {
            ReplyFail(id, "missing target");
            return;
        }
        string trimmed = targetPath.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        string baseName;
        if (trimmed.Length == 2 && trimmed[1] == ':')
        {
            baseName = "本地磁盘 (" + trimmed[0] + ")";
        }
        else
        {
            baseName = isDir ? Path.GetFileName(trimmed) : Path.GetFileNameWithoutExtension(trimmed);
            if (string.IsNullOrEmpty(baseName)) baseName = Path.GetFileName(trimmed);
        }
        baseName = SanitizeShortcutName(baseName);
        string shortcutPath = Path.Combine(desktopDir, baseName + ".lnk");
        int n = 2;
        while (File.Exists(shortcutPath) || Directory.Exists(shortcutPath))
        {
            shortcutPath = Path.Combine(desktopDir, baseName + " (" + n.ToString(CultureInfo.InvariantCulture) + ").lnk");
            n++;
        }
        IShellLinkW link = null;
        try
        {
            link = (IShellLinkW)new CShellLink();
            int hr = link.SetPath(targetPath);
            if (hr < 0) { ReplyFail(id, "setpath"); return; }
            string workDir = isDir ? targetPath : Path.GetDirectoryName(targetPath);
            if (!string.IsNullOrEmpty(workDir)) link.SetWorkingDirectory(workDir);
            var file = (IPersistFile)link;
            file.Save(shortcutPath, true);
            ReplyOk(id, "\"shortcutPath\":" + Js(shortcutPath));
        }
        finally
        {
            if (link != null) { try { Marshal.ReleaseComObject(link); } catch { } }
        }
    }

    static void ContextMenu(int id, string parsePath, int x, int y)
    {
        if (menuHwnd == IntPtr.Zero) { ReplyFail(id, "no menu window"); return; }
        if (string.IsNullOrEmpty(parsePath)) { ReplyFail(id, "bad path"); return; }
        IntPtr pidl;
        uint attrs;
        int hr = SHParseDisplayName(parsePath, IntPtr.Zero, out pidl, 0, out attrs);
        if (hr < 0 || pidl == IntPtr.Zero) { ReplyFail(id, "parse"); return; }
        IntPtr folderPtr = IntPtr.Zero;
        IntPtr child = IntPtr.Zero;
        IntPtr menuPtr = IntPtr.Zero;
        IntPtr popup = IntPtr.Zero;
        IContextMenu menu = null;
        try
        {
            Guid iidFolder = new Guid("000214E6-0000-0000-C000-000000000046");
            hr = SHBindToParent(pidl, ref iidFolder, out folderPtr, out child);
            if (hr < 0 || folderPtr == IntPtr.Zero || child == IntPtr.Zero) { ReplyFail(id, "bind"); return; }
            var folder = (IShellFolder)Marshal.GetTypedObjectForIUnknown(folderPtr, typeof(IShellFolder));
            Marshal.Release(folderPtr);
            folderPtr = IntPtr.Zero;
            Guid iidMenu = new Guid("000214E4-0000-0000-C000-000000000046");
            hr = folder.GetUIObjectOf(menuHwnd, 1, ref child, ref iidMenu, IntPtr.Zero, out menuPtr);
            if (hr < 0 || menuPtr == IntPtr.Zero) { ReplyFail(id, "menu"); return; }
            menu = (IContextMenu)Marshal.GetTypedObjectForIUnknown(menuPtr, typeof(IContextMenu));
            Marshal.Release(menuPtr);
            menuPtr = IntPtr.Zero;
            popup = CreatePopupMenu();
            if (popup == IntPtr.Zero) { ReplyFail(id, "popup"); return; }
            // 只要系统自己的菜单，不往里面加条目。
            hr = menu.QueryContextMenu(popup, 0, 1, 0x7FFF, CMF_EXPLORE);
            if (hr < 0) { ReplyFail(id, "query"); return; }
            ShowWindow(menuHwnd, SW_SHOW);
            IntPtr fg = GetForegroundWindow();
            uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, IntPtr.Zero) : 0;
            bool attachedFg = fgThread != 0 && fgThread != mainThread && AttachThreadInput(mainThread, fgThread, true);
            SetForegroundWindow(menuHwnd);
            if (attachedFg) AttachThreadInput(mainThread, fgThread, false);
            int cmd;
            inContextMenu = true;
            try { cmd = TrackPopupMenuEx(popup, TPM_RETURNCMD | TPM_RIGHTBUTTON, x, y, menuHwnd, IntPtr.Zero); }
            finally { inContextMenu = false; }
            // 不补这一下，点菜单外面有时关不掉，快捷键也不灵。
            PostMessage(menuHwnd, 0, IntPtr.Zero, IntPtr.Zero);
            bool invoked = cmd > 0;
            if (invoked)
            {
                var info = new CMINVOKECOMMANDINFOEX();
                info.cbSize = Marshal.SizeOf(typeof(CMINVOKECOMMANDINFOEX));
                info.fMask = CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE;
                info.hwnd = menuHwnd;
                info.lpVerb = new IntPtr(cmd - 1);
                info.lpVerbW = info.lpVerb;
                info.nShow = 1;
                info.ptX = x;
                info.ptY = y;
                hr = menu.InvokeCommand(ref info);
                if (hr < 0)
                {
                    ReplyFail(id, "invoke");
                    return;
                }
            }
            ReplyOk(id, "\"invoked\":" + (invoked ? "true" : "false"));
        }
        finally
        {
            ShowWindow(menuHwnd, SW_HIDE);
            if (popup != IntPtr.Zero) DestroyMenu(popup);
            if (menu != null) { try { Marshal.ReleaseComObject(menu); } catch { } }
            if (menuPtr != IntPtr.Zero) Marshal.Release(menuPtr);
            if (folderPtr != IntPtr.Zero) Marshal.Release(folderPtr);
            if (pidl != IntPtr.Zero) ILFree(pidl);
        }
    }

    static IFolderView DesktopView()
    {
        IShellWindows windows = (IShellWindows)new ShellWindows();
        int hwnd;
        object disp = null;
        try
        {
            object loc = 0;
            object root = null;
            disp = windows.FindWindowSW(ref loc, ref root, SWC_DESKTOP, out hwnd, SWFO_NEEDDISPATCH);
        }
        catch (Exception ex) { Log("find desktop: " + ex.Message); }
        if (disp == null)
        {
            try
            {
                object loc = 0;
                object root = 0;
                disp = windows.FindWindowSW(ref loc, ref root, SWC_DESKTOP, out hwnd, SWFO_NEEDDISPATCH);
            }
            catch (Exception ex) { Log("find desktop retry: " + ex.Message); }
        }
        if (disp == null) return null;
        var service = disp as IServiceProvider;
        if (service == null) { Log("no service provider"); return null; }
        Guid sid = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
        Guid iidBrowser = new Guid("000214E2-0000-0000-C000-000000000046");
        object browserObj;
        int hr = service.QueryService(ref sid, ref iidBrowser, out browserObj);
        if (hr < 0 || browserObj == null) { Log("query service " + hr.ToString("X", CultureInfo.InvariantCulture)); return null; }
        var browser = browserObj as IShellBrowser;
        if (browser == null) return null;
        IShellView view;
        hr = browser.QueryActiveShellView(out view);
        if (hr < 0 || view == null) { Log("active view " + hr.ToString("X", CultureInfo.InvariantCulture)); return null; }
        var folderView = view as IFolderView;
        if (folderView == null) Log("view is not folder view");
        return folderView;
    }

    // 枚举失败由 Handle 返回失败；只有完整读到零条才算空桌面。保留原上限，
    // 超限时也不能把前 2000 个冒充完整快照，让其余图标从舞台消失。
    internal static int CheckedCount(int hr, int count)
    {
        if (hr != 0 || count < 0 || count > 2000) throw new InvalidOperationException("desktop count unavailable");
        return count;
    }

    internal static List<DeskItem> CompleteListing(Func<int> count, Func<int, DeskItem> read)
    {
        int expected = count();
        var items = new List<DeskItem>(expected);
        var seen = new HashSet<string>();
        for (int i = 0; i < expected; i++)
        {
            var item = read(i);
            if (item == null || string.IsNullOrEmpty(item.parse) || !seen.Add(item.key))
                throw new InvalidOperationException("incomplete desktop list");
            items.Add(item);
        }
        if (count() != expected) throw new InvalidOperationException("desktop changed during listing");
        return items;
    }

    static List<DeskItem> ListItems(string cacheDir)
    {
        IFolderView view = DesktopView();
        if (view == null) throw new InvalidOperationException("no desktop view");
        Guid iidFolder = new Guid("000214E6-0000-0000-C000-000000000046");
        object folderObj;
        int hr = view.GetFolder(ref iidFolder, out folderObj);
        var folder = folderObj as IShellFolder;
        if (hr != 0 || folder == null) throw new InvalidOperationException("no desktop folder");
        string dir = PrepareCache(cacheDir);
        IntPtr desktop;
        if (SHGetFolderLocation(IntPtr.Zero, 0, IntPtr.Zero, 0, out desktop) < 0) desktop = IntPtr.Zero;
        try
        {
            bool hasBin = false;
            var items = CompleteListing(delegate
            {
                int count;
                int result = view.ItemCount(SVGIO_ALLVIEW, out count);
                return CheckedCount(result, count);
            }, delegate(int i)
            {
                IntPtr child = IntPtr.Zero;
                IntPtr abs = IntPtr.Zero;
                try
                {
                    if (view.Item(i, out child) != 0 || child == IntPtr.Zero) return null;
                    POINT pt;
                    if (view.GetItemPosition(child, out pt) != 0) return null;
                    string parse = NameOf(folder, child, 0x8000);
                    if (string.IsNullOrEmpty(parse)) return null;
                    string name = NameOf(folder, child, 0);
                    var item = new DeskItem {
                        key = KeyOf(parse), parse = parse, name = string.IsNullOrEmpty(name) ? parse : name,
                        x = pt.x, y = pt.y, virt = IsVirtual(parse), icon = ""
                    };
                    // 图标缓存只影响外观，失败时仍交回这一项，保留身份和位置。
                    try
                    {
                        if (desktop != IntPtr.Zero) abs = ILCombine(desktop, child);
                        IntPtr iconPidl = abs != IntPtr.Zero ? abs : child;
                        bool bin = IsRecycleBin(parse, iconPidl);
                        if (bin) hasBin = true;
                        item.icon = bin
                            ? CacheRecycleIcon(iconPidl, item.key, dir, parse)
                            : CacheIcon(iconPidl, item.key, dir, parse);
                    }
                    catch (Exception ex) { Log(ex.GetType().Name); }
                    return item;
                }
                finally
                {
                    if (abs != IntPtr.Zero) ILFree(abs);
                    if (child != IntPtr.Zero) ILFree(child);
                }
            });
            recycleWatch.Listed(hasBin);
            return items;
        }
        finally { if (desktop != IntPtr.Zero) ILFree(desktop); }
    }

    static List<DeskItem> ResolvePaths(List<string> paths, string cacheDir)
    {
        var items = new List<DeskItem>();
        if (paths == null) return items;
        string dir = PrepareCache(cacheDir);
        for (int i = 0; i < paths.Count; i++)
        {
            string parse = paths[i];
            if (string.IsNullOrEmpty(parse)) continue;
            IntPtr pidl = IntPtr.Zero;
            try
            {
                uint attrs;
                string name = "";
                if (SHParseDisplayName(parse, IntPtr.Zero, out pidl, 0, out attrs) >= 0 && pidl != IntPtr.Zero)
                {
                    IntPtr folderPtr;
                    IntPtr child;
                    Guid iidFolder = new Guid("000214E6-0000-0000-C000-000000000046");
                    if (SHBindToParent(pidl, ref iidFolder, out folderPtr, out child) >= 0 && folderPtr != IntPtr.Zero)
                    {
                        var folder = (IShellFolder)Marshal.GetTypedObjectForIUnknown(folderPtr, typeof(IShellFolder));
                        Marshal.Release(folderPtr);
                        name = NameOf(folder, child, 1);
                    }
                }
                if (string.IsNullOrEmpty(name)) name = FriendlyName(parse);
                var item = new DeskItem();
                item.key = KeyOf(parse);
                item.name = name;
                item.parse = parse;
                item.virt = false;
                item.icon = pidl == IntPtr.Zero ? ""
                    : IsRecycleBin(parse, pidl) ? CacheRecycleIcon(pidl, item.key, dir, parse)
                    : CacheIcon(pidl, item.key, dir, parse);
                items.Add(item);
            }
            catch (Exception ex) { Log(ex.Message); }
            finally
            {
                if (pidl != IntPtr.Zero) ILFree(pidl);
            }
        }
        return items;
    }

    static string NameOf(IShellFolder folder, IntPtr pidl, uint flags)
    {
        var str = new STRRET();
        if (folder.GetDisplayNameOf(pidl, flags, ref str) < 0) return "";
        var buf = new StringBuilder(1024);
        if (StrRetToBuf(ref str, pidl, buf, (uint)buf.Capacity) < 0) return "";
        return buf.ToString();
    }

    static string FriendlyName(string parse)
    {
        try
        {
            string name = Path.GetFileNameWithoutExtension(parse);
            if (!string.IsNullOrEmpty(name)) return name;
        }
        catch { }
        return parse;
    }

    static bool IsVirtual(string parse)
    {
        if (string.IsNullOrEmpty(parse)) return true;
        if (parse.StartsWith("::", StringComparison.Ordinal)) return true;
        if (parse.IndexOf("::{", StringComparison.OrdinalIgnoreCase) >= 0) return true;
        return false;
    }

    static bool IsDiskPath(string parse)
    {
        if (string.IsNullOrEmpty(parse) || parse.Length < 3) return false;
        if (parse.StartsWith("::", StringComparison.Ordinal)) return false;
        if (parse[1] != ':') return false;
        char disk = parse[0];
        return (disk >= 'a' && disk <= 'z') || (disk >= 'A' && disk <= 'Z');
    }

    static string KeyOf(string parse)
    {
        string norm = parse == null ? "" : parse.Trim().Replace('/', '\\').ToLowerInvariant();
        using (SHA1 sha = SHA1.Create())
        {
            byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(norm));
            var sb = new StringBuilder(16);
            for (int i = 0; i < 8; i++) sb.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
            return sb.ToString();
        }
    }

    static string PrepareCache(string cacheDir)
    {
        if (string.IsNullOrEmpty(cacheDir)) return null;
        try
        {
            Directory.CreateDirectory(cacheDir);
            return cacheDir;
        }
        catch (Exception ex)
        {
            Log(ex.Message);
            return null;
        }
    }

    static bool IconFresh(string png, string parse)
    {
        if (string.IsNullOrEmpty(png) || !File.Exists(png)) return false;
        try
        {
            if (IsDiskPath(parse) && File.Exists(parse))
                return File.GetLastWriteTimeUtc(png) >= File.GetLastWriteTimeUtc(parse);
        }
        catch { return false; }
        return true;
    }

    internal static bool IsRecycleBinParse(string parse)
    {
        return string.Equals(parse, "::{" + RecycleBinClsid + "}", StringComparison.OrdinalIgnoreCase);
    }

    static IntPtr RecycleFolder()
    {
        IntPtr known;
        Guid folder = new Guid("B7534046-3ECB-4C18-BE4E-64CD4CB7D6AC");
        if (SHGetKnownFolderIDList(ref folder, 0, IntPtr.Zero, out known) >= 0 && known != IntPtr.Zero)
            return known;
        return SHGetFolderLocation(IntPtr.Zero, 10, IntPtr.Zero, 0, out known) < 0 ? IntPtr.Zero : known;
    }

    static bool IsRecycleBin(string parse, IntPtr pidl)
    {
        if (IsRecycleBinParse(parse)) return true;
        if (pidl == IntPtr.Zero || !IsVirtual(parse)) return false;
        IntPtr known = IntPtr.Zero;
        try
        {
            known = RecycleFolder();
            return known != IntPtr.Zero && ILIsEqual(pidl, known);
        }
        catch { return false; }
        finally { if (known != IntPtr.Zero) ILFree(known); }
    }

    internal static string RecycleCacheFile(string cacheDir, string key, bool empty)
    {
        return Path.Combine(cacheDir ?? "", key + (empty ? "-v2-empty.png" : "-v2-full.png"));
    }

    internal static bool? RecycleBinEmptyFromCount(int hr, long items)
    {
        if (hr != 0 || items < 0) return null;
        return items == 0;
    }

    static bool? QueryRecycleEmpty()
    {
        var info = new SHQUERYRBINFO();
        info.cbSize = Marshal.SizeOf(typeof(SHQUERYRBINFO));
        int hr = SHQueryRecycleBinW(null, ref info);
        return RecycleBinEmptyFromCount(hr, info.i64NumItems);
    }

    static string CacheRecycleIcon(IntPtr pidl, string key, string cacheDir, string parse)
    {
        return recycleIcons.Get(cacheDir, key, recycleWatch.Empty, File.Exists, delegate(bool? empty, string png)
        {
            int index = empty.HasValue ? RecycleIconIndex(empty.Value) : IconIndex(pidl, parse);
            return SaveIcon(index, png);
        });
    }

    // 只在枚举线程绘制。系统当前图标可能滞后，不能写进空、满专用缓存。
    internal sealed class RecycleIcons
    {
        string last, original;

        internal string Get(string dir, string key, bool? empty, Func<string, bool> exists, Func<bool?, string, bool> draw)
        {
            if (string.IsNullOrEmpty(dir) || string.IsNullOrEmpty(key)) return "";
            string cold = Path.Combine(dir, key + "-v2.png");
            if (cold != original) { original = cold; last = null; }
            if (empty.HasValue)
            {
                string png = RecycleCacheFile(dir, key, empty.Value);
                if (exists(png) || TryDraw(draw, empty, png)) return last = png;
            }
            if (last != null && exists(last)) return last;
            // 首次还没查到空满或绘制失败，先取此刻的系统原图，再考虑旧版的缓存。
            if (TryDraw(draw, null, cold) || exists(cold)) return last = cold;
            return "";
        }

        static bool TryDraw(Func<bool?, string, bool> draw, bool? empty, string png)
        {
            try { return draw(empty, png); }
            catch (Exception ex) { Log(ex.GetType().Name); return false; }
        }
    }

    static int RecycleIconIndex(bool empty)
    {
        var info = new SHSTOCKICONINFO();
        info.cbSize = (uint)Marshal.SizeOf(typeof(SHSTOCKICONINFO));
        int hr = SHGetStockIconInfo(empty ? SIID_RECYCLER : SIID_RECYCLERFULL, SHGSI_SYSICONINDEX, ref info);
        if (hr != 0) return -1;
        if (info.hIcon != IntPtr.Zero) DestroyIcon(info.hIcon);
        return info.iSysImageIndex;
    }

    static void HookMenuWindow()
    {
        if (menuHwnd == IntPtr.Zero || menuProcKeep != null) return;
        menuProcKeep = NotifyWndProc;
        prevMenuProc = SetWindowLongPtr(menuHwnd, GWLP_WNDPROC, Marshal.GetFunctionPointerForDelegate(menuProcKeep));
    }

    static IntPtr NotifyWndProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        if (msg != WM_SHELLCHANGE) return CallWindowProc(prevMenuProc, hwnd, msg, wParam, lParam);
        // NewDelivery 使用共享内存。只取事件标志，不解引用通知中的项目。
        IntPtr items;
        int events;
        IntPtr handle = SHChangeNotification_Lock(wParam, unchecked((uint)lParam.ToInt64()), out items, out events);
        if (handle != IntPtr.Zero)
        {
            SHChangeNotification_Unlock(handle);
            if (shellNotifyId != 0 && (events & RecycleEvents) != 0) recycleWatch.Changed();
        }
        return IntPtr.Zero;
    }

    static void StartShellWatch()
    {
        if (shellNotifyId != 0) return;
        IntPtr bin = IntPtr.Zero;
        try
        {
            if (menuHwnd != IntPtr.Zero && prevMenuProc != IntPtr.Zero)
            {
                bin = RecycleFolder();
                if (bin != IntPtr.Zero)
                {
                    var entry = new SHChangeNotifyEntry { pidl = bin, recursive = true };
                    shellNotifyId = SHChangeNotifyRegister(menuHwnd, SHCNRF_ShellLevel | SHCNRF_NewDelivery,
                        RecycleEvents, WM_SHELLCHANGE, 1, ref entry);
                }
            }
        }
        catch (Exception ex) { Log(ex.GetType().Name); }
        finally { if (bin != IntPtr.Zero) ILFree(bin); }
        WriteRaw(shellNotifyId == 0 ? "{\"type\":\"shell-watch\",\"ok\":false}" : "{\"type\":\"shell-watch\",\"ok\":true}");
        // 即使系统不支持通知，也跟随已有的清单刷新低频复核。
        recycleWatch.Start();
    }

    static void StopShellWatch()
    {
        recycleWatch.Stop();
        if (shellNotifyId == 0) return;
        uint id = shellNotifyId;
        shellNotifyId = 0;
        if (!SHChangeNotifyDeregister(id)) Log("回收站监听未能注销");
    }

    // 跨卷查询留在线程池。通知只触发合并查询，不逐次枚举桌面。
    internal sealed class RecycleWatch
    {
        readonly object sync = new object();
        readonly Func<bool?> query;
        readonly Action notify;
        readonly Func<Action, int, IDisposable> delay;
        IDisposable pending;
        bool active, visible, running, again, settle;
        int generation;
        bool? empty;

        internal RecycleWatch(Func<bool?> query, Action notify, Func<Action, int, IDisposable> delay = null)
        {
            this.query = query;
            this.notify = notify;
            this.delay = delay ?? ((action, ms) => new Timer(delegate { action(); }, null, ms, Timeout.Infinite));
        }

        internal bool? Empty { get { lock (sync) return empty; } }

        internal void Start()
        {
            lock (sync) { active = true; Schedule(0); }
        }

        internal void Stop()
        {
            lock (sync) { active = false; Cancel(); }
        }

        internal void Listed(bool hasBin)
        {
            lock (sync)
            {
                visible = hasBin;
                if (visible) Schedule(100);
                else Cancel();
            }
        }

        internal void Changed()
        {
            lock (sync)
            {
                if (!active || !visible) return;
                settle = true;
                Schedule(180);
            }
        }

        void Cancel()
        {
            generation++;
            if (pending != null) pending.Dispose();
            pending = null;
            again = settle = false;
        }

        void Schedule(int ms)
        {
            if (!active || !visible || pending != null) return;
            if (running) { again = true; return; }
            int turn = generation;
            pending = delay(() => Check(turn), ms);
        }

        void Check(int turn)
        {
            lock (sync)
            {
                if (turn != generation) return;
                pending.Dispose();
                pending = null;
                running = true;
            }
            bool? result = null;
            try { result = query(); }
            catch (Exception ex) { Log(ex.GetType().Name); }
            lock (sync)
            {
                running = false;
                if (turn == generation && result.HasValue && result != empty)
                {
                    empty = result;
                    try { notify(); }
                    catch (Exception ex) { Log(ex.GetType().Name); }
                }
                // 查询中到达的通知合并一次。Shell 可能先通知再更新，额外延后核对一次。
                if (again) { again = false; Schedule(180); }
                else if (settle) { settle = false; Schedule(850); }
            }
        }
    }

    static string CacheIcon(IntPtr pidl, string key, string cacheDir, string parse)
    {
        if (string.IsNullOrEmpty(cacheDir) || string.IsNullOrEmpty(key)) return "";
        string png = Path.Combine(cacheDir, key + "-v2.png");
        if (IconFresh(png, parse)) return png;
        return SaveIcon(IconIndex(pidl, parse), png) ? png : "";
    }

    static bool SaveIcon(int iconIndex, string png)
    {
        if (iconIndex < 0) return false;
        byte[] pixels;
        int w, h;
        bool tiny;
        if (!ReadIcon(iconIndex, SHIL_JUMBO, out pixels, out w, out h, out tiny) || tiny)
        {
            if (!ReadIcon(iconIndex, SHIL_EXTRALARGE, out pixels, out w, out h, out tiny)) return false;
        }
        return WritePng(pixels, w, h, png);
    }

    static int IconIndex(IntPtr pidl, string parse)
    {
        var info = new SHFILEINFO();
        uint cb = (uint)Marshal.SizeOf(typeof(SHFILEINFO));
        IntPtr got = IntPtr.Zero;
        if (pidl != IntPtr.Zero) got = SHGetFileInfoPidl(pidl, 0, ref info, cb, SHGFI_PIDL | SHGFI_SYSICONINDEX);
        if (got == IntPtr.Zero && IsDiskPath(parse))
        {
            info = new SHFILEINFO();
            got = SHGetFileInfoPath(parse, 0, ref info, cb, SHGFI_SYSICONINDEX);
        }
        if (got == IntPtr.Zero) return -1;
        return info.iIcon;
    }

    static IImageList ImageList(int which)
    {
        if (which == SHIL_JUMBO && jumboList != null) return jumboList;
        if (which == SHIL_EXTRALARGE && extraList != null) return extraList;
        Guid iid = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");
        IImageList list;
        int hr = SHGetImageList(which, ref iid, out list);
        if (hr < 0 || list == null) return null;
        if (which == SHIL_JUMBO) jumboList = list;
        else extraList = list;
        return list;
    }

    static bool ReadIcon(int index, int which, out byte[] pixels, out int w, out int h, out bool tiny)
    {
        pixels = null;
        w = 0;
        h = 0;
        tiny = false;
        IImageList list = ImageList(which);
        if (list == null) return false;
        IntPtr icon;
        if (list.GetIcon(index, ILD_TRANSPARENT, out icon) < 0 || icon == IntPtr.Zero) return false;
        try
        {
            ICONINFO info;
            if (!GetIconInfo(icon, out info)) return false;
            try
            {
                if (info.hbmColor == IntPtr.Zero) return false;
                pixels = ReadBitmap(info.hbmColor, out w, out h);
                if (pixels == null) return false;
                if (!HasAlpha(pixels) && info.hbmMask != IntPtr.Zero) ApplyMask(pixels, w, h, info.hbmMask);
                tiny = IsTinyCorner(pixels, w, h) || IsPaddedTilePlate(pixels, w, h);
                return true;
            }
            finally
            {
                if (info.hbmColor != IntPtr.Zero) DeleteObject(info.hbmColor);
                if (info.hbmMask != IntPtr.Zero) DeleteObject(info.hbmMask);
            }
        }
        finally { DestroyIcon(icon); }
    }

    static byte[] ReadBitmap(IntPtr bmp, out int w, out int h)
    {
        w = 0;
        h = 0;
        BITMAP bm;
        if (GetObject(bmp, Marshal.SizeOf(typeof(BITMAP)), out bm) == 0) return null;
        w = bm.bmWidth;
        h = Math.Abs(bm.bmHeight);
        if (w <= 0 || h <= 0 || w > 1024 || h > 1024) return null;
        var info = new BITMAPINFO();
        info.bmiHeader.biSize = 40;
        info.bmiHeader.biWidth = w;
        info.bmiHeader.biHeight = -h;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = 0;
        byte[] bits = new byte[w * h * 4];
        IntPtr dc = CreateCompatibleDC(IntPtr.Zero);
        try
        {
            if (GetDIBits(dc, bmp, 0, (uint)h, bits, ref info, 0) == 0) return null;
            return bits;
        }
        finally { DeleteDC(dc); }
    }

    static bool HasAlpha(byte[] pixels)
    {
        for (int i = 3; i < pixels.Length; i += 4) if (pixels[i] != 0) return true;
        return false;
    }

    static void ApplyMask(byte[] pixels, int w, int h, IntPtr mask)
    {
        byte[] bits = ReadBitmap(mask, out w, out h);
        if (bits == null || bits.Length < pixels.Length) return;
        for (int i = 0; i < pixels.Length; i += 4)
        {
            if (bits[i] == 0 && bits[i + 1] == 0 && bits[i + 2] == 0) pixels[i + 3] = 255;
        }
    }

    static bool IsTinyCorner(byte[] pixels, int w, int h)
    {
        int minX = w, minY = h, maxX = -1, maxY = -1;
        for (int y = 0; y < h; y++)
        {
            for (int x = 0; x < w; x++)
            {
                if (pixels[(y * w + x) * 4 + 3] < 16) continue;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
            }
        }
        if (maxX < 0) return true;
        return (maxX - minX + 1) <= 52 && (maxY - minY + 1) <= 52;
    }

    static bool IsPaddedTilePlate(byte[] pixels, int w, int h)
    {
        if (w < 128 || h < 128 || pixels == null || pixels.Length < w * h * 4) return false;
        int[] cx = new int[] { 1, w - 2, 1, w - 2 };
        int[] cy = new int[] { 1, 1, h - 2, h - 2 };
        int idx0 = (cy[0] * w + cx[0]) * 4;
        byte bgB = pixels[idx0];
        byte bgG = pixels[idx0 + 1];
        byte bgR = pixels[idx0 + 2];
        byte bgA = pixels[idx0 + 3];
        if (bgA < 240) return false;
        for (int k = 1; k < 4; k++)
        {
            int idx = (cy[k] * w + cx[k]) * 4;
            if (pixels[idx + 3] < 240) return false;
            int diffCorner = Math.Abs(pixels[idx] - bgB) + Math.Abs(pixels[idx + 1] - bgG) + Math.Abs(pixels[idx + 2] - bgR);
            if (diffCorner > 24) return false;
        }
        int minX = w, minY = h, maxX = -1, maxY = -1;
        for (int y = 0; y < h; y++)
        {
            for (int x = 0; x < w; x++)
            {
                int idx = (y * w + x) * 4;
                int diff = Math.Abs(pixels[idx] - bgB)
                    + Math.Abs(pixels[idx + 1] - bgG)
                    + Math.Abs(pixels[idx + 2] - bgR)
                    + Math.Abs(pixels[idx + 3] - bgA);
                if (diff <= 32) continue;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
            }
        }
        if (maxX < 0) return true;
        int spanW = maxX - minX + 1;
        int spanH = maxY - minY + 1;
        return spanW <= (w * 55) / 100 && spanH <= (h * 55) / 100;
    }

    static bool WritePng(byte[] pixels, int w, int h, string png)
    {
        string tmp = png + ".writing";
        try
        {
            using (var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb))
            {
                var rect = new Rectangle(0, 0, w, h);
                BitmapData data = bmp.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                try
                {
                    int row = w * 4;
                    for (int y = 0; y < h; y++)
                        Marshal.Copy(pixels, y * row, new IntPtr(data.Scan0.ToInt64() + y * data.Stride), row);
                }
                finally { bmp.UnlockBits(data); }
                bmp.Save(tmp, ImageFormat.Png);
            }
            if (File.Exists(png)) File.Delete(png);
            File.Move(tmp, png);
            return true;
        }
        catch (Exception ex)
        {
            Log(ex.Message);
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
            return false;
        }
    }

    static IntPtr HwndOf(JVal root, string key)
    {
        string text = root.Str(key);
        if (string.IsNullOrEmpty(text)) return IntPtr.Zero;
        long value;
        if (long.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out value)) return new IntPtr(value);
        if (text.StartsWith("0x", StringComparison.OrdinalIgnoreCase)
            && long.TryParse(text.Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out value))
            return new IntPtr(value);
        return IntPtr.Zero;
    }

    static string ItemsJson(List<DeskItem> items, bool withPos)
    {
        var sb = new StringBuilder();
        sb.Append("\"items\":[");
        for (int i = 0; i < items.Count; i++)
        {
            if (i > 0) sb.Append(',');
            DeskItem item = items[i];
            sb.Append("{\"key\":").Append(Js(item.key));
            sb.Append(",\"name\":").Append(Js(item.name));
            sb.Append(",\"parsePath\":").Append(Js(item.parse));
            if (withPos)
            {
                sb.Append(",\"x\":").Append(item.x.ToString(CultureInfo.InvariantCulture));
                sb.Append(",\"y\":").Append(item.y.ToString(CultureInfo.InvariantCulture));
            }
            sb.Append(",\"isVirtual\":").Append(item.virt ? "true" : "false");
            sb.Append(",\"iconPath\":").Append(Js(item.icon ?? ""));
            sb.Append('}');
        }
        sb.Append(']');
        return sb.ToString();
    }

    static void ReplyOk(int id, string extra)
    {
        string head = "{\"id\":" + id.ToString(CultureInfo.InvariantCulture) + ",\"ok\":true";
        if (string.IsNullOrEmpty(extra)) WriteRaw(head + "}");
        else WriteRaw(head + "," + extra + "}");
    }

    static void ReplyFail(int id, string error)
    {
        WriteRaw("{\"id\":" + id.ToString(CultureInfo.InvariantCulture) + ",\"ok\":false,\"error\":" + Js(error) + "}");
    }

    static void WriteRaw(string line)
    {
        lock (stdout)
        {
            stdout.WriteLine(line);
            stdout.Flush();
        }
    }

    static void Log(string text)
    {
        try { Console.Error.WriteLine(text); } catch { }
    }

    static string Js(string text)
    {
        if (text == null) return "null";
        var sb = new StringBuilder(text.Length + 2);
        sb.Append('"');
        for (int i = 0; i < text.Length; i++)
        {
            char c = text[i];
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
            else sb.Append(c);
        }
        sb.Append('"');
        return sb.ToString();
    }

    class JVal
    {
        public const int KNull = 0, KBool = 1, KNum = 2, KStr = 3, KArr = 4, KObj = 5;
        public int kind;
        public bool b;
        public string s;
        public List<JVal> arr;
        public Dictionary<string, JVal> obj;

        public JVal Get(string key)
        {
            JVal value;
            if (obj != null && obj.TryGetValue(key, out value)) return value;
            return null;
        }

        public string Str(string key)
        {
            JVal value = Get(key);
            if (value == null) return null;
            if (value.kind == KStr || value.kind == KNum) return value.s;
            return null;
        }

        public bool Bool(string key)
        {
            JVal value = Get(key);
            if (value == null) return false;
            if (value.kind == KBool) return value.b;
            return value.kind == KStr && value.s == "true";
        }

        public int Int(string key, int fallback)
        {
            JVal value = Get(key);
            if (value == null || (value.kind != KNum && value.kind != KStr)) return fallback;
            int number;
            if (int.TryParse(value.s, NumberStyles.Integer, CultureInfo.InvariantCulture, out number)) return number;
            double real;
            if (double.TryParse(value.s, NumberStyles.Float, CultureInfo.InvariantCulture, out real)) return (int)real;
            return fallback;
        }

        public List<string> Strings(string key)
        {
            var list = new List<string>();
            JVal value = Get(key);
            if (value == null || value.kind != KArr || value.arr == null) return list;
            for (int i = 0; i < value.arr.Count; i++)
                if (value.arr[i].kind == KStr && value.arr[i].s != null) list.Add(value.arr[i].s);
            return list;
        }

        public static JVal Parse(string text)
        {
            if (string.IsNullOrEmpty(text)) return null;
            try
            {
                var parser = new Parser(text.Trim());
                JVal value = parser.Read();
                parser.Skip();
                if (parser.i != parser.text.Length) return null;
                return value;
            }
            catch { return null; }
        }

        class Parser
        {
            public string text;
            public int i;
            public Parser(string text) { this.text = text; }
            public void Skip()
            {
                while (i < text.Length)
                {
                    char c = text[i];
                    if (c != ' ' && c != '\t' && c != '\r' && c != '\n') break;
                    i++;
                }
            }
            public JVal Read()
            {
                Skip();
                if (i >= text.Length) throw new InvalidOperationException("end");
                char c = text[i];
                if (c == '{') return ReadObject();
                if (c == '[') return ReadArray();
                if (c == '"') return ReadString();
                if (c == 't' || c == 'f') return ReadBool();
                if (c == 'n') return ReadNull();
                if (c == '-' || (c >= '0' && c <= '9')) return ReadNumber();
                throw new InvalidOperationException("bad");
            }
            JVal ReadObject()
            {
                i++;
                var value = new JVal();
                value.kind = KObj;
                value.obj = new Dictionary<string, JVal>();
                Skip();
                if (i < text.Length && text[i] == '}') { i++; return value; }
                while (true)
                {
                    Skip();
                    JVal key = ReadString();
                    Skip();
                    if (i >= text.Length || text[i] != ':') throw new InvalidOperationException("colon");
                    i++;
                    value.obj[key.s] = Read();
                    Skip();
                    if (i >= text.Length) throw new InvalidOperationException("end");
                    if (text[i] == ',') { i++; continue; }
                    if (text[i] == '}') { i++; break; }
                    throw new InvalidOperationException("object");
                }
                return value;
            }
            JVal ReadArray()
            {
                i++;
                var value = new JVal();
                value.kind = KArr;
                value.arr = new List<JVal>();
                Skip();
                if (i < text.Length && text[i] == ']') { i++; return value; }
                while (true)
                {
                    value.arr.Add(Read());
                    Skip();
                    if (i >= text.Length) throw new InvalidOperationException("end");
                    if (text[i] == ',') { i++; continue; }
                    if (text[i] == ']') { i++; break; }
                    throw new InvalidOperationException("array");
                }
                return value;
            }
            JVal ReadString()
            {
                if (text[i] != '"') throw new InvalidOperationException("string");
                i++;
                var sb = new StringBuilder();
                while (i < text.Length)
                {
                    char c = text[i++];
                    if (c == '"')
                    {
                        var value = new JVal();
                        value.kind = KStr;
                        value.s = sb.ToString();
                        return value;
                    }
                    if (c != '\\') { sb.Append(c); continue; }
                    if (i >= text.Length) break;
                    char e = text[i++];
                    if (e == '"' || e == '\\' || e == '/') sb.Append(e);
                    else if (e == 'b') sb.Append('\b');
                    else if (e == 'f') sb.Append('\f');
                    else if (e == 'n') sb.Append('\n');
                    else if (e == 'r') sb.Append('\r');
                    else if (e == 't') sb.Append('\t');
                    else if (e == 'u')
                    {
                        if (i + 4 > text.Length) break;
                        int code;
                        if (!int.TryParse(text.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code))
                            throw new InvalidOperationException("hex");
                        sb.Append((char)code);
                        i += 4;
                    }
                    else throw new InvalidOperationException("escape");
                }
                throw new InvalidOperationException("string");
            }
            JVal ReadBool()
            {
                var value = new JVal();
                value.kind = KBool;
                if (text.Substring(i).StartsWith("true", StringComparison.Ordinal)) { value.b = true; i += 4; return value; }
                if (text.Substring(i).StartsWith("false", StringComparison.Ordinal)) { value.b = false; i += 5; return value; }
                throw new InvalidOperationException("bool");
            }
            JVal ReadNull()
            {
                if (!text.Substring(i).StartsWith("null", StringComparison.Ordinal)) throw new InvalidOperationException("null");
                i += 4;
                var value = new JVal();
                value.kind = KNull;
                return value;
            }
            JVal ReadNumber()
            {
                int start = i;
                if (text[i] == '-') i++;
                if (i >= text.Length || text[i] < '0' || text[i] > '9') throw new InvalidOperationException("number");
                while (i < text.Length && text[i] >= '0' && text[i] <= '9') i++;
                if (i < text.Length && text[i] == '.')
                {
                    i++;
                    while (i < text.Length && text[i] >= '0' && text[i] <= '9') i++;
                }
                var value = new JVal();
                value.kind = KNum;
                value.s = text.Substring(start, i - start);
                return value;
            }
        }
    }
}
