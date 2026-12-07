// 버전 관리 규칙:
// - 오류 수정·개선만 있으면 patch 올림 (예: 3.2.0 -> 3.2.1)
// - 새 기능이 들어가면 minor 올림 (예: 3.2.0 -> 3.3.0)
// - 버전은 하루에 한 번만 올립니다. 그날 첫 푸시 때만 APP_VERSION을 올리고,
//   같은 날 두 번째 이후 푸시는 버전을 그대로 두고 그날 버전 항목의 changes에
//   변경 내역을 추가합니다.

export interface ReleaseNote {
    readonly version: string;
    readonly date: string;
    readonly changes: readonly string[];
}

export const APP_VERSION = '3.4.0';

export const RELEASE_NOTES_PREVIEW_LIMIT = 5;

export const RELEASE_NOTES_START_NOTICE = 'v3.2.0부터 기록합니다';

export const RELEASE_NOTES: readonly ReleaseNote[] = [
    {
        version: APP_VERSION,
        date: '2026-12-07',
        changes: [
            '메일로 온 의뢰 항목이 비어 보이면 왜 비었는지와 읽히는 메일 형식을 화면에 안내합니다.',
            '의뢰 목록에서 중복 의심 쌍은 나중에 등록된 한 건만 보이고, 등록할 때 중복 경고를 보여줍니다.',
            '의뢰가 아닌 빈 메일(공지 메일 등)은 신규 의뢰 목록에 안 뜨게 고쳤습니다.',
            '홈 화면 위쪽 신규 의뢰 배너를 없애고 하단 알림으로 합쳤습니다.',
        ],
    },
    {
        version: '3.3.6',
        date: '2026-12-07',
        changes: [
            '메일로 받은 의뢰 검토 화면에서 근거가 항목마다 짧게 나오도록 고쳤습니다.',
        ],
    },
    {
        version: '3.3.5',
        date: '2026-12-07',
        changes: [
            '지출결의서 업로드할 때 과목이 안 맞는 행은 이제 미분류로 묶어서 보여주고, 한 번만 지정하면 다음부터 자동으로 잡힙니다.',
        ],
    },
    {
        version: '3.3.4',
        date: '2026-12-07',
        changes: [
            '전체 코드 검수에서 나온 중간 수준 문제 18건을 고쳤습니다.',
        ],
    },
    {
        version: '3.3.3',
        date: '2026-12-07',
        changes: [
            '전체 코드 검수에서 나온 높음 수준 문제 23건을 고쳤습니다.',
        ],
    },
    {
        version: '3.3.2',
        date: '2026-12-06',
        changes: [
            '전체 코드 검수에서 나온 치명적인 문제 14건을 고쳤습니다.',
        ],
    },
    {
        version: '3.3.1',
        date: '2026-12-06',
        changes: [
            '사례분석 풀브리핑에서 빠지던 데이터·동명이인·날짜 문제를 고쳤습니다.',
        ],
    },
    {
        version: '3.3.0',
        date: '2026-12-05',
        changes: [
            '메일 연동을 쓰지 않는 기관은 관리자 페이지에서 메일 연동을 끌 수 있습니다.',
        ],
    },
    {
        version: '3.2.0',
        date: '2026-12-05',
        changes: [
            '메일 연동: 비밀번호가 걸린 한글 첨부파일(HWP·HWPX)도 이제 열립니다.',
            '메일 연동: PDF 첨부파일 인식이 안정화되었습니다.',
            "신규 의뢰 표시가 '홈페이지 의뢰' 대신 '신규 의뢰로 표시'로 바뀌었습니다.",
            '의뢰·자살시도자 등록 창이 PC에서 넓어졌습니다.',
            "사이드바에 '홈0'이 보이던 오류를 고쳤습니다.",
            '담당팀을 고르면 그 팀 담당자만 보입니다.',
            '예산관리 팀 탭이 기관 설정 팀과 같아졌습니다.',
            '예산관리 탭 줄이 겹치던 문제를 고쳤습니다.',
            '등록 창이 모바일에서 깨지던 문제를 고쳤습니다.',
        ],
    },
];

export const getLatestReleaseNote = (): ReleaseNote => RELEASE_NOTES[0];
