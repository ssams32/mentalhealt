Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.Net.Http

try {
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072
} catch {
}

$script:ForbiddenCredentialKeys = @(
    'mhisId',
    'mhisUserId',
    'mhisLoginId',
    'mhisAccount',
    'mhisPassword',
    'password',
    'passwd',
    'pwd',
    'loginId',
    'loginPassword',
    'certPassword',
    'certificatePassword',
    'npkiPassword',
    'gpkiPassword'
)

$script:DownloadReasonMap = @{
    '실적 확인'                        = '실적 확인을 위한 다운로드'
    '실적 확인을 위한 다운로드'        = '실적 확인을 위한 다운로드'
    '인사정보 관리'                    = '인사정보 관리를 위한 다운로드'
    '인사정보 관리를 위한 다운로드'    = '인사정보 관리를 위한 다운로드'
    '상담·업무일지 관리'               = '상담·업무일지 관리를 위한 다운로드'
    '상담/업무일지 관리'               = '상담·업무일지 관리를 위한 다운로드'
    '상담·업무일지 관리를 위한 다운로드' = '상담·업무일지 관리를 위한 다운로드'
    '보고'                             = '보고를 위한 다운로드'
    '보고를 위한 다운로드'             = '보고를 위한 다운로드'
    '기타'                             = '기타 다운로드'
    '기타 다운로드'                    = '기타 다운로드'
}

function New-CollectorError {
    param(
        [Parameter(Mandatory = $true)][string]$Code,
        [Parameter(Mandatory = $true)][string]$Message,
        [string]$Slot = '',
        [string]$Step = '',
        [string]$Notice = ''
    )
    $ex = [System.InvalidOperationException]::new($Message)
    $ex.Data['CollectorCode'] = $Code
    $ex.Data['Slot'] = $Slot
    $ex.Data['Step'] = $Step
    $ex.Data['Notice'] = $Notice
    return $ex
}

function Get-MhisStatsSlotRegistry {
    return @(
        [PSCustomObject]@{
            Order                 = 1
            Slot                  = '1.개별상담'
            ScreenNumber          = 79
            MenuPath              = @('통계및지표', '사례관리', '개별상담', '개별상담 내역')
            WindowTitleHints      = @('개별상담 내역', '개별상담내역')
            PeriodLabel           = '등록기간'
            AllowSaveAsDialog     = $false
            BusinessTabs          = @()
            SubTabs               = @()
            ExpectedSheetKeywords = @('개별상담')
            RequiredColumnGroups  = @(
                ,@('회원명', '성명')
                ,@('상담자')
                ,@('상담시작시간', '상담일자')
            )
        },
        [PSCustomObject]@{
            Order                 = 2
            Slot                  = '2.자원조정'
            ScreenNumber          = 81
            MenuPath              = @('통계및지표', '사례관리', '자원조정', '자원조정 내역')
            WindowTitleHints      = @('자원조정 내역', '자원조정내역')
            PeriodLabel           = '검색기간'
            AllowSaveAsDialog     = $false
            BusinessTabs          = @()
            SubTabs               = @()
            ExpectedSheetKeywords = @('자원조정')
            RequiredColumnGroups  = @(
                ,@('회원명', '성명')
                ,@('상담자')
                ,@('상담일자', '상담시작시간')
            )
        },
        [PSCustomObject]@{
            Order                 = 3
            Slot                  = '3.일반상담'
            ScreenNumber          = 57
            MenuPath              = @('통계및지표', '사례관리', '접수상담', '접수상담 내역')
            WindowTitleHints      = @('접수상담내역', '접수상담 내역')
            PeriodLabel           = '검색기간'
            AllowSaveAsDialog     = $false
            BusinessTabs          = @()
            SubTabs               = @()
            ExpectedSheetKeywords = @('접수상담대장', '일반상담', '접수상담')
            RequiredColumnGroups  = @(
                ,@('성명', '회원명')
                ,@('상담자')
                ,@('상담일자', '접수번호')
            )
        },
        [PSCustomObject]@{
            Order                 = 4
            Slot                  = '4.등퇴록대장'
            ScreenNumber          = 42
            MenuPath              = @('통계및지표', '회원관리', '등퇴록회원현황')
            WindowTitleHints      = @('등퇴록회원현황')
            PeriodLabel           = '검색기간'
            AllowSaveAsDialog     = $true
            BusinessTabs          = @('성인', '아동', '자살', '중독')
            SubTabs               = @('등록', '퇴록', '기준일 회원수')
            ExpectedSheetKeywords = @('퇴록_리스트', '등록_리스트', '기준일 회원수', '등퇴록', '퇴록')
            RequiredColumnGroups  = @(
                ,@('회원등록번호', '등록번호', '회원번호')
                ,@('회원명', '성명', '기관명', '퇴록일')
            )
        },
        [PSCustomObject]@{
            Order                 = 5
            Slot                  = '5.ISP수립'
            ScreenNumber          = 78
            MenuPath              = @('통계및지표', '사례관리', 'ISP', 'ISP수립영역 내역')
            WindowTitleHints      = @('ISP', 'ISP수립영역 내역')
            PeriodLabel           = '검색기간'
            AllowSaveAsDialog     = $false
            BusinessTabs          = @('중독관리', '자살예방', '아동청소년', '중증정신질환', '자살유족')
            SubTabs               = @('ISP수립 정보', '계획수립 및 연계')
            ExpectedSheetKeywords = @('중증정신질환', 'ISP', '수립')
            RequiredColumnGroups  = @(
                ,@('이름', '성명', '회원명')
                ,@('수립일자', '수립일')
            )
        }
    )
}

function Expand-WindowsEnvPath {
    param([string]$RawPath)
    if ([string]::IsNullOrWhiteSpace($RawPath)) {
        return ''
    }
    $expanded = [System.Environment]::ExpandEnvironmentVariables($RawPath.Trim())
    if ($expanded -match '%LOCALAPPDATA%') {
        $fallbackBase = [System.IO.Path]::GetTempPath()
        $expanded = $expanded -replace '%LOCALAPPDATA%', $fallbackBase.TrimEnd('/', '\')
    }
    return $expanded
}

function Test-IsPlaceholderText {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) {
        return $true
    }
    $trimmed = $Value.Trim()
    $patterns = @(
        '여기에_',
        '입력하세요',
        '붙여넣으세요',
        'CHANGE_ME',
        'YOUR_TOKEN',
        'PLACEHOLDER',
        'REPLACE_ME',
        '^<.*>$'
    )
    foreach ($pat in $patterns) {
        if ($trimmed -match $pat) {
            return $true
        }
    }
    return $false
}

