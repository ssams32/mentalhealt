# 로컬 한국어 OCR 언어 데이터 (`tessdata`)

- 파일: `kor.traineddata` (`tesseract-ocr/tessdata_fast`, LSTM fast 모델, 약 1.6MB)
- 라이선스: Apache License 2.0 (Copyright 1988-1995 Hewlett Packard Company, 2006-2022 Google Inc.)
- 출처: https://github.com/tesseract-ocr/tessdata_fast (`tesseract-ocr-kor` 배포판 동일 바이너리)

## 운영·보안 원칙 (로컬 번들링)

1. **저장소 내 로컬 번들링:** `kor.traineddata`를 저장소의 `server/mail-intake/tessdata/kor.traineddata`에 직접 포함한다. NAS 배포 시 `Dockerfile`의 `COPY server/ ./server/` 단계에서 이미지 안(`/app/server/mail-intake/tessdata/kor.traineddata`)으로 그대로 복사되므로, Docker 빌드 시점이나 컨테이너 실행 시점에 외부 네트워크(CDN·GitHub)에 접속하지 않는다.
2. **런타임 다운로드 차단:** `server/mail-intake/tesseractOcr.js`는 워커를 띄우기 전에 `tessdata` 경로가 URL이 아닌 로컬 디렉터리인지와 `kor.traineddata` 파일이 실제로 존재하는지를 먼저 확인한다. 파일이 없으면 `tesseract.js` 워커를 생성하지 않고 OCR 미사용(`usedOcr: false`, `needsManualReview: true`)으로 처리하므로 jsDelivr CDN 폴백이 절대 실행되지 않는다.
3. **읽기 전용 실행:** `createWorker('kor', 1, { langPath, gzip: false, cacheMethod: 'none' })`로 초기화하여 컨테이너가 일반 계정(`uid=1000`)으로 실행될 때도 작업 디렉터리에 캐시 파일을 쓰지 않는다.
