#!/bin/bash

set -e

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_DIR="${TARGET_DIR:-$PROJECT_ROOT/IMHC_UPDATE_FINAL}"
ZIP_FILE="${ZIP_FILE:-$PROJECT_ROOT/IMHC_UPDATE_FINAL.zip}"

echo "=================================================="
echo "🚀 IMHC 배포 패키지 생성을 시작합니다."
echo "=================================================="

if [ -d "$TARGET_DIR" ]; then
    rm -rf "$TARGET_DIR"
fi
if [ -f "$ZIP_FILE" ]; then
    rm -f "$ZIP_FILE"
fi
mkdir -p "$TARGET_DIR"

cd "$PROJECT_ROOT"
if [ "${SKIP_BUILD:-0}" != "1" ]; then
    echo "🛠️ 최신 프론트엔드 코드 빌드 중 (npm run build:local)..."
    npm run build:local
fi

mkdir -p "$TARGET_DIR/dist"
mkdir -p "$TARGET_DIR/app/data"
mkdir -p "$TARGET_DIR/attachments"

if [ -n "${DIST_SOURCE_DIR:-}" ] && [ -d "$DIST_SOURCE_DIR" ]; then
    cp -R "$DIST_SOURCE_DIR"/* "$TARGET_DIR/dist/"
elif [ -d "dist-local" ]; then
    cp -R dist-local/* "$TARGET_DIR/dist/"
elif [ -d "dist" ]; then
    cp -R dist/* "$TARGET_DIR/dist/"
else
    echo "오류: 빌드 결과물 폴더(dist-local 또는 dist)를 찾을 수 없습니다." >&2
    exit 1
fi

cp -R server "$TARGET_DIR/server"
cp -R shared "$TARGET_DIR/shared"
if [ -d "agent/mhis-stats-collector" ]; then
    mkdir -p "$TARGET_DIR/agent"
    cp -R agent/mhis-stats-collector "$TARGET_DIR/agent/mhis-stats-collector"
fi
cp server.js "$TARGET_DIR/server.js"
cp package.json "$TARGET_DIR/package.json"
cp package-lock.json "$TARGET_DIR/package-lock.json"
cp Dockerfile "$TARGET_DIR/Dockerfile"
if [ -f ".dockerignore" ]; then
    cp .dockerignore "$TARGET_DIR/.dockerignore"
fi
if [ -f "docker-compose.yml" ]; then
    cp docker-compose.yml "$TARGET_DIR/docker-compose.yml"
fi
if [ -f ".env.example" ]; then
    cp .env.example "$TARGET_DIR/.env.example"
fi

PARENT_DIR="$(dirname "$TARGET_DIR")"
FOLDER_NAME="$(basename "$TARGET_DIR")"
(cd "$PARENT_DIR" && zip -r "$ZIP_FILE" "$FOLDER_NAME/" > /dev/null)

echo "=================================================="
echo "🎉 배포 패키지 추출 & 압축 완료"
echo "📍 폴더 경로: $TARGET_DIR"
echo "📍 압축 파일: $ZIP_FILE"
echo "=================================================="
