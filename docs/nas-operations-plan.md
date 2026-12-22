# NAS 작업 안내: 홈페이지 수집기 끄기, 컨테이너 일반 계정 전환

- 작성: 2026-12-01
- 대상: Synology DS920, 설치 폴더 `/volume2/docker/imhc`, 컨테이너 `referral-system-v3`
- 두 작업 모두 이미지(코드)를 바꾸지 않고 `docker-compose.yml` 설정만 바꿉니다. 문제가 생기면 설정을 되돌리고 다시 띄우면 원래대로 돌아갑니다.
- 명령은 한 줄씩 실행합니다. 붙여 넣을 때 두 줄이 합쳐지면 오류가 납니다.

---

## 0. 공통: 백업

```bash
cd /volume2/docker/imhc
sudo cp -a app/data app/data_backup_$(date +%Y%m%d_%H%M)
sudo cp docker-compose.yml docker-compose.yml.bak-$(date +%Y%m%d)
```

---

## A. 홈페이지 수집기(스크래퍼) 끄기

홈페이지 의뢰를 가져오는 방법이 두 가지 있습니다.

| 방식 | 설명 | 상태 확인 |
|---|---|---|
| 스크래퍼 | 서버가 브라우저를 띄워 홈페이지 관리자 화면을 긁어 옴 | 아래 1번 명령 |
| 홈페이지 API 연동 | 홈페이지가 정해진 형식으로 의뢰를 보내 줌 | 관리자 페이지 → 홈페이지 API 관리 |

스크래퍼는 홈페이지 화면이 바뀌면 조용히 멈추고, 수집 도중 직원이 한 삭제를 되살리는 문제가 있으며, 알려진 취약 패키지 10건이 모두 스크래퍼 쪽입니다. API 연동이 정상이면 스크래퍼를 끕니다.

### 1. 현재 상태 확인

```bash
sudo docker exec referral-system-v3 printenv EXTERNAL_SCRAPER_ENABLED
```

- 아무것도 안 나오거나 `false`: 이미 꺼져 있습니다. 2~3번은 건너뜁니다.
- `true`: 켜져 있습니다. 2번으로 갑니다.

### 2. API 연동이 정상인지 확인 (끄기 전에 반드시)

관리자 페이지 → 홈페이지 API 관리에서 아래를 봅니다.

- 연결 상태가 정상으로 표시되는지
- 최근 수신 기록에 최근 날짜의 의뢰가 있는지

최근 의뢰가 API로 들어오고 있지 않다면 스크래퍼를 끄면 안 됩니다. 이 경우 화면을 캡처해서 알려 주세요.

### 3. 끄기

`docker-compose.yml`에서 `EXTERNAL_SCRAPER_ENABLED=true` 줄을 `EXTERNAL_SCRAPER_ENABLED=false`로 바꾼 뒤:

```bash
sudo docker compose up -d
sudo docker exec referral-system-v3 printenv EXTERNAL_SCRAPER_ENABLED
```

`false`가 나오면 끝입니다. 1~2주 동안 홈페이지 의뢰가 API로 정상 수신되는 것을 확인한 뒤, 스크래퍼 코드와 관련 패키지(puppeteer, Chromium)를 이미지에서 제거합니다(코드 작업은 별도 요청).

되돌리기: 같은 줄을 `true`로 바꾸고 `sudo docker compose up -d`.

---

## B. 컨테이너를 일반 계정으로 실행 (지금은 root)

컨테이너가 root로 실행되면 서버에 취약점이 생겼을 때 NAS 파일 전체가 위험해집니다. 이미지에 이미 있는 일반 계정(`node`, 번호 1000)으로 실행합니다.

### 1. 컨테이너가 쓰는 폴더 확인

```bash
sudo docker inspect referral-system-v3 --format '{{range .Mounts}}{{.Source}} -> {{.Destination}} ({{.RW}}){{println}}{{end}}'
```

2026-12-01 기준 확인된 연결:

| NAS 경로 | 컨테이너 경로 | 할 일 |
|---|---|---|
| `/volume2/docker/imhc/app/data` | `/app/data` | 소유자 변경 |
| `/volume2/docker/imhc/app/attachments` | `/app/attachments` | 소유자 변경 |
| `/volume2/docker/imhc/secrets/survey_private_key.pem` | `/run/secrets/survey_private_key.pem` | 소유자 변경, 권한 600 |
| `/volumeUSB1/usbshare` | `/app/external-backup/usb` | 쓰기 가능 여부 확인 (아래 3번) |

목록에 다른 경로가 더 나오면(예: `PRIVATE_AUDIO_DIR`) 그 경로도 같은 방식으로 처리합니다.

### 2. 소유자 변경

```bash
sudo chown -R 1000:1000 /volume2/docker/imhc/app/data
sudo chown -R 1000:1000 /volume2/docker/imhc/app/attachments
sudo chown 1000:1000 /volume2/docker/imhc/secrets/survey_private_key.pem
sudo chmod 600 /volume2/docker/imhc/secrets/survey_private_key.pem
```

root는 소유자와 관계없이 모든 파일을 읽고 쓰므로, 이 단계만으로는 지금 운영에 영향이 없습니다.

### 3. USB 백업 폴더 확인

```bash
sudo docker exec -u 1000:1000 referral-system-v3 sh -c 'touch /app/external-backup/usb/.write_test && rm /app/external-backup/usb/.write_test && echo USB_OK'
```

- `USB_OK`: 4번으로 갑니다.
- 권한 오류: USB가 exFAT/NTFS라 소유자를 바꿀 수 없는 경우입니다. DSM 제어판 → 공유 폴더 → usbshare → 권한에서 쓰기 권한을 주거나, 이 단계에서 멈추고 결과를 알려 주세요.

### 4. 일반 계정으로 실행

`docker-compose.yml`의 의뢰대장 서비스(`container_name: referral-system-v3`가 있는 블록)에 한 줄 추가합니다.

```yaml
    user: "1000:1000"
```

```bash
sudo docker compose up -d
sudo docker exec referral-system-v3 id
```

`uid=1000(node)`가 나와야 합니다.

### 5. 확인

```bash
sudo docker ps --format '{{.Names}}\t{{.Status}}' | grep referral
sudo docker logs --tail 50 referral-system-v3 | grep -iE "EACCES|EPERM|FATAL|permission"
```

- 상태가 `Up ... (healthy)`이고 두 번째 명령 결과가 비어 있어야 합니다.
- 화면에서 확인:
  1. 로그인, 의뢰 한 건 수정 후 저장
  2. 첨부파일 열기
  3. 관리자 페이지 → 기관 설정 → 온라인 설문 연결 상태 ②가 "설정됨"
  4. 백업 화면에서 수동 백업 1회 실행이 성공

### 되돌리기

`user: "1000:1000"` 줄을 지우고:

```bash
sudo docker compose up -d
```

2번에서 바꾼 소유자는 그대로 두어도 root 실행에 지장이 없습니다.
