# 메일 의뢰 수신 + 첨부 로컬 분석 + 의뢰 검토 큐 — 설계서 (1단계)

- 작성: 2026-12-01 / 상태: **승인됨** (2026-12-01 jun)
- 근거: 지시서 「메일 수신 + 첨부파일 OCR 분석 + 의뢰 자동 접수」, 이 대화의 요구(외부 AI 미사용, 규칙 기반 추출, 첨부 원본 보존, 팀 배정)

## 1. 목표

센터 메일함에 온 의뢰 메일의 본문·첨부(PDF 우선)를 **NAS 안에서만** 읽어 의뢰 초안을 만들고, 직원이 검토 큐에서 확인·수정한 뒤 의뢰대장에 등록한다. 원본 메일과 첨부는 의뢰 기록에 남긴다.

- 비목표: 자동 등록(검토 없이 대장에 들어가는 것), 외부 AI·클라우드 OCR 사용, 기존 의뢰·설문·예산·홈페이지 API 흐름 변경.
- 실패로 보는 것: 틀린 값이 "확인됨"처럼 대장에 들어가는 것, 메일 내용이나 첨부가 NAS 밖으로 나가는 것, 같은 메일이 의뢰 두 건이 되는 것.

## 2. 확인한 사실 (지시서 §4 대조)

| 항목 | 지시서 | 확인 결과 | 근거 |
|---|---|---|---|
| LiteParse 패키지 | `npm i -g @llamaindex/liteparse` | 맞음. 2.21.5, Apache-2.0, Node ≥18, Linux x64 **musl(Alpine)용 바이너리 있음** | `npm view` |
| 모델 받기 | `lit models pull ocria-nano` | 맞음(README). CLI 도움말 예시는 `ocria-nano@latest`, 실제로 v1.0.0을 받음. 받는 곳은 huggingface.co, ONNX Runtime 함께 받음, sha256 고정 검증. 인터넷 없는 곳은 `--from <폴더>`로 설치 가능 | 직접 실행, LiteParse README |
| 모델 라이선스 | modified Open RAIL-M, 개인·연구용 | 받기 시 안내: "가중치는 LiteParse 라이선스가 아니라 ocria-nano 모델 라이선스(LICENSE 파일)를 따르며 받으면 동의한 것으로 봄" → §7-2 | 직접 실행, 라이선스 원문은 §7-2 |
| 한국어 | CJK 인식기 포함 | README상 OCRia-nano-1은 CJK 인식기를 갖고 줄마다 문자 종류를 스스로 판별(`--ocr-language`는 Tesseract 전용). **한국어를 이름으로 명시한 문장은 없음** → 실제 한국어 스캔 문서로 확인 필요 | LiteParse README |
| 출력 | markdown / JSON | 맞음. `--format json|text|markdown` | `lit parse --help` |
| 글자 PDF 분석 | — | 한국어 의뢰서 표 PDF 1쪽 **7ms**, 표 유지. 단 병합 셀은 칸이 어긋나고 라벨과 값이 붙음(`의뢰사유 자살 | 시도 후 |`) | 합성 PDF 실측 |
| 스캔 PDF OCR | 426ms/쪽 | README 수치는 16 vCPU에서 초당 27.8쪽(코어당 약 0.58초/쪽), ParseBench-2 59.2점, 파라미터 810만. 426ms라는 수치와 공개일 2026-11-23은 README에서 **확인 못 함**. 이 환경은 huggingface.co 접속 차단으로 모델 설치·실측 불가 | LiteParse README |
| Tesseract "유지" | 대안으로 유지 | 의뢰대장은 지금 Tesseract를 **쓰지 않음**(import가 주석 처리됨). 대안이 되려면 새로 넣어야 함 | 코드 |
| 검토 큐 | `PENDING_STAFF_REVIEW` | 맞음. 홈페이지 API 엔진이 대기 목록(PendingReferrals)에 `referralStatus: "PENDING_STAFF_REVIEW"`와 빠진 필수 항목(`missingFields`, 12개 기준)을 넣음 | `server/external-api/intakeAdapter.js` |

필수 12개 중 진단명·조치결과·종결여부·담당자·위기등급·담당팀은 직원이 정하는 값이라 의뢰서에 없다. **사실상 모든 메일 의뢰는 검토 큐로 간다**(지시서 의도와 같음).

## 3. 구조

