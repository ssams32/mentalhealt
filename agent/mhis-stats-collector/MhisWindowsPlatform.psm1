Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:IsWindowsHost = ($env:OS -eq 'Windows_NT')

if ($script:IsWindowsHost) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes

    if (-not ('MhisCollectorWin32' -as [type])) {
        Add-Type -ReferencedAssemblies @('System.Windows.Forms', 'System.Drawing') -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public struct MhisWindowInfo {
    public IntPtr Handle;
    public uint ProcessId;
    public string Title;
    public string ClassName;
    public int Left;
    public int Top;
    public int Width;
    public int Height;
}

public static class MhisCollectorWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)]
    struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public INPUTUNION u; }

    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    public static string ReadWindowTitle(IntPtr hWnd) {
        var sb = new StringBuilder(512);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }

    public static string ReadClassName(IntPtr hWnd) {
        var sb = new StringBuilder(256);
        GetClassName(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }

    public static List<MhisWindowInfo> GetVisibleTopWindows() {
        var list = new List<MhisWindowInfo>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            RECT r;
            GetWindowRect(hWnd, out r);
            list.Add(new MhisWindowInfo {
                Handle = hWnd,
                ProcessId = pid,
                Title = ReadWindowTitle(hWnd),
                ClassName = ReadClassName(hWnd),
                Left = r.Left,
                Top = r.Top,
                Width = Math.Max(0, r.Right - r.Left),
                Height = Math.Max(0, r.Bottom - r.Top)
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static uint GetLastInputTick() {
        var info = new LASTINPUTINFO();
        info.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        return GetLastInputInfo(ref info) ? info.dwTime : 0;
    }

    public static POINT ReadCursor() {
        POINT pt;
        GetCursorPos(out pt);
        return pt;
    }

    public static bool IsEscapeDown() {
        return (GetAsyncKeyState(0x1B) & 0x8000) != 0;
    }

    public static void WaitForMouseButtonsAndModifiersReleased(int maxWaitMs) {
        int[] keys = new int[] { 0x01, 0x02, 0x10, 0x11, 0x12, 0x5B, 0x5C };
        for (int waited = 0; waited < maxWaitMs; waited += 30) {
            bool anyHeld = false;
            for (int i = 0; i < keys.Length; i++) {
                if ((GetAsyncKeyState(keys[i]) & 0x8000) != 0) {
                    anyHeld = true;
                    break;
                }
            }
            if (!anyHeld) return;
            System.Threading.Thread.Sleep(30);
        }
    }

    public static bool IsWindowOrSameProcessForeground(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return false;
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return false;
        if (fg == hWnd) return true;
        uint targetPid;
        uint fgPid;
        GetWindowThreadProcessId(hWnd, out targetPid);
        GetWindowThreadProcessId(fg, out fgPid);
        return targetPid != 0 && targetPid == fgPid;
    }

    public static bool ActivateWindow(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return false;
        if (IsIconic(hWnd)) {
            ShowWindow(hWnd, 9);
            System.Threading.Thread.Sleep(100);
        }
        if (GetForegroundWindow() == hWnd) {
            return true;
        }

        uint curThread = GetCurrentThreadId();
        IntPtr fgHwnd = GetForegroundWindow();
        uint fgPid = 0;
        uint fgThread = fgHwnd != IntPtr.Zero ? GetWindowThreadProcessId(fgHwnd, out fgPid) : 0;
        uint targetPid = 0;
        uint targetThread = GetWindowThreadProcessId(hWnd, out targetPid);

        bool attachedFg = false;
        bool attachedTarget = false;
        try {
            if (fgThread != 0 && fgThread != curThread) {
                attachedFg = AttachThreadInput(curThread, fgThread, true);
            }
            if (targetThread != 0 && targetThread != curThread && targetThread != fgThread) {
                attachedTarget = AttachThreadInput(curThread, targetThread, true);
            }
            SetWindowPos(hWnd, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
            SetWindowPos(hWnd, new IntPtr(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
            SetFocus(hWnd);
        } finally {
            if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
            if (attachedFg) AttachThreadInput(curThread, fgThread, false);
        }

        System.Threading.Thread.Sleep(150);
        if (IsWindowOrSameProcessForeground(hWnd)) {
            return true;
        }

        var altDown = new INPUT[] { MakeKey(0x12, 0, 0) };
        var altUp = new INPUT[] { MakeKey(0x12, 0, 0x0002) };
        SendInput(1, altDown, Marshal.SizeOf(typeof(INPUT)));
        try {
            SwitchToThisWindow(hWnd, true);
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
        } finally {
            SendInput(1, altUp, Marshal.SizeOf(typeof(INPUT)));
        }

        System.Threading.Thread.Sleep(150);
        return IsWindowOrSameProcessForeground(hWnd);
    }

    public static void ClickScreenPoint(int x, int y) {
        SetCursorPos(x, y);
        System.Threading.Thread.Sleep(25);
        var down = new INPUT { type = 0 };
        down.u.mi.dwFlags = 0x0002;
        var up = new INPUT { type = 0 };
        up.u.mi.dwFlags = 0x0004;
        SendInput(2, new INPUT[] { down, up }, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void DoubleClickScreenPoint(int x, int y) {
        ClickScreenPoint(x, y);
        System.Threading.Thread.Sleep(70);
        ClickScreenPoint(x, y);
    }

    public static void SendSelectAllAndTypeDigits(string text) {
        var inputs = new List<INPUT>();
        inputs.Add(MakeKey(0x11, 0, 0));
        inputs.Add(MakeKey(0x41, 0, 0));
        inputs.Add(MakeKey(0x41, 0, 0x0002));
        inputs.Add(MakeKey(0x11, 0, 0x0002));
        inputs.Add(MakeKey(0x2E, 0, 0));
        inputs.Add(MakeKey(0x2E, 0, 0x0002));
        foreach (char c in text) {
            inputs.Add(MakeKey(0, c, 0x0004));
            inputs.Add(MakeKey(0, c, 0x0004 | 0x0002));
        }
        var arr = inputs.ToArray();
        SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendPasswordAndConfirm(string password) {
        if (string.IsNullOrEmpty(password)) return;
        var inputs = new List<INPUT>();
        foreach (char c in password) {
            inputs.Add(MakeKey(0, c, 0x0004));
            inputs.Add(MakeKey(0, c, 0x0004 | 0x0002));
        }
        inputs.Add(MakeKey(0x0D, 0, 0));
        inputs.Add(MakeKey(0x0D, 0, 0x0002));
        var arr = inputs.ToArray();
        SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendEnterKey() {
        var arr = new INPUT[] {
            MakeKey(0x0D, 0, 0),
            MakeKey(0x0D, 0, 0x0002)
        };
        SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    }

    static INPUT MakeKey(ushort vk, ushort scan, uint flags) {
        var i = new INPUT { type = 1 };
        i.u.ki.wVk = vk;
        i.u.ki.wScan = scan;
        i.u.ki.dwFlags = flags;
        return i;
    }
}

public class MhisNoActivateBannerForm : Form {
    readonly Label titleLabel;
    readonly Label detailLabel;

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x08000000 | 0x00000080 | 0x00000008;
            return cp;
        }
    }

    public MhisNoActivateBannerForm() {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        TopMost = true;
        ShowInTaskbar = false;
        BackColor = Color.FromArgb(30, 41, 59);
        ForeColor = Color.White;
        ClientSize = new Size(520, 74);
        var area = Screen.PrimaryScreen.WorkingArea;
        Location = new Point(area.Right - Width - 20, 20);

        titleLabel = new Label {
            Text = "MHIS 통계 5종 자동 수집 중 (마우스·키보드 조작 금지)",
            Font = new Font("Malgun Gothic", 10f, FontStyle.Bold),
            ForeColor = Color.FromArgb(253, 224, 71),
            Location = new Point(14, 10),
            AutoSize = true
        };
        detailLabel = new Label {
            Text = "준비 중...",
            Font = new Font("Malgun Gothic", 9f, FontStyle.Regular),
            ForeColor = Color.White,
            Location = new Point(14, 38),
            Size = new Size(492, 28)
        };
        Controls.Add(titleLabel);
        Controls.Add(detailLabel);
    }

    public void SetDetailText(string text) {
        detailLabel.Text = text;
        Application.DoEvents();
    }
}
"@
    }
}

$script:ActiveBanner = $null
$script:AllowedMhisProcessNames = @('MiPlatform330U', 'MiPlatform330')

function Show-MhisWorkingBanner {
    param([string]$InitialText)
    if (-not $script:IsWindowsHost) { return }
    if ($null -eq $script:ActiveBanner -or $script:ActiveBanner.IsDisposed) {
        $script:ActiveBanner = [MhisNoActivateBannerForm]::new()
        $script:ActiveBanner.Show()
    }
    $script:ActiveBanner.SetDetailText($InitialText)
}

function Update-MhisWorkingBanner {
    param([string]$DetailText)
    if (-not $script:IsWindowsHost) { return }
    if ($null -ne $script:ActiveBanner -and -not $script:ActiveBanner.IsDisposed) {
        $script:ActiveBanner.SetDetailText($DetailText)
    }
}

function Hide-MhisWorkingBanner {
    if (-not $script:IsWindowsHost) { return }
    if ($null -ne $script:ActiveBanner -and -not $script:ActiveBanner.IsDisposed) {
        $script:ActiveBanner.Close()
        $script:ActiveBanner.Dispose()
    }
    $script:ActiveBanner = $null
}

function Get-WindowsMhisMatchedProcessIds {
    param($Config)
    $pidSet = [System.Collections.Generic.HashSet[uint32]]::new()
    $procNames = if ($null -ne $Config -and $null -ne $Config.PSObject.Properties['MhisProcessNames'] -and $null -ne $Config.MhisProcessNames) {
        @($Config.MhisProcessNames)
    } else {
        @($script:AllowedMhisProcessNames)
    }
    foreach ($pName in $procNames) {
        if ([string]::IsNullOrWhiteSpace([string]$pName)) { continue }
        $found = @(Get-Process -Name ([string]$pName) -ErrorAction SilentlyContinue)
        foreach ($proc in $found) {
            if ($null -eq $proc) { continue }
            [void]$pidSet.Add([uint32]$proc.Id)
        }
    }
    return ,$pidSet
}

function Get-WindowsMhisTopWindows {
    param(
        $Config,
        [int]$MinWidth = 40,
        [int]$MinHeight = 40,
        [bool]$ExcludeAlertDialogs = $false
    )
    if (-not $script:IsWindowsHost) {
        throw [System.PlatformNotSupportedException]::new('Win32 창 감지는 Windows 환경에서만 실행됩니다.')
    }

    $pidSet = Get-WindowsMhisMatchedProcessIds -Config $Config
    if ($pidSet.Count -eq 0) {
        return [PSCustomObject]@{
            ProcessFound = $false
            ProcessIds   = @()
            AllWindows   = @()
            MhisWindows  = @()
        }
    }

    $allWindows = @([MhisCollectorWin32]::GetVisibleTopWindows())
    $filtered = [System.Collections.Generic.List[object]]::new()
    foreach ($win in $allWindows) {
        if (-not $pidSet.Contains([uint32]$win.ProcessId)) { continue }
        if ([int]$win.Width -le $MinWidth -or [int]$win.Height -le $MinHeight) { continue }
        if ($ExcludeAlertDialogs -and ([string]$win.ClassName -eq '#32770')) { continue }
        [void]$filtered.Add($win)
    }
    $ordered = @($filtered | Sort-Object -Property @{ Expression = { [int64]$_.Width * [int64]$_.Height }; Descending = $true })

    $pidArray = [System.Collections.Generic.List[uint32]]::new()
    foreach ($p in $pidSet) { [void]$pidArray.Add([uint32]$p) }

    return [PSCustomObject]@{
        ProcessFound = $true
        ProcessIds   = @($pidArray)
        AllWindows   = $allWindows
        MhisWindows  = $ordered
    }
}

function Get-WindowsMhisSearchRoots {
    param($Config)
    $winGroup = Get-WindowsMhisTopWindows -Config $Config -MinWidth 10 -MinHeight 10 -ExcludeAlertDialogs $true
    $roots = [System.Collections.Generic.List[object]]::new()
    foreach ($win in $winGroup.MhisWindows) {
        try {
            $el = [System.Windows.Automation.AutomationElement]::FromHandle($win.Handle)
            if ($null -ne $el) {
                [void]$roots.Add([PSCustomObject]@{
                    Handle    = $win.Handle
                    ProcessId = [uint32]$win.ProcessId
                    Title     = [string]$win.Title
                    ClassName = [string]$win.ClassName
                    Top       = [int]$win.Top
                    Width     = [int]$win.Width
                    Height    = [int]$win.Height
                    Element   = $el
                })
            }
        } catch {
        }
    }
    return @($roots)
}

function Get-WindowsMhisSnapshot {
    param($Config)
    $winGroup = Get-WindowsMhisTopWindows -Config $Config -MinWidth 40 -MinHeight 40 -ExcludeAlertDialogs $false
    if (-not $winGroup.ProcessFound) {
        return [PSCustomObject]@{
            ProcessFound         = $false
            HasVisibleMainWindow = $false
            MainWindowHandle     = [IntPtr]::Zero
            MainWindowTitle      = ''
            MainWindowWidth      = 0
            MainWindowHeight     = 0
            WindowCount          = 0
            WindowHandles        = @()
            ModalTitles          = @()
            VisibleUiLabels      = @()
            UiaTreeUnavailable   = $false
        }
    }

    $mhisWindows = @($winGroup.MhisWindows)
    if ($mhisWindows.Count -eq 0) {
        return [PSCustomObject]@{
            ProcessFound         = $true
            HasVisibleMainWindow = $false
            MainWindowHandle     = [IntPtr]::Zero
            MainWindowTitle      = ''
            MainWindowWidth      = 0
            MainWindowHeight     = 0
            WindowCount          = 0
            WindowHandles        = @()
            ModalTitles          = @()
            VisibleUiLabels      = @()
            UiaTreeUnavailable   = $false
        }
    }

    $mainWin = $mhisWindows[0]
    $modalTitles = [System.Collections.Generic.List[string]]::new()
    foreach ($win in $mhisWindows) {
        if ($win.Handle -ne $mainWin.Handle -and -not [string]::IsNullOrWhiteSpace($win.Title)) {
            [void]$modalTitles.Add($win.Title)
        }
    }
    foreach ($win in $winGroup.AllWindows) {
        if ($win.Title -match 'XecureWeb|공동인증서|공인인증서|인증서 선택') {
            [void]$modalTitles.Add($win.Title)
        }
    }

    $uiLabels = [System.Collections.Generic.List[string]]::new()
    $seenLabels = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $roots = [System.Collections.Generic.List[object]]::new()
    foreach ($win in $mhisWindows) {
        try {
            $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle($win.Handle)
            if ($null -ne $rootEl) {
                [void]$roots.Add([PSCustomObject]@{
                    Handle  = $win.Handle
                    Top     = [int]$win.Top
                    Element = $rootEl
                })
            }
        } catch {
        }
    }

    $uiaUnavailable = ($roots.Count -eq 0)
    if (-not $uiaUnavailable) {
        try {
            $scan = Get-UiaElementsFromRoots -Roots @($roots)
            if ($scan.TotalCount -eq 0 -and $scan.FindAllCount -eq 0 -and $scan.RawViewCount -eq 0) {
                $uiaUnavailable = $true
            } else {
                foreach ($entry in $scan.Entries) {
                    if ($uiLabels.Count -ge 600) { break }
                    $nameVal = Read-UiaElementNameSafe -Element $entry.Element
                    if (-not [string]::IsNullOrWhiteSpace($nameVal)) {
                        $trimmedLabel = $nameVal.Trim()
                        if ($seenLabels.Add($trimmedLabel)) {
                            [void]$uiLabels.Add($trimmedLabel)
                        }
                    }
                }
            }
        } catch {
            $uiaUnavailable = $true
        }
    }

    return [PSCustomObject]@{
        ProcessFound         = $true
        HasVisibleMainWindow = $true
        MainWindowHandle     = $mainWin.Handle
        MainWindowTitle      = $mainWin.Title
        MainWindowWidth      = $mainWin.Width
        MainWindowHeight     = $mainWin.Height
        WindowCount          = $mhisWindows.Count
        WindowHandles        = @($mhisWindows | ForEach-Object { $_.Handle })
        ModalTitles          = @($modalTitles)
        VisibleUiLabels      = @($uiLabels)
        UiaTreeUnavailable   = $uiaUnavailable
    }
}

function Capture-WindowsForegroundWindow {
    if (-not $script:IsWindowsHost) {
        return $null
    }
    $fgHwnd = [MhisCollectorWin32]::GetForegroundWindow()
    if ($fgHwnd -eq [IntPtr]::Zero -or (-not [MhisCollectorWin32]::IsWindow($fgHwnd))) {
        return $null
    }
    $fgPid = [uint32]0
    [void][MhisCollectorWin32]::GetWindowThreadProcessId($fgHwnd, [ref]$fgPid)
    return [PSCustomObject]@{
        Handle    = $fgHwnd
        ProcessId = $fgPid
        Title     = [MhisCollectorWin32]::ReadWindowTitle($fgHwnd)
    }
}

function Restore-WindowsForegroundWindow {
    param($PriorWindow)
    if (-not $script:IsWindowsHost -or $null -eq $PriorWindow) {
        return [PSCustomObject]@{ Restored = $false; Reason = 'NO_PRIOR_WINDOW' }
    }
    $targetHwnd = if ($null -ne $PriorWindow.PSObject.Properties['Handle']) { [IntPtr]$PriorWindow.Handle } else { [IntPtr]::Zero }
    if ($targetHwnd -eq [IntPtr]::Zero -or (-not [MhisCollectorWin32]::IsWindow($targetHwnd)) -or (-not [MhisCollectorWin32]::IsWindowVisible($targetHwnd))) {
        return [PSCustomObject]@{ Restored = $false; Reason = 'WINDOW_CLOSED_OR_HIDDEN' }
    }
    $ok = [MhisCollectorWin32]::ActivateWindow($targetHwnd)
    return [PSCustomObject]@{
        Restored = [bool]$ok
        Reason   = if ($ok) { 'RESTORED' } else { 'ACTIVATE_FAILED' }
    }
}

function Invoke-WindowsMhisForegroundActivation {
    param($Config)
    if (-not $script:IsWindowsHost) {
        throw [System.PlatformNotSupportedException]::new('Win32 창 전환은 Windows 환경에서만 실행됩니다.')
    }

    if ($null -ne $Config -and $null -ne $Config.PSObject.Properties['MhisProcessNames'] -and $null -ne $Config.MhisProcessNames) {
        $script:AllowedMhisProcessNames = @($Config.MhisProcessNames)
    }

    [MhisCollectorWin32]::WaitForMouseButtonsAndModifiersReleased(800)

    $snap = Get-WindowsMhisSnapshot -Config $Config
    $loginCheck = Test-MhisLoginSnapshot -Snapshot $snap
    if (-not $loginCheck.MhisLoggedIn) {
        return [PSCustomObject]@{
            Ok              = $false
            ReasonCode      = $loginCheck.ReasonCode
            Step            = 'MHIS 전면 전환'
            ReasonText      = $loginCheck.ReasonText
            ForegroundTitle = ''
        }
    }

    $candidateHandles = [System.Collections.Generic.List[IntPtr]]::new()
    if ($snap.MainWindowHandle -ne [IntPtr]::Zero) {
        [void]$candidateHandles.Add([IntPtr]$snap.MainWindowHandle)
    }
    if ($null -ne $snap.PSObject.Properties['WindowHandles'] -and $null -ne $snap.WindowHandles) {
        foreach ($wh in $snap.WindowHandles) {
            if ($null -ne $wh -and ([IntPtr]$wh -ne [IntPtr]::Zero) -and (-not $candidateHandles.Contains([IntPtr]$wh))) {
                [void]$candidateHandles.Add([IntPtr]$wh)
            }
        }
    }

    if ($candidateHandles.Count -eq 0) {
        return [PSCustomObject]@{
            Ok              = $false
            ReasonCode      = 'MHIS_WINDOW_HANDLE_MISSING'
            Step            = 'MHIS 전면 전환'
            ReasonText      = 'MHIS(MiPlatform330) 메인 창 핸들을 찾지 못해 전면으로 전환할 수 없습니다.'
            ForegroundTitle = ''
        }
    }

    $mhisHwnd = $candidateHandles[0]
    $activated = $false
    foreach ($candHwnd in $candidateHandles) {
        if ([MhisCollectorWin32]::ActivateWindow($candHwnd)) {
            $activated = $true
            $mhisHwnd = $candHwnd
            break
        }
    }
    Start-Sleep -Milliseconds 250

    $fgHwnd = [MhisCollectorWin32]::GetForegroundWindow()
    $fgTitle = [MhisCollectorWin32]::ReadWindowTitle($fgHwnd)
    $isMhisForeground = ($activated -or [MhisCollectorWin32]::IsWindowOrSameProcessForeground($mhisHwnd))
    if (-not $isMhisForeground) {
        $fgDesc = if ([string]::IsNullOrWhiteSpace($fgTitle)) { '알 수 없는 창' } else { $fgTitle }
        return [PSCustomObject]@{
            Ok              = $false
            ReasonCode      = 'MHIS_FOREGROUND_SWITCH_FAILED'
            Step            = 'MHIS 전면 전환'
            ReasonText      = "MHIS(MiPlatform330) 창을 전면으로 전환하지 못했습니다 (현재 전면 창: $fgDesc). MHIS 창이 최소화되어 있거나 다른 보안·모달 창에 가려져 있는지 확인해 주세요."
            ForegroundTitle = $fgDesc
        }
    }

    return [PSCustomObject]@{
        Ok              = $true
        ReasonCode      = 'MHIS_FOREGROUND_READY'
        Step            = 'MHIS 전면 전환'
        ReasonText      = 'MHIS(MiPlatform330) 창을 전면으로 전환했습니다.'
        ForegroundTitle = $fgTitle
    }
}

function Capture-WindowsInputBaseline {
    if (-not $script:IsWindowsHost) {
        return [PSCustomObject]@{
            CursorX       = 0
            CursorY       = 0
            LastInputTick = [long]0
        }
    }
    $pt = [MhisCollectorWin32]::ReadCursor()
    return [PSCustomObject]@{
        CursorX       = $pt.X
        CursorY       = $pt.Y
        LastInputTick = [long]([MhisCollectorWin32]::GetLastInputTick())
    }
}

function Read-WindowsCurrentInputState {
    param($Baseline)
    $pt = [MhisCollectorWin32]::ReadCursor()
    $fgHwnd = [MhisCollectorWin32]::GetForegroundWindow()
    $fgTitle = [MhisCollectorWin32]::ReadWindowTitle($fgHwnd)
    $fgPid = [uint32]0
    [void][MhisCollectorWin32]::GetWindowThreadProcessId($fgHwnd, [ref]$fgPid)

    $fgAllowed = $true
    if ($fgPid -ne 0 -and $fgPid -ne [uint32]$PID) {
        try {
            $fgProc = Get-Process -Id ([int]$fgPid) -ErrorAction Stop
            $pName = [string]$fgProc.ProcessName
            $isCustomMhis = $false
            foreach ($allowedName in $script:AllowedMhisProcessNames) {
                if ($pName.Equals([string]$allowedName, [System.StringComparison]::OrdinalIgnoreCase)) {
                    $isCustomMhis = $true
                    break
                }
            }
            if ((-not $isCustomMhis) -and ($pName -notmatch '^(?i)(MiPlatform|EXCEL|powershell|pwsh|conhost|csrss|dwm)')) {
                $fgAllowed = $false
            }
        } catch {
        }
    }

    return [PSCustomObject]@{
        CursorX           = $pt.X
        CursorY           = $pt.Y
        LastInputTick     = [long]([MhisCollectorWin32]::GetLastInputTick())
        EscapePressed     = [MhisCollectorWin32]::IsEscapeDown()
        ForegroundAllowed = $fgAllowed
        ForegroundTitle   = $fgTitle
    }
}

function Test-WindowsMidStepInterference {
    param(
        [Parameter(Mandatory = $true)]$Baseline,
        [Parameter(Mandatory = $true)]$Current,
        [int]$CursorTolerancePx = 12
    )
    if ([bool]$Current.EscapePressed) {
        return [PSCustomObject]@{
            Interrupted = $true
            Message     = '사용자가 ESC 키를 눌러 자동 수집을 즉시 중단했습니다.'
        }
    }
    $dx = [Math]::Abs([int]$Current.CursorX - [int]$Baseline.CursorX)
    $dy = [Math]::Abs([int]$Current.CursorY - [int]$Baseline.CursorY)
    if ($dx -gt $CursorTolerancePx -or $dy -gt $CursorTolerancePx) {
        return [PSCustomObject]@{
            Interrupted = $true
            Message     = '사용자가 마우스를 움직여 자동 수집을 즉시 중단했습니다.'
        }
    }
    $baseTick = [int64]$Baseline.LastInputTick
    $curTick = [int64]$Current.LastInputTick
    $tickDelta = ($curTick - $baseTick) -band 0xFFFFFFFFL
    if ($tickDelta -gt 0 -and $tickDelta -lt 0x80000000L) {
        return [PSCustomObject]@{
            Interrupted = $true
            Message     = '사용자의 키보드 또는 마우스 입력이 감지되어 자동 수집을 즉시 중단했습니다.'
        }
    }
    if (-not [bool]$Current.ForegroundAllowed) {
        $fgTitle = if (-not [string]::IsNullOrWhiteSpace([string]$Current.ForegroundTitle)) { [string]$Current.ForegroundTitle } else { '다른 창' }
        return [PSCustomObject]@{
            Interrupted = $true
            Message     = "사용자가 다른 창($fgTitle)을 활성화하여 자동 수집을 즉시 중단했습니다."
        }
    }
    return [PSCustomObject]@{
        Interrupted = $false
        Message     = ''
    }
}

function Invoke-SyntheticUiAction {
    param(
        [Parameter(Mandatory = $true)][scriptblock]$Action,
        [Parameter(Mandatory = $true)][ref]$BaselineRef,
        [int]$SettleMs = 200
    )
    & $Action
    if ($SettleMs -gt 0) {
        Start-Sleep -Milliseconds $SettleMs
    }
    if ($script:IsWindowsHost -or $null -eq $BaselineRef.Value) {
        $BaselineRef.Value = Capture-WindowsInputBaseline
    }
}

function ConvertTo-NormalizedUiaName {
    param([AllowNull()][AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) {
        return ''
    }
    return [regex]::Replace($Text.Trim(), '[\s\u200B\uFEFF]+', '')
}

function Read-UiaElementNameSafe {
    param($Element)
    if ($null -eq $Element) { return '' }
    try {
        if ($null -ne $Element.PSObject.Properties['Name'] -and $null -ne $Element.Name) {
            return [string]$Element.Name
        }
    } catch {
    }
    try {
        if ($null -ne $Element.Current) {
            return [string]$Element.Current.Name
        }
    } catch {
    }
    return ''
}

function Get-UiaElementUniqueKey {
    param($Element)
    if ($null -eq $Element) { return '' }
    try {
        if ($null -ne $Element.PSObject.Methods['GetRuntimeId']) {
            $rid = @($Element.GetRuntimeId())
            if ($rid.Count -gt 0) {
                return ('rid:' + ($rid -join '.'))
            }
        }
    } catch {
    }
    try {
        if ($null -ne $Element.PSObject.Properties['RuntimeId'] -and $null -ne $Element.RuntimeId) {
            $ridProp = @($Element.RuntimeId)
            if ($ridProp.Count -gt 0) {
                return ('rid:' + ($ridProp -join '.'))
            }
        }
    } catch {
    }
    return ('ref:' + [System.Runtime.CompilerServices.RuntimeHelpers]::GetHashCode($Element))
}

function Get-UiaElementControlKind {
    param($Element)
    if ($null -eq $Element) { return 'unknown' }
    $progName = ''
    try {
        if ($null -ne $Element.PSObject.Properties['ControlKind'] -and -not [string]::IsNullOrWhiteSpace([string]$Element.ControlKind)) {
            $progName = [string]$Element.ControlKind
        }
    } catch {
    }
    if ([string]::IsNullOrWhiteSpace($progName)) {
        try {
            if ($null -ne $Element.Current -and $null -ne $Element.Current.ControlType -and -not [string]::IsNullOrWhiteSpace([string]$Element.Current.ControlType.ProgrammaticName)) {
                $progName = [string]$Element.Current.ControlType.ProgrammaticName
            }
        } catch {
        }
    }
    if ([string]::IsNullOrWhiteSpace($progName)) {
        return 'unknown'
    }
    $short = ($progName -replace '^(?i)ControlType\.', '').Trim()
    switch -Regex ($short) {
        '^(?i)(TreeItem|tree_item)$'       { return 'tree_item' }
        '^(?i)(MenuItem|menu_item)$'       { return 'menu_item' }
        '^(?i)(Button|button)$'            { return 'button' }
        '^(?i)(TabItem|tab_item)$'         { return 'tab_item' }
        '^(?i)(ListItem|list_item)$'       { return 'list_item' }
        '^(?i)(ComboBox|combo_box)$'       { return 'combo_box' }
        '^(?i)(RadioButton|radio_button)$' { return 'radio_button' }
        '^(?i)(CheckBox|check_box)$'       { return 'check_box' }
        '^(?i)(Hyperlink|hyperlink)$'      { return 'hyperlink' }
        '^(?i)(SplitButton|split_button)$' { return 'split_button' }
        '^(?i)(DataItem|data_item)$'       { return 'data_item' }
        '^(?i)(Edit|edit)$'                { return 'edit' }
        '^(?i)(Text|text)$'                { return 'text' }
        '^(?i)(Pane|pane)$'                { return 'pane' }
        '^(?i)(Window|window)$'            { return 'window' }
        default                            { return $short.ToLowerInvariant() }
    }
}

function Get-UiaControlPriorityRank {
    param(
        [string]$ControlKind,
        [string[]]$PreferredKinds = @('tree_item', 'menu_item')
    )
    $prefCount = 0
    if ($null -ne $PreferredKinds) {
        $prefCount = $PreferredKinds.Count
        for ($idx = 0; $idx -lt $prefCount; $idx++) {
            if ($ControlKind.Equals([string]$PreferredKinds[$idx], [System.StringComparison]::OrdinalIgnoreCase)) {
                return $idx
            }
        }
    }
    if ($ControlKind -in @('tree_item', 'menu_item', 'button', 'tab_item', 'list_item', 'combo_box', 'radio_button', 'check_box', 'hyperlink', 'split_button', 'data_item', 'edit')) {
        return ($prefCount + 1)
    }
    return ($prefCount + 2)
}

function Get-UiaExpandCollapseAccess {
    param($Element)
    if ($null -eq $Element) { return $null }
    try {
        if ($null -ne $Element.PSObject.Properties['ExpandCollapsePattern'] -and $null -ne $Element.ExpandCollapsePattern) {
            return $Element.ExpandCollapsePattern
        }
    } catch {
    }
    if (-not $script:IsWindowsHost) { return $null }
    try {
        $ecPattern = $null
        if ($Element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ecPattern) -and $null -ne $ecPattern) {
            return $ecPattern
        }
    } catch {
    }
    return $null
}

function Get-UiaInvokePatternAccess {
    param($Element)
    if ($null -eq $Element) { return $null }
    try {
        if ($null -ne $Element.PSObject.Properties['InvokePattern'] -and $null -ne $Element.InvokePattern) {
            return $Element.InvokePattern
        }
    } catch {
    }
    if (-not $script:IsWindowsHost) { return $null }
    try {
        $invokePattern = $null
        if ($Element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invokePattern) -and $null -ne $invokePattern) {
            return $invokePattern
        }
    } catch {
    }
    return $null
}

function Get-UiaSelectionItemPatternAccess {
    param($Element)
    if ($null -eq $Element) { return $null }
    try {
        if ($null -ne $Element.PSObject.Properties['SelectionItemPattern'] -and $null -ne $Element.SelectionItemPattern) {
            return $Element.SelectionItemPattern
        }
    } catch {
    }
    if (-not $script:IsWindowsHost) { return $null }
    try {
        $selPattern = $null
        if ($Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selPattern) -and $null -ne $selPattern) {
            return $selPattern
        }
    } catch {
    }
    return $null
}

function Add-UiaRawViewDescendantsRecursive {
    param(
        $Node,
        $Walker,
        [System.Collections.Generic.List[object]]$Buffer,
        [System.Collections.Generic.HashSet[string]]$VisitedKeys,
        [int]$Depth = 0,
        [int]$MaxDepth = 36,
        [int]$MaxNodes = 6000,
        [int]$MaxSiblingsPerParent = 400
    )
    if ($null -eq $Node -or $null -eq $Walker) { return }
    if ($Depth -ge $MaxDepth -or $Buffer.Count -ge $MaxNodes) { return }

    $child = $null
    try {
        $child = $Walker.GetFirstChild($Node)
    } catch {
        $child = $null
    }

    $directChildren = [System.Collections.Generic.List[object]]::new()
    $siblingCount = 0
    while ($null -ne $child -and $Buffer.Count -lt $MaxNodes -and $siblingCount -lt $MaxSiblingsPerParent) {
        $siblingCount += 1
        $key = Get-UiaElementUniqueKey -Element $child
        $isNew = $true
        if (-not [string]::IsNullOrEmpty($key)) {
            $isNew = $VisitedKeys.Add($key)
        }
        if ($isNew) {
            [void]$Buffer.Add($child)
            [void]$directChildren.Add($child)
        }

        $nextChild = $null
        try {
            $nextChild = $Walker.GetNextSibling($child)
        } catch {
            $nextChild = $null
        }
        $child = $nextChild
    }

    foreach ($dc in $directChildren) {
        if ($Buffer.Count -ge $MaxNodes) { break }
        $dcKind = Get-UiaElementControlKind -Element $dc
        $nextSiblingLimit = if ($dcKind -eq 'data_item') { 8 } else { $MaxSiblingsPerParent }
        Add-UiaRawViewDescendantsRecursive `
            -Node $dc `
            -Walker $Walker `
            -Buffer $Buffer `
            -VisitedKeys $VisitedKeys `
            -Depth ($Depth + 1) `
            -MaxDepth $MaxDepth `
            -MaxNodes $MaxNodes `
            -MaxSiblingsPerParent $nextSiblingLimit
    }
}

function Get-UiaElementsFromRoots {
    param(
        $Roots,
        $Walker = $null
    )
    $rootList = [System.Collections.Generic.List[object]]::new()
    if ($null -ne $Roots) {
        if ($Roots -is [System.Array] -or ($Roots -is [System.Collections.IEnumerable] -and -not ($Roots -is [string]))) {
            foreach ($rItem in $Roots) {
                if ($null -ne $rItem) {
                    [void]$rootList.Add($rItem)
                }
            }
        } else {
            [void]$rootList.Add($Roots)
        }
    }

    $entries = [System.Collections.Generic.List[object]]::new()
    $seenKeys = [System.Collections.Generic.HashSet[string]]::new()
    $validWindowCount = 0
    $findAllTotal = 0
    $rawViewTotal = 0

    $effectiveWalker = $Walker
    if ($null -eq $effectiveWalker -and $script:IsWindowsHost) {
        try {
            $effectiveWalker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        } catch {
            $effectiveWalker = $null
        }
    }

    foreach ($rEntry in $rootList) {
        $rootEl = $null
        $winHandle = [IntPtr]::Zero
        $winTop = $null

        $hasWrappedElement = $false
        try {
            if ($null -ne $rEntry.PSObject.Properties['Element'] -and $null -ne $rEntry.Element) {
                $hasWrappedElement = $true
            }
        } catch {
            $hasWrappedElement = $false
        }

        if ($hasWrappedElement) {
            $rootEl = $rEntry.Element
            try {
                if ($null -ne $rEntry.PSObject.Properties['Handle'] -and $null -ne $rEntry.Handle) {
                    $winHandle = [IntPtr]$rEntry.Handle
                }
            } catch {
                $winHandle = [IntPtr]::Zero
            }
            try {
                if ($null -ne $rEntry.PSObject.Properties['Top'] -and $null -ne $rEntry.Top) {
                    $winTop = [int]$rEntry.Top
                }
            } catch {
                $winTop = $null
            }
        } else {
            $rootEl = $rEntry
        }

        if ($null -eq $rootEl) { continue }
        $validWindowCount += 1

        try {
            $foundAll = $null
            if ($script:IsWindowsHost -and ($rootEl -is [System.Windows.Automation.AutomationElement])) {
                $foundAll = $rootEl.FindAll(
                    [System.Windows.Automation.TreeScope]::Descendants,
                    [System.Windows.Automation.Condition]::TrueCondition
                )
            } elseif ($null -ne $rootEl.PSObject.Methods['FindAll']) {
                $foundAll = $rootEl.FindAll()
            }
            if ($null -ne $foundAll) {
                $faCount = [int]$foundAll.Count
                $findAllTotal += $faCount
                for ($i = 0; $i -lt $faCount; $i++) {
                    $item = $foundAll[$i]
                    if ($null -eq $item) { continue }
                    $itemKey = Get-UiaElementUniqueKey -Element $item
                    if ([string]::IsNullOrEmpty($itemKey) -or $seenKeys.Add($itemKey)) {
                        [void]$entries.Add([PSCustomObject]@{
                            Element      = $item
                            WindowHandle = $winHandle
                            WindowTop    = $winTop
                            Source       = 'FindAll'
                        })
                    }
                }
            }
        } catch {
        }

        $rootSpecificWalker = $effectiveWalker
        if ($null -eq $rootSpecificWalker) {
            try {
                if ($null -ne $rEntry.PSObject.Properties['Walker'] -and $null -ne $rEntry.Walker) {
                    $rootSpecificWalker = $rEntry.Walker
                } elseif ($null -ne $rootEl.PSObject.Properties['Walker'] -and $null -ne $rootEl.Walker) {
                    $rootSpecificWalker = $rootEl.Walker
                }
            } catch {
                $rootSpecificWalker = $null
            }
        }

        if ($null -ne $rootSpecificWalker) {
            $rawBuffer = [System.Collections.Generic.List[object]]::new()
            $rawVisited = [System.Collections.Generic.HashSet[string]]::new()
            $rootKey = Get-UiaElementUniqueKey -Element $rootEl
            if (-not [string]::IsNullOrEmpty($rootKey)) {
                [void]$rawVisited.Add($rootKey)
            }
            Add-UiaRawViewDescendantsRecursive `
                -Node $rootEl `
                -Walker $rootSpecificWalker `
                -Buffer $rawBuffer `
                -VisitedKeys $rawVisited `
                -Depth 0 `
                -MaxDepth 36 `
                -MaxNodes 6000 `
                -MaxSiblingsPerParent 400
            $rawViewTotal += $rawBuffer.Count
            foreach ($rawItem in $rawBuffer) {
                if ($null -eq $rawItem) { continue }
                $rawKey = Get-UiaElementUniqueKey -Element $rawItem
                if ([string]::IsNullOrEmpty($rawKey) -or $seenKeys.Add($rawKey)) {
                    [void]$entries.Add([PSCustomObject]@{
                        Element      = $rawItem
                        WindowHandle = $winHandle
                        WindowTop    = $winTop
                        Source       = 'RawView'
                    })
                }
            }
        }
    }

    return [PSCustomObject]@{
        WindowCount  = $validWindowCount
        FindAllCount = $findAllTotal
        RawViewCount = $rawViewTotal
        TotalCount   = $entries.Count
        Entries      = @($entries)
    }
}

function Select-UiaElementEntryByNames {
    param(
        $ScanResult,
        [string[]]$CandidateNames,
        [bool]$ExactMatch = $false,
        [string[]]$PreferredKinds = @('tree_item', 'menu_item')
    )
    if ($null -eq $ScanResult -or $null -eq $CandidateNames -or $CandidateNames.Count -eq 0) {
        return $null
    }

    $preparedCandidates = [System.Collections.Generic.List[object]]::new()
    for ($cIdx = 0; $cIdx -lt $CandidateNames.Count; $cIdx++) {
        $rawCand = $CandidateNames[$cIdx]
        if ([string]::IsNullOrWhiteSpace($rawCand)) { continue }
        $cTrim = $rawCand.Trim()
        $cNorm = ConvertTo-NormalizedUiaName -Text $cTrim
        [void]$preparedCandidates.Add([PSCustomObject]@{
            Index      = $cIdx
            Trimmed    = $cTrim
            Normalized = $cNorm
        })
    }
    if ($preparedCandidates.Count -eq 0) {
        return $null
    }

    $bestEntry = $null
    $bestRank = $null
    $entryList = @($ScanResult.Entries)

    for ($idx = 0; $idx -lt $entryList.Count; $idx++) {
        $entry = $entryList[$idx]
        $el = $entry.Element
        if ($null -eq $el) { continue }
        $elName = Read-UiaElementNameSafe -Element $el
        if ([string]::IsNullOrWhiteSpace($elName)) { continue }

        $elTrim = $elName.Trim()
        $elNorm = ConvertTo-NormalizedUiaName -Text $elTrim

        $bestTierForEl = 99
        $matchedCandIdx = -1
        foreach ($cand in $preparedCandidates) {
            $tier = -1
            if ($elTrim.Equals($cand.Trimmed, [System.StringComparison]::OrdinalIgnoreCase)) {
                $tier = 0
            } elseif ((-not [string]::IsNullOrEmpty($cand.Normalized)) -and $elNorm.Equals($cand.Normalized, [System.StringComparison]::OrdinalIgnoreCase)) {
                $tier = 1
            } elseif (-not $ExactMatch) {
                if ($elTrim.IndexOf($cand.Trimmed, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                    $tier = 2
                } elseif ((-not [string]::IsNullOrEmpty($cand.Normalized)) -and ($elNorm.IndexOf($cand.Normalized, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)) {
                    $tier = 3
                }
            }

            if ($tier -ge 0 -and $tier -lt $bestTierForEl) {
                $bestTierForEl = $tier
                $matchedCandIdx = [int]$cand.Index
            }
        }

        if ($matchedCandIdx -lt 0) { continue }

        $kind = Get-UiaElementControlKind -Element $el
        $isExactGroup = if ($bestTierForEl -le 1) { 0 } else { 1 }
        $controlRank = Get-UiaControlPriorityRank -ControlKind $kind -PreferredKinds $PreferredKinds
        $hasExpandRank = if ($null -ne (Get-UiaExpandCollapseAccess -Element $el)) { 0 } else { 1 }
        $disabledRank = 0
        try {
            if ($null -ne $el.Current -and (-not [bool]$el.Current.IsEnabled)) {
                $disabledRank = 1
            }
        } catch {
            $disabledRank = 0
        }

        $candidateRank = @($isExactGroup, $controlRank, $bestTierForEl, $hasExpandRank, $matchedCandIdx, $disabledRank, $idx)
        $isBetter = ($null -eq $bestRank)
        if (-not $isBetter) {
            for ($k = 0; $k -lt $candidateRank.Count; $k++) {
                if ($candidateRank[$k] -lt $bestRank[$k]) {
                    $isBetter = $true
                    break
                }
                if ($candidateRank[$k] -gt $bestRank[$k]) {
                    break
                }
            }
        }

        if ($isBetter) {
            $bestRank = $candidateRank
            $bestEntry = $entry
        }
    }

    return $bestEntry
}

function Find-UiaElementEntryByNames {
    param(
        $Root,
        [string[]]$CandidateNames,
        [bool]$ExactMatch = $false,
        [string[]]$PreferredKinds = @('tree_item', 'menu_item'),
        $Walker = $null
    )
    if ($null -eq $Root -or $null -eq $CandidateNames -or $CandidateNames.Count -eq 0) {
        return $null
    }
    $scan = Get-UiaElementsFromRoots -Roots $Root -Walker $Walker
    return (Select-UiaElementEntryByNames `
        -ScanResult $scan `
        -CandidateNames $CandidateNames `
        -ExactMatch $ExactMatch `
        -PreferredKinds $PreferredKinds)
}

function Find-UiaElementByNames {
    param(
        $Root,
        [string[]]$CandidateNames,
        [bool]$ExactMatch = $false,
        [string[]]$PreferredKinds = @('tree_item', 'menu_item'),
        $Walker = $null
    )
    $matched = Find-UiaElementEntryByNames `
        -Root $Root `
        -CandidateNames $CandidateNames `
        -ExactMatch $ExactMatch `
        -PreferredKinds $PreferredKinds `
        -Walker $Walker
    if ($null -eq $matched) {
        return $null
    }
    return $matched.Element
}

function Test-IsSafeMhisMenuDiagnosticLabel {
    param(
        [AllowNull()][AllowEmptyString()][string]$Name,
        [string]$ControlKind = 'unknown'
    )
    if ([string]::IsNullOrWhiteSpace($Name)) {
        return $false
    }
    if ($ControlKind -in @('edit', 'data_item')) {
        return $false
    }

    $clean = [regex]::Replace($Name.Trim(), '\s+', ' ')
    if ($clean.Length -lt 2 -or $clean.Length -gt 24) {
        return $false
    }
    if ($clean -match '[\r\n\t@:,;"''<>]|○○|[○◯〇]{2,}|\d{3,}|\d+\s*[-./]\s*\d+') {
        return $false
    }
    if ($clean -match '성명|이름|연락처|전화|휴대폰|생년월일|주민|주소|보호자|대상자|환자|내담자|상담자|담당자|등록자|퇴록처리자|진단명|진단코드') {
        return $false
    }
    if ($clean -match '(^|\s)[가-힣]{2,4}님(\s|$)|님$') {
        return $false
    }
    if ($clean -notmatch '통계|지표|사례|회원|개별상담|자원조정|접수상담|일반상담|등퇴록|ISP|수립|의뢰|연계|정신건강|유틸리티') {
        return $false
    }

    $knownMenuTokensPattern = '통계|및|지표|사례|관리|회원|현황|등퇴록|개별|상담|자원|조정|접수|일반|내역|목록|대장|조회|등록|퇴록|기준일|수|ISP|수립|영역|정보|계획|연계|의뢰|정신|건강|증진|복지|중증|질환|아동|청소년|성인|자살|예방|유족|중독|유틸리티|시스템|메뉴|화면|열린창|닫기|보고|집계'
    $strippedKnown = [regex]::Replace($clean, "(?i)($knownMenuTokensPattern)", '')
    $strippedKnown = [regex]::Replace($strippedKnown, '[\s·/\(\)\[\]_\-\.\d]+', '')

    if ($ControlKind -notin @('tree_item', 'menu_item')) {
        if ($strippedKnown.Length -gt 0) {
            return $false
        }
    } else {
        if ($clean -match '^[가-힣]{2,4}\s+(회원|사례|상담)$' -or $clean -match '^(회원|사례|상담)\s+[가-힣]{2,4}$') {
            if ($strippedKnown.Length -gt 0) {
                return $false
            }
        }
    }

    return $true
}

function Format-MhisMenuSearchDiagnostics {
    param(
        $ScanResult,
        [int]$Attempts = 1,
        [int]$MaxMenuSamples = 8
    )
    $winCount = if ($null -ne $ScanResult -and $null -ne $ScanResult.PSObject.Properties['WindowCount']) { [int]$ScanResult.WindowCount } else { 0 }
    $totalCount = if ($null -ne $ScanResult -and $null -ne $ScanResult.PSObject.Properties['TotalCount']) { [int]$ScanResult.TotalCount } else { 0 }
    $findAllCount = if ($null -ne $ScanResult -and $null -ne $ScanResult.PSObject.Properties['FindAllCount']) { [int]$ScanResult.FindAllCount } else { 0 }
    $rawViewCount = if ($null -ne $ScanResult -and $null -ne $ScanResult.PSObject.Properties['RawViewCount']) { [int]$ScanResult.RawViewCount } else { 0 }

    $menuSamples = [System.Collections.Generic.List[string]]::new()
    $otherSamples = [System.Collections.Generic.List[string]]::new()
    $seenSamples = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

    if ($null -ne $ScanResult -and $null -ne $ScanResult.PSObject.Properties['Entries'] -and $null -ne $ScanResult.Entries) {
        foreach ($entry in $ScanResult.Entries) {
            if ($null -eq $entry -or $null -eq $entry.Element) { continue }
            $rawName = Read-UiaElementNameSafe -Element $entry.Element
            if ([string]::IsNullOrWhiteSpace($rawName)) { continue }
            $kind = Get-UiaElementControlKind -Element $entry.Element
            if (-not (Test-IsSafeMhisMenuDiagnosticLabel -Name $rawName -ControlKind $kind)) {
                continue
            }
            $cleanLabel = [regex]::Replace($rawName.Trim(), '\s+', ' ')
            $formatted = "${kind}:${cleanLabel}"
            if (-not $seenSamples.Add($formatted)) { continue }
            if ($kind -in @('tree_item', 'menu_item')) {
                [void]$menuSamples.Add($formatted)
            } else {
                [void]$otherSamples.Add($formatted)
            }
        }
    }

    $combined = [System.Collections.Generic.List[string]]::new()
    foreach ($s in $menuSamples) {
        if ($combined.Count -ge $MaxMenuSamples) { break }
        [void]$combined.Add($s)
    }
    foreach ($s in $otherSamples) {
        if ($combined.Count -ge $MaxMenuSamples) { break }
        [void]$combined.Add($s)
    }

    $sampleText = if ($combined.Count -gt 0) { ($combined -join ', ') } else { '없음' }
    return "(진단: 탐색 창 ${winCount}개, 요소 ${totalCount}개[FindAll ${findAllCount}/RawView ${rawViewCount}], 시도 ${Attempts}회, 감지된 메뉴 후보: ${sampleText})"
}

function Get-UiaElementScreenPoint {
    param(
        $Element,
        $FallbackPoint = $null
    )
    if ($null -ne $Element) {
        try {
            if ($null -ne $Element.Current -and $null -ne $Element.Current.BoundingRectangle) {
                $rect = $Element.Current.BoundingRectangle
                if (
                    (-not [bool]$rect.IsEmpty) -and
                    (-not [double]::IsNaN([double]$rect.Left)) -and
                    (-not [double]::IsInfinity([double]$rect.Left)) -and
                    (-not [double]::IsNaN([double]$rect.Top)) -and
                    (-not [double]::IsInfinity([double]$rect.Top)) -and
                    ([double]$rect.Width -gt 2) -and
                    ([double]$rect.Height -gt 2)
                ) {
                    $cx = [int]([double]$rect.Left + ([double]$rect.Width / 2.0))
                    $cy = [int]([double]$rect.Top + ([double]$rect.Height / 2.0))
                    return [PSCustomObject]@{ Found = $true; X = $cx; Y = $cy }
                }
            }
        } catch {
        }

        try {
            if ($null -ne $Element.PSObject.Methods['TryGetClickablePoint']) {
                $pt = $null
                if ($Element.TryGetClickablePoint([ref]$pt) -and $null -ne $pt) {
                    return [PSCustomObject]@{ Found = $true; X = [int]$pt.X; Y = [int]$pt.Y }
                }
            }
        } catch {
        }
    }

    if ($null -ne $FallbackPoint -and $null -ne $FallbackPoint.PSObject.Properties['Found'] -and [bool]$FallbackPoint.Found) {
        return [PSCustomObject]@{
            Found = $true
            X     = [int]$FallbackPoint.X
            Y     = [int]$FallbackPoint.Y
        }
    }

    return [PSCustomObject]@{ Found = $false; X = 0; Y = 0 }
}

function Invoke-UiaElementMouseClick {
    param(
        $Element = $null,
        [Parameter(Mandatory = $true)][ref]$BaselineRef,
        $OwnerWindowHandle = [IntPtr]::Zero,
        [bool]$DoubleClick = $false,
        $FallbackPoint = $null,
        [scriptblock]$ClickPointAction = $null,
        [scriptblock]$DoubleClickPointAction = $null
    )
    $pt = Get-UiaElementScreenPoint -Element $Element -FallbackPoint $FallbackPoint
    if (-not $pt.Found) {
        return $false
    }

    $explicitOwnerHwnd = [IntPtr]::Zero
    if ($null -ne $OwnerWindowHandle) {
        try { $explicitOwnerHwnd = [IntPtr]$OwnerWindowHandle } catch { $explicitOwnerHwnd = [IntPtr]::Zero }
    }

    $targetHwnd = $explicitOwnerHwnd
    if ($targetHwnd -eq [IntPtr]::Zero -and $null -ne $Element) {
        try {
            if ($null -ne $Element.Current -and $null -ne $Element.Current.PSObject.Properties['NativeWindowHandle']) {
                $nativeVal = [int]$Element.Current.NativeWindowHandle
                if ($nativeVal -ne 0) {
                    $targetHwnd = [IntPtr]$nativeVal
                }
            }
        } catch {
            $targetHwnd = [IntPtr]::Zero
        }
    }

    $hasExplicitOwner = ($explicitOwnerHwnd -ne [IntPtr]::Zero)

    if ($DoubleClick) {
        $dblCallback = $DoubleClickPointAction
        if ($null -eq $dblCallback -and $null -ne $ClickPointAction) {
            $singleCb = $ClickPointAction
            $dblCallback = {
                param([int]$X, [int]$Y, $Hwnd)
                & $singleCb $X $Y $Hwnd
                Start-Sleep -Milliseconds 60
                & $singleCb $X $Y $Hwnd
            }.GetNewClosure()
        }
        if ($null -eq $dblCallback -and $script:IsWindowsHost) {
            $dblCallback = {
                param([int]$X, [int]$Y, $Hwnd)
                if ($null -ne $Hwnd -and ([IntPtr]$Hwnd -ne [IntPtr]::Zero)) {
                    $needActivate = if ($hasExplicitOwner) {
                        ([MhisCollectorWin32]::GetForegroundWindow() -ne [IntPtr]$Hwnd)
                    } else {
                        (-not [MhisCollectorWin32]::IsWindowOrSameProcessForeground([IntPtr]$Hwnd))
                    }
                    if ($needActivate) {
                        [void][MhisCollectorWin32]::ActivateWindow([IntPtr]$Hwnd)
                        Start-Sleep -Milliseconds 80
                    }
                }
                [MhisCollectorWin32]::DoubleClickScreenPoint($X, $Y)
            }.GetNewClosure()
        }
        if ($null -eq $dblCallback) {
            return $false
        }
        Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
            & $dblCallback $pt.X $pt.Y $targetHwnd
        }
        return $true
    }

    $clickCallback = $ClickPointAction
    if ($null -eq $clickCallback -and $script:IsWindowsHost) {
        $clickCallback = {
            param([int]$X, [int]$Y, $Hwnd)
            if ($null -ne $Hwnd -and ([IntPtr]$Hwnd -ne [IntPtr]::Zero)) {
                $needActivate = if ($hasExplicitOwner) {
                    ([MhisCollectorWin32]::GetForegroundWindow() -ne [IntPtr]$Hwnd)
                } else {
                    (-not [MhisCollectorWin32]::IsWindowOrSameProcessForeground([IntPtr]$Hwnd))
                }
                if ($needActivate) {
                    [void][MhisCollectorWin32]::ActivateWindow([IntPtr]$Hwnd)
                    Start-Sleep -Milliseconds 80
                }
            }
            [MhisCollectorWin32]::ClickScreenPoint($X, $Y)
        }.GetNewClosure()
    }
    if ($null -eq $clickCallback) {
        return $false
    }
    Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
        & $clickCallback $pt.X $pt.Y $targetHwnd
    }
    return $true
}

function Invoke-UiaElementClickInternal {
    param(
        [Parameter(Mandatory = $true)]$Element,
        [Parameter(Mandatory = $true)][ref]$BaselineRef,
        $OwnerWindowHandle = [IntPtr]::Zero,
        [bool]$PreferScreenClick = $false,
        [bool]$PreferScreenClickForTreeItem = $false,
        [bool]$DoubleClick = $false,
        [scriptblock]$ClickPointAction = $null,
        [scriptblock]$DoubleClickPointAction = $null
    )
    $cachedPoint = Get-UiaElementScreenPoint -Element $Element
    $kind = Get-UiaElementControlKind -Element $Element

    if ($DoubleClick) {
        $dblOk = Invoke-UiaElementMouseClick `
            -Element $Element `
            -BaselineRef $BaselineRef `
            -OwnerWindowHandle $OwnerWindowHandle `
            -DoubleClick $true `
            -FallbackPoint $cachedPoint `
            -ClickPointAction $ClickPointAction `
            -DoubleClickPointAction $DoubleClickPointAction
        if ($dblOk) {
            return 'MOUSE_DOUBLE_CLICKED'
        }
    }

    $shouldPreferMouse = (
        $PreferScreenClick -or
        ($PreferScreenClickForTreeItem -and $kind -eq 'tree_item') -or
        ($kind -eq 'edit')
    )
    if ($shouldPreferMouse) {
        $prefMouseOk = Invoke-UiaElementMouseClick `
            -Element $Element `
            -BaselineRef $BaselineRef `
            -OwnerWindowHandle $OwnerWindowHandle `
            -DoubleClick $false `
            -FallbackPoint $cachedPoint `
            -ClickPointAction $ClickPointAction `
            -DoubleClickPointAction $DoubleClickPointAction
        if ($prefMouseOk) {
            return 'MOUSE_CLICKED'
        }
    }

    $invokePattern = Get-UiaInvokePatternAccess -Element $Element
    if ($null -ne $invokePattern) {
        $invokedOk = $false
        try {
            Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
                $invokePattern.Invoke()
            }
            $invokedOk = $true
        } catch {
            $invokedOk = $false
        }
        if ($invokedOk) {
            return 'INVOKED'
        }
    }

    $selPattern = Get-UiaSelectionItemPatternAccess -Element $Element
    if ($null -ne $selPattern) {
        $selectedOk = $false
        try {
            Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
                $selPattern.Select()
            }
            $selectedOk = $true
            try {
                if ($null -ne $selPattern.Current -and $null -ne $selPattern.Current.PSObject.Properties['IsSelected'] -and (-not [bool]$selPattern.Current.IsSelected)) {
                    $selectedOk = $false
                }
            } catch {
            }
        } catch {
            $selectedOk = $false
        }
        if ($selectedOk) {
            return 'SELECTED'
        }
    }

    $fallbackMouseOk = Invoke-UiaElementMouseClick `
        -Element $Element `
        -BaselineRef $BaselineRef `
        -OwnerWindowHandle $OwnerWindowHandle `
        -DoubleClick $false `
        -FallbackPoint $cachedPoint `
        -ClickPointAction $ClickPointAction `
        -DoubleClickPointAction $DoubleClickPointAction
    if ($fallbackMouseOk) {
        return 'MOUSE_CLICKED'
    }

    $errName = Read-UiaElementNameSafe -Element $Element
    throw [System.InvalidOperationException]::new("화면 요소('$errName')를 클릭할 수 없습니다.")
}

function Invoke-UiaElementClick {
    param(
        [Parameter(Mandatory = $true)]$Element,
        [Parameter(Mandatory = $true)][ref]$BaselineRef,
        $OwnerWindowHandle = [IntPtr]::Zero,
        [bool]$PreferScreenClick = $false,
        [bool]$PreferScreenClickForTreeItem = $false,
        [bool]$DoubleClick = $false,
        [scriptblock]$ClickPointAction = $null,
        [scriptblock]$DoubleClickPointAction = $null
    )
    [void](Invoke-UiaElementClickInternal `
        -Element $Element `
        -BaselineRef $BaselineRef `
        -OwnerWindowHandle $OwnerWindowHandle `
        -PreferScreenClick $PreferScreenClick `
        -PreferScreenClickForTreeItem $PreferScreenClickForTreeItem `
        -DoubleClick $DoubleClick `
        -ClickPointAction $ClickPointAction `
        -DoubleClickPointAction $DoubleClickPointAction)
}

function Invoke-UiaMenuElementAction {
    param(
        [Parameter(Mandatory = $true)]$Element,
        [Parameter(Mandatory = $true)][ref]$BaselineRef,
        [bool]$IsFinalStep = $false,
        $OwnerWindowHandle = [IntPtr]::Zero,
        [scriptblock]$ClickPointAction = $null,
        [scriptblock]$DoubleClickPointAction = $null
    )
    $cachedPoint = Get-UiaElementScreenPoint -Element $Element
    $kind = Get-UiaElementControlKind -Element $Element
    $ecPattern = Get-UiaExpandCollapseAccess -Element $Element

    if (-not $IsFinalStep) {
        if ($null -ne $ecPattern) {
            $ecState = ''
            try {
                $ecState = [string]$ecPattern.Current.ExpandCollapseState
            } catch {
                $ecState = ''
            }

            if ($ecState -eq 'Expanded') {
                return 'ALREADY_EXPANDED'
            }

            if ($ecState -eq 'Collapsed' -or $ecState -eq 'PartiallyExpanded') {
                $expanded = $false
                try {
                    Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
                        $ecPattern.Expand()
                    }
                    $expanded = $true
                } catch {
                    $expanded = $false
                }

                if ($expanded) {
                    $afterState = ''
                    try {
                        $afterState = [string]$ecPattern.Current.ExpandCollapseState
                    } catch {
                        $afterState = 'Expanded'
                    }
                    if ($afterState -ne 'Collapsed') {
                        return 'EXPANDED'
                    }
                }

                $singleClickOk = Invoke-UiaElementMouseClick `
                    -Element $Element `
                    -BaselineRef $BaselineRef `
                    -OwnerWindowHandle $OwnerWindowHandle `
                    -DoubleClick $false `
                    -FallbackPoint $cachedPoint `
                    -ClickPointAction $ClickPointAction `
                    -DoubleClickPointAction $DoubleClickPointAction
                if ($singleClickOk) {
                    if ($kind -eq 'tree_item') {
                        $stateAfterClick = ''
                        try {
                            $stateAfterClick = [string]$ecPattern.Current.ExpandCollapseState
                        } catch {
                            $stateAfterClick = ''
                        }
                        if ($stateAfterClick -eq 'Collapsed') {
                            $dblClickOk = Invoke-UiaElementMouseClick `
                                -Element $Element `
                                -BaselineRef $BaselineRef `
                                -OwnerWindowHandle $OwnerWindowHandle `
                                -DoubleClick $true `
                                -FallbackPoint $cachedPoint `
                                -ClickPointAction $ClickPointAction `
                                -DoubleClickPointAction $DoubleClickPointAction
                            if ($dblClickOk) {
                                return 'MOUSE_DOUBLE_CLICK_FALLBACK'
                            }
                        }
                    }
                    return 'MOUSE_CLICK_FALLBACK'
                }
            }
        }

        $invokePattern = Get-UiaInvokePatternAccess -Element $Element
        if ($null -ne $invokePattern) {
            $invoked = $false
            try {
                Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
                    $invokePattern.Invoke()
                }
                $invoked = $true
            } catch {
                $invoked = $false
            }
            if ($invoked) {
                return 'INVOKED'
            }

            $invFallbackOk = Invoke-UiaElementMouseClick `
                -Element $Element `
                -BaselineRef $BaselineRef `
                -OwnerWindowHandle $OwnerWindowHandle `
                -DoubleClick $false `
                -FallbackPoint $cachedPoint `
                -ClickPointAction $ClickPointAction `
                -DoubleClickPointAction $DoubleClickPointAction
            if ($invFallbackOk) {
                return 'MOUSE_CLICK_FALLBACK'
            }
        }

        $mouseBranchOk = Invoke-UiaElementMouseClick `
            -Element $Element `
            -BaselineRef $BaselineRef `
            -OwnerWindowHandle $OwnerWindowHandle `
            -DoubleClick $false `
            -FallbackPoint $cachedPoint `
            -ClickPointAction $ClickPointAction `
            -DoubleClickPointAction $DoubleClickPointAction
        if ($mouseBranchOk) {
            return 'CLICKED'
        }

        $selBranch = Get-UiaSelectionItemPatternAccess -Element $Element
        if ($null -ne $selBranch) {
            Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
                $selBranch.Select()
            }
            return 'SELECTED'
        }

        $errBranchName = Read-UiaElementNameSafe -Element $Element
        throw [System.InvalidOperationException]::new("화면 메뉴 요소('$errBranchName')를 클릭할 수 없습니다.")
    }

    $leafInvokePattern = Get-UiaInvokePatternAccess -Element $Element
    if ($null -ne $leafInvokePattern) {
        $leafInvoked = $false
        try {
            Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
                $leafInvokePattern.Invoke()
            }
            $leafInvoked = $true
        } catch {
            $leafInvoked = $false
        }
        if ($leafInvoked) {
            return 'INVOKED'
        }

        $needDblOnFallback = ($kind -eq 'tree_item')
        $leafFallbackOk = Invoke-UiaElementMouseClick `
            -Element $Element `
            -BaselineRef $BaselineRef `
            -OwnerWindowHandle $OwnerWindowHandle `
            -DoubleClick $needDblOnFallback `
            -FallbackPoint $cachedPoint `
            -ClickPointAction $ClickPointAction `
            -DoubleClickPointAction $DoubleClickPointAction
        if ($leafFallbackOk) {
            return $(if ($needDblOnFallback) { 'MOUSE_DOUBLE_CLICK_FALLBACK' } else { 'MOUSE_CLICK_FALLBACK' })
        }
    }

    $needDblForLeaf = ($kind -eq 'tree_item')
    $leafMouseOk = Invoke-UiaElementMouseClick `
        -Element $Element `
        -BaselineRef $BaselineRef `
        -OwnerWindowHandle $OwnerWindowHandle `
        -DoubleClick $needDblForLeaf `
        -FallbackPoint $cachedPoint `
        -ClickPointAction $ClickPointAction `
        -DoubleClickPointAction $DoubleClickPointAction
    if ($leafMouseOk) {
        return $(if ($needDblForLeaf) { 'DOUBLE_CLICKED' } else { 'CLICKED' })
    }

    $leafSel = Get-UiaSelectionItemPatternAccess -Element $Element
    if ($null -ne $leafSel) {
        Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
            $leafSel.Select()
        }
        return 'SELECTED'
    }

    $errLeafName = Read-UiaElementNameSafe -Element $Element
    throw [System.InvalidOperationException]::new("화면 말단 메뉴 요소('$errLeafName')를 클릭할 수 없습니다.")
}

