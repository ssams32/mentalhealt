import * as XLSX from 'xlsx';
import { saveAs } from 'file-saver';
import { IspPlan, BriefingMember, BriefingSession, BriefingComment } from '../types';
import { formatLocalDateKey, parseExcelDateKey } from './date';
import { sanitizeExcelAoa, sanitizeWorksheetStrings } from './excelSanitize';

/**
 * 상태평가 16개 영역 고정 라벨표 (설계서 §2 표기 기준)
 */
export const ISP_NEED_LABELS = [
    '자살·자해 및 타해 위험',
    '정신과적 증상',
    '정신약물관리',
    '스트레스 상태',
    '신체질환',
    '음주 및 중독문제',
    '개인위생관리',
    '일상생활관리',
    '가족자원',
    '가족관계',
    '사회적 관계',
    '공공서비스 활용능력',
    '주거',
    '경제활동 지원',
    '취업 및 학업욕구',
    '고용 및 교육가능성',
] as const;

export type IspNeedLabel = typeof ISP_NEED_LABELS[number];

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;

/**
 * 사람 이름 정규화 (NFC 정규화, 제로폭 문자 제거, 공백 제거)
 */
export const normalizePersonName = (value: any): string => {
    if (value == null) return '';
    return String(value).normalize('NFC').replace(ZERO_WIDTH_RE, '').replace(/\s+/g, '');
};

/**
 * 동명이인 구분 표기(괄호·영문·숫자 접미사)를 제거한 보조 매칭용 기본 이름 추출
 */
export const extractBasePersonName = (value: any): string => {
    const norm = normalizePersonName(value);
    if (!norm) return '';
    return norm
        .replace(/\([^)]*\)$/g, '')
        .replace(/[A-Za-z0-9]+$/g, '');
};

export type MemberIdentityKey = `reg:${string}` | `name:${string}::${string}`;

export type BriefingJoinStatus =
    | '확정연결_등록번호'
    | '확정연결_단일이름'
    | '확정연결_속성분리'
    | '동명이인_확인필요'
    | '개입없음'
    | 'ISP미수립';

export const buildMemberIdentityKey = (
    normalizedRegNo: string | undefined,
    normName: string,
    counselorKey: string,
): MemberIdentityKey => {
    const cleanReg = String(normalizedRegNo || '').replace(/[^a-zA-Z0-9]/g, '');
    if (cleanReg) return `reg:${cleanReg}`;
    return `name:${normName}::${normalizePersonName(counselorKey)}`;
};

/**
 * 대상자 이름 익명화 강제 (첫 글자 + '00')
 * 이미 '김00', '이○○' 형태이면 유지
 */
export const anonymizeMemberName = (rawName: string): string => {
    const name = normalizePersonName(rawName);
    if (!name) return '익00';
    // 이미 김00 또는 김○○ 형태인 경우
    if (/^.[0○]{2,}$/.test(name)) return name;
    const firstChar = name.charAt(0);
    return `${firstChar}00`;
};

/**
 * Q열 장단기 목표 파싱: <장기목표>와 <단기목표> 블록 분리
 */
export const parseGoals = (goalsRaw: string | undefined): { longTermGoal: string; shortTermGoal: string; isSplit: boolean } => {
    if (!goalsRaw) {
        return { longTermGoal: '', shortTermGoal: '', isSplit: false };
    }

    const raw = String(goalsRaw).trim();
    const longMatch = raw.match(/<장기\s*목표>([\s\S]*?)(?=<단기\s*목표>|$)/i);
    const shortMatch = raw.match(/<단기\s*목표>([\s\S]*)$/i);

    if (longMatch && shortMatch) {
        return {
            longTermGoal: longMatch[1].trim(),
            shortTermGoal: shortMatch[1].trim(),
            isSplit: true
        };
    }

    // 분리 표기가 없으면 원문 전체를 장기목표에 담고 분리 실패 플래그
    return {
        longTermGoal: raw,
        shortTermGoal: '',
        isSplit: false
    };
};

/**
 * 관리구분 정규화: 집중 / 유지 / 일시 / 미분류
 */
export const normalizeManagementCategory = (categoryRaw: any): '집중관리' | '유지관리' | '일시관리' | '미분류' => {
    if (!categoryRaw) return '미분류';
    const cat = String(categoryRaw).replace(/\s+/g, '');
    if (cat.includes('집중')) return '집중관리';
    if (cat.includes('유지')) return '유지관리';
    if (cat.includes('일시')) return '일시관리';
    return '미분류';
};

