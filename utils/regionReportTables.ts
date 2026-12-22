import { ClientLike, collapseSuspectedDuplicates, deduplicateReferrals, normalizeAge, ReferralKeyTarget } from './clientIdentity';

export const REGION_MONTH_KEYS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'] as const;
export type RegionMonthKey = typeof REGION_MONTH_KEYS[number];

export const REGION_AGE_GROUPS = ['10대', '20대', '30대', '40대', '50대', '60대', '65세 이상', '아동', '미상'] as const;
export type RegionAgeGroup = typeof REGION_AGE_GROUPS[number];

export interface RegionReferralInput extends ReferralKeyTarget, ClientLike {
    region?: string | null;
    age?: string | number | null;
    requestDate?: string | null;
}

export type RegionMonthCounts = Record<RegionMonthKey, number>;

export interface RegionMonthRow extends RegionMonthCounts {
    region: string;
    total: number;
}

export interface RegionMonthTable {
    data: RegionMonthRow[];
    totalRow: RegionMonthRow;
    months: RegionMonthKey[];
}

export type RegionAgeCounts = Record<RegionAgeGroup, number>;

export interface RegionAgeRow extends RegionAgeCounts {
    region: string;
    total: number;
}

export interface RegionAgeTable {
    data: RegionAgeRow[];
    totalRow: RegionAgeRow;
    ageGroups: RegionAgeGroup[];
}

export interface CaseMeetingRegionTables {
    year: string;
    month: string;
    regionMonth: RegionMonthTable;
    regionAge: RegionAgeTable;
}

const MONTH_KEY_SET = new Set<string>(REGION_MONTH_KEYS);

function isRegionMonthKey(value: string): value is RegionMonthKey {
    return MONTH_KEY_SET.has(value);
}

export function parseRequestYearMonth(requestDate: unknown): { year: string; month: RegionMonthKey } | null {
    const match = String(requestDate ?? '').match(/^(\d{4})[-./](\d{1,2})/);
    if (!match) return null;
    const padded = match[2].padStart(2, '0');
    if (!isRegionMonthKey(padded)) return null;
    return { year: match[1], month: padded };
}

export function extractRegionMonthYears(referrals: readonly Pick<RegionReferralInput, 'requestDate'>[]): string[] {
    const years = new Set<string>();
    for (const r of referrals) {
        const year = String(r?.requestDate ?? '').match(/^(\d{4})/)?.[1];
        if (year) years.add(year);
    }
    return [...years].sort((a, b) => b.localeCompare(a));
}

function regionNameOf(record: Pick<RegionReferralInput, 'region'>): string {
    return record.region || '미상';
}

function compareRegions(a: string, b: string): number {
    const aTail = a === '기타' || a === '미상';
    const bTail = b === '기타' || b === '미상';
    if (aTail && bTail) {
        if (a === b) return 0;
        return a === '기타' ? -1 : 1;
    }
    if (aTail) return 1;
    if (bTail) return -1;
    return a.localeCompare(b);
}

export function classifyRegionAgeGroup(rawAge: unknown): RegionAgeGroup {
    const age = normalizeAge(rawAge);
    if (age === null) return '미상';
    if (age < 10) return '아동';
    if (age >= 65) return '65세 이상';
    const decade = Math.floor(age / 10) * 10;
    if (decade === 10) return '10대';
    if (decade === 20) return '20대';
    if (decade === 30) return '30대';
    if (decade === 40) return '40대';
    if (decade === 50) return '50대';
    return '60대';
}

function zeroMonthCounts(): RegionMonthCounts {
    return {
        '01': 0,
        '02': 0,
        '03': 0,
        '04': 0,
        '05': 0,
        '06': 0,
        '07': 0,
        '08': 0,
        '09': 0,
        '10': 0,
        '11': 0,
        '12': 0,
    };
}

function zeroAgeCounts(): RegionAgeCounts {
    return {
        '10대': 0,
        '20대': 0,
        '30대': 0,
        '40대': 0,
        '50대': 0,
        '60대': 0,
        '65세 이상': 0,
        '아동': 0,
        '미상': 0,
    };
}

export function emptyRegionMonthTable(): RegionMonthTable {
    return {
        data: [],
        totalRow: { region: '월별 총합', ...zeroMonthCounts(), total: 0 },
        months: [...REGION_MONTH_KEYS],
    };
}

export function emptyRegionAgeTable(): RegionAgeTable {
    return {
        data: [],
        totalRow: { region: '연령별 총합', ...zeroAgeCounts(), total: 0 },
        ageGroups: [...REGION_AGE_GROUPS],
    };
}

export function emptyCaseMeetingRegionTables(month: string): CaseMeetingRegionTables {
    return {
        year: month.slice(0, 4),
        month,
        regionMonth: emptyRegionMonthTable(),
        regionAge: emptyRegionAgeTable(),
    };
}

