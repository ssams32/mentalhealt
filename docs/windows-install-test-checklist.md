# 의뢰대장 Windows 원클릭 설치 파일 — jun PC 실기 테스트 체크리스트

이 문서는 Linux 개발 환경에서 수행한 문법·모의 실행(Dry-run) 검증 이후, **실제 Windows 10/11 PC에서 확인해야 하는 실기 검수 항목**을 순서대로 정리한 체크리스트입니다.

> **안전 원칙 (필수):** 테스트 중에는 **실제 운영 데이터(`data/*.json`)나 운영 메일함 계정을 절대 연결하지 않습니다.** 모든 입력은 가짜 테스트 데이터(예: `테스트시정신건강복지센터`, `홍길동测试`)로만 진행합니다.

---

## 0. 테스트 준비물

- 테스트용 Windows 10 또는 Windows 11 PC 1대 (C: 드라이브 여유 공간 10GB 이상, 인터넷 연결)
- 같은 공유기(내부망 LAN/Wi-Fi)에 연결된 다른 PC 1대 또는 스마트폰 1대 (내부망 브라우저 접속 확인용)
- 배포 폴더 2개 파일:
  - `installer/windows/install-windows.bat`
  - `installer/windows/install-windows.ps1`
- 초보자 안내서 대조용: `docs/windows-install-guide.md`

---

## 1단계. Docker 미설치 상태 → 권한 안내 및 Docker Desktop 설치·재부팅 이어하기

*(테스트 PC에 이미 Docker Desktop이 깔려 있다면: 가능하면 제거 후 클린 상태에서 시험하거나, Docker Desktop을 완전히 종료한 상태에서 2단계부터 시험하고 1단계 미설치 분기는 별도 클린 PC/샌드박스에서 확인합니다.)*

- [ ] **1-1. 압축 미해제 실행 방어 확인:** 두 파일을 `.zip`으로 묶은 뒤 압축을 풀지 않고 탐색기 미리보기 안에서 `install-windows.bat`만 더블클릭했을 때, 창이 바로 꺼지지 않고 **"먼저 바탕화면에 [모두 압축 풀기]를 한 뒤 폴더 안에서 다시 실행해 주세요"** 안내가 출력되고 Enter 대기하는지 확인
- [ ] **1-2. 일반 더블클릭(비관리자) 안내 확인:** 압축을 푼 폴더에서 `install-windows.bat`를 그냥 더블클릭했을 때, `[1/7] 관리자 권한 확인`에서 **"마우스 오른쪽 버튼 → 관리자 권한으로 실행"** 안내가 쉬운 우리말로 나오고 창이 바로 닫히지 않고 멈추는지 확인
- [ ] **1-3. 관리자 권한 실행 및 Docker 미설치 안내 확인:** `install-windows.bat` 우클릭 → **관리자 권한으로 실행** 클릭 시:
  - `[1/7 완료]`, `[2/7 완료]` 초록색 `"이렇게 보이면 된 겁니다"` 문구가 순서대로 나오는지 확인
  - `[3/7]`에서 Docker Desktop(약 600MB) 필요, **WSL2 함께 켜짐**, **재부팅 1회 가능성**, **문서 사전 저장 안내**, **재부팅 후 자동 이어하기** 안내가 먼저 출력되는지 확인
  - `C:\referral-system\` 폴더에 `install-windows.bat`, `install-windows.ps1`, `resume-after-reboot.ps1`이 준비되고 레지스트리 `HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce`의 `MentalHealthReferralInstaller` 값이 등록되는지 확인
- [ ] **1-4. Docker Desktop 공식 설치 및 재부팅 후 자동 재개 확인:**
  - Enter 입력 시 공식 `Docker Desktop Installer.exe` 내려받기 및 설치 창 실행 확인
  - 설치 완료 후 **Close and restart**(재부팅) 진행 → Windows 다시 로그인 시 이어하기 안내 창과 UAC 허용 창(`[예]`)이 뜨고, `[예]` 클릭 시 `재부팅 전 진행하던 의뢰대장 설치를 이어서 진행합니다.` 문구와 함께 `[3/7 완료]` → `[4/7]`로 자동 진입하는지 확인

---

## 2단계. Docker 기동 → 보급용 compose 원본 다운로드 → 1회용 초기 비밀번호 → 앱 기동

- [ ] **2-1. Docker Desktop 첫 기동 대기 확인:**
  - Docker가 꺼져 있을 때 자동으로 `Docker Desktop.exe`를 띄우고, 첫 실행 약관 동의(`[Accept]`) 및 로그인 건너뛰기(`[Continue without signing in]` / `[Skip]`) 안내 문구가 화면에 보이는지 확인
  - 시계 옆 고래 아이콘이 준비되면 자동으로 감지해 `[4/7 완료]`로 넘어가는지 확인
- [ ] **2-2. 보급용 compose 파일 무변경 검증:**
  - `[5/7 완료]` 후 생성된 `C:\referral-system\docker-compose.yml`을 메모장으로 열었을 때, 저장소의 `docker-compose.deploy.yml` 원본 그대로인지 확인 (`ADMIN_INIT_PASSWORD=여기에_초기관리자_비밀번호_입력` 줄을 포함해 원본 파일이 한 글자도 변조되지 않았는지 확인)
  - 임시 오버라이드 파일(`docker-compose.init-override.yml`)이 설치 완료 후 `C:\referral-system\` 폴더에 **남아 있지 않고 삭제되었는지** 확인
- [ ] **2-3. 랜덤 초기 관리자 비밀번호 1회 표시 확인:**
  - `docker compose pull` 및 `up -d` 완료 후 화면의 별표(`****`) 상자에 **영문+숫자 12자리 랜덤 초기 비밀번호**가 출력되는지 확인
  - `C:\referral-system\` 아래 어떤 파일(`docker-compose.yml`, `.env` 등)에도 이 초기 관리자 비밀번호 문자열이 평문으로 적혀 있지 않은지 확인
  - `C:\referral-system\.env` 파일에 `WATCHTOWER_API_TOKEN=<64자리 소문자 hex>`가 자동 생성되어 있고, 이 토큰 값은 설치 화면(콘솔)에 출력되지 않았는지 확인
  - `docker ps` 실행 시 `referral-system`과 `watchtower` 두 컨테이너가 모두 `Up` 상태인지 확인
- [ ] **2-4. 브라우저 자동 열림 확인:**
  - `[7/7 완료]`와 함께 기본 브라우저가 자동으로 열리며 `http://localhost:3000`으로 접속되고, 설치 도우미 완료 화면에 같은 사무실 접속 주소(`http://192.168.x.x:3000`)와 서버 PC 전원·절전 주의 문구가 표시되는지 확인
  - 레지스트리 `HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce`에서 `MentalHealthReferralInstaller` 항목과 `resume-after-reboot.ps1` 파일이 깨끗하게 정리(삭제)되었는지 확인

