$ErrorActionPreference = "Stop"

$deployName = "NAS_RELEASE_PACKAGE"
$target = "$PSScriptRoot\..\$deployName"

if (Test-Path $target) { Remove-Item $target -Recurse -Force }
New-Item -ItemType Directory -Path $target | Out-Null

if (Test-Path "dist-local") {
    Copy-Item -Path "dist-local" -Destination "$target\dist" -Recurse
} elseif (Test-Path "dist") {
    Copy-Item -Path "dist" -Destination "$target\dist" -Recurse
}

if (Test-Path "server") {
    Copy-Item -Path "server" -Destination "$target\server" -Recurse
}

if (Test-Path "shared") {
    Copy-Item -Path "shared" -Destination "$target\shared" -Recurse
}

$agentCopyLine = ""
if (Test-Path "agent\mhis-stats-collector") {
    New-Item -ItemType Directory -Path "$target\agent" -Force | Out-Null
    Copy-Item -Path "agent\mhis-stats-collector" -Destination "$target\agent\mhis-stats-collector" -Recurse
    $agentCopyLine = "`nCOPY agent/mhis-stats-collector ./agent/mhis-stats-collector"
}

$files = @("server.js", "package.json", "package-lock.json", ".dockerignore", ".env.example")
foreach ($f in $files) {
    if (Test-Path $f) { Copy-Item $f $target }
}

$dockerfile = @"
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY dist ./dist
COPY server.js ./
COPY server ./server
COPY shared ./shared$agentCopyLine
RUN mkdir -p /app/data /app/attachments
ENV PORT=3001 NODE_ENV=production TZ=Asia/Seoul FRONTEND_DIST=/app/dist
EXPOSE 3001
CMD ["node", "server.js"]
"@
$dockerfile | Out-File -FilePath "$target\Dockerfile" -Encoding utf8

if (Test-Path "docker-compose.yml") {
    Copy-Item "docker-compose.yml" $target
}

New-Item -ItemType Directory -Path "$target\app\data" -Force | Out-Null
New-Item -ItemType Directory -Path "$target\attachments" -Force | Out-Null

Write-Host "Done! Package created at: $target (.env 및 로컬 app/data 제외됨)" -ForegroundColor Cyan
