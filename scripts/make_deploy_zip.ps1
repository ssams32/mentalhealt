$ErrorActionPreference = "Stop"

Write-Host "=== 의뢰관리시스템 NAS 배포 패키지 생성 ===" -ForegroundColor Cyan

$projectName = "referral-system"
$targetBase = "nas_deploy"
$deployPath = "$targetBase\$projectName"

if (Test-Path $deployPath) { Remove-Item $deployPath -Recurse -Force }
New-Item -ItemType Directory -Path $deployPath | Out-Null

if (Test-Path "dist-local") {
    Copy-Item -Path "dist-local" -Destination "$deployPath\dist" -Recurse
} elseif (Test-Path "dist") {
    Copy-Item -Path "dist" -Destination "$deployPath\dist" -Recurse
} else {
    Write-Host "경고: dist-local 또는 dist 폴더가 없습니다! 빌드 먼저 실행하세요." -ForegroundColor Yellow
}

New-Item -ItemType Directory -Path "$deployPath\app\data" -Force | Out-Null
New-Item -ItemType Directory -Path "$deployPath\docker\Data\attachments" -Force | Out-Null

if (Test-Path "server") {
    Copy-Item -Path "server" -Destination "$deployPath\server" -Recurse
}

if (Test-Path "shared") {
    Copy-Item -Path "shared" -Destination "$deployPath\shared" -Recurse
}

if (Test-Path "agent\mhis-stats-collector") {
    New-Item -ItemType Directory -Path "$deployPath\agent" -Force | Out-Null
    Copy-Item -Path "agent\mhis-stats-collector" -Destination "$deployPath\agent\mhis-stats-collector" -Recurse
}

$serverFiles = @(
    "server.js",
    "package.json",
    "package-lock.json",
    "Dockerfile",
    "docker-compose.yml",
    ".dockerignore",
    ".env.example"
)

foreach ($file in $serverFiles) {
    if (Test-Path $file) {
        Copy-Item -Path $file -Destination "$deployPath\$file"
    }
}

Write-Host "=== 배포 패키지 준비 완료 (.env 및 로컬 app/data 제외됨) ===" -ForegroundColor Cyan
Write-Host "NAS에서 .env.example을 참고해 .env (ADMIN_INIT_PASSWORD 등)를 직접 설정한 뒤 실행하세요." -ForegroundColor Yellow