/**
 * 관리구분별 월 목표 세션 빈도 (개별+자원 합산, 부재 제외)
 */
export const getTargetFrequencyPerMonth = (normalizedCategory: '집중관리' | '유지관리' | '일시관리' | '미분류'): number => {
    switch (normalizedCategory) {
        case '집중관리': return 4;
        case '유지관리': return 1;
        case '일시관리': return 1;
        default: return 0;
    }
};

export interface MonthlyAchievement {
    yearMonth: string; // YYYY-MM
    target: number;
    actual: number;
    achieved: boolean;
}

export interface SuitabilityEvaluation {
    suitability: '적정' | '부족' | '개입없음' | '판정제외';
    isExcessive: boolean; // 월평균이 목표의 150% 초과
    targetMonthly: number;
    actualMonthlyAvg: number;
    totalTargetMonths: number;
    achievedMonthsCount: number;
    achievementRate: number; // 0.0 ~ 1.0
    monthlyAchievements: MonthlyAchievement[];
    longestGapDays: number;
    daysSinceLastSession: number | null;
    verdictText: string;
}

/**
 * 적절성 판정 순수 함수 (설계서 §6 기준)
 */
export const evaluateSuitability = (params: {
    managementCategory: string;
    sessions: BriefingSession[]; // 해당 대상자의 전체 세션
    establishedDateStr?: string; // YYYY-MM-DD
    dateRange: { start: string; end: string };
    today?: Date;
}): SuitabilityEvaluation => {
    const { managementCategory, sessions, establishedDateStr, dateRange } = params;
    const today = params.today ? new Date(params.today) : new Date();
    today.setHours(0, 0, 0, 0);

    const normCat = normalizeManagementCategory(managementCategory);
    const targetFreq = getTargetFrequencyPerMonth(normCat);

    // 날짜 범위
    const startD = dateRange.start ? new Date(dateRange.start) : new Date('2026-01-01');
    const endD = dateRange.end ? new Date(dateRange.end) : new Date('2026-12-31');
    endD.setHours(23, 59, 59, 999);

    // 유효 개입 세션 필터 (날짜 범위 내 + 부재(노쇼) 제외)
    const validSessions = sessions.filter(s => {
        if (s.absent) return false;
        if (!s.date) return false;
        const sd = new Date(s.date);
        return sd >= startD && sd <= endD;
    });

    // 정렬 (날짜 오름차순: 간격 계산용)
    const ascSessions = [...validSessions].sort((a, b) => (a.date < b.date ? -1 : 1));

    // 최장 개입 공백 계산
    let longestGapDays = 0;
    if (ascSessions.length > 1) {
        for (let i = 1; i < ascSessions.length; i++) {
            const d1 = new Date(ascSessions[i - 1].date).getTime();
            const d2 = new Date(ascSessions[i].date).getTime();
            const diffDays = Math.round((d2 - d1) / (1000 * 3600 * 24));
            if (diffDays > longestGapDays) longestGapDays = diffDays;
        }
    }

    // 최근 개입 경과일 계산
    let daysSinceLastSession: number | null = null;
    if (ascSessions.length > 0) {
        const lastSessionDate = new Date(ascSessions[ascSessions.length - 1].date);
        lastSessionDate.setHours(0, 0, 0, 0);
        daysSinceLastSession = Math.max(0, Math.round((today.getTime() - lastSessionDate.getTime()) / (1000 * 3600 * 24)));
    }

    // 판정 대상 월 산정: max(선택 시작월, ISP 수립월) ~ 선택 종료월
    let evalStartYear = startD.getFullYear();
    let evalStartMonth = startD.getMonth() + 1;

    if (establishedDateStr) {
        const estD = new Date(establishedDateStr);
        if (!isNaN(estD.getTime())) {
            const estYear = estD.getFullYear();
            const estMonth = estD.getMonth() + 1;
            if (estYear > evalStartYear || (estYear === evalStartYear && estMonth > evalStartMonth)) {
                evalStartYear = estYear;
                evalStartMonth = estMonth;
            }
        }
    }

    const evalEndYear = endD.getFullYear();
    const evalEndMonth = endD.getMonth() + 1;

    // 월별 세션 수 카운트
    const countByYearMonth: Record<string, number> = {};
    validSessions.forEach(s => {
        const ym = s.date.substring(0, 7); // YYYY-MM
        countByYearMonth[ym] = (countByYearMonth[ym] || 0) + 1;
    });

    const monthlyAchievements: MonthlyAchievement[] = [];
    let curY = evalStartYear;
    let curM = evalStartMonth;

    while (curY < evalEndYear || (curY === evalEndYear && curM <= evalEndMonth)) {
        const ym = `${curY}-${String(curM).padStart(2, '0')}`;
        const actual = countByYearMonth[ym] || 0;
        monthlyAchievements.push({
            yearMonth: ym,
            target: targetFreq,
            actual,
            achieved: actual >= targetFreq
        });

        curM++;
        if (curM > 12) {
            curM = 1;
            curY++;
        }
    }

    const totalTargetMonths = monthlyAchievements.length;
    const achievedMonthsCount = monthlyAchievements.filter(m => m.achieved).length;
    const achievementRate = totalTargetMonths > 0 ? achievedMonthsCount / totalTargetMonths : 0;
    const totalActualSessions = validSessions.length;
    const actualMonthlyAvg = totalTargetMonths > 0 ? Math.round((totalActualSessions / totalTargetMonths) * 10) / 10 : 0;

    let suitability: '적정' | '부족' | '개입없음' | '판정제외' = '적정';
    if (normCat === '미분류' || targetFreq === 0 || totalTargetMonths === 0) {
        suitability = '판정제외';
    } else if (totalActualSessions === 0) {
        suitability = '개입없음';
    } else if (achievementRate >= 0.8) {
        suitability = '적정';
    } else {
        suitability = '부족';
    }

    const isExcessive = targetFreq > 0 && actualMonthlyAvg > targetFreq * 1.5;

    // 판정 문구 생성
    let verdictText = '';
    if (suitability === '판정제외') {
        verdictText = `관리구분(${managementCategory || '미분류'}) 미매핑으로 판정 제외 · 총 개입 ${totalActualSessions}회`;
    } else if (suitability === '개입없음') {
        verdictText = `목표 월 ${targetFreq}회 (${normCat}) · 기간 내 개입 없음 (0회)`;
    } else {
        const achieveNote = totalTargetMonths === achievedMonthsCount
            ? `${totalTargetMonths}개월 전원 달성`
            : `${totalTargetMonths}개월 중 ${achievedMonthsCount}개월만 달성`;
        verdictText = `목표 월 ${targetFreq}회 (${normCat}) · 실제 월평균 ${actualMonthlyAvg}회 — 판정 대상 ${achieveNote}.`;
        if (longestGapDays > 0) {
            verdictText += ` 최장 개입 공백 ${longestGapDays}일,`;
        }
        if (daysSinceLastSession != null) {
            verdictText += ` 최근 개입에서 ${daysSinceLastSession}일 경과.`;
        }
    }

    return {
        suitability,
        isExcessive,
        targetMonthly: targetFreq,
        actualMonthlyAvg,
        totalTargetMonths,
        achievedMonthsCount,
        achievementRate,
        monthlyAchievements,
        longestGapDays,
        daysSinceLastSession,
        verdictText
    };
};

