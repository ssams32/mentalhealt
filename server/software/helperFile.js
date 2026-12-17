const SAFE_BASE = /^https?:\/\/([A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:]+\])(:\d{1,5})?$/;
const SAFE_TOKEN = /^[A-Za-z0-9_-]+$/;
const SCRIPT_MARKER = '#PSBEGIN';

const BATCH_LINES = [
    '@echo off',
    'setlocal',
    'set "__SELF=%~f0"',
    'title PC spec helper',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$f = [IO.File]::ReadAllText($env:__SELF, [Text.Encoding]::UTF8); Invoke-Expression $f.Substring($f.LastIndexOf('${SCRIPT_MARKER}'))"`,
    'echo.',
    'pause',
    'exit /b',
];

const scriptLines = (base, token) => [
    SCRIPT_MARKER,
    "$ErrorActionPreference = 'Stop'",
    `$base = '${base}'`,
    `$token = '${token}'`,
    "Write-Host ''",
    "Write-Host ' 이 PC의 사양과 깔려 있는 프로그램 목록을 읽는 중입니다. 잠시만 기다려 주세요...'",
    'try {',
    '    $computer = Get-CimInstance Win32_ComputerSystem',
    '    $system = Get-CimInstance Win32_OperatingSystem',
    '    $processors = @(Get-CimInstance Win32_Processor | ForEach-Object { "$($_.Name)".Trim() } | Where-Object { $_ })',
    '    $memoryBytes = (Get-CimInstance Win32_PhysicalMemory | Measure-Object -Property Capacity -Sum).Sum',
    '    if (-not $memoryBytes) { $memoryBytes = $computer.TotalPhysicalMemory }',
    "    $disks = @(Get-CimInstance Win32_DiskDrive | Where-Object { $_.Size -gt 0 -and $_.InterfaceType -ne 'USB' } | ForEach-Object { @{ model = \"$($_.Model)\".Trim(); sizeGb = [math]::Round($_.Size / 1000000000) } })",
    '    $graphics = @(Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name)".Trim() } | Where-Object { $_ })',
    "    $antivirus = @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName AntiVirusProduct -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.displayName)\".Trim() } | Where-Object { $_ })",
    "    $uninstallRoots = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'",
    '    $programs = @()',
    '    try {',
    '        $programs = @(foreach ($root in $uninstallRoots) {',
    '            if (Test-Path $root) {',
    '                Get-ChildItem $root -ErrorAction SilentlyContinue | ForEach-Object {',
    '                    try {',
    "                        $name = \"$($_.GetValue('DisplayName'))\".Trim()",
    "                        if ($name -and -not $_.GetValue('SystemComponent')) {",
    "                            $ver = \"$($_.GetValue('DisplayVersion'))\".Trim()",
    '                            if ($name.Length -gt 200) { $name = $name.Substring(0, 200) }',
    '                            if ($ver.Length -gt 200) { $ver = $ver.Substring(0, 200) }',
    '                            @{ name = $name; version = $ver }',
    '                        }',
    '                    } catch {}',
    '                }',
    '            }',
    '        })',
    '    } catch {',
    "        Write-Host ' 깔려 있는 프로그램 목록은 읽지 못했습니다. 사양만 보냅니다.' -ForegroundColor Yellow",
    '    }',
    '    $report = @{',
    '        computerName = $env:COMPUTERNAME',
    '        manufacturer = "$($computer.Manufacturer)".Trim()',
    '        model = "$($computer.Model)".Trim()',
    '        os = "$($system.Caption)".Trim()',
    '        osVersion = "$($system.Version)"',
    '        cpu = $processors',
    '        memoryGb = [math]::Round($memoryBytes / 1GB)',
    '        disks = $disks',
    '        graphics = $graphics',
    '        antivirus = $antivirus',
    '        programs = $programs',
    '    }',
    '    $json = ConvertTo-Json -InputObject $report -Depth 4 -Compress',
    '    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)',
    "    $answer = Invoke-RestMethod -Uri \"$base/api/software/pcs/helper-report\" -Method Post -Body $bytes -ContentType 'application/json; charset=utf-8' -Headers @{ 'X-Helper-Token' = $token }",
    "    Write-Host ''",
    '    Write-Host " 완료: $($answer.message)" -ForegroundColor Green',
    "    Write-Host ' 이 창은 닫으셔도 됩니다. 웹 화면에서 \"새로 고침\"을 누르면 보입니다.'",
    '} catch {',
    "    Write-Host ''",
    "    Write-Host ' 보내지 못했습니다.' -ForegroundColor Red",
    '    Write-Host " 이유: $($_.Exception.Message)"',
    "    Write-Host ' 이 파일은 내려받은 뒤 30분 안에 한 번만 쓸 수 있습니다. 웹 화면에서 다시 내려받아 실행해 주세요.'",
    '}',
];

/**
 * A Windows batch file that reads this computer's specifications and installed programs
 * and posts them to the centre's server. `base` and `token` must already be validated:
 * they are written into the file as they are.
 */
export function helperBatch({ base, token }) {
    if (!SAFE_BASE.test(String(base || '')) || !SAFE_TOKEN.test(String(token || ''))) {
        throw new Error('Invalid helperBatch parameters');
    }
    return [...BATCH_LINES, ...scriptLines(base, token), ''].join('\r\n');
}
