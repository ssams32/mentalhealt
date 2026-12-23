param(
    [string]$ConfigPath = '',
    [switch]$Once,
    [switch]$Doctor
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Import-Module (Join-Path $scriptDir 'MhisStatsCollectorCore.psm1') -Force
Import-Module (Join-Path $scriptDir 'MhisWindowsPlatform.psm1') -Force

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath = Join-Path $scriptDir 'config.json'
}

function Write-CollectorLog {
    param(
        [string]$Level,
        [string]$Event,
        [hashtable]$Detail = @{}
    )
    $entry = [ordered]@{
        timestamp = [DateTime]::UtcNow.ToString('o')
        level     = $Level
        event     = $Event
    }
    foreach ($k in $Detail.Keys) {
        $entry[$k] = $Detail[$k]
    }
    Write-Host ($entry | ConvertTo-Json -Depth 6 -Compress)
}

try {
    $config = Read-MhisCollectorConfig -ConfigPath $ConfigPath
} catch {
    Write-Host ''
    Write-Host '[설정 오류] 수집 프로그램을 시작할 수 없습니다.' -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Yellow
    Write-Host "설정 파일 위치: $ConfigPath" -ForegroundColor Cyan
    exit 1
}

$adapter = New-MhisWindowsPlatformAdapter

if ($Doctor) {
    Write-Host '=== MHIS 통계 수집기 상태 점검 (Doctor) ===' -ForegroundColor Cyan
    Write-Host "1. 설정 파일 확인: 정상 ($ConfigPath)" -ForegroundColor Green
    Write-Host "   - 의뢰대장 서버: $($config.ServerBaseUrl)"
    $accountIdState = if ([string]::IsNullOrWhiteSpace($config.MhisAccountId)) { '미설정 (암호 걸린 파일 발생 시 계정 입력 대기로 멈춤)' } else { '설정됨 (암호 걸린 엑셀 자동 열기 사용)' }
    Write-Host "   - 파일 암호 해제용 계정 아이디(mhisAccountId): $accountIdState"
    Write-Host "   - 다운로드 사유: $($config.DownloadReason) ($($config.DownloadReasonDropdown))"
    Write-Host "   - 폴링 주기: $($config.PollIntervalSeconds)초"

    $mhisLoggedIn = $false
    $agentState = 'LOGGED_OUT'
    if ($env:OS -eq 'Windows_NT') {
        $snap = & $adapter.GetMhisWindowSnapshot $config
        $loginCheck = Test-MhisLoginSnapshot -Snapshot $snap
        $mhisLoggedIn = $loginCheck.MhisLoggedIn
        $agentState = $loginCheck.AgentState
        $color = if ($mhisLoggedIn) { 'Green' } else { 'Yellow' }
        Write-Host "2. MHIS(MiPlatform330) 창 감지: $($loginCheck.ReasonText)" -ForegroundColor $color
    } else {
        Write-Host '2. MHIS(MiPlatform330) 창 감지: Windows PC에서 확인됩니다.' -ForegroundColor Yellow
    }

    try {
        $hbReq = Build-MhisHeartbeatRequest `
            -BaseUrl $config.ServerBaseUrl `
            -AgentToken $config.AgentToken `
            -State $agentState `
            -MhisLoggedIn $mhisLoggedIn
        $hbRes = Invoke-MhisApiRequest -RequestSpec $hbReq -TimeoutSeconds 10
        if ($hbRes.Ok) {
            Write-Host '3. 의뢰대장 서버 연결(Heartbeat): 성공 (HTTP 200)' -ForegroundColor Green
            exit 0
        } else {
            Write-Host "3. 의뢰대장 서버 연결(Heartbeat): 실패 (HTTP $($hbRes.StatusCode))" -ForegroundColor Red
            if ($null -ne $hbRes.Body -and $hbRes.Body.PSObject.Properties['message']) {
                Write-Host "   - 서버 응답: $($hbRes.Body.message)" -ForegroundColor Yellow
            }
            exit 2
        }
    } catch {
        Write-Host "3. 의뢰대장 서버 연결(Heartbeat): 연결 실패 ($($_.Exception.Message))" -ForegroundColor Red
        exit 2
    }
}