function Test-MhisTargetScreenOpenedInScan {
    param(
        $ScanResult,
        [string[]]$WindowTitles = @(),
        [string[]]$WindowTitleHints = @()
    )
    if ($null -eq $ScanResult) {
        return $false
    }

    $normHints = [System.Collections.Generic.List[string]]::new()
    if ($null -ne $WindowTitleHints) {
        foreach ($h in $WindowTitleHints) {
            $nh = ConvertTo-NormalizedUiaName -Text $h
            if (-not [string]::IsNullOrEmpty($nh)) {
                [void]$normHints.Add($nh)
            }
        }
    }

    $titleMatched = ($normHints.Count -eq 0)
    if (-not $titleMatched -and $null -ne $WindowTitles) {
        foreach ($wt in $WindowTitles) {
            $normWt = ConvertTo-NormalizedUiaName -Text $wt
            if ([string]::IsNullOrEmpty($normWt)) { continue }
            foreach ($nh in $normHints) {
                if ($normWt.IndexOf($nh, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                    $titleMatched = $true
                    break
                }
            }
            if ($titleMatched) { break }
        }
    }

    $hasQueryBtn = $false
    $enabledEditCount = 0
    $entries = if ($null -ne $ScanResult.PSObject.Properties['Entries'] -and $null -ne $ScanResult.Entries) { @($ScanResult.Entries) } else { @() }

    foreach ($entry in $entries) {
        if ($null -eq $entry -or $null -eq $entry.Element) { continue }
        $el = $entry.Element
        $kind = Get-UiaElementControlKind -Element $el
        $elName = Read-UiaElementNameSafe -Element $el
        $normName = ConvertTo-NormalizedUiaName -Text $elName

        if ((-not $titleMatched) -and ($kind -notin @('tree_item', 'menu_item', 'data_item')) -and (-not [string]::IsNullOrEmpty($normName))) {
            foreach ($nh in $normHints) {
                if ($normName.IndexOf($nh, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                    $titleMatched = $true
                    break
                }
            }
        }

        if (($kind -in @('button', 'split_button', 'hyperlink')) -and ($normName -eq '조회')) {
            $hasQueryBtn = $true
        } elseif ($kind -eq 'edit') {
            $edEnabled = $true
            try {
                if ($null -ne $el.Current -and (-not [bool]$el.Current.IsEnabled)) {
                    $edEnabled = $false
                }
            } catch {
                $edEnabled = $true
            }
            if ($edEnabled) {
                $enabledEditCount += 1
            }
        }
    }

    return ($titleMatched -and ($hasQueryBtn -or ($enabledEditCount -ge 2)))
}

function Invoke-MhisMenuPathNavigation {
    param(
        [AllowEmptyCollection()][string[]]$MenuPath = @(),
        [Parameter(Mandatory = $true)][scriptblock]$GetRoots,
        [Parameter(Mandatory = $true)][ref]$BaselineRef,
        [scriptblock]$ReadInputState = $null,
        [scriptblock]$CheckModal = $null,
        [scriptblock]$CloseModal = $null,
        [scriptblock]$VerifyFinalScreenOpened = $null,
        [int]$MaxAttemptsPerStep = 3,
        [int]$RetryDelayMs = 350,
        [int]$PostActionDelayMs = 350,
        $Walker = $null,
        [scriptblock]$ClickPointAction = $null,
        [scriptblock]$DoubleClickPointAction = $null
    )
    if ($null -eq $MenuPath -or $MenuPath.Count -eq 0) {
        return [PSCustomObject]@{
            Ok          = $true
            Status      = 'NAVIGATED'
            Step        = '메뉴 이동'
            Notice      = ''
            StepActions = @()
        }
    }

    $effectiveMaxAttempts = if ($MaxAttemptsPerStep -lt 1) { 1 } else { $MaxAttemptsPerStep }
    $stepActions = [System.Collections.Generic.List[object]]::new()
    $prevStepContext = $null

    for ($stepIdx = 0; $stepIdx -lt $MenuPath.Count; $stepIdx++) {
        $menuNodeName = [string]$MenuPath[$stepIdx]
        $isFinalStep = ($stepIdx -eq ($MenuPath.Count - 1))
        $matchedEntry = $null
        $lastScan = $null
        $attemptsUsed = 0
        $parentFallbackStage = 0
        if ($null -ne $prevStepContext) {
            if ($prevStepContext.LastAction -in @('MOUSE_DOUBLE_CLICK_FALLBACK', 'DOUBLE_CLICKED')) {
                $parentFallbackStage = 2
            } elseif ($prevStepContext.LastAction -in @('MOUSE_CLICK_FALLBACK', 'CLICKED')) {
                $parentFallbackStage = 1
            }
        }

        for ($attempt = 1; $attempt -le $effectiveMaxAttempts; $attempt++) {
            if ($null -ne $ReadInputState) {
                $curState = & $ReadInputState $BaselineRef.Value
                $menuInterference = Test-WindowsMidStepInterference -Baseline $BaselineRef.Value -Current $curState
                if ($menuInterference.Interrupted) {
                    return [PSCustomObject]@{
                        Ok          = $false
                        Status      = 'USER_INTERRUPTED'
                        Step        = '메뉴 이동'
                        Notice      = $menuInterference.Message
                        StepActions = @($stepActions)
                    }
                }
            }

            $attemptsUsed = $attempt
            $currentRoots = @(& $GetRoots)
            $lastScan = Get-UiaElementsFromRoots -Roots $currentRoots -Walker $Walker
            $matchedEntry = Select-UiaElementEntryByNames `
                -ScanResult $lastScan `
                -CandidateNames @($menuNodeName) `
                -ExactMatch $true `
                -PreferredKinds @('tree_item', 'menu_item')
            if ($null -eq $matchedEntry) {
                $matchedEntry = Select-UiaElementEntryByNames `
                    -ScanResult $lastScan `
                    -CandidateNames @($menuNodeName) `
                    -ExactMatch $false `
                    -PreferredKinds @('tree_item', 'menu_item')
            }
            if ($null -ne $matchedEntry) {
                break
            }

            if ($attempt -lt $effectiveMaxAttempts) {
                $didParentMouseFallback = $false
                if ($null -ne $prevStepContext -and $parentFallbackStage -lt 2) {
                    $liveParentEntry = Select-UiaElementEntryByNames `
                        -ScanResult $lastScan `
                        -CandidateNames @($prevStepContext.MenuNode) `
                        -ExactMatch $true `
                        -PreferredKinds @('tree_item', 'menu_item')
                    if ($null -eq $liveParentEntry) {
                        $liveParentEntry = Select-UiaElementEntryByNames `
                            -ScanResult $lastScan `
                            -CandidateNames @($prevStepContext.MenuNode) `
                            -ExactMatch $false `
                            -PreferredKinds @('tree_item', 'menu_item')
                    }
                    $parentEl = if ($null -ne $liveParentEntry) { $liveParentEntry.Element } else { $prevStepContext.Element }
                    $parentHwnd = if ($null -ne $liveParentEntry -and $null -ne $liveParentEntry.WindowHandle -and ([IntPtr]$liveParentEntry.WindowHandle -ne [IntPtr]::Zero)) {
                        $liveParentEntry.WindowHandle
                    } else {
                        $prevStepContext.WindowHandle
                    }

                    $useDoubleOnParent = ($parentFallbackStage -ge 1)
                    $parentClicked = Invoke-UiaElementMouseClick `
                        -Element $parentEl `
                        -BaselineRef $BaselineRef `
                        -OwnerWindowHandle $parentHwnd `
                        -DoubleClick $useDoubleOnParent `
                        -FallbackPoint $prevStepContext.CachedPoint `
                        -ClickPointAction $ClickPointAction `
                        -DoubleClickPointAction $DoubleClickPointAction
                    if ($parentClicked) {
                        $didParentMouseFallback = $true
                        $parentFallbackStage = if ($useDoubleOnParent) { 2 } else { 1 }
                        $fallbackLabel = if ($useDoubleOnParent) { 'MOUSE_DOUBLE_CLICK_FALLBACK' } else { 'MOUSE_CLICK_FALLBACK' }
                        $prevStepContext.LastAction = $fallbackLabel
                        if ($stepActions.Count -gt 0) {
                            $stepActions[$stepActions.Count - 1].Action = $fallbackLabel
                        }
                        if ($PostActionDelayMs -gt 0) {
                            Start-Sleep -Milliseconds $PostActionDelayMs
                        }
                    }
                }

                if ((-not $didParentMouseFallback) -and $RetryDelayMs -gt 0) {
                    Start-Sleep -Milliseconds $RetryDelayMs
                }
            }
        }

        if ($null -eq $matchedEntry) {
            $diagText = Format-MhisMenuSearchDiagnostics -ScanResult $lastScan -Attempts $attemptsUsed
            return [PSCustomObject]@{
                Ok          = $false
                Status      = 'FAILED'
                Step        = '메뉴 이동'
                Notice      = "MHIS 메뉴 항목('$menuNodeName')을 화면 트리에서 찾지 못했습니다. $diagText"
                StepActions = @($stepActions)
            }
        }

        $matchedPoint = Get-UiaElementScreenPoint -Element $matchedEntry.Element
        $matchedKind = Get-UiaElementControlKind -Element $matchedEntry.Element

        $actionResult = Invoke-UiaMenuElementAction `
            -Element $matchedEntry.Element `
            -BaselineRef $BaselineRef `
            -IsFinalStep $isFinalStep `
            -OwnerWindowHandle $matchedEntry.WindowHandle `
            -ClickPointAction $ClickPointAction `
            -DoubleClickPointAction $DoubleClickPointAction

        $stepRecord = [PSCustomObject]@{
            MenuNode = $menuNodeName
            Attempt  = $attemptsUsed
            Action   = $actionResult
            Kind     = $matchedKind
        }
        [void]$stepActions.Add($stepRecord)

        $prevStepContext = [PSCustomObject]@{
            MenuNode     = $menuNodeName
            Element      = $matchedEntry.Element
            WindowHandle = $matchedEntry.WindowHandle
            CachedPoint  = $matchedPoint
            Kind         = $matchedKind
            LastAction   = $actionResult
        }

        if ($actionResult -ne 'ALREADY_EXPANDED' -and $PostActionDelayMs -gt 0) {
            Start-Sleep -Milliseconds $PostActionDelayMs
        }

        if ($null -ne $CheckModal) {
            $modalAfterMenu = & $CheckModal
            if ($null -ne $modalAfterMenu -and [bool]$modalAfterMenu.Found) {
                $msgText = [string]$modalAfterMenu.Text
                if ($null -ne $CloseModal) {
                    & $CloseModal $modalAfterMenu $BaselineRef
                }
                return [PSCustomObject]@{
                    Ok          = $false
                    Status      = 'FAILED'
                    Step        = '메뉴 이동'
                    Notice      = $msgText
                    StepActions = @($stepActions)
                }
            }
        }

        if ($isFinalStep -and $null -ne $VerifyFinalScreenOpened -and ($actionResult -notin @('DOUBLE_CLICKED', 'MOUSE_DOUBLE_CLICK_FALLBACK'))) {
            $screenOpened = [bool](& $VerifyFinalScreenOpened)
            if (-not $screenOpened) {
                $finalLiveRoots = @(& $GetRoots)
                $finalLiveScan = Get-UiaElementsFromRoots -Roots $finalLiveRoots -Walker $Walker
                $finalLiveEntry = Select-UiaElementEntryByNames `
                    -ScanResult $finalLiveScan `
                    -CandidateNames @($menuNodeName) `
                    -ExactMatch $true `
                    -PreferredKinds @('tree_item', 'menu_item')
                if ($null -eq $finalLiveEntry) {
                    $finalLiveEntry = Select-UiaElementEntryByNames `
                        -ScanResult $finalLiveScan `
                        -CandidateNames @($menuNodeName) `
                        -ExactMatch $false `
                        -PreferredKinds @('tree_item', 'menu_item')
                }
                $leafEl = if ($null -ne $finalLiveEntry) { $finalLiveEntry.Element } else { $matchedEntry.Element }
                $leafHwnd = if ($null -ne $finalLiveEntry -and $null -ne $finalLiveEntry.WindowHandle -and ([IntPtr]$finalLiveEntry.WindowHandle -ne [IntPtr]::Zero)) {
                    $finalLiveEntry.WindowHandle
                } else {
                    $matchedEntry.WindowHandle
                }

                if ($matchedKind -eq 'tree_item' -or ($actionResult -in @('CLICKED', 'MOUSE_CLICK_FALLBACK'))) {
                    $dblDone = Invoke-UiaElementMouseClick `
                        -Element $leafEl `
                        -BaselineRef $BaselineRef `
                        -OwnerWindowHandle $leafHwnd `
                        -DoubleClick $true `
                        -FallbackPoint $matchedPoint `
                        -ClickPointAction $ClickPointAction `
                        -DoubleClickPointAction $DoubleClickPointAction
                    if ($dblDone) {
                        $stepRecord.Action = 'MOUSE_DOUBLE_CLICK_FALLBACK'
                        if ($PostActionDelayMs -gt 0) {
                            Start-Sleep -Milliseconds $PostActionDelayMs
                        }
                    }
                } else {
                    $sglDone = Invoke-UiaElementMouseClick `
                        -Element $leafEl `
                        -BaselineRef $BaselineRef `
                        -OwnerWindowHandle $leafHwnd `
                        -DoubleClick $false `
                        -FallbackPoint $matchedPoint `
                        -ClickPointAction $ClickPointAction `
                        -DoubleClickPointAction $DoubleClickPointAction
                    if ($sglDone) {
                        $stepRecord.Action = 'MOUSE_CLICK_FALLBACK'
                        if ($PostActionDelayMs -gt 0) {
                            Start-Sleep -Milliseconds $PostActionDelayMs
                        }
                        if (-not [bool](& $VerifyFinalScreenOpened)) {
                            $dblAfterSgl = Invoke-UiaElementMouseClick `
                                -Element $leafEl `
                                -BaselineRef $BaselineRef `
                                -OwnerWindowHandle $leafHwnd `
                                -DoubleClick $true `
                                -FallbackPoint $matchedPoint `
                                -ClickPointAction $ClickPointAction `
                                -DoubleClickPointAction $DoubleClickPointAction
                            if ($dblAfterSgl) {
                                $stepRecord.Action = 'MOUSE_DOUBLE_CLICK_FALLBACK'
                                if ($PostActionDelayMs -gt 0) {
                                    Start-Sleep -Milliseconds $PostActionDelayMs
                                }
                            }
                        }
                    }
                }

                if ($null -ne $CheckModal) {
                    $modalAfterFallback = & $CheckModal
                    if ($null -ne $modalAfterFallback -and [bool]$modalAfterFallback.Found) {
                        $fbMsgText = [string]$modalAfterFallback.Text
                        if ($null -ne $CloseModal) {
                            & $CloseModal $modalAfterFallback $BaselineRef
                        }
                        return [PSCustomObject]@{
                            Ok          = $false
                            Status      = 'FAILED'
                            Step        = '메뉴 이동'
                            Notice      = $fbMsgText
                            StepActions = @($stepActions)
                        }
                    }
                }
            }
        }
    }

    return [PSCustomObject]@{
        Ok          = $true
        Status      = 'NAVIGATED'
        Step        = '메뉴 이동'
        Notice      = ''
        StepActions = @($stepActions)
    }
}

