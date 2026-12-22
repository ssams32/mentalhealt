$ErrorActionPreference = "Stop"

$dest = ".\NAS_READY_PACKAGE"
$failed = @()

Remove-Item -Path $dest -Recurse -Force -ErrorAction SilentlyContinue
$null = New-Item -ItemType Directory -Path $dest -Force

$buildSrc = ""
if (Test-Path ".\dist-local") {
    $buildSrc = ".\dist-local"
} elseif (Test-Path ".\dist") {
    $buildSrc = ".\dist"
}

if ($buildSrc) {
    Copy-Item -Path $buildSrc -Destination "$dest\dist" -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path "$dest\dist")) {
        $failed += "dist"
    }
} else {
    $failed += "dist (No build folder found)"
}

if (Test-Path ".\server") {
    Copy-Item -Path ".\server" -Destination "$dest\server" -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path "$dest\server")) {
        $failed += "server"
    }
} else {
    $failed += "server (Source Missing)"
}

if (Test-Path ".\shared") {
    Copy-Item -Path ".\shared" -Destination "$dest\shared" -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path "$dest\shared")) {
        $failed += "shared"
    }
} else {
    $failed += "shared (Source Missing)"
}

if (Test-Path ".\agent\mhis-stats-collector") {
    $null = New-Item -ItemType Directory -Path "$dest\agent" -Force
    Copy-Item -Path ".\agent\mhis-stats-collector" -Destination "$dest\agent\mhis-stats-collector" -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path "$dest\agent\mhis-stats-collector")) {
        $failed += "agent/mhis-stats-collector"
    }
}

$files = @("server.js", "package.json", "package-lock.json", ".dockerignore", ".env.example")
foreach ($file in $files) {
    if (Test-Path ".\$file") {
        Copy-Item -Path ".\$file" -Destination "$dest\$file" -Force -ErrorAction SilentlyContinue
    }
}

$nasFiles = @("Dockerfile", "docker-compose.yml", "README.md")
foreach ($file in $nasFiles) {
    if (Test-Path ".\nas-deploy\$file") {
        Copy-Item -Path ".\nas-deploy\$file" -Destination "$dest\$file" -Force -ErrorAction SilentlyContinue
    } elseif (Test-Path ".\$file") {
        Copy-Item -Path ".\$file" -Destination "$dest\$file" -Force -ErrorAction SilentlyContinue
    } else {
        $failed += "$file (Source Missing)"
    }
}

$null = New-Item -ItemType Directory -Path "$dest\data" -Force
$null = New-Item -ItemType Directory -Path "$dest\attachments" -Force

if ($failed.Count -eq 0) {
    Write-Host "SUCCESS: All files packaged to NAS_READY_PACKAGE (.env 및 로컬 app/data 제외됨)!"
} else {
    Write-Host "ERROR: Packaging failed for: $($failed -join ', ')"
}
