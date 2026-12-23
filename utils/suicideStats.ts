import type { Referral, SuicideAttempterReferral } from '../types';
import { getClientCompositeKey } from './clientIdentity';
import {
    isActiveStaffRecord,
    isSuicidePreventionTeam,
    isSuicideStatsTeamMember,
    type SuicideAccessCandidate,
} from '../shared/suicideAccess';
import { isSuicideMailCandidateItem } from '../shared/referralDomain';
import { isSuicideDomainSubTeam, isSuicideDomainTeam, type ReportGrouping } from './caseMeetingReport';

export const DEFAULT_OVERLOAD_MULTIPLIER = 1.5;

export interface ParsedYmdDate {
    year: number;
    month: number;
    day: number;
    formatted: string;
}

export interface RateStat {
    numerator: number;
    denominator: number;
    rate: number;
}

export interface LabeledRateStat extends RateStat {
    label: string;
}

export interface ManagerMonthWorkloadCell {
    month: number;
    registered: number;
    unregistered: number;
    total: number;
    isOverloaded: boolean;
}

export interface ManagerAnnualWorkloadRow {
    assignee: string;
    isUnassigned: boolean;
    months: ManagerMonthWorkloadCell[];
    totalRegistered: number;
    totalUnregistered: number;
    total: number;
    avgMonthlyRegistered: number;
    avgMonthlyUnregistered: number;
    avgMonthlyTotal: number;
    overloadMonths: number[];
}

export interface MonthlyWorkloadSummary {
    month: number;
    registered: number;
    unregistered: number;
    total: number;
    assignedTotal: number;
    averagePerManager: number;
    overloadThreshold: number;
}

export interface SuicideWorkloadStats {
    managerCount: number;
    activeMonthCount: number;
    evaluatedThroughMonth: number;
    snapshotMonth: number;
    snapshotRegistered: number;
    snapshotUnregistered: number;
    snapshotTotal: number;
    annualAssignedTotal: number;
    annualRegistered: number;
    annualUnregistered: number;
    avgMonthlyRegistered: number;
    avgMonthlyUnregistered: number;
    avgMonthlyTotal: number;
    avgMonthlyPerManager: number;
    legacyClosedExcludedCount: number;
    teamFilterApplied: boolean;
    excludedNonTeamAssigneeCount: number;
    excludedNonTeamCaseCount: number;
    ambiguousHomonymAssigneeCount: number;
    ambiguousHomonymCaseCount: number;
    overloadCellCount: number;
    overloadedManagers: string[];
    monthlySummaries: MonthlyWorkloadSummary[];
    rows: ManagerAnnualWorkloadRow[];
}

export interface SixMonthRetentionStats {
    total: RateStat;
    byTarget: {
        attempter: LabeledRateStat;
        family: LabeledRateStat;
        bereaved: LabeledRateStat;
        unknown: LabeledRateStat;
    };
}

export interface NewRegistrationsStats {
    total: number;
    monthly: number[];
}

export interface DischargedLinkagesStats {
    total: number;
    attempterCount: number;
    otherCategoryCount: number;
    monthly: number[];
}

export interface ElderlyReferralsStats {
    suicideLedgerCount: number;
    suicideLedgerMonthly: number[];
    referralCount: number;
    referralMonthly: number[];
}

export interface SuicideDashboardStats {
    year: string;
    referenceDate: string;
    overloadMultiplier: number;
    workload: SuicideWorkloadStats;
    sixMonthRetention: SixMonthRetentionStats;
    newRegistrations: NewRegistrationsStats;
    dischargedLinkages: DischargedLinkagesStats;
    highRiskRegistration: RateStat;
    elderlyReferrals: ElderlyReferralsStats;
}

export interface ComputeSuicideDashboardStatsInput {
    suicideAttempters: readonly Partial<SuicideAttempterReferral>[];
    referrals: readonly Partial<Referral>[];
    users?: readonly SuicideAccessCandidate[] | null;
    year?: string | number;
    referenceDate?: string;
    overloadMultiplier?: number;
    anonymizeDestroyed?: boolean;
}

export function normalizeSuicideAssigneeName(rawValue: unknown): string {
    return String(rawValue ?? '')
        .normalize('NFC')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, '');
}

type WorkloadAssigneeResolution =
    | { kind: 'included'; displayName: string }
    | { kind: 'excluded_non_team' }
    | { kind: 'ambiguous_homonym' };

