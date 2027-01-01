# ================================================
# NAS 배포용 Dockerfile (Multi-stage build)
# Docker 내에서 뷰를 직접 빌드하여 경로/권한 문제 방지
# ================================================

FROM node:20-alpine AS builder
WORKDIR /app
# 환경변수 증가로 메모리 부족 방지
ENV NODE_OPTIONS="--max-old-space-size=4096"
COPY package*.json ./
RUN npm ci
COPY . .
# .agents 와 skills 폴더 및 로컬 데이터 폴더 삭제 (데이터 오염 방지)
RUN rm -rf .agents skills app/data
RUN npm run build:local
RUN --mount=type=secret,id=ocro_token OCRO_GITHUB_TOKEN_FILE=/run/secrets/ocro_token node server/ocro/fetchOcroRuntime.js --require-token /app/ocro-dist

FROM node:20-alpine AS runner
WORKDIR /app

# [Headless scraper 2026-10-14] 시스템 Chromium (puppeteer-core용)
# --disable-dev-shm-usage: Docker 기본 /dev/shm(64MB) 부족으로 인한 크래시 방지
# root 실행이므로 --no-sandbox는 런타임 args에서 처리
RUN apk add --no-cache \
    chromium \
    nss \
    freetype \
    harfbuzz \
    ca-certificates \
    ttf-freefont \
    udev \
    libc++ \
    llvm-libunwind
# [mail-intake] LiteParse musl native module needs libc++ (libc++.so.1, libc++abi.so.1) and llvm-libunwind (libunwind.so.1).
# Without them PDF parsing fails silently (PDF_PARSER_UNAVAILABLE) and mail items arrive empty.
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

# Copy package files for production deps only
COPY package*.json ./
RUN npm ci --omit=dev

# 빌드된 프론트엔드 복사
COPY --from=builder /app/dist-local ./dist
COPY --from=builder /app/ocro-dist ./ocro

# Copy backend source
COPY server.js ./
COPY server/ ./server/
COPY shared/ ./shared/
COPY agent/mhis-stats-collector/ ./agent/mhis-stats-collector/

# Create directories for data persistence
RUN mkdir -p /app/data
RUN mkdir -p /app/attachments

# Environment setup
ENV PORT=3001
ENV NODE_ENV=production
ENV TZ=Asia/Seoul

# Expose port (Internal)
EXPOSE 3001

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3001/api/health || exit 1

# Start command
CMD ["node", "server.js"]
