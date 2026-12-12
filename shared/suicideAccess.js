export const SUICIDE_PREVENTION_TEAM_KEYWORD = '자살예방';
export const SUICIDE_PREVENTION_TEAM = '자살예방팀';
export const INVALID_SUICIDE_ASSIGNEE_MESSAGE =
    '자살시도자 담당자는 자살예방팀 팀원 또는 팀장·관리자만 지정할 수 있습니다.';

export function normalizeSuicideAccessScope(value) {
    return value === 'all_staff' ? 'all_staff' : 'suicide_team';
}

// 기본값은 끄기다. 관리자가 기관설정에서 켠 경우에만 익명 처리한다 (2026-12-11 jun 결정).
export function normalizeAnonymizeDestroyedSuicide(value) {
    return value === true;
}

export function isSuicidePreventionTeam(team) {
    return typeof team === 'string' && team.includes(SUICIDE_PREVENTION_TEAM_KEYWORD);
}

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

function hasSuicideAccessByScope(user, scope) {
    if (!isActiveStaffRecord(user)) {
        return false;
    }
    const normalizedScope = normalizeSuicideAccessScope(scope);
    if (normalizedScope === 'all_staff') {
        return (
            isSuicidePreventionTeam(user.team) ||
            user.role === 'user' ||
            user.role === 'manager' ||
            user.role === 'admin'
        );
    }
    return (
        isSuicidePreventionTeam(user.team) ||
        user.role === 'manager' ||
        user.role === 'admin'
    );
}

export function canBeSuicideAssignee(user, scope = 'suicide_team') {
    return hasSuicideAccessByScope(user, scope);
}

export function canViewSuicideOverview(user, scope = 'suicide_team') {
    return hasSuicideAccessByScope(user, scope);
}

export function filterSuicideAssigneeUsers(users, scope = 'suicide_team') {
    if (!Array.isArray(users)) {
        return [];
    }
    return users.filter(
        (user) =>
            canBeSuicideAssignee(user, scope) &&
            typeof user.name === 'string' &&
            user.name.trim() !== '',
    );
}

export function getEligibleSuicideTeams(users, configuredTeams = [], scope = 'suicide_team') {
    const normalizedScope = normalizeSuicideAccessScope(scope);
    const eligible = filterSuicideAssigneeUsers(users, normalizedScope);
    const eligibleTeamSet = new Set(
        eligible
            .map((user) => (typeof user.team === 'string' ? user.team.trim() : ''))
            .filter(Boolean),
    );
    const ordered = [];
    const seen = new Set();
    const addTeam = (rawTeam) => {
        const name = typeof rawTeam === 'string' ? rawTeam.trim() : '';
        if (name && !seen.has(name)) {
            seen.add(name);
            ordered.push(name);
        }
    };

    const teamList = Array.isArray(configuredTeams) ? configuredTeams : [];
    if (normalizedScope === 'all_staff') {
        for (const team of teamList) {
            addTeam(team);
        }
        for (const team of eligibleTeamSet) {
            addTeam(team);
        }
        return ordered;
    }

    for (const team of teamList) {
        const trimmed = typeof team === 'string' ? team.trim() : '';
        if (trimmed && eligibleTeamSet.has(trimmed)) {
            addTeam(trimmed);
        }
    }
    for (const team of eligibleTeamSet) {
        addTeam(team);
    }
    return ordered;
}

export function filterSuicideAssigneesByTeam(users, selectedTeam, scope = 'suicide_team') {
    const team = typeof selectedTeam === 'string' ? selectedTeam.trim() : '';
    if (!team) {
        return [];
    }
    return filterSuicideAssigneeUsers(users, scope).filter(
        (user) => (typeof user.team === 'string' ? user.team.trim() : '') === team,
    );
}

export function isEligibleSuicideAssigneeName(assigneeName, users, scope = 'suicide_team') {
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
            canBeSuicideAssignee(user, scope),
    );
}

export function shouldMaskDestroyedSuicideRecord(record, anonymizeEnabled = false) {
    if (!normalizeAnonymizeDestroyedSuicide(anonymizeEnabled)) {
        return false;
    }
    return Boolean(
        record &&
            typeof record === 'object' &&
            !Array.isArray(record) &&
            record.processingStatus === '개인정보파기',
    );
}

export function maskDestroyedSuicideRecordForExport(record, anonymizeEnabled = false) {
    if (!shouldMaskDestroyedSuicideRecord(record, anonymizeEnabled)) {
        return record;
    }
    return {
        ...record,
        name: '',
        gender: '',
        age: '',
        birthDate: '',
        phoneNumber: '',
        address: '',
        notes: [],
    };
}