function Read-MhisModalDialogText {
    param(
        [uint32]$MhisPid = 0,
        [uint32[]]$MhisPids = @()
    )
    $pidSet = [System.Collections.Generic.HashSet[uint32]]::new()
    if ($MhisPid -ne 0) {
        [void]$pidSet.Add($MhisPid)
    }
    if ($null -ne $MhisPids) {
        foreach ($mp in $MhisPids) {
            if ($mp -ne 0) { [void]$pidSet.Add([uint32]$mp) }
        }
    }
    if ($pidSet.Count -eq 0) {
        return [PSCustomObject]@{ Found = $false; Handle = [IntPtr]::Zero; Title = ''; Element = $null; Text = '' }
    }

    $wins = [MhisCollectorWin32]::GetVisibleTopWindows()
    foreach ($w in $wins) {
        if ($pidSet.Contains([uint32]$w.ProcessId) -and $w.ClassName -eq '#32770') {
            try {
                $dlgEl = [System.Windows.Automation.AutomationElement]::FromHandle($w.Handle)
                $dlgScan = Get-UiaElementsFromRoots -Roots @($dlgEl)
                $texts = [System.Collections.Generic.List[string]]::new()
                if (-not [string]::IsNullOrWhiteSpace($w.Title)) {
                    [void]$texts.Add($w.Title)
                }
                foreach ($childEntry in $dlgScan.Entries) {
                    $nm = Read-UiaElementNameSafe -Element $childEntry.Element
                    if (-not [string]::IsNullOrWhiteSpace($nm) -and $nm -notmatch '^(확인|취소|OK|Cancel|닫기)$') {
                        [void]$texts.Add($nm.Trim())
                    }
                }
                return [PSCustomObject]@{
                    Found   = $true
                    Handle  = $w.Handle
                    Title   = $w.Title
                    Element = $dlgEl
                    Text    = ($texts -join ' ')
                }
            } catch {
            }
        }
    }
    return [PSCustomObject]@{ Found = $false; Handle = [IntPtr]::Zero; Title = ''; Element = $null; Text = '' }
}

