# AGENTS.md — 의뢰대장 (mentalhealt) 에이전트 지침

> 상위 원칙·도메인 규칙: `CLAUDE.md`, `DEPLOYMENT_SAFETY_RULES.md` · 코딩 철학: `docs/agent-coding-guidelines.md` · 하네스 사용법: `harness/README.md`
> 최종 승인권자: **jun** (별도 명시 승인 전 commit·push·merge·배포 금지 — `main` 푸시 시 NAS 실서버 자동 배포)

이 문서는 짧게 유지하며 모든 규칙에 **강제 장치**를 짝짓는다. 같은 실수가 두 번 나오면 지침에 줄을 더하기 전에 **구조 → 타입 → 린트/훅(해결책 포함 에러 메시지) → 테스트 → 지침(사람의 판단이 필요한 경우만 마지막)** 순서로 막고, 실수가 불가능해지면 해당 규칙을 이 문서에서 지운다.

## 1. 표준 검증 및 하네스 명령

| 시점 | 명령 | 통과 기준 |
| --- | --- | --- |
| 작업트리 생성·재점검 | `bash harness/bin/worktree-setup.sh [<경로> [<기준커밋>]] [-b <브랜치>]` (현재 트리: `npm run harness:setup`) | exit 0 (`node_modules` 심링크·노출 차단, `.githooks` 설정, 타입검사 스모크 통과) |
| 변경 파일 포맷 검사 | `node harness/bin/format-check.mjs` (수정은 `--write`, 스테이징은 `--staged`) | exit 0 (변경·스테이징 파일만 검사, CRLF 제외 목록 보존) |
| 커밋 전 훅 점검 | `bash .githooks/pre-commit` | exit 0 (`node_modules` 심링크·비밀 파일 차단 + 스테이징 포맷 통과) |
| 빠른 정적 점검 | `npm run harness:check` (`format-check` + `npx tsc --noEmit -p tsconfig.json`) | exit 0 (타입 오류 0건, 파이프 없이 종료 코드 확인) |
| **작업 완료 표준** | `npx tsc --noEmit -p tsconfig.json` 및 `node --test tests/*.test.js` (또는 `npm run harness:verify`) | **둘 다 exit 0** (파이프 없이 종료 코드·실측 통과 숫자 확인) |

## 2. 불변 규칙·금지 사항과 강제 장치

| 규칙 / 금지 사항 | 강제 장치 |
| --- | --- |
| **커밋·푸시·배포 금지:** 에이전트는 **코드 수정 + 테스트·검증**까지만 수행한다. commit·push·merge·배포 및 `--no-verify` 우회는 **jun** 별도 명시 승인 전 금지한다. | 승인된 커밋·푸시 시 `.githooks/pre-commit`·`.githooks/pre-push` 차단 관문 작동 + 브리프·교차 검수 |
| **데이터 형식 변경·새 삭제 코드 금지:** 저장 JSON 데이터 스키마·필드 형식을 바꾸거나 데이터를 지우는 코드를 새로 추가하지 않는다. 꼭 필요하면 수정하지 말고 이유를 보고한 뒤 멈춘다. | `tests/backupAndRestoreCore.test.js` 등 보존 회귀 테스트 + 브리프 허용 범위(`git diff`) 대조 |
| **개인정보 익명 원칙·비밀 파일 차단:** 상담·사례 실명·연락처·세부 기록과 운영 데이터(`data/`, `app/data/`), 비밀 파일(`.env*`, `*secret*`, `*.pem`, `*.key`)은 읽기·기재·스테이징을 금지한다. 예시·테스트·보고에는 **익명(`성+○○`, 예: `김○○`)**만 쓴다. | `.gitignore` + `.githooks/pre-commit` 비밀 파일 스테이징 차단 |
| **`node_modules` 심링크 커밋 및 `git add -A` 금지:** `git add -A` / `git add .`를 금지하고 반드시 `git add <파일>`로만 지정한다. `node_modules`(심링크 포함)는 절대 스테이징·커밋하지 않는다. | `.gitignore`(`node_modules`) + `harness/bin/worktree-setup.sh` 노출 검사 + `.githooks/pre-commit` 모드 `120000`·경로 차단 |
| **버전 1일 1버전 (`utils/releaseNotes.ts`):** `APP_VERSION`은 **그날 첫 푸시** 때만 하루 1회 올린다(수정·개선 patch, 신기능 minor). 같은 날 이후 푸시는 버전을 유지하고 당일 `changes` 항목만 추가한다(푸시 승인 전 임의 상향 금지). | `utils/releaseNotes.ts` 단일 원본 + 푸시 승인 시 교차 검수 |
| **전체 포맷 금지·CRLF 파일 보존:** 저장소 전체 포맷을 금지하고 변경 파일만 검사한다. `components/budget/BudgetPage.tsx`, `Dockerfile` 등 기존 CRLF 파일의 줄바꿈을 일괄 변환해 대량 diff를 만들지 않는다. | `harness/bin/format-check.mjs`(변경 파일 전용, 전체·폴더 인자 거부, `CRLF_EXEMPT_FILES` 제외) + `.githooks/pre-commit` |
| **회귀 테스트 추가·실측 보고·자기보고 금지:** 변경 동작을 검증하는 회귀 테스트(`tests/*.test.js`)를 추가하고, `npx tsc --noEmit -p tsconfig.json`(오류 0)과 `node --test tests/*.test.js`(전부 통과)를 **파이프 없이** 실행해 종료 코드와 실측 숫자를 보고한다. 땜질 주석·추측성 완료 보고 금지. | `.githooks/pre-push` + `harness/brief-template.md` 보고 형식 + 타 세션 교차 검수 |