export interface JoinedBriefingItem {
    id: MemberIdentityKey | string;
    legacyIds: string[];
    memberName: string;
    normalizedName: string;
    registrationNo: string;
    maskedRegNo: string; // …052
    counselor: string; // ISP 등록자 우선, 개입 0건이 아닌 ISP 미수립은 최다 상담자 폴백
    registrant: string; // ISP 등록자
    ispRegistrant: string; // 최근 ISP 등록자
    activeCounselor: string; // 기간 내(또는 전체) 최다 세션 상담사
    department: string;
    managementCategory: string;
    normalizedCategory: '집중관리' | '유지관리' | '일시관리' | '미분류';
    establishedDate: string;
    isExpiring: boolean;
    daysUntilReview: number;
    reviewDueDate: string;
    needs: { label: string; score: number }[]; // 점수 1 이상 미충족 욕구
    allNeeds: { label: string; score: number }[]; // 16개 전체
    zeroNeeds: { label: string; score: number }[]; // 점수 0인 영역
    ispResultText: string;
    goalsRaw: string;
    longTermGoal: string;
    shortTermGoal: string;
    isGoalSplit: boolean;
    suicideInfo?: {
        riskFlag?: string;
        thoughtScore?: string | number;
        thoughtReason?: string;
        planFlag?: string;
        planMethod?: string;
        content?: string;
    };
    hasHighSuicideRisk: boolean;
    gender?: string;
    age?: number;
    diagnosis?: string;
    sessions: BriefingSession[]; // 전체 (날짜 내림차순)
    filteredSessions: BriefingSession[]; // 선택 기간 내 (날짜 내림차순)
    individualCount: number; // 기간 내 유효 개별상담 건수
    resourceCount: number; // 기간 내 유효 자원조정 건수
    totalInterventionCount: number;
    suitability: '적정' | '부족' | '개입없음' | '판정제외';
    isExcessive: boolean;
    suitabilityEval: SuitabilityEvaluation;
    latestSessionDate: string | null;
    joinStatus: BriefingJoinStatus;
    counselorChanged: boolean;
    previousPlansCount: number;
    planHistory: BriefingPlanHistoryEntry[]; // 전 수립 건 (최근순) — 이전 수립내역 바로 보기용
}

