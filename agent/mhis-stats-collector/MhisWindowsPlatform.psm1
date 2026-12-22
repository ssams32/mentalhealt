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
        var down = new INPUT { type = 0 };
        down.u.mi.dwFlags = 0x0002;
        var up = new INPUT { type = 0 };
        up.u.mi.dwFlags = 0x0004;
        SendInput(2, new INPUT[] { down, up }, Marshal.SizeOf(typeof(INPUT)));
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

function Get-WindowsMhisSnapshot {
    param($Config)
    if (-not $script:IsWindowsHost) {
        throw [System.PlatformNotSupportedException]::new('Win32 창 감지는 Windows 환경에서만 실행됩니다.')
    }

    $matchedProcs = @()
    foreach ($pName in $Config.MhisProcessNames) {
        $found = @(Get-Process -Name $pName -ErrorAction SilentlyContinue)
        if ($found.Count -gt 0) {
            $matchedProcs += $found
        }
    }

    if ($matchedProcs.Count -eq 0) {
        return [PSCustomObject]@{
            ProcessFound         = $false
            HasVisibleMainWindow = $false
            MainWindowHandle     = [IntPtr]::Zero
            MainWindowTitle      = ''
            MainWindowWidth      = 0
            MainWindowHeight     = 0
            ModalTitles          = @()
            VisibleUiLabels      = @()
            UiaTreeUnavailable   = $false
        }
    }

    $pidSet = [System.Collections.Generic.HashSet[uint32]]::new()
    foreach ($proc in $matchedProcs) {
        [void]$pidSet.Add([uint32]$proc.Id)
    }

    $allWindows = [MhisCollectorWin32]::GetVisibleTopWindows()
    $mhisWindows = @($allWindows | Where-Object { $pidSet.Contains($_.ProcessId) -and $_.Width -gt 40 -and $_.Height -gt 40 })
    if ($mhisWindows.Count -eq 0) {
        return [PSCustomObject]@{
            ProcessFound         = $true
            HasVisibleMainWindow = $false
            MainWindowHandle     = [IntPtr]::Zero
            MainWindowTitle      = ''
            MainWindowWidth      = 0
            MainWindowHeight     = 0
            ModalTitles          = @()
            VisibleUiLabels      = @()
            UiaTreeUnavailable   = $false
        }
    }

    $mainWin = $mhisWindows | Sort-Object -Property @{ Expression = { $_.Width * $_.Height }; Descending = $true } | Select-Object -First 1
    $modalTitles = [System.Collections.Generic.List[string]]::new()
    foreach ($win in $mhisWindows) {
        if ($win.Handle -ne $mainWin.Handle -and -not [string]::IsNullOrWhiteSpace($win.Title)) {
            [void]$modalTitles.Add($win.Title)
        }
    }
    foreach ($win in $allWindows) {
        if ($win.Title -match 'XecureWeb|공동인증서|공인인증서|인증서 선택') {
            [void]$modalTitles.Add($win.Title)
        }
    }

    $uiLabels = [System.Collections.Generic.List[string]]::new()
    $uiaUnavailable = $false
    try {
        $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle($mainWin.Handle)
        if ($null -ne $rootEl) {
            $descendants = $rootEl.FindAll(
                [System.Windows.Automation.TreeScope]::Descendants,
                [System.Windows.Automation.Condition]::TrueCondition
            )
            $limit = [Math]::Min($descendants.Count, 400)
            for ($i = 0; $i -lt $limit; $i++) {
                $nameVal = $descendants[$i].Current.Name
                if (-not [string]::IsNullOrWhiteSpace($nameVal)) {
                    [void]$uiLabels.Add($nameVal.Trim())
                }
            }
        } else {
            $uiaUnavailable = $true
        }
    } catch {
        $uiaUnavailable = $true
    }

    return [PSCustomObject]@{
        ProcessFound         = $true
        HasVisibleMainWindow = $true
        MainWindowHandle     = $mainWin.Handle
        MainWindowTitle      = $mainWin.Title
        MainWindowWidth      = $mainWin.Width
        MainWindowHeight     = $mainWin.Height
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

    $mhisHwnd = $snap.MainWindowHandle
    if ($mhisHwnd -eq [IntPtr]::Zero) {
        return [PSCustomObject]@{
            Ok              = $false
            ReasonCode      = 'MHIS_WINDOW_HANDLE_MISSING'
            Step            = 'MHIS 전면 전환'
            ReasonText      = 'MHIS(MiPlatform330) 메인 창 핸들을 찾지 못해 전면으로 전환할 수 없습니다.'
            ForegroundTitle = ''
        }
    }

    $activated = [MhisCollectorWin32]::ActivateWindow($mhisHwnd)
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
    Start-Sleep -Milliseconds $SettleMs
    $BaselineRef.Value = Capture-WindowsInputBaseline
}

function Find-UiaElementByNames {
    param(
        [System.Windows.Automation.AutomationElement]$Root,
        [string[]]$CandidateNames,
        [bool]$ExactMatch = $false
    )
    if ($null -eq $Root) { return $null }
    $all = $Root.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition
    )
    for ($i = 0; $i -lt $all.Count; $i++) {
        $el = $all[$i]
        $elName = $el.Current.Name
        if ([string]::IsNullOrWhiteSpace($elName)) { continue }
        $trimmed = $elName.Trim()
        foreach ($cand in $CandidateNames) {
            if ($ExactMatch) {
                if ($trimmed.Equals($cand, [System.StringComparison]::OrdinalIgnoreCase)) {
                    return $el
                }
            } else {
                if ($trimmed.IndexOf($cand, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                    return $el
                }
            }
        }
    }
    return $null
}

function Invoke-UiaElementClick {
    param(
        [Parameter(Mandatory = $true)][System.Windows.Automation.AutomationElement]$Element,
        [Parameter(Mandatory = $true)][ref]$BaselineRef
    )
    $invokePattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invokePattern)) {
        Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
            ([System.Windows.Automation.InvokePattern]$invokePattern).Invoke()
        }
        return
    }
    $selPattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selPattern)) {
        Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
            ([System.Windows.Automation.SelectionItemPattern]$selPattern).Select()
        }
        return
    }
    $rect = $Element.Current.BoundingRectangle
    if (-not $rect.IsEmpty -and $rect.Width -gt 2 -and $rect.Height -gt 2) {
        $cx = [int]($rect.Left + ($rect.Width / 2))
        $cy = [int]($rect.Top + ($rect.Height / 2))
        Invoke-SyntheticUiAction -BaselineRef $BaselineRef -Action {
            [MhisCollectorWin32]::ClickScreenPoint($cx, $cy)
        }
        return
    }
    throw [System.InvalidOperationException]::new("화면 요소('$($Element.Current.Name)')를 클릭할 수 없습니다.")
}