function buildWorkloadAssigneeResolver(users: readonly SuicideAccessCandidate[] | null | undefined): {
    teamFilterApplied: boolean;
    resolve: (normalizedAssignee: string) => WorkloadAssigneeResolution;
} {
    const hasNamedUsers =
        Array.isArray(users) &&
        users.some(
            (u) => u && typeof u === 'object' && !Array.isArray(u) && normalizeSuicideAssigneeName(u.name) !== '',
        );

    if (!hasNamedUsers) {
        return {
            teamFilterApplied: false,
            resolve: (normalizedAssignee) => ({ kind: 'included', displayName: normalizedAssignee }),
        };
    }

    const activeByNormalizedName = new Map<
        string,
        Array<{ displayName: string; isSuicideTeam: boolean }>
    >();
    const seenUserIds = new Set<string>();

    for (const user of users) {
        if (!isActiveStaffRecord(user)) continue;
        const userId = typeof user?.id === 'string' ? user.id.trim() : '';
        if (userId) {
            if (seenUserIds.has(userId)) continue;
            seenUserIds.add(userId);
        }
        const normalizedName = normalizeSuicideAssigneeName(user?.name);
        if (!normalizedName) continue;
        const displayName = String(user?.name ?? '').trim();
        const entry = {
            displayName,
            isSuicideTeam: isSuicideStatsTeamMember(user),
        };
        const list = activeByNormalizedName.get(normalizedName);
        if (list) {
            list.push(entry);
        } else {
            activeByNormalizedName.set(normalizedName, [entry]);
        }
    }

    const resolutionByNormalizedName = new Map<string, WorkloadAssigneeResolution>();
    for (const [normalizedName, entries] of activeByNormalizedName.entries()) {
        if (entries.length === 1) {
            if (entries[0].isSuicideTeam) {
                resolutionByNormalizedName.set(normalizedName, {
                    kind: 'included',
                    displayName: entries[0].displayName,
                });
            } else {
                resolutionByNormalizedName.set(normalizedName, { kind: 'excluded_non_team' });
            }
        } else if (entries.some((entry) => entry.isSuicideTeam)) {
            resolutionByNormalizedName.set(normalizedName, { kind: 'ambiguous_homonym' });
        } else {
            resolutionByNormalizedName.set(normalizedName, { kind: 'excluded_non_team' });
        }
    }

    return {
        teamFilterApplied: true,
        resolve: (normalizedAssignee: string) =>
            resolutionByNormalizedName.get(normalizedAssignee) ?? { kind: 'excluded_non_team' },
    };
}

function roundToOneDecimal(value: number): number {
    return Number(value.toFixed(1));
}

function roundToTwoDecimals(value: number): number {
    return Number(value.toFixed(2));
}

function computePercentage(numerator: number, denominator: number): number {
    if (denominator <= 0) return 0;
    return roundToOneDecimal((numerator / denominator) * 100);
}

