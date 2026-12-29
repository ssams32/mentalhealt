
import { User, Referral, SuicideAttempterReferral, PageConfig, Team, Staff, SuicideCategory, SuicideRiskLevel, SuicideLinkagePath } from './types';
import { REFERRAL_PATH_OPTIONS } from './shared/referralDomain';
import { SUICIDE_DISPOSAL_PROOF_OPTIONS } from './shared/suicideAccess';

export { REFERRAL_PATH_OPTIONS, SUICIDE_DISPOSAL_PROOF_OPTIONS };

export const initialUsers: User[] = [];

export const VOICE_CALLS_VISIBLE = false;

// 담당자 선택 드롭다운에 사용될 직원 목록
export const STAFF_LIST: Staff[] = [
    { name: '이상담사', team: '증진팀' },
    { name: '박상담사', team: '증진팀' },
    { name: '김관리자', team: '회복팀' },
    { name: '최상담사', team: '아동청소년' },
    { name: '김상담사', team: '자살예방센터' },
    { name: '정상담사', team: '증진팀' },
    { name: '송상담사', team: '남부분소' },
];


export const DIAGNOSIS_OPTIONS = ['우울증', '조현병', '조울증', '물질중독', '불안장애', '아동기정신질환 및 정신건강문제', '행위중독', '치매', '구분하기 어려움', '기타질환'];
export const CRI_LEVELS: Record<'a' | 'b' | 'c' | 'd' | 'e', string> = { a: 'A등급(위기)', b: 'B등급(고위험)', c: 'C등급(중위험)', d: 'D등급(저위험)', e: 'E등급(관찰)' };
export const GENDER_OPTIONS: ('남성' | '여성' | '기타')[] = ['남성', '여성', '기타'];
export const DISPOSAL_REASON_OPTIONS = ['기타', '부재', '서비스거부', '연락처오류'];
export const PROCESSING_STATUS_OPTIONS = ['서비스동의', '거부', '처리중', '개인정보파기'];
export const REGISTRATION_STATUS_OPTIONS = ['등록', '미등록', '확인중', '기등록', '기등록자', '종결'];
export const INTERVENTION_STATUS_OPTIONS = ['일반상담(미등록)', '자살위기지원서비스(등록_미등록)', '퇴록(등록)', '연계(등록)'];
export const ACTION_RESULT_OPTIONS = ['기타조치', '등록관리(기등록 포함)', '서비스연계', '정보제공', '종결', '지속상담', '처리중', '치료연계'];
export const INFO_TARGET_OPTIONS = ['자살시도자', '자살시도자 가족', '자살유족'];
export const SUICIDE_CATEGORY_OPTIONS: SuicideCategory[] = ['해당없음', '시도자', '유족', '고위험군'];
export const SUICIDE_RISK_LEVEL_OPTIONS: SuicideRiskLevel[] = ['미평가', '고', '중', '저'];
export const SUICIDE_LINKAGE_PATH_OPTIONS: SuicideLinkagePath[] = ['미지정', '경찰', '소방', '병원 퇴원', '기타'];

export const AGE_BRACKETS = ['10대', '20대', '30대', '40대', '50대', '60대', '70대', '80대 이상', '미상'];
export const MONTH_LABELS = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'];

export const INTERVENTION_GUIDE_TEXT = `[작성 예시 - 가짜 합성 데이터]
자살시도력 : (+) 1차 20XX년 X월 자해 시도(예시), 2차 20XX년 X월 약물 과량복용 시도(예시)
정신과 약물복용 및 치료여부 : 20XX년 X월 OO병원 응급실 내원 후 퇴원, 외래 치료 권유받았으나 치료 중단 이력 있음(예시)
음주여부 : 주 X회 음주 / 식사 및 수면 : 수면 불규칙(예시)
진단명 : 예시 진단명 (우울 에피소드 등)
약물 : (아침) 예시약물 A 0mg, 예시약물 B 0mg / (저녁) 예시약물 C 0mg
외래병원 : OO정신건강의학과의원
보호요인 : 반려동물 돌봄 의지 / 지지체계 : 지인 1인
주호소 및 개입내용 : 1인 가구로 구직 및 경제적 어려움 호소. 약물 임의 중단 후 증상 악화되어 OO정신건강의학과의원 외래 동행 연계, OO시청 긴급복지 및 OO의료원 신체치료 자원 연계 진행(예시)
현상황 : 등록을 위해 초기 상담 진행 중`;