/** 수립 이력 1건 (상세 화면 칩 전환 표시용) */
export interface BriefingPlanHistoryEntry {
    establishedDate: string;
    registrant: string;
    managementCategory: string;
    longTermGoal: string;
    shortTermGoal: string;
    isGoalSplit: boolean;
    ispResultText: string;
    unmetNeeds: { label: string; score: number }[];
    allNeeds: { label: string; score: number }[];
}

/**
 * 조인 유틸 (순수 함수 — 설계서 §5)
 */
interface IspIdentityGroup {
    id: MemberIdentityKey;
    normName: string;
    baseName: string;
    normRegNo: string;
    latest: IspPlan;
    plans: IspPlan[];
}

const cleanRegNo = (raw: unknown): string => String(raw ?? '').replace(/[^a-zA-Z0-9]/g, '');

const normalizeGender = (raw: unknown): string => {
    const s = String(raw ?? '').trim().toUpperCase();
    if (!s) return '';
    if (s === 'M' || s.startsWith('남')) return 'M';
    if (s === 'F' || s.startsWith('여')) return 'F';
    return s;
};

const groupIspPlansByIdentity = (ispPlans: IspPlan[]): IspIdentityGroup[] => {
    const grouped = new Map<string, IspPlan[]>();
    (ispPlans || []).forEach(plan => {
        const normName = normalizePersonName(plan.memberName || plan.normalizedName);
        const normRegNo = cleanRegNo(plan.normalizedRegistrationNo || plan.registrationNo);
        const groupKey = normRegNo ? `reg:${normRegNo}` : `name:${normName}`;
        if (!grouped.has(groupKey)) grouped.set(groupKey, []);
        grouped.get(groupKey)!.push(plan);
    });

    const groups: IspIdentityGroup[] = [];
    grouped.forEach(plans => {
        const sorted = [...plans].sort((a, b) => {
            const da = a.establishedDate ? new Date(a.establishedDate).getTime() : 0;
            const db = b.establishedDate ? new Date(b.establishedDate).getTime() : 0;
            return db - da;
        });
        const latest = sorted[0];
        const normName = normalizePersonName(latest.memberName || latest.normalizedName);
        const normRegNo = cleanRegNo(latest.normalizedRegistrationNo || latest.registrationNo);
        groups.push({
            id: buildMemberIdentityKey(normRegNo, normName, latest.registrant || ''),
            normName,
            baseName: extractBasePersonName(latest.memberName || latest.normalizedName),
            normRegNo,
            latest,
            plans: sorted,
        });
    });
    return groups;
};

/** 등퇴록대장 적용 시 풀브리핑에서 제외되는 인원 수 (등록번호 우선 그룹핑 기준, joinBriefingData와 1:1 일치) */
export const countDeregisteredExclusions = (ispPlans: IspPlan[], deregisteredRegNos?: string[]): number => {
    const deregSet = new Set((deregisteredRegNos || []).map(cleanRegNo).filter(Boolean));
    if (deregSet.size === 0) return 0;
    return groupIspPlansByIdentity(ispPlans).filter(g => g.normRegNo && deregSet.has(g.normRegNo)).length;
};