`server/mail-intake/`에 독립 모듈로 만들고 `server.js`에는 import와 마운트 두 줄만 추가한다(홈페이지 API 엔진과 같은 방식).

```
메일함 ──(5분마다)──> mailSource ──> 원본 저장(본문·첨부) ──> 분석(liteparse) ──> 항목 추출(규칙)
                                                                                    │
            의뢰대장 등록 <── 직원 검토·수정 <── 검토 큐(대기 목록, 출처 "메일") <──┘
```

| 모듈 | 하는 일 |
|---|---|
| `mailSource` | 메일 가져오기. 공급자별 구현 하나(§7-1에서 정함). 메일 고유 ID 반환 |
| `mailStore` | 메일 본문·첨부를 `DATA_DIR/mail-intake/<메일ID>/`에 저장, 처리 상태 기록(`MailIntake.json`) |
| `documentParser` | `lit parse` 실행(로컬 파일 → markdown/json). 글자 PDF는 `--no-ocr`로 먼저, 글자가 없으면 OCR. **네트워크 호출 없음** |
| `referralExtractor` | 규칙으로 항목 추출: 성명, 생년월일→연령, 성별, 연락처, 주소→지역, 의뢰기관·의뢰자, 의뢰일, 의뢰사유. 값마다 근거 문장과 "확인 필요" 표시. 못 찾으면 비움 |
| `intake` | 대기 목록에 넣기(홈페이지 엔진의 매핑·멱등성·격리 방식 재사용), 실패는 재처리 목록 |
| `router` | 관리자 설정(켜기/끄기, 주기, OCR 켜기/끄기, 연결 시험), 검토 큐 조회·수정·등록·제외 |

데이터 한 건(메일 1통)의 모양:

```
{ mailId, receivedAt, from, subject, status: new|parsed|needs_review|registered|excluded|failed,
  attachments: [{ fileName, storedPath, sha256, pages, parseMs, markdownPath, jsonPath, usedOcr }],
  extracted: { name, birthDate, age, gender, phone, address, region, agency, requesterName,
               requestDate, reason, … }, evidence: { 필드: "원문 줄" }, missingFields: [...], error }
```

## 4. 화면

- **관리자 페이지 → "메일 연동" 탭:** 연결 상태, 마지막 확인 시각, 가져온 건수·실패 건수, 켜기/끄기, 주기, OCR 켜기/끄기, "지금 확인" 버튼. 비밀값은 화면에서 입력하지 않고 NAS 설정에서만 넣는다.
- **검토 큐:** 기존 홈 화면의 홈페이지 의뢰 목록에 "메일" 배지로 함께 표시. 상세에서 보낸 사람·제목·받은 시각, 첨부 열기, 분석 결과(마크다운), 추출 항목 표(근거 문장 옆에 표시)를 보여 준다. "의뢰대장으로 가져오기"는 기존 홈페이지 의뢰처럼 등록 폼을 미리 채워서 연다. 등록하면 첨부와 메일 원문(.eml 또는 본문 텍스트)이 의뢰 첨부로 붙는다. "제외"는 어제 만든 제외·되살리기를 그대로 쓴다.

## 5. 보안·운영

- 메일 계정 비밀값은 환경변수/Docker Secrets만. 코드·GitHub·로그에 넣지 않음. 로그에는 메일ID·건수·오류 코드만 남김(본문·이름·연락처 금지).
- 모델 파일(60~75MB 예상)은 git에 넣지 않고 NAS 볼륨(`/app/models`)에 둠. NAS가 huggingface.co에 접속할 수 없으면 PC에서 받아 폴더째 복사.
- 원본 메일·첨부는 대상자 정보이므로 의뢰 첨부와 같은 권한(재직 직원 열람, 열람 기록)으로 다룸.

## 6. 단계와 검증

지시서 2~5단계 그대로. 단계마다 멈추고 보고. 회귀 테스트(`node --test`)를 단계마다 추가: 추출 규칙(합성 의뢰서 텍스트), 멱등성(같은 메일 두 번), 첨부 없는 메일 건너뛰기, 필수 항목 누락 시 등록 안 됨, 외부 호출 없음(분석 모듈이 네트워크 모듈을 쓰지 않음을 검사).

## 7. 결정 사항