export const initialReferrals: Referral[] = [];

export const initialSuicideAttempterReferrals: SuicideAttempterReferral[] = [];

export const PAGES_CONFIG: Record<string, PageConfig> = {
    home: { title: '홈', icon: 'fa-solid fa-house', color: 'text-indigo-600', bg: 'bg-indigo-50', activeBg: 'bg-indigo-100', activeText: 'text-indigo-700' },
    referrals: { title: '의뢰 관리', icon: 'fa-solid fa-users', color: 'text-blue-600', bg: 'bg-blue-50', activeBg: 'bg-blue-100', activeText: 'text-blue-700' },
    suicideAttempters: { title: '자살시도자', icon: 'fa-solid fa-heart-pulse', color: 'text-rose-500', bg: 'bg-rose-50', activeBg: 'bg-rose-100', activeText: 'text-rose-700' },
    caseAnalysis: { title: '사례 분석 시스템', icon: 'fa-solid fa-magnifying-glass-chart', color: 'text-purple-600', bg: 'bg-purple-50', activeBg: 'bg-purple-100', activeText: 'text-purple-700' },
    data: { title: '데이터 관리', icon: 'fa-solid fa-database', color: 'text-emerald-600', bg: 'bg-emerald-50', activeBg: 'bg-emerald-100', activeText: 'text-emerald-700' },
    reports: { title: '통계/보고서', icon: 'fa-solid fa-chart-pie', color: 'text-amber-500', bg: 'bg-amber-50', activeBg: 'bg-amber-100', activeText: 'text-amber-700' },
    voiceCalls: { title: '음성 전화 관리', icon: 'fa-solid fa-phone-volume', color: 'text-violet-600', bg: 'bg-violet-50', activeBg: 'bg-violet-100', activeText: 'text-violet-700' },
    surveyManagement: { title: '온라인 설문관리', icon: 'fa-solid fa-clipboard-list', color: 'text-teal-600', bg: 'bg-teal-50', activeBg: 'bg-teal-100', activeText: 'text-teal-700' },

    budget: {
        title: '예산 관리',
        color: 'text-cyan-600',
        activeBg: 'bg-cyan-50',
        activeText: 'text-cyan-700'
    },
    accounts: {
        title: '계정 관리',
        color: 'text-slate-600',
        activeBg: 'bg-slate-100',
        activeText: 'text-slate-900'
    },
    assets: {
        title: '자산 관리',
        icon: 'fa-solid fa-map',
        color: 'text-orange-600',
        bg: 'bg-orange-50',
        activeBg: 'bg-orange-100',
        activeText: 'text-orange-700'
    },
    genogram: {
        title: '가계도 보조도구',
        icon: 'fa-solid fa-diagram-project',
        color: 'text-cyan-600',
        bg: 'bg-cyan-50',
        activeBg: 'bg-cyan-100',
        activeText: 'text-cyan-700'
    },
    mseAssistant: {
        title: 'MSE 보조도구',
        icon: 'fa-solid fa-pen-line',
        color: 'text-teal-600',
        bg: 'bg-teal-50',
        activeBg: 'bg-teal-100',
        activeText: 'text-teal-700'
    },
    ocroOrganizer: {
        title: '접수상담 정리기',
        icon: 'fa-solid fa-file-lines',
        color: 'text-indigo-600',
        bg: 'bg-indigo-50',
        activeBg: 'bg-indigo-100',
        activeText: 'text-indigo-700'
    }
};

