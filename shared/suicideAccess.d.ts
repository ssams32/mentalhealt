import type { Referral } from '../types';

export const SUICIDE_PREVENTION_TEAM_KEYWORD: '자살예방';
export const SUICIDE_PREVENTION_TEAM: '자살예방팀';
export const INVALID_SUICIDE_ASSIGNEE_MESSAGE: string;

export type SuicideAccessScope = 'suicide_team' | 'all_staff';

export interface SuicideAccessCandidate {
    id?: string;
    name?: string;
    team?: string;
    role?: string;
    status?: string;
    isSuspended?: boolean;
    isDeleted?: boolean;
    assignedBusinesses?: readonly string[] | null;
}

export function normalizeSuicideAccessScope(value: unknown): SuicideAccessScope;

export function normalizeAnonymizeDestroyedSuicide(value: unknown): boolean;

export function isSuicidePreventionTeam(team: unknown): boolean;

export function isActiveStaffRecord(user: unknown): boolean;

export function hasSuicidePreventionBusinessAssignment(assignedBusinesses: unknown): boolean;

export function isSuicideStatsTeamMember(user: unknown): boolean;

export function canBeSuicideAssignee(user: unknown, scope?: SuicideAccessScope | unknown): boolean;

export function canViewSuicideOverview(user: unknown, scope?: SuicideAccessScope | unknown): boolean;

export function filterSuicideAssigneeUsers<T extends SuicideAccessCandidate>(
    users: readonly T[] | null | undefined,
    scope?: SuicideAccessScope | unknown,
): T[];

export function getEligibleSuicideTeams(
    users: readonly SuicideAccessCandidate[] | null | undefined,
    configuredTeams?: readonly string[] | null | undefined,
    scope?: SuicideAccessScope | unknown,
): string[];

export function filterSuicideAssigneesByTeam<T extends SuicideAccessCandidate>(
    users: readonly T[] | null | undefined,
    selectedTeam: string | null | undefined,
    scope?: SuicideAccessScope | unknown,
): T[];

export function isEligibleSuicideAssigneeName(
    assigneeName: unknown,
    users: readonly SuicideAccessCandidate[] | null | undefined,
    scope?: SuicideAccessScope | unknown,
): boolean;

export const DESTROYED_PII_FIELDS: ReadonlySet<string>;

export function shouldMaskDestroyedSuicideRecord(
    record: { processingStatus?: string | null } | null | undefined,
    anonymizeEnabled?: boolean | unknown,
): boolean;

export function maskDestroyedSuicideRecordForExport<T extends { processingStatus?: string | null }>(
    record: T,
    anonymizeEnabled?: boolean | unknown,
): T;

export function canReverseDestroyedSuicideStatus(
    prevRecord: { processingStatus?: string | null } | null | undefined,
    nextProcessingStatus: unknown,
    options?: { isAdmin?: boolean },
): boolean;

export const MIN_SUICIDE_SHARE_PASSWORD_LENGTH: number;
export const MAX_SUICIDE_SHARE_PASSWORD_LENGTH: number;

export function validateNewSuicideSharePassword(rawPassword: unknown): {
    valid: boolean;
    error?: string;
};

export function suicideShareTokenFromSearch(search: string | null | undefined): string | null;

export function getTodayKstDateString(now?: Date): string;
export function parseStrictBirthDateYMD(rawValue: unknown): {
    year: number;
    month: number;
    day: number;
    formatted: string;
} | null;
export function deriveAgeFromBirthDate(birthDateText: unknown, referenceDate?: string | number | Date): number | null;
export function fromExcelGenderInput(input: unknown): string;
export function isLegacyPicNameRecord(rawPic: unknown): boolean;
export function migrateLegacySuicidePicFields<T extends Record<string, any> | null | undefined>(record: T): T;
export function buildReferralTransferPrefillFromSuicide(
    sa: Record<string, any> | null | undefined,
    options?: {
        anonymizeDestroyed?: boolean;
        today?: string;
        authorName?: string;
        defaultTeam?: string;
        noteId?: string;
    },
): Partial<Omit<Referral, 'refNo' | 'clientId'>> | null;

export function applyAutomaticSuicideClosedDate<T extends Record<string, any> | null | undefined>(
    prevRecord: Record<string, any> | null | undefined,
    nextRecord: T,
    todayYmd?: string,
): T;

export function resolveSuicideDisplayCode(record: Record<string, any> | null | undefined): string;

export const SUICIDE_DISPOSAL_PROOF_OPTIONS: readonly string[];

export function normalizeSuicideDisposalProofMethods(rawValue: unknown): string[];

export function formatSuicideDisposalProof(record: Record<string, any> | null | undefined): string;

export const SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT: number;
export const SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS: number;

export type SuicideAbsenceTrackingState = 'none' | 'active' | 'completed' | 'overdue';

export interface SuicideAbsenceStatusResult {
    hasAbsenceTracking: boolean;
    startDate: string;
    targetCount: number;
    completedCount: number;
    periodDays: number;
    progressText: string;
    elapsedDays: number | null;
    remainingDays: number | null;
    dDayText: string;
    status: SuicideAbsenceTrackingState;
    statusLabel: '' | '진행중' | '완료' | '기간 지남';
    summaryText: string;
}

export function computeSuicideAbsenceStatus(
    record: Record<string, any> | null | undefined,
    referenceDate?: string | Date,
): SuicideAbsenceStatusResult;