| 번호 | 내용 | 상태 |
|---|---|---|
| 1 | **메일 계정: Gmail + Outlook(기관 Microsoft 365)** (2026-12-01 jun 결정). 관리자 페이지 "메일 연동" 탭에서 계정별 켜기/끄기·라벨(폴더) 이름·연결 시험·지금 확인. 비밀값은 NAS 환경변수만: Gmail은 IMAP + 앱 비밀번호(`GMAIL_IMAP_USER`, `GMAIL_APP_PASSWORD`), Outlook은 Microsoft가 기본 인증을 막아 앱 전용 OAuth(client credentials, `IMAP.AccessAsApp` + 관리자 동의 + Exchange 서비스 주체·메일함 권한)로 `OUTLOOK_TENANT_ID`, `OUTLOOK_CLIENT_ID`, `OUTLOOK_CLIENT_SECRET`, `OUTLOOK_MAILBOX`. 저장하는 토큰 없음. 기본값은 두 계정 모두 꺼짐, 라벨(폴더) `의뢰서` | 확정 |
| 2 | OCRia-nano-1 라이선스 업무용 가능 여부 | **jun 판단: 사용 가능** (2026-12-01, "비영리 공공기관 업무, NAS 내부 실행"). 라이선스 원문은 작업 환경에서 열지 못해 미확인 — 아래 「라이선스 확인」 |
| 3 | 주기 5분, 첨부 범위 PDF·HWP·HWPX·메일 본문 / 사진은 원본만 보관. 암호 PDF는 메일 제목·본문·파일명에서 찾은 후보로 열기(값은 저장·로그 안 함). 암호 HWP·배포용 HWP·암호 HWPX는 공개 규격에 해제 방법이 없어 "검토 필요" | 2026-12-01 jun 요청으로 HWP·암호 처리 추가 |
| 4 | 같은 컨테이너에서 실행, OCR 엔진이 Alpine에서 안 돌면 OCR만 별도 컨테이너 | 내 제안 (NAS에서 확인) |
| 5 | 팀 배정·팀장 배분 | **이번 범위에서 제외, 나중에 별도 작업** (2026-12-01 jun 결정) |

새 의존성(내 제안, 이유): `imapflow`(Gmail IMAP 접속), `mailparser`(메일 본문·첨부 분리), `@llamaindex/liteparse`(문서 분석). 셋 다 로컬에서만 동작하고 메일·문서를 외부로 보내지 않음.

## 라이선스 확인

- LiteParse 코드: Apache-2.0 (npm, GitHub) — 업무용 사용 문제없음.
- OCRia-nano-1 가중치: 모델을 받을 때 CLI가 "LiteParse 라이선스가 아닌 ocria-nano 모델 라이선스를 따르며, 받으면 동의한 것으로 본다"고 안내함. **라이선스 원문은 huggingface.co에 있는데 이 작업 환경에서 접속이 막혀 읽지 못함.** 지시서의 "modified Open RAIL-M, 개인·연구용"은 확인도 반박도 못 한 상태.
- 확인 방법: jun이 브라우저로 https://huggingface.co/llamaindex/OCRia-nano-1 의 LICENSE를 열어 ① 상업·업무용 허용 여부 ② 공공기관 사용 ③ 의료·건강 정보 처리 같은 용도 제한 조항을 확인(또는 원문을 복사해 전달).
- 업무용 불가 시: OCR 없이 글자 PDF만 자동 분석(위 실측처럼 정확), 스캔 문서는 "원본 확인 필요"로 큐에 넣는 방식으로 1차 진행. Tesseract는 대안이 되려면 새로 설치해야 함(현재 미사용).
- **2026-12-11 확정 (Tesseract 로컬 OCR 채택):** 상업·운영 라이선스 제약이 없는 Tesseract(Apache-2.0, `tesseract.js` WASM + 공식 `tessdata_fast` 한국어 데이터 `kor.traineddata`)를 기본 스캔 OCR 엔진으로 채택함. `kor.traineddata`(약 1.6MB)는 런타임 CDN 다운로드나 Docker 빌드 시 외부 요청 없이 저장소의 `server/mail-intake/tessdata/kor.traineddata`에 직접 묶어 `COPY server/ ./server/`로 배포하며, 글자가 부족한 PDF 쪽(LiteParse PDFium `screenshot` 200 DPI 렌더링)과 PNG·JPG 이미지 첨부에만 로컬 실행하고 `usedOcr: 'tesseract'`로 기록함. 검토 큐 수동 확인 원칙은 그대로 유지함.
