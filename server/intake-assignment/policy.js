const isActive = (user) => Boolean(user) && (user.status || 'active') === 'active';

/** Admin setting for who may assign a new referral to a team. Admins always may. */
export function normalizeSettings(raw) {
    return {
        managersCanAssignTeam: raw?.managersCanAssignTeam !== false,
        teamAssignerIds: Array.isArray(raw?.teamAssignerIds) ? raw.teamAssignerIds.map(String) : [],
    };
}

export function canAssignTeam(user, settings) {
    if (!isActive(user)) return false;
    return user.role === 'admin'
        || (settings.managersCanAssignTeam && user.role === 'manager')
        || settings.teamAssignerIds.includes(user.id);
}

/** Teams whose new referrals this user may hand to a staff member: every team for admins, their own for managers. */
export function staffAssignTeams(user, teams) {
    if (!isActive(user)) return [];
    if (user.role === 'admin') return teams;
    return user.role === 'manager' && teams.includes(user.team) ? [user.team] : [];
}

export { isActive };