function Close-MhisConfirmModal {
    param(
        $ModalInfo,
        [ref]$BaselineRef
    )
    if ($null -eq $ModalInfo -or -not $ModalInfo.Found -or $null -eq $ModalInfo.Element) { return }
    $okBtn = Find-UiaElementByNames -Root $ModalInfo.Element -CandidateNames @('확인', 'OK', '예', '닫기') -ExactMatch $true -PreferredKinds @('button', 'split_button', 'hyperlink')
    if ($null -ne $okBtn) {
        $modalHwnd = if ($null -ne $ModalInfo.PSObject.Properties['Handle'] -and $null -ne $ModalInfo.Handle) { $ModalInfo.Handle } else { [IntPtr]::Zero }
        Invoke-UiaElementClick -Element $okBtn -BaselineRef $BaselineRef -OwnerWindowHandle $modalHwnd
    }
}

function Get-OpenExcelWorkbookNames {
    $names = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    try {
        $excel = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')
        if ($null -ne $excel) {
            foreach ($wb in $excel.Workbooks) {
                [void]$names.Add([string]$wb.Name)
            }
            [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel)
        }
    } catch {
    }
    return ,$names
}

function Read-ExcelPasswordModal {
    param(
        [uint32]$MhisPid = 0,
        [uint32[]]$MhisPids = @()
    )
    $excelPids = [System.Collections.Generic.HashSet[uint32]]::new()
    $excelProcs = @(Get-Process -Name 'EXCEL' -ErrorAction SilentlyContinue)
    foreach ($ep in $excelProcs) {
        [void]$excelPids.Add([uint32]$ep.Id)
    }
    $mhisPidSet = [System.Collections.Generic.HashSet[uint32]]::new()
    if ($MhisPid -ne 0) {
        [void]$mhisPidSet.Add($MhisPid)
    }
    if ($null -ne $MhisPids) {
        foreach ($mp in $MhisPids) {
            if ($mp -ne 0) { [void]$mhisPidSet.Add([uint32]$mp) }
        }
    }

    $wins = [MhisCollectorWin32]::GetVisibleTopWindows()
    foreach ($w in $wins) {
        $isTargetOwner = ($excelPids.Contains([uint32]$w.ProcessId) -or $mhisPidSet.Contains([uint32]$w.ProcessId))
        if (-not $isTargetOwner) { continue }
        if ($w.ClassName -notin @('#32770', 'bosa_sdm_XL9', 'NUIDialog')) { continue }

        $titleText = if ($null -ne $w.Title) { $w.Title.Trim() } else { '' }
        $dlgEl = $null
        $combinedText = $titleText
        try {
            $dlgEl = [System.Windows.Automation.AutomationElement]::FromHandle($w.Handle)
            if ($null -ne $dlgEl) {
                $children = $dlgEl.FindAll(
                    [System.Windows.Automation.TreeScope]::Descendants,
                    [System.Windows.Automation.Condition]::TrueCondition
                )
                $parts = [System.Collections.Generic.List[string]]::new()
                if (-not [string]::IsNullOrWhiteSpace($titleText)) {
                    [void]$parts.Add($titleText)
                }
                for ($i = 0; $i -lt $children.Count; $i++) {
                    $nm = $children[$i].Current.Name
                    if (-not [string]::IsNullOrWhiteSpace($nm)) {
                        [void]$parts.Add($nm.Trim())
                    }
                }
                $combinedText = ($parts -join ' ')
            }
        } catch {
        }

        if ($combinedText -match '올바르지 않습니다|암호가 틀립니다|password you supplied is not correct') {
            return [PSCustomObject]@{
                Found   = $true
                Kind    = 'WRONG_PASSWORD'
                Handle  = $w.Handle
                Element = $dlgEl
                Text    = $combinedText
            }
        }

        if ($titleText -match '^(?i)(암호|Password)$' -or $combinedText -match '보호되어 있습니다|암호\(P\)|암호를 입력|Password:') {
            return [PSCustomObject]@{
                Found   = $true
                Kind    = 'PASSWORD_PROMPT'
                Handle  = $w.Handle
                Element = $dlgEl
                Text    = $combinedText
            }
        }
    }
    return [PSCustomObject]@{
        Found   = $false
        Kind    = 'NONE'
        Handle  = [IntPtr]::Zero
        Element = $null
        Text    = ''
    }
}

