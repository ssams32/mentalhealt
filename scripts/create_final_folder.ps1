$ErrorActionPreference = "Stop"

$packageName = "NAS_UPDATE_FINAL"
$targetDir = "$PSScriptRoot\..\$packageName"

if (Test-Path $targetDir) {
    Remove-Item $targetDir -Recurse -Force
}
New-Item -ItemType Directory -Path $targetDir | Out-Null

if (Test-Path "dist-local") {
    Copy-Item -Path "dist-local" -Destination "$targetDir\dist" -Recurse
} elseif (Test-Path "dist") {
    Copy-Item -Path "dist" -Destination "$targetDir\dist" -Recurse
}

if (Test-Path "server") {
    Copy-Item -Path "server" -Destination "$targetDir\server" -Recurse
}

if (Test-Path "shared") {
    Copy-Item -Path "shared" -Destination "$targetDir\shared" -Recurse
}

if (Test-Path "agent\mhis-stats-collector") {
    New-Item -ItemType Directory -Path "$targetDir\agent" -Force | Out-Null
    Copy-Item -Path "agent\mhis-stats-collector" -Destination "$targetDir\agent\mhis-stats-collector" -Recurse
}

$filesToCopy = @("server.js", "package.json", "package-lock.json", "Dockerfile", ".dockerignore", ".env.example")
foreach ($file in $filesToCopy) {
    if (Test-Path $file) {
        Copy-Item -Path $file -Destination $targetDir
    }
}

if (Test-Path "docker-compose.yml") {
    Copy-Item -Path "docker-compose.yml" -Destination "$targetDir\docker-compose.yml"
}

New-Item -ItemType Directory -Path "$targetDir\app\data" -Force | Out-Null
New-Item -ItemType Directory -Path "$targetDir\docker\Data" -Force | Out-Null

Write-Host "Created: $targetDir (.env 및 로컬 app/data 제외됨)"
