# Synology NAS (Watchtower + GHCR) 자동 배포 가이드

이 가이드는 **Synology NAS (/volume2/docker/imhc)** 환경에 최적화된 배포 절차입니다. PC에서의 빌드/푸시부터 NAS에서의 자동 업데이트 설정까지 포함합니다.

## 1. 개요
- **작업 디렉터리**: `/volume2/docker/imhc`
- **사용 포트**: 3000 (외부) -> 3001 (내부)
- **자동 업데이트**: Watchtower (GitHub Private Registry 인증 포함)
- **명령어**: 모든 NAS 명령어는 `sudo` 권한으로 실행

---

## 2. PC 환경 준비 (GitHub 업로드 & 이미지 푸시)

### 이미지 빌드 및 GitHub 푸시 (PC 터미널)
GitHub 상의 'Personal Access Token (classic)'이 필요합니다 (권한: `write:packages`).

```powershell
# 1. GitHub 로그인
$TOKEN = "귀하의_GitHub_토큰"
echo $TOKEN | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin

# 2. 이미지 빌드 (referral-system-github 폴더에서 실행)
docker build -t ghcr.io/YOUR_GITHUB_USERNAME/icheon-referral:latest .

# 3. GitHub Packages로 푸시
docker push ghcr.io/YOUR_GITHUB_USERNAME/icheon-referral:latest
```

---

## 3. NAS 환경 구축 (SSH 터미널 접속 필요)

### 작업 디렉터리 이동 및 소스 업로드
NAS의 `/volume2/docker/imhc` 폴더에 `docker-compose.yml` 파일을 업로드한 후 진행합니다.

```bash
# 1. 작업 위치로 이동
cd /volume2/docker/imhc

# 2. 기존 데이터 보호 및 실행 (sudo 필수)
sudo docker-compose up -d
```

> [!IMPORTANT]
> **데이터 보존 확인**: `docker-compose.yml`의 볼륨 설정(`./app/data:/app/data`)에 의해 기존 `/volume2/docker/imhc/app/data` 폴더 안의 JSON 파일들은 안전하게 유지됩니다.

---

## 4. Watchtower 자동 업데이트 설정 (Private Registry 인증)

GitHub Packages가 **Private**인 경우, Watchtower가 이미지를 체크할 수 있도록 인증 정보를 주입해야 합니다.

### Watchtower 구동 명령어 (복사해서 사용)
`YOUR_GITHUB_USERNAME`과 `your_github_token` 부분을 실제 정보로 수정하세요.

```bash
sudo docker run -d \
  --name watchtower \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e REPO_USER=YOUR_GITHUB_USERNAME \
  -e REPO_PASS=your_github_token \
  containrrr/watchtower \
  --include-stopped \
  --interval 86400 \
  referral-system-v3
```

- `-e REPO_USER / REPO_PASS`: Private 레지스트리(GHCR) 접근을 위한 인증 정보입니다.
- `--interval 86400`: 24시간마다 업데이트 여부를 체크합니다 (초 단위).
- `referral-system-v3`: `docker-compose.yml`에 설정된 `container_name`입니다.

> **옛 이미지 보존 (롤백용)**: 문제 생긴 업데이트에서 손으로 이전 이미지로 되돌릴 수 있게 `--cleanup`을 쓰지 않습니다 (Watchtower에는 자동 롤백 기능이 없습니다). 대신 한 달에 한 번 정도 아래 명령으로 30일 지난 이미지를 정리하세요.
>
> ```bash
> sudo docker image prune -a --filter "until=720h" --force
> ```

---

## 5. Watchtower 업데이트 알림 설정 (이메일 / Slack / Telegram)

실제 비밀번호·웹훅 주소·봇 토큰은 `docker-compose.yml`(또는 `docker-compose.deploy.yml`)에 직접 적지 않고, 같은 폴더의 `.env` 파일(저장소 커밋 제외)에 넣어 주입합니다.

### 1) `.env` 파일 생성 및 권한 제한
```bash
cd /volume2/docker/imhc
sudo touch .env
sudo chmod 600 .env
```

### 2) 채널별 필수 환경변수 (`.env`에 택 1 입력)

공통 선택 변수:
- `WATCHTOWER_NOTIFICATIONS_HOSTNAME`: 알림 제목에 표시할 서버 식별 이름 (예: `icheon-nas`)
- `WATCHTOWER_NOTIFICATION_REPORT=true`: 업데이트 성공·실패 요약 리포트 형식 사용

#### 채널 1 — 이메일 (SMTP)
`.env`에는 발신 주소와 SMTP 접속 정보만 적습니다. 수신 이메일(`WATCHTOWER_NOTIFICATION_EMAIL_TO`)은 `.env`나 `docker-compose.yml`의 `environment`에 넣지 않고 프로그램의 관리자 화면에서 등록합니다.

`.env` 예시:
```dotenv
WATCHTOWER_NOTIFICATIONS_HOSTNAME=icheon-nas
WATCHTOWER_NOTIFICATION_EMAIL_FROM=여기에_발신_이메일_입력
WATCHTOWER_NOTIFICATION_EMAIL_SERVER=여기에_SMTP_서버주소_입력
WATCHTOWER_NOTIFICATION_EMAIL_SERVER_PORT=587
WATCHTOWER_NOTIFICATION_EMAIL_SERVER_USER=여기에_SMTP_계정_입력
WATCHTOWER_NOTIFICATION_EMAIL_SERVER_PASSWORD=여기에_SMTP_비밀번호_입력
WATCHTOWER_NOTIFICATION_EMAIL_SUBJECTTAG=IMHC-NAS
```
`docker-compose.yml`의 `watchtower.environment`에서 `[공통]` 및 `[채널 1: 이메일(SMTP)]` 블록의 주석(`#`)을 해제합니다.