function Save-PopupWorkbookAsNormalizedXlsx {
    param(
        [Parameter(Mandatory = $true)][AllowEmptyCollection()][System.Collections.Generic.HashSet[string]]$PreviousWorkbookNames,
        [Parameter(Mandatory = $true)][string]$TargetXlsxPath,
        [string]$RawSavedFilePath = '',
        [string]$FilePassword = ''
    )

    $excel = $null
    $createdNewExcel = $false
    $targetWb = $null

    try {
        if (-not [string]::IsNullOrWhiteSpace($RawSavedFilePath)) {
            $rawBytes = [System.IO.File]::ReadAllBytes($RawSavedFilePath)
            $isEncryptedOle2 = $false
            if ($rawBytes.Length -ge 4 -and $rawBytes[0] -eq 0xD0 -and $rawBytes[1] -eq 0xCF -and $rawBytes[2] -eq 0x11 -and $rawBytes[3] -eq 0xE0) {
                $ascii = [System.Text.Encoding]::ASCII.GetString($rawBytes)
                $utf16 = [System.Text.Encoding]::Unicode.GetString($rawBytes)
                if ($ascii -match 'EncryptedPackage|EncryptionInfo|VelvetSweatshop|Cryptographic' -or $utf16 -match 'EncryptedPackage|EncryptionInfo|VelvetSweatshop|Cryptographic') {
                    $isEncryptedOle2 = $true
                }
            }
            if ($isEncryptedOle2 -and [string]::IsNullOrWhiteSpace($FilePassword)) {
                return [PSCustomObject]@{
                    Status = 'PASSWORD_BLOCKED'
                    Step   = '암호 해제'
                    Notice = '저장된 원본 파일에 암호가 걸려 있습니다(파일 암호는 MHIS 계정 아이디이며 config.json의 mhisAccountId가 비어 있습니다).'
                }
            }
            $openPassword = if ([string]::IsNullOrWhiteSpace($FilePassword)) { '' } else { $FilePassword }
            $excel = New-Object -ComObject Excel.Application
            $createdNewExcel = $true
            $excel.Visible = $false
            $excel.DisplayAlerts = $false
            try {
                $targetWb = $excel.Workbooks.Open($RawSavedFilePath, 0, $true, 5, $openPassword)
            } catch {
                if ($_.Exception.Message -match '암호|password|0x800A03EC') {
                    $pwErrNotice = if ([string]::IsNullOrWhiteSpace($FilePassword)) {
                        "Excel 파일 열기 중 암호 입력이 요구되었습니다(config.json에 mhisAccountId 미설정): $($_.Exception.Message)"
                    } else {
                        "설정된 mhisAccountId로 Excel 파일 암호를 해제하지 못했습니다(현재 MHIS 로그인 계정 아이디와 일치하는지 확인해 주세요): $($_.Exception.Message)"
                    }
                    return [PSCustomObject]@{
                        Status = 'PASSWORD_BLOCKED'
                        Step   = '암호 해제'
                        Notice = $pwErrNotice
                    }
                }
                throw
            }
        } else {
            $excel = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')
            foreach ($wb in $excel.Workbooks) {
                $wbName = [string]$wb.Name
                if (-not $PreviousWorkbookNames.Contains($wbName)) {
                    $targetWb = $wb
                    break
                }
            }
            if ($null -eq $targetWb -and $excel.Workbooks.Count -gt 0) {
                $targetWb = $excel.ActiveWorkbook
            }
        }

        if ($null -eq $targetWb) {
            return [PSCustomObject]@{
                Status = 'FAILED'
                Step   = '팝업 엑셀 창 감지'
                Notice = '새로 열린 엑셀 통합 문서를 COM에서 찾지 못했습니다.'
            }
        }

        $origAlerts = $excel.DisplayAlerts
        $excel.DisplayAlerts = $false
        try {
            foreach ($ws in $targetWb.Worksheets) {
                $usedRange = $ws.UsedRange
                if ($null -ne $usedRange) {
                    $usedRange.EntireRow.RowHeight = 15
                    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($usedRange)
                }
                [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($ws)
            }

            try { $targetWb.Password = '' } catch {}
            if ([System.IO.File]::Exists($TargetXlsxPath)) {
                [System.IO.File]::Delete($TargetXlsxPath)
            }
            $xlOpenXMLWorkbook = 51
            $targetWb.SaveAs($TargetXlsxPath, $xlOpenXMLWorkbook)
            $targetWb.Close($false)
        } finally {
            if (-not $createdNewExcel) {
                try { $excel.DisplayAlerts = $origAlerts } catch {}
            }
        }

        return [PSCustomObject]@{
            Status = 'EXPORTED'
            Step   = '행 높이 15 정규화 및 저장'
            Notice = ''
        }
    } finally {
        if ($null -ne $targetWb) {
            try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($targetWb) } catch {}
        }
        if ($null -ne $excel) {
            if ($createdNewExcel) {
                try { $excel.Quit() } catch {}
            }
            try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) } catch {}
        }
    }
}