---

## 3단계. 초기 설정 마법사(`SetupWizard`) 완료 및 자료 저장 확인

- [ ] **3-1. 초기 설정 마법사 4단계 진행 (가짜 데이터 사용):**
  - 브라우저 `http://localhost:3000`에 **"의뢰대장 초기 설정"** 화면이 뜨는지 확인
  - 1단계(기관 정보: 예 `테스트시정신건강복지센터`), 2단계(팀/부서), 3단계(지역·의뢰경로) 입력 후 4단계로 이동
  - 4단계(관리자 계정)에서 안내서 설명대로 **영문+숫자 8자 이상** 비밀번호(예: `testAdmin2027`)를 입력하고 **[설정 완료]** 클릭
- [ ] **3-2. 로그인 및 가짜 의뢰 1건 등록:**
  - 화면 새로고침 후 로그인 화면이 뜨면 방금 만든 관리자 계정으로 로그인되는지 확인
  - 재부팅 후 데이터 보존 확인을 위해 가짜 테스트 의뢰 1건(예: 이름 `홍길동테스트`, 연락처 `010-0000-0000`)을 등록하고 `C:\referral-system\data\` 폴더에 JSON 파일들이 생성되는지 확인
- [ ] **3-3. 재실행 멱등성 확인:**
  - 이미 계정이 만들어진 상태에서 `install-windows.bat`를 다시 한 번 관리자 권한으로 실행했을 때, 기존 `data` 폴더나 비밀번호가 초기화되지 않고 **`[안내] 이미 생성된 계정과 자료(data 폴더)가 있어 기존 비밀번호와 자료를 그대로 유지했습니다.`** 문구가 나오며, `C:\referral-system\.env`의 기존 `WATCHTOWER_API_TOKEN` 값도 바뀌지 않고 그대로 유지되는지 확인

---

## 4단계. Windows PC 재부팅 후에도 자동으로 다시 뜨는지 확인

- [ ] **4-1. 자동 시작 레지스트리 확인:**
  - `HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`에 `Docker Desktop` 항목이 등록되어 있는지 확인
- [ ] **4-2. 실제 재부팅 테스트:**
  - Windows **시작 → 전원 → 다시 시작**으로 PC를 완전히 재부팅하고 Windows 계정에 로그인
  - **아무 명령어나 설치 파일도 누르지 않고 1~3분 대기** (시계 옆 Docker 고래 아이콘이 자동으로 뜰 때까지 대기)
  - 브라우저를 열어 `http://localhost:3000`에 접속했을 때 로그인 화면이 바로 뜨고, 로그인 후 3-2에서 등록한 가짜 테스트 의뢰 1건이 그대로 남아 있는지 확인