export const joinBriefingData = (params: {
    ispPlans: IspPlan[];
    briefingMembers: BriefingMember[];
    counselorMap: Record<string, string>;
    dateRange: { start: string; end: string };
    today?: Date;
    deregisteredRegNos?: string[];
}): JoinedBriefingItem[] => {
    const { ispPlans, briefingMembers, counselorMap, dateRange } = params;
    const deregSet = new Set((params.deregisteredRegNos || []).map(cleanRegNo).filter(Boolean));
    const today = params.today ? new Date(params.today) : new Date();
    today.setHours(0, 0, 0, 0);

    const ISP_REVIEW_CYCLE_DAYS = 180;

    // 1. ISP 수립 내역 정리: 등록번호 우선(없으면 정규화 이름)으로 묶어 동명이인을 절대 합치지 않는다
    const ispGroups = groupIspPlansByIdentity(ispPlans || []);
    const ispGroupByRegNo = new Map<string, IspIdentityGroup>();
    const ispGroupsByNormName = new Map<string, IspIdentityGroup[]>();
    const ispGroupsByBaseName = new Map<string, IspIdentityGroup[]>();

    ispGroups.forEach(group => {
        if (group.normRegNo) ispGroupByRegNo.set(group.normRegNo, group);
        if (!ispGroupsByNormName.has(group.normName)) ispGroupsByNormName.set(group.normName, []);
        ispGroupsByNormName.get(group.normName)!.push(group);
        if (group.baseName) {
            if (!ispGroupsByBaseName.has(group.baseName)) ispGroupsByBaseName.set(group.baseName, []);
            ispGroupsByBaseName.get(group.baseName)!.push(group);
        }
    });

    const mergeMembers = (list: BriefingMember[]): BriefingMember => {
        const sessions = list.flatMap(m => m.sessions || []);
        const counts = new Map<string, number>();
        sessions.forEach(s => {
            if (s.counselor) counts.set(s.counselor, (counts.get(s.counselor) || 0) + 1);
        });
        let mainCounselor = list[0].mainCounselor;
        let max = -1;
        counts.forEach((cnt, cName) => {
            if (cnt > max) { max = cnt; mainCounselor = cName; }
        });
        const base = list.find(m => m.mainCounselor === mainCounselor) || list[0];
        return {
            ...base,
            mainCounselor,
            registrationNo: list.find(m => m.registrationNo)?.registrationNo,
            normalizedRegistrationNo: list.find(m => m.normalizedRegistrationNo)?.normalizedRegistrationNo,
            gender: list.find(m => m.gender)?.gender,
            age: list.find(m => m.age != null)?.age,
            diagnosis: list.find(m => m.diagnosis)?.diagnosis,
            diagnosisCode: list.find(m => m.diagnosisCode)?.diagnosisCode,
            sessions
        };
    };

    const scoreCandidate = (member: BriefingMember, cand: IspIdentityGroup): number => {
        const mGender = normalizeGender(member.gender);
        const cGender = normalizeGender(cand.latest.gender);
        if (mGender && cGender && mGender !== cGender) return -1000;

        if (member.age != null && cand.latest.age != null && Math.abs(member.age - cand.latest.age) > 5) {
            return -1000;
        }

        let score = 0;
        const registrantNames = new Set(
            cand.plans.map(p => normalizePersonName(p.registrant || '')).filter(Boolean)
        );
        const memberCounselors = new Set<string>([
            normalizePersonName(member.mainCounselor),
            ...(member.sessions || []).map(s => normalizePersonName(s.counselor)),
        ].filter(Boolean));

        const hasCounselorMatch = [...registrantNames].some(r => memberCounselors.has(r));
        if (hasCounselorMatch) score += 100;
        if (mGender && cGender && mGender === cGender) score += 20;
        if (member.age != null && cand.latest.age != null && Math.abs(member.age - cand.latest.age) <= 2) {
            score += 10;
        }
        return score;
    };

    // 2. 세션(BriefingMember) ↔ ISP 다단계 매칭
    const matchedMembersByGroupId = new Map<string, { members: BriefingMember[]; status: BriefingJoinStatus }>();
    const unjoinedMembersByKey = new Map<string, { members: BriefingMember[]; status: BriefingJoinStatus }>();

    (briefingMembers || []).forEach(member => {
        const normName = normalizePersonName(member.memberName || member.normalizedName);
        const baseName = extractBasePersonName(member.memberName || member.normalizedName);
        const memberRegNo = cleanRegNo(member.normalizedRegistrationNo || member.registrationNo);

        // 1단계: 등록번호 즉시 확정 연결
        if (memberRegNo && ispGroupByRegNo.has(memberRegNo)) {
            const group = ispGroupByRegNo.get(memberRegNo)!;
            const entry = matchedMembersByGroupId.get(group.id) || { members: [], status: '확정연결_등록번호' };
            entry.members.push(member);
            matchedMembersByGroupId.set(group.id, entry);
            return;
        }

        const exactCandidates = ispGroupsByNormName.get(normName) || [];
        const candidates = exactCandidates.length > 0
            ? exactCandidates
            : (baseName ? (ispGroupsByBaseName.get(baseName) || []) : []);

        // 2단계: 단일 이름 연결 (성별 충돌 없을 때)
        if (candidates.length === 1) {
            const group = candidates[0];
            const mGender = normalizeGender(member.gender);
            const cGender = normalizeGender(group.latest.gender);
            if (mGender && cGender && mGender !== cGender) {
                const key = `ambig:${normName}::${normalizePersonName(member.mainCounselor)}`;
                const entry = unjoinedMembersByKey.get(key) || { members: [], status: '동명이인_확인필요' };
                entry.members.push(member);
                unjoinedMembersByKey.set(key, entry);
                return;
            }
            const entry = matchedMembersByGroupId.get(group.id) || { members: [], status: '확정연결_단일이름' };
            entry.members.push(member);
            matchedMembersByGroupId.set(group.id, entry);
            return;
        }

        // 3단계: 동명이인(2명 이상) 점수 기반 분리 배정 (확정 불가 시 합병 금지)
        if (candidates.length > 1) {
            const scored = candidates
                .map(cand => ({ cand, score: scoreCandidate(member, cand) }))
                .sort((a, b) => b.score - a.score);

            const best = scored[0];
            const second = scored[1];
            if (best && best.score > 0 && (!second || best.score > second.score)) {
                const entry = matchedMembersByGroupId.get(best.cand.id) || { members: [], status: '확정연결_속성분리' };
                entry.members.push(member);
                matchedMembersByGroupId.set(best.cand.id, entry);
                return;
            }

            const key = `ambig:${normName}::${normalizePersonName(member.mainCounselor)}`;
            const entry = unjoinedMembersByKey.get(key) || { members: [], status: '동명이인_확인필요' };
            entry.members.push(member);
            unjoinedMembersByKey.set(key, entry);
            return;
        }

        // 4단계: ISP 후보 없음 -> ISP미수립
        const unjoinedKey = memberRegNo
            ? `reg:${memberRegNo}`
            : `unestablished:${normName}`;
        const entry = unjoinedMembersByKey.get(unjoinedKey) || { members: [], status: 'ISP미수립' };
        entry.members.push(member);
        unjoinedMembersByKey.set(unjoinedKey, entry);
    });

    interface JoinWorkItem {
        id: MemberIdentityKey | string;
        legacyIds: string[];
        normName: string;
        isp?: IspPlan;
        plansCount: number;
        member?: BriefingMember;
        joinStatus: BriefingJoinStatus;
        counselorChanged: boolean;
        planHistory: BriefingPlanHistoryEntry[];
    }
    const workItems: JoinWorkItem[] = [];

    const toPlanHistory = (plans: IspPlan[]): BriefingPlanHistoryEntry[] =>
        plans.map(plan => {
            const g = parseGoals(plan.goalsRaw);
            const needs = plan.needs || [];
            return {
                establishedDate: plan.establishedDate || '',
                registrant: plan.registrant || '',
                managementCategory: plan.managementCategory || '미분류',
                longTermGoal: g.longTermGoal,
                shortTermGoal: g.shortTermGoal,
                isGoalSplit: g.isSplit,
                ispResultText: plan.ispResultText || '',
                unmetNeeds: needs.filter(n => n.score >= 1),
                allNeeds: needs
            };
        });

    ispGroups.forEach(group => {
        const matched = matchedMembersByGroupId.get(group.id);
        const member = matched ? mergeMembers(matched.members) : undefined;
        const joinStatus: BriefingJoinStatus = member ? matched!.status : '개입없음';
        const counselorChanged = !!(
            member &&
            normalizePersonName(group.latest.registrant || '') !== normalizePersonName(member.mainCounselor)
        );
        const legacyIds = Array.from(new Set([
            `${group.normName}::${normalizePersonName(group.latest.registrant || '')}`,
            ...(member ? [`${group.normName}::${normalizePersonName(member.mainCounselor)}`] : []),
            ...group.plans.map(p => `${group.normName}::${normalizePersonName(p.registrant || '')}`),
        ].filter(Boolean)));

        workItems.push({
            id: group.id,
            legacyIds,
            normName: group.normName,
            isp: group.latest,
            plansCount: group.plans.length,
            member,
            joinStatus,
            counselorChanged,
            planHistory: toPlanHistory(group.plans),
        });
    });

    unjoinedMembersByKey.forEach(({ members, status }) => {
        const merged = mergeMembers(members);
        const normName = normalizePersonName(merged.memberName || merged.normalizedName);
        const normRegNo = cleanRegNo(merged.normalizedRegistrationNo || merged.registrationNo);
        const baseKey = buildMemberIdentityKey(normRegNo, normName, merged.mainCounselor);
        const id = status === '동명이인_확인필요' ? `${baseKey}::ambiguous` : baseKey;
        const legacyIds = [`${normName}::${normalizePersonName(merged.mainCounselor)}`];
        workItems.push({
            id,
            legacyIds,
            normName,
            isp: undefined,
            plansCount: 0,
            member: merged,
            joinStatus: status,
            counselorChanged: false,
            planHistory: [],
        });
    });

    const result: JoinedBriefingItem[] = [];

    const visibleWorkItems = workItems.filter(w => {
        if (!w.isp || deregSet.size === 0) return true;
        const reg = cleanRegNo(w.isp.normalizedRegistrationNo || w.isp.registrationNo);
        return !(reg && deregSet.has(reg));
    });

    visibleWorkItems.forEach(({ id: itemId, legacyIds, normName, isp, member, joinStatus, counselorChanged, plansCount, planHistory }) => {
        const rawName = isp?.memberName || member?.memberName || normName;
        const ispRegistrant = isp?.registrant || '';
        const activeCounselor = member?.mainCounselor || '';
        const mainCounselor = ispRegistrant || activeCounselor || '미지정';
        const department = counselorMap[mainCounselor] || counselorMap[activeCounselor] || member?.department || '부서정보없음';
        const managementCategory = isp?.managementCategory || '미분류';
        const normCat = normalizeManagementCategory(managementCategory);
        const establishedDate = isp?.establishedDate || '';

        // 재수립 만기 계산 (수립일 + 180일)
        let isExpiring = false;
        let daysUntilReview = 9999;
        let reviewDueDate = '';

        if (establishedDate) {
            const estKey = parseExcelDateKey(establishedDate);
            if (estKey) {
                const [y, m, d] = estKey.split('-').map(Number);
                const dueDate = new Date(y, m - 1, d);
                dueDate.setDate(dueDate.getDate() + ISP_REVIEW_CYCLE_DAYS);
                reviewDueDate = formatLocalDateKey(dueDate);
                const diffTime = dueDate.getTime() - today.getTime();
                daysUntilReview = Math.ceil(diffTime / (1000 * 3600 * 24));
                if (daysUntilReview <= 30) {
                    isExpiring = true;
                }
            }
        }

        // 미충족 욕구: score >= 1
        const allNeeds = isp?.needs || [];
        const unmetNeeds = allNeeds.filter(n => n.score >= 1);
        const zeroNeeds = allNeeds.filter(n => n.score === 0);

        // 자살 위험 고위험 신호: R열(자살위험점수 >= 1) 또는 J열 자살·자해 여부 'Y'
        const suicideRiskScore = allNeeds.find(n => n.label.includes('자살'))?.score || 0;
        const suicideFlag = String(isp?.suicideInfo?.riskFlag || '').toUpperCase();
        const hasHighSuicideRisk = suicideRiskScore >= 1 || suicideFlag === 'Y';

        // 장단기 목표 파싱
        const goalsRaw = isp?.goalsRaw || '';
        const parsedGoals = parseGoals(goalsRaw);

        // 세션 데이터 및 적절성 평가
        const allSessions = member?.sessions || [];
        const sortedSessions = [...allSessions].sort((a, b) => (b.date > a.date ? 1 : -1));

        const startD = dateRange.start ? new Date(dateRange.start) : new Date('2026-01-01');
        const endD = dateRange.end ? new Date(dateRange.end) : new Date('2026-12-31');
        endD.setHours(23, 59, 59, 999);

        const inRangeSessions = sortedSessions.filter(s => {
            if (!s.date) return false;
            const d = new Date(s.date);
            return d >= startD && d <= endD;
        });

        const individualCount = inRangeSessions.filter(s => s.category === 'individual' && !s.absent).length;
        const resourceCount = inRangeSessions.filter(s => s.category === 'resource' && !s.absent).length;
        const totalInterventionCount = individualCount + resourceCount;

        const suitabilityEval = evaluateSuitability({
            managementCategory,
            sessions: sortedSessions,
            establishedDateStr: establishedDate,
            dateRange,
            today
        });

        // 등록번호 마스킹 (뒷자리 3~4자리 표기: …052)
        const rawRegNo = isp?.registrationNo || member?.registrationNo || '';
        let maskedRegNo = '';
        if (rawRegNo) {
            const clean = rawRegNo.replace(/[^a-zA-Z0-9]/g, '');
            if (clean.length > 3) {
                maskedRegNo = `…${clean.slice(-3)}`;
            } else if (clean.length > 0) {
                maskedRegNo = `…${clean}`;
            }
        }

        const validInRangeSessions = inRangeSessions.filter(s => !s.absent);
        const latestSessionDate = validInRangeSessions.length > 0 ? validInRangeSessions[0].date : null;

        result.push({
            id: itemId,
            legacyIds,
            memberName: rawName,
            normalizedName: normName,
            registrationNo: rawRegNo,
            maskedRegNo,
            counselor: mainCounselor,
            registrant: ispRegistrant,
            ispRegistrant,
            activeCounselor,
            department,
            managementCategory,
            normalizedCategory: normCat,
            establishedDate,
            isExpiring,
            daysUntilReview,
            reviewDueDate,
            needs: unmetNeeds,
            allNeeds,
            zeroNeeds,
            ispResultText: isp?.ispResultText || '',
            goalsRaw,
            longTermGoal: parsedGoals.longTermGoal,
            shortTermGoal: parsedGoals.shortTermGoal,
            isGoalSplit: parsedGoals.isSplit,
            suicideInfo: isp?.suicideInfo,
            hasHighSuicideRisk,
            gender: isp?.gender || member?.gender,
            age: isp?.age || member?.age,
            diagnosis: member?.diagnosis,
            sessions: sortedSessions,
            filteredSessions: inRangeSessions,
            individualCount,
            resourceCount,
            totalInterventionCount,
            suitability: suitabilityEval.suitability,
            isExcessive: suitabilityEval.isExcessive,
            suitabilityEval,
            latestSessionDate,
            joinStatus,
            counselorChanged,
            previousPlansCount: Math.max(0, plansCount - 1),
            planHistory: planHistory || []
        });
    });

    // 기본 정렬: 주의 순 (개입없음 → 부족 → 재수립 도래 → 적정)
    const priorityWeight = (item: JoinedBriefingItem): number => {
        if (item.suitability === '개입없음') return 1;
        if (item.suitability === '부족') return 2;
        if (item.isExpiring) return 3;
        if (item.suitability === '적정') return 4;
        return 5;
    };

    return result.sort((a, b) => {
        const wA = priorityWeight(a);
        const wB = priorityWeight(b);
        if (wA !== wB) return wA - wB;
        // 2순위: 재수립 만기 임박순
        if (a.daysUntilReview !== b.daysUntilReview) return a.daysUntilReview - b.daysUntilReview;
        // 3순위: 이름순
        return a.normalizedName.localeCompare(b.normalizedName, 'ko');
    });
};

