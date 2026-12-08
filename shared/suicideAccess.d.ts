export const SUICIDE_PREVENTION_TEAM: '자살예방센터';
export const INVALID_SUICIDE_ASSIGNEE_MESSAGE: string;

export interface SuicideAccessCandidate {
    name?: string;
    team?: string;
    role?: string;
    status?: string;
    isSuspended?: boolean;
    isDeleted?: boolean;
}

export function canBeSuicideAssignee(user: unknown): boolean;

export function canViewSuicideOverview(user: unknown): boolean;

export function filterSuicideAssigneeUsers<T extends SuicideAccessCandidate>(
    users: readonly T[] | null | undefined,
): T[];

export function isEligibleSuicideAssigneeName(
    assigneeName: unknown,
    users: readonly SuicideAccessCandidate[] | null | undefined,
): boolean;
