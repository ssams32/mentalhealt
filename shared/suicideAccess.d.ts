export const SUICIDE_PREVENTION_TEAM_KEYWORD: '자살예방';
export const SUICIDE_PREVENTION_TEAM: '자살예방팀';
export const INVALID_SUICIDE_ASSIGNEE_MESSAGE: string;

export type SuicideAccessScope = 'suicide_team' | 'all_staff';

export interface SuicideAccessCandidate {
    name?: string;
    team?: string;
    role?: string;
    status?: string;
    isSuspended?: boolean;
    isDeleted?: boolean;
}

export function normalizeSuicideAccessScope(value: unknown): SuicideAccessScope;

export function normalizeAnonymizeDestroyedSuicide(value: unknown): boolean;

export function isSuicidePreventionTeam(team: unknown): boolean;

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

export function shouldMaskDestroyedSuicideRecord(
    record: { processingStatus?: string | null } | null | undefined,
    anonymizeEnabled?: boolean | unknown,
): boolean;

export function maskDestroyedSuicideRecordForExport<T extends { processingStatus?: string | null }>(
    record: T,
    anonymizeEnabled?: boolean | unknown,
): T;
