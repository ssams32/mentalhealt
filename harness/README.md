# 의뢰대장 코딩 하네스 (단계 A+B)

에이전트와 개발자가 의뢰대장(`mentalhealt`) 저장소에서 작업할 때 반복 실수(`node_modules` 심링크 스테이징, 비밀 파일 유입, 대량 포맷 diff, CRLF 훼손, 미검증 푸시)를 코드·훅 단계에서 자동 차단하는 장치다.

하네스는 운영 코드(`server.js`, `App.tsx`, `components/**` 등)와 저장 데이터 형식을 바꾸지 않으며, 새 npm 의존성을 추가하지 않는다.

## 구성 파일

| 파일 | 역할 |
| --- | --- |
| `AGENTS.md` | 에이전트 핵심 지침 및 규칙별 강제 장치 대응표 |
| `harness/brief-template.md` | 작업 브리프 표준 틀 (범위·성공 기준 숫자·검증 명령·5단계 재발 방지·보고 형식) |
| `harness/bin/worktree-setup.sh` | 새 작업트리 생성 또는 기존 작업트리 재점검 (멱등 실행: `node_modules` 심링크 연결·노출 검사, `.githooks` 등록, 타입검사 스모크) |
| `harness/bin/format-check.mjs` | 변경·스테이징된 파일만 경량 포맷 검사·정리 (말미 개행, 탭/공백 혼용, 비제외 파일 CRLF, JSON 문법; CRLF 보존 파일 제외) |
| `.githooks/pre-commit` | 스테이징 검사 — `node_modules` 심링크 차단, 비밀 파일(`.env*`, `*secret*`, `*.pem`, `*.key`) 차단, `format-check --staged` 실행 |
| `.githooks/pre-push` | 푸시 전 관문 — 타입검사(`tsc --noEmit -p tsconfig.json`) + 전체 테스트(`node --test tests/*.test.js`) 통과 강제 |
| `tests/harnessHooksAndSetup.test.js` | 하네스 자체 회귀 테스트 (`node --test` 형식) |

## 1. 작업트리 만들기 및 세팅 (`worktree-setup.sh`)

새 작업트리를 만들면서 `node_modules` 심링크 연결, `core.hooksPath=.githooks` 설정, 타입검사 스모크까지 한 번에 수행한다. 이미 만들어진 작업트리에 같은 명령을 다시 실행해도 실패하지 않고 상태를 재점검한다(멱등).

```bash
# 새 브랜치와 작업트리를 기준 커밋(예: origin/main)에서 생성
bash harness/bin/worktree-setup.sh ~/workspace/mentalhealt-my-fix origin/main -b my-fix

# 이미 존재하는 현재 작업트리의 심링크·훅·타입검사 상태만 재점검
npm run harness:setup
# 또는
bash harness/bin/worktree-setup.sh
```

- `node_modules` 심링크가 `git status`에 미추적 파일로 노출되면(예: `.gitignore`가 `node_modules/`인 과거 커밋 기준) 경고를 삼키지 않고 원인과 해결 방법(`--copy-node-modules` 또는 `.gitignore` 반영 커밋 사용)을 출력한 뒤 중단한다.

## 2. Git 훅 켜기 (`.githooks/`)

`worktree-setup.sh` 실행 시 자동으로 `git config core.hooksPath .githooks`가 설정된다. 수동으로 켜려면 저장소 루트에서 아래 명령을 실행한다.

```bash
git config core.hooksPath .githooks
```

> 참고: VM 환경의 git 래퍼(`hatch-git` 등)가 `core.hooksPath`를 덮어쓰는 경우 `worktree-setup.sh`가 안내 메시지를 출력한다. 해당 환경에서는 커밋 전 `bash .githooks/pre-commit`을 직접 실행하거나 `git -c core.hooksPath=.githooks commit ...` 형식으로 검증할 수 있다.

## 3. 검사 돌리기

모든 검증 명령은 종료 코드를 가리지 않도록 파이프(`| tail`, `| grep`) 없이 실행한다.

```bash
# 변경된 파일만 포맷 검사 / 자동 정리 (저장소 전체 일괄 포맷 금지)
npm run harness:format
npm run harness:format:write

# 스테이징된 파일만 포맷 검사 + 심링크·비밀 파일 차단 점검
node harness/bin/format-check.mjs --staged
bash .githooks/pre-commit

# 빠른 정적 점검 (변경 파일 포맷 + TypeScript 타입검사)
npm run harness:check

# 작업 완료 전체 검증 (포맷 + pre-commit + 타입검사 + 전체 테스트)
npm run harness:verify

# 개별 표준 검증 명령
npx tsc --noEmit -p tsconfig.json
node --test tests/*.test.js
```

### 포맷 검사 규칙과 CRLF 제외 목록

이 저장소는 외부 포매터(`prettier` 등) 의존성을 두지 않고 Node 내장 모듈만으로 **변경된 파일**에 한해 다음 규칙만 검사한다.

1. 비어 있지 않은 텍스트 파일의 말미 개행(`\n`) 존재 여부
2. 줄 앞 들여쓰기의 탭(`\t` / 공백+탭 혼용) 금지
3. CRLF 제외 목록 밖 파일의 `\r\n` 줄바꿈 유입 금지
4. 변경된 `.json` 파일의 `JSON.parse` 문법 유효성

기존에 CRLF로 관리되는 파일(`components/budget/BudgetPage.tsx`, `Dockerfile`, Windows 설치 스크립트 `*.bat`·`*.ps1` 등 `CRLF_EXEMPT_FILES`)은 제외 목록에 등록되어 줄바꿈 변환이나 불필요한 대량 diff가 발생하지 않는다.

## 4. `pre-push` 관문과 우회법 (`--no-verify`)

`.githooks/pre-push`는 푸시 직전에 다음 두 관문을 순서대로 실행한다.

1. `npx tsc --noEmit -p tsconfig.json` (타입 오류 0건)
2. `node --test tests/*.test.js` (전체 테스트 통과, **약 3분 소요**)

`main` 브랜치 푸시가 곧 Synology NAS 운영 서버 자동 배포로 이어지므로 기본값을 전체 테스트 관문으로 둔다.

### 우회 방법 (사람 승인권자 전용)

직전에 이미 `npx tsc --noEmit -p tsconfig.json`과 `node --test tests/*.test.js` 전체 통과를 확인했고, 약 3분 재실행을 건너뛰어야 하는 작업 브랜치 백업 푸시나 긴급 상황에서만 **최종 승인권자(jun) 또는 승인받은 담당자**가 `--no-verify`를 사용한다.

```bash
git push --no-verify origin <브랜치명>
```

- **주의:** AI 에이전트는 어떠한 경우에도 승인 없이 `git commit` / `git push`를 실행하거나 `--no-verify`로 훅을 우회해서는 안 된다.
