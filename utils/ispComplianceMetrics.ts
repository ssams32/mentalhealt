import type { AnalysisResult, ISPAchievement, IspPlan, MemberPerformance } from '../types';

export interface IspComplianceSummary {
    hasData: boolean;
    denominator: number | null;
    numerator: number | null;
    nonCompliant: number | null;
    rate: string;
}

const ISP_REVIEW_CYCLE_DAYS = 180;

const cleanRegNo = (raw: unknown): string =>
    String(raw ?? '').replace(/[^a-zA-Z0-9]/g, '');

const normalizeName = (raw: unknown): string =>
    String(raw ?? '').normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, '');

function parseIsoDayUtcMs(dateStr: string | undefined | null): number | null {
    if (!dateStr) return null;
    const m = String(dateStr).trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    if (!m) return null;
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isFinite(ms) ? ms : null;
}

export function computeIspComplianceSummary(params: {
    ispPlans?: IspPlan[];
    memberPerformance?: MemberPerformance[];
    deregisteredRegNos?: string[];
    referenceDate?: string;
}): IspComplianceSummary {
    const ispPlans = Array.isArray(params.ispPlans) ? params.ispPlans : [];
    const memberPerf = Array.isArray(params.memberPerformance) ? params.memberPerformance : [];
    const deregSet = new Set((params.deregisteredRegNos || []).map(cleanRegNo).filter(Boolean));

    const refMs = parseIsoDayUtcMs(params.referenceDate) ?? Date.now();

    const latestPlanMsByReg = new Map<string, number>();
    const latestPlanMsByName = new Map<string, number>();
    const activeMemberKeys = new Map<string, { reg: string; name: string }>();

    for (const plan of ispPlans) {
        if (!plan) continue;
        const reg = cleanRegNo((plan as any).normalizedRegistrationNo || plan.registrationNo);
        if (reg && deregSet.has(reg)) continue;
        const name = normalizeName(plan.memberName || (plan as any).normalizedName);
        if (!reg && !name) continue;

        const key = reg ? `reg:${reg}` : `name:${name}`;
        if (!activeMemberKeys.has(key)) {
            activeMemberKeys.set(key, { reg, name });
        }

        const estMs = parseIsoDayUtcMs(plan.establishedDate);
        if (estMs !== null && estMs <= refMs) {
            if (reg) {
                const prev = latestPlanMsByReg.get(reg);
                if (prev === undefined || estMs > prev) latestPlanMsByReg.set(reg, estMs);
            }
            if (name) {
                const prev = latestPlanMsByName.get(name);
                if (prev === undefined || estMs > prev) latestPlanMsByName.set(name, estMs);
            }
        }
    }

    const nameCountInPerf = new Map<string, number>();
    for (const m of memberPerf) {
        if (!m) continue;
        const name = normalizeName(m.memberName);
        if (name) nameCountInPerf.set(name, (nameCountInPerf.get(name) || 0) + 1);
    }

    for (const m of memberPerf) {
        if (!m) continue;
        const reg = cleanRegNo((m as any).normalizedRegistrationNo || m.registrationNo);
        if (reg && deregSet.has(reg)) continue;
        const name = normalizeName(m.memberName);
        if (!reg && !name) continue;

        if (reg) {
            if (!activeMemberKeys.has(`reg:${reg}`)) {
                activeMemberKeys.set(`reg:${reg}`, { reg, name });
            }
        } else {
            const alreadyMatchedByRegWithSameName = [...activeMemberKeys.values()].some(
                entry => entry.reg && entry.name === name && (nameCountInPerf.get(name) || 0) <= 1
            );
            if (!alreadyMatchedByRegWithSameName && !activeMemberKeys.has(`name:${name}`)) {
                activeMemberKeys.set(`name:${name}`, { reg: '', name });
            }
        }
    }

    const denominator = activeMemberKeys.size;
    if (denominator === 0) {
        return {
            hasData: false,
            denominator: null,
            numerator: null,
            nonCompliant: null,
            rate: '데이터 없음',
        };
    }

    let numerator = 0;
    for (const { reg, name } of activeMemberKeys.values()) {
        let estMs: number | undefined;
        if (reg) {
            estMs = latestPlanMsByReg.get(reg);
        } else if (name && (nameCountInPerf.get(name) || 0) <= 1) {
            estMs = latestPlanMsByName.get(name);
        }
        if (estMs !== undefined) {
            const elapsedDays = Math.floor((refMs - estMs) / 86400000);
            if (elapsedDays >= 0 && elapsedDays <= ISP_REVIEW_CYCLE_DAYS) {
                numerator++;
            }
        }
    }

    const nonCompliant = denominator - numerator;
    const rate = `${((numerator / denominator) * 100).toFixed(1)}%`;

    return {
        hasData: true,
        denominator,
        numerator,
        nonCompliant,
        rate,
    };
}

export function buildMonthlyAchievementsFromYearly(
    yearlyMembers: any[],
    monthNumber: number,
    analysisResult?: AnalysisResult | null,
): ISPAchievement[] {
    if (!Array.isArray(yearlyMembers) || yearlyMembers.length === 0) return [];

    const latestCategoryByReg = new Map<string, string>();
    const latestCategoryByName = new Map<string, string>();
    for (const plan of analysisResult?.ispPlans || []) {
        if (!plan?.managementCategory) continue;
        const reg = cleanRegNo((plan as any).normalizedRegistrationNo || plan.registrationNo);
        const name = normalizeName(plan.memberName);
        if (reg) latestCategoryByReg.set(reg, plan.managementCategory);
        if (name) latestCategoryByName.set(name, plan.managementCategory);
    }

    const items: ISPAchievement[] = [];
    for (const m of yearlyMembers) {
        if (!m || !m.ispMatched || !Array.isArray(m.monthly)) continue;
        const monthEntry = m.monthly.find((row: any) => Number(row.month) === monthNumber);
        if (!monthEntry || !(Number(monthEntry.targetCount) > 0)) continue;

        const targetSessions = Number(monthEntry.targetCount) || 0;
        const actualSessions = Number(monthEntry.actualCount) || 0;
        const achievementRate = targetSessions > 0
            ? Math.min(100, Math.round((actualSessions / targetSessions) * 100))
            : 0;

        let status: 'success' | 'warning' | 'fail' = 'fail';
        let statusText = '개입 부족 (미달)';
        if (actualSessions >= targetSessions) {
            if (actualSessions > targetSessions + 2) {
                status = 'warning';
                statusText = '과잉 개입 (ISP 점검 요망)';
            } else {
                status = 'success';
                statusText = '적정 개입 (달성)';
            }
        }

        const reg = cleanRegNo(m.normalizedMemberRegistrationNo || m.registrationNo);
        const name = normalizeName(m.normalizedMemberName || m.memberName);
        const category =
            (reg && latestCategoryByReg.get(reg)) ||
            (name && latestCategoryByName.get(name)) ||
            monthEntry.managementTypeSummary ||
            '유지관리';

        items.push({
            memberId: m.registrationNo || m.memberEvaluationKey || m.memberName,
            memberName: m.memberName,
            registrationNo: m.registrationNo || '',
            managementCategory: category,
            targetSessions,
            actualSessions,
            achievementRate,
            status,
            statusText,
        } as ISPAchievement);
    }
    return items;
}