function ConvertTo-ValidatedCollectorConfig {
    param(
        [Parameter(Mandatory = $true)]$RawObject,
        [string]$BaseDirectory = ''
    )
    if ($null -eq $RawObject) {
        throw (New-CollectorError -Code 'INVALID_CONFIG_OBJECT' -Message '설정 파일 내용이 비어 있습니다.')
    }

    $propNames = @($RawObject.PSObject.Properties | ForEach-Object { $_.Name })
    foreach ($propName in $propNames) {
        foreach ($forbidden in $script:ForbiddenCredentialKeys) {
            if ($propName.Equals($forbidden, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw (New-CollectorError -Code 'FORBIDDEN_CREDENTIAL_FIELD' -Message "설정 파일에 비밀번호·인증서 정보($propName)를 넣을 수 없습니다. 파일 암호 해제용 계정 아이디는 mhisAccountId 항목만 허용되며 비밀번호는 절대 저장하지 않습니다.")
            }
        }
    }

    $mhisAccountId = ''
    if ($RawObject.PSObject.Properties['mhisAccountId'] -and $null -ne $RawObject.mhisAccountId) {
        $rawAccountVal = $RawObject.mhisAccountId
        if ($rawAccountVal -is [System.Collections.IDictionary] -or $rawAccountVal -is [pscustomobject] -or ($rawAccountVal -is [System.Collections.IEnumerable] -and -not ($rawAccountVal -is [string]))) {
            throw (New-CollectorError -Code 'INVALID_MHIS_ACCOUNT_ID' -Message 'config.json의 mhisAccountId는 문자열이어야 합니다.')
        }
        $candidateAccountId = ([string]$rawAccountVal).Trim()
        if (-not [string]::IsNullOrWhiteSpace($candidateAccountId)) {
            if ((Test-IsPlaceholderText -Value $candidateAccountId) -or ($candidateAccountId -match '[\r\n\t]')) {
                throw (New-CollectorError -Code 'INVALID_MHIS_ACCOUNT_ID' -Message 'config.json의 mhisAccountId에 예시 문구나 줄바꿈·탭 문자를 넣을 수 없습니다. 실제 MHIS 계정 아이디를 입력하거나 ""로 비워 두세요.')
            }
            $mhisAccountId = $candidateAccountId
        }
    }

    $rawUrl = if ($RawObject.PSObject.Properties['serverBaseUrl']) { [string]$RawObject.serverBaseUrl } else { '' }
    if ([string]::IsNullOrWhiteSpace($rawUrl) -or (Test-IsPlaceholderText -Value $rawUrl) -or ($rawUrl -match 'example\.(com|org|net|or\.kr)')) {
        throw (New-CollectorError -Code 'INVALID_SERVER_URL' -Message 'config.json의 serverBaseUrl에 실제 의뢰대장 서버 주소를 입력해 주세요. (예: https://의뢰대장주소/api/mhis)')
    }

    $parsedUri = $null
    if (-not [System.Uri]::TryCreate($rawUrl.Trim(), [System.UriKind]::Absolute, [ref]$parsedUri)) {
        throw (New-CollectorError -Code 'INVALID_SERVER_URL' -Message "serverBaseUrl 형식이 올바르지 않습니다: $rawUrl")
    }
    if ($parsedUri.Scheme -ne 'http' -and $parsedUri.Scheme -ne 'https') {
        throw (New-CollectorError -Code 'INVALID_SERVER_URL' -Message 'serverBaseUrl은 http:// 또는 https:// 로 시작해야 합니다.')
    }

    $cleanUrl = $rawUrl.Trim().TrimEnd('/')
    if ([string]::IsNullOrEmpty($parsedUri.AbsolutePath) -or $parsedUri.AbsolutePath -eq '/') {
        $cleanUrl = "$cleanUrl/api/mhis"
    } elseif ($parsedUri.AbsolutePath.TrimEnd('/') -eq '/api') {
        $cleanUrl = "$cleanUrl/mhis"
    }

    $rawToken = if ($RawObject.PSObject.Properties['agentToken']) { [string]$RawObject.agentToken } else { '' }
    $trimmedToken = if ($null -ne $rawToken) { $rawToken.Trim() } else { '' }
    if ($trimmedToken.Length -lt 8 -or (Test-IsPlaceholderText -Value $trimmedToken)) {
        throw (New-CollectorError -Code 'INVALID_AGENT_TOKEN' -Message 'config.json의 agentToken에 관리자에게 발급받은 수집 토큰(MHIS_AGENT_TOKEN)을 입력해 주세요.')
    }

    $rawReason = if ($RawObject.PSObject.Properties['downloadReason'] -and -not [string]::IsNullOrWhiteSpace([string]$RawObject.downloadReason)) {
        ([string]$RawObject.downloadReason).Trim()
    } else {
        '실적 확인'
    }

    if (-not $script:DownloadReasonMap.ContainsKey($rawReason)) {
        throw (New-CollectorError -Code 'INVALID_DOWNLOAD_REASON' -Message "허용되지 않은 다운로드 사유입니다: '$rawReason'. (허용값: 실적 확인, 인사정보 관리, 상담·업무일지 관리, 보고, 기타)")
    }
    $dropdownReasonText = $script:DownloadReasonMap[$rawReason]

    $reasonDetail = if ($RawObject.PSObject.Properties['downloadReasonDetail'] -and $null -ne $RawObject.downloadReasonDetail) {
        ([string]$RawObject.downloadReasonDetail).Trim()
    } else {
        ''
    }
    if ($dropdownReasonText -eq '기타 다운로드' -and $reasonDetail.Length -lt 10) {
        throw (New-CollectorError -Code 'INVALID_REASON_DETAIL_LENGTH' -Message '다운로드 사유를 "기타"로 설정한 경우 downloadReasonDetail을 10자 이상 입력해야 합니다.')
    }

    $pollIntervalSeconds = 10
    if ($RawObject.PSObject.Properties['pollIntervalSeconds'] -and $null -ne $RawObject.pollIntervalSeconds) {
        $parsedPoll = 0
        if (-not [int]::TryParse([string]$RawObject.pollIntervalSeconds, [ref]$parsedPoll) -or $parsedPoll -lt 2 -or $parsedPoll -gt 110) {
            throw (New-CollectorError -Code 'INVALID_POLL_INTERVAL' -Message 'pollIntervalSeconds는 2~110 사이의 초 단위 정수여야 합니다.')
        }
        $pollIntervalSeconds = $parsedPoll
    }

    $excelPopupTimeoutSeconds = 45
    if ($RawObject.PSObject.Properties['excelPopupTimeoutSeconds'] -and $null -ne $RawObject.excelPopupTimeoutSeconds) {
        $parsedTimeout = 0
        if ([int]::TryParse([string]$RawObject.excelPopupTimeoutSeconds, [ref]$parsedTimeout) -and $parsedTimeout -ge 5 -and $parsedTimeout -le 300) {
            $excelPopupTimeoutSeconds = $parsedTimeout
        }
    }

    $rawWorkDir = if ($RawObject.PSObject.Properties['workTempDir'] -and -not [string]::IsNullOrWhiteSpace([string]$RawObject.workTempDir)) {
        [string]$RawObject.workTempDir
    } elseif (-not [string]::IsNullOrWhiteSpace($BaseDirectory)) {
        [System.IO.Path]::Combine($BaseDirectory, 'work-temp')
    } else {
        '%LOCALAPPDATA%\MindERP\mhis-stats-collector\work-temp'
    }
    $workTempDir = Expand-WindowsEnvPath -RawPath $rawWorkDir

    $processNames = @('MiPlatform330U', 'MiPlatform330')
    if ($RawObject.PSObject.Properties['mhisProcessNames'] -and $null -ne $RawObject.mhisProcessNames) {
        $customProcs = @($RawObject.mhisProcessNames | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -ne '' })
        if ($customProcs.Count -gt 0) {
            $processNames = $customProcs
        }
    }

    $deregExportMode = 'SINGLE_EXPORT'
    $deregBusinessTabs = @('성인', '아동', '자살', '중독')
    $ispBusinessTab = '중증정신질환'
    $ispSubTab = 'ISP수립 정보'

    if ($RawObject.PSObject.Properties['screenOptions'] -and $null -ne $RawObject.screenOptions) {
        $so = $RawObject.screenOptions
        if ($so.PSObject.Properties['deregExportMode'] -and -not [string]::IsNullOrWhiteSpace([string]$so.deregExportMode)) {
            $modeCandidate = ([string]$so.deregExportMode).Trim().ToUpperInvariant()
            if ($modeCandidate -ne 'SINGLE_EXPORT' -and $modeCandidate -ne 'MERGE_BUSINESS_TABS') {
                throw (New-CollectorError -Code 'INVALID_DEREG_EXPORT_MODE' -Message 'screenOptions.deregExportMode는 SINGLE_EXPORT 또는 MERGE_BUSINESS_TABS만 허용됩니다.')
            }
            $deregExportMode = $modeCandidate
        }
        if ($so.PSObject.Properties['deregBusinessTabs'] -and $null -ne $so.deregBusinessTabs) {
            $tabs = @($so.deregBusinessTabs | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -ne '' })
            if ($tabs.Count -gt 0) {
                $deregBusinessTabs = $tabs
            }
        }
        if ($so.PSObject.Properties['ispBusinessTab'] -and -not [string]::IsNullOrWhiteSpace([string]$so.ispBusinessTab)) {
            $ispBusinessTab = ([string]$so.ispBusinessTab).Trim()
        }
        if ($so.PSObject.Properties['ispSubTab'] -and -not [string]::IsNullOrWhiteSpace([string]$so.ispSubTab)) {
            $ispSubTab = ([string]$so.ispSubTab).Trim()
        }
    }

    return [PSCustomObject]@{
        ServerBaseUrl            = $cleanUrl
        AgentToken               = $trimmedToken
        MhisAccountId            = $mhisAccountId
        DownloadReason           = $rawReason
        DownloadReasonDropdown   = $dropdownReasonText
        DownloadReasonDetail     = $reasonDetail
        PollIntervalSeconds      = $pollIntervalSeconds
        ExcelPopupTimeoutSeconds = $excelPopupTimeoutSeconds
        WorkTempDir              = $workTempDir
        MhisProcessNames         = $processNames
        DeregExportMode          = $deregExportMode
        DeregBusinessTabs        = $deregBusinessTabs
        IspBusinessTab           = $ispBusinessTab
        IspSubTab                = $ispSubTab
    }
}

function Read-MhisCollectorConfig {
    param([Parameter(Mandatory = $true)][string]$ConfigPath)
    if (-not [System.IO.File]::Exists($ConfigPath)) {
        throw (New-CollectorError -Code 'CONFIG_NOT_FOUND' -Message "설정 파일을 찾을 수 없습니다: $ConfigPath (config.example.json을 복사해 config.json을 만든 뒤 주소와 토큰을 입력해 주세요.)")
    }
    $rawText = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
    if ($rawText.Length -gt 0 -and [int][char]$rawText[0] -eq 0xFEFF) {
        $rawText = $rawText.Substring(1)
    }
    try {
        $parsed = $rawText | ConvertFrom-Json
    } catch {
        throw (New-CollectorError -Code 'INVALID_CONFIG_JSON' -Message "config.json 문법이 올바르지 않습니다. 따옴표와 쉼표를 확인해 주세요: $($_.Exception.Message)")
    }
    $baseDir = [System.IO.Path]::GetDirectoryName([System.IO.Path]::GetFullPath($ConfigPath))
    return ConvertTo-ValidatedCollectorConfig -RawObject $parsed -BaseDirectory $baseDir
}