##### 관리자 화면에서 알림 메일 등록하기
1. 프로그램에 관리자로 로그인한 뒤 **관리자 페이지 → 메일 연동 → 시스템 알림 메일**로 이동합니다.
2. **알림 받을 이메일** 칸에 수신 이메일 주소를 입력하고 **저장**을 누릅니다.
   - 저장하면 앱 데이터 폴더에 `watchtower-notify.env` 파일(`WATCHTOWER_NOTIFICATION_EMAIL_TO=<입력한 이메일>`)이 만들어집니다 (`docker-compose.yml` 기준 `/volume2/docker/imhc/app/data/watchtower-notify.env`, `docker-compose.deploy.yml` 기준 `./data/watchtower-notify.env`).
   - 알림을 끄려면 입력란을 비우고 **저장**을 누릅니다. 파일이 삭제됩니다.
3. Watchtower는 시작할 때만 환경변수를 읽으므로, 메일을 저장하거나 바꾼 뒤 NAS에서 Watchtower를 한 번 다시 켭니다.
   ```bash
   cd /volume2/docker/imhc
   sudo docker compose up -d watchtower
   ```
4. **주의 사항**:
   - Docker Compose에서는 `environment` 값이 `env_file`보다 우선합니다. `.env`와 `watchtower.environment`에는 발신·SMTP 정보만 두고, `WATCHTOWER_NOTIFICATION_EMAIL_TO`는 넣지 않습니다.
   - 아직 알림 메일을 등록하지 않았거나 칸을 비워 `watchtower-notify.env` 파일이 없을 때도, `env_file`에 `required: false`가 지정되어 있어 Watchtower는 오류 없이 기동합니다.

#### 채널 2 — Slack (Incoming Webhook)
`.env` 예시:
```dotenv
WATCHTOWER_NOTIFICATIONS_HOSTNAME=icheon-nas
WATCHTOWER_NOTIFICATION_SLACK_HOOK_URL=여기에_슬랙_웹훅_주소_입력
WATCHTOWER_NOTIFICATION_SLACK_IDENTIFIER=referral-watchtower
```
`docker-compose.yml`의 `watchtower.environment`에서 `[공통]` 및 `[채널 2: Slack(웹훅)]` 블록의 주석(`#`)을 해제합니다.

#### 채널 3 — Telegram (봇 토큰 + 채팅 ID, Shoutrrr 방식)
`.env` 예시:
```dotenv
WATCHTOWER_NOTIFICATIONS_HOSTNAME=icheon-nas
WATCHTOWER_NOTIFICATION_URL=telegram://여기에_텔레그램_봇토큰_입력@telegram?chats=여기에_채팅ID_또는_@채널명_입력
```
`docker-compose.yml`의 `watchtower.environment`에서 `[공통]` 및 `[채널 3: Telegram]` 블록(`WATCHTOWER_NOTIFICATIONS=shoutrrr`, `WATCHTOWER_NOTIFICATION_URL=${WATCHTOWER_NOTIFICATION_URL}`)의 주석(`#`)을 해제합니다.

> [!TIP]
> 두 개 이상의 채널로 동시에 알림을 보내려면 `[채널 3]`의 `shoutrrr` 방식을 켜고, `WATCHTOWER_NOTIFICATION_URL`에 Shoutrrr URL(`smtp://...`, `slack://...`, `telegram://...`)을 공백으로 구분해 넣습니다.

### 3) 적용 및 수신 확인
```bash
cd /volume2/docker/imhc
sudo docker compose up -d watchtower
sudo docker logs --tail 30 watchtower
```
Watchtower는 기본적으로 시작할 때 시작 알림 메시지를 1회 발송하므로, 재기동 직후 선택한 채널로 시작 알림이 도착하는지와 로그에 `Failed to send shoutrrr notification` 오류가 없는지 확인합니다.

---

## 6. 최종 확인 (Troubleshooting)

### 컨테이너 상태 확인
```bash
sudo docker ps
```

### 이미지 수동 업데이트 테스트
관리자 화면(**관리자 페이지 → 시스템 업데이트**)에서 **[지금 업데이트 확인·적용]** 버튼을 사용하려면 `/volume2/docker/imhc/.env`(권한 `600`)에 랜덤 토큰을 한 번 추가한 뒤 컨테이너를 다시 적용합니다. (토큰이 없으면 보안상 Watchtower HTTP API는 열리지 않고 매일 자정 자동 업데이트만 동작합니다.)
```bash
cd /volume2/docker/imhc
sudo sh -c '(umask 077 && grep -q "^WATCHTOWER_API_TOKEN=." .env 2>/dev/null || printf "WATCHTOWER_API_TOKEN=%s\n" "$(openssl rand -hex 32)" >> .env)'
sudo docker compose up -d
```

SSH 터미널에서 직접 이미지를 당겨 컨테이너를 다시 띄우려면 다음 명령어를 실행합니다.
```bash
cd /volume2/docker/imhc
sudo docker compose pull && sudo docker compose up -d
```

> [!CAUTION]
> `docker-compose.yml`의 `ADMIN_INIT_PASSWORD`가 노출되지 않도록 주의하시고, 최초 1회 로그인 후 반드시 시스템 내에서 비밀번호를 변경하십시오.
