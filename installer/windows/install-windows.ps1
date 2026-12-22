param(
    [string]$InstallDir = 'C:\referral-system',
    [switch]$Resumed,
    [switch]$NoPause
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

try {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    [Console]::InputEncoding = [System.Text.Encoding]::UTF8
} catch {}

try {
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072
} catch {}

$script:ComposeDownloadUrl = 'https://raw.githubusercontent.com/ssams32/mentalhealt/main/docker-compose.deploy.yml'
$script:DockerDesktopDownloadPageUrl = 'https://www.docker.com/products/docker-desktop/'
$script:DockerDesktopInstallerUrl = 'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe'
$script:DefaultAppPort = 3000
$script:MaxAppPort = 3010
$script:AppLocalUrl = 'http://localhost:3000'
$script:AppHealthUrl = 'http://localhost:3000/api/health'
$script:AppPort = 3000
$script:MinDiskGbWithoutDocker = 5.0
$script:MinDiskGbWithDocker = 3.0
$script:DockerWaitTimeoutSeconds = 180
$script:DockerPollIntervalSeconds = 5
$script:HealthWaitTimeoutSeconds = 60
$script:InstallerScriptDir = if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Definition }

function Set-SelectedAppPort {
    param([int]$Port)
    $script:AppPort = $Port
    $script:AppLocalUrl = ("http://localhost:{0}" -f $Port)
    $script:AppHealthUrl = ("http://localhost:{0}/api/health" -f $Port)
}

function Get-SavedAppPortPath {
    param([string]$TargetInstallDir)
    return (Join-Path $TargetInstallDir 'selected-port.txt')
}

function Read-SavedAppPort {
    param([string]$TargetInstallDir)
    $portFile = Get-SavedAppPortPath -TargetInstallDir $TargetInstallDir
    if (-not (Test-Path -LiteralPath $portFile)) {
        return $null
    }
    try {
        $raw = (Get-Content -LiteralPath $portFile -Raw -Encoding UTF8).Trim()
        $parsed = 0
        if ([int]::TryParse($raw, [ref]$parsed) -and $parsed -ge 1 -and $parsed -le 65535) {
            return $parsed
        }
    } catch {}
    return $null
}

function Save-SelectedAppPort {
    param(
        [string]$TargetInstallDir,
        [int]$Port
    )
    $portFile = Get-SavedAppPortPath -TargetInstallDir $TargetInstallDir
    [System.IO.File]::WriteAllText($portFile, ("{0}`r`n" -f $Port), (New-Object System.Text.UTF8Encoding($false)))
}

function Select-AvailableAppPort {
    param(
        [Parameter(Mandatory = $true)][hashtable]$System,
        [int]$StartPort = $script:DefaultAppPort,
        [int]$EndPort = $script:MaxAppPort
    )
    $firstConflict = $null
    for ($candidatePort = $StartPort; $candidatePort -le $EndPort; $candidatePort++) {
        $portCheck = & $System.TestPortInUse $candidatePort
        if (-not $portCheck.InUse) {
            return @{
                Found         = $true
                Port          = $candidatePort
                FirstConflict = $firstConflict
            }
        }
        if ($null -eq $firstConflict) {
            $firstConflict = $portCheck
        }
    }
    return @{
        Found         = $false
        Port          = 0
        FirstConflict = $firstConflict
    }
}

function Invoke-NativeCommand {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = 0
    try {
        $rawLines = & $FilePath @Arguments 2>&1
        $exitCode = if ($null -ne $global:LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
        $joined = ($rawLines | ForEach-Object { "$_" }) -join [Environment]::NewLine
        return @{
            ExitCode = $exitCode
            Output   = $joined
        }
    } finally {
        $ErrorActionPreference = $previousPreference
    }
}

function Write-StepHeader {
    param(
        [int]$StepNumber,
        [int]$TotalSteps,
        [string]$Title
    )
    Write-Host ''
    Write-Host '================================================================' -ForegroundColor Cyan
    Write-Host ("[{0}/{1}] {2}" -f $StepNumber, $TotalSteps, $Title) -ForegroundColor Cyan
    Write-Host '================================================================' -ForegroundColor Cyan
}

function Write-StepConfirmed {
    param([string]$Message)
    Write-Host ("이렇게 보이면 된 겁니다: {0}" -f $Message) -ForegroundColor Green
}

function Write-FailureGuide {
    param(
        [string]$Title,
        [string]$Cause,
        [string[]]$NextActions,
        [string]$TechnicalDetail = ''
    )
    Write-Host ''
    Write-Host '----------------------------------------------------------------' -ForegroundColor Red
    Write-Host ("[설치가 멈췄습니다] {0}" -f $Title) -ForegroundColor Red
    Write-Host '----------------------------------------------------------------' -ForegroundColor Red
    Write-Host ("원인: {0}" -f $Cause) -ForegroundColor Yellow
    Write-Host ''
    Write-Host '다음 할 일:' -ForegroundColor White
    for ($i = 0; $i -lt $NextActions.Count; $i++) {
        Write-Host ("  {0}. {1}" -f ($i + 1), $NextActions[$i]) -ForegroundColor White
    }
    if (-not [string]::IsNullOrWhiteSpace($TechnicalDetail)) {
        Write-Host ''
        Write-Host '[문의 시 함께 보내주실 화면 글자]' -ForegroundColor DarkGray
        Write-Host $TechnicalDetail -ForegroundColor DarkGray
    }
    Write-Host '----------------------------------------------------------------' -ForegroundColor Red
}

function Wait-BeforeExit {
    param(
        [Parameter(Mandatory = $true)]$System,
        [bool]$SkipPause
    )
    if (-not $SkipPause) {
        Write-Host ''
        [void](& $System.ReadLine '창을 닫으려면 Enter 키를 누르세요')
    }
}

function Get-UnbiasedRandomIndex {
    param(
        [Parameter(Mandatory = $true)][System.Security.Cryptography.RandomNumberGenerator]$Rng,
        [Parameter(Mandatory = $true)][int]$MaxExclusive
    )
    $limit = 256 - (256 % $MaxExclusive)
    $buffer = New-Object byte[] 1
    while ($true) {
        $Rng.GetBytes($buffer)
        if ($buffer[0] -lt $limit) {
            return ([int]$buffer[0] % $MaxExclusive)
        }
    }
}

function New-RandomAdminInitPassword {
    param([int]$Length = 12)
    if ($Length -lt 8) {
        throw '초기 관리자 비밀번호 길이는 8자 이상이어야 합니다.'
    }
    $upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
    $lower = 'abcdefghijkmnopqrstuvwxyz'
    $digits = '23456789'
    $all = $upper + $lower + $digits

    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $chars = New-Object System.Collections.Generic.List[char]
        for ($i = 0; $i -lt 2; $i++) {
            $chars.Add($upper[(Get-UnbiasedRandomIndex -Rng $rng -MaxExclusive $upper.Length)])
            $chars.Add($lower[(Get-UnbiasedRandomIndex -Rng $rng -MaxExclusive $lower.Length)])
            $chars.Add($digits[(Get-UnbiasedRandomIndex -Rng $rng -MaxExclusive $digits.Length)])
        }
        while ($chars.Count -lt $Length) {
            $chars.Add($all[(Get-UnbiasedRandomIndex -Rng $rng -MaxExclusive $all.Length)])
        }
        for ($i = $chars.Count - 1; $i -gt 0; $i--) {
            $swapIndex = Get-UnbiasedRandomIndex -Rng $rng -MaxExclusive ($i + 1)
            $temp = $chars[$i]
            $chars[$i] = $chars[$swapIndex]
            $chars[$swapIndex] = $temp
        }
        return -join $chars.ToArray()
    } finally {
        $rng.Dispose()
    }
}

function New-RandomWatchtowerApiToken {
    param([int]$ByteLength = 32)
    if ($ByteLength -lt 16) {
        throw 'Watchtower API 토큰 길이는 16바이트 이상이어야 합니다.'
    }
    $buffer = New-Object byte[] $ByteLength
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($buffer)
        return ([BitConverter]::ToString($buffer)).Replace('-', '').ToLowerInvariant()
    } finally {
        $rng.Dispose()
    }
}

function Test-WatchtowerApiTokenPlaceholder {
    param([AllowNull()][AllowEmptyString()][string]$Value = '')
    if ([string]::IsNullOrWhiteSpace($Value)) {
        return $true
    }
    $trimmed = $Value.Trim()
    $lower = $trimmed.ToLowerInvariant()
    if ($lower -in @('changeme', 'change_me', 'your-token')) {
        return $true
    }
    if ($trimmed.StartsWith('여기에_') -or $trimmed.StartsWith('생성한_')) {
        return $true
    }
    if ($trimmed -match '^<[^>]+>$') {
        return $true
    }
    return $false
}