function Merge-NormalizedXlsxWorkbooks {
    param(
        [Parameter(Mandatory = $true)][string[]]$PartPaths,
        [Parameter(Mandatory = $true)][string]$TargetXlsxPath
    )
    if ($PartPaths.Count -eq 1) {
        Copy-Item -Path $PartPaths[0] -Destination $TargetXlsxPath -Force
        return
    }
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $baseWb = $null
    try {
        $baseWb = $excel.Workbooks.Open($PartPaths[0])
        for ($pIdx = 1; $pIdx -lt $PartPaths.Count; $pIdx++) {
            $partWb = $excel.Workbooks.Open($PartPaths[$pIdx])
            try {
                foreach ($srcWs in $partWb.Worksheets) {
                    $sheetName = [string]$srcWs.Name
                    if ($sheetName -notmatch '리스트') {
                        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($srcWs)
                        continue
                    }
                    $dstWs = $null
                    foreach ($candWs in $baseWb.Worksheets) {
                        if ([string]$candWs.Name -eq $sheetName) {
                            $dstWs = $candWs
                            break
                        }
                        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($candWs)
                    }
                    if ($null -ne $dstWs) {
                        $srcUsed = $srcWs.UsedRange
                        $dstUsed = $dstWs.UsedRange
                        $srcRows = $srcUsed.Rows.Count
                        $srcCols = $srcUsed.Columns.Count
                        if ($srcRows -gt 1) {
                            $dstNextRow = $dstUsed.Rows.Count + 1
                            $srcDataRange = $srcWs.Range($srcWs.Cells.Item(2, 1), $srcWs.Cells.Item($srcRows, $srcCols))
                            $dstTargetRange = $dstWs.Range($dstWs.Cells.Item($dstNextRow, 1), $dstWs.Cells.Item($dstNextRow + $srcRows - 2, $srcCols))
                            $dstTargetRange.Value2 = $srcDataRange.Value2
                            [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($srcDataRange)
                            [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($dstTargetRange)
                        }
                        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($srcUsed)
                        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($dstUsed)
                        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($dstWs)
                    }
                    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($srcWs)
                }
            } finally {
                $partWb.Close($false)
                [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($partWb)
            }
        }
        foreach ($ws in $baseWb.Worksheets) {
            $used = $ws.UsedRange
            if ($null -ne $used) {
                $used.EntireRow.RowHeight = 15
                [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($used)
            }
            [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($ws)
        }
        if ([System.IO.File]::Exists($TargetXlsxPath)) {
            [System.IO.File]::Delete($TargetXlsxPath)
        }
        $baseWb.SaveAs($TargetXlsxPath, 51)
    } finally {
        if ($null -ne $baseWb) {
            try { $baseWb.Close($false) } catch {}
            try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($baseWb) } catch {}
        }
        try { $excel.Quit() } catch {}
        try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) } catch {}
    }
}

function Invoke-WindowsSlotExport {
    param($Context)
    $config = $Context.Config
    $slotSpec = $Context.SlotSpec
    $startDate = $Context.StartDate
    $endDate = $Context.EndDate
    $jobWorkDir = $Context.JobWorkDir
    $targetXlsx = $Context.TargetXlsx
    $baseline = $Context.InputBaseline
    $rawFiles = [System.Collections.Generic.List[string]]::new()

    if ($null -ne $config -and $null -ne $config.PSObject.Properties['MhisProcessNames'] -and $null -ne $config.MhisProcessNames) {
        $script:AllowedMhisProcessNames = @($config.MhisProcessNames)
    }

    $winGroup = Get-WindowsMhisTopWindows -Config $config -MinWidth 40 -MinHeight 40 -ExcludeAlertDialogs $false
    if (-not $winGroup.ProcessFound -or $winGroup.MhisWindows.Count -eq 0) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = 'MHIS 창 확인'
            Notice          = 'MHIS(MiPlatform330) 창을 찾을 수 없습니다.'
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $mhisPids = @($winGroup.ProcessIds)
    $mhisHwnd = $winGroup.MhisWindows[0].Handle
    $mhisPid = [uint32]0
    [void][MhisCollectorWin32]::GetWindowThreadProcessId($mhisHwnd, [ref]$mhisPid)

    $activated = $false
    foreach ($candWin in $winGroup.MhisWindows) {
        $candHwnd = $candWin.Handle
        Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
            $script:tmpAct = [MhisCollectorWin32]::ActivateWindow($candHwnd)
        }
        if ([bool]$script:tmpAct) {
            $activated = $true
            $mhisHwnd = $candHwnd
            [void][MhisCollectorWin32]::GetWindowThreadProcessId($mhisHwnd, [ref]$mhisPid)
            break
        }
    }
    if (-not $activated) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '메뉴 이동'
            Notice          = 'MHIS 창을 화면 맨 앞으로 가져오지 못했습니다. 다른 창이 앞을 가리고 있는지 확인해 주세요.'
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $slotTitleHints = if ($null -ne $slotSpec.PSObject.Properties['WindowTitleHints'] -and $null -ne $slotSpec.WindowTitleHints) {
        @($slotSpec.WindowTitleHints | ForEach-Object { [string]$_ })
    } else {
        @()
    }

    $menuNav = Invoke-MhisMenuPathNavigation `
        -MenuPath @($slotSpec.MenuPath) `
        -GetRoots ({ Get-WindowsMhisSearchRoots -Config $config }.GetNewClosure()) `
        -BaselineRef ([ref]$baseline) `
        -ReadInputState ({ param($b) Read-WindowsCurrentInputState -Baseline $b }.GetNewClosure()) `
        -CheckModal ({ Read-MhisModalDialogText -MhisPid $mhisPid -MhisPids $mhisPids }.GetNewClosure()) `
        -CloseModal ({ param($mInfo, $bRef) Close-MhisConfirmModal -ModalInfo $mInfo -BaselineRef $bRef }.GetNewClosure()) `
        -VerifyFinalScreenOpened ({
            $checkRoots = @(Get-WindowsMhisSearchRoots -Config $config)
            $checkTitles = @($checkRoots | ForEach-Object { [string]$_.Title })
            $checkScan = Get-UiaElementsFromRoots -Roots $checkRoots
            return (Test-MhisTargetScreenOpenedInScan -ScanResult $checkScan -WindowTitles $checkTitles -WindowTitleHints $slotTitleHints)
        }.GetNewClosure()) `
        -MaxAttemptsPerStep 3 `
        -RetryDelayMs 350 `
        -PostActionDelayMs 400

    if (-not $menuNav.Ok) {
        return [PSCustomObject]@{
            Status          = $menuNav.Status
            Step            = $menuNav.Step
            Notice          = $menuNav.Notice
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)

    if ($slotSpec.Slot -eq '4.등퇴록대장' -and $config.DeregExportMode -eq 'MERGE_BUSINESS_TABS' -and $config.DeregBusinessTabs.Count -gt 1) {
        $partXlsxList = [System.Collections.Generic.List[string]]::new()
        $tabIndex = 0
        foreach ($bTabName in $config.DeregBusinessTabs) {
            $tabIndex += 1
            $partTarget = [System.IO.Path]::Combine($jobWorkDir, "dereg_tab_${tabIndex}.xlsx")
            [void]$rawFiles.Add($partTarget)

            $singleTabConfig = $config.PSObject.Copy()
            $singleTabConfig.DeregExportMode = 'SINGLE_EXPORT'
            $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
            $tabEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @($bTabName) -ExactMatch $true -PreferredKinds @('tab_item', 'button', 'radio_button', 'list_item')
            if ($null -eq $tabEntry) {
                return [PSCustomObject]@{
                    Status          = 'FAILED'
                    Step            = '사업 탭 선택'
                    Notice          = "등퇴록회원현황 사업 탭('$bTabName')을 찾지 못했습니다."
                    UpdatedBaseline = $baseline
                    RawFilePaths    = @($rawFiles)
                }
            }
            Invoke-UiaElementClick -Element $tabEntry.Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $tabEntry.WindowHandle
            Start-Sleep -Milliseconds 300

            $subOutcome = Invoke-WindowsSlotExport ([PSCustomObject]@{
                Config        = $singleTabConfig
                SlotSpec      = ([PSCustomObject]@{
                    Order                 = $slotSpec.Order
                    Slot                  = $slotSpec.Slot
                    ScreenNumber          = $slotSpec.ScreenNumber
                    MenuPath              = @()
                    WindowTitleHints      = $slotSpec.WindowTitleHints
                    PeriodLabel           = $slotSpec.PeriodLabel
                    AllowSaveAsDialog     = $slotSpec.AllowSaveAsDialog
                    BusinessTabs          = @()
                    SubTabs               = @()
                    ExpectedSheetKeywords = $slotSpec.ExpectedSheetKeywords
                    RequiredColumnGroups  = $slotSpec.RequiredColumnGroups
                })
                StartDate     = $startDate
                EndDate       = $endDate
                JobWorkDir    = $jobWorkDir
                TargetXlsx    = $partTarget
                InputBaseline = $baseline
            })
            $baseline = $subOutcome.UpdatedBaseline
            foreach ($rf in $subOutcome.RawFilePaths) { [void]$rawFiles.Add($rf) }

            if ($subOutcome.Status -eq 'NO_DATA') {
                continue
            }
            if ($subOutcome.Status -ne 'EXPORTED') {
                return [PSCustomObject]@{
                    Status          = $subOutcome.Status
                    Step            = $subOutcome.Step
                    Notice          = $subOutcome.Notice
                    UpdatedBaseline = $baseline
                    RawFilePaths    = @($rawFiles)
                }
            }
            [void]$partXlsxList.Add($partTarget)
        }

        if ($partXlsxList.Count -eq 0) {
            return [PSCustomObject]@{
                Status          = 'NO_DATA'
                Step            = '조회'
                Notice          = '등퇴록회원현황 모든 사업 탭에서 조회된 결과가 없습니다.'
                UpdatedBaseline = $baseline
                RawFilePaths    = @($rawFiles)
            }
        }

        Merge-NormalizedXlsxWorkbooks -PartPaths @($partXlsxList) -TargetXlsxPath $targetXlsx
        return [PSCustomObject]@{
            Status          = 'EXPORTED'
            Step            = '사업 탭 병합 및 저장'
            Notice          = ''
            UpdatedBaseline = (Capture-WindowsInputBaseline)
            RawFilePaths    = @($rawFiles)
        }
    }

    if ($slotSpec.Slot -eq '5.ISP수립') {
        $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
        if (-not [string]::IsNullOrWhiteSpace($config.IspBusinessTab)) {
            $bTabEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @($config.IspBusinessTab) -ExactMatch $true -PreferredKinds @('tab_item', 'button', 'radio_button', 'list_item')
            if ($null -ne $bTabEntry) {
                Invoke-UiaElementClick -Element $bTabEntry.Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $bTabEntry.WindowHandle
                $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($config.IspSubTab)) {
            $sTabEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @($config.IspSubTab) -ExactMatch $true -PreferredKinds @('tab_item', 'button', 'radio_button', 'list_item')
            if ($null -ne $sTabEntry) {
                Invoke-UiaElementClick -Element $sTabEntry.Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $sTabEntry.WindowHandle
                $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
            }
        }
    }

    $orderedDateEntries = @()
    $queryBtnEntry = $null
    for ($screenWait = 1; $screenWait -le 6; $screenWait++) {
        $curScreenInput = Read-WindowsCurrentInputState -Baseline $baseline
        $screenInterference = Test-WindowsMidStepInterference -Baseline $baseline -Current $curScreenInput
        if ($screenInterference.Interrupted) {
            return [PSCustomObject]@{
                Status          = 'USER_INTERRUPTED'
                Step            = '기간 입력'
                Notice          = $screenInterference.Message
                UpdatedBaseline = $baseline
                RawFilePaths    = @($rawFiles)
            }
        }

        $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
        $editScan = Get-UiaElementsFromRoots -Roots $mhisRoots
        $primaryDateEntries = [System.Collections.Generic.List[object]]::new()
        $wideDateEntries = [System.Collections.Generic.List[object]]::new()

        foreach ($entry in $editScan.Entries) {
            $ed = $entry.Element
            if ($null -eq $ed) { continue }
            if ((Get-UiaElementControlKind -Element $ed) -ne 'edit') { continue }
            $isEnabled = $false
            $r = $null
            try {
                $isEnabled = [bool]$ed.Current.IsEnabled
                $r = $ed.Current.BoundingRectangle
            } catch {
                $isEnabled = $false
            }
            if (-not $isEnabled -or $null -eq $r -or [bool]$r.IsEmpty) { continue }
            $minDateTop = if ($null -ne $entry.WindowTop) { [double]$entry.WindowTop } else { -32768.0 }
            $primaryMaxTop = if ($null -ne $entry.WindowTop) { [double]$entry.WindowTop + 360.0 } else { 360.0 }
            $wideMaxTop = if ($null -ne $entry.WindowTop) { [double]$entry.WindowTop + 520.0 } else { 520.0 }

            if ($r.Top -ge $minDateTop -and $r.Top -lt $primaryMaxTop -and $r.Width -ge 65 -and $r.Width -le 180) {
                [void]$primaryDateEntries.Add($entry)
            }
            if ($r.Top -ge $minDateTop -and $r.Top -lt $wideMaxTop -and $r.Width -ge 55 -and $r.Width -le 260) {
                [void]$wideDateEntries.Add($entry)
            }
        }

        $chosenPool = if ($primaryDateEntries.Count -ge 2) { $primaryDateEntries } else { $wideDateEntries }
        $orderedDateEntries = @($chosenPool | Sort-Object -Property @{ Expression = { $_.Element.Current.BoundingRectangle.Top } }, @{ Expression = { $_.Element.Current.BoundingRectangle.Left } })
        $queryBtnEntry = Select-UiaElementEntryByNames -ScanResult $editScan -CandidateNames @('조회') -ExactMatch $true -PreferredKinds @('button', 'split_button', 'hyperlink')

        if ($orderedDateEntries.Count -ge 2 -and $null -ne $queryBtnEntry) {
            break
        }
        if ($screenWait -lt 6) {
            Start-Sleep -Milliseconds 400
        }
    }

    if ($orderedDateEntries.Count -lt 2) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '기간 입력'
            Notice          = "$($slotSpec.PeriodLabel) 시작일·종료일 입력칸을 화면에서 찾지 못했습니다."
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $compactStart = $startDate.Replace('-', '')
    $compactEnd = $endDate.Replace('-', '')

    Invoke-UiaElementClick -Element $orderedDateEntries[0].Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $orderedDateEntries[0].WindowHandle -PreferScreenClick $true
    Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
        [MhisCollectorWin32]::SendSelectAllAndTypeDigits($compactStart)
    }

    Invoke-UiaElementClick -Element $orderedDateEntries[1].Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $orderedDateEntries[1].WindowHandle -PreferScreenClick $true
    Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
        [MhisCollectorWin32]::SendSelectAllAndTypeDigits($compactEnd)
    }

    if ($null -eq $queryBtnEntry) {
        $queryBtnEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @('조회') -ExactMatch $true -PreferredKinds @('button', 'split_button', 'hyperlink')
    }
    if ($null -eq $queryBtnEntry) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '조회'
            Notice          = '화면에서 [조회] 단추를 찾지 못했습니다.'
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }
    Invoke-UiaElementClick -Element $queryBtnEntry.Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $queryBtnEntry.WindowHandle
    Start-Sleep -Milliseconds 1200

    $queryModal = Read-MhisModalDialogText -MhisPid $mhisPid -MhisPids $mhisPids
    if ($queryModal.Found) {
        $qText = $queryModal.Text
        Close-MhisConfirmModal -ModalInfo $queryModal -BaselineRef ([ref]$baseline)
        if ($qText -match '데이터가 없습니다|정보가 없습니다|결과값이 없습니다') {
            return [PSCustomObject]@{
                Status          = 'NO_DATA'
                Step            = '조회'
                Notice          = $qText
                UpdatedBaseline = $baseline
                RawFilePaths    = @($rawFiles)
            }
        }
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '조회'
            Notice          = $qText
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
    $emptyCue = Find-UiaElementByNames -Root $mhisRoots -CandidateNames @('조회된 정보가 없습니다', '조회된 데이터가 없습니다', '조회된 결과값이 없습니다') -ExactMatch $false
    if ($null -ne $emptyCue) {
        return [PSCustomObject]@{
            Status          = 'NO_DATA'
            Step            = '조회'
            Notice          = (Read-UiaElementNameSafe -Element $emptyCue)
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $prevWorkbooks = Get-OpenExcelWorkbookNames
    $excelBtnEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @('엑셀', 'Excel', '엑셀 다운로드') -ExactMatch $true -PreferredKinds @('button', 'split_button', 'hyperlink')
    if ($null -eq $excelBtnEntry) {
        $excelBtnEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @('엑셀', 'Excel') -ExactMatch $false -PreferredKinds @('button', 'split_button', 'hyperlink')
    }
    if ($null -eq $excelBtnEntry) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '엑셀 단추'
            Notice          = '화면에서 [엑셀] 단추를 찾지 못했습니다.'
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }
    $excelBtnPoint = Get-UiaElementScreenPoint -Element $excelBtnEntry.Element
    $excelClickMode = Invoke-UiaElementClickInternal `
        -Element $excelBtnEntry.Element `
        -BaselineRef ([ref]$baseline) `
        -OwnerWindowHandle $excelBtnEntry.WindowHandle
    Start-Sleep -Milliseconds 800

    $excelPreModal = Read-MhisModalDialogText -MhisPid $mhisPid -MhisPids $mhisPids
    if ((-not $excelPreModal.Found) -and ($excelClickMode -eq 'INVOKED')) {
        $checkRootsAfterExcel = @(Get-WindowsMhisSearchRoots -Config $config)
        $checkReasonCombo = Find-UiaElementEntryByNames -Root $checkRootsAfterExcel -CandidateNames @('다운로드 사유', '사유') -ExactMatch $false -PreferredKinds @('combo_box', 'button', 'list_item')
        $checkReasonItem = Find-UiaElementEntryByNames -Root $checkRootsAfterExcel -CandidateNames @($config.DownloadReasonDropdown, $config.DownloadReason) -ExactMatch $false -PreferredKinds @('list_item', 'menu_item', 'radio_button', 'button')
        $checkPwModal = Read-ExcelPasswordModal -MhisPid $mhisPid -MhisPids $mhisPids
        $checkWorkbooks = Get-OpenExcelWorkbookNames
        $workbookOpened = ($checkWorkbooks.Count -gt $prevWorkbooks.Count)
        if (-not $workbookOpened) {
            foreach ($wbCandidate in $checkWorkbooks) {
                if (-not $prevWorkbooks.Contains($wbCandidate)) {
                    $workbookOpened = $true
                    break
                }
            }
        }
        if ($null -eq $checkReasonCombo -and $null -eq $checkReasonItem -and (-not $checkPwModal.Found) -and (-not $workbookOpened)) {
            $excelMouseClicked = Invoke-UiaElementMouseClick `
                -Element $excelBtnEntry.Element `
                -BaselineRef ([ref]$baseline) `
                -OwnerWindowHandle $excelBtnEntry.WindowHandle `
                -DoubleClick $false `
                -FallbackPoint $excelBtnPoint
            if ($excelMouseClicked) {
                Start-Sleep -Milliseconds 800
                $excelPreModal = Read-MhisModalDialogText -MhisPid $mhisPid -MhisPids $mhisPids
            }
        }
    }

    if ($excelPreModal.Found) {
        $eText = $excelPreModal.Text
        if ($eText -match '조회 후 엑셀 출력|결과값이 없습니다|데이터가 없습니다') {
            Close-MhisConfirmModal -ModalInfo $excelPreModal -BaselineRef ([ref]$baseline)
            return [PSCustomObject]@{
                Status          = 'NO_DATA'
                Step            = '엑셀 단추'
                Notice          = $eText
                UpdatedBaseline = $baseline
                RawFilePaths    = @($rawFiles)
            }
        }
        if ($eText -match '다운로드 사유를 입력하십시오') {
            Close-MhisConfirmModal -ModalInfo $excelPreModal -BaselineRef ([ref]$baseline)
            Start-Sleep -Milliseconds 500
        }
    }

    $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
    $reasonComboEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @('다운로드 사유', '사유') -ExactMatch $false -PreferredKinds @('combo_box', 'button', 'list_item')
    $reasonItemEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @($config.DownloadReasonDropdown, $config.DownloadReason) -ExactMatch $false -PreferredKinds @('list_item', 'menu_item', 'radio_button', 'button')
    if ($null -ne $reasonComboEntry -and $null -eq $reasonItemEntry) {
        Invoke-UiaElementClick -Element $reasonComboEntry.Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $reasonComboEntry.WindowHandle
        Start-Sleep -Milliseconds 300
        $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
        $reasonItemEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @($config.DownloadReasonDropdown, $config.DownloadReason) -ExactMatch $false -PreferredKinds @('list_item', 'menu_item', 'radio_button', 'button')
    }
    if ($null -ne $reasonItemEntry) {
        Invoke-UiaElementClick -Element $reasonItemEntry.Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $reasonItemEntry.WindowHandle
        if ($config.DownloadReasonDropdown -eq '기타 다운로드' -and -not [string]::IsNullOrWhiteSpace($config.DownloadReasonDetail)) {
            $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
            $detailBoxEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @('상세', '기타') -ExactMatch $false -PreferredKinds @('edit')
            if ($null -ne $detailBoxEntry) {
                Invoke-UiaElementClick -Element $detailBoxEntry.Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $detailBoxEntry.WindowHandle -PreferScreenClick $true
                Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
                    [MhisCollectorWin32]::SendSelectAllAndTypeDigits($config.DownloadReasonDetail)
                }
            }
        }
        $mhisRoots = @(Get-WindowsMhisSearchRoots -Config $config)
        $reasonConfirmEntry = Find-UiaElementEntryByNames -Root $mhisRoots -CandidateNames @('확인', '저장', '출력') -ExactMatch $true -PreferredKinds @('button', 'split_button')
        if ($null -ne $reasonConfirmEntry) {
            Invoke-UiaElementClick -Element $reasonConfirmEntry.Element -BaselineRef ([ref]$baseline) -OwnerWindowHandle $reasonConfirmEntry.WindowHandle
        }
    }

    $deadline = [DateTime]::UtcNow.AddSeconds($config.ExcelPopupTimeoutSeconds)
    $rawSavedPath = ''
    $popupDetected = $false
    $passwordAttempted = $false
    $filePassword = if ($null -ne $Context.PSObject.Properties['MhisAccountId'] -and -not [string]::IsNullOrWhiteSpace([string]$Context.MhisAccountId)) {
        [string]$Context.MhisAccountId
    } elseif ($null -ne $config.PSObject.Properties['MhisAccountId'] -and -not [string]::IsNullOrWhiteSpace([string]$config.MhisAccountId)) {
        [string]$config.MhisAccountId
    } else {
        ''
    }

    while ([DateTime]::UtcNow -lt $deadline) {
        $curInput = Read-WindowsCurrentInputState -Baseline $baseline
        $waitInterference = Test-WindowsMidStepInterference -Baseline $baseline -Current $curInput
        if ($waitInterference.Interrupted) {
            return [PSCustomObject]@{
                Status          = 'USER_INTERRUPTED'
                Step            = '팝업 엑셀 창 감지'
                Notice          = $waitInterference.Message
                UpdatedBaseline = $baseline
                RawFilePaths    = @($rawFiles)
            }
        }

        $excelPwModal = Read-ExcelPasswordModal -MhisPid $mhisPid -MhisPids $mhisPids
        if ($excelPwModal.Found) {
            if ($excelPwModal.Kind -eq 'WRONG_PASSWORD') {
                Close-MhisConfirmModal -ModalInfo ([PSCustomObject]@{ Found = ($null -ne $excelPwModal.Element); Element = $excelPwModal.Element }) -BaselineRef ([ref]$baseline)
                Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
                    if ([MhisCollectorWin32]::IsWindow($excelPwModal.Handle)) {
                        [void][MhisCollectorWin32]::ActivateWindow($excelPwModal.Handle)
                        [MhisCollectorWin32]::SendEnterKey()
                    }
                }
                return [PSCustomObject]@{
                    Status          = 'PASSWORD_BLOCKED'
                    Step            = '암호 해제'
                    Notice          = "설정된 mhisAccountId가 파일 암호와 일치하지 않습니다: $($excelPwModal.Text)"
                    UpdatedBaseline = $baseline
                    RawFilePaths    = @($rawFiles)
                }
            }
            if ([string]::IsNullOrWhiteSpace($filePassword)) {
                return [PSCustomObject]@{
                    Status          = 'PASSWORD_BLOCKED'
                    Step            = '암호 해제'
                    Notice          = '암호가 걸린 엑셀 파일입니다(파일 암호는 MHIS 계정 아이디이며 config.json에 mhisAccountId가 설정되어 있지 않습니다).'
                    UpdatedBaseline = $baseline
                    RawFilePaths    = @($rawFiles)
                }
            }
            if ($passwordAttempted) {
                return [PSCustomObject]@{
                    Status          = 'PASSWORD_BLOCKED'
                    Step            = '암호 해제'
                    Notice          = '설정된 mhisAccountId로 파일 암호 해제를 시도했으나 암호 입력창이 다시 표시되어 중단했습니다.'
                    UpdatedBaseline = $baseline
                    RawFilePaths    = @($rawFiles)
                }
            }
            $passwordAttempted = $true
            Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -SettleMs 800 -Action {
                [void][MhisCollectorWin32]::ActivateWindow($excelPwModal.Handle)
                Start-Sleep -Milliseconds 120
                [MhisCollectorWin32]::SendPasswordAndConfirm($filePassword)
            }
            continue
        }

        $midModal = Read-MhisModalDialogText -MhisPid $mhisPid -MhisPids $mhisPids
        if ($midModal.Found) {
            if ($midModal.Title -match '다른 이름으로 저장|Save As') {
                $rawSavedPath = [System.IO.Path]::Combine($jobWorkDir, "raw_$($slotSpec.Order).xls")
                [void]$rawFiles.Add($rawSavedPath)
                $fileEdit = Find-UiaElementByNames -Root $midModal.Element -CandidateNames @('파일 이름', 'File name') -ExactMatch $false
                if ($null -ne $fileEdit) {
                    Invoke-UiaElementClick -Element $fileEdit -BaselineRef ([ref]$baseline) -OwnerWindowHandle $midModal.Handle -PreferScreenClick $true
                }
                Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
                    [MhisCollectorWin32]::SendSelectAllAndTypeDigits($rawSavedPath)
                }
                $saveBtn = Find-UiaElementByNames -Root $midModal.Element -CandidateNames @('저장', 'Save') -ExactMatch $false
                if ($null -ne $saveBtn) {
                    Invoke-UiaElementClick -Element $saveBtn -BaselineRef ([ref]$baseline) -OwnerWindowHandle $midModal.Handle
                }
                Start-Sleep -Milliseconds 1000
                if ([System.IO.File]::Exists($rawSavedPath)) {
                    $popupDetected = $true
                    break
                }
            } elseif ($midModal.Text -match '비밀번호는 로그인 아이디|Excel Error') {
                Close-MhisConfirmModal -ModalInfo $midModal -BaselineRef ([ref]$baseline)
            } elseif ($midModal.Text -match '암호|Password') {
                if ((-not [string]::IsNullOrWhiteSpace($filePassword)) -and (-not $passwordAttempted)) {
                    $passwordAttempted = $true
                    Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -SettleMs 800 -Action {
                        [void][MhisCollectorWin32]::ActivateWindow($midModal.Handle)
                        Start-Sleep -Milliseconds 120
                        [MhisCollectorWin32]::SendPasswordAndConfirm($filePassword)
                    }
                    continue
                }
                return [PSCustomObject]@{
                    Status          = 'PASSWORD_BLOCKED'
                    Step            = '암호 해제'
                    Notice          = $midModal.Text
                    UpdatedBaseline = $baseline
                    RawFilePaths    = @($rawFiles)
                }
            }
        }

        $nowWorkbooks = Get-OpenExcelWorkbookNames
        if ($nowWorkbooks.Count -gt $prevWorkbooks.Count) {
            $popupDetected = $true
            break
        }
        foreach ($wbName in $nowWorkbooks) {
            if (-not $prevWorkbooks.Contains($wbName)) {
                $popupDetected = $true
                break
            }
        }
        if ($popupDetected) { break }

        Start-Sleep -Milliseconds 400
    }

    if (-not $popupDetected) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '팝업 엑셀 창 감지'
            Notice          = "제한 시간($($config.ExcelPopupTimeoutSeconds)초) 안에 엑셀 팝업 창이 열리지 않았습니다."
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $comResult = Save-PopupWorkbookAsNormalizedXlsx `
        -PreviousWorkbookNames $prevWorkbooks `
        -TargetXlsxPath $targetXlsx `
        -RawSavedFilePath $rawSavedPath `
        -FilePassword $filePassword

    $postSaveState = Read-WindowsCurrentInputState -Baseline $baseline
    $postSaveTickDelta = (([int64]$postSaveState.LastInputTick - [int64]$baseline.LastInputTick) -band 0xFFFFFFFFL)
    $userTouchedDuringSave = (
        [bool]$postSaveState.EscapePressed -or
        ([Math]::Abs([int]$postSaveState.CursorX - [int]$baseline.CursorX) -gt 12) -or
        ([Math]::Abs([int]$postSaveState.CursorY - [int]$baseline.CursorY) -gt 12) -or
        ($postSaveTickDelta -gt 0 -and $postSaveTickDelta -lt 0x80000000L)
    )
    if (-not $userTouchedDuringSave -and $comResult.Status -eq 'EXPORTED') {
        Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
            [void][MhisCollectorWin32]::ActivateWindow($mhisHwnd)
        }
    }

    return [PSCustomObject]@{
        Status          = $comResult.Status
        Step            = $comResult.Step
        Notice          = $comResult.Notice
        UpdatedBaseline = $baseline
        RawFilePaths    = @($rawFiles)
    }
}