function maxDayOfMonth(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function formatYmd(year: number, month: number, day: number): string {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function formatMonthEndYmd(year: number, month: number): string {
    return formatYmd(year, month, maxDayOfMonth(year, month));
}

export function parseYmdDate(rawValue: unknown): ParsedYmdDate | null {
    const text = String(rawValue ?? '').trim();
    if (!text) return null;

    let year = 0;
    let month = 0;
    let day = 0;

    const delimited = text.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    if (delimited) {
        year = Number(delimited[1]);
        month = Number(delimited[2]);
        day = Number(delimited[3]);
    } else {
        const digitsOnly = text.replace(/\s+/g, '');
        if (/^\d{8}$/.test(digitsOnly)) {
            year = Number(digitsOnly.slice(0, 4));
            month = Number(digitsOnly.slice(4, 6));
            day = Number(digitsOnly.slice(6, 8));
        } else {
            return null;
        }
    }

    if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) {
        return null;
    }
    if (day > maxDayOfMonth(year, month)) {
        return null;
    }

    return {
        year,
        month,
        day,
        formatted: formatYmd(year, month, day),
    };
}

export function addMonthsYmd(ymdText: string, monthsToAdd: number): string | null {
    const parsed = parseYmdDate(ymdText);
    if (!parsed) return null;
    const totalZeroBasedMonths = parsed.year * 12 + (parsed.month - 1) + monthsToAdd;
    const targetYear = Math.floor(totalZeroBasedMonths / 12);
    const targetMonth = (totalZeroBasedMonths % 12) + 1;
    const clampedDay = Math.min(parsed.day, maxDayOfMonth(targetYear, targetMonth));
    return formatYmd(targetYear, targetMonth, clampedDay);
}

export function hasSixMonthsElapsed(baseDateRaw: unknown, referenceDateRaw: unknown): boolean {
    const base = parseYmdDate(baseDateRaw);
    const ref = parseYmdDate(referenceDateRaw);
    if (!base || !ref) return false;
    const sixMonthMark = addMonthsYmd(base.formatted, 6);
    return Boolean(sixMonthMark && ref.formatted >= sixMonthMark);
}

function parseFallbackNumericAge(rawAge: unknown): number | null {
    if (rawAge === null || rawAge === undefined) return null;
    if (typeof rawAge === 'number') {
        return Number.isFinite(rawAge) && rawAge >= 0 && rawAge <= 130 ? Math.trunc(rawAge) : null;
    }
    const text = String(rawAge).trim();
    if (!text) return null;
    const match = text.match(/-?\d+/);
    if (!match) return null;
    const num = Number(match[0]);
    return Number.isFinite(num) && num >= 0 && num <= 130 ? num : null;
}

export function computeAgeAtDate(
    birthDateRaw: unknown,
    fallbackAgeRaw: unknown,
    asOfDateRaw: unknown,
): number | null {
    const birth = parseYmdDate(birthDateRaw);
    const asOf = parseYmdDate(asOfDateRaw);
    if (birth && asOf) {
        let age = asOf.year - birth.year;
        if (asOf.month < birth.month || (asOf.month === birth.month && asOf.day < birth.day)) {
            age -= 1;
        }
        if (age >= 0 && age <= 130) {
            return age;
        }
    }
    return parseFallbackNumericAge(fallbackAgeRaw);
}

export function resolveSuicideLedgerBaseDate(
    record: Pick<Partial<SuicideAttempterReferral>, 'receiptDate' | 'privacyAcquisitionDate'> | null | undefined,
): ParsedYmdDate | null {
    if (!record) return null;
    return parseYmdDate(record.receiptDate) || parseYmdDate(record.privacyAcquisitionDate);
}

export type SuicideTargetGroupKey = 'attempter' | 'family' | 'bereaved' | 'unknown';

export function classifyInfoTargetGroup(infoTarget: unknown): SuicideTargetGroupKey {
    const normalized = String(infoTarget ?? '').trim().replace(/\s+/g, '');
    if (normalized === '자살시도자' || normalized === '본인' || normalized === '시도자') {
        return 'attempter';
    }
    if (normalized === '자살시도자가족' || normalized === '가족') {
        return 'family';
    }
    if (normalized === '자살유족' || normalized === '유족') {
        return 'bereaved';
    }
    return 'unknown';
}

export function isActiveManagedSuicideRecord(
    record: Pick<Partial<SuicideAttempterReferral>, 'registrationStatus' | 'processingStatus'> | null | undefined,
): boolean {
    if (!record) return false;
    const reg = String(record.registrationStatus ?? '').trim();
    const proc = String(record.processingStatus ?? '').trim();
    return reg !== '종결' && proc !== '개인정보파기';
}

export function isActiveInSuicideCaseloadAtMonthEnd(
    record:
        | Pick<
              Partial<SuicideAttempterReferral>,
              'receiptDate' | 'privacyAcquisitionDate' | 'registrationStatus' | 'processingStatus' | 'closedDate'
          >
        | null
        | undefined,
    monthEndYmd: string,
): boolean {
    if (!record) return false;
    const proc = String(record.processingStatus ?? '').trim();
    if (proc === '개인정보파기') return false;

    const baseDate = resolveSuicideLedgerBaseDate(record);
    if (!baseDate || baseDate.formatted > monthEndYmd) return false;

    const closed = parseYmdDate(record.closedDate);
    if (closed) {
        return closed.formatted > monthEndYmd;
    }

    const reg = String(record.registrationStatus ?? '').trim();
    return reg !== '종결';
}

export function classifyManagedRegistrationBucket(
    input:
        | Pick<Partial<SuicideAttempterReferral>, 'registrationStatus' | 'interventionStatus'>
        | string
        | null
        | undefined,
): 'registered' | 'unregistered' {
    const reg =
        typeof input === 'object' && input !== null
            ? String(input.registrationStatus ?? '').trim()
            : String(input ?? '').trim();
    if (reg === '등록' || reg === '기등록' || reg === '기등록자') {
        return 'registered';
    }
    if (reg === '미등록' || reg === '확인중') {
        return 'unregistered';
    }
    if (reg === '종결' && typeof input === 'object' && input !== null) {
        const intervention = String(input.interventionStatus ?? '').trim();
        if (intervention === '일반상담(미등록)' || intervention === '일반상담') {
            return 'unregistered';
        }
        return 'registered';
    }
    return 'unregistered';
}

export function isSuicideDesignatedReferral(
    referral: Pick<Partial<Referral>, 'suicideCategory'> | null | undefined,
): boolean {
    if (!referral) return false;
    return (
        referral.suicideCategory === '시도자' ||
        referral.suicideCategory === '유족' ||
        referral.suicideCategory === '고위험군'
    );
}

export function isSuicideTargetReferral(
    referral: Pick<Partial<Referral>, 'team' | 'suicideCategory'> | null | undefined,
): boolean {
    if (!referral) return false;
    return isSuicidePreventionTeam(referral.team) || isSuicideDesignatedReferral(referral);
}

export interface SuicideFieldsVisibilityCandidate {
    team?: string | null;
    subTeam?: string | null;
    suicideCategory?: Referral['suicideCategory'] | string | null;
    suicideRiskLevel?: Referral['suicideRiskLevel'] | string | null;
    suicideLinkagePath?: Referral['suicideLinkagePath'] | string | null;
    sourceSaUid?: string | null;
    isSuicideCandidate?: boolean;
    intakeTarget?: string;
    mail?: { suicideCandidate?: boolean };
}

export function hasEnteredSuicideFieldValues(
    referral:
        | Pick<SuicideFieldsVisibilityCandidate, 'suicideCategory' | 'suicideRiskLevel' | 'suicideLinkagePath'>
        | null
        | undefined,
): boolean {
    if (!referral) return false;
    const category = String(referral.suicideCategory ?? '').trim();
    const riskLevel = String(referral.suicideRiskLevel ?? '').trim();
    const linkagePath = String(referral.suicideLinkagePath ?? '').trim();
    return (
        (category !== '' && category !== '해당없음') ||
        (riskLevel !== '' && riskLevel !== '미평가') ||
        (linkagePath !== '' && linkagePath !== '미지정')
    );
}

export function shouldShowReferralSuicideFields(
    referral: SuicideFieldsVisibilityCandidate | null | undefined,
    grouping?: ReportGrouping,
): boolean {
    if (!referral) return false;
    if (
        isSuicideTargetReferral({
            team: (referral.team ?? undefined) as Referral['team'] | undefined,
            suicideCategory: (referral.suicideCategory ?? undefined) as Referral['suicideCategory'] | undefined,
        })
    ) {
        return true;
    }
    if (hasEnteredSuicideFieldValues(referral)) return true;
    if (String(referral.sourceSaUid ?? '').trim() !== '') return true;
    if (isSuicideMailCandidateItem(referral)) return true;
    const team = String(referral.team ?? '').trim();
    const subTeam = String(referral.subTeam ?? '').trim();
    if (team && isSuicideDomainTeam(team, grouping)) return true;
    if (subTeam && isSuicideDomainSubTeam(subTeam, grouping)) return true;
    return false;
}

export function isReferralServiceRegistered(
    referral: Pick<Partial<Referral>, 'registrationStatus' | 'actionResult' | 'isUnregistered'> | null | undefined,
): boolean {
    if (!referral) return false;
    if (referral.isUnregistered === true) return false;
    const explicitStatus = String(referral.registrationStatus ?? '').trim();
    if (explicitStatus === '등록') return true;
    if (explicitStatus === '미등록' || explicitStatus === '해당없음') return false;
    return String(referral.actionResult ?? '').includes('등록관리');
}

export function sanitizeOverloadMultiplier(rawValue: unknown): number {
    const num = Number(rawValue);
    if (!Number.isFinite(num) || num <= 0) {
        return DEFAULT_OVERLOAD_MULTIPLIER;
    }
    return Math.max(0.1, roundToTwoDecimals(num));
}

function getTodayKstFallback(): string {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    });
    return formatter.format(new Date());
}