function Test-MhisLoginSnapshot {
    param([Parameter(Mandatory = $true)]$Snapshot)

    $processRunning = [bool]$Snapshot.ProcessFound
    if (-not $processRunning) {
        return [PSCustomObject]@{
            MhisLoggedIn = $false
            AgentState   = 'LOGGED_OUT'
            ReasonCode   = 'MHIS_PROCESS_NOT_RUNNING'
            ReasonText   = 'MHIS(MiPlatform330) 프로그램이 실행되어 있지 않습니다.'
        }
    }

    $visibleMain = [bool]$Snapshot.HasVisibleMainWindow
    if (-not $visibleMain) {
        return [PSCustomObject]@{
            MhisLoggedIn = $false
            AgentState   = 'LOGGED_OUT'
            ReasonCode   = 'MHIS_WINDOW_NOT_VISIBLE'
            ReasonText   = 'MHIS 메인 창이 화면에 보이지 않습니다.'
        }
    }

    $authBlockPatterns = @(
        '로그인',
        'Login',
        '공동인증서',
        '공인인증서',
        '인증서 선택',
        'XecureWeb',
        '세션이 만료',
        '세션만료',
        '자동 로그아웃',
        '비밀번호 변경'
    )

    $modalTitles = @()
    if ($Snapshot.PSObject.Properties['ModalTitles'] -and $null -ne $Snapshot.ModalTitles) {
        $modalTitles = @($Snapshot.ModalTitles | ForEach-Object { [string]$_ })
    }
    foreach ($modal in $modalTitles) {
        foreach ($pat in $authBlockPatterns) {
            if ($modal -match [regex]::Escape($pat)) {
                return [PSCustomObject]@{
                    MhisLoggedIn = $false
                    AgentState   = 'LOGGED_OUT'
                    ReasonCode   = 'MHIS_AUTH_DIALOG_ACTIVE'
                    ReasonText   = "MHIS 로그인 또는 인증 창이 열려 있습니다 ($modal)."
                }
            }
        }
    }

    $mainTitle = if ($Snapshot.PSObject.Properties['MainWindowTitle']) { [string]$Snapshot.MainWindowTitle } else { '' }
    if ($mainTitle -match '로그인|Login') {
        return [PSCustomObject]@{
            MhisLoggedIn = $false
            AgentState   = 'LOGGED_OUT'
            ReasonCode   = 'MHIS_LOGIN_SCREEN'
            ReasonText   = 'MHIS가 아직 로그인 화면 상태입니다.'
        }
    }

    $width = if ($Snapshot.PSObject.Properties['MainWindowWidth'] -and $null -ne $Snapshot.MainWindowWidth) { [int]$Snapshot.MainWindowWidth } else { 0 }
    $height = if ($Snapshot.PSObject.Properties['MainWindowHeight'] -and $null -ne $Snapshot.MainWindowHeight) { [int]$Snapshot.MainWindowHeight } else { 0 }
    if ($width -gt 0 -and $height -gt 0 -and ($width -lt 640 -or $height -lt 420)) {
        return [PSCustomObject]@{
            MhisLoggedIn = $false
            AgentState   = 'LOGGED_OUT'
            ReasonCode   = 'MHIS_SPLASH_OR_LOGIN_SIZE'
            ReasonText   = 'MHIS 창 크기가 메인 업무 화면보다 작습니다(로그인 전 창으로 감지됨).'
        }
    }

    $uiLabels = @()
    if ($Snapshot.PSObject.Properties['VisibleUiLabels'] -and $null -ne $Snapshot.VisibleUiLabels) {
        $uiLabels = @($Snapshot.VisibleUiLabels | ForEach-Object { [string]$_ })
    }

    $workspaceKeywords = @('통계및지표', '사례관리', '의뢰·연계관리', '정신건강증진', '유틸리티', '로그아웃', '열린창닫기')
    $matchedWorkspaceCue = $false
    foreach ($lbl in $uiLabels) {
        $normLbl = [regex]::Replace([string]$lbl, '\s+', '')
        foreach ($kw in $workspaceKeywords) {
            $normKw = [regex]::Replace([string]$kw, '\s+', '')
            if ($lbl.Contains($kw) -or ((-not [string]::IsNullOrEmpty($normKw)) -and $normLbl.Contains($normKw))) {
                $matchedWorkspaceCue = $true
                break
            }
        }
        if ($matchedWorkspaceCue) { break }
    }

    $hasLoginInputOnly = $false
    if (-not $matchedWorkspaceCue -and $uiLabels.Count -gt 0) {
        foreach ($lbl in $uiLabels) {
            if ($lbl -match '아이디|비밀번호|인증서 로그인|공동인증') {
                $hasLoginInputOnly = $true
                break
            }
        }
    }

    if ($hasLoginInputOnly) {
        return [PSCustomObject]@{
            MhisLoggedIn = $false
            AgentState   = 'LOGGED_OUT'
            ReasonCode   = 'MHIS_LOGIN_CONTROLS_DETECTED'
            ReasonText   = 'MHIS 로그인 입력 화면이 감지되었습니다. 먼저 로그인해 주세요.'
        }
    }

    $uiaUnavailable = if ($Snapshot.PSObject.Properties['UiaTreeUnavailable']) { [bool]$Snapshot.UiaTreeUnavailable } else { $false }
    if (-not $matchedWorkspaceCue -and -not $uiaUnavailable) {
        return [PSCustomObject]@{
            MhisLoggedIn = $false
            AgentState   = 'LOGGED_OUT'
            ReasonCode   = 'MHIS_WORKSPACE_MENU_NOT_FOUND'
            ReasonText   = 'MHIS 업무 메뉴(통계및지표·사례관리)가 확인되지 않아 미로그인 상태로 판정했습니다.'
        }
    }

    return [PSCustomObject]@{
        MhisLoggedIn = $true
        AgentState   = 'CONNECTED'
        ReasonCode   = 'MHIS_LOGGED_IN'
        ReasonText   = 'MHIS(MiPlatform330) 로그인 상태가 확인되었습니다.'
    }
}

function Test-UserInputInterference {
    param(
        [Parameter(Mandatory = $true)]$Baseline,
        [Parameter(Mandatory = $true)]$Current,
        [int]$CursorTolerancePx = 12
    )

    if ($Current.PSObject.Properties['EscapePressed'] -and [bool]$Current.EscapePressed) {
        return [PSCustomObject]@{
            Interrupted = $true
            ReasonCode  = 'USER_PRESSED_ESC'
            Message     = '사용자가 ESC 키를 눌러 자동 수집을 즉시 중단했습니다.'
        }
    }

    $dx = [Math]::Abs([int]$Current.CursorX - [int]$Baseline.CursorX)
    $dy = [Math]::Abs([int]$Current.CursorY - [int]$Baseline.CursorY)
    if ($dx -gt $CursorTolerancePx -or $dy -gt $CursorTolerancePx) {
        return [PSCustomObject]@{
            Interrupted = $true
            ReasonCode  = 'USER_MOUSE_MOVED'
            Message     = '사용자가 마우스를 움직여 자동 수집을 즉시 중단했습니다.'
        }
    }

    if ($Baseline.PSObject.Properties['LastInputTick'] -and $Current.PSObject.Properties['LastInputTick'] -and $null -ne $Baseline.LastInputTick -and $null -ne $Current.LastInputTick) {
        $baseTick = [int64]$Baseline.LastInputTick
        $curTick = [int64]$Current.LastInputTick
        $tickDelta = ($curTick - $baseTick) -band 0xFFFFFFFFL
        if ($tickDelta -gt 0 -and $tickDelta -lt 0x80000000L) {
            return [PSCustomObject]@{
                Interrupted = $true
                ReasonCode  = 'USER_INPUT_DETECTED'
                Message     = '사용자의 키보드 또는 마우스 입력이 감지되어 자동 수집을 즉시 중단했습니다.'
            }
        }
    }

    if ($Current.PSObject.Properties['ForegroundAllowed'] -and (-not [bool]$Current.ForegroundAllowed)) {
        $fgTitle = if ($Current.PSObject.Properties['ForegroundTitle']) { [string]$Current.ForegroundTitle } else { '다른 창' }
        return [PSCustomObject]@{
            Interrupted = $true
            ReasonCode  = 'FOREGROUND_WINDOW_CHANGED'
            Message     = "사용자가 다른 창($fgTitle)을 활성화하여 자동 수집을 즉시 중단했습니다."
        }
    }

    return [PSCustomObject]@{
        Interrupted = $false
        ReasonCode  = 'NONE'
        Message     = ''
    }
}