$createdNew = $false
$mutex = [System.Threading.Mutex]::new($true, 'Local\MindERP_MhisStatsCollector_SingleInstance', [ref]$createdNew)
if (-not $createdNew) {
    Write-CollectorLog -Level 'WARN' -Event 'ALREADY_RUNNING' -Detail @{
        message = '이미 다른 MHIS 통계 수집기가 실행 중입니다. 중복 실행을 차단하고 종료합니다.'
    }
    $mutex.Dispose()
    exit 0
}

try {
    Write-CollectorLog -Level 'INFO' -Event 'COLLECTOR_STARTED' -Detail @{
        serverBaseUrl       = $config.ServerBaseUrl
        hasMhisAccountId    = (-not [string]::IsNullOrWhiteSpace($config.MhisAccountId))
        downloadReason      = $config.DownloadReason
        pollIntervalSeconds = $config.PollIntervalSeconds
        once                = [bool]$Once
    }

    $consecutiveErrors = 0
    $latchedAwaitingCredentials = $false

    while ($true) {
        try {
            if ($latchedAwaitingCredentials) {
                $hbHold = Build-MhisHeartbeatRequest `
                    -BaseUrl $config.ServerBaseUrl `
                    -AgentToken $config.AgentToken `
                    -State 'LOGGED_OUT' `
                    -MhisLoggedIn $false
                [void](Invoke-MhisApiRequest -RequestSpec $hbHold -TimeoutSeconds 10)
            } else {
                $cycleResult = Invoke-MhisCollectorCycle -Config $config -PlatformAdapter $adapter
                $consecutiveErrors = 0

                if ($cycleResult.Processed) {
                    $finishDetail = @{
                        queueId         = $cycleResult.QueueId
                        phase           = $cycleResult.Phase
                        halted          = $cycleResult.Halted
                        serverJobStatus = $cycleResult.ServerJobStatus
                        uploadedCount   = $cycleResult.UploadedSlots.Count
                    }
                    if ($cycleResult.PSObject.Properties['FailedSlot'] -and -not [string]::IsNullOrWhiteSpace([string]$cycleResult.FailedSlot)) {
                        $finishDetail['failedSlot'] = [string]$cycleResult.FailedSlot
                    }
                    if ($cycleResult.PSObject.Properties['FailedStep'] -and -not [string]::IsNullOrWhiteSpace([string]$cycleResult.FailedStep)) {
                        $finishDetail['failedStep'] = [string]$cycleResult.FailedStep
                    }
                    if ($cycleResult.PSObject.Properties['FailureReason'] -and -not [string]::IsNullOrWhiteSpace([string]$cycleResult.FailureReason)) {
                        $finishDetail['failureReason'] = [string]$cycleResult.FailureReason
                    }
                    Write-CollectorLog -Level 'INFO' -Event 'JOB_CYCLE_FINISHED' -Detail $finishDetail

                    if ($cycleResult.Phase -eq 'HALTED_AWAITING_MHIS_CREDENTIALS') {
                        $latchedAwaitingCredentials = $true
                        Write-Host ''
                        Write-Host '[암호 해제 대기] 파일 암호 해제가 막혀 수집을 멈추고 서버에 계정 입력 대기 상태를 보고했습니다.' -ForegroundColor Yellow
                        Write-Host '파일 암호는 MHIS 계정 아이디입니다. config.json의 mhisAccountId에 수집자 계정 아이디만 설정(비밀번호 제외)한 뒤 수집기를 다시 시작해 주세요.' -ForegroundColor Yellow
                        if ($Once) { exit 3 }
                    } elseif ($cycleResult.Halted) {
                        Write-Host ''
                        Write-Host "[수집 중단] $($cycleResult.FailureReason)" -ForegroundColor Yellow
                        Write-Host '자동 재시도하지 않고 멈췄습니다. 의뢰대장 화면에서 성공한 파일만 분석하거나 원인을 확인한 뒤 다시 요청해 주세요.' -ForegroundColor Cyan
                        if ($Once) { exit 4 }
                    }
                }
            }
        } catch {
            $consecutiveErrors += 1
            Write-CollectorLog -Level 'ERROR' -Event 'CYCLE_EXCEPTION' -Detail @{
                consecutiveErrors = $consecutiveErrors
                error             = $_.Exception.Message
            }
            if ($Once) {
                exit 1
            }
        }

        if ($Once) {
            break
        }
        Start-Sleep -Seconds $config.PollIntervalSeconds
    }
} finally {
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
}