function Resolve-DotEnvAssignedValue {
    param([AllowNull()][AllowEmptyString()][string]$RawAssigned = '')
    if ($null -eq $RawAssigned) {
        return ''
    }
    $trimmed = $RawAssigned.Trim()
    if ($trimmed.Length -ge 2 -and $trimmed.StartsWith('"') -and $trimmed.EndsWith('"')) {
        return $trimmed.Substring(1, $trimmed.Length - 2)
    }
    if ($trimmed.Length -ge 2 -and $trimmed.StartsWith("'") -and $trimmed.EndsWith("'")) {
        return $trimmed.Substring(1, $trimmed.Length - 2)
    }
    return ([regex]::Replace($trimmed, '\s+#.*$', '')).Trim()
}

function Read-WatchtowerApiTokenFromEnvFile {
    param([string]$TargetInstallDir)
    $envPath = Join-Path $TargetInstallDir '.env'
    if (-not (Test-Path -LiteralPath $envPath)) {
        return ''
    }
    try {
        $rawText = [System.IO.File]::ReadAllText($envPath, [System.Text.Encoding]::UTF8)
        $cleanText = $rawText.TrimStart([char]0xFEFF)
        $lines = @($cleanText -split '\r?\n')
        $foundValue = ''
        foreach ($line in $lines) {
            if ($line -match '^\s*(?:export\s+)?WATCHTOWER_API_TOKEN\s*=\s*(.*)$') {
                $foundValue = Resolve-DotEnvAssignedValue -RawAssigned $Matches[1]
            }
        }
        if (Test-WatchtowerApiTokenPlaceholder -Value $foundValue) {
            return ''
        }
        return $foundValue
    } catch {
        return ''
    }
}

function Ensure-WatchtowerApiTokenEnv {
    param([string]$TargetInstallDir)
    $envPath = Join-Path $TargetInstallDir '.env'
    $envTmpPath = Join-Path $TargetInstallDir '.env.tmp'
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

    if (-not (Test-Path -LiteralPath $envPath)) {
        $generatedToken = New-RandomWatchtowerApiToken
        [System.IO.File]::WriteAllText($envTmpPath, ("WATCHTOWER_API_TOKEN={0}`n" -f $generatedToken), $utf8NoBom)
        Move-Item -LiteralPath $envTmpPath -Destination $envPath -Force
        return @{ Created = $true; Preserved = $false }
    }

    $rawBytes = [System.IO.File]::ReadAllBytes($envPath)
    $hasBom = ($rawBytes.Length -ge 3 -and $rawBytes[0] -eq 0xEF -and $rawBytes[1] -eq 0xBB -and $rawBytes[2] -eq 0xBF)
    $rawText = [System.Text.Encoding]::UTF8.GetString($rawBytes)
    $cleanText = $rawText.TrimStart([char]0xFEFF)
    $newline = if ($cleanText.Contains("`r`n")) { "`r`n" } else { "`n" }

    $splitLines = @($cleanText -split '\r?\n')
    $endIdx = $splitLines.Count - 1
    while ($endIdx -ge 0 -and $splitLines[$endIdx] -eq '') {
        $endIdx--
    }
    $contentLines = New-Object System.Collections.Generic.List[string]
    for ($i = 0; $i -le $endIdx; $i++) {
        $contentLines.Add($splitLines[$i])
    }

    $lastTokenIdx = -1
    $lastTokenVal = ''
    for ($i = 0; $i -lt $contentLines.Count; $i++) {
        if ($contentLines[$i] -match '^\s*(?:export\s+)?WATCHTOWER_API_TOKEN\s*=\s*(.*)$') {
            $lastTokenIdx = $i
            $lastTokenVal = Resolve-DotEnvAssignedValue -RawAssigned $Matches[1]
        }
    }

    if ($lastTokenIdx -ge 0 -and (-not (Test-WatchtowerApiTokenPlaceholder -Value $lastTokenVal))) {
        if ($hasBom) {
            [System.IO.File]::WriteAllText($envTmpPath, $cleanText, $utf8NoBom)
            Move-Item -LiteralPath $envTmpPath -Destination $envPath -Force
        }
        return @{ Created = $false; Preserved = $true }
    }

    $generatedToken = New-RandomWatchtowerApiToken
    $updatedLines = New-Object System.Collections.Generic.List[string]
    for ($i = 0; $i -lt $contentLines.Count; $i++) {
        if ($i -eq $lastTokenIdx) {
            $updatedLines.Add(("WATCHTOWER_API_TOKEN={0}" -f $generatedToken))
        } else {
            $updatedLines.Add($contentLines[$i])
        }
    }
    if ($lastTokenIdx -lt 0) {
        $updatedLines.Add(("WATCHTOWER_API_TOKEN={0}" -f $generatedToken))
    }

    $nextContent = ($updatedLines.ToArray() -join $newline) + $newline
    [System.IO.File]::WriteAllText($envTmpPath, $nextContent, $utf8NoBom)
    Move-Item -LiteralPath $envTmpPath -Destination $envPath -Force
    return @{ Created = $false; Preserved = $false }
}

function Hide-SensitiveOutputSecrets {
    param(
        [AllowNull()][AllowEmptyString()][string]$Text = '',
        [string]$TargetInstallDir = '',
        [AllowNull()][AllowEmptyString()][string]$ExtraSecret = ''
    )
    if ([string]::IsNullOrEmpty($Text)) {
        return ''
    }
    $sanitized = $Text
    if (-not [string]::IsNullOrWhiteSpace($TargetInstallDir)) {
        $savedToken = Read-WatchtowerApiTokenFromEnvFile -TargetInstallDir $TargetInstallDir
        if (-not [string]::IsNullOrEmpty($savedToken)) {
            $sanitized = $sanitized.Replace($savedToken, '[REDACTED]')
        }
    }
    if (-not [string]::IsNullOrEmpty($ExtraSecret)) {
        $sanitized = $sanitized.Replace($ExtraSecret, '[REDACTED]')
    }
    return $sanitized
}

function Test-ComposeBytesValid {
    param([byte[]]$Bytes)
    if ($null -eq $Bytes -or $Bytes.Length -lt 200) {
        return $false
    }
    $text = [System.Text.Encoding]::UTF8.GetString($Bytes)
    return (
        $text.Contains('services:') -and
        $text.Contains('ghcr.io/ssams32/mentalhealt:latest') -and
        $text.Contains('watchtower:')
    )
}

function Test-ExistingComposePreservable {
    param([byte[]]$Bytes)
    if ($null -eq $Bytes -or $Bytes.Length -lt 40) {
        return $false
    }
    $text = [System.Text.Encoding]::UTF8.GetString($Bytes)
    return (
        $text.Contains('services:') -and
        $text.Contains('referral:')
    )
}

function Test-ByteArraysEqual {
    param(
        [byte[]]$Left,
        [byte[]]$Right
    )
    if ($null -eq $Left -or $null -eq $Right) {
        return $false
    }
    if ($Left.Length -ne $Right.Length) {
        return $false
    }
    for ($idx = 0; $idx -lt $Left.Length; $idx++) {
        if ($Left[$idx] -ne $Right[$idx]) {
            return $false
        }
    }
    return $true
}

function Test-DockerInstallerAuthenticode {
    param([string]$InstallerPath)
    if ([string]::IsNullOrWhiteSpace($InstallerPath) -or (-not (Test-Path -LiteralPath $InstallerPath))) {
        return $false
    }
    $fileItem = Get-Item -LiteralPath $InstallerPath -ErrorAction SilentlyContinue
    if ($null -eq $fileItem -or $fileItem.Length -le 0) {
        return $false
    }
    $sigCmd = Get-Command Get-AuthenticodeSignature -ErrorAction SilentlyContinue
    if ($null -eq $sigCmd) {
        return $false
    }
    try {
        $sig = Get-AuthenticodeSignature -FilePath $InstallerPath -ErrorAction Stop
        if ($null -eq $sig -or ([string]$sig.Status) -ne 'Valid' -or $null -eq $sig.SignerCertificate) {
            return $false
        }
        $subject = [string]$sig.SignerCertificate.Subject
        return ($subject -match 'Docker\s+Inc')
    } catch {
        return $false
    }
}