function Test-BytePatternContainsAsciiOrUtf16 {
    param(
        [byte[]]$Bytes,
        [string]$Keyword
    )
    $asciiText = [System.Text.Encoding]::ASCII.GetString($Bytes)
    if ($asciiText.IndexOf($Keyword, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        return $true
    }
    $utf16Text = [System.Text.Encoding]::Unicode.GetString($Bytes)
    if ($utf16Text.IndexOf($Keyword, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        return $true
    }
    return $false
}

function Get-ZipEntryXmlText {
    param(
        [System.IO.Compression.ZipArchive]$Archive,
        [string]$EntryPath
    )
    $entry = $Archive.GetEntry($EntryPath)
    if ($null -eq $entry) {
        return $null
    }
    $stream = $entry.Open()
    try {
        $reader = [System.IO.StreamReader]::new($stream, [System.Text.Encoding]::UTF8, $true)
        try {
            return $reader.ReadToEnd()
        } finally {
            $reader.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

function Test-ConvertedSlotXlsx {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string]$Slot,
        [double]$ExpectedRowHeightPt = 15.0
    )

    $registry = Get-MhisStatsSlotRegistry
    $slotSpec = $registry | Where-Object { $_.Slot -eq $Slot } | Select-Object -First 1
    if ($null -eq $slotSpec) {
        return [PSCustomObject]@{
            Ok      = $false
            Code    = 'INVALID_SLOT_NAME'
            Message = "허용되지 않은 슬롯 이름입니다: $Slot"
        }
    }

    if (-not [System.IO.File]::Exists($FilePath)) {
        return [PSCustomObject]@{
            Ok      = $false
            Code    = 'FILE_NOT_FOUND'
            Message = "변환된 파일이 존재하지 않습니다: $FilePath"
        }
    }

    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    if ($null -eq $bytes -or $bytes.Length -lt 4) {
        return [PSCustomObject]@{
            Ok      = $false
            Code    = 'EMPTY_FILE'
            Message = '변환된 파일이 비어 있습니다.'
        }
    }

    if ($bytes[0] -eq 0xD0 -and $bytes[1] -eq 0xCF -and $bytes[2] -eq 0x11 -and $bytes[3] -eq 0xE0) {
        $encMarkers = @('EncryptedPackage', 'EncryptionInfo', 'VelvetSweatshop', 'Cryptographic')
        foreach ($marker in $encMarkers) {
            if (Test-BytePatternContainsAsciiOrUtf16 -Bytes $bytes -Keyword $marker) {
                return [PSCustomObject]@{
                    Ok      = $false
                    Code    = 'PASSWORD_REQUIRED'
                    Message = '파일에 암호가 걸려 있어 암호 해제가 필요합니다(파일 암호는 MHIS 계정 아이디입니다).'
                }
            }
        }
        return [PSCustomObject]@{
            Ok      = $false
            Code    = 'UNCONVERTED_LEGACY_XLS'
            Message = '구형 .xls(OLE2) 형식입니다. 통합 문서(.xlsx) 변환이 완료되지 않았습니다.'
        }
    }

    $headLen = [Math]::Min($bytes.Length, 512)
    $headText = [System.Text.Encoding]::UTF8.GetString($bytes, 0, $headLen).TrimStart()
    if ($headText -match '^(?i)(<html|<!doctype|<table|<meta|<\?xml[^>]*>\s*<(?!(Types|workbook)))') {
        return [PSCustomObject]@{
            Ok      = $false
            Code    = 'UNCONVERTED_HTML_XLS'
            Message = 'MHIS 원본 HTML 표(.xls) 형식입니다. Excel 통합 문서(.xlsx) 변환이 완료되지 않았습니다.'
        }
    }

    if (-not ($bytes[0] -eq 0x50 -and $bytes[1] -eq 0x4B -and $bytes[2] -eq 0x03 -and $bytes[3] -eq 0x04)) {
        return [PSCustomObject]@{
            Ok      = $false
            Code    = 'NOT_OOXML_ZIP'
            Message = '유효한 Excel 통합 문서(.xlsx) 파일이 아닙니다.'
        }
    }

    $memStream = [System.IO.MemoryStream]::new($bytes, $false)
    try {
        try {
            $zip = [System.IO.Compression.ZipArchive]::new($memStream, [System.IO.Compression.ZipArchiveMode]::Read)
        } catch {
            return [PSCustomObject]@{
                Ok      = $false
                Code    = 'CORRUPTED_XLSX_ZIP'
                Message = "손상된 .xlsx 압축 구조입니다: $($_.Exception.Message)"
            }
        }

        try {
            $contentTypesXml = Get-ZipEntryXmlText -Archive $zip -EntryPath '[Content_Types].xml'
            $workbookXmlText = Get-ZipEntryXmlText -Archive $zip -EntryPath 'xl/workbook.xml'
            if ([string]::IsNullOrWhiteSpace($contentTypesXml) -or [string]::IsNullOrWhiteSpace($workbookXmlText)) {
                return [PSCustomObject]@{
                    Ok      = $false
                    Code    = 'INVALID_OOXML_STRUCTURE'
                    Message = '.xlsx 내부 필수 구성([Content_Types].xml 또는 xl/workbook.xml)이 누락되었습니다.'
                }
            }

            $wbXml = [xml]$workbookXmlText
            $sheetNodes = $wbXml.SelectNodes('//*[local-name()="sheet"]')
            $sheetNames = @()
            foreach ($sn in $sheetNodes) {
                $nameAttr = $sn.GetAttribute('name')
                if (-not [string]::IsNullOrWhiteSpace($nameAttr)) {
                    $sheetNames += $nameAttr
                }
            }
            if ($sheetNames.Count -eq 0) {
                return [PSCustomObject]@{
                    Ok      = $false
                    Code    = 'NO_WORKSHEETS'
                    Message = '.xlsx 파일 안에 시트가 하나도 없습니다.'
                }
            }

            $sharedStrings = @()
            $ssXmlText = Get-ZipEntryXmlText -Archive $zip -EntryPath 'xl/sharedStrings.xml'
            if (-not [string]::IsNullOrWhiteSpace($ssXmlText)) {
                $ssXml = [xml]$ssXmlText
                $siNodes = $ssXml.SelectNodes('//*[local-name()="si"]')
                foreach ($si in $siNodes) {
                    $tNodes = $si.SelectNodes('.//*[local-name()="t"]')
                    $parts = @()
                    foreach ($tn in $tNodes) {
                        $parts += $tn.InnerText
                    }
                    $sharedStrings += ($parts -join '')
                }
            }

            $sheetEntries = @($zip.Entries | Where-Object { $_.FullName -match '^xl/worksheets/sheet\d+\.xml$' })
            if ($sheetEntries.Count -eq 0) {
                return [PSCustomObject]@{
                    Ok      = $false
                    Code    = 'NO_WORKSHEET_XML'
                    Message = '.xlsx 파일 안에 워크시트 데이터(xl/worksheets/sheet*.xml)가 없습니다.'
                }
            }

            $minTolerance = $ExpectedRowHeightPt - 0.5
            $maxTolerance = $ExpectedRowHeightPt + 0.5
            $totalCheckedRows = 0
            $sampleCellTexts = [System.Collections.Generic.List[string]]::new()

            foreach ($sheetEntry in $sheetEntries) {
                $wsXmlText = Get-ZipEntryXmlText -Archive $zip -EntryPath $sheetEntry.FullName
                if ([string]::IsNullOrWhiteSpace($wsXmlText)) { continue }
                $wsXml = [xml]$wsXmlText

                $defaultRowHeight = -1.0
                $formatPr = $wsXml.SelectSingleNode('//*[local-name()="sheetFormatPr"]')
                if ($null -ne $formatPr) {
                    $defHtAttr = $formatPr.GetAttribute('defaultRowHeight')
                    $parsedDef = 0.0
                    if (-not [string]::IsNullOrWhiteSpace($defHtAttr) -and [double]::TryParse($defHtAttr, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsedDef)) {
                        $defaultRowHeight = $parsedDef
                    }
                }

                $rowNodes = $wsXml.SelectNodes('//*[local-name()="sheetData"]/*[local-name()="row"]')
                $rowIdx = 0
                foreach ($rowNode in $rowNodes) {
                    $rowIdx += 1
                    $totalCheckedRows += 1
                    $htAttr = $rowNode.GetAttribute('ht')
                    if (-not [string]::IsNullOrWhiteSpace($htAttr)) {
                        $htVal = 0.0
                        if (-not [double]::TryParse($htAttr, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$htVal)) {
                            return [PSCustomObject]@{
                                Ok      = $false
                                Code    = 'INVALID_ROW_HEIGHT_VALUE'
                                Message = "행 높이 값($htAttr)을 숫자로 읽을 수 없습니다."
                            }
                        }
                        if ($htVal -lt $minTolerance -or $htVal -gt $maxTolerance) {
                            return [PSCustomObject]@{
                                Ok      = $false
                                Code    = 'ROW_HEIGHT_NOT_NORMALIZED'
                                Message = "행 높이가 ${ExpectedRowHeightPt}로 정규화되지 않았습니다 (실측 행 높이: ${htVal}pt)."
                            }
                        }
                    } else {
                        if ($defaultRowHeight -lt $minTolerance -or $defaultRowHeight -gt $maxTolerance) {
                            return [PSCustomObject]@{
                                Ok      = $false
                                Code    = 'ROW_HEIGHT_NOT_NORMALIZED'
                                Message = "행 높이 ${ExpectedRowHeightPt} 정규화 속성이 누락되었습니다."
                            }
                        }
                    }

                    if ($rowIdx -le 10) {
                        $cellNodes = $rowNode.SelectNodes('./*[local-name()="c"]')
                        foreach ($cNode in $cellNodes) {
                            $cellType = $cNode.GetAttribute('t')
                            $cellVal = ''
                            if ($cellType -eq 's') {
                                $vNode = $cNode.SelectSingleNode('./*[local-name()="v"]')
                                $ssIdx = 0
                                if ($null -ne $vNode -and [int]::TryParse($vNode.InnerText, [ref]$ssIdx) -and $ssIdx -ge 0 -and $ssIdx -lt $sharedStrings.Count) {
                                    $cellVal = $sharedStrings[$ssIdx]
                                }
                            } elseif ($cellType -eq 'inlineStr') {
                                $tNodes = $cNode.SelectNodes('.//*[local-name()="t"]')
                                $parts = @()
                                foreach ($tn in $tNodes) { $parts += $tn.InnerText }
                                $cellVal = $parts -join ''
                            } else {
                                $vNode = $cNode.SelectSingleNode('./*[local-name()="v"]')
                                if ($null -ne $vNode) {
                                    $cellVal = $vNode.InnerText
                                }
                            }
                            if (-not [string]::IsNullOrWhiteSpace($cellVal)) {
                                $normalizedText = ($cellVal -replace '\s+', '')
                                [void]$sampleCellTexts.Add($normalizedText)
                            }
                        }
                    }
                }
            }

            if ($totalCheckedRows -eq 0) {
                return [PSCustomObject]@{
                    Ok      = $false
                    Code    = 'EMPTY_WORKSHEET_ROWS'
                    Message = '.xlsx 워크시트에 행 데이터가 없습니다.'
                }
            }

            $sheetMatched = $false
            foreach ($sn in $sheetNames) {
                foreach ($kw in $slotSpec.ExpectedSheetKeywords) {
                    if ($sn.IndexOf($kw, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                        $sheetMatched = $true
                        break
                    }
                }
                if ($sheetMatched) { break }
            }

            $columnsMatched = $true
            foreach ($group in $slotSpec.RequiredColumnGroups) {
                $groupHit = $false
                foreach ($candidateTitle in $group) {
                    $cleanCandidate = ($candidateTitle -replace '\s+', '')
                    foreach ($cellText in $sampleCellTexts) {
                        if ($cellText.IndexOf($cleanCandidate, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                            $groupHit = $true
                            break
                        }
                    }
                    if ($groupHit) { break }
                }
                if (-not $groupHit) {
                    $columnsMatched = $false
                    break
                }
            }

            if (-not $sheetMatched -and -not $columnsMatched) {
                $joinedSheets = $sheetNames -join ', '
                return [PSCustomObject]@{
                    Ok      = $false
                    Code    = 'SLOT_SCHEMA_MISMATCH'
                    Message = "$Slot 슬롯의 기대 시트명 또는 핵심 머리글 열이 확인되지 않았습니다 (실제 시트: $joinedSheets)."
                }
            }

            return [PSCustomObject]@{
                Ok          = $true
                Code        = 'VERIFIED'
                Message     = '통합 문서(.xlsx) 변환 및 행 높이 15 정규화 검증 통과'
                SizeBytes   = $bytes.Length
                SheetNames  = $sheetNames
                CheckedRows = $totalCheckedRows
            }
        } finally {
            $zip.Dispose()
        }
    } finally {
        $memStream.Dispose()
    }
}

function Build-MhisHeartbeatRequest {
    param(
        [Parameter(Mandatory = $true)][string]$BaseUrl,
        [Parameter(Mandatory = $true)][string]$AgentToken,
        [Parameter(Mandatory = $true)][ValidateSet('CONNECTED', 'LOGGED_OUT', 'OFFLINE')][string]$State,
        [Parameter(Mandatory = $true)][bool]$MhisLoggedIn
    )
    $cleanBase = $BaseUrl.TrimEnd('/')
    $payload = [ordered]@{
        state        = $State
        mhisLoggedIn = $MhisLoggedIn
    }
    return [PSCustomObject]@{
        Method      = 'POST'
        Url         = "$cleanBase/agent/heartbeat"
        Headers     = @{
            'x-mhis-agent-token' = $AgentToken
        }
        ContentType = 'application/json'
        JsonBody    = ($payload | ConvertTo-Json -Depth 5 -Compress)
        BodyBytes   = $null
    }
}

function Build-MhisPopRequest {
    param(
        [Parameter(Mandatory = $true)][string]$BaseUrl,
        [Parameter(Mandatory = $true)][string]$AgentToken
    )
    $cleanBase = $BaseUrl.TrimEnd('/')
    return [PSCustomObject]@{
        Method      = 'POST'
        Url         = "$cleanBase/agent/pop"
        Headers     = @{
            'x-mhis-agent-token' = $AgentToken
        }
        ContentType = $null
        JsonBody    = $null
        BodyBytes   = $null
    }
}

function Build-MhisUploadRequest {
    param(
        [Parameter(Mandatory = $true)][string]$BaseUrl,
        [Parameter(Mandatory = $true)][string]$AgentToken,
        [Parameter(Mandatory = $true)][string]$QueueId,
        [Parameter(Mandatory = $true)][string]$ReportToken,
        [Parameter(Mandatory = $true)][string]$Slot,
        [Parameter(Mandatory = $true)][string]$FileName,
        [Parameter(Mandatory = $true)][byte[]]$FileBytes
    )
    $cleanBase = $BaseUrl.TrimEnd('/')
    return [PSCustomObject]@{
        Method      = 'POST'
        Url         = "$cleanBase/agent/upload"
        Headers     = @{
            'x-mhis-agent-token'  = $AgentToken
            'x-mhis-queue-id'     = $QueueId
            'x-mhis-report-token' = $ReportToken
            'x-mhis-slot'         = [System.Uri]::EscapeDataString($Slot)
            'x-mhis-filename'     = [System.Uri]::EscapeDataString($FileName)
        }
        ContentType = 'application/octet-stream'
        JsonBody    = $null
        BodyBytes   = $FileBytes
    }
}

function Build-MhisReportRequest {
    param(
        [Parameter(Mandatory = $true)][string]$BaseUrl,
        [Parameter(Mandatory = $true)][string]$AgentToken,
        [Parameter(Mandatory = $true)][string]$QueueId,
        [Parameter(Mandatory = $true)][string]$ReportToken,
        [hashtable]$SlotResults = $null,
        [bool]$ProgressOnly = $false,
        [string]$Outcome = '',
        [string]$FailureReason = ''
    )
    $cleanBase = $BaseUrl.TrimEnd('/')
    $payload = [ordered]@{
        queueId     = $QueueId
        reportToken = $ReportToken
    }
    if ($ProgressOnly) {
        $payload['progressOnly'] = $true
    }
    if (-not [string]::IsNullOrWhiteSpace($Outcome)) {
        $payload['outcome'] = $Outcome
    }
    if (-not [string]::IsNullOrWhiteSpace($FailureReason)) {
        $payload['failureReason'] = $FailureReason
    }
    if ($null -ne $SlotResults -and $SlotResults.Count -gt 0) {
        $payload['slotResults'] = $SlotResults
    }

    return [PSCustomObject]@{
        Method      = 'POST'
        Url         = "$cleanBase/agent/report"
        Headers     = @{
            'x-mhis-agent-token' = $AgentToken
        }
        ContentType = 'application/json'
        JsonBody    = ($payload | ConvertTo-Json -Depth 10 -Compress)
        BodyBytes   = $null
    }
}

function Invoke-MhisApiRequest {
    param(
        [Parameter(Mandatory = $true)]$RequestSpec,
        [int]$TimeoutSeconds = 30
    )

    $handler = [System.Net.Http.HttpClientHandler]::new()
    $client = [System.Net.Http.HttpClient]::new($handler)
    try {
        $client.Timeout = [System.TimeSpan]::FromSeconds($TimeoutSeconds)
        $httpMethod = [System.Net.Http.HttpMethod]::new([string]$RequestSpec.Method)
        $msg = [System.Net.Http.HttpRequestMessage]::new($httpMethod, [string]$RequestSpec.Url)
        try {
            foreach ($key in $RequestSpec.Headers.Keys) {
                [void]$msg.Headers.TryAddWithoutValidation([string]$key, [string]$RequestSpec.Headers[$key])
            }

            if ($null -ne $RequestSpec.BodyBytes) {
                $byteContent = [System.Net.Http.ByteArrayContent]::new([byte[]]$RequestSpec.BodyBytes)
                $byteContent.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::new('application/octet-stream')
                $msg.Content = $byteContent
            } elseif ($null -ne $RequestSpec.JsonBody) {
                $msg.Content = [System.Net.Http.StringContent]::new(
                    [string]$RequestSpec.JsonBody,
                    [System.Text.Encoding]::UTF8,
                    'application/json'
                )
            } else {
                $msg.Content = [System.Net.Http.ByteArrayContent]::new([byte[]]@())
            }

            $resp = $client.SendAsync($msg).GetAwaiter().GetResult()
            try {
                $statusCode = [int]$resp.StatusCode
                $respBytes = $resp.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
                $respText = if ($null -ne $respBytes -and $respBytes.Length -gt 0) {
                    [System.Text.Encoding]::UTF8.GetString($respBytes)
                } else {
                    ''
                }
                $parsedBody = $null
                if (-not [string]::IsNullOrWhiteSpace($respText)) {
                    try {
                        $parsedBody = $respText | ConvertFrom-Json
                    } catch {
                        $parsedBody = $null
                    }
                }
                return [PSCustomObject]@{
                    Ok         = ($statusCode -ge 200 -and $statusCode -lt 300)
                    StatusCode = $statusCode
                    RawBody    = $respText
                    Body       = $parsedBody
                }
            } finally {
                $resp.Dispose()
            }
        } finally {
            $msg.Dispose()
        }
    } finally {
        $client.Dispose()
        $handler.Dispose()
    }
}

function Remove-CollectorTempFileSafe {
    param([string]$PathToDelete)
    if ([string]::IsNullOrWhiteSpace($PathToDelete)) {
        return
    }
    try {
        if ([System.IO.File]::Exists($PathToDelete)) {
            [System.IO.File]::Delete($PathToDelete)
        } elseif ([System.IO.Directory]::Exists($PathToDelete)) {
            [System.IO.Directory]::Delete($PathToDelete, $true)
        }
    } catch {
    }
}

function Format-SlotFailureReason {
    param(
        [Parameter(Mandatory = $true)][string]$Slot,
        [Parameter(Mandatory = $true)][string]$Step,
        [Parameter(Mandatory = $true)][string]$Notice
    )
    $cleanStep = if ([string]::IsNullOrWhiteSpace($Step)) { '수집 처리' } else { $Step.Trim() }
    $cleanNotice = if ([string]::IsNullOrWhiteSpace($Notice)) { '원인 미상 오류' } else { $Notice.Trim() }
    return "[$Slot | 단계: $cleanStep] 안내 문구: $cleanNotice"
}

function Invoke-MhisCollectorCycle {
    param(
        [Parameter(Mandatory = $true)]$Config,
        [Parameter(Mandatory = $true)]$PlatformAdapter,
        [scriptblock]$InvokeApi = ${function:Invoke-MhisApiRequest}
    )

    $windowSnapshot = & $PlatformAdapter.GetMhisWindowSnapshot $Config
    $loginStatus = Test-MhisLoginSnapshot -Snapshot $windowSnapshot

    $hbReq = Build-MhisHeartbeatRequest `
        -BaseUrl $Config.ServerBaseUrl `
        -AgentToken $Config.AgentToken `
        -State $loginStatus.AgentState `
        -MhisLoggedIn $loginStatus.MhisLoggedIn
    $hbRes = & $InvokeApi $hbReq
    if (-not $hbRes.Ok) {
        $errCode = if ($null -ne $hbRes.Body -and $hbRes.Body.PSObject.Properties['code']) { [string]$hbRes.Body.code } else { "HTTP_$($hbRes.StatusCode)" }
        throw (New-CollectorError -Code 'HEARTBEAT_FAILED' -Message "의뢰대장 서버 Heartbeat 전송 실패 ($errCode)")
    }

    if (-not $loginStatus.MhisLoggedIn) {
        return [PSCustomObject]@{
            Processed    = $false
            Phase        = 'IDLE_NOT_LOGGED_IN'
            AgentState   = $loginStatus.AgentState
            MhisLoggedIn = $false
            ReasonCode   = $loginStatus.ReasonCode
            ReasonText   = $loginStatus.ReasonText
            QueueId      = $null
        }
    }

    $popReq = Build-MhisPopRequest -BaseUrl $Config.ServerBaseUrl -AgentToken $Config.AgentToken
    $popRes = & $InvokeApi $popReq
    if (-not $popRes.Ok) {
        throw (New-CollectorError -Code 'POP_FAILED' -Message "작업 조회(/agent/pop) 실패 (HTTP $($popRes.StatusCode))")
    }

    $item = if ($null -ne $popRes.Body -and $popRes.Body.PSObject.Properties['item']) { $popRes.Body.item } else { $null }
    if ($null -eq $item) {
        return [PSCustomObject]@{
            Processed    = $false
            Phase        = 'NO_DUE_JOB'
            AgentState   = 'CONNECTED'
            MhisLoggedIn = $true
            ReasonCode   = 'QUEUE_EMPTY'
            ReasonText   = '대기 중인 통계 수집 작업이 없습니다.'
            QueueId      = $null
        }
    }

    $queueId = [string]$item.queueId
    $reportToken = [string]$item.reportToken
    $jobType = if ($item.PSObject.Properties['jobType'] -and -not [string]::IsNullOrWhiteSpace([string]$item.jobType)) {
        [string]$item.jobType
    } elseif ($null -ne $item.payload -and $item.payload.PSObject.Properties['jobType']) {
        [string]$item.payload.jobType
    } else {
        'INTAKE_TRANSFER'
    }

    if ($jobType -ne 'STATS_DOWNLOAD') {
        $unlockReq = Build-MhisReportRequest `
            -BaseUrl $Config.ServerBaseUrl `
            -AgentToken $Config.AgentToken `
            -QueueId $queueId `
            -ReportToken $reportToken `
            -Outcome 'FAILED_BEFORE_SAVE' `
            -FailureReason '통계 5종 전용 수집기가 접수상담 전송 작업을 수신하여 저장 전 안전 반환했습니다.'
        [void](& $InvokeApi $unlockReq)
        return [PSCustomObject]@{
            Processed    = $false
            Phase        = 'UNSUPPORTED_JOB_RETURNED'
            AgentState   = 'CONNECTED'
            MhisLoggedIn = $true
            ReasonCode   = 'UNSUPPORTED_JOB_TYPE'
            ReasonText   = "지원하지 않는 작업 종류($jobType)를 안전 반환했습니다."
            QueueId      = $queueId
        }
    }

    $startDate = [string]$item.payload.startDate
    $endDate = [string]$item.payload.endDate
    $slotRegistry = Get-MhisStatsSlotRegistry
    $jobWorkDir = [System.IO.Path]::Combine($Config.WorkTempDir, $queueId)
    [void][System.IO.Directory]::CreateDirectory($jobWorkDir)

    $uploadedSlots = [System.Collections.Generic.List[object]]::new()
    $slotResults = @{}
    $bannerShown = $false
    $priorForegroundWindow = $null
    $hasPriorForeground = $false

    try {
        if ($null -ne $PlatformAdapter.PSObject.Properties['CaptureForegroundWindow'] -and $null -ne $PlatformAdapter.CaptureForegroundWindow) {
            $priorForegroundWindow = & $PlatformAdapter.CaptureForegroundWindow
            $hasPriorForeground = ($null -ne $priorForegroundWindow)
        }

        & $PlatformAdapter.ShowWorkingNotice "MHIS 창이 앞으로 올라옵니다. 끝날 때까지 마우스·키보드를 건드리지 마세요. ($startDate ~ $endDate)"
        $bannerShown = $true

        if ($null -ne $PlatformAdapter.PSObject.Properties['ActivateMhisWindow'] -and $null -ne $PlatformAdapter.ActivateMhisWindow) {
            $activation = & $PlatformAdapter.ActivateMhisWindow $Config
            if ($null -eq $activation -or (-not [bool]$activation.Ok)) {
                $firstSlotName = $slotRegistry[0].Slot
                $actStep = if ($null -ne $activation -and $null -ne $activation.PSObject.Properties['Step'] -and -not [string]::IsNullOrWhiteSpace([string]$activation.Step)) {
                    [string]$activation.Step
                } else {
                    'MHIS 전면 전환'
                }
                $actReason = if ($null -ne $activation -and $null -ne $activation.PSObject.Properties['ReasonText'] -and -not [string]::IsNullOrWhiteSpace([string]$activation.ReasonText)) {
                    [string]$activation.ReasonText
                } elseif ($null -ne $activation -and $null -ne $activation.PSObject.Properties['Notice'] -and -not [string]::IsNullOrWhiteSpace([string]$activation.Notice)) {
                    [string]$activation.Notice
                } else {
                    'MHIS(MiPlatform330) 창을 전면으로 전환하지 못했습니다.'
                }
                $formattedReason = Format-SlotFailureReason -Slot $firstSlotName -Step $actStep -Notice $actReason
                $slotResults[$firstSlotName] = @{
                    status        = 'FAILED'
                    failureReason = $formattedReason
                }
                $failReq = Build-MhisReportRequest `
                    -BaseUrl $Config.ServerBaseUrl `
                    -AgentToken $Config.AgentToken `
                    -QueueId $queueId `
                    -ReportToken $reportToken `
                    -SlotResults $slotResults `
                    -FailureReason $formattedReason
                $failRes = & $InvokeApi $failReq
                $finalStatus = if ($null -ne $failRes.Body -and $null -ne $failRes.Body.job) { [string]$failRes.Body.job.status } else { 'FAILED' }
                return [PSCustomObject]@{
                    Processed       = $true
                    Halted          = $true
                    UserInterrupted = $false
                    Phase           = 'HALTED_ON_FOREGROUND_ACTIVATION_FAILURE'
                    QueueId         = $queueId
                    FailedSlot      = $firstSlotName
                    FailedStep      = $actStep
                    FailureReason   = $formattedReason
                    UploadedSlots   = @($uploadedSlots)
                    ServerJobStatus = $finalStatus
                }
            }
        }

        & $PlatformAdapter.UpdateWorkingNotice "MHIS 통계 자동 수집 중 ($startDate ~ $endDate) - 끝날 때까지 마우스·키보드를 건드리지 마세요."
        $inputBaseline = & $PlatformAdapter.CaptureInputBaseline

        foreach ($slotSpec in $slotRegistry) {
            $slotName = $slotSpec.Slot
            $rawPathsToClean = [System.Collections.Generic.List[string]]::new()
            $targetXlsxPath = [System.IO.Path]::Combine($jobWorkDir, "$slotName.xlsx")
            [void]$rawPathsToClean.Add($targetXlsxPath)

            try {
                & $PlatformAdapter.UpdateWorkingNotice "[$($slotSpec.Order)/5] $slotName ($($slotSpec.ScreenNumber)번 화면) 수집 중... 창을 건드리면 즉시 중단됩니다."

                $currentInput = & $PlatformAdapter.ReadCurrentInputState $inputBaseline
                $interference = Test-UserInputInterference -Baseline $inputBaseline -Current $currentInput
                if ($interference.Interrupted) {
                    $formattedReason = Format-SlotFailureReason -Slot $slotName -Step '사용자 조작 감지' -Notice $interference.Message
                    $slotResults[$slotName] = @{
                        status        = 'FAILED'
                        failureReason = $formattedReason
                    }
                    $abortReq = Build-MhisReportRequest `
                        -BaseUrl $Config.ServerBaseUrl `
                        -AgentToken $Config.AgentToken `
                        -QueueId $queueId `
                        -ReportToken $reportToken `
                        -SlotResults $slotResults `
                        -FailureReason $formattedReason
                    $abortRes = & $InvokeApi $abortReq
                    $finalStatus = if ($null -ne $abortRes.Body -and $null -ne $abortRes.Body.job) { [string]$abortRes.Body.job.status } else { 'FAILED' }
                    return [PSCustomObject]@{
                        Processed       = $true
                        Halted          = $true
                        UserInterrupted = $true
                        Phase           = 'HALTED_USER_INTERRUPTED'
                        QueueId         = $queueId
                        FailedSlot      = $slotName
                        FailedStep      = '사용자 조작 감지'
                        FailureReason   = $formattedReason
                        UploadedSlots   = @($uploadedSlots)
                        ServerJobStatus = $finalStatus
                    }
                }

                $exportOutcome = & $PlatformAdapter.ExportSlotToNormalizedXlsx ([PSCustomObject]@{
                    Config        = $Config
                    MhisAccountId = $Config.MhisAccountId
                    SlotSpec      = $slotSpec
                    StartDate     = $startDate
                    EndDate       = $endDate
                    JobWorkDir    = $jobWorkDir
                    TargetXlsx    = $targetXlsxPath
                    InputBaseline = $inputBaseline
                })

                if ($null -ne $exportOutcome.PSObject.Properties['UpdatedBaseline'] -and $null -ne $exportOutcome.UpdatedBaseline) {
                    $inputBaseline = $exportOutcome.UpdatedBaseline
                }
                if ($null -ne $exportOutcome.PSObject.Properties['RawFilePaths'] -and $null -ne $exportOutcome.RawFilePaths) {
                    foreach ($rp in $exportOutcome.RawFilePaths) {
                        if (-not [string]::IsNullOrWhiteSpace([string]$rp)) {
                            [void]$rawPathsToClean.Add([string]$rp)
                        }
                    }
                }

                if ($exportOutcome.Status -eq 'NO_DATA') {
                    $slotResults[$slotName] = @{ status = 'NO_DATA' }
                    $progReq = Build-MhisReportRequest `
                        -BaseUrl $Config.ServerBaseUrl `
                        -AgentToken $Config.AgentToken `
                        -QueueId $queueId `
                        -ReportToken $reportToken `
                        -ProgressOnly $true `
                        -SlotResults @{ $slotName = @{ status = 'NO_DATA' } }
                    $progRes = & $InvokeApi $progReq
                    if ($progRes.StatusCode -eq 409) {
                        return [PSCustomObject]@{
                            Processed       = $true
                            Halted          = $true
                            CancelledMidRun = $true
                            Phase           = 'CANCELLED_BY_SERVER'
                            QueueId         = $queueId
                            UploadedSlots   = @($uploadedSlots)
                            ServerJobStatus = 'CANCELLED'
                        }
                    }
                    continue
                }

                if ($exportOutcome.Status -eq 'USER_INTERRUPTED') {
                    $stepName = if ($exportOutcome.PSObject.Properties['Step'] -and $exportOutcome.Step) { [string]$exportOutcome.Step } else { '화면 조작' }
                    $noticeText = if ($exportOutcome.PSObject.Properties['Notice'] -and $exportOutcome.Notice) { [string]$exportOutcome.Notice } else { '사용자가 창을 건드려 즉시 중단했습니다.' }
                    $formattedReason = Format-SlotFailureReason -Slot $slotName -Step $stepName -Notice $noticeText
                    $slotResults[$slotName] = @{
                        status        = 'FAILED'
                        failureReason = $formattedReason
                    }
                    $abortReq = Build-MhisReportRequest `
                        -BaseUrl $Config.ServerBaseUrl `
                        -AgentToken $Config.AgentToken `
                        -QueueId $queueId `
                        -ReportToken $reportToken `
                        -SlotResults $slotResults `
                        -FailureReason $formattedReason
                    $abortRes = & $InvokeApi $abortReq
                    $finalStatus = if ($null -ne $abortRes.Body -and $null -ne $abortRes.Body.job) { [string]$abortRes.Body.job.status } else { 'FAILED' }
                    return [PSCustomObject]@{
                        Processed       = $true
                        Halted          = $true
                        UserInterrupted = $true
                        Phase           = 'HALTED_USER_INTERRUPTED'
                        QueueId         = $queueId
                        FailedSlot      = $slotName
                        FailedStep      = $stepName
                        FailureReason   = $formattedReason
                        UploadedSlots   = @($uploadedSlots)
                        ServerJobStatus = $finalStatus
                    }
                }

                if ($exportOutcome.Status -eq 'PASSWORD_BLOCKED') {
                    $pwNotice = if ($exportOutcome.PSObject.Properties['Notice'] -and $exportOutcome.Notice) {
                        [string]$exportOutcome.Notice
                    } else {
                        '파일 암호 해제가 막혔습니다. 파일 암호는 MHIS 계정 아이디입니다.'
                    }
                    $pwReason = "암호 해제 실패 — MHIS 계정 입력 대기 중 ($pwNotice)"
                    $hbLogout = Build-MhisHeartbeatRequest `
                        -BaseUrl $Config.ServerBaseUrl `
                        -AgentToken $Config.AgentToken `
                        -State 'LOGGED_OUT' `
                        -MhisLoggedIn $false
                    [void](& $InvokeApi $hbLogout)

                    $pwReport = Build-MhisReportRequest `
                        -BaseUrl $Config.ServerBaseUrl `
                        -AgentToken $Config.AgentToken `
                        -QueueId $queueId `
                        -ReportToken $reportToken `
                        -ProgressOnly $true `
                        -SlotResults @{
                            $slotName = @{
                                status        = 'FAILED'
                                failureReason = $pwReason
                            }
                        }
                    $pwRes = & $InvokeApi $pwReport
                    $srvStatus = if ($null -ne $pwRes.Body -and $null -ne $pwRes.Body.job) { [string]$pwRes.Body.job.status } else { 'IN_PROGRESS' }
                    return [PSCustomObject]@{
                        Processed                = $true
                        Halted                   = $true
                        RequiresMhisAccountInput = $true
                        Phase                    = 'HALTED_AWAITING_MHIS_CREDENTIALS'
                        QueueId                  = $queueId
                        BlockedSlot              = $slotName
                        FailureReason            = $pwReason
                        UploadedSlots            = @($uploadedSlots)
                        ServerJobStatus          = $srvStatus
                    }
                }

                if ($exportOutcome.Status -ne 'EXPORTED') {
                    $stepName = if ($exportOutcome.PSObject.Properties['Step'] -and $exportOutcome.Step) { [string]$exportOutcome.Step } else { '화면 수집' }
                    $noticeText = if ($exportOutcome.PSObject.Properties['Notice'] -and $exportOutcome.Notice) { [string]$exportOutcome.Notice } else { '수집 실패' }
                    $formattedReason = Format-SlotFailureReason -Slot $slotName -Step $stepName -Notice $noticeText
                    $slotResults[$slotName] = @{
                        status        = 'FAILED'
                        failureReason = $formattedReason
                    }
                    $failReq = Build-MhisReportRequest `
                        -BaseUrl $Config.ServerBaseUrl `
                        -AgentToken $Config.AgentToken `
                        -QueueId $queueId `
                        -ReportToken $reportToken `
                        -SlotResults $slotResults `
                        -FailureReason $formattedReason
                    $failRes = & $InvokeApi $failReq
                    $finalStatus = if ($null -ne $failRes.Body -and $null -ne $failRes.Body.job) { [string]$failRes.Body.job.status } else { 'FAILED' }
                    return [PSCustomObject]@{
                        Processed       = $true
                        Halted          = $true
                        Phase           = 'HALTED_ON_SLOT_FAILURE'
                        QueueId         = $queueId
                        FailedSlot      = $slotName
                        FailedStep      = $stepName
                        FailureReason   = $formattedReason
                        UploadedSlots   = @($uploadedSlots)
                        ServerJobStatus = $finalStatus
                    }
                }

                $verification = Test-ConvertedSlotXlsx -FilePath $targetXlsxPath -Slot $slotName
                if ((-not $verification.Ok) -and ($verification.Code -eq 'PASSWORD_REQUIRED') -and (-not [string]::IsNullOrWhiteSpace($Config.MhisAccountId)) -and ($null -ne $PlatformAdapter.PSObject.Properties['UnlockEncryptedSlotXlsx']) -and ($null -ne $PlatformAdapter.UnlockEncryptedSlotXlsx)) {
                    $encryptedSourcePath = [System.IO.Path]::Combine($jobWorkDir, "enc_$slotName.xls")
                    [void]$rawPathsToClean.Add($encryptedSourcePath)
                    Copy-Item -Path $targetXlsxPath -Destination $encryptedSourcePath -Force
                    $unlockOutcome = & $PlatformAdapter.UnlockEncryptedSlotXlsx ([PSCustomObject]@{
                        EncryptedFilePath = $encryptedSourcePath
                        TargetXlsx        = $targetXlsxPath
                        Password          = $Config.MhisAccountId
                        SlotSpec          = $slotSpec
                        InputBaseline     = $inputBaseline
                    })
                    if ($null -ne $unlockOutcome -and $null -ne $unlockOutcome.PSObject.Properties['UpdatedBaseline'] -and $null -ne $unlockOutcome.UpdatedBaseline) {
                        $inputBaseline = $unlockOutcome.UpdatedBaseline
                    }
                    if ($null -ne $unlockOutcome -and $unlockOutcome.Status -eq 'EXPORTED') {
                        $verification = Test-ConvertedSlotXlsx -FilePath $targetXlsxPath -Slot $slotName
                    } elseif ($null -ne $unlockOutcome -and $null -ne $unlockOutcome.PSObject.Properties['Notice'] -and (-not [string]::IsNullOrWhiteSpace([string]$unlockOutcome.Notice))) {
                        $verification = [PSCustomObject]@{
                            Ok      = $false
                            Code    = 'PASSWORD_REQUIRED'
                            Message = [string]$unlockOutcome.Notice
                        }
                    }
                }

                if (-not $verification.Ok) {
                    if ($verification.Code -eq 'PASSWORD_REQUIRED') {
                        $pwReason = "암호 해제 실패 — MHIS 계정 입력 대기 중 ($($verification.Message))"
                        $hbLogout = Build-MhisHeartbeatRequest `
                            -BaseUrl $Config.ServerBaseUrl `
                            -AgentToken $Config.AgentToken `
                            -State 'LOGGED_OUT' `
                            -MhisLoggedIn $false
                        [void](& $InvokeApi $hbLogout)

                        $pwReport = Build-MhisReportRequest `
                            -BaseUrl $Config.ServerBaseUrl `
                            -AgentToken $Config.AgentToken `
                            -QueueId $queueId `
                            -ReportToken $reportToken `
                            -ProgressOnly $true `
                            -SlotResults @{
                                $slotName = @{
                                    status        = 'FAILED'
                                    failureReason = $pwReason
                                }
                            }
                        $pwRes = & $InvokeApi $pwReport
                        $srvStatus = if ($null -ne $pwRes.Body -and $null -ne $pwRes.Body.job) { [string]$pwRes.Body.job.status } else { 'IN_PROGRESS' }
                        return [PSCustomObject]@{
                            Processed                = $true
                            Halted                   = $true
                            RequiresMhisAccountInput = $true
                            Phase                    = 'HALTED_AWAITING_MHIS_CREDENTIALS'
                            QueueId                  = $queueId
                            BlockedSlot              = $slotName
                            FailureReason            = $pwReason
                            UploadedSlots            = @($uploadedSlots)
                            ServerJobStatus          = $srvStatus
                        }
                    }

                    $formattedReason = Format-SlotFailureReason -Slot $slotName -Step '변환 검증' -Notice $verification.Message
                    $slotResults[$slotName] = @{
                        status        = 'FAILED'
                        failureReason = $formattedReason
                    }
                    $failReq = Build-MhisReportRequest `
                        -BaseUrl $Config.ServerBaseUrl `
                        -AgentToken $Config.AgentToken `
                        -QueueId $queueId `
                        -ReportToken $reportToken `
                        -SlotResults $slotResults `
                        -FailureReason $formattedReason
                    $failRes = & $InvokeApi $failReq
                    $finalStatus = if ($null -ne $failRes.Body -and $null -ne $failRes.Body.job) { [string]$failRes.Body.job.status } else { 'FAILED' }
                    return [PSCustomObject]@{
                        Processed       = $true
                        Halted          = $true
                        Phase           = 'HALTED_ON_VERIFICATION_FAILURE'
                        QueueId         = $queueId
                        FailedSlot      = $slotName
                        FailedStep      = '변환 검증'
                        FailureReason   = $formattedReason
                        UploadedSlots   = @($uploadedSlots)
                        ServerJobStatus = $finalStatus
                    }
                }

                $fileBytes = [System.IO.File]::ReadAllBytes($targetXlsxPath)
                $uploadReq = Build-MhisUploadRequest `
                    -BaseUrl $Config.ServerBaseUrl `
                    -AgentToken $Config.AgentToken `
                    -QueueId $queueId `
                    -ReportToken $reportToken `
                    -Slot $slotName `
                    -FileName "$slotName.xlsx" `
                    -FileBytes $fileBytes
                $uploadRes = & $InvokeApi $uploadReq

                if ($uploadRes.StatusCode -eq 409) {
                    return [PSCustomObject]@{
                        Processed       = $true
                        Halted          = $true
                        CancelledMidRun = $true
                        Phase           = 'CANCELLED_BY_SERVER'
                        QueueId         = $queueId
                        UploadedSlots   = @($uploadedSlots)
                        ServerJobStatus = 'CANCELLED'
                    }
                }

                if (-not $uploadRes.Ok) {
                    $srvMsg = if ($null -ne $uploadRes.Body -and $uploadRes.Body.PSObject.Properties['message']) {
                        [string]$uploadRes.Body.message
                    } else {
                        "HTTP $($uploadRes.StatusCode)"
                    }
                    $formattedReason = Format-SlotFailureReason -Slot $slotName -Step '서버 업로드' -Notice $srvMsg
                    $slotResults[$slotName] = @{
                        status        = 'FAILED'
                        failureReason = $formattedReason
                    }
                    $failReq = Build-MhisReportRequest `
                        -BaseUrl $Config.ServerBaseUrl `
                        -AgentToken $Config.AgentToken `
                        -QueueId $queueId `
                        -ReportToken $reportToken `
                        -SlotResults $slotResults `
                        -FailureReason $formattedReason
                    $failRes = & $InvokeApi $failReq
                    $finalStatus = if ($null -ne $failRes.Body -and $null -ne $failRes.Body.job) { [string]$failRes.Body.job.status } else { 'FAILED' }
                    return [PSCustomObject]@{
                        Processed       = $true
                        Halted          = $true
                        Phase           = 'HALTED_ON_UPLOAD_FAILURE'
                        QueueId         = $queueId
                        FailedSlot      = $slotName
                        FailedStep      = '서버 업로드'
                        FailureReason   = $formattedReason
                        UploadedSlots   = @($uploadedSlots)
                        ServerJobStatus = $finalStatus
                    }
                }

                [void]$uploadedSlots.Add([PSCustomObject]@{
                    Slot      = $slotName
                    FileName  = [string]$uploadRes.Body.fileName
                    SizeBytes = [int]$uploadRes.Body.sizeBytes
                    Sha256    = [string]$uploadRes.Body.sha256
                })
            } finally {
                foreach ($p in $rawPathsToClean) {
                    Remove-CollectorTempFileSafe -PathToDelete $p
                }
            }
        }

        $completeReq = Build-MhisReportRequest `
            -BaseUrl $Config.ServerBaseUrl `
            -AgentToken $Config.AgentToken `
            -QueueId $queueId `
            -ReportToken $reportToken `
            -SlotResults $slotResults
        $completeRes = & $InvokeApi $completeReq

        if ($completeRes.StatusCode -eq 409) {
            return [PSCustomObject]@{
                Processed       = $true
                Halted          = $true
                CancelledMidRun = $true
                Phase           = 'CANCELLED_BY_SERVER'
                QueueId         = $queueId
                UploadedSlots   = @($uploadedSlots)
                ServerJobStatus = 'CANCELLED'
            }
        }

        if (-not $completeRes.Ok) {
            throw (New-CollectorError -Code 'FINAL_REPORT_FAILED' -Message "최종 완료 보고(/agent/report) 실패 (HTTP $($completeRes.StatusCode))")
        }

        $doneStatus = if ($null -ne $completeRes.Body -and $null -ne $completeRes.Body.job) { [string]$completeRes.Body.job.status } else { 'COMPLETED' }
        return [PSCustomObject]@{
            Processed       = $true
            Halted          = $false
            Phase           = 'COMPLETED'
            QueueId         = $queueId
            UploadedSlots   = @($uploadedSlots)
            ServerJobStatus = $doneStatus
        }
    } finally {
        if ($bannerShown) {
            try { & $PlatformAdapter.HideWorkingNotice } catch {}
        }
        if ($hasPriorForeground -and $null -ne $PlatformAdapter.PSObject.Properties['RestoreForegroundWindow'] -and $null -ne $PlatformAdapter.RestoreForegroundWindow) {
            try { [void](& $PlatformAdapter.RestoreForegroundWindow $priorForegroundWindow) } catch {}
        }
        Remove-CollectorTempFileSafe -PathToDelete $jobWorkDir
    }
}

Export-ModuleMember -Function @(
    'Get-MhisStatsSlotRegistry',
    'ConvertTo-ValidatedCollectorConfig',
    'Read-MhisCollectorConfig',
    'Test-MhisLoginSnapshot',
    'Test-UserInputInterference',
    'Test-ConvertedSlotXlsx',
    'Build-MhisHeartbeatRequest',
    'Build-MhisPopRequest',
    'Build-MhisUploadRequest',
    'Build-MhisReportRequest',
    'Invoke-MhisApiRequest',
    'Format-SlotFailureReason',
    'Invoke-MhisCollectorCycle'
)