/**
 * 엑셀 다운로드 (설계서 §3.4 기준)
 * 4개 열 강제: [대상자(익명), 장단기 목표(원문), 담당자(실명), 수퍼비전 내용(작성자 포함, 일시 제외)]
 */
export const exportBriefingToExcel = (params: {
    members: JoinedBriefingItem[];
    comments?: Record<string, BriefingComment[]>;
    fileName?: string;
}) => {
    const { members, comments = {}, fileName } = params;

    const headers = ['대상자', '장단기 목표', '담당자', '수퍼비전 내용'];
    const rows = members.map(m => {
        const anonName = anonymizeMemberName(m.memberName);
        const goals = m.goalsRaw || '';
        const counselor = m.counselor || '';

        // 해당 대상자의 코멘트 합산 (신규 reg: 키 우선, 없으면 레거시 이름::상담사 키 폴백)
        const directComments = comments[m.id] || [];
        const legacyComments = directComments.length === 0
            ? (m.legacyIds || []).flatMap(lid => comments[lid] || [])
            : [];
        const memberComments = directComments.length > 0 ? directComments : legacyComments;
        const commentText = memberComments
            .map(c => (c.author ? `[${c.author}] ${c.text}` : c.text))
            .join('\n');

        return [anonName, goals, counselor, commentText];
    });

    const aoa = sanitizeExcelAoa([headers, ...rows]);
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    sanitizeWorksheetStrings(ws as any);

    // 열 너비 지정
    ws['!cols'] = [
        { wch: 12 }, // 대상자
        { wch: 45 }, // 장단기 목표
        { wch: 12 }, // 담당자
        { wch: 60 }, // 수퍼비전 내용
    ];

    XLSX.utils.book_append_sheet(wb, ws, '풀브리핑_수퍼비전');

    const todayStr = formatLocalDateKey(new Date()).replace(/-/g, '');
    const outName = fileName || `풀브리핑-수퍼비전-${todayStr}.xlsx`;

    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    saveAs(new Blob([out], { type: 'application/octet-stream' }), outName);
};