export function buildRegionMonthTable(
    referrals: readonly Pick<RegionReferralInput, 'region' | 'requestDate'>[],
    targetYear: string,
): RegionMonthTable {
    if (!targetYear || referrals.length === 0) {
        return emptyRegionMonthTable();
    }

    const matched: { region: string; month: RegionMonthKey }[] = [];
    const regionSet = new Set<string>();
    for (const r of referrals) {
        if (!r) continue;
        const ym = parseRequestYearMonth(r.requestDate);
        if (!ym || ym.year !== targetYear) continue;
        const region = regionNameOf(r);
        regionSet.add(region);
        matched.push({ region, month: ym.month });
    }

    const regions = [...regionSet].sort(compareRegions);
    const counts = new Map<string, RegionMonthCounts>(regions.map((region) => [region, zeroMonthCounts()]));

    for (const item of matched) {
        const bucket = counts.get(item.region);
        if (bucket) {
            bucket[item.month] += 1;
        }
    }

    const totalCounts = zeroMonthCounts();
    let grandTotal = 0;

    const data: RegionMonthRow[] = regions.map((region) => {
        const bucket = counts.get(region)!;
        let rowTotal = 0;
        for (const m of REGION_MONTH_KEYS) {
            rowTotal += bucket[m];
            totalCounts[m] += bucket[m];
        }
        grandTotal += rowTotal;
        return { region, ...bucket, total: rowTotal };
    });

    return {
        data,
        totalRow: { region: '월별 총합', ...totalCounts, total: grandTotal },
        months: [...REGION_MONTH_KEYS],
    };
}

export function buildRegionAgeTable(
    referrals: readonly Pick<RegionReferralInput, 'region' | 'age' | 'requestDate'>[],
    targetYear?: string,
): RegionAgeTable {
    if (referrals.length === 0 || (targetYear !== undefined && !targetYear)) {
        return emptyRegionAgeTable();
    }

    const matched: Pick<RegionReferralInput, 'region' | 'age'>[] = [];
    const regionSet = new Set<string>();
    for (const r of referrals) {
        if (!r) continue;
        const ym = parseRequestYearMonth(r.requestDate);
        if (!ym) continue;
        if (targetYear !== undefined && ym.year !== targetYear) continue;
        regionSet.add(regionNameOf(r));
        matched.push(r);
    }

    const regions = [...regionSet].sort(compareRegions);
    const counts = new Map<string, RegionAgeCounts>(regions.map((region) => [region, zeroAgeCounts()]));

    for (const r of matched) {
        const bucket = counts.get(regionNameOf(r));
        if (bucket) {
            const group = classifyRegionAgeGroup(r.age);
            bucket[group] += 1;
        }
    }

    const totalCounts = zeroAgeCounts();
    let grandTotal = 0;

    const data: RegionAgeRow[] = regions.map((region) => {
        const bucket = counts.get(region)!;
        let rowTotal = 0;
        for (const g of REGION_AGE_GROUPS) {
            rowTotal += bucket[g];
            totalCounts[g] += bucket[g];
        }
        grandTotal += rowTotal;
        return { region, ...bucket, total: rowTotal };
    });

    return {
        data,
        totalRow: { region: '연령별 총합', ...totalCounts, total: grandTotal },
        ageGroups: [...REGION_AGE_GROUPS],
    };
}

export function buildCaseMeetingRegionTables({
    referrals,
    month,
}: {
    referrals: readonly RegionReferralInput[];
    month: string;
}): CaseMeetingRegionTables {
    const year = month.slice(0, 4);
    const deduped = collapseSuspectedDuplicates(deduplicateReferrals([...referrals]));
    const monthReferrals = deduped.filter((r) => {
        const ym = parseRequestYearMonth(r?.requestDate);
        return ym !== null && `${ym.year}-${ym.month}` === month;
    });
    return {
        year,
        month,
        regionMonth: buildRegionMonthTable(deduped, year),
        regionAge: buildRegionAgeTable(monthReferrals, year),
    };
}

export function buildRegionMonthExcelFileName(selectedYear: string, fallbackYear = ''): string {
    const year = selectedYear || fallbackYear;
    return year ? `지역_월별추이_${year}년` : '지역_월별추이';
}

export function buildRegionAgeExcelFileName({
    startDate,
    endDate,
    referrals,
    fallbackYear = '',
}: {
    startDate: string;
    endDate: string;
    referrals: readonly Pick<RegionReferralInput, 'requestDate'>[];
    fallbackYear?: string;
}): string {
    const startYm = parseRequestYearMonth(startDate);
    const endYm = parseRequestYearMonth(endDate);

    if (startYm && endYm) {
        if (startYm.year === endYm.year && startYm.month === endYm.month) {
            return `지역_연령별현황_${startYm.year}년_${Number(startYm.month)}월`;
        }
        if (startYm.year === endYm.year) {
            return `지역_연령별현황_${startYm.year}년`;
        }
        return `지역_연령별현황_${startYm.year}-${endYm.year}년`;
    }

    const years = extractRegionMonthYears(referrals);
    if (startYm || endYm) {
        const single = (startYm || endYm)!;
        const yearMonths = new Set<string>();
        for (const r of referrals) {
            const ym = parseRequestYearMonth(r?.requestDate);
            if (ym) yearMonths.add(`${ym.year}-${ym.month}`);
        }
        if (yearMonths.size === 1) {
            const [only] = [...yearMonths];
            const [y, m] = only.split('-');
            return `지역_연령별현황_${y}년_${Number(m)}월`;
        }
        if (years.length === 1) {
            return `지역_연령별현황_${years[0]}년`;
        }
        return `지역_연령별현황_${single.year}년`;
    }

    if (years.length === 1) {
        return `지역_연령별현황_${years[0]}년`;
    }
    if (years.length > 1) {
        return `지역_연령별현황_${years[years.length - 1]}-${years[0]}년`;
    }
    return fallbackYear ? `지역_연령별현황_${fallbackYear}년` : '지역_연령별현황';
}