function Test-TcpPortBoundBySocket {
    param([int]$Port)
    $ipv4Targets = New-Object System.Collections.Generic.List[System.Net.IPAddress]
    $seenAddrs = New-Object System.Collections.Generic.HashSet[string]([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($baseAddr in @([System.Net.IPAddress]::Any, [System.Net.IPAddress]::Loopback)) {
        if ($seenAddrs.Add($baseAddr.ToString())) {
            $ipv4Targets.Add($baseAddr)
        }
    }
    try {
        $nics = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
        foreach ($nic in $nics) {
            if ($nic.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) {
                continue
            }
            $ipProps = $nic.GetIPProperties()
            foreach ($uni in $ipProps.UnicastAddresses) {
                if ($uni.Address.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork) {
                    $addrStr = $uni.Address.ToString()
                    if ((-not $addrStr.StartsWith('169.254.')) -and $seenAddrs.Add($addrStr)) {
                        $ipv4Targets.Add($uni.Address)
                    }
                }
            }
        }
    } catch {}

    foreach ($bindAddr in $ipv4Targets) {
        $probeListener = $null
        try {
            $probeListener = New-Object System.Net.Sockets.TcpListener($bindAddr, $Port)
            try { $probeListener.Server.ExclusiveAddressUse = $true } catch {}
            $probeListener.Start()
            $probeListener.Stop()
        } catch {
            return $true
        } finally {
            if ($null -ne $probeListener) {
                try { $probeListener.Stop() } catch {}
            }
        }
    }

    foreach ($v6Addr in @([System.Net.IPAddress]::IPv6Any, [System.Net.IPAddress]::IPv6Loopback)) {
        $v6Listener = $null
        try {
            $v6Listener = New-Object System.Net.Sockets.TcpListener($v6Addr, $Port)
            try { $v6Listener.Server.ExclusiveAddressUse = $true } catch {}
            $v6Listener.Start()
            $v6Listener.Stop()
        } catch {
            $sockEx = $_.Exception
            while ($null -ne $sockEx -and (-not ($sockEx -is [System.Net.Sockets.SocketException]))) {
                $sockEx = $sockEx.InnerException
            }
            if ($null -ne $sockEx -and ($sockEx.SocketErrorCode -in @(
                [System.Net.Sockets.SocketError]::AddressFamilyNotSupported,
                [System.Net.Sockets.SocketError]::AddressNotAvailable,
                [System.Net.Sockets.SocketError]::ProtocolNotSupported
            ))) {
                continue
            }
            return $true
        } finally {
            if ($null -ne $v6Listener) {
                try { $v6Listener.Stop() } catch {}
            }
        }
    }
    return $false
}

function Test-ExistingUserAccounts {
    param([string]$TargetInstallDir)
    $usersFile = Join-Path (Join-Path $TargetInstallDir 'data') 'Users.json'
    if (-not (Test-Path -LiteralPath $usersFile)) {
        return $false
    }
    try {
        $rawJson = Get-Content -LiteralPath $usersFile -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($rawJson)) {
            return $false
        }
        $parsed = $rawJson | ConvertFrom-Json
        $items = @($parsed | Where-Object { $null -ne $_ })
        return ($items.Count -gt 0)
    } catch {
        return $false
    }
}

function Classify-DockerFailure {
    param([string]$OutputText)
    if ([string]::IsNullOrWhiteSpace($OutputText)) {
        return 'unknown'
    }
    $lower = $OutputText.ToLowerInvariant()
    if (
        $lower.Contains('no space left on device') -or
        $lower.Contains('not enough space on the disk') -or
        $lower.Contains('insufficient disk space') -or
        $lower.Contains('디스크 공간이 부족')
    ) {
        return 'disk'
    }
    if (
        $lower.Contains('port is already allocated') -or
        $lower.Contains('address already in use') -or
        $lower.Contains('bind: an attempt was made to access a socket') -or
        $lower.Contains('ports are not available')
    ) {
        return 'port'
    }
    if (
        $lower.Contains('cannot connect to the docker daemon') -or
        $lower.Contains('error during connect') -or
        $lower.Contains('dockerDesktopLinuxEngine'.ToLowerInvariant()) -or
        $lower.Contains('pipe/docker_engine')
    ) {
        return 'daemon'
    }
    return 'network'
}

function New-WindowsSystemAdapter {
    return @{
        IsAdmin = {
            if ($env:OS -ne 'Windows_NT') {
                return $false
            }
            $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
            $principal = New-Object Security.Principal.WindowsPrincipal($identity)
            return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        }
        EnsureDirectory = {
            param([string]$DirPath)
            if (-not (Test-Path -LiteralPath $DirPath)) {
                [void](New-Item -ItemType Directory -Path $DirPath -Force)
            }
        }
        CopySelfToInstallDir = {
            param([string]$SourceScriptDir, [string]$TargetInstallDir)
            if ([string]::IsNullOrWhiteSpace($SourceScriptDir)) {
                return
            }
            $resolvedSource = [System.IO.Path]::GetFullPath($SourceScriptDir).TrimEnd('\', '/')
            $resolvedTarget = [System.IO.Path]::GetFullPath($TargetInstallDir).TrimEnd('\', '/')
            if ($resolvedSource -ieq $resolvedTarget) {
                return
            }
            foreach ($fileName in @('install-windows.bat', 'install-windows.ps1')) {
                $srcFile = Join-Path $SourceScriptDir $fileName
                if (Test-Path -LiteralPath $srcFile) {
                    Copy-Item -LiteralPath $srcFile -Destination (Join-Path $TargetInstallDir $fileName) -Force
                }
            }
        }
        GetFreeDiskGb = {
            param([string]$TargetPath)
            $root = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($TargetPath))
            $driveInfo = New-Object System.IO.DriveInfo($root)
            return [Math]::Round(($driveInfo.AvailableFreeSpace / 1GB), 2)
        }
        FindDocker = {
            $binDirs = @(
                (Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin')
            )
            if (-not [string]::IsNullOrWhiteSpace($env:LocalAppData)) {
                $binDirs += (Join-Path $env:LocalAppData 'Programs\Docker\Docker\resources\bin')
            }
            foreach ($dockerBinDir in $binDirs) {
                if ((Test-Path -LiteralPath $dockerBinDir) -and (-not (($env:PATH -split ';') -contains $dockerBinDir))) {
                    $env:PATH = "$env:PATH;$dockerBinDir"
                }
            }
            $cliCmd = Get-Command docker -ErrorAction SilentlyContinue
            $cliPath = if ($null -ne $cliCmd) { $cliCmd.Source } else { '' }
            if ([string]::IsNullOrWhiteSpace($cliPath)) {
                foreach ($dockerBinDir in $binDirs) {
                    $candidateCli = Join-Path $dockerBinDir 'docker.exe'
                    if (Test-Path -LiteralPath $candidateCli) {
                        $cliPath = $candidateCli
                        break
                    }
                }
            }
            $desktopCandidates = @(
                (Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe')
            )
            if (-not [string]::IsNullOrWhiteSpace($env:LocalAppData)) {
                $desktopCandidates += (Join-Path $env:LocalAppData 'Programs\Docker\Docker\Docker Desktop.exe')
            }
            $desktopPath = ''
            foreach ($candidate in $desktopCandidates) {
                if (Test-Path -LiteralPath $candidate) {
                    $desktopPath = $candidate
                    break
                }
            }
            return @{
                Installed        = (-not [string]::IsNullOrWhiteSpace($cliPath)) -or (-not [string]::IsNullOrWhiteSpace($desktopPath))
                DockerCli        = if (-not [string]::IsNullOrWhiteSpace($cliPath)) { $cliPath } else { 'docker' }
                DockerDesktopExe = $desktopPath
            }
        }
        RegisterRebootResume = {
            param([string]$TargetInstallDir)
            $targetPs1 = Join-Path $TargetInstallDir 'install-windows.ps1'
            $resumeHelperPath = Join-Path $TargetInstallDir 'resume-after-reboot.ps1'
            $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
            $singleQuotedPsExe = $psExe.Replace("'", "''")
            $singleQuotedPs1 = $targetPs1.Replace("'", "''")
            $singleQuotedDir = $TargetInstallDir.Replace("'", "''")
            $helperLines = @(
                "Write-Host '재부팅 전 의뢰대장 설치를 이어서 시작합니다. 허용 창이 뜨면 [예]를 눌러주세요.' -ForegroundColor Cyan",
                "`$argStr = '-NoProfile -ExecutionPolicy Bypass -File `"' + '$singleQuotedPs1' + '`" -InstallDir `"' + '$singleQuotedDir' + '`" -Resumed'",
                "Start-Process -FilePath '$singleQuotedPsExe' -Verb RunAs -ArgumentList `$argStr"
            ) -join "`r`n"
            [System.IO.File]::WriteAllText($resumeHelperPath, ($helperLines + "`r`n"), (New-Object System.Text.UTF8Encoding($true)))

            $runOnceKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
            if (-not (Test-Path -LiteralPath $runOnceKey)) {
                [void](New-Item -Path $runOnceKey -Force)
            }
            $runOnceCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$resumeHelperPath`""
            Set-ItemProperty -Path $runOnceKey -Name 'MentalHealthReferralInstaller' -Value $runOnceCmd
        }
        ClearRebootResume = {
            param([string]$TargetInstallDir = 'C:\referral-system')
            $runOnceKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
            if (Test-Path -LiteralPath $runOnceKey) {
                Remove-ItemProperty -Path $runOnceKey -Name 'MentalHealthReferralInstaller' -ErrorAction SilentlyContinue
            }
            $resumeHelperPath = Join-Path $TargetInstallDir 'resume-after-reboot.ps1'
            if (Test-Path -LiteralPath $resumeHelperPath) {
                Remove-Item -LiteralPath $resumeHelperPath -Force -ErrorAction SilentlyContinue
            }
        }
        DownloadDockerInstaller = {
            param([string]$Url, [string]$DestinationPath)
            $tmpPath = "$DestinationPath.tmp"
            if (Test-Path -LiteralPath $tmpPath) {
                Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
            }
            Invoke-WebRequest -Uri $Url -OutFile $tmpPath -UseBasicParsing
            if (-not (Test-DockerInstallerAuthenticode -InstallerPath $tmpPath)) {
                Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
                throw '내려받은 Docker Desktop 설치 파일의 전자서명(Docker Inc.) 검증에 실패했습니다.'
            }
            Move-Item -LiteralPath $tmpPath -Destination $DestinationPath -Force
        }
        VerifyDockerInstaller = {
            param([string]$InstallerPath)
            return (Test-DockerInstallerAuthenticode -InstallerPath $InstallerPath)
        }
        LaunchDockerInstaller = {
            param([string]$InstallerPath)
            if (-not (Test-DockerInstallerAuthenticode -InstallerPath $InstallerPath)) {
                if (Test-Path -LiteralPath $InstallerPath) {
                    Remove-Item -LiteralPath $InstallerPath -Force -ErrorAction SilentlyContinue
                }
                throw 'Docker Desktop 설치 파일의 전자서명(Docker Inc.)이 유효하지 않아 실행을 차단했습니다.'
            }
            $proc = Start-Process -FilePath $InstallerPath -PassThru -Wait
            return @{ ExitCode = if ($null -ne $proc) { [int]$proc.ExitCode } else { 0 } }
        }
        OpenUrl = {
            param([string]$Url)
            [void](Start-Process $Url)
        }
        StartDockerDesktop = {
            param([string]$DockerDesktopExe)
            $running = Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue
            if ($null -eq $running -and (-not [string]::IsNullOrWhiteSpace($DockerDesktopExe)) -and (Test-Path -LiteralPath $DockerDesktopExe)) {
                [void](Start-Process -FilePath $DockerDesktopExe)
            }
        }
        GetDockerEngineState = {
            param([string]$DockerCli)
            $res = Invoke-NativeCommand -FilePath $DockerCli -Arguments @('info', '--format', '{{.OSType}}')
            if ($res.ExitCode -eq 0) {
                return @{
                    Ready     = $true
                    OSType    = $res.Output.Trim()
                    RawOutput = $res.Output
                }
            }
            return @{
                Ready     = $false
                OSType    = ''
                RawOutput = $res.Output
            }
        }
        ConfigureAutoStartAndFirewall = {
            param([string]$DockerDesktopExe, [int]$Port)
            try {
                if ((-not [string]::IsNullOrWhiteSpace($DockerDesktopExe)) -and (Test-Path -LiteralPath $DockerDesktopExe)) {
                    $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
                    if (-not (Test-Path -LiteralPath $runKey)) {
                        [void](New-Item -Path $runKey -Force)
                    }
                    Set-ItemProperty -Path $runKey -Name 'Docker Desktop' -Value "`"$DockerDesktopExe`""
                }
            } catch {}

            try {
                $ruleName = ("MentalHealthReferral-TCP-{0}" -f $Port)
                $displayName = ("의뢰대장 내부망 접속 (TCP {0})" -f $Port)
                $existingRule = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
                if ($null -eq $existingRule) {
                    [void](New-NetFirewallRule `
                        -Name $ruleName `
                        -DisplayName $displayName `
                        -Direction Inbound `
                        -Action Allow `
                        -Protocol TCP `
                        -LocalPort $Port `
                        -RemoteAddress LocalSubnet `
                        -Profile @('Domain', 'Private'))
                } else {
                    $setFwCmd = Get-Command Set-NetFirewallRule -ErrorAction SilentlyContinue
                    if ($null -ne $setFwCmd) {
                        [void](Set-NetFirewallRule `
                            -Name $ruleName `
                            -RemoteAddress LocalSubnet `
                            -Profile @('Domain', 'Private') `
                            -ErrorAction SilentlyContinue)
                    }
                }
            } catch {}
        }
        IsReferralContainerRunning = {
            param([string]$DockerCli)
            $res = Invoke-NativeCommand -FilePath $DockerCli -Arguments @('ps', '--filter', 'name=^/referral-system$', '--format', '{{.Names}}')
            if ($res.ExitCode -ne 0) {
                return $false
            }
            $names = @($res.Output -split '\r?\n' | ForEach-Object { $_.Trim() } | Where-Object { $_ -eq 'referral-system' })
            return ($names.Count -gt 0)
        }
        GetReferralContainerPort = {
            param([string]$DockerCli)
            $res = Invoke-NativeCommand -FilePath $DockerCli -Arguments @('port', 'referral-system', '3001/tcp')
            if ($res.ExitCode -eq 0 -and (-not [string]::IsNullOrWhiteSpace($res.Output))) {
                $match = [regex]::Match($res.Output, ':(\d+)\s*$', [System.Text.RegularExpressions.RegexOptions]::Multiline)
                if ($match.Success) {
                    return [int]$match.Groups[1].Value
                }
            }
            return 0
        }
        TestPortInUse = {
            param([int]$Port)
            try {
                $netCmd = Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue
                if ($null -ne $netCmd) {
                    $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
                    if ($listeners.Count -gt 0) {
                        $ownerPid = [int]$listeners[0].OwningProcess
                        $procName = ''
                        try {
                            $proc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
                            if ($null -ne $proc) {
                                $procName = $proc.ProcessName
                            }
                        } catch {}
                        return @{
                            InUse       = $true
                            ProcessName = $procName
                            ProcessId   = $ownerPid
                        }
                    }
                    return @{ InUse = $false; ProcessName = ''; ProcessId = 0 }
                }
            } catch {}

            if (Test-TcpPortBoundBySocket -Port $Port) {
                return @{ InUse = $true; ProcessName = ''; ProcessId = 0 }
            }
            return @{ InUse = $false; ProcessName = ''; ProcessId = 0 }
        }
        DownloadComposeBytes = {
            param([string]$Url)
            $tempDownload = [System.IO.Path]::GetTempFileName()
            try {
                Invoke-WebRequest -Uri $Url -OutFile $tempDownload -UseBasicParsing
                return [System.IO.File]::ReadAllBytes($tempDownload)
            } finally {
                if (Test-Path -LiteralPath $tempDownload) {
                    Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
                }
            }
        }
        InvokeComposePull = {
            param([string]$DockerCli, [string]$ComposePath)
            $composeDir = Split-Path -Parent $ComposePath
            $envFilePath = if (-not [string]::IsNullOrWhiteSpace($composeDir)) { Join-Path $composeDir '.env' } else { '' }
            $argsList = New-Object System.Collections.Generic.List[string]
            $argsList.Add('compose')
            if ((-not [string]::IsNullOrWhiteSpace($envFilePath)) -and (Test-Path -LiteralPath $envFilePath)) {
                $argsList.Add('--env-file')
                $argsList.Add($envFilePath)
            }
            $argsList.Add('-f')
            $argsList.Add($ComposePath)
            $argsList.Add('pull')
            return (Invoke-NativeCommand -FilePath $DockerCli -Arguments $argsList.ToArray())
        }
        InvokeComposeUp = {
            param([string]$DockerCli, [string[]]$ComposeFiles, [string]$AdminInitPassword)
            $primaryCompose = if ($null -ne $ComposeFiles -and $ComposeFiles.Count -gt 0) { $ComposeFiles[0] } else { '' }
            $composeDir = if (-not [string]::IsNullOrWhiteSpace($primaryCompose)) { Split-Path -Parent $primaryCompose } else { '' }
            $envFilePath = if (-not [string]::IsNullOrWhiteSpace($composeDir)) { Join-Path $composeDir '.env' } else { '' }
            $argsList = New-Object System.Collections.Generic.List[string]
            $argsList.Add('compose')
            if ((-not [string]::IsNullOrWhiteSpace($envFilePath)) -and (Test-Path -LiteralPath $envFilePath)) {
                $argsList.Add('--env-file')
                $argsList.Add($envFilePath)
            }
            foreach ($file in $ComposeFiles) {
                $argsList.Add('-f')
                $argsList.Add($file)
            }
            $argsList.Add('up')
            $argsList.Add('-d')

            $hadPrev = Test-Path Env:\ADMIN_INIT_PASSWORD
            $prevValue = if ($hadPrev) { $env:ADMIN_INIT_PASSWORD } else { $null }
            try {
                if (-not [string]::IsNullOrEmpty($AdminInitPassword)) {
                    $env:ADMIN_INIT_PASSWORD = $AdminInitPassword
                }
                return (Invoke-NativeCommand -FilePath $DockerCli -Arguments $argsList.ToArray())
            } finally {
                if ($hadPrev) {
                    $env:ADMIN_INIT_PASSWORD = $prevValue
                } else {
                    Remove-Item Env:\ADMIN_INIT_PASSWORD -ErrorAction SilentlyContinue
                }
            }
        }
        WaitHttpReady = {
            param([string]$HealthUrl, [int]$TimeoutSeconds)
            $elapsed = 0
            while ($elapsed -lt $TimeoutSeconds) {
                try {
                    $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 4
                    if ($null -ne $resp -and [int]$resp.StatusCode -eq 200) {
                        return $true
                    }
                } catch {}
                Start-Sleep -Seconds 2
                $elapsed += 2
            }
            return $false
        }
        GetLocalLanIp = {
            try {
                $ipCmd = Get-Command Get-NetIPAddress -ErrorAction SilentlyContinue
                if ($null -ne $ipCmd) {
                    $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
                        $_.IPAddress -notlike '127.*' -and
                        $_.IPAddress -notlike '169.254.*' -and
                        $_.InterfaceAlias -notmatch 'WSL|vEthernet|Docker|Loopback'
                    })
                    if ($ips.Count -gt 0) {
                        return $ips[0].IPAddress
                    }
                }
            } catch {}
            return ''
        }
        SleepSeconds = {
            param([int]$Seconds)
            Start-Sleep -Seconds $Seconds
        }
        ReadLine = {
            param([string]$PromptText)
            return (Read-Host $PromptText)
        }
    }
}