---

## 5단계. 같은 사무실 다른 PC(또는 스마트폰 Wi-Fi) 브라우저에서 접속 확인

- [ ] **5-1. 방화벽 규칙 확인:**
  - 관리자 PowerShell에서 `Get-NetFirewallRule -Name "MentalHealthReferral-TCP-3000"` 실행 시 `Enabled : True`, `Action : Allow`로 등록되어 있는지 확인
- [ ] **5-2. 내부망 다른 기기 접속 테스트:**
  - 같은 공유기에 연결된 다른 PC(또는 사무실 Wi-Fi에 연결된 스마트폰)의 브라우저 주소창에 `http://<설치PC의내부IP>:3000` (예: `http://192.168.0.25:3000`) 입력
  - 의뢰대장 로그인 화면이 정상적으로 열리고, 로그인 후 테스트 의뢰 1건이 동일하게 보이는지 확인

---

## 6단계. 매일 밤 12시(자정) Watchtower 자동 업데이트 확인 방법

Watchtower는 매일 밤 12시(`0 0 0 * * *`, 한국 시간 `Asia/Seoul`)에 `referral-system`의 새 이미지를 확인해 교체하며, 문제 발생 시 수동 롤백할 수 있도록 옛 이미지를 지우지 않는(`--cleanup` 미사용) 구조입니다. 아래 3가지 방법으로 확인합니다.

- [ ] **6-1. 예약 설정 및 시작 로그 즉시 확인 (설치 직후 1분 소요):**
  - 관리자 PowerShell을 열고 아래 명령을 실행합니다.
    ```powershell
    docker logs watchtower
    ```
  - **정상 확인 기준:** 로그에 `Scheduling first run: ... 00:00:00 +0900 KST` (다음 자정 00시 00분 한국 시간 예약) 문구가 찍혀 있고 오류가 없으면 정상입니다.
  - 옛 이미지 보존 확인:
    ```powershell
    docker inspect watchtower --format "{{json .Args}}"
    ```
    출력값이 `["--schedule","0 0 0 * * *","--http-api-update","--http-api-periodic-polls","referral-system"]`이고 `--cleanup`이 **없는지** 확인합니다. (수동 설치 환경에서 `.env`에 `WATCHTOWER_API_TOKEN`을 넣지 않은 경우에는 HTTP API 없이 `["--schedule","0 0 0 * * *","referral-system"]`으로 안전하게 기동합니다.)

- [ ] **6-2. 자정까지 기다리지 않고 수동 1회 업데이트 동작 즉시 시험하기:**
  - 관리자 PowerShell에서 Watchtower를 1회성(`--run-once`)으로 돌려 GHCR 레지스트리 조회가 정상 동작하는지 바로 확인합니다.
    ```powershell
    docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -e TZ=Asia/Seoul containrrr/watchtower:latest --run-once referral-system
    ```
  - **정상 확인 기준:** `Checking ... ghcr.io/ssams32/mentalhealt:latest` 수행 후 에러 없이 `Session done` (`Scanned=1`)이 찍히면 업데이트 통로가 정상입니다.

- [ ] **6-3. 실제 밤 12시 경과 후 다음 날 아침 확인:**
  - PC를 절전 모드 `안 함` 상태로 밤 12시를 넘겨 켜 둔 뒤, 다음 날 아침 관리자 PowerShell에서 아래 명령을 실행합니다.
    ```powershell
    docker logs --tail 30 watchtower
    ```
  - **정상 확인 기준:** `time="...-12-...T00:00:..."` 시각에 `Session done` 로그가 새로 한 줄 찍혀 있고, `http://localhost:3000`의 로그인 및 기존 자료가 그대로 유지되어 있으면 최종 통과입니다.

---

## 7단계. 테스트 종료 후 정리 (선택)

테스트용 PC에서 가짜 데이터와 컨테이너를 정리하려면 관리자 PowerShell에서 아래 순서로 중지·정리합니다.

```powershell
cd "C:\referral-system"
docker compose down
```
*(주의: 실제 운영 예정인 PC라면 `C:\referral-system\data` 폴더를 지운 뒤 초기 설정 마법사부터 실제 기관 정보로 다시 시작하면 됩니다.)*
