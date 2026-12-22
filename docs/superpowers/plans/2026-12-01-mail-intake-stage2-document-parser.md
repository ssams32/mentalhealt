# 메일 의뢰 2단계: 로컬 문서 분석 모듈 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 로컬 파일 경로(PDF 등)를 받아 NAS 안에서만 마크다운·페이지 정보로 바꾸는 모듈을 만든다.

**Architecture:** `server/mail-intake/documentParser.js` 하나. `@llamaindex/liteparse` 라이브러리를 같은 프로세스에서 호출한다. 글자가 있는 PDF는 OCR 없이 읽고, OCR은 ocria-nano 모델이 설치된 경우에만 쓴다. 3~4단계(메일 수신, 의뢰 변환)는 이 모듈의 `parseDocument`만 사용한다.

**Tech Stack:** Node 20 ESM, `@llamaindex/liteparse` 2.21.5 (Apache-2.0), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-01-mail-ocr-referral-design.md`

## Global Constraints

- 외부 네트워크 호출 금지: `ocrServerUrl` 미설정, OCR 엔진은 `"ocria-nano"`만, Tesseract 금지(언어 데이터를 내려받을 수 있음).
- 모델이 없으면 OCR 끔(`ocrEnabled: false`). 모델은 git에 넣지 않음.
- 로그에 문서 본문·이름·연락처를 남기지 않음(파일명 대신 길이·페이지 수·처리 시간만).
- 테스트 자료는 합성 문서만(`tests/fixtures/mail-intake/`).
- 기존 파일 수정은 `package.json`·`package-lock.json`(의존성 추가)뿐.

## Review Focus

- 글자가 전혀 없는 스캔 PDF + 모델 미설치 → 빈 결과로 끝나지 말고 `needsManualReview: true`로 알려야 함 (Task 2 테스트).
- 깨진 파일·PDF가 아닌 파일 → 예외로 서버를 죽이지 말고 `{ error }` 형태로 돌려줘야 함 (Task 1 테스트).
- 큰 문서(수십 쪽) → 처리 시간이 길어져도 상한(`maxPages`, 기본 30)에서 멈춰야 함 (Task 1 테스트).
- 병합 셀 표 → 라벨과 값이 같은 줄에 남아 있어야 4단계 추출이 가능 (Task 1 테스트: "주소" 줄에 "이천시"가 함께 나옴).
- 모델이 반쯤 받아진 상태(`complete: false`) → OCR 사용으로 판단하면 안 됨 (Task 2 테스트).

---

### Task 1: 글자 PDF 분석

**Files:**
- Create: `server/mail-intake/documentParser.js`
- Create: `tests/fixtures/mail-intake/form-table.pdf`, `contract-text.pdf`, `mixed-text-image.pdf` (합성, Playwright로 1회 생성해 커밋)
- Create: `tests/mailDocumentParser.test.js`
- Modify: `package.json` (`@llamaindex/liteparse`: `2.21.5` 고정)

**Interfaces:**
- Produces: `parseDocument(filePath: string, options?: { maxPages?: number }) => Promise<ParsedDocument>`
  - `ParsedDocument = { markdown: string, pages: Array<{ pageNum: number, markdown: string }>, pageCount: number, elapsedMs: number, usedOcr: boolean, needsManualReview: boolean, error?: string }`

- [ ] **Step 1: 실패하는 테스트 작성** — `form-table.pdf`: `pageCount === 1`, `markdown`에 `| 성명 | 홍길동`과 `010-1234-5678` 포함, "주소"가 있는 줄에 "이천시" 포함, `usedOcr === false`, `needsManualReview === false`. `contract-text.pdf`(3쪽): `pageCount === 3`, 각 쪽 `markdown`이 비어 있지 않음. `maxPages: 2` → `pages.length === 2`. 텍스트 파일을 `.pdf` 이름으로 넘기면 throw 없이 `error`가 채워짐.
- [ ] **Step 2: 실행해 실패 확인** — `node --test tests/mailDocumentParser.test.js` → 모듈 없음으로 FAIL.
- [ ] **Step 3: 구현** — `new LiteParse(buildParserConfig(...))`(Task 2에서 정의, 이 단계에선 `ocrEnabled: false` 고정) → `parse(filePath)` 결과의 `pages[].markdown`을 `\n\n`으로 합침. `elapsedMs`는 `performance.now()` 차이. 예외는 잡아서 `{ error: 메시지 }`(본문 미포함)로 반환.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test` 전체 PASS.

### Task 2: OCR 사용 규칙(모델이 있을 때만, 외부 호출 없음)

**Files:**
- Modify: `server/mail-intake/documentParser.js`
- Create: `tests/fixtures/mail-intake/scan-image-only.pdf` (글자 없는 이미지 1쪽, 합성)
- Modify: `tests/mailDocumentParser.test.js`

**Interfaces:**
- Produces: `buildParserConfig({ ocrSetting: boolean, installedModels: Array<{ name: string, complete: boolean }>, maxPages: number }) => LiteParseConfig 일부` — OCR은 `ocrSetting && ocria-nano 설치·complete`일 때만 `{ ocrEnabled: true, ocrBackend: "ocria-nano" }`, 아니면 `{ ocrEnabled: false }`. `ocrServerUrl`은 어떤 경우에도 넣지 않음.
- `parseDocument`는 설치 여부를 `models.list()`로 확인해 `buildParserConfig`에 넘김.

- [ ] **Step 1: 실패하는 테스트 작성** — `buildParserConfig`: 모델 없음 → `ocrEnabled === false`; `complete: false` → `false`; 설치+설정 켬 → `ocrEnabled === true && ocrBackend === "ocria-nano"`; 설정 끔 → `false`; 어떤 입력에서도 결과에 `ocrServerUrl` 키 없음·`ocrBackend !== "tesseract"`. `scan-image-only.pdf` + 모델 없음 → `needsManualReview === true`, `usedOcr === false`. 소스 검사: `documentParser.js`가 `http`·`https`·`net`·`fetch`를 쓰지 않음.
- [ ] **Step 2: 실행해 실패 확인**
- [ ] **Step 3: 구현** — 위 규칙. `needsManualReview`는 OCR을 못 쓰는데 추출된 글자 수가 쪽당 20자 미만인 쪽이 하나라도 있을 때 `true`.
- [ ] **Step 4: 통과 확인** — `npm test` 전체 PASS, `npx tsc --noEmit` 0건, `npm run build` 성공.

### 검증(커밋 안 함, 보고용)

- 합성 PDF 3종 + 스캔 1종을 `parseDocument`로 돌려 쪽수·처리 시간·표 유지 여부를 표로 보고.
- 스캔 OCR 정확도는 이 환경에서 모델을 받을 수 없어 측정 불가 → NAS에서 `lit models pull ocria-nano` 후 같은 스크립트로 측정하도록 보고서에 명령 첨부.