function Invoke-ReferralWindowsInstall {
    param(
        [Parameter(Mandatory = $true)][hashtable]$System,
        [string]$TargetInstallDir = 'C:\referral-system',
        [string]$SourceScriptDir = $script:InstallerScriptDir,
        [bool]$IsResumed = $false,
        [bool]$SkipPause = $false
    )

    $totalSteps = 7
    Set-SelectedAppPort -Port $script:DefaultAppPort
    $hasResumeMarker = Test-Path -LiteralPath (Join-Path $TargetInstallDir 'resume-after-reboot.ps1')
    $resumedSavedPort = if ($IsResumed -or $hasResumeMarker) { Read-SavedAppPort -TargetInstallDir $TargetInstallDir } else { $null }
    $preselectedPort = $null
    if ($null -ne $resumedSavedPort) {
        Set-SelectedAppPort -Port ([int]$resumedSavedPort)
    }
    Write-Host ''
    Write-Host '================================================================' -ForegroundColor White
    Write-Host '  의뢰대장 Windows 원클릭 설치 도우미' -ForegroundColor White
    Write-Host '================================================================' -ForegroundColor White
    if ($IsResumed) {
        Write-Host '재부팅 전 진행하던 의뢰대장 설치를 이어서 진행합니다.' -ForegroundColor Yellow
    } else {
        Write-Host '안내에 따라 순서대로 자동으로 설치를 진행합니다.' -ForegroundColor Gray
    }

    Write-StepHeader -StepNumber 1 -TotalSteps $totalSteps -Title '관리자 권한 확인'
    $isAdmin = [bool](& $System.IsAdmin)
    if (-not $isAdmin) {
        Write-FailureGuide `
            -Title '관리자 권한으로 다시 실행해 주세요.' `
            -Cause '파일을 그냥 더블클릭해서 설치에 필요한 관리자 권한이 없습니다.' `
            -NextActions @(
                '지금 열려 있는 이 창을 닫습니다.',
                "설치 폴더의 'install-windows' (또는 'install-windows.bat') 파일 위에서 마우스 오른쪽 버튼을 클릭합니다.",
                "메뉴에서 '관리자 권한으로 실행'을 클릭합니다.",
                "'이 앱이 장치를 변경하도록 허용하시겠어요?' 창이 뜨면 '예'를 클릭합니다."
            )
        Write-Host "이렇게 보이면 된 겁니다: 다시 열린 창에서 '[1/7 완료] 관리자 권한으로 실행되었습니다.'라는 초록색 글자가 나옵니다." -ForegroundColor Yellow
        Wait-BeforeExit -System $System -SkipPause $SkipPause
        return 10
    }
    Write-StepConfirmed '[1/7 완료] 관리자 권한으로 실행되었습니다.'

    Write-StepHeader -StepNumber 2 -TotalSteps $totalSteps -Title '설치 폴더 및 디스크 남은 용량 확인'
    & $System.EnsureDirectory $TargetInstallDir
    & $System.CopySelfToInstallDir $SourceScriptDir $TargetInstallDir

    $dockerState = & $System.FindDocker
    $requiredDiskGb = if ($dockerState.Installed) { $script:MinDiskGbWithDocker } else { $script:MinDiskGbWithoutDocker }
    $freeDiskGb = [double](& $System.GetFreeDiskGb $TargetInstallDir)
    if ($freeDiskGb -lt $requiredDiskGb) {
        Write-FailureGuide `
            -Title '컴퓨터 저장 공간(디스크 용량)이 부족합니다.' `
            -Cause ("현재 설치 드라이브의 남은 용량이 {0}GB입니다. 원활한 설치를 위해 최소 {1}GB 이상 비어 있어야 합니다." -f $freeDiskGb, $requiredDiskGb) `
            -NextActions @(
                '바탕화면의 [휴지통]을 마우스 오른쪽 클릭하여 [휴지통 비우기]를 실행합니다.',
                '[다운로드] 폴더나 바탕화면에서 쓰지 않는 큰 파일·동영상을 정리해 용량을 확보합니다.',
                ("남은 공간이 {0}GB 이상이 되면 'install-windows'를 다시 관리자 권한으로 실행합니다." -f $requiredDiskGb)
            )
        Wait-BeforeExit -System $System -SkipPause $SkipPause
        return 14
    }
    Write-StepConfirmed ("[2/7 완료] 설치 폴더({0}) 준비 완료, 남은 저장 공간({1}GB)도 충분합니다." -f $TargetInstallDir, $freeDiskGb)

    Write-StepHeader -StepNumber 3 -TotalSteps $totalSteps -Title 'Docker Desktop(기본 실행 프로그램) 설치 확인'
    if (-not $dockerState.Installed) {
        Write-Host ''
        Write-Host '[중요 안내 — 처음 한 번만 설치합니다]' -ForegroundColor Yellow
        Write-Host '의뢰대장을 돌리려면 무료 기본 프로그램인 Docker Desktop(약 600MB)이 먼저 깔려 있어야 합니다.' -ForegroundColor White
        Write-Host '  1) Windows 보조 기능(WSL2)이 함께 켜집니다.' -ForegroundColor White
        Write-Host '  2) 설치 마지막에 컴퓨터 재부팅(다시 시작)이 한 번 필요할 수 있습니다.' -ForegroundColor White
        Write-Host '  3) 지금 열려 있는 한글·엑셀 문서가 있다면 먼저 저장해 주세요.' -ForegroundColor Yellow
        Write-Host '  4) 재부팅된 뒤 윈도우에 로그인하면 의뢰대장 설치가 자동으로 이어서 진행됩니다.' -ForegroundColor Green
        Write-Host ''

        if ($null -eq $resumedSavedPort) {
            $preSelection = Select-AvailableAppPort -System $System
            if ($preSelection.Found) {
                $preselectedPort = [int]$preSelection.Port
                Set-SelectedAppPort -Port $preselectedPort
                Save-SelectedAppPort -TargetInstallDir $TargetInstallDir -Port $preselectedPort
            }
        }
        & $System.RegisterRebootResume $TargetInstallDir

        $choice = (& $System.ReadLine '지금 공식 Docker Desktop 설치 파일을 자동으로 내려받아 실행할까요? (그냥 Enter = 자동 설치 / B 입력 후 Enter = 공식 홈페이지 직접 열기)')
        $installerExePath = Join-Path $TargetInstallDir 'DockerDesktopInstaller.exe'
        $downloaded = $false

        if ([string]::IsNullOrWhiteSpace($choice) -or $choice.Trim().ToUpperInvariant() -ne 'B') {
            Write-Host 'Docker 공식 서버에서 설치 파일을 내려받는 중입니다 (약 600MB, 1~5분 소요)...' -ForegroundColor Cyan
            try {
                & $System.DownloadDockerInstaller $script:DockerDesktopInstallerUrl $installerExePath
                if ($System.ContainsKey('VerifyDockerInstaller')) {
                    if (-not [bool](& $System.VerifyDockerInstaller $installerExePath)) {
                        if (Test-Path -LiteralPath $installerExePath) {
                            Remove-Item -LiteralPath $installerExePath -Force -ErrorAction SilentlyContinue
                        }
                        throw 'Docker Desktop 전자서명 검증 실패'
                    }
                }
                $downloaded = $true
            } catch {
                if (Test-Path -LiteralPath $installerExePath) {
                    Remove-Item -LiteralPath $installerExePath -Force -ErrorAction SilentlyContinue
                }
                Write-Host '자동 내려받기 또는 전자서명 검증이 막혀 공식 다운로드 홈페이지를 인터넷 창으로 열어 드립니다.' -ForegroundColor Yellow
            }
        }

        if ($downloaded) {
            Write-Host ''
            Write-Host 'Docker Desktop 설치 창을 엽니다. 아래 순서대로 눌러 주세요:' -ForegroundColor Cyan
            Write-Host "  1. 설치 창에서 기본 체크('Use WSL 2 instead of Hyper-V')를 그대로 두고 [OK] 버튼을 누릅니다." -ForegroundColor White
            Write-Host "  2. 몇 분 뒤 'Close and restart'(닫고 다시 시작) 버튼이 나오면 누릅니다 -> 재부팅 후 자동으로 이어서 설치됩니다." -ForegroundColor White
            Write-Host "  3. 재부팅 없이 'Close'(닫기) 버튼만 나오면 닫기를 누르세요 -> 바로 다음 단계로 이어집니다." -ForegroundColor White
            Write-StepConfirmed 'Docker Desktop 설치 창이 화면에 나타나고 파일 압축 해제가 시작됩니다.'
            [void](& $System.LaunchDockerInstaller $installerExePath)

            $dockerState = & $System.FindDocker
            if (-not $dockerState.Installed) {
                Write-Host ''
                Write-Host 'Docker Desktop 설치 마무리 또는 컴퓨터 재부팅이 필요합니다.' -ForegroundColor Yellow
                Write-Host "컴퓨터를 재부팅하면 로그인 후 설치가 자동으로 이어집니다. (자동으로 안 열리면 'install-windows'를 다시 관리자 권한으로 실행하세요.)" -ForegroundColor White
                Wait-BeforeExit -System $System -SkipPause $SkipPause
                return 20
            }
        } else {
            & $System.OpenUrl $script:DockerDesktopDownloadPageUrl
            Write-Host ''
            Write-Host '인터넷 창에 열린 Docker 공식 홈페이지에서 아래 순서대로 진행해 주세요:' -ForegroundColor Cyan
            Write-Host "  1. 파란색 [Download Docker Desktop] -> [Download for Windows - AMD64]를 클릭해 내려받습니다." -ForegroundColor White
            Write-Host "  2. 내려받은 'Docker Desktop Installer.exe'를 실행하고 [OK]를 누릅니다." -ForegroundColor White
            Write-Host "  3. 설치가 끝나고 재부팅('Close and restart')하면 로그인 후 의뢰대장 설치가 자동으로 이어서 실행됩니다." -ForegroundColor White
            Write-Host "  4. 재부팅 없이 설치가 끝났다면 'install-windows'를 다시 관리자 권한으로 실행해 주세요." -ForegroundColor White
            Write-StepConfirmed "인터넷 창에 Docker 공식 페이지(docker.com)가 열리고 'Download Docker Desktop' 버튼이 보입니다."
            Wait-BeforeExit -System $System -SkipPause $SkipPause
            return 20
        }
    }
    Write-StepConfirmed '[3/7 완료] Docker Desktop이 설치되어 있습니다.'

    Write-StepHeader -StepNumber 4 -TotalSteps $totalSteps -Title 'Docker 켜기 및 준비 대기 (시계 옆 고래 아이콘)'
    $engineState = & $System.GetDockerEngineState $dockerState.DockerCli
    if (-not $engineState.Ready) {
        & $System.StartDockerDesktop $dockerState.DockerDesktopExe
        Write-Host 'Docker Desktop을 켜는 중입니다. 완전히 준비될 때까지 기다립니다 (보통 1~2분 소요)...' -ForegroundColor Cyan
        Write-Host '  * 처음 설치하셨다면 Docker 창이 뜨면서 파란색 [Accept](약관 동의) 버튼이 보일 수 있습니다.' -ForegroundColor Yellow
        Write-Host '    보이면 [Accept]를 누르고, 로그인 화면이 나오면 로그인하지 말고 [Continue without signing in] 또는 [Skip]을 누르세요.' -ForegroundColor Yellow

        $waited = 0
        while ($waited -lt $script:DockerWaitTimeoutSeconds) {
            & $System.SleepSeconds $script:DockerPollIntervalSeconds
            $waited += $script:DockerPollIntervalSeconds
            $engineState = & $System.GetDockerEngineState $dockerState.DockerCli
            if ($engineState.Ready) {
                break
            }
            Write-Host ("  ... Docker 준비 대기 중 ({0}초 / 최대 {1}초)" -f $waited, $script:DockerWaitTimeoutSeconds) -ForegroundColor Gray
        }
    }

    if (-not $engineState.Ready) {
        Write-FailureGuide `
            -Title 'Docker Desktop이 시간 안에 켜지지 않았습니다.' `
            -Cause 'Docker 프로그램이 아직 약관 동의 대기 중이거나, 윈도우 보조 기능(WSL2)·재부팅이 아직 끝나지 않았습니다.' `
            -NextActions @(
                '화면에 Docker 창이 열려 있다면 파란색 [Accept](동의) 버튼과 [Continue without signing in](로그인 건너뛰기)을 먼저 누릅니다.',
                'Docker 창에 "WSL 2 installation is incomplete"라는 안내가 보이면 컴퓨터를 한 번 재부팅하거나 안내 창의 링크를 눌러 업데이트합니다.',
                '오른쪽 아래 시계 옆(숨겨진 아이콘 ^)에 고래 모양 아이콘이 멈춰 서 있는지 확인한 뒤, install-windows를 다시 관리자 권한으로 실행합니다.'
            ) `
            -TechnicalDetail $engineState.RawOutput
        Wait-BeforeExit -System $System -SkipPause $SkipPause
        return 11
    }

    if ((-not [string]::IsNullOrWhiteSpace($engineState.OSType)) -and ($engineState.OSType.ToLowerInvariant() -ne 'linux')) {
        Write-FailureGuide `
            -Title 'Docker가 Linux 컨테이너 모드가 아닙니다.' `
            -Cause ("현재 Docker 모드가 '{0}'로 되어 있어 의뢰대장(Linux용)을 실행할 수 없습니다." -f $engineState.OSType) `
            -NextActions @(
                '화면 오른쪽 아래 시계 옆의 고래 모양(Docker) 아이콘을 마우스 오른쪽 버튼으로 클릭합니다.',
                "메뉴에서 'Switch to Linux containers...'를 클릭하고 전환이 끝날 때까지 1분 정도 기다립니다.",
                "다시 'install-windows'를 관리자 권한으로 실행합니다."
            )
        Wait-BeforeExit -System $System -SkipPause $SkipPause
        return 11
    }

    Write-StepConfirmed '[4/7 완료] Docker가 정상으로 켜졌습니다 (시계 옆 고래 아이콘 준비 완료).'

    Write-StepHeader -StepNumber 5 -TotalSteps $totalSteps -Title '접속 통로(포트) 확인 및 보급용 설정 파일 받아오기'
    $referralAlreadyRunning = [bool](& $System.IsReferralContainerRunning $dockerState.DockerCli)
    if ($referralAlreadyRunning) {
        $runningPort = 0
        if ($System.ContainsKey('GetReferralContainerPort')) {
            $runningPort = [int](& $System.GetReferralContainerPort $dockerState.DockerCli)
        }
        if ($runningPort -le 0) {
            $savedExistingPort = Read-SavedAppPort -TargetInstallDir $TargetInstallDir
            if ($null -ne $savedExistingPort) {
                $runningPort = [int]$savedExistingPort
            }
        }
        if ($runningPort -le 0) {
            $runningPort = $script:DefaultAppPort
        }
        Set-SelectedAppPort -Port $runningPort
        Save-SelectedAppPort -TargetInstallDir $TargetInstallDir -Port $runningPort
    } elseif ($null -ne $resumedSavedPort) {
        Set-SelectedAppPort -Port ([int]$resumedSavedPort)
        if ($script:AppPort -ne $script:DefaultAppPort) {
            Write-Host ("재부팅 전 선택한 {0}번 접속 통로를 그대로 사용합니다." -f $script:AppPort) -ForegroundColor Cyan
        }
    } elseif ($null -ne $preselectedPort) {
        Set-SelectedAppPort -Port ([int]$preselectedPort)
        if ($script:AppPort -ne $script:DefaultAppPort) {
            Write-Host ("3000번 통로를 다른 프로그램이 쓰고 있어 빈 통로인 {0}번으로 자동 변경했습니다." -f $script:AppPort) -ForegroundColor Yellow
        }
    } else {
        $portSelection = Select-AvailableAppPort -System $System
        if (-not $portSelection.Found) {
            $firstBusy = $portSelection.FirstConflict
            $ownerLabel = if (($null -ne $firstBusy) -and (-not [string]::IsNullOrWhiteSpace($firstBusy.ProcessName))) {
                ("다른 프로그램({0}, 번호 {1} 등)" -f $firstBusy.ProcessName, $firstBusy.ProcessId)
            } else {
                '다른 프로그램'
            }
            Write-FailureGuide `
                -Title ("{0}번부터 {1}번까지 접속 통로(포트)를 다른 프로그램이 모두 쓰고 있습니다." -f $script:DefaultAppPort, $script:MaxAppPort) `
                -Cause ("이 컴퓨터에서 {0}이(가) {1}~{2}번 통로를 모두 차지하고 있어 의뢰대장을 열 빈 통로가 없습니다." -f $ownerLabel, $script:DefaultAppPort, $script:MaxAppPort) `
                -NextActions @(
                    '이 컴퓨터에 켜 둔 다른 웹 서버나 개발용 프로그램이 있다면 먼저 종료합니다.',
                    '어떤 프로그램인지 모르겠다면 컴퓨터를 한 번 재부팅한 뒤 install-windows를 다시 관리자 권한으로 실행합니다.',
                    '재부팅 후에도 똑같은 안내가 나오면 화면 사진을 찍어 문의처로 보내주세요.'
                )
            Wait-BeforeExit -System $System -SkipPause $SkipPause
            return 12
        }
        Set-SelectedAppPort -Port ([int]$portSelection.Port)
        Save-SelectedAppPort -TargetInstallDir $TargetInstallDir -Port $script:AppPort
        if ($script:AppPort -ne $script:DefaultAppPort) {
            Write-Host ("3000번 통로를 다른 프로그램이 쓰고 있어 빈 통로인 {0}번으로 자동 변경했습니다." -f $script:AppPort) -ForegroundColor Yellow
        }
    }

    & $System.ConfigureAutoStartAndFirewall $dockerState.DockerDesktopExe $script:AppPort

    $composeDestPath = Join-Path $TargetInstallDir 'docker-compose.yml'
    $composeTmpPath = Join-Path $TargetInstallDir 'docker-compose.yml.tmp'
    $hasExistingCompose = Test-Path -LiteralPath $composeDestPath
    $existingComposeBytes = if ($hasExistingCompose) { [System.IO.File]::ReadAllBytes($composeDestPath) } else { $null }
    $existingComposePreservable = Test-ExistingComposePreservable -Bytes $existingComposeBytes
    $composeBytes = $null
    try {
        $composeBytes = & $System.DownloadComposeBytes $script:ComposeDownloadUrl
    } catch {
        $composeBytes = $null
    }
    $downloadedComposeValid = Test-ComposeBytesValid -Bytes $composeBytes

    if ((-not $downloadedComposeValid) -and (-not $existingComposePreservable)) {
        Write-FailureGuide `
            -Title '의뢰대장 설정 파일을 인터넷에서 받아오지 못했습니다.' `
            -Cause '인터넷 연결이 끊겼거나 기관 방화벽·보안 프로그램이 GitHub(raw.githubusercontent.com) 접속을 막고 있습니다.' `
            -NextActions @(
                '인터넷 창(크롬·엣지)을 열어 일반 웹사이트가 잘 열리는지 먼저 확인합니다.',
                '와이파이·랜선이나 기관 인터넷 로그인 창이 떠 있는지 확인합니다.',
                '인터넷이 연결된 뒤 install-windows를 다시 관리자 권한으로 실행합니다.'
            )
        Wait-BeforeExit -System $System -SkipPause $SkipPause
        return 13
    }

    if ($hasExistingCompose -and $existingComposePreservable) {
        if ($downloadedComposeValid -and (Test-ByteArraysEqual -Left $existingComposeBytes -Right $composeBytes)) {
            Write-StepConfirmed ("[5/7 완료] {0}번 통로 확인 완료, 보급용 설정 파일을 원본 그대로 유지했습니다 ({1})." -f $script:AppPort, $composeDestPath)
        } else {
            $backupStamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
            $composeBackupPath = ("{0}.bak-{1}" -f $composeDestPath, $backupStamp)
            [System.IO.File]::WriteAllBytes($composeBackupPath, $existingComposeBytes)
            if ($downloadedComposeValid) {
                $latestTemplatePath = Join-Path $TargetInstallDir 'docker-compose.deploy.latest.yml'
                [System.IO.File]::WriteAllBytes($latestTemplatePath, $composeBytes)
            }
            Write-StepConfirmed ("[5/7 완료] {0}번 통로 확인 완료, 기존 설정 파일을 백업({1})하고 사용자 설정을 그대로 보존했습니다." -f $script:AppPort, $composeBackupPath)
        }
    } else {
        if ($hasExistingCompose -and $null -ne $existingComposeBytes -and $existingComposeBytes.Length -gt 0) {
            $backupStamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
            $composeBackupPath = ("{0}.bak-{1}" -f $composeDestPath, $backupStamp)
            [System.IO.File]::WriteAllBytes($composeBackupPath, $existingComposeBytes)
        }
        [System.IO.File]::WriteAllBytes($composeTmpPath, $composeBytes)
        Move-Item -LiteralPath $composeTmpPath -Destination $composeDestPath -Force
        Write-StepConfirmed ("[5/7 완료] {0}번 통로 확인 완료, 보급용 설정 파일을 원본 그대로 저장했습니다 ({1})." -f $script:AppPort, $composeDestPath)
    }

    [void](Ensure-WatchtowerApiTokenEnv -TargetInstallDir $TargetInstallDir)

    Write-StepHeader -StepNumber 6 -TotalSteps $totalSteps -Title '의뢰대장 프로그램 내려받기 및 실행'
    Write-Host '인터넷에서 의뢰대장 최신 프로그램(약 583MB)을 내려받습니다.' -ForegroundColor Cyan
    Write-Host '인터넷 속도에 따라 1~5분 정도 걸릴 수 있습니다. 멈춘 것이 아니니 창을 닫지 말고 기다려 주세요...' -ForegroundColor Yellow

    $pullResult = & $System.InvokeComposePull $dockerState.DockerCli $composeDestPath
    if ($pullResult.ExitCode -ne 0) {
        $safePullOutput = Hide-SensitiveOutputSecrets -Text $pullResult.Output -TargetInstallDir $TargetInstallDir
        $reason = Classify-DockerFailure -OutputText $safePullOutput
        if ($reason -eq 'disk') {
            Write-FailureGuide `
                -Title '프로그램을 내려받는 중 컴퓨터 저장 공간이 부족해졌습니다.' `
                -Cause '디스크 여유 공간이 부족하여 의뢰대장 프로그램 압축을 풀지 못했습니다.' `
                -NextActions @(
                    '휴지통을 비우고 다운로드 폴더의 큰 파일을 정리해 최소 5GB 이상 공간을 비웁니다.',
                    '공간을 비운 뒤 install-windows를 다시 관리자 권한으로 실행합니다.'
                ) `
                -TechnicalDetail $safePullOutput
            Wait-BeforeExit -System $System -SkipPause $SkipPause
            return 14
        }
        if ($reason -eq 'daemon') {
            Write-FailureGuide `
                -Title '프로그램을 내려받는 중 Docker 연결이 끊겼습니다.' `
                -Cause 'Docker Desktop이 중간에 꺼졌거나 재시작 중입니다.' `
                -NextActions @(
                    '바탕화면 또는 시작 메뉴에서 Docker Desktop을 다시 실행하고 시계 옆 고래 아이콘이 멈출 때까지 기다립니다.',
                    '그다음 install-windows를 다시 관리자 권한으로 실행합니다.'
                ) `
                -TechnicalDetail $safePullOutput
            Wait-BeforeExit -System $System -SkipPause $SkipPause
            return 11
        }
        Write-FailureGuide `
            -Title '의뢰대장 프로그램 이미지를 내려받지 못했습니다 (인터넷 확인).' `
            -Cause '인터넷 연결이 불안정하거나 기관 네트워크에서 다운로드 서버(ghcr.io / docker.io) 접속이 막혀 있습니다.' `
            -NextActions @(
                '인터넷이 정상으로 연결되어 있는지 확인한 뒤 1~2분 후 install-windows를 다시 관리자 권한으로 실행합니다.',
                '기관 보안망에서 외부 다운로드가 막혀 있다면 모바일 핫스팟 등으로 설치하거나 문의처로 연락해 주세요.'
            ) `
            -TechnicalDetail $safePullOutput
        Wait-BeforeExit -System $System -SkipPause $SkipPause
        return 13
    }

    $hasExistingUsers = Test-ExistingUserAccounts -TargetInstallDir $TargetInstallDir
    $generatedPassword = ''
    $portOverridePath = Join-Path $TargetInstallDir 'docker-compose.override.yml'
    $overridePath = Join-Path $TargetInstallDir 'docker-compose.init-override.yml'
    $composeFileList = New-Object System.Collections.Generic.List[string]
    $composeFileList.Add($composeDestPath)

    if ($script:AppPort -ne $script:DefaultAppPort) {
        $portOverrideYaml = @(
            'services:',
            '  referral:',
            '    ports: !override',
            ('      - "{0}:3001"' -f $script:AppPort)
        ) -join "`n"
        [System.IO.File]::WriteAllText($portOverridePath, ($portOverrideYaml + "`n"), (New-Object System.Text.UTF8Encoding($false)))
        $composeFileList.Add($portOverridePath)
    } elseif (Test-Path -LiteralPath $portOverridePath) {
        Remove-Item -LiteralPath $portOverridePath -Force -ErrorAction SilentlyContinue
    }

    if (-not $hasExistingUsers) {
        $generatedPassword = New-RandomAdminInitPassword -Length 12
        $overrideYaml = @(
            'services:',
            '  referral:',
            '    environment:',
            '      ADMIN_INIT_PASSWORD: ${ADMIN_INIT_PASSWORD}'
        ) -join "`n"
        [System.IO.File]::WriteAllText($overridePath, ($overrideYaml + "`n"), (New-Object System.Text.UTF8Encoding($false)))
        $composeFileList.Add($overridePath)
    }

    $composeFilesToRun = $composeFileList.ToArray()

    $upResult = $null
    try {
        $upResult = & $System.InvokeComposeUp $dockerState.DockerCli $composeFilesToRun $generatedPassword
    } finally {
        if (Test-Path -LiteralPath $overridePath) {
            Remove-Item -LiteralPath $overridePath -Force -ErrorAction SilentlyContinue
        }
    }

    if ($upResult.ExitCode -ne 0) {
        $safeUpOutput = Hide-SensitiveOutputSecrets -Text $upResult.Output -TargetInstallDir $TargetInstallDir -ExtraSecret $generatedPassword
        $generatedPassword = ''
        $upReason = Classify-DockerFailure -OutputText $safeUpOutput
        if ($upReason -eq 'port') {
            Write-FailureGuide `
                -Title ("{0}번 접속 통로(포트)가 사용 중이라 의뢰대장을 켜지 못했습니다." -f $script:AppPort) `
                -Cause ("다른 프로그램이 {0}번 통로를 차지하고 있습니다." -f $script:AppPort) `
                -NextActions @(
                    'install-windows를 다시 관리자 권한으로 실행하면 다른 빈 통로를 자동으로 찾아 설치합니다.',
                    '계속 같은 안내가 나오면 컴퓨터를 한 번 재부팅한 뒤 다시 실행하거나 화면 사진을 찍어 문의처로 보내주세요.'
                ) `
                -TechnicalDetail $safeUpOutput
            Wait-BeforeExit -System $System -SkipPause $SkipPause
            return 12
        }
        if ($upReason -eq 'disk') {
            Write-FailureGuide `
                -Title '저장 공간이 부족하여 의뢰대장을 켜지 못했습니다.' `
                -Cause '컴퓨터 디스크 남은 공간이 부족합니다.' `
                -NextActions @(
                    '휴지통 비우기 및 불필요한 파일 정리로 5GB 이상 확보한 뒤 다시 실행해 주세요.'
                ) `
                -TechnicalDetail $safeUpOutput
            Wait-BeforeExit -System $System -SkipPause $SkipPause
            return 14
        }
        if ($upReason -eq 'daemon') {
            Write-FailureGuide `
                -Title 'Docker가 응답하지 않아 의뢰대장을 켜지 못했습니다.' `
                -Cause 'Docker Desktop이 켜져 있지 않거나 멈췄습니다.' `
                -NextActions @(
                    'Docker Desktop을 다시 켜고 고래 아이콘이 준비된 뒤 install-windows를 다시 실행해 주세요.'
                ) `
                -TechnicalDetail $safeUpOutput
            Wait-BeforeExit -System $System -SkipPause $SkipPause
            return 11
        }
        Write-FailureGuide `
            -Title '의뢰대장 컨테이너를 켜는 중 문제가 생겼습니다.' `
            -Cause '프로그램 실행 단계에서 예상치 못한 오류가 발생했습니다.' `
            -NextActions @(
                '아래 [문의 시 함께 보내주실 화면 글자]를 사진으로 찍어 문의처로 보내주세요.'
            ) `
            -TechnicalDetail $safeUpOutput
        Wait-BeforeExit -System $System -SkipPause $SkipPause
        return 15
    }

    if (-not $hasExistingUsers) {
        Write-Host ''
        Write-Host '****************************************************************' -ForegroundColor Yellow
        Write-Host '  [중요] 이번 설치 전용 임시 초기 관리자 비밀번호 (1회만 표시됨)' -ForegroundColor Yellow
        Write-Host '****************************************************************' -ForegroundColor Yellow
        Write-Host ("  아이디          : admin") -ForegroundColor White
        Write-Host ("  초기 비밀번호   : {0}" -f $generatedPassword) -ForegroundColor Green
        Write-Host '****************************************************************' -ForegroundColor Yellow
        Write-Host '  * 이 비밀번호는 파일에 저장되지 않고 지금 이 화면에만 한 번 표시됩니다.' -ForegroundColor White
        Write-Host '  * 잠시 후 열리는 [의뢰대장 초기 설정] 화면 4단계에서 우리 센터가 실제로 쓸' -ForegroundColor White
        Write-Host '    관리자 비밀번호(영문+숫자 8자 이상)를 새로 정하시면 그 비밀번호로 확정됩니다.' -ForegroundColor White
        Write-Host '  * 혹시 창을 닫은 뒤 로그인 화면이 먼저 뜰 때를 대비해 지금 수첩이나 메모장에 적어 두세요.' -ForegroundColor Yellow
        Write-Host ''
        $generatedPassword = ''
    } else {
        Write-Host ''
        Write-Host '[안내] 이미 생성된 계정과 자료(data 폴더)가 있어 기존 비밀번호와 자료를 그대로 유지했습니다.' -ForegroundColor Green
    }

    Write-StepConfirmed '[6/7 완료] 의뢰대장(referral-system)과 매일 밤 12시 자동 업데이트(watchtower)가 켜졌습니다.'

    Write-StepHeader -StepNumber 7 -TotalSteps $totalSteps -Title ("의뢰대장 화면 열기 ({0})" -f $script:AppLocalUrl)
    Write-Host '의뢰대장 서버가 첫 화면을 준비하는 중입니다 (최대 1분 대기)...' -ForegroundColor Cyan
    $ready = [bool](& $System.WaitHttpReady $script:AppHealthUrl $script:HealthWaitTimeoutSeconds)
    & $System.ClearRebootResume $TargetInstallDir
    & $System.OpenUrl $script:AppLocalUrl

    $lanIp = [string](& $System.GetLocalLanIp)
    Write-Host ''
    Write-Host '================================================================' -ForegroundColor Green
    Write-Host '  설치가 끝났습니다!' -ForegroundColor Green
    Write-Host '================================================================' -ForegroundColor Green
    if ($ready) {
        Write-StepConfirmed "[7/7 완료] 인터넷 창이 자동으로 열리고 '의뢰대장 초기 설정' 화면(또는 로그인 화면)이 나타납니다."
    } else {
        Write-Host "인터넷 창을 열었습니다. 만약 화면이 아직 안 뜨면 20~30초 뒤 새로고침(F5)을 눌러 주세요." -ForegroundColor Yellow
        Write-StepConfirmed "새로고침 후 '의뢰대장 초기 설정' 화면이 나타나면 정상입니다."
    }
    Write-Host ''
    Write-Host ("  - 이 컴퓨터에서 접속 주소 : {0}" -f $script:AppLocalUrl) -ForegroundColor White
    if (-not [string]::IsNullOrWhiteSpace($lanIp)) {
        Write-Host ("  - 같은 사무실 다른 직원 PC: http://{0}:{1}" -f $lanIp, $script:AppPort) -ForegroundColor Cyan
    } else {
        Write-Host ("  - 같은 사무실 다른 직원 PC: http://[이 컴퓨터의 IP주소]:{0}" -f $script:AppPort) -ForegroundColor Cyan
    }
    if ($script:AppPort -ne $script:DefaultAppPort) {
        Write-Host ("  - 안내: 3000번 대신 {0}번 통로로 설치되었습니다. 직원 접속 주소도 뒤의 :{0} 번호까지 그대로 입력해 주세요." -f $script:AppPort) -ForegroundColor Yellow
    }
    Write-Host ("  - 자료 저장 폴더(삭제 금지): {0}\data" -f $TargetInstallDir) -ForegroundColor Yellow
    Write-Host '  - 중요: 지금 설치한 이 PC가 우리 센터의 서버입니다. 이 PC가 꺼지거나 절전 모드로 들어가면' -ForegroundColor White
    Write-Host '    다른 직원도 접속할 수 없고, 밤 12시 자동 업데이트도 실행되지 않으니 전원과 절전 설정을 꼭 확인해 주세요.' -ForegroundColor White
    Write-Host '================================================================' -ForegroundColor Green

    Wait-BeforeExit -System $System -SkipPause $SkipPause
    return 0
}

if ($MyInvocation.InvocationName -ne '.') {
    $currentScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
    $realSystem = New-WindowsSystemAdapter
    try {
        $code = Invoke-ReferralWindowsInstall `
            -System $realSystem `
            -TargetInstallDir $InstallDir `
            -SourceScriptDir $currentScriptDir `
            -IsResumed ([bool]$Resumed) `
            -SkipPause ([bool]$NoPause)
        exit $code
    } catch {
        Write-FailureGuide `
            -Title '설치 도중 예상치 못한 오류가 발생했습니다.' `
            -Cause '윈도우 환경 또는 보안 프로그램 설정으로 인해 작업이 중단되었습니다.' `
            -NextActions @(
                '아래 [문의 시 함께 보내주실 화면 글자]를 사진으로 찍어 문의처로 보내주세요.'
            ) `
            -TechnicalDetail ($_.Exception.Message)
        if (-not $NoPause) {
            Write-Host ''
            [void](Read-Host '창을 닫으려면 Enter 키를 누르세요')
        }
        exit 1
    }
}