function Invoke-WindowsUnlockEncryptedXlsx {
    param($UnlockContext)
    $res = Save-PopupWorkbookAsNormalizedXlsx `
        -PreviousWorkbookNames ([System.Collections.Generic.HashSet[string]]::new()) `
        -TargetXlsxPath $UnlockContext.TargetXlsx `
        -RawSavedFilePath $UnlockContext.EncryptedFilePath `
        -FilePassword ([string]$UnlockContext.Password)
    $nextBaseline = if ($script:IsWindowsHost) { Capture-WindowsInputBaseline } else { $UnlockContext.InputBaseline }
    return [PSCustomObject]@{
        Status          = $res.Status
        Step            = $res.Step
        Notice          = $res.Notice
        UpdatedBaseline = $nextBaseline
    }
}

function New-MhisWindowsPlatformAdapter {
    return [PSCustomObject]@{
        GetMhisWindowSnapshot      = ${function:Get-WindowsMhisSnapshot}
        CaptureForegroundWindow    = ${function:Capture-WindowsForegroundWindow}
        ActivateMhisWindow         = ${function:Invoke-WindowsMhisForegroundActivation}
        RestoreForegroundWindow    = ${function:Restore-WindowsForegroundWindow}
        ShowWorkingNotice          = ${function:Show-MhisWorkingBanner}
        UpdateWorkingNotice        = ${function:Update-MhisWorkingBanner}
        HideWorkingNotice          = ${function:Hide-MhisWorkingBanner}
        CaptureInputBaseline       = ${function:Capture-WindowsInputBaseline}
        ReadCurrentInputState      = ${function:Read-WindowsCurrentInputState}
        ExportSlotToNormalizedXlsx = ${function:Invoke-WindowsSlotExport}
        UnlockEncryptedSlotXlsx    = ${function:Invoke-WindowsUnlockEncryptedXlsx}
    }
}

Export-ModuleMember -Function @(
    'New-MhisWindowsPlatformAdapter',
    'Show-MhisWorkingBanner',
    'Update-MhisWorkingBanner',
    'Hide-MhisWorkingBanner',
    'ConvertTo-NormalizedUiaName',
    'Get-UiaElementsFromRoots',
    'Find-UiaElementEntryByNames',
    'Find-UiaElementByNames',
    'Test-IsSafeMhisMenuDiagnosticLabel',
    'Format-MhisMenuSearchDiagnostics',
    'Get-UiaElementScreenPoint',
    'Invoke-UiaElementMouseClick',
    'Invoke-UiaElementClickInternal',
    'Invoke-UiaElementClick',
    'Invoke-UiaMenuElementAction',
    'Test-MhisTargetScreenOpenedInScan',
    'Invoke-MhisMenuPathNavigation'
)