function Read-MhisModalDialogText {
    param([uint32]$MhisPid)
    $wins = [MhisCollectorWin32]::GetVisibleTopWindows()
    foreach ($w in $wins) {
        if ($w.ProcessId -eq $MhisPid -and $w.ClassName -eq '#32770') {
            try {
                $dlgEl = [System.Windows.Automation.AutomationElement]::FromHandle($w.Handle)
                $children = $dlgEl.FindAll(
                    [System.Windows.Automation.TreeScope]::Descendants,
                    [System.Windows.Automation.Condition]::TrueCondition
                )
                $texts = [System.Collections.Generic.List[string]]::new()
                if (-not [string]::IsNullOrWhiteSpace($w.Title)) {
                    [void]$texts.Add($w.Title)
                }
                for ($i = 0; $i -lt $children.Count; $i++) {
                    $nm = $children[$i].Current.Name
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
    $okBtn = Find-UiaElementByNames -Root $ModalInfo.Element -CandidateNames @('확인', 'OK', '예', '닫기') -ExactMatch $true
    if ($null -ne $okBtn) {
        Invoke-UiaElementClick -Element $okBtn -BaselineRef $BaselineRef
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
    return $names
}

function Read-ExcelPasswordModal {
    param([uint32]$MhisPid)
    $excelPids = [System.Collections.Generic.HashSet[uint32]]::new()
    $excelProcs = @(Get-Process -Name 'EXCEL' -ErrorAction SilentlyContinue)
    foreach ($ep in $excelProcs) {
        [void]$excelPids.Add([uint32]$ep.Id)
    }

    $wins = [MhisCollectorWin32]::GetVisibleTopWindows()
    foreach ($w in $wins) {
        $isTargetOwner = ($excelPids.Contains($w.ProcessId) -or ($MhisPid -ne 0 -and $w.ProcessId -eq $MhisPid))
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
        [Parameter(Mandatory = $true)][System.Collections.Generic.HashSet[string]]$PreviousWorkbookNames,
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

    $snap = Get-WindowsMhisSnapshot -Config $config
    if (-not $snap.ProcessFound -or -not $snap.HasVisibleMainWindow) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = 'MHIS 창 확인'
            Notice          = 'MHIS(MiPlatform330) 창을 찾을 수 없습니다.'
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $mhisHwnd = $snap.MainWindowHandle
    $mhisPid = [uint32]0
    [void][MhisCollectorWin32]::GetWindowThreadProcessId($mhisHwnd, [ref]$mhisPid)

    $activated = $false
    Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
        $script:tmpAct = [MhisCollectorWin32]::ActivateWindow($mhisHwnd)
    }
    $activated = [bool]$script:tmpAct
    if (-not $activated) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '메뉴 이동'
            Notice          = 'MHIS 창을 화면 맨 앞으로 가져오지 못했습니다. 다른 창이 앞을 가리고 있는지 확인해 주세요.'
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle($mhisHwnd)

    foreach ($menuNodeName in $slotSpec.MenuPath) {
        $curState = Read-WindowsCurrentInputState -Baseline $baseline
        $menuInterference = Test-WindowsMidStepInterference -Baseline $baseline -Current $curState
        if ($menuInterference.Interrupted) {
            return [PSCustomObject]@{
                Status          = 'USER_INTERRUPTED'
                Step            = '메뉴 이동'
                Notice          = $menuInterference.Message
                UpdatedBaseline = $baseline
                RawFilePaths    = @($rawFiles)
            }
        }
        $menuEl = Find-UiaElementByNames -Root $rootEl -CandidateNames @($menuNodeName) -ExactMatch $true
        if ($null -eq $menuEl) {
            $menuEl = Find-UiaElementByNames -Root $rootEl -CandidateNames @($menuNodeName) -ExactMatch $false
        }
        if ($null -eq $menuEl) {
            return [PSCustomObject]@{
                Status          = 'FAILED'
                Step            = '메뉴 이동'
                Notice          = "MHIS 메뉴 항목('$menuNodeName')을 화면 트리에서 찾지 못했습니다."
                UpdatedBaseline = $baseline
                RawFilePaths    = @($rawFiles)
            }
        }
        Invoke-UiaElementClick -Element $menuEl -BaselineRef ([ref]$baseline)
        Start-Sleep -Milliseconds 350

        $modalAfterMenu = Read-MhisModalDialogText -MhisPid $mhisPid
        if ($modalAfterMenu.Found) {
            $msgText = $modalAfterMenu.Text
            Close-MhisConfirmModal -ModalInfo $modalAfterMenu -BaselineRef ([ref]$baseline)
            return [PSCustomObject]@{
                Status          = 'FAILED'
                Step            = '메뉴 이동'
                Notice          = $msgText
                UpdatedBaseline = $baseline
                RawFilePaths    = @($rawFiles)
            }
        }
    }

    if ($slotSpec.Slot -eq '4.등퇴록대장' -and $config.DeregExportMode -eq 'MERGE_BUSINESS_TABS' -and $config.DeregBusinessTabs.Count -gt 1) {
        $partXlsxList = [System.Collections.Generic.List[string]]::new()
        $tabIndex = 0
        foreach ($bTabName in $config.DeregBusinessTabs) {
            $tabIndex += 1
            $partTarget = [System.IO.Path]::Combine($jobWorkDir, "dereg_tab_${tabIndex}.xlsx")
            [void]$rawFiles.Add($partTarget)

            $singleTabConfig = $config.PSObject.Copy()
            $singleTabConfig.DeregExportMode = 'SINGLE_EXPORT'
            $tabEl = Find-UiaElementByNames -Root $rootEl -CandidateNames @($bTabName) -ExactMatch $true
            if ($null -eq $tabEl) {
                return [PSCustomObject]@{
                    Status          = 'FAILED'
                    Step            = '사업 탭 선택'
                    Notice          = "등퇴록회원현황 사업 탭('$bTabName')을 찾지 못했습니다."
                    UpdatedBaseline = $baseline
                    RawFilePaths    = @($rawFiles)
                }
            }
            Invoke-UiaElementClick -Element $tabEl -BaselineRef ([ref]$baseline)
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
        if (-not [string]::IsNullOrWhiteSpace($config.IspBusinessTab)) {
            $bTab = Find-UiaElementByNames -Root $rootEl -CandidateNames @($config.IspBusinessTab) -ExactMatch $true
            if ($null -ne $bTab) {
                Invoke-UiaElementClick -Element $bTab -BaselineRef ([ref]$baseline)
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($config.IspSubTab)) {
            $sTab = Find-UiaElementByNames -Root $rootEl -CandidateNames @($config.IspSubTab) -ExactMatch $true
            if ($null -ne $sTab) {
                Invoke-UiaElementClick -Element $sTab -BaselineRef ([ref]$baseline)
            }
        }
    }

    $rootRect = $rootEl.Current.BoundingRectangle
    $minDateTop = if (-not $rootRect.IsEmpty) { $rootRect.Top } else { -32768 }
    $maxDateTop = if (-not $rootRect.IsEmpty) { $rootRect.Top + 360 } else { 360 }
    $editCond = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Edit
    )
    $allEdits = $rootEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
    $dateEdits = [System.Collections.Generic.List[System.Windows.Automation.AutomationElement]]::new()
    for ($i = 0; $i -lt $allEdits.Count; $i++) {
        $ed = $allEdits[$i]
        if (-not $ed.Current.IsEnabled) { continue }
        $r = $ed.Current.BoundingRectangle
        if (-not $r.IsEmpty -and $r.Top -ge $minDateTop -and $r.Top -lt $maxDateTop -and $r.Width -ge 65 -and $r.Width -le 180) {
            [void]$dateEdits.Add($ed)
        }
    }
    $orderedDates = @($dateEdits | Sort-Object -Property @{ Expression = { $_.Current.BoundingRectangle.Top } }, @{ Expression = { $_.Current.BoundingRectangle.Left } })
    if ($orderedDates.Count -lt 2) {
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

    Invoke-UiaElementClick -Element $orderedDates[0] -BaselineRef ([ref]$baseline)
    Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
        [MhisCollectorWin32]::SendSelectAllAndTypeDigits($compactStart)
    }

    Invoke-UiaElementClick -Element $orderedDates[1] -BaselineRef ([ref]$baseline)
    Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
        [MhisCollectorWin32]::SendSelectAllAndTypeDigits($compactEnd)
    }

    $queryBtn = Find-UiaElementByNames -Root $rootEl -CandidateNames @('조회') -ExactMatch $true
    if ($null -eq $queryBtn) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '조회'
            Notice          = '화면에서 [조회] 단추를 찾지 못했습니다.'
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }
    Invoke-UiaElementClick -Element $queryBtn -BaselineRef ([ref]$baseline)
    Start-Sleep -Milliseconds 1200

    $queryModal = Read-MhisModalDialogText -MhisPid $mhisPid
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

    $emptyCue = Find-UiaElementByNames -Root $rootEl -CandidateNames @('조회된 정보가 없습니다', '조회된 데이터가 없습니다', '조회된 결과값이 없습니다') -ExactMatch $false
    if ($null -ne $emptyCue) {
        return [PSCustomObject]@{
            Status          = 'NO_DATA'
            Step            = '조회'
            Notice          = $emptyCue.Current.Name
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }

    $prevWorkbooks = Get-OpenExcelWorkbookNames
    $excelBtn = Find-UiaElementByNames -Root $rootEl -CandidateNames @('엑셀', 'Excel', '엑셀 다운로드') -ExactMatch $true
    if ($null -eq $excelBtn) {
        $excelBtn = Find-UiaElementByNames -Root $rootEl -CandidateNames @('엑셀', 'Excel') -ExactMatch $false
    }
    if ($null -eq $excelBtn) {
        return [PSCustomObject]@{
            Status          = 'FAILED'
            Step            = '엑셀 단추'
            Notice          = '화면에서 [엑셀] 단추를 찾지 못했습니다.'
            UpdatedBaseline = $baseline
            RawFilePaths    = @($rawFiles)
        }
    }
    Invoke-UiaElementClick -Element $excelBtn -BaselineRef ([ref]$baseline)
    Start-Sleep -Milliseconds 800

    $excelPreModal = Read-MhisModalDialogText -MhisPid $mhisPid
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

    $reasonCombo = Find-UiaElementByNames -Root $rootEl -CandidateNames @('다운로드 사유', '사유') -ExactMatch $false
    $reasonItem = Find-UiaElementByNames -Root $rootEl -CandidateNames @($config.DownloadReasonDropdown, $config.DownloadReason) -ExactMatch $false
    if ($null -ne $reasonCombo -and $null -eq $reasonItem) {
        Invoke-UiaElementClick -Element $reasonCombo -BaselineRef ([ref]$baseline)
        Start-Sleep -Milliseconds 300
        $reasonItem = Find-UiaElementByNames -Root $rootEl -CandidateNames @($config.DownloadReasonDropdown, $config.DownloadReason) -ExactMatch $false
    }
    if ($null -ne $reasonItem) {
        Invoke-UiaElementClick -Element $reasonItem -BaselineRef ([ref]$baseline)
        if ($config.DownloadReasonDropdown -eq '기타 다운로드' -and -not [string]::IsNullOrWhiteSpace($config.DownloadReasonDetail)) {
            $detailBox = Find-UiaElementByNames -Root $rootEl -CandidateNames @('상세', '기타') -ExactMatch $false
            if ($null -ne $detailBox) {
                Invoke-UiaElementClick -Element $detailBox -BaselineRef ([ref]$baseline)
                Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
                    [MhisCollectorWin32]::SendSelectAllAndTypeDigits($config.DownloadReasonDetail)
                }
            }
        }
        $reasonConfirm = Find-UiaElementByNames -Root $rootEl -CandidateNames @('확인', '저장', '출력') -ExactMatch $true
        if ($null -ne $reasonConfirm) {
            Invoke-UiaElementClick -Element $reasonConfirm -BaselineRef ([ref]$baseline)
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

        $excelPwModal = Read-ExcelPasswordModal -MhisPid $mhisPid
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

        $midModal = Read-MhisModalDialogText -MhisPid $mhisPid
        if ($midModal.Found) {
            if ($midModal.Title -match '다른 이름으로 저장|Save As') {
                $rawSavedPath = [System.IO.Path]::Combine($jobWorkDir, "raw_$($slotSpec.Order).xls")
                [void]$rawFiles.Add($rawSavedPath)
                $fileEdit = Find-UiaElementByNames -Root $midModal.Element -CandidateNames @('파일 이름', 'File name') -ExactMatch $false
                if ($null -ne $fileEdit) {
                    Invoke-UiaElementClick -Element $fileEdit -BaselineRef ([ref]$baseline)
                }
                Invoke-SyntheticUiAction -BaselineRef ([ref]$baseline) -Action {
                    [MhisCollectorWin32]::SendSelectAllAndTypeDigits($rawSavedPath)
                }
                $saveBtn = Find-UiaElementByNames -Root $midModal.Element -CandidateNames @('저장', 'Save') -ExactMatch $false
                if ($null -ne $saveBtn) {
                    Invoke-UiaElementClick -Element $saveBtn -BaselineRef ([ref]$baseline)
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
    'Hide-MhisWorkingBanner'
)