function deduplicateReferralsForStats(referrals: readonly Partial<Referral>[]): Partial<Referral>[] {
    if (!Array.isArray(referrals) || referrals.length === 0) return [];
    const seenIds = new Set<string>();
    const idDeduped: Partial<Referral>[] = [];

    for (const item of referrals) {
        if (!item || typeof item !== 'object') continue;
        const referralId = String(item.referralId ?? '').trim();
        const refNo = String(item.refNo ?? '').trim();
        const validRefNo = refNo && refNo.toUpperCase() !== 'NOID' && !refNo.toUpperCase().startsWith('NO ID') ? refNo : '';
        const primaryKey = referralId || validRefNo;
        if (primaryKey) {
            if (seenIds.has(primaryKey)) continue;
            seenIds.add(primaryKey);
        }
        idDeduped.push(item);
    }

    const winnerByComposite = new Map<string, number>();
    idDeduped.forEach((record, index) => {
        const clientKey = getClientCompositeKey(record);
        const date = parseYmdDate(record.requestDate)?.formatted || '';
        if (!clientKey || !date) return;
        const compositeKey = `${clientKey}|${date}`;
        winnerByComposite.set(compositeKey, index);
    });

    return idDeduped.filter((record, index) => {
        const clientKey = getClientCompositeKey(record);
        const date = parseYmdDate(record.requestDate)?.formatted || '';
        if (!clientKey || !date) return true;
        const compositeKey = `${clientKey}|${date}`;
        return winnerByComposite.get(compositeKey) === index;
    });
}

