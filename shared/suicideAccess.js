export const SUICIDE_PREVENTION_TEAM = '자살예방센터';
export const INVALID_SUICIDE_ASSIGNEE_MESSAGE =
    '자살시도자 담당자는 자살예방센터 팀원 또는 팀장·관리자만 지정할 수 있습니다.';

function isActiveStaffRecord(user) {
    if (!user || typeof user !== 'object' || Array.isArray(user)) {
        return false;
    }
    if (user.isSuspended === true || user.isDeleted === true) {
        return false;
    }
    if (user.status !== undefined && user.status !== null && user.status !== '') {
        if (user.status !== 'active') {
            return false;
        }
    }
    return true;
}

function hasSuicideTeamOrSupervisorRole(user) {
    if (!isActiveStaffRecord(user)) {
        return false;
    }
    return (
        user.team === SUICIDE_PREVENTION_TEAM ||
        user.role === 'manager' ||
        user.role === 'admin'
    );
}

export function canBeSuicideAssignee(user) {
    return hasSuicideTeamOrSupervisorRole(user);
}

export function canViewSuicideOverview(user) {
    return hasSuicideTeamOrSupervisorRole(user);
}

export function filterSuicideAssigneeUsers(users) {
    if (!Array.isArray(users)) {
        return [];
    }
    return users.filter(
        (user) =>
            canBeSuicideAssignee(user) &&
            typeof user.name === 'string' &&
            user.name.trim() !== '',
    );
}

export function isEligibleSuicideAssigneeName(assigneeName, users) {
    if (typeof assigneeName !== 'string') {
        return false;
    }
    const targetName = assigneeName.trim();
    if (!targetName || !Array.isArray(users)) {
        return false;
    }
    return users.some(
        (user) =>
            user &&
            typeof user.name === 'string' &&
            user.name.trim() === targetName &&
            canBeSuicideAssignee(user),
    );
}