export const TEAMS_CONFIG: Record<Team, { title: string, icon: string }> = {
    '증진팀': { title: '증진팀', icon: 'fa-bullseye' },
    '회복팀': { title: '회복팀', icon: 'fa-seedling' },
    '자살예방센터': { title: '자살예방센터', icon: 'fa-truck-medical' },
    '아동청소년': { title: '아동청소년', icon: 'fa-child' },
    '남부분소': { title: '남부분소', icon: 'fa-building' }
};

export const ALL_TEAMS: Team[] = Object.keys(TEAMS_CONFIG) as Team[];
export const MAIN_TEAMS: Team[] = ['증진팀', '회복팀', '자살예방센터', '아동청소년', '남부분소'];

export const TEAM_CODES: Record<Team, string> = {
    '증진팀': 'JJ',
    '회복팀': 'HB',
    '자살예방센터': 'JY',
    '아동청소년': 'AC',
    '남부분소': 'NB'
};

export const NAMBU_SUB_TEAMS = ['회복', '아청', '자살', '청년'];

export const REFERRAL_EXCEL_HEADERS: Partial<Record<keyof Referral, string>> = {
    refNo: '의뢰번호', name: '이름', phone: '연락처', gender: '성별', age: '나이',
    requestDate: '의뢰일', team: '담당팀', subTeam: '세부팀', assignee: '담당자',
    region: '지역', referralPath: '의뢰경로', requestAgency: '의뢰기관',
    diagnosisName: '진단명', criLevel: '위험도(CRI)', actionResult: '조치결과',
    closureStatus: '종결상태', interventionContent: '개입내용',
    diagnosisProtectionRequest: '진단/보호의뢰', writtenRequest: '공문접수',
    phoneRequest: '전화접수', policeIntervention: '경찰동행', reply: '회신여부',
    replyStatus: '회신상태', attachments: '첨부파일 수', notes: '노트', latestNote: '최근 노트',
    requestorName: '의뢰자 성명', isUnregistered: '미등록 여부', officialDoc: '의뢰공문',
    suicideCategory: '자살구분', suicideRiskLevel: '자살위험도', suicideLinkagePath: '자살연계경로'
};

export const SA_EXCEL_HEADERS: Record<keyof Omit<SuicideAttempterReferral, 'details' | 'version' | 'updatedAt' | 'lastModifiedBy' | 'noteCount' | 'latestNote' | 'latestNoteAuthor' | 'latestNoteDate' | 'attachmentCount' | '_isSummary' | 'counselingTime' | 'counselingDurationMinutes' | 'mhisTransferStatus' | 'mhisLastFailureReason' | 'mhisDedupeHash' | 'mhisActiveQueueId'>, string> = {
    uid: '의뢰번호', sn: '일련번호', name: '이름', receiptDate: '접수일자', gender: '성별',
    age: '나이', birthDate: '생년월일', region: '지역',
    requestAgency: '의뢰기관', requesterInfo: '의뢰자 정보', remarks: '비고', pic: 'PIC', infoTarget: '정보제공대상',
    processingStatus: '처리구분', disposalReason: '미동의/미연계 사유',
    interventionStatus: '개입현황', registrationStatus: '등록여부',
    team: '담당팀', assignee: '담당자', notes: '최근 노트', attachments: '첨부파일 수',
    phoneNumber: '전화번호', address: '주소', privacyAcquisitionDate: '개인정보동의일', nextContactDate: '다음 연락일', closedDate: '종결일자',
    absenceStartDate: '부재시작일', absenceTargetCount: '부재목표회차', absenceCompletedCount: '부재완료회차', absencePeriodDays: '부재기간일수',
    disposalProofMethods: '파기증빙수단', disposalProofOther: '파기증빙기타',
    suicideRiskLevel: '자살위험도', suicideLinkagePath: '자살연계경로'
};
