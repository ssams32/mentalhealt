param(
    [string]$InstallDir = '',
    [switch]$NonInteractive,
    [switch]$SkipStartupRegistration,
    [switch]$SkipDoctor
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$sourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($sourceDir -match '\\Temp\\.*\.zip' -or $sourceDir -match '\\AppData\\Local\\Temp\\Temp\d+_') {
    Write-Host ''
    Write-Host '[압축 풀기 필요] 압축 파일(.zip) 안에서 바로 실행하셨습니다.' -ForegroundColor Red
    Write-Host '압축 파일에 마우스 오른쪽 버튼을 눌러 [모두 압축 풀기]를 먼저 실행한 뒤, 풀린 폴더 안에서 install-collector.bat을 더블클릭해 주세요.' -ForegroundColor Yellow
    exit 1
}

Import-Module (Join-Path $sourceDir 'MhisStatsCollectorCore.psm1') -Force

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $localAppData = [System.Environment]::GetFolderPath('LocalApplicationData')
    if ([string]::IsNullOrWhiteSpace($localAppData)) {
        $localAppData = $env:LOCALAPPDATA
    }
    $InstallDir = Join-Path $localAppData 'MindERP\mhis-stats-collector'
}

Write-Host ''
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host '  의뢰대장 MHIS 통계 5종 수집 프로그램 설치 도우미' -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host "설치 위치: $InstallDir"
Write-Host '안내: 파일 암호 해제용 MHIS 계정 아이디(mhisAccountId)만 선택 저장하며, 비밀번호·공동인증서 비밀번호는 절대 입력받거나 저장하지 않습니다.' -ForegroundColor DarkCyan
Write-Host ''

[void][System.IO.Directory]::CreateDirectory($InstallDir)

$filesToCopy = @(
    'MhisStatsCollectorCore.psm1',
    'MhisWindowsPlatform.psm1',
    'mhis-stats-collector.ps1',
    'config.example.json',
    'run-collector.bat',
    'check-status.bat',
    'uninstall-collector.bat',
    'uninstall-collector.ps1',
    '설치-및-사용-매뉴얼.md'
)

foreach ($fileName in $filesToCopy) {
    $srcFile = Join-Path $sourceDir $fileName
    if ([System.IO.File]::Exists($srcFile)) {
        $dstFile = Join-Path $InstallDir $fileName
        if ([System.IO.Path]::GetFullPath($srcFile) -ne [System.IO.Path]::GetFullPath($dstFile)) {
            Copy-Item -Path $srcFile -Destination $dstFile -Force
        }
    }
}

$targetConfigPath = Join-Path $InstallDir 'config.json'
$sourceConfigPath = Join-Path $sourceDir 'config.json'
$sameSourceAndTarget = ([System.IO.Path]::GetFullPath($sourceConfigPath) -eq [System.IO.Path]::GetFullPath($targetConfigPath))
$hadExistingTargetConfig = ([System.IO.File]::Exists($targetConfigPath) -and (-not $sameSourceAndTarget))

if ((-not [System.IO.File]::Exists($targetConfigPath)) -and [System.IO.File]::Exists($sourceConfigPath)) {
    Copy-Item -Path $sourceConfigPath -Destination $targetConfigPath -Force
}