export function resolveAvailableSuicideStatsYears(input: {
    suicideAttempters: readonly Partial<SuicideAttempterReferral>[];
    referrals: readonly Partial<Referral>[];
    defaultYear?: string;
}): string[] {
    const fallbackYear = String(input.defaultYear || getTodayKstFallback().slice(0, 4)).trim();
    const years = new Set<string>();
    if (/^\d{4}$/.test(fallbackYear)) {
        years.add(fallbackYear);
    }
    for (const sa of input.suicideAttempters || []) {
        const parsed = resolveSuicideLedgerBaseDate(sa);
        if (parsed) {
            years.add(String(parsed.year));
        }
        const closedParsed = parseYmdDate(sa?.closedDate);
        if (closedParsed) {
            years.add(String(closedParsed.year));
        }
    }
    for (const ref of input.referrals || []) {
        if (!isSuicideTargetReferral(ref)) continue;
        const parsed = parseYmdDate(ref.requestDate);
        if (parsed) {
            years.add(String(parsed.year));
        }
    }
    return Array.from(years).sort((a, b) => b.localeCompare(a));
}

export function computeSuicideDashboardStats(input: ComputeSuicideDashboardStatsInput): SuicideDashboardStats {
    const resolvedReferenceDate = parseYmdDate(input.referenceDate)?.formatted || getTodayKstFallback();
    const resolvedYear = String(input.year ?? resolvedReferenceDate.slice(0, 4)).trim();
    const resolvedYearNum = /^\d{4}$/.test(resolvedYear) ? Number(resolvedYear) : Number(resolvedReferenceDate.slice(0, 4));
    const refParsed = parseYmdDate(resolvedReferenceDate)!;
    const overloadMultiplier = sanitizeOverloadMultiplier(input.overloadMultiplier);
    const anonymizeDestroyed = input.anonymizeDestroyed === true;

    const safeSuicideAttempters = Array.isArray(input.suicideAttempters) ? input.suicideAttempters : [];
    const safeReferrals = deduplicateReferralsForStats(Array.isArray(input.referrals) ? input.referrals : []);

    let maxRecordMonthInYear = 0;
    for (const record of safeSuicideAttempters) {
        if (!record || typeof record !== 'object') continue;
        const base = resolveSuicideLedgerBaseDate(record);
        if (base && base.year === resolvedYearNum && base.month > maxRecordMonthInYear) {
            maxRecordMonthInYear = base.month;
        }
        const closed = parseYmdDate(record.closedDate);
        if (closed && closed.year === resolvedYearNum && closed.month > maxRecordMonthInYear) {
            maxRecordMonthInYear = closed.month;
        }
    }

    const evaluatedThroughMonth =
        resolvedYearNum < refParsed.year
            ? 12
            : resolvedYearNum === refParsed.year
              ? Math.min(12, Math.max(refParsed.month, maxRecordMonthInYear))
              : maxRecordMonthInYear;

    const monthEndDates = Array.from({ length: 12 }, (_, idx) => formatMonthEndYmd(resolvedYearNum, idx + 1));
    const yearEndYmd = monthEndDates[11];

    const managerMonthBuckets = new Map<string, Array<{ registered: number; unregistered: number }>>();
    const unassignedMonths = Array.from({ length: 12 }, () => ({ registered: 0, unregistered: 0 }));
    let legacyClosedExcludedCount = 0;
    const { teamFilterApplied, resolve: resolveWorkloadAssignee } = buildWorkloadAssigneeResolver(input.users);
    const excludedNonTeamAssignees = new Set<string>();
    let excludedNonTeamCaseCount = 0;
    const ambiguousHomonymAssignees = new Set<string>();
    let ambiguousHomonymCaseCount = 0;

    const retentionCounts: Record<SuicideTargetGroupKey | 'total', { numerator: number; denominator: number }> = {
        total: { numerator: 0, denominator: 0 },
        attempter: { numerator: 0, denominator: 0 },
        family: { numerator: 0, denominator: 0 },
        bereaved: { numerator: 0, denominator: 0 },
        unknown: { numerator: 0, denominator: 0 },
    };

    const elderlyLedgerMonthly = Array.from({ length: 12 }, () => 0);
    let elderlyLedgerCount = 0;

    for (const record of safeSuicideAttempters) {
        if (!record || typeof record !== 'object') continue;
        const baseDate = resolveSuicideLedgerBaseDate(record);
        if (!baseDate) continue;

        const proc = String(record.processingStatus ?? '').trim();
        const reg = String(record.registrationStatus ?? '').trim();
        const closed = parseYmdDate(record.closedDate);

        if (proc !== '개인정보파기' && baseDate.formatted <= yearEndYmd) {
            if (reg === '종결' && !closed) {
                legacyClosedExcludedCount += 1;
            } else {
                const bucket = classifyManagedRegistrationBucket(record);
                const rawAssignee = String(record.assignee ?? '').trim();
                const normalizedAssignee = normalizeSuicideAssigneeName(rawAssignee);
                const isUnassigned = !normalizedAssignee || normalizedAssignee === '미배정';
                const resolution =
                    !isUnassigned && teamFilterApplied
                        ? resolveWorkloadAssignee(normalizedAssignee)
                        : null;

                let activeInEvaluatedYear = false;
                for (let mIdx = 0; mIdx < evaluatedThroughMonth; mIdx += 1) {
                    if (!isActiveInSuicideCaseloadAtMonthEnd(record, monthEndDates[mIdx])) continue;
                    activeInEvaluatedYear = true;
                    if (isUnassigned) {
                        unassignedMonths[mIdx][bucket] += 1;
                    } else if (!teamFilterApplied) {
                        let cells = managerMonthBuckets.get(rawAssignee);
                        if (!cells) {
                            cells = Array.from({ length: 12 }, () => ({ registered: 0, unregistered: 0 }));
                            managerMonthBuckets.set(rawAssignee, cells);
                        }
                        cells[mIdx][bucket] += 1;
                    } else if (resolution && resolution.kind === 'included') {
                        let cells = managerMonthBuckets.get(resolution.displayName);
                        if (!cells) {
                            cells = Array.from({ length: 12 }, () => ({ registered: 0, unregistered: 0 }));
                            managerMonthBuckets.set(resolution.displayName, cells);
                        }
                        cells[mIdx][bucket] += 1;
                    }
                }

                if (teamFilterApplied && !isUnassigned && activeInEvaluatedYear && resolution) {
                    if (resolution.kind === 'excluded_non_team') {
                        excludedNonTeamAssignees.add(normalizedAssignee);
                        excludedNonTeamCaseCount += 1;
                    } else if (resolution.kind === 'ambiguous_homonym') {
                        ambiguousHomonymAssignees.add(normalizedAssignee);
                        ambiguousHomonymCaseCount += 1;
                    }
                }
            }
        }

        if (String(baseDate.year) !== resolvedYear) continue;
        const monthIndex = baseDate.month - 1;
        const activeManaged = isActiveManagedSuicideRecord(record);

        if (hasSixMonthsElapsed(baseDate.formatted, resolvedReferenceDate)) {
            const targetKey = classifyInfoTargetGroup(record.infoTarget);
            retentionCounts.total.denominator += 1;
            retentionCounts[targetKey].denominator += 1;
            if (activeManaged) {
                retentionCounts.total.numerator += 1;
                retentionCounts[targetKey].numerator += 1;
            }
        }

        const isDestroyedMasked = anonymizeDestroyed && proc === '개인정보파기';
        if (!isDestroyedMasked) {
            const ageAtReceipt = computeAgeAtDate(record.birthDate, record.age, baseDate.formatted);
            if (ageAtReceipt !== null && ageAtReceipt >= 65) {
                elderlyLedgerMonthly[monthIndex] += 1;
                elderlyLedgerCount += 1;
            }
        }
    }

    const managerNames = Array.from(managerMonthBuckets.keys());
    const managerCount = managerNames.length;

    const monthlySummaries: MonthlyWorkloadSummary[] = Array.from({ length: 12 }, (_, idx) => {
        let assignedReg = 0;
        let assignedUnreg = 0;
        for (const name of managerNames) {
            const cell = managerMonthBuckets.get(name)![idx];
            assignedReg += cell.registered;
            assignedUnreg += cell.unregistered;
        }
        const assignedTotal = assignedReg + assignedUnreg;
        const totalReg = assignedReg + unassignedMonths[idx].registered;
        const totalUnreg = assignedUnreg + unassignedMonths[idx].unregistered;
        const rawAverage = managerCount > 0 ? assignedTotal / managerCount : 0;
        return {
            month: idx + 1,
            registered: totalReg,
            unregistered: totalUnreg,
            total: totalReg + totalUnreg,
            assignedTotal,
            averagePerManager: roundToTwoDecimals(rawAverage),
            overloadThreshold: roundToTwoDecimals(rawAverage * overloadMultiplier),
        };
    });

    const activeMonthCount = monthlySummaries.filter((m) => m.assignedTotal > 0).length;
    const rowAverageDenominator = activeMonthCount > 0 ? activeMonthCount : monthlySummaries.filter((m) => m.total > 0).length;

    let overloadCellCount = 0;
    const overloadedManagerSet = new Set<string>();

    const assignedRows: ManagerAnnualWorkloadRow[] = managerNames
        .map((assignee) => {
            const rawCells = managerMonthBuckets.get(assignee)!;
            let totalRegistered = 0;
            let totalUnregistered = 0;
            const overloadMonths: number[] = [];

            const months: ManagerMonthWorkloadCell[] = rawCells.map((cell, idx) => {
                const total = cell.registered + cell.unregistered;
                totalRegistered += cell.registered;
                totalUnregistered += cell.unregistered;

                const assignedMonthTotal = monthlySummaries[idx].assignedTotal;
                const exactThreshold =
                    managerCount > 0 ? (assignedMonthTotal / managerCount) * overloadMultiplier : 0;
                const isOverloaded =
                    managerCount > 0 && assignedMonthTotal > 0 && total > exactThreshold + 1e-9;

                if (isOverloaded) {
                    overloadCellCount += 1;
                    overloadedManagerSet.add(assignee);
                    overloadMonths.push(idx + 1);
                }

                return {
                    month: idx + 1,
                    registered: cell.registered,
                    unregistered: cell.unregistered,
                    total,
                    isOverloaded,
                };
            });

            const total = totalRegistered + totalUnregistered;
            return {
                assignee,
                isUnassigned: false,
                months,
                totalRegistered,
                totalUnregistered,
                total,
                avgMonthlyRegistered: rowAverageDenominator > 0 ? roundToOneDecimal(totalRegistered / rowAverageDenominator) : 0,
                avgMonthlyUnregistered: rowAverageDenominator > 0 ? roundToOneDecimal(totalUnregistered / rowAverageDenominator) : 0,
                avgMonthlyTotal: rowAverageDenominator > 0 ? roundToOneDecimal(total / rowAverageDenominator) : 0,
                overloadMonths,
            };
        })
        .sort((a, b) => (b.total !== a.total ? b.total - a.total : a.assignee.localeCompare(b.assignee, 'ko')));

    const unassignedTotalReg = unassignedMonths.reduce((sum, c) => sum + c.registered, 0);
    const unassignedTotalUnreg = unassignedMonths.reduce((sum, c) => sum + c.unregistered, 0);
    const unassignedTotal = unassignedTotalReg + unassignedTotalUnreg;

    const rows: ManagerAnnualWorkloadRow[] = [...assignedRows];
    if (unassignedTotal > 0) {
        rows.push({
            assignee: '미배정',
            isUnassigned: true,
            months: unassignedMonths.map((cell, idx) => ({
                month: idx + 1,
                registered: cell.registered,
                unregistered: cell.unregistered,
                total: cell.registered + cell.unregistered,
                isOverloaded: false,
            })),
            totalRegistered: unassignedTotalReg,
            totalUnregistered: unassignedTotalUnreg,
            total: unassignedTotal,
            avgMonthlyRegistered: rowAverageDenominator > 0 ? roundToOneDecimal(unassignedTotalReg / rowAverageDenominator) : 0,
            avgMonthlyUnregistered: rowAverageDenominator > 0 ? roundToOneDecimal(unassignedTotalUnreg / rowAverageDenominator) : 0,
            avgMonthlyTotal: rowAverageDenominator > 0 ? roundToOneDecimal(unassignedTotal / rowAverageDenominator) : 0,
            overloadMonths: [],
        });
    }

    const annualAssignedTotal = monthlySummaries.reduce((sum, m) => sum + m.assignedTotal, 0);
    const annualRegistered = monthlySummaries.reduce((sum, m) => sum + m.registered, 0);
    const annualUnregistered = monthlySummaries.reduce((sum, m) => sum + m.unregistered, 0);
    const annualTotal = annualRegistered + annualUnregistered;
    const avgMonthlyRegistered =
        rowAverageDenominator > 0 ? roundToOneDecimal(annualRegistered / rowAverageDenominator) : 0;
    const avgMonthlyUnregistered =
        rowAverageDenominator > 0 ? roundToOneDecimal(annualUnregistered / rowAverageDenominator) : 0;
    const avgMonthlyTotal =
        rowAverageDenominator > 0 ? roundToOneDecimal(annualTotal / rowAverageDenominator) : 0;
    const avgMonthlyPerManager =
        managerCount > 0 && activeMonthCount > 0
            ? roundToOneDecimal(annualAssignedTotal / (managerCount * activeMonthCount))
            : 0;

    const snapshotMonth =
        evaluatedThroughMonth > 0
            ? evaluatedThroughMonth
            : resolvedYearNum === refParsed.year
              ? refParsed.month
              : 12;
    const snapshotSummary = monthlySummaries[Math.max(0, Math.min(11, snapshotMonth - 1))];

    const newRegMonthly = Array.from({ length: 12 }, () => 0);
    let newRegTotal = 0;
    const earliestNewRegByPerson = new Map<string, ParsedYmdDate>();

    const dischargedMonthly = Array.from({ length: 12 }, () => 0);
    let dischargedTotal = 0;
    let dischargedAttempterCount = 0;
    let dischargedOtherCategoryCount = 0;

    let highRiskDenominator = 0;
    let highRiskNumerator = 0;
    const highRiskRegisteredByPerson = new Map<string, boolean>();

    const elderlyReferralMonthly = Array.from({ length: 12 }, () => 0);
    let elderlyReferralCount = 0;

    for (const referral of safeReferrals) {
        if (!isSuicideTargetReferral(referral)) continue;
        const reqDate = parseYmdDate(referral.requestDate);
        if (!reqDate || String(reqDate.year) !== resolvedYear) continue;
        const monthIndex = reqDate.month - 1;
        const personKey = getClientCompositeKey(referral);
        const serviceRegistered = isReferralServiceRegistered(referral);

        if (serviceRegistered) {
            if (personKey) {
                const existingEarliest = earliestNewRegByPerson.get(personKey);
                if (!existingEarliest || reqDate.formatted < existingEarliest.formatted) {
                    earliestNewRegByPerson.set(personKey, reqDate);
                }
            } else {
                newRegMonthly[monthIndex] += 1;
                newRegTotal += 1;
            }
        }

        if (isSuicideDesignatedReferral(referral) && referral.suicideLinkagePath === '병원 퇴원') {
            dischargedMonthly[monthIndex] += 1;
            dischargedTotal += 1;
            if (referral.suicideCategory === '시도자') {
                dischargedAttempterCount += 1;
            } else {
                dischargedOtherCategoryCount += 1;
            }
        }

        if (referral.suicideRiskLevel === '고') {
            if (personKey) {
                const prevRegistered = highRiskRegisteredByPerson.get(personKey) ?? false;
                highRiskRegisteredByPerson.set(personKey, prevRegistered || serviceRegistered);
            } else {
                highRiskDenominator += 1;
                if (serviceRegistered) {
                    highRiskNumerator += 1;
                }
            }
        }

        const ageAtRequest = computeAgeAtDate(referral.birthDate, referral.age, reqDate.formatted);
        if (ageAtRequest !== null && ageAtRequest >= 65) {
            elderlyReferralMonthly[monthIndex] += 1;
            elderlyReferralCount += 1;
        }
    }

    for (const earliestDate of earliestNewRegByPerson.values()) {
        newRegMonthly[earliestDate.month - 1] += 1;
        newRegTotal += 1;
    }

    for (const isRegistered of highRiskRegisteredByPerson.values()) {
        highRiskDenominator += 1;
        if (isRegistered) {
            highRiskNumerator += 1;
        }
    }

    const toRateStat = (entry: { numerator: number; denominator: number }): RateStat => ({
        numerator: entry.numerator,
        denominator: entry.denominator,
        rate: computePercentage(entry.numerator, entry.denominator),
    });

    return {
        year: resolvedYear,
        referenceDate: resolvedReferenceDate,
        overloadMultiplier,
        workload: {
            managerCount,
            activeMonthCount,
            evaluatedThroughMonth,
            snapshotMonth,
            snapshotRegistered: snapshotSummary.registered,
            snapshotUnregistered: snapshotSummary.unregistered,
            snapshotTotal: snapshotSummary.total,
            annualAssignedTotal,
            annualRegistered,
            annualUnregistered,
            avgMonthlyRegistered,
            avgMonthlyUnregistered,
            avgMonthlyTotal,
            avgMonthlyPerManager,
            legacyClosedExcludedCount,
            teamFilterApplied,
            excludedNonTeamAssigneeCount: excludedNonTeamAssignees.size,
            excludedNonTeamCaseCount,
            ambiguousHomonymAssigneeCount: ambiguousHomonymAssignees.size,
            ambiguousHomonymCaseCount,
            overloadCellCount,
            overloadedManagers: assignedRows
                .filter((r) => overloadedManagerSet.has(r.assignee))
                .map((r) => r.assignee),
            monthlySummaries,
            rows,
        },
        sixMonthRetention: {
            total: toRateStat(retentionCounts.total),
            byTarget: {
                attempter: { label: '시도자', ...toRateStat(retentionCounts.attempter) },
                family: { label: '가족', ...toRateStat(retentionCounts.family) },
                bereaved: { label: '유족', ...toRateStat(retentionCounts.bereaved) },
                unknown: { label: '미분류', ...toRateStat(retentionCounts.unknown) },
            },
        },
        newRegistrations: {
            total: newRegTotal,
            monthly: newRegMonthly,
        },
        dischargedLinkages: {
            total: dischargedTotal,
            attempterCount: dischargedAttempterCount,
            otherCategoryCount: dischargedOtherCategoryCount,
            monthly: dischargedMonthly,
        },
        highRiskRegistration: {
            numerator: highRiskNumerator,
            denominator: highRiskDenominator,
            rate: computePercentage(highRiskNumerator, highRiskDenominator),
        },
        elderlyReferrals: {
            suicideLedgerCount: elderlyLedgerCount,
            suicideLedgerMonthly: elderlyLedgerMonthly,
            referralCount: elderlyReferralCount,
            referralMonthly: elderlyReferralMonthly,
        },
    };
}
