param(
    [string]$InstallDir = '',
    [switch]$RemoveInstallFiles
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $localAppData = [System.Environment]::GetFolderPath('LocalApplicationData')
    if ([string]::IsNullOrWhiteSpace($localAppData)) {
        $localAppData = $env:LOCALAPPDATA
    }
    $InstallDir = Join-Path $localAppData 'MindERP\mhis-stats-collector'
}

Write-Host '=== MHIS 통계 수집기 시작 프로그램 해제 및 정리 ===' -ForegroundColor Cyan

if ($env:OS -eq 'Windows_NT') {
    $startupDir = [System.Environment]::GetFolderPath('Startup')
    $startupLnk = Join-Path $startupDir 'MHIS-통계수집기.lnk'
    if ([System.IO.File]::Exists($startupLnk)) {
        Remove-Item -Path $startupLnk -Force
        Write-Host "1. 시작 프로그램 바로가기 제거 완료: $startupLnk" -ForegroundColor Green
    } else {
        Write-Host '1. 등록된 시작 프로그램 바로가기가 없습니다.' -ForegroundColor DarkGray
    }

    $desktopDir = [System.Environment]::GetFolderPath('Desktop')
    $desktopLnk = Join-Path $desktopDir 'MHIS 통계수집기 상태점검.lnk'
    if ([System.IO.File]::Exists($desktopLnk)) {
        Remove-Item -Path $desktopLnk -Force
        Write-Host "2. 바탕화면 상태점검 바로가기 제거 완료: $desktopLnk" -ForegroundColor Green
    }
}

$workTemp = Join-Path $InstallDir 'work-temp'
if ([System.IO.Directory]::Exists($workTemp)) {
    Remove-Item -Path $workTemp -Recurse -Force
    Write-Host "3. 임시 작업 폴더 정리 완료: $workTemp" -ForegroundColor Green
}

if ($RemoveInstallFiles -and [System.IO.Directory]::Exists($InstallDir)) {
    Remove-Item -Path $InstallDir -Recurse -Force
    Write-Host "4. 설치 폴더 전체 삭제 완료: $InstallDir" -ForegroundColor Green
} else {
    Write-Host "4. 설치 폴더는 유지되었습니다 ($InstallDir). 폴더까지 완전히 지우려면 직접 삭제하세요." -ForegroundColor Yellow
}