$configValid = $false
$loadedConfig = $null
if ([System.IO.File]::Exists($targetConfigPath)) {
    try {
        $loadedConfig = Read-MhisCollectorConfig -ConfigPath $targetConfigPath
        $configValid = $true
    } catch {
        Write-Host "[설정 확인 필요] $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

if ($configValid) {
    if ($hadExistingTargetConfig) {
        Write-Host "[1/4] 기존 설정 파일 보존 완료: $targetConfigPath" -ForegroundColor Green
    } elseif ((-not $NonInteractive) -and [string]::IsNullOrWhiteSpace($loadedConfig.MhisAccountId)) {
        Write-Host '[1/4] 의뢰대장 서버 주소·토큰 자동 설정 확인 완료' -ForegroundColor Green
        $rawPromptAccount = Read-Host '파일 암호 해제용 MHIS 계정 아이디를 입력하세요 [선택 — 비밀번호 입력 금지, 엔터 시 비워 둠]'
        $promptAccountId = if ($null -ne $rawPromptAccount) { ([string]$rawPromptAccount).Trim() } else { '' }
        if (-not [string]::IsNullOrWhiteSpace($promptAccountId)) {
            $rawJsonText = [System.IO.File]::ReadAllText($targetConfigPath, [System.Text.Encoding]::UTF8)
            $rawConfigObj = $rawJsonText | ConvertFrom-Json
            $rawConfigObj | Add-Member -NotePropertyName 'mhisAccountId' -NotePropertyValue $promptAccountId -Force
            [void](ConvertTo-ValidatedCollectorConfig -RawObject $rawConfigObj -BaseDirectory $InstallDir)
            $updatedJsonText = ($rawConfigObj | ConvertTo-Json -Depth 6) + "`r`n"
            $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
            [System.IO.File]::WriteAllText($targetConfigPath, $updatedJsonText, $utf8NoBom)
            [void](Read-MhisCollectorConfig -ConfigPath $targetConfigPath)
            Write-Host "MHIS 계정 아이디 저장 완료: $targetConfigPath" -ForegroundColor Green
        }
    } else {
        Write-Host "[1/4] 설정 파일 확인 완료: $targetConfigPath" -ForegroundColor Green
    }
} elseif ($hadExistingTargetConfig) {
    Write-Host "[안내] 기존 설정 파일을 덮어쓰지 않고 보존했습니다: $targetConfigPath" -ForegroundColor Yellow
} elseif (-not $NonInteractive) {
    Write-Host '[1/4] 초기 설정 입력 (의뢰대장 사례분석 화면에서 내려받은 패키지는 자동 설정됩니다)' -ForegroundColor Cyan
    $inputUrl = ([string](Read-Host '1) 의뢰대장 주소를 입력하세요 (예: https://의뢰대장주소/api/mhis)')).Trim()
    $inputToken = ([string](Read-Host '2) 수집 토큰을 붙여넣으세요')).Trim()
    $inputAccountId = ([string](Read-Host '3) 파일 암호 해제용 MHIS 계정 아이디 [선택 — 비밀번호는 입력 금지, 엔터 시 비워 둠]')).Trim()
    $inputReason = ([string](Read-Host '4) 다운로드 사유 기본값 [엔터 시 "실적 확인" 사용]')).Trim()
    if ([string]::IsNullOrWhiteSpace($inputReason)) {
        $inputReason = '실적 확인'
    }
    $inputDetail = ''
    if ($inputReason -eq '기타' -or $inputReason -eq '기타 다운로드') {
        $inputDetail = ([string](Read-Host '   기타 사유 상세 내용(10자 이상 필수)')).Trim()
    }

    $newConfigObj = [ordered]@{
        serverBaseUrl            = $inputUrl
        agentToken               = $inputToken
        mhisAccountId            = $inputAccountId
        downloadReason           = $inputReason
        downloadReasonDetail     = $inputDetail
        pollIntervalSeconds      = 10
        excelPopupTimeoutSeconds = 45
        mhisProcessNames         = @('MiPlatform330U', 'MiPlatform330')
        screenOptions            = [ordered]@{
            deregExportMode   = 'SINGLE_EXPORT'
            deregBusinessTabs = @('성인', '아동', '자살', '중독')
            ispBusinessTab    = '중증정신질환'
            ispSubTab         = 'ISP수립 정보'
        }
    }

    $jsonText = ($newConfigObj | ConvertTo-Json -Depth 6) + "`r`n"
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    [System.IO.File]::WriteAllText($targetConfigPath, $jsonText, $utf8NoBom)

    [void](Read-MhisCollectorConfig -ConfigPath $targetConfigPath)
    $configValid = $true
    Write-Host "설정 파일 저장 완료: $targetConfigPath" -ForegroundColor Green
} else {
    Copy-Item -Path (Join-Path $sourceDir 'config.example.json') -Destination $targetConfigPath -Force
    Write-Host "[안내] $targetConfigPath 파일을 메모장으로 열어 serverBaseUrl, agentToken, mhisAccountId(선택·파일 암호 해제용)를 입력해 주세요." -ForegroundColor Yellow
}

if ((-not $SkipStartupRegistration) -and ($env:OS -eq 'Windows_NT')) {
    $startupDir = [System.Environment]::GetFolderPath('Startup')
    $desktopDir = [System.Environment]::GetFolderPath('Desktop')
    $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $mainScript = Join-Path $InstallDir 'mhis-stats-collector.ps1'

    $wsh = New-Object -ComObject WScript.Shell
    try {
        if (-not [string]::IsNullOrWhiteSpace($startupDir)) {
            $startupLnkPath = Join-Path $startupDir 'MHIS-통계수집기.lnk'
            $sc = $wsh.CreateShortcut($startupLnkPath)
            $sc.TargetPath = $psExe
            $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$mainScript`""
            $sc.WorkingDirectory = $InstallDir
            $sc.Description = '의뢰대장 MHIS 통계 5종 자동 수집 프로그램'
            $sc.WindowStyle = 7
            $sc.Save()
            Write-Host "[2/4] 윈도우 시작 프로그램 등록 완료: $startupLnkPath" -ForegroundColor Green
        }

        if (-not [string]::IsNullOrWhiteSpace($desktopDir)) {
            $statusLnkPath = Join-Path $desktopDir 'MHIS 통계수집기 상태점검.lnk'
            $sc2 = $wsh.CreateShortcut($statusLnkPath)
            $sc2.TargetPath = (Join-Path $InstallDir 'check-status.bat')
            $sc2.WorkingDirectory = $InstallDir
            $sc2.Description = 'MHIS 통계수집기 연결 및 로그인 감지 상태 점검'
            $sc2.Save()
            Write-Host "[3/4] 바탕화면 상태점검 바로가기 생성 완료: $statusLnkPath" -ForegroundColor Green
        }
    } finally {
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($wsh)
    }
} else {
    Write-Host '[2/4] 시작 프로그램 등록 단계 건너뜀' -ForegroundColor DarkGray
    Write-Host '[3/4] 바탕화면 바로가기 생성 단계 건너뜀' -ForegroundColor DarkGray
}

if ($configValid -and (-not $SkipDoctor)) {
    Write-Host ''
    Write-Host '[4/4] 서버 연결 및 MHIS 창 상태 점검 실행...' -ForegroundColor Cyan
    & (Join-Path $InstallDir 'mhis-stats-collector.ps1') -ConfigPath $targetConfigPath -Doctor
    if ($LASTEXITCODE -eq 0 -and ($env:OS -eq 'Windows_NT') -and (-not $NonInteractive)) {
        $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $mainScript = Join-Path $InstallDir 'mhis-stats-collector.ps1'
        Start-Process -FilePath $psExe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Minimized', '-File', "`"$mainScript`"") -WorkingDirectory $InstallDir
        Write-Host ''
        Write-Host '설치 및 백그라운드 수집기 실행이 완료되었습니다!' -ForegroundColor Green
        Write-Host '다음에 PC를 켜면 자동으로 시작됩니다.' -ForegroundColor Green
        [void](Read-Host '창을 닫으려면 Enter 키를 누르세요')
    }
} else {
    Write-Host '[4/4] 상태 점검 건너뜀' -ForegroundColor DarkGray
}
